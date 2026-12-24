/**
 * @file Resolves a group file (INPA's d_xxxx, ISTA's g_xxx) to the ECU's
 * SGBD over the live bus by running the group's IDENTIFIKATION and reading
 * VARIANTE.
 */
/* exported forgetResolvedVariants, webIsGroup, webResolveVariantLast, webResolveVariant */

/**
 * How the last resolve ended.
 * @typedef {object} ResolveDiag
 * @property {string} group
 * @property {'no-probe-shipped'|'silent-recently'|'probe-error'|'bus-silent'|'resolved'|'answered-but-unmatched'} path
 * @property {string} [variant]
 * @property {string} [error]
 * @property {number} [empty] - Unanswered telegrams.
 * @property {number} [real] - Answered telegrams.
 * @property {number} [sets]
 */

/**
 * Group code fetches by name.
 * @type {Map<string, Promise<any|null>>}
 */
const groupCodeCache = new Map();
/** @type {Promise<any|null>|null} */
let groupVariantsPromise = null;
/** @type {Promise<Set<string>>|null} */
let groupNamesPromise = null;
/**
 * Resolved variants by group; failures are not cached.
 * @type {Map<string, string>}
 */
const groupVariantCache = new Map();
/**
 * When each silent group was last probed, to skip repeat timeouts briefly.
 * @type {Map<string, number>}
 */
const groupMissCache = new Map();
/** How long a silent group is skipped, ms. */
const GROUP_MISS_TTL_MS = 15000;

/**
 * Load a group's bytecode, once.
 * @param {string} name
 * @returns {Promise<any|null>}
 */
function loadGroupCode(name) {
  const key = String(name).toLowerCase();
  if (!groupCodeCache.has(key)) {
    const p = webFetchGz(`data/groups/${key}.json.gz`);
    groupCodeCache.set(key, p);
    // Retry a failed fetch next time.
    const forget = () => groupCodeCache.delete(key);
    p.then((code) => code || forget(), forget);
  }
  return groupCodeCache.get(key);
}

/**
 * Whether a name is a group file, as EDIABAS decides it: one is shipped.
 * @param {string} name
 * @returns {Promise<boolean>}
 */
async function webIsGroup(name) {
  if (!groupNamesPromise) {
    groupNamesPromise = webFetchJson('data/groups/index.json').then(
      (d) =>
        new Set(((d && d.groups) || []).map((g) => String(g).toLowerCase())),
      () => {
        groupNamesPromise = null; // retry next time
        return new Set();
      }
    );
  }
  return (await groupNamesPromise).has(String(name).toLowerCase());
}

/**
 * Load the variant assignment table, once.
 * @returns {Promise<{table?: string, rows: any[]}|null>}
 */
function loadGroupVariants() {
  if (!groupVariantsPromise) {
    groupVariantsPromise = webFetchJson('data/groups/variants.json');
    // Retry a failed fetch next time.
    groupVariantsPromise.catch(() => (groupVariantsPromise = null));
  }
  return groupVariantsPromise;
}

/** Forget resolved variants; the next car may differ. */
function forgetResolvedVariants() {
  groupVariantCache.clear();
  groupMissCache.clear();
}

/**
 * Tables for a group probe: its own tables plus every t_grtb table, each
 * filling in for the other when missing.
 * @param {any} code
 * @param {{table?: string, rows: any[]}|null} variants
 * @returns {{tables: Record<string, any>, extTables: Record<string, any>}}
 */
function groupProbeTables(code, variants) {
  const tables = Object.assign({}, code.tables || {});
  // every t_grtb table: UDS groups look up ZuordnungsTabelleUDS
  const extTables = {
    t_grtb: Object.assign(
      {},
      (variants && variants.tables) || {},
      code.tables || {}
    ),
  };
  if (variants && Array.isArray(variants.rows)) {
    const tname = variants.table || 'ZuordnungsTabelle';
    extTables.t_grtb[tname] = variants.rows;
    const hasLocal = Object.keys(tables).some(
      (k) => k.toUpperCase() === tname.toUpperCase()
    );
    if (!hasLocal) tables[tname] = variants.rows;
  }
  return { tables, extTables };
}

/**
 * How the last resolve ended, so screens can say why it failed.
 * @type {ResolveDiag|null}
 */
let _lastResolve = null;

/**
 * @returns {ResolveDiag|null}
 */
function webResolveVariantLast() {
  return _lastResolve;
}

/**
 * Record how a resolve ended, also in the console and session journal.
 * @param {string} key
 * @param {ResolveDiag['path']} path
 * @param {Partial<ResolveDiag>} [extra]
 */
function noteResolve(key, path, extra) {
  _lastResolve = { group: key, path, ...extra };
  console.debug(`[variant] ${key}: ${path}`, extra || '');
  if (typeof Journal !== 'undefined' && Journal.log) {
    Journal.log(
      'variant',
      `${key}: ${path}` + (extra ? ' ' + JSON.stringify(extra) : '')
    );
  }
}

/**
 * Resolve a group to its SGBD over the live bus. The whole probe holds the
 * bus lock, so its telegrams never mix with another job's.
 * @param {string} groupName - d_xxxx.
 * @param {ExchangeFn} [exchange] - The raw exchange, when the caller holds the bus lock.
 * @returns {Promise<string|null>} Lowercased SGBD name, or null when
 *   unresolved; never a guess.
 */
async function webResolveVariant(groupName, exchange) {
  const key = String(groupName).toLowerCase();
  if (groupVariantCache.has(key)) return groupVariantCache.get(key);
  const missedAt = groupMissCache.get(key);
  if (missedAt != null && Date.now() - missedAt < GROUP_MISS_TTL_MS) {
    noteResolve(key, 'silent-recently');
    return null;
  }
  const code = await loadGroupCode(key);
  if (!code || !code.jobs || code.jobs.IDENTIFIKATION === undefined) {
    noteResolve(key, 'no-probe-shipped');
    return null;
  }
  const variants = await loadGroupVariants();
  const { tables, extTables } = groupProbeTables(code, variants);

  let sets;
  const tally = newTally();
  // Each pass builds a fresh VM, so no shared data carries between passes.
  const probe = (wire) =>
    driveJobOverBus(
      (send, now) =>
        new Best2Vm(code, {
          tables,
          extTables,
          args: '',
          // Probes must never write to a module.
          allowWrites: false,
          now,
          send,
        }),
      'IDENTIFIKATION',
      '',
      tally,
      wire
    );
  try {
    const r = exchange
      ? await probe(exchange)
      : await withBusLock(() =>
          probe((out, comm) => webBusRawExchange(out, comm))
        );
    sets = r.sets;
  } catch (e) {
    noteResolve(key, 'probe-error', {
      error: String((e && e.message) || e),
      empty: tally.empty,
      real: tally.real,
    });
    groupMissCache.set(key, Date.now());
    return null;
  }
  // No module at this address.
  if (tally.empty && !tally.real) {
    noteResolve(key, 'bus-silent', { empty: tally.empty });
    groupMissCache.set(key, Date.now());
    return null;
  }
  for (const s of sets || []) {
    if (typeof s.VARIANTE === 'string' && s.VARIANTE) {
      const v = s.VARIANTE.toLowerCase();
      noteResolve(key, 'resolved', {
        variant: v,
        empty: tally.empty,
        real: tally.real,
      });
      groupVariantCache.set(key, v);
      return v;
    }
  }
  noteResolve(key, 'answered-but-unmatched', {
    empty: tally.empty,
    real: tally.real,
    sets: (sets || []).length,
  });
  groupMissCache.set(key, Date.now());
  return null;
}
