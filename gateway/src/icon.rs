//! The program's icon, a yellow Ethernet cable, drawn in code.

/// The icon's width and height in pixels.
pub const SIZE: usize = 128;

/// RGBA colours.
const CLEAR: [u8; 4] = [0, 0, 0, 0];
const OUTLINE: [u8; 4] = [64, 48, 8, 255];
const YELLOW: [u8; 4] = [246, 196, 28, 255];
const HIGHLIGHT: [u8; 4] = [255, 232, 140, 255];

/// The cable's path: a cubic curve through four points.
const PATH: [(f32, f32); 4] = [(18.0, 108.0), (6.0, 26.0), (122.0, 102.0), (110.0, 20.0)];
/// Half the cable's width, its outline and its highlight, in pixels.
const RADIUS: f32 = 9.0;
const RIM: f32 = 3.5;
const SHINE: f32 = 2.5;

/// A point on the path, t from 0 to 1.
fn along(t: f32) -> (f32, f32) {
    let u = 1.0 - t;
    let w = [u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t];
    PATH.iter()
        .zip(w)
        .fold((0.0, 0.0), |(x, y), (p, k)| (x + p.0 * k, y + p.1 * k))
}

/// The icon as RGBA bytes, SIZE by SIZE.
pub fn cable() -> Vec<u8> {
    let mut px = CLEAR.repeat(SIZE * SIZE);
    let steps = 400;
    // the outline first, then the cable over it, then a highlight along its upper side
    for (r, dx, dy, c) in [
        (RADIUS + RIM, 0.0, 0.0, OUTLINE),
        (RADIUS, 0.0, 0.0, YELLOW),
        (SHINE, -3.5, -3.5, HIGHLIGHT),
    ] {
        for i in 0..=steps {
            let (cx, cy) = along(i as f32 / steps as f32);
            let (cx, cy) = (cx + dx, cy + dy);
            for y in (cy - r).floor() as i32..=(cy + r).ceil() as i32 {
                for x in (cx - r).floor() as i32..=(cx + r).ceil() as i32 {
                    let (fx, fy) = (x as f32 - cx, y as f32 - cy);
                    if fx * fx + fy * fy <= r * r
                        && (0..SIZE as i32).contains(&x)
                        && (0..SIZE as i32).contains(&y)
                    {
                        let at = (y as usize * SIZE + x as usize) * 4;
                        px[at..at + 4].copy_from_slice(&c);
                    }
                }
            }
        }
    }
    px
}

#[cfg(test)]
mod tests {
    /// Writes the icon to the file named in BMWEB_ICON_PNG, to look at.
    #[test]
    fn preview() {
        let Ok(path) = std::env::var("BMWEB_ICON_PNG") else {
            return;
        };
        let mut png = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut png, super::SIZE as u32, super::SIZE as u32);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header()
                .unwrap()
                .write_image_data(&super::cable())
                .unwrap();
        }
        std::fs::write(path, png).unwrap();
    }
}
