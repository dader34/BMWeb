#!/usr/bin/env node
// Checks the fault report tables always have five aligned columns and freeze-frame pairs stay together.

const assert = require('assert');
const path = require('path');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

// ---- browser globals ----
global.esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
global.APP_NAME = 'BMWeb';
global.dispChassis = (id) => id || 'E46';

// fixtures are field objects already; env pairs keyed by fault object
let ENV = new Map(); // fault -> [[k,v],...]
global.envPairs = (c) => ENV.get(c) || [];
global.faultFields = (c) => c;

// capture the sections printDoc() would print
let CAPTURED = null;
global.printHeading = (t) => ({
  html: `<h2 class="pr-h2">${global.esc(t)}</h2>`,
});
global.printHtml = (h) => ({ html: h || '' });
global.printDoc = (opts) => {
  CAPTURED = opts;
  return Promise.resolve();
};
global.loadFaultMeta = async () => {};
global.loadPcodes = async () => {};

const R = require(
  path.join(
    __dirname,
    '..',
    '..',
    'app',
    'renderer',
    'screens',
    'sweep',
    'report.js'
  )
);

// ---- column counting ----
const count = (html, re) => (html.match(re) || []).length;
// <col> and <th> counts of a table
function tableParts(tableHtml) {
  const colgroup = /<colgroup>([\s\S]*?)<\/colgroup>/.exec(tableHtml);
  const thead = /<thead>([\s\S]*?)<\/thead>/.exec(tableHtml);
  return {
    cols: colgroup ? count(colgroup[1], /<col\b/g) : 0,
    ths: thead ? count(thead[1], /<th\b/g) : 0,
    html: tableHtml,
  };
}
// <td> count of the first fault row
function firstFaultRowCells(tableHtml, faultRowClass) {
  const re = new RegExp(
    `<tr class="[^"]*${faultRowClass}[^"]*">([\\s\\S]*?)</tr>`
  );
  const m = re.exec(tableHtml);
  assert.ok(m, `no fault row (.${faultRowClass}) in table`);
  return count(m[1], /<td\b/g);
}

// ---- fixtures ----
// detailed module: type and count
const detailFaults = [
  {
    code: 'P0301',
    pcode: 'P0301',
    hex: '',
    name: 'Cyl 1 misfire',
    present: true,
    ftype: 'static',
    count: '3',
  },
  {
    code: 'P0420',
    pcode: 'P0420',
    hex: '',
    name: 'Catalyst below threshold',
    present: false,
    ftype: 'intermittent',
    count: '1',
  },
  {
    code: '5DC2',
    pcode: '',
    hex: '',
    name: 'No detail on this one',
    present: false,
    ftype: '',
    count: '',
  },
];
// compact module: state only
const compactFaults = [
  {
    code: '5DC2',
    pcode: '',
    hex: '',
    name: 'Wheel speed sensor FL',
    present: true,
    ftype: '',
    count: '',
  },
  {
    code: '5DC3',
    pcode: '',
    hex: '',
    name: 'Wheel speed sensor FR',
    present: false,
    ftype: '',
    count: '',
  },
];
// body module: env only
const bodyFaults = [
  {
    code: '00A2',
    pcode: '',
    hex: '',
    name: 'Crash sensor',
    present: false,
    ftype: '',
    count: '',
  },
];

// ---- 1. faultColumns is five fixed columns ----
{
  const cols = R.faultColumns();
  assert.strictEqual(
    cols.length,
    5,
    `faultColumns must be 5 (Code/Description/Type/Count/State); got ${cols.length}`
  );
  assert.deepStrictEqual(
    cols.map((c) => c.key),
    ['code', 'name', 'type', 'count', 'state'],
    'faultColumns order changed -- both paths depend on it'
  );
  // only Description is elastic
  for (const c of cols) {
    if (c.key === 'name')
      assert.strictEqual(
        c.width,
        '',
        'Description must stay elastic (no fixed width)'
      );
    else
      assert.ok(
        c.width,
        `${c.key} needs a fixed <colgroup> width to align across blocks`
      );
  }
  ok('faultColumns() is one fixed 5-column grid, Description elastic');
}

// ---- 2. native path: th == col == td ----
function checkNative(label, sgbd, codes) {
  const html = R.faultModuleBlock(label, sgbd, codes);
  const p = tableParts(html);
  assert.strictEqual(p.ths, 5, `${label}: expected 5 <th>, got ${p.ths}`);
  assert.strictEqual(
    p.cols,
    5,
    `${label}: <colgroup> must have 5 <col>, got ${p.cols}`
  );
  const cells = firstFaultRowCells(html, 'faultrow');
  assert.strictEqual(
    cells,
    p.ths,
    `${label}: fault row has ${cells} <td> but header has ${p.ths} <th>`
  );
  return html;
}
{
  ENV = new Map();
  checkNative('ms450ds0', 'ms450ds0', detailFaults);
  const compact = checkNative('dsc_mk60', 'dsc_mk60', compactFaults);
  // compact modules keep the fixed widths
  assert.ok(
    /<col style="width:/.test(compact),
    'compact module lost its fixed <colgroup> -- STATE would drift'
  );
  ok('native faultModuleBlock: 5 th == 5 col == 5 td for detail AND compact');
}

// ---- 3. env pairs stay paired (native) ----
{
  ENV = new Map([
    [
      detailFaults[0],
      [
        ['Begin', '1000 km'],
        ['Endefehleruhr', '55 h'],
        ['Battery', '13.10 V'],
        ['RPM', '750 1/min'],
      ],
    ],
  ]);
  const html = R.faultModuleBlock('ms450ds0', 'ms450ds0', detailFaults);
  assert.ok(/class="envrow"/.test(html), 'env row missing');
  // each pair is one .e-item holding label and value
  const items =
    html.match(/<span class="e-item">[\s\S]*?<\/span><\/span>/g) || [];
  assert.strictEqual(
    items.length,
    4,
    `expected 4 paired env items, got ${items.length}`
  );
  for (const it of items) {
    assert.ok(
      /class="e-k"/.test(it) && /class="e-v"/.test(it),
      'an env item lost its label or value -- pair broken'
    );
  }
  assert.ok(
    /<tr class="faultrow/.test(html) && /<tr class="envrow"/.test(html),
    'fault row / env row classes missing (page-break-inside:avoid hook)'
  );
  ok('native env pairs render as inseparable label+value units');
}

// ---- 4. web path: th == col == td ----
async function checkWeb(label, faultyList) {
  CAPTURED = null;
  await R.printFaultReport('E46', faultyList, { scanned: 1, skipped: 0 });
  assert.ok(CAPTURED && CAPTURED.sections, `${label}: printDoc not called`);
  const tables = CAPTURED.sections
    .map((s) => (s && s.html) || '')
    .filter((h) => /<table class="pr-table/.test(h));
  assert.ok(
    tables.length === faultyList.length,
    `${label}: expected ${faultyList.length} tables, got ${tables.length}`
  );
  for (const t of tables) {
    const p = tableParts(t);
    assert.strictEqual(
      p.ths,
      5,
      `${label}: web table needs 5 <th>, got ${p.ths}`
    );
    assert.strictEqual(
      p.cols,
      5,
      `${label}: web table needs 5 <col>, got ${p.cols}`
    );
    const cells = firstFaultRowCells(t, 'pr-faultrow');
    assert.strictEqual(
      cells,
      p.ths,
      `${label}: web fault row ${cells} <td> vs ${p.ths} <th>`
    );
    assert.ok(
      /table-layout|pr-fault-table/.test(t) || /pr-fault-table/.test(t),
      `${label}: web table not tagged pr-fault-table (fixed layout)`
    );
  }
}
async function main() {
  // ---- 4 (cont.) ----
  ENV = new Map();
  await checkWeb('detail', [
    { ecu: { label: 'DME', sgbd: 'ms450ds0' }, codes: detailFaults },
  ]);
  await checkWeb('compact', [
    { ecu: { label: 'DSC', sgbd: 'dsc_mk60' }, codes: compactFaults },
  ]);
  ok('web printFaultReport: 5 th == 5 col == 5 td for detail AND compact');

  // ---- 5. env pairs stay paired (web) ----
  ENV = new Map([
    [
      bodyFaults[0],
      [
        ['Begin', '1000 km'],
        ['Endefehleruhr', '55 h'],
      ],
    ],
  ]);
  CAPTURED = null;
  await R.printFaultReport(
    'E46',
    [{ ecu: { label: 'MRS', sgbd: 'mrs4' }, codes: bodyFaults }],
    { scanned: 1, skipped: 0 }
  );
  const table = CAPTURED.sections
    .map((s) => (s && s.html) || '')
    .find((h) => /pr-envtr/.test(h));
  assert.ok(table, 'web env row (pr-envtr) missing');
  const rows = table.match(/<div class="pr-env-row">[\s\S]*?<\/div>/g) || [];
  assert.strictEqual(
    rows.length,
    2,
    `expected 2 env pairs, got ${rows.length}`
  );
  for (const r of rows) {
    assert.ok(
      /pr-env-k/.test(r) && /pr-env-v/.test(r),
      'web env pair broke apart'
    );
  }
  ok('web env pairs render as inseparable label+value units');

  console.log(`test_fault_report: ${passed} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
