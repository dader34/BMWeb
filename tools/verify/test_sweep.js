#!/usr/bin/env node
// Checks the whole-vehicle sweep plans, reads and clears correctly on every shipped chassis.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..', '..');
let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

// ---- load the sweep ----
// Sweep scripts joined in index.html order; functions are lifted by name.
const RENDERER = path.join(ROOT, 'app/renderer');
const SWEEP_PIECES = [
  ...fs
    .readFileSync(path.join(RENDERER, 'index.html'), 'utf8')
    .matchAll(/<script src="(screens\/sweep\/[^"]+)">/g),
].map((m) => m[1]);
assert.ok(SWEEP_PIECES.length > 1, 'index.html lists no sweep pieces');
const SRC = SWEEP_PIECES.map((p) =>
  fs.readFileSync(path.join(RENDERER, p), 'utf8')
).join('\n');

// dataSets() from the API client
const CORE = fs.readFileSync(
  path.join(ROOT, 'app/renderer/core/api.js'),
  'utf8'
);
const DATASETS = CORE.slice(
  CORE.indexOf('function isSystemSet'),
  CORE.indexOf('function flatResults(')
);
assert.ok(
  /function dataSets/.test(DATASETS),
  'core/api.js no longer defines dataSets'
);

// source without comment lines
const CODE = SRC.split('\n')
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join('\n');

// one top-level declaration's source
function declSource(n) {
  const decl = new RegExp(
    `^(?:async function ${n}\\b|function ${n}\\b|const ${n} =)`,
    'm'
  );
  const m = decl.exec(SRC);
  assert.ok(m, `screens/sweep no longer declares ${n}`);
  const i = m.index;
  let end = -1;
  if (/^(async )?function/.test(SRC.slice(i, i + 15))) {
    let depth = 0,
      seen = false;
    for (let j = SRC.indexOf('{', i); j < SRC.length; j++) {
      const c = SRC[j];
      if (c === '{') {
        depth++;
        seen = true;
      } else if (c === '}' && --depth === 0 && seen) {
        end = j + 1;
        break;
      }
    }
  } else {
    let depth = 0;
    for (let j = i; j < SRC.length; j++) {
      const c = SRC[j];
      if ('{(['.includes(c)) depth++;
      else if ('})]'.includes(c)) depth--;
      else if (c === ';' && depth === 0) {
        end = j + 1;
        break;
      }
    }
  }
  assert.ok(end > i, `could not delimit ${n} in screens/sweep`);
  return SRC.slice(i, end);
}

function lift(names) {
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(DATASETS, ctx);
  for (const n of names) {
    // vm `const` is not a context property, so assign it
    vm.runInContext(`${declSource(n)}\n;this.${n} = ${n};`, ctx);
  }
  return ctx;
}

const S = lift([
  'sameSgbd',
  'sweepPlan',
  'targetLabel',
  'rowForVariant',
  'identValue',
  'isMissingJob',
  'IDENT_FIELDS',
  'IDENT_BUILD',
]);

// ---- shipped configs ----
const CFG = path.join(ROOT, 'data', 'chassis-config');
assert.ok(
  fs.existsSync(CFG),
  'data/chassis-config missing -- regenerate with tools/export/inpa_config.py'
);
const CHASSIS = fs
  .readdirSync(CFG)
  .filter((f) => f.endsWith('.json') && f !== 'index.json')
  .map((f) => JSON.parse(fs.readFileSync(path.join(CFG, f), 'utf8')));
assert.ok(CHASSIS.length >= 20, `only ${CHASSIS.length} chassis configs`);

const GROUPS = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data', 'groups', 'index.json'), 'utf8')
);
const SHIPPED = new Set(GROUPS.groups || []);

// ---- 1. no hardcoded chassis knowledge ----

{
  const code = CODE;
  assert.ok(
    !/VARIANT_GROUPS/.test(code),
    'sweep.js still defines or reads VARIANT_GROUPS'
  );
  assert.ok(
    !/variantGroups/.test(code),
    'sweep.js still reads the weaker derived variantGroups array'
  );
  const ids = (
    code.match(/['"](E\d\d|F\d\d\d?|R\d\d|RR\d|K\d\d)['"]/g) || []
  ).filter((s) => s !== "'E46'"); // the documented `chassisId || 'E46'` default
  assert.deepStrictEqual(
    ids,
    [],
    `sweep.js hardcodes chassis ids: ${ids.join(', ')}`
  );
  ok('sweep.js carries no per-chassis tables or chassis ids');
}

{
  const nav = fs.readFileSync(
    path.join(ROOT, 'app/renderer/core/nav.js'),
    'utf8'
  );
  assert.ok(
    !/VARIANT_GROUPS/.test(nav),
    'nav.js still gates Functional Jobs on the hand-written table'
  );
  ok('nav.js no longer gates Functional Jobs on a hand-written table');
}

// ---- 2. the plan ----

{
  for (const ch of CHASSIS) {
    const plan = S.sweepPlan(ch);
    assert.ok(plan.length > 0, `${ch.id}: sweepPlan produced no targets`);
    for (const t of plan) {
      assert.ok(t.ecus.length > 0, `${ch.id}: target ${t.group} has no ecus`);
      assert.ok(S.targetLabel(t), `${ch.id}: target ${t.group} has no label`);
    }
  }
  ok(`every shipped chassis produces a scan plan (${CHASSIS.length})`);
}

{
  // one target per group
  for (const ch of CHASSIS) {
    const plan = S.sweepPlan(ch);
    const groups = plan.filter((t) => t.group).map((t) => t.group);
    assert.strictEqual(
      new Set(groups).size,
      groups.length,
      `${ch.id}: a group appears as more than one target`
    );
  }
  ok('each diagnostic-address group is probed exactly once per chassis');
}

{
  const ch = CHASSIS.find((c) => c.id === 'E46');
  assert.ok(ch, 'E46 config missing');
  const rawCount = ch.sections.reduce((n, s) => n + s.ecus.length, 0);
  const plan = S.sweepPlan(ch);
  assert.ok(
    plan.length < rawCount,
    `E46: plan (${plan.length}) did not collapse the ecu list (${rawCount})`
  );
  // engine rows collapse to one target per group
  const engine = ch.sections.find((s) => /engine/i.test(s.name));
  const engineGroups = new Set(
    engine.ecus.filter((e) => e.group).map((e) => e.group.toLowerCase())
  );
  const engineTargets = plan.filter(
    (t) => t.group && engineGroups.has(t.group) && t.section === engine.name
  );
  assert.strictEqual(engineTargets.length, engineGroups.size);
  assert.ok(
    engine.ecus.length > engineTargets.length * 3,
    'E46 engine did not collapse meaningfully'
  );
  ok(`E46 collapses ${rawCount} config rows to ${plan.length} bus probes`);
}

{
  const misses = [];
  for (const ch of CHASSIS) {
    for (const t of S.sweepPlan(ch)) {
      if (t.group && !SHIPPED.has(t.group)) misses.push(`${ch.id}:${t.group}`);
    }
  }
  assert.deepStrictEqual(
    misses,
    [],
    `groups referenced but not shipped: ${misses.join(', ')}`
  );
  ok('every group in every plan is shipped in data/groups (strict path live)');
}

{
  // ungrouped rows stay the exception
  let grouped = 0,
    solo = 0;
  for (const ch of CHASSIS) {
    for (const t of S.sweepPlan(ch)) t.group ? grouped++ : solo++;
  }
  assert.ok(
    grouped > solo * 2,
    `only ${grouped} grouped vs ${solo} ungrouped targets across all chassis`
  );
  ok(`grouped targets dominate (${grouped} grouped / ${solo} ungrouped)`);
}

{
  for (const ch of CHASSIS) {
    for (const t of S.sweepPlan(ch)) {
      assert.ok(t.section, `${ch.id}: target ${t.group} lost its section`);
    }
  }
  ok('every target keeps the section it came from');
}

{
  const ch = CHASSIS.find((c) => c.id === 'E46');
  const plan = S.sweepPlan(ch);
  assert.strictEqual(plan[0].section, ch.sections[0].name);
  ok('plan order follows the config (INPA menu order), engine section first');
}

// ---- 3. variant -> config row ----

{
  const t = {
    group: 'd_0012',
    ecus: [
      { code: 'MS430', sgbd: 'ms430ds0', label: 'MS43 for M54' },
      {
        code: 'BMS46',
        sgbd: 'bms46ds0',
        label: 'BMS46 for M43',
        variants: ['bms46ds1'],
      },
    ],
  };
  assert.strictEqual(S.rowForVariant(t, 'ms430ds0').code, 'MS430');
  ok('an identified variant matches its own config row');

  assert.strictEqual(S.rowForVariant(t, 'bms46ds1').code, 'BMS46');
  ok('an identified variant matches a row via its declared aliases');

  assert.strictEqual(S.rowForVariant(t, 'MS430DS0').code, 'MS430');
  ok('variant matching is case-insensitive');

  assert.strictEqual(
    S.rowForVariant(t, 'ms450ds0'),
    null,
    'an unlisted variant must NOT borrow a sibling row for its label'
  );
  ok('an unlisted variant yields no row, so the identified name is the label');
}

{
  assert.ok(S.sameSgbd('MS430DS0', 'ms430ds0'));
  assert.ok(!S.sameSgbd('ms430ds0', 'ms450ds0'));
  assert.ok(
    !S.sameSgbd(null, undefined) === false || S.sameSgbd(null, undefined)
  );
  ok('sameSgbd compares case-insensitively');
}

// ---- 4. identification fields ----

{
  // set 0 is the system set
  const sets = [
    { _SYSTEM: 1 },
    { SG_VARIANTE: 'MS430DS0', AIF_SW_NR: '7519308' },
  ];
  assert.strictEqual(S.identValue(sets, S.IDENT_FIELDS), 'MS430DS0');
  assert.strictEqual(S.identValue(sets, S.IDENT_BUILD), '7519308');
  assert.strictEqual(S.identValue([{ _S: 1 }], S.IDENT_FIELDS), null);
  ok('identification reads the variant and build fields, or reports nothing');

  const both = [{ _S: 1 }, { VARIANTE: 'GENERIC', SG_VARIANTE: 'SPECIFIC' }];
  assert.strictEqual(S.identValue(both, S.IDENT_FIELDS), 'SPECIFIC');
  ok('the first listed identification field wins (preference order)');
}

{
  assert.ok(
    /identJobFor/.test(CODE),
    'sweep.js no longer asks the module which ident job it declares'
  );
  assert.ok(
    !/run\/IDENT`/.test(CODE),
    'sweep.js still hardcodes the IDENT job name'
  );
  assert.ok(
    !/INITIALISIERUNG/.test(CODE),
    'sweep.js would run INITIALISIERUNG, which the write classifier guards'
  );
  ok('the ident job is discovered per module, never assumed');
}

{
  // No write job is picked as an ident read, over every shipped job name.
  const bv = { window: {}, console };
  vm.createContext(bv);
  require('./load_bestvm.js').loadBestvm(bv);
  assert.strictEqual(
    typeof bv.isWriteJob,
    'function',
    'bestvm/ no longer exposes isWriteJob'
  );

  const pk = { console, isWriteJob: bv.isWriteJob };
  vm.createContext(pk);
  for (const n of ['IDENT_JOB_RE', 'IDENT_WRITE_RE', 'isIdentReadJob']) {
    const m = new RegExp(`^const ${n} =`, 'm').exec(SRC);
    assert.ok(m, `sweep.js no longer declares ${n}`);
    const end = SRC.indexOf(';', m.index) + 1;
    vm.runInContext(`${SRC.slice(m.index, end)}\n;this.${n} = ${n};`, pk);
  }

  // isWriteJob alone does not catch IDENT_SCHREIBEN
  assert.strictEqual(
    bv.isWriteJob('IDENT_SCHREIBEN'),
    false,
    'isWriteJob now guards IDENT_SCHREIBEN -- re-check whether the explicit ' +
      'write-verb gate in sweep.js is still the right one'
  );
  assert.strictEqual(
    pk.isIdentReadJob('IDENT_SCHREIBEN'),
    false,
    'the sweep would run IDENT_SCHREIBEN as an identification read'
  );

  const names = new Set();
  const tree = path.join(ROOT, 'data', 'chassis');
  if (fs.existsSync(tree)) {
    for (const ch of fs.readdirSync(tree)) {
      const cd = path.join(tree, ch);
      if (!fs.statSync(cd).isDirectory()) continue;
      for (const sg of fs.readdirSync(cd)) {
        const jc = path.join(cd, sg, 'job-code.json.gz');
        if (!fs.existsSync(jc)) continue;
        // parse only the "jobs" object, else the whole file
        let d;
        try {
          const raw = zlib.gunzipSync(fs.readFileSync(jc));
          const at = raw.indexOf('"jobs":{');
          const end = at < 0 ? -1 : raw.indexOf('}', at);
          d =
            end > 0
              ? { jobs: JSON.parse(raw.toString('utf8', at + 7, end + 1)) }
              : JSON.parse(raw.toString());
        } catch {
          continue;
        }
        for (const j of Object.keys(d.jobs || {})) {
          if (/^(IDENT|IDENTIFIKATION)(_|$)/i.test(j)) names.add(j);
        }
      }
    }
  }
  assert.ok(
    names.size > 20,
    `only ${names.size} ident job names found -- is data/chassis generated?`
  );
  const writes = [...names].filter(
    (n) =>
      /(SCHREIBEN|_SETZEN|_WRITE|PROGRAMMIER)/i.test(n) && pk.isIdentReadJob(n)
  );
  assert.deepStrictEqual(
    writes,
    [],
    `the sweep would run these WRITE jobs as identification: ${writes.join(', ')}`
  );
  ok(
    `no write job is selectable as an ident read (${names.size} names in corpus)`
  );
}

// ---- 5. routes exist ----

{
  // the web build only routes /api/ecu/<s>/run/<JOB>
  assert.ok(!/\/read`/.test(CODE), 'sweep.js still calls the dead /read route');
  assert.ok(
    !/\/clear`/.test(CODE),
    'sweep.js still calls the dead /clear route'
  );
  // optional fault-read argument
  assert.ok(
    /run\/FS_LESEN(\$\{[^}]*\})?`/.test(CODE),
    'sweep.js must read via run/FS_LESEN'
  );
  assert.ok(
    /run\/FS_LOESCHEN`/.test(CODE),
    'sweep.js must clear via run/FS_LOESCHEN'
  );

  const shim = require('./webshim_src').readWebshimSource();
  const run =
    /\/\^\\\/api\\\/ecu\\\/\(\[\^\/\]\+\)\\\/run/.test(shim) ||
    /api\\\/ecu\\\/\(\[\^\/\]\+\)\\\/run/.test(shim);
  assert.ok(run, 'webshim no longer routes /api/ecu/<sgbd>/run/<job>');
  ok('the sweep calls only routes the web build actually serves');
}

{
  const auto = fs
    .readFileSync(
      path.join(ROOT, 'app/renderer/screens/sweep/autoscan.js'),
      'utf8'
    )
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
  assert.ok(
    !/\/read`/.test(auto),
    'autoscan.js still calls the dead /read route'
  );
  ok('autoscan.js reads through the live route too');
}

{
  assert.ok(S.isMissingJob(new Error('404 not found')));
  assert.ok(S.isMissingJob(new Error('no job code shipped for xyz')));
  assert.ok(S.isMissingJob(new Error('no static route for /api/ecu/x/read')));
  assert.ok(
    !S.isMissingJob(new Error('IFH-0009: no answer from ECU (timeout)'))
  );
  ok('a missing job is told apart from a silent bus');
}

// ---- 6. safety ----

{
  // A silent runnable group means absent; never read a sibling instead.
  const body = declSource('resolveTarget');
  assert.ok(
    /state: 'absent'/.test(body),
    'resolveTarget no longer reports absence'
  );
  const strictBranch = body.slice(
    body.indexOf('groupRunnable'),
    body.indexOf('const ecu = t.ecus[0]')
  );
  assert.ok(
    !/t\.ecus\[0\]/.test(strictBranch.replace(/rowForVariant\([^)]*\)/g, '')),
    'a silent runnable group can still fall back to a configured sibling'
  );
  ok('a silent runnable group reports absence, never a sibling read');
}

{
  const clear = declSource('clearModule');
  assert.ok(
    /re-read/i.test(clear) && /readFaults/.test(clear),
    'clearModule no longer proves the clear by re-reading'
  );
  assert.ok(/confirmDialog/.test(clear), 'clearModule no longer confirms');
  ok('clearing confirms first and proves the result by re-reading');
}

console.log(`\nsweep: ${passed} checks passed`);
