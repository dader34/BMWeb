/**
 * @file Parts catalogue data: per-chassis .etk archives (tree.json plus
 * drawings), the vehicle tree, car photos and image URLs. Local data/etk/
 * first, else the hosted dataset; a packed offline build stores pictures
 * under data/etk/img/<first two chars>/.
 */

/* global fflate */
import { etkMergeLines } from './lines.mjs';
import { etkRulesMerge } from './rules.mjs';
import {
  dispChassis,
  hfFetchFirst,
  hfMirrors,
  inlineEtk,
  packedFolder,
  realFetch,
  webBase,
} from './shell.mjs';

/**
 * One part row on a diagram.
 * @typedef {object} EtkPart
 * @property {string} pos - callout number
 * @property {string} sachnr - 7-digit part number
 * @property {string} [pre] - 4-digit prefix of the 11-digit number
 * @property {string} name
 * @property {number[]} [fit] - variant indices it fits; absent = all
 */

/**
 * One parts drawing with its parts list.
 * @typedef {object} EtkDiagram
 * @property {string} btnr - diagram number
 * @property {string} name
 * @property {string} [img] - image under img/
 * @property {EtkPart[]} parts
 */

/**
 * A named list of diagrams inside a main group.
 * @typedef {object} EtkGroup
 * @property {string} name
 * @property {EtkDiagram[]} diagrams
 */

/**
 * A main group.
 * @typedef {object} EtkMainGroup
 * @property {string} hg - two-digit number ("11" = engine)
 * @property {string} name
 * @property {string} [icon] - image under img/
 * @property {EtkGroup[]} groups
 */

/**
 * One vehicle the catalogue can be filtered to.
 * @typedef {object} EtkVariant
 * @property {string} [model] - "325i"
 * @property {string} [body] - Lim, Tou, Cou, Cab...
 * @property {string} [motor] - "M54"
 * @property {string} [steer] - 'L' or 'R'
 * @property {string} [gear] - 'A' auto, 'M' manual, 'N' not split
 * @property {string|number} [date] - introduction, YYYYMMDD
 */

/**
 * One chassis's tree.json.
 * @typedef {object} EtkTree
 * @property {string} chassis
 * @property {EtkMainGroup[]} [maingroups]
 * @property {EtkVariant[]} [variants]
 */

/**
 * A loaded chassis archive.
 * @typedef {object} EtkBundle
 * @property {EtkTree} tree
 * @property {Map<string, Uint8Array>} files - by path ("img/319345.jpg"); empty when packed
 * @property {Set<string>} [images] - packed build: picture names
 */

/**
 * A callout rectangle: number, then x1, y1, x2, y2 in image pixels.
 * @typedef {[string, number, number, number, number]} EtkHotspot
 */

/**
 * A chassis's callout rectangles file.
 * @typedef {object} EtkHotspotFile
 * @property {number} v - format version
 * @property {Record<string, EtkHotspot[]>} bt - btnr -> rectangles
 */

/**
 * Download progress; `total` is 0 when unknown.
 * @typedef {(loaded: number, total: number) => void} EtkProgressFn
 */

/**
 * [steer, gear, introduction YYYYMMDD, mospid].
 * @typedef {[string, string, string, string]} EtkVehicleRow
 */

/**
 * chassis -> body -> model -> variant rows.
 * @typedef {Record<string, Record<string, Record<string, EtkVehicleRow[]>>>} EtkVehicleTree
 */

/** @type {Map<string, EtkBundle>} */
const ETK_CACHE = new Map();

/** @type {string[]|null} */
let etkChassisIds = null;

/**
 * Base URL of the hosted ETK data (first mirror).
 * @returns {string}
 */
function etkHfBase() {
  return (
    hfMirrors()[0] ||
    'https://huggingface.co/datasets/CraigFf/bmweb-etk/resolve/main/'
  );
}

const ETK_LOCAL_DIR = '/data/etk/';

/**
 * The browser's own fetch, unwrapped.
 * @returns {typeof fetch}
 */
function etkFetch() {
  return realFetch();
}

/**
 * URL of one ETK data file, local or hosted.
 * @param {string} rel - e.g. "E46.etk"
 * @param {boolean} local
 * @returns {string}
 */
function etkDataUrl(rel, local) {
  if (local) {
    const base = webBase();
    return `${base}${ETK_LOCAL_DIR}${rel}`;
  }
  return `${etkHfBase()}${rel}`;
}

/**
 * Fetch one ETK data file, local first, then hosted.
 * @param {string} rel
 * @returns {Promise<{ resp: Response, url: string }|null>}
 */
export async function etkFetchFirst(rel) {
  const resp = await hfFetchFirst(rel, {
    as: 'response',
    local: `data/etk/${rel}`,
  });
  return resp ? { resp, url: resp.url } : null;
}

/**
 * Load and cache one chassis's parts archive; an inline copy wins.
 * @param {string} chassisId - any case
 * @param {EtkProgressFn} [onProgress]
 * @returns {Promise<EtkBundle>}
 * @throws {Error} when no copy is found
 */
export async function loadEtk(chassisId, onProgress) {
  const id = chassisId.toUpperCase();
  if (ETK_CACHE.has(id)) return ETK_CACHE.get(id);
  let bytes;
  /** @type {Set<string>|null} */
  let images = null;
  let tree;
  let files;
  const inline = inlineEtk() ? inlineEtk()[id] : null;
  const packed = inline ? null : packedFolder('etk');
  if (packed && (await packed.has(`${id}.etk`))) {
    // Packed build: pictures load only when shown.
    const [t, names] = await Promise.all([
      packed.file(`${id}.etk`, 'tree.json'),
      packed.file(`${id}.etk`, 'img.json'),
    ]);
    if (!t) throw new Error(`no parts data for ${dispChassis(id)}`);
    tree = JSON.parse(new TextDecoder().decode(t.bytes));
    images = new Set(
      names ? JSON.parse(new TextDecoder().decode(names.bytes)) : []
    );
    files = new Map();
    if (onProgress) onProgress(1, 1);
  } else {
    if (inline) {
      const bin = atob(inline);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      const hit = await etkFetchFirst(`${id}.etk`);
      if (!hit) throw new Error(`no parts data for ${dispChassis(id)}`);
      bytes = await readWithProgress(hit.resp, onProgress);
    }
    const unzipped = fflate.unzipSync(bytes);
    tree = JSON.parse(new TextDecoder().decode(unzipped['tree.json']));
    files = new Map(Object.entries(unzipped));
  }
  // Optional line validity file.
  if (typeof etkMergeLines === 'function') {
    const side = await loadEtkLines(id);
    if (side) etkMergeLines(tree, side);
  }
  // Optional line filter rules file.
  if (typeof etkRulesMerge === 'function') {
    const side = await loadEtkRules(id);
    if (side) etkRulesMerge(tree, side);
  }
  const data = { tree, files };
  if (images) data.images = images;
  ETK_CACHE.set(id, data);
  return data;
}

/** @type {Map<string, Promise<object|null>>} */
const ETK_LINES_CACHE = new Map();

/**
 * Load and cache one chassis's line validity file; null when missing.
 * @param {string} chassisId - any case
 * @returns {Promise<object|null>}
 */
function loadEtkLines(chassisId) {
  const id = String(chassisId || '').toUpperCase();
  if (ETK_LINES_CACHE.has(id)) return ETK_LINES_CACHE.get(id);
  const p = hfFetchFirst(`${id}.lines.json.gz`, {
    as: 'gzjson',
    local: `data/etk/${id}.lines.json.gz`,
  })
    .then((data) => (data && data.ln ? data : null))
    .catch(() => null);
  ETK_LINES_CACHE.set(id, p);
  return p;
}

/** @type {Map<string, Promise<object|null>>} */
const ETK_RULES_CACHE_FILES = new Map();

/**
 * Load and cache one chassis's line filter rules; null when missing.
 * @param {string} chassisId - any case
 * @returns {Promise<object|null>}
 */
function loadEtkRules(chassisId) {
  const id = String(chassisId || '').toUpperCase();
  if (ETK_RULES_CACHE_FILES.has(id)) return ETK_RULES_CACHE_FILES.get(id);
  const p = hfFetchFirst(`${id}.rules.json.gz`, {
    as: 'gzjson',
    local: `data/etk/${id}.rules.json.gz`,
  })
    .then((data) => (data && data.dg ? data : null))
    .catch(() => null);
  ETK_RULES_CACHE_FILES.set(id, p);
  return p;
}

/** @type {Map<string, Promise<EtkHotspotFile|null>>} */
const ETK_HS_CACHE = new Map();

/**
 * Load and cache one chassis's callout rectangles; null when missing.
 * @param {string} chassisId - any case
 * @returns {Promise<EtkHotspotFile|null>}
 */
export function loadEtkHotspots(chassisId) {
  const id = String(chassisId || '').toUpperCase();
  if (ETK_HS_CACHE.has(id)) return ETK_HS_CACHE.get(id);
  const p = hfFetchFirst(`${id}.hs.json.gz`, {
    as: 'gzjson',
    local: `data/etk/${id}.hs.json.gz`,
  })
    .then((data) => (data && data.bt ? data : null))
    .catch(() => null);
  ETK_HS_CACHE.set(id, p);
  return p;
}

/**
 * Read a response body, reporting progress.
 * @param {Response} resp
 * @param {EtkProgressFn} [onProgress]
 * @returns {Promise<Uint8Array>}
 */
export async function readWithProgress(resp, onProgress) {
  const total = Number(resp.headers.get('content-length')) || 0;
  if (!resp.body || !resp.body.getReader || !onProgress) {
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (onProgress) onProgress(buf.length, buf.length);
    return buf;
  }
  const reader = resp.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/**
 * Every chassis with a parts archive, sorted.
 * @returns {Promise<string[]>}
 */
export async function etkChassisList() {
  if (etkChassisIds) return etkChassisIds;
  if (inlineEtk()) {
    etkChassisIds = Object.keys(inlineEtk()).sort();
    return etkChassisIds;
  }
  const real = etkFetch();
  const tryIndex = async (local) => {
    try {
      const r = await real(etkDataUrl('index.json', local));
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };
  const idx = (await tryIndex(true)) || (await tryIndex(false));
  etkChassisIds = Array.isArray(idx) ? idx.slice().sort() : [];
  return etkChassisIds;
}

// ---- vehicle tree ----

/** @type {EtkVehicleTree|null} */
let etkVehicles = null;

/**
 * Load and cache vehicles.json.
 * @returns {Promise<EtkVehicleTree>}
 * @throws {Error} when unreachable
 */
export async function loadVehicles() {
  if (etkVehicles) return etkVehicles;
  const hit = await etkFetchFirst('vehicles.json');
  if (!hit) throw new Error('vehicle data not available');
  etkVehicles = await hit.resp.json();
  return etkVehicles;
}

/** @type {Record<string, string>|null} "<chassis>_<body>" -> photo file */
let etkThumbs = null;

let etkThumbsBase = '';

/**
 * Load and cache the car photo index; empty when missing.
 * @returns {Promise<Record<string, string>>}
 */
export async function loadEtkThumbs() {
  if (etkThumbs) return etkThumbs;
  const hit = await etkFetchFirst('thumbs/thumbs.json');
  if (hit) {
    etkThumbs = await hit.resp.json();
    etkThumbsBase = hit.url.replace(/thumbs\.json$/, '');
    return etkThumbs;
  }
  etkThumbs = {};
  return etkThumbs;
}

/**
 * URL of the car photo for a chassis and body, if any.
 * @param {string|null} chassis
 * @param {string|null} body
 * @returns {string|null}
 */
export function etkThumbUrl(chassis, body) {
  const name =
    etkThumbs && chassis && body ? etkThumbs[`${chassis}_${body}`] : null;
  return name ? `${etkThumbsBase}${name}` : null;
}

/** @type {Map<string, string>} "<chassis>/<ref>" -> URL */
const ETK_IMG_URLS = new Map();

/**
 * URL an <img> can show for an image ref ("319345.jpg").
 * @param {EtkBundle} data
 * @param {string|undefined} ref - file name under img/
 * @returns {string|null}
 */
export function etkImageUrl(data, ref) {
  if (!ref) return null;
  const key = data.tree.chassis + '/' + ref;
  if (ETK_IMG_URLS.has(key)) return ETK_IMG_URLS.get(key);
  if (data.images) {
    // Absolute URL so a print window can load it.
    if (!data.images.has(ref)) return null;
    const head = ref.slice(0, 2).toLowerCase();
    const shard = /^[a-z0-9]{2}$/.test(head) ? head : '_';
    const at = `${webBase()}/data/etk/img/${shard}/${encodeURIComponent(ref)}`;
    const url =
      typeof location !== 'undefined' ? new URL(at, location.href).href : at;
    ETK_IMG_URLS.set(key, url);
    return url;
  }
  const bytes = data.files.get(`img/${ref}`);
  if (!bytes) return null;
  const ext = ref.split('.').pop().toLowerCase();
  const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  ETK_IMG_URLS.set(key, url);
  return url;
}
