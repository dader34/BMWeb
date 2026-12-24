#!/usr/bin/env node
// Checks the serial bus keeps an answer that arrives in the same read as the one before it, and reports a closed port as such.
const assert = require('assert');
const vm = require('vm');

const src = require('./webshim_src').readWebshimSource('web-serial-bus.js');
const ctx = {
  exports: {},
  console: { ...console, warn: () => {}, info: () => {} },
  Date,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  navigator: {},
};
vm.createContext(ctx);
vm.runInContext(`${src}\nexports.WebSerialBus = WebSerialBus;`, ctx);
const { WebSerialBus } = ctx.exports;

let n = 0;
const ok = (m) => {
  n++;
  console.log(`  ok    ${m}`);
};

/** A reader whose chunks arrive when the test says so; close() ends it. */
function fakeReader() {
  const queue = [];
  let waiter = null;
  const give = (r) => {
    if (waiter) {
      const w = waiter;
      waiter = null;
      w(r);
    } else queue.push(r);
  };
  return {
    read() {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((resolve) => {
        waiter = resolve;
      });
    },
    deliver: (bytes) => give({ value: Uint8Array.from(bytes), done: false }),
    close: () => give({ value: undefined, done: true }),
  };
}

/** A bus on a fake open port; `onWrite` sees each request written. */
function fakeBus(onWrite) {
  const bus = new WebSerialBus();
  bus.reader = fakeReader();
  bus.writer = { write: async (bytes) => onWrite(Array.from(bytes), bus) };
  bus.port = {};
  bus.config = { baudRate: 115200, parity: 'none' };
  return bus;
}

const FAST = { concept: 0x10f, timeout: 30 };
const sum = (b) => [...b, b.reduce((a, x) => (a + x) & 0xff, 0)];
const REQ = sum([0xc2, 0xef, 0xf1, 0x1a, 0x80]);
const A1 = sum([0x82, 0xf1, 0x12, 0x5a, 0x80]);
const A2 = sum([0x82, 0xf1, 0x40, 0x5a, 0x80]);
const A3 = sum([0x82, 0xf1, 0x60, 0x5a, 0x80]);
/** One raw exchange, as a plain array of this realm. */
const raw = async (bus, req) =>
  Array.from(await bus.exchangeRaw(req, 30, FAST));

(async () => {
  // 1. three modules answer one request and all of it comes in one read
  let bus = fakeBus((req, b) =>
    b.reader.deliver([...req, ...A1, ...A2, ...A3])
  );
  assert.deepStrictEqual(await raw(bus, REQ), A1);
  assert.deepStrictEqual(await raw(bus, null), A2);
  assert.deepStrictEqual(await raw(bus, null), A3);
  ok('answers that share one read are each returned in turn');

  // 2. a new request drops what was left of the last one
  bus = fakeBus((req, b) => b.reader.deliver([...req, ...A1, ...A2]));
  await bus.exchangeRaw(REQ, 30, FAST);
  bus.writer.write = async (bytes) => bus.reader.deliver([...bytes, ...A3]);
  assert.deepStrictEqual(await raw(bus, REQ), A3);
  ok('a new request does not read an old leftover as its answer');

  // 3. the port closes while the answer is awaited
  bus = fakeBus((req, b) => {
    b.reader.deliver(req);
    b.reader.close();
  });
  let err = null;
  try {
    await bus.exchangeRaw(REQ, 30, FAST);
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'a closed port fails the exchange');
  assert.strictEqual(err.ifh, undefined, 'and not as a silent ECU');
  assert.match(err.message, /no cable connected/);
  ok('a port that closes mid-exchange is not reported as a silent ECU');

  // 4. the cable was unplugged before the exchange
  bus = fakeBus(() => {});
  bus.port = bus.reader = bus.writer = null;
  err = null;
  try {
    await bus.exchangeRaw(REQ, 30, FAST);
  } catch (e) {
    err = e;
  }
  assert.ok(err && /no cable connected/.test(err.message));
  ok('an exchange with no port says no cable is connected');

  console.log(`wire-carry: ${n} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
