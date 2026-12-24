/**
 * @file Garage storage (no DOM): saved cars, and per car its scans, newest
 * first and capped. Both live in Settings.
 */

/* exported
   GARAGE_CARS_KEY, GARAGE_SCANS_KEY, GARAGE_SCAN_CAP,
   garageCars, garageCar, garageAddCar, garageUpdateCar, garageRemoveCar,
   garageCarLabel, garageFindByVin, garageScans, garageScan, garageAddScan,
   garageRemoveScan, garageScanSummary, garageCarFromHit, garageNewId,
   garageScanFor, garageScanTargetClear, garageScanTarget,
   garagePrevSameKind, garageScanPair */

/** Settings key holding the saved cars. */
const GARAGE_CARS_KEY = 'bmweb.garage.cars';

/** Settings key holding the per-car scan history. */
const GARAGE_SCANS_KEY = 'bmweb.garage.scans';

/** Scans kept per car; the oldest is dropped past this. */
const GARAGE_SCAN_CAP = 50;

/** VIN tail length that identifies the car (production number). */
const GARAGE_VIN_TAIL = 7;

/**
 * One car in the garage.
 * @typedef {object} GarageCar
 * @property {string} id
 * @property {string} [vin] - Full VIN or 7-character short form, upper-case.
 * @property {string} chassis
 * @property {string} label
 * @property {string} added - ISO timestamp.
 * @property {string} [notes]
 * @property {string} [model]
 * @property {string} [body]
 * @property {string} [motor]
 * @property {string} [steer] - 'L' or 'R'.
 * @property {string} [gear] - 'A', 'M' or 'N'.
 * @property {string} [prod] - Build date, YYYYMM(DD), or just YYYY.
 * @property {string[]} [sa] - SA option codes last read on the equipment page.
 */

/**
 * One stored whole-car read; `report` is the live view's report object.
 * @typedef {object} GarageScan
 * @property {string} id
 * @property {string} carId
 * @property {string} at - ISO timestamp.
 * @property {'faults'|'ident'} kind
 * @property {string} [chassis]
 * @property {object} report - IpoProtocolReport as stored.
 * @property {string[]} [lines] - INPA's protocol text.
 * @property {GarageScanSummary} summary
 */

/**
 * The counts a history row shows.
 * @typedef {object} GarageScanSummary
 * @property {number} modules - Modules that answered.
 * @property {number} withFaults
 * @property {number} faults
 * @property {number} silent - Addresses that did not answer.
 */

/**
 * Reads a Settings value, or the fallback when unset or the wrong shape.
 * @param {string} key
 * @param {*} fallback
 * @param {(v: *) => boolean} shapeOk
 * @returns {*}
 */
function garageRead(key, fallback, shapeOk) {
  if (typeof Settings !== 'object' || !Settings || !Settings.get)
    return fallback;
  const v = Settings.get(key, fallback);
  return shapeOk(v) ? v : fallback;
}

/**
 * Writes a Settings value.
 * @param {string} key
 * @param {*} val
 * @returns {void}
 */
function garageWrite(key, val) {
  if (typeof Settings === 'object' && Settings && Settings.set)
    Settings.set(key, val);
}

/**
 * A short time-prefixed local id.
 * @returns {string}
 */
function garageNewId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

/**
 * Every saved car, newest first.
 * @returns {GarageCar[]}
 */
function garageCars() {
  return garageRead(GARAGE_CARS_KEY, [], Array.isArray).slice();
}

/**
 * One saved car by id.
 * @param {string} id
 * @returns {GarageCar|null}
 */
function garageCar(id) {
  return garageCars().find((c) => c.id === id) || null;
}

/**
 * A car's display name: its label, else chassis and model, else VIN.
 * @param {GarageCar} car
 * @returns {string}
 */
function garageCarLabel(car) {
  if (!car) return '';
  if (car.label) return car.label;
  const disp =
    typeof dispChassis === 'function'
      ? dispChassis(car.chassis)
      : car.chassis || '';
  return [disp, car.model].filter(Boolean).join(' ') || car.vin || 'Vehicle';
}

/**
 * The car a VIN belongs to, matched on the last 7 characters.
 * @param {string} vin - Full or short VIN.
 * @returns {GarageCar|null}
 */
function garageFindByVin(vin) {
  const v = String(vin || '')
    .trim()
    .toUpperCase()
    .replace(/\s/g, '');
  if (v.length < GARAGE_VIN_TAIL) return null;
  const tail = v.slice(-GARAGE_VIN_TAIL);
  return (
    garageCars().find((c) => {
      const cv = String(c.vin || '')
        .trim()
        .toUpperCase();
      return (
        cv.length >= GARAGE_VIN_TAIL && cv.slice(-GARAGE_VIN_TAIL) === tail
      );
    }) || null
  );
}

/**
 * Adds a car, or merges it into the one with the same VIN.
 * @param {Partial<GarageCar>} entry - At least a chassis.
 * @returns {GarageCar} the stored car
 */
function garageAddCar(entry) {
  const e = entry || {};
  const vin = String(e.vin || '')
    .trim()
    .toUpperCase()
    .replace(/\s/g, '');
  const existing = vin ? garageFindByVin(vin) : null;
  if (existing) {
    // Keep its id and scans; the longer VIN wins.
    const prev = String(existing.vin || '');
    return garageUpdateCar(existing.id, {
      chassis: e.chassis || existing.chassis,
      label: e.label || existing.label,
      model: e.model || existing.model,
      body: e.body || existing.body,
      motor: e.motor || existing.motor,
      steer: e.steer || existing.steer,
      gear: e.gear || existing.gear,
      prod: e.prod || existing.prod,
      vin: vin.length >= prev.length ? vin || prev : prev,
    });
  }
  /** @type {GarageCar} */
  const car = {
    id: garageNewId(),
    chassis: String(e.chassis || '').toUpperCase(),
    label: String(e.label || ''),
    added: new Date().toISOString(),
  };
  if (vin) car.vin = vin;
  if (e.notes) car.notes = String(e.notes);
  for (const k of ['model', 'body', 'motor', 'steer', 'gear', 'prod'])
    if (e[k]) car[k] = String(e[k]);
  if (!car.label) car.label = garageCarLabel(car);
  garageWrite(GARAGE_CARS_KEY, [car, ...garageCars()]);
  return car;
}

/**
 * Updates a saved car's fields.
 * @param {string} id
 * @param {Partial<GarageCar>} patch - Undefined values are ignored.
 * @returns {GarageCar|null} the updated car
 */
function garageUpdateCar(id, patch) {
  const list = garageCars();
  const i = list.findIndex((c) => c.id === id);
  if (i < 0) return null;
  const next = { ...list[i] };
  for (const [k, v] of Object.entries(patch || {}))
    if (v !== undefined && k !== 'id') next[k] = v;
  list[i] = next;
  garageWrite(GARAGE_CARS_KEY, list);
  return next;
}

/**
 * Removes a car and its scans.
 * @param {string} id
 * @returns {void}
 */
function garageRemoveCar(id) {
  garageWrite(
    GARAGE_CARS_KEY,
    garageCars().filter((c) => c.id !== id)
  );
  const all = garageAllScans();
  if (id in all) {
    delete all[id];
    garageWrite(GARAGE_SCANS_KEY, all);
  }
}

/**
 * The whole scan map, car id -> scans.
 * @returns {Object<string, GarageScan[]>}
 */
function garageAllScans() {
  return garageRead(
    GARAGE_SCANS_KEY,
    {},
    (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  );
}

/**
 * A car's scans, newest first.
 * @param {string} carId
 * @returns {GarageScan[]}
 */
function garageScans(carId) {
  const list = garageAllScans()[carId];
  return Array.isArray(list) ? list.slice() : [];
}

/**
 * One stored scan.
 * @param {string} carId
 * @param {string} scanId
 * @returns {GarageScan|null}
 */
function garageScan(carId, scanId) {
  return garageScans(carId).find((s) => s.id === scanId) || null;
}

/**
 * A report's counts for the history rows.
 * @param {object} report - An IpoProtocolReport.
 * @returns {GarageScanSummary}
 */
function garageScanSummary(report) {
  const mods = (report && report.modules) || [];
  const withFaults = mods.filter((m) => (m.codes || []).length);
  return {
    modules: mods.length,
    withFaults: withFaults.length,
    faults: withFaults.reduce((n, m) => n + m.codes.length, 0),
    silent: ((report && report.silent) || []).length,
  };
}

/**
 * One fault ready to store as JSON, with a byte-array F_HEX_CODE turned into its dashed string.
 * @param {object} code - An FS_LESEN entry.
 * @returns {object}
 */
function garageCompactCode(code) {
  const out = { ...code };
  if (out.F_HEX_CODE != null && typeof out.F_HEX_CODE !== 'string') {
    const flat =
      typeof hexText === 'function'
        ? hexText(out.F_HEX_CODE)
        : String(out.F_HEX_CODE);
    if (flat) out.F_HEX_CODE = flat;
    else delete out.F_HEX_CODE;
  }
  return out;
}

/**
 * Strips a report to the fields the history view and the diff read.
 * @param {object} report - The live IpoProtocolReport.
 * @returns {object}
 */
function garageCompactReport(report) {
  const r = report || {};
  return {
    kind: r.kind === 'ident' ? 'ident' : 'faults',
    modules: (r.modules || []).map((m) => {
      /** @type {object} */
      const out = {
        sgbd: m.sgbd,
        via: m.via,
        label: m.label,
        codes: (m.codes || []).map(garageCompactCode),
      };
      if (m.ident) out.ident = { ...m.ident };
      return out;
    }),
    silent: (r.silent || []).map((s) => ({
      target: s.target,
      label: s.label,
      error: s.error,
    })),
    // Feature verdicts from identification, used by the validity rules.
    ...(r.ffm && typeof r.ffm === 'object' ? { ffm: { ...r.ffm } } : {}),
    // A reopened scan shows the table first.
    showText: false,
  };
}

/**
 * Stores a scan for a car, dropping the oldest past the cap.
 * @param {string} carId
 * @param {object} view - {report, lines} or a bare report.
 * @param {{chassis?: string, at?: string}} [meta]
 * @returns {GarageScan|null} null when there is no report, or it is older
 *   than every scan a full history keeps.
 */
function garageAddScan(carId, view, meta) {
  const v = view || {};
  const report = v.report || (v.modules ? v : null);
  if (!carId || !report || !(report.modules || []).length) return null;
  const m = meta || {};
  const compact = garageCompactReport(report);
  /** @type {GarageScan} */
  const scan = {
    id: garageNewId(),
    carId,
    at: m.at || new Date().toISOString(),
    kind: compact.kind,
    report: compact,
    summary: garageScanSummary(compact),
  };
  if (m.chassis) scan.chassis = String(m.chassis).toUpperCase();
  if (Array.isArray(v.lines) && v.lines.length) scan.lines = v.lines.slice();
  const all = garageAllScans();
  const list = Array.isArray(all[carId]) ? all[carId] : [];
  // A saved shared report may be older than what is here.
  const at = list.findIndex((s) => String(s.at || '') <= scan.at);
  const next = list.slice();
  next.splice(at < 0 ? list.length : at, 0, scan);
  all[carId] = next.slice(0, GARAGE_SCAN_CAP);
  if (!all[carId].includes(scan)) return null;
  garageWrite(GARAGE_SCANS_KEY, all);
  return scan;
}

/**
 * Removes one scan.
 * @param {string} carId
 * @param {string} scanId
 * @returns {void}
 */
function garageRemoveScan(carId, scanId) {
  const all = garageAllScans();
  if (!Array.isArray(all[carId])) return;
  all[carId] = all[carId].filter((s) => s.id !== scanId);
  garageWrite(GARAGE_SCANS_KEY, all);
}

/**
 * A garage entry from a decoded VIN.
 * @param {object} hit - An EtkVinHit.
 * @returns {Partial<GarageCar>}
 */
function garageCarFromHit(hit) {
  const h = hit || {};
  const disp =
    typeof dispChassis === 'function' && h.chassis
      ? dispChassis(h.chassis)
      : h.chassis || '';
  return {
    vin: h.vin,
    chassis: h.chassis,
    label: [disp, h.model].filter(Boolean).join(' '),
    model: h.model,
    body: h.body,
    motor: h.motor,
    steer: h.steer,
    gear: h.gear,
    prod: h.prod,
  };
}

// ---- comparable scans ----

/**
 * The previous scan of the same kind.
 * @param {GarageScan[]} scans - Newest first.
 * @param {string} scanId
 * @returns {GarageScan|null}
 */
function garagePrevSameKind(scans, scanId) {
  const i = (scans || []).findIndex((s) => s.id === scanId);
  if (i < 0) return null;
  const kind = scans[i].kind;
  for (let j = i + 1; j < scans.length; j++)
    if (scans[j].kind === kind) return scans[j];
  return null;
}

/**
 * The newest pair of scans of the same kind, or null.
 * @param {GarageScan[]} scans - Newest first.
 * @returns {{from: GarageScan, to: GarageScan}|null}
 */
function garageScanPair(scans) {
  for (const to of scans || []) {
    const from = garagePrevSameKind(scans, to.id);
    if (from) return { from, to };
  }
  return null;
}

// ---- target car for a scan started from the garage ----

/** How long a scan started from a car's page stays assigned to that car. */
const GARAGE_TARGET_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The car whose page started the running read, in memory only.
 * @type {{carId: string, at: number}|null}
 */
let garageTarget = null;

/**
 * Saves the next scan to this car.
 * @param {string} carId
 * @returns {void}
 */
function garageScanFor(carId) {
  garageTarget = carId ? { carId: String(carId), at: Date.now() } : null;
}

/**
 * Clears the pending target.
 * @returns {void}
 */
function garageScanTargetClear() {
  garageTarget = null;
}

/**
 * The car a finished read is saved to without asking, unless its VIN differs.
 * @param {string} [vin]
 * @returns {GarageCar|null}
 */
function garageScanTarget(vin) {
  if (!garageTarget) return null;
  if (Date.now() - garageTarget.at > GARAGE_TARGET_TTL_MS) {
    garageTarget = null;
    return null;
  }
  const car = garageCar(garageTarget.carId);
  if (!car) {
    garageTarget = null;
    return null;
  }
  if (vin && car.vin) {
    const a = String(vin).toUpperCase().slice(-GARAGE_VIN_TAIL);
    const b = String(car.vin).toUpperCase().slice(-GARAGE_VIN_TAIL);
    if (a !== b) return null;
  }
  return car;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GARAGE_CARS_KEY,
    GARAGE_SCANS_KEY,
    GARAGE_SCAN_CAP,
    garageCars,
    garageCar,
    garageAddCar,
    garageUpdateCar,
    garageRemoveCar,
    garageCarLabel,
    garageFindByVin,
    garageScans,
    garageScan,
    garageAddScan,
    garageRemoveScan,
    garageScanSummary,
    garageCompactReport,
    garageCarFromHit,
    garageNewId,
    garageScanFor,
    garageScanTargetClear,
    garageScanTarget,
    garagePrevSameKind,
    garageScanPair,
  };
}
