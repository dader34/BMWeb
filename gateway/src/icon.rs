//! The program's icon, a yellow Ethernet cable with its white plug, drawn in code.

/// The icon's width and height in pixels.
pub const SIZE: usize = 128;

/// RGBA colours.
const CLEAR: [u8; 4] = [0, 0, 0, 0];
const OUTLINE: [u8; 4] = [52, 44, 30, 255];
const BODY: [u8; 4] = [236, 240, 244, 255];
const SHADE: [u8; 4] = [200, 208, 216, 255];
const CABLE: [u8; 4] = [246, 196, 28, 255];
const CABLE_DARK: [u8; 4] = [210, 152, 12, 255];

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
