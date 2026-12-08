/* exported istaPlanRows istaPlanAdd istaPlanSet istaPlanSetState
   istaPlanClear istaPlanGroupRows istaPlanSort ISTA_PLAN_KEY istaAblIndex
   istaAblLoad istaAblUrls istaPlanStateFor */
/* global Settings webRealFetch */

// The Test plan, stored per Garage car, and loading of the test modules
// behind its rows.

/** Settings key for the per-car test plans. */
const ISTA_PLAN_KEY = 'bmweb.ista.testplan';

/**
 * @typedef {object} IstaPlanRow
 * @property {string} id - module identifier (ABL-DIT-B1362_D6LDF)
 * @property {string} type - Type column, usually ABL
 * @property {string} title
 * @property {string} component - the heading it sits under
 * @property {number} priority - lower first
 * @property {string} state - none | performed | minimized | canceled | suspected
 * @property {string} [fault] - the fault code that added it
 * @property {object} [doc] - a linked document
 */

/**
 * Every plan, by car id.
 * @returns {Object<string, IstaPlanRow[]>}
 */
function istaPlanAll() {
  if (typeof Settings === 'undefined') return {};
  const raw = Settings.get(ISTA_PLAN_KEY, null);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

/**
 * One car's test plan.
 * @param {object|string|null} car - the GarageCar, or its id
 * @returns {IstaPlanRow[]} oldest first
 */
function istaPlanRows(car) {
  const id = car && typeof car === 'object' ? car.id : car;
  if (!id) return [];
  const rows = istaPlanAll()[id];
  return Array.isArray(rows) ? rows : [];
}

/**
 * Write one car's plan back.
 * @param {string} id - car id
 * @param {IstaPlanRow[]} rows
 * @returns {void}
 */
function istaPlanWrite(id, rows) {
  if (!id || typeof Settings === 'undefined') return;
  const all = istaPlanAll();
  if (rows && rows.length) all[id] = rows;
  else delete all[id];
  Settings.set(ISTA_PLAN_KEY, all);
}

/**
 * A row flattened to plain values for storage.
 * @param {IstaPlanRow} r
 * @returns {IstaPlanRow}
 */
function istaPlanRowOf(r) {
  return {
    id: String(r.id || ''),
    type: String(r.type || 'ABL'),
    title: String(r.title || r.id || ''),
    component: String(r.component || r.title || ''),
    // F (fault pattern) and M (manual) rank before every number.
    priority:
      r.priority === 'F' || r.priority === 'M'
        ? r.priority
        : r.priority == null
          ? 0
          : Number(r.priority),
    state: String(r.state || 'none'),
    fault: r.fault ? String(r.fault) : '',
    doc: r.doc || null,
    // diagnosis document, for rows from a fault pattern
    diag: r.diag || null,
    // owning diagnosis object; titles may repeat
    group: r.group ? String(r.group) : '',
  };
}

/**
 * The key that makes two rows the same work: one per component and document.
 * @param {IstaPlanRow} r
 * @returns {string}
 */
function istaPlanKeyOf(r) {
  return `${r.type || 'ABL'}\u0000${r.id || r.title}\u0000${r.group || ''}`;
}

/**
 * Add rows to a car's plan, skipping ones already there.
 * @param {object|string|null} car - the GarageCar, or its id
 * @param {IstaPlanRow[]} rows
 * @returns {number} how many were added
 */
function istaPlanAdd(car, rows) {
  const id = car && typeof car === 'object' ? car.id : car;
  if (!id || !Array.isArray(rows) || !rows.length) return 0;
  const have = istaPlanRows(id);
  const seen = new Set(have.map(istaPlanKeyOf));
  let added = 0;
  for (const r of rows) {
    if (!r) continue;
    const key = istaPlanKeyOf(r);
    if (seen.has(key)) continue;
    seen.add(key);
    have.push(istaPlanRowOf(r));
    added++;
  }
  if (added) istaPlanWrite(id, have);
  return added;
}

/**
 * Replace a car's plan; rows carried over keep their run state.
 * @param {object|string|null} car - the GarageCar, or its id
 * @param {IstaPlanRow[]} rows - the whole new plan
 * @returns {number} rows now in the plan
 */
function istaPlanSet(car, rows) {
  const id = car && typeof car === 'object' ? car.id : car;
  if (!id) return 0;
  const was = new Map();
  for (const r of istaPlanRows(id)) was.set(istaPlanKeyOf(r), r.state);
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r) continue;
    const key = istaPlanKeyOf(r);
    if (seen.has(key)) continue;
    seen.add(key);
    const row = istaPlanRowOf(r);
    // A state the caller set wins.
    if (row.state === 'none' && was.has(key)) row.state = was.get(key);
    out.push(row);
  }
  istaPlanWrite(id, out);
  return out.length;
}

/**
 * The plan state a finished module's result leaves the row in.
 * @param {string} result - the engine's verdict
 * @returns {string} none | performed | minimized | canceled | suspected
 */
function istaPlanStateFor(result) {
  switch (String(result || '')) {
    case 'Ok':
    case 'Verified':
    case 'Repaired':
      return 'performed';
    case 'NotOk':
      return 'suspected';
    case 'Unknown':
    case 'None':
      return 'minimized';
    default:
      return 'canceled';
  }
}

/**
 * Record a plan row's run state.
 * @param {object|string|null} car - the GarageCar, or its id
 * @param {string} rowId - module identifier
 * @param {string} state - none | performed | minimized | canceled | suspected
 * @returns {void}
 */
function istaPlanSetState(car, rowId, state) {
  const id = car && typeof car === 'object' ? car.id : car;
  if (!id || !rowId) return;
  const rows = istaPlanRows(id);
  let hit = false;
  for (const r of rows)
    if (r.id === rowId) {
      r.state = String(state || 'none');
      hit = true;
    }
  if (hit) istaPlanWrite(id, rows);
}

/**
 * Empty one car's plan.
 * @param {object|string|null} car - the GarageCar, or its id
 * @returns {void}
 */
function istaPlanClear(car) {
  const id = car && typeof car === 'object' ? car.id : car;
  if (id) istaPlanWrite(id, []);
}

/**
 * Stable sort by priority, ascending by default.
 * @param {IstaPlanRow[]} rows
 * @param {boolean} [desc] - largest first
 * @returns {IstaPlanRow[]} a new array
 */
function istaPlanSort(rows, desc) {
  const out = (rows || []).map((r, i) => [r, i]);
  out.sort((a, b) => {
    const d = (Number(a[0].priority) || 0) - (Number(b[0].priority) || 0);
    if (d) return desc ? -d : d;
    return a[1] - b[1];
  });
  return out.map((x) => x[0]);
}

/**
 * Rows grouped by component, each group taking its best priority.
 * @param {IstaPlanRow[]} rows - already sorted
 * @returns {object[]} the groups
 */
function istaPlanGroupRows(rows) {
  /** @type {Map<string, object>} */
  const by = new Map();
  for (const r of rows || []) {
    const key = r.group || r.component || r.title || '-';
    if (!by.has(key))
      by.set(key, {
        title: r.component || r.title || '-',
        priority: r.priority,
        rows: [],
      });
    const g = by.get(key);
    if (Number(r.priority) < Number(g.priority)) g.priority = r.priority;
    g.rows.push(r);
  }
  return [...by.values()];
}

/**
 * URLs to try for a module file, in order.
 * @param {string} rel - path under data/ista/abl/
 * @returns {string[]}
 */
function istaAblUrls(rel) {
  return hfUrls(`ista/abl/${rel}`);
}

/**
 * Fetch and gunzip one JSON under data/ista/abl/.
 * @param {string} rel - path under data/ista/abl/
 * @returns {Promise<object|null>} null when no source answers
 */
async function istaAblFetch(rel, chassis) {
  if (typeof fflate === 'undefined') return null;
  // The car's bundle first, then the loose files.
  if (chassis && typeof istaBundleFile === 'function') {
    const hit = await istaBundleFile(chassis, `abl/${rel}`);
    if (hit) {
      try {
        const bytes = new Uint8Array(await hit.arrayBuffer());
        const text = /\.gz$/.test(rel)
          ? new TextDecoder('utf-8').decode(fflate.gunzipSync(bytes))
          : new TextDecoder('utf-8').decode(bytes);
        return JSON.parse(text);
      } catch (e) {
        /* fall through to the loose layout */
      }
    }
  }
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : typeof window !== 'undefined' && window.fetch
        ? window.fetch.bind(window)
        : null;
  if (!real) return null;
  for (const u of istaAblUrls(rel)) {
    try {
      const r = await real(u);
      if (!r || !r.ok) continue;
      const bytes = new Uint8Array(await r.arrayBuffer());
      const text = /\.gz$/.test(rel)
        ? new TextDecoder('utf-8').decode(fflate.gunzipSync(bytes))
        : new TextDecoder('utf-8').decode(bytes);
      return JSON.parse(text);
    } catch (e) {
      /* try the next source */
    }
  }
  return null;
}

/**
 * The per-chassis module index: which modules apply and which faults point
 * at them.
 * @param {string} chassis - development code
 * @returns {Promise<object|null>}
 */
async function istaAblIndex(chassis) {
  const code = String(chassis || '').toUpperCase();
  if (!code) return null;
  return (
    (await istaAblFetch(`${code}.json.gz`, code)) ||
    (await istaAblFetch(`${code}.json`, code))
  );
}

/**
 * One recovered module's step graph.
 * @param {string} id - module identifier (ABL-DIT-B1362_D6LDF)
 * @returns {Promise<object|null>} null when not shipped
 */
async function istaAblLoad(id, chassis) {
  const name = String(id || '').trim();
  if (!name) return null;
  // Bundle, sharded pool, then flat; both spellings of the name.
  const names = [name, istaAblDllName(name)].filter(
    (n, i, a) => n && a.indexOf(n) === i
  );
  for (const n of names) {
    const hit =
      (await istaAblFetch(`${n}.json.gz`, chassis)) ||
      (await istaAblFetch(`${istaAblShard(n)}/${n}.json.gz`)) ||
      (await istaAblFetch(`${n}.json.gz`));
    if (hit) return hit;
  }
  return null;
}

/**
 * A module identifier in the pool's DLL spelling.
 * @param {string} id - ABL-IDE-ASC_MK60_E46
 * @returns {string} ABL_IDE_ASC_MK60_E46
 */
function istaAblDllName(id) {
  let s = String(id || '');
  for (let i = 0; i < 2; i++) s = s.replace('-', '_');
  return s;
}

/**
 * The pool shard a module lives in. Must match tools/ista/abl_batch.py.
 * @param {string} id - module identifier (ABL-DIT-B1362_D6LDF)
 * @returns {string} two lower-case hex digits
 */
function istaAblShard(id) {
  let h = 0;
  const s = String(id || '').replace(/_/g, '-');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return (h & 0xff).toString(16).padStart(2, '0');
}

if (typeof module !== 'undefined')
  module.exports = {
    istaAblDllName,
    ISTA_PLAN_KEY,
    istaPlanAll,
    istaPlanRows,
    istaPlanAdd,
    istaPlanSet,
    istaPlanSetState,
    istaPlanStateFor,
    istaPlanClear,
    istaPlanSort,
    istaPlanGroupRows,
    istaAblUrls,
    istaAblIndex,
    istaAblLoad,
  };
