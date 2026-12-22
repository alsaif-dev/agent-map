//! The window's two shapes: the full one, and the small one of the mini view.

use tauri::{LogicalSize, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

const WIDTH: f64 = 340.0;
const MIN_WIDTH: f64 = 320.0;
/// The least height of each shape; the full one's is also in tauri.conf.json.
const MIN_HEIGHT: (f64, f64) = (120.0, 360.0);
const MAX_HEIGHT: f64 = 640.0;

/// Where the full window was.
#[derive(Clone, Copy, serde::Serialize, serde::Deserialize)]
pub struct Place {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

/// Whether enough of its title bar is on a screen to take hold of. A screen is (x, y, width, height).
fn is_on_screen(place: &Place, screens: &[(i32, i32, u32, u32)]) -> bool {
    let x = i64::from(place.x) + i64::from(place.width / 2);
    let y = i64::from(place.y) + 16;
    screens.iter().any(|&(left, top, width, height)| {
        (i64::from(left)..i64::from(left) + i64::from(width)).contains(&x)
            && (i64::from(top)..i64::from(top) + i64::from(height)).contains(&y)
    })
}

fn can_reach(window: &WebviewWindow, place: &Place) -> tauri::Result<bool> {
    let screens: Vec<_> = window
        .available_monitors()?
        .iter()
        .map(Monitor::work_area)
        .map(|area| {
            (
                area.position.x,
                area.position.y,
                area.size.width,
                area.size.height,
            )
        })
        .collect();
    Ok(is_on_screen(place, &screens))
}

/// Neither minimized nor maximized, so that its size and position are its own.
fn settle(window: &WebviewWindow) -> tauri::Result<()> {
    if window.is_minimized()? {
        window.unminimize()?;
    }
    if window.is_maximized()? {
        window.unmaximize()?;
    }
    Ok(())
}

/// Makes it small, and says where the full one was. `at` is where one from an earlier run was.
fn enter(window: &WebviewWindow, at: Option<Place>) -> tauri::Result<Place> {
    if window.is_minimized()? {
        window.unminimize()?;
    }
    let maximized = window.is_maximized()?;
    settle(window)?;
    let position = window.outer_position()?;
    let size = window.inner_size()?;
    let place = Place {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized,
    };
    window.set_maximizable(false)?;
    window.set_min_size(Some(LogicalSize::new(MIN_WIDTH, MIN_HEIGHT.0)))?;
    if let Some(at) = at {
        if can_reach(window, &at)? {
            window.set_position(PhysicalPosition::new(at.x, at.y))?;
        }
    }
    window.set_size(LogicalSize::new(WIDTH, MIN_HEIGHT.0))?;
    Ok(place)
}

/// Gives the mini window the height of what it shows. False if it could not be sized just now.
fn size(window: &WebviewWindow, height: f64) -> tauri::Result<bool> {
    if window.is_minimized()? || window.is_maximized()? {
        return Ok(false);
    }
    let scale = window.scale_factor()?;
    let room = window.current_monitor()?.map_or(MAX_HEIGHT, |screen| {
        // Less the title bar.
        f64::from(screen.work_area().size.height) / scale - 40.0
    });
    let width = window.inner_size()?.to_logical::<f64>(scale).width;
    let height = height.min(MAX_HEIGHT).min(room).max(MIN_HEIGHT.0);
    window.set_size(LogicalSize::new(width, height))?;
    Ok(true)
}

fn leave(window: &WebviewWindow, place: Option<Place>) -> tauri::Result<()> {
    settle(window)?;
    window.set_maximizable(true)?;
    window.set_min_size(Some(LogicalSize::new(MIN_WIDTH, MIN_HEIGHT.1)))?;
    let Some(place) = place else {
        return window.set_size(LogicalSize::new(560.0, 760.0));
    };
    let can_reach = can_reach(window, &place)?;
    // Moved first: on a screen of another scale, moving would change the size.
    if can_reach {
        window.set_position(PhysicalPosition::new(place.x, place.y))?;
    }
    window.set_size(PhysicalSize::new(place.width, place.height))?;
    if !can_reach {
        window.center()?;
    }
    if place.maximized {
        window.maximize()?;
    }
    Ok(())
}

#[tauri::command]
pub fn enter_mini(window: WebviewWindow, at: Option<Place>) -> Result<Place, String> {
    enter(&window, at).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mini_height(window: WebviewWindow, height: f64) -> Result<bool, String> {
    size(&window, height).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn leave_mini(window: WebviewWindow, place: Option<Place>) -> Result<(), String> {
    leave(&window, place).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_off_every_screen_is_told_apart() {
        let at = |x, y| Place {
            x,
            y,
            width: 560,
            height: 760,
            maximized: false,
        };
        let screens = [(0, 0, 1920, 1040), (-1280, 0, 1280, 1000)];
        assert!(is_on_screen(&at(100, 100), &screens));
        assert!(is_on_screen(&at(-900, 20), &screens));
        assert!(!is_on_screen(&at(3000, 100), &screens));
        assert!(!is_on_screen(&at(100, -200), &screens));
        assert!(!is_on_screen(&at(100, 1100), &screens));
    }
}
