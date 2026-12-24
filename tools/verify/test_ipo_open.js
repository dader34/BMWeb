#!/usr/bin/env node
// A module's script runs only while its screen shows: opening, leaving and moving on.

const assert = require('assert');
const { loadClassic } = require('./lib/load_classic.js');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the shell ----
const el = () => ({
  innerHTML: '',
  className: '',
  textContent: '',
  hidden: false,
  style: { setProperty() {}, removeProperty() {} },
  appendChild() {},
  querySelector: () => null,
  querySelectorAll: () => [],
});
let screenGen = 0;
let actions = [];
let boxes = 0;
Object.assign(global, {
  window: global,
  document: { createElement: el, documentElement: el() },
  view: el(),
  crumbsEl: el(),
  crumbs: [],
  sbLeft: { textContent: '' },
  esc: (s) => String(s == null ? '' : s),
  head: () => '',
  skeletonList: () => '',
  dispChassis: (id) => id,
  errorBlock: (m) => m,
  showChassis() {},
  backToModules: () => backs.push('modules'),
  lastScreen: null,
  setCrumbs: () => (screenGen += 1),
  screenOwner: () => {
    const g = screenGen;
    return () => g === screenGen;
  },
  setActions: (a) => (actions = a),
  Settings: { get: (k, d) => d },
  lang: () => 'orig',
  isWriteJob: () => false,
  dataSets: (sets) => sets || [],
  messageDialog: async () => {},
  progressDialog: () => {
    boxes += 1;
    return { update() {}, close: () => (boxes -= 1) };
  },
  bmwSleep: () => sleep(1),
});
const backs = [];
/** Another screen opens, as setCrumbs and its first writes do. */
const openOther = () => {
  setCrumbs();
  sbLeft.textContent = 'other screen';
  actions = 'other keys';
};

// ---- scripts ----
const S = (v) => ({ op: 'const', t: 's', v });
const F = { op: 'frame' };
const CALL = (name) => ({ op: 'call', name });
const job = (name, sgbd = '') => [
  F,
  S(sgbd),
  S(name),
  S(''),
  S(''),
  CALL('INPAapiJob'),
];
/** A script whose screen reads STATUS_LESEN again and again. */
const script = () => {
  const procs = {
    inpainit: [
      ...job('INFO'),
      ...job('IDENT'),
      F,
      { op: 'procref', kind: 65, n: 0 },
      CALL('setmenu'),
      F,
      { op: 'procref', kind: 64, n: 0 },
      { op: 'const', t: 'b', v: 1 },
      CALL('setscreen'),
    ],
    m_main: [
      { op: 'ITEM', nr: 1, label: 'Read' },
      F,
      S('Reading'),
      CALL('userboxopen'),
      ...job('FS_LESEN'),
      ...job('FS_LESEN_DETAIL'),
      { op: 'ITEM', nr: 10, label: 'Back' },
      F,
      CALL('exit'),
    ],
    s_main: job('STATUS_LESEN'),
    inpaexit: job('DIAGNOSE_ENDE'),
  };
  for (const name of Object.keys(procs))
    procs[name] = procs[name].map((t, i) => ({ ...t, at: i * 4 }));
  return { procs, byid: { 'menu:0': 'm_main', 'screen:0': 's_main' } };
};

// ---- the car and the site ----
/** Jobs sent, as "sgbd job". */
let sent = [];
/** Held answers by URL: the request waits for the promise. */
const held = new Map();
const hold = (url) => {
  let release;
  held.set(
    url,
    new Promise((r) => {
      release = () => {
        held.delete(url);
        r();
      };
    })
  );
  return release;
};
/** URLs that fail. */
const broken = new Set();
global.api = async (url) => {
  const run = /^\/api\/ecu\/([^/]+)\/run\/([^?]+)/.exec(url);
  if (run) sent.push(`${run[1]} ${run[2]}`);
  if (held.has(url)) await held.get(url);
  if (broken.has(url)) throw new Error('offline');
  if (run) return { system: {}, sets: [{ JOB_STATUS: 'OKAY' }] };
  if (/\/ipoexec$/.test(url)) return script();
  if (/\/jobs$/.test(url)) return ['INFO'];
  if (/^\/api\/chassis\//.test(url))
    return {
      sections: [
        {
          name: 'Engine',
          ecus: [{ sgbd: 'ms450ds0', label: 'Engine', group: 'D_MOTOR' }],
        },
      ],
    };
  return null;
};
const files = {
  'api/ecu-index.json': { ms430ds0: 'x', ms450ds0: 'x' },
  'data/groups/variants-by-group.json': { d_motor: ['ms430ds0'] },
  'data/groups/index.json': { groups: ['d_motor'] },
};
const fetched = [];
global.fetch = async (url) => {
  fetched.push(url);
  if (broken.has(url)) throw new Error('offline');
  return { ok: true, json: async () => files[url] };
};

const { IpoVm, FeedHost } = loadClassic('core/ipovm/');
Object.assign(global, { IpoVm, FeedHost });
loadClassic('screens/module/ir.js');
loadClassic('screens/ipo-runtime/');
loadClassic('screens/module/ecu.js');
/* global ipoProgramOpen, irLiveExec, ipoLoadKnownSgbds, ipoVariantsByGroup,
   ipoHomeEcuFor, ipoPrintAvailable, ipoWireTarget, irResolveGroupVariant,
   showEcu, setCrumbs */

const count = (what) => sent.filter((s) => s === what).length;
const until = async (cond, what) => {
  for (let n = 0; n < 400 && !cond(); n++) await sleep(2);
  assert.ok(cond(), `timed out: ${what}`);
};
/** Open a module on a screen of its own. */
const open = (sgbd) => {
  setCrumbs();
  return ipoProgramOpen({ sgbd, label: sgbd }, el(), () => backs.push(sgbd));
};

(async () => {
  // ---- a refreshing screen ----
  await open('a');
  await until(() => count('a STATUS_LESEN') > 3, 'the screen refreshes');
  assert.ok(ipoPrintAvailable(), 'the open module can be printed');
  openOther();
  await sleep(10);
  const after = sent.length;
  await sleep(40);
  assert.strictEqual(sent.length, after, 'jobs sent after leaving');
  assert.strictEqual(sbLeft.textContent, 'other screen');
  assert.strictEqual(actions, 'other keys');
  assert.ok(!ipoPrintAvailable(), 'the module left is not printed');
  ok('leaving a refreshing screen stops its jobs and its drawing');

  // ---- left while the script starts ----
  sent = [];
  let release = hold('/api/ecu/b/run/INFO');
  let opening = open('b');
  await until(() => count('b INFO') === 1, 'the entry job');
  openOther();
  release();
  assert.strictEqual(await opening, true);
  await sleep(20);
  assert.deepStrictEqual(sent, ['b INFO'], 'nothing after the entry job');
  assert.deepStrictEqual(backs, [], 'the new screen is not navigated away');
  assert.strictEqual(actions, 'other keys');
  assert.strictEqual(sbLeft.textContent, 'other screen');
  ok('a module left while it starts ends there');

  // ---- a slow load, another module opened meanwhile ----
  sent = [];
  release = hold('/api/ecu/slow/ipoexec');
  opening = open('slow');
  await open('c');
  release();
  assert.strictEqual(await opening, true);
  const seen = count('c STATUS_LESEN');
  await until(() => count('c STATUS_LESEN') > seen + 3, 'c still refreshes');
  assert.ok(!sent.some((s) => s.startsWith('slow')), `sent: ${sent}`);
  ok('a slow open starts nothing and leaves the newer module running');

  // ---- a slow start, another module opened meanwhile ----
  sent = [];
  release = hold('/api/ecu/d/run/INFO');
  opening = open('d');
  await until(() => count('d INFO') === 1, 'the entry job of d');
  await open('e');
  release();
  await opening;
  await until(() => count('e STATUS_LESEN') > 3, 'e refreshes');
  assert.strictEqual(sent.filter((s) => s.startsWith('d')).length, 1);
  assert.ok(ipoPrintAvailable(), 'e is still the open module');
  assert.deepStrictEqual(backs, []);
  ok('a slow start gives way to the newer module');

  // ---- Back on the root menu ----
  sent = [];
  await actions.find((a) => a.kind === 'back').fn();
  await until(() => backs.length, 'back');
  assert.strictEqual(count('e DIAGNOSE_ENDE'), 1, 'the exit script ran');
  assert.deepStrictEqual(backs, ['e']);
  backs.length = 0;
  ok('Back runs the exit script once and leaves');

  // ---- left while the exit script runs ----
  await open('f');
  release = hold('/api/ecu/f/run/DIAGNOSE_ENDE');
  actions.find((a) => a.kind === 'back').fn();
  await until(() => count('f DIAGNOSE_ENDE') === 1, 'the exit job');
  openOther();
  release();
  await sleep(20);
  assert.deepStrictEqual(backs, [], 'the new screen stays');
  assert.strictEqual(actions, 'other keys');
  ok('a screen opened during the exit script is not navigated away');

  // ---- left with a progress window open ----
  sent = [];
  await open('g');
  release = hold('/api/ecu/g/run/FS_LESEN');
  actions.find((a) => a.label === 'Read').fn();
  await until(() => count('g FS_LESEN') === 1, 'the read');
  assert.strictEqual(boxes, 1, 'the progress window is open');
  openOther();
  release();
  await sleep(20);
  assert.strictEqual(count('g FS_LESEN_DETAIL'), 0, 'no job after leaving');
  assert.strictEqual(boxes, 0, 'the progress window is closed');
  ok('leaving mid key ends the key and closes its progress window');

  // ---- the group list fails to load, then loads ----
  global.webResolveVariant = async () => 'ms450ds0';
  const engine = { sgbd: 'ms430ds0', group: 'D_MOTOR' };
  broken.add('data/groups/index.json');
  await irResolveGroupVariant(engine);
  assert.strictEqual(engine.sgbd, 'ms430ds0');
  broken.delete('data/groups/index.json');
  await irResolveGroupVariant(engine);
  assert.strictEqual(engine.sgbd, 'ms450ds0');
  ok('a failed group list fetch is tried again on the next open');

  // ---- showEcu left while the car names the variant ----
  sent = [];
  let named;
  global.webResolveVariant = () => new Promise((r) => (named = r));
  const row = { sgbd: 'ms430ds0', code: 'DME', label: 'DME', group: 'D_MOTOR' };
  opening = showEcu('E46', 'Engine', { ...row });
  await until(() => named, 'the variant probe');
  openOther();
  named('ms450ds0');
  await opening;
  await sleep(20);
  assert.deepStrictEqual(sent, []);
  assert.strictEqual(sbLeft.textContent, 'other screen');
  ok('a module left while its variant is read never starts');

  // ---- showEcu left while its script loads, and there is none ----
  release = hold('/api/ecu/none/ipoexec');
  opening = showEcu('E46', 'Engine', { sgbd: 'none', code: '', label: 'None' });
  await sleep(5);
  openOther();
  broken.add('/api/ecu/none/ipoexec');
  release();
  await opening;
  assert.strictEqual(sbLeft.textContent, 'other screen');
  assert.strictEqual(actions, 'other keys');
  ok('a module without a script, left while loading, writes nothing');

  // ---- failed fetches are tried again ----
  broken.add('/api/ecu/retry/ipoexec');
  assert.strictEqual(await irLiveExec('retry'), null);
  broken.delete('/api/ecu/retry/ipoexec');
  assert.ok((await irLiveExec('retry')).procs, 'the script loads');
  assert.strictEqual(
    await irLiveExec('retry'),
    await irLiveExec('retry'),
    'a loaded script is kept'
  );
  ok('a failed script fetch is not kept');

  const twice = async (url, get) => {
    broken.add(url);
    const bad = await get();
    broken.delete(url);
    const good = await get();
    const n = fetched.length;
    await get();
    assert.strictEqual(fetched.length, n, `${url} is fetched once it loaded`);
    return [bad, good];
  };
  const probe = {};
  await twice('api/ecu-index.json', () => ipoLoadKnownSgbds(probe));
  assert.ok(probe._ipoKnownSgbds.has('ms450ds0'), 'the SGBD list loads');
  assert.deepStrictEqual(
    await twice('data/groups/variants-by-group.json', ipoVariantsByGroup),
    [null, files['data/groups/variants-by-group.json']]
  );
  ok('a failed SGBD or variant list fetch is not kept');

  // ---- a module opened from the home script ----
  global.webResolveVariant = async () => 'ms430ds0';
  const known = new Set(['ms430ds0', 'ms450ds0']);
  const home = { sgbd: 'bmweb_home', chassis: 'E46', _ipoKnownSgbds: known };
  const dme = await ipoHomeEcuFor(home, 'ms450ds0');
  assert.strictEqual(dme.sgbd, 'ms430ds0', 'the variant the car named');
  assert.strictEqual(dme._sgbdBase, 'ms450ds0');
  assert.strictEqual(dme._ipoKnownSgbds, known);
  const whole = await ipoHomeEcuFor(home, 'e46');
  assert.strictEqual(
    ipoWireTarget(whole, 'MS430DS0'),
    'ms430ds0',
    'a whole-car script reaches the module it names'
  );
  ok('the home script opens the module the car identified');

  // ---- a confirm after the script moved to another module ----
  const asked = [];
  const savedConfirm = global.confirmDialog;
  const savedLabel = global.irLabel;
  global.confirmDialog = async (o) => asked.push(o.title);
  global.irLabel = (t) => t;
  const moved = ipoMakeUi(
    { sgbd: 'bmweb_home', label: 'BMWeb' },
    el(),
    () => {}
  );
  const onDme = { ecu: { sgbd: 'ms430ds0', label: 'DME' } };
  await moved.confirmKey(onDme, { label: 'Pumpe' }, ['STEUERN_PUMPE'], []);
  await moved.confirmWrite(onDme, 'STEUERN_PUMPE', '', null);
  global.confirmDialog = savedConfirm;
  global.irLabel = savedLabel;
  assert.deepStrictEqual(asked, [
    'Pumpe on DME?',
    'Send STEUERN_PUMPE on DME?',
  ]);
  ok('a confirm names the module the script is on');

  console.log(`ipo-open: ${passed} checks passed`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
