#!/usr/bin/env node
// The test module and control unit windows: closing, live frames, confirms and answers.

const assert = require('assert');
const { loadClassic } = require('./lib/load_classic.js');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

/**
 * A stand-in element that keeps one child per selector.
 * @returns {object}
 */
function el() {
  const kids = new Map();
  return {
    innerHTML: '',
    textContent: '',
    isConnected: true,
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    focus() {},
    querySelector(sel) {
      if (!kids.has(sel)) kids.set(sel, el());
      return kids.get(sel);
    },
    querySelectorAll(sel) {
      if (sel !== '.irabl-pick') return [];
      return [1, 2].map((n) => {
        const key = `pick${n}`;
        if (!kids.has(key)) kids.set(key, el());
        kids.get(key).dataset.pick = String(n);
        return kids.get(key);
      });
    },
  };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

global.window = global;
global.esc = String;
global.isWriteJob = (n) => !/^(STATUS|IDENT|FS_LESEN)/.test(n);
Object.assign(global, loadClassic('core/abl/'));
loadClassic('core/webshim/data-fetch.js');
const I = loadClassic('screens/ista/');

/** @type {object} the bottom bar's actions as last drawn */
let bar = {};
global.istaBottomBar = (id, actions) => {
  bar = actions || {};
};

const job = (id, name, next) => ({
  type: 'ecu_job',
  id,
  job: name,
  args: {},
  overrides: { '/x/Argument/ECUGroupOrVariant': 'ecu1' },
  next,
});
const message = (id, next, text, Quittierung = false, TIMEOUT = 0) => ({
  type: 'message',
  id,
  next,
  params: { txtParam: { en: text }, Quittierung, TIMEOUT },
});
const graph = (nodes) => ({
  identifier: 'T',
  entry: 'S',
  steps: { S: { entry: 1, nodes } },
});

/** A loop that sends `name`, shows a live frame, and ends on Continue. */
const loop = (name) =>
  graph([
    job(1, name, 2),
    message(2, 3, 'live'),
    { type: 'branch', id: 3, cond: 'out.Quit', cases: { true: 4, false: 1 } },
    job(4, 'DIAGNOSE_ENDE', 5),
    { type: 'end', id: 5 },
  ]);

/**
 * Open the window on a module with a pretend car.
 * @param {object} g - the graph
 * @param {object} [runner] - the car link; a pretend one when left out
 * @returns {object} {host, win, sent, done}
 */
function open(g, runner) {
  const host = el();
  const sent = [];
  const done = [];
  const win = I.istaAblWindow(host, {
    graph: g,
    runner: runner || {
      job: async (spec) => {
        sent.push(spec.job);
        return { sets: [{}] };
      },
    },
    onDone: (v, engine) => done.push([v, engine]),
  });
  return { host, win, sent, done };
}

async function main() {
  // ---- live frames ----
  {
    const w = open(loop('STATUS_X'));
    await wait(1100);
    assert.ok(w.sent.length >= 3, `read ${w.sent.length} times while live`);
    bar.continue();
    await wait(400);
    assert.strictEqual(w.done.length, 1, 'Continue did not end the loop');
    assert.strictEqual(w.sent.at(-1), 'DIAGNOSE_ENDE');
    ok('a live frame keeps reading until Continue');

    const c = open(loop('STEUERN_X'));
    await wait(800);
    assert.deepStrictEqual(c.sent, ['STEUERN_X'], 'a command repeated itself');
    bar.continue();
    await wait(20);
    assert.deepStrictEqual(c.sent, ['STEUERN_X', 'DIAGNOSE_ENDE']);
    ok('a loop that commands the car waits for Continue');
  }

  // ---- closing ends the module ----
  {
    const w = open(loop('STATUS_X'));
    await wait(100);
    w.win.close();
    const n = w.sent.length;
    await wait(700);
    assert.strictEqual(w.sent.length, n, 'a closed window kept reading');

    const left = open(loop('STATUS_X'));
    await wait(100);
    left.host.isConnected = false;
    const m = left.sent.length;
    await wait(700);
    assert.strictEqual(left.sent.length, m, 'a page left behind kept reading');

    const d = open(loop('STEUERN_X'));
    await wait(50);
    d.win.close();
    await wait(50);
    assert.deepStrictEqual(
      d.sent,
      ['STEUERN_X', 'DIAGNOSE_ENDE'],
      'closing must let the module end its activation'
    );

    const q = open(
      graph([
        message(1, 2, 'hello', true),
        {
          type: 'selection',
          id: 2,
          next: 3,
          params: { ButtonCount: 1, ButtonText1: 'go' },
        },
        job(3, 'STEUERN_X', 4),
        { type: 'end', id: 4 },
      ])
    );
    await wait(10);
    q.win.close();
    await wait(20);
    assert.deepStrictEqual(q.sent, [], 'a closed window answered for the user');
    ok('closing the window stops the module, but not its release job');
  }

  // ---- a typed value ----
  {
    const w = open(
      graph([
        { type: 'measurement', id: 1, params: { Unit1: 'V' }, next: 2 },
        { type: 'end', id: 2 },
      ])
    );
    await wait(10);
    const body = w.host.querySelector('.irabl-proc-b');
    const input = body.querySelector('.irabl-in');
    input.value = '0,5';
    input.oninput();
    body.querySelectorAll('.irabl-pick')[0].onclick();
    bar.continue();
    await wait(10);
    assert.strictEqual(w.done[0][1].vars.MessWert_v, 0.5);
    ok('a decimal comma is read as a decimal point');
  }

  // ---- the confirm and the clock ----
  {
    let answer = null;
    const calls = [];
    global.confirmDialog = () => new Promise((r) => (answer = r));
    global.api = async (url) => {
      calls.push(url);
      return { sets: [{}] };
    };
    const run = (runner) =>
      new AblEngine(graph([job(1, 'STEUERN_X', 2), { type: 'end', id: 2 }]), {
        job: runner.job,
        jobTimeoutMs: 50,
        ui: {},
      });
    const e1 = run(global.istaAblRunner(null, 'E46', null));
    const ran = e1.run();
    await wait(130);
    answer(true);
    await ran;
    assert.strictEqual(calls.length, 1);
    assert.ok(!e1.trace[0].timedOut, 'the open confirm ran out the clock');
    ok('a job does not time out while its confirm is open');

    // a job given up on is never sent later
    calls.length = 0;
    answer = null;
    global.webResolveVariant = () => wait(120).then(() => 'ecu1');
    const late = graph([
      {
        ...job(1, 'STEUERN_X', 2),
        overrides: {},
        group_path: ['Group', 'D_X'],
      },
      { type: 'end', id: 2 },
    ]);
    const e2 = new AblEngine(late, {
      job: global.istaAblRunner(null, 'E46', null).job,
      jobTimeoutMs: 40,
      ui: {},
    });
    await e2.run();
    assert.ok(e2.trace[0].timedOut);
    await wait(150);
    assert.strictEqual(answer, null, 'asked to confirm a job already given up');
    assert.deepStrictEqual(calls, []);
    ok('a job that timed out is not sent afterwards');
  }

  // ---- a library's commands ask first ----
  {
    const asks = [];
    const calls = [];
    let say = true;
    global.confirmDialog = async (o) => {
      asks.push(o.title);
      return say;
    };
    global.api = async (url) => {
      calls.push(url);
      return { sets: [{}] };
    };
    global.webResolveVariant = undefined;
    global.istaAblLoad = () =>
      graph([
        job(1, 'STEUERN_LIB', 2),
        job(2, 'STATUS_LIB', 3),
        { type: 'end', id: 3 },
      ]);
    const caller = () =>
      graph([
        {
          type: 'submodule',
          id: 1,
          ref: 'lib',
          module: { identifier: 'ABL-GEN-G6211_00002' },
          next: 2,
        },
        { type: 'end', id: 2 },
      ]);
    const real = () => global.istaAblRunner(null, 'E46', null);

    say = false;
    const no = open(caller(), real());
    await wait(30);
    assert.deepStrictEqual(asks, ['STEUERN_LIB commands ecu1']);
    assert.ok(
      !calls.some((u) => /STEUERN/.test(u)),
      'a declined library command was sent'
    );

    say = true;
    asks.length = calls.length = 0;
    const yes = open(caller(), real());
    await wait(30);
    assert.strictEqual(asks.length, 1);
    assert.strictEqual(calls.filter((u) => /STEUERN_LIB/.test(u)).length, 1);
    assert.ok(no.done.length && yes.done.length);
    ok('a library module sends a command only after its confirm');

    // ---- after closing ----
    const after = (tail) =>
      graph([job(1, 'STEUERN_A', 2), message(2, 3, 'running', true), ...tail]);
    say = true;
    asks.length = calls.length = 0;
    const d = open(
      after([
        job(3, 'STEUERN_B', 4),
        job(4, 'STATUS_X', 5),
        job(5, 'STEUERN_C', 6),
        { type: 'end', id: 6 },
      ]),
      real()
    );
    await wait(20);
    assert.strictEqual(calls.length, 1);
    say = false;
    d.win.close();
    await wait(30);
    assert.deepStrictEqual(asks, [
      'STEUERN_A commands ecu1',
      'STEUERN_B commands ecu1',
    ]);
    assert.strictEqual(calls.length, 1, 'a closed module went on after a no');
    ok('a closed module ends when its next command is declined');

    say = true;
    asks.length = calls.length = 0;
    const many = open(
      after([
        job(3, 'STEUERN_B', 4),
        job(4, 'STATUS_X', 3),
        { type: 'end', id: 5 },
      ]),
      real()
    );
    await wait(20);
    many.win.close();
    await wait(100);
    const sent = calls.length - 1;
    assert.ok(sent > 0 && sent <= 20, `sent ${sent} jobs after closing`);
    assert.strictEqual(
      asks.length,
      calls.filter((u) => /STEUERN/.test(u)).length,
      'a command went out without its confirm'
    );
    ok('a closed module sends at most 20 more jobs, each command confirmed');
  }

  // ---- libraries and sleeps ----
  {
    const r = global.istaAblRunner(null, 'E46', null);
    const list = await r.native.submodule({
      identifier: 'ABL-GEN-GISTA_FSLISTE1',
      seed: {},
    });
    assert.strictEqual(list.Status_Fehlerspeicher_v, 0);
    assert.strictEqual(
      await r.native.submodule({ identifier: 'ABL-GEN-G6211_00002', seed: {} }),
      null,
      'the fault list stood in for a self-test library'
    );
    const t0 = Date.now();
    await r.sleep(60);
    assert.ok(Date.now() - t0 >= 55);
    ok('only the fault-list library is stood in for, and sleeps wait');
  }

  // ---- clearing one module ----
  {
    global.document = { createElement: el };
    const said = [];
    let got = null;
    global.toast = (t) => said.push(t);
    global.istaNewestScan = () => ({ report: {} });
    global.istaFaultRows = () => [
      { sgbd: 'ecu1', raw: { n: 1 } },
      { sgbd: 'ecu2', raw: { n: 2 } },
    ];
    global.clearModule = async (f) => {
      got = f;
      const st = f.row.querySelector('.quick-status');
      st.querySelector('.quick-clear-fail').textContent = '';
      st.querySelector('.quick-clear-fail').textContent = 'clear failed';
    };
    await global.istaClearPicked({ sgbd: 'ecu1', module: 'DME' });
    assert.strictEqual(got.ecu.label, 'DME', 'the confirm names no module');
    assert.deepStrictEqual(got.codes, [{ n: 1 }]);
    assert.deepStrictEqual(said, ['DME: clear failed']);
    ok('clearing one module names it and says how it went');
  }

  // ---- the control unit window ----
  {
    const over = el();
    const tabs = ['ident', 'scan', 'trigger'].map((t) => {
      const b = el();
      b.dataset.t = t;
      return b;
    });
    const groups = [el(), el()];
    const items = [el()];
    const btns = [el(), el(), el()];
    groups.forEach((g, i) => (g.dataset.g = String(i)));
    items[0].dataset.i = '0';
    btns.forEach((b, i) => (b.dataset.b = String(i)));
    over.querySelectorAll = () => tabs;
    const host = over.querySelector('.irecu-host');
    host.querySelectorAll = (sel) =>
      sel === '[data-g]' && /data-g/.test(host.innerHTML)
        ? groups
        : sel === '[data-i]' && /data-i/.test(host.innerHTML)
          ? items
          : [];
    const act = over.querySelector('.irecu-actions');
    act.querySelectorAll = () => {
      btns.forEach((b) => (b.onclick = null));
      return btns.slice(0, (act.innerHTML.match(/data-b/g) || []).length);
    };
    global.openModal = () => ({ overlay: over, close() {} });
    let runs = 0;
    let reply = null;
    const one = (title) => ({ title, items: [{ title, job: 'STEUERN_X' }] });
    I.istaEcuWindow({
      slot: {},
      fn: { reads: [], acts: [one('Fan'), one('Pump')] },
      runJob: () => {
        runs++;
        return new Promise((r) => (reply = r));
      },
    });
    tabs[2].onclick();
    groups[0].onclick();
    items[0].onclick();
    const trigger = btns[0].onclick;
    trigger();
    trigger();
    await wait(5);
    assert.strictEqual(runs, 1, 'a double click triggered twice');
    assert.ok(!btns[0].onclick, 'the button stays live while it runs');
    tabs[1].onclick();
    reply({ sets: [{ FAN_ANSWER: 1 }] });
    await wait(5);
    assert.ok(!/FAN_ANSWER/.test(host.innerHTML), 'answer on another tab');
    ok('one trigger at a time, and its answer stays on its own tab');
  }
}

main().then(
  () => {
    console.log(`test_ista_module_window: ${passed} checks passed`);
    process.exit(0);
  },
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
