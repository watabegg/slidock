use crate::commands::{Runtime, require_presenter};
use serde::Serialize;
use slive_core::{UiError, UiErrorCode};
use tauri::{Emitter, Manager, WebviewWindow};
use tauri_runtime::ResizeDirection;

const EDGE_RESIZE: bool = true;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PresenterWindowState {
    platform: &'static str,
    maximized: bool,
    fullscreen: bool,
    edge_resize: bool,
}

fn read(window: &WebviewWindow) -> tauri::Result<PresenterWindowState> {
    #[cfg(target_os = "linux")]
    let (maximized, fullscreen) = {
        use gtk::{gdk::WindowState, prelude::*};
        let gtk = window.gtk_window()?;
        let fullscreen = gtk
            .window()
            .is_some_and(|gdk| gdk.state().contains(WindowState::FULLSCREEN));
        (gtk.is_maximized(), fullscreen)
    };
    #[cfg(not(target_os = "linux"))]
    let (maximized, fullscreen) = (window.is_maximized()?, window.is_fullscreen()?);
    Ok(PresenterWindowState {
        platform: if cfg!(target_os = "linux") {
            "linux"
        } else if cfg!(target_os = "windows") {
            "windows"
        } else {
            "other"
        },
        maximized,
        fullscreen,
        edge_resize: EDGE_RESIZE,
    })
}

pub(crate) fn refresh(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("presenter") else {
        return;
    };
    let Ok(current) = read(&window) else { return };
    let state = app.state::<Runtime>();
    if let Ok(mut previous) = state.presenter_window.try_lock() {
        if *previous != Some(current) {
            *previous = Some(current);
            let _ = app.emit_to("presenter", "presenter-window-state", current);
        }
    };
}

fn failed(error: tauri::Error) -> UiError {
    eprintln!("presenter window: {error}");
    UiErrorCode::WindowFailed.into()
}

#[tauri::command]
pub(crate) fn presenter_window_get(window: WebviewWindow) -> Result<PresenterWindowState, UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    read(&window).map_err(failed)
}

#[tauri::command]
pub(crate) fn presenter_window_minimize(window: WebviewWindow) -> Result<(), UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    window.minimize().map_err(failed)
}

#[tauri::command]
pub(crate) fn presenter_window_toggle_maximize(window: WebviewWindow) -> Result<(), UiError> {
    let state = presenter_window_get(window.clone())?;
    if state.fullscreen {
        return Ok(());
    }
    if state.maximized {
        window.unmaximize()
    } else {
        window.maximize()
    }
    .map_err(failed)?;
    refresh(window.app_handle());
    Ok(())
}

#[tauri::command]
pub(crate) fn presenter_window_start_resize(
    window: WebviewWindow,
    edge: ResizeDirection,
) -> Result<(), UiError> {
    let state = presenter_window_get(window.clone())?;
    if !state.edge_resize || state.fullscreen || state.maximized {
        return Ok(());
    }
    window
        .as_ref()
        .window()
        .start_resize_dragging(edge)
        .map_err(failed)
}

#[tauri::command]
pub(crate) fn app_exit(window: WebviewWindow) -> Result<(), UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    window.app_handle().exit(0);
    Ok(())
}
