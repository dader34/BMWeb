#!/usr/bin/env node
// Checks a write job sends nothing, not even its init, unless the caller allows writes.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const { loadBestvm } = require('./load_bestvm.js');
const ctx = { module: { exports: {} }, console };
vm.createContext(ctx);
const { Best2Vm, isWriteJob } = loadBestvm(ctx);

let failures = 0;
function check(what, ok) {
  if (!ok) {
    failures++;
    console.log(`  FAIL  ${what}`);
  } else console.log(`  ok    ${what}`);
}

// ---- classification ----
for (const [name, want] of [
  ['STATUS_UBATT', false],
  ['IDENT', false],
  ['FS_LESEN', false],
  ['CODIERUNG_LESEN', false],
  ['MESSWERTBLOCK_LESEN', false],
  ['FS_LOESCHEN', true],
  ['STEUERN_E_LUEFTER', true],
  ['ADAP_SELEKTIV_LOESCHEN', true],
  ['CODIERUNG_SCHREIBEN', true],
  ['ECU_CONFIG_RESET', true],
  ['STEUERGERAETE_RESET', true],
]) {
  check(`${want ? 'write' : 'read '} ${name}`, isWriteJob(name) === want);
}

// ---- every shipped job whose description names a write service is a write ----
{
  const zlib = require('zlib');
  const dir = path.join(ROOT, 'data/ecu-src');
  const metas = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith('.meta.json.gz'))
    : [];
  // WriteDataByLocalIdentifier, WriteDataByIdentifier, WriteMemoryByAddress
  const WRITE_SERVICE = /\$(2E|3B|3D)\b[^$]{0,40}Write(Data|Memory)/i;
  const writers = new Set();
  for (const f of metas) {
    const meta = JSON.parse(
      zlib.gunzipSync(fs.readFileSync(path.join(dir, f)))
    );
    for (const [name, job] of Object.entries(meta.jobs || {})) {
      if (WRITE_SERVICE.test((job.comments || []).join(' '))) writers.add(name);
    }
  }
  check(
    'shipped job descriptions present (data/ecu-src/*.meta.json.gz)',
    writers.size > 100
  );
  const reads = [...writers].filter((n) => !isWriteJob(n));
  check(
    `all ${writers.size} jobs that name a write service are writes` +
      (reads.length ? `; read: ${reads.join(' ')}` : ''),
    reads.length === 0
  );
}

// ---- unrecognised job runs but sends nothing; a named write is refused ----
{
  // FA.PRG is not in a car's tree, so read it from data/ecu-src
  const zlib = require('zlib');
  const src = (n) => {
    const f = path.join(ROOT, 'data/ecu-src', `fa.${n}.json.gz`);
    return fs.existsSync(f)
      ? JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString())
      : null;
  };
  const fa = src('job-code');
  if (!fa) {
    check('FA.PRG job code present (data/ecu-src/fa.job-code.json.gz)', false);
  } else {
    let sent = 0;
    const m = new Best2Vm(fa, {
      tables: src('tables') || {},
      allowWrites: false,
      send: () => {
        sent++;
        return [];
      },
    });
    let ran;
    try {
      ran = Array.isArray(m.run('FA_STREAM2STRUCT', '1;00'));
    } catch {
      ran = false;
    }
    check('unrecognised FA_STREAM2STRUCT runs with writes off', ran);
    check('...and sends nothing', sent === 0);
    let refused = false;
    try {
      m.run('C_FA_LOESCHEN');
    } catch (e) {
      refused = /refusing to run write job/.test(String(e.message));
    }
    check(
      'a named write (C_FA_LOESCHEN) is still refused before it runs',
      refused
    );
  }
}

// ---- behaviour against captured telegrams ----
const T = require('./ecu_tree.js');
const code0 = T.readEcuJson('ms450ds0', 'job-code.json');
const fixP = path.join(ROOT, 'data/sim-captures/vmfix.json');
if (!code0) {
  check(
    'behavioural half ran (missing data/chassis/.../ms450ds0/job-code.json' +
      ' -- regenerate with tools/sgbd/ecu_tree.py)',
    false
  );
} else if (!fs.existsSync(fixP)) {
  check(
    'behavioural half ran (missing data/sim-captures/vmfix.json' +
      ' -- fetch it with python3 scripts/setup/fetch_repo_data.py)',
    false
  );
} else {
  const code = code0;

  const tables = T.readEcuJson('ms450ds0', 'tables.json') || {};
  const fix = JSON.parse(fs.readFileSync(fixP, 'utf8'));
  const c = fix.cases.find(
    (x) => x.sgbd === 'ms450ds0' && x.job === 'FS_LOESCHEN'
  );
  if (!c) {
    check(
      'behavioural half ran (vmfix.json has no ms450ds0 FS_LOESCHEN case' +
        ' -- fetch it again with python3 scripts/setup/fetch_repo_data.py --force)',
      false
    );
  } else {
    const byReq = new Map(
      (c.telegrams || []).map((t) => [String(t.request), t.response])
    );
    const lastResp = (c.telegrams || []).slice(-1)[0]?.response || [];
    let sent = 0;
    const mk = (opts) =>
      new Best2Vm(
        code,
        Object.assign(
          {
            tables,
            send: (r) => {
              sent++;
              return byReq.get(String(Array.from(r))) ?? lastResp;
            },
          },
          opts
        )
      );

    // writes are on by default; a caller can still turn them off
    sent = 0;
    let threw = false;
    try {
      mk({ allowWrites: false }).run('FS_LOESCHEN');
    } catch (e) {
      threw = true;
    }
    check('write job refused when allowWrites:false is passed', threw);
    check('NOTHING transmitted before that refusal', sent === 0);

    sent = 0;
    const sets = mk({}).run('FS_LOESCHEN');
    check(
      'write job runs by default now',
      sent > 0 && Object.assign({}, ...sets).JOB_STATUS === 'OKAY'
    );

    sent = 0;
    mk({}).run('STATUS_MESSWERTBLOCK_0');
    check('read job unaffected without the flag', sent > 0);
  }
}

console.log(failures ? `\n${failures} FAILURES` : '\nwrite guard holds');
process.exit(failures ? 1 : 0);
