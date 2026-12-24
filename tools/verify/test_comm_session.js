#!/usr/bin/env node
// Checks the repeat count an SGBD sets once lasts for the session, across jobs that set new parameters, and the answer length goes back to the concept's own with them.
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
const hex = (a) => a.map((b) => b.toString(16).padStart(2, '0')).join(' ');

(async () => {
  const shim = loadJobRunner();

  // A wire that stays silent for the first `deaf` transmissions.
  const wire = (deaf) => {
    const sent = [];
    const bus = {
      lastResponseAt: 0,
      ensureConfig: async () => {},
      exchangeRaw: async (framed, timeoutMs, comm) => {
        sent.push({ tx: hex(framed), repeats: comm.repeats, comm });
        if (sent.length <= deaf) throw silence();
        return positiveAnswer(framed, comm);
      },
    };
    return { sent, exchange: (out, comm) => shim.runExchange(bus, out, comm) };
  };

  // 1. mss52ds1: INITIALISIERUNG sets 2 repeats; LOGIN_REQUEST sets its own
  //    parameters and no repeat count.
  shim.provide('mss52ds1');
  let w = wire(0);
  await shim.webRunJob('mss52ds1', 'INITIALISIERUNG', '', w);
  assert.strictEqual(w.sent.length, 0, 'the init job sends nothing');
  assert.strictEqual(shim.sessionFor('mss52ds1').comm.repeats, 2);
  w = wire(2);
  const login = await shim.webRunJob('mss52ds1', 'LOGIN_REQUEST', '', w);
  assert.deepStrictEqual(
    w.sent.slice(0, 3).map((s) => s.tx),
    Array(3).fill('12 08 90 42 4d 57 07 d5'),
    'the unanswered login telegram is sent again, twice'
  );
  assert.strictEqual(
    w.sent[0].comm.timeout,
    2000,
    "under the job's own parameters"
  );
  assert.strictEqual(login.sets[0].JOB_STATUS, 'OKAY');
  ok(
    'mss52ds1 LOGIN_REQUEST: the repeat count of INITIALISIERUNG outlives its xsetpar'
  );
  assert.strictEqual(shim.sessionFor('mss52ds1').comm.repeats, 2);
  ok('and the session still holds it after the job');

  // 2. a module that is reset starts over
  shim.webDropSession('mss52ds1');
  assert.strictEqual(shim.sessionFor('mss52ds1').comm, null);
  ok('a dropped session keeps no repeat count');

  // 3. cid_89 STEUERN_TESTBILD turns repeats off for its first telegram, then on
  shim.provide('cid_89');
  const seen = [];
  await shim.webRunJob('cid_89', 'STEUERN_TESTBILD', '1', {
    exchange: async (out, comm) => {
      seen.push(comm.repeats);
      return positiveAnswer([...out, 0], comm);
    },
  });
  assert.deepStrictEqual(seen, [0, 1, 1, 1]);
  ok(
    'cid_89 STEUERN_TESTBILD: each telegram goes out with the repeat count set last'
  );

  // 4. xsetpar resets the answer length; xconnect also the repeat count
  const S1 = [1, 'S1'];
  const DS2 = [
    6, 0, 0x80, 0x25, 0x12, 0, 0, 0, 0, 0, 0xf4, 1, 0x64, 0, 0x32, 0,
  ];
  const code = {
    strings: [DS2, [0xfd, 0xff, 5, 0], 'DONE'],
    jobs: { INITIALISIERUNG: 0, NEUE_PARAMETER: 6, NEU_VERBINDEN: 9 },
    ops: [
      ['xreps', [[5, 3]]],
      ['xsetpar', [[8, 0]]],
      ['xawlen', [[8, 1]]],
      [
        'move',
        [
          [2, 'B0'],
          [5, 1],
        ],
      ],
      [
        'ergb',
        [
          [8, 2],
          [2, 'B0'],
        ],
      ],
      ['eoj', []],
      ['xawlen', [[8, 1]]],
      ['xsetpar', [[8, 0]]],
      ['eoj', []],
      ['xconnect', []],
      ['move', [S1, [8, 2]]],
      ['eoj', []],
    ],
  };
  const made = new shim.Best2Vm(code, {});
  made.run('NEUE_PARAMETER');
  assert.deepStrictEqual(Array.from(made.comm.answerLen || []), []);
  assert.strictEqual(made.comm.repeats, 3);
  ok(
    'xsetpar keeps the repeat count and drops the answer length, within one job'
  );
  const later = new shim.Best2Vm(code, { inited: true, comm: made.comm });
  later.run('NEUE_PARAMETER');
  assert.strictEqual(later.comm.repeats, 3);
  assert.deepStrictEqual(Array.from(later.comm.answerLen || []), []);
  ok('and the same in a later job of the session');
  const again = new shim.Best2Vm(code, {
    inited: true,
    comm: { ...made.comm, answerLen: [-3, 5] },
  });
  again.run('NEU_VERBINDEN');
  assert.strictEqual(again.comm.repeats, 0);
  assert.strictEqual(again.comm.answerLen, undefined);
  assert.strictEqual(again.comm.concept, 6);
  ok(
    'xconnect drops the repeat count and the answer length, and keeps the protocol'
  );

  // 5. 03bmsc2 NEU_REIZEN, on an EDIC interface, reconnects and sends under
  //    the parameters it had
  shim.provide('03bmsc2');
  await shim.webRunJob('03bmsc2', 'INITIALISIERUNG', '', wire(0));
  const before = shim.sessionFor('03bmsc2').comm;
  const reizen = [];
  await shim
    .webRunJob('03bmsc2', 'NEU_REIZEN', '', {
      interfaceType: 'EDIC',
      exchange: async (out, comm) => {
        reizen.push(comm);
        throw silence();
      },
    })
    .catch(() => {});
  assert.strictEqual(reizen.length, 1);
  assert.strictEqual(reizen[0].concept, before.concept);
  assert.strictEqual(reizen[0].repeats, 0);
  ok(
    '03bmsc2 NEU_REIZEN: its telegram after xconnect goes out once, on the same protocol'
  );

  console.log(`\ncomm-session: ${n} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
