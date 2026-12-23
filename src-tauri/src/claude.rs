//! Connects the app's own copy of the mod to Claude Code, by Claude Code's own `claude plugin`
//! commands. Nothing is changed but when asked to.

use std::{
    env, fs,
    io::{self, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::Value;
use tauri::Manager;

use crate::home;

const PLUGIN: &str = "session-panel@agent-map";
const MARKETPLACE: &str = "agent-map";
/// Long enough for a cold start of `claude` on a busy PC.
const LOOK: Duration = Duration::from_secs(30);
const CHANGE: Duration = Duration::from_secs(90);

#[cfg(windows)]
const NO_WINDOW: u32 = 0x0800_0000;

/// One change at a time.
static BUSY: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    /// There is no `claude` command.
    NotFound,
    NotConnected,
    Connected,
    TurnedOff,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    state: State,
    /// Where the connected copy is read from.
    folder: Option<String>,
    /// Whether that is this app's own copy.
    ours: bool,
    /// Where this app's own copy is, for the commands to run by hand.
    own: String,
    /// Whether the marketplace is listed, which can be left where the plugin no longer is.
    is_listed: bool,
    /// Whether the mod of any session has ever written here: its folder is left when the files go.
    written: bool,
}

/// Why it could not be told, and where the copy is for the commands to run by hand.
#[derive(Debug, Serialize)]
pub struct Unchecked {
    reason: String,
    own: String,
}

/// What `claude` says of the two things that make a connection.
#[derive(Debug, Default, PartialEq)]
struct Found {
    /// The marketplace's source, as `marketplace add` takes it. None where there is none of the name.
    source: Option<String>,
    /// Whether the plugin is installed, and then whether it is on.
    enabled: Option<bool>,
}

/// A path as people and other programs write it, without Windows' prefix for long ones.
fn plain(path: &str) -> String {
    match path.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}"),
        None => path.strip_prefix(r"\\?\").unwrap_or(path).to_string(),
    }
}

fn is_same_folder(one: &str, other: &str) -> bool {
    // By the paths' own shape: the Windows app's always has a backslash, the others' never.
    if !one.contains('\\') && !other.contains('\\') {
        let real = |path: &str| fs::canonicalize(path).unwrap_or_else(|_| path.into());
        return real(one) == real(other);
    }
    let told = |path: &str| {
        // As it is on the disk, where it is there, so that a short name is no other folder.
        let path = std::fs::canonicalize(path)
            .map(|real| real.to_string_lossy().into_owned())
            .unwrap_or_else(|_| path.to_string());
        plain(&path)
            .replace('/', r"\")
            .trim_end_matches('\\')
            .to_lowercase()
    };
    told(one) == told(other)
}

/// The list in a command's output, which a warning may stand before.
fn list_in(output: &str) -> Result<Vec<Value>, String> {
    output
        .match_indices('[')
        .find_map(|(at, _)| serde_json::from_str(output[at..].trim()).ok())
        .ok_or_else(|| format!("claude told no list: {}", output.trim()))
}

fn found_in(plugins: &[Value], marketplaces: &[Value]) -> Found {
    let source = marketplaces
        .iter()
        .find(|one| one["name"] == MARKETPLACE)
        .and_then(|one| {
            ["path", "repo", "url", "installLocation"]
                .iter()
                .find_map(|key| one[*key].as_str())
        })
        .map(plain);
    // Only the person's own, which is the one this app installs.
    let enabled = plugins
        .iter()
        .find(|one| one["id"] == PLUGIN && one["scope"] == "user")
        .map(|one| one["enabled"] == true);
    Found { source, enabled }
}

fn status_of(found: &Found, own: &str) -> Status {
    let folder = found.enabled.and(found.source.clone());
    Status {
        state: match (&folder, found.enabled) {
            (Some(_), Some(true)) => State::Connected,
            (Some(_), _) => State::TurnedOff,
            _ => State::NotConnected,
        },
        ours: folder.as_deref().is_some_and(|at| is_same_folder(at, own)),
        folder,
        own: own.to_string(),
        is_listed: found.source.is_some(),
        written: false,
    }
}

/// `claude` as PATH has it, else where its installers put it.
#[cfg(windows)]
fn find_in(path: &[PathBuf], home: Option<PathBuf>, roaming: Option<PathBuf>) -> Option<PathBuf> {
    let on_path = path
        .iter()
        .flat_map(|folder| ["claude.exe", "claude.cmd"].map(|name| folder.join(name)));
    on_path
        .chain(home.map(|home| home.join(r".local\bin\claude.exe")))
        .chain(roaming.map(|roaming| roaming.join(r"npm\claude.cmd")))
        .find(|file| file.is_absolute() && file.is_file())
}

#[cfg(windows)]
fn find() -> Option<PathBuf> {
    let path: Vec<_> = env::var_os("PATH")
        .map(|path| env::split_paths(&path).collect())
        .unwrap_or_default();
    find_in(
        &path,
        env::var_os("USERPROFILE").map(PathBuf::from),
        env::var_os("APPDATA").map(PathBuf::from),
    )
}

/// Where installers put `claude` on macOS and Linux, after PATH: an app started from the desktop has not
/// the shell's PATH. `system` are the folders that are no person's own.
#[cfg(any(not(windows), test))]
fn find_unix_in(path: &[PathBuf], home: Option<&Path>, system: &[&str]) -> Option<PathBuf> {
    let own = home.into_iter().flat_map(|home| {
        let mut folders: Vec<PathBuf> = [
            ".local/bin",
            ".claude/local",
            ".npm-global/bin",
            ".volta/bin",
            ".bun/bin",
        ]
        .iter()
        .map(|folder| home.join(folder))
        .collect();
        // npm's own folder where nvm keeps Node: a version each, the newest first.
        let versions = fs::read_dir(home.join(".nvm/versions/node"));
        let mut versions: Vec<PathBuf> = versions
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path().join("bin"))
            .collect();
        versions.sort_by_key(|folder| std::cmp::Reverse(number_of(folder)));
        folders.extend(versions);
        folders
    });
    path.iter()
        .cloned()
        .chain(own)
        .chain(system.iter().map(PathBuf::from))
        .map(|folder| folder.join("claude"))
        .find(|file| file.is_absolute() && is_program(file))
}

/// The version in `.../v22.3.0/bin`, to put them in order.
#[cfg(any(not(windows), test))]
fn number_of(bin: &Path) -> Vec<u32> {
    let name = bin.parent().and_then(Path::file_name);
    let name = name
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    name.trim_start_matches('v')
        .split('.')
        .map(|part| part.parse().unwrap_or(0))
        .collect()
}

#[cfg(any(not(windows), test))]
fn is_program(file: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(file).is_ok_and(|one| one.is_file() && one.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    file.is_file()
}

#[cfg(not(windows))]
const SYSTEM: [&str; 4] = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/home/linuxbrew/.linuxbrew/bin",
];

#[cfg(not(windows))]
fn find() -> Option<PathBuf> {
    let path: Vec<_> = env::var_os("PATH")
        .map(|path| env::split_paths(&path).collect())
        .unwrap_or_default();
    find_unix_in(&path, home::folder().as_deref(), &SYSTEM)
}

/// What `claude` runs with on macOS and Linux. Installed by npm it is a script that looks for `node` on
/// PATH, which is beside it or where `claude` itself may be. An AppImage's own libraries are no other
/// program's.
#[cfg(not(windows))]
fn surround(command: &mut Command, claude: &Path) {
    let bundle = env::var_os("APPIMAGE")
        .and(env::var_os("APPDIR"))
        .map(PathBuf::from);
    let outside = |name: &str| -> Vec<PathBuf> {
        env::var_os(name)
            .map(|all| env::split_paths(&all).collect::<Vec<_>>())
            .unwrap_or_default()
            .into_iter()
            .filter(|folder| {
                !bundle
                    .as_ref()
                    .is_some_and(|bundle| folder.starts_with(bundle))
            })
            .collect()
    };
    let path = claude
        .parent()
        .map(Path::to_path_buf)
        .into_iter()
        .chain(outside("PATH"))
        .chain(SYSTEM.iter().map(PathBuf::from));
    if let Ok(path) = env::join_paths(path) {
        command.env("PATH", path);
    }
    if bundle.is_some() {
        match env::join_paths(outside("LD_LIBRARY_PATH")) {
            Ok(folders) if !folders.is_empty() => command.env("LD_LIBRARY_PATH", folders),
            _ => command.env_remove("LD_LIBRARY_PATH"),
        };
    }
    // A group of its own, to end it with all it started.
    std::os::unix::process::CommandExt::process_group(command, 0);
}

/// Reads to the end on a thread of its own, so that a program that writes much does not stand still.
fn read(mut from: impl Read + Send + 'static) -> mpsc::Receiver<String> {
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = from.read_to_end(&mut bytes);
        let _ = sender.send(String::from_utf8_lossy(&bytes).into_owned());
    });
    receiver
}

/// Ends it and all it started: claude.cmd is cmd.exe, and ending that alone leaves node to finish its
/// work, also after what it did was taken back.
fn end(child: &mut Child) {
    #[cfg(not(windows))]
    {
        // The whole group (`surround`).
        let _ = Command::new("/bin/kill")
            .args(["-s", "KILL", "--", &format!("-{}", child.id())])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // By its full path, so that nothing of the same name on PATH is run.
        let taskkill = env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| r"C:\Windows".into())
            .join(r"System32\taskkill.exe");
        let _ = Command::new(taskkill)
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(NO_WINDOW)
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Runs it with no window of its own, for at most so long. An error has the command's own words.
fn run(claude: &Path, args: &[&str], limit: Duration) -> Result<String, String> {
    let mut command = Command::new(claude);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Not in a project, whose own settings would then count.
    if let Some(home) = home::folder().filter(|home| home.is_dir()) {
        command.current_dir(home);
    }
    #[cfg(not(windows))]
    surround(&mut command, claude);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(NO_WINDOW);
    }
    let told = |error: io::Error| format!("could not run claude: {error}");
    let mut child = command.spawn().map_err(told)?;
    let output = child.stdout.take().map(read);
    let errors = child.stderr.take().map(read);
    let until = Instant::now() + limit;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(told)? {
            break status;
        }
        if Instant::now() >= until {
            end(&mut child);
            return Err(format!("claude {} took too long", args.join(" ")));
        }
        thread::sleep(Duration::from_millis(50));
    };
    // Not for ever: something it started may still hold the pipe.
    let all = |from: Option<mpsc::Receiver<String>>| {
        from.and_then(|from| from.recv_timeout(Duration::from_secs(5)).ok())
            .unwrap_or_default()
    };
    let (output, errors) = (all(output), all(errors));
    if status.success() {
        return Ok(output);
    }
    let said = [errors.trim(), output.trim()]
        .into_iter()
        .find(|said| !said.is_empty())
        .unwrap_or("it failed without saying why");
    Err(said.to_string())
}

fn look(claude: &Path) -> Result<Found, String> {
    let plugins = run(claude, &["plugin", "list", "--json"], LOOK)?;
    let marketplaces = run(claude, &["plugin", "marketplace", "list", "--json"], LOOK)?;
    Ok(found_in(&list_in(&plugins)?, &list_in(&marketplaces)?))
}

fn add(claude: &Path, source: &str) -> Result<(), String> {
    run(claude, &["plugin", "marketplace", "add", source], CHANGE).map(drop)
}

fn install(claude: &Path) -> Result<(), String> {
    run(
        claude,
        &["plugin", "install", PLUGIN, "--scope", "user"],
        CHANGE,
    )?;
    if look(claude)?.enabled == Some(false) {
        run(claude, &["plugin", "enable", PLUGIN], CHANGE)?;
    }
    Ok(())
}

/// Adding the marketplace's name again points it at the new folder, and keeps what is installed. Where
/// that or what follows fails, it is pointed back.
fn connect(claude: &Path, own: &str) -> Result<(), String> {
    if !Path::new(own).join("mod").is_dir() {
        return Err(format!("this app's copy is missing from {own}"));
    }
    let before = look(claude)?;
    let done = add(claude, own).and_then(|()| install(claude));
    let Err(error) = done else {
        return Ok(());
    };
    let undone = match &before.source {
        Some(source) if !is_same_folder(source, own) => add(claude, source),
        Some(_) => Ok(()),
        // There was none, and none is left where one was added.
        None => match look(claude)?.source {
            Some(_) => run(
                claude,
                &["plugin", "marketplace", "remove", MARKETPLACE],
                CHANGE,
            )
            .map(drop),
            None => Ok(()),
        },
    };
    Err(match undone {
        Ok(()) => error,
        Err(also) => format!("{error}\nCould not put back what was there before: {also}"),
    })
}

fn disconnect(claude: &Path) -> Result<(), String> {
    if look(claude)?.enabled.is_some() {
        run(
            claude,
            &["plugin", "uninstall", PLUGIN, "--scope", "user"],
            CHANGE,
        )?;
    }
    if look(claude)?.source.is_some() {
        run(
            claude,
            &["plugin", "marketplace", "remove", MARKETPLACE],
            CHANGE,
        )?;
    }
    Ok(())
}

/// The folder the mod is connected from. On Windows it is the app's own files. Elsewhere those do not
/// stay put (an AppImage is mounted at another path each start, and macOS may run a downloaded app from
/// one), so it is a copy in the app's folder.
fn own_folder(resources: &Path) -> String {
    let own = match home::folder().filter(|_| !cfg!(windows)) {
        Some(home) => home.join(".agent-map/claude"),
        None => resources.join("claude"),
    };
    plain(&own.to_string_lossy())
}

/// Writes what differs, each file whole, and takes nothing away.
fn copy(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (at, into) = (entry.path(), to.join(entry.file_name()));
        if at.is_dir() {
            copy(&at, &into)?;
            continue;
        }
        let bytes = fs::read(&at)?;
        if fs::read(&into).ok().as_ref() != Some(&bytes) {
            let beside = into.with_extension("new");
            fs::write(&beside, bytes)?;
            fs::rename(&beside, &into)?;
        }
    }
    Ok(())
}

/// Brings the copy `own_folder` names up to this version; on Windows there is none.
pub fn keep_copy(app: &tauri::AppHandle) -> Result<(), String> {
    let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
    copy_from(&resources)
}

fn copy_from(resources: &Path) -> Result<(), String> {
    if cfg!(windows) {
        return Ok(());
    }
    let own = own_folder(resources);
    // The copy makes the folder it is in, and may be the first to. With no home there is none to close.
    if let Some(folder) = home::folder().map(|home| home.join(".agent-map")) {
        if let Err(error) = home::keep_private(&folder) {
            eprintln!("could not close {} to other accounts: {error}", folder.display());
        }
    }
    copy(&resources.join("claude"), Path::new(&own))
        .map_err(|e| format!("could not copy the plugin to {own}: {e}"))
}

/// For `--connect`: what the Connect button does, with no window.
pub fn connect_unseen(package: &tauri::PackageInfo) -> Result<(), String> {
    let resources = tauri::utils::platform::resource_dir(package, &tauri::Env::default())
        .map_err(|e| e.to_string())?;
    copy_from(&resources)?;
    let claude = find().ok_or("Claude Code was not found")?;
    connect(&claude, &own_folder(&resources))
}

/// For `--disconnect`, run by the Windows uninstaller: only what points at this app's own copy, which is
/// about to go. On Windows the resources are beside the exe; elsewhere `own_folder` asks for none.
pub fn disconnect_own() -> Result<(), String> {
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let own = own_folder(exe.parent().ok_or("the app is in no folder")?);
    let Some(claude) = find() else {
        return Ok(());
    };
    match look(&claude)?.source {
        Some(source) if is_same_folder(&source, &own) => disconnect(&claude),
        _ => Ok(()),
    }
}

/// Off the thread that draws the window, as `claude` takes its time.
async fn off_the_window<T: Send + 'static>(
    app: tauri::AppHandle,
    act: impl FnOnce(Option<PathBuf>, String) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _one = BUSY.lock().map_err(|e| e.to_string())?;
        act(find(), own_folder(&resources))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn claude_status(app: tauri::AppHandle) -> Result<Status, Unchecked> {
    let own = app
        .path()
        .resource_dir()
        .map(|resources| own_folder(&resources))
        .unwrap_or_default();
    off_the_window(app, |claude, own| {
        let written = home::folder().is_some_and(|home| home.join(".agent-map/sessions").is_dir());
        let Some(claude) = claude else {
            return Ok(Status {
                state: State::NotFound,
                folder: None,
                ours: false,
                own,
                is_listed: false,
                written,
            });
        };
        Ok(Status {
            written,
            ..status_of(&look(&claude)?, &own)
        })
    })
    .await
    .map_err(|reason| Unchecked { reason, own })
}

#[tauri::command]
pub async fn claude_connect(app: tauri::AppHandle) -> Result<(), String> {
    keep_copy(&app)?;
    off_the_window(app, |claude, own| {
        connect(&claude.ok_or("Claude Code was not found")?, &own)
    })
    .await
}

#[tauri::command]
pub async fn claude_disconnect(app: tauri::AppHandle) -> Result<(), String> {
    off_the_window(app, |claude, _| {
        disconnect(&claude.ok_or("Claude Code was not found")?)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn status(plugins: Value, marketplaces: Value) -> (State, Option<String>, bool) {
        let found = found_in(
            plugins.as_array().unwrap(),
            marketplaces.as_array().unwrap(),
        );
        let status = status_of(&found, r"C:\Apps\Agent Map\claude");
        (status.state, status.folder, status.ours)
    }

    #[test]
    fn tells_the_state_from_what_claude_lists() {
        let plugin = |enabled| json!([{ "id": PLUGIN, "scope": "user", "enabled": enabled }]);
        let at = |path| json!([{ "name": "agent-map", "source": "directory", "path": path }]);
        let own = r"\\?\c:\apps\agent map\claude\";
        assert_eq!(
            status(json!([]), json!([])),
            (State::NotConnected, None, false)
        );
        assert_eq!(
            status(json!([]), at(own)),
            (State::NotConnected, None, false)
        );
        assert_eq!(
            status(plugin(true), at(own)),
            (State::Connected, Some(plain(own)), true)
        );
        assert_eq!(
            status(plugin(true), at(r"D:\code\agent-map")),
            (State::Connected, Some(r"D:\code\agent-map".into()), false)
        );
        assert_eq!(status(plugin(false), at(own)).0, State::TurnedOff);
        // A project's install is not this app's to tell of.
        let project = json!([{ "id": PLUGIN, "scope": "project", "enabled": true }]);
        assert_eq!(status(project, at(own)).0, State::NotConnected);
    }

    #[test]
    fn tells_of_a_marketplace_left_without_the_plugin() {
        let left = |marketplaces: Value| {
            let found = found_in(&[], marketplaces.as_array().unwrap());
            status_of(&found, r"C:\a").is_listed
        };
        assert!(left(json!([{ "name": "agent-map", "path": r"C:\b" }])));
        assert!(!left(json!([])));
    }

    #[test]
    fn reads_a_list_with_a_warning_before_it() {
        assert_eq!(list_in("Warning [x]\n[{\"a\":1}]\n").unwrap().len(), 1);
        assert!(list_in("no").is_err());
    }

    #[test]
    fn takes_the_long_path_prefix_off() {
        assert_eq!(plain(r"\\?\C:\Ünï code"), r"C:\Ünï code");
        assert_eq!(plain(r"\\?\UNC\server\share"), r"\\server\share");
        assert_eq!(plain(r"C:\a"), r"C:\a");
    }

    fn program(file: &Path, text: &str) {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[test]
    fn finds_claude_where_macos_and_linux_installers_put_it() {
        let base = env::temp_dir().join(format!("agent-map-test-unix ü {}", std::process::id()));
        let (on, home, system) = (base.join("on path"), base.join("home"), base.join("system"));
        let places = [
            on.join("claude"),
            home.join(".local/bin/claude"),
            home.join(".claude/local/claude"),
            home.join(".npm-global/bin/claude"),
            home.join(".nvm/versions/node/v22.3.0/bin/claude"),
            home.join(".nvm/versions/node/v9.1.0/bin/claude"),
            system.join("claude"),
        ];
        for file in &places {
            program(file, "");
        }
        let system = system.to_string_lossy().into_owned();
        let find = || find_unix_in(std::slice::from_ref(&on), Some(&home), &[&system]);
        for file in &places {
            assert_eq!(find().as_ref(), Some(file));
            fs::remove_file(file).unwrap();
        }
        assert_eq!(find(), None);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn the_copy_of_the_mod_follows_the_apps() {
        let base = env::temp_dir().join(format!("agent-map-test-copy-{}", std::process::id()));
        let (from, to) = (
            base.join("resources/claude"),
            base.join("home/.agent-map/claude"),
        );
        program(&from.join("mod/hooks/register.ts"), "one");
        copy(&from, &to).unwrap();
        program(&from.join("mod/hooks/register.ts"), "two");
        copy(&from, &to).unwrap();
        let copied = fs::read_to_string(to.join("mod/hooks/register.ts")).unwrap();
        assert_eq!(copied, "two");
        assert_eq!(fs::read_dir(to.join("mod/hooks")).unwrap().count(), 1);
        fs::remove_dir_all(base).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn an_error_has_the_commands_own_words_and_one_that_takes_too_long_is_ended_with_all() {
        let sh = Path::new("/bin/sh");
        let failed = run(sh, &["-c", "echo no such thing 1>&2; exit 1"], LOOK);
        assert_eq!(failed.unwrap_err(), "no such thing");
        let folder = env::temp_dir().join(format!("agent-map-test-tree-{}", std::process::id()));
        program(
            &folder.join("outer"),
            "#!/bin/sh\n/bin/sh \"$(dirname \"$0\")/inner\"\n",
        );
        program(
            &folder.join("inner"),
            "sleep 3\necho late > \"$(dirname \"$0\")/late.txt\"\n",
        );
        let slow = run(&folder.join("outer"), &[], Duration::from_millis(700));
        assert!(slow.unwrap_err().ends_with("took too long"));
        thread::sleep(Duration::from_secs(4));
        let is_late = folder.join("late.txt").exists();
        fs::remove_dir_all(folder).unwrap();
        assert!(!is_late, "what it started went on");
    }

    #[cfg(windows)]
    #[test]
    fn finds_claude_on_the_path_first_then_where_installers_put_it() {
        let base = env::temp_dir().join(format!("agent-map-test-claude ü {}", std::process::id()));
        let (on, home, roaming) = (
            base.join("on path"),
            base.join("home"),
            base.join("roaming"),
        );
        let local = home.join(r".local\bin\claude.exe");
        let npm = roaming.join(r"npm\claude.cmd");
        let first = on.join("claude.cmd");
        for file in [&local, &npm, &first] {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "").unwrap();
        }
        let find = || {
            find_in(
                std::slice::from_ref(&on),
                Some(home.clone()),
                Some(roaming.clone()),
            )
        };
        for file in [&first, &local, &npm] {
            assert_eq!(find().as_ref(), Some(file));
            std::fs::remove_file(file).unwrap();
        }
        assert_eq!(find(), None);
        std::fs::remove_dir_all(base).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn an_error_has_the_commands_own_words_and_a_hanging_one_is_ended() {
        let cmd = PathBuf::from(env::var_os("ComSpec").unwrap());
        let failed = run(&cmd, &["/C", "echo no such thing 1>&2 & exit 1"], LOOK);
        assert_eq!(failed.unwrap_err(), "no such thing");
        let slow = run(
            &cmd,
            &["/C", "ping -n 20 127.0.0.1 >nul"],
            Duration::from_millis(300),
        );
        assert!(slow.unwrap_err().ends_with("took too long"));
    }

    /// As claude.cmd starts node: ending the script alone would leave what it started to finish its work.
    #[cfg(windows)]
    #[test]
    fn one_that_takes_too_long_is_ended_with_all_it_started() {
        let folder = env::temp_dir().join(format!("agent-map-test-tree-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let outer = folder.join("outer.cmd");
        std::fs::write(&outer, "@cmd /c \"%~dp0inner.cmd\"\r\n").unwrap();
        std::fs::write(
            folder.join("inner.cmd"),
            "@ping -n 4 127.0.0.1 >nul\r\n@echo late>\"%~dp0late.txt\"\r\n",
        )
        .unwrap();
        assert!(run(&outer, &[], Duration::from_millis(700)).is_err());
        thread::sleep(Duration::from_secs(5));
        let is_late = folder.join("late.txt").exists();
        std::fs::remove_dir_all(folder).unwrap();
        assert!(!is_late, "what it started went on");
    }
}
