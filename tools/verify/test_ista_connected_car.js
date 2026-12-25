#!/usr/bin/env node
// ISTA saves options and deletes fault memories only for the car that is on the cable.

const assert = require('assert');
const { loadClassic } = require('./lib/load_classic.js');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

global.window = global;
global.esc = String;
Object.assign(global, loadClassic('core/abl/'));
loadClassic('core/webshim/data-fetch.js');
const I = loadClassic('screens/ista/');

/** @type {string} the VIN the pretend car answers with; '' for none */
let onCable = '';
/** @type {string[]} modules that answer on the pretend car */
let present = [];
/** @type {string[]} every job sent, as "sgbd:JOB" */
const sent = [];
const said = [];
const saved = [];
let confirms = 0;
let agree = true;

global.viIdentityModulesCached = async () => [{ sgbd: 'kombi' }];
global.viJobs = async () => [];
global.viReadVin = async () => onCable || null;
global.garageUpdateCar = (id, patch) => saved.push([id, patch]);
global.toast = (t) => said.push(t);
global.messageDialog = async (o) => said.push(`${o.title}: ${o.body}`);
global.confirmDialog = async () => {
  confirms++;
  return agree;
};
global.readFaults = async (sgbd) => {
  sent.push(`${sgbd}:FS_LESEN`);
  if (!present.includes(sgbd)) throw new Error('no answer');
  return [];
};
global.api = async (url) => {
  const m = /\/api\/ecu\/([^/]+)\/run\/([^?]+)/.exec(url);
  if (m) sent.push(`${m[1]}:${m[2]}`);
  return { sets: [] };
};
let tests = 0;
global.istaOpenVehicleTest = async () => tests++;

const car = { id: 'c1', vin: 'WBAAB11111AA12345', chassis: 'E46' };
const modules = [
  { sgbd: 'dme', label: 'DME' },
  { sgbd: 'egs', label: 'EGS' },
  { sgbd: 'abs', label: 'ABS' },
];
const reset = () => {
  sent.length = said.length = saved.length = 0;
  confirms = tests = 0;
  agree = true;
};

async function main() {
  // ---- which car is on the cable ----
  onCable = 'WBAXX99999ZZ00001';
  assert.match(await I.istaOtherCar(car, 'E46'), /WBAXX99999ZZ00001/);
  onCable = 'WBAAB11111AA12345';
  assert.strictEqual(await I.istaOtherCar(car, 'E46'), '');
  onCable = 'AA12345';
  assert.strictEqual(await I.istaOtherCar(car, 'E46'), '', 'a short VIN');
  onCable = '';
  assert.strictEqual(await I.istaOtherCar(car, 'E46'), '', 'no VIN read');
  onCable = 'WBAXX99999ZZ00001';
  assert.strictEqual(await I.istaOtherCar({ id: 'c2' }, 'E46'), '');
  assert.strictEqual(await I.istaOtherCar(null, 'E46'), '');
  ok('another car is told by the last seven VIN characters');

  // ---- options read off the cable ----
  reset();
  assert.strictEqual(await I.istaSaveEquipment(car, 'E46', ['205']), false);
  assert.deepStrictEqual(saved, [], "another car's options were saved");
  assert.match(said[0], /not saved/);
  onCable = car.vin;
  assert.strictEqual(await I.istaSaveEquipment(car, 'E46', ['205']), true);
  assert.deepStrictEqual(saved, [['c1', { sa: ['205'] }]]);
  ok('options are saved to the open car only when it is the one connected');

  // ---- delete fault memory, all modules ----
  reset();
  present = ['dme', 'egs', 'abs'];
  onCable = 'WBAXX99999ZZ00001';
  await I.istaQuickDelete(modules, car, 'E46');
  assert.strictEqual(confirms, 0, 'asked to delete on another car');
  assert.deepStrictEqual(sent, [], 'a job went to another car');
  assert.match(said[0], /Another car is connected/);
  assert.strictEqual(tests, 0);
  ok('delete-all refuses when another car is connected');

  reset();
  onCable = car.vin;
  agree = false;
  await I.istaQuickDelete(modules, car, 'E46');
  assert.strictEqual(confirms, 1);
  assert.deepStrictEqual(sent, [], 'a declined delete sent a job');

  reset();
  present = ['dme', 'abs'];
  await I.istaQuickDelete(modules, car, 'E46');
  assert.strictEqual(confirms, 1);
  assert.deepStrictEqual(sent, [
    'dme:FS_LESEN',
    'dme:FS_LOESCHEN',
    'egs:FS_LESEN',
    'abs:FS_LESEN',
    'abs:FS_LOESCHEN',
  ]);
  assert.match(said[0], /EGS \(no answer\)/);
  assert.strictEqual(tests, 1, 'the vehicle is read again afterwards');
  ok('delete-all asks first and clears only the modules that answer now');
}

main().then(
  () => {
    console.log(`test_ista_connected_car: ${passed} checks passed`);
    process.exit(0);
  },
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
