/**
 * @file Wrappers for what the parts catalogue uses from the classic renderer.
 * The only file here using globals; each is read when called, not at load,
 * so node tests can import the modules.
 */

/* global view, sbLeft, sbRight, APP_NAME, CHASSIS_TAG, WEB_BASE, BMWEB_ETK, lastScreen:writable */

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

/** @returns {string} app name */
export const appName = () =>
  typeof APP_NAME === 'string' ? APP_NAME : 'BMWeb';

/**
 * @param {string} id - chassis code
 * @returns {string} brand tag, or ''
 */
export const chassisTag = (id) =>
  typeof CHASSIS_TAG === 'object' && CHASSIS_TAG ? CHASSIS_TAG[id] || '' : '';

/** @returns {string} web root ('' in the app) */
export const webBase = () => (typeof WEB_BASE === 'string' ? WEB_BASE : '');

/** @returns {Object<string, string>|null} inline archives of an offline export */
export const inlineEtk = () =>
  typeof BMWEB_ETK === 'object' && BMWEB_ETK ? BMWEB_ETK : null;

/**
 * The browser's own fetch, unwrapped.
 * @returns {typeof fetch}
 */
export const realFetch = () =>
  typeof g.webRealFetch === 'function'
    ? g.webRealFetch
    : window.fetch.bind(window);

/**
 * Set the screen a reload returns to.
 * @param {() => void} fn
 * @returns {void}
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
export const inpaMode = () => g.inpaMode();
export const openModal = (...a) => g.openModal(...a);
export const errorBlock = (...a) => g.errorBlock(...a);
export const printDoc = (opts) => g.printDoc(opts);
export const printImage = (...a) => g.printImage(...a);
export const printTable = (...a) => g.printTable(...a);
export const makeDropdown = (opts) => g.makeDropdown(opts);
export const makeListBox = (opts) => g.makeListBox(opts);

// ---- other screens ----
export const showChassis = (...a) => g.showChassis(...a);
export const showApps = (...a) => g.showApps(...a);
export const showGarage = (...a) => g.showGarage(...a);

// ---- garage (optional) ----
export const garageCars = () =>
  typeof g.garageCars === 'function' ? g.garageCars() : [];
export const garageCarLabel = (car) =>
  typeof g.garageCarLabel === 'function' ? g.garageCarLabel(car) : null;
export const garageFindByVin = (vin) =>
  typeof g.garageFindByVin === 'function' ? g.garageFindByVin(vin) : null;

// ---- router ----
export const routeSetEtkDiagram = (...a) => {
  if (typeof g.routeSetEtkDiagram === 'function') g.routeSetEtkDiagram(...a);
};
export const routeSetFiltered = (...a) => {
  if (typeof g.routeSetFiltered === 'function') g.routeSetFiltered(...a);
};

// ---- data fetcher ----
/**
 * One dataset file, local first, then each mirror.
 * @param {string} rel
 * @param {object} [opts] - `local`, `as`
 * @returns {Promise<any|null>}
 */
export const hfFetchFirst = (rel, opts) => g.hfFetchFirst(rel, opts);

/**
 * A packed folder under data/ in an offline build, else null.
 * @param {string} folder
 * @returns {{has: (archive: string) => Promise<boolean>,
 *   file: (archive: string, member: string) =>
 *     Promise<{bytes: Uint8Array, gz: boolean}|null|undefined>}|null}
 */
export const packedFolder = (folder) =>
  typeof g.dataPackedFolder === 'function' ? g.dataPackedFolder(folder) : null;
/** @returns {string[]} dataset mirrors */
export const hfMirrors = () => g.HF_MIRRORS || [];
