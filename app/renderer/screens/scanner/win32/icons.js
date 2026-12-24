/**
 * @file Icons, cursors and resource bitmaps: loading them from the program's
 * resources, the stock ones Windows provides, and drawing icons with their
 * masks.
 */

class Win32Icons {
  /**
   * @param {Win32Host} host
   */
  constructor(host) {
    this.host = host;
    this.system = new Map();
  }

  /** @private An icon or cursor object from colour and mask surfaces. */
  make(w, h, color, mask, opts = {}) {
    return this.host.newHandle({
      kind: 'icon',
      w,
      h,
      color,
      mask,
      hot: opts.hot || { x: w >> 1, y: h >> 1 },
      cursor: !!opts.cursor,
      css: opts.css || null,
      small: opts.small || null,
    });
  }

  /** @private Read an icon or cursor image (DIB with mask) at an address. */
  fromImage(at, cursor) {
    const host = this.host;
    const m = host.mem;
    let hot = null;
    if (cursor) {
      hot = { x: m.r16(at), y: m.r16(at + 2) };
      at += 4;
    }
    const info = host.gdi.readBmi(at, 0);
    const w = info.w;
    const h = Math.abs(info.h) >> 1;
    const bits = info.colorsAt + 4 * info.palette.length;
    const xorStride = ((w * info.bpp + 31) >> 5) << 2;
    const andAt = bits + xorStride * h;
    const xorSurf = new DibSurface(
      m,
      bits,
      w,
      h,
      info.bpp,
      info.palette,
      info.masks
    );
    const andSurf = new DibSurface(m, andAt, w, h, 1, [0, 0xffffff]);
    const color = new RgbSurface(w, h);
    const mask = new MonoSurface(w, h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        color.put(x, y, xorSurf.get(x, y));
        mask.put(x, y, andSurf.get(x, y));
      }
    if (info.bpp === 32) {
      // alpha icons: treat transparent pixels as masked
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const a = m.r8(bits + (h - 1 - y) * xorStride + 4 * x + 3);
          if (!a) mask.put(x, y, 0xffffff);
        }
    }
    return { w, h, color, mask, hot };
  }

  /**
   * An icon or cursor from the program's resources, the size nearest `want`.
   * @param {number | string} name
   * @param {boolean} cursor
   */
  fromResource(name, cursor, want = 32) {
    const host = this.host;
    const m = host.mem;
    const res = host.res;
    const group = res.find(cursor ? 12 : 14, name);
    if (!group) return 0;
    const { at } = res.data(group);
    const n = m.r16(at + 4);
    let best = null;
    for (let i = 0; i < n; i++) {
      const e = at + 6 + 14 * i;
      const w = cursor ? m.r16(e) : m.r8(e) || 256;
      const bpp = m.r16(e + 6);
      const id = m.r16(e + 12);
      const score = Math.abs(w - want) * 100 - Math.min(bpp, 32);
      if (!best || score < best.score) best = { id, score };
    }
    if (!best) return 0;
    const img = res.find(cursor ? 1 : 3, best.id);
    if (!img) return 0;
    const own = this.fromImage(res.data(img).at, cursor);
    const d = (!cursor && host.iconFilter && host.iconFilter(own, name)) || own;
    const css = cursor ? this.cssCursor(d) : null;
    return this.make(d.w, d.h, d.color, d.mask, {
      hot: d.hot || undefined,
      cursor,
      css,
      small: d.small,
    });
  }

  /** @private A CSS cursor value for a cursor image, when a canvas exists. */
  cssCursor(d) {
    const mk = this.host.fonts && this.host.fonts.makeCanvas;
    if (!mk) return 'default';
    const c = mk(d.w, d.h);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(d.w, d.h);
    for (let y = 0; y < d.h; y++)
      for (let x = 0; x < d.w; x++) {
        const k = 4 * (y * d.w + x);
        const masked = d.mask.get(x, y);
        const col = d.color.get(x, y);
        if (masked && !col) continue;
        const v = masked ? 0x000000 : col;
        img.data[k] = v & 0xff;
        img.data[k + 1] = (v >> 8) & 0xff;
        img.data[k + 2] = (v >> 16) & 0xff;
        img.data[k + 3] = 255;
      }
    ctx.putImageData(img, 0, 0);
    if (!c.toDataURL) return 'default';
    return `url(${c.toDataURL()}) ${d.hot ? d.hot.x : 0} ${d.hot ? d.hot.y : 0}, default`;
  }

  /** One of Windows' own icons (IDI_*). */
  stock(id) {
    if (this.system.has(id)) return this.system.get(id);
    const w = 32;
    const color = new RgbSurface(w, w);
    const mask = new MonoSurface(w, w);
    mask.bits.fill(1);
    const dot = (x, y, c) => {
      if (x < 0 || y < 0 || x >= w || y >= w) return;
      color.put(x, y, c);
      mask.put(x, y, 0);
    };
    const disc = (cx, cy, r, c) => {
      for (let y = 0; y < w; y++)
        for (let x = 0; x < w; x++)
          if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r) dot(x, y, c);
    };
    const glyph = (rows, x0, y0, c) =>
      rows.forEach((row, y) =>
        [...row].forEach((ch, x) => ch === '#' && dot(x0 + x, y0 + y, c))
      );
    switch (id) {
      case 32513: // hand / error
        disc(16, 16, 15, 0x000000);
        disc(16, 16, 14, 0x0000ff);
        glyph(
          [
            '##......##',
            '###....###',
            '.###..###.',
            '..######..',
            '...####...',
            '...####...',
            '..######..',
            '.###..###.',
            '###....###',
            '##......##',
          ],
          11,
          11,
          0xffffff
        );
        break;
      case 32514: // question
      case 32516: // information
        disc(16, 14, 13, 0x000000);
        disc(16, 14, 12, 0xffffff);
        for (let k = 0; k < 6; k++) {
          dot(9 - k, 25 + k, 0);
          dot(10 - k, 25 + k, 0xffffff);
        }
        if (id === 32514)
          glyph(
            [
              '.####.',
              '##..##',
              '....##',
              '...##.',
              '..##..',
              '..##..',
              '......',
              '..##..',
              '..##..',
            ],
            13,
            9,
            0x800000
          );
        else
          glyph(
            [
              '..##..',
              '..##..',
              '......',
              '.###..',
              '..##..',
              '..##..',
              '..##..',
              '..##..',
              '.####.',
            ],
            13,
            8,
            0x800000
          );
        break;
      case 32515: // exclamation
        for (let y = 2; y < 30; y++) {
          const half = ((y - 2) * 14) / 28;
          for (let x = Math.round(16 - half); x <= Math.round(16 + half); x++)
            dot(x, y, 0x00ffff);
          dot(Math.round(16 - half), y, 0);
          dot(Math.round(16 + half), y, 0);
        }
        for (let x = 2; x < 31; x++) dot(x, 29, 0);
        glyph(
          ['##', '##', '##', '##', '##', '##', '##', '..', '##', '##'],
          15,
          12,
          0
        );
        break;
      default: // application
        for (let y = 4; y < 28; y++)
          for (let x = 2; x < 30; x++) dot(x, y, y < 8 ? 0x800000 : 0xffffff);
        for (let x = 2; x < 30; x++) {
          dot(x, 4, 0);
          dot(x, 27, 0);
        }
        for (let y = 4; y < 28; y++) {
          dot(2, y, 0);
          dot(29, y, 0);
        }
    }
    const h = this.make(w, w, color, mask);
    this.system.set(id, h);
    return h;
  }

  /** Draw an icon at a logical point, scaled to cw x ch. */
  draw(dc, hicon, x, y, cw, ch, flags = 3) {
    const host = this.host;
    const whole = host.obj(hicon, 'icon');
    if (!whole) return 0;
    // a small size drawn on its own, when the icon has one
    const ic =
      whole.small && cw === whole.small.w && ch === whole.small.h
        ? whole.small
        : whole;
    const g = host.gdi;
    const s = g.surface(dc);
    if (!s) return 0;
    const dark = host.look === 'dark';
    cw = cw || ic.w;
    ch = ch || ic.h;
    const clip = g.clip(dc);
    const p = g.toDev(dc, x, y);
    const ox = p.x + dc.org.x;
    const oy = p.y + dc.org.y;
    for (let yy = 0; yy < ch; yy++) {
      const sy = Math.floor((yy * ic.h) / ch);
      for (let xx = 0; xx < cw; xx++) {
        const sx = Math.floor((xx * ic.w) / cw);
        const masked = ic.mask.get(sx, sy) ? 1 : 0;
        const col = ic.color ? ic.color.get(sx, sy) : 0;
        const X = ox + xx;
        const Y = oy + yy;
        if (X < 0 || Y < 0 || X >= s.w || Y >= s.h) continue;
        let inClip = false;
        for (const a of clip)
          if (X >= a.l && X < a.r && Y >= a.t && Y < a.b) {
            inClip = true;
            break;
          }
        if (!inClip) continue;
        let d = s.get(X, Y);
        if (flags & 1) d = masked ? d : 0;
        // a pixel that inverts what is under it shows black on a light
        // window; the dark look keeps it black
        if (flags & 2)
          d = !masked ? col : dark && col === 0xffffff ? 0 : d ^ col;
        s.put(X, Y, d);
      }
    }
    s.touch(ox, oy, ox + cw, oy + ch);
    return 1;
  }
}

class Win32Cursors {
  /**
   * @param {Win32Host} host
   */
  constructor(host) {
    this.host = host;
    this.ids = new Map();
  }

  /** A handle for one of Windows' cursors (IDC_*). */
  system(id) {
    let h = this.ids.get(id);
    if (!h) {
      h = this.host.newHandle({
        kind: 'icon',
        cursor: true,
        w: 32,
        h: 32,
        color: null,
        mask: new MonoSurface(32, 32),
        css: WIN_CURSORS[id] || 'default',
        hot: { x: 0, y: 0 },
      });
      this.ids.set(id, h);
    }
    return h;
  }

  /** CSS for a cursor handle. */
  css(h) {
    const c = this.host.obj(h, 'icon');
    return c ? c.css || 'default' : 'default';
  }
}

/**
 * Install the icon, cursor and bitmap stand-ins.
 * @param {Win32Host} host
 */
function win32IconApis(host) {
  const m = host.mem;
  const icons = host.icons;
  const key = (p) => (p < 0x10000 ? p : host.str(p));
  /** handles of icons and cursors loaded from resources, by module and name */
  const loaded = new Map();
  /** An icon or cursor resource's handle: loaded once, the same handle after. */
  const loadOnce = (inst, name, cursor) => {
    const id = `${inst}|${cursor ? 'c' : 'i'}|${typeof name === 'string' ? name.toUpperCase() : `#${name}`}`;
    const have = loaded.get(id);
    if (have && host.obj(have, 'icon')) return have;
    const h = icons.fromResource(name, cursor) || 0;
    if (h) loaded.set(id, h);
    return h;
  };
  host.define('user32.dll', {
    LoadIconA: [
      2,
      function (inst, name) {
        if (!inst || (name >= 32512 && name < 32520)) return icons.stock(name);
        return loadOnce(inst, key(name), false);
      },
    ],
    LoadCursorA: [
      2,
      function (inst, name) {
        if (!inst) return this.cursors.system(name);
        return loadOnce(inst, key(name), true);
      },
    ],
    CreateIcon: [
      7,
      function (inst, w, h, planes, bpp, andBits, xorBits) {
        const mask = new MonoSurface(w, h);
        const color = new RgbSurface(w, h);
        const stride1 = ((w + 15) >> 4) * 2;
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            mask.bits[y * w + x] =
              (m.r8(andBits + y * stride1 + (x >> 3)) >> (7 - (x & 7))) & 1;
            if (bpp === 1)
              color.put(
                x,
                y,
                (m.r8(xorBits + y * stride1 + (x >> 3)) >> (7 - (x & 7))) & 1
                  ? 0xffffff
                  : 0
              );
            else if (bpp === 32) {
              const a = xorBits + (y * w + x) * 4;
              color.put(
                x,
                y,
                m.r8(a + 2) | (m.r8(a + 1) << 8) | (m.r8(a) << 16)
              );
            }
          }
        return icons.make(w, h, color, mask);
      },
    ],
    DestroyIcon: [
      1,
      function (h) {
        const o = this.obj(h, 'icon');
        // icons loaded from resources are shared and stay
        if (
          o &&
          ![...icons.system.values()].includes(h) &&
          ![...loaded.values()].includes(h)
        )
          this.closeHandle(h);
        return 1;
      },
    ],
    DestroyCursor: [1, () => 1],
    DrawIcon: [
      4,
      function (hdc, x, y, h) {
        const dc = this.obj(hdc, 'dc');
        return dc ? icons.draw(dc, h, x | 0, y | 0, 0, 0, 3) : 0;
      },
    ],
    DrawIconEx: [
      9,
      function (hdc, x, y, h, cw, ch, step, brush, flags) {
        const dc = this.obj(hdc, 'dc');
        if (!dc) return 0;
        const ic = this.obj(h, 'icon');
        if (!ic) return 0;
        if (brush)
          this.user.draw.fillRect(
            dc,
            {
              l: x | 0,
              t: y | 0,
              r: (x | 0) + (cw || ic.w),
              b: (y | 0) + (ch || ic.h),
            },
            brush
          );
        return icons.draw(
          dc,
          h,
          x | 0,
          y | 0,
          flags & 8 ? ic.w : cw,
          flags & 8 ? ic.h : ch,
          flags & 3 || 3
        );
      },
    ],
    GetIconInfo: [
      2,
      function (h, p) {
        const ic = this.obj(h, 'icon');
        if (!ic) return 0;
        const mask = this.gdi.newBitmap(ic.w, ic.h, true);
        const ms = this.obj(mask).surface;
        for (let y = 0; y < ic.h; y++)
          for (let x = 0; x < ic.w; x++) ms.put(x, y, ic.mask.get(x, y));
        let color = 0;
        if (ic.color) {
          color = this.gdi.newBitmap(ic.w, ic.h, false);
          this.obj(color).surface.px.set(ic.color.px);
        }
        m.w32(p, ic.cursor ? 0 : 1);
        m.w32(p + 4, ic.hot.x);
        m.w32(p + 8, ic.hot.y);
        m.w32(p + 12, mask);
        m.w32(p + 16, color);
        return 1;
      },
    ],
    LoadBitmapA: [
      2,
      function (inst, name, dib = false) {
        if (!inst) return this.gdi.newBitmap(13, 13, false);
        const e = this.res.find(2, key(name));
        if (!e) return 0;
        const { at } = this.res.data(e);
        const info = this.gdi.readBmi(at, 0);
        // a DIB section keeps the resource's own format and pixels
        if (dib) return this.gdi.dibFromPacked(info, at);
        const handle = this.gdi.newBitmap(info.w, Math.abs(info.h), false);
        this.gdi.dibToSurface(
          info,
          info.colorsAt + 4 * info.palette.length,
          this.obj(handle).surface
        );
        return handle;
      },
    ],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32Icons, Win32Cursors, win32IconApis };
