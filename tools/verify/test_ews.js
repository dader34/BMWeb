#!/usr/bin/env node
// Checks the EWS client (core/flash/ews.js) reads, writes and syncs the ISN against a mock EWS3.
if (typeof global.window === 'undefined') global.window = {};
const { ewsTalk } = require('../../app/renderer/core/flash/ews.js');

let failures = 0;
const check = (what, ok) => {
  if (!ok) {
    failures++;
    console.log(`  FAIL  ${what}`);
  } else console.log(`  ok    ${what}`);
};

/** A mock EWS3; `locked` makes the write job refuse. */
function mockEws({ isn = 0x2f7f, locked = false } = {}) {
  const state = { isn, locked, reads: 0, writes: 0, synced: [] };
  const xor = (f) => f.reduce((a, b) => a ^ b, 0);
  const frame = (payload) => {
    const f = [ewsTalk.ADDR, payload.length + 3, ...payload];
    f.push(xor(f));
    return f;
  };
  const sess = {
    async transfer(addr, payload) {
      // only the reply carries a checksum here
      if (addr !== ewsTalk.ADDR)
        throw new Error(`the mock is the EWS; got a telegram for ${addr}`);
      const job = payload[0];
      if (job === ewsTalk.JOB.IDENT)
        return frame([
          0xa0, 0x00, 0x30, 0x36, 0x35, 0x30, 0x39, 0x34, 0x33, 0x36, 0x30,
          0x31, 0x30, 0x31, 0x30, 0x31,
        ]);
      if (job === ewsTalk.JOB.READ_ISN) {
        state.reads++;
        return frame([0xa0, (state.isn >> 8) & 0xff, state.isn & 0xff]);
      }
      if (job === ewsTalk.JOB.WRITE_ISN) {
        if (state.locked) return frame([0xa1, 0xff, 0x21]);
        state.writes++;
        state.isn = ((payload[1] & 0xff) << 8) | (payload[2] & 0xff);
        return frame([0xa0]);
      }
      if (job === ewsTalk.JOB.SYNC) {
        state.synced.push('67');
        return frame([0xa0]);
      }
      if (job === ewsTalk.JOB.STATUS) return frame([0xa0, 0x00]);
      throw new Error(`the mock does not know job ${job}`);
    },
  };
  return { sess, state };
}

const main = async () => {
  // framing
  {
    const { sess } = mockEws();
    const r = await ewsTalk.ident(sess);
    check(
      'IDENT answers positive with an id block',
      r[2] === ewsTalk.POS && r.length >= 6
    );
  }

  // the ISN read
  {
    const { sess, state } = mockEws({ isn: 0x2f7f });
    const { isn, reads } = await ewsTalk.readIsn(sess);
    check(
      'read ISN: 2F7F from bytes [3..4], read twice',
      isn === 0x2f7f && reads.length === 2 && state.reads === 2
    );
    check(
      'read ISN renders like INPA (four hex digits)',
      ewsTalk.isnText(isn) === '2F7F'
    );
  }

  // reads that disagree are refused
  {
    const { sess, state } = mockEws();
    let flip = false;
    const real = sess.transfer.bind(sess);
    sess.transfer = async (a, p) => {
      if (p[0] === ewsTalk.JOB.READ_ISN) flip = !flip;
      const r = await real(a, p);
      if (flip && p[0] === ewsTalk.JOB.READ_ISN) r[4] ^= 1;
      return r;
    };
    let threw = false;
    try {
      await ewsTalk.readIsn(sess);
    } catch (e) {
      threw = /disagree/.test(e.message);
    }
    check(
      'two reads that disagree throw, nothing written',
      threw && state.writes === 0
    );
  }

  // the write, verified by re-read
  {
    const { sess, state } = mockEws({ isn: 0x1111 });
    const { isn, verified } = await ewsTalk.writeIsn(sess, 0x2f7f);
    check(
      'write ISN takes the job and verifies by re-read',
      verified && isn === 0x2f7f && state.writes === 1
    );
    let threw = false;
    try {
      await ewsTalk.writeIsn(sess, 0x123456);
    } catch (e) {
      threw = /two bytes/.test(e.message);
    }
    check('a value wider than 16 bits is refused before any telegram', threw);
  }

  // a locked module refuses the write
  {
    const { sess, state } = mockEws({ locked: true });
    let msg = '';
    try {
      await ewsTalk.writeIsn(sess, 0x2f7f);
    } catch (e) {
      msg = e.message;
    }
    check(
      'a locked module: negative status surfaces, no write happened',
      /negative status 0xa1/.test(msg) && state.writes === 0
    );
  }

  // the sync sends one 0x67 telegram
  {
    const { sess, state } = mockEws();
    const steps = await ewsTalk.syncDme(sess);
    check(
      'sync sends the single 67 (WECHSELCODE_SYNC_DME)',
      steps.length === 1 &&
        steps[0] === '67' &&
        state.synced.length === 1 &&
        state.synced[0] === '67'
    );
  }

  // match state
  {
    const m1 = ewsTalk.matchState(0x2f7f, 0x2f7f);
    check('match state: agree', m1.state === 'match');
    const m2 = ewsTalk.matchState(0x1111, 0x2f7f);
    check(
      'match state: disagree says the alignment applies',
      m2.state === 'mismatch' && /alignment/.test(m2.text)
    );
    const m3 = ewsTalk.matchState(null, 0x2f7f);
    check('match state: unknown when a side is unread', m3.state === 'unknown');
  }

  if (failures) {
    console.log(`${failures} FAILURES`);
    process.exit(1);
  }
  console.log('ALL OK');
};

main().catch((e) => {
  console.log(`FAILED: ${e.message}`);
  process.exit(1);
});
