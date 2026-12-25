// Windows, messages, menus and document windows in the stand-ins behave as Windows documents them.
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

const { hostFor, WS, WM, HT } = vm.runInThisContext(`({ WS, WM, HT,
  hostFor: (runtime) => {
    const host = new Win32Host(new Win32Engine());
    win32Install(host, { runtime, base: 0x400000, exePath: 'C:\\\\APP\\\\APP.EXE', imageSize: 0x1000, resourceRva: 0 });
    win32Boot(host);
    return host;
  } })`);

const OVERLAPPED = 0xcf0000;
const SHOWN = WS.visible;
const WAITS = 'waits for the page';

/** A host driven from here: window procedures are JS generators, time is `t.now`. */
function rig(runtime) {
  const host = hostFor(runtime);
  const { wm, mem } = host;
  /** Run a stand-in to its end, calling the procedures it calls. */
  const run = (g) => {
    if (!g || typeof g.next !== 'function') return g;
    let v;
    for (;;) {
      const step = g.next(v);
      if (step.done) return step.value;
      const y = step.value;
      if (y && typeof y.then === 'function') throw new Error(WAITS);
      const to = host.byAddr.get(y.fn);
      v =
        (Number(
          run(
            to.fn.apply(
              host,
              y.args.map((x) => x >>> 0)
            )
          )
        ) || 0) >>> 0;
    }
  };
  const t = { host, wm, mem, run, runtime, now: 1000 };
  host.ticks = () => t.now;
  t.call = (name, ...a) => {
    const f = host.apis.get(`user32.dll!${name}`);
    assert.ok(f && f.fn, `${name} is there`);
    assert.strictEqual(f.n, a.length, `${name} argument count`);
    return run(
      f.fn.apply(
        host,
        a.map((x) => x >>> 0)
      )
    );
  };
  t.text = (s) => {
    const p = host.heap.alloc(s.length + 1);
    host.putStr(p, s, s.length + 1);
    return p;
  };
  let n = 0;
  /** Register a class; `proc(h, msg, wp, lp, def)` is its procedure. */
  t.cls = (name, proc, more = {}) => {
    const key = `#Test${n++}`;
    host.define('user32.dll', {
      [key]: [
        4,
        function* (h, m, w, l) {
          const def = () => host.user.defProc(wm.win(h), m, w, l);
          return proc ? yield* proc(h, m, w, l, def) : yield* def();
        },
      ],
    });
    const wndProc = host.procAddress('user32.dll', key);
    const base = { style: 0, clsExtra: 0, wndExtra: 0, background: 16 };
    wm.registerClass({
      ...{ name, wndProc, ...base, cursor: 0, inst: 0x400000 },
      ...more,
    });
    return wndProc;
  };
  t.win = (cls, style, x, y, w, h, parent = 0, id = 0, ex = 0, title = '') =>
    t.call(
      'CreateWindowExA',
      ...[ex, t.text(cls), t.text(title), style, x, y, w, h],
      ...[parent, id, 0x400000, 0]
    );
  const msg = host.heap.alloc(28);
  /** PeekMessage: the message taken, or null. */
  t.peek = (hwnd = 0, lo = 0, hi = 0, remove = 1) =>
    t.call('PeekMessageA', msg, hwnd, lo, hi, remove)
      ? {
          hwnd: mem.r32(msg) >>> 0,
          msg: mem.r32(msg + 4),
          wp: mem.r32(msg + 8) >>> 0,
          lp: mem.r32(msg + 12) >>> 0,
        }
      : null;
  /** Take and dispatch messages until there are none. */
  t.pump = (max = 200) => {
    let k = 0;
    while (k < max && t.peek()) {
      t.call('DispatchMessageA', msg);
      k++;
    }
    return k;
  };
  /** Run something that ends up waiting for input, with input queued. */
  t.until = (g) => {
    try {
      run(g);
    } catch (e) {
      if (e.message !== WAITS) throw e;
    }
  };
  t.mouse = (type, x, y) =>
    wm.input({
      type,
      x,
      y,
      ...(type === 'mousemove' ? {} : { button: 0, vkButton: 1 }),
    });
  t.key = (type, vk, alt) => wm.input({ type, vk, alt });
  t.w = (h) => wm.win(h);
  t.size = (h) => [wm.win(h).x, wm.win(h).y, wm.win(h).w, wm.win(h).h];
  return t;
}

const failed = [];
let passed = 0;
const both = [false, true];
/** Run a check in each install profile. */
const check = (what, fn, profiles = both) => {
  for (const runtime of profiles) {
    const name = `${runtime ? 'runtime' : 'default'}: ${what}`;
    try {
      fn(rig(runtime));
      passed++;
      console.log(`  ok    ${name}`);
    } catch (e) {
      failed.push(name);
      console.log(
        `  FAIL  ${name}\n        ${e.message.split('\n').join(' ')}`
      );
    }
  }
};
const eq = assert.strictEqual;
const same = assert.deepStrictEqual;

// ---- owners, queues and timers

check('the desktop window as owner or parent', (t) => {
  t.cls('X');
  const desk = t.call('GetDesktopWindow');
  const h = t.win('X', (WS.popup | SHOWN) >>> 0, 0, 0, 90, 90, desk);
  eq(t.call('GetWindow', h, 4), 0, 'no owner');
  eq(t.wm.active.hwnd, h);
  eq(t.call('DestroyWindow', h), 1);
  eq(t.wm.active, null);
  const c = t.win('X', WS.child | SHOWN, 5, 6, 90, 90, desk, 7);
  same(t.size(c), [5, 6, 90, 90]);
  eq(t.call('DestroyWindow', c), 1);
});

check('a filter window of -1 takes thread messages only', (t) => {
  t.cls('X');
  const h = t.win('X', OVERLAPPED | SHOWN, 0, 0, 90, 90);
  t.call('PostMessageA', h, 0x401, 1, 0);
  eq(t.peek(-1), null, 'nothing for the thread');
  t.call('PostMessageA', 0, 0x402, 2, 0);
  eq(t.peek(-1).msg, 0x402);
  eq(t.peek(-1), null);
  eq(t.peek(h, 0x401, 0x401).msg, 0x401);
});

check('GetMessage reports an invalid window with -1', (t) => {
  const p = t.host.heap.alloc(28);
  eq(t.call('GetMessageA', p, 0x7777, 0, 0) | 0, -1);
  eq(t.host.lastError, 1400);
});

check('a window destroyed while it is being activated', (t) => {
  for (const at of ['deactivate', 'app', 'nc']) {
    const s = rig(t.runtime);
    let a = 0;
    let b = 0;
    let armed = false;
    s.cls('X', function* (h, m, w, l, def) {
      const hit =
        (at === 'deactivate' &&
          h === a &&
          m === WM.ACTIVATE &&
          !(w & 0xffff)) ||
        (at === 'app' && h === b && m === WM.ACTIVATEAPP) ||
        (at === 'nc' && h === b && m === WM.NCACTIVATE && w);
      if (armed && hit) {
        armed = false;
        yield* s.wm.destroy(s.w(b));
      }
      return yield* def();
    });
    if (at !== 'app') a = s.win('X', OVERLAPPED | SHOWN, 0, 0, 90, 90);
    b = s.win('X', OVERLAPPED, 0, 0, 90, 90);
    armed = true;
    s.call('ShowWindow', b, 5);
    eq(armed, false, at);
    eq(s.wm.desktop.children.filter((w) => w.destroyed).length, 0, at);
    eq(s.wm.active ? s.wm.active.hwnd : 0, a, at);
  }
  // the one that stays is told it is active again
  const log = [];
  let a = 0;
  let b = 0;
  t.cls('X', function* (h, m, w, l, def) {
    if (h === a && m === WM.ACTIVATE) {
      log.push(w & 0xffff);
      if (b && !(w & 0xffff)) yield* t.wm.destroy(t.w(b));
    }
    return yield* def();
  });
  a = t.win('X', OVERLAPPED | SHOWN, 0, 0, 90, 90);
  b = t.win('X', OVERLAPPED, 0, 0, 90, 90);
  log.length = 0;
  t.call('ShowWindow', b, 5);
  same(log, [0, 1]);
});

check('a fast timer leaves room for the others', (t) => {
  t.cls('X');
  const h = t.win('X', OVERLAPPED, 0, 0, 90, 90);
  t.pump();
  t.call('SetTimer', h, 1, 10, 0);
  t.call('SetTimer', h, 2, 20, 0);
  const seen = { 1: 0, 2: 0 };
  for (let i = 0; i < 40; i++) {
    t.now += 25;
    const q = t.peek();
    if (q && q.msg === WM.TIMER) seen[q.wp]++;
  }
  same(seen, { 1: 20, 2: 20 });
});

check('a filter window takes the timers of its children', (t) => {
  t.cls('X');
  const h = t.win('X', OVERLAPPED, 0, 0, 90, 90);
  const c = t.win('X', WS.child, 0, 0, 9, 9, h, 1);
  const o = t.win('X', OVERLAPPED, 0, 0, 90, 90);
  t.call('SetTimer', c, 5, 10, 0);
  t.now += 50;
  eq(t.peek(o), null);
  eq(t.peek(h).hwnd, c);
});

check('WM_QUIT passes every range', (t) => {
  t.cls('X');
  const h = t.win('X', OVERLAPPED, 0, 0, 90, 90);
  t.call('PostMessageA', h, 0x401, 0, 0);
  t.call('PostQuitMessage', 3);
  const q = t.peek(0, 0x200, 0x209);
  same([q.msg, q.wp], [WM.QUIT, 3]);
  eq(t.peek(0, 0x200, 0x209), null);
  eq(t.peek().msg, 0x401);
});

check('a range without WM_PAINT or WM_TIMER leaves them', (t) => {
  t.cls('X');
  const h = t.win('X', OVERLAPPED | SHOWN, 0, 0, 90, 90);
  t.call('SetTimer', h, 1, 10, 0);
  t.now += 50;
  eq(t.peek(0, 0, 5), null);
  eq(t.peek(0, 0x200, 0x209), null);
  eq(t.peek(0, 0, WM.PAINT, 0).msg, WM.PAINT);
  eq(t.peek(0, WM.TIMER, WM.TIMER).msg, WM.TIMER);
});

check('a window that invalidates itself while painting paints again', (t) => {
  for (const how of ['begin', 'validate']) {
    let paints = 0;
    t.cls(how, function* (h, m, w, l, def) {
      if (m !== WM.PAINT) return yield* def();
      paints++;
      const ps = t.host.heap.alloc(64);
      if (how === 'begin') {
        yield* t.host.user.beginPaint(t.w(h), ps);
        t.call('EndPaint', h, ps);
      } else t.call('ValidateRect', h, 0);
      if (paints < 5) t.call('InvalidateRect', h, 0, 0);
      return 0;
    });
    const h = t.win(how, OVERLAPPED | SHOWN, 0, 0, 90, 90);
    t.pump(50);
    eq(paints, 5, how);
    t.call('DestroyWindow', h);
  }
});

// ---- sizing and scroll bars

check('dragging an edge stops at the smallest size', (t) => {
  t.cls('X');
  const h = t.win('X', OVERLAPPED | SHOWN, 100, 100, 300, 200);
  const drag = (ht, dx, dy) => {
    t.mouse('mousemove', 100 + dx, 100 + dy);
    t.mouse('mouseup', 100 + dx, 100 + dy);
    t.run(t.host.user.moveSize(t.w(h), ht, (100 << 16) | 100));
    return t.size(h);
  };
  same(drag(HT.left, 280, 0), [288, 100, 112, 200]);
  t.call('MoveWindow', h, 100, 100, 300, 200, 0);
  same(drag(HT.top, 0, 190), [100, 273, 300, 27]);
  t.call('MoveWindow', h, 100, 100, 300, 200, 0);
  same(drag(HT.bottomRight, -290, -190), [100, 100, 112, 27]);
  t.call('MoveWindow', h, 100, 100, 300, 200, 0);
  same(drag(HT.left, -20, 0), [80, 100, 320, 200]);
});

check('a window gives its own smallest and largest size', (t) => {
  t.cls('X', function* (h, m, w, l, def) {
    if (m === WM.GETMINMAXINFO) {
      [250, 150, 400, 260].forEach((v, i) => t.mem.w32(l + 24 + 4 * i, v));
      return 0;
    }
    return yield* def();
  });
  const h = t.win('X', OVERLAPPED | SHOWN, 100, 100, 300, 200);
  const drag = (ht, dx, dy) => {
    t.mouse('mouseup', 100 + dx, 100 + dy);
    t.run(t.host.user.moveSize(t.w(h), ht, (100 << 16) | 100));
    return t.size(h);
  };
  same(drag(HT.topLeft, 280, 190), [150, 150, 250, 150]);
  same(drag(HT.bottomRight, 500, 500), [150, 150, 400, 260]);
});

check('the tracking position while and after a thumb is dragged', (t) => {
  const seen = [];
  const si = t.host.heap.alloc(28);
  const info = (h) => {
    t.mem.w32(si, 28);
    t.mem.w32(si + 4, 0x14);
    t.call('GetScrollInfo', h, 1, si);
    return [t.mem.r32(si + 20), t.mem.r32(si + 24)];
  };
  t.cls('X', function* (h, m, w, l, def) {
    if (m === WM.VSCROLL && [4, 5].includes(w & 0xffff))
      seen.push([w & 0xffff, w >>> 16, ...info(h)]);
    return yield* def();
  });
  const h = t.win('X', OVERLAPPED | SHOWN | WS.vscroll, 100, 100, 300, 232);
  const bar = t.host.user.layout(t.w(h)).vscroll;
  const x = 100 + bar.l + 8;
  const y = 100 + bar.t + 20;
  t.mouse('mousemove', x, y + 40);
  t.mouse('mouseup', x, y + 60);
  t.run(t.host.user.trackScroll(t.w(h), 1, x, y, null));
  eq(seen.length, 2);
  for (const [, pos, nPos, nTrack] of seen) same([nPos, nTrack], [0, pos]);
  assert.ok(seen[1][1] > seen[0][1], 'the end differs from the last track');
  same([seen[0][0], seen[1][0]], [5, 4]);
  same(info(h), [0, 0], 'nothing is dragged any more');
});

// ---- focus and cursors

check('focus into an inactive window', (t) => {
  let log = [];
  const name = {};
  t.cls('X', function* (h, m, w, l, def) {
    const what = {
      [WM.SETFOCUS]: 'set',
      [WM.KILLFOCUS]: 'kill',
      [WM.ACTIVATE]: w & 0xffff ? 'on' : 'off',
    }[m];
    if (what) log.push(`${name[h]} ${what}`);
    return yield* def();
  });
  const top = (n) => {
    const h = t.win('X', OVERLAPPED | SHOWN, 0, 0, 90, 90);
    const c = t.win('X', WS.child | SHOWN, 0, 0, 9, 9, h, 1);
    name[h] = n;
    name[c] = n.toLowerCase();
    return [h, c];
  };
  const [, a] = top('A');
  const [B, b] = top('B');
  t.call('SetFocus', a);
  log = [];
  eq(t.call('SetFocus', b), a, 'returns the one that had it');
  same(log, ['a kill', 'A off', 'B on', 'B set', 'B kill', 'b set']);
  eq(t.wm.active.hwnd, B);
  eq(t.call('GetFocus'), b);
  log = [];
  t.call('SetFocus', B);
  same(log, ['b kill', 'B set']);
});

check('the focus is still known while its window is deactivated', (t) => {
  let had = 0;
  t.cls('X', function* (h, m, w, l, def) {
    if (m === WM.ACTIVATE && !(w & 0xffff)) had = t.call('GetFocus');
    return yield* def();
  });
  const A = t.win('X', OVERLAPPED | SHOWN, 0, 0, 90, 90);
  const a = t.win('X', WS.child | SHOWN, 0, 0, 9, 9, A, 1);
  const B = t.win('X', OVERLAPPED, 0, 0, 90, 90);
  t.call('SetFocus', a);
  t.call('SetFocus', B);
  eq(had, a);
});

check('a child window shows its own class cursor', (t) => {
  const own = t.host.cursors.system(32513);
  const arrow = t.host.cursors.system(32512);
  let takes = false;
  t.cls(
    'P',
    function* (h, m, w, l, def) {
      if (m === WM.SETCURSOR && takes) return 1;
      return yield* def();
    },
    { cursor: t.host.cursors.system(32649) }
  );
  t.cls('C', null, { cursor: own });
  t.cls('N');
  const p = t.win('P', OVERLAPPED | SHOWN, 0, 0, 200, 200);
  const c = t.win('C', WS.child | SHOWN, 0, 0, 50, 50, p, 1);
  const none = t.win('N', WS.child | SHOWN, 60, 0, 50, 50, p, 2);
  const over = (h, ht) => {
    t.wm.cursor = 0x99;
    const r = t.call('SendMessageA', h, WM.SETCURSOR, h, (0x200 << 16) | ht);
    return [t.wm.cursor, r];
  };
  same(over(c, HT.client), [own, 1]);
  same(over(c, HT.border), [arrow, 1]);
  same(over(p, HT.client), [t.host.cursors.system(32649), 1]);
  eq(over(none, HT.client)[0], 0x99, 'without a class cursor nothing is set');
  takes = true;
  same(over(c, HT.client), [0x99, 1], 'the parent decides first');
});

// ---- show state

check('created maximised or minimised, shown later', (t) => {
  t.cls('X');
  const { w: sw, h: sh } = t.wm.screen;
  const h = t.win('X', OVERLAPPED | WS.maximize, 10, 20, 300, 200);
  eq(t.call('IsWindowVisible', h), 0);
  eq(t.call('IsZoomed', h), 1);
  t.call('ShowWindow', h, 5);
  const [, , w, hh] = t.size(h);
  assert.ok(w >= sw && hh >= sh, `fills the screen, ${w}x${hh}`);
  eq(t.call('IsZoomed', h), 1);
  t.call('ShowWindow', h, 1);
  same(t.size(h), [10, 20, 300, 200]);
  eq(t.call('IsZoomed', h), 0);
  const i = t.win('X', OVERLAPPED | WS.minimize, 10, 20, 300, 200);
  t.call('ShowWindow', i, 5);
  eq(t.call('IsIconic', i), 1);
  t.call('ShowWindow', i, 1);
  eq(t.call('IsIconic', i), 0);
  same(t.size(i), [10, 20, 300, 200]);
});

/** Read or write a WINDOWPLACEMENT. */
const placement = (t, h, set) => {
  const p = t.host.heap.alloc(44);
  t.mem.w32(p, set && set.length !== undefined ? set.length : 44);
  if (set) {
    t.mem.w32(p + 4, set.flags || 0);
    t.mem.w32(p + 8, set.cmd);
    set.rect.forEach((v, i) => t.mem.w32(p + 28 + 4 * i, v));
    return t.call('SetWindowPlacement', h, p);
  }
  eq(t.call('GetWindowPlacement', h, p), 1);
  return {
    flags: t.mem.r32(p + 4),
    cmd: t.mem.r32(p + 8),
    rect: [28, 32, 36, 40].map((o) => t.mem.r32(p + o)),
  };
};

check('GetWindowPlacement', (t) => {
  t.cls('X');
  const h = t.win('X', OVERLAPPED, 10, 20, 300, 200);
  const rect = [10, 20, 310, 220];
  same(placement(t, h), { flags: 0, cmd: 1, rect }, 'hidden');
  t.call('ShowWindow', h, 3);
  same(placement(t, h), { flags: 0, cmd: 3, rect });
  t.call('ShowWindow', h, 0);
  same(placement(t, h), { flags: 0, cmd: 3, rect }, 'hidden, maximised');
  t.call('ShowWindow', h, 6);
  same(placement(t, h), { flags: 0, cmd: 2, rect });
  const p = t.host.heap.alloc(44);
  t.mem.w32(p, 0);
  eq(t.call('GetWindowPlacement', h, p), 0, 'length not set');
});

check('SetWindowPlacement', (t) => {
  t.cls('X');
  const h = t.win('X', OVERLAPPED | SHOWN, 10, 20, 300, 200);
  const rect = [50, 60, 250, 160];
  eq(placement(t, h, { cmd: 1, rect, length: 40 }), 0);
  same(t.size(h), [10, 20, 300, 200]);
  eq(placement(t, h, { cmd: 3, rect }), 1);
  eq(t.call('IsZoomed', h), 1);
  same(placement(t, h).rect, rect);
  eq(placement(t, h, { cmd: 1, rect: [60, 60, 260, 160] }), 1);
  same(t.size(h), [60, 60, 200, 100]);
  placement(t, h, { cmd: 0, rect });
  eq(t.call('IsWindowVisible', h), 0);
  same(t.size(h), [50, 60, 200, 100]);
  // out of sight on every side is brought back
  for (const r of [
    [5000, 60, 5200, 160],
    [-900, -900, -700, -800],
  ]) {
    placement(t, h, { cmd: 1, rect: r });
    const [x, y, w, hh] = t.size(h);
    same([w, hh], [200, 100]);
    const { w: sw, h: sh } = t.wm.screen;
    assert.ok(x < sw && x + w > 0 && y < sh && y + hh > 0, `${x},${y}`);
  }
  placement(t, h, { cmd: 2, rect, flags: 2 });
  eq(t.call('IsIconic', h), 1);
  t.call('ShowWindow', h, 9);
  same([t.call('IsIconic', h), t.call('IsZoomed', h)], [0, 1]);
  t.call('ShowWindow', h, 9);
  same(t.size(h), [50, 60, 200, 100]);
});

// ---- private device contexts

check('a class with its own device context', (t) => {
  let erased = 0;
  t.cls(
    'X',
    function* (h, m, w, l, def) {
      if (m === WM.ERASEBKGND) erased = w;
      return yield* def();
    },
    { style: 0x20 }
  );
  const h = t.win('X', OVERLAPPED | SHOWN, 0, 0, 200, 200);
  const dc = t.call('GetDC', h);
  const st = t.host.obj(dc, 'dc');
  st.textColor = 0x123456;
  t.call('ReleaseDC', h, dc);
  eq(t.call('GetDC', h), dc);
  eq(t.host.obj(dc, 'dc').textColor, 0x123456);
  const ps = t.host.heap.alloc(64);
  t.call('ValidateRect', h, 0);
  const rc = t.host.heap.alloc(16);
  [10, 10, 30, 40].forEach((v, i) => t.mem.w32(rc + 4 * i, v));
  t.call('InvalidateRect', h, rc, 1);
  eq(t.call('BeginPaint', h, ps), dc);
  eq(erased, dc);
  const area = (r) => r.reduce((s, q) => s + (q.r - q.l) * (q.b - q.t), 0);
  eq(area(t.host.gdi.clip(st)), 600, 'clipped to what needs painting');
  t.call('EndPaint', h, ps);
  assert.ok(area(t.host.gdi.clip(st)) > 600, 'the clipping goes with EndPaint');
  eq(t.host.obj(dc, 'dc').textColor, 0x123456);
  eq(t.call('GetDCEx', h, 0, 0), dc);
  assert.notStrictEqual(t.call('GetDCEx', h, 0, 2), dc, 'DCX_CACHE');
  t.call('DestroyWindow', h);
  eq(t.host.obj(dc, 'dc'), null, 'gone with the window');
});

// ---- menus

/** A window with a menu bar; `shape` is [text, id | nested shape] pairs. */
const menuOf = (t, shape, popup) => {
  const mn = t.call(popup ? 'CreatePopupMenu' : 'CreateMenu');
  for (const [text, to] of shape)
    t.call(
      'AppendMenuA',
      mn,
      Array.isArray(to) ? 0x10 : 0,
      Array.isArray(to) ? menuOf(t, to, true) : to,
      t.text(text)
    );
  return mn;
};
/** Text of the items of a menu. */
const items = (t, mn) => t.host.menus.menu(mn).items.map((i) => i.text);
const MENU = [
  [
    '&File',
    [
      ['New', 1],
      ['Recent', [['One', 11]]],
    ],
  ],
  ['&Edit', [['Copy', 2]]],
  ['&Help', [['About', 3]]],
];
/** A window over that menu, and the menu messages it gets. */
const menuWindow = (t) => {
  const log = [];
  t.cls('X', function* (h, m, w, l, def) {
    if (m === WM.INITMENUPOPUP) log.push({ m: 'popup', w, l });
    if (m === WM.MENUSELECT && w !== 0xffff0000)
      log.push({ m: 'select', w: w & 0xffff, l });
    if (m === WM.SYSCOMMAND) log.push({ m: 'sys', w: w & 0xfff0, l });
    if (m === WM.COMMAND) log.push({ m: 'command', w: w & 0xffff });
    return yield* def();
  });
  const bar = menuOf(t, MENU);
  const h = t.win('X', OVERLAPPED | SHOWN, 100, 100, 400, 200, 0, bar);
  t.pump();
  log.length = 0;
  const at = (index) => {
    const w = t.w(h);
    const b = t.host.menus
      .barLayout(w, t.host.user.layout(w).menu)
      .find((o) => o.index === index);
    return [100 + b.rc.l + 3, 100 + b.rc.t + 3];
  };
  return { h, bar, log, at };
};

check('menu bar items keep their position beside a hidden one', (t) => {
  const { h, bar, log, at } = menuWindow(t);
  t.host.menuBarHidden = (it) => it.text === '&File';
  t.until(t.host.menus.trackBar(t.w(h), ...at(1)));
  same(
    log.filter((e) => e.m === 'select'),
    [{ m: 'select', w: 1, l: bar }]
  );
  eq(log.find((e) => e.m === 'popup').w, t.call('GetSubMenu', bar, 1));
});

check('WM_INITMENUPOPUP gives the position and the window menu', (t) => {
  const { h, log, at } = menuWindow(t);
  const pops = () => log.filter((e) => e.m === 'popup').map((e) => e.l);
  t.until(t.host.menus.trackBar(t.w(h), ...at(2)));
  same(pops(), [2]);

  const s = rig(t.runtime);
  const o = menuWindow(s);
  const [x, y] = o.at(0);
  s.mouse('mousemove', x + 5, y + 19 + 17 + 5);
  s.until(s.host.menus.trackBar(s.w(o.h), x, y));
  same(
    o.log.filter((e) => e.m === 'popup').map((e) => e.l),
    [0, 1],
    'a submenu gives its position in the menu above'
  );

  const r = rig(t.runtime);
  const q = menuWindow(r);
  const sys = r.call('GetSystemMenu', q.h, 0);
  r.until(r.host.menus.trackPopup(sys, 0, 200, 200, r.w(q.h)));
  same(
    q.log.filter((e) => e.m === 'popup').map((e) => e.l),
    [0x10000]
  );
});

check('inserting before a command searches the submenus', (t) => {
  const bar = menuOf(t, MENU);
  const file = t.call('GetSubMenu', bar, 0);
  const recent = t.call('GetSubMenu', file, 1);
  eq(t.call('InsertMenuA', bar, 11, 0, 50, t.text('Before')), 1);
  same(items(t, recent), ['Before', 'One']);
  same(items(t, bar), ['&File', '&Edit', '&Help']);
  const mii = t.host.heap.alloc(44);
  t.mem.w32(mii, 44);
  t.mem.w32(mii + 4, 0x12);
  t.mem.w32(mii + 16, 51);
  t.mem.w32(mii + 36, t.text('Info'));
  eq(t.call('InsertMenuItemA', bar, 1, 0, mii), 1);
  same(items(t, file), ['Info', 'New', 'Recent']);
  t.call('InsertMenuA', file, 1, 0x400, 52, t.text('Second'));
  same(items(t, file), ['Info', 'Second', 'New', 'Recent']);
  eq(t.call('ModifyMenuA', bar, 2, 0, 60, t.text('Cut')), 1);
  same(items(t, t.call('GetSubMenu', bar, 1)), ['Cut']);
});

/** Everything the window was told after some keys. */
const typed = (t, keys) => {
  const { h, log } = menuWindow(t);
  for (const [vk, how = 'press'] of keys) {
    if (how !== 'up') t.key('keydown', vk, !!t.alt || vk === 18);
    if (vk === 18 && how !== 'up') t.alt = true;
    if (how !== 'down') t.key('keyup', vk, !!t.alt && vk !== 18);
    if (vk === 18 && how !== 'down') t.alt = false;
  }
  try {
    t.pump();
  } catch (e) {
    if (e.message !== WAITS) throw e;
  }
  return { h, log, sys: log.filter((e) => e.m === 'sys') };
};
const ALT = 18;

check('Alt alone goes to the menu bar', (t) => {
  const { log, sys } = typed(t, [[ALT]]);
  same(sys, [{ m: 'sys', w: 0xf100, l: 0 }]);
  assert.ok(t.host.menus.session, 'the bar is being used');
  eq(t.host.menus.session.barIndex, 0);
  eq(log.filter((e) => e.m === 'popup').length, 0, 'nothing drops down yet');
});

check('Alt with another key or a click does not', (t) => {
  same(typed(t, [[ALT, 'down'], [88], [ALT, 'up']]).sys, []);
  const s = rig(t.runtime);
  const { log } = menuWindow(s);
  s.key('keydown', ALT, true);
  s.mouse('mousedown', 250, 250);
  s.mouse('mouseup', 250, 250);
  s.key('keyup', ALT, false);
  s.pump();
  same(
    log.filter((e) => e.m === 'sys'),
    []
  );
});

check('Alt again leaves the menu bar', (t) => {
  const { sys } = typed(t, [[ALT], [ALT]]);
  eq(sys.length, 1);
  eq(t.host.menus.session, null);
});

check('the arrows open the highlighted menu', (t) => {
  const { log } = typed(t, [[ALT], [39], [40], [13]]);
  same(
    log.filter((e) => e.m === 'popup').map((e) => e.l),
    [1]
  );
  same(
    log.filter((e) => e.m === 'command'),
    [{ m: 'command', w: 2 }]
  );
  eq(t.host.menus.session, null);
});

check('Alt highlights the first item that shows', (t) => {
  t.host.menuBarHidden = (it) => it.text === '&File';
  typed(t, [[ALT]]);
  eq(t.host.menus.session.barIndex, 1);
});

// ---- document windows, which only the runtime profile has

const DOC = [true];
/** A frame, its workspace, and a log of what the documents are told. */
const docs = (t, clientStyle = 0) => {
  const d = { log: [], name: {} };
  const { apis } = t.host;
  const def = (n, ...a) => apis.get(`user32.dll!${n}`).fn.apply(t.host, a);
  t.cls('Frame', function* (h, m, w, l) {
    return yield* def('DefFrameProcA', h, d.client || 0, m, w, l);
  });
  t.cls('Doc', function* (h, m, w, l) {
    if (m === 0x222) d.log.push([h, w, l]);
    return yield* def('DefMDIChildProcA', h, m, w, l);
  });
  d.frame = t.win(
    ...['Frame', OVERLAPPED | SHOWN, 0, 0, 600, 400],
    ...[0, menuOf(t, MENU), 0, 'App']
  );
  const ccs = t.host.heap.alloc(8);
  t.mem.w32(ccs + 4, 500);
  const at = [0, 0, 500, 300, d.frame, 1, 0x400000, ccs];
  d.client = t.call(
    'CreateWindowExA',
    ...[0, t.text('MDICLIENT'), 0, WS.child | SHOWN | clientStyle, ...at]
  );
  d.make = (style = 0, title = 'Doc') => {
    const cs = t.host.heap.alloc(36);
    [
      t.text('Doc'),
      t.text(title),
      0x400000,
      10,
      20,
      200,
      150,
      style,
      0,
    ].forEach((v, i) => t.mem.w32(cs + 4 * i, v));
    return t.call('SendMessageA', d.client, 0x220, 0, cs);
  };
  d.active = () => t.call('SendMessageA', d.client, 0x229, 0, 0);
  d.fills = (h) => {
    const w = t.w(h);
    const c = t.w(d.client);
    const size = (o) => [o.cl.r - o.cl.l, o.cl.b - o.cl.t];
    same(size(w), size(c), 'its client area fills the workspace');
    eq(t.call('IsZoomed', h), 1);
  };
  d.title = () => t.w(d.frame).text;
  return d;
};

check(
  'a new document becomes the active one',
  (t) => {
    const d = docs(t);
    const a = d.make();
    eq(d.active(), a);
    d.log.length = 0;
    const b = d.make();
    eq(d.active(), b);
    same(d.log, [
      [a, a, b],
      [b, a, b],
    ]);
    eq(t.w(d.client).children[0].hwnd, b, 'in front');
    eq(t.wm.focus.hwnd, b);
    const st = WS.clipChildren | WS.clipSiblings | WS.child | SHOWN;
    eq(t.w(b).style & (st | OVERLAPPED), st | 0xcf0000);
  },
  DOC
);

check(
  'a document created maximised, and one created beside it',
  (t) => {
    const d = docs(t);
    const a = d.make(WS.maximize);
    d.fills(a);
    const b = d.make();
    eq(d.active(), b);
    d.fills(b);
    eq(t.call('IsZoomed', a), 0);
    same(t.size(a), [10, 20, 200, 150]);
    t.call('SendMessageA', d.client, 0x223, b, 0);
    same(t.size(b), [10, 20, 200, 150]);
    t.call('SendMessageA', d.client, 0x225, a, 0);
    eq(d.active(), a);
    d.fills(a);
    const c = d.make(WS.minimize);
    eq(t.call('IsIconic', c), 1);
  },
  DOC
);

check(
  'documents made with CreateWindowEx and CreateMDIWindow',
  (t) => {
    const d = docs(t, 1);
    const a = t.win(
      ...['Doc', OVERLAPPED | SHOWN | WS.maximize, 10, 20, 200, 150],
      ...[d.client, 0, 0x40]
    );
    eq(d.active(), a);
    d.fills(a);
    const b = t.call(
      'CreateMDIWindowA',
      ...[t.text('Doc'), t.text('B'), OVERLAPPED | SHOWN, 5, 5, 200, 150],
      ...[d.client, 0x400000, 0]
    );
    eq(d.active(), b);
    d.fills(b);
    const h = t.win('Doc', OVERLAPPED, 10, 20, 200, 150, d.client, 0, 0x40);
    eq(d.active(), b, 'a hidden one waits');
    eq(t.call('IsWindowVisible', h), 0);
    t.call('ShowWindow', h, 5);
    eq(d.active(), h);
    d.fills(h);
  },
  DOC
);

check(
  'a hidden document shown maximised fills the workspace',
  (t) => {
    const d = docs(t, 1);
    const h = d.make(OVERLAPPED);
    eq(t.call('IsWindowVisible', h), 0);
    t.call('ShowWindow', h, 3);
    d.fills(h);
    eq(d.active(), h);
    t.call('ShowWindow', h, 9);
    same(t.size(h), [10, 20, 200, 150]);
    for (const m of [0x223, 0x225]) {
      const c = d.make(OVERLAPPED);
      t.call('SendMessageA', d.client, m, c, 0);
      eq(t.call('IsWindowVisible', c), 1, 'shown by its workspace');
      eq(d.active(), c);
      eq(t.call('IsZoomed', c), m === 0x225 ? 1 : 0);
    }
  },
  DOC
);

check(
  'the frame carries the title of a maximised document',
  (t) => {
    const d = docs(t);
    const a = d.make(0, 'One');
    eq(d.title(), 'App');
    t.call('SendMessageA', d.client, 0x225, a, 0);
    assert.ok(/^App.*One/.test(d.title()), d.title());
    t.call('SetWindowTextA', a, t.text('Two'));
    assert.ok(/^App.*Two/.test(d.title()), d.title());
    t.call('SetWindowTextA', d.frame, t.text('Tool'));
    assert.ok(/^Tool.*Two/.test(d.title()), d.title());
    t.call('SendMessageA', d.client, 0x223, a, 0);
    eq(d.title(), 'Tool');
    t.call('SendMessageA', d.client, 0x225, a, 0);
    t.call('SendMessageA', d.client, 0x221, a, 0);
    eq(d.title(), 'Tool');
  },
  DOC
);

check(
  'document ids stay in a row, and the next takes over',
  (t) => {
    const d = docs(t);
    const [a, b, c] = [d.make(), d.make(), d.make()];
    const ids = (...h) => h.map((x) => t.call('GetWindowLongA', x, -12));
    same(ids(a, b, c), [500, 501, 502]);
    t.call('SendMessageA', d.client, 0x221, a, 0);
    same(ids(b, c), [500, 501]);
    t.call('DestroyWindow', c);
    eq(d.active(), b);
    same(ids(b, d.make()), [500, 501]);
  },
  DOC
);

console.log(`${passed} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
