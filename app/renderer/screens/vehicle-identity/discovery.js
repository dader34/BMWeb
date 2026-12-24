/**
 * @file Vehicle identity: finds which control units hold the car's build
 * record (ZCS coding keys on older cars, FA order on E60+), from each
 * module's own declared jobs and results.
 */

/* exported viIdentityModulesCached */

/**
 * @typedef {object} ViJob
 * @property {string} name
 */

/**
 * Result names for the three coding keys.
 * @typedef {object} ViKeyNames
 * @property {string} gm - Base features (GM).
 * @property {string} sa - Optional equipment (SA).
 * @property {string} vn - Version number (VN or VM).
 */

/**
 * A confirmed coding-key read.
 * @typedef {object} ViZcsJob
 * @property {string} job
 * @property {ViKeyNames} keys
 */

/**
 * A confirmed vehicle-order read.
 * @typedef {object} ViFaJob
 * @property {string} job
 * @property {string} result
 */

/**
 * A control unit that answers an identity read.
 * @typedef {object} ViIdentityModule
 * @property {string} sgbd - SGBD to ask (coding SGBD where it ships).
 * @property {string} diagSgbd - Diagnostic SGBD; often holds VIN and odometer.
 * @property {string|null} code - Config code.
 * @property {string} label - Config label.
 * @property {boolean} fa - Answers with the vehicle order.
 * @property {boolean} zcs - Answers with the coding key.
 * @property {ViFaJob|null} faJob
 * @property {ViZcsJob|null} zcsJob
 */

/**
 * Identity-job index entry for one SGBD.
 * @typedef {object} ViIndexEntry
 * @property {{ job: string }[]} [zcs] - Candidate key jobs.
 * @property {{ job: string }[]} [fa] - Candidate order jobs.
 */

/** Result-name patterns of the three coding keys, GM/SA/VN order. */
const VI_KEY_ROLE = [/^GM$/i, /^SA$/i, /^V[NM]$/i];

/** Internal result names. */
const VI_INTERNAL = /^_/;

/** Result names carrying the vehicle order. */
const VI_FA_RESULT_ROLE = /FAHRZEUGAUFTRAG|STANDARD_FA/i;

/** Coding reads that make a coding SGBD usable. */
const VI_CODING_READS = ['C_ZCS_LESEN', 'C_FA_LESEN'];

/** Config codes whose family short name differs. */
const VI_SG_ALIAS = { KOMBI: 'KMB' };

/**
 * Whether a job is a read. This screen must never change the car.
 * @param {string} name
 * @returns {boolean} False if the classifier is not loaded.
 */
function viIsRead(name) {
  return typeof isWriteJob === 'function' ? !isWriteJob(name) : false;
}

/**
 * The jobs an ECU declares.
 * @param {string} sgbd
 * @returns {Promise<ViJob[]>}
 */
async function viJobs(sgbd) {
  try {
    const list = await api(`/api/ecu/${sgbd}/jobs`);
    if (Array.isArray(list)) {
      return list
        .map((j) => (typeof j === 'string' ? { name: j } : j))
        .filter((j) => j && j.name);
    }
    if (list && typeof list === 'object') {
      return Object.keys(list).map((k) => ({ name: k, ...(list[k] || {}) }));
    }
  } catch (e) {
    /* no job table */
  }
  return [];
}

/**
 * One job's declared result names.
 * @param {string} sgbd
 * @param {string} job
 * @returns {Promise<string[]>}
 */
async function viJobResults(sgbd, job) {
  try {
    const rows = await api(
      `/api/ecu/${sgbd}/results/${encodeURIComponent(job)}`
    );
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) =>
        String(typeof r === 'string' ? r : (r && r.name) || '')
          .split(':')[0]
          .trim()
      )
      .filter((n) => n && !VI_INTERNAL.test(n));
  } catch (e) {
    return [];
  }
}

/**
 * The coding SGBD (CABD) for a diagnostic SGBD; coding is read from it.
 * @param {string} sgbd - Diagnostic SGBD.
 * @param {string|null|undefined} code - Config code.
 * @param {string} chassisId - Upper-case chassis id.
 * @returns {Promise<string|null>} Lowercase CABD, or null.
 */
async function viCodingSgbdFor(sgbd, code, chassisId) {
  const t = (typeof window !== 'undefined' && window.BMW_TABLES) || null;
  // this chassis's family table only; all tables if the chassis is unknown
  const one = t && chassisId && t[String(chassisId).toUpperCase()];
  const tables =
    one && one.sgfam
      ? [one]
      : t
        ? Object.values(t).filter((x) => x && x.sgfam)
        : [];
  const wantKeys = viSgShortNames(sgbd, code);
  const cabds = [];
  for (const tbl of tables) {
    for (const [sg, row] of Object.entries(tbl.sgfam)) {
      if (!row || !row.cabd) continue;
      if (wantKeys.includes(sg.toUpperCase())) {
        // rows declaring a coding read first
        cabds.push({
          cabd: String(row.cabd).toLowerCase(),
          rank: (row.zcs ? 2 : 0) + (row.fa ? 1 : 0),
        });
      }
    }
  }
  cabds.sort((a, b) => b.rank - a.rank);
  for (const { cabd } of cabds) {
    if (cabd.startsWith('c_') && (await viHasCodingRead(cabd))) return cabd;
  }
  return null;
}

/**
 * Candidate family short names for an SGBD or config code, with "A" variants.
 * @param {string|null|undefined} sgbd
 * @param {string|null|undefined} code
 * @returns {string[]} Upper case.
 */
function viSgShortNames(sgbd, code) {
  const raw = [String(code || ''), String(sgbd || '')]
    .map((x) => x.toUpperCase().replace(/[0-9]+$/, ''))
    .filter(Boolean);
  const out = new Set();
  for (const r of raw) {
    const base = VI_SG_ALIAS[r] || r;
    out.add(base);
    out.add('A' + base);
  }
  return [...out];
}

/**
 * Whether a CABD ships and declares a coding read.
 * @param {string} sgbd
 * @returns {Promise<boolean>}
 */
async function viHasCodingRead(sgbd) {
  const jobs = await viJobs(sgbd);
  if (!jobs.length) return false;
  const names = jobs.map((j) => j.name);
  return VI_CODING_READS.some((n) => names.includes(n));
}

/**
 * Candidate identity jobs for an SGBD.
 * @param {string} sgbd
 * @returns {ViIndexEntry|null}
 */
function viIndexFor(sgbd) {
  const t = (typeof window !== 'undefined' && window.BMW_TABLES) || null;
  const idx = t && t._identity;
  return (idx && idx[String(sgbd).toLowerCase()]) || null;
}

/**
 * Confirm a key-read candidate against the ECU's declared results.
 * @param {string} sgbd
 * @param {string} job
 * @returns {Promise<ViZcsJob|null>}
 */
async function viConfirmZcs(sgbd, job) {
  if (!viIsRead(job)) return null;
  const names = await viJobResults(sgbd, job);
  const keys = VI_KEY_ROLE.map((re) => names.find((n) => re.test(n)));
  return keys.every(Boolean)
    ? { job, keys: { gm: keys[0], sa: keys[1], vn: keys[2] } }
    : null;
}

/**
 * Confirm an order-read candidate against the ECU's declared results.
 * @param {string} sgbd
 * @param {string} job
 * @returns {Promise<ViFaJob|null>}
 */
async function viConfirmFa(sgbd, job) {
  if (!viIsRead(job)) return null;
  const names = await viJobResults(sgbd, job);
  const hit = names.find((n) => VI_FA_RESULT_ROLE.test(n));
  return hit ? { job, result: hit } : null;
}

/**
 * The job that reads the three coding keys.
 * @param {string} sgbd
 * @param {ViJob[]} jobs
 * @returns {Promise<ViZcsJob|null>}
 */
async function viPickZcsJob(sgbd, jobs) {
  const declared = new Set(jobs.map((j) => j.name));
  const idx = viIndexFor(sgbd);
  for (const cand of (idx && idx.zcs) || []) {
    if (!declared.has(cand.job)) continue;
    const got = await viConfirmZcs(sgbd, cand.job);
    if (got) return got;
  }
  return null;
}

/**
 * The job that reads the vehicle order.
 * @param {string} sgbd
 * @param {ViJob[]} jobs
 * @returns {Promise<ViFaJob|null>}
 */
async function viPickFaJob(sgbd, jobs) {
  const declared = new Set(jobs.map((j) => j.name));
  const idx = viIndexFor(sgbd);
  for (const cand of (idx && idx.fa) || []) {
    if (!declared.has(cand.job)) continue;
    const got = await viConfirmFa(sgbd, cand.job);
    if (got) return got;
  }
  return null;
}

/**
 * Distinct ECUs of a chassis config, in order.
 * @param {string} chassisId - Upper-case.
 * @returns {Promise<object[]>}
 */
async function viConfigEcus(chassisId) {
  let ch;
  try {
    ch = await api(`/api/chassis/${chassisId}`);
  } catch (e) {
    return [];
  }
  const seen = new Set();
  const ecus = [];
  for (const s of ch.sections || []) {
    for (const e of s.ecus || []) {
      if (!e.sgbd || seen.has(e.sgbd)) continue;
      seen.add(e.sgbd);
      ecus.push(e);
    }
  }
  return ecus;
}

/**
 * Probe one ECU for an identity read, coding SGBD first.
 * @param {object} e - Config ECU row ({ sgbd, code, label }).
 * @param {string} chassisId - Upper-case.
 * @returns {Promise<ViIdentityModule|null>}
 */
async function viProbeEcu(e, chassisId) {
  const codingSgbd = await viCodingSgbdFor(e.sgbd, e.code, chassisId);
  for (const sgbd of [codingSgbd, e.sgbd]) {
    if (!sgbd) continue;
    const jobs = await viJobs(sgbd);
    if (!jobs.length) continue;
    const zcsJob = await viPickZcsJob(sgbd, jobs);
    const faJob = await viPickFaJob(sgbd, jobs);
    if (!zcsJob && !faJob) continue;
    return {
      sgbd,
      diagSgbd: String(e.sgbd).toLowerCase(),
      code: e.code || null,
      label: e.label || e.sgbd,
      fa: !!faJob,
      zcs: !!zcsJob,
      faJob,
      zcsJob,
    };
  }
  return null;
}

/**
 * Start one probe per module of the chassis.
 * @param {string|null|undefined} chassisId - Any case.
 * @returns {Promise<Array<Promise<ViIdentityModule|null>>>}
 */
async function viIdentityProbes(chassisId) {
  const id = String(chassisId || '').toUpperCase();
  const ecus = await viConfigEcus(id);
  if (!ecus.length) return [];
  if (typeof loadTables === 'function') await loadTables();
  return ecus.map((e) => viProbeEcu(e, id).catch(() => null));
}

/**
 * Probes per chassis.
 * @type {Map<string, Promise<ViIdentityModule[]>>}
 */
const _viIdentCache = new Map();

/**
 * Cached probes: `all` lists every master, `any` is true at the first answer.
 * @param {string|null|undefined} chassisId - Any case.
 * @returns {{all: Promise<ViIdentityModule[]>, any: Promise<boolean>}}
 */
function viIdentityCached(chassisId) {
  const id = String(chassisId || '').toUpperCase();
  if (_viIdentCache.has(id)) return _viIdentCache.get(id);
  const probesP = viIdentityProbes(id);
  const all = probesP
    .then((ps) => Promise.all(ps))
    .then((list) => list.filter(Boolean));
  const any = probesP.then(
    (ps) =>
      new Promise((resolve) => {
        if (!ps.length) return resolve(false);
        let left = ps.length;
        for (const p of ps) {
          p.then((r) => {
            if (r) resolve(true);
            if (--left === 0) resolve(false);
          });
        }
      })
  );
  const rec = { all, any };
  _viIdentCache.set(id, rec);
  // Nothing found may be a failed load: probe again next time.
  const forget = () => _viIdentCache.delete(id);
  all.then((list) => list.length || forget(), forget);
  return rec;
}

/**
 * The identity modules for a chassis, cached.
 * @param {string|null|undefined} chassisId - Any case.
 * @returns {Promise<ViIdentityModule[]>}
 */
function viIdentityModulesCached(chassisId) {
  return viIdentityCached(chassisId).all;
}
