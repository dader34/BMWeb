#!/usr/bin/env node
// Checks the repair section's helpers: group lists, search, links, picture
// URLs and the document renderer.

'use strict';
const assert = require('assert');
const path = require('path');
const vm = require('vm');
const fs = require('fs');

let passed = 0;
/**
 * Note one passing check.
 * @param {string} what - what held
 * @returns {void}
 */
function ok(what) {
  passed++;
  console.log(`  ok  ${what}`);
}

// load the renderer scripts into one context
const ROOT = path.join(__dirname, '..', '..', 'app', 'renderer');
const ctx = {
  window: {},
  module: undefined,
  console,
  /**
   * The app's HTML escaper, the one the renderer uses.
   * @param {*} s - the value to escape
   * @returns {string}
   */
  esc: (s) =>
    String(s === undefined || s === null ? '' : s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        })[c]
    ),
};
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of [
  // the dataset mirror walker the screens fetch through (hfUrls)
  'core/webshim/data-fetch.js',
  'screens/repair/data.js',
  'screens/repair/render.js',
  'screens/repair/browser.js',
  'screens/repair/screen.js',
]) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, {
    filename: f,
  });
}

// a chassis index shaped exactly as repair_extract.py writes one
const IDX = {
  version: 1,
  chassis: 'E46',
  tree: [
    {
      id: '11',
      name: 'Engine',
      n: 3,
      subs: [
        { id: '21', name: 'Crankshaft with bearing', n: 2 },
        { id: '31', name: 'Valve timing gear', n: 1 },
      ],
    },
    {
      id: '34',
      name: 'Brakes',
      n: 1,
      subs: [{ id: '11', name: 'Front Wheel Brakes', n: 1 }],
    },
  ],
  docs: [
    {
      id: 1,
      type: 'REP',
      title: 'Removing and installing crankshaft',
      g: '11',
      s: '21',
      job: '500',
      shard: '11',
    },
    {
      id: 2,
      type: 'REP',
      title: 'Replacing crankshaft bearing shells',
      g: '11',
      s: '21',
      job: '510',
      shard: '11',
    },
    {
      id: 3,
      type: 'AZD',
      title: 'Overview of tightening torques',
      g: '11',
      s: '31',
      job: '001',
      shard: '11',
      unsure: true,
    },
    {
      id: 4,
      type: 'REP',
      title: 'Replacing front brake pads',
      g: '34',
      s: '11',
      job: '050',
      shard: '34',
    },
  ],
};

// ---- the group tree and the document lists ---------------------------------
{
  const tree = ctx.repairGroupTree(IDX);
  assert.strictEqual(
    Array.from(tree, (g) => g.id).join(','),
    '11,34',
    'groups come back in number order'
  );
  ok('the group tree is in number order');

  // a main group lists everything under it, not only what is filed on it
  const whole = ctx.repairDocsUnder(IDX, ['11']);
  assert.strictEqual(whole.length, 3, 'group 11 lists all three of its docs');
  const one = ctx.repairDocsUnder(IDX, ['11', '21']);
  assert.strictEqual(one.length, 2, 'subgroup 1121 lists only its two');
  assert.strictEqual(Array.from(one, (d) => d.id).join(','), '1,2');
  assert.strictEqual(ctx.repairDocsUnder(IDX, null).length, 0);
  ok('a node lists every document beneath it');

  // sorted by job number, so a manual reads in the order it was written
  assert.strictEqual(
    Array.from(whole, (d) => d.job).join(','),
    '001,500,510',
    'documents sort by job number'
  );
  ok('documents sort by job number');
}

// ---- the browser's node shape ----------------------------------------------
{
  const tree = ctx.repairBrowserTree(IDX);
  assert.strictEqual(tree.length, 2);
  assert.strictEqual(tree[0].num, '11');
  assert.strictEqual(tree[0].label, 'Engine');
  // ISTA cites a subgroup with its group in front: 11 + 21 reads "1121"
  assert.strictEqual(tree[0].kids[0].num, '1121');
  ok('the group tree translates to browser nodes');

  const flat = ctx.browserFlatten(tree);
  assert.strictEqual(flat.length, 5, 'two groups and three subgroups');
  assert.strictEqual(flat[1].path.join('/'), '11/21');
  assert.strictEqual(flat[1].depth, 1);
  ok('the tree walk yields every node with its path');

  assert.strictEqual(
    ctx.browserNodeAt(tree, ['11', '31']).label,
    'Valve timing gear'
  );
  assert.strictEqual(ctx.browserNodeAt(tree, ['99']), null);
  assert.strictEqual(ctx.browserNodeAt(tree, null), null);
  ok('a path resolves to its node');

  // the breadcrumb is the whole path: "1121" means nothing without "Engine"
  assert.strictEqual(
    ctx.browserCrumb(tree, ['11', '21'], 'none'),
    '11 Engine / 1121 Crankshaft with bearing'
  );
  assert.strictEqual(ctx.browserCrumb(tree, ['11'], 'none'), '11 Engine');
  assert.strictEqual(
    ctx.browserCrumb(tree, null, 'Product structure'),
    'Product structure'
  );
  ok("the pane title is the selected node's breadcrumb");
}

// ---- search ----------------------------------------------------------------
{
  const all = { structures: true, title: true, number: true };
  // a doc matching twice counts once
  assert.strictEqual(ctx.repairSearch(IDX, 'crankshaft', all).length, 2);
  // every term must match, so two words narrow rather than widen
  assert.strictEqual(
    ctx.repairSearch(IDX, 'crankshaft bearing', all).length,
    2
  );
  ok('every search term has to match');

  // a scope that is off does not match: "Valve timing" is only a subgroup name
  const withStructures = { structures: true, title: true, number: false };
  assert.strictEqual(
    ctx.repairSearch(IDX, 'valve timing', withStructures).length,
    1
  );
  const titleOnly = { structures: false, title: true, number: false };
  assert.strictEqual(
    ctx.repairSearch(IDX, 'valve timing', titleOnly).length,
    0
  );
  const hits = ctx.repairSearch(IDX, 'crankshaft', titleOnly);
  assert.strictEqual(hits.length, 2);
  assert.ok(hits.every((d) => /crankshaft/i.test(d.title)));
  ok('an unchecked scope does not match');

  // the number scope finds a document by the number a mechanic would quote
  const numOnly = { structures: false, title: false, number: true };
  assert.strictEqual(ctx.repairSearch(IDX, '34 11 050', numOnly).length, 1);
  ok('the number scope finds a document by its number');

  assert.strictEqual(ctx.repairSearch(IDX, '', all).length, 0);
  assert.strictEqual(ctx.repairSearch(IDX, '   ', all).length, 0);
  ok('an empty query matches nothing');
}

// ---- deep links ------------------------------------------------------------
{
  assert.strictEqual(
    ctx.repairFindDoc(IDX, 3).title,
    'Overview of tightening torques'
  );
  // the route carries the id as a string; it must still resolve
  assert.strictEqual(ctx.repairFindDoc(IDX, '3').id, 3);
  assert.strictEqual(ctx.repairFindDoc(IDX, 999), null);
  ok('a deep link resolves its document by id');

  assert.strictEqual(ctx.repairDocNumber(IDX.docs[0]), '11 21 500');
  assert.strictEqual(ctx.repairDocNumber({ g: '11' }), '');
  assert.strictEqual(ctx.repairDocNumber(null), '');
  ok('the document number is the group, subgroup and job');
}

// ---- picture URLs ----------------------------------------------------------
{
  // pooled: the path carries no chassis
  const local = ctx.repairPicUrl(2000003991933);
  assert.ok(
    local.endsWith('/data/ista/repair/pics/33/2000003991933.webp'),
    local
  );
  assert.ok(!/E46/.test(local), 'no chassis in a pooled picture path');
  const hosted = ctx.repairPicUrl(42, true);
  assert.ok(hosted.startsWith('https://huggingface.co/'), hosted);
  assert.ok(hosted.endsWith('/pics/42/42.webp'), hosted);
  ok('a picture resolves to a local and a hosted URL, pooled');
}

// ---- the document renderer -------------------------------------------------
{
  // a torque figure always carries its unit
  const html = ctx.repairTorqueHtml([
    {
      connection: 'Plug adapter to transmission',
      screws: [
        {
          thread: 'M8',
          values: [
            { value: '15', unit: 'Nm', kind: 'Jointing torque' },
            { value: '90', unit: '°', kind: 'Angle of rotation' },
          ],
        },
      ],
    },
  ]);
  assert.ok(html.includes('15 Nm'), 'the figure and its unit are one cell');
  assert.ok(html.includes('90 °'), 'so is the angle');
  assert.ok(html.includes('Jointing torque'));
  assert.ok(html.includes('Plug adapter to transmission'));
  // the thread is named once, on the first of the screw's rows
  assert.strictEqual((html.match(/M8/g) || []).length, 1);
  ok('a torque figure is drawn with its unit');

  assert.strictEqual(ctx.repairTorqueHtml([]), '');
  assert.strictEqual(ctx.repairTorqueHtml(null), '');
  ok('no torques draws nothing');
}

{
  const hint = ctx.repairHintHtml({
    kind: 'danger',
    text: ['High-voltage system.'],
  });
  assert.ok(hint.includes('rp-hint-danger'));
  // no title in the model: the kind names itself
  assert.ok(hint.includes('Danger'));
  assert.ok(hint.includes('High-voltage system.'));
  // an author's own title wins over the kind's default
  assert.ok(
    ctx
      .repairHintHtml({ kind: 'before', title: 'Necessary preliminary tasks:' })
      .includes('Necessary preliminary tasks:')
  );
  ok('a hint draws with its kind and its text');
}

{
  const body = {
    hints: [{ kind: 'warning', text: ['Support the engine.'] }],
    sections: [
      {
        phase: 'Preliminary work',
        title: 'Remove the underbody panelling',
        steps: [{ text: ['Release all bolts.'], pics: [7] }],
      },
      {
        title: 'Removing crankshaft',
        steps: [
          { text: ['Release screws (1).'] },
          { text: ['Remove crankshaft (2).'] },
        ],
      },
    ],
  };
  const html = ctx.repairDocHtml(IDX.docs[0], body, 'E46');
  assert.ok(html.includes('Removing and installing crankshaft'));
  assert.ok(html.includes('11 21 500'), 'the number leads the title');
  // the phase and the section title read as one label
  assert.ok(
    html.includes('Preliminary work -- Remove the underbody panelling')
  );
  assert.ok(html.includes('Support the engine.'));
  // steps are numbered from one WITHIN each section
  assert.strictEqual((html.match(/rp-step-n">1</g) || []).length, 2);
  assert.ok(html.includes('/pics/07/7.webp'), 'the picture resolves');
  ok('a document draws its hints, sections, steps and pictures');

  // an unsure document says so rather than pretending it was filtered
  const flagged = ctx.repairDocHtml(IDX.docs[2], body, 'E46');
  assert.ok(flagged.includes('applicability could not be'));
  ok('an unsure document is marked');

  // a document whose shard did not load says so rather than drawing blank
  const missing = ctx.repairDocHtml(IDX.docs[0], null, 'E46');
  assert.ok(missing.includes('not in this build'));
  ok('a missing body is reported');

  // no steps at all is also reported rather than silently empty
  const empty = ctx.repairDocHtml(IDX.docs[0], { sections: [] }, 'E46');
  assert.ok(empty.includes('no steps'));
  ok('a document with no steps is reported');
}

// ---- escaping --------------------------------------------------------------
{
  // titles with quotes and angle brackets never become markup
  const html = ctx.repairDocHtml(
    { id: 9, type: 'REP', title: 'Bleed <clutch> "system"', g: '21', s: '52' },
    { sections: [{ steps: [{ text: ['a & b'] }] }] },
    'E46'
  );
  assert.ok(!html.includes('<clutch>'), 'the title is escaped');
  assert.ok(html.includes('&lt;clutch&gt;'));
  assert.ok(html.includes('a &amp; b'));
  ok('titles and step text are escaped');
}

// ---- the Type/Title table --------------------------------------------------
{
  const src = {
    /**
     * The Type column.
     * @param {object} d - a row
     * @returns {string}
     */
    rowType: (d) => d.type,
    /**
     * The Title column.
     * @param {object} d - a row
     * @returns {string}
     */
    rowTitle: (d) => d.title,
  };
  const html = ctx.browserRowsHtml(IDX.docs, src);
  assert.ok(html.includes('<th class="rp-col-type">Type</th>'));
  assert.strictEqual((html.match(/class="rp-row"/g) || []).length, 4);
  assert.ok(html.includes('Replacing front brake pads'));
  // an empty list still draws its header, so the pane keeps its shape
  const none = ctx.browserRowsHtml([], src);
  assert.ok(none.includes('Type'));
  assert.ok(!none.includes('class="rp-row"'));
  ok('the Type/Title table draws its rows and its empty state');
}

// ---- the tree's HTML -------------------------------------------------------
{
  const tree = ctx.repairBrowserTree(IDX);
  // collapsed: the roots only, each with a + expander
  let html = ctx.browserTreeHtml(tree, new Set(), null);
  assert.strictEqual((html.match(/class="rp-node[ "]/g) || []).length, 2);
  assert.ok(html.includes('>+<'), 'a collapsed node offers to expand');
  assert.ok(!html.includes('Crankshaft'), 'its children are not drawn');

  // expanded: the group's subgroups appear, indented and marked deep
  html = ctx.browserTreeHtml(tree, new Set(['11']), ['11']);
  assert.strictEqual((html.match(/class="rp-node[ "]/g) || []).length, 4);
  assert.ok(html.includes('>−<'), 'an expanded node offers to collapse');
  assert.ok(html.includes('rp-node-deep'), 'children are drawn as nested');
  assert.ok(html.includes('Crankshaft with bearing'));
  assert.ok(/class="rp-node on"/.test(html), 'the selected node is marked');
  ok('the tree expands, indents and marks its selection');

  assert.ok(ctx.browserTreeHtml([], new Set(), null).includes('Nothing in'));
  ok('an empty tree says so');
}

// ---- the index narrows to the car ------------------------------------------
// false drops, undecided keeps, unsure keeps marked; the cached index is not changed
(async () => {
  const eq = (v) => ({ op: 'eq', root: 1, val: v });
  const wide = {
    version: 1,
    docs: [
      { id: 1, g: '11', s: '1100', title: 'a', rule: eq(900) },
      { id: 2, g: '11', s: '1100', title: 'b', rule: eq(999) },
      {
        id: 3,
        g: '11',
        s: '1100',
        title: 'c',
        rule: { op: 'not', kids: [eq(901)] },
      },
      { id: 4, g: '11', s: '1100', title: 'd', rule: null, unsure: true },
      { id: 5, g: '11', s: '1100', title: 'e', rule: { op: 'salapa', val: 7 } },
    ],
  };
  ctx.techDataCarKeys = async (car) => {
    const ids = new Set(car && car.vin ? [900, 901] : [900]);
    if (!(car && car.vin)) ids.may = new Set([900, 901, 902]);
    return { ids, exact: !!(car && car.vin), typeKey: null };
  };
  ctx.techDataVehicleFacts = async () => ({});
  const T = require(path.join(ROOT, 'screens', 'techdata', 'data.js'));
  ctx.techDataRuleApplies = T.techDataRuleApplies;
  const narrow = ctx.repairNarrow;
  const exact = await narrow(wide, { vin: 'WBAET37010ABC1234' }, 'E46');
  assert.deepStrictEqual(
    exact.docs.map((d) => d.id),
    [1, 3, 4, 5].filter((i) => i !== 3),
    'a VIN car keeps the docs its rules hold for, the unsure one, and the undecided one'
  );
  assert.strictEqual(exact.narrowed.total, 5);
  assert.strictEqual(wide.docs.length, 5, 'the cached index is untouched');
  const byChassis = await narrow(wide, { chassis: 'E46' }, 'E46');
  assert.deepStrictEqual(
    byChassis.docs.map((d) => d.id),
    [1, 3, 4, 5],
    'without a VIN, "not M54" stays for the builds that are not M54'
  );
  assert.strictEqual(await narrow(null, null, 'E46'), null);
  ok('the repair index narrows to the car by its own rules');

  // ---- the kept state follows the vehicle ----
  {
    const state = vm.runInContext('repairState', ctx);
    const docs = (...ids) => ({
      docs: ids.map((id) => ({ id, g: '11', s: '21', title: `belt ${id}` })),
    });
    const both = docs(1, 2);
    ctx.repairStateFor(both, 'E46');
    state.query = 'belt';
    state.browse.path = ['11'];
    state.browse.doc = both.docs[1];
    state.foundDoc = both.docs[0];
    ctx.repairStateFor(both, 'E46');
    assert.strictEqual(state.found.length, 2);
    assert.strictEqual(state.browse.doc.id, 2);
    ctx.repairStateFor(docs(1), 'E46');
    assert.strictEqual(state.browse.hits.length, 1);
    assert.strictEqual(state.browse.doc, null, 'not a document of this car');
    assert.strictEqual(state.foundDoc.id, 1);
    ctx.repairStateFor(docs(7), 'E39');
    assert.strictEqual(state.browse.path, null);
    assert.strictEqual(state.foundDoc, null);
    assert.strictEqual(state.found.length, 1);
    assert.strictEqual(state.found[0].id, 7);
    ok('lists and open documents follow the vehicle');
  }

  // ---- overlapping and failed index loads ----
  {
    const waiting = new Map();
    let down = false;
    ctx.webRealFetch = (url) => {
      const chassis = /repair\/(\w+)\/index/.exec(url)[1];
      if (down) return Promise.reject(new Error('offline'));
      return new Promise((r) =>
        waiting.set(chassis, () =>
          r({
            ok: true,
            json: async () => ({ docs: [{ id: chassis }] }),
          })
        )
      );
    };
    const slow = ctx.repairIndex('E46');
    const quick = ctx.repairIndex('E39');
    waiting.get('E39')();
    assert.strictEqual((await quick).docs[0].id, 'E39');
    waiting.get('E46')();
    assert.strictEqual((await slow).docs[0].id, 'E46');
    assert.strictEqual((await ctx.repairIndex('E39')).docs[0].id, 'E39');
    ok('a slow index does not replace the next chassis');
    down = true;
    assert.strictEqual(await ctx.repairIndex('E60'), null);
    down = false;
    const again = ctx.repairIndex('E60');
    await new Promise((r) => setImmediate(r));
    waiting.get('E60')();
    assert.strictEqual((await again).docs[0].id, 'E60');
    ok('a failed index is asked for again');
  }
  console.log(`test_repair: ${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
