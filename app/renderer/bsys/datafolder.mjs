/**
 * @file The series data (psdzdata) as a folder of the Java runtime: every
 * file the mirrors hold is listed, and a file is fetched when it is first
 * opened, then kept in the browser.
 *
 * - Read-only.
 * - Built on the runtime's own folder interface (its globals CheerpJFolder,
 *   CheerpJFileData, cheerpjFSMounts), which is not a documented one: check
 *   it when the runtime version changes.
 */

/** Mirrors holding the data packs, tried in order. */
const MIRRORS = [
  'https://huggingface.co/datasets/CraigFG/istr/resolve/main/',
  'https://huggingface.co/datasets/HarryG8/istr/resolve/main/',
  'https://huggingface.co/datasets/VerilP0/istr/resolve/main/',
];
/** The browser storage fetched files are kept in. */
const KEPT = 'bmweb-bsys-data-v1';
/** Permission bits of a folder and of a file that can only be read. */
const DIR_MODE = 0o555;
const FILE_MODE = 0o444;
/** Folders read as a whole (a series' description files): opening one file fetches the rest alongside. */
const READ_WHOLE = /^mainseries\//;
/** How many files are fetched at once when a folder is read as a whole. */
const AT_ONCE = 8;
/** How long without a fetch before the next one starts a new count, ms. */
const QUIET_MS = 1500;
/** The time every file is shown with, seconds since 1970. */
const STAMP = 1767225600;

/**
 * Makes relative paths start at a working folder; the runtime starts them at /files.
 * @param {string} dir - absolute, e.g. /files/esys/lib/environment
 */
export function workingFolder(dir) {
  const absolute = globalThis.cheerpjNormalizePath;
  globalThis.cheerpjNormalizePath = (path) =>
    absolute(path.startsWith('/') ? path : `${dir}/${path}`);
}

/**
 * One file's bytes from the mirrors: its part of a pack, unpacked.
 * @param {string} pack - the pack's path on a mirror
 * @param {number} offset
 * @param {number} length
 * @returns {Promise<Uint8Array>}
 */
async function fetched(pack, offset, length) {
  let last = 'no mirror';
  for (const mirror of MIRRORS) {
    try {
      const r = await fetch(mirror + pack, {
        headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      });
      if (r.status !== 206) {
        last = `${r.status} from ${mirror}`;
        continue;
      }
      return globalThis.fzstd.decompress(new Uint8Array(await r.arrayBuffer()));
    } catch (e) {
      last = String((e && e.message) || e);
    }
  }
  throw new Error(`${pack}: ${last}`);
}

/**
 * Mounts the series data.
 * @param {string} mountPoint - with a trailing slash, e.g. /files/data/psdzdata/
 * @param {{packs: string[], tree: object}} index - every file: a folder is an
 *   object of its entries, a file is [size, pack number, offset, length]
 * @param {Map<string, Uint8Array>} seed - files already here, by path under the folder
 * @param {(state: {waiting: number, done: number, total: number, name: string}) => void} [fetching] -
 *   told, at each change, how many reads wait on the mirrors and how far the current fetches are
 * @param {(name: string, bytes: Uint8Array) => Uint8Array} [asRead] - what Java reads for a file, from its bytes
 */
export function mountSeriesData(
  mountPoint,
  index,
  seed,
  fetching = () => {},
  asRead = (name, bytes) => bytes
) {
  const { CheerpJFolder, CheerpJFileData, cheerpjFSMounts } = globalThis;
  const inodes = new Map();
  let nextInode = 2;
  const inode = (path) => {
    if (!inodes.has(path)) inodes.set(path, nextInode++);
    return inodes.get(path);
  };
  /** The entry at a path under the folder ('' or '/a/b'), or undefined. */
  const entry = (path) => {
    let at = index.tree;
    for (const part of path.split('/').filter(Boolean)) {
      if (!at || Array.isArray(at)) return undefined;
      at = at[part];
    }
    return at;
  };
  const kept = caches.open(KEPT);
  const key = (name) =>
    new URL('data/' + encodeURIComponent(name), location.href).href;
  /** Fetches in flight, by file name. */
  const coming = new Map();
  /** Fetches since the mirrors were last quiet, how many are done, and reads waiting on them. */
  const state = { waiting: 0, done: 0, total: 0, name: '' };
  const tell = () => fetching({ ...state });
  let quiet = 0;
  /** Files already in the count before their fetch starts. */
  const counted = new Set();
  /** A file's bytes from the mirrors, kept for the next visit. */
  const fromMirrors = (name, [, pack, offset, length]) => {
    if (!coming.has(name))
      coming.set(
        name,
        (async () => {
          clearTimeout(quiet);
          if (!counted.delete(name)) state.total++;
          tell();
          try {
            const bytes = await fetched(index.packs[pack], offset, length);
            // full storage does not cost the file that has arrived
            const store = await kept;
            await store.put(key(name), new Response(bytes)).catch(() => {});
            return bytes;
          } finally {
            coming.delete(name);
            state.done++;
            tell();
            // the count starts again once the mirrors have been quiet a while
            if (!coming.size)
              quiet = setTimeout(() => {
                state.done = state.total = 0;
              }, QUIET_MS);
          }
        })()
      );
    return coming.get(name);
  };
  /** Folders whose files are already being fetched alongside. */
  const ahead = new Set();
  /** Fetches the other files of a folder in the background, a few at a time. */
  const readAhead = async (dir) => {
    if (ahead.has(dir) || !READ_WHOLE.test(dir.slice(1))) return;
    ahead.add(dir);
    const store = await kept;
    const names = Object.entries(entry(dir) || {})
      .filter(([, e]) => Array.isArray(e) && e[0])
      .map(([name]) => `${dir}/${name}`.slice(1))
      .filter((name) => !seed.has(name));
    // count the whole folder at once, so the total does not grow while it loads
    const missing = [];
    for (const name of names)
      if (!coming.has(name) && !(await store.match(key(name))))
        missing.push(name);
    clearTimeout(quiet);
    for (const name of missing) counted.add(name);
    state.total += missing.length;
    tell();
    let next = 0;
    const worker = async () => {
      while (next < missing.length) {
        const name = missing[next++];
        if (!counted.has(name)) continue;
        await fromMirrors(name, entry('/' + name)).catch(() => {});
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  };
  const bytesOf = async (path, e) => {
    const name = path.slice(1);
    if (seed.has(name)) return seed.get(name);
    if (!e[0]) return new Uint8Array(0);
    readAhead(path.slice(0, path.lastIndexOf('/')));
    if (!coming.has(name)) {
      const hit = await (await kept).match(key(name));
      if (hit) return new Uint8Array(await hit.arrayBuffer());
    }
    state.waiting++;
    state.name = name;
    tell();
    try {
      return await fromMirrors(name, e);
    } finally {
      state.waiting--;
      tell();
    }
  };

  const folder = Object.create(CheerpJFolder.prototype);
  CheerpJFolder.call(folder, mountPoint);
  folder.inodeOps = {
    readAsync(fileData, fileOffset, buf, off, len, flags, cb) {
      const n = Math.min(len, fileData.data.length - fileOffset);
      if (n <= 0) return cb(0);
      for (let i = 0; i < n; i++)
        buf[(off + i) >>> 0] = fileData.data[fileOffset + i];
      return cb(n);
    },
    writeAsync: null,
    close: null,
  };
  folder.mountOps = {
    statAsync(mp, path, fileRef, cb) {
      const e = entry(path);
      if (e === undefined) fileRef.permType = 0;
      else if (Array.isArray(e)) {
        fileRef.permType = CheerpJFileData.S_IFREG | FILE_MODE;
        // a file the pack brings may differ from the mirrors' copy
        fileRef.fileLength = seed.get(path.slice(1))?.length ?? e[0];
      } else fileRef.permType = CheerpJFileData.S_IFDIR | DIR_MODE;
      if (e !== undefined) {
        fileRef.inodeId = inode(path);
        fileRef.lastModified = STAMP;
      }
      return cb();
    },
    listAsync(mp, path, fileRef, cb) {
      const e = entry(path);
      if (e && !Array.isArray(e))
        for (const name of Object.keys(e)) fileRef.push(name);
      return cb();
    },
    makeFileData(mp, path, mode, uid, gid, cb) {
      const e = entry(path);
      if (e === undefined || mode !== 'r') return cb(null);
      const dir = !Array.isArray(e);
      const made = (data) => {
        const fileData = new CheerpJFileData(
          mp,
          path,
          data ? data.length : 0,
          inode(path),
          dir
            ? CheerpJFileData.S_IFDIR | DIR_MODE
            : CheerpJFileData.S_IFREG | FILE_MODE,
          STAMP,
          0,
          0
        );
        fileData.mount = mp.inodeOps;
        fileData.data = data;
        return cb(fileData);
      };
      if (dir) return made(null);
      bytesOf(path, e).then(
        (bytes) => made(asRead(path.slice(1), bytes)),
        (err) => {
          console.error(`series data: ${path}: ${err.message}`);
          cb(null);
        }
      );
    },
    createDirAsync: null,
    renameAsync: null,
    linkAsync: null,
    unlinkAsync: null,
  };
  // before the folders it sits inside: the most specific comes first
  cheerpjFSMounts.unshift(folder);
}
