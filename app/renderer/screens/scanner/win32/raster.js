/**
 * @file Pixels for the Windows layer: surfaces (screen-format, monochrome,
 * and device-independent bitmaps living in program memory), clip regions
 * as rectangle lists, and the raster operations GDI draws with.
 *
 * - A pixel value is a COLORREF, 0x00bbggrr, on every surface.
 * - Rectangles are {l, t, r, b} with r and b exclusive.
 */

// ---- regions -----------------------------------------------------------------

/** Intersection of two rectangles, or null. */
function rcAnd(a, b) {
  const l = Math.max(a.l, b.l);
  const t = Math.max(a.t, b.t);
  const r = Math.min(a.r, b.r);
  const bb = Math.min(a.b, b.b);
  return l < r && t < bb ? { l, t, r, b: bb } : null;
}

/** Region (rectangle list) clipped to one rectangle. */
function rgnAndRect(rgn, rc) {
  const out = [];
  for (const a of rgn) {
    const x = rcAnd(a, rc);
    if (x) out.push(x);
  }
  return out;
}

/** Intersection of two regions. */
function rgnAnd(a, b) {
  const out = [];
  for (const x of a)
    for (const y of b) {
      const z = rcAnd(x, y);
      if (z) out.push(z);
    }
  return out;
}

/** Region with one rectangle cut out. */
function rgnMinusRect(rgn, c) {
  const out = [];
  for (const a of rgn) {
    if (c.r <= a.l || c.l >= a.r || c.b <= a.t || c.t >= a.b) {
      out.push(a);
      continue;
    }
    if (c.t > a.t) out.push({ l: a.l, t: a.t, r: a.r, b: c.t });
    if (c.b < a.b) out.push({ l: a.l, t: c.b, r: a.r, b: a.b });
    const t = Math.max(a.t, c.t);
    const b = Math.min(a.b, c.b);
    if (c.l > a.l) out.push({ l: a.l, t, r: c.l, b });
    if (c.r < a.r) out.push({ l: c.r, t, r: a.r, b });
  }
  return out;
}

/** Union of a region and a rectangle, without overlaps. */
function rgnOrRect(rgn, rc) {
  if (rc.l >= rc.r || rc.t >= rc.b) return rgn;
  return rgnMinusRect(rgn, rc).concat([{ ...rc }]);
}

/** Region moved by dx, dy. */
function rgnOffset(rgn, dx, dy) {
  return rgn.map((a) => ({
    l: a.l + dx,
    t: a.t + dy,
    r: a.r + dx,
    b: a.b + dy,
  }));
}

/** Bounding box of a region, or null when empty. */
function rgnBox(rgn) {
  if (!rgn.length) return null;
  const box = { ...rgn[0] };
  for (const a of rgn) {
    box.l = Math.min(box.l, a.l);
    box.t = Math.min(box.t, a.t);
    box.r = Math.max(box.r, a.r);
    box.b = Math.max(box.b, a.b);
  }
  return box;
}

// ---- raster operations -------------------------------------------------------

/** Two-operand (pen, destination) operation, R2_BLACK (1) .. R2_WHITE (16). */
function rop2Apply(rop2, p, d) {
  switch (rop2) {
    case 13:
      return p;
    case 11:
      return d;
    case 7:
      return (p ^ d) & 0xffffff;
    case 10:
      return ~(p ^ d) & 0xffffff;
    case 6:
      return ~d & 0xffffff;
    default: {
      const t = (rop2 - 1) & 15;
      let r = 0;
      if (t & 8) r |= p & d;
      if (t & 4) r |= p & ~d;
      if (t & 2) r |= ~p & d;
      if (t & 1) r |= ~p & ~d;
      return r & 0xffffff;
    }
  }
}

/** Three-operand (pattern, source, destination) operation code from a ROP3. */
function rop3Apply(code, p, s, d) {
  switch (code) {
    case 0xcc:
      return s;
    case 0xf0:
      return p;
    case 0xaa:
      return d;
    case 0x00:
      return 0;
    case 0xff:
      return 0xffffff;
    case 0x55:
      return ~d & 0xffffff;
    case 0x88:
      return s & d;
    case 0xee:
      return s | d;
    case 0x66:
      return s ^ d;
    case 0x5a:
      return p ^ d;
    case 0x33:
      return ~s & 0xffffff;
    case 0xc0:
      return p & s;
    case 0x44:
      return s & ~d & 0xffffff;
    case 0xbb:
      return (~s | d) & 0xffffff;
    case 0x22:
      return ~s & d & 0xffffff;
    case 0xb8:
      return ((p ^ d) & s) ^ p;
    case 0xe2:
      return ((p ^ d) & s) ^ d;
    default: {
      let r = 0;
      for (let k = 0; k < 8; k++)
        if (code & (1 << k)) {
          const pp = k & 4 ? p : ~p;
          const ss = k & 2 ? s : ~s;
          const dd = k & 1 ? d : ~d;
          r |= pp & ss & dd;
        }
      return r & 0xffffff;
    }
  }
}

/** Whether a ROP3 code reads the source, the pattern or the destination. */
function rop3Uses(code) {
  return {
    src: ((code >> 2) & 0x33) !== (code & 0x33),
    pat: ((code >> 4) & 0x0f) !== (code & 0x0f),
    dst: ((code >> 1) & 0x55) !== (code & 0x55),
  };
}

// ---- surfaces ----------------------------------------------------------------

/** Pixels in screen format, held in JavaScript. */
class RgbSurface {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.mono = false;
    this.bpp = 32;
    this.px = new Uint32Array(Math.max(w * h, 1));
    /** set when pixels change; the screen uses it to present */
    this.dirty = null;
    /** sharper copy, RgbSurface.scale times each way, made when text first needs it */
    this.hi = null;
    /** per pixel: 1 where `hi` holds the picture instead of `px` */
    this.fine = null;
    /** while set, `touch` leaves the sharper copy alone */
    this.keepFine = false;
    /** text drawn here, kept for copying (rasterTextAdd); null until some is */
    this.texts = null;
  }

  /** Make the sharper copy. */
  refine() {
    if (this.hi) return;
    const k = RgbSurface.scale;
    this.hi = new Uint32Array(Math.max(this.w * k * this.h * k, 1));
    this.fine = new Uint8Array(Math.max(this.w * this.h, 1));
  }

  get(x, y) {
    return this.px[y * this.w + x];
  }

  put(x, y, c) {
    this.px[y * this.w + x] = c & 0xffffff;
  }

  /** Text drawn in a rectangle is gone, so it may be drawn again in full. */
  forgetText(l, t, r, b) {
    if (!this.textStamps) return;
    for (const [key, q] of this.textStamps)
      if (q.l < r && q.r > l && q.t < b && q.b > t) this.textStamps.delete(key);
  }

  /** Mark a rectangle as changed. */
  touch(l, t, r, b) {
    if (this.texts) rasterTextCut(this, l, t, r, b);
    if (!this.dirty) this.dirty = { l, t, r, b };
    else {
      const d = this.dirty;
      d.l = Math.min(d.l, l);
      d.t = Math.min(d.t, t);
      d.r = Math.max(d.r, r);
      d.b = Math.max(d.b, b);
    }
    if (this.keepFine) return;
    this.forgetText(l, t, r, b);
    if (this.fine === null) return;
    // what was just drawn is in `px` only
    const x0 = Math.max(l, 0);
    const x1 = Math.min(r, this.w);
    const y1 = Math.min(b, this.h);
    if (x0 < x1)
      for (let y = Math.max(t, 0); y < y1; y++)
        this.fine.fill(0, y * this.w + x0, y * this.w + x1);
  }

  resize(w, h) {
    this.hi = null;
    this.fine = null;
    this.texts = null;
    const old = this.px;
    const ow = this.w;
    const oh = this.h;
    this.w = w;
    this.h = h;
    this.px = new Uint32Array(Math.max(w * h, 1));
    for (let y = 0; y < Math.min(h, oh); y++)
      this.px.set(old.subarray(y * ow, y * ow + Math.min(w, ow)), y * w);
  }
}

/** Sharper-copy pixels per pixel, each way; 1 turns the sharper copy off. Set before anything draws. */
RgbSurface.scale = 1;

// ---- text kept for copying -------------------------------------------------
// A run is {t, b, str, xs}: one line of drawn text, its top and bottom, and
// the left edge of each character with the right edge of the last.

/**
 * The pieces of a run left when some characters go.
 * @param {{t: number, b: number, str: string, xs: number[]}} run
 * @param {(c: number) => boolean} drop - by a character's middle, x
 * @returns {Array<object>}
 */
function rasterTextSplit(run, drop) {
  const out = [];
  let seg = null;
  for (let i = 0; i < run.str.length; i++) {
    if (drop((run.xs[i] + run.xs[i + 1]) / 2)) {
      seg = null;
      continue;
    }
    if (!seg) {
      seg = { t: run.t, b: run.b, str: '', xs: [run.xs[i]] };
      out.push(seg);
    }
    seg.str += run.str[i];
    seg.xs.push(run.xs[i + 1]);
  }
  return out;
}

/**
 * Forget the text under a rectangle that was drawn over.
 * @param {{texts: Array<object>}} s
 */
function rasterTextCut(s, l, t, r, b) {
  const keep = [];
  for (const run of s.texts) {
    const cy = (run.t + run.b) / 2;
    if (cy < t || cy >= b || run.xs[run.xs.length - 1] <= l || run.xs[0] >= r)
      keep.push(run);
    else keep.push(...rasterTextSplit(run, (c) => c >= l && c < r));
  }
  s.texts = keep;
}

/**
 * Keep a run of drawn text, the part inside the clip.
 * @param {object} s - the surface
 * @param {Array<{l, t, r, b}>} clip
 * @param {{t: number, b: number, str: string, xs: number[]}} run
 */
function rasterTextAdd(s, clip, run) {
  const cy = (run.t + run.b) / 2;
  const rows = clip.filter((c) => cy >= c.t && cy < c.b);
  const kept = rasterTextSplit(
    run,
    (c) => !rows.some((q) => c >= q.l && c < q.r)
  );
  if (kept.length) (s.texts || (s.texts = [])).push(...kept);
}

/** Carry the text of a copied rectangle along, as the pixels went. */
function rasterTextCarry(dst, l, t, r, b, src, sx, sy) {
  const dx = l - sx;
  const dy = t - sy;
  const sr = sx + (r - l);
  const sb = sy + (b - t);
  const moved = [];
  for (const run of src.texts) {
    const cy = (run.t + run.b) / 2;
    if (cy < sy || cy >= sb) continue;
    for (const seg of rasterTextSplit(run, (c) => c < sx || c >= sr))
      moved.push({
        t: seg.t + dy,
        b: seg.b + dy,
        str: seg.str,
        xs: seg.xs.map((x) => x + dx),
      });
  }
  if (moved.length) (dst.texts || (dst.texts = [])).push(...moved);
}

/**
 * Blend a glyph into a surface's sharper copy.
 * @param {RgbSurface} s
 * @param {Array} clip - region in surface coordinates
 * @param {number} x - left of the glyph cell
 * @param {number} y - top of the glyph cell
 * @param {{w: number, h: number, alpha: Uint8Array}} g - coverage at RgbSurface.scale
 * @param {number} color
 */
function rasterFineGlyph(s, clip, x, y, g, color) {
  const k = RgbSurface.scale;
  s.refine();
  const W = s.w * k;
  const hi = s.hi;
  const cr = color & 0xff;
  const cg = (color >> 8) & 0xff;
  const cb = (color >> 16) & 0xff;
  const cell = { l: x, t: y, r: x + g.w / k, b: y + g.h / k };
  for (const c of clip) {
    const a = rcAnd(c, cell);
    if (!a) continue;
    const l = Math.max(a.l, 0);
    const t = Math.max(a.t, 0);
    const r = Math.min(a.r, s.w);
    const b = Math.min(a.b, s.h);
    for (let ly = t; ly < b; ly++)
      for (let lx = l; lx < r; lx++) {
        const i = ly * s.w + lx;
        const at = ly * k * W + lx * k;
        if (!s.fine[i]) {
          const v = s.px[i];
          for (let dy = 0; dy < k; dy++)
            hi.fill(v, at + dy * W, at + dy * W + k);
          s.fine[i] = 1;
        }
        const ga = (ly - y) * k * g.w + (lx - x) * k;
        for (let dy = 0; dy < k; dy++)
          for (let dx = 0; dx < k; dx++) {
            const al = g.alpha[ga + dy * g.w + dx];
            if (!al) continue;
            const o = at + dy * W + dx;
            if (al === 255) {
              hi[o] = color & 0xffffff;
              continue;
            }
            const d = hi[o];
            const na = 255 - al;
            // x / 255 as (x * 257 + 257) >> 16, exact for x up to 255 * 255
            hi[o] =
              ((((d & 0xff) * na + cr * al) * 257 + 257) >> 16) |
              ((((((d >> 8) & 0xff) * na + cg * al) * 257 + 257) >> 16) << 8) |
              ((((((d >> 16) & 0xff) * na + cb * al) * 257 + 257) >> 16) << 16);
          }
      }
  }
}

/**
 * Plot a one-bit glyph through a clip region. The caller marks the change.
 * @param {object} s - surface
 * @param {Array} clip - region in surface coordinates
 * @param {number} x - left of the glyph cell
 * @param {number} y - top of the glyph cell
 * @param {{w: number, h: number, bits: Uint8Array}} g
 * @param {number} color
 */
function rasterGlyph(s, clip, x, y, g, color) {
  const cell = { l: x, t: y, r: x + g.w, b: y + g.h };
  const c = color & 0xffffff;
  for (const v of clip) {
    const a = rcAnd(v, cell);
    if (!a) continue;
    const l = Math.max(a.l, 0);
    const r = Math.min(a.r, s.w);
    const b = Math.min(a.b, s.h);
    for (let py = Math.max(a.t, 0); py < b; py++) {
      const row = (py - y) * g.w - x;
      if (s.px) {
        const out = py * s.w;
        for (let px = l; px < r; px++) if (g.bits[row + px]) s.px[out + px] = c;
      } else
        for (let px = l; px < r; px++) if (g.bits[row + px]) s.put(px, py, c);
    }
  }
}

/** Carry the sharper copy along with a plain copy of the rectangle (l, t, r, b) whose source starts at (sx, sy). */
function rasterFineCopy(dst, l, t, r, b, src, sx, sy) {
  const k = RgbSurface.scale;
  const SW = src.w * k;
  for (let y = t; y < b; y++) {
    const so = (y - t + sy) * src.w + sx;
    for (let x = l; x < r; x++) {
      if (!src.fine[so + x - l]) continue;
      dst.refine();
      const DW = dst.w * k;
      const from = (y - t + sy) * k * SW + (x - l + sx) * k;
      const to = y * k * DW + x * k;
      for (let dy = 0; dy < k; dy++)
        dst.hi.set(
          src.hi.subarray(from + dy * SW, from + dy * SW + k),
          to + dy * DW
        );
      dst.fine[y * dst.w + x] = 1;
    }
  }
}

/** One bit per pixel, held in JavaScript: 0 black, 1 white. */
class MonoSurface {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.mono = true;
    this.bpp = 1;
    this.bits = new Uint8Array(Math.max(w * h, 1));
    this.dirty = null;
  }

  get(x, y) {
    return this.bits[y * this.w + x] ? 0xffffff : 0;
  }

  put(x, y, c) {
    this.bits[y * this.w + x] = monoOf(c);
  }

  touch() {}
}

/** 1 when a colour is nearer white than black. */
function monoOf(c) {
  return (c & 0xff) + ((c >> 8) & 0xff) + ((c >> 16) & 0xff) >= 384 ? 1 : 0;
}

/**
 * A device-independent bitmap whose pixels live in program memory.
 * Rows are bottom-up unless the height was negative.
 */
class DibSurface {
  /**
   * @param {X86Memory} mem
   * @param {number} bits - address of the pixels
   * @param {number} w
   * @param {number} h - negative for top-down rows
   * @param {number} bpp - 1, 4, 8, 16, 24 or 32
   * @param {number[]} palette - COLORREFs, for 8 bits or fewer
   * @param {number[]} [masks] - red, green, blue masks for 16 and 32 bits
   */
  constructor(mem, bits, w, h, bpp, palette, masks) {
    this.mem = mem;
    this.bitsAt = bits;
    this.w = w;
    this.h = Math.abs(h);
    this.topDown = h < 0;
    this.bpp = bpp;
    this.mono =
      bpp === 1 &&
      palette.length === 2 &&
      palette[0] === 0 &&
      palette[1] === 0xffffff;
    this.palette = palette;
    this.stride = (((w * bpp + 31) >> 5) << 2) >>> 0;
    this.masks = masks || (bpp === 16 ? [0x7c00, 0x3e0, 0x1f] : null);
    this.near = new Map();
    this.dirty = null;
  }

  /** @private */
  row(y) {
    return this.bitsAt + (this.topDown ? y : this.h - 1 - y) * this.stride;
  }

  /** A pixel's alpha byte; 255 unless the bitmap has 32 bits a pixel. */
  alpha(x, y) {
    return this.bpp === 32 ? this.mem.u8[this.row(y) + 4 * x + 3] : 255;
  }

  get(x, y) {
    const u8 = this.mem.u8;
    const r = this.row(y);
    switch (this.bpp) {
      case 32: {
        const a = r + 4 * x;
        return u8[a + 2] | (u8[a + 1] << 8) | (u8[a] << 16);
      }
      case 24: {
        const a = r + 3 * x;
        return u8[a + 2] | (u8[a + 1] << 8) | (u8[a] << 16);
      }
      case 16: {
        const v = u8[r + 2 * x] | (u8[r + 2 * x + 1] << 8);
        if (this.masks[1] === 0x7e0)
          return (
            (((v >> 11) * 255) / 31) |
            (((((v >> 5) & 63) * 255) / 63) << 8) |
            ((((v & 31) * 255) / 31) << 16)
          );
        return (
          ((((v >> 10) & 31) * 255) / 31) |
          (((((v >> 5) & 31) * 255) / 31) << 8) |
          ((((v & 31) * 255) / 31) << 16)
        );
      }
      case 8:
        return this.palette[u8[r + x]] || 0;
      case 4:
        return this.palette[(u8[r + (x >> 1)] >> (x & 1 ? 0 : 4)) & 15] || 0;
      case 1:
        return this.palette[(u8[r + (x >> 3)] >> (7 - (x & 7))) & 1] || 0;
    }
    return 0;
  }

  /** @private Palette index nearest a colour. */
  index(c) {
    let i = this.near.get(c);
    if (i !== undefined) return i;
    let best = 0;
    let bd = Infinity;
    const pal = this.palette;
    for (let k = 0; k < pal.length; k++) {
      const p = pal[k];
      const dr = (p & 0xff) - (c & 0xff);
      const dg = ((p >> 8) & 0xff) - ((c >> 8) & 0xff);
      const db = ((p >> 16) & 0xff) - ((c >> 16) & 0xff);
      const dd = dr * dr + dg * dg + db * db;
      if (dd < bd) {
        bd = dd;
        best = k;
        if (!dd) break;
      }
    }
    this.near.set(c, best);
    return best;
  }

  put(x, y, c) {
    const mem = this.mem;
    const u8 = mem.u8;
    const r = this.row(y);
    let a;
    switch (this.bpp) {
      case 32:
        a = r + 4 * x;
        u8[a] = (c >> 16) & 0xff;
        u8[a + 1] = (c >> 8) & 0xff;
        u8[a + 2] = c & 0xff;
        return;
      case 24:
        a = r + 3 * x;
        u8[a] = (c >> 16) & 0xff;
        u8[a + 1] = (c >> 8) & 0xff;
        u8[a + 2] = c & 0xff;
        return;
      case 16: {
        const R = c & 0xff;
        const G = (c >> 8) & 0xff;
        const B = (c >> 16) & 0xff;
        const v =
          this.masks[1] === 0x7e0
            ? ((R >> 3) << 11) | ((G >> 2) << 5) | (B >> 3)
            : ((R >> 3) << 10) | ((G >> 3) << 5) | (B >> 3);
        u8[r + 2 * x] = v & 0xff;
        u8[r + 2 * x + 1] = v >> 8;
        return;
      }
      case 8:
        u8[r + x] = this.index(c);
        return;
      case 4: {
        const i = this.index(c);
        a = r + (x >> 1);
        u8[a] = x & 1 ? (u8[a] & 0xf0) | i : (u8[a] & 0x0f) | (i << 4);
        return;
      }
      case 1: {
        const i = this.mono ? monoOf(c) : this.index(c);
        a = r + (x >> 3);
        const bit = 0x80 >> (x & 7);
        u8[a] = i ? u8[a] | bit : u8[a] & ~bit;
      }
    }
  }

  /** Drawing here through GDI drops the sharper copy carried in. */
  touch(l, t, r, b) {
    if (this.texts) rasterTextCut(this, l, t, r, b);
    if (!this.fineMark) return;
    const x0 = Math.max(l, 0);
    const x1 = Math.min(r, this.w);
    for (let y = Math.max(t, 0); y < Math.min(b, this.h); y++)
      if (x0 < x1) this.fineMark.fill(0, y * this.w + x0, y * this.w + x1);
  }
}

/**
 * Carry a surface's sharper copy along a plain copy, as the pixels went.
 * A DIB section keeps it beside its own pixels with the colour each pixel
 * had then; on the way out, a change the program made to those pixels is
 * read as one colour mapping per channel and made to the sharper copy too.
 * When the change is no such mapping, the sharper copy is dropped.
 */
function rasterFineCarry(dst, l, t, r, b, src, sx, sy) {
  const k = RgbSurface.scale;
  if (k < 2) return;
  const fromRgb = src instanceof RgbSurface;
  if (fromRgb ? !src.fine : !src.fineMark) return;
  const K = k * k;
  // the colour change the program made inside the DIB, if any
  let map = null;
  if (!fromRgb) {
    const xs = [[], [], []];
    const ys = [[], [], []];
    for (let y = t; y < b; y++)
      for (let x = l; x < r; x++) {
        const i = (y - t + sy) * src.w + (x - l + sx);
        if (!src.fineMark[i]) continue;
        const was = src.fineBase[i];
        const now = src.get(x - l + sx, y - t + sy);
        for (let c = 0; c < 3; c++) {
          xs[c].push((was >> (8 * c)) & 0xff);
          ys[c].push((now >> (8 * c)) & 0xff);
        }
      }
    if (!xs[0].length) return;
    map = [];
    for (let c = 0; c < 3; c++) {
      const X = xs[c];
      const Y = ys[c];
      const n = X.length;
      const mx = X.reduce((a, v) => a + v, 0) / n;
      const my = Y.reduce((a, v) => a + v, 0) / n;
      let sxx = 0;
      let sxy = 0;
      for (let i = 0; i < n; i++) {
        sxx += (X[i] - mx) * (X[i] - mx);
        sxy += (X[i] - mx) * (Y[i] - my);
      }
      const a = sxx ? sxy / sxx : 1;
      const off = my - a * mx;
      for (let i = 0; i < n; i++)
        if (Math.abs(a * X[i] + off - Y[i]) > 3) return;
      map.push([a, off]);
    }
  }
  const tone = (v) => {
    if (!map) return v;
    let out = 0;
    for (let c = 0; c < 3; c++) {
      const [a, off] = map[c];
      const ch = Math.max(
        0,
        Math.min(255, Math.round(a * ((v >> (8 * c)) & 0xff) + off))
      );
      out |= ch << (8 * c);
    }
    return out;
  };
  const toRgb = dst instanceof RgbSurface;
  if (toRgb) dst.refine();
  else if (!dst.fineMark) {
    dst.fineMark = new Uint8Array(dst.w * dst.h);
    dst.fineBase = new Uint32Array(dst.w * dst.h);
    dst.fineHi = new Uint32Array(dst.w * dst.h * K);
  }
  const srcHi = fromRgb ? src.hi : src.fineHi;
  const SW = src.w * k;
  const DW = dst.w * k;
  for (let y = t; y < b; y++)
    for (let x = l; x < r; x++) {
      const si = (y - t + sy) * src.w + (x - l + sx);
      const di = y * dst.w + x;
      const has = fromRgb ? src.fine[si] : src.fineMark[si];
      if (!has) {
        if (!toRgb) dst.fineMark[di] = 0;
        continue;
      }
      const sxk = (x - l + sx) * k;
      const syk = (y - t + sy) * k;
      for (let dy = 0; dy < k; dy++)
        for (let dx = 0; dx < k; dx++) {
          const v = tone(
            fromRgb
              ? srcHi[(syk + dy) * SW + sxk + dx]
              : srcHi[si * K + dy * k + dx]
          );
          if (toRgb) dst.hi[(y * k + dy) * DW + x * k + dx] = v;
          else dst.fineHi[di * K + dy * k + dx] = v;
        }
      if (toRgb) dst.fine[di] = 1;
      else {
        dst.fineMark[di] = 1;
        dst.fineBase[di] = dst.get(x, y);
      }
    }
}

/**
 * Copy a rectangle of a surface, sharper copy included.
 * @param {RgbSurface} sf
 * @param {{l, t, r, b}} rc
 */
function rasterSave(sf, rc) {
  const l = Math.max(rc.l, 0);
  const t = Math.max(rc.t, 0);
  const r = Math.min(rc.r, sf.w);
  const b = Math.min(rc.b, sf.h);
  if (r <= l || b <= t) return null;
  const k = RgbSurface.scale;
  const rows = [];
  for (let y = t; y < b; y++) {
    const row = { px: sf.px.slice(y * sf.w + l, y * sf.w + r) };
    if (sf.fine) {
      row.fine = sf.fine.slice(y * sf.w + l, y * sf.w + r);
      row.hi = [];
      for (let d = 0; d < k; d++) {
        const at = (y * k + d) * sf.w * k;
        row.hi.push(sf.hi.slice(at + l * k, at + r * k));
      }
    }
    rows.push(row);
  }
  return { l, t, r, b, w: sf.w, h: sf.h, rows };
}

/**
 * Put back a rectangle rasterSave took, if the surface kept its size.
 * @param {RgbSurface} sf
 * @param {object} saved
 */
function rasterRestore(sf, saved) {
  if (!saved || saved.w !== sf.w || saved.h !== sf.h) return;
  const { l, t, r, b, rows } = saved;
  const k = RgbSurface.scale;
  rows.forEach((row, i) => {
    const y = t + i;
    sf.px.set(row.px, y * sf.w + l);
    if (sf.fine && row.fine) {
      sf.fine.set(row.fine, y * sf.w + l);
      for (let d = 0; d < k; d++)
        sf.hi.set(row.hi[d], (y * k + d) * sf.w * k + l * k);
    } else if (sf.fine) sf.fine.fill(0, y * sf.w + l, y * sf.w + r);
  });
  const keep = sf.keepFine;
  sf.keepFine = true;
  sf.touch(l, t, r, b);
  sf.keepFine = keep;
}

// ---- drawing -----------------------------------------------------------------

/**
 * Fill a rectangle through a clip region.
 * @param {object} s - surface
 * @param {Array} clip - region in surface coordinates
 * @param {{l, t, r, b}} rc - surface coordinates
 * @param {(x: number, y: number) => number} color - colour at a pixel
 * @param {number} rop2
 */
function rasterFill(s, clip, rc, color, rop2 = 13) {
  for (const c of clip) {
    const a = rcAnd(c, rc);
    if (!a) continue;
    const l = Math.max(a.l, 0);
    const t = Math.max(a.t, 0);
    const r = Math.min(a.r, s.w);
    const b = Math.min(a.b, s.h);
    if (l >= r || t >= b) continue;
    if (s.px && rop2 === 13 && color.solid !== undefined) {
      const v = color.solid & 0xffffff;
      for (let y = t; y < b; y++) s.px.fill(v, y * s.w + l, y * s.w + r);
    } else if (rop2 === 13) {
      for (let y = t; y < b; y++)
        for (let x = l; x < r; x++) s.put(x, y, color(x, y));
    } else {
      for (let y = t; y < b; y++)
        for (let x = l; x < r; x++)
          s.put(x, y, rop2Apply(rop2, color(x, y), s.get(x, y)));
    }
    s.touch(l, t, r, b);
  }
}

/** A single colour as a pixel function. */
function solidColor(c) {
  const f = () => c;
  f.solid = c;
  return f;
}

/** Plot one pixel through a clip region. */
function rasterPixel(s, clip, x, y, c, rop2 = 13) {
  if (x < 0 || y < 0 || x >= s.w || y >= s.h) return;
  for (const a of clip)
    if (x >= a.l && x < a.r && y >= a.t && y < a.b) {
      s.put(x, y, rop2 === 13 ? c : rop2Apply(rop2, c, s.get(x, y)));
      s.touch(x, y, x + 1, y + 1);
      return;
    }
}

/**
 * A line from (x0, y0) toward (x1, y1), last pixel excluded, Windows style.
 * @param {(x: number, y: number, i: number) => void} plot - i counts pixels, for dash styles
 */
function rasterLine(x0, y0, x1, y1, plot) {
  let dx = Math.abs(x1 - x0);
  let dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let x = x0;
  let y = y0;
  let i = 0;
  if (dx >= dy) {
    let err = 2 * dy - dx;
    for (; x !== x1; x += sx) {
      plot(x, y, i++);
      if (err > 0) {
        y += sy;
        err -= 2 * dx;
      }
      err += 2 * dy;
    }
  } else {
    let err = 2 * dx - dy;
    for (; y !== y1; y += sy) {
      plot(x, y, i++);
      if (err > 0) {
        x += sx;
        err -= 2 * dy;
      }
      err += 2 * dx;
    }
  }
}

/**
 * Copy (and combine) pixels between surfaces through a clip region.
 * @param {object} dst
 * @param {Array} clip - destination region
 * @param {number} dx
 * @param {number} dy
 * @param {number} w
 * @param {number} h
 * @param {object | null} src
 * @param {number} sx
 * @param {number} sy
 * @param {number} code - ROP3 code (the high byte of the 16-bit index)
 * @param {(x: number, y: number) => number} pat - brush colour at a destination pixel
 * @param {{toMono?: number, fromMono?: [number, number]}} conv -
 *   toMono: the source background colour that becomes white;
 *   fromMono: [colour for black, colour for white]
 */
function rasterBlit(
  dst,
  clip,
  dx,
  dy,
  w,
  h,
  src,
  sx,
  sy,
  code,
  pat,
  conv = {}
) {
  const uses = rop3Uses(code);
  const rc = { l: dx, t: dy, r: dx + w, b: dy + h };
  const fast = code === 0xcc && dst.px && src && src.px && src !== dst;
  for (const c of clip) {
    const a = rcAnd(c, rc);
    if (!a) continue;
    let l = Math.max(a.l, 0);
    let t = Math.max(a.t, 0);
    let r = Math.min(a.r, dst.w);
    let b = Math.min(a.b, dst.h);
    if (src) {
      l = Math.max(l, dx - sx);
      t = Math.max(t, dy - sy);
      r = Math.min(r, dx + (src.w - sx));
      b = Math.min(b, dy + (src.h - sy));
    }
    if (l >= r || t >= b) continue;
    if (fast) {
      for (let y = t; y < b; y++) {
        const so = (y - dy + sy) * src.w + (l - dx + sx);
        dst.px.set(src.px.subarray(so, so + (r - l)), y * dst.w + l);
      }
      dst.touch(l, t, r, b);
      if (src.fine !== null)
        rasterFineCopy(dst, l, t, r, b, src, l - dx + sx, t - dy + sy);
      if (src.texts)
        rasterTextCarry(dst, l, t, r, b, src, l - dx + sx, t - dy + sy);
      continue;
    }
    const ys = [];
    for (let y = t; y < b; y++) ys.push(y);
    if (src === dst && (sy < dy || (sy === dy && sx < dx))) ys.reverse();
    const xsRev = src === dst && sy === dy && sx < dx;
    for (const y of ys) {
      for (let k = 0; k < r - l; k++) {
        const x = xsRev ? r - 1 - k : l + k;
        let s = 0;
        if (uses.src && src) {
          s = src.get(x - dx + sx, y - dy + sy);
          if (conv.fromMono && src.mono)
            s = s ? conv.fromMono[1] : conv.fromMono[0];
          else if (conv.toMono !== undefined && dst.mono)
            s = (s & 0xffffff) === (conv.toMono & 0xffffff) ? 0xffffff : 0;
        }
        const p = uses.pat ? pat(x, y) : 0;
        const d = uses.dst ? dst.get(x, y) : 0;
        dst.put(x, y, rop3Apply(code, p, s, d));
      }
    }
    dst.touch(l, t, r, b);
    // a plain copy brings its sharper copy along, through DIB sections too
    if (
      code === 0xcc &&
      src &&
      src !== dst &&
      !conv.fromMono &&
      conv.toMono === undefined
    ) {
      rasterFineCarry(dst, l, t, r, b, src, l - dx + sx, t - dy + sy);
      if (src.texts)
        rasterTextCarry(dst, l, t, r, b, src, l - dx + sx, t - dy + sy);
    }
  }
}

/**
 * Scale pixels from a source rectangle onto a destination rectangle
 * (nearest pixel; a negative width or height mirrors).
 */
function rasterStretch(
  dst,
  clip,
  dx,
  dy,
  dw,
  dh,
  src,
  sx,
  sy,
  sw,
  sh,
  code,
  pat,
  conv = {}
) {
  if (!dw || !dh || !sw || !sh) return;
  const uses = rop3Uses(code);
  const l0 = Math.min(dx, dx + dw);
  const t0 = Math.min(dy, dy + dh);
  const rc = { l: l0, t: t0, r: l0 + Math.abs(dw), b: t0 + Math.abs(dh) };
  for (const c of clip) {
    const a = rcAnd(c, rc);
    if (!a) continue;
    const l = Math.max(a.l, 0);
    const t = Math.max(a.t, 0);
    const r = Math.min(a.r, dst.w);
    const b = Math.min(a.b, dst.h);
    for (let y = t; y < b; y++) {
      const fy = dh > 0 ? y - dy : dy - 1 - y;
      const syy =
        sy + Math.floor(((fy + 0.5) * sh) / Math.abs(dh) - (sh < 0 ? 1 : 0));
      if (syy < 0 || syy >= src.h) continue;
      for (let x = l; x < r; x++) {
        const fx = dw > 0 ? x - dx : dx - 1 - x;
        const sxx =
          sx + Math.floor(((fx + 0.5) * sw) / Math.abs(dw) - (sw < 0 ? 1 : 0));
        if (sxx < 0 || sxx >= src.w) continue;
        let s = src.get(sxx, syy);
        if (conv.fromMono && src.mono)
          s = s ? conv.fromMono[1] : conv.fromMono[0];
        else if (conv.toMono !== undefined && dst.mono)
          s = (s & 0xffffff) === (conv.toMono & 0xffffff) ? 0xffffff : 0;
        const p = uses.pat ? pat(x, y) : 0;
        const d = uses.dst ? dst.get(x, y) : 0;
        dst.put(x, y, rop3Apply(code, p, s, d));
      }
    }
    dst.touch(l, t, r, b);
  }
}

/** The six hatch patterns, 8 rows of 8 bits, 1 = hatch colour. */
const HATCH_ROWS = [
  [0, 0, 0, 0xff, 0, 0, 0, 0],
  [8, 8, 8, 8, 8, 8, 8, 8],
  [0x80, 0x40, 0x20, 0x10, 8, 4, 2, 1],
  [1, 2, 4, 8, 0x10, 0x20, 0x40, 0x80],
  [8, 8, 8, 0xff, 8, 8, 8, 8],
  [0x81, 0x42, 0x24, 0x18, 0x18, 0x24, 0x42, 0x81],
];

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    rasterSave,
    rasterRestore,
    rcAnd,
    rgnAndRect,
    rgnAnd,
    rgnMinusRect,
    rgnOrRect,
    rgnOffset,
    rgnBox,
    rop2Apply,
    rop3Apply,
    rop3Uses,
    RgbSurface,
    MonoSurface,
    DibSurface,
    monoOf,
    rasterFill,
    solidColor,
    rasterPixel,
    rasterLine,
    rasterBlit,
    rasterStretch,
    rasterGlyph,
    rasterFineGlyph,
    rasterFineCopy,
    rasterTextAdd,
    HATCH_ROWS,
  };
