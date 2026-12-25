#!/usr/bin/env node
// Checks an unanswered telegram reaches the job as its interface error: a job that masked it goes on with the trap bit set, any other job ends with IFH-0009.
const assert = require('assert');
const {
  loadJobRunner,
  silence,
  positiveAnswer,
} = require('./lib/job_harness.js');

let n = 0;
const ok = (m) => {
  n++;
  console.log(`  ok    ${m}`);
};

(async () => {
  const shim = loadJobRunner();
  // Answers the first `heard` telegrams, then stays silent.
  const wire = (heard) => {
    const sent = [];
    return {
      sent,
      exchange: async (out, comm) => {
        sent.push(Array.from(out));
        if (sent.length > heard) throw silence();
        return positiveAnswer([...out, 0], comm);
      },
    };
  };

  // 1. mss52ds1 LOGIN_REQUEST sets no trap mask and sends two telegrams.
  shim.provide('mss52ds1');
  let w = wire(2);
  const fine = await shim.webRunJob('mss52ds1', 'LOGIN_REQUEST', '', w);
  assert.strictEqual(fine.sets[0].JOB_STATUS, 'OKAY');
  assert.strictEqual(w.sent.length, 2);
  w = wire(1);
  await assert.rejects(
    () => shim.webRunJob('mss52ds1', 'LOGIN_REQUEST', '', w),
    (e) => e.ifh === 'IFH-0009'
  );
  assert.strictEqual(w.sent.length, 2, 'nothing is sent after the silence');
  ok(
    'mss52ds1 LOGIN_REQUEST: silence on its second telegram ends the job with IFH-0009'
  );

  // 2. ms450ds0 INITIALISIERUNG masks the wire errors while it looks for the
  //    module's protocol, and goes on past each silent try.
  const { code, tables } = shim.provide('ms450ds0');
  const tried = [];
  const tally = shim.newTally();
  const { sets } = await shim.driveJobOverBus(
    (send, now) => new shim.Best2Vm(code, { tables, now, send }),
    'INITIALISIERUNG',
    '',
    tally,
    async (out) => {
      tried.push(out[0]);
      // only the KWP2000* form is answered
      if (out[0] !== 0xb8) throw silence();
      return [0xb8, 0xf1, 0x12, 0x02, 0x5a, 0x80, 0x03];
    }
  );
  assert.deepStrictEqual(tried, [0x82, 0xb8]);
  assert.strictEqual(sets[0].DONE, 1);
  assert.deepStrictEqual([tally.empty, tally.real], [1, 1]);
  ok(
    'ms450ds0 INITIALISIERUNG: goes on past its masked silent try to the form that answers'
  );
  await assert.rejects(
    () => shim.webRunJob('ms450ds0', 'INITIALISIERUNG', '', wire(0)),
    (e) => e.ifh === 'IFH-0009'
  );
  ok('a job none of whose telegrams was answered is still an error');

  // 3. the trap bit, on a job of its own
  const S = (r) => [1, r];
  const job = (mask) => ({
    strings: ['JOB_STATUS', 'OKAY', 'ERROR_ECU_NO_RESPONSE', 'alt', 'REST'],
    jobs: { LESEN: 0 },
    ops: [
      ['settmr', [[5, mask]]],
      ['move', [S('S1'), [8, 3]]],
      ['xsend', [S('S1'), S('S2')]],
      [
        'jt',
        [
          [5, 7],
          [5, 19],
        ],
      ],
      [
        'ergs',
        [
          [8, 0],
          [8, 1],
        ],
      ],
      ['eoj', []],
      ['eoj', []],
      [
        'ergs',
        [
          [8, 0],
          [8, 2],
        ],
      ],
      ['ergs', [[8, 4], S('S1')]],
      ['eoj', []],
    ],
  });
  const run = (mask, send) =>
    new shim.Best2Vm(job(mask), { comm: { concept: 6 }, send }).run('LESEN');
  const silent = () => {
    throw silence();
  };
  let out = run(1 << 19, silent);
  assert.strictEqual(out[0].JOB_STATUS, 'ERROR_ECU_NO_RESPONSE');
  assert.strictEqual(
    out[0].REST,
    'alt',
    'the answer register is left as it was'
  );
  ok('masked silence: the job takes its own error path (jt 19)');
  assert.throws(
    () => run(0, silent),
    (e) => e.ifh === 'IFH-0009'
  );
  assert.throws(
    () => run(1 << 13, silent),
    (e) => e.ifh === 'IFH-0009'
  );
  ok('silence that is not masked ends the job with the interface error');
  out = run(1 << 19, () => [0xa0]);
  assert.strictEqual(out[0].JOB_STATUS, 'OKAY');
  ok('an answer sets no trap');
  assert.throws(
    () =>
      run(0xffffffff, () => {
        throw new Error('the port closed');
      }),
    /port closed/
  );
  ok('an error that is no interface error is never masked');

  console.log(`\njob-wire-errors: ${n} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
