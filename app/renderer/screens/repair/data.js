/**
 * @file Repair instruction data: per-chassis index, group tree, document
 * bodies and picture URLs, from data/ista/repair/ (local copy, then mirrors).
 * Documents flagged `unsure` show on every chassis.
 */

/* exported repairIndex, repairIndexPresent, repairBody, repairPicUrl, repairPicShard, repairGroupTree, repairDocsIn, repairDocsUnder, repairBrowserTree, repairSearch, repairFindDoc, repairDocNumber, repairBodyIndex */

/** Max search results. */
const REPAIR_SEARCH_CAP = 500;

/**
 * Document body text by id, loaded for body search.
 * @type {Map<string, string>}
 */
let repairBodyText = new Map();

/** The chassis whose body text is loaded. */
let repairBodyChassis = null;

/**
 * Load a chassis's body-text index once.
 * @param {string} chassis
 * @returns {Promise<boolean>} false when there is none
 */
async function repairBodyIndex(chassis) {
  const code = String(chassis || '').toUpperCase();
  if (!code) return false;
  if (repairBodyChassis === code && repairBodyText.size) return true;
  repairBodyChassis = code;
  repairBodyText = new Map();
  try {
    // Gzipped; unpack here.
    const real =
      typeof webRealFetch === 'function'
        ? webRealFetch
        : window.fetch.bind(window);
    let raw = null;
    for (const u of repairUrls(`${code}/search-index.json.gz`)) {
      try {
        const r = await real(u);
        if (!r || !r.ok) continue;
        const bytes = new Uint8Array(await r.arrayBuffer());
        if (typeof fflate === 'undefined') return false;
        raw = JSON.parse(
          new TextDecoder('utf-8').decode(fflate.gunzipSync(bytes))
        );
        break;
      } catch (e) {
        /* try the next source */
      }
    }
    // Another chassis was asked for meanwhile.
    if (!raw || repairBodyChassis !== code) return false;
    for (const [id, text] of Object.entries(raw))
      repairBodyText.set(String(id), String(text || ''));
  } catch (e) {
    return false;
  }
  return repairBodyText.size > 0;
}

/** The chassis whose index is loaded. */
let repairChassisLoaded = null;
/** @type {object|null} */
let repairIndexCache = null;
/** @type {Map<string, object|null>} shard name -> bodies */
const repairBodyCache = new Map();
/** @type {Promise<object|null>|null} */
let repairLoading = null;

/**
 * The URLs to try for a repair file, local first.
 * @param {string} rel - path under data/ista/repair/
 * @returns {string[]}
 */
function repairUrls(rel) {
  return hfUrls(`ista/repair/${rel}`);
}

/**
 * Fetch one repair JSON file; null if no source has it.
 * @param {string} rel - path under data/ista/repair/
 * @returns {Promise<object|null>}
 */
async function repairFetchJson(rel) {
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window);
  for (const u of repairUrls(rel)) {
    try {
      const r = await real(u);
      if (r && r.ok) return await r.json();
    } catch (e) {
      /* try the next source */
    }
  }
  return null;
}

/**
 * A chassis's index (group tree and documents), cached.
 * @param {string} chassis - e.g. "E46"
 * @returns {Promise<object|null>}
 */
async function repairIndex(chassis) {
  const want = String(chassis || '').toUpperCase();
  if (!want) return null;
  if (repairChassisLoaded === want && repairIndexCache) return repairIndexCache;
  if (repairChassisLoaded === want && repairLoading) return repairLoading;
  repairChassisLoaded = want;
  repairIndexCache = null;
  repairBodyCache.clear();
  repairLoading = (async () => {
    const got = await repairFetchJson(`${want}/index.json`);
    const idx = got && Array.isArray(got.docs) ? got : null;
    // Another chassis may have been asked for meanwhile.
    if (repairChassisLoaded === want) {
      repairIndexCache = idx;
      // A failed load is tried again next time.
      if (!idx) repairLoading = null;
    }
    return idx;
  })();
  return repairLoading;
}

/**
 * Whether repair instructions exist for this chassis.
 * @param {string} chassis
 * @returns {Promise<boolean>}
 */
async function repairIndexPresent(chassis) {
  const idx = await repairIndex(chassis).catch(() => null);
  return !!(idx && idx.docs && idx.docs.length);
}

/**
 * One document's body, fetching its shard the first time.
 * @param {string} chassis
 * @param {object} doc - an index entry
 * @returns {Promise<object|null>}
 */
async function repairBody(chassis, doc) {
  if (!doc || !doc.shard) return null;
  const key = `${String(chassis).toUpperCase()}/${doc.shard}`;
  if (!repairBodyCache.has(key)) {
    const got = await repairFetchJson(
      `${String(chassis).toUpperCase()}/body/${doc.shard}.json`
    );
    if (!got) return null;
    repairBodyCache.set(key, got);
  }
  const shard = repairBodyCache.get(key);
  return (shard && shard[String(doc.id)]) || null;
}

/**
 * A picture's URL; pictures are shared across chassis.
 * @param {number|string} pic - stream id
 * @param {boolean} [hosted] - the mirror, not the local copy
 * @returns {string}
 */
function repairPicUrl(pic, hosted) {
  const urls = repairUrls(`pics/${repairPicShard(pic)}/${pic}.webp`);
  return hosted ? urls[1] : urls[0];
}

// Retry a failed picture against each other source (capture phase: image
// errors do not bubble).
if (typeof document !== 'undefined' && !window.__repairPicFallback) {
  window.__repairPicFallback = true;
  document.addEventListener(
    'error',
    (ev) => {
      const img = ev.target;
      if (!(img instanceof HTMLImageElement)) return;
      const m = /ista\/repair\/(pics\/[^?#]+)$/.exec(img.currentSrc || img.src);
      if (!m) return;
      const urls = repairUrls(m[1]);
      const tried = Number(img.dataset.picTry || 0) + 1;
      if (tried >= urls.length) return;
      img.dataset.picTry = String(tried);
      img.src = urls[tried];
    },
    true
  );
}

/**
 * A picture's folder: the last two digits of its id. Must match the extractor.
 * @param {number|string} pic
 * @returns {string}
 */
function repairPicShard(pic) {
  const id = String(pic);
  return id.length >= 2 ? id.slice(-2) : id.padStart(2, '0');
}

/**
 * A document's manual number ("61 31 040"): group, subgroup and job.
 * @param {object} doc
 * @returns {string} '' when parts are missing
 */
function repairDocNumber(doc) {
  if (!doc) return '';
  const parts = [doc.g, doc.s, doc.job]
    .filter((p) => p !== undefined && p !== null && String(p) !== '')
    // Drop the "..." placeholder.
    .filter((p) => !/^\.{2,}$/.test(String(p).trim()));
  if (parts.length < 2) return '';
  return parts.join(' ');
}

/**
 * The main groups, with subgroups and counts, in number order.
 * @param {object|null} idx
 * @returns {Array<object>}
 */
function repairGroupTree(idx) {
  const tree = (idx && idx.tree) || [];
  return tree.slice().sort((a, b) => {
    const na = Number(a.id);
    const nb = Number(b.id);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return String(a.id).localeCompare(String(b.id));
  });
}

/**
 * A copy of the index narrowed to one car; only a rule that is false drops
 * a document.
 * @param {object|null} idx
 * @param {object|null} car - GarageCar
 * @param {string} chassis
 * @returns {Promise<object|null>}
 */
async function repairNarrow(idx, car, chassis) {
  if (!idx || !Array.isArray(idx.docs)) return idx;
  if (
    typeof techDataCarKeys !== 'function' ||
    typeof techDataRuleApplies !== 'function'
  )
    return idx;
  const keys = await techDataCarKeys(car, chassis);
  if (!keys || !keys.ids || !keys.ids.size) return idx;
  const facts =
    typeof techDataVehicleFacts === 'function'
      ? await techDataVehicleFacts(car, chassis)
      : {};
  const docs = idx.docs.filter(
    (d) => d.unsure || techDataRuleApplies(d.rule, keys.ids, facts)
  );
  return {
    ...idx,
    docs,
    narrowed: {
      exact: keys.exact,
      typeKey: keys.typeKey,
      total: idx.docs.length,
    },
  };
}

/**
 * The documents in a group or subgroup, in job order.
 * @param {object|null} idx
 * @param {string|null} group - null for all
 * @param {string|null} sub - null for the whole group
 * @returns {object[]}
 */
function repairDocsIn(idx, group, sub) {
  const docs = (idx && idx.docs) || [];
  const rows = docs.filter(
    (d) =>
      (group == null || String(d.g) === String(group)) &&
      (sub == null || String(d.s) === String(sub))
  );
  return rows.sort((a, b) => {
    const ja = String(a.job || '');
    const jb = String(b.job || '');
    if (ja !== jb) return ja.localeCompare(jb);
    return String(a.title || '').localeCompare(String(b.title || ''));
  });
}

/**
 * Search documents; each term must appear in one of the ticked fields.
 * Body text matches only once its index is loaded.
 * @param {object|null} idx
 * @param {string} query
 * @param {{structures?: boolean, title?: boolean, number?: boolean}} where -
 *   fields to search
 * @returns {object[]} capped
 */
function repairSearch(idx, query, where) {
  const terms = String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!terms.length) return [];
  const opts = where || {};
  const docs = (idx && idx.docs) || [];
  // Group names by group id.
  const names = new Map();
  for (const g of repairGroupTree(idx)) {
    names.set(String(g.id), `${g.id} ${g.name || ''}`);
    for (const s of g.subs || [])
      names.set(`${g.id}/${s.id}`, `${s.id} ${s.name || ''}`);
  }
  const body = opts.document ? repairBodyText : null;
  const out = [];
  for (const d of docs) {
    const bits = [];
    if (opts.title !== false) bits.push(d.title || '');
    if (opts.structures)
      bits.push(names.get(String(d.g)) || '', names.get(`${d.g}/${d.s}`) || '');
    if (opts.number) bits.push(repairDocNumber(d), String(d.aw || ''));
    if (body) bits.push(body.get(String(d.id)) || '');
    const hay = bits.join(' ').toLowerCase();
    if (terms.every((t) => hay.includes(t))) out.push(d);
    if (out.length >= REPAIR_SEARCH_CAP) break;
  }
  return out;
}

/**
 * Every document under a node, children included.
 * @param {object|null} idx
 * @param {string[]|null} path - [group] or [group, subgroup]
 * @returns {object[]}
 */
function repairDocsUnder(idx, path) {
  if (!path || !path.length) return [];
  const group = String(path[0]);
  const sub = path.length > 1 ? String(path[1]) : null;
  return repairDocsIn(idx, group, sub);
}

/**
 * The group tree as browser nodes.
 * @param {object|null} idx
 * @returns {Array<object>} BrowserNode roots
 */
function repairBrowserTree(idx) {
  return repairGroupTree(idx).map((g) => ({
    id: String(g.id),
    num: String(g.id),
    label: g.name || '',
    n: g.n,
    kids: (g.subs || []).map((s) => ({
      id: String(s.id),
      // Group then subgroup ("2100").
      num: `${g.id}${s.id}`,
      label: s.name || '',
      n: s.n,
    })),
  }));
}

/**
 * One document by id, for reopening a deep link.
 * @param {object|null} idx
 * @param {string|number} id
 * @returns {object|null}
 */
function repairFindDoc(idx, id) {
  const docs = (idx && idx.docs) || [];
  const want = String(id);
  return docs.find((d) => String(d.id) === want) || null;
}

if (typeof window !== 'undefined') {
  window.repairIndexPresent = repairIndexPresent;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    REPAIR_SEARCH_CAP,
    repairNarrow,
    repairUrls,
    repairFetchJson,
    repairIndex,
    repairIndexPresent,
    repairBody,
    repairPicUrl,
    repairPicShard,
    repairDocNumber,
    repairGroupTree,
    repairDocsIn,
    repairDocsUnder,
    repairBrowserTree,
    repairSearch,
    repairFindDoc,
  };
}
