#!/usr/bin/env node
// Checks transmission Identify: GS20 and GS8.60.4 told apart, retries on a fresh session, silence reported.
const assert = require('assert');
const path = require('path');

const logged = [];
const messages = [];
const dropped = [];
let ecuBox = '';
let status = '';
global.fbState = { module: 'tcu', running: false, tcu: null };
global.fbLog = (s) => logged.push(s);
global.fbSetStatus = (s) => {
  status = s;
};
global.fbSetEcuBox = (s) => {
  ecuBox = s;
};
global.fbMessage = async (text, title) => messages.push([title, text]);
global.fbDescribeError = (e) => (e && e.message) || String(e);
global.flashLog = { note: (s) => logged.push(s), isActive: false };
global.webDropSession = (sgbd) => dropped.push(sgbd);
global.gs20ProbeReadPatch = async () => 'no patched read'; // a stock program
global.testerOn = () => false;
global.gs8604IsPart = (part) => part === '7548312';

// fake car answers per SGBD and job
const calls = [];
let answer = () => ({ sets: [{ JOB_STATUS: 'ERROR_ECU_NO_RESPONSE' }] });
global.webRunJob = async (sgbd, job, arg) => {
  calls.push([sgbd, job, arg]);
  return answer(sgbd, job, calls.filter((c) => c[1] === job).length);
};
const okIdent = {
  sets: [
    {
      JOB_STATUS: 'OKAY',
      ID_BMW_NR: '7552700',
      ID_SW_NR: '0x1234',
      ID_HW_NR: '21',
    },
  ],
};
const okAif = {
  sets: [{ JOB_STATUS: 'OKAY', AIF_FG_NR: 'NJ87379', AIF_DATUM: '01.01.2004' }],
};

const T = require(
  path.join(__dirname, '../../app/renderer/screens/flashing/tcu.js')
);

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};
const fresh = () => {
  global.fbState.tcu = T.fbTcuFreshState();
  calls.length = 0;
  logged.length = 0;
  messages.length = 0;
  dropped.length = 0;
  ecuBox = '';
  status = '';
};
const sgbds = () => [...new Set(calls.map((c) => c[0]))];
const idents = () => calls.filter((c) => c[1] === 'IDENT');

(async () => {
  assert.strictEqual(T.FB_TCU_SGBD, 'gs20');
  assert(
    T.FB_TCU_VARIANTS.length > 1,
    'the faults page keeps its variant list'
  );

  // ---- 1. answered at once ----
  fresh();
  answer = (sgbd, job) => (job === 'IDENT' ? okIdent : okAif);
  await T.fbTcuIdentify();
  assert.deepStrictEqual(sgbds(), ['gs20']);
  assert.strictEqual(idents().length, 1);
  assert.strictEqual(fbState.tcu.sgbd, 'gs20');
  assert.strictEqual(fbState.tcu.identBmw, '7552700');
  assert.strictEqual(fbState.tcu.aif.AIF_FG_NR, 'NJ87379');
  assert.strictEqual(fbState.tcu.hasReadPatch, false);
  assert(/^TCU identified \(gs20\.prg\), stock program/.test(status), status);
  assert(/^TCU {2}21/.test(ecuBox), ecuBox);
  assert.strictEqual(dropped.length, 0);
  assert.strictEqual(messages.length, 0);
  ok(
    'answered at once: one IDENT, as a GS20, then its programming log and the read-patch probe'
  );

  // ---- 2. answered on the third try ----
  // every other SGBD would answer here
  fresh();
  answer = (sgbd, job, nth) => {
    if (sgbd !== 'gs20') return okIdent;
    if (job === 'IDENT')
      return nth < 3 ? { sets: [{ JOB_STATUS: '' }] } : okIdent;
    return okAif;
  };
  await T.fbTcuIdentify();
  assert.deepStrictEqual(sgbds(), ['gs20'], 'no other SGBD is asked');
  assert.strictEqual(idents().length, 3);
  assert.deepStrictEqual(
    dropped,
    ['gs20', 'gs20'],
    'a fresh session before each retry'
  );
  assert.strictEqual(fbState.tcu.sgbd, 'gs20');
  assert(logged.some((l) => /try 1 of 3: no answer/.test(l)));
  assert.strictEqual(messages.length, 0);
  ok(
    'two unanswered IDENTs: asked a third time on a fresh session, identified as a GS20, no other SGBD tried'
  );

  // ---- 3. a thrown job counts as a miss ----
  fresh();
  let thrown = 0;
  answer = (sgbd, job) => {
    if (job === 'IDENT' && !thrown++) throw new Error('IFH-0009: no answer');
    return job === 'IDENT' ? okIdent : okAif;
  };
  await T.fbTcuIdentify();
  assert.strictEqual(idents().length, 2);
  assert.strictEqual(fbState.tcu.sgbd, 'gs20');
  ok('an IDENT that throws is asked again');

  // ---- 4. never answers ----
  fresh();
  // what an earlier identify found
  Object.assign(fbState.tcu, {
    sgbd: 'gs20',
    identSw: '90',
    identBmw: '7552700',
    hasReadPatch: true,
    hasLogClear: true,
    aif: { AIF_ANZ_FREI: '3' },
  });
  answer = (sgbd) =>
    sgbd === 'gs20'
      ? { sets: [{ JOB_STATUS: 'ERROR_ECU_NO_RESPONSE' }] }
      : okIdent;
  await T.fbTcuIdentify();
  assert.deepStrictEqual(sgbds(), ['gs20']);
  assert.strictEqual(idents().length, T.FB_TCU_IDENT_TRIES);
  assert.strictEqual(
    calls.length,
    T.FB_TCU_IDENT_TRIES,
    'no AIF read, no probe'
  );
  assert.strictEqual(status, 'No response from the TCU');
  assert.strictEqual(messages.length, 1);
  assert(/No transmission answered/.test(messages[0][1]));
  assert(/ERROR_ECU_NO_RESPONSE/.test(messages[0][1]));
  assert.strictEqual(
    fbState.tcu.sgbd,
    'gs20',
    'the page stays a GS20 page, so a write can be run again'
  );
  assert.deepStrictEqual(
    [
      fbState.tcu.identSw,
      fbState.tcu.identBmw,
      fbState.tcu.hasReadPatch,
      fbState.tcu.hasLogClear,
      fbState.tcu.aif,
    ],
    ['', '', false, false, {}],
    'nothing the earlier transmission reported is kept'
  );
  ok(
    'silent as a GS20: three tries, the message says so, no other SGBD asked even though one would answer'
  );

  // ---- 5. a GS8.60.4 ----
  fresh();
  Object.assign(fbState.tcu, {
    sgbd: 'gs20',
    cal: new Uint8Array(4),
    calName: 'gs20.bin',
    program: new Uint8Array(4),
  });
  let probes = 0;
  global.gs20ProbeReadPatch = async () => {
    probes++;
    return null;
  };
  let part = '7548312';
  answer = (sgbd, job) =>
    job === 'IDENT'
      ? {
          sets: [{ JOB_STATUS: 'OKAY', ID_BMW_NR: part, ID_SW_NR: '22' }],
        }
      : okAif;
  await T.fbTcuIdentify();
  assert.strictEqual(fbState.tcu.sgbd, 'gs8604');
  assert.strictEqual(probes, 0, 'no GS20 probe');
  assert.strictEqual(fbState.tcu.hasReadPatch, false);
  assert.strictEqual(fbState.tcu.cal, null, 'the GS20 files are dropped');
  assert.strictEqual(fbState.tcu.program, null);
  assert.strictEqual(status, 'TCU identified (GS8.60.4)');
  // an unreadable part number keeps the type
  part = 'ÿÿÿÿÿÿÿ';
  await T.fbTcuIdentify();
  assert.strictEqual(fbState.tcu.sgbd, 'gs8604');
  part = '7552700';
  await T.fbTcuIdentify();
  assert.strictEqual(fbState.tcu.sgbd, 'gs20');
  ok('a GS8.60.4 is told apart by its part number');

  console.log(`\n${passed} checks passed`);
})().catch((e) => {
  console.error(`\nFAILED: ${e.stack || e}`);
  process.exit(1);
});
