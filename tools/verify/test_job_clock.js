#!/usr/bin/env node
// Checks a job that waits on `ticks` ends, sends its next telegram that much later, and reads the same clock on every replay.
const assert = require('assert');
const { loadJobRunner, positiveAnswer } = require('./lib/job_harness.js');

let n = 0;
const ok = (m) => {
  n++;
  console.log(`  ok    ${m}`);
};

(async () => {
  const shim = loadJobRunner();

  // cid_89 STEUERN_TESTBILD waits 3 s and 1 s between its telegrams on `ticks`.
  shim.provide('cid_89');
  const waits = [];
  const r = await shim.webRunJob('cid_89', 'STEUERN_TESTBILD', '1', {
    exchange: async (out, comm) => {
      waits.push(comm.waitMs || 0);
      return positiveAnswer([...out, 0], comm);
    },
  });
  assert.strictEqual(r.sets[0].JOB_STATUS, 'OKAY');
  assert.strictEqual(waits.length, 4);
  assert.ok(waits[2] >= 3000 && waits[2] <= 3010, `3 s wait, got ${waits[2]}`);
  assert.ok(waits[3] >= 1000 && waits[3] <= 1010, `1 s wait, got ${waits[3]}`);
  ok('cid_89 STEUERN_TESTBILD ends, and its waits reach the wire');

  // sine_65 STATUS_INCLINATION_X_AXIS waits on `ticks` after its telegram.
  shim.provide('sine_65');
  const s = await shim.webRunJob('sine_65', 'STATUS_INCLINATION_X_AXIS', '', {
    exchange: async (out, comm) => positiveAnswer([...out, 0], comm),
  });
  assert.strictEqual(s.sets[0].JOB_STATUS, 'OKAY');
  ok('sine_65 STATUS_INCLINATION_X_AXIS ends');

  // Every pass of a replayed job reads the same times.
  const B = (r) => [2, r];
  const code = {
    strings: ['T1', 'T2', 'T3'],
    jobs: { ZEIT: 0 },
    ops: [
      ['ticks', [B('L0')]],
      ['ergd', [[8, 0], B('L0')]],
      [
        'xsend',
        [
          [1, 'S1'],
          [1, 'S2'],
        ],
      ],
      ['ticks', [B('L0')]],
      ['ergd', [[8, 1], B('L0')]],
      [
        'xsend',
        [
          [1, 'S1'],
          [1, 'S2'],
        ],
      ],
      ['ticks', [B('L0')]],
      ['ergd', [[8, 2], B('L0')]],
      ['eoj', []],
    ],
  };
  const passes = [];
  const { sets } = await shim.driveJobOverBus(
    (send, now) => {
      const vm = new shim.Best2Vm(code, { now, send, comm: { concept: 6 } });
      passes.push(vm);
      return vm;
    },
    'ZEIT',
    '',
    shim.newTally(),
    async () => {
      await new Promise((res) => setTimeout(res, 15));
      return [0xa0];
    }
  );
  assert.strictEqual(passes.length, 3, 'one pass per new answer');
  const firstRead = passes.map((p) => p.cur.get('T1') ?? p.results[0].T1);
  assert.ok(firstRead.every((t) => t === firstRead[0]));
  const { T1, T2, T3 } = sets[0];
  assert.ok(
    T2 - T1 >= 14 && T3 - T2 >= 14,
    `clock follows the answers: ${T1} ${T2} ${T3}`
  );
  ok('a replayed job reads one clock, which moves with each answer');

  console.log(`\njob-clock: ${n} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
