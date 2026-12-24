#!/usr/bin/env node
// Checks a replayed job starts each pass from the same shared data, a failed shared-table fetch is tried again, and coding reads and writes switch session under the bus lock.
const assert = require('assert');
const vm = require('vm');
const { loadBestvm } = require('./load_bestvm.js');

let n = 0;
const ok = (m) => {
  n++;
  console.log(`  ok    ${m}`);
};

let fetchFails = true;
const fetched = [];
const ctx = {
  module: { exports: {} },
  console: { ...console, warn: () => {}, debug: () => {}, info: () => {} },
  Date,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  URLSearchParams,
  TextDecoder,
  Response: class {},
  navigator: {},
  fetch: async (p) => {
    fetched.push(String(p));
    if (/shared-tables/.test(p)) {
      if (fetchFails) throw new TypeError('Failed to fetch');
      const bytes = Buffer.from(JSON.stringify({ T_X: { Tab: [{ A: '1' }] } }));
      return {
        ok: true,
        arrayBuffer: async () =>
          bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength
          ),
      };
    }
    return { ok: false };
  },
};
vm.createContext(ctx);
loadBestvm(ctx);
vm.runInContext(
  `${require('./webshim_src').readWebshimSource('coding.js')}
  module.exports = { webRunJob, webProvideJobCode, sessionFor, loadSharedTables,
    withBusLock, lockBus, webBus, webReadCoding, webWriteCoding, switchSession };`,
  ctx
);
const shim = ctx.module.exports;

// Operand modes: 1 string register, 2 byte register, 5 immediate, 8 text, 9 indexed.
const S = (r) => [1, r];
const code = {
  jobs: { STATUS_ZAEHLER: 0 },
  strings: ['CNT', 'N'],
  ops: [
    ['shmget', [S('S1'), [8, 0]]],
    [
      'move',
      [
        [2, 'B0'],
        [9, 'S1', 0],
      ],
    ],
    [
      'adds',
      [
        [2, 'B0'],
        [5, 1],
      ],
    ],
    ['clear', [S('S2')]],
    [
      'move',
      [
        [9, 'S2', 0],
        [2, 'B0'],
      ],
    ],
    ['shmset', [[8, 0], S('S2')]],
    ['xsend', [S('S3'), S('S2')]],
    ['xsend', [S('S4'), S('S2')]],
    [
      'ergb',
      [
        [8, 1],
        [2, 'B0'],
      ],
    ],
    ['eoj', []],
  ],
};

(async () => {
  // 1. the first table fetch fails: the next job asks again
  let tables = await shim.loadSharedTables();
  assert.deepStrictEqual(Object.keys(tables), []);
  fetchFails = false;
  tables = await shim.loadSharedTables();
  assert.deepStrictEqual(Object.keys(tables), ['T_X']);
  const asked = fetched.filter((p) => /shared-tables/.test(p)).length;
  await shim.loadSharedTables();
  assert.strictEqual(
    fetched.filter((p) => /shared-tables/.test(p)).length,
    asked,
    'a loaded file is not fetched again'
  );
  ok('shared tables: a failed fetch is retried, a loaded file is kept');

  // 2. a job that counts in shared data and then sends twice
  shim.webProvideJobCode('zaehler', code);
  const sent = [];
  const exchange = async (out) => {
    sent.push(Array.from(out));
    return [0xa0];
  };
  const comm = { concept: 6 };
  const session = { shared: new Map(), comm };
  const run = () =>
    shim.webRunJob('zaehler', 'STATUS_ZAEHLER', '', {
      shared: session.shared,
      comm,
      exchange,
      maxPasses: 8,
    });
  let r = await run();
  assert.deepStrictEqual(sent, [[1], [1]], 'both telegrams carry the count 1');
  assert.strictEqual(r.sets[0].N, 1);
  assert.deepStrictEqual(Array.from(session.shared.get('CNT')), [1]);
  ok('a replayed job counts once, however many telegrams it sends');
  sent.length = 0;
  r = await run();
  assert.deepStrictEqual(sent, [[2], [2]]);
  assert.strictEqual(r.sets[0].N, 2);
  ok('the next job sees what the last one stored');

  // 3. another job switches session while a coding read waits for the bus
  shim.lockBus(shim.webBus, () => {});
  Object.defineProperty(shim.webBus, 'connected', { get: () => true });
  ctx.fetch = async (p) => ({
    ok: true,
    json: async () =>
      /coding-dispatch/.test(p) ? { coding: {}, procs: {} } : { jobs: {} },
  });
  let loadedAtRead = null;
  ctx.window = {
    readCoding: async () => {
      loadedAtRead = vm.runInContext('loadedSgbd', ctx);
      return 'image';
    },
  };
  const other = shim.withBusLock(async () => {
    await new Promise((res) => setTimeout(res, 10));
    await shim.switchSession('zke5', async () => []);
  });
  const coding = shim.webReadCoding('kombi46', { dispatchKey: 'kombi46' });
  await Promise.all([other, coding]);
  assert.strictEqual(
    loadedAtRead,
    'kombi46',
    'the read runs with its own session loaded'
  );
  ok('coding: the session is switched under the bus lock, with the read');

  // 4. the same for a coding write
  let loadedAtWrite = null;
  ctx.window.writeCoding = async (sgbd, hex, o) => {
    loadedAtWrite = vm.runInContext('loadedSgbd', ctx);
    assert.strictEqual(o.session, shim.sessionFor('kombi46'));
    return 'written';
  };
  const meanwhile = shim.withBusLock(async () => {
    await new Promise((res) => setTimeout(res, 10));
    await shim.switchSession('zke5', async () => []);
  });
  const write = shim.webWriteCoding('kombi46', '00', {
    confirmed: true,
    dispatchKey: 'kombi46',
  });
  assert.deepStrictEqual(await Promise.all([meanwhile, write]), [
    undefined,
    'written',
  ]);
  assert.strictEqual(
    loadedAtWrite,
    'kombi46',
    'the write runs with its own session loaded'
  );
  ok('coding: the session is switched under the bus lock, with the write');

  console.log(`job-replay: ${n} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
