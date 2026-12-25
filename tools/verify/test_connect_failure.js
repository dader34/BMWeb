#!/usr/bin/env node
// Checks a connect or reconnect that fails after the port opened leaves no cable held, and closes the port.
const assert = require('assert');
const vm = require('vm');
const { readWebshimSource } = require('./webshim_src');

const fakePort = () => ({
  closed: 0,
  released: 0,
  async open() {
    const lock = { releaseLock: () => this.released++ };
    this.readable = {
      getReader: () => ({ ...lock, cancel: async () => {} }),
    };
    this.writable = { getWriter: () => ({ ...lock }) };
  },
  async close() {
    this.closed++;
  },
  async setSignals() {
    throw new Error('the device was unplugged');
  },
});

let port = fakePort();
const ctx = {
  console: { ...console, info: () => {} },
  Date,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  TextEncoder,
  TextDecoder,
  window: {
    addEventListener() {},
    dispatchEvent() {},
    removeEventListener() {},
    fetch: async () => ({ ok: false }),
    location: { href: '', search: '' },
  },
  navigator: {
    serial: { requestPort: async () => port, getPorts: async () => [port] },
  },
  fetch: async () => ({ ok: false }),
  exports: {},
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(
  readWebshimSource() + '\nexports.WebSerialBus = WebSerialBus;',
  ctx
);

(async () => {
  const bus = new ctx.exports.WebSerialBus();
  await assert.rejects(() => bus.connect(), /unplugged/);
  assert.strictEqual(bus.connected, false, 'no cable is reported');
  assert.strictEqual(bus.reader, null);
  assert.strictEqual(bus.writer, null);
  assert.strictEqual(port.closed, 1, 'the port was closed');
  assert.strictEqual(port.released, 2, 'both stream locks were released');
  console.log('  ok    a failed connect holds no port');

  port = fakePort();
  assert.strictEqual(await bus.reconnect(), null);
  assert.strictEqual(bus.connected, false);
  assert.strictEqual(port.closed, 1);
  console.log('  ok    a failed reconnect holds no port');
  console.log('\n2 passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
