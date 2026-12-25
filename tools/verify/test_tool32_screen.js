#!/usr/bin/env node
// Checks Web32 shows and runs the last module and job picked, and stops with its screen.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { installDom, El } = require('./lib/small_dom.js');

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

const dom = installDom();
const sent = [];
const boxes = [];
/** Answers held until released, by request path. */
const held = new Map();
let remembered = null;
let confirmed = async () => true;
/**
 * Hold the answer to one request.
 * @param {string} url
 * @returns {() => void} release it
 */
const hold = (url) => {
  let release = null;
  held.set(url, new Promise((r) => (release = r)));
  return release;
};
Object.assign(global, {
  localStorage: {
    getItem: () => (remembered ? JSON.stringify(remembered) : null),
    setItem() {},
  },
  sessionStorage: { removeItem() {} },
  isWriteJob: (n) => /SCHREIBEN|STEUERN/.test(n),
  confirmActuators: () => true,
  confirmDialog: () => confirmed(),
  flatResults: (sets) => sets.flatMap((s) => Object.entries(s)),
  makeListBox: () => {
    const e = new El('list');
    e.setItems = (items) => (e.items = items);
    e.setLoading = (text) => (e.loading = text);
    e.select = (k) => {
      if (!e.items.some((i) => i.key === k)) return false;
      e.onpick(k);
      return true;
    };
    boxes.push(e);
    return e;
  },
  fetch: async () => ({
    ok: true,
    json: async () => ({ lcm: 'E46', zke5: 'E46', dme: 'E46' }),
  }),
  api: async (url) => {
    const [, sgbd, kind, name] = /\/ecu\/([^/]+)\/(\w+)\/?([^?]*)/.exec(url);
    if (kind === 'run') sent.push(`${sgbd}/${name}`);
    if (held.has(url)) await held.get(url);
    if (kind === 'jobs')
      return {
        lcm: ['FS_LESEN', 'LICHT_SCHREIBEN'],
        zke5: ['FS_LESEN', 'FENSTER_LESEN'],
        dme: ['FS_LESEN', 'STATUS_UBATT'],
      }[sgbd];
    if (kind === 'results') return [`${sgbd}_${name}_WERT : value`];
    if (kind === 'run') return { sets: [{ FROM: `${sgbd}/${name}` }] };
    return { arguments: [{ ARG: `${sgbd}_ARG` }] };
  },
});
const file = '../../app/renderer/screens/tool32.js';
vm.runInThisContext(fs.readFileSync(path.join(__dirname, file), 'utf8'));
/* global showTool32 */

const last = (cls) =>
  dom.made.filter((e) => String(e.className).split(' ').includes(cls)).pop();
/** Open the screen. */
const open = async () => {
  dom.leave();
  boxes.length = 0;
  held.clear();
  setCrumbs();
  showTool32({ classic: true });
  await wait(2);
  sent.length = 0;
  return { sgbds: boxes[0], jobs: boxes[1] };
};
const names = (box) => box.items.map((i) => i.key);
const out = () => last('t32-out').innerHTML;

(async () => {
  await check('the last module picked keeps its job list', async () => {
    const { sgbds, jobs } = await open();
    const slow = hold('/api/ecu/lcm/jobs');
    const first = sgbds.onpick('lcm');
    await sgbds.onpick('zke5');
    slow();
    await first;
    assert.deepStrictEqual(names(jobs), ['FENSTER_LESEN', 'FS_LESEN']);
  });

  await check(
    'a slow failed module does not replace the job list',
    async () => {
      const { sgbds, jobs } = await open();
      held.set(
        '/api/ecu/lcm/jobs',
        wait(10).then(() => Promise.reject(new Error('cut off')))
      );
      const first = sgbds.onpick('lcm');
      await sgbds.onpick('zke5');
      await first;
      assert.ok(!/cut off/.test(jobs.loading), jobs.loading);
    }
  );

  await check('the last job picked keeps its results', async () => {
    const { sgbds, jobs } = await open();
    await sgbds.onpick('dme');
    const url = '/api/ecu/dme/run/FS_LESEN';
    await jobs.onpick('FS_LESEN');
    const slow = hold(url);
    const run = last('t32-run').onclick();
    await wait(2);
    await jobs.onpick('STATUS_UBATT');
    slow();
    await run;
    assert.match(out(), /dme_STATUS_UBATT_WERT/);
    assert.ok(!/dme\/FS_LESEN/.test(out()));
  });

  await check(
    'the same job name on another module is another pick',
    async () => {
      const { sgbds, jobs } = await open();
      await sgbds.onpick('lcm');
      const slow = hold('/api/ecu/lcm/results/FS_LESEN');
      const first = jobs.onpick('FS_LESEN');
      await wait(2);
      await sgbds.onpick('zke5');
      await jobs.onpick('FS_LESEN');
      slow();
      await first;
      assert.match(out(), /zke5_FS_LESEN_WERT/);
    }
  );

  await check(
    'a run result is not replaced by the declared results',
    async () => {
      const { sgbds, jobs } = await open();
      await sgbds.onpick('dme');
      const slow = hold('/api/ecu/dme/results/FS_LESEN');
      const pick = jobs.onpick('FS_LESEN');
      await last('t32-run').onclick();
      slow();
      await pick;
      assert.match(out(), /dme\/FS_LESEN/);
    }
  );

  await check('Run stays off until the new module has a job', async () => {
    const { sgbds, jobs } = await open();
    await sgbds.onpick('dme');
    await jobs.onpick('FS_LESEN');
    const slow = hold('/api/ecu/dme/run/FS_LESEN');
    const run = last('t32-run').onclick();
    await sgbds.onpick('zke5');
    slow();
    await run;
    assert.strictEqual(last('t32-run').disabled, true);
    assert.strictEqual(out(), '');
  });

  await check('a remembered job is not put on another module', async () => {
    remembered = { sgbd: 'lcm', job: 'FS_LESEN', arg: '7' };
    const slow = hold('/api/ecu/lcm/jobs');
    dom.leave();
    boxes.length = 0;
    showTool32({ classic: true });
    await wait(2);
    remembered = null;
    await boxes[0].onpick('zke5');
    slow();
    await wait(2);
    assert.strictEqual(last('t32-arg').value, '');
    assert.strictEqual(last('t32-run').disabled, true);
  });

  await check(
    'a confirmed write goes only to the job it was asked for',
    async () => {
      const { sgbds, jobs } = await open();
      await sgbds.onpick('lcm');
      await jobs.onpick('LICHT_SCHREIBEN');
      let answer = null;
      confirmed = () => new Promise((r) => (answer = r));
      let run = last('t32-run').onclick();
      await wait(2);
      assert.deepStrictEqual(sent, [], 'nothing before the answer');
      answer(true);
      await run;
      assert.deepStrictEqual(sent, ['lcm/LICHT_SCHREIBEN']);
      run = last('t32-run').onclick();
      await wait(2);
      await sgbds.onpick('zke5');
      answer(true);
      await run;
      assert.strictEqual(sent.length, 1);
    }
  );

  await check('the repeat loop ends when the screen is left', async () => {
    const { sgbds, jobs } = await open();
    await sgbds.onpick('dme');
    await jobs.onpick('STATUS_UBATT');
    last('t32-check').checked = true;
    last('t32-repms').value = '100';
    await last('t32-run').onclick();
    await wait(260);
    assert.ok(sent.length >= 2, 'it repeats while shown');
    dom.leave();
    sent.length = 0;
    await wait(350);
    assert.deepStrictEqual(sent, []);
  });

  await check(
    'a loop ended by a new pick does not end the next loop',
    async () => {
      const { sgbds, jobs } = await open();
      await sgbds.onpick('dme');
      await jobs.onpick('STATUS_UBATT');
      last('t32-check').checked = true;
      last('t32-repms').value = '100';
      const slow = hold('/api/ecu/dme/run/STATUS_UBATT');
      await last('t32-run').onclick();
      await jobs.onpick('FS_LESEN');
      await last('t32-run').onclick();
      slow();
      await wait(350);
      assert.strictEqual(last('t32-run').textContent, 'Stop');
      assert.ok(sent.filter((s) => s === 'dme/FS_LESEN').length >= 2);
      dom.leave();
    }
  );

  console.log(`test_tool32_screen: ${passed} checks passed`);
  process.exit(failed ? 1 : 0);
})();
