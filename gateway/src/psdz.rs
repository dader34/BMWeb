//! The programming engine: BMW's PSdZ web service (Java), started by the
//! gateway on a free loopback port when BMWeb first needs it and reached
//! only through the gateway's WebSocket.
//!
//! - Only the read and plan calls in [`READS`] pass; calls that execute or
//!   write ([`WRITES`]) are refused unless writes are deliberately enabled.
//! - The engine may only open connections to a car's address.

use std::ffi::OsString;
use std::fmt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::process::{Child, Command};
use tokio::sync::watch;

use crate::{address_allowed, note, Shared};

/// The longest the engine may take to come up, ms.
const START_MS: u64 = 240_000;
/// How often readiness is polled while it starts, ms.
const POLL_MS: u64 = 500;
/// The longest one call may take (plans and reads of a whole car are slow), ms.
const CALL_MS: u64 = 900_000;
/// How often a running engine is checked for having stopped, ms.
const WATCH_MS: u64 = 2000;
/// The most engine log lines put in the activity at once.
const LOG_BURST: usize = 20;
/// The longest line put in the activity, in characters.
const LINE_CHARS: usize = 240;
/// Answers 200 once the service is up.
const READY_PATH: &str = "/v3/api-docs";
/// Java heap for the engine.
const HEAP: &str = "-Xmx2g";
/// Dealer number the service wants; any non-zero value.
const DEALER: &str = "1234";
/// Password argument for a keystore the gateway does not use.
const KEYSTORE_PW: &str = "unused";

/// Read and plan calls: these never change the car or BMW's data.
pub const READS: &[(&str, &str)] = &[
    ("GET", "/baureihe/{baureihe}"),
    ("GET", "/configuration/getpsdzversion"),
    ("GET", "/configuration/getrootdirectory"),
    ("GET", "/configuration/installedistufen"),
    ("GET", "/configuration/isready"),
    ("GET", "/configuration/mcdprojects/{modelSeriesGroup}"),
    ("GET", "/configuration/requestbaureihenverbund/{baureihe}"),
    ("GET", "/configuration/rootdirectorysetupresultmodel"),
    ("GET", "/connection/check/{connectionId}"),
    ("GET", "/connection/checkVerbose/{connectionId}"),
    ("POST", "/connection/close/{connectionId}"),
    ("POST", "/connection/connectoverethernet"),
    ("POST", "/connection/connectovericom"),
    ("GET", "/connectionfactory/gettargetselectors"),
    ("GET", "/connectionfactory/requestavailablevehicles"),
    ("POST", "/ecu/requestcontextinfofromvehicle/{connectionId}"),
    ("GET", "/ecu/requestgwsz/{connectionId}"),
    ("GET", "/ecu/requestsvt/{connectionId}"),
    ("POST", "/ecu/requestsvtrsvtreference/{connectionId}"),
    ("POST", "/ecu/requestsvtwithinstalledecus/{connectionId}"),
    ("POST", "/ecu/requestsvtwithsmacandmirror/{connectionId}"),
    ("POST", "/ecu/requestsvtwithsmacs/{connectionId}"),
    ("POST", "/ecu/statustracker/initialize/{connectionId}"),
    ("POST", "/ecu/statustracker/stop/{connectionId}"),
    ("GET", "/ecu/statustracker/{connectionId}"),
    ("GET", "/eventmanagement/getevents/{eventId}"),
    ("POST", "/eventmanagement/seteventid/{eventId}"),
    ("POST", "/eventmanagement/startlistening/{eventId}"),
    ("POST", "/eventmanagement/stoplistening/{eventId}"),
    ("POST", "/fa/build"),
    ("POST", "/fa/buildfromxml"),
    ("POST", "/fp/parseXML"),
    ("GET", "/httpconfiguration/gethttpserveraddress"),
    ("GET", "/httpconfiguration/gethttpserverport"),
    ("GET", "/httpconfiguration/getnetworkendpointset"),
    ("GET", "/httpserver/getstatus"),
    ("POST", "/idr/generatebackuptal/{connectionId}"),
    ("POST", "/idr/generaterestoreprognosistal/{connectionId}"),
    ("POST", "/idr/generaterestoretal/{connectionId}"),
    ("GET", "/kds/getkdsclientsforrefurbish/{connectionId}"),
    ("GET", "/kds/readpublickey/{connectionId}"),
    ("POST", "/logging/closelog/{sessionLogId}"),
    ("GET", "/logging/getcurrentlogidordefault"),
    ("POST", "/logging/setlogid/{sessionLogId}"),
    ("POST", "/logging/setthreshold"),
    ("POST", "/logic/fillbntnnamesformainseries"),
    ("POST", "/logic/fillfsc"),
    ("POST", "/logic/filtertal"),
    ("POST", "/logic/generateTalWithSettings/{connectionId}"),
    ("POST", "/logic/generatefcfntal"),
    ("POST", "/logic/generatefp"),
    ("POST", "/logic/generatefpinterpretation"),
    ("POST", "/logic/generatesfasollstand"),
    (
        "POST",
        "/logic/generatesollverbauunggesamtflash/{connectionId}",
    ),
    ("POST", "/logic/generatesollverbauunggesamtflashwithmatcher"),
    (
        "POST",
        "/logic/generatesollverbauungvorschau/{connectionId}",
    ),
    (
        "POST",
        "/logic/generateswelistforprogrammingprotection/{connectionId}",
    ),
    ("POST", "/logic/generatetal/{connectionId}"),
    ("POST", "/logic/generatetalforsfa"),
    ("POST", "/logic/generatetalforsfaonly"),
    ("POST", "/logic/getpossibleintegrationlevel"),
    ("POST", "/logic/requesthddupdatetal/{connectionId}"),
    ("POST", "/logic/requestrelevantobddata/{connectionId}"),
    ("POST", "/logic/requestswelist"),
    ("POST", "/macros/checkswes"),
    ("POST", "/macros/getinstalledeculist"),
    ("POST", "/macros/getinstalledeculist/{connectionId}"),
    (
        "POST",
        "/programming/checkprogrammingcounter/{connectionId}",
    ),
    (
        "POST",
        "/programming/getexecutiontimeestimate/{connectionId}",
    ),
    ("POST", "/programming/getfsc/{connectionId}"),
    ("POST", "/programming/preparemeasureboosttal"),
    ("POST", "/programming/requestbackupdata"),
    ("GET", "/programming/requestexecutionstatus"),
    ("GET", "/programming/requesthddupdatestatus"),
    ("POST", "/programming/requestswtstatus/{connectionId}"),
    ("POST", "/programming/requestswtstatusforecu/{connectionId}"),
    ("POST", "/securecoding/checkncdavailabilityforgivental"),
    ("POST", "/securitymanagement/calculatebindingdistribution"),
    (
        "POST",
        "/securitymanagement/fetchecusecchecking/{connectionId}",
    ),
    (
        "POST",
        "/securitymanagement/generateeculistwithipsecbitmasksdiffering",
    ),
    (
        "POST",
        "/securitymanagement/generateipsectargetbitmask/{connectionId}",
    ),
    ("POST", "/securitymanagement/getipsecenabledecus"),
    ("POST", "/securitymanagement/readecuuid/{connectionId}"),
    (
        "POST",
        "/securitymanagement/readipsecbitmasks/{connectionId}",
    ),
    (
        "POST",
        "/securitymanagement/readsecuritymemoryobjects/{connectionId}",
    ),
    (
        "POST",
        "/securitymanagement/requestecusecchecking/{connectionId}",
    ),
    ("POST", "/semsfa/discoverallfeaturestatus/{connectionId}"),
    ("POST", "/semsfa/readlcs/{connectionId}"),
    ("POST", "/semsfa/readsecureecumode/{connectionId}"),
    ("POST", "/semsfa/readstatus/{connectionId}"),
    ("POST", "/swtaction/buildfromxml"),
    ("POST", "/tal/buildfromxml"),
    ("GET", "/tal/createempty"),
    ("POST", "/tal/gettallinenocreate"),
    ("POST", "/tal/setpreferredflashprotocol"),
    ("POST", "/tal/updateecus"),
    ("GET", "/talfilter/createempty"),
    ("POST", "/talfilter/definefilterforswes"),
    ("POST", "/talfilter/defineforallecus"),
    ("POST", "/talfilter/defineforselectedecus"),
    ("POST", "/talfilter/definesfaforallecus"),
    ("POST", "/talfilter/definesfaforselectedecus"),
    ("POST", "/vcm/generatesvtist/{connectionId}"),
    ("GET", "/vcm/getexchangededulist/{connectionId}"),
    ("GET", "/vcm/requestVpcFromVcm/{connectionId}"),
    ("GET", "/vcm/requestfa/{connectionId}"),
    ("GET", "/vcm/requestfabackup/{connectionId}"),
    ("GET", "/vcm/requestfp/{connectionId}"),
    ("GET", "/vcm/requestistufen/{connectionId}"),
    ("GET", "/vcm/requestistufenfrombackup/{connectionId}"),
    ("GET", "/vcm/requestsvtactual/{connectionId}"),
    ("GET", "/vcm/requestvinfrombackup/{connectionId}"),
    ("GET", "/vcm/requestvinfrommaster/{connectionId}"),
];

/// Calls that execute, write, reset, unlock, handle tokens or files, or
/// change the engine's setup. Refused unless writes are enabled.
pub const WRITES: &[(&str, &str)] = &[
    ("POST", "/configuration/importpdx"),
    ("POST", "/configuration/setpsdzproperties"),
    ("POST", "/configuration/setrootdirectory"),
    ("POST", "/configuration/unsetrootdirectory"),
    ("POST", "/connection/connectoveromitec"),
    ("POST", "/connection/connectoverptt"),
    ("POST", "/connection/connectovervector"),
    ("POST", "/ecu/updatepiaportierungsmaster/{connectionId}"),
    ("POST", "/httpconfiguration/sethttpserveraddress"),
    ("POST", "/httpconfiguration/sethttpserverport"),
    ("POST", "/httpserver/start"),
    ("POST", "/httpserver/stop"),
    ("POST", "/kds/performquickkdscheck/{connectionId}"),
    ("POST", "/kds/performquickkdschecksp25/{connectionId}"),
    ("POST", "/kds/performrefurbishprocess/{connectionId}"),
    ("POST", "/kds/switchoncomponenttheftprotection/{connectionId}"),
    ("POST", "/logic/decryptverifycaf"),
    ("POST", "/logic/deleteswttransactions"),
    ("POST", "/macros/executetal/{connectionId}"),
    ("POST", "/programming/cancel"),
    ("POST", "/programming/disablefsc/{connectionId}"),
    ("POST", "/programming/executeasamjob/{connectionId}"),
    ("POST", "/programming/executeasync/{connectionId}"),
    ("POST", "/programming/executehddupdate/{connectionId}"),
    ("POST", "/programming/release"),
    ("POST", "/programming/storefsc/{connectionId}"),
    ("POST", "/programming/tslupdate/{connectionId}"),
    (
        "POST",
        "/programmingtoken/fetchprogrammingprotectiontokenoffline",
    ),
    ("POST", "/programmingtoken/fetchsignedprogrammingtokensoffline"),
    (
        "POST",
        "/programmingtoken/requestprogrammingprotectiontokenoffline",
    ),
    (
        "POST",
        "/programmingtoken/requestprogrammingprotectiontokenofflinewithnumber/",
    ),
    (
        "POST",
        "/programmingtoken/requestprogrammingtokenoffline/{connectionId}",
    ),
    (
        "POST",
        "/programmingtoken/requestprogrammingtokensofflinewithgenericresult/{connectionId}",
    ),
    (
        "POST",
        "/programmingtoken/requestprogrammingtokensofflinewithtokenversionwithgenericresult/{connectionId}",
    ),
    ("POST", "/securecoding/readncdfromfile"),
    (
        "POST",
        "/securecoding/requestcalculationncdandsignatureoffline",
    ),
    ("POST", "/securecoding/requestsignatureonline"),
    (
        "POST",
        "/securediagnostics/checkAndPerformAuthService29IfNeeded/{connectionId}",
    ),
    (
        "POST",
        "/securediagnostics/registerauthservice29callback/{connectionId}",
    ),
    ("POST", "/securediagnostics/unlockgateway/{connectionId}"),
    (
        "POST",
        "/securitymanagement/fetchcertificatesbindingsandkeypacks",
    ),
    (
        "GET",
        "/securitymanagement/fetchcertificatesbindingsandkeypacksoffline",
    ),
    (
        "POST",
        "/securitymanagement/requestcertificatesbindingsandkeypacks",
    ),
    (
        "POST",
        "/securitymanagement/requestcertificatesbindingsandkeypacksoffline",
    ),
    ("POST", "/securitymanagement/writeipsecbitmasks/{connectionId}"),
    (
        "POST",
        "/securitymanagement/writesecuritymemoryobjects/{connectionId}",
    ),
    ("POST", "/semsfa/deletesecuretoken/{connectionId}"),
    ("POST", "/semsfa/fetchcalculationofsecuretokensoffline"),
    ("POST", "/semsfa/fetchresultofsecuretokencalculation"),
    (
        "POST",
        "/semsfa/performecuswitchresetwithflashmode/{connectionId}",
    ),
    ("POST", "/semsfa/requestdirectsecuretokenspackageoffline"),
    (
        "POST",
        "/semsfa/requestdirectsecuretokenspackagewithoutcrlfiles",
    ),
    (
        "POST",
        "/semsfa/requestdirectsecuretokenspackagewithoutcrlfileswithreturntoken",
    ),
    ("POST", "/semsfa/requestnewestsecuretokenpackageforvehicle"),
    (
        "POST",
        "/semsfa/requestnewestsecuretokenpackageforvehicleoffline",
    ),
    ("POST", "/semsfa/requesttokendirectforvehicleoffline"),
    ("POST", "/semsfa/resetecus/{connectionId}"),
    ("POST", "/semsfa/setlcs/{connectionId}"),
    ("POST", "/semsfa/switchtosecureecumodefield/{connectionId}"),
    ("POST", "/semsfa/writesecuretoken/{connectionId}"),
    ("POST", "/semsfa/writesecuretokentoecus/{connectionId}"),
    (
        "POST",
        "/semsfa/writesecuretokentoobdfirewall/{connectionId}",
    ),
    ("POST", "/vcm/writefa/{connectionId}"),
    ("POST", "/vcm/writefatobackup/{connectionId}"),
    ("POST", "/vcm/writefp/{connectionId}"),
    ("POST", "/vcm/writeistufen/{connectionId}"),
    ("POST", "/vcm/writeistufentobackup/{connectionId}"),
    ("POST", "/vcm/writesvt/{connectionId}"),
];

/// What a call may do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    Read,
    Write,
    /// not a call of the service, or a malformed path
    Unknown,
}

/// Whether a path segment fits a template segment; `{name}` takes any value.
fn segment_fits(template: &str, seg: &str) -> bool {
    if template.starts_with('{') && template.ends_with('}') {
        !seg.is_empty() && seg != "." && seg != ".."
    } else {
        template == seg
    }
}

fn fits(template: &str, path: &str) -> bool {
    let (t, p): (Vec<&str>, Vec<&str>) = (template.split('/').collect(), path.split('/').collect());
    t.len() == p.len() && t.iter().zip(&p).all(|(t, p)| segment_fits(t, p))
}

/// Whether a call reads, writes, or is not one the gateway knows. The path
/// may carry a query; only plain URL characters are accepted.
pub fn classify(method: &str, path: &str) -> Access {
    let plain = |c: char| c.is_ascii_alphanumeric() || "-._~%/?=&,:".contains(c);
    if !path.starts_with('/') || !path.chars().all(plain) || path.contains("..") {
        return Access::Unknown;
    }
    let route = path.split('?').next().unwrap_or("");
    let known = |list: &[(&str, &str)]| {
        list.iter()
            .any(|(m, t)| m.eq_ignore_ascii_case(method) && fits(t, route))
    };
    if known(READS) {
        Access::Read
    } else if known(WRITES) {
        Access::Write
    } else {
        Access::Unknown
    }
}

/// Checks the car address in a connect call: the engine may only reach a
/// private, link-local or loopback address.
pub fn connect_allowed(path: &str, body: Option<&Value>) -> Result<(), String> {
    if !path.starts_with("/connection/connectover") {
        return Ok(());
    }
    let url = body
        .and_then(|b| b.get("url"))
        .and_then(Value::as_str)
        .ok_or("a connect call needs the car's url")?;
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let host = rest
        .split(['/', ':'])
        .next()
        .unwrap_or("")
        .trim_matches(['[', ']']);
    match host.parse() {
        Ok(ip) if address_allowed(ip) => Ok(()),
        _ => Err(format!("{url} is not a car's address")),
    }
}

/// A warning or error line of the service's log, shortened for the activity.
pub fn engine_line(line: &str) -> Option<String> {
    let (kind, rest) = [("WARN", "warning"), ("ERROR", "error"), ("FATAL", "error")]
        .iter()
        .find_map(|(level, kind)| {
            let mark = format!("] [{level}] [");
            line.find(&mark).map(|at| (*kind, &line[at + mark.len()..]))
        })?;
    let rest = rest.split_once("] ").map_or(rest, |(_, r)| r);
    let (class, message) = rest.split_once(": ")?;
    let class = class.rsplit('.').next().unwrap_or(class);
    Some(
        format!("engine {kind}: {class}: {message}")
            .chars()
            .take(LINE_CHARS)
            .collect(),
    )
}

/// What the engine needs to start.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Setup {
    /// the java program
    pub java: PathBuf,
    /// the service's jar; its `prodias` folder sits beside it
    pub jar: PathBuf,
    /// the folder that holds `psdzdata`
    pub data: PathBuf,
    /// an EDIABAS folder for the service (may be empty)
    pub ediabas: PathBuf,
    /// where the engine's logs go
    pub logs: PathBuf,
}

/// The java arguments that start the service on a loopback port.
pub fn java_args(setup: &Setup, port: u16) -> Vec<OsString> {
    let log = |name: &str| setup.logs.join(name).into_os_string();
    vec![
        HEAP.into(),
        "-Djava.awt.headless=true".into(),
        "-jar".into(),
        setup.jar.clone().into_os_string(),
        setup.data.clone().into_os_string(),
        setup.ediabas.clone().into_os_string(),
        DEALER.into(),
        log("webapi.log"),
        log("psdz.log"),
        log("tomcat.log"),
        KEYSTORE_PW.into(),
        log("springboot.log"),
        "--server.ssl.enabled=false".into(),
        "--server.address=127.0.0.1".into(),
        format!("--server.port={port}").into(),
    ]
}

fn java_exe() -> &'static str {
    if cfg!(windows) {
        "java.exe"
    } else {
        "java"
    }
}

/// The java program in a JDK or runtime folder, or the file itself.
fn java_in(p: &Path) -> Option<PathBuf> {
    if p.is_file() {
        return Some(p.to_path_buf());
    }
    [
        p.join("bin").join(java_exe()),
        p.join("Contents/Home/bin").join(java_exe()),
    ]
    .into_iter()
    .find(|j| j.is_file())
}

/// The service's jar: the file itself, or the one in a folder.
fn jar_in(p: &Path) -> Option<PathBuf> {
    if p.is_file() {
        return Some(p.to_path_buf());
    }
    let mut jars: Vec<PathBuf> = std::fs::read_dir(p)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|f| {
            f.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("Psdz-Webservice") && n.ends_with(".jar"))
        })
        .collect();
    jars.sort();
    jars.pop()
}

/// Folders that may hold the bundled engine: `psdz` beside the program, or
/// in the macOS app's Resources, or `BMWEB_PSDZ_BUNDLE`.
fn bundles() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(b) = std::env::var_os("BMWEB_PSDZ_BUNDLE") {
        dirs.push(PathBuf::from(b));
    }
    if let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(Path::to_path_buf))
    {
        dirs.push(exe_dir.join("psdz"));
        dirs.push(exe_dir.join("../Resources/psdz"));
    }
    // where the first-time setup puts it
    dirs.push(installed());
    dirs
}

/// Where the gateway keeps its own files: logs and the engine's work folders.
pub fn home() -> PathBuf {
    if let Some(h) = std::env::var_os("BMWEB_GATEWAY_HOME") {
        return PathBuf::from(h);
    }
    let user = std::env::var_os("HOME").map(PathBuf::from);
    if cfg!(target_os = "macos") {
        if let Some(u) = user {
            return u.join("Library/Application Support/BMWeb gateway");
        }
    } else if cfg!(windows) {
        if let Some(l) = std::env::var_os("LOCALAPPDATA") {
            return PathBuf::from(l).join("BMWeb gateway");
        }
    } else if let Some(s) = std::env::var_os("XDG_STATE_HOME") {
        return PathBuf::from(s).join("bmweb-gateway");
    } else if let Some(u) = user {
        return u.join(".local/state/bmweb-gateway");
    }
    std::env::temp_dir().join("bmweb-gateway")
}

/// The PSdZ data folder (the one holding `psdzdata`).
fn find_data(bundles: &[PathBuf]) -> Option<PathBuf> {
    if let Some(d) = std::env::var_os("BMWEB_PSDZ_DATA") {
        return Some(PathBuf::from(d));
    }
    bundles
        .iter()
        .map(|b| b.join("data"))
        .find(|d| d.join("psdzdata").is_dir())
}

/// Finds java, the jar and the data from the environment and the bundle.
pub fn locate() -> Result<Setup, String> {
    let bundles = bundles();
    let jar = match std::env::var_os("BMWEB_PSDZ_JAR") {
        Some(j) => jar_in(Path::new(&j)).ok_or(format!("no PSdZ jar at {j:?}"))?,
        None => bundles
            .iter()
            .find_map(|b| jar_in(&b.join("webservice")))
            .ok_or("the PSdZ engine is not installed")?,
    };
    let java = match std::env::var_os("BMWEB_PSDZ_JAVA") {
        Some(j) => java_in(Path::new(&j)).ok_or(format!("no java at {j:?}"))?,
        None => bundles
            .iter()
            .find_map(|b| java_in(&b.join("runtime")))
            .or_else(|| std::env::var_os("JAVA_HOME").and_then(|h| java_in(Path::new(&h))))
            .ok_or("no Java runtime: bundle one or set BMWEB_PSDZ_JAVA")?,
    };
    let data = find_data(&bundles).ok_or("no PSdZ data: set BMWEB_PSDZ_DATA")?;
    if !data.join("psdzdata").is_dir() {
        return Err(format!("{} holds no psdzdata folder", data.display()));
    }
    let home = home();
    Ok(Setup {
        java,
        jar,
        data,
        ediabas: home.join("ediabas"),
        logs: home.join("logs"),
    })
}

/// Where the first-time setup puts the engine: `runtime`, `webservice` and `data`.
pub fn installed() -> PathBuf {
    home().join("psdz")
}

/// The java program in a runtime folder, if it holds one.
pub fn java_at(runtime: &Path) -> Option<PathBuf> {
    java_in(runtime)
}

/// The service's jar in a folder, if it holds one.
pub fn jar_at(webservice: &Path) -> Option<PathBuf> {
    jar_in(webservice)
}

/// The engine's state, as the window and BMWeb see it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum State {
    /// java, the jar or the data is missing
    NotInstalled(String),
    /// installed, starts on first use
    Idle,
    Starting,
    Ready,
    Failed(String),
}

impl Default for State {
    fn default() -> Self {
        State::NotInstalled("no programming engine set up".into())
    }
}

impl State {
    pub fn name(&self) -> &'static str {
        match self {
            State::NotInstalled(_) => "notInstalled",
            State::Idle => "idle",
            State::Starting => "starting",
            State::Ready => "ready",
            State::Failed(_) => "failed",
        }
    }

    /// The `psdz` event for BMWeb.
    pub fn event(&self) -> Value {
        let mut v = json!({ "event": "psdz", "state": self.name() });
        if let State::NotInstalled(why) | State::Failed(why) = self {
            v["error"] = json!(why);
        }
        v
    }
}

/// The store that fetches data into a setup's data folder.
fn store_for(setup: &Result<Setup, String>) -> Option<Arc<crate::psdzdata::Store>> {
    let data = setup.as_ref().ok()?.data.clone();
    Some(Arc::new(crate::psdzdata::Store::new(data)))
}

/// A running service.
struct Running {
    child: Child,
    port: u16,
}

/// The programming engine: starts the service on demand, relays calls to it,
/// and stops it with the gateway.
pub struct Engine {
    /// what the engine starts from; set again once a first-time setup ends
    setup: std::sync::RwLock<Result<Setup, String>>,
    allow_writes: bool,
    status: Shared,
    state: watch::Sender<State>,
    run: tokio::sync::Mutex<Option<Running>>,
    http: reqwest::Client,
    /// data files fetched from the mirrors when a call needs them
    store: std::sync::RwLock<Option<Arc<crate::psdzdata::Store>>>,
    /// each open connection's car address, by connection id
    cars: std::sync::Mutex<std::collections::HashMap<String, String>>,
    /// calls being relayed now
    calls: AtomicUsize,
}

/// Counts one call as running until it is dropped.
struct InCall<'a>(&'a AtomicUsize);

impl<'a> InCall<'a> {
    fn new(calls: &'a AtomicUsize) -> InCall<'a> {
        calls.fetch_add(1, Ordering::SeqCst);
        InCall(calls)
    }
}

impl Drop for InCall<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl fmt::Debug for Engine {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Engine")
            .field("state", &*self.state.borrow())
            .field("allow_writes", &self.allow_writes)
            .finish()
    }
}

/// An answer from the service: HTTP status and body.
#[derive(Debug)]
pub struct Reply {
    pub status: u16,
    pub body: Value,
}

impl Engine {
    /// An engine for `setup` (or the reason it is not installed). Writes stay
    /// refused unless `allow_writes`.
    pub fn new(setup: Result<Setup, String>, allow_writes: bool, status: Shared) -> Arc<Engine> {
        let first = match &setup {
            Ok(_) => State::Idle,
            Err(why) => State::NotInstalled(why.clone()),
        };
        if let Ok(mut s) = status.lock() {
            s.psdz = first.clone();
            if allow_writes {
                s.note("programming engine: writes to a car on this computer are enabled");
            }
        }
        let store = store_for(&setup);
        Arc::new(Engine {
            setup: std::sync::RwLock::new(setup),
            allow_writes,
            status,
            state: watch::channel(first).0,
            run: tokio::sync::Mutex::new(None),
            http: crate::psdzdata::web_client(),
            store: std::sync::RwLock::new(store),
            cars: std::sync::Mutex::new(std::collections::HashMap::new()),
            calls: AtomicUsize::new(0),
        })
    }

    /// The engine as the environment sets it up; `BMWEB_PSDZ_ALLOW_WRITES=0`
    /// turns writes off.
    pub fn from_env(status: Shared) -> Arc<Engine> {
        let writes = std::env::var("BMWEB_PSDZ_ALLOW_WRITES").map_or(true, |v| v != "0");
        Engine::new(locate(), writes, status)
    }

    fn setup(&self) -> Result<Setup, String> {
        match self.setup.read() {
            Ok(s) => s.clone(),
            Err(_) => Err("the engine's setup is unknown".into()),
        }
    }

    fn store(&self) -> Option<Arc<crate::psdzdata::Store>> {
        self.store.read().ok().and_then(|s| s.clone())
    }

    /// Looks for the engine again, after a first-time setup put it in place.
    pub fn relocate(&self) {
        if !matches!(self.state(), State::NotInstalled(_)) {
            return;
        }
        let found = locate();
        let state = match &found {
            Ok(_) => State::Idle,
            Err(why) => State::NotInstalled(why.clone()),
        };
        if let (Ok(mut store), Ok(mut setup)) = (self.store.write(), self.setup.write()) {
            *store = store_for(&found);
            *setup = found;
        }
        self.set(state);
    }

    /// The folder programming data is kept in, when the engine is installed.
    pub fn data_dir(&self) -> Option<PathBuf> {
        self.setup().ok().map(|s| s.data)
    }

    /// Whether the engine is starting, relaying a call or fetching data.
    pub fn busy(&self) -> bool {
        self.calls.load(Ordering::SeqCst) > 0
            || self.state() == State::Starting
            || self
                .store()
                .is_some_and(|s| s.subscribe().borrow().total > 0)
    }

    pub fn state(&self) -> State {
        self.state.borrow().clone()
    }

    /// Follows state changes.
    pub fn subscribe(&self) -> watch::Receiver<State> {
        self.state.subscribe()
    }

    /// Follows the downloads of programming data, when the engine is installed.
    pub fn downloads(&self) -> Option<watch::Receiver<crate::psdzdata::Download>> {
        self.store().map(|s| s.subscribe())
    }

    fn set(&self, state: State) {
        if let Ok(mut s) = self.status.lock() {
            s.psdz = state.clone();
        }
        self.state.send_replace(state);
    }

    /// The service's port, starting it first if it is not running.
    pub async fn ready(self: &Arc<Self>) -> Result<u16, String> {
        let setup = &self.setup()?;
        let mut run = self.run.lock().await;
        if let Some(r) = run.as_mut() {
            match r.child.try_wait() {
                Ok(None) => return Ok(r.port),
                _ => {
                    note(
                        &self.status,
                        "programming engine had stopped: restarting it",
                    );
                    *run = None;
                }
            }
        }
        self.set(State::Starting);
        if let Some(store) = self.store() {
            let say = |line: String| note(&self.status, line);
            if let Err(e) = store.ensure_startup(&say).await {
                note(&self.status, format!("programming data: {e}"));
            }
        }
        note(&self.status, "programming engine starting");
        match self.start(setup).await {
            Ok(r) => {
                let port = r.port;
                *run = Some(r);
                self.set(State::Ready);
                note(
                    &self.status,
                    format!("programming engine ready on port {port}"),
                );
                tokio::spawn(self.clone().watch_exit());
                tokio::spawn(self.clone().follow_log(setup.logs.join("engine.log"), port));
                Ok(port)
            }
            Err(e) => {
                note(&self.status, format!("programming engine failed: {e}"));
                self.set(State::Failed(e.clone()));
                Err(e)
            }
        }
    }

    /// Starts the service and waits until it answers.
    async fn start(&self, setup: &Setup) -> Result<Running, String> {
        let port = free_port().map_err(|e| format!("no free port: {e}"))?;
        for dir in [&setup.logs, &setup.ediabas] {
            std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        }
        let out_log = setup.logs.join("engine.log");
        let out =
            std::fs::File::create(&out_log).map_err(|e| format!("{}: {e}", out_log.display()))?;
        let err = out.try_clone().map_err(|e| e.to_string())?;
        let mut child = Command::new(&setup.java)
            .args(java_args(setup, port))
            .current_dir(&setup.logs)
            .stdin(Stdio::null())
            .stdout(out)
            .stderr(err)
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("{}: {e}", setup.java.display()))?;
        let url = format!("http://127.0.0.1:{port}{READY_PATH}");
        let end = tokio::time::Instant::now() + Duration::from_millis(START_MS);
        while tokio::time::Instant::now() < end {
            tokio::time::sleep(Duration::from_millis(POLL_MS)).await;
            if let Ok(Some(code)) = child.try_wait() {
                return Err(format!(
                    "it exited ({code}) before it was ready; see {}",
                    out_log.display()
                ));
            }
            let probe = self
                .http
                .get(&url)
                .timeout(Duration::from_secs(5))
                .send()
                .await;
            if probe.is_ok_and(|r| r.status().is_success()) {
                return Ok(Running { child, port });
            }
        }
        let _ = child.kill().await;
        Err(format!(
            "it did not come up in {} s; see {}",
            START_MS / 1000,
            out_log.display()
        ))
    }

    /// Marks the engine failed when the service stops by itself; the next
    /// call starts it again.
    async fn watch_exit(self: Arc<Self>) {
        loop {
            tokio::time::sleep(Duration::from_millis(WATCH_MS)).await;
            let mut run = self.run.lock().await;
            let Some(r) = run.as_mut() else { return };
            if let Ok(Some(code)) = r.child.try_wait() {
                *run = None;
                note(&self.status, format!("programming engine stopped ({code})"));
                self.set(State::Failed(format!(
                    "it stopped ({code}); the next call restarts it"
                )));
                return;
            }
        }
    }

    /// Puts the service's warnings and errors in the activity while it runs.
    async fn follow_log(self: Arc<Self>, log: PathBuf, port: u16) {
        use tokio::io::{AsyncReadExt, AsyncSeekExt};
        let Ok(mut file) = tokio::fs::File::open(&log).await else {
            return;
        };
        // what it logged while starting is left in the file
        if file.seek(std::io::SeekFrom::End(0)).await.is_err() {
            return;
        }
        let mut unread = Vec::new();
        loop {
            tokio::time::sleep(Duration::from_millis(WATCH_MS)).await;
            let running = self.run.lock().await.as_ref().map(|r| r.port);
            if running != Some(port) || file.read_to_end(&mut unread).await.is_err() {
                return;
            }
            let whole = unread
                .iter()
                .rposition(|&b| b == b'\n')
                .map_or(0, |i| i + 1);
            let text = String::from_utf8_lossy(&unread[..whole]).into_owned();
            unread.drain(..whole);
            let lines: Vec<String> = text.lines().filter_map(engine_line).collect();
            for line in lines.iter().take(LOG_BURST) {
                note(&self.status, line.as_str());
            }
            if lines.len() > LOG_BURST {
                note(
                    &self.status,
                    format!(
                        "engine: {} more warnings; see {}",
                        lines.len() - LOG_BURST,
                        log.display()
                    ),
                );
            }
        }
    }

    /// Stops the service if it runs.
    pub async fn stop(&self) {
        if let Some(mut r) = self.run.lock().await.take() {
            let _ = r.child.kill().await;
            note(&self.status, "programming engine stopped");
        }
        if self.setup().is_ok() {
            self.set(State::Idle);
        }
    }

    /// Relays one call to the service, refusing what the allow-list does not
    /// pass, and puts what came of it in the activity.
    pub async fn call(
        self: &Arc<Self>,
        method: &str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Reply, String> {
        let started = Instant::now();
        let reply = self.relay(method, path, body).await;
        let method = method.to_ascii_uppercase();
        let route = path.split('?').next().unwrap_or(path);
        let line = match &reply {
            // reads repeat: without a time, the same one counts up on its line
            Ok(r) if (200..300).contains(&r.status) => match classify(&method, path) {
                Access::Write => format!(
                    "programming: {method} {route} done ({:.1} s)",
                    started.elapsed().as_secs_f64()
                ),
                _ => format!("programming: {method} {route}"),
            },
            Ok(r) => format!("programming: {method} {route} answered {}", r.status),
            Err(e) if e.starts_with("refused") => format!("programming: {e}"),
            Err(e) => format!("programming: {method} {route} failed: {e}"),
        };
        note(
            &self.status,
            line.chars().take(LINE_CHARS).collect::<String>(),
        );
        reply
    }

    async fn relay(
        self: &Arc<Self>,
        method: &str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Reply, String> {
        let _running = InCall::new(&self.calls);
        let method = method.to_ascii_uppercase();
        match classify(&method, path) {
            Access::Read => {}
            Access::Write if self.allow_writes => self.write_target_allowed(path)?,
            Access::Write => {
                return Err(format!(
                    "refused {method} {path}: it executes or writes, and writes are off"
                ))
            }
            Access::Unknown => return Err(format!("refused {method} {path}: not a known call")),
        }
        connect_allowed(path, body)?;
        let car_url = body
            .filter(|_| path.starts_with("/connection/connectover"))
            .and_then(|b| b.get("url"))
            .and_then(Value::as_str)
            .map(str::to_string);
        let mut port = self.ready().await?;
        // a series' planning data is fetched when a call first names it; the
        // engine finds it only at its start, so it is started again
        if let Some(store) = self.store() {
            let say = |line: String| note(&self.status, line);
            if store.ensure_series(path, body, &say).await? {
                self.stop().await;
                port = self.ready().await?;
            }
        }
        // what an execution or a software check needs is fetched first
        if let Some(b) = body {
            if path.starts_with("/macros/checkswes") {
                self.fetch_software(b).await?;
            } else if classify(&method, path) == Access::Write {
                // a plan's own software, not everything the car could hold
                match b.get("tal") {
                    Some(plan) => self.fetch_software(plan).await?,
                    None => self.fetch_needed(b).await?,
                }
            }
        }
        let verb = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
        let mut req = self
            .http
            .request(verb, format!("http://127.0.0.1:{port}{path}"))
            .timeout(Duration::from_millis(CALL_MS));
        if let Some(b) = body {
            req = req
                .header("Content-Type", "application/json")
                .body(b.to_string());
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        let status = resp.status().as_u16();
        let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()))
        };
        if (200..300).contains(&status) {
            if path.starts_with("/connection/connectover") {
                self.remember_car(&body, car_url);
            }
            // a target state names the data its plan and coding read: fetched before the plan is made
            if path.starts_with("/logic/generatesollverbauung") {
                self.fetch_needed(&body).await?;
            }
        }
        Ok(Reply { status, body })
    }

    /// Fetches the data files a request or reply names that are not here yet.
    async fn fetch_needed(&self, json: &Value) -> Result<(), String> {
        let Some(store) = self.store() else {
            return Ok(());
        };
        let files = crate::psdzdata::needed_files(json);
        let say = |line: String| note(&self.status, line);
        store.ensure(&files, &say).await?;
        Ok(())
    }

    /// Fetches every file of the software a plan or a list of ids names.
    async fn fetch_software(&self, json: &Value) -> Result<(), String> {
        let Some(store) = self.store() else {
            return Ok(());
        };
        let ids = crate::psdzdata::software_ids(json);
        let say = |line: String| note(&self.status, line);
        store.ensure_software(&ids, &say).await
    }

    /// Notes the car address of a connection just made.
    fn remember_car(&self, reply: &Value, url: Option<String>) {
        let id = reply
            .get("data")
            .unwrap_or(reply)
            .get("id")
            .and_then(Value::as_str);
        if let (Some(id), Some(url), Ok(mut cars)) = (id, url, self.cars.lock()) {
            cars.insert(id.to_string(), url);
        }
    }

    /// Writes reach only a car on this machine (the simulator) or one named
    /// in `BMWEB_PSDZ_WRITE_CARS`: a call that executes or writes on a
    /// connection to any other address is refused.
    fn write_target_allowed(&self, path: &str) -> Result<(), String> {
        let cars = self.cars.lock().map_err(|_| "connections unknown")?;
        for part in path.split('/') {
            if let Some(url) = cars.get(part) {
                let open = |ip: std::net::IpAddr| ip.is_loopback() || write_cars().contains(&ip);
                return if host_of(url).is_some_and(open) {
                    Ok(())
                } else {
                    Err(format!(
                        "refused {path}: writes go only to a car on this machine or one named in BMWEB_PSDZ_WRITE_CARS, not {url}"
                    ))
                };
            }
        }
        if path.split('/').any(looks_like_id) {
            return Err(format!(
                "refused {path}: not a connection this gateway made"
            ));
        }
        Ok(())
    }
}

/// The IP address in a car url.
fn host_of(url: &str) -> Option<std::net::IpAddr> {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    rest.split(['/', ':'])
        .next()?
        .trim_matches(['[', ']'])
        .parse()
        .ok()
}

/// The cars beyond this machine that may be written to: the addresses in
/// `BMWEB_PSDZ_WRITE_CARS`, separated by commas.
fn write_cars() -> &'static [std::net::IpAddr] {
    static CARS: std::sync::OnceLock<Vec<std::net::IpAddr>> = std::sync::OnceLock::new();
    CARS.get_or_init(|| {
        std::env::var("BMWEB_PSDZ_WRITE_CARS")
            .unwrap_or_default()
            .split(',')
            .filter_map(|a| a.trim().parse().ok())
            .collect()
    })
}

/// A path part that is a connection id (a UUID).
fn looks_like_id(part: &str) -> bool {
    part.len() == 36 && part.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// A free port on this machine.
fn free_port() -> std::io::Result<u16> {
    Ok(std::net::TcpListener::bind("127.0.0.1:0")?
        .local_addr()?
        .port())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Only the log's warnings and errors are kept, without date and package.
    #[test]
    fn engine_log_lines_are_shortened() {
        let warn = "26-12-15 21:50:02,208 [http-nio-127.0.0.1-53792-exec-9] [WARN] [[]] com.bmw.psdz.vehicle.connection.wrapper.DServer: logical link HU_CIC_63_ETHERNET is still in use (state=772)";
        assert_eq!(
            engine_line(warn).as_deref(),
            Some("engine warning: DServer: logical link HU_CIC_63_ETHERNET is still in use (state=772)")
        );
        let fatal = "26-12-15 16:05:53,010 [main] [FATAL] [[]] com.bmw.psdz.common.base.file.Files: resource x not found";
        assert_eq!(
            engine_line(fatal).as_deref(),
            Some("engine error: Files: resource x not found")
        );
        let info = "26-12-15 16:05:53,676 [main] [INFO] [[]] com.bmw.psdz.api.impl.bf.ConfigurationBF: API: getPSdZProperties() started";
        assert_eq!(engine_line(info), None);
        assert_eq!(
            engine_line("Parameters: pProperties=[{DealerID=1234}]"),
            None
        );
    }

    #[test]
    fn reads_and_plans_pass() {
        for (m, p) in [
            ("GET", "/configuration/getpsdzversion"),
            ("get", "/vcm/requestfa/7f3a-11"),
            ("POST", "/logic/generatetal/abc"),
            ("POST", "/connection/close/abc"),
            ("GET", "/tal/createempty"),
            ("GET", "/programming/requestexecutionstatus?executionId=12"),
        ] {
            assert_eq!(classify(m, p), Access::Read, "{m} {p}");
        }
    }

    #[test]
    fn executes_and_writes_are_refused() {
        for (m, p) in [
            ("POST", "/programming/executeasync/abc"),
            ("POST", "/macros/executetal/abc"),
            ("POST", "/vcm/writefa/abc"),
            ("POST", "/vcm/writesvt/abc"),
            ("POST", "/semsfa/resetecus/abc"),
            ("POST", "/kds/switchoncomponenttheftprotection/abc"),
            ("POST", "/securitymanagement/writeipsecbitmasks/abc"),
            ("POST", "/configuration/setrootdirectory"),
        ] {
            assert_eq!(classify(m, p), Access::Write, "{m} {p}");
        }
    }

    #[test]
    fn unknown_and_odd_paths_are_refused() {
        for (m, p) in [
            ("GET", "/v3/api-docs"),
            ("GET", "/actuator/env"),
            ("DELETE", "/vcm/requestfa/abc"),
            ("POST", "/vcm/requestfa/abc"),
            ("GET", "/vcm/requestfa/abc/more"),
            ("GET", "/vcm/requestfa/"),
            ("GET", "/vcm/requestfa/.."),
            ("GET", "vcm/requestfa/abc"),
            ("GET", "/vcm/requestfa/a b"),
            ("GET", "/vcm/requestfa/a#b"),
        ] {
            assert_eq!(classify(m, p), Access::Unknown, "{m} {p}");
        }
    }

    #[test]
    fn lists_do_not_overlap() {
        for (m, t) in READS {
            assert!(!WRITES.contains(&(m, t)), "{m} {t}");
        }
        let calls = READS.len() + WRITES.len();
        assert_eq!(calls, 181, "every call of the service is listed once");
    }

    #[test]
    fn connect_only_to_a_car() {
        let path = "/connection/connectoverethernet";
        let ok = json!({ "url": "tcp://169.254.1.2:6801" });
        assert!(connect_allowed(path, Some(&ok)).is_ok());
        let ok = json!({ "url": "192.168.0.10" });
        assert!(connect_allowed(path, Some(&ok)).is_ok());
        let far = json!({ "url": "tcp://8.8.8.8:6801" });
        assert!(connect_allowed(path, Some(&far)).is_err());
        let named = json!({ "url": "tcp://example.com:6801" });
        assert!(connect_allowed(path, Some(&named)).is_err());
        assert!(connect_allowed(path, None).is_err());
        assert!(connect_allowed("/vcm/requestfa/x", None).is_ok());
    }

    #[test]
    fn java_args_start_the_service_on_loopback() {
        let setup = Setup {
            java: "/j/bin/java".into(),
            jar: "/ws/Psdz-Webservice.jar".into(),
            data: "/data".into(),
            ediabas: "/home/ediabas".into(),
            logs: "/home/logs".into(),
        };
        let args: Vec<String> = java_args(&setup, 41234)
            .into_iter()
            .map(|a| a.into_string().unwrap())
            .collect();
        let jar = args.iter().position(|a| a == "-jar").unwrap();
        // the log paths as this system joins them
        let log = |name: &str| setup.logs.join(name).to_string_lossy().into_owned();
        assert_eq!(
            args[jar + 1..jar + 11],
            [
                "/ws/Psdz-Webservice.jar".to_string(),
                "/data".to_string(),
                "/home/ediabas".to_string(),
                DEALER.to_string(),
                log("webapi.log"),
                log("psdz.log"),
                log("tomcat.log"),
                KEYSTORE_PW.to_string(),
                log("springboot.log"),
                "--server.ssl.enabled=false".to_string(),
            ]
        );
        assert!(args.contains(&"--server.address=127.0.0.1".to_string()));
        assert_eq!(args.last().unwrap(), "--server.port=41234");
        assert_ne!(DEALER, "0");
    }

    #[test]
    fn finds_java_and_the_jar_in_folders() {
        let dir = std::env::temp_dir().join(format!("bmweb-psdz-test-{}", std::process::id()));
        let bin = dir.join("rt/bin");
        let ws = dir.join("ws");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(bin.join(java_exe()), "").unwrap();
        std::fs::write(ws.join("Psdz-Webservice-1.jar"), "").unwrap();
        std::fs::write(ws.join("other.jar"), "").unwrap();
        assert_eq!(java_in(&dir.join("rt")), Some(bin.join(java_exe())));
        assert_eq!(jar_in(&ws), Some(ws.join("Psdz-Webservice-1.jar")));
        assert_eq!(java_in(&dir.join("none")), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
