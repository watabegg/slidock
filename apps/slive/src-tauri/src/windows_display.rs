pub fn display_name(name: &str) -> String {
    match name.strip_prefix(r"\\.\DISPLAY") {
        Some(n) if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) => {
            format!("ディスプレイ {n}")
        }
        _ => name.to_owned(),
    }
}

// Tauri positions the outer frame but resizes the client area. All values are physical pixels.
pub fn fit_axis(position: i32, outer: u32, inner: u32, start: i32, length: u32) -> (i32, u32) {
    let last = start.saturating_add_unsigned(length.saturating_sub(outer));
    let excess = outer.saturating_sub(length);
    (
        position.clamp(start, last),
        inner.saturating_sub(excess).max(1),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_only_numbered_windows_devices() {
        assert_eq!(display_name(r"\\.\DISPLAY1"), "ディスプレイ 1");
        assert_eq!(display_name(r"\\.\DISPLAY12"), "ディスプレイ 12");
        for name in [r"\\.\DISPLAY", r"\\.\DISPLAY1\Monitor0", "DELL U2720Q"] {
            assert_eq!(display_name(name), name);
        }
    }

    #[test]
    fn fits_outer_frame_above_taskbar_and_keeps_fitting_axis() {
        assert_eq!(fit_axis(52, 1196, 1180, 0, 1280), (52, 1180));
        assert_eq!(fit_axis(0, 820, 820, 0, 752), (0, 752));
        assert_eq!(fit_axis(0, 939, 900, 48, 752), (48, 713));
    }

    #[test]
    fn moves_without_shrinking_on_offset_monitor() {
        assert_eq!(fit_axis(-500, 980, 960, -1280, 1280), (-980, 960));
        assert_eq!(fit_axis(-1280, 980, 960, -1232, 1232), (-1232, 960));
    }
}
