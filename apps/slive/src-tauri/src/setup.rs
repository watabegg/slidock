use crate::{config::ConfigWriteLock, preferences};
use std::{fs, io::Write, path::Path};

/// The installed app creates its missing OS config. Later changes use preferences.
pub fn connect(url: &str, path: &Path) -> Result<(), String> {
    let remote = preferences::fetch_remote(url, path)?;
    let parent = path.parent().ok_or("設定の保存先がありません")?;
    fs::create_dir_all(parent).map_err(|_| "設定フォルダーを作成できませんでした")?;
    let _lock = ConfigWriteLock::acquire(path)
        .map_err(|_| "設定を保存できませんでした。別の Slive を閉じてから再試行してください")?;
    match fs::symlink_metadata(path) {
        Ok(_) => return Err("設定はすでにあります。Slive を開き直してください".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("設定を読み込めませんでした".into()),
    }
    let _preferences_lock = ConfigWriteLock::acquire(&preferences::path(path))
        .map_err(|_| "設定を保存できませんでした。別の Slive を閉じてから再試行してください")?;
    let mut file =
        tempfile::NamedTempFile::new_in(parent).map_err(|_| "設定を保存できませんでした")?;
    file.write_all(&serde_json::to_vec_pretty(&remote).map_err(|_| "設定を保存できませんでした")?)
        .map_err(|_| "設定を保存できませんでした")?;
    file.as_file()
        .sync_all()
        .map_err(|_| "設定を保存できませんでした")?;
    // Reconcile first: if base creation fails, the missing base still allows setup to retry.
    // Publishing the base first could leave an old override active after a failed recovery.
    preferences::reset_remote_for_setup(path)?;
    file.persist_noclobber(path).map_err(|error| {
        if error.error.kind() == std::io::ErrorKind::AlreadyExists {
            "設定はすでにあります。Slive を開き直してください"
        } else {
            "設定を保存できませんでした"
        }
    })?;
    Ok(())
}

pub fn is_setup_page(label: &str, url: &reqwest::Url) -> bool {
    label == "setup"
        && matches!(
            (url.scheme(), url.host_str()),
            ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
        )
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/startup.html"
        && url.query().is_none()
        && url.fragment().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    fn site() -> (String, std::thread::JoinHandle<()>) {
        site_at("/")
    }

    fn site_at(base: &'static str) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 4096];
            let size = stream.read(&mut request).unwrap();
            assert!(
                String::from_utf8_lossy(&request[..size])
                    .starts_with(&format!("GET {base}native-player.json HTTP/1.1"))
            );
            let body = if base == "/" {
                r#"{"schemaVersion":2,"protocolVersion":1,"decks":[{"id":"welcome","revision":"r1","entry":"/welcome/1","clickTotals":[0,2],"playback":{"kind":"revision-query","parameter":"revision"}}],"unsupportedDecks":[]}"#
            } else {
                r#"{"schemaVersion":3,"protocolVersion":1,"basePath":"/Repo/slides/","decks":[{"id":"welcome","revision":"r1","entry":"/Repo/slides/welcome/1/","clickTotals":[0,2],"routing":{"kind":"directory-index"}}],"unsupportedDecks":[]}"#
            };
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        });
        (url, handle)
    }

    #[test]
    fn creates_loadable_remote_config_and_never_overwrites_existing_config() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("os-config/local-config.json");
        let (url, server) = site();
        connect(&url, &path).unwrap();
        server.join().unwrap();
        let loaded = crate::config::load(&path).unwrap();
        assert_eq!(loaded.config.viewer_origin.as_deref(), Some(url.as_str()));
        assert_eq!(loaded.config.approved_source_root, path.parent().unwrap());
        assert!(loaded.config.site_root.is_none());
        assert!(loaded.config.notes.is_empty());
        assert_eq!(loaded.config.decks[0].id, "welcome");
        let original = fs::read(&path).unwrap();
        let (url, server) = site();
        assert!(connect(&url, &path).unwrap_err().contains("すでにあります"));
        server.join().unwrap();
        assert_eq!(fs::read(&path).unwrap(), original);
    }

    #[test]
    fn first_run_accepts_subpath_without_trailing_slash() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("os-config/local-config.json");
        let (origin, server) = site_at("/Repo/slides/");
        connect(&format!("{origin}/Repo/slides"), &path).unwrap();
        server.join().unwrap();

        let loaded = crate::config::load(&path).unwrap();
        assert_eq!(loaded.config.schema_version, Some(2));
        assert_eq!(
            loaded.config.viewer_origin.as_deref(),
            Some(origin.as_str())
        );
        assert_eq!(loaded.viewer_base_path(), "/Repo/slides/");
        assert_eq!(loaded.player_schema_version(), 3);
        assert_eq!(
            loaded.viewer_decks()[0].routing,
            Some(slive_core::DeckRouting::DirectoryIndex)
        );
        let prefs = preferences::load(&path).unwrap();
        assert_eq!(
            preferences::view(&path, &prefs).unwrap().url,
            format!("{origin}/Repo/slides/")
        );
    }

    #[test]
    fn failed_validation_leaves_config_directory_absent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("os-config/local-config.json");
        assert!(connect("http://example.com", &path).is_err());
        assert!(!path.parent().unwrap().exists());
    }

    fn assert_restart_url(path: &Path, url: &str) -> preferences::Preferences {
        let prefs = preferences::load(path).unwrap();
        let active = preferences::active_config(path, &prefs).unwrap();
        let loaded = crate::config::load(&active).unwrap();
        assert_eq!(loaded.config.viewer_origin.as_deref(), Some(url));
        prefs
    }

    #[test]
    fn clears_leftover_remote_but_keeps_other_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("local-config.json");
        let (url, server) = site();
        let mut old_remote = preferences::fetch_remote(&url, &path).unwrap();
        server.join().unwrap();
        old_remote.viewer_origin = Some("https://old.example.com".into());
        let mut value = serde_json::to_value(preferences::Preferences {
            theme: preferences::Theme::Dark,
            remote: Some(old_remote),
            resync_on_resume: true,
        })
        .unwrap();
        value["futurePreference"] = serde_json::json!("keep");
        preferences::write_json(&preferences::path(&path), &value).unwrap();
        let (url, server) = site();
        connect(&url, &path).unwrap();
        server.join().unwrap();
        let prefs = assert_restart_url(&path, &url);
        assert!(matches!(prefs.theme, preferences::Theme::Dark));
        assert!(prefs.resync_on_resume);
        assert!(prefs.remote.is_none());
        let updated: serde_json::Value =
            serde_json::from_slice(&fs::read(preferences::path(&path)).unwrap()).unwrap();
        value["remote"] = serde_json::Value::Null;
        assert_eq!(updated, value);
    }

    #[test]
    fn recovers_corrupt_sidecar_and_preserves_original_bytes() {
        for original in [
            "{broken JSON",
            r#"{"theme":"system","resyncOnResume":true,"remote":{"broken":true}}"#,
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("local-config.json");
            fs::write(preferences::path(&path), original).unwrap();
            let (url, server) = site();
            connect(&url, &path).unwrap();
            server.join().unwrap();
            let prefs = assert_restart_url(&path, &url);
            assert!(prefs.remote.is_none());
            if original.contains("system") {
                assert!(matches!(prefs.theme, preferences::Theme::System));
                assert!(prefs.resync_on_resume);
            } else {
                assert!(matches!(prefs.theme, preferences::Theme::Light));
                assert!(!prefs.resync_on_resume);
            }
            let backups: Vec<_> = fs::read_dir(dir.path())
                .unwrap()
                .map(Result::unwrap)
                .filter(|entry| {
                    entry
                        .file_name()
                        .to_string_lossy()
                        .starts_with(".slive-settings-recovery-")
                })
                .collect();
            assert_eq!(backups.len(), 1);
            assert_eq!(fs::read(backups[0].path()).unwrap(), original.as_bytes());
        }
    }

    #[test]
    fn existing_base_leaves_leftover_preferences_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("local-config.json");
        fs::write(&path, "existing base").unwrap();
        let sidecar = preferences::path(&path);
        fs::write(&sidecar, "existing preferences").unwrap();
        let (url, server) = site();
        assert!(connect(&url, &path).unwrap_err().contains("すでにあります"));
        server.join().unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "existing base");
        assert_eq!(
            fs::read_to_string(&sidecar).unwrap(),
            "existing preferences"
        );
    }

    #[test]
    fn respects_preferences_companion_lock_before_creating_base() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("local-config.json");
        let sidecar = preferences::path(&path);
        fs::write(&sidecar, "existing preferences").unwrap();
        let lock = ConfigWriteLock::acquire(&sidecar).unwrap();
        let (url, server) = site();
        assert!(connect(&url, &path).is_err());
        server.join().unwrap();
        assert!(!path.exists());
        assert_eq!(fs::read_to_string(sidecar).unwrap(), "existing preferences");
        drop(lock);
    }

    #[test]
    fn restricts_setup_to_its_bundled_page() {
        for url in [
            "tauri://localhost/startup.html",
            "http://tauri.localhost/startup.html",
        ] {
            assert!(is_setup_page("setup", &url.parse().unwrap()));
            assert!(!is_setup_page("presenter", &url.parse().unwrap()));
        }
        for url in [
            "https://example.com/startup.html",
            "tauri://localhost/index.html",
            "tauri://localhost/startup.html?url=https://example.com",
            "http://localhost/startup.html",
            "http://tauri.localhost:1234/startup.html",
        ] {
            assert!(!is_setup_page("setup", &url.parse().unwrap()));
        }
    }
}
