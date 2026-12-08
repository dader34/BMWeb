#!/usr/bin/env node
// The JS BEST2 VM must match EDIABAS on every captured job in vmfix.json
// (a frozen fixture that cannot be regenerated).
//
//   node tools/verify/test_bestvm.js [--verbose] [--sgbd <name>]
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const { loadBestvm } = require('./load_bestvm.js');
const vmCtx = { module: { exports: {} }, console };
vm.createContext(vmCtx);
const { Best2Vm, VmError } = loadBestvm(vmCtx);

const fixPath = path.join(ROOT, 'data/sim-captures/vmfix.json');
if (!fs.existsSync(fixPath)) {
  console.error('missing ' + path.relative(ROOT, fixPath));
  console.error(
    'fetch it: python3 scripts/setup/fetch_repo_data.py ' +
      '(the engine that produced it is gone, so it cannot be regenerated)'
  );
  process.exit(2);
}
const fix = JSON.parse(fs.readFileSync(fixPath, 'utf8'));
const verbose = process.argv.includes('--verbose');
const only = process.argv.includes('--sgbd')
  ? process.argv[process.argv.indexOf('--sgbd') + 1]
  : null;

// Results read from uninitialised SGBD memory; excluded.
const UNINITIALIZED_READS = new Set(['ID_SG_ADR']);

// Known differences, pinned exactly: sgbd:job:result -> [vm value, engine value].
const KNOWN_DISAGREEMENTS = new Map([
  [
    'ms450ds0:IDENT:JOB_STATUS',
    ['ERROR_ECU_INCORRECT_RESPONSE_ID', 'ERROR_ECU_INCORRECT_LEN'],
  ],
]);

// Injected by EdiabasNet around job execution, not by job bytecode.
const SYSTEM_RESULTS = new Set([
  'OBJECT',
  'JOBNAME',
  'VARIANTE',
  'GRUPPE',
  'FAMILIE',
  'SAETZE',
  'JOBSTATUS',
  'UBATTCURRENT',
  'UBATTHISTORY',
  'IGNITIONCURRENT',
  'IGNITIONHISTORY',
  'SPRACHE',
  'DONE',
  'QUALIFIER',
  'RESULTSOURCE',
]);

// both come from data/chassis/<CHASSIS>/<ECU>/
const T = require('./ecu_tree.js');
const codeCache = new Map();
function codeFor(sgbd) {
  if (!codeCache.has(sgbd)) {
    codeCache.set(sgbd, T.readEcuJson(sgbd, 'job-code.json'));
  }
  return codeCache.get(sgbd);
}
const tableCache = new Map();
function tablesFor(sgbd) {
  if (!tableCache.has(sgbd)) {
    tableCache.set(sgbd, T.readEcuJson(sgbd, 'tables.json') || {});
  }
  return tableCache.get(sgbd);
}

// Numbers within tolerance, everything else as text.
function same(want, got) {
  if (got === undefined || got === null) return false;
  // byte arrays compare as "1F-27-2D" text
  if (Array.isArray(got)) {
    const hex = got
      .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
      .join('-');
    return String(want) === hex;
  }
  const wn = parseFloat(want),
    gn = typeof got === 'number' ? got : parseFloat(String(got));
  if (
    Number.isFinite(wn) &&
    Number.isFinite(gn) &&
    String(want).trim() !== '' &&
    /^[-+0-9.eE]+$/.test(String(want).trim())
  ) {
    return Math.abs(wn - gn) <= Math.max(1e-6, Math.abs(wn) * 1e-9);
  }
  return String(want) === String(got);
}

let jobs = 0,
  agree = 0,
  disagree = 0,
  missing = 0,
  crashed = 0;
let knownDiff = 0;
const errs = new Map();
const diffs = [];
for (const c of fix.cases) {
  if (only && c.sgbd !== only) continue;
  const code = codeFor(c.sgbd);
  if (!code) continue;
  if (code.jobs[c.job] === undefined) continue;
  jobs++;
  // answer by matching the request, not by call order
  const pairs = (c.telegrams || []).map((t) => [String(t.request), t.response]);
  const byReq = new Map(pairs);
  let lastResp = pairs.length ? pairs[pairs.length - 1][1] : [];
  const machine = new Best2Vm(code, {
    tables: tablesFor(c.sgbd),
    args: c.args || '',
    // Replay only, no bus. Nothing else may bypass the write guard without user consent.
    allowWrites: true,
    send: (req) => {
      const hit = byReq.get(String(Array.from(req)));
      return hit !== undefined ? hit : lastResp;
    },
  });
  let sets;
  try {
    sets = machine.run(c.job);
  } catch (e) {
    crashed++;
    const key =
      e instanceof VmError
        ? e.message.replace(/\d+/g, 'N')
        : `${e.constructor.name}: ${e.message}`.replace(/\d+/g, 'N');
    errs.set(key, (errs.get(key) || 0) + 1);
    continue;
  }
  // compare set by set, skipping the engine's system set
  const engineSets = (c.sets || []).filter(
    (s) => !Object.keys(s).some((k) => SYSTEM_RESULTS.has(k))
  );
  for (let si = 0; si < engineSets.length; si++) {
    const s = engineSets[si];
    const vmSet = sets[si] || {};
    const got = new Map(Object.entries(vmSet));
    for (const [k, want] of Object.entries(s)) {
      if (k.startsWith('_')) continue;
      if (SYSTEM_RESULTS.has(k)) continue;
      if (UNINITIALIZED_READS.has(k)) continue;
      if (!got.has(k)) {
        missing++;
        if (diffs.length < 400)
          diffs.push([c.sgbd, c.job, k, '(absent)', want]);
        continue;
      }
      if (same(want, got.get(k))) agree++;
      else {
        const known = KNOWN_DISAGREEMENTS.get(`${c.sgbd}:${c.job}:${k}`);
        if (known && known[0] === got.get(k) && known[1] === want) {
          knownDiff++;
        } else {
          disagree++;
          if (diffs.length < 400) {
            diffs.push([c.sgbd, c.job, k, got.get(k), want]);
          }
        }
      }
    }
  }
}

const checked = agree + knownDiff + disagree + missing;
// fail rather than pass when missing data skipped every case
const MIN_JOBS = 100;
if (!only && jobs < MIN_JOBS) {
  console.error(`FAIL: only ${jobs} jobs replayed (< ${MIN_JOBS}).`);
  console.error(
    'data/chassis or vmfix.json is missing/mislaid -- the VM was' +
      ' not actually exercised. Regenerate data/chassis with' +
      ' tools/sgbd/ecu_tree.py and restore vmfix.json from git.'
  );
  process.exit(1);
}
console.log(`jobs replayed : ${jobs}   (VM crashes: ${crashed})`);
console.log(`results checked: ${checked}`);
console.log(
  `  AGREE       : ${agree} (${((100 * agree) / Math.max(checked, 1)).toFixed(1)}%)`
);
console.log(`  KNOWN DIFF  : ${knownDiff} (pinned in KNOWN_DISAGREEMENTS)`);
console.log(`  DISAGREE    : ${disagree}`);
console.log(`  MISSING     : ${missing}`);
if (errs.size) {
  console.log('\ncrash reasons:');
  for (const [k, v] of [...errs].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
    console.log(`  ${String(v).padStart(4)}  ${k}`);
  }
}
if (diffs.length) {
  const byKey = new Map();
  for (const d of diffs) byKey.set(d[2], (byKey.get(d[2]) || 0) + 1);
  console.log('\ntop differing results:');
  for (const [k, v] of [...byKey].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    const ex = diffs.find((d) => d[2] === k);
    console.log(
      `  ${String(v).padStart(4)}  ${k}  e.g. ${ex[0]}:${ex[1]} vm=${JSON.stringify(ex[3])} engine=${JSON.stringify(ex[4])}`
    );
  }
  if (verbose) {
    console.log('\nall differences:');
    for (const d of diffs) {
      console.log(
        `  ${d[0]}:${d[1]} ${d[2]} vm=${JSON.stringify(d[3])} engine=${JSON.stringify(d[4])}`
      );
    }
  }
}
process.exit(disagree + missing + crashed ? 1 : 0);
