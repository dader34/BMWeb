// Checks real INPA sources compile as INPA compiles them, run in the VM, and survive encoding to .IPO.
// The twin section skips without vendor/.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SGDAT = path.join(ROOT, 'vendor', 'EC-APPS', 'INPA', 'SGDAT');

global.window = global;
const { loadClassic } = require('./lib/load_classic.js');
const F = loadClassic('core/ipofile/');
const { IpoVm } = loadClassic('core/ipovm/');

let passed = 0;
const failed = [];

/**
 * Run one check, recording a failure instead of stopping.
 * @param {string} what
 * @param {function(): void} body
 */
function check(what, body) {
  try {
    body();
    passed++;
    if (process.env.V) console.log('  ok', what);
  } catch (err) {
    failed.push(what);
    console.log(
      `  FAIL  ${what}\n        ${String(err.message).slice(0, 400)}`
    );
  }
}

/** Compile a source that must compile. */
function compile(src, opts) {
  const r = F.ipofCompileSource(src, { name: 't', ...opts });
  assert.deepStrictEqual(
    r.errors.map((e) => e.text),
    []
  );
  return r.exec;
}

/** Encode an exec to .IPO bytes and decode it again. */
function reload(exec) {
  return F.ipofDecodeExec(F.ipofEncode(exec), 't');
}

/** The texts one proc shows in a live run. */
function shown(exec, proc) {
  const seen = [];
  const vm = new IpoVm(exec, { wireJobs: true, onText: (t) => seen.push(t) });
  let step = vm.stepStart(proc);
  for (let n = 0; step.kind !== 'done' && n < 50; n++) step = vm.resume();
  return vm.out.lines
    .flatMap((l) => l.elements)
    .map((e) => String(e.text ?? e.label ?? ''))
    .filter(Boolean)
    .concat(seen.map(String));
}

/** A proc's constants as [type, value]. */
const consts = (toks) =>
  toks.filter((t) => t.op === 'const').map((t) => [t.t, t.v]);

/** Filler procs: a decoder wants at least three declarations. */
const TAIL = '\ninpainit() { }\ninpaexit() { }\n';

// ---- 1. source text ----
check('a backslash in a string is itself', () => {
  const e = compile('f() { text(1,1,"..\\new\\ediabas\\temp"); }');
  assert.strictEqual(consts(e.procs.f)[2][1], '..\\new\\ediabas\\temp');
});
check('a number may start with its decimal point', () => {
  const e = compile('real r;\nf() { r = .25; }');
  assert.deepStrictEqual(consts(e.procs.f), [['d', 0.25]]);
});
check('an include inside a comment is not asked for', () => {
  compile('/*\n#include "gone.h"\n*/\nf() { }');
});
check('prototypes in the script are declarations', () => {
  const e = compile(
    'extern stop();\n' +
      'import32 "C" lib "kernel32::GetTickCount" Ticks(in: int a, returns: long t);\n' +
      'long n;\nf() { stop(); Ticks(1, n); }'
  );
  const f = e.procs.f;
  assert.ok(f.some((t) => t.op === 'call' && t.n === 0x14));
  const at = f.findIndex((t) => t.op === 'dllcall');
  assert.deepStrictEqual(
    { op: f[at - 1].op, kind: f[at - 1].kind, n: f[at - 1].n },
    { op: 'procref', kind: 0, n: 1 },
    'the returned value has somewhere to go'
  );
});
check('an error names the line of the file it is in', () => {
  const files = { 'a.h': 'int a;\nint b;\nint c;\n' };
  const own = F.ipofCompileSource('#include "a.h"\nf()\n{\n  gone(1);\n}\n', {
    files,
  });
  assert.strictEqual(own.errors[0].line, 4);
  assert.match(own.errors[0].text, /^line 4: /);
  const inc = F.ipofCompileSource('#include "a.h"\nf() { }\n', {
    files: { 'a.h': 'int a;\nint 7;\n' },
  });
  assert.match(inc.errors[0].text, /^a\.h line 2: /);
});

// ---- 2. calls ----
check('an in parameter the function writes leaves the caller alone', () => {
  const e = compile(
    'p(in: int a) { a = 9; }\nf() { int n; n = 1; p(n); text(1,1,"n=" + n); }'
  );
  const at = e.procs.f.findIndex((t) => t.op === 'calluser');
  assert.strictEqual(e.procs.f[at - 1].op, 'var', 'passed by value');
  assert.deepStrictEqual(shown(e, 'f'), ['n=1']);
});
check('an out parameter passed on reaches the first caller', () => {
  const e = compile(
    'q(out: string s) { s = "set"; }\np(out: string s) { q(s); }\n' +
      'f() { string v; v = ""; p(v); text(1,1,v); }' +
      TAIL
  );
  assert.deepStrictEqual(shown(e, 'f'), ['set']);
  assert.deepStrictEqual(shown(reload(e), 'f'), ['set']);
});
check('builtins carry the numbers INPA gives them', () => {
  const nums = F.ipofBuiltinTable();
  const want = {
    scriptselect: 0x0e,
    realtoint: 0x26,
    inttoreal: 0x27,
    PEMProtokollZeile: 0x2d,
    inputtext: 0x3f,
    inputnum: 0x40,
    infobox: 0x53,
    INP1apiState: 0x70,
    DTMGetVarWert: 0x80,
    StrArrayGetElementCount: 0x90,
  };
  for (const k of Object.keys(want)) assert.strictEqual(nums[k], want[k], k);
});
check('a builtin named without a call is a reference', () => {
  const f = compile('f() { blankscreen; }').procs.f;
  assert.ok(f.some((t) => t.op === 'procref' && t.kind === 0x81));
  assert.ok(!f.some((t) => t.op === 'call'));
});
check('a literal takes the type its context asks for', () => {
  const e = compile(
    'byte y; long l; real d; bool b; int i;\n' +
      'f() { y = 0; l = 70000; d = 2; b = 1; i = 3; if (l == 5) i = 4; }'
  );
  assert.deepStrictEqual(consts(e.procs.f), [
    ['y', 0],
    ['l', 70000],
    ['d', 2],
    ['b', 1],
    ['i', 3],
    ['l', 5],
    ['i', 4],
  ]);
});

// ---- 3. screens and state machines ----
check('what precedes the first LINE is a section of its own', () => {
  const toks = compile('SCREEN s() { text(1,1,"a"); LINE("b","") { } }').procs
    .s;
  assert.deepStrictEqual(
    toks.filter((t) => t.op === 'LINE').map((t) => t.label),
    ['', 'b']
  );
  assert.strictEqual(toks[1].op, 'LINE');
});

const MACHINES =
  'int n;\n' +
  'STATEMACHINE one()\n{\n  INIT { n = 0; setstate(LAST); }\n' +
  '  FIRST { text(1,1,"first"); }\n' +
  '  LAST { while (n < 2) { n = n + 1; } if (n == 2) { text(1,1,"n=" + n); }\n' +
  '    else { text(1,1,"bad"); } }\n}\n' +
  'STATEMACHINE two()\n{\n  INIT { setstate(HERE); }\n  HERE { stop(); }\n}\n' +
  'f() { setstatemachine(two); }' +
  TAIL;
check('named state sections compile, numbered within their machine', () => {
  const e = compile(MACHINES);
  const states = (p) =>
    e.procs[p].filter((t) => t.op === 'state').map((t) => [t.name, t.index]);
  assert.deepStrictEqual(states('one'), [
    ['%FIRST', 0],
    ['%LAST', 1],
  ]);
  assert.deepStrictEqual(states('two'), [['%HERE', 0]]);
  assert.strictEqual(e.byid['state:1'], 'two', 'the id a machine is found by');
});
check('entering a machine and moving to a state are two builtins', () => {
  const e = compile(MACHINES);
  const refCall = (p) => {
    const i = e.procs[p].findIndex((t) => t.op === 'procref');
    return [e.procs[p][i].kind, e.procs[p][i].n, e.procs[p][i + 1].n];
  };
  assert.deepStrictEqual(refCall('f'), [0x42, 1, 0x05]);
  assert.deepStrictEqual(refCall('one'), [0x43, 1, 0x06]);
});
check('jumps in a state run right, compiled and reloaded', () => {
  const e = compile(MACHINES);
  for (const x of [e, reload(e)]) {
    const seen = shown(x, 'one');
    assert.ok(seen.includes('n=2'), JSON.stringify(seen));
    assert.ok(!seen.includes('bad'), JSON.stringify(seen));
  }
});

// ---- 4. the .IPO written ----
check('an encoded function runs when read back', () => {
  const e = compile(
    'f() { int n; n = 0; while (n < 3) { n = n + 1; } text(1,1,"n=" + n); }' +
      TAIL
  );
  const back = reload(e);
  assert.notStrictEqual(back.procs.f[1].op, 'jump');
  assert.deepStrictEqual(shown(back, 'f'), ['n=3']);
});
check('state sections are blocks of their own', () => {
  const c = reload(compile(MACHINES)).container;
  assert.deepStrictEqual(
    c.blocks.filter((b) => b.type === 0x25).map((b) => [b.name, b.id]),
    [
      ['FIRST', 0],
      ['LAST', 1],
      ['HERE', 0],
    ]
  );
});
check('includes and global types are written', () => {
  const e = compile(
    '#include "a.h"\nstring s;\nf() { text(1,1,"first text"); }' + TAIL,
    { files: { 'a.h': 'bool b;\nlong l;\n' } }
  );
  const back = reload(e);
  assert.deepStrictEqual(back.includes, ['a.h']);
  assert.deepStrictEqual([...back.container.globals], [0, 1, 4, 6]);
});
check('a value the container cannot hold is refused', () => {
  const enc = (src) => F.ipofEncode(compile(src + TAIL));
  assert.throws(() => enc('long l;\nf() { l = 5000000000; }'), /32-bit/);
  assert.throws(() => enc('byte y;\nf() { y = 300; }'), /byte/);
  assert.throws(() => new F.IpofWriter().strz('a\nb', 'a label'), /line feed/);
});

// ---- 5. sources INPA compiled ----
if (fs.existsSync(SGDAT)) {
  const names = fs.readdirSync(SGDAT);
  const files = {};
  for (const f of names)
    if (/\.(h|src)$/i.test(f))
      files[f] = fs.readFileSync(path.join(SGDAT, f), 'latin1');
  /** A proc's instructions, without the operands that numbering decides. */
  const shape = (toks) =>
    toks.map((t) => {
      // a parameter passed on is a plain read of it in the file
      if (t.param) return 'var';
      if (t.op === 'call' || t.op === 'binop') return `${t.op} ${t.n}`;
      if (t.op === 'const') return `const ${t.t} ${t.v}`;
      return t.op;
    });
  for (const stem of ['ms42_n', 'ms43_sp2', 'dsc_87', 'FDM65DAT']) {
    const find = (re) =>
      names.find(
        (f) =>
          re.test(f) && f.toLowerCase().startsWith(`${stem.toLowerCase()}.`)
      );
    const src = find(/\.ips$/i);
    const ipo = find(/\.ipo$/i);
    if (!src || !ipo) continue;
    check(`${stem} compiles to what INPA compiled`, () => {
      const e = compile(fs.readFileSync(path.join(SGDAT, src), 'latin1'), {
        files,
      });
      const real = F.ipofDecodeExec(
        new Uint8Array(fs.readFileSync(path.join(SGDAT, ipo))),
        stem
      );
      const own = Object.keys(real.procs).filter((n) => !/^__inpa_/.test(n));
      assert.deepStrictEqual(
        own.filter((n) => !e.procs[n]),
        []
      );
      for (const n of own)
        assert.deepStrictEqual(shape(e.procs[n]), shape(real.procs[n]), n);
    });
  }
} else {
  console.log('test_ipo_compile_source: no vendor/EC-APPS tree, twins skipped');
}

console.log(`test_ipo_compile_source: ${passed} checks passed`);
if (failed.length) {
  console.log(`${failed.length} failed`);
  process.exit(1);
}
