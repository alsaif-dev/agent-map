//! The window's two shapes: the full one, and the small one of the mini view.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{LogicalSize, Monitor, PhysicalPosition, PhysicalSize, State, WebviewWindow};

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

/// A window's place on the screens.
#[derive(Clone, Copy, Default, PartialEq, Debug, serde::Serialize, serde::Deserialize)]
pub struct Point {
    x: i32,
    y: i32,
}

/// Where the mini window belongs. It is kept on the screen from there, so one moved up to make room
/// goes back down when it shrinks.
#[derive(Default)]
pub struct Spot {
    /// Where the person has it.
    wanted: Point,
    /// Where it was read back when put last: found elsewhere, and not where it was asked to go either, the
    /// person has moved it.
    put: Point,
    /// Where it was asked to go then. On X11 the window gets there only after it is read back.
    asked: Point,
    /// When it was asked, until that is looked at once more.
    asked_at: Option<Instant>,
}

/// How long a new size takes to settle, at most.
const SETTLE: Duration = Duration::from_millis(400);

/// Whether to ask once more for its place. X11 may handle a move before the new size, and then keeps the
/// window on the screen by the old one.
fn is_due(spot: &mut Spot, now: Point, waited: Option<Duration>) -> bool {
    if waited.is_none_or(|waited| waited < SETTLE) {
        return false;
    }
    spot.asked_at = None;
    now != spot.asked
}

/// Whether a window found at `now` was moved there by the person.
fn is_moved(spot: &mut Spot, now: Point) -> bool {
    // It has arrived, so the place read back before says nothing any more.
    if now == spot.asked {
        spot.put = now;
    }
    now != spot.put
}

/// A screen's work area: (x, y, width, height).
type Area = (i32, i32, u32, u32);

/// The place nearest `at` where a window of this size is wholly inside one work area: the one it
/// covers most of, or else the closest. One larger than the area starts at its top left.
fn clamp(at: Point, (width, height): (u32, u32), areas: &[Area]) -> Point {
    let span = |start: i32, length: u32| (i64::from(start), i64::from(start) + i64::from(length));
    let (x, y) = (span(at.x, width), span(at.y, height));
    // How much two stretches share; below zero, how far apart they are.
    let shared = |a: (i64, i64), b: (i64, i64)| a.1.min(b.1) - a.0.max(b.0);
    let best = areas.iter().max_by_key(|area| {
        let across = shared(x, span(area.0, area.2));
        let down = shared(y, span(area.1, area.3));
        (across.max(0) * down.max(0), across.min(0) + down.min(0))
    });
    let Some(&(left, top, wide, high)) = best else {
        return at;
    };
    let inside = |value: i32, length: u32, start: i32, room: u32| {
        let last = i64::from(start) + i64::from(room) - i64::from(length);
        i64::from(value).min(last).max(i64::from(start)) as i32
    };
    Point {
        x: inside(at.x, width, left, wide),
        y: inside(at.y, height, top, high),
    }
}

fn work_areas(window: &WebviewWindow) -> tauri::Result<Vec<Area>> {
    Ok(window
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
        .collect())
}

fn position(window: &WebviewWindow) -> tauri::Result<Point> {
    let at = window.outer_position()?;
    Ok(Point { x: at.x, y: at.y })
}

/// Takes note of where the person has moved it.
fn follow(window: &WebviewWindow, spot: &mut Spot) -> tauri::Result<()> {
    let now = position(window)?;
    if is_moved(spot, now) {
        spot.wanted = now;
        spot.put = now;
        spot.asked = now;
        spot.asked_at = None;
    }
    Ok(())
}

/// How high the whole window is on the screen, its title bar with it.
fn with_frame(height: f64, scale: f64, frame: u32) -> u32 {
    (height * scale).round() as u32 + frame
}

/// Puts it where it belongs, as far as it then is wholly on a screen.
fn put(window: &WebviewWindow, spot: &mut Spot, size: (u32, u32)) -> tauri::Result<()> {
    let at = clamp(spot.wanted, size, &work_areas(window)?);
    window.set_position(PhysicalPosition::new(at.x, at.y))?;
    spot.asked = at;
    spot.asked_at = Some(Instant::now());
    spot.put = position(window)?;
    Ok(())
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
    Ok(is_on_screen(place, &work_areas(window)?))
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

/// Makes it small, and says where the full one was. `at` is where the small one was before; the
/// first time it goes where the full one is.
fn enter(window: &WebviewWindow, spot: &mut Spot, at: Option<Point>) -> tauri::Result<Place> {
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
    spot.wanted = at.unwrap_or(Point {
        x: place.x,
        y: place.y,
    });
    // Moved first: its size is then in the scale of the screen it is on.
    window.set_position(PhysicalPosition::new(spot.wanted.x, spot.wanted.y))?;
    window.set_size(LogicalSize::new(WIDTH, MIN_HEIGHT.0))?;
    let size = window.outer_size()?;
    put(window, spot, (size.width, size.height))?;
    Ok(place)
}

/// Gives the mini window the height of what it shows. False if it could not be sized just now.
fn size(window: &WebviewWindow, spot: &mut Spot, height: f64) -> tauri::Result<bool> {
    if window.is_minimized()? || window.is_maximized()? {
        return Ok(false);
    }
    follow(window, spot)?;
    let scale = window.scale_factor()?;
    let room = window.current_monitor()?.map_or(MAX_HEIGHT, |screen| {
        // Less the title bar.
        f64::from(screen.work_area().size.height) / scale - 40.0
    });
    let width = window.inner_size()?.to_logical::<f64>(scale).width;
    let height = height.min(MAX_HEIGHT).min(room).max(MIN_HEIGHT.0);
    let frame = window.outer_size()?.height.saturating_sub(window.inner_size()?.height);
    window.set_size(LogicalSize::new(width, height))?;
    // Its height is worked out, as X11 still tells the old one here.
    let whole = (window.outer_size()?.width, with_frame(height, scale, frame));
    put(window, spot, whole)?;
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
    let scale = window.scale_factor()?;
    // Moved first: on a screen of another scale, moving would change the size.
    if can_reach {
        window.set_position(PhysicalPosition::new(place.x, place.y))?;
    }
    let size = PhysicalSize::new(place.width, place.height);
    window.set_size(size)?;
    // Windows rescales a window that arrives on a screen of another scale, which undoes the size.
    if window.scale_factor()? != scale {
        window.set_size(size)?;
    }
    if !can_reach {
        window.center()?;
    }
    if place.maximized {
        window.maximize()?;
    }
    Ok(())
}

#[tauri::command]
pub fn enter_mini(
    window: WebviewWindow,
    spot: State<'_, Mutex<Spot>>,
    at: Option<Point>,
) -> Result<Place, String> {
    let mut spot = spot.lock().map_err(|e| e.to_string())?;
    enter(&window, &mut spot, at).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mini_height(
    window: WebviewWindow,
    spot: State<'_, Mutex<Spot>>,
    height: f64,
) -> Result<bool, String> {
    let mut spot = spot.lock().map_err(|e| e.to_string())?;
    size(&window, &mut spot, height).map_err(|e| e.to_string())
}

/// Where the mini window is, to be kept. None while it is minimized, which is no place of its own.
#[tauri::command]
pub fn mini_at(
    window: WebviewWindow,
    spot: State<'_, Mutex<Spot>>,
) -> Result<Option<Point>, String> {
    let mut spot = spot.lock().map_err(|e| e.to_string())?;
    if window.is_minimized().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    follow(&window, &mut spot).map_err(|e| e.to_string())?;
    let now = position(&window).map_err(|e| e.to_string())?;
    let waited = spot.asked_at.map(|at| at.elapsed());
    if is_due(&mut spot, now, waited) {
        let at = PhysicalPosition::new(spot.asked.x, spot.asked.y);
        window.set_position(at).map_err(|e| e.to_string())?;
    }
    Ok(Some(spot.wanted))
}

/// Makes it full again, and says where the small one was.
#[tauri::command]
pub fn leave_mini(
    window: WebviewWindow,
    spot: State<'_, Mutex<Spot>>,
    place: Option<Place>,
) -> Result<Point, String> {
    let mut spot = spot.lock().map_err(|e| e.to_string())?;
    if !window.is_minimized().map_err(|e| e.to_string())? {
        follow(&window, &mut spot).map_err(|e| e.to_string())?;
    }
    leave(&window, place).map_err(|e| e.to_string())?;
    Ok(spot.wanted)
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

    #[test]
    fn a_window_is_kept_wholly_on_a_screen() {
        let at = |x, y| Point { x, y };
        let screens = [(0, 0, 1920, 1040), (-1280, 0, 1280, 1000)];
        let kept = |x, y, height| clamp(at(x, y), (356, height), &screens);
        assert_eq!(kept(100, 100, 300), at(100, 100));
        // Below the taskbar and past the right edge.
        assert_eq!(kept(1800, 900, 300), at(1564, 740));
        // Past the left edge of the leftmost screen, and above the top.
        assert_eq!(kept(-1500, -40, 300), at(-1280, 0));
        // Across two screens, onto the one it is mostly on.
        assert_eq!(kept(-100, 50, 300), at(0, 50));
        // Far off every screen, onto the closest.
        assert_eq!(kept(5000, 3000, 300), at(1564, 740));
        // Taller than the screen starts at its top.
        assert_eq!(kept(100, 100, 2000), at(100, 0));
    }

    /// The spot after a move to `asked`, when `put` was read back.
    fn spot(put: Point, asked: Point) -> Spot {
        Spot {
            wanted: asked,
            put,
            asked,
            asked_at: None,
        }
    }

    const LOW: Point = Point { x: 1564, y: 932 };
    const HIGH: Point = Point { x: 1564, y: 686 };

    #[test]
    fn a_stale_read_after_a_move_is_not_the_persons_move() {
        // Grown: moved up, but read back where it was still.
        let mut grown = spot(LOW, HIGH);
        assert!(!is_moved(&mut grown, LOW));
        assert!(!is_moved(&mut grown, HIGH));
        // Shrunk again, the same way back down.
        let mut shrunk = spot(HIGH, LOW);
        assert!(!is_moved(&mut shrunk, HIGH));
        assert!(!is_moved(&mut shrunk, LOW));
    }

    #[test]
    fn a_place_not_reached_is_asked_for_once_more() {
        let mut shrunk = spot(HIGH, LOW);
        shrunk.asked_at = Some(Instant::now());
        // Not while the new size settles.
        assert!(!is_due(&mut shrunk, HIGH, Some(Duration::from_millis(10))));
        assert!(shrunk.asked_at.is_some());
        assert!(is_due(&mut shrunk, HIGH, Some(SETTLE)));
        assert!(shrunk.asked_at.is_none());
        assert!(!is_due(&mut shrunk, HIGH, None));
        // Nor once it is there.
        assert!(!is_due(&mut spot(HIGH, LOW), LOW, Some(SETTLE)));
    }

    #[test]
    fn it_goes_up_to_fit_and_down_again() {
        let screen = [(0, 0, 1920, 1080)];
        let at = |height| clamp(LOW, (340, with_frame(height, 1.0, 28)), &screen);
        assert_eq!(at(366.0), HIGH);
        assert_eq!(at(120.0), LOW);
        assert_eq!(with_frame(120.0, 1.5, 42), 222);
    }

    #[test]
    fn a_move_by_the_person_is_followed_also_back_to_where_it_was() {
        assert!(is_moved(&mut spot(LOW, HIGH), Point { x: 200, y: 300 }));
        // Once seen where it was asked to go, the old place is a place like any other.
        let mut grown = spot(LOW, HIGH);
        assert!(!is_moved(&mut grown, HIGH));
        assert!(is_moved(&mut grown, LOW));
    }

    #[test]
    fn a_move_read_back_at_once_is_told_as_before() {
        assert!(!is_moved(&mut spot(HIGH, HIGH), HIGH));
        assert!(is_moved(&mut spot(HIGH, HIGH), LOW));
        // A window manager may put it a little off what was asked.
        let off = Point { x: 1564, y: 690 };
        let mut near = spot(off, HIGH);
        assert!(!is_moved(&mut near, off));
        assert!(is_moved(&mut near, LOW));
    }
}
