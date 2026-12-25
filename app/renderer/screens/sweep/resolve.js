/**
 * @file Whole-vehicle sweep: resolves a target to the SGBD to talk to, with
 * the group probe as the presence test.
 */

/* exported variantResolver, absentLabel, resolveTargetSafe */

/**
 * @typedef {object} GroupIndex
 * @property {string[]} groups - lower-case group SGBDs this build ships
 */

/** @type {Promise<GroupIndex|null>|null} */
let _groupIndexP = null;

/**
 * The shipped-groups index, fetched once.
 * @returns {Promise<GroupIndex|null>}
 */
const groupIndex = () =>
  (_groupIndexP ??= fetch('data/groups/index.json')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((idx) => {
      // a failed fetch is tried again next time
      if (!idx) _groupIndexP = null;
      return idx;
    }));

/**
 * Whether this build can run a group's probe.
 * @param {string|null|undefined} g - lower-case
 * @returns {Promise<boolean>}
 */
async function groupRunnable(g) {
  if (!g || typeof webResolveVariant !== 'function') return false;
  const idx = await groupIndex();
  return !!(idx && (idx.groups || []).includes(g));
}

/**
 * A group-to-variant resolver caching for one sweep run.
 * @returns {(g: string) => Promise<string|null>}
 */
function variantResolver() {
  const cache = new Map();
  return async (g) => {
    if (!cache.has(g)) {
      let v;
      try {
        v = await webResolveVariant(g);
      } catch {
        v = null;
      }
      cache.set(g, v);
    }
    return cache.get(g);
  };
}

/**
 * Job-name lists by lower-case SGBD.
 * @type {Map<string, Promise<string[]>>}
 */
const _jobNames = new Map();

/**
 * The job names an SGBD declares; reads both list shapes, cached.
 * @param {string} sgbd
 * @returns {Promise<string[]>} empty on failure
 */
function jobNamesFor(sgbd) {
  const key = String(sgbd).toLowerCase();
  if (!_jobNames.has(key)) {
    _jobNames.set(
      key,
      api(`/api/ecu/${key}/jobs`)
        .then((j) => {
          const list = Array.isArray(j) ? j : (j && j.jobs) || [];
          return list
            .map((x) => (typeof x === 'string' ? x : x && x.name))
            .filter(Boolean);
        })
        .catch(() => {
          _jobNames.delete(key);
          return [];
        })
    );
  }
  return _jobNames.get(key);
}

/**
 * Whether this build ships any job for the SGBD.
 * @param {string} sgbd
 * @returns {Promise<boolean>}
 */
const buildHasVariant = async (sgbd) => (await jobNamesFor(sgbd)).length > 0;

/**
 * Status for an unresolved target; only bus silence reads "not installed".
 * @param {SweepTarget} t
 * @returns {string}
 */
function absentLabel(t) {
  if (!t.group) return 'no response';
  const rd =
    typeof webResolveVariantLast === 'function'
      ? webResolveVariantLast()
      : null;
  if (rd && rd.group === String(t.group).toLowerCase()) {
    if (rd.path === 'answered-but-unmatched') return 'answered, not identified';
    if (rd.path === 'probe-error') return 'probe failed';
  }
  return 'not installed';
}

/**
 * Resolve one target to the SGBD to talk to. A silent runnable group means
 * absent; never fall back to a sibling variant, which can falsely read clean.
 * @param {SweepTarget} t
 * @param {(g: string) => Promise<string|null>} resolve
 * @returns {Promise<SweepResolution>}
 */
async function resolveTarget(t, resolve) {
  if (await groupRunnable(t.group)) {
    const via = await resolve(t.group);
    if (!via) return { state: 'absent' };
    if (!(await buildHasVariant(via))) return { state: 'unbuilt', via };
    return { state: 'ok', sgbd: via, ecu: rowForVariant(t, via), strict: true };
  }
  // No runnable group: read the configured SGBD directly.
  const ecu = t.ecus[0];
  if (!ecu || !ecu.sgbd) return { state: 'absent' };
  return { state: 'ok', sgbd: ecu.sgbd, ecu, strict: false };
}

/**
 * resolveTarget, treating a thrown probe as absent.
 * @param {SweepTarget} t
 * @param {(g: string) => Promise<string|null>} resolve
 * @returns {Promise<SweepResolution>}
 */
async function resolveTargetSafe(t, resolve) {
  try {
    return await resolveTarget(t, resolve);
  } catch {
    return { state: 'absent' };
  }
}
