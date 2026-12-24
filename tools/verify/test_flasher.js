#!/usr/bin/env node
// Checks the ECU-backup engine (flasher.js) against simulated DMEs: crypto, read order, teardown and safety rails.
const assert = require('assert');
const crypto = require('crypto');

global.Settings = { get: () => 'no' };

const F = require('../../app/renderer/core/flash/flasher.js');
const byId = (id) => F.FLASH_PROFILES.find((p) => p.id === id);
const MS45 = byId('MS45');
const MSV70 = byId('MSV70');
const MSS70 = byId('MSS70');
const MS43 = byId('MS43');
const MS42 = byId('MS42');
for (const p of [MS45, MSV70, MSS70, MS43, MS42]) assert.ok(p, 'profile');

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};
const hex = (u) =>
  Array.from(u)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
const enc = (s) => new TextEncoder().encode(s);
const tel = (u) =>
  Array.from(u)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('-')
    .toUpperCase();

// ── 1. MD5 ──
console.log('\nMD5 (RFC 1321 vectors)');
for (const [s, want] of [
  ['', 'd41d8cd98f00b204e9800998ecf8427e'],
  ['abc', '900150983cd24fb0d6963f7d28e17f72'],
  ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
  [
    'The quick brown fox jumps over the lazy dog',
    '9e107d9d372bb6826bd81d3542a419d6',
  ],
  [
    '12345678901234567890123456789012345678901234567890123456789012345678901234567890',
    '57edf4a22be3c955ac49da2e2107b67a',
  ],
]) {
  assert.strictEqual(hex(F._md5(enc(s))), want, `md5(${JSON.stringify(s)})`);
}
for (let n = 0; n < 40; n++) {
  const buf = crypto.randomBytes(1 + Math.floor(Math.random() * 200));
  assert.strictEqual(
    hex(F._md5(buf)),
    crypto.createHash('md5').update(buf).digest('hex'),
    `md5 of ${buf.length} random bytes`
  );
}
ok('MD5 matches the RFC vectors and Node on 40 random binary inputs');

// serial number from each telegram shape
{
  const H = (s) => Uint8Array.from(s.split(' ').map((x) => parseInt(x, 16)));
  const serial = '31 30 34 4D';
  for (const shape of [
    'B8 F1 12 0B 5A 89 35 30 33 31 30 31 30 34 4D CC',
    'B8 F1 12 0B 5A 89 35 30 33 31 30 31 30 34 4D',
    '8B F1 12 5A 89 35 30 33 31 30 31 30 34 4D CC',
    '80 F1 12 0B 5A 89 35 30 33 31 30 31 30 34 4D CC',
    '5A 89 35 30 33 31 30 31 30 34 4D',
  ]) {
    assert.strictEqual(
      hex(F.flasherSerialFromReply(H(shape))),
      serial.replace(/ /g, '').toLowerCase(),
      `serial from ${shape}`
    );
  }
}
ok("the serial is the payload's last 4 bytes in every telegram shape");

// programming mode baud: 19200 over the WiFi adapter, 115200 on a cable
{
  const {
    adapterSetting,
  } = require('../../app/renderer/core/webshim/adapter-port.js');
  global.adapterSetting = adapterSetting;
  global.gatewaySetting = () => 'adapter://192.168.4.1:23';
  assert.strictEqual(
    F.flasherProgrammingArg('ECUPM;PC115200'),
    'ECUPM;PC19200'
  );
  assert.strictEqual(F.flasherProgrammingArg(';115200;;15'), ';19200;;15');
  assert.strictEqual(
    F.flasherProgrammingArg('00;120;24;240;00'),
    '00;120;24;240;00'
  );
  global.gatewaySetting = () => '';
  assert.strictEqual(
    F.flasherProgrammingArg('ECUPM;PC115200'),
    'ECUPM;PC115200'
  );
  global.gatewaySetting = () => 'ws://192.168.1.5:8765';
  assert.strictEqual(F.flasherProgrammingArg(';115200'), ';115200');
  delete global.gatewaySetting;
  delete global.adapterSetting;
}
ok('programming mode runs at 19200 over the WiFi adapter, 115200 on a cable');

// ── 2. security-access message ──
console.log('\nsecurity-access message');
// independent reference implementation
function reference(key, userId, serial, seed) {
  const toHash = new Uint8Array([...userId, ...serial, ...seed]);
  const hash = F._md5(toHash);
  let m = 0n;
  for (let i = hash.length - 1; i >= 0; i--) m = (m << 8n) | BigInt(hash[i]);
  let c = F._modPow(m, key.d, key.n);
  const enc64 = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    enc64[i] = Number(c & 0xffn);
    c >>= 8n;
  }
  const payload = new Uint8Array(65);
  payload[64] = 3;
  for (let i = 0; i < 16; i++) {
    payload[0 + 4 * i] = enc64[3 + 4 * i];
    payload[1 + 4 * i] = enc64[2 + 4 * i];
    payload[2 + 4 * i] = enc64[1 + 4 * i];
    payload[3 + 4 * i] = enc64[0 + 4 * i];
  }
  const header = [
    1, 0, 0, 0, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0x44, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0x10,
  ];
  return new Uint8Array([...header, ...payload]);
}
const keyOf = (p, type) =>
  p.security.keys ? p.security.keys[type] : p.security;
for (let n = 0; n < 4; n++) {
  const userId = crypto.randomBytes(4);
  const serial = crypto.randomBytes(4);
  const seed = crypto.randomBytes(4);
  const msgs = {};
  for (const [p, type] of [
    [MS45, 'MS45.1'],
    [MSV70, 'MSV70'],
    [MSS70, 'MSS70'],
  ]) {
    const got = F._rsaSecurityMessage(p.security, userId, serial, seed, type);
    const want = reference(keyOf(p, type), userId, serial, seed);
    assert.strictEqual(got.length, 90, '25-byte header + 65-byte payload');
    assert.deepStrictEqual(Array.from(got), Array.from(want), `${type} #${n}`);
    msgs[type] = hex(got);
  }
  // each key signs differently
  assert.notStrictEqual(msgs['MS45.1'], msgs.MSV70);
  assert.notStrictEqual(msgs.MSV70, msgs.MSS70);
  assert.notStrictEqual(msgs['MS45.1'], msgs.MSS70);
}
assert.throws(
  () =>
    F._rsaSecurityMessage(
      MSV70.security,
      new Uint8Array(4),
      new Uint8Array(4),
      new Uint8Array(4),
      'MSS70'
    ),
  /no security key for MSS70/
);
ok(
  'MS45, MSV70 and MSS70 messages each match the reference layout with their own key'
);

// ── 3. simulated DMEs ──
// distinct image per family
const img = (size, k) => {
  const u = new Uint8Array(size);
  for (let i = 0; i < size; i++) u[i] = (i * k + 3) & 0xff;
  return u;
};
const MS45_FLASH = img(0x100000, 7);
const X70_LAR = img(0x180000, 11);
const X70_FLASH = img(0x80000, 13);
const MS43_FLASH = img(0x80000, 17);

let log = [];
let shortAt = null; // KWP chunks from here come back short
let protocol = 'KWP2000*'; // MSx70 diag protocol
let failIdent = false;
// the DS2 DME's hardware number (ID_HW_NR): 19 is an MS43, 15 an MS42
let ds2Hw = 19;
let refuseSeed = false; // seed request answers with an error

let connected = null; // other SGBDs fail when set
global.webRunJob = async (sgbd, job, arg) => {
  log.push([sgbd, job, arg]);
  if (connected && sgbd !== connected) throw new Error('no answer from ECU');
  const set = {};
  const kwpCommon = () => {
    if (job === 'daten_referenz_lesen') set.DATEN_REFERENZ = '1234';
    else if (job === 'aif_lesen') set.AIF_FG_NR = 'WBATEST';
    else if (job === 'seriennummer_lesen')
      set._TEL_ANTWORT = 'B8-F1-12-01-02-03-04-99';
    else if (job === 'authentisierung_zufallszahl_lesen') {
      if (refuseSeed) {
        set.JOB_STATUS = 'ERROR_ECU_CONDITIONS_NOT_CORRECT';
      } else {
        set.JOB_STATUS = 'OKAY';
        set.ZUFALLSZAHL = 'AA-BB-CC-DD';
      }
    } else if (job === 'authentisierung_start') {
      // binary arg: one char per byte
      assert.strictEqual(arg.length, 90, '90-byte message');
      assert.strictEqual(arg.charCodeAt(0), 1, 'header byte intact');
      assert.strictEqual(arg.charCodeAt(89), 3, 'level byte intact');
    }
  };
  const kwpRead = (segments) => {
    const [seg, start, len] = arg.split(';');
    const src = segments[seg];
    assert.ok(src, `segment ${seg} exists`);
    const s = +start;
    let n = +len;
    if (shortAt !== null && s >= shortAt) n = Math.min(n, 10);
    set.DATEN = tel(src.subarray(s, s + n));
  };
  if (sgbd === 'ms450ds0') {
    if (job === 'hardware_referenz_lesen')
      set.HARDWARE_REFERENZ = failIdent ? '00445700' : '0044570';
    else if (job === 'speicher_lesen_ascii') kwpRead({ ROMX: MS45_FLASH });
    else kwpCommon();
  } else if (sgbd === 'msv70' || sgbd === 'mss70') {
    if (job === 'hardware_referenz_lesen')
      set.HARDWARE_REFERENZ = sgbd === 'msv70' ? '0049PP0' : '0049R20';
    else if (job === 'DIAGNOSEPROTOKOLL_LESEN') set.DIAG_PROT_IST = protocol;
    else if (job === 'speicher_lesen_ascii')
      kwpRead({ LAR: X70_LAR, FLASH: X70_FLASH });
    else kwpCommon();
  } else if (sgbd === 'ms430ds0') {
    if (job === 'IDENT') {
      if (failIdent) return { sets: [{ JOB_STATUS: 'ERROR_ECU_...' }] };
      set.ID_HW_NR = ds2Hw;
      set.ID_SW_NR = 69;
      set.ID_BMW_NR = '7 519 308';
    } else if (job === 'AIF_LESEN') set.AIF_FG_NR = 'WBAMS43';
    else if (job === 'SPEICHER_LIN_LESEN') {
      // "0xHHHHHH;count"
      const m = /^0x([0-9a-f]{6});(\d+)$/.exec(arg);
      assert.ok(m, `DS2 read arg shape: ${arg}`);
      const s = parseInt(m[1], 16);
      const n = +m[2];
      assert.ok(n >= 1 && n <= 255, 'count fits one telegram byte');
      set.SPEICHER_LIN_LESEN_WERT = tel(MS43_FLASH.subarray(s, s + n));
    } else assert.fail(`unexpected job on MS43: ${job}`);
  }
  return { sets: [set] };
};

const jobs = (sgbd) => log.filter((l) => l[0] === sgbd).map((l) => l[1]);

(async () => {
  // ── MS45 ──
  console.log('\nread engine: MS45');
  let last = 0;
  const r = await F.flashBackup('ms450ds0', {
    region: 'data',
    onProgress: (p) => (last = p),
  });
  const want = MS45_FLASH.subarray(0x40000, 0x5d000);
  assert.deepStrictEqual(Array.from(r.bytes), Array.from(want));
  assert.strictEqual(r.info.type, 'MS45.1');
  assert.strictEqual(r.name, 'MS45.1_data_WBATEST.bin');
  assert.strictEqual(last, 100);
  let j = jobs('ms450ds0');
  const order = [
    'seriennummer_lesen',
    'authentisierung_zufallszahl_lesen',
    'authentisierung_start',
  ];
  const idx = order.map((x) => j.indexOf(x));
  assert.ok(idx.every((i) => i >= 0) && idx[0] < idx[1] && idx[1] < idx[2]);
  assert.ok(idx[2] < j.indexOf('speicher_lesen_ascii'), 'unlock before read');
  assert.strictEqual(
    j.filter((x) => /diagnose_mode|SET_PARAMETER|ACCESS_TIMING/.test(x)).length,
    6,
    '4 ramp jobs + 2 teardown jobs'
  );
  assert.deepStrictEqual(j.slice(-2), ['diagnose_mode', 'SET_PARAMETER']);
  assert.strictEqual(log[log.length - 2][2], 'DEFAULT;PC9600');
  ok(`data region ${want.length} bytes identical; unlock first, teardown last`);

  log = [];
  const rf = await F.flashBackup('ms450ds0', { region: 'full' });
  assert.deepStrictEqual(Array.from(rf.bytes), Array.from(MS45_FLASH));
  ok(`full flash ${MS45_FLASH.length} bytes identical`);

  // ── MSV70 / MSS70 ──
  console.log('\nread engine: MSV70 / MSS70');
  log = [];
  const rv = await F.flashBackup('msv70', { region: 'full' });
  assert.strictEqual(rv.bytes.length, X70_LAR.length + X70_FLASH.length);
  assert.deepStrictEqual(
    Array.from(rv.bytes.subarray(0, X70_LAR.length)),
    Array.from(X70_LAR)
  );
  assert.deepStrictEqual(
    Array.from(rv.bytes.subarray(X70_LAR.length)),
    Array.from(X70_FLASH)
  );
  assert.strictEqual(rv.name, 'MSV70_full_WBATEST.bin');
  j = jobs('msv70');
  assert.ok(j.includes('authentisierung_start'), 'KWP2000* car unlocked');
  const timing = log.find((l) => l[1] === 'ACCESS_TIMING_PARAMETER');
  assert.strictEqual(timing[2], '00;120;0;240;00', 'MSx70 timing, not MS45');
  // LAR fully before FLASH
  const reads = log.filter((l) => l[1] === 'speicher_lesen_ascii');
  const firstFlash = reads.findIndex((l) => l[2].startsWith('FLASH;'));
  assert.ok(firstFlash > 0);
  assert.ok(reads.slice(0, firstFlash).every((l) => l[2].startsWith('LAR;')));
  assert.ok(reads.slice(firstFlash).every((l) => l[2].startsWith('FLASH;')));
  assert.deepStrictEqual(j.slice(-2), ['diagnose_mode', 'SET_PARAMETER']);
  ok(
    `full flash = LAR ${X70_LAR.length} + FLASH ${X70_FLASH.length} bytes, concatenated in order`
  );

  log = [];
  const rs = await F.flashBackup('mss70', { region: 'data' });
  assert.deepStrictEqual(
    Array.from(rs.bytes),
    Array.from(X70_LAR.subarray(0x40000, 0x60000))
  );
  assert.strictEqual(rs.info.type, 'MSS70');
  ok('MSS70 data region 0x40000–0x5FFFF read with the MSS70 key');

  log = [];
  protocol = 'BMW-FAST';
  const rfast = await F.flashBackup('msv70', { region: 'data' });
  assert.strictEqual(rfast.bytes.length, 0x20000);
  j = jobs('msv70');
  for (const x of [
    'seriennummer_lesen',
    'authentisierung_start',
    'diagnose_mode',
    'SET_PARAMETER',
    'ACCESS_TIMING_PARAMETER',
  ]) {
    assert.ok(!j.includes(x), `${x} must not run on BMW-FAST`);
  }
  protocol = 'KWP2000*';
  ok('BMW-FAST car: read straight away, no unlock and no teardown');

  log = [];
  shortAt = 0x40000 + 254 * 3;
  await assert.rejects(
    () => F.flashBackup('msv70', { region: 'data' }),
    /short read at 0x402fa: got 10, wanted 254/
  );
  shortAt = null;
  j = jobs('msv70');
  assert.deepStrictEqual(j.slice(-2), ['diagnose_mode', 'SET_PARAMETER']);
  ok('a failed read still leaves programming mode');

  // ── MS43 (DS2) ──
  console.log('\nread engine: MS43 (DS2)');
  log = [];
  const r43 = await F.flashBackup('ms430ds0', { region: 'full' });
  assert.deepStrictEqual(Array.from(r43.bytes), Array.from(MS43_FLASH));
  assert.strictEqual(r43.name, 'MS43_full_WBAMS43.bin');
  assert.strictEqual(r43.info.hwRef, '19');
  assert.strictEqual(r43.info.swRef, '69');
  j = jobs('ms430ds0');
  assert.deepStrictEqual(
    [...new Set(j)],
    ['IDENT', 'AIF_LESEN', 'SPEICHER_LIN_LESEN']
  );
  assert.strictEqual(
    j.filter((x) => x === 'SPEICHER_LIN_LESEN').length,
    Math.ceil(MS43_FLASH.length / 128)
  );
  ok(
    `full 512 KB identical over ${Math.ceil(MS43_FLASH.length / 128)} DS2 chunks; only IDENT/AIF/read jobs ran`
  );

  log = [];
  const r43d = await F.flashBackup('ms430ds0', { region: 'data' });
  assert.deepStrictEqual(
    Array.from(r43d.bytes),
    Array.from(MS43_FLASH.subarray(0x70000, 0x80000))
  );
  assert.strictEqual(
    log.find((l) => l[1] === 'SPEICHER_LIN_LESEN')[2],
    '0x070000;128'
  );
  ok('calibration block 0x70000–0x7FFFF, first arg "0x070000;128"');

  assert.deepStrictEqual(MS42.regions[0].parts, [
    { segment: 'LIN', start: 0x48000, end: 0x4ffff },
  ]);
  assert.strictEqual(F.flashRegionSize(MS42.regions[1]), 0x80000);
  ok('MS42 profile: calibration 0x48000–0x4FFFF, full 512 KB');

  // an MS42 answers the MS43's ident telegram too
  ds2Hw = 15;
  const as43 = await F.flashIdentify('ms430ds0');
  assert.strictEqual(as43.profile, null);
  assert.strictEqual(as43.type, 'unknown');
  assert.strictEqual(as43.hwRef, '15');
  await assert.rejects(
    () => F.flashBackup('ms430ds0', { region: 'data' }),
    /no flash profile/
  );
  ds2Hw = 19;
  assert.strictEqual(F.flashTypeForHwRef(MS42, '15'), 'MS42');
  assert.strictEqual(F.flashTypeForHwRef(MS43, '19'), 'MS43');
  ok('an MS42 is not taken for an MS43: the hardware number decides');

  // ── safety rails ──
  console.log('\nsafety rails');
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => F.flashBackup('ms450ds0', { region: 'data', abort: ac.signal }),
    /backup cancelled/
  );
  ok('cancel is honoured');

  // hardware reference must match exactly
  failIdent = true;
  await assert.rejects(
    () => F.flashBackup('ms450ds0', {}),
    /no flash profile.*00445700/
  );
  assert.strictEqual(F.flashTypeForHwRef(MS45, '0044570'), 'MS45.1');
  assert.strictEqual(F.flashTypeForHwRef(MS45, ' 0044570 '), 'MS45.1');
  assert.strictEqual(F.flashTypeForHwRef(MS45, '00445700'), null);
  assert.strictEqual(F.flashTypeForHwRef(MS45, '44570'), null);
  ok('hardware reference must match exactly; the refusal names the reference');

  await assert.rejects(() => F.flashBackup('ms430ds0', {}), /no flash profile/);
  failIdent = false;
  ok('DS2 profile needs IDENT to answer before it reads anything');

  let failRamp = true;
  const saveRun = global.webRunJob;
  global.webRunJob = async (sgbd, job, arg) => {
    if (failRamp && job === 'SET_PARAMETER' && arg === ';115200') {
      log.push([sgbd, job, arg]);
      throw new TypeError('simulated VM fault in SET_PARAMETER');
    }
    return saveRun(sgbd, job, arg);
  };
  log = [];
  await assert.rejects(
    () => F.flashBackup('ms450ds0', { region: 'data' }),
    /simulated VM fault/
  );
  j = jobs('ms450ds0');
  assert.ok(j.includes('authentisierung_start'), 'key was sent');
  assert.deepStrictEqual(j.slice(-2), ['diagnose_mode', 'SET_PARAMETER']);
  assert.strictEqual(log[log.length - 2][2], 'DEFAULT;PC9600');
  assert.ok(!j.includes('speicher_lesen_ascii'));
  failRamp = false;
  global.webRunJob = saveRun;
  ok('a ramp that fails after the key still leaves programming mode');

  // a refused step reports its JOB_STATUS; no teardown without a session
  refuseSeed = true;
  log = [];
  await assert.rejects(
    () => F.flashBackup('ms450ds0', { region: 'data' }),
    /authentisierung_zufallszahl_lesen: ERROR_ECU_CONDITIONS_NOT_CORRECT/
  );
  assert.ok(!jobs('ms450ds0').includes('authentisierung_start'));
  assert.ok(!jobs('ms450ds0').includes('speicher_lesen_ascii'));
  refuseSeed = false;
  ok('a non-OKAY JOB_STATUS stops the unlock and names the job and status');

  // ── detect ──
  console.log('\ndetect');
  for (const [sgbd, type] of [
    ['ms430ds0', 'MS43'],
    ['mss70', 'MSS70'],
    ['ms450ds0', 'MS45.1'],
  ]) {
    connected = sgbd;
    log = [];
    const stages = [];
    const d = await F.flashDetect({ onStage: (t) => stages.push(t) });
    assert.ok(d.profile, `detected something on ${sgbd}`);
    assert.strictEqual(d.profile.sgbd, sgbd);
    assert.strictEqual(d.info.type, type);
    assert.ok(stages.length >= 1 && stages[0].startsWith('trying '));
    // detection never reads or unlocks
    assert.ok(
      log.every((l) =>
        /^(hardware_referenz_lesen|daten_referenz_lesen|aif_lesen|IDENT|AIF_LESEN)$/.test(
          l[1]
        )
      ),
      'detect runs only ident jobs'
    );
  }
  ok(
    'detect finds MS43, MSS70 and MS45.1 by trying each SGBD, ident jobs only'
  );

  connected = 'nothing';
  const none = await F.flashDetect({});
  assert.strictEqual(none.profile, null);
  ok('detect with no supported DME on the bus returns null, does not guess');
  connected = null;

  // ── background-tab hold ──
  // the read runs inside a Web Lock so a background tab is not throttled
  console.log('\nbackground-tab hold');
  // stub navigator.locks where Node lacks it
  let heldDuringRead = false;
  let lockName = null;
  let heldNow = false;
  if (typeof globalThis.navigator === 'undefined') {
    globalThis.navigator = {
      locks: { request: async (name, cb) => cb({ name }) },
    };
  } else if (!globalThis.navigator.locks) {
    try {
      globalThis.navigator.locks = {
        request: async (name, cb) => cb({ name }),
      };
    } catch {
      /* read-only navigator: skip */
    }
  }
  const realRequest = navigator.locks.request.bind(navigator.locks);
  navigator.locks.request = async (name, cb) => {
    lockName = name;
    heldNow = true;
    return realRequest(name, async (lock) => {
      try {
        return await cb(lock);
      } finally {
        heldNow = false;
      }
    });
  };
  const saved = global.webRunJob;
  global.webRunJob = async (sgbd, job, arg) => {
    if (job === 'speicher_lesen_ascii') heldDuringRead = heldNow;
    return saved(sgbd, job, arg);
  };
  connected = 'ms450ds0';
  await F.flashBackup('ms450ds0', { region: 'data' });
  global.webRunJob = saved;
  navigator.locks.request = realRequest;
  assert.strictEqual(
    lockName,
    'bmweb-ecu-backup',
    'the read takes a named Web Lock'
  );
  assert.ok(heldDuringRead, 'the lock is held while chunks are being read');
  assert.ok(!heldNow, 'the lock is released when the backup ends');
  ok('the read holds a Web Lock so a background tab is not throttled');

  // the screen wake lock is taken again when the tab comes back
  {
    const taken = [];
    const listeners = new Set();
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async () => {
          const lock = {
            released: false,
            release() {
              this.released = true;
            },
          };
          taken.push(lock);
          return lock;
        },
      },
    });
    global.document = {
      visibilityState: 'visible',
      addEventListener: (type, f) =>
        type === 'visibilitychange' && listeners.add(f),
      removeEventListener: (type, f) => listeners.delete(f),
    };
    const run = global.webRunJob;
    let hidden = false;
    let heldAfterReturn = null;
    global.webRunJob = async (sgbd, job, arg) => {
      if (job === 'speicher_lesen_ascii' && !hidden) {
        hidden = true;
        // the browser drops the lock when the tab is hidden
        global.document.visibilityState = 'hidden';
        taken[0].released = true;
        for (const f of listeners) f();
        assert.strictEqual(taken.length, 1, 'not asked for while hidden');
        global.document.visibilityState = 'visible';
        for (const f of listeners) f();
        await new Promise((r) => setTimeout(r, 0));
        heldAfterReturn = taken.length === 2 && !taken[1].released;
      }
      return run(sgbd, job, arg);
    };
    connected = 'ms450ds0';
    await F.flashBackup('ms450ds0', { region: 'data' });
    global.webRunJob = run;
    assert.ok(hidden, 'the read ran');
    assert.strictEqual(heldAfterReturn, true, 'taken again once visible');
    assert.ok(
      taken.every((l) => l.released),
      'every lock is released when the backup ends'
    );
    assert.strictEqual(listeners.size, 0, 'the listener is removed');
    delete navigator.wakeLock;
    delete global.document;
    ok('the screen wake lock is taken again when the tab is shown again');
  }

  console.log(`\nflasher: ${passed} checks passed`);
})().catch((e) => {
  console.error('\nFAILED:', e.stack || e.message);
  process.exit(1);
});
