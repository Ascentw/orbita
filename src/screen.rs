//! Where the window opens. Windows cascades each new window and may leave the
//! footer behind the taskbar.
use windows_sys::Win32::{
    Foundation::RECT,
    UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETWORKAREA},
};

/// Primary monitor without the taskbar, in physical pixels.
pub(crate) fn work_area() -> Option<RECT> {
    let mut area = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let ok = unsafe { SystemParametersInfoW(SPI_GETWORKAREA, 0, (&raw mut area).cast(), 0) };
    (ok != 0 && area.right > area.left && area.bottom > area.top).then_some(area)
}

/// Centers the window. One larger than the area keeps its title bar reachable.
pub(crate) fn centered(area: RECT, width: u32, height: u32) -> (i32, i32) {
    let x = (area.right - area.left - width as i32) / 2;
    let y = (area.bottom - area.top - height as i32) / 2;
    (area.left + x.max(0), area.top + y.max(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    const DESK: RECT = RECT {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1032,
    };

    #[test]
    fn window_opens_centered_above_the_taskbar() {
        let (x, y) = centered(DESK, 1336, 869);
        assert_eq!((x, y), (292, 81));
        assert!(y + 869 <= DESK.bottom);
    }
    #[test]
    fn taskbar_on_the_left_or_top_is_respected() {
        let area = RECT {
            left: 72,
            top: 48,
            right: 1920,
            bottom: 1080,
        };
        assert_eq!(centered(area, 1336, 869), (328, 129));
    }
    #[test]
    fn oversized_window_keeps_the_title_bar_visible() {
        assert_eq!(centered(DESK, 2400, 1200), (0, 0));
    }
    #[test]
    fn this_computer_reports_a_usable_area() {
        assert!(work_area().is_some());
    }
}
