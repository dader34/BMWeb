#!/usr/bin/env node
// Checks the Scanner's EEPROM read and write match the reference tool's capture.
const assert = require('assert');
const fx = require('./fixtures/scanner-eeprom.json');
const e = require('../../app/renderer/screens/scanner/scanner-eeprom.js');

const hex = (a) => a.map((b) => b.toString(16).padStart(2, '0')).join(' ');
const parse = (s) => s.split(' ').map((x) => parseInt(x, 16));
const zke = { name: 'ZKE', address: 0x00 };

(async () => {
  // the variant, chosen by the diagnostic index (byte 9)
  const ident = (di) => [
    0x00,
    0x10,
    0xa0,
    0x86,
    0x94,
    0x48,
    0x40,
    0x20,
    0x05,
    di,
    0x13,
    0x31,
    0x04,
    0x19,
    0x41,
    0xb7,
  ];
  const cases = {
    0x10: 7,
    0x20: 3,
    0x22: 3,
    0x23: 0,
    0x25: 5,
    0x30: 0,
    0x40: 8,
    0x42: 8,
    0x43: 0,
    0x45: 9,
    0x46: 9,
    0x50: 8,
    0x55: 9,
    0x56: 9,
    0x57: 0,
    0x80: 4,
    0x81: 4,
    0x85: 6,
    0xa0: 1,
    0xa3: 2,
    0xff: 0,
  };
  for (const [di, v] of Object.entries(cases))
    assert.strictEqual(e.scannerZkeVariant(ident(Number(di))), v, `DI ${di}`);
  const own = e.scannerEepromPlan(zke, null, ident(0x46));
  assert.deepStrictEqual(
    [own.variant, own.base, own.size, own.ds2],
    [9, 0x2800, 0x400, true]
  );
  assert.strictEqual(e.scannerEepromPlan(zke, null, ident(0x40)).base, 0x0d80);
  assert.strictEqual(e.scannerEepromPlan(zke, null, ident(0x85)).base, 0x3000);

  // the plan per variant (0x5DD798)
  assert.deepStrictEqual(
    [e.scannerEepromPlan(zke, 9).base, e.scannerEepromPlan(zke, 9).size],
    [0x2800, 0x400]
  );
  assert.strictEqual(e.scannerEepromPlan(zke, 8).base, 0x0d80);
  assert.strictEqual(
    e.scannerEepromPlan(zke, null, [...ident(0x30).slice(0, 14), 0x10, 0]).base,
    0x0d00
  );
  assert.strictEqual(
    e.scannerEepromPlan(zke, null, [...ident(0x30).slice(0, 14), 0x40, 0]).base,
    0x3000
  );
  assert.strictEqual(e.scannerEepromPlan({ name: 'IKE' }, null), null);

  // read: the reference's 64 telegrams, its image
  const sent = [];
  const image = Uint8Array.from(Buffer.from(fx.image, 'hex'));
  const readLink = {
    ds2: async (addr, pl) => {
      const t = [addr, pl.length + 3, ...pl];
      t.push(t.reduce((a, b) => a ^ b, 0));
      sent.push(hex(t));
      const a = fx.reads[hex(t)];
      if (!a) throw new Error('silent ' + hex(t));
      return parse(a);
    },
    sleep: async () => {},
  };
  const plan = e.scannerEepromPlan(zke, 9);
  const got = await e.scannerEepromRead(readLink, zke, plan);
  assert.strictEqual(sent.length, 64);
  assert.deepStrictEqual(sent, Object.keys(fx.reads));
  assert.deepStrictEqual(Buffer.from(got), Buffer.from(image));

  // write: one 07 per byte; A1 asked once more after 1.3 s, then on
  const mem = new Uint8Array(image);
  const writes = [];
  const sleeps = [];
  let busyOnce = true;
  const writeLink = {
    ds2: async (addr, pl) => {
      if (pl[0] === 0x07) {
        writes.push(pl);
        const at = ((pl[1] << 8) | pl[2]) - 0x2800;
        if (at === 4 && busyOnce) {
          busyOnce = false;
          return [0x00, 0x04, 0xa1, 0xa5];
        }
        mem[at] = pl[3];
        return [0x00, 0x04, 0xa0, 0xa4];
      }
      const at = ((pl[2] << 8) | pl[3]) - 0x2800;
      return [0x00, 0x14, 0xa0, ...mem.slice(at, at + 16), 0];
    },
    sleep: async (ms) => sleeps.push(ms),
  };
  const data = new Uint8Array(image);
  data[0x10] ^= 0xff;
  const out = await e.scannerEepromWrite(writeLink, zke, plan, data);
  assert.strictEqual(writes.length, 0x400 + 1);
  assert.deepStrictEqual(writes[0], [0x07, 0x28, 0x00, data[0]]);
  assert.deepStrictEqual(sleeps, [1300]);
  assert.deepStrictEqual(out.refused, []);
  assert.deepStrictEqual(out.differ, []);
  assert.strictEqual(mem[0x10], data[0x10]);
  // a stop mid-write or mid-read ends at the next byte
  {
    let n = 0;
    const stopLink = {
      ds2: async (addr, pl) => {
        if (pl[0] === 0x07) n++;
        return [0x00, 0x04, 0xa0, 0xa4];
      },
      sleep: async () => {},
    };
    await assert.rejects(
      () => e.scannerEepromWrite(stopLink, zke, plan, data, null, () => n >= 5),
      (err) => err.stopped === true && err.at === 5
    );
    assert.strictEqual(n, 5);
    let reads = 0;
    await assert.rejects(
      () =>
        e.scannerEepromRead(
          {
            ds2: async () => (
              reads++,
              [0, 0x14, 0xa0, ...new Array(16).fill(0), 0]
            ),
            sleep: async () => {},
          },
          zke,
          plan,
          null,
          () => reads >= 2
        ),
      (err) => err.stopped === true && err.at === 0x20
    );
  }

  // an answer with too few bytes is not data
  for (const short of [
    [0x00, 0x04, 0xa0, 0xa4],
    [0x00, 0x13, 0xa0, ...new Array(15).fill(0x55), 0],
    [0x00, 0x14, 0xa0, 0x55, 0],
  ]) {
    let n = 0;
    const link = {
      ds2: async () =>
        ++n === 3 ? short : [0, 0x14, 0xa0, ...new Array(16).fill(0x55), 0],
      sleep: async () => {},
    };
    await assert.rejects(
      () => e.scannerEepromRead(link, zke, plan),
      /2820 with too few bytes/
    );
  }

  // silence or a cable error mid-write ends it and gives the offset
  const wide = e.scannerEepromPlan(zke, 3);
  const bytes = e.scannerEepromPlan(zke, 8);
  const lcm = { name: 'LCM', address: 0xd0 };
  const lights = { lcm: true, variant: 1, base: 0x0d80, size: 0x280 };
  const same = (addr) => [addr, 0x24, 0xa0, ...new Array(32).fill(0x11), 0];
  for (const [what, m, p, at, readWord] of [
    ['byte by byte', zke, bytes, 5],
    ['16 bytes at a time', zke, wide, 0x50],
    ['light module', lcm, lights, 5, 0x4763],
  ])
    for (const dead of [
      () => null,
      () => {
        throw new Error('no answer from ECU (timeout)');
      },
    ]) {
      let n = 0;
      const link = {
        word: async (w, addr) => {
          if (w === readWord) return same(addr);
          n++;
          if (n === 2) return [addr, 0x04, 0xb0, 0];
          return n === 6 ? dead() : [addr, 0x04, 0xa0, 0];
        },
        sleep: async () => {},
      };
      await assert.rejects(
        () => e.scannerEepromWrite(link, m, p, new Uint8Array(p.size)),
        (err) => err.broke === true && err.at === at && err.refused === 1,
        what
      );
      assert.strictEqual(n, 6, `${what}: nothing is sent after the silence`);
    }
  {
    let n = 0;
    const link = {
      ds2: async () => {
        if (++n === 6) throw new Error('no answer from ECU (timeout)');
        return [0, 4, 0xa0, 0];
      },
      sleep: async () => {},
    };
    await assert.rejects(
      () => e.scannerEepromWrite(link, zke, plan, data),
      (err) => err.broke && err.at === 5 && /timeout/.test(err.message)
    );
    assert.strictEqual(n, 6);
  }
  // every byte sent, but no read back
  {
    const link = {
      ds2: async (addr, pl) => (pl[0] === 0x07 ? [0, 4, 0xa0, 0] : null),
      sleep: async () => {},
    };
    await assert.rejects(
      () => e.scannerEepromWrite(link, zke, plan, data),
      (err) => err.unread === true && err.at === undefined
    );
  }

  // the PA Soft link: a refusal is an answer, silence and noise are not
  {
    const proc = require('../../app/renderer/screens/scanner/scanner-proc.js');
    const answers = {
      refused: { status: 'error', reply: Uint8Array.of(0, 4, 0xb0, 0xb4) },
      silent: { status: 'error', reply: new Uint8Array(0) },
      cut: { status: 'error', reply: Uint8Array.of(0, 4, 0xb0) },
      noise: { status: 'error', reply: Uint8Array.of(0, 4, 0xb0, 0xb5) },
      noEcho: { status: 'error', reply: null },
    };
    for (const [what, r] of Object.entries(answers)) {
      const link = proc.scannerPasoftLink({
        run: (fn) => fn({ transfer: async () => r }),
      });
      const want = what === 'refused' ? [0, 4, 0xb0, 0xb4] : null;
      assert.deepStrictEqual(await link.word(0xa394, 0, [1, 2, 3]), want, what);
      assert.deepStrictEqual(await link.ds2(0, [0x07, 1, 2, 3]), want, what);
    }
  }

  // the unit is identified again and must be the scanned one
  {
    const asked = [];
    const link = (answer) => ({
      ds2: async (addr, pl) => {
        asked.push([addr, ...pl]);
        return answer();
      },
    });
    const raw = ident(0x46);
    // the checksum is not part of the identity
    await e.scannerEepromSameUnit(
      link(() => [...raw.slice(0, 15), 0]),
      zke,
      raw
    );
    assert.deepStrictEqual(asked, [[0x00, 0x00]]);
    const other = (at) => raw.map((b, i) => (i === at ? b ^ 1 : b));
    for (const at of [2, 3, 7, 9, 14])
      await assert.rejects(
        () =>
          e.scannerEepromSameUnit(
            link(() => other(at)),
            zke,
            raw
          ),
        /not the ZKE that was scanned/
      );
    await assert.rejects(
      () =>
        e.scannerEepromSameUnit(
          link(() => raw),
          zke,
          null
        ),
      /not the ZKE/
    );
    await assert.rejects(
      () =>
        e.scannerEepromSameUnit(
          link(() => null),
          zke,
          raw
        ),
      /did not answer/
    );
    await assert.rejects(
      () =>
        e.scannerEepromSameUnit(
          link(() => {
            throw new Error('timeout');
          }),
          zke,
          raw
        ),
      /did not answer.*timeout.*Nothing was written/
    );
  }

  // the editor's Find: hex pairs or text, first match at or after a place
  assert.deepStrictEqual(e.scannerHexQuery('4e 4A'), [0x4e, 0x4a]);
  assert.deepStrictEqual(e.scannerHexQuery('4E4a'), [0x4e, 0x4a]);
  assert.deepStrictEqual(e.scannerHexQuery('ZKE'), [0x5a, 0x4b, 0x45]);
  {
    const hay = Uint8Array.from([1, 2, 3, 1, 2, 3, 4]);
    assert.strictEqual(e.scannerHexFind(hay, [1, 2, 3]), 0);
    assert.strictEqual(e.scannerHexFind(hay, [1, 2, 3], 1), 3);
    assert.strictEqual(e.scannerHexFind(hay, [3, 4]), 5);
    assert.strictEqual(e.scannerHexFind(hay, [4, 5]), -1);
    assert.strictEqual(e.scannerHexFind(hay, []), -1);
  }

  await assert.rejects(() =>
    e.scannerEepromWrite(writeLink, zke, plan, new Uint8Array(10))
  );

  console.log('ALL PASS (EEPROM read = capture, write + read back, breaks)');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
