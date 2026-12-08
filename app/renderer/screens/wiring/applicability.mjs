/**
 * @file Wiring applicability: matches diagrams and documents to a decoded VIN
 * using BMW's validity rules, as 'match', 'off' or 'neutral' (undecidable).
 */

import {
  fflate,
  hasFflate,
  hasHfFetch,
  hfFetchFirst,
  techDataCarFacts,
  techDataComposeRule,
  techDataCountry,
  techDataRuleEval,
  techDataRuleFactsLoad,
  webBase,
} from './shell.mjs';

/**
 * One applicability record.
 * @typedef {Object} WiringApplicabilityRec
 * @property {string} [r] - own rule id, or an inline tree
 * @property {string[][]} [p] - ancestor rule-id paths
 * @property {string[]} [c] - chassis
 * @property {number} [u] - 1 when the rule did not decode
 * @property {string[]} [e] - engine codes (older shape)
 * @property {string[]} [b] - body codes (older shape)
 */

/**
 * How a document relates to the decoded VIN.
 * @typedef {'match' | 'off' | 'neutral'} WiringVinMatch
 */

export const wiringApplicability = (function () {
  'use strict';

  /** @type {object|null} */
  let INDEX = null;
  /** @type {Promise<object>|null} */
  let loading = null;
  /** @type {object|null} type key -> {root: [ids]} */
  let TYPEKEYS = null;
  /** @type {object|null} characteristic id -> name */
  let NAMES = null;
  /** @type {object|null} tables the rule leaves consult */
  let AUX = null;
  /** @type {Map<number, Map<string, Set<number>>>|null} root -> name -> ids */
  let BY_NAME = null;
  /** @type {Map<string, object>} composed trees per SP id */
  const COMPOSED = new Map();
  /** @type {{key: string, keys: object}|null} last car's facts */
  let CAR = null;

  const EMPTY_INDEX = () => ({ version: 2, roots: {}, rules: {}, sp: {} });
  /** Product type root (P car, M motorcycle). */
  const R_PRODART = 53073547;

  /**
   * Fetch a dataset file from the mirrors.
   * @param {string} rel
   * @returns {Promise<object|null>}
   */
  async function fetchJson(rel) {
    if (hasHfFetch()) return hfFetchFirst(rel);
    return null;
  }

  /**
   * Load the index and tables once; on failure the index is empty.
   * @param {object|null} [hit] - Decoded VIN to prepare facts for.
   * @returns {Promise<object>}
   */
  async function loadIndex(hit) {
    if (!INDEX) {
      if (!loading)
        loading = (async () => {
          const base = webBase();
          try {
            const r = await fetch(`${base}/data/wiring/applicability.json.gz`);
            if (!r || !r.ok) throw new Error('no index');
            const buf = new Uint8Array(await r.arrayBuffer());
            const isGz = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
            let text;
            if (isGz) {
              if (!hasFflate()) throw new Error('no inflater');
              text = fflate.strFromU8(fflate.gunzipSync(buf));
            } else text = new TextDecoder('utf-8').decode(buf);
            const idx = JSON.parse(text);
            INDEX = idx && idx.sp && idx.version >= 2 ? idx : EMPTY_INDEX();
          } catch {
            INDEX = EMPTY_INDEX();
          }
          try {
            [TYPEKEYS, NAMES, AUX] = await Promise.all([
              fetchJson('ista/techdata/typekeys.json'),
              fetchJson('ista/techdata/characteristics.json'),
              typeof techDataRuleFactsLoad === 'function'
                ? techDataRuleFactsLoad()
                : fetchJson('ista/techdata/rulefacts.json'),
            ]);
          } catch {
            TYPEKEYS = NAMES = AUX = null;
          }
          return INDEX;
        })();
      await loading;
    }
    if (hit) keysFor(hit);
    return INDEX;
  }

  /**
   * Upper-case; null becomes ''.
   * @param {unknown} s
   * @returns {string}
   */
  const up = (s) => String(s == null ? '' : s).toUpperCase();

  /**
   * VIN-index body code -> ISTA body code.
   * @type {Object<string, string>}
   */
  const BODY_TO_ISTA = {
    LIM: 'LIM',
    COU: 'COU',
    CAB: 'CAB',
    ROA: 'ROA',
    SAV: 'SAV',
    SAC: 'SAC',
    SAT: 'SAT',
    MPV: 'MPV',
    TOU: 'TOU',
    COM: 'COM',
    CM: 'COM',
    HB: 'HAT',
    HC: 'HAT',
    GC: 'HAT',
    GT: 'HAT',
  };

  /**
   * ISTA body code; unknown codes pass through upper-cased.
   * @param {string} b
   * @returns {string}
   */
  const istaBody = (b) => BODY_TO_ISTA[up(b)] || up(b);

  /**
   * root -> name -> ids, built once.
   * @returns {Map<number, Map<string, Set<number>>>}
   */
  function byName() {
    if (BY_NAME) return BY_NAME;
    BY_NAME = new Map();
    if (!TYPEKEYS || !NAMES) return BY_NAME;
    for (const tk of Object.values(TYPEKEYS))
      for (const [root, vals] of Object.entries(tk)) {
        const r = Number(root);
        let names = BY_NAME.get(r);
        if (!names) BY_NAME.set(r, (names = new Map()));
        for (const v of vals) {
          const n = up(NAMES[String(v)]);
          if (!n || n === '-') continue;
          let ids = names.get(n);
          if (!ids) names.set(n, (ids = new Set()));
          ids.add(v);
        }
      }
    return BY_NAME;
  }

  /**
   * The car's characteristic ids and facts. A full VIN gives the whole build;
   * otherwise only chassis, engine and body.
   * @param {{vin?: string, chassis?: string, motor?: string, body?: string,
   *   prod?: string} | null} hit - Decoded VIN.
   * @returns {{ids: Set<number>, facts: object}|null}
   */
  function keysFor(hit) {
    if (!hit) return null;
    const key = JSON.stringify([
      hit.vin,
      hit.chassis,
      hit.motor,
      hit.body,
      hit.prod,
    ]);
    if (CAR && CAR.key === key) return CAR.keys;
    const ids = new Set();
    const roots = new Set();
    const vin = up(hit.vin);
    const tk = vin.length === 17 && TYPEKEYS ? TYPEKEYS[vin.slice(3, 7)] : null;
    if (tk) {
      for (const [root, vals] of Object.entries(tk)) {
        roots.add(Number(root));
        for (const v of vals) ids.add(v);
      }
    } else {
      const R = (INDEX && INDEX.roots) || {};
      const want = [
        [R.chassis, up(hit.chassis)],
        [R.engine, up(hit.motor)],
        [R.body, hit.body ? istaBody(hit.body) : ''],
      ];
      const table = byName();
      for (const [root, name] of want) {
        if (!root || !name) continue;
        const found = table.get(Number(root));
        const got = found && found.get(name);
        if (!got) continue;
        roots.add(Number(root));
        for (const v of got) ids.add(v);
      }
    }
    // identification level: 3 from a full VIN, 1 otherwise
    const facts =
      typeof techDataCarFacts === 'function'
        ? techDataCarFacts({ prod: hit.prod })
        : {};
    facts.roots = roots;
    facts.level = tk ? 3 : 1;
    facts.aux = AUX || {};
    facts.today = new Date().toISOString().slice(0, 10);
    let prodart = '';
    if (tk && NAMES)
      for (const v of tk[String(R_PRODART)] || [])
        prodart = String(NAMES[String(v)] || '');
    facts.prodart =
      prodart === 'M' || (!prodart && /^K\d/.test(up(hit.chassis))) ? 'M' : 'P';
    facts.country =
      typeof techDataCountry === 'function' ? techDataCountry() : '';
    CAR = { key, keys: { ids, facts } };
    return CAR.keys;
  }

  /**
   * A document's composed rule tree, cached.
   * @param {string} spId
   * @returns {object|null}
   */
  function composed(spId) {
    if (COMPOSED.has(spId)) return COMPOSED.get(spId);
    const rec = INDEX && INDEX.sp ? INDEX.sp[spId] : null;
    const tree = rec && !rec.u ? composeRec(rec, INDEX.rules || {}) : null;
    COMPOSED.set(spId, tree);
    return tree;
  }

  /**
   * Compose a record's own rule and ancestor paths into one tree.
   * @param {WiringApplicabilityRec} rec
   * @param {Object<string, object>} rules
   * @returns {object|null}
   */
  function composeRec(rec, rules) {
    if (typeof techDataComposeRule !== 'function') return null;
    const own =
      rec.r == null ? null : typeof rec.r === 'object' ? rec.r : rules[rec.r];
    const paths = (rec.p || []).map((p) => p.map((id) => rules[id] || null));
    return techDataComposeRule(own || null, paths);
  }

  /**
   * Score a rule tree against the car.
   * @param {object|null} tree
   * @param {object|null} keys - From keysFor.
   * @returns {WiringVinMatch}
   */
  function score(tree, keys) {
    if (!tree || !keys || typeof techDataRuleEval !== 'function')
      return 'neutral';
    const v = techDataRuleEval(tree, keys.ids, keys.facts);
    return v === true ? 'match' : v === false ? 'off' : 'neutral';
  }

  /**
   * Score a record against a decoded VIN: by rule tree, else by name lists.
   * @param {WiringApplicabilityRec | null | undefined} rec
   * @param {{chassis?: string, motor?: string, body?: string} | null} hit
   * @returns {WiringVinMatch}
   */
  function matchRule(rec, hit) {
    if (!rec || !hit) return 'neutral';
    if (rec.r != null || rec.p)
      return score(composeRec(rec, (INDEX && INDEX.rules) || {}), keysFor(hit));
    let decided = false,
      ok = true;
    if (rec.c && rec.c.length && hit.chassis) {
      decided = true;
      if (!rec.c.some((c) => up(c) === up(hit.chassis))) ok = false;
    }
    if (ok && rec.e && rec.e.length && hit.motor) {
      decided = true;
      const m = up(hit.motor);
      if (!rec.e.some((e) => up(e) === m)) ok = false;
    }
    if (ok && rec.b && rec.b.length && hit.body) {
      decided = true;
      const b = istaBody(hit.body);
      if (!rec.b.some((x) => up(x) === b)) ok = false;
    }
    if (!decided) return 'neutral';
    return ok ? 'match' : 'off';
  }

  /**
   * Match a schematic against a decoded VIN; needs the index loaded.
   * @param {string} spId
   * @param {object | null} hit
   * @returns {WiringVinMatch}
   */
  function matchDoc(spId, hit) {
    if (!INDEX || !INDEX.sp || !hit) return 'neutral';
    return score(composed(spId), keysFor(hit));
  }

  const applicability = {
    load: loadIndex,
    match: matchDoc,
    matchRule: matchRule,
    ready: () => !!INDEX,
    istaBody: istaBody,
    keys: keysFor,
  };
  window.istaBodyOf = istaBody;
  window.wiringApplicability = applicability;
  return applicability;
})();
