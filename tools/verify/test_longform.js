#!/usr/bin/env node
// Checks BMW-FAST and KWP2000* framing against EDIABAS wire traces: checksum by
// concept, KWP2000* length in byte 3, short/long fallback left to the SGBD.

let failures = 0;
const ok = (c, m) => {
  if (c) console.log('  ok   ' + m);
  else {
    failures++;
    console.log('  FAIL ' + m);
  }
};
const hex = (a) => a.map((b) => b.toString(16).padStart(2, '0')).join(' ');

// the shim's pieces (core/webshim/) joined in load order
const src = require('./webshim_src').readWebshimSource();
const grab = (name) => {
  const m = src.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}'));
  if (!m) throw new Error('could not find ' + name);
  return m[0];
};
// the concept tables and checksumOf, which withChecksum/frameTotal consult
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
    grab('checksumOf') +
    '\n' +
    grab('withChecksum') +
    '\n' +
    grab('frameTotal') +
    '\n' +
    grab('verifyChecksum') +
    '\n' +
    'const conceptOf = (comm) => (comm && comm.concept) || 0x10f;\n' +
    'const isDs2 = (c) => c === 1 || c === 5 || c === 6;\n' +
    'const isIso9141 = (c) => c === 0x10c;\n' +
    'const ifhError = (c, m) => Object.assign(new Error(c + ": " + m), { ifh: c });\n' +
    'return { withChecksum, frameTotal, verifyChecksum };'
)();

console.log('1. the checksum follows the CONCEPT');
{
  const sign = (b, c) => sandbox.withChecksum(b, { concept: c || 0x10f });
  ok(
    hex(sign([0x82, 0x12, 0xf1, 0x1a, 0x80])) === '82 12 f1 1a 80 1f',
    'BMW-FAST is sum8:  82 12 f1 1a 80 1f'
  );
  ok(
    hex(sign([0xb8, 0x12, 0xf1, 0x02, 0x1a, 0x80], 0x10d)) ===
      'b8 12 f1 02 1a 80 c3',
    'KWP2000* is XOR:   b8 12 f1 02 1a 80 c3'
  );
  ok(
    hex(sign([0xb8, 0x12, 0xf1, 0x04, 0x18, 0x02, 0xff, 0xff], 0x10d)) ===
      'b8 12 f1 04 18 02 ff ff 45',
    'KWP2000* FS_LESEN: b8 12 f1 04 18 02 ff ff 45'
  );
  ok(
    hex(sign([0x12, 0x04, 0x00], 0x06)) === '12 04 00 16',
    'a DS2 telegram is XOR by concept: 12 04 00 16'
  );

  // the two wrong readings, both of which the ECU answers with silence
  const shortXor = [0x82, 0x12, 0xf1, 0x1a, 0x80].reduce((a, b) => a ^ b, 0);
  const longSum = [0xb8, 0x12, 0xf1, 0x02, 0x1a, 0x80].reduce(
    (a, b) => (a + b) & 0xff,
    0
  );
  ok(shortXor === 0xfb, 'signing the short form XOR would give 0xfb (wrong)');
  ok(longSum === 0x57, 'signing the long form sum8 would give 0x57 (wrong)');
}

console.log('\n2. a KWP2000* frame is sized from BYTE 3');
{
  // The ident reply is 36 bytes, byte[3] = 31.
  const KWP = { concept: 0x10d };
  ok(
    sandbox.frameTotal([0xb8, 0xf1, 0x12, 0x1f], KWP) === 36,
    'ident reply: 4 + 31 + 1 = 36'
  );
  ok(
    sandbox.frameTotal([0xb8, 0xf1, 0x12, 0x1a], KWP) === 31,
    'fault reply: 4 + 26 + 1 = 31'
  );
  ok(
    (0xb8 & 0x3f) + 4 === 60,
    'the low-6-bits reading would say 60 and time out -- the bug this guards'
  );
  ok(
    sandbox.frameTotal([0x82, 0xf1, 0x12, 0x1a], {}) === 6,
    'the short form is unaffected: 2 + 4 = 6'
  );
}

console.log('\n3. checksums verify with the same rule');
{
  let threw = null;
  try {
    sandbox.verifyChecksum([0xb8, 0x12, 0xf1, 0x02, 0x1a, 0x80, 0xc3], {
      concept: 0x10d,
    });
  } catch (e) {
    threw = e;
  }
  ok(threw === null, 'an XOR-signed KWP2000* frame passes');
  let threw2 = null;
  try {
    sandbox.verifyChecksum([0xb8, 0x12, 0xf1, 0x02, 0x1a, 0x80, 0x57], {
      concept: 0x10d,
    });
  } catch (e) {
    threw2 = e;
  }
  ok(threw2 !== null, 'a sum8 checksum on a KWP2000* frame is rejected');
}

console.log('\n4. the SGBD owns the fallback, not the transport');
{
  // Silence goes to the job as its interface error (test_job_wire_errors.js).
  ok(
    !/toLongForm/.test(src),
    'the transport does NOT rewrite telegrams behind the VM'
  );
  ok(
    /err\.ifh === 'IFH-0009' \|\| err\.ifh === 'IFH-0003'/.test(src),
    'a silent ECU (0009) and a failed echo (0003) are both handed to the job'
  );
  ok(
    /if \(!isNoUsableAnswer\(err\)\) throw err;/.test(src),
    'and every OTHER interface error still throws'
  );
  const guard = src.slice(
    src.indexOf('if (!isNoUsableAnswer(err)) throw err;')
  );
  ok(
    /outcomes\.set\(missing\.key, outcome\)/.test(guard),
    'the error is remembered for the replay like any answer'
  );
}

console.log(
  failures ? `\nFAILED (${failures})` : '\nAll BMW-FAST framing checks passed'
);
process.exit(failures ? 1 : 0);
