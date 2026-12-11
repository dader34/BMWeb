import { dotnet } from './_framework/dotnet.js';
import { inflate } from './inflate.mjs';

// ISTA runs here, in a worker: when its code waits for the user it really
// blocks, and the page stays free to send it what the user does.

const put = (s) => postMessage({ log: String(s) });
console.log = (...a) => put(a.join(' '));
console.error = (...a) => put('ERR ' + a.join(' '));
console.warn = (...a) => put('[warning] ' + a.join(' '));

/** What the user does arrives in this shared memory: [0] a counter to wait on, [1] bytes waiting, then the text. */
let q32 = null,
  q8 = null;
/** The files ISTA wrote on earlier visits, as the page kept them. */
let stored = [];
const started = new Promise((go) => {
  onmessage = (e) => {
    if (e.data.queue) {
      q32 = new Int32Array(e.data.queue);
      q8 = new Uint8Array(e.data.queue);
      j32 = new Int32Array(e.data.answer);
      j8 = new Uint8Array(e.data.answer);
      stored = e.data.stored || [];
      go();
    }
    // which database pieces were read so far, for making the start-up bundle
    if (e.data.pieces) postMessage({ pieces: pieceLog });
  };
});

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
    postMessage({ waiting: true });
  }
  if (!Atomics.load(q32, 1)) Atomics.wait(q32, 0, Atomics.load(q32, 0), ms);
  return take() || '';
};
/**
 * One EDIABAS job, run by BMWeb's own car connection: the page passes it to
 * the BMWeb tab and writes the answer into shared memory, which is waited
 * for here. Answers with the result sets as JSON text.
 */
let j32, j8;
globalThis.istaJob = (sgbd, job, argument) => {
  const before = Atomics.load(j32, 0);
  postMessage({ job: { sgbd, job, arg: argument } });
  // a job on the car is slow at worst; past this the link is taken as lost
  if (Atomics.wait(j32, 0, before, 120000) === 'timed-out')
    return JSON.stringify({ error: 'no answer from BMWeb' });
  return new TextDecoder().decode(j8.slice(8, 8 + Atomics.load(j32, 1)));
};
globalThis.istaShow = (json) => postMessage({ show: json });
globalThis.istaDone = (seq, json) => postMessage({ show: json, done: seq });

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
        postMessage({ keep: { path, bytes } }, [bytes.buffer]);
      } catch (e) {
        put('[kept] ' + path + ': ' + e);
      }
    }
  };
  walk('/');
  for (const path of [...lastSeen.keys()]) {
    if (now.has(path)) continue;
    lastSeen.delete(path);
    if (tell) postMessage({ keep: { path, gone: true } });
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
const ISTA_DATA = (
  new URLSearchParams(self.location.search).get('data') || 'db/'
)
  .split(',')
  .filter(Boolean);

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
        data.write(bytes, { at: s * DB_PIECE });
        new DataView(mark.buffer).setUint32(0, i, true);
        index.write(mark, { at: s * 4 });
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
        postMessage({ seed: { loaded, total } });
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

/** Bytes fetched per request, and how many pieces are kept. */
const DB_PIECE = 1 << 18,
  DB_KEPT = 2048;

/**
 * A file whose bytes stay on the server until read. Reads are synchronous,
 * as the database engine needs them.
 */
function lazyFile(FS, path, url) {
  const name = url.slice(url.lastIndexOf('/') + 1);
  // a mirror answers with a short-lived address of the file itself: ranges go there, and the mirror is asked again when that runs out
  let direct = url,
    size = 0;
  const ask = (from, to, at) => {
    const x = new XMLHttpRequest();
    x.open('GET', at, false);
    x.setRequestHeader('Range', `bytes=${from}-${to - 1}`);
    // binary through a synchronous request: each character is one byte
    x.overrideMimeType('text/plain; charset=x-user-defined');
    x.send();
    return x;
  };
  const find = () => {
    const x = ask(0, 1, url);
    if (x.status >= 400) return false;
    direct = x.responseURL || url;
    const total = /\/(\d+)$/.exec(x.getResponseHeader('Content-Range') || '');
    size = total ? Number(total[1]) : 0;
    return size > 0;
  };
  /** Bytes [from, to) of the file, read synchronously. */
  const range = (from, to) => {
    let x = ask(from, to, direct);
    if (x.status >= 400 && direct !== url && find()) x = ask(from, to, direct);
    if (x.status >= 400)
      throw new Error(`${url}: ${x.status} for bytes ${from}-${to}`);
    const t = x.responseText,
      b = new Uint8Array(t.length);
    for (let k = 0; k < t.length; k++) b[k] = t.charCodeAt(k) & 0xff;
    return b;
  };
  if (!find()) {
    console.log(`DB   ? ${url} is not there`);
    return;
  }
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
  const piece = (i) => {
    let p = pieces.get(i);
    if (p) return p;
    const t0 = performance.now();
    const whole = Math.min(size, (i + 1) * DB_PIECE) - i * DB_PIECE;
    pieceLog.push([name, i]);
    // from this computer, from the start-up bundle, or from the server
    const store = kept.get(name),
      seed = seeded.get(name) && seeded.get(name).get(i);
    p = store && store.get(i, whole);
    if (!p) {
      p = seed
        ? inflate(seed, whole)
        : packed
          ? inflate(range(packed.at[i], packed.at[i + 1]), whole)
          : range(i * DB_PIECE, i * DB_PIECE + whole);
      if (store) store.put(i, p);
    }
    if (pieces.size >= DB_KEPT) pieces.delete(pieces.keys().next().value);
    pieces.set(i, p);
    dbStats.pieces++;
    dbStats.ms += performance.now() - t0;
    return p;
  };
  node.stream_ops = Object.assign({}, node.stream_ops, {
    read(stream, buffer, offset, length, position) {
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
  const sql = new URLSearchParams(self.location.search).has('sql');
  // on this computer a rebuilt assembly may replace the one the build recorded
  const local = /^(127\.0\.0\.1|localhost)$/.test(self.location.hostname);
  const api = await dotnet
    .withDiagnosticTracing(false)
    .withConfig({ disableIntegrityCheck: local })
    .withEnvironmentVariable('ISTA_SQL', sql ? '1' : '0')
    // ?trace keeps the system's own lines in ISTA's error traces
    .withEnvironmentVariable(
      'ISTA_TRACE',
      new URLSearchParams(self.location.search).has('trace') ? '1' : '0'
    )
    // how much of the program has arrived, for the page's loading bar
    .withModuleConfig({
      onDownloadResourceProgress: (loaded, total) =>
        postMessage({ progress: { loaded, total } }),
    })
    .create();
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
    lazyFile(FS, path, urls.find(there) || urls[0]);
  }
  const exports = await api.getAssemblyExports(
    api.getConfig().mainAssemblyName
  );
  await api.runMain();
  put('[done]');
  postMessage({ ready: true });
  // between waits: hand over what the user did, and now and then ask whether ISTA changed anything itself
  let tick = 0;
  setInterval(() => {
    const events = take();
    if (events) exports.Page.Events(events);
    else if (++tick % 20 === 0) {
      const json = exports.Page.Poll();
      if (json) postMessage({ show: json });
    }
    if (tick % 75 === 0) keepChanged(FS, true);
  }, 40);
} catch (e) {
  put('[main failed] ' + ((e && e.stack) || e));
}
