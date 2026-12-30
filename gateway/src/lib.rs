//! BMWeb's gateway: serves a car's Ethernet diagnostic port (ENET cable) to
//! BMWeb in the browser, which cannot open such connections itself. JSON
//! text frames carry control calls and events; binary frames carry the TCP
//! stream as it is. Each WebSocket client gets one connection to the car.
//!
//! - Web pages may connect only from BMWeb's own origins ([`origin_allowed`]);
//!   a program that sends no origin is not checked. Bind 127.0.0.1 unless a
//!   LAN is meant: any program that reaches the port can talk to the car.
//! - It connects only to private, link-local and loopback addresses, and
//!   only to the car's diagnostic ports.
//! - It also hosts the programming engine ([`psdz`]); see that module for
//!   what it refuses.

pub mod net;
pub mod psdz;
pub mod psdzdata;
pub mod setup;
#[cfg(test)]
mod testhttp;
pub mod update;

use std::collections::BTreeMap;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{future::join_all, SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Message;

/// Default listen address: this machine only.
pub const DEFAULT_LISTEN: &str = "127.0.0.1:6802";
/// The car's port for diagnostic telegrams, over TCP.
pub const DIAG_PORT: u16 = 6801;
/// The car's port for identification, over UDP.
pub const CONTROL_PORT: u16 = 6811;
/// The identification request: a frame with no data and control word 0x11.
pub const IDENT: [u8; 6] = [0, 0, 0, 0, 0, 0x11];
/// Where the identification request goes: the broadcasts, and this machine,
/// for a stand-in car (fake-car.mjs).
pub const BROADCASTS: [&str; 3] = ["255.255.255.255", "169.254.255.255", "127.0.0.1"];
/// The site BMWeb is served from.
pub const APP_ORIGIN: &str = "https://bmweb.danner.ink";
/// Hosts a copy of BMWeb served from this machine has, on any port.
const LOCAL_HOSTS: [&str; 2] = ["localhost", "127.0.0.1"];
/// How long answers to the identification request are collected, ms.
const DISCOVER_MS: u64 = 2000;
/// The longest a caller may ask the search to run, ms.
const DISCOVER_MAX_MS: u64 = 10000;
/// How long a connection to the car may take, ms.
const CONNECT_MS: u64 = 5000;
/// Log lines kept for the window.
const LOG_LINES: usize = 500;
/// The file in the gateway's folder that the running gateway keeps locked.
const LOCK_FILE: &str = "gateway.lock";

/// Where the gateway listens and where it finds the car.
#[derive(Clone, Debug)]
pub struct Options {
    pub listen: SocketAddr,
    pub diag_port: u16,
    pub control_port: u16,
    pub broadcasts: Vec<String>,
    /// the programming engine, if this gateway hosts one
    pub psdz: Option<Arc<psdz::Engine>>,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            listen: DEFAULT_LISTEN.parse().expect("the default address parses"),
            diag_port: DIAG_PORT,
            control_port: CONTROL_PORT,
            broadcasts: BROADCASTS.iter().map(|s| s.to_string()).collect(),
            psdz: None,
        }
    }
}

/// What the window shows.
#[derive(Default)]
pub struct Status {
    /// the address it serves on, once listening
    pub listening: Option<SocketAddr>,
    /// why it stopped
    pub error: Option<String>,
    /// browser tabs connected
    pub clients: usize,
    /// open connections to the car, by client
    pub connections: BTreeMap<u64, String>,
    /// the network connection each car last answered on
    pub cars: BTreeMap<IpAddr, net::Interface>,
    /// the programming engine's state
    pub psdz: psdz::State,
    /// recent events, oldest first
    pub log: Vec<String>,
    /// the newest event, and how often it came again in a row
    pub newest: String,
    pub repeats: usize,
    /// also print events to the terminal
    pub echo: bool,
}

impl Status {
    /// Record an event.
    pub fn note(&mut self, line: impl Into<String>) {
        let line = line.into();
        if self.echo {
            println!("{line}");
        }
        // an event that comes again counts up on its line
        if line == self.newest {
            self.repeats += 1;
            if let Some(last) = self.log.last_mut() {
                *last = format!("{line} ({} times)", self.repeats + 1);
            }
            return;
        }
        self.newest.clone_from(&line);
        self.repeats = 0;
        self.log.push(line);
        if self.log.len() > LOG_LINES {
            self.log.remove(0);
        }
    }
}

/// The status, shared between the gateway and the window.
pub type Shared = Arc<Mutex<Status>>;

pub(crate) fn note(status: &Shared, line: impl Into<String>) {
    if let Ok(mut s) = status.lock() {
        s.note(line);
    }
}

/// Takes a gateway folder's lock, so only one gateway uses the folder at a
/// time. The lock is held until the file is dropped or the program ends;
/// `None` when another gateway holds it.
pub fn instance_lock(home: &std::path::Path) -> io::Result<Option<std::fs::File>> {
    std::fs::create_dir_all(home)?;
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(home.join(LOCK_FILE))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

/// Whether an address is one a car or its interface can have: private,
/// link-local or this machine.
pub fn address_allowed(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => a.is_private() || a.is_link_local() || a.is_loopback(),
        IpAddr::V6(_) => false,
    }
}

/// Whether a web page of this origin may connect: BMWeb's site, or a copy
/// served over http from this machine.
pub fn origin_allowed(origin: &str) -> bool {
    if origin == APP_ORIGIN {
        return true;
    }
    let Some(rest) = origin.strip_prefix("http://") else {
        return false;
    };
    let host = match rest.rsplit_once(':') {
        Some((host, port)) if port.parse::<u16>().is_ok() => host,
        Some(_) => return false,
        None => rest,
    };
    LOCAL_HOSTS.contains(&host)
}

/// The port a connect call names, if it is a port number at all.
pub fn port_of(value: &Value) -> Option<u16> {
    value.as_u64().and_then(|p| u16::try_from(p).ok())
}

/// The diagnostic address, MAC and VIN in an identification answer.
pub fn identity(answer: &[u8]) -> Option<(String, String, String)> {
    let text: String = answer.get(6..)?.iter().map(|&b| b as char).collect();
    let a = text.find("DIAGADR")?;
    let m = text[a..].find("BMWMAC")? + a;
    let v = text[m..].find("BMWVIN")? + m;
    Some((
        text[a + 7..m].to_string(),
        text[m + 6..v].to_string(),
        text[v + 6..].trim_end_matches('\0').to_string(),
    ))
}

/// A car that answered the search.
pub struct Found {
    pub address: IpAddr,
    pub answer: Vec<u8>,
    /// the network connection it answered on, None if the system chose it
    pub via: Option<net::Interface>,
}

/// Send the identification request from one socket and collect the answers.
async fn ask(
    udp: io::Result<UdpSocket>,
    port: u16,
    to: &[String],
    ms: u64,
) -> io::Result<Vec<(IpAddr, Vec<u8>)>> {
    let udp = udp?;
    udp.set_broadcast(true)?;
    // a network without that broadcast address refuses the send: the others still go
    for host in to {
        let _ = udp.send_to(&IDENT, (host.as_str(), port)).await;
    }
    let mut found = Vec::new();
    let end = tokio::time::Instant::now() + Duration::from_millis(ms);
    let mut buf = [0u8; 2048];
    while let Ok(Ok((n, from))) = tokio::time::timeout_at(end, udp.recv_from(&mut buf)).await {
        found.push((from.ip(), buf[..n].to_vec()));
    }
    Ok(found)
}

/// Search for cars on every network connection at once, and on the one the
/// system chooses; each car is listed once, by address.
pub async fn discover(port: u16, to: &[String], ms: u64) -> io::Result<Vec<Found>> {
    let interfaces = net::interfaces().await;
    // this machine itself is not behind any of them
    let is_loopback = |h: &String| h.parse().is_ok_and(|ip: IpAddr| ip.is_loopback());
    let outside: Vec<String> = to.iter().filter(|h| !is_loopback(h)).cloned().collect();
    let each = join_all(interfaces.iter().map(|i| ask(i.udp(), port, &outside, ms)));
    let (each, chosen) = tokio::join!(each, async {
        ask(UdpSocket::bind("0.0.0.0:0").await, port, to, ms).await
    });
    let mut found: BTreeMap<IpAddr, Found> = BTreeMap::new();
    let answers = interfaces
        .iter()
        .zip(each)
        // a connection that cannot be searched does not stop the others
        .filter_map(|(i, cars)| Some((Some(*i), cars.ok()?)))
        .chain([(None, chosen?)]);
    for (via, cars) in answers {
        for (address, answer) in cars {
            found.entry(address).or_insert(Found {
                address,
                answer,
                via,
            });
        }
    }
    Ok(found.into_values().collect())
}

/// Bind the listening socket and record its address.
pub async fn bind(opts: &Options, status: &Shared) -> io::Result<TcpListener> {
    let listener = TcpListener::bind(opts.listen).await?;
    let at = listener.local_addr()?;
    if let Ok(mut s) = status.lock() {
        s.listening = Some(at);
        s.note(format!("serving the car's Ethernet port at ws://{at}"));
        if !at.ip().is_loopback() {
            s.note(
                "listening beyond this machine: anyone who can reach this port can talk to the car",
            );
        }
    }
    Ok(listener)
}

/// Accept browser tabs until the listener fails.
pub async fn serve(listener: TcpListener, opts: Options, status: Shared) -> io::Result<()> {
    let mut next = 0u64;
    loop {
        let (stream, from) = listener.accept().await?;
        next += 1;
        let (id, opts, status) = (next, opts.clone(), status.clone());
        tokio::spawn(async move {
            if let Err(e) = client(id, stream, from, opts, status.clone()).await {
                note(&status, format!("tab {from}: {e}"));
            }
        });
    }
}

/// Bind and serve; a failure is recorded for the window.
pub async fn run(opts: Options, status: Shared) {
    let result = match bind(&opts, &status).await {
        Ok(listener) => serve(listener, opts, status.clone()).await,
        Err(e) => Err(e),
    };
    if let Err(e) = result {
        if let Ok(mut s) = status.lock() {
            s.note(format!("stopped: {e}"));
            s.error = Some(e.to_string());
        }
    }
}

/// One tab's connection to the car.
struct Car {
    /// bytes for the car, written in order by `write`
    send: mpsc::UnboundedSender<Vec<u8>>,
    write: JoinHandle<()>,
    read: JoinHandle<()>,
}

impl Drop for Car {
    fn drop(&mut self) {
        self.write.abort();
        self.read.abort();
    }
}

/// Serve one browser tab.
async fn client(
    id: u64,
    stream: TcpStream,
    from: SocketAddr,
    opts: Options,
    status: Shared,
) -> io::Result<()> {
    // a web page must come from BMWeb; other programs send no origin
    let mut refused = None;
    let check = |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
        let Some(origin) = req.headers().get("origin") else {
            return Ok(resp);
        };
        let origin = origin.to_str().unwrap_or("?");
        if origin_allowed(origin) {
            return Ok(resp);
        }
        refused = Some(origin.to_string());
        let mut no = ErrorResponse::new(Some("this page may not use the gateway".into()));
        *no.status_mut() = StatusCode::FORBIDDEN;
        Err(no)
    };
    let ws = match tokio_tungstenite::accept_hdr_async(stream, check).await {
        Ok(ws) => ws,
        Err(e) => {
            return match refused {
                Some(origin) => {
                    note(&status, format!("refused a page at {origin}: not BMWeb"));
                    Ok(())
                }
                None => Err(io::Error::other(e)),
            }
        }
    };
    let (mut sink, mut incoming) = ws.split();
    let (out, mut queue) = mpsc::unbounded_channel::<Message>();
    let writer = tokio::spawn(async move {
        while let Some(m) = queue.recv().await {
            if sink.send(m).await.is_err() {
                break;
            }
        }
    });
    if let Ok(mut s) = status.lock() {
        s.clients += 1;
        s.note(format!("tab {from} connected"));
    }
    let text = |v: Value| Message::Text(v.to_string().into());
    let _ = out.send(text(
        json!({ "event": "hello", "port": "enet", "gateway": "bmweb" }),
    ));
    let engine_events = opts.psdz.as_ref().map(|engine| {
        let (mut states, to_tab) = (engine.subscribe(), out.clone());
        tokio::spawn(async move {
            loop {
                let event = states.borrow_and_update().event();
                if to_tab.send(text(event)).is_err() || states.changed().await.is_err() {
                    break;
                }
            }
        })
    });
    // what is being downloaded for the engine, so BMWeb can show it while it waits
    let download_events = opts
        .psdz
        .as_ref()
        .and_then(|engine| engine.downloads())
        .map(|mut progress| {
            let to_tab = out.clone();
            tokio::spawn(async move {
                while progress.changed().await.is_ok() {
                    let now = *progress.borrow_and_update();
                    let event =
                        json!({ "event": "download", "done": now.done, "total": now.total });
                    if to_tab.send(text(event)).is_err() {
                        break;
                    }
                }
            })
        });
    let mut car: Option<Car> = None;
    while let Some(Ok(m)) = incoming.next().await {
        match m {
            Message::Text(t) => {
                let req: Value = match serde_json::from_str(t.as_str()) {
                    Ok(v) => v,
                    Err(_) => {
                        let _ = out.send(text(json!({ "ok": false, "error": "not JSON" })));
                        continue;
                    }
                };
                if req.get("op").and_then(Value::as_str) == Some("psdz") {
                    // engine calls can take minutes: answer them on the side
                    tokio::spawn(psdz_call(req, opts.psdz.clone(), out.clone()));
                    continue;
                }
                let answer = handle(&req, id, &mut car, &out, &opts, &status).await;
                if let Some(rid) = req.get("id") {
                    let mut body = match answer {
                        Ok(v) => v,
                        Err(e) => json!({ "ok": false, "error": e }),
                    };
                    body["id"] = rid.clone();
                    let _ = out.send(text(body));
                }
            }
            // queued for the car's writer, so a slow car never holds up control calls
            Message::Binary(bytes) => {
                let queued = car
                    .as_ref()
                    .is_some_and(|c| c.send.send(bytes.to_vec()).is_ok());
                if !queued {
                    let _ = out.send(text(
                        json!({ "event": "writeFailed", "error": "not connected" }),
                    ));
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    drop(car);
    if let Some(events) = engine_events {
        events.abort();
    }
    if let Some(events) = download_events {
        events.abort();
    }
    writer.abort();
    if let Ok(mut s) = status.lock() {
        s.clients -= 1;
        s.connections.remove(&id);
        s.note(format!("tab {from} disconnected"));
    }
    Ok(())
}

/// Relay one `psdz` call to the programming engine and answer it.
async fn psdz_call(
    req: Value,
    engine: Option<Arc<psdz::Engine>>,
    out: mpsc::UnboundedSender<Message>,
) {
    let method = req.get("method").and_then(Value::as_str).unwrap_or("GET");
    let path = req.get("path").and_then(Value::as_str).unwrap_or("");
    let mut answer = match engine {
        None => json!({ "ok": false, "error": "this gateway has no programming engine" }),
        Some(e) => match e.call(method, path, req.get("body")).await {
            Ok(r) => json!({
                "ok": (200..300).contains(&r.status),
                "status": r.status,
                "body": r.body,
            }),
            Err(error) => json!({ "ok": false, "error": error }),
        },
    };
    if let Some(rid) = req.get("id") {
        answer["id"] = rid.clone();
    }
    let _ = out.send(Message::Text(answer.to_string().into()));
}

/// Answer one control call.
async fn handle(
    req: &Value,
    id: u64,
    car: &mut Option<Car>,
    out: &mpsc::UnboundedSender<Message>,
    opts: &Options,
    status: &Shared,
) -> Result<Value, String> {
    match req.get("op").and_then(Value::as_str).unwrap_or("") {
        "discover" => {
            let ms = req
                .get("ms")
                .and_then(Value::as_u64)
                .unwrap_or(DISCOVER_MS)
                .clamp(100, DISCOVER_MAX_MS);
            let found = discover(opts.control_port, &opts.broadcasts, ms)
                .await
                .map_err(|e| e.to_string())?;
            if let Ok(mut s) = status.lock() {
                s.note(format!("search: {} car(s) answered", found.len()));
                s.cars = found
                    .iter()
                    .filter_map(|f| Some((f.address, f.via?)))
                    .collect();
            }
            let cars: Vec<Value> = found
                .iter()
                .map(|f| {
                    let data = &f.answer;
                    let mut car = json!({
                        "address": f.address.to_string(),
                        "data": data.iter().map(|b| format!("{b:02x}")).collect::<String>(),
                    });
                    if let Some((diag, mac, vin)) = identity(data) {
                        car["diagAddress"] = json!(diag);
                        car["mac"] = json!(mac);
                        car["vin"] = json!(vin);
                    }
                    car
                })
                .collect();
            Ok(json!({ "ok": true, "cars": cars }))
        }
        "connect" => {
            let host = req.get("host").and_then(Value::as_str).unwrap_or("");
            let ip: IpAddr = host
                .parse()
                .map_err(|_| format!("{host:?} is not an address"))?;
            if !address_allowed(ip) {
                return Err(format!("{ip} is not a car's address"));
            }
            let port = match req.get("port") {
                None | Some(Value::Null) => opts.diag_port,
                Some(p) => port_of(p).ok_or_else(|| format!("port {p} is not one of the car's"))?,
            };
            if port != opts.diag_port && port != opts.control_port {
                return Err(format!("port {port} is not one of the car's"));
            }
            *car = None;
            status.lock().map(|mut s| s.connections.remove(&id)).ok();
            let answered = status.lock().ok().and_then(|s| s.cars.get(&ip).copied());
            let via = net::way_to(ip, answered, &net::interfaces().await);
            let stream = tokio::time::timeout(Duration::from_millis(CONNECT_MS), async {
                match via {
                    Some(i) => i.connect((ip, port).into()).await,
                    None => TcpStream::connect((ip, port)).await,
                }
            })
            .await
            .map_err(|_| format!("{ip}:{port} did not answer"))?
            .map_err(|e| format!("{ip}:{port}: {e}"))?;
            stream.set_nodelay(true).ok();
            let (mut read, mut write) = stream.into_split();
            let (send, mut queue) = mpsc::unbounded_channel::<Vec<u8>>();
            let failed = out.clone();
            let writer = tokio::spawn(async move {
                while let Some(bytes) = queue.recv().await {
                    if let Err(e) = write.write_all(&bytes).await {
                        let _ = failed.send(Message::Text(
                            json!({ "event": "writeFailed", "error": e.to_string() })
                                .to_string()
                                .into(),
                        ));
                    }
                }
            });
            let (to_tab, st) = (out.clone(), status.clone());
            let reader = tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                loop {
                    match read.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if to_tab
                                .send(Message::Binary(buf[..n].to_vec().into()))
                                .is_err()
                            {
                                return;
                            }
                        }
                    }
                }
                let _ = to_tab.send(Message::Text(
                    json!({ "event": "closed" }).to_string().into(),
                ));
                if let Ok(mut s) = st.lock() {
                    s.connections.remove(&id);
                    s.note(format!("the car at {ip}:{port} closed the connection"));
                }
            });
            *car = Some(Car {
                send,
                write: writer,
                read: reader,
            });
            if let Ok(mut s) = status.lock() {
                s.connections.insert(id, format!("{ip}:{port}"));
                s.note(format!("connected to the car at {ip}:{port}"));
            }
            Ok(json!({ "ok": true }))
        }
        "disconnect" => {
            *car = None;
            if let Ok(mut s) = status.lock() {
                if s.connections.remove(&id).is_some() {
                    s.note("disconnected from the car");
                }
            }
            Ok(json!({ "ok": true }))
        }
        "psdzStatus" => Ok(psdz_state(opts)),
        "psdzStart" => {
            if let Some(engine) = opts.psdz.clone() {
                tokio::spawn(async move { engine.ready().await });
            }
            Ok(psdz_state(opts))
        }
        other => Err(format!("unknown op {other}")),
    }
}

/// The engine's state as a call answer.
fn psdz_state(opts: &Options) -> Value {
    let state = opts.psdz.as_ref().map(|e| e.state()).unwrap_or_default();
    let mut v = state.event();
    v.as_object_mut().map(|o| o.remove("event"));
    v["ok"] = json!(true);
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder's lock goes to one holder at a time, and is free again after it.
    #[test]
    fn one_gateway_holds_a_folder() {
        let home = std::env::temp_dir().join(format!("bmweb-lock-test-{}", std::process::id()));
        let first = instance_lock(&home).unwrap();
        assert!(first.is_some());
        assert!(instance_lock(&home).unwrap().is_none());
        drop(first);
        assert!(instance_lock(&home).unwrap().is_some());
        std::fs::remove_dir_all(&home).unwrap();
    }

    /// An event that repeats takes one line with a count.
    #[test]
    fn a_repeated_event_counts_up_on_one_line() {
        let mut s = Status::default();
        for line in ["a", "b", "b", "b", "a"] {
            s.note(line);
        }
        assert_eq!(s.log, ["a", "b (3 times)", "a"]);
    }

    #[test]
    fn only_local_networks_are_allowed() {
        for ok in [
            "169.254.10.2",
            "192.168.0.10",
            "10.0.0.1",
            "172.16.5.5",
            "127.0.0.1",
        ] {
            assert!(address_allowed(ok.parse().unwrap()), "{ok}");
        }
        for no in ["8.8.8.8", "172.32.0.1", "1.1.1.1", "::1"] {
            assert!(!address_allowed(no.parse().unwrap()), "{no}");
        }
    }

    /// Only BMWeb's site and copies served from this machine may connect.
    #[test]
    fn only_bmweb_pages_are_allowed() {
        for ok in [
            "https://bmweb.danner.ink",
            "http://localhost",
            "http://localhost:8080",
            "http://127.0.0.1:5173",
        ] {
            assert!(origin_allowed(ok), "{ok}");
        }
        for no in [
            "https://example.com",
            "http://bmweb.danner.ink",
            "https://bmweb.danner.ink.example.com",
            "https://bmweb.danner.ink:444",
            "https://localhost",
            "http://localhost.example.com",
            "http://localhost:",
            "http://localhost:99999",
            "http://example.com:80@localhost",
            "http://127.0.0.2",
            "null",
            "file://",
            "",
        ] {
            assert!(!origin_allowed(no), "{no}");
        }
    }

    /// A port number past 65535 is not folded onto a real port.
    #[test]
    fn a_port_out_of_range_is_no_port() {
        assert_eq!(port_of(&json!(6801)), Some(6801));
        assert_eq!(port_of(&json!(65536 + 6801)), None);
        assert_eq!(port_of(&json!(-1)), None);
        assert_eq!(port_of(&json!("6801")), None);
    }

    #[test]
    fn identity_reads_the_vin() {
        let mut answer = vec![0, 0, 0, 0x32, 0, 0x11];
        answer.extend_from_slice(b"DIAGADR10BMWMAC001A37B8A3FFBMWVINWBA3A5C50DF123456");
        assert_eq!(
            identity(&answer),
            Some((
                "10".into(),
                "001A37B8A3FF".into(),
                "WBA3A5C50DF123456".into()
            ))
        );
        assert_eq!(identity(&[0, 0, 0]), None);
        assert_eq!(identity(b"\0\0\0\0\0\x11nothing here"), None);
    }
}
