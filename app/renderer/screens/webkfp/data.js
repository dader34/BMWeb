// WebKFP data: programming scripts, SGBDs and error texts from data/kfp, and
// the SP-Daten flash files from the build, Hugging Face, or an imported folder.

/* exported WKFP_ERR_FLASH, wkfpHasData, wkfpScript, WKFP_JOB_PASSES, wkfpSpdIndex, wkfpRemoteFile, wkfpFamilies, wkfpCoapi, wkfpModuleFiles, wkfpText */

/** WinKFP's error for a failed programming. */
const WKFP_ERR_FLASH = { code: 211, text: 'Error on flash programming!' };
/** Script loads per module. @type {Map<string, Promise<object>>} */
const wkfpScripts = new Map();
/** COAPI error texts. @type {Promise<Record<string, string>>|null} */
let wkfpCoapiTexts = null;
/**
 * Whether this build has the programming engine and scripts.
 * @returns {Promise<boolean>}
 */
async function wkfpHasData() {
  if (typeof kfp === 'undefined' || typeof kfpDaten === 'undefined')
    return false;
  try {
    const r = await fetch('data/kfp/families.json', { method: 'HEAD' });
    return !!(r && r.ok);
  } catch (e) {
    return false;
  }
}
/**
 * Load a module's programming script and its SGBD.
 * @param {KfpModule} mod
 * @returns {Promise<object>}
 * @throws {Error} When the build lacks it.
 */
function wkfpScript(mod) {
  // expert mode may pair any PABD with any P-SGBD
  const key = `${mod.pabd}|${mod.sgbd}`;
  if (!wkfpScripts.has(key)) {
    const p = (async () => {
      const [exec, code, tables] = await Promise.all([
        webFetchJson(`data/kfp/${mod.pabd}.json`),
        webFetchGz(`data/kfp/${mod.sgbd}.job-code.json.gz`),
        webFetchGz(`data/kfp/${mod.sgbd}.tables.json.gz`),
      ]);
      const missing = [
        !exec && `data/kfp/${mod.pabd}.json (${mod.pabd.toUpperCase()}.IPO)`,
        !code &&
          `data/kfp/${mod.sgbd}.job-code.json.gz (${mod.sgbd.toUpperCase()}.PRG)`,
      ].filter(Boolean);
      if (missing.length)
        throw new Error(`could not load ${missing.join(' or ')}`);
      webProvideJobCode(mod.sgbd, code, tables || {});
      return exec;
    })();
    // retry a failed load next time
    p.catch(() => wkfpScripts.delete(key));
    wkfpScripts.set(key, p);
  }
  return wkfpScripts.get(key);
}
/**
 * SP-Daten sources in order: local, packed mirrors, loose mirrors. The layout
 * that serves the index serves every other file.
 * @type {string[][]}
 */
const WKFP_SPD_LAYOUTS = [
  [
    `${typeof WEB_BASE === 'string' ? WEB_BASE : ''}/data/sp-daten/`.replace(
      /([^:])\/\//g,
      '$1/'
    ),
  ],
  hfFolderMirrors(HF_FILES_MIRRORS, 'sp-daten-packed/'),
  hfFolderMirrors(HF_FILES_MIRRORS, 'sp-daten/'),
];
/** Layout the index came from. @type {string[]|null} */
let wkfpSpdLayout = null;
/**
 * Exchange limit for one flash job; a busy module is polled long (~3.5 min).
 */
const WKFP_JOB_PASSES = 2048;
/** Cache for fetched SP-Daten files. */
const WKFP_SPD_CACHE = 'bmweb-webkfp-spdaten-v1';
/** Online index. @type {Promise<object|null>|null} */
let wkfpSpdIndexP = null;
/**
 * Packed layout: file path -> pack and place. Empty when loose.
 * @type {Map<string, {pack: string, place: number}>}
 */
const wkfpSpdPlaces = new Map();
/**
 * The last opened pack.
 * @type {{name: string, pack: Promise<{read: (place: number) =>
 *   {name: string, bytes: Uint8Array}}>}|null}
 */
let wkfpSpdPackHeld = null;
/**
 * Fetch a file from the first source that has it.
 * @param {string} rel - Path under the layout's folder.
 * @param {string[][]} layouts
 * @returns {Promise<{buf: ArrayBuffer, layout: string[]}|null>}
 */
async function wkfpSpdGet(rel, layouts) {
  // bypass the /api shim
  const real = typeof webRealFetch === 'function' ? webRealFetch : fetch;
  for (const layout of layouts) {
    for (const base of layout) {
      try {
        const r = await real(base + rel);
        if (r && r.ok) return { buf: await r.arrayBuffer(), layout };
      } catch (e) {
        /* next source */
      }
    }
  }
  return null;
}
/**
 * One stored file (loose file or pack) from the first source that has it.
 * @param {string} rel - Path under sp-daten/.
 * @returns {Promise<ArrayBuffer>}
 * @throws {Error} When no source answered.
 */
async function wkfpSpdRaw(rel) {
  const isIndex = rel === 'index.json';
  if (!isIndex && !wkfpSpdLayout) await wkfpSpdIndex();
  // cache loose files only; the index and packs are not cached
  const keep = !isIndex && !rel.startsWith('packs/');
  const key = WKFP_SPD_LAYOUTS[2][0] + rel;
  let cache = null;
  if (keep && typeof caches !== 'undefined') {
    try {
      cache = await caches.open(WKFP_SPD_CACHE);
      const hit = await cache.match(key);
      if (hit) return await hit.arrayBuffer();
    } catch (e) {
      cache = null;
    }
  }
  // packs beside the index; loose files beside the index and online
  const loose = WKFP_SPD_LAYOUTS[2];
  let layouts;
  if (isIndex) layouts = WKFP_SPD_LAYOUTS;
  else if (rel.startsWith('packs/'))
    layouts = wkfpSpdLayout ? [wkfpSpdLayout] : [];
  else
    layouts =
      wkfpSpdLayout &&
      wkfpSpdLayout !== loose &&
      wkfpSpdLayout !== WKFP_SPD_LAYOUTS[1]
        ? [wkfpSpdLayout, loose]
        : [loose];
  const got = await wkfpSpdGet(rel, layouts);
  if (got) {
    if (isIndex) wkfpSpdLayout = got.layout;
    if (cache) cache.put(key, new Response(got.buf.slice(0))).catch(() => {});
    return got.buf;
  }
  throw new Error(
    `${rel} is not in this build and could not be fetched from Hugging Face`
  );
}
/**
 * One SP-Daten file, from its pack or loose.
 * @param {string} rel - Path under sp-daten/.
 * @returns {Promise<ArrayBuffer>}
 * @throws {Error} When unavailable or its checksum fails.
 */
async function wkfpSpdFetch(rel) {
  if (rel !== 'index.json' && !wkfpSpdPlaces.size) await wkfpSpdIndex();
  const where = wkfpSpdPlaces.get(rel);
  if (!where) return wkfpSpdRaw(rel);
  if (!wkfpSpdPackHeld || wkfpSpdPackHeld.name !== where.pack) {
    const name = where.pack;
    const pack = wkfpSpdRaw(`packs/${name}`).then((b) => {
      if (typeof fzstd === 'undefined')
        throw new Error(
          'The zstd library (vendor/fzstd) is not loaded in this build.'
        );
      return kfpDaten.openPack(new Uint8Array(b), fzstd.decompress);
    });
    wkfpSpdPackHeld = { name, pack };
    pack.catch(() => {
      if (wkfpSpdPackHeld && wkfpSpdPackHeld.name === name)
        wkfpSpdPackHeld = null;
    });
  }
  // read() checks length and CRC-32
  const file = (await wkfpSpdPackHeld.pack).read(where.place);
  return file.bytes.buffer;
}
/**
 * The SP-Daten index: files and sizes per module and chassis.
 * @returns {Promise<{modules: Record<string, Record<string, {path: string,
 *   table: string, files: Record<string, number>}>>}|null>} null offline.
 */
function wkfpSpdIndex() {
  if (!wkfpSpdIndexP) {
    wkfpSpdIndexP = wkfpSpdRaw('index.json')
      .then(async (b) => {
        const index = JSON.parse(new TextDecoder().decode(b));
        wkfpSpdPlaces.clear();
        if (Array.isArray(index.packs))
          for (const byChassis of Object.values(index.modules || {}))
            for (const entry of Object.values(byChassis))
              for (const [name, at] of Object.entries(entry.at || {}))
                wkfpSpdPlaces.set(entry.path + name, {
                  pack: index.packs[at[0]],
                  place: at[1],
                });
        // add families left out of the packs from the online loose index
        if (Array.isArray(index.packs) && (index.leftOut || []).length) {
          const more = await wkfpSpdGet('index.json', [WKFP_SPD_LAYOUTS[2]]);
          if (more) {
            try {
              const online = JSON.parse(new TextDecoder().decode(more.buf));
              for (const [family, byChassis] of Object.entries(
                online.modules || {}
              )) {
                if (!index.leftOut.includes(family)) continue;
                index.modules[family] = index.modules[family] || {};
                for (const [chassis, entry] of Object.entries(byChassis))
                  if (!index.modules[family][chassis])
                    index.modules[family][chassis] = entry;
              }
            } catch (e) {
              /* keep the build's index */
            }
          }
        }
        return index;
      })
      .catch(() => null);
    // retry next time if it failed
    wkfpSpdIndexP.then((i) => {
      if (!i) wkfpSpdIndexP = null;
    });
  }
  return wkfpSpdIndexP;
}
/**
 * A File-like online file, fetched on first read.
 * @param {string} rel - Path under sp-daten/.
 * @param {string} name
 * @param {number} size
 * @returns {{name: string, size: number, remote: true,
 *   arrayBuffer: () => Promise<ArrayBuffer>}}
 */
function wkfpRemoteFile(rel, name, size) {
  let p = null;
  return {
    name,
    size,
    remote: true,
    arrayBuffer() {
      if (!p) {
        p = wkfpSpdFetch(rel);
        p.catch(() => (p = null));
      }
      return p;
    },
  };
}
/** @type {Promise<KfpModule[]>|null} */
let wkfpFamiliesP = null;
/**
 * Every module family this build has a script for.
 * @returns {Promise<KfpModule[]>}
 */
function wkfpFamilies() {
  if (!wkfpFamiliesP) {
    wkfpFamiliesP = webFetchJson('data/kfp/families.json').then((list) =>
      Array.isArray(list) && list.length
        ? list.map(kfp.moduleOf)
        : Object.values(kfp.MODULES)
    );
  }
  return wkfpFamiliesP;
}
/** @returns {Promise<Record<string, string>>} COAPI error number -> text. */
function wkfpCoapi() {
  if (!wkfpCoapiTexts)
    wkfpCoapiTexts = webFetchJson('data/kfp/coapierr.json').then(
      (t) => t || {}
    );
  return wkfpCoapiTexts;
}
/**
 * A module's files among imported ones: the folder holding its ZB table.
 * @param {KfpModule} mod
 * @param {File[]} picked
 * @returns {{table: File, files: Map<string, File>}|null}
 */
function wkfpModuleFiles(mod, picked) {
  const rel = (f) => (f.webkitRelativePath || f.name).replace(/\\/g, '/');
  const table = picked.find((f) => {
    const parts = rel(f).split('/');
    if (parts.pop().toUpperCase() !== mod.table.toUpperCase()) return false;
    const dir = parts.length ? parts[parts.length - 1].toUpperCase() : '';
    return dir === mod.folder.toUpperCase() || parts.length <= 1;
  });
  if (!table) return null;
  const dir = rel(table).split('/').slice(0, -1).join('/');
  const files = new Map();
  for (const f of picked) {
    const parts = rel(f).split('/');
    const name = parts.pop();
    if (parts.join('/') === dir) files.set(name, f);
  }
  return { table, files };
}
/** @param {File} f @returns {Promise<string>} latin-1 text. */
async function wkfpText(f) {
  return new TextDecoder('latin1').decode(await f.arrayBuffer());
}
