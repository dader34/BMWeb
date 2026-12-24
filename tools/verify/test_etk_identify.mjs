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

// gearbox and introduction from the attribute picker or a Garage car
{
  const v = (key, steer, gear, date) => ({
    key,
    model: '325i',
    body: 'Lim',
    motor: 'M50',
    steer,
    gear,
    date,
  });
  const split = [
    v('HB31', 'L', 'M', 19900901),
    v('HB41', 'L', 'A', 19900901),
    v('HB42', 'R', 'A', 19900901),
    v('HB43', 'L', 'A', 19930901),
  ];
  const by = (more) =>
    split[
      etkMatchVariant(split, {
        model: '325i',
        body: 'Lim',
        steer: 'L',
        ...more,
      })
    ].key;
  assert.strictEqual(by({ gear: 'A', intro: '19900901' }), 'HB41');
  assert.strictEqual(by({ gear: 'M' }), 'HB31');
  assert.strictEqual(by({ gear: 'N' }), 'HB31', 'an unsplit gear is ignored');
  assert.strictEqual(by({ gear: 'A', steer: 'R' }), 'HB42');
  assert.strictEqual(
    by({ gear: 'A', prod: '1995', intro: '19930901' }),
    'HB43',
    'a year alone leaves the pick to the introduction'
  );
  ok('gearbox, steering and introduction pick the variant');
}

// ---- VIN ranges ----
{
  const { decodeVin } = await import(
    path.join(ROOT, 'screens', 'etk', 'vin.mjs')
  );
  const car = (ch) => [ch, '1', '1', 'Lim', 'M1', 'L'];
  const idx = {
    variants: [car('E28'), car('E30')],
    ranges: [
      ['1048612', '1049000', 0, 19830900],
      ['1048830', '1048839', 1, 19830100],
      ['1048840', '1048849', 1, 19840100],
      ['2000000', '2000010', 1, 19850100],
    ],
  };
  const at = (pn) => (decodeVin(idx, pn) || {}).chassis;
  assert.strictEqual(at('1048835'), 'E30');
  assert.strictEqual(at('1048900'), 'E28', 'past the ranges nested in it');
  assert.strictEqual(at('1048700'), 'E28');
  assert.strictEqual(at('1049001'), undefined);
  assert.strictEqual(at('0000001'), undefined);
  ok('a number in a range that encloses others is found');

  // a number two chassis use
  const E46 = ['E46', '2', '320d', 'Lim', 'M47', 'L'];
  const G16 = ['G16', '3', 'M850iX', 'GC', 'N63B', 'R'];
  const E30 = ['E30', '4', '318i', '2-T', 'M10', 'R'];
  const twice = {
    variants: [E46, G16, E30, car('E28')],
    ranges: [
      ['1048612', '1049000', 3, 19830900],
      ['104883Z', '104883Z', 2, 19830100],
      ['CD28200', 'CD28202', 0, 20010700],
      ['CD28202', 'CD28202', 1, 20191000],
    ],
  };
  const both = decodeVin(twice, 'WBAAL71040CD28202');
  assert.strictEqual(both.chassis, 'G16', 'the narrowest range leads');
  assert.deepStrictEqual(
    both.others.map((h) => [h.chassis, h.model, h.prod]),
    [['E46', '320d', 20010700]],
    'the other chassis was dropped without a word'
  );
  const known = decodeVin(twice, 'CD28202', 'e46');
  assert.strictEqual(known.chassis, 'E46');
  assert.strictEqual(known.others, undefined);
  assert.strictEqual(decodeVin(twice, 'CD28202', 'E39').chassis, 'G16');
  assert.strictEqual(decodeVin(twice, 'CD28202', 'E39').others.length, 1);
  const one = decodeVin(twice, 'CD28201');
  assert.strictEqual(one.chassis, 'E46');
  assert.strictEqual(one.others, undefined, 'one chassis is not a choice');
  ok('a number two chassis use names both, unless the chassis is known');

  // digits and letters sit where the range has them
  assert.strictEqual(decodeVin(twice, '104883Z').chassis, 'E30');
  assert.strictEqual(decodeVin(twice, '104883Z').others, undefined);
  assert.strictEqual(decodeVin(twice, '1048840').chassis, 'E28');
  assert.strictEqual(decodeVin(twice, '104884Z'), null);
  ok('a number with a letter is not counted into an all-digit range');
}

// ---- series ----
{
  const { groupBySeries } = await import(
    path.join(ROOT, 'screens', 'etk', 'series.mjs')
  );
  const veh = (o) =>
    Object.fromEntries(
      Object.entries(o).map(([c, m]) => [c, { Lim: { [m]: [] } }])
    );
  const { groups } = groupBySeries(
    veh({
      R60: 'Cooper',
      F04: 'Hybrid 7',
      F52: '118i',
      F56: 'Cooper',
      K21: 'R nineT (0A06, 0A16)',
      K42: 'HP4 (0D01, 0D11)',
      K46: 'S 1000 RR 10 (0507,0517)',
      K17: 'C evolution (0C03)',
      G30: '520i',
    })
  );
  assert.deepStrictEqual(groups.MINI, ['F56', 'R60']);
  assert.deepStrictEqual(groups["7'"], ['F04']);
  assert.deepStrictEqual(groups["1'"], ['F52']);
  assert.deepStrictEqual(groups.Moto, ['K17', 'K21', 'K42', 'K46']);
  assert.strictEqual(groups.Other, undefined);
  ok('Minis, hybrids and motorcycles land in their series');
}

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
