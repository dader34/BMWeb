#!/usr/bin/env node
// Checks the INPA runtime asks before every write: per argument, and for the writes a script sends while its module opens.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..', '..');
const R = (p) => path.join(ROOT, 'app', 'renderer', p);
let passed = 0;
const ok = (what) => {
  passed++;
  console.log(`  ok    ${what}`);
};

// ---- browser globals ----
global.window = global;
global.document = { getElementById: () => null };
global.sbLeft = { textContent: '' };
global.esc = (s) => String(s == null ? '' : s);
global.irLabel = (s) => s;
global.lang = () => 'en';
require('vm').runInThisContext(
  fs.readFileSync(R('core/translate.js'), 'utf8'),
  { filename: R('core/translate.js') }
);
global.setActions = () => {};
global.location = { search: '' };
const settings = {};
global.Settings = { get: (k, d) => (k in settings ? settings[k] : d) };
global.markEnergized = () => {};
global.registerMenuLeave = () => {};
global.irItemBodyJobs = () => [];
const isSystemSet = (s) =>
  s &&
  typeof s === 'object' &&
  ('SAETZE' in s || 'JOBNAME' in s || 'OBJECT' in s);
global.dataSets = (sets) => {
  const list = sets || [];
  return list.length && isSystemSet(list[0]) ? list.slice(1) : list;
};

// the write classifier, the script VM and the runtime, in index.html order
require(R('core/bestvm/index.js'));
assert.strictEqual(typeof global.isNamedWriteJob, 'function');
const { loadClassic } = require('./lib/load_classic.js');
const { IpoVm, FeedHost } = loadClassic('core/ipovm/');
global.IpoVm = IpoVm;
global.FeedHost = FeedHost;
const { IpoProgram, ipoNeedsConfirm, ipoEntryNeedsConfirm } = loadClassic(
  'screens/ipo-runtime/'
);

/** A shipped script, by chassis folder and ECU folder. */
function loadExec(chassis, ecu) {
  const f = path.join(ROOT, 'data/chassis', chassis, ecu, 'ipoexec.json.gz');
  assert.ok(fs.existsSync(f), `shipped script missing: ${f}`);
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
}

/** A car that answers every job OKAY and records what reached it. */
function fakeCar(sgbd) {
  const sent = [];
  global.api = async (url) => {
    const m = String(url).match(
      /^\/api\/ecu\/([^/]+)\/run\/([^?]+)(?:\?arg=(.*))?$/
    );
    assert.ok(m, `unexpected api ${url}`);
    const job = decodeURIComponent(m[2]);
    sent.push({ job, arg: m[3] != null ? decodeURIComponent(m[3]) : null });
    return {
      system: { OBJECT: sgbd, VARIANTE: sgbd.toUpperCase(), SAETZE: 1 },
      sets: [{ JOB_STATUS: 'OKAY' }],
    };
  };
  return sent;
}

/** A UI that records each confirm and answers it with `allow`. */
function fakeUi(allow) {
  const ui = {
    confirms: [],
    errors: [],
    sleep: async () => {},
    loadExec: async () => null,
    route: () => {},
    status: () => {},
    error: (p, t) => ui.errors.push(t),
    message: async () => {},
    askInput: async () => 0,
    confirmKey: async () => allow,
    confirmWrite: async (p, job, arg, ctx) => {
      ui.confirms.push({ job, arg, scope: ctx && ctx.scope });
      return allow;
    },
    pickComponent: async () => null,
    saveFile: async () => null,
    writeFile: async () => {},
    userbox: () => {},
    printScreen: () => {},
    printFile: () => {},
    pickLines: async () => null,
    machineTick: async () => 'stop',
    renderKeys: () => {},
    paint: () => {},
    left: () => {},
  };
  return ui;
}

(async () => {
  // ---- which jobs ask ----
  for (const j of ['IDENT_SCHREIBEN', 'IDENT_VIN_SCHREIBEN', 'WRITE_IDENT'])
    assert.strictEqual(ipoNeedsConfirm(j), true, `${j} must ask`);
  for (const j of ['IDENT', 'IDENT_LESEN', 'INITIALISIERUNG', 'INFO'])
    assert.strictEqual(ipoNeedsConfirm(j), false, `${j} must not ask`);
  ok('a write to the identification asks; reading it does not');

  for (const j of [
    'STEUERN_START_HAPTIC',
    'DIAGNOSEPROTOKOLL_SETZEN',
    'FLASH_PARAMETER_SETZEN',
    'SET_PARAMETER',
    'FS_LOESCHEN',
  ])
    assert.strictEqual(ipoEntryNeedsConfirm(j), true, `${j} asks at open`);
  for (const j of [
    'INITIALISIERUNG',
    'INFO',
    'IDENT',
    'DIAGNOSE_MODE',
    'SG_LOGIN',
    'SEED_KEY',
    'START_DIAGNOSTICS',
    'START_BUS_COMMUNICATION',
    'STATUS_LESEN',
  ])
    assert.strictEqual(ipoEntryNeedsConfirm(j), false, `${j} silent at open`);
  for (const j of ['START_DIAGNOSTICS', 'START_BUS_COMMUNICATION'])
    assert.strictEqual(ipoNeedsConfirm(j), true, `${j} asks from a key`);
  ok('at open: named writes ask, session and login jobs do not');

  // ---- a confirmed write is asked again for another argument ----
  {
    const sent = fakeCar('ms450ds0');
    const ui = fakeUi(true);
    const p = new IpoProgram(
      { sgbd: 'ms450ds0', label: 'DME' },
      { procs: {}, byid: {} },
      ui
    );
    const ctx = { scope: 'menu:m_main', label: 'menu' };
    await p.runJob(null, 'STEUERN_DREHZAHL', '700', ctx);
    await p.runJob(null, 'STEUERN_DREHZAHL', '700', ctx);
    assert.strictEqual(ui.confirms.length, 1, 'the same write asks once');
    await p.runJob(null, 'STEUERN_DREHZAHL', '6500', ctx);
    assert.deepStrictEqual(
      ui.confirms.map((c) => c.arg),
      ['700', '6500'],
      'another argument asks again'
    );
    await p.runJob(null, 'STEUERN_DREHZAHL', '6500', ctx);
    await p.runJob(null, 'STEUERN_DREHZAHL', '700', ctx);
    assert.strictEqual(ui.confirms.length, 2, 'both stay confirmed');
    assert.strictEqual(sent.length, 5, 'every confirmed job was sent');
    ok('the confirm cache is keyed by argument');
  }

  // ---- writes a script sends while its module opens ----
  const OPENS = [
    ['E87', 'ZBE_E87', 'zbel87', 'STEUERN_START_HAPTIC'],
    ['other', 'VVT_500', 'vvt_500', 'DIAGNOSEPROTOKOLL_SETZEN'],
    ['other', 'VVT_500', 'vvt_500', 'FLASH_PARAMETER_SETZEN'],
    ['E46', 'CARB', 'carb', 'SET_PARAMETER'],
  ];
  for (const [chassis, folder, sgbd, job] of OPENS) {
    const ecu = () => ({ sgbd, label: folder, _variant: sgbd.toUpperCase() });

    let sent = fakeCar(sgbd);
    let ui = fakeUi(true);
    let p = new IpoProgram(ecu(), loadExec(chassis, folder), ui);
    let r = await p.start();
    assert.strictEqual(r.ok, true, `${folder} opens: ${r.reason}`);
    assert.ok(
      ui.confirms.some((c) => c.job === job && c.scope === 'entry'),
      `${folder}: ${job} asked at open: ${JSON.stringify(ui.confirms)}`
    );
    assert.ok(
      sent.some((s) => s.job === job),
      `${folder}: ${job} sent once allowed`
    );
    const allowedMenu = p.menu;
    p.closed = true;

    sent = fakeCar(sgbd);
    ui = fakeUi(false);
    p = new IpoProgram(ecu(), loadExec(chassis, folder), ui);
    r = await p.start();
    assert.ok(
      ui.confirms.some((c) => c.job === job),
      `${folder}: ${job} asked at open`
    );
    assert.ok(
      sent.every((s) => !ipoEntryNeedsConfirm(s.job)),
      `${folder}: nothing declined was sent: ${JSON.stringify(sent)}`
    );
    assert.strictEqual(
      r.ok,
      true,
      `${folder} opens when declined: ${r.reason}`
    );
    assert.strictEqual(p.menu, allowedMenu, `${folder}: same root menu`);
    assert.ok(
      p.log.some((l) => l.job === job && /declined/.test(l.status)),
      `${folder}: the log says ${job} was not sent`
    );
    p.closed = true;
    ok(
      `${folder}: ${job} asks at open; declined, it is not sent and the module opens`
    );
  }

  console.log(`\nipo confirm: ${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
