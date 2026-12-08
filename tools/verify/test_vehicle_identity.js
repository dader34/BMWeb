// Checks vehicle identity (masters, key bits to SA numbers, FA parsing, discovery) against the shipped tables.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

// source of one identity screen piece
function pieceSrc(piece) {
  const p = path.join(
    ROOT,
    'app',
    'renderer',
    'screens',
    'vehicle-identity',
    `${piece}.js`
  );
  assert.ok(fs.existsSync(p), `identity screen piece missing: ${p}`);
  return fs.readFileSync(p, 'utf8');
}

global.window = global;
const TABLES = path.join(ROOT, 'app', 'renderer', 'data', 'tables.js');
assert.ok(
  fs.existsSync(TABLES),
  'data/tables.js missing -- run tools/decompile/ncs_tables.py --write'
);

eval(fs.readFileSync(TABLES, 'utf8'));
assert.ok(window.BMW_TABLES, 'tables.js did not set BMW_TABLES');

const VI = require('../../app/renderer/core/vehicle-identity/index.js');

// ---- 1. identity masters (SGFAM) ----

{
  const m = VI.identityMasters('E46');
  const byName = Object.fromEntries(m.map((x) => [x.sg, x]));
  // KMB and EWS hold the coding key, AKMB and ALSZ the vehicle order
  assert.deepStrictEqual(m.map((x) => x.sg).sort(), [
    'AKMB',
    'ALSZ',
    'EWS',
    'KMB',
  ]);
  assert.strictEqual(byName.KMB.zcs, true);
  assert.strictEqual(byName.KMB.fa, false);
  assert.strictEqual(byName.EWS.zcs, true);
  assert.strictEqual(byName.EWS.fa, false);
  assert.strictEqual(byName.AKMB.fa, true);
  assert.strictEqual(byName.AKMB.zcs, false);
  assert.strictEqual(byName.ALSZ.fa, true);
  ok('SGFAM: E46 has 4 identity masters, FA/ZCS split as BMW ships it');
}

{
  const m = Object.fromEntries(VI.identityMasters('E46').map((x) => [x.sg, x]));
  assert.strictEqual(m.KMB.cabd, 'C_KMB46');
  assert.strictEqual(m.AKMB.cabd, 'C_KMB46');
  assert.strictEqual(m.ALSZ.cabd, 'C_LSZA');
  assert.strictEqual(m.EWS.cabd, 'C_EWS3');
  ok('SGFAM: CABD per master, AKMB and KMB share C_KMB46');
}

{
  const chassis = Object.keys(window.BMW_TABLES);
  assert.ok(chassis.length >= 10, `only ${chassis.length} chassis`);
  for (const ch of chassis) {
    if (!window.BMW_TABLES[ch].sgfam) continue;
    assert.ok(VI.identityMasters(ch).length > 0, `${ch}: no identity master`);
  }
  ok(
    `SGFAM: every chassis with a family map names a master (${chassis.length})`
  );
}

{
  assert.deepStrictEqual(VI.identityMasters('NOPE'), []);
  assert.deepStrictEqual(VI.identityMasters(null), []);
  ok('SGFAM: unknown chassis yields no masters rather than throwing');
}

// ---- 2. mask matching ----

{
  assert.strictEqual(VI.maskHolds('00000080', '00000080'), true);
  assert.strictEqual(VI.maskHolds('000000FF', '00000080'), true);
  assert.strictEqual(VI.maskHolds('0000007F', '00000080'), false);
  ok('mask: holds only when every named bit is set');
}

{
  assert.strictEqual(VI.maskHolds('FFFFFFFF', '00000000'), false);
  ok('mask: an all-zero mask matches nothing, not everything');
}

{
  // 64-bit keys
  assert.strictEqual(
    VI.maskHolds('8000000000000000', '8000000000000000'),
    true
  );
  assert.strictEqual(
    VI.maskHolds('7FFFFFFFFFFFFFFF', '8000000000000000'),
    false
  );
  assert.strictEqual(
    VI.maskHolds('FFFFFFFFFFFFFFFF', '0000000000000001'),
    true
  );
  ok('mask: 64-bit keys compare exactly (bit 63 survives)');
}

{
  assert.strictEqual(VI.maskHolds('0000', '00000080'), false, 'width mismatch');
  assert.strictEqual(VI.maskHolds(null, '00000080'), false);
  ok('mask: mismatched width or missing key declines');
}

// ---- 3. coding keys -> SA numbers ----

// ---- 3a. K00 table, E39 M5 keys ----
const E39_M5 = { gm: '54930000', sa: '55A0001A914D9167', vn: '4B10100009' };
const E39_M5_OPTIONS = [
  '194',
  '214',
  '223',
  '260',
  '261',
  '316',
  '364',
  '403',
  '550',
  '602',
  '645',
  '670',
  '677',
];

{
  const rows = VI.sabitsMatches('E39', E39_M5);
  assert.ok(rows.length >= 13, `only ${rows.length} K00 rows hold`);
  const held = new Set(rows.map((r) => String(parseInt(r.key, 10))));
  for (const n of ['194', '223', '316', '364', '403', '645', '677']) {
    assert.ok(held.has(n), `K00 row for ${n} does not hold`);
  }
  ok('K00: the seven E39 options ZST.000 lost all hold for the M5 keys');
}

{
  const r = VI.saCodesFromZcs('E39', E39_M5);
  for (const n of E39_M5_OPTIONS) {
    assert.ok(r.codes.includes(n), `${n} missing from ${r.codes}`);
  }
  assert.ok(r.resolved);
  for (const k of ['LIM', 'S62B50', 'MAN', 'US']) {
    assert.ok(r.keywords.includes(k), `${k} missing`);
  }
  ok("bridge (E39): the photo's 13 options and the DE93 body/engine/gearbox");
}

{
  const r = VI.saCodesFromZcs('E39', {
    gm: '54930000',
    sa: '0000000000000001',
    vn: '0000000000',
  });
  assert.ok(r.codes.includes('223'), '223 (EDC) is SA bit 0');
  assert.ok(!r.codes.includes('194'), '194 must not hold without its bit');
  ok('K00: a row matches only where its bits are actually set');
}

// ---- 3b. chassis from the GM key ----

{
  const r = VI.chassisFromKeys({ gm: E39_M5.gm, sa: '', vn: '' });
  assert.ok(r.length >= 1, 'no chassis claims the GM');
  assert.strictEqual(r[0].chassis, 'E39');
  assert.strictEqual(r[0].key, 'DE93');
  assert.ok(r[0].keywords.includes('S62B50'));
  ok('detect: GM 54930000 names E39 (type DE93) with no chassis given');
}

{
  const t = window.BMW_TABLES;
  for (const ch of Object.keys(t)) {
    if (ch.startsWith('_')) continue;
    const row = (t[ch].zst || []).find(
      (r) => /[^0]/.test(r.gm) && !/^\d+$/.test(r.key)
    );
    if (!row) continue;
    const r = VI.chassisFromKeys({ gm: row.gm, sa: '', vn: '' });
    assert.ok(
      r.some((x) => x.chassis === ch),
      `${ch}: its own type key ${row.key} (GM ${row.gm}) is not claimed`
    );
  }
  const none = VI.chassisFromKeys({
    gm: '00000000',
    sa: 'FFFFFFFFFFFFFFFF',
    vn: 'FFFFFFFFFF',
  });
  assert.deepStrictEqual(none, []);
  ok('detect: every chassis claims its own type keys; SA bits alone name none');
}

{
  const m = VI.identityMasters('E39')
    .map((x) => x.sg)
    .sort();
  assert.deepStrictEqual(m, ['EWS', 'IKE', 'KMB']);
  ok('SGFAM: E39 identity masters are the cluster and EWS, as PA Soft reads');
}

{
  const r = VI.saCodesFromZcs('E46', {
    gm: '00000000',
    sa: '0000000000000080',
    vn: '0000000000',
  });
  assert.ok(r.keywords.includes('FOND_AIRBAG'), 'keyword not found');
  assert.ok(r.codes.includes('261'), `261 not in ${r.codes}`);
  assert.strictEqual(r.resolved, true);
  ok('bridge: SA bit 0x80 -> FOND_AIRBAG -> SA 261');
}

{
  const r = VI.saCodesFromZcs('E46', {
    gm: '00000000',
    sa: '0000200000000000',
    vn: '0000000000',
  });
  assert.ok(r.keywords.includes('NEBELSCHEINW'));
  assert.ok(r.codes.includes('520'), `520 not in ${r.codes}`);
  ok('bridge: fog lights resolve to SA 520');
}

{
  const r = VI.saCodesFromZcs('E46', {
    gm: '00000000',
    sa: '0000080000000000',
    vn: '0000000000',
  });
  assert.ok(r.keywords.includes('KLIMAAUTOMATIK'));
  assert.ok(
    r.codes.includes('534') && r.codes.includes('857'),
    `expected 534 and 857, got ${r.codes}`
  );
  ok('bridge: one keyword may carry several SA numbers (534 + 857)');
}

{
  const r = VI.saCodesFromZcs('E46', {
    gm: '00000000',
    sa: '0000000000200000',
    vn: '0018640620',
  });
  assert.ok(
    r.keywords.length > r.codes.length,
    'expected some keywords to carry no SA number'
  );
  assert.ok(r.unresolved.length > 0, 'unresolved must be reported');
  for (const k of r.unresolved) {
    assert.ok(!r.codes.includes(k), 'unresolved leaked into codes');
  }
  ok(
    `bridge: reports what it could not resolve (${r.unresolved.length} keywords)`
  );
}

{
  const r = VI.saCodesFromZcs('E46', {
    gm: 'FFFFFFFF',
    sa: 'FFFFFFFFFFFFFFFF',
    vn: 'FFFFFFFFFF',
  });
  assert.deepStrictEqual(r.codes, [], 'blank SA key must yield no codes');
  assert.strictEqual(r.resolved, false, 'blank key is not resolved');
  assert.strictEqual(r.blank, true, 'blank key must be flagged blank');
  assert.strictEqual(r.keywords.length, 0, 'blank key must match no keywords');
  ok('bridge: a blank all-FF SA key invents no options');
}

{
  const r = VI.saCodesFromZcs('E46', {
    gm: 'C1FFFFFF-2',
    sa: 'C2FFFFFFFFFFFFFFFF-S',
    vn: 'C3FFFFFFFF-U',
  });
  assert.deepStrictEqual(
    r.codes,
    [],
    'tagged blank SA key must yield no codes'
  );
  assert.strictEqual(r.blank, true, 'tagged blank key must be flagged blank');
  ok('bridge: a channel-tagged blank SA key (C2...-S) also invents nothing');
}

{
  const r = VI.saCodesFromZcs('E46', {
    gm: '00000000',
    sa: '0000000000200000',
    vn: '0018640620',
  });
  const stamps = Object.keys(r.ci);
  assert.ok(stamps.length > 0, 'expected coding-index stamps');
  for (const sg of stamps) {
    assert.strictEqual(typeof r.ci[sg], 'number');
    assert.ok(
      !r.keywords.includes(`${sg}_CI_${r.ci[sg]}`),
      'CI stamp leaked into the equipment keywords'
    );
  }
  ok(`bridge: coding-index stamps kept apart from equipment (${stamps})`);
}

{
  const r = VI.saCodesFromZcs('E46', {
    gm: '00000000',
    sa: '0000000000000000',
    vn: '0000000000',
  });
  assert.deepStrictEqual(r.codes, []);
  assert.strictEqual(r.resolved, false);
  ok('bridge: an all-zero key resolves nothing and reports unresolved');
}

{
  const r = VI.saCodesFromZcs('E46', {
    gm: '00000000',
    sa: '0000000000000080',
    vn: '0000000000',
  });
  for (const c of r.codes) {
    assert.ok(/^[1-9][0-9]*$/.test(c), `padded or non-numeric code ${c}`);
  }
  ok('bridge: SA numbers are unpadded decimal, as predicates spell them');
}

// ---- 4. vehicle order (FA) ----

const FA = 'E46_#0303*BW32%0A08&N6TT|7531125$205$210$880';

{
  const f = VI.parseFa(FA);
  assert.strictEqual(f.br, 'E46');
  assert.strictEqual(f.date, '#0303');
  assert.strictEqual(f.typ, 'BW32');
  assert.strictEqual(f.lack, '0A08');
  assert.strictEqual(f.polster, 'N6TT');
  assert.deepStrictEqual(f.zusbau, ['7531125']);
  assert.deepStrictEqual(f.sa, ['205', '210', '880']);
  ok('FA: every marker lands in its own field');
}

{
  const f = VI.parseFa(FA);
  assert.ok(f.date.startsWith('#'), 'the # must stay part of the date token');
  ok('FA: the date keeps its # (the dictionary keys it that way)');
}

{
  const f = VI.parseFa(FA);
  assert.strictEqual(VI.formatFa(f), FA);
  ok('FA: parse -> format round-trips byte for byte');
}

{
  const long = 'E90_#0907*VA31%A52%&LCSW|7531125|7529012$205$210$249$494$880';
  assert.strictEqual(VI.formatFa(VI.parseFa(long)), long);
  ok('FA: round-trips repeated markers and empty values');
}

{
  assert.deepStrictEqual(VI.saCodesFromFa(FA), ['205', '210', '880']);
  assert.deepStrictEqual(
    VI.saCodesFromFa('E46_$0205$210'),
    ['205', '210'],
    'zero-padded SA must normalise to the predicate spelling'
  );
  ok('FA: SA tokens are catalog numbers, normalised unpadded');
}

{
  assert.strictEqual(VI.parseFa(''), null);
  assert.strictEqual(VI.parseFa(null), null);
  assert.strictEqual(VI.parseFa('NOMARKERS'), null);
  assert.deepStrictEqual(VI.saCodesFromFa(''), []);
  ok('FA: junk input declines rather than inventing an order');
}

{
  assert.ok(
    /AUTOMATIK/.test(VI.saLabel('E46', '205') || ''),
    'SA 205 should be named AUTOMATIK'
  );
  assert.strictEqual(VI.saLabel('E46', '999999'), null);
  ok('FA: SA numbers get their order-dictionary label, or null');
}

{
  // English names by build date, since numbers were reused
  const SA = path.join(ROOT, 'app', 'renderer', 'data', 'sanames.js');
  assert.ok(
    fs.existsSync(SA),
    'data/sanames.js missing -- run tools/etk_sa_names.py --db etk.sqlite'
  );

  eval(fs.readFileSync(SA, 'utf8'));
  assert.ok(window.BMW_SA_NAMES, 'sanames.js did not set BMW_SA_NAMES');
  assert.strictEqual(VI.saName('0530', 20010100), 'Air conditioning');
  assert.strictEqual(VI.saName('534', 20010100), 'Automatic air conditioning');
  assert.strictEqual(VI.saName('199', 19980601), 'without catalytic converter');
  assert.strictEqual(VI.saName('199', 20010100), 'Equipment for leaded fuel');
  assert.strictEqual(VI.saName('199', 0), 'without catalytic converter');
  assert.strictEqual(VI.saName('807', 20010100), 'National version Japan');
  assert.strictEqual(VI.saName('999999', 20010100), null);
  assert.strictEqual(VI.saName('249', 19980601), null);
  ok('FA: SA numbers get their ETK English name, picked by build date');
}

// ---- 5. both paths agree ----

{
  const viaFa = VI.saCodesFromFa('E46_$261');
  const viaZcs = VI.saCodesFromZcs('E46', {
    gm: '00000000',
    sa: '0000000000000080',
    vn: '0000000000',
  }).codes;
  assert.ok(
    viaFa.includes('261') && viaZcs.includes('261'),
    'the two identity paths disagree on SA 261'
  );
  ok('both identity paths land in the SA-number namespace');
}

// ---- 6. finding the key region ----
// The region moves between coding variants; it is found by its check characters.

{
  const Zcs = require('../../app/renderer/core/coding/zcs.js');
  global.CodingZcs = Zcs;
  eval(pieceSrc('record'));
  assert.strictEqual(typeof viFindRegion, 'function');

  const region = (gm, sa, vn) => {
    const out = [];
    const push = (full, n) => {
      for (let i = 0; i < n * 2; i += 2)
        out.push(parseInt(full.substr(i, 2), 16));
      out.push(full.charCodeAt(n * 2)); // check character
    };
    push(Zcs.formatGm(gm), 4);
    push(Zcs.formatSa(sa), 8);
    push(Zcs.formatVn(vn), 5);
    return out;
  };
  const REG = region('1A2B3C4D', '0000000000000080', '0018640620');
  assert.strictEqual(REG.length, 20);

  for (const off of [0, 7, 104, 368]) {
    const blob = new Array(off)
      .fill(0xaa)
      .concat(REG, new Array(11).fill(0x55));
    const found = viFindRegion(blob);
    assert.ok(found, `region planted at ${off} was not found`);
    assert.strictEqual(found.offset, off);
    assert.strictEqual(found.sa, '0000000000000080');
  }
  ok('region: found by check character at any offset (incl. word 104 and 368)');

  assert.strictEqual(viFindRegion(new Array(60).fill(0xaa)), null);
  assert.strictEqual(viFindRegion(new Array(60).fill(0x00)), null);
  assert.strictEqual(viFindRegion([1, 2, 3]), null, 'too short');
  ok('region: declines rather than falling back to offset 0');
}

// ---- 7. discovery ----
// Identity jobs are picked from each SGBD's declared results, not by name.

(async () => {
  const zlib = require('zlib');
  const bestvm = fs.readFileSync(
    path.join(ROOT, 'app', 'renderer', 'core', 'bestvm', 'write-guard.js'),
    'utf8'
  );
  eval(bestvm);
  assert.strictEqual(
    typeof isWriteJob,
    'function',
    'the write classifier must load: discovery depends on it'
  );

  const metaOf = (sgbd) =>
    JSON.parse(
      zlib.gunzipSync(
        fs.readFileSync(
          path.join(ROOT, 'data', 'ecu-src', `${sgbd}.meta.json.gz`)
        )
      )
    );

  // stub for the jobs and results routes
  global.api = async (route) => {
    const m = /^\/api\/ecu\/([^/]+)\/(jobs|results)(?:\/(.+))?$/.exec(route);
    if (!m) throw new Error(`unexpected route ${route}`);
    const jobs = metaOf(m[1]).jobs;
    if (m[2] === 'jobs') return Object.keys(jobs);
    const j = jobs[decodeURIComponent(m[3])];
    if (!j) throw new Error(`results/${m[3]} not found`);
    return (j.results || []).map((r) => `${r.name} : ${r.comment || ''}`);
  };

  eval(pieceSrc('discovery'));
  assert.strictEqual(typeof viPickZcsJob, 'function');

  const jobsOf = async (sgbd) => viJobs(sgbd);

  // the third key may be named VM or VN
  const ews = await viPickZcsJob('ews', await jobsOf('ews'));
  assert.ok(ews, 'ews declares ZCS_LESEN and must be found');
  assert.strictEqual(ews.job, 'ZCS_LESEN');
  assert.deepStrictEqual(ews.keys, { gm: 'GM', sa: 'SA', vn: 'VM' });
  ok('discovery: ews key names come from the declaration (VM, not VN)');

  const kJobs = await jobsOf('kombi46');
  const kombi = await viPickZcsJob('kombi46', kJobs);
  assert.ok(kombi, 'kombi46 holds the coding key');
  assert.strictEqual(kombi.job, 'ZCS_LESEN');
  const kombiFa = await viPickFaJob('kombi46', kJobs);
  assert.ok(kombiFa && kombiFa.job === 'C_FA_LESEN');
  assert.strictEqual(kombiFa.result, 'FAHRZEUGAUFTRAG');
  ok('discovery: the E46 cluster is found as kombi46, holding both records');

  const cJobs = await jobsOf('cas');
  const cas = await viPickFaJob('cas', cJobs);
  assert.ok(cas, 'cas holds the vehicle order');
  assert.strictEqual(cas.result, 'FAHRZEUGAUFTRAG');
  assert.strictEqual(
    await viPickZcsJob('cas', cJobs),
    null,
    'cas has no coding key and must not claim one'
  );
  ok('discovery: E60+ resolves to the order, and declines the key');

  // never a write job
  for (const sgbd of ['ews', 'kombi46', 'cas']) {
    const js = await jobsOf(sgbd);
    const picked = [await viPickZcsJob(sgbd, js), await viPickFaJob(sgbd, js)]
      .filter(Boolean)
      .map((x) => x.job);
    for (const j of picked) {
      assert.strictEqual(
        isWriteJob(j),
        false,
        `${sgbd}: picked a write (${j})`
      );
    }
  }
  ok('discovery: only read jobs are ever selected');

  assert.strictEqual(await viPickZcsJob('lsz', []), null);
  assert.strictEqual(await viPickFaJob('lsz', []), null);
  assert.strictEqual(
    await viPickZcsJob('lsz', await jobsOf('lsz')),
    null,
    'lsz declares no key-returning job and must not be claimed as a master'
  );
  ok('discovery: a module without the job is not claimed as a master');

  console.log(`vehicle-identity: ${passed} tests passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
