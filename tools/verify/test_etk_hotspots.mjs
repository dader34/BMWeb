#!/usr/bin/env node
// Checks the parts-diagram hotspot file shape, its join to parts rows, and the callouts.mjs helpers.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
import zlib from 'node:zlib';
const R = path.join(__dirname, '..', '..');

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};
const skip = (m) => console.log(`  SKIP  ${m}`);

// ---- the helpers ----
const { etkScaleHotspot, etkPosRowIndex, etkHotspotName } = await import(
  path.join(R, 'app/renderer/screens/etk/callouts.mjs')
);
assert.strictEqual(
  typeof etkScaleHotspot,
  'function',
  'callouts.js must define etkScaleHotspot'
);
assert.strictEqual(
  typeof etkPosRowIndex,
  'function',
  'callouts.js must define etkPosRowIndex'
);
ok('callouts.js loads as a classic script and defines its helpers');

// ---- 1a. file shape ----
/**
 * Assert one parsed hotspot file has the shape the viewer expects.
 * @param {object} data
 * @param {string} where - label for messages
 * @returns {number} rectangle count
 */
function checkShape(data, where) {
  assert.ok(data && typeof data === 'object', `${where}: parses to an object`);
  assert.strictEqual(data.v, 1, `${where}: format version is 1`);
  assert.ok(data.bt && typeof data.bt === 'object', `${where}: has a bt map`);
  let n = 0;
  for (const [btnr, rects] of Object.entries(data.bt)) {
    assert.ok(btnr.length > 0, `${where}: btnr keys are non-empty`);
    assert.ok(
      Array.isArray(rects) && rects.length > 0,
      `${where}: ${btnr} has a non-empty rectangle list`
    );
    for (const r of rects) {
      assert.ok(
        Array.isArray(r) && r.length === 5,
        `${where}: ${btnr} rectangle is [pos,x1,y1,x2,y2]`
      );
      assert.strictEqual(
        typeof r[0],
        'string',
        `${where}: ${btnr} pos is a string`
      );
      for (let i = 1; i < 5; i++) {
        assert.ok(
          Number.isInteger(r[i]),
          `${where}: ${btnr} coordinate ${i} is an integer (small file)`
        );
      }
      assert.ok(r[3] > r[1], `${where}: ${btnr} x2 > x1`);
      assert.ok(r[4] > r[2], `${where}: ${btnr} y2 > y1`);
      assert.ok(r[1] >= 0 && r[2] >= 0, `${where}: ${btnr} corners are >= 0`);
      n++;
    }
  }
  return n;
}

const fixture = {
  v: 1,
  bt: {
    '11_1151': [
      ['01', 998, 588, 1015, 609],
      ['02', 1000, 266, 1016, 287],
      ['03', 446, 405, 463, 426],
    ],
    // one pos with two rectangles
    '11_0100': [
      ['07', 10, 10, 30, 30],
      ['07', 90, 10, 110, 30],
    ],
  },
};
assert.strictEqual(checkShape(fixture, 'fixture'), 5, 'fixture has 5 rects');
ok('fixture matches the hotspot file contract (v, bt, integer ordered boxes)');

const gz = zlib.gzipSync(Buffer.from(JSON.stringify(fixture), 'utf8'), {
  level: 9,
});
const back = JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
assert.deepStrictEqual(back, fixture, 'gzip round-trip is lossless');
ok('the file gzips and gunzips back byte-for-byte');

// ---- 1b. pos join against generated data ----
const ETK_DIR = path.join(R, 'data', 'etk');
const hsFiles = fs.existsSync(ETK_DIR)
  ? fs.readdirSync(ETK_DIR).filter((f) => f.endsWith('.hs.json.gz'))
  : [];
if (!hsFiles.length) {
  skip('no data/etk/*.hs.json.gz generated -- run etk_import.py --hotspots');
} else {
  let checkedRects = 0;
  for (const f of hsFiles) {
    const data = JSON.parse(
      zlib.gunzipSync(fs.readFileSync(path.join(ETK_DIR, f))).toString('utf8')
    );
    checkedRects += checkShape(data, f);
  }
  ok(
    `${hsFiles.length} generated hotspot file(s) match the contract ` +
      `(${checkedRects.toLocaleString()} rectangles)`
  );

  // with a bundle present: every btnr is a diagram and callouts match parts
  let joined = 0;
  for (const f of hsFiles) {
    const chassis = f.replace(/\.hs\.json\.gz$/, '');
    const etk = path.join(ETK_DIR, `${chassis}.etk`);
    if (!fs.existsSync(etk)) continue;
    const data = JSON.parse(
      zlib.gunzipSync(fs.readFileSync(path.join(ETK_DIR, f))).toString('utf8')
    );
    const tree = readTreeJson(etk);
    /** @type {Map<string, Set<string>>} btnr -> pos values */
    const diagrams = new Map();
    for (const mg of tree.maingroups || []) {
      for (const g of mg.groups || []) {
        for (const d of g.diagrams || []) {
          diagrams.set(d.btnr, new Set((d.parts || []).map((p) => p.pos)));
        }
      }
    }
    const orphans = Object.keys(data.bt).filter((b) => !diagrams.has(b));
    assert.strictEqual(
      orphans.length,
      0,
      `${chassis}: every hotspot btnr is a diagram in the bundle ` +
        `(orphans: ${orphans.slice(0, 5).join(', ')})`
    );
    // most callouts match; shared graphics can show parts this car lacks
    let hit = 0;
    let tot = 0;
    for (const [btnr, rects] of Object.entries(data.bt)) {
      const poss = diagrams.get(btnr);
      for (const r of rects) {
        tot++;
        if (poss.has(r[0])) hit++;
      }
    }
    const pct = (100 * hit) / tot;
    assert.ok(
      pct > 80,
      `${chassis}: callout numbers join to parts rows (${pct.toFixed(1)}% of ` +
        `${tot} rectangles name a pos the diagram carries)`
    );
    ok(
      `${chassis}: ${Object.keys(data.bt).length} diagrams, ${tot} rectangles, ` +
        `${pct.toFixed(1)}% join to a parts row`
    );
    joined++;
  }
  if (!joined)
    skip('no <CHASSIS>.etk bundle beside the hotspot files -- join unchecked');
}

/**
 * Read tree.json from a .etk zip archive.
 * @param {string} file
 * @returns {object}
 */
function readTreeJson(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 70000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, `${file}: has a zip end-of-central-directory record`);
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    assert.strictEqual(
      buf.readUInt32LE(off),
      0x02014b50,
      'central directory header'
    );
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nlen).toString('utf8');
    if (name === 'tree.json') {
      const lnlen = buf.readUInt16LE(lho + 26);
      const lelen = buf.readUInt16LE(lho + 28);
      const start = lho + 30 + lnlen + lelen;
      const raw = buf.slice(start, start + csize);
      const json = method === 0 ? raw : zlib.inflateRawSync(raw);
      return JSON.parse(json.toString('utf8'));
    }
    off += 46 + nlen + elen + clen;
  }
  throw new Error(`${file}: no tree.json`);
}

// ---- 2. etkScaleHotspot ----
/**
 * etkScaleHotspot's result as a plain object.
 * @param {...*} args
 * @returns {object|null}
 */
const place = (...args) => {
  const r = etkScaleHotspot(...args);
  return (
    r && {
      pos: r.pos,
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
    }
  );
};

// natural size
assert.deepStrictEqual(
  place(['01', 100, 200, 150, 260], 1000, 800, 1000, 800),
  { pos: '01', left: 100, top: 200, width: 50, height: 60 },
  'at natural size the stored pixels are used unchanged'
);
ok('etkScaleHotspot is the identity when the image is drawn at natural size');

// halved
assert.deepStrictEqual(
  place(['02', 100, 200, 150, 260], 1000, 800, 500, 400),
  { pos: '02', left: 50, top: 100, width: 25, height: 30 },
  'a half-size rendering halves every coordinate'
);
ok('etkScaleHotspot follows a shrunk rendering');

// doubled (ETK_IMG_UPSCALE)
assert.deepStrictEqual(
  place(['03', 10, 20, 30, 40], 400, 300, 800, 600),
  { pos: '03', left: 20, top: 40, width: 40, height: 40 },
  'the 2x upscale rule doubles every coordinate'
);
ok('etkScaleHotspot survives the small-image upscale');

// axes scale independently
assert.deepStrictEqual(
  place(['04', 100, 100, 200, 200], 1000, 500, 500, 500),
  { pos: '04', left: 50, top: 100, width: 50, height: 100 },
  'x and y scale by their own ratios'
);
ok('etkScaleHotspot scales each axis by its own ratio');

assert.strictEqual(
  etkScaleHotspot([7, 0, 0, 10, 10], 100, 100, 100, 100).pos,
  '7',
  'pos comes back as a string'
);
ok('etkScaleHotspot returns pos as a string (the table holds text)');

// unusable input yields null
for (const [label, args] of [
  [
    'no natural size yet (image not decoded)',
    [['01', 0, 0, 5, 5], 0, 0, 10, 10],
  ],
  ['not laid out yet (zero rendered size)', [['01', 0, 0, 5, 5], 10, 10, 0, 0]],
  ['a degenerate stored box', [['01', 5, 5, 5, 5], 10, 10, 10, 10]],
  ['a short row', [['01', 1, 2], 10, 10, 10, 10]],
  ['no row at all', [null, 10, 10, 10, 10]],
]) {
  assert.strictEqual(
    etkScaleHotspot(...args),
    null,
    `etkScaleHotspot returns null: ${label}`
  );
}
ok('etkScaleHotspot returns null for every unusable input (never NaN boxes)');

// ---- 3. etkPosRowIndex ----
/**
 * A stand-in parts row.
 * @param {string} pos
 * @returns {{pos: string}}
 */
const row = (pos) => ({ pos });
const rows = [
  row('01'),
  row('--'),
  row('01'), // second part at the same callout
  row('02'),
  row('--'),
  row(' 03 '),
  row(''),
];
const idx = etkPosRowIndex(rows, (r) => r.pos);
assert.deepStrictEqual(
  [...idx.keys()].sort(),
  ['01', '02', '03'],
  'only real callouts are indexed'
);
ok('etkPosRowIndex indexes only real callout numbers');
assert.strictEqual(
  idx.get('01').length,
  2,
  'one callout can name several parts rows'
);
ok('etkPosRowIndex joins one callout to every row carrying it');
assert.ok(!idx.has('--'), "'--' (no callout on the drawing) never joins");
assert.ok(!idx.has(''), 'a blank pos never joins');
ok("etkPosRowIndex refuses '--' and blank, which name no point on the drawing");
assert.strictEqual(idx.get('03').length, 1, 'a padded cell is trimmed');
ok('etkPosRowIndex trims the cell text before joining');

// filtered-out rows highlight nothing
const fitted = etkPosRowIndex([row('01'), row('02')], (r) => r.pos);
assert.ok(
  !fitted.has('03'),
  'a callout whose only row was filtered out joins to nothing'
);
ok('a filtered-out row leaves its callout highlighting nothing');

// ---- 4. accessible name ----
assert.strictEqual(etkHotspotName('01', 0), 'callout 01');
assert.strictEqual(etkHotspotName('01', 1), 'callout 01, 1 part');
assert.strictEqual(etkHotspotName('07', 3), 'callout 07, 3 parts');
ok('etkHotspotName names a rectangle for a screen reader');

console.log(`\netk-hotspots: ${passed} checks passed`);
