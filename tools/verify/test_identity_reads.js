#!/usr/bin/env node
// Checks each equipment read asks the car on the cable, and odometer misreads are dropped.
'use strict';
const assert = require('assert');
const { loadClassic } = require('./lib/load_classic.js');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

global.window = global;
global.isWriteJob = () => false;
global.flatResults = (sets) => (sets || []).flatMap((s) => Object.entries(s));
global.VehicleIdentity = require('../../app/renderer/core/vehicle-identity/index.js');
global.BMW_TABLES = { _identity: { cas: { fa: [{ job: 'C_FA_LESEN' }] } } };

let order = null; // what the car on the cable answers
let runs = 0;
let config = true;
let kd = null;
global.api = async (url) => {
  if (url.startsWith('/api/chassis/')) {
    if (!config) throw new Error('offline');
    return { sections: [{ ecus: [{ sgbd: 'cas', code: 'CAS' }] }] };
  }
  if (url.endsWith('/jobs')) return ['C_FA_LESEN', 'KD_DATEN_LESEN'];
  if (url.includes('/results/')) return ['FAHRZEUGAUFTRAG'];
  runs++;
  if (url.includes('KD_DATEN_LESEN')) return { sets: [{ KD_DATEN: kd }] };
  if (!order) throw new Error('no answer');
  return { sets: [{ FAHRZEUGAUFTRAG: order }] };
};
loadClassic('screens/vehicle-identity/');

(async () => {
  /* global readIdentityCodes, viReadEwsOdometer */
  config = false;
  assert.deepStrictEqual((await readIdentityCodes('E60')).codes, []);
  config = true;
  order = null;
  assert.deepStrictEqual((await readIdentityCodes('E60')).codes, []);
  order = 'E60_#0303*NA31$205$403';
  assert.deepStrictEqual((await readIdentityCodes('E60')).codes, [
    '205',
    '403',
  ]);
  ok('a read that found nothing is tried again');

  order = 'E60_#0503*NB31$210';
  assert.deepStrictEqual((await readIdentityCodes('E60')).codes, ['210']);
  ok('the next car of the same chassis is read itself');

  runs = 0;
  await Promise.all([readIdentityCodes('E60'), readIdentityCodes('e60')]);
  assert.strictEqual(runs, 1);
  ok('calls made during a read share it');

  kd = [0, 0, 0x40, 0xe2, 0x01];
  assert.strictEqual(await viReadEwsOdometer('ews'), 123456);
  kd = [0, 0, 0x34, 0x12, 0xab];
  assert.strictEqual(await viReadEwsOdometer('ews'), null);
  ok('an impossible odometer is dropped');

  console.log(`test_identity_reads: ${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
