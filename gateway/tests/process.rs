//! The gateway program stops its engine when it is asked to end, and a
//! second gateway on the same folder leaves the first one's files alone.
#![cfg(unix)]

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use futures_util::SinkExt;
use serde_json::json;
use tokio_tungstenite::tungstenite::Message;

/// A gateway folder for one test: an engine whose java is a script that
/// only waits, and a data folder with an empty manifest, so nothing is fetched.
struct Home {
    dir: PathBuf,
}

impl Home {
    fn new(name: &str) -> Home {
        let dir = std::env::temp_dir().join(format!("bmweb-gw-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data/psdzdata")).unwrap();
        let manifest = format!("data/manifest-{}.json", bmweb_gateway::psdzdata::VERSION);
        std::fs::write(dir.join(manifest), r#"{"files":{}}"#).unwrap();
        std::fs::write(dir.join("Psdz-Webservice-1.jar"), "").unwrap();
        let java = dir.join("java");
        std::fs::write(
            &java,
            "#!/bin/sh\necho $$ > \"$FAKE_JAVA_PID\"\nexec sleep 600\n",
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&java, std::fs::Permissions::from_mode(0o755)).unwrap();
        // downloads are not kept, and no update is looked for
        let settings = r#"{"keepFiles":false,"autoUpdate":false}"#;
        std::fs::write(dir.join("settings.json"), settings).unwrap();
        Home { dir }
    }

    /// Starts a gateway without a window on a free port of this machine.
    fn gateway(&self) -> Gateway {
        let started = Command::new(env!("CARGO_BIN_EXE_bmweb-gateway"))
            .args(["--headless", "--listen", "127.0.0.1:0"])
            .env("BMWEB_GATEWAY_HOME", &self.dir)
            .env("BMWEB_PSDZ_JAVA", self.dir.join("java"))
            .env("BMWEB_PSDZ_JAR", self.dir.join("Psdz-Webservice-1.jar"))
            .env("BMWEB_PSDZ_DATA", self.dir.join("data"))
            .env("FAKE_JAVA_PID", self.java_pid_file())
            .env_remove("BMWEB_PSDZ_MIRROR")
            .env_remove("BMWEB_PSDZ_BUNDLE")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        Gateway(started)
    }

    fn java_pid_file(&self) -> PathBuf {
        self.dir.join("java.pid")
    }
}

/// A started gateway; it is killed with the test if it still runs.
struct Gateway(Child);

impl Drop for Gateway {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Gateway {
    /// Whether it has ended within `secs`, and how.
    fn ended(&mut self, secs: u64) -> Option<std::process::ExitStatus> {
        until(secs, || self.0.try_wait().is_ok_and(|s| s.is_some()));
        self.0.try_wait().ok().flatten()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        // the stand-in java, should a failed test have left it
        if let Ok(pid) = std::fs::read_to_string(self.java_pid_file()) {
            signal("-KILL", pid.trim());
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Sends a signal to a process; whether it was delivered.
fn signal(kind: &str, pid: &str) -> bool {
    Command::new("kill")
        .args([kind, pid])
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// Waits until `ready` holds, at most `secs`.
fn until(secs: u64, mut ready: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < end {
        if ready() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    ready()
}

/// The address a gateway says it serves on. Its output is read on to the
/// end, so the gateway can always write.
fn serving_at(gateway: &mut Gateway) -> String {
    let out = BufReader::new(gateway.0.stdout.take().unwrap());
    let (found, at) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in out.lines().map_while(Result::ok) {
            if let Some((_, at)) = line.split_once("at ws://") {
                let _ = found.send(format!("ws://{at}"));
            }
        }
    });
    at.recv_timeout(Duration::from_secs(20))
        .expect("the gateway starts serving")
}

/// Ends a gateway with the signal the system sends, and waits for it.
fn end(mut gateway: Gateway) {
    assert!(signal("-TERM", &gateway.0.id().to_string()));
    assert!(gateway.ended(15).is_some(), "the gateway did not end");
}

fn put(data: &Path, rel: &str) -> PathBuf {
    let at = data.join(rel);
    std::fs::create_dir_all(at.parent().unwrap()).unwrap();
    std::fs::write(&at, b"12345").unwrap();
    at
}

#[tokio::test]
async fn a_signal_to_end_stops_the_engine() {
    let home = Home::new("sigterm");
    let mut gateway = home.gateway();
    let at = serving_at(&mut gateway);
    let (mut ws, _) = tokio_tungstenite::connect_async(&at).await.unwrap();
    let start = json!({ "id": 1, "op": "psdzStart" }).to_string();
    ws.send(Message::Text(start.into())).await.unwrap();
    let pid_file = home.java_pid_file();
    assert!(until(15, || pid_file.is_file()), "the engine did not start");
    let java = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .to_string();
    assert!(signal("-0", &java), "the engine runs");

    end(gateway);
    assert!(
        until(10, || !signal("-0", &java)),
        "the engine was left running"
    );
}

#[tokio::test]
async fn a_second_gateway_leaves_the_first_ones_files() {
    let home = Home::new("second");
    let mut first = home.gateway();
    serving_at(&mut first);
    // a file the first gateway downloaded, in its list of downloads
    let data = home.dir.join("data");
    let fetched = put(&data, "psdzdata/swe/swfl/fetched.bin");
    std::fs::write(
        data.join("downloaded.txt"),
        "psdzdata/swe/swfl/fetched.bin\n",
    )
    .unwrap();

    let mut second = home.gateway();
    let ended = second.ended(15).expect("the second gateway closes");
    assert!(!ended.success());
    let mut said = String::new();
    let mut err = second.0.stderr.take().unwrap();
    std::io::Read::read_to_string(&mut err, &mut said).unwrap();
    assert!(said.contains("already running"), "{said}");
    assert!(
        fetched.is_file(),
        "the second gateway deleted the first one's file"
    );

    // the first one still tidies up its own files when it ends
    end(first);
    assert!(!fetched.exists());
}
