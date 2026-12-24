#!/usr/bin/env node
// Checks the wire layer's framing, checksums, port settings, timing and retries.
const vm = require('vm');

// the pure helpers from the shim's transport base
const helpers = require('./webshim_src').readWebshimSource('transport-base.js');
const ctx = { exports: {}, console, Date, setTimeout, Error };
vm.createContext(ctx);
vm.runInContext(
  `${helpers}
  exports.withChecksum = withChecksum;
  exports.frameTotal = frameTotal;
  exports.verifyChecksum = verifyChecksum;
  exports.portConfig = portConfig;
  exports.isResponsePending = isResponsePending;
  exports.isBusyRepeat = isBusyRepeat;
  exports.assertReachable = assertReachable;
  exports.ifhError = ifhError;
  exports.runExchange = runExchange;
  exports.readFrame = readFrame;
  exports.setQuickProbe = setQuickProbe;`,
  ctx
);
const {
  runExchange,
  readFrame,
  setQuickProbe,
  ifhError,
  withChecksum,
  frameTotal,
  verifyChecksum,
  portConfig,
  isResponsePending,
  isBusyRepeat,
  assertReachable,
} = ctx.exports;

const { loadBestvm } = require('./load_bestvm.js');
const vmCtx = { module: { exports: {} }, console };
vm.createContext(vmCtx);
const { Best2Vm } = loadBestvm(vmCtx);

let failures = 0;
function check(what, ok) {
  if (!ok) {
    failures++;
    console.log(`  FAIL  ${what}`);
  } else console.log(`  ok    ${what}`);
}

const DS2 = { concept: 6, baud: 9600, answerLen: [-1, 0] }; // zke5/lws5: xawlen -1, 0
const KWP = { concept: 0x10d, baud: 9600 };
const FAST = { concept: 0x10f, baud: 115200 };

// ---- checksums ----

// DS2: XOR checksum; the length byte counts it.
{
  const framed = withChecksum([0xe8, 0x04, 0x00], DS2);
  check(
    'DS2 request gains its XOR checksum',
    framed.length === 4 && framed[3] === (0xe8 ^ 0x04 ^ 0x00)
  );
  check(
    'DS2 framed length matches its own length byte',
    framed.length === framed[1]
  );
}

// a captured DS2 answer
{
  const ans = [
    0xe8, 0x11, 0xa0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99,
    0xaa, 0xbb, 0xcc, 0xdd, 0x48,
  ];
  check('DS2 answer total comes from byte 1', frameTotal(ans, DS2) === 17);
  let threw = false;
  try {
    verifyChecksum(ans, DS2);
  } catch {
    threw = true;
  }
  check('DS2 captured answer passes its checksum', !threw);
  const bad = ans.slice();
  bad[bad.length - 1] ^= 0xff;
  let caught = null;
  try {
    verifyChecksum(bad, DS2);
  } catch (e) {
    caught = e;
  }
  check(
    'a corrupt DS2 answer is rejected, as IFH-0019',
    caught && caught.ifh === 'IFH-0019'
  );
}

// KWP2000* signs XOR, BMW-FAST sum8.
{
  // framing follows the concept, not the first byte
  const req = [0x82, 0x12, 0xf1, 0x1a, 0x80];
  const framed = withChecksum(req, FAST);
  const want = req.reduce((a, b) => (a + b) & 0xff, 0);
  check(
    'the 0x82 form under BMW-FAST gains its sum8 checksum (car: ...80 1F)',
    framed.length === 6 && framed[5] === want && framed[5] === 0x1f
  );
  const long = withChecksum([0xb8, 0x12, 0xf1, 0x02, 0x1a, 0x80], KWP);
  check(
    'a 0xB8 request is signed XOR instead (the car answers only this)',
    long[long.length - 1] === 0xc3
  );
  // KWP2000* answer length: byte 3 + 4 header + 1 checksum
  check(
    'KWP2000* answer length is byte 3 + 4 + checksum',
    frameTotal([0xb8, 0xf1, 0x12, 0x41].concat(new Array(200)), KWP) === 70
  );
  check(
    'KWP2000* a 254-byte read answer (byte3 0xFF) is 260 bytes',
    frameTotal([0xb8, 0xf1, 0x12, 0xff].concat(new Array(300)), KWP) === 260
  );
}

// BMW-FAST short form: length in byte 0's low 6 bits
{
  const fast = [0x82, 0x12, 0xf1, 0x1a, 0x80];
  const framed = withChecksum(fast, FAST);
  const want = fast.reduce((a, b) => (a + b) & 0xff, 0);
  check('BMW-FAST request gains its sum8 checksum', framed[5] === want);
  check(
    'BMW-FAST short-form total is len + 4 + 1',
    frameTotal(framed, FAST) === 6
  );
}

// long form (low bits 0) uses byte 3
check(
  'a BMW-FAST short-form prefix already decides the total from byte 0',
  frameTotal([0x82, 0x12], FAST) === 6
);
check(
  'a BMW-FAST long-form prefix waits for byte 3',
  frameTotal([0x80, 0xf1, 0x12], FAST) === null
);

// ---- port settings ----

// K-line concepts run 8E1
check(
  'DS2 runs 9600 8E1',
  portConfig(DS2).baudRate === 9600 && portConfig(DS2).parity === 'even'
);
check(
  'KWP2000* runs 9600 8E1',
  portConfig(KWP).baudRate === 9600 && portConfig(KWP).parity === 'even'
);
check(
  'BMW-FAST stays 115200 8N1',
  portConfig(FAST).baudRate === 115200 && portConfig(FAST).parity === 'none'
);
// idle DTR: high on BMW-FAST and D-CAN, low on K-line and ISO 9141
check('BMW-FAST idles with DTR high', portConfig(FAST).dtr === true);
check(
  'D-CAN idles with DTR high',
  portConfig({ concept: 0x110, baud: 500000 }).dtr === true
);
check('DS2 idles with DTR low', portConfig(DS2).dtr === false);
check('KWP2000* idles with DTR low', portConfig(KWP).dtr === false);
check(
  'ISO 9141 idles with DTR low',
  portConfig({ concept: 0x10c }).dtr === false
);
{
  // ADS-only concepts (1, 2, 3) are refused before the port is touched
  const refused = (c) => {
    try {
      assertReachable({ concept: c, baud: 9600 });
      return null;
    } catch (e) {
      return e.ifh;
    }
  };
  check('concept 1 (ADS) is refused with IFH-0006', refused(1) === 'IFH-0006');
  check(
    'concept 2 (ISO 9141 / KWP1281) is refused with IFH-0006',
    refused(2) === 'IFH-0006'
  );
  check('concept 3 is refused with IFH-0006', refused(3) === 'IFH-0006');
  check('DS2 is reachable', refused(6) === null);
  check('KWP2000* is reachable', refused(0x10d) === null);
  check('BMW-FAST is reachable', refused(0x10f) === null);
  check('D-CAN is reachable', refused(0x110) === null);
}
{
  let caught = null;
  try {
    withChecksum([0xe8, 0x04, 0x00], null);
  } catch (e) {
    caught = e;
  }
  check(
    'a telegram with no CommParameter is refused, not framed as BMW-FAST',
    caught && caught.ifh === 'IFH-0056'
  );
}
{
  const req = [0xb8, 0x12, 0xf1, 0x02, 0x1a, 0x80];
  const kwp = withChecksum(req, KWP),
    fast = withChecksum(req, FAST);
  check(
    'KWP2000* signs 0xB8 frames with XOR',
    kwp[kwp.length - 1] === req.reduce((a, b) => a ^ b, 0)
  );
  check(
    'BMW-FAST signs the same 0xB8 frame with sum8',
    fast[fast.length - 1] === req.reduce((a, b) => (a + b) & 0xff, 0)
  );
  check(
    'BMW-FAST short form: (b0 & 0x3F) + 3 + checksum',
    frameTotal([0x83, 0xf1, 0x12, 0x5a, 0x80, 0x00, 0x00], FAST) === 3 + 3 + 1
  );
  check(
    'BMW-FAST long form: byte 3 + 4 + checksum',
    frameTotal([0x80, 0xf1, 0x12, 0x10], FAST) === 0x10 + 4 + 1
  );
  const ds2fixed = { concept: 6, baud: 9600, answerLen: [7] };
  check(
    'DS2 fixed answer length from xawlen [n]',
    frameTotal([0xe8, 0x00], ds2fixed) === 7
  );
  check(
    'DS2 with no xawlen uses the EDIABAS default (byte 1)',
    frameTotal([0xe8, 0x11], { concept: 6, baud: 9600 }) === 0x11
  );
}

// ISO 9141 frames like KWP with sum8.
{
  let caught = null;
  let framed = null;
  try {
    framed = withChecksum([0x68, 0x6a, 0xf1], { concept: 0x10c });
  } catch (e) {
    caught = e;
  }
  check('ISO 9141 no longer refuses to frame a request', !caught);
  check(
    'ISO 9141 frames with a sum8 checksum like KWP',
    framed && framed[framed.length - 1] === ((0x68 + 0x6a + 0xf1) & 0xff)
  );
  check(
    'ISO 9141 opens at 10400 8N1, not the K-line 9600 8E1',
    portConfig({ concept: 0x10c }).baudRate === 10400 &&
      portConfig({ concept: 0x10c }).parity === 'none'
  );
}

// ---- where the payload starts ----
{
  // BMW-FAST with 56 payload bytes: the format byte is 0xB8, the header 3 bytes
  const long = [0xb8, 0xf1, 0x12, 0x62, 0x7f, 0x00, 0x78];
  while (long.length < 3 + 56) long.push(0);
  check(
    'a 56-byte BMW-FAST answer is read from its third byte, not as "still working"',
    isResponsePending(long, FAST) === false
  );
  // length in bytes 4-5: the payload starts at byte 6
  const wide = [0x80, 0xf1, 0x12, 0x00, 0x00, 0x03, 0x7f, 0x31, 0x78];
  check(
    'a frame with a two-byte length has its payload after the length',
    isResponsePending(wide, FAST) === true
  );
}

// ---- response pending ----
// 7F <service> 78: still working, keep waiting
{
  const pend = [0x83, 0xf1, 0x12, 0x7f, 0x31, 0x78, 0x00];
  const done = [0x83, 0xf1, 0x12, 0x71, 0x31, 0x00, 0x00];
  check(
    '7F..78 is recognised as response-pending',
    isResponsePending(pend, FAST) === true
  );
  check(
    'a real answer is not mistaken for response-pending',
    isResponsePending(done, FAST) === false
  );
  // 7F <service> 23: busy, re-send
  const busy = [0x83, 0xf1, 0x12, 0x7f, 0x31, 0x23, 0x00];
  check(
    '7F..23 is recognised as busy-repeat',
    isBusyRepeat(busy, FAST) === true
  );
  check(
    'busy-repeat and response-pending are told apart',
    isBusyRepeat(pend, FAST) === false &&
      isResponsePending(busy, FAST) === false
  );
}

// ---- VM -> transport ----
// xsetpar's settings reach send()
{
  // concept 6 (DS2), 9600 baud
  const blob = [
    0x06, 0x00, 0x80, 0x25, 0xb8, 0x00, 0x00, 0x00, 0x00, 0x00, 0xf4, 0x01,
    0x19, 0x00, 0x14, 0x00, 0x00, 0x00,
  ];
  const code = {
    format: 1,
    sgbd: 't',
    jobs: { T: 0 },
    ops: [
      ['xsetpar', [[8, 0]]],
      [
        'xsend',
        [
          [1, 'S1'],
          [8, 1],
        ],
      ],
      ['eoj', []],
    ],
    strings: [blob, [0x12, 0x34]],
  };
  let seen = null;
  const v = new Best2Vm(code, {
    send: (out, comm) => {
      seen = comm;
      return [];
    },
    allowWrites: true,
  }); // testing the wire, not the write gate
  try {
    v.run('T', '');
  } catch {
    /* eoj/decode is not the point */
  }
  check('xsetpar reaches send() as the concept', seen && seen.concept === 6);
  check('xsetpar reaches send() as the baud rate', seen && seen.baud === 9600);
}

// a dword-packed blob (0x1xx concepts)
{
  const blob = [
    0x0d, 0x01, 0x00, 0x00, 0x80, 0x25, 0x00, 0x00, 0xf4, 0x01, 0x00, 0x00,
    0x19, 0x00, 0x00, 0x00,
  ];
  const code = {
    format: 1,
    sgbd: 't',
    jobs: { T: 0 },
    ops: [
      ['xsetpar', [[8, 0]]],
      [
        'xsend',
        [
          [1, 'S1'],
          [8, 1],
        ],
      ],
      ['eoj', []],
    ],
    strings: [blob, [0x12, 0x34]],
  };
  let seen = null;
  const v = new Best2Vm(code, {
    send: (out, comm) => {
      seen = comm;
      return [];
    },
    allowWrites: true,
  }); // testing the wire, not the write gate
  try {
    v.run('T', '');
  } catch {
    /* not the point */
  }
  check(
    'a dword CommParameter decodes as KWP2000* at 9600',
    seen && seen.concept === 0x10d && seen.baud === 9600
  );
}

// wait (seconds) and waitex (ms) reach the transport as a delay
{
  const code = {
    format: 1,
    sgbd: 't',
    jobs: { T: 0 },
    ops: [
      ['wait', [[7, 2]]],
      ['waitex', [[7, 50]]],
      [
        'xsend',
        [
          [1, 'S1'],
          [8, 0],
        ],
      ],
      ['eoj', []],
    ],
    strings: [[0x12, 0x34]],
  };
  let seen = null;
  const v = new Best2Vm(code, {
    send: (out, comm) => {
      seen = comm;
      return [];
    },
    allowWrites: true,
  }); // testing the wire, not the write gate
  try {
    v.run('T', '');
  } catch {
    /* not the point */
  }
  check(
    'wait (seconds) + waitex (ms) reach the transport as 2050 ms',
    seen && seen.waitMs === 2050
  );
}

// DS2 without xawlen: byte 1 is the total length
console.log('\nDS2 answer length without xawlen');
{
  const lws = [
    0x57, 0x10, 0xa0, 0x06, 0x76, 0x02, 0x32, 0x04, 0x01, 0x30, 0x60, 0x29,
    0x04, 0x02, 0x04, 0xd9,
  ];
  let total = null;
  let err = null;
  try {
    total = frameTotal(lws, { concept: 6 });
  } catch (e) {
    err = e;
  }
  check(
    'no xawlen: DS2 defaults to byte 1 (16 bytes), not IFH-0018',
    !err && total === 16
  );
  check(
    'too few bytes to know: null, not an error',
    frameTotal([0x57], { concept: 6 }) === null
  );
  check(
    'an explicit xawlen still wins',
    frameTotal(lws, { concept: 6, answerLen: [12] }) === 12
  );
}

// ---- xreps retransmit count ----
// A telegram is sent xreps + 1 times before silence is reported.
{
  const fakeBus = (answerOn, fail) => {
    const bus = {
      sent: 0,
      lastResponseAt: 0,
      sessionConcept: null,
      ensureConfig: async () => {},
      portHint: () => '',
      exchangeRaw: async () => {
        bus.sent++;
        if (bus.sent >= answerOn) return [0x44, 0x04, 0xa0, 0xe0];
        throw fail();
      },
    };
    return bus;
  };
  const silence = () => ifhError('IFH-0009', 'no answer from ECU (timeout)');
  const garbled = () => ifhError('IFH-0019', 'checksum');
  const run = async (bus, comm) => {
    try {
      await runExchange(bus, [0x44, 0x05, 0x69, 0x04], comm);
      return 'ok';
    } catch (e) {
      return e.ifh || e.message;
    }
  };
  (async () => {
    let bus = fakeBus(2, silence);
    let r = await run(bus, { concept: 6, timeout: 10, repeats: 2 });
    check(
      'xreps 2: a telegram answered on the second send succeeds',
      r === 'ok' && bus.sent === 2
    );
    bus = fakeBus(99, silence);
    r = await run(bus, { concept: 6, timeout: 10, repeats: 2 });
    check(
      'xreps 2: silence is sent three times, then IFH-0009',
      r === 'IFH-0009' && bus.sent === 3
    );
    setQuickProbe(true);
    bus = fakeBus(99, silence);
    r = await run(bus, { concept: 6, timeout: 10, repeats: 2 });
    check(
      'quick probe: a module never heard from is asked once',
      r === 'IFH-0009' && bus.sent === 1
    );
    bus = fakeBus(1, silence);
    await run(bus, { concept: 6, timeout: 10, repeats: 2 });
    let later = 0;
    bus.exchangeRaw = async () => {
      if (++later >= 2) return [0x44, 0x04, 0xa0, 0xe0];
      throw silence();
    };
    r = await run(bus, { concept: 6, timeout: 10, repeats: 2 });
    check(
      'quick probe: a module that has answered keeps its retransmits',
      r === 'ok' && later === 2
    );
    setQuickProbe(false);
    bus = fakeBus(2, silence);
    r = await run(bus, { concept: 6, timeout: 10, repeats: 0 });
    check(
      'xreps 0: a silent telegram goes out exactly once',
      r === 'IFH-0009' && bus.sent === 1
    );
    bus = fakeBus(2, silence);
    r = await run(bus, { concept: 6, timeout: 10 });
    check(
      'no xreps at all: the same single send',
      r === 'IFH-0009' && bus.sent === 1
    );
    bus = fakeBus(2, garbled);
    r = await run(bus, { concept: 6, timeout: 10, repeats: 0 });
    check(
      'a garbled answer still gets its one retransmit without xreps',
      r === 'ok' && bus.sent === 2
    );
    bus = fakeBus(99, () => ifhError('IFH-0003', 'no echo from the cable'));
    r = await run(bus, { concept: 6, timeout: 10, repeats: 4 });
    check(
      'a cable fault is final whatever xreps says',
      r === 'IFH-0003' && bus.sent === 1
    );

    // a flash block gets the programming timeout; others the SGBD's own
    {
      const seen = [];
      const timedBus = {
        sent: 0,
        lastResponseAt: 0,
        sessionConcept: null,
        ensureConfig: async () => {},
        portHint: () => '',
        exchangeRaw: async (out, ms) => {
          seen.push(ms);
          return [0xb8, 0xf1, 0x12, 0x02, 0x76, 0x01, 0x00];
        },
      };
      const kwp = { concept: 0x10d, timeout: 500 };
      await runExchange(
        timedBus,
        [0xb8, 0x12, 0xf1, 0x03, 0x36, 0xaa, 0xbb],
        kwp
      );
      await runExchange(
        timedBus,
        [0xb8, 0x12, 0xf1, 0x03, 0x23, 0x00, 0x00],
        kwp
      );
      check(
        'a flash block waits up to 3 s for its answer, other requests the SGBD timeout',
        seen[0] >= 3000 && seen[1] === 500
      );
    }

    // Gap before a flash block is 14 ms; never send under 12 ms. Fake clock.
    {
      const real = { Date: ctx.Date, setTimeout: ctx.setTimeout };
      let now = 1e6;
      ctx.Date = { now: () => now };
      ctx.setTimeout = (fn, ms) => {
        now += ms;
        return real.setTimeout(fn, 0);
      };
      try {
        const sentAt = [];
        const pacedBus = {
          sent: 0,
          lastResponseAt: 0,
          sessionConcept: null,
          ensureConfig: async () => {},
          portHint: () => '',
          exchangeRaw: async () => {
            sentAt.push(now);
            return [0xb8, 0xf1, 0x12, 0x02, 0x76, 0x01, 0x00];
          },
        };
        const gapOf = async (req, comm) => {
          pacedBus.lastResponseAt = now;
          const t0 = now;
          await runExchange(pacedBus, req, comm);
          return sentAt[sentAt.length - 1] - t0;
        };
        const paced = { concept: 0x10d, timeout: 500, regen: 25 };
        const block = [0xb8, 0x12, 0xf1, 0x03, 0x36, 0xaa, 0xbb];
        const other = [0xb8, 0x12, 0xf1, 0x03, 0x23, 0x00, 0x00];
        const blockGaps = [];
        for (let i = 0; i < 5; i++) blockGaps.push(await gapOf(block, paced));
        const otherGap = await gapOf(other, paced);
        check(
          "a flash block goes out 14 ms after the last answer (never under the loader's 12), other requests after the 25 ms ParRegenTime",
          blockGaps.every((g) => g === 14) && otherGap === 25,
          `blocks ${blockGaps.join(',')} other ${otherGap}`
        );
        // a shorter SGBD gap is kept
        const quickGap = await gapOf(block, {
          concept: 0x10d,
          timeout: 500,
          regen: 5,
        });
        check(
          'the cap never lengthens a shorter ParRegenTime',
          quickGap === 5,
          `gap ${quickGap}`
        );
      } finally {
        ctx.Date = real.Date;
        ctx.setTimeout = real.setTimeout;
      }
    }

    // Busy-repeat: re-send on each 7F..23 and return the real answer.
    // A step is a frame, 'silent' (IFH-0009) or 'garble' (IFH-0019).
    const scriptBus = (steps) => {
      const bus = {
        sent: 0,
        lastResponseAt: 0,
        sessionConcept: null,
        ensureConfig: async () => {},
        portHint: () => '',
        exchangeRaw: async (out) => {
          if (out) bus.sent++;
          const s = steps.shift();
          if (s === 'silent')
            throw ifhError('IFH-0009', 'no answer from ECU (timeout)');
          if (s === 'garble') throw ifhError('IFH-0019', 'checksum');
          return s;
        },
      };
      return bus;
    };
    // DS2 <addr> <len> <data...> <xor-sum>
    const ds2 = (data) => {
      const f = [0x44, data.length + 3, ...data];
      f.push(f.reduce((s, b) => s ^ b, 0));
      return f;
    };
    const KEY_REQ = [0x44, 0x05, 0x31, 0x08]; // request, sum appended by runExchange
    const keyBusy = ds2([0x7f, 0x31, 0x23]);
    const keyPend = ds2([0x7f, 0x31, 0x78]);
    const keyOk = ds2([0x71, 0x08, 0x00]);
    let sb = scriptBus([keyBusy, keyBusy, keyOk]);
    let frame = await runExchange(sb, KEY_REQ, { concept: 6, timeout: 10 });
    check(
      'busy-repeat: the request is re-sent until the real answer',
      frame[2] === 0x71 && sb.sent === 3
    );
    sb = scriptBus([keyBusy, keyPend, keyOk]);
    frame = await runExchange(sb, KEY_REQ, { concept: 6, timeout: 10 });
    check(
      'busy-repeat then response-pending both resolve to the answer',
      frame[2] === 0x71
    );
    sb = scriptBus([keyBusy, 'silent', 'silent', keyOk]);
    frame = await runExchange(sb, KEY_REQ, { concept: 6, timeout: 10 });
    check(
      'busy then silence is re-asked until the answer, not failed',
      frame[2] === 0x71
    );
    sb = scriptBus(Array(40).fill(keyBusy));
    let err = null;
    try {
      await runExchange(sb, KEY_REQ, { concept: 6, timeout: 10 });
    } catch (e) {
      err = e;
    }
    check('an ECU stuck busy fails, never returns the 7F..23', err !== null);
    sb = scriptBus([keyBusy, 'garble', 'garble', 'garble', 'garble']);
    err = null;
    try {
      await runExchange(sb, KEY_REQ, { concept: 6, timeout: 10, repeats: 0 });
    } catch (e) {
      err = e;
    }
    check('a garble during the busy wait still surfaces', err !== null);
    sb = scriptBus([keyBusy, keyPend, 'silent', keyOk]);
    frame = await runExchange(sb, KEY_REQ, { concept: 6, timeout: 10 });
    check(
      'busy, "still working", then silence is re-asked, never answered with the 7F..78',
      frame[2] === 0x71 && sb.sent === 3
    );
    sb = scriptBus(Array(40).fill(keyPend));
    err = null;
    try {
      await runExchange(sb, KEY_REQ, { concept: 6, timeout: 10, repeats: 0 });
    } catch (e) {
      err = e;
    }
    check(
      'an ECU stuck on "still working" fails, never returns the 7F..78',
      err !== null && err.ifh === 'IFH-0009'
    );

    // a flash block longer than 255 bytes carries its length in two bytes
    {
      const seen = [];
      const wideBus = {
        lastResponseAt: 0,
        sessionConcept: null,
        ensureConfig: async () => {},
        portHint: () => '',
        exchangeRaw: async (out, ms) => {
          seen.push(ms);
          return [0x82, 0xf1, 0x12, 0x76, 0x01, 0x7c];
        },
      };
      const block = [0x80, 0x12, 0xf1, 0x00, 0x01, 0x02, 0x36];
      while (block.length < 6 + 258) block.push(0xaa);
      await runExchange(wideBus, block, { concept: 0x10f, timeout: 500 });
      check(
        'a flash block with a two-byte length still gets the 3 s answer time',
        seen[0] >= 3000
      );
    }

    // readFrame: the echo, the answer and the next answer off one slow read
    {
      const comm = { concept: 0x10f, timeout: 5 };
      const sentReq = [0x82, 0x12, 0xf1, 0x1a, 0x80, 0x1f];
      const first = [0x82, 0xf1, 0x12, 0x5a, 0x80, 0x5f];
      const second = [0x82, 0xf1, 0x40, 0x5a, 0x80, 0x8d];
      let reads = 0;
      const slowPump = async () => {
        if (reads++) return null;
        await new Promise((r) => setTimeout(r, 20));
        return [...sentReq, ...first, ...second];
      };
      let rest = null;
      let got = null;
      let fault = null;
      try {
        got = await readFrame(sentReq, 5, slowPump, comm, (r) => (rest = r));
      } catch (e) {
        fault = e;
      }
      check(
        'an echo that arrives with the last read before the deadline is still found',
        fault === null && got && got.join() === first.join()
      );
      check(
        'bytes read past the frame are handed back, not dropped',
        rest !== null && rest.join() === second.join()
      );
    }

    // readFrame: only the unit that was asked answers a request
    {
      const sum = (b) => [...b, b.reduce((a, x) => (a + x) & 0xff, 0)];
      const xor = (b) => [...b, b.reduce((a, x) => a ^ x, 0)];
      const read = async (sentReq, chunks, comm) => {
        const queue = chunks.map((c) => [...c]);
        const pump = async () => queue.shift() || null;
        try {
          return await readFrame(sentReq, 30, pump, comm);
        } catch (e) {
          return e.ifh;
        }
      };
      const fast = { concept: 0x10f, timeout: 30 };
      const ask = sum([0x82, 0x12, 0xf1, 0x1a, 0x80]);
      const mine = sum([0x82, 0xf1, 0x12, 0x5a, 0x80]);
      const other = sum([0x82, 0xf1, 0x40, 0x5a, 0x80]);
      const notForMe = sum([0x82, 0x40, 0x12, 0x5a, 0x80]);
      check(
        "BMW-FAST: another unit's frame is skipped and the asked unit's answer returned",
        String(await read(ask, [[...ask, ...other], mine], fast)) ===
          String(mine)
      );
      check(
        "BMW-FAST: only another unit's frame is no answer (IFH-0009)",
        (await read(ask, [[...ask, ...other]], fast)) === 'IFH-0009'
      );
      check(
        'BMW-FAST: a frame addressed to another tester is no answer',
        (await read(ask, [[...ask, ...notForMe]], fast)) === 'IFH-0009'
      );
      const askAll = sum([0xc2, 0xef, 0xf1, 0x1a, 0x80]);
      check(
        'BMW-FAST: a request to every module takes an answer from any unit',
        String(await read(askAll, [[...askAll, ...other]], fast)) ===
          String(other)
      );
      const kwp = { concept: 0x10d, timeout: 30 };
      const kAsk = xor([0xb8, 0x12, 0xf1, 0x02, 0x1a, 0x80]);
      const kMine = xor([0xb8, 0xf1, 0x12, 0x02, 0x5a, 0x80]);
      const kOther = xor([0xb8, 0xf1, 0x18, 0x02, 0x5a, 0x80]);
      check(
        "KWP2000*: another unit's frame is skipped",
        String(await read(kAsk, [[...kAsk, ...kOther, ...kMine]], kwp)) ===
          String(kMine)
      );
      const ds2 = { concept: 6, timeout: 30 };
      const dAsk = xor([0x12, 0x04, 0x00]);
      const dMine = xor([0x12, 0x05, 0xa0, 0x01]);
      const dOther = xor([0x80, 0x05, 0xa0, 0x01]);
      check(
        "DS2: another unit's frame is skipped",
        String(await read(dAsk, [[...dAsk, ...dOther], dMine], ds2)) ===
          String(dMine)
      );
      check(
        "DS2: only another unit's frame is no answer (IFH-0009)",
        (await read(dAsk, [[...dAsk, ...dOther]], ds2)) === 'IFH-0009'
      );
      // ms450ds0 sends a KWP2000* telegram under the DS2 concept, length in byte 3
      const wide = { concept: 6, timeout: 30, answerLen: [-3, 5] };
      check(
        'DS2 concept with its own length rule: the first byte is not checked',
        String(await read(kAsk, [[...kAsk, ...kMine]], wide)) === String(kMine)
      );
    }

    {
      const configs = [];
      const eb = fakeBus(1, silence);
      eb.ensureConfig = async (cfg) => configs.push(cfg);
      const got = await runExchange(eb, [], {
        concept: 0x10d,
        baud: 125000,
        timeout: 10,
      });
      check(
        'an empty telegram applies the new baud and sends nothing',
        Array.isArray(got) &&
          got.length === 0 &&
          eb.sent === 0 &&
          configs.length === 1 &&
          configs[0].baudRate === 125000
      );
    }

    // After a request to every module, an empty telegram reads the next answer.
    {
      const answers = [
        [0x83, 0xf1, 0x10, 0x62, 0xf1, 0x50],
        [0x83, 0xf1, 0x40, 0x62, 0xf1, 0x50],
        [0x83, 0xf1, 0x60, 0x62, 0xf1, 0x50],
      ];
      const fb = {
        written: 0,
        lastResponseAt: 0,
        sessionConcept: null,
        ensureConfig: async () => {},
        portHint: () => '',
        exchangeRaw: async (framed) => {
          if (framed) fb.written++;
          if (!answers.length) throw ifhError('IFH-0009', 'no answer');
          return answers.shift();
        },
      };
      const comm = { concept: 0x10f, timeout: 10 };
      const got = [];
      got.push(
        await runExchange(fb, [0xc3, 0xdf, 0xf1, 0x22, 0xf1, 0x50], comm)
      );
      got.push(await runExchange(fb, [], comm));
      got.push(await runExchange(fb, [], comm));
      let end = '';
      try {
        await runExchange(fb, [], comm);
      } catch (e) {
        end = e.ifh;
      }
      const after = await runExchange(fb, [], comm);
      check(
        'each module that answers a request to all is read, and only one telegram is sent',
        got.map((f) => f[2]).join() === '16,64,96' &&
          end === 'IFH-0009' &&
          fb.written === 1 &&
          after.length === 0
      );
      answers.push([0x83, 0xf1, 0x10, 0x62, 0xf1, 0x50], [0x83, 0xf1, 0x40]);
      await runExchange(fb, [0x83, 0x10, 0xf1, 0x22, 0xf1, 0x50], comm);
      const none = await runExchange(fb, [], comm);
      check(
        'an empty telegram after a request to one module reads nothing',
        none.length === 0 && answers.length === 1
      );
    }

    console.log(failures ? `\n${failures} FAILED` : '\ntransport holds');
    process.exit(failures ? 1 : 0);
  })();
}
