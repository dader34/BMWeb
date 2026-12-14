//! The BMWeb gateway program: serves the car's Ethernet port to BMWeb in a
//! small window that shows it is running. Closing the window stops it.
//!
//!   bmweb-gateway [--listen HOST:PORT] [--headless]

use std::sync::{Arc, Mutex};
use std::time::Duration;

use bmweb_gateway::{run, Options, Shared, Status, DEFAULT_LISTEN};
use eframe::egui;

mod icon;

/// How often the window redraws from the status, ms.
const REDRAW_MS: u64 = 500;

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
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--listen" | "-l" => {
                let v = args.next().unwrap_or_else(|| usage());
                opts.listen = v.parse().unwrap_or_else(|_| {
                    eprintln!("--listen {v}: expected HOST:PORT, e.g. {DEFAULT_LISTEN}");
                    std::process::exit(2)
                });
            }
            "--headless" => headless = true,
            _ => usage(),
        }
    }
    let status: Shared = Arc::new(Mutex::new(Status {
        echo: headless,
        ..Status::default()
    }));
    let runtime = tokio::runtime::Runtime::new().expect("the async runtime starts");
    if headless {
        runtime.block_on(run(opts, status.clone()));
        std::process::exit(1);
    }
    runtime.spawn(run(opts, status.clone()));
    let window = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("BMWeb gateway")
            .with_inner_size([420.0, 260.0])
            .with_min_inner_size([320.0, 180.0])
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
        Box::new(|_| Ok(Box::new(Window { status }))),
    );
    if let Err(e) = shown {
        eprintln!("the window could not open ({e}); run with --headless");
        std::process::exit(1);
    }
}

/// The window: whether it runs, who is connected, and what happened.
struct Window {
    status: Shared,
}

impl eframe::App for Window {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        ctx.request_repaint_after(Duration::from_millis(REDRAW_MS));
        egui::CentralPanel::default().show(ctx, |ui| {
            let Ok(s) = self.status.lock() else { return };
            ui.heading("BMWeb gateway");
            match (&s.error, s.listening) {
                (Some(e), _) => {
                    ui.colored_label(egui::Color32::from_rgb(220, 60, 60), format!("Stopped: {e}"));
                }
                (None, Some(at)) => {
                    ui.colored_label(
                        egui::Color32::from_rgb(60, 180, 90),
                        format!("Running at ws://{at}"),
                    );
                }
                _ => {
                    ui.label("Starting...");
                }
            }
            ui.label(match s.clients {
                0 => "No BMWeb tab connected".to_string(),
                1 => "1 BMWeb tab connected".to_string(),
                n => format!("{n} BMWeb tabs connected"),
            });
            for car in s.connections.values() {
                ui.label(format!("Talking to the car at {car}"));
            }
            ui.small("Keep this window open while BMWeb uses the ENET cable. Closing it stops the gateway.");
            ui.separator();
            egui::ScrollArea::vertical()
                .stick_to_bottom(true)
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    for line in &s.log {
                        ui.monospace(line);
                    }
                });
        });
    }
}
