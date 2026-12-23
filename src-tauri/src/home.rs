//! The person's home folder, by the same rule as the mod's (mod/hooks/register.ts), so that both agree
//! on `<home>/.agent-map`.

use std::{
    env,
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
};

fn told(windows: bool, of: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    // On Windows HOME stands in where there is no USERPROFILE, as it always has here.
    let names: &[&str] = if windows {
        &["USERPROFILE", "HOME"]
    } else {
        &["HOME"]
    };
    names
        .iter()
        .filter_map(|name| of(name))
        .map(PathBuf::from)
        .find(|home| home.is_absolute())
}

pub fn folder() -> Option<PathBuf> {
    told(cfg!(windows), |name| env::var_os(name))
}

/// Makes the app's folder where there is none, and closes it to the computer's other accounts: it tells
/// of projects, and not every home folder is closed. A link stays as it is, as what it leads to may be
/// shared on purpose. On Windows a folder in the home folder is closed already.
pub fn keep_private(folder: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        // With the mode from the start, so that it is never open for a moment.
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(folder)?;
        let found = fs::symlink_metadata(folder)?;
        if found.is_dir() && found.permissions().mode() & 0o077 != 0 {
            fs::set_permissions(folder, fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }
    #[cfg(not(unix))]
    fs::create_dir_all(folder)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn closes_its_own_folder_and_not_what_a_link_leads_to() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        let base =
            env::temp_dir().join(format!("agent-map-test-private-home-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (own, shared, link) = (base.join("own"), base.join("shared"), base.join("link"));
        fs::create_dir_all(&shared).unwrap();
        fs::set_permissions(&shared, fs::Permissions::from_mode(0o755)).unwrap();
        symlink(&shared, &link).unwrap();
        keep_private(&own).unwrap();
        assert_eq!(mode(&own), 0o700);
        fs::set_permissions(&own, fs::Permissions::from_mode(0o755)).unwrap();
        keep_private(&own).unwrap();
        assert_eq!(mode(&own), 0o700);
        keep_private(&link).unwrap();
        assert_eq!(mode(&shared), 0o755);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn takes_the_systems_own_and_no_relative_one() {
        let (windows, unix) = if cfg!(windows) {
            (r"C:\Users\me", r"C:\home\me")
        } else {
            ("/mnt/c/Users/me", "/home/me")
        };
        let both = |name: &str| match name {
            "USERPROFILE" => Some(windows.into()),
            "HOME" => Some(unix.into()),
            _ => None,
        };
        assert_eq!(told(true, both), Some(windows.into()));
        assert_eq!(told(false, both), Some(unix.into()));
        assert_eq!(told(false, |_| Some("me".into())), None);
        assert_eq!(told(true, |_| Some("".into())), None);
    }
}
