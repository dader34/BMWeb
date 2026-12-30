#!/usr/bin/env node
// Checks the GS8.60.4 checksums, reads and writes against a simulated transmission.
// Set GS8604_DIR to a folder of BMW .0DA and .0PA files to also check real ones.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

global.bmwSleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 1)));
global.busTrace = {
  hex: (b) =>
    Array.from(b || [], (x) => x.toString(16).padStart(2, '0')).join(' '),
};
const W = require('../../app/renderer/core/webshim/ds2-wire.js');
Object.assign(global, W);
const G = require('../../app/renderer/core/flash/gs20.js');
Object.assign(global, G);
const P = require('../../app/renderer/core/flash/gs20-program.js');
Object.assign(global, P);
const T = require('../../app/renderer/core/flash/gs8604.js');

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};
const xor = (bytes) => bytes.reduce((a, b) => a ^ b, 0);
const put = (image, at, text) => {
  for (let i = 0; i < text.length; i++) image[at + i] = text.charCodeAt(i);
};
const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

const LIMIT_AT = 0x5fe5;
const LOG_AT = 0x4c50;
const PROGRAM_LOG_AT = 0x52e8;
const PROGRAM_LIST_AT = 0x4420;

/** A calibration for a program release, checksum valid. */
function makeCal(release) {
  const cal = new Uint8Array(0x10000);
  for (let i = 0; i < cal.length; i++) cal[i] = (i * 7 + 13) & 0xff;
  cal.fill(0xff, 0x100, 0x200);
  put(
    cal,
    0xffce,
    `B223K_${release}C04128B223K_${release}C04128B223K_${release}C04128`
  );
  return T.gs8604Checksum.correct(cal);
}

/** A program of a release, checksum valid. */
function makeProgram(release) {
  const program = new Uint8Array(0x68000);
  for (let i = 0; i < program.length; i++) program[i] = (i * 5 + 3) & 0xff;
  program.fill(0xff, 0x7f80, 0x8100); // blank across a sector edge
  put(program, 0x67f7c, `B223K_${release}C0`);
  return T.gs8604ProgramChecksum.correct(program);
}

/** Fill the first records of a boot block write log. */
function useLog(flash, records, at = LOG_AT) {
  for (let i = 0; i < records; i++)
    flash.set([0xa5, 0xa5, 0, 4, 0, 0, 0xa5, 0xa5], at + i * 8);
}

/** A transmission with stock software, its write size limit in the boot block. */
function makeTcu(limit = 127) {
  const flash = new Uint8Array(0x80000);
  for (let i = 0; i < flash.length; i++) flash[i] = (i * 5 + (i >> 8)) & 0xff;
  flash[LIMIT_AT] = limit;
  flash.fill(0xff, PROGRAM_LIST_AT, LIMIT_AT - 1);
  useLog(flash, 9);
  useLog(flash, 1, PROGRAM_LOG_AT);
  flash.fill(1, PROGRAM_LIST_AT, PROGRAM_LIST_AT + 32);
  flash.set(makeProgram('0522'), 0x8000);
  flash.set(makeCal('0522'), 0x70000);
  const t = {
    flash,
    baud: 9600,
    unlocked: false, // the boot block answers from here on
    fastBeforeErase: false,
    erased: false,
    region: 0,
    awaits: 14,
    volts: 160, // 12.93 V
    checksumCheck: true,
    loseWrite: 0,
    writes: 0,
    log: [],
  };
  const reply = (status, data = []) => {
    const body = [0x32, data.length + 4, status, ...data];
    return [...body, xor(body)];
  };
  t.exchange = async (out, comm) => {
    if (comm.baud !== t.baud) throw new Error('IFH-0009: no answer');
    const p = out.slice(2);
    t.log.push(p);
    if (t.unlocked && [0x05, 0x0b].includes(p[0])) return reply(0xff); // unknown to the boot block
    const at24 = (i) => (p[i] << 16) | (p[i + 1] << 8) | p[i + 2];
    switch (p[0]) {
      case 0x00:
        return reply(0xa0, [0, 0, 0]);
      case 0x05:
        return reply(0xa0);
      case 0x91: {
        const answer = reply(0xa0);
        t.baud = at24(1);
        if (t.baud > 9600 && !t.erased) t.fastBeforeErase = true;
        if (t.baud > 9600 && t.erased) t.wentFast = true;
        return answer;
      }
      case 0x0b: {
        const block = new Array(45).fill(0);
        block[7] = t.volts;
        return reply(0xa0, block);
      }
      case 0x0d: {
        const info = new Array(72).fill(0xff);
        info.splice(63, 3, 0x00, LIMIT_AT >> 8, LIMIT_AT & 0xff);
        return reply(0xa0, info);
      }
      case 0x06: {
        const at = at24(2);
        if (p[1] !== 0 || at >= flash.length) return reply(0xb0);
        return reply(0xa0, Array.from(flash.subarray(at, at + p[5])));
      }
      case 0x0a:
        if (!t.checksumCheck) return reply(0xa2);
        return reply(0xa0, [
          T.gs8604Checksum.verify(flash.subarray(0x70000)) ? 0 : 4,
        ]);
      case 0x90: {
        if (p.length === 5 && p[1] === 0x42 && p[2] === 0x4d && p[3] === 0x57) {
          t.seed = p[4];
          t.challenge = reply(
            0xa0,
            Array.from({ length: 42 }, (_, i) => (i * 11 + p[4]) & 0x7f)
          );
          return t.challenge;
        }
        const c = t.challenge;
        for (let i = 0; i < 4; i++)
          if (
            p[1 + i] !==
            ((c[(t.seed + i) % 46] + c[18 + i] + c[41 + i]) & 0xff)
          )
            return reply(0xb0);
        t.unlocked = true;
        return reply(0xa0, [0]);
      }
      case 0x07: {
        if (!t.unlocked) return reply(0xa2);
        const at = at24(2);
        const done = (count, sub) =>
          reply(0xa0, [p[1], p[2], p[3], p[4], count, sub]);
        assert.ok(
          at >= 0x8000 && at < 0x80000,
          'flash commands stay out of the boot block'
        );
        const region = at < 0x70000 ? 0x8000 : 0x70000;
        if (p[1] === 0x0f) {
          t.writing = false; // the status request ends programming
          const text = (a) => String.fromCharCode(...flash.subarray(a, a + 12));
          const fits = text(0x6ff7c) === text(0x7ffce);
          return done(0, region === 0x8000 && !fits ? t.awaits : 1);
        }
        if (p[1] === 0x06) {
          assert.strictEqual(at, region, 'erase at the region start');
          assert.ok(!t.writing, 'one region at a time');
          flash.fill(0xff, region, region === 0x8000 ? 0x70000 : 0x80000);
          t.region = region;
          t.erased = true;
          t.writing = true;
          return done(0, 1);
        }
        assert.strictEqual(p[1], 0x02);
        assert.ok(t.erased, 'written after the erase');
        assert.strictEqual(t.region, region, 'written to the erased region');
        assert.ok(p[5] > 0, 'no empty write');
        assert.ok(p.length + 3 <= limit, 'within the reported write size');
        if (!t.writing) return reply(0xa2, [p[1], p[2], p[3], p[4], 0, 7]);
        const data = p.slice(6);
        assert.strictEqual(data.length, p[5]);
        if (data.some((_, i) => flash[at + i] !== 0xff)) return done(0, 3);
        flash.set(data, at);
        t.writes++;
        if (t.writes === t.loseWrite) throw new Error('IFH-0009: no answer');
        return done(data.length, 1);
      }
      default:
        return reply(0xb0);
    }
  };
  return t;
}
const on = (t) => {
  global.ds2WireSession = (fn, opts) => fn(new W.Ds2Wire(t.exchange, opts));
};
const write = (cal, opts = {}) =>
  G.gs20WriteCalibration(cal, {
    confirmed: true,
    unit: T.GS8604_UNIT,
    ...opts,
  });

(async () => {
  console.log('\ncalibration');
  const cal = makeCal('0522');
  assert.ok(T.gs8604Checksum.verify(cal));
  assert.strictEqual(T.gs8604Checksum.version(cal), 'B223K_0522C04128');
  assert.strictEqual(T.gs8604Checksum.release(cal), '22');
  const edited = Uint8Array.from(cal);
  edited[0x1234] ^= 1;
  assert.ok(!T.gs8604Checksum.verify(edited));
  assert.ok(T.gs8604Checksum.verify(T.gs8604Checksum.correct(edited)));
  assert.strictEqual(T.gs8604Checksum.version(new Uint8Array(0x10000)), null);
  assert.throws(() => T.gs8604Checksum.compute(new Uint8Array(9)), /64 KB/);
  assert.ok(T.gs8604IsPart('7548312') && T.gs8604IsPart(' 7522980 '));
  assert.ok(!T.gs8604IsPart('7552700') && !T.gs8604IsPart(''));
  const log = makeTcu().flash.slice(LOG_AT, LOG_AT + 211 * 8);
  assert.strictEqual(T.gs8604WritesLeft(log), 50);
  log[0] = 0;
  assert.strictEqual(T.gs8604WritesLeft(log), null);
  ok('checksum, version, release, part numbers and writes left');

  const dir = process.env.GS8604_DIR;
  const files =
    dir && fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => /\.0da$/i.test(f))
      : [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'latin1');
    const real = T.gs8604DatenFile.decode(text);
    assert.ok(T.gs8604Checksum.verify(real), `${f} checksum`);
    assert.ok(T.gs8604Checksum.version(real), `${f} version`);
    assert.ok(T.gs8604DatenFile.readVehicle(text), `${f} vehicle`);
  }
  const programs =
    dir && fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => /\.0pa$/i.test(f))
      : [];
  for (const f of programs) {
    const real = T.gs8604DatenFile.decodeProgram(
      fs.readFileSync(path.join(dir, f), 'latin1')
    );
    assert.ok(T.gs8604ProgramChecksum.verify(real), `${f} checksum`);
    assert.ok(T.gs8604ProgramChecksum.version(real), `${f} version`);
  }
  if (files.length)
    ok(
      `${files.length} BMW calibrations and ${programs.length} programs verify`
    );
  else console.log('  skip  BMW calibrations (set GS8604_DIR to run this)');

  console.log('\nread');
  let t = makeTcu();
  on(t);
  const read = await G.gs20ReadCalibration({ unit: T.GS8604_UNIT });
  assert.ok(same(read, t.flash.subarray(0x70000)));
  assert.strictEqual(t.baud, 9600);
  let last = 0;
  const full = await T.gs8604ReadFull({ onProgress: (p) => (last = p) });
  assert.ok(same(full, t.flash));
  assert.strictEqual(last, 100);
  assert.ok(!t.log.some((p) => p[0] === 0x07 || p[0] === 0x90));
  assert.strictEqual(t.baud, 9600);
  assert.strictEqual(T.gs8604CheckImage(full), null);
  full[0x9000] ^= 1;
  assert.match(T.gs8604CheckImage(full), /^program checksum/);
  assert.match(T.gs8604CheckImage(full.subarray(1)), /not 512 KB/);
  assert.deepStrictEqual(await T.gs8604ReadWritesLeft(), {
    program: 52,
    calibration: 50,
  });
  t.flash.fill(1, PROGRAM_LIST_AT, PROGRAM_LIST_AT + 57 * 32);
  t.flash[LOG_AT] = 0;
  assert.deepStrictEqual(await T.gs8604ReadWritesLeft(), {
    program: 3,
    calibration: null,
  });
  assert.ok(!t.log.some((p) => p[0] === 0x07 || p[0] === 0x90));
  assert.strictEqual(t.baud, 9600);
  ok('reads and writes left match, no unlock or flash command sent');

  console.log('\nwrite');
  const next = Uint8Array.from(cal);
  next[0x4000] ^= 0x55; // stale checksum on purpose
  for (const limit of [127, 40, 255]) {
    t = makeTcu(limit);
    on(t);
    const before = t.flash.slice(0, 0x70000);
    const r = await write(next);
    assert.strictEqual(r.checksumCorrected, true);
    assert.strictEqual(r.volts, 12.93);
    assert.ok(
      same(t.flash.subarray(0x70000), T.gs8604Checksum.correct(next)),
      'flash holds the corrected calibration'
    );
    assert.ok(same(t.flash.subarray(0, 0x70000), before), 'the rest untouched');
    assert.strictEqual(t.baud, 9600);
    assert.ok(t.wentFast && !t.fastBeforeErase, 'fast only after the erase');
  }
  ok('written with a corrected checksum, in chunks the transmission allows');

  t = makeTcu();
  t.checksumCheck = false;
  on(t);
  await write(next);
  ok('a transmission without the checksum check is not a failed write');

  const program = makeProgram('0520');
  const cal20 = makeCal('0520');
  const writeProgram = (image, calibration = null) =>
    T.gs8604WriteProgram(image, { confirmed: true, calibration });
  for (const awaits of [14, 15]) {
    t = makeTcu();
    t.awaits = awaits;
    on(t);
    const boot = t.flash.slice(0, 0x8000);
    const stale = Uint8Array.from(program);
    stale[0x67ffe] ^= 1;
    const r = await writeProgram(stale, cal20);
    assert.strictEqual(r.checksumCorrected, true);
    assert.ok(same(t.flash.subarray(0x8000, 0x70000), program));
    assert.ok(same(t.flash.subarray(0x70000), cal20));
    assert.ok(same(t.flash.subarray(0, 0x8000), boot), 'boot block untouched');
    assert.strictEqual(t.baud, 9600);
  }
  ok('another release: the program, then its calibration');

  const shown = async (run) => {
    const lines = [];
    on(makeTcu());
    await run({
      confirmed: true,
      onStage: (s) => lines.push(s),
      onProgress: (p, what) => lines.includes(what) || lines.push(what),
    });
    return lines;
  };
  assert.deepStrictEqual(await shown((o) => write(next, o)), [
    'Requesting Security Access',
    'Erasing Flash',
    'Flashing ECU',
    'Flashing',
    'Checking checksum',
  ]);
  assert.deepStrictEqual(
    await shown((o) =>
      T.gs8604WriteProgram(program, { ...o, calibration: cal20 })
    ),
    [
      'Requesting Security Access',
      'Erasing Flash',
      'Flashing Program',
      'Flashing program',
      'Erasing Calibration',
      'Flashing Calibration',
      'Flashing calibration',
      'Checking checksum',
    ]
  );
  ok('the log shows the same lines as the other units');

  t = makeTcu();
  on(t);
  await writeProgram(makeProgram('0522'));
  assert.strictEqual(
    t.log.filter((p) => p[0] === 0x07 && p[1] === 0x06).length,
    1
  );
  assert.ok(same(t.flash.subarray(0x70000), cal));
  ok('the same release keeps the calibration');

  console.log('\nrefusals');
  const refused = async (setup, image, message, run = write) => {
    t = makeTcu();
    setup(t);
    on(t);
    await assert.rejects(run(image), message);
    assert.ok(!t.erased, 'nothing erased');
    assert.ok(!t.log.some((p) => p[0] === 0x07), 'no flash command sent');
  };
  await refused(() => {}, makeCal('0520'), /for program B223K_0520C0/);
  await refused(
    (x) => x.flash.fill(0xff, 0x6ff7c, 0x6ff88),
    next,
    /no GS8\.60\.4 program/
  );
  await refused(() => {}, new Uint8Array(0x10000), /not a GS8\.60\.4/);
  await refused((x) => (x.flash[LIMIT_AT] = 9), next, /write size/);
  await refused(
    (x) => useLog(x.flash, 208),
    next,
    /no calibration writes left/
  );
  // 11.2 V here; the GS20's scale would read it as 14.1 V
  await refused((x) => (x.volts = 138), next, /battery is 11\.\d V/);
  ok(
    'another program, no program, a foreign file, no write size, no writes left, low battery'
  );

  const both = (image) => writeProgram(image, cal20);
  await refused(
    () => {},
    program,
    /the one on the transmission is for/,
    writeProgram
  );
  await refused(
    () => {},
    program,
    /the loaded one is for/,
    (image) => writeProgram(image, cal)
  );
  await refused(() => {}, new Uint8Array(0x68000), /not a GS8\.60\.4/, both);
  await refused(
    (x) => x.flash.fill(0, 0x6ff7c, 0x6ff88),
    program,
    /did not identify/,
    both
  );
  await refused(
    (x) => useLog(x.flash, 208, PROGRAM_LOG_AT),
    program,
    /no program writes left/,
    both
  );
  await refused(
    (x) => x.flash.fill(1, PROGRAM_LIST_AT, PROGRAM_LIST_AT + 60 * 32),
    program,
    /no program writes left/,
    both
  );
  await refused(
    (x) => useLog(x.flash, 208),
    program,
    /no calibration writes left/,
    both
  );
  assert.throws(() => T.gs8604WriteProgram(program, {}), /confirmation/);
  ok('a program without its calibration, a foreign one, none left');

  // blank program area, as after an interrupted write
  t = makeTcu();
  t.flash.fill(0xff, 0x8000);
  t.loseWrite = 4000; // in the calibration
  on(t);
  await assert.rejects(both(program), (e) => {
    assert.ok(e.eraseStarted && e.programWritten && e.calibrationEraseStarted);
    return true;
  });
  t.loseWrite = 0;
  await both(program);
  assert.strictEqual(T.gs8604CheckImage(Uint8Array.from(t.flash)), null);
  ok('an interrupted program write is taken again');

  t = makeTcu();
  t.loseWrite = 5;
  on(t);
  await assert.rejects(write(next), /not blank/);
  t.loseWrite = 0;
  t.fastBeforeErase = false;
  assert.strictEqual(t.baud, 9600, 'left at 9600 to be written again');
  await write(next);
  assert.ok(same(t.flash.subarray(0x70000), T.gs8604Checksum.correct(next)));
  ok(
    'a lost answer stops the write; the boot block takes it when written again'
  );

  console.log(`\ngs8604: ${passed} checks passed`);
})().catch((e) => {
  console.error(`\nFAILED: ${e.stack || e}`);
  process.exit(1);
});
