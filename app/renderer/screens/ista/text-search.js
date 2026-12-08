/**
 * @file ISTA's Text Search over document titles, numbers, structure node
 * titles and body words, filtered for the car and capped at ISTA_SEARCH_MAX.
 */

/* exported ISTA_SEARCH_MAX istaSearchLoad istaSearchSynonyms istaSearchTerms
   istaSearchVariants istaSearchHolds istaSearchRun istaSearchContent
   istaSearchWordDocs istaSearchContentJoin istaSearchWords
   istaSearchShardOf */

const ISTA_SEARCH_MAX = 100;

/** Document types never listed. */
const ISTA_SEARCH_HIDDEN = new Set([
  'VUL',
  'GPI',
  'FKB',
  'ANL',
  'STG',
  'NEU',
  'BNT',
]);

/** @type {Map<string, Promise<object|null>>} chassis -> its index */
const istaSearchCache = new Map();
/** @type {Promise<object>|null} the synonym table */
let istaSearchSynCache = null;

/**
 * A chassis's search index, or null when none ships.
 * @param {string} chassis
 * @returns {Promise<{docs: Array, rules: object[]}|null>}
 */
function istaSearchLoad(chassis) {
  const key = String(chassis || '').toUpperCase();
  if (!key) return Promise.resolve(null);
  if (!istaSearchCache.has(key))
    istaSearchCache.set(
      key,
      typeof hfFetchFirst === 'function'
        ? hfFetchFirst(`ista/search/${key}.json.gz`, { as: 'gzjson' })
            .then((d) => (d && Array.isArray(d.docs) ? d : null))
            .catch(() => null)
        : Promise.resolve(null)
    );
  return istaSearchCache.get(key);
}

/**
 * The synonym table (upper-case term to synonyms), possibly empty.
 * @returns {Promise<Object<string, string[]>>}
 */
function istaSearchSynonyms() {
  if (!istaSearchSynCache)
    istaSearchSynCache =
      typeof hfFetchFirst === 'function'
        ? hfFetchFirst('ista/search/terms.json.gz', { as: 'gzjson' })
            .then((d) => d || {})
            .catch(() => ({}))
        : Promise.resolve({});
  return istaSearchSynCache;
}

/**
 * Split typed text into upper-case search terms, dropping quotes and brackets.
 * @param {string} text
 * @returns {string[]}
 */
function istaSearchTerms(text) {
  return String(text || '')
    .trim()
    .replace(/[';"\\()]/g, '')
    .trim()
    .split(' ')
    .filter((t) => t !== '')
    .map((t) => t.trim().toUpperCase());
}

/**
 * Each term with its synonyms.
 * @param {string[]} terms - istaSearchTerms output
 * @param {Object<string, string[]>} synonyms
 * @returns {string[][]} alternatives per term
 */
function istaSearchVariants(terms, synonyms) {
  return terms.map((t) => {
    const out = (synonyms[t] || []).map((s) => String(s).toUpperCase());
    if (!out.includes(t)) out.push(t);
    return out;
  });
}

/**
 * Whether a title holds every term or a synonym of it.
 * @param {string} title
 * @param {string[][]} variants - istaSearchVariants output
 * @returns {boolean}
 */
function istaSearchHolds(title, variants) {
  const text = String(title || '').toUpperCase();
  return variants.every((alts) => alts.some((a) => text.includes(a)));
}

/** @type {Map<string, Promise<object|null>>} shard key -> its words */
const istaSearchShards = new Map();
/** @type {Promise<number[]|null>|null} the indexed documents, in order */
let istaSearchContentIds = null;

/**
 * One file of the content index.
 * @param {string} rel - path under ista/search/content/
 * @returns {Promise<any|null>}
 */
function istaSearchContentFile(rel) {
  return typeof hfFetchFirst === 'function'
    ? hfFetchFirst(`ista/search/content/${rel}`, { as: 'gzjson' }).catch(
        () => null
      )
    : Promise.resolve(null);
}

/**
 * Lower-case words of a term, split as SQLite's FTS "simple" tokenizer does.
 * @param {string} text - a term or a synonym
 * @returns {string[]}
 */
function istaSearchWords(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^0-9a-z\u0080-\u{10ffff}]+/u)
    .filter((w) => w !== '');
}

/**
 * The content index file a word is looked up in.
 * @param {string} word - lower case
 * @returns {string} file name without extension
 */
function istaSearchShardOf(word) {
  const plain = (c) => /^[0-9a-z]$/.test(c);
  const chars = [...word];
  if (chars.length === 1) return `1${plain(chars[0]) ? chars[0] : '_'}`;
  return plain(chars[0]) && plain(chars[1]) ? chars[0] + chars[1] : '__';
}

/**
 * Document positions holding a word that begins with `prefix`.
 * @param {Object<string, number[]>|null} table - a shard: word -> first
 *   position, then gaps
 * @param {string} prefix - lower case
 * @param {boolean} [whole] - match the word exactly
 * @returns {Set<number>}
 */
function istaSearchWordDocs(table, prefix, whole) {
  const out = new Set();
  for (const word of Object.keys(table || {})) {
    // A one-character shard files its list under the empty word.
    if (word !== '' && (whole ? word !== prefix : !word.startsWith(prefix)))
      continue;
    let at = 0;
    for (const gap of table[word]) {
      at += gap;
      out.add(at);
    }
  }
  return out;
}

/**
 * Documents matching every term or a synonym. Multi-word alternatives match
 * as words anywhere, not as a phrase.
 * @param {string[][]} variants - alternatives per term
 * @param {(word: string, whole?: boolean) => Set<number>} docsOf - documents
 *   holding the word, or one beginning with it
 * @returns {Set<number>|null} null when no term could be searched
 */
function istaSearchContentJoin(variants, docsOf) {
  let all = null;
  for (const alts of variants) {
    let term = null;
    for (const alt of alts) {
      const words = istaSearchWords(alt);
      if (!words.length) continue;
      let hit = null;
      for (const [i, w] of words.entries()) {
        const got = docsOf(w, i < words.length - 1);
        hit = hit ? new Set([...hit].filter((d) => got.has(d))) : got;
      }
      term = term ? new Set([...term, ...hit]) : hit;
    }
    // an all-punctuation term does not narrow
    if (!term) continue;
    all = all ? new Set([...all].filter((d) => term.has(d))) : term;
  }
  return all;
}

/**
 * Ids of documents whose body matches the typed text.
 * @param {string} text
 * @param {Object<string, string[]>} synonyms
 * @returns {Promise<Set<string>|null>} null without a content index or a
 *   searchable term
 */
async function istaSearchContent(text, synonyms) {
  const variants = istaSearchVariants(istaSearchTerms(text), synonyms || {});
  if (!variants.length) return null;
  if (!istaSearchContentIds)
    istaSearchContentIds = istaSearchContentFile('ids.json.gz');
  const ids = await istaSearchContentIds;
  if (!Array.isArray(ids)) return null;
  // Fetch every needed shard once, in parallel.
  const keyOf = istaSearchShardOf;
  const need = new Set();
  for (const alts of variants)
    for (const alt of alts)
      for (const w of istaSearchWords(alt)) need.add(keyOf(w));
  await Promise.all(
    [...need].map((k) => {
      if (!istaSearchShards.has(k))
        istaSearchShards.set(k, istaSearchContentFile(`${k}.json.gz`));
      return istaSearchShards.get(k);
    })
  );
  const tables = new Map();
  for (const k of need) tables.set(k, await istaSearchShards.get(k));
  // A whole one-character word is looked up as a prefix.
  const places = istaSearchContentJoin(variants, (w, whole) =>
    istaSearchWordDocs(tables.get(keyOf(w)), w, whole && [...w].length > 1)
  );
  if (!places) return null;
  return new Set([...places].map((p) => String(ids[p])));
}

/**
 * Run a text search.
 * @param {object} o
 * @param {string} o.text
 * @param {{title: boolean, number: boolean, structure: boolean,
 *   content?: boolean}} o.modes
 * @param {Set<string>|null} [o.content] - istaSearchContent result
 * @param {object|null} o.index - istaSearchLoad result
 * @param {object|null} o.trees - istaInfoTreeLoad result
 * @param {Object<string, string[]>} o.synonyms
 * @param {(rule: object|undefined) => boolean} o.holds - the car's rule check
 * @param {string|null} o.types - comma list, or null for all
 * @param {number} [o.max]
 * @returns {{hits: Array<{id: string, type: string, title: string,
 *   ident?: string}>, exceeded: boolean}}
 */
function istaSearchRun(o) {
  const terms = istaSearchTerms(o.text);
  const max = o.max || ISTA_SEARCH_MAX;
  const hits = [];
  const seen = new Set();
  if (!terms.length) return { hits, exceeded: false };
  const variants = istaSearchVariants(terms, o.synonyms || {});
  const typeOk = (type) =>
    !ISTA_SEARCH_HIDDEN.has(type) &&
    (o.types == null || !type || String(o.types).includes(type));
  const add = (doc) => {
    if (seen.has(doc.id) || hits.length >= max) return;
    seen.add(doc.id);
    hits.push(doc);
  };

  // documents by title, number and content
  const rules = (o.index && o.index.rules) || [];
  if (o.index && (o.modes.title || o.modes.number || o.modes.content))
    for (const d of o.index.docs) {
      if (hits.length >= max) break;
      const [id, type, title, number, tool, rule] = d;
      if (!typeOk(type)) continue;
      const byTitle = o.modes.title && istaSearchHolds(title, variants);
      const byNumber =
        o.modes.number &&
        terms.some(
          (t) =>
            String(number).toUpperCase().includes(t) ||
            String(tool).toUpperCase().includes(t)
        );
      const byContent =
        o.modes.content && !!o.content && o.content.has(String(id));
      if (!byTitle && !byNumber && !byContent) continue;
      if (rule >= 0 && !o.holds(rules[rule])) continue;
      add({ id: String(id), type, title });
    }

  // every document under a matching structure node
  if (o.modes.structure && o.trees && typeof istaInfoNodes === 'function')
    for (const which of Object.keys(o.trees.trees || {})) {
      const walk = (nodes) => {
        for (const n of nodes) {
          if (hits.length >= max) return;
          if (istaSearchHolds(n.label, variants)) {
            for (const d of istaInfoDocsUnder(n, o.trees.docs, o.holds))
              if (typeOk(d.type)) add(d);
          } else walk(n.kids);
        }
      };
      walk(istaInfoNodes(o.trees.trees[which], o.holds));
    }
  return { hits, exceeded: hits.length >= max };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ISTA_SEARCH_MAX,
    istaSearchLoad,
    istaSearchSynonyms,
    istaSearchTerms,
    istaSearchVariants,
    istaSearchHolds,
    istaSearchRun,
    istaSearchContent,
    istaSearchWordDocs,
    istaSearchContentJoin,
    istaSearchWords,
    istaSearchShardOf,
  };
}
