// The INPA VM applies operators, number formats, arguments and out-parameters as INPA does.

const assert = require('assert');
const path = require('path');

global.window = global;
global.Best2Codec = require(
  path.join(__dirname, '..', '..', 'app/renderer/core/bestvm/codec.js')
).Best2Codec;
const { loadClassic } = require('./lib/load_classic.js');
const { IpoVm, FeedHost } = loadClassic('core/ipovm/');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

const K = (v) => ({
  op: 'const',
  t: typeof v === 'string' ? 's' : Number.isInteger(v) ? 'i' : 'd',
  v,
});
const V = (n, sc = 0, ref = false) =>
  ref ? { op: 'var', n, sc, ref: true } : { op: 'var', n, sc };
const R = (n, kind = 0) => ({ op: 'procref', kind, n });
const S = (n, sc = 0, ref = false) =>
  ref ? { op: 'store', n, sc, ref: true } : { op: 'store', n, sc };
const OP = (name) => ({ op: 'binop', name });
const CALL = (name) => ({ op: 'call', name });
const USER = (n) => ({ op: 'calluser', n });
const F = { op: 'frame' };

/** Run `main` live against fed results and return the VM. */
function live(procs, byid, results) {
  for (const toks of Object.values(procs))
    toks.forEach((t, i) => {
      t.at = i * 4;
    });
  const host = new FeedHost();
  host.feed(results || {});
  const vm = new IpoVm({ procs, byid: byid || {} }, { host, wireJobs: true });
  const step = vm.stepStart('main');
  assert.strictEqual(step.kind, 'done');
  return vm;
}

// ---- operators ----
{
  const vm = live({
    main: [
      K(0),
      S(1),
      V(1),
      OP('not'),
      S(2), // g2 = !g1
      K(0x1a5),
      K(0x100),
      OP('band'),
      S(3),
      K(5),
      K(2),
      OP('bor'),
      S(4),
      K(5),
      K(1),
      OP('bxor'),
      S(5),
      K(1),
      K(0),
      OP('xor'),
      S(6),
    ],
  });
  assert.strictEqual(vm.globals.get(2), true, '!0');
  assert.strictEqual(vm.globals.get(3), 0x100, '0x1a5 & 0x100');
  assert.strictEqual(vm.globals.get(4), 7, '5 | 2');
  assert.strictEqual(vm.globals.get(5), 4, '5 ^ 1');
  assert.strictEqual(vm.globals.get(6), true, '1 ^^ 0');
  ok('!, &, |, ^ and ^^ compute their values');
}
{
  // digitalout(!x, row, col, on, off): the `!` takes one operand only
  const vm = live(
    {
      main: [
        F,
        R(1),
        K('STAT_LAMPE'),
        K(1),
        CALL('INPAapiResultDigital'),
        F,
        V(1),
        OP('not'),
        K(4),
        K(29),
        K('on'),
        K('off'),
        CALL('digitalout'),
      ],
    },
    {},
    { STAT_LAMPE: '0' }
  );
  const el = vm.out.lines[0].elements[0];
  assert.deepStrictEqual(
    { t: el.t, s: el.s, row: el.row, col: el.col },
    { t: 'lamp', s: 'on', row: 4, col: 29 }
  );
  ok('an inverted lamp lights when its result is 0');
}
{
  // if ((x & 256) == 0) g2 = 1 else g2 = 2
  const toks = [
    F,
    R(1),
    K('STAT_WORT'),
    K(1),
    CALL('INPAapiResultInt'),
    V(1),
    K(256),
    OP('band'),
    K(0),
    OP('eq'),
    { op: 'jfalse' },
    K(1),
    S(2),
    { op: 'jump' },
    K(2),
    S(2),
    { op: 'ret' },
  ];
  toks[10].to = 14 * 4;
  toks[13].to = 16 * 4;
  const set = live(
    { main: toks.map((t) => ({ ...t })) },
    {},
    { STAT_WORT: '256' }
  );
  assert.strictEqual(set.globals.get(2), 2, 'bit set');
  const clear = live(
    { main: toks.map((t) => ({ ...t })) },
    {},
    { STAT_WORT: '255' }
  );
  assert.strictEqual(clear.globals.get(2), 1, 'bit clear');
  ok('a bit test on a result branches on the bit');
}

// ---- formats ----

/** realtostring(g1 real result, fmt, ->g2) against STAT_U_WERT 12.4689. */
function realText(fmt) {
  const vm = live(
    {
      main: [
        F,
        R(1),
        K('STAT_U_WERT'),
        K(1),
        CALL('INPAapiResultAnalog'),
        F,
        V(1),
        K(fmt),
        R(2),
        CALL('realtostring'),
      ],
    },
    {},
    { STAT_U_WERT: '12.4689' }
  );
  return asText(vm.globals.get(2));
}

/** INPAapiResultText(->g1, key, 1, fmt) against one fed data set. */
function resultText(key, fmt, set, types) {
  const feed = new Map(Object.entries(set));
  feed.sets = [{}, set];
  if (types) feed.types = [{}, types];
  const vm = live(
    { main: [F, R(1), K(key), K(1), K(fmt), CALL('INPAapiResultText')] },
    {},
    feed
  );
  return asText(vm.globals.get(1));
}

/** A stored value's text. */
function asText(v) {
  return v && typeof v === 'object' ? v.s : v;
}

{
  assert.strictEqual(realText('5.2'), '12.47');
  assert.strictEqual(realText('8.2'), '   12.47', 'the width pads on the left');
  assert.strictEqual(realText('10.0'), '        12');
  assert.strictEqual(realText('10'), '12.468900', 'no decimals named: %lf');
  assert.strictEqual(realText(''), '12.468900', 'empty format: %lf');
  assert.strictEqual(realText(' 3.1 '), '12.5', 'spaces around the format');
  ok('realtostring prints width and decimals, and six decimals by default');
}
{
  const vm = live({ main: [F, V(9), K('3.1'), R(3), CALL('realtostring')] });
  assert.strictEqual(vm.globals.get(3), '0.0', 'realtostring of an unset real');
  ok('an unset real prints as zero');
}
{
  const set = {
    STAT_U_WERT: 12.4689,
    STAT_NAME: 'MS43',
    STAT_N: 42,
    STAT_NEG: -3,
  };
  assert.strictEqual(resultText('STAT_U_WERT', '3.1R', set), '12.5');
  assert.strictEqual(resultText('STAT_U_WERT', '8.2R', set), '   12.47');
  assert.strictEqual(resultText('STAT_U_WERT', '-8.2R', set), '12.47   ');
  assert.strictEqual(resultText('STAT_U_WERT', '8R', set), '      12');
  assert.strictEqual(resultText('STAT_U_WERT', 'R', set), '12.468900');
  assert.strictEqual(resultText('STAT_U_WERT', '.3ER', set), '1.247E+001');
  assert.strictEqual(resultText('STAT_N', '6.2R', set), ' 42.00');
  ok('a real result format applies decimals, width and alignment');

  assert.strictEqual(resultText('STAT_NAME', '-8T', set), 'MS43    ');
  assert.strictEqual(resultText('STAT_NAME', '8T', set), '    MS43');
  assert.strictEqual(resultText('STAT_NAME', '6.2T', set), '    MS');
  assert.strictEqual(resultText('STAT_NAME', ' ', set), 'MS43');
  assert.strictEqual(resultText('STAT_N', '-4T', set), '42  ');
  ok('a text result format pads, aligns and cuts');

  assert.strictEqual(resultText('STAT_N', '6L', set), '    42');
  assert.strictEqual(resultText('STAT_N', '-6L', set), '42    ');
  assert.strictEqual(resultText('STAT_N', '6.4L', set), '  0042');
  assert.strictEqual(resultText('STAT_NEG', '4I', set), '  -3');
  assert.strictEqual(resultText('STAT_NEG', 'B', set), '253');
  assert.strictEqual(resultText('STAT_N', '04X', set), '002A');
  assert.strictEqual(resultText('STAT_N', '4X', set), '  2A');
  assert.strictEqual(resultText('STAT_U_WERT', '4L', set), '  12');
  ok('an integer result format wraps to its type and pads');

  assert.strictEqual(resultText('STAT_FEHLT', '8.2R', set), '');
  assert.strictEqual(resultText('STAT_NAME', '6L', set), 'MS43');
  ok('a missing result, or text that is no number, is left as it is');

  const real = { STAT_U_WERT: 8, STAT_GANZ: 8 };
  assert.strictEqual(
    resultText('STAT_U_WERT', '', { STAT_U_WERT: 12.4689 }, real),
    '1.246890E+001'
  );
  assert.strictEqual(
    resultText('STAT_GANZ', '', { STAT_GANZ: 12 }, real),
    '1.200000E+001'
  );
  assert.strictEqual(resultText('STAT_GANZ', '', { STAT_GANZ: 12 }), '12');
  ok('plain text of a result known to be real is exponent form');
}

// ---- arguments by position ----

/** g9 = g9 + n: an index in a variable that started unset. */
const COUNT = (n) => [V(9), K(n), OP('add'), S(9)];

{
  const vm = live({
    main: [...COUNT(1), F, R(2), K('abcdef'), V(9), K(2), CALL('midstr')],
  });
  assert.strictEqual(vm.globals.get(2), 'bc');
  ok('midstr takes its start from a counted variable');
}
{
  const vm = live({
    main: [
      ...COUNT(3),
      F,
      K('zeile'),
      V(9),
      K(7),
      CALL('textout'),
      F,
      V(9),
      K(11),
      K('kopf'),
      CALL('text'),
      F,
      K(0),
      K('box'),
      V(9),
      K(5),
      K(0),
      K(0),
      CALL('userboxftextout'),
    ],
  });
  const cells = vm.out.lines[0].elements.map((e) => [e.s, e.row, e.col]);
  assert.deepStrictEqual(cells, [
    ['zeile', 3, 7],
    ['kopf', 3, 11],
    ['box', 3, 5],
  ]);
  ok('text lands on the row a counted variable names');
}
{
  // the key and the set number both come from variables that started unset
  const feed = new Map([['STAT_A', 'x']]);
  feed.sets = [{}, { STAT_A: 'eins' }, { STAT_A: 'zwei' }];
  const vm = live(
    {
      main: [
        ...COUNT(2),
        V(8),
        K('STAT_A'),
        OP('add'),
        S(8),
        F,
        R(1),
        V(8),
        V(9),
        K(''),
        CALL('INPAapiResultText'),
      ],
    },
    {},
    feed
  );
  assert.strictEqual(asText(vm.globals.get(1)), 'zwei');
  ok('a result read takes its key and set from variables');
}
{
  let now = 1000;
  const vm = new IpoVm(
    {
      procs: {
        main: [
          ...COUNT(2),
          F,
          V(9),
          K(500),
          CALL('settimer'),
          F,
          V(9),
          R(3),
          CALL('testtimer'),
        ].map((t, i) => ({ ...t, at: i * 4 })),
      },
      byid: {},
    },
    { host: new FeedHost(), wireJobs: true }
  );
  vm.now = () => now;
  vm.stepStart('main');
  assert.deepStrictEqual([...vm.timers.keys()], [2], 'timer 2 is armed');
  assert.strictEqual(vm.globals.get(3), 0);
  now = 1600;
  vm.stepStartRange('main', 8, 12);
  assert.strictEqual(vm.globals.get(3), 1);
  ok('a timer is named by a counted variable');
}
{
  // StructureByte(handle, offset, value) with offset and value in variables
  const vm = live({
    main: [
      ...COUNT(3),
      F,
      R(1),
      K(8),
      CALL('CreateStructure'),
      F,
      K(0),
      CALL('SetStructureMode'),
      F,
      V(1),
      V(9),
      V(9),
      CALL('StructureByte'),
      F,
      K(1),
      CALL('SetStructureMode'),
      F,
      V(1),
      V(9),
      R(2),
      CALL('StructureByte'),
    ],
  });
  assert.deepStrictEqual([...vm.structs.get(1).buf], [0, 0, 0, 3, 0, 0, 0, 0]);
  assert.strictEqual(vm.globals.get(2), 3);
  ok('a structure byte goes to the offset a counted variable names');
}
{
  const vm = new IpoVm(
    {
      procs: {
        main: [
          ...COUNT(250),
          F,
          V(9),
          CALL('builtin_1b'),
          F,
          K(40),
          CALL('builtin_1b'),
        ].map((t, i) => ({ ...t, at: i * 4 })),
      },
      byid: {},
    },
    { host: new FeedHost(), wireJobs: true }
  );
  const first = vm.stepStart('main');
  assert.deepStrictEqual([first.kind, first.ms], ['wait', 250]);
  const second = vm.resume();
  assert.deepStrictEqual([second.kind, second.ms], ['wait', 40]);
  ok('delay waits as long as its variable says');
}

// ---- result sets ----
{
  const host = new FeedHost();
  const feed = new Map([
    ['JOB_STATUS', 'OKAY'],
    ['STAT_A', 'eins'],
  ]);
  feed.sets = [{}, { JOB_STATUS: 'OKAY', STAT_A: 'eins' }];
  host.feed(feed);
  assert.strictEqual(host.result('STAT_A', { set: 1 }), 'eins');
  assert.strictEqual(host.result('STAT_A', { set: 2 }), '');
  assert.strictEqual(host.result('STAT_A', { set: 2, integer: true }), 0);
  assert.strictEqual(host.raw('STAT_A', { set: 2 }), undefined);
  assert.strictEqual(host.result('STAT_A', { set: -1 }), '');
  assert.strictEqual(host.result('JOB_STATUS', { set: 2 }), 'OKAY');
  assert.strictEqual(host.result('STAT_A'), 'eins', 'no set named: any set');
  ok('a set number past the last set reads empty');
}

{
  // f(inout x) { INPAapiResultText(x, "ECU", 1, "") }   main: f(g1)
  const vm = live(
    {
      main: [F, R(1), USER(7)],
      f: [F, V(0, 2), K('ECU'), K(1), K(''), CALL('INPAapiResultText')],
    },
    { 'func:7': 'f' },
    { ECU: 'MS43' }
  );
  assert.strictEqual(vm.globals.get(1).s, 'MS43');
  ok('a result read into a forwarded parameter reaches the caller');
}
{
  // g(inout y) { y = "set" }  f(inout x) { g(x) }  main: f(g1)
  const vm = live(
    {
      main: [F, R(1), USER(7)],
      f: [F, V(0, 2), USER(8)],
      g: [K('set'), S(0, 2, true)],
    },
    { 'func:7': 'f', 'func:8': 'g' }
  );
  assert.strictEqual(vm.globals.get(1), 'set');
  ok('a parameter forwarded through two functions is written');
}
{
  // f(inout s) { midstr(s, s, 1, 3) }: the same slot as destination and source
  const vm = live(
    {
      main: [K('abcdef'), S(1), F, R(1), USER(7)],
      f: [F, V(0, 2), V(0, 2), K(1), K(3), CALL('midstr')],
    },
    { 'func:7': 'f' }
  );
  assert.strictEqual(vm.globals.get(1), 'bcd');
  ok('midstr writes through a forwarded destination and reads its source');
}
{
  // f(in s, inout n) { strlen(n, s) }: a by-value parameter stays a value
  const vm = live(
    {
      main: [F, K('hello'), R(1), USER(7)],
      f: [F, V(1, 2), V(0, 2), CALL('strlen')],
    },
    { 'func:7': 'f' }
  );
  assert.strictEqual(vm.globals.get(1), 5);
  ok('a by-value argument beside a forwarded one is still read as a value');
}

// ---- input dialogs ----
{
  const ask = (n, args) => {
    const vm = new IpoVm({
      procs: { main: [{ op: 'frame' }, ...args, { op: 'call', n }] },
      byid: {},
    });
    vm.wireJobs = true;
    return vm.stepStart('main');
  };
  const S = (v) => ({ op: 'const', t: 's', v });
  const D = (v) => ({ op: 'const', t: 'd', v });
  const OUT = { op: 'procref', kind: 0, n: 1 };
  const num = ask(0x40, [OUT, S('Titel'), S('Wert'), D(2.5), D(9.5)]);
  assert.strictEqual(num.kind, 'input');
  assert.deepStrictEqual([num.lo, num.hi], [2.5, 9.5]);
  ok('inputnum takes its bounds by position');
  for (const n of [0x39, 0x3a])
    assert.notStrictEqual(ask(n, [OUT, S('a.frm'), S('Form')]).kind, 'input');
  ok('loading a print form asks the user nothing');
}

// ---- offline: the cases ipo_vm.py runs too ----
for (const c of require('./fixtures/ipo-vm-offline.json')) {
  const vm = new IpoVm({ procs: c.procs, byid: c.byid || {} });
  const out = vm.run('main');
  for (const [slot, want] of Object.entries(c.globals || {}))
    assert.strictEqual(asText(vm.globals.get(Number(slot))), want, c.name);
  if (c.lines)
    assert.deepStrictEqual(
      out.lines.map((l) => l.elements),
      c.lines,
      c.name
    );
  ok(`offline: ${c.name}`);
}

console.log(`ipo-vm-live: ${passed} checks passed`);
