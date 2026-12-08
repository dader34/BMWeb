#!/usr/bin/env node
// Checks vmObserve rebuilds wire frames from published results and agrees with the captured runs.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const TT = require('./ecu_tree.js');

const ROOT = path.join(__dirname, '..', '..');

// browser-like sandbox; fetch reads data/
const ctx = {
  console,
  window: {},
  Settings: { get: (k, d) => (k === 'vm' ? 'shadow' : d) },
  // map job-code and sgbd-tables requests onto the per-car tree
  fetch: async (p) => {
    let m = /^data\/job-code\/(.+)\.json$/.exec(p);
    if (m && m[1] !== 'index') {
      const j = TT.readEcuJson(m[1], 'job-code.json');
      return j ? { ok: true, json: async () => j } : { ok: false };
    }
    m = /^data\/sgbd-tables\/(.+)\.json$/.exec(p);
    if (m) {
      const j = TT.readEcuJson(m[1], 'tables.json');
      return j ? { ok: true, json: async () => j } : { ok: false };
    }
    const f = path.join(ROOT, p);
    return fs.existsSync(f)
      ? { ok: true, json: async () => JSON.parse(fs.readFileSync(f, 'utf8')) }
      : { ok: false };
  },
};
ctx.globalThis = ctx;
vm.createContext(ctx);
require('./load_bestvm.js').loadBestvm(ctx);
vm.runInContext(
  fs.readFileSync(path.join(__dirname, 'lib', 'vmbridge.js'), 'utf8'),
  ctx
);

const fixP = path.join(ROOT, 'data/sim-captures/vmfix.json');
if (!fs.existsSync(fixP)) {
  console.error(
    'FAIL: missing data/sim-captures/vmfix.json;' +
      ' fetch it with python3 scripts/setup/fetch_repo_data.py' +
      ' (nothing was verified)'
  );
  process.exit(1);
}
const fix = JSON.parse(fs.readFileSync(fixP, 'utf8'));

// only cases that published telegrams can be replayed
const usable = fix.cases.filter((c) =>
  (c.sets || []).some((s) => s._TEL_ANTWORT)
);

(async () => {
  let jobs = 0,
    checked = 0,
    disagreed = 0,
    skipped = 0;
  const bySkip = {};
  const worst = [];
  for (const c of usable) {
    const before = ctx.vmStats().checked;
    const st0 = { ...ctx.vmStats() };
    await ctx.vmObserve(c.sgbd, c.job, c.sets, c.args || null);
    const st = ctx.vmStats();
    if (st.skipped > st0.skipped) {
      skipped++;
      const why = Object.keys(st.bySkip).find(
        (k) => st.bySkip[k] !== st0.bySkip[k]
      );
      bySkip[why] = (bySkip[why] || 0) + 1;
      continue;
    }
    jobs++;
    checked += st.checked - before;
    const d = st.disagreed - st0.disagreed;
    disagreed += d;
    if (d) worst.push(`${c.sgbd}:${c.job} (${d})`);
  }
  console.log(`bridge replayed : ${jobs} jobs (${skipped} skipped)`);
  console.log(`results checked : ${checked}`);
  console.log(
    `  AGREE         : ${checked - disagreed}` +
      ` (${((100 * (checked - disagreed)) / Math.max(checked, 1)).toFixed(1)}%)`
  );
  console.log(`  DISAGREE      : ${disagreed}`);
  if (Object.keys(bySkip).length) {
    console.log('skip reasons:');
    for (const [k, v] of Object.entries(bySkip)) console.log(`  ${v} ${k}`);
  }
  if (worst.length) {
    console.log('jobs with differences:');
    for (const w of worst.slice(0, 12)) console.log(`  ${w}`);
  }
  // some jobs cannot be rebuilt, so the floor is below 100%
  const rate = (checked - disagreed) / Math.max(checked, 1);
  if (rate < 0.95) {
    console.log(`\nFAIL: bridge agreement ${(100 * rate).toFixed(1)}% < 95%`);
    process.exit(1);
  }
  console.log('\nbridge holds');
})();
