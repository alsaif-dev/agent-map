//! Keeps the usage history in ~/.agent-map. What is in it is for ui/history.js to say.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

use serde_json::Value;
use tauri::State;

const FILE: &str = "history.json";
const DAMAGED: &str = "history.damaged.json";
const TEMPORARY: &str = "history.json.tmp";
/// At least this long between two writes.
const PAUSE: Duration = Duration::from_secs(10);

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
                fs::rename(&path, self.folder.join(DAMAGED))?;
                Ok(None)
            }
        }
    }

    fn keep(&mut self, text: String) -> io::Result<()> {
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
        fs::write(&temporary, text)?;
        fs::rename(&temporary, self.folder.join(FILE))?;
        self.pending = None;
        Ok(())
    }

    /// Removes the history and the sessions' files, and nothing else. All are tried; the first
    /// failure is told.
    fn delete(&mut self) -> io::Result<()> {
        self.pending = None;
        let mut done = Ok(());
        for name in [FILE, DAMAGED, TEMPORARY] {
            done = done.and(remove(&self.folder.join(name)));
        }
        let sessions = match fs::read_dir(self.folder.join("sessions")) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return done,
            Err(error) => return done.and(Err(error)),
        };
        for entry in sessions {
            let removed = entry.and_then(|entry| {
                let path = entry.path();
                let is_session = path.extension().is_some_and(|ext| ext == "json");
                if is_session && entry.file_type()?.is_file() {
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
pub fn delete_data(store: State<'_, Mutex<Store>>) -> Result<(), String> {
    with(&store, Store::delete)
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
    fn a_damaged_file_is_set_aside() {
        let folder = folder("damaged");
        fs::write(folder.join(FILE), "{half").unwrap();
        assert_eq!(Store::new(folder.clone()).load().unwrap(), None);
        assert_eq!(fs::read_to_string(folder.join(DAMAGED)).unwrap(), "{half");
        assert!(!folder.join(FILE).exists());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn deleting_removes_the_history_and_session_files_and_nothing_else() {
        let folder = folder("delete");
        let gone = [FILE, DAMAGED, TEMPORARY, "sessions/a.json"];
        let stays = ["other.json", "sessions/notes.txt"];
        for name in gone.iter().chain(&stays) {
            fs::write(folder.join(name), "x").unwrap();
        }
        let mut store = Store::new(folder.clone());
        store.pending = Some(WHOLE.into());
        store.delete().unwrap();
        store.flush().unwrap();
        assert!(gone.iter().all(|name| !folder.join(name).exists()));
        assert!(stays.iter().all(|name| folder.join(name).exists()));
        fs::remove_dir_all(folder).unwrap();
    }
}
