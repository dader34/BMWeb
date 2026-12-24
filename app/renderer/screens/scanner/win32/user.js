/**
 * @file user32's window behaviour: DefWindowProc, the non-client area
 * (frames, captions, menu bars, scroll bars) in the classic look, DCs for
 * windows, painting, dispatch and modal loops.
 */

const SC = {
  size: 0xf000,
  move: 0xf010,
  minimize: 0xf020,
  maximize: 0xf030,
  nextWindow: 0xf040,
  prevWindow: 0xf050,
  close: 0xf060,
  vscroll: 0xf070,
  hscroll: 0xf080,
  mouseMenu: 0xf090,
  keyMenu: 0xf100,
  restore: 0xf120,
};

/** CSS cursors for the standard cursor ids. */
const WIN_CURSORS = {
  32512: 'default',
  32513: 'text',
  32514: 'wait',
  32515: 'crosshair',
  32516: 'default',
  32642: 'nwse-resize',
  32643: 'nesw-resize',
  32644: 'ew-resize',
  32645: 'ns-resize',
  32646: 'move',
  32648: 'not-allowed',
  32649: 'pointer',
  32650: 'progress',
  32651: 'help',
};

class Win32User {
  /**
   * @param {Win32Host} host
   */
  constructor(host) {
    this.host = host;
    this.wm = host.wm;
    this.gdi = host.gdi;
    this.draw = new Win32Draw(host);
    this.sysBrushes = [];
    for (let i = 0; i < WIN_SYSCOLORS.length; i++)
      this.sysBrushes[i] = host.newHandle({
        kind: 'brush',
        style: 0,
        color: WIN_SYSCOLORS[i],
        stock: true,
      });
    this.captionFont = host.newHandle({
      kind: 'font',
      lf: {
        height: -11,
        width: 0,
        escapement: 0,
        weight: host.modern ? 400 : 700,
        italic: 0,
        underline: 0,
        strike: 0,
        charset: 0,
        pitch: 0,
        face: 'Tahoma',
      },
      stock: true,
    });
    this.menuFont = host.newHandle({
      kind: 'font',
      lf: {
        height: -11,
        width: 0,
        escapement: 0,
        weight: 400,
        italic: 0,
        underline: 0,
        strike: 0,
        charset: 0,
        pitch: 0,
        face: 'Tahoma',
      },
      stock: true,
    });
    this.track = null;
  }

  // ---- DCs ------------------------------------------------------------------

  /**
   * A DC for a window.
   * @param {Win32Window | null} w - null for the whole screen
   * @param {{client?: boolean, clipChildren?: boolean, clipSiblings?: boolean, paint?: Array}} o
   */
  windowDC(w, o = {}) {
    const wm = this.wm;
    const target = w || wm.desktop;
    const h = this.gdi.newDC({
      type: 'window',
      hwnd: target.hwnd,
      client: o.client !== false,
      clipChildren: o.clipChildren,
      clipSiblings: o.clipSiblings,
      paint: o.paint || null,
    });
    const dc = this.host.obj(h);
    Object.defineProperty(dc, 'org', {
      get: () => (dc.client ? wm.clientOrigin(target) : wm.origin(target)),
      set: () => {},
      enumerable: false,
      configurable: true,
    });
    return h;
  }

  /** The private DC of a window whose class has CS_OWNDC, or 0. */
  privateDC(w) {
    if (!w.cls || !(w.cls.style & 0x20)) return 0;
    if (!w.ownDC) {
      w.ownDC = this.windowDC(w, { client: true });
      this.host.obj(w.ownDC).own = true;
    }
    return w.ownDC;
  }

  releaseDC(h) {
    const dc = this.host.obj(h, 'dc');
    if (!dc || dc.own) return dc ? 1 : 0;
    this.host.closeHandle(h);
    return 1;
  }

  /** BeginPaint. Yields; returns the DC handle. */
  *beginPaint(w, ps) {
    const wm = this.wm;
    const m = this.host.mem;
    this.hideCaret(w);
    if (w.ncDirty) {
      w.ncDirty = false;
      yield* wm.send(w, WM.NCPAINT, 1, 0);
    }
    w.beganPaint = true;
    const upd = w.upd;
    const erase = w.erase;
    w.painting = upd;
    wm.validate(w, null);
    const co = wm.clientOrigin(w);
    const paint = rgnOffset(upd, co.x, co.y);
    const own = this.privateDC(w);
    if (own) Object.assign(this.host.obj(own), { paint, vis: null });
    const hdc = own || this.windowDC(w, { client: true, paint });
    let fErase = 0;
    if (erase) fErase = (yield* wm.send(w, WM.ERASEBKGND, hdc, 0)) ? 0 : 1;
    const box = rgnBox(upd) || { l: 0, t: 0, r: 0, b: 0 };
    if (ps) {
      m.fill(ps, 64, 0);
      m.w32(ps, hdc);
      m.w32(ps + 4, fErase);
      m.w32(ps + 8, box.l);
      m.w32(ps + 12, box.t);
      m.w32(ps + 16, box.r);
      m.w32(ps + 20, box.b);
    }
    return hdc;
  }

  endPaint(w, ps) {
    const hdc = this.host.mem.r32(ps);
    if (w.ownDC)
      Object.assign(this.host.obj(w.ownDC), { paint: null, vis: null });
    this.releaseDC(hdc);
    // a window that does not clip its children has just painted over them
    const wm = this.wm;
    const box = w.painting && rgnBox(w.painting);
    w.painting = null;
    if (box && !(w.style & WS.clipChildren))
      for (const c of w.children) {
        if (!wm.visible(c)) continue;
        const cx = c.x + c.cl.l;
        const cy = c.y + c.cl.t;
        wm.invalidate(
          c,
          { l: box.l - cx, t: box.t - cy, r: box.r - cx, b: box.b - cy },
          true,
          true
        );
      }
    this.showCaret(w);
    this.wm.present();
    return 1;
  }

  // ---- carets ---------------------------------------------------------------

  hideCaret(w) {
    const c = this.wm.caret;
    if (c && (!w || c.hwnd === w.hwnd)) c.hidden++;
  }

  showCaret(w) {
    const c = this.wm.caret;
    if (c && (!w || c.hwnd === w.hwnd) && c.hidden > 0) c.hidden--;
  }

  // ---- non-client geometry --------------------------------------------------

  /** Frame widths and bars for a window's style. */
  frame(w) {
    const st = w.style;
    const ex = w.ex;
    let b = 0;
    if (st & WS.thickFrame) b = 4;
    else if (
      ex & WS_EX.dlgModalFrame ||
      (st & WS.dlgFrame && !(st & WS.thickFrame))
    )
      b = 3;
    else if (st & WS.border || !(st & (WS.child | WS.popup))) b = 1;
    const edge =
      (ex & WS_EX.clientEdge ? 2 : 0) + (ex & WS_EX.staticEdge ? 1 : 0);
    const caption =
      (st & WS.caption) === WS.caption ? (ex & WS_EX.toolWindow ? 16 : 19) : 0;
    const menu = !(st & WS.child) && w.menu ? 19 : 0;
    return {
      b,
      edge,
      caption,
      menu,
      v: w.scroll[1].shown ? 16 : 0,
      hz: w.scroll[0].shown ? 16 : 0,
    };
  }

  /** Client rectangle (window coordinates) for a window rectangle. */
  calcClient(w, cx, cy) {
    const f = this.frame(w);
    let l = f.b + f.edge;
    let t = f.b + f.caption + f.menu + f.edge;
    let r = cx - f.b - f.edge - f.v;
    let b = cy - f.b - f.edge - f.hz;
    if (r < l) r = l;
    if (b < t) b = t;
    return { l, t, r, b };
  }

  /** Non-client parts in window coordinates. */
  layout(w) {
    const f = this.frame(w);
    const W = w.w;
    const H = w.h;
    const out = { f };
    const inner = { l: f.b, t: f.b, r: W - f.b, b: H - f.b };
    if (f.caption) {
      out.caption = {
        l: inner.l,
        t: inner.t,
        r: inner.r,
        b: inner.t + f.caption - 1,
      };
      const cap = out.caption;
      // the modern look has wide buttons the caption's full height
      const modern = !!this.host.modern;
      const bw = modern
        ? f.caption === 16
          ? 22
          : 30
        : f.caption === 16
          ? 12
          : 16;
      const bh = modern ? cap.b - cap.t : f.caption === 16 ? 10 : 14;
      const top = modern ? cap.t : cap.t + 2;
      let x = modern ? cap.r : cap.r - 2;
      if (w.style & WS.sysMenu) {
        out.close = { l: x - bw, t: top, r: x, b: top + bh };
        x -= modern ? bw : bw + 2;
        if (
          w.style & (WS.minimizeBox | WS.maximizeBox) &&
          !(w.ex & WS_EX.toolWindow)
        ) {
          out.max = { l: x - bw, t: top, r: x, b: top + bh };
          x -= bw;
          out.min = { l: x - bw, t: top, r: x, b: top + bh };
        }
        if (!(w.ex & WS_EX.toolWindow) && !(w.ex & WS_EX.dlgModalFrame))
          out.icon = {
            l: cap.l + 2,
            t: cap.t + 1,
            r: cap.l + 18,
            b: cap.t + 17,
          };
      }
    }
    if (f.menu)
      out.menu = {
        l: inner.l,
        t: inner.t + f.caption,
        r: inner.r,
        b: inner.t + f.caption + f.menu,
      };
    const cl = w.cl;
    if (f.v) out.vscroll = { l: cl.r, t: cl.t, r: cl.r + 16, b: cl.b };
    if (f.hz) out.hscroll = { l: cl.l, t: cl.b, r: cl.r, b: cl.b + 16 };
    if (f.v && f.hz)
      out.grip = { l: cl.r, t: cl.b, r: cl.r + 16, b: cl.b + 16 };
    return out;
  }

  /** Hit test a screen point against a window's frame. */
  hitTest(w, x, y) {
    const wm = this.wm;
    const o = wm.origin(w);
    const px = x - o.x;
    const py = y - o.y;
    if (px < 0 || py < 0 || px >= w.w || py >= w.h) return HT.nowhere;
    const cl = w.cl;
    if (px >= cl.l && px < cl.r && py >= cl.t && py < cl.b) return HT.client;
    const L = this.layout(w);
    const f = L.f;
    const inR = (r) => r && px >= r.l && px < r.r && py >= r.t && py < r.b;
    if (
      w.style & WS.thickFrame &&
      f.b &&
      (px < f.b || py < f.b || px >= w.w - f.b || py >= w.h - f.b)
    ) {
      const c = 16;
      const left = px < f.b || (px < c && (py < f.b || py >= w.h - f.b));
      const right =
        px >= w.w - f.b || (px >= w.w - c && (py < f.b || py >= w.h - f.b));
      const top = py < f.b || (py < c && (px < f.b || px >= w.w - f.b));
      const bottom =
        py >= w.h - f.b || (py >= w.h - c && (px < f.b || px >= w.w - f.b));
      if (top && left) return HT.topLeft;
      if (top && right) return HT.topRight;
      if (bottom && left) return HT.bottomLeft;
      if (bottom && right) return HT.bottomRight;
      if (left) return HT.left;
      if (right) return HT.right;
      if (top) return HT.top;
      return HT.bottom;
    }
    if (inR(L.close)) return HT.close;
    if (inR(L.max)) return HT.maxButton;
    if (inR(L.min)) return HT.minButton;
    if (inR(L.icon)) return HT.sysMenu;
    if (inR(L.caption)) return HT.caption;
    if (inR(L.menu)) return HT.menu;
    if (inR(L.vscroll)) return HT.vscroll;
    if (inR(L.hscroll)) return HT.hscroll;
    if (inR(L.grip))
      return w.style & WS.thickFrame ? HT.bottomRight : HT.nowhere;
    return HT.border;
  }

  // ---- non-client painting --------------------------------------------------

  /** Paint frame, caption, menu bar and scroll bars. */
  ncPaint(w, active) {
    if (!this.wm.visible(w)) return;
    const draw = this.draw;
    const h = this.windowDC(w, { client: false });
    const dc = this.host.obj(h);
    const cl = w.cl;
    dc.appClip = rgnMinusRect([{ l: 0, t: 0, r: w.w, b: w.h }], cl);
    const L = this.layout(w);
    const f = L.f;
    let rc = { l: 0, t: 0, r: w.w, b: w.h };
    if (f.b && this.host.modern) this.host.modern.frame(dc, rc, f.b);
    else if (f.b) {
      if (w.style & WS.thickFrame || f.b === 3) {
        rc = draw.edge(dc, rc, 5, 15);
        const n = f.b - 2;
        const col = draw.sysColor(
          w.style & WS.thickFrame ? (active ? 10 : 11) : 15
        );
        for (let i = 0; i < n; i++) {
          draw.fillColor(dc, rc.l, rc.t, rc.r, rc.t + 1, col);
          draw.fillColor(dc, rc.l, rc.b - 1, rc.r, rc.b, col);
          draw.fillColor(dc, rc.l, rc.t, rc.l + 1, rc.b, col);
          draw.fillColor(dc, rc.r - 1, rc.t, rc.r, rc.b, col);
          rc = { l: rc.l + 1, t: rc.t + 1, r: rc.r - 1, b: rc.b - 1 };
        }
      } else {
        draw.frameRect(dc, rc, this.sysBrushes[6]);
      }
    }
    if (L.caption) this.paintCaption(dc, w, L, active);
    if (L.menu && this.host.menus) this.host.menus.paintBar(dc, w, L.menu);
    if (f.edge) {
      const er = {
        l: cl.l - f.edge,
        t: cl.t - f.edge,
        r: cl.r + f.edge + f.v,
        b: cl.b + f.edge + f.hz,
      };
      if (w.ex & WS_EX.clientEdge) {
        const inner = draw.edge(dc, er, 10, 15);
        if (w.ex & WS_EX.staticEdge) draw.edge(dc, inner, 2, 15);
      } else draw.edge(dc, er, 2, 15);
    }
    if (L.vscroll) this.paintScrollBar(dc, w, 1, L.vscroll);
    if (L.hscroll) this.paintScrollBar(dc, w, 0, L.hscroll);
    if (L.grip) {
      draw.fillColor(
        dc,
        L.grip.l,
        L.grip.t,
        L.grip.r,
        L.grip.b,
        draw.sysColor(15)
      );
      if (w.style & WS.thickFrame) draw.frameControl(dc, L.grip, 3, 8);
    }
    this.releaseDC(h);
    this.wm.present();
  }

  /** @private */
  paintCaption(dc, w, L, active) {
    const draw = this.draw;
    const cap = L.caption;
    const c1 = draw.sysColor(active ? 2 : 3);
    const c2 = draw.sysColor(active ? 27 : 28);
    const width = cap.r - cap.l;
    for (let x = 0; x < width; x++) {
      const k = width > 1 ? x / (width - 1) : 0;
      const mix = (s) =>
        Math.round(((c1 >> s) & 0xff) * (1 - k) + ((c2 >> s) & 0xff) * k);
      draw.fillColor(
        dc,
        cap.l + x,
        cap.t,
        cap.l + x + 1,
        cap.b,
        mix(0) | (mix(8) << 8) | (mix(16) << 16)
      );
    }
    draw.fillColor(dc, cap.l, cap.b, cap.r, cap.b + 1, draw.sysColor(15));
    let tx = cap.l + 3;
    if (L.icon) {
      const icon = this.windowIcon(w);
      if (icon && this.host.icons)
        this.host.icons.draw(dc, icon, L.icon.l, L.icon.t, 16, 16);
      tx = L.icon.r + 2;
    }
    const right = (L.min || L.max || L.close || cap).l - 2;
    const oldFont = dc.font;
    dc.font = this.captionFont;
    dc.textColor = draw.sysColor(active ? 9 : 19);
    dc.bkMode = 1;
    draw.text(
      dc,
      w.text,
      { l: tx, t: cap.t, r: right > tx ? right : cap.r, b: cap.b },
      0x20 | 4 | 0x800 | 0x8000
    );
    dc.font = oldFont;
    const pressed =
      this.track && this.track.hwnd === w.hwnd && this.track.inside
        ? this.track.part
        : null;
    const maxed = this.zoomed(w);
    if (L.close)
      draw.frameControl(
        dc,
        L.close,
        1,
        0 | (pressed === 'close' ? 0x200 : 0) | (w.noClose ? 0x100 : 0)
      );
    if (L.max)
      draw.frameControl(
        dc,
        L.max,
        1,
        (maxed ? 3 : 2) |
          (pressed === 'max' ? 0x200 : 0) |
          (this.canZoom(w) ? 0 : 0x100)
      );
    if (L.min)
      draw.frameControl(
        dc,
        L.min,
        1,
        1 |
          (pressed === 'min' ? 0x200 : 0) |
          (w.style & WS.minimizeBox ? 0 : 0x100)
      );
  }

  /** @private The small icon a window shows in its caption. */
  windowIcon(w) {
    return (
      w.icon ||
      (w.cls && (w.cls.iconSm || w.cls.icon)) ||
      (w.owner && this.windowIcon(w.owner)) ||
      0
    );
  }

  /** Scroll thumb position and size within a bar of a given length (pixels). */
  thumb(info, len) {
    const arrow = 16;
    const track = Math.max(0, len - 2 * arrow);
    const range = info.max - info.min + 1;
    if (range <= 0 || track < 8) return { pos: arrow, size: 0, track };
    let size = info.page
      ? Math.max(8, Math.floor((track * info.page) / range))
      : Math.min(16, track);
    if (size > track) size = track;
    const span = range - Math.max(info.page, 1);
    const pos = info.track ?? info.pos;
    const k = span > 0 ? (pos - info.min) / span : 0;
    return {
      pos: arrow + Math.round(Math.max(0, Math.min(1, k)) * (track - size)),
      size,
      track,
    };
  }

  /** Paint a window scroll bar (bar 0 horizontal, 1 vertical) in a rectangle. */
  paintScrollBar(dc, w, bar, rc, info = w.scroll[bar]) {
    const draw = this.draw;
    const vert = bar === 1;
    const len = vert ? rc.b - rc.t : rc.r - rc.l;
    const disabled = info.disabled === 3;
    const pressed =
      this.track &&
      this.track.hwnd === w.hwnd &&
      this.track.bar === bar &&
      this.track.inside
        ? this.track.part
        : null;
    const a1 = vert
      ? { l: rc.l, t: rc.t, r: rc.r, b: rc.t + 16 }
      : { l: rc.l, t: rc.t, r: rc.l + 16, b: rc.b };
    const a2 = vert
      ? { l: rc.l, t: rc.b - 16, r: rc.r, b: rc.b }
      : { l: rc.r - 16, t: rc.t, r: rc.r, b: rc.b };
    const modern = this.host.modern;
    if (modern) {
      const t = this.thumb(info, len);
      const on = t.size && !disabled && info.max > info.min;
      modern.arrow(dc, a1, vert ? 'up' : 'left', {
        pushed: pressed === 'line-',
        inactive: !on || info.disabled & 1,
        track: true,
      });
      modern.arrow(dc, a2, vert ? 'down' : 'right', {
        pushed: pressed === 'line+',
        inactive: !on || info.disabled & 2,
        track: true,
      });
      const track = vert
        ? { l: rc.l, t: rc.t + 16, r: rc.r, b: rc.b - 16 }
        : { l: rc.l + 16, t: rc.t, r: rc.r - 16, b: rc.b };
      const thumb = !on
        ? null
        : vert
          ? { l: rc.l, t: rc.t + t.pos, r: rc.r, b: rc.t + t.pos + t.size }
          : { l: rc.l + t.pos, t: rc.t, r: rc.l + t.pos + t.size, b: rc.b };
      modern.scrollBar(dc, rc, track, thumb, vert, {
        pushed: pressed === 'thumb',
      });
      return;
    }
    draw.frameControl(
      dc,
      a1,
      3,
      (vert ? 0 : 2) |
        (pressed === 'line-' ? 0x200 : 0) |
        (disabled || info.disabled & 1 ? 0x100 : 0)
    );
    draw.frameControl(
      dc,
      a2,
      3,
      (vert ? 1 : 3) |
        (pressed === 'line+' ? 0x200 : 0) |
        (disabled || info.disabled & 2 ? 0x100 : 0)
    );
    const t = this.thumb(info, len);
    const tr = vert
      ? { l: rc.l, t: rc.t + 16, r: rc.r, b: rc.b - 16 }
      : { l: rc.l + 16, t: rc.t, r: rc.r - 16, b: rc.b };
    const hi = draw.sysColor(20);
    const face = draw.sysColor(15);
    const g = this.gdi;
    const s = g.surface(dc);
    if (s) {
      const o = dc.org;
      rasterFill(
        s,
        g.clip(dc),
        { l: tr.l + o.x, t: tr.t + o.y, r: tr.r + o.x, b: tr.b + o.y },
        (x, y) => ((x + y) & 1 ? face : hi)
      );
    }
    if (pressed === 'page-' || pressed === 'page+') {
      const pr = vert
        ? pressed === 'page-'
          ? { l: rc.l, t: rc.t + 16, r: rc.r, b: rc.t + t.pos }
          : { l: rc.l, t: rc.t + t.pos + t.size, r: rc.r, b: rc.b - 16 }
        : pressed === 'page-'
          ? { l: rc.l + 16, t: rc.t, r: rc.l + t.pos, b: rc.b }
          : { l: rc.l + t.pos + t.size, t: rc.t, r: rc.r - 16, b: rc.b };
      draw.fillColor(dc, pr.l, pr.t, pr.r, pr.b, draw.sysColor(21));
    }
    if (t.size && !disabled && info.max > info.min) {
      const th = vert
        ? { l: rc.l, t: rc.t + t.pos, r: rc.r, b: rc.t + t.pos + t.size }
        : { l: rc.l + t.pos, t: rc.t, r: rc.l + t.pos + t.size, b: rc.b };
      draw.buttonFrame(dc, th, false, false);
    }
  }

  // ---- DefWindowProc --------------------------------------------------------

  /** DefWindowProcA. Yields. */
  *defProc(w, msg, wp, lp) {
    const wm = this.wm;
    const host = this.host;
    const m = host.mem;
    if (!w) return 0;
    switch (msg) {
      case WM.NCCREATE: {
        const name = m.r32(lp + 36) >>> 0;
        if (name && name >= 0x10000) w.text = host.str(name);
        if (w.style & WS.vscroll) w.scroll[1].shown = true;
        if (w.style & WS.hscroll) w.scroll[0].shown = true;
        return 1;
      }
      case WM.NCCALCSIZE: {
        const x = m.r32(lp);
        const y = m.r32(lp + 4);
        const c = this.calcClient(w, m.r32(lp + 8) - x, m.r32(lp + 12) - y);
        m.w32(lp, x + c.l);
        m.w32(lp + 4, y + c.t);
        m.w32(lp + 8, x + c.r);
        m.w32(lp + 12, y + c.b);
        return 0;
      }
      case WM.NCHITTEST:
        return this.hitTest(w, (lp << 16) >> 16, lp >> 16);
      case WM.NCPAINT:
        this.ncPaint(w, wm.active === wm.topLevel(w) && wm.appActive);
        return 0;
      case WM.NCACTIVATE:
        if ((w.style & WS.caption) === WS.caption || w.menu)
          this.ncPaint(w, !!wp);
        return 1;
      case WM.PAINT: {
        const ps = host.heap.alloc(64);
        yield* this.beginPaint(w, ps);
        this.endPaint(w, ps);
        host.heap.free(ps);
        return 0;
      }
      case WM.ERASEBKGND: {
        const br = w.cls && w.cls.background;
        if (!br) return 0;
        const dc = host.obj(wp, 'dc');
        if (!dc) return 0;
        const box = rgnBox(this.gdi.clip(dc));
        if (!box) return 1;
        const o = dc.org;
        this.draw.fillRect(
          dc,
          { l: box.l - o.x, t: box.t - o.y, r: box.r - o.x, b: box.b - o.y },
          br
        );
        return 1;
      }
      case WM.SETTEXT:
        w.text = lp ? host.str(lp) : '';
        if ((w.style & WS.caption) === WS.caption)
          this.ncPaint(w, wm.active === w);
        return 1;
      case WM.GETTEXT: {
        if (!wp) return 0;
        return host.putStr(lp, w.text, wp);
      }
      case WM.GETTEXTLENGTH:
        return w.text.length;
      case WM.SETFONT:
        w.font = wp;
        return 0;
      case WM.GETFONT:
        return w.font || 0;
      case WM.CLOSE:
        yield* wm.destroy(w);
        return 0;
      case WM.WINDOWPOSCHANGED: {
        const flags = m.r32(lp + 24);
        if (!(flags & SWP.noClientMove))
          yield* wm.send(
            w,
            WM.MOVE,
            0,
            (((w.y + w.cl.t) & 0xffff) << 16) | ((w.x + w.cl.l) & 0xffff)
          );
        if (!(flags & SWP.noClientSize)) {
          const type =
            w.style & WS.maximize ? 2 : w.style & WS.minimize ? 1 : 0;
          yield* wm.send(
            w,
            WM.SIZE,
            type,
            (((w.cl.b - w.cl.t) & 0xffff) << 16) | ((w.cl.r - w.cl.l) & 0xffff)
          );
        }
        return 0;
      }
      case WM.ACTIVATE:
        if (wp & 0xffff && !(wp >> 16)) {
          const f = wm.focus;
          if (!f || wm.topLevel(f) !== w) yield* wm.setFocus(w);
        }
        return 0;
      case WM.MOUSEACTIVATE:
        if (w.style & WS.child && w.parent) {
          const r = yield* wm.send(w.parent, msg, wp, lp);
          if (r) return r;
        }
        return 1;
      case WM.SETCURSOR: {
        const ht = (lp << 16) >> 16;
        if (w.style & WS.child && w.parent && w.parent !== wm.desktop) {
          if (yield* wm.send(w.parent, msg, wp, lp)) return 1;
        }
        // asked for a child, which then sets its own cursor
        if (wp >>> 0 !== w.hwnd) return 0;
        if (ht === HT.error && lp >>> 16 >= WM.LBUTTONDOWN) {
          if (wm.onBeep) wm.onBeep();
          return 0;
        }
        const id = {
          [HT.left]: 32644,
          [HT.right]: 32644,
          [HT.top]: 32645,
          [HT.bottom]: 32645,
          [HT.topLeft]: 32642,
          [HT.bottomRight]: 32642,
          [HT.topRight]: 32643,
          [HT.bottomLeft]: 32643,
        }[ht];
        if (id)
          this.setCursor(this.host.cursors ? this.host.cursors.system(id) : 0);
        else if (ht === HT.client) {
          // a class without a cursor leaves it to the program
          if (!w.cls || !w.cls.cursor) return 0;
          this.setCursor(w.cls.cursor);
        } else
          this.setCursor(
            this.host.cursors ? this.host.cursors.system(32512) : 0
          );
        return 1;
      }
      case WM.CTLCOLORMSGBOX:
      case WM.CTLCOLOREDIT:
      case WM.CTLCOLORLISTBOX:
      case WM.CTLCOLORBTN:
      case WM.CTLCOLORDLG:
      case WM.CTLCOLORSCROLLBAR:
      case WM.CTLCOLORSTATIC: {
        const dc = host.obj(wp, 'dc');
        if (msg === WM.CTLCOLORSCROLLBAR) return this.sysBrushes[20];
        const editLike = msg === WM.CTLCOLOREDIT || msg === WM.CTLCOLORLISTBOX;
        if (dc) {
          dc.textColor = WIN_SYSCOLORS[8];
          dc.bkColor = WIN_SYSCOLORS[editLike ? 5 : 15];
        }
        return this.sysBrushes[editLike ? 5 : 15];
      }
      case WM.SHOWWINDOW:
        return 0;
      case WM.SETREDRAW:
        if (wp) w.style |= WS.visible;
        else w.style &= ~WS.visible;
        wm.changed();
        return 0;
      case WM.SYSCOMMAND:
        return yield* this.sysCommand(w, wp & 0xfff0, lp);
      case WM.NCLBUTTONDOWN:
        return yield* this.ncButtonDown(w, wp, lp);
      case WM.NCLBUTTONDBLCLK:
        // a quick second click on a scroll bar is another click
        if (wp === HT.vscroll || wp === HT.hscroll)
          return yield* this.ncButtonDown(w, wp, lp);
        if (wp === HT.caption && this.canZoom(w))
          yield* wm.send(
            w,
            WM.SYSCOMMAND,
            this.zoomed(w) ? SC.restore : SC.maximize,
            lp
          );
        return 0;
      case WM.NCRBUTTONUP:
        return 0;
      case WM.RBUTTONUP: {
        const c = wm.clientOrigin(w);
        const x = ((lp << 16) >> 16) + c.x;
        const y = (lp >> 16) + c.y;
        yield* wm.send(
          w,
          WM.CONTEXTMENU,
          w.hwnd,
          ((y & 0xffff) << 16) | (x & 0xffff)
        );
        return 0;
      }
      case WM.CONTEXTMENU:
      case WM.MOUSEWHEEL:
        if (w.style & WS.child && w.parent && w.parent !== wm.desktop)
          return yield* wm.send(w.parent, msg, wp, lp);
        return 0;
      case WM.SYSKEYDOWN:
        if (wp === 0x73 && lp & (1 << 29)) {
          const top = wm.topLevel(w);
          yield* wm.send(top, WM.SYSCOMMAND, SC.close, 0);
        }
        return 0;
      case WM.SYSKEYUP:
        if ((wp === 0x12 && wm.altAlone) || wp === 0x79) {
          const top = wm.topLevel(w);
          if (top.menu && this.host.menus)
            yield* wm.send(top, WM.SYSCOMMAND, SC.keyMenu, 0);
        }
        return 0;
      case WM.SYSCHAR: {
        const top = wm.topLevel(w);
        if (top.menu && this.host.menus)
          yield* wm.send(top, WM.SYSCOMMAND, SC.keyMenu, wp);
        else if (wm.onBeep) wm.onBeep();
        return 0;
      }
      case WM.KEYUP:
        if (wp === 0x79) {
          const top = wm.topLevel(w);
          if (top.menu && this.host.menus)
            yield* wm.send(top, WM.SYSCOMMAND, SC.keyMenu, 0);
        }
        return 0;
      case WM.CANCELMODE:
        if (wm.capture === w) yield* wm.setCapture(null);
        return 0;
      case WM.GETICON:
        return w.icon || 0;
      case WM.SETICON: {
        const old = w.icon || 0;
        w.icon = lp;
        return old;
      }
      case WM.QUERYENDSESSION:
      case 0x13:
        return 1;
      case 0x2e:
      case 0x2f:
        return -1;
      case 0x55:
        return 1;
      default:
        return 0;
    }
  }

  setCursor(h) {
    const old = this.wm.cursor;
    this.wm.cursor = h;
    if (this.wm.onCursor) this.wm.onCursor(h);
    return old;
  }

  // ---- system commands and tracking ---------------------------------------------

  /** Whether a window's maximise button works: its style, or the page zooms it. */
  canZoom(w) {
    return !!(w.style & WS.maximizeBox || w.onZoom);
  }

  /** Whether a window is maximised, or zoomed by the page (w.zoomed). */
  zoomed(w) {
    return !!(w.style & WS.maximize || w.zoomed);
  }

  /** @private WM_SYSCOMMAND. Yields. */
  *sysCommand(w, cmd, lp) {
    const wm = this.wm;
    switch (cmd) {
      case SC.close:
        // the page can pin a window open (w.noClose)
        if (w.noClose) return 0;
        yield* wm.send(w, WM.CLOSE, 0, 0);
        return 0;
      case SC.maximize:
      case SC.restore:
        // the page may zoom a window its own way (w.onZoom)
        if (w.onZoom) w.onZoom(cmd === SC.maximize);
        else yield* wm.show(w, cmd === SC.maximize ? 3 : 9);
        return 0;
      case SC.minimize:
        if (this.host.onMinimize) this.host.onMinimize(w);
        return 0;
      case SC.move:
      case SC.size:
        // the page can pin a window in place (w.noMove)
        if (w.noMove) return 0;
        yield* this.moveSize(w, cmd === SC.move ? HT.caption : lp, lp);
        return 0;
      case SC.keyMenu:
        if (this.host.menus) yield* this.host.menus.keyMenu(w, lp);
        return 0;
      default:
        return 0;
    }
  }

  /** @private WM_NCLBUTTONDOWN. Yields. */
  *ncButtonDown(w, ht, lp) {
    const wm = this.wm;
    switch (ht) {
      case HT.caption: {
        const top = wm.topLevel(w);
        if (top !== wm.active) yield* wm.activate(top, 2);
        if (!(w.style & WS.maximize) && !w.noMove)
          yield* this.moveSize(w, HT.caption, lp);
        return 0;
      }
      case HT.close:
      case HT.minButton:
      case HT.maxButton: {
        const part =
          ht === HT.close ? 'close' : ht === HT.minButton ? 'min' : 'max';
        if (part === 'close' && w.noClose) return 0;
        if (part === 'max' && !this.canZoom(w)) return 0;
        if (part === 'min' && !(w.style & WS.minimizeBox)) return 0;
        const ok = yield* this.trackButton(w, part, ht);
        if (!ok) return 0;
        const cmd =
          part === 'close'
            ? SC.close
            : part === 'min'
              ? SC.minimize
              : this.zoomed(w)
                ? SC.restore
                : SC.maximize;
        yield* wm.send(w, WM.SYSCOMMAND, cmd, lp);
        return 0;
      }
      case HT.menu:
        if (this.host.menus)
          yield* this.host.menus.trackBar(w, (lp << 16) >> 16, lp >> 16);
        return 0;
      case HT.vscroll:
      case HT.hscroll:
        yield* this.trackScroll(
          w,
          ht === HT.vscroll ? 1 : 0,
          (lp << 16) >> 16,
          lp >> 16,
          null
        );
        return 0;
      case HT.left:
      case HT.right:
      case HT.top:
      case HT.bottom:
      case HT.topLeft:
      case HT.topRight:
      case HT.bottomLeft:
      case HT.bottomRight:
        if (w.style & WS.thickFrame) yield* this.moveSize(w, ht, lp);
        return 0;
      default:
        return 0;
    }
  }

  /**
   * Run a modal loop: messages are dispatched as usual except the ones
   * `handle` takes (it returns true to take one, 'done' to end).
   * Yields.
   */
  *modal(handle) {
    const wm = this.wm;
    for (;;) {
      const msg = yield* wm.take(0, 0, 0, true);
      if (!msg) {
        // the page's own work in the program, as in WaitMessage
        if (this.host.onIdle) yield* this.host.onIdle();
        yield wm.waitAny();
        continue;
      }
      if (msg.msg === WM.QUIT) {
        wm.quit = { code: msg.wp };
        return;
      }
      const r = yield* handle(msg);
      if (r === 'done') return;
      if (r) continue;
      this.translate(msg);
      yield* this.dispatch(msg);
    }
  }

  /** TranslateMessage: queue a WM_CHAR for a key with a character. */
  translate(msg) {
    if ((msg.msg === WM.KEYDOWN || msg.msg === WM.SYSKEYDOWN) && msg.char) {
      const ch = msg.char;
      const code = typeof ch === 'number' ? ch : ch.charCodeAt(0);
      const b = charToCp1252(code);
      if (b < 0) return false;
      this.wm.queue.unshift({
        hwnd: msg.hwnd,
        msg: msg.msg === WM.KEYDOWN ? WM.CHAR : WM.SYSCHAR,
        wp: b,
        lp: msg.lp,
        time: msg.time,
        pt: msg.pt,
      });
      return true;
    }
    return false;
  }

  /** DispatchMessage. Yields; returns the window procedure's result. */
  *dispatch(msg) {
    const wm = this.wm;
    const host = this.host;
    if (msg.msg === WM.TIMER && msg.lp)
      return yield host.callback(msg.lp, [
        msg.hwnd,
        WM.TIMER,
        msg.wp,
        host.ticks(),
      ]);
    const w = wm.win(msg.hwnd);
    if (!w) return 0;
    w.beganPaint = false;
    const r = yield* wm.send(w, msg.msg, msg.wp, msg.lp);
    if (
      msg.msg === WM.PAINT &&
      !w.destroyed &&
      !w.beganPaint &&
      (w.upd.length || w.internalPaint)
    )
      wm.validate(w, null);
    if (msg.msg === WM.PAINT) wm.present();
    return r;
  }

  /** @private Track a pressed caption button; true when released over it. Yields. */
  *trackButton(w, part, ht) {
    const wm = this.wm;
    this.track = { hwnd: w.hwnd, part, inside: true };
    this.ncPaint(w, true);
    yield* wm.setCapture(w);
    let result = false;
    yield* this.modal(
      // eslint-disable-next-line require-yield
      function* (msg) {
        if (msg.msg === WM.MOUSEMOVE || msg.msg === WM.LBUTTONUP) {
          const inside = this.hitTest(w, msg.pt.x, msg.pt.y) === ht;
          if (inside !== this.track.inside) {
            this.track.inside = inside;
            this.ncPaint(w, true);
          }
          if (msg.msg === WM.LBUTTONUP) {
            result = inside;
            return 'done';
          }
          return true;
        }
        return false;
      }.bind(this)
    );
    this.track = null;
    yield* wm.setCapture(null);
    if (!w.destroyed) this.ncPaint(w, wm.active === w);
    return result;
  }

  /** @private Move or size a window with the mouse. Yields. */
  *moveSize(w, ht, lp) {
    const wm = this.wm;
    const start = { x: (lp << 16) >> 16, y: lp >> 16 };
    const r0 = { x: w.x, y: w.y, w: w.w, h: w.h };
    const lim = ht === HT.caption ? null : yield* wm.trackSize(w);
    yield* wm.send(w, WM.ENTERSIZEMOVE, 0, 0);
    yield* wm.setCapture(w);
    yield* this.modal(
      function* (msg) {
        if (msg.msg !== WM.MOUSEMOVE && msg.msg !== WM.LBUTTONUP) return false;
        const dx = msg.pt.x - start.x;
        const dy = msg.pt.y - start.y;
        let { x, y, w: cw, h: ch } = r0;
        if (ht === HT.caption) {
          x += dx;
          y += dy;
          // the page can keep a dragged window inside an area (host.dragArea)
          const area = this.host.dragArea && this.host.dragArea(w);
          if (area) {
            x = Math.max(area.l, Math.min(x, area.r - cw));
            y = Math.max(area.t, Math.min(y, area.b - ch));
          }
        } else {
          if (ht === HT.left || ht === HT.topLeft || ht === HT.bottomLeft) {
            x += dx;
            cw -= dx;
          }
          if (ht === HT.right || ht === HT.topRight || ht === HT.bottomRight)
            cw += dx;
          if (ht === HT.top || ht === HT.topLeft || ht === HT.topRight) {
            y += dy;
            ch -= dy;
          }
          if (ht === HT.bottom || ht === HT.bottomLeft || ht === HT.bottomRight)
            ch += dy;
          cw = Math.max(Math.min(cw, lim.maxW), lim.minW);
          ch = Math.max(Math.min(ch, lim.maxH), lim.minH);
          if (x !== r0.x) x = r0.x + r0.w - cw;
          if (y !== r0.y) y = r0.y + r0.h - ch;
        }
        if (x !== w.x || y !== w.y || cw !== w.w || ch !== w.h) {
          if (cw !== w.w || ch !== w.h || !(yield* this.slide(w, x, y)))
            yield* wm.setPos(w, 0, x, y, cw, ch, SWP.noZOrder | SWP.noActivate);
          yield* wm.updateNow(wm.desktop, true);
        }
        return msg.msg === WM.LBUTTONUP ? 'done' : true;
      }.bind(this)
    );
    yield* wm.setCapture(null);
    yield* wm.send(w, WM.EXITSIZEMOVE, 0, 0);
  }

  /**
   * @private Move the front window by copying its picture; only what it
   * uncovers is repainted. Yields; false when the picture cannot be copied.
   * @param {Win32Window} w
   * @param {number} x - new place
   * @param {number} y
   */
  *slide(w, x, y) {
    const wm = this.wm;
    const sf = wm.screen;
    const o = wm.windowRect(w);
    const dx = x - w.x;
    const dy = y - w.y;
    const n = { l: o.l + dx, t: o.t + dy, r: o.r + dx, b: o.b + dy };
    const inside = (rc) =>
      rc.l >= 0 && rc.t >= 0 && rc.r <= sf.w && rc.b <= sf.h;
    const front = wm.desktop.children.find((c) => wm.visible(c));
    if (w.parent !== wm.desktop || front !== w || !inside(o) || !inside(n))
      return false;
    const bits = rasterSave(sf, o);
    yield* wm.setPos(
      w,
      0,
      x,
      y,
      w.w,
      w.h,
      SWP.noZOrder | SWP.noActivate | SWP.noRedraw
    );
    rasterRestore(sf, { ...bits, l: n.l, t: n.t, r: n.r, b: n.b });
    const apart = n.l >= o.r || n.r <= o.l || n.t >= o.b || n.b <= o.t;
    if (apart) wm.invalidateScreen(o);
    else {
      if (dy > 0) wm.invalidateScreen({ ...o, b: n.t });
      if (dy < 0) wm.invalidateScreen({ ...o, t: n.b });
      if (dx > 0) wm.invalidateScreen({ ...o, r: n.l });
      if (dx < 0) wm.invalidateScreen({ ...o, l: n.r });
    }
    return true;
  }

  /**
   * Track a click on a scroll bar, sending WM_HSCROLL / WM_VSCROLL.
   * @param {Win32Window} w - the window (or the scroll bar control)
   * @param {number} bar - 0 horizontal, 1 vertical, 2 a control
   * @param {number} x - screen point
   * @param {number} y
   * @param {{rc: object, info: object, notify: Win32Window, vert: boolean} | null} ctl - for bar controls
   */
  *trackScroll(w, bar, x, y, ctl) {
    const wm = this.wm;
    const vert = ctl ? ctl.vert : bar === 1;
    const info = ctl ? ctl.info : w.scroll[bar];
    if (info.disabled === 3 || info.max <= info.min) return;
    const rcWin = ctl ? ctl.rc : this.layout(w)[vert ? 'vscroll' : 'hscroll'];
    const org = ctl ? wm.clientOrigin(w) : wm.origin(w);
    const len = vert ? rcWin.b - rcWin.t : rcWin.r - rcWin.l;
    const at = (px, py) => (vert ? py - org.y - rcWin.t : px - org.x - rcWin.l);
    const t = this.thumb(info, len);
    const p = at(x, y);
    let part;
    if (p < 16) part = 'line-';
    else if (p >= len - 16) part = 'line+';
    else if (p < t.pos) part = 'page-';
    else if (p >= t.pos + t.size) part = 'page+';
    else part = 'thumb';
    const notify = ctl ? ctl.notify : w;
    const msgId = vert ? WM.VSCROLL : WM.HSCROLL;
    const lpCtl = ctl ? w.hwnd : 0;
    const code = { 'line-': 0, 'line+': 1, 'page-': 2, 'page+': 3 }[part];
    this.track = { hwnd: w.hwnd, bar: ctl ? 2 : bar, part, inside: true };
    const repaint = () =>
      ctl ? ctl.repaint() : this.ncPaint(w, wm.active === wm.topLevel(w));
    repaint();
    yield* wm.setCapture(w);
    const grab = p - t.pos;
    let lastPos = info.pos;
    if (part !== 'thumb') yield* wm.send(notify, msgId, code, lpCtl);
    const timerId = 0xfffe;
    wm.setTimer(w.hwnd, timerId, 350, 0);
    let first = true;
    yield* this.modal(
      function* (msg) {
        if (msg.msg === WM.TIMER && msg.hwnd === w.hwnd && msg.wp === timerId) {
          if (first) {
            wm.setTimer(w.hwnd, timerId, 50, 0);
            first = false;
          }
          if (part !== 'thumb' && this.track.inside) {
            const tt = this.thumb(info, len);
            const cur = this.track.last ?? p;
            const still =
              part === 'page-'
                ? cur < tt.pos
                : part === 'page+'
                  ? cur >= tt.pos + tt.size
                  : true;
            if (still) yield* wm.send(notify, msgId, code, lpCtl);
          }
          return true;
        }
        if (msg.msg !== WM.MOUSEMOVE && msg.msg !== WM.LBUTTONUP) return false;
        const q = at(msg.pt.x, msg.pt.y);
        this.track.last = q;
        if (part === 'thumb') {
          const tt = this.thumb({ ...info, track: undefined }, len);
          const span = info.max - info.min + 1 - Math.max(info.page, 1);
          const free = Math.max(1, tt.track - tt.size);
          let k = (q - grab - 16) / free;
          k = Math.max(0, Math.min(1, k));
          const pos = Math.round(info.min + k * span);
          if (msg.msg === WM.LBUTTONUP) {
            info.track = pos;
            yield* wm.send(
              notify,
              msgId,
              (4 | ((pos & 0xffff) << 16)) >>> 0,
              lpCtl
            );
            return 'done';
          }
          if (pos !== lastPos) {
            lastPos = pos;
            info.track = pos;
            repaint();
            yield* wm.send(
              notify,
              msgId,
              (5 | ((pos & 0xffff) << 16)) >>> 0,
              lpCtl
            );
          }
          return true;
        }
        const inside = q >= 0 && q < len;
        if (inside !== this.track.inside) {
          this.track.inside = inside;
          repaint();
        }
        return msg.msg === WM.LBUTTONUP ? 'done' : true;
      }.bind(this)
    );
    wm.killTimer(w.hwnd, timerId);
    this.track = null;
    info.track = undefined;
    yield* wm.setCapture(null);
    yield* wm.send(notify, msgId, 8, lpCtl);
    if (!w.destroyed) repaint();
  }

  /**
   * SetScrollInfo on a window's own bar. Shows or hides the bar when the
   * range calls for it. Yields; returns the new position.
   */
  *setScroll(w, bar, si, redraw) {
    const info = w.scroll[bar];
    const mask = si.mask;
    if (mask & 1) {
      info.min = si.min;
      info.max = si.max;
    }
    if (mask & 2)
      info.page = Math.max(0, Math.min(si.page, info.max - info.min + 1));
    if (mask & 4) info.pos = si.pos;
    const span = info.max - info.min + 1 - Math.max(info.page, 1);
    info.pos = Math.max(
      info.min,
      Math.min(info.pos, info.min + Math.max(span, 0))
    );
    const need =
      info.max > info.min && (!info.page || info.page <= info.max - info.min);
    const keep = mask & 8;
    const show =
      need ||
      (keep &&
        (bar === 0 ? w.style & WS.hscroll : w.style & WS.vscroll) &&
        info.shown);
    if (bar < 2 && mask & 3 && show !== info.shown) {
      info.shown = !!show;
      if (show) w.style |= bar ? WS.vscroll : WS.hscroll;
      else w.style &= ~(bar ? WS.vscroll : WS.hscroll);
      yield* this.wm.setPos(
        w,
        0,
        0,
        0,
        0,
        0,
        SWP.noSize |
          SWP.noMove |
          SWP.noZOrder |
          SWP.noActivate |
          SWP.frameChanged
      );
    } else if (redraw && info.shown)
      this.ncPaint(w, this.wm.active === this.wm.topLevel(w));
    return info.pos;
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32User, SC, WIN_CURSORS };
