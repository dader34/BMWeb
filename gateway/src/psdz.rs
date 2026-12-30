//! The programming engine: BMW's PSdZ web service (Java), started by the
//! gateway on a free loopback port when BMWeb first needs it and reached
//! only through the gateway's WebSocket.
//!
//! - Only the read and plan calls in [`READS`] pass; calls that execute or
//!   write ([`WRITES`]) pass only on a connection this gateway made, and not
//!   at all with `BMWEB_PSDZ_ALLOW_WRITES=0`.
//! - The engine may only open connections to a car's address.
//! - The engine is not restarted while a write or a plan execution is under
//!   way; a call that needs the restart is refused until it has ended.

use std::collections::HashSet;
use std::ffi::OsString;
use std::fmt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::process::{Child, Command};
use tokio::sync::watch;

use crate::{address_allowed, note, Shared};

/// Windows process flag: start a console program without a console window.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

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
/// Calls that start an execution which goes on after they have answered.
const EXECUTES: [&str; 2] = [
    "/programming/executeasync/",
    "/programming/executehddupdate/",
];
/// The call that tells how an execution stands.
const EXECUTION_STATUS: &str = "/programming/requestexecutionstatus";
/// The longest the engine may take to tell how an execution stands, ms.
const SETTLE_MS: u64 = 10_000;
/// The file the first-time setup writes last into its folder; the folder is
/// not used without it.
pub const SETUP_DONE: &str = "setup-complete";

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

/// The library that keeps the engine's car connections on the cable
/// (macos/keep-on-cable.c), in the app beside the program.
#[cfg(target_os = "macos")]
fn cable_library() -> Option<PathBuf> {
    let program = std::env::current_exe().ok()?;
    let library = program
        .parent()?
        .parent()?
        .join("Frameworks/libkeep-on-cable.dylib");
    library.is_file().then_some(library)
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
    // what the first-time setup made, once it has finished
    dirs.extend(finished_setup(&installed()));
    dirs
}

/// A first-time setup's folder, if the setup ran to its end.
pub fn finished_setup(root: &Path) -> Option<PathBuf> {
    root.join(SETUP_DONE).is_file().then(|| root.to_path_buf())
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

/// Writes and plan executions under way: the engine is not restarted while
/// there is any.
#[derive(Default)]
struct Flight {
    /// write calls being relayed now
    writes: usize,
    /// executions started and not yet seen to end, by execution id
    executions: HashSet<String>,
}

/// Counts one write call as under way until it is dropped.
struct InWrite<'a>(&'a std::sync::Mutex<Flight>);

impl<'a> InWrite<'a> {
    fn new(flight: &'a std::sync::Mutex<Flight>) -> InWrite<'a> {
        flight.lock().unwrap_or_else(|e| e.into_inner()).writes += 1;
        InWrite(flight)
    }
}

impl Drop for InWrite<'_> {
    fn drop(&mut self) {
        let mut flight = self.0.lock().unwrap_or_else(|e| e.into_inner());
        flight.writes = flight.writes.saturating_sub(1);
    }
}

/// The id of the execution a start call's answer names.
fn execution_started(reply: &Value) -> Option<&str> {
    reply.get("data").unwrap_or(reply).as_str()
}

/// Whether a status answer says its execution has ended.
fn execution_ended(status: &Value) -> bool {
    status
        .get("data")
        .unwrap_or(status)
        .get("talExecutionState")
        .and_then(Value::as_str)
        .is_some_and(|state| {
            !["running", "executable"].contains(&state.to_ascii_lowercase().as_str())
        })
}

/// The value of a query parameter in a call's path.
fn query_value<'a>(path: &'a str, name: &str) -> Option<&'a str> {
    let (_, query) = path.split_once('?')?;
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find_map(|(k, v)| (k == name).then_some(v))
}

/// What a call hears when the engine cannot restart for it.
fn restart_refused(method: &str, path: &str) -> String {
    format!(
        "refused {method} {path}: programming is running, and the engine must restart to \
         load this series; try again when it has ended"
    )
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
    /// writes and executions under way
    flight: std::sync::Mutex<Flight>,
    /// new planning data is in place that the engine reads only at its start
    restart_due: AtomicBool,
    /// set while the gateway is closing: an engine that is starting gives up
    halt: AtomicBool,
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
                s.note("programming engine: writes to the car are enabled");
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
            flight: std::sync::Mutex::new(Flight::default()),
            restart_due: AtomicBool::new(false),
            halt: AtomicBool::new(false),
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

    fn flight(&self) -> std::sync::MutexGuard<'_, Flight> {
        self.flight.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether a write call or a plan execution is under way.
    pub fn writing(&self) -> bool {
        let flight = self.flight();
        flight.writes > 0 || !flight.executions.is_empty()
    }

    /// Asks the engine how each execution stands and forgets the ended ones.
    async fn settle_executions(&self, port: u16) {
        let ids: Vec<String> = self.flight().executions.iter().cloned().collect();
        for id in ids {
            // one that was started without an id stays until the engine stops
            let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
            if id.is_empty() || !id.chars().all(plain) {
                continue;
            }
            let url = format!("http://127.0.0.1:{port}{EXECUTION_STATUS}?executionId={id}");
            let asked = self
                .http
                .get(url)
                .timeout(Duration::from_millis(SETTLE_MS))
                .send()
                .await;
            let Ok(resp) = asked else { continue };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(bytes) = resp.bytes().await else {
                continue;
            };
            if serde_json::from_slice::<Value>(&bytes).is_ok_and(|v| execution_ended(&v)) {
                self.flight().executions.remove(&id);
            }
        }
    }

    /// Stops the service when new planning data waits for a restart, unless
    /// a write or an execution is under way: then it is left running.
    async fn stop_for_restart(&self) -> Result<(), String> {
        let mut run = self.run.lock().await;
        if !self.restart_due.load(Ordering::SeqCst) {
            return Ok(());
        }
        if let Some(r) = run.as_ref() {
            self.settle_executions(r.port).await;
        }
        if self.writing() {
            return Err("programming is running".into());
        }
        self.restart_due.store(false, Ordering::SeqCst);
        if let Some(mut r) = run.take() {
            let _ = r.child.kill().await;
            note(
                &self.status,
                "programming engine stopped to load new planning data",
            );
        }
        Ok(())
    }

    /// Whether the engine is starting, relaying a call, writing or fetching data.
    pub fn busy(&self) -> bool {
        self.calls.load(Ordering::SeqCst) > 0
            || self.writing()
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
                    self.flight().executions.clear();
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
        let mut java = Command::new(&setup.java);
        // no console window for the service
        #[cfg(windows)]
        java.creation_flags(CREATE_NO_WINDOW);
        #[cfg(target_os = "macos")]
        match cable_library() {
            Some(library) => {
                java.env("DYLD_INSERT_LIBRARIES", library);
            }
            None => note(
                &self.status,
                "programming engine: the part that keeps it on the cable is missing",
            ),
        }
        let mut child = java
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
            if self.halt.load(Ordering::SeqCst) {
                let _ = child.kill().await;
                return Err("the gateway is closing".into());
            }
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
                self.flight().executions.clear();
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

    /// Stops the service if it runs or is starting, whatever it is doing:
    /// for when the gateway closes.
    pub async fn stop(&self) {
        self.halt.store(true, Ordering::SeqCst);
        let running = self.run.lock().await.take();
        self.halt.store(false, Ordering::SeqCst);
        if let Some(mut r) = running {
            let _ = r.child.kill().await;
            note(&self.status, "programming engine stopped");
        }
        self.flight().executions.clear();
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
        let access = classify(&method, path);
        match access {
            Access::Read => {}
            Access::Write if self.allow_writes => self.write_target_allowed(&method, path)?,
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
            let missing = store.series_missing(path, body, &say).await?;
            if missing {
                // never restart under a write: refused before anything is fetched
                self.settle_executions(port).await;
                if self.writing() {
                    return Err(restart_refused(&method, path));
                }
                if store.ensure_series(path, body, &say).await? {
                    self.restart_due.store(true, Ordering::SeqCst);
                }
            }
            if self.restart_due.load(Ordering::SeqCst) {
                match self.stop_for_restart().await {
                    Ok(()) => port = self.ready().await?,
                    Err(_) if missing => return Err(restart_refused(&method, path)),
                    // another series' restart waits until the write has ended
                    Err(_) => {}
                }
            }
        }
        // counted before the port is asked for again: a restart either sees
        // this write and waits, or is over before the write goes out
        let writing = (access == Access::Write).then(|| InWrite::new(&self.flight));
        if writing.is_some() {
            port = self.ready().await?;
        }
        let route = path.split('?').next().unwrap_or(path);
        let executes = EXECUTES.iter().any(|start| route.starts_with(start));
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
        let answered = async {
            let resp = req.send().await.map_err(|e| e.to_string())?;
            let status = resp.status().as_u16();
            Ok::<_, String>((status, resp.bytes().await.map_err(|e| e.to_string())?))
        };
        let (status, bytes) = match answered.await {
            Ok(got) => got,
            Err(e) => {
                // unanswered, it may have started all the same
                if executes {
                    self.flight().executions.insert(route.to_string());
                }
                return Err(e);
            }
        };
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()))
        };
        if (200..300).contains(&status) {
            if executes {
                let id = execution_started(&body).unwrap_or(route);
                self.flight().executions.insert(id.to_string());
            }
            if route == EXECUTION_STATUS && execution_ended(&body) {
                if let Some(id) = query_value(path, "executionId") {
                    self.flight().executions.remove(id);
                }
            }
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

    /// Writes reach only a car this gateway connected to: a call that
    /// executes or writes on any other connection is refused.
    fn write_target_allowed(&self, method: &str, path: &str) -> Result<(), String> {
        let Some(id) = write_connection(method, path) else {
            return Ok(());
        };
        let cars = self.cars.lock().map_err(|_| "connections unknown")?;
        if cars.contains_key(id) {
            return Ok(());
        }
        Err(format!(
            "refused {path}: not a connection this gateway made"
        ))
    }
}

/// The connection a write call names, as written in its path; `None` for a
/// write that names no connection.
pub fn write_connection<'a>(method: &str, path: &'a str) -> Option<&'a str> {
    let route = path.split('?').next().unwrap_or("");
    let template = WRITES
        .iter()
        .find(|(m, t)| m.eq_ignore_ascii_case(method) && fits(t, route))?
        .1;
    let at = template
        .split('/')
        .position(|part| part == "{connectionId}")?;
    route.split('/').nth(at)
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

    /// A write passes only on a connection id this gateway was given, as written.
    #[test]
    fn writes_reach_only_connections_made_here() {
        let status: Shared = Arc::new(std::sync::Mutex::new(crate::Status::default()));
        let engine = Engine::new(Err("not here".into()), true, status);
        let id = "0c7e1f5a-8f2b-4d6e-9a3c-5b1d2e3f4a5b";
        let made = json!({ "data": { "id": id } });
        engine.remember_car(&made, Some("tcp://169.254.1.2:6801".into()));
        let passes = |path: &str| engine.write_target_allowed("POST", path).is_ok();
        assert!(passes(&format!("/vcm/writefa/{id}")));
        assert!(passes(&format!("/macros/executetal/{id}?x=1")));
        // a write that names no connection
        assert!(passes("/programming/cancel"));
        for other in [
            "abc",
            "c1",
            "0c7e1f5a%2D8f2b-4d6e-9a3c-5b1d2e3f4a5b",
            "0C7E1F5A-8F2B-4D6E-9A3C-5B1D2E3F4A5B",
            "1c7e1f5a-8f2b-4d6e-9a3c-5b1d2e3f4a5b",
        ] {
            assert!(!passes(&format!("/vcm/writefa/{other}")), "{other}");
            assert!(
                !passes(&format!("/programming/executeasync/{other}")),
                "{other}"
            );
        }
        assert_eq!(write_connection("POST", "/vcm/writefa/abc"), Some("abc"));
        assert_eq!(write_connection("POST", "/programming/cancel"), None);
        assert_eq!(write_connection("GET", "/vcm/requestfa/abc"), None);
    }

    /// An engine whose service is a stand-in: a server that answers as the
    /// service does, and a process to be the service's. The data folder
    /// knows the series F010, an empty file, and has none of it yet.
    #[cfg(unix)]
    async fn stood_in(name: &str, execution: Arc<AtomicBool>) -> (Arc<Engine>, PathBuf) {
        use crate::testhttp::{serve, Answer};
        let home = std::env::temp_dir().join(format!("bmweb-psdz-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let data = home.join("data");
        std::fs::create_dir_all(&data).unwrap();
        let empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
        let manifest = json!({ "files": { "psdzdata/kiswb/F010/plan.bin": [empty, 0] } });
        let kept = format!("manifest-{}.json", crate::psdzdata::VERSION);
        std::fs::write(data.join(kept), manifest.to_string()).unwrap();
        let setup = Setup {
            java: "/nonexistent/java".into(),
            jar: "/nonexistent/Psdz-Webservice.jar".into(),
            data: data.clone(),
            ediabas: home.join("ediabas"),
            logs: home.join("logs"),
        };
        let status: Shared = Arc::new(std::sync::Mutex::new(crate::Status::default()));
        let engine = Engine::new(Ok(setup), true, status);
        // nothing is fetched from anywhere
        let offline = crate::psdzdata::Store::with_mirrors(data, Vec::new());
        *engine.store.write().unwrap() = Some(Arc::new(offline));
        let service = serve(move |r| {
            let route = r.path.split('?').next().unwrap_or("");
            let state = if execution.load(Ordering::SeqCst) {
                "Running"
            } else {
                "Finished"
            };
            match (r.method.as_str(), route) {
                ("POST", "/connection/connectoverethernet") => {
                    Answer::new(200, r#"{"data":{"id":"c1"}}"#)
                }
                ("POST", "/programming/executeasync/c1") => Answer::new(200, r#"{"data":"run-1"}"#),
                ("GET", EXECUTION_STATUS) => Answer::new(
                    200,
                    json!({ "data": { "talExecutionState": state } }).to_string(),
                ),
                ("POST", "/vcm/writefa/c1") => Answer {
                    wait: Duration::from_millis(1500),
                    ..Answer::new(200, "{}")
                },
                _ => Answer::new(200, r#"{"data":"ok"}"#),
            }
        })
        .await;
        let port = service.trim_end_matches('/').rsplit(':').next().unwrap();
        let child = Command::new("sleep")
            .arg("600")
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        *engine.run.lock().await = Some(Running {
            child,
            port: port.parse().unwrap(),
        });
        let car = json!({ "url": "tcp://127.0.0.1:6801" });
        let connect = "/connection/connectoverethernet";
        engine.call("POST", connect, Some(&car)).await.unwrap();
        (engine, home)
    }

    /// Whether the stand-in service's process still runs.
    #[cfg(unix)]
    async fn service_runs(engine: &Engine) -> bool {
        match engine.run.lock().await.as_mut() {
            Some(r) => matches!(r.child.try_wait(), Ok(None)),
            None => false,
        }
    }

    /// A call that names a series not yet fetched; the engine restarts for it.
    #[cfg(unix)]
    const NEW_SERIES: &str = "/configuration/requestbaureihenverbund/F010";

    /// While a plan executes the engine is not restarted for another series;
    /// once the execution has ended it is.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_engine_is_not_restarted_while_a_plan_executes() {
        let executing = Arc::new(AtomicBool::new(true));
        let (engine, home) = stood_in("exec", executing.clone()).await;
        let plan = home.join("data/psdzdata/kiswb/F010/plan.bin");
        let started = engine
            .call("POST", "/programming/executeasync/c1", Some(&json!({})))
            .await
            .unwrap();
        assert_eq!(started.status, 200);
        assert!(engine.writing() && engine.busy());

        let refused = engine.call("GET", NEW_SERIES, None).await.unwrap_err();
        assert!(refused.starts_with("refused"), "{refused}");
        assert!(refused.contains("programming is running"), "{refused}");
        assert!(service_runs(&engine).await, "the engine was stopped");
        assert!(!plan.exists(), "nothing is fetched for a refused call");
        // other calls go on
        let version = engine.call("GET", "/configuration/getpsdzversion", None);
        assert_eq!(version.await.unwrap().status, 200);
        assert!(service_runs(&engine).await);

        // the execution ends: the restart goes ahead (and finds no java here)
        executing.store(false, Ordering::SeqCst);
        let restarted = engine.call("GET", NEW_SERIES, None).await.unwrap_err();
        assert!(restarted.contains("/nonexistent/java"), "{restarted}");
        assert!(!engine.writing());
        assert!(engine.run.lock().await.is_none());
        assert!(plan.exists());
        std::fs::remove_dir_all(&home).unwrap();
    }

    /// While a write call is being relayed the engine is not restarted.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_engine_is_not_restarted_under_a_write_call() {
        let (engine, home) = stood_in("write", Arc::new(AtomicBool::new(false))).await;
        let write = tokio::spawn({
            let engine = engine.clone();
            async move {
                let fa = json!({});
                engine.call("POST", "/vcm/writefa/c1", Some(&fa)).await
            }
        });
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(engine.writing());
        let refused = engine.call("GET", NEW_SERIES, None).await.unwrap_err();
        assert!(refused.contains("programming is running"), "{refused}");
        assert!(service_runs(&engine).await, "the engine was stopped");
        // the write is answered by the engine it was sent to
        assert_eq!(write.await.unwrap().unwrap().status, 200);
        assert!(!engine.writing());
        engine.stop().await;
        std::fs::remove_dir_all(&home).unwrap();
    }

    /// An execution counts as ended only when its status says so.
    #[test]
    fn an_execution_ends_when_its_status_says_so() {
        for state in ["Running", "RUNNING", "Executable", "EXECUTABLE"] {
            assert!(!execution_ended(
                &json!({ "data": { "talExecutionState": state } })
            ));
        }
        assert!(execution_ended(
            &json!({ "data": { "talExecutionState": "Finished" } })
        ));
        assert!(execution_ended(
            &json!({ "talExecutionState": "AbortedByError" })
        ));
        assert!(!execution_ended(&json!({ "data": null })));
        assert!(!execution_ended(&json!({})));
        assert_eq!(
            execution_started(&json!({ "data": "run-1" })),
            Some("run-1")
        );
        assert_eq!(execution_started(&json!({ "data": { "id": 1 } })), None);
        let path = "/programming/requestexecutionstatus?a=1&executionId=run-1";
        assert_eq!(query_value(path, "executionId"), Some("run-1"));
        assert_eq!(
            query_value("/programming/requestexecutionstatus", "executionId"),
            None
        );
    }

    /// A setup folder is used only once its setup has finished.
    #[test]
    fn an_unfinished_setup_is_not_used() {
        let root = std::env::temp_dir().join(format!("bmweb-psdz-done-{}", std::process::id()));
        std::fs::create_dir_all(root.join("data/psdzdata")).unwrap();
        assert_eq!(finished_setup(&root), None);
        std::fs::write(root.join(SETUP_DONE), "").unwrap();
        assert_eq!(finished_setup(&root), Some(root.clone()));
        std::fs::remove_dir_all(&root).unwrap();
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
