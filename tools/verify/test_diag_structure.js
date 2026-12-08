#!/usr/bin/env node
// The diagnosis-structure extract and its renderer, against a committed fixture.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FIXTURE = path.join(__dirname, 'fixtures', 'ista', 'diag_structure.json');
const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

// the renderer scripts, with the two globals they use
const ROOT = path.join(__dirname, '..', '..', 'app', 'renderer', 'screens');
const ctx = vm.createContext({
  esc: (s) =>
    String(s === null || s === undefined ? '' : s).replace(
      /[&<>"]/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
    ),
  repairPicUrl: (pic) =>
    `/data/ista/repair/pics/${String(pic).slice(-2)}/${pic}.webp`,
  module: undefined,
  console,
});
// the runtime gate uses techdata's rule evaluator
vm.runInContext(
  fs.readFileSync(path.join(ROOT, 'techdata', 'data.js'), 'utf8'),
  ctx,
  { filename: 'data.js' }
);
vm.runInContext(
  fs.readFileSync(path.join(ROOT, 'ista', 'trees.js'), 'utf8'),
  ctx,
  { filename: 'trees.js' }
);

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

const byId = new Map(fixture.documents.map((d) => [d.id, d]));
const doc = (id) => {
  const d = byId.get(id);
  assert.ok(d, `fixture has document ${id}`);
  return d;
};

// every block's text, in order
const textOf = (body) =>
  body.sections
    .flatMap((s) => [s.heading, ...s.blocks.map((b) => b.s || '')])
    .filter(Boolean);

const tablesOf = (body) =>
  body.sections.flatMap((s) => s.blocks.filter((b) => b.t === 'table'));

// ---- short codes from NODECLASS ----
{
  const expected = {
    2000004537299: 'PIB',
    2000004607508: 'EBO',
    2000005051335: 'SSP',
    2000004663902: 'FUB',
    2000013169167: 'SIT',
    2000004402750: 'STA',
    2000004660759: 'FUB',
    2000033383546: 'FUB',
  };
  for (const [id, code] of Object.entries(expected)) {
    assert.strictEqual(
      doc(Number(id)).type,
      code,
      `document ${id} is a ${code}`
    );
  }
  ok('every document carries its short code');

  // a code is never the raw class or blank; an unmapped class shows as C<class>
  for (const d of fixture.documents) {
    assert.ok(/^[A-Z]{3}$|^C\d+$/.test(d.type), `${d.id} type is a code`);
  }
  ok('codes are three letters, or a marked unknown');
}

// ---- per-class body coverage (all but ABL and SSP) ----
{
  const table = fixture.docTypes;
  assert.ok(table && Object.keys(table).length, 'the coverage table ships');
  ok('index.json carries a per-class coverage table');

  // ABL (compiled test module) and SSP (SVG diagram) may be zero, with a reason
  const NO_TEXT = new Set(['ABL', 'SSP']);
  for (const [code, row] of Object.entries(table)) {
    assert.strictEqual(typeof row.docs, 'number', `${code} counts its links`);
    assert.strictEqual(typeof row.body, 'number', `${code} counts its bodies`);
    assert.ok(row.docs > 0, `${code} is in the link set`);
    if (NO_TEXT.has(code)) {
      assert.strictEqual(row.body, 0, `${code} ships no body`);
      assert.ok(row.why, `${code} says why it has none`);
      continue;
    }
    // every other class must have bodies
    assert.ok(
      row.body > 0,
      `${code} has bodies (${row.body} of ${row.docs} linked)`
    );
    assert.ok(row.why === undefined, `${code} claims no exemption`);
  }
  ok('no class but ABL/SSP has zero bodies');

  // FEB: the fault-pattern tree's own documents
  assert.ok(table.FEB, 'FEB is in the table');
  assert.strictEqual(table.FEB.body, table.FEB.docs, 'every FEB has a body');
  ok('every FEB linked for E46 carries a body');
}

// ---- a FEB body parses ----
{
  const feb = doc(2000038185238);
  assert.strictEqual(feb.type, 'FEB', 'the fixture document is a FEB');
  assert.ok(
    feb.xml.includes('REPAIRMANUALDOCUMENT'),
    'and really is the repair-manual schema'
  );
  assert.ok(feb.body, 'it parsed');
  assert.ok(feb.body.sections.length > 0, 'into sections');
  ok('a FEB parses into a body');

  const text = textOf(feb.body);
  assert.ok(
    text.some((t) => /Noise from rear axle differential/.test(t)),
    'the brief description came through'
  );
  // the list of complaints stays a list
  const bullets = feb.body.sections.flatMap((s) =>
    s.blocks.filter((b) => b.t === 'bullet')
  );
  assert.ok(bullets.length >= 4, 'its complaint list stayed a list');
  ok('a FEB keeps its description and its complaint list');
}

// ---- what gets a body, and what must not ----
{
  // an SVG wiring diagram gets no body
  const svg = doc(2000005051335);
  assert.ok(svg.xml.startsWith('<svg'), 'the SSP fixture really is an SVG');
  assert.strictEqual(svg.body, null, 'an SVG wiring diagram ships no body');
  ok('SSP ships no body');

  // a document whose only paragraph is empty gets no body (it still lists)
  const empty = doc(2000033383546);
  assert.ok(
    empty.xml.includes('<PARAGRAPH/>'),
    'the empty fixture really is empty'
  );
  assert.strictEqual(empty.body, null, 'a document with no text ships no body');
  ok('a text-free document ships no body');

  // every other fixture document parsed, and no parse is empty
  for (const d of fixture.documents) {
    if (!d.body) continue;
    assert.ok(d.body.sections.length > 0, `${d.id} has sections`);
    for (const s of d.body.sections) {
      assert.ok(s.blocks.length > 0, `${d.id} section has blocks`);
    }
  }
  ok('no parsed body is an empty shell');
}

// ---- the pin table ----
// PINROW1/PINROW2 pairs merge into one row, columns read by name.
{
  const body = doc(2000004537299).body;
  assert.strictEqual(body.kind, 'PINASSIGNMENTS', 'it is a pin document');
  const tables = tablesOf(body);
  assert.strictEqual(tables.length, 2, 'a plug overview and a pin table');
  ok('pin document has both tables');

  const [plugs, pins] = tables;
  assert.deepStrictEqual(
    plugs.rows[0],
    ['Number', 'X-pin, colour', 'Description'],
    'the plug table keeps its head row'
  );
  ok('plug overview head row');

  assert.deepStrictEqual(
    pins.rows[0],
    [
      'Pin',
      'Type',
      'Description /',
      'Signal type',
      'Connection /',
      'Measuring notes',
    ],
    'the pin table keeps all six columns'
  );
  ok('pin table head row is six columns');

  // every row is six wide
  for (const row of pins.rows) {
    assert.strictEqual(row.length, 6, `row ${row[0]} is six columns`);
  }
  ok('every pin row is six columns wide');

  // pins are 1..N with no repeats, so PINROW2 merged
  const numbers = pins.rows.slice(1).map((r) => r[0]);
  assert.ok(numbers.length > 4, 'there are pins to check');
  assert.strictEqual(
    new Set(numbers).size,
    numbers.length,
    'no pin appears twice'
  );
  assert.ok(
    numbers.every((n) => n !== ''),
    'no row has a blank pin number'
  );
  ok('PINROW2 merged onto its PINROW1');

  // the columns line up
  const one = pins.rows.find((r) => r[0] === '1');
  assert.strictEqual(one[1], 'A', 'pin 1 is an output');
  assert.strictEqual(
    one[2],
    'Signal Wheel speed sensor, front left',
    'pin 1 keeps its description'
  );
  assert.strictEqual(one[3], '', 'the omitted signal-type column stays empty');
  assert.strictEqual(
    one[4],
    'Front left speed sensor',
    'and the connection did not slide left into it'
  );
  ok('pin columns are read by name, not by position');

  // a pin with no type keeps its place
  const unused = pins.rows.find((r) => r[2] === 'Not used');
  assert.ok(unused, 'the unused pin is listed');
  assert.strictEqual(unused[1], '', 'an unused pin has no type');
  ok('an unused pin keeps its columns');
}

// ---- installation location legend ----
{
  const body = doc(2000004607508).body;
  assert.strictEqual(body.kind, 'INSTALLATIONLOCATION', 'it is a location');
  const tables = tablesOf(body);
  assert.strictEqual(tables.length, 1, 'the legend is one table');
  for (const row of tables[0].rows) {
    assert.strictEqual(row.length, 2, 'a legend row is name and explanation');
    assert.ok(row[0] && row[1], 'neither legend column is blank');
  }
  ok('the legend is a real two-column table');

  // a figure resolves to a stream id; an unknown name stays a string
  const pics = body.sections.flatMap((s) =>
    s.blocks.filter((b) => b.t === 'pic')
  );
  assert.strictEqual(pics.length, 1, 'the figure is noted');
  assert.strictEqual(typeof pics[0].s, 'number', 'and resolved to a pool id');
  ok('figures resolve to the pooled picture id');
}

// ---- the prose shapes ----
{
  // FUNCTIONALDESCRIPTION: intro, chapters and subsections, with headings
  const fd = doc(2000004660759).body;
  assert.strictEqual(fd.kind, 'FUNCTIONALDESCRIPTION', 'it is a description');
  assert.strictEqual(
    fd.title,
    "Passenger's airbag deactivation",
    'the title comes from DOCUMENTTITLE'
  );
  assert.ok(fd.sections.length >= 3, 'intro plus chapters');
  assert.strictEqual(fd.sections[0].heading, '', 'the intro is unheaded');
  assert.ok(
    fd.sections.slice(1).every((s) => s.heading),
    'every chapter is headed'
  );
  ok('functional description keeps its chapter headings');

  // inline markup does not truncate a sentence
  const withEmphasis = textOf(fd).find((t) => t.includes('front passeng'));
  assert.ok(withEmphasis, 'the emphasised sentence survived');
  assert.ok(
    withEmphasis.length > 40,
    'and was not cut off at the inline element'
  );
  ok('inline markup does not truncate text');

  // bullets stay bullets
  const bullets = fd.sections.flatMap((s) =>
    s.blocks.filter((b) => b.t === 'bullet')
  );
  assert.ok(bullets.length >= 3, 'the dash list came through as bullets');
  ok('lists are bullets, not run-together prose');

  // HELPINFORMATION: SUBSECTION1 runs, each its own headed section
  const help = doc(2000004663902).body;
  assert.strictEqual(help.kind, 'HELPINFORMATION', 'it is help information');
  assert.ok(
    help.sections.every((s) => s.heading),
    'every help section is headed'
  );
  assert.ok(
    help.sections.some((s) => /fault causes/i.test(s.heading)),
    'the causes section is there'
  );
  ok('help information keeps its subsection headings');

  // SERVICEDOCUMENT: the title is the bulletin's subject
  const sit = doc(2000013169167).body;
  assert.strictEqual(sit.kind, 'SERVICEDOCUMENT', 'it is a service document');
  assert.strictEqual(
    sit.title,
    'PMA control unit cannot be programmed',
    'the title is TOPIC/SUBJECT'
  );
  assert.ok(
    textOf(sit).some((t) => /Complaint/.test(t)),
    'the bulletin body came through'
  );
  ok('service document title and body');

  // PLUGIMAGE (picture and caption) round-trips
  const sta = doc(2000004402750).body;
  assert.strictEqual(sta.kind, 'PLUGIMAGE', 'it is a plug image');
  assert.ok(
    sta.sections[0].blocks.some((b) => b.t === 'pic'),
    'the plug figure is noted'
  );
  ok('plug image round-trips');
}

// ---- tree counts ----
// `n` counts a node's documents plus everything below it.
{
  const tree = fixture.trees['component-slice'];

  const recount = (node) =>
    (node.docs ? node.docs.length : 0) +
    node.kids.reduce((sum, k) => sum + recount(k), 0);

  const check = (node) => {
    assert.strictEqual(
      node.n,
      recount(node),
      `${node.label} counts its whole subtree`
    );
    node.kids.forEach(check);
  };
  check(tree);
  ok('n is the subtree document total at every level');

  // every node keeps the emitted shape
  const shape = (node) => {
    assert.strictEqual(typeof node.id, 'number', 'a node has a numeric id');
    assert.strictEqual(typeof node.label, 'string', 'a node has a label');
    assert.ok(Array.isArray(node.kids), 'a node has a kids array');
    assert.strictEqual(typeof node.n, 'number', 'a node has a count');
    // `docs` is present only when non-empty
    if ('docs' in node) {
      assert.ok(node.docs.length > 0, `${node.label} docs is never empty`);
      for (const d of node.docs) {
        assert.strictEqual(typeof d.id, 'number', 'a doc has an id');
        assert.strictEqual(typeof d.title, 'string', 'a doc has a title');
        assert.ok(/^[A-Z]{3}$|^C\d+$/.test(d.type), 'a doc has a code');
      }
    }
    node.kids.forEach(shape);
  };
  shape(tree);
  ok('every node keeps the emitted shape');

  // a branch whose content is two levels down still counts it
  const deep = tree.kids.find((k) => k.label === 'Empty group');
  assert.strictEqual(deep.n, 1, 'a grouping node reports its grandchild');
  assert.strictEqual(deep.docs, undefined, 'and carries no documents itself');
  ok('a grouping node reports what is below it');
}

// ---- branch decision by validity rule, not title ----
{
  const b = fixture.branches;
  assert.strictEqual(b.chassis, 'E46', 'the fixture is E46');

  assert.deepStrictEqual(
    b.component.map((x) => x.label),
    ['BMW01'],
    'E46 component structure is BMW01'
  );
  ok('component branch is BMW01');

  assert.deepStrictEqual(
    b.function.map((x) => x.label),
    ['BMW01', 'Non-electrical diagnosis'],
    'E46 function net is BMW01 plus the brand-wide branch'
  );
  ok('function branch is BMW01 and Non-electrical diagnosis');

  // every kept branch was decided by a decoded rule, none merely `unsure`
  for (const side of ['component', 'function']) {
    for (const branch of b[side]) {
      assert.strictEqual(branch.rule, 'decoded', `${branch.label} decoded`);
      assert.strictEqual(branch.unsure, false, `${branch.label} is not unsure`);
    }
  }
  ok('every kept branch was decided by a decoded rule');

  // no branch named for another chassis
  const labels = [...b.component, ...b.function].map((x) => x.label);
  for (const wrong of ['E38', 'E39', 'PL2', 'PL6', 'MINI', 'Motorcycle']) {
    assert.ok(!labels.includes(wrong), `${wrong} is not an E46 branch`);
  }
  ok('no other platform branch leaked in');
}

// ---- fault-pattern tree: one root over nine groups ----
{
  const tree = fixture.trees['fault-pattern'];

  assert.strictEqual(tree.label, 'Fault patterns', 'one root, and it is named');
  assert.ok(Array.isArray(tree.kids), 'the root has children');
  ok('the tree has a single named root');

  // the real tool's nine groups, in order, with their numbers
  assert.deepStrictEqual(
    tree.kids.map((k) => k.label),
    [
      '01 Powertrain',
      '02 Display, information, communication',
      '03 Lights',
      '04 Locking systems, anti-theft system',
      '05 Chassis and suspension',
      '06 Body',
      '07 Ventilation, heating, climate control',
      '08 Safety, restraint, warning systems',
      '09 Voltage supply, bus systems',
    ],
    'the nine numbered groups, in their numbered order'
  );
  ok('the nine groups are the root’s children');

  // no three-digit motorcycle groups
  for (const k of tree.kids) {
    assert.ok(/^\d\d\s/.test(k.label), `${k.label} is a two-digit group`);
  }
  ok('no three-digit motorcycle group leaked in');

  // none of the other three vocabularies' roots
  const labels = [];
  const collect = (n) => {
    labels.push(n.label);
    n.kids.forEach(collect);
  };
  collect(tree);
  for (const wrong of [
    'Component fault pattern',
    'Fault pattern function',
    'Standardised fault coding type of fault',
  ]) {
    assert.ok(!labels.includes(wrong), `${wrong} is a different vocabulary`);
  }
  ok('no sibling vocabulary leaked in');

  // the same count rule as the structure trees
  const recount = (node) =>
    (node.docs ? node.docs.length : 0) +
    node.kids.reduce((sum, k) => sum + recount(k), 0);
  const check = (node) => {
    assert.strictEqual(
      node.n,
      recount(node),
      `${node.label} counts its subtree`
    );
    node.kids.forEach(check);
  };
  check(tree);
  ok('fault-pattern n is the subtree total at every level');

  // a sane size: not the whole table, not one root
  const size = (n) => 1 + n.kids.reduce((a, k) => a + size(k), 0);
  const nodes = size(tree);
  assert.ok(nodes > 20 && nodes < 500, `${nodes} nodes is a tree, not a table`);
  ok('the tree is a tree-sized tree');
}

// ---- the validity gate ----
// A symptom without a rule inherits its parent's.
{
  const s = fixture.symptoms;
  assert.strictEqual(s.groups, 9, 'nine groups were walked');
  assert.strictEqual(s.seen, 84, 'the whole subtree was visited');
  assert.strictEqual(s.kept, 82, 'and two nodes were gated out for E46');
  ok('the gate excluded what does not apply to this car');

  assert.ok(s.norule > 0, 'most symptoms carry no rule of their own');
  assert.strictEqual(s.norule, 72, '72 of the 84 inherited a parent rule');
  // an inherited rule can still exclude
  assert.ok(s.kept < s.seen, 'an inherited rule can still exclude');
  ok('a symptom with no rule inherits its parent’s');

  // documents under symptoms are gated by their own rules too
  assert.ok(s.docDropped > 0, 'symptom documents were gated as well');
  ok('the fault-pattern tree gates its documents, not just its symptoms');
}

// ---- body rendering, never as JSON ----
{
  const pins = doc(2000004537299).body;
  const html = ctx.istaDiagBodyHtml(pins);

  assert.ok(!html.includes('{"'), 'no JSON leaked into the page');
  assert.ok(!/\bsections\b"\s*:/.test(html), 'and no model key did either');
  ok('a body never renders as JSON');

  // the pin table keeps its six columns
  assert.ok(html.includes('<table'), 'the pin table is a table');
  const headCells = (html.match(/<th>/g) || []).length;
  assert.strictEqual(headCells, 9, 'both head rows kept every column');
  assert.ok(html.includes('<th>Pin</th>'), 'the pin column is headed');
  assert.ok(
    html.includes('Signal Wheel speed sensor, front left'),
    'and a pin description survived into a cell'
  );
  ok('a pin table renders as a table with its heading');

  // every row is padded to the table's width
  const rows = html.match(/<tr>[\s\S]*?<\/tr>/g) || [];
  const dataRows = rows.filter((r) => r.includes('<td>'));
  const widths = new Set(dataRows.map((r) => (r.match(/<td>/g) || []).length));
  assert.strictEqual(widths.size, 2, 'each of the two tables is rectangular');
  ok('table rows are rectangular');

  // the class names are the repair manual's
  assert.ok(html.includes('class="rp-sec"'), 'sections are repair sections');
  assert.ok(html.includes('class="rp-doc-h"'), 'and the title is its heading');
  ok('the body wears the repair manual’s classes');
}

{
  // figures resolve through the repair manual's pictures
  const loc = doc(2000004607508).body;
  const pic = loc.sections.flatMap((s) => s.blocks).find((b) => b.t === 'pic');
  assert.strictEqual(typeof pic.s, 'number', 'a resolved figure is an id');
  const html = ctx.istaDiagBodyHtml(loc);
  assert.ok(
    html.includes(
      `/data/ista/repair/pics/${String(pic.s).slice(-2)}/${pic.s}.webp`
    ),
    'and it resolves through the repair pool'
  );
  ok('figures resolve through the repair manual’s pool');

  // the legend's first row is data (head:0), not a heading
  const legend = loc.sections
    .flatMap((s) => s.blocks)
    .find((b) => b.t === 'table');
  assert.strictEqual(legend.head, 0, 'a legend table is marked headless');
  assert.ok(!html.includes('<th>'), 'so no row of it was drawn as a heading');
  assert.ok(html.includes('<td>A52</td>'), 'and the first part is still there');
  ok('a headless table keeps its first row');
}

{
  // a missing body says so
  const none = ctx.istaDiagBodyHtml(null);
  assert.ok(none.includes('not in this build'), 'a missing body is reported');
  assert.ok(!none.includes('undefined'), 'and says nothing about its model');
  assert.ok(
    ctx.istaDiagBodyHtml({ sections: [] }).includes('not in this build')
  );
  ok('a missing body is reported');

  // titles and cell text from BMW's data are escaped, never markup
  const html = ctx.istaDiagBodyHtml({
    title: 'Plug <X1> "A"',
    sections: [
      { heading: 'a & b', blocks: [{ t: 'table', rows: [['<td>', 'x']] }] },
    ],
  });
  assert.ok(!html.includes('<X1>'), 'the title is escaped');
  assert.ok(html.includes('&lt;X1&gt;'), 'and kept');
  assert.ok(html.includes('a &amp; b'), 'so is a heading');
  assert.ok(html.includes('&lt;td&gt;'), 'and so is a cell');
  ok('titles, headings and cells are escaped');
}

// ---- three-valued gate: only a decided false drops ----
{
  const g = fixture.gateCases;
  const carIds = new Set(g.carIds);
  const chassisIds = new Set(g.chassisIds);
  const gate = (rule, ids) => ctx.techDataRuleApplies(rule, ids);

  // no rule -> keep
  assert.strictEqual(gate(null, carIds), true, 'no rule keeps');
  assert.strictEqual(gate(undefined, carIds), true, 'an absent rule keeps');
  ok('no rule keeps the document');

  // undecided -> keep (an ecuclique leaf the extract has no fact for)
  const undecided = g.undecided;
  assert.strictEqual(
    ctx.techDataRuleEval(undecided.rule, carIds),
    null,
    `${undecided.title} really is undecidable here`
  );
  assert.strictEqual(gate(undecided.rule, carIds), true, 'undecided keeps');
  ok('an undecidable rule keeps the document');

  // false -> drop: the transfer box rule fails a rear-drive car
  const tb = g.transferBox;
  assert.strictEqual(
    ctx.techDataRuleEval(tb.rule, carIds),
    false,
    'the transfer box rule is decided false for this car'
  );
  assert.strictEqual(gate(tb.rule, carIds), false, 'a decided false drops');
  ok('only a decided false drops the document');

  // false for the whole chassis, so dropped at build time
  assert.strictEqual(
    gate(tb.rule, chassisIds),
    false,
    'and false for the whole chassis, not just this type key'
  );
  ok('the transfer box document is excluded for E46 at build time');

  // a decided true keeps
  const keeps = g.keeps;
  assert.strictEqual(
    ctx.techDataRuleEval(keeps.rule, carIds),
    true,
    `${keeps.title} is decided true`
  );
  assert.strictEqual(gate(keeps.rule, carIds), true, 'a decided true keeps');
  ok('a document that applies to the car is kept');
}

// ---- the gate over a whole tree ----
// An excluded node drops its subtree; `n` is recounted.
{
  const carIds = new Set(fixture.gateCases.carIds);
  const tb = fixture.gateCases.transferBox;
  const keeps = fixture.gateCases.keeps;

  const tree = {
    id: 1,
    label: 'root',
    n: 4,
    kids: [
      {
        id: 2,
        label: 'mixed',
        n: 2,
        kids: [],
        docs: [
          { id: tb.id, title: tb.title, type: 'FEB', rule: tb.rule },
          { id: keeps.id, title: keeps.title, type: 'FUB', rule: keeps.rule },
        ],
      },
      {
        id: 3,
        label: 'excluded branch',
        n: 2,
        rule: tb.rule,
        kids: [
          {
            id: 4,
            label: 'child of an excluded node',
            n: 2,
            kids: [],
            // its own rule says keep, but its parent is excluded
            docs: [
              { id: 9, title: 'a', type: 'FUB', rule: keeps.rule },
              { id: 10, title: 'b', type: 'FUB' },
            ],
          },
        ],
      },
    ],
  };

  const out = ctx.istaDiagGate(tree, carIds);
  assert.strictEqual(out.kids.length, 1, 'the excluded branch is gone');
  assert.strictEqual(out.kids[0].label, 'mixed', 'and the other one stayed');
  ok('a node the rule excludes takes its subtree with it');

  assert.strictEqual(out.kids[0].docs.length, 1, 'one of two documents kept');
  assert.strictEqual(
    out.kids[0].docs[0].id,
    keeps.id,
    'and it is the one that applies'
  );
  ok('the transfer box row is gone and the applicable one stays');

  // `n` follows the gate
  assert.strictEqual(out.n, 1, 'the root recounted its whole subtree');
  assert.strictEqual(out.kids[0].n, 1, 'and so did the branch');
  ok('n is recounted after gating');

  // no characteristic ids: the whole extract
  assert.strictEqual(ctx.istaDiagGate(tree, null), tree, 'no ids, no change');
  assert.strictEqual(
    ctx.istaDiagGate(tree, new Set()).n,
    4,
    'an empty id set does not narrow either'
  );
  ok('a car with no characteristic ids sees the whole extract');

  // the gate never mutates its input
  assert.strictEqual(tree.kids.length, 2, 'the source tree is untouched');
  assert.strictEqual(tree.n, 4, 'and still carries its own count');
  ok('gating does not mutate the loaded structure');
}

// ---- the gate's effect on the shipped E46 extract ----
{
  const g = fixture.gate;
  assert.ok(g, 'index.json reports the gate');
  // the gate dropped document links
  assert.ok(g.docDropped > 0, 'document links were dropped');
  assert.ok(g.nodeDropped > 0, 'and structure nodes were too');
  ok('the gate ran over documents and nodes alike');

  // and kept the undecidable ones
  assert.ok(g.docUndecided > 0, 'undecidable documents were kept, not dropped');
  ok('undecided documents were kept');
}

// ---- search index: document id -> lowercased text ----
{
  const si = fixture.searchIndex;
  assert.ok(si.documents > 0, 'the index has entries');
  ok('a search index ships');

  const [id, text] = Object.entries(si.sample)[0];
  assert.strictEqual(typeof text, 'string', 'an entry is plain text');
  assert.strictEqual(text, text.toLowerCase(), 'lowercased for matching');
  assert.ok(!/\s{2}/.test(text), 'whitespace collapsed');
  assert.ok(!text.includes('<'), 'and no markup survived into it');
  ok('an entry is lowercased, collapsed plain text');

  // the text contains what a reader would search for
  const body = doc(Number(id)).body;
  assert.ok(
    text.includes(String(body.title).toLowerCase()),
    'the title is searchable'
  );
  const firstPara = body.sections[0].blocks.find((b) => b.t === 'p');
  assert.ok(
    text.includes(String(firstPara.s).toLowerCase()),
    'and so is the body text'
  );
  ok('the index really holds the document’s words');
}

// ---- document numbers from DOCNUMBER, not the title ----
{
  const withNum = [];
  const walk = (n) => {
    for (const d of n.docs || []) if (d.num) withNum.push(d);
    (n.kids || []).forEach(walk);
  };
  walk(fixture.trees['fault-pattern']);
  assert.ok(withNum.length > 0, 'documents carry their number');
  for (const d of withNum) {
    assert.strictEqual(typeof d.num, 'string', `${d.id} num is a string`);
    assert.ok(d.num.trim().length > 0, `${d.id} num is not blank`);
  }
  ok('document rows carry the number a workshop quotes');
}

// ---- unresolved figures are dropped and counted ----
{
  for (const d of fixture.documents) {
    if (!d.body) continue;
    for (const s of d.body.sections) {
      for (const b of s.blocks) {
        if (b.t !== 'pic') continue;
        assert.strictEqual(
          typeof b.s,
          'number',
          `${d.id} keeps only resolved figures`
        );
      }
    }
  }
  ok('every surviving figure block is a resolved stream id');

  assert.ok(fixture.pictures, 'index.json reports the picture counts');
  assert.strictEqual(
    typeof fixture.pictures.dropped,
    'number',
    'including how many figures were dropped for having no stream'
  );
  ok('the dropped-figure count is reported');

  // the renderer draws nothing for an unresolvable block
  const html = ctx.istaDiagBodyHtml({
    title: 'x',
    sections: [{ heading: '', blocks: [{ t: 'pic', s: 'B060052.png' }] }],
  });
  assert.ok(!html.includes('<img'), 'an unresolved figure draws no image');
  ok('the renderer refuses to draw an unresolved figure');
}

// ---- SSP rows list without a body ----
{
  let asked = null;
  const src = ctx.istaDiagSource({ kids: [] }, (d) => {
    asked = d;
    return 'BODY';
  });

  const ssp = src.docHtml({ id: 1, type: 'SSP', title: 'A52 ABS/ASC unit' });
  assert.strictEqual(asked, null, 'an SSP never reaches the body loader');
  assert.ok(ssp.includes('wiring diagram'), 'it says what the row is');
  assert.ok(ssp.includes('not in this build'), 'and that it does not ship');
  assert.ok(!ssp.includes('{'), 'and it is not JSON');
  ok('an SSP row explains itself instead of rendering');

  // other types load their bodies
  assert.strictEqual(src.docHtml({ id: 2, type: 'PIB' }), 'BODY');
  assert.strictEqual(asked.id, 2, 'a text document still loads its body');
  ok('other types still load their bodies');

  // the row keeps listing with its code
  assert.strictEqual(src.rowType({ type: 'SSP' }), 'SSP');
  ok('an SSP still lists with its code');
}

console.log(`test_diag_structure: ${passed} checks passed`);
