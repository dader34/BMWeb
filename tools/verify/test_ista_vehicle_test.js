#!/usr/bin/env node
// ISTA's vehicle test paints its own screen, saves the scan, and runs one at a time.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { loadClassic } = require('./lib/load_classic.js');

const ROOT = path.join(__dirname, '..', '..');

// screens/ista/screen.js parts, in load order
const ISTA_SCREEN_PARTS = [
  'screens/ista/screen.js',
  'screens/ista/shell-chrome.js',
  'screens/ista/ecu-windows.js',
  'screens/ista/test-plans.js',
  'screens/ista/wiring-docs.js',
  'screens/ista/draw.js',
];
const istaScreenSource = () =>
  ISTA_SCREEN_PARTS.map((p) =>
    fs.readFileSync(path.join(ROOT, 'app', 'renderer', p), 'utf8')
  ).join('\n');
let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

function main() {
  // ---- the read paints the screen it was started from ----
  {
    const src = istaScreenSource();
    const fn = src.slice(
      src.indexOf('async function istaOpenVehicleTest'),
      src.indexOf('function istaTestPhase')
    );
    assert.ok(fn.length > 200, 'the vehicle test is missing');
    assert.ok(
      !/istaGo\(/.test(fn),
      'the vehicle test navigates instead of reading in place'
    );
    assert.ok(
      /istaRedraw\(\)/.test(fn),
      'the vehicle test never repaints the screen it runs on'
    );
    ok('the test runs on the screen it was started from');

    // and the result stays up when it ends
    assert.ok(
      /istaTestDone = istaTestLiveState;/.test(src),
      'the finished result is thrown away instead of kept on screen'
    );
    assert.ok(
      /istaTestDone = null;/.test(src),
      'a new test does not clear the previous result'
    );
    ok('what the test found stays on screen after it ends');

    // both passes, identification first
    const identAt = fn.indexOf("pass(null, identKey, 'ident')");
    const faultAt = fn.indexOf("pass(faultMenu, faultKey, 'faults')");
    assert.ok(identAt > 0 && faultAt > 0, 'both passes must run');
    assert.ok(identAt < faultAt, 'identification must run before the faults');
    ok('the test identifies the control units, then reads their faults');

    // a script with no Ident key still reads fault memories, and says why
    assert.ok(
      /catch \(e\) \{[\s\S]{0,400}fail\('identification pass', e\)/.test(fn),
      'a failed identification pass is swallowed silently'
    );
    ok('a pass that cannot run says why instead of vanishing');

    // each pass is saved to the Garage
    assert.ok(
      /garageAddScan\(car\.id, \{ report, lines \}, \{ chassis \}\)/.test(src),
      'a finished pass is not saved against the car'
    );
    ok('each pass is kept against the car');

    // one read on the bus at a time, and Cancel ends it between two jobs
    assert.ok(/if \(istaTestRun\) return;/.test(fn), 'a second test can start');
    assert.ok(
      /istaTestHandle\.cancel\(\)/.test(src),
      'a running test cannot be cancelled'
    );
    ok('a second test cannot start, and a running one can be cancelled');

    // the control unit column must not repeat the variant
    assert.ok(
      /m\.label && m\.label !== m\.sgbd/.test(src) ||
        !/faults: asked/.test(src),
      'the control unit column can repeat the variant'
    );
    ok('the control unit column is the module, not the variant again');
  }

  // ---- the strip ----
  {
    const src = fs.readFileSync(
      path.join(ROOT, 'app', 'renderer', 'screens', 'ista', 'model.js'),
      'utf8'
    );
    const ctx = { console };
    vm.createContext(ctx);
    const a = src.indexOf('function istaSubShown');
    const b = src.indexOf('\n}', src.indexOf('function istaSubInStrip')) + 2;
    vm.runInContext(
      'function istaDevHost(){return true}\n' + src.slice(a, b),
      ctx
    );
    // a hidden page still resolves
    assert.strictEqual(
      ctx.istaSubShown({ id: 'vehicle-test', hidden: true }),
      true
    );
    assert.strictEqual(
      ctx.istaSubInStrip({ id: 'vehicle-test', hidden: true }),
      false
    );
    assert.strictEqual(ctx.istaSubInStrip({ id: 'unit-list' }), true);
    ok('the test page routes but never joins the tab strip');
  }

  // ---- the buttons ----
  {
    const src = istaScreenSource();
    // every vehicle-test button runs the test
    const buttons = src.match(/'vehicle-test':[^,\n]*/g) || [];
    assert.ok(buttons.length >= 3, `only ${buttons.length} buttons found`);
    for (const b of buttons)
      assert.ok(
        /istaOpenVehicleTest\(\)/.test(b),
        `a vehicle-test button does not run the test: ${b}`
      );
    ok('every Start vehicle test button runs the test');

    // Complete identification reads the car too
    const ident = src.match(/'ident-full':[^\n]*\n?[^\n]*/);
    assert.ok(
      ident && /istaOpenVehicleTest/.test(ident[0]),
      'Complete identification does not read the car'
    );
    ok('Complete identification runs the same read');

    // while it runs, the list offers Cancel rather than a second Start
    assert.ok(
      /istaBottomBar\('unit-list-busy'/.test(src),
      'the list still offers Start while a test is running'
    );
    ok('a running test turns Start into Cancel');
  }
}

/** Run the shell's own code against a pretend car, one state at a time. */
async function behaviour() {
  const store = {};
  global.window = global;
  global.esc = String;
  global.Settings = {
    get: (k, d) => (k in store ? store[k] : d),
    set: (k, v) => {
      store[k] = v;
    },
  };
  const cars = [
    { id: 'a', chassis: 'E46' },
    { id: 'b', chassis: 'E46' },
  ];
  /** @type {object[]} scans saved, newest first */
  let saved = [];
  global.garageCars = () => cars;
  global.garageCar = (id) => cars.find((c) => c.id === id) || null;
  global.garageScans = (id) => saved.filter((s) => s.carId === id);
  global.garageAddScan = (carId, v) =>
    saved.unshift({ carId, kind: v.report.kind, report: v.report });
  global.api = async () => ({
    sections: [
      {
        name: 'Body',
        ecus: [
          { code: 'A', sgbd: 'a_one', group: 'D_A' },
          { code: 'B', sgbd: 'b_one', group: 'D_B' },
        ],
      },
    ],
  });
  loadClassic('core/webshim/data-fetch.js');
  const I = loadClassic('screens/ista/');
  /** @param {string} code @returns {*} a value of the shell's own scope */
  const inside = (code) => vm.runInThisContext(code);
  global.istaAblFetch = async () => null;
  global.istaChromeActive = () => true;
  global.istaRealStatus = () => {};
  global.istaPaintStates = () => {};
  let redraws = 0;
  global.istaRedraw = async () => {
    redraws++;
  };
  const ident = { kind: 'ident', modules: [{ sgbd: 'a_one', ident: {} }] };
  const faults = {
    kind: 'faults',
    modules: [{ sgbd: 'a_one', codes: [{}] }],
    silent: [{ target: 'd_b' }],
  };
  /** @type {string[]} the passes started, in order */
  let passes = [];
  /** @type {?function(string): void} runs while a pass is on the bus */
  let during = null;
  global.ecuTreeScanStart = (chassis, hooks, deps) => {
    const slot = deps.faultMenu ? 'faults' : 'ident';
    passes.push(slot);
    let cancelled = false;
    return {
      cancel: () => {
        cancelled = true;
      },
      done: (async () => {
        if (during) during(slot);
        return {
          report: slot === 'faults' ? faults : ident,
          lines: [],
          cancelled,
        };
      })(),
    };
  };
  global.istaFfmResolve = async (car, chassis, runner, tick, stop) => {
    if (during) during('features');
    return { stopped: stop() };
  };
  const page = (tab, sub) => {
    I.istaState.tab = tab;
    I.istaState.sub = sub;
    I.istaState.sub3 = null;
  };
  page('information', 'tree');
  I.istaSetCar(cars[0]);

  // ---- Cancel ends the whole test ----
  for (const [at, want] of [
    ['ident', ['ident']],
    ['features', ['ident']],
    ['faults', ['ident', 'faults']],
  ]) {
    passes = [];
    saved = [];
    during = (slot) => {
      if (slot === at) inside('istaTestCancel()');
    };
    await inside('istaOpenVehicleTest()');
    assert.deepStrictEqual(passes, want, `cancelled during ${at}`);
    assert.ok(
      !saved.some((s) => s.kind === at),
      `the cut-off ${at} read was saved`
    );
    assert.strictEqual(I.istaState.tested, false, 'a cancelled test finished');
    assert.strictEqual(inside('istaTestError'), '');
  }
  ok('Cancel stops the test in any phase and saves no cut-off read');

  // ---- a finished test belongs to its own vehicle ----
  during = null;
  saved = [];
  await inside('istaOpenVehicleTest()');
  assert.strictEqual(I.istaState.tested, true);
  const state = async (car, chassis) =>
    (await inside('istaLoadSlots')(chassis || 'E46', car)).map((s) => s.state);
  assert.deepStrictEqual(await state(cars[0]), ['faults', 'silent']);
  assert.deepStrictEqual(await state(cars[1]), ['unread', 'unread']);
  assert.deepStrictEqual(await state(null), ['unread', 'unread']);
  I.istaState.faultFilter = 'a_one';
  I.istaState.browse = { x: { doc: {} } };
  I.istaSetCar(cars[0]);
  assert.strictEqual(I.istaState.faultFilter, 'a_one', 'same car, same page');
  I.istaSetCar(cars[1]);
  assert.strictEqual(I.istaState.tested, false);
  assert.strictEqual(I.istaState.faultFilter, '');
  assert.ok(!I.istaState.browse, 'the last car left its open document');
  ok('another vehicle starts without the last one its results');

  // ---- a running test stays off pages that do not show it ----
  I.istaSetCar(cars[0]);
  redraws = 0;
  during = (slot) => {
    if (slot === 'faults') page('service-plan', 'test-plan');
  };
  await inside('istaOpenVehicleTest()');
  assert.strictEqual(redraws, 1, 'the end of the test redrew another page');
  page('information', 'tree');
  redraws = 0;
  during = (slot) => {
    if (slot === 'faults') global.istaChromeActive = () => false;
  };
  await inside('istaOpenVehicleTest()');
  assert.strictEqual(redraws, 1, 'the end of the test reopened the shell');
  global.istaChromeActive = () => true;
  ok('a test that ends elsewhere leaves the screen alone');

  // ---- a silent unit is not identified ----
  const slots = await inside('istaLoadSlots')('E46', cars[0]);
  assert.strictEqual(slots[0].sgbd, 'a_one');
  assert.strictEqual(slots[1].state, 'silent');
  assert.strictEqual(slots[1].sgbd, '', 'a silent unit claims a variant');
  ok('a unit that never answered has no identified variant');

  // ---- boxes that share a name are told apart by address ----
  const boxes = [
    { id: 1, box: { name: 'EGS', addr: 24 } },
    { id: 2, box: { name: 'EGS', addr: 50 } },
  ];
  const at = inside('istaSlotAtBox');
  assert.strictEqual(at(boxes, 'EGS@50').id, 2);
  assert.strictEqual(at(boxes, 'EGS').id, 1);
  assert.strictEqual(at(boxes, 'EGS@108'), null);
  ok('a box takes the slot at its own address');

  // ---- the pages' view models ----
  /** @type {object} the last mounted page: {ctx, page} */
  let up = {};
  global.istaXamlMount = async (host, name, build) => {
    const page = { strings: {}, chrome() {}, draw: () => redraw() };
    const redraw = async () => {
      up = { ctx: await build(page), name };
    };
    await redraw();
    return page;
  };
  const host = { isConnected: true };

  // the tree counts the faults the test read, saved car or not
  const tree = {
    ecus: [
      { name: 'A', addr: 1, groups: ['d_a'], bus: 'KCAN', col: 0, row: 0 },
      { name: 'EGS', addr: 50, groups: ['d_e'], bus: 'KCAN', col: 1, row: 0 },
    ],
    series: 'E46',
    buses: [],
  };
  global.ecuTreeForChassis = async () => tree;
  global.hfFetchFirst = async () => null;
  let built = null;
  global.ecuTreeDraw = (el, b) => {
    built = b;
  };
  during = null;
  I.istaSetCar(null, 'E46');
  await inside('istaOpenVehicleTest()');
  await I.istaXamlTree(host, { car: null, chassis: 'E46' });
  up.ctx.widgets.ecuTree({});
  assert.strictEqual(built.units.find((u) => u.addr === 1).state, 'faults');
  assert.strictEqual(up.ctx.data.Logic.VecInfo.FaultCodeSum, 1);
  ok('the tree shows the faults of a test with no saved car');

  I.istaState.etk = { gear: 'A', motor: 'M54' };
  await I.istaXamlTree(host, { car: null, chassis: 'E46' });
  up.ctx.widgets.ecuTree({});
  assert.ok(
    built.units.some((u) => u.addr === 50),
    'an automatic car has no gearbox unit'
  );
  ok('the VIN decode names an automatic gearbox');

  // the default operation filter moves with the day
  delete store[inside('ISTA_OP_FILTER_KEY')];
  await I.istaXamlFinished(host, {});
  store[inside('ISTA_OP_FILTER_KEY')] = {
    vin: 'X',
    start: '2020-01-01',
    end: '2020-01-02',
  };
  await I.istaXamlFinished(host, {});
  up.ctx.commands.CommandDefaultOperationFilterSettings();
  assert.ok(!store[inside('ISTA_OP_FILTER_KEY')], 'today was stored for good');
  ok('the default operation filter is not stored as fixed dates');

  // an empty fault list says why
  global.istaFaultCodes = async () => null;
  global.istaTestPlanData = async () => null;
  I.istaSetCar(cars[0]);
  const empty = async (report) => {
    saved = report ? [{ carId: 'a', kind: 'faults', report }] : [];
    await I.istaXamlFaultMemory(host, { car: cars[0], chassis: 'E46' });
    return up.ctx.empty.lvFaultList;
  };
  assert.match(await empty(null), /No fault memory has been read/);
  assert.match(
    await empty({ kind: 'faults', modules: [{ sgbd: 'a_one', codes: [] }] }),
    /found no stored faults/
  );
  ok('a clean car is not called unread');

  // a search waits for the body index it was asked to use
  let hits = null;
  let give = null;
  let set = null;
  global.istaXamlMount = async (h, name, build) => {
    const page = { chrome() {}, draw() {} };
    const ctx = build(page);
    set = ctx.set;
    up = { build: () => build(page) };
    return page;
  };
  global.istaXamlHitView = async (h, o) => {
    hits = o.load();
    return true;
  };
  await I.istaXamlDiagSearch(host, {
    data: { x: [{ label: 'n', docs: [{ id: 7, title: 't' }] }] },
    loadBodies: () => new Promise((r) => (give = r)),
  });
  set('SearchString', 'pump');
  set('SelectContent', true);
  const search = up.build().commands.CommandFullTextSearch();
  setTimeout(() => give(new Map([['7', 'the pump runs']])), 20);
  await search;
  assert.strictEqual(hits.length, 1, 'the body hit was dropped');
  ok('a body search waits for its index');

  // ---- a car changed on another screen ----
  I.istaSetCar(cars[0]);
  cars[0] = { ...cars[0], sa: ['534'] };
  global.showChassis = () => {};
  global.setCrumbs = () => {
    throw new Error('far enough');
  };
  await assert.rejects(I.showIsta('information', 'tree'), /far enough/);
  assert.deepStrictEqual(I.istaState.car.sa, ['534']);
  ok('options saved on the car reach the next page');

  // ---- service routines ----
  {
    loadClassic('screens/repair/');
    const ran = [];
    global.serviceRunHit = (hit) => ran.push(hit);
    const kid = () => ({ querySelectorAll: () => [], style: {} });
    const box = {
      isConnected: true,
      classList: { add() {} },
      querySelector: kid,
      querySelectorAll: () => [],
    };
    const src = {
      ...I.istaServiceSource(null, null, 'E46', (hit) =>
        inside('istaRunService')(hit, 'E46')
      ),
      tree: [],
    };
    const show = () => inside('istaBrowse')(box, src, 'service', {});
    I.istaState.browse = {
      service: { path: null, open: new Set(), hits: [], doc: { hit: 1 } },
    };
    show();
    show();
    await new Promise((r) => setTimeout(r, 5));
    assert.deepStrictEqual(ran, [1], 'coming back ran the routine again');
    ok('a routine runs once, not again on return');
  }

  // ---- stored mileage ----
  const km = (label, value) => I.istaFaultKm({}, [[label, value]]);
  assert.strictEqual(km('Mileage', '123456.50 km'), '123456');
  assert.strictEqual(km('Mileage', '123456.0'), '123456');
  assert.strictEqual(km('Mileage', '183 432 km'), '183432');
  assert.strictEqual(km('v in km/h', '88'), '');
  ok('a mileage keeps its size, and a speed is not one');

  // ---- spare rows ----
  const parked = I.ecuTreeBuild(
    { buses: [] },
    Array.from({ length: 13 }, (_, i) => ({ addr: i, bus: 'K', col: -1 }))
  ).units.map((u) => `${u.col}:${u.row}`);
  assert.strictEqual(new Set(parked).size, 13, 'two parked units share a cell');
  ok('every parked unit gets its own cell');

  // ---- the terminal values reach both layouts ----
  const els = { 'ista-kl15-v': {}, 'ista-kl30-v': {} };
  global.document = { getElementById: (id) => els[id] || null };
  global.api = async () => ({ connected: true, battery: 12.4, ignition: true });
  await I.istaBannerSync();
  assert.strictEqual(els['ista-kl30-v'].textContent, '12.4 V');
  assert.strictEqual(els['ista-kl15-v'].textContent, 'on');
  ok('KL15 and KL30 fill in without the lamps');
}

main();
behaviour().then(
  () => console.log(`test_ista_vehicle_test: ${passed} checks passed`),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
