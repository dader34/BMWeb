/**
 * @file TIS's database in a worker: SQLite reading the database in zstd
 * pieces fetched as it needs them, kept in the browser's private storage.
 *
 * Messages in: {id, op: 'open', name, urls, local} and {id, op: 'query', sql, params}.
 * `local`, for a page opened from disk: {folder, sqlite, wasm}, the pieces'
 * folder as a handle, SQLite's module as text and its wasm as bytes.
 * Out: {id, ok} / {id, rows} / {id, changes} / {id, error}.
 * `urls` are the folders holding the pieces (index.json, startup.bin,
 * pNNNNN.zst), tried in order; `name` names the kept copy.
 */
// a page opened from disk puts the decoder's text before this script
if (typeof fzstd === 'undefined') importScripts('../../vendor/fzstd.js');

/** Folder of the browser's private storage the pieces are kept in. */
const TIS_SQL_STORE = 'bmweb-tis';
/** Pieces kept in memory besides the stored copy. */
const TIS_SQL_MEMORY = 512;
/** SQLite result codes used here. */
const TIS_SQL_RC = {
  ok: 0,
  readonly: 8,
  ioerr: 10,
  notFound: 12,
  cantOpen: 14,
  shortRead: 522,
};
/** SQLite's flag for a file that never changes. */
const TIS_SQL_IMMUTABLE = 0x2000;
/** The name SQLite opens the database by. */
const TIS_SQL_FILE = 'tis.db';

let db = null;

/** The database as pieces: from memory, the stored copy, or the folders. */
class TisPieces {
  /**
   * @param {string[]} urls - folders, tried in order
   * @param {{size: number, piece: number, count: number}} index
   */
  constructor(urls, index) {
    this.urls = urls;
    this.size = index.size;
    this.piece = index.piece;
    this.count = index.count;
    /** piece number -> bytes, most recent last */
    this.memory = new Map();
    /** the stored copy: the database with holes, and a byte per piece that is there */
    this.data = null;
    this.have = null;
    this.haveBytes = null;
    /** file name -> File, when the pieces are read from a folder on disk */
    this.files = null;
  }

  /**
   * Open the stored copy, dropping copies of other databases.
   * @param {string} name
   */
  async keep(name) {
    try {
      const root = await navigator.storage.getDirectory();
      // the earlier whole-database store
      await root.removeEntry('.bmweb-tis', { recursive: true }).catch(() => {});
      const dir = await root.getDirectoryHandle(TIS_SQL_STORE, {
        create: true,
      });
      for await (const key of dir.keys())
        if (!key.startsWith(`${name}.`))
          await dir.removeEntry(key).catch(() => {});
      const open = async (n) =>
        (
          await dir.getFileHandle(`${name}.${n}`, { create: true })
        ).createSyncAccessHandle();
      this.data = await open('db');
      this.have = await open('have');
      this.haveBytes = new Uint8Array(this.count);
      this.have.read(this.haveBytes, { at: 0 });
    } catch {
      // another tab holds the copy, or there is no such storage: memory only
      this.data = this.have = this.haveBytes = null;
    }
  }

  /** Whether every piece is in the stored copy. */
  complete() {
    return !!this.haveBytes && this.haveBytes.every((b) => b === 1);
  }

  /**
   * Store pieces that came together (the startup bundle).
   * @param {Uint8Array} bundle - count, then [number, length] each, then the packed pieces
   */
  takeBundle(bundle) {
    const v = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength);
    const n = v.getUint32(0, true);
    let at = 4 + n * 8;
    for (let k = 0; k < n; k++) {
      const i = v.getUint32(4 + k * 8, true);
      const len = v.getUint32(8 + k * 8, true);
      if (!this.stored(i))
        this.put(i, fzstd.decompress(bundle.subarray(at, at + len)));
      at += len;
    }
  }

  /** Whether a piece is in the stored copy. */
  stored(i) {
    return !!(this.haveBytes && this.haveBytes[i]);
  }

  /** @private Keep a piece in memory and in the stored copy. */
  put(i, bytes) {
    this.remember(i, bytes);
    if (!this.data) return;
    this.data.write(bytes, { at: i * this.piece });
    this.data.flush();
    this.haveBytes[i] = 1;
    this.have.write(this.haveBytes.subarray(i, i + 1), { at: i });
    this.have.flush();
  }

  /** @private */
  remember(i, bytes) {
    this.memory.delete(i);
    this.memory.set(i, bytes);
    if (this.memory.size > TIS_SQL_MEMORY)
      this.memory.delete(this.memory.keys().next().value);
  }

  /**
   * One piece's bytes; fetched now when it is nowhere here.
   * @param {number} i
   * @returns {Uint8Array}
   */
  get(i) {
    const hit = this.memory.get(i);
    if (hit) {
      this.remember(i, hit);
      return hit;
    }
    const len = Math.min(this.piece, this.size - i * this.piece);
    if (this.stored(i)) {
      const bytes = new Uint8Array(len);
      this.data.read(bytes, { at: i * this.piece });
      this.remember(i, bytes);
      return bytes;
    }
    const bytes = fzstd.decompress(
      this.fetch(`p${String(i).padStart(5, '0')}.zst`)
    );
    if (bytes.length !== len)
      throw new Error(`piece ${i} has ${bytes.length} bytes`);
    this.put(i, bytes);
    return bytes;
  }

  /**
   * A file from the first folder that has it; the folder that answered is
   * tried first next time.
   * @private
   * @param {string} name
   * @returns {Uint8Array}
   */
  fetch(name) {
    if (this.files) {
      const file = this.files.get(name);
      if (!file) throw new Error(`${name} is not in the folder`);
      return new Uint8Array(new FileReaderSync().readAsArrayBuffer(file));
    }
    for (const base of this.urls) {
      try {
        const x = new XMLHttpRequest();
        x.open('GET', base + name, false);
        x.responseType = 'arraybuffer';
        x.send();
        if (x.status !== 200) continue;
        if (base !== this.urls[0])
          this.urls = [base, ...this.urls.filter((u) => u !== base)];
        return new Uint8Array(x.response);
      } catch {
        /* the next folder */
      }
    }
    throw new Error(`${name} could not be fetched`);
  }

  /**
   * Copy bytes of the database into a buffer.
   * @param {Uint8Array} out
   * @param {number} at - offset in the database
   * @returns {number} bytes copied; fewer past its end
   */
  read(out, at) {
    let done = 0;
    while (done < out.length && at + done < this.size) {
      const pos = at + done;
      const i = Math.floor(pos / this.piece);
      const p = this.get(i);
      const from = pos - i * this.piece;
      const n = Math.min(out.length - done, p.length - from);
      out.set(p.subarray(from, from + n), done);
      done += n;
    }
    return done;
  }
}

/**
 * Register a read-only SQLite file reader over the pieces.
 * @param {object} sqlite3
 * @param {TisPieces} pieces
 * @returns {string} its name
 */
function tisSqlVfs(sqlite3, pieces) {
  const { capi, wasm } = sqlite3;
  const name = 'tis-pieces';
  const io = new capi.sqlite3_io_methods();
  io.$iVersion = 1;
  const ioMethods = {
    xCheckReservedLock: (f, pOut) => (wasm.poke32(pOut, 0), 0),
    xClose: () => 0,
    xDeviceCharacteristics: () => TIS_SQL_IMMUTABLE,
    xFileControl: () => TIS_SQL_RC.notFound,
    xFileSize: (f, pSz) => (wasm.poke64(pSz, BigInt(pieces.size)), 0),
    xLock: () => 0,
    xRead: (f, pDest, n, offset) => {
      try {
        // through a buffer of its own: fetching may move SQLite's memory
        const buf = new Uint8Array(n);
        const got = pieces.read(buf, Number(offset));
        wasm.heap8u().set(buf, Number(pDest));
        return got < n ? TIS_SQL_RC.shortRead : TIS_SQL_RC.ok;
      } catch (e) {
        console.error('[TIS database]', e);
        return TIS_SQL_RC.ioerr;
      }
    },
    xSectorSize: () => 4096,
    xSync: () => 0,
    xTruncate: () => TIS_SQL_RC.readonly,
    xUnlock: () => 0,
    xWrite: () => TIS_SQL_RC.readonly,
  };
  const vfs = new capi.sqlite3_vfs();
  vfs.$iVersion = 2;
  vfs.$szOsFile = capi.sqlite3_file.structInfo.sizeof;
  vfs.$mxPathname = 512;
  const vfsMethods = {
    xAccess: (v, zName, flags, pOut) => (wasm.poke32(pOut, 0), 0),
    xCurrentTime: (v, pOut) => (
      wasm.poke(pOut, 2440587.5 + Date.now() / 864e5, 'double'),
      0
    ),
    xCurrentTimeInt64: (v, pOut) => (
      wasm.poke(pOut, 21086676e7 + Date.now(), 'i64'),
      0
    ),
    xDelete: () => 0,
    xFullPathname: (v, zName, nOut, pOut) =>
      wasm.cstrncpy(pOut, zName, nOut) < nOut ? 0 : TIS_SQL_RC.cantOpen,
    xGetLastError: () => 0,
    xOpen: (v, zName, pFile, flags, pOutFlags) => {
      // the database only; work tables live in memory
      if (!zName || wasm.cstrToJs(zName) !== TIS_SQL_FILE)
        return TIS_SQL_RC.cantOpen;
      const file = new capi.sqlite3_file(pFile);
      file.$pMethods = io.pointer;
      file.dispose();
      wasm.poke32(
        pOutFlags,
        capi.SQLITE_OPEN_READONLY | capi.SQLITE_OPEN_MAIN_DB
      );
      return 0;
    },
    xRandomness: (v, nOut, pOut) => {
      const heap = wasm.heap8u();
      for (let i = 0; i < nOut; i++)
        heap[Number(pOut) + i] = (Math.random() * 256) & 255;
      return nOut;
    },
    xSleep: () => 0,
  };
  sqlite3.vfs.installVfs({
    io: { struct: io, methods: ioMethods },
    vfs: { struct: vfs, methods: vfsMethods, name },
  });
  return name;
}

/**
 * Fetch a file of the database's folder, from the first folder that has it.
 * @param {string[]} urls
 * @param {string} name
 * @returns {Promise<{r: Response, base: string}>}
 */
async function tisSqlFirst(urls, name) {
  for (const base of urls) {
    try {
      const r = await fetch(base + name);
      if (r.ok) return { r, base };
    } catch {
      /* the next folder */
    }
  }
  throw new Error(`the TIS database could not be fetched (${name})`);
}

/**
 * The pieces as fetched: kept in the browser, the start's pieces in one file.
 * @param {string} name
 * @param {string[]} urls
 * @returns {Promise<TisPieces>}
 */
async function tisSqlFetched(name, urls) {
  const first = await tisSqlFirst(urls, 'index.json');
  const index = await first.r.json();
  const pieces = new TisPieces(
    [first.base, ...urls.filter((u) => u !== first.base)],
    index
  );
  await pieces.keep(name);
  if (!pieces.complete()) {
    const bundle = await tisSqlFirst(pieces.urls, 'startup.bin');
    pieces.takeBundle(new Uint8Array(await bundle.r.arrayBuffer()));
  }
  return pieces;
}

/**
 * The pieces in a folder on disk, read as they are needed; nothing is kept.
 * @param {FileSystemDirectoryHandle} folder
 * @returns {Promise<TisPieces>}
 */
async function tisSqlFolder(folder) {
  const files = new Map();
  for await (const [name, handle] of folder.entries())
    if (handle.kind === 'file') files.set(name, await handle.getFile());
  const index = files.get('index.json');
  if (!index) throw new Error('the TIS database is not in the folder');
  const pieces = new TisPieces([], JSON.parse(await index.text()));
  pieces.files = files;
  return pieces;
}

/**
 * Open the database: its index, then the pieces every start reads, in one file.
 * @param {string} name - names the kept copy, e.g. 'en-1207-1'
 * @param {string[]} urls - folders holding the pieces
 * @param {?{folder: FileSystemDirectoryHandle, sqlite: string, wasm: ArrayBuffer}} [local]
 */
async function tisSqlOpen(name, urls, local) {
  const pieces = local
    ? await tisSqlFolder(local.folder)
    : await tisSqlFetched(name, urls);
  // from disk the worker may only import a URL it made itself
  const { default: init } = await import(
    local
      ? URL.createObjectURL(
          new Blob([local.sqlite], { type: 'text/javascript' })
        )
      : '../../vendor/sqlite/sqlite3.mjs'
  );
  const sqlite3 = await init(
    local
      ? {
          instantiateWasm: (imports, done) => {
            WebAssembly.instantiate(local.wasm, imports).then((r) =>
              done(r.instance)
            );
            return {};
          },
        }
      : undefined
  );
  db = new sqlite3.oo1.DB({
    filename: TIS_SQL_FILE,
    flags: 'r',
    vfs: tisSqlVfs(sqlite3, pieces),
  });
  db.exec('PRAGMA temp_store = MEMORY');
}

/**
 * Run one statement.
 * @param {string} sql
 * @param {any[]} params
 * @returns {{rows: any[][]}|{changes: number}}
 */
function tisSqlRun(sql, params) {
  const stmt = db.prepare(sql);
  try {
    if (params && params.length)
      stmt.bind(params.map((v) => (v === undefined ? null : v)));
    if (!stmt.columnCount) {
      stmt.step();
      return { changes: db.changes() };
    }
    const rows = [];
    while (stmt.step()) rows.push(stmt.get([]));
    return { rows };
  } finally {
    stmt.finalize();
  }
}

onmessage = async (e) => {
  const { id, op } = e.data;
  try {
    if (op === 'open') {
      await tisSqlOpen(e.data.name, e.data.urls, e.data.local);
      postMessage({ id, ok: true });
    } else if (op === 'query') {
      if (!db) throw new Error('the database is not open');
      postMessage({ id, ...tisSqlRun(e.data.sql, e.data.params) });
    }
  } catch (err) {
    postMessage({ id, error: String((err && err.message) || err) });
  }
};
