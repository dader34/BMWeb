#!/usr/bin/env node
// Checks the Scanner's Bluetooth settings commands against a model hands-free unit.
const assert = require('assert');
global.scannerWordLink =
  require('../../app/renderer/screens/scanner/scanner-reads.js').scannerWordLink;
const bt = require('../../app/renderer/screens/scanner/scanner-bluetooth.js');
const { scannerPackOrSkip } = require('./scanner_pack.js');

const tel = { name: 'TEL', address: 0xc8 };
// a whole answer: address, length (checksum included), status, data, checksum
const ok = (addr, ...data) => [addr, data.length + 4, 0xa0, ...data, 0x00];

/** A unit that keeps what it is sent. */
function unit() {
  const state = {
    name: 'BMW 12345',
    passkey: [0x12, 0x34, 0xff, 0xff],
    mode: 1,
    paired: 2,
    pairing: false,
  };
  const sent = [];
  const sleeps = [];
  const link = {
    sleep: async (ms) => sleeps.push(ms),
    word: async (w, addr, pl) => {
      sent.push([w, ...pl]);
      if (w === 0x3acf)
        return ok(addr, 0x03, ...Buffer.from(state.name, 'latin1'));
      if (w === 0x26e3) {
        assert.strictEqual(pl.length, 21);
        assert.strictEqual(pl[0], 3);
        const end = pl.indexOf(0, 1);
        state.name = Buffer.from(pl.slice(1, end)).toString('latin1');
        return ok(addr);
      }
      if (w === 0xa4e3) {
        if (pl[0] === 0x86) return ok(addr, 0x86, ...state.passkey);
        if (pl[0] === 0x88) return ok(addr, 0x88, state.mode);
        if (pl[0] === 0xb2)
          return ok(addr, 0xb2, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11);
      }
      if (w === 0x9259) {
        if (pl[0] === 0x86) state.passkey = pl.slice(1);
        else if (pl[0] === 0x88) state.mode = pl[1];
        else if (pl[0] === 0x81) {
          state.passkey = [0x00, 0x00, 0xff, 0xff];
          state.paired = 0;
        } else if (pl[0] === 0x84) state.pairing = true;
        return ok(addr);
      }
      return null;
    },
  };
  return { link, state, sent, sleeps };
}

(async () => {
  // only the unit with diagnostic index 15 has this window
  assert.strictEqual(bt.scannerBtSupported({ id: { di: '15' } }), true);
  assert.strictEqual(bt.scannerBtSupported({ id: { di: '10' } }), false);
  assert.strictEqual(bt.scannerBtSupported({ id: null }), false);
  assert.strictEqual(bt.scannerBtSupported(undefined), false);

  // everything the window shows, and what was asked for it
  {
    const u = unit();
    assert.deepStrictEqual(await bt.scannerBtInfo(u.link, tel), {
      name: 'BMW 12345',
      passkey: '1234',
      mode: 'ON',
      address: '11-22-33-44-55-66',
    });
    assert.deepStrictEqual(u.sent, [
      [0x3acf],
      [0xa4e3, 0x86],
      [0xa4e3, 0x88],
      [0xa4e3, 0xb2],
    ]);
  }

  // a silent or refusing unit shows dashes
  for (const answer of [null, [0xc8, 0x04, 0xa1, 0x00]]) {
    const link = { sleep: async () => {}, word: async () => answer };
    assert.deepStrictEqual(await bt.scannerBtInfo(link, tel), {
      name: '-',
      passkey: '-',
      mode: '-',
      address: '-',
    });
  }
  // answers too short to hold a value
  {
    const link = {
      sleep: async () => {},
      word: async (w, addr, pl) =>
        pl[0] === 0x88 ? [addr, 0x05, 0xa0, 0x88, 0x01] : [addr, 0x04, 0xa0, 0],
    };
    const info = await bt.scannerBtInfo(link, tel);
    assert.deepStrictEqual(
      [info.name, info.passkey, info.mode],
      ['-', '-', '-']
    );
  }
  // an odd passkey ends at its F; mode 0 is OFF
  {
    const u = unit();
    u.state.passkey = [0x12, 0x3f, 0xff, 0xff];
    u.state.mode = 0;
    assert.strictEqual(await bt.scannerBtPasskey(u.link, tel), '123');
    assert.strictEqual(await bt.scannerBtMode(u.link, tel), 'OFF');
  }

  // name: 21 bytes, 3 then the text, zero filled; read back after 200 ms
  {
    const u = unit();
    assert.strictEqual(
      await bt.scannerBtWriteName(u.link, tel, 'My car'),
      'My car'
    );
    assert.deepStrictEqual(u.sent[0], [
      0x26e3,
      3,
      ...Buffer.from('My car'),
      ...new Array(14).fill(0),
    ]);
    assert.deepStrictEqual(u.sent[1], [0x3acf]);
    assert.deepStrictEqual(u.sleeps, [200]);
    const longest = 'x'.repeat(19);
    assert.strictEqual(
      await bt.scannerBtWriteName(u.link, tel, longest),
      longest
    );
    await assert.rejects(() =>
      bt.scannerBtWriteName(u.link, tel, 'x'.repeat(20))
    );
  }

  // passkey: two digits a byte, F after an odd count, FF fill
  {
    const u = unit();
    assert.strictEqual(
      await bt.scannerBtWritePasskey(u.link, tel, '0000'),
      '0000'
    );
    assert.deepStrictEqual(u.sent[0], [0x9259, 0x86, 0x00, 0x00, 0xff, 0xff]);
    assert.deepStrictEqual(u.sent[1], [0xa4e3, 0x86]);
    assert.strictEqual(
      await bt.scannerBtWritePasskey(u.link, tel, '12345'),
      '12345'
    );
    assert.deepStrictEqual(u.sent[2], [0x9259, 0x86, 0x12, 0x34, 0x5f, 0xff]);
    assert.strictEqual(
      await bt.scannerBtWritePasskey(u.link, tel, '12345678'),
      '12345678'
    );
    assert.deepStrictEqual(u.sent[4], [0x9259, 0x86, 0x12, 0x34, 0x56, 0x78]);
    const before = u.sent.length;
    await assert.rejects(
      () => bt.scannerBtWritePasskey(u.link, tel, '12a4'),
      /only digits/
    );
    await assert.rejects(() =>
      bt.scannerBtWritePasskey(u.link, tel, '123456789')
    );
    assert.strictEqual(u.sent.length, before);
  }

  // mode, reset and pairing
  {
    const u = unit();
    assert.strictEqual(await bt.scannerBtSetMode(u.link, tel, false), 'OFF');
    assert.deepStrictEqual(u.sent.slice(0, 2), [
      [0x9259, 0x88, 0],
      [0xa4e3, 0x88],
    ]);
    assert.strictEqual(await bt.scannerBtSetMode(u.link, tel, true), 'ON');
    assert.deepStrictEqual(u.sent[2], [0x9259, 0x88, 1]);
    assert.strictEqual(await bt.scannerBtReset(u.link, tel), '0000');
    assert.deepStrictEqual(u.sent[4], [0x9259, 0x81]);
    assert.strictEqual(u.state.paired, 0);
    await bt.scannerBtPair(u.link, tel);
    assert.deepStrictEqual(u.sent[u.sent.length - 1], [0x9259, 0x84]);
    assert.strictEqual(u.state.pairing, true);
    assert.ok(u.sleeps.every((ms) => ms === 200));
  }

  // without the cable's command words nothing is sent
  await assert.rejects(
    () => bt.scannerBtInfo({ sleep: async () => {} }, tel),
    (e) => e.unsupported === true
  );

  // the older telephone unit: text values, status, device count, address, IMEI
  {
    const state = { name: 'Everest', passkey: '0000', mode: 0, devices: 2 };
    const sent = [];
    const text = (addr, t) => ok(addr, ...Buffer.from(t, 'latin1'));
    const link = {
      sleep: async () => {},
      word: async (w, addr, pl) => {
        sent.push([w, ...pl]);
        if (w === 0xc4d3) return text(addr, state.name);
        if (w === 0xa269) return text(addr, state.passkey);
        if (w === 0x6890) return ok(addr, 0x00, state.mode);
        if (w === 0x3890) return ok(addr, 0x02);
        if (w === 0xe261)
          return ok(
            addr,
            0x00,
            0x00,
            ...new Array(6 * state.devices).fill(0x11)
          );
        if (w === 0xd130) return ok(addr, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66);
        if (w === 0xd124) return text(addr, '351234567890123');
        if (w === 0x2ee1) {
          const v = Buffer.from(pl.slice(1)).toString('latin1');
          if (pl[0] === 0x13) state.name = v;
          if (pl[0] === 0x11) state.passkey = v;
        }
        if (w === 0xa364) state.mode = 1;
        if (w === 0x46d9) state.mode = 0;
        if (w === 0xf120) state.devices = 0;
        return ok(addr);
      },
    };
    assert.deepStrictEqual(await bt.scannerBtBaseInfo(link, tel), {
      name: 'Everest',
      passkey: '0000',
      mode: 'OFF',
      pairing: 'Waiting',
      devices: '2',
      address: '11-22-33-44-55-66',
      imei: '351234567890123',
    });
    assert.deepStrictEqual(sent, [
      [0xc4d3],
      [0xa269],
      [0x6890],
      [0x3890],
      [0xe261],
      [0xd130],
      [0xd124],
    ]);
    sent.length = 0;
    assert.strictEqual(
      await bt.scannerBtBaseWrite(link, tel, 'name', 'My phone'),
      'My phone'
    );
    assert.deepStrictEqual(sent[0], [0x2ee1, 0x13, ...Buffer.from('My phone')]);
    sent.length = 0;
    assert.strictEqual(
      await bt.scannerBtBaseWrite(link, tel, 'passkey', '4711'),
      '4711'
    );
    assert.deepStrictEqual(sent[0], [0x2ee1, 0x11, 0x34, 0x37, 0x31, 0x31]);
    await assert.rejects(
      () => bt.scannerBtBaseWrite(link, tel, 'passkey', '47a1'),
      /only digits/
    );
    await assert.rejects(() =>
      bt.scannerBtBaseWrite(link, tel, 'passkey', '1'.repeat(17))
    );
    await assert.rejects(() =>
      bt.scannerBtBaseWrite(link, tel, 'name', 'x'.repeat(19))
    );
    sent.length = 0;
    assert.strictEqual(
      (await bt.scannerBtBaseCommand(link, tel, 'on')).mode,
      'ON'
    );
    assert.deepStrictEqual(sent[0], [0xa364]);
    assert.strictEqual(
      (await bt.scannerBtBaseCommand(link, tel, 'off')).mode,
      'OFF'
    );
    assert.strictEqual(
      (await bt.scannerBtBaseCommand(link, tel, 'reset')).devices,
      '0'
    );
    sent.length = 0;
    await bt.scannerBtBaseCommand(link, tel, 'pair');
    assert.deepStrictEqual(sent[0], [0xe249]);
    // a silent unit shows dashes
    const silent = { sleep: async () => {}, word: async () => null };
    assert.deepStrictEqual(
      Object.values(await bt.scannerBtBaseInfo(silent, tel)),
      new Array(7).fill('-')
    );
    // status bytes
    for (const [b, t] of [
      [0, 'Success'],
      [1, 'Failure'],
      [2, 'Waiting'],
      [9, 'Unknown'],
    ]) {
      const l = {
        sleep: async () => {},
        word: async (w, addr) => (w === 0x3890 ? ok(addr, b) : null),
      };
      assert.strictEqual((await bt.scannerBtBaseInfo(l, tel)).pairing, t);
    }
  }

  // the form has every control the window uses
  const pack = scannerPackOrSkip('scanner bluetooth form');
  const names = new Set();
  const walk = (n) => {
    names.add(n.n);
    for (const k of n.k || []) walk(k);
  };
  walk(pack.forms.TForm12BTULF);
  for (const n of [
    'P_BT_Name',
    'P_BT_Pass',
    'P_BT_Mode',
    'P_BT_Addr',
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => `Button${i}`),
  ])
    assert.ok(names.has(n), `TForm12BTULF.${n}`);

  names.clear();
  walk(pack.forms.TForm12BT);
  for (const n of [
    'P_BT_Name',
    'P_BT_Pass',
    'P_BT_Mode',
    'P_BT_PairStat',
    'P_BT_Devices',
    'P_BT_Addr',
    'P_IMEI',
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => `Button${i}`),
  ])
    assert.ok(names.has(n), `TForm12BT.${n}`);

  console.log(
    'ALL PASS (Bluetooth settings, both units: read, name, passkey, mode, reset, pairing)'
  );
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
