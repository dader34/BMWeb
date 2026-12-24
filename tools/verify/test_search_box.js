#!/usr/bin/env node
// Checks the job search box acts on the query it shows.
const assert = require('assert');
const { installDom } = require('./lib/small_dom.js');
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

const dom = installDom();
const routes = [];
Object.assign(global, {
  location: { hash: '' },
  CHASSIS_TAG: {},
  routeSetJobSearch: (q) => routes.push(q),
  fetch: async () => ({
    ok: true,
    arrayBuffer: async () =>
      new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          modules: [
            { sgbd: 'dsc', label: 'DSC', code: 'DSC', chassis: ['E46'] },
            { sgbd: 'dme', label: 'DME', code: 'DME', chassis: ['E46'] },
          ],
          entries: [
            { t: 'k', i: 0, m: 'm_pump', n: 3, l: 'pump test' },
            { t: 'k', i: 1, m: 'm_lambda', n: 2, l: 'lambda values' },
          ],
        })
      ).buffer,
  }),
});
loadClassic('screens/search/');
/* global showJobSearch */
// make the first drawn row clickable
global.searchRenderResults = (host, res, onOpen) => {
  const g = res.groups[0];
  host.innerHTML = '';
  host.querySelector('.search-row').onclick = () =>
    onOpen(g.modules[0].hits[0], g.chassis);
};

(async () => {
  const box = async (q) => {
    dom.leave();
    location.hash = '';
    await showJobSearch(q);
    routes.length = 0;
    const input = dom.view.kids[0].querySelector('.lookup-input');
    input.value = q;
    return input;
  };
  const enter = (input) =>
    input.onkeydown({ key: 'Enter', preventDefault() {} });

  await check('Enter right after typing searches the typed query', async () => {
    const input = await box('pump');
    input.value = 'lambda';
    input.oninput();
    enter(input);
    assert.strictEqual(location.hash, '', 'no result of the old query opens');
    assert.deepStrictEqual(routes, ['lambda']);
    enter(input);
    assert.strictEqual(location.hash, '#car/E46/dme/m_lambda');
  });
  await check('Enter on drawn results opens the first', async () => {
    const input = await box('pump');
    enter(input);
    assert.strictEqual(location.hash, '#car/E46/dsc/m_pump');
  });
  await check('a query typed just before leaving is dropped', async () => {
    const input = await box('pump');
    input.value = 'lambda';
    input.oninput();
    dom.leave();
    await wait(180);
    assert.deepStrictEqual(routes, []);
  });

  console.log(`test_search_box: ${passed} checks passed`);
  process.exit(failed ? 1 : 0);
})();
