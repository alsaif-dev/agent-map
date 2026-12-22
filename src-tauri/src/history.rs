//! Keeps the usage history in ~/.agent-map. What is in it is for ui/history.js to say.

use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::sessions;

const FILE: &str = "history.json";
const TEMPORARY: &str = "history.json.tmp";
/// At least this long between two writes.
const PAUSE: Duration = Duration::from_secs(10);

/// What went wrong with deleting. `refused` where nothing was touched, else some of it may be gone.
#[derive(Debug, Serialize)]
pub struct Failure {
    refused: bool,
    message: String,
}

fn failure(refused: bool) -> impl Fn(io::Error) -> Failure {
    move |error| Failure {
        refused,
        message: error.to_string(),
    }
}

pub struct Store {
    /// The app's own folder, with the sessions' in it.
    folder: PathBuf,
    /// The newest there is, until it is written.
    pending: Option<String>,
    written: Option<Instant>,
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// The name a damaged file is set aside under: history.damaged.json, then history.damaged.1.json on.
fn damaged(number: u32) -> String {
    match number {
        0 => "history.damaged.json".into(),
        _ => format!("history.damaged.{number}.json"),
    }
}

fn is_damaged(name: &str) -> bool {
    let Some(rest) = name
        .strip_prefix("history.damaged.")
        .and_then(|rest| rest.strip_suffix("json"))
    else {
        return false;
    };
    rest.is_empty()
        || rest
            .strip_suffix('.')
            .is_some_and(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
}

/// Whether it is a folder itself, not a link or a junction to one; None where there is nothing.
fn is_own_folder(path: &Path) -> io::Result<Option<bool>> {
    match fs::symlink_metadata(path) {
        Ok(found) => Ok(Some(found.is_dir() && !found.file_type().is_symlink())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn is_whole(text: &str) -> bool {
    serde_json::from_str::<Value>(text)
        .is_ok_and(|value| value["days"].is_object() && value["seen"].is_object())
}

impl Store {
    pub fn new(folder: PathBuf) -> Self {
        Store {
            folder,
            pending: None,
            written: None,
        }
    }

    /// None where there is none yet, or where it was damaged and is now set aside.
    fn load(&mut self) -> io::Result<Option<String>> {
        self.flush()?;
        let path = self.folder.join(FILE);
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        match String::from_utf8(bytes) {
            Ok(text) if is_whole(&text) => Ok(Some(text)),
            _ => {
                // Never over one set aside before.
                let free = (0..)
                    .map(|number| self.folder.join(damaged(number)))
                    .find(|aside| fs::symlink_metadata(aside).is_err())
                    .expect("there is no end of numbers");
                fs::rename(&path, free)?;
                Ok(None)
            }
        }
    }

    pub(crate) fn keep(&mut self, text: String) -> io::Result<()> {
        self.pending = Some(text);
        self.flush_due()
    }

    pub fn flush_due(&mut self) -> io::Result<()> {
        if self.written.is_some_and(|at| at.elapsed() < PAUSE) {
            return Ok(());
        }
        self.flush()
    }

    /// Writes beside it and then renames, so that it is never found half written.
    pub fn flush(&mut self) -> io::Result<()> {
        let Some(text) = &self.pending else {
            return Ok(());
        };
        // Also after a failure, which is then not tried again at once.
        self.written = Some(Instant::now());
        fs::create_dir_all(&self.folder)?;
        let temporary = self.folder.join(TEMPORARY);
        let mut file = fs::File::create(&temporary)?;
        file.write_all(text.as_bytes())?;
        // On the disk before it takes the old one's place.
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, self.folder.join(FILE))?;
        self.pending = None;
        Ok(())
    }

    /// Removes the history and the sessions' files, and nothing else. Nothing where either folder is a
    /// link to another, which could hold anything. Else all are tried; the first failure is told.
    fn delete(&mut self) -> Result<(), Failure> {
        let folder = self.folder.join("sessions");
        let found = |path: &Path| is_own_folder(path).map_err(failure(true));
        let (own, own_sessions) = (found(&self.folder)?, found(&folder)?);
        if own == Some(false) || own_sessions == Some(false) {
            return Err(failure(true)(io::Error::other(
                "the folder is a link to another place",
            )));
        }
        // What is kept next is written at once.
        self.pending = None;
        self.written = None;
        if own.is_none() {
            return Ok(());
        }
        self.remove_data(&folder, own_sessions.is_some())
            .map_err(failure(false))
    }

    fn remove_data(&self, folder: &Path, has_sessions: bool) -> io::Result<()> {
        let mut done = Ok(());
        for entry in fs::read_dir(&self.folder)? {
            let removed = entry.and_then(|entry| {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name == FILE || name == TEMPORARY || is_damaged(&name) {
                    remove(&entry.path())
                } else {
                    Ok(())
                }
            });
            done = done.and(removed);
        }
        if !has_sessions {
            return done;
        }
        for entry in fs::read_dir(folder)? {
            let removed = entry.and_then(|entry| {
                let path = entry.path();
                // Only what reads as a session, or began to: another .json file there is someone's own.
                let is_session = path.extension().is_some_and(|ext| ext == "json")
                    && entry.file_type()?.is_file()
                    && (sessions::parse(&path).is_some() || sessions::is_half_written(&path));
                if is_session {
                    remove(&path)
                } else {
                    Ok(())
                }
            });
            done = done.and(removed);
        }
        done
    }
}

fn with<T>(
    store: &Mutex<Store>,
    act: impl FnOnce(&mut Store) -> io::Result<T>,
) -> Result<T, String> {
    let mut store = store.lock().map_err(|e| e.to_string())?;
    act(&mut store).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn history_load(store: State<'_, Mutex<Store>>) -> Result<Option<String>, String> {
    with(&store, Store::load)
}

#[tauri::command]
pub fn history_keep(store: State<'_, Mutex<Store>>, text: String) -> Result<(), String> {
    with(&store, |store| store.keep(text))
}

#[tauri::command]
pub fn delete_data(store: State<'_, Mutex<Store>>) -> Result<(), Failure> {
    let mut store = store
        .lock()
        .map_err(|e| failure(true)(io::Error::other(e.to_string())))?;
    store.delete()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of its own under the system's temporary one, empty.
    fn folder(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("agent-map-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(folder.join("sessions")).unwrap();
        folder
    }

    const WHOLE: &str = r#"{"days":{},"seen":{}}"#;
    const SESSION: &str = r#"{"sessionId":"a","startedAt":1,"updatedAt":2}"#;

    #[test]
    fn keeps_what_it_is_given_and_writes_no_more_than_now_and_then() {
        let folder = folder("keep");
        let mut store = Store::new(folder.clone());
        assert_eq!(store.load().unwrap(), None);
        store.keep(WHOLE.into()).unwrap();
        assert_eq!(fs::read_to_string(folder.join(FILE)).unwrap(), WHOLE);
        let next = r#"{"days":{"a":{}},"seen":{}}"#;
        store.keep(next.into()).unwrap();
        assert_eq!(fs::read_to_string(folder.join(FILE)).unwrap(), WHOLE);
        store.flush().unwrap();
        assert_eq!(store.load().unwrap().as_deref(), Some(next));
        assert!(!folder.join(TEMPORARY).exists());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_damaged_file_is_set_aside_without_replacing_an_earlier_one() {
        let folder = folder("damaged");
        let mut store = Store::new(folder.clone());
        for text in ["{half", "{again", "{more"] {
            fs::write(folder.join(FILE), text).unwrap();
            assert_eq!(store.load().unwrap(), None);
            assert!(!folder.join(FILE).exists());
        }
        for (number, text) in ["{half", "{again", "{more"].iter().enumerate() {
            let aside = folder.join(damaged(number as u32));
            assert_eq!(fs::read_to_string(aside).unwrap(), *text);
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn deleting_removes_the_history_and_session_files_and_nothing_else() {
        let folder = folder("delete");
        let history = [
            FILE,
            "history.damaged.json",
            "history.damaged.12.json",
            TEMPORARY,
        ];
        let stays = [
            "other.json",
            "history.damaged.old.json",
            "history.damaged.1json",
            "sessions/notes.txt",
            "sessions/other.json",
        ];
        for name in history.iter().chain(&stays) {
            fs::write(folder.join(name), "{}").unwrap();
        }
        fs::write(folder.join("sessions/a.json"), SESSION).unwrap();
        // One left half written is a session's too, but not under a name no session has.
        fs::write(
            folder.join("sessions/b-2.json"),
            r#"{"sessionId":"b-2","sta"#,
        )
        .unwrap();
        fs::write(folder.join("sessions/my notes.json"), r#"{"sessionId":"#).unwrap();
        let mut store = Store::new(folder.clone());
        store.pending = Some(WHOLE.into());
        store.delete().unwrap();
        store.flush().unwrap();
        assert!(history.iter().all(|name| !folder.join(name).exists()));
        assert!(!folder.join("sessions/a.json").exists());
        assert!(!folder.join("sessions/b-2.json").exists());
        assert!(folder.join("sessions/my notes.json").exists());
        assert!(stays.iter().all(|name| folder.join(name).exists()));
        fs::remove_dir_all(folder).unwrap();
    }

    /// A junction needs no rights, unlike a link.
    #[cfg(windows)]
    fn junction(link: &Path, to: &Path) {
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([link, to])
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
    }

    #[cfg(windows)]
    #[test]
    fn deleting_does_not_follow_a_junction() {
        let elsewhere = folder("elsewhere");
        let held = [
            elsewhere.join(FILE),
            elsewhere.join("sessions/a.json"),
            elsewhere.join("b.json"),
        ];
        for path in &held {
            fs::write(path, SESSION).unwrap();
        }
        // The app's own folder is a junction, and then only the sessions' in it.
        let linked = folder("linked");
        fs::remove_dir_all(&linked).unwrap();
        junction(&linked, &elsewhere);
        let mut store = Store::new(linked.clone());
        store.pending = Some(WHOLE.into());
        // Refused, not half done: what waits to be written still does.
        assert!(store.delete().unwrap_err().refused);
        assert!(store.pending.is_some());

        let own = folder("own");
        fs::remove_dir(own.join("sessions")).unwrap();
        junction(&own.join("sessions"), &elsewhere);
        fs::write(own.join(FILE), WHOLE).unwrap();
        assert!(Store::new(own.clone()).delete().is_err());

        assert!(held.iter().all(|path| path.exists()));
        assert!(own.join(FILE).exists());
        fs::remove_dir(&linked).unwrap();
        fs::remove_dir(own.join("sessions")).unwrap();
        fs::remove_dir_all(own).unwrap();
        fs::remove_dir_all(elsewhere).unwrap();
    }
}
