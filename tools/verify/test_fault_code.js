#!/usr/bin/env node
// Checks a fault text's leading hex token is its code only when it is the fault's own number.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const R = path.join(__dirname, '..', '..', 'app', 'renderer');
let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

const ctx = {
  console,
  lang: () => 'en',
  ENV_NO_UNIT: '-',
  // no fetching
  HF_MIRRORS: [],
  hfFolderMirrors: () => [],
  window: {
    // per-module and shared fault codes
    BMW_FAULT_DB_SCOPED: { ms450ds0: { '27DA': 'Alternator BSD fault' } },
    BMW_FAULT_DB: { '5DC2': 'Steering angle sensor' },
  },
};
vm.createContext(ctx);
for (const f of ['core/translate.js', 'screens/module/faults.js'])
  vm.runInContext(fs.readFileSync(path.join(R, f), 'utf8'), ctx, {
    filename: f,
  });
const call = (expr) => vm.runInContext(expr, ctx);
ctx.c = null;
const fields = (c, sgbd) => {
  ctx.c = c;
  return call(`faultFields(c, ${JSON.stringify(sgbd || '')})`);
};
const code = (loc, hex, nr) => {
  ctx.c = { loc, hex, nr };
  return call('bmwCode(c.loc, c.hex, c.nr)');
};

// ---- the fault's own number is the code ----
{
  assert.strictEqual(
    code('27DA BSD-Generator', [0x27, 0xda, 0x19], 10202),
    '27DA'
  );
  assert.strictEqual(
    code('2761 Sekundärluftsystem', '27-61-19', '10081'),
    '2761'
  );
  assert.strictEqual(code('0E5 Drosselklappe', '', 229), '0E5');
  // fault word plus index: the word decides
  assert.strictEqual(code('27C3 Lambdasonde', '27-C3', 31), '27C3');
  ok("a text leading with the fault's own number: that number");
}

// ---- not the default row, a word, or another fault's ----
{
  // default row: the fault's own code
  assert.strictEqual(
    code('FFFF unbekannter Fehlerort', [0x1f, 0x27, 0x2d], 7975),
    '1F27',
    'an unknown fault is shown under FFFF'
  );
  // words made of A-F
  for (const [text, nr, want] of [
    ['ACC-relevanter Fehler DSC', 0x5d17, '5D17'],
    ['DDE-Hauptrelais', 0x3510, '3510'],
    ['ADC Spannungsteiler Ubat nicht ok', 0x9c41, '9C41'],
    ['CBD -Block - CRC Fehler', 0x93d3, '93D3'],
    // one text shared by several faults
    ['4214 Freigabeleitung zum CAS, Ansteuerung', 0x4219, '4219'],
  ]) {
    const word = [nr >> 8, nr & 0xff, 0x21];
    assert.strictEqual(code(text, word, nr), want, `"${text}" under ${want}`);
  }
  // a one-byte location has no code
  ctx.c = { loc: 'ADF', nr: 0x6b };
  assert.strictEqual(call('bmwTextCode(c.loc, "", c.nr)'), null);
  ok(
    "the default row, a word of A-F and another fault's number are not the code"
  );
}

// ---- what the fault list shows ----
{
  const known = fields(
    {
      F_ORT_TEXT: '27DA BSD-Generator',
      F_HEX_CODE: [0x27, 0xda, 0x19],
      F_ORT_NR: 10202,
    },
    'ms450ds0'
  );
  assert.strictEqual(known.code, '27DA');
  assert.strictEqual(known.name, '27DA Alternator BSD fault');

  // an unknown fault keeps its number and the module's text
  const unknown = fields(
    {
      F_ORT_TEXT: 'FFFF unbekannter Fehlerort',
      F_HEX_CODE: [0x1f, 0x27, 0x2d],
      F_ORT_NR: 7975,
    },
    'ms450ds0'
  );
  assert.strictEqual(
    unknown.code,
    '1F27',
    'an unknown DME fault lost its number'
  );
  assert.strictEqual(unknown.name, 'FFFF unbekannter Fehlerort');
  assert.strictEqual(unknown.hex, '1F-27-2D');

  // no own codespace: a known 16-bit number is a code, else the location byte
  assert.strictEqual(
    fields({ F_ORT_TEXT: 'Lenkwinkelsensor', F_ORT_NR: 0x5dc2 }, 'dsc').code,
    '5DC2'
  );
  assert.strictEqual(
    fields(
      { F_ORT_TEXT: 'Sensorstrom ausserhalb Toleranz', F_ORT_NR: 0x0b3f },
      'lws5'
    ).code,
    '0B'
  );
  ok("the list shows the fault's own number, known or not");
}

console.log(`test_fault_code: ${passed} checks passed`);
