/**
 * @file gdi32 stand-ins: device contexts, pens, brushes, fonts, bitmaps,
 * palettes, blits, lines and text, drawn onto the surfaces in raster.js.
 *
 * - Window DCs draw on the screen surface through the window's visible
 *   region (host.wm supplies it); memory DCs draw on their bitmap.
 * - A printer DC draws on an A4 page; finished pages go to host.onPrint,
 *   and without that hook there is no printer.
 * - Metafile playback does nothing yet.
 */

const GDI_STOCK = {
  whiteBrush: 0,
  ltgrayBrush: 1,
  grayBrush: 2,
  dkgrayBrush: 3,
  blackBrush: 4,
  nullBrush: 5,
  whitePen: 6,
  blackPen: 7,
  nullPen: 8,
  oemFixedFont: 10,
  ansiFixedFont: 11,
  ansiVarFont: 12,
  systemFont: 13,
  deviceDefaultFont: 14,
  defaultPalette: 15,
  systemFixedFont: 16,
  defaultGuiFont: 17,
  dcBrush: 18,
  dcPen: 19,
};

/** The 20 reserved system palette colours (COLORREF). */
const GDI_SYSTEM_PALETTE = [
  0x000000, 0x000080, 0x008000, 0x008080, 0x800000, 0x800080, 0x808000,
  0xc0c0c0, 0xc0dcc0, 0xf0caa6, 0xf0fbff, 0xa4a0a0, 0x808080, 0x0000ff,
  0x00ff00, 0x00ffff, 0xff0000, 0xff00ff, 0xffff00, 0xffffff,
];

/** DC fields SaveDC keeps. */
const GDI_DC_STATE = [
  'pen',
  'brush',
  'font',
  'bitmap',
  'palette',
  'textColor',
  'bkColor',
  'bkMode',
  'rop2',
  'stretchMode',
  'mapMode',
  'winOrg',
  'winExt',
  'vpOrg',
  'vpExt',
  'pos',
  'brushOrg',
  'appClip',
  'textAlign',
];

/** Text alignment bits (SetTextAlign). */
const GDI_TA = { updateCp: 1, right: 2, center: 6, bottom: 8, baseline: 24 };

/** Logical units to the inch in the fixed mapping modes; y runs upwards. */
const GDI_MAP_UNITS = { 2: 254, 3: 2540, 4: 100, 5: 1000, 6: 1440 };
/** Mapping modes: one unit a pixel, and the two the program scales itself. */
const GDI_MM = { text: 1, isotropic: 7, anisotropic: 8 };
/** Dots per inch of the screen. */
const GDI_SCREEN_DPI = 96;

/** The one printer: an A4 page (millimetres) at this many dots per inch. */
const GDI_PRINTER = { name: 'BMWeb printer', mmW: 210, mmH: 297, dpi: 150 };

/** Pen dash patterns, in pixels on, off, on, off... */
const GDI_DASHES = {
  1: [18, 6],
  2: [3, 3],
  3: [9, 6, 3, 6],
  4: [9, 3, 3, 3, 3, 3],
};

/** Pictures up to this many pixels a side take the look's face colour (toolbar pictures, not photographs). */
const GDI_FACE_PICTURE_MAX = 64;

class Win32Gdi {
  /**
   * @param {Win32Host} host
   */
  constructor(host) {
    this.host = host;
    this.mem = host.mem;
    this.stock = [];
    const mk = (o) => host.newHandle(o);
    this.stock[0] = mk({
      kind: 'brush',
      style: 0,
      color: 0xffffff,
      stock: true,
    });
    this.stock[1] = mk({
      kind: 'brush',
      style: 0,
      color: 0xc0c0c0,
      stock: true,
    });
    this.stock[2] = mk({
      kind: 'brush',
      style: 0,
      color: 0x808080,
      stock: true,
    });
    this.stock[3] = mk({
      kind: 'brush',
      style: 0,
      color: 0x404040,
      stock: true,
    });
    this.stock[4] = mk({
      kind: 'brush',
      style: 0,
      color: 0x000000,
      stock: true,
    });
    this.stock[5] = mk({ kind: 'brush', style: 1, color: 0, stock: true });
    this.stock[6] = mk({
      kind: 'pen',
      style: 0,
      width: 1,
      color: 0xffffff,
      stock: true,
    });
    this.stock[7] = mk({
      kind: 'pen',
      style: 0,
      width: 1,
      color: 0x000000,
      stock: true,
    });
    this.stock[8] = mk({
      kind: 'pen',
      style: 5,
      width: 1,
      color: 0,
      stock: true,
    });
    const font = (face, height, weight = 400, pitch = 0) =>
      mk({
        kind: 'font',
        lf: {
          height,
          width: 0,
          escapement: 0,
          weight,
          italic: 0,
          underline: 0,
          strike: 0,
          charset: 0,
          pitch,
          face,
        },
        stock: true,
      });
    this.stock[10] = font('Terminal', 12, 400, 1);
    this.stock[11] = font('Courier New', -13, 400, 1);
    this.stock[12] = font('MS Sans Serif', -11);
    this.stock[13] = font('System', 16, 700);
    this.stock[14] = this.stock[13];
    this.stock[15] = mk({
      kind: 'palette',
      entries: GDI_SYSTEM_PALETTE.slice(),
      stock: true,
    });
    this.stock[16] = font('Fixedsys', 15, 400, 1);
    this.stock[17] = font('MS Sans Serif', -11);
    this.stock[18] = mk({
      kind: 'brush',
      style: 0,
      color: 0xffffff,
      stock: true,
    });
    this.stock[19] = mk({
      kind: 'pen',
      style: 0,
      width: 1,
      color: 0,
      stock: true,
    });
    /** 1x1 monochrome bitmap every new memory DC starts with */
    this.stockBitmap = mk({
      kind: 'bitmap',
      surface: new MonoSurface(1, 1),
      stock: true,
    });
  }

  // ---- device contexts ---------------------------------------------------

  /**
   * A new DC.
   * @param {object} base - {type, surface?, hwnd?, ...} the window manager's or a memory DC's fields
   */
  newDC(base) {
    const dc = Object.assign(
      {
        kind: 'dc',
        pen: this.stock[GDI_STOCK.blackPen],
        brush: this.stock[GDI_STOCK.whiteBrush],
        font: this.stock[GDI_STOCK.systemFont],
        bitmap: 0,
        palette: this.stock[GDI_STOCK.defaultPalette],
        textColor: 0,
        bkColor: 0xffffff,
        bkMode: 2,
        rop2: 13,
        stretchMode: 1,
        mapMode: 1,
        winOrg: { x: 0, y: 0 },
        winExt: { x: 1, y: 1 },
        vpOrg: { x: 0, y: 0 },
        vpExt: { x: 1, y: 1 },
        pos: { x: 0, y: 0 },
        brushOrg: { x: 0, y: 0 },
        appClip: null,
        textAlign: 0,
        saved: [],
        org: { x: 0, y: 0 },
      },
      base
    );
    if (dc.type === 'memory') dc.bitmap = this.stockBitmap;
    return this.host.newHandle(dc);
  }

  dc(h) {
    return this.host.obj(h, 'dc');
  }

  /** Surface a DC draws on. */
  surface(dc) {
    if (dc.type === 'memory') return this.host.obj(dc.bitmap).surface;
    if (dc.type === 'window' || dc.type === 'screen') return this.host.screen;
    return null;
  }

  /** Clip region of a DC in surface coordinates. */
  clip(dc) {
    let base;
    if (dc.type === 'memory') {
      const s = this.surface(dc);
      base = [{ l: 0, t: 0, r: s.w, b: s.h }];
    } else if (dc.type === 'window' || dc.type === 'screen')
      base = this.host.wm.dcVisible(dc);
    else return [];
    if (dc.appClip)
      base = rgnAnd(base, rgnOffset(dc.appClip, dc.org.x, dc.org.y));
    return base;
  }

  /** Logical point to device (DC) coordinates. */
  toDev(dc, x, y) {
    if (dc.mapMode === 1)
      return {
        x: x - dc.winOrg.x + dc.vpOrg.x,
        y: y - dc.winOrg.y + dc.vpOrg.y,
      };
    return {
      x:
        Math.round(((x - dc.winOrg.x) * dc.vpExt.x) / dc.winExt.x) + dc.vpOrg.x,
      y:
        Math.round(((y - dc.winOrg.y) * dc.vpExt.y) / dc.winExt.y) + dc.vpOrg.y,
    };
  }

  /** Device point to logical coordinates. */
  toLog(dc, x, y) {
    if (dc.mapMode === 1)
      return {
        x: x - dc.vpOrg.x + dc.winOrg.x,
        y: y - dc.vpOrg.y + dc.winOrg.y,
      };
    return {
      x:
        Math.round(((x - dc.vpOrg.x) * dc.winExt.x) / dc.vpExt.x) + dc.winOrg.x,
      y:
        Math.round(((y - dc.vpOrg.y) * dc.winExt.y) / dc.vpExt.y) + dc.winOrg.y,
    };
  }

  /** Logical rectangle to surface coordinates, normalised. */
  toSurf(dc, l, t, r, b) {
    const a = this.toDev(dc, l, t);
    const c = this.toDev(dc, r, b);
    return {
      l: Math.min(a.x, c.x) + dc.org.x,
      t: Math.min(a.y, c.y) + dc.org.y,
      r: Math.max(a.x, c.x) + dc.org.x,
      b: Math.max(a.y, c.y) + dc.org.y,
    };
  }

  /**
   * A small picture just drawn: the colour the program gives its own
   * windows follows the look there too (host.ownFace).
   */
  facePicture(dc, x, y, w, h) {
    const own = this.host.ownFace;
    if (own === undefined || !this.host.modern) return;
    // on a window only: pictures put together in memory keep their colours
    if (dc.type !== 'window') return;
    if (
      Math.abs(w) > GDI_FACE_PICTURE_MAX ||
      Math.abs(h) > GDI_FACE_PICTURE_MAX
    )
      return;
    const s = this.surface(dc);
    if (!s || !s.px) return;
    const rc = this.toSurf(dc, x, y, x + w, y + h);
    const face = WIN_SYSCOLORS[15];
    // black lines would not show on the dark look's face
    const ink = this.host.look === 'dark' ? WIN_SYSCOLORS[18] : 0;
    for (const c of this.clip(dc)) {
      const a = rcAnd(c, rc);
      if (!a) continue;
      const x1 = Math.min(a.r, s.w);
      for (let py = Math.max(a.t, 0); py < Math.min(a.b, s.h); py++)
        for (let px = Math.max(a.l, 0); px < x1; px++) {
          const i = py * s.w + px;
          if (s.px[i] === own) s.px[i] = face;
          else if (s.px[i] === 0) s.px[i] = ink;
        }
    }
  }

  /** Colour value of a COLORREF (palette-relative forms reduced to RGB). */
  rgb(c, use, dc = null) {
    c >>>= 0;
    c = c >>> 24 === 1 ? (GDI_SYSTEM_PALETTE[c & 0xffff] ?? 0) : c & 0xffffff;
    // the colour a program gives its own windows follows the look (host.ownFace)
    if (c === this.host.ownFace && this.host.modern) return WIN_SYSCOLORS[15];
    // the page may show a program's own colours differently in a look
    // (host.lookColor; `use` is 'text' for the colour of text, `dc` where it goes)
    return this.host.lookColor ? this.host.lookColor(c, use, dc) : c;
  }

  /**
   * Brush colour at surface pixels, or null for a hollow brush. Hatched
   * brushes in transparent mode leave gaps (the function returns -1 there).
   */
  brushFn(dc, hb) {
    const b = this.host.obj(hb, 'brush');
    if (!b || b.style === 1) return null;
    if (b.style === 0) return solidColor(this.rgb(b.color, 'back', dc));
    const ox = dc.org.x + dc.brushOrg.x;
    const oy = dc.org.y + dc.brushOrg.y;
    if (b.style === 2) {
      const rows = HATCH_ROWS[b.hatch] || HATCH_ROWS[0];
      const fg = this.rgb(b.color);
      const bg = dc.bkMode === 2 ? this.rgb(dc.bkColor) : -1;
      return (x, y) =>
        (rows[(y - oy) & 7] >> (7 - ((x - ox) & 7))) & 1 ? fg : bg;
    }
    // the brush's own copy; the bitmap may be gone or changed
    const s = b.pattern;
    if (!s) return solidColor(0);
    const fg = this.rgb(dc.textColor, 'text');
    const bg = this.rgb(dc.bkColor);
    return (x, y) => {
      const px = (((x - ox) % s.w) + s.w) % s.w;
      const py = (((y - oy) % s.h) + s.h) % s.h;
      const v = s.get(px, py);
      return s.mono ? (v ? bg : fg) : v;
    };
  }

  /**
   * A copy of a bitmap's pixels for a pattern brush to keep.
   * @returns {{w: number, h: number, mono: boolean, get: function(number, number): number}}
   */
  patternOf(surface) {
    const { w, h } = surface;
    const px = new Uint32Array(Math.max(w * h, 1));
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) px[y * w + x] = surface.get(x, y);
    return { w, h, mono: !!surface.mono, get: (x, y) => px[y * w + x] };
  }

  /** Fill a logical rectangle with a brush (r and b exclusive). */
  fill(dc, l, t, r, b, hb, rop2 = 13) {
    if (dc.skin) return;
    const s = this.surface(dc);
    const f = this.brushFn(dc, hb);
    if (!s || !f) return;
    const rc = this.toSurf(dc, l, t, r, b);
    if (f.solid === undefined) {
      const g = f;
      const clip = this.clip(dc);
      for (let y = rc.t; y < rc.b; y++)
        for (let x = rc.l; x < rc.r; x++) {
          const c = g(x, y);
          if (c >= 0) rasterPixel(s, clip, x, y, c, rop2);
        }
      return;
    }
    rasterFill(s, this.clip(dc), rc, f, rop2);
  }

  /** Draw with the DC's pen from one logical point to another, last point excluded. */
  line(dc, x0, y0, x1, y1, clip = this.clip(dc)) {
    if (dc.skin) return;
    const pen = this.host.obj(dc.pen, 'pen');
    const s = this.surface(dc);
    if (!pen || pen.style === 5 || !s) return;
    const a = this.toDev(dc, x0, y0);
    const b = this.toDev(dc, x1, y1);
    const c = this.rgb(pen.color);
    const ox = dc.org.x;
    const oy = dc.org.y;
    const w = Math.max(1, pen.width | 0);
    const dash = pen.width <= 1 ? GDI_DASHES[pen.style] : null;
    const alt = pen.style === 8;
    const bk = dc.bkMode === 2 ? this.rgb(dc.bkColor) : -1;
    const half = (w - 1) >> 1;
    const total = dash ? dash.reduce((p, q) => p + q, 0) : 0;
    rasterLine(a.x + ox, a.y + oy, b.x + ox, b.y + oy, (x, y, i) => {
      let col = c;
      if (alt && i & 1) return;
      if (dash) {
        let k = (i + (pen.phase || 0)) % total;
        let on = true;
        for (const seg of dash) {
          if (k < seg) break;
          k -= seg;
          on = !on;
        }
        if (!on) {
          if (bk < 0) return;
          col = bk;
        }
      }
      if (w === 1) rasterPixel(s, clip, x, y, col, dc.rop2);
      else
        rasterFill(
          s,
          clip,
          { l: x - half, t: y - half, r: x - half + w, b: y - half + w },
          solidColor(col),
          dc.rop2
        );
    });
  }

  /** Draw text at a logical point with the DC's font and colours. */
  text(dc, x, y, str, opts = {}) {
    const host = this.host;
    // the page may reword what is shown (host.textFilter); spaced-out text is left alone
    if (host.textFilter && !opts.dx) str = host.textFilter(str);
    const s = this.surface(dc);
    if (!s) return;
    const f = host.obj(dc.font, 'font');
    const lf = f.lf;
    str = winCharsetText(str, lf.charset, lf.face);
    const fonts = host.fonts;
    const tm = fonts.metrics(lf);
    let clip = this.clip(dc);
    if (opts.clipRect)
      clip = rgnAndRect(
        clip,
        this.toSurf(
          dc,
          opts.clipRect.l,
          opts.clipRect.t,
          opts.clipRect.r,
          opts.clipRect.b
        )
      );
    const p = this.toDev(dc, x, y);
    let px = p.x + dc.org.x;
    let py = p.y + dc.org.y;
    const fg = dc.skin ? dc.skin.ink : this.rgb(dc.textColor, 'text', dc);
    const widths = [];
    for (let i = 0; i < str.length; i++)
      widths.push(opts.dx ? opts.dx[i] : fonts.width(lf, str[i]));
    const total = widths.reduce((a, b) => a + b, 0);
    // the point given is the text's left, centre or right, and its top, base line or bottom
    const align = opts.align || 0;
    if ((align & GDI_TA.center) === GDI_TA.center) px -= total >> 1;
    else if (align & GDI_TA.right) px -= total;
    if ((align & GDI_TA.baseline) === GDI_TA.baseline) py -= tm.ascent;
    else if (align & GDI_TA.bottom) py -= tm.height;
    if (dc.bkMode === 2 && !opts.noBack && !dc.skin)
      rasterFill(
        s,
        clip,
        { l: px, t: py, r: px + total, b: py + tm.height },
        solidColor(this.rgb(dc.bkColor))
      );
    const x0 = px;
    const k = s.px ? RgbSurface.scale : 1;
    // the same text drawn again would thicken the smooth glyphs, so a repeat
    // leaves the sharper copy alone
    let smooth = k > 1;
    if (smooth && dc.bkMode !== 2) {
      const stamp = [
        x0,
        py,
        str,
        JSON.stringify(lf),
        fg,
        clip.map((c) => `${c.l},${c.t},${c.r},${c.b}`).join(';'),
      ].join('|');
      if (s.textStamps && s.textStamps.has(stamp)) smooth = false;
      else
        (s.textStamps || (s.textStamps = new Map())).set(stamp, {
          l: x0,
          t: py,
          r: x0 + total,
          b: py + tm.height,
        });
    }
    // the sharper copy takes the smooth glyphs; it is kept while the plain ones go in under it
    if (k > 1) s.keepFine = true;
    for (let i = 0; i < str.length; i++) {
      const fine = smooth ? fonts.fineGlyph(lf, str[i], k) : null;
      if (fine) rasterFineGlyph(s, clip, px, py, fine, fg);
      rasterGlyph(s, clip, px, py, fonts.glyph(lf, str[i]), fg);
      px += widths[i];
    }
    if (str.length) s.touch(x0, py, px + tm.height, py + tm.height);
    s.keepFine = false;
    if (lf.underline)
      rasterFill(
        s,
        clip,
        { l: x0, t: py + tm.ascent + 1, r: px, b: py + tm.ascent + 2 },
        solidColor(fg)
      );
    if (lf.strike) {
      const sy = py + tm.ascent - Math.round(tm.ascent / 3);
      rasterFill(s, clip, { l: x0, t: sy, r: px, b: sy + 1 }, solidColor(fg));
    }
    // kept for copying, where the page asks for it
    if (host.keepText && str.length) {
      const xs = [x0];
      for (const w of widths) xs.push(xs[xs.length - 1] + w);
      rasterTextAdd(s, clip, { t: py, b: py + tm.height, str, xs });
    }
    return total;
  }

  /** Width of text in the DC's font. */
  extent(dc, str) {
    const f = this.host.obj(dc.font, 'font');
    return {
      cx: this.host.fonts.extent(
        f.lf,
        winCharsetText(str, f.lf.charset, f.lf.face)
      ),
      cy: this.host.fonts.metrics(f.lf).height,
    };
  }

  /** A printer DC: a memory DC drawing on a blank page. */
  newPrinterDC() {
    const P = GDI_PRINTER;
    const w = Math.round((P.mmW * P.dpi) / 25.4);
    const h = Math.round((P.mmH * P.dpi) / 25.4);
    const h0 = this.newDC({ type: 'memory', printer: { w, h, doc: null } });
    this.blankPage(this.dc(h0));
    return h0;
  }

  /** Give a printer DC a new white page. */
  blankPage(dc) {
    const page = this.newBitmap(dc.printer.w, dc.printer.h, false);
    this.host.obj(page).surface.px.fill(0xffffff);
    if (dc.bitmap !== this.stockBitmap) this.host.closeHandle(dc.bitmap);
    dc.bitmap = page;
  }

  /** The finished page of a printer DC as {w, h, px} (px 0x00BBGGRR). */
  takePage(dc) {
    const s = this.surface(dc);
    const k = s.hi ? RgbSurface.scale : 1;
    const W = s.w * k;
    const px = new Uint32Array(W * s.h * k);
    for (let y = 0; y < s.h * k; y++)
      for (let x = 0; x < W; x++) {
        const at = ((y / k) | 0) * s.w + ((x / k) | 0);
        px[y * W + x] = s.fine && s.fine[at] ? s.hi[y * W + x] : s.px[at];
      }
    return { w: W, h: s.h * k, px };
  }

  /** Bitmap selected into a memory DC, as an object. */
  dcBitmap(dc) {
    return dc.type === 'memory' ? this.host.obj(dc.bitmap, 'bitmap') : null;
  }

  /** Blit between DCs, logical coordinates on both sides. */
  blit(dst, x, y, w, h, src, sx, sy, sw, sh, rop) {
    const ds = this.surface(dst);
    if (!ds) return 1;
    const code = (rop >>> 16) & 0xff;
    const uses = rop3Uses(code);
    const d0 = this.toSurf(dst, x, y, x + w, y + h);
    // mirrored when the two rectangles run opposite ways on their devices
    const turned = (dc, a, b, c, d) => {
      const p = this.toDev(dc, a, b);
      const q = this.toDev(dc, a + c, b + d);
      return { x: q.x < p.x, y: q.y < p.y };
    };
    const dt = turned(dst, x, y, w, h);
    const st = src ? turned(src, sx, sy, sw, sh) : dt;
    const flipX = dt.x !== st.x;
    const flipY = dt.y !== st.y;
    let ss = null;
    let s0 = null;
    if (uses.src) {
      if (!src) return 0;
      ss = this.surface(src);
      if (!ss) return 0;
      // the page may swap what a picture shows, or leave it out (host.blitFilter)
      if (this.host.blitFilter) {
        const swap = this.host.blitFilter(ss);
        if (swap === false) return 1;
        ss = swap || ss;
      }
      s0 = this.toSurf(src, sx, sy, sx + sw, sy + sh);
      if (dst.skin) return this.skinBlit(dst, x, y, w, h, src, sx, sy, sw, sh);
    }
    const pat = uses.pat ? this.brushFn(dst, dst.brush) || solidColor(0) : null;
    const patFn = pat ? (px, py) => Math.max(0, pat(px, py)) : null;
    const conv = {};
    if (ss && ss.mono && !ds.mono)
      conv.fromMono = [this.rgb(dst.textColor, 'text'), this.rgb(dst.bkColor)];
    else if (ss && !ss.mono && ds.mono) conv.toMono = this.rgb(src.bkColor);
    const clip = this.clip(dst);
    const dw = d0.r - d0.l;
    const dh = d0.b - d0.t;
    if (ss && (s0.r - s0.l !== dw || s0.b - s0.t !== dh || flipX || flipY))
      rasterStretch(
        ds,
        clip,
        flipX ? d0.r : d0.l,
        flipY ? d0.b : d0.t,
        flipX ? -dw : dw,
        flipY ? -dh : dh,
        ss,
        s0.l,
        s0.t,
        s0.r - s0.l,
        s0.b - s0.t,
        code,
        patFn,
        conv
      );
    else
      rasterBlit(
        ds,
        clip,
        d0.l,
        d0.t,
        dw,
        dh,
        ss,
        ss ? s0.l : 0,
        ss ? s0.t : 0,
        code,
        patFn,
        conv
      );
    return 1;
  }

  /**
   * Put a button picture on a look's button face, keeping only its marks:
   * its 3D edge, its face colour and white are left out, black takes the
   * button's ink.
   */
  skinBlit(dst, x, y, w, h, src, sx, sy, sw, sh) {
    const ss = this.surface(src);
    const s0 = this.toSurf(src, sx, sy, sx + sw, sy + sh);
    const counts = new Map();
    for (let py = Math.max(s0.t, 0); py < Math.min(s0.b, ss.h); py++)
      for (let px = Math.max(s0.l, 0); px < Math.min(s0.r, ss.w); px++) {
        const c = ss.get(px, py);
        counts.set(c, (counts.get(c) || 0) + 1);
      }
    let face = -1;
    let most = 0;
    for (const [c, n] of counts) if (n > most) [face, most] = [c, n];
    const ink = dst.skin.ink;
    const edge = 2;
    return this.mixBlit(
      dst,
      x,
      y,
      w,
      h,
      src,
      sx,
      sy,
      sw,
      sh,
      (c, d, a, qx, qy) => {
        if (
          qx < s0.l + edge ||
          qy < s0.t + edge ||
          qx >= s0.r - edge ||
          qy >= s0.b - edge
        )
          return null;
        if (c === face || c === 0xffffff) return null;
        return c === 0 ? ink : c;
      }
    );
  }

  /**
   * Stretch a source rectangle onto the destination one pixel at a time.
   * @param {(s: number, d: number, a: number, qx: number, qy: number) => ?number} mix -
   *   source, destination, source alpha and source pixel to the new pixel;
   *   null keeps the destination
   */
  mixBlit(dst, x, y, w, h, src, sx, sy, sw, sh, mix) {
    const ds = this.surface(dst);
    const ss = src && this.surface(src);
    if (!ds || !ss) return 0;
    const d0 = this.toSurf(dst, x, y, x + w, y + h);
    const s0 = this.toSurf(src, sx, sy, sx + sw, sy + sh);
    const dw = d0.r - d0.l;
    const dh = d0.b - d0.t;
    const ow = s0.r - s0.l;
    const oh = s0.b - s0.t;
    if (dw <= 0 || dh <= 0 || ow <= 0 || oh <= 0) return 1;
    const alpha = ss.alpha ? (px, py) => ss.alpha(px, py) : () => 255;
    for (const c of this.clip(dst)) {
      const a = rcAnd(c, d0);
      if (!a) continue;
      const l = Math.max(a.l, 0);
      const t = Math.max(a.t, 0);
      const r = Math.min(a.r, ds.w);
      const b = Math.min(a.b, ds.h);
      for (let py = t; py < b; py++) {
        const qy = s0.t + Math.floor(((py - d0.t + 0.5) * oh) / dh);
        if (qy < 0 || qy >= ss.h) continue;
        for (let px = l; px < r; px++) {
          const qx = s0.l + Math.floor(((px - d0.l + 0.5) * ow) / dw);
          if (qx < 0 || qx >= ss.w) continue;
          const v = mix(ss.get(qx, qy), ds.get(px, py), alpha(qx, qy), qx, qy);
          if (v !== null) ds.put(px, py, v);
        }
      }
      if (l < r && t < b) ds.touch(l, t, r, b);
    }
    return 1;
  }

  // ---- bitmaps -----------------------------------------------------------

  /** Read a BITMAPINFO: {w, h, bpp, compression, palette, masks, headerSize, colors}. */
  readBmi(p, usage = 0, dc = null) {
    const m = this.mem;
    const size = m.r32(p) >>> 0;
    let w;
    let h;
    let bpp;
    let comp = 0;
    let used = 0;
    if (size === 12) {
      w = m.r16(p + 4);
      h = (m.r16(p + 6) << 16) >> 16;
      bpp = m.r16(p + 10);
    } else {
      w = m.r32(p + 4);
      h = m.r32(p + 8);
      bpp = m.r16(p + 14);
      comp = m.r32(p + 16) >>> 0;
      used = m.r32(p + 32) >>> 0;
    }
    let at = p + size;
    let masks = null;
    if (comp === 3) {
      masks = [m.r32(at) >>> 0, m.r32(at + 4) >>> 0, m.r32(at + 8) >>> 0];
      at += 12;
    }
    const n = bpp <= 8 ? used || 1 << bpp : 0;
    const palette = [];
    const pal = dc ? this.host.obj(dc.palette, 'palette') : null;
    for (let i = 0; i < n; i++) {
      if (usage === 1) {
        const idx = m.r16(at + 2 * i);
        palette.push(
          pal ? (pal.entries[idx] ?? 0) : (GDI_SYSTEM_PALETTE[idx] ?? 0)
        );
      } else if (size === 12)
        palette.push(
          m.r8(at + 3 * i + 2) |
            (m.r8(at + 3 * i + 1) << 8) |
            (m.r8(at + 3 * i) << 16)
        );
      else
        palette.push(
          m.r8(at + 4 * i + 2) |
            (m.r8(at + 4 * i + 1) << 8) |
            (m.r8(at + 4 * i) << 16)
        );
    }
    return {
      w,
      h,
      bpp,
      comp,
      palette,
      masks,
      headerSize: size,
      colorsAt: p + size + (comp === 3 ? 12 : 0),
    };
  }

  /** A device-dependent bitmap object. */
  newBitmap(w, h, mono) {
    return this.host.newHandle({
      kind: 'bitmap',
      surface: mono ? new MonoSurface(w, h) : new RgbSurface(w, h),
    });
  }

  /**
   * A DIB section made from a packed DIB (header, colours, pixels) in memory.
   * @param {object} info - the header, from readBmi
   * @param {number} at - where the header starts
   * @returns {number} the bitmap's handle, or 0
   */
  dibFromPacked(info, at) {
    const host = this.host;
    if (info.comp !== 0 && info.comp !== 3) return 0;
    const rows = Math.abs(info.h);
    const stride = ((info.w * info.bpp + 31) >> 5) << 2;
    const bits = host.heap.alloc(stride * rows);
    if (!bits) return 0;
    const from = info.colorsAt + (info.bpp <= 8 ? 4 * info.palette.length : 0);
    this.mem.u8.copyWithin(bits, from, from + stride * rows);
    const s = new DibSurface(
      this.mem,
      bits,
      info.w,
      info.h,
      info.bpp,
      info.palette,
      info.masks
    );
    return host.newHandle({ kind: 'bitmap', surface: s, dibBits: bits });
  }

  /**
   * A new bitmap holding a copy of another's pixels (CopyImage).
   * @param {number} h - the bitmap to copy
   * @param {number} cx - new width, 0 for the same
   * @param {number} cy - new height, 0 for the same
   * @param {boolean} dib - make a DIB section even from a device bitmap
   * @returns {number} the copy's handle, or 0
   */
  copyBitmap(h, cx, cy, dib) {
    const host = this.host;
    const o = host.obj(h, 'bitmap');
    if (!o || !o.surface) return 0;
    const from = o.surface;
    const w = cx > 0 ? cx : from.w;
    const hh = cy > 0 ? cy : from.h;
    let to;
    let handle;
    if (from instanceof DibSurface || dib) {
      const bpp = from instanceof DibSurface ? from.bpp : from.mono ? 1 : 32;
      const stride = ((w * bpp + 31) >> 5) << 2;
      const bits = host.heap.alloc(stride * hh);
      if (!bits) return 0;
      const palette =
        from instanceof DibSurface
          ? from.palette.slice()
          : bpp === 1
            ? [0, 0xffffff]
            : [];
      to = new DibSurface(
        this.mem,
        bits,
        w,
        from instanceof DibSurface && from.topDown ? -hh : hh,
        bpp,
        palette,
        from instanceof DibSurface ? from.masks : null
      );
      handle = host.newHandle({ kind: 'bitmap', surface: to, dibBits: bits });
    } else {
      handle = this.newBitmap(w, hh, from.mono);
      to = host.obj(handle).surface;
    }
    const alpha = to.bpp === 32 && to instanceof DibSurface && from.alpha;
    for (let y = 0; y < hh; y++) {
      const sy = Math.floor((y * from.h) / hh);
      for (let x = 0; x < w; x++) {
        const sx = Math.floor((x * from.w) / w);
        to.put(x, y, from.get(sx, sy));
        if (alpha) this.mem.u8[to.row(y) + 4 * x + 3] = from.alpha(sx, sy);
      }
    }
    to.touch(0, 0, w, hh);
    return handle;
  }

  /** Copy DIB pixels (from program memory) onto a surface, rows from `start`. */
  dibToSurface(info, bits, surface, start = 0, lines = Math.abs(info.h)) {
    const src = new DibSurface(
      this.mem,
      bits,
      info.w,
      info.h < 0 ? -lines : lines,
      info.bpp,
      info.palette,
      info.masks
    );
    const top = info.h < 0;
    for (let k = 0; k < lines; k++) {
      const y = top ? start + k : Math.abs(info.h) - 1 - (start + k);
      const sy = top ? k : lines - 1 - k;
      if (y < 0 || y >= surface.h) continue;
      for (let x = 0; x < Math.min(info.w, surface.w); x++)
        surface.put(x, y, src.get(x, sy));
    }
  }
}

/**
 * GetDeviceCaps for the printer.
 * @param {{w: number, h: number}} p - the page in dots
 * @param {number} i - the cap's index
 */
function printerCaps(p, i) {
  const P = GDI_PRINTER;
  const caps = {
    2: 2, // a raster printer
    4: P.mmW,
    6: P.mmH,
    8: p.w,
    10: p.h,
    12: 24,
    14: 1,
    24: -1,
    38: 0x7e99,
    88: P.dpi,
    90: P.dpi,
    110: p.w,
    111: p.h,
  };
  return caps[i] || 0;
}

/**
 * Install gdi32 stand-ins.
 * @param {Win32Host} host
 */
function win32Gdi32(host) {
  const gdi = (host.gdi = new Win32Gdi(host));
  const m = host.mem;
  const D = (h) => gdi.dc(h);
  const pt = (p, x, y) => {
    if (p) {
      m.w32(p, x);
      m.w32(p + 4, y);
    }
  };
  const select = (dc, slot, h) => {
    const old = dc[slot];
    dc[slot] = h;
    return old;
  };
  /** MM_ISOTROPIC: shrink the viewport so both axes scale alike. */
  const sameScale = (dc) => {
    if (dc.mapMode !== GDI_MM.isotropic) return;
    const ask = dc.vpAsked || dc.vpExt;
    const k = Math.min(
      Math.abs(ask.x / dc.winExt.x),
      Math.abs(ask.y / dc.winExt.y)
    );
    const side = (a, w) =>
      Math.sign(a) * Math.max(1, Math.round(Math.abs(w) * k));
    dc.vpExt = { x: side(ask.x, dc.winExt.x), y: side(ask.y, dc.winExt.y) };
  };
  /** A brush that paints a copy of a bitmap, or 0. */
  const patternBrush = (bitmap) => {
    const bm = host.obj(bitmap, 'bitmap');
    if (!bm) return 0;
    return host.newHandle({
      kind: 'brush',
      style: 3,
      color: 0,
      bitmap,
      pattern: gdi.patternOf(bm.surface),
    });
  };

  const textExtent = (h, s, n, p) => {
    const dc = D(h);
    if (!dc) return 0;
    const e = gdi.extent(dc, n ? String.fromCharCode(...m.read(s, n)) : '');
    m.w32(p, e.cx);
    m.w32(p + 4, e.cy);
    return 1;
  };

  host.define('gdi32.dll', {
    // ---- DCs
    CreateCompatibleDC: [
      1,
      function (h) {
        return gdi.newDC({ type: 'memory', ref: h });
      },
    ],
    CreateDCA: [
      4,
      function (driver, device) {
        const d = (this.str(driver) || '').toUpperCase();
        if (d === 'DISPLAY' || (!driver && !device))
          return gdi.newDC({ type: 'screen' });
        return this.onPrint ? gdi.newPrinterDC() : 0;
      },
    ],
    CreateICA: [
      4,
      function (driver) {
        const d = (this.str(driver) || '').toUpperCase();
        if (d === 'DISPLAY') return gdi.newDC({ type: 'info' });
        return this.onPrint ? gdi.newPrinterDC() : 0;
      },
    ],
    DeleteDC: [
      1,
      function (h) {
        const dc = D(h);
        if (dc && dc.printer) this.closeHandle(dc.bitmap);
        return this.closeHandle(h) ? 1 : 0;
      },
    ],
    SaveDC: [
      1,
      function (h) {
        const dc = D(h);
        if (!dc) return 0;
        const st = {};
        for (const k of GDI_DC_STATE)
          st[k] =
            dc[k] && typeof dc[k] === 'object'
              ? JSON.parse(JSON.stringify(dc[k]))
              : dc[k];
        dc.saved.push(st);
        return dc.saved.length;
      },
    ],
    RestoreDC: [
      2,
      function (h, n) {
        const dc = D(h);
        if (!dc) return 0;
        n |= 0;
        const k = n < 0 ? dc.saved.length + n : n - 1;
        if (k < 0 || k >= dc.saved.length) return 0;
        const st = dc.saved[k];
        // the bitmap put back is this DC's again; the one let go is free
        if (st.bitmap !== dc.bitmap) {
          const now = this.obj(dc.bitmap, 'bitmap');
          if (now && now.selectedIn === h) now.selectedIn = 0;
          const back = this.obj(st.bitmap, 'bitmap');
          if (back && !back.stock) back.selectedIn = h;
        }
        Object.assign(dc, st);
        dc.saved.length = k;
        return 1;
      },
    ],
    GetDCOrgEx: [
      2,
      function (h, p) {
        const dc = D(h);
        if (!dc) return 0;
        pt(p, dc.org.x, dc.org.y);
        return 1;
      },
    ],
    GetDeviceCaps: [
      2,
      function (h, i) {
        const dc = D(h);
        if (dc && dc.printer) return printerCaps(dc.printer, i);
        const scr = this.screen;
        switch (i) {
          case 2:
            return 1;
          case 4:
            return Math.round((scr.w * 254) / 960);
          case 6:
            return Math.round((scr.h * 254) / 960);
          case 8:
            return scr.w;
          case 10:
            return scr.h;
          case 12: {
            const b = dc && dc.type === 'memory' ? gdi.dcBitmap(dc) : null;
            return b && b.surface.mono ? 1 : 32;
          }
          case 14:
            return 1;
          case 24:
            return -1;
          case 38:
            return 0x7e99;
          case 40:
            return 36;
          case 42:
            return 36;
          case 44:
            return 51;
          case 88:
          case 90:
            return 96;
          case 104:
            return 0;
          case 106:
            return 20;
          case 108:
            return 24;
          default:
            return 0;
        }
      },
    ],
    GdiFlush: [0, () => 1],

    // ---- objects
    GetStockObject: [1, (i) => gdi.stock[i] || 0],
    CreatePenIndirect: [
      1,
      function (p) {
        return this.newHandle({
          kind: 'pen',
          style: m.r32(p) & 0xf,
          width: m.r32(p + 4),
          color: m.r32(p + 12) >>> 0,
        });
      },
    ],
    ExtCreatePen: [
      5,
      function (style, width, lb) {
        return this.newHandle({
          kind: 'pen',
          style: style & 0xf,
          width: style & 0x10000 ? width : 1,
          color: m.r32(lb + 4) >>> 0,
          ext: style,
        });
      },
    ],
    CreateSolidBrush: [
      1,
      function (c) {
        return this.newHandle({ kind: 'brush', style: 0, color: c >>> 0 });
      },
    ],
    CreatePatternBrush: [1, patternBrush],
    CreateBrushIndirect: [
      1,
      function (p) {
        const style = m.r32(p);
        const color = m.r32(p + 4) >>> 0;
        const hatch = m.r32(p + 8) >>> 0;
        if (style === 3) return patternBrush(hatch);
        return this.newHandle({
          kind: 'brush',
          style: style === 1 ? 1 : style === 2 ? 2 : 0,
          color,
          hatch,
        });
      },
    ],
    CreateFontIndirectA: [
      1,
      function (p) {
        return this.newHandle({ kind: 'font', lf: readLogFont(this, p) });
      },
    ],
    CreatePalette: [
      1,
      function (p) {
        const n = m.r16(p + 2);
        const entries = [];
        for (let i = 0; i < n; i++)
          entries.push(
            m.r8(p + 4 + 4 * i) |
              (m.r8(p + 5 + 4 * i) << 8) |
              (m.r8(p + 6 + 4 * i) << 16)
          );
        return this.newHandle({ kind: 'palette', entries });
      },
    ],
    CreateHalftonePalette: [
      1,
      function () {
        const entries = GDI_SYSTEM_PALETTE.slice(0, 10);
        for (let r = 0; r < 6; r++)
          for (let g = 0; g < 6; g++)
            for (let b = 0; b < 6; b++)
              entries.push((r * 51) | ((g * 51) << 8) | ((b * 51) << 16));
        entries.push(...GDI_SYSTEM_PALETTE.slice(10));
        return this.newHandle({ kind: 'palette', entries });
      },
    ],
    GetPaletteEntries: [
      4,
      function (h, start, n, out) {
        const pal = this.obj(h, 'palette');
        if (!pal) return 0;
        if (!out) return pal.entries.length;
        let k = 0;
        for (; k < n && start + k < pal.entries.length; k++) {
          const c = pal.entries[start + k];
          m.w32(out + 4 * k, c & 0xffffff);
        }
        return k;
      },
    ],
    GetSystemPaletteEntries: [
      4,
      function (h, start, n, out) {
        let k = 0;
        for (; k < n && start + k < 256; k++) {
          const i = start + k;
          const c =
            i < 10
              ? GDI_SYSTEM_PALETTE[i]
              : i >= 246
                ? GDI_SYSTEM_PALETTE[i - 236]
                : 0;
          if (out) m.w32(out + 4 * k, c);
        }
        return k;
      },
    ],
    SelectPalette: [
      3,
      function (h, hp) {
        const dc = D(h);
        return dc ? select(dc, 'palette', hp) : 0;
      },
    ],
    RealizePalette: [1, () => 0],
    UnrealizeObject: [1, () => 1],
    SelectObject: [
      2,
      function (h, obj) {
        const dc = D(h);
        const o = this.obj(obj);
        if (!dc || !o) return 0;
        switch (o.kind) {
          case 'pen':
            return select(dc, 'pen', obj);
          case 'brush':
            return select(dc, 'brush', obj);
          case 'font':
            return select(dc, 'font', obj);
          case 'bitmap': {
            if (dc.type !== 'memory') return 0;
            if (
              !o.stock &&
              o.selectedIn &&
              o.selectedIn !== h &&
              this.obj(o.selectedIn, 'dc')
            )
              return 0;
            const old = dc.bitmap;
            const ob = this.obj(old);
            if (ob) ob.selectedIn = 0;
            dc.bitmap = obj;
            if (!o.stock) o.selectedIn = h;
            dc.appClip = null;
            return old;
          }
          case 'rgn':
          case 'region':
            dc.appClip = o.rects
              .filter((r) => r.r > r.l && r.b > r.t)
              .map((r) => ({ ...r }));
            return Math.min(dc.appClip.length, 2) + 1;
        }
        return 0;
      },
    ],
    DeleteObject: [
      1,
      function (h) {
        const o = this.obj(h);
        if (!o || o.stock) return o ? 1 : 0;
        // an object a DC still has selected is not deleted
        for (const d of this.handles.values())
          if (
            d.kind === 'dc' &&
            (d.pen === h || d.brush === h || d.font === h || d.bitmap === h)
          )
            return 0;
        if (o.kind === 'bitmap' && o.dibBits) this.heap.free(o.dibBits);
        this.closeHandle(h);
        return 1;
      },
    ],
    GetObjectA: [
      3,
      function (h, size, p) {
        const o = this.obj(h);
        if (!o) return 0;
        switch (o.kind) {
          case 'pen':
            if (!p) return 16;
            m.w32(p, o.style);
            m.w32(p + 4, o.width);
            m.w32(p + 8, 0);
            m.w32(p + 12, o.color);
            return 16;
          case 'brush':
            if (!p) return 12;
            m.w32(p, o.style);
            m.w32(p + 4, o.color);
            m.w32(p + 8, o.style === 3 ? o.bitmap : o.hatch || 0);
            return 12;
          case 'font': {
            if (!p) return 60;
            const lf = o.lf;
            m.fill(p, Math.min(size, 60), 0);
            m.w32(p, lf.height);
            m.w32(p + 4, lf.width);
            m.w32(p + 8, lf.escapement);
            m.w32(p + 16, lf.weight);
            m.w8(p + 20, lf.italic);
            m.w8(p + 21, lf.underline);
            m.w8(p + 22, lf.strike);
            m.w8(p + 23, lf.charset);
            m.w8(p + 27, lf.pitch);
            this.putStr(p + 28, lf.face, 32);
            return Math.min(size, 60);
          }
          case 'palette':
            if (p) m.w16(p, o.entries.length);
            return 2;
          case 'bitmap': {
            const s = o.surface;
            const dib = s instanceof DibSurface;
            const want = dib && size >= 84 ? 84 : 24;
            if (!p) return want;
            m.fill(p, Math.min(size, want), 0);
            m.w32(p + 4, s.w);
            m.w32(p + 8, s.h);
            m.w32(
              p + 12,
              dib ? s.stride : s.mono ? ((s.w + 15) >> 4) * 2 : s.w * 4
            );
            m.w16(p + 16, 1);
            m.w16(p + 18, s.bpp);
            m.w32(p + 20, dib ? s.bitsAt : 0);
            if (want === 84) {
              m.w32(p + 24, 40);
              m.w32(p + 28, s.w);
              m.w32(p + 32, s.topDown ? -s.h : s.h);
              m.w16(p + 36, 1);
              m.w16(p + 38, s.bpp);
              m.w32(p + 40, s.masks && s.bpp !== 16 ? 3 : 0);
              m.w32(p + 44, s.stride * s.h);
              m.w32(p + 56, s.bpp <= 8 ? s.palette.length : 0);
              if (s.masks) s.masks.forEach((v, i) => m.w32(p + 64 + 4 * i, v));
            }
            return want;
          }
        }
        return 0;
      },
    ],

    // ---- bitmaps
    CreateCompatibleBitmap: [
      3,
      function (h, w, hh) {
        const dc = D(h);
        const cur = dc && dc.type === 'memory' ? gdi.dcBitmap(dc) : null;
        const mono = !!(cur && cur.surface.mono);
        return gdi.newBitmap(Math.max(w | 0, 1), Math.max(hh | 0, 1), mono);
      },
    ],
    CreateBitmap: [
      5,
      function (w, hh, planes, bpp, bits) {
        w = Math.max(w | 0, 1);
        hh = Math.max(hh | 0, 1);
        const handle = gdi.newBitmap(w, hh, bpp === 1);
        const s = this.obj(handle).surface;
        if (bits) {
          if (bpp === 1) {
            const stride = ((w + 15) >> 4) * 2;
            for (let y = 0; y < hh; y++)
              for (let x = 0; x < w; x++)
                s.bits[y * w + x] =
                  (m.r8(bits + y * stride + (x >> 3)) >> (7 - (x & 7))) & 1;
          } else if (bpp === 32 || bpp === 24) {
            const bytes = bpp >> 3;
            const stride = (((w * bpp + 15) >> 4) * 2) >>> 0;
            for (let y = 0; y < hh; y++)
              for (let x = 0; x < w; x++) {
                const a = bits + y * stride + bytes * x;
                s.put(x, y, m.r8(a + 2) | (m.r8(a + 1) << 8) | (m.r8(a) << 16));
              }
          }
        }
        return handle;
      },
    ],
    CreateDIBSection: [
      6,
      function (h, bmi, usage, ppBits) {
        const info = gdi.readBmi(bmi, usage, D(h));
        if (info.w <= 0 || !info.h || ![1, 4, 8, 16, 24, 32].includes(info.bpp))
          return 0;
        const stride = ((info.w * info.bpp + 31) >> 5) << 2;
        const bits = this.heap.alloc(stride * Math.abs(info.h));
        if (!bits) return 0;
        if (ppBits) m.w32(ppBits, bits);
        const s = new DibSurface(
          m,
          bits,
          info.w,
          info.h,
          info.bpp,
          info.palette,
          info.masks
        );
        return this.newHandle({ kind: 'bitmap', surface: s, dibBits: bits });
      },
    ],
    CreateDIBitmap: [
      6,
      function (h, bih, init, bits, bmi, usage) {
        const head = gdi.readBmi(bih, 0);
        const handle = gdi.newBitmap(
          Math.max(head.w, 1),
          Math.max(Math.abs(head.h), 1),
          false
        );
        if (init & 4 && bits && bmi)
          gdi.dibToSurface(
            gdi.readBmi(bmi, usage, D(h)),
            bits,
            this.obj(handle).surface
          );
        return handle;
      },
    ],
    GetDIBits: [
      7,
      function (h, hbm, start, lines, bits, bmi, usage) {
        const o = this.obj(hbm, 'bitmap');
        if (!o) return 0;
        const s = o.surface;
        const bpp = m.r16(bmi + 14);
        if (!bpp) {
          m.w32(bmi + 4, s.w);
          m.w32(bmi + 8, s.h);
          m.w16(bmi + 12, 1);
          m.w16(bmi + 14, s.bpp === 1 ? 1 : 32);
          m.w32(bmi + 16, 0);
          m.w32(
            bmi + 20,
            (((s.w * (s.bpp === 1 ? 1 : 32) + 31) >> 5) << 2) * s.h
          );
          return s.h;
        }
        const info = gdi.readBmi(bmi, usage, D(h));
        if (bpp <= 8) {
          const pal =
            s.palette && s.bpp === bpp
              ? s.palette
              : s.mono || bpp === 1
                ? [0, 0xffffff]
                : GDI_SYSTEM_PALETTE;
          const n = Math.min(pal.length, 1 << bpp);
          for (let i = 0; i < 1 << bpp; i++) {
            const c = pal[i] ?? 0;
            m.w32(
              info.colorsAt + 4 * i,
              ((c & 0xff) << 16) | (c & 0xff00) | ((c >> 16) & 0xff)
            );
          }
          info.palette = pal.slice(0, n);
        }
        if (!bits) {
          m.w32(bmi + 20, (((s.w * bpp + 31) >> 5) << 2) * s.h);
          return s.h;
        }
        const height = Math.abs(info.h) || s.h;
        const dst = new DibSurface(
          m,
          bits,
          s.w,
          info.h < 0 ? -height : height,
          bpp,
          info.palette,
          info.masks
        );
        const top = info.h < 0;
        let n = 0;
        for (let k = 0; k < lines; k++) {
          const row = start + k;
          if (row >= s.h) break;
          const sy = top ? row : s.h - 1 - row;
          const dy = top ? k : height - 1 - k;
          if (dy < 0 || dy >= height) break;
          for (let x = 0; x < s.w; x++) dst.put(x, dy, s.get(x, sy));
          n++;
        }
        return n;
      },
    ],
    GetBitmapBits: [
      3,
      function (hbm, n, bits) {
        const o = this.obj(hbm, 'bitmap');
        if (!o) return 0;
        const s = o.surface;
        const stride = s.mono ? ((s.w + 15) >> 4) * 2 : s.w * 4;
        const total = Math.min(n, stride * s.h);
        if (!bits) return stride * s.h;
        for (let y = 0; y < s.h && y * stride < total; y++) {
          if (s.mono) {
            for (let xb = 0; xb < stride; xb++) {
              let v = 0;
              for (let b = 0; b < 8; b++) {
                const x = xb * 8 + b;
                if (x < s.w && s.get(x, y)) v |= 0x80 >> b;
              }
              m.w8(bits + y * stride + xb, v);
            }
          } else
            for (let x = 0; x < s.w; x++) {
              const c = s.get(x, y);
              m.w32(
                bits + y * stride + 4 * x,
                ((c & 0xff) << 16) | (c & 0xff00) | ((c >> 16) & 0xff)
              );
            }
        }
        return total;
      },
    ],
    GetDIBColorTable: [
      4,
      function (h, start, n, out) {
        const b = gdi.dcBitmap(D(h));
        const s = b && b.surface;
        if (!s || !(s instanceof DibSurface) || s.bpp > 8) return 0;
        let k = 0;
        for (; k < n && start + k < s.palette.length; k++) {
          const c = s.palette[start + k];
          m.w32(
            out + 4 * k,
            ((c & 0xff) << 16) | (c & 0xff00) | ((c >> 16) & 0xff)
          );
        }
        return k;
      },
    ],
    SetDIBColorTable: [
      4,
      function (h, start, n, src) {
        const b = gdi.dcBitmap(D(h));
        const s = b && b.surface;
        if (!s || !(s instanceof DibSurface) || s.bpp > 8) return 0;
        let k = 0;
        for (; k < n && start + k < 1 << s.bpp; k++)
          s.palette[start + k] =
            m.r8(src + 4 * k + 2) |
            (m.r8(src + 4 * k + 1) << 8) |
            (m.r8(src + 4 * k) << 16);
        s.near.clear();
        s.mono = s.bpp === 1 && s.palette[0] === 0 && s.palette[1] === 0xffffff;
        return k;
      },
    ],

    // ---- state
    SetBkColor: [
      2,
      function (h, c) {
        const dc = D(h);
        return dc ? select(dc, 'bkColor', c >>> 0) : -1;
      },
    ],
    SetTextColor: [
      2,
      function (h, c) {
        const dc = D(h);
        return dc ? select(dc, 'textColor', c >>> 0) : -1;
      },
    ],
    SetBkMode: [
      2,
      function (h, v) {
        const dc = D(h);
        return dc ? select(dc, 'bkMode', v) : 0;
      },
    ],
    SetROP2: [
      2,
      function (h, v) {
        const dc = D(h);
        return dc ? select(dc, 'rop2', v) : 0;
      },
    ],
    SetStretchBltMode: [
      2,
      function (h, v) {
        const dc = D(h);
        return dc ? select(dc, 'stretchMode', v) : 0;
      },
    ],
    SetMapMode: [
      2,
      function (h, v) {
        const dc = D(h);
        if (!dc) return 0;
        const old = select(dc, 'mapMode', v);
        const units = GDI_MAP_UNITS[v];
        if (v === GDI_MM.text) {
          dc.winExt = { x: 1, y: 1 };
          dc.vpExt = { x: 1, y: 1 };
        } else if (units) {
          // a fixed size to the unit, y upwards
          const dpi = dc.printer ? GDI_PRINTER.dpi : GDI_SCREEN_DPI;
          dc.winExt = { x: units, y: units };
          dc.vpExt = { x: dpi, y: -dpi };
        }
        dc.vpAsked = null;
        return old;
      },
    ],
    SetWindowOrgEx: [
      4,
      function (h, x, y, old) {
        const dc = D(h);
        if (!dc) return 0;
        pt(old, dc.winOrg.x, dc.winOrg.y);
        dc.winOrg = { x: x | 0, y: y | 0 };
        return 1;
      },
    ],
    GetWindowOrgEx: [
      2,
      function (h, p) {
        const dc = D(h);
        if (!dc) return 0;
        pt(p, dc.winOrg.x, dc.winOrg.y);
        return 1;
      },
    ],
    SetViewportOrgEx: [
      4,
      function (h, x, y, old) {
        const dc = D(h);
        if (!dc) return 0;
        pt(old, dc.vpOrg.x, dc.vpOrg.y);
        dc.vpOrg = { x: x | 0, y: y | 0 };
        return 1;
      },
    ],
    SetWindowExtEx: [
      4,
      function (h, x, y, old) {
        const dc = D(h);
        if (!dc) return 0;
        pt(old, dc.winExt.x, dc.winExt.y);
        if (dc.mapMode >= GDI_MM.isotropic && x && y) {
          dc.winExt = { x: x | 0, y: y | 0 };
          sameScale(dc);
        }
        return 1;
      },
    ],
    SetViewportExtEx: [
      4,
      function (h, x, y, old) {
        const dc = D(h);
        if (!dc) return 0;
        pt(old, dc.vpExt.x, dc.vpExt.y);
        if (dc.mapMode >= GDI_MM.isotropic && x && y) {
          dc.vpExt = { x: x | 0, y: y | 0 };
          dc.vpAsked = { ...dc.vpExt };
          sameScale(dc);
        }
        return 1;
      },
    ],
    SetBrushOrgEx: [
      4,
      function (h, x, y, old) {
        const dc = D(h);
        if (!dc) return 0;
        pt(old, dc.brushOrg.x, dc.brushOrg.y);
        dc.brushOrg = { x: x | 0, y: y | 0 };
        return 1;
      },
    ],
    GetBrushOrgEx: [
      2,
      function (h, p) {
        const dc = D(h);
        if (!dc) return 0;
        pt(p, dc.brushOrg.x, dc.brushOrg.y);
        return 1;
      },
    ],
    GetCurrentPositionEx: [
      2,
      function (h, p) {
        const dc = D(h);
        if (!dc) return 0;
        pt(p, dc.pos.x, dc.pos.y);
        return 1;
      },
    ],

    // ---- clipping
    IntersectClipRect: [
      5,
      function (h, l, t, r, b) {
        const dc = D(h);
        if (!dc) return 0;
        const a = gdi.toDev(dc, l | 0, t | 0);
        const c = gdi.toDev(dc, r | 0, b | 0);
        const rc = {
          l: Math.min(a.x, c.x),
          t: Math.min(a.y, c.y),
          r: Math.max(a.x, c.x),
          b: Math.max(a.y, c.y),
        };
        dc.appClip = dc.appClip
          ? rgnAndRect(dc.appClip, rc)
          : rc.l < rc.r && rc.t < rc.b
            ? [rc]
            : [];
        return dc.appClip.length ? (dc.appClip.length > 1 ? 3 : 2) : 1;
      },
    ],
    ExcludeClipRect: [
      5,
      function (h, l, t, r, b) {
        const dc = D(h);
        if (!dc) return 0;
        const a = gdi.toDev(dc, l | 0, t | 0);
        const c = gdi.toDev(dc, r | 0, b | 0);
        const rc = {
          l: Math.min(a.x, c.x),
          t: Math.min(a.y, c.y),
          r: Math.max(a.x, c.x),
          b: Math.max(a.y, c.y),
        };
        if (!dc.appClip) {
          const box = rgnBox(rgnOffset(gdi.clip(dc), -dc.org.x, -dc.org.y)) || {
            l: 0,
            t: 0,
            r: 0,
            b: 0,
          };
          dc.appClip = [
            {
              l: Math.min(box.l, -0x8000),
              t: Math.min(box.t, -0x8000),
              r: Math.max(box.r, 0x8000),
              b: Math.max(box.b, 0x8000),
            },
          ];
        }
        dc.appClip = rgnMinusRect(dc.appClip, rc);
        return dc.appClip.length ? (dc.appClip.length > 1 ? 3 : 2) : 1;
      },
    ],
    GetClipBox: [
      2,
      function (h, p) {
        const dc = D(h);
        if (!dc) return 0;
        const box = rgnBox(gdi.clip(dc));
        if (!box) {
          m.fill(p, 16, 0);
          return 1;
        }
        const a = gdi.toLog(dc, box.l - dc.org.x, box.t - dc.org.y);
        const c = gdi.toLog(dc, box.r - dc.org.x, box.b - dc.org.y);
        m.w32(p, a.x);
        m.w32(p + 4, a.y);
        m.w32(p + 8, c.x);
        m.w32(p + 12, c.y);
        return 2;
      },
    ],
    RectVisible: [
      2,
      function (h, p) {
        const dc = D(h);
        if (!dc) return 0;
        const rc = gdi.toSurf(
          dc,
          m.r32(p),
          m.r32(p + 4),
          m.r32(p + 8),
          m.r32(p + 12)
        );
        return rgnAndRect(gdi.clip(dc), rc).length ? 1 : 0;
      },
    ],

    // ---- drawing
    MoveToEx: [
      4,
      function (h, x, y, old) {
        const dc = D(h);
        if (!dc) return 0;
        pt(old, dc.pos.x, dc.pos.y);
        dc.pos = { x: x | 0, y: y | 0 };
        return 1;
      },
    ],
    LineTo: [
      3,
      function (h, x, y) {
        const dc = D(h);
        if (!dc) return 0;
        gdi.line(dc, dc.pos.x, dc.pos.y, x | 0, y | 0);
        dc.pos = { x: x | 0, y: y | 0 };
        return 1;
      },
    ],
    Polyline: [
      3,
      function (h, p, n) {
        const dc = D(h);
        if (!dc || n < 2) return 0;
        const clip = gdi.clip(dc);
        for (let i = 0; i + 1 < n; i++)
          gdi.line(
            dc,
            m.r32(p + 8 * i),
            m.r32(p + 8 * i + 4),
            m.r32(p + 8 * i + 8),
            m.r32(p + 8 * i + 12),
            clip
          );
        return 1;
      },
    ],
    PolyPolyline: [
      4,
      function (h, p, counts, n) {
        const dc = D(h);
        if (!dc) return 0;
        const clip = gdi.clip(dc);
        let at = p;
        for (let k = 0; k < n; k++) {
          const c = m.r32(counts + 4 * k);
          for (let i = 0; i + 1 < c; i++)
            gdi.line(
              dc,
              m.r32(at + 8 * i),
              m.r32(at + 8 * i + 4),
              m.r32(at + 8 * i + 8),
              m.r32(at + 8 * i + 12),
              clip
            );
          at += 8 * c;
        }
        return 1;
      },
    ],
    Rectangle: [
      5,
      function (h, l, t, r, b) {
        const dc = D(h);
        if (!dc) return 0;
        [l, t, r, b] = [l | 0, t | 0, r | 0, b | 0];
        if (r < l) [l, r] = [r, l];
        if (b < t) [t, b] = [b, t];
        const pen = this.obj(dc.pen, 'pen');
        const hollowPen = !pen || pen.style === 5;
        if (hollowPen) {
          gdi.fill(dc, l, t, r - 1, b - 1, dc.brush, dc.rop2);
          return 1;
        }
        const w = Math.max(1, pen.width | 0);
        const inset = pen.style === 6 ? 0 : (w - 1) >> 1;
        gdi.fill(
          dc,
          l + w - inset,
          t + w - inset,
          r - w + inset,
          b - w + inset,
          dc.brush,
          dc.rop2
        );
        if (w === 1) {
          const clip = gdi.clip(dc);
          gdi.line(dc, l, t, r - 1, t, clip);
          gdi.line(dc, r - 1, t, r - 1, b - 1, clip);
          gdi.line(dc, r - 1, b - 1, l, b - 1, clip);
          gdi.line(dc, l, b - 1, l, t, clip);
        } else {
          const br = this.newHandle({
            kind: 'brush',
            style: 0,
            color: pen.color,
          });
          const L = l - inset;
          const T = t - inset;
          const R = r + inset;
          const B = b + inset;
          gdi.fill(dc, L, T, R, T + w, br, dc.rop2);
          gdi.fill(dc, L, B - w, R, B, br, dc.rop2);
          gdi.fill(dc, L, T + w, L + w, B - w, br, dc.rop2);
          gdi.fill(dc, R - w, T + w, R, B - w, br, dc.rop2);
          this.closeHandle(br);
        }
        return 1;
      },
    ],
    SetPixel: [
      4,
      function (h, x, y, c) {
        const dc = D(h);
        const s = dc && gdi.surface(dc);
        if (!s) return -1;
        const p = gdi.toDev(dc, x | 0, y | 0);
        rasterPixel(
          s,
          gdi.clip(dc),
          p.x + dc.org.x,
          p.y + dc.org.y,
          gdi.rgb(c)
        );
        return gdi.rgb(c);
      },
    ],
    GetPixel: [
      3,
      function (h, x, y) {
        const dc = D(h);
        const s = dc && gdi.surface(dc);
        if (!s) return -1;
        const p = gdi.toDev(dc, x | 0, y | 0);
        const sx = p.x + dc.org.x;
        const sy = p.y + dc.org.y;
        if (sx < 0 || sy < 0 || sx >= s.w || sy >= s.h) return -1;
        return s.get(sx, sy);
      },
    ],
    PatBlt: [
      6,
      function (h, x, y, w, hh, rop) {
        const dc = D(h);
        return dc
          ? gdi.blit(
              dc,
              x | 0,
              y | 0,
              w | 0,
              hh | 0,
              null,
              0,
              0,
              w | 0,
              hh | 0,
              rop >>> 0
            )
          : 0;
      },
    ],
    BitBlt: [
      9,
      function (h, x, y, w, hh, hs, sx, sy, rop) {
        const dc = D(h);
        if (!dc) return 0;
        const r = gdi.blit(
          dc,
          x | 0,
          y | 0,
          w | 0,
          hh | 0,
          D(hs),
          sx | 0,
          sy | 0,
          w | 0,
          hh | 0,
          rop >>> 0
        );
        if (hs) gdi.facePicture(dc, x | 0, y | 0, w | 0, hh | 0);
        // the page may draw over a picture put on a window (host.onPicture)
        if (hs && dc.type === 'window' && host.onPicture)
          host.onPicture(host.wm.win(dc.hwnd), x | 0, y | 0);
        return r;
      },
    ],
    StretchBlt: [
      11,
      function (h, x, y, w, hh, hs, sx, sy, sw, sh, rop) {
        const dc = D(h);
        if (!dc) return 0;
        const r = gdi.blit(
          dc,
          x | 0,
          y | 0,
          w | 0,
          hh | 0,
          D(hs),
          sx | 0,
          sy | 0,
          sw | 0,
          sh | 0,
          rop >>> 0
        );
        if (hs) gdi.facePicture(dc, x | 0, y | 0, w | 0, hh | 0);
        // the page may draw over a picture put on a window (host.onPicture)
        if (hs && dc.type === 'window' && host.onPicture)
          host.onPicture(host.wm.win(dc.hwnd), x | 0, y | 0);
        return r;
      },
    ],
    GdiTransparentBlt: [
      11,
      function (h, x, y, w, hh, hs, sx, sy, sw, sh, key) {
        const dc = D(h);
        if (!dc) return 0;
        const k = gdi.rgb(key >>> 0);
        return gdi.mixBlit(
          dc,
          x | 0,
          y | 0,
          w | 0,
          hh | 0,
          D(hs),
          sx | 0,
          sy | 0,
          sw | 0,
          sh | 0,
          (s) => ((s & 0xffffff) === (k & 0xffffff) ? null : s)
        );
      },
    ],
    GdiAlphaBlend: [
      11,
      function (h, x, y, w, hh, hs, sx, sy, sw, sh, blend) {
        const dc = D(h);
        if (!dc) return 0;
        // BLENDFUNCTION: constant alpha in byte 2; byte 3 bit 0 = premultiplied source alpha
        const k = (blend >>> 16) & 0xff;
        const perPixel = ((blend >>> 24) & 1) === 1;
        const ch = (v, i) => (v >>> (8 * i)) & 0xff;
        return gdi.mixBlit(
          dc,
          x | 0,
          y | 0,
          w | 0,
          hh | 0,
          D(hs),
          sx | 0,
          sy | 0,
          sw | 0,
          sh | 0,
          (s, d, a) => {
            const keep = perPixel ? 255 - Math.round((a * k) / 255) : 255 - k;
            let out = 0;
            for (let i = 0; i < 3; i++) {
              const v = Math.round(
                (ch(s, i) * k) / 255 + (ch(d, i) * keep) / 255
              );
              out |= Math.min(255, v) << (8 * i);
            }
            return out;
          }
        );
      },
    ],
    MaskBlt: [
      12,
      function (h, x, y, w, hh, hs, sx, sy, hmask, mx, my, rop) {
        const dc = D(h);
        if (!dc) return 0;
        const mask = this.obj(hmask, 'bitmap');
        if (!mask)
          return gdi.blit(
            dc,
            x | 0,
            y | 0,
            w | 0,
            hh | 0,
            D(hs),
            sx | 0,
            sy | 0,
            w | 0,
            hh | 0,
            ((rop >>> 0) & 0xffffff) | 0
          );
        const fore = rop & 0xff0000;
        const back = ((rop >>> 24) & 0xff) << 16;
        [x, y, w, hh, sx, sy, mx, my] = [x, y, w, hh, sx, sy, mx, my].map(
          (v) => v | 0
        );
        for (let yy = 0; yy < hh; yy++)
          for (let xx = 0; xx < w; xx++) {
            const bit = mask.surface.get(mx + xx, my + yy) ? 1 : 0;
            gdi.blit(
              dc,
              x + xx,
              y + yy,
              1,
              1,
              D(hs),
              sx + xx,
              sy + yy,
              1,
              1,
              bit ? fore : back
            );
          }
        return 1;
      },
    ],

    // ---- text
    ExtTextOutA: [
      8,
      function (h, x, y, opts, rect, s, n, dx) {
        const dc = D(h);
        if (!dc) return 0;
        const str = n ? String.fromCharCode(...m.read(s, n)) : '';
        const rc = rect
          ? {
              l: m.r32(rect),
              t: m.r32(rect + 4),
              r: m.r32(rect + 8),
              b: m.r32(rect + 12),
            }
          : null;
        if (rc && opts & 2) {
          const br = this.newHandle({
            kind: 'brush',
            style: 0,
            color: dc.bkColor,
          });
          gdi.fill(dc, rc.l, rc.t, rc.r, rc.b, br);
          this.closeHandle(br);
        }
        const widths = dx
          ? Array.from({ length: n }, (_, i) => m.r32(dx + 4 * i))
          : null;
        // with TA_UPDATECP the text starts at the current position and moves it
        const align = dc.textAlign || 0;
        const moves = !!(align & GDI_TA.updateCp);
        const total = gdi.text(
          dc,
          moves ? dc.pos.x : x | 0,
          moves ? dc.pos.y : y | 0,
          str,
          {
            clipRect: rc && opts & 4 ? rc : null,
            dx: widths,
            noBack: !!(rc && opts & 2),
            align,
          }
        );
        if (moves && total && (align & GDI_TA.center) !== GDI_TA.center) {
          const by = Math.round(Math.abs((total * dc.winExt.x) / dc.vpExt.x));
          dc.pos = {
            x: dc.pos.x + (align & GDI_TA.right ? -by : by),
            y: dc.pos.y,
          };
        }
        return 1;
      },
    ],
    GetTextExtentPoint32A: [4, textExtent],
    GetTextExtentPointA: [4, textExtent],
    GetTextMetricsA: [
      2,
      function (h, p) {
        const dc = D(h);
        if (!dc) return 0;
        const lf = this.obj(dc.font, 'font').lf;
        const tm = this.fonts.metrics(lf);
        m.fill(p, 56, 0);
        [
          tm.height,
          tm.ascent,
          tm.descent,
          tm.internal,
          tm.external,
          tm.ave,
          tm.max,
          tm.weight,
          0,
          96,
          96,
        ].forEach((v, i) => m.w32(p + 4 * i, v));
        m.w8(p + 44, 0x20);
        m.w8(p + 45, 0xff);
        m.w8(p + 46, 0x1f);
        m.w8(p + 47, 0x20);
        m.w8(p + 48, tm.italic ? 0xff : 0);
        m.w8(p + 49, tm.underline ? 0xff : 0);
        m.w8(p + 50, tm.strike ? 0xff : 0);
        m.w8(p + 51, (tm.fixed ? 0 : 1) | 6 | 0x20);
        m.w8(p + 52, tm.charset);
        return 1;
      },
    ],

    // ---- printing
    StartDocA: [
      2,
      function (h, info) {
        const dc = D(h);
        if (!dc || !dc.printer) return -1;
        const name = info && m.r32(info + 4) ? this.str(m.r32(info + 4)) : '';
        dc.printer.doc = { title: name, pages: [] };
        return 1;
      },
    ],
    StartPage: [
      1,
      function (h) {
        const dc = D(h);
        if (!dc || !dc.printer || !dc.printer.doc) return -1;
        gdi.blankPage(dc);
        return 1;
      },
    ],
    EndPage: [
      1,
      function (h) {
        const dc = D(h);
        if (!dc || !dc.printer || !dc.printer.doc) return -1;
        dc.printer.doc.pages.push(gdi.takePage(dc));
        return 1;
      },
    ],
    EndDoc: [
      1,
      function (h) {
        const dc = D(h);
        if (!dc || !dc.printer || !dc.printer.doc) return -1;
        const doc = dc.printer.doc;
        dc.printer.doc = null;
        if (doc.pages.length && this.onPrint) this.onPrint(doc);
        return 1;
      },
    ],
    AbortDoc: [
      1,
      function (h) {
        const dc = D(h);
        if (dc && dc.printer) dc.printer.doc = null;
        return 1;
      },
    ],
    SetAbortProc: [2, () => 1],
    SetEnhMetaFileBits: [
      2,
      function (n, p) {
        return this.newHandle({ kind: 'emf', bytes: m.read(p, n) });
      },
    ],
    GetEnhMetaFileBits: [
      3,
      function (h, n, p) {
        const o = this.obj(h, 'emf');
        if (!o) return 0;
        if (!p) return o.bytes.length;
        const k = Math.min(n, o.bytes.length);
        m.write(p, o.bytes.subarray(0, k));
        return k;
      },
    ],
    GetEnhMetaFileHeader: [
      3,
      function (h, n, p) {
        const o = this.obj(h, 'emf');
        if (!o) return 0;
        if (!p) return Math.min(o.bytes.length, 108);
        const k = Math.min(n, o.bytes.length, 108);
        m.write(p, o.bytes.subarray(0, k));
        return k;
      },
    ],
    GetEnhMetaFilePaletteEntries: [3, () => 0],
    CopyEnhMetaFileA: [
      2,
      function (h) {
        const o = this.obj(h, 'emf');
        return o ? this.newHandle({ kind: 'emf', bytes: o.bytes.slice() }) : 0;
      },
    ],
    DeleteEnhMetaFile: [
      1,
      function (h) {
        return this.closeHandle(h) ? 1 : 0;
      },
    ],
    PlayEnhMetaFile: [3, () => 1],
    GetWinMetaFileBits: [5, () => 0],
    SetWinMetaFileBits: [4, () => 0],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32Gdi, win32Gdi32, GDI_STOCK, GDI_SYSTEM_PALETTE };
