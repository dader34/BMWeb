// Control unit tree data: ISTA's per-series bus topology (modules, buses,
// grid cells), with an index mapping chassis to trees.

/** Buses ISTA never draws. */
const ECU_TREE_HIDDEN = new Set(['UNKNOWN', 'VIRTUAL', 'NONE', 'INTERNAL']);

/**
 * @typedef {object} EcuTreeEcu
 * @property {string} name - box label
 * @property {number} addr - diagnostic address
 * @property {number[]} [addrs] - every address on the cell, once drawn
 * @property {{name: string, addr: number, groups: string[]}[]} [slots] - cell members, once drawn
 * @property {string[]} groups - lower-case group SGBDs
 * @property {string} bus
 * @property {number} col
 * @property {number} row - root is row 0
 */

/**
 * @typedef {object} EcuTreeBus
 * @property {string} bus
 * @property {number} col - column the line runs in
 * @property {boolean} paintToRoot - line reaches the root row
 * @property {boolean} connectOnlyRight - only the column to its right hangs on it
 * @property {boolean} vertical
 * @property {boolean} horizontal
 */

/**
 * @typedef {object} EcuTree
 * @property {string} series
 * @property {string} mainSgbd
 * @property {EcuTreeEcu[]} ecus
 * @property {EcuTreeBus[]} buses
 */

/**
 * @typedef {object} EcuTreeIndex
 * @property {number} version
 * @property {Object<string, {ecus: number, buses: string[], mainSgbd: string}>} trees
 * @property {Object<string, string>} chassis - chassis id -> tree name
 */

/** @type {EcuTreeIndex|null} */
let ecuTreeIndexCache = null;
/** @type {Map<string, EcuTree|null>} tree name -> tree */
const ecuTreeCache = new Map();

/**
 * Fetch a tree file, local copy first.
 * @param {string} rel
 * @returns {Promise<object|null>}
 */
async function ecuTreeFetchJson(rel) {
  return hfFetchFirst(`ista/ecu-tree/${rel}`);
}

/**
 * The tree index.
 * @returns {Promise<EcuTreeIndex|null>}
 */
async function ecuTreeIndex() {
  if (ecuTreeIndexCache) return ecuTreeIndexCache;
  if (window.__ecuTreeIndexLoading) return window.__ecuTreeIndexLoading;
  window.__ecuTreeIndexLoading = (async () => {
    const idx = await ecuTreeFetchJson('index.json');
    ecuTreeIndexCache = idx && idx.trees ? idx : null;
    return ecuTreeIndexCache;
  })();
  return window.__ecuTreeIndexLoading;
}

/**
 * A chassis's tree name, or null.
 * @param {string} chassis
 * @returns {Promise<string|null>}
 */
async function ecuTreeNameFor(chassis) {
  const idx = await ecuTreeIndex();
  if (!idx) return null;
  return idx.chassis[String(chassis).toUpperCase()] || null;
}

/**
 * A chassis's tree buses, from the index alone.
 * @param {string} chassis
 * @returns {Promise<string[]>} empty when no tree
 */
async function ecuTreeBusesFor(chassis) {
  const idx = await ecuTreeIndex();
  const name = idx && idx.chassis[String(chassis).toUpperCase()];
  const tree = name && idx.trees[name];
  return (tree && tree.buses) || [];
}

/** scan-extras.json: {CHASSIS: [{group, label}]}. */
let ecuTreeExtrasCache = null;

/**
 * Groups INPA scans that the tree draws as one box (left/right pairs).
 * @param {string} chassis
 * @returns {Promise<{group: string, label: string}[]>}
 */
async function ecuTreeScanExtras(chassis) {
  if (!ecuTreeExtrasCache) {
    const j = await ecuTreeFetchJson('scan-extras.json').catch(() => null);
    ecuTreeExtrasCache = (j && j.extras) || {};
  }
  return ecuTreeExtrasCache[String(chassis).toUpperCase()] || [];
}

/**
 * A chassis's tree.
 * @param {string} chassis
 * @returns {Promise<EcuTree|null>}
 */
async function ecuTreeForChassis(chassis) {
  const name = await ecuTreeNameFor(chassis);
  if (!name) return null;
  if (ecuTreeCache.has(name)) return ecuTreeCache.get(name) || null;
  const tree = await ecuTreeFetchJson(`${name}.json`);
  const ok = tree && Array.isArray(tree.ecus) ? tree : null;
  ecuTreeCache.set(name, ok);
  return ok;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ECU_TREE_HIDDEN,
    ecuTreeFetchJson,
    ecuTreeBusesFor,
    ecuTreeForChassis,
    ecuTreeScanExtras,
  };
}
