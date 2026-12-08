#!/usr/bin/env node
// Checks the fast-flasher client retries damaged replies and steps the line rate down on errors.
if (typeof global.window === 'undefined') global.window = {};
const assert = require('assert');
const {
  fastFlashWire,
} = require('../../app/renderer/core/flash/fast-flasher-wire.js');

const READ = fastFlashWire.SVC.READ;

function dataAt(off, len) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = ((off + i) * 13) & 0xff;
  return out;
}

/**
 * A link that damages READ replies per `plan`: 'ok', 'cut', 'sum', 'crc' or 'overrun'.
 */
function mockLink(plan) {
  const link = { reads: 0, frames: [] };
  link.exchange = async (frame) => {
    link.frames.push(frame[3]);
    if (frame[3] !== READ)
      return fastFlashWire.frame(frame[3] | 0x40, [], 0xf1, 0x12);
    const off =
      (frame[4] << 24) | (frame[5] << 16) | (frame[6] << 8) | frame[7];
    const len = (frame[8] << 8) | frame[9];
    const what = plan[link.reads++] || 'ok';
    const data = dataAt(off >>> 0, len);
    const crc = fastFlashWire.crc32(data);
    const payload = [
      crc >>> 24,
      (crc >>> 16) & 0xff,
      (crc >>> 8) & 0xff,
      crc & 0xff,
      ...data,
    ];
    if (what === 'crc') payload[4] ^= 0xff;
    const reply = fastFlashWire.frame(READ | 0x40, payload, 0xf1, 0x12);
    if (what === 'cut')
      throw new Error(
        `fast flasher: the DME did not answer (after the echo, 40 byte(s) of ${reply.length}: 00 10 08)`
      );
    if (what === 'sum') reply[reply.length - 1] ^= 0xff;
    if (what === 'overrun')
      throw Object.assign(new Error('Buffer overrun'), {
        name: 'BufferOverrunError',
      });
    return reply;
  };
  return link;
}

/** A client on the mock whose step-down walks the session rates. */
function client(plan, startRate = 312500) {
  const link = mockLink(plan);
  const c = new fastFlashWire.Client(link);
  c.baud = startRate;
  c.steps = [];
  c.stepDown = async () => {
    if (c.baud <= fastFlashWire.BAUD) return;
    const lower = fastFlashWire.FAST_LINES.find(([r]) => r < c.baud);
    await c.setBaud(lower ? lower[1] : 11);
    c.baud = lower ? lower[0] : fastFlashWire.BAUD;
    c.steps.push(c.baud);
  };
  return { c, link };
}

let passed = 0;
function ok(note) {
  passed++;
  console.log(`  ok    ${note}`);
}

(async () => {
  // a cut-short reply is retried
  {
    const { c } = client(['cut']);
    const got = await c.read(0x21000, 4096);
    assert.deepStrictEqual(got, dataAt(0x21000, 4096));
    assert.strictEqual(c.lineErrors, 1);
    ok('a reply cut short is retried and counted as a line error');
  }

  // garbled twice: step down, third try
  {
    const { c, link } = client(['sum', 'sum']);
    const got = await c.read(0x4000, 4096);
    assert.deepStrictEqual(got, dataAt(0x4000, 4096));
    assert.deepStrictEqual(c.steps, [250000], 'stepped down once');
    assert.strictEqual(link.reads, 3, 'three tries of the one READ');
    ok('garbled twice running: stepped down, the third try reads it');
  }

  // three in a row fails
  {
    const { c } = client(['sum', 'cut', 'sum']);
    await assert.rejects(c.read(0x4000, 4096), /checksum/);
    ok('three damaged replies in a row give up on the request');
  }

  // the step-down repeats
  {
    const { c } = client([
      'crc',
      'ok',
      'cut',
      'ok',
      'sum',
      'ok',
      'crc',
      'ok',
      'cut',
      'ok',
      'sum',
      'ok',
    ]);
    for (let i = 0; i < 6; i++) await c.read(i * 0x1000, 4096);
    assert.deepStrictEqual(c.steps, [250000, 208333, 156250]);
    ok(
      'every second line error steps down again: 312500 -> 250000 -> 208333 -> 156250'
    );
  }

  // at the floor a step-down does nothing
  {
    const { c } = client(['cut', 'ok', 'cut', 'ok'], fastFlashWire.BAUD);
    await c.read(0, 4096);
    await c.read(0x1000, 4096);
    assert.deepStrictEqual(c.steps, []);
    assert.strictEqual(c.baud, fastFlashWire.BAUD);
    ok('at 115200 a step-down does nothing; the reads still go through');
  }

  // a serial buffer overrun: wait for quiet, resend, stop interleaving
  {
    const { c, link } = client(['overrun', 'ok']);
    const settled = [];
    link.settle = async (ms) => void settled.push(ms);
    const data = await c.read(0x2000, 4096);
    assert.deepStrictEqual(Array.from(data), Array.from(dataAt(0x2000, 4096)));
    assert.strictEqual(link.reads, 2, 'sent twice');
    assert.strictEqual(
      settled.length,
      1,
      'the line let go quiet once, before the resend'
    );
    assert.strictEqual(c.lineErrors, 1, 'counted as a line error');
    assert.ok(/BufferOverrunError/.test(c.interleaveOff), 'interleaving off');
    ok(
      'a serial buffer overrun is a damaged reply: quiet, then sent again; interleaving stops'
    );
  }
  {
    // three overruns in a row fail the request
    const { c, link } = client(['overrun', 'overrun', 'overrun', 'ok']);
    link.settle = async () => {};
    await assert.rejects(c.read(0, 4096), /Buffer overrun/);
    assert.strictEqual(link.reads, 3);
    ok('three overruns running stop the request after its three tries');
  }
  {
    // a plain garble leaves interleaving on
    const { c, link } = client(['sum', 'ok']);
    link.settle = async () => {
      throw new Error('settle on a plain garble');
    };
    await c.read(0, 4096);
    assert.strictEqual(c.interleaveOff, '');
    ok('a bad checksum is resent at once and leaves interleaving on');
  }

  console.log(`\nfast-line-errors: ${passed} checks passed`);
})().catch((e) => {
  console.error(`FAILED: ${e.message}`);
  process.exit(1);
});
