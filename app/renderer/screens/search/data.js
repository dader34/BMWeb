/**
 * @file Loads the job search index once: every INPA key and screen in every
 * shipped script, with the jobs each sends, as one gzipped static file.
 */

/* exported SEARCH_INDEX_VERSION, searchIndexLoad, searchIndexPeek, searchIndexPresent */

/** Index format version this code reads. */
const SEARCH_INDEX_VERSION = 1;

/**
 * @typedef {object} SearchIndex
 * @property {number} v - format version
 * @property {SearchModule[]} modules
 * @property {SearchEntry[]} entries
 */

/**
 * A script and the cars that carry it.
 * @typedef {object} SearchModule
 * @property {string} sgbd - lower-case .prg name
 * @property {string} label - human name
 * @property {string} code - INPA designation, may be ''
 * @property {string[]} chassis - upper-case chassis ids
 * @property {number} [vehicle] - 1 for a whole-vehicle script
 */

/**
 * A key or screen. Short field names keep the file small.
 * @typedef {object} SearchEntry
 * @property {'k'|'s'} t - key or screen
 * @property {number} i - index into `modules`
 * @property {string} [m] - menu proc (keys)
 * @property {number} [n] - F-key number, 11..20 = shifted (keys)
 * @property {string} [l] - label
 * @property {string} [e] - label in English
 * @property {string} [s] - screen proc
 * @property {string} [ti] - screen title
 * @property {string} [tie] - title in English
 * @property {string[]} [j] - job names
 * @property {string[]} [k] - result keys (screens)
 * @property {string} [c] - static captions, joined (screens)
 * @property {string} [ce] - captions in English
 * @property {number} [w] - 1 when the key writes
 * @property {string} [a] - non-job action
 */

/** @type {SearchIndex|null} */
let searchIndex = null;

/** @type {Promise<SearchIndex|null>|null} in-flight load */
let searchIndexPromise = null;

/**
 * Load the index once; a failure is remembered as no index.
 * @returns {Promise<SearchIndex|null>}
 */
function searchIndexLoad() {
  if (searchIndex) return Promise.resolve(searchIndex);
  if (searchIndexPromise) return searchIndexPromise;
  const base = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window);
  searchIndexPromise = (async () => {
    try {
      const r = await real(`${base}/api/search-index.json.gz`);
      if (!r || !r.ok) return null;
      const buf = new Uint8Array(await r.arrayBuffer());
      // Some hosts decode the gzip already.
      const gz = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
      if (gz && typeof fflate === 'undefined') return null;
      const text = new TextDecoder('utf-8').decode(
        gz ? fflate.gunzipSync(buf) : buf
      );
      const doc = JSON.parse(text);
      if (!doc || doc.v !== SEARCH_INDEX_VERSION || !Array.isArray(doc.entries))
        return null;
      searchIndex = doc;
      return doc;
    } catch {
      return null;
    }
  })();
  return searchIndexPromise;
}

/**
 * The index if already loaded.
 * @returns {SearchIndex|null}
 */
function searchIndexPeek() {
  return searchIndex;
}

/** @type {Promise<boolean>|null} in-flight presence probe */
let searchIndexPresentPromise = null;

/**
 * Whether this build ships an index (HEAD request); true if unsure.
 * @returns {Promise<boolean>}
 */
function searchIndexPresent() {
  if (searchIndex) return Promise.resolve(true);
  if (searchIndexPresentPromise) return searchIndexPresentPromise;
  const base = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window);
  searchIndexPresentPromise = (async () => {
    try {
      const r = await real(`${base}/api/search-index.json.gz`, {
        method: 'HEAD',
      });
      return !!(r && r.ok);
    } catch {
      return true;
    }
  })();
  return searchIndexPresentPromise;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SEARCH_INDEX_VERSION,
    searchIndexLoad,
    searchIndexPeek,
    searchIndexPresent,
  };
}
