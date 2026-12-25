// Holds the MS42 boot-mode check to its handshake and to sending no erase or program command.
const {
  ms42BootMode,
} = require('../../app/renderer/core/flash/ms42-boot-mode.js');
const {
  ms43BootModeBlob,
} = require('../../app/renderer/core/generated/ms43-boot-mode-blob.js');
const assert = require('assert');

/** A processor in boot mode behind an echoing cable. */
function fakeBus(id) {
  const out = [];
  const sent = [];
  const mem = new Map();
  let stage = 0;
  let need = 32 + ms43BootModeBlob.monitor.length / 2;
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
    const s = ms42BootMode.session(b, () => {});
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
  // park(): one program command, one data word, at the start mark only.
  const dme = fakeBus(0xc5);
  [0x90, 0x48, 0x24, 0x42].forEach((v, i) => dme.mem.set(0x0d0000 + i, v));
  let asked = 0;
  const chipId = dme.writer.write;
  dme.writer.write = async (u) => {
    // The chip answers its id command with other bytes than its data.
    if (u[0] === 0x52 && u[1] === 0x08 && asked++ === 1)
      dme.mem.set(0x080000, 0x20);
    await chipId(u);
  };
  await assert.rejects(
    ms42BootMode.park(dme, ms43BootModeBlob),
    /after the write/
  );
  const cmd = dme.pokes.filter(([a]) => a === 0x10aaaa).map(([, v]) => v);
  assert.deepStrictEqual(cmd, [0xaa, 0x90, 0xaa, 0xf0, 0xaa, 0xa0]);
  const dataWrites = dme.pokes.filter(
    ([a]) => a >= 0x10000 && a !== 0x10aaaa && a !== 0x105554
  );
  assert.deepStrictEqual(dataWrites, [[0x150000, 0]]);
  n++;
  const odd = fakeBus(0xc5);
  [0x12, 0x34, 0x24, 0x42].forEach((v, i) => odd.mem.set(0x0d0000 + i, v));
  await assert.rejects(
    ms42BootMode.park(odd, ms43BootModeBlob),
    /nothing was written/
  );
  assert.ok(odd.pokes.every(([a]) => a < 0x10000));
  n++;
  const silent = fakeBus(0xc5);
  [0x90, 0x48, 0x24, 0x42].forEach((v, i) => silent.mem.set(0x0d0000 + i, v));
  await assert.rejects(
    ms42BootMode.park(silent, ms43BootModeBlob),
    /did not answer its id/
  );
  assert.ok(!silent.pokes.some(([a, v]) => a === 0x10aaaa && v === 0xa0));
  n++;
  console.log(`test_ms42_boot_mode: ${n} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
