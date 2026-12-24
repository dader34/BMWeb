// core/coding/encode.js is the exact inverse of the decode, and edits never
// disturb a neighbour's bits in a shared byte.
'use strict';
const fs = require('fs');
const path = require('path');
const R = path.join(__dirname, '..', '..');

// load the shipped file as a browser global
const window = {};
eval(
  fs.readFileSync(path.join(R, 'app/renderer/core/coding/encode.js'), 'utf8')
);
const CE = window.CodingEncode;

// every chassis's coding files: module -> {chassis: {CH: variants}}
const MAP = {};
for (const f of fs.readdirSync(path.join(R, 'app/renderer/data/daten'))) {
  if (!f.endsWith('.json')) continue;
  const d = JSON.parse(
    fs.readFileSync(path.join(R, 'app/renderer/data/daten', f), 'utf8')
  );
  for (const [name, entry] of Object.entries(d.modules || {}))
    MAP[`${d.chassis}:${name}`] = entry;
}

const fails = [];
const ok = (cond, msg) => {
  if (!cond) fails.push(msg);
};

// ---- (a) Mod-36 and VIN check characters ----
for (const [prefix, body, want] of [
  ['C1', 'FFFFFFFF', 'P'], // GM
  ['C1', '61630000', '5'], // GM
  ['C2', '0000284803AC1400', 'G'], // SA
  ['C2', 'FFFFFFFFFFFFFFFF', 'E'], // SA
  ['C3', '0000640620', '1'],
]) {
  // VN
  const got = CE.mod36(prefix, body);
  ok(got === want, `mod36(${prefix},${body}) = ${got}, want ${want}`);
}
ok(
  CE.vinCheckChar('WBAAA00000PM10277') === 'L',
  `vinCheckChar(WBAAA00000PM10277) = ${CE.vinCheckChar('WBAAA00000PM10277')}, want L`
);
// the format* helpers append the check char
ok(
  CE.formatGm('FFFFFFFF') === 'FFFFFFFFP',
  `formatGm = ${CE.formatGm('FFFFFFFF')}`
);
ok(
  CE.formatSa('0000284803AC1400') === '0000284803AC1400G',
  `formatSa = ${CE.formatSa('0000284803AC1400')}`
);
ok(
  CE.formatVn('0000640620') === '00006406201',
  `formatVn = ${CE.formatVn('0000640620')}`
);
ok(
  CE.formatFahrgestellNr('WBAAA00000PM10277') === 'WBAAA00000PM10277L',
  `formatFahrgestellNr = ${CE.formatFahrgestellNr('WBAAA00000PM10277')}`
);

// ---- (b) round-trip over real fields, one per shape ----
function* walkFields() {
  for (const mod of Object.keys(MAP)) {
    const ch = MAP[mod].chassis || {};
    for (const chas of Object.keys(ch))
      for (const ci of Object.keys(ch[chas]))
        for (const f of ch[chas][ci]) yield [{ mod, chas, ci }, f];
  }
}

// encode(decode(image)) == image, and decode(encode(v)) == v for decodable v
function roundTrip(rule) {
  const width = rule.byte || 1;
  const at = rule.word || 0;
  const bufLen = at + width + 2; // + a neighbour byte to prove non-destruction

  // (1) encode(decode(image)) == image; decoded values become probes
  const probes = new Set();
  for (const seed of [0x00, 0xff, 0x5a, 0xa5, 0x01, 0x80]) {
    const img = new Uint8Array(bufLen).fill(seed);
    for (let i = 0; i < width; i++) img[at + i] = (seed ^ (i * 0x33)) & 0xff;
    const val = CE.decodeField(rule, img);
    probes.add(val);
    const out = new Uint8Array(img);
    CE.encodeField(rule, val, out);
    for (let i = 0; i < width; i++) {
      const mask = CE.maskAt(rule, i);
      if ((out[at + i] & mask) !== (img[at + i] & mask))
        return `encode(decode) changed owned byte ${i} of ${rule.name} seed=0x${seed.toString(16)} (${JSON.stringify(rule.ops)}/${rule.unit})`;
    }
    // neighbour bytes outside the field must never move
    for (const j of [at + width, at + width + 1]) {
      if (out[j] !== img[j])
        return `encode(decode) touched neighbour byte ${j} of ${rule.name}`;
    }
  }

  // (2) decode(encode(v)) == v
  for (const v of probes) {
    const buf = new Uint8Array(bufLen).fill(0);
    CE.encodeField(rule, v, buf);
    const back = CE.decodeField(rule, buf);
    const want = typeof v === 'string' ? v : v >>> 0;
    if (back !== want)
      return `decode(encode(${v})) = ${back} for ${rule.name} (${JSON.stringify(rule.ops)}/${rule.unit})`;
  }
  return null;
}

// pick one live fixture per shape
const shapes = {
  hex: null,
  a: null,
  d: null,
  opInvert: null,
  opMinus: null,
  multi: null,
};
for (const [, f] of walkFields()) {
  const u = f.unit || 'h';
  const opc = (f.ops || []).map((o) => o[0]).join('');
  if (!shapes.hex && u === 'h' && !opc && (f.byte || 1) === 1) shapes.hex = f;
  if (!shapes.a && u === 'a' && !opc) shapes.a = f;
  if (!shapes.d && u === 'd' && !opc) shapes.d = f;
  if (!shapes.opInvert && opc === '!') shapes.opInvert = f;
  if (!shapes.opMinus && (f.ops || []).some((o) => o[0] === '-' && o[1] === 48))
    shapes.opMinus = f;
  if (!shapes.multi && (f.byte || 1) > 1 && !CE.fieldProblem(f))
    shapes.multi = f;
}

let covered = 0;
for (const [name, f] of Object.entries(shapes)) {
  ok(f, `no datenmap fixture found for shape "${name}"`);
  if (f) {
    const err = roundTrip(f);
    ok(!err, `round-trip [${name}] ${f.name}: ${err}`);
    if (!err) covered++;
  }
}
// the op shapes and ASCII/decimal units must be present
ok(
  shapes.opInvert && shapes.opInvert.ops[0][0] === '!',
  'no "!" XOR-invert op field found in datenmap'
);
ok(
  shapes.opMinus && shapes.opMinus.ops.some((o) => o[0] === '-' && o[1] === 48),
  'no "-48" ASCII-digit op field found in datenmap'
);

// every op or non-hex field, plus a sample of hex fields
let swept = 0,
  sweepFail = 0;
let idx = 0;
for (const [, f] of walkFields()) {
  // a field the codec refuses has no round trip
  if (CE.fieldProblem(f)) continue;
  const special = (f.ops && f.ops.length) || (f.unit && f.unit !== 'h');
  if (special || idx++ % 400 === 0) {
    const err = roundTrip(f);
    if (err) {
      sweepFail++;
      if (sweepFail <= 5) fails.push(`sweep: ${err}`);
    }
    swept++;
  }
}
ok(sweepFail === 0, `${sweepFail} of ${swept} swept fields failed round-trip`);

// ---- (c) splice keeps neighbours in a shared byte ----
{
  const kcr = {
    name: 'KCR',
    word: 4,
    byte: 1,
    mask: 0x40,
    shift: 6,
    values: [],
  }; // bit 6
  const swa = {
    name: 'SWA',
    word: 4,
    byte: 1,
    mask: 0x20,
    shift: 5,
    values: [],
  }; // bit 5
  const low = {
    name: 'LOW',
    word: 4,
    byte: 1,
    mask: 0x0f,
    shift: 0,
    values: [],
  }; // nibble

  const img = new Uint8Array(8).fill(0);
  img[4] = 0x0a; // 0000 1010 -- low nibble holds 0x0A

  // stage KCR=1 via spliceEdits; SWA and the low nibble must be untouched
  const out = CE.spliceEdits(img, [{ rule: kcr, value: 1 }]);
  ok(
    out !== img && out[4] !== undefined,
    'spliceEdits should return a new buffer'
  );
  ok(img[4] === 0x0a, 'spliceEdits mutated the source image (must copy)');
  ok(
    out[4] === 0x4a,
    `KCR splice: netto[4] = 0x${out[4].toString(16)}, want 0x4a`
  );
  ok(
    CE.decodeField(low, out) === 0x0a,
    'the shared low nibble changed under a KCR edit'
  );
  ok(
    CE.decodeField(swa, out) === 0,
    'the neighbouring SWA bit changed under a KCR edit'
  );

  // now stage SWA=1 too; KCR must survive
  const out2 = CE.spliceEdits(img, [
    { rule: kcr, value: 1 },
    { rule: swa, value: 1 },
  ]);
  ok(
    out2[4] === 0x6a,
    `KCR+SWA splice: netto[4] = 0x${out2[4].toString(16)}, want 0x6a`
  );
  ok(
    CE.decodeField(kcr, out2) === 1 && CE.decodeField(swa, out2) === 1,
    'both KCR and SWA should read back set after a combined splice'
  );
  ok(
    CE.decodeField(low, out2) === 0x0a,
    'the low nibble changed under the combined edit'
  );
  // a neighbouring byte is never touched
  ok(
    out2[5] === 0x00 && out2[3] === 0x00,
    'splice touched a byte outside the field'
  );
}

// ---- (d) synthetic 'A' and 'b' units (none ship) ----
{
  const aRule = {
    name: 'A2',
    word: 0,
    byte: 2,
    mask: 0xff,
    shift: 0,
    unit: 'A',
    values: [],
  };
  for (const v of [0, 1, 35, 36, 100, 1295]) {
    // 1295 = max for 2 base-36 digits
    const buf = new Uint8Array(4);
    CE.encodeField(aRule, v, buf);
    ok(CE.decodeField(aRule, buf) === v, `unit 'A' round-trip failed for ${v}`);
  }
  // 'b' stores one bit per byte
  const bRule = {
    name: 'B4',
    word: 0,
    byte: 4,
    mask: 0xff,
    shift: 0,
    unit: 'b',
    values: [],
  };
  for (const v of [0, 1, 0xa, 0xf]) {
    // 0..15 = the 4-bit range
    const buf = new Uint8Array(6);
    CE.encodeField(bRule, v, buf);
    ok(CE.decodeField(bRule, buf) === v, `unit 'b' round-trip failed for ${v}`);
  }
  // buildZcsRegion lays out the fixed 20 bytes with correct check chars
  const netto = new Uint8Array(40);
  CE.buildZcsRegion('61630000', '0000284803AC1400', '0000640620', 10, netto);
  ok(
    netto[10] === 0x61 &&
      netto[11] === 0x63 &&
      netto[12] === 0x00 &&
      netto[13] === 0x00,
    'ZCS GM body nibble-pack wrong'
  );
  ok(
    netto[14] === '5'.charCodeAt(0),
    `ZCS GM check char = ${String.fromCharCode(netto[14])}, want 5`
  );
  ok(
    netto[23] === 'G'.charCodeAt(0),
    `ZCS SA check char = ${String.fromCharCode(netto[23])}, want G`
  );
  ok(
    netto[29] === '1'.charCodeAt(0),
    `ZCS VN check char = ${String.fromCharCode(netto[29])}, want 1`
  );
  ok(
    netto[9] === 0 && netto[30] === 0,
    'buildZcsRegion wrote outside its 20-byte window'
  );
}

// ---- report ----
if (fails.length) {
  console.error(`coding-encode: ${fails.length} FAILED`);
  for (const f of fails) console.error('  x ' + f);
  process.exit(1);
}
console.log(
  `coding-encode OK: 6 mod36/vin vectors, ${covered}/6 field shapes, ${swept} fields swept, splice non-destructive, ZCS layout`
);
