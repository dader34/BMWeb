#!/usr/bin/env node
// A data file that failed to load is asked for again later, not kept as "no data".
import assert from 'node:assert';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const R = path.join(HERE, '..', '..', 'app', 'renderer');
const { loadClassic } = createRequire(import.meta.url)('./lib/load_classic.js');

let passed = 0;
const ok = (m) => {
  passed++;
  if (process.env.V) console.log('  ok', m);
};

// a clock the test moves
let now = 1000000;
Date.now = () => now;
const later = () => (now += 60000);

/** @type {string[]} files asked for */
const asked = [];
/** @type {boolean} whether the pretend network answers */
let online = false;
/** @type {Object<string, *>} what each file holds, by the end of its path */
const files = {};
globalThis.hfFetchFirst = async (rel, opts) => {
  asked.push(rel);
  if (!online) return null;
  const name = Object.keys(files).find((k) => rel.endsWith(k));
  if (!name) return null;
  if (opts && opts.as === 'response')
    return {
      ok: true,
      headers: new Headers(),
      json: async () => files[name],
      arrayBuffer: async () => new ArrayBuffer(0),
    };
  return files[name];
};
const count = (part) => asked.filter((a) => a.includes(part)).length;

/**
 * Check a loader gives nothing while offline, holds that briefly, then loads.
 * @param {string} what - for messages
 * @param {string} part - part of the file's path
 * @param {() => Promise<*>} load
 * @param {(got: *) => boolean} empty - whether a result is "nothing"
 * @returns {Promise<void>}
 */
async function retried(what, part, load, empty) {
  online = false;
  later();
  const before = count(part);
  assert.ok(empty(await load()), `${what}: data while offline`);
  assert.ok(empty(await load()));
  assert.strictEqual(count(part), before + 1, `${what}: asked twice at once`);
  online = true;
  later();
  assert.ok(!empty(await load()), `${what}: the failure was kept`);
  const after = count(part);
  later();
  assert.ok(!empty(await load()));
  assert.strictEqual(count(part), after, `${what}: loaded data asked again`);
}
const none = (v) => v == null;
const blank = (v) => !v || !Object.keys(v).length;

// ---- ISTA ----
globalThis.window = globalThis;
globalThis.esc = String;
Object.assign(globalThis, loadClassic('core/abl/'));
const I = loadClassic('screens/ista/');
Object.assign(files, {
  'infotree/types.json': { 1: 'Repair' },
  'infotree/E46.json.gz': { trees: {}, docs: [] },
  'search/E46.json.gz': { docs: [] },
  'search/terms.json.gz': { PUMP: ['PUMPE'] },
  'faultcodes/ms450ds0.json': { 1: [1, 1] },
  'testplan/E46.json.gz': { faults: {} },
  'xaml/FaultView.json': { root: {} },
  'xaml/strings.en-GB.json': { a: 'b' },
});
await retried(
  'type names',
  'infotree/types',
  () => istaInfoTypeLabels(),
  blank
);
await retried('info tree', 'infotree/E46', () => istaInfoTreeLoad('E46'), none);
await retried('search index', 'search/E46', () => istaSearchLoad('E46'), none);
await retried('synonyms', 'search/terms', () => istaSearchSynonyms(), blank);
await retried(
  'fault codes',
  'faultcodes/',
  () => istaFaultCodes('MS450DS0'),
  none
);
await retried('plan links', 'testplan/', () => istaTestPlanData('E46'), none);
await retried(
  'layout',
  'xaml/FaultView',
  () => istaXamlLoad('FaultView'),
  none
);
await retried('strings', 'xaml/strings', () => istaXamlStrings(), none);
ok('ISTA files that failed to load are asked for again');

{
  // two callers at once share one load
  online = true;
  later();
  const n = count('faultcodes/');
  const [a, b] = await Promise.all([
    istaFaultCodes('x1'),
    istaFaultCodes('x1'),
  ]);
  assert.strictEqual(a, null);
  assert.strictEqual(b, null);
  assert.strictEqual(count('faultcodes/'), n + 1);
  // a table that does not exist is not asked for on every row
  await istaFaultCodes('x1');
  assert.strictEqual(count('faultcodes/'), n + 1);
  ok('a missing file is asked for once at a time, and not on every use');
}

{
  // the vehicle picker's three files
  let have = false;
  let reads = 0;
  globalThis.techDataFetchJson = async (name) => {
    reads++;
    if (!have) return name === 'roots.json' ? {} : null;
    return name === 'typekeys.json' ? { AB12: {} } : {};
  };
  assert.strictEqual(await I.istaBasicLoad(), null);
  have = true;
  assert.ok(await I.istaBasicLoad(), 'the failed load was kept');
  const n = reads;
  await I.istaBasicLoad();
  assert.strictEqual(reads, n);
  ok('the vehicle picker loads its files again after a failure');
}

// ---- parts catalogue ----
{
  globalThis.fflate = {
    unzipSync: () => ({
      'tree.json': new TextEncoder().encode('{"maingroups":[],"variants":[]}'),
    }),
  };
  const etk = await import(path.join(R, 'screens', 'etk', 'data.mjs'));
  Object.assign(files, {
    'E46.hs.json.gz': { bt: {} },
    'E46.etk': true,
    'E46.lines.json.gz': { ln: {} },
    'thumbs.json': { E46_Lim: 'a.jpg' },
  });
  await retried('callouts', 'E46.hs', () => etk.loadEtkHotspots('e46'), none);
  await retried('photos', 'thumbs.json', () => etk.loadEtkThumbs(), blank);

  // a catalogue opened while the line file failed gets it later
  later();
  const lines = files['E46.lines.json.gz'];
  delete files['E46.lines.json.gz'];
  const first = await etk.loadEtk('E46');
  assert.ok(!first.hasLines);
  files['E46.lines.json.gz'] = lines;
  later();
  const again = await etk.loadEtk('E46');
  assert.strictEqual(again, first, 'the archive itself is loaded once');
  assert.strictEqual(again.hasLines, true, 'the line file was never retried');
  assert.strictEqual(count('E46.etk'), 1);
  const n = count('E46.lines');
  later();
  await etk.loadEtk('E46');
  assert.strictEqual(count('E46.lines'), n, 'merged lines asked for again');
  ok('the parts catalogue retries its optional files');
}

console.log(`test_load_retry: ${passed} checks passed`);
process.exit(0);
