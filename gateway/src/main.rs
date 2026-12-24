//! The BMWeb gateway program: serves the car's Ethernet port to BMWeb in a
//! small window that shows it is running, and hosts the programming engine.
//! Closing the window stops both, as does quitting or a signal to end.
//!
//! - One gateway runs per folder ([`home`]); a second one closes at once.
//!
//!   bmweb-gateway [--listen HOST:PORT] [--headless]

// On Windows a window program: no console window opens beside it.
#![cfg_attr(windows, windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bmweb_gateway::psdz::{home, installed, Engine, State};
use bmweb_gateway::psdzdata::{downloaded_size, remove_downloaded};
use bmweb_gateway::setup::{adopt, Installer, Step, DOWNLOAD_MB};
use bmweb_gateway::update::{Phase, Updater, VERSION};
use bmweb_gateway::{instance_lock, run, Options, Shared, Status, DEFAULT_LISTEN};
use eframe::egui;

mod appicon;
mod icon;
mod theme;

use theme::{card, AMBER, GREEN, OFF, RED};

/// How often the window redraws from the status, ms.
const REDRAW_MS: u64 = 500;
/// How often the window counts the downloaded files again, ms.
const COUNT_MS: u64 = 3000;

/// Where the window's settings are kept.
fn settings_file() -> PathBuf {
    home().join("settings.json")
}

/// What the window lets the user set, kept in the settings file.
#[derive(Clone, Copy)]
struct Settings {
    /// keep downloaded programming files after the gateway closes
    keep: bool,
    /// the port BMWeb connects to, when not the default
    port: Option<u16>,
    /// check for updates by itself
    auto_update: bool,
}

fn load_settings() -> Settings {
    let v = std::fs::read_to_string(settings_file())
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .unwrap_or_default();
    Settings {
        keep: v
            .get("keepFiles")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true),
        port: v
            .get("port")
            .and_then(serde_json::Value::as_u64)
            .and_then(|p| u16::try_from(p).ok()),
        auto_update: v
            .get("autoUpdate")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true),
    }
}

fn save_settings(settings: Settings) {
    let at = settings_file();
    if let Some(dir) = at.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let mut v =
        serde_json::json!({ "keepFiles": settings.keep, "autoUpdate": settings.auto_update });
    if let Some(port) = settings.port {
        v["port"] = port.into();
    }
    let _ = std::fs::write(at, v.to_string());
}

/// A port number BMWeb can connect to, from what was typed.
fn port_from(text: &str) -> Option<u16> {
    text.trim().parse::<u16>().ok().filter(|p| *p >= 1024)
}

/// Shows a folder in the system's file manager.
fn open_folder(dir: &Path) {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    let _ = std::process::Command::new(program).arg(dir).spawn();
}

/// Shows a file selected in the system's file manager.
fn show_file(file: &Path) {
    if cfg!(target_os = "macos") {
        let _ = std::process::Command::new("open")
            .arg("-R")
            .arg(file)
            .spawn();
    } else if let Some(dir) = file.parent() {
        open_folder(dir);
    }
}

/// Deletes the downloaded programming files unless they are to be kept.
fn tidy(data: Option<&Path>, keep: bool) {
    if let (Some(dir), false) = (data, keep) {
        let (files, bytes) = remove_downloaded(dir);
        if files > 0 {
            eprintln!(
                "removed {files} downloaded programming files ({} MB)",
                bytes >> 20
            );
        }
    }
}

/// What ends with the gateway: the engine, and downloads not to be kept.
struct Closing {
    engine: Arc<Engine>,
    keep: Arc<AtomicBool>,
    /// whether this gateway holds its folder's lock, so the files are its own
    owner: bool,
    done: tokio::sync::Mutex<bool>,
}

impl Closing {
    /// Stops the engine and tidies up, once; a second caller waits for the first.
    async fn close(&self) {
        let mut done = self.done.lock().await;
        if *done {
            return;
        }
        self.engine.stop().await;
        if self.owner {
            tidy(
                self.engine.data_dir().as_deref(),
                self.keep.load(Ordering::Relaxed),
            );
        }
        *done = true;
    }
}

/// Waits until the system asks the program to end.
async fn asked_to_end() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let kinds = [
            SignalKind::terminate(),
            SignalKind::interrupt(),
            SignalKind::hangup(),
        ];
        let mut signals: Vec<_> = kinds.into_iter().filter_map(|k| signal(k).ok()).collect();
        if signals.is_empty() {
            return std::future::pending().await;
        }
        let any = signals.iter_mut().map(|s| Box::pin(s.recv()));
        futures_util::future::select_all(any).await;
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

/// Tells the user another gateway already runs, then exits.
fn already_running() -> ! {
    let text = "BMWeb gateway is already running. This second one closes.";
    eprintln!("{text}");
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION, MB_OK};
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (text, title) = (wide(text), wide("BMWeb gateway"));
        // SAFETY: both strings end in a zero and outlive the call; no owner window.
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONINFORMATION,
            );
        }
    }
    std::process::exit(1)
}

/// Starts the installed program with this run's arguments, then exits.
fn start_again(program: Option<&Path>) -> ! {
    if let Some(program) = program {
        let started = std::process::Command::new(program)
            .args(std::env::args_os().skip(1))
            .spawn();
        if let Err(e) = started {
            eprintln!("the updated gateway did not start ({e}); start it again by hand");
            std::process::exit(1);
        }
    }
    std::process::exit(0)
}

fn usage() -> ! {
    eprintln!(
        "usage: bmweb-gateway [--listen HOST:PORT] [--headless]\n\
         \n\
         Serves the car's Ethernet port (ENET cable) to BMWeb in the browser.\n\
         --listen    where BMWeb connects (default {DEFAULT_LISTEN}; 0.0.0.0:PORT serves the LAN)\n\
         --headless  no window: events go to the terminal; the first run downloads\n\
                     what the gateway needs (about {DOWNLOAD_MB} MB)"
    );
    std::process::exit(2)
}

/// Sends messages to the terminal the program was started from, if any.
#[cfg(windows)]
fn use_parent_terminal() {
    use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
    // SAFETY: takes no pointers; fails harmlessly without a parent terminal.
    unsafe {
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

fn main() {
    #[cfg(windows)]
    use_parent_terminal();
    let mut opts = Options::default();
    let mut headless = false;
    let mut settings = load_settings();
    let mut listen_given = false;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--listen" | "-l" => {
                let v = args.next().unwrap_or_else(|| usage());
                opts.listen = v.parse().unwrap_or_else(|_| {
                    eprintln!("--listen {v}: expected HOST:PORT, e.g. {DEFAULT_LISTEN}");
                    std::process::exit(2)
                });
                listen_given = true;
            }
            "--headless" => headless = true,
            _ => usage(),
        }
    }
    // one gateway per folder: a second one would clear away the first one's files
    let lock = match instance_lock(&home()) {
        Ok(Some(lock)) => Some(lock),
        Ok(None) => already_running(),
        Err(e) => {
            eprintln!("the gateway's folder cannot be locked ({e}): nothing in it is tidied up");
            None
        }
    };
    let status: Shared = Arc::new(Mutex::new(Status {
        echo: headless,
        ..Status::default()
    }));
    if lock.is_some() {
        // a setup an earlier version finished, found whole
        adopt(&installed());
    }
    let engine = Engine::from_env(status.clone());
    opts.psdz = Some(engine.clone());
    let installer = Installer::new(status.clone(), engine.clone());
    // the port set in the window is used unless the command line names an address
    if let (false, Some(port)) = (listen_given, settings.port) {
        opts.listen.set_port(port);
    } else {
        settings.port = None;
    }
    let keep = Arc::new(AtomicBool::new(settings.keep));
    let closing = Arc::new(Closing {
        engine: engine.clone(),
        keep: keep.clone(),
        owner: lock.is_some(),
        done: tokio::sync::Mutex::new(false),
    });
    if closing.owner {
        // files left by a run that could not tidy up
        tidy(engine.data_dir().as_deref(), keep.load(Ordering::Relaxed));
    }
    let runtime = tokio::runtime::Runtime::new().expect("the async runtime starts");
    if headless {
        runtime.block_on(async {
            // the first-time setup comes before serving
            if installer.needed() {
                installer.run().await;
                if let Step::Failed(why) = installer.step() {
                    eprintln!("the first-time setup failed ({why}); start again to retry");
                    std::process::exit(1);
                }
            }
            tokio::select! {
                _ = run(opts, status.clone()) => {}
                _ = asked_to_end() => {}
            }
            closing.close().await;
        });
        std::process::exit(1);
    }
    // a signal to end closes the gateway as the window does
    runtime.spawn({
        let closing = closing.clone();
        async move {
            asked_to_end().await;
            closing.close().await;
            std::process::exit(1);
        }
    });
    let serving = runtime.spawn(run(opts.clone(), status.clone()));
    let updater = Updater::new(status.clone(), Some(engine.clone()), settings.auto_update);
    runtime.spawn(updater.clone().run());
    let restart = Arc::new(AtomicBool::new(false));
    let window = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("BMWeb gateway")
            .with_inner_size([400.0, 420.0])
            .with_min_inner_size([320.0, 300.0])
            .with_icon(icon_data(false))
            // the window is one surface; on macOS its buttons sit over it
            .with_fullsize_content_view(true)
            .with_titlebar_shown(false)
            .with_title_shown(false),
        ..Default::default()
    };
    let shown = eframe::run_native(
        "BMWeb gateway",
        window,
        Box::new({
            let (engine, keep) = (engine.clone(), keep.clone());
            let (updater, restart) = (updater.clone(), restart.clone());
            let closing = closing.clone();
            let tasks = runtime.handle().clone();
            move |made| {
                theme::apply(&made.egui_ctx);
                Ok(Box::new(Window {
                    port_text: opts.listen.port().to_string(),
                    port_note: String::new(),
                    tab: Tab::Status,
                    settings,
                    opts,
                    tasks,
                    serving,
                    status,
                    stored: (0, 0),
                    counted: Instant::now() - Duration::from_millis(COUNT_MS + 1),
                    data: None,
                    engine,
                    installer,
                    keep,
                    closing,
                    updater,
                    restart,
                    icon: None,
                    dock: false,
                }))
            }
        }),
    );
    runtime.block_on(closing.close());
    if restart.load(Ordering::SeqCst) {
        // the port must be free before the new program binds it
        runtime.shutdown_timeout(Duration::from_secs(5));
        // and the folder free before it looks for another gateway
        drop(lock);
        start_again(updater.program());
    }
    if let Err(e) = shown {
        eprintln!("the window could not open ({e}); run with --headless");
        std::process::exit(1);
    }
}

/// One status line: what it is for and a mark for its state; a caution or
/// failure is also put in words.
fn light(ui: &mut egui::Ui, colour: egui::Color32, name: &str, state: &str) {
    ui.horizontal(|ui| {
        ui.label(theme::name(name));
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            theme::mark(ui, colour).on_hover_text(state);
            if colour == AMBER || colour == RED {
                ui.add(egui::Label::new(egui::RichText::new(state).weak()).truncate());
            }
        });
    });
}

/// Whether BMWeb is connected: the gateway serves and a tab is open.
fn connected(s: &Status) -> bool {
    s.listening.is_some() && s.error.is_none() && s.clients > 0
}

/// The badged icon for a state, as the toolkit takes it.
fn icon_data(connected: bool) -> egui::IconData {
    egui::IconData {
        rgba: icon::badged(connected),
        width: icon::SIZE as u32,
        height: icon::SIZE as u32,
    }
}

/// The window: whether it runs, who is connected, and what happened.
struct Window {
    status: Shared,
    /// the folder programming data is kept in, once the engine is installed
    data: Option<PathBuf>,
    engine: Arc<Engine>,
    /// the first-time setup of the programming engine
    installer: Arc<Installer>,
    /// keep downloaded files after closing
    keep: Arc<AtomicBool>,
    /// what ends with the window
    closing: Arc<Closing>,
    /// downloaded files there now, and their bytes
    stored: (usize, u64),
    counted: Instant,
    settings: Settings,
    /// how the gateway serves now
    opts: Options,
    tasks: tokio::runtime::Handle,
    /// the task serving BMWeb
    serving: tokio::task::JoinHandle<()>,
    /// the port as typed in the settings, and what came of applying it
    port_text: String,
    port_note: String,
    /// the page shown
    tab: Tab,
    updater: Arc<Updater>,
    /// set when the window closes to start the updated program
    restart: Arc<AtomicBool>,
    /// the badged icon in the header, and the state it shows
    icon: Option<(bool, egui::TextureHandle)>,
    /// the state the Dock or taskbar icon shows; it starts as not connected
    dock: bool,
}

/// The window's pages.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Tab {
    Status,
    Settings,
}

impl Window {
    /// Serves on another port from now on, and remembers it.
    fn serve_on(&mut self, port: u16) {
        self.serving.abort();
        self.opts.listen.set_port(port);
        if let Ok(mut s) = self.status.lock() {
            s.listening = None;
            s.error = None;
            s.note(format!("serving on port {port} from now on"));
        }
        self.serving = self
            .tasks
            .spawn(run(self.opts.clone(), self.status.clone()));
        self.settings.port = Some(port);
        save_settings(self.settings);
    }
}

impl eframe::App for Window {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        ctx.request_repaint_after(Duration::from_millis(REDRAW_MS));
        if self.counted.elapsed() > Duration::from_millis(COUNT_MS) {
            self.counted = Instant::now();
            self.data = self.engine.data_dir();
            self.stored = self
                .data
                .as_deref()
                .map(downloaded_size)
                .unwrap_or_default();
        }
        // a port to move to, chosen in the settings
        let mut move_to = None;
        let update = self.updater.phase();
        // read before the status is locked below: it locks the status itself
        let busy = self.updater.busy();
        let setup = self.installer.step();
        if matches!(setup, Step::Working { .. }) {
            ctx.request_repaint_after(Duration::from_millis(100));
        }
        let offer = self.installer.needed();
        let now = self.status.lock().map(|s| connected(&s)).unwrap_or(false);
        // the icons change only when the state does
        if self.icon.as_ref().is_none_or(|(shown, _)| *shown != now) {
            let data = icon_data(now);
            let image =
                egui::ColorImage::from_rgba_unmultiplied([icon::SIZE, icon::SIZE], &data.rgba);
            let texture = ctx.load_texture("icon", image, egui::TextureOptions::LINEAR);
            if self.dock != now {
                appicon::show(frame, &data.rgba);
                ctx.send_viewport_cmd(egui::ViewportCommand::Icon(Some(Arc::new(data))));
                self.dock = now;
            }
            self.icon = Some((now, texture));
        }
        let icon = self.icon.as_ref().map(|(_, t)| t.clone());
        let page = egui::Frame::new()
            .fill(theme::BG)
            .inner_margin(egui::Margin {
                top: theme::TITLE_BAR,
                ..egui::Margin::same(theme::MARGIN)
            });
        egui::CentralPanel::default().frame(page).show(ctx, |ui| {
            let Ok(s) = self.status.lock() else { return };
            // the three things the gateway links: BMWeb, the car, the programming engine
            let (title, problem) = match (&s.error, s.listening) {
                (Some(e), _) => ("Stopped", e.clone()),
                (None, Some(_)) => ("Running", String::new()),
                _ => ("Starting", String::new()),
            };
            ui.horizontal(|ui| {
                ui.heading("BMWeb gateway");
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    let state = if now { "BMWeb connected" } else { "BMWeb not connected" };
                    if let Some(icon) = &icon {
                        ui.add(egui::Image::new((icon.id(), egui::vec2(36.0, 36.0))))
                            .on_hover_text(format!("{title}, {state}"));
                    }
                });
            });
            if !problem.is_empty() {
                ui.colored_label(RED, problem);
            }
            // the first-time setup comes before everything else
            if offer || matches!(setup, Step::Working { .. }) {
                theme::rule(ui);
                ui.label(theme::name("First-time setup"));
                match &setup {
                    Step::Working { what, done, total } => {
                        let part = if *total > 0 {
                            *done as f32 / *total as f32
                        } else {
                            0.0
                        };
                        ui.weak(format!(
                            "{what}: {} of {} MB",
                            done >> 20,
                            (total >> 20).max(1)
                        ));
                        theme::progress(ui, part);
                        ui.weak("Keep this window open until it finishes.");
                    }
                    _ => {
                        let about = format!(
                            "The gateway needs a one-time download of about {DOWNLOAD_MB} MB \
                             before it can be used: a Java runtime, the programming engine \
                             and its base data."
                        );
                        ui.add(egui::Label::new(egui::RichText::new(about).weak()).wrap());
                        if let Step::Failed(why) = &setup {
                            ui.add(egui::Label::new(egui::RichText::new(why).color(RED)).wrap());
                        }
                        let again = matches!(setup, Step::Failed(_));
                        let label = if again { "Try again" } else { "Download" };
                        if ui.button(label).clicked() {
                            let installer = self.installer.clone();
                            self.tasks.spawn(async move { installer.run().await });
                        }
                    }
                }
                return;
            }
            theme::tabs(
                ui,
                &mut self.tab,
                &[(Tab::Status, "Status"), (Tab::Settings, "Settings")],
            );
            if self.tab == Tab::Settings {
                card(ui, |ui| {
                    ui.label(theme::name("Connection"));
                    ui.weak(match s.listening {
                        Some(at) => format!("BMWeb connects at {at}"),
                        None => "Not serving".to_string(),
                    });
                    ui.horizontal(|ui| {
                        ui.label("Port");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.port_text)
.desired_width(64.0)
.margin(egui::Margin::symmetric(6, 6)),
                        );
                        if ui.button("Apply").clicked() {
                            match port_from(&self.port_text) {
                                Some(port) if port == self.opts.listen.port() => {
                                    self.port_note = format!("Already on port {port}.");
                                }
                                Some(port) => {
                                    move_to = Some(port);
                                    self.port_note =
                                        format!("Now on port {port}. Set the same port in BMWeb.");
                                }
                                None => {
                                    self.port_note = "Enter a port from 1024 to 65535.".into()
                                }
                            }
                        }
                    });
                    if !self.port_note.is_empty() {
                        ui.weak(&self.port_note);
                    }
                });
                theme::rule(ui);
                card(ui, |ui| {
                    ui.label(theme::name("Updates"));
                    ui.weak(format!("Version {VERSION}"));
                    ui.add(egui::Label::new(egui::RichText::new(update.line()).weak()).wrap());
                    ui.horizontal(|ui| {
                        let working = matches!(update, Phase::Checking | Phase::Downloading(_));
                        if ui
                            .add_enabled(!working, egui::Button::new("Check for updates"))
                            .clicked()
                        {
                            self.updater.check_now();
                        }
                        if let Phase::Installed(_) = update {
                            if ui
                                .add_enabled(!busy, egui::Button::new("Restart now"))
                                .on_disabled_hover_text(
                                    "Waits until no tab is connected and programming is idle.",
                                )
                                .clicked()
                            {
                                self.restart.store(true, Ordering::SeqCst);
                                ctx.send_viewport_cmd(egui::ViewportCommand::Close);
                            }
                        }
                        if let Phase::Downloaded(_, at) = &update {
                            if ui.button("Show file").clicked() {
                                show_file(at);
                            }
                        }
                    });
                    if theme::check(ui, &mut self.settings.auto_update, "Check automatically")
                        .on_hover_text("Checks at start and then once a day.")
                        .changed()
                    {
                        self.updater.set_auto(self.settings.auto_update);
                        save_settings(self.settings);
                    }
                });
                return;
            }
            card(ui, |ui| {
                light(
                    ui,
                    if s.clients > 0 { GREEN } else { OFF },
                    "BMWeb",
                    &match s.clients {
                        0 => "Not connected".to_string(),
                        1 => "Connected".to_string(),
                        n => format!("Connected ({n} tabs)"),
                    },
                );
                theme::rule(ui);
                let car = !s.connections.is_empty();
                light(
                    ui,
                    if car { GREEN } else { OFF },
                    "Car",
                    if car { "Connected" } else { "Not connected" },
                );
                theme::rule(ui);
                let (colour, text) = match &s.psdz {
                    State::NotInstalled(why) => (OFF, format!("Not installed ({why})")),
                    // installed and waiting: the engine starts when BMWeb first needs it
                    State::Idle => (GREEN, "Ready".to_string()),
                    State::Starting => (AMBER, "Starting...".to_string()),
                    State::Ready => (GREEN, "Connected".to_string()),
                    State::Failed(e) => (RED, format!("Failed ({e})")),
                };
                light(ui, colour, "Programming", &text);
            });
            theme::rule(ui);
            if let Some(dir) = &self.data {
                card(ui, |ui| {
                    ui.horizontal(|ui| {
                        let (files, bytes) = self.stored;
                        ui.vertical(|ui| {
                            ui.label(theme::name("Downloaded files"));
                            ui.weak(format!(
                                "{files} files, {:.1} MB",
                                bytes as f64 / (1 << 20) as f64
                            ));
                        });
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if ui.button("Open folder").clicked() {
                                open_folder(dir);
                            }
                        });
                    });
                    let mut keep = self.keep.load(Ordering::Relaxed);
                    if theme::check(ui, &mut keep, "Keep them after closing")
                        .on_hover_text("Off: files downloaded for programming are deleted when the gateway closes.")
                        .changed()
                    {
                        self.keep.store(keep, Ordering::Relaxed);
                        self.settings.keep = keep;
                        save_settings(self.settings);
                    }
                });
            }
            if self.data.is_some() {
                theme::rule(ui);
            }
            if update.announce() {
                ui.colored_label(AMBER, update.line());
            }
            ui.weak("Keep this window open while BMWeb uses the cable.");
            egui::CollapsingHeader::new("Activity").show(ui, |ui| {
                egui::ScrollArea::vertical()
                    .stick_to_bottom(true)
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        for line in &s.log {
                            ui.small(line);
                        }
                    });
            });
        });
        if let Some(port) = move_to {
            self.serve_on(port);
        }
    }

    /// Runs when the window ends. On macOS, quitting the app ends the
    /// program here, without returning from the window.
    fn on_exit(&mut self, _gl: Option<&eframe::glow::Context>) {
        self.tasks.block_on(self.closing.close());
    }
}
