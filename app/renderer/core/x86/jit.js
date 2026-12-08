/**
 * @file Turns a block that has run often into one JS function covering the
 * path that follows it: through calls, jumps and untaken branches, and
 * around a loop back to its own start. Common instructions become inline
 * source; the rest call the closure the decoder makes. Flag updates that
 * the path overwrites before anything reads them are left out.
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(
    globalThis,
    require('./memory.js'),
    require('./cpu.js'),
    require('./decode.js')
  );
}

/** Runs of a block before it is turned into a function. */
const X86_JIT_AFTER = 1000;

/** Instructions in one function at most. */
const X86_JIT_MAX = 256;

/** Instructions a looping function runs before it returns to the caller. */
const X86_JIT_LOOP = 20000;

/**
 * Source for one instruction, or null when the closure should be used.
 * @param {X86Memory} mem
 * @param {number} at
 * @returns {{len: number, kind: string, pre: string, fl: string, post: string, flow: object|null, fuse: object|null}|null}
 *   kind: 'set' writes every arithmetic flag, 'use' reads flags, 'inc'
 *   keeps the carry, 'none' leaves flags alone; `fl` is the flag update;
 *   `flow` says where control goes; `fuse` lets a following jcc test the
 *   operands directly
 */
function x86JitIns(mem, at) {
  let p = at;
  const u8 = () => mem.r8(p++);
  const s8 = () => (mem.r8(p++) << 24) >> 24;
  const s32 = () => {
    const v = mem.r32(p);
    p += 4;
    return v;
  };
  const imm = (s) => (s === 32 ? s32() : u8());
  const reg = (s, n) =>
    s === 32 ? `r[${n}]` : n < 4 ? `(r[${n}]&255)` : `((r[${n - 4}]>>8)&255)`;
  const setReg = (s, n, e) =>
    s === 32
      ? `r[${n}]=${e};`
      : n < 4
        ? `r[${n}]=(r[${n}]&-256)|((${e})&255);`
        : `r[${n - 4}]=(r[${n - 4}]&-65281)|(((${e})&255)<<8);`;
  const norm = (s, e) => (s === 32 ? `(${e})>>>0` : `(${e})&255`);
  const modrm = () => {
    const b = u8();
    const mod = b >> 6;
    const M = { reg: (b >> 3) & 7, rm: b & 7, ea: null };
    if (mod === 3) return M;
    let base = -1;
    let index = -1;
    let scale = 0;
    let disp = 0;
    if (M.rm === 4) {
      const sib = u8();
      scale = sib >> 6;
      index = (sib >> 3) & 7;
      base = sib & 7;
      if (index === 4) index = -1;
      if (base === 5 && mod === 0) {
        base = -1;
        disp = s32();
      }
    } else if (M.rm === 5 && mod === 0) disp = s32();
    else base = M.rm;
    if (mod === 1) disp = s8();
    else if (mod === 2) disp = s32();
    const t = [];
    if (base >= 0) t.push(`r[${base}]`);
    if (index >= 0) t.push(scale ? `(r[${index}]<<${scale})` : `r[${index}]`);
    if (disp || !t.length) t.push(`(${disp})`);
    M.ea = t.length === 1 ? t[0] : `(${t.join('+')})|0`;
    return M;
  };
  /** The r/m operand: read expression, write statement, and setup. */
  const operand = (s, M) =>
    M.ea
      ? {
          pre: `const ad=${M.ea};`,
          get: `m.r${s}(ad)`,
          set: (e) => `m.w${s}(ad,${e});`,
        }
      : { pre: '', get: reg(s, M.rm), set: (e) => setReg(s, M.rm, e) };
  const regOp = (s, n) => ({
    pre: '',
    get: reg(s, n),
    set: (e) => setReg(s, n, e),
  });
  const out = (kind, pre, fl = '', post = '', more = null) => ({
    len: p - at,
    kind,
    pre,
    fl,
    post,
    flow: null,
    fuse: null,
    ...more,
  });
  const fuse = (t, s) => ({ fuse: { t, s } });
  /** The instruction leaves eip set itself. */
  const DYN = { flow: { t: 'dyn' } };
  const RET = { flow: { t: 'ret' } };
  const lazy = (lop, s) =>
    `c.lop=${lop};c.la=a;c.lb=b;c.lres=t;c.lsz=${s};c.dirty=${F_ARITH};`;
  const logic = (s) =>
    `c.lop=${LZ_LOGIC};c.lres=t;c.lsz=${s};c.dirty=${F_ARITH};`;
  /** add or adc sbb and sub xor cmp (k), plus 8 for test. */
  const alu = (k, s, d, src) => {
    const ab = `${d.pre}const a=${norm(s, d.get)},b=${norm(s, src)},`;
    switch (k) {
      case 0:
        return out(
          'set',
          `${ab}t=${norm(s, 'a+b')};`,
          lazy(LZ_ADD, s),
          d.set('t'),
          fuse('add', s)
        );
      case 1:
        return out(
          'set',
          `${d.pre}const t=${norm(s, `${d.get}|${src}`)};`,
          logic(s),
          d.set('t'),
          fuse('logic', s)
        );
      case 2:
        return out(
          'use',
          `${ab}cf=c.cf(),t=${norm(s, 'a+b+cf')};${lazy(LZ_ADC, s)}c.lc=cf;`,
          '',
          d.set('t')
        );
      case 3:
        return out(
          'use',
          `${ab}cf=c.cf(),t=${norm(s, 'a-b-cf')};${lazy(LZ_SBB, s)}c.lc=cf;`,
          '',
          d.set('t')
        );
      case 4:
        return out(
          'set',
          `${d.pre}const t=${norm(s, `${d.get}&${src}`)};`,
          logic(s),
          d.set('t'),
          fuse('logic', s)
        );
      case 5:
        return out(
          'set',
          `${ab}t=${norm(s, 'a-b')};`,
          lazy(LZ_SUB, s),
          d.set('t'),
          fuse('sub', s)
        );
      case 6:
        return out(
          'set',
          `${d.pre}const t=${norm(s, `${d.get}^${src}`)};`,
          logic(s),
          d.set('t'),
          fuse('logic', s)
        );
      case 7:
        return out(
          'set',
          `${ab}t=${norm(s, 'a-b')};`,
          lazy(LZ_SUB, s),
          '',
          fuse('sub', s)
        );
      default:
        return out(
          'set',
          `${d.pre}const t=${norm(s, `${d.get}&${src}`)};`,
          logic(s),
          '',
          fuse('logic', s)
        );
    }
  };
  const incDec = (inc, s, d) =>
    out(
      'inc',
      `${d.pre}const v=${norm(s, d.get)},t=${norm(s, inc ? 'v+1' : 'v-1')};`,
      `c.lazyIncDec(${inc ? LZ_INC : LZ_DEC},v,t,${s});`,
      d.set('t')
    );
  const push = (e) => `const sp=(r[4]-4)|0;m.w32(sp,${e});r[4]=sp;`;
  const jcc = (cc, rel) => {
    return out('use', '', '', '', {
      flow: { t: 'jcc', cc, to: (p + rel) >>> 0, next: p >>> 0 },
    });
  };

  const op = u8();
  if (op < 0x40 && (op & 7) < 6) {
    const k = op >> 3;
    const s = op & 1 ? 32 : 8;
    switch (op & 7) {
      case 0:
      case 1: {
        const M = modrm();
        return alu(k, s, operand(s, M), reg(s, M.reg));
      }
      case 2:
      case 3: {
        const M = modrm();
        return alu(
          k,
          s,
          regOp(s, M.reg),
          M.ea ? `m.r${s}(${M.ea})` : reg(s, M.rm)
        );
      }
      default:
        return alu(k, s, regOp(s, 0), String(imm(s)));
    }
  }
  if (op >= 0x40 && op <= 0x4f) return incDec(op < 0x48, 32, regOp(32, op & 7));
  if (op >= 0x50 && op <= 0x57) return out('none', push(`r[${op - 0x50}]`));
  if (op >= 0x58 && op <= 0x5f)
    return out(
      'none',
      `const sp=r[4],v=m.r32(sp);r[4]=(sp+4)|0;r[${op - 0x58}]=v;`
    );
  if (op >= 0x70 && op <= 0x7f) return jcc(op & 15, s8());
  if (op >= 0xb0 && op <= 0xb7)
    return out('none', setReg(8, op - 0xb0, String(u8())));
  if (op >= 0xb8 && op <= 0xbf) return out('none', `r[${op - 0xb8}]=${s32()};`);
  switch (op) {
    case 0x0f: {
      const op2 = u8();
      if (op2 >= 0x80 && op2 <= 0x8f) return jcc(op2 & 15, s32());
      if (op2 >= 0x90 && op2 <= 0x9f) {
        const M = modrm();
        const d = operand(8, M);
        return out('use', `${d.pre}${d.set(`(c.cond(${op2 & 15})?1:0)`)}`);
      }
      if (op2 >= 0x40 && op2 <= 0x4f) {
        const M = modrm();
        return out(
          'use',
          `const v=${M.ea ? `m.r32(${M.ea})` : reg(32, M.rm)};if(c.cond(${op2 & 15}))r[${M.reg}]=v;`
        );
      }
      if (op2 === 0xb6 || op2 === 0xb7 || op2 === 0xbe || op2 === 0xbf) {
        const M = modrm();
        const from = op2 & 1 ? 16 : 8;
        const g = M.ea
          ? `m.r${from}(${M.ea})`
          : from === 8
            ? reg(8, M.rm)
            : `(r[${M.rm}]&65535)`;
        const sh = 32 - from;
        return out(
          'none',
          `r[${M.reg}]=${op2 >= 0xbe ? `(${g}<<${sh})>>${sh}` : g};`
        );
      }
      if (op2 === 0xaf) {
        const M = modrm();
        return out(
          'use',
          `r[${M.reg}]=c.imul2(r[${M.reg}],${M.ea ? `m.r32(${M.ea})` : reg(32, M.rm)},32);`
        );
      }
      return null;
    }
    case 0x68:
      return out('none', push(String(s32())));
    case 0x6a:
      return out('none', push(String(s8())));
    case 0x69:
    case 0x6b: {
      const M = modrm();
      const v = op === 0x69 ? s32() : s8();
      return out(
        'use',
        `r[${M.reg}]=c.imul2(${M.ea ? `m.r32(${M.ea})` : reg(32, M.rm)},${v},32);`
      );
    }
    case 0x80:
    case 0x81:
    case 0x82:
    case 0x83: {
      const s = op & 1 ? 32 : 8;
      const M = modrm();
      const v = op === 0x81 ? s32() : op === 0x83 ? s8() : u8();
      return alu(M.reg, s, operand(s, M), String(v));
    }
    case 0x84:
    case 0x85: {
      const s = op & 1 ? 32 : 8;
      const M = modrm();
      return alu(8, s, operand(s, M), reg(s, M.reg));
    }
    case 0x88:
    case 0x89: {
      const s = op & 1 ? 32 : 8;
      const M = modrm();
      return out(
        'none',
        M.ea
          ? `m.w${s}(${M.ea},${reg(s, M.reg)});`
          : setReg(s, M.rm, reg(s, M.reg))
      );
    }
    case 0x8a:
    case 0x8b: {
      const s = op & 1 ? 32 : 8;
      const M = modrm();
      return out(
        'none',
        setReg(s, M.reg, M.ea ? `m.r${s}(${M.ea})` : reg(s, M.rm))
      );
    }
    case 0x8d: {
      const M = modrm();
      return M.ea ? out('none', `r[${M.reg}]=${M.ea};`) : null;
    }
    case 0x90:
      return out('none', '');
    case 0x99:
      return out('none', 'r[2]=r[0]>>31;');
    case 0xa1:
      return out('none', `r[0]=m.r32(${s32()});`);
    case 0xa3:
      return out('none', `m.w32(${s32()},r[0]);`);
    case 0xa8:
    case 0xa9: {
      const s = op & 1 ? 32 : 8;
      return alu(8, s, regOp(s, 0), String(imm(s)));
    }
    case 0xc0:
    case 0xc1:
    case 0xd0:
    case 0xd1:
    case 0xd2:
    case 0xd3: {
      const s = op & 1 ? 32 : 8;
      const M = modrm();
      const n = op <= 0xc1 ? String(u8()) : op <= 0xd1 ? '1' : 'r[1]&255';
      const d = operand(s, M);
      return out(
        'use',
        `${d.pre}${d.set(`c.shift(${M.reg},${d.get},${n},${s})`)}`
      );
    }
    case 0xc2: {
      const n = mem.r16(p);
      p += 2;
      return out(
        'none',
        `const sp=r[4];c.eip=m.r32(sp)>>>0;r[4]=(sp+${4 + n})|0;`,
        '',
        '',
        RET
      );
    }
    case 0xc3:
      return out(
        'none',
        'const sp=r[4];c.eip=m.r32(sp)>>>0;r[4]=(sp+4)|0;',
        '',
        '',
        RET
      );
    case 0xc6:
    case 0xc7: {
      const s = op & 1 ? 32 : 8;
      const M = modrm();
      const v = String(imm(s));
      return out('none', M.ea ? `m.w${s}(${M.ea},${v});` : setReg(s, M.rm, v));
    }
    case 0xc9:
      return out(
        'none',
        'r[4]=r[5];const sp=r[4],v=m.r32(sp);r[4]=(sp+4)|0;r[5]=v;'
      );
    case 0xe8: {
      const rel = s32();
      return out('none', push(String(p >>> 0)), '', '', {
        flow: { t: 'call', to: (p + rel) >>> 0, next: p >>> 0 },
      });
    }
    case 0xe9: {
      const rel = s32();
      return out('none', '', '', '', {
        flow: { t: 'jmp', to: (p + rel) >>> 0 },
      });
    }
    case 0xeb: {
      const rel = s8();
      return out('none', '', '', '', {
        flow: { t: 'jmp', to: (p + rel) >>> 0 },
      });
    }
    case 0xf6:
    case 0xf7: {
      const s = op & 1 ? 32 : 8;
      const M = modrm();
      const d = operand(s, M);
      if (M.reg < 2) return alu(8, s, d, String(imm(s)));
      if (M.reg === 2)
        return out('none', `${d.pre}${d.set(norm(s, `~${d.get}`))}`);
      if (M.reg === 3)
        return out(
          'set',
          `${d.pre}const a=0,b=${norm(s, d.get)},t=${norm(s, 'a-b')};`,
          lazy(LZ_SUB, s),
          d.set('t'),
          fuse('sub', s)
        );
      return null;
    }
    case 0xfe:
    case 0xff: {
      const s = op & 1 ? 32 : 8;
      const M = modrm();
      if (M.reg < 2) return incDec(M.reg === 0, s, operand(s, M));
      if (op === 0xfe) return null;
      const g = M.ea ? `m.r32(${M.ea})` : reg(32, M.rm);
      if (M.reg === 2)
        return out(
          'none',
          `const to=${g}>>>0;${push(String(p >>> 0))}c.eip=to;`,
          '',
          '',
          DYN
        );
      if (M.reg === 4) return out('none', `c.eip=${g}>>>0;`, '', '', DYN);
      if (M.reg === 6) return out('none', `const v=${g};${push('v')}`);
      return null;
    }
  }
  return null;
}

/**
 * A jcc condition written on the operands of the instruction before it, or
 * null when the flags have to be asked.
 * @param {{t: string, s: number}} f
 * @param {number} cc
 */
function x86JitCond(f, cc) {
  const neg = f.s === 32 ? '(t|0)<0' : '(t&128)!==0';
  const pos = f.s === 32 ? '(t|0)>=0' : '(t&128)===0';
  const sx = (v) => (f.s === 32 ? `(${v}|0)` : `(${v}<<24>>24)`);
  if (f.t === 'sub')
    return (
      {
        2: 'a<b',
        3: 'a>=b',
        4: 'a===b',
        5: 'a!==b',
        6: 'a<=b',
        7: 'a>b',
        8: neg,
        9: pos,
        12: `${sx('a')}<${sx('b')}`,
        13: `${sx('a')}>=${sx('b')}`,
        14: `${sx('a')}<=${sx('b')}`,
        15: `${sx('a')}>${sx('b')}`,
      }[cc] || null
    );
  if (f.t === 'logic')
    return (
      {
        2: 'false',
        3: 'true',
        4: 't===0',
        5: 't!==0',
        6: 't===0',
        7: 't!==0',
        8: neg,
        9: pos,
        12: neg,
        13: pos,
        14: `(t===0||${neg})`,
        15: `(t!==0&&${pos})`,
      }[cc] || null
    );
  return { 4: 't===0', 5: 't!==0', 8: neg, 9: pos }[cc] || null;
}

/**
 * One function for the path that starts at a block, or null when there is
 * nothing to gain. The function returns how many instructions it ran and
 * always leaves eip set. `b.taddrs` gets the address of each instruction,
 * `b.spans` the byte ranges it was made from and `b.pages` their pages.
 * @param {X86Cpu} cpu
 * @param {{start: number}} b
 * @returns {((c: X86Cpu) => number)|null}
 */
function x86JitBlock(cpu, b) {
  const start = b.start;
  const mem = cpu.mem;
  const usable = (a) =>
    a !== cpu.stopAt &&
    !cpu.hooks.has(a) &&
    ((a >= cpu.codeLo && a < cpu.codeHi) ||
      cpu.execRanges.some(([lo, hi]) => a >= lo && a < hi));
  if (!usable(start)) return null;
  const items = [];
  const seen = new Set();
  let at = start;
  let fallOff = -1;
  let inline = 0;
  const calls = [];
  /** start of the straight run being walked, which is a block the engine has run */
  let seg = start;
  for (;;) {
    if (items.length >= X86_JIT_MAX || seen.has(at) || !usable(at)) {
      fallOff = at;
      break;
    }
    seen.add(at);
    let j;
    try {
      j = x86JitIns(mem, at);
    } catch {
      j = null;
    }
    if (j) {
      inline++;
      items.push({ at, j, f: null, len: j.len });
      const fl = j.flow;
      if (!fl) at += j.len;
      else if (fl.t === 'dyn') break;
      else if (fl.t === 'ret') {
        // a return from a call this path made goes back to that call
        if (!calls.length) break;
        at = fl.back = calls.pop();
      } else if (fl.t === 'call') {
        calls.push(fl.next);
        at = fl.to;
      } else if (fl.t === 'jcc') {
        // follow the side this branch went last time
        const blk = cpu.blocks.get(seg);
        fl.taken =
          fl.to !== start && !!blk && blk.n1 !== null && blk.n1.start === fl.to;
        at = fl.taken ? fl.to : fl.next;
      } else if (fl.t === 'jmp' && fl.to === start) break;
      else at = fl.to;
      seg = at;
      continue;
    }
    let d;
    try {
      d = x86Decode(cpu, at);
    } catch {
      fallOff = at;
      break;
    }
    items.push({ at, j: null, f: d.fn, len: d.len });
    if (d.flow) break;
    at += d.len;
  }
  const n = items.length;
  if (!inline || !n) return null;

  // a jcc right after an instruction that set the flags tests its operands
  const fused = new Array(n).fill(null);
  for (let k = 1; k < n; k++) {
    const j = items[k].j;
    const prev = items[k - 1].j;
    if (j && j.flow && j.flow.t === 'jcc' && prev && prev.fuse)
      fused[k] = x86JitCond(prev.fuse, j.flow.cc);
  }
  // which flag updates does anything read before the next full update?
  let live = true;
  const need = new Array(n).fill(true);
  for (let k = n - 1; k >= 0; k--) {
    const j = items[k].j;
    if (!j) live = true;
    else if (j.kind === 'set') {
      need[k] = live;
      live = false;
    } else if (j.kind === 'inc') need[k] = live;
    else if (j.kind === 'use') {
      if (!fused[k]) live = true;
    } else if (j.flow && j.flow.t === 'jmp' && j.flow.to === start) live = true;
  }

  const again = (k) =>
    `n+=${k + 1};if(n<${X86_JIT_LOOP})continue L;c.eip=${start};return n;`;
  // code after a followed jump may have been rewritten since this was made
  const seam = (k, eip) => `if(c.gen!==g){c.eip=${eip};return n+${k + 1};}`;
  let body = '';
  for (let k = 0; k < n; k++) {
    const { j } = items[k];
    if (!j) {
      body += `i=${k};F[${k}](c);`;
      continue;
    }
    const fl = j.flow;
    if (fl && fl.t === 'jcc') {
      if (fused[k]) continue;
      if (fl.taken)
        body += `i=${k};if(!c.cond(${fl.cc})){c.eip=${fl.next};return n+${k + 1};}${seam(k, fl.to)}`;
      else {
        const exit =
          fl.to === start ? again(k) : `c.eip=${fl.to};return n+${k + 1};`;
        body += `i=${k};if(c.cond(${fl.cc})){${exit}}${seam(k, fl.next)}`;
      }
      continue;
    }
    const flags =
      j.kind === 'set' || j.kind === 'inc' ? (need[k] ? j.fl : '') : j.fl;
    if (fused[k + 1]) {
      const jf = items[k + 1].j.flow;
      if (jf.taken)
        body += `i=${k};{${j.pre}${j.post}i=${k + 1};if(!(${fused[k + 1]})){${j.fl}c.eip=${jf.next};return n+${k + 2};}${flags}}${seam(k + 1, jf.to)}`;
      else {
        const exit =
          jf.to === start ? again(k + 1) : `c.eip=${jf.to};return n+${k + 2};`;
        body += `i=${k};{${j.pre}${j.post}i=${k + 1};if(${fused[k + 1]}){${j.fl}${exit}}${flags}}${seam(k + 1, jf.next)}`;
      }
      continue;
    }
    body += `i=${k};{${j.pre}${flags}${j.post}}`;
    if (!fl) continue;
    if (fl.t === 'dyn' || (fl.t === 'ret' && fl.back === undefined))
      body += `return n+${k + 1};`;
    else if (fl.t === 'ret')
      body += `if(c.eip!==${fl.back}||c.gen!==g)return n+${k + 1};`;
    else if (fl.t === 'jmp' && fl.to === start) body += again(k);
    else body += seam(k, fl.to);
  }
  const last = items[n - 1];
  if (fallOff >= 0) body += `c.eip=${fallOff};return n+${n};`;
  else if (!last.j) body += `return n+${n};`;

  const pages = new Set();
  for (const it of items) {
    pages.add(it.at >>> X86_PAGE_SHIFT);
    pages.add((it.at + it.len - 1) >>> X86_PAGE_SHIFT);
  }
  b.taddrs = items.map((it) => it.at);
  b.spans = items.map((it) => [it.at, it.at + it.len]);
  b.pages = [...pages];
  return new Function(
    'F',
    `return function(c){const r=c.r,m=c.mem,g=c.gen;let i=0,n=0;try{L:for(;;){${body}}}catch(e){c.faultAt=i;throw e}}`
  )(items.map((it) => it.f));
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { x86JitIns, x86JitBlock, x86JitCond, X86_JIT_AFTER };
