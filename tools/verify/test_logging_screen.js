#!/usr/bin/env node
// Checks the logging page starts, restarts, saves and leaves a run cleanly, and
// that replay shows only what was sampled.
const assert = require('assert');
const { installDom, El } = require('./lib/small_dom.js');
const { loadClassic } = require('./lib/load_classic.js');

let passed = 0;
let failed = 0;
/**
 * Run one check, so a failure does not hide the others.
 * @param {string} name
 * @param {() => any} fn
 * @returns {Promise<void>}
 */
const check = async (name, fn) => {
  try {
    await fn();
    passed++;
    if (process.env.V) console.log('  ok', name);
  } catch (e) {
    failed++;
    console.error(`  FAIL ${name}: ${e.message}`);
  }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (test, what) => {
  for (let i = 0; i < 400; i++) {
    if (test()) return;
    await wait(5);
  }
  assert.fail(`timed out: ${what}`);
};

const dom = installDom();
const store = {};
const kept = [];
const calls = [];
/** Answers a job; replaced per check. */
let answer = async () => ({});
let inFlight = 0;
let mostInFlight = 0;
let actionRows = 0;
/** Dropdowns by placeholder, with their change handler. */
const picks = {};
Object.assign(global, {
  normUnit: (u) => String(u == null ? '' : u).trim(),
  humanizeKey: (k) => k,
  isWriteJob: (n) => /SCHREIBEN|STEUERN/.test(n),
  dataSets: (s) => s || [],
  bmwSleep: (ms) => wait(ms),
  Settings: {
    get: (k, d) => (k in store ? store[k] : d),
    set: (k, v) => (store[k] = v),
  },
  localStorage: { getItem: () => null, setItem() {} },
  history: { replaceState() {} },
  requestAnimationFrame: (f) => setTimeout(f, 1),
  cancelAnimationFrame: clearTimeout,
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  flashHistory: { _append: async (e) => kept.push(e) },
  lookupDropdown: (name, options, value, change) => {
    picks[name] = change;
    return { el: new El(), set() {}, value: () => '', setOptions() {} };
  },
  api: async (url) => {
    if (url === '/api/chassis') return ['E46'];
    if (url.startsWith('/api/chassis/'))
      return {
        sections: [
          {
            name: 'Engine',
            ecus: [
              { code: 'MS45', label: 'MS45', sgbd: 'ms450ds0' },
              { code: 'MS43', label: 'MS43', sgbd: 'ms430ds0' },
            ],
          },
        ],
      };
    const job = /\/ecu\/([^/]+)\/run\/([^?]+)/.exec(url);
    calls.push(`${job[1]}/${job[2]}`);
    mostInFlight = Math.max(mostInFlight, ++inFlight);
    try {
      return { sets: [await answer(job[2])] };
    } finally {
      inFlight--;
    }
  },
});
// the wait after a reset is cut short
const realTimeout = global.setTimeout;
global.setTimeout = (f, ms, ...a) =>
  realTimeout(f, ms === 5500 ? 40 : ms, ...a);

loadClassic('screens/logging/');
/* global logMount, logUnmount, stopDataLogging, logLastSet, logReplayOpen,
   LOG_PACKET_JOB */
const live = () => require('vm').runInThisContext('_logRun');
// the action bar stops logging on every new row
global.setActions = () => {
  actionRows++;
  stopDataLogging();
};

/**
 * Open the page with these readings selected.
 * @param {Array<{sgbd: string, job: string, key: string}>} rows
 * @returns {Promise<El>} the Start button
 */
async function open(rows) {
  logUnmount();
  logLastSet('E46', {
    rows: rows.map((r) => ({ label: 'DME', group: null, ...r })),
    windowMs: 30000,
  });
  dom.view.innerHTML = '';
  const host = dom.view.appendChild(new El());
  await logMount(host, { fn() {} });
  kept.length = 0;
  calls.length = 0;
  mostInFlight = 0;
  return host.kids[0].querySelector('.log-bar').querySelector('.log-start');
}
const VOLTS = { sgbd: 'ms430ds0', job: 'STATUS_UBATT', key: 'UBATT' };
const PACKET = { sgbd: 'ms450ds0', job: LOG_PACKET_JOB, key: 'MW410C_WERT' };
const volts = async () => {
  await wait(4);
  return { UBATT: '13.8 V' };
};

(async () => {
  // ---- a run always reaches the History ----
  await check(
    'a paused run is saved once, also when the page is left',
    async () => {
      answer = volts;
      const start = await open([VOLTS]);
      start.click();
      await until(() => calls.length > 4, 'some rounds');
      start.click();
      await until(() => kept.length, 'the paused run');
      logUnmount();
      await wait(20);
      assert.strictEqual(kept.length, 1);
    }
  );

  await check('a run ended by the cable is saved once', async () => {
    const start = await open([VOLTS]);
    start.click();
    await until(() => calls.length > 4, 'some rounds');
    dom.fire('bmweb-cable', { detail: { connected: false } });
    await wait(30);
    assert.strictEqual(kept.length, 1, 'the run is in the History');
    assert.strictEqual(kept[0].operation, 'data-log');
    assert.strictEqual(kept[0].module, 'MS430DS0');
    assert.ok(kept[0].dataLog.series[0].t.length > 1);
    assert.strictEqual(
      sbLeft.textContent,
      'cable disconnected · logging stopped'
    );
    const sent = calls.length;
    logUnmount();
    await wait(30);
    assert.strictEqual(kept.length, 1);
    assert.strictEqual(calls.length, sent);
  });

  await check('a run ended by leaving is saved and sends no more', async () => {
    const start = await open([VOLTS]);
    start.click();
    await until(() => calls.length > 4, 'some rounds');
    logUnmount();
    sbLeft.textContent = 'elsewhere';
    const sent = calls.length;
    await wait(40);
    assert.strictEqual(calls.length, sent, 'no job after leaving');
    assert.strictEqual(sbLeft.textContent, 'elsewhere');
    assert.strictEqual(kept.length, 1, 'the run is in the History');
  });

  await check('a run that ends because every job failed is saved', async () => {
    const start = await open([VOLTS]);
    let good = 4;
    answer = async () => {
      if (!good--) throw new Error('no answer');
      return volts();
    };
    start.click();
    await until(() => /Logging stopped/.test(sbLeft.textContent), 'the stop');
    await wait(10);
    assert.strictEqual(kept.length, 1);
  });
  answer = volts;

  // ---- a second Start ----
  await check(
    'a second Start keeps one loop, one handler of each kind',
    async () => {
      const start = await open([VOLTS]);
      const cable = dom.heard('bmweb-cable');
      start.click();
      await until(() => calls.length > 3, 'some rounds');
      const { grid } = live();
      start.click();
      await until(() => kept.length, 'the paused run');
      start.click();
      await until(() => calls.length > 8, 'more rounds');
      assert.strictEqual(live().grid, grid);
      assert.strictEqual(dom.heard('resize'), 1, 'one resize handler');
      assert.strictEqual(dom.heard('bmweb-cable'), cable + 1);
      assert.strictEqual(mostInFlight, 1, 'one loop');
      let draws = 0;
      const draw = grid.draw;
      grid.draw = () => draws++;
      dom.fire('resize');
      assert.strictEqual(draws, 1);
      grid.draw = draw;
      logUnmount();
      assert.strictEqual(dom.heard('resize'), 0);
      assert.strictEqual(dom.heard('bmweb-cable'), cable);
    }
  );

  await check('rounds per second leaves the pause out', async () => {
    const start = await open([VOLTS]);
    start.click();
    await until(() => calls.length > 3, 'some rounds');
    const samples = live().store;
    start.click();
    await until(() => kept.length, 'the paused run');
    await wait(400);
    start.click();
    const sent = calls.length;
    await until(() => calls.length > sent + 4, 'more rounds');
    // a round takes some 15 ms; the pause would bring it under 25 a second
    assert.ok(
      samples.rateFor('ms430ds0') > 25,
      `${samples.rateFor('ms430ds0')} a second`
    );
    logUnmount();
  });

  await check(
    'a late failure of the last run leaves the new one alone',
    async () => {
      let releases = 0;
      let silent = true;
      global.logComfortValueFor = () => ({ id: 0x410c, mul: 1, add: 0 });
      global.ms45LiveTuneSender = () => async (data) => {
        if (data[0] === 0x2c && data.length === 3) {
          // the first clear belongs to the definition
          if (++releases === 2) await wait(60);
          return [0x6c, 0xf0];
        }
        if (data[0] === 0x2c) return [0x6c, 0xf0];
        await wait(4);
        return silent ? null : [0x61, 0xf0, 0x01, 0x00];
      };
      const start = await open([PACKET]);
      start.click();
      await until(() => releases === 2, 'the release');
      silent = false;
      start.click();
      await wait(120);
      assert.ok(live().sched.running);
      assert.strictEqual(sbLeft.textContent, 'logging');
      assert.strictEqual(start.textContent, 'Pause');
      logUnmount();
      await wait(20);
      assert.strictEqual(kept.length, 1);
    }
  );

  // ---- the reset record ----
  let uptime = 100;
  let records = 0;
  global.ms45ReadResetRecord = async () => {
    records++;
    return null;
  };
  const UPTIME = { sgbd: 'ms450ds0', job: 'STATUS_ZEIT', key: 'BETRIEBSZEIT' };
  /** Run until the running time falls back. */
  const reset = async () => {
    uptime = 100;
    answer = async () => {
      await wait(4);
      return { BETRIEBSZEIT: (uptime += 0.01) };
    };
    const start = await open([UPTIME]);
    records = 0;
    start.click();
    await until(() => calls.length > 3, 'some rounds');
    uptime = 0;
    await until(
      () => /keeping the moment/.test(sbLeft.textContent),
      'the reset'
    );
  };
  await check('a reset seen on the page reads the record', async () => {
    await reset();
    await until(() => kept.length, 'the moment');
    assert.strictEqual(records, 1);
    assert.match(kept[0].details, /^DME reset at/);
  });
  await check('a reset seen just before leaving reads no record', async () => {
    await reset();
    logUnmount();
    sbLeft.textContent = 'elsewhere';
    await wait(90);
    assert.strictEqual(records, 0);
    assert.strictEqual(sbLeft.textContent, 'elsewhere');
    assert.ok(kept.some((e) => /^DME reset at/.test(e.details)));
  });

  await check(
    'a run failing while the page is left paints nothing',
    async () => {
      let releasing = false;
      let asked = false;
      global.ms45LiveTuneSender = () => async (data) => {
        if (data[0] !== 0x2c) {
          asked = true;
          return null;
        }
        if (asked) {
          releasing = true;
          await wait(60);
        }
        return [0x6c, 0xf0];
      };
      require('vm').runInThisContext('logPacket.send = null');
      const start = await open([PACKET]);
      start.click();
      await until(() => releasing, 'the release');
      logUnmount();
      sbLeft.textContent = 'elsewhere';
      const rows = actionRows;
      await wait(90);
      assert.strictEqual(sbLeft.textContent, 'elsewhere');
      assert.strictEqual(actionRows, rows);
    }
  );

  // ---- replay ----
  const log = {
    from: 0,
    to: 300,
    series: [
      {
        label: 'Speed',
        unit: 'rpm',
        sgbd: 'a',
        job: 'A',
        key: 'N',
        t: [0, 200],
        v: [800, 900],
      },
      {
        label: 'Load',
        unit: '%',
        sgbd: 'a',
        job: 'B',
        key: 'L',
        t: [100, 300],
        v: [20, 0],
      },
    ],
  };
  const host = dom.view.appendChild(new El());
  // the page parses the channel list out of its HTML
  const legend = Object.assign(new El(), {
    querySelectorAll: () => log.series.map(() => new El()),
  });
  const find = host.querySelector.bind(host);
  host.querySelector = (s) => (s === '.log-replay-legend' ? legend : find(s));
  const press = (mode) => {
    const b = new El();
    b.dataset.mode = mode;
    b.closest = () => b;
    host.querySelector('.log-replay-modes').onclick({ target: b });
  };
  let match = { x: -1, y: -1 };
  let remembered = {};
  Object.assign(global, {
    logTracerReady: () => ({ def: {} }),
    logTracerTables: () => [{ item: { title: 'KF' }, label: 'KF' }],
    logTracerDecode: () => ({
      rows: 2,
      cols: 2,
      x: { title: 'Engine speed', units: 'rpm' },
      y: { title: 'Load', units: '%' },
      offset: 1,
    }),
    logTracerMatch: () => match,
    logTracerRemembered: () => remembered,
    logTracerBins: () => null,
    logTracerRender() {},
  });
  const view = logReplayOpen(host, log);

  await check('the Raw table is blank where nothing was sampled', () => {
    press('raw');
    const html = host.querySelector('.log-replay-raw').innerHTML;
    const cells = [...html.matchAll(/<tr data-t="(\d+)">(.*?)<\/tr>/g)].map(
      (m) => [
        Number(m[1]),
        ...[...m[2].matchAll(/<td>(.*?)<\/td>/g)].slice(1).map((c) => c[1]),
      ]
    );
    assert.deepStrictEqual(cells, [
      [0, '800.0', ''],
      [100, '', '20.0'],
      [200, '900.0', ''],
      [300, '', '0.000'],
    ]);
  });

  await check('the Map view names the axes no reading matched', () => {
    press('map');
    const note = host.querySelector('.log-replay-map-note');
    picks['Table…']('0');
    assert.strictEqual(note.hidden, false);
    assert.strictEqual(
      note.textContent,
      'No logged reading matched the across (Engine speed) and down (Load) axis: pick one.'
    );
    match = { x: 0, y: -1 };
    picks['Table…']('0');
    assert.match(note.textContent, /matched the down \(Load\) axis/);
    remembered = { y: 'L' };
    picks['Table…']('0');
    assert.strictEqual(note.hidden, true, 'a remembered pick fills the axis');
  });
  view.close();

  logUnmount();
  console.log(`test_logging_screen: ${passed} checks passed`);
  process.exit(failed ? 1 : 0);
})();
