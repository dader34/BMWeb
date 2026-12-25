#!/usr/bin/env node
// Checks /api/ecu/<sgbd>/run/<job> probes a group, switches session and runs the job under one bus lock, and answers a bad job name with an error.
const assert = require('assert');
const vm = require('vm');
const { loadBestvm } = require('./load_bestvm.js');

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
  Response,
  navigator: {},
  fetch: async () => ({ ok: false }),
};
vm.createContext(ctx);
loadBestvm(ctx);
const order = [];
ctx.order = order;
vm.runInContext(
  `${require('./webshim_src').readWebshimSource('api-router.js')}
  lockBus(webBus, () => {});
  Object.defineProperty(webBus, 'connected', { get: () => true });
  let queued = null;
  webIsGroup = async (name) => name === 'd_00a4';
  webResolveVariant = async (group, exchange) => {
    order.push('probe ' + (typeof exchange === 'function' ? 'on the held lock' : 'unlocked'));
    queued = withBusLock(() => order.push('another job'));
    await new Promise((r) => setTimeout(r, 5));
    return 'mrs4';
  };
  switchSession = async (sgbd) => order.push('switch ' + sgbd);
  webRunJob = async (sgbd, job) => {
    order.push('run ' + sgbd + ' ' + job);
    return { sets: [{ JOB_STATUS: 'OKAY' }] };
  };
  module.exports = { routeRun, settle: () => queued };`,
  ctx
);
const { routeRun, settle } = ctx.module.exports;

(async () => {
  const res = await routeRun('/api/ecu/d_00a4/run/IDENT', 'd_00a4', 'IDENT');
  await settle();
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.system.VARIANTE, 'MRS4');
  assert.deepStrictEqual(order, [
    'probe on the held lock',
    'switch mrs4',
    'run mrs4 IDENT',
    'another job',
  ]);
  console.log('  ok    probe, session switch and job share one bus lock');

  const bad = await routeRun('/api/ecu/mrs4/run/%E0%A4%A', 'mrs4', '%E0%A4%A');
  assert.strictEqual(bad.status, 400);
  assert.match((await bad.json()).error, /not a job name/);
  console.log(
    '  ok    a job name that does not decode is answered with an error'
  );

  order.length = 0;
  await routeRun(
    '/api/ecu/copy%20of%20fa/run/IDENT',
    'copy%20of%20fa',
    'IDENT'
  );
  assert.deepStrictEqual(order, ['switch copy of fa', 'run copy of fa IDENT']);
  console.log('  ok    an encoded SGBD name is decoded');
  console.log('\n3 passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
