use slive::config::ConfigWriteLock;
use std::{
    env,
    io::{self, BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

const CHILD_CONFIG_PATH: &str = "SLIVE_TEST_LOCK_CHILD_CONFIG_PATH";

struct Writer(Child);

impl Writer {
    fn start(command: &mut Command) -> Self {
        let mut writer = Self(
            command
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let stdout = writer.0.stdout.take().unwrap();
        let (send, receive) = mpsc::channel();
        thread::spawn(move || {
            let ready = BufReader::new(stdout)
                .lines()
                .map_while(Result::ok)
                .any(|line| line == "locked");
            let _ = send.send(ready);
        });
        assert!(
            receive.recv_timeout(Duration::from_secs(10)).unwrap(),
            "writer exited before acquiring the lock"
        );
        writer
    }

    fn kill(mut self) {
        self.0.kill().unwrap();
        let status = self.0.wait().unwrap();
        assert!(!status.success());
        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            assert_eq!(status.signal(), Some(libc::SIGKILL));
        }
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn rust_writer(path: &Path) -> Writer {
    Writer::start(
        Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "killing_rust_writer_releases_config_lock",
                "--nocapture",
            ])
            .env(CHILD_CONFIG_PATH, path),
    )
}

#[test]
fn killing_rust_writer_releases_config_lock() {
    if let Some(path) = env::var_os(CHILD_CONFIG_PATH) {
        let _lock = ConfigWriteLock::acquire(Path::new(&path)).unwrap();
        println!("locked");
        io::stdout().flush().unwrap();
        io::copy(&mut io::stdin().lock(), &mut io::sink()).unwrap();
        return;
    }

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let writer = rust_writer(&path);
    let lock_path = slive::paths::config_lock_path(&path).unwrap();
    assert!(lock_path.is_file());
    assert!(
        ConfigWriteLock::acquire(&path)
            .unwrap_err()
            .contains("reload and retry")
    );

    writer.kill();
    assert!(lock_path.is_file());
    let _lock = ConfigWriteLock::acquire(&path).unwrap();
    assert!(!path.exists());
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "requires Node 24 and a built @slidock/slive-tools package"]
fn node_and_rust_writers_exclude_each_other_and_recover_after_kill() {
    fn node_writer(path: &Path) -> Command {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/slive-tools/tests/fixtures/config-lock-writer.mjs");
        let mut command = Command::new("node");
        command.arg(fixture).arg(path);
        command
    }

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let lock_path = slive::paths::config_lock_path(&path).unwrap();
    std::fs::write(&lock_path, []).unwrap();

    let node = Writer::start(node_writer(&path).arg("--prepare-hold"));
    assert!(
        ConfigWriteLock::acquire(&path)
            .unwrap_err()
            .contains("reload and retry")
    );
    node.kill();
    assert!(lock_path.is_file());
    drop(ConfigWriteLock::acquire(&path).unwrap());

    let rust = rust_writer(&path);
    let result = node_writer(&path).output().unwrap();
    assert_eq!(result.status.code(), Some(1));
    assert_eq!(result.stderr, b"CONFIG_LOCKED\n");
    rust.kill();
    assert!(lock_path.is_file());
    let result = node_writer(&path).output().unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}
