use crate::{
    config::{self, LocalConfig, Playback},
    player::validate_manifest,
    site_url::{SiteUrlError, parse_remote_site_url},
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    Light,
    Dark,
    System,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    pub theme: Theme,
    pub remote: Option<LocalConfig>,
    #[serde(default)]
    pub resync_on_resume: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub theme: Theme,
    pub connection: &'static str,
    pub url: String,
    pub local_available: bool,
    pub resync_on_resume: bool,
}
pub fn path(base: &Path) -> PathBuf {
    let name = base.file_name().unwrap_or_default().to_string_lossy();
    base.with_file_name(format!(".{name}.slive-settings.json"))
}
pub fn load(base: &Path) -> Result<Preferences, String> {
    let file = path(base);
    match fs::read(file) {
        Ok(bytes) => parse_preferences(&bytes, base),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Preferences {
            theme: Theme::Light,
            remote: None,
            resync_on_resume: false,
        }),
        Err(_) => Err("設定を読み込めませんでした".into()),
    }
}
fn parse_preferences(bytes: &[u8], base: &Path) -> Result<Preferences, String> {
    let invalid = || "設定を読み込めませんでした".to_owned();
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    if let Some(remote) = value.get("remote").filter(|remote| !remote.is_null()) {
        let loaded = config::validate_document(remote.clone(), base).map_err(|_| invalid())?;
        if !matches!(loaded.playback, Playback::Remote { .. }) {
            return Err(invalid());
        }
    }
    serde_json::from_value(value).map_err(|_| invalid())
}

pub fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("設定の保存先がありません")?)
            .map_err(|_| "設定を保存できませんでした")?;
    file.write_all(&serde_json::to_vec_pretty(value).map_err(|_| "設定を保存できませんでした")?)
        .map_err(|_| "設定を保存できませんでした")?;
    file.as_file()
        .sync_all()
        .map_err(|_| "設定を保存できませんでした")?;
    file.persist(path)
        .map_err(|_| "設定を保存できませんでした")?;
    Ok(())
}
/// Caller must hold the base and preferences companion locks, with the base still absent.
pub(crate) fn reset_remote_for_setup(base: &Path) -> Result<(), String> {
    let path = path(base);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("設定を読み込めませんでした".into()),
    };
    let mut value = serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()
        .filter(serde_json::Value::is_object)
        .unwrap_or_else(|| serde_json::json!({}));
    if parse_preferences(&bytes, base).is_err() {
        // Preserve the exact damaged file before repairing it; never overwrite an older backup.
        let mut backup = tempfile::Builder::new()
            .prefix(".slive-settings-recovery-")
            .suffix(".json")
            .tempfile_in(path.parent().ok_or("設定の保存先がありません")?)
            .map_err(|_| "元の設定を退避できませんでした")?;
        backup
            .write_all(&bytes)
            .and_then(|()| backup.as_file().sync_all())
            .map_err(|_| "元の設定を退避できませんでした")?;
        backup
            .keep()
            .map_err(|_| "元の設定を退避できませんでした")?;
        // A broken remote object must not discard otherwise readable appearance/resync choices.
        if serde_json::from_value::<Theme>(value["theme"].clone()).is_err() {
            value["theme"] = serde_json::json!("light");
        }
        if !value["resyncOnResume"].is_boolean() {
            value["resyncOnResume"] = serde_json::json!(false);
        }
    }
    value["remote"] = serde_json::Value::Null;
    write_json(&path, &value)
}
pub fn view(base: &Path, preferences: &Preferences) -> Result<View, String> {
    let original = config::load(base)?;
    let remote = preferences.remote.as_ref().or_else(|| {
        if original.config.viewer_origin.is_some() {
            Some(&original.config)
        } else {
            None
        }
    });
    let url = if let Some(remote) = remote {
        let origin = remote
            .viewer_origin
            .as_deref()
            .ok_or("設定を読み込めませんでした")?;
        let base_path = remote.viewer_base_path.as_deref().unwrap_or("/");
        if remote.schema_version == Some(2) {
            format!("{origin}{base_path}")
        } else {
            format!("{}/", config::normalize_remote_origin(origin)?)
        }
    } else {
        String::new()
    };
    Ok(View {
        theme: preferences.theme,
        resync_on_resume: preferences.resync_on_resume,
        connection: if remote.is_some() { "web" } else { "local" },
        url,
        local_available: matches!(original.playback, config::Playback::Local { .. }),
    })
}
pub fn active_config(base: &Path, preferences: &Preferences) -> Result<PathBuf, String> {
    if let Some(remote) = &preferences.remote {
        let file = path(base).with_extension("runtime.json");
        let loaded = config::validate_document(
            serde_json::to_value(remote).map_err(|_| "設定を読み込めませんでした")?,
            base,
        )?;
        if !matches!(loaded.playback, Playback::Remote { .. }) {
            return Err("設定を読み込めませんでした".into());
        }
        write_json(&file, remote)?;
        Ok(file)
    } else {
        Ok(base.to_path_buf())
    }
}
pub fn fetch_remote(url: &str, base: &Path) -> Result<LocalConfig, String> {
    let site = parse_remote_site_url(url).map_err(|error| match error {
        SiteUrlError::Insecure =>
            "HTTPS の URL を入力してください。HTTP は localhost・127.0.0.1・[::1] でのみ使えます",
        SiteUrlError::Invalid =>
            "Slidock の公開先 URL を入力してください。ユーザー名・パスワード・空白・クエリ・# は使えません。パスの区切りも確認してください",
    })?;
    let client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "接続を開始できませんでした")?;
    let response = client
        .get(format!("{}native-player.json", site.site_url()))
        .send()
        .map_err(|_| "接続できませんでした。URL とサーバーの起動状態を確認してください")?;
    if response.status().is_redirection() {
        return Err("転送先には接続しません。転送されない URL を入力してください".into());
    }
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("この URL に Slidock のスライド情報が見つかりません".into());
    }
    if !response.status().is_success() {
        return Err("Slidock に接続できませんでした。URL とアクセス権を確認してください".into());
    }
    let mut bytes = Vec::new();
    response
        .take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "スライド情報を取得できませんでした")?;
    if bytes.len() > 1024 * 1024 {
        return Err("スライド情報が大きすぎます".into());
    }
    let (version, decks) = validate_manifest(&bytes, &site.base_path)?;
    Ok(LocalConfig {
        schema_version: Some(2),
        viewer_base_path: Some(site.base_path),
        player_schema_version: Some(version),
        decks,
        notes: Default::default(),
        approved_source_root: base
            .parent()
            .ok_or("設定の保存先がありません")?
            .to_path_buf(),
        site_root: None,
        viewer_origin: Some(site.origin),
        auth_headers_file: None,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn manifest() -> serde_json::Value {
        serde_json::json!({"schemaVersion":2,"protocolVersion":1,"decks":[{"id":"a/b","revision":"r1","entry":"/a/b/1","clickTotals":[0,2],"playback":{"kind":"revision-query","parameter":"revision"}}],"unsupportedDecks":[]})
    }
    #[test]
    fn validates_remote_registry_before_connection() {
        let valid = manifest();
        assert!(validate_manifest(&serde_json::to_vec(&valid).unwrap(), "/").is_ok());
        for bad in [
            {
                let mut v = valid.clone();
                v["decks"][0]["entry"] = "/other/1".into();
                v
            },
            {
                let mut v = valid.clone();
                v["decks"][0]["id"] = "../a".into();
                v
            },
            {
                let mut v = valid.clone();
                v["decks"][0]["playback"] = serde_json::Value::Null;
                v
            },
            {
                let mut v = valid.clone();
                v["decks"][0]["clickTotals"] = serde_json::json!([-1]);
                v
            },
            {
                let mut v = valid.clone();
                v["decks"] = serde_json::json!([]);
                v
            },
            {
                let mut v = valid.clone();
                v["unsupportedDecks"] = serde_json::json!([{"id":"a/b","reason":""}]);
                v
            },
        ] {
            assert!(validate_manifest(&serde_json::to_vec(&bad).unwrap(), "/").is_err());
        }
    }
    #[test]
    fn preferences_roundtrip_without_changing_original_config() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("local.json");
        fs::write(&base, "original").unwrap();
        assert!(!load(&base).unwrap().resync_on_resume);
        fs::write(path(&base), r#"{"theme":"dark","remote":null}"#).unwrap();
        let mut prefs = load(&base).unwrap();
        assert!(!prefs.resync_on_resume);
        prefs.resync_on_resume = true;
        write_json(&path(&base), &prefs).unwrap();
        let loaded = load(&base).unwrap();
        assert!(matches!(loaded.theme, Theme::Dark));
        assert!(loaded.resync_on_resume);
        assert_eq!(fs::read_to_string(&base).unwrap(), "original");
        assert_eq!(active_config(&base, &prefs).unwrap(), base);
    }

    #[test]
    fn preference_override_and_runtime_config_use_the_same_schema_validation() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("local.json");
        let mut remote = serde_json::json!({
            "schemaVersion":1, "viewerOrigin":"https://example.com",
            "decks":[{"id":"welcome","entry":"/welcome/1","revision":"r1","clickTotals":[0]}],
            "notes":{}, "approvedSourceRoot":dir.path(),
        });
        let write_prefs = |remote: &serde_json::Value| {
            write_json(
                &path(&base),
                &serde_json::json!({"theme":"dark","remote":remote}),
            )
            .unwrap();
        };
        write_prefs(&remote);
        let prefs = load(&base).unwrap();
        let runtime_path = active_config(&base, &prefs).unwrap();
        let original = fs::read(&runtime_path).unwrap();
        let loaded = config::load(&runtime_path).unwrap();
        assert_eq!(loaded.viewer_base_path(), "/");
        assert_eq!(loaded.player_schema_version(), 1);
        remote["viewerBasePath"] = serde_json::Value::Null;
        write_prefs(&remote);
        assert!(load(&base).is_err());
        remote["schemaVersion"] = 2.into();
        remote["viewerBasePath"] = "/slides/".into();
        remote["playerSchemaVersion"] = 3.into();
        remote["decks"][0]["routing"] = serde_json::json!({"kind":"directory-index"});
        write_prefs(&remote);
        assert!(load(&base).is_err());
        assert_eq!(fs::read(&runtime_path).unwrap(), original);

        remote["decks"][0]["entry"] = "/slides/welcome/1/".into();
        write_prefs(&remote);
        let runtime_path = active_config(&base, &load(&base).unwrap()).unwrap();
        assert_eq!(
            config::load(&runtime_path).unwrap().viewer_base_path(),
            "/slides/"
        );
    }

    #[test]
    fn remote_connection_errors_and_security_rules() {
        for (url, message) in [
            ("http://example.com", "HTTPS"),
            ("https://example.com/slides//", "パスの区切り"),
            ("https://user:password@example.com", "ユーザー名"),
        ] {
            assert!(
                fetch_remote(url, Path::new("unused"))
                    .unwrap_err()
                    .contains(message)
            );
        }
        for (status, body, expected) in [
            ("200 OK", serde_json::to_string(&manifest()).unwrap(), None),
            ("404 Not Found", "missing".into(), Some("見つかりません")),
            ("302 Found", "".into(), Some("転送")),
            (
                "200 OK",
                "<html>site</html>".into(),
                Some("スライド情報がありません"),
            ),
            (
                "200 OK",
                r#"{"schemaVersion":99,"protocolVersion":1}"#.into(),
                Some("バージョン"),
            ),
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = [0; 4096];
                let count = socket.read(&mut request).unwrap();
                assert!(
                    String::from_utf8_lossy(&request[..count])
                        .starts_with("GET /native-player.json HTTP/1.1")
                );
                write!(socket, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\nLocation: https://example.com\r\n\r\n{body}", body.len()).unwrap();
            });
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("local-config.json");
            let result = fetch_remote(&origin, &path);
            if let Some(expected) = expected {
                assert!(result.unwrap_err().contains(expected));
            } else {
                assert_eq!(
                    result.unwrap().viewer_origin.as_deref(),
                    Some(origin.as_str())
                );
            }
            assert!(!path.exists());
            server.join().unwrap();
        }
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        assert!(
            fetch_remote(&origin, Path::new("unused"))
                .unwrap_err()
                .contains("接続できませんでした")
        );
    }
}
