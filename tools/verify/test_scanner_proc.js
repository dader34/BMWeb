#!/usr/bin/env node
// Checks the Scanner's fault and Clear DTC procedures send the captured telegrams in order.
const assert = require('assert');
const d = require('../../app/renderer/screens/scanner/scanner-data.js');
const p = require('../../app/renderer/screens/scanner/scanner-proc.js');

const mod = (n) => d.SCANNER_MODULES.find((m) => m.name === n);
const h = (s) => s.split(' ').map((x) => parseInt(x, 16));

/** A link that answers from a script and records what was sent. */
function scripted(answers) {
  const sent = [];
  const slept = [];
  const next = (kind, addr, payload) => {
    const key = `${kind} ${addr.toString(16)} ${payload.map((b) => b.toString(16).padStart(2, '0')).join(' ')}`;
    sent.push(key);
    const a = answers[key];
    if (Array.isArray(a)) return a.length > 1 ? a.shift() : a[0];
    if (a === undefined) throw new Error('silent: ' + key);
    return a;
  };
  return {
    sent,
    slept,
    link: {
      ds2: async (addr, pl) => h(next('ds2', addr, pl)),
      kwp: async (addr, pl) => h(next('kwp', addr, pl)),
      sleep: async (ms) => slept.push(ms),
    },
  };
}

const ok = async (name, fn) => {
  await fn();
  console.log('  ok   ' + name);
};

(async () => {
  await ok('IKE: ident, count 04 00 -> 5, clear 05, then 2 s', async () => {
    const s = scripted({
      'ds2 80 00': '80 10 a0 86 93 32 38 10 32 09 14 33 04 08 33 38',
      'ds2 80 04 00': '80 05 a0 05 20',
      'ds2 80 05': '80 04 a0 24',
    });
    const c = await p.scannerReadCounts(s.link, mod('IKE'), {
      kwp: false,
      raw: null,
    });
    assert.deepStrictEqual(c, { errors: 5, shadow: null });
    const r = await p.scannerClearProc(s.link, mod('IKE'), {
      kwp: false,
      raw: null,
    });
    assert.ok(r.ok);
    assert.deepStrictEqual(s.sent, ['ds2 80 00', 'ds2 80 04 00', 'ds2 80 05']);
    assert.deepStrictEqual(s.slept, [2000]);
  });

  await ok(
    'SHD: the bare 04 count read first, then the shadow memory',
    async () => {
      const s = scripted({
        'ds2 8 00': '08 05 a0 00 00',
        'ds2 8 04': '08 0f a0 00 00 00 00 00 00 00 00 00 00 00 a7',
        'ds2 8 14 00': '08 05 a0 02 00',
      });
      const c = await p.scannerReadCounts(s.link, mod('SHD'), {
        kwp: false,
        raw: null,
      });
      assert.deepStrictEqual(c, { errors: 0, shadow: 2 });
      assert.deepStrictEqual(s.sent, [
        'ds2 8 00',
        'ds2 8 04',
        'ds2 8 14',
        'ds2 8 14 00',
      ]);
    }
  );

  await ok('EGS: 05 then 9E, 3 s + 2 s', async () => {
    const s = scripted({
      'ds2 32 05': '32 04 a0 96',
      'ds2 32 9e': '32 04 a0 96',
    });
    await p.scannerClearProc(s.link, mod('EGS'), { kwp: false, raw: null });
    assert.deepStrictEqual(s.sent, ['ds2 32 05', 'ds2 32 9e']);
    assert.deepStrictEqual(s.slept, [3000, 2000]);
  });

  await ok('A/C: 05 then 9F', async () => {
    const s = scripted({
      'ds2 5b 05': '5b 04 a0 ff',
      'ds2 5b 9f': '5b 04 a0 ff',
    });
    await p.scannerClearProc(s.link, mod('A/C'), { kwp: false, raw: null });
    assert.deepStrictEqual(s.sent, ['ds2 5b 05', 'ds2 5b 9f']);
  });

  await ok(
    'LCM: 05 01 .. 05 0C by default, 8 blocks for algorithm 7',
    async () => {
      const ans = {};
      for (let b = 1; b <= 12; b++)
        ans[`ds2 d0 05 ${b.toString(16).padStart(2, '0')}`] = 'd0 04 a0 74';
      let s = scripted(ans);
      const r = await p.scannerClearProc(s.link, mod('LCM'), {
        kwp: false,
        raw: null,
      });
      assert.ok(r.ok);
      assert.strictEqual(s.sent.length, 12);
      assert.strictEqual(s.sent[11], 'ds2 d0 05 0c');
      assert.deepStrictEqual(s.slept, [...Array(12).fill(300), 2000]);
      s = scripted(ans);
      await p.scannerClearProc(s.link, mod('LCM'), { kwp: false, alg: 7 });
      assert.strictEqual(s.sent.length, 8);
    }
  );

  await ok(
    'ZKE: count, shadow 14 00, clear 05 00 00 for algorithm 2',
    async () => {
      const s = scripted({
        'ds2 0 04 00': '00 09 a0 01 00 00 50 1c e4',
        'ds2 0 14 00': '00 0b a0 03 90 28 9e 01 9a 01 14',
        'ds2 0 05 00 00': '00 04 a0 a4',
      });
      const c = await p.scannerReadCounts(s.link, mod('ZKE'), {
        kwp: false,
        raw: null,
      });
      assert.deepStrictEqual(c, { errors: 1, shadow: 3 });
      assert.deepStrictEqual(s.sent, [
        'ds2 0 00',
        'ds2 0 04 00',
        'ds2 0 14 00',
      ]);
      await p.scannerClearProc(s.link, mod('ZKE'), { kwp: false, alg: 2 });
      assert.strictEqual(s.sent[3], 'ds2 0 05 00 00');
      assert.strictEqual(s.sent.length, 4);
    }
  );

  await ok(
    'SRS: refused 05 is retried with an ident between, then 3 s',
    async () => {
      const s = scripted({
        'ds2 a4 05': ['a4 04 a2 00', 'a4 04 a2 00', 'a4 04 a0 00'],
        'ds2 a4 00': 'a4 10 a0 86 93 32 38 10 32 09 14 33 04 08 33 38',
      });
      const r = await p.scannerClearProc(s.link, mod('SRS'), {
        kwp: false,
        raw: null,
      });
      assert.ok(r.ok);
      assert.deepStrictEqual(s.sent, [
        'ds2 a4 05',
        'ds2 a4 00',
        'ds2 a4 05',
        'ds2 a4 00',
        'ds2 a4 05',
      ]);
      assert.deepStrictEqual(s.slept, [0, 0, 50, 50, 3000, 2000]);
    }
  );

  await ok(
    'DME (KWP): count 18 02 FF FF, clear 14 FF FF, then 2 s',
    async () => {
      const s = scripted({
        'kwp 12 18 02 ff ff': 'b8 f1 12 08 58 02 29 9a e8 27 c3 41 f7',
        'kwp 12 14 ff ff': 'b8 f1 12 03 54 ff ff 0c',
      });
      const c = await p.scannerReadCounts(s.link, mod('DME'), {
        kwp: true,
        raw: null,
      });
      assert.deepStrictEqual(c, { errors: 2, shadow: null });
      const r = await p.scannerClearProc(s.link, mod('DME'), {
        kwp: true,
        raw: null,
      });
      assert.ok(r.ok);
      assert.deepStrictEqual(s.slept, [2000]);
    }
  );

  await ok('ABS (KWP at 0x29): 14 FF FF refused -> 14 00 00', async () => {
    assert.strictEqual(p.scannerKwpAddress(mod('ABS')), 0x29);
    assert.strictEqual(p.scannerKwpAddress(mod('EGS')), 0x18);
    const s = scripted({
      'kwp 29 14 ff ff': 'b8 f1 29 03 7f 14 22 2a',
      'kwp 29 14 00 00': 'b8 f1 29 03 7f 14 22 2a',
    });
    const r = await p.scannerClearProc(s.link, mod('ABS'), {
      kwp: true,
      raw: null,
    });
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(s.sent, ['kwp 29 14 ff ff', 'kwp 29 14 00 00']);
  });

  await ok(
    'a word with no K+DCAN telegram is skipped and noted, the rest go out',
    async () => {
      const s = scripted({
        'ds2 66 05': '66 04 b0 00',
        'ds2 66 05 00 00': '66 04 a0 00',
      });
      const r = await p.scannerClearProc(s.link, mod('AHL'), { kwp: false });
      assert.ok(!r.ok);
      assert.deepStrictEqual(s.sent, [
        'ds2 66 05 00',
        'ds2 66 05 01',
        'ds2 66 05 89',
        'ds2 66 05 8a',
      ]);
      const h = scripted({});
      const u = await p.scannerClearProc(h.link, mod('SHD'), {
        kwp: false,
        alg: 3,
      });
      assert.deepStrictEqual(
        u.sent.filter((t) => /no K\+DCAN telegram, skipped/.test(t)),
        ['word 2494: no K+DCAN telegram, skipped']
      );
      const g = scripted({
        'ds2 80 05': '80 04 b0 00',
        'ds2 80 05 00 00': '80 04 a0 00',
      });
      const q = await p.scannerClearProc(g.link, mod('IKE'), { kwp: false });
      assert.ok(q.ok);
      assert.deepStrictEqual(g.sent, [
        'ds2 80 05',
        'ds2 80 05 00',
        'ds2 80 05 01',
        'ds2 80 05 00 00',
      ]);
      assert.strictEqual(q.sent.length, 4);
    }
  );

  await ok(
    'on the PA Soft cable the clear sends the words themselves',
    async () => {
      const words = [];
      const link = {
        word: async (w, addr, pl, mode) => {
          words.push([w, addr, pl, mode]);
          return [addr, 4, 0xa0, 0];
        },
        sleep: async () => {},
      };
      await p.scannerClearProc(link, mod('AHL'), { kwp: false });
      assert.deepStrictEqual(
        words.map((w) => w[0]),
        [0x8dc7, 0x46b3, 0xa351, 0x8d67]
      );
    }
  );

  await ok(
    'every recorded count read matches the reference program',
    async () => {
      const cases = require('./fixtures/scanner-counts.json');
      for (const c of cases) {
        const ans = JSON.parse(JSON.stringify(c.answers));
        const out = [];
        const send = async (w, pl = [], mode = 2) => {
          out.push([mode, c.addr, w, pl]);
          const k = `${w}:${c.addr}:${pl.map((x) => x.toString(16)).join(',')}`;
          const a = (pl.length && ans[k]) || ans[`${w}:${c.addr}`];
          if (!a) return null;
          return a.length > 1 ? a.shift() : a[0];
        };
        const m = { name: c.name, address: c.addr, flags: c.flags };
        const r = await p.scannerCountWords(
          send,
          m,
          {
            kwp: !!(c.flags & 0x40),
            alg: c.alg,
            flags: c.flags,
            di: c.di,
            addr: c.addr,
          },
          async () => out.push(['srsunlock'])
        );
        const what = `${c.name} alg ${c.alg} flags ${c.flags}`;
        assert.deepStrictEqual(
          out,
          c.sends.filter((x) => x[0] !== 'list'),
          what
        );
        assert.deepStrictEqual(
          r.lists,
          c.sends.filter((x) => x[0] === 'list').map((x) => [x[1], x[2]]),
          what
        );
        assert.deepStrictEqual(
          [r.errors, r.shadow, r.flags],
          [c.errors, c.shadow, c.flagsAfter],
          what
        );
      }
      console.log(`       (${cases.length} recorded count reads)`);
    }
  );

  await ok('every recorded clear matches the reference program', async () => {
    const cases = require('./fixtures/scanner-clear.json');
    for (const c of cases) {
      const ans = JSON.parse(JSON.stringify(c.answers));
      const out = [];
      const send = async (w, pl = [], mode = 2) => {
        out.push([mode, c.addr, w, pl]);
        const a = ans[`${w}:${c.addr}`];
        if (!a) return null;
        return a.length > 1 ? a.shift() : a[0];
      };
      const sleep = async (ms) => out.push(['sleep', ms]);
      const m = { name: c.name, address: c.addr, flags: c.flags };
      await p.scannerClearWords(send, sleep, m, {
        kwp: !!(c.flags & 0x40),
        alg: c.alg,
        shadow: c.shadow,
        addr: c.addr,
      });
      assert.deepStrictEqual(
        out,
        c.sends,
        `${c.name} alg ${c.alg} flags ${c.flags}`
      );
    }
    console.log(`       (${cases.length} recorded clears)`);
  });

  await ok(
    'every word in the table maps back to a word that sends the same telegram',
    async () => {
      const words =
        require('../../app/renderer/screens/scanner/scanner-words.js').SCANNER_WORD_TELEGRAM;
      const fill = [
        0x3c, 0x5a, 0x69, 0x96, 0xa5, 0xc3, 0x0f, 0xf0, 0x12, 0x34, 0x56, 0x78,
        0x9a, 0xbc, 0xde,
      ];
      for (const w of Object.keys(words).map(Number)) {
        const t = p.scannerWordTelegram(w, fill);
        assert.ok(t, w.toString(16));
        const back = p.scannerPasoftWord(t.kind, t.pl);
        assert.ok(back, w.toString(16));
        assert.deepStrictEqual(
          p.scannerWordTelegram(back.word, back.payload),
          t,
          w.toString(16)
        );
      }
      // a whole-payload word carries any length but never none
      assert.deepStrictEqual(
        p.scannerWordTelegram(0x26e3, [1, 2, 3]).pl,
        [9, 1, 2, 3]
      );
      assert.strictEqual(p.scannerWordTelegram(0x26e3, []), null);
      // the EWS data block write too: the block number, then its 16 bytes
      assert.deepStrictEqual(
        p.scannerWordTelegram(0xefba, [1, ...Array(16).fill(0x55)]).pl,
        [0x6a, 1, ...Array(16).fill(0x55)]
      );
      // the EEPROM write goes out as the program composed it
      assert.deepStrictEqual(
        p.scannerWordTelegram(0xd350, [3, 0, 0, 0, 4, 0x8f, 0x38]).pl,
        [7, 3, 0, 0, 0, 4, 0x8f, 0x38]
      );
      assert.deepStrictEqual(p.scannerPasoftWord('ds2', [0x54, 7, 8]), {
        word: 0x9658,
        payload: [7, 8],
        mode: 2,
      });
      // a short payload never fills the cable's other slots with a guess
      assert.strictEqual(p.scannerWordTelegram(0x4769, [0, 1]), null);
      assert.deepStrictEqual(
        p.scannerWordTelegram(0x4769, [0, 0x12, 0x20]).pl,
        [6, 8, 0, 0, 0x12, 0x20]
      );
    }
  );

  await ok(
    'the K+DCAN link frames DS2 and KWP2000* like the adapter did',
    async () => {
      const out = [];
      const link = p.scannerProcLink(
        async (o, comm) => {
          out.push([
            o.map((b) => b.toString(16).padStart(2, '0')).join(' '),
            comm.concept,
          ]);
          return [];
        },
        (fn) => fn()
      );
      await link.ds2(0x80, [0x04, 0x00]);
      await link.kwp(0x12, [0x14, 0xff, 0xff]);
      // the checksum is the bus's to add, as for every telegram
      assert.deepStrictEqual(out, [
        ['80 05 04 00', 6],
        ['b8 12 f1 03 14 ff ff', 0x10d],
      ]);
    }
  );

  // every telegram sent has a captured adapter word
  {
    const rows = [
      ['ds2', '00', 0x46f1, ''],
      ['ds2', '02 02', 0xc6e1, ''],
      ['ds2', '02 01', 0x8de3, ''],
      ['ds2', '02 00', 0xa370, ''],
      ['ds2', '06 03 00 00 c2 10', 0xc563, '00 c2 10'],
      ['ds2', '15 00', 0x79de, '00'],
      ['ds2', '04 00', 0xc731, '00'],
      ['ds2', '04', 0xe350, ''],
      ['ds2', '14 00', 0x9e56, '00'],
      ['ds2', '0e', 0x71a0, ''],
      ['ds2', '05', 0x1bcf, ''],
      ['ds2', '9e', 0xe245, ''],
      ['ds2', '9f', 0x4ed1, ''],
      ['ds2', '05 01', 0xe390, '01'],
      ['ds2', '05 00 00', 0xc6a3, ''],
      ['ds2', '90 ff ff', 0x44db, ''],
      ['ds2', '95 33 04 08 33', 0xc751, '33 04 08 33'],
      ['ds2', '06 10 28 00 00', 0x514c, '28 00 00'],
      ['ds2', '07 28 04 4c', 0xa394, '28 04 4c'],
      ['kwp', '1a 80', 0x06f3, ''],
      ['kwp', '18 02 ff ff', 0xc358, ''],
      ['kwp', '17 29 9a', 0x4ee3, '29 9a'],
      ['kwp', '14 ff ff', 0x41ac, ''],
      ['kwp', '14 00 00', 0xc370, ''],
    ];
    const bytes = (h) => (h ? h.split(' ').map((x) => parseInt(x, 16)) : []);
    for (const [kind, tg, word, pl] of rows) {
      const w = p.scannerPasoftWord(kind, bytes(tg));
      assert.ok(w, `${kind} ${tg}`);
      assert.strictEqual(w.word, word, `${kind} ${tg}`);
      assert.deepStrictEqual(w.payload, bytes(pl), `${kind} ${tg}`);
      assert.strictEqual(w.mode, kind === 'kwp' ? 3 : 2);
    }
    assert.strictEqual(p.scannerPasoftWord('ds2', [0xfe, 0xfe]), null);
    assert.strictEqual(p.scannerPasoftWord('kwp', [0xfe, 0xfe]), null);

    // no cable-side retry; an unknown telegram is refused by name
    const sent = [];
    const cable = {
      run: (fn) =>
        fn({
          transfer: async (word, addr, payload, mode, opts) => {
            sent.push([word, addr, payload, mode, opts.retries]);
            return word === 0x1bcf
              ? { status: 'busy', reply: Uint8Array.from([addr, 4, 0xa1, 0]) }
              : { status: 'ok', reply: Uint8Array.from([addr, 5, 0xa0, 3, 0]) };
          },
        }),
    };
    const link = p.scannerPasoftLink(cable);
    assert.deepStrictEqual(
      await link.ds2(0x80, [0x04, 0x00]),
      [0x80, 5, 0xa0, 3, 0]
    );
    assert.deepStrictEqual(sent[0], [0xc731, 0x80, [0x00], 2, 0]);
    assert.strictEqual((await link.ds2(0x80, [0x05]))[2], 0xa1);
    await assert.rejects(
      () => link.ds2(0x80, [0xfe, 0xfe]),
      (e) =>
        e.unsupported === true &&
        /not supported on the BMW Scanner cable/.test(e.message)
    );
  }

  console.log('ALL PASS');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
