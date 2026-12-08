#!/usr/bin/env node
// ISTA's vehicle test paints its own screen, saves the scan, and runs one at a time.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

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

    // a read in progress reaches the slot loader
    assert.ok(
      /const now = istaTestLive\(\) \|\| istaTestDone;/.test(src),
      'the slots ignore a read in progress'
    );
    // a running test replaces the stored scan entirely
    assert.ok(
      /if \(istaTestLive\(\)\) \{[\s\S]{0,200}ident = istaTestLive\(\)\.ident \|\| null;/.test(
        src
      ),
      'a running test still falls back to the stored scan'
    );
    ok('a running test draws only what this test has heard');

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
      /catch \(e\) \{[\s\S]{0,400}istaTestError = String/.test(fn),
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

main();
console.log(`test_ista_vehicle_test: ${passed} checks passed`);
