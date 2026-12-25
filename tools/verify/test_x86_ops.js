// cmpxchg8b, fnstenv and the x87 functions leave the registers, memory and status bits the processor does, in the engine, its compiled blocks and translated code.
const assert = require('assert');
Object.assign(globalThis, require('../../app/renderer/core/x86/index.js'));
const {
  X86Aot,
  x86MemoryForAot,
} = require('../../app/renderer/core/x86/aot.js');

const SIZE = 1 << 20;
const CODE = 0x1000;
const DATA = 0x8000;
const STACK = 0xf0000;
/** The ways code runs: one closure per instruction, compiled blocks, translated code. */
const WAYS = ['engine', 'compiled', 'translated'];

const le = (v) => [0, 8, 16, 24].map((n) => (v >>> n) & 0xff);
let checks = 0;
const same = (got, want, what = '') => {
  checks++;
  assert.deepStrictEqual(got, want, ...(what ? [what] : []));
};

/**
 * Run code to its end.
 * @param {string} way - one of WAYS
 * @param {number[]} code
 * @param {{regs?: number[], flags?: number, data?: number[]}} [state]
 * @returns {{cpu: X86Cpu, err: Error|null}}
 */
function run(way, code, state = {}) {
  const bytes = Uint8Array.from([...code, 0xeb, 0x00]);
  const end = CODE + bytes.length;
  const mem =
    way === 'translated' ? x86MemoryForAot(SIZE) : new X86Memory(SIZE);
  mem.write(CODE, bytes);
  mem.fill(end, 32, 0xf4);
  mem.write(DATA, Uint8Array.from(state.data || []));
  const cpu = new X86Cpu(mem, { codeLo: CODE, codeHi: end + 32, stop: end });
  (state.regs || []).forEach((v, i) => (cpu.r[i] = v));
  cpu.r[ESP] = STACK;
  cpu.eip = CODE;
  cpu.setFlags(state.flags || 0);
  cpu.jit = way === 'compiled';
  if (way === 'compiled') cpu.compileFn(cpu.compile(CODE));
  if (way === 'translated') cpu.aot = new X86Aot(cpu, [CODE]).initSync();
  let err = null;
  try {
    assert.strictEqual(cpu.run(1000), X86_STOPPED);
  } catch (e) {
    err = e;
  }
  return { cpu, err };
}

// ---- cmpxchg8b --------------------------------------------------------------

const LOW = 0x55667788;
const HIGH = 0x11223344;
const NEW_LOW = 0x0badf00d;
const NEW_HIGH = 0x7eadbeef;
const AROUND = [0xa5, 0xa5, 0xa5, 0xa5];
const cell = [...AROUND, ...le(LOW), ...le(HIGH), ...AROUND];
/** inc esi; cmpxchg8b [edi+4]; dec esi: translated and compiled code on both sides */
const SWAP = [0x46, 0x0f, 0xc7, 0x4f, 0x04, 0x4e];
const FLAGS = F_CF | F_PF | F_AF | F_SF | F_OF;

for (const way of WAYS) {
  for (const lock of [[], [0xf0], [0x66]]) {
    for (const [lo, hi, equal] of [
      [LOW, HIGH, true],
      [LOW + 1, HIGH, false],
      [LOW, HIGH ^ 0x80000000, false],
    ]) {
      const what = `${way} ${lock} ${lo.toString(16)} ${hi.toString(16)}`;
      const code = [...lock, ...SWAP.slice(1, 5)];
      for (const flags of [FLAGS, FLAGS | F_ZF, 0, F_ZF]) {
        const { cpu, err } = run(way, code, {
          regs: [lo, NEW_LOW, hi, NEW_LOW, 0, 0, 0, DATA],
          flags,
          data: cell,
        });
        same(err, null, what);
        same(cpu.r[EAX] >>> 0, LOW, what);
        same(cpu.r[EDX] >>> 0, HIGH, what);
        same(cpu.r[ECX], NEW_LOW, what);
        same(cpu.r[EBX], NEW_LOW, what);
        same(
          cpu.getFlags() & F_ARITH,
          (flags & ~F_ZF) | (equal ? F_ZF : 0),
          what
        );
      }
      // between inlined instructions; ecx is the high half, ebx the low
      const { cpu, err } = run(way, [...SWAP.slice(0, 1), ...code, 0x4e], {
        regs: [lo, NEW_HIGH, hi, NEW_LOW, 0, 0, 7, DATA],
        data: cell,
      });
      same(err, null, what);
      same(cpu.r[ESI], 7, what);
      same(
        Array.from(cpu.mem.read(DATA, 16)),
        equal ? [...AROUND, ...le(NEW_LOW), ...le(NEW_HIGH), ...AROUND] : cell,
        what
      );
    }
  }
  // a register operand and the other forms of the opcode are undefined
  for (const form of [[0xc8], [0x07], [0x47, 0x04]]) {
    const { err } = run(way, [0x0f, 0xc7, ...form], {
      regs: [0, 0, 0, 0, 0, 0, 0, DATA],
    });
    same(err && err.kind, 'invalid-opcode', `${way} 0f c7 ${form}`);
  }
}
// cpuid says the instruction is there
same(run('engine', [0x0f, 0xa2], { regs: [1] }).cpu.r[EDX] & 0x100, 0x100);

// ---- x87 --------------------------------------------------------------------

const TOP = 0x3800;
const ALL_FLAGS = 0x3f;
/** 80-bit values as [sign and exponent, high half, low half]. */
const V = {
  '+0': [0, 0, 0],
  '-0': [0x8000, 0, 0],
  1: [0x3fff, 0x80000000, 0],
  '-1': [0xbfff, 0x80000000, 0],
  0.5: [0x3ffe, 0x80000000, 0],
  2: [0x4000, 0x80000000, 0],
  '-2': [0xc000, 0x80000000, 0],
  '+inf': [0x7fff, 0x80000000, 0],
  '-inf': [0xffff, 0x80000000, 0],
  quiet: [0x7fff, 0xc0000000, 1],
  signaling: [0x7fff, 0x80000000, 1],
  unnormal: [0x3fff, 0, 1],
  indefinite: [0xffff, 0xc0000000, 0],
  '2^62': [0x403d, 0x80000000, 0],
  '2^63': [0x403e, 0x80000000, 0],
  '-2^63': [0xc03e, 0x80000000, 0],
  '2^2000': [0x47cf, 0x80000000, 0],
  '2^-2000': [0x382f, 0x80000000, 0],
  2000: [0x4009, 0xfa000000, 0],
  '-2000': [0xc009, 0xfa000000, 0],
};
const bytesOf = ([se, hi, lo]) => [...le(lo), ...le(hi), se & 0xff, se >> 8];
const nameOf = (b) => {
  const hex = String(b);
  const hit = Object.entries(V).find(([, v]) => String(bytesOf(v)) === hex);
  return hit ? hit[0] : `[${hex}]`;
};

const OPS = {
  f2xm1: 0xf0,
  fyl2x: 0xf1,
  fptan: 0xf2,
  fpatan: 0xf3,
  fxtract: 0xf4,
  fyl2xp1: 0xf9,
  fsqrt: 0xfa,
  fsincos: 0xfb,
  frndint: 0xfc,
  fscale: 0xfd,
  fsin: 0xfe,
  fcos: 0xff,
};
const NEXT = 16;
const fld = (at) => [0xdb, 0x2d, ...le(at)];

/**
 * Load operands, st(0) last, and run one instruction.
 * @param {string} op
 * @param {string[]} operands - names from V
 * @param {number} [cw] - the control word
 * @returns {{err: Error|null, sw: number, st: string[]}} `st` the registers in use, by name
 */
function x87(op, operands, cw = 0x37f, way = 'engine') {
  const data = [...le(cw), ...new Array(NEXT - 4).fill(0)];
  const code = [0xd9, 0x2d, ...le(DATA)];
  operands.forEach((name, i) => {
    code.push(...fld(DATA + NEXT * (i + 1)));
    data.push(...bytesOf(V[name]), ...new Array(NEXT - 10).fill(0));
  });
  const { cpu, err } = run(way, [...code, 0xd9, OPS[op]], { data });
  const f = cpu.fpu;
  const st = [];
  for (let i = 0; i < 8 && !f.empty[(f.top + i) & 7]; i++)
    st.push(nameOf(Array.from(fxToBytes(f.st[(f.top + i) & 7]))));
  return { err, sw: f.status() & ~TOP, st };
}

const IE = 0x1;
const ZE = 0x4;
const C2 = 0x400;
/** [instruction, operands (st(0) last), status word, registers after]. */
const CASES = [
  // no real answer: invalid operation, the default NaN
  ['fsqrt', ['-1'], IE, ['indefinite']],
  ['fsqrt', ['-inf'], IE, ['indefinite']],
  ['fsqrt', ['-0'], 0, ['-0']],
  ['fsqrt', ['+inf'], 0, ['+inf']],
  ['fsin', ['+inf'], IE, ['indefinite']],
  ['fsin', ['-inf'], IE, ['indefinite']],
  ['fcos', ['+inf'], IE, ['indefinite']],
  ['fcos', ['-inf'], IE, ['indefinite']],
  ['fsincos', ['+inf'], IE, ['indefinite', 'indefinite']],
  ['fptan', ['-inf'], IE, ['indefinite', 'indefinite']],
  // out of range: C2, the operand and the stack as they were
  ['fsin', ['2^63'], C2, ['2^63']],
  ['fsin', ['-2^63'], C2, ['-2^63']],
  ['fcos', ['2^63'], C2, ['2^63']],
  ['fcos', ['2^2000'], C2, ['2^2000']],
  ['fsincos', ['2^63'], C2, ['2^63']],
  ['fptan', ['-2^63'], C2, ['-2^63']],
  // y * log2(x)
  ['fyl2x', ['1', '-1'], IE, ['indefinite']],
  ['fyl2x', ['+0', '-2'], IE, ['indefinite']],
  ['fyl2x', ['1', '-inf'], IE, ['indefinite']],
  ['fyl2x', ['1', '+0'], ZE, ['-inf']],
  ['fyl2x', ['1', '-0'], ZE, ['-inf']],
  ['fyl2x', ['-2', '+0'], ZE, ['+inf']],
  ['fyl2x', ['2^2000', '+0'], ZE, ['-inf']],
  ['fyl2x', ['+inf', '+0'], 0, ['-inf']],
  ['fyl2x', ['-inf', '-0'], 0, ['+inf']],
  ['fyl2x', ['+0', '+0'], IE, ['indefinite']],
  ['fyl2x', ['-0', '+0'], IE, ['indefinite']],
  ['fyl2x', ['+inf', '1'], IE, ['indefinite']],
  ['fyl2x', ['-inf', '1'], IE, ['indefinite']],
  ['fyl2x', ['+0', '+inf'], IE, ['indefinite']],
  ['fyl2x', ['1', '+inf'], 0, ['+inf']],
  ['fyl2x', ['-1', '+inf'], 0, ['-inf']],
  ['fyl2x', ['+inf', '0.5'], 0, ['-inf']],
  ['fyl2x', ['-inf', '2'], 0, ['-inf']],
  ['fyl2x', ['+0', '1'], 0, ['+0']],
  ['fyl2x', ['-2', '1'], 0, ['-0']],
  ['fyl2x', ['-0', '0.5'], 0, ['+0']],
  // operands past a double's range raise nothing of their own
  ['fyl2x', ['+0', '2^2000'], 0, ['+0']],
  ['fyl2x', ['-0', '2^-2000'], 0, ['+0']],
  ['fyl2x', ['2^2000', '1'], 0, ['+0']],
  // y * log2(x + 1)
  ['fyl2xp1', ['+inf', '+0'], IE, ['indefinite']],
  ['fyl2xp1', ['-inf', '-0'], IE, ['indefinite']],
  ['fyl2xp1', ['+0', '+inf'], IE, ['indefinite']],
  ['fyl2xp1', ['1', '+0'], 0, ['+0']],
  ['fyl2xp1', ['1', '-0'], 0, ['-0']],
  ['fyl2xp1', ['-1', '+inf'], 0, ['-inf']],
  // arctangent has an answer for zeros and infinities alike
  ['fpatan', ['+0', '+0'], 0, ['+0']],
  ['fpatan', ['-0', '+inf'], 0, ['-0']],
  // the rest
  ['f2xm1', ['-inf'], 0, ['-1']],
  ['f2xm1', ['+0'], 0, ['+0']],
  ['fscale', ['+inf', '+0'], IE, ['indefinite', '+inf']],
  ['fscale', ['-inf', '+inf'], IE, ['indefinite', '-inf']],
  ['fscale', ['-inf', '-1'], 0, ['-0', '-inf']],
  ['fscale', ['+inf', '-1'], 0, ['-inf', '+inf']],
  ['fxtract', ['-0'], ZE, ['-0', '-inf']],
  ['fxtract', ['-inf'], 0, ['-inf', '+inf']],
  ['frndint', ['-inf'], 0, ['-inf']],
];
const TWO_RESULTS = ['fsincos', 'fptan', 'fxtract'];
const TWO_OPERANDS = ['fyl2x', 'fyl2xp1', 'fpatan', 'fscale'];
// NaNs come back quiet; a signaling one and an unsupported value are invalid
for (const op of Object.keys(OPS)) {
  const out = (r) =>
    TWO_RESULTS.includes(op) ? [r, r] : op === 'fscale' ? [r, '1'] : [r];
  const first = TWO_OPERANDS.includes(op) ? ['1'] : [];
  CASES.push([op, [...first, 'quiet'], 0, out('quiet')]);
  CASES.push([op, [...first, 'signaling'], IE, out('quiet')]);
  CASES.push([op, [...first, 'unnormal'], IE, out('indefinite')]);
  if (first.length && op !== 'fscale') {
    CASES.push([op, ['quiet', '-1'], 0, ['quiet']]);
    CASES.push([op, ['signaling', '1'], IE, ['quiet']]);
    CASES.push([op, ['unnormal', '1'], IE, ['indefinite']]);
  }
}
/** The precision flag is left out: the engine sets it for exact answers too. */
const PE = 0x20;
const wrong = [];
for (const way of WAYS)
  for (const [op, operands, sw, st] of CASES) {
    checks++;
    const got = x87(op, operands, 0x37f, way);
    const want = `${sw.toString(16)} ${st}`;
    const have = `${(got.sw & ~PE).toString(16)} ${got.st} ${got.err ? got.err.message : ''}`;
    if (have.trim() !== want)
      wrong.push(`${way} ${op} ${operands}: want ${want}, got ${have}`);
  }
assert.deepStrictEqual(wrong, []);

// finite answers: in range, and past a double's range
const near = (op, operands, want) => {
  checks++;
  const data = operands.flatMap((n) => [
    ...bytesOf(V[n]),
    ...new Array(NEXT - 10).fill(0),
  ]);
  const code = operands.flatMap((n, i) => fld(DATA + NEXT * i));
  const { cpu, err } = run('engine', [...code, 0xd9, OPS[op]], { data });
  assert.strictEqual(err, null);
  const got = fxToNumber(cpu.fpu.get(0));
  assert.ok(
    Math.abs(got - want) <= Math.abs(want) * 1e-15,
    `${op} ${operands}: ${got}, not ${want}`
  );
  assert.strictEqual(cpu.fpu.sw & (IE | ZE | C2), 0, `${op} ${operands}`);
};
near('fsin', ['1'], Math.sin(1));
near('fcos', ['2^62'], Math.cos(2 ** 62));
near('fyl2x', ['2', '0.5'], -2);
near('fyl2x', ['1', '2^2000'], 2000);
near('fyl2x', ['-1', '2^-2000'], 2000);
near('fyl2xp1', ['2', '1'], 2);
near('fpatan', ['1', '1'], Math.PI / 4);
near('f2xm1', ['0.5'], Math.SQRT2 - 1);

// an unmasked exception faults before the result is stored, as for arithmetic
for (const [op, operands, bit] of [
  ['fsqrt', ['-1'], IE],
  ['fsin', ['+inf'], IE],
  ['fyl2x', ['1', '-1'], IE],
  ['fyl2x', ['1', '+0'], ZE],
]) {
  const { err, sw, st } = x87(op, operands, 0x37f & ~bit);
  same(err && err.kind, 'x87', op);
  same(sw & ALL_FLAGS, bit, op);
  same(st, [...operands].reverse(), op);
}

// ---- fnstenv: seven dwords, then every exception masked ----------------------

for (const way of WAYS) {
  const env = DATA + 0x40;
  const { cpu, err } = run(
    way,
    [
      ...[0xd9, 0x2d, ...le(DATA)], // fldcw
      ...[0xd9, 0xeb], // fldpi
      ...[0xd9, 0xee], // fldz
      ...[0xd9, 0x35, ...le(env)], // fnstenv
      ...[0xd9, 0x3d, ...le(DATA + 4)], // fnstcw
    ],
    { data: [0x40, 0x03, 0, 0] }
  );
  same(err, null, way);
  const w = (at) => cpu.mem.r16(at);
  same(w(env), 0x340, 'the control word as it was');
  same(w(env + 4), 6 << 11, 'the status word with the stack top');
  same(w(env + 8), 0x1fff, 'tags: pi valid, zero, six empty');
  same(w(DATA + 4), 0x37f, 'every exception masked after the store');
  same(cpu.mem.r32(env + 28), 0, 'nothing past 28 bytes');
  // fldenv gives the unmasked word back
  const back = run(way, [0xd9, 0x25, ...le(DATA)], {
    data: Array.from(cpu.mem.read(env, 28)),
  }).cpu.fpu;
  same([back.cw, back.top], [0x340, 6], way);
  same(Array.from(back.empty), [1, 1, 1, 1, 1, 1, 0, 0], way);
}

console.log(`${checks} checks passed`);
