/**
 * @file Shared data loaders: JSON, gzipped JSON, shared SGBD tables, dataset
 * mirrors and ISTA bundles. They go through the fetch shim.
 */
/* exported webFetchJson, webFetchGz, loadSharedTables, HF_MIRRORS, HF_FILES_MIRRORS, hfFolderMirrors, hfUrls, hfFetchFirst, hfFetchPack, istaBundle, istaBundleFile, dataPackedFolder */

/**
 * Fetch a JSON file, or null when missing or not JSON. Rejects when the network fails.
 * @param {string} path
 * @returns {Promise<any|null>}
 */
async function webFetchJson(path) {
  const r = await fetch(path);
  return r.ok ? r.json().catch(() => null) : null;
}

/**
 * Fetch a gzipped or plain JSON file, or null when the site has none.
 * @param {string} path
 * @returns {Promise<any|null>}
 * @throws {Error} When the network fails or the file cannot be read.
 */
async function fetchGzJson(path) {
  const r = await fetch(path);
  if (!r.ok) return null;
  const buf = new Uint8Array(await r.arrayBuffer());
  const isGz = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  if (isGz && typeof fflate === 'undefined') {
    throw new Error('fflate decompression library not loaded');
  }
  const text = new TextDecoder('utf-8').decode(
    isGz ? fflate.gunzipSync(buf) : buf
  );
  return JSON.parse(text);
}

/**
 * Fetch a gzipped or plain JSON file, or null on any failure.
 * @param {string} path
 * @returns {Promise<any|null>}
 */
async function webFetchGz(path) {
  try {
    return await fetchGzJson(path);
  } catch {
    return null;
  }
}

/**
 * The shared table files, loaded once.
 * @type {Promise<Record<string, any>>|null}
 */
let sharedTablesPromise = null;

/**
 * The shared table files SGBDs read with `tabsetex` (t_pcod, ...); loaded once.
 * @returns {Promise<Record<string, any>>} file name to tables; {} when absent
 */
function loadSharedTables() {
  if (!sharedTablesPromise) {
    sharedTablesPromise = fetchGzJson('data/groups/shared-tables.json.gz')
      .then((t) => (t && typeof t === 'object' ? t : {}))
      .catch(() => {
        sharedTablesPromise = null; // retry next time
        return {};
      });
  }
  return sharedTablesPromise;
}

/**
 * The dataset mirrors, tried in order; all hold the same paths.
 * @type {string[]}
 */
const HF_MIRRORS = [
  'https://huggingface.co/datasets/CraigFf/bmweb-etk/resolve/main/',
  'https://huggingface.co/datasets/VerilP0/bmweb-etk/resolve/main/',
  'https://huggingface.co/datasets/HarryG8/bmweb-etk/resolve/main/',
];

/**
 * The bmw-files dataset's mirrors (flash data, XDF library, wiring photos).
 * @type {string[]}
 */
const HF_FILES_MIRRORS = [
  'https://huggingface.co/datasets/CraigFf/bmw-files/resolve/main/',
  'https://huggingface.co/datasets/HarryG8/bmw-files/resolve/main/',
  'https://huggingface.co/datasets/VerilP0/bmw-files/resolve/main/',
];

/**
 * One folder of a mirrored dataset, on every mirror.
 * @param {string[]} mirrors
 * @param {string} folder - with its trailing slash
 * @returns {string[]}
 */
function hfFolderMirrors(mirrors, folder) {
  return mirrors.map((m) => m + folder);
}

/**
 * Every URL one dataset file might be at: the local copy first, then each mirror.
 * @param {string} rel - path under the dataset root
 * @param {string} [localPrefix] - local path when not 'data/' + rel
 * @param {string[]} [mirrors] - default HF_MIRRORS
 * @returns {string[]}
 */
function hfUrls(rel, localPrefix, mirrors) {
  const base = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  const local = localPrefix == null ? `data/${rel}` : localPrefix;
  return [
    `${base}/${local}`.replace(/([^:])\/\//g, '$1/'),
    ...(mirrors || HF_MIRRORS).map((m) => m + rel),
  ];
}

/**
 * Fetch one dataset file from the first source that answers.
 * @param {string} rel - path under the dataset root
 * @param {object} [opts] - `local` path, `mirrors` list, and `as`: 'json'
 *   (default), 'text', 'bytes', 'response' or 'gzjson'
 * @returns {Promise<any|null>} null when no source answered
 */
async function hfFetchFirst(rel, opts) {
  const o = opts || {};
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : typeof window !== 'undefined' && window.fetch
        ? window.fetch.bind(window)
        : typeof fetch === 'function'
          ? fetch
          : null;
  if (!real) return null;
  for (const u of hfUrls(rel, o.local, o.mirrors)) {
    try {
      const r = await real(u);
      if (!r || !r.ok) continue;
      if (o.as === 'response') return r;
      if (o.as === 'bytes') return new Uint8Array(await r.arrayBuffer());
      if (o.as === 'text') return await r.text();
      if (o.as === 'gzjson') {
        const bytes = new Uint8Array(await r.arrayBuffer());
        const isGz = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
        const text = isGz
          ? fflate.strFromU8(fflate.gunzipSync(bytes))
          : new TextDecoder('utf-8').decode(bytes);
        return JSON.parse(text);
      }
      return await r.json();
    } catch (e) {
      /* try the next source */
    }
  }
  return null;
}

/**
 * A response's bytes, reporting them as they arrive.
 * @param {Response} r
 * @param {(loaded: number, total: number) => void} [onProgress]
 * @returns {Promise<Uint8Array>}
 */
async function hfBody(r, onProgress) {
  if (!onProgress || !r.body || !r.body.getReader)
    return new Uint8Array(await r.arrayBuffer());
  // a compressed transfer's length is not the length read
  const total = r.headers.get('content-encoding')
    ? 0
    : Number(r.headers.get('content-length')) || 0;
  const reader = r.body.getReader();
  const parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    onProgress(loaded, total);
  }
  const bytes = new Uint8Array(loaded);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  onProgress(loaded, loaded);
  return bytes;
}

/** Browser storage for program packs fetched from the mirrors. */
const HF_PACK_CACHE = 'bmweb-program-packs-v1';

/**
 * A program pack's bytes: the copy kept in the browser, else a local copy,
 * else the mirrors. A pack's file name carries its version, so a kept copy
 * never goes stale; older versions of it are dropped when a new one is kept.
 * @param {string} rel - path under the dataset root, e.g. 'winkfp/program-5.3.1.bin.gz'
 * @param {(loaded: number, total: number) => void} [onProgress] - bytes here so far; total is 0 while unknown
 * @returns {Promise<Uint8Array|null>} null when no source answered
 */
async function hfFetchPack(rel, onProgress) {
  const key = HF_MIRRORS[0] + rel;
  let cache;
  try {
    cache = await caches.open(HF_PACK_CACHE);
    const hit = await cache.match(key);
    if (hit) {
      const kept = new Uint8Array(await hit.arrayBuffer());
      if (onProgress) onProgress(kept.length, kept.length);
      return kept;
    }
  } catch {
    cache = null;
  }
  const r = await hfFetchFirst(rel, { as: 'response' });
  if (!r) return null;
  const bytes = await hfBody(r, onProgress);
  const local =
    typeof location !== 'undefined' &&
    (!r.url || new URL(r.url, location.href).origin === location.origin);
  if (cache && !local) {
    // the part of the name before its version: 'winkfp/program-'
    const stem = rel.replace(/-\d[^/]*$/, '-');
    try {
      for (const old of await cache.keys())
        if (old.url !== key && old.url.startsWith(HF_MIRRORS[0] + stem))
          await cache.delete(old);
      await cache.put(key, new Response(bytes.slice()));
    } catch {
      /* not kept; fetched again next time */
    }
  }
  return bytes;
}

/**
 * Unpacked .ista bundles by chassis: path inside to bytes.
 * @type {Map<string, Map<string, Uint8Array>>}
 */
const ISTA_BUNDLES = new Map();

/** Chassis whose bundle failed to load, so it is asked for once. */
const ISTA_BUNDLE_MISS = new Set();

/**
 * One chassis's ISTA data as a single archive, downloaded and unpacked once.
 * @param {string} chassis
 * @returns {Promise<Map<string, Uint8Array>|null>} null when none ships
 */
async function istaBundle(chassis) {
  const id = String(chassis || '').toUpperCase();
  if (!id) return null;
  if (ISTA_BUNDLES.has(id)) return ISTA_BUNDLES.get(id);
  if (ISTA_BUNDLE_MISS.has(id)) return null;
  if (typeof fflate === 'undefined') return null;
  const bytes = await hfFetchFirst(`ista/bundles/${id}.ista`, { as: 'bytes' });
  if (!bytes) {
    ISTA_BUNDLE_MISS.add(id);
    return null;
  }
  let files;
  try {
    files = fflate.unzipSync(bytes);
  } catch (e) {
    ISTA_BUNDLE_MISS.add(id);
    return null;
  }
  const map = new Map(Object.entries(files));
  ISTA_BUNDLES.set(id, map);
  return map;
}

/**
 * A folder of packed archives under data/, in an offline build that has them.
 * @param {string} folder - 'ista', 'wiring' or 'docs'
 * @returns {ReturnType<typeof bmwebPacks.archives>|null}
 */
function dataPackedFolder(folder) {
  if (
    typeof bmwebPacks === 'undefined' ||
    typeof fzstd === 'undefined' ||
    typeof fflate === 'undefined' ||
    !bmwebPacks.wanted()
  )
    return null;
  const base = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  return bmwebPacks.folder(
    `${base}/data/${folder}/packs`,
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window),
    fzstd.decompress
  );
}

/**
 * One file out of a packed ISTA bundle.
 * @param {string} id - chassis, upper case
 * @param {string} rel - path inside the bundle
 * @returns {Promise<Response|null|undefined>} undefined when the bundle is
 *   not packed; null when the file is missing or unreadable
 */
async function istaPackedFile(id, rel) {
  const istaPacked = dataPackedFolder('ista');
  if (!istaPacked) return undefined;
  let hit;
  try {
    hit = await istaPacked.file(`${id}.ista`, rel);
  } catch (e) {
    // Treat a bad pack as a missing file, never the wrong bytes.
    console.error(`ISTA data ${id}/${rel}: ${e.message}`);
    return null;
  }
  if (!hit) return hit;
  // Re-wrap .gz members as stored gzip, since readers gunzip them.
  return new Response(
    hit.gz ? fflate.gzipSync(hit.bytes, { level: 0 }) : hit.bytes,
    { status: 200 }
  );
}

/**
 * One file out of a chassis's ISTA bundle; null lets callers fall back to loose files.
 * @param {string} chassis
 * @param {string} rel - path inside the bundle
 * @returns {Promise<Response|null>}
 */
async function istaBundleFile(chassis, rel) {
  const packed = await istaPackedFile(
    String(chassis || '').toUpperCase(),
    String(rel || '')
  );
  if (packed !== undefined) return packed;
  const map = await istaBundle(chassis);
  const body = map && map.get(String(rel || ''));
  if (!body) return null;
  return new Response(body, { status: 200 });
}

// For the ES-module screens.
globalThis.HF_MIRRORS = HF_MIRRORS;
globalThis.dataPackedFolder = dataPackedFolder;
globalThis.HF_FILES_MIRRORS = HF_FILES_MIRRORS;
