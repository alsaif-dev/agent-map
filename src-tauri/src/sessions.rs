//! Reads the files the mod writes, one a session.

use std::{
    collections::HashMap,
    fs,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The mod writes at least every five seconds: past this a session looks stuck.
const STALE_MS: u64 = 15_000;
/// Past this it has most likely closed without saying so.
const GONE_MS: u64 = 60_000;
/// A closed session's file is normally taken away by the mod; one left by a crash goes after a day.
const LEFT_MS: u64 = 86_400_000;
const MAX_BYTES: u64 = 4_000_000;
/// How long before a transcript not found is looked for again.
const SEARCH_MS: u64 = 10_000;
/// Title lines are short: a longer line of a transcript is passed over.
const MAX_LINE: usize = 64 * 1024;
/// How long a look waits for what is read apart from it. A read that takes longer is in a later one.
const WAIT: Duration = Duration::from_millis(200);

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub session_id: String,
    pub started_at: u64,
    pub updated_at: u64,
    /// The rest is for the page, which makes sense of it in ui/model.js.
    #[serde(flatten)]
    pub facts: Map<String, Value>,
}

/// From an agent's file; empty where it takes Claude's own.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Settings {
    pub model: String,
    pub effort: String,
    pub description: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(flatten)]
    pub session: Session,
    pub is_stale: bool,
    /// What each of the person's own agents is set to, by name.
    pub settings: HashMap<String, Settings>,
    /// Its name in the desktop app's sidebar, looked up only where there is no project folder, or
    /// where another open session's folder has the same name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// It has no project folder, and its transcript has not been read through for its name yet.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_unnamed: bool,
}

pub struct Reader {
    folder: PathBuf,
    agents: PathBuf,
    /// The last good read of each file: one caught half written keeps what it had.
    last: HashMap<PathBuf, Session>,
    /// Claude Code's transcripts, a folder a project.
    projects: PathBuf,
    /// By session id.
    titles: HashMap<String, Apart<Title, Option<String>>>,
    /// By folder of agent files. A project may be on a share that does not answer.
    folders: HashMap<PathBuf, Apart<(), HashMap<String, Settings>>>,
    /// How such a folder is read; tests stand in one that hangs.
    settings: fn(&Path) -> HashMap<String, Settings>,
    wait: Duration,
}

/// Read on a thread of its own, so that a slow disk holds up nothing else, and never twice at once. What
/// it last came to stands in meanwhile. `S` is what the reading keeps from one time to the next.
#[derive(Default)]
struct Apart<S, T> {
    state: Arc<Mutex<S>>,
    /// None until a read has ended.
    last: Arc<Mutex<Option<T>>>,
    is_busy: Arc<AtomicBool>,
}

impl<S: Send + 'static, T: Clone + Send + 'static> Apart<S, T> {
    /// Starts a read, unless one is under way. What it gives hears of its end.
    fn start(&self, read: impl FnOnce(&mut S) -> T + Send + 'static) -> Option<mpsc::Receiver<()>> {
        if self.is_busy.swap(true, Ordering::SeqCst) {
            return None;
        }
        let (state, last, is_busy) = (self.state.clone(), self.last.clone(), self.is_busy.clone());
        let (done, heard) = mpsc::channel();
        // Of the runtime's own threads, which are used again.
        tauri::async_runtime::spawn_blocking(move || {
            if let Ok(mut state) = state.lock() {
                let result = read(&mut state);
                if let Ok(mut last) = last.lock() {
                    *last = Some(result);
                }
            }
            is_busy.store(false, Ordering::SeqCst);
            let _ = done.send(());
        });
        Some(heard)
    }

    fn last(&self) -> Option<T> {
        self.last.lock().ok()?.clone()
    }

    fn is_busy(&self) -> bool {
        self.is_busy.load(Ordering::SeqCst)
    }
}

/// What has been read of one transcript.
#[derive(Default)]
struct Title {
    path: Option<PathBuf>,
    searched: Option<u64>,
    /// How far it has been read: the end of a line, or inside one too long to keep.
    offset: u64,
    is_skipping: bool,
    custom: Option<String>,
    ai: Option<String>,
}

impl Title {
    /// The name as of now, after reading what the transcript has gained.
    fn look(&mut self, projects: &Path, id: &str, now: u64) -> Option<String> {
        if self.path.is_none() && self.searched.is_none_or(|at| now.saturating_sub(at) >= SEARCH_MS) {
            self.searched = Some(now);
            let name = format!("{id}.jsonl");
            self.path = fs::read_dir(projects)
                .ok()
                .and_then(|entries| entries.flatten().map(|entry| entry.path().join(&name)).find(|path| path.is_file()));
        }
        if let Some(path) = self.path.clone() {
            // One gone or unreadable is looked for again, and read from its start.
            if self.read(&path).is_err() {
                *self = Title { searched: Some(now), ..Title::default() };
            }
        }
        self.custom.clone().or_else(|| self.ai.clone())
    }

    fn read(&mut self, path: &Path) -> io::Result<()> {
        let mut file = fs::File::open(path)?;
        let length = file.metadata()?.len();
        if length < self.offset {
            *self = Title { path: self.path.take(), searched: self.searched, ..Title::default() };
        }
        if length == self.offset {
            return Ok(());
        }
        file.seek(SeekFrom::Start(self.offset))?;
        // No further than it was long just now, as it grows while it is read.
        let mut reader = BufReader::with_capacity(MAX_LINE, file.take(length - self.offset));
        let mut line = Vec::new();
        loop {
            let chunk = reader.fill_buf()?;
            if chunk.is_empty() {
                // A line still being written is left for the next look.
                return Ok(());
            }
            let end = chunk.iter().position(|&byte| byte == b'\n');
            let size = end.map_or(chunk.len(), |at| at + 1);
            if !self.is_skipping && line.len() + size > MAX_LINE {
                self.is_skipping = true;
                self.offset += line.len() as u64;
                line.clear();
            }
            if self.is_skipping {
                self.offset += size as u64;
            } else {
                line.extend_from_slice(&chunk[..size]);
            }
            reader.consume(size);
            if end.is_some() {
                self.offset += line.len() as u64;
                self.take(&line);
                self.is_skipping = false;
                line.clear();
            }
        }
    }

    /// Keeps the name a line gives, if it is a title line itself and not one quoted in another.
    fn take(&mut self, line: &[u8]) {
        // Spares parsing every other line of a long transcript.
        if !line.windows(7).any(|part| part == b"-title\"") {
            return;
        }
        let Ok(entry) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        let (kept, key) = match entry["type"].as_str() {
            Some("custom-title") => (&mut self.custom, "customTitle"),
            Some("ai-title") => (&mut self.ai, "aiTitle"),
            _ => return,
        };
        if let Some(name) = entry[key].as_str() {
            *kept = Some(name.to_string()).filter(|name| !name.trim().is_empty());
        }
    }
}

/// The temporary folder the desktop app makes where none is chosen: the rule of folderName() in ui/model.js.
fn is_scratch(cwd: &str) -> bool {
    let cwd = cwd.strip_suffix(['/', '\\']).unwrap_or(cwd);
    let parts: Vec<&str> = cwd.split(['/', '\\']).collect();
    let Some((last, before)) = parts.split_last() else {
        return false;
    };
    last.strip_prefix("scratch-").is_some_and(|rest| !rest.is_empty())
        && before.iter().take(before.len().saturating_sub(1)).skip(1).any(|part| *part == "scratch-workspaces")
}

/// The name a folder's tab would have, in one case, as Windows takes both for the same.
fn folder_key(cwd: &str) -> Option<String> {
    cwd.split(['/', '\\']).rfind(|part| !part.is_empty()).map(str::to_lowercase)
}

/// Letters, digits and hyphens only, so that an id can never make another path.
fn is_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

impl Reader {
    pub fn new(folder: PathBuf, agents: PathBuf, projects: PathBuf) -> Self {
        Self { folder, agents, projects, last: HashMap::new(), titles: HashMap::new(), folders: HashMap::new(), settings: settings_in, wait: WAIT }
    }

    pub fn read(&mut self, now: u64) -> io::Result<Vec<View>> {
        let entries = match fs::read_dir(&self.folder) {
            Ok(entries) => entries,
            // No session has written yet.
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                self.last.clear();
                self.titles.clear();
                return Ok(Vec::new());
            }
            Err(e) => return Err(e),
        };

        let mut seen = HashMap::new();
        for path in entries.flatten().map(|entry| entry.path()) {
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let read = parse(&path).or_else(|| self.last.remove(&path));
            if read.is_none() && is_half_written(&path) && is_left(&path, now) {
                let _ = fs::remove_file(&path);
                continue;
            }
            if let Some(session) = read {
                if now.saturating_sub(session.updated_at) > LEFT_MS {
                    // One that cannot be removed is only hidden.
                    let _ = fs::remove_file(&path);
                    continue;
                }
                seen.insert(path, session);
            }
        }
        self.last = seen;

        let open: Vec<(&Session, &str)> = self
            .last
            .values()
            .filter(|session| now.saturating_sub(session.updated_at) < GONE_MS)
            .map(|session| (session, session.facts.get("cwd").and_then(Value::as_str).unwrap_or_default()))
            .collect();
        let mut named: HashMap<String, usize> = HashMap::new();
        for key in open.iter().filter_map(|(_, cwd)| folder_key(cwd)) {
            *named.entry(key).or_default() += 1;
        }
        let project = |cwd: &str| (!cwd.is_empty()).then(|| Path::new(cwd).join(".claude/agents"));
        let is_titled = |session: &Session, cwd: &str| {
            let is_shared = folder_key(cwd).is_some_and(|key| named[&key] > 1);
            (is_scratch(cwd) || is_shared) && is_id(&session.session_id)
        };

        let mut heard = Vec::new();
        let mut wanted: Vec<PathBuf> = open.iter().filter_map(|(_, cwd)| project(cwd)).collect();
        wanted.push(self.agents.clone());
        wanted.sort();
        wanted.dedup();
        for folder in &wanted {
            let (read, path) = (self.settings, folder.clone());
            heard.extend(self.folders.entry(folder.clone()).or_default().start(move |_| read(&path)));
        }
        for (session, cwd) in &open {
            if is_titled(session, cwd) {
                let (projects, id) = (self.projects.clone(), session.session_id.clone());
                let title = self.titles.entry(id.clone()).or_default();
                heard.extend(title.start(move |title| title.look(&projects, &id, now)));
            }
        }
        // What answers, as a local disk does, is in this look.
        let until = Instant::now() + self.wait;
        for one in heard {
            let _ = one.recv_timeout(until.saturating_duration_since(Instant::now()));
        }

        let read_of = |folder: &PathBuf| self.folders.get(folder).and_then(Apart::last).unwrap_or_default();
        let mut views: Vec<View> = open
            .iter()
            .map(|&(session, cwd)| {
                // A project's agent stands in for the person's of its name.
                let mut settings = read_of(&self.agents);
                if let Some(folder) = project(cwd) {
                    settings.extend(read_of(&folder));
                }
                let title = is_titled(session, cwd).then(|| self.titles.get(&session.session_id).and_then(Apart::last));
                View {
                    is_stale: now.saturating_sub(session.updated_at) > STALE_MS,
                    settings,
                    is_unnamed: is_scratch(cwd) && matches!(title, Some(None)),
                    title: title.flatten().flatten(),
                    session: session.clone(),
                }
            })
            .collect();
        // One still being read is kept, so that no second read of it starts.
        self.folders.retain(|folder, one| one.is_busy() || wanted.contains(folder));
        self.titles.retain(|id, one| one.is_busy() || views.iter().any(|view| &view.session.session_id == id));
        views.sort_by(|a, b| {
            (a.session.started_at, &a.session.session_id).cmp(&(b.session.started_at, &b.session.session_id))
        });
        Ok(views)
    }
}

/// Reads what each agent file in a folder, or in one inside it, sets in its head.
fn settings_in(folder: &Path) -> HashMap<String, Settings> {
    let mut found = HashMap::new();
    add_settings(folder, 3, &mut found);
    found
}

fn add_settings(folder: &Path, depth: u8, found: &mut HashMap<String, Settings>) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        // A linked folder counts too: the depth ends a loop.
        if path.is_dir() {
            if depth > 0 {
                add_settings(&path, depth - 1, found);
            }
        } else if path.extension().is_some_and(|ext| ext == "md") {
            found.extend(fs::read(&path).ok().and_then(|text| settings_of(&String::from_utf8_lossy(&text))));
        }
    }
}

fn settings_of(text: &str) -> Option<(String, Settings)> {
    let head = text.trim_start_matches('\u{feff}').strip_prefix("---")?.split("\n---").next()?;
    let field = |key: &str| {
        let mut lines = head.lines();
        let line = lines.find_map(|line| line.strip_prefix(key)?.strip_prefix(':'))?.trim();
        // A text set as a block is on the indented lines below.
        if line.starts_with(['>', '|']) {
            let block = lines.take_while(|line| line.is_empty() || line.starts_with(' '));
            return Some(block.map(str::trim).collect::<Vec<_>>().join(" ").trim().to_string());
        }
        Some(line.trim_matches(['"', '\'']).to_string())
    };
    let model = field("model").filter(|model| model != "inherit").unwrap_or_default();
    let description = field("description").unwrap_or_default().chars().take(300).collect();
    let name = field("name").filter(|name| !name.is_empty())?;
    Some((name, Settings { model, effort: field("effort").unwrap_or_default(), description }))
}

/// What the mod writes, whole or not: a file named for a session's id that begins as its own do.
pub(crate) fn is_half_written(path: &Path) -> bool {
    const START: &[u8] = br#"{"sessionId":"#;
    let mut start = [0; START.len()];
    path.file_stem().and_then(|name| name.to_str()).is_some_and(is_id)
        && fs::File::open(path).and_then(|mut file| file.read_exact(&mut start)).is_ok()
        && start == START
}

/// Whether it was written last more than LEFT_MS ago.
fn is_left(path: &Path, now: u64) -> bool {
    fs::metadata(path)
        .and_then(|found| found.modified())
        .ok()
        .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
        .is_some_and(|at| now.saturating_sub(at.as_millis() as u64) > LEFT_MS)
}

pub(crate) fn parse(path: &Path) -> Option<Session> {
    if fs::metadata(path).ok()?.len() > MAX_BYTES {
        return None;
    }
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::atomic::{AtomicUsize, Ordering},
        time::{Duration, Instant},
    };

    fn folder(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("agent-map-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn file(id: &str, started: u64, updated: u64) -> String {
        format!(
            r#"{{"sessionId":"{id}","startedAt":{started},"updatedAt":{updated},"isBusy":true,
            "agents":{{"a":{{"id":"a","kind":"reviewer","status":"running"}}}}}}"#
        )
    }

    #[test]
    fn a_missing_folder_is_an_empty_list() {
        let mut reader = Reader::new(std::env::temp_dir().join("agent-map-none"), PathBuf::new(), PathBuf::new());
        assert!(reader.read(0).unwrap().is_empty());
    }

    #[test]
    fn reads_the_model_an_agent_is_set_to() {
        let path = folder("models");
        fs::write(path.join("a.md"), "---\r\nname: builder\r\nmodel: sonnet\r\neffort: high\r\n---\r\nmodel: no").unwrap();
        fs::write(path.join("b.md"), "---\nname: \"plain\"\ndescription: >\n  Does\n  this\nmodel: inherit\n---\nBody").unwrap();
        fs::create_dir_all(path.join("more")).unwrap();
        fs::write(path.join("more/d.md"), "---\nname: deep\ndescription: Digs\n---").unwrap();
        fs::write(path.join("c.md"), "No head").unwrap();
        fs::write(path.join("e.md"), b"---\nname: ansi\ndescription: Caf\xe9\n---").unwrap();
        let settings = settings_in(&path);
        assert_eq!(settings.len(), 4);
        assert!(settings.contains_key("ansi"));
        assert_eq!(settings["deep"].description, "Digs");
        assert_eq!(settings["builder"], Settings { model: "sonnet".into(), effort: "high".into(), description: "".into() });
        assert_eq!(settings["plain"], Settings { model: "".into(), effort: "".into(), description: "Does this".into() });
        fs::remove_dir_all(path).unwrap();
    }

    static HUNG_READS: AtomicUsize = AtomicUsize::new(0);

    /// As a folder on a share that does not answer.
    fn hanging(folder: &Path) -> HashMap<String, Settings> {
        if folder.to_string_lossy().contains("hung") {
            HUNG_READS.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(3_000));
        }
        settings_in(folder)
    }

    #[test]
    fn a_project_that_does_not_answer_holds_up_no_other() {
        let root = folder("hangs");
        let sessions = root.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        for (id, name) in [("a", "hung"), ("b", "fine")] {
            let agents = root.join(name).join(".claude/agents");
            fs::create_dir_all(&agents).unwrap();
            fs::write(agents.join("x.md"), format!("---\nname: of-{name}\n---")).unwrap();
            let session = serde_json::json!({ "sessionId": id, "startedAt": 1, "updatedAt": 1_000, "cwd": root.join(name) });
            fs::write(sessions.join(format!("{id}.json")), session.to_string()).unwrap();
        }
        let mut reader = Reader::new(sessions, PathBuf::new(), PathBuf::new());
        reader.settings = hanging;
        reader.wait = Duration::from_millis(500);

        let begun = Instant::now();
        let views = reader.read(1_000).unwrap();
        assert!(views[1].settings.contains_key("of-fine") && views[0].settings.is_empty());
        for _ in 0..5 {
            assert_eq!(reader.read(1_000).unwrap().len(), 2);
        }
        assert!(begun.elapsed() < Duration::from_millis(2_000), "{:?}", begun.elapsed());
        // Never a second read of a folder while one is under way.
        assert_eq!(HUNG_READS.load(Ordering::SeqCst), 1);

        // What it came to is kept while the next read is under way.
        std::thread::sleep(Duration::from_millis(3_000));
        assert!(reader.read(1_000).unwrap()[0].settings.contains_key("of-hung"));
        assert!(reader.read(1_000).unwrap()[0].settings.contains_key("of-hung"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lists_sessions_oldest_first_and_drops_old_ones() {
        let path = folder("list");
        fs::write(path.join("b.json"), file("b", 200, 100_000)).unwrap();
        fs::write(path.join("a.json"), file("a", 100, 80_000)).unwrap();
        fs::write(path.join("old.json"), file("old", 1, 10_000)).unwrap();
        fs::write(path.join("notes.txt"), "x").unwrap();

        let views = Reader::new(path.clone(), PathBuf::new(), PathBuf::new()).read(100_000).unwrap();
        let ids: Vec<_> = views.iter().map(|v| v.session.session_id.as_str()).collect();
        assert_eq!(ids, ["a", "b"]);
        assert!(views[0].is_stale && !views[1].is_stale);
        assert_eq!(views[1].session.facts["agents"]["a"]["kind"], "reviewer");
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn a_file_left_by_a_crash_goes_after_a_day() {
        let path = folder("left");
        fs::write(path.join("a.json"), file("a", 1, 1_000)).unwrap();
        fs::write(path.join("b.json"), file("b", 1, LEFT_MS)).unwrap();
        let views = Reader::new(path.clone(), PathBuf::new(), PathBuf::new()).read(LEFT_MS + 2_000).unwrap();
        assert_eq!(views.len(), 1);
        assert!(!path.join("a.json").exists() && path.join("b.json").exists());
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn a_half_written_file_left_by_a_crash_goes_after_a_day() {
        let path = folder("broken");
        let at = |name: &str, text: &str, age: u64| {
            fs::write(path.join(name), text).unwrap();
            let file = fs::OpenOptions::new().write(true).open(path.join(name)).unwrap();
            file.set_modified(SystemTime::now() - std::time::Duration::from_millis(age)).unwrap();
        };
        at("a.json", r#"{"sessionId":"a","#, LEFT_MS + 60_000);
        at("b.json", r#"{"sessionId":"b","#, 60_000);
        at("c.json", "{", LEFT_MS + 60_000);
        at("my notes.json", r#"{"sessionId":"#, LEFT_MS + 60_000);
        assert!(Reader::new(path.clone(), PathBuf::new(), PathBuf::new()).read(now_ms()).unwrap().is_empty());
        assert!(!path.join("a.json").exists());
        assert!(["b.json", "c.json", "my notes.json"].iter().all(|name| path.join(name).exists()));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn a_half_written_file_keeps_the_last_good_read() {
        let path = folder("half");
        fs::write(path.join("a.json"), file("a", 1, 1_000)).unwrap();
        let mut reader = Reader::new(path.clone(), PathBuf::new(), PathBuf::new());
        assert_eq!(reader.read(1_000).unwrap().len(), 1);

        fs::write(path.join("a.json"), r#"{"sessionId":"a","#).unwrap();
        assert_eq!(reader.read(1_000).unwrap().len(), 1);

        fs::remove_file(path.join("a.json")).unwrap();
        assert!(reader.read(1_000).unwrap().is_empty());
        fs::remove_dir_all(path).unwrap();
    }

    const SCRATCH: &str = r"C:\x\scratch-workspaces\a\b\scratch-2026-12-22-19cccf";

    /// A session in `cwd`, its transcript holding `text`, and a reader of both.
    fn titled(name: &str, id: &str, cwd: &str, text: &[u8]) -> (PathBuf, PathBuf, Reader) {
        let root = folder(name);
        let (sessions, project) = (root.join("sessions"), root.join("projects/one"));
        fs::create_dir_all(&sessions).unwrap();
        fs::create_dir_all(&project).unwrap();
        let session = serde_json::json!({ "sessionId": id, "startedAt": 1, "updatedAt": 1_000, "cwd": cwd });
        fs::write(sessions.join("a.json"), session.to_string()).unwrap();
        let transcript = project.join("abc-1.jsonl");
        fs::write(&transcript, text).unwrap();
        let mut reader = Reader::new(sessions, PathBuf::new(), root.join("projects"));
        // Waited for however busy the PC is.
        reader.wait = Duration::from_secs(10);
        (root, transcript, reader)
    }

    fn title(reader: &mut Reader) -> Option<String> {
        let views = reader.read(1_000).unwrap();
        assert_eq!(views.len(), 1);
        views[0].title.clone()
    }

    fn append(path: &Path, text: &str) {
        use std::io::Write;
        fs::OpenOptions::new().append(true).open(path).unwrap().write_all(text.as_bytes()).unwrap();
    }

    fn custom(name: &str) -> String {
        format!("{{\"type\":\"custom-title\",\"customTitle\":\"{name}\"}}\n")
    }

    const AI: &str = "{\"type\":\"ai-title\",\"aiTitle\":\"Guessed\"}\n";

    #[test]
    fn a_transcript_still_being_read_holds_up_nothing_and_says_so() {
        let (root, _, mut reader) = titled("slow", "abc-1", SCRATCH, custom("Named").as_bytes());
        // As long as the lock is held, so long the read takes.
        let state = reader.titles.entry("abc-1".into()).or_default().state.clone();
        let reading = state.lock().unwrap();
        reader.wait = Duration::from_millis(50);
        let views = reader.read(1_000).unwrap();
        assert!(views[0].is_unnamed && views[0].title.is_none());
        drop(reading);
        reader.wait = Duration::from_secs(10);
        std::thread::sleep(Duration::from_millis(200));
        let views = reader.read(1_000).unwrap();
        assert!(!views[0].is_unnamed);
        assert_eq!(views[0].title.as_deref(), Some("Named"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_last_title_wins_and_an_appended_one_is_picked_up() {
        let text = custom("First") + &custom("Second") + AI;
        let (root, transcript, mut reader) = titled("title", "abc-1", SCRATCH, text.as_bytes());
        assert_eq!(title(&mut reader).as_deref(), Some("Second"));
        append(&transcript, &custom("Third"));
        assert_eq!(title(&mut reader).as_deref(), Some("Third"));
        // A shorter file is read from its start.
        fs::write(&transcript, custom("New")).unwrap();
        assert_eq!(title(&mut reader).as_deref(), Some("New"));
        fs::remove_file(&transcript).unwrap();
        assert_eq!(title(&mut reader), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_half_written_line_waits() {
        let (root, transcript, mut reader) = titled("partial", "abc-1", SCRATCH, custom("Whole").as_bytes());
        let next = custom("Next");
        append(&transcript, &next[..20]);
        assert_eq!(title(&mut reader).as_deref(), Some("Whole"));
        append(&transcript, &next[20..]);
        assert_eq!(title(&mut reader).as_deref(), Some("Next"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_quoted_title_is_ignored_and_the_ai_title_is_only_a_fallback() {
        let mut text = b"\xff-title\"\nnot json -title\"\n".to_vec();
        text.extend_from_slice(AI.as_bytes());
        text.extend_from_slice(
            b"{\"type\":\"user\",\"message\":{\"type\":\"custom-title\",\"customTitle\":\"Quoted\"}}\n",
        );
        let (root, transcript, mut reader) = titled("quoted", "abc-1", SCRATCH, &text);
        assert_eq!(title(&mut reader).as_deref(), Some("Guessed"));
        append(&transcript, &(custom("Chosen") + AI));
        assert_eq!(title(&mut reader).as_deref(), Some("Chosen"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_over_long_line_is_skipped() {
        let long = custom(&"x".repeat(MAX_LINE * 2));
        let (root, transcript, mut reader) = titled("long", "abc-1", SCRATCH, (custom("Short") + &long).as_bytes());
        assert_eq!(title(&mut reader).as_deref(), Some("Short"));
        // Also one still being written when first seen.
        append(&transcript, &long[..MAX_LINE + 10]);
        assert_eq!(title(&mut reader).as_deref(), Some("Short"));
        append(&transcript, &(long[MAX_LINE + 10..].to_string() + &custom("After")));
        assert_eq!(title(&mut reader).as_deref(), Some("After"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn open_sessions_with_folders_of_one_name_are_looked_up() {
        let (root, _, mut reader) = titled("shared", "abc-1", r"C:\work\Shop", custom("Fix the cart").as_bytes());
        assert_eq!(title(&mut reader), None);
        fs::write(root.join("projects/one/abc-2.jsonl"), custom("General Things")).unwrap();
        let second = |cwd: &str, updated: u64| {
            let session = serde_json::json!({ "sessionId": "abc-2", "startedAt": 2, "updatedAt": updated, "cwd": cwd });
            fs::write(root.join("sessions/b.json"), session.to_string()).unwrap();
        };
        let mut titles = |now: u64| reader.read(now).unwrap().into_iter().map(|view| view.title).collect::<Vec<_>>();
        let both = [Some("Fix the cart".to_string()), Some("General Things".to_string())];
        for cwd in [r"C:\work\Shop", r"c:\work\shop\", "D:/other/shop"] {
            second(cwd, 1_000);
            assert_eq!(titles(1_000), both, "{cwd}");
        }
        second(r"C:\work\blog", 1_000);
        assert_eq!(titles(1_000), [None, None]);
        // One that has gone shares nothing.
        second(r"C:\work\Shop", 1_000 + GONE_MS);
        assert_eq!(titles(1_000 + GONE_MS), [None]);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_project_folder_and_a_bad_id_are_not_looked_up() {
        for (name, id, cwd) in [("project", "abc-1", r"C:\work\scratch-pad"), ("bad-id", "../one/abc-1", SCRATCH)] {
            let (root, _, mut reader) = titled(name, id, cwd, custom("Name").as_bytes());
            assert_eq!(title(&mut reader), None);
            assert!(reader.titles.is_empty());
            fs::remove_dir_all(root).unwrap();
        }
    }
}
