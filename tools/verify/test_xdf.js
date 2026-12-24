// Checks the .xdf parser and value codec decode, encode and checksum firmware bytes exactly.
'use strict';
const fs = require('fs');
const path = require('path');
const R = path.join(__dirname, '..', '..');

// load the xdf pieces in index.html order
const window = {};
const XDF_PIECES = ['xml', 'math', 'codec', 'legacy', 'checksum', 'parser'];
for (const piece of XDF_PIECES) {
  eval(
    fs.readFileSync(path.join(R, `app/renderer/core/xdf/${piece}.js`), 'utf8')
  );
}
const XDF = window.XDF;

const fails = [];
const ok = (cond, msg) => {
  if (!cond) fails.push(msg);
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---- fixture definition: every item kind ----
const XDF_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- a synthetic MS4x-style definition for the codec tests -->
<XDFFORMAT version="1.60">
  <XDFHEADER>
    <flags>0x1</flags>
    <fileversion>1.0</fileversion>
    <deftitle>Test Definition</deftitle>
    <description>synthetic fixture</description>
    <author>verify</author>
    <BASEOFFSET offset="0" subtract="0" />
    <DEFAULTS datasizeinbits="8" sigdigits="2" outputtype="1" signed="0" lsbfirst="1" float="0" />
    <REGION type="0xFFFFFFFF" startaddress="0x0" size="0x80" name="BIN" />
    <CATEGORY index="0x0" name="Limits" />
    <CATEGORY index="0x1" name="Tables" />
  </XDFHEADER>

  <!-- signed 8-bit, scaled: eng = 0.75*X - 48 -->
  <XDFCONSTANT uniqueid="0x1">
    <title>Coolant Trim</title>
    <description>signed byte, linear</description>
    <CATEGORYMEM index="0" category="1" />
    <EMBEDDEDDATA mmedtypeflags="0x01" mmedaddress="0x00" mmedelementsizebits="8" />
    <units>C</units>
    <MATH equation="0.75*X-48"><VAR id="X" /></MATH>
  </XDFCONSTANT>

  <!-- unsigned 16-bit little-endian, scaled: eng = X*0.25 -->
  <XDFCONSTANT uniqueid="0x2">
    <title>Rev Limit</title>
    <description>u16 LE quarter-rpm</description>
    <CATEGORYMEM index="0" category="1" />
    <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10" mmedelementsizebits="16" />
    <units>rpm</units>
    <MATH equation="X*0.25"><VAR id="X" /></MATH>
  </XDFCONSTANT>

  <!-- signed 16-bit BIG-endian (typeflags has signed bit, NO lsbfirst bit) -->
  <XDFCONSTANT uniqueid="0x3">
    <title>Timing Offset</title>
    <EMBEDDEDDATA mmedtypeflags="0x01" mmedaddress="0x14" mmedelementsizebits="16" />
    <MATH equation="X"><VAR id="X" /></MATH>
  </XDFCONSTANT>

  <!-- a single-bit flag at byte 0x20, mask 0x04 -->
  <XDFFLAG uniqueid="0x4">
    <title>Enable Feature</title>
    <EMBEDDEDDATA mmedaddress="0x20" mmedelementsizebits="8" />
    <mask>0x04</mask>
  </XDFFLAG>

  <!-- 1D table: 4 unsigned bytes, eng = X*2 -->
  <XDFTABLE uniqueid="0x5">
    <title>Boost Row</title>
    <CATEGORYMEM index="0" category="2" />
    <XDFAXIS id="x">
      <indexcount>4</indexcount>
      <LABEL index="0" value="1000" /><LABEL index="1" value="2000" />
      <LABEL index="2" value="3000" /><LABEL index="3" value="4000" />
      <EMBEDDEDDATA mmedaddress="0x0" mmedelementsizebits="16" />
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="y"><indexcount>1</indexcount><EMBEDDEDDATA mmedaddress="0x0" /><MATH equation="X"/></XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x30" mmedelementsizebits="8" mmedrowcount="1" mmedcolcount="4" />
      <MATH equation="X*2"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>

  <!-- 2D table: 2 rows x 3 cols, u16 LE, eng = X-100 -->
  <XDFTABLE uniqueid="0x6">
    <title>Fuel Map</title>
    <CATEGORYMEM index="0" category="2" />
    <XDFAXIS id="x"><indexcount>3</indexcount><EMBEDDEDDATA mmedaddress="0x0" /><MATH equation="X"/></XDFAXIS>
    <XDFAXIS id="y"><indexcount>2</indexcount><EMBEDDEDDATA mmedaddress="0x0" /><MATH equation="X"/></XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x40" mmedelementsizebits="16" mmedrowcount="2" mmedcolcount="3" />
      <MATH equation="X-100"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>
</XDFFORMAT>`;

const BIN = new Uint8Array(128);
BIN[0x00] = 0x80; // Coolant Trim raw = -128 (signed)
BIN[0x10] = 0x00;
BIN[0x11] = 0x10; // Rev Limit u16 LE = 0x1000 = 4096
BIN[0x14] = 0x80;
BIN[0x15] = 0x00; // Timing Offset s16 BE = -32768
BIN[0x20] = 0x04; // Enable Feature flag bit set
BIN[0x30] = 1;
BIN[0x31] = 2;
BIN[0x32] = 3;
BIN[0x33] = 4; // Boost Row
// Fuel Map: u16 LE raw 100..105, row-major
[100, 101, 102, 103, 104, 105].forEach((v, i) => {
  BIN[0x40 + i * 2] = v & 0xff;
  BIN[0x41 + i * 2] = (v >> 8) & 0xff;
});

// ---- (a) parse structure ----
const def = XDF.parseXdf(XDF_XML);
ok(
  def.header.deftitle === 'Test Definition',
  `deftitle = ${def.header.deftitle}`
);
ok(def.header.author === 'verify', `author = ${def.header.author}`);
ok(
  def.header.baseOffset.offset === 0 &&
    def.header.baseOffset.subtract === false,
  'baseOffset'
);
ok(
  def.header.defaults.datasizeinbits === 8,
  `defaults.datasizeinbits = ${def.header.defaults.datasizeinbits}`
);
ok(def.header.defaults.lsbfirst === true, 'defaults.lsbfirst should be true');
ok(def.header.defaults.signed === false, 'defaults.signed should be false');
ok(
  def.header.categories.length === 2 &&
    def.header.categories[1].name === 'Tables',
  'categories'
);
ok(
  def.header.regions.length === 1 && def.header.regions[0].size === 0x80,
  'region size'
);

const byTitle = {};
for (const it of def.items) byTitle[it.title] = it;
ok(def.items.length === 6, `item count = ${def.items.length}, want 6`);
ok(byTitle['Coolant Trim'].kind === 'constant', 'Coolant Trim kind');
ok(byTitle['Enable Feature'].kind === 'flag', 'Enable Feature kind');
ok(byTitle['Boost Row'].kind === 'table', 'Boost Row kind');

const trim = byTitle['Coolant Trim'];
ok(
  trim.embed.address === 0x00 && trim.embed.elementsizebits === 8,
  'trim embed'
);
ok(trim.embed.typeflags === 0x01, `trim typeflags = ${trim.embed.typeflags}`);
ok(trim.mathEquation === '0.75*X-48', `trim math = ${trim.mathEquation}`);
ok(trim.units === 'C', `trim units = ${trim.units}`);
ok(
  trim.categoryIndices.length === 1 && trim.categoryIndices[0] === 0,
  'trim category (1-based -> 0)'
);

const rev = byTitle['Rev Limit'];
ok(rev.embed.address === 0x10 && rev.embed.elementsizebits === 16, 'rev embed');
ok(rev.embed.typeflags === 0x02, 'rev typeflags lsbfirst');
ok(rev.mathEquation === 'X*0.25', `rev math = ${rev.mathEquation}`);

const flag = byTitle['Enable Feature'];
ok(flag.mask === 0x04, `flag mask = ${flag.mask}`);
ok(flag.embed.address === 0x20, 'flag address');

// ---- (b) resolveEmbedded flags ----
const B = def.header.baseOffset,
  D = def.header.defaults;
const trimSpec = XDF.resolveEmbedded(trim.embed, B, D);
ok(
  trimSpec.signed === true &&
    trimSpec.lsbfirst === false &&
    trimSpec.float === false,
  'trim spec signed BE'
);
const revSpec = XDF.resolveEmbedded(rev.embed, B, D);
ok(
  revSpec.signed === false && revSpec.lsbfirst === true,
  'rev spec unsigned LE'
);
// typeflags 0 is unsigned big-endian integer; DEFAULTS never apply
const flagSpec = XDF.resolveEmbedded(flag.embed, B, D);
ok(
  flagSpec.lsbfirst === false &&
    flagSpec.signed === false &&
    flagSpec.float === false,
  'typeflags 0 is literal (unsigned BE), not DEFAULTS'
);

// ---- (c) MATH scaling ----
// Coolant Trim: raw 0x80 signed = -128 -> 0.75*-128 - 48 = -144
ok(
  near(XDF.decodeConstant(trim, BIN, def.header), -144),
  `Coolant Trim = ${XDF.decodeConstant(trim, BIN, def.header)}, want -144`
);
// Rev Limit: raw 4096 LE -> *0.25 = 1024
ok(
  near(XDF.decodeConstant(rev, BIN, def.header), 1024),
  `Rev Limit = ${XDF.decodeConstant(rev, BIN, def.header)}, want 1024`
);
// Timing Offset: s16 BE bytes 0x80 0x00 -> -32768
ok(
  near(XDF.decodeConstant(byTitle['Timing Offset'], BIN, def.header), -32768),
  'Timing Offset BE signed'
);

// the same bytes read little-endian
const beSpec = XDF.resolveEmbedded(byTitle['Timing Offset'].embed, B, D);
ok(XDF.readScalar(BIN, beSpec) === -32768, 'readScalar BE = -32768');
const leSpec = Object.assign({}, beSpec, { lsbfirst: true });
ok(
  XDF.readScalar(BIN, leSpec) === 128,
  `same bytes LE = ${XDF.readScalar(BIN, leSpec)}, want 128`
);

// ---- (d) value round-trip ----
function roundTripConstant(item, newEng) {
  const enc = XDF.encodeConstant(item, newEng, def.header);
  ok(
    enc !== null,
    `encodeConstant returned null for ${item.title} = ${newEng}`
  );
  if (!enc) return;
  const buf = new Uint8Array(BIN);
  buf.set(enc.bytes, enc.address);
  const back = XDF.decodeConstant(item, buf, def.header);
  ok(
    near(back, newEng, 1e-6),
    `round-trip ${item.title}: set ${newEng}, read ${back}`
  );
}
// Rev Limit 2000 rpm -> raw 0x1F40 LE
{
  const enc = XDF.encodeConstant(rev, 2000, def.header);
  ok(
    enc && enc.bytes[0] === 0x40 && enc.bytes[1] === 0x1f,
    `Rev Limit 2000 -> bytes ${enc && [...enc.bytes]}`
  );
  roundTripConstant(rev, 2000);
}
roundTripConstant(trim, -90);
roundTripConstant(trim, -144);
roundTripConstant(rev, 0);
roundTripConstant(rev, 16383.75); // raw 65535

// re-encoding the decoded value leaves the bytes unchanged
for (const item of [trim, rev, byTitle['Timing Offset']]) {
  const cur = XDF.decodeConstant(item, BIN, def.header);
  const enc = XDF.encodeConstant(item, cur, def.header);
  ok(enc !== null, `idempotent encode null for ${item.title}`);
  if (enc) {
    for (let i = 0; i < enc.bytes.length; i++) {
      ok(
        enc.bytes[i] === BIN[enc.address + i],
        `idempotent re-write changed byte ${i} of ${item.title}: ${enc.bytes[i]} vs ${BIN[enc.address + i]}`
      );
    }
  }
}

// out-of-range and non-invertible values are refused
ok(
  XDF.encodeConstant(rev, 1e9, def.header) === null,
  'over-range value should refuse to encode'
);
ok(XDF.invertLinear('X*X') === null, 'non-linear MATH is not invertible');
ok(XDF.invertLinear('48') === null, 'constant MATH (no X) is not invertible');

// ---- (e) scalar round-trip ----
function scalarRT(sizeBits, signed, lsbfirst, value) {
  const spec = { sizeBits, signed, lsbfirst, float: false, address: 0 };
  const bytes = XDF.encodeScalar(value, spec);
  ok(
    bytes !== null,
    `encodeScalar null for ${value} (${sizeBits}b signed=${signed})`
  );
  if (!bytes) return;
  const buf = new Uint8Array(bytes.length + 3);
  buf.set(bytes, 0);
  const back = XDF.readScalar(buf, spec);
  ok(
    back === value,
    `scalar RT ${sizeBits}b signed=${signed} le=${lsbfirst}: ${value} -> ${back}`
  );
}
for (const le of [true, false]) {
  scalarRT(8, false, le, 0);
  scalarRT(8, false, le, 255);
  scalarRT(8, true, le, -128);
  scalarRT(8, true, le, 127);
  scalarRT(16, false, le, 0);
  scalarRT(16, false, le, 65535);
  scalarRT(16, true, le, -32768);
  scalarRT(16, true, le, 32767);
  scalarRT(32, false, le, 0);
  scalarRT(32, false, le, 4294967295);
  scalarRT(32, true, le, -2147483648);
  scalarRT(32, true, le, 2147483647);
}
{
  const spec = {
    sizeBits: 32,
    signed: true,
    lsbfirst: true,
    float: true,
    address: 0,
  };
  const bytes = XDF.encodeScalar(1.5, spec);
  const buf = new Uint8Array(4);
  buf.set(bytes, 0);
  ok(XDF.readScalar(buf, spec) === 1.5, 'float32 round-trip 1.5');
}

// ---- (f) flags ----
ok(XDF.readFlag(BIN, 0x20, 0x04) === true, 'flag 0x04 set');
ok(XDF.readFlag(BIN, 0x20, 0x08) === false, 'flag 0x08 clear');
ok(XDF.applyFlag(0x04, 0x08, true) === 0x0c, 'set bit 0x08 alongside 0x04');
ok(XDF.applyFlag(0x0c, 0x04, false) === 0x08, 'clear bit 0x04 leaves 0x08');
ok(XDF.applyFlag(0xff, 0x04, false) === 0xfb, 'clear one bit leaves the rest');

// ---- (g) tables ----
const boost = XDF.decodeTable(byTitle['Boost Row'], BIN, def.header);
ok(
  boost.rows === 1 && boost.cols === 4,
  `Boost Row geometry ${boost.rows}x${boost.cols}, want 1x4`
);
ok(
  JSON.stringify(boost.cells[0]) === JSON.stringify([2, 4, 6, 8]),
  `Boost Row cells = ${JSON.stringify(boost.cells[0])}, want [2,4,6,8]`
);

const fuel = byTitle['Fuel Map'];
const fmap = XDF.decodeTable(fuel, BIN, def.header);
ok(
  fmap.rows === 2 && fmap.cols === 3,
  `Fuel Map geometry ${fmap.rows}x${fmap.cols}, want 2x3`
);
ok(
  JSON.stringify(fmap.cells) ===
    JSON.stringify([
      [0, 1, 2],
      [3, 4, 5],
    ]),
  `Fuel Map cells = ${JSON.stringify(fmap.cells)}`
);
ok(
  XDF.tableCellAddress(fmap.embed, 1, 2) === 0x4a,
  `cell(1,2) addr = 0x${XDF.tableCellAddress(fmap.embed, 1, 2).toString(16)}, want 0x4a`
);
ok(XDF.tableCellAddress(fmap.embed, 0, 0) === 0x40, 'cell(0,0) addr');
{
  const enc = XDF.encodeTableCell(fuel, def.header, 1, 2, 50);
  ok(
    enc && enc.address === 0x4a && enc.raw === 150,
    `Fuel cell (1,2)=50 -> raw ${enc && enc.raw} @0x${enc && enc.address.toString(16)}`
  );
  const buf = new Uint8Array(BIN);
  buf.set(enc.bytes, enc.address);
  const re = XDF.decodeTable(fuel, buf, def.header);
  ok(
    re.cells[1][2] === 50,
    `Fuel cell (1,2) read back ${re.cells[1][2]}, want 50`
  );
  ok(
    re.cells[1][1] === 4 && re.cells[0][2] === 2,
    'editing one cell disturbed a neighbour'
  );
}

// ---- (h) parser robustness ----
let threw = false;
try {
  XDF.parseXdf('<NOTXDF></NOTXDF>');
} catch (e) {
  threw = e instanceof XDF.XdfParseError;
}
ok(threw, 'non-XDFFORMAT root should throw XdfParseError');
threw = false;
try {
  XDF.parseXdf(
    '<XDFFORMAT><XDFHEADER><openpassword>x</openpassword></XDFHEADER></XDFFORMAT>'
  );
} catch (e) {
  threw = /encrypted/i.test(e.message);
}
ok(threw, 'encrypted .xdf should be refused');
{
  const d = XDF.parseXdf(
    '<XDFFORMAT><XDFHEADER><deftitle>A &amp; B &lt;x&gt;</deftitle></XDFHEADER></XDFFORMAT>'
  );
  ok(d.header.deftitle === 'A & B <x>', `entity decode = ${d.header.deftitle}`);
}

const ax = (t, id) => t.axes.find((a) => a.id === id);

// ---- (i) legacy formats (flat v1.1, XML v0.50) ----
{
  const flat = [
    'XDF',
    '1.110000',
    '',
    '%%HEADER%%',
    '\t001005 DefTitle         ="Flat Test"',
    '\t001010 Author           ="tester"',
    '\t001030 BinSize          =0x8000',
    '\t001035 BaseOffset       =0',
    '\t002000 Category0        ="FuelMaps"',
    '%%END%%',
    '',
    '%%TABLE%%',
    '\t000002 UniqueID         =0x957',
    '\t040005 Title            ="Rev Limit"',
    '\t040100 Address          =0x10',
    '\t040200 ZEq              =X*40,TH|0|0|0|0|',
    '\t040300 Rows             =0x1',
    '\t040305 Cols             =0x2',
    '\t040350 XLabels          =(null)',
    '\t040354 XEq              =X,TH|0|0|0|0|',
    '%%END%%',
    '',
    '%%CONSTANT%%',
    '\t000002 UniqueID         =0x123',
    '\t020005 Title            ="Injector"',
    '\t020100 Address          =0x20',
    '\t020050 SizeInBits       =0x8',
    '\t020200 Equation         =X/2,TH|0|0|0|0|',
    '%%END%%',
  ].join('\r\n');

  ok(
    XDF.detectXdfFormat(flat) === 'flat',
    'flat text v1.1 is detected as flat'
  );
  const d = XDF.parseXdf(flat);
  ok(d.format === 'flat', `parsed format = ${d.format}`);
  ok(d.header.deftitle === 'Flat Test', `flat deftitle = ${d.header.deftitle}`);
  ok(d.items.length === 2, `flat item count = ${d.items.length}`);
  ok(d.mathFailures.length === 0, 'flat ",TH|..|" equations all compile');

  const t = d.items.find((i) => i.kind === 'table');
  ok(!!t, 'flat TABLE became an XDFTABLE');
  ok(
    ax(t, 'z').embed.address === 0x10,
    `flat table address = 0x${ax(t, 'z').embed.address.toString(16)}`
  );
  ok(
    ax(t, 'z').embed.colcount === 2 && ax(t, 'z').embed.rowcount === 1,
    'flat table geometry survives'
  );
  // the ",TH|..." tail is not part of the equation
  ok(
    ax(t, 'z').mathEquation === 'X*40',
    `flat ZEq stripped to "${ax(t, 'z').mathEquation}"`
  );
  ok(
    ax(t, 'x').embed.addressed === false,
    'flat label-only x axis is unaddressed'
  );

  const bin = new Uint8Array(0x8000);
  bin[0x10] = 3;
  bin[0x11] = 4;
  bin[0x20] = 10;
  const dec = XDF.decodeTable(t, bin, d.header);
  ok(
    dec.cells[0][0] === 120 && dec.cells[0][1] === 160,
    `flat table decodes through MATH = [${dec.cells[0]}]`
  );
  const c = d.items.find((i) => i.kind === 'constant');
  ok(
    XDF.decodeConstant(c, bin, d.header) === 5,
    'flat constant decodes through MATH'
  );
}

{
  // v0.50 has <address>/<indexsizebits> as children, no EMBEDDEDDATA
  const v050 = [
    '<XDFFORMAT version="0.50">',
    '  <XDFHEADER><deftitle>V050 Test</deftitle><baseoffset>0</baseoffset>',
    '    <DEFAULTS datasizeinbits="8" sigdigits="2" outputtype="1" signed="0" lsbfirst="0" float="0" />',
    '  </XDFHEADER>',
    '  <XDFTABLE uniqueid="0x1">',
    '    <title>Map</title>',
    '    <XDFAXIS id="x"><indexcount>2</indexcount><MATH equation="X"><VAR id="X" /></MATH></XDFAXIS>',
    '    <XDFAXIS id="y"><indexcount>1</indexcount><MATH equation="X"><VAR id="X" /></MATH></XDFAXIS>',
    '    <XDFAXIS id="z"><address>0x30</address><indexsizebits>8</indexsizebits>',
    '      <MATH equation="X*2"><VAR id="X" /></MATH></XDFAXIS>',
    '  </XDFTABLE>',
    '  <XDFCONSTANT uniqueid="0x2"><title>K</title><address>0x40</address>',
    '    <MATH equation="X+1"><VAR id="X" /></MATH></XDFCONSTANT>',
    '</XDFFORMAT>',
  ].join('\n');

  ok(XDF.detectXdfFormat(v050) === 'v050', 'XDF XML v0.50 is detected as v050');
  const d = XDF.parseXdf(v050);
  ok(d.format === 'v050', `parsed format = ${d.format}`);
  ok(d.items.length === 2, `v050 item count = ${d.items.length}`);
  const t = d.items.find((i) => i.kind === 'table');
  ok(
    ax(t, 'z').embed.address === 0x30,
    `v050 <address> became mmedaddress 0x${ax(t, 'z').embed.address.toString(16)}`
  );
  ok(
    ax(t, 'z').embed.colcount === 2 && ax(t, 'z').embed.rowcount === 1,
    'v050 geometry from x/y indexcount'
  );

  const bin = new Uint8Array(0x100);
  bin[0x30] = 5;
  bin[0x31] = 6;
  bin[0x40] = 9;
  const dec = XDF.decodeTable(t, bin, d.header);
  ok(
    dec.cells[0][0] === 10 && dec.cells[0][1] === 12,
    `v050 table decodes = [${dec.cells[0]}]`
  );
  const c = d.items.find((i) => i.kind === 'constant');
  ok(
    XDF.decodeConstant(c, bin, d.header) === 10,
    'v050 constant decodes through MATH'
  );
}

{
  // an axis without EMBEDDEDDATA must not throw
  const d = XDF.parseXdf(
    [
      '<XDFFORMAT version="1.50">',
      '  <XDFHEADER><deftitle>T</deftitle>',
      '    <DEFAULTS datasizeinbits="8" sigdigits="2" outputtype="1" signed="0" lsbfirst="0" float="0" />',
      '  </XDFHEADER>',
      '  <XDFTABLE uniqueid="0x1"><title>M</title>',
      '    <XDFAXIS id="x"><indexcount>1</indexcount><LABEL index="0" value="600" /></XDFAXIS>',
      '    <XDFAXIS id="y"><indexcount>1</indexcount></XDFAXIS>',
      '    <XDFAXIS id="z"><EMBEDDEDDATA mmedaddress="0x0" mmedelementsizebits="8" ',
      '      mmedrowcount="1" mmedcolcount="1" /><MATH equation="X"><VAR id="X" /></MATH></XDFAXIS>',
      '  </XDFTABLE>',
      '</XDFFORMAT>',
    ].join('\n')
  );
  ok(d.items.length === 1, 'label-only axis does not kill the file');
  ok(
    ax(d.items[0], 'x').embed.addressed === false,
    'label-only axis marked unaddressed'
  );
  ok(
    ax(d.items[0], 'x').labels.length === 1,
    'label-only axis keeps its LABELs'
  );
}

// ---- (j) checksums ----
// Repair the checksum of an edited image before flashing.
{
  const flat = [
    'XDF',
    '1.110000',
    '',
    '%%HEADER%%',
    '\t001005 DefTitle         ="CK"',
    '\t001030 BinSize          =0x100',
    '%%END%%',
    '',
    '%%CHECKSUM%%',
    '\t000002 UniqueID         =0x4968',
    '\t010005 Title            ="Main Checksum"',
    '\t010010 DataStart        =0x10',
    '\t010015 DataEnd          =0x13',
    '\t010025 StoreAddr        =0x20',
    '\t010030 CalcMethod       =0x0',
    '%%END%%',
  ].join('\r\n');

  const d = XDF.parseXdf(flat);
  const c = d.items.find((i) => i.kind === 'checksum');
  ok(!!c, 'flat %%CHECKSUM%% becomes a checksum item');
  ok(c.regions.length === 1, `checksum region count = ${c.regions.length}`);
  const r = c.regions[0];
  // DataEnd is inclusive in the flat format
  ok(
    r.datastart === 0x10 && r.datasize === 4,
    `region = 0x${r.datastart.toString(16)} + ${r.datasize}`
  );
  ok(
    r.storeaddress === 0x20,
    `store address = 0x${r.storeaddress.toString(16)}`
  );

  const bin = new Uint8Array(0x100);
  bin[0x10] = 0xff;
  bin[0x11] = 0x02;
  bin[0x12] = 0x03;
  bin[0x13] = 0x04;
  // 16-bit sum, not truncated to a byte
  const comp = XDF.computeChecksumRegion(r, bin);
  ok(comp.value === 0x108, `16-bit sum = 0x${comp.value.toString(16)}`);

  let v = XDF.verifyChecksumRegion(r, bin);
  ok(v.supported === true, 'calctype 0 is supported');
  ok(v.ok === false, 'an unwritten checksum does not verify');

  XDF.applyChecksumRegion(r, bin);
  ok(bin[0x20] === 0x01 && bin[0x21] === 0x08, 'checksum stored big-endian');
  v = XDF.verifyChecksumRegion(r, bin);
  ok(v.ok === true && v.stored === 0x108, 'checksum verifies after apply');

  bin[0x11] = 0x09;
  ok(
    XDF.verifyChecksumRegion(r, bin).ok === false,
    'an edit invalidates the checksum'
  );
  XDF.applyChecksumRegion(r, bin);
  ok(
    XDF.verifyChecksumRegion(r, bin).ok === true,
    'apply repairs the checksum'
  );

  const unknown = Object.assign({}, r, { calctype: 3 });
  const uv = XDF.verifyChecksumRegion(unknown, bin);
  ok(
    uv.supported === false && uv.ok === false,
    'an unsupported calctype reports unsupported, not ok'
  );
  const before = bin[0x20];
  XDF.applyChecksumRegion(unknown, bin);
  ok(bin[0x20] === before, 'an unsupported calctype writes nothing');

  const oob = Object.assign({}, r, { datastart: 0xf0, datasize: 0x80 });
  ok(
    XDF.computeChecksumRegion(oob, bin) === null,
    'out-of-range region returns null'
  );
  ok(
    XDF.verifyChecksumRegion(oob, bin).ok === false,
    'out-of-range region never passes'
  );
}

// ---- (k) BASEOFFSET applies to table cells ----
{
  const based = Object.assign({}, def.header, {
    baseOffset: { offset: 0x100, subtract: false },
  });
  const plain = XDF.decodeTable(fuel, BIN, def.header);
  const shifted = new Uint8Array(BIN.length + 0x100);
  shifted.set(BIN, 0x100);
  const moved = XDF.decodeTable(fuel, shifted, based);
  ok(
    JSON.stringify(moved.cells) === JSON.stringify(plain.cells),
    'base offset: a table decodes from base + address'
  );
  ok(
    XDF.tableCellAddress(moved.embed, 0, 0) ===
      XDF.tableCellAddress(plain.embed, 0, 0) + 0x100,
    'base offset: the decoded table reports resolved cell addresses'
  );
  const a = XDF.encodeTableCell(fuel, def.header, 1, 2, 50);
  const b = XDF.encodeTableCell(fuel, based, 1, 2, 50);
  ok(
    a && b && b.address === a.address + 0x100,
    'base offset: a cell is written at base + address'
  );
}

// ---- (l) column-major tables, float cells, counts taken from the axes ----
{
  const xml = `<XDFFORMAT version="1.60"><XDFHEADER><deftitle>t</deftitle></XDFHEADER>
  <XDFTABLE uniqueid="0x1"><title>ColMajor</title>
    <XDFAXIS id="x"><indexcount>3</indexcount><MATH equation="X"/></XDFAXIS>
    <XDFAXIS id="y"><indexcount>2</indexcount><MATH equation="X"/></XDFAXIS>
    <XDFAXIS id="z"><EMBEDDEDDATA mmedtypeflags="0x04" mmedaddress="0x10" mmedelementsizebits="8" mmedrowcount="2" mmedcolcount="3" /><MATH equation="X"/></XDFAXIS>
  </XDFTABLE>
  <XDFTABLE uniqueid="0x2"><title>AxisCounts</title>
    <XDFAXIS id="x"><indexcount>3</indexcount><MATH equation="X"/></XDFAXIS>
    <XDFAXIS id="y"><indexcount>2</indexcount><MATH equation="X"/></XDFAXIS>
    <XDFAXIS id="z"><EMBEDDEDDATA mmedaddress="0x10" mmedelementsizebits="8" /><MATH equation="X"/></XDFAXIS>
  </XDFTABLE>
  <XDFCONSTANT uniqueid="0x3"><title>Float</title>
    <EMBEDDEDDATA mmedtypeflags="0x10000" mmedaddress="0x20" mmedelementsizebits="32" /><MATH equation="X*2"/>
  </XDFCONSTANT>
</XDFFORMAT>`;
  const d = XDF.parseXdf(xml);
  const bin = new Uint8Array(64);
  // stored column by column: (r0c0, r1c0, r0c1, r1c1, r0c2, r1c2)
  [10, 20, 11, 21, 12, 22].forEach((v, i) => (bin[0x10 + i] = v));
  const cm = XDF.decodeTable(d.items[0], bin, d.header);
  ok(
    JSON.stringify(cm.cells) === '[[10,11,12],[20,21,22]]',
    `column-major 8-bit table reads by column: ${JSON.stringify(cm.cells)}`
  );
  const w = XDF.encodeTableCell(d.items[0], d.header, 1, 2, 99);
  ok(
    w && w.address === 0x15 && w.bytes.length === 1 && w.bytes[0] === 99,
    'column-major cell (1,2) is written at its own byte'
  );
  // every cell written back unchanged lands on its own byte
  const copy = bin.slice();
  for (let r = 0; r < 2; r++)
    for (let c = 0; c < 3; c++) {
      const e = XDF.encodeTableCell(d.items[0], d.header, r, c, cm.cells[r][c]);
      copy.set(e.bytes, e.address);
    }
  ok(
    copy.every((b, i) => b === bin[i]),
    'column-major table written back unchanged leaves the image alone'
  );

  const ac = XDF.decodeTable(d.items[1], bin, d.header);
  ok(
    JSON.stringify(ac.cells) === '[[10,20,11],[21,12,22]]',
    `row pitch uses the x-axis count when Z omits it: ${JSON.stringify(ac.cells)}`
  );
  const aw = XDF.encodeTableCell(d.items[1], d.header, 1, 0, 5);
  ok(
    aw &&
      aw.address === 0x13 &&
      aw.address === XDF.tableCellAddress(ac.embed, 1, 0),
    'a cell is written where it was read when Z omits its counts'
  );

  new DataView(bin.buffer).setFloat32(0x20, 1.25, false);
  ok(
    XDF.decodeConstant(d.items[2], bin, d.header) === 2.5,
    'typeflag 0x10000 reads a float'
  );
  const fw = XDF.encodeConstant(d.items[2], 2.5, d.header);
  ok(
    fw && new DataView(fw.bytes.buffer).getFloat32(0, false) === 1.25,
    'a float written back unchanged keeps its fraction'
  );
}

// ---- report ----
if (fails.length) {
  console.error(`xdf: ${fails.length} FAILED`);
  for (const f of fails) console.error('  x ' + f);
  process.exit(1);
}
console.log(
  'xdf OK: parsed 6 items, header/defaults/categories, scaling decode, ' +
    'value round-trips (signed/unsigned/LE/BE/float), flags, 1D+2D tables & cell strides, ' +
    'encrypted/entity guards, legacy flat-v1.1 + XML-v0.50 upconvert, label-only axes, ' +
    'checksum sum16 verify/apply/repair'
);
