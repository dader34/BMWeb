// MS42 fast flasher: frames, the write order and the marks keep a cut-short write recoverable.
const assert = require('assert');
const { ms42Fast } = require('../../app/renderer/core/flash/ms42-fast.js');
const {
  ms42FastBlob,
} = require('../../app/renderer/core/generated/ms42-fast-blob.js');

let n = 0;
const ok = (what) => {
  n++;
  console.log(`  ok    ${what}`);
};

assert.deepStrictEqual(Array.from(ms42Fast.frame([0x90, 0xfc, 0, 0, 0])), [
  0x12,
  0x08,
  0x90,
  0xfc,
  0,
  0,
  0,
  0x12 ^ 0x08 ^ 0x90 ^ 0xfc,
]);
ok('a request is address, whole length, payload, xor');

// program and calibration
const steps = ms42Fast.writeOrder(ms42Fast.PROGRAM);
const mark = ms42Fast.PROGRAM_MARK;
assert.deepStrictEqual(
  [steps[0].at, steps[0].erase, steps[0].write],
  [mark, true, false]
);
const last = steps[steps.length - 1];
assert.strictEqual(last.at, mark);
assert.strictEqual(last.erase, false);
ok('the start-mark sector is erased first and its first block written last');

const written = new Uint8Array(0x80000);
const erased = new Set();
for (const s of steps) {
  assert.ok(s.at >= 0x10000, 'nothing below the program');
  if (s.erase) {
    assert.strictEqual(s.at % ms42Fast.SECTOR, 0);
    erased.add(s.at);
  }
  if (s.write) {
    assert.ok(erased.has(s.at - (s.at % ms42Fast.SECTOR)), 'erased before');
    for (let i = s.at; i < s.at + s.len; i++) written[i]++;
  }
}
assert.ok(written.subarray(0, 0x10000).every((c) => c === 0));
assert.ok(written.subarray(0x10000).every((c) => c === 1));
ok('every byte above the boot block is written once, after its erase');

// calibration alone
assert.deepStrictEqual(ms42Fast.writeOrder(ms42Fast.CAL_SECTOR), [
  { at: ms42Fast.CAL_SECTOR, len: ms42Fast.SECTOR, erase: true, write: true },
]);
ok('a tune rewrites the calibration sector only');

const flash = new Uint8Array(0x80000);
flash.set([0x42, 0x24, 0x48, 0x90], 0x4fff0);
assert.ok(ms42Fast.hasMark(flash, ms42Fast.CAL_MARK));
assert.ok(!ms42Fast.hasMark(flash, ms42Fast.PROGRAM_MARK));
flash.set([0x90, 0x48, 0x24, 0x42], 0x50000);
assert.ok(ms42Fast.hasMark(flash, ms42Fast.PROGRAM_MARK));
ok('the marks the boot block needs are checked');

assert.ok(
  ms42FastBlob.loaderAt + ms42FastBlob.loader.length / 2 <= 0xc152,
  'loader fits the upload window'
);
assert.ok(
  ms42FastBlob.flasherAt + ms42FastBlob.flasher.length / 2 <= 0xd000,
  'flasher ends below its write buffer'
);
ok('the loader and the flasher fit where they are uploaded');

const isn = ms42Fast.isn([0x12, 0x34, 0xed, 0x34, 0x12, 0xcb]);
assert.deepStrictEqual(
  [isn.text, isn.blank, isn.consistent],
  ['12 34 ED 34 12 CB', false, true]
);
assert.strictEqual(
  ms42Fast.isn([0x12, 0x34, 0, 0x34, 0x12, 0xcb]).consistent,
  false
);
assert.strictEqual(ms42Fast.isn(new Array(6).fill(0xff)).blank, true);
// an MS43 stores its ISN the same way
assert.ok(ms42Fast.isn([0xf9, 0xd3, 6, 0xd3, 0xf9, 0x2c]).consistent);
ok('an ISN is shown as stored, with blank and disagreeing copies told apart');

console.log(`\n${n} checks passed`);
