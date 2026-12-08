#!/usr/bin/env node
// Holds the Scanner's unit algorithms to the reference program's own results on recorded identifications.
const assert = require('assert');
const path = require('path');
const A = require('../../app/renderer/screens/scanner/scanner-algorithm.js');

const cases = require(path.join(__dirname, 'fixtures/scanner-algorithm.json'));

(async () => {
  let n = 0;
  for (const c of cases) {
    const probes = [];
    const probe = async (w, a) => {
      probes.push([w, a]);
      return c.answers[`${w}:${a}`] || null;
    };
    const alg = await A.scannerAlgorithm(
      { name: c.name, address: c.ds2addr },
      { kwp: c.kwp, raw: c.raw, addr: c.addr },
      probe
    );
    const what = `${c.name} ${c.kwp ? 'KWP' : 'DS2'} ${JSON.stringify(c.raw)}`;
    assert.strictEqual(alg, c.alg, what);
    assert.deepStrictEqual(probes, c.probes, `${what} probes`);
    n++;
  }

  // without a probe the rules that ask the unit see silence
  const ews = { name: 'EWS', address: 0x44 };
  const raw = [0x44, 0x10, 0xa0, 0, 0, 0, 0, 0, 0, 0xff, 0, 0, 0, 0, 0, 0];
  assert.strictEqual(await A.scannerAlgorithm(ews, { kwp: false, raw }), 1);

  // a probe that throws is silence too
  const boom = async () => {
    throw new Error('no cable');
  };
  assert.strictEqual(
    await A.scannerAlgorithm(ews, { kwp: false, raw }, boom),
    1
  );

  // diesel engines are algorithms 6..0x22
  assert.ok(!A.scannerIsDiesel(5) && A.scannerIsDiesel(6));
  assert.ok(A.scannerIsDiesel(0x22) && !A.scannerIsDiesel(0x23));

  // ident fields: DS2 short, DS2 text, KWP2000
  const s = A.scannerAlgoIdent(
    { name: 'DME' },
    [
      0x12, 0x10, 0xa0, 0xf1, 0x74, 0x07, 0x32, 0x0b, 0x20, 0x31, 9, 1, 2, 4, 5,
      0,
    ],
    false
  );
  assert.strictEqual(s.part, '1740732');
  assert.strictEqual(s.hw, '0B');
  assert.deepStrictEqual([s.ci, s.di, s.bi, s.sw], [0x20, 0x31, '04', '05']);
  const t = A.scannerAlgoIdent(
    { name: 'DME' },
    [
      0x12,
      0x20,
      0xa0,
      ...Buffer.from('1740732'),
      ...Buffer.from('0L2031'),
      0,
      0,
      0,
      0,
      0,
      0,
      ...Buffer.from('ABCDEFGHIJ'),
      ...Buffer.from('77'),
      0,
    ],
    false
  );
  assert.deepStrictEqual(
    [t.part, t.hw, t.ci, t.di],
    ['1740732', '0L', 0x20, 0x31]
  );
  assert.deepStrictEqual([t.bi, t.sw], ['ABCDEFGHIJ', '77']);
  const k = A.scannerAlgoIdent(
    { name: 'DME' },
    [
      0x80, 0xf1, 0x12, 0x14, 0x5a, 0x80, 0, 0, 0x07, 0x51, 0x99, 0x42, 0x0f,
      0x03, 0x0f, 0xa8, 0x4b, 0x31, 0, 0, 0, 0,
    ],
    true
  );
  assert.deepStrictEqual(
    [k.part, k.hw, k.ci, k.di, k.vi],
    ['7519942', '0F', 3, 0x0fa8, 0x4b31]
  );

  console.log(
    `ALL PASS (unit algorithms: ${n} recorded identifications, probes, ident fields)`
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
