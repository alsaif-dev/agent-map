#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod claude;
mod history;
mod home;
mod mini;
mod sessions;
mod update;

use std::{sync::Mutex, time::Duration};

use sessions::{Reader, View};
use tauri::Manager;
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_notification::NotificationExt;

/// Off the thread that draws the window: a disk may take long to answer.
#[tauri::command]
async fn sessions(app: tauri::AppHandle) -> Result<Vec<View>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let reader = app.state::<Mutex<Reader>>();
        let mut reader = reader.lock().map_err(|e| e.to_string())?;
        reader.read(sessions::now_ms()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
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

#[tauri::command]
fn notify(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| e.to_string())
}

/// The page's clock. Its own timers slow to one a minute while the window is minimized or covered.
#[tauri::command]
fn ticks(app: tauri::AppHandle, channel: tauri::ipc::Channel<bool>) {
    std::thread::spawn(move || {
        // Each tick says whether the window is minimized, so that the page can stop what moves.
        let is_minimized = || {
            app.get_webview_window("main")
                .is_some_and(|window| window.is_minimized().unwrap_or(false))
        };
        while channel.send(is_minimized()).is_ok() {
            std::thread::sleep(Duration::from_millis(500));
        }
    });
}

/// Whether the system starts it at sign-in.
#[tauri::command]
fn autostart(app: tauri::AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_autostart(app: tauri::AppHandle, on: bool) -> Result<(), String> {
    if on && is_moved_aside() {
        return Err("Move Agent Map to your Applications folder first, then open it again.".into());
    }
    let launch = app.autolaunch();
    if on {
        launch.enable()
    } else {
        launch.disable()
    }
    .map_err(|e| e.to_string())
}

fn write_history(app: &tauri::AppHandle, write: fn(&history::Store) -> std::io::Result<()>) {
    if let Err(error) = write(&app.state::<history::Store>()) {
        eprintln!("could not write the history: {error}");
    }
}

/// macOS runs a downloaded app that has not been moved from a path that is another one each time, which
/// is nothing to start at sign-in.
fn is_moved_aside() -> bool {
    cfg!(target_os = "macos")
        && std::env::current_exe()
            .is_ok_and(|exe| exe.to_string_lossy().contains("/AppTranslocation/"))
}

/// Where it starts at sign-in already, what is started is this program, also after it was moved.
fn keep_autostart(app: &tauri::AppHandle) {
    let launch = app.autolaunch();
    if !is_moved_aside() && launch.is_enabled().unwrap_or(false) {
        if let Err(error) = launch.enable() {
            eprintln!("could not update the start at sign-in setting: {error}");
        }
    }
}

/// Opening it a second time brings the window there is to the front.
fn show(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    for done in [window.show(), window.unminimize(), window.set_focus()] {
        if let Err(error) = done {
            eprintln!("could not show the window: {error}");
        }
    }
}

fn is_asked(flag: &str) -> bool {
    std::env::args_os().any(|argument| argument == flag)
}

/// The exit code for what a flag asked for.
fn code(what: &str, done: Result<(), String>) -> i32 {
    match done {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("could not {what}: {error}");
            1
        }
    }
}

fn main() {
    let context = tauri::generate_context!();
    // Before the single window: the uninstaller's run is not handed over to an open one.
    if is_asked("--disconnect") {
        std::process::exit(code("disconnect", claude::disconnect_own()));
    }
    if is_asked("--connect") {
        let done = claude::connect_unseen(context.package_info());
        std::process::exit(code("connect", done));
    }
    let home = home::folder().expect("no home folder is set");
    let reader = Reader::new(
        home.join(".agent-map/sessions"),
        home.join(".claude/agents"),
        home.join(".claude/projects"),
    );

    tauri::Builder::default()
        // First, so a second copy ends before it starts anything else.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show(app)
        }))
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Mutex::new(reader))
        .manage(history::Store::new(home.join(".agent-map")))
        .manage(Mutex::new(mini::Spot::default()))
        .manage(update::Updates::default())
        .setup(|app| {
            keep_autostart(app.handle());
            // So that an update reaches the copy of the mod that is connected.
            if let Err(error) = claude::keep_copy(app.handle()) {
                eprintln!("could not copy the plugin: {error}");
            }
            // What the settings' buttons do, with no window to press them in.
            let is_on = is_asked("--autostart-on");
            if is_on || is_asked("--autostart-off") {
                let done = set_autostart(app.handle().clone(), is_on);
                app.handle().exit(code("set the start at sign-in", done));
            }
            if is_asked("--update") {
                tauri::async_runtime::spawn(update::unseen(app.handle().clone()));
            }
            // A thread of its own, so that a disk that hangs holds up nothing else.
            let app = app.handle().clone();
            std::thread::spawn(move || loop {
                write_history(&app, history::Store::flush_due);
                std::thread::sleep(Duration::from_millis(500));
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sessions,
            pin,
            title_theme,
            notify,
            ticks,
            autostart,
            set_autostart,
            mini::enter_mini,
            mini::mini_height,
            mini::mini_at,
            mini::leave_mini,
            history::history_load,
            history::history_keep,
            history::delete_data,
            claude::claude_status,
            claude::claude_connect,
            claude::claude_disconnect,
            update::update_version,
            update::update_check,
            update::update_install
        ])
        .build(context)
        .expect("could not start Agent Map")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                write_history(app, history::Store::flush);
            }
        });
}
