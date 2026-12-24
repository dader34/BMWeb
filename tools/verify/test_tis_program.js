// TIS's database driver answers as ODBC documents, and its screen starts again after a failed start or download.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const TIS = path.join(__dirname, '../../app/renderer/screens/tis-program');
const load = (f, names) =>
  vm.runInThisContext(
    `${fs.readFileSync(path.join(TIS, f), 'utf8')};({${names}})`,
    { filename: f }
  );

let checks = 0;
const same = (got, want, what = '') => {
  checks++;
  assert.deepStrictEqual(got, want, ...(what ? [what] : []));
};

// ---- the database driver ------------------------------------------------------

const { win32Odbc } = require(path.join(TIS, 'odbc.js'));

/** ODBC's functions by their number in the DLL. */
const FN = {
  AllocConnect: '#1',
  AllocEnv: '#2',
  AllocStmt: '#3',
  BindCol: '#4',
  Error: '#10',
  ExecDirect: '#11',
  Execute: '#12',
  Fetch: '#13',
  FreeStmt: '#16',
  Prepare: '#19',
  GetInfo: '#45',
  ExtendedFetch: '#59',
  BindParameter: '#72',
};
const SUCCESS = 0;
const WITH_INFO = 1;
const NO_DATA = 100;
const ERROR = -1;
const NTS = -3;
const NULL_DATA = -1;
const C_CHAR = 1;
const C_LONG = 4;
const FILL = 0xee;

/**
 * The driver over a small memory.
 * @param {(sql: string, params: any[]) => object} query
 */
function driver(query) {
  const bytes = new Uint8Array(1 << 16).fill(FILL);
  const dv = new DataView(bytes.buffer);
  let top = 4096;
  const mem = {
    r8: (a) => bytes[a],
    r16: (a) => dv.getUint16(a, true),
    r32: (a) => dv.getInt32(a, true),
    w8: (a, v) => dv.setUint8(a, v & 0xff),
    w16: (a, v) => dv.setUint16(a, v & 0xffff, true),
    w32: (a, v) => dv.setInt32(a, v | 0, true),
    read: (a, n) => bytes.subarray(a, a + n),
    write: (a, b) => bytes.set(b, a),
  };
  const text = (a) => {
    let s = '';
    while (bytes[a]) s += String.fromCharCode(bytes[a++]);
    return s;
  };
  const apis = {};
  const host = {
    mem,
    modules: new Map(),
    apis: new Map(),
    addModule: () => {},
    str: text,
    putStr: (p, s, size) => {
      if (!p || size <= 0) return 0;
      const n = Math.min(s.length, size - 1);
      for (let i = 0; i < n; i++) mem.w8(p + i, s.charCodeAt(i));
      mem.w8(p + n, 0);
      return n;
    },
    define: (dll, table) => {
      if (dll === 'odbc32.dll') Object.assign(apis, table);
    },
  };
  win32Odbc(host, { query });
  const call = (name, ...args) => {
    const r = apis[FN[name]][1](...args);
    if (!r || typeof r.next !== 'function') return r;
    let s = r.next();
    while (!s.done) s = r.next(s.value);
    return s.value;
  };
  const room = (n) => (top += n) - n;
  const put = (s) => {
    const a = room(s.length + 1);
    host.putStr(a, s, s.length + 1);
    return a;
  };
  const handle = (name, ...before) => {
    const p = room(4);
    same(call(name, ...before, p), SUCCESS);
    return mem.r32(p);
  };
  const env = handle('AllocEnv');
  const dbc = handle('AllocConnect', env);
  const stmt = () => handle('AllocStmt', dbc);
  /** SQLError on a handle: [return code, state, text, length]. */
  const error = (h, max = 512, msg = room(512)) => {
    const state = room(6);
    const len = room(2);
    const native = room(4);
    mem.w16(len, 0xeeee);
    const r = call('Error', env, dbc, h, state, native, msg, max, len);
    if (r === NO_DATA) return [r];
    return [r, text(state), msg && bytes[msg] !== FILL ? text(msg) : null]
      .concat(mem.r16(len))
      .slice(0, 4);
  };
  return { mem, bytes, text, call, room, put, env, dbc, stmt, error };
}

/** A one-row result, fetched into a buffer; the bytes after it must stay as they were. */
function fetchText(value, max, fn = 'Fetch') {
  const d = driver(() => ({ rows: [[value]] }));
  const h = d.stmt();
  const buf = d.room(64);
  const len = d.room(4);
  d.call('BindCol', h, 1, C_CHAR, buf, max, len);
  same(d.call('ExecDirect', h, d.put('SELECT a FROM t'), NTS), SUCCESS);
  const rows = d.room(4);
  const status = d.room(2);
  const rc =
    fn === 'Fetch'
      ? d.call('Fetch', h)
      : d.call('ExtendedFetch', h, 1, 0, rows, status);
  const written = d.bytes.subarray(buf, buf + 64);
  same(
    written.subarray(Math.max(max, 0)).every((b) => b === FILL),
    true,
    'nothing past the buffer'
  );
  return {
    d,
    h,
    rc,
    text: max > 0 ? d.text(buf) : null,
    length: d.mem.r32(len),
    rows: d.mem.r32(rows),
    status: d.mem.r16(status),
  };
}

for (const fn of ['Fetch', 'ExtendedFetch']) {
  // the text and its end fit
  const fits = fetchText('ABCD', 5, fn);
  same([fits.rc, fits.text, fits.length], [SUCCESS, 'ABCD', 4], fn);
  same(fits.d.error(fits.h), [NO_DATA], fn);
  // cut to the buffer less one, ended, the whole length reported, 01004
  for (const [value, max, text] of [
    ['ABCDEFGH', 5, 'ABCD'],
    ['ABCDE', 5, 'ABCD'],
    ['A', 1, ''],
    ['ABC', 0, null],
  ]) {
    const cut = fetchText(value, max, fn);
    const what = `${fn} ${value} into ${max}`;
    same([cut.rc, cut.text, cut.length], [WITH_INFO, text, value.length], what);
    const [rc, state] = cut.d.error(cut.h);
    same([rc, state], [SUCCESS, '01004'], what);
    same(cut.d.error(cut.h), [NO_DATA], what);
    // the row is there; its status is success with a warning too
    if (fn === 'ExtendedFetch') same([cut.rows, cut.status], [1, 0], what);
  }
}

// every column is filled when one is cut, and a warning is gone at the next call
{
  const d = driver(() => ({
    rows: [
      ['ABCDEFGH', 'second', 7, null],
      ['ok', 'two', 8, 'x'],
    ],
  }));
  const h = d.stmt();
  const at = [d.room(8), d.room(16), d.room(4), d.room(8)];
  const len = at.map(() => d.room(4));
  const max = [4, 16, 4, 8];
  at.forEach((p, i) =>
    d.call('BindCol', h, i + 1, i === 2 ? C_LONG : C_CHAR, p, max[i], len[i])
  );
  d.call('ExecDirect', h, d.put('SELECT a, b, c, d FROM t'), NTS);
  same(d.call('Fetch', h), WITH_INFO);
  same([d.text(at[0]), d.text(at[1]), d.mem.r32(at[2])], ['ABC', 'second', 7]);
  same(
    len.map((p) => d.mem.r32(p)),
    [8, 6, 4, NULL_DATA]
  );
  same(d.call('Fetch', h), SUCCESS);
  same(d.error(h), [NO_DATA]);
  same(d.call('Fetch', h), NO_DATA);
}

// SQLError: the message is cut the same way
{
  const d = driver(() => ({ error: 'no such table: t' }));
  const whole = '[BMWeb][SQLite] no such table: t';
  const fail = (h) =>
    same(d.call('ExecDirect', h, d.put('SELECT 1'), NTS), ERROR);
  const h = d.stmt();
  fail(h);
  same(d.error(h), [SUCCESS, '37000', whole, whole.length]);
  same(d.error(h), [NO_DATA]);
  fail(h);
  same(d.error(h, whole.length + 1)[0], SUCCESS);
  for (const max of [whole.length, 10, 1]) {
    fail(h);
    same(
      d.error(h, max),
      [WITH_INFO, '37000', whole.slice(0, max - 1), whole.length],
      `SQLError into ${max}`
    );
  }
  // the size is a 16-bit argument; what is above it is not part of it
  fail(h);
  same(d.error(h, 0x7fff000a | 0)[2], whole.slice(0, 9));
  // no buffer: the length alone
  fail(h);
  same(d.error(h, 0, 0), [SUCCESS, '37000', null, whole.length]);
  fail(h);
  same(d.error(h, -1)[0], ERROR);
}

// SQLGetInfo: the same for its texts
{
  const d = driver(() => ({ rows: [] }));
  const DBMS_NAME = 17;
  const info = (max, ptr = d.room(32)) => {
    const len = d.room(2);
    const rc = d.call('GetInfo', d.dbc, DBMS_NAME, ptr, max, len);
    return [rc, ptr && d.text(ptr), d.mem.r16(len)];
  };
  same(info(32), [SUCCESS, 'Oracle', 6]);
  same(info(7), [SUCCESS, 'Oracle', 6]);
  same(d.error(0), [NO_DATA]);
  same(info(6), [WITH_INFO, 'Oracl', 6]);
  same(d.error(0).slice(0, 2), [SUCCESS, '01004']);
  same(info(0x7fff0006 | 0), [WITH_INFO, 'Oracl', 6]);
  same(info(0, 0), [SUCCESS, 0, 6]);
  same(d.error(0), [NO_DATA]);
}

// ---- the statement as the database gets it --------------------------------------

{
  let sent = [];
  const d = driver((sql) => {
    sent.push(sql);
    return { rows: [] };
  });
  const send = (sql) => {
    sent = [];
    const h = d.stmt();
    d.call('Prepare', h, d.put(sql), NTS);
    same(d.call('Execute', h), SUCCESS);
    return sent;
  };
  for (const [sql, want] of [
    [
      "SELECT  a\r\n FROM\tt  WHERE b = 'A  B'",
      "SELECT a FROM t WHERE b = 'A  B'",
    ],
    [
      "SELECT a FROM t WHERE b = ' \t\n x '  AND  c = ''",
      "SELECT a FROM t WHERE b = ' \t\n x ' AND c = ''",
    ],
    // a doubled quote stays inside its text
    [
      "SELECT a FROM t WHERE b = 'it''s  a  '''  AND  c = 'd  e'",
      "SELECT a FROM t WHERE b = 'it''s  a  ''' AND c = 'd  e'",
    ],
    ['SELECT  "two  words"  FROM t', 'SELECT "two  words" FROM t'],
    ["SELECT 'a  FROM DUAL'  FROM  DUAL", "SELECT 'a  FROM DUAL' "],
    ["  SELECT 'open  quote", "SELECT 'open quote"],
  ])
    same(send(sql), [want]);
  same(send("CREATE  TABLE w\n(a  DEFAULT 'x  y')"), [
    'DROP TABLE IF EXISTS temp.w',
    "CREATE TEMP TABLE w (a DEFAULT 'x  y')",
  ]);
  same(send(' SELECT  s.NEXTVAL\n FROM  DUAL '), []);
}

// ---- the program's start and the disc's files -------------------------------------

/** What the page and the other scripts give the TIS screen. */
const page = {
  online: false,
  workers: [],
  runs: 0,
};
Object.assign(globalThis, {
  TIS_DIRS: { disc: 'D:' },
  WIN_SYSCOLORS: [],
  RgbSurface: {},
  fflate: { gunzipSync: (b) => new Uint8Array(zlib.gunzipSync(b)) },
  window: { devicePixelRatio: 1 },
  location: { href: 'http://localhost/' },
  localStorage: { getItem: () => null, setItem: () => {} },
  addEventListener: () => {},
  removeEventListener: () => {},
  programLook: () => 'modern',
  hfUrls: (rel) => [`data/${rel}`],
  hfFetchPack: async () => page.pack,
  hfFetchFirst: async () => (page.online ? page.file : null),
  tisBookmarks: () => ({ ready: () => false }),
  tisMachine: () => ({
    host: {},
    run: () => {
      page.runs++;
      return new Promise((stop) => (page.stop = stop));
    },
  }),
  Worker: class {
    constructor() {
      if (page.noWorker) throw new Error('no worker');
      this.ended = false;
      page.workers.push(this);
    }
    postMessage(m) {
      queueMicrotask(() =>
        this.onmessage({
          data: page.noDatabase
            ? { id: m.id, error: 'no database' }
            : { id: m.id, ok: true },
        })
      );
    }
    terminate() {
      this.ended = true;
    }
  },
  XMLHttpRequest: class {
    open() {}
    overrideMimeType() {}
    send() {
      if (!page.online) throw new Error('offline');
      this.status = 200;
      this.responseText = String.fromCharCode(...page.file);
    }
  },
});
page.file = Uint8Array.from([1, 0xf2, 3]);
{
  const head = Buffer.from(
    JSON.stringify({ version: '1', files: [], disc: [] })
  );
  const n = Buffer.alloc(4);
  n.writeUInt32LE(head.length);
  page.pack = zlib.gzipSync(Buffer.concat([n, head]));
}
const { TisProgram, TisDisc } = load('tis-program.js', 'TisProgram,TisDisc');

(async () => {
  // each way a start can fail, then a start that works
  for (const [way, error] of [
    ['noWorker', 'no worker'],
    ['noDatabase', 'no database'],
    ['noPack', 'the program pack is not available'],
  ]) {
    page.workers = [];
    page.runs = 0;
    const p = new TisProgram();
    const pack = page.pack;
    if (way === 'noPack') page.pack = null;
    else page[way] = true;
    await p.start();
    same([p.state, p.error], ['failed', error], way);
    // a second failure can be started again as well
    await p.restart();
    same([p.state, p.error], ['failed', error], way);
    page.pack = pack;
    page[way] = false;
    await p.restart();
    same([p.state, p.error, page.runs], ['running', '', 1], way);
    // only the running program's database is left
    same(
      page.workers.map((w) => w.ended),
      page.workers.map((w, i) => i < page.workers.length - 1),
      way
    );
    same(p.restart(), p.started, 'a running program is not started twice');
    same(page.runs, 1);
    page.stop();
    await new Promise(setImmediate);
    same(p.state, 'off', way);
    await p.restart();
    same([p.state, page.runs], ['running', 2], way);
    page.stop();
    await new Promise(setImmediate);
    p.forget();
  }

  // a file that did not come is asked for again; one that did is kept
  const list = [
    ['DOCS/1/2.RTF', page.file.length],
    ['DOCS/1/EMPTY.HS', 0],
  ];
  const nodes = new Map();
  const files = { nodes, mkdir: (d) => nodes.set(d.toUpperCase(), {}) };
  const mount = () => {
    nodes.clear();
    page.online = false;
    new TisDisc(list).mount(files, list);
    return nodes.get('D:\\DOCS\\1\\2.RTF');
  };
  // waited for
  let node = mount();
  await node.fetch();
  same(node.data.length, 0);
  page.online = true;
  await node.fetch();
  page.online = false;
  same(node.fetch(), null);
  same(Array.from(node.data), Array.from(page.file));
  // read at once
  node = mount();
  same(node.data.length, 0);
  page.online = true;
  same(Array.from(node.data), Array.from(page.file));
  page.online = false;
  same(Array.from(node.data), Array.from(page.file));
  // a file listed as empty is settled by an empty answer
  mount();
  node = nodes.get('D:\\DOCS\\1\\EMPTY.HS');
  await node.fetch();
  same(node.fetch(), null);

  console.log(`${checks} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
