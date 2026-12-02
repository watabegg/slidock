use std::{
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
};

pub const APP_IDENTIFIER: &str = "io.github.watabegg.slive";
// Keep existing private notes in place when the bundle/GTK identifier changes.
pub const NOTES_DATA_IDENTIFIER: &str = "local.slidev.lab";

pub fn default_config_path() -> Result<PathBuf, String> {
    dirs::config_dir()
        .filter(|path| path.is_absolute())
        .map(|path| path.join(APP_IDENTIFIER).join("local-config.json"))
        .ok_or_else(|| {
            "could not locate the OS configuration directory; pass --config <path>".into()
        })
}

pub fn config_lock_path(config_path: &Path) -> Result<PathBuf, String> {
    if !config_path.is_absolute() {
        return Err("config path must be absolute before locking".into());
    }
    let parent = config_path
        .parent()
        .ok_or("config path has no parent directory")?
        .canonicalize()
        .map_err(|error| format!("cannot resolve config directory: {error}"))?;
    let name = config_path
        .file_name()
        .ok_or("config path has no file name")?;
    let mut lock_name = name.to_os_string();
    lock_name.push(".lock");
    Ok(parent.join(lock_name))
}

pub fn resolve_config_path(
    args: &[OsString],
    cwd: &Path,
    development_config: Option<&Path>,
    debug_assertions: bool,
    user_config: Option<&Path>,
) -> Result<PathBuf, String> {
    if !cwd.is_absolute() {
        return Err("process working directory must be absolute".into());
    }

    let mut selected = None;
    let mut index = 0;
    while index < args.len() {
        if args[index] == OsStr::new("--config") {
            if selected.is_some() {
                return Err("--config may only be provided once".into());
            }
            let value = args.get(index + 1).ok_or("--config requires a path")?;
            if value.is_empty() || value.to_string_lossy().starts_with("--") {
                return Err("--config requires a path".into());
            }
            selected = Some(value.as_os_str());
            index += 2;
        } else {
            index += 1;
        }
    }

    if let Some(value) = selected {
        let path = PathBuf::from(value);
        return Ok(if path.is_absolute() {
            path
        } else {
            cwd.join(path)
        });
    }

    let project_config = cwd.join(".slidev-stage/local-config.json");
    if project_config.is_file() {
        return Ok(project_config);
    }
    if debug_assertions {
        if let Some(path) = development_config.filter(|path| path.is_file()) {
            if !path.is_absolute() {
                return Err("development config path must be absolute".into());
            }
            return Ok(path.to_path_buf());
        }
    }
    if let Some(path) = user_config {
        if !path.is_absolute() {
            return Err("user config path must be absolute".into());
        }
        return Ok(path.to_path_buf());
    }
    Err("no Slive config found; pass --config <path>".into())
}

#[cfg(test)]
mod tests {
    use super::resolve_config_path;
    use std::{ffi::OsString, fs, path::Path};
    use tempfile::tempdir;

    fn args(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    #[test]
    fn keeps_absolute_config_independent_of_working_directory() {
        let temp = tempdir().unwrap();
        let cwd = temp.path().join("empty-cwd");
        let config = temp.path().join("project/config.json");
        fs::create_dir_all(&cwd).unwrap();
        fs::create_dir_all(config.parent().unwrap()).unwrap();
        fs::write(&config, "{}").unwrap();

        assert_eq!(
            resolve_config_path(
                &args(&["--config", config.to_str().unwrap()]),
                &cwd,
                None,
                true,
                None
            )
            .unwrap(),
            config
        );
    }

    #[test]
    fn anchors_relative_config_to_process_working_directory() {
        let temp = tempdir().unwrap();
        let cwd = temp.path().join("project");
        fs::create_dir_all(&cwd).unwrap();
        assert_eq!(
            resolve_config_path(
                &args(&["--config", "config/local.json"]),
                &cwd,
                None,
                true,
                None
            )
            .unwrap(),
            cwd.join("config/local.json")
        );
    }

    #[test]
    fn rejects_repeated_and_missing_config_arguments() {
        let temp = tempdir().unwrap();
        let repeated = resolve_config_path(
            &args(&["--config", "a.json", "--config", "b.json"]),
            temp.path(),
            None,
            true,
            None,
        );
        assert!(repeated.unwrap_err().contains("only be provided once"));

        let missing = resolve_config_path(&args(&["--config"]), temp.path(), None, true, None);
        assert!(missing.unwrap_err().contains("requires a path"));
    }

    #[test]
    fn prefers_project_config_and_uses_development_fallback_only_in_debug() {
        let temp = tempdir().unwrap();
        let cwd = temp.path().join("project");
        let project = cwd.join(".slidev-stage/local-config.json");
        let development = temp.path().join("apps/slive/artifacts/local-config.json");
        fs::create_dir_all(project.parent().unwrap()).unwrap();
        fs::create_dir_all(development.parent().unwrap()).unwrap();
        fs::write(&project, "{}").unwrap();
        fs::write(&development, "{}").unwrap();
        assert_eq!(
            resolve_config_path(&[], &cwd, Some(&development), true, None).unwrap(),
            project
        );

        fs::remove_file(&project).unwrap();
        assert_eq!(
            resolve_config_path(&[], &cwd, Some(&development), true, None).unwrap(),
            development
        );
        let release = resolve_config_path(&[], &cwd, Some(&development), false, None);
        assert!(release.unwrap_err().contains("no Slive config found"));
    }

    #[test]
    fn menu_launch_uses_user_config_even_before_it_exists() {
        let temp = tempdir().unwrap();
        let user = temp.path().join("user/local-config.json");
        assert_eq!(
            resolve_config_path(&[], temp.path(), None, false, Some(&user)).unwrap(),
            user
        );
        assert!(!user.exists());
        assert_eq!(
            resolve_config_path(
                &args(&["--config", "other.json"]),
                temp.path(),
                None,
                false,
                Some(&user)
            )
            .unwrap(),
            temp.path().join("other.json")
        );
        assert!(
            resolve_config_path(
                &[],
                temp.path(),
                None,
                false,
                Some(Path::new("relative.json"))
            )
            .is_err()
        );
    }

    #[test]
    fn ignores_missing_project_and_development_configs() {
        let temp = tempdir().unwrap();
        let cwd = temp.path().join("empty");
        fs::create_dir_all(&cwd).unwrap();
        let missing_development = Path::new("/no/such/stage-config.json");
        assert!(resolve_config_path(&[], &cwd, Some(missing_development), true, None).is_err());
    }
}
