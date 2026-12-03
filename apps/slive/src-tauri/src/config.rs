use crate::{player, site_url::parse_remote_site_url};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use slive_core::{Controller, Deck, DeckRouting, NoteMap};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions, TryLockError},
    path::{Path, PathBuf},
};

#[derive(Debug)]
pub struct ConfigWriteLock {
    _file: File,
}

impl ConfigWriteLock {
    pub fn acquire(config_path: &Path) -> Result<Self, String> {
        let path = crate::paths::config_lock_path(config_path)?;
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options
            .open(path)
            .map_err(|error| format!("could not lock native config for update: {error}"))?;
        match file.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => {
                return Err(
                    "native config is already being updated; reload and retry after it finishes"
                        .into(),
                );
            }
            Err(TryLockError::Error(error)) => {
                return Err(format!("could not lock native config for update: {error}"));
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(|error| format!("could not secure native config lock: {error}"))?;
        }
        // Closing the file releases the lock. Keep the sidecar so all writers lock the same file.
        Ok(Self { _file: file })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema_version: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewer_base_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub player_schema_version: Option<u64>,
    pub decks: Vec<Deck>,
    pub notes: HashMap<String, NoteMap>,
    pub approved_source_root: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site_root: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewer_origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_headers_file: Option<PathBuf>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Playback {
    Local { site_root: PathBuf },
    Remote { origin: String },
}

#[derive(Debug)]
pub struct LoadedConfig {
    pub config: LocalConfig,
    pub playback: Playback,
}

impl LoadedConfig {
    pub fn viewer_base_path(&self) -> &str {
        self.config.viewer_base_path.as_deref().unwrap_or("/")
    }

    pub fn player_schema_version(&self) -> u64 {
        self.config.player_schema_version.unwrap_or_else(|| {
            if self.config.decks.iter().all(|deck| deck.playback.is_some()) {
                2
            } else {
                1
            }
        })
    }

    pub fn viewer_decks(&self) -> Vec<Deck> {
        let mut decks = self.config.decks.clone();
        for deck in &mut decks {
            if deck.routing.is_none() {
                deck.routing = Some(DeckRouting::LegacyHistory);
            }
        }
        decks
    }
}

pub fn load(path: &Path) -> Result<LoadedConfig, String> {
    if !path.is_absolute() {
        return Err("config path must be absolute after argument resolution".into());
    }
    let bytes = fs::read(path).map_err(|error| format!("cannot read config: {error}"))?;
    let document: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|error| format!("invalid local config JSON: {error}"))?;
    validate_document(document, path)
}

pub(crate) fn validate_document(document: Value, path: &Path) -> Result<LoadedConfig, String> {
    let schema_version = document
        .get("schemaVersion")
        .map(|value| {
            value
                .as_u64()
                .ok_or("schemaVersion must be the integer 1 or 2")
        })
        .transpose()?;
    if let Some(version) = schema_version
        && !matches!(version, 1 | 2)
    {
        return Err(format!(
            "unsupported config schemaVersion {version}; expected 1 or 2"
        ));
    }
    let raw_decks = document["decks"]
        .as_array()
        .ok_or("decks must be an array")?;
    if schema_version != Some(2)
        && (document.get("viewerBasePath").is_some()
            || document.get("playerSchemaVersion").is_some()
            || raw_decks.iter().any(|deck| deck.get("routing").is_some()))
    {
        return Err(
            "viewerBasePath, playerSchemaVersion and routing require config schemaVersion 2".into(),
        );
    }
    if schema_version == Some(2)
        && document["playerSchemaVersion"].as_u64() == Some(3)
        && raw_decks
            .iter()
            .any(|deck| deck.get("playback").is_some() || deck.get("revision-query").is_some())
    {
        return Err("directory-index decks cannot set revision-query playback".into());
    }
    if schema_version == Some(2)
        && ["siteRoot", "viewerOrigin", "authHeadersFile"]
            .iter()
            .any(|key| document.get(*key).is_some_and(Value::is_null))
    {
        return Err("siteRoot, viewerOrigin and authHeadersFile cannot be null".into());
    }
    let config: LocalConfig = serde_json::from_value(document)
        .map_err(|error| format!("invalid local config: {error}"))?;

    if schema_version == Some(2) {
        let base = config
            .viewer_base_path
            .as_deref()
            .ok_or("config schemaVersion 2 requires viewerBasePath")?;
        let version = config
            .player_schema_version
            .filter(|v| matches!(v, 1..=3))
            .ok_or("playerSchemaVersion must be 1, 2 or 3")?;
        player::validate_registry(&config.decks, base, version)?;
    } else {
        Controller::new(config.decks.clone())
            .map_err(|error| format!("invalid deck registry: {error}"))?;
    }

    let playback = match (&config.site_root, &config.viewer_origin) {
        (Some(_), Some(_)) => {
            return Err("local siteRoot and remote viewerOrigin cannot both be configured".into());
        }
        (Some(site_root), None) => Playback::Local {
            site_root: require_directory(site_root, "siteRoot")?,
        },
        (None, Some(origin)) => {
            if let Some(path) = config.auth_headers_file.as_deref() {
                require_absolute(path, "authHeadersFile")?;
            }
            let normalized = if schema_version == Some(2) {
                let site = parse_remote_site_url(origin)
                    .map_err(|_| "viewerOrigin must be a canonical origin")?;
                if site.origin != *origin || !config.notes.is_empty() {
                    return Err(
                        "remote config requires a canonical viewerOrigin and empty notes".into(),
                    );
                }
                site.origin
            } else {
                normalize_remote_origin(origin)?
            };
            Playback::Remote { origin: normalized }
        }
        (None, None) if schema_version.is_none() => {
            let parent = path
                .parent()
                .ok_or("legacy config path has no parent directory")?;
            Playback::Local {
                site_root: require_directory(&parent.join("site"), "legacy site directory")?,
            }
        }
        (None, None) => {
            return Err("versioned config requires exactly one of siteRoot or viewerOrigin".into());
        }
    };
    if config.auth_headers_file.is_some() && !matches!(&playback, Playback::Remote { .. }) {
        return Err("authHeadersFile requires a remote viewerOrigin".into());
    }
    match &playback {
        Playback::Local { .. } => {
            require_directory(&config.approved_source_root, "approvedSourceRoot")?;
            if schema_version == Some(2) {
                for mapping in config.notes.values() {
                    require_absolute(&mapping.source, "notes source")?;
                    if mapping.revision.len() != 64
                        || !mapping.revision.bytes().all(|b| b.is_ascii_hexdigit())
                    {
                        return Err("notes revision must be a SHA-256 hex string".into());
                    }
                }
            }
        }
        Playback::Remote { .. } => {
            require_absolute(&config.approved_source_root, "approvedSourceRoot")?;
        }
    }

    Ok(LoadedConfig { config, playback })
}

fn require_absolute(path: &Path, field: &str) -> Result<(), String> {
    if path.is_absolute() {
        Ok(())
    } else {
        Err(format!("{field} must be an absolute path"))
    }
}

fn require_directory(path: &Path, field: &str) -> Result<PathBuf, String> {
    require_absolute(path, field)?;
    let canonical = path
        .canonicalize()
        .map_err(|error| format!("{field} directory is unavailable: {error}"))?;
    if !canonical.is_dir() {
        return Err(format!("{field} must point to a directory"));
    }
    Ok(canonical)
}

pub fn normalize_remote_origin(origin: &str) -> Result<String, String> {
    let invalid = || "viewerOrigin must be an HTTPS root or exact HTTP loopback root".to_owned();
    if origin.is_empty()
        || origin
            .bytes()
            .any(|byte| byte <= 0x20 || byte >= 0x7f || byte == b'\\')
        || origin.contains('@')
    {
        return Err(invalid());
    }
    let (_, authority_and_path) = origin.split_once("://").ok_or_else(invalid)?;
    if authority_and_path
        .find('/')
        .is_some_and(|index| &authority_and_path[index..] != "/")
    {
        return Err(invalid());
    }
    let url = Url::parse(origin).map_err(|_| invalid())?;
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    match url.scheme() {
        "https" => {}
        "http" => {
            let authority = authority_and_path.split('/').next().ok_or_else(invalid)?;
            let host = if authority.starts_with('[') {
                let end = authority.find(']').ok_or_else(invalid)?;
                &authority[..=end]
            } else {
                authority.split(':').next().ok_or_else(invalid)?
            };
            if !matches!(
                host.to_ascii_lowercase().as_str(),
                "localhost" | "127.0.0.1" | "[::1]"
            ) {
                return Err(invalid());
            }
        }
        _ => return Err(invalid()),
    }
    Ok(url.origin().ascii_serialization())
}

#[cfg(test)]
mod tests {
    use super::{ConfigWriteLock, Playback, load};
    use serde_json::{Value, json};
    use slive_core::{DeckPlayback, RevisionQueryParameter};
    use std::{fs, path::Path};
    use tempfile::tempdir;

    fn write_config(path: &Path, document: Value) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, serde_json::to_vec_pretty(&document).unwrap()).unwrap();
    }

    fn base_config() -> Value {
        json!({
            "decks": [{
                "id": "deck-one",
                "revision": "r1",
                "entry": "/deck-one/index.html",
                "clickTotals": [0]
            }],
            "notes": {},
            "approvedSourceRoot": ""
        })
    }

    fn set_path(document: &mut Value, key: &str, path: &Path) {
        document[key] = json!(path.to_string_lossy());
    }

    #[test]
    fn loads_versioned_local_config_with_absolute_site_root() {
        let temp = tempdir().unwrap();
        let site = temp.path().join("versions/v3/site");
        let source = temp.path().join("sources");
        fs::create_dir_all(&site).unwrap();
        fs::create_dir_all(&source).unwrap();
        let config_path = temp.path().join("config/local-config.json");
        let mut document = base_config();
        document["schemaVersion"] = json!(1);
        set_path(&mut document, "siteRoot", &site);
        set_path(&mut document, "approvedSourceRoot", &source);
        write_config(&config_path, document);

        let loaded = load(&config_path).unwrap();
        assert_eq!(loaded.config.schema_version, Some(1));
        assert_eq!(
            loaded.playback,
            Playback::Local {
                site_root: site.canonicalize().unwrap()
            }
        );
    }

    #[test]
    fn legacy_local_config_uses_site_next_to_config() {
        let temp = tempdir().unwrap();
        let config_dir = temp.path().join("project");
        let site = config_dir.join("site");
        let source = temp.path().join("sources");
        fs::create_dir_all(&site).unwrap();
        fs::create_dir_all(&source).unwrap();
        let config_path = config_dir.join("local-config.json");
        let mut document = base_config();
        set_path(&mut document, "approvedSourceRoot", &source);
        write_config(&config_path, document);

        let loaded = load(&config_path).unwrap();
        assert_eq!(loaded.config.schema_version, None);
        assert_eq!(
            loaded.playback,
            Playback::Local {
                site_root: site.canonicalize().unwrap()
            }
        );
    }

    #[test]
    fn rejects_unsupported_schema_and_incompatible_playback_fields() {
        let temp = tempdir().unwrap();
        let source = temp.path().join("sources");
        let site = temp.path().join("site");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&site).unwrap();
        let config_path = temp.path().join("local-config.json");
        let mut document = base_config();
        set_path(&mut document, "approvedSourceRoot", &source);
        document["schemaVersion"] = json!(9);
        set_path(&mut document, "siteRoot", &site);
        write_config(&config_path, document.clone());
        assert!(
            load(&config_path)
                .unwrap_err()
                .contains("unsupported config schemaVersion 9")
        );

        document["schemaVersion"] = json!(1);
        document["viewerOrigin"] = json!("https://slides.example/");
        write_config(&config_path, document);
        assert!(
            load(&config_path)
                .unwrap_err()
                .contains("cannot both be configured")
        );
    }

    #[test]
    fn rejects_missing_invalid_paths_and_controller_invalid_decks() {
        let temp = tempdir().unwrap();
        let source = temp.path().join("sources");
        fs::create_dir_all(&source).unwrap();
        let config_path = temp.path().join("local-config.json");
        let mut document = base_config();
        set_path(&mut document, "approvedSourceRoot", &source);
        document["schemaVersion"] = json!(1);
        write_config(&config_path, document.clone());
        assert!(
            load(&config_path)
                .unwrap_err()
                .contains("requires exactly one")
        );

        document["siteRoot"] = json!("relative/site");
        write_config(&config_path, document.clone());
        assert!(
            load(&config_path)
                .unwrap_err()
                .contains("siteRoot must be an absolute path")
        );

        document["siteRoot"] = json!(temp.path().join("missing/site").to_string_lossy());
        document["decks"] = json!([]);
        write_config(&config_path, document);
        assert!(
            load(&config_path)
                .unwrap_err()
                .contains("deck registry needs page/click bounds")
        );
    }

    #[test]
    fn normalizes_remote_origin_and_requires_absolute_auth_path() {
        let temp = tempdir().unwrap();
        let source = temp.path().join("not-created-remote-source-root");
        let config_path = temp.path().join("local-config.json");
        let mut document = base_config();
        document["schemaVersion"] = json!(1);
        document["viewerOrigin"] = json!("https://EXAMPLE.com/");
        set_path(&mut document, "approvedSourceRoot", &source);
        write_config(&config_path, document.clone());
        let loaded = load(&config_path).unwrap();
        assert_eq!(
            loaded.playback,
            Playback::Remote {
                origin: "https://example.com".into()
            }
        );

        document["authHeadersFile"] = json!("relative/headers.json");
        write_config(&config_path, document);
        assert!(
            load(&config_path)
                .unwrap_err()
                .contains("authHeadersFile must be an absolute path")
        );
    }

    #[test]
    fn loads_and_persists_only_the_supported_revision_query_strategy() {
        let temp = tempdir().unwrap();
        let source = temp.path().join("source-root");
        fs::create_dir_all(&source).unwrap();
        let config_path = temp.path().join("local-config.json");
        let mut document = base_config();
        document["schemaVersion"] = json!(1);
        document["viewerOrigin"] = json!("https://slides.example/");
        document["decks"][0]["playback"] = json!({
            "kind": "revision-query",
            "parameter": "revision"
        });
        set_path(&mut document, "approvedSourceRoot", &source);
        write_config(&config_path, document.clone());

        let loaded = load(&config_path).unwrap();
        assert_eq!(
            loaded.config.decks[0].playback,
            Some(DeckPlayback::RevisionQuery {
                parameter: RevisionQueryParameter::Revision
            })
        );
        assert_eq!(
            serde_json::to_value(&loaded.config.decks[0]).unwrap()["playback"],
            json!({ "kind": "revision-query", "parameter": "revision" })
        );

        for playback in [
            json!({ "kind": "path", "parameter": "revision" }),
            json!({ "kind": "revision-query", "parameter": "build" }),
        ] {
            document["decks"][0]["playback"] = playback;
            write_config(&config_path, document.clone());
            assert!(load(&config_path).is_err(), "invalid strategy was accepted");
        }
    }

    #[test]
    fn rejects_new_fields_in_old_configs_even_when_null() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("local-config.json");
        let mut old = base_config();
        set_path(&mut old, "siteRoot", temp.path());
        set_path(&mut old, "approvedSourceRoot", temp.path());
        for version in [None, Some(1)] {
            if let Some(version) = version {
                old["schemaVersion"] = json!(version);
            }
            write_config(&path, old.clone());
            let bytes = fs::read(&path).unwrap();
            let loaded = load(&path).unwrap();
            assert_eq!(loaded.viewer_base_path(), "/");
            assert_eq!(loaded.player_schema_version(), 1);
            assert_eq!(
                loaded.viewer_decks()[0].routing,
                Some(slive_core::DeckRouting::LegacyHistory)
            );
            assert_eq!(fs::read(&path).unwrap(), bytes);
            for location in [
                "/viewerBasePath",
                "/playerSchemaVersion",
                "/decks/0/routing",
            ] {
                let mut bad = old.clone();
                let (object, key) = location.rsplit_once('/').unwrap();
                bad.pointer_mut(object).unwrap()[key] = Value::Null;
                write_config(&path, bad);
                assert!(load(&path).is_err(), "{location}");
            }
        }
    }

    #[test]
    fn validates_version_two_local_fields_and_legacy_playback_pinning() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("local-config.json");
        let mut config = base_config();
        config["schemaVersion"] = json!(2);
        config["playerSchemaVersion"] = json!(3);
        config["viewerBasePath"] = json!("/Repo/slides/");
        config["decks"][0]["entry"] = json!("/Repo/slides/deck-one/1/");
        config["decks"][0]["routing"] = json!({"kind":"directory-index"});
        config["notes"]["deck-one"] = json!({
            "source":temp.path().join("slide.md"),
            "revision":"a".repeat(64),
            "slots":[null]
        });
        set_path(&mut config, "siteRoot", temp.path());
        set_path(&mut config, "approvedSourceRoot", temp.path());
        write_config(&path, config.clone());
        assert!(load(&path).is_ok());
        for (location, change) in [
            ("/viewerBasePath", json!("/Repo/slides")),
            ("/playerSchemaVersion", json!(2)),
            ("/decks/0/entry", json!("/outside/deck-one/1/")),
            ("/decks/0/routing", json!({"kind":"legacy-history"})),
            ("/notes/deck-one/revision", json!("invalid")),
            ("/notes/deck-one/source", json!("relative.md")),
        ] {
            let mut bad = config.clone();
            *bad.pointer_mut(location).unwrap() = change;
            write_config(&path, bad);
            assert!(load(&path).is_err(), "{location}");
        }

        config["playerSchemaVersion"] = json!(2);
        config["viewerBasePath"] = json!("/");
        config["decks"][0]["entry"] = json!("/deck-one/1");
        config["decks"][0]["routing"] = json!({"kind":"legacy-history"});
        write_config(&path, config.clone());
        assert!(load(&path).is_err());
        config["decks"][0]["playback"] = json!({"kind":"revision-query","parameter":"revision"});
        write_config(&path, config);
        assert!(load(&path).is_ok());
    }

    #[test]
    fn config_lock_rejects_contention_and_reuses_its_sidecar_after_drop() {
        let temp = tempdir().unwrap();
        let config_path = temp.path().join("local-config.json");
        fs::write(&config_path, "{}").unwrap();
        let lock_path = crate::paths::config_lock_path(&config_path).unwrap();
        let lock = ConfigWriteLock::acquire(&config_path).unwrap();
        assert!(lock_path.is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&lock_path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let error = ConfigWriteLock::acquire(&config_path).unwrap_err();
        assert!(error.contains("reload and retry"));
        let _preferences_lock =
            ConfigWriteLock::acquire(&temp.path().join("preferences.json")).unwrap();

        drop(lock);
        assert!(lock_path.is_file());
        fs::write(&lock_path, "existing sidecar").unwrap();
        let next = ConfigWriteLock::acquire(&config_path).unwrap();
        drop(next);
        assert_eq!(fs::read_to_string(lock_path).unwrap(), "existing sidecar");
    }
}
