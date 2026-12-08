/**
 * @file Wiring archive access: fetches and caches a car's .wiring archive
 * (schematics and descriptions), reads its documents, and fetches photos.
 */

import {
  api,
  dispChassis,
  fflate,
  hfFilesMirrors,
  hfFolderMirrors,
  inlineWiring,
  packedFolder,
  realFetch,
  webBase,
} from './shell.mjs';

/**
 * A tree node: a folder (children) or a document leaf (doc).
 * @typedef {Object} WiringTreeNode
 * @property {string} name
 * @property {string} [doc] - Document id of a leaf.
 * @property {string} [kind] - A WIRING_KIND_LABEL key.
 * @property {WiringTreeNode[]} [children]
 */

/**
 * A loaded .wiring archive.
 * @typedef {Object} WiringArchive
 * @property {WiringTreeNode} tree
 * @property {Map<string, Uint8Array>} files - Members by path (read so far,
 *   when packed).
 * @property {{reader: any, name: string}} [packed] - Set when read from an
 *   offline build's packs.
 * @property {Map<string, string>} [imgUrls] - Photo blob URLs by path.
 */

/**
 * A leaf for search and prev/next.
 * @typedef {Object} WiringIndexEntry
 * @property {string} name
 * @property {string} kind
 * @property {string} doc
 * @property {string[]} trail - Folder names above, top down.
 */

/**
 * A document ready to show.
 * @typedef {Object} WiringDocContent
 * @property {'svg' | 'html'} type
 * @property {string} text
 */

/** @type {Map<string, WiringArchive>} chassis -> archive */
export const WIRING_CACHE = new Map();

/**
 * Document kinds and their labels, in display order.
 * @type {Object<string, string>}
 */
export const WIRING_KIND_LABEL = {
  schematic: 'Wiring diagram',
  location: 'Component location',
  connector: 'Connector view',
  pins: 'Pin assignment',
  specs: 'Specifications',
  test: 'Test procedure',
  description: 'Description',
  measurement: 'Measurement',
  help: 'Help',
  document: 'Document',
};

/**
 * The network fetch, bypassing the /api shim.
 * @returns {typeof fetch}
 */
export function wiringRealFetch() {
  return realFetch();
}

/**
 * URL of a shipped data file.
 * @param {string} path - Under data/.
 * @returns {string}
 */
export function wiringDataUrl(path) {
  const base = webBase();
  return `${base}/data/${path}`;
}

/**
 * Base64 to bytes.
 * @param {string} b64
 * @returns {Uint8Array}
 */
export function wiringBase64Bytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * An archive's location in an offline build's packs, if any.
 * @param {string} path - Under data/.
 * @returns {{reader: any, name: string} | null}
 */
function wiringPacked(path) {
  const cut = path.indexOf('/');
  const reader = cut > 0 ? packedFolder(path.slice(0, cut)) : null;
  return reader ? { reader, name: path.slice(cut + 1) } : null;
}

/**
 * Load these members into `data.files` for a packed archive; unreadable ones
 * are left out, never shown wrong.
 * @param {WiringArchive} data
 * @param {string[]} paths
 * @returns {Promise<void>}
 */
export async function wiringNeed(data, paths) {
  if (!data || !data.packed) return;
  for (const path of paths) {
    if (data.files.has(path)) continue;
    try {
      const hit = await data.packed.reader.file(data.packed.name, path);
      if (hit)
        data.files.set(
          path,
          hit.gz ? fflate.gzipSync(hit.bytes, { level: 0 }) : hit.bytes
        );
    } catch (e) {
      console.error(`${data.packed.name}/${path}: ${e.message}`);
    }
  }
}

/**
 * Load and unzip a data archive: inlined copy, packs, or network.
 * @param {string} path - Under data/.
 * @param {string | null} inline - Base64 archive, or null.
 * @param {string} missing - Error message when not shipped.
 * @returns {Promise<{tree: any, files: Map<string, Uint8Array>}>}
 */
export async function wiringFetchArchive(path, inline, missing) {
  let bytes;
  if (inline) {
    bytes = wiringBase64Bytes(inline);
  } else {
    // packs: read the tree now, documents on open
    const packed = wiringPacked(path);
    if (packed && (await packed.reader.has(packed.name))) {
      const tree = await packed.reader.file(packed.name, 'tree.json');
      if (!tree) throw new Error(missing);
      return {
        tree: JSON.parse(new TextDecoder().decode(tree.bytes)),
        files: new Map(),
        packed,
      };
    }
    const r = await wiringRealFetch()(wiringDataUrl(path));
    if (!r.ok) throw new Error(missing);
    bytes = new Uint8Array(await r.arrayBuffer());
  }
  const unzipped = fflate.unzipSync(bytes);
  const tree = JSON.parse(new TextDecoder().decode(unzipped['tree.json']));
  return { tree, files: new Map(Object.entries(unzipped)) };
}

/**
 * Whether a shipped data file exists.
 * @param {string} path - Under data/.
 * @returns {Promise<boolean>}
 */
export async function wiringDataExists(path) {
  try {
    const packed = wiringPacked(path);
    if (packed && (await packed.reader.has(packed.name))) return true;
    const r = await wiringRealFetch()(wiringDataUrl(path), { method: 'HEAD' });
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * Load a car's .wiring archive once.
 * @param {string} chassisId - Any case.
 * @returns {Promise<WiringArchive>}
 */
export async function loadWiring(chassisId) {
  const id = chassisId.toUpperCase();
  if (WIRING_CACHE.has(id)) return WIRING_CACHE.get(id);
  const inline = (inlineWiring() || {})[id] || null;
  const data = await wiringFetchArchive(
    `wiring/${id}.wiring`,
    inline,
    `no wiring data shipped for ${dispChassis(id)}`
  );
  WIRING_CACHE.set(id, data);
  return data;
}

/**
 * Whether this car has wiring data.
 * @param {string} chassisId - Any case.
 * @returns {Promise<boolean>}
 */
export async function hasWiring(chassisId) {
  const id = chassisId.toUpperCase();
  if (WIRING_CACHE.has(id)) return true;
  if (inlineWiring()) return !!inlineWiring()[id];
  return wiringDataExists(`wiring/${id}.wiring`);
}

/**
 * A document as SVG (schematic) or HTML (description), or null if absent.
 * @param {WiringArchive} data
 * @param {string} docId
 * @returns {WiringDocContent | null}
 */
export function wiringDoc(data, docId) {
  const svgz = data.files.get(`svg/${docId}.svgz`);
  if (svgz) {
    return { type: 'svg', text: fflate.strFromU8(fflate.gunzipSync(svgz)) };
  }
  const html = data.files.get(`doc/${docId}.html`);
  if (html) return { type: 'html', text: fflate.strFromU8(html) };
  return null;
}

// Photos not in the archive come from the mirrors, in folders named by the
// first two characters of the file name.
const wiringImgMirrors = () => hfFolderMirrors(hfFilesMirrors(), 'wiring/img/');
export const WIRING_IMG_CACHE = 'bmweb-wiring-images-v4'; // bump when the layout changes
/** Old cache name, deleted. */
export const WIRING_IMG_CACHE_OLD = 'bmacw-wiring-images-v4';

/**
 * One blob URL per image, reused.
 * @param {WiringArchive} data
 * @param {string} path - Image path as the document references it.
 * @param {Uint8Array | Blob} bytesOrBlob
 * @returns {string}
 */
export function wiringImageUrl(data, path, bytesOrBlob) {
  if (!data.imgUrls) data.imgUrls = new Map();
  let url = data.imgUrls.get(path);
  if (!url) {
    const blob =
      bytesOrBlob instanceof Blob
        ? bytesOrBlob
        : new Blob([bytesOrBlob], { type: 'image/png' });
    url = URL.createObjectURL(blob);
    data.imgUrls.set(path, url);
  }
  return url;
}

/**
 * Fetch and cache a photo not in the archive.
 * @param {string} name - File name.
 * @returns {Promise<Blob | null>}
 */
export async function wiringFetchImage(name) {
  const rel = `${name.slice(0, 2).toLowerCase()}/${name}`;
  const key = wiringImgMirrors()[0] + rel;
  /** @type {Cache | null} */
  let cache;
  try {
    cache = await caches.open(WIRING_IMG_CACHE);
    caches.delete(WIRING_IMG_CACHE_OLD).catch(() => {});
    const hit = await cache.match(key);
    if (hit) return hit.blob();
  } catch {
    // no Cache API: fetch uncached
    cache = null;
  }
  for (const mirror of wiringImgMirrors()) {
    try {
      const res = await fetch(mirror + rel);
      if (!res.ok) continue;
      if (cache) await cache.put(key, res.clone()).catch(() => {});
      return res.blob();
    } catch {
      // try the next mirror
    }
  }
  return null;
}

/**
 * Every leaf with its folder path, in tree order.
 * @param {WiringTreeNode} tree
 * @returns {WiringIndexEntry[]}
 */
export function wiringIndex(tree) {
  const out = [];
  (function walk(node, trail) {
    for (const c of node.children || []) {
      if (c.doc) out.push({ name: c.name, kind: c.kind, doc: c.doc, trail });
      else walk(c, [...trail, c.name]);
    }
  })(tree, []);
  return out;
}

/**
 * Chassis with wiring data, once probed.
 * @type {string[] | null}
 */
export let WIRING_CHASSIS = null;

/**
 * Chassis codes that ship a .wiring archive, probed once.
 * @returns {Promise<string[]>}
 */
export async function wiringChassisList() {
  if (WIRING_CHASSIS) return WIRING_CHASSIS;
  const ids = await api('/api/chassis').catch(() => []);
  const have = await Promise.all(ids.map((id) => hasWiring(id)));
  WIRING_CHASSIS = ids.filter((_, i) => have[i]);
  return WIRING_CHASSIS;
}

/**
 * Whether wiring is shipped for this chassis.
 * @param {string} chassis - Any case.
 * @returns {Promise<boolean>}
 */
export async function wiringHasChassis(chassis) {
  const shipped = await wiringChassisList();
  return shipped.some(
    (id) => String(id).toUpperCase() === String(chassis).toUpperCase()
  );
}
