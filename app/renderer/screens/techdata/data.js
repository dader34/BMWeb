/**
 * @file Workshop reference data: the document index, bodies, and the per-car
 * validity rules (AND/OR/NOT trees over characteristic ids) evaluated as
 * ISTA does. Mirrors tools/ista/validity_rules.py.
 */

/* exported techDataIndex techDataIndexPresent techDataBody techDataCarKeys
   techDataRuleApplies techDataRuleEval techDataCompare techDataDateTicks
   techDataFilter techDataGroups techDataSearch */

/** Characteristic root for the chassis. */
const TECHDATA_CHASSIS_ROOT = '53088651';

/** Max search results. */
const TECHDATA_SEARCH_CAP = 400;

/** @type {object|null} */
let techDataIndexCache = null;
/** @type {Map<string, object|null>} shard name -> bodies */
const techDataBodyCache = new Map();
/** @type {object|null} */
let techDataTypeKeys = null;
/** @type {object|null} */
let techDataCharNames = null;

/**
 * Fetch a techdata file, local copy first.
 * @param {string} rel
 * @returns {Promise<object|null>}
 */
async function techDataFetchJson(rel) {
  return hfFetchFirst(`ista/techdata/${rel}`);
}

/**
 * The document index.
 * @returns {Promise<object|null>}
 */
async function techDataIndex() {
  if (techDataIndexCache) return techDataIndexCache;
  if (window.__techDataLoading) return window.__techDataLoading;
  window.__techDataLoading = (async () => {
    const idx = await techDataFetchJson('index.json');
    techDataIndexCache = idx && Array.isArray(idx.docs) ? idx : null;
    // A failed load is tried again next time.
    if (!techDataIndexCache) window.__techDataLoading = null;
    return techDataIndexCache;
  })();
  return window.__techDataLoading;
}

/**
 * Whether reference documents are available.
 * @returns {Promise<boolean>}
 */
async function techDataIndexPresent() {
  const idx = await techDataIndex().catch(() => null);
  return !!(idx && idx.docs && idx.docs.length);
}

/**
 * A document's body, fetching its shard once.
 * @param {object} doc - index entry
 * @returns {Promise<object|null>}
 */
async function techDataBody(doc) {
  if (!doc || !doc.shard) return null;
  if (!techDataBodyCache.has(doc.shard)) {
    const got = await techDataFetchJson(`body/${doc.shard}.json`);
    if (!got) return null;
    techDataBodyCache.set(doc.shard, got);
  }
  const shard = techDataBodyCache.get(doc.shard);
  return (shard && shard[String(doc.id)]) || null;
}

/**
 * A car's characteristic ids: exact from the VIN's type key, else folded over
 * every build of the chassis.
 * @param {object|null} car - GarageCar
 * @param {string} [chassis] - when the car has no VIN
 * @returns {Promise<{ids: Set<number>, exact: boolean, typeKey: string|null}>}
 */
async function techDataCarKeys(car, chassis) {
  const out = { ids: new Set(), exact: false, typeKey: null };
  if (!techDataTypeKeys)
    techDataTypeKeys = await techDataFetchJson('typekeys.json');
  // Without the table every document shows; the load is tried again next time.
  if (!techDataTypeKeys) return out;
  const vin = String((car && car.vin) || '').toUpperCase();
  // Type key is VIN characters 4-7; short numbers lack it.
  const key = vin.length >= 11 ? vin.slice(3, 7) : '';
  if (key && techDataTypeKeys[key]) {
    for (const vals of Object.values(techDataTypeKeys[key]))
      for (const v of vals) out.ids.add(v);
    out.exact = true;
    out.typeKey = key;
    return out;
  }
  const want = String((car && car.chassis) || chassis || '').toUpperCase();
  if (!want) return out;
  if (!techDataCharNames)
    techDataCharNames = await techDataFetchJson('characteristics.json');
  if (!techDataCharNames) return out;
  const chassisIds = new Set(
    Object.keys(techDataCharNames).filter(
      (id) => String(techDataCharNames[id]).toUpperCase() === want
    )
  );
  if (!chassisIds.size) return out;
  // `must`: in every build (decides a rule); `may`: in some build (undecided).
  let must = null;
  const may = new Set();
  for (const tk of Object.values(techDataTypeKeys)) {
    const codes = tk[TECHDATA_CHASSIS_ROOT] || [];
    if (!codes.some((c) => chassisIds.has(String(c)))) continue;
    const build = new Set();
    for (const vals of Object.values(tk)) for (const v of vals) build.add(v);
    for (const v of build) may.add(v);
    must = must ? new Set([...must].filter((v) => build.has(v))) : build;
  }
  if (!must) return out;
  out.ids = must;
  out.ids.may = may;
  out.may = may;
  return out;
}

/**
 * Compare with a rule operator.
 * @param {number} left - car's value
 * @param {string} cmp - eq, ne, gt, ge, lt or le
 * @param {number} right - rule's value
 * @returns {boolean}
 */
function techDataCompare(left, cmp, right) {
  if (cmp === 'eq') return left === right;
  if (cmp === 'ne') return left !== right;
  if (cmp === 'gt') return left > right;
  if (cmp === 'ge') return left >= right;
  if (cmp === 'lt') return left < right;
  return left <= right;
}

/**
 * A car's production-date facts from its `prod` (YYYYMM[DD], or YYYY alone).
 * @param {object|null|undefined} car - GarageCar
 * @returns {{ym?: number, built?: number, year?: number}} ym = year*100+month;
 *   built in ticks; year only when the month is not known
 */
function techDataCarFacts(car) {
  const facts = {};
  const prod = String((car && car.prod) || '').trim();
  if (/^\d{4}$/.test(prod)) facts.year = Number(prod);
  if (/^\d{6}/.test(prod)) {
    const year = Number(prod.slice(0, 4));
    const month = Number(prod.slice(4, 6));
    if (month >= 1 && month <= 12) {
      facts.ym = year * 100 + month;
      // Day 1 when only the month is known.
      const day = /^\d{8}/.test(prod) ? Number(prod.slice(6, 8)) : 1;
      facts.built = techDataDateTicks(
        year,
        month,
        day >= 1 && day <= 31 ? day : 1
      );
    }
  }
  return facts;
}

/** @type {object|null} rule lookup tables */
let techDataRuleFacts = null;

/** Identification level once the car's modules are read. */
const TECHDATA_LEVEL_READOUT = 5;

/** Characteristic root for product type (P car, M motorcycle). */
const TECHDATA_PRODART_ROOT = '53073547';

/**
 * The rule lookup tables, fetched once.
 * @returns {Promise<object>}
 */
async function techDataRuleFactsLoad() {
  if (techDataRuleFacts === null)
    techDataRuleFacts = await techDataFetchJson('rulefacts.json');
  return techDataRuleFacts || {};
}

/**
 * The workshop's country (setting, else browser region).
 * @returns {string} two-letter code, or ''
 */
function techDataCountry() {
  let code = '';
  try {
    if (typeof Settings === 'object' && Settings && Settings.get)
      code = String(Settings.get('istaCountry', '') || '');
  } catch {
    code = '';
  }
  if (!code && typeof navigator !== 'undefined' && navigator.language) {
    const m = /[-_]([A-Za-z]{2})$/.exec(String(navigator.language));
    if (m) code = m[1];
  }
  return code.toUpperCase();
}

/**
 * The modules the car last answered as, from the ISTA slots or Garage scans.
 * @param {object|null} car - GarageCar
 * @param {string} [chassis]
 * @returns {Promise<{ecus: Set<string>, groups: Set<string>, titles: Set<string>}|null>}
 */
async function techDataReadModules(car, chassis) {
  const ecus = new Set();
  const groups = new Set();
  const titles = new Set();
  /** @type {Object<string, boolean|null>} feature verdicts */
  const ffm = {};
  const code = String((car && car.chassis) || chassis || '').toUpperCase();
  // Feature verdicts come from the identification scan.
  if (car && car.id && typeof garageScans === 'function')
    for (const scan of garageScans(car.id) || []) {
      const r = scan && scan.report;
      if (r && r.kind === 'ident' && r.ffm && typeof r.ffm === 'object')
        for (const [k, v] of Object.entries(r.ffm))
          if (!Object.prototype.hasOwnProperty.call(ffm, k)) ffm[k] = v;
    }
  if (typeof istaLoadSlots === 'function' && code) {
    let slots;
    try {
      slots = await istaLoadSlots(code, car);
    } catch {
      slots = null;
    }
    for (const s of slots || []) {
      if (!s || !s.sgbd) continue;
      ecus.add(String(s.sgbd).toLowerCase());
      if (s.group) groups.add(String(s.group).toLowerCase());
      if (s.box && s.box.name) titles.add(String(s.box.name).toUpperCase());
    }
  } else if (car && car.id && typeof garageScans === 'function') {
    for (const scan of garageScans(car.id) || [])
      for (const m of (scan && scan.report && scan.report.modules) || []) {
        if (!m || !m.sgbd) continue;
        ecus.add(String(m.sgbd).toLowerCase());
        if (m.via) groups.add(String(m.via).toLowerCase());
      }
  }
  return ecus.size ? { ecus, groups, titles, ffm } : null;
}

/**
 * The car's facts for the rule engine; level is 1 (type key), 3 (VIN) or
 * 5 (modules read).
 * @param {object|null|undefined} car - GarageCar
 * @param {string} [chassis]
 * @returns {Promise<object>}
 */
async function techDataVehicleFacts(car, chassis) {
  const facts = techDataCarFacts(car);
  facts.aux = await techDataRuleFactsLoad();
  facts.today = new Date().toISOString().slice(0, 10);
  const vin = String((car && car.vin) || '').toUpperCase();
  facts.level = vin.length === 17 ? 3 : 1;
  const sa = car && Array.isArray(car.sa) ? car.sa : null;
  if (sa && sa.length) {
    facts.fa = true;
    facts.sa = new Set(
      sa.map((c) =>
        String(c || '')
          .trim()
          .toUpperCase()
      )
    );
  }
  facts.prodart = await techDataProdart(car, chassis);
  const read = await techDataReadModules(car, chassis);
  if (read) {
    facts.level = TECHDATA_LEVEL_READOUT;
    facts.ecus = read.ecus;
    facts.groups = read.groups;
    facts.titles = read.titles;
    facts.ffm = read.ffm || {};
  }
  facts.ilevel = String((car && car.ilevel) || '');
  facts.ilevelWerk = String((car && car.ilevelWerk) || '');
  facts.country = techDataCountry();
  return facts;
}

/**
 * The car's product type.
 * @param {object|null|undefined} car - GarageCar
 * @param {string} [chassis]
 * @returns {Promise<string>} 'P' or 'M'
 */
async function techDataProdart(car, chassis) {
  const keys = await techDataCarKeys(car, chassis);
  if (!techDataCharNames)
    techDataCharNames = await techDataFetchJson('characteristics.json');
  const charNames = techDataCharNames || {};
  const may = (keys && (keys.may || keys.ids)) || new Set();
  const names = new Set();
  for (const tk of Object.values(techDataTypeKeys || {}))
    for (const v of tk[TECHDATA_PRODART_ROOT] || [])
      if (may.has(v)) names.add(String(charNames[String(v)] || ''));
  if (names.size === 1) return [...names][0] === 'M' ? 'M' : 'P';
  // Motorcycle chassis codes start with K.
  const code = String((car && car.chassis) || chassis || '').toUpperCase();
  return /^K\d/.test(code) ? 'M' : 'P';
}

/**
 * Combine a document's rule with its ancestors': own AND any path holding.
 * @param {object|null} own
 * @param {Array<Array<object|null>>} paths - ancestor rules per path
 * @returns {object|null} null for no rule
 */
function techDataComposeRule(own, paths) {
  let ors = [];
  for (const path of paths || []) {
    const kids = (path || []).filter(Boolean);
    if (!kids.length) {
      ors = null;
      break;
    }
    ors.push(kids.length === 1 ? kids[0] : { op: 'and', kids });
  }
  const kids = [];
  if (own) kids.push(own);
  if (ors && ors.length)
    kids.push(ors.length === 1 ? ors[0] : { op: 'or', kids: ors });
  if (!kids.length) return null;
  return kids.length === 1 ? kids[0] : { op: 'and', kids };
}

/**
 * A calendar date as .NET ticks.
 * @param {number} year
 * @param {number} month - 1 to 12
 * @param {number} [day=1]
 * @returns {number}
 */
function techDataDateTicks(year, month, day = 1) {
  // setUTCFullYear keeps small years from reading as 19xx.
  const y1 = new Date(0);
  y1.setUTCFullYear(1, 0, 1);
  y1.setUTCHours(0, 0, 0, 0);
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(0, 0, 0, 0);
  const days = Math.round((d.getTime() - y1.getTime()) / 86400000);
  return days * 864000000000;
}

/**
 * Evaluate a rule to true, false, or null when undecidable; null
 * propagates so a missing fact never excludes a document.
 * @param {object|null|undefined} rule
 * @param {Set<number>} ids - car's characteristic ids
 * @param {object} [facts] - `built` (ticks), `ym`, and per-leaf-kind id Sets
 * @returns {boolean|null}
 */
function techDataRuleEval(rule, ids, facts) {
  if (!rule) return true;
  const f = facts || {};
  switch (rule.op) {
    case 'eq': {
      // A root with no facts is undecided.
      if (f.roots && !f.roots.has(rule.root)) return null;
      if (ids.has(rule.val)) return true;
      // In only some builds of the chassis: undecided.
      const may = f.may || ids.may;
      if (may && may.has(rule.val)) return null;
      return false;
    }
    case 'and': {
      let out = true;
      for (const k of rule.kids || []) {
        const v = techDataRuleEval(k, ids, f);
        if (v === false) return false;
        if (v === null) out = null;
      }
      return out;
    }
    case 'or': {
      let out = false;
      for (const k of rule.kids || []) {
        const v = techDataRuleEval(k, ids, f);
        if (v === true) return true;
        if (v === null) out = null;
      }
      return out;
    }
    case 'not': {
      const v = techDataRuleEval((rule.kids || [])[0], ids, f);
      return v === null ? null : !v;
    }
    default:
      // With a vehicle, decide as ISTA does.
      if (f.level != null) return techDataVehicleLeaf(rule, ids, f);
      return techDataOpenLeaf(rule, f);
  }
}

/**
 * A leaf without a vehicle: decided only if its fact kind was supplied.
 * @param {object} rule
 * @param {object} f
 * @returns {boolean|null}
 */
function techDataOpenLeaf(rule, f) {
  switch (rule.op) {
    case 'mfd':
    case 'date':
      return techDataDateLeaf(rule, f);
    case 'istufex':
      return null;
    default: {
      const have = f[rule.op];
      if (!have || typeof have.has !== 'function') return null;
      return have.has(rule.val);
    }
  }
}

/**
 * A build-date leaf: decided by the date, or by the year alone when every
 * date in it gives the same answer.
 * @param {object} rule - a `date` or `mfd` leaf
 * @param {object} f - facts with ym and built, or year
 * @returns {boolean|null} null when the date is not known well enough
 */
function techDataDateLeaf(rule, f) {
  const month = rule.op === 'date';
  const want = month ? rule.ym : rule.ticks;
  const have = month ? f.ym : f.built;
  if (have != null) return techDataCompare(have, rule.cmp, want);
  if (f.year == null) return null;
  const first = month ? f.year * 100 + 1 : techDataDateTicks(f.year, 1, 1);
  const last = month ? f.year * 100 + 12 : techDataDateTicks(f.year, 12, 31);
  // eq and ne are open while the year holds the rule's date
  const exact = rule.cmp === 'eq' || rule.cmp === 'ne';
  if (exact && want >= first && want <= last) return null;
  const early = techDataCompare(first, rule.cmp, want);
  return early === techDataCompare(last, rule.cmp, want) ? early : null;
}

/**
 * Evaluate a leaf for a vehicle as ISTA does, with ISTA's fixed answer for
 * each missing fact. A car without a build date leaves date leaves undecided.
 * @param {object} rule
 * @param {Set<number>} ids
 * @param {object} f - techDataVehicleFacts output
 * @returns {boolean|null}
 */
function techDataVehicleLeaf(rule, ids, f) {
  const aux = f.aux || {};
  const key = String(rule.val);
  const level = Number(f.level) || 0;
  switch (rule.op) {
    case 'date':
    case 'mfd':
      return techDataDateLeaf(rule, f);
    case 'salapa': {
      // Unknown or other product type: false; order not read: true.
      const row = (aux.salapas || {})[key];
      if (!row) return false;
      if (row[1] !== (f.prodart || 'P')) return false;
      if (!f.fa || level < TECHDATA_LEVEL_READOUT) return true;
      return !!(f.sa && f.sa.has(String(row[0]).toUpperCase()));
    }
    case 'country': {
      // The workshop's country, not the car's.
      const code = (aux.countries || {})[key];
      return !!code && code === f.country;
    }
    case 'istufe': {
      // No I-level, or "0": true.
      const have = f.ilevel || '';
      if (!have || have === '0') return true;
      return (aux.istufen || {})[key] === have;
    }
    case 'istufex':
      return techDataIstufexLeaf(rule, f, aux);
    case 'equipment': {
      // Unknown: false; detected feature: its verdict (unreadable = true);
      // else the feature's own rule, holding unless false.
      const row = (aux.equipment || {})[key];
      if (!row) return false;
      const name = String(row.n || '');
      if (f.ffm && Object.prototype.hasOwnProperty.call(f.ffm, name))
        return f.ffm[name] == null ? true : !!f.ffm[name];
      return techDataRuleEval(row.r, ids, f) !== false;
    }
    case 'ecuclique':
      return techDataCliqueLeaf(rule.val, ids, f, aux);
    case 'ecurep': {
      // Unknown: false; before a readout: true; else in the module tree.
      const kurz = (aux.ecureps || {})[key];
      if (!kurz) return false;
      if (level < TECHDATA_LEVEL_READOUT || !f.titles) return true;
      return f.titles.has(String(kurz).toUpperCase());
    }
    case 'sifa':
      // Protection-vehicle service: never here.
      return false;
    case 'validfrom':
    case 'validto': {
      // Against today's date, not the car.
      if (!rule.iso || !f.today) return true;
      return rule.op === 'validfrom'
        ? f.today >= rule.iso
        : f.today <= rule.iso;
    }
    case 'ecugroup':
      // Not in this data; true before a readout.
      return level < TECHDATA_LEVEL_READOUT;
    default:
      return false;
  }
}

/**
 * An I-level's number ("E89X-21-03-500" -> 2103500), else null.
 * @param {string} s
 * @returns {number|null}
 */
function techDataNumericIlevel(s) {
  const t = String(s || '');
  if (t.length !== 14) return null;
  const n = Number(t.replace(/-/g, '').slice(4));
  return Number.isFinite(n) ? n : null;
}

/**
 * Compare the factory or current I-level with the rule's, by series prefix
 * then number.
 * @param {object} rule - cmp, flag, val
 * @param {object} f
 * @param {object} aux - rule tables
 * @returns {boolean}
 */
function techDataIstufexLeaf(rule, f, aux) {
  const literal = (aux.istufen || {})[String(rule.val)];
  if (!literal) return false;
  const have = String((rule.flag ? f.ilevelWerk : f.ilevel) || '');
  if (!have || have === '0') return true;
  const parts = String(literal).split('-');
  if (
    parts.length > 1 &&
    have.slice(0, parts[0].length).toUpperCase() !== parts[0].toUpperCase()
  )
    return false;
  const a = techDataNumericIlevel(have);
  const b = techDataNumericIlevel(literal);
  if (rule.cmp === 'eq')
    return (a || 0) === (b || 0) && (a == null) === (b == null);
  if (rule.cmp === 'ne')
    return (a || 0) !== (b || 0) || (a == null) !== (b == null);
  if (a == null || b == null) return false;
  return techDataCompare(a, rule.cmp, b);
}

/**
 * Whether the car has a module of a clique: by variant rules before a
 * readout, by answered variants after. Unknown clique: true.
 * @param {number} val - clique id
 * @param {Set<number>} ids
 * @param {object} f
 * @param {object} aux
 * @returns {boolean}
 */
function techDataCliqueLeaf(val, ids, f, aux) {
  const clique = (aux.cliques || {})[String(val)];
  if (!clique) return true;
  const variants = aux.variants || {};
  const groups = aux.groups || {};
  const names = clique.v || [];
  if (!names.length) return false;
  if ((Number(f.level) || 0) < TECHDATA_LEVEL_READOUT || !f.ecus) {
    for (const vid of names) {
      const v = variants[String(vid)] || {};
      if (techDataRuleEval(v.r, ids, f) === false) continue;
      const g = v.g ? groups[String(v.g)] : null;
      if (g && techDataRuleEval(g.r, ids, f) === false) continue;
      return true;
    }
    return false;
  }
  for (const vid of names) {
    const v = variants[String(vid)] || {};
    if (f.ecus.has(String(v.n || '').toLowerCase())) return true;
  }
  return false;
}

/**
 * Whether a rule holds for a car; undecided counts as holding.
 * @param {object|null|undefined} rule
 * @param {Set<number>} ids
 * @param {object} [facts]
 * @returns {boolean}
 */
function techDataRuleApplies(rule, ids, facts) {
  return techDataRuleEval(rule, ids, facts) !== false;
}

/**
 * The documents that apply to a car.
 * @param {object[]} docs
 * @param {Set<number>|null} ids - null for all
 * @param {object} [facts]
 * @returns {object[]}
 */
function techDataFilter(docs, ids, facts) {
  if (!ids || !ids.size) return docs.slice();
  return docs.filter((d) => techDataRuleApplies(d.rule, ids, facts || {}));
}

/**
 * Main groups with document counts, in group order.
 * @param {object[]} docs
 * @returns {Array<{id: string, name: string, count: number}>}
 */
function techDataGroups(docs) {
  const by = new Map();
  for (const d of docs) {
    const id = String(d.mainGroup || '0');
    if (!by.has(id)) by.set(id, { id, name: d.mainGroupName || '', count: 0 });
    const node = by.get(id);
    node.count++;
    if (!node.name && d.mainGroupName) node.name = d.mainGroupName;
  }
  return [...by.values()].sort((a, b) => {
    const na = Number(a.id);
    const nb = Number(b.id);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return String(a.id).localeCompare(String(b.id));
  });
}

/**
 * Match every query term against titles and group names.
 * @param {object[]} docs
 * @param {string} query
 * @returns {object[]} capped
 */
function techDataSearch(docs, query) {
  const terms = String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!terms.length) return [];
  const out = [];
  for (const d of docs) {
    const hay = `${d.title || ''} ${d.subGroupName || ''} ${
      d.mainGroupName || ''
    } ${d.type || ''}`.toLowerCase();
    if (terms.every((t) => hay.includes(t))) out.push(d);
    if (out.length >= TECHDATA_SEARCH_CAP) break;
  }
  return out;
}

if (typeof window !== 'undefined') {
  window.techDataIndexPresent = techDataIndexPresent;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    TECHDATA_CHASSIS_ROOT,
    TECHDATA_SEARCH_CAP,
    techDataFetchJson,
    techDataIndex,
    techDataIndexPresent,
    techDataBody,
    techDataCarKeys,
    techDataCarFacts,
    techDataVehicleFacts,
    techDataVehicleLeaf,
    techDataCountry,
    techDataProdart,
    techDataRuleFactsLoad,
    techDataComposeRule,
    techDataRuleApplies,
    techDataRuleEval,
    techDataCompare,
    techDataDateTicks,
    techDataFilter,
    techDataGroups,
    techDataSearch,
  };
}
