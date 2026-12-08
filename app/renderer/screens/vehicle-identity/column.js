/**
 * @file Vehicle identity: reads one identity master (FA or ZCS record, VIN,
 * stored odometer) into its own column. Columns are never merged, so a
 * swapped module shows as a disagreement.
 */

/* exported viFamilyName, viReadColumn */

/**
 * One source-strip entry.
 * @typedef {object} ViSource
 * @property {string} sg - Family name or SGBD.
 * @property {boolean} ok
 * @property {string} what - What was read, or why it failed.
 */

/**
 * A job and the result to read off it.
 * @typedef {object} ViInfoPick
 * @property {string} job
 * @property {string} result
 */

/**
 * One master's column, before decoding.
 * @typedef {object} ViColumn
 * @property {ViIdentityModule} m
 * @property {ViReadKeys|null} keys - Coding keys (ZCS).
 * @property {FaOrder|null} fa - Parsed order (FA).
 * @property {string|null} faRaw - Order text.
 * @property {string|null} vin - Full VIN or production number.
 * @property {number|null} km - Stored odometer, km.
 * @property {string} [title] - Column title.
 * @property {ViEtkDecode|null} [etk] - Parts-catalogue decode of the VIN.
 * @property {ViColumnInfo} [info]
 * @property {string[]} [codes] - SA codes.
 */

/** Result-name pattern for the VIN. */
const VI_VIN_ROLE = /^(AIF_)?FG_?NR$|^FGSTNR/i;
/** Result name of a cluster's stored odometer (exact match). */
const VI_KM_STORED_ROLE = /^STAT_GWSZ_WERT$/i;

/** Odometer readings above this are misreads. */
const VI_KM_MAX = 2000000;
/** Blank 3-byte odometer field. */
const VI_KM_BLANK = 0xffffff;

const VI_KMB_EEPROM_ARG = '0x28;4';
const VI_KMB_EEPROM_JOB = 'EEPROM_LESEN';

const VI_EWS_KD_BLOCK = '0';
const VI_EWS_KD_JOB = 'KD_DATEN_LESEN';
/** KD block 0 bytes needed; km is bytes 2..4. */
const VI_EWS_KD_MIN_BYTES = 5;

/**
 * The read job declaring a result matching `role`, fewest other results first.
 * @param {string} sgbd
 * @param {ViJob[]} jobs
 * @param {RegExp} role
 * @returns {Promise<ViInfoPick|null>}
 */
async function viPickInfoJob(sgbd, jobs, role) {
  let best = null;
  for (const j of jobs) {
    if (!viIsRead(j.name)) continue;
    const names = await viJobResults(sgbd, j.name);
    const hit = names.find((n) => role.test(n));
    if (!hit) continue;
    const others = names.filter((n) => n !== hit && n !== 'JOB_STATUS').length;
    if (!best || others < best.others) {
      best = { job: j.name, result: hit, others };
    }
  }
  return best ? { job: best.job, result: best.result } : null;
}

/**
 * The master's module family name (EWS, KMB), shortest name first.
 * @param {Object<string, SgfamRow>|null} fam - Chassis family map.
 * @param {ViIdentityModule|null|undefined} m
 * @returns {string|null}
 */
function viFamilyName(fam, m) {
  if (!fam || !m) return null;
  const sg = String(m.sgbd || '').toUpperCase();
  const want = viSgShortNames(m.diagSgbd || m.sgbd, m.code);
  const cands = Object.keys(fam).filter((k) => k === sg || want.includes(k));
  if (!cands.length) return null;
  const cabdIs = (k) =>
    String((fam[k] && fam[k].cabd) || '').toUpperCase() === sg ? 0 : 1;
  cands.sort(
    (a, b) => a.length - b.length || cabdIs(a) - cabdIs(b) || (a < b ? -1 : 1)
  );
  return cands[0];
}

/**
 * Read the master's order into the column.
 * @param {ViIdentityModule} m - A master with `fa`.
 * @param {ViColumn} col
 * @param {ViSource[]} sources
 * @param {string} sg - Name to report under.
 * @returns {Promise<void>}
 */
async function viReadOrderInto(m, col, sources, sg) {
  try {
    const values = await viRunValues(m.sgbd, m.faJob.job);
    const text = await viFaText(values, m.faJob.result);
    if (text) {
      col.faRaw = text;
      col.fa = VehicleIdentity.parseFa(text);
      sources.push({ sg, ok: true, what: `order via ${m.faJob.job}` });
    } else {
      sources.push({
        sg,
        ok: false,
        what: `${m.faJob.job}: no order in reply`,
      });
    }
  } catch (e) {
    sources.push({ sg, ok: false, what: 'no answer' });
  }
}

/**
 * Read the master's coding keys into the column.
 * @param {ViIdentityModule} m - A master with `zcs`.
 * @param {ViColumn} col
 * @param {ViSource[]} sources
 * @param {string} sg - Name to report under.
 * @returns {Promise<void>}
 */
async function viReadKeysInto(m, col, sources, sg) {
  try {
    const values = await viRunValues(m.sgbd, m.zcsJob.job);
    const k = viKeysFrom(values, m.zcsJob.keys);
    if (k) {
      col.keys = k;
      sources.push({
        sg,
        ok: true,
        what:
          k.source === 'named'
            ? `keys via ${m.zcsJob.job}`
            : `key region at byte ${k.offset}`,
      });
    } else {
      // invalid keys are not shown
      sources.push({
        sg,
        ok: false,
        what: `${m.zcsJob.job}: no valid key in reply`,
      });
    }
  } catch (e) {
    sources.push({ sg, ok: false, what: 'no answer' });
  }
}

/**
 * Read the VIN from the first SGBD that declares one.
 * @param {string[]} sgbds - Coding SGBD first, then diagnostic.
 * @param {Map<string, ViJob[]>} jobsOf - Declared jobs per SGBD.
 * @returns {Promise<string|null>}
 */
async function viReadVin(sgbds, jobsOf) {
  for (const sg of sgbds) {
    const pick = await viPickInfoJob(sg, jobsOf.get(sg), VI_VIN_ROLE);
    if (!pick) continue;
    try {
      const values = await viRunValues(sg, pick.job);
      const v = values.has(pick.result)
        ? String(values.get(pick.result)).trim()
        : '';
      if (v) return viVinBody(v);
    } catch (e) {
      /* try the next */
    }
  }
  return null;
}

/**
 * Read one master's record, VIN and stored (never live) odometer.
 * @param {ViIdentityModule} m
 * @param {ViSource[]} sources
 * @param {(m: ViIdentityModule) => string|null} famName
 * @returns {Promise<ViColumn>} Fields null where nothing answered.
 */
async function viReadColumn(m, sources, famName) {
  /** @type {ViColumn} */
  const col = { m, keys: null, fa: null, faRaw: null, vin: null, km: null };
  const sg = famName(m) || m.sgbd;
  if (m.fa) await viReadOrderInto(m, col, sources, sg);
  if (m.zcs && !col.fa) await viReadKeysInto(m, col, sources, sg);
  // coding SGBD first, then diagnostic
  const sgbds = [m.sgbd];
  if (m.diagSgbd && m.diagSgbd !== m.sgbd) sgbds.push(m.diagSgbd);
  const jobsOf = new Map();
  for (const sg of sgbds) jobsOf.set(sg, await viJobs(sg));
  col.vin = await viReadVin(sgbds, jobsOf);
  for (const sg of sgbds) {
    const stored = await viReadStoredOdometer(sg, jobsOf.get(sg));
    if (stored != null) {
      col.km = stored;
      break;
    }
  }
  return col;
}

/**
 * A module's stored odometer in km: named result, cluster EEPROM, or EWS KD block.
 * @param {string} sgbd
 * @param {ViJob[]} jobs
 * @returns {Promise<number|null>}
 */
async function viReadStoredOdometer(sgbd, jobs) {
  const has = (name) =>
    Array.isArray(jobs) && jobs.some((j) => j && j.name === name);
  const pick = await viPickInfoJob(sgbd, jobs, VI_KM_STORED_ROLE);
  if (pick) {
    try {
      const values = await viRunValues(sgbd, pick.job);
      const v = values.has(pick.result)
        ? Number(String(values.get(pick.result)).trim())
        : NaN;
      if (Number.isFinite(v) && v > 0 && v < VI_KM_MAX) return v;
    } catch (e) {
      /* try the raw reads */
    }
  }
  if (has(VI_KMB_EEPROM_JOB)) {
    const km = await viReadKmbOdometer(sgbd);
    if (km != null) return km;
  }
  if (has(VI_EWS_KD_JOB)) {
    const km = await viReadEwsOdometer(sgbd);
    if (km != null) return km;
  }
  return null;
}

/**
 * Cluster stored odometer from EEPROM (big-endian km in bytes 1..3).
 * @param {string} sgbd
 * @returns {Promise<number|null>}
 */
async function viReadKmbOdometer(sgbd) {
  try {
    const values = await viRunValues(
      sgbd,
      VI_KMB_EEPROM_JOB,
      VI_KMB_EEPROM_ARG
    );
    const bytes = viBytes(values.has('DATEN') ? values.get('DATEN') : null);
    if (!bytes || bytes.length < 4) return null;
    const km = (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
    if (km === 0 || km === VI_KM_BLANK) return null;
    if (km > VI_KM_MAX) return null;
    return km;
  } catch (e) {
    return null;
  }
}

/**
 * EWS stored odometer from KD block 0 (little-endian km at offset 2).
 * @param {string} sgbd
 * @returns {Promise<number|null>}
 */
async function viReadEwsOdometer(sgbd) {
  let jobs;
  try {
    jobs = await viJobs(sgbd);
  } catch (e) {
    return null;
  }
  const hasKd =
    Array.isArray(jobs) && jobs.some((j) => j && j.name === VI_EWS_KD_JOB);
  if (!hasKd) return null;
  try {
    const values = await viRunValues(sgbd, VI_EWS_KD_JOB, VI_EWS_KD_BLOCK);
    const raw = values.has('KD_DATEN') ? values.get('KD_DATEN') : null;
    const bytes = viBytes(raw);
    if (!bytes || bytes.length < VI_EWS_KD_MIN_BYTES) return null;
    // all-FF block is blank
    if (bytes.slice(0, VI_EWS_KD_MIN_BYTES).every((b) => b === 0xff))
      return null;
    const km = bytes[2] | (bytes[3] << 8) | (bytes[4] << 16);
    if (km === 0 || km === VI_KM_BLANK) return null;
    return km;
  } catch (e) {
    return null;
  }
}
