// Case setup shared by the x86 scanner tests: runs the program's algorithm, fault-count and clear routines on recorded cases.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const { ScannerEngine } = require(
  path.join(root, 'app/renderer/screens/scanner/scanner-engine.js')
);
const { EAX, EDX, ECX } = require(
  path.join(root, 'app/renderer/core/x86/index.js')
);

const IMAGE =
  process.env.SCANNER_IMAGE ||
  path.join(root, 'research/scanner-re/images/scanner-1.4.0.9.bin');
const FIX = path.join(__dirname, 'fixtures');

const FORM_SIZE = 0x100000;
const ROUTINE = { algorithm: 0x49c6ec, counts: 0x6ba23c, clear: 0x6bcd10 };
const DI_ = 0xa1cb20;
const CI_ = 0xa1cb24;
const B10_ = 0xa1cb28;
const VI_ = 0xa1cb2c;
const HW_ = 0xa1ce78;
const SW_ = 0xa1ce7c;
const BI_ = 0xa1ce80;

/** Replies looked up by word:dest[:payload]; a list of replies is used in turn. */
function answerer(table, sends) {
  const ans = new Map();
  for (const [k, v] of Object.entries(table || {})) {
    const [w, a, pl] = k.split(':');
    const key =
      pl === undefined || pl === ''
        ? `${+w}:${+a}`
        : `${+w}:${+a}:${pl
            .split(',')
            .map((x) => parseInt(x, 16))
            .join(',')}`;
    ans.set(
      key,
      Array.isArray(v) && (v[0] === null || Array.isArray(v[0]))
        ? v.slice()
        : [v]
    );
  }
  return ({ tries, dest, word, payload }) => {
    sends.push([tries, dest, word, payload]);
    const list =
      ans.get(`${word}:${dest}:${payload.join(',')}`) ||
      ans.get(`${word}:${dest}`);
    if (!list) return null;
    return list.length > 1 ? list.shift() : list[0];
  };
}

function engine() {
  const sends = [];
  const io = {
    onSend: null,
    onSleep: (ms) => sends.push(['sleep', ms]) && null,
  };
  const e = new ScannerEngine(new Uint8Array(fs.readFileSync(IMAGE)), io);
  e.sends = sends;
  return e;
}

function begin(e, answers) {
  e.reset();
  e.sends.length = 0;
  e.onSend = answerer(answers, e.sends);
  const form = e.alloc(FORM_SIZE);
  e.w32(0x8dda38, form);
  return form;
}

const hx = (v, n) => v.toString(16).toUpperCase().padStart(n, '0').slice(-n);
const ch = (b) => (b < 0x20 ? '.' : b === 0xff ? 'x' : String.fromCharCode(b));

/** Globals and unit record as identification leaves them (algo.py program_state). */
function algorithmState(e, form, c) {
  const r = c.raw.concat(new Array(64).fill(0)).slice(0, 64);
  e.mem.write(0x8ddc54, r);
  let di;
  let ci;
  let b10 = 0xff;
  let vi = 0xffff;
  let hw;
  let sw = '';
  let bi = '';
  let part;
  if (c.kwp) {
    part =
      hx(r[8] & 0xf, 1) +
      '.' +
      hx(r[9], 2) +
      hx(r[10] >> 4, 1) +
      '.' +
      hx(r[10] & 0xf, 1) +
      hx(r[11], 2);
    hw = hx(r[12], 2);
    ci = r[13];
    di = (r[14] << 8) | r[15];
    vi = (r[16] << 8) | r[17];
  } else if (r[1] >= 0x19) {
    const t = (a, b) => r.slice(a, b).map(ch).join('');
    part = ch(r[3]) + '.' + t(4, 7) + '.' + t(7, 10);
    hw = t(10, 12);
    const hp = (a, b) => {
      const s = ch(a) + ch(b);
      return /^[0-9A-Fa-f]{2}$/.test(s) ? parseInt(s, 16) : 0xff;
    };
    ci = hp(r[12], r[13]);
    di = hp(r[14], r[15]);
    b10 = hp(r[16], r[17]);
    bi = t(22, 32);
    sw = t(32, 34);
  } else {
    part =
      hx(r[3] & 0xf, 1) +
      '.' +
      hx(r[4], 2) +
      hx(r[5] >> 4, 1) +
      '.' +
      hx(r[5] & 0xf, 1) +
      hx(r[6], 2);
    hw = hx(r[7], 2);
    ci = r[8];
    di = r[9];
    b10 = r[10];
    const ses = c.name === 'SES' && r[1] === 0x15;
    bi = hx(r[ses ? 14 : 13], 2);
    sw = hx(r[ses ? 15 : 14], 2);
  }
  e.w32(DI_, di);
  e.w32(CI_, ci);
  e.w32(B10_, b10);
  e.w32(VI_, vi);
  e.w32(HW_, e.lstr(hw));
  e.w32(SW_, e.lstr(sw));
  e.w32(BI_, e.lstr(bi));
  const ps = (part + '   hw: ' + hw + '  sw: ' + sw).slice(0, 35);
  e.mem.write(form + 0x292, [
    ps.length,
    ...Array.from(ps, (x) => x.charCodeAt(0) & 0xff),
  ]);
  e.w32(form + 0x58c, c.kwp ? 0x40 : 0);
  e.w32(form + 0x580, c.addr);
  e.w32(form + 0x584, c.ds2addr);
  e.w32(form + 0x588, c.addr);
}

function countsStubs(e) {
  const c = e.cpu;
  c.hook(0x6b6f18, (cpu) => {
    e.sends.push(['list', cpu.arg(1) & 0xff, cpu.r[ECX]]);
    cpu.ret(8);
  });
  c.hook(0x5ecb20, (cpu) => {
    e.sends.push(['srsunlock']);
    cpu.ret();
  });
  c.hook(0x6cd674, (cpu) => {
    e.mem.w32(cpu.r[EDX], 0);
    cpu.ret();
  });
  const zero = (cpu) => {
    cpu.r[EAX] = 0;
    cpu.ret();
  };
  c.hook(0x676540, zero);
  c.hook(0x676394, zero);
}

/** Fixture cases of one kind. */
function cases(kind) {
  return JSON.parse(fs.readFileSync(path.join(FIX, `scanner-${kind}.json`)));
}

/**
 * Set up one case and return the routine call to make, plus a reader for the result.
 * @returns {{fn: number, args: object, result: () => object, want: object}}
 */
function prepare(kind, e, c) {
  const form = begin(e, c.answers);
  if (kind === 'algorithm') {
    algorithmState(e, form, c);
    return {
      fn: ROUTINE.algorithm,
      args: { eax: e.lstr(c.name) },
      result: () => ({
        alg: e.r32(form + 0x2b8),
        probes: e.sends
          .filter((s) => s[0] !== 'sleep' && s[2] !== 0x46f1)
          .map((s) => [s[2], s[1]]),
      }),
      want: { alg: c.alg, probes: c.probes },
    };
  }
  if (kind === 'counts') {
    e.w32(form + 0x2b8, c.alg);
    e.w32(form + 0x58c, c.flags);
    e.w32(form + 0x580, c.addr);
    e.w32(form + 700, 0x7777);
    e.w32(form + 0x404, 0x7777);
    e.w32(DI_, c.di || 0);
    const out = e.alloc(4);
    return {
      fn: ROUTINE.counts,
      args: { eax: form, edx: 1, ecx: e.pstr(c.name), stack: [out] },
      result: () => ({
        sends: e.sends,
        errors: e.r32(form + 700) | 0,
        shadow: e.r32(form + 0x404) | 0,
        flagsAfter: e.r32(form + 0x58c) >>> 0,
      }),
      want: {
        sends: c.sends,
        errors: c.errors,
        shadow: c.shadow,
        flagsAfter: c.flagsAfter,
      },
    };
  }
  e.w32(form + 0x2b8, c.alg);
  e.w32(form + 0x58c, c.flags);
  e.w32(form + 0x580, c.addr);
  e.w32(form + 0x404, c.shadow);
  return {
    fn: ROUTINE.clear,
    args: { eax: form, edx: e.pstr(c.name) },
    result: () => e.sends,
    want: c.sends,
  };
}

/** An engine set up for one kind of case. */
function engineFor(kind) {
  const e = engine();
  if (kind === 'counts') countsStubs(e);
  return e;
}

module.exports = {
  IMAGE,
  KINDS: ['algorithm', 'counts', 'clear'],
  cases,
  prepare,
  engineFor,
};
