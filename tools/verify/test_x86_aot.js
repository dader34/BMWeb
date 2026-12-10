// Translated code leaves the same registers, flags, memory and faults as the x86 engine on random instruction runs.
const x86 = require('../../app/renderer/core/x86/index.js');
Object.assign(globalThis, x86);
const {
  X86Aot,
  x86MemoryForAot,
} = require('../../app/renderer/core/x86/aot.js');

const SIZE = 1 << 20;
const CODE = 0x1000;
const DATA = 0x8000;
const STACK = 0xf0000;
const CASES = Number(process.env.CASES || 3000);

let seed = Number(process.env.SEED || 1);
const rnd = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return seed;
};
const pick = (a) => a[rnd() % a.length];
const r8 = () => rnd() & 0xff;
const r32 = () => rnd() | 0;
const le = (v) => [
  v & 0xff,
  (v >>> 8) & 0xff,
  (v >>> 16) & 0xff,
  (v >>> 24) & 0xff,
];

// registers an instruction may write: not esp (the stack) or ebx (points at data)
const DST = [0, 1, 2, 5, 6, 7];
const DST8 = [0, 1, 2, 4, 5, 6]; // al cl dl ah ch dh
const ANY = [0, 1, 2, 3, 5, 6, 7];
const modReg = (reg, rm) => 0xc0 | (reg << 3) | rm;
// [ebx + d8], inside the data area
const memOp = (reg) => [0x43 | (reg << 3), rnd() % 120];

/** One random instruction, as bytes. */
function instruction() {
  const k = rnd() % 28;
  const alu = rnd() % 8;
  switch (k) {
    case 0:
      return [alu * 8 + 1, modReg(pick(ANY), pick(DST))]; // r/m32, r32
    case 1:
      return [alu * 8 + 3, modReg(pick(DST), pick(ANY))]; // r32, r/m32
    case 2:
      return [alu * 8 + 1, ...memOp(pick(ANY))]; // [m], r32
    case 3:
      return [alu * 8 + 3, ...memOp(pick(DST))]; // r32, [m]
    case 4:
      return [alu * 8, modReg(pick(DST8), pick(DST8))]; // r/m8, r8
    case 5:
      return [0x83, modReg(alu, pick(DST)), r8()];
    case 6:
      return [0x81, modReg(alu, pick(DST)), ...le(r32())];
    case 7:
      return [0x80, ...memOp(alu), r8()];
    case 8:
      return [pick([0x40, 0x48]) + pick(DST)]; // inc/dec r32
    case 9:
      return [0xfe, ...memOp(rnd() % 2)]; // inc/dec byte [m]
    case 10:
      return [pick([0x85, 0x84]), modReg(pick(DST8), pick(DST8))];
    case 11:
      return [0x8b, ...memOp(pick(DST))];
    case 12:
      return [0x89, ...memOp(pick(ANY))];
    case 13:
      return [0x8d, 0x44 | (pick(DST) << 3), 0x00 | (pick(ANY) << 3) | 3, r8()]; // lea r, [ebx+r*1+d8]
    case 14:
      return [0x0f, pick([0xb6, 0xbe]), modReg(pick(DST), pick(DST8))];
    case 15:
      return [0x0f, pick([0xb7, 0xbf]), modReg(pick(DST), pick(ANY))];
    case 16: {
      const op = pick([0xc1, 0xd1, 0xd3, 0xc0]);
      const sub = pick([0, 1, 4, 5, 7]);
      const b = [op, modReg(sub, op === 0xc0 ? pick(DST8) : pick(DST))];
      if (op <= 0xc1) b.push(rnd() % 40);
      return b;
    }
    case 17:
      return [0x0f, 0xaf, modReg(pick(DST), pick(ANY))];
    case 18:
      return [0x6b, modReg(pick(DST), pick(ANY)), r8()];
    case 19:
      return [0xf7, modReg(pick([2, 3, 4, 5]), pick(DST))]; // not neg mul imul
    case 20:
      return [0xf7, modReg(pick([6, 7]), pick([1, 3, 5, 6, 7]))]; // div idiv (may fault)
    case 21:
      return [0x0f, 0x90 + (rnd() % 16), modReg(0, pick(DST8))];
    case 22:
      return [0x0f, 0x40 + (rnd() % 16), modReg(pick(DST), pick(ANY))];
    case 23:
      return pick([
        [0x99],
        [0x50 + pick(ANY)],
        [0x58 + pick(DST)],
        [0x6a, r8()],
        [0xff, 0x73, rnd() % 120],
      ]);
    case 25:
      // 16-bit operands
      return pick([
        [0x66, alu * 8 + 1, modReg(pick(ANY), pick(DST))],
        [0x66, alu * 8 + 3, ...memOp(pick(DST))],
        [0x66, 0x85, modReg(pick(ANY), pick(DST))],
        [0x66, 0x81, modReg(alu, pick(DST)), r8(), r8()],
        [0x66, 0x83, modReg(alu, pick(DST)), r8()],
        [0x66, 0xc1, modReg(pick([0, 1, 4, 5, 7]), pick(DST)), rnd() % 20],
        [0x66, 0x40 + pick(DST)],
        [0x66, 0xc7, ...memOp(0), r8(), r8()],
        [0x66, 0x89, ...memOp(pick(ANY))],
        [0x66, 0xf7, modReg(pick([2, 3]), pick(DST))],
        [0x66, 0xb8 + pick(DST), r8(), r8()],
        [0x66, 0xa1, ...le(DATA + (rnd() % 120))],
        [0x66, 0x98],
        [0x98],
        [0x66, 0xa3, ...le(DATA + (rnd() % 120))],
      ]);
    case 26:
      // mov al/eax to or from a fixed address in the data area
      return [0xa0 + (rnd() % 4), ...le(DATA + (rnd() % 120))];
    case 24:
      return [0x3d - (rnd() % 2) * 0x30 + 0, ...le(r32())].slice(0, 5); // cmp/xor eax, imm32
    default:
      // not translated: the engine takes these
      return pick([
        [0x87, modReg(pick(DST), pick(DST))],
        [0x0f, 0xa3, modReg(pick(ANY), pick(DST))],
        [0x9c, 0x58 + pick(DST)],
        [0xf8],
        [0xf9],
        [0xf5],
      ]);
  }
}

/** A run of instructions with some forward branches over the next one. */
function program() {
  const ins = [];
  const n = 4 + (rnd() % 20);
  for (let i = 0; i < n; i++) ins.push(instruction());
  const bytes = [];
  for (let i = 0; i < ins.length; i++) {
    if (rnd() % 5 === 0 && i + 1 < ins.length) {
      // jcc over the next instruction
      bytes.push(0x70 + (rnd() % 16), ins[i + 1].length);
    }
    bytes.push(...ins[i]);
  }
  // a jump to the stop address ends both engines' blocks in the same place
  bytes.push(0xeb, 0x00);
  return Uint8Array.from(bytes);
}

function setup(useAot, code, state) {
  const mem = useAot ? x86MemoryForAot(SIZE) : new X86Memory(SIZE);
  mem.write(CODE, code);
  // past the end: hlt, which both engines refuse at the same place
  mem.fill(CODE + code.length, 32, 0xf4);
  mem.write(DATA, state.data);
  mem.write(STACK - 256, state.stack);
  const end = CODE + code.length;
  // the code range runs on past the end, as a program's does
  const cpu = new X86Cpu(mem, { codeLo: CODE, codeHi: end + 32, stop: end });
  cpu.jit = false;
  state.regs.forEach((v, i) => (cpu.r[i] = v));
  cpu.r[3] = DATA;
  cpu.r[4] = STACK - 128;
  cpu.eip = CODE;
  cpu.setFlags(state.flags);
  if (useAot) cpu.aot = new X86Aot(cpu, [CODE]).initSync();
  return cpu;
}

function finish(cpu, slice) {
  let err = null;
  let stopped = false;
  try {
    while (cpu.steps < 20000)
      if (cpu.run(slice) === X86_STOPPED) {
        stopped = true;
        break;
      }
    // a random program can loop for ever; where each engine is in the loop then is its own business
    if (!stopped) return { looped: true };
  } catch (e) {
    // where a slice starts decides whether the report names the eip; the fault is what counts
    err = String(e.message).replace(/ \(eip 0x[0-9a-f]+\)$/, '');
  }
  return {
    err,
    eip: cpu.eip,
    regs: Array.from(cpu.r),
    flags: cpu.getFlags(),
    data: Array.from(cpu.mem.read(DATA, 256)),
    stack: Array.from(cpu.mem.read(STACK - 256, 256)),
  };
}

let failed = 0;
let covered = 0;
const t0 = Date.now();
for (let n = 0; n < CASES; n++) {
  const code = program();
  const state = {
    regs: Array.from({ length: 8 }, r32),
    flags: rnd() & 0x8d5,
    data: Uint8Array.from({ length: 256 }, r8),
    stack: Uint8Array.from({ length: 256 }, r8),
  };
  if (process.env.TRACE)
    console.log('case', n, Buffer.from(code).toString('hex'));
  if (process.env.DUMP && Number(process.env.DUMP) === n) {
    require('fs').writeFileSync(
      process.env.DUMP_TO,
      JSON.stringify({
        code: Buffer.from(code).toString('hex'),
        regs: state.regs,
        flags: state.flags,
        data: Array.from(state.data),
        stack: Array.from(state.stack),
      })
    );
    process.exit(0);
  }
  for (const slice of [1e6, 3]) {
    const want = finish(setup(false, code, state), slice);
    if (process.env.TRACE) console.log('  aot slice', slice);
    const cpu = setup(true, code, state);
    covered += cpu.aot.fns.reduce((a, f) => a + f.count, 0) > 0 ? 1 : 0;
    const got = finish(cpu, slice);
    // on a fault the engine reports the start of its block, translated code the instruction
    if (want.err && got.err === want.err) got.eip = want.eip;
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      failed++;
      if (failed <= 6) {
        console.log(
          `DIFF case ${n} slice ${slice}: ${Buffer.from(code).toString('hex')}`
        );
        for (const k of Object.keys(want))
          if (JSON.stringify(want[k]) !== JSON.stringify(got[k]))
            console.log(
              `  ${k}: want ${JSON.stringify(want[k])}\n  ${' '.repeat(k.length)}  got  ${JSON.stringify(got[k])}`
            );
      }
    }
  }
}
// code that patches an instruction ahead of it runs the patched one
{
  const code = Uint8Array.from([
    ...[0xc6, 0x05, ...le(CODE + 10), 0x55], // mov byte [imm of the mov below], 0x55
    ...[0xeb, 0x00], // on to the next block
    ...[0xb8, ...le(0x11111111)], // mov eax, 0x11111111
    ...[0xeb, 0x00],
  ]);
  const state = {
    regs: [0, 0, 0, 0, 0, 0, 0, 0],
    flags: 0,
    data: new Uint8Array(256),
    stack: new Uint8Array(256),
  };
  for (const useAot of [false, true]) {
    const got = finish(setup(useAot, code, state), 1e6);
    if (got.err || got.regs[0] >>> 0 !== 0x11111155) {
      failed++;
      console.log(
        `DIFF patched code (translated: ${useAot}): eax ${(got.regs[0] >>> 0).toString(16)} ${got.err || ''}`
      );
    }
  }
}
console.log(
  `${CASES} programs (${covered} runs translated), ${failed} differ, ${Date.now() - t0} ms`
);
if (failed) {
  console.log('FAIL');
  process.exit(1);
}
console.log('PASS');
