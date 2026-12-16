//! Signed updates: reads the release manifest from the BMWeb site, checks the
//! owner's Ed25519 signature, the file's size and SHA-256, then installs it.
//!
//! - Does nothing until the owner's public key is set in [`PUBLIC_KEY_HEX`].
//! - Refuses unsigned or wrongly signed manifests, files that do not match,
//!   and versions not newer than this one.
//! - Waits while a tab is connected or the programming engine is busy.
//! - Windows and Linux: the program file is swapped by rename. macOS: the
//!   app is swapped the same way where it can be written (the Applications
//!   folder); elsewhere the checked file is put in Downloads to install by hand.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ring::signature::{Ed25519KeyPair, UnparsedPublicKey, ED25519};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::psdz::Engine;
use crate::{note, Shared};

/// Where the signed release manifest is published.
pub const MANIFEST_URL: &str = "https://bmweb.danner.ink/gateway/latest.json";
/// The owner's Ed25519 public key, 64 hex digits. Empty means no update key
/// is built in and nothing is installed.
pub const PUBLIC_KEY_HEX: &str = "fc2b1fb531d0d8955d52519b9e98b6bc3851a0f38f6cc0cc844b17e8ad9effd4";
/// What a manifest must name, so a signature for another program is refused.
pub const PRODUCT: &str = "bmweb-gateway";
/// The largest manifest read, bytes.
pub const MANIFEST_MAX: usize = 64 * 1024;
/// The largest download accepted, bytes.
pub const DOWNLOAD_MAX: u64 = 256 << 20;
/// Automatic checks are at least this far apart.
const CHECK_EVERY: Duration = Duration::from_secs(24 * 3600);
/// How often the updater looks whether a check is due or the gateway is idle.
const POLL: Duration = Duration::from_secs(60);
const MANIFEST_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// This gateway's version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// One download in a manifest.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Artifact {
    pub url: String,
    pub size: u64,
    pub sha256: String,
}

/// A release newer than this gateway, with its download for this platform.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Release {
    pub version: String,
    pub artifact: Artifact,
}

/// What a valid manifest says about this gateway.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict {
    Newer(Release),
    Current,
}

/// The platform name used in manifests, e.g. `macos-aarch64`, `windows-x86_64`.
pub fn platform() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

/// The public key from its hex form; `None` for the placeholder or anything malformed.
pub fn parse_key(hex: &str) -> Option<[u8; 32]> {
    from_hex(hex.trim())?.try_into().ok()
}

/// The built-in public key, if one is set.
pub fn public_key() -> Option<[u8; 32]> {
    parse_key(PUBLIC_KEY_HEX)
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

/// Lowercase hex of some bytes.
pub fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A version as three numbers, from `MAJOR.MINOR.PATCH`.
pub fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let mut parts = text.split('.').map(|p| {
        (!p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
            .then(|| p.parse::<u64>().ok())
            .flatten()
    });
    let v = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(v)
}

/// The manifest text for a release: the version and each platform's download.
///
/// - `version`: the release's version
/// - `files`: platform name and download, per platform
pub fn manifest_text(version: &str, files: &[(String, Artifact)]) -> String {
    let mut by_platform = serde_json::Map::new();
    for (name, a) in files {
        by_platform.insert(
            name.clone(),
            json!({ "url": a.url, "size": a.size, "sha256": a.sha256 }),
        );
    }
    json!({ "product": PRODUCT, "version": version, "files": by_platform }).to_string()
}

/// The published file: the manifest text and its signature.
///
/// - `pair`: the owner's key pair
/// - `manifest`: the text from [`manifest_text`]
pub fn sign(pair: &Ed25519KeyPair, manifest: &str) -> String {
    let signature = pair.sign(manifest.as_bytes());
    let envelope = json!({ "manifest": manifest, "signature": to_hex(signature.as_ref()) });
    serde_json::to_string_pretty(&envelope).expect("JSON serialises")
}

/// Checks a published manifest and says whether it offers a newer release.
///
/// - `bytes`: the file as fetched
/// - `key`: the owner's public key; `None` refuses everything
/// - `running`: this gateway's version
/// - `platform`: which download to pick
pub fn read_manifest(
    bytes: &[u8],
    key: Option<&[u8; 32]>,
    running: &str,
    platform: &str,
) -> Result<Verdict, String> {
    let key = key.ok_or("no update key built in")?;
    if bytes.len() > MANIFEST_MAX {
        return Err("the manifest is too large".into());
    }
    let outer: Value =
        serde_json::from_slice(bytes).map_err(|_| "the manifest does not parse".to_string())?;
    let text = outer
        .get("manifest")
        .and_then(Value::as_str)
        .ok_or("the manifest does not parse")?;
    let signature = outer
        .get("signature")
        .and_then(Value::as_str)
        .and_then(from_hex)
        .ok_or("the manifest is not signed")?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(text.as_bytes(), &signature)
        .map_err(|_| "the manifest's signature is not the owner's".to_string())?;
    let m: Value =
        serde_json::from_str(text).map_err(|_| "the manifest does not parse".to_string())?;
    if m.get("product").and_then(Value::as_str) != Some(PRODUCT) {
        return Err("the manifest is for another program".into());
    }
    let version = m
        .get("version")
        .and_then(Value::as_str)
        .ok_or("the manifest names no version")?;
    let (Some(offered), Some(here)) = (parse_version(version), parse_version(running)) else {
        return Err(format!("version {version} does not parse"));
    };
    if offered == here {
        return Ok(Verdict::Current);
    }
    if offered < here {
        return Err(format!(
            "version {version} is older than this one ({running})"
        ));
    }
    let entry = m
        .get("files")
        .and_then(|f| f.get(platform))
        .ok_or(format!("version {version} has no download for {platform}"))?;
    let url = entry.get("url").and_then(Value::as_str).unwrap_or("");
    if !url.starts_with("https://") {
        return Err("the download is not over HTTPS".into());
    }
    let size = entry.get("size").and_then(Value::as_u64).unwrap_or(0);
    if size == 0 || size > DOWNLOAD_MAX {
        return Err(format!("the download's size ({size} bytes) is not allowed"));
    }
    let sha256 = entry
        .get("sha256")
        .and_then(Value::as_str)
        .filter(|h| h.len() == 64 && from_hex(h).is_some())
        .ok_or("the download has no SHA-256")?
        .to_ascii_lowercase();
    Ok(Verdict::Newer(Release {
        version: version.to_string(),
        artifact: Artifact {
            url: url.to_string(),
            size,
            sha256,
        },
    }))
}

/// A download being written to a temporary file, counted and hashed as it comes.
pub struct Receiving {
    path: PathBuf,
    file: tokio::fs::File,
    hash: Sha256,
    got: u64,
    want: Artifact,
}

impl Receiving {
    /// Starts a temporary file for `want` at `path`, replacing any left there.
    pub async fn start(path: PathBuf, want: Artifact) -> Result<Receiving, String> {
        let _ = tokio::fs::remove_file(&path).await;
        let file = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .await
            .map_err(|e| format!("{}: {e}", path.display()))?;
        Ok(Receiving {
            path,
            file,
            hash: Sha256::new(),
            got: 0,
            want,
        })
    }

    /// Adds received bytes; refuses more than the manifest's size.
    pub async fn push(&mut self, chunk: &[u8]) -> Result<(), String> {
        self.got += chunk.len() as u64;
        if self.got > self.want.size {
            return Err("the download is larger than the manifest says".into());
        }
        self.hash.update(chunk);
        self.file.write_all(chunk).await.map_err(|e| e.to_string())
    }

    /// Writes the file out and checks its size and SHA-256; gives its path.
    pub async fn finish(mut self) -> Result<PathBuf, String> {
        self.file.flush().await.map_err(|e| e.to_string())?;
        self.file.sync_all().await.map_err(|e| e.to_string())?;
        if self.got != self.want.size {
            return Err(format!(
                "the download is {} bytes, the manifest says {}",
                self.got, self.want.size
            ));
        }
        if to_hex(&self.hash.clone().finalize()) != self.want.sha256 {
            return Err("the download's SHA-256 does not match the manifest".into());
        }
        Ok(self.path.clone())
    }

    /// The temporary file's path.
    pub fn path(&self) -> &Path {
        &self.path
    }
}

/// The file kept beside the program while a replaced copy may still be running.
fn old_copy(program: &Path) -> PathBuf {
    let name = program.file_name().unwrap_or_default().to_string_lossy();
    program.with_file_name(format!("{name}.old"))
}

/// Puts a checked download in the program's place by rename.
///
/// - `new`: the checked download, in the program's folder
/// - `program`: the program file to replace
pub fn swap(new: &Path, program: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(new, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| e.to_string())?;
    }
    if cfg!(windows) {
        // a running program cannot be overwritten, only renamed aside
        let old = old_copy(program);
        let _ = std::fs::remove_file(&old);
        std::fs::rename(program, &old).map_err(|e| format!("{}: {e}", program.display()))?;
        if let Err(e) = std::fs::rename(new, program) {
            let _ = std::fs::rename(&old, program);
            return Err(format!("{}: {e}", program.display()));
        }
        Ok(())
    } else {
        std::fs::rename(new, program).map_err(|e| format!("{}: {e}", program.display()))
    }
}

/// Removes the copy a previous update set aside, and any unfinished download.
pub fn tidy(program: &Path) {
    let _ = std::fs::remove_file(old_copy(program));
    let _ = std::fs::remove_file(temp_beside(program));
    if let Some(app) = app_bundle(program) {
        let _ = std::fs::remove_dir_all(old_copy(&app));
        let _ = std::fs::remove_dir_all(unpacked_beside(&app));
        let _ = std::fs::remove_file(temp_beside(&app));
    }
}

/// The macOS app a program file is in (`X.app/Contents/MacOS/program`), if any.
pub fn app_bundle(program: &Path) -> Option<PathBuf> {
    let app = program.parent()?.parent()?.parent()?;
    (app.extension()? == "app").then(|| app.to_path_buf())
}

/// The folder an app's update is unpacked in, beside the app.
fn unpacked_beside(app: &Path) -> PathBuf {
    let name = app.file_name().unwrap_or_default().to_string_lossy();
    app.with_file_name(format!(".{name}.update"))
}

/// Whether files can be put beside a path. An app macOS runs from a download
/// folder sits in a read-only copy, where they cannot.
fn writable_beside(path: &Path) -> bool {
    let probe = path.with_file_name(format!(".bmweb-gateway-{}", std::process::id()));
    let made = std::fs::create_dir(&probe).is_ok();
    let _ = std::fs::remove_dir(&probe);
    made
}

/// Puts the app in a checked zip in an app's place (macOS). The app that is
/// running keeps running from the copy set aside.
///
/// - `zip`: the checked download, holding one app
/// - `app`: the app to replace
pub fn swap_app(zip: &Path, app: &Path) -> Result<(), String> {
    let work = unpacked_beside(app);
    let _ = std::fs::remove_dir_all(&work);
    // ditto keeps what an app's signature covers: permissions and attributes
    let unpacked = std::process::Command::new("/usr/bin/ditto")
        .args(["-x", "-k"])
        .arg(zip)
        .arg(&work)
        .status()
        .map_err(|e| format!("unpacking: {e}"))?;
    let new = std::fs::read_dir(&work)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .find(|p| p.extension().is_some_and(|x| x == "app") && p.is_dir());
    let placed = match new {
        Some(new) if unpacked.success() => {
            let old = old_copy(app);
            let _ = std::fs::remove_dir_all(&old);
            std::fs::rename(app, &old)
                .and_then(|()| {
                    std::fs::rename(&new, app).inspect_err(|_| {
                        let _ = std::fs::rename(&old, app);
                    })
                })
                .map_err(|e| format!("{}: {e}", app.display()))
        }
        _ => Err("the download holds no app".to_string()),
    };
    let _ = std::fs::remove_dir_all(&work);
    let _ = std::fs::remove_file(zip);
    placed
}

/// The temporary download beside a file.
fn temp_beside(target: &Path) -> PathBuf {
    let name = target.file_name().unwrap_or_default().to_string_lossy();
    target.with_file_name(format!(".{name}.download"))
}

/// A safe file name for a download on macOS, from its URL.
fn file_name_from(url: &str, version: &str) -> String {
    let last = url
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("");
    let clean = !last.is_empty()
        && !last.starts_with('.')
        && last
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    if clean {
        last.to_string()
    } else {
        format!("bmweb-gateway-{version}")
    }
}

/// A web client that speaks only HTTPS and follows only HTTPS redirects.
fn web_client() -> Result<reqwest::Client, String> {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::custom(|a| {
            if a.url().scheme() != "https" {
                a.error("redirected away from HTTPS")
            } else if a.previous().len() >= 5 {
                a.error("too many redirects")
            } else {
                a.follow()
            }
        }))
        .build()
        .map_err(|e| e.to_string())
}

/// Fetches the manifest, refusing more than [`MANIFEST_MAX`] bytes.
async fn fetch_manifest(http: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let mut resp = http
        .get(url)
        .header("Cache-Control", "no-cache")
        .timeout(MANIFEST_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("cannot reach the site ({e})"))?;
    if !resp.status().is_success() {
        return Err(format!("the site answered {}", resp.status()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        if body.len() + chunk.len() > MANIFEST_MAX {
            return Err("the manifest is too large".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// Downloads a release to a temporary file at `temp` and checks it.
async fn download(http: &reqwest::Client, a: &Artifact, temp: PathBuf) -> Result<PathBuf, String> {
    let mut into = Receiving::start(temp, a.clone()).await?;
    let result = async {
        let mut resp = http
            .get(&a.url)
            .timeout(DOWNLOAD_TIMEOUT)
            .send()
            .await
            .map_err(|e| format!("cannot download ({e})"))?;
        if !resp.status().is_success() {
            return Err(format!("the download answered {}", resp.status()));
        }
        if resp.content_length().is_some_and(|n| n != a.size) {
            return Err("the download's size does not match the manifest".into());
        }
        while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
            into.push(&chunk).await?;
        }
        Ok(())
    }
    .await;
    let temp = into.path().to_path_buf();
    let checked = match result {
        Ok(()) => into.finish().await,
        Err(e) => Err(e),
    };
    if checked.is_err() {
        let _ = tokio::fs::remove_file(&temp).await;
    }
    checked
}

/// Where the updater stands, as the window shows it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Phase {
    Idle,
    NoKey,
    Checking,
    UpToDate,
    /// a newer version waits until BMWeb is not using the gateway
    Available(String),
    Downloading(String),
    /// the program file is replaced; a restart uses it
    Installed(String),
    /// the checked file is in this folder for the user to install
    Downloaded(String, PathBuf),
    Failed(String),
}

impl Phase {
    /// The status line.
    pub fn line(&self) -> String {
        match self {
            Phase::Idle => "Not checked yet".into(),
            Phase::NoKey => "No update key built in: updates are off".into(),
            Phase::Checking => "Checking for updates...".into(),
            Phase::UpToDate => "Up to date".into(),
            Phase::Available(v) => {
                format!("Version {v} is available. It installs when BMWeb is not connected.")
            }
            Phase::Downloading(v) => format!("Downloading version {v}..."),
            Phase::Installed(v) => format!("Version {v} is installed. Restart to use it."),
            Phase::Downloaded(v, at) => format!(
                "Version {v} is downloaded and checked. Quit the gateway and install it from {}. \
                 Kept in the Applications folder, the gateway updates itself.",
                at.display()
            ),
            Phase::Failed(e) => e.clone(),
        }
    }

    /// Whether the window should mention it outside the settings.
    pub fn announce(&self) -> bool {
        matches!(
            self,
            Phase::Available(_) | Phase::Installed(_) | Phase::Downloaded(..)
        )
    }
}

/// Checks for and installs updates in the background.
pub struct Updater {
    status: Shared,
    engine: Option<Arc<Engine>>,
    /// the program file, as it was found at start
    program: Option<PathBuf>,
    key: Option<[u8; 32]>,
    phase: Mutex<Phase>,
    /// a release found and not yet installed
    pending: Mutex<Option<Release>>,
    auto: AtomicBool,
    manual: AtomicBool,
    wake: tokio::sync::Notify,
    /// when the last check ran, kept across runs
    stamp: PathBuf,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

impl Updater {
    /// An updater for this program.
    ///
    /// - `status`: the gateway's status, to see connected tabs
    /// - `engine`: the programming engine, to see it busy
    /// - `auto`: whether to check by itself
    pub fn new(status: Shared, engine: Option<Arc<Engine>>, auto: bool) -> Arc<Updater> {
        let program = std::env::current_exe()
            .ok()
            .and_then(|p| p.canonicalize().ok());
        if let Some(p) = &program {
            tidy(p);
        }
        let key = public_key();
        Arc::new(Updater {
            status,
            engine,
            program,
            key,
            phase: Mutex::new(if key.is_some() {
                Phase::Idle
            } else {
                Phase::NoKey
            }),
            pending: Mutex::new(None),
            auto: AtomicBool::new(auto),
            manual: AtomicBool::new(false),
            wake: tokio::sync::Notify::new(),
            stamp: crate::psdz::home().join("update-checked"),
        })
    }

    pub fn phase(&self) -> Phase {
        self.phase.lock().map(|p| p.clone()).unwrap_or(Phase::Idle)
    }

    /// Moves to a phase and puts the change in the activity.
    fn set(&self, phase: Phase) {
        let line = phase.line();
        let changed = match self.phase.lock() {
            Ok(mut p) => std::mem::replace(&mut *p, phase.clone()) != phase,
            Err(_) => false,
        };
        if changed && !matches!(phase, Phase::Idle | Phase::NoKey) {
            note(&self.status, format!("update: {line}"));
        }
    }

    /// The program file to start again after an install.
    pub fn program(&self) -> Option<&Path> {
        self.program.as_deref()
    }

    /// Turns automatic checks on or off.
    pub fn set_auto(&self, on: bool) {
        self.auto.store(on, Ordering::SeqCst);
        self.wake.notify_one();
    }

    /// Asks for a check now.
    pub fn check_now(&self) {
        self.manual.store(true, Ordering::SeqCst);
        self.wake.notify_one();
    }

    /// Whether a tab is connected, a car is open or the engine is working.
    pub fn busy(&self) -> bool {
        let tabs = self
            .status
            .lock()
            .map(|s| s.clients > 0 || !s.connections.is_empty())
            .unwrap_or(true);
        tabs || self.engine.as_ref().is_some_and(|e| e.busy())
    }

    fn due(&self) -> bool {
        let last = std::fs::read_to_string(&self.stamp)
            .ok()
            .and_then(|t| t.trim().parse::<u64>().ok())
            .unwrap_or(0);
        now_secs().saturating_sub(last) >= CHECK_EVERY.as_secs()
    }

    /// Runs until the program ends: checks when due or asked, installs when idle.
    pub async fn run(self: Arc<Self>) {
        let http = match web_client() {
            Ok(c) => c,
            Err(e) => return self.set(Phase::Failed(format!("Update check failed: {e}"))),
        };
        loop {
            let manual = self.manual.swap(false, Ordering::SeqCst);
            if manual || (self.auto.load(Ordering::SeqCst) && self.due()) {
                self.check(&http).await;
            }
            let pending = self.pending.lock().ok().and_then(|p| p.clone());
            if let Some(release) = pending {
                if self.busy() {
                    self.set(Phase::Available(release.version.clone()));
                } else {
                    self.install(&http, release).await;
                }
            }
            tokio::select! {
                _ = self.wake.notified() => {}
                _ = tokio::time::sleep(POLL) => {}
            }
        }
    }

    /// Fetches and reads the manifest; a newer release becomes pending.
    async fn check(&self, http: &reqwest::Client) {
        if self.key.is_none() {
            return self.set(Phase::NoKey);
        }
        let before = self.phase();
        if matches!(before, Phase::Installed(_) | Phase::Downloading(_)) {
            return;
        }
        self.set(Phase::Checking);
        let _ = std::fs::create_dir_all(self.stamp.parent().unwrap_or(Path::new(".")));
        let _ = std::fs::write(&self.stamp, now_secs().to_string());
        let bytes = match fetch_manifest(http, MANIFEST_URL).await {
            Ok(b) => b,
            Err(e) => return self.set(Phase::Failed(format!("Update check failed: {e}"))),
        };
        match read_manifest(&bytes, self.key.as_ref(), VERSION, &platform()) {
            Ok(Verdict::Current) => self.set(Phase::UpToDate),
            Ok(Verdict::Newer(release)) => {
                // already downloaded for the user to install
                if let Phase::Downloaded(v, at) = &before {
                    if *v == release.version && at.is_file() {
                        return self.set(before);
                    }
                }
                self.set(Phase::Available(release.version.clone()));
                if let Ok(mut p) = self.pending.lock() {
                    *p = Some(release);
                }
            }
            Err(e) => {
                self.set(Phase::Failed(format!("Update refused: {e}")));
            }
        }
    }

    /// Downloads and checks a release, then installs it or, on macOS, leaves it in Downloads.
    async fn install(&self, http: &reqwest::Client, release: Release) {
        if let Ok(mut p) = self.pending.lock() {
            *p = None;
        }
        let v = release.version.clone();
        // macOS: the app is replaced where it can be; else the user installs the file
        let app = self
            .program
            .as_deref()
            .filter(|_| cfg!(target_os = "macos"))
            .and_then(app_bundle)
            .filter(|app| writable_beside(app));
        let reveal = cfg!(target_os = "macos") && app.is_none();
        let target = if let Some(app) = &app {
            app.clone()
        } else if reveal {
            let downloads = std::env::var_os("HOME")
                .map(|h| PathBuf::from(h).join("Downloads"))
                .filter(|d| d.is_dir())
                .unwrap_or_else(crate::psdz::home);
            downloads.join(file_name_from(&release.artifact.url, &v))
        } else {
            match &self.program {
                Some(p) => p.clone(),
                None => {
                    return self.set(Phase::Failed(
                        "Update failed: the program's own file was not found".into(),
                    ))
                }
            }
        };
        self.set(Phase::Downloading(v.clone()));
        let checked = match download(http, &release.artifact, temp_beside(&target)).await {
            Ok(path) => path,
            Err(e) => {
                return self.set(Phase::Failed(format!("Update failed: {e}")));
            }
        };
        let placed = if app.is_some() {
            swap_app(&checked, &target)
        } else if reveal {
            std::fs::rename(&checked, &target).map_err(|e| e.to_string())
        } else {
            swap(&checked, &target)
        };
        if let Err(e) = placed {
            let _ = std::fs::remove_file(&checked);
            return self.set(Phase::Failed(format!("Update failed: {e}")));
        }
        if reveal {
            self.set(Phase::Downloaded(v, target));
        } else {
            self.set(Phase::Installed(v));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::KeyPair;

    const HERE: &str = "macos-aarch64";

    /// A folder `NAME.app` holding one file with the given text.
    #[cfg(target_os = "macos")]
    fn app_with(dir: &Path, text: &str) -> PathBuf {
        let app = dir.join("Test.app");
        std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        std::fs::write(app.join("Contents/MacOS/program"), text).unwrap();
        app
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_app_is_replaced_from_its_zip() {
        let dir = std::env::temp_dir().join(format!("bmweb-swap-app-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let made = app_with(&dir.join("made"), "new");
        let zip = dir.join("new.zip");
        let zipped = std::process::Command::new("/usr/bin/ditto")
            .args(["-c", "-k", "--keepParent"])
            .arg(&made)
            .arg(&zip)
            .status()
            .unwrap();
        assert!(zipped.success());
        let app = app_with(&dir.join("installed"), "old");
        let program = app.join("Contents/MacOS/program");
        assert_eq!(app_bundle(&program).as_deref(), Some(app.as_path()));
        assert!(writable_beside(&app));

        swap_app(&zip, &app).unwrap();
        assert_eq!(std::fs::read_to_string(&program).unwrap(), "new");
        assert!(old_copy(&app).is_dir(), "the running copy is set aside");
        tidy(&program);
        assert!(!old_copy(&app).exists());
        assert!(!unpacked_beside(&app).exists());

        std::fs::write(&zip, b"not a zip").unwrap();
        assert!(swap_app(&zip, &app).is_err());
        assert_eq!(std::fs::read_to_string(&program).unwrap(), "new");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A throwaway key pair and its public key.
    fn pair() -> (Ed25519KeyPair, [u8; 32]) {
        let doc = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let pair = Ed25519KeyPair::from_pkcs8(doc.as_ref()).unwrap();
        let key = pair.public_key().as_ref().try_into().unwrap();
        (pair, key)
    }

    fn artifact() -> Artifact {
        Artifact {
            url: "https://example.org/bmweb-gateway".into(),
            size: 5,
            sha256: to_hex(&Sha256::digest(b"hello")),
        }
    }

    fn signed(pair: &Ed25519KeyPair, version: &str) -> String {
        sign(pair, &manifest_text(version, &[(HERE.into(), artifact())]))
    }

    #[test]
    fn reads_a_signed_newer_release() {
        let (pair, key) = pair();
        let got = read_manifest(signed(&pair, "0.2.0").as_bytes(), Some(&key), "0.1.0", HERE);
        assert_eq!(
            got,
            Ok(Verdict::Newer(Release {
                version: "0.2.0".into(),
                artifact: artifact()
            }))
        );
    }

    #[test]
    fn refuses_what_does_not_parse() {
        let (_, key) = pair();
        for bad in ["", "{", "[]", "{\"manifest\":1}", "null"] {
            assert!(read_manifest(bad.as_bytes(), Some(&key), "0.1.0", HERE).is_err());
        }
        let big = vec![b' '; MANIFEST_MAX + 1];
        assert!(read_manifest(&big, Some(&key), "0.1.0", HERE).is_err());
    }

    #[test]
    fn refuses_unsigned_and_wrongly_signed() {
        let (pair, key) = pair();
        let (other, _) = self::pair();
        let text = manifest_text("0.2.0", &[(HERE.into(), artifact())]);
        let unsigned = json!({ "manifest": text }).to_string();
        assert!(read_manifest(unsigned.as_bytes(), Some(&key), "0.1.0", HERE).is_err());
        let by_other = sign(&other, &text);
        assert!(read_manifest(by_other.as_bytes(), Some(&key), "0.1.0", HERE).is_err());
        // a changed manifest under the original signature
        let mut env: Value = serde_json::from_str(&signed(&pair, "0.2.0")).unwrap();
        let changed = env["manifest"].as_str().unwrap().replace("0.2.0", "0.3.0");
        env["manifest"] = changed.into();
        let tampered = env.to_string();
        assert!(read_manifest(tampered.as_bytes(), Some(&key), "0.1.0", HERE).is_err());
    }

    #[test]
    fn refuses_older_and_reports_equal_as_current() {
        let (pair, key) = pair();
        let m = signed(&pair, "0.1.0");
        assert_eq!(
            read_manifest(m.as_bytes(), Some(&key), "0.1.0", HERE),
            Ok(Verdict::Current)
        );
        assert!(read_manifest(m.as_bytes(), Some(&key), "0.1.1", HERE).is_err());
        assert!(read_manifest(m.as_bytes(), Some(&key), "1.0.0", HERE).is_err());
        assert!(parse_version("0.10.0") > parse_version("0.9.9"));
        assert_eq!(parse_version("1.2"), None);
        assert_eq!(parse_version("1.2.3-beta"), None);
    }

    #[test]
    fn placeholder_key_refuses_everything() {
        let (pair, _) = pair();
        let m = signed(&pair, "9.0.0");
        for placeholder in ["", "not a key", "abcd"] {
            let key = parse_key(placeholder);
            assert_eq!(key, None);
            assert_eq!(
                read_manifest(m.as_bytes(), key.as_ref(), "0.1.0", HERE),
                Err("no update key built in".into())
            );
        }
    }

    #[test]
    fn refuses_bad_downloads_in_the_manifest() {
        let (pair, key) = pair();
        let with = |a: Artifact| sign(&pair, &manifest_text("0.2.0", &[(HERE.into(), a)]));
        let http = Artifact {
            url: "http://example.org/x".into(),
            ..artifact()
        };
        let huge = Artifact {
            size: DOWNLOAD_MAX + 1,
            ..artifact()
        };
        let nohash = Artifact {
            sha256: "abc".into(),
            ..artifact()
        };
        for a in [http, huge, nohash] {
            assert!(read_manifest(with(a).as_bytes(), Some(&key), "0.1.0", HERE).is_err());
        }
        let m = signed(&pair, "0.2.0");
        assert!(read_manifest(m.as_bytes(), Some(&key), "0.1.0", "windows-x86_64").is_err());
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bmweb-update-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn checks_the_download_size_and_hash() {
        let dir = scratch("receive");
        let ok = Receiving::start(dir.join("a"), artifact()).await.unwrap();
        let mut ok = ok;
        ok.push(b"hel").await.unwrap();
        ok.push(b"lo").await.unwrap();
        assert_eq!(ok.finish().await.unwrap(), dir.join("a"));

        let mut long = Receiving::start(dir.join("b"), artifact()).await.unwrap();
        assert!(long.push(b"hello!").await.is_err());

        let mut short = Receiving::start(dir.join("c"), artifact()).await.unwrap();
        short.push(b"hell").await.unwrap();
        assert!(short.finish().await.is_err());

        let mut wrong = Receiving::start(dir.join("d"), artifact()).await.unwrap();
        wrong.push(b"jello").await.unwrap();
        assert!(wrong.finish().await.is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn swaps_the_program_file() {
        let dir = scratch("swap");
        let program = dir.join("bmweb-gateway");
        std::fs::write(&program, b"old").unwrap();
        let new = temp_beside(&program);
        std::fs::write(&new, b"new").unwrap();
        swap(&new, &program).unwrap();
        assert_eq!(std::fs::read(&program).unwrap(), b"new");
        assert!(!new.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn names_downloads_safely() {
        assert_eq!(
            file_name_from("https://x.org/a/BMWeb-gateway-0.2.0.zip?x=1", "0.2.0"),
            "BMWeb-gateway-0.2.0.zip"
        );
        assert_eq!(
            file_name_from("https://x.org/a/..", "0.2.0"),
            "bmweb-gateway-0.2.0"
        );
        assert_eq!(
            file_name_from("https://x.org/", "0.2.0"),
            "bmweb-gateway-0.2.0"
        );
    }
}
