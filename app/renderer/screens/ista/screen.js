/**
 * @file The ISTA shell: car state, the vehicle test, the tab openers and
 * readiness checks.
 *
 * Sub-tabs open the app's existing screens with the picked car filled in.
 */

/* exported ISTA_CAR_KEY, ISTA_CHASSIS_KEY, istaState, istaChassis, istaSetCar, istaRestoreCar, istaOpenFaultMemory, istaTestRun, istaTestDone, istaTestError, istaOpenVehicleTest, istaTestPhase, istaTestCancel, istaOpenIdentScan, istaOpenService, istaOpenServiceResets, istaOpenTree, istaOpenHistory, istaOpenLatestReport, istaOpenModules, istaOpenCoding, istaProbe, istaReadOnCable, istaSubReady */

/** Settings key for the last picked car. */
const ISTA_CAR_KEY = 'bmweb.ista.car';

/** Settings key for the chassis when there is no saved car. */
const ISTA_CHASSIS_KEY = 'bmweb.ista.chassis';

/**
 * What the shell is pointed at now.
 * @type {{car: object|null, chassis: string, tab: string, sub: string|null,
 *   sub3: string|null, etk: object|null, tested: boolean}}
 */
const istaState = {
  car: null,
  chassis: '',
  tab: ISTA_HOME_TAB,
  sub: null,
  sub3: null,
  etk: null,
  tested: false,
};

/**
 * The chassis the shell works on: the picked car's, else the remembered one.
 * @returns {string} upper-case chassis id, or ''
 */
function istaChassis() {
  if (istaState.car && istaState.car.chassis)
    return String(istaState.car.chassis).toUpperCase();
  return String(istaState.chassis || '').toUpperCase();
}

/**
 * What tells one vehicle from another: the Garage car, else the chassis.
 * @param {object|null} car - a GarageCar
 * @param {string} [chassis]
 * @returns {string}
 */
function istaVehicleKey(car, chassis) {
  return car && car.id ? `car:${car.id}` : String(chassis || '').toUpperCase();
}

/**
 * Point the shell at a car, or a bare chassis, and remember it.
 * @param {object|null} car - a GarageCar
 * @param {string} [chassis] - when there is no car
 * @returns {void}
 */
function istaSetCar(car, chassis) {
  const before = istaVehicleKey(istaState.car, istaState.chassis);
  istaState.car = car || null;
  istaState.chassis = String(
    (car && car.chassis) || chassis || ''
  ).toUpperCase();
  // Another vehicle starts clean.
  if (istaVehicleKey(istaState.car, istaState.chassis) !== before) {
    istaState.tested = false;
    istaState.faultFilter = '';
    istaState.faultRange = null;
    istaState.browse = null;
    istaState.breakdown = null;
    istaTestError = '';
  }
  // VIN decode from the catalogue, not the car.
  istaState.etk = null;
  if (car && car.vin && typeof viEtkDecode === 'function')
    viEtkDecode(car.vin, car.chassis)
      .then((e) => {
        if (istaState.car && istaState.car.id === car.id) {
          istaState.etk = e;
          if (istaChromeActive()) istaPaintChrome();
        }
      })
      .catch(() => {
        /* the parts index is optional */
      });
  if (typeof Settings === 'object' && Settings && Settings.set) {
    Settings.set(ISTA_CAR_KEY, car ? car.id : '');
    Settings.set(ISTA_CHASSIS_KEY, istaState.chassis);
  }
}

/**
 * Restore the remembered car, else the newest saved one.
 * @param {string|null} [carId] - from the route; wins
 * @returns {void}
 */
function istaRestoreCar(carId) {
  const cars = typeof garageCars === 'function' ? garageCars() : [];
  const want =
    carId ||
    (typeof Settings === 'object' && Settings && Settings.get
      ? Settings.get(ISTA_CAR_KEY, '')
      : '');
  const found = want ? cars.find((c) => c.id === want) : null;
  if (found) return istaSetCar(found);
  const chassis =
    typeof Settings === 'object' && Settings && Settings.get
      ? Settings.get(ISTA_CHASSIS_KEY, '')
      : '';
  if (cars.length) return istaSetCar(cars[0]);
  istaSetCar(null, chassis);
}

// ---- Openers ----

/**
 * The whole-car fault menu for the picked car; nothing runs on arrival.
 * @returns {void}
 */
function istaOpenFaultMemory() {
  const car = istaState.car;
  if (car && typeof garageRunScan === 'function')
    return garageRunScan(car, IPO_VEHICLE_FAULT_MENU, null);
  showVehicleScript(istaChassis(), IPO_VEHICLE_FAULT_MENU, null, null);
}

/** The running vehicle test; only one at a time. */
let istaTestRun = null;

/**
 * What the last finished test found.
 * @type {{ident: object|null, faults: object|null}|null}
 */
let istaTestDone = null;

/** @type {object|null} the pass on the bus, for Cancel */
let istaTestHandle = null;

/** @type {string} why the last test failed, or '' */
let istaTestError = '';

/**
 * Run the vehicle test: identification, feature detection and fault read,
 * headless and read-only, saved to the Garage car.
 * @returns {Promise<void>}
 */
async function istaOpenVehicleTest() {
  if (istaTestRun) return;
  if (typeof ecuTreeScanStart !== 'function') return;
  const chassis = istaChassis();
  const car = istaState.car || null;
  const vehicle = istaVehicleKey(car, chassis);

  /**
   * Repaint the current page with what has answered; never navigates.
   * @param {boolean} [full] - rebuild the page (start and finish only)
   * @returns {Promise<void>|null}
   */
  const redraw = async (full) => {
    // Any vehicle's page holds the Start and Cancel buttons.
    if (full) return istaTestShown(null) ? istaRedraw() : null;
    if (!istaTestShown(vehicle)) return null;
    const slots = await istaLoadSlots(chassis, car);
    if (!istaTestShown(vehicle)) return null;
    istaPaintStates(slots);
    istaTestStatus(slots);
    return null;
  };

  const token = { cancelled: false };
  /** @returns {boolean} the shell still works on the vehicle under test */
  const current = () =>
    istaVehicleKey(istaState.car, istaState.chassis) === vehicle;
  const fail = (what, e) => {
    const why = String((e && e.message) || e);
    if (current()) istaTestError = why;
    console.warn(`[ista] ${what}:`, why);
  };
  /** true while a repaint is in flight */
  let painting = false;
  istaTestRun = token;
  istaTestError = '';
  istaTestDone = null;
  istaTestLiveState = { vehicle, ident: null, faults: null, phase: 'ident' };

  /**
   * Run one pass of the whole-car script, painting as it answers.
   * @param {object|null} menu - null for the main menu
   * @param {RegExp} key - key caption to press
   * @param {'ident'|'faults'} slot
   * @returns {Promise<object>} {report, lines, cancelled}
   */
  const pass = (menu, key, slot) => {
    if (istaTestLiveState) istaTestLiveState.phase = slot;
    const handle = ecuTreeScanStart(
      chassis,
      {
        onProgress: (report) => {
          if (istaTestRun !== token || !report) return;
          istaTestLiveState[slot] = report;
          // Skip ticks while a repaint is running.
          if (!painting) {
            painting = true;
            Promise.resolve(redraw())
              .catch(() => {})
              .then(() => {
                painting = false;
              });
          }
        },
      },
      { faultMenu: menu, faultKey: key }
    );
    istaTestRun = token;
    istaTestHandle = handle;
    return handle.done;
  };

  const identKey =
    typeof GARAGE_IDENT_KEY !== 'undefined'
      ? GARAGE_IDENT_KEY
      : /^(Ident|Identifikation|Identification)$/i;
  const faultKey =
    typeof GARAGE_FAULT_KEY !== 'undefined'
      ? GARAGE_FAULT_KEY
      : /^(FS lesen|Fehlerspeicher lesen|Read fault memory)$/i;
  const faultMenu =
    typeof IPO_VEHICLE_FAULT_MENU !== 'undefined'
      ? IPO_VEHICLE_FAULT_MENU
      : 'm_fs';

  const keep = (report, lines) => {
    if (!car || typeof garageAddScan !== 'function') return;
    if (!report || !(report.modules || []).length) return;
    garageAddScan(car.id, { report, lines }, { chassis });
  };
  /** vehicle state names, for feature detection modules */
  const vehicleText = await istaProbe(() =>
    typeof istaAblFetch === 'function'
      ? istaAblFetch('vehicle-states.json')
      : null
  );

  redraw(true);
  try {
    if (token.cancelled) return;
    try {
      const r = await pass(null, identKey, 'ident');
      if (istaTestRun !== token) return;
      istaTestLiveState.ident = r.report;
      if (token.cancelled) return;
      // Keep feature verdicts on the scan so later checks need no cable.
      if (r.report && (r.report.modules || []).length) {
        istaTestLiveState.phase = 'features';
        istaTestLiveState.features = { done: 0, total: 0 };
        r.report.ffm = await istaFfmResolve(
          car,
          chassis,
          istaAblRunner(car, chassis, vehicleText),
          (done, total) => {
            if (istaTestRun !== token) return;
            istaTestLiveState.features = { done, total };
            if (!painting) {
              painting = true;
              Promise.resolve(redraw())
                .catch(() => {})
                .then(() => {
                  painting = false;
                });
            }
          },
          () => istaTestRun !== token || token.cancelled
        );
        if (istaTestRun !== token || token.cancelled) return;
      }
      keep(r.report, r.lines);
    } catch (e) {
      if (token.cancelled) return;
      // Go on to the fault read, but keep the reason.
      fail('identification pass', e);
    }
    if (istaTestRun !== token || token.cancelled) return;
    const r2 = await pass(faultMenu, faultKey, 'faults');
    if (istaTestRun !== token) return;
    istaTestLiveState.faults = r2.report;
    // A cancelled read missed units, so it is shown but not saved.
    if (token.cancelled) return;
    keep(r2.report, r2.lines);
    if (current()) istaState.tested = true;
  } catch (e) {
    if (token.cancelled) return;
    fail('vehicle test', e);
  } finally {
    if (istaTestRun === token) {
      istaTestRun = null;
      istaTestHandle = null;
      istaTestDone = istaTestLiveState;
      istaTestLiveState = null;
      // Rebuild, then paint this run's states back on.
      Promise.resolve(redraw(true))
        .then(() => redraw())
        .catch(() => {});
    }
  }
}

/** Pages that show the vehicle test. */
const ISTA_TEST_PAGES = [
  'tree',
  'unit-list',
  'fault-memory',
  'details',
  'readout',
  'active',
];

/**
 * Whether the page on screen shows the vehicle test.
 * @param {string|null} vehicle - istaVehicleKey output, or null for any
 * @returns {boolean}
 */
function istaTestShown(vehicle) {
  if (!istaChromeActive()) return false;
  if (
    vehicle != null &&
    istaVehicleKey(istaState.car, istaState.chassis) !== vehicle
  )
    return false;
  const s = istaLeaf(istaState.tab, istaState.sub, istaState.sub3);
  return !!s && ISTA_TEST_PAGES.includes(s.page);
}

/**
 * Run each applicable feature's detection module on the car.
 * @param {object|null} car - the picked GarageCar
 * @param {string} chassis - development code
 * @param {object} runner - istaAblRunner output
 * @param {(done: number, total: number) => void} [onProgress]
 * @param {() => boolean} [cancelled]
 * @returns {Promise<Object<string, boolean|null>>} feature name -> fitted,
 *   null when unresolved
 */
async function istaFfmResolve(car, chassis, runner, onProgress, cancelled) {
  /** @type {Object<string, boolean|null>} */
  const out = {};
  if (
    typeof techDataVehicleFacts !== 'function' ||
    typeof techDataCarKeys !== 'function' ||
    typeof techDataRuleApplies !== 'function' ||
    typeof AblEngine === 'undefined'
  )
    return out;
  const facts = await techDataVehicleFacts(car, chassis);
  const keys = await techDataCarKeys(car, chassis);
  const ids = (keys && keys.ids) || new Set();
  const table = (facts.aux && facts.aux.equipment) || {};
  const wanted = Object.values(table).filter(
    (e) => e && e.n && e.m && techDataRuleApplies(e.r, ids, facts)
  );
  let done = 0;
  if (typeof onProgress === 'function') onProgress(0, wanted.length);
  for (const e of wanted) {
    if (typeof cancelled === 'function' && cancelled()) break;
    out[e.n] = await istaFfmRun(e.m, chassis, runner);
    done += 1;
    if (typeof onProgress === 'function') onProgress(done, wanted.length);
  }
  return out;
}

/**
 * Run one feature-detection module headlessly and map its verdict.
 * @param {string} module - identifier, DLL spelling
 * @param {string} chassis - development code
 * @param {object} runner - istaAblRunner output
 * @returns {Promise<boolean|null>} fitted, not fitted, or null
 */
async function istaFfmRun(module, chassis, runner) {
  const graph = await istaProbe(() =>
    typeof istaAblLoad === 'function' ? istaAblLoad(module, chassis) : null
  );
  if (!graph) return null;
  const refuse = async () => {
    throw new Error('feature detection cannot answer a prompt');
  };
  let verdict;
  try {
    const engine = new AblEngine(graph, {
      job: runner.job,
      module: runner.module,
      native: runner.native || {},
      vehicleText: runner.vehicleText || null,
      ui: {
        // Anything needing an answer ends the run unresolved.
        message: async (m) => ({ quit: !(m && m.live) }),
        input: refuse,
        selection: refuse,
        question: refuse,
        value: refuse,
        hide: async () => {},
      },
    });
    verdict = await engine.run();
  } catch (e) {
    return null;
  }
  if (verdict === 'Ok' || verdict === 'Verified') return true;
  if (verdict === 'NotOk') return false;
  return null;
}

/**
 * The status line while the test runs.
 * @param {object[]} slots
 * @returns {void}
 */
function istaTestStatus(slots) {
  if (typeof istaRealStatus !== 'function') return;
  const faults = (slots || []).reduce((a, x) => a + x.faults, 0);
  const read = (slots || []).some((x) => x.state !== 'unread');
  istaRealStatus({
    items: [
      { k: 'Fault memory', v: read ? String(faults) : 'Unknown' },
      { k: 'Vehicle test', v: istaTestPhase() },
    ],
    legend: [
      { cls: 'ok', label: 'ECU without fault memory' },
      { cls: 'warn', label: 'ECU with fault memory' },
      { cls: 'bad', label: 'ECU not responding' },
      { cls: 'blue', label: 'ECU with programming abort' },
    ],
  });
}

/**
 * What the running test is doing, for the status line.
 * @returns {string}
 */
function istaTestPhase() {
  const live = istaTestLiveState;
  if (!live) return 'starting...';
  // Use `phase`: `live.ident` fills in during identification.
  if (live.phase === 'features') {
    const f = live.features || { done: 0, total: 0 };
    return `detecting features (${f.done} of ${f.total} modules)`;
  }
  const r = live.phase === 'faults' ? live.faults : live.ident;
  const n = ((r && r.modules) || []).length + ((r && r.silent) || []).length;
  return live.phase === 'faults'
    ? `reading fault memories (${n} answered)`
    : `identifying control units (${n} answered)`;
}

/**
 * End the vehicle test after the current job.
 * @returns {void}
 */
function istaTestCancel() {
  if (istaTestRun) istaTestRun.cancelled = true;
  if (istaTestHandle && typeof istaTestHandle.cancel === 'function')
    istaTestHandle.cancel();
}

/**
 * The whole-car script's main menu; nothing runs on arrival.
 * @returns {void}
 */
function istaOpenIdentScan() {
  const car = istaState.car;
  if (car && typeof garageRunScan === 'function')
    return garageRunScan(car, null, null);
  showVehicleScript(istaChassis(), null, null, null);
}

/**
 * The service functions for this car.
 * @returns {Promise<void>}
 */
function istaOpenService() {
  return showService(istaChassis(), null, '');
}

/**
 * The service-reset routines.
 * @returns {Promise<void>}
 */
function istaOpenServiceResets() {
  return showService(istaChassis(), null, 'Service reset');
}

/**
 * The bus map.
 * @returns {Promise<void>}
 */
function istaOpenTree() {
  return showEcuTreeChassis(
    istaChassis(),
    istaState.car ? istaState.car.id : null
  );
}

/**
 * Every scan kept against this car.
 * @returns {Promise<void>}
 */
function istaOpenHistory() {
  return showGarageCar(istaState.car.id);
}

/**
 * The newest stored read's report.
 * Use showGarageScan: it disables Clear, so a stored report cannot erase faults
 * on the connected car.
 * @returns {Promise<void>}
 */
function istaOpenLatestReport() {
  const scans =
    typeof garageScans === 'function' ? garageScans(istaState.car.id) : [];
  return showGarageScan(istaState.car.id, scans[0].id);
}

/**
 * The chassis's module list. Not backToModules: it returns before painting.
 * @returns {Promise<void>}
 */
function istaOpenModules() {
  const id = istaChassis();
  if (typeof inpaMode === 'function' && inpaMode())
    // cancelling the picker returns to the shell
    return showScriptSelection(id, () => showIsta(istaState.tab, null));
  return showSections(id);
}

/**
 * The chassis's coding hub (dev hosts only).
 * @returns {Promise<void>}
 */
function istaOpenCoding() {
  return showCodingHub(istaChassis());
}

/**
 * Await a probe, giving null when it throws.
 * @param {() => Promise<*>} probe
 * @returns {Promise<*>}
 */
async function istaProbe(probe) {
  try {
    return await probe();
  } catch (e) {
    return null;
  }
}

/**
 * Run a read again once a cable connects, if its empty result is still shown.
 * @param {Element} shown - the element that shows the empty result
 * @param {() => void} reread - draws the page again
 * @returns {void}
 */
function istaReadOnCable(shown, reread) {
  if (typeof window === 'undefined' || !shown) return;
  const onCable = (ev) => {
    if (!shown.isConnected) {
      window.removeEventListener('bmweb-cable', onCable);
      return;
    }
    if (!ev.detail || !ev.detail.connected) return;
    window.removeEventListener('bmweb-cable', onCable);
    reread();
  };
  window.addEventListener('bmweb-cable', onCable);
}

/**
 * Whether a leaf can open for the current car, and why not.
 * @param {IstaSub|IstaSub3} sub - the leaf
 * @returns {Promise<{ok: boolean, why: string}>}
 */
async function istaSubReady(sub) {
  if (!sub) return { ok: false, why: 'no such tab' };
  if (sub.why) return { ok: false, why: sub.why };
  if (sub.needsCar && !istaChassis())
    return { ok: false, why: 'no vehicle picked' };
  if (sub.page) {
    if (sub.page === 'techdata') {
      if (typeof showTechData !== 'function')
        return { ok: false, why: 'not in this build' };
      const has = await istaProbe(() =>
        typeof techDataIndexPresent === 'function'
          ? techDataIndexPresent()
          : false
      );
      if (!has)
        return { ok: false, why: 'no workshop reference data in this build' };
    }
    if (sub.page === 'vehicle-test' && typeof ecuTreeScanStart !== 'function')
      return { ok: false, why: 'not in this build' };
    // The repair manual ships per chassis.
    if (sub.page === 'repair') {
      if (typeof showRepair !== 'function')
        return { ok: false, why: 'not in this build' };
      const chassis = istaChassis();
      const has = await istaProbe(() =>
        typeof repairIndexPresent === 'function'
          ? repairIndexPresent(chassis)
          : false
      );
      if (!has)
        return {
          ok: false,
          why: `no repair data in this build for ${chassis}`,
        };
    }
    return { ok: true, why: '' };
  }
  const fn = sub.open ? window[sub.open] : null;
  if (typeof fn !== 'function') return { ok: false, why: 'not in this build' };

  const chassis = istaChassis();
  if (sub.id === 'conversion-coding' || sub.id === 'remove-coding') {
    const has =
      typeof chassisHasCoding === 'function' &&
      (await istaProbe(() => chassisHasCoding(chassis)));
    if (!has) return { ok: false, why: 'no codeable modules for this chassis' };
  }
  if (sub.id === 'fault-memory' || sub.id === 'unit-list') {
    if (typeof vehicleScriptShipped === 'function') {
      const has = await vehicleScriptShipped(chassis);
      if (!has)
        return {
          ok: false,
          why: `no whole-car script ships for ${chassis}`,
        };
    }
  }
  if (sub.id === 'tree') {
    if (typeof ecuTreeNameFor === 'function') {
      const name = await istaProbe(() => ecuTreeNameFor(chassis));
      if (!name) return { ok: false, why: `no bus map ships for ${chassis}` };
    }
  }
  if (sub.id === 'report') {
    if (!istaState.car)
      return { ok: false, why: 'no saved car: add one in the Garage first' };
    const scans =
      typeof garageScans === 'function' ? garageScans(istaState.car.id) : [];
    if (!scans.length) return { ok: false, why: 'no scan stored yet' };
  }
  if (
    sub.id === 'service-functions' &&
    typeof serviceIndexPresent === 'function'
  ) {
    const has = await istaProbe(() => serviceIndexPresent());
    if (!has) return { ok: false, why: 'no service mapping in this build' };
  }
  if (sub.id === 'text-search' && typeof searchIndexPresent === 'function') {
    const has = await istaProbe(() => searchIndexPresent());
    if (!has) return { ok: false, why: 'no job index in this build' };
  }
  return { ok: true, why: '' };
}
