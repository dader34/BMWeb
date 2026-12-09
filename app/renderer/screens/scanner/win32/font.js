/**
 * @file Fonts for the Windows layer: metrics, advance widths and crisp
 * one-bit glyphs for a LOGFONT. In a browser the glyphs come from a canvas;
 * without one, fixed metrics keep layout deterministic and glyphs are blank.
 */

/** CSS family stacks for the faces Windows programs ask for. */
const FONT_FACES = {
  'ms sans serif':
    "'MS Sans Serif', 'Microsoft Sans Serif', Tahoma, Verdana, Arial, sans-serif",
  'microsoft sans serif':
    "'Microsoft Sans Serif', Tahoma, Verdana, Arial, sans-serif",
  tahoma: 'Tahoma, Verdana, Arial, sans-serif',
  arial: 'Arial, Helvetica, sans-serif',
  verdana: 'Verdana, Tahoma, Arial, sans-serif',
  'courier new': "'Courier New', Courier, monospace",
  courier: "'Courier New', Courier, monospace",
  fixedsys: "'Courier New', Courier, monospace",
  'lucida console': "'Lucida Console', 'Courier New', monospace",
  system: 'Tahoma, Verdana, Arial, sans-serif',
  'times new roman': "'Times New Roman', Times, serif",
  wingdings: 'Wingdings, sans-serif',
  marlett: 'Marlett, sans-serif',
};

/** A LOGFONTA read from program memory. */
function readLogFont(host, p) {
  const m = host.mem;
  return {
    height: m.r32(p),
    width: m.r32(p + 4),
    escapement: m.r32(p + 8),
    weight: m.r32(p + 16) || 400,
    italic: m.r8(p + 20),
    underline: m.r8(p + 21),
    strike: m.r8(p + 22),
    charset: m.r8(p + 23),
    pitch: m.r8(p + 27),
    face: host.str(p + 28, 32) || '',
  };
}

class Win32Fonts {
  /**
   * @param {{createCanvas?: (w: number, h: number) => any}} [opts] - a
   *   canvas maker; without one, glyphs are blank
   */
  constructor(opts = {}) {
    this.makeCanvas = opts.createCanvas || null;
    this.cache = new Map();
    this.ctx = null;
    /**
     * The page may choose how a font is drawn: (lf, fixed) => null, or
     * {family, weight?, scale?} (a CSS family, a CSS weight in place of the
     * font's own, a factor on its size). Call reset() after changing what
     * it answers.
     */
    this.faceFor = null;
  }

  /** Forget the rendered fonts, so they are made again. */
  reset() {
    this.cache.clear();
  }

  /** @private */
  key(lf) {
    return `${lf.face.toLowerCase()}|${lf.height}|${lf.width}|${lf.weight}|${lf.italic ? 1 : 0}|${lf.pitch & 3}`;
  }

  /** @private The rendered font for a LOGFONT, with its metrics. */
  font(lf) {
    const k = this.key(lf);
    let f = this.cache.get(k);
    if (f) return f;
    const fixed =
      (lf.pitch & 3) === 1 ||
      /courier|fixedsys|console|terminal/i.test(lf.face);
    const pick = (this.faceFor && this.faceFor(lf, fixed)) || null;
    const family =
      (pick && pick.family) ||
      FONT_FACES[lf.face.toLowerCase()] ||
      (fixed
        ? FONT_FACES['courier new']
        : `'${lf.face.replace(/'/g, '')}', ${FONT_FACES['ms sans serif']}`);
    // Cell height for positive heights, character height for negative ones; 0 means the default.
    const h = lf.height || -11;
    const em0 = h < 0 ? -h : Math.max(1, Math.round(h * 0.84));
    const em = Math.max(1, Math.round(em0 * ((pick && pick.scale) || 1)));
    const weight =
      (pick && pick.weight) || (lf.weight >= 600 ? 'bold' : 'normal');
    const style = `${lf.italic ? 'italic ' : ''}${weight}`;
    const css = `${style} ${em}px ${family}`;
    f = {
      css,
      style,
      family,
      em,
      fixed,
      glyphs: new Map(),
      fine: new Map(),
      widths: new Map(),
      bold: lf.weight >= 600,
    };
    const ctx = this.context();
    if (ctx) {
      ctx.font = css;
      const mm = ctx.measureText('Hg');
      const asc = Math.ceil(mm.fontBoundingBoxAscent ?? em * 0.9);
      const desc = Math.ceil(mm.fontBoundingBoxDescent ?? em * 0.22);
      f.ascent = asc;
      f.descent = desc;
    } else {
      f.ascent = Math.round(em * 0.91);
      f.descent = Math.max(1, Math.round(em * 0.21));
    }
    f.height = h > 0 ? Math.max(h, f.ascent + f.descent) : f.ascent + f.descent;
    if (h > 0) f.ascent = f.height - f.descent;
    f.internal = f.height - em;
    f.ave = this.measure(f, 'x');
    if (!fixed) {
      let sum = 0;
      const sample = 'abcdefghijklmnopqrstuvwxyz ';
      for (const ch of sample) sum += this.measure(f, ch);
      f.ave = Math.max(1, Math.round(sum / sample.length));
    }
    f.max = Math.max(f.ave, this.measure(f, 'W'), this.measure(f, 'M'));
    this.cache.set(k, f);
    return f;
  }

  /** @private */
  context() {
    if (this.ctx || !this.makeCanvas) return this.ctx;
    const c = this.makeCanvas(64, 64);
    this.ctx = c.getContext('2d', { willReadFrequently: true });
    return this.ctx;
  }

  /** @private */
  measure(f, ch) {
    let w = f.widths.get(ch);
    if (w !== undefined) return w;
    const ctx = this.context();
    if (ctx) {
      ctx.font = f.css;
      w = Math.round(ctx.measureText(ch).width);
    } else if (f.fixed) w = Math.round(f.em * 0.6);
    else {
      const narrow = 'iljtf.,;:!|\'"I()[] ';
      const wide = 'mwMW@%';
      w = Math.round(
        f.em *
          (narrow.includes(ch)
            ? 0.3
            : wide.includes(ch)
              ? 0.8
              : /[A-Z0-9]/.test(ch)
                ? 0.6
                : 0.5)
      );
    }
    f.widths.set(ch, w);
    return w;
  }

  /** TEXTMETRIC-style numbers for a LOGFONT. */
  metrics(lf) {
    const f = this.font(lf);
    return {
      height: f.height,
      ascent: f.ascent,
      descent: f.height - f.ascent,
      internal: f.internal,
      external: 0,
      ave: f.ave,
      max: f.max,
      weight: lf.weight,
      italic: lf.italic,
      underline: lf.underline,
      strike: lf.strike,
      fixed: f.fixed,
      charset: lf.charset,
    };
  }

  /** Advance width of one character. */
  width(lf, ch) {
    return this.measure(this.font(lf), ch);
  }

  /** Width of a string. */
  extent(lf, s) {
    const f = this.font(lf);
    let w = 0;
    for (const ch of s) w += this.measure(f, ch);
    return w;
  }

  /**
   * One-bit glyph for a character, cell-sized: {w, h, bits} with bits[y * w + x] = 1 where ink is.
   */
  glyph(lf, ch) {
    const f = this.font(lf);
    let g = f.glyphs.get(ch);
    if (g) return g;
    const w = Math.max(
      1,
      this.measure(f, ch) + (lf.italic ? Math.ceil(f.em / 4) : 0)
    );
    const h = f.height;
    const bits = new Uint8Array(w * h);
    const ctx = this.context();
    if (ctx && ch.trim()) {
      if (ctx.canvas.width < w + 4 || ctx.canvas.height < h + 4) {
        ctx.canvas.width = Math.max(ctx.canvas.width, w + 4);
        ctx.canvas.height = Math.max(ctx.canvas.height, h + 4);
      }
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w + 4, h + 4);
      ctx.font = f.css;
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(ch, 0, f.ascent);
      const img = ctx.getImageData(0, 0, w, h).data;
      // a hairline such as a small underscore never reaches full strength
      let peak = 0;
      for (let i = 0; i < w * h; i++) if (img[4 * i] > peak) peak = img[4 * i];
      const cut = peak >= 187 ? 112 : Math.max(24, peak * 0.6);
      for (let i = 0; i < w * h; i++) bits[i] = img[4 * i] >= cut ? 1 : 0;
    }
    g = { w, h, bits, adv: this.measure(f, ch) };
    f.glyphs.set(ch, g);
    return g;
  }

  /**
   * The same glyph drawn `k` times larger with smooth edges: {w, h, alpha},
   * alpha 0-255 per pixel. Null for blanks and without a canvas.
   */
  fineGlyph(lf, ch, k) {
    const f = this.font(lf);
    let g = f.fine.get(ch);
    if (g !== undefined) return g;
    g = null;
    const ctx = this.context();
    if (ctx && ch.trim()) {
      const cell = this.glyph(lf, ch);
      const w = cell.w * k;
      const h = cell.h * k;
      if (ctx.canvas.width < w + 4 || ctx.canvas.height < h + 4) {
        ctx.canvas.width = Math.max(ctx.canvas.width, w + 4);
        ctx.canvas.height = Math.max(ctx.canvas.height, h + 4);
      }
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w + 4, h + 4);
      ctx.font = `${f.style} ${f.em * k}px ${f.family}`;
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(ch, 0, f.ascent * k);
      const img = ctx.getImageData(0, 0, w, h).data;
      const alpha = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) alpha[i] = img[4 * i];
      g = { w, h, alpha };
    }
    f.fine.set(ch, g);
    return g;
  }
}

/** Code pages of the font character sets whose upper half is not Western. */
const WIN_CHARSET_CODEPAGE = {
  161: 'windows-1253',
  162: 'windows-1254',
  177: 'windows-1255',
  178: 'windows-1256',
  186: 'windows-1257',
  204: 'windows-1251',
  238: 'windows-1250',
};

/** Upper-half characters per code page, made on first use. */
const winCharsetTables = new Map();

/** Marlett's symbols, by the letter that draws each. */
const WIN_MARLETT = {
  0: '\u2013',
  1: '\u25a1',
  2: '\u2750',
  3: '\u25c0',
  4: '\u25b6',
  5: '\u25b2',
  6: '\u25bc',
  7: '\u25c2',
  8: '\u25b8',
  a: '\u2713',
  b: '\u2713',
  h: '\u2022',
  i: '\u2022',
  n: '\u25cf',
  r: '\u2715',
  t: '\u25b4',
  u: '\u25be',
};

/**
 * Text as a font of that character set shows it: the program's bytes, read
 * as Western, read again in the font's own code page.
 * @param {string} s
 * @param {number} charset
 * @param {string} [face]
 * @returns {string}
 */
function winCharsetText(s, charset, face = '') {
  // Marlett draws window symbols from letters; macOS has no Marlett
  if (/^marlett$/i.test(face))
    return [...s].map((ch) => WIN_MARLETT[ch] || ch).join('');
  const cp = WIN_CHARSET_CODEPAGE[charset];
  if (!cp || !/[\u0080-\uffff]/.test(s)) return s;
  let table = winCharsetTables.get(cp);
  if (!table) {
    table = new TextDecoder(cp).decode(
      Uint8Array.from({ length: 128 }, (_, i) => 128 + i)
    );
    winCharsetTables.set(cp, table);
  }
  let out = '';
  for (const ch of s) {
    const b = charToCp1252(ch.charCodeAt(0));
    out += b >= 128 && b < 256 ? table[b - 128] : ch;
  }
  return out;
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { winCharsetText, Win32Fonts, readLogFont, FONT_FACES };
