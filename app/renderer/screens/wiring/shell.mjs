/**
 * @file The Wiring & Documents screen's bridge to the classic renderer's globals.
 * The only file here that reads globals; each export reads its global when
 * called, so node tests can import the modules without the shell.
 */

/* global view, sbLeft, sbRight, WEB_BASE, CHASSIS_TAG, BMWEB_WIRING, BMWEB_DOCS, lastScreen:writable */

const g = /** @type {any} */ (globalThis);

/**
 * The shell's DOM nodes, read on access.
 * @type {{view: HTMLElement, sbLeft: HTMLElement, sbRight: HTMLElement}}
 */
export const dom = {
  get view() {
    return view;
  },
  get sbLeft() {
    return sbLeft;
  },
  get sbRight() {
    return sbRight;
  },
};

/** @returns {string} the data's web root ('' in the app). */
export const webBase = () => (typeof WEB_BASE === 'string' ? WEB_BASE : '');

/**
 * @param {string} id - chassis code
 * @returns {string} brand tag, or ''
 */
export const chassisTag = (id) =>
  typeof CHASSIS_TAG === 'object' && CHASSIS_TAG ? CHASSIS_TAG[id] || '' : '';

/** @returns {Object<string, string>|null} the offline export's inline wiring archives. */
export const inlineWiring = () =>
  typeof BMWEB_WIRING === 'object' && BMWEB_WIRING ? BMWEB_WIRING : null;

/** @returns {Object<string, string>|null} the offline export's inline document archives. */
export const inlineDocs = () =>
  typeof BMWEB_DOCS === 'object' && BMWEB_DOCS ? BMWEB_DOCS : null;

/**
 * A packed archive folder under data/ in an offline build, else null.
 * @param {string} folder - the folder under data/
 * @returns {{has: (archive: string) => Promise<boolean>,
 *   file: (archive: string, member: string) =>
 *     Promise<{bytes: Uint8Array, gz: boolean}|null|undefined>}|null}
 */
export const packedFolder = (folder) =>
  typeof g.dataPackedFolder === 'function' ? g.dataPackedFolder(folder) : null;

/**
 * The browser's own fetch, unwrapped by the web shim.
 * @returns {typeof fetch}
 */
export const realFetch = () =>
  typeof g.webRealFetch === 'function'
    ? g.webRealFetch
    : window.fetch.bind(window);

/**
 * Remember the screen a reload comes back to.
 * @param {() => void} fn - redraws the current screen
 * @returns {() => void}
 */
export function setLastScreen(fn) {
  lastScreen = fn;
  return lastScreen;
}

// ---- UI helpers ----
export const esc = (s) => g.esc(s);
export const head = (...a) => g.head(...a);
export const dispChassis = (id) => g.dispChassis(id);
export const setCrumbs = (items) => g.setCrumbs(items);
export const setActions = (...a) => g.setActions(...a);
export const screenOwner = () => g.screenOwner();
export const stagger = (...a) => g.stagger(...a);
export const inpaMode = () =>
  typeof g.inpaMode === 'function' ? !!g.inpaMode() : false;
export const inpaTheme = () =>
  typeof g.inpaTheme === 'function' ? !!g.inpaTheme() : false;
export const errorBlock = (...a) => g.errorBlock(...a);
export const printDoc = (opts) => g.printDoc(opts);
export const printHtml = (...a) => g.printHtml(...a);
export const printSvg = (...a) => g.printSvg(...a);
/** Tooltips on a subtree, when available. */
export const tipify = (el) => {
  if (typeof g.tipify === 'function') g.tipify(el);
};
/** A body code's label, or ''. */
export const bodyLabel = (code) =>
  typeof g.bodyLabel === 'function' ? g.bodyLabel(code) : '';
export const renderTpChapter = (...a) => g.renderTpChapter(...a);

// ---- settings ----
export const Settings = {
  get: (...a) => g.Settings.get(...a),
  set: (...a) => g.Settings.set(...a),
};

// ---- other screens ----
export const showChassis = (...a) => g.showChassis(...a);
export const showApps = (...a) => g.showApps(...a);
/** @returns {boolean} whether the parts catalogue's VIN decoder is loaded. */
export const hasVinDecoder = () =>
  !!(g.etk && typeof g.etk.showVinDecoder === 'function');
export const showVinDecoder = (...a) => g.etk.showVinDecoder(...a);

// ---- router ----
export const routeSetWiringDoc = (...a) => {
  if (typeof g.routeSetWiringDoc === 'function') g.routeSetWiringDoc(...a);
};
export const routeSetDocsDoc = (...a) => {
  if (typeof g.routeSetDocsDoc === 'function') g.routeSetDocsDoc(...a);
};
export const routeSetFiltered = (...a) => {
  if (typeof g.routeSetFiltered === 'function') g.routeSetFiltered(...a);
};

// ---- tech-data rule evaluator ----
export const techDataRuleEval = (...a) => g.techDataRuleEval(...a);
export const techDataComposeRule = (...a) => g.techDataComposeRule(...a);
export const techDataCarFacts = (...a) => g.techDataCarFacts(...a);
export const techDataCountry = (...a) => g.techDataCountry(...a);
export const techDataRuleFactsLoad = (...a) => g.techDataRuleFactsLoad(...a);

// ---- data fetcher, API, fflate ----
/** @returns {boolean} whether the mirror-aware fetcher is loaded. */
export const hasHfFetch = () => typeof g.hfFetchFirst === 'function';
export const hfFetchFirst = (rel, opts) => g.hfFetchFirst(rel, opts);
export const hfFolderMirrors = (...a) => g.hfFolderMirrors(...a);
/** @returns {string[]} the bmw-files dataset mirrors */
export const hfFilesMirrors = () => g.HF_FILES_MIRRORS || [];
export const api = (...a) => g.api(...a);
/** @returns {boolean} whether the inflater library is loaded. */
export const hasFflate = () => typeof g.fflate !== 'undefined';
export const fflate = {
  strFromU8: (...a) => g.fflate.strFromU8(...a),
  gunzipSync: (...a) => g.fflate.gunzipSync(...a),
  gzipSync: (...a) => g.fflate.gzipSync(...a),
  unzipSync: (...a) => g.fflate.unzipSync(...a),
};
