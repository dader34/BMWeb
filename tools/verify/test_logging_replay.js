#!/usr/bin/env node
// The logging replay helpers: snapshots, history, value lookup, scales, CSV.
const assert = require('assert');
const path = require('path');

const S = require(
  path.join(__dirname, '../../app/renderer/screens/logging/store.js')
);
global.logCsvHeads = S.logCsvHeads;
const R = require(
  path.join(__dirname, '../../app/renderer/screens/logging/replay.js')
);

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};

(async () => {
  const ring = (t, v, unit) => ({ t, v, unit });
  const store = {
    series: new Map([
      ['a', ring([1000, 1100, 1200, 1300], [1, 2, 3, 4], 'V')],
      ['b', ring([1050, 1250], [0.4, 0.9], 'V')],
      ['c', ring([1100, 1300], [800, 800], 'rpm')],
      ['d', ring([10, 20], [5, 6], '')], // sampled before this run
      ['e', ring([1100], [7], '')], // declared in the store, not in its names
    ]),
    meta: new Map(
      ['a', 'b', 'c', 'd'].map((k) => [
        k,
        { sgbd: 'ms450ds0', job: '@VALUES', key: k, label: `Reading ${k}` },
      ])
    ),
  };
  const log = R.logSnapshot(store, 1050, 1300);
  assert.deepStrictEqual(
    log.series.map((s) => s.label),
    ['Reading a', 'Reading b', 'Reading c']
  );
  assert.deepStrictEqual(log.series[0].t, [1100, 1200, 1300]);
  assert.deepStrictEqual(log.series[0].v, [2, 3, 4]);
  assert.strictEqual(log.series[0].unit, 'V');
  assert.strictEqual(log.from, 1050);
  assert.strictEqual(log.to, 1300);
  assert.strictEqual(R.logSnapshot(store, 5000, 6000), null);
  ok('a snapshot is the samples of that stretch, by reading, or nothing');

  const kept = [];
  global.flashHistory = { _append: async (e) => kept.push(e) };
  const entry = await R.logSaveToHistory(log, {
    chassis: 'E46',
    module: 'MS450DS0',
  });
  assert.strictEqual(kept.length, 1);
  assert.strictEqual(entry.operation, R.LOG_HISTORY_OPERATION);
  assert.strictEqual(entry.started, 1050);
  assert.strictEqual(entry.seconds, 0.3);
  assert.strictEqual(entry.dataLog, log);
  assert.match(
    entry.details,
    /^3 readings at 6\.7\/s: Reading a, Reading b, Reading c$/
  );
  assert.strictEqual(await R.logSaveToHistory(null), null);
  ok('saving writes one History entry carrying the run and what is in it');

  const cut = R.logSnapshot(store, 1050, 1300);
  const reset = await R.logSaveToHistory(cut, { chassis: 'E46', reset: 1200 });
  assert.deepStrictEqual(cut.marks, [{ t: 1200, label: 'DME reset' }]);
  assert.match(
    reset.details,
    /^DME reset at .*, 0 s before and 0 s after · 3 readings/
  );
  ok('a run cut around a reset carries the mark and says so');

  // the black box: the running time falling back is a reset, once
  const uptime = ring([], []);
  const box = {
    series: new Map([['u', uptime]]),
    meta: new Map([['u', { label: 'Time since start' }]]),
  };
  const resets = [];
  const watch = R.logResetWatch(box, (at) => resets.push(at));
  const feed = (t, v) => {
    uptime.t.push(t);
    uptime.v.push(v);
    watch();
  };
  feed(1000, 104.7);
  feed(1200, 104.9);
  assert.deepStrictEqual(resets, []);
  feed(2400, 0.9); // restarted 0.9 s before this sample
  assert.deepStrictEqual(resets, [1500]);
  feed(2600, 1.1);
  feed(2800, 0.2); // a wobble of the counter within the same restart: ignored
  assert.deepStrictEqual(resets, [1500]);
  feed(20000, 18.4);
  feed(20200, 0.1);
  assert.deepStrictEqual(resets, [1500, 20100]);
  ok('the black box reports a reset once per restart, at the restart time');

  // a full ring drops one sample per push, so its length stays the same
  {
    const ring = { t: [1000, 1200, 1400], v: [50, 50.2, 50.4] };
    const full = {
      series: new Map([['u', ring]]),
      meta: new Map([['u', { label: 'Time since start' }]]),
    };
    const got = [];
    const check = R.logResetWatch(full, (at) => got.push(at));
    check();
    const push = (t, v) => {
      ring.t.shift();
      ring.v.shift();
      ring.t.push(t);
      ring.v.push(v);
      check();
    };
    push(1600, 50.6);
    push(2800, 0.2);
    assert.deepStrictEqual(got, [2600]);
    ok('the black box still sees a reset once the ring is full');
  }

  // the engine restarted while logging was paused
  {
    const ring = { t: [1000, 1200], v: [300, 300.2] };
    const paused = {
      series: new Map([['u', ring]]),
      meta: new Map([['u', { label: 'Time since start' }]]),
    };
    const got = [];
    let runFrom = 0;
    const check = R.logResetWatch(
      paused,
      (at) => got.push(at),
      () => runFrom
    );
    check();
    runFrom = 60000;
    ring.t.push(60200);
    ring.v.push(12);
    check();
    assert.deepStrictEqual(got, []);
    ring.t.push(60400);
    ring.v.push(0.1);
    check();
    assert.deepStrictEqual(got, [60300]);
    ok('a drop across a pause is not a reset; one within the run is');
  }

  const a = log.series[0];
  assert.strictEqual(R.logReplayValueAt(a, 1100), 2);
  assert.strictEqual(R.logReplayValueAt(a, 1199), 2);
  assert.strictEqual(R.logReplayValueAt(a, 1200), 3);
  assert.strictEqual(R.logReplayValueAt(a, 9999), 4);
  assert.strictEqual(R.logReplayValueAt(a, 0), 2);
  assert.strictEqual(R.logReplayValueAt({ t: [], v: [] }, 5), null);
  ok('the value at a time is the latest sample at or before it');

  const sc = R.logReplayScales(log.series);
  assert.deepStrictEqual(sc[0], sc[1], 'the two voltages share a scale');
  assert.ok(sc[0].lo < 0.4 && sc[0].hi > 4);
  assert.ok(sc[2].lo < 800 && sc[2].hi > 800, 'a flat reading has a band');
  assert.notDeepStrictEqual(sc[2], sc[0]);
  ok('one scale a unit, and a band even for a reading that never moved');

  assert.strictEqual(R.logReplayClock(0), '00:00.0');
  assert.strictEqual(R.logReplayClock(61250), '01:01.3');
  const csv = R.logReplayCsv(log).trim().split('\r\n');
  assert.strictEqual(
    csv[0],
    'time,seconds,"Reading a [V]","Reading b [V]","Reading c [rpm]"'
  );
  assert.strictEqual(csv.length, 1 + 5); // 1050, 1100, 1200, 1250, 1300
  assert.ok(csv[1].endsWith(',0.000,,0.4,'));
  assert.ok(csv[2].endsWith(',0.050,2,,800'));
  ok('the CSV is a row a sample time and a column a reading');

  // the same reading from two modules, and from two jobs of one module
  {
    const live = new S.LogStore();
    const key = 'STAT_DREHZAHL_WERT';
    const add = (sgbd, job, name, t, value) => {
      live.declare(sgbd, job, name, name === key ? 'Drehzahl' : 'Temperatur');
      live.ingest(sgbd, job, { [name]: value }, [name], t);
    };
    add('ms430ds0', 'STATUS_A', key, 1000, '800 rpm');
    add('gs20', 'STATUS_B', key, 1100, '640 rpm');
    add('gs20', 'STATUS_C', key, 1200, '641 rpm');
    add('gs20', 'STATUS_D', 'STAT_TEMP_WERT', 1300, '90');
    const want =
      'time,seconds,"ms430ds0 Drehzahl [rpm]",' +
      '"gs20 STATUS_B Drehzahl [rpm]","gs20 STATUS_C Drehzahl [rpm]",' +
      '"Temperatur"';
    const lines = (text) => text.trim().split('\r\n');
    const now = lines(S.logCsv(live));
    const later = lines(R.logReplayCsv(R.logSnapshot(live, 0, 9999)));
    assert.strictEqual(now[0], want);
    assert.deepStrictEqual(later, now);
    assert.ok(now[1].endsWith(',800,,,'));
    assert.ok(now[2].endsWith(',,640,,'));
    ok('readings that share a name get their module or job in the CSV');
  }

  assert.strictEqual(R.logReplaySampleAt(a, 1200), 3);
  assert.strictEqual(R.logReplaySampleAt(a, 1250), null);
  assert.strictEqual(R.logReplaySampleAt(a, 0), null);
  assert.strictEqual(R.logReplaySampleAt({ t: [], v: [] }, 1), null);
  {
    // two jobs in turn, 4000 rounds
    const turn = (job, at) => ({
      sgbd: 'x',
      job,
      t: Array.from({ length: 4000 }, (_, i) => i * 20 + at),
      v: [],
    });
    const both = [turn('A', 0), turn('B', 10)];
    const raw = R.logReplayRawTimes(both, 0, 1e6);
    assert.strictEqual(raw.stride, 6);
    assert.ok(raw.times.length <= 1500);
    for (const s of both) {
      const own = new Set(s.t);
      assert.ok(raw.times.filter((t) => own.has(t)).length > 600);
    }
    assert.deepStrictEqual(R.logReplayRawTimes(both, 0, 30), {
      times: [0, 10, 20, 30],
      stride: 1,
    });
  }
  ok('a sample is found only at its own time; a thinned table keeps each job');

  assert.deepStrictEqual(R.logReplayStats(a, 1100, 1250), {
    min: 2,
    max: 3,
    avg: 2.5,
    n: 2,
  });
  assert.strictEqual(R.logReplayStats(a, 5000, 6000), null);
  assert.deepStrictEqual(R.logReplayTicks(0, 6520, 6), [0, 2000, 4000, 6000]);
  assert.deepStrictEqual(R.logReplayTicks(5, 5, 4), [5]);
  ok(
    'the figures of a stretch are its own, and an axis is marked in round steps'
  );

  const chans = [
    { unit: 'rpm' },
    { unit: 'V' },
    { unit: '' },
    { unit: 'V' },
    { unit: '' },
    { unit: 'rpm' },
  ];
  assert.deepStrictEqual(
    R.logReplayPanes(
      chans,
      chans.map(() => true)
    ),
    [[0, 5], [1, 3], [2], [4]]
  );
  assert.deepStrictEqual(
    R.logReplayPanes(chans, [false, true, false, true, true, true]),
    [[1, 3], [4], [5]]
  );
  ok('Split gives a pane to each unit, and one each to channels without one');

  assert.deepStrictEqual(R.logReplayPalette(['#f4d35e', '#5ec8f4'], false), [
    '#f4d35e',
    '#5ec8f4',
  ]);
  const dark = R.logReplayPalette(['#f4d35e', '#5ec8f4', '#e0e0e0'], true);
  for (const c of dark) {
    const n = parseInt(c.slice(1), 16);
    const l =
      (Math.max(n >> 16, (n >> 8) & 255, n & 255) +
        Math.min(n >> 16, (n >> 8) & 255, n & 255)) /
      510;
    assert.ok(l <= 0.41, `${c} is still light`);
  }
  ok('a light page gets the traces darkened; a dark page keeps them');

  console.log(`\nlogging-replay: ${passed} checks passed`);
})().catch((e) => {
  console.error('\nFAILED:', e);
  process.exit(1);
});
