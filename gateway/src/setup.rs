//! First-time setup of the programming engine: fetches a Java runtime, BMW's
//! PSdZ web service and the data the engine starts from into the gateway's
//! own folder ([`installed`]).
//!
//! - The window fetches nothing until the user starts it.
//! - Every download is checked against a SHA-256 built in here or, for the
//!   data, in the data manifest.
//! - Unpacking happens in this program: no shell, tar or unzip is run.

use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::psdz::{installed, jar_at, java_at, Engine, State};
use crate::psdzdata::{
    local_path, mirror_get, parse_manifest, sha256_hex, unpack, web_client, Store,
};
use crate::{note, Shared};

/// The web service the setup fetches, and its manifest's SHA-256
/// (`scripts/pack-engine.py` prints both).
pub const ENGINE_VERSION: &str = "462.260402.4";
pub const ENGINE_MANIFEST_SHA256: &str =
    "4758af9915216587c5080883e20e8eec106f9c736c4e4b20a68d3ce1c4cae63a";

/// About how much the setup downloads, MB, for the window.
pub const DOWNLOAD_MB: u64 = 160;

/// How long the runtime's download may take.
const RUNTIME_TIMEOUT: Duration = Duration::from_secs(1800);

/// A Java runtime download: Eclipse Temurin, from Adoptium's releases.
struct Runtime {
    /// OS and architecture, as `std::env::consts` name them
    platform: &'static str,
    file: &'static str,
    size: u64,
    sha256: &'static str,
}

const RUNTIME_BASE: &str =
    "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/";

const RUNTIMES: [Runtime; 5] = [
    Runtime {
        platform: "macos-aarch64",
        file: "OpenJDK21U-jre_aarch64_mac_hotspot_21.0.13.1_2.tar.gz",
        size: 47_946_379,
        sha256: "848feb1906c7de79de4f8391636042193fbd46eff86e26299506c4656f62c260",
    },
    Runtime {
        platform: "macos-x86_64",
        file: "OpenJDK21U-jre_x64_mac_hotspot_21.0.13.1_2.tar.gz",
        size: 41_907_486,
        sha256: "10cee6ba4cd83fd4613a3f0bb3ef9dddd68c68d5f3ccfcc7e456707c9e1eafe0",
    },
    Runtime {
        platform: "windows-x86_64",
        file: "OpenJDK21U-jre_x64_windows_hotspot_21.0.13.1_2.zip",
        size: 49_108_427,
        sha256: "e15ee1e54a5a3b38027a09cedfa87bc3348d7dd3ce50866dd3d9671d7fffc6c1",
    },
    Runtime {
        platform: "linux-x86_64",
        file: "OpenJDK21U-jre_x64_linux_hotspot_21.0.13.1_2.tar.gz",
        size: 52_190_567,
        sha256: "18f44fab9065217f3ba61d0eef8a7b5f3c3713aa7293001b0d4ac10ede3850f0",
    },
    Runtime {
        platform: "linux-aarch64",
        file: "OpenJDK21U-jre_aarch64_linux_hotspot_21.0.13.1_2.tar.gz",
        size: 51_283_573,
        sha256: "52bc58323d9266538a6361a3cf8365fc1186dd9510d7f33f623681c4aabb7e72",
    },
];

/// Where the setup stands, as the window shows it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Step {
    Idle,
    /// what is being fetched, and its bytes so far and in all
    Working {
        what: &'static str,
        done: u64,
        total: u64,
    },
    Done,
    Failed(String),
}

/// Runs the first-time setup and tells where it stands.
pub struct Installer {
    status: Shared,
    engine: Arc<Engine>,
    step: Mutex<Step>,
}

impl Installer {
    pub fn new(status: Shared, engine: Arc<Engine>) -> Arc<Installer> {
        Arc::new(Installer {
            status,
            engine,
            step: Mutex::new(Step::Idle),
        })
    }

    pub fn step(&self) -> Step {
        self.step.lock().map(|s| s.clone()).unwrap_or(Step::Idle)
    }

    fn set(&self, step: Step) {
        if let Ok(mut s) = self.step.lock() {
            *s = step;
        }
    }

    /// Whether the engine is missing and this setup can put it in place: not
    /// when the environment names where the engine is.
    pub fn needed(&self) -> bool {
        let named = ["BMWEB_PSDZ_JAR", "BMWEB_PSDZ_JAVA", "BMWEB_PSDZ_DATA"]
            .iter()
            .any(|v| std::env::var_os(v).is_some());
        !named && matches!(self.engine.state(), State::NotInstalled(_))
    }

    /// Runs the setup unless it runs already; the engine is looked for again when it ends.
    pub async fn run(&self) {
        {
            let Ok(mut step) = self.step.lock() else {
                return;
            };
            if matches!(*step, Step::Working { .. }) {
                return;
            }
            *step = Step::Working {
                what: "Starting",
                done: 0,
                total: 0,
            };
        }
        note(&self.status, "programming setup started");
        match self.install(&installed()).await {
            Ok(()) => {
                self.engine.relocate();
                note(&self.status, "programming setup finished");
                self.set(Step::Done);
            }
            Err(e) => {
                note(&self.status, format!("programming setup failed: {e}"));
                self.set(Step::Failed(e));
            }
        }
    }

    /// Shows a download as started and answers what counts its bytes.
    fn begin(&self, what: &'static str, total: u64) -> impl Fn(u64) + Sync + '_ {
        let done = AtomicU64::new(0);
        self.set(Step::Working {
            what,
            done: 0,
            total,
        });
        move |n: u64| {
            self.set(Step::Working {
                what,
                done: done.fetch_add(n, Ordering::Relaxed) + n,
                total,
            })
        }
    }

    /// Fetches what `root` lacks: `runtime`, `webservice`, then `data`.
    async fn install(&self, root: &Path) -> Result<(), String> {
        let http = web_client();
        let runtime = root.join("runtime");
        if java_at(&runtime).is_none() {
            let platform = crate::update::platform();
            let pick = RUNTIMES
                .iter()
                .find(|r| r.platform == platform)
                .ok_or_else(|| {
                    format!("no Java runtime is known for {platform}: set BMWEB_PSDZ_JAVA")
                })?;
            let count = self.begin("Java runtime", pick.size);
            let archive = fetch_runtime(&http, pick, &count).await?;
            let zip = pick.file.ends_with(".zip");
            let into = runtime.clone();
            tokio::task::spawn_blocking(move || {
                place(&into, |dir| unpack_runtime(&archive, zip, dir))
            })
            .await
            .map_err(|e| e.to_string())??;
            if java_at(&runtime).is_none() {
                return Err("the Java runtime unpacked without a java program".into());
            }
            note(&self.status, "programming setup: Java runtime in place");
        }

        let webservice = root.join("webservice");
        if jar_at(&webservice).is_none() {
            let nothing = |_: u64| {};
            let path = format!("psdz/engine/{ENGINE_VERSION}.json");
            let manifest = mirror_get(&http, &path, None, &nothing).await?;
            if sha256_hex(&manifest) != ENGINE_MANIFEST_SHA256 {
                return Err("the engine's manifest does not match its checksum".into());
            }
            let json = serde_json::from_slice(&manifest).map_err(|e| format!("manifest: {e}"))?;
            let files = parse_manifest(&json)?;
            let pack = files
                .values()
                .map(|e| e.pack.clone())
                .find(|p| !p.is_empty())
                .ok_or("the engine's manifest names no pack")?;
            let total = files
                .values()
                .map(|e| e.offset + e.length)
                .max()
                .unwrap_or(0);
            let count = self.begin("Programming engine", total);
            let bytes = mirror_get(&http, &pack, Some((0, total)), &count).await?;
            let into = webservice.clone();
            tokio::task::spawn_blocking(move || {
                place(&into, |dir| {
                    for (rel, entry) in &files {
                        let (from, to) = (
                            entry.offset as usize,
                            (entry.offset + entry.length) as usize,
                        );
                        let packed = bytes
                            .get(from..to)
                            .filter(|_| entry.pack == pack)
                            .ok_or_else(|| format!("{rel}: not in the pack"))?;
                        let file = unpack(packed)?;
                        if sha256_hex(&file) != entry.sha256 {
                            return Err(format!("{rel}: does not match its checksum"));
                        }
                        let dest =
                            local_path(dir, rel).ok_or_else(|| format!("{rel}: not a path"))?;
                        write(&dest, &file)?;
                    }
                    Ok(())
                })
            })
            .await
            .map_err(|e| e.to_string())??;
            note(&self.status, "programming setup: engine in place");
        }

        let data = root.join("data");
        let folder = data.join("psdzdata");
        std::fs::create_dir_all(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
        self.set(Step::Working {
            what: "Base data",
            done: 0,
            total: 0,
        });
        let say = |line: String| note(&self.status, line);
        let progress = |done: u64, total: u64| {
            self.set(Step::Working {
                what: "Base data",
                done,
                total,
            })
        };
        Store::new(data).ensure_base(&say, &progress).await
    }
}

/// Downloads a runtime archive whole and checks it.
async fn fetch_runtime(
    http: &reqwest::Client,
    pick: &Runtime,
    count: &(dyn Fn(u64) + Sync),
) -> Result<Vec<u8>, String> {
    let url = format!("{RUNTIME_BASE}{}", pick.file);
    let mut resp = http
        .get(&url)
        .timeout(RUNTIME_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("Java runtime: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Java runtime: the download answered {}",
            resp.status()
        ));
    }
    let mut got = Vec::with_capacity(pick.size as usize);
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Java runtime: {e}"))?
    {
        if got.len() + chunk.len() > pick.size as usize {
            return Err("Java runtime: the download is larger than expected".into());
        }
        got.extend_from_slice(&chunk);
        count(chunk.len() as u64);
    }
    if sha256_hex(&got) != pick.sha256 {
        return Err("Java runtime: the download does not match its checksum".into());
    }
    Ok(got)
}

/// Fills a folder beside `dest` with `fill`, then puts it in `dest`'s place.
fn place(dest: &Path, fill: impl FnOnce(&Path) -> Result<(), String>) -> Result<(), String> {
    let mut name = dest.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    let side = dest.with_file_name(name);
    let said = |e: std::io::Error| format!("{}: {e}", dest.display());
    let _ = std::fs::remove_dir_all(&side);
    std::fs::create_dir_all(&side).map_err(said)?;
    fill(&side)?;
    let _ = std::fs::remove_dir_all(dest);
    std::fs::rename(&side, dest).map_err(said)
}

fn write(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    let said = |e: std::io::Error| format!("{}: {e}", dest.display());
    if let Some(dir) = dest.parent() {
        std::fs::create_dir_all(dir).map_err(said)?;
    }
    std::fs::write(dest, bytes).map_err(said)
}

/// An archive entry's place under `dir`, without the archive's top folder;
/// `None` for the top folder itself or a path that would leave `dir`.
fn inside(dir: &Path, entry: &Path) -> Option<PathBuf> {
    let mut parts = entry.components().filter(|c| *c != Component::CurDir);
    if !matches!(parts.next()?, Component::Normal(_)) {
        return None;
    }
    let mut at = dir.to_path_buf();
    let mut any = false;
    for part in parts {
        match part {
            Component::Normal(p) => at.push(p),
            _ => return None,
        }
        any = true;
    }
    any.then_some(at)
}

/// Unpacks a runtime archive (`.tar.gz`, or `.zip` when `zip`) into `dir`,
/// dropping its top folder.
pub fn unpack_runtime(archive: &[u8], zip: bool, dir: &Path) -> Result<(), String> {
    let said = |e: std::io::Error| format!("Java runtime: {e}");
    if zip {
        let mut files = zip::ZipArchive::new(std::io::Cursor::new(archive))
            .map_err(|e| format!("Java runtime: {e}"))?;
        for i in 0..files.len() {
            let mut file = files
                .by_index(i)
                .map_err(|e| format!("Java runtime: {e}"))?;
            let Some(dest) = file.enclosed_name().and_then(|n| inside(dir, &n)) else {
                continue;
            };
            if file.is_dir() {
                std::fs::create_dir_all(&dest).map_err(said)?;
                continue;
            }
            let mut bytes = Vec::with_capacity(file.size() as usize);
            file.read_to_end(&mut bytes).map_err(said)?;
            write(&dest, &bytes)?;
        }
        return Ok(());
    }
    let mut files = tar::Archive::new(flate2::read::GzDecoder::new(archive));
    for entry in files.entries().map_err(said)? {
        let mut entry = entry.map_err(said)?;
        let path = entry.path().map_err(said)?.into_owned();
        let Some(dest) = inside(dir, &path) else {
            continue;
        };
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).map_err(said)?;
        }
        entry.unpack(&dest).map_err(said)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Entries land under the folder without the archive's top folder; none can leave it.
    #[test]
    fn entries_stay_inside_the_folder() {
        let dir = Path::new("/r");
        assert_eq!(
            inside(dir, Path::new("jdk-21-jre/bin/java")),
            Some(PathBuf::from("/r/bin/java"))
        );
        assert_eq!(
            inside(dir, Path::new("./jdk-21-jre/lib")),
            Some(PathBuf::from("/r/lib"))
        );
        assert_eq!(inside(dir, Path::new("jdk-21-jre")), None);
        assert_eq!(inside(dir, Path::new("jdk-21-jre/../../etc/passwd")), None);
        assert_eq!(inside(dir, Path::new("/etc/passwd")), None);
    }

    /// Both archive kinds unpack, keeping a program runnable.
    #[test]
    fn unpacks_tar_gz_and_zip() {
        let tmp = std::env::temp_dir().join(format!("bmweb-setup-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);

        let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::fast(),
        ));
        let mut head = tar::Header::new_gnu();
        head.set_size(2);
        head.set_mode(0o755);
        head.set_cksum();
        tar.append_data(&mut head, "top/bin/java", &b"hi"[..])
            .unwrap();
        let gz = tar.into_inner().unwrap().finish().unwrap();
        unpack_runtime(&gz, false, &tmp.join("a")).unwrap();
        assert_eq!(std::fs::read(tmp.join("a/bin/java")).unwrap(), b"hi");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(tmp.join("a/bin/java"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o111, 0o111);
        }

        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let plain = zip::write::SimpleFileOptions::default();
        zip.start_file("top/bin/java.exe", plain).unwrap();
        std::io::Write::write_all(&mut zip, b"hi").unwrap();
        let zipped = zip.finish().unwrap().into_inner();
        unpack_runtime(&zipped, true, &tmp.join("b")).unwrap();
        assert_eq!(std::fs::read(tmp.join("b/bin/java.exe")).unwrap(), b"hi");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
