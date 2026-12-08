// The browser .IPO reader decodes the same tokens as the Python decoder's dumps.
//
//   V=1 node tools/verify/test_ipofile.js     # per-check output

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..', '..');
const SGDAT = path.join(ROOT, 'vendor', 'EC-APPS', 'INPA', 'SGDAT');
const IR = path.join(ROOT, 'data', 'inpa-ir');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

if (!fs.existsSync(SGDAT)) {
  console.log('test_ipofile: no vendor/EC-APPS tree, skipped');
  process.exit(0);
}

const { loadClassic } = require('./lib/load_classic.js');
const F = loadClassic('core/ipofile/');

/** One ECU's .IPO, either extension case. */
function ipoPath(stem) {
  for (const ext of ['.IPO', '.ipo']) {
    const p = path.join(SGDAT, stem + ext);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** The shipped Python dump for a stem, or null. */
function reference(stem) {
  const plain = path.join(IR, `${stem}.ipoexec.json`);
  if (fs.existsSync(plain)) return JSON.parse(fs.readFileSync(plain, 'utf8'));
  const gz = `${plain}.gz`;
  if (fs.existsSync(gz))
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(gz)).toString());
  return null;
}

/** The tokens without builtin call names. */
function withoutCallNames(procs) {
  const out = {};
  for (const name of Object.keys(procs)) {
    out[name] = procs[name].map((t) => {
      if (t.op !== 'call') return t;
      const c = Object.assign({}, t);
      delete c.name;
      return c;
    });
  }
  return out;
}

// ---- 1. named files, token for token ----
// one per dialect
const NAMED = ['MUST_EXX', 'e46', 'MS450', 'IHKA46', 'ABGAS'];
let stale = 0;
for (const stem of NAMED) {
  const p = ipoPath(stem);
  assert.ok(p, `${stem}: no .IPO in SGDAT`);
  const ref = reference(stem);
  assert.ok(ref, `${stem}: no shipped dump to compare against`);
  const got = F.ipofDecodeExec(new Uint8Array(fs.readFileSync(p)), stem);

  assert.deepStrictEqual(
    Object.keys(got.procs),
    Object.keys(ref.procs),
    `${stem}: the proc inventory differs`
  );
  assert.deepStrictEqual(got.byid, ref.byid, `${stem}: byid differs`);

  if (JSON.stringify(got.procs) === JSON.stringify(ref.procs)) {
    ok(`${stem}: ${Object.keys(got.procs).length} procs byte-identical`);
    continue;
  }
  // only a builtin's name may differ
  assert.deepStrictEqual(
    withoutCallNames(got.procs),
    withoutCallNames(ref.procs),
    `${stem}: token streams differ beyond call naming`
  );
  stale += 1;
  ok(`${stem}: tokens identical, shipped dump predates a builtin name`);
}
if (stale && process.env.V) {
  console.log(`  note: ${stale} shipped dump(s) older than the builtin table`);
}

// ---- 2. format anchors ----
// as in test_disasm.py, pinned against BMW's MUST_EXX.SRC
{
  const data = new Uint8Array(fs.readFileSync(ipoPath('MUST_EXX')));
  const pool = F.ipofFindPool(data);
  assert.ok(pool.start !== null, 'MUST_EXX: no constant pool found');
  assert.deepStrictEqual(
    pool.entries[0x0c3d],
    ['s', 'Read analog status'],
    'MUST_EXX pool anchor moved: every string index would be shifted'
  );
  ok('MUST_EXX: the pool anchor lands on its known string');

  const exec = F.ipofDecodeExec(data, 'MUST_EXX');
  const instr = exec.procs.instr;
  assert.ok(instr, 'MUST_EXX declares instr');
  assert.deepStrictEqual(
    instr.filter((t) => t.op === 'decl').map((t) => t.type),
    ['string', 'int', 'int', 'int', 'bool'],
    'instr locals drifted from what BMW_STD.H declares'
  );
  assert.deepStrictEqual(
    instr.filter((t) => t.op === 'binop').map((t) => t.name),
    [
      'neg',
      'gt',
      'gt',
      'sub',
      'ge',
      'sub',
      'eq',
      'sub',
      'lt',
      'and',
      'add',
      'eq',
    ],
    'instr binop chain drifted'
  );
  assert.deepStrictEqual(
    instr.filter((t) => t.op === 'call').map((t) => t.name),
    ['strlen', 'strlen', 'midstr'],
    'instr calls drifted'
  );
  ok("instr matches BMW's own source, statement for statement");

  // the includes and the import table the report panel shows
  assert.ok(
    exec.includes.some((i) => /bmw_std\.h/i.test(i)),
    `MUST_EXX includes BMW_STD.H (got ${JSON.stringify(exec.includes)})`
  );
  assert.ok(
    Object.values(exec.imports).includes('GetPrivateProfileStringA'),
    'the DLL import table names its kernel32 entries'
  );
  ok('includes and DLL imports read out of Constant Data');
}

// ---- 3. jump targets are absolute byte offsets ----
// every target must land on a token
{
  const exec = F.ipofDecodeExec(
    new Uint8Array(fs.readFileSync(ipoPath('IHKA46'))),
    'IHKA46'
  );
  let checked = 0;
  for (const name of Object.keys(exec.procs)) {
    const toks = exec.procs[name];
    const at = new Set(toks.map((t) => t.at));
    const last = toks.length ? toks[toks.length - 1] : null;
    if (last) at.add(last.at + 4);
    for (const t of toks) {
      if (t.op !== 'jump' && t.op !== 'jfalse') continue;
      checked += 1;
      assert.ok(
        at.has(t.to) || t.to > last.at,
        `${name}: jump to ${t.to} lands between tokens`
      );
    }
  }
  assert.ok(checked > 50, `too few jumps checked (${checked})`);
  ok(`IHKA46: ${checked} jump targets land on tokens`);
}

// ---- 4. the corpus ----
// structure must match everywhere; a stale name is counted, not failed
{
  const stems = fs
    .readdirSync(SGDAT)
    .filter((f) => /\.ipo$/i.test(f))
    .map((f) => f.replace(/\.[^.]*$/, ''));
  const seen = new Set();
  let compared = 0;
  let identical = 0;
  let staleName = 0;
  const bad = [];
  for (const stem of stems) {
    if (seen.has(stem.toLowerCase())) continue;
    seen.add(stem.toLowerCase());
    const ref = reference(stem);
    if (!ref || !ref.procs) continue;
    let got;
    try {
      got = F.ipofDecodeExec(
        new Uint8Array(fs.readFileSync(ipoPath(stem))),
        stem
      );
    } catch (e) {
      // empty dump: the file has no declarations
      if (!Object.keys(ref.procs).length) continue;
      bad.push(`${stem}: ${e.message}`);
      continue;
    }
    compared += 1;
    if (
      JSON.stringify(got.procs) === JSON.stringify(ref.procs) &&
      JSON.stringify(got.byid) === JSON.stringify(ref.byid)
    ) {
      identical += 1;
    } else if (
      JSON.stringify(withoutCallNames(got.procs)) ===
        JSON.stringify(withoutCallNames(ref.procs)) &&
      JSON.stringify(got.byid) === JSON.stringify(ref.byid)
    ) {
      staleName += 1;
    } else {
      bad.push(stem);
    }
  }
  assert.deepStrictEqual(
    bad,
    [],
    `files whose tokens differ: ${bad.slice(0, 8).join(', ')}`
  );
  assert.ok(compared > 500, `too few files compared (${compared})`);
  ok(
    `corpus: ${identical}/${compared} byte-identical, ${staleName} stale-named, 0 differing`
  );
}

console.log(`test_ipofile: ${passed} checks passed`);
