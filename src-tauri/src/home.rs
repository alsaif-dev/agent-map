//! The person's home folder, by the same rule as the mod's (mod/hooks/register.ts), so that both agree
//! on `<home>/.agent-map`.

use std::{env, ffi::OsString, path::PathBuf};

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

#[cfg(test)]
mod tests {
    use super::*;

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
