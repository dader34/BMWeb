#!/usr/bin/env node
// Checks the GS20 log clear: the routine's bytes, the program patch, and the session against a pretend module.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

global.bmwSleep = () => Promise.resolve();
global.busTrace = {
  hex: (b) =>
    b
      ? Array.from(b, (x) =>
          (x & 0xff).toString(16).padStart(2, '0').toUpperCase()
        ).join(' ')
      : '',
};
global.webBus = { connected: true };
global.withBusLock = (fn) => fn();
const W = require('../../app/renderer/core/webshim/ds2-wire.js');
Object.assign(global, W);
global.ds2WireSession = (fn, opts) =>
  fn(new W.Ds2Wire((out, comm) => global.webBusRawExchange(out, comm), opts));
Object.assign(global, require('../../app/renderer/core/flash/gs20.js'));
const P = require('../../app/renderer/core/flash/gs20-program.js');
Object.assign(global, P);
const L = require('../../app/renderer/core/flash/gs20-log-clear.js');

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};
const xor = (bytes) => bytes.reduce((a, b) => a ^ b, 0);
const fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/gs20-log-clear.json'), 'utf8')
);
const PROGRAM = 0x0a0000;

/** A program with the read patch's marks and filler where the routine goes. */
function readPatchProgram() {
  const p = new Uint8Array(P.GS20_PROGRAM_LENGTH).fill(0x11);
  p.fill(0xf8, 0x0ad3fe - PROGRAM, 0x0ad3fe - PROGRAM + 3074);
  p.set([0x47, 0xf6, 0x08, 0x00], 0x0ad34c - PROGRAM);
  p.set([0xfa, 0x0a, 0x4c, 0xd3], 0x0cfffc - PROGRAM);
  return P.gs20ProgramChecksum.corrected(p).image;
}

/** A module: 512 KB of flash behind the read patch, and the clear itself. */
function fakeModule(opts = {}) {
  const flash = new Uint8Array(0x80000).fill(0xff);
  for (let i = 0x8000; i < 0xd000; i++) flash[i] = (i * 7) & 0xff;
  flash.fill(0xf8, 0xd000, 0xf000);
  for (let i = 0; i < (opts.entries == null ? 11 : opts.entries); i++)
    flash[0xf000 + i * 46] = 0x20;
  flash.fill(0x00, 0xfff7, 0x10000);
  flash.set([0xfa, 0, 0, 0, 0xfa, 0, 0, 0], 0);
  const program = opts.noRoutine
    ? readPatchProgram()
    : L.gs20LogClear.patch(readPatchProgram());
  flash.set(program, 0x20000);
  const m = { flash, sent: [], away: 0, cleared: false };
  const frame = (status, body) => {
    const f = [0x32, body.length + 4, status, ...body];
    f.push(xor(f));
    return f;
  };
  m.wire = async (out) => {
    const payload = out.slice(2);
    m.sent.push(payload.slice(0, 6));
    if (m.away > 0) {
      m.away--;
      throw new Error('IFH-0009: no answer');
    }
    if (payload[0] === 0x00) return frame(0xa0, [0x37, 0x35]);
    if (payload[0] === 0x0b)
      return frame(
        0xa0,
        new Array(45).fill(0).map((_, i) => (i === 7 ? opts.volts || 132 : 0))
      );
    if (payload[0] === 0x06 && payload[1] === 0x00) {
      const at =
        ((payload[2] << 16) | (payload[3] << 8) | payload[4]) - 0x80000;
      if (at < 0x5fe00) return frame(0xb0, []);
      return frame(0xa0, Array.from(flash.subarray(at, at + payload[5])));
    }
    if (payload[0] === 0x06 && payload[1] === 0x08) {
      const at =
        ((payload[2] << 16) | (payload[3] << 8) | payload[4]) - 0x80000;
      return frame(0xa0, Array.from(flash.subarray(at, at + payload[5])));
    }
    if (payload[0] === 0x06 && payload[1] === 0x09) {
      if (opts.refuse) return frame(0xb0, []);
      if (!opts.deaf) {
        flash.fill(0xff, 0xf000, 0xff00);
        m.cleared = true;
        if (opts.damage) flash[0x8123] ^= 1;
      }
      m.away = 3;
      throw new Error('IFH-0009: no answer');
    }
    return frame(0xb0, []);
  };
  return m;
}

async function clear(m, opts = {}) {
  global.webBusRawExchange = m.wire;
  let sector = null;
  const r = await L.gs20ClearLog({
    confirmed: true,
    fast: false,
    onSector: (b) => (sector = b),
    ...opts,
  });
  return { ...r, sector };
}
const sentClear = (m) => m.sent.some((p) => p[0] === 0x06 && p[1] === 0x09);

(async () => {
  console.log('\nroutine and patch');
  assert.strictEqual(
    Buffer.from(L.gs20LogClear.CODE).toString('hex'),
    fixture.code
  );
  assert.strictEqual(L.gs20LogClear.ADDRESS, fixture.at);
  assert.deepStrictEqual(L.GS20_LOG_CLEAR_REQUEST, fixture.request);
  ok("the routine is the builder's, byte for byte");

  const base = readPatchProgram();
  const patched = L.gs20LogClear.patch(base);
  assert.ok(L.gs20LogClear.has(patched) && !L.gs20LogClear.has(base));
  assert.ok(P.gs20ProgramChecksum.verify(patched));
  assert.ok(P.gs20ProgramHasReadPatch(patched));
  assert.deepStrictEqual(
    Array.from(patched.subarray(0x0cfffc - PROGRAM, 0x0d0000 - PROGRAM)),
    [0xfa, 0x0a, fixture.at & 0xff, (fixture.at >> 8) & 0xff]
  );
  let changed = 0;
  for (let i = 0; i < base.length; i++) if (base[i] !== patched[i]) changed++;
  assert.ok(changed <= fixture.code.length / 2 + 2 + 2);
  assert.deepStrictEqual(L.gs20LogClear.patch(patched), patched);
  ok(
    'patch adds the routine, takes the jump, corrects the checksum, and is safe to repeat'
  );

  const back = L.gs20LogClear.stock(base);
  assert.ok(P.gs20ProgramChecksum.verify(back));
  assert.ok(!P.gs20ProgramHasReadPatch(back));
  assert.deepStrictEqual(
    Array.from(back.subarray(0x0c9d72 - PROGRAM, 0x0c9d74 - PROGRAM)),
    [0x7c, 0x9e]
  );
  assert.throws(() => L.gs20LogClear.stock(patched), /not the built-in/);
  const tailOf = (p) => p.subarray(0x0dfe00 - PROGRAM);
  assert.ok(L.gs20LogClear.tailMatches(back, tailOf(back)));
  assert.ok(!L.gs20LogClear.tailMatches(back, tailOf(base)));
  assert.ok(!L.gs20LogClear.tailMatches(patched, tailOf(base)));
  ok(
    'the stock program comes back out of the read-patch program; the tail tells the three apart'
  );

  const stock = new Uint8Array(P.GS20_PROGRAM_LENGTH).fill(0x11);
  assert.throws(() => L.gs20LogClear.patch(stock), /read-patch program only/);
  const busy = readPatchProgram();
  busy[0x0ad410 - PROGRAM] = 0x00;
  assert.throws(() => L.gs20LogClear.patch(busy), /not free/);
  const other = readPatchProgram();
  other[0x0cfffe - PROGRAM] = 0x00;
  assert.throws(() => L.gs20LogClear.patch(other), /not the known one/);
  ok('patch refuses a stock program, a used place and an unknown read patch');

  const real = path.join(
    __dirname,
    '../../app/renderer/data/gs20_7552700_readpatch_program.bin'
  );
  if (fs.existsSync(real)) {
    const built = L.gs20LogClear.patch(new Uint8Array(fs.readFileSync(real)));
    assert.ok(P.gs20ProgramChecksum.verify(built) && L.gs20LogClear.has(built));
    assert.strictEqual(P.gs20ProgramRelease(built), '90');
    assert.strictEqual(
      require('crypto')
        .createHash('sha256')
        .update(L.gs20LogClear.stock(new Uint8Array(fs.readFileSync(real))))
        .digest('hex'),
      '4f55bc0aad442a0a08f7947f5f158f76b1cc13c0b483ca5725f710739dce766e'
    );
    ok(
      'the built-in read-patch program takes the routine and gives back the stock program exactly'
    );
  } else console.log('  skip  built-in read-patch program not on this machine');

  console.log('\nsession');
  let m = fakeModule();
  let r = await clear(m);
  assert.deepStrictEqual(
    [r.cleared, r.entriesBefore, m.cleared],
    [true, 11, true]
  );
  assert.strictEqual(r.sector.length, 0x8000);
  assert.strictEqual(r.sector[0x7000], 0x20);
  assert.strictEqual(
    m.sent.filter((p) => p[0] === 0x06 && p[1] === 0x09).length,
    1
  );
  ok(
    'clears a log with 11 entries, sends the request once, hands back the sector as it was'
  );

  await assert.rejects(
    async () => L.gs20ClearLog({ fast: false }),
    /confirmation/
  );
  ok('refuses without a confirmation');

  m = fakeModule({ noRoutine: true });
  await assert.rejects(clear(m), /no log clear; install the read patch again/);
  assert.ok(!sentClear(m));
  ok('a read patch without the routine: nothing is sent');

  m = fakeModule({ volts: 110 });
  await assert.rejects(clear(m), /11\.2 V.*Nothing was changed/);
  assert.ok(!sentClear(m));
  ok('a low supply: nothing is sent');

  m = fakeModule({ refuse: true });
  await assert.rejects(clear(m), /refused the log clear.*Nothing was changed/);
  ok('a refusal is reported as one');

  m = fakeModule({ deaf: true });
  r = await clear(m);
  assert.strictEqual(r.cleared, false);
  ok('a request the module never ran reads as an unchanged log');

  m = fakeModule({ damage: true });
  await assert.rejects(clear(m), /reads differently.*Do not switch off/);
  ok(
    'a boot sector that changed is reported, with the advice to keep power on'
  );

  m = fakeModule();
  const base6 = m.wire;
  m.wire = async (out) => {
    if (m.cleared) throw new Error('IFH-0009: no answer');
    return base6(out);
  };
  await assert.rejects(clear(m), /did not answer after the log clear/);
  ok('a module that stays silent afterwards is reported');

  m = fakeModule({ noRoutine: true });
  const unchanged = await clear(m).catch((e) => e.unchanged);
  const low = await clear(fakeModule({ volts: 110 })).catch((e) => e.unchanged);
  const refused = await clear(fakeModule({ refuse: true })).catch(
    (e) => e.unchanged
  );
  const damaged = await clear(fakeModule({ damage: true })).catch(
    (e) => e.unchanged
  );
  assert.deepStrictEqual(
    [unchanged, low, refused, damaged],
    [true, true, true, undefined]
  );
  ok(
    'errors that left the module as it was say so; a changed boot sector does not'
  );

  console.log('\nprogram tail');
  m = fakeModule({ noRoutine: true });
  global.webBusRawExchange = m.wire;
  const tail = await L.gs20ReadProgramTail();
  assert.strictEqual(tail.length, 0x200);
  assert.ok(L.gs20LogClear.tailMatches(readPatchProgram(), tail));
  assert.ok(!L.gs20LogClear.tailMatches(L.gs20LogClear.stock(base), tail));
  ok('the tail read off a module picks out the program it runs');

  console.log('\nprobe');
  global.webBusRawExchange = fakeModule().wire;
  assert.strictEqual(await L.gs20ProbeLogClear(), null);
  global.webBusRawExchange = fakeModule({ noRoutine: true }).wire;
  assert.match(await L.gs20ProbeLogClear(), /no log clear/);
  ok('the probe tells a module with the routine from one without');

  console.log(`\ngs20-log-clear: ${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
