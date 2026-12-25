// Control unit tree walk: reads every module the series's tree can carry,
// group by group, plus groups only the INPA script reaches.
// Reads only: sends nothing but the declared fault read.

/** Repaint interval while scanning, ms. */
const ECU_TREE_WALK_TICK_MS = 250;

/** Buses that are placeholders, not modules on the wire. */
const ECU_TREE_WALK_SKIP_BUSES = new Set([
  'UNKNOWN',
  'VIRTUAL',
  'NONE',
  'INTERNAL',
  'ROOT',
]);

/**
 * @typedef {object} EcuTreeWalkTarget
 * @property {string} group - group SGBD
 * @property {string} label
 * @property {number} addr - -1 when unknown
 * @property {string} bus - '' for a script extra
 */

/**
 * A chassis's scan list, one target per group: tree entries, then extras.
 * @param {string} chassis
 * @param {object} [deps] - runtime pieces, faked in tests
 * @returns {Promise<EcuTreeWalkTarget[]>}
 */
async function ecuTreeWalkTargets(chassis, deps) {
  const D = {
    tree: typeof ecuTreeForChassis === 'function' ? ecuTreeForChassis : null,
    extras: typeof ecuTreeScanExtras === 'function' ? ecuTreeScanExtras : null,
    ...(deps || {}),
  };
  const tree = D.tree ? await D.tree(chassis) : null;
  /** @type {Map<string, EcuTreeWalkTarget>} */
  const byGroup = new Map();
  for (const e of (tree && tree.ecus) || []) {
    if (ECU_TREE_WALK_SKIP_BUSES.has(String(e.bus || '').toUpperCase()))
      continue;
    for (const g of e.groups || []) {
      const group = String(g || '').toLowerCase();
      if (!group || byGroup.has(group)) continue;
      byGroup.set(group, {
        group,
        label: String(e.name || group),
        addr: typeof e.addr === 'number' ? e.addr : -1,
        bus: String(e.bus || ''),
      });
    }
  }
  for (const x of (D.extras ? await D.extras(chassis) : []) || []) {
    const group = String(x.group || '').toLowerCase();
    if (!group || byGroup.has(group)) continue;
    byGroup.set(group, {
      group,
      label: String(x.label || group),
      addr: -1,
      bus: '',
    });
  }
  return [...byGroup.values()];
}

/**
 * An SGBD's fault-read job and argument. A single declared argument is sent
 * by its own name (some reads return only part of the memory without it);
 * reads needing more are skipped.
 * @param {string} sgbd
 * @param {(s: string) => Promise<string[]>} names - job names
 * @param {(sgbd: string, job: string) => Promise<object[]>} [argsOf] - job
 *   arguments; without it jobs are called bare
 * @returns {Promise<{job: string, arg: string}|null>} null when none
 */
async function ecuTreeFaultJobFor(sgbd, names, argsOf) {
  const all = await names(sgbd);
  const reads = all.filter((n) => /^FS_LESEN(_|$)/i.test(n));
  if (!reads.length) return null;
  // The detail read needs a fault code.
  const plain = reads.filter((n) => !/DETAIL/i.test(n));
  if (!plain.length) return null;

  // FS_LESEN first, then shortest name.
  const order = [
    ...plain.filter((n) => /^FS_LESEN$/i.test(n)),
    ...plain
      .filter((n) => !/^FS_LESEN$/i.test(n))
      .sort((a, b) => a.length - b.length),
  ];
  if (!argsOf) return { job: order[0], arg: '' };
  for (const job of order) {
    const args = (await argsOf(sgbd, job)) || [];
    if (!args.length) return { job, arg: '' };
    if (args.length === 1) {
      const a = args[0];
      const name = String((a && (a.ARG || a.name)) || '');
      if (name) return { job, arg: name };
    }
    // Can't supply these arguments: try the next read.
  }
  return null;
}

/**
 * Walk the tree: resolve each group's variant and read its faults, logging
 * silent groups. The log has the script path's shape.
 * @param {string} chassis
 * @param {EcuTreeScanHooks} hooks
 * @param {object} [deps] - runtime pieces, faked in tests
 * @returns {EcuTreeScanHandle}
 */
function ecuTreeWalkStart(chassis, hooks, deps) {
  const D = {
    targets: ecuTreeWalkTargets,
    resolve: typeof webResolveVariant === 'function' ? webResolveVariant : null,
    jobNames: typeof jobNamesFor === 'function' ? jobNamesFor : null,
    identJob: typeof identJobFor === 'function' ? identJobFor : null,
    run: (sgbd, job, arg) =>
      api(
        `/api/ecu/${sgbd}/run/${job}` +
          (arg ? `?arg=${encodeURIComponent(arg)}` : ''),
        { method: 'POST' }
      ),
    /** A job's declared arguments; a failure means none. */
    jobArgs: async (sgbd, job) => {
      try {
        const j = await api(`/api/ecu/${sgbd}/arguments/${job}`);
        return (j && j.arguments) || [];
      } catch (e) {
        return [];
      }
    },
    report: typeof ipoProtocolReport === 'function' ? ipoProtocolReport : null,
    cableReady: typeof window !== 'undefined' ? window.cableReady : null,
    ...(deps || {}),
  };
  const h = hooks || {};
  let cancelled = false;
  const done = (async () => {
    // Targets first: "no tree" is the error callers act on.
    const targets = await D.targets(chassis, deps);
    if (!targets.length)
      throw new Error(`ISTA ships no control unit tree for ${chassis}`);
    if (!D.resolve || !D.report || !D.jobNames)
      throw new Error('the scan runtime is not loaded');
    if (D.cableReady) await D.cableReady.catch(() => {});

    /** @type {object[]} wire log */
    const reads = [];
    /**
     * Variants already read, so alias groups are read once.
     * @type {Map<string, string>} variant -> group
     */
    const seen = new Map();
    let answered = 0;
    const tick = (text) => {
      if (h.onProgress) h.onProgress(D.report(reads, []), text || '');
    };
    for (let i = 0; i < targets.length; i++) {
      if (cancelled) break;
      const t = targets[i];
      const at = `${i + 1}/${targets.length}`;
      tick(`${at} ${t.label} (${t.group})`);
      if (cancelled) break;
      let sgbd;
      try {
        sgbd = await D.resolve(t.group);
      } catch (e) {
        sgbd = null;
      }
      if (cancelled) break;
      if (!sgbd) {
        reads.push({
          target: t.group,
          job: 'FS_LESEN',
          error: 'no response',
        });
        tick(`${at} ${t.label} (${t.group}) - silent`);
        continue;
      }
      if (seen.has(sgbd)) {
        continue;
      }
      seen.set(sgbd, t.group);
      const pick = await ecuTreeFaultJobFor(sgbd, D.jobNames, D.jobArgs);
      if (!pick) {
        reads.push({
          target: t.group,
          variant: sgbd,
          job: 'FS_LESEN',
          error: 'declares no fault read',
        });
        continue;
      }
      if (cancelled) break;
      const { job, arg } = pick;
      try {
        const d = await D.run(sgbd, job, arg);
        reads.push({
          target: t.group,
          variant: sgbd,
          // the report looks for the plain fault read
          job: 'FS_LESEN',
          arg: arg || null,
          sets: (d && d.sets) || [],
        });
        answered++;
        tick(`${at} ${t.label} -> ${sgbd}`);
      } catch (e) {
        reads.push({
          target: t.group,
          variant: sgbd,
          job: 'FS_LESEN',
          arg: arg || null,
          error: String((e && e.message) || e),
        });
      }
      tick('');
    }
    // All failing means no cable, not a car of silent modules.
    if (!cancelled && !answered && reads.length && reads.every((r) => r.error))
      throw new Error('No adapter connected');
    return { report: D.report(reads, []), lines: [], cancelled };
  })();
  return {
    done,
    cancel: () => {
      cancelled = true;
    },
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ECU_TREE_WALK_TICK_MS,
    ECU_TREE_WALK_SKIP_BUSES,
    ecuTreeWalkTargets,
    ecuTreeFaultJobFor,
    ecuTreeWalkStart,
  };
}
