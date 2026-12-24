#!/usr/bin/env node
// Checks the fault lookup finds a code written with or without 0x.
const assert = require('assert');
const { loadClassic } = require('./lib/load_classic.js');

global.window = {};
global.hexForPcode = (p) => (p === 'p0171' ? '27C3' : '');
const L = loadClassic('screens/lookup/');
void L;
/* global lookupParseTerms, lookupSearch */

const row = (code, text) => [code, text, code];
const index = [
  {
    chassis: 'E46',
    module: 'ms43',
    sgbd: 'ms430ds0',
    scheme: 'code',
    faults: [row('27C3', 'Oil level sensor'), row('27C4', 'Oil pump')],
  },
  {
    chassis: 'E46',
    module: 'zke',
    sgbd: 'zke5',
    scheme: 'text',
    faults: [
      ['Tuer', 'Door', '0x27'],
      ['Fenster', 'Window', '0x05'],
    ],
  },
];
const find = (q) => {
  const r = lookupSearch(index, lookupParseTerms(q));
  return r.groups.flatMap((g) => g.rows.map((x) => x[1]));
};
assert.deepStrictEqual(find('27C3'), ['Oil level sensor']);
assert.deepStrictEqual(find('0x27C3'), ['Oil level sensor']);
assert.deepStrictEqual(find('0X27c3'), ['Oil level sensor']);
assert.deepStrictEqual(find('0x27C3 oil'), ['Oil level sensor']);
assert.deepStrictEqual(find('P0171'), ['Oil level sensor']);
// a code listed only by its location byte
assert.deepStrictEqual(find('0x05A1'), ['Window']);
assert.deepStrictEqual(find('0x05'), ['Window']);
assert.deepStrictEqual(find('0xzz'), []);

window.BMW_FAULT_META = {
  '480ABC': { variants: [{ sgbd: 'dme_f', name: 'Boost' }] },
};
assert.deepStrictEqual(find('480abc'), ['Boost']);
assert.deepStrictEqual(find('0x480ABC'), ['Boost']);
console.log('test_lookup_search: 10 checks passed');
