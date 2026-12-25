import { dotnet } from './_framework/dotnet.js';
import { inflate } from './inflate.mjs';

// ISTA runs here. In a worker (the one-thread program) its waits block the
// worker while the page stays free. On the page (the threaded program) its
// code runs on threads of its own: nothing here blocks, and ISTA asks for
// what it waits on and looks again.

/** On the page with the threaded program, else in a worker. */
const onPage = typeof window !== 'undefined';
/** This script's options (the page's, passed on its address). */
const params = new URL(import.meta.url).searchParams;
/** Messages for the page: posted from a worker, handed over on the page. */
let deliver = onPage ? () => {} : (m, transfer) => postMessage(m, transfer);
const put = (s) => deliver({ log: String(s) });
console.log = (...a) => put(a.join(' '));
console.error = (...a) => put('ERR ' + a.join(' '));
console.warn = (...a) => put('[warning] ' + a.join(' '));

/** What the user does arrives in this shared memory: [0] a counter to wait on, [1] bytes waiting, then the text. */
let q32 = null,
  q8 = null;
/** The files ISTA wrote on earlier visits, as the page kept them. */
let stored = [];
/** What the page sends: on the page it is handed over (pageWorker), in a worker it is a message. */
let incoming = () => {};
const started = new Promise((go) => {
  incoming = (e) => {
    if (e.data.queue) {
      q32 = new Int32Array(e.data.queue);
      q8 = new Uint8Array(e.data.queue);
      j32 = new Int32Array(e.data.answer);
      j8 = new Uint8Array(e.data.answer);
      stored = e.data.stored || [];
      if (e.data.warm) warmShared = e.data.warm;
      if (e.data.prefetch) prefetchShared = e.data.prefetch;
      go();
    }
    // which database pieces were read so far, for making the start-up bundle
    if (e.data.pieces) deliver({ pieces: pieceLog, stats: { ...dbStats } });
    // the pieces each document read, to check the table of what to fetch ahead
    if (e.data.traces)
      deliver({
        traces: Object.fromEntries(
          [...traces].map(([k, v]) => [k, [...v.values()]])
        ),
      });
    // CPU samples for that many seconds, as a .nettrace file (a build with EnableDiagnostics)
    if (e.data.profile) cpuSamples(e.data.profile);
    // a file ISTA wrote (a PDF it shows), for the page
    if (e.data.readFile) {
      let bytes;
      try {
        bytes = fs && fs.readFile(e.data.readFile);
      } catch {
        bytes = null;
      }
      deliver(
        { file: { path: e.data.readFile, bytes } },
        bytes ? [bytes.buffer] : []
      );
    }
  };
});
if (!onPage) onmessage = (e) => incoming(e);

/**
 * The page's side of the threaded program: what a worker would be, posting
 * and receiving messages. The page calls this once.
 * @returns {{postMessage: function(Object): void, onmessage: ?function(Object): void}}
 */
export function pageWorker() {
  const w = {
    postMessage: (data) => incoming({ data }),
    onmessage: null,
  };
  deliver = (m) => w.onmessage && w.onmessage({ data: m });
  return w;
}

// the page takes this before the program has started (this script waits for the page at its top level)
if (onPage) globalThis.istaPageWorker = pageWorker;

/** Idle turns of the event loop (40 ms each) before the one-time setup runs. */
const WARM_AFTER = 25;

/** The runtime, once it is up: its diagnostics take CPU samples. */
let runtime = null;

/** Takes CPU samples for the given seconds and hands the trace to the page; null where the build has no diagnostics. */
async function cpuSamples(seconds) {
  let trace = null;
  try {
    const parts = await runtime.collectCpuSamples({
      durationSeconds: seconds,
      skipDownload: true,
    });
    trace = new Uint8Array(await new Blob(parts).arrayBuffer());
  } catch (e) {
    put(`[profile] ${e && e.message}`);
  }
  deliver({ profile: trace }, trace ? [trace.buffer] : []);
}

/** The waiting events, or null. */
function take() {
  const n = Atomics.load(q32, 1);
  if (!n) return null;
  const text = new TextDecoder().decode(q8.slice(8, 8 + n));
  Atomics.store(q32, 1, 0);
  return text;
}

/** Called by ISTA while it waits: blocks up to ms for the user, and gives the events as JSON or "". */
let told = 0;
globalThis.istaPump = (ms) => {
  // tell the page now and then that ISTA is waiting, not working
  if (Date.now() - told > 500) {
    told = Date.now();
    deliver({ waiting: true });
  }
  // the counter first: an event that comes in between ends the wait at once
  const seen = Atomics.load(q32, 0);
  if (!Atomics.load(q32, 1)) Atomics.wait(q32, 0, seen, ms);
  return take() || '';
};
/**
 * The threaded program's calls, which never block the page: the user's
 * events so far, and a car job or engine request started here whose answer
 * is collected with istaAnswer.
 */
globalThis.istaThreaded = () => onPage;
globalThis.istaTake = (waiting) => {
  if (waiting && Date.now() - told > 500) {
    told = Date.now();
    deliver({ waiting: true });
  }
  return take() || '';
};
/** The number of the last request; its answer carries the same number. */
let asked = 0;
globalThis.istaJobStart = (sgbd, job, argument) => {
  asked++;
  deliver({ job: { sgbd, job, arg: argument, id: asked } });
  return asked;
};
globalThis.istaPsdzStart = (method, path, body) => {
  asked++;
  deliver({ psdz: { method, path, body, id: asked } });
  return asked;
};
/**
 * Where answers go in the program's own memory, so its threads wait without
 * calling the page: length at +4, request number at +8 (written last), text from +12.
 */
let box = 0,
  boxSize = 0;
globalThis.istaAnswerBox = (at, size) => {
  box = at;
  boxSize = size;
};
/**
 * Puts an answer into the program's answer box.
 * @param {Uint8Array} bytes
 * @param {number} id
 */
globalThis.istaAnswered = (bytes, id) => {
  if (!box || !runtime) return;
  const heap = runtime.Module.HEAPU8;
  const n = Math.min(bytes.length, boxSize);
  heap.set(bytes.subarray(0, n), box + 12);
  const words = new Int32Array(heap.buffer);
  Atomics.store(words, (box + 4) >> 2, n);
  Atomics.store(words, (box + 8) >> 2, id);
};
globalThis.istaAnswer = () =>
  Atomics.load(j32, 2) === asked
    ? new TextDecoder().decode(j8.slice(12, 12 + Atomics.load(j32, 1)))
    : null;
/** The threaded program has started: its progress window, and ready. */
globalThis.istaReady = (busyWindow) => {
  put('[done]');
  if (busyWindow) deliver({ busyWindow });
  deliver({ ready: true });
};

/**
 * One EDIABAS job, run by BMWeb's own car connection: the page passes it to
 * the BMWeb tab and writes the answer into shared memory, which is waited
 * for here. Answers with the result sets as JSON text.
 */
let j32, j8;
/**
 * Waits for the answer to one request; a late answer to an earlier one is passed over.
 * @param {number} id
 * @param {number} ms - the longest wait
 * @returns {?string} null when none came
 */
function answerTo(id, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const seen = Atomics.load(j32, 0);
    if (Atomics.load(j32, 2) === id)
      return new TextDecoder().decode(j8.slice(12, 12 + Atomics.load(j32, 1)));
    const left = end - Date.now();
    if (left <= 0) return null;
    Atomics.wait(j32, 0, seen, left);
  }
}
globalThis.istaJob = (sgbd, job, argument) => {
  const id = ++asked;
  deliver({ job: { sgbd, job, arg: argument, id } });
  // a job on the car is slow at worst; past this the link is taken as lost
  return (
    answerTo(id, 120000) ?? JSON.stringify({ error: 'no answer from BMWeb' })
  );
};
/**
 * One request to the programming engine, passed on by the page; answers with
 * {status, body} as JSON text.
 */
globalThis.istaPsdz = (method, path, body) => {
  const id = ++asked;
  deliver({ psdz: { method, path, body, id } });
  // plan calculations take a while
  return (
    answerTo(id, 600000) ??
    JSON.stringify({
      status: 0,
      error: 'no answer from the programming engine',
    })
  );
};
/**
 * Brings one of ISTA's test modules into its folder the first time it is
 * needed, from the data folders in order.
 * @param {string} name - file name, such as ABL_AUS_EXECUTION_ORDER_PKW.dll
 * @returns {boolean} whether the file is there now
 */
globalThis.istaTestModule = (name) =>
  /^[A-Za-z0-9_.-]+\.dll$/.test(name) &&
  fetchInto(
    '/c/ISTA/Testmodule',
    name,
    `testmodule/${testModuleGroup(name)}/${name}`
  );

/** How many folders the test modules are spread over: a mirror folder holds at most 10,000 files. */
const TEST_MODULE_GROUPS = 8;

/**
 * The folder of a test module in the data folders: FNV-1a of its upper-case
 * name, modulo TEST_MODULE_GROUPS (tools/export/workshop_test_modules.py makes the same split).
 * @param {string} name
 * @returns {number}
 */
function testModuleGroup(name) {
  let h = 0x811c9dc5;
  for (const c of name.toUpperCase())
    h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h % TEST_MODULE_GROUPS;
}

/** ISTA's install files besides its program: folder in the install -> file name in the data folders. */
const INSTALL_FILES = { 'TesterGUI/bin/Release': 'config.xml' };

/**
 * Puts a file from the data folders into ISTA's file system unless it is
 * there already, waiting for it.
 * @param {string} folder
 * @param {string} name
 * @param {string} from - path under a data folder
 * @returns {boolean} whether the file is there now
 */
function fetchInto(folder, name, from) {
  const at = folder + '/' + name;
  if (!fs) return false;
  try {
    fs.stat(at);
    return true;
  } catch {
    // not fetched yet
  }
  for (const base of ISTA_DATA) {
    // a worker may wait for a request: ISTA asks for the file and goes on at once
    const x = new XMLHttpRequest();
    x.open('GET', base + from, false);
    // binary through a synchronous request: each character is one byte
    x.overrideMimeType('text/plain; charset=x-user-defined');
    try {
      x.send();
    } catch {
      continue;
    }
    if (x.status !== 200) continue;
    const t = x.responseText,
      bytes = new Uint8Array(t.length);
    for (let k = 0; k < t.length; k++) bytes[k] = t.charCodeAt(k) & 0xff;
    fs.mkdirTree(folder);
    fs.writeFile(at, bytes);
    return true;
  }
  console.log(`FILE ${from}: in none of the data folders`);
  return false;
}
globalThis.istaShow = (json) => deliver({ show: json });
globalThis.istaDone = (seq, json) => deliver({ show: json, done: seq });

let fs = null;
/** Folders whose files are not kept between visits: the system's own, the databases, logs and scratch files. */
const NOT_KEPT = [
  '/dev',
  '/proc',
  '/tmp',
  '/c/ISTA/SQLiteDBs',
  '/c/ISTA/Logs',
  '/c/ISTA/Temp',
];
/** The largest file kept between visits. */
const KEPT_MOST = 32 << 20;
/** Each file's size and time when last looked at. */
const lastSeen = new Map();

/**
 * Looks for files ISTA wrote, changed or deleted since the last look and,
 * when asked to, hands each to the page to keep for the next visit.
 */
function keepChanged(FS, tell) {
  const now = new Set();
  const walk = (dir) => {
    let names;
    try {
      names = FS.readdir(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === '.' || name === '..') continue;
      const path = (dir === '/' ? '' : dir) + '/' + name;
      if (NOT_KEPT.includes(path)) continue;
      let st;
      try {
        st = FS.stat(path);
      } catch {
        continue;
      }
      if (FS.isDir(st.mode)) {
        walk(path);
        continue;
      }
      if (!FS.isFile(st.mode)) continue;
      now.add(path);
      const mark = st.size + ':' + +st.mtime;
      if (lastSeen.get(path) === mark) continue;
      lastSeen.set(path, mark);
      if (!tell || st.size > KEPT_MOST) continue;
      try {
        const bytes = FS.readFile(path);
        put('[kept] ' + path + ' ' + bytes.length);
        deliver({ keep: { path, bytes } }, [bytes.buffer]);
      } catch (e) {
        put('[kept] ' + path + ': ' + e);
      }
    }
  };
  walk('/');
  for (const path of [...lastSeen.keys()]) {
    if (now.has(path)) continue;
    lastSeen.delete(path);
    if (tell) deliver({ keep: { path, gone: true } });
  }
}

/** What reading the databases has cost so far. */
const dbStats = { pieces: 0, ms: 0 };

/**
 * A Windows path as this file system holds it: forward slashes, the drive a
 * top folder, and each name spelled as the folder already has it, whatever
 * letter case was asked for.
 */
function winPath(p) {
  if (typeof p !== 'string' || !fs) return p;
  let s = p.replace(/\\/g, '/');
  const m = [...s.matchAll(/(^|\/)([A-Za-z]):(?=\/|$)/g)].pop();
  if (m) s = '/' + m[2].toLowerCase() + s.slice(m.index + m[0].length);
  if (!s.startsWith('/')) s = fs.cwd().replace(/\/$/, '') + '/' + s;
  if (!s.startsWith('/c/') && s !== '/c') return m || p.includes('\\') ? s : p;
  const parts = [];
  for (const part of s.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  let node = fs.root;
  for (let i = 0; i < parts.length; i++) {
    const kids =
      node && node.contents && !(node.contents instanceof Uint8Array)
        ? node.contents
        : null;
    if (kids && !(parts[i] in kids)) {
      const low = parts[i].toLowerCase();
      const hit = Object.keys(kids).find((k) => k.toLowerCase() === low);
      if (hit) parts[i] = hit;
    }
    node = kids ? kids[parts[i]] : null;
  }
  return '/' + parts.join('/');
}

/**
 * Where the databases are read from, a piece at a time: folders tried in
 * order. "?data=" on the page's address names them (comma-separated, each
 * ending in "/"); a mirror's folder works as well as one on this server.
 */
const ISTA_DATA = (params.get('data') || 'db/').split(',').filter(Boolean);

/** Databases: path in the page -> file names tried in order, a packed copy before the plain one. */
const ISTA_DATABASES = {
  '/c/ISTA/SQLiteDBs/DiagDocDb.sqlite': [
    'DiagDocDb.sqlite.pgz',
    'DiagDocDb.decrypted.sqlite',
  ],
  '/c/ISTA/SQLiteDBs/xmlvalueprimitive_ENGB.sqlite': [
    'xmlvalueprimitive_ENGB.sqlite',
  ],
  '/c/ISTA/SQLiteDBs/streamdataprimitive_ENGB.sqlite': [
    'streamdataprimitive_ENGB.sqlite',
  ],
  '/c/ISTA/SQLiteDBs/xmlvalueprimitive_OTHER.sqlite': [
    'xmlvalueprimitive_OTHER.sqlite',
  ],
  '/c/ISTA/SQLiteDBs/streamdataprimitive_OTHER.sqlite': [
    'streamdataprimitive_OTHER.sqlite',
  ],
};
/** Database pieces asked for, in order: [file name, piece]. */
const pieceLog = [];
/** Pieces that came in the start-up bundle: file name -> piece -> deflated bytes. */
const seeded = new Map();
/** Pieces kept on this computer between visits: file name -> store. */
const kept = new Map();
/** The start-up bundle's name in a data folder: the pieces every start reads, in one download. */
const STARTUP_BUNDLE = 'startup-1.bin';

/**
 * Opens the store that keeps one database's pieces between visits: the
 * pieces one after another in a file, and a list of which piece is where.
 * Null when the browser gives no such storage (or another tab holds it).
 */
async function keepPieces(folder, name) {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(folder, { create: true });
    const data = await (
      await dir.getFileHandle(`${name}.pieces`, { create: true })
    ).createSyncAccessHandle();
    const index = await (
      await dir.getFileHandle(`${name}.index`, { create: true })
    ).createSyncAccessHandle();
    const slots = new Map();
    const listed = new Uint8Array(index.getSize() & ~3);
    index.read(listed, { at: 0 });
    const view = new DataView(listed.buffer);
    for (let s = 0; s < listed.length >> 2; s++)
      slots.set(view.getUint32(s * 4, true), s);
    return {
      size: slots.size,
      has: (i) => slots.has(i),
      get(i, whole) {
        const s = slots.get(i);
        if (s === undefined) return null;
        const b = new Uint8Array(whole);
        return data.read(b, { at: s * DB_PIECE }) === whole ? b : null;
      },
      put(i, bytes) {
        if (slots.has(i)) return;
        const s = slots.size,
          mark = new Uint8Array(4);
        try {
          data.write(bytes, { at: s * DB_PIECE });
          new DataView(mark.buffer).setUint32(0, i, true);
          index.write(mark, { at: s * 4 });
        } catch {
          // no room left: the piece is read again next time
          return;
        }
        slots.set(i, s);
      },
    };
  } catch {
    return null;
  }
}

/**
 * Fetches the start-up bundle from the first data folder that has one.
 * Layout: header length (u32), a JSON header {files: [{name, pieces, sizes}]},
 * then each piece deflated, in the header's order.
 */
async function seedPieces(folders) {
  for (const base of folders) {
    try {
      const r = await fetch(base + STARTUP_BUNDLE);
      if (!r.ok) continue;
      const total = Number(r.headers.get('Content-Length')) || 0;
      const parts = [];
      let loaded = 0;
      for (const reader = r.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        loaded += value.length;
        deliver({ seed: { loaded, total } });
      }
      const all = new Uint8Array(loaded);
      let at = 0;
      for (const part of parts) {
        all.set(part, at);
        at += part.length;
      }
      const headLength = new DataView(all.buffer).getUint32(0, true);
      const head = JSON.parse(
        new TextDecoder().decode(all.subarray(4, 4 + headLength))
      );
      at = 4 + headLength;
      for (const file of head.files) {
        const of = new Map();
        file.pieces.forEach((piece, k) => {
          of.set(piece, all.subarray(at, at + file.sizes[k]));
          at += file.sizes[k];
        });
        seeded.set(file.name, of);
      }
      return;
    } catch {
      /* the next folder */
    }
  }
}

/** The inner-pages file's name in a data folder: the pages above the leaves of every table and index. */
const INNER_BUNDLE = 'inner-1.bin';
/** Those pages by database file name, then by offset in the file. */
const innerPages = new Map();

/**
 * Reads the inner-pages file from the first data folder that has one. Its
 * header lists, per file, the page size, each page's offset and its
 * deflated size; the deflated pages follow in that order.
 */
async function innerLoad(folders) {
  for (const base of folders) {
    try {
      const r = await fetch(base + INNER_BUNDLE);
      if (!r.ok) continue;
      const all = new Uint8Array(await r.arrayBuffer());
      const headLength = new DataView(all.buffer).getUint32(0, true);
      const head = JSON.parse(
        new TextDecoder().decode(all.subarray(4, 4 + headLength))
      );
      let at = 4 + headLength;
      for (const file of head.files) {
        const pages = new Map();
        file.at.forEach((offset, k) => {
          pages.set(
            offset,
            inflate(all.subarray(at, at + file.sizes[k]), file.page)
          );
          at += file.sizes[k];
        });
        innerPages.set(file.name, pages);
      }
      return;
    } catch {
      /* the next folder */
    }
  }
}

/** The warm file's name in a data folder: the pieces the common screens read, in the order they read them. */
const WARM_BUNDLE = 'warm-1.bin';
/** The most bytes of the warm file fetched in one request. */
const WARM_SPAN = 2 << 20;
/** The warm file's address and where each of its pieces is, or null without one. */
let warm = null;
/**
 * The whole warm file as the page brings it in: bytes so far (Int32) at 0,
 * the file from WARM_AT.
 */
let warmShared = null;
const WARM_AT = 8;

/**
 * Reads the warm file's header from the first data folder that has one. Its
 * layout is the start-up bundle's.
 */
async function warmIndex(folders) {
  for (const base of folders) {
    try {
      const url = base + WARM_BUNDLE;
      const r = await fetch(url, { headers: { Range: 'bytes=0-3' } });
      if (r.status !== 206) continue;
      const headLength = new DataView(await r.arrayBuffer()).getUint32(0, true);
      const h = await fetch(r.url, {
        headers: { Range: `bytes=4-${3 + headLength}` },
      });
      if (h.status !== 206) continue;
      const head = JSON.parse(new TextDecoder().decode(await h.arrayBuffer()));
      const entries = [],
        at = new Map();
      let offset = 4 + headLength;
      for (const file of head.files)
        file.pieces.forEach((piece, k) => {
          at.set(`${file.name}:${piece}`, entries.length);
          entries.push({
            name: file.name,
            piece,
            from: offset,
            size: file.sizes[k],
          });
          offset += file.sizes[k];
        });
      warm = { url, direct: r.url, entries, at };
      return;
    } catch {
      /* the next folder */
    }
  }
}

/**
 * Brings a piece in from the warm file, with the pieces read after it, in one
 * request. False when the warm file does not have it.
 */
function warmFill(name, i) {
  const k = warm && warm.at.get(`${name}:${i}`);
  if (k === undefined || k === null) return false;
  const { entries, at } = warm;
  const keep = (e, bytes) => {
    at.delete(`${e.name}:${e.piece}`);
    if (!seeded.has(e.name)) seeded.set(e.name, new Map());
    seeded.get(e.name).set(e.piece, bytes);
  };
  // the page has already brought it in
  const e = entries[k];
  if (
    warmShared &&
    e.from + e.size <= Atomics.load(new Int32Array(warmShared, 0, 1), 0)
  ) {
    keep(e, new Uint8Array(warmShared, WARM_AT + e.from, e.size).slice());
    return true;
  }
  // else it and the pieces read after it that are still to come, in one request
  let last = k;
  while (
    last + 1 < entries.length &&
    at.has(`${entries[last + 1].name}:${entries[last + 1].piece}`) &&
    entries[last + 1].from + entries[last + 1].size - e.from <= WARM_SPAN
  )
    last++;
  const from = e.from,
    to = entries[last].from + entries[last].size;
  let bytes = rangeSync(warm.direct, from, to);
  // the mirror's short-lived address ran out: ask the mirror again
  if (!bytes) bytes = rangeSync(warm.url, from, to);
  if (!bytes) return false;
  if (bytes.url) warm.direct = bytes.url;
  for (let j = k; j <= last; j++)
    keep(
      entries[j],
      bytes.data.subarray(
        entries[j].from - from,
        entries[j].from - from + entries[j].size
      )
    );
  return true;
}

/** Bytes [from, to) of an address, read synchronously; null when it answers with an error. */
function rangeSync(url, from, to) {
  const x = new XMLHttpRequest();
  x.open('GET', url, false);
  x.setRequestHeader('Range', `bytes=${from}-${to - 1}`);
  // binary through a synchronous request: each character is one byte
  x.overrideMimeType('text/plain; charset=x-user-defined');
  try {
    x.send();
  } catch {
    return null;
  }
  if (x.status !== 206) return null;
  dbStats.requests = (dbStats.requests || 0) + 1;
  deliver({ fetched: WARM_BUNDLE });
  const t = x.responseText,
    data = new Uint8Array(t.length);
  for (let k = 0; k < t.length; k++) data[k] = t.charCodeAt(k) & 0xff;
  return { data, url: x.responseURL };
}

/**
 * Pieces fetched ahead by the page, all at once, when a document starts to
 * open. Shared memory: PREFETCH_SLOTS slots of [state, generation, offset,
 * length], then the bytes. The worker reserves a slot and asks; the page
 * fetches, writes and wakes it; a read of that piece waits for the slot.
 */
const PREFETCH_SLOTS = 2048,
  PREFETCH_DATA = PREFETCH_SLOTS * 16,
  PREFETCH_WAIT_MS = 20000;
const SLOT_ASKED = 1,
  SLOT_READY = 2;
let prefetchShared = null;
/** Where each database's pieces come from, by file name: set up by lazyFile. */
const sources = new Map();
/** Reserved slots by "file:piece", and which piece each slot holds. */
const slotOf = new Map();
const slotKey = [];
let nextSlot = 0;

/** Asks the page for these pieces ([file, piece]) that are not already here. */
function prefetch(list) {
  if (!prefetchShared) return;
  const slots = new Int32Array(prefetchShared, 0, PREFETCH_SLOTS * 4);
  const asks = [];
  for (const [name, i] of list) {
    const key = `${name}:${i}`;
    const src = sources.get(name);
    if (!src || src.here(i) || slotOf.has(key)) continue;
    const slot = nextSlot++ % PREFETCH_SLOTS;
    if (slotKey[slot]) slotOf.delete(slotKey[slot]);
    slotKey[slot] = key;
    Atomics.store(slots, slot * 4, SLOT_ASKED);
    const gen = Atomics.add(slots, slot * 4 + 1, 1) + 1;
    slotOf.set(key, { slot, gen });
    const { url, from, to } = src.range(i);
    asks.push({ slot, gen, url, from, to });
  }
  if (asks.length) deliver({ prefetch: asks });
}

/** A piece the page fetched ahead, as fetched (still packed); null when there is none. */
function prefetched(name, i) {
  const key = `${name}:${i}`;
  const mine = slotOf.get(key);
  if (!mine || !prefetchShared) return null;
  slotOf.delete(key);
  const slots = new Int32Array(prefetchShared, 0, PREFETCH_SLOTS * 4);
  const at = mine.slot * 4;
  // the page cannot wait for itself: a piece not there yet is read directly
  if (!onPage && Atomics.load(slots, at) === SLOT_ASKED)
    Atomics.wait(slots, at, SLOT_ASKED, PREFETCH_WAIT_MS);
  if (
    Atomics.load(slots, at) !== SLOT_READY ||
    Atomics.load(slots, at + 1) !== mine.gen
  )
    return null;
  const bytes = new Uint8Array(
    prefetchShared,
    PREFETCH_DATA + Atomics.load(slots, at + 2),
    Atomics.load(slots, at + 3)
  ).slice();
  // the page reused the space while it was copied
  return Atomics.load(slots, at) === SLOT_READY &&
    Atomics.load(slots, at + 1) === mine.gen
    ? bytes
    : null;
}

/** The pieces each document read: "doc:<id>" -> [file, piece] in the order first read. */
const traces = new Map();
let tracing = null;

/**
 * ISTA starts to open a document: its pieces are fetched ahead, from the
 * table, and the pieces it reads are noted.
 * @param {string} key "doc:<id>"
 */
globalThis.istaPrefetchFor = (key) => {
  tracing = traces.get(key) || new Map();
  traces.set(key, tracing);
  const list = prefetchList(key);
  if (list) prefetch(list);
};

/** The table of what each document reads, made by running ISTA's queries for each one: its index, and its shards as loaded. */
let table = undefined;
const shards = new Map();

/** A JSON file, read now; null when it cannot be. */
function jsonSync(url) {
  try {
    const x = new XMLHttpRequest();
    x.open('GET', url, false);
    x.send();
    return x.status < 400 ? JSON.parse(x.responseText) : null;
  } catch (e) {
    put(`[prefetch] ${e && e.message}`);
    return null;
  }
}

/** The pieces ([file, piece]) a document reads, from the table; null when it has none. */
function prefetchList(key) {
  const id = /^doc:(\d+)$/.exec(key);
  if (!id) return null;
  if (table === undefined) {
    // ?prefetch= names the table's folder; else it sits beside the databases on a mirror
    const named = params.get('prefetch');
    const bases = named
      ? [named]
      : ISTA_DATA.filter((b) => /^https?:/.test(b)).map((b) => b + 'prefetch');
    table = null;
    for (const base of bases) {
      const index = jsonSync(`${base}/index.json`);
      if (index) {
        table = { base, ...index };
        break;
      }
    }
  }
  if (!table) return null;
  const n = Number(id[1]) % table.shards;
  if (!shards.has(n))
    shards.set(
      n,
      jsonSync(
        `${table.base}/${n.toString(16).padStart((table.shards - 1).toString(16).length, '0')}.json`
      ) || {}
    );
  const list = shards.get(n)[id[1]];
  return list ? list.map(([f, i]) => [table.files[f], i]) : null;
}

/** Bytes fetched per request, and how many pieces are kept. */
const DB_PIECE = 1 << 18,
  DB_KEPT = 2048;
/** The most pieces fetched in one request when a file is read straight through. */
const DB_RUN = 64;

/**
 * A file whose bytes stay on the server until read. Reads are synchronous,
 * as the database engine needs them.
 */
function lazyFile(FS, path, urls) {
  // the same file on each mirror, the one that answered first in front
  let mirror = 0,
    url = urls[0];
  const name = url.slice(url.lastIndexOf('/') + 1);
  // a mirror answers with a short-lived address of the file itself: ranges go there, and the mirror is asked again when that runs out
  // length: the file on the server; size: the database, larger when the file is packed
  let direct = url,
    length = 0;
  const failed = (x) => !x.status || x.status >= 400;
  const ask = (from, to, at) => {
    const x = new XMLHttpRequest();
    x.open('GET', at, false);
    x.setRequestHeader('Range', `bytes=${from}-${to - 1}`);
    // binary through a synchronous request: each character is one byte
    x.overrideMimeType('text/plain; charset=x-user-defined');
    try {
      x.send();
    } catch {
      // no connection
      return { status: 0 };
    }
    return x;
  };
  const find = () => {
    const x = ask(0, 1, url);
    if (failed(x)) return false;
    direct = x.responseURL || url;
    const total = /\/(\d+)$/.exec(x.getResponseHeader('Content-Range') || '');
    length = total ? Number(total[1]) : 0;
    return length > 0;
  };
  /** Bytes [from, to) of the file, read synchronously; a mirror that refuses (busy, gone) gives way to the next. */
  const range = (from, to) => {
    let x = ask(from, to, direct);
    if (failed(x) && direct !== url && find()) x = ask(from, to, direct);
    for (let tried = 1; failed(x) && tried < urls.length; tried++) {
      mirror = (mirror + 1) % urls.length;
      url = urls[mirror];
      direct = url;
      if (find()) x = ask(from, to, direct);
    }
    if (failed(x))
      throw new Error(`${url}: ${x.status} for bytes ${from}-${to}`);
    dbStats.requests = (dbStats.requests || 0) + 1;
    deliver({ fetched: name });
    const t = x.responseText,
      b = new Uint8Array(t.length);
    for (let k = 0; k < t.length; k++) b[k] = t.charCodeAt(k) & 0xff;
    return b;
  };
  if (!find()) {
    console.log(`DB   ? ${url} is not there`);
    return;
  }
  let size = length;
  // a packed file (.pgz): deflated pieces behind a table of where each starts
  let packed = null;
  if (url.endsWith('.pgz')) {
    const start = new DataView(range(0, 20).buffer);
    const count = start.getUint32(16, true);
    const table = new DataView(range(20, 20 + 8 * (count + 1)).buffer);
    packed = {
      at: Array.from({ length: count + 1 }, (_, i) =>
        Number(table.getBigUint64(8 * i, true))
      ),
    };
    size = Number(start.getBigUint64(8, true));
  }
  const at = path.lastIndexOf('/');
  FS.mkdirTree(path.slice(0, at));
  FS.writeFile(path, new Uint8Array(0));
  const node = FS.lookupPath(path).node;
  const pieces = new Map();
  const count = Math.ceil(size / DB_PIECE);
  const wholeOf = (i) => Math.min(size, (i + 1) * DB_PIECE) - i * DB_PIECE;
  sources.set(name, {
    here: (i) => pieces.has(i) || here(i, kept.get(name)),
    range: (i) =>
      packed
        ? { url: direct, from: packed.at[i], to: packed.at[i + 1] }
        : { url: direct, from: i * DB_PIECE, to: i * DB_PIECE + wholeOf(i) },
  });
  const hold = (i, p) => {
    if (pieces.size >= DB_KEPT) pieces.delete(pieces.keys().next().value);
    pieces.set(i, p);
  };
  const here = (j, store) =>
    pieces.has(j) ||
    !!(store && store.has(j)) ||
    !!(seeded.get(name) && seeded.get(name).has(j));
  /** Pieces [from, from + n) in one request; all but the asked one are kept. */
  const fetchPieces = (i, from, n, store) => {
    const got = [];
    if (packed) {
      const all = range(packed.at[from], packed.at[from + n]);
      for (let k = 0; k < n; k++)
        got.push(
          inflate(
            all.subarray(
              packed.at[from + k] - packed.at[from],
              packed.at[from + k + 1] - packed.at[from]
            ),
            wholeOf(from + k)
          )
        );
    } else {
      const all = range(
        from * DB_PIECE,
        from * DB_PIECE + (n - 1) * DB_PIECE + wholeOf(from + n - 1)
      );
      for (let k = 0; k < n; k++)
        got.push(all.slice(k * DB_PIECE, k * DB_PIECE + wholeOf(from + k)));
    }
    for (let k = 0; k < n; k++) {
      if (from + k === i || here(from + k, store)) continue;
      if (store) store.put(from + k, got[k]);
      hold(from + k, got[k]);
    }
    return got[i - from];
  };
  // a file read straight through is fetched in growing runs of pieces, one request each
  let runEnd = -1,
    run = 1;
  const fetchRun = (i, store) => {
    run = i === runEnd ? Math.min(run * 2, DB_RUN) : 1;
    if (run > 1) {
      let n = 1;
      while (n < run && i + n < count && !here(i + n, store)) n++;
      runEnd = i + n;
      return fetchPieces(i, i, n, store);
    }
    runEnd = i + 1;
    return fetchPieces(i, i, 1, store);
  };
  const piece = (i) => {
    if (tracing && !tracing.has(`${name}:${i}`))
      tracing.set(`${name}:${i}`, [name, i]);
    let p = pieces.get(i);
    if (p) return p;
    const t0 = performance.now();
    const whole = wholeOf(i);
    pieceLog.push([name, i]);
    // from this computer, from the start-up bundle, or from the server
    const store = kept.get(name);
    let seed = seeded.get(name) && seeded.get(name).get(i);
    p = store && store.get(i, whole);
    if (!p) {
      if (!seed && warmFill(name, i)) seed = seeded.get(name).get(i);
      const ahead = seed ? null : prefetched(name, i);
      if (ahead) seed = packed ? ahead : null;
      p = seed ? inflate(seed, whole) : ahead || fetchRun(i, store);
      if (store) store.put(i, p);
    }
    hold(i, p);
    dbStats.pieces++;
    dbStats.ms += performance.now() - t0;
    return p;
  };
  const ownInner = innerPages.get(name);
  node.stream_ops = Object.assign({}, node.stream_ops, {
    read(stream, buffer, offset, length, position) {
      // a page above the leaves of a table or index: always at hand
      const page = ownInner && ownInner.get(position);
      if (page && length <= page.length) {
        buffer.set(page.subarray(0, length), offset);
        return length;
      }
      const end = Math.min(position + length, size);
      let done = 0;
      while (position + done < end) {
        const pos = position + done;
        const p = piece(Math.floor(pos / DB_PIECE));
        const from = pos % DB_PIECE;
        const n = Math.min(p.length - from, end - pos);
        if (n <= 0) break;
        buffer.set(p.subarray(from, from + n), offset + done);
        done += n;
      }
      return done;
    },
    write() {
      throw new FS.ErrnoError(30);
    },
  });
  Object.defineProperty(node, 'usedBytes', { get: () => size });
  dbStats.reads ??= 0;
  const read = node.stream_ops.read;
  node.stream_ops.read = function (...args) {
    dbStats.reads++;
    return read.apply(this, args);
  };
  console.log(
    `DB   ${path}: ${(size / 2 ** 30).toFixed(2)} GB${packed ? `, packed to ${(packed.at[packed.at.length - 1] / 2 ** 30).toFixed(2)} GB` : ''}, read on demand`
  );
}

/** Folders of an ISTA install, as the program looks for them. */
const ISTA_FOLDERS = [
  'Logs',
  'Temp',
  'Ecu',
  'SQLiteDBs',
  'TesterGUI/bin/Release',
  'Testmodule',
  'Ediabas/BIN',
  'Transactions',
  'FASTAOut',
  'Testdaten',
];

try {
  await started;
  // ?sql on the page's address prints each database statement
  const sql = params.has('sql');
  // on this computer a rebuilt assembly may replace the one the build recorded
  const local = /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
  const api = await dotnet
    .withDiagnosticTracing(false)
    // the threaded program's own threads may wait; the page itself never does
    .withConfig({
      disableIntegrityCheck: local,
      jsThreadBlockingMode: 'DangerousAllowBlockingWait',
    })
    .withEnvironmentVariable('ISTA_SQL', sql ? '1' : '0')
    // ?trace keeps the system's own lines in ISTA's error traces
    .withEnvironmentVariable('ISTA_TRACE', params.has('trace') ? '1' : '0')
    // how much of the program has arrived, for the page's loading bar
    .withModuleConfig({
      onDownloadResourceProgress: (loaded, total) =>
        deliver({ progress: { loaded, total } }),
    })
    .create();
  runtime = api;
  const FS = api.Module.FS;
  fs = FS;
  // every file call takes Windows paths
  for (const name of [
    'open',
    'mkdir',
    'mkdirTree',
    'stat',
    'lstat',
    'readdir',
    'unlink',
    'rmdir',
    'chdir',
    'truncate',
    'utime',
    'chmod',
    'readlink',
    'mknod',
    'create',
    'analyzePath',
  ]) {
    const real = FS[name];
    if (typeof real === 'function')
      FS[name] = function (path, ...rest) {
        return real.call(this, winPath(path), ...rest);
      };
  }
  for (const name of ['rename', 'symlink']) {
    const real = FS[name];
    if (typeof real === 'function')
      FS[name] = function (a, b, ...rest) {
        return real.call(this, winPath(a), winPath(b), ...rest);
      };
  }
  for (const f of ISTA_FOLDERS) FS.mkdirTree('/c/ISTA/' + f);
  for (const [folder, name] of Object.entries(INSTALL_FILES))
    fetchInto('/c/ISTA/' + folder, name, name);
  for (const f of stored) {
    try {
      FS.mkdirTree(f.path.slice(0, f.path.lastIndexOf('/')) || '/');
      FS.writeFile(f.path, f.bytes);
    } catch (e) {
      put('[stored] ' + f.path + ': ' + e);
    }
  }
  stored = [];
  keepChanged(FS, false);
  // data from another server is kept on this computer between visits; a first visit starts from the bundle
  const remote = ISTA_DATA.filter((base) => /^https?:/.test(base));
  if (remote.length) {
    const folder =
      'workshop-' +
      remote[0]
        .replace(/\/+$/, '')
        .split('/')
        .slice(-2)
        .join('-')
        .replace(/[^\w.-]/g, '_');
    for (const names of Object.values(ISTA_DATABASES))
      for (const n of names) {
        const store = await keepPieces(folder, n);
        if (store) kept.set(n, store);
      }
    if (![...kept.values()].some((store) => store.size > 0))
      await seedPieces(remote);
    await warmIndex(remote);
    await innerLoad(remote);
  }
  // the first address that is there, by folder then by name
  const there = (url) => {
    try {
      const x = new XMLHttpRequest();
      x.open('GET', url, false);
      x.setRequestHeader('Range', 'bytes=0-0');
      x.send();
      return x.status < 400;
    } catch {
      return false;
    }
  };
  for (const [path, names] of Object.entries(ISTA_DATABASES)) {
    const urls = ISTA_DATA.flatMap((base) => names.map((name) => base + name));
    const first = urls.find(there) || urls[0];
    // the others of the same name, should the first one stop answering
    const same = urls.filter(
      (u) => u !== first && u.endsWith(first.slice(first.lastIndexOf('/')))
    );
    lazyFile(FS, path, [first, ...same]);
  }
  if (onPage) {
    // the threaded program runs its own loop and says when it is ready (istaReady)
    api.runMain().catch((e) => put('[main failed] ' + ((e && e.stack) || e)));
    setInterval(() => keepChanged(FS, true), 3000);
  } else {
    const exports = await api.getAssemblyExports(
      api.getConfig().mainAssemblyName
    );
    await api.runMain();
    put('[done]');
    // ISTA's own progress window, for the page to show while ISTA is busy
    const busyWindow = exports.Page.BusyWindow();
    if (busyWindow) deliver({ busyWindow });
    deliver({ ready: true });
    // between waits: hand over what the user did, and now and then ask whether ISTA changed anything itself
    let tick = 0;
    let quiet = 0;
    setInterval(() => {
      const events = take();
      if (events) {
        exports.Page.Events(events);
        if (quiet > 0) quiet = 0;
      } else if (quiet >= 0 && ++quiet === WARM_AFTER) {
        // once, after a moment with nothing to do
        exports.Page.Warm?.();
        quiet = -1;
      } else if (++tick % 20 === 0) {
        const json = exports.Page.Poll();
        if (json) deliver({ show: json });
      }
      if (tick % 75 === 0) keepChanged(FS, true);
    }, 40);
  }
} catch (e) {
  put('[main failed] ' + ((e && e.stack) || e));
}
