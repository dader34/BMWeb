/**
 * @file Replays captured engine telegrams through the BEST2 VM and compares
 * the decoded values. Test-only; never reaches a bus.
 */
/* exported vmObserve, vmStats, vmReplay */

/** Job code per SGBD, null when none ships. */
const VM_CODE_CACHE = new Map();
/** Tables per SGBD. */
const VM_TABLE_CACHE = new Map();

/** BMW-FAST header flag; the low bits are the length. */
const FRAME_FLAG = 0x80;
/** Longer payloads need the long header; not re-wrapped. */
const SHORT_FRAME_MAX = 0x40;

/**
 * Engine system-set results; never diffed.
 * @type {Set<string>}
 */
const VM_SYSTEM_RESULTS = new Set([
  'OBJECT',
  'JOBNAME',
  'VARIANTE',
  'GRUPPE',
  'FAMILIE',
  'SAETZE',
  'JOBSTATUS',
  'UBATTCURRENT',
  'UBATTHISTORY',
  'IGNITIONCURRENT',
  'IGNITIONHISTORY',
  'SPRACHE',
]);

/** Disagreeing jobs kept in the tally. */
const VM_WORST_KEEP = 40;
/** Differing keys kept per job. */
const VM_DIFFS_PER_JOB = 6;

/**
 * Parse a telegram like "82-12-F1-21-F0" into bytes.
 * @param {string|number[]} s - text, or bytes already
 * @returns {?number[]} null when not a telegram
 */
function telBytes(s) {
  if (Array.isArray(s)) return s.map(Number);
  if (typeof s !== 'string' || !s) return null;
  const parts = s.split('-');
  const out = [];
  for (const p of parts) {
    const v = parseInt(p, 16);
    if (!Number.isFinite(v)) return null;
    out.push(v);
  }
  return out;
}

/**
 * Fetch a JSON file.
 * @param {string} path - relative URL
 * @returns {Promise<?object>} null on failure
 */
async function vmFetchJson(path) {
  const res = await fetch(path);
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

/**
 * Shipped-code manifest: SGBD names, false when none ships, null until read.
 * @type {?(Set<string>|false)}
 */
let VM_INDEX = null;

/**
 * Whether job code ships for an SGBD, per the manifest.
 * @param {string} key - lower-cased SGBD name
 * @returns {Promise<boolean>}
 */
async function vmHasCode(key) {
  if (VM_INDEX === null) {
    const idx = await vmFetchJson('data/job-code/index.json');
    // no manifest: assume yes and let a 404 decide
    VM_INDEX = idx && Array.isArray(idx.sgbds) ? new Set(idx.sgbds) : false;
  }
  return VM_INDEX === false || VM_INDEX.has(key);
}

/**
 * Job code for an SGBD, cached.
 * @param {string} sgbd - any case
 * @returns {Promise<?object>} null when none ships
 */
async function vmCodeFor(sgbd) {
  const key = String(sgbd).toLowerCase();
  if (!VM_CODE_CACHE.has(key)) {
    const shipped = await vmHasCode(key);
    VM_CODE_CACHE.set(
      key,
      shipped ? await vmFetchJson(`data/job-code/${key}.json`) : null
    );
  }
  return VM_CODE_CACHE.get(key);
}

/**
 * The SGBD's tables, cached; empty when none ship.
 * @param {string} sgbd - any case
 * @returns {Promise<Object<string, object[]>>} table name -> rows
 */
async function vmTablesFor(sgbd) {
  const key = String(sgbd).toLowerCase();
  if (!VM_TABLE_CACHE.has(key)) {
    VM_TABLE_CACHE.set(
      key,
      (await vmFetchJson(`data/sgbd-tables/${key}.json`)) || {}
    );
  }
  return VM_TABLE_CACHE.get(key);
}

/**
 * A replay outcome.
 * @typedef {Object} VmReplayResult
 * @property {object[]} [sets]
 * @property {string} [skipped] - why nothing was replayed
 */

/**
 * Replay a job through the VM on the engine's captured telegrams; never throws.
 * @param {string} sgbd
 * @param {string} job
 * @param {object[]} engineSets
 * @param {?string} arg
 * @returns {Promise<VmReplayResult>}
 */
async function vmReplay(sgbd, job, engineSets, arg) {
  if (typeof Best2Vm === 'undefined') return { skipped: 'vm not loaded' };
  const code = await vmCodeFor(sgbd);
  if (!code) return { skipped: 'no job code shipped' };
  if (
    code.jobs[job] === undefined &&
    code.jobs[String(job).toUpperCase()] === undefined
  ) {
    return { skipped: 'job not in export' };
  }
  // Request/answer pairs; a payload-only answer gets its header rebuilt from
  // the request with addresses swapped.
  const pairs = [];
  for (const s of engineSets || []) {
    const req = telBytes(s._TEL_AUFTRAG ?? s._TEL_AUFTRAG_L);
    let ans = telBytes(s._TEL_ANTWORT);
    // already a whole frame? judge by the length field, not the addresses
    const framed =
      ans &&
      ans.length >= 4 &&
      (ans[0] & FRAME_FLAG) !== 0 &&
      ((ans[0] & 0x3f) === ans.length - 3 ||
        (ans[0] & 0x3f) === ans.length - 4);
    if (
      !framed &&
      ans &&
      req &&
      req.length >= 3 &&
      ans.length < SHORT_FRAME_MAX
    ) {
      // header + payload + checksum
      const frame = [FRAME_FLAG | ans.length, req[2], req[1]].concat(ans);
      let sum = 0;
      for (const b of frame) sum = (sum + b) & 0xff;
      frame.push(sum);
      ans = frame;
    }
    if (ans) pairs.push([req ? String(req) : null, ans]);
  }
  if (!pairs.length) return { skipped: 'engine published no telegrams' };
  const byReq = new Map(pairs.filter((p) => p[0]).map((p) => [p[0], p[1]]));
  const lastAns = pairs[pairs.length - 1][1];
  // an uncaptured request (e.g. INITIALISIERUNG) gets the job's last answer
  try {
    const vm = new Best2Vm(code, {
      tables: await vmTablesFor(sgbd),
      args: arg == null ? '' : String(arg),
      send: (out) => {
        const hit = byReq.get(String(Array.from(out)));
        if (hit) return hit;
        return lastAns;
      },
      // replaying captured bytes: nothing reaches a bus
      allowWrites: true,
    });
    return { sets: vm.run(job, arg == null ? '' : String(arg)) };
  } catch (e) {
    return { skipped: `vm error: ${e.message}` };
  }
}

/**
 * One result the VM and the engine disagree on.
 * @typedef {Object} VmDiff
 * @property {string} key
 * @property {*} engine
 * @property {*} vm
 */

/**
 * Compare engine and VM data sets; numbers compare numerically, byte arrays as "AB-CD".
 * @param {object[]} engineSets - system set included
 * @param {object[]} vmSets
 * @returns {{checked: number, diffs: VmDiff[]}}
 */
function vmDiffSets(engineSets, vmSets) {
  const diffs = [];
  let checked = 0;
  const data = (engineSets || []).filter(
    (s) => !Object.keys(s).some((k) => VM_SYSTEM_RESULTS.has(k))
  );
  for (let i = 0; i < data.length; i++) {
    const want = data[i];
    const got = (vmSets || [])[i] || {};
    for (const [k, wv] of Object.entries(want)) {
      if (k.startsWith('_') || VM_SYSTEM_RESULTS.has(k)) continue;
      checked++;
      let gv = got[k];
      if (Array.isArray(gv)) {
        gv = gv
          .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
          .join('-');
      }
      const wn = parseFloat(wv),
        gn = parseFloat(gv);
      const same =
        Number.isFinite(wn) &&
        Number.isFinite(gn) &&
        /^[-+0-9.eE]+$/.test(String(wv).trim())
          ? Math.abs(wn - gn) <= Math.max(1e-6, Math.abs(wn) * 1e-9)
          : String(wv) === String(gv);
      if (!same) diffs.push({ key: k, engine: wv, vm: gv });
    }
  }
  return { checked, diffs };
}

/**
 * Running tally of replayed jobs.
 * @typedef {Object} VmStats
 * @property {number} jobs
 * @property {number} checked - results compared
 * @property {number} disagreed - results that differed
 * @property {number} skipped
 * @property {Object<string, number>} bySkip - reason -> count
 * @property {Array<{sgbd: string, job: string, diffs: VmDiff[]}>} worst -
 *   recent disagreeing jobs, newest last
 */

/** @type {VmStats} */
const VM_STATS = {
  jobs: 0,
  checked: 0,
  disagreed: 0,
  skipped: 0,
  bySkip: {},
  worst: [],
};

/**
 * The running tally.
 * @returns {VmStats}
 */
function vmStats() {
  return VM_STATS;
}

/**
 * Replay, diff and tally a job, per the 'vm' setting ('off' skips).
 * @param {string} sgbd
 * @param {string} job
 * @param {object[]} engineSets
 * @param {?string} arg
 * @returns {Promise<?object[]>} the VM's sets when the setting is 'on'
 */
async function vmObserve(sgbd, job, engineSets, arg) {
  const mode =
    typeof Settings !== 'undefined' ? Settings.get('vm', 'off') : 'off';
  if (mode === 'off') return null;
  const r = await vmReplay(sgbd, job, engineSets, arg);
  if (r.skipped) {
    VM_STATS.skipped++;
    VM_STATS.bySkip[r.skipped] = (VM_STATS.bySkip[r.skipped] || 0) + 1;
    return null;
  }
  const { checked, diffs } = vmDiffSets(engineSets, r.sets);
  VM_STATS.jobs++;
  VM_STATS.checked += checked;
  VM_STATS.disagreed += diffs.length;
  if (diffs.length) {
    VM_STATS.worst.push({ sgbd, job, diffs: diffs.slice(0, VM_DIFFS_PER_JOB) });
    if (VM_STATS.worst.length > VM_WORST_KEEP) VM_STATS.worst.shift();
    console.warn(
      `[vm] ${sgbd}:${job} ${diffs.length}/${checked} differ`,
      diffs.slice(0, VM_DIFFS_PER_JOB)
    );
  }
  return mode === 'on' ? r.sets : null;
}

if (typeof window !== 'undefined') {
  window.vmObserve = vmObserve;
  window.vmStats = vmStats;
  window.vmReplay = vmReplay;
}
