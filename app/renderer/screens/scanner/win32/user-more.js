/**
 * @file More of user32 and gdi32, for programs made of real Windows files:
 * the calls Microsoft's own runtime libraries and controls make that the
 * scanner program never did.
 *
 * Installed after user32.js and gdi32.js; where both define a call, this
 * one wins.
 */

/** Install the calls. */
function win32UserMore(host) {
  const wm = host.wm;
  const m = host.mem;
  const err = (e, v = 0) => {
    host.lastError = e;
    m.w32(host.cpu.fsBase + 0x34, e);
    return v;
  };
  const clsName = (p) => (p < 0x10000 ? p : host.str(p));
  const rect = (p) => ({
    l: m.r32(p),
    t: m.r32(p + 4),
    r: m.r32(p + 8),
    b: m.r32(p + 12),
  });
  const putRect = (p, r) => {
    m.w32(p, r.l);
    m.w32(p + 4, r.t);
    m.w32(p + 8, r.r);
    m.w32(p + 12, r.b);
  };
  /** Call another stand-in of the same library by name. */
  const api = (name) => host.apis.get(`user32.dll!${name}`).fn;

  host.define('user32.dll', {
    // ---- classes
    RegisterClassExA: [
      1,
      function (p) {
        const name = clsName(m.r32(p + 40) >>> 0);
        const c = {
          name:
            typeof name === 'number'
              ? this.atoms.name(name) || `#${name}`
              : name,
          style: m.r32(p + 4) >>> 0,
          wndProc: m.r32(p + 8) >>> 0,
          clsExtra: m.r32(p + 12),
          wndExtra: m.r32(p + 16),
          inst: m.r32(p + 20) >>> 0,
          icon: m.r32(p + 24) >>> 0,
          cursor: m.r32(p + 28) >>> 0,
          background: m.r32(p + 32) >>> 0,
          menuName: m.r32(p + 36) >>> 0,
          iconSm: m.r32(p + 44) >>> 0,
        };
        return wm.registerClass(c) || err(1410);
      },
    ],
    GetClassInfoExA: [
      3,
      function (inst, p, out) {
        const c = wm.findClass(clsName(p));
        if (!c) return err(1411);
        [
          c.style,
          c.wndProc,
          c.clsExtra || 0,
          c.wndExtra || 0,
          c.inst || this.imageBase,
          c.icon || 0,
          c.cursor || 0,
          c.background || 0,
          c.menuName || 0,
          p,
          c.iconSm || 0,
        ].forEach((v, i) => m.w32(out + 4 + 4 * i, v));
        return c.atom || 1;
      },
    ],
  });

  // ---- pictures from any library's resources
  /** Run a stand-in with `inst`'s resources in place of the program's. */
  const withRes = (inst, fn) => {
    const own = host.res;
    const res = inst ? host.resFor(inst) : own;
    if (!res) return 0;
    host.res = res;
    try {
      return fn();
    } finally {
      host.res = own;
    }
  };
  const base = {
    icon: api('LoadIconA'),
    cursor: api('LoadCursorA'),
    bitmap: api('LoadBitmapA'),
  };
  const key = (p) => (p < 0x10000 ? p : host.str(p));
  host.define('user32.dll', {
    LoadIconA: [
      2,
      function (inst, name) {
        return withRes(inst, () => base.icon.call(this, inst, name));
      },
    ],
    LoadCursorA: [
      2,
      function (inst, name) {
        return withRes(inst, () => base.cursor.call(this, inst, name));
      },
    ],
    LoadBitmapA: [
      2,
      function (inst, name) {
        return withRes(inst, () => base.bitmap.call(this, inst, name));
      },
    ],
    LoadImageA: [
      6,
      function (inst, name, type, cx, cy, flags) {
        // from a file: not offered
        if (flags & 0x10) return 0;
        if (type === 0)
          return withRes(inst, () => base.bitmap.call(this, inst, name));
        const cursor = type === 2;
        if (!inst)
          return cursor ? this.cursors.system(name) : this.icons.stock(name);
        const want = cx || (flags & 0x40 ? 32 : 0) || 32;
        return withRes(
          inst,
          () => this.icons.fromResource(key(name), cursor, want) || 0
        );
      },
    ],
    CopyImage: [5, (h) => h],
    CopyIcon: [1, (h) => h],
  });

  // ---- drawing
  const gdi = host.gdi;
  const D = (h) => gdi.dc(h);
  const gapi = (name) => host.apis.get(`gdi32.dll!${name}`).fn;
  const newRgn = (rects) => host.newHandle({ kind: 'rgn', rects });
  const rcOk = (r) => r.r > r.l && r.b > r.t;
  const norm = (l, t, r, b) => ({
    l: Math.min(l | 0, r | 0),
    t: Math.min(t | 0, b | 0),
    r: Math.max(l | 0, r | 0),
    b: Math.max(t | 0, b | 0),
  });
  const rgnMinus = (a, b) => b.reduce((acc, rc) => rgnMinusRect(acc, rc), a);
  const rgnKind = (rects) => (!rects.length ? 1 : rects.length === 1 ? 2 : 3);
  const sameRgn = (a, b) => !rgnMinus(a, b).length && !rgnMinus(b, a).length;
  const point = (p, x, y) => {
    if (p) {
      m.w32(p, x);
      m.w32(p + 4, y);
    }
  };
  host.define('gdi32.dll', {
    GetCurrentObject: [
      2,
      (h, type) => {
        const dc = D(h);
        if (!dc) return 0;
        const slot = {
          1: 'pen',
          2: 'brush',
          5: 'palette',
          6: 'font',
          7: 'bitmap',
        }[type];
        return slot ? dc[slot] || 0 : 0;
      },
    ],
    GetObjectType: [
      1,
      (h) => {
        const o = host.obj(h);
        if (!o) return 0;
        if (o.kind === 'dc') return o.type === 'memory' ? 10 : 3;
        return (
          { pen: 1, brush: 2, palette: 5, font: 6, bitmap: 7, rgn: 8 }[
            o.kind
          ] || 0
        );
      },
    ],
    CreatePen: [
      3,
      (style, width, color) =>
        host.newHandle({
          kind: 'pen',
          style: style & 0xf,
          width: width | 0,
          color: color >>> 0,
        }),
    ],
    CreateHatchBrush: [
      2,
      (hatch, color) =>
        host.newHandle({ kind: 'brush', style: 2, color: color >>> 0, hatch }),
    ],
    CreatePatternBrush: [
      1,
      (bitmap) => host.newHandle({ kind: 'brush', style: 3, color: 0, bitmap }),
    ],
    GetTextColor: [1, (h) => (D(h) ? D(h).textColor : -1)],
    GetBkColor: [1, (h) => (D(h) ? D(h).bkColor : -1)],
    GetBkMode: [1, (h) => (D(h) ? D(h).bkMode : 0)],
    GetROP2: [1, (h) => (D(h) ? D(h).rop2 : 0)],
    GetMapMode: [1, (h) => (D(h) ? D(h).mapMode : 0)],
    GetNearestColor: [2, (h, c) => c & 0xffffff],
    SetTextAlign: [
      2,
      (h, a) => {
        const dc = D(h);
        if (!dc) return -1;
        const old = dc.textAlign || 0;
        dc.textAlign = a;
        return old;
      },
    ],
    GetTextAlign: [1, (h) => (D(h) ? D(h).textAlign || 0 : -1)],
    SetTextCharacterExtra: [2, () => 0],
    SetTextJustification: [3, () => 1],
    SetPolyFillMode: [2, () => 1],
    GetViewportExtEx: [
      2,
      (h, p) => (D(h) ? (point(p, D(h).vpExt.x, D(h).vpExt.y), 1) : 0),
    ],
    GetWindowExtEx: [
      2,
      (h, p) => (D(h) ? (point(p, D(h).winExt.x, D(h).winExt.y), 1) : 0),
    ],
    GetViewportOrgEx: [
      2,
      (h, p) => (D(h) ? (point(p, D(h).vpOrg.x, D(h).vpOrg.y), 1) : 0),
    ],
    OffsetViewportOrgEx: [
      4,
      (h, dx, dy, old) => {
        const dc = D(h);
        if (!dc) return 0;
        point(old, dc.vpOrg.x, dc.vpOrg.y);
        dc.vpOrg = { x: dc.vpOrg.x + (dx | 0), y: dc.vpOrg.y + (dy | 0) };
        return 1;
      },
    ],
    OffsetWindowOrgEx: [
      4,
      (h, dx, dy, old) => {
        const dc = D(h);
        if (!dc) return 0;
        point(old, dc.winOrg.x, dc.winOrg.y);
        dc.winOrg = { x: dc.winOrg.x + (dx | 0), y: dc.winOrg.y + (dy | 0) };
        return 1;
      },
    ],
    ScaleViewportExtEx: [
      6,
      (h, xn, xd, yn, yd, old) => {
        const dc = D(h);
        if (!dc) return 0;
        point(old, dc.vpExt.x, dc.vpExt.y);
        if (dc.mapMode >= 7)
          dc.vpExt = {
            x: Math.trunc((dc.vpExt.x * (xn | 0)) / (xd | 0)) || 1,
            y: Math.trunc((dc.vpExt.y * (yn | 0)) / (yd | 0)) || 1,
          };
        return 1;
      },
    ],
    ScaleWindowExtEx: [
      6,
      (h, xn, xd, yn, yd, old) => {
        const dc = D(h);
        if (!dc) return 0;
        point(old, dc.winExt.x, dc.winExt.y);
        if (dc.mapMode >= 7)
          dc.winExt = {
            x: Math.trunc((dc.winExt.x * (xn | 0)) / (xd | 0)) || 1,
            y: Math.trunc((dc.winExt.y * (yn | 0)) / (yd | 0)) || 1,
          };
        return 1;
      },
    ],
    LPtoDP: [
      3,
      (h, p, n) => {
        const dc = D(h);
        if (!dc) return 0;
        for (let i = 0; i < n; i++) {
          const q = gdi.toDev(dc, m.r32(p + 8 * i), m.r32(p + 8 * i + 4));
          point(p + 8 * i, q.x, q.y);
        }
        return 1;
      },
    ],
    DPtoLP: [
      3,
      (h, p, n) => {
        const dc = D(h);
        if (!dc) return 0;
        for (let i = 0; i < n; i++) {
          const q = gdi.toLog(dc, m.r32(p + 8 * i), m.r32(p + 8 * i + 4));
          point(p + 8 * i, q.x, q.y);
        }
        return 1;
      },
    ],
    TextOutA: [
      5,
      function (h, x, y, s, n) {
        return gapi('ExtTextOutA').call(this, h, x, y, 0, 0, s, n, 0);
      },
    ],
    SetPixelV: [
      4,
      function (h, x, y, c) {
        gapi('SetPixel').call(this, h, x, y, c);
        return 1;
      },
    ],
    GetTextFaceA: [
      3,
      (h, n, buf) => {
        const dc = D(h);
        const f = dc && host.obj(dc.font, 'font');
        const name = (f && (f.face || f.name)) || 'MS Sans Serif';
        if (!buf) return name.length + 1;
        return host.putStr(buf, name, n);
      },
    ],
    GetBitmapDimensionEx: [2, (h, p) => (point(p, 0, 0), 1)],
    TranslateCharsetInfo: [
      3,
      (src, out) => {
        m.fill(out, 32, 0);
        m.w32(out, 0);
        m.w32(out + 4, 1252);
        m.w32(out + 24, 1);
        return 1;
      },
    ],
    GetCharWidthA: [
      4,
      function (h, first, last, out) {
        const size = host.heap.alloc(8);
        const one = host.heap.alloc(2);
        for (let c = first; c <= last; c++) {
          m.w8(one, c);
          gapi('GetTextExtentPoint32A').call(this, h, one, 1, size);
          m.w32(out + 4 * (c - first), m.r32(size));
        }
        host.heap.free(size);
        host.heap.free(one);
        return 1;
      },
    ],

    // ---- regions
    CreateRectRgn: [
      4,
      (l, t, r, b) => {
        const rc = norm(l, t, r, b);
        return newRgn(rcOk(rc) ? [rc] : []);
      },
    ],
    CreateRectRgnIndirect: [
      1,
      (p) => {
        const rc = norm(m.r32(p), m.r32(p + 4), m.r32(p + 8), m.r32(p + 12));
        return newRgn(rcOk(rc) ? [rc] : []);
      },
    ],
    CreateRoundRectRgn: [
      6,
      (l, t, r, b) => {
        const rc = norm(l, t, r, b);
        return newRgn(rcOk(rc) ? [rc] : []);
      },
    ],
    CreateEllipticRgnIndirect: [
      1,
      (p) => {
        const rc = norm(m.r32(p), m.r32(p + 4), m.r32(p + 8), m.r32(p + 12));
        return newRgn(rcOk(rc) ? [rc] : []);
      },
    ],
    SetRectRgn: [
      5,
      (h, l, t, r, b) => {
        const o = host.obj(h, 'rgn');
        if (!o) return 0;
        const rc = norm(l, t, r, b);
        o.rects = rcOk(rc) ? [rc] : [];
        return 1;
      },
    ],
    CombineRgn: [
      4,
      (dst, a, b, mode) => {
        const d = host.obj(dst, 'rgn');
        const ra = host.obj(a, 'rgn');
        const rb = host.obj(b, 'rgn');
        if (!d || !ra || (mode !== 5 && !rb)) return 0;
        const A = ra.rects;
        const B = rb ? rb.rects : [];
        let out;
        if (mode === 1) out = rgnAnd(A, B);
        else if (mode === 2) out = [...A, ...rgnMinus(B, A)];
        else if (mode === 3) out = [...rgnMinus(A, B), ...rgnMinus(B, A)];
        else if (mode === 4) out = rgnMinus(A, B);
        else out = A;
        d.rects = out.map((r) => ({ ...r }));
        return rgnKind(d.rects);
      },
    ],
    OffsetRgn: [
      3,
      (h, dx, dy) => {
        const o = host.obj(h, 'rgn');
        if (!o) return 0;
        o.rects = rgnOffset(o.rects, dx | 0, dy | 0);
        return rgnKind(o.rects);
      },
    ],
    GetRgnBox: [
      2,
      (h, p) => {
        const o = host.obj(h, 'rgn');
        if (!o) return 0;
        putRect(p, rgnBox(o.rects) || { l: 0, t: 0, r: 0, b: 0 });
        return rgnKind(o.rects);
      },
    ],
    EqualRgn: [
      2,
      (a, b) => {
        const ra = host.obj(a, 'rgn');
        const rb = host.obj(b, 'rgn');
        return ra && rb && sameRgn(ra.rects, rb.rects) ? 1 : 0;
      },
    ],
    PtInRegion: [
      3,
      (h, x, y) => {
        const o = host.obj(h, 'rgn');
        x |= 0;
        y |= 0;
        return o &&
          o.rects.some((r) => x >= r.l && x < r.r && y >= r.t && y < r.b)
          ? 1
          : 0;
      },
    ],
    RectInRegion: [
      2,
      (h, p) => {
        const o = host.obj(h, 'rgn');
        return o && rgnAndRect(o.rects, rect(p)).length ? 1 : 0;
      },
    ],
    SelectClipRgn: [
      2,
      (h, rgn) => {
        const dc = D(h);
        if (!dc) return 0;
        const o = rgn ? host.obj(rgn, 'rgn') : null;
        dc.appClip = o ? o.rects.map((r) => ({ ...r })) : null;
        return o ? rgnKind(o.rects) : 2;
      },
    ],
    ExtSelectClipRgn: [
      3,
      (h, rgn, mode) => {
        const dc = D(h);
        if (!dc) return 0;
        const o = rgn ? host.obj(rgn, 'rgn') : null;
        if (!o) {
          if (mode === 5) dc.appClip = null;
          return 2;
        }
        const B = o.rects;
        const A = dc.appClip;
        if (mode === 5 || !A) dc.appClip = B.map((r) => ({ ...r }));
        else if (mode === 1) dc.appClip = rgnAnd(A, B);
        else if (mode === 2) dc.appClip = [...A, ...rgnMinus(B, A)];
        else if (mode === 4) dc.appClip = rgnMinus(A, B);
        return rgnKind(dc.appClip);
      },
    ],
    GetClipRgn: [
      2,
      (h, rgn) => {
        const dc = D(h);
        const o = host.obj(rgn, 'rgn');
        if (!dc || !o) return -1;
        if (!dc.appClip) return 0;
        o.rects = dc.appClip.map((r) => ({ ...r }));
        return 1;
      },
    ],
    FillRgn: [
      3,
      (h, rgn, brush) => {
        const dc = D(h);
        const o = host.obj(rgn, 'rgn');
        if (!dc || !o) return 0;
        for (const r of o.rects) gdi.fill(dc, r.l, r.t, r.r, r.b, brush);
        return 1;
      },
    ],
    PaintRgn: [
      2,
      (h, rgn) => {
        const dc = D(h);
        const o = host.obj(rgn, 'rgn');
        if (!dc || !o) return 0;
        for (const r of o.rects) gdi.fill(dc, r.l, r.t, r.r, r.b, dc.brush);
        return 1;
      },
    ],
  });

  /** Draw part of a device-independent bitmap through a temporary bitmap. */
  const dibBlit = function (
    h,
    xd,
    yd,
    wd,
    hd,
    xs,
    ys,
    ws,
    hs,
    bits,
    bmi,
    usage,
    rop
  ) {
    const dc = D(h);
    if (!dc || !bits || !bmi) return 0;
    const info = gdi.readBmi(bmi, usage, dc);
    const rows = Math.abs(info.h);
    const bm = gdi.newBitmap(Math.max(info.w, 1), Math.max(rows, 1), false);
    gdi.dibToSurface(info, bits, host.obj(bm).surface);
    const mdc = gdi.newDC({ type: 'memory', ref: h });
    gapi('SelectObject').call(this, mdc, bm);
    // source rows count from the bottom of a bottom-up bitmap
    const top = info.h < 0 ? ys | 0 : rows - (ys | 0) - (hs | 0);
    gapi('StretchBlt').call(this, h, xd, yd, wd, hd, mdc, xs, top, ws, hs, rop);
    gapi('DeleteDC').call(this, mdc);
    gapi('DeleteObject').call(this, bm);
    return rows;
  };
  host.define('gdi32.dll', {
    StretchDIBits: [13, dibBlit],
    SetDIBitsToDevice: [
      12,
      function (h, xd, yd, w, hh, xs, ys, start, lines, bits, bmi, usage) {
        return dibBlit.call(
          this,
          h,
          xd,
          yd,
          w,
          hh,
          xs,
          ys,
          w,
          hh,
          bits,
          bmi,
          usage,
          0xcc0020
        );
      },
    ],
    SetDIBits: [
      7,
      function (h, hbm, start, lines, bits, bmi, usage) {
        const o = host.obj(hbm, 'bitmap');
        if (!o || !bits) return 0;
        gdi.dibToSurface(
          gdi.readBmi(bmi, usage, D(h)),
          bits,
          o.surface,
          start,
          lines
        );
        return lines;
      },
    ],
  });

  host.define('user32.dll', {
    MessageBoxIndirectA: [
      1,
      function* (p) {
        const text = m.r32(p + 12) >>> 0;
        const caption = m.r32(p + 16) >>> 0;
        if (host.onMessageBox) {
          const r = host.onMessageBox(
            text > 0xffff ? host.str(text, 0x10000) : `#${text}`,
            caption > 0xffff ? host.str(caption) : '',
            m.r32(p + 20) >>> 0
          );
          if (r) return r;
        }
        return yield* api('MessageBoxA').call(
          this,
          m.r32(p + 4) >>> 0,
          text > 0xffff ? text : 0,
          caption > 0xffff ? caption : 0,
          m.r32(p + 20) & ~0x80
        );
      },
    ],
  });

  // ---- characters
  const up1 = (b) => {
    const ch = String.fromCharCode(cp1252ToChar(b)).toUpperCase();
    const v = ch.length === 1 ? charToCp1252(ch.charCodeAt(0)) : -1;
    return v < 0 ? b : v;
  };
  const lo1 = (b) => {
    const ch = String.fromCharCode(cp1252ToChar(b)).toLowerCase();
    const v = ch.length === 1 ? charToCp1252(ch.charCodeAt(0)) : -1;
    return v < 0 ? b : v;
  };
  const mapA = (p, f) => {
    if (p < 0x10000) return f(p & 0xff);
    for (let a = p, b; (b = m.r8(a)); a++) m.w8(a, f(b));
    return p;
  };
  const mapW = (p, n, f) => {
    for (let i = 0; i < n; i++) {
      const t = f(String.fromCharCode(m.r16(p + 2 * i)));
      if (t.length === 1) m.w16(p + 2 * i, t.charCodeAt(0));
    }
    return n;
  };
  host.define('user32.dll', {
    CharUpperA: [1, (p) => mapA(p, up1)],
    CharLowerA: [1, (p) => mapA(p, lo1)],
    CharUpperW: [
      1,
      (p) => {
        if (p < 0x10000)
          return String.fromCharCode(p).toUpperCase().charCodeAt(0);
        mapW(p, host.wstr(p).length, (c) => c.toUpperCase());
        return p;
      },
    ],
    CharLowerW: [
      1,
      (p) => {
        if (p < 0x10000)
          return String.fromCharCode(p).toLowerCase().charCodeAt(0);
        mapW(p, host.wstr(p).length, (c) => c.toLowerCase());
        return p;
      },
    ],
    CharUpperBuffW: [2, (p, n) => mapW(p, n, (c) => c.toUpperCase())],
    CharLowerBuffW: [2, (p, n) => mapW(p, n, (c) => c.toLowerCase())],
    CharPrevA: [2, (start, p) => (p > start ? p - 1 : start)],
    CharNextW: [1, (p) => (m.r16(p) ? p + 2 : p)],
    IsCharAlphaW: [
      1,
      (c) => (/\p{L}/u.test(String.fromCharCode(c & 0xffff)) ? 1 : 0),
    ],
    IsCharAlphaNumericW: [
      1,
      (c) => (/[\p{L}\p{N}]/u.test(String.fromCharCode(c & 0xffff)) ? 1 : 0),
    ],
    IsCharUpperA: [1, (c) => (lo1(c & 0xff) !== (c & 0xff) ? 1 : 0)],
    IsCharLowerA: [1, (c) => (up1(c & 0xff) !== (c & 0xff) ? 1 : 0)],
    OemToCharBuffA: [
      3,
      (src, dst, n) => {
        m.move(dst, src, n);
        return 1;
      },
    ],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32UserMore };
