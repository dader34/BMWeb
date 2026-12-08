#!/usr/bin/env node
// Checks the NRV2B codec decodes reference streams, round-trips, never exceeds
// the all-literal size, and refuses damage.
const assert = require('assert');
const { nrv2b } = require('../../app/renderer/core/flash/nrv2b.js');

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};
const hex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));
let seed = 45;
const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 16;
const trip = (plain, what) => {
  const packed = nrv2b.encode(plain);
  assert.deepStrictEqual(
    Buffer.from(nrv2b.decode(packed, plain.length)),
    Buffer.from(plain),
    what
  );
  return packed;
};

// ---- 1. the format ----------------------------------------------------------
const text = Uint8Array.from(
  Buffer.from(
    'the wire is what a flash waits on; the wire is what a flash waits on. '.repeat(
      2
    ) + 'MS45 MS45 MS45'
  )
);
{
  const reference = hex(
    'ff7468652077697265ff2069732077686174ff206120666c617368ff207761697473206f' +
      'ec6e3b2022a9922ead80454f4d5334b23504c0000000000120ff'
  );
  assert.deepStrictEqual(
    Buffer.from(nrv2b.decode(reference, text.length)),
    Buffer.from(text)
  );
  ok('a stream from the reference encoder decodes');
}

// ---- 2. round trips ---------------------------------------------------------
{
  for (let n = 0; n <= 40; n++) {
    trip(new Uint8Array(n), `${n} zeros`);
    trip(
      Uint8Array.from({ length: n }, () => rnd() & 0xff),
      `${n} random`
    );
    trip(
      Uint8Array.from({ length: n }, (_, i) => i & 1),
      `${n} alternating`
    );
  }
  ok('empty and tiny inputs');

  for (const d of [1, 2, 255, 256, 257, 0xcff, 0xd00, 0xd01, 0xd02]) {
    const p = new Uint8Array(4096);
    for (let i = 0; i < p.length; i++)
      p[i] = i >= d && rnd() % 8 ? p[i - d] : rnd() & 0xff;
    trip(p, `repeats ${d} back`);
  }
  ok('matches at every offset class, either side of 0xD00');

  // a match 0xD01 back has no code, so it must go as literals
  const p = Uint8Array.from({ length: 0xd01 + 2 }, (_, i) =>
    i < 2 ? 0xa0 + i : (i * 7 + (i >> 8)) & 0x7f
  );
  p.set(p.subarray(0, 2), 0xd01);
  trip(p, 'a two-byte match past 0xD00 at the end');
  ok('a two-byte match past 0xD00 at the very end is not taken');

  trip(new Uint8Array(4096).fill(0xff), 'blank');
  trip(new Uint8Array(140000).fill(0xaa), 'a run longer than any offset');
  ok('runs, to the longest match and past the furthest offset');
}

// ---- 3. the parse ----------------------------------------------------------
{
  // code-like, tables, noise and blank stretches, as a program chunk has
  const firmware = new Uint8Array(4096);
  for (let at = 0; at < firmware.length;) {
    const kind = rnd() % 5;
    const n = Math.min(firmware.length - at, 48 + (rnd() % 400));
    for (let i = 0; i < n; i++)
      firmware[at + i] =
        kind === 0
          ? 0xff
          : kind === 1
            ? [0x7c, 0x08, 0x02, 0xa6, 0x94, 0x21, 0xff, 0xf0][i & 7] ^
              ((i >> 5) & 3)
            : kind === 2
              ? (i * 3) & 0xff
              : kind === 3
                ? rnd() & 0xff
                : (at + i) & 0x3f;
    at += n;
  }
  const noise = Uint8Array.from({ length: 4096 }, () => rnd() & 0xff);
  // EOF is the match flag, ss11(0x1000000) and a byte: 59 bits
  const literal = (n) => Math.ceil((n * 9 + 51) / 8) + 1;
  for (const p of [text, firmware, noise])
    assert(trip(p).length <= literal(p.length), 'no worse than literals');
  ok('never more than the all-literal stream');

  // size bounds for the lazy parse
  assert(trip(text).length <= 62, `text: ${trip(text).length} bytes`);
  assert(
    trip(firmware).length <= 945,
    `firmware: ${trip(firmware).length} bytes`
  );
  ok('no larger than the parse it replaced');
}

// ---- 4. damage --------------------------------------------------------------
{
  const packed = trip(text);
  assert.throws(() => nrv2b.decode(packed.subarray(0, 20), text.length));
  assert.throws(() => nrv2b.decode(packed, text.length + 400));
  ok('a cut-short stream and a wrong length are refused');
}

console.log(`\n${passed} checks passed`);
