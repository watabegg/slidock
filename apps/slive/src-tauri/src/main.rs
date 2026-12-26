#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod frame_status;
mod slideshow;
mod window;

use commands::Runtime;
use slive::{
    auth_transport,
    config::{self, Playback},
    paths, server, site_url,
};
use slive_core::Controller;
use std::{collections::HashMap, path::PathBuf};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const DECK_BRIDGE: &str = include_str!("../../dist/deck-bridge.js");

#[tauri::command]
async fn setup_connect(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    url: String,
) -> Result<(), String> {
    let page = window.url().map_err(|_| "接続画面を開き直してください")?;
    if !slive::setup::is_setup_page(window.label(), &page) {
        return Err("接続画面から操作してください".into());
    }
    let path = paths::default_config_path().map_err(|_| "設定の保存先を取得できませんでした")?;
    tauri::async_runtime::spawn_blocking(move || slive::setup::connect(&url, &path))
        .await
        .map_err(|_| "接続を完了できませんでした")??;
    app.request_restart();
    Ok(())
}

fn show_setup() {
    // This handler exists only in the first-run app. Remote viewer frames never
    // share it; startup.html also forbids frames and navigation away from itself.
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![setup_connect])
        .setup(|app| {
            let _window =
                WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("startup.html".into()))
                    .title("Slive")
                    .visible(!cfg!(windows))
                    .inner_size(720., 480.)
                    .on_navigation(|url| slive::setup::is_setup_page("setup", url))
                    .build()?;
            #[cfg(windows)]
            window::activate(&_window)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("could not show Slive setup");
}

fn main() {
    if let Err(message) = run() {
        eprintln!("{message}");
        show_startup_error(message);
        std::process::exit(1);
    }
}

fn show_startup_error(message: String) {
    tauri::Builder::default()
        .on_page_load(move |webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                let message = serde_json::to_string(&message).expect("serialize startup message");
                let _ = webview.eval(&format!(
                    "document.getElementById('connect-form').hidden = true; document.getElementById('message').textContent = {message}"
                ));
            }
        })
        .setup(|app| {
            let _window = WebviewWindowBuilder::new(app, "startup", WebviewUrl::App("startup.html".into()))
                .title("Slive")
                .visible(!cfg!(windows))
                .inner_size(720., 480.)
                .build()?;
            #[cfg(windows)]
            window::activate(&_window)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("could not show Slive startup instructions");
}

fn run() -> Result<(), String> {
    let cwd = std::env::current_dir().map_err(|error| error.to_string())?;
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    #[cfg(debug_assertions)]
    let development_config = Some(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("Stage manifest has no parent")
            .join("artifacts/local-config.json"),
    );
    #[cfg(not(debug_assertions))]
    let development_config: Option<PathBuf> = None;
    let user_config = paths::default_config_path().ok();
    let config_path = paths::resolve_config_path(
        &args,
        &cwd,
        development_config.as_deref(),
        cfg!(debug_assertions),
        user_config.as_deref(),
    )?;
    let base_config_path = config_path;
    if !args.iter().any(|arg| arg == "--config")
        && user_config.as_deref() == Some(base_config_path.as_path())
        && matches!(std::fs::symlink_metadata(&base_config_path), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
    {
        show_setup();
        return Ok(());
    }
    let preferences = slive::preferences::load(&base_config_path)?;
    let config_path = slive::preferences::active_config(&base_config_path, &preferences)?;
    let loaded = config::load(&config_path).map_err(|error| {
        format!(
            "設定を読み込めませんでした。\n{}\n{error}\n\nSlidock CLI の slive prepare または slive connect でランタイム設定を作成してください。\nメニューから起動するには、次の場所を --output-config に指定します。\n{}\n\n既存の設定は slive --config <設定ファイルのパス> でも開けます。\n資料・設定・Node.js はインストーラーに含まれません。",
            config_path.display(),
            user_config.as_deref().map(|path| path.display().to_string()).unwrap_or_else(|| "OS の設定ディレクトリを取得できませんでした。--config を指定してください。".into())
        )
    })?;
    let base_path = loaded.viewer_base_path().to_owned();
    let player_schema_version = loaded.player_schema_version();
    let decks = loaded.viewer_decks();
    let controller = Controller::new(decks.clone()).expect("invalid deck bounds");
    let file_config = loaded.config;
    let (site, remote_origin) = match loaded.playback {
        Playback::Local { site_root } => (Some(site_root), None),
        Playback::Remote { origin } => (None, Some(origin)),
    };

    let mut notes = HashMap::new();
    if remote_origin.is_none() {
        for (id, map) in file_config.notes {
            match slive::local_notes::LocalNotesDocument::open(
                map,
                &file_config.approved_source_root,
            ) {
                Ok(document) => {
                    notes.insert(id, document);
                }
                Err(error) => eprintln!("NOTES unavailable {id}: {error}"),
            }
        }
    }
    let viewer_origin = if let Some(origin) = remote_origin.as_deref() {
        match file_config.auth_headers_file.as_deref() {
            Some(file) => auth_transport::start(origin, &base_path, decks.clone(), file)?,
            None => origin.to_string(),
        }
    } else if std::env::var("NATIVE_POC_TRANSPORT").as_deref() == Ok("protocol") {
        "deck://localhost".to_string()
    } else {
        server::start_loopback(
            site.clone().expect("local playback needs a site root"),
            base_path.clone(),
            decks.clone(),
            DECK_BRIDGE,
        )
        .expect("loopback asset listener failed")
    };
    println!("TRANSPORT {viewer_origin}");
    let protocol_site = site.clone();
    let protocol_base = base_path.clone();
    let protocol_decks = decks.clone();
    let navigation_origin = viewer_origin.clone();
    let navigation_base = base_path.clone();
    tauri::Builder::default()
        .manage(Runtime::new(
            controller,
            viewer_origin,
            base_path,
            player_schema_version,
            config_path,
            base_config_path,
            notes,
            remote_origin,
        ))
        .register_uri_scheme_protocol("deck", move |_context, request| {
            let uri = request.uri();
            if protocol_site.is_some()
                && let Some(location) = server::directory_redirect(
                    uri.path_and_query()
                        .map_or(uri.path(), |value| value.as_str()),
                    &protocol_base,
                    &protocol_decks,
                )
            {
                return tauri::http::Response::builder()
                    .status(301)
                    .header("Location", location)
                    .body(Vec::new())
                    .unwrap();
            }
            let result = protocol_site
                .as_deref()
                .ok_or("local site is disabled".to_string())
                .and_then(|site| {
                    server::serve(
                        site,
                        uri.path(),
                        &protocol_base,
                        &protocol_decks,
                        DECK_BRIDGE,
                    )
                });
            match result {
                Ok((body, content_type)) => {
                    let mut response = tauri::http::Response::builder()
                        .header("Content-Type", content_type)
                        .header("Cache-Control", "no-store")
                        .header("Access-Control-Allow-Origin", "*");
                    if player_schema_version == 3 && content_type.starts_with("text/html") {
                        response = response
                            .header("Content-Security-Policy", server::CONTENT_SECURITY_POLICY);
                    }
                    response.body(body).unwrap()
                }
                Err(_) => tauri::http::Response::builder()
                    .status(404)
                    .header("Content-Type", "text/plain")
                    .body(b"Asset not found".to_vec())
                    .unwrap(),
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::settings_get,
            commands::settings_theme,
            commands::settings_resync,
            commands::settings_connect,
            commands::settings_restart,
            commands::snapshot,
            commands::catalog_page,
            commands::transition,
            commands::pointer_forward,
            commands::pointer_resync,
            commands::pointer_resync_result,
            commands::deck_switch_request,
            commands::deck_switch_report,
            commands::read_notes,
            commands::save_notes,
            commands::viewer_ready,
            commands::viewer_status,
            commands::viewer_retry,
            commands::viewer_reload,
            commands::capture,
            commands::qa_audience_next,
            commands::qa_reopen_notes,
            commands::qa_control_url,
            commands::displays,
            commands::audience_exit_fullscreen,
            slideshow::slideshow_get,
            slideshow::slideshow_apply,
            slideshow::slideshow_swap,
            slideshow::slideshow_end,
            window::presenter_window_get,
            window::presenter_window_minimize,
            window::presenter_window_toggle_maximize,
            window::presenter_window_start_resize,
            window::app_exit,
        ])
        .on_window_event(|window, event| {
            let app = window.app_handle();
            match event {
                WindowEvent::CloseRequested { api, .. } if window.label() == "presenter" => {
                    api.prevent_close();
                    let _ = app.emit_to("presenter", "presenter-close-requested", ());
                }
                WindowEvent::CloseRequested { api, .. } if window.label() == "audience" => {
                    api.prevent_close();
                    if let Err(error) = slideshow::end(app) {
                        eprintln!("slideshow close: {:?}", error.code);
                    }
                }
                WindowEvent::Moved(_)
                | WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. } => {
                    if window.label() == "presenter" {
                        window::refresh(app);
                    }
                    slideshow::refresh(app);
                }
                _ => {}
            }
        })
        .setup(move |app| {
            let runtime = app.state::<Runtime>();
            if runtime.remote_origin.is_some() {
                let directory = if std::env::var_os("NATIVE_POC_QA").is_some() {
                    std::env::var_os("NATIVE_POC_NOTES_DIR").map(PathBuf::from)
                } else {
                    None
                }
                .unwrap_or(
                    app.path()
                        .data_dir()?
                        .join(paths::NOTES_DATA_IDENTIFIER)
                        .join("remote-notes"),
                );
                runtime
                    .configure_remote_notes(directory)
                    .map_err(std::io::Error::other)?;
            }
            let theme = match preferences.theme {
                slive::preferences::Theme::Light => Some(tauri::Theme::Light),
                slive::preferences::Theme::Dark => Some(tauri::Theme::Dark),
                slive::preferences::Theme::System => None,
            };
            let allow_navigation = move |url: &reqwest::Url| {
                site_url::allows_bundled_viewer(url)
                    || site_url::allows_viewer_navigation(
                        url,
                        &navigation_origin,
                        &navigation_base,
                        &decks,
                    )
            };
            let presenter = WebviewWindowBuilder::new(
                app,
                "presenter",
                WebviewUrl::App("index.html?role=presenter".into()),
            )
            .title("Slive")
            .icon(tauri::include_image!("icons/128x128@2x.png"))?
            .theme(theme)
            .decorations(false)
            .visible(!cfg!(windows))
            .inner_size(1180., 820.)
            .on_navigation(allow_navigation.clone())
            .build()?;
            let audience = WebviewWindowBuilder::new(
                app,
                "audience",
                WebviewUrl::App("index.html?role=audience".into()),
            )
            .title("Slive")
            .icon(tauri::include_image!("icons/128x128@2x.png"))?
            .theme(theme)
            // Keep the viewer ready until the user starts the slideshow.
            .visible(false)
            .focused(false)
            .inner_size(960., 600.)
            .on_navigation(allow_navigation)
            .build()?;
            #[cfg(windows)]
            window::activate(&presenter)?;
            #[cfg(target_os = "linux")]
            {
                use gtk::prelude::*;
                let handle = app.handle().clone();
                presenter
                    .gtk_window()?
                    .connect_window_state_event(move |_, _| {
                        window::refresh(&handle);
                        gtk::glib::Propagation::Proceed
                    });
                let handle = app.handle().clone();
                audience
                    .gtk_window()?
                    .connect_window_state_event(move |_, _| {
                        // GTK processes the window state change after this signal.
                        let next = handle.clone();
                        gtk::glib::idle_add_local_once(move || slideshow::refresh(&next));
                        gtk::glib::Propagation::Proceed
                    });
            }
            slideshow::start_observing(app.handle().clone());
            // Local HTTPS test fixture only: pin one supplied certificate to
            // localhost, without changing OS trust or normal launch TLS policy.
            #[cfg(target_os = "linux")]
            if std::env::var_os("NATIVE_POC_QA").is_some() {
                if let Some(cert) = std::env::var_os("NATIVE_POC_QA_LOCALHOST_CERT") {
                    for window in app.webview_windows().values() {
                        let cert = cert.clone();
                        window.with_webview(move |webview| {
                            use webkit2gtk::{WebContextExt, WebViewExt};
                            let certificate = webkit2gtk::gio::TlsCertificate::from_file(cert)
                                .expect("invalid QA localhost certificate");
                            webview
                                .inner()
                                .context()
                                .expect("WebKit context")
                                .allow_tls_certificate_for_host(&certificate, "localhost");
                        })?;
                    }
                }
            }
            println!(
                "DISPLAYS {}",
                serde_json::to_string(&commands::displays(presenter.clone()).unwrap_or_default())
                    .unwrap()
            );
            if std::env::var_os("NATIVE_POC_QA").is_some() {
                println!(
                    "STARTUP_WINDOWS {}",
                    serde_json::json!({
                        "presenterVisible": presenter.is_visible()?,
                        "audienceVisible": audience.is_visible()?,
                    })
                );
                println!(
                    "WINDOW_DECORATIONS {}",
                    serde_json::json!({
                        "presenter": presenter.is_decorated()?,
                        "audience": audience.is_decorated()?,
                    })
                );
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(8));
                    if let Some(presenter) = handle.get_webview_window("presenter") {
                        let _ = presenter.eval(include_str!("../../dist/qa.js"));
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Tauri runtime failed");
    Ok(())
}
