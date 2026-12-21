#!/usr/bin/env node
// Change job lists what each coding script answers to JOB_ERMITTELN, in its
// order and up to its JOB_ANZAHL; only read jobs are run as reads.
//
//   node tools/verify/test_ncs_jobs.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const DIR = path.join(ROOT, 'data', 'coding-dispatch');
const { ncsScriptJobs, ncsReadOnlyJob } = require(
  path.join(ROOT, 'app/renderer/screens/coding/ncs-files.js')
);

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) {
    pass++;
    console.log(`  ok    ${msg}`);
  } else {
    fail++;
    console.error(`  FAIL  ${msg}`);
  }
}

console.log('\nthe read-job rule');
ok(
  [
    'CODIERINDEX_LESEN',
    'FGNR_LESEN',
    'ZCS_LESEN',
    'ID_LESEN',
    'SG_IDENT',
    'INFO',
    'JOB_ERMITTELN',
    'FA_READ',
  ].every(ncsReadOnlyJob),
  'reads, idents, INFO and the job list run as reads'
);
ok(
  ![
    'SG_CODIEREN',
    'ZCS_SCHREIBEN',
    'ZCS_LOESCHEN',
    'FGNR_SCHREIBEN',
    'NETTODATEN_SCHREIBEN',
    'TEILBEREICH_CODIEREN',
    'SG_RESET',
    'FA_WRITE',
    'SIA_DATEN_SCHREIBEN',
    'ECALL_ENABLE',
  ].some(ncsReadOnlyJob),
  'nothing that writes or resets is taken for a read'
);
ok(
  ncsScriptJobs(null) === null && ncsScriptJobs({}) === null,
  'no script, no list'
);

if (!fs.existsSync(DIR)) {
  console.log('  skip  data/coding-dispatch not on disk');
  console.log(`\n${pass} ok, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

console.log('\nevery shipped coding script');
const load = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json'));
const withMain = files.filter((f) => load(f).procs);
const missing = withMain.filter((f) => !ncsScriptJobs(load(f)));
ok(
  !missing.length,
  `${withMain.length - missing.length} of ${withMain.length} scripts give a job list` +
    (missing.length ? ` -- not: ${missing.join(', ')}` : '')
);
ok(
  withMain.every((f) => {
    const jobs = ncsScriptJobs(load(f)) || [];
    return jobs[0] === 'JOB_ERMITTELN' && jobs.includes('SG_CODIEREN');
  }),
  'each list starts with JOB_ERMITTELN and holds SG_CODIEREN'
);

const kmb = ncsScriptJobs(load('a_kmb46.json'));
ok(
  kmb &&
    kmb.join() ===
      [
        'JOB_ERMITTELN',
        'INFO',
        'CODIERINDEX_LESEN',
        'SG_CODIEREN',
        'TEILBEREICH_CODIEREN',
        'CODIERDATEN_LESEN',
        'FGNR_SCHREIBEN',
        'FGNR_LESEN',
        'SG_IDENT',
        'NETTODATEN_SCHREIBEN',
        'ZCS_SCHREIBEN',
        'ZCS_LOESCHEN',
        'ZCS_LESEN',
      ].join(),
  `A_KMB46: its 13 jobs in its order (${kmb && kmb.join(' ')})`
);
const tv = ncsScriptJobs(load('c_tv1.json'));
ok(
  tv && tv.length === 6 && !tv.includes('FGNR_LESEN'),
  'C_TV1 names a 7th job past its JOB_ANZAHL of 6; the count wins'
);

console.log(`\n${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
