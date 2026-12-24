#!/usr/bin/env node
// Checks the script runner picks the script by file, not drop order, and keeps
// it out of the shipped scripts.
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
installDom();
const shipped = { procs: { inpainit: ['shipped'] } };
/** The script the runtime was given. */
let started = null;
Object.assign(global, {
  sessionStorage: { getItem: () => null, setItem() {} },
  api: async () => shipped,
});
document.getElementById = () => new El();
loadClassic('core/ipofile/');
loadClassic('screens/module/ir.js');
loadClassic('screens/script-runner/');
/* global irLiveExec, irExecSgbd, scriptRunnerRead, scriptRunnerRun */
global.ipoProgramOpen = async (ecu) => {
  started = { sgbd: ecu.sgbd, exec: await irLiveExec(irExecSgbd(ecu)) };
  return true;
};

const file = (name, text = '') => ({
  name,
  arrayBuffer: async () => new TextEncoder().encode(text).buffer,
});
/** Read files in both orders; the answer must be the same. */
const read = async (...files) => {
  const shape = (r) => ({
    script: r.script && r.script.name,
    includes: Object.keys(r.includes).sort(),
    ignored: r.ignored.sort(),
  });
  const one = shape(await scriptRunnerRead(files));
  const two = shape(await scriptRunnerRead([...files].reverse()));
  assert.deepStrictEqual(two, one, 'the order does not matter');
  return one;
};

(async () => {
  await check('an .IPS is the script, its .SRC an include', async () => {
    assert.deepStrictEqual(
      await read(
        file('helper.src', 'x() {}'),
        file('main.ips', '#include "helper.src"\n#include "inpa.h"\n'),
        file('inpa.h'),
        file('notes.txt')
      ),
      {
        script: 'main.ips',
        includes: ['helper.src', 'inpa.h'],
        ignored: ['notes.txt'],
      }
    );
  });
  await check('of several .SRC, the one nothing includes', async () => {
    const r = await read(
      file('AAA.SRC', 'x() {}'),
      file('MS43.SRC', '#include "..\\\\INC\\\\aaa.src"\n')
    );
    assert.deepStrictEqual(r, {
      script: 'MS43.SRC',
      includes: ['AAA.SRC'],
      ignored: [],
    });
  });
  await check(
    'a compiled file goes first; a second one is reported',
    async () => {
      const r = await read(file('b.ipo'), file('a.IPO'), file('main.ips'));
      assert.deepStrictEqual(r, {
        script: 'a.IPO',
        includes: [],
        ignored: ['b.ipo', 'main.ips'],
      });
    }
  );
  await check('no script among the files', async () => {
    assert.strictEqual((await read(file('inpa.h'))).script, null);
  });

  await check("a user's script leaves the shipped one alone", async () => {
    const mine = { procs: { inpainit: ['mine'] } };
    await scriptRunnerRun({
      name: 'MS430DS0.IPO',
      stem: 'MS430DS0',
      built: { exec: mine },
      target: { sgbd: 'ms430ds0' },
    });
    assert.strictEqual(started.exec, mine, 'the runtime runs the user script');
    assert.strictEqual(started.sgbd, 'ms430ds0', 'under the module it drives');
    assert.strictEqual(await irLiveExec('ms430ds0'), shipped);
  });

  console.log(`test_script_runner: ${passed} checks passed`);
  process.exit(failed ? 1 : 0);
})();
