#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod claude;
mod history;
mod home;
mod mini;
mod sessions;
mod update;

use std::{path::Path, sync::Mutex, time::Duration};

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

/// Whether the program stays where it is. On macOS only one in Applications is sure to: the download is
/// mounted for a while, and a quarantined app runs from a path that is another one each time.
fn stays(program: &Path, is_mac: bool) -> bool {
    !is_mac || update::is_in_applications(program)
}

/// What is not to be started at sign-in.
fn is_moved_aside() -> bool {
    !std::env::current_exe().is_ok_and(|program| stays(&program, cfg!(target_os = "macos")))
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

/// Refuses more than one action flag: a start does one, and would drop the others unsaid.
fn one_action(arguments: &[String]) -> Result<(), String> {
    const ACTIONS: [&str; 5] = [
        "--connect",
        "--disconnect",
        "--autostart-on",
        "--autostart-off",
        "--update",
    ];
    let asked: Vec<&str> = arguments
        .iter()
        .map(String::as_str)
        .filter(|one| ACTIONS.contains(one))
        .collect();
    if asked.len() > 1 {
        return Err(format!(
            "give one of these at a time, not {}; nothing was done",
            asked.join(" and ")
        ));
    }
    Ok(())
}

fn arguments() -> Vec<String> {
    std::env::args_os()
        .map(|argument| argument.to_string_lossy().into_owned())
        .collect()
}

fn is_asked(flag: &str) -> bool {
    std::env::args_os().any(|argument| argument == flag)
}

/// What a flag asks of the app with its window, as the settings' buttons do.
#[derive(Debug, PartialEq)]
enum Task {
    Autostart(bool),
    Update,
}

fn tasks(arguments: &[String]) -> Vec<Task> {
    arguments
        .iter()
        .filter_map(|argument| match argument.as_str() {
            "--autostart-on" => Some(Task::Autostart(true)),
            "--autostart-off" => Some(Task::Autostart(false)),
            "--update" => Some(Task::Update),
            _ => None,
        })
        .collect()
}

/// `is_own`: asked of this start, not handed over by a second one. A start made for a task ends where it
/// fails, with a code; an app that was open stays, and says so, as whoever asked has ended already.
fn carry_out(app: &tauri::AppHandle, asked: Vec<Task>, is_own: bool) {
    for task in asked {
        match task {
            Task::Autostart(on) => {
                let done = set_autostart(app.clone(), on);
                if is_own {
                    app.exit(code("set the start at sign-in", done));
                } else if let Err(error) = done {
                    tell_failure(app, &format!("could not set the start at sign-in: {error}"));
                }
            }
            Task::Update => {
                tauri::async_runtime::spawn(update::unseen(app.clone(), is_own));
            }
        }
    }
}

pub fn tell_failure(app: &tauri::AppHandle, what: &str) {
    eprintln!("{what}");
    let notification = app.notification().builder().title("Agent Map").body(what);
    if let Err(error) = notification.show() {
        eprintln!("could not notify: {error}");
    }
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
    // First, so that neither this start nor an open app does a part of it.
    if let Err(error) = one_action(&arguments()) {
        eprintln!("{error}");
        std::process::exit(2);
    }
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
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // A second start ends at once: what its flags ask for is done here.
            let asked = tasks(&argv);
            if asked.is_empty() {
                show(app);
            } else {
                carry_out(app, asked, false);
            }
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
            carry_out(app.handle(), tasks(&arguments()), true);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_tasks_a_start_asks_for() {
        let of = |all: &[&str]| tasks(&all.iter().map(|one| one.to_string()).collect::<Vec<_>>());
        assert_eq!(of(&["agent-map"]), []);
        assert_eq!(of(&["agent-map", "--update"]), [Task::Update]);
        assert_eq!(
            of(&["agent-map", "--autostart-off"]),
            [Task::Autostart(false)]
        );
    }

    #[test]
    fn takes_one_action_at_a_time() {
        let of =
            |all: &[&str]| one_action(&all.iter().map(|one| one.to_string()).collect::<Vec<_>>());
        assert_eq!(of(&["agent-map"]), Ok(()));
        assert_eq!(of(&["agent-map", "--update"]), Ok(()));
        assert_eq!(of(&["agent-map", "--disconnect", "-psn_0_1"]), Ok(()));
        for two in [
            ["--connect", "--autostart-on"],
            ["--autostart-on", "--update"],
            ["--disconnect", "--connect"],
            ["--update", "--update"],
        ] {
            let refused = of(&["agent-map", two[0], two[1]]).unwrap_err();
            assert!(
                refused.contains(two[0]) && refused.contains(two[1]),
                "{refused}"
            );
        }
    }

    #[test]
    fn only_a_program_that_stays_is_started_at_sign_in() {
        let mac = |path: &str| stays(Path::new(path), true);
        assert!(mac("/Applications/Agent Map.app/Contents/MacOS/agent-map"));
        assert!(mac(
            "/Users/me/Applications/Agent Map.app/Contents/MacOS/agent-map"
        ));
        assert!(!mac(
            "/Users/me/Downloads/Agent Map.app/Contents/MacOS/agent-map"
        ));
        assert!(!mac(
            "/Volumes/Agent Map/Agent Map.app/Contents/MacOS/agent-map"
        ));
        assert!(!mac(
            "/private/var/folders/a/T/AppTranslocation/b/d/Agent Map.app/Contents/MacOS/agent-map"
        ));
        assert!(stays(Path::new("/home/me/Downloads/agent-map"), false));
    }
}
