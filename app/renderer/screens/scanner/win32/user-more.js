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
      function (inst, name, dib = false) {
        return withRes(inst, () => base.bitmap.call(this, inst, name, dib));
      },
    ],
    LoadImageA: [
      6,
      function (inst, name, type, cx, cy, flags) {
        // from a file: not offered
        if (flags & 0x10) return 0;
        if (type === 0)
          return withRes(inst, () =>
            base.bitmap.call(this, inst, name, !!(flags & 0x2000))
          );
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
    CopyImage: [
      5,
      function (h, type, cx, cy, flags) {
        // icons and cursors are shared; a bitmap gets its own pixels
        if (type !== 0) return h;
        const copy = this.gdi.copyBitmap(h, cx | 0, cy | 0, !!(flags & 0x2000));
        // LR_COPYDELETEORG
        if (copy && flags & 8)
          this.apis.get('gdi32.dll!DeleteObject').fn.call(this, h);
        return copy;
      },
    ],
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
  // ---- windows and messages
  const wm_ = wm;
  const W = (h) => wm_.win(h);
  const putMsg = (p, q) => {
    m.w32(p, q.hwnd);
    m.w32(p + 4, q.msg);
    m.w32(p + 8, q.wp);
    m.w32(p + 12, q.lp);
    m.w32(p + 16, q.time);
    m.w32(p + 20, q.pt.x);
    m.w32(p + 24, q.pt.y);
  };
  const helpIds = new Map();
  /** Region of a window still to paint, in its client coordinates. */
  const updateRects = (w) => (w.upd || []).map((r) => ({ ...r }));
  host.define('user32.dll', {
    GetMessageA: [
      4,
      function* (p, h, lo, hi) {
        for (;;) {
          const q = yield* wm_.take(h, lo, hi, true);
          if (q) {
            putMsg(p, q);
            for (const hk of wm_.hooks.filter((x) => x.type === 3))
              yield this.callback(hk.proc, [0, 1, p]);
            return q.msg === 0x12 ? 0 : 1;
          }
          if (this.onGetMessageIdle && this.onGetMessageIdle()) {
            putMsg(p, {
              hwnd: 0,
              msg: 0x12,
              wp: 0,
              lp: 0,
              time: 0,
              pt: { x: 0, y: 0 },
            });
            return 0;
          }
          yield wm_.waitAny();
        }
      },
    ],
    GetQueueStatus: [0 + 1, () => 0],
    MsgWaitForMultipleObjects: [
      5,
      function* (n, handles, all, ms) {
        const q = yield* wm_.take(0, 0, 0, false);
        if (q) return n;
        if (!ms) return 0x102;
        if (ms >>> 0 === 0xffffffff) {
          yield wm_.waitAny();
          return n;
        }
        // nothing came in the time given: the caller hears that it ran out
        let late = false;
        const timer = setTimeout(() => {
          late = true;
          wm_.wake();
        }, ms >>> 0);
        yield wm_.waitAny();
        clearTimeout(timer);
        if (late && !(yield* wm_.take(0, 0, 0, false))) return 0x102;
        return n;
      },
    ],
    WaitForInputIdle: [2, () => 0],
    PostThreadMessageA: [
      4,
      (thread, msg, wp, lp) => {
        wm_.post(0, msg, wp, lp);
        return 1;
      },
    ],
    IsWindowUnicode: [1, () => 0],
    SetWindowContextHelpId: [
      2,
      (h, id) => {
        helpIds.set(h, id);
        return 1;
      },
    ],
    GetWindowContextHelpId: [1, (h) => helpIds.get(h) || 0],
    MoveWindow: [
      6,
      function* (h, x, y, cx, cy, repaint) {
        const w = W(h);
        if (!w) return err(1400);
        yield* wm_.setPos(
          w,
          0,
          x | 0,
          y | 0,
          cx | 0,
          cy | 0,
          SWP.noZOrder | SWP.noActivate | (repaint ? 0 : SWP.noRedraw)
        );
        return 1;
      },
    ],
    BringWindowToTop: [
      1,
      function* (h) {
        const w = W(h);
        if (!w) return err(1400);
        yield* wm_.setPos(w, 0, 0, 0, 0, 0, SWP.noMove | SWP.noSize);
        return 1;
      },
    ],
    SetParent: [
      2,
      (h, np) => {
        const w = W(h);
        const to = np ? W(np) : wm_.desktop;
        if (!w || !to) return 0;
        const old = w.parent;
        const i = old.children.indexOf(w);
        if (i >= 0) old.children.splice(i, 1);
        w.parent = to;
        to.children.unshift(w);
        wm_.changed();
        wm_.invalidate(to, null, true, true);
        if (old !== wm_.desktop) wm_.invalidate(old, null, true, true);
        return old === wm_.desktop ? 0 : old.hwnd;
      },
    ],
    GetWindowTextLengthA: [
      1,
      function* (h) {
        const w = W(h);
        return w ? yield* wm_.send(w, WM.GETTEXTLENGTH, 0, 0) : 0;
      },
    ],
    AdjustWindowRect: [
      3,
      function (p, style, menu) {
        return host.apis
          .get('user32.dll!AdjustWindowRectEx')
          .fn.call(this, p, style, menu, 0);
      },
    ],
    GetUpdateRgn: [
      3,
      (h, rgn) => {
        const w = W(h);
        const o = host.obj(rgn, 'rgn');
        if (!w || !o) return 0;
        o.rects = updateRects(w);
        return !o.rects.length ? 1 : o.rects.length === 1 ? 2 : 3;
      },
    ],
    InvalidateRgn: [
      3,
      (h, rgn, erase) => {
        const w = W(h);
        if (!w) return 0;
        const o = rgn ? host.obj(rgn, 'rgn') : null;
        if (!o) wm_.invalidate(w, null, !!erase, !(w.style & WS.clipChildren));
        else
          for (const r of o.rects)
            wm_.invalidate(w, r, !!erase, !(w.style & WS.clipChildren));
        return 1;
      },
    ],
    ValidateRgn: [
      2,
      (h) => {
        const w = W(h);
        if (w) wm_.validate(w, null);
        return 1;
      },
    ],
    SetWindowRgn: [3, () => 1],
    GetWindowRgn: [2, () => 0],
    WindowFromDC: [
      1,
      (h) => {
        const dc = host.obj(h, 'dc');
        return dc && dc.hwnd ? dc.hwnd : 0;
      },
    ],
    ChildWindowFromPointEx: [
      4,
      (h, x, y) => {
        const w = W(h);
        if (!w) return 0;
        const c = wm_.childAt(w, x | 0, y | 0);
        return c ? c.hwnd : h;
      },
    ],
    FindWindowW: [2, () => 0],
    AttachThreadInput: [3, () => 1],
    GetAsyncKeyState: [1, (vk) => (wm_.keys[vk & 0xff] & 0x80 ? 0x8000 : 0)],
    GetCaretBlinkTime: [0, () => 530],
    SetCaretBlinkTime: [1, () => 1],
    GetDialogBaseUnits: [0, () => (16 << 16) | 8],
    SetCursorPos: [2, () => 1],
    ClipCursor: [1, () => 1],
    keybd_event: [4, () => 0],
    VkKeyScanA: [1, (c) => c & 0xff],
    VkKeyScanW: [1, (c) => c & 0xff],
    ToAscii: [5, () => 0],
    IsClipboardFormatAvailable: [
      1,
      (f) => (host.clipboard && host.clipboard.data.has(f) ? 1 : 0),
    ],
    GetClipboardFormatNameA: [
      3,
      (f, buf, n) => {
        const name = host.atoms.name(f);
        return name === null ? 0 : host.putStr(buf, name, n);
      },
    ],
    CountClipboardFormats: [
      0,
      () => (host.clipboard ? host.clipboard.data.size : 0),
    ],
    GetClipboardOwner: [0, () => 0],
    SubtractRect: [
      3,
      (out, a, b) => {
        const left = rgnMinusRect([rect(a)], rect(b));
        const box = rgnBox(left) || { l: 0, t: 0, r: 0, b: 0 };
        putRect(out, box);
        return left.length ? 1 : 0;
      },
    ],
    CopyRect: [
      2,
      (d, s2) => {
        putRect(d, rect(s2));
        return 1;
      },
    ],
    SetRectEmpty: [
      1,
      (p) => {
        putRect(p, { l: 0, t: 0, r: 0, b: 0 });
        return 1;
      },
    ],
    // ---- accelerators: kept, and matched by the program's own code
    CreateAcceleratorTableA: [
      2,
      (p, n) =>
        host.newHandle({
          kind: 'accel',
          keys: Array.from({ length: n }, (_, i) => ({
            flags: m.r8(p + 6 * i),
            key: m.r16(p + 6 * i + 2),
            cmd: m.r16(p + 6 * i + 4),
          })),
        }),
    ],
    CopyAcceleratorTableA: [
      3,
      (h, out, n) => {
        const t = host.obj(h, 'accel');
        if (!t) return 0;
        if (!out) return t.keys.length;
        t.keys.slice(0, n).forEach((k, i) => {
          m.w8(out + 6 * i, k.flags);
          m.w16(out + 6 * i + 2, k.key);
          m.w16(out + 6 * i + 4, k.cmd);
        });
        return Math.min(n, t.keys.length);
      },
    ],
    DestroyAcceleratorTable: [1, (h) => (host.closeHandle(h) ? 1 : 0)],
    LoadAcceleratorsA: [
      2,
      function (h, name) {
        const res = this.resFor(h);
        const e = res && res.find(9, name < 0x10000 ? name : this.str(name));
        if (!e) return 0;
        const d = res.data(e);
        const keys = [];
        for (let at = d.at; at + 8 <= d.at + d.size; at += 8) {
          const flags = m.r8(at);
          keys.push({ flags, key: m.r16(at + 2), cmd: m.r16(at + 4) });
          if (flags & 0x80) break;
        }
        return host.newHandle({ kind: 'accel', keys });
      },
    ],
    TranslateAcceleratorA: [
      3,
      function* (h, table, msgp) {
        const t = host.obj(table, 'accel');
        const w = W(h);
        const msg = m.r32(msgp + 4);
        if (!t || !w || (msg !== 0x100 && msg !== 0x104)) return 0;
        const vk = m.r32(msgp + 8) & 0xffff;
        const down = (k) => !!(wm_.keys[k] & 0x80);
        for (const k of t.keys) {
          if (!(k.flags & 1) || k.key !== vk) continue;
          if (!!(k.flags & 4) !== down(0x10)) continue;
          if (!!(k.flags & 8) !== down(0x11)) continue;
          if (!!(k.flags & 0x10) !== down(0x12)) continue;
          yield* wm_.send(w, WM.COMMAND, (1 << 16) | k.cmd, 0);
          return 1;
        }
        return 0;
      },
    ],
    // ---- messages by another name
    SendMessageW: [
      4,
      function* (h, msg, wp, lp) {
        return yield* host.apis
          .get('user32.dll!SendMessageA')
          .fn.call(this, h, msg, wp, lp);
      },
    ],
    PostMessageW: [
      4,
      function (h, msg, wp, lp) {
        return host.apis
          .get('user32.dll!PostMessageA')
          .fn.call(this, h, msg, wp, lp);
      },
    ],
    PeekMessageW: [
      5,
      function* (p, h, lo, hi, flags) {
        return yield* host.apis
          .get('user32.dll!PeekMessageA')
          .fn.call(this, p, h, lo, hi, flags);
      },
    ],
    GetMessageW: [
      4,
      function* (p, h, lo, hi) {
        return yield* host.apis
          .get('user32.dll!GetMessageA')
          .fn.call(this, p, h, lo, hi);
      },
    ],
    DispatchMessageW: [
      1,
      function* (p) {
        return yield* host.apis
          .get('user32.dll!DispatchMessageA')
          .fn.call(this, p);
      },
    ],
    IsDialogMessageA: [2, () => 0],
    SetMenuDefaultItem: [3, () => 1],
    DragDetect: [3, () => 0],
    GetMenuItemRect: [4, () => 0],
    FlashWindow: [2, () => 0],
    GetInputState: [0, () => 0],
    SetWindowsHookExW: [
      4,
      function (type, proc, inst, thread) {
        return host.apis
          .get('user32.dll!SetWindowsHookExA')
          .fn.call(this, type, proc, inst, thread);
      },
    ],
  });
  host.define('shell32.dll', {
    DragAcceptFiles: [2, () => 0],
    DragFinish: [1, () => 0],
    DragQueryFileA: [4, () => 0],
  });
  host.define('comdlg32.dll', {
    CommDlgExtendedError: [
      0,
      function () {
        return this.commDlgError ? this.mem.r32(this.commDlgError) : 0;
      },
    ],
  });
  host.define('gdi32.dll', {
    GetTextMetricsW: [
      2,
      function (h, out) {
        const a = host.heap.alloc(64);
        const ok = gapi('GetTextMetricsA').call(this, h, a);
        if (ok) {
          m.move(out, a, 44);
          for (let i = 0; i < 4; i++) m.w16(out + 44 + 2 * i, m.r8(a + 44 + i));
          for (let i = 0; i < 5; i++) m.w8(out + 52 + i, m.r8(a + 48 + i));
        }
        host.heap.free(a);
        return ok;
      },
    ],
    GetTextFaceW: [
      3,
      (h, n, buf) => {
        const dc = D(h);
        const f = dc && host.obj(dc.font, 'font');
        const name = (f && f.lf && f.lf.face) || 'MS Sans Serif';
        if (!buf) return name.length + 1;
        return host.putWStr(buf, name, n) + 1;
      },
    ],
    GetTextExtentPoint32W: [
      4,
      function (h, s, n, out) {
        const a = host.heap.alloc(n + 1);
        for (let i = 0; i < n; i++) {
          const b = charToCp1252(m.r16(s + 2 * i));
          m.w8(a + i, b < 0 ? 0x3f : b);
        }
        const r = gapi('GetTextExtentPoint32A').call(this, h, a, n, out);
        host.heap.free(a);
        return r;
      },
    ],
    ExtTextOutW: [
      8,
      function (h, x, y, opts, rc, s, n, dx) {
        const a = host.heap.alloc(n + 1);
        for (let i = 0; i < n; i++) {
          const b = charToCp1252(m.r16(s + 2 * i));
          m.w8(a + i, b < 0 ? 0x3f : b);
        }
        const r = gapi('ExtTextOutA').call(this, h, x, y, opts, rc, a, n, dx);
        host.heap.free(a);
        return r;
      },
    ],
    EnumFontFamiliesExA: [5, () => 1],
    EnumFontFamiliesA: [4, () => 1],
    EnumFontsA: [4, () => 1],
  });
  host.define('user32.dll', {
    BeginDeferWindowPos: [1, () => host.newHandle({ kind: 'dwp', moves: [] })],
    DeferWindowPos: [
      8,
      (h, hwnd, after, x, y, cx, cy, flags) => {
        const d = host.obj(h, 'dwp');
        if (!d) return 0;
        d.moves.push([hwnd, after >>> 0, x | 0, y | 0, cx | 0, cy | 0, flags]);
        return h;
      },
    ],
    EndDeferWindowPos: [
      1,
      function* (h) {
        const d = host.obj(h, 'dwp');
        if (!d) return 0;
        host.closeHandle(h);
        for (const [hwnd, ...rest] of d.moves) {
          const w = W(hwnd);
          if (w) yield* wm_.setPos(w, ...rest);
        }
        return 1;
      },
    ],
  });

  // ---- menus: the older calls, on top of InsertMenu
  const call = (name) => host.apis.get(`user32.dll!${name}`).fn;
  host.define('user32.dll', {
    AppendMenuA: [
      4,
      function (h, flags, id, p) {
        return call('InsertMenuA').call(
          this,
          h,
          0xffffffff,
          flags | 0x400,
          id,
          p
        );
      },
    ],
    ModifyMenuA: [
      5,
      function (h, pos, flags, id, p) {
        const f = host.menus.find(h, pos, !!(flags & 0x400));
        if (!f) return 0;
        const it = f.item;
        const kind = flags & (0x800 | 0x4 | 0x100);
        it.type = flags & (0x800 | 0x4 | 0x100 | 0x40 | 0x20 | 0x4000 | 0x200);
        it.state = flags & (1 | 2 | 8 | 0x1000);
        it.id = flags & 0x10 ? 0 : id;
        it.sub = flags & 0x10 ? id : 0;
        if (!kind) it.text = p ? this.str(p) : '';
        else if (flags & 0x100) it.data = p;
        for (const w of host.wm.windows.values())
          if (w.menu === h && !(w.style & 0x40000000))
            host.user.ncPaint(w, host.wm.active === w);
        return 1;
      },
    ],
    LoadMenuA: [2, () => 0],
    DrawTextExA: [
      6,
      function (h, p, n, rect, format) {
        return call('DrawTextA').call(this, h, p, n, rect, format);
      },
    ],
    TabbedTextOutA: [8, () => 0],
    GetTabbedTextExtentA: [5, () => 0],
    CreateCursor: [7, () => 0],
    // dialogs from templates and DDE conversations: not offered
    CreateDialogParamA: [5, () => 0],
    CreateDialogIndirectParamA: [5, () => 0],
    DialogBoxParamA: [5, () => -1],
    EndDialog: [2, () => 0],
    CheckDlgButton: [3, () => 0],
    IsDlgButtonChecked: [2, () => 0],
    GetDlgItemInt: [4, () => 0],
    SetDlgItemInt: [4, () => 0],
    GetDlgItemTextA: [4, () => 0],
    SetDlgItemTextA: [3, () => 0],
    SendDlgItemMessageA: [5, () => 0],
    GetNextDlgTabItem: [3, () => 0],
    DdeInitializeA: [4, () => 0x4006],
    DdeUninitialize: [1, () => 1],
    DdeNameService: [4, () => 0],
    DdeConnect: [4, () => 0],
    DdeDisconnect: [1, () => 1],
    DdeClientTransaction: [8, () => 0],
    DdeAbandonTransaction: [3, () => 1],
    DdeCreateStringHandleA: [3, () => 0],
    DdeFreeStringHandle: [2, () => 1],
    DdeCmpStringHandles: [2, () => 0],
    DdeQueryStringA: [5, () => 0],
    DdeCreateDataHandle: [7, () => 0],
    DdeFreeDataHandle: [1, () => 1],
    DdeGetData: [4, () => 0],
    DdeGetLastError: [1, () => 0x4006],
    DdePostAdvise: [3, () => 0],
    DdeQueryConvInfo: [3, () => 0],
    DdeSetUserHandle: [3, () => 0],
  });
  const shape = (n) => [
    n,
    function (h, l, t, r, b) {
      return host.apis.get('gdi32.dll!Rectangle').fn.call(this, h, l, t, r, b);
    },
  ];
  host.define('gdi32.dll', {
    RoundRect: shape(7),
    Ellipse: shape(5),
    Arc: [9, () => 1],
    Pie: [9, () => 1],
    BeginPath: [1, () => 0],
    EndPath: [1, () => 0],
    WidenPath: [1, () => 0],
    PathToRegion: [1, () => 0],
    ExtCreateRegion: [3, () => 0],
    SetBitmapBits: [3, () => 0],
    Escape: [5, () => 0],
    AbortDoc: [1, () => -1],
    ResetDCA: [2, (h) => h],
    // metafiles: not recorded
    CreateMetaFileA: [1, () => 0],
    CloseMetaFile: [1, () => 0],
    CopyMetaFileA: [2, () => 0],
    DeleteMetaFile: [1, () => 1],
    EnumMetaFile: [4, () => 0],
    PlayMetaFile: [2, () => 0],
    PlayMetaFileRecord: [4, () => 0],
    GetMetaFileBitsEx: [3, () => 0],
    SetMetaFileBitsEx: [2, () => 0],
    CreateEnhMetaFileA: [4, () => 0],
    CloseEnhMetaFile: [1, () => 0],
  });
  host.define('kernel32.dll', {
    CreateProcessA: [10, () => 0],
    CreateProcessW: [10, () => 0],
    WinExec: [2, () => 2],
    GetExitCodeProcess: [2, () => 0],
    SetLocalTime: [1, () => 1],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32UserMore };
