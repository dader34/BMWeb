#!/usr/bin/env node
// Checks a flash session's recorded outcome comes from the flow, never from status wording.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const R = path.join(ROOT, 'app', 'renderer');
let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

// History's store replaced by a list
const ctx = { console, Settings: { get: (k, d) => d } };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(
  fs.readFileSync(path.join(R, 'core/flash/flash-history.js'), 'utf8'),
  ctx
);
const { flashLog, flashHistory } = ctx;
const kept = [];
flashHistory._append = async (entry) => void kept.push(entry);

/** Run one session from a list of flashLog calls. */
const session = async (steps) => {
  await flashLog.start('flash-tune', { vin: 'X', module: 'MS45' });
  for (const [what, arg] of steps) flashLog[what](arg);
  return flashLog.stop();
};

(async () => {
  // a successful write, then a failed fault clear
  let e = await session([
    ['outcome', 'ok'],
    ['status', 'Flash Tune successful in 52s'],
    ['status', 'Clear failed: IFH-0009: no answer from ECU (timeout)'],
  ]);
  assert.strictEqual(e.result, 'ok', 'a later status line unmade a flash');
  assert.strictEqual(
    e.status,
    'Clear failed: IFH-0009: no answer from ECU (timeout)',
    'the closing words are still the last status'
  );
  ok('what the status lines say after it does not change the outcome');

  e = await session([
    ['status', 'Both signatures verified, DME reset'],
    ['outcome', 'ok'],
  ]);
  assert.strictEqual(e.result, 'ok');
  e = await session([
    ['status', 'The DME did not take the last block'],
    ['outcome', 'failed'],
  ]);
  assert.strictEqual(e.result, 'failed');
  for (const line of [
    'Calibration written. Cycle the ignition before driving.',
    'Saved the tune (118784 bytes)',
    'Read failed: no data at 0x090000',
    '0 line errors',
    'Cancelled: nothing was written',
  ]) {
    e = await session([['status', line]]);
    assert.strictEqual(
      e.result,
      'ended',
      `"${line}" decided the outcome of a session nobody spoke for`
    );
  }
  ok('the wording of a status line decides nothing');

  e = await session([
    ['status', 'Cancelled: nothing was written'],
    ['outcome', 'cancelled'],
  ]);
  assert.strictEqual(e.result, 'cancelled');
  // no session: calls are no-ops
  flashLog.outcome('ok');
  flashLog.status('x');
  assert.strictEqual(await flashLog.stop(), null);
  ok('a declined write is cancelled; no session, nothing recorded');

  // ---- every flow that opens a session reports its outcome ----
  const dir = path.join(R, 'screens', 'flashing');
  const screen = fs.readFileSync(path.join(dir, 'screen.js'), 'utf8');
  const run = screen.slice(
    screen.indexOf('async function fbFlashRun('),
    screen.indexOf('async function fbFlashRunOp(')
  );
  assert.ok(
    /flashLog\.outcome\(\s*r && r\.ok \? 'ok'/.test(run) &&
      /catch \(e\) \{\s*flashLog\.outcome\('failed'\)/.test(run),
    "fbFlashRun no longer reports its operation's result"
  );
  let opened = 0;
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/await fbSessionStart\(/g)) {
      opened++;
      // the enclosing top-level function
      const from = src.lastIndexOf('\nasync function ', m.index);
      const next = src.indexOf('\nasync function ', m.index);
      const body = src.slice(from, next < 0 ? src.length : next);
      assert.ok(
        /fbFlashRun\(|flashLog\.outcome\(/.test(body),
        `${f}: a session is opened by ${/async function (\w+)/.exec(body)[1]}, which never says how it went`
      );
    }
  }
  assert.ok(opened >= 10, `only ${opened} sessions found in screens/flashing`);
  ok(`all ${opened} flows that open a session report its outcome`);

  console.log(`test_flash_history: ${passed} checks passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
