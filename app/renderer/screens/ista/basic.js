/**
 * @file Operations / New / Basic Features: open a vehicle without a VIN by
 * picking its features in three panes. Narrows ISTA's type keys (from
 * roots.json, typekeys.json, characteristics.json) to the chassis to open.
 */

/* exported istaBasicModel istaBasicRoots istaBasicHits istaBasicValues
   istaBasicChassis istaBasicRow istaBasicLoad istaBasicPresent
   istaPageBasic */

/** The feature whose value is the chassis (Development code). */
const ISTA_BASIC_CHASSIS_ROOT = '53088651';

/**
 * Features listed first, by root id; the rest follow.
 * @type {string[]}
 */
const ISTA_BASIC_ORDER = [
  '63685259', // Model series
  '53088651', // Development code
  '53046411', // Body
  '63826443', // Sales designation
  '53363595', // Engine
  '20000143363276', // Electrical machine, 8-digit
  '2000016666796', // Basic version
  '53508235', // Steering
  '64555275', // Transmission
  '53513611', // Model code
];

/** @type {object|null} the loaded model */
let istaBasicCache = null;
/** @type {Promise<object|null>|null} the in-flight load */
let istaBasicLoading = null;

/**
 * Fold the three files into one queryable model, value names resolved once.
 * @param {object|null} roots - root id to feature name
 * @param {object|null} typekeys - type key to {root id: [value ids]}
 * @param {object|null} chars - value id to its printed name
 * @returns {object|null} the model, or null when a file is missing
 */
function istaBasicModel(roots, typekeys, chars) {
  if (!roots || !typekeys || !chars) return null;
  /** @type {Array<{key: string, vals: Object<string, string>}>} */
  const keys = [];
  /** @type {Map<string, Set<string>>} root id -> the values it takes */
  const seen = new Map();
  for (const key of Object.keys(typekeys)) {
    const raw = typekeys[key] || {};
    /** @type {Object<string, string>} */
    const vals = {};
    for (const root of Object.keys(raw)) {
      const ids = raw[root] || [];
      const name = ids.length ? chars[String(ids[0])] : null;
      if (name == null) continue;
      vals[root] = String(name);
      if (!seen.has(root)) seen.set(root, new Set());
      seen.get(root).add(String(name));
    }
    keys.push({ key, vals });
  }
  /** @type {Array<{id: string, label: string}>} */
  const listed = [];
  const rank = (id) => {
    const i = ISTA_BASIC_ORDER.indexOf(id);
    return i < 0 ? ISTA_BASIC_ORDER.length : i;
  };
  for (const id of Object.keys(roots)) {
    if (!seen.has(id) || !seen.get(id).size) continue;
    listed.push({ id, label: String(roots[id]) });
  }
  listed.sort((a, b) => {
    const d = rank(a.id) - rank(b.id);
    if (d) return d;
    return a.label.localeCompare(b.label, 'en', { numeric: true });
  });
  return { roots: listed, keys, values: seen };
}

/**
 * The features on offer, in order.
 * @param {object|null} model - see istaBasicModel
 * @returns {Array<{id: string, label: string}>}
 */
function istaBasicRoots(model) {
  return model ? model.roots.slice() : [];
}

/**
 * Whether a type key carries every value picked so far.
 * @param {object} row - one type key's {root id: value}
 * @param {Array<[string, string]>} want - the picks, as pairs
 * @returns {boolean}
 */
function istaBasicFits(row, want) {
  for (const [root, val] of want) if (row.vals[root] !== val) return false;
  return true;
}

/**
 * The type keys matching the choices so far.
 * @param {object|null} model - see istaBasicModel
 * @param {Object<string, string>} picked - root id to value
 * @returns {object[]} the matching type key rows
 */
function istaBasicHits(model, picked) {
  if (!model) return [];
  const want = Object.entries(picked || {});
  if (!want.length) return model.keys.slice();
  return model.keys.filter((row) => istaBasicFits(row, want));
}

/**
 * The values one feature can still take, narrowed by the other choices only.
 * @param {object|null} model - see istaBasicModel
 * @param {Object<string, string>} picked - root id to value
 * @param {string} root - the feature being listed
 * @returns {string[]} its values, deduped and sorted naturally
 */
function istaBasicValues(model, picked, root) {
  if (!model) return [];
  const want = Object.entries(picked || {}).filter(([id]) => id !== root);
  const out = new Set();
  for (const row of model.keys) {
    const v = row.vals[root];
    if (v === undefined || out.has(v)) continue;
    if (istaBasicFits(row, want)) out.add(v);
  }
  return [...out].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

/**
 * A type key's chassis, or null when not recorded.
 * @param {object|null} row - a type key row
 * @returns {string|null}
 */
function istaBasicChassis(row) {
  const v = row && row.vals && row.vals[ISTA_BASIC_CHASSIS_ROOT];
  return v && v !== '-' ? v : null;
}

/**
 * One matched type key in the shape the opener wants.
 * @param {object|null} model - see istaBasicModel
 * @param {object|null} row - a type key row
 * @returns {object|null}
 */
function istaBasicRow(model, row) {
  if (!row) return null;
  const at = (id) => row.vals[id] || '';
  return {
    typeKey: row.key,
    chassis: istaBasicChassis(row) || '',
    model: at('63685259'),
    body: at('53046411'),
    motor: at('53363595'),
    sales: at('63826443'),
    mospid: at('53513611'),
    steer: at('53508235'),
    _year: '',
    _month: '',
  };
}

/**
 * Load the three files once and build the model.
 * @returns {Promise<object|null>} null when the files are absent
 */
function istaBasicLoad() {
  if (istaBasicCache) return Promise.resolve(istaBasicCache);
  if (istaBasicLoading) return istaBasicLoading;
  istaBasicLoading = (async () => {
    if (typeof techDataFetchJson !== 'function') return null;
    const [roots, typekeys, chars] = await Promise.all([
      techDataFetchJson('roots.json'),
      techDataFetchJson('typekeys.json'),
      techDataFetchJson('characteristics.json'),
    ]);
    // A file that did not load is asked for again next time.
    if (!roots || !typekeys || !chars) {
      istaBasicLoading = null;
      return null;
    }
    istaBasicCache = istaBasicModel(roots, typekeys, chars);
    return istaBasicCache;
  })();
  return istaBasicLoading;
}

/**
 * Whether the characteristic tree is available.
 * @returns {Promise<boolean>}
 */
async function istaBasicPresent() {
  const m = await istaBasicLoad().catch(() => null);
  return !!(m && m.roots.length);
}

/**
 * Draw Operations / New / Basic Features.
 * @param {HTMLElement} host - where to draw
 * @param {object} ctx - the shell's hooks
 * @param {object} [ctx.model] - a prebuilt model, for tests
 * @param {(n: number, row: object|null) => void} ctx.onChange - narrowed
 * @returns {Promise<void>}
 */
async function istaPageBasic(host, ctx) {
  const model =
    ctx && ctx.model !== undefined ? ctx.model : await istaBasicLoad();
  if (!host.isConnected && typeof document !== 'undefined') return;
  if (!model || !model.roots.length) {
    host.innerHTML =
      `<div class="irbf"><div class="irbf-pane"><div class="irbf-head">` +
      `Basic features</div><div class="irbf-list"><div class="irbf-none">` +
      `the vehicle characteristic tree is not in this build, so a vehicle ` +
      `cannot be described feature by feature here</div></div></div></div>`;
    if (ctx && ctx.onChange) ctx.onChange(0, null);
    return;
  }

  /** @type {Object<string, string>} */
  const picked = {};
  let active = model.roots[0].id;

  /** Redraw all three panes. */
  function paint() {
    const left = model.roots
      .map(
        (r) =>
          `<div class="irbf-row${r.id === active ? ' on' : ''}" ` +
          `data-c="${esc(r.id)}">${esc(r.label)}</div>`
      )
      .join('');

    const cur = model.roots.find((r) => r.id === active) || model.roots[0];
    const vals = istaBasicValues(model, picked, cur.id);
    const mid = vals
      .map(
        (v) =>
          `<div class="irbf-row${picked[cur.id] === v ? ' on' : ''}" ` +
          `data-v="${esc(v)}">${esc(v)}</div>`
      )
      .join('');

    const chosen = model.roots
      .map((r) => {
        const v = picked[r.id];
        return (
          `<div class="irbf-row${v ? ' has' : ''}" data-x="${esc(r.id)}">` +
          `<span class="irbf-k">${esc(r.label)}</span>` +
          (v ? `<span class="irbf-v">${esc(v)}</span>` : '') +
          `</div>`
        );
      })
      .join('');

    host.innerHTML =
      `<div class="irbf">` +
      `<div class="irbf-pane"><div class="irbf-head">Basic features</div>` +
      `<div class="irbf-list">${left}</div></div>` +
      `<div class="irbf-pane"><div class="irbf-head">${esc(cur.label)}</div>` +
      `<div class="irbf-list">${mid}</div></div>` +
      `<div class="irbf-pane irbf-sel">` +
      `<div class="irbf-head">Selected basic features</div>` +
      `<div class="irbf-list">${chosen}</div></div>` +
      `</div>`;

    host.querySelectorAll('[data-c]').forEach((el) => {
      el.onclick = () => {
        active = el.dataset.c;
        paint();
      };
    });
    host.querySelectorAll('[data-v]').forEach((el) => {
      el.onclick = () => {
        // Clicking the chosen value again clears it.
        if (picked[cur.id] === el.dataset.v) delete picked[cur.id];
        else picked[cur.id] = el.dataset.v;
        paint();
      };
    });
    host.querySelectorAll('[data-x]').forEach((el) => {
      el.onclick = () => {
        delete picked[el.dataset.x];
        paint();
      };
    });

    const hits = istaBasicHits(model, picked);
    if (ctx && ctx.onChange)
      ctx.onChange(
        hits.length,
        hits.length === 1 ? istaBasicRow(model, hits[0]) : null
      );
  }

  host._istaBasic = () => ({ picked, hits: istaBasicHits(model, picked) });
  paint();
}

if (typeof window !== 'undefined') {
  window.istaBasicPresent = istaBasicPresent;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ISTA_BASIC_CHASSIS_ROOT,
    ISTA_BASIC_ORDER,
    istaBasicModel,
    istaBasicRoots,
    istaBasicHits,
    istaBasicValues,
    istaBasicChassis,
    istaBasicRow,
    istaBasicLoad,
    istaBasicPresent,
    istaPageBasic,
  };
}
