//! Looks for a newer version when asked to, and installs it. The address it looks at and the key a
//! download must be signed with are in tauri.conf.json.

use std::{
    env,
    ffi::OsStr,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};

use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, Manager, Runtime, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::history;

const CHECK: Duration = Duration::from_secs(20);
/// For the whole download, on a slow line too.
const DOWNLOAD: Duration = Duration::from_secs(600);
/// Progress is told no oftener than this many bytes.
const STEP: u64 = 64 * 1024;

#[derive(Default)]
pub struct Updates {
    /// What the last check found.
    found: Mutex<Option<Update>>,
    /// One check or install at a time.
    busy: AtomicBool,
}

struct Claim<'a>(&'a AtomicBool);

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl Updates {
    fn claim(&self) -> Result<Claim<'_>, Failure> {
        if self.busy.swap(true, Ordering::SeqCst) {
            return Err(Failure::new("busy", "an update is already being looked at"));
        }
        Ok(Claim(&self.busy))
    }
}

/// `kind` is for ui/update.js to put into words.
#[derive(Debug, Serialize)]
pub struct Failure {
    kind: &'static str,
    detail: String,
}

impl Failure {
    fn new(kind: &'static str, detail: impl ToString) -> Self {
        Failure {
            kind,
            detail: detail.to_string(),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    done: u64,
    total: Option<u64>,
    /// The download is checked and the installer is about to start.
    is_installing: bool,
}

fn check_failure(error: Error) -> Failure {
    let kind = match &error {
        // Any answer that is no success: a 404, but also a busy server's or a proxy's.
        Error::ReleaseNotFound => "unpublished",
        // A newer one, with nothing for this system.
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) | Error::UnsupportedOs => "noBuild",
        Error::Reqwest(cause) if !cause.is_decode() => "offline",
        _ => "unreadable",
    };
    Failure::new(kind, error)
}

fn download_failure(error: Error) -> Failure {
    let kind = match &error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => "signature",
        _ => "download",
    };
    Failure::new(kind, error)
}

/// The newer version there is, or none.
async fn look<R: Runtime>(app: &AppHandle<R>) -> Result<Option<Update>, Failure> {
    // The plugin's own step before the installer's start hides every window, which would leave the app
    // unseen where the start then fails. Nothing has to be done there: it is replaced with nothing.
    let builder = app.updater_builder().on_before_exit(|| {});
    let updater = builder.timeout(CHECK).build();
    let found = updater.map_err(check_failure)?.check().await;
    found.map_err(check_failure)
}

/// Downloads it and checks its signature. Installs nothing.
async fn fetch<R: Runtime>(
    app: &AppHandle<R>,
    mut update: Update,
    mut tell: impl FnMut(Progress),
) -> Result<Vec<u8>, Failure> {
    // With no key nothing can pass the check: said at once, not after the download.
    let key = app.config().plugins.0.get("updater");
    if key
        .and_then(|one| one["pubkey"].as_str())
        .is_none_or(str::is_empty)
    {
        return Err(Failure::new("noKey", "there is no signing key"));
    }
    update.timeout = Some(DOWNLOAD);
    let (mut done, mut told) = (0, 0);
    let bytes = update
        .download(
            |length, total| {
                done += length as u64;
                if done - told >= STEP || Some(done) == total {
                    told = done;
                    tell(Progress {
                        done,
                        total,
                        is_installing: false,
                    });
                }
            },
            || {},
        )
        .await;
    bytes.map_err(download_failure)
}

/// Saves the history and then launches the installer, which where it starts ends the app at once, with
/// nothing run on the way out. Where it does not start, the app carries on and says so.
fn hand_over(
    store: &history::Store,
    launch: impl FnOnce() -> Result<(), String>,
) -> Result<(), Failure> {
    store
        .flush()
        .map_err(|e| Failure::new("install", format!("could not save the usage history: {e}")))?;
    launch().map_err(|e| Failure::new("install", e))
}

#[tauri::command]
pub fn update_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// The version of the newer one, if there is one.
#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    updates: State<'_, Updates>,
) -> Result<Option<String>, Failure> {
    let _one = updates.claim()?;
    let found = check(&app).await?;
    let version = found.as_ref().map(|update| update.version.clone());
    *updates
        .found
        .lock()
        .map_err(|e| Failure::new("offline", e))? = found;
    Ok(version)
}

/// Installs what the last check found. On Windows the app ends here, and the installer opens it again;
/// elsewhere the program is replaced, and the app starts it.
#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    updates: State<'_, Updates>,
    progress: Channel<Progress>,
) -> Result<(), Failure> {
    let _one = updates.claim()?;
    let update = updates
        .found
        .lock()
        .map_err(|e| Failure::new("install", e))?
        .clone()
        .ok_or_else(|| Failure::new("install", "no update has been found"))?;
    put_on(&app, update, |one| drop(progress.send(one))).await
}

/// macOS replaces an app only where it lasts: not on the mounted download, and not at the passing path it
/// runs a quarantined one from.
pub fn is_in_applications(program: &Path) -> bool {
    program.to_string_lossy().contains("/Applications/")
}

/// On Linux only an AppImage replaces itself. Any other copy is its package manager's to update.
/// `appdir` is where the AppImage is mounted. Another AppImage's, handed down by what started the app,
/// does not have the app in it.
fn is_own_appimage(program: &Path, appimage: Option<&OsStr>, appdir: Option<&Path>) -> bool {
    appimage.is_some() && appdir.is_some_and(|mount| program.starts_with(mount))
}

/// Whether this copy is one the updater may replace.
fn updates_itself() -> bool {
    if !cfg!(target_os = "linux") {
        return true;
    }
    // The program's path has its links resolved, so the mount's needs that too.
    let mount = env::var_os("APPDIR").and_then(|mount| Path::new(&mount).canonicalize().ok());
    env::current_exe().is_ok_and(|program| {
        is_own_appimage(
            &program,
            env::var_os("APPIMAGE").as_deref(),
            mount.as_deref(),
        )
    })
}

/// `look`, where what it finds could be installed.
async fn check<R: Runtime>(app: &AppHandle<R>) -> Result<Option<Update>, Failure> {
    if !updates_itself() {
        let detail = "updates come from the package manager";
        return Err(Failure::new("packaged", detail));
    }
    look(app).await
}

/// Downloads, checks and installs it. Where that works, the app ends and the new one starts.
async fn put_on(
    app: &AppHandle,
    update: Update,
    mut tell: impl FnMut(Progress),
) -> Result<(), Failure> {
    if cfg!(target_os = "macos")
        && !std::env::current_exe().is_ok_and(|program| is_in_applications(&program))
    {
        return Err(Failure::new("moveFirst", "the app is not in Applications"));
    }
    let bytes = fetch(app, update.clone(), &mut tell).await?;
    tell(Progress {
        done: bytes.len() as u64,
        total: Some(bytes.len() as u64),
        is_installing: true,
    });
    hand_over(&app.state::<history::Store>(), || {
        update.install(bytes).map_err(|error| error.to_string())
    })?;
    if !cfg!(windows) {
        app.restart();
    }
    Ok(())
}

/// For `--update`: the check and the button's press, with nothing to press.
pub async fn unseen(app: AppHandle, is_own: bool) {
    let updates = app.state::<Updates>();
    let done = match updates.claim() {
        Ok(_one) => match check(&app).await {
            Ok(Some(update)) => {
                println!("installing {}", update.version);
                put_on(&app, update, |_| {}).await
            }
            Ok(None) => {
                println!("no newer version");
                Ok(())
            }
            Err(failure) => Err(failure),
        },
        Err(failure) => Err(failure),
    };
    if let Err(failure) = done {
        let what = format!("could not update: {} ({})", failure.kind, failure.detail);
        if is_own {
            eprintln!("{what}");
            app.exit(1);
        } else {
            crate::tell_failure(&app, &what);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        sync::Arc,
        thread,
    };

    use serde_json::json;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};

    use super::*;

    // A key made for these and thrown away, and what it signed: `FILE`, as version 9.9.9.
    const KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDU3N0Q1QjM0N0NBNUI3MTEKUldRUnQ2VjhORnQ5Vi8vNXowOUpPYVk5VGZpZmdUSUtQVHk5N3A4aGVlZWZCRVFYY1JxV1gwcmQK";
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRUnQ2VjhORnQ5VjI0V2dZVDc4dUYxTW1yQjBZRUR4WElSUkh4cGQ2dTZ1NE5WVUFXV2tVdnRjZ2NVWHZiTHRqVmt1a3ZrM1oyL0RGa1dOWUFlMHNoSWlGbkkvR2VjY2dnPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3OTgyMzcxCWZpbGU6Zml4dHVyZS5iaW4JdmVyc2lvbjo5LjkuOQpka1M5VzZZcEtmQzhDbEZaaUdYeUZWUURxT1JiUmtEY2ZZN0o1VnJVQm5DbzV4MzdTY1AwTHB6R1ZONjhGU3JyNHllNUI5T2xwNWtTY0xEcWFmNk9DZz09Cg==";
    const FILE: &str = "not an installer";

    /// A server of this computer's own, answering each path with what `answer` says.
    fn serve(answer: impl Fn(&str, &str) -> (u16, String) + Send + 'static) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let own = base.clone();
        thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut lines = BufReader::new(&stream).lines().map_while(Result::ok);
                let asked = lines.next().unwrap_or_default();
                lines.find(String::is_empty);
                let path = asked.split(' ').nth(1).unwrap_or_default();
                let (status, body) = answer(path, &own);
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} x\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        base
    }

    /// latest.json's name for this system, as the updater makes it.
    fn system() -> String {
        let os = if cfg!(target_os = "macos") {
            "darwin"
        } else {
            std::env::consts::OS
        };
        format!("{os}-{}", std::env::consts::ARCH)
    }

    /// A release of `version`, whose installer holds `file`.
    fn release(version: &'static str, file: &'static str) -> String {
        serve(move |path, base| match path {
            "/latest.json" => {
                let one = json!({ "signature": SIGNATURE, "url": format!("{base}/setup.exe") });
                let all = json!({ "version": version, "platforms": { system(): one } });
                (200, all.to_string())
            }
            "/setup.exe" if !file.is_empty() => (200, file.into()),
            _ => (404, String::new()),
        })
    }

    /// The app at version 1.0.0, as far as looking and fetching go.
    fn app(base: &str, key: &str) -> tauri::App<MockRuntime> {
        let mut context = mock_context(noop_assets());
        context.package_info_mut().version = "1.0.0".parse().unwrap();
        context.config_mut().plugins.0.insert(
            "updater".into(),
            json!({
                "pubkey": key,
                "endpoints": [format!("{base}/latest.json")],
                "requireSignedVersion": true,
                "dangerousInsecureTransportProtocol": true,
            }),
        );
        mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap()
    }

    fn found(base: &str) -> Result<Option<String>, &'static str> {
        let app = app(base, KEY);
        let found = tauri::async_runtime::block_on(look(app.handle()));
        found
            .map(|update| update.map(|update| update.version))
            .map_err(|failure| failure.kind)
    }

    fn fetched(base: &str, key: &str) -> Result<Vec<u8>, &'static str> {
        let app = app(base, key);
        let told = Arc::new(Mutex::new(Vec::new()));
        let tells = told.clone();
        let bytes = tauri::async_runtime::block_on(async {
            let update = look(app.handle()).await?.expect("an update");
            fetch(app.handle(), update, |one| {
                tells.lock().unwrap().push(one.done)
            })
            .await
        });
        if let Ok(bytes) = &bytes {
            assert_eq!(told.lock().unwrap().last(), Some(&(bytes.len() as u64)));
        }
        bytes.map_err(|failure| failure.kind)
    }

    #[test]
    fn only_a_newer_version_is_an_update() {
        assert_eq!(found(&release("1.0.1", FILE)), Ok(Some("1.0.1".into())));
        assert_eq!(found(&release("1.0.0", FILE)), Ok(None));
        assert_eq!(found(&release("0.9.9", FILE)), Ok(None));
    }

    #[test]
    fn macos_replaces_the_app_only_in_applications() {
        let is = |path: &str| is_in_applications(Path::new(path));
        assert!(is("/Applications/Agent Map.app/Contents/MacOS/agent-map"));
        assert!(is(
            "/Users/me/Applications/Agent Map.app/Contents/MacOS/agent-map"
        ));
        assert!(!is(
            "/Volumes/Agent Map/Agent Map.app/Contents/MacOS/agent-map"
        ));
        assert!(!is(
            "/private/var/folders/a/T/AppTranslocation/b/d/Agent Map.app/Contents/MacOS/agent-map"
        ));
        assert!(!is(
            "/Users/me/Downloads/Agent Map.app/Contents/MacOS/agent-map"
        ));
    }

    #[test]
    fn linux_replaces_only_the_appimage_it_runs_from() {
        let is_own = |program: &str, appimage: Option<&str>, appdir: Option<&str>| {
            is_own_appimage(
                Path::new(program),
                appimage.map(OsStr::new),
                appdir.map(Path::new),
            )
        };
        let (file, mount) = (Some("/home/a/Map.AppImage"), Some("/tmp/.mount_MapAbc"));
        assert!(is_own("/tmp/.mount_MapAbc/usr/bin/agent-map", file, mount));
        assert!(!is_own("/usr/bin/agent-map", None, None));
        // Started by another program that is an AppImage.
        assert!(!is_own("/usr/bin/agent-map", file, mount));
        assert!(!is_own("/tmp/.mount_MapAbc/usr/bin/agent-map", None, mount));
        assert!(!is_own("/tmp/.mount_MapAbc/usr/bin/agent-map", file, None));
    }

    #[test]
    fn a_release_with_nothing_for_this_system_says_so() {
        let release = |version: &'static str| {
            serve(move |_, base| {
                let one = json!({ "signature": SIGNATURE, "url": format!("{base}/setup.exe") });
                let all = json!({ "version": version, "platforms": { "other-x86_64": one } });
                (200, all.to_string())
            })
        };
        assert_eq!(found(&release("9.9.9")), Err("noBuild"));
        // Nothing newer is nothing to have a build of.
        assert_eq!(found(&release("1.0.0")), Ok(None));
    }

    #[test]
    fn tells_apart_nothing_published_nonsense_and_no_answer() {
        assert_eq!(
            found(&serve(|_, _| (404, String::new()))),
            Err("unpublished")
        );
        for body in ["<html>", "{}", r#"{"version":"soon","platforms":{}}"#] {
            let base = serve(move |_, _| (200, body.into()));
            assert_eq!(found(&base), Err("unreadable"), "{body}");
        }
        // A port just given up, where nothing listens.
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        assert_eq!(found(&format!("http://{port}")), Err("offline"));
    }

    #[test]
    fn gives_only_what_the_key_signed_as_that_version() {
        assert_eq!(fetched(&release("9.9.9", FILE), KEY), Ok(FILE.into()));
        let changed = release("9.9.9", "not an installer!");
        assert_eq!(fetched(&changed, KEY), Err("signature"));
        // An old, well signed installer passed off as a newer one.
        assert_eq!(fetched(&release("9.9.10", FILE), KEY), Err("signature"));
        assert_eq!(fetched(&release("9.9.9", ""), KEY), Err("download"));
        assert_eq!(
            fetched(&release("9.9.9", FILE), "nonsense"),
            Err("signature")
        );
    }

    #[test]
    fn without_a_key_it_still_looks_and_installs_nothing() {
        let base = release("9.9.9", FILE);
        assert_eq!(fetched(&base, ""), Err("noKey"));
    }

    #[test]
    fn saves_the_history_before_the_installer_starts_and_tells_when_it_does_not() {
        let folder = std::env::temp_dir().join(format!("agent-map-update-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        let store = history::Store::new(folder.clone());
        // The second is not written yet: at least ten seconds lie between two writes.
        for text in ["first", "last"] {
            store.keep(text.into());
            store.flush_due().unwrap();
        }
        let failed = hand_over(&store, || {
            let saved = std::fs::read_to_string(folder.join("history.json")).unwrap();
            assert_eq!(saved, "last");
            Err("refused to start".into())
        })
        .unwrap_err();
        assert_eq!(
            (failed.kind, &*failed.detail),
            ("install", "refused to start")
        );
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn one_at_a_time() {
        let updates = Updates::default();
        let first = updates.claim().ok().unwrap();
        assert_eq!(updates.claim().err().unwrap().kind, "busy");
        drop(first);
        assert!(updates.claim().is_ok());
    }
}
