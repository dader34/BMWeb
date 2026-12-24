#!/usr/bin/env node
// Checks the Scanner screen asks before it changes the car, stops when left, and tells the truth about writes and a lost cable.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../../app/renderer');

// ---- a small page: elements, simple selectors, innerHTML ----

const VOID = new Set(['input', 'br', 'img', 'link']);
const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) =>
      String.fromCodePoint(parseInt(h, 16))
    )
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));

class Text {
  constructor(t) {
    this.textContent = t;
  }
}

/** Whether `el` matches one compound selector such as "button.x:not([disabled])". */
function matches(el, sel) {
  if (/:not\(\[disabled\]\)/.test(sel) && el.disabled) return false;
  const bare = sel.replace(/:not\([^)]*\)/g, '');
  return (bare.match(/[#.]?[\w-]+|\[[^\]]+\]/g) || []).every((p) => {
    if (p[0] === '#') return el.id === p.slice(1);
    if (p[0] === '.') return el.classList.contains(p.slice(1));
    if (p[0] === '[') return el.dataset[p.slice(6, -1)] !== undefined;
    return el.tagName === p.toUpperCase();
  });
}

class El {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.childNodes = [];
    this.parentNode = null;
    this.id = '';
    this.className = '';
    this.style = {};
    this.dataset = {};
    this.disabled = false;
    this.value = '';
    this.listeners = {};
    const all = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      contains: (c) => all().includes(c),
      add: (...c) =>
        (this.className = [...new Set([...all(), ...c])].join(' ')),
      remove: (...c) =>
        (this.className = all()
          .filter((x) => !c.includes(x))
          .join(' ')),
      toggle: (c, on = !all().includes(c)) =>
        on ? this.classList.add(c) : this.classList.remove(c),
    };
  }
  get children() {
    return this.childNodes.filter((c) => c instanceof El);
  }
  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n === this.ownerDocument.body;
  }
  get textContent() {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(t) {
    this.childNodes = [new Text(String(t))];
  }
  set innerHTML(html) {
    for (const c of this.children) c.parentNode = null;
    this.childNodes = [];
    let at = this;
    for (const m of html.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
      if (m[4] !== undefined) {
        if (m[4].trim()) at.childNodes.push(new Text(decode(m[4])));
      } else if (m[1]) at = at.parentNode;
      else {
        const el = new El(this.ownerDocument, m[2]);
        for (const a of m[3].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
          const v = decode(a[2] || '');
          if (a[1] === 'class') el.className = v;
          else if (a[1] === 'id') el.id = v;
          else if (a[1].startsWith('data-')) el.dataset[a[1].slice(5)] = v;
        }
        at.appendChild(el);
        if (!VOID.has(m[2])) at = el;
      }
    }
  }
  appendChild(c) {
    if (c.remove) c.remove();
    c.parentNode = this;
    this.childNodes.push(c);
    return c;
  }
  append(...c) {
    c.forEach((x) => this.appendChild(x));
  }
  prepend(c) {
    c.parentNode = this;
    this.childNodes.unshift(c);
  }
  remove() {
    if (!this.parentNode) return;
    const kids = this.parentNode.childNodes;
    kids.splice(kids.indexOf(this), 1);
    this.parentNode = null;
  }
  all() {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  querySelectorAll(list) {
    return this.all().filter((el) =>
      list.split(',').some((sel) => {
        const parts = sel.trim().split(/\s+/);
        if (parts[0] === ':scope')
          return el.parentNode === this && matches(el, parts[2]);
        if (!matches(el, parts.pop())) return false;
        let up = el.parentNode;
        while (parts.length) {
          while (up && !matches(up, parts[parts.length - 1]))
            up = up.parentNode;
          if (!up) return false;
          parts.pop();
          up = up.parentNode;
        }
        return true;
      })
    );
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  removeEventListener() {}
  setAttribute(k, v) {
    this[k] = v;
  }
  focus() {}
  click() {
    if (!this.disabled && this.onclick)
      this.onclick({ stopPropagation() {}, preventDefault() {}, target: this });
  }
}

/** An event target that can be fired by hand. */
function target() {
  const on = {};
  return {
    addEventListener: (t, fn) => (on[t] ||= new Set()).add(fn),
    removeEventListener: (t, fn) => on[t] && on[t].delete(fn),
    fire(t, e = {}) {
      for (const fn of [...(on[t] || [])]) fn(e);
      return e;
    },
  };
}

// ---- the windows' forms, only the controls the code uses ----

const box = (n, c, k) => ({ n, c, p: { Caption: '' }, k });
const buttons = (names) => names.map((n) => box(n, 'TButton'));
const panels = (names) => names.map((n) => box(n, 'TPanel'));
const form = (n, k) => ({ n, c: n, p: { Caption: n }, k });
const FORMS = {
  TForm98: form('Form98', [
    box('Panel2', 'TPanel', panels(['Panel1', 'PanelLight'])),
    ...buttons(['Button1']),
  ]),
  TForm11: form('Form11', [
    ...panels(['Panel7', 'PanelLogo', 'PanelEditor']),
    ...buttons(['Button1', 'Button10', 'Button2', 'Button3']),
  ]),
  TForm12: form('Form12', [
    ...panels(['PanelEditor']),
    ...buttons(['Button1', 'Button7', 'Button3']),
  ]),
  TForm12BTULF: form('Form12BTULF', [
    ...panels(['P_BT_Name', 'P_BT_Pass', 'P_BT_Mode', 'P_BT_Addr']),
    ...buttons([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => `Button${i}`)),
  ]),
};
FORMS.TForm12BT = { ...FORMS.TForm12BTULF, n: 'Form12BT' };

const FILES = [
  'core/nav-lock.js',
  'screens/webkfp/dialogs.js',
  ...[
    'words',
    'data',
    'algorithm',
    'proc',
    'assets',
    'faults',
    'scan',
    'report',
    'carinfo',
    'reads',
    'vcl',
    'eeprom',
    'bluetooth',
    'tyre',
    'unit',
  ].map((f) => `screens/scanner/scanner-${f}.js`),
  'screens/scanner/scanner.js',
].map((f) => new vm.Script(fs.readFileSync(path.join(ROOT, f), 'utf8'), f));

const hx = (a) =>
  Array.from(a, (b) => b.toString(16).padStart(2, '0')).join(' ');

/**
 * The scanner screen on a fake K+DCAN cable.
 * @param {(sent: string, out: number[]) => number[]|null} answer - null is silence
 */
function page(answer) {
  const sent = [];
  const timers = new Set();
  const win = target();
  const doc = { ...target(), listeners: {} };
  doc.createElement = (t) => new El(doc, t);
  doc.createTextNode = (t) => new Text(t);
  doc.body = new El(doc, 'body');
  doc.documentElement = new El(doc, 'html');
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);
  doc.getElementById = (id) => doc.body.querySelector('#' + id);
  const kept = [];
  const T = { sent, answer, kept, delay: 0, pasoft: null };
  const ctx = {
    console,
    document: doc,
    window: win,
    URL,
    Blob,
    view: doc.body.appendChild(new El(doc, 'div')),
    sbLeft: {},
    lastScreen: null,
    esc: (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`),
    // long waits pass at once
    setTimeout: (f, ms) => {
      const t = setTimeout(() => (timers.delete(t), f()), ms >= 100 ? 0 : ms);
      timers.add(t);
      return t;
    },
    clearTimeout,
    setCrumbs() {},
    setActions: (a) => (T.actions = a),
    showChassis() {},
    showGarage() {},
    showApps: () => (ctx.view.innerHTML = '<div class="apps"></div>'),
    showGarageCar: () => ctx.showApps(),
    garageCarLabel: (c) => c.id,
    garageAddScan: (id, o) => (kept.push([id, o.report]), { id: 1 }),
    webBus: { connected: true },
    webBusRawExchange: async (out) => {
      sent.push(hx(out));
      await new Promise((r) =>
        T.delay ? setTimeout(r, T.delay) : setImmediate(r)
      );
      const r = await T.answer(hx(out), Array.from(out));
      if (!r) throw new Error('no answer from ECU (timeout)');
      return r;
    },
    withBusLock: null,
    pasoftCable: null,
    hfFetchPack: async () => null,
    fflate: null,
  };
  let chain = Promise.resolve();
  ctx.withBusLock = (fn) => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  };
  vm.createContext(ctx);
  for (const f of FILES) f.runInContext(ctx);
  ctx.testForms = FORMS;
  vm.runInContext(
    'SCANNER_FORMS = testForms; _scannerAssets = Promise.resolve(true);',
    ctx
  );
  const get = (expr) => vm.runInContext(expr, ctx);
  return Object.assign(T, {
    ctx,
    win,
    doc,
    get,
    live: get('scannerLive'),
    tick: (ms = 0) => new Promise((r) => setTimeout(r, ms)),
    async until(what, f) {
      for (const end = Date.now() + 60000; Date.now() < end; await T.tick(1))
        if (f()) return;
      assert.fail('never: ' + what);
    },
    tool: (name) =>
      doc.querySelectorAll('.scn-tool').find((b) => b.title === name),
    button: (text) =>
      doc
        .querySelectorAll('.wkfp-btn')
        .filter((b) => b.textContent === text)
        .pop(),
    /** The topmost dialog's text. */
    asked() {
      const d = doc.querySelectorAll('.wkfp-shade').pop();
      return d ? d.textContent : '';
    },
    async press(text) {
      await T.until(`a "${text}" button`, () => T.button(text));
      T.button(text).click();
    },
    status: () => doc.querySelector('#scn-status').textContent,
    row(name) {
      if (doc.querySelector('#scn-grid')) T.tool('Page 1').click();
      return doc
        .querySelectorAll('.scn-row')
        .find(
          (r) =>
            r.querySelector('.scn-name').textContent.replace('*', '') === name
        );
    },
    /** What the browser's Back does: the app may refuse, the address changes anyway. */
    back() {
      if (!get('navRefuse')()) ctx.showApps();
      win.fire('hashchange');
    },
  });
}

const ident = (addr, di = 0x46, sw = 0x41) => [
  addr,
  0x10,
  0xa0,
  0x86,
  0x94,
  0x48,
  0x40,
  0x20,
  0x05,
  di,
  0x13,
  0x31,
  0x04,
  0x19,
  sw,
  0,
];

/** A body module with one fault, cleared by service 05. */
function bodyModule() {
  let faults = 1;
  return (sent, o) => {
    if (o[0] !== 0x00) return null;
    if (sent === '00 04 00') return ident(0);
    if (sent === '00 05 04 00')
      return [0, 9, 0xa0, faults, 0, 0, 0x50, 0x1c, 0];
    if (sent === '00 05 14 00') return [0, 5, 0xa0, 0, 0];
    if (o[2] === 0x05) {
      faults = 0;
      return [0, 4, 0xa0, 0];
    }
    return null;
  };
}
const clears = (t) => t.sent.filter((x) => /^00 .. 05/.test(x));

/** A body module whose EEPROM can be read and written. */
function eepromModule(over = {}) {
  const mem = new Uint8Array(0x400).fill(0x11);
  const wrote = [];
  const answer = (sent, o) => {
    if (o[0] !== 0x00) return null;
    const special = over.answer && over.answer(sent, o, wrote);
    if (special !== undefined && special !== false) return special;
    if (sent === '00 04 00') return ident(0);
    const at =
      o[2] === 6
        ? ((o[4] << 8) | o[5]) - 0x2800
        : ((o[3] << 8) | o[4]) - 0x2800;
    if (o[2] === 6) return [0, 0x14, 0xa0, ...mem.slice(at, at + 16), 0];
    if (o[2] === 7) {
      wrote.push(at);
      mem[at] = o[5];
      return [0, 4, 0xa0, 0];
    }
    return null;
  };
  return { mem, wrote, answer };
}

const found = (addr, di) => ({
  id: { part: '6.944.840', hw: '20', sw: '41', ci: '05', di: di.toString(16) },
  raw: ident(addr, di),
  errors: 0,
  state: 'found',
});

/** Open a unit's window and give back its controls by name. */
async function openUnit(t, name) {
  t.row(name).querySelector('.scn-name').ondblclick();
  await t.until('the unit window', () => t.doc.querySelector('.vcl-layer'));
  await t.tick();
  return (control) =>
    t.doc
      .querySelectorAll('button')
      .filter((b) => b.dataset.name === control)
      .pop();
}

/** The body module's window with its EEPROM read into the editor. */
async function openEeprom(unit) {
  const t = page(unit.answer);
  t.live.results.set('ZKE', found(0, 0x46));
  t.ctx.showScanner({ classic: true });
  const ctl = await openUnit(t, 'ZKE');
  ctl('Button2').click();
  await t.until('the read', () => !ctl('Button2').disabled);
  t.sent.length = 0;
  return { t, ctl };
}

let chain = Promise.resolve();
let failed = 0;
const only = process.argv[2];
const ok = (name, fn) => {
  if (only && !name.includes(only)) return;
  chain = chain.then(async () => {
    try {
      await fn();
      console.log('  ok   ' + name);
    } catch (e) {
      failed++;
      console.error('  FAIL ' + name + '\n' + (e.stack || e));
    }
  });
};

// ---- questions before the car is changed ----

ok('Clear DTC asks; Cancel sends nothing', async () => {
  const t = page(bodyModule());
  t.ctx.showScanner({ classic: true });
  t.tool('Clear DTC').click();
  await t.until('the question', () => /every unit/.test(t.asked()));
  await t.press('Cancel');
  await t.tick(20);
  assert.deepStrictEqual(t.sent, []);
  assert.strictEqual(t.live.running, false);
  t.tool('Clear DTC').click();
  await t.press('Clear');
  await t.until('the end', () => /finished/.test(t.status()));
  assert.ok(clears(t).length, 'Clear clears');
});

ok(
  'the Errors window asks; Cancel clears nothing; it clears as Clear DTC does',
  async () => {
    // a gearbox that answers KWP2000 at its DS2 address, not at its usual one
    const gearbox = () => {
      let faults = 1;
      return (sent, o) => {
        if (o[0] !== 0xb8 || o[1] !== 0x32) return null;
        if (o[4] === 0x1a)
          return [
            ...[0xb8, 0xf1, 0x32, 0x1f, 0x5a, 0x80, 0, 0, 7, 0x56, 0x13, 0x82],
            ...[0, 0, 5, 0x50, 0x32, 0x4d, 0x20, 5, 1, 0x27],
            ...new Array(14).fill(0),
          ];
        if (o[4] === 0x18)
          return faults
            ? [0xb8, 0xf1, 0x32, 5, 0x58, 1, 0x12, 0x34, 0x41, 0]
            : [0xb8, 0xf1, 0x32, 2, 0x58, 0, 0];
        if (o[4] === 0x14) {
          faults = 0;
          return [0xb8, 0xf1, 0x32, 3, 0x54, 0xff, 0xff, 0];
        }
        return null;
      };
    };
    const clearing = (t) =>
      t.sent.filter((x) => /^b8 .. .. .. (14|31)/.test(x));
    const main = page(gearbox());
    main.ctx.showScanner({ classic: true });
    main.tool('Clear DTC').click();
    await main.press('Clear');
    await main.until('the end', () => /finished/.test(main.status()));
    const wanted = clearing(main);
    assert.ok(wanted.length && wanted.every((x) => x.startsWith('b8 32')));

    const t = page(gearbox());
    t.ctx.showScanner({ classic: true });
    t.tool('Scan!').click();
    await t.until('the end', () => /finished/.test(t.status()));
    t.row('EGS').querySelector('.scn-err').ondblclick();
    await t.until('the list', () => /1234/.test(t.asked()));
    t.sent.length = 0;
    await t.press('Clear errors');
    await t.until('the question', () => /fault memory of EGS/.test(t.asked()));
    await t.press('Cancel');
    await t.tick(20);
    assert.deepStrictEqual(clearing(t), []);
    await t.press('Clear errors');
    await t.press('Clear');
    await t.until('the empty list', () => /no errors/.test(t.asked()));
    assert.deepStrictEqual(clearing(t), wanted);
  }
);

ok('the clear question opens over the unit window it came from', async () => {
  const t = page(bodyModule());
  t.live.results.set('ZKE', { ...found(0, 0x46), errors: 1 });
  t.ctx.showScanner({ classic: true });
  const ctl = await openUnit(t, 'ZKE');
  ctl('Button10').click();
  await t.until('the list', () => /\[ 080 \]/.test(t.asked()));
  await t.press('Clear errors');
  await t.until('the question', () => t.button('Clear'));
  let up = t.button('Clear');
  while (up && !up.classList.contains('vcl-layer')) up = up.parentNode;
  assert.ok(up, 'the question is in the unit window, not behind it');
});

ok('the Errors window lists a DS2 engine unit', async () => {
  const lists = {
    '04 00': [2],
    '04 01': [2, 0x0a, 0x41, 0, 0],
    '04 02': [2, 0x2b, 0x01, 0, 0],
  };
  const t = page((sent, o) => {
    if (o[0] !== 0x12) return null;
    if (o[2] === 0) return ident(0x12, 0x31);
    const a = lists[hx(o.slice(2))];
    return a ? [0x12, a.length + 4, 0xa0, ...a, 0] : null;
  });
  t.ctx.showScanner({ classic: true });
  t.tool('Scan!').click();
  await t.until('the end', () => /finished/.test(t.status()));
  t.row('DME').querySelector('.scn-err').ondblclick();
  await t.until('the list', () => /0A \[ 010 \].*2B \[ 043 \]/.test(t.asked()));
  assert.doesNotMatch(t.asked(), /unknown/);
});

ok('Bluetooth pairing asks; Cancel sends nothing', async () => {
  for (const di of [0x15, 0x10]) {
    const t = page(() => null);
    const words = [];
    t.ctx.webBus.connected = false;
    t.ctx.pasoftCable = {
      connected: true,
      run: (fn) =>
        fn({
          transfer: async (w, addr) => {
            words.push(w);
            return {
              status: 'ok',
              reply: Uint8Array.from([addr, 6, 0xa0, 0, 1, 0]),
            };
          },
        }),
    };
    t.live.results.set('TEL', found(0xc8, di));
    t.ctx.showScanner({ classic: true });
    const ctl = await openUnit(t, 'TEL');
    ctl('Button3').click();
    await t.until('the settings', () => ctl('Button7') && words.length > 2);
    await t.tick(20);
    words.length = 0;
    ctl('Button7').click();
    await t.until('the question', () => /pairing/.test(t.asked()));
    await t.press('Cancel');
    await t.tick(20);
    assert.deepStrictEqual(words, []);
    ctl('Button7').click();
    await t.press('Write');
    await t.until('the pairing command', () => words.length);
  }
});

// ---- runs ----

const everyUnit = (sent, o) =>
  o[0] === 0xb8
    ? null
    : o[2] === 0
      ? ident(o[0])
      : o[2] === 4
        ? [o[0], 5, 0xa0, 1, 0]
        : [o[0], 4, 0xa0, 0];

ok('a scan and a clear stop when the screen is left', async () => {
  for (const what of ['Scan!', 'Clear DTC']) {
    const t = page(everyUnit);
    t.ctx.showScanner({ classic: true });
    t.tool(what).click();
    if (what === 'Clear DTC') await t.press('Clear');
    await t.until('some telegrams', () => t.sent.length > 5);
    t.ctx.showApps();
    const unit = t.sent[t.sent.length - 1].slice(0, 2);
    await t.until('the run ends', () => !t.live.running);
    const later = t.sent.slice(6).map((x) => x.slice(0, 2));
    assert.ok(
      later.slice(later.lastIndexOf(unit) + 1).length === 0,
      `${what}: no other unit is asked after leaving`
    );
    const n = t.sent.length;
    await t.tick(30);
    assert.strictEqual(t.sent.length, n);
  }
});

ok('a stopped run leaves the next run alone', async () => {
  const t = page(everyUnit);
  t.delay = 5;
  t.ctx.showScanner({ classic: true });
  t.tool('Scan!').click();
  await t.until('a telegram', () => t.sent.length);
  t.tool('Stop').click();
  t.tool('Clear DTC').click();
  await t.press('Clear');
  await t.tick(60);
  assert.strictEqual(t.live.running, true);
  assert.strictEqual(t.tool('Stop').disabled, false);
  assert.strictEqual(t.tool('Scan!').disabled, true);
  assert.match(t.status(), /^Clear DTC/);
  t.tool('Stop').click();
});

ok('a stopped run says nothing after a shorter run has finished', async () => {
  let release;
  const held = new Promise((r) => (release = r));
  const t = page(everyUnit);
  t.ctx.showScanner({ classic: true });
  // the scan is stopped while its first unit has not answered
  t.ctx.scannerIdentify = () => held.then(() => null);
  t.tool('Scan!').click();
  await t.tick(5);
  t.tool('Stop').click();
  t.ctx.scannerReadCarInfo = async () => ({ ike: null, lcm: null });
  t.tool('Car ident').click();
  await t.press('Continue >');
  await t.until('the short run', () => /neither the IKE/.test(t.status()));
  release();
  await t.tick(20);
  assert.match(t.status(), /neither the IKE/);
  assert.strictEqual(t.live.log, '');
});

ok("one Garage car's results never show for another", async () => {
  const t = page((s, o) => (o[0] === 0 ? bodyModule()(s, o) : null));
  t.ctx.showScanner({ car: { id: 'A', chassis: 'E46' } });
  t.tool('Scan!').click();
  await t.until('the end', () => /Garage against A/.test(t.status()));
  assert.ok(t.row('ZKE').querySelector('.scn-id').textContent);
  assert.ok(t.live.log);
  t.ctx.showScanner({ car: { id: 'A', chassis: 'E46' } });
  assert.ok(t.row('ZKE').querySelector('.scn-id').textContent, 'kept for A');
  t.ctx.showScanner({ car: { id: 'B', chassis: 'E39' } });
  assert.strictEqual(t.row('ZKE').querySelector('.scn-id').textContent, '');
  assert.strictEqual(t.live.log, '');
});

ok(
  "a run still ending for one car leaves another car's page alone",
  async () => {
    const t = page(everyUnit);
    t.delay = 3;
    t.ctx.showScanner({ car: { id: 'A', chassis: 'E46' } });
    t.tool('Scan!').click();
    await t.until('some units', () => t.live.results.size > 2);
    t.ctx.showScanner({ car: { id: 'B', chassis: 'E39' } });
    await t.until("A's part is kept", () => t.kept.length);
    await t.tick(20);
    assert.deepStrictEqual(
      t.kept.map((k) => k[0]),
      ['A']
    );
    assert.strictEqual(t.live.results.size, 0);
    assert.strictEqual(t.live.log, '');
  }
);

// ---- a lost cable ----

ok('a lost cable is reported as lost, not as a finished scan', async () => {
  const t = page(null);
  t.answer = (sent, o) => {
    if (!t.ctx.webBus.connected) throw new Error('no cable connected');
    if (o[0] !== 0x12 && o[0] !== 0x44) return null;
    if (o[0] === 0x44 && o[2] === 0x04) t.ctx.webBus.connected = false;
    return everyUnit(sent, o);
  };
  t.ctx.showScanner({ car: { id: 'A', chassis: 'E46' } });
  t.tool('Scan!').click();
  await t.until('the end', () => !t.live.running && t.kept.length);
  await t.tick(20);
  assert.match(t.status(), /connection.*lost/i);
  assert.doesNotMatch(t.status(), /finished/);
  assert.match(t.status(), /2 unit/);
  assert.strictEqual(t.kept[0][1].modules.length, 1);
  // units never asked are not filed as silent
  assert.ok(t.kept[0][1].silent.length < 5, `${t.kept[0][1].silent.length}`);
  assert.ok(![...t.live.results.values()].some((r) => r.state === 'asking'));
});

ok('a PA Soft cable that fails mid-scan is reported as lost', async () => {
  for (const what of ['Scan!', 'Clear DTC']) {
    const t = page(() => null);
    let n = 0;
    t.ctx.webBus.connected = false;
    t.ctx.pasoftCable = {
      connected: true,
      run: async (fn) => {
        if (++n > 2)
          throw Object.assign(new Error('The device was disconnected.'), {
            name: 'NetworkError',
          });
        return fn({
          identifyDs2: async () => ({ status: 'error' }),
          identifyKwp: async () => ({ status: 'error' }),
        });
      },
    };
    t.ctx.showScanner({ classic: true });
    t.tool(what).click();
    if (what === 'Clear DTC') await t.press('Clear');
    await t.until('the end', () => n > 2 && !t.live.running);
    assert.match(t.status(), /connection.*lost/i);
  }
});

// ---- the EEPROM window ----

ok(
  'a write that finds another unit is refused before the first byte',
  async () => {
    let di = 0x46;
    const unit = eepromModule({
      answer: (sent) => (sent === '00 04 00' ? di && ident(0, di) : undefined),
    });
    const { t, ctl } = await openEeprom(unit);
    for (const [now, says] of [
      [0x45, /not the ZKE that was scanned/],
      [null, /did not answer/],
    ]) {
      di = now;
      ctl('Button3').click();
      await t.press('Write');
      await t.until('the refusal', () => says.test(t.asked()));
      assert.match(t.asked(), /Nothing was written/);
      assert.deepStrictEqual(unit.wrote, []);
      await t.press('OK');
      await t.until('the window is free', () => !ctl('Button3').disabled);
    }
    di = 0x46;
    t.sent.length = 0;
    ctl('Button3').click();
    await t.press('Write');
    await t.until('the end', () => /read back identical/.test(t.asked()));
    assert.strictEqual(t.sent[0], '00 04 00');
    assert.strictEqual(unit.wrote.length, 0x400);
  }
);

ok('a write that breaks off says where', async () => {
  const unit = eepromModule({
    answer: (sent, o, wrote) =>
      o[2] === 7 && wrote.length === 5 ? null : undefined,
  });
  const { t, ctl } = await openEeprom(unit);
  ctl('Button3').click();
  await t.press('Write');
  await t.until('the report', () => /0x2805/.test(t.asked()));
  assert.match(t.asked(), /timeout/);
  assert.match(t.asked(), /before it is written/);
  assert.strictEqual(unit.wrote.length, 5);
});

ok('a finished write whose read back fails says so', async () => {
  const unit = eepromModule({
    answer: (sent, o, wrote) =>
      o[2] === 6 && wrote.length === 0x400 ? null : undefined,
  });
  const { t, ctl } = await openEeprom(unit);
  ctl('Button3').click();
  await t.press('Write');
  await t.until('the report', () => /could not be read back/.test(t.asked()));
});

ok(
  'Back is refused while the EEPROM is written, and the write finishes',
  async () => {
    const unit = eepromModule();
    const { t, ctl } = await openEeprom(unit);
    const locked = t.get('navLocked');
    assert.strictEqual(locked(), false);
    ctl('Button3').click();
    await t.press('Write');
    await t.until('some bytes', () => unit.wrote.length > 10);
    assert.strictEqual(locked(), true);
    t.back();
    t.back();
    let asked = false;
    t.win.fire('beforeunload', { preventDefault: () => (asked = true) });
    assert.ok(asked, 'closing the page asks');
    await t.until('the end', () => /read back identical/.test(t.asked()));
    assert.strictEqual(unit.wrote.length, 0x400);
    assert.strictEqual(locked(), false);
    assert.ok(t.doc.querySelector('.scn-win'), 'the scanner is still shown');
    asked = false;
    t.win.fire('beforeunload', { preventDefault: () => (asked = true) });
    assert.strictEqual(asked, false);
    // free again: Back leaves
    t.back();
    await t.until(
      'the window closes',
      () => !t.doc.querySelector('.vcl-layer')
    );
  }
);

ok('the lock is released after a write that fails or is stopped', async () => {
  for (const how of ['fail', 'stop']) {
    const unit = eepromModule({
      answer: (sent, o, wrote) =>
        how === 'fail' && o[2] === 7 && wrote.length === 5 ? null : undefined,
    });
    const { t, ctl } = await openEeprom(unit);
    ctl('Button3').click();
    await t.press('Write');
    if (how === 'stop') {
      await t.until('some bytes', () => unit.wrote.length > 5);
      // Cancel on the "Please wait" window
      ctl('Button1').click();
    }
    await t.until('the report', () => /before it is written/.test(t.asked()));
    assert.ok(unit.wrote.length < 0x400);
    assert.strictEqual(t.get('navLocked')(), false, how);
  }
});

chain.then(() => {
  if (failed) {
    console.error(`FAIL (${failed})`);
    process.exit(1);
  }
  console.log('ALL PASS');
  process.exit(0);
});
