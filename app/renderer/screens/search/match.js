/**
 * @file Search matcher: query to ranked results grouped by chassis and module.
 * Every query word must appear as a substring, in German or English.
 */

/* exported SEARCH_MAX_RESULTS, searchTerms, searchEntryText, searchRank, searchRun */

/** Max rows rendered. */
const SEARCH_MAX_RESULTS = 200;

const SEARCH_MIN_QUERY = 2;

/** Term equals a job name. */
const SCORE_JOB_EXACT = 60;

/** Term starts a word in the label or title. */
const SCORE_WORD_START = 24;

/** Term inside the label or title. */
const SCORE_LABEL = 12;

/** Term only in captions or result keys. */
const SCORE_WEAK = 3;

/** Keys rank above screens. */
const SCORE_IS_KEY = 8;

/** Entries that send a job. */
const SCORE_HAS_JOB = 4;

/** Module no car carries: findable but not openable, so ranked last. */
const SCORE_NO_CAR = -20;

/**
 * @typedef {object} SearchHit
 * @property {SearchEntry} entry
 * @property {SearchModule} module
 * @property {number} score - higher is better
 * @property {string} label
 * @property {string} sub - screen title, or ''
 * @property {string[]} jobs
 */

/**
 * @typedef {object} SearchModuleGroup
 * @property {SearchModule} module
 * @property {SearchHit[]} hits - best first
 */

/**
 * @typedef {object} SearchChassisGroup
 * @property {string} chassis - '' for a module no car carries
 * @property {SearchModuleGroup[]} modules - best first
 * @property {number} total
 */

/**
 * @typedef {object} SearchResult
 * @property {SearchChassisGroup[]} groups - best first
 * @property {number} total - matching rows overall
 * @property {number} shown - rows placed in groups
 */

/**
 * Split a query into words.
 * @param {string} q
 * @returns {string[]} lower-case; empty if the query is too short
 */
function searchTerms(q) {
  const s = String(q || '')
    .toLowerCase()
    .trim();
  if (s.length < SEARCH_MIN_QUERY) return [];
  return s.split(/\s+/).filter(Boolean);
}

/**
 * An entry's searchable text: naming fields (strong) and the rest (weak).
 * @param {SearchEntry} e
 * @param {SearchModule} mod
 * @returns {{strong: string, weak: string, jobs: string[]}} lower-case
 */
function searchEntryText(e, mod) {
  const strong = [e.l, e.e, e.ti, e.tie]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  // Module names are weak so they narrow without outranking the key.
  const weak = [
    e.c,
    e.ce,
    (e.k || []).join(' '),
    e.s,
    e.m,
    mod.sgbd,
    mod.label,
    mod.code,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const jobs = (e.j || []).map((j) => j.toLowerCase());
  return { strong, weak, jobs };
}

/**
 * Score an entry against the query words.
 * @param {SearchEntry} e
 * @param {SearchModule} mod
 * @param {string[]} terms
 * @returns {number} 0 when any word is missing
 */
function searchRank(e, mod, terms) {
  const { strong, weak, jobs } = searchEntryText(e, mod);
  const jobText = jobs.join(' ');
  let score = 0;
  for (const t of terms) {
    if (jobs.includes(t)) {
      score += SCORE_JOB_EXACT;
      continue;
    }
    const at = strong.indexOf(t);
    if (at >= 0) {
      const boundary = at === 0 || !/[a-z0-9]/.test(strong[at - 1]);
      score += boundary ? SCORE_WORD_START : SCORE_LABEL;
      continue;
    }
    if (weak.indexOf(t) >= 0 || jobText.indexOf(t) >= 0) {
      score += SCORE_WEAK;
      continue;
    }
    return 0;
  }
  if (e.t === 'k') score += SCORE_IS_KEY;
  if (e.j && e.j.length) score += SCORE_HAS_JOB;
  if (!(mod.chassis || []).length) score += SCORE_NO_CAR;
  // A penalty never turns a match into a non-match.
  return score > 0 ? score : 1;
}

/**
 * The row's name, English first.
 * @param {SearchEntry} e
 * @returns {string}
 */
function searchHitLabel(e) {
  return e.e || e.l || e.tie || e.ti || e.s || e.m || '';
}

/**
 * The row's subtitle: the screen title, unless it is the label.
 * @param {SearchEntry} e
 * @param {string} label
 * @returns {string}
 */
function searchHitSub(e, label) {
  const t = e.tie || e.ti || '';
  return t && t !== label ? t : '';
}

/**
 * Run a query and group hits by chassis, then module; a shared module's
 * hits appear under each chassis.
 * @param {SearchIndex|null} index
 * @param {string} q
 * @param {{max?: number, chassis?: string}} [opts] - row cap, chassis filter
 * @returns {SearchResult}
 */
function searchRun(index, q, opts = {}) {
  const empty = { groups: [], total: 0, shown: 0 };
  const terms = searchTerms(q);
  if (!index || !terms.length) return empty;
  const max = opts.max || SEARCH_MAX_RESULTS;
  const only = opts.chassis ? String(opts.chassis).toUpperCase() : '';
  const mods = index.modules || [];

  const scored = [];
  for (const e of index.entries || []) {
    const mod = mods[e.i];
    if (!mod) continue;
    if (only && !(mod.chassis || []).includes(only)) continue;
    const score = searchRank(e, mod, terms);
    if (!score) continue;
    scored.push({ e, mod, score });
  }
  scored.sort((a, b) => b.score - a.score);

  // Maps keep the best-first insertion order.
  /** @type {Map<string, Map<string, SearchModuleGroup>>} */
  const byChassis = new Map();
  let shown = 0;
  let total = 0;
  for (const { e, mod, score } of scored) {
    const cars = (mod.chassis || []).length ? mod.chassis : [''];
    const targets = only ? [only] : cars;
    total += targets.length;
    if (shown >= max) continue;
    const label = searchHitLabel(e);
    const hit = {
      entry: e,
      module: mod,
      score,
      label,
      sub: searchHitSub(e, label),
      jobs: e.j || [],
    };
    for (const c of targets) {
      if (shown >= max) break;
      let mm = byChassis.get(c);
      if (!mm) byChassis.set(c, (mm = new Map()));
      let g = mm.get(mod.sgbd);
      if (!g) mm.set(mod.sgbd, (g = { module: mod, hits: [] }));
      g.hits.push(hit);
      shown++;
    }
  }

  const groups = [];
  for (const [chassis, mm] of byChassis) {
    const modules = [...mm.values()];
    groups.push({
      chassis,
      modules,
      total: modules.reduce((n, g) => n + g.hits.length, 0),
    });
  }
  return { groups, total, shown };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SEARCH_MAX_RESULTS,
    searchTerms,
    searchEntryText,
    searchRank,
    searchRun,
  };
}
