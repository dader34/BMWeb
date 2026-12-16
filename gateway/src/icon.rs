//! The program's icon, a yellow Ethernet cable with its white plug, drawn in
//! code, and its connected / not connected badge.

/// The icon's width and height in pixels.
pub const SIZE: usize = 128;

/// RGBA colours.
const CLEAR: [u8; 4] = [0, 0, 0, 0];
const OUTLINE: [u8; 4] = [52, 44, 30, 255];
const BODY: [u8; 4] = [236, 240, 244, 255];
const SHADE: [u8; 4] = [200, 208, 216, 255];
const CABLE: [u8; 4] = [246, 196, 28, 255];
const CABLE_DARK: [u8; 4] = [210, 152, 12, 255];
const GREEN: [u8; 4] = [60, 180, 90, 255];
const GREY: [u8; 4] = [130, 130, 130, 255];
const WHITE: [u8; 4] = [255, 255, 255, 255];

struct Canvas(Vec<u8>);

impl Canvas {
    fn put(&mut self, x: i32, y: i32, c: [u8; 4]) {
        if (0..SIZE as i32).contains(&x) && (0..SIZE as i32).contains(&y) {
            let at = (y as usize * SIZE + x as usize) * 4;
            self.0[at..at + 4].copy_from_slice(&c);
        }
    }

    /// A filled box [x0, y0, x1, y1], with corners rounded by `r`.
    fn rect(&mut self, [x0, y0, x1, y1]: [i32; 4], r: i32, c: [u8; 4]) {
        for y in y0..y1 {
            for x in x0..x1 {
                let dx = (x0 + r - x).max(x - (x1 - 1 - r)).max(0);
                let dy = (y0 + r - y).max(y - (y1 - 1 - r)).max(0);
                if dx * dx + dy * dy <= r * r {
                    self.put(x, y, c);
                }
            }
        }
    }

    /// Lays `c` over a pixel, `cover` of it (0 to 1).
    fn blend(&mut self, x: i32, y: i32, c: [u8; 4], cover: f32) {
        if !(0..SIZE as i32).contains(&x) || !(0..SIZE as i32).contains(&y) || cover <= 0.0 {
            return;
        }
        let at = (y as usize * SIZE + x as usize) * 4;
        let under = &mut self.0[at..at + 4];
        let a = cover.min(1.0) * c[3] as f32 / 255.0;
        let b = under[3] as f32 / 255.0;
        let out = a + b * (1.0 - a);
        for i in 0..3 {
            let mixed = (c[i] as f32 * a + under[i] as f32 * b * (1.0 - a)) / out.max(1e-6);
            under[i] = mixed.round() as u8;
        }
        under[3] = (out * 255.0).round() as u8;
    }

    /// Paints every pixel whose distance from a shape, by `dist`, is under `r`, with soft edges.
    fn shape(&mut self, c: [u8; 4], r: f32, dist: impl Fn(f32, f32) -> f32) {
        for y in 0..SIZE as i32 {
            for x in 0..SIZE as i32 {
                let d = dist(x as f32 + 0.5, y as f32 + 0.5);
                self.blend(x, y, c, r + 0.5 - d);
            }
        }
    }

    /// A filled circle.
    fn disc(&mut self, (cx, cy): (f32, f32), r: f32, c: [u8; 4]) {
        self.shape(c, r, |x, y| ((x - cx).powi(2) + (y - cy).powi(2)).sqrt());
    }

    /// A line `w` pixels wide with round ends.
    fn line(&mut self, (ax, ay): (f32, f32), (bx, by): (f32, f32), w: f32, c: [u8; 4]) {
        let (dx, dy) = (bx - ax, by - ay);
        let len2 = dx * dx + dy * dy;
        self.shape(c, w / 2.0, |x, y| {
            let t = (((x - ax) * dx + (y - ay) * dy) / len2).clamp(0.0, 1.0);
            ((x - ax - t * dx).powi(2) + (y - ay - t * dy).powi(2)).sqrt()
        });
    }

    /// A box with an outline `w` pixels wide.
    fn framed(&mut self, [x0, y0, x1, y1]: [i32; 4], r: i32, w: i32, fill: [u8; 4]) {
        self.rect([x0, y0, x1, y1], r, OUTLINE);
        self.rect([x0 + w, y0 + w, x1 - w, y1 - w], (r - w).max(0), fill);
    }
}

/// The icon as RGBA bytes, SIZE by SIZE.
pub fn cable() -> Vec<u8> {
    let mut c = Canvas(CLEAR.repeat(SIZE * SIZE));
    // the cable, from the bottom edge up into the boot
    c.framed([50, 84, 78, 128], 0, 5, CABLE);
    c.rect([55, 84, 62, 128], 0, CABLE_DARK);
    // the boot that grips the cable
    c.framed([40, 62, 88, 92], 7, 5, CABLE);
    c.rect([45, 67, 54, 87], 2, CABLE_DARK);
    // the white plug head, its lower half shaded, with the latch on its face
    c.framed([40, 14, 88, 68], 7, 5, BODY);
    c.rect([45, 44, 83, 63], 3, SHADE);
    c.framed([54, 42, 74, 68], 3, 4, SHADE);
    c.0
}

/// The icon with its badge: a green circle with a white tick when BMWeb is
/// connected, else a grey circle with a white dash. RGBA bytes, SIZE by SIZE.
pub fn badged(connected: bool) -> Vec<u8> {
    let mut c = Canvas(cable());
    let at = (100.0, 100.0);
    c.disc(at, 27.0, OUTLINE);
    c.disc(at, 23.0, if connected { GREEN } else { GREY });
    if connected {
        c.line((88.0, 101.0), (96.0, 110.0), 7.0, WHITE);
        c.line((96.0, 110.0), (112.0, 91.0), 7.0, WHITE);
    } else {
        c.line((88.0, 100.0), (112.0, 100.0), 7.0, WHITE);
    }
    c.0
}

#[cfg(test)]
mod tests {
    /// Writes the icon to the file named in BMWEB_ICON_PNG, to look at; the
    /// badged icons go beside it, `-on` and `-off`.
    #[test]
    fn preview() {
        let Ok(path) = std::env::var("BMWEB_ICON_PNG") else {
            return;
        };
        let stem = path.trim_end_matches(".png");
        write(path.clone(), &super::cable());
        write(format!("{stem}-on.png"), &super::badged(true));
        write(format!("{stem}-off.png"), &super::badged(false));
    }

    fn write(path: String, rgba: &[u8]) {
        let mut png = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut png, super::SIZE as u32, super::SIZE as u32);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header().unwrap().write_image_data(rgba).unwrap();
        }
        std::fs::write(path, png).unwrap();
    }
}
