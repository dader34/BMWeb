// MS43 fast flasher: frames, word sums and the calibration CRC match the DME's.
const assert = require('assert');
const { ms43Fast } = require('../../app/renderer/core/flash/ms43-fast.js');
const {
  ms43FastBlob,
} = require('../../app/renderer/core/generated/ms43-fast-blob.js');

let n = 0;
const ok = (what) => {
  n++;
  console.log(`  ok    ${what}`);
};

// frames
assert.deepStrictEqual(Array.from(ms43Fast.frame([0x90, 0xfc, 0, 0, 0])), [
  0x12,
  0x08,
  0x90,
  0xfc,
  0,
  0,
  0,
  0x12 ^ 0x08 ^ 0x90 ^ 0xfc,
]);
ok('a request is address, whole length, payload, xor');

assert.strictEqual(
  ms43Fast.sum16([0x01, 0x02, 0xff, 0xff]),
  (0x0201 + 0xffff) & 0xffff
);
ok('the word sum folds little-endian words to 16 bits');

// calibration word sum and CRC against plain loops
const {
  ms43Checksum,
} = require('../../app/renderer/core/flash/ms43-checksum.js');
function arcBitwise(r, bytes) {
  for (const b of bytes) {
    r ^= b;
    for (let k = 0; k < 8; k++) r = r & 1 ? (r >>> 1) ^ 0xa001 : r >>> 1;
  }
  return r;
}
const put32 = (buf, at, v) => {
  for (let i = 0; i < 4; i++) buf[at + i] = (v >>> (8 * i)) & 0xff;
};
const cal = new Uint8Array(0x10000);
for (let i = 0; i < cal.length; i++) cal[i] = (i * 7 + 3) & 0xff;
cal[0x3fe2] = 2;
cal[0x3fe3] = 0;
put32(cal, 0x3fe4, 0x70000);
put32(cal, 0x3fe8, 0x72fff);
put32(cal, 0x3fec, 0x74000);
put32(cal, 0x3ff0, 0x7ee17);
const ref = new Uint8Array(40);
put32(ref, 0, 0x12345678);
put32(ref, 22, 0x70000);
put32(ref, 26, 0x72000);
put32(ref, 30, 0x72000);
put32(ref, 34, 0x72000);
let sum = 0x12345678;
for (let j = 0; j < 0x2000; j += 2) sum += cal[j] | (cal[j + 1] << 8);
sum >>>= 0;
const fixed = ms43Checksum.fixCal(cal, ref);
const want = Uint8Array.from(cal);
put32(want, 0x2ffc, sum);
const seed = want[0x0c] | (want[0x0d] << 8);
const crc = arcBitwise(
  arcBitwise(seed, want.subarray(0, 0x3000)),
  want.subarray(0x4000, 0xee18)
);
assert.strictEqual(
  fixed[0x2ffc] |
    (fixed[0x2ffd] << 8) |
    (fixed[0x2ffe] << 16) |
    (fixed[0x2fff] << 24),
  sum | 0
);
assert.strictEqual(fixed[0x3fe0] | (fixed[0x3fe1] << 8), crc);
assert.strictEqual(ms43Checksum.calValid(fixed, ref), true);
assert.strictEqual(ms43Checksum.calValid(cal, ref), false);
ok(
  'the calibration word sum is set first, then the CRC-16/ARC over the listed regions'
);

cal[0x3fe2] = 0;
assert.strictEqual(ms43Checksum.calValid(cal, ref), null);
assert.throws(() => ms43Checksum.fixCal(cal, ref), /layout/);
ok('an unknown layout is refused, not guessed');

// end marks
const flash = new Uint8Array(0x80000);
flash.set([0x42, 0x24, 0x48, 0x90], 0x7fff0);
assert.ok(ms43Fast.hasMark(flash, ms43Fast.CAL_MARK));
assert.ok(!ms43Fast.hasMark(flash, ms43Fast.PROGRAM_MARK));
ok('the end marks the boot block needs are checked');

// bodies fit their windows
assert.ok(ms43FastBlob.loader.length / 2 <= 316, 'loader fits internal RAM');
assert.ok(
  ms43FastBlob.flasher.length / 2 <= 0x2000,
  'flasher fits its external RAM'
);
ok('the loader and the flasher fit where they are uploaded');

// EWS delete on a synthetic image of each program
const { ms43Ews } = require('../../app/renderer/core/flash/ms43-ews.js');
for (const [version, sites] of Object.entries(ms43Ews.PROGRAMS)) {
  const img = new Uint8Array(0x80000).fill(0xff);
  img.set(Buffer.from(version), 0x6ffba);
  for (const s of sites) img.set(Buffer.from(s.stock, 'hex'), s.at);
  assert.strictEqual(ms43Ews.state(img), 'stock');
  const del = ms43Ews.apply(img);
  assert.strictEqual(ms43Ews.state(del), 'deleted');
  assert.strictEqual(ms43Ews.state(img), 'stock');
  let changed = 0;
  for (let i = 0; i < img.length; i++) if (img[i] !== del[i]) changed++;
  assert.ok(changed > 0 && changed <= 17);
  ok(`${version}: the EWS delete changes only its own bytes`);

  const odd = new Uint8Array(img);
  odd[sites[2].at] = 0x00;
  assert.strictEqual(ms43Ews.state(odd), 'other');
  assert.throws(() => ms43Ews.apply(odd));
  const v = new Uint8Array(img);
  v.set(Buffer.from('430056'), 0x6ffba);
  assert.throws(() => ms43Ews.apply(v));
  ok(`${version}: another program or half-patched bytes are refused`);
}

assert.strictEqual(ms43Ews.isnText(new Uint8Array(6).fill(0xff)), '');
assert.strictEqual(
  ms43Ews.isnText(Uint8Array.from([0xf9, 0xd3, 6, 0xd3, 0xf9, 0x2c])),
  'F9 D3 06 D3 F9 2C'
);
ok('a blank ISN reads as blank');

// ISN sector rewrites stay inside the immobilizer data
const sec = new Uint8Array(0x4000).fill(0x11);
for (const at of [0, 4, 8, 12]) sec[at] = 0xfa;
const isnNext = new Uint8Array(sec);
isnNext.fill(0xff, ...ms43Fast.ISN_AREA);
assert.strictEqual(ms43Fast.isnSectorBlocked(sec, isnNext), null);
const outside = new Uint8Array(isnNext);
outside[0x3ed3] = 0;
assert.ok(ms43Fast.isnSectorBlocked(sec, outside));
const badBoot = new Uint8Array(sec);
badBoot[4] = 0xff;
assert.ok(ms43Fast.isnSectorBlocked(badBoot, badBoot));
assert.ok(ms43Fast.isnSectorBlocked(sec.subarray(0, 0x2000), isnNext));
ok(
  'an ISN sector rewrite refuses changes outside the immobilizer data and a bad read'
);

(async () => {
  // an interrupted ISN sector rewrite never ends in a restart
  {
    const S = ms43Fast.SVC;
    const HELLO = [0x34, 0x33, 0x51, 0x46];
    const BOOT = [0xb4, 0x77, 0x4d, 0xc0];
    // the tests' clock: waits pass at once
    let clock = 1e6;
    const realNow = Date.now;
    const realTimeout = global.setTimeout;
    Date.now = () => clock;
    global.setTimeout = (f, ms) => {
      clock += ms || 0;
      return realTimeout(f, 0);
    };
    const store = new Map();
    global.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    /** A DME on the wire: stock DS2 until the flasher starts, then its services. */
    const dme = () => {
      const d = {
        flash: new Uint8Array(0x4000).fill(0x11),
        inFlasher: false,
        lose: () => false, // (count of flasher WRITEs) => drop this answer
        writes: 0,
        log: [],
      };
      for (const at of [0, 4, 8, 12]) d.flash[at] = 0xfa;
      let q = [];
      const wide = (body) => {
        const len = body.length + 4;
        return [0x12, 0, len >> 8, len & 255, ...body];
      };
      const narrow = (body) => {
        const f = [0x12, body.length + 3, ...body];
        f.push(f.reduce((a, x) => a ^ x, 0));
        return f;
      };
      d.bus = {
        config: null,
        reopen: async () => {
          q = [];
        },
        writer: {
          write: async (frame) => {
            const f = Array.from(frame);
            q.push(...f); // the cable's echo
            const p = f[1] === 0 ? f.slice(4, -1) : f.slice(2, -1);
            if (!d.inFlasher) {
              d.log.push('stock');
              if (p[0] === 0x06) {
                const at = (p[2] << 16) | (p[3] << 8) | p[4];
                return q.push(
                  ...narrow([0xa0, ...d.flash.subarray(at, at + p[5])])
                );
              }
              if (p[0] === 0x0b) return q.push(...narrow([0xb0]));
              if (p[0] === 0x90 && p[1] === 0xfc)
                return q.push(...narrow([0xa0, ...BOOT]));
              if (p[0] === 0x90 || p[0] === 0x07)
                return q.push(...narrow([0xa0]));
              if (p[0] === S.WRITE) return q.push(...narrow([S.WRITE | 0x40]));
              if (p[0] === S.RESET) d.inFlasher = true;
              return;
            }
            if (p[0] === S.HELLO) return q.push(...wide([...HELLO, 1]));
            if (p[0] === S.SET_BAUD) return q.push(...wide([p[0] | 0x40]));
            if (p[0] === S.READ) {
              const at = (p[1] << 16) | (p[2] << 8) | p[3];
              const len = (p[4] << 8) | p[5];
              return q.push(
                ...wide([p[0] | 0x40, ...d.flash.subarray(at, at + len)])
              );
            }
            if (p[0] === S.ERASE) {
              d.flash.fill(0xff);
              d.log.push('erase');
              return q.push(...wide([p[0] | 0x40]));
            }
            if (p[0] === S.WRITE) {
              d.writes++;
              const at = (p[1] << 16) | (p[2] << 8) | p[3];
              const len = (p[4] << 8) | p[5];
              if (d.lose(d.writes)) return;
              for (let i = 0; i < len; i++) d.flash[at + i] &= p[6 + i];
              return q.push(...wide([p[0] | 0x40]));
            }
            if (p[0] === S.VERIFY) {
              const at = (p[1] << 16) | (p[2] << 8) | p[3];
              const len = (p[4] << 8) | p[5];
              const sum = ms43Fast.sum16(d.flash.subarray(at, at + len));
              return q.push(
                ...wide(
                  sum === ((p[6] << 8) | p[7]) ? [p[0] | 0x40] : [0x7f, 2]
                )
              );
            }
            if (p[0] === S.RESET) {
              d.log.push('reset');
              d.inFlasher = false;
              return q.push(...wide([p[0] | 0x40]));
            }
          },
        },
        readSome: async () => {
          if (q.length) {
            const value = Uint8Array.from(q);
            q = [];
            return { value };
          }
          clock += 50;
          return { value: null };
        },
      };
      return d;
    };
    const wanted = (d) => {
      const next = Uint8Array.from(d.flash);
      next.fill(0xff, ...ms43Fast.ISN_AREA);
      return next;
    };

    // one lost answer: written again from the erase, then restarted
    let d = dme();
    let cur = Uint8Array.from(d.flash);
    let next = wanted(d);
    d.lose = (w) => w === 5;
    let link = ms43Fast.link(d.bus, { unlocks: () => [] });
    await link.enter(ms43FastBlob);
    assert.strictEqual(await link.writeIsnSector(cur, next), true);
    await link.leave();
    assert.deepStrictEqual(d.flash, next);
    assert.deepStrictEqual(
      d.log.filter((x) => x !== 'stock'),
      ['erase', 'erase', 'reset']
    );
    assert.strictEqual(ms43Fast.rewriteOpen(), null);
    ok(
      'a lost answer after the ISN sector erase: the sector is written again whole'
    );

    // the wire stays dead: no restart, and the next session finishes the sector
    d = dme();
    cur = Uint8Array.from(d.flash);
    next = wanted(d);
    d.lose = (w) => w >= 5;
    link = ms43Fast.link(d.bus, { unlocks: () => [] });
    await link.enter(ms43FastBlob);
    await assert.rejects(
      () => link.writeIsnSector(cur, next),
      (e) => e.rewriteOpen === true && /only part-written/.test(e.message)
    );
    await link.leave();
    assert.ok(!d.log.includes('reset'), 'no RESET over a part-written sector');
    assert.ok(d.inFlasher);
    assert.deepStrictEqual(ms43Fast.rewriteOpen(), next, 'the image is kept');
    assert.ok(store.size === 1, 'and survives a reload');
    // another DME waiting in a flasher is not given this image
    const other = dme();
    other.inFlasher = true;
    other.flash.fill(0x00, 0x100, 0x200);
    const otherWas = Uint8Array.from(other.flash);
    await assert.rejects(
      () => ms43Fast.link(other.bus, { unlocks: () => [] }).enter(ms43FastBlob),
      (e) => e.rewriteOpen === true && /not this DME's/.test(e.message)
    );
    assert.deepStrictEqual(other.flash, otherWas);
    assert.deepStrictEqual(
      ms43Fast.rewriteOpen(),
      next,
      'the image is still kept'
    );
    // a healthy second DME, entered from its own software, does not drop the image either
    const healthy = dme();
    healthy.flash.fill(0x00, 0x100, 0x200);
    link = ms43Fast.link(healthy.bus, { unlocks: () => [] });
    await link.enter(ms43FastBlob);
    await link.leave();
    assert.deepStrictEqual(
      ms43Fast.rewriteOpen(),
      next,
      'kept for the first DME'
    );
    d.lose = () => false;
    d.log.length = 0;
    link = ms43Fast.link(d.bus, { unlocks: () => [] });
    const r = await link.enter(ms43FastBlob);
    assert.strictEqual(r.resumed, true);
    assert.deepStrictEqual(d.flash, next, 'finished from the kept image');
    assert.strictEqual(ms43Fast.rewriteOpen(), null);
    assert.strictEqual(store.size, 0);
    assert.ok(
      !d.log.includes('stock'),
      'the running flasher is not entered again'
    );
    await link.leave();
    assert.strictEqual(d.log[d.log.length - 1], 'reset');
    // a DME that already holds the kept image whole closes the record
    d.lose = (w) => w >= 5;
    d.writes = 0;
    d.flash.set(cur);
    link = ms43Fast.link(d.bus, { unlocks: () => [] });
    await link.enter(ms43FastBlob);
    await assert.rejects(() => link.writeIsnSector(cur, next));
    d.flash.set(next); // put right another way
    d.inFlasher = false;
    d.lose = () => false;
    link = ms43Fast.link(d.bus, { unlocks: () => [] });
    await link.enter(ms43FastBlob);
    assert.strictEqual(ms43Fast.rewriteOpen(), null);
    await link.leave();
    ok(
      'a dead wire after the ISN sector erase: the DME is not restarted; the next session finishes the sector, then restarts it'
    );

    Date.now = realNow;
    global.setTimeout = realTimeout;
  }

  // which unlock a session sends
  const xor = (b) => b.reduce((x, c) => x ^ c, 0);
  // a DME that hides its unlock and answers the service request
  const dme = (reply, flash, telegram = false) => {
    let cells = [];
    const sent = [];
    let pending = [];
    const bus = {
      reopen: async () => {},
      writer: {
        write: async (f) => {
          const p = Array.from(f.slice(2, -1));
          sent.push(p);
          let body;
          if (p[0] === 0x06) {
            const at = (p[2] << 16) | (p[3] << 8) | p[4];
            body = [0xa0, ...flash.slice(at, at + p[5])];
          } else if (p[0] === 0x0b && telegram) {
            if (p[1] === 0x01) cells = p.slice(3);
            body = [0xa0];
            if (p[1] === 0x00)
              for (let i = 0; i < cells.length; i += 5)
                body.push(flash[(cells[i + 3] << 8) | cells[i + 4]]);
          } else if (p[0] === 0x90 && p[1] === 0xfc && p.length === 5)
            body = [0xa0, ...reply];
          else body = [0xb0];
          const r = [0x12, body.length + 3, ...body];
          pending = [...f, ...r, xor(r)];
        },
      },
      readSome: async () => {
        const value = pending;
        pending = [];
        return { value, done: false };
      },
    };
    return { bus, sent };
  };
  const hidden = new Array(0x4000).fill(0xff);
  const unlockSent = (sent) =>
    sent.filter((p) => p[0] === 0x90 && !(p[1] === 0xfc && p.length === 5));

  let d = dme([0x87, 0xd5, 0x8f, 0xd3], hidden);
  await assert.rejects(
    () => ms43Fast.link(d.bus, { unlocks: () => [] }).enter(ms43FastBlob),
    (e) => e instanceof ms43Fast.NoUnlock && /87 d5 8f d3/.test(e.message)
  );
  assert.strictEqual(unlockSent(d.sent).length, 0);
  ok('a DME whose unlock is not known gets no unlock bytes');

  d = dme([0x87, 0xd5, 0x8f, 0xd3], hidden);
  const saved = [{ reply: [0x87, 0xd5, 0x8f, 0xd3], unlock: [1, 2, 3, 4] }];
  await assert.rejects(() =>
    ms43Fast.link(d.bus, { unlocks: () => saved }).enter(ms43FastBlob)
  );
  assert.deepStrictEqual(unlockSent(d.sent), [[0x90, 1, 2, 3, 4]]);
  const fcAt = d.sent.findIndex((p) => p[0] === 0x90 && p[1] === 0xfc);
  assert.deepStrictEqual(d.sent[fcAt + 1], [0x90, 1, 2, 3, 4]);
  ok('a saved unlock is sent straight after the service request');

  // a DME that gives its unlock, on a boot code that is not the known one
  const shown = hidden.slice();
  shown.splice(0x3f5c, 8, 0x87, 0xd5, 0x8f, 0xd3, 9, 8, 7, 6);
  d = dme([0x87, 0xd5, 0x8f, 0xd3], shown, true);
  const kept = [];
  await assert.rejects(
    () =>
      ms43Fast
        .link(d.bus, { unlocks: () => [], onUnlock: (u) => kept.push(u) })
        .enter(ms43FastBlob),
    /boot code is not the one/
  );
  assert.strictEqual(kept.length, 0);
  assert.ok(!d.sent.some((p) => p[0] === 0x90));
  const tele = d.sent.filter((p) => p[0] === 0x0b);
  assert.deepStrictEqual(
    tele.map((p) => p[1]),
    [0x01, 0x00, 0xff]
  );
  assert.deepStrictEqual(tele[0].slice(2, 8), [8, 0, 0, 0, 0x3f, 0x5c]);
  ok('an unlock read from a DME with another boot code is not used');

  const order = ms43Fast.writeOrder(0x10000);
  assert.deepStrictEqual(order[0], { at: 0x60000, erase: true, write: false });
  assert.deepStrictEqual(order[order.length - 1], {
    at: 0x60000,
    erase: false,
    write: true,
  });
  assert.deepStrictEqual(
    order
      .filter((o) => o.write)
      .map((o) => o.at)
      .sort((a, b) => a - b),
    [0x10000, 0x20000, 0x30000, 0x40000, 0x50000, 0x60000, 0x70000]
  );
  assert.deepStrictEqual(ms43Fast.writeOrder(0x70000), [
    { at: 0x70000, erase: true, write: true },
  ]);
  ok('a program write erases the end-mark sector first and writes it last');

  console.log(`\ntest_ms43_fast: ${n} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
