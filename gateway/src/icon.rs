//! The program's icon, an Ethernet plug on its cable, drawn in code.

/// The icon's width and height in pixels.
pub const SIZE: usize = 128;

/// RGBA colours.
const CLEAR: [u8; 4] = [0, 0, 0, 0];
const OUTLINE: [u8; 4] = [40, 52, 64, 255];
const BODY: [u8; 4] = [214, 226, 236, 255];
const SHADE: [u8; 4] = [178, 194, 208, 255];
const GOLD: [u8; 4] = [230, 176, 52, 255];
const CABLE: [u8; 4] = [38, 120, 214, 255];
const CABLE_DARK: [u8; 4] = [24, 84, 160, 255];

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

    /// A box with an outline `w` pixels wide.
    fn framed(&mut self, [x0, y0, x1, y1]: [i32; 4], r: i32, w: i32, fill: [u8; 4]) {
        self.rect([x0, y0, x1, y1], r, OUTLINE);
        self.rect([x0 + w, y0 + w, x1 - w, y1 - w], (r - w).max(0), fill);
    }
}

/// The icon as RGBA bytes, SIZE by SIZE.
pub fn plug() -> Vec<u8> {
    let mut c = Canvas(CLEAR.repeat(SIZE * SIZE));
    // the cable, from the bottom edge up into the boot
    c.framed([52, 86, 76, 128], 0, 4, CABLE);
    c.rect([56, 86, 62, 128], 0, CABLE_DARK);
    // the boot that grips the cable
    c.framed([44, 64, 84, 92], 6, 4, CABLE);
    c.rect([48, 68, 56, 88], 0, CABLE_DARK);
    // the clear plug body, with a shaded lower half
    c.framed([26, 10, 102, 70], 8, 5, BODY);
    c.rect([31, 46, 97, 65], 3, SHADE);
    // the latch on its face
    c.framed([50, 46, 78, 70], 3, 4, SHADE);
    // eight gold contacts along the top
    for i in 0..8 {
        let x = 34 + i * 8;
        c.rect([x, 15, x + 5, 38], 1, GOLD);
    }
    c.0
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
                .write_image_data(&super::plug())
                .unwrap();
        }
        std::fs::write(path, png).unwrap();
    }
}
