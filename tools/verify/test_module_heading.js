#!/usr/bin/env node
// The module view's heading and crumb name the module the car identified.

const assert = require('assert');
const { loadClassic } = require('./lib/load_classic.js');

loadClassic('screens/module/ecu.js');
/* global chassisEntryFor, ecuHeading */

const ch = {
  sections: [
    {
      name: 'Engine',
      ecus: [
        { sgbd: 'me9_4n', code: 'ME9_4N', label: 'Engine ME9.2' },
        { sgbd: 'ms450ds0', code: 'MS450DS0', label: 'Engine MS45.1' },
      ],
    },
  ],
};

assert.strictEqual(chassisEntryFor(ch, 'MS450DS0').ecu.label, 'Engine MS45.1');
assert.strictEqual(chassisEntryFor(ch, 'nope'), null);
assert.strictEqual(chassisEntryFor(null, 'me9_4n'), null);

// Not retargeted: the configured row.
const plain = { sgbd: 'me9_4n', code: 'ME9_4N', label: 'Engine ME9.2' };
assert.deepStrictEqual(ecuHeading(plain, 'Engine', ch), {
  eyebrow: 'Engine · ME9_4N',
  title: 'Engine ME9.2',
});

// Retargeted: the identified SGBD's own row.
const moved = { ...plain, sgbd: 'ms450ds0', _sgbdBase: 'me9_4n' };
assert.deepStrictEqual(ecuHeading(moved, 'Engine', ch), {
  eyebrow: 'Engine · MS450DS0',
  title: 'Engine MS45.1',
});

// Retargeted to an SGBD with no row: its name.
const bare = { ...plain, sgbd: 'ms450x', _sgbdBase: 'me9_4n' };
assert.deepStrictEqual(ecuHeading(bare, 'Engine', ch), {
  eyebrow: 'Engine · ms450x',
  title: 'ms450x',
});
assert.deepStrictEqual(ecuHeading(bare, 'Engine', null), {
  eyebrow: 'Engine · ms450x',
  title: 'ms450x',
});

console.log('module heading: ok');
