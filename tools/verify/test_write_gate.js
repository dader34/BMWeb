#!/usr/bin/env node
// Checks the write classifier and VM gate refuse writes, and group probing never writes.

const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

let failures = 0;
const ok = (cond, msg) => {
  if (cond) {
    console.log(`  ok   ${msg}`);
  } else {
    console.error(`  FAIL ${msg}`);
    failures++;
  }
};

const { Best2Vm, isWriteJob } = require(
  path.join(ROOT, 'app/renderer/core/bestvm/index.js')
);

console.log('1. isWriteJob classifies writes as writes');
const WRITES = [
  'STEUERN_DIGITALAKTOR',
  'STEUERN',
  'CODIERDATEN_SCHREIBEN',
  'SPEICHER_SCHREIBEN',
  'C_FG_SCHREIBEN',
  'FS_LOESCHEN',
  'IS_LOESCHEN',
  'HS_LOESCHEN',
  'PARAMETER_SETZEN',
  'FLASH_PROGRAMMIEREN',
  'PROGRAMMIERUNG_START',
  'STEUERGERAET_RESET',
  'RESET',
  'CODIERUNG_SCHREIBEN',
  'EEPROM_SCHREIBEN',
  'NM_SETZEN',
  // a write verb wins over INFO
  'INFO_SCHREIBEN',
  'INFOSPEICHER_LOESCHEN',
  'INFO_RESET',
];
for (const j of WRITES) ok(isWriteJob(j), `write: ${j}`);

const READS = [
  'CODIERUNG_LESEN',
  'STATUS_LESEN',
  'IDENT',
  'FS_LESEN',
  'MESSWERTE_LESEN',
  'HERSTELLDATEN_LESEN',
  'STEUERGERAETE_INFO',
  'CBS_INFO',
  'MODUL_INFO',
  'DEBUGGING_INFORMATION',
];
for (const j of READS) ok(!isWriteJob(j), `read (not write): ${j}`);

console.log('2. VM refuses write jobs when allowWrites is false');
// The gate fires before any bytecode runs, so a stub program is enough.
function refuses(job, allowWrites) {
  try {
    const vm = new Best2Vm(
      { jobs: {}, tables: {}, strings: [] },
      { allowWrites }
    );
    vm.run(job, '');
    return null;
  } catch (e) {
    return e;
  }
}
{
  const e = refuses('CODIERDATEN_SCHREIBEN', false);
  ok(
    e instanceof Error && /refus/i.test(e.message),
    'refuses write job with allowWrites:false'
  );
  ok(
    e instanceof Error && !/no telegram sink/.test(e.message),
    'refusal fires before any telegram is attempted (not the sink error)'
  );
}
{
  const e = refuses('CODIERUNG_LESEN', false);
  ok(
    !(e && /refusing to (run|transmit) write job/i.test(e.message)),
    'read job is not blocked by the write gate'
  );
}

console.log('3. isWriteJob is a superset of the per-screen dangerous regexes');
// every job the screens warn about is also a write to the VM
const SCREEN_DANGER_TOKENS = [
  'FLASH',
  'FS_LOESCHEN',
  'CODIER_SCHREIBEN',
  'STEUERGERAET_RESET',
  'PROGRAMMIER',
  'PARAMETER_SETZEN',
  'X_SCHREIBEN',
  'Y_LOESCHEN',
  'Z_SETZEN',
  'PROGRAMMIERUNG',
];
for (const tok of SCREEN_DANGER_TOKENS) {
  ok(isWriteJob(tok), `isWriteJob covers screen-danger token: ${tok}`);
}

const CLOSED_GAPS = ['LOESCHEN', 'AUTHENTISIERUNG', 'BAUDRATE'];
for (const tok of CLOSED_GAPS) {
  ok(
    isWriteJob(tok),
    `formerly UI-only, now caught by the VM gate too: ${tok}`
  );
}

// Group probing may hit an unexpected module, so it must never write.
console.log('4. writes are enabled, and the read-only paths stay read-only');
const shim = require('./webshim_src').readWebshimSource();
ok(
  /allowWrites: true/.test(shim),
  'the job runner constructs the VM with allowWrites:true'
);
ok(
  /allowWrites: false/.test(shim),
  'group probing STILL passes allowWrites:false -- it walks addresses that ' +
    'may not be the module we think, so it must never change one'
);
// the probe's VM is built just before its IDENTIFIKATION run
const probeAt = shim.indexOf("'IDENTIFIKATION',");
ok(
  probeAt > 0 && /allowWrites: false/.test(shim.slice(probeAt - 400, probeAt)),
  'and that false belongs to the probe, not to a stale call site'
);

if (failures) {
  console.error(`\nWRITE-GATE GUARD FAILED: ${failures} assertion(s).`);
  console.error(
    'The write posture changed in a way this guard does not expect.'
  );
  process.exit(1);
}
console.log('\nwrite-gate guard: all assertions passed.');
