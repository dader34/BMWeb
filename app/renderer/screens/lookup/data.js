/**
 * @file Loads the fault data behind Diagnostic Plans and Trouble Codes: the
 * fault index (window.BMW_FAULT_INDEX) and the ISTA component procedures,
 * both on demand.
 */

/* exported loadFaultIndex, loadIstaTests, istaTestFor */

/**
 * One fault of an index entry: [key, English text, code].
 * @typedef {[string, string, string]} LookupFaultRow
 */

/**
 * One module variant's fault list in the generated index.
 * @typedef {object} LookupIndexEntry
 * @property {string} chassis - chassis code ("E46")
 * @property {string} module - module slug ("bms46"), the filter value
 * @property {string} sgbd - the SGBD the faults came from
 * @property {'code'|'text'} scheme - `key` is the hex DTC ('code') or the
 *   German fault text ('text', with `code` the location hex or '')
 * @property {LookupFaultRow[]} faults
 */

/**
 * A rendered result group: an index entry's matching rows.
 * @typedef {object} LookupResultGroup
 * @property {string} chassis - chassis code, or "ISTA" for fleet-only codes
 * @property {string} module - module slug
 * @property {string} sgbd - SGBD name
 * @property {'code'|'text'} scheme - the entry's key scheme
 * @property {LookupFaultRow[]} rows - the matching faults
 */

/**
 * One chapter of an ISTA component procedure.
 * @typedef {object} IstaChapter
 * @property {string} [heading]
 * @property {{ t: string, s?: string }[]} [blocks] - typed blocks (ui/typed-block.js)
 * @property {string[]} [paras] - older flat paragraphs ("• " prefix = bullet)
 */

/**
 * An ISTA component procedure: how the system works and how to test it.
 * @typedef {object} IstaTestDoc
 * @property {string} [title] - the component
 * @property {IstaChapter[]} chapters
 */

/**
 * One ECU-variant record of a fault code in BMW_FAULT_META.
 * @typedef {object} FaultMetaVariant
 * @property {string} sgbd
 * @property {string} name - the fault text on that module
 * @property {number|string} [info] - index into BMW_FAULT_INFO[hex]
 */

/**
 * The ISTA service document of one fault: every field is optional prose.
 * @typedef {Record<string, string>} FaultInfo
 */

/**
 * Inject faultindex.js once, local copy first, then the hosted one.
 * @returns {Promise<void>} resolves once window.BMW_FAULT_INDEX is set
 */
function loadFaultIndex() {
  if (window.BMW_FAULT_INDEX) return Promise.resolve();
  if (window.__faultIndexLoading) return window.__faultIndexLoading;
  const urls = hfUrls('faults/faultindex.js', 'data/faultindex.js');
  // probe the local copy without logging a 404
  window.__faultIndexLoading = webInjectFirst(urls).then((loaded) => {
    if (!loaded) throw new Error('failed to load fault index');
  });
  return window.__faultIndexLoading;
}

/** @type {Record<string, IstaTestDoc>|null} slug -> procedure, once loaded */
let istaTestDocs = null;

/**
 * Load and cache the ISTA component procedures; an empty map on failure.
 * @returns {Promise<Record<string, IstaTestDoc>>}
 */
function loadIstaTests() {
  if (istaTestDocs) return Promise.resolve(istaTestDocs);
  if (window.__istaTestsLoading) return window.__istaTestsLoading;
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window);
  window.__istaTestsLoading = (async () => {
    for (const u of hfUrls('ista/faulttests.json')) {
      try {
        const r = await real(u);
        if (r && r.ok) {
          istaTestDocs = await r.json();
          return istaTestDocs;
        }
      } catch (e) {
        /* try next */
      }
    }
    istaTestDocs = {};
    return istaTestDocs;
  })();
  return window.__istaTestsLoading;
}

/** Shortest slug the loose prefix match may use. */
const LOOKUP_SLUG_MIN = 4;

/** A short all-caps module prefix on a fault name ("KOMBI: ..."). */
const LOOKUP_MODULE_PREFIX_RE = /^[A-Z][A-Z0-9_ -]{1,14}:\s*/;

/** A leading fault code on a fault name ("27C3 Oil level sensor"). */
const LOOKUP_CODE_PREFIX_RE = /^(?:[0-9A-F]{2,6}|P[0-9A-F]{4})\s+(?=[A-Za-z])/i;

/**
 * Slug form of a component name.
 * @param {string} s - free text
 * @returns {string}
 */
function lookupSlug(s) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Match a fault's English text to an ISTA component procedure by its leading
 * component phrase.
 * @param {string} faultText - the fault's English name
 * @returns {IstaTestDoc|null} null when nothing matches or not loaded
 */
function istaTestFor(faultText) {
  if (!istaTestDocs || !faultText) return null;
  let t = String(faultText).trim();
  // drop a module prefix and a fault code prefix
  t = t.replace(LOOKUP_MODULE_PREFIX_RE, '').trim() || t;
  t = t.replace(LOOKUP_CODE_PREFIX_RE, '').trim() || t;
  // the component is the phrase before the first comma or colon
  const lead = t.split(/[,:]/)[0].trim();
  const candidates = [lead, t];
  for (const c of candidates) {
    const slug = lookupSlug(c);
    if (slug && istaTestDocs[slug]) return istaTestDocs[slug];
  }
  // looser: shortest slug sharing a prefix with the component
  const leadSlug = lookupSlug(lead);
  if (leadSlug.length >= LOOKUP_SLUG_MIN) {
    let best = null;
    for (const slug in istaTestDocs) {
      if (
        slug === leadSlug ||
        slug.startsWith(leadSlug + '-') ||
        leadSlug.startsWith(slug + '-')
      ) {
        if (!best || slug.length < best.length) best = slug;
      }
    }
    if (best) return istaTestDocs[best];
  }
  return null;
}
