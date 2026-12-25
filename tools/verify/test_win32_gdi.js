// The Windows drawing stand-ins place text, scale coordinates and keep brushes, bitmaps and icons as Windows documents, and keys reach the program as the keyboard gives them.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RENDERER = path.join(__dirname, '../../app/renderer');
const load = (f) =>
  vm.runInThisContext(fs.readFileSync(path.join(RENDERER, f), 'utf8'), {
    filename: f,
  });
for (const f of ['memory', 'cpu', 'decode', 'jit', 'f80', 'fpu'])
  load(`core/x86/${f}.js`);
for (const f of [
  ...['engine', 'host', 'raster', 'font', 'files', 'resources', 'kernel32'],
  ...['gdi32', 'wm', 'draw', 'modern', 'user', 'user32', 'icons', 'menu'],
  ...['edit', 'listbox', 'combo', 'listview', 'controls', 'advapi32'],
  ...['oleaut32', 'shell', 'comctl32', 'dialogs', 'pe', 'threads', 'ediabas'],
  ...['ftd2xx', 'kernel32-ext', 'user32-ext', 'system-ext', 'runtime'],
  ...['ole32', 'user-more', 'mdi', 'process', 'display'],
])
  load(`screens/scanner/win32/${f}.js`);

const G = vm.runInThisContext(
  '({ Win32Host, Win32Engine, Win32Fonts, win32Install, win32Boot, Win32Display, winVkOf })'
);

/** A host with every library installed; `call` runs a drawing or window stand-in. */
const hostFor = (runtime, opts = {}) => {
  const host = new G.Win32Host(new G.Win32Engine());
  host.fonts = new G.Win32Fonts();
  G.win32Install(host, { runtime, base: 0x400000, resourceRva: 0, ...opts });
  G.win32Boot(host);
  host.call = (name, ...a) => {
    for (const dll of ['gdi32.dll', 'user32.dll']) {
      const api = host.apis.get(`${dll}!${name}`);
      if (!api) continue;
      let r = api.fn.apply(
        host,
        a.map((v) => v >>> 0)
      );
      if (r && typeof r.next === 'function') {
        let s = r.next();
        while (!s.done) s = r.next();
        r = s.value;
      }
      return r;
    }
    throw new Error(`no ${name}`);
  };
  return host;
};

const ok = (what) => console.log(`  ok    ${what}`);
let count = 0;
const failed = [];
/** Run one check; a failure is listed and the rest still run. */
const test = (what, fn) => {
  try {
    fn();
    ok(what);
    count++;
  } catch (e) {
    console.log(`  FAIL  ${what}: ${String(e.message).split('\n')[0]}`);
    failed.push(what);
  }
};

for (const runtime of [false, true]) {
  const which = runtime ? 'runtime' : 'default';
  const h = hostFor(runtime);
  const c = h.call;
  const m = h.mem;
  const p = h.heap.alloc(256);
  const scr = c('CreateDCA', h.dataStr('DISPLAY'), 0, 0, 0);
  /** A memory DC on a white bitmap. */
  const memDC = (w, hh) => {
    const dc = c('CreateCompatibleDC', scr);
    c('SelectObject', dc, c('CreateCompatibleBitmap', scr, w, hh));
    c('PatBlt', dc, 0, 0, w, hh, 0xff0062);
    return dc;
  };
  /** Bounds [l, t, r, b] (inclusive) of the pixels of one colour, or null. */
  const box = (dc, color) => {
    const s = h.gdi.surface(h.obj(dc));
    let l = 1e9;
    let t = 1e9;
    let r = -1;
    let b = -1;
    for (let y = 0; y < s.h; y++)
      for (let x = 0; x < s.w; x++)
        if (s.get(x, y) === color) {
          l = Math.min(l, x);
          t = Math.min(t, y);
          r = Math.max(r, x);
          b = Math.max(b, y);
        }
    return r < 0 ? null : [l, t, r, b];
  };
  const RED = 0xff;
  const text = (dc, x, y, s) => c('TextOutA', dc, x, y, h.dataStr(s), s.length);
  /** Width, height and ascent of a string in a DC's font. */
  const size = (dc, s) => {
    c('GetTextExtentPoint32A', dc, h.dataStr(s), s.length, p);
    const cx = m.r32(p);
    c('GetTextMetricsA', dc, p);
    return { cx, cy: m.r32(p), ascent: m.r32(p + 4) };
  };

  test(`${which}: text is placed by its alignment`, () => {
    const plain = memDC(200, 100);
    c('SetBkColor', plain, RED);
    const { cx, cy, ascent } = size(plain, 'abc');
    text(plain, 100, 50, 'abc');
    assert.deepStrictEqual(box(plain, RED), [100, 50, 99 + cx, 49 + cy]);
    const at = (align) => {
      const dc = memDC(200, 100);
      c('SetBkColor', dc, RED);
      assert.strictEqual(c('SetTextAlign', dc, align), 0);
      assert.strictEqual(c('GetTextAlign', dc), align);
      text(dc, 100, 50, 'abc');
      return box(dc, RED).slice(0, 2);
    };
    assert.deepStrictEqual(at(2 | 8), [100 - cx, 50 - cy], 'right, bottom');
    assert.deepStrictEqual(at(6), [100 - (cx >> 1), 50], 'centre');
    assert.deepStrictEqual(at(24), [100, 50 - ascent], 'base line');
  });

  test(`${which}: TA_UPDATECP draws at the current position and moves it`, () => {
    const dc = memDC(200, 100);
    c('SetBkColor', dc, RED);
    const { cx } = size(dc, 'abc');
    c('MoveToEx', dc, 60, 20, 0);
    c('SetTextAlign', dc, 1);
    text(dc, 0, 0, 'abc');
    assert.deepStrictEqual(box(dc, RED).slice(0, 2), [60, 20]);
    c('GetCurrentPositionEx', dc, p);
    assert.deepStrictEqual([m.r32(p), m.r32(p + 4)], [60 + cx, 20]);
  });

  test(`${which}: the text alignment is saved and restored with the DC`, () => {
    const dc = memDC(10, 10);
    c('SaveDC', dc);
    c('SetTextAlign', dc, 6);
    c('RestoreDC', dc, -1);
    assert.strictEqual(c('GetTextAlign', dc), 0);
  });

  test(`${which}: the fixed mapping modes have real sizes and y upwards`, () => {
    const dev = (mode, x, y) => {
      const dc = memDC(10, 10);
      c('SetMapMode', dc, mode);
      const d = h.gdi.toDev(h.obj(dc), x, y);
      return [d.x, d.y];
    };
    // an inch is 96 pixels on the screen
    assert.deepStrictEqual(dev(2, 254, -254), [96, 96], 'MM_LOMETRIC');
    assert.deepStrictEqual(dev(3, 2540, -2540), [96, 96], 'MM_HIMETRIC');
    assert.deepStrictEqual(dev(4, 100, -100), [96, 96], 'MM_LOENGLISH');
    assert.deepStrictEqual(dev(5, 1000, -1000), [96, 96], 'MM_HIENGLISH');
    assert.deepStrictEqual(dev(6, 1440, -1440), [96, 96], 'MM_TWIPS');
    assert.deepStrictEqual(dev(1, 7, 9), [7, 9], 'MM_TEXT');
    // a line 10 mm down from the top is drawn there
    const dc = memDC(200, 100);
    c('SetMapMode', dc, 2);
    c('MoveToEx', dc, 0, -100, 0);
    c('LineTo', dc, 100, -100);
    const b = box(dc, 0);
    assert.deepStrictEqual([b[1], b[3]], [38, 38]);
    // the extents of a fixed mode cannot be set
    c('SetWindowExtEx', dc, 1, 1, 0);
    c('SetViewportExtEx', dc, 1, 1, 0);
    assert.deepStrictEqual(
      Object.values(h.gdi.toDev(h.obj(dc), 254, -254)),
      [96, 96]
    );
    // back to pixels
    c('SetMapMode', dc, 1);
    assert.deepStrictEqual(Object.values(h.gdi.toDev(h.obj(dc), 5, 5)), [5, 5]);
  });

  test(`${which}: MM_ISOTROPIC keeps both axes to one scale`, () => {
    const dc = memDC(10, 10);
    c('SetMapMode', dc, 7);
    c('SetWindowExtEx', dc, 1000, 1000, 0);
    c('SetViewportExtEx', dc, 200, 100, 0);
    const d = h.gdi.toDev(h.obj(dc), 1000, 1000);
    assert.deepStrictEqual([d.x, d.y], [100, 100]);
    // MM_ANISOTROPIC takes the extents as given
    c('SetMapMode', dc, 8);
    c('SetWindowExtEx', dc, 1000, 1000, 0);
    c('SetViewportExtEx', dc, 200, 100, 0);
    const e = h.gdi.toDev(h.obj(dc), 1000, 1000);
    assert.deepStrictEqual([e.x, e.y], [200, 100]);
  });

  test(`${which}: a pattern brush outlives its bitmap`, () => {
    const dc = memDC(4, 4);
    const pat = c('CreateCompatibleBitmap', scr, 8, 8);
    const pdc = c('CreateCompatibleDC', scr);
    const old = c('SelectObject', pdc, pat);
    c('PatBlt', pdc, 0, 0, 8, 8, 0xff0062);
    c('SetPixel', pdc, 1, 1, RED);
    c('SelectObject', pdc, old);
    m.w32(p, 3);
    m.w32(p + 4, 0);
    m.w32(p + 8, pat);
    const brushes = [c('CreateBrushIndirect', p), c('CreatePatternBrush', pat)];
    assert.strictEqual(c('DeleteObject', pat), 1);
    for (const br of brushes) {
      assert(br, 'a brush');
      c('PatBlt', dc, 0, 0, 4, 4, 0x42);
      m.w32(p, 0);
      m.w32(p + 4, 0);
      m.w32(p + 8, 4);
      m.w32(p + 12, 4);
      c('FillRect', dc, p, br);
      assert.strictEqual(c('GetPixel', dc, 0, 0), 0xffffff);
      assert.strictEqual(c('GetPixel', dc, 1, 1), RED);
    }
    assert.strictEqual(c('CreatePatternBrush', 0x12345), 0, 'no such bitmap');
  });

  test(`${which}: a bitmap RestoreDC lets go can be selected elsewhere`, () => {
    const a = c('CreateCompatibleDC', scr);
    const b = c('CreateCompatibleDC', scr);
    const bm = c('CreateCompatibleBitmap', scr, 4, 4);
    const other = c('CreateCompatibleBitmap', scr, 4, 4);
    c('SaveDC', a);
    c('SelectObject', a, bm);
    c('RestoreDC', a, -1);
    assert.notStrictEqual(c('SelectObject', b, bm), 0);
    // and one it puts back is taken again
    c('SelectObject', a, other);
    c('SaveDC', a);
    c('SelectObject', a, c('CreateCompatibleBitmap', scr, 4, 4));
    c('RestoreDC', a, -1);
    assert.strictEqual(c('SelectObject', b, other), 0, 'still in the first DC');
  });

  for (const [name, bpp] of [
    ['a one-bit bitmap', 1],
    ['a 24-bit section', 24],
  ])
    test(`${which}: the modern look draws a button on ${name}`, () => {
      const k = hostFor(runtime, { look: 'modern' });
      const s = k.call('CreateDCA', k.dataStr('DISPLAY'), 0, 0, 0);
      const dc = k.call('CreateCompatibleDC', s);
      const q = k.heap.alloc(64);
      let bm;
      if (bpp === 1) bm = k.call('CreateBitmap', 30, 30, 1, 1, 0);
      else {
        k.mem.fill(q, 40, 0);
        k.mem.w32(q, 40);
        k.mem.w32(q + 4, 30);
        k.mem.w32(q + 8, 30);
        k.mem.w16(q + 12, 1);
        k.mem.w16(q + 14, 24);
        bm = k.call('CreateDIBSection', s, q, 0, 0, 0, 0);
      }
      k.call('SelectObject', dc, bm);
      k.call('PatBlt', dc, 0, 0, 30, 30, 0xff0062);
      k.mem.w32(q, 0);
      k.mem.w32(q + 4, 0);
      k.mem.w32(q + 8, 13);
      k.mem.w32(q + 12, 13);
      assert.strictEqual(k.call('DrawFrameControl', dc, q, 4, 0x400), 1);
      const surf = k.gdi.surface(k.obj(dc));
      let drawn = 0;
      for (let y = 0; y < 13; y++)
        for (let x = 0; x < 13; x++) if (surf.get(x, y) !== 0xffffff) drawn++;
      assert(drawn > 0, 'something was drawn');
    });

  test(`${which}: a region selected into a DC becomes its clip`, () => {
    const k = hostFor(runtime);
    const dc = k.call('CreateCompatibleDC', 0);
    const one = k.call('CreateRectRgn', 2, 2, 6, 6);
    assert.strictEqual(k.call('SelectObject', dc, one), 2);
    assert.deepStrictEqual(k.obj(dc).appClip, [{ l: 2, t: 2, r: 6, b: 6 }]);
    const none = k.call('CreateRectRgn', 0, 0, 0, 0);
    assert.strictEqual(k.call('SelectObject', dc, none), 1);
  });

  test(`${which}: wsprintfA stores 1,024 bytes at most and counts them`, () => {
    const k = hostFor(runtime);
    const km = k.mem;
    const buf = k.heap.alloc(2048);
    const frame = k.heap.alloc(16);
    const print = (fmt, arg) => {
      km.fill(buf, 2048, 0x55);
      km.w32(frame, buf);
      km.w32(frame + 4, k.dataStr(fmt));
      km.w32(frame + 8, arg);
      k.cpu.r[4] = frame;
      return k.call('wsprintfA', buf, km.r32(frame + 4));
    };
    assert.strictEqual(print('n=%d', 42), 4);
    assert.strictEqual(k.str(buf), 'n=42');
    assert.strictEqual(print('%s', k.dataStr('x'.repeat(1500))), 1023);
    assert.strictEqual(km.r8(buf + 1023), 0);
    assert.strictEqual(km.r8(buf + 1024), 0x55);
  });

  test(`${which}: an icon or cursor resource is loaded once`, () => {
    const k = hostFor(runtime);
    const km = k.mem;
    const header = (at, w, hh, bpp) => {
      km.fill(at, 40, 0);
      km.w32(at, 40);
      km.w32(at + 4, w);
      km.w32(at + 8, hh);
      km.w16(at + 12, 1);
      km.w16(at + 14, bpp);
    };
    // one 16x16 one-bit picture, as a cursor (with its hot spot) and as an icon
    const img = (cursor) => {
      const at = k.heap.alloc(400);
      let q = at;
      if (cursor) {
        km.w16(q, 1);
        km.w16(q + 2, 1);
        q += 4;
      }
      header(q, 16, 32, 1);
      km.w32(q + 40, 0);
      km.w32(q + 44, 0xffffff);
      km.fill(q + 48, 128, 0);
      return at;
    };
    const group = (cursor) => {
      const at = k.heap.alloc(64);
      km.fill(at, 64, 0);
      km.w16(at + 2, cursor ? 2 : 1);
      km.w16(at + 4, 1);
      const e = at + 6;
      if (cursor) {
        km.w16(e, 16);
        km.w16(e + 2, 32);
      } else {
        km.w8(e, 16);
        km.w8(e + 1, 16);
      }
      km.w16(e + 4, 1);
      km.w16(e + 6, 1);
      km.w16(e + 12, 7);
      return at;
    };
    const parts = {
      12: group(true),
      14: group(false),
      1: img(true),
      3: img(false),
    };
    const res = {
      find: (type) => type,
      data: (type) => ({ at: parts[type], size: 400 }),
    };
    k.resFor = () => res;
    k.res = res;
    const before = k.handles.size;
    const cur = k.call('LoadCursorA', 0x400000, 1);
    const icon = k.call('LoadIconA', 0x400000, 1);
    assert(cur && icon && cur !== icon);
    for (let i = 0; i < 50; i++) {
      assert.strictEqual(k.call('LoadCursorA', 0x400000, 1), cur);
      assert.strictEqual(k.call('LoadIconA', 0x400000, 1), icon);
    }
    assert.strictEqual(k.handles.size - before, 2);
    // a shared icon is not destroyed
    k.call('DestroyIcon', icon);
    assert(k.obj(icon, 'icon'));
    assert.strictEqual(k.call('LoadIconA', 0x400000, 1), icon);
  });
}

// ---- keys
test('a letter key is the letter its layout gives it', () => {
  const vk = G.winVkOf;
  assert.strictEqual(vk({ code: 'KeyY', key: 'z' }), 0x5a, 'German Z');
  assert.strictEqual(vk({ code: 'KeyZ', key: 'Y' }), 0x59, 'German Y');
  assert.strictEqual(vk({ code: 'KeyA', key: 'a' }), 0x41);
  // no letter typed: the key's place decides
  assert.strictEqual(vk({ code: 'KeyL', key: '@' }), 0x4c);
  assert.strictEqual(vk({ code: 'Digit1', key: '!' }), 0x31);
});

test('number pad keys follow Num Lock', () => {
  const vk = G.winVkOf;
  assert.strictEqual(vk({ code: 'Numpad4', key: '4' }), 0x64);
  assert.strictEqual(vk({ code: 'Numpad4', key: 'ArrowLeft' }), 0x25);
  assert.strictEqual(vk({ code: 'Numpad7', key: 'Home' }), 0x24);
  assert.strictEqual(vk({ code: 'NumpadDecimal', key: 'Delete' }), 0x2e);
});

/** A display on a stub canvas; returns the host, the canvas's listeners and a way to take the messages. */
const keyboard = () => {
  const h = hostFor(true);
  const on = {};
  const canvas = {
    style: {},
    addEventListener: (type, fn) => (on[type] = fn),
    getContext: () => ({
      createImageData: (w, q) => ({ data: new Uint8ClampedArray(w * q * 4) }),
      putImageData() {},
    }),
    focus() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  };
  globalThis.requestAnimationFrame = () => {};
  new G.Win32Display(h, canvas, {});
  const wm = h.wm;
  wm.focus = wm.desktop;
  wm.active = wm.desktop;
  const ev = (o) => ({
    preventDefault() {},
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    ...o,
  });
  /** Messages for the events so far: [message, wParam, character]. */
  const take = () => {
    const out = [];
    while (wm.raw.length) {
      const e = wm.raw.shift();
      const g = wm.cook(e);
      let s = g.next();
      while (!s.done) s = g.next();
      if (!s.value) continue;
      out.push([s.value.msg, s.value.wp, s.value.char || null]);
      wm.commitInput(e, s.value);
    }
    return out;
  };
  return { h, wm, on, ev, take };
};
const WM_KEYDOWN = 0x100;
const WM_KEYUP = 0x101;
const WM_SYSKEYDOWN = 0x104;

test('a character typed with Option on a Mac is a typed character', () => {
  const { on, ev, take } = keyboard();
  for (const [code, key] of [
    ['KeyL', '@'],
    ['Digit7', '|'],
    ['Digit7', '\\'],
    ['Digit5', '['],
    ['Digit6', ']'],
    ['Digit8', '{'],
    ['Digit9', '}'],
  ]) {
    on.keydown(ev({ code: 'AltLeft', key: 'Alt', altKey: true }));
    on.keydown(ev({ code, key, altKey: true }));
    on.keyup(ev({ code, key, altKey: true }));
    on.keyup(ev({ code: 'AltLeft', key: 'Alt' }));
    const got = take();
    assert.deepStrictEqual(got[1].slice(0, 1).concat(got[1][2]), [
      WM_KEYDOWN,
      key,
    ]);
    assert.strictEqual(got[2][0], WM_KEYUP);
  }
  // Alt with a letter is still an Alt keystroke
  on.keydown(ev({ code: 'AltLeft', key: 'Alt', altKey: true }));
  on.keydown(ev({ code: 'KeyF', key: 'f', altKey: true }));
  const got = take();
  assert.deepStrictEqual(got[1], [WM_SYSKEYDOWN, 0x46, 'f']);
});

test('keys held when the page loses the keyboard are let go', () => {
  const { wm, on, ev, take } = keyboard();
  assert.strictEqual(typeof on.blur, 'function', 'a blur listener');
  on.keydown(ev({ code: 'ControlLeft', key: 'Control', ctrlKey: true }));
  on.keydown(
    ev({ code: 'ShiftLeft', key: 'Shift', ctrlKey: true, shiftKey: true })
  );
  take();
  assert(wm.keys[0x11] & 0x80 && wm.keys[0x10] & 0x80);
  on.blur(ev({}));
  assert.strictEqual(wm.keys[0x11] & 0x80, 0);
  assert.strictEqual(wm.keys[0x10] & 0x80, 0);
  // the next key is a plain one
  on.keydown(ev({ code: 'KeyA', key: 'a' }));
  assert.deepStrictEqual(take(), [[WM_KEYDOWN, 0x41, 'a']]);
});

console.log(`${count} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
