// Holds MS43 boot mode to its handshake, to park's single word, and to writing nothing it should refuse.
const {
  ms43BootMode,
} = require('../../app/renderer/core/flash/ms43-boot-mode.js');
const { ms43Fast } = require('../../app/renderer/core/flash/ms43-fast.js');
const {
  ms43BootModeBlob,
} = require('../../app/renderer/core/generated/ms43-boot-mode-blob.js');
const {
  ms43BootFlashBlob: flashBlob,
} = require('../../app/renderer/core/generated/ms43-boot-flash-blob.js');
const assert = require('assert');

/** A processor in boot mode behind an echoing cable. */
function fakeBus(id, monitor = ms43BootModeBlob.monitor) {
  const out = [];
  const sent = [];
  const mem = new Map();
  let stage = 0;
  let need = 32 + monitor.length / 2;
  let cmd = [];
  const pokes = [];
  const feed = (b) => {
    out.push(b);
    if (stage === 0) {
      out.push(id);
      stage = 1;
    } else if (stage === 1) {
      if (--need === 0) {
        out.push(0x4d);
        stage = 2;
      }
    } else {
      cmd.push(b);
      if (cmd[0] === 0x52 && cmd.length === 5) {
        const a = (cmd[1] << 16) | cmd[2] | (cmd[3] << 8);
        for (let i = 0; i < cmd[4]; i++) out.push(mem.get(a + i) ?? 0xff);
        cmd = [];
      } else if (cmd[0] === 0x57 && cmd.length === 6) {
        pokes.push([
          (cmd[1] << 16) | cmd[2] | (cmd[3] << 8),
          cmd[4] | (cmd[5] << 8),
        ]);
        out.push(0xa5);
        cmd = [];
      }
    }
  };
  return {
    pokes,
    sent,
    modes: [],
    mem,
    reopen: async function (m) {
      this.modes.push(m.parity);
    },
    writer: {
      write: async (u) => {
        sent.push(...u);
        for (const b of u) feed(b);
      },
    },
    readSome: async () => ({ value: out.splice(0), done: false }),
  };
}

(async () => {
  let n = 0;
  const enter = async (b) => {
    const s = ms43BootMode.session(b, () => {});
    try {
      await s.open();
      await s.enter(ms43BootModeBlob);
    } finally {
      await s.leave();
    }
  };
  const bus = fakeBus(0xc5);
  await enter(bus);
  assert.strictEqual(bus.sent[0], 0x00);
  assert.deepStrictEqual(bus.modes, ['none', 'even']);
  assert.strictEqual(bus.pokes.length, 0);
  n++;
  const other = fakeBus(0xaa);
  await assert.rejects(enter(other), /not a C167CR/);
  assert.strictEqual(other.sent.length, 1);
  assert.deepStrictEqual(other.modes, ['none', 'even']);
  n++;
  // park(): one program command, one data word, at the end mark only.
  const dme = fakeBus(0xc5);
  [0x90, 0x48, 0x24, 0x42].forEach((v, i) => dme.mem.set(0x0efff0 + i, v));
  let asked = 0;
  const chipId = dme.writer.write;
  dme.writer.write = async (u) => {
    // The chip answers its id command with other bytes than its data.
    if (u[0] === 0x52 && u[1] === 0x08 && asked++ === 1)
      dme.mem.set(0x080000, 0x20);
    await chipId(u);
  };
  await assert.rejects(
    ms43BootMode.park(dme, ms43BootModeBlob),
    /after the write/
  );
  const cmd = dme.pokes.filter(([a]) => a === 0x10aaaa).map(([, v]) => v);
  assert.deepStrictEqual(cmd, [0xaa, 0x90, 0xaa, 0xf0, 0xaa, 0xa0]);
  const dataWrites = dme.pokes.filter(
    ([a]) => a >= 0x10000 && a !== 0x10aaaa && a !== 0x105554
  );
  assert.deepStrictEqual(dataWrites, [[0x16fff0, 0]]);
  n++;
  const odd = fakeBus(0xc5);
  [0x12, 0x34, 0x24, 0x42].forEach((v, i) => odd.mem.set(0x0efff0 + i, v));
  await assert.rejects(
    ms43BootMode.park(odd, ms43BootModeBlob),
    /nothing was written/
  );
  assert.ok(odd.pokes.every(([a]) => a < 0x10000));
  n++;
  const silent = fakeBus(0xc5);
  [0x90, 0x48, 0x24, 0x42].forEach((v, i) => silent.mem.set(0x0efff0 + i, v));
  await assert.rejects(
    ms43BootMode.park(silent, ms43BootModeBlob),
    /did not answer its id/
  );
  assert.ok(!silent.pokes.some(([a, v]) => a === 0x10aaaa && v === 0xa0));
  n++;
  // writeAll(): a file that is not a full read with a program in it opens no cable.
  const shut = fakeBus(0xc5, flashBlob.monitor);
  await assert.rejects(
    ms43BootMode.writeAll(shut, flashBlob, new Uint8Array(0x10000)),
    /not a 512 KB/
  );
  await assert.rejects(
    ms43BootMode.writeAll(shut, flashBlob, new Uint8Array(0x80000)),
    /no program or tune/
  );
  assert.strictEqual(shut.sent.length, 0);
  n++;
  // writeAll(): RAM that does not keep the flasher means no flash command at all.
  const full = new Uint8Array(0x80000).fill(0xff);
  for (const [at, mark] of Object.entries(ms43Fast.MARKS))
    full.set(mark, Number(at));
  const deaf = fakeBus(0xc5, flashBlob.monitor);
  await assert.rejects(
    ms43BootMode.writeAll(deaf, flashBlob, full),
    /did not keep the fast flasher/
  );
  assert.ok(
    deaf.pokes.every(([a]) => a < 0x10000 || (a >= 0x40000 && a < 0x42000))
  );
  n++;
  // A boot block from a normal read, or one that is no boot block, is never written.
  const boot = new Uint8Array(0x80000).fill(0x11);
  for (const at of ms43Fast.BOOT_JUMPS) boot[at] = 0xfa;
  assert.strictEqual(ms43BootMode.bootFileProblem(boot), null);
  const plain = Uint8Array.from(boot);
  plain.fill(0xff, ms43Fast.UNLOCK_AT, ms43Fast.UNLOCK_AT + 8);
  assert.match(ms43BootMode.bootFileProblem(plain), /normal read/);
  boot[0] = 0;
  assert.match(ms43BootMode.bootFileProblem(boot), /does not start like/);
  n++;
  console.log(`test_ms43_boot_mode: ${n} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
