#!/usr/bin/env node
// Checks the tree-driven whole-car scan picks targets and fault reads and reports silence honestly.

const assert = require('assert');
const { loadClassic } = require('./lib/load_classic.js');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

global.window = global.window || global;
/* global setCrumbs, sbLeft, showEcuTreeChassis */
const T = loadClassic('screens/tree/');
const P = loadClassic('screens/ipo-runtime/');

// ---- a sample tree ----
// ZKE has two alias groups; SM/SPM sits on a hidden bus.
const tree = {
  series: 'T46',
  mainSgbd: 'zcs_all',
  ecus: [
    {
      name: 'ZKE',
      addr: 0,
      groups: ['d_0000', 'd_zke_gm'],
      bus: 'KBUS',
      col: 1,
      row: 1,
    },
    { name: 'DME', addr: 18, groups: ['d_0012'], bus: 'FACAN', col: 2, row: 1 },
    {
      name: 'KOMBI',
      addr: 128,
      groups: ['d_0080'],
      bus: 'KBUS',
      col: 1,
      row: 2,
    },
    {
      name: 'SM/SPM',
      addr: 113,
      groups: ['d_0071'],
      bus: 'UNKNOWN',
      col: 0,
      row: 0,
    },
    { name: 'EGS', addr: 24, groups: ['d_egs'], bus: 'FACAN', col: 2, row: 2 },
  ],
  buses: [],
};
const extras = [
  { group: 'd_xen_l', label: 'Licht Xenon links' },
  { group: 'd_xen_r', label: 'Licht Xenon rechts' },
];
const deps = {
  tree: async () => tree,
  extras: async () => extras,
};

// ---- the tree screen ----
/**
 * Run the tree screen with the real script runtime on a fake car, and leave
 * it at different moments.
 * @returns {Promise<void>}
 */
async function treeScreen() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (cond, what) => {
    for (let n = 0; n < 1000 && !cond(); n++) await sleep(2);
    assert.ok(cond(), `timed out: ${what}`);
  };
  const el = () => {
    const kids = new Map();
    return {
      innerHTML: '',
      textContent: '',
      style: {},
      classList: { add() {}, remove() {}, toggle() {} },
      appendChild() {},
      get firstElementChild() {
        return this.querySelector('*');
      },
      querySelector(sel) {
        if (!kids.has(sel)) kids.set(sel, el());
        return kids.get(sel);
      },
      querySelectorAll: () => [],
    };
  };
  const S = (v) => ({ op: 'const', t: 's', v });
  const job = (name) => [
    { op: 'frame' },
    S(''),
    S(name),
    S(''),
    S(''),
    { op: 'call', name: 'INPAapiJob' },
  ];
  const READS = 60;
  const procs = {
    inpainit: [
      ...job('INFO'),
      { op: 'frame' },
      { op: 'procref', kind: 65, n: 0 },
      { op: 'call', name: 'setmenu' },
    ],
    m_fs: [
      { op: 'ITEM', nr: 1, label: 'FS lesen' },
      ...Array.from({ length: READS }, () => job('FS_LESEN')).flat(),
    ],
  };
  for (const name of Object.keys(procs))
    procs[name] = procs[name].map((t, i) => ({ ...t, at: i * 4 }));

  let gen = 0;
  let sent = [];
  /** Held requests, by what they ask for. */
  const held = {};
  const kept = [];
  const { IpoVm, FeedHost } = loadClassic('core/ipovm/');
  Object.assign(global, {
    IpoVm,
    FeedHost,
    document: { createElement: el },
    view: el(),
    sbLeft: { textContent: '' },
    sbRight: { textContent: '' },
    lastScreen: null,
    esc: (t) => String(t),
    head: () => '',
    dispChassis: (id) => id,
    showChassis() {},
    showApps() {},
    lang: () => 'orig',
    isWriteJob: () => false,
    dataSets: (sets) => sets || [],
    setCrumbs: () => (gen += 1),
    screenOwner: () => {
      const g = gen;
      return () => g === gen;
    },
    setActions: (a) => (global.actions = a),
    garageCars: () => [{ id: 'car', chassis: 'E46', label: 'Car' }],
    garageScans: () => [],
    garageAddScan: (id) => kept.push(id),
    vehicleScriptShipped: async () => true,
    irLiveExec: async () => ({ procs, byid: { 'menu:0': 'm_fs' } }),
    tryApi: async () => ({ sections: [] }),
    hfFetchFirst: async (rel) => {
      await held.tree;
      return /index\.json$/.test(rel)
        ? { trees: { T46: { buses: [] } }, chassis: { E46: 'T46' } }
        : tree;
    },
    api: async (url) => {
      const run = /\/run\/(\w+)/.exec(url);
      if (!run) return null;
      sent.push(run[1]);
      await held[run[1]];
      await sleep(10);
      return { system: {}, sets: [{ JOB_STATUS: 'OKAY' }] };
    },
  });
  const openOther = () => {
    setCrumbs();
    sbLeft.textContent = 'other screen';
    global.actions = 'other keys';
  };
  const untouched = () => {
    assert.strictEqual(sbLeft.textContent, 'other screen');
    assert.strictEqual(global.actions, 'other keys');
    assert.deepStrictEqual(kept, [], 'nothing saved to the car');
  };

  // left while the tree loads
  let letGo;
  held.tree = new Promise((r) => (letGo = r));
  const loading = showEcuTreeChassis('E46', null, { scan: true });
  openOther();
  letGo();
  await loading;
  await sleep(20);
  assert.deepStrictEqual(sent, [], 'no scan starts');
  untouched();
  ok('a tree left while loading draws nothing and scans nothing');

  // left while the script starts
  held.INFO = new Promise((r) => (letGo = r));
  await showEcuTreeChassis('E46', null, { scan: true });
  await until(() => sent.length === 1, 'the entry job');
  openOther();
  letGo();
  await sleep(100);
  assert.deepStrictEqual(sent, ['INFO'], 'nothing is read');
  untouched();
  ok('a scan left while its script starts reads nothing');

  // left during the read
  sent = [];
  await showEcuTreeChassis('E46', null, { scan: true });
  await until(() => sent.length > 3, 'the read');
  openOther();
  // the scan looks at the screen every ECU_TREE_SCAN_TICK_MS
  await sleep(T.ECU_TREE_SCAN_TICK_MS + 50);
  const stopped = sent.length;
  await sleep(100);
  assert.ok(stopped < READS, 'the read was still going');
  assert.strictEqual(sent.length, stopped, 'jobs sent after leaving');
  untouched();
  ok('a scan whose tree was left stops reading');

  // stayed: the whole read, saved to the car
  sent = [];
  await showEcuTreeChassis('E46', null, { scan: true });
  await until(() => kept.length, 'the finished read');
  assert.strictEqual(sent.filter((j) => j === 'FS_LESEN').length, READS);
  ok('a scan whose tree stays open reads to the end and is kept');
}

// ---- target list ----
(async () => {
  const got = await T.ecuTreeWalkTargets('E46', deps);
  const groups = got.map((t) => t.group);

  assert.ok(!groups.includes('d_0071'), 'a hidden-bus entry is not addressed');
  ok('modules on a bus ISTA never draws are skipped');

  assert.deepStrictEqual(
    groups,
    ['d_0000', 'd_zke_gm', 'd_0012', 'd_0080', 'd_egs', 'd_xen_l', 'd_xen_r'],
    'tree order, then the script-only extras'
  );
  ok('every drawn group is a target, extras last');

  assert.ok(
    groups.includes('d_xen_l') && groups.includes('d_xen_r'),
    'the groups only the INPA script names are unioned in'
  );
  ok('script-only groups survive into the scan list');

  const zke = got.find((t) => t.group === 'd_0000');
  assert.strictEqual(zke.label, 'ZKE');
  assert.strictEqual(zke.addr, 0);
  ok('a target keeps its tree label and address');

  const xen = got.find((t) => t.group === 'd_xen_l');
  assert.strictEqual(xen.label, 'Licht Xenon links');
  assert.strictEqual(xen.addr, -1, 'an extra has no tree address to claim');
  ok('an extra carries the script label and no invented address');

  const dupTree = {
    ecus: [
      { name: 'A', addr: 1, groups: ['d_0012'], bus: 'KBUS' },
      { name: 'B', addr: 2, groups: ['d_0012'], bus: 'KBUS' },
    ],
  };
  const once = await T.ecuTreeWalkTargets('X', {
    tree: async () => dupTree,
    extras: async () => [],
  });
  assert.strictEqual(once.length, 1, 'a shared group is addressed once');
  assert.strictEqual(once[0].label, 'A', 'the first entry names it');
  ok('a group two boxes share is read once');

  // ---- fault-read job and argument ----
  const names = (map) => async (s) => map[s] || [];
  /** job arguments: {sgbd: {JOB: [{ARG}]}} */
  const argsOf = (map) => async (s, j) => (map[s] || {})[j] || [];

  assert.deepStrictEqual(
    await T.ecuTreeFaultJobFor(
      'a',
      names({ a: ['IDENT', 'FS_LESEN', 'FS_LESEN_DETAIL'] }),
      argsOf({})
    ),
    { job: 'FS_LESEN', arg: '' }
  );
  ok('exact FS_LESEN wins, sent bare when it declares no argument');

  assert.deepStrictEqual(
    await T.ecuTreeFaultJobFor(
      'b',
      names({ b: ['FS_LESEN_FUNKTIONAL', 'FS_LESEN_DETAIL'] }),
      argsOf({})
    ),
    { job: 'FS_LESEN_FUNKTIONAL', arg: '' }
  );
  ok('the narrowest prefixed read is taken when FS_LESEN is absent');

  assert.deepStrictEqual(
    await T.ecuTreeFaultJobFor(
      'lsz_2',
      names({ lsz_2: ['FS_LESEN', 'FS_LESEN_GESAMT', 'FS_LESEN_DETAIL'] }),
      argsOf({
        lsz_2: { FS_LESEN: [{ ARG: 'ALL_BLOCKS', ARGTYPE: 'string' }] },
      })
    ),
    { job: 'FS_LESEN', arg: 'ALL_BLOCKS' }
  );
  ok('a declared single argument is sent by name (ALL_BLOCKS)');

  assert.deepStrictEqual(
    await T.ecuTreeFaultJobFor(
      'c',
      names({ c: ['FS_LESEN', 'FS_LESEN_GESAMT'] }),
      argsOf({ c: { FS_LESEN: [{ ARG: 'BLOCK' }, { ARG: 'INDEX' }] } })
    ),
    { job: 'FS_LESEN_GESAMT', arg: '' }
  );
  ok('a multi-argument read is skipped for one that needs none');

  assert.deepStrictEqual(
    await T.ecuTreeFaultJobFor('d', names({ d: ['FS_LESEN'] })),
    { job: 'FS_LESEN', arg: '' }
  );
  ok('without an arguments lookup a read is still found, called bare');

  assert.strictEqual(
    await T.ecuTreeFaultJobFor(
      'e',
      names({ e: ['FS_LESEN_DETAIL'] }),
      argsOf({})
    ),
    null
  );
  ok('the detail read is never chosen on its own');

  assert.strictEqual(
    await T.ecuTreeFaultJobFor('f', names({ f: ['IDENT'] }), argsOf({})),
    null
  );
  ok('a module declaring no fault read reports none');

  // ---- the walk ----
  const faultSets = [{}, { F_HEX_CODE: '27C3', F_ORT_TEXT: 'misfire' }];
  const walkDeps = {
    ...deps,
    // d_0012 has one fault, d_0080 is silent, the rest are clean
    resolve: async (g) =>
      ({
        d_0000: 'zke5',
        d_zke_gm: 'zke5',
        d_0012: 'ms450ds0',
        d_egs: 'egs_a5s',
        d_xen_l: 'xenon_l',
        d_xen_r: 'xenon_r',
      })[g] || null,
    jobNames: async () => ['FS_LESEN', 'IDENT'],
    jobArgs: async () => [],
    run: async (sgbd) => ({
      sets: sgbd === 'ms450ds0' ? faultSets : [{}],
    }),
    report: P.ipoProtocolReport,
    cableReady: null,
  };
  const { report } = await T.ecuTreeWalkStart('E46', {}, walkDeps).done;

  assert.strictEqual(report.kind, 'faults');
  ok('the walk folds into a fault report');

  // a module that refuses the fault read is listed as not read, not clean
  {
    const rep = P.ipoProtocolReport(
      [
        {
          target: 'd_motor',
          variant: 'ms430ds0',
          job: 'FS_LESEN',
          sets: [{ JOB_STATUS: 'ERROR_ECU_PARAMETER' }],
        },
        {
          target: 'd_kombi',
          variant: 'kombi46r',
          job: 'FS_LESEN',
          sets: [{ JOB_STATUS: 'OKAY' }],
        },
      ],
      []
    );
    assert.deepStrictEqual(
      rep.modules.map((m) => m.sgbd),
      ['kombi46r']
    );
    assert.deepStrictEqual(rep.silent, [
      {
        target: 'd_motor',
        label: rep.silent[0].label,
        error: 'ERROR_ECU_PARAMETER',
      },
    ]);
    ok('a refused fault read is not reported clean');
  }

  const dme = report.modules.find((m) => m.sgbd === 'ms450ds0');
  assert.ok(dme, 'the module that answered is in the report');
  assert.strictEqual(dme.via, 'd_0012', 'the group it was reached through');
  assert.strictEqual(dme.codes.length, 1, 'its one fault');
  ok('a module is keyed by the variant that answered, via its group');

  assert.ok(
    report.silent.some((s) => s.target === 'd_0080'),
    'a group nothing answered on is recorded silent'
  );
  assert.ok(
    !report.modules.some((m) => m.via === 'd_0080'),
    'and never reported as a module'
  );
  ok('a silent group is recorded, never guessed at');

  assert.ok(
    report.modules.some((m) => m.via === 'd_xen_l') &&
      report.modules.some((m) => m.via === 'd_xen_r'),
    'both xenon groups were addressed'
  );
  ok('the unioned groups are read on the wire');

  // ---- an alias pair is read once ----
  const sent = [];
  const aliasReport = (
    await T.ecuTreeWalkStart(
      'E46',
      {},
      {
        ...walkDeps,
        run: async (sgbd) => {
          sent.push(sgbd);
          return { sets: [{}] };
        },
      }
    ).done
  ).report;
  assert.strictEqual(
    sent.filter((s) => s === 'zke5').length,
    1,
    'the ZKE alias pair is read once, not twice'
  );
  ok('a group aliasing a module already read is skipped');

  assert.ok(
    !aliasReport.silent.some((s) => s.target === 'd_zke_gm'),
    'and the skipped alias is not reported silent'
  );
  ok('a skipped alias is not mistaken for a module that did not answer');

  // ---- all silent means no cable ----
  let threw = '';
  try {
    await T.ecuTreeWalkStart(
      'E46',
      {},
      {
        ...walkDeps,
        resolve: async () => null,
      }
    ).done;
  } catch (e) {
    threw = String(e.message);
  }
  assert.match(threw, /No adapter connected/);
  ok('every address failing reads as no cable, not a clean car');

  // ---- chassis without a tree ----
  threw = '';
  try {
    await T.ecuTreeWalkStart(
      'E31',
      {},
      {
        ...walkDeps,
        tree: async () => null,
        extras: async () => [],
      }
    ).done;
  } catch (e) {
    threw = String(e.message);
  }
  assert.match(threw, /no control unit tree/i);
  ok('a chassis with no tree says so');

  // ---- a read under another name counts, and cancel stops the walk ----
  {
    const only = async (g) => (g === 'd_0012' ? 'dme' : null);
    const { report: rep } = await T.ecuTreeWalkStart(
      'E46',
      {},
      { ...walkDeps, resolve: only, jobNames: async () => ['FS_LESEN_GESAMT'] }
    ).done;
    assert.deepStrictEqual(
      rep.modules.map((m) => m.sgbd),
      ['dme']
    );
    ok('a module read through FS_LESEN_GESAMT is in the report');

    for (const step of ['onProgress', 'resolve', 'jobArgs', 'run']) {
      const log = [];
      let walk = null;
      const at = (name, answer) => async (x) => {
        if (name !== 'jobArgs') log.push(`${name} ${x}`);
        if (name === step) walk.cancel();
        return answer;
      };
      walk = T.ecuTreeWalkStart(
        'E46',
        { onProgress: () => step === 'onProgress' && walk.cancel() },
        {
          ...walkDeps,
          resolve: at('resolve', 'dme'),
          jobArgs: at('jobArgs', []),
          run: at('run', { sets: [{}] }),
        }
      );
      const out = await walk.done;
      assert.strictEqual(out.cancelled, true);
      const want = {
        onProgress: [],
        resolve: ['resolve d_0000'],
        jobArgs: ['resolve d_0000'],
        run: ['resolve d_0000', 'run dme'],
      };
      assert.deepStrictEqual(log, want[step], `cancelled in ${step}`);
    }
    ok('a cancelled walk sends nothing more');
  }

  // ---- reports from scripts that identify a module before its fault read ----
  {
    const ident = (target, sgbd) => ({
      target,
      variant: sgbd,
      job: 'IDENT',
      sets: [{ JOB_STATUS: 'OKAY', ID_BMW_NR: '7514586' }],
    });
    const fs = (target, sgbd, sets) => ({
      target,
      variant: sgbd,
      job: 'FS_LESEN',
      sets,
    });
    const rep = P.ipoProtocolReport([
      ident('d_motor', 'dme'),
      fs('d_motor', 'dme', [{ F_ORT_NR: 5 }]),
      ident('d_egs', 'egs'),
      { target: 'd_egs', job: 'FS_LESEN', error: 'ERROR_NO_ANSWER' },
      ident('d_abs', 'abs'),
      fs('d_abs', 'abs', [{ JOB_STATUS: 'ERROR_ECU_PARAMETER' }]),
    ]);
    assert.strictEqual(rep.kind, 'faults');
    assert.deepStrictEqual(
      rep.modules.map((m) => [m.sgbd, m.codes.length]),
      [['dme', 1]]
    );
    assert.deepStrictEqual(
      rep.silent.map((x) => [x.target, x.error]),
      [
        ['d_egs', 'ERROR_NO_ANSWER'],
        ['d_abs', 'ERROR_ECU_PARAMETER'],
      ]
    );
    ok('an identified module whose fault read failed is not a clean one');

    const both = P.ipoProtocolReport([
      fs('d_motor', 'dme', [{ F_ORT_NR: 5 }]),
      { target: 'd_motor', job: 'IS_LESEN', error: 'ERROR_NO_ANSWER' },
      { target: 'dme', job: 'FS_LESEN', error: 'ERROR_NO_ANSWER' },
    ]);
    assert.strictEqual(both.modules.length, 1);
    assert.deepStrictEqual(both.silent, []);
    ok('a module that answered is not also listed as silent');
  }

  // ---- the tree screen, left during its scan ----
  await treeScreen();

  console.log(`test_tree_scan: ${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
