// Coding selection against BMW's SGET: first matching row wins, ambiguity is
// reported, and every row is reachable.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

global.window = global;
const SGET = path.join(ROOT, 'app', 'renderer', 'data', 'sget.js');
assert.ok(
  fs.existsSync(SGET),
  'data/sget.js missing -- run tools/decompile/ncs_sget.py --write'
);

eval(fs.readFileSync(SGET, 'utf8'));
assert.ok(window.BMW_SGET, 'sget.js did not set BMW_SGET');

global.CodingAuftrag = require('../../app/renderer/core/coding/auftrag.js');
const S = require('../../app/renderer/core/coding/select.js');

// ---- 1. the row is the unit of selection ----

{
  // an absent predicate applies to every car
  assert.strictEqual(S.rowApplies({}, []), true);
  assert.strictEqual(S.rowApplies({ exprHex: '' }, ['205']), true);
  ok('row: no predicate applies to every car');
}

{
  // an unreadable predicate is not a match
  assert.strictEqual(S.rowApplies({ exprHex: 'ZZ' }, ['205']), false);
  assert.strictEqual(S.rowApplies({ exprHex: 'FF' }, ['205']), false);
  assert.strictEqual(S.rowApplies(null, ['205']), false);
  ok('row: an unreadable predicate declines rather than matching');
}

// ---- 2. real selection off BMW's own rows ----

{
  // E46 KMB slot: an early non-M3 takes the first row
  const r = S.resolveSlot('E46', 'KMB', []);
  assert.ok(r, 'the KMB slot must resolve for a plain car');
  assert.strictEqual(r.sgbd, 'c_kmb46');
  assert.strictEqual(r.file, 'KMB_E46.C02');
  assert.strictEqual(r.umrsg, 'KMB');
  ok('select: an early E46 resolves to c_kmb46 / KMB_E46.C02');
}

{
  // a late M3 takes a different file on the same SGBD
  const r = S.resolveSlot('E46', 'KMB', ['18', '199']);
  assert.ok(r);
  assert.strictEqual(
    r.sgname,
    'KMBE46M3',
    'an M3 must take the M3 coding file'
  );
  assert.notStrictEqual(r.file, 'KMB_E46.C02');
  ok('select: an M3 takes the M3 coding file, not the base one');
}

{
  // a slot nothing applies to yields null, never a default
  assert.strictEqual(S.resolveSlot('E46', 'NOSUCHSLOT', ['205']), null);
  assert.strictEqual(S.resolveSlot('NOPE', 'KMB', ['205']), null);
  ok('select: an unknown slot resolves to null, never a default');
}

// ---- 3. ambiguity is reported, not hidden ----

{
  // when rows name different modules, row order breaks the tie and it is reported
  const r = S.resolveSlot('E46', 'KMB', ['121']);
  assert.ok(r, 'S121 must still resolve');
  assert.strictEqual(r.ambiguous, true, 'S121 is a known ambiguous car');
  assert.ok(r.matched > 1, 'more than one row applied');
  assert.ok(
    r.alternatives.includes('kombi46r'),
    `expected kombi46r among alternatives, got ${r.alternatives}`
  );
  // first match wins, deterministically
  assert.strictEqual(r.sgbd, 'c_kmb46');
  ok('select: an ambiguous car resolves by row order AND reports it');
}

{
  // an unambiguous car is not flagged
  const r = S.resolveSlot('E46', 'KMB', []);
  assert.strictEqual(r.ambiguous, false);
  assert.deepStrictEqual(r.alternatives, []);
  ok('select: an unambiguous car is not flagged');
}

{
  // rows differing only by coding index are not ambiguous
  let sameSgbdMulti = 0;
  for (const codes of [[], ['191'], ['192'], ['18'], ['18', '196']]) {
    const r = S.resolveSlot('E46', 'KMB', codes);
    if (r && r.matched > 1 && !r.ambiguous) sameSgbdMulti++;
  }
  assert.ok(
    sameSgbdMulti > 0,
    'expected at least one car matching several rows on ONE module'
  );
  ok('select: several rows on one module is not reported as ambiguity');
}

// ---- 4. finding a module by its configured name ----

{
  const slots = S.slotsForSgbd('E46', 'c_kmb46');
  assert.ok(slots.length, 'c_kmb46 must belong to at least one slot');
  assert.ok(slots.includes('KMB') || slots.includes('AKMB'));
  ok(`select: a configured SGBD finds its slot(s) (${slots})`);
}

{
  // a module SGET does not mention comes back null
  assert.strictEqual(S.resolveModule('E46', 'not_a_module', ['205']), null);
  // modules SGET never names on a shared address are not resolved here
  for (const sg of ['bc_v', 'uhr_bc', 'msd80', 'msv80', 'amph70']) {
    assert.strictEqual(
      S.slotsForSgbd('E36', sg).length,
      0,
      `${sg} unexpectedly appeared in E36 SGET`
    );
    assert.strictEqual(
      S.slotsForSgbd('E90', sg).length,
      0,
      `${sg} unexpectedly appeared in E90 SGET`
    );
  }
  ok('select: modules absent from SGET resolve to null (the documented gap)');
}

// ---- 5. re-pointing a module list ----

{
  const mods = [
    { sgbd: 'c_kmb46', label: 'Instrument cluster' },
    { sgbd: 'lsz', label: 'Light switch' },
  ];
  // No codes: nothing is known about the car, so nothing is re-pointed.
  assert.deepStrictEqual(S.applySelection('E46', mods, []), mods);
  assert.deepStrictEqual(S.applySelection('E46', mods, null), mods);
  ok('apply: with no equipment codes the list is untouched');
}

{
  // `sgbd` keeps the diagnostic name; the coding file arrives beside it
  const mods = [{ sgbd: 'lsz', label: 'Light switch' }];
  const out = S.applySelection('E46', mods, ['26', '195']);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(
    out[0].sgbd,
    'lsz',
    'the diagnostic name must not be rewritten'
  );
  assert.ok(out[0].select, 'the selection must be attached');
  assert.strictEqual(
    out[0].select.sgbd,
    'c_lsza',
    'coding name goes in select'
  );
  assert.strictEqual(out[0].select.file, 'LSZ.C31');
  ok('apply: keeps the diagnostic sgbd, attaches the coding variant');
}

{
  // A module SGET does not cover passes through untouched, with no `select`.
  const mods = [{ sgbd: 'totally_unknown', label: 'X' }];
  const out = S.applySelection('E46', mods, ['205']);
  assert.deepStrictEqual(out, mods);
  ok('apply: an uncovered module passes through unchanged');
}

{
  // selection never adds or drops modules
  const mods = [
    { sgbd: 'lsz' },
    { sgbd: 'ews' },
    { sgbd: 'zke5' },
    { sgbd: 'unknown_thing' },
  ];
  const out = S.applySelection('E46', mods, ['26', '195']);
  assert.strictEqual(out.length, mods.length);
  assert.deepStrictEqual(
    out.map((m) => m.sgbd),
    mods.map((m) => m.sgbd)
  );
  ok('apply: annotates the list without adding or dropping modules');
}

// ---- 6. the corpus holds together ----

{
  // every row is reachable by some car
  const satisfiable = (row) => {
    const refs = [...new Set(row.refs || [])].map(String);
    if (!refs.length) return S.rowApplies(row, []);
    // exhaustive for small rows, bounded random search otherwise
    if (refs.length <= 14) {
      for (let m = 0; m < 1 << refs.length; m++) {
        const car = refs.filter((_, i) => m & (1 << i));
        if (S.rowApplies(row, car)) return true;
      }
      return false;
    }
    for (let t = 0; t < 20000; t++) {
      const car = refs.filter(() => Math.random() < 0.5);
      if (S.rowApplies(row, car)) return true;
    }
    return false;
  };

  let chassis = 0,
    rows = 0;
  const dead = [];
  for (const ch of Object.keys(window.BMW_SGET)) {
    const rs = S.rowsFor(ch);
    if (!rs.length) continue;
    chassis++;
    for (const r of rs) {
      rows++;
      if (!satisfiable(r)) dead.push(`${ch} ${r.UMRSG} ${r.SGBD} ${r.expr}`);
    }
  }
  // all ten files, including the E32/E34 rows that name no SGBD
  assert.strictEqual(
    chassis,
    10,
    `expected every one of the 10 chassis to have rows, got ${chassis}`
  );
  assert.deepStrictEqual(
    dead,
    [],
    `rows no car can satisfy:\n  ${dead.join('\n  ')}`
  );
  ok(
    `select: every SGET row is reachable by some car (${rows} rows, ${chassis} chassis)`
  );
}

{
  // a resolved row always names a module
  let checked = 0;
  for (const ch of Object.keys(window.BMW_SGET)) {
    for (const r of S.rowsFor(ch)) {
      const got = S.resolveSlot(ch, r.UMRSG, r.refs || []);
      if (!got) continue;
      assert.ok(got.sgbd, `${ch} ${r.UMRSG}: resolved with no sgbd`);
      checked++;
    }
  }
  assert.ok(checked > 100, `only ${checked} resolutions exercised`);
  ok(`select: every resolution names a module (${checked} checked)`);
}

{
  // predicate numbers are the chassis keyword table's ids, not catalogue numbers
  const tablesJs = path.join(__dirname, '../../app/renderer/data/tables.js');
  if (fs.existsSync(tablesJs)) {
    new Function('window', fs.readFileSync(tablesJs, 'utf8'))(window);
    const asw = window.BMW_TABLES.E46.asw;
    assert.ok(asw, 'tables.js carries no E46 keyword table');
    assert.strictEqual(asw.KMBI_CI_07, 121);
    assert.strictEqual(asw.KMBI_CI_08, 195);
    assert.strictEqual(asw.AUTOMATIK, 37);
    const used = new Set();
    for (const r of S.rowsFor('E46'))
      for (const id of r.refs || []) used.add(id);
    const known = new Set(Object.values(asw));
    assert.deepStrictEqual(
      [...used].filter((id) => !known.has(id)),
      [],
      'an E46 predicate uses a number the keyword table lacks'
    );
    // KMB: key-coded cars; AKMB: order-coded (PU01). Revision stamps are cumulative.
    const stamps = (upTo) => {
      const out = [];
      for (let n = 3; n <= upTo; n++) out.push(`KMBI_CI_0${n}`);
      return out;
    };
    const late = S.aswIds('E46', [], stamps(8));
    assert.deepStrictEqual(late, [121, 191, 192, 193, 194, 195]);
    const kmb = S.resolveSlot('E46', 'KMB', late);
    assert.ok(kmb, 'the late cluster resolved to nothing');
    assert.strictEqual(kmb.file, 'KMB_E46.C08');
    assert.strictEqual(kmb.sgbd, 'kombi46r');
    // one revision earlier, and the first
    assert.strictEqual(
      S.resolveSlot('E46', 'KMB', S.aswIds('E46', [], stamps(7))).file,
      'KMB_E46.C07'
    );
    assert.strictEqual(
      S.resolveSlot('E46', 'KMB', S.aswIds('E46', [], [])).file,
      'KMB_E46.C02'
    );
    // the same hardware in an order-coded car is the other slot's row
    const order = S.aswIds('E46', [], ['PU01', ...stamps(8)]);
    assert.strictEqual(S.resolveSlot('E46', 'AKMB', order).file, 'KMB_E46.C08');
    assert.strictEqual(
      S.resolveSlot('E46', 'KMB', order),
      null,
      'an order-coded car matched a key-coded row'
    );
    // catalogue 205 maps to keyword AUTOMATIK, id 37
    const auto = S.aswIds('E46', ['205'], []);
    assert.ok(auto.includes(37), 'catalogue 205 did not become AUTOMATIK (37)');
    assert.ok(
      !auto.includes(205),
      'catalogue 205 was passed through as id 205'
    );
    // catalogue numbers used as ids fall to the first row
    const blind = S.resolveSlot('E46', 'KMB', ['205', '210']);
    assert.strictEqual(blind.file, 'KMB_E46.C02', 'the blind case moved');
    assert.strictEqual(S.aswIds('E31', ['205'], []), null);
    ok(
      "select: predicates are evaluated in the keyword table's ids; a late cluster resolves to KMB_E46.C08 on KOMBI46R"
    );
  } else
    console.log(
      '  skip  keyword ids (app/renderer/data/tables.js not on disk)'
    );
}

console.log(`coding-select: ${passed} tests passed`);
