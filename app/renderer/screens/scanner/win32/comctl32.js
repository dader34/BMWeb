/**
 * @file comctl32: image lists (with their IStream format and drag images),
 * the status bar class, and WM_NOTIFY helpers the common controls share.
 */

const CLR_NONE = 0xffffffff;
const CLR_DEFAULT = 0xff000000;

/**
 * Run `fn(x, y, dst)` for each pixel of a w x h box at a logical point and
 * store what it returns (a COLORREF, or -1 to leave the pixel).
 */
function winPaintPixels(host, dc, x, y, w, h, fn) {
  const g = host.gdi;
  const s = g.surface(dc);
  if (!s || w <= 0 || h <= 0) return;
  const p = g.toDev(dc, x, y);
  const ox = p.x + dc.org.x;
  const oy = p.y + dc.org.y;
  const box = rcAnd(
    { l: ox, t: oy, r: ox + w, b: oy + h },
    { l: 0, t: 0, r: s.w, b: s.h }
  );
  if (!box) return;
  for (const c of g.clip(dc)) {
    const r = rcAnd(c, box);
    if (!r) continue;
    for (let Y = r.t; Y < r.b; Y++)
      for (let X = r.l; X < r.r; X++) {
        const v = fn(X - ox, Y - oy, s.get(X, Y));
        if (v >= 0) s.put(X, Y, v);
      }
  }
  s.touch(box.l, box.t, box.r, box.b);
}

/** Send WM_NOTIFY with an NMHDR followed by `extra` bytes; returns the reply. Yields. */
function* winNotify(host, w, code, extra = 0, fill = null) {
  const m = host.mem;
  const p = w.parent;
  if (!p || p === host.wm.desktop) return 0;
  const at = host.heap.alloc(12 + extra);
  m.fill(at, 12 + extra, 0);
  m.w32(at, w.hwnd);
  m.w32(at + 4, w.id);
  m.w32(at + 8, code);
  if (fill) fill(at + 12);
  const r = yield* host.wm.send(p, WM.NOTIFY, w.id, at);
  host.heap.free(at);
  return r;
}

/**
 * Install comctl32: image lists, the status bar, and the other common
 * control classes when their files are loaded.
 * @param {Win32Host} host
 */
function win32ComCtl32(host) {
  const m = host.mem;
  const gdi = host.gdi;
  const il = (h) => host.obj(h, 'imagelist');
  const surfOf = (hbm) => {
    const b = hbm && host.obj(hbm, 'bitmap');
    return b ? b.surface : null;
  };

  /** Copy one image from a strip into a new image slot. */
  const cut = (list, color, mask, sx) => {
    const img = {
      color: new RgbSurface(list.w, list.h),
      mask: list.flags & 1 ? new MonoSurface(list.w, list.h) : null,
    };
    for (let y = 0; y < list.h; y++)
      for (let x = 0; x < list.w; x++) {
        const cx = sx + x;
        const inside = color && cx < color.w && y < color.h;
        img.color.put(x, y, inside ? color.get(cx, y) : 0);
        if (img.mask)
          img.mask.put(
            x,
            y,
            mask && cx < mask.w && y < mask.h ? mask.get(cx, y) : 0
          );
      }
    return img;
  };

  /** Draw image `i` of a list at a logical point. */
  const drawImage = (list, i, dc, x, y, cw, ch, bk, fg, style) => {
    const img = list.images[i];
    if (!img) return 0;
    const w = cw || list.w;
    const h = ch || list.h;
    const useBk = bk === CLR_DEFAULT ? list.bk : bk;
    const blend = style & 4 ? 2 : style & 2 ? 1 : 0;
    const blendColor =
      fg === CLR_DEFAULT || fg === CLR_NONE ? WIN_SYSCOLORS[13] : fg & 0xffffff;
    const transparent = style & 1 || useBk === CLR_NONE;
    const maskOnly = style & 0x10;
    winPaintPixels(
      host,
      dc,
      x,
      y,
      Math.min(w, list.w),
      Math.min(h, list.h),
      (px, py, dst) => {
        const masked = img.mask ? !!img.mask.get(px, py) : false;
        if (maskOnly) return masked ? 0xffffff : 0;
        if (masked) return transparent ? -1 : useBk & 0xffffff;
        let c = img.color.get(px, py);
        if (blend === 2 && (px + py) & 1) c = blendColor;
        else if (blend === 1 && px & 1 && py & 1) c = blendColor;
        return c;
      }
    );
    const ov = (style >> 8) & 0xf;
    if (ov && list.overlays[ov - 1] >= 0 && list.overlays[ov - 1] !== i)
      drawImage(list, list.overlays[ov - 1], dc, x, y, cw, ch, CLR_NONE, fg, 1);
    return 1;
  };
  host.imageLists = { drawImage, il };

  /** Call method `slot` of a COM IStream with [this, ...args]. Yields. */
  const streamCall = function* (stream, slot, args) {
    const vtbl = m.r32(stream) >>> 0;
    return yield host.callback(m.r32(vtbl + 4 * slot) >>> 0, [stream, ...args]);
  };
  const streamRead = function* (stream, n) {
    const buf = host.heap.alloc(Math.max(n, 1));
    const got = host.heap.alloc(4);
    m.w32(got, 0);
    const hr = yield* streamCall(stream, 3, [buf, n, got]);
    const k = m.r32(got) >>> 0;
    const bytes = m.read(buf, k).slice();
    host.heap.free(buf);
    host.heap.free(got);
    return hr === 0 || hr === 1 ? bytes : null;
  };
  const streamWrite = function* (stream, bytes) {
    const buf = host.heap.alloc(Math.max(bytes.length, 1));
    m.write(buf, bytes);
    const hr = yield* streamCall(stream, 4, [buf, bytes.length, 0]);
    host.heap.free(buf);
    return hr === 0;
  };

  /** A BMP file (header and info first, then pixels) read from a stream into a surface. Yields. */
  const readBmp = function* (stream) {
    const fh = yield* streamRead(stream, 14);
    if (!fh || fh.length < 14 || fh[0] !== 0x42 || fh[1] !== 0x4d) return null;
    const dv = new DataView(fh.buffer, fh.byteOffset);
    const total = dv.getUint32(2, true);
    const rest = yield* streamRead(stream, total - 14);
    if (!rest) return null;
    const p = host.heap.alloc(rest.length);
    m.write(p, rest);
    const info = gdi.readBmi(p, 0);
    const surf = new RgbSurface(info.w, Math.abs(info.h));
    const off = dv.getUint32(10, true) - 14;
    gdi.dibToSurface(info, p + off, surf);
    host.heap.free(p);
    return surf;
  };

  /** A surface written as a 24-bit (or 1-bit for masks) BMP file. */
  const bmpBytes = (surf, mono) => {
    const w = surf.w;
    const h = surf.h;
    const bpp = mono ? 1 : 24;
    const stride = ((w * bpp + 31) >> 5) << 2;
    const pal = mono ? 8 : 0;
    const out = new Uint8Array(14 + 40 + pal + stride * h);
    const dv = new DataView(out.buffer);
    out[0] = 0x42;
    out[1] = 0x4d;
    dv.setUint32(2, out.length, true);
    dv.setUint32(10, 54 + pal, true);
    dv.setUint32(14, 40, true);
    dv.setInt32(18, w, true);
    dv.setInt32(22, h, true);
    dv.setUint16(26, 1, true);
    dv.setUint16(28, bpp, true);
    if (mono) dv.setUint32(58, 0xffffff, true);
    for (let y = 0; y < h; y++) {
      const row = 54 + pal + (h - 1 - y) * stride;
      for (let x = 0; x < w; x++) {
        const c = surf.get(x, y);
        if (mono) {
          if (c) out[row + (x >> 3)] |= 0x80 >> (x & 7);
        } else {
          out[row + 3 * x] = (c >> 16) & 0xff;
          out[row + 3 * x + 1] = (c >> 8) & 0xff;
          out[row + 3 * x + 2] = c & 0xff;
        }
      }
    }
    return out;
  };

  // drag image state: drawn onto the screen with the pixels under it saved
  const drag = {
    list: null,
    index: 0,
    hot: { x: 0, y: 0 },
    lock: null,
    shown: false,
    x: 0,
    y: 0,
    saved: null,
  };
  const dragHide = () => {
    if (!drag.saved) return;
    const s = host.wm.screen;
    const { x, y, px, w, h } = drag.saved;
    for (let yy = 0; yy < h; yy++)
      for (let xx = 0; xx < w; xx++) {
        const X = x + xx;
        const Y = y + yy;
        if (X >= 0 && Y >= 0 && X < s.w && Y < s.h)
          s.px[Y * s.w + X] = px[yy * w + xx];
      }
    s.touch(x, y, x + w, y + h);
    drag.saved = null;
    host.wm.present();
  };
  const dragShow = () => {
    dragHide();
    if (!drag.list || !drag.shown) return;
    const list = drag.list;
    const img = list.images[drag.index];
    if (!img) return;
    const s = host.wm.screen;
    const o = drag.lock ? host.wm.origin(drag.lock) : { x: 0, y: 0 };
    const x0 = o.x + drag.x - drag.hot.x;
    const y0 = o.y + drag.y - drag.hot.y;
    const px = new Uint32Array(list.w * list.h);
    for (let yy = 0; yy < list.h; yy++)
      for (let xx = 0; xx < list.w; xx++) {
        const X = x0 + xx;
        const Y = y0 + yy;
        if (X < 0 || Y < 0 || X >= s.w || Y >= s.h) continue;
        px[yy * list.w + xx] = s.px[Y * s.w + X];
        if (img.mask && img.mask.get(xx, yy)) continue;
        // drag images are drawn half-transparent with a dither
        if ((xx + yy) & 1) s.px[Y * s.w + X] = img.color.get(xx, yy);
      }
    drag.saved = { x: x0, y: y0, px, w: list.w, h: list.h };
    s.touch(x0, y0, x0 + list.w, y0 + list.h);
    host.wm.present();
  };

  const newList = (w, h, flags) =>
    host.newHandle({
      kind: 'imagelist',
      w,
      h,
      flags,
      images: [],
      bk: CLR_NONE,
      overlays: [-1, -1, -1, -1],
    });
  const addStrip = (list, color, mask) => {
    if (!color) return -1;
    const first = list.images.length;
    const n = Math.max(1, Math.floor(color.w / list.w));
    for (let k = 0; k < n; k++)
      list.images.push(cut(list, color, mask, k * list.w));
    return first;
  };

  host.define('comctl32.dll', {
    InitCommonControls: [0, () => 0],
    InitCommonControlsEx: [1, () => 1],
    ImageList_Create: [5, (cx, cy, flags) => newList(cx | 0, cy | 0, flags)],
    ImageList_Destroy: [
      1,
      (h) => {
        if (!il(h)) return 0;
        host.closeHandle(h);
        return 1;
      },
    ],
    ImageList_GetImageCount: [
      1,
      (h) => {
        const l = il(h);
        return l ? l.images.length : 0;
      },
    ],
    ImageList_SetIconSize: [
      3,
      (h, cx, cy) => {
        const l = il(h);
        if (!l) return 0;
        l.w = cx | 0;
        l.h = cy | 0;
        l.images = [];
        return 1;
      },
    ],
    ImageList_GetIconSize: [
      3,
      (h, pcx, pcy) => {
        const l = il(h);
        if (!l) return 0;
        if (pcx) m.w32(pcx, l.w);
        if (pcy) m.w32(pcy, l.h);
        return 1;
      },
    ],
    ImageList_Add: [
      3,
      (h, hbm, hmask) => {
        const l = il(h);
        return l ? addStrip(l, surfOf(hbm), surfOf(hmask)) : -1;
      },
    ],
    ImageList_Replace: [
      4,
      (h, i, hbm, hmask) => {
        const l = il(h);
        if (!l || i < 0 || i >= l.images.length) return 0;
        l.images[i] = cut(l, surfOf(hbm), surfOf(hmask), 0);
        return 1;
      },
    ],
    ImageList_ReplaceIcon: [
      3,
      (h, i, hicon) => {
        const l = il(h);
        const ic = host.obj(hicon, 'icon');
        if (!l || !ic) return -1;
        const img = {
          color: new RgbSurface(l.w, l.h),
          mask: l.flags & 1 ? new MonoSurface(l.w, l.h) : null,
        };
        for (let y = 0; y < l.h; y++)
          for (let x = 0; x < l.w; x++) {
            const sx = Math.floor((x * ic.w) / l.w);
            const sy = Math.floor((y * ic.h) / l.h);
            const masked = ic.mask.get(sx, sy);
            img.color.put(x, y, ic.color ? ic.color.get(sx, sy) : 0);
            if (img.mask) img.mask.put(x, y, masked);
            else if (masked) img.color.put(x, y, l.bk === CLR_NONE ? 0 : l.bk);
          }
        if (i === -1 || i === 0xffffffff || i >= l.images.length) {
          l.images.push(img);
          return l.images.length - 1;
        }
        l.images[i] = img;
        return i;
      },
    ],
    ImageList_Remove: [
      2,
      (h, i) => {
        const l = il(h);
        if (!l) return 0;
        if (i === -1 || i === 0xffffffff) l.images = [];
        else if (i >= 0 && i < l.images.length) l.images.splice(i, 1);
        else return 0;
        return 1;
      },
    ],
    ImageList_SetBkColor: [
      2,
      (h, c) => {
        const l = il(h);
        if (!l) return CLR_NONE;
        const old = l.bk;
        l.bk = c >>> 0;
        return old;
      },
    ],
    ImageList_GetBkColor: [
      1,
      (h) => {
        const l = il(h);
        return l ? l.bk : CLR_NONE;
      },
    ],
    ImageList_Draw: [
      6,
      (h, i, hdc, x, y, style) => {
        const l = il(h);
        const dc = host.obj(hdc, 'dc');
        return l && dc
          ? drawImage(
              l,
              i,
              dc,
              x | 0,
              y | 0,
              0,
              0,
              CLR_DEFAULT,
              CLR_DEFAULT,
              style
            )
          : 0;
      },
    ],
    ImageList_DrawEx: [
      10,
      (h, i, hdc, x, y, dx, dy, bk, fg, style) => {
        const l = il(h);
        const dc = host.obj(hdc, 'dc');
        return l && dc
          ? drawImage(
              l,
              i,
              dc,
              x | 0,
              y | 0,
              dx | 0,
              dy | 0,
              bk >>> 0,
              fg >>> 0,
              style
            )
          : 0;
      },
    ],
    ImageList_Read: [
      1,
      function* (stream) {
        const head = yield* streamRead(stream, 28);
        if (!head || head.length < 28) return 0;
        const dv = new DataView(head.buffer, head.byteOffset);
        if (dv.getUint16(0, true) !== 0x4c49) return 0;
        const count = dv.getUint16(4, true);
        const cx = dv.getUint16(10, true);
        const cy = dv.getUint16(12, true);
        const bk = dv.getUint32(14, true);
        const flags = dv.getUint16(18, true);
        const h = newList(cx, cy, flags);
        const l = il(h);
        l.bk = bk;
        for (let k = 0; k < 4; k++)
          l.overlays[k] = (dv.getInt16(20 + 2 * k, true) << 16) >> 16;
        const color = yield* readBmp(stream);
        const mask = flags & 1 ? yield* readBmp(stream) : null;
        if (!color) return 0;
        // images sit four to a row
        for (let i = 0; i < count; i++) {
          const col = i % 4;
          const row = Math.floor(i / 4);
          const img = {
            color: new RgbSurface(cx, cy),
            mask: mask ? new MonoSurface(cx, cy) : null,
          };
          for (let y = 0; y < cy; y++)
            for (let x = 0; x < cx; x++) {
              const sx = col * cx + x;
              const sy = row * cy + y;
              if (sx < color.w && sy < color.h)
                img.color.put(x, y, color.get(sx, sy));
              if (mask && sx < mask.w && sy < mask.h)
                img.mask.put(x, y, mask.get(sx, sy));
            }
          l.images.push(img);
        }
        return h;
      },
    ],
    ImageList_Write: [
      2,
      function* (h, stream) {
        const l = il(h);
        if (!l) return 0;
        const n = l.images.length;
        const rows = Math.max(1, Math.ceil(n / 4));
        const head = new Uint8Array(28);
        const dv = new DataView(head.buffer);
        dv.setUint16(0, 0x4c49, true);
        dv.setUint16(2, 0x101, true);
        dv.setUint16(4, n, true);
        dv.setUint16(6, rows * 4, true);
        dv.setUint16(8, 4, true);
        dv.setUint16(10, l.w, true);
        dv.setUint16(12, l.h, true);
        dv.setUint32(14, l.bk, true);
        dv.setUint16(18, l.flags, true);
        for (let k = 0; k < 4; k++)
          dv.setInt16(20 + 2 * k, l.overlays[k], true);
        const color = new RgbSurface(4 * l.w, rows * l.h);
        const mask = l.flags & 1 ? new MonoSurface(4 * l.w, rows * l.h) : null;
        l.images.forEach((img, i) => {
          const ox = (i % 4) * l.w;
          const oy = Math.floor(i / 4) * l.h;
          for (let y = 0; y < l.h; y++)
            for (let x = 0; x < l.w; x++) {
              color.put(ox + x, oy + y, img.color.get(x, y));
              if (mask && img.mask)
                mask.put(ox + x, oy + y, img.mask.get(x, y));
            }
        });
        if (!(yield* streamWrite(stream, head))) return 0;
        if (!(yield* streamWrite(stream, bmpBytes(color, false)))) return 0;
        if (mask && !(yield* streamWrite(stream, bmpBytes(mask, true))))
          return 0;
        return 1;
      },
    ],
    ImageList_BeginDrag: [
      4,
      (h, i, dx, dy) => {
        const l = il(h);
        if (!l) return 0;
        dragHide();
        drag.list = l;
        drag.index = i;
        drag.hot = { x: dx | 0, y: dy | 0 };
        drag.shown = false;
        return 1;
      },
    ],
    ImageList_EndDrag: [
      0,
      () => {
        dragHide();
        drag.list = null;
        drag.shown = false;
        drag.lock = null;
        return 1;
      },
    ],
    ImageList_DragEnter: [
      3,
      (hwnd, x, y) => {
        drag.lock = host.wm.win(hwnd);
        drag.x = x | 0;
        drag.y = y | 0;
        drag.shown = true;
        dragShow();
        return 1;
      },
    ],
    ImageList_DragLeave: [
      1,
      () => {
        drag.shown = false;
        dragHide();
        return 1;
      },
    ],
    ImageList_DragMove: [
      2,
      (x, y) => {
        drag.x = x | 0;
        drag.y = y | 0;
        if (drag.shown) dragShow();
        return 1;
      },
    ],
    ImageList_DragShowNolock: [
      1,
      (show) => {
        drag.shown = !!show;
        if (show) dragShow();
        else dragHide();
        return 1;
      },
    ],
    ImageList_SetDragCursorImage: [4, () => 1],
    ImageList_GetDragImage: [
      2,
      function (pt, hot) {
        if (!drag.list) return 0;
        if (pt) {
          m.w32(pt, drag.x);
          m.w32(pt + 4, drag.y);
        }
        if (hot) {
          m.w32(hot, drag.hot.x);
          m.w32(hot + 4, drag.hot.y);
        }
        if (!drag.handle)
          drag.handle = newList(drag.list.w, drag.list.h, drag.list.flags);
        const copy = il(drag.handle);
        copy.images = [drag.list.images[drag.index]].filter(Boolean);
        return drag.handle;
      },
    ],
  });

  if (host.controls) {
    win32StatusBarClass(host.controls);
    if (typeof win32ListViewClasses === 'function')
      win32ListViewClasses(host.controls);
  }
}

/**
 * The status bar class (msctls_statusbar32).
 * @param {Win32ControlKit} kit
 */
function win32StatusBarClass(kit) {
  const { host, wm, draw } = kit;
  const m = host.mem;
  const st = (w) => {
    if (!w.sb)
      w.sb = {
        parts: [{ right: -1, text: '', flags: 0, data: 0, icon: 0 }],
        simple: false,
        simpleText: { text: '', flags: 0, data: 0, icon: 0 },
        minHeight: 0,
        bk: CLR_DEFAULT,
      };
    return w.sb;
  };
  const textHeight = (w) =>
    host.fonts.metrics(host.obj(kit.font(w), 'font').lf).height;
  const barHeight = (w) => Math.max(textHeight(w) + 7, st(w).minHeight + 4);
  const hasGrip = (w) => {
    if (!(w.style & 0x100)) return false;
    const top = wm.topLevel(w);
    return !!(top && top.style & WS.thickFrame && !(top.style & WS.maximize));
  };
  /** Rectangles of the parts in client coordinates. */
  const rects = (w) => {
    const s = st(w);
    const { w: cw, h: ch } = kit.size(w);
    const grip = hasGrip(w) ? ch : 0;
    if (s.simple) return [{ l: 0, t: 2, r: cw - grip, b: ch }];
    let left = 0;
    return s.parts.map((p) => {
      const r = p.right === -1 || p.right > cw - grip ? cw - grip : p.right;
      const rc = { l: left, t: 2, r: Math.max(left, r), b: ch };
      left = r + 2;
      return rc;
    });
  };
  const paintPart = function* (w, hdc, dc, part, rc, index) {
    const flags = part.flags;
    if (!(flags & 0x100)) draw.edge(dc, rc, flags & 0x200 ? 4 : 2, 15);
    const inner = { l: rc.l + 1, t: rc.t + 1, r: rc.r - 1, b: rc.b - 1 };
    if (flags & 0x1000) {
      yield* kit.drawItem(w, 0, index, 1, 0, hdc, inner, part.data);
      return;
    }
    let x = inner.l + 2;
    if (part.icon && host.icons) {
      const ic = host.obj(part.icon, 'icon');
      if (ic) {
        host.icons.draw(
          dc,
          part.icon,
          x,
          inner.t + ((inner.b - inner.t - 16) >> 1),
          16,
          16,
          3
        );
        x += 18;
      }
    }
    const segs = part.text.split('\t');
    const fmts = [0x20 | 4 | 0x800, 0x20 | 4 | 1 | 0x800, 0x20 | 4 | 2 | 0x800];
    dc.textColor = WIN_SYSCOLORS[18];
    dc.bkMode = 1;
    segs.slice(0, 3).forEach((seg, k) => {
      if (seg)
        draw.text(
          dc,
          seg,
          { l: x, t: inner.t, r: inner.r - 2, b: inner.b },
          fmts[k]
        );
    });
  };
  const paint = function* (w, hdc, dc) {
    const s = st(w);
    const { w: cw, h: ch } = kit.size(w);
    dc.font = kit.font(w);
    draw.fillColor(
      dc,
      0,
      0,
      cw,
      ch,
      s.bk === CLR_DEFAULT ? WIN_SYSCOLORS[15] : s.bk & 0xffffff
    );
    const rs = rects(w);
    if (s.simple) yield* paintPart(w, hdc, dc, s.simpleText, rs[0], 255);
    else
      for (let i = 0; i < s.parts.length; i++)
        yield* paintPart(w, hdc, dc, s.parts[i], rs[i], i);
    if (hasGrip(w))
      draw.frameControl(dc, { l: cw - ch, t: 0, r: cw, b: ch }, 3, 8);
  };
  /** WM_SIZE from the parent: full width along the parent's bottom. Yields. */
  const reposition = function* (w) {
    if (w.style & 4) return;
    const p = w.parent;
    if (!p || p === wm.desktop) return;
    const h = barHeight(w);
    yield* wm.setPos(
      w,
      0,
      0,
      p.cl.b - p.cl.t - h,
      p.cl.r - p.cl.l,
      h,
      SWP.noZOrder | SWP.noActivate
    );
  };
  /** On create: keep the position given, take the parent's width and the bar's height. Yields. */
  const sizeOnCreate = function* (w) {
    if (w.style & 4) return;
    const p = w.parent;
    if (!p || p === wm.desktop) return;
    yield* wm.setPos(
      w,
      0,
      w.x,
      w.y - 1,
      p.cl.r - p.cl.l,
      barHeight(w),
      SWP.noZOrder | SWP.noActivate
    );
  };
  const partOf = (w, i) => {
    const s = st(w);
    if (i === 255) return s.simpleText;
    return s.parts[i] || null;
  };
  const mouse = function* (w, code, lp) {
    const p = kit.point(lp);
    const i = rects(w).findIndex((r) => p.x >= r.l && p.x < r.r);
    yield* winNotify(host, w, code, 28, (at) => {
      m.w32(at, st(w).simple ? 255 : i);
      m.w32(at + 4, 0);
      m.w32(at + 8, p.x);
      m.w32(at + 12, p.y);
    });
  };

  kit.register('msctls_statusbar32', 0x8b, function* (w, msg, wp, lp) {
    const s = st(w);
    switch (msg) {
      case WM.CREATE:
        yield* sizeOnCreate(w);
        return 0;
      case WM.SIZE:
        if (!w.sizing) {
          w.sizing = true;
          yield* reposition(w);
          w.sizing = false;
        }
        return 0;
      case WM.PAINT:
      case WM.PRINTCLIENT:
        return yield* kit.paint(w, wp, (hdc, dc) => paint(w, hdc, dc));
      case WM.ERASEBKGND:
        return 1;
      case WM.SETFONT:
        w.font = wp;
        if (lp) yield* kit.repaint(w);
        return 0;
      case WM.SETTEXT:
        s.parts[0].text = lp ? host.str(lp) : '';
        w.text = s.parts[0].text;
        yield* kit.repaint(w);
        return 1;
      case WM.GETTEXT:
        return host.putStr(lp, s.parts[0].text, wp);
      case WM.GETTEXTLENGTH:
        return s.parts[0].text.length;
      case WM.NCHITTEST:
        if (hasGrip(w)) {
          const o = wm.clientOrigin(w);
          const x = ((lp << 16) >> 16) - o.x;
          const { w: cw, h: ch } = kit.size(w);
          if (x >= cw - ch) return HT.bottomRight;
        }
        return HT.client;
      case WM.LBUTTONUP:
        yield* mouse(w, -2, lp);
        return 0;
      case WM.LBUTTONDBLCLK:
        yield* mouse(w, -3, lp);
        return 0;
      case WM.RBUTTONUP:
        yield* mouse(w, -5, lp);
        return 0;
      case WM.RBUTTONDBLCLK:
        yield* mouse(w, -6, lp);
        return 0;
      case 0x401: {
        // SB_SETTEXTA
        const part = partOf(w, wp & 0xff);
        if (!part) return 0;
        part.flags = wp & 0xff00;
        if (part.flags & 0x1000) {
          part.data = lp;
          part.text = '';
        } else part.text = lp ? host.str(lp) : '';
        yield* kit.repaint(w);
        return 1;
      }
      case 0x402: {
        // SB_GETTEXTA
        const part = partOf(w, wp & 0xff);
        if (!part) return 0;
        if (part.flags & 0x1000) return part.data;
        if (lp) host.putStr(lp, part.text, part.text.length + 1);
        return ((part.flags & 0xffff) << 16) | part.text.length;
      }
      case 0x403: {
        // SB_GETTEXTLENGTHA
        const part = partOf(w, wp & 0xff);
        return part ? ((part.flags & 0xffff) << 16) | part.text.length : 0;
      }
      case 0x404: {
        // SB_SETPARTS
        const n = Math.max(1, Math.min(wp, 256));
        const old = s.parts;
        s.parts = [];
        for (let i = 0; i < n; i++)
          s.parts.push({
            ...(old[i] || { text: '', flags: 0, data: 0, icon: 0 }),
            right: lp ? m.r32(lp + 4 * i) : -1,
          });
        yield* kit.repaint(w);
        return 1;
      }
      case 0x406: // SB_GETPARTS
        if (lp)
          for (let i = 0; i < Math.min(wp, s.parts.length); i++)
            m.w32(lp + 4 * i, s.parts[i].right);
        return s.parts.length;
      case 0x407: // SB_GETBORDERS
        if (lp) {
          m.w32(lp, 0);
          m.w32(lp + 4, 2);
          m.w32(lp + 8, 2);
        }
        return 1;
      case 0x408: // SB_SETMINHEIGHT
        s.minHeight = wp | 0;
        return 0;
      case 0x409: // SB_SIMPLE
        s.simple = !!wp;
        yield* kit.repaint(w);
        return 0;
      case 0x40a: {
        // SB_GETRECT
        const rs = rects(w);
        const r = s.simple ? rs[0] : rs[wp];
        if (!r || !lp) return 0;
        [r.l, r.t, r.r, r.b].forEach((v, k) => m.w32(lp + 4 * k, v));
        return 1;
      }
      case 0x40e: // SB_ISSIMPLE
        return s.simple ? 1 : 0;
      case 0x40f: {
        // SB_SETICON
        const part = partOf(w, wp === -1 || wp === 0xffffffff ? 255 : wp);
        if (!part) return 0;
        part.icon = lp;
        yield* kit.repaint(w);
        return 1;
      }
      case 0x414: {
        // SB_GETICON
        const part = partOf(w, wp === -1 || wp === 0xffffffff ? 255 : wp);
        return part ? part.icon : 0;
      }
      case 0x410: // SB_SETTIPTEXTA
      case 0x412:
        return 0;
      case 0x2001: {
        // SB_SETBKCOLOR
        const old = s.bk;
        s.bk = lp >>> 0;
        yield* kit.repaint(w);
        return old;
      }
      case 0x2005: // CCM_SETUNICODEFORMAT
      case 0x2006: // CCM_GETUNICODEFORMAT
        return 0;
    }
    return yield* kit.def(w, msg, wp, lp);
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    win32ComCtl32,
    win32StatusBarClass,
    winPaintPixels,
    winNotify,
    CLR_NONE,
    CLR_DEFAULT,
  };
