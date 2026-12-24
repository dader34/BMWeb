// The Windows stand-ins' controls, dialogs, clip regions and small user calls answer as Windows documents them.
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
const shared = (name) => vm.runInThisContext(name);

const eq = assert.strictEqual;
const same = assert.deepStrictEqual;
/** Styles and messages the tests use. */
const TABSTOP = 0x10000;
const GROUP = 0x20000;
const DISABLED = 0x08000000;
const VISIBLE = 0x10000000;
const CHILD = 0x40000000;
const M = {
  setFocus: 7,
  killFocus: 8,
  setText: 0xc,
  getText: 0xd,
  textLength: 0xe,
  dlgCode: 0x87,
  keyDown: 0x100,
  char: 0x102,
  initDialog: 0x110,
  command: 0x111,
  vscroll: 0x115,
  ctlColorStatic: 0x138,
  lButtonDown: 0x201,
  lButtonUp: 0x202,
  lButtonDbl: 0x203,
  cut: 0x300,
  copy: 0x301,
  paste: 0x302,
  clear: 0x303,
};

/**
 * A host with a parent window whose messages are kept, and calls made as a
 * program makes them.
 * @param {boolean} runtime - the libraries of the runtime-based programs
 */
function kit(runtime) {
  const Host = shared('Win32Host');
  const Engine = shared('Win32Engine');
  const Call = shared('Win32Call');
  const host = new Host(new Engine());
  shared('win32Install')(host, { runtime, base: 0x400000, resourceRva: 0 });
  const m = host.mem;
  const own = new Map();
  let next = 0x3bff000;
  const T = { host, m, wm: host.wm, sent: [], reply: null };
  /** An address the stand-ins can call back; it runs a JavaScript function. */
  T.proc = (f) => {
    const at = next;
    next += 16;
    own.set(at, f);
    return at;
  };
  const target = (y) => {
    const f = own.get(y.fn);
    if (f) return f(...y.args);
    const api = host.byAddr.get(y.fn);
    if (!api || !api.fn) throw new Error(`no routine at ${y.fn.toString(16)}`);
    return api.fn.apply(
      host,
      y.args.map((x) => x >>> 0)
    );
  };
  const num = (v) => (typeof v === 'number' ? v >>> 0 : v ? 1 : 0);
  const isRun = (r) => r && typeof r.next === 'function';
  const run = (r) => {
    if (!isRun(r)) return r;
    let v;
    for (;;) {
      const s = r.next(v);
      if (s.done) return s.value;
      if (!(s.value instanceof Call)) throw new Error('the call waits');
      v = num(run(target(s.value)));
    }
  };
  const runWaiting = async (r) => {
    if (!isRun(r)) return r;
    let v;
    for (;;) {
      const s = r.next(v);
      if (s.done) return s.value;
      v =
        s.value instanceof Call
          ? num(await runWaiting(target(s.value)))
          : await s.value;
    }
  };
  const start = (name, a) => {
    const [dll, fn] = name.includes('!')
      ? name.split('!')
      : ['user32.dll', name];
    const api = host.apis.get(`${dll}!${fn}`);
    assert.ok(api && api.fn, `${name} is there`);
    if (api.n >= 0) eq(a.length, api.n, `${name} arguments`);
    return api.fn.apply(
      host,
      a.map((x) => x >>> 0)
    );
  };
  const signed = (v) => (typeof v === 'number' ? v | 0 : v);
  T.run = run;
  T.call = (name, ...a) => signed(run(start(name, a)));
  T.wait = async (name, ...a) => signed(await runWaiting(start(name, a)));
  T.gdi = (name, ...a) => T.call(`gdi32.dll!${name}`, ...a);
  T.has = (name) => {
    const api = host.apis.get(`user32.dll!${name}`);
    return !!(api && api.fn);
  };
  T.s = (t) => {
    const p = host.heap.alloc(t.length + 1);
    for (let i = 0; i < t.length; i++) m.w8(p + i, t.charCodeAt(i));
    m.w8(p + t.length, 0);
    return p;
  };
  T.buf = (n, fill = 0xcc) => {
    const p = host.heap.alloc(n);
    m.fill(p, n, fill);
    return p;
  };
  T.ints = (p, n) => Array.from({ length: n }, (_, i) => m.r32(p + 4 * i));
  T.words = (...v) => {
    const p = T.buf(4 * v.length);
    v.forEach((x, i) => m.w32(p + 4 * i, x));
    return p;
  };
  T.send = (h, msg, wp = 0, lp = 0) => T.call('SendMessageA', h, msg, wp, lp);
  T.text = (h) => {
    const b = T.buf(256);
    const n = T.call('GetWindowTextA', h, b, 256);
    const t = host.str(b, 256);
    eq(t.length, n, 'the length GetWindowText gives');
    return t;
  };
  const parentProc = T.proc((h, msg, wp, lp) => {
    if (msg === M.command) T.sent.push([wp & 0xffff, wp >>> 16]);
    if (T.reply) {
      const r = T.reply(h, msg, wp, lp);
      if (r !== undefined) return r;
    }
    return host.apis
      .get('user32.dll!DefWindowProcA')
      .fn.call(host, h, msg, wp, lp);
  });
  host.wm.registerClass({
    name: 'P',
    style: 8,
    wndProc: parentProc,
    clsExtra: 8,
    wndExtra: 0,
    background: 0,
    cursor: 0,
  });
  T.win = (cls, style, x, y, w, h, parent, id, text) =>
    T.call(
      'CreateWindowExA',
      0,
      T.s(cls),
      text ? T.s(text) : 0,
      style,
      x,
      y,
      w,
      h,
      parent || 0,
      id || 0,
      0,
      0
    );
  T.parent = T.win('P', 0x10cf0000, 100, 100, 500, 400);
  T.child = (cls, style, id, text, o = {}) =>
    T.win(
      cls,
      (CHILD | VISIBLE | style) >>> 0,
      o.x ?? 10,
      o.y ?? 10,
      o.w ?? 200,
      o.h ?? 100,
      o.parent || T.parent,
      id,
      text
    );
  /** Notification codes a control sent since the last look. */
  T.codes = (id) => {
    const out = T.sent.filter(([i]) => i === id).map(([, c]) => c);
    T.sent = [];
    return out;
  };
  T.focusId = () => (host.wm.focus ? host.wm.focus.id : 0);
  return T;
}

const cases = [];
/** A test for both sets of libraries. */
const both = (name, fn) => {
  cases.push([name, false, fn], [name, true, fn]);
};
const onlyDefault = (name, fn) => cases.push([name, false, fn]);
const onlyRuntime = (name, fn) => cases.push([name, true, fn]);

// ---- dialogs ---------------------------------------------------------------
/** Bytes of a dialog template. */
function template(T, items, style = 0x90c80000) {
  const b = [];
  const w16 = (v) => b.push(v & 0xff, (v >> 8) & 0xff);
  const w32 = (v) => (w16(v), w16(v >>> 16));
  const wstr = (s) => {
    for (const c of s) w16(c.charCodeAt(0));
    w16(0);
  };
  w32(style);
  w32(0);
  w16(items.length);
  [0, 0, 200, 100].forEach(w16);
  w16(0);
  w16(0);
  wstr('Dialog');
  for (const it of items) {
    while (b.length % 4) b.push(0);
    w32((CHILD | VISIBLE | it.style) >>> 0);
    w32(it.ex || 0);
    [it.x ?? 5, it.y ?? 5, 40, 12].forEach(w16);
    w16(it.id);
    wstr(it.cls);
    wstr(it.text || '');
    w16(0);
  }
  const p = T.buf(b.length);
  b.forEach((v, i) => T.m.w8(p + i, v));
  return p;
}
/** A dialog made from controls; `proc` answers as its dialog procedure. */
const dialog = (T, items, proc = () => 1, style) =>
  T.call(
    'CreateDialogIndirectParamA',
    0,
    template(T, items, style),
    T.parent,
    T.proc(proc),
    0
  );
/** Give a key press for the focused window to IsDialogMessage. */
const key = (T, dlg, vk) => {
  const p = T.buf(28, 0);
  T.m.w32(p, T.wm.focus.hwnd);
  T.m.w32(p + 4, M.keyDown);
  T.m.w32(p + 8, vk);
  return T.call('IsDialogMessageA', dlg, p);
};
const focusOn = (T, dlg, id) =>
  T.call('SetFocus', T.call('GetDlgItem', dlg, id));

both('GetNextDlgTabItem walks tab stops in creation order', (T) => {
  const make = (id, style) =>
    T.child('Button', style, id, '', { y: id * 20, h: 18 });
  const a = make(1, TABSTOP);
  make(2, TABSTOP | DISABLED);
  make(3, 0);
  const d = make(4, TABSTOP);
  const e = make(5, TABSTOP);
  T.call('ShowWindow', e, 0);
  const f = make(6, TABSTOP);
  const next = (c, back = 0) => T.call('GetNextDlgTabItem', T.parent, c, back);
  same([next(a), next(d), next(f)], [d, f, a]);
  same([next(a, 1), next(f, 1), next(d, 1)], [f, d, a]);
  eq(next(0), 0, 'no starting control');
  for (const h of [a, d, f]) T.call('EnableWindow', h, 0);
  eq(next(d), d, 'no control to move to');
});

onlyDefault('GetNextDlgGroupItem stays inside its group', (T) => {
  const make = (id, style) =>
    T.child('Button', style, id, '', { y: id * 20, h: 18 });
  make(1, GROUP);
  const b = make(2, GROUP);
  const c = make(3, 0);
  make(4, DISABLED);
  const e = make(5, 0);
  make(6, GROUP);
  const next = (h, back = 0) =>
    T.call('GetNextDlgGroupItem', T.parent, h, back);
  same([next(b), next(c), next(e)], [c, e, b]);
  same([next(b, 1), next(e, 1), next(c, 1)], [e, c, b]);
});

onlyDefault('Tab and Shift+Tab move over the tab stops of a dialog', (T) => {
  T.host.dialogKeys = true;
  const dlg = dialog(T, [
    { cls: 'Button', id: 10, style: TABSTOP },
    { cls: 'Button', id: 11, style: TABSTOP | DISABLED },
    { cls: 'ComboBox', id: 12, style: TABSTOP | 2 },
    { cls: 'Static', id: 13, style: 0 },
    { cls: 'Edit', id: 14, style: TABSTOP },
  ]);
  const at = () => {
    const f = T.wm.focus;
    return f.parent.hwnd === dlg ? f.id : f.parent.id;
  };
  focusOn(T, dlg, 10);
  const seen = [];
  for (let i = 0; i < 3; i++) {
    eq(key(T, dlg, 9), 1);
    seen.push(at());
  }
  same(seen, [12, 14, 10]);
  T.wm.keys[0x10] = 0x80;
  key(T, dlg, 9);
  eq(at(), 14);
  key(T, dlg, 9);
  eq(at(), 12);
  key(T, dlg, 9);
  eq(at(), 10);
  T.wm.keys[0x10] = 0;
});

onlyDefault(
  'arrow keys move inside a group and check automatic radios',
  (T) => {
    T.host.dialogKeys = true;
    const clicks = [];
    const dlg = dialog(
      T,
      [
        { cls: 'Edit', id: 9, style: TABSTOP | GROUP },
        { cls: 'Button', id: 10, style: TABSTOP | GROUP | 9 },
        { cls: 'Button', id: 11, style: 9 },
        { cls: 'Button', id: 12, style: 9 },
        { cls: 'Button', id: 20, style: TABSTOP | GROUP },
      ],
      (h, msg, wp) => {
        if (msg === M.command && wp >>> 16 === 0) clicks.push(wp >>> 0);
        return msg === M.initDialog;
      }
    );
    const checked = () =>
      [10, 11, 12].filter((id) =>
        T.send(T.call('GetDlgItem', dlg, id), 0xf0, 0, 0)
      );
    focusOn(T, dlg, 10);
    eq(key(T, dlg, 0x28), 1);
    eq(T.focusId(), 11);
    same(checked(), [11]);
    same(clicks, [11]);
    key(T, dlg, 0x27);
    key(T, dlg, 0x28);
    eq(T.focusId(), 10, 'round to the first of the group');
    key(T, dlg, 0x26);
    eq(T.focusId(), 12);
    same(checked(), [12]);
    focusOn(T, dlg, 9);
    eq(key(T, dlg, 0x27), 0, 'an edit takes its own arrows');
  }
);

both('arrow keys and Tab move over the buttons of a message box', async (T) => {
  const press = async (...keys) => {
    const answer = T.wait('MessageBoxA', 0, T.s('Go on?'), T.s('Box'), 3);
    await new Promise((r) => setTimeout(r, 5));
    for (const vk of keys) {
      T.wm.post(T.wm.focus.hwnd, M.keyDown, vk, 0);
      await new Promise((r) => setTimeout(r, 5));
    }
    return answer;
  };
  eq(await press(0x0d), 6, 'Yes');
  eq(await press(0x27, 0x0d), 7, 'No');
  eq(await press(0x25, 0x0d), 2, 'Cancel');
  eq(await press(9, 9, 9, 0x0d), 6, 'Yes again');
  eq(await press(0x1b), 2);
});

onlyDefault('Enter, Esc and Tab in a many-line edit of a dialog', (T) => {
  T.host.dialogKeys = true;
  const got = [];
  const dlg = dialog(
    T,
    [
      { cls: 'Edit', id: 10, style: TABSTOP | 4 },
      { cls: 'Edit', id: 11, style: TABSTOP | 4 | 0x1000 },
      { cls: 'Button', id: 12, style: TABSTOP | 1 },
    ],
    (h, msg, wp) => {
      if (msg === M.command && wp >>> 16 === 0) got.push(wp >>> 0);
      return msg === M.initDialog;
    }
  );
  focusOn(T, dlg, 10);
  eq(key(T, dlg, 0x0d), 1, 'without ES_WANTRETURN');
  same(got, [12]);
  eq(key(T, dlg, 9), 1);
  eq(T.focusId(), 11);
  eq(key(T, dlg, 0x0d), 0, 'with ES_WANTRETURN');
  same(got, [12]);
  key(T, dlg, 0x1b);
  same(got, [12, 2]);
  const edit = T.call('GetDlgItem', dlg, 10);
  eq(T.send(edit, M.dlgCode) & 0x8d, 0x8d, 'the code asked without a key');
});

onlyDefault('the focus a dialog starts with', (T) => {
  const items = [
    { cls: 'Edit', id: 9, style: TABSTOP | DISABLED },
    { cls: 'Edit', id: 10, style: TABSTOP },
    { cls: 'Edit', id: 11, style: TABSTOP },
  ];
  let given = 0;
  dialog(T, items, (h, msg, wp) => {
    if (msg !== M.initDialog) return 0;
    given = T.wm.win(wp).id;
    return 1;
  });
  eq(given, 10);
  eq(T.focusId(), 10);
  dialog(T, items, (h, msg) => {
    if (msg === M.initDialog) focusOn(T, h, 11);
    return 0;
  });
  eq(T.focusId(), 11, 'FALSE keeps the focus the procedure set');
  dialog(T, items, (h, msg) => {
    if (msg !== M.initDialog) return 0;
    T.call('EnableWindow', T.call('GetDlgItem', h, 10), 0);
    return 1;
  });
  eq(T.focusId(), 11, 'a control the procedure disabled is passed over');
});

onlyDefault('DWL_MSGRESULT is what SendMessage returns', (T) => {
  let result = 1234;
  const dlg = dialog(T, [{ cls: 'Edit', id: 10, style: TABSTOP }], (h, msg) => {
    if (result) T.call('SetWindowLongA', h, 0, result);
    return msg === M.ctlColorStatic ? 77 : 1;
  });
  eq(T.send(dlg, 0x4e, 0, 0), 1234);
  eq(T.send(dlg, 0x8001, 0, 0), 1234);
  eq(T.send(dlg, M.ctlColorStatic, 0, 0), 77, 'returned directly');
  for (const msg of [0x39, 0x2e, 0x2f, 0x37])
    eq(T.send(dlg, msg, 0, 0), 1, 'returned directly');
  result = 0;
  eq(T.send(dlg, 0x4e, 0, 0), 0, 'an earlier result is not kept');
});

both('CheckRadioButton and CheckDlgButton', (T) => {
  const make = (id, style) =>
    T.child('Button', style, id, '', { y: (id - 30) * 20, h: 18 });
  const r = [31, 32, 33].map((id) => make(id, 4));
  const box = make(34, 3);
  const on = () => r.map((h) => T.send(h, 0xf0));
  assert.ok(T.call('CheckRadioButton', T.parent, 31, 33, 32));
  same(on(), [0, 1, 0]);
  assert.ok(T.call('CheckRadioButton', T.parent, 31, 33, 33));
  same(on(), [0, 0, 1]);
  assert.ok(T.call('CheckDlgButton', T.parent, 34, 1), 'nonzero on success');
  eq(T.send(box, 0xf0), 1);
  eq(T.call('CheckDlgButton', T.parent, 99, 1), 0, 'no such control');
});

both('an automatic radio button clears its own group only', (T) => {
  const make = (id, style) =>
    T.child('Button', style, id, '', { y: (id - 40) * 20, h: 18 });
  const h = [
    make(41, GROUP | 9),
    make(42, 9),
    make(43, GROUP | 9),
    make(44, 9),
    make(45, GROUP),
  ];
  const on = () => h.slice(0, 4).map((x) => T.send(x, 0xf0));
  T.send(h[0], 0xf5);
  T.send(h[2], 0xf5);
  same(on(), [1, 0, 1, 0]);
  T.send(h[1], 0xf5);
  same(on(), [0, 1, 1, 0]);
  T.send(h[3], 0xf5);
  same(on(), [0, 1, 0, 1]);
  same(T.codes(44), [0]);
});

both('double-click is told by the button types that report it', (T) => {
  const make = (id, style) =>
    T.child('Button', style, id, '', { y: (id - 30) * 20, h: 18 });
  const dbl = (h) => {
    T.send(h, M.lButtonDbl, 1, 0x20002);
    T.send(h, M.lButtonUp, 0, 0x20002);
  };
  const auto = make(30, 9);
  dbl(auto);
  same(T.codes(30), [0], 'a click');
  eq(T.send(auto, 0xf0), 1);
  dbl(make(31, 4));
  same(T.codes(31), [5]);
  dbl(make(32, 0xb));
  same(T.codes(32), [5]);
  const told = make(33, 9 | 0x4000);
  T.call('SetFocus', told);
  T.codes(33);
  dbl(told);
  same(T.codes(33), [5]);
});

both('BM_SETCHECK leaves a push button alone', (T) => {
  const b = T.child('Button', 0, 30);
  eq(T.send(b, 0xf1, 1), 0);
  eq(T.send(b, 0xf0), 0);
});

onlyRuntime('MessageBoxIndirect tells the page once', async (T) => {
  const seen = [];
  T.host.onMessageBox = (...a) => {
    seen.push(a);
    return 0;
  };
  T.host.res = {
    string: (id) => ({ 7: 'From a table', 8: 'Its title' })[id] ?? null,
  };
  const ask = async (text, caption) => {
    const p = T.words(40, 0, 0, text, caption, 1, 0, 0, 0, 0);
    const answer = T.wait('MessageBoxIndirectA', p);
    await new Promise((r) => setTimeout(r, 5));
    T.wm.post(T.wm.focus.hwnd, M.keyDown, 0x1b, 0);
    return answer;
  };
  eq(await ask(T.s('Text'), T.s('Title')), 2);
  same(seen, [['Text', 'Title', 1]]);
  eq(await ask(7, 8), 2);
  same(seen[1], ['From a table', 'Its title', 1]);
  eq(await ask(T.s('Text'), 0), 2);
  same(seen[2], ['Text', 'Error', 1]);
  T.host.onMessageBox = () => 5;
  eq(
    await T.wait(
      'MessageBoxIndirectA',
      T.words(40, 0, 0, T.s('a'), 0, 0, 0, 0, 0, 0)
    ),
    5,
    'the page may answer'
  );
});

both('MsgWaitForMultipleObjects tells an object from input', async (T) => {
  const event = (set, manual = 0) =>
    T.call('kernel32.dll!CreateEventA', 0, manual, set, 0);
  const wait = (hs, ms, mask = 0x4ff, all = 0) =>
    T.wait(
      'MsgWaitForMultipleObjects',
      hs.length,
      hs.length ? T.words(...hs) : 0,
      all,
      ms,
      mask
    );
  const drain = () => {
    T.wm.queue.length = 0;
    for (const w of T.wm.byHandle ? T.wm.byHandle.values() : [])
      if (w.upd) w.upd = [];
    T.call('ValidateRect', T.parent, 0);
    T.wm.ncDirty = false;
  };
  T.call('ShowWindow', T.parent, 0);
  drain();
  const off = event(0);
  const on = event(1);
  eq(await wait([off], 0), 0x102, 'nothing yet');
  eq(await wait([off], 20), 0x102, 'the time ran out');
  eq(await wait([off, on], 0xffffffff), 1, 'the object that is set');
  eq(await wait([off, on], 0), 0x102, 'the wait reset the event');
  T.wm.post(T.parent, 0x8001, 0, 0);
  eq(await wait([off, off], 0xffffffff), 2, 'a posted message');
  eq(await wait([], 0xffffffff), 0, 'no objects');
  eq(await wait([off], 0, 0x1), 0x102, 'a posted message is not a key');
  eq(await wait([off], 0, 0x8), 1);
  drain();
  T.wm.post(T.parent, M.keyDown, 0x41, 0);
  eq(await wait([off], 0, 0x1), 1, 'a key');
  drain();
  setTimeout(() => T.call('kernel32.dll!SetEvent', off), 10);
  eq(await wait([off], 0xffffffff), 0, 'set while waiting');
  setTimeout(() => T.wm.post(T.parent, 0x8001, 0, 0), 10);
  eq(await wait([off], 0xffffffff), 1, 'posted while waiting');
  drain();
  const kept = event(1, 1);
  eq(await wait([kept], 0, 0x4ff, 1), 0x102, 'all needs input too');
  T.wm.post(T.parent, 0x8001, 0, 0);
  eq(await wait([kept], 0, 0x4ff, 1), 0);
  eq(await wait([0x7654321], 0), -1, 'not a handle');
});

// ---- combo boxes -------------------------------------------------------------
const combo = (T, style, id = 6, ...items) => {
  const h = T.child('ComboBox', style, id);
  for (const t of items) T.send(h, 0x143, 0, T.s(t));
  return h;
};

both('a drop-down list gives its chosen text', (T) => {
  const h = combo(T, 3, 5, 'one', 'three');
  eq(T.text(h), '');
  T.send(h, 0x14e, 1);
  eq(T.text(h), 'three');
  eq(T.send(h, M.textLength), 5);
  eq(T.call('GetWindowTextLengthA', h), 5);
  const b = T.buf(8);
  eq(T.send(h, M.getText, 4, b), 3);
  eq(T.host.str(b), 'thr');
  eq(T.send(h, M.setText, 0, T.s('x')), -1, 'it has no edit');
  eq(T.text(h), 'three');
  T.send(h, 0x14e, -1);
  eq(T.text(h), '');
  eq(T.call('GetWindowTextLengthA', h), 0);
});

both('CB_SETCURSEL with no such row clears the box', (T) => {
  const h = combo(T, 2, 6, 'one', 'two');
  eq(T.send(h, 0x14e, 1), 1);
  eq(T.text(h), 'two');
  eq(T.send(h, 0x14e, -1), -1);
  eq(T.text(h), '');
  eq(T.wm.win(h).cb.edit.text, '');
  T.send(h, 0x14e, 0);
  eq(T.send(h, 0x14e, 9), -1);
  eq(T.send(h, 0x147), -1);
  eq(T.text(h), '');
});

both('a combo tells its parent of focus once', (T) => {
  const h = combo(T, 2, 6, 'one');
  const list = combo(T, 3, 7, 'one');
  const other = T.child('Edit', 0, 9);
  const edit = T.wm.win(h).cb.edit.hwnd;
  T.call('SetFocus', other);
  T.sent = [];
  T.call('SetFocus', h);
  same(T.codes(6), [3]);
  T.call('SetFocus', h);
  T.call('SetFocus', edit);
  same(T.codes(6), [], 'inside the box');
  T.call('SetFocus', other);
  same(T.codes(6), [4]);
  T.call('SetFocus', edit);
  same(T.codes(6), [3]);
  T.call('SetFocus', list);
  same(T.sent, [
    [6, 4],
    [7, 3],
  ]);
  T.sent = [];
  T.call('SetFocus', 0);
  same(T.codes(7), [4]);
});

both('a combo without strings keeps its items as data', (T) => {
  const h = combo(T, 0x13, 5);
  eq(T.send(h, 0x143, 0, 0x1234), 0);
  eq(T.send(h, 0x14a, 0, 0xa0000000), 0);
  eq(T.send(h, 0x150, 0) >>> 0, 0xa0000000);
  eq(T.send(h, 0x150, 1), 0x1234);
  const p = T.buf(8);
  T.send(h, 0x148, 1, p);
  eq(T.m.r32(p), 0x1234);
  eq(T.send(h, 0x14c, -1, 0x1234), 1, 'found by its value');
  const s = combo(T, 0x213, 6, 'one');
  T.send(s, 0x148, 0, p);
  eq(T.host.str(p), 'one', 'CBS_HASSTRINGS keeps text');
});

both('CB_INSERTSTRING takes a row in the list or -1', (T) => {
  const h = combo(T, 3, 5, 'a', 'b');
  eq(T.send(h, 0x14a, 99, T.s('x')), -1);
  eq(T.send(h, 0x146), 2);
  eq(T.send(h, 0x14a, 1, T.s('m')), 1);
  eq(T.send(h, 0x14a, -1, T.s('z')), 3);
  eq(T.send(h, 0x14a, 4, T.s('end')), 4);
});

both('selection and clipboard of a combo go to its edit', (T) => {
  const h = combo(T, 2, 6, 'one');
  T.send(h, M.setText, 0, T.s('ABCDEFG'));
  eq(T.send(h, 0x142, 0, 0xffff0002), 1);
  eq(T.send(h, 0x140), 0x70002, 'to the end');
  eq(T.send(h, 0x142, 0, 0x0000ffff), 1);
  const at = T.send(h, 0x140);
  eq(at & 0xffff, at >>> 16, 'nothing selected');
  T.send(h, 0x142, 0, 0x00030001);
  T.send(h, M.cut);
  eq(T.text(h), 'ADEFG');
  T.send(h, M.paste);
  eq(T.text(h), 'ABCDEFG');
  T.send(h, 0x142, 0, 0x00020000);
  T.send(h, M.clear);
  eq(T.text(h), 'CDEFG');
  eq(T.send(combo(T, 3, 7, 'a'), 0x142, 0, 0), -1, 'no edit to select in');
});

both('text set in a combo puts the caret at its start', (T) => {
  const h = combo(T, 2, 6);
  T.send(h, M.setText, 0, T.s('ABCDEFG'));
  T.send(h, 0x142, 0, 0x00070007);
  T.sent = [];
  T.send(h, M.setText, 0, T.s('AB'));
  eq(T.send(h, 0x140), 0);
  same(T.codes(6), [], 'the user edited nothing');
  T.send(h, 0x142, 0, 0xffffffff & 0x00020002);
  T.send(T.wm.win(h).cb.edit.hwnd, M.char, 8, 0);
  eq(T.text(h), 'A');
});

both('CB_RESETCONTENT empties and redraws the edit', (T) => {
  const h = combo(T, 2, 6, 'one');
  T.send(h, 0x14e, 0);
  const edit = T.wm.win(h).cb.edit;
  T.call('UpdateWindow', edit.hwnd);
  let painted = 0;
  const old = edit.wndProc;
  edit.wndProc = T.proc((a, msg, wp, lp) => {
    if (msg === 0xf) painted++;
    return T.call('CallWindowProcA', old, a, msg, wp, lp);
  });
  eq(T.send(h, 0x14b), 0);
  eq(T.text(h), '');
  eq(edit.text, '');
  assert.ok(painted > 0);
});

// ---- list boxes ----------------------------------------------------------------
const list = (T, style, n, o) => {
  const h = T.child('ListBox', style, 8, '', o);
  for (let i = 0; i < n; i++) T.send(h, 0x180, 0, T.s(`row ${i}`));
  return h;
};

both('LB_SETSEL sets one row or all of a multiple list', (T) => {
  for (const style of [8, 0x800]) {
    const h = list(T, style, 4);
    assert.notStrictEqual(T.send(h, 0x185, 1, 1), -1);
    T.send(h, 0x185, 1, 3);
    same(
      [0, 1, 2, 3].map((i) => T.send(h, 0x187, i) > 0),
      [false, true, false, true]
    );
    eq(T.send(h, 0x190), 2);
    const p = T.buf(16);
    eq(T.send(h, 0x191, 4, p), 2);
    same(T.ints(p, 2), [1, 3]);
    eq(T.send(h, 0x191, 1, p), 1, 'no more than asked for');
    T.send(h, 0x185, 0, 1);
    eq(T.send(h, 0x190), 1);
    T.send(h, 0x185, 1, -1);
    eq(T.send(h, 0x190), 4);
    T.send(h, 0x185, 0, -1);
    eq(T.send(h, 0x190), 0);
    eq(T.send(h, 0x188), 0, 'LB_GETCURSEL with none chosen');
    eq(T.send(h, 0x185, 1, 9), -1);
    eq(T.send(h, 0x187, 9), -1);
  }
});

both('multiple-selection calls fail on a single list', (T) => {
  const h = list(T, 0, 6);
  T.send(h, 0x186, 2);
  eq(T.send(h, 0x185, 1, 4), -1);
  eq(T.send(h, 0x185, 0, -1), -1);
  eq(T.send(h, 0x188), 2, 'the choice stays');
  eq(T.send(h, 0x190), -1);
  eq(T.send(h, 0x191, 4, T.buf(16)), -1);
  eq(T.send(h, 0x19b, 1, 0x30001), -1);
  eq(T.send(h, 0x183, 1, 3), -1);
  assert.ok(T.send(h, 0x187, 2) > 0);
  eq(T.send(h, 0x187, 3), 0);
  eq(T.send(h, 0x187, 99), -1);
});

both('ranges, caret and choices of a multiple list', (T) => {
  const h = list(T, 8, 6);
  const on = () => [0, 1, 2, 3, 4, 5].filter((i) => T.send(h, 0x187, i) > 0);
  T.send(h, 0x19b, 1, 0x00030001);
  same(on(), [1, 2, 3]);
  T.send(h, 0x19b, 0, 0x00020002);
  same(on(), [1, 3]);
  T.send(h, 0x183, 4, 5);
  same(on(), [1, 3, 4, 5]);
  T.send(h, 0x183, 4, 3);
  same(on(), [1, 5]);
  eq(T.send(h, 0x186, 2), -1, 'LB_SETCURSEL is for single lists');
  same(on(), [1, 5]);
  eq(T.send(h, 0x19e, 4), 0);
  eq(T.send(h, 0x19f), 4);
  eq(T.send(h, 0x188), 4);
  eq(T.send(h, 0x19e, 44), -1);
  T.send(h, 0x182, 0);
  same(on(), [0, 4], 'the choice goes with its row');
  eq(T.send(h, 0x19f), 3);
});

both('the mouse chooses in multiple and extended lists', (T) => {
  const at = (h, i, wp = 1) => {
    const y = i * T.send(h, 0x1a1) + 2;
    T.send(h, M.lButtonDown, wp, (y << 16) | 4);
    T.send(h, M.lButtonUp, 0, (y << 16) | 4);
  };
  const on = (h) => [0, 1, 2, 3, 4].filter((i) => T.send(h, 0x187, i) > 0);
  const multi = list(T, 9, 5);
  at(multi, 1);
  at(multi, 3);
  same(on(multi), [1, 3]);
  at(multi, 1);
  same(on(multi), [3]);
  same(
    T.codes(8).filter((c) => c === 1),
    [1, 1, 1]
  );
  const ext = list(T, 0x801, 5);
  at(ext, 1);
  at(ext, 3);
  same(on(ext), [3]);
  at(ext, 1, 1 | 8);
  same(on(ext), [1, 3], 'Ctrl adds');
  at(ext, 3, 1 | 4);
  same(on(ext), [1, 2, 3], 'Shift takes the range');
});

both('list box rows out of range, and lengths without strings', (T) => {
  const h = list(T, 0, 2);
  eq(T.send(h, 0x181, 9, T.s('x')), -1);
  eq(T.send(h, 0x18b), 2);
  eq(T.send(h, 0x181, -1, T.s('last')), 2);
  eq(T.send(h, 0x182, 9), -1);
  const own = T.child('ListBox', 0x10, 9);
  T.send(own, 0x180, 0, 0x55);
  T.send(own, 0x180, 0, 0x66);
  eq(T.send(own, 0x18a, 0), 4, 'the size of a DWORD');
  eq(T.send(own, 0x18a, 5), -1);
  eq(T.send(own, 0x18f, -1, 0x66), 1, 'found by its value');
});

both('the top row of a list box stays in the scroll range', (T) => {
  const h = list(T, 0, 20);
  const w = T.wm.win(h);
  const fits = Math.floor((w.cl.b - w.cl.t) / T.send(h, 0x1a1));
  assert.notStrictEqual(T.send(h, 0x197, 3), -1);
  eq(T.send(h, 0x18e), 3);
  T.send(h, 0x197, 19);
  eq(T.send(h, 0x18e), 20 - fits);
  eq(T.send(h, 0x197, 77), -1);
  for (let i = 0; i < 4; i++) T.send(h, 0x182, 15);
  eq(T.send(h, 0x18e), 16 - fits);
});

// ---- edits ------------------------------------------------------------------------
const edit = (T, style, text, id = 22) => {
  const h = T.child('Edit', style, id, '', { h: 60 });
  if (text !== undefined) T.send(h, M.setText, 0, T.s(text));
  T.sent = [];
  return h;
};

both('ES_NUMBER stops typed characters only', (T) => {
  const h = edit(T, 0x2000, '-12.5');
  eq(T.text(h), '-12.5');
  T.send(h, 0xb1, 0, -1);
  T.send(h, 0xc2, 0, T.s('0x1F'));
  eq(T.text(h), '0x1F');
  for (const c of 'a7.') T.send(h, M.char, c.charCodeAt(0));
  eq(T.text(h), '0x1F7');
  T.send(h, 0xb1, 0, -1);
  T.send(h, M.cut);
  T.send(h, M.paste);
  eq(T.text(h), '0x1F7', 'pasting is not stopped');
});

both('ES_UPPERCASE and ES_LOWERCASE keep to the code page', (T) => {
  const bytes = (h) => {
    const b = T.buf(16);
    const n = T.send(h, M.getText, 16, b);
    return [...T.m.read(b, n)];
  };
  same(bytes(edit(T, 8, 'a\xdf\xb5\xe4\xff')), [0x41, 0xdf, 0xb5, 0xc4, 0x9f]);
  same(bytes(edit(T, 0x10, 'A\xc4\x9f')), [0x61, 0xe4, 0xff]);
  const h = edit(T, 8, '');
  T.send(h, M.char, 0xfc);
  same(bytes(h), [0xdc]);
});

both('EM_LINELENGTH, EM_LINEFROMCHAR, EM_LINEINDEX and EM_GETLINE', (T) => {
  const one = edit(T, 0, 'hello');
  same(
    [0, 3, 5, 6, 99].map((i) => T.send(one, 0xc1, i)),
    [5, 5, 5, 0, 0]
  );
  const line = (h, i, size) => {
    const b = T.buf(16);
    T.m.w16(b, size);
    const n = T.send(h, 0xc4, i, b);
    eq(T.m.r8(b + Math.max(n, 2)), 0xcc, 'no NUL after the line');
    return String.fromCharCode(...T.m.read(b, n));
  };
  eq(line(one, 7, 16), 'hello', 'a one-line edit ignores the number');
  eq(line(one, 0, 3), 'hel');
  const h = edit(T, 4, 'abcd\r\nef\r\n\r\nxyz');
  same(
    [0, 4, 6, 10, 15, 16].map((i) => T.send(h, 0xc1, i)),
    [4, 4, 2, 0, 3, 0]
  );
  T.send(h, 0xb1, 3, 7);
  eq(T.send(h, 0xc1, -1), 4, 'three before and one after');
  eq(T.send(h, 0xc9, -1), 0, 'where the selection begins');
  eq(T.send(h, 0xbb, -1), 6, 'the line of the caret');
  T.send(h, 0xb1, 7, 7);
  eq(T.send(h, 0xc9, -1), 1);
  same(
    [0, 1, 2, 3, 4].map((i) => T.send(h, 0xbb, i)),
    [0, 6, 10, 12, -1]
  );
  same(
    [0, 6, 10, 12].map((i) => T.send(h, 0xc9, i)),
    [0, 1, 2, 3]
  );
  same([line(h, 1, 16), line(h, 0, 2)], ['ef', 'ab']);
  eq(T.send(h, 0xc4, 9, T.words(16)), 0);
});

both('WM_SETTEXT notifies for a one-line edit, not a many-line one', (T) => {
  const one = edit(T, 0);
  T.send(one, M.setText, 0, T.s('a'));
  same(T.codes(22), [0x400, 0x300]);
  const many = edit(T, 4);
  T.send(many, M.setText, 0, T.s('a'));
  same(T.codes(22), []);
  T.send(many, 0xc2, 0, T.s('b'));
  same(T.codes(22), [0x400, 0x300]);
});

both('WM_CUT and WM_CLEAR with nothing selected change nothing', (T) => {
  const h = edit(T, 0, 'abc');
  T.send(h, 0xb1, 2, 2);
  T.sent = [];
  T.send(h, M.cut);
  T.send(h, M.clear);
  same(T.codes(22), []);
  eq(T.text(h), 'abc');
  eq(T.send(h, 0xb8), 0, 'not modified');
});

both('a one-line edit holds no line break after a paste', (T) => {
  const many = edit(T, 4, 'X\r\nY');
  T.send(many, 0xb1, 0, -1);
  T.send(many, M.copy);
  const h = edit(T, 0, '');
  T.send(h, M.paste);
  eq(T.text(h), 'X Y');
  const to = edit(T, 4, '');
  T.send(to, M.paste);
  eq(T.text(to), 'X\r\nY');
});

/** Hand text to a rich edit through EM_STREAMIN. */
const stream = (T, h, text, flags) => {
  let left = text;
  const cb = T.proc((cookie, buf, n, got) => {
    for (let i = 0; i < left.length; i++) T.m.w8(buf + i, left.charCodeAt(i));
    T.m.w32(got, left.length);
    left = '';
    return 0;
  });
  return T.send(h, 0x449, flags, T.words(0, 0, cb));
};

both('EM_STREAMIN puts pieces one after another with their colours', (T) => {
  const h = T.child('RichEdit20A', 4, 24);
  T.send(h, M.setText, 0, T.s('ab'));
  T.send(h, 0xb1, 2, 2);
  stream(T, h, 'first ', 1 | 0x8000);
  stream(
    T,
    h,
    '{\\rtf1{\\colortbl;\\red255\\green0\\blue0;}\\cf1 RED\\par}',
    2 | 0x8000
  );
  stream(T, h, 'end', 1 | 0x8000);
  eq(T.text(h), 'abfirst REDend');
  const { colors } = T.wm.win(h).ed;
  eq(colors.length, 14);
  same(colors.map((c) => (c === 255 ? 'r' : '.')).join(''), '........rrr...');
});

both('a rich edit tells of changes the event mask asks for', (T) => {
  const h = T.child('RichEdit20A', 4, 24);
  T.sent = [];
  T.send(h, 0xc2, 0, T.s('a'));
  same(T.codes(24), [0x400], 'ENM_NONE to start with');
  eq(T.send(h, 0x445, 0, 1), 0);
  eq(T.send(h, 0x43b), 1);
  T.send(h, 0xc2, 0, T.s('b'));
  same(T.codes(24), [0x400, 0x300]);
  eq(T.send(h, 0x445, 0, 0), 1, 'the mask before');
  const first = T.child('RICHEDIT', 4, 25);
  T.sent = [];
  T.send(first, 0xc2, 0, T.s('a'));
  same(T.codes(25), [], 'version 1.0 asks for EN_UPDATE too');
  T.send(first, 0x445, 0, 3);
  T.send(first, 0xc2, 0, T.s('a'));
  same(T.codes(25), [0x400, 0x300]);
});

// ---- list views ----------------------------------------------------------------
const view = (T, style, n, cols = []) => {
  const h = T.child('SysListView32', 1 | style, 40);
  cols.forEach((c, i) =>
    T.send(h, 0x101b, i, T.words(6, 0, 40, T.s(c), 0, 0, 0, 0))
  );
  for (let i = 0; i < n; i++) {
    T.send(h, 0x1007, 0, T.words(1, i, 0, 0, 0, T.s(`a${i}`), 0, 0, 0));
    for (let c = 1; c < cols.length; c++) setCell(T, h, i, c, `${cols[c]}${i}`);
  }
  return h;
};
const setCell = (T, h, i, sub, text) =>
  T.send(h, 0x102e, i, T.words(1, i, sub, 0, 0, T.s(text), 0, 0, 0));
const getCell = (T, h, i, sub) => {
  const b = T.buf(32, 0);
  T.send(h, 0x102d, i, T.words(1, i, sub, 0, 0, b, 32, 0, 0));
  return T.host.str(b);
};
const pick = (T, h, i, on = 2) =>
  T.send(h, 0x102b, i, T.words(8, 0, 0, on, 2, 0, 0, 0, 0));

both('a single-selection list view keeps one row chosen', (T) => {
  const h = view(T, 4, 8);
  pick(T, h, 2);
  pick(T, h, 5);
  eq(T.send(h, 0x1032), 1);
  eq(T.send(h, 0x100c, -1, 2), 5);
  const many = view(T, 0, 8);
  pick(T, many, 2);
  pick(T, many, 5);
  eq(T.send(many, 0x1032), 2);
});

both('LVM_GETNEXTITEM follows its direction', (T) => {
  const h = view(T, 0, 8);
  pick(T, h, 2);
  pick(T, h, 5);
  const next = (i, flags) => T.send(h, 0x100c, i, flags);
  eq(next(-1, 0), 0);
  eq(next(5, 0), 6);
  eq(next(5, 0x100), 4);
  eq(next(5, 0x200), 6);
  eq(next(5, 0x102), 2);
  eq(next(2, 0x202), 5);
  eq(next(0, 0x100), -1);
  eq(next(7, 0x200), -1);
  eq(next(5, 2), -1);
  same([next(5, 0x400), next(5, 0x800)], [-1, -1], 'rows have no neighbours');
});

both('columns take their cells with them', (T) => {
  const h = view(T, 0, 2, ['A', 'B', 'C']);
  same([getCell(T, h, 0, 1), getCell(T, h, 0, 2)], ['B0', 'C0']);
  eq(T.send(h, 0x101c, 1), 1);
  same([getCell(T, h, 0, 1), getCell(T, h, 1, 1)], ['C0', 'C1']);
  T.send(h, 0x101b, 1, T.words(6, 0, 40, T.s('N'), 0, 0, 0, 0));
  same([getCell(T, h, 0, 1), getCell(T, h, 0, 2)], ['', 'C0']);
  eq(T.send(h, 0x101c, 9), 0);
});

both('a list view obeys each scroll code', (T) => {
  const h = view(T, 0, 40);
  const page = T.send(h, 0x1028);
  const top = (code) => {
    T.send(h, M.vscroll, code);
    return T.send(h, 0x1027);
  };
  eq(top(1), 1);
  eq(top(3), 1 + page);
  eq(top(8), 1 + page, 'SB_ENDSCROLL moves nothing');
  eq(top(2), 1);
  eq(top(0), 0);
  eq(top(5 | (12 << 16)), 12);
  eq(top(7), 40 - page);
  eq(top(6), 0);
});

both('LVM_SUBITEMHITTEST names the cell or -1', (T) => {
  const h = view(T, 0, 3, ['A', 'B']);
  const rc = T.buf(16);
  T.m.w32(rc, 0);
  T.send(h, 0x100e, 1, rc);
  const y = T.m.r32(rc + 4) + 2;
  const p = T.words(50, y, 0, 0, 0);
  eq(T.send(h, 0x1039, 0, p), 1);
  same(T.ints(p + 12, 2), [1, 1]);
  assert.ok(T.m.r32(p + 8) & 0xe, 'on the item');
  const below = T.words(50, 99, 0, 0, 0);
  eq(T.send(h, 0x1039, 0, below), -1);
  eq(T.m.r32(below + 12), -1);
});

// ---- device contexts -----------------------------------------------------------
both('ExtSelectClipRgn combines a region with the clip', (T) => {
  const dc = T.gdi('CreateCompatibleDC', 0);
  const bmp = T.gdi('CreateBitmap', 100, 100, 1, 32, 0);
  T.gdi('SelectObject', dc, bmp);
  const rgn = (...r) => T.gdi('CreateRectRgn', ...r);
  const a = rgn(10, 10, 30, 30);
  const b = rgn(20, 10, 40, 30);
  const inside = (x) => {
    T.gdi('SetPixel', dc, x, 15, 0);
    T.gdi('SetPixel', dc, x, 15, 0xffffff);
    return T.gdi('GetPixel', dc, x, 15) === 0xffffff;
  };
  /** Which of four strips drawing reaches: outside, a only, both, b only. */
  const strips = () => {
    const s = [5, 15, 25, 35].map((x) => (inside(x) ? '1' : '0')).join('');
    T.gdi('SelectClipRgn', dc, 0);
    for (const x of [5, 15, 25, 35]) T.gdi('SetPixel', dc, x, 15, 0);
    return s;
  };
  const mode = (first, second, how) => {
    if (first) T.gdi('SelectClipRgn', dc, first);
    const kind = T.gdi('ExtSelectClipRgn', dc, second, how);
    return [kind > 0, strips()];
  };
  eq(T.gdi('SelectClipRgn', dc, a), 2);
  T.gdi('SelectClipRgn', dc, 0);
  same(mode(a, b, 1), [true, '0010']);
  same(mode(a, b, 2), [true, '0111']);
  same(mode(a, b, 3), [true, '0101']);
  same(mode(a, b, 4), [true, '0100']);
  same(mode(a, b, 5), [true, '0011']);
  same(mode(0, b, 1), [true, '0011'], 'no clip yet');
  same(mode(0, b, 2), [true, '1111']);
  same(mode(0, b, 3), [true, '1100']);
  same(mode(0, b, 4), [true, '1100']);
  T.gdi('SelectClipRgn', dc, a);
  eq(T.gdi('ExtSelectClipRgn', dc, rgn(50, 50, 60, 60), 1), 1, 'NULLREGION');
  T.gdi('SelectClipRgn', dc, a);
  eq(T.gdi('ExtSelectClipRgn', dc, rgn(50, 50, 60, 60), 2), 3);
  T.gdi('SelectClipRgn', dc, a);
  eq(T.gdi('ExtSelectClipRgn', dc, 0, 2), 0, 'no region only with RGN_COPY');
  eq(strips(), '0110', 'and the clip stays');
  T.gdi('SelectClipRgn', dc, a);
  eq(T.gdi('ExtSelectClipRgn', dc, 0, 5), 2);
  eq(strips(), '1111');
});

both('viewport calls move the origin and convert points', (T) => {
  const dc = T.gdi('CreateCompatibleDC', 0);
  const p = T.buf(16);
  assert.ok(T.gdi('SetViewportOrgEx', dc, 10, 20, 0));
  assert.ok(T.gdi('GetViewportOrgEx', dc, p));
  same(T.ints(p, 2), [10, 20]);
  assert.ok(T.gdi('OffsetViewportOrgEx', dc, 5, -5, p));
  same(T.ints(p, 2), [10, 20], 'the origin before');
  T.gdi('GetViewportOrgEx', dc, p);
  same(T.ints(p, 2), [15, 15]);
  const pts = T.words(1, 2, -3, 4);
  assert.ok(T.gdi('LPtoDP', dc, pts, 2));
  same(T.ints(pts, 4), [16, 17, 12, 19]);
  assert.ok(T.gdi('DPtoLP', dc, pts, 2));
  same(T.ints(pts, 4), [1, 2, -3, 4]);
  assert.ok(T.gdi('OffsetWindowOrgEx', dc, 1, 2, p));
  same(T.ints(p, 2), [0, 0]);
  T.gdi('LPtoDP', dc, pts, 1);
  same(T.ints(pts, 2), [15, 15]);
  T.gdi('SetMapMode', dc, 8);
  T.gdi('SetWindowExtEx', dc, 100, 100, 0);
  T.gdi('SetViewportExtEx', dc, 200, 50, 0);
  T.gdi('GetViewportExtEx', dc, p);
  same(T.ints(p, 2), [200, 50]);
  T.gdi('ScaleViewportExtEx', dc, 1, 2, 2, 1, p);
  same(T.ints(p, 2), [200, 50]);
  T.gdi('GetViewportExtEx', dc, p);
  same(T.ints(p, 2), [100, 100]);
  T.gdi('ScaleWindowExtEx', dc, 3, 1, 1, 2, 0);
  T.gdi('GetWindowExtEx', dc, p);
  same(T.ints(p, 2), [300, 50]);
  eq(T.gdi('LPtoDP', 0x7654321, pts, 1), 0, 'not a device context');
});

both('GetObjectType knows a memory device context', (T) => {
  eq(T.gdi('GetObjectType', T.gdi('CreateCompatibleDC', 0)), 10);
  eq(T.gdi('GetObjectType', T.call('GetDC', T.parent)), 3);
  eq(T.gdi('GetObjectType', T.gdi('CreateRectRgn', 0, 0, 1, 1)), 8);
});

onlyRuntime('SetDIBitsToDevice sets the scan lines given', (T) => {
  const dc = T.gdi('CreateCompatibleDC', 0);
  T.gdi('SelectObject', dc, T.gdi('CreateBitmap', 4, 4, 1, 32, 0));
  const draw = (height, start, lines) => {
    for (let y = 0; y < 4; y++) T.gdi('SetPixel', dc, 0, y, 0);
    const info = T.words(40, 1, height, 0x200001, 0, 0, 0, 0, 0, 0);
    const bits = T.words(...Array.from({ length: lines }, () => 0xff0000));
    const n = T.call(
      'gdi32.dll!SetDIBitsToDevice',
      ...[dc, 0, 0, 1, 4, 0, 0, start, lines, bits, info, 0]
    );
    const rows = [0, 1, 2, 3].map((y) => (T.gdi('GetPixel', dc, 0, y) ? 1 : 0));
    return [n, rows.join('')];
  };
  same(draw(4, 0, 4), [4, '1111']);
  same(draw(4, 2, 2), [2, '1100'], 'rows count from the bottom');
  same(draw(4, 0, 1), [1, '0001']);
  same(draw(-4, 0, 1), [1, '1000'], 'a top-down bitmap');
});

// ---- small calls -------------------------------------------------------------------
both('SubtractRect gives the box of what is left', (T) => {
  const out = T.buf(16);
  const sub = (a, b) => {
    const r = T.call('SubtractRect', out, T.words(...a), T.words(...b));
    return [!!r, T.ints(out, 4)];
  };
  same(sub([10, 10, 100, 100], [50, 10, 150, 150]), [true, [10, 10, 50, 100]]);
  same(sub([0, 0, 100, 100], [20, 20, 40, 40]), [true, [0, 0, 100, 100]]);
  same(sub([0, 0, 10, 10], [-5, -5, 20, 20]), [false, [0, 0, 0, 0]]);
});

onlyDefault('class extra memory is read back', (T) => {
  const h = T.parent;
  eq(T.call('SetClassLongA', h, 0, 77), 0);
  eq(T.call('SetClassLongA', h, 4, 88), 0);
  same(
    [T.call('GetClassLongA', h, 0), T.call('GetClassLongA', h, 4)],
    [77, 88]
  );
  eq(T.call('GetClassLongA', h, -20), 8);
  eq(T.call('GetClassLongA', h, -18), 0);
  eq(T.call('GetClassLongA', h, -32), T.wm.findClass('P').atom);
  T.call('SetClassLongA', h, -8, 0x1234);
  eq(T.call('GetClassLongA', h, -8), 0x1234);
});

both('IsClipboardFormatAvailable sees what is there', (T) => {
  eq(T.call('IsClipboardFormatAvailable', 1), 0);
  const h = edit(T, 0, 'abc');
  T.send(h, 0xb1, 0, -1);
  T.send(h, M.copy);
  assert.ok(T.call('IsClipboardFormatAvailable', 1));
  eq(T.call('IsClipboardFormatAvailable', 2), 0);
});

both('OEM and ANSI text are converted both ways', (T) => {
  const ansi = 'A\xe4\xf6\xfc\xc4\xd6\xdc\xdf\xb0';
  const oem = 'A\x84\x94\x81\x8e\x99\x9a\xe1\xf8';
  const out = T.buf(16);
  assert.ok(T.call('OemToCharA', T.s(oem), out));
  eq(T.host.str(out), ansi);
  assert.ok(T.call('CharToOemA', T.s(ansi), out));
  eq(T.host.str(out), oem);
  T.m.fill(out, 16, 0xcc);
  T.call('OemToCharBuffA', T.s(oem), out, 3);
  same([...T.m.read(out, 4)], [0x41, 0xe4, 0xf6, 0xcc]);
  T.call('CharToOemBuffA', T.s(ansi), out, 3);
  same([...T.m.read(out, 4)], [0x41, 0x84, 0x94, 0xcc]);
});

onlyDefault('wsprintf stores at most 1,024 bytes and counts them', (T) => {
  const out = T.buf(3000);
  const print = (fmt, ...a) => {
    T.host.cpu.r[4] = T.words(out, T.s(fmt), ...a);
    return T.run(T.host.apis.get('user32.dll!wsprintfA').fn.call(T.host));
  };
  eq(print('%c|', 0xffffffe4), 2);
  eq(T.m.r8(out), 0xe4);
  eq(print('%s', T.s('x'.repeat(2000))), 1023);
  eq(T.m.r8(out + 1023), 0);
  eq(T.m.r8(out + 1024), 0xcc);
});

both('ChildWindowFromPointEx takes client points and its flags', (T) => {
  const at = (x, y, flags = 0) =>
    T.call('ChildWindowFromPointEx', T.parent, x, y, flags);
  const hidden = T.child('Button', 0, 1, '', { x: 30, y: 30, w: 50, h: 20 });
  T.call('ShowWindow', hidden, 0);
  const off = T.child('Button', DISABLED, 2, '', {
    x: 30,
    y: 30,
    w: 50,
    h: 20,
  });
  eq(at(35, 35), hidden);
  eq(at(35, 35, 1), off, 'hidden windows passed over');
  eq(at(35, 35, 3), T.parent, 'disabled ones too');
  eq(at(5, 5), T.parent);
  eq(at(-500, 5), 0, 'outside the parent');
});

onlyRuntime('VkKeyScan gives the key and its shift state', (T) => {
  const scan = (c) => T.call('VkKeyScanA', c.charCodeAt(0)) & 0xffff;
  eq(scan('a'), 0x41);
  eq(scan('A'), 0x141);
  eq(scan('5'), 0x35);
  eq(scan('%'), 0x135);
  eq(scan('.'), 0xbe);
  eq(scan('>'), 0x1be);
  eq(scan('\r'), 0x0d);
  eq(scan(' '), 0x20);
  eq(scan('\xe4'), 0xffff, 'no such key');
  eq(T.call('VkKeyScanW', 0x41) & 0xffff, 0x141);
});

onlyRuntime('ValidateRgn takes only its region away', (T) => {
  const h = T.child('P', 0, 50);
  T.call('ValidateRect', h, 0);
  T.call('InvalidateRect', h, T.words(0, 0, 40, 40), 0);
  T.call('ValidateRgn', h, T.gdi('CreateRectRgn', 0, 0, 40, 10));
  const rc = T.buf(16);
  eq(T.call('GetUpdateRect', h, rc, 0), 1);
  same(T.ints(rc, 4), [0, 10, 40, 40]);
  T.call('ValidateRgn', h, 0);
  eq(T.call('GetUpdateRect', h, rc, 0), 0);
});

onlyRuntime('SendMessageW carries wide window text', (T) => {
  const wide = (s) => {
    const p = T.buf(2 * s.length + 2, 0);
    [...s].forEach((c, i) => T.m.w16(p + 2 * i, c.charCodeAt(0)));
    return p;
  };
  const h = edit(T, 0, '');
  const send = (...a) => T.call('SendMessageW', h, ...a);
  assert.ok(send(M.setText, 0, wide('ab\u20ac')));
  same(
    [...T.text(h)].map((c) => c.charCodeAt(0)),
    [0x61, 0x62, 0x80]
  );
  const out = T.buf(16);
  eq(send(M.getText, 8, out), 3);
  eq(T.host.wstr(out), 'ab\u20ac');
  eq(send(M.getText, 3, out), 2);
  eq(T.host.wstr(out), 'ab');
  eq(send(M.textLength, 0, 0), 3);
});

(async () => {
  let failed = 0;
  for (const [name, runtime, fn] of cases) {
    const label = `${runtime ? 'runtime' : 'default'}: ${name}`;
    let timer;
    const late = new Promise((r, no) => {
      timer = setTimeout(() => no(new Error('still waiting')), 3000);
    });
    try {
      await Promise.race([(async () => fn(kit(runtime)))(), late]);
      console.log(`  ok    ${label}`);
    } catch (e) {
      failed++;
      const where = (/test_win32_controls\.js:\d+/.exec(
        (e.stack || '').split('\n    at ').slice(1).join('\n')
      ) || [''])[0];
      console.log(
        `  FAIL  ${label}: ${String(e.message)
          .replace(/\s*\n\s*/g, ' ')
          .slice(0, 300)} ${where}`
      );
    } finally {
      clearTimeout(timer);
    }
  }
  console.log(`${cases.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
