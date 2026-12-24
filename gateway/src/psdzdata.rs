//! PSdZ data files fetched on demand from the sharded mirrors.
//!
//! The manifest maps each file under `psdzdata/` to a pack, an offset and a
//! length; each file is zstd-packed on its own. A file is fetched with one
//! range request, unpacked, checked against its SHA-256 and written into the
//! engine's data folder.
//!
//! - A manifest fetched from a mirror must match [`MANIFEST_SHA256`].
//! - Only files in the data folder's list of downloads are ever deleted.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::{watch, Mutex};

/// The data version the manifest describes.
pub const VERSION: &str = "4.63.22";
/// SHA-256 of that version's manifest on the mirrors; set with [`VERSION`].
pub const MANIFEST_SHA256: &str =
    "ac280917c555ad2de22ca20878fa19adf1078fede2cb2f4a639baa8704bd10fa";

/// Mirrors holding the packs, tried in order.
pub const MIRRORS: [&str; 3] = [
    "https://huggingface.co/datasets/CraigFG/istr/resolve/main/",
    "https://huggingface.co/datasets/HarryG8/istr/resolve/main/",
    "https://huggingface.co/datasets/VerilP0/istr/resolve/main/",
];

/// The mirrors to try, in order; `BMWEB_PSDZ_MIRROR` names one to try first.
pub fn mirrors() -> Vec<String> {
    std::env::var("BMWEB_PSDZ_MIRROR")
        .ok()
        .into_iter()
        .chain(MIRRORS.iter().map(|m| m.to_string()))
        .collect()
}

/// The data the engine needs before any car is known, as manifest path starts.
const BASE: [&str; 6] = [
    "psdzdata/mainseries/",
    "psdzdata/mapping/",
    "psdzdata/security/",
    "psdzdata/extLibs/",
    "psdzdata/temp/",
    "psdzdata/SDP ",
];

/// Files this close together in a pack are fetched with one request, bytes.
const JOIN_GAP: u64 = 64 << 10;

/// The longest a download may go without receiving anything, ms.
pub(crate) const STALL_MS: u64 = 60_000;

/// Where one file sits in a pack.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub sha256: String,
    pub size: u64,
    /// the pack's path on the mirror; empty for an empty file
    pub pack: String,
    pub offset: u64,
    pub length: u64,
}

/// Reads the manifest's `files` table: path -> [sha256, size, pack, offset, length].
pub fn parse_manifest(json: &Value) -> Result<HashMap<String, Entry>, String> {
    let files = json
        .get("files")
        .and_then(Value::as_object)
        .ok_or("the manifest has no files table")?;
    let mut out = HashMap::with_capacity(files.len());
    for (path, v) in files {
        let a = v.as_array().ok_or_else(|| format!("{path}: not a list"))?;
        let text = |i: usize| a.get(i).and_then(Value::as_str).unwrap_or("").to_string();
        let num = |i: usize| a.get(i).and_then(Value::as_u64).unwrap_or(0);
        out.insert(
            path.clone(),
            Entry {
                sha256: text(0),
                size: num(1),
                pack: text(2),
                offset: num(3),
                length: num(4),
            },
        );
    }
    Ok(out)
}

/// The data files a reply or request names: today the coding data (CAFD) of
/// every software id in it, as paths under the data folder.
pub fn needed_files(json: &Value) -> Vec<String> {
    let mut found = HashSet::new();
    walk(json, &mut found);
    let mut list: Vec<String> = found.into_iter().collect();
    list.sort();
    list
}

fn walk(v: &Value, found: &mut HashSet<String>) {
    match v {
        Value::Object(o) => {
            if let Some(path) = cafd_path(o) {
                found.insert(path);
            }
            for x in o.values() {
                walk(x, found);
            }
        }
        Value::Array(a) => a.iter().for_each(|x| walk(x, found)),
        _ => {}
    }
}

/// `psdzdata/swe/cafd/cafd_0000007e.caf.002_003_004` for a CAFD software id.
fn cafd_path(o: &serde_json::Map<String, Value>) -> Option<String> {
    if !o
        .get("processClass")
        .and_then(Value::as_str)?
        .eq_ignore_ascii_case("CAFD")
    {
        return None;
    }
    let id = o.get("id").and_then(Value::as_str)?;
    if id.len() != 8 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let part = |k: &str| o.get(k).and_then(Value::as_u64);
    Some(format!(
        "psdzdata/swe/cafd/cafd_{}.caf.{:03}_{:03}_{:03}",
        id.to_ascii_lowercase(),
        part("mainVersion")?,
        part("subVersion")?,
        part("patchVersion")?
    ))
}

/// One piece of software by its id: class (SWFL, BTLD, CAFD...), number and version.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SoftwareId {
    pub class: String,
    pub id: String,
    pub version: (u64, u64, u64),
}

impl SoftwareId {
    /// Start and end of its files' manifest paths: `psdzdata/swe/swfl/swfl_000003a5.` and `.004_004_002`.
    fn path_ends(&self) -> (String, String) {
        let class = self.class.to_ascii_lowercase();
        let (a, b, c) = self.version;
        (
            format!(
                "psdzdata/swe/{class}/{class}_{}.",
                self.id.to_ascii_lowercase()
            ),
            format!(".{a:03}_{b:03}_{c:03}"),
        )
    }
}

/// Every software id a plan or a list of ids names, of any class: in its
/// objects and in the plan text (XML) it carries.
pub fn software_ids(json: &Value) -> Vec<SoftwareId> {
    let mut found = HashSet::new();
    ids_in(json, &mut found);
    let mut list: Vec<SoftwareId> = found.into_iter().collect();
    list.sort();
    list
}

fn ids_in(v: &Value, found: &mut HashSet<SoftwareId>) {
    match v {
        Value::Object(o) => {
            if let Some(id) = id_of(o) {
                found.insert(id);
            }
            o.values().for_each(|x| ids_in(x, found));
        }
        Value::Array(a) => a.iter().for_each(|x| ids_in(x, found)),
        Value::String(text) if text.contains("<processClass>") => ids_in_xml(text, found),
        _ => {}
    }
}

/// A class name as the data folders spell it: letters only, short.
fn class_ok(class: &str) -> bool {
    (2..=8).contains(&class.len()) && class.chars().all(|c| c.is_ascii_alphabetic())
}

fn id_ok(id: &str) -> bool {
    id.len() == 8 && id.chars().all(|c| c.is_ascii_hexdigit())
}

fn id_of(o: &serde_json::Map<String, Value>) -> Option<SoftwareId> {
    // the class is a name, or an object holding one
    let class = match o.get("processClass")? {
        Value::String(s) => s.as_str(),
        Value::Object(c) => c.get("name").and_then(Value::as_str)?,
        _ => return None,
    };
    let id = o.get("id").and_then(Value::as_str)?;
    if !class_ok(class) || !id_ok(id) {
        return None;
    }
    let part = |k: &str| o.get(k).and_then(Value::as_u64);
    Some(SoftwareId {
        class: class.to_ascii_uppercase(),
        id: id.to_ascii_lowercase(),
        version: (
            part("mainVersion")?,
            part("subVersion")?,
            part("patchVersion")?,
        ),
    })
}

/// The text between `<name>` and `</name>`, first one in `xml`.
fn tag<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let from = xml.find(&format!("<{name}>"))? + name.len() + 2;
    let len = xml[from..].find(&format!("</{name}>"))?;
    Some(xml[from..from + len].trim())
}

/// Ids written as `<processClass>..</processClass><id>..</id><mainVersion>..` in a plan's XML.
fn ids_in_xml(xml: &str, found: &mut HashSet<SoftwareId>) {
    for piece in xml.split("<processClass>").skip(1) {
        // one id's fields follow its class, before the next id starts
        let piece = piece.get(..400).unwrap_or(piece);
        let Some(class) = piece.split("</processClass>").next() else {
            continue;
        };
        let number = |name: &str| tag(piece, name).and_then(|t| t.parse::<u64>().ok());
        let (Some(id), Some(a), Some(b), Some(c)) = (
            tag(piece, "id"),
            number("mainVersion"),
            number("subVersion"),
            number("patchVersion"),
        ) else {
            continue;
        };
        let class = class.trim();
        if class_ok(class) && id_ok(id) {
            found.insert(SoftwareId {
                class: class.to_ascii_uppercase(),
                id: id.to_ascii_lowercase(),
                version: (a, b, c),
            });
        }
    }
}

/// The manifest paths of the files that make up the given software ids.
pub fn files_of(ids: &[SoftwareId], known: &HashMap<String, Entry>) -> Vec<String> {
    let ends: Vec<(String, String)> = ids.iter().map(SoftwareId::path_ends).collect();
    let mut list: Vec<String> = known
        .keys()
        .filter(|k| {
            ends.iter()
                .any(|(start, end)| k.starts_with(start) && k.ends_with(end))
        })
        .cloned()
        .collect();
    list.sort();
    list
}

/// A manifest path as a file under the data folder, refusing anything that
/// would leave it.
pub fn local_path(data: &Path, rel: &str) -> Option<PathBuf> {
    let mut p = data.to_path_buf();
    for part in rel.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains(['\\', ':']) {
            return None;
        }
        p.push(part);
    }
    Some(p)
}

/// Unpacks one zstd frame.
pub fn unpack(packed: &[u8]) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut out = Vec::new();
    ruzstd::decoding::StreamingDecoder::new(packed)
        .map_err(|e| format!("not zstd: {e}"))?
        .read_to_end(&mut out)
        .map_err(|e| format!("zstd: {e}"))?;
    Ok(out)
}

/// Lowercase hex SHA-256.
pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The on-demand store: the manifest (fetched once, kept beside the data)
/// and the files fetched so far.
pub struct Store {
    data: PathBuf,
    http: reqwest::Client,
    /// where files are fetched from, tried in order
    mirrors: Vec<String>,
    manifest: Mutex<Option<Arc<HashMap<String, Entry>>>>,
    /// the series the data has planning data for
    series: tokio::sync::OnceCell<HashSet<String>>,
    progress: watch::Sender<Download>,
}

/// Bytes of the downloads under way: fetched so far, and in all. Nothing is
/// being fetched when `total` is 0.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Download {
    pub done: u64,
    pub total: u64,
}

/// One call's share of the downloads: added to the progress while it runs,
/// taken out again when it ends, however it ends.
struct Batch<'a> {
    progress: &'a watch::Sender<Download>,
    total: u64,
    done: AtomicU64,
    /// what the progress was last told, so it changes in steps, not per chunk
    told: AtomicU64,
}

impl<'a> Batch<'a> {
    fn new(progress: &'a watch::Sender<Download>, total: u64) -> Batch<'a> {
        progress.send_modify(|p| p.total += total);
        Batch {
            progress,
            total,
            done: AtomicU64::new(0),
            told: AtomicU64::new(0),
        }
    }

    /// Counts bytes received; the progress moves every half percent of this batch.
    fn add(&self, bytes: u64) {
        let done = self.done.fetch_add(bytes, Ordering::Relaxed) + bytes;
        let told = self.told.load(Ordering::Relaxed);
        if done.saturating_sub(told) >= (self.total / 200).max(1 << 18) || done >= self.total {
            self.told.store(done, Ordering::Relaxed);
            self.progress
                .send_modify(|p| p.done += done.saturating_sub(told));
        }
    }
}

impl Drop for Batch<'_> {
    fn drop(&mut self) {
        let told = self.told.load(Ordering::Relaxed);
        let total = self.total;
        self.progress.send_modify(|p| {
            p.done = p.done.saturating_sub(told);
            p.total = p.total.saturating_sub(total);
            if p.total == 0 {
                p.done = 0;
            }
        });
    }
}

/// Reads a response's body whole. Fails when nothing arrives for `stall`
/// or more than `most` bytes come; `count` hears of the bytes as they arrive.
pub(crate) async fn read_body(
    resp: &mut reqwest::Response,
    most: Option<u64>,
    stall: Duration,
    count: &(dyn Fn(u64) + Sync),
) -> Result<Vec<u8>, String> {
    let mut got = Vec::with_capacity(most.unwrap_or(0) as usize);
    loop {
        let chunk = tokio::time::timeout(stall, resp.chunk())
            .await
            .map_err(|_| format!("nothing received for {} s", stall.as_secs()))?
            .map_err(|e| e.to_string())?;
        let Some(chunk) = chunk else {
            return Ok(got);
        };
        if most.is_some_and(|m| (got.len() + chunk.len()) as u64 > m) {
            return Err("more was sent than asked for".into());
        }
        got.extend_from_slice(&chunk);
        count(chunk.len() as u64);
    }
}

/// Bytes of a URL, a range of them (start, length) when given. A range must
/// come as exactly that range.
async fn get_one(
    http: &reqwest::Client,
    url: &str,
    range: Option<(u64, u64)>,
    stall: Duration,
    count: &(dyn Fn(u64) + Sync),
) -> Result<Vec<u8>, String> {
    let mut req = http.get(url);
    if let Some((from, len)) = range {
        if len == 0 {
            return Ok(Vec::new());
        }
        req = req.header("Range", format!("bytes={from}-{}", from + len - 1));
    }
    let mut resp = tokio::time::timeout(stall, req.send())
        .await
        .map_err(|_| format!("no answer in {} s", stall.as_secs()))?
        .map_err(|e| e.to_string())?;
    // a whole file stands for a range only when the range starts the file
    let fits = match (resp.status().as_u16(), range) {
        (206, Some(_)) | (200, None) => true,
        (200, Some((from, _))) => from == 0,
        _ => false,
    };
    if !fits {
        return Err(format!("answered {}", resp.status()));
    }
    let body = read_body(&mut resp, range.map(|(_, len)| len), stall, count).await?;
    if range.is_some_and(|(_, len)| body.len() as u64 != len) {
        return Err("less was sent than asked for".into());
    }
    Ok(body)
}

/// Fetches a path from the first of `bases` whose answer `accept` takes;
/// a base that stalls, answers oddly or sends what `accept` refuses is passed over.
pub(crate) async fn get_from<T>(
    http: &reqwest::Client,
    bases: &[String],
    path: &str,
    range: Option<(u64, u64)>,
    stall: Duration,
    count: &(dyn Fn(u64) + Sync),
    accept: &(dyn Fn(Vec<u8>) -> Result<T, String> + Sync),
) -> Result<T, String> {
    let mut last = String::from("no mirror to ask");
    for base in bases {
        let got = get_one(http, &format!("{base}{path}"), range, stall, count).await;
        match got.and_then(accept) {
            Ok(v) => return Ok(v),
            Err(e) => last = format!("{e} (from {base})"),
        }
    }
    Err(format!("{path}: {last}"))
}

/// Fetches a mirror path, a range of it (start, length) when given, from the
/// first mirror whose answer `accept` takes: `accept` checks the bytes and
/// gives what is kept of them. `count` hears of the bytes as they arrive.
pub async fn mirror_get<T>(
    http: &reqwest::Client,
    path: &str,
    range: Option<(u64, u64)>,
    count: &(dyn Fn(u64) + Sync),
    accept: &(dyn Fn(Vec<u8>) -> Result<T, String> + Sync),
) -> Result<T, String> {
    let stall = Duration::from_millis(STALL_MS);
    get_from(http, &mirrors(), path, range, stall, count, accept).await
}

/// A packed file unpacked, if it matches its manifest entry's checksum.
fn checked(rel: &str, entry: &Entry, packed: &[u8]) -> Result<Vec<u8>, String> {
    let file = unpack(packed).map_err(|e| format!("{rel}: {e}"))?;
    if sha256_hex(&file) != entry.sha256 {
        return Err(format!(
            "{rel}: the fetched file does not match its checksum"
        ));
    }
    Ok(file)
}

/// The data manifest as fetched, if it is the one this gateway was built for.
fn manifest_checked(bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    if sha256_hex(&bytes) != MANIFEST_SHA256 {
        return Err("the data manifest does not match its checksum".into());
    }
    Ok(bytes)
}

/// Files of one pack that sit close together: where the run starts, its
/// length, and each file's manifest path.
#[derive(Debug, PartialEq, Eq)]
pub struct Run {
    pub pack: String,
    pub start: u64,
    pub length: u64,
    pub files: Vec<String>,
}

/// Groups files into runs, each one request: neighbours in a pack no more
/// than `gap` bytes apart go together. Empty files are left out.
pub fn runs(files: &[String], known: &HashMap<String, Entry>, gap: u64) -> Vec<Run> {
    let mut placed: Vec<(&Entry, &String)> = files
        .iter()
        .filter_map(|f| known.get(f).map(|e| (e, f)))
        .filter(|(e, _)| e.length > 0 && !e.pack.is_empty())
        .collect();
    placed.sort_by(|a, b| (&a.0.pack, a.0.offset).cmp(&(&b.0.pack, b.0.offset)));
    let mut out: Vec<Run> = Vec::new();
    for (e, f) in placed {
        match out.last_mut() {
            Some(r) if r.pack == e.pack && e.offset <= r.start + r.length + gap => {
                r.length = r.length.max(e.offset + e.length - r.start);
                r.files.push(f.clone());
            }
            _ => out.push(Run {
                pack: e.pack.clone(),
                start: e.offset,
                length: e.length,
                files: vec![f.clone()],
            }),
        }
    }
    out
}

/// The series whose planning data (`psdzdata/kiswb/SERIES/`) a call names,
/// in its path or anywhere in its body.
pub fn series_named(path: &str, body: Option<&Value>, series: &HashSet<String>) -> Vec<String> {
    fn words<'a>(v: &'a Value, into: &mut Vec<&'a str>) {
        match v {
            Value::String(s) => into.push(s),
            Value::Array(a) => a.iter().for_each(|x| words(x, into)),
            Value::Object(o) => o.values().for_each(|x| words(x, into)),
            _ => {}
        }
    }
    let mut seen: Vec<&str> = path.split(['/', '?', '&', '=']).collect();
    if let Some(b) = body {
        words(b, &mut seen);
    }
    let mut named: Vec<String> = seen
        .into_iter()
        .filter(|w| series.contains(*w))
        .map(str::to_string)
        .collect();
    named.sort();
    named.dedup();
    named
}

/// A web client. Sets up TLS first: every client needs it, also one that only talks to this machine.
pub fn web_client() -> reqwest::Client {
    // ring builds on every platform without extra tools (no post-quantum key exchange, not needed for public data)
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::new()
}

impl Store {
    pub fn new(data: PathBuf) -> Store {
        Store::with_mirrors(data, mirrors())
    }

    /// A store that fetches from the given mirrors.
    pub(crate) fn with_mirrors(data: PathBuf, mirrors: Vec<String>) -> Store {
        Store {
            data,
            http: web_client(),
            mirrors,
            manifest: Mutex::new(None),
            series: tokio::sync::OnceCell::new(),
            progress: watch::channel(Download::default()).0,
        }
    }

    /// Follows the progress of downloads.
    pub fn subscribe(&self) -> watch::Receiver<Download> {
        self.progress.subscribe()
    }

    /// The manifest, read from the kept copy or fetched and kept.
    async fn manifest(
        &self,
        say: &(dyn Fn(String) + Sync),
    ) -> Result<Arc<HashMap<String, Entry>>, String> {
        let mut held = self.manifest.lock().await;
        if let Some(m) = held.as_ref() {
            return Ok(m.clone());
        }
        let kept = self.data.join(manifest_name());
        let bytes = match tokio::fs::read(&kept).await {
            Ok(b) => b,
            Err(_) => {
                let started = Instant::now();
                let path = format!("psdz/manifests/{VERSION}.json");
                let b = self.get(&path, None, None, &manifest_checked).await?;
                write_whole(&kept, &b).await?;
                say(format!(
                    "programming data: manifest {VERSION} fetched ({} KB, {:.1} s)",
                    b.len() >> 10,
                    started.elapsed().as_secs_f64()
                ));
                b
            }
        };
        let json: Value = serde_json::from_slice(&bytes).map_err(|e| format!("manifest: {e}"))?;
        let m = Arc::new(parse_manifest(&json)?);
        *held = Some(m.clone());
        Ok(m)
    }

    /// Fetches a mirror path as [`mirror_get`] does, counted into `batch`.
    async fn get<T>(
        &self,
        path: &str,
        range: Option<(u64, u64)>,
        batch: Option<&Batch<'_>>,
        accept: &(dyn Fn(Vec<u8>) -> Result<T, String> + Sync),
    ) -> Result<T, String> {
        let count = |n: u64| {
            if let Some(b) = batch {
                b.add(n);
            }
        };
        let stall = Duration::from_millis(STALL_MS);
        get_from(
            &self.http,
            &self.mirrors,
            path,
            range,
            stall,
            &count,
            accept,
        )
        .await
    }

    /// Whether a manifest file is in the data folder at its full size.
    async fn here(&self, rel: &str, entry: &Entry) -> bool {
        match local_path(&self.data, rel) {
            Some(at) => tokio::fs::metadata(&at)
                .await
                .is_ok_and(|m| m.len() == entry.size),
            None => false,
        }
    }

    /// Makes sure the data the engine needs before any car is known is in
    /// the data folder; `progress` hears the bytes fetched and to fetch.
    /// These files are not listed as downloads: they stay when the gateway closes.
    pub async fn ensure_base(
        &self,
        say: &(dyn Fn(String) + Sync),
        progress: &(dyn Fn(u64, u64) + Sync),
    ) -> Result<(), String> {
        let manifest = self.manifest(say).await?;
        let mut missing = Vec::new();
        for (rel, entry) in manifest.iter() {
            if !BASE.iter().any(|b| rel.starts_with(b)) {
                continue;
            }
            let dest =
                local_path(&self.data, rel).ok_or_else(|| format!("{rel}: not a data path"))?;
            if tokio::fs::metadata(&dest)
                .await
                .is_ok_and(|m| m.len() == entry.size)
            {
                continue;
            }
            if entry.length == 0 || entry.pack.is_empty() {
                write_whole(&dest, &[]).await?;
            } else {
                missing.push(rel.clone());
            }
        }
        let runs = runs(&missing, &manifest, JOIN_GAP);
        let total: u64 = runs.iter().map(|r| r.length).sum();
        let done = AtomicU64::new(0);
        let count = |n: u64| progress(done.fetch_add(n, Ordering::Relaxed) + n, total);
        let stall = Duration::from_millis(STALL_MS);
        for run in &runs {
            // every file of the run, unpacked and checked
            let split = |bytes: Vec<u8>| {
                let mut files = Vec::with_capacity(run.files.len());
                for rel in &run.files {
                    let entry = &manifest[rel];
                    let from = (entry.offset - run.start) as usize;
                    let packed = bytes
                        .get(from..from + entry.length as usize)
                        .ok_or_else(|| format!("{rel}: the mirror sent too little"))?;
                    files.push((rel, checked(rel, entry, packed)?));
                }
                Ok(files)
            };
            let range = Some((run.start, run.length));
            let files = get_from(
                &self.http,
                &self.mirrors,
                &run.pack,
                range,
                stall,
                &count,
                &split,
            )
            .await?;
            for (rel, file) in files {
                let dest =
                    local_path(&self.data, rel).ok_or_else(|| format!("{rel}: not a data path"))?;
                write_whole(&dest, &file).await?;
            }
        }
        if !missing.is_empty() {
            say(format!(
                "programming data: base data fetched ({} files, {} MB)",
                missing.len(),
                total >> 20
            ));
        }
        Ok(())
    }

    /// The planning data files of each series a call names, as manifest paths.
    async fn series_files(
        &self,
        path: &str,
        body: Option<&Value>,
        say: &(dyn Fn(String) + Sync),
    ) -> Result<Vec<String>, String> {
        let manifest = self.manifest(say).await?;
        let series = self
            .series
            .get_or_init(|| async {
                manifest
                    .keys()
                    .filter_map(|k| k.strip_prefix("psdzdata/kiswb/"))
                    .filter_map(|rest| rest.split_once('/'))
                    .map(|(name, _)| name.to_string())
                    .collect()
            })
            .await;
        let mut files = Vec::new();
        for name in series_named(path, body, series) {
            let start = format!("psdzdata/kiswb/{name}/");
            files.extend(manifest.keys().filter(|k| k.starts_with(&start)).cloned());
        }
        Ok(files)
    }

    /// Whether a call names a series whose planning data is not all in the
    /// data folder.
    pub async fn series_missing(
        &self,
        path: &str,
        body: Option<&Value>,
        say: &(dyn Fn(String) + Sync),
    ) -> Result<bool, String> {
        let files = self.series_files(path, body, say).await?;
        let manifest = self.manifest(say).await?;
        for rel in &files {
            if !self.here(rel, &manifest[rel]).await {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Makes sure the planning data of each series a call names is in the
    /// data folder; whether any of it was fetched.
    pub async fn ensure_series(
        &self,
        path: &str,
        body: Option<&Value>,
        say: &(dyn Fn(String) + Sync),
    ) -> Result<bool, String> {
        let files = self.series_files(path, body, say).await?;
        self.ensure(&files, say).await
    }

    /// Makes sure the files are in the data folder, fetching the missing
    /// ones; reports each fetch and answers whether there was any. Files the
    /// manifest does not know are left out.
    pub async fn ensure(
        &self,
        files: &[String],
        say: &(dyn Fn(String) + Sync),
    ) -> Result<bool, String> {
        if files.is_empty() {
            return Ok(false);
        }
        let manifest = self.manifest(say).await?;
        let mut missing = Vec::new();
        for rel in files {
            let Some(entry) = manifest.get(rel) else {
                say(format!(
                    "programming data: {rel} is not in the {VERSION} data"
                ));
                continue;
            };
            let dest =
                local_path(&self.data, rel).ok_or_else(|| format!("{rel}: not a data path"))?;
            if !tokio::fs::metadata(&dest)
                .await
                .is_ok_and(|m| m.len() == entry.size)
            {
                missing.push((rel, entry, dest));
            }
        }
        if missing.is_empty() {
            return Ok(false);
        }
        let batch = Batch::new(
            &self.progress,
            missing.iter().map(|(_, e, _)| e.length).sum(),
        );
        for (rel, entry, dest) in missing {
            let started = Instant::now();
            let bytes = if entry.pack.is_empty() || entry.length == 0 {
                if sha256_hex(&[]) != entry.sha256 {
                    return Err(format!("{rel}: an empty file does not match its checksum"));
                }
                Vec::new()
            } else {
                let range = Some((entry.offset, entry.length));
                let unpacked = |packed: Vec<u8>| checked(rel, entry, &packed);
                self.get(&entry.pack, range, Some(&batch), &unpacked)
                    .await?
            };
            // listed before it is written: a file the gateway made is always listed
            note_downloaded(&self.data, rel);
            write_whole(&dest, &bytes).await?;
            say(format!(
                "programming data: fetched {} ({} bytes, {} packed, {} ms)",
                rel.rsplit('/').next().unwrap_or(rel),
                bytes.len(),
                entry.length,
                started.elapsed().as_millis()
            ));
        }
        Ok(true)
    }
}

/// The series mapping the engine reads at start-up.
const SERIES_MAP: &str = "psdzdata/mapping/brref.xml";

/// The vehicle-profile tables (FA2FP) the series mapping names, newest
/// version of each, as manifest paths.
pub fn profile_tables(series_map: &str, known: &HashMap<String, Entry>) -> Vec<String> {
    let mut ids: Vec<String> = series_map
        .split("fa2fpId=\"")
        .skip(1)
        .filter_map(|rest| rest.split('"').next())
        .map(str::to_ascii_lowercase)
        .collect();
    ids.sort();
    ids.dedup();
    ids.iter()
        .filter_map(|id| {
            let prefix = format!("psdzdata/swe/fafp/fafp_{id}.fap.");
            known
                .keys()
                .filter(|k| k.starts_with(&prefix))
                .max()
                .cloned()
        })
        .collect()
}

impl Store {
    /// Makes sure every file of the given software ids is in the data folder.
    /// Ids the data does not hold (a car's old versions) are passed over.
    pub async fn ensure_software(
        &self,
        ids: &[SoftwareId],
        say: &(dyn Fn(String) + Sync),
    ) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let manifest = self.manifest(say).await?;
        self.ensure(&files_of(ids, &manifest), say).await?;
        Ok(())
    }

    /// Removes the planning data the gateway fetched for a series that is not
    /// all there, and the folders that leaves empty. The engine does not
    /// start with a planning folder it finds no series in.
    ///
    /// Deletes only files in the list of downloads: never a series the
    /// manifest does not know, never a file the gateway did not fetch.
    async fn prune_planning(&self, say: &(dyn Fn(String) + Sync)) -> Result<(), String> {
        const PLANNING: &str = "psdzdata/kiswb";
        let Some(root) = local_path(&self.data, PLANNING) else {
            return Ok(());
        };
        let Ok(mut series) = tokio::fs::read_dir(&root).await else {
            return Ok(());
        };
        let manifest = self.manifest(say).await?;
        let fetched = listed(&self.data);
        while let Ok(Some(dir)) = series.next_entry().await {
            let name = dir.file_name().to_string_lossy().into_owned();
            let start = format!("{PLANNING}/{name}/");
            let (mut known, mut whole) = (false, true);
            for (rel, entry) in manifest.iter().filter(|(rel, _)| rel.starts_with(&start)) {
                known = true;
                whole &= self.here(rel, entry).await;
            }
            if !known || whole {
                continue;
            }
            for rel in fetched.iter().filter(|rel| rel.starts_with(&start)) {
                if let Some(at) = local_path(&self.data, rel) {
                    let _ = tokio::fs::remove_file(side_of(&at)).await;
                    let _ = tokio::fs::remove_file(&at).await;
                }
            }
            remove_empty_dirs(&dir.path());
            if dir.path().exists() {
                say(format!(
                    "programming data: the {name} planning data is not all there and was not \
                     fetched by the gateway: left as it is"
                ));
            }
        }
        // goes only when it is empty
        let _ = tokio::fs::remove_dir(&root).await;
        Ok(())
    }

    /// Fetches what the engine reads once at start-up and does not fetch
    /// later: the vehicle-profile table of each series.
    pub async fn ensure_startup(&self, say: &(dyn Fn(String) + Sync)) -> Result<(), String> {
        self.prune_planning(say).await?;
        self.ensure(&[SERIES_MAP.to_string()], say).await?;
        let map = local_path(&self.data, SERIES_MAP).ok_or("series mapping: not a data path")?;
        let text = tokio::fs::read_to_string(&map)
            .await
            .map_err(|e| format!("{}: {e}", map.display()))?;
        let manifest = self.manifest(say).await?;
        self.ensure(&profile_tables(&text, &manifest), say).await?;
        Ok(())
    }
}

/// The list of files downloaded into a data folder, one manifest path a line.
const DOWNLOADED: &str = "downloaded.txt";

/// Adds a file to the data folder's list of downloads.
fn note_downloaded(data: &Path, rel: &str) {
    use std::io::Write;
    let list = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(data.join(DOWNLOADED));
    if let Ok(mut f) = list {
        let _ = writeln!(f, "{rel}");
    }
}

/// The manifest paths in a data folder's list of downloads.
fn listed(data: &Path) -> HashSet<String> {
    std::fs::read_to_string(data.join(DOWNLOADED))
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect()
}

/// The downloaded files still in a data folder: manifest path, file and size.
fn downloaded(data: &Path) -> Vec<(String, PathBuf, u64)> {
    listed(data)
        .into_iter()
        .filter_map(|rel| local_path(data, &rel).map(|at| (rel, at)))
        .filter_map(|(rel, at)| std::fs::metadata(&at).ok().map(|m| (rel, at, m.len())))
        .collect()
}

/// How many downloaded files a data folder holds, and their bytes together.
pub fn downloaded_size(data: &Path) -> (usize, u64) {
    let files = downloaded(data);
    (files.len(), files.iter().map(|(_, _, n)| n).sum())
}

/// Deletes the downloaded files of a data folder, and nothing else in it;
/// answers how many went and their bytes together. A file that could not be
/// deleted stays in the list.
pub fn remove_downloaded(data: &Path) -> (usize, u64) {
    let mut gone = (0, 0);
    let mut left = String::new();
    for (rel, at, size) in downloaded(data) {
        if std::fs::remove_file(&at).is_ok() {
            gone = (gone.0 + 1, gone.1 + size);
        } else {
            left.push_str(&rel);
            left.push('\n');
        }
    }
    let list = data.join(DOWNLOADED);
    if left.is_empty() {
        let _ = std::fs::remove_file(list);
    } else {
        let _ = std::fs::write(list, left);
    }
    gone
}

/// Removes a folder and the folders in it, each only if it holds nothing.
fn remove_empty_dirs(dir: &Path) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                remove_empty_dirs(&entry.path());
            }
        }
    }
    let _ = std::fs::remove_dir(dir);
}

/// The name of the manifest copy kept in a data folder.
fn manifest_name() -> String {
    format!("manifest-{VERSION}.json")
}

/// Whether the data the engine starts from is all in a data folder, by the
/// manifest kept there.
pub fn base_complete(data: &Path) -> bool {
    let files = std::fs::read(data.join(manifest_name()))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|json| parse_manifest(&json).ok())
        .unwrap_or_default();
    let mut base = files
        .iter()
        .filter(|(rel, _)| BASE.iter().any(|b| rel.starts_with(b)))
        .peekable();
    base.peek().is_some()
        && base.all(|(rel, entry)| {
            local_path(data, rel)
                .and_then(|at| std::fs::metadata(at).ok())
                .is_some_and(|m| m.len() == entry.size)
        })
}

/// The side file a file is written to before it is put in place.
fn side_of(dest: &Path) -> PathBuf {
    let mut name = dest.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    dest.with_file_name(name)
}

/// Writes a file whole: to a side file first, then into place.
async fn write_whole(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = dest.parent() {
        tokio::fs::create_dir_all(dir)
            .await
            .map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let side = side_of(dest);
    tokio::fs::write(&side, bytes)
        .await
        .map_err(|e| format!("{}: {e}", side.display()))?;
    // Windows will not rename onto an existing file
    let _ = tokio::fs::remove_file(dest).await;
    tokio::fs::rename(&side, dest)
        .await
        .map_err(|e| format!("{}: {e}", dest.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Neighbours in a pack share a request; a far file or another pack starts a new one.
    #[test]
    fn close_files_are_fetched_together() {
        let at = |pack: &str, offset, length| Entry {
            sha256: String::new(),
            size: length,
            pack: pack.into(),
            offset,
            length,
        };
        let known: HashMap<String, Entry> = [
            ("a", at("p", 0, 10)),
            ("b", at("p", 15, 10)),
            ("far", at("p", 1000, 10)),
            ("other", at("q", 5, 10)),
            ("empty", at("", 0, 0)),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
        let files: Vec<String> = known.keys().cloned().collect();
        let got = runs(&files, &known, 8);
        let shape: Vec<(&str, u64, u64, usize)> = got
            .iter()
            .map(|r| (r.pack.as_str(), r.start, r.length, r.files.len()))
            .collect();
        assert_eq!(
            shape,
            [("p", 0, 25, 2), ("p", 1000, 10, 1), ("q", 5, 10, 1)]
        );
    }

    /// A series is found in the path or in the body, and only if the data has it.
    #[test]
    fn finds_the_series_a_call_names() {
        let series: HashSet<String> = ["F010", "G070"].iter().map(|s| s.to_string()).collect();
        let body = json!({"fa": {"type": "F010", "other": ["E060", 5]}});
        assert_eq!(series_named("/logic/x", Some(&body), &series), ["F010"]);
        assert_eq!(
            series_named("/configuration/requestbaureihenverbund/G070", None, &series),
            ["G070"]
        );
        assert!(series_named("/vcm/requestfa/abc", None, &series).is_empty());
    }

    #[test]
    fn finds_coding_data_in_a_target_state() {
        let reply = json!({"data": {"svt": {"ecus": [{"standardSvk": {"sgbmIds": [
            {"processClass": "CAFD", "id": "0000007E", "mainVersion": 2, "subVersion": 3, "patchVersion": 4},
            {"processClass": "SWFL", "id": "00000416", "mainVersion": 8, "subVersion": 38, "patchVersion": 8},
            {"processClass": "CAFD", "id": "0000007E", "mainVersion": 2, "subVersion": 3, "patchVersion": 4}
        ]}}]}}});
        assert_eq!(
            needed_files(&reply),
            vec!["psdzdata/swe/cafd/cafd_0000007e.caf.002_003_004".to_string()]
        );
    }

    #[test]
    fn data_paths_stay_inside_the_data_folder() {
        let data = Path::new("data");
        assert!(local_path(data, "psdzdata/swe/cafd/x.caf.001_002_003").is_some());
        for bad in [
            "../x",
            "psdzdata/../../x",
            "/abs",
            "psdzdata\\x",
            "c:/x",
            "psdzdata//x",
        ] {
            assert!(local_path(data, bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn reads_the_manifest_table() {
        let m = parse_manifest(&json!({"files": {
            "psdzdata/a": ["ab", 3, "psdz/packs/x.pack", 10, 7],
            "psdzdata/empty": ["e3b0", 0]
        }}))
        .unwrap();
        assert_eq!(m["psdzdata/a"].offset, 10);
        assert_eq!(m["psdzdata/empty"].pack, "");
    }

    #[test]
    fn finds_software_ids_in_objects_and_plan_text() {
        let plan = json!({"tal": {
            "talLines": [{"sgbmid": {"processClass": "SWFL", "id": "000003A5", "mainVersion": 4, "subVersion": 4, "patchVersion": 2}}],
            "asXml": "<tal><processClass>BTLD</processClass><id>000005F5</id><mainVersion>4</mainVersion><subVersion>0</subVersion><patchVersion>12</patchVersion><processClass>../x</processClass><id>00000001</id><mainVersion>1</mainVersion><subVersion>1</subVersion><patchVersion>1</patchVersion></tal>"
        }});
        let ids = software_ids(&plan);
        assert_eq!(
            ids,
            vec![
                SoftwareId {
                    class: "BTLD".into(),
                    id: "000005f5".into(),
                    version: (4, 0, 12)
                },
                SoftwareId {
                    class: "SWFL".into(),
                    id: "000003a5".into(),
                    version: (4, 4, 2)
                },
            ]
        );
        let entry = || Entry {
            sha256: String::new(),
            size: 1,
            pack: String::new(),
            offset: 0,
            length: 0,
        };
        let known: HashMap<String, Entry> = [
            "psdzdata/swe/swfl/swfl_000003a5.bin.004_004_002",
            "psdzdata/swe/swfl/swfl_000003a5.xml.004_004_002",
            "psdzdata/swe/swfl/swfl_000003a5.bin.004_004_001",
            "psdzdata/swe/btld/btld_000005f5.bin.004_000_012",
            "psdzdata/swe/swfl/swfl_000003a6.bin.004_004_002",
        ]
        .into_iter()
        .map(|k| (k.to_string(), entry()))
        .collect();
        assert_eq!(
            files_of(&ids, &known),
            vec![
                "psdzdata/swe/btld/btld_000005f5.bin.004_000_012".to_string(),
                "psdzdata/swe/swfl/swfl_000003a5.bin.004_004_002".to_string(),
                "psdzdata/swe/swfl/swfl_000003a5.xml.004_004_002".to_string(),
            ]
        );
    }

    #[test]
    fn removes_only_what_was_downloaded() {
        let data = std::env::temp_dir().join(format!("bmweb-gw-test-{}", std::process::id()));
        let swe = data.join("psdzdata/swe/swfl");
        std::fs::create_dir_all(&swe).unwrap();
        std::fs::write(swe.join("fetched.bin"), b"12345").unwrap();
        std::fs::write(swe.join("bundled.bin"), b"123").unwrap();
        note_downloaded(&data, "psdzdata/swe/swfl/fetched.bin");
        note_downloaded(&data, "../outside.bin");
        assert_eq!(downloaded_size(&data), (1, 5));
        assert_eq!(remove_downloaded(&data), (1, 5));
        assert!(!swe.join("fetched.bin").exists());
        assert!(swe.join("bundled.bin").exists());
        assert_eq!(downloaded_size(&data), (0, 0));
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn finds_the_profile_table_of_each_series() {
        let entry = |size| Entry {
            sha256: String::new(),
            size,
            pack: String::new(),
            offset: 0,
            length: 0,
        };
        let known: HashMap<String, Entry> = [
            ("psdzdata/swe/fafp/fafp_00000270.fap.001_001_160", entry(1)),
            ("psdzdata/swe/fafp/fafp_00000270.fap.001_001_165", entry(2)),
            ("psdzdata/swe/fafp/fafp_0000e00a.fap.001_000_010", entry(3)),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
        let map = r#"<mainSeries fa2fpId="00000270" name="F010"><series fa2fpId="00000270">F010</series></mainSeries>
            <mainSeries fa2fpId="0000E00A" name="E060"/><mainSeries fa2fpId="0000ffff" name="X"/>"#;
        assert_eq!(
            profile_tables(map, &known),
            vec![
                "psdzdata/swe/fafp/fafp_00000270.fap.001_001_165".to_string(),
                "psdzdata/swe/fafp/fafp_0000e00a.fap.001_000_010".to_string(),
            ]
        );
    }

    #[test]
    fn unpacks_zstd_and_checks_its_hash() {
        // "hello" packed by zstd
        let packed = [
            0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x05, 0x29, 0x00, 0x00, b'h', b'e', b'l', b'l', b'o',
        ];
        let bytes = unpack(&packed).unwrap();
        assert_eq!(bytes, b"hello");
        assert_eq!(
            sha256_hex(&bytes),
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
    }

    /// SHA-256 of no bytes.
    const EMPTY: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    /// "hello" packed by zstd, and the SHA-256 of "hello".
    const HELLO_PACKED: [u8; 14] = [
        0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x05, 0x29, 0x00, 0x00, b'h', b'e', b'l', b'l', b'o',
    ];
    const HELLO: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    /// A new, empty folder for one test.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bmweb-gw-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Puts a manifest with these files in a data folder, as the kept copy.
    fn keep_manifest(data: &Path, files: Value) {
        std::fs::create_dir_all(data).unwrap();
        let text = json!({ "files": files }).to_string();
        std::fs::write(data.join(manifest_name()), text).unwrap();
    }

    fn put(data: &Path, rel: &str, bytes: &[u8]) {
        let at = local_path(data, rel).unwrap();
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(at, bytes).unwrap();
    }

    fn quiet(_: String) {}

    /// A download may take as long as it likes while bytes keep coming; one
    /// that stands still is given up and the next mirror asked.
    #[tokio::test]
    async fn a_download_is_limited_by_standing_still_not_by_its_length() {
        use crate::testhttp::{serve, Answer};
        let body = vec![7u8; 1000];
        let stalled = serve(|_| Answer {
            stall_after: Some(500),
            ..Answer::new(200, vec![7u8; 1000])
        })
        .await;
        // ten pieces 80 ms apart: longer in all than the stall time, never still for it
        let slow = serve(|_| Answer {
            pace: Some((100, Duration::from_millis(80))),
            ..Answer::new(200, vec![7u8; 1000])
        })
        .await;
        let http = web_client();
        let stall = Duration::from_millis(400);
        let whole = |b: Vec<u8>| Ok(b);
        let count = |_: u64| {};
        let started = Instant::now();
        let got = get_from(
            &http,
            std::slice::from_ref(&slow),
            "x",
            None,
            stall,
            &count,
            &whole,
        )
        .await;
        assert_eq!(got.unwrap(), body);
        assert!(
            started.elapsed() > stall,
            "the slow download outlasted the stall time"
        );

        let alone = get_from(
            &http,
            std::slice::from_ref(&stalled),
            "x",
            None,
            stall,
            &count,
            &whole,
        )
        .await;
        assert!(alone.unwrap_err().contains("nothing received"));
        let both = get_from(&http, &[stalled, slow], "x", None, stall, &count, &whole).await;
        assert_eq!(both.unwrap(), body);
    }

    /// A mirror's answer is taken only if it is the range asked for and
    /// passes the check; otherwise the next mirror is asked.
    #[tokio::test]
    async fn a_mirror_answer_is_checked_before_it_is_taken() {
        use crate::testhttp::{serve, Answer};
        let pack: Vec<u8> = (0..=255).collect();
        let good = pack[100..110].to_vec();
        // ignores the range and sends the whole pack
        let whole_file = serve({
            let pack = pack.clone();
            move |_| Answer::new(200, pack.clone())
        })
        .await;
        let too_short = serve(|_| Answer::new(206, vec![1u8; 4])).await;
        let other_bytes = serve(|_| Answer::new(206, vec![1u8; 10])).await;
        let missing = serve(|_| Answer::new(404, "no")).await;
        let right = serve({
            let good = good.clone();
            move |r| {
                assert_eq!(r.range.as_deref(), Some("bytes=100-109"));
                Answer::new(206, good.clone())
            }
        })
        .await;
        let http = web_client();
        let stall = Duration::from_secs(5);
        let count = |_: u64| {};
        let expect = good.clone();
        let check = move |b: Vec<u8>| {
            if b == expect {
                Ok(b)
            } else {
                Err("does not match its checksum".to_string())
            }
        };
        let bad = [whole_file, too_short, other_bytes, missing];
        let range = Some((100, 10));
        let none = get_from(&http, &bad, "p", range, stall, &count, &check).await;
        assert!(none.is_err(), "{none:?}");
        let mut all = bad.to_vec();
        all.push(right);
        let got = get_from(&http, &all, "p", range, stall, &count, &check).await;
        assert_eq!(got.unwrap(), good);
    }

    /// A fetched manifest that is not the one built in is refused and not kept.
    #[tokio::test]
    async fn a_manifest_from_a_mirror_must_match_its_checksum() {
        use crate::testhttp::{serve, Answer};
        let data = scratch("manifest");
        let forged = serve(|_| Answer::new(200, r#"{"files":{}}"#)).await;
        let store = Store::with_mirrors(data.clone(), vec![forged]);
        let err = store.manifest(&quiet).await.unwrap_err();
        assert!(err.contains("does not match its checksum"), "{err}");
        assert!(!data.join(manifest_name()).exists());
        assert!(manifest_checked(b"{}".to_vec()).is_err());
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// A file is fetched from the mirror that sends it right, written and listed.
    #[tokio::test]
    async fn a_file_is_fetched_from_the_mirror_that_sends_it_right() {
        use crate::testhttp::{serve, Answer};
        let data = scratch("fetch");
        let rel = "psdzdata/swe/swfl/hello.bin";
        keep_manifest(&data, json!({ rel: [HELLO, 5, "packs/p", 3, 14] }));
        // the right length, but not the file
        let wrong = serve(|_| Answer::new(206, vec![0u8; 14])).await;
        let right = serve(|r| {
            assert_eq!(r.path, "/packs/p");
            Answer::new(206, HELLO_PACKED)
        })
        .await;
        let store = Store::with_mirrors(data.clone(), vec![wrong.clone(), right]);
        assert!(store.ensure(&[rel.to_string()], &quiet).await.unwrap());
        assert_eq!(
            std::fs::read(local_path(&data, rel).unwrap()).unwrap(),
            b"hello"
        );
        assert_eq!(downloaded_size(&data), (1, 5));

        // only the wrong mirror: nothing is written
        let other = scratch("fetch-wrong");
        keep_manifest(&other, json!({ rel: [HELLO, 5, "packs/p", 3, 14] }));
        let store = Store::with_mirrors(other.clone(), vec![wrong]);
        assert!(store.ensure(&[rel.to_string()], &quiet).await.is_err());
        assert!(!local_path(&other, rel).unwrap().exists());
        for dir in [data, other] {
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    /// Tidying the planning data deletes only what the gateway fetched.
    #[tokio::test]
    async fn planning_data_the_gateway_did_not_fetch_is_left_alone() {
        let data = scratch("prune");
        let k = "psdzdata/kiswb";
        keep_manifest(
            &data,
            json!({
                format!("{k}/OURS/a.bin"): [EMPTY, 3],
                format!("{k}/OURS/sub/b.bin"): [EMPTY, 3],
                format!("{k}/THEIRS/a.bin"): [EMPTY, 3],
                format!("{k}/THEIRS/b.bin"): [EMPTY, 3],
                format!("{k}/WHOLE/a.bin"): [EMPTY, 3],
            }),
        );
        // fetched by the gateway and not all there
        put(&data, &format!("{k}/OURS/a.bin"), b"123");
        note_downloaded(&data, &format!("{k}/OURS/a.bin"));
        note_downloaded(&data, &format!("{k}/OURS/sub/b.bin"));
        put(&data, &format!("{k}/OURS/sub/b.bin.part"), b"1");
        // put there by the user and not all there
        put(&data, &format!("{k}/THEIRS/a.bin"), b"123");
        // a series the manifest does not know
        put(&data, &format!("{k}/MINE/plan.bin"), b"mine");
        put(&data, &format!("{k}/WHOLE/a.bin"), b"123");
        note_downloaded(&data, &format!("{k}/WHOLE/a.bin"));

        let said = std::sync::Mutex::new(Vec::new());
        let say = |line: String| said.lock().unwrap().push(line);
        Store::with_mirrors(data.clone(), Vec::new())
            .prune_planning(&say)
            .await
            .unwrap();
        let at = |rel: &str| local_path(&data, &format!("{k}/{rel}")).unwrap();
        assert!(!at("OURS").exists(), "what the gateway fetched goes");
        assert_eq!(std::fs::read(at("MINE/plan.bin")).unwrap(), b"mine");
        assert_eq!(std::fs::read(at("THEIRS/a.bin")).unwrap(), b"123");
        assert!(at("WHOLE/a.bin").exists());
        let said = said.lock().unwrap().join("\n");
        assert!(said.contains("THEIRS") && !said.contains("MINE"), "{said}");
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// A file that cannot be deleted stays in the list of downloads.
    #[test]
    fn a_download_that_stays_is_still_listed() {
        let data = scratch("stays");
        // a folder where a file is listed: it cannot be deleted as a file
        std::fs::create_dir_all(data.join("psdzdata/held")).unwrap();
        put(&data, "psdzdata/gone.bin", b"12");
        note_downloaded(&data, "psdzdata/held");
        note_downloaded(&data, "psdzdata/gone.bin");
        assert_eq!(remove_downloaded(&data).0, 1);
        assert_eq!(
            listed(&data).into_iter().collect::<Vec<_>>(),
            ["psdzdata/held"]
        );
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// The base data counts as there only when every file of it is, at its size.
    #[test]
    fn base_data_is_complete_only_with_every_file() {
        let data = scratch("base");
        assert!(!base_complete(&data), "no manifest kept");
        keep_manifest(
            &data,
            json!({
                "psdzdata/mainseries/a.xml": [EMPTY, 3],
                "psdzdata/mapping/b.xml": [EMPTY, 2],
                "psdzdata/swe/cafd/later.caf": [EMPTY, 9],
            }),
        );
        put(&data, "psdzdata/mainseries/a.xml", b"123");
        assert!(!base_complete(&data), "one base file is missing");
        put(&data, "psdzdata/mapping/b.xml", b"1");
        assert!(!base_complete(&data), "one base file is cut short");
        put(&data, "psdzdata/mapping/b.xml", b"12");
        assert!(base_complete(&data));
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn download_progress_adds_up_and_clears() {
        let (progress, seen) = watch::channel(Download::default());
        {
            let a = Batch::new(&progress, 1000);
            let b = Batch::new(&progress, 3 << 20);
            assert_eq!(seen.borrow().total, 1000 + (3 << 20));
            a.add(1000);
            b.add(1 << 20);
            assert_eq!(seen.borrow().done, 1000 + (1 << 20));
            drop(a);
            assert_eq!(
                *seen.borrow(),
                Download {
                    done: 1 << 20,
                    total: 3 << 20
                }
            );
            // b stops partway: its share leaves the progress
        }
        assert_eq!(*seen.borrow(), Download::default());
    }
}
