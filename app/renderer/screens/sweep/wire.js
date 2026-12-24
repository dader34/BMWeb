/**
 * @file Whole-vehicle sweep wire helpers: fault and detail reads, telling a
 * missing job from a silent bus, and the sweep cancel token.
 */

/* exported readFaults, jobRefusal, isMissingJob, cancelSweep, claimSweep, fillFaultDetail */

/**
 * A fault data set from FS_LESEN, optionally enriched by FS_LESEN_DETAIL.
 * @typedef {object} FaultEntry
 * @property {unknown} [F_HEX_CODE] - raw fault word
 * @property {string|number} [F_ORT_NR] - location number
 * @property {string} [F_ORT_TEXT] - location text (German)
 * @property {string} [F_VORHANDEN_TEXT] - present/stored text
 * @property {string} [F_SYMPTOM_TEXT]
 * @property {string} [F_PCODE_STRING] - detail read only
 * @property {string} [F_PCODE7_STRING]
 * @property {string|number} [F_HFK] - occurrence counter
 * @property {string|number} [F_LZ] - fallback for F_HFK
 * @property {string|number} [F_ART_ANZ] - count of F_ARTn_TEXT
 */

/**
 * The single argument a fault read declares (its name is the keyword to
 * send), or ''. Some modules report only part of the memory without it.
 * @param {string} sgbd
 * @param {string} [job] - default FS_LESEN
 * @returns {Promise<string>}
 */
async function faultReadArg(sgbd, job) {
  const name = job || 'FS_LESEN';
  if (!_faultArg.has(sgbd)) {
    _faultArg.set(
      sgbd,
      api(`/api/ecu/${sgbd}/arguments/${name}`)
        .then((j) => {
          const args = (j && j.arguments) || [];
          if (args.length !== 1) return '';
          return String(args[0] && (args[0].ARG || args[0].name)) || '';
        })
        .catch(() => {
          // a failed lookup is tried again next time
          _faultArg.delete(sgbd);
          return '';
        })
    );
  }
  return _faultArg.get(sgbd);
}
/** faultReadArg cache by SGBD. */
const _faultArg = new Map();

/**
 * Query string for a fault read (group and argument).
 * @param {{sgbd: string, group?: string}} ecu
 * @param {string} [job]
 * @returns {Promise<string>} with leading '?', or ''
 */
async function faultReadQuery(ecu, job) {
  const parts = [];
  if (ecu && ecu.group) parts.push(`group=${encodeURIComponent(ecu.group)}`);
  const arg = await faultReadArg(ecu.sgbd, job);
  if (arg) parts.push(`arg=${encodeURIComponent(arg)}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

/**
 * Read fault memory with FS_LESEN.
 * @param {string} sgbd
 * @returns {Promise<FaultEntry[]>}
 * @throws {Error} On wire failure; never treat it as clean.
 */
async function readFaults(sgbd) {
  const q = await faultReadQuery({ sgbd });
  const d = await api(`/api/ecu/${sgbd}/run/FS_LESEN${q}`, { method: 'POST' });
  const faults = dataSets(d.sets).filter((c) => c.F_HEX_CODE || c.F_ORT_NR);
  const refused = jobRefusal(d);
  if (refused && !faults.length) throw new Error(`FS_LESEN: ${refused}`);
  return faults;
}

/**
 * The JOB_STATUS of an answer the module refused, else null.
 * @param {{sets?: object[]}} d - a job's answer
 * @returns {string|null}
 */
function jobRefusal(d) {
  const st = dataSets(d && d.sets)
    .map((s) => s && s.JOB_STATUS)
    .find((v) => v != null && String(v) !== 'OKAY');
  return st == null ? null : String(st);
}

/**
 * Whether an error means a missing job rather than a silent bus.
 * @param {unknown} e
 * @returns {boolean}
 */
const isMissingJob = (e) =>
  /404|not found|no job|unknown sgbd|no job code|no static route/i.test(
    String((e && e.message) || e)
  );

/**
 * Sweep token; bumping it stops the running sweep.
 * @type {number}
 */
let _sweepToken = 0;

/**
 * Stop the running sweep.
 * @returns {void}
 */
const cancelSweep = () => {
  _sweepToken++;
};

/**
 * Claim a new sweep run.
 * @returns {() => boolean} true while this run owns the bus
 */
function claimSweep() {
  const token = ++_sweepToken;
  return () => token === _sweepToken;
}

/**
 * Merge each fault's detail read into it, keeping the base hex and location.
 * @param {string} sgbd
 * @param {FaultEntry[]} faults - enriched in place
 * @returns {Promise<void>}
 */
async function fillFaultDetail(sgbd, faults) {
  for (const f of faults) {
    if (f.F_ORT_NR == null) continue;
    try {
      const det = await api(
        `/api/ecu/${sgbd}/run/FS_LESEN_DETAIL?arg=${encodeURIComponent(f.F_ORT_NR)}`,
        { method: 'POST' }
      );
      const dset = matchDetail(det.sets, f.F_ORT_NR);
      if (dset) {
        const { F_HEX_CODE: _hex, F_ORT_TEXT: _ort, ...rich } = dset;
        Object.assign(f, rich);
      }
    } catch {
      /* keep base entry */
    }
  }
}

/**
 * The detail set for a fault number; a code-only set only if none has a number.
 * @param {object[]|null|undefined} sets
 * @param {string|number} nr
 * @returns {object|null}
 */
function matchDetail(sets, nr) {
  const list = sets || [];
  return (
    list.find((s) => s.F_ORT_NR == nr) ||
    (list.some((s) => s.F_ORT_NR != null)
      ? null
      : list.find((s) => s.F_PCODE_STRING || s.F_HEX_CODE))
  );
}
