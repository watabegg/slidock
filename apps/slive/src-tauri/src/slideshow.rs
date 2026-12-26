use crate::commands::{Runtime, emit_session, emit_switch, require_presenter, require_window};
use slive::slideshow_state::{Actual, Operation, Phase, Request, SlideshowState};
use slive_core::{UiError, UiErrorCode};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, WebviewWindow};

const CHECK_INTERVAL: Duration = Duration::from_millis(150);
const CHECK_LIMIT: Duration = Duration::from_secs(2);
const OBSERVE_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Default)]
pub(crate) struct Slideshow {
    pub(crate) state: SlideshowState,
    deadline: Option<Instant>,
    last_observation: Option<Instant>,
}

#[cfg(target_os = "linux")]
fn observe(window: &WebviewWindow) -> Actual {
    use gtk::{gdk::WindowState, prelude::*};
    let Ok(gtk) = window.gtk_window() else {
        return Actual::default();
    };
    if !gtk.is_visible() {
        return Actual {
            visible: Some(false),
            ..Actual::default()
        };
    }
    let Some(surface) = gtk.window() else {
        return Actual::default();
    };
    let flags = surface.state();
    let visible = gtk.is_mapped()
        && surface.is_viewable()
        && !flags.intersects(WindowState::WITHDRAWN | WindowState::ICONIFIED);
    let display = surface.display();
    let monitor = visible
        .then(|| display.monitor_at_window(&surface))
        .flatten();
    let index = monitor.as_ref().and_then(|monitor| {
        (0..display.n_monitors()).find(|&index| display.monitor(index).as_ref() == Some(monitor))
    });
    Actual {
        visible: Some(visible),
        fullscreen: Some(flags.contains(WindowState::FULLSCREEN)),
        display_index: index.map(|i| i as usize),
        display_name: monitor.and_then(|m| m.model().map(|s| s.to_string())),
    }
}

#[cfg(target_os = "windows")]
fn observe(window: &WebviewWindow) -> Actual {
    let visible = window.is_visible().ok().and_then(|visible| {
        if visible {
            window.is_minimized().ok().map(|minimized| !minimized)
        } else {
            Some(false)
        }
    });
    let mut actual = Actual {
        visible,
        ..Actual::default()
    };
    if visible != Some(true) {
        return actual;
    }
    let (Ok(pos), Ok(size), Ok(Some(current)), Ok(monitors)) = (
        window.outer_position(),
        window.outer_size(),
        window.current_monitor(),
        window.available_monitors(),
    ) else {
        return actual;
    };
    let same_rect = |monitor: &tauri::Monitor| {
        monitor.position() == current.position() && monitor.size() == current.size()
    };
    // Require the center to lie on the same unique monitor reported by the OS.
    let center = (
        i64::from(pos.x) + i64::from(size.width) / 2,
        i64::from(pos.y) + i64::from(size.height) / 2,
    );
    let mut containing = monitors.iter().enumerate().filter(|(_, monitor)| {
        let origin = monitor.position();
        let width = i64::from(monitor.size().width);
        let height = i64::from(monitor.size().height);
        (0..width).contains(&(center.0 - i64::from(origin.x)))
            && (0..height).contains(&(center.1 - i64::from(origin.y)))
    });
    if let Some((index, monitor)) = containing.next() {
        if same_rect(monitor) && containing.next().is_none() {
            actual.display_index = Some(index);
            actual.display_name = crate::window::display_name(monitor);
            actual.fullscreen = Some(&pos == monitor.position() && &size == monitor.size());
        }
    }
    actual
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn observe(window: &WebviewWindow) -> Actual {
    Actual {
        visible: window.is_visible().ok(),
        ..Actual::default()
    }
}

fn audience(app: &tauri::AppHandle) -> Result<WebviewWindow, UiError> {
    app.get_webview_window("audience")
        .ok_or_else(|| UiErrorCode::DisplayFailed.into())
}

fn emit(app: &tauri::AppHandle, slideshow: &mut Slideshow, previous: &SlideshowState) {
    if slideshow.state != *previous {
        slideshow.state.revision += 1;
        for label in ["presenter", "audience"] {
            if let Err(error) = app.emit_to(label, "slideshow-state", &slideshow.state) {
                eprintln!("slideshow-state event for {label}: {error}");
            }
        }
    }
}

pub(crate) fn start_observing(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(CHECK_INTERVAL);
            let handle = app.clone();
            if app
                .run_on_main_thread(move || refresh_inner(&handle, false))
                .is_err()
            {
                break;
            }
        }
    });
}

pub(crate) fn refresh(app: &tauri::AppHandle) {
    refresh_inner(app, true);
}

fn refresh_inner(app: &tauri::AppHandle, force: bool) {
    let runtime = app.state::<Runtime>();
    let Ok(mut slideshow) = runtime.slideshow.try_lock() else {
        return;
    };
    if !force
        && slideshow.state.busy.is_none()
        && slideshow
            .last_observation
            .is_some_and(|last| last.elapsed() < OBSERVE_INTERVAL)
    {
        return;
    }
    slideshow.last_observation = Some(Instant::now());
    let previous = slideshow.state.clone();
    let actual = audience(app).map_or_else(|_| Actual::default(), |window| observe(&window));
    let expired = slideshow
        .deadline
        .is_some_and(|deadline| Instant::now() >= deadline);
    if slideshow.state.busy == Some(Operation::End) {
        if actual.visible == Some(false) || expired {
            finish_end(app, &runtime, &mut slideshow, actual, false);
        } else {
            slideshow.state.actual = actual;
        }
    } else if slideshow.state.request.is_some() || previous.phase != Phase::Hidden {
        slideshow.state.observe(actual, expired);
    } else {
        slideshow.state.actual = actual;
    }
    emit(app, &mut slideshow, &previous);
}

#[tauri::command]
pub(crate) fn slideshow_get(
    window: WebviewWindow,
    runtime: tauri::State<Runtime>,
) -> Result<SlideshowState, UiError> {
    require_window(&window).map_err(|_| UiErrorCode::Forbidden)?;
    let slideshow = runtime
        .slideshow
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    Ok(slideshow.state.clone())
}

fn setup_operation(runtime: &Runtime, slideshow: &Slideshow) -> Result<(), UiError> {
    let controller = runtime
        .controller
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    if slideshow.state.busy.is_some() || controller.deck_switch.is_pending() {
        return Err(UiErrorCode::Busy.into());
    }
    if !controller.has_opened_deck {
        return Err(UiErrorCode::Unavailable.into());
    }
    Ok(())
}

fn request(
    display_index: Option<usize>,
    monitors: &[tauri::Monitor],
    fullscreen: bool,
) -> Result<Request, UiError> {
    let display_name = display_index
        .map(|index| monitors.get(index).ok_or(UiErrorCode::InvalidRequest))
        .transpose()?
        .and_then(crate::window::display_name);
    Ok(Request {
        display_index,
        display_name,
        fullscreen,
    })
}

fn place(
    window: &WebviewWindow,
    position: Option<tauri::PhysicalPosition<i32>>,
    fullscreen: bool,
) -> tauri::Result<()> {
    window.set_fullscreen(false)?;
    if let Some(position) = position {
        // A compositor can refuse placement while still allowing the slideshow.
        if let Err(error) = window.set_position(position) {
            eprintln!("slideshow placement: {error}");
        }
    }
    window.show()?;
    if window.is_minimized().unwrap_or(false) {
        window.unminimize()?;
    }
    // Fit the restored bounds before entering fullscreen so Escape restores them too.
    #[cfg(windows)]
    crate::window::fit_to_work_area(window, position);
    if fullscreen {
        if let Some(position) = position {
            return window.set_fullscreen_on_monitor(tauri::PhysicalPosition::new(
                f64::from(position.x),
                f64::from(position.y),
            ));
        }
    }
    window.set_fullscreen(fullscreen)
}

fn begin(
    app: &tauri::AppHandle,
    slideshow: &mut Slideshow,
    audience: &WebviewWindow,
    operation: Operation,
    request: Request,
    position: Option<tauri::PhysicalPosition<i32>>,
) -> Result<SlideshowState, UiError> {
    let previous = slideshow.state.clone();
    let fullscreen = request.fullscreen;
    slideshow.state.begin(operation, request)?;
    slideshow.deadline = Some(Instant::now() + CHECK_LIMIT);
    emit(app, slideshow, &previous);
    if let Err(error) = place(audience, position, fullscreen) {
        eprintln!("slideshow {operation:?}: {error}");
        let previous = slideshow.state.clone();
        slideshow.state.observe(observe(audience), true);
        slideshow.state.error = Some(UiErrorCode::DisplayFailed.into());
        slideshow.state.failed_operation = Some(operation);
        emit(app, slideshow, &previous);
    }
    Ok(slideshow.state.clone())
}

fn display_failed(error: tauri::Error) -> UiError {
    eprintln!("slideshow window: {error}");
    UiErrorCode::DisplayFailed.into()
}

#[tauri::command]
pub(crate) fn slideshow_apply(
    window: WebviewWindow,
    app: tauri::AppHandle,
    runtime: tauri::State<Runtime>,
    display_index: Option<usize>,
    fullscreen: bool,
) -> Result<SlideshowState, UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    let mut slideshow = runtime
        .slideshow
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    setup_operation(&runtime, &slideshow)?;
    let audience = audience(&app)?;
    let monitors = window.available_monitors().map_err(display_failed)?;
    let request = request(display_index, &monitors, fullscreen)?;
    let position = display_index.map(|index| *monitors[index].position());
    begin(
        &app,
        &mut slideshow,
        &audience,
        Operation::Apply,
        request,
        position,
    )
}

#[tauri::command]
pub(crate) fn slideshow_swap(
    window: WebviewWindow,
    app: tauri::AppHandle,
    runtime: tauri::State<Runtime>,
) -> Result<SlideshowState, UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    let mut slideshow = runtime
        .slideshow
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    setup_operation(&runtime, &slideshow)?;
    let audience = audience(&app)?;
    let monitors = window.available_monitors().map_err(display_failed)?;
    if monitors.len() < 2 || slideshow.state.actual.visible != Some(true) {
        return Err(UiErrorCode::Unavailable.into());
    }
    let presenter_actual = observe(&window);
    let current_audience = slideshow.state.actual.display_index;
    let fullscreen = slideshow
        .state
        .actual
        .fullscreen
        .or_else(|| {
            slideshow
                .state
                .request
                .as_ref()
                .map(|request| request.fullscreen)
        })
        .unwrap_or(false);
    let request = request(presenter_actual.display_index, &monitors, fullscreen)?;
    let presenter_position = window.outer_position().map_err(display_failed)?;
    let audience_position = audience.outer_position().map_err(display_failed)?;
    // Position is only a placement request. The displayed state comes from observation.
    if let Err(error) = window.set_position(audience_position) {
        eprintln!("presenter swap placement ({current_audience:?}): {error}");
    }
    begin(
        &app,
        &mut slideshow,
        &audience,
        Operation::Swap,
        request,
        Some(presenter_position),
    )
}

fn finish_end(
    app: &tauri::AppHandle,
    runtime: &Runtime,
    slideshow: &mut Slideshow,
    actual: Actual,
    hide_failed: bool,
) {
    let hidden = actual.visible == Some(false);
    if hidden {
        if let Ok(mut controller) = runtime.controller.lock() {
            if controller.clear_blackout() {
                emit_session(app, &controller.session);
            }
        }
    }
    slideshow.state.finish_end(actual, hide_failed || !hidden);
    slideshow.deadline = None;
}

pub(crate) fn end(app: &tauri::AppHandle) -> Result<SlideshowState, UiError> {
    let runtime = app.state::<Runtime>();
    let mut slideshow = runtime
        .slideshow
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    {
        let mut controller = runtime
            .controller
            .lock()
            .map_err(|_| UiErrorCode::Unavailable)?;
        if controller.cancel_deck() {
            emit_switch(app, &controller.deck_switch);
        }
    }
    if slideshow.state.busy == Some(Operation::End)
        || (slideshow.state.phase == Phase::Hidden && slideshow.state.request.is_none())
    {
        return Ok(slideshow.state.clone());
    }
    let audience = audience(app)?;
    let previous = slideshow.state.clone();
    if let Err(error) = audience.set_fullscreen(false) {
        eprintln!("slideshow fullscreen exit: {error}");
    }
    let result = audience.hide();
    let actual = observe(&audience);
    if result.is_err() || actual.visible == Some(false) {
        finish_end(app, &runtime, &mut slideshow, actual, result.is_err());
    } else {
        slideshow.state.busy = Some(Operation::End);
        slideshow.deadline = Some(Instant::now() + CHECK_LIMIT);
    }
    emit(app, &mut slideshow, &previous);
    if let Err(error) = result {
        eprintln!("slideshow hide: {error}");
    }
    Ok(slideshow.state.clone())
}

#[tauri::command]
pub(crate) fn slideshow_end(
    window: WebviewWindow,
    app: tauri::AppHandle,
) -> Result<SlideshowState, UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    end(&app)
}
