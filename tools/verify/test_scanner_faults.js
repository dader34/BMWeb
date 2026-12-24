#!/usr/bin/env node
// Checks the Scanner's Errors window matches the reference tool on captured answers.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const fx = require(path.join(__dirname, 'fixtures/scanner-faults.json'));
const data = require('../../app/renderer/screens/scanner/scanner-data.js');
const proc = require('../../app/renderer/screens/scanner/scanner-proc.js');
const pack = require('./scanner_pack.js').scannerPackOrSkip('scanner faults');
Object.assign(global, data, proc, {
  SCANNER_FAULT_TEXTS: pack.faultTexts,
  SCANNER_FAULT_ALPHABET: pack.faultAlphabet,
});
const f = require('../../app/renderer/screens/scanner/scanner-faults.js');

const hex = (a) => a.map((b) => b.toString(16).padStart(2, '0')).join(' ');
const parse = (s) => s.split(' ').map((x) => parseInt(x, 16));
const link = {
  ds2: async (addr, payload) => {
    const a = fx.answers[hex([addr, payload.length + 3, ...payload])];
    if (!a) throw new Error('silent');
    return parse(a);
  },
  kwp: async (addr, payload) => {
    const a = fx.answers[hex([0xb8, addr, 0xf1, payload.length, ...payload])];
    if (!a) throw new Error('silent');
    return parse(a);
  },
  sleep: async () => {},
};
const identOf = (m) => {
  const a = fx.answers[hex([m.address, 4, 0])];
  return a ? parse(a) : null;
};

const unit = (name) => data.SCANNER_MODULES.find((x) => x.name === name);

/** A DS2 answer: address, length, status A0, data, checksum. */
const ds2Answer = (addr, bytes) => {
  const r = [addr, bytes.length + 4, 0xa0, ...bytes];
  return [...r, r.reduce((a, b) => a ^ b, 0)];
};

/** Data bytes that differ in every place: 10, 11, 12 ... */
const run = (n, from = 0x10) => Array.from({ length: n }, (_, i) => from + i);

/**
 * The engine and brake units on DS2: what the fault window asks, and which
 * bytes are code and parameter. `count` is the answer the count comes from.
 */
const DS2_LISTS = [
  {
    what: 'an engine unit gives one fault per block',
    unit: 'DME',
    alg: 1,
    answers: {
      '04 00': [2, 0x0a, 0x41],
      '04 01': [2, ...run(15)],
      '04 02': [2, ...run(15, 0x40)],
      '14 00': [1, 0x0b, 0x01],
      '14 01': [1, ...run(9, 0x60)],
    },
    errors: [
      [0x10, 0x11],
      [0x40, 0x41],
    ],
    shadow: [[0x60, 0x61]],
  },
  {
    what: 'an engine unit with algorithm 1C lists all in one block, 11 bytes each',
    unit: 'DME',
    alg: 0x1c,
    answers: { '04 00': [2], '04 01': [2, ...run(22)] },
    errors: [
      [0x10, 0x11],
      [0x1b, 0x1c],
    ],
    shadow: null,
  },
  {
    what: 'a brake unit lists all in one block, 5 bytes each',
    unit: 'ABS',
    alg: 5,
    answers: { '04 01': [2, ...run(10)] },
    errors: [
      [0x10, 0x12],
      [0x15, 0x17],
    ],
    shadow: null,
  },
  {
    what: 'a brake unit without a count byte lists 3 bytes each',
    unit: 'ABS',
    alg: 1,
    packed: true,
    answers: {
      '04 01': run(9),
      '14 00': [2],
      '14 01': run(6, 0x20),
    },
    errors: [
      [0x10, 0x11],
      [0x13, 0x14],
      [0x16, 0x17],
    ],
    shadow: [
      [0x20, 0x21],
      [0x23, 0x24],
    ],
  },
];

async function ds2Lists() {
  const link = (addr, answers, sent) => ({
    ds2: async (to, payload) => {
      assert.strictEqual(to, addr);
      sent.push(hex(payload));
      const a = answers[hex(payload)];
      if (!a) throw new Error('silent');
      return ds2Answer(addr, a);
    },
    kwp: async () => assert.fail('a DS2 unit is asked in KWP2000'),
    sleep: async () => {},
  });
  const pairs = (list) => list && list.map((x) => [x.code, x.param]);
  for (const c of DS2_LISTS) {
    const m = unit(c.unit);
    const sent = [];
    const got = await f.scannerReadFaultList(
      link(m.address, c.answers, sent),
      m,
      {
        kwp: false,
        raw: null,
        alg: c.alg,
      }
    );
    assert.deepStrictEqual(pairs(got.errors), c.errors, c.what);
    assert.deepStrictEqual(pairs(got.shadow), c.shadow, c.what + ', shadow');
    checkProgram(c, m);
    console.log('  ok   DS2: ' + c.what);
  }
  for (const [name, head] of [
    ['DME', '04 00'],
    ['ABS', '04 01'],
  ]) {
    const m = unit(name);
    const how = { kwp: false, raw: null, alg: 1 };
    // no faults, and a unit that refuses to say
    let r = await f.scannerReadFaultList(
      link(m.address, { [head]: [0] }, []),
      m,
      how
    );
    assert.deepStrictEqual(r.errors, [], `${name} empty`);
    r = await f.scannerReadFaultList(link(m.address, {}, []), m, how);
    assert.strictEqual(r.errors, null, `${name} silent`);
    // the texts are the KWP2000 unit's: none for a DS2 unit, and no marker
    const t = f.scannerFaultText(name, 0, 0x41, false, { kwp: false });
    assert.deepStrictEqual(t, {
      text: 'Error number 00',
      state: 3,
      known: false,
    });
  }
  assert.strictEqual(f.scannerFaultText('DME', 0x27c3, 0x41).state, 2);
}

/** The original program's own list routine must read the same bytes. */
function checkProgram(c, m) {
  const cases = require('./x86-scanner-cases.js');
  if (!fs.existsSync(cases.IMAGE)) {
    console.log('  skip the check against the program: no program image');
    return;
  }
  const {
    ScannerEngine,
  } = require('../../app/renderer/screens/scanner/scanner-engine.js');
  const LIST_ROUTINE = 0x6b6f18;
  const FORM = { size: 0x100000, pointer: 0x8dda38, algorithm: 0x2b8 };
  const UNIT = { address: 0x580, flags: 0x58c, noCountByte: 0x80 };
  const e = new ScannerEngine(new Uint8Array(fs.readFileSync(cases.IMAGE)));
  for (const [kind, want, code, param] of [
    [0, c.errors, 0x2c0, 0x360],
    [1, c.shadow, 0x408, 0x4a8],
  ]) {
    if (!want) continue;
    e.reset();
    e.onSend = ({ dest, word, payload }) => {
      const t = proc.scannerWordTelegram(word, payload);
      const a = c.answers[hex(t.pl)];
      return a ? ds2Answer(dest, a) : null;
    };
    const top = e.alloc(FORM.size);
    e.w32(FORM.pointer, top);
    e.w32(top + FORM.algorithm, c.alg);
    e.w32(top + UNIT.address, m.address);
    e.w32(top + UNIT.flags, c.packed ? UNIT.noCountByte : 0);
    e.call(LIST_ROUTINE, {
      eax: top,
      edx: 1,
      ecx: want.length,
      stack: [e.pstr(m.name), kind],
    });
    assert.deepStrictEqual(
      want.map((_, i) => [
        e.r32(top + code + 4 * (i + 1)),
        e.r32(top + param + 4 * (i + 1)),
      ]),
      want,
      `${c.what}, as the program reads it`
    );
  }
}

(async () => {
  let n = 0;
  for (const [name, want] of Object.entries(fx.expected)) {
    const m = unit(name);
    const raw = identOf(m);
    const res = await f.scannerReadFaultList(link, m, { kwp: !raw, raw });
    for (const kind of ['errors', 'shadow']) {
      const got = (res[kind] || []).map((x) => {
        const t = f.scannerFaultText(name, x.code, x.param, kind === 'shadow');
        return {
          code: x.code
            .toString(16)
            .toUpperCase()
            .padStart(x.code >= 0x100 ? 4 : 2, '0'),
          param: x.param.toString(16).toUpperCase().padStart(2, '0'),
          text: t.text,
          state: t.state,
        };
      });
      assert.deepStrictEqual(got, want[kind], `${name} ${kind}`);
      n += got.length;
    }
    console.log(
      `  ok   ${name}: ${want.errors.length} fault(s), ${want.shadow.length} in the shadow memory, as the reference shows them`
    );
  }
  await ds2Lists();
  assert.strictEqual(f.scannerFaultCode(0x32), '32 [ 050 ]');
  assert.strictEqual(f.scannerFaultCode(0x27c3), '27C3 [ 10179 ]');
  assert.strictEqual(
    f.scannerFaultText('IKE', 0x07, 0).text,
    'Error number 07'
  );
  console.log(`ALL PASS (${n} faults)`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
