// Leaving a module while a screen cycle's job is on the wire runs one script at a time.

const assert = require('assert');
const path = require('path');

const R = (p) => path.join(__dirname, '..', '..', 'app', 'renderer', p);
let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

global.window = global;
global.document = { getElementById: () => null };
global.sbLeft = { textContent: '' };
global.esc = (s) => String(s == null ? '' : s);
global.lang = () => 'orig';
global.location = { search: '' };
global.Settings = { get: (k, d) => d };
global.registerMenuLeave = () => {};
global.dataSets = (sets) => sets || [];
global.Best2Codec = require(R('core/bestvm/codec.js')).Best2Codec;
global.isWriteJob = require(R('core/bestvm/index.js')).isWriteJob;

const { loadClassic } = require('./lib/load_classic.js');
const { IpoVm, FeedHost } = loadClassic('core/ipovm/');
global.IpoVm = IpoVm;
global.FeedHost = FeedHost;
const { IpoProgram } = loadClassic('screens/ipo-runtime/');

const K = (v) => ({ op: 'const', t: typeof v === 'string' ? 's' : 'i', v });
const REF = (n, kind = 0) => ({ op: 'procref', kind, n });
const CALL = (name) => ({ op: 'call', name });
const F = { op: 'frame' };
const JOB = (job) => [F, K('sg'), K(job), K(''), K(''), CALL('INPAapiJob')];
const STATUS = (slot) => [
  F,
  REF(slot),
  K('JOB_STATUS'),
  K(1),
  K(''),
  CALL('INPAapiResultText'),
];
const MENU = 65;
const SCREEN = 64;

/** A script whose screen and exit each send a job and keep its status. */
function exec() {
  const procs = {
    inpainit: [
      F,
      REF(1, MENU),
      CALL('setmenu'),
      F,
      REF(2, SCREEN),
      K(1),
      CALL('setscreen'),
    ],
    m_main: [{ op: 'ITEM', nr: 1, label: 'Lesen' }, ...JOB('IDENT')],
    s_main: [...JOB('STATUS_LESEN'), ...STATUS(1), ...JOB('STATUS_ZWEI')],
    inpaexit: [...JOB('DIAGNOSE_ENDE'), ...STATUS(2)],
  };
  for (const toks of Object.values(procs))
    toks.forEach((t, i) => {
      toks[i] = { ...t, at: i * 4 };
    });
  return { procs, byid: { 'menu:1': 'm_main', 'screen:2': 's_main' } };
}

/** A car whose answers the test releases one by one. */
function car() {
  const sent = [];
  const waiting = [];
  global.api = (url) => {
    const job = /\/run\/([^?]+)/.exec(String(url))[1];
    sent.push(job);
    return new Promise((resolve) => {
      waiting.push(() =>
        resolve({ system: {}, sets: [{ JOB_STATUS: `${job}_OKAY` }] })
      );
    });
  };
  return {
    sent,
    /** Answer the oldest open job. */
    answer: async () => {
      waiting.shift()();
      await new Promise((r) => setTimeout(r, 0));
    },
    open: () => waiting.length,
  };
}

function ui() {
  const u = {
    headless: true,
    lefts: 0,
    paints: 0,
    sleep: async () => {},
    loadExec: async () => null,
    route: () => {},
    status: () => {},
    error: () => {},
    message: async () => {},
    renderKeys: () => {},
    paint: () => {
      u.paints += 1;
    },
    left: () => {
      u.lefts += 1;
    },
  };
  return u;
}

const text = (v) => (v && typeof v === 'object' ? v.s : v);

(async () => {
  const c = car();
  const u = ui();
  const p = new IpoProgram({ sgbd: 'sg' }, exec(), u);
  const started = p.start();
  // the entry's first screen cycle: two jobs
  await new Promise((r) => setTimeout(r, 0));
  await c.answer();
  await c.answer();
  await started;
  p.stopCycle();
  assert.deepStrictEqual(c.sent, ['STATUS_LESEN', 'STATUS_ZWEI']);

  // a cycle with its first job on the wire, then the module is left
  const cycle = p.cycle(p.gen);
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(c.sent.length, 3, 'the cycle sent its job');
  const paints = u.paints;
  const left = p.leaveModule();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual(
    c.sent.slice(2),
    ['STATUS_LESEN'],
    'the exit script waits for the job on the wire'
  );
  await c.answer();
  assert.deepStrictEqual(
    c.sent.slice(2),
    ['STATUS_LESEN', 'DIAGNOSE_ENDE'],
    'the cycle sends nothing more; the exit script runs'
  );
  await c.answer();
  await Promise.all([cycle, left]);
  assert.strictEqual(c.open(), 0);
  assert.strictEqual(
    text(p.vm.globals.get(2)),
    'DIAGNOSE_ENDE_OKAY',
    'the exit script reads its own answer'
  );
  assert.strictEqual(u.lefts, 1);
  assert.strictEqual(u.paints, paints, 'the stopped cycle paints nothing');
  assert.ok(p.closed);
  ok('leaving mid-cycle ends the cycle, then runs the exit script alone');

  assert.strictEqual(await p.press(1), true);
  await p.back();
  await p.cycle(p.gen);
  assert.strictEqual(c.sent.length, 4, 'a left module sends nothing');
  ok('keys and cycles after leaving send nothing');

  console.log(`ipo-leave: ${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
