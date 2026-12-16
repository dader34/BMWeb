//! Writes the program's icon as a PNG, for the macOS app's icon file.
//!
//!   cargo run --example icon -- OUT.png

#[path = "../src/icon.rs"]
#[allow(dead_code)]
mod icon;

fn main() {
    let Some(out) = std::env::args().nth(1) else {
        eprintln!("usage: icon OUT.png");
        std::process::exit(1)
    };
    let file = std::fs::File::create(&out).expect("the PNG can be created");
    let side = icon::SIZE as u32;
    let mut encoder = png::Encoder::new(std::io::BufWriter::new(file), side, side);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().expect("the PNG header is written");
    writer
        .write_image_data(&icon::cable())
        .expect("the PNG is written");
}
