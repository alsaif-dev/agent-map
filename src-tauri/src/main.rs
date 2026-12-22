#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod sessions;

use std::{path::PathBuf, sync::Mutex};

use sessions::{Reader, View};

#[tauri::command]
fn sessions(reader: tauri::State<'_, Mutex<Reader>>) -> Result<Vec<View>, String> {
    let mut reader = reader.lock().map_err(|e| e.to_string())?;
    reader.read(sessions::now_ms()).map_err(|e| e.to_string())
}

/// Keeps the window over those of other apps, or lets it go behind them again.
#[tauri::command]
fn pin(window: tauri::WebviewWindow, on: bool) -> Result<(), String> {
    window.set_always_on_top(on).map_err(|e| e.to_string())
}

/// Draws the title bar light or dark, as picked in the settings.
#[tauri::command]
fn title_theme(window: tauri::WebviewWindow, theme: &str) -> Result<(), String> {
    let theme = match theme {
        "light" => tauri::Theme::Light,
        "dark" => tauri::Theme::Dark,
        _ => return Err("not a theme".into()),
    };
    window.set_theme(Some(theme)).map_err(|e| e.to_string())
}

fn main() {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .expect("no home folder is set");
    let home = PathBuf::from(home);
    let reader = Reader::new(
        home.join(".agent-map/sessions"),
        home.join(".claude/agents"),
        home.join(".claude/projects"),
    );

    tauri::Builder::default()
        .manage(Mutex::new(reader))
        .invoke_handler(tauri::generate_handler![sessions, pin, title_theme])
        .run(tauri::generate_context!())
        .expect("could not start Agent Map");
}
