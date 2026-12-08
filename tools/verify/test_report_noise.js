#!/usr/bin/env node
// Checks a whole-car scan's routine silences are not reported or logged as failures.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

// ---- the auto-reporter ------------------------------------------------------
// the classifier is read out of journal.js's source
function expectedWireRe() {
  const src = fs.readFileSync(
    path.join(ROOT, 'app/renderer/core/journal.js'),
    'utf8'
  );
  const m = /const BETA_EXPECTED_WIRE = (\/.*?\/);/.exec(src);
  assert.ok(m, 'BETA_EXPECTED_WIRE is defined in journal.js');

  return { re: eval(m[1]), src };
}

(async () => {
  {
    const { re, src } = expectedWireRe();

    // routine silences
    assert.ok(re.test('IFH-0009'), 'an unanswered address is expected');
    assert.ok(re.test('IFH-0018'), 'an unreachable bus concept is expected');
    ok('an absent module and an unreachable bus concept are not reported');

    // real failures
    for (const code of ['IFH-0019', 'IFH-0006', 'IFH-0003', 'IFH-1000']) {
      assert.ok(!re.test(code), `${code} must still be reported`);
    }
    ok('a genuine wire error still files a report');

    // the guard must run before the dedupe
    const guard = src.indexOf('BETA_EXPECTED_WIRE.test');
    const dedupe = src.indexOf('this._auto.seen.has');
    assert.ok(
      guard > 0 && dedupe > guard,
      'the expected-silence guard runs before the per-session cap'
    );
    ok('expected silence never consumes a report slot');
  }

  // the whole-car Ident sweep's jobs stay in the journal

  console.log(`report noise: ${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
