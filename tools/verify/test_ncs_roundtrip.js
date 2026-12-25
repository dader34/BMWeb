#!/usr/bin/env node
// Checks a trace written back unedited changes no byte of any shipped module, and the work files are never lost silently.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const R = (...p) => path.join(ROOT, 'app/renderer', ...p);

let n = 0;
const ok = (m) => {
  n++;
  console.log(`  ok    ${m}`);
};

const store = {
  held: new Map(),
  full: false,
  getItem(k) {
    return this.held.has(k) ? this.held.get(k) : null;
  },
  setItem(k, v) {
    if (this.full) throw new Error('QuotaExceededError');
    this.held.set(k, String(v));
  },
};
const page = { console, setTimeout, localStorage: store };
page.window = page;
vm.createContext(page);
const load = (rel) =>
  vm.runInContext(fs.readFileSync(R(rel), 'utf8'), page, { filename: rel });
page.CodingEncode = require(R('core/coding/encode.js'));
vm.runInContext('var module = undefined;', page);
for (const f of ['daten-read', 'functions', 'ncs-files'])
  load(`screens/coding/${f}.js`);
const E = page.CodingEncode;
const get = (name) => vm.runInContext(name, page);
const ncsTraceText = get('ncsTraceText');
const ncsManEdits = get('ncsManEdits');
const ncsParamName = get('ncsParamName');
const ncsParamHex = get('ncsParamHex');

// A raw value never takes the name of a parameter that means something else.
{
  const f = {
    name: 'F',
    word: 0,
    byte: 1,
    mask: 255,
    values: [
      ['wert_07', '01'],
      ['aktiv', '02'],
    ],
  };
  const name = ncsParamName(f, '07');
  assert.notStrictEqual(name, 'wert_07');
  assert.strictEqual(ncsParamHex(f, name), '07');
  assert.strictEqual(ncsParamHex(f, 'wert_07'), '01');
  assert.strictEqual(ncsParamName(f, '09'), 'wert_09');
  assert.strictEqual(ncsParamHex(f, 'wert_09'), '09');
  const image = { bytes: Uint8Array.from([7]), known: null, block: 0 };
  const fns = [f];
  const got = ncsManEdits(fns, image, ncsTraceText(fns, image).text);
  assert.strictEqual(got.edits.length, 0);
  ok(
    'a raw value that looks like a parameter name comes back as the same byte'
  );
  const wrong = ncsManEdits(fns, image, 'F\r\n\twert_0102\r\n');
  assert.strictEqual(wrong.edits.length, 0);
  assert.match(wrong.unknown[0], /no parameter/);
  ok('a raw value of the wrong width is not coded');
}

// A name stored in two places is left alone, whatever the file says for it.
{
  const row = (word) => ({
    name: 'TWICE',
    word,
    byte: 1,
    mask: 255,
    values: [
      ['an', '01'],
      ['aus', '02'],
    ],
  });
  const fns = [row(0), row(1)];
  const image = { bytes: Uint8Array.from([1, 2]), known: null, block: 0 };
  const same = ncsManEdits(fns, image, ncsTraceText(fns, image).text);
  assert.strictEqual(same.edits.length, 0);
  const edit = ncsManEdits(fns, image, 'TWICE\r\n\taus\r\n');
  assert.strictEqual(edit.edits.length, 0);
  assert.match(edit.unknown[0], /2 places/);
  ok('a function stored in two places is not coded from the file');
}

// Every shipped module and coding index, on two different contents.
const dir = R('data/daten');
if (!fs.existsSync(dir)) {
  console.log('  skip  coding data not on disk');
} else {
  let seed = 12345;
  const rnd = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 16) & 0xff;
  };
  let images = 0;
  let traced = 0;
  let clashes = 0;
  (async () => {
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const d = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      for (const [mn, entry] of Object.entries(d.modules || {}))
        for (const key of Object.keys(entry.chassis[d.chassis] || {})) {
          const ci = parseInt(key.slice(1, 3), 16);
          const fns = await page.moduleFunctions(
            d.chassis,
            mn,
            ci,
            null,
            entry
          );
          const size = new Map();
          for (const f of fns) {
            const b = f.block || 0;
            size.set(b, Math.max(size.get(b) || 0, f.word + (f.byte || 1)));
          }
          for (const [block, len] of size) {
            const mine = fns.filter((f) => (f.block || 0) === block);
            const contents = [Uint8Array.from({ length: len }, rnd)];
            // also each raw value that reads like one of the function's parameter names
            const named = new Uint8Array(contents[0]);
            for (const f of mine) {
              if (E.fieldProblem(f)) continue;
              const hit = (f.values || [])
                .map(([name]) => /^wert_([0-9a-f]+)$/i.exec(name))
                .find(
                  (m) =>
                    m &&
                    m[1].length === (f.byte || 1) * 2 &&
                    ncsParamHex(f, `wert_${m[1]}`) !== m[1].toLowerCase()
                );
              if (!hit) continue;
              try {
                E.encodeFieldHex(f, hit[1], named);
                clashes++;
              } catch {
                /* the value does not fit this function */
              }
            }
            contents.push(named);
            for (const bytes of contents) {
              const image = { bytes, known: null, block, route: 'blob' };
              const trace = ncsTraceText(fns, image);
              const got = ncsManEdits(fns, image, trace.text);
              const where = `${file} ${mn} ${key} block ${block}`;
              assert.strictEqual(
                got.edits.length,
                0,
                `${where}: ${JSON.stringify(got.changes.slice(0, 3))}`
              );
              assert.deepStrictEqual(
                Array.from(E.spliceEdits(bytes, got.edits)),
                Array.from(bytes),
                where
              );
              images++;
              traced += trace.count;
            }
          }
        }
    }
    ok(
      `${images} module images (${traced} traced functions, ${clashes} raw values named like a parameter) come back unchanged`
    );
    finish();
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

function finish() {
  // Work files the browser will not store stay for the visit, and the caller is told.
  const ncsFiles = get('ncsFiles');
  const ncsSaveFiles = get('ncsSaveFiles');
  let f = ncsFiles();
  f.man = 'OLD\r\n\taktiv\r\n';
  assert.strictEqual(ncsSaveFiles(f), true);
  store.full = true;
  f = ncsFiles();
  f.man = 'NEW\r\n\taktiv\r\n';
  assert.strictEqual(ncsSaveFiles(f), false);
  assert.strictEqual(ncsFiles().man, 'NEW\r\n\taktiv\r\n');
  ok('a file the browser will not store is reported and kept for the visit');
  store.full = false;
  f = ncsFiles();
  assert.strictEqual(ncsSaveFiles(f), true);
  assert.match(store.getItem('bmweb.ncs.files'), /NEW/);
  ok('and is stored once the browser takes it again');
  console.log(`\nOK: ${n} checks`);
}
if (!fs.existsSync(dir)) finish();
