// The ENET port turns BMW-FAST telegrams into HSFZ frames and back, and carries them through the gateway program to a car.
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const W = path.join(ROOT, 'app', 'renderer', 'core', 'webshim');
const ctx = vm.createContext({
  console,
  setTimeout,
  clearTimeout,
  WebSocket: globalThis.WebSocket,
  location: { protocol: 'http:' },
  Settings: { get: () => '', set: () => {} },
});
for (const f of ['framing.js', 'gateway-port.js', 'enet-port.js'])
  vm.runInContext(fs.readFileSync(path.join(W, f), 'utf8'), ctx, {
    filename: f,
  });
const { enetToHsfz, enetFromHsfz, enetUrl, frameTotal, verifyChecksum } =
  vm.runInContext(
    '({ enetToHsfz, enetFromHsfz, enetUrl, frameTotal, verifyChecksum })',
    ctx
  );

let n = 0;
const ok = (what) => {
  n++;
  console.log(`  ok    ${what}`);
};
const hex = (a) => Buffer.from(a).toString('hex');
const BMW_FAST = { concept: 0x10f };

// a short telegram: 83 10 F1 22 F1 90 + sum
const req = [0x83, 0x10, 0xf1, 0x22, 0xf1, 0x90];
req.push(req.reduce((a, b) => a + b, 0) & 0xff);
assert.strictEqual(hex(enetToHsfz(req)), '000000050001f51022f190');
ok('a short BMW-FAST telegram becomes an HSFZ frame from tester F5');

// a telegram with its length in byte 3
const long = [0x80, 0x12, 0xf1, 70, ...Array(70).fill(0x31)];
long.push(long.reduce((a, b) => a + b, 0) & 0xff);
const f = enetToHsfz(long);
assert.strictEqual((f[2] << 8) | f[3], 72);
assert.strictEqual(f.length, 6 + 72);
ok('a long telegram keeps all its bytes');

// answers come back in each of BMW-FAST's three length forms, as the engine reads them
for (const size of [3, 200, 1000]) {
  const t = Array.from(enetFromHsfz(0x10, Array(size).fill(0x62)));
  assert.strictEqual(frameTotal(t, BMW_FAST), t.length, `length ${size}`);
  verifyChecksum(t, BMW_FAST);
  assert.strictEqual(t[1], 0xf1);
  assert.strictEqual(t[2], 0x10);
}
ok(
  'answers of 3, 200 and 1000 bytes have the length and checksum the engine expects'
);

assert.deepStrictEqual(
  JSON.parse(JSON.stringify(enetUrl('enet://127.0.0.1:6802/169.254.1.2'))),
  {
    ws: 'ws://127.0.0.1:6802',
    car: '169.254.1.2',
  }
);
assert.deepStrictEqual(JSON.parse(JSON.stringify(enetUrl('enet://'))), {
  ws: 'ws://127.0.0.1:6802',
  car: '',
});
assert.strictEqual(enetUrl('ws://x'), null);
ok('enet:// names the gateway and, optionally, the car');

(async () => {
  const bin = path.join(ROOT, 'gateway', 'target', 'release', 'bmweb-gateway');
  if (!fs.existsSync(bin) || !globalThis.WebSocket) {
    console.log(
      'SKIP the run through the gateway: build it with cargo build --release in gateway/'
    );
    console.log(`test_enet_port: ${n} checks passed`);
    return;
  }
  // a car on this machine's diagnostic port: it receipts each frame, then answers 62 F1 90 + VIN
  const car = net.createServer((s) => {
    let buf = Buffer.alloc(0);
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 6 && buf.length >= 6 + buf.readUInt32BE(0)) {
        const len = buf.readUInt32BE(0);
        const body = buf.subarray(6, 6 + len);
        buf = buf.subarray(6 + len);
        const ack = Buffer.concat([
          Buffer.from([0, 0, 0, Math.min(len, 7), 0, 2]),
          body.subarray(0, 7),
        ]);
        const data = Buffer.from([
          0x62,
          0xf1,
          0x90,
          ...Buffer.from('WBA3A5C50DF123456'),
        ]);
        const reply = Buffer.alloc(6 + 2 + data.length);
        reply.writeUInt32BE(2 + data.length, 0);
        reply.writeUInt16BE(1, 4);
        reply[6] = body[1];
        reply[7] = 0xf5;
        data.copy(reply, 8);
        s.write(Buffer.concat([ack, reply]));
      }
    });
  });
  await new Promise((r, j) =>
    car.once('error', j).listen(6801, '127.0.0.1', r)
  );
  const port = 6890 + Math.floor(Math.random() * 50);
  const gw = spawn(bin, ['--headless', '--listen', `127.0.0.1:${port}`], {
    stdio: 'ignore',
  });
  try {
    await new Promise((r) => setTimeout(r, 500));
    const p = vm.runInContext(
      `new EnetPort('enet://127.0.0.1:${port}/127.0.0.1')`,
      ctx
    );
    await p.dial();
    await p.open({});
    const reader = p.readable.getReader();
    await p.writable.getWriter().write(new Uint8Array(req));
    let got = [];
    const end = Date.now() + 3000;
    const answer = () => got.slice(req.length);
    while (
      Date.now() < end &&
      (frameTotal(answer(), BMW_FAST) == null ||
        answer().length < frameTotal(answer(), BMW_FAST))
    ) {
      const r = await Promise.race([
        reader.read(),
        new Promise((res) => setTimeout(() => res({ value: null }), 3000)),
      ]);
      if (r.value) got = got.concat([...r.value]);
    }
    // the request comes back first, as a cable's echo, then the car's answer
    assert.deepStrictEqual(got.slice(0, req.length), req);
    got = answer();
    assert.strictEqual(got.length, frameTotal(got, BMW_FAST));
    verifyChecksum(got, BMW_FAST);
    assert.strictEqual(got[2], 0x10);
    assert.strictEqual(
      Buffer.from(got.slice(6, -1)).toString(),
      'WBA3A5C50DF123456'
    );
    ok(
      'through the gateway, the request is echoed and the car’s answer comes back as one BMW-FAST telegram, its receipt left out'
    );
    await p.close();
    p.hangUp();
  } finally {
    gw.kill();
    car.close();
  }
  console.log(`test_enet_port: ${n} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
