#!/usr/bin/env node
// The ISTA shell's pure logic: tabs, routes, favourites, formatters, skin rules.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadClassic } = require('./lib/load_classic.js');

const ROOT = path.join(__dirname, '..', '..');

// screens/ista/screen.js parts, in load order
const ISTA_SCREEN_PARTS = [
  'screens/ista/screen.js',
  'screens/ista/shell-chrome.js',
  'screens/ista/ecu-windows.js',
  'screens/ista/test-plans.js',
  'screens/ista/wiring-docs.js',
  'screens/ista/draw.js',
];
const istaScreenSource = () =>
  ISTA_SCREEN_PARTS.map((p) =>
    fs.readFileSync(path.join(ROOT, 'app', 'renderer', p), 'utf8')
  ).join('\n');
let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

// browser globals
global.window = global.window || {};
global.document = global.document || undefined;
global.esc = (s) =>
  String(s == null ? '' : s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c]
  );

// Settings: where favourites and car memory live
const store = {};
global.Settings = {
  get: (k, d) => (k in store ? store[k] : d),
  set: (k, v) => {
    store[k] = v;
  },
};

// dataset mirror fetch helpers
loadClassic('core/webshim/data-fetch.js');
const I = loadClassic('screens/ista/');

// ---- the tab model ----
{
  const { ISTA_TABS, istaTab, istaSub, istaSubsOf, istaFirstSub } = I;
  assert.strictEqual(ISTA_TABS.length, 5, 'the shell has its five tabs');
  ok('tabs exist');

  // tab ids and sub-ids within a tab are unique
  const tabIds = ISTA_TABS.map((t) => t.id);
  assert.strictEqual(new Set(tabIds).size, tabIds.length, 'tab ids are unique');
  for (const t of ISTA_TABS) {
    const ids = (t.subs || []).map((s) => s.id);
    assert.strictEqual(
      new Set(ids).size,
      ids.length,
      `sub ids unique in ${t.id}`
    );
  }
  ok('ids are unique');

  // every row is exactly one of the four kinds
  const kindOf = (s) => [s.open, s.page, s.why, s.subs3].filter(Boolean).length;
  for (const t of ISTA_TABS) {
    for (const s of t.subs || []) {
      assert.strictEqual(
        kindOf(s),
        1,
        `${t.id}/${s.id} is exactly one of open|page|why|subs3 (got ${kindOf(s)})`
      );
      assert.ok(s.label, `${t.id}/${s.id} has a label`);
      if (s.open || s.page)
        assert.ok(s.desc, `${t.id}/${s.id} has a description`);
      // a level-3 strip's rows follow the same rule; the tree is three deep
      for (const c of s.subs3 || []) {
        const k = [c.open, c.page, c.why].filter(Boolean).length;
        assert.strictEqual(
          k,
          1,
          `${t.id}/${s.id}/${c.id} is exactly one of open|page|why (got ${k})`
        );
        assert.ok(c.label, `${t.id}/${s.id}/${c.id} has a label`);
        assert.ok(!c.subs3, `${t.id}/${s.id}/${c.id} does not nest further`);
        if (c.open || c.page)
          assert.ok(c.desc, `${t.id}/${s.id}/${c.id} has a description`);
      }
      // level-3 ids are unique inside their strip
      const ids3 = (s.subs3 || []).map((c) => c.id);
      assert.strictEqual(
        new Set(ids3).size,
        ids3.length,
        `level-3 ids unique in ${t.id}/${s.id}`
      );
    }
  }
  ok('every row is open, page, why or a level-3 strip');

  // the tab labels are BMW's, verbatim
  assert.deepStrictEqual(
    ISTA_TABS.map((t) => t.label.replace(/\n/g, '')),
    [
      'Operations',
      'Vehicle information',
      'Vehicle management',
      'Service plan',
      'Workshop/Operating fluids',
    ],
    "the main bar's labels are the real tool's"
  );
  // no Measuring devices tab
  assert.ok(
    !ISTA_TABS.some((t) => /measuring/i.test(t.id + t.label)),
    'no Measuring devices tab at all'
  );
  assert.deepStrictEqual(
    I.istaSubs3Of('operations', 'new').map((s) => s.label),
    ['VIN', 'Read Out Vehicle Data', 'Basic Features'],
    // no Model code tab: Basic Features covers it
    'Operations / New has its three level-3 tabs'
  );
  assert.deepStrictEqual(
    I.istaSubs3Of('management', 'troubleshooting').map((s) => s.label),
    [
      'Fault memory',
      'Fault pattern',
      'Function Structure',
      'Component Structure',
      'Text Search',
      'SAE fault code input',
    ],
    'Troubleshooting has its six level-3 tabs'
  );
  assert.deepStrictEqual(
    ISTA_TABS.find((t) => t.id === 'service-plan').subs.map((s) => s.label),
    ['Hit list', 'Test plan'],
    'Service plan has its two sub-tabs'
  );
  ok("the labels are the real tool's");

  // dev-only rows are not listed or routable on the public site
  for (const t of ISTA_TABS)
    for (const s of t.subs || [])
      assert.notStrictEqual(s.id, 'activation-codes', 'no activation codes');
  for (const t of ISTA_TABS)
    for (const s of t.subs || [])
      assert.notStrictEqual(s.id, 'cbs', 'no CBS status row');
  // no Vehicle modification, so no dev-only row remains
  const devIds = ISTA_TABS.flatMap((t) =>
    (t.subs || []).flatMap((s) =>
      [s, ...(s.subs3 || [])].filter((x) => x.dev).map((x) => x.id)
    )
  );
  assert.deepStrictEqual(devIds, []);
  assert.strictEqual(
    I.istaSub('management', 'modification'),
    null,
    'no Vehicle modification tab'
  );
  assert.deepStrictEqual(
    I.istaSubs3Of('management', 'modification'),
    [],
    'and no level-3 strip under it'
  );
  // programming is refused by a reason, not a missing tab
  const progWhy = ISTA_TABS.flatMap((t) =>
    (t.subs || []).flatMap((s) =>
      [s, ...(s.subs3 || [])].filter((x) => /programming/i.test(x.why || ''))
    )
  );
  assert.ok(progWhy.length >= 4, 'programming is refused, with a reason');
  ok('activation codes gone; coding is dev-only; programming is refused');

  // page kinds the shell draws; a new one also needs showIsta and istaSubReady
  const pages = ISTA_TABS.flatMap((t) =>
    (t.subs || []).flatMap((s) =>
      [s, ...(s.subs3 || [])].filter((x) => x.page).map((x) => x.page)
    )
  );
  assert.deepStrictEqual(
    [...new Set(pages)].sort(),
    [
      'active',
      'basic',
      'details',
      'diag',
      'diag-search',
      'equipment',
      'fault-memory',
      'finished',
      'infotree',
      'plan',
      'readout',
      'repair',
      'sae',
      'service-tree',
      'techdata',
      'tree',
      'unit-list',
      'vin',
    ],
    'only the pages the shell draws itself'
  );

  // these tabs are ISTA pages, not app screens in the workshop frame
  for (const [tab, sub, sub3] of [
    ['management', 'troubleshooting', 'fault-memory'],
    ['management', 'troubleshooting', 'fault-pattern'],
    ['management', 'troubleshooting', 'function-structure'],
    ['management', 'troubleshooting', 'component-structure'],
    ['management', 'troubleshooting', 'sae-input'],
    ['management', 'service-functions', 'service-functions'],
  ]) {
    const leaf = I.istaSub3(tab, sub, sub3);
    assert.ok(leaf, `${tab}/${sub}/${sub3} exists`);
    assert.ok(leaf.page, `${tab}/${sub}/${sub3} is a page the shell draws`);
    assert.ok(!leaf.open, `${tab}/${sub}/${sub3} opens no app screen`);
  }
  for (const [tab, sub] of [
    ['information', 'tree'],
    ['operations', 'finished'],
    ['information', 'unit-list'],
    ['service-plan', 'hit-list'],
    ['service-plan', 'test-plan'],
  ]) {
    const leaf = istaSub(tab, sub);
    assert.ok(leaf && leaf.page, `${tab}/${sub} is a page`);
    assert.ok(!leaf.open, `${tab}/${sub} opens no app screen`);
  }
  ok('every rebuilt tab is a page, not an app screen');

  // no Operations report or Info from Service Consultation
  for (const gone of ['report', 'service-consultation'])
    assert.strictEqual(
      istaSub('information', gone),
      null,
      `Vehicle information has no ${gone} tab`
    );
  assert.deepStrictEqual(
    I.istaSubsOf('information').map((x) => x.label),
    [
      'Vehicle details',
      'Vehicle equipment',
      'Control unit tree',
      'Control unit list',
    ],
    'Vehicle information has its four tabs'
  );
  ok('the two dropped tabs are gone');
  ok('page kinds are the ones that exist');

  assert.strictEqual(istaTab('operations').label, 'Operations');
  assert.strictEqual(istaTab('nope'), null);
  assert.strictEqual(istaSub('service-plan', 'hit-list').page, 'plan');
  assert.strictEqual(istaSub('operations', 'nope'), null);
  assert.strictEqual(istaSub('nope', 'hit-list'), null);
  assert.strictEqual(
    I.istaSub3('operations', 'new', 'vin').page,
    'vin',
    'a level-3 tab looks up'
  );
  assert.strictEqual(I.istaSub3('operations', 'new', 'nope'), null);
  assert.strictEqual(I.istaSub3('operations', 'finished', 'vin'), null);
  ok('lookups by id');

  assert.strictEqual(
    istaFirstSub('operations').id,
    'new',
    'a tab opens on its first sub-tab'
  );
  assert.strictEqual(
    I.istaFirstSub3('operations', 'new').id,
    'vin',
    'a sub-tab with a strip opens on its first level-3 tab'
  );
  assert.strictEqual(
    I.istaFirstSub3('operations', 'finished'),
    null,
    'a sub-tab with no strip has no level-3 tab'
  );
  assert.strictEqual(istaSubsOf('nope').length, 0);
  ok('first sub-tab');

  // the leaf a route lands on: a level-3 row, or the sub-tab itself
  assert.strictEqual(
    I.istaLeaf('operations', 'new', null).id,
    'vin',
    'a group resolves to its first leaf'
  );
  assert.strictEqual(
    I.istaLeaf('operations', 'new', 'basic-features').id,
    'basic-features',
    'a named leaf wins'
  );
  assert.strictEqual(
    I.istaLeaf('operations', 'new', 'nope').id,
    'vin',
    'an unknown leaf falls back to the first'
  );
  assert.strictEqual(
    I.istaLeaf('operations', 'finished', null).id,
    'finished',
    'a sub-tab with no strip is its own leaf'
  );
  assert.strictEqual(I.istaLeaf('operations', 'nope', null), null);
  ok('the leaf resolves');
}

// ---- every named opener exists ----
{
  const html = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'index.html'),
    'utf8'
  );
  const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(
    (m) => m[1]
  );
  let all = '';
  for (const rel of srcs) {
    const p = path.join(ROOT, 'app', 'renderer', rel);
    if (fs.existsSync(p)) all += fs.readFileSync(p, 'utf8') + '\n';
  }
  const names = new Set(
    [
      ...all.matchAll(/^(?:async function|function)\s+([A-Za-z_$][\w$]*)/gm),
    ].map((m) => m[1])
  );
  for (const t of I.ISTA_TABS) {
    for (const s of t.subs || []) {
      for (const x of [s, ...(s.subs3 || [])]) {
        if (!x.open) continue;
        assert.ok(
          names.has(x.open),
          `${t.id}/${s.id}/${x.id} names ${x.open}, which no renderer ` +
            `file defines`
        );
      }
    }
  }
  ok('every named opener is a real function');
}

// ---- the route grammar ----
{
  const { istaRouteParse, istaRouteBuild } = I;

  assert.deepStrictEqual(istaRouteParse('ista'), {
    tab: 'operations',
    sub: null,
    sub3: null,
    car: null,
    view: null,
    item: null,
  });
  assert.deepStrictEqual(istaRouteParse('ista/information'), {
    tab: 'information',
    sub: null,
    sub3: null,
    car: null,
    view: null,
    item: null,
  });
  assert.deepStrictEqual(istaRouteParse('ista/information/details'), {
    tab: 'information',
    sub: 'details',
    sub3: null,
    car: null,
    view: null,
    item: null,
  });
  assert.deepStrictEqual(istaRouteParse('ista/operations/new/vin'), {
    tab: 'operations',
    sub: 'new',
    sub3: 'vin',
    car: null,
    view: null,
    item: null,
  });
  assert.deepStrictEqual(istaRouteParse('ista/operations/new/vin/abc-12'), {
    tab: 'operations',
    sub: 'new',
    sub3: 'vin',
    car: 'abc-12',
    view: null,
    item: null,
  });
  // a sub-tab's own page slots follow the level-3 tab and the car
  assert.deepStrictEqual(
    istaRouteParse(
      'ista/management/repair/product-structure/abc-12/tree/2000006594283'
    ),
    {
      tab: 'management',
      sub: 'repair',
      sub3: 'product-structure',
      car: 'abc-12',
      view: 'tree',
      item: '2000006594283',
    }
  );
  // '-' holds empty slots open so later ones keep their positions
  assert.deepStrictEqual(
    istaRouteParse('ista/management/repair/-/-/tree/doc9'),
    {
      tab: 'management',
      sub: 'repair',
      sub3: null,
      car: null,
      view: 'tree',
      item: 'doc9',
    }
  );
  ok('routes parse');

  // a three-part route names a car unless its third part is a real level-3 tab
  assert.deepStrictEqual(istaRouteParse('ista/information/details/abc-12'), {
    tab: 'information',
    sub: 'details',
    sub3: null,
    car: 'abc-12',
    view: null,
    item: null,
  });
  assert.deepStrictEqual(istaRouteParse('ista/operations/new/abc-12'), {
    tab: 'operations',
    sub: 'new',
    sub3: null,
    car: 'abc-12',
    view: null,
    item: null,
  });
  ok('old three-part routes still name a car');

  // foreign routes fall through to the vehicle and apps patterns
  for (const bad of [
    '',
    'apps',
    'apps/tree',
    'garage/x',
    'istanbul',
    'car/E46',
  ])
    assert.strictEqual(
      istaRouteParse(bad),
      null,
      `${bad} is not an ISTA route`
    );
  ok('foreign routes are refused');

  // build then parse round-trips
  const cases = [
    [null, null, null, null, null, null],
    ['information', null, null, null, null, null],
    ['information', 'details', null, null, null, null],
    ['information', 'details', null, 'abc-12', null, null],
    ['operations', 'new', 'vin', null, null, null],
    ['operations', 'new', 'vin', 'abc-12', null, null],
    ['management', 'troubleshooting', 'fault-memory', 'x_9-Z', null, null],
    // the last two slots belong to a sub-tab with pages of its own
    ['management', 'repair', 'product-structure', 'abc-12', 'tree', null],
    ['management', 'repair', 'text-search', 'abc-12', 'hits', '2000006594283'],
  ];
  for (const [tab, sub, sub3, car, view, item] of cases) {
    const route = istaRouteBuild(tab, sub, sub3, car, view, item);
    const back = istaRouteParse(route);
    assert.ok(back, `${route} parses`);
    assert.strictEqual(back.tab, tab || 'operations', `${route} tab`);
    assert.strictEqual(back.sub, sub, `${route} sub`);
    assert.strictEqual(back.sub3, sub3, `${route} sub3`);
    assert.strictEqual(back.car, car, `${route} car`);
    assert.strictEqual(back.view, view, `${route} view`);
    assert.strictEqual(back.item, item, `${route} item`);
  }
  ok('routes round-trip');

  // a route with a car and no level-3 tab still fills the slot ahead of it
  assert.strictEqual(
    istaRouteBuild('information', 'details', null, 'abc'),
    'ista/information/details/-/abc'
  );
  assert.strictEqual(istaRouteBuild(null, null, null, null), 'ista');
  assert.strictEqual(istaRouteBuild(null, null, null, 'abc'), 'ista');
  ok('the home route is bare');
}

// ---- the router carries the route ----
{
  const router = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'core', 'router.js'),
    'utf8'
  );
  assert.ok(/\bista:\s*\(\)\s*=>/.test(router), 'router has the exact route');
  assert.ok(/\^ista\\\//.test(router), 'router has the parametrised route');
  assert.ok(
    /istaChromeActive/.test(router) && /istaChromeHide/.test(router),
    'router tears the shell down when a foreign screen renders'
  );
  assert.ok(
    /istaOpening/.test(router),
    "router exempts the shell's own wrapped screens from that teardown"
  );
  ok('router is wired');
}

// ---- favourites ----
{
  const {
    istaFavourites,
    istaIsFavourite,
    istaFavouriteToggle,
    ISTA_FAVS_KEY,
    ISTA_FAVS_CAP,
  } = I;

  delete store[ISTA_FAVS_KEY];
  assert.deepStrictEqual(istaFavourites(), [], 'empty to begin with');
  assert.strictEqual(istaIsFavourite('service-plan', 'hit-list'), false);

  assert.strictEqual(istaFavouriteToggle('service-plan', 'hit-list'), true);
  assert.strictEqual(istaIsFavourite('service-plan', 'hit-list'), true);
  assert.deepStrictEqual(istaFavourites(), [
    { tab: 'service-plan', sub: 'hit-list' },
  ]);
  ok('a pin sticks');

  // newest first
  istaFavouriteToggle('information', 'details');
  assert.deepStrictEqual(istaFavourites()[0], {
    tab: 'information',
    sub: 'details',
  });
  ok('newest pin leads');

  assert.strictEqual(istaFavouriteToggle('service-plan', 'hit-list'), false);
  assert.strictEqual(istaIsFavourite('service-plan', 'hit-list'), false);
  assert.strictEqual(istaFavourites().length, 1, 'unpin removes it');
  ok('a pin unpins');

  // a level-3 pin is its own pin, not a pin of its parent
  store[ISTA_FAVS_KEY] = [];
  assert.strictEqual(
    istaFavouriteToggle('management', 'troubleshooting', 'fault-memory'),
    true
  );
  assert.strictEqual(
    istaIsFavourite('management', 'troubleshooting', 'fault-memory'),
    true
  );
  assert.strictEqual(
    istaIsFavourite('management', 'troubleshooting'),
    false,
    'the level-3 pin is not a pin on its parent'
  );
  assert.deepStrictEqual(istaFavourites(), [
    { tab: 'management', sub: 'troubleshooting', sub3: 'fault-memory' },
  ]);
  assert.strictEqual(
    istaFavouriteToggle('management', 'troubleshooting', 'fault-memory'),
    false
  );
  assert.deepStrictEqual(istaFavourites(), []);
  ok('a level-3 pin is its own pin');

  // a pin to a missing level-3 tab is dropped
  store[ISTA_FAVS_KEY] = [
    { tab: 'management', sub: 'troubleshooting', sub3: 'gone-away' },
    { tab: 'management', sub: 'troubleshooting', sub3: 'fault-memory' },
  ];
  assert.deepStrictEqual(istaFavourites(), [
    { tab: 'management', sub: 'troubleshooting', sub3: 'fault-memory' },
  ]);
  ok('stale level-3 pins are dropped');

  // a pin to a missing sub-tab is dropped
  store[ISTA_FAVS_KEY] = [
    { tab: 'operations', sub: 'gone-away' },
    { tab: 'no-such-tab', sub: 'details' },
    { tab: 'information', sub: 'details' },
  ];
  assert.deepStrictEqual(istaFavourites(), [
    { tab: 'information', sub: 'details' },
  ]);
  ok('stale pins are dropped');

  // junk in the store must not take the screen down
  store[ISTA_FAVS_KEY] = 'not an array';
  assert.deepStrictEqual(istaFavourites(), []);
  store[ISTA_FAVS_KEY] = [null, 42, { tab: 'operations' }, { sub: 'x' }];
  assert.deepStrictEqual(istaFavourites(), []);
  ok('junk in the store reads as empty');

  // the cap holds
  store[ISTA_FAVS_KEY] = [];
  const subs = I.ISTA_TABS.flatMap((t) =>
    (t.subs || []).map((s) => ({ tab: t.id, sub: s.id }))
  );
  store[ISTA_FAVS_KEY] = [];
  for (let i = 0; i < ISTA_FAVS_CAP + 5; i++) {
    const s = subs[i % subs.length];
    store[ISTA_FAVS_KEY] = [
      { tab: s.tab, sub: s.sub },
      ...store[ISTA_FAVS_KEY],
    ];
  }
  assert.ok(istaFavourites().length <= ISTA_FAVS_CAP, 'the cap holds');
  ok('the favourites cap holds');

  // the Favourites tab resolves its pins back to real sub-tabs
  store[ISTA_FAVS_KEY] = [{ tab: 'information', sub: 'details' }];
  const fav = I.istaSubsOf('favourites');
  assert.strictEqual(fav.length, 1);
  assert.strictEqual(fav[0].id, 'details');
  assert.strictEqual(fav[0].label, 'Vehicle details');
  assert.strictEqual(fav[0]._tab, 'information', 'the owning tab is carried');
  ok('favourites resolve to their sub-tabs');
}

// ---- the banner's description line ----
{
  const { istaCarBits } = I;
  // the Garage's formatters, so dates read the same in both places
  global.etkYearMonth = (p) => `${p.slice(0, 4)}-${p.slice(4, 6)}`;
  global.bodyLabel = (b) => ({ LIM: 'Saloon', TOU: 'Touring' })[b] || b;

  assert.strictEqual(istaCarBits(null), '', 'no car, no line');
  assert.strictEqual(istaCarBits({}), '', 'nothing known, no line');
  assert.strictEqual(
    istaCarBits({
      model: '330i',
      body: 'LIM',
      motor: 'M54B30',
      prod: '200206',
    }),
    '330i · Saloon · M54B30 · 2002-06'
  );
  // the chassis is not in the line: the banner shows it separately
  assert.ok(
    !istaCarBits({ chassis: 'E46', model: '330i' }).includes('E46'),
    'the chassis is not repeated in the description'
  );
  // partial cars still read
  assert.strictEqual(istaCarBits({ model: '330i' }), '330i');
  assert.strictEqual(istaCarBits({ motor: 'M54B30' }), 'M54B30');
  ok('the banner description composes');
}

// ---- the details page's formatters ----
{
  const { istaKm, istaDetailRow, ISTA_KM_MAX } = I;

  assert.strictEqual(istaKm(null), '');
  assert.strictEqual(istaKm(undefined), '');
  assert.strictEqual(istaKm(0), '', 'zero is not a reading');
  assert.strictEqual(istaKm(-5), '');
  assert.strictEqual(istaKm(ISTA_KM_MAX), '', 'the implausible cap holds');
  assert.strictEqual(istaKm('nonsense'), '');
  assert.strictEqual(istaKm(184300), '184 300 km');
  assert.strictEqual(istaKm(999), '999 km');
  ok('kilometres format');

  // saved and read values that disagree are marked
  assert.ok(
    istaDetailRow('VIN', 'AAA', 'BBB').includes('ista-differs'),
    'a disagreement is marked'
  );
  assert.ok(
    !istaDetailRow('VIN', 'AAA', 'AAA').includes('ista-differs'),
    'agreement is not marked'
  );
  assert.ok(
    istaDetailRow('VIN', 'AAA', 'AAA').includes('ista-match'),
    'agreement is ticked'
  );
  // one side missing is a blank, not a disagreement
  assert.ok(!istaDetailRow('VIN', 'AAA', '').includes('ista-differs'));
  assert.ok(!istaDetailRow('VIN', '', 'BBB').includes('ista-differs'));
  assert.ok(istaDetailRow('VIN', '', '').includes('ista-none'));
  ok('the details rows mark what disagrees');
}

// ---- the shell is listed where the app expects it ----
{
  const html = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'index.html'),
    'utf8'
  );
  const off = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'core', 'offline-export.js'),
    'utf8'
  );
  for (const f of [
    'screens/ista/model.js',
    'screens/ista/banner.js',
    'screens/ista/skin.js',
    'screens/ista/details.js',
    'screens/ista/pages.js',
    ...ISTA_SCREEN_PARTS,
  ]) {
    assert.ok(html.includes(f), `index.html loads ${f}`);
    assert.ok(off.includes(f), `OFFLINE_SHELL carries ${f}`);
  }
  assert.ok(html.includes('css/ista-real.css'), 'index.html loads the skin');
  assert.ok(
    off.includes('css/ista-real.css'),
    'OFFLINE_SHELL carries the skin'
  );
  const apps = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'apps.js'),
    'utf8'
  );
  assert.ok(/id: 'ista'/.test(apps), 'the hub has the tile');
  ok('the shell is wired into the app');
}

// ---- the skin stays inside .ista-real (dialogs: .ixdialog) ----
{
  const css = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'css', 'ista-real.css'),
    'utf8'
  );
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = body
    .split('}')
    .map((b) => b.split('{')[0].trim())
    .filter((sel) => sel && !sel.startsWith('@') && !/^\d+%$/.test(sel));
  // split a selector list at commas outside parentheses
  const listOf = (sel) => {
    const out = [];
    let depth = 0;
    let cur = '';
    for (const c of sel) {
      if (c === '(') depth++;
      else if (c === ')') depth--;
      if (c === ',' && depth === 0) {
        out.push(cur);
        cur = '';
      } else cur += c;
    }
    out.push(cur);
    return out.map((x) => x.trim()).filter(Boolean);
  };
  // dialogs mount outside the shell, so .ixdialog is their scope
  for (const sel of selectors)
    for (const one of listOf(sel))
      assert.ok(
        /\.ista-real|\.ixdialog/.test(one),
        `every rule is scoped under .ista-real (or an ISTA dialog), but "${one}" is not`
      );
  ok('every skin rule is scoped');

  // square while another strip follows, trapezoid on the last strip
  const { istaStripClass } = I;
  assert.strictEqual(istaStripClass(true), 'irstrip-cut');
  assert.strictEqual(istaStripClass(false), 'irstrip-grid');
  assert.ok(
    /irstrip-cut[^{]*\{[^}]*clip-path/.test(body.replace(/\n/g, '')),
    'the cut strip is the one with the clip-path'
  );
  ok('the strip shape rule holds');

  // the palette sampled from the real tool
  for (const [name, value] of [
    ['--ir-teal', '#5e958f'],
    ['--ir-grey', '#c5c5c5'],
    ['--ir-head', '#4d4d4d'],
  ])
    assert.ok(
      new RegExp(`${name}:\\s*${value}`).test(body),
      `${name} is the measured ${value}`
    );
  ok('the measured palette is intact');
}

// ---- the skin's own pieces ----
{
  const { istaRealIcon, istaRealClock, istaRealVehicleLine } = I;

  // every icon is an SVG, never an emoji
  for (const n of [
    'home',
    'print',
    'wrench',
    'gear',
    'help',
    'close',
    'list',
    'star',
    'warn',
  ]) {
    const svg = istaRealIcon(n);
    assert.ok(svg.startsWith('<svg'), `${n} is an svg`);
    assert.ok(/<path/.test(svg), `${n} has a path`);
    // no emoji anywhere in the chrome
    assert.ok(
      !/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(svg),
      `${n} is drawn, not an emoji`
    );
  }
  assert.strictEqual(istaRealIcon('no-such-icon'), '');
  ok('every toolbar icon is drawn');

  assert.strictEqual(
    istaRealClock(new Date(2021, 0, 27, 17, 2, 32)),
    '27/01/2021 17:02:32',
    "the clock is in the tool's own format"
  );
  ok('the clock formats');

  // the vehicle line is positional: ten slash-separated parts, '-' if unknown
  const line = istaRealVehicleLine(
    { chassis: 'E46' },
    {
      model: "3'",
      chassis: 'E46',
      body: 'Cou',
      motor: 'M54',
      gear: 'M',
      market: 'US',
      steer: 'L',
      prod: 20020115,
    }
  );
  assert.strictEqual(line.split('/').length, 10, 'ten parts, always');
  assert.ok(line.includes('M54'), 'the engine is in it');
  assert.ok(line.includes('MANUAL'), 'the gearbox reads as a word');
  assert.ok(line.includes('LL'), 'the steering reads as LL/RL');
  assert.ok(line.endsWith('2002/01'), 'the build year and month end it');
  assert.strictEqual(
    istaRealVehicleLine(null, null),
    '',
    'nothing known, no line'
  );
  assert.strictEqual(
    istaRealVehicleLine({}, {}).split('/').length,
    10,
    'an unknown car still keeps its ten slots'
  );
  ok('the header vehicle line composes');
}

// ---- the start page's VIN check ----
{
  const { istaVinOk, istaVal } = I;
  assert.ok(istaVinOk('WBABN53422JU26661'), 'a full VIN');
  assert.ok(istaVinOk('JU26661'), 'the seven-character production number');
  assert.ok(istaVinOk(' wbabn53422ju26661 '), 'trimmed and upper-cased');
  assert.ok(!istaVinOk(''), 'nothing is not a VIN');
  assert.ok(!istaVinOk('ABC'), 'too short');
  assert.ok(!istaVinOk('WBABN53422JU266611'), 'too long');
  // I, O and Q are not VIN characters
  assert.ok(!istaVinOk('WBABN53422IU26661'), 'I is not a VIN character');
  assert.ok(!istaVinOk('WBABN53422OU26661'), 'O is not a VIN character');
  ok('the VIN box knows what a VIN is');

  assert.strictEqual(istaVal(''), '-', 'the tool writes - for nothing');
  assert.strictEqual(istaVal(null), '-');
  assert.strictEqual(istaVal(undefined), '-');
  assert.strictEqual(istaVal(0), '0', 'zero is a value, not nothing');
  assert.strictEqual(istaVal('<b>'), '&lt;b&gt;', 'values are escaped');
  ok('the - placeholder holds');
}

// ---- the details grid's four columns ----
{
  const { istaDetailColumns } = I;
  const cols = istaDetailColumns(
    { vin: 'WBABN53422JU26661', chassis: 'E46' },
    {
      model: "3'",
      chassis: 'E46',
      body: 'Cou',
      motor: 'M54',
      gear: 'M',
      market: 'US',
      steer: 'L',
      mospid: 'BN53',
      prod: 20020101,
    },
    {}
  );
  assert.strictEqual(cols.length, 4, 'four columns');
  for (const c of cols)
    assert.strictEqual(c.length, 7, 'seven fields in each column');
  // the tool's order
  assert.deepStrictEqual(
    cols.map((c) => c[0][0]),
    ['VIN', 'Series', 'Development code:', 'Sales designation'],
    'each column starts where the tool starts it'
  );
  assert.deepStrictEqual(
    cols[0].map((f) => f[0]),
    [
      'VIN',
      'Mileage:',
      'Drive type',
      'Production date',
      'Body',
      'First registration',
      'Basic version',
    ],
    "the first column is the tool's"
  );
  const flat = cols.flat();
  assert.ok(
    flat.some((f) => f[0] === 'Gearbox' && f[1] === 'MANUAL'),
    'the gearbox reads as a word'
  );
  assert.ok(
    flat.some((f) => f[0] === 'Model code' && f[1] === 'BN53'),
    'the model code comes off the catalogue decode'
  );
  // the triangle marks only a flagged field left unresolved
  assert.strictEqual(
    flat.filter((f) => f[2]).length,
    1,
    'exactly one triangle on a decoded car'
  );
  assert.strictEqual(
    flat.find((f) => f[0] === 'Sales designation')[2],
    true,
    'the unresolved flagged field carries it'
  );
  for (const label of ['Series', 'Engine', 'Body', 'Production date', 'VIN'])
    assert.strictEqual(
      flat.find((f) => f[0] === label)[2],
      false,
      `${label} came from the VIN and is NOT flagged`
    );
  // a flagged field that DID resolve loses its triangle
  const withSales = istaDetailColumns(
    { vin: 'X' },
    { model: 'X', sales: 'y' },
    {}
  ).flat();
  assert.strictEqual(
    withSales.filter((f) => f[2]).length,
    1,
    'still only the flagged field can carry one'
  );
  ok("the details grid is the tool's four columns");
}

// ---- the bottom bar is per page; arrows only on hit lists ----
{
  const { ISTA_BOTTOM, istaBottomFor } = I;
  const hasNav = (id) => istaBottomFor(id).some((b) => b.nav);

  for (const id of ['service-functions', 'product-structure', 'hit-list'])
    assert.ok(hasNav(id), `${id} steps through hits, so it keeps the arrows`);
  for (const id of [
    'vin',
    'readout',
    'details',
    'equipment',
    'fault-memory',
    'fault-pattern',
    'none',
  ])
    assert.ok(!hasNav(id), `${id} is not a hit list: no nav arrows`);
  ok('the nav arrows are only where the frames have them');

  // Vehicle details: four buttons, the first two greyed, no arrows
  assert.deepStrictEqual(
    istaBottomFor('details')
      .filter((b) => b.label)
      .map((b) => [b.label, !!b.off]),
    [
      ['Display measures plan', true],
      ['Write service history', true],
      ['Start vehicle test', false],
      ['Information search', false],
    ],
    "Vehicle details carries the frame's own four buttons"
  );
  // the VIN start page: Keyboard greyed at the left, Open operation at the right
  assert.deepStrictEqual(
    istaBottomFor('vin').map((b) => b.label || (b.spacer ? '|' : '?')),
    ['Keyboard', '|', 'Open operation']
  );
  ok("the frames' own button rows");

  // a page with nothing of its own draws no bar
  assert.deepStrictEqual(istaBottomFor('none'), []);
  assert.deepStrictEqual(istaBottomFor('no-such-page'), []);
  ok('an unknown page gets no bar');

  // every descriptor is one kind, and every button has an id to bind
  for (const [page, rows] of Object.entries(ISTA_BOTTOM))
    for (const b of rows) {
      const kinds = [b.nav, b.spacer, b.label].filter(Boolean).length;
      assert.strictEqual(kinds, 1, `${page}: one kind per descriptor`);
      if (b.label) assert.ok(b.id, `${page}/${b.label} has an id to bind`);
    }
  ok('every bottom-bar descriptor is bindable');
}

// ---- the header's values ----
{
  const { istaAscii, istaSeries, istaGearbox, istaMarket } = I;

  // the header prints ASCII ("Coupe", not "Coupé")
  assert.strictEqual(istaAscii('Coupé'), 'Coupe');
  assert.strictEqual(istaAscii('Cabriolet'), 'Cabriolet');
  assert.strictEqual(istaAscii(''), '');
  assert.strictEqual(istaAscii(null), '');
  ok('the header folds to ASCII');

  // the series, not the model name (3', not 330Ci)
  assert.strictEqual(istaSeries('330Ci'), "3'");
  assert.strictEqual(istaSeries('525i tour'), "5'");
  assert.strictEqual(istaSeries("3'"), "3'", 'an already-series name holds');
  // a name with no leading digit passes through
  assert.strictEqual(istaSeries('X5'), 'X5');
  assert.strictEqual(istaSeries(''), '');
  ok('the series comes off the model name');

  assert.strictEqual(istaGearbox({ gear: 'M' }, {}), 'MANUAL');
  assert.strictEqual(istaGearbox({ gear: 'A' }, {}), 'AUTO');
  // the saved column is tried before "-"
  assert.strictEqual(istaGearbox({}, { gear: 'A' }), 'AUTO');
  assert.strictEqual(istaGearbox({}, {}), '');
  ok('the gearbox reads as a word, from either source');

  assert.strictEqual(istaMarket({ market: 'us' }, {}), 'US');
  assert.strictEqual(istaMarket({}, { market: 'ece' }), 'ECE');
  assert.strictEqual(istaMarket({}, {}), '');
  ok('the basic version is the market');
}

// ---- Basic Features: opening a vehicle without a VIN ----
{
  const {
    istaBasicModel,
    istaBasicRoots,
    istaBasicHits,
    istaBasicValues,
    istaBasicChassis,
    istaBasicRow,
  } = I;

  // stand-in workshop extract: four type keys (three E46, one E39)
  const roots = {
    63685259: 'Model series',
    53088651: 'Development code',
    53046411: 'Body',
    53363595: 'Engine',
    53508235: 'Steering',
    63814539: 'Doors',
    '-101': 'Model month',
  };
  const chars = {
    11: "3'",
    12: "5'",
    21: 'E46',
    22: 'E39',
    31: 'COU',
    32: 'LIM',
    41: 'M54',
    42: 'M43',
    51: 'LL',
    52: 'RL',
    61: '4',
  };
  const typekeys = {
    AL01: {
      63685259: [11],
      53088651: [21],
      53046411: [31],
      53363595: [41],
      53508235: [51],
    },
    AL02: {
      63685259: [11],
      53088651: [21],
      53046411: [32],
      53363595: [42],
      53508235: [51],
      63814539: [61],
    },
    AL03: {
      63685259: [11],
      53088651: [21],
      53046411: [32],
      53363595: [41],
      53508235: [52],
    },
    DD62: {
      63685259: [12],
      53088651: [22],
      53046411: [32],
      53363595: [41],
      53508235: [51],
    },
  };
  const model = istaBasicModel(roots, typekeys, chars);
  assert.ok(model, 'the three files fold into one model');
  assert.strictEqual(model.keys.length, 4, 'one row per type key');
  ok('the characteristic tree folds');

  // a feature no type key carries is not listed
  const listed = istaBasicRoots(model).map((r) => r.label);
  assert.ok(!listed.includes('Model month'), 'a feature with no values is out');
  assert.ok(listed.includes('Doors'), 'one carried value is enough to list it');
  // the frame's rows keep its order; extras follow
  assert.deepStrictEqual(listed, [
    'Model series',
    'Development code',
    'Body',
    'Engine',
    'Steering',
    'Doors',
  ]);
  ok('the features listed are the ones the data can answer');

  // no choices yet: every value of every feature is on offer, deduped
  assert.deepStrictEqual(istaBasicValues(model, {}, '63685259'), ["3'", "5'"]);
  assert.deepStrictEqual(istaBasicValues(model, {}, '53046411'), [
    'COU',
    'LIM',
  ]);
  assert.strictEqual(istaBasicHits(model, {}).length, 4, 'Hits starts at all');

  // a value is offered when a type key carries it and every pick
  assert.deepStrictEqual(
    istaBasicValues(model, { 63685259: "5'" }, '53088651'),
    ['E39']
  );
  assert.deepStrictEqual(
    istaBasicValues(model, { 63685259: "5'" }, '53508235'),
    ['LL']
  );
  assert.strictEqual(istaBasicHits(model, { 63685259: "3'" }).length, 3);
  // two features together narrow further than either alone
  assert.deepStrictEqual(
    istaBasicValues(model, { 63685259: "3'", 53046411: 'LIM' }, '53363595'),
    ['M43', 'M54']
  );
  ok('the panes intersect over the type keys');

  // a picked feature is narrowed only by the other choices
  assert.deepStrictEqual(
    istaBasicValues(model, { 63685259: "5'" }, '63685259'),
    ["3'", "5'"],
    'the picked feature still offers every value'
  );
  ok('a pane never narrows itself');

  // one type key is the bar for Open operation, and it resolves to a chassis
  const hits = istaBasicHits(model, {
    63685259: "3'",
    53046411: 'LIM',
    53363595: 'M54',
  });
  assert.strictEqual(hits.length, 1, 'three features identify one type key');
  assert.strictEqual(istaBasicChassis(hits[0]), 'E46');
  const row = istaBasicRow(model, hits[0]);
  assert.strictEqual(row.typeKey, 'AL03');
  assert.strictEqual(row.chassis, 'E46');
  assert.strictEqual(row.motor, 'M54');
  ok('one type key opens as a chassis');

  // a combination nobody built is 0 hits rather than an invented car
  assert.strictEqual(
    istaBasicHits(model, { 63685259: "5'", 53363595: 'M43' }).length,
    0,
    'an impossible combination matches nothing'
  );
  ok('an impossible combination yields no hits');

  // without the files the model is null, and the page says so
  assert.strictEqual(istaBasicModel(null, typekeys, chars), null);
  assert.strictEqual(istaBasicModel(roots, null, chars), null);
  assert.deepStrictEqual(istaBasicRoots(null), []);
  assert.deepStrictEqual(istaBasicHits(null, {}), []);
  ok('a missing extract is null, not an empty picker');
}

// ---- one row per control unit slot; faults light only the installed unit ----
{
  const { istaSlots, istaSlotFor } = I;
  const config = {
    sections: [
      {
        name: 'Engine',
        ecus: [
          { code: 'MS420', sgbd: 'ms420ds0', group: 'D_0012', label: 'MS42' },
          { code: 'MS430', sgbd: 'ms430ds0', group: 'D_0012', label: 'MS43' },
          { code: 'MS450', sgbd: 'ms450ds0', group: 'D_0012', label: 'MS45.1' },
        ],
      },
      {
        name: 'Body',
        ecus: [
          { code: 'LSZ', sgbd: 'lsz', group: 'D_00E8', label: 'Light switch' },
          { code: 'IHKA', sgbd: 'ihka46', group: 'D_005B', label: 'Climate' },
        ],
      },
    ],
  };

  // three engine candidates are one slot
  const cold = istaSlots(config, null, null);
  assert.strictEqual(cold.length, 3, 'three slots, not five rows');
  const eng = cold.find((x) => x.id === 'D_0012');
  assert.strictEqual(eng.candidates.length, 3, 'the slot holds its candidates');
  assert.strictEqual(eng.state, 'unread', 'nothing read it yet');
  // it must not borrow a candidate's name before a read
  assert.ok(
    !/MS4[0-9]/.test(eng.name),
    `an unidentified slot does not claim a variant (got ${eng.name})`
  );
  assert.strictEqual(eng.name, 'Engine', 'it reads as its family');
  ok('candidates for one slot collapse to one row');

  // a scan that found one engine names the slot and lights only it
  const faults = {
    kind: 'faults',
    modules: [
      { sgbd: 'ms450ds0', via: 'ms450ds0', label: 'MS45.1', codes: [{}, {}] },
    ],
    silent: [{ target: 'ihka46', label: 'Climate' }],
  };
  const warm = istaSlots(config, faults, null);
  const e2 = warm.find((x) => x.id === 'D_0012');
  assert.strictEqual(e2.abbr, 'MS450', 'the slot takes the identified name');
  assert.strictEqual(e2.name, 'MS45.1');
  assert.strictEqual(e2.sgbd, 'ms450ds0');
  assert.strictEqual(e2.state, 'faults');
  assert.strictEqual(e2.faults, 2);
  // no sibling inherits it
  assert.deepStrictEqual(
    warm.filter((x) => x.state === 'faults').map((x) => x.abbr),
    ['MS450'],
    'only the installed engine is amber'
  );
  assert.strictEqual(
    warm.find((x) => x.id === 'D_005B').state,
    'silent',
    'a module that did not answer is red'
  );
  assert.strictEqual(
    warm.find((x) => x.id === 'D_00E8').state,
    'unread',
    'a module nobody asked is grey, not green'
  );
  ok('the read names the slot, and lights only it');

  // an identification names the slot even with no fault scan
  const idOnly = istaSlots(config, null, {
    kind: 'ident',
    modules: [
      { sgbd: 'ms430ds0', via: 'ms430ds0', ident: { SG_VARIANTE: 'X' } },
    ],
  });
  const e3 = idOnly.find((x) => x.id === 'D_0012');
  assert.strictEqual(e3.abbr, 'MS430', 'the identification names it');
  assert.ok(e3.ident, 'and its identification is carried');
  assert.strictEqual(e3.state, 'unread', 'but its fault memory is unread');
  ok('an identification alone names the slot');

  // every candidate maps back to its slot
  assert.strictEqual(istaSlotFor(warm, 'ms420ds0').id, 'D_0012');
  assert.strictEqual(istaSlotFor(warm, 'ms450ds0').id, 'D_0012');
  assert.strictEqual(istaSlotFor(warm, 'nope'), null);
  ok('any candidate resolves to its slot');

  // a bus-map box listing two groups is one control unit
  const split = {
    sections: [
      {
        name: 'Engine',
        ecus: [
          { code: 'MS450', sgbd: 'ms450ds0', group: 'D_0012', label: 'MS45.1' },
          { code: 'ME9', sgbd: 'me9n45', group: 'D_MOTOR', label: 'ME9.2' },
        ],
      },
      {
        name: 'Transmission',
        ecus: [
          { code: 'GS20', sgbd: 'ags732', group: 'D_0032', label: 'GS20' },
        ],
      },
    ],
  };
  const tree = {
    ecus: [
      { name: 'DME', addr: 18, groups: ['d_motor', 'd_0012'], bus: 'FACAN' },
      { name: 'EGS', addr: 50, groups: ['d_0032'], bus: 'FACAN' },
    ],
  };

  // read nothing: two slots, not three, and each named by the map
  const cold2 = istaSlots(split, null, null, tree);
  assert.strictEqual(cold2.length, 2, 'the two engine groups are one slot');
  assert.strictEqual(
    cold2[0].abbr,
    'DME',
    "the map's abbreviation, not D_0012"
  );
  assert.strictEqual(cold2[1].abbr, 'EGS');
  ok('the bus map merges the groups it files under one box');

  // identified: the slot takes the variant's name, no leftover group row
  const warm2 = istaSlots(
    split,
    {
      kind: 'faults',
      modules: [{ sgbd: 'ms450ds0', codes: [{}] }],
      silent: [],
    },
    null,
    tree
  );
  assert.strictEqual(warm2.length, 2, 'still two slots');
  const dme = warm2.find((x) => x.box && x.box.name === 'DME');
  assert.strictEqual(dme.abbr, 'MS450', 'the slot takes the identified name');
  assert.strictEqual(dme.state, 'faults');
  assert.strictEqual(
    warm2.filter((x) => /^D_/.test(x.abbr)).length,
    0,
    'no group-file placeholder survives beside an identified unit'
  );
  ok('an identified slot leaves no group row behind');

  // with no map the groups stand alone
  assert.strictEqual(
    istaSlots(split, null, null, null).length,
    3,
    'without a map, a group is a slot'
  );
  ok('no map means no merging');
}

// ---- the bus map: hover panel, click only selects ----
{
  const { istaEcuTip } = I;
  const box = { name: 'LM', addr: 0x70, bus: 'KCAN', col: 6, row: 6 };
  const slot = {
    abbr: 'LM',
    name: 'Light module',
    ident: {
      SG_VARIANTE: 'LM_AHL_2',
      BMW_NUMMER: '9154943',
      HARDWARE_NUMMER: '99',
      SERIENNUMMER: '000058790',
    },
  };
  const html = istaEcuTip(box, slot);

  // one row per line, nine of them, in the tool's order
  const rows = [...html.matchAll(/irtip-k">([^<]*)</g)].map((m) => m[1]);
  assert.deepStrictEqual(rows, [
    'Address',
    'Group type',
    'Name',
    'Variant',
    'Part number',
    'Hardware number',
    'Serial number',
    'Data bus',
    'Tree coordinates',
  ]);
  const vals = [...html.matchAll(/irtip-v">([^<]*)</g)].map((m) => m[1]);
  assert.strictEqual(vals[0], '0x70', 'the address is hex');
  // Group type and Name are separate values
  assert.strictEqual(vals[1], 'LM');
  assert.strictEqual(vals[2], 'Light module');
  assert.ok(!/LM.*Light module/.test(vals[1]), 'they are not concatenated');
  assert.strictEqual(vals[3], 'LM_AHL_2', 'the variant comes off the ident');
  assert.strictEqual(vals[4], '9154943');
  assert.strictEqual(vals[7], 'KCAN');
  assert.strictEqual(vals[8], '6 / 6');
  // an unread control unit names itself and shows "-" for the rest
  const cold = istaEcuTip(box, null);
  assert.strictEqual(
    [...cold.matchAll(/irtip-k">/g)].length,
    9,
    'all nine rows draw even unread'
  );
  assert.ok(/irtip-v">-</.test(cold), 'unknown values read as -');
  ok("the hover panel is the tool's nine rows, one per line");

  // a click only selects; Call up ECU functions opens the window
  const tree = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'tree', 'screen.js'),
    'utf8'
  );
  const guard = tree.slice(
    tree.indexOf('const open = () => {'),
    tree.indexOf('ecuTreeModuleSheet(car, box.ecu, st, hit);')
  );
  assert.ok(
    /istaSkinOn\(\)/.test(guard) && /return/.test(guard),
    'the tree sheet returns early while the workshop skin is up'
  );
  ok('a click on the map selects, and opens nothing');
}

// ---- Repair/maintenance resolves to the repair screen ----
{
  const fn = {
    variant: 'kombi46',
    reads: [
      {
        title: 'Supply, instrument cluster',
        items: [
          {
            title: 'Terminal 15',
            job: 'STATUS_IO_LESEN',
            args: '',
            results: [{ name: 'STAT_KL15_EIN', title: 'Terminal 15' }],
          },
        ],
      },
      { title: 'Empty group', items: [] },
    ],
    acts: [
      {
        title: 'General functions',
        items: [
          {
            title: 'Fuel gauge',
            job: 'STEUERN_ANZEIGE',
            args: 'TANKINHALT;25',
            ms: 5000,
          },
        ],
      },
    ],
  };
  const lists = I.istaEcuFnLists(fn);
  assert.strictEqual(lists.read.length, 1, 'an empty group is not listed');
  assert.strictEqual(lists.read[0].items[0].job, 'STATUS_IO_LESEN');
  assert.strictEqual(lists.write[0].items[0].args, 'TANKINHALT;25');
  assert.deepStrictEqual(I.istaEcuFnLists(null), { read: [], write: [] });
  ok('the window takes its groups from the tool data');
  const rows = I.istaEcuFnRows(lists.read[0].items[0], [
    { STAT_KL15_EIN: 1, JOB_STATUS: 'OKAY' },
  ]);
  assert.deepStrictEqual(rows, [['Terminal 15', '1']]);
  const unit = I.istaEcuFnRows(
    {
      title: 'x',
      results: [
        { name: 'STAT_TANKINHALT_WERT', title: 'Fuel level', unit: 'l' },
      ],
    },
    [{ STAT_TANKINHALT_WERT: 42.5 }]
  );
  assert.deepStrictEqual(unit, [['Fuel level', '42.5 l']]);
  const missing = I.istaEcuFnRows(lists.read[0].items[0], [{ OTHER: 1 }]);
  assert.deepStrictEqual(missing, [['Terminal 15', '-']]);
  const undeclared = I.istaEcuFnRows({ title: 'y', results: [] }, [
    { _TEL_ANTWORT: [1], STAT_A: 'on', JOB_STATUS: 'OKAY' },
  ]);
  assert.deepStrictEqual(undeclared, [
    ['STAT_A', 'on'],
    ['Job status', 'OKAY'],
  ]);
  ok('a run maps each declared result by name, with its unit');
}

// The control unit list sorts faults, clean, silent, never read; stable within each.
{
  const order = I.istaUnitListOrder([
    { abbr: 'A', state: 'unread' },
    { abbr: 'B', state: 'ok' },
    { abbr: 'C', state: 'faults' },
    { abbr: 'D', state: 'silent' },
    { abbr: 'E', state: 'ok' },
    { abbr: 'F', state: 'faults' },
  ]).map((s) => s.abbr);
  assert.deepStrictEqual(order, ['C', 'F', 'B', 'E', 'D', 'A']);
  assert.deepStrictEqual(I.istaUnitListOrder([]), []);
  ok('the control unit list puts fault memories first');
}

// A button with a handler is enabled; the fault table waits for English texts.
{
  const screen = istaScreenSource();
  const bar = screen.slice(
    screen.indexOf('function istaBottomBar('),
    screen.indexOf('function istaRealChromeBars(')
  );
  assert.ok(/off: !fn,/.test(bar), 'a button with a handler is on');
  assert.ok(
    !/!!b\.off \|\| !fn/.test(bar),
    "the model's off flag no longer pins a bound button shut"
  );
  const faults = screen.slice(
    screen.indexOf("if (s.page === 'fault-memory') {"),
    screen.indexOf('const draw = () => {')
  );
  assert.ok(
    /await loadFaultDb\(\)/.test(faults),
    'the fault table waits for the English fault texts'
  );
  ok('the fault memory buttons bind, and the names load in English');
}

// The shell's repair opener is defined under its real name.
{
  const screen = istaScreenSource();
  const branch = screen.slice(
    screen.indexOf("if (s.page === 'repair') {"),
    screen.indexOf("if (s.page === 'details') {")
  );
  assert.ok(branch, 'the repair page has a branch');
  assert.ok(
    /showRepair\(host, car, chassis, s\.id\)/.test(branch),
    'it calls showRepair with the host and the level-3 tab as the view'
  );
  assert.ok(
    !/istaRepairShow/.test(screen),
    'no call to a repair entry point that does not exist'
  );
  // the repair screen's views are keyed by the level-3 tab ids
  const repair = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'repair', 'screen.js'),
    'utf8'
  );
  assert.ok(
    /id: 'product-structure'/.test(repair) && /id: 'text-search'/.test(repair),
    "the repair views use the shell's own tab ids"
  );
  for (const [tab, sub, sub3] of [
    ['management', 'repair', 'product-structure'],
    ['management', 'repair', 'text-search'],
  ]) {
    const leaf = I.istaSub3(tab, sub, sub3);
    assert.ok(leaf && leaf.page === 'repair', `${sub3} routes to the manual`);
  }
  ok('the repair seam resolves to the browser that shipped');
}

// ---- the fault detail dialog shows what the module returned ----
{
  const { istaEnvFind, istaFaultRows } = I;

  // columns are found by label text, which varies by SGBD
  const pairs = [
    ['km-Stand', '108032'],
    ['Fault-onset time', '14779076 Sek.'],
    ['Batteriespannung', '12.4 V'],
    ['Aussentemperatur', '18 C'],
    ['Drehzahl', '820 1/min'],
    ['Something the build has no label for', '7'],
  ];
  assert.strictEqual(istaEnvFind(pairs, /km|laufleistung/i), '108032');
  assert.strictEqual(istaEnvFind(pairs, /zeit|time/i), '14779076 Sek.');
  assert.strictEqual(istaEnvFind(pairs, /spannung|voltage/i), '12.4 V');
  assert.strictEqual(istaEnvFind(pairs, /drehzahl|rpm/i), '820 1/min');
  assert.strictEqual(istaEnvFind(pairs, /nothing matches this/i), '');
  assert.strictEqual(istaEnvFind(null, /x/), '', 'no rows, no value');
  ok('an ambient column is found by what its label says');

  // a scanned fault carries its module; a looked-up one says "not read on this car"
  global.faultFields = (c) => ({
    code: String(c.F_ORT_TEXT || '').split(' ')[0],
    name: c.F_ORT_TEXT || '',
    present: /momentan vorhanden/.test(c.F_VORHANDEN_TEXT || ''),
    count: c.F_HFK || '',
  });
  global.envPairs = (c) => {
    const out = [];
    for (let i = 1; i <= 8; i++) {
      const t = c[`F_UW${i}_TEXT`];
      if (t == null) continue;
      out.push([t, `${c[`F_UW${i}_WERT`]} ${c[`F_UW${i}_EINH`] || ''}`.trim()]);
    }
    return out;
  };
  const read = istaFaultRows({
    modules: [
      {
        sgbd: 'ms450ds0',
        label: 'MS45.1',
        codes: [
          {
            F_ORT_TEXT: '2761 Secondary air',
            F_VORHANDEN_TEXT: 'Fehler momentan vorhanden',
            F_UW1_TEXT: 'km-Stand',
            F_UW1_WERT: 108032,
            F_UW1_EINH: 'km',
            F_UW2_TEXT: 'Batteriespannung',
            F_UW2_WERT: 12.4,
            F_UW2_EINH: 'V',
          },
        ],
      },
    ],
  });
  assert.strictEqual(read.length, 1);
  assert.strictEqual(read[0].sgbd, 'ms450ds0', 'a read fault knows its module');
  assert.strictEqual(read[0].km, '108032', 'and its mileage');
  assert.strictEqual(read[0].present, true, 'and whether it is there now');
  ok('a read fault carries what the dialog needs');

  // mileage is its own result (F_UW_KM)
  const { istaFaultKm } = I;
  assert.strictEqual(
    istaFaultKm({ F_UW_KM: '372336' }, []),
    '372336',
    "the module's own flat F_UW_KM is the reading"
  );
  assert.strictEqual(
    istaFaultKm({ F_UW_KM: '372336' }, [['km-Stand', '1']]),
    '372336',
    'and it wins over an ambient row'
  );
  assert.strictEqual(
    istaFaultKm({ F_KM_STAND: '108032 km' }, []),
    '108032',
    "the DME's other spellings count, digits only"
  );
  // a module with no mileage result reports none (no odometer fallback)
  assert.strictEqual(
    istaFaultKm({ F_HEX_CODE: 'BE', F_ORT_NR: '190' }, []),
    '',
    'a module with no mileage result reports none'
  );
  // CKM coding flags merely contain "km" and are not readings
  assert.strictEqual(
    istaFaultKm({ F_LENKM_ENA: '1', F_ZYKL_TIPP_BLK_CKM: '3' }, []),
    '',
    'a result that merely mentions km is not a mileage'
  );
  // a mileage in the freeze frame still counts
  assert.strictEqual(
    istaFaultKm({}, [['km-Stand', '108032 km']]),
    '108032',
    'an ambient mileage row is still read'
  );
  ok('the mileage comes off the flat result, not the ambient labels');

  delete global.faultFields;
  delete global.envPairs;
}

// ---- Class is blank: the wire data has no classification ----
{
  const src = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'ista', 'faults.js'),
    'utf8'
  );
  assert.ok(
    /Class is blank, as in ISTA/.test(src),
    'the Class column says why it is blank'
  );
  assert.ok(
    /XEP_FAULTCODES\.WEIGHTING/.test(src),
    'and names the one field that does carry a classification'
  );
  ok('the blank Class column carries its reason');
}

// ---- the procedure lookup strips the code from "CODE Name" ----
{
  const data = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'lookup', 'data.js'),
    'utf8'
  );
  const m = /const LOOKUP_CODE_PREFIX_RE = (\/.*\/[a-z]*);/.exec(data);
  assert.ok(m, 'the code prefix is stripped before the name is slugged');
  const re = eval(m[1]);
  const strip = (t) => t.replace(re, '').trim();

  assert.strictEqual(
    strip('2761 Secondary air system'),
    'Secondary air system'
  );
  assert.strictEqual(strip('27C3 Oil level sensor'), 'Oil level sensor');
  assert.strictEqual(strip('BE Instrument cluster'), 'Instrument cluster');
  assert.strictEqual(strip('P0171 Mixture too lean'), 'Mixture too lean');
  // a component name starting with a number keeps it
  assert.strictEqual(strip('4 wheel drive'), '4 wheel drive');
  assert.strictEqual(strip('3 series'), '3 series');
  // a name with no code is unchanged
  assert.strictEqual(strip('Secondary air system'), 'Secondary air system');
  ok('the fault code comes off before the name is matched');
}

// ---- the control unit window's tabs are whole words ----
{
  const win = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'ista', 'ecuwin.js'),
    'utf8'
  );
  for (const label of [
    'Identification',
    'Diagnosis scan',
    'Component triggering',
  ])
    assert.ok(win.includes(`'${label}'`), `the ${label} tab reads as words`);
  assert.ok(
    !/Component trig-|Software infor-/.test(win),
    'no hyphenated fragment survives'
  );
  // no programming tab
  assert.ok(
    !win.includes("'Software information'"),
    'no Software information tab'
  );
  ok(
    "the window's tab labels are whole words, and the programming tab is gone"
  );
}

// ---- the test plan store: one per car, persisted ----
{
  const {
    ISTA_PLAN_KEY,
    istaPlanRows,
    istaPlanAdd,
    istaPlanSet,
    istaPlanSetState,
    istaPlanClear,
    istaPlanSort,
    istaPlanGroupRows,
    istaAblUrls,
  } = I;

  istaPlanClear('car-a');
  istaPlanClear('car-b');
  assert.deepStrictEqual(istaPlanRows('car-a'), [], 'a new car has no plan');

  const added = istaPlanAdd('car-a', [
    {
      id: 'ABL-DIT-B1362_D6LDF',
      title: 'Charging pressure sensor',
      component: 'Charging pressure sensor',
      priority: 4,
      fault: '0041AA',
    },
    {
      id: 'ABL-DIT-B6450_50018',
      title: 'Washer jet heating',
      component: 'Washer jet heating',
      priority: 3,
    },
  ]);
  assert.strictEqual(added, 2, 'both rows landed');
  assert.strictEqual(istaPlanRows('car-a').length, 2);
  assert.deepStrictEqual(istaPlanRows('car-b'), [], 'the other car is clean');
  ok('a plan is per car');

  // the same module from a second fault is one row
  const again = istaPlanAdd('car-a', [
    { id: 'ABL-DIT-B1362_D6LDF', title: 'Charging pressure sensor' },
  ]);
  assert.strictEqual(again, 0, 'a module already in the plan is not re-added');
  assert.strictEqual(istaPlanRows('car-a').length, 2);
  ok('a plan holds one row per module');

  // Calculate test plan replaces the plan for the picked fault, never appends
  istaPlanSetState('car-a', 'ABL-DIT-B1362_D6LDF', 'performed');
  const now = istaPlanSet('car-a', [
    {
      id: 'ABL-DIT-B1362_D6LDF',
      title: 'Charging pressure sensor',
      component: 'Charging pressure sensor',
      priority: 4,
      fault: '0041AA',
    },
    {
      id: 'ABL-DIT-NEW_ONE',
      title: 'Ambient pressure sensor',
      component: 'Ambient pressure sensor',
      priority: 2,
      fault: '0041AA',
    },
  ]);
  assert.strictEqual(now, 2, 'the plan is exactly what was calculated');
  assert.deepStrictEqual(
    istaPlanRows('car-a').map((r) => r.id),
    ['ABL-DIT-B1362_D6LDF', 'ABL-DIT-NEW_ONE'],
    "the other fault's row is gone, not appended behind"
  );
  // finished verdicts survive a recalculation
  assert.strictEqual(
    istaPlanRows('car-a').find((r) => r.id === 'ABL-DIT-B1362_D6LDF').state,
    'performed',
    'a carried-over row keeps the state its run left it in'
  );
  assert.strictEqual(
    istaPlanRows('car-a').find((r) => r.id === 'ABL-DIT-NEW_ONE').state,
    'none',
    'a newly calculated row starts not called'
  );
  // a fault with no linked procedure empties the plan
  assert.strictEqual(istaPlanSet('car-a', []), 0);
  assert.deepStrictEqual(istaPlanRows('car-a'), [], 'and the plan is empty');
  assert.deepStrictEqual(istaPlanRows('car-b'), [], 'car-b never moved');
  ok('Calculate test plan replaces the plan, keeping finished verdicts');

  // put car-a back the way the checks below expect it
  istaPlanSet('car-a', [
    {
      id: 'ABL-DIT-B6450_50018',
      title: 'Washer jet heating',
      component: 'Washer jet heating',
      priority: 3,
    },
    {
      id: 'ABL-DIT-B1362_D6LDF',
      title: 'Charging pressure sensor',
      component: 'Charging pressure sensor',
      priority: 4,
      fault: '0041AA',
    },
  ]);

  // Priority sorts; equal priorities keep their order
  const sorted = istaPlanSort(istaPlanRows('car-a'));
  assert.deepStrictEqual(
    sorted.map((r) => r.priority),
    [3, 4],
    'ascending by default, as the header arrow says'
  );
  assert.deepStrictEqual(
    istaPlanSort(istaPlanRows('car-a'), true).map((r) => r.priority),
    [4, 3],
    'the header flips it'
  );
  ok('Priority sorts both ways');

  // rows group by component; the heading carries the priority
  const groups = istaPlanGroupRows(sorted);
  assert.deepStrictEqual(
    groups.map((g) => [g.title, g.priority, g.rows.length]),
    [
      ['Washer jet heating', 3, 1],
      ['Charging pressure sensor', 4, 1],
    ]
  );
  ok('the plan groups under its components');

  // a run writes its verdict back into the row the plan draws
  istaPlanSetState('car-a', 'ABL-DIT-B1362_D6LDF', 'performed');
  const after = istaPlanRows('car-a').find(
    (r) => r.id === 'ABL-DIT-B1362_D6LDF'
  );
  assert.strictEqual(after.state, 'performed');
  istaPlanSetState('car-a', 'ABL-DIT-B1362_D6LDF', 'canceled');
  assert.strictEqual(
    istaPlanRows('car-a').find((r) => r.id === 'ABL-DIT-B1362_D6LDF').state,
    'canceled',
    'a cancelled run says so rather than staying performed'
  );
  ok('a run records its state on the row');

  // persisted under the Settings key a reload reads
  assert.ok(
    store[ISTA_PLAN_KEY] && store[ISTA_PLAN_KEY]['car-a'],
    'the plan is in Settings, not only in memory'
  );
  ok('the plan survives a reload');

  // the local extract is tried before the dataset
  const urls = istaAblUrls('ABL-DIT-B1362_D6LDF.json.gz');
  assert.ok(/data\/ista\/abl\//.test(urls[0]), urls[0]);
  assert.ok(/^https:\/\//.test(urls[1]), urls[1]);
  ok('a module is looked for locally first');

  istaPlanClear('car-a');
  assert.deepStrictEqual(istaPlanRows('car-a'), [], 'clearing empties it');
  ok('a plan can be cleared');
}

// ---- Calculate test plan is bound ----
{
  const model = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'ista', 'model.js'),
    'utf8'
  );
  const screen = istaScreenSource();
  assert.ok(
    /'fault-memory':[\s\S]*?id: 'calc-plan'/.test(model),
    'the fault page offers Calculate test plan'
  );
  assert.ok(
    /'calc-plan':\s*picked/.test(screen),
    'the page binds it, and only with a fault picked'
  );
  assert.ok(
    /istaCalcPlan\(picked, car, chassis\)/.test(screen),
    'it resolves the procedures of the picked fault'
  );
  // it replaces the plan, never appends
  assert.ok(
    /istaPlanSet\(car, rows\)/.test(screen),
    "it makes that car's plan the picked fault's rows"
  );
  assert.ok(
    !/'calc-plan':[\s\S]{0,900}?istaPlanAdd\(/.test(screen),
    'and never appends to what was already there'
  );
  assert.ok(
    /istaGo\('service-plan', 'test-plan', null\)/.test(screen),
    'and lands on the Test plan, where Display is the next press'
  );
  ok('Calculate test plan is wired end to end');

  // the module window's own bottom row, in the frames' order
  const { ISTA_BOTTOM } = I;
  assert.deepStrictEqual(
    ISTA_BOTTOM.abl.map((b) => b.label || (b.spacer ? '|' : '')),
    ['Back', 'Measuring devices', 'Keyboard', '|', 'Full Screen', 'Continue'],
    "the running module's row is the frames' six"
  );
  // the two that need a measuring device are greyed
  assert.ok(
    ISTA_BOTTOM.abl.find((b) => b.id === 'devices').off,
    'Measuring devices is greyed'
  );
  ok("the module window's bottom row matches the frames");
}

// ---- the module window draws what the engine asks for ----
{
  const { istaAblStepHtml, istaAblDocPanes } = I;

  // a message keeps its blank lines as paragraph gaps
  const msg = istaAblStepHtml({
    kind: 'message',
    text: 'Compare setpoints and actual values\n\nBoost pressure: 1034 mbar',
  });
  assert.ok(msg.includes('Compare setpoints and actual values'), msg);
  assert.ok(msg.includes('irabl-gap'), 'the blank line is a gap, not lost');

  // a selection is numbered badges beside their texts
  const sel = istaAblStepHtml({
    kind: 'selection',
    prior: 'Selection:',
    choices: [
      { label: '1', text: 'Check lines and plug connections' },
      { label: '2', text: 'Check boost pressure sensor' },
    ],
  });
  assert.ok(/data-pick="1"[\s\S]*?Check lines/.test(sel), sel);
  assert.ok(/data-pick="2"/.test(sel));
  ok('a message and a selection draw the way the frames do');

  // measurement step: entry with unit, setpoint question, Notice box
  const val = istaAblStepHtml(
    {
      kind: 'value',
      instruction: 'Voltage measurement\n\nTest probe 1 (+):\nA_LDF',
      question:
        'Setpoint: 1.1-1.5 V\n\nWas the setpoint reached?\n\n' +
        'Note: The measured voltage is mainly dependent on the current ' +
        'altitude above sea level.',
      unit: 'V',
      manual: true,
    },
    { value: '1.3' }
  );
  assert.ok(/class="irabl-in" value="1.3"/.test(val), val);
  assert.ok(val.includes('>V</span>'), 'the unit sits beside the box');
  assert.ok(val.includes('Setpoint: 1.1-1.5 V'), 'the setpoint is shown');
  assert.ok(val.includes('Was the setpoint reached?'));
  assert.ok(val.includes('Notice!'), 'the Note became the Notice box');
  assert.ok(
    /irabl-note-b">The measured voltage/.test(val),
    'and the word Note itself is not repeated inside it'
  );
  assert.ok(/data-pick="1"[\s\S]*?Yes/.test(val), 'Yes is 1');
  assert.ok(/data-pick="2"[\s\S]*?No/.test(val), 'No is 2');
  ok('the measurement step draws its box, setpoint, Notice and Yes/No');

  // a job on the bus draws the progress box
  const busy = istaAblStepHtml(null, { busy: true });
  assert.ok(busy.includes('Ongoing background process'), busy);
  assert.ok(busy.includes('It will take a moment...'), busy);
  ok('a job draws the frames progress box');

  // the right-hand tabs show the module's documents, or say there are none
  const panes = istaAblDocPanes([
    { name: 'Ladedruckregelung_DDE', info: 'Schaltplan', slot: 0 },
    { name: '', info: 'Funktionsbeschreibung', slot: 1 },
  ]);
  assert.deepStrictEqual(
    panes.map((p) => [p.label, !!p.doc]),
    [
      ['Wiring Diagram', true],
      ['Functional Description', true],
    ]
  );
  assert.strictEqual(
    istaAblDocPanes([])[0].doc,
    null,
    'a module with no diagram leaves the tab empty rather than guessing'
  );
  ok("the document tabs take the module's own two documents");
}

// ---- a box answers to more than one group name ----
{
  const { istaSlots } = I;
  const cfg = {
    sections: [
      {
        name: 'Body',
        ecus: [
          { code: 'zke5', label: 'ZKE5', sgbd: 'zke5', group: 'D_ZKE_GM' },
        ],
      },
    ],
  };
  const tree = {
    ecus: [{ name: 'ZKE', addr: 0, groups: ['D_0000', 'D_ZKE_GM'] }],
  };
  const under = (via, codes) =>
    istaSlots(
      cfg,
      {
        kind: 'faults',
        modules: [{ sgbd: 'zke5_s12', via, label: 'ZKE', codes: codes || [] }],
        silent: [],
      },
      null,
      tree
    )[0];

  assert.strictEqual(
    under('d_0000').state,
    'ok',
    'the alias the sweep actually used must match'
  );
  assert.strictEqual(
    under('d_0000').sgbd,
    'zke5_s12',
    'and the slot takes the variant the car reported'
  );
  assert.strictEqual(
    under('d_zke_gm').state,
    'ok',
    'the config name must still match'
  );
  assert.strictEqual(under('d_0000', [{}]).state, 'faults');
  // a module nothing reached is unread, not "ok"
  const none = istaSlots(
    cfg,
    { kind: 'faults', modules: [], silent: [] },
    null,
    tree
  )[0];
  assert.strictEqual(none.state, 'unread');
  ok('a slot matches any group name its bus-map box carries');
}

// ---- the facts a validity rule tests ----
{
  // the diagnosis gate passes the build date as a number
  const screen = istaScreenSource();
  const diag = screen.slice(
    screen.indexOf('async function istaDiagLoad'),
    screen.indexOf('async function istaDiagBody')
  );
  assert.ok(
    diag.includes('await techDataVehicleFacts(car, chassis)'),
    'the diagnosis gate takes its facts from the one builder'
  );
  assert.ok(!/ym:\s*`/.test(diag), 'no string-shaped date');
  ok("the diagnosis gate reads the build date in the evaluator's shape");

  // the wiring gate reads the same field in the same shape
  const wiring = screen.slice(
    screen.indexOf('async function istaWiringFacts'),
    screen.indexOf('async function istaWiringValid')
  );
  assert.ok(
    wiring.includes('await techDataVehicleFacts(car, chassis)'),
    'one facts builder'
  );
  assert.ok(
    !/car\.(built|buildDate|date)\b/.test(wiring),
    'no field the Garage never stores'
  );
  assert.ok(!/istaSlotsFor/.test(screen), 'no call to an undefined loader');
  ok('the wiring gate builds its facts the same way');

  // the coding tabs gate on a function probe (istaProbe wants a function)
  assert.ok(
    screen.includes('istaProbe(() => chassisHasCoding(chassis))'),
    'the coding probe is a thunk'
  );
  assert.ok(!screen.includes('istaProbe(chassisHasCoding('));
  ok('Conversion/Remove coding gate on a real probe');

  // a car from Basic Features stores no build date rather than ''
  assert.ok(
    !screen.includes("prod: `${row._year || ''}${row._month || ''}`"),
    'an unknown build date is left out of the Garage record'
  );
  ok('Basic Features does not save a dateless car as dated');

  // the ECU window identifies the slot first; sends nothing if none answers
  const win = screen.slice(
    screen.indexOf('async function istaOpenEcuWindow'),
    screen.indexOf('function istaTestLive') > 0
      ? screen.indexOf('async function istaOpenEcuWindow') + 6000
      : undefined
  );
  assert.ok(win.includes('webResolveVariant(g)'), 'the group is probed');
  assert.ok(win.includes('if (!identified)'), 'an unidentified slot refuses');
  assert.ok(
    win.includes('control unit not identified: run Identification first'),
    'and says why'
  );
  assert.ok(win.includes('notice: identified'), 'the window carries a notice');
  const probe = win.indexOf('webResolveVariant(g)');
  const guess = win.indexOf('candidates[0]');
  assert.ok(probe > 0 && guess > probe, 'the candidate is the LAST resort');
  ok('the ECU window identifies a control unit before it sends anything');

  // the order's SA codes stay on the Garage record for the validity rules
  assert.ok(
    screen.includes('garageUpdateCar(car.id, { sa: istaOrderWords(got) })'),
    'the shell equipment page keeps the order words'
  );
  // hasSA searches the order's SA codes, E words and HO words alike
  assert.deepStrictEqual(
    I.istaOrderWords({
      codes: ['403', '205'],
      fa: { ewort: ['E123'], howort: ['H456', '403'] },
    }),
    ['403', '205', 'E123', 'H456']
  );
  assert.deepStrictEqual(I.istaOrderWords({ codes: ['403'] }), ['403']);
  assert.deepStrictEqual(I.istaOrderWords(null), []);
  const details = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'ista', 'details.js'),
    'utf8'
  );
  assert.ok(
    details.includes('istaOrderWords(got)'),
    'so does the classic equipment page'
  );
  ok("the order's option codes stay with the car");
}

// ---- the ECU window's identification values ----
{
  // a year the module did not report is not printed
  const v = (ident) => I.istaIdentValue(ident, ['DATUM']);
  assert.strictEqual(v({ ID_DATUM_KW: '12', ID_DATUM_JAHR: '1' }), 'KW 12/01');
  assert.strictEqual(
    v({ ID_DATUM_KW: '12', ID_DATUM_JAHR: 2001 }),
    'KW 12/2001'
  );
  assert.strictEqual(v({ ID_DATUM_KW: '12' }), 'KW 12');
  assert.strictEqual(v({ ID_DATUM_KW: '12', ID_DATUM_JAHR: '' }), 'KW 12');
  assert.strictEqual(v({ DATUM: '25.09.2001' }), '25.09.2001');
  ok('a calendar-week build date never invents a year');
}

// ---- the control unit list repaints by slot ----
{
  // rows are sorted by state, so a repaint finds each row by its slot name
  const tables = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'ista', 'tables.js'),
    'utf8'
  );
  assert.ok(tables.includes('data-slot="${esc(s.id'), 'rows carry the id');
  const screen = istaScreenSource();
  const paint = screen.slice(
    screen.indexOf('function istaPaintStates'),
    screen.indexOf('async function showIsta')
  );
  assert.ok(paint.includes("getAttribute('data-slot')"));
  assert.ok(!paint.includes('istaUnitListOrder'), 'no re-sort on repaint');
  ok('the unit list repaints each row from its own slot');
}

// ---- feature detection ----
{
  // an equipment leaf runs its linked ABL-IDE module; verdicts stay on the scan
  const screen = istaScreenSource();
  assert.ok(screen.includes('function istaAblRunner('), 'one runner');
  assert.ok(
    screen.includes('runner: fake || istaAblRunner(car, chassis, vehicleText)'),
    'the module window uses it'
  );
  assert.ok(screen.includes('async function istaFfmResolve('));
  const test = screen.slice(
    screen.indexOf("const r = await pass(null, identKey, 'ident')"),
    screen.indexOf("const r2 = await pass(faultMenu, faultKey, 'faults')")
  );
  assert.ok(
    test.includes('r.report.ffm = await istaFfmResolve('),
    'the vehicle test detects features after the identification'
  );
  assert.ok(
    test.indexOf('r.report.ffm = await istaFfmResolve(') <
      test.indexOf('keep(r.report, r.lines)'),
    'and keeps the verdicts on the identification scan'
  );
  const run = screen.slice(
    screen.indexOf('async function istaFfmRun('),
    screen.indexOf('function istaTestStatus(')
  );
  assert.ok(
    run.includes("verdict === 'Ok' || verdict === 'Verified'") &&
      run.includes("verdict === 'NotOk') return false") &&
      run.includes('return null;'),
    "FFMDynamicResolver's mapping: Ok/Verified fitted, NotOk not, else null"
  );
  assert.ok(run.includes('input: refuse'), 'nothing interactive is answered');
  ok('feature detection runs the linked modules and maps their verdicts');

  // the pool spells a module like its DLL
  const P = I;
  assert.strictEqual(
    P.istaAblDllName('ABL-IDE-ASC_MK60_E46'),
    'ABL_IDE_ASC_MK60_E46'
  );
  assert.strictEqual(
    P.istaAblDllName('ABL-DIT-B1362_D6LDF'),
    'ABL_DIT_B1362_D6LDF'
  );
  assert.strictEqual(P.istaAblDllName('ABL_IDE_X'), 'ABL_IDE_X');
  const plan = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'ista', 'plan.js'),
    'utf8'
  );
  assert.ok(plan.includes('istaAblDllName(name)'), 'the loader tries it');
  ok('a module is found under either spelling');

  // the stored identification keeps the verdicts
  const store = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'screens', 'garage', 'store.js'),
    'utf8'
  );
  assert.ok(
    store.includes('ffm: { ...r.ffm }'),
    'the compact report keeps them'
  );
  ok('the verdicts survive the scan store');
}

console.log(`test_ista: ${passed} checks passed`);
