#!/usr/bin/env node
// Checks a wide function's mask repeats along it, so coding it never changes a neighbour's bits, and a mask list of unknown period is refused.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const CE = require(path.join(ROOT, 'app/renderer/core/coding/encode.js'));
const HOST = require(
  path.join(ROOT, 'app/renderer/core/coding/dispatch-host.js')
);

let n = 0;
const ok = (m) => {
  n++;
  console.log(`  ok    ${m}`);
};
const hex = (b) => Buffer.from(b).toString('hex');

// Two tables sharing twelve bytes: one in the even bytes, one in the odd.
const even = { name: 'EVEN', word: 2, byte: 12, mask: 255, masks: [255, 0] };
const odd = { name: 'ODD', word: 2, byte: 12, mask: 0, masks: [0, 255] };
{
  const img = new Uint8Array(16).fill(0xee);
  CE.encodeFieldHex(even, '000f0032004b0073007d0082', img);
  CE.encodeFieldHex(odd, '0000001f005a005a009400a4', img);
  assert.strictEqual(hex(img), 'eeee0f00321f4b5a735a7d9482a4eeee');
  ok('each of two interleaved tables lands in its own bytes');
  assert.strictEqual(CE.fieldHex(even, img), '000f0032004b0073007d0082');
  assert.strictEqual(CE.fieldHex(odd, img), '0000001f005a005a009400a4');
  ok('and each reads back as the value it was given');
  const before = img.slice();
  CE.encodeFieldHex(odd, '001100220033004400550066', img);
  for (let i = 0; i < img.length; i++)
    if (i < 2 || i >= 14 || i % 2 === 0) assert.strictEqual(img[i], before[i]);
  ok('coding one table leaves every byte of the other as it was');
  assert.throws(
    () => CE.encodeFieldHex(odd, '010000000000000000000000', img),
    /does not fit/
  );
  ok('a value with bits outside the mask is refused');
}

// A value sits shifted down to bit 0 of the whole mask.
{
  const high = { name: 'HIGH', word: 0, byte: 2, mask: 255, masks: [255, 0] };
  const img = new Uint8Array([0, 0x77]);
  CE.encodeFieldHex(high, '0003', img);
  assert.strictEqual(hex(img), '0377');
  assert.strictEqual(CE.fieldHex(high, img), '0003');
  const bits = { name: 'BITS', word: 0, byte: 2, mask: 0, masks: [0, 0xc0] };
  CE.encodeFieldHex(bits, '0002', img);
  assert.strictEqual(hex(img), '03b7');
  ok('a two-byte mask places its value by the mask as a whole');
}

// One mask on a wide function is the mask of each of its bytes.
{
  const low = { name: 'LOW', word: 0, byte: 6, mask: 0x0f, shift: 0 };
  const top = { name: 'TOP', word: 0, byte: 6, mask: 0xf0, shift: 4 };
  const img = new Uint8Array(6).fill(0x55);
  CE.encodeFieldHex(low, '000102030201', img);
  assert.strictEqual(hex(img), '505152535251');
  assert.strictEqual(CE.fieldHex(top, img), '050505050505');
  ok('a single mask on a wide function keeps the other bits of every byte');
}

// A list filled out to the width does not say how often it repeats.
{
  const padded = {
    name: 'PADDED',
    word: 0,
    byte: 6,
    mask: 0,
    masks: [0, 255, 255, 255, 255, 255],
  };
  const img = new Uint8Array(6).fill(0x11);
  assert.match(CE.fieldProblem(padded), /padded/);
  assert.strictEqual(CE.fieldHex(padded, img), null);
  assert.throws(() => CE.encodeFieldHex(padded, '000000000000', img), /padded/);
  assert.throws(() => CE.encodeField(padded, '000000000000', img), /padded/);
  assert.throws(
    () => CE.spliceEdits(img, [{ rule: padded, hex: '000000000000' }]),
    /padded/
  );
  assert.strictEqual(hex(img), '111111111111');
  ok('a padded mask list is neither read nor written');
  assert.strictEqual(CE.fieldProblem(even), null);
  assert.strictEqual(
    CE.fieldProblem({ name: 'P', word: 0, byte: 2, masks: [31, 255] }),
    null
  );
  ok('a list shorter than the function, or two bytes on two, is taken as is');
}

// The script host sends a named function's own bits only.
{
  const h = new HOST.CdhHost({
    runJob: async () => [],
    netto: new Uint8Array(16),
    cabd: { fields: [odd], groups: [] },
  });
  assert.strictEqual(h.CDHGetFswDataFromCbd('ODD'), 0);
  const bits = h.slots.map((s) => s.masks[0]);
  assert.deepStrictEqual(
    bits,
    [0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255]
  );
  ok('the script host selects only the bits the repeated mask covers');
}

// The reader keeps the list as the file has it.
{
  const out = execFileSync(
    'python3',
    [
      '-c',
      'import sys, json; sys.path.insert(0, sys.argv[1]); import ncs_daten as N; ' +
        'print(json.dumps([N._masks([0, 255]), N._masks([15]), N._masks([255, 255]), N._masks([31, 255])]))',
      path.join(ROOT, 'tools/decompile'),
    ],
    { encoding: 'utf8' }
  );
  assert.deepStrictEqual(JSON.parse(out), [
    [0, [0, 255]],
    [15, null],
    [255, null],
    [31, [31, 255]],
  ]);
  ok('the coding file reader keeps a mask list at its own length');
}

// Every shipped function: each option goes in and comes back, inside its mask.
const dir = path.join(ROOT, 'app/renderer/data/daten');
if (!fs.existsSync(dir)) {
  console.log('  skip  coding data not on disk');
} else {
  let fields = 0;
  let values = 0;
  let refused = 0;
  const seen = new Set();
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const m of Object.values(d.modules || {}))
      for (const vs of Object.values(m.chassis || {}))
        for (const fns of Object.values(vs))
          for (const f of fns) {
            const key = JSON.stringify([
              f.word,
              f.byte,
              f.mask,
              f.masks,
              f.values,
            ]);
            if (seen.has(key)) continue;
            seen.add(key);
            const width = f.byte || 1;
            if (CE.fieldProblem(f)) {
              refused++;
              continue;
            }
            fields++;
            const rule = { ...f, word: 1 };
            for (const [name, vh] of f.values || []) {
              if (String(vh).length !== width * 2) continue;
              const img = new Uint8Array(width + 2).fill(0xa5);
              const was = img.slice();
              CE.encodeFieldHex(rule, vh, img);
              for (let i = 0; i < img.length; i++) {
                const own = i >= 1 && i <= width ? CE.maskAt(rule, i - 1) : 0;
                assert.strictEqual(
                  img[i] & ~own & 0xff,
                  was[i] & ~own & 0xff,
                  `${file} ${f.name} ${name} moved a bit outside its mask`
                );
              }
              assert.strictEqual(
                CE.fieldHex(rule, img),
                String(vh).toLowerCase(),
                `${file} ${f.name} ${name}`
              );
              values++;
            }
          }
  }
  ok(
    `${values} option values of ${fields} shipped functions code inside their mask and read back`
  );
  console.log(
    `        ${refused} shipped functions have a padded mask list and are refused`
  );

  // Functions sharing bytes never share a bit.
  let shared = 0;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const [mn, m] of Object.entries(d.modules || {}))
      for (const vs of Object.values(m.chassis || {}))
        for (const [vk, fns] of Object.entries(vs)) {
          const wide = fns.filter(
            (f) =>
              (f.byte || 1) > 1 &&
              !f.dir &&
              !CE.fieldProblem(f) &&
              (f.masks || f.mask !== 255)
          );
          for (let a = 0; a < wide.length; a++)
            for (let b = a + 1; b < wide.length; b++) {
              const x = wide[a];
              const y = wide[b];
              if ((x.block || 0) !== (y.block || 0)) continue;
              const from = Math.max(x.word, y.word);
              const to = Math.min(x.word + x.byte, y.word + y.byte);
              for (let at = from; at < to; at++)
                assert.strictEqual(
                  CE.maskAt(x, at - x.word) & CE.maskAt(y, at - y.word),
                  0,
                  `${file} ${mn} ${vk}: ${x.name} and ${y.name} share a bit at ${at}`
                );
              if (to > from) shared++;
            }
        }
  }
  ok(`${shared} pairs of masked wide functions share bytes and no bit`);
}

console.log(`\nOK: ${n} checks`);
