use crate::frame_status::{FrameAttempt, FramePhase, FrameRole, FrameStatus};
use serde::Serialize;
use slive::config::ConfigWriteLock;
use slive::input_forward::{PointerForward, PointerResync, PointerResyncOutcome};
use slive::local_notes::LocalNotesDocument;
use slive_core::{
    Action, Controller, Deck, DeckSwitch, Input, NotesDocument, Session, SidecarNotes,
    SwitchOutcome, UiError, UiErrorCode, ViewerRole,
};
use std::{collections::HashMap, fs, path::PathBuf, sync::Mutex};
use tauri::{Emitter, Manager, WebviewWindow};

pub(crate) struct Runtime {
    pub(crate) controller: Mutex<Controller>,
    pub(crate) slideshow: Mutex<crate::slideshow::Slideshow>,
    pub(crate) presenter_window: Mutex<Option<crate::window::PresenterWindowState>>,
    viewer_origin: String,
    viewer_base_path: String,
    player_schema_version: u64,
    pub(crate) config_path: PathBuf,
    base_config_path: PathBuf,
    notes: Mutex<HashMap<String, LocalNotesDocument>>,
    pub(crate) remote_origin: Option<String>,
    remote_notes: Mutex<Option<RemoteNotes>>,
    notes_evidence_recorded: std::sync::atomic::AtomicBool,
}
struct RemoteNotes {
    store: SidecarNotes,
    directory: PathBuf,
}

impl Runtime {
    pub(crate) fn new(
        controller: Controller,
        viewer_origin: String,
        viewer_base_path: String,
        player_schema_version: u64,
        config_path: PathBuf,
        base_config_path: PathBuf,
        notes: HashMap<String, LocalNotesDocument>,
        remote_origin: Option<String>,
    ) -> Self {
        Self {
            controller: Mutex::new(controller),
            slideshow: Mutex::default(),
            presenter_window: Mutex::default(),
            viewer_origin,
            viewer_base_path,
            player_schema_version,
            config_path,
            base_config_path,
            notes: Mutex::new(notes),
            remote_origin,
            remote_notes: Mutex::new(None),
            notes_evidence_recorded: std::sync::atomic::AtomicBool::new(false),
        }
    }

    pub(crate) fn configure_remote_notes(&self, directory: PathBuf) -> Result<(), String> {
        let store = SidecarNotes::new(directory.clone())?;
        *self
            .remote_notes
            .lock()
            .map_err(|error| error.to_string())? = Some(RemoteNotes { store, directory });
        Ok(())
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    session: Session,
    deck_switch: DeckSwitch,
    decks: Vec<Deck>,
    viewer_origin: String,
    viewer_base_path: String,
    player_schema_version: u64,
    notes_available: bool,
    notes_mode: &'static str,
    source_origin: Option<String>,
    source_base_path: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NoteView {
    text: String,
    revision: String,
    page: usize,
    deck_id: String,
    source_changed: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Display {
    index: usize,
    name: Option<String>,
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    scale: f64,
}
#[derive(Clone, Copy)]
enum CommandRole {
    Viewer,
    Presenter,
    Audience,
}

impl CommandRole {
    fn check(self, label: &str) -> Result<(), String> {
        let allowed = match self {
            Self::Viewer => matches!(label, "presenter" | "audience"),
            Self::Presenter => label == "presenter",
            Self::Audience => label == "audience",
        };
        if allowed {
            Ok(())
        } else {
            Err(match self {
                Self::Viewer => "command is restricted to native viewer windows",
                Self::Presenter => "presenter command",
                Self::Audience => "audience command",
            }
            .into())
        }
    }
}

pub(crate) fn require_window(window: &WebviewWindow) -> Result<(), String> {
    CommandRole::Viewer.check(window.label())
}

pub(crate) fn require_presenter(window: &WebviewWindow) -> Result<(), String> {
    CommandRole::Presenter.check(window.label())
}

fn require_audience(window: &WebviewWindow) -> Result<(), String> {
    CommandRole::Audience.check(window.label())
}

#[tauri::command]
pub(crate) fn snapshot(
    window: WebviewWindow,
    state: tauri::State<Runtime>,
) -> Result<Snapshot, String> {
    require_window(&window)?;
    let c = state.controller.lock().map_err(|e| e.to_string())?;
    let notes_available = !state.notes.lock().map_err(|e| e.to_string())?.is_empty()
        || state
            .remote_notes
            .lock()
            .map_err(|e| e.to_string())?
            .is_some();
    Ok(Snapshot {
        session: c.session.clone(),
        deck_switch: c.deck_switch.clone(),
        decks: c.decks.clone(),
        viewer_origin: state.viewer_origin.clone(),
        viewer_base_path: state.viewer_base_path.clone(),
        player_schema_version: state.player_schema_version,
        notes_available,
        notes_mode: if state.remote_origin.is_some() {
            "sidecar"
        } else {
            "markdown"
        },
        source_origin: state.remote_origin.clone(),
        source_base_path: state
            .remote_origin
            .as_ref()
            .map(|_| state.viewer_base_path.clone()),
    })
}
fn remote_note_identity(
    state: &Runtime,
    deck_id: &str,
    page: usize,
) -> Result<(String, String), String> {
    let origin = state.remote_origin.as_ref().ok_or("not a remote session")?;
    let controller = state.controller.lock().map_err(|e| e.to_string())?;
    let deck = controller
        .decks
        .iter()
        .find(|deck| deck.id == deck_id)
        .ok_or("unknown deck")?;
    if page == 0 || page > deck.click_totals.len() {
        return Err("page outside deck".into());
    }
    let key =
        slive_core::sidecar_notes::remote_note_key(origin, &state.viewer_base_path, deck_id, page);
    Ok((key, deck.revision.clone()))
}
#[tauri::command]
pub(crate) fn transition(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<Runtime>,
    mut input: Input,
) -> Result<Session, UiError> {
    require_window(&window).map_err(|_| UiErrorCode::Forbidden)?;
    input.source = window.label().to_string();
    // Lock in the same order as slideshow operations.
    let slideshow = state
        .slideshow
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    let mut c = state
        .controller
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    if matches!(input.action, Action::ToggleBlackout)
        && slideshow.state.actual.visible != Some(true)
    {
        return Ok(c.session.clone());
    }
    if c.apply(input)? {
        emit_session(&app, &c.session);
    }
    Ok(c.session.clone())
}

#[tauri::command]
pub(crate) fn pointer_forward(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<Runtime>,
    input: serde_json::Value,
) -> Result<bool, UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    let input: PointerForward =
        serde_json::from_value(input).map_err(|_| UiErrorCode::InvalidRequest)?;
    if !input.validate() {
        return Err(UiErrorCode::InvalidRequest.into());
    }
    emit_pointer(&app, &state, &input, false, |session| {
        input.in_scope(session)
    })
}

#[tauri::command]
pub(crate) fn pointer_resync(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<Runtime>,
    input: serde_json::Value,
) -> Result<bool, UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    let input: PointerResync =
        serde_json::from_value(input).map_err(|_| UiErrorCode::InvalidRequest)?;
    if !input.validate() {
        return Err(UiErrorCode::InvalidRequest.into());
    }
    emit_pointer(
        &app,
        &state,
        &input,
        matches!(input, PointerResync::Cancel(_)),
        |session| input.in_scope(session),
    )
}

fn emit_pointer(
    app: &tauri::AppHandle,
    state: &Runtime,
    input: &(impl serde::Serialize + Clone),
    cancellation: bool,
    in_scope: impl FnOnce(&Session) -> bool,
) -> Result<bool, UiError> {
    let slideshow = state
        .slideshow
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    let controller = state
        .controller
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    if !in_scope(&controller.session)
        || (!cancellation
            && (slideshow.state.actual.visible != Some(true)
                || controller.deck_switch.is_pending()))
    {
        return Ok(false);
    }
    app.emit_to("audience", "pointer-forward", input)
        .map_err(|_| UiErrorCode::Unavailable)?;
    Ok(true)
}

#[tauri::command]
pub(crate) fn pointer_resync_result(
    window: WebviewWindow,
    state: tauri::State<Runtime>,
    input: serde_json::Value,
) -> Result<(), UiError> {
    require_audience(&window).map_err(|_| UiErrorCode::Forbidden)?;
    let input: PointerResyncOutcome =
        serde_json::from_value(input).map_err(|_| UiErrorCode::InvalidRequest)?;
    if !input.validate() {
        return Err(UiErrorCode::InvalidRequest.into());
    }
    let controller = state
        .controller
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    if !input.in_scope(&controller.session) {
        return Ok(());
    }
    window
        .emit_to("presenter", "pointer-resync-result", input)
        .map_err(|_| UiErrorCode::Unavailable.into())
}

pub(crate) fn emit_session(app: &tauri::AppHandle, session: &Session) {
    if let Err(error) = app.emit("session", session) {
        eprintln!("session event: {error}");
    }
    println!("SESSION {}", serde_json::to_string(session).unwrap());
}

pub(crate) fn emit_switch(app: &tauri::AppHandle, switch: &DeckSwitch) {
    if let Err(error) = app.emit("deck-switch", switch) {
        eprintln!("deck-switch event: {error}");
    }
}

#[tauri::command]
pub(crate) fn deck_switch_request(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<Runtime>,
    deck_id: String,
) -> Result<DeckSwitch, UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    let slideshow = state
        .slideshow
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    let mut c = state
        .controller
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    let id = c.request_deck(
        &deck_id,
        slideshow.state.phase != slive::slideshow_state::Phase::Hidden,
    )?;
    emit_switch(&app, &c.deck_switch);
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(15));
        let state = app.state::<Runtime>();
        if let Ok(mut c) = state.controller.lock() {
            if c.expire_deck(id) {
                emit_switch(&app, &c.deck_switch);
            }
        };
    });
    Ok(c.deck_switch.clone())
}

#[tauri::command]
pub(crate) fn deck_switch_report(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<Runtime>,
    request_id: u64,
    outcome: SwitchOutcome,
) -> Result<(), UiError> {
    require_window(&window).map_err(|_| UiErrorCode::Forbidden)?;
    let role = if window.label() == "presenter" {
        ViewerRole::Presenter
    } else {
        ViewerRole::Audience
    };
    let mut c = state
        .controller
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    let revision = c.session.session_revision;
    if c.report_deck(request_id, role, outcome) {
        if c.session.session_revision != revision {
            emit_session(&app, &c.session);
        }
        emit_switch(&app, &c.deck_switch);
    }
    Ok(())
}

pub(crate) fn note_error(message: String, fallback: UiErrorCode) -> UiError {
    eprintln!("note operation: {message}");
    slive::note_error_code(&message, fallback).into()
}

#[tauri::command]
pub(crate) fn read_notes(
    window: WebviewWindow,
    state: tauri::State<Runtime>,
    deck_id: String,
    page: usize,
) -> Result<NoteView, UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    read_note(&state, deck_id, page)
        .map_err(|message| note_error(message, UiErrorCode::NoteReadFailed))
}

fn read_note(state: &Runtime, deck_id: String, page: usize) -> Result<NoteView, String> {
    if state.remote_origin.is_some() {
        let (url, source_revision) = remote_note_identity(&state, &deck_id, page)?;
        let store = state.remote_notes.lock().map_err(|e| e.to_string())?;
        let note = store
            .as_ref()
            .ok_or("local note store unavailable")?
            .store
            .read(&url, &source_revision)?;
        return Ok(NoteView {
            text: note.text,
            revision: note.revision,
            page,
            deck_id,
            source_changed: note.source_changed,
        });
    }
    let notes = state.notes.lock().map_err(|e| e.to_string())?;
    let d = notes
        .get(&deck_id)
        .ok_or("deck has no local source mapping")?;
    Ok(NoteView {
        text: d.read(page)?,
        revision: d.revision().to_owned(),
        page,
        deck_id,
        source_changed: false,
    })
}
#[tauri::command]
pub(crate) fn save_notes(
    window: WebviewWindow,
    state: tauri::State<Runtime>,
    deck_id: String,
    page: usize,
    expected_revision: String,
    text: String,
) -> Result<String, UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    save_note(&state, deck_id, page, expected_revision, text)
        .map_err(|message| note_error(message, UiErrorCode::NoteSaveFailed))
}

fn save_note(
    state: &Runtime,
    deck_id: String,
    page: usize,
    expected_revision: String,
    text: String,
) -> Result<String, String> {
    if state.remote_origin.is_some() {
        let (url, source_revision) = remote_note_identity(&state, &deck_id, page)?;
        let store = state.remote_notes.lock().map_err(|e| e.to_string())?;
        let note = store
            .as_ref()
            .ok_or("local note store unavailable")?
            .store
            .save(&url, &source_revision, &expected_revision, &text)?;
        return Ok(note.revision);
    }
    let _config_lock = ConfigWriteLock::acquire(&state.config_path)?;
    let mut notes = state.notes.lock().map_err(|e| e.to_string())?;
    let document = notes
        .get_mut(&deck_id)
        .ok_or("deck has no local source mapping")?;
    let record = std::env::var_os("NATIVE_POC_QA").is_some()
        && !state
            .notes_evidence_recorded
            .swap(true, std::sync::atomic::Ordering::SeqCst);
    let evidence = state
        .config_path
        .parent()
        .ok_or("config path has no parent directory")?;
    if record {
        fs::write(evidence.join("notes-before.md"), document.source_bytes())
            .map_err(|e| e.to_string())?;
    }
    let config = slive::config::load(&state.config_path)?.config;
    let revision = document.save(
        &deck_id,
        page,
        &expected_revision,
        &text,
        config,
        |updated| slive::preferences::write_json(&state.config_path, updated),
    )?;
    if record {
        fs::write(evidence.join("notes-after.md"), document.source_bytes())
            .map_err(|e| e.to_string())?;
    }
    Ok(revision)
}
#[tauri::command]
pub(crate) fn qa_reopen_notes(
    window: WebviewWindow,
    state: tauri::State<Runtime>,
    deck_id: String,
    page: usize,
) -> Result<NoteView, String> {
    require_presenter(&window)?;
    if std::env::var_os("NATIVE_POC_QA").is_none() {
        return Err("QA is not enabled".into());
    }
    if state.remote_origin.is_some() {
        let (url, source_revision) = remote_note_identity(&state, &deck_id, page)?;
        let directory = state
            .remote_notes
            .lock()
            .map_err(|e| e.to_string())?
            .as_ref()
            .ok_or("local note store unavailable")?
            .directory
            .clone();
        let note = SidecarNotes::new(directory)?.read(&url, &source_revision)?;
        return Ok(NoteView {
            text: note.text,
            revision: note.revision,
            page,
            deck_id,
            source_changed: note.source_changed,
        });
    }
    let config = slive::config::load(&state.config_path)?.config;
    let document = NotesDocument::open(
        config.notes.get(&deck_id).ok_or("mapping missing")?.clone(),
        &config.approved_source_root,
    )?;
    Ok(NoteView {
        text: document.read(page)?,
        revision: document.revision().to_string(),
        deck_id,
        page,
        source_changed: false,
    })
}
#[cfg(target_os = "linux")]
#[tauri::command]
pub(crate) async fn capture(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, Runtime>,
    label: String,
    name: String,
    focus: Option<bool>,
) -> Result<String, String> {
    require_presenter(&window)?;
    if !matches!(label.as_str(), "audience" | "presenter")
        || name.is_empty()
        || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("invalid fixed capture target".into());
    }
    let target = app.get_webview_window(&label).ok_or("viewer missing")?;
    let image_name = format!("{name}-{label}.png");
    let output = state
        .config_path
        .parent()
        .ok_or("config path has no parent directory")?
        .join(&image_name);
    target.show().map_err(|e| e.to_string())?;
    if focus.unwrap_or(true) {
        target.set_focus().map_err(|e| e.to_string())?;
    }
    tauri::async_runtime::spawn_blocking(|| {
        std::thread::sleep(std::time::Duration::from_millis(500))
    })
    .await
    .map_err(|e| e.to_string())?;
    let (send, mut receive) = tauri::async_runtime::channel(1);
    target
        .with_webview(move |webview| {
            use webkit2gtk::WebViewExt;
            webview.inner().snapshot(
                webkit2gtk::SnapshotRegion::Visible,
                webkit2gtk::SnapshotOptions::NONE,
                None::<&webkit2gtk::gio::Cancellable>,
                move |result| {
                    let saved = result.map_err(|e| e.to_string()).and_then(|surface| {
                        fs::File::create(&output)
                            .map_err(|e| e.to_string())
                            .and_then(|mut file| {
                                surface.write_to_png(&mut file).map_err(|e| e.to_string())
                            })
                    });
                    let status = if saved.is_ok() { "ok" } else { "failed" };
                    println!("CAPTURE {image_name} {status}");
                    let _ = send.try_send(saved.map(|_| image_name.clone()));
                },
            );
        })
        .map_err(|e| e.to_string())?;
    receive.recv().await.ok_or("capture callback disappeared")?
}
#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub(crate) fn capture(
    window: WebviewWindow,
    _label: String,
    _name: String,
    _focus: Option<bool>,
) -> Result<(), String> {
    require_presenter(&window)?;
    Err("capture is Linux PoC only".into())
}
#[tauri::command]
pub(crate) fn qa_audience_next(window: WebviewWindow, app: tauri::AppHandle) -> Result<(), String> {
    require_presenter(&window)?;
    if std::env::var_os("NATIVE_POC_QA").is_none() {
        return Err("QA is not enabled".into());
    }
    app.get_webview_window("audience")
        .ok_or("audience missing")?
        .eval("window.__nativePoc.action('next')")
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub(crate) fn qa_control_url(window: WebviewWindow) -> Result<String, String> {
    require_presenter(&window)?;
    if std::env::var_os("NATIVE_POC_QA").is_none() {
        return Err("QA is not enabled".into());
    }
    let value = std::env::var("NATIVE_POC_QA_CONTROL_URL")
        .map_err(|_| "QA control server is unavailable".to_owned())?;
    let url = reqwest::Url::parse(&value).map_err(|_| "QA control URL is invalid".to_owned())?;
    if url.scheme() != "http"
        || !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1"))
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("QA control URL must be an HTTP loopback origin".into());
    }
    Ok(url.origin().ascii_serialization())
}
#[tauri::command]
pub(crate) fn viewer_ready(window: WebviewWindow, report: serde_json::Value) -> Result<(), String> {
    require_window(&window)?;
    println!("VIEWER_READY {} {}", window.label(), report);
    if window.label() == "audience"
        && std::env::var_os("NATIVE_POC_QA").is_some()
        && report.get("loaded").and_then(serde_json::Value::as_bool) == Some(true)
        && let Some(revision) = report
            .get("sessionRevision")
            .and_then(serde_json::Value::as_u64)
    {
        window
            .emit_to(
                "presenter",
                "qa-audience-rendered",
                serde_json::json!({
                    "sessionRevision": revision,
                    "documentToken": report["documentToken"],
                }),
            )
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn viewer_status(
    window: WebviewWindow,
    attempt: FrameAttempt,
    phase: FramePhase,
) -> Result<(), UiError> {
    require_window(&window).map_err(|_| UiErrorCode::Forbidden)?;
    if !attempt.validate() {
        return Err(UiErrorCode::InvalidRequest.into());
    }
    let role = if window.label() == "presenter" {
        FrameRole::Presenter
    } else {
        FrameRole::Audience
    };
    window
        .emit_to(
            "presenter",
            "frame-status",
            FrameStatus {
                role,
                attempt,
                phase,
            },
        )
        .map_err(|_| UiErrorCode::Unavailable.into())
}

#[tauri::command]
pub(crate) fn viewer_retry(
    window: WebviewWindow,
    role: FrameRole,
    attempt: FrameAttempt,
) -> Result<(), UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    if !attempt.validate() {
        return Err(UiErrorCode::InvalidRequest.into());
    }
    window
        .emit_to(role.label(), "frame-retry", attempt)
        .map_err(|_| UiErrorCode::Unavailable.into())
}

#[tauri::command]
pub(crate) fn viewer_reload(
    window: WebviewWindow,
    state: tauri::State<Runtime>,
    deck_id: String,
    revision: String,
) -> Result<bool, UiError> {
    require_presenter(&window).map_err(|_| UiErrorCode::Forbidden)?;
    let controller = state
        .controller
        .lock()
        .map_err(|_| UiErrorCode::Unavailable)?;
    if controller.deck_switch.is_pending()
        || deck_id != controller.session.deck_id
        || revision != controller.session.revision
    {
        return Ok(false);
    }
    window
        .emit_to(
            "audience",
            "frame-reload",
            serde_json::json!({ "deckId": deck_id, "revision": revision }),
        )
        .map_err(|_| UiErrorCode::Unavailable)?;
    Ok(true)
}

#[tauri::command]
pub(crate) fn displays(window: WebviewWindow) -> Result<Vec<Display>, String> {
    require_presenter(&window)?;
    Ok(window
        .available_monitors()
        .map_err(|e| e.to_string())?
        .iter()
        .enumerate()
        .map(|(index, m)| Display {
            index,
            name: crate::window::display_name(m),
            width: m.size().width,
            height: m.size().height,
            x: m.position().x,
            y: m.position().y,
            scale: m.scale_factor(),
        })
        .collect())
}
#[tauri::command]
pub(crate) fn audience_exit_fullscreen(window: WebviewWindow) -> Result<(), String> {
    require_audience(&window)?;
    window.set_fullscreen(false).map_err(|e| e.to_string())?;
    crate::slideshow::refresh(window.app_handle());
    Ok(())
}

#[tauri::command]
pub(crate) async fn catalog_page(
    window: WebviewWindow,
    state: tauri::State<'_, Runtime>,
    cursor: Option<String>,
) -> Result<String, String> {
    require_presenter(&window)?;
    let origin = state.viewer_origin.clone();
    let base_path = state.viewer_base_path.clone();
    let config = state.config_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        slive::catalog::load(&origin, &base_path, &config, cursor.as_deref())
    })
    .await
    .map_err(|_| "catalog task failed".to_owned())?
}

#[tauri::command]
pub(crate) fn settings_get(
    window: WebviewWindow,
    state: tauri::State<Runtime>,
) -> Result<slive::preferences::View, String> {
    require_window(&window)?;
    let prefs = slive::preferences::load(&state.base_config_path)?;
    slive::preferences::view(&state.base_config_path, &prefs)
}
#[tauri::command]
pub(crate) fn settings_theme(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<Runtime>,
    theme: slive::preferences::Theme,
) -> Result<(), String> {
    require_presenter(&window)?;
    let base = &state.base_config_path;
    let _lock = ConfigWriteLock::acquire(&slive::preferences::path(base))?;
    let mut prefs = slive::preferences::load(base)?;
    prefs.theme = theme;
    slive::preferences::write_json(&slive::preferences::path(base), &prefs)?;
    let native = match theme {
        slive::preferences::Theme::Light => Some(tauri::Theme::Light),
        slive::preferences::Theme::Dark => Some(tauri::Theme::Dark),
        slive::preferences::Theme::System => None,
    };
    for window in app.webview_windows().values() {
        window
            .set_theme(native)
            .map_err(|_| "外観を変更できませんでした")?;
    }
    app.emit("appearance", theme)
        .map_err(|_| "外観を変更できませんでした")?;
    Ok(())
}
#[tauri::command]
pub(crate) fn settings_resync(
    window: WebviewWindow,
    state: tauri::State<Runtime>,
    enabled: bool,
) -> Result<(), String> {
    require_presenter(&window)?;
    let base = &state.base_config_path;
    let path = slive::preferences::path(base);
    let _lock = ConfigWriteLock::acquire(&path)?;
    let mut prefs = slive::preferences::load(base)?;
    prefs.resync_on_resume = enabled;
    slive::preferences::write_json(&path, &prefs)
}

#[tauri::command]
pub(crate) async fn settings_connect(
    window: WebviewWindow,
    state: tauri::State<'_, Runtime>,
    connection: String,
    url: String,
) -> Result<(), String> {
    require_presenter(&window)?;
    let base = state.base_config_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let remote = match connection.as_str() {
            "local" => {
                if !matches!(
                    slive::config::load(&base)?.playback,
                    slive::config::Playback::Local { .. }
                ) {
                    return Err("この起動設定にはローカル資料がありません".into());
                }
                None
            }
            "web" => Some(slive::preferences::fetch_remote(&url, &base)?),
            _ => return Err("接続方法を選んでください".into()),
        };
        let _lock = ConfigWriteLock::acquire(&slive::preferences::path(&base))?;
        let mut prefs = slive::preferences::load(&base)?;
        prefs.remote = remote;
        slive::preferences::write_json(&slive::preferences::path(&base), &prefs)
    })
    .await
    .map_err(|_| "接続先を変更できませんでした")?
}
#[tauri::command]
pub(crate) fn settings_restart(window: WebviewWindow, app: tauri::AppHandle) -> Result<(), String> {
    require_presenter(&window)?;
    app.restart();
}

#[cfg(test)]
mod role_tests {
    use super::CommandRole;
    use std::collections::BTreeSet;

    #[test]
    fn registered_command_roles() {
        let table = [
            (
                CommandRole::Viewer,
                true,
                true,
                &[
                    "settings_get",
                    "snapshot",
                    "transition",
                    "deck_switch_report",
                    "viewer_ready",
                    "viewer_status",
                    "slideshow_get",
                ][..],
            ),
            (
                CommandRole::Presenter,
                true,
                false,
                &[
                    "settings_theme",
                    "settings_resync",
                    "settings_connect",
                    "settings_restart",
                    "catalog_page",
                    "pointer_forward",
                    "pointer_resync",
                    "deck_switch_request",
                    "read_notes",
                    "save_notes",
                    "viewer_retry",
                    "viewer_reload",
                    "capture",
                    "qa_audience_next",
                    "qa_reopen_notes",
                    "qa_control_url",
                    "displays",
                    "slideshow_apply",
                    "slideshow_swap",
                    "slideshow_end",
                    "presenter_window_get",
                    "presenter_window_minimize",
                    "presenter_window_toggle_maximize",
                    "presenter_window_start_resize",
                    "app_exit",
                ][..],
            ),
            (
                CommandRole::Audience,
                false,
                true,
                &["pointer_resync_result", "audience_exit_fullscreen"][..],
            ),
        ];
        let registered: BTreeSet<_> = include_str!("main.rs")
            .split_once("fn run()")
            .unwrap()
            .1
            .split_once("tauri::generate_handler![")
            .unwrap()
            .1
            .split_once(']')
            .unwrap()
            .0
            .split(',')
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
            .map(|entry| entry.rsplit_once("::").unwrap().1)
            .collect();
        let mut covered = BTreeSet::new();
        for (guard, presenter, audience, commands) in table {
            for &command in commands {
                assert!(covered.insert(command), "{command} appears twice");
                for (label, allowed) in [
                    ("presenter", presenter),
                    ("audience", audience),
                    ("third-window", false),
                    ("Presenter", false),
                ] {
                    assert_eq!(
                        guard.check(label).is_ok(),
                        allowed,
                        "{command} from {label}"
                    );
                }
            }
        }
        assert_eq!(registered, covered);
    }
}
