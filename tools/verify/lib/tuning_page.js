// The Tuning screen on a stand-in page, with a stand-in ECU for live mode.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const R = path.join(__dirname, '../../../app/renderer');
const { LtError } = require(path.join(R, 'core/ms45/livetune.js'));

const CAL = 0x40000;
const CAL_LENGTH = 0x1d000;

const matchers = new Map();
/** One simple selector (tag, id, classes, attributes) as a test. */
function matcher(selector) {
  if (!matchers.has(selector)) matchers.set(selector, makeMatcher(selector));
  return matchers.get(selector);
}
function makeMatcher(selector) {
  const last = selector.trim().split(/\s+/).pop();
  const tag = /^[a-z]+/i.exec(last);
  const id = /#([\w-]+)/.exec(last);
  const classes = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const data = [...last.matchAll(/\[data-([\w-]+)(?:="([^"]*)")?\]/g)];
  return (e) =>
    (!tag || e.tagName === tag[0].toUpperCase()) &&
    (!id || e.id === id[1]) &&
    classes.every((c) => e.classList.contains(c)) &&
    data.every(([, k, v]) =>
      v === undefined ? k in e.dataset : e.dataset[k] === v
    );
}

/** A stand-in element; markup set as text is made up as it is asked for. */
class El {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.style = { setProperty() {} };
    this.className = '';
    this.id = '';
    this.value = '';
    this.textContent = '';
    this.isConnected = true;
    this.listeners = {};
    this.asked = new Map();
    this.classList = {
      list: () => this.className.split(/\s+/).filter(Boolean),
      contains: (c) => this.classList.list().includes(c),
      add: (c) => (this.className = [...this.classList.list(), c].join(' ')),
      remove: (c) =>
        (this.className = this.classList
          .list()
          .filter((x) => x !== c)
          .join(' ')),
      toggle: (c, on) => {
        this.classList.remove(c);
        if (on) this.classList.add(c);
      },
    };
  }
  set innerHTML(v) {
    this.html = v;
    this.children = [];
    this.asked.clear();
  }
  get innerHTML() {
    return this.html || '';
  }
  appendChild(c) {
    this.children.push(c);
    return c;
  }
  before() {}
  after() {}
  remove() {}
  focus() {}
  setAttribute() {}
  insertAdjacentHTML() {}
  addEventListener(name, fn) {
    (this.listeners[name] = this.listeners[name] || []).push(fn);
  }
  removeEventListener() {}
  dispatch(name, event) {
    for (const fn of this.listeners[name] || []) fn(event);
  }
  getClientRects() {
    return [{}];
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  contains(e) {
    return this === e || this.children.some((c) => c.contains(e));
  }
  querySelectorAll(selector, out = []) {
    const hit = matcher(selector);
    for (const c of this.children) {
      if (hit(c)) out.push(c);
      c.querySelectorAll(selector, out);
    }
    return out;
  }
  querySelector(selector) {
    const found = this.querySelectorAll(selector)[0];
    if (found) return found;
    if (!this.html && this.tagName !== 'PAGE') return null;
    if (!this.asked.has(selector)) {
      const made = new El();
      made.html = '…';
      this.asked.set(selector, made);
    }
    return this.asked.get(selector);
  }
}

/**
 * Load the screen's scripts into a fresh page.
 * @returns {{ctx: Object, run: (code: string) => any, st: Object, ed: Object,
 *   window: Object, downloads: Array}}
 */
function page() {
  const downloads = [];
  const document = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag) => new El(tag),
    body: new El('body'),
  };
  const ctx = {
    console,
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    },
    clearTimeout,
    requestAnimationFrame: () => 1,
    AbortController,
    Blob: class {
      constructor(parts) {
        downloads.push(Uint8Array.from(parts[0]));
      }
    },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    LtError,
    HF_FILES_MIRRORS: [],
    hfFolderMirrors: () => [],
    esc: (s) => String(s),
    fbIsIos: () => false,
    sbRight: {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    Settings: { get: () => null, set() {} },
    TuningStore: {
      scheduleSave() {},
      flushSave() {},
      loadSession: async () => null,
      clearSession: async () => true,
    },
    document,
  };
  ctx.window = ctx;
  ctx.addEventListener = () => {};
  ctx.removeEventListener = () => {};
  ctx.openModal = () => {
    const overlay = new El('page');
    ctx.dialog = overlay;
    return { overlay, close() {} };
  };
  vm.createContext(ctx);
  const files = [
    ...['xml', 'math', 'codec', 'legacy', 'checksum', 'parser'].map(
      (p) => `core/xdf/${p}.js`
    ),
    ...[
      'state',
      'helpers',
      'hex-find',
      'hex-inspector',
      'hex-view',
      'coverage',
      'table-ops',
      'edit-history',
      'item-editors',
      'definition-tree',
      'table-grid',
      'table-actions',
      'table-editor',
      'session',
      'live-mode',
      'read-tune',
      'screen',
    ].map((f) => `screens/tuning/${f}.js`),
  ];
  for (const f of files)
    vm.runInContext(fs.readFileSync(path.join(R, f), 'utf8'), ctx, {
      filename: f,
    });
  const run = (code) => vm.runInContext(code, ctx);
  run('tnRenderDefs = () => {}');
  const ed = {
    els: {
      status: new El(),
      file: new El(),
      loadXdf: new El(),
      save: new El(),
      clear: new El(),
      defs: new El(),
      mapToggle: null,
    },
    hex: { refresh() {}, selectRegion() {} },
  };
  return { ctx, run, st: run('tuningState'), ed, window: ctx, downloads };
}

/**
 * A stand-in ECU: stored calibration, RAM mirrors and in-place values.
 * @param {Uint8Array} cal - stored calibration
 * @param {Array<[number, number]>} [pool] - [offset, length] with RAM of their own
 * @returns {Object} the live-tune client, with `sent`, `closed` and `holds`
 */
function fakeEcu(cal, pool = []) {
  const ram = new Map();
  let gate = Promise.resolve();
  const step = () => gate.then(() => new Promise((r) => setImmediate(r)));
  const lt = {
    sent: [], // {offset, bytes} of every table or value written
    closed: 0,
    tables: [],
    singles: {
      pool: new Map(pool.map(([o, n]) => [o, { length: n, address: 0 }])),
    },
    pokes: new Map(pool.map(([o, n]) => [o, cal.slice(o, o + n)])),
    watching: null,
    canSpan: () => true,
    canWatch: () => true,
    pooled: (o, n) => {
      const e = lt.singles.pool.get(o);
      return e && e.length === n ? e : null;
    },
    watched: () => true,
    liveSingle: () => true,
    shelved: () => false,
    inSync: async () => true,
    readState: async () => ({ count: lt.tables.length }),
    resync: async () => {
      lt.tables = [];
    },
    open: async (offset, length) => {
      await step();
      let t = lt.tables.find((x) => x.offset === offset && x.length === length);
      if (!t) {
        const bytes = cal.slice(offset, offset + length);
        t = { slot: lt.tables.length, offset, length, used: 1, shadow: bytes };
        lt.tables.push(t);
        ram.set(t, bytes.slice());
      }
      return t;
    },
    sync: async (t, want) => {
      await step();
      lt.sent.push({ offset: t.offset, bytes: Array.from(want) });
      ram.set(t, Uint8Array.from(want));
      t.shadow = Uint8Array.from(want);
    },
    poke: async (offset, want) => {
      await step();
      lt.sent.push({ offset, bytes: Array.from(want) });
      lt.pokes.set(offset, Uint8Array.from(want));
      return want.length;
    },
    readPool: async () => new Map(lt.pokes),
    readTable: async (t, at, n) => {
      await step();
      return ram.get(t).slice(at, at + n);
    },
    readCal: async (o, n) => cal.slice(o, o + n),
    closeOne: async (t) => {
      lt.tables = lt.tables.filter((x) => x !== t);
    },
    closeAll: async () => {
      await step();
      lt.closed++;
      lt.tables = [];
      for (const [o, n] of pool) lt.pokes.set(o, cal.slice(o, o + n));
    },
    watchRange: async () => {},
    unwatch: async () => {},
    /** What the ECU runs with. */
    holds: (offset, n) => {
      const all = cal.slice();
      for (const [o, b] of lt.pokes) all.set(b, o);
      for (const t of lt.tables) all.set(ram.get(t), t.offset);
      return Array.from(all.slice(offset, offset + n));
    },
    /** Hold every exchange until the returned function is called. */
    stall: () => {
      let go;
      gate = new Promise((r) => (go = r));
      return () => go();
    },
    /** Read stored calibration bytes by image offset. */
    read: async (from, to) => {
      await step();
      return cal.slice(from - CAL, to + 1 - CAL);
    },
  };
  return lt;
}

/** Let queued work finish. */
const settle = async (n = 40) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

module.exports = { CAL, CAL_LENGTH, El, page, fakeEcu, settle };
