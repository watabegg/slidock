mod commands;
mod frame_status;
mod slideshow;
mod window;

use commands::Runtime;
use slive::{
    auth_transport,
    config::{self, Playback},
    paths, server,
};
use slive_core::Controller;
use std::{collections::HashMap, path::PathBuf};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const DECK_BRIDGE: &str = include_str!("../../dist/deck-bridge.js");

fn main() {
    let cwd = std::env::current_dir().expect("cannot read process working directory");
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
    let config_path = paths::resolve_config_path(
        &args,
        &cwd,
        development_config.as_deref(),
        cfg!(debug_assertions),
    )
    .expect("could not resolve Stage config path");
    let base_config_path = config_path;
    let preferences = slive::preferences::load(&base_config_path).expect("invalid Slive settings");
    let config_path = slive::preferences::active_config(&base_config_path, &preferences)
        .expect("invalid Slive connection");
    let loaded = config::load(&config_path).expect("invalid Stage config");
    let file_config = loaded.config;
    let controller = Controller::new(file_config.decks.clone()).expect("invalid deck bounds");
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
            Some(file) => {
                auth_transport::start(origin, file).expect("authenticated transport failed")
            }
            None => origin.to_string(),
        }
    } else if std::env::var("NATIVE_POC_TRANSPORT").as_deref() == Ok("protocol") {
        "deck://localhost".to_string()
    } else {
        server::start_loopback(
            site.clone().expect("local playback needs a site root"),
            file_config.decks.clone(),
            DECK_BRIDGE,
        )
        .expect("loopback asset listener failed")
    };
    println!("TRANSPORT {viewer_origin}");
    let protocol_site = site.clone();
    let decks = file_config.decks.clone();
    tauri::Builder::default()
        .manage(Runtime::new(
            controller,
            viewer_origin,
            config_path,
            base_config_path,
            notes,
            remote_origin,
        ))
        .register_uri_scheme_protocol("deck", move |_context, request| {
            let result = match protocol_site.as_deref() {
                Some(site) => server::serve(site, request.uri().path(), &decks, DECK_BRIDGE),
                None => Err("deck:// asset serving is disabled for a remote viewer origin".into()),
            };
            match result {
                Ok((body, content_type)) => tauri::http::Response::builder()
                    .header("Content-Type", content_type)
                    .header("Cache-Control", "no-store")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(body)
                    .unwrap(),
                Err(error) => {
                    println!("ASSET_ERROR {} {error}", request.uri());
                    tauri::http::Response::builder()
                        .status(404)
                        .header("Content-Type", "text/plain")
                        .body(error.into_bytes())
                        .unwrap()
                }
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
                .unwrap_or(app.path().app_data_dir()?.join("remote-notes"));
                runtime
                    .configure_remote_notes(directory)
                    .map_err(std::io::Error::other)?;
            }
            let theme = match preferences.theme {
                slive::preferences::Theme::Light => Some(tauri::Theme::Light),
                slive::preferences::Theme::Dark => Some(tauri::Theme::Dark),
                slive::preferences::Theme::System => None,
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
            .inner_size(1180., 820.)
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
            .build()?;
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
}
