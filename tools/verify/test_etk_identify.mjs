#!/usr/bin/env node
// Checks a VIN picks its catalogue variant and the caption shows the build date.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..', 'app', 'renderer');
let passed = 0;
const ok = (m) => {
  passed++;
  if (process.env.V) console.log('  ok', m);
};
// globals the module reads via shell.mjs
Object.assign(globalThis, {
  esc: (s) => String(s),
  document: {
    createElement: () => ({
      style: {},
      classList: { add() {} },
      appendChild() {},
      querySelector: () => null,
      addEventListener() {},
    }),
  },
});
const { etkCarLabel, etkVariantLabel } = await import(
  path.join(ROOT, 'screens', 'etk', 'labels.mjs')
);
const { etkMatchVariant, etkNearestVariant, etkVinSummary } = await import(
  path.join(ROOT, 'screens', 'etk', 'identify.mjs')
);
const ctx = {
  etkCarLabel,
  etkVariantLabel,
  etkMatchVariant,
  etkNearestVariant,
  etkVinSummary,
};

// E46 325i variants with different introduction months
const variants = [
  {
    key: 'AN37',
    model: '325i M54',
    body: 'Lim',
    motor: 'M54',
    steer: 'L',
    gear: 'N',
    date: 20001001,
  },
  {
    key: 'AV33',
    model: '325i M54',
    body: 'Lim',
    motor: 'M54',
    steer: 'L',
    gear: 'N',
    date: 20000901,
  },
  {
    key: 'ET37',
    model: '325i M54',
    body: 'Lim',
    motor: 'M54',
    steer: 'L',
    gear: 'N',
    date: 20011001,
  },
  {
    key: 'EV33',
    model: '325i M54',
    body: 'Lim',
    motor: 'M54',
    steer: 'L',
    gear: 'N',
    date: 20010901,
  },
  {
    key: 'AZ96',
    model: '325i',
    body: 'Lim',
    motor: 'M54',
    steer: 'L',
    gear: 'N',
    date: 20031101,
  },
];
const hit = {
  chassis: 'E46',
  vin: 'WBAET37495NJ87379',
  pn: 'NJ87379',
  model: '325i M54',
  body: 'Lim',
  motor: 'M54',
  steer: 'L',
  prod: '200409',
};

// the VIN's type key (characters 4-7) decides
assert.strictEqual(ctx.etkMatchVariant(variants, hit), 2);
assert.strictEqual(
  ctx.etkMatchVariant(variants, { ...hit, vin: 'WBAAZ96010NJ87379' }),
  4,
  'another type key, another variant'
);
ok("a full VIN's type key picks the variant outright");

// without a full VIN: nearest introduction before the build month
assert.strictEqual(
  ctx.etkMatchVariant(variants, { ...hit, vin: undefined }),
  2,
  'ET37 (10/2001) is the last split before 09/2004'
);
assert.strictEqual(
  ctx.etkMatchVariant(variants, { ...hit, vin: 'NJ87379' }),
  2,
  'a bare production number is not a type key'
);
assert.strictEqual(
  ctx.etkMatchVariant(variants, { ...hit, vin: undefined, prod: '200103' }),
  0,
  'a 03/2001 car belongs to the 10/2000 split'
);
assert.strictEqual(ctx.etkMatchVariant([], hit), -1);
ok('without a type key the model tiers and the nearest introduction decide');

assert.strictEqual(
  ctx.etkVariantLabel(variants[2]),
  '325i M54 · Lim · M54 · LHD · 10/2001'
);
assert.strictEqual(
  ctx.etkCarLabel(variants[2], hit),
  '325i M54 · Lim · M54 · LHD · built 09/2004'
);
assert.strictEqual(
  ctx.etkCarLabel(variants[2], { prod: 20040915 }),
  '325i M54 · Lim · M54 · LHD · built 09/2004',
  'a day is fine'
);
assert.strictEqual(
  ctx.etkCarLabel(variants[2], {}),
  ctx.etkVariantLabel(variants[2]),
  'no build month: the variant label'
);
assert.strictEqual(
  ctx.etkCarLabel(variants[2], null),
  ctx.etkVariantLabel(variants[2])
);
ok("the caption names the car's build month, not the type key's introduction");

// the pre-selected picker row must use the car's caption
const cat = fs.readFileSync(
  path.join(ROOT, 'screens', 'etk', 'catalogue.mjs'),
  'utf8'
);
const dd = cat.slice(
  cat.indexOf('function buildVariantDropdown'),
  cat.indexOf('makeDropdown({')
);
assert.ok(
  dd.includes('i === ETK_STATE.variant && ETK_STATE.variantLabel'),
  'the pre-selected row uses the car caption'
);
ok("the vehicle picker's selected row reads as the car");

console.log(`test_etk_identify: ${passed} checks passed`);
