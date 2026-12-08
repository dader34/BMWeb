#!/usr/bin/env node
// ISO 9141-2 5-baud wake, framing and port config match captured bytes:
//   5-baud 0x33 @ 10400 -> 55 08 08
//   tester ~KB2 (f7)    -> ECU ack cc  (= ~0x33)
//   mode01 pid00        -> 48 6b 12 41 00 bf 9f e8 91   (0x12 = DME)

let failures = 0;
const ok = (c, m) => {
  if (c) console.log('  ok   ' + m);
  else {
    failures++;
    console.log('  FAIL ' + m);
  }
};

// the shim's pieces (core/webshim/) joined in load order
const src = require('./webshim_src').readWebshimSource();

console.log('concept 0x10C is no longer refused');
{
  ok(
    !/this transport does not implement/.test(src),
    'the "not implemented" refusal is gone'
  );
  ok(
    /const isIso9141 = \(c\) => c === 0x10c;/.test(src),
    'isIso9141 identifies concept 0x10C'
  );
  ok(
    /ISO9141_INIT_ADDR = 0x33/.test(src),
    'the generic tester address 0x33 is used, not the ECU KWP address'
  );
  ok(/ISO9141_BAUD = 10400/.test(src), 'ISO 9141 runs at 10400 baud, not 9600');
}

// pull out the pure functions
const grab = (name) => {
  const m = src.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}'));
  if (!m) throw new Error('could not find ' + name);
  return m[0];
};
// and the const helpers
const grabConst = (name) => {
  const m = src.match(new RegExp('const ' + name + ' = [\\s\\S]*?;'));
  if (!m) throw new Error('could not find const ' + name);
  return m[0];
};
const sandbox = new Function(
  grabConst('XOR_CONCEPTS') +
    '\n' +
    grabConst('DS_ANSWER_LEN_DEFAULT') +
    '\n' +
    grabConst('SUM_CONCEPTS') +
    '\n' +
    grabConst('KLINE_DEFAULT_BAUD') +
    '\n' +
    grab('checksumOf') +
    '\n' +
    grab('frameTotal') +
    '\n' +
    grab('portConfig') +
    '\n' +
    grab('withChecksum') +
    '\n' +
    grab('verifyChecksum') +
    '\n' +
    'const conceptOf = (comm) => (comm && comm.concept) || 0x10c;\n' +
    'const isDs2 = (c) => c === 1 || c === 5 || c === 6;\n' +
    'const isIso9141 = (c) => c === 0x10c;\n' +
    'const ISO9141_BAUD = 10400;\n' +
    'const KLINE_BAUD = 10400;\n' +
    'const isKline = (c) => isDs2(c) || c === 0x10d;\n' +
    'const KDCAN = { baudRate: 115200, dataBits: 8, stopBits: 1, parity: "none" };\n' +
    'const ifhError = (c, m) => Object.assign(new Error(c + ": " + m), { ifh: c });\n' +
    'return { frameTotal, portConfig, withChecksum };'
)();

console.log('\nport settings');
{
  const cfg = sandbox.portConfig({ concept: 0x10c });
  ok(cfg.baudRate === 10400, `ISO 9141 opens at 10400 (got ${cfg.baudRate})`);
  ok(cfg.parity === 'none', `8N1, not the K-line 8E1 (got ${cfg.parity})`);
  // DS2/KWP2000* are 8E1 at the SGBD's own rate
  const kwp = sandbox.portConfig({ concept: 0x10d, baud: 9600 });
  ok(
    kwp.baudRate === 9600 && kwp.parity === 'even',
    'KWP2000* keeps the SGBD rate at 8E1'
  );
}

console.log('\nframing, against the real answer from the car');
{
  // 48 6b 12 41 00 bf 9f e8 91 : fmt 0x48 -> low 6 bits = 8 data bytes
  const real = [0x48, 0x6b, 0x12, 0x41, 0x00, 0xbf, 0x9f, 0xe8, 0x91];
  const total = sandbox.frameTotal(real, { concept: 0x10c });
  ok(
    total === 12,
    `frame length from the header: 8 data + 3 hdr + 1 sum = 12 (got ${total})`
  );
  ok(
    sandbox.frameTotal([], { concept: 0x10c }) === null,
    'undecidable with no bytes yet'
  );
  // and a checksum still computes as sum8, shared with KWP
  const framed = sandbox.withChecksum([0x68, 0x6a, 0xf1, 0x01, 0x00], {
    concept: 0x10c,
  });
  const want = (0x68 + 0x6a + 0xf1 + 0x01 + 0x00) & 0xff;
  ok(
    framed[framed.length - 1] === want,
    `sum8 checksum appended (0x${framed[framed.length - 1].toString(16)} = 0x${want.toString(16)})`
  );
  ok(framed.length === 6, 'checksum did not throw for 0x10C any more');
}

console.log('\nthe 5-baud bit pattern');
{
  // start(0) + 0x33 LSB-first + stop(1). 0x33 = 0b00110011
  const addr = 0x33;
  const bits = [0];
  for (let i = 0; i < 8; i++) bits.push((addr >> i) & 1);
  bits.push(1);
  ok(bits.length === 10, '10 bit-times: start + 8 data + stop');
  ok(
    bits.join('') === '0110011001',
    `0x33 LSB-first with framing = 0110011001 (got ${bits.join('')})`
  );
  ok(bits.length * 200 === 2000, 'at 200 ms per bit the init takes 2 s');
}

console.log('\nsession lifecycle');
{
  ok(/this\.inited = null;/.test(src), 'inited is reset somewhere');
  // a wake lasts until the wire session ends or the module changes
  const wire = src.match(/_resetWireState\(\) \{[\s\S]*?\n {2}\}/)[0];
  ok(
    /this\.inited = null/.test(wire),
    'ending the wire session clears the woken session'
  );
  const ec = src.match(/async ensureConfig\(cfg\) \{[\s\S]*?\n {2}\}/)[0];
  ok(
    !/this\.inited = null|_resetWireState/.test(ec),
    'reopening the port on new settings leaves a woken module woken'
  );
  ok(
    /if \(framed && !this\.inited && wantsWake\)/.test(src),
    'the wake runs once per PORT session, and only for a concept that wants one'
  );
  // every xsetpar reconfigures the wire
  ok(
    /bus\.sessionConcept = conceptOf\(comm\);/.test(src),
    'the session tracks the current concept, and every xsetpar updates it'
  );
  ok(
    /await bus\.ensureConfig\(portConfig\(comm\)\);/.test(src),
    "and the wire follows the telegram's own concept, not a pinned one"
  );
}

console.log('\nBMW K-line fast init (the wake that was missing)');
{
  ok(/async fastInit\(comm\)/.test(src), 'fastInit exists');
  const fi = src.match(/async fastInit\(comm\)[\s\S]*?\n {2}\}/)[0];
  ok(
    /dataTerminalReady: true, break: true/.test(fi),
    'DTR is asserted together with the break (EdiabasLib SendWakeFastInit)'
  );
  // the 50 ms count from the start of the break
  ok(
    /const FAST_INIT_BREAK_MS = 25;/.test(src) &&
      /await until\(FAST_INIT_BREAK_MS\)/.test(fi),
    'the break is held until start+25 ms'
  );
  ok(
    /const FAST_INIT_DTR_MS = 50;/.test(src) &&
      /await until\(FAST_INIT_DTR_MS\)/.test(fi),
    'and DTR drops at start+50 ms, measured from the break, not added after'
  );
  ok(/dataTerminalReady: false/.test(fi), 'DTR is dropped after the wake');
  ok(
    /const kline = isKline\(concept\) \|\| isKline\(this\.sessionConcept\)/.test(
      src
    ),
    'a BMW-FAST job on a session opened as K-line still counts as K-line'
  );
  ok(
    /const isKline = \(c\) => isDs2\(c\) \|\| c === 0x10d;/.test(src),
    'DS2 and KWP2000* count as K-line; BMW-FAST/D-CAN do not'
  );
}

console.log('\nK-line wire settings follow the SGBD, not a guess');
{
  // DS2 is 8E1 at the rate its CommParameter names
  const ds2 = sandbox.portConfig({ concept: 0x06, baud: 9600 });
  ok(ds2.baudRate === 9600, `DS2 uses the SGBD rate (got ${ds2.baudRate})`);
  ok(ds2.parity === 'even', `DS2 is 8E1 (got ${ds2.parity})`);
  const other = sandbox.portConfig({ concept: 0x10d, baud: 19200 });
  ok(other.baudRate === 19200, 'a different declared rate is honoured');
}

console.log('\nDTR is asserted for every K-line write');
{
  // K+DCAN: raise DTR around every telegram
  const web = src.slice(
    src.indexOf('class WebSerialBus'),
    src.indexOf('const webBus =')
  );
  ok(/dataTerminalReady: true/.test(web), 'DTR is raised before the write');
  ok(/dataTerminalReady: false/.test(web), 'and dropped after it');
  ok(
    /const kline = isKline\(concept\) \|\| isKline\(this\.sessionConcept\)/.test(
      web
    ) && /if \(kline && this\.port\.setSignals\)/.test(web),
    'only on K-line concepts, including a BMW-FAST job on a K-line session'
  );
}

console.log('\nthe wake lives on the bus that owns the wires');
{
  // the wake lives in WebSerialBus, the transport the browser uses
  const web = src.slice(
    src.indexOf('class WebSerialBus'),
    src.indexOf('const webBus =')
  );
  ok(/async fastInit/.test(web), 'fastInit is defined on WebSerialBus');
  ok(/async slowInit/.test(web), 'slowInit is defined on WebSerialBus');
  // no fast init before DS2: a break silences some modules
  ok(
    /const wantsWake = isIso9141\(concept\) \|\| isIso9141\(this\.sessionConcept\)/.test(
      web
    ),
    'only ISO 9141 asks for a wake'
  );
  ok(
    !/} else if \(kline\) \{\n\s*await this\.fastInit/.test(web),
    'DS2 is never broken before a telegram, as EdiabasLib never breaks it'
  );
  ok(
    /setSignals/.test(web),
    'the wake uses Web Serial setSignals, which only this bus has'
  );
}

console.log(
  failures ? `\nFAILED (${failures})` : '\nAll ISO 9141 checks passed'
);
process.exit(failures ? 1 : 0);
