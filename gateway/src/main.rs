//! The BMWeb gateway program: serves the car's Ethernet port to BMWeb in a
//! small window that shows it is running, and hosts the programming engine.
//! Closing the window stops both.
//!
//!   bmweb-gateway [--listen HOST:PORT] [--headless]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bmweb_gateway::psdz::{home, Engine, State};
use bmweb_gateway::psdzdata::{downloaded_size, remove_downloaded};
use bmweb_gateway::update::{Phase, Updater, VERSION};
use bmweb_gateway::{run, Options, Shared, Status, DEFAULT_LISTEN};
use eframe::egui;

mod icon;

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
         --headless  no window: events go to the terminal"
    );
    std::process::exit(2)
}

fn main() {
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
    let status: Shared = Arc::new(Mutex::new(Status {
        echo: headless,
        ..Status::default()
    }));
    let engine = Engine::from_env(status.clone());
    opts.psdz = Some(engine.clone());
    let data = engine.data_dir();
    // the port set in the window is used unless the command line names an address
    if let (false, Some(port)) = (listen_given, settings.port) {
        opts.listen.set_port(port);
    } else {
        settings.port = None;
    }
    let keep = Arc::new(AtomicBool::new(settings.keep));
    // files left by a run that could not tidy up
    tidy(data.as_deref(), keep.load(Ordering::Relaxed));
    let runtime = tokio::runtime::Runtime::new().expect("the async runtime starts");
    if headless {
        runtime.block_on(async {
            tokio::select! {
                _ = run(opts, status.clone()) => {}
                _ = tokio::signal::ctrl_c() => {}
            }
            engine.stop().await;
        });
        tidy(data.as_deref(), keep.load(Ordering::Relaxed));
        std::process::exit(1);
    }
    let serving = runtime.spawn(run(opts.clone(), status.clone()));
    let updater = Updater::new(status.clone(), Some(engine.clone()), settings.auto_update);
    runtime.spawn(updater.clone().run());
    let restart = Arc::new(AtomicBool::new(false));
    let window = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("BMWeb gateway")
            .with_inner_size([400.0, 380.0])
            .with_min_inner_size([320.0, 300.0])
            .with_icon(egui::IconData {
                rgba: icon::cable(),
                width: icon::SIZE as u32,
                height: icon::SIZE as u32,
            }),
        ..Default::default()
    };
    let shown = eframe::run_native(
        "BMWeb gateway",
        window,
        Box::new({
            let (data, keep) = (data.clone(), keep.clone());
            let (updater, restart) = (updater.clone(), restart.clone());
            let tasks = runtime.handle().clone();
            move |_| {
                Ok(Box::new(Window {
                    port_text: opts.listen.port().to_string(),
                    port_note: String::new(),
                    tab: Tab::Status,
                    settings,
                    opts,
                    tasks,
                    serving,
                    status,
                    stored: data.as_deref().map(downloaded_size).unwrap_or_default(),
                    counted: Instant::now(),
                    data,
                    keep,
                    updater,
                    restart,
                    icon: None,
                }))
            }
        }),
    );
    runtime.block_on(engine.stop());
    tidy(data.as_deref(), keep.load(Ordering::Relaxed));
    if restart.load(Ordering::SeqCst) {
        // the port must be free before the new program binds it
        runtime.shutdown_timeout(Duration::from_secs(5));
        start_again(updater.program());
    }
    if let Err(e) = shown {
        eprintln!("the window could not open ({e}); run with --headless");
        std::process::exit(1);
    }
}

const GREEN: egui::Color32 = egui::Color32::from_rgb(60, 180, 90);
const AMBER: egui::Color32 = egui::Color32::from_rgb(230, 165, 40);
const RED: egui::Color32 = egui::Color32::from_rgb(220, 60, 60);
const GREY: egui::Color32 = egui::Color32::from_rgb(130, 130, 130);

/// A rounded box that groups related lines.
fn card(ui: &mut egui::Ui, inside: impl FnOnce(&mut egui::Ui)) {
    egui::Frame::group(ui.style())
        .corner_radius(8.0)
        .inner_margin(10.0)
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            inside(ui);
        });
}

/// A coloured dot: the state of what the text beside it names.
fn dot(ui: &mut egui::Ui, colour: egui::Color32) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(12.0, 12.0), egui::Sense::hover());
    ui.painter().circle_filled(rect.center(), 5.0, colour);
}

/// One status line: a light, what it is for, and its state in words.
fn light(ui: &mut egui::Ui, colour: egui::Color32, name: &str, state: &str) {
    ui.horizontal(|ui| {
        dot(ui, colour);
        ui.strong(name);
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            ui.add(egui::Label::new(egui::RichText::new(state).weak()).truncate());
        });
    });
}

/// The program's icon with a badge: a green tick when BMWeb is connected,
/// else a grey circle with a dash.
fn badge(ui: &mut egui::Ui, icon: &egui::TextureHandle, connected: bool) -> egui::Response {
    let (rect, response) = ui.allocate_exact_size(egui::vec2(36.0, 36.0), egui::Sense::hover());
    let p = ui.painter();
    p.image(
        icon.id(),
        rect,
        egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)),
        egui::Color32::WHITE,
    );
    let c = rect.right_bottom() - egui::vec2(7.0, 7.0);
    p.circle(
        c,
        7.0,
        if connected { GREEN } else { GREY },
        egui::Stroke::new(1.5, ui.visuals().panel_fill),
    );
    let white = egui::Stroke::new(2.0, egui::Color32::WHITE);
    if connected {
        p.line_segment(
            [c + egui::vec2(-3.5, 0.0), c + egui::vec2(-1.0, 2.5)],
            white,
        );
        p.line_segment(
            [c + egui::vec2(-1.0, 2.5), c + egui::vec2(3.5, -2.5)],
            white,
        );
    } else {
        p.line_segment([c + egui::vec2(-3.5, 0.0), c + egui::vec2(3.5, 0.0)], white);
    }
    response
}

/// The window: whether it runs, who is connected, and what happened.
struct Window {
    status: Shared,
    /// the folder programming data is kept in
    data: Option<PathBuf>,
    /// keep downloaded files after closing
    keep: Arc<AtomicBool>,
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
    /// the program's icon, made on the first frame
    icon: Option<egui::TextureHandle>,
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
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        ctx.request_repaint_after(Duration::from_millis(REDRAW_MS));
        if self.counted.elapsed() > Duration::from_millis(COUNT_MS) {
            self.counted = Instant::now();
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
        let icon = self
            .icon
            .get_or_insert_with(|| {
                let image = egui::ColorImage::from_rgba_unmultiplied(
                    [icon::SIZE, icon::SIZE],
                    &icon::cable(),
                );
                ctx.load_texture("icon", image, egui::TextureOptions::LINEAR)
            })
            .clone();
        egui::CentralPanel::default().show(ctx, |ui| {
            let Ok(s) = self.status.lock() else { return };
            ui.spacing_mut().item_spacing.y = 8.0;
            // the three things the gateway links: BMWeb, the car, the programming engine
            let (title, problem) = match (&s.error, s.listening) {
                (Some(e), _) => ("Stopped", e.clone()),
                (None, Some(_)) => ("Running", String::new()),
                _ => ("Starting", String::new()),
            };
            let connected = s.listening.is_some() && s.error.is_none() && s.clients > 0;
            ui.horizontal(|ui| {
                ui.heading("BMWeb gateway");
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    let state = if connected { "BMWeb connected" } else { "BMWeb not connected" };
                    badge(ui, &icon, connected).on_hover_text(format!("{title}, {state}"));
                });
            });
            if !problem.is_empty() {
                ui.colored_label(RED, problem);
            }
            ui.horizontal(|ui| {
                ui.selectable_value(&mut self.tab, Tab::Status, "Status");
                ui.selectable_value(&mut self.tab, Tab::Settings, "Settings");
            });
            if self.tab == Tab::Settings {
                card(ui, |ui| {
                    ui.strong("Connection");
                    ui.weak(match s.listening {
                        Some(at) => format!("BMWeb connects at {at}"),
                        None => "Not serving".to_string(),
                    });
                    ui.horizontal(|ui| {
                        ui.label("Port");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.port_text).desired_width(64.0),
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
                card(ui, |ui| {
                    ui.strong("Updates");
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
                    if ui
                        .checkbox(&mut self.settings.auto_update, "Check automatically")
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
                    if s.clients > 0 { GREEN } else { GREY },
                    "BMWeb",
                    &match s.clients {
                        0 => "Not connected".to_string(),
                        1 => "Connected".to_string(),
                        n => format!("Connected ({n} tabs)"),
                    },
                );
                let car = !s.connections.is_empty();
                light(
                    ui,
                    if car { GREEN } else { GREY },
                    "Car",
                    if car { "Connected" } else { "Not connected" },
                );
                let (colour, text) = match &s.psdz {
                    State::NotInstalled(why) => (GREY, format!("Not installed ({why})")),
                    // installed and waiting: the engine starts when BMWeb first needs it
                    State::Idle => (GREEN, "Ready".to_string()),
                    State::Starting => (AMBER, "Starting...".to_string()),
                    State::Ready => (GREEN, "Connected".to_string()),
                    State::Failed(e) => (RED, format!("Failed ({e})")),
                };
                light(ui, colour, "Programming", &text);
            });
            if let Some(dir) = &self.data {
                card(ui, |ui| {
                    ui.horizontal(|ui| {
                        let (files, bytes) = self.stored;
                        ui.vertical(|ui| {
                            ui.strong("Downloaded files");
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
                    if ui
                        .checkbox(&mut keep, "Keep them after closing")
                        .on_hover_text("Off: files downloaded for programming are deleted when the gateway closes.")
                        .changed()
                    {
                        self.keep.store(keep, Ordering::Relaxed);
                        self.settings.keep = keep;
                        save_settings(self.settings);
                    }
                });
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
}
