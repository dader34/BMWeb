#!/usr/bin/env node
// A deep link naming a variant opens the row whose INPA script declares it,
// not the first row on its address.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { irDeclaresSgbd } = require('../../app/renderer/screens/module/ir.js');
const T = require('./ecu_tree.js');
const ROOT = path.join(__dirname, '..', '..');
let passed = 0;
const ok = (m) => {
  passed++;
  if (process.env.V) console.log('  ok', m);
};

const cfg = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/chassis-config/E46.json'), 'utf8')
);
const rows = (cfg.sections || []).flatMap((s) =>
  (s.ecus || []).map((e) => ({ ...e, _sec: s.name }))
);

// a row's INPA script, as /api/ecu/<sgbd>/ipoexec serves it
const exec = (sgbd) => {
  const dir = T.ecuFolder('E46', sgbd);
  const p = dir && path.join(dir, 'ipoexec.json.gz');
  return p && fs.existsSync(p)
    ? JSON.parse(zlib.gunzipSync(fs.readFileSync(p)))
    : null;
};

// the resolution the screen performs, in the same order
function resolve(want, rec) {
  const direct = rows.find((e) => String(e.sgbd).toLowerCase() === want);
  if (direct) return direct;
  if (!rec) return null;
  const par = String(rec.identifiedVariantOf || '').toLowerCase();
  const grp = String(rec.group || '').toLowerCase();
  const onAddr = rows.filter(
    (e) => String(e.group || '').toLowerCase() === grp
  );
  const named = rows.find(
    (e) =>
      par &&
      (String(e.sgbd).toLowerCase() === par ||
        String(e.code || '').toLowerCase() === par)
  );
  return (
    onAddr.find((e) => irDeclaresSgbd(exec(e.sgbd), want)) ||
    named ||
    onAddr[0] ||
    null
  );
}

{
  // the real record, as /api/ecu/me9k_ng4/ecu serves it
  const rec = JSON.parse(
    fs.readFileSync(
      path.join(T.ecuFolder('E46', 'me9k_ng4'), 'ecu.json'),
      'utf8'
    )
  );
  // me9k_ng4's named parent is arbitrary on D_0012; it must not open a diesel row
  const onAddr = rows.filter(
    (e) =>
      String(e.group || '').toLowerCase() === String(rec.group).toLowerCase()
  );
  assert.ok(onAddr.length > 1, 'the engine address really is shared');
  const hit = resolve('me9k_ng4', rec);
  assert.ok(hit, 'the link still resolves to a row');
  // the script that declares the variant wins over the named parent
  const parent = String(rec.identifiedVariantOf).toUpperCase();
  assert.ok(
    onAddr.some((e) => String(e.code).toUpperCase() === parent),
    `the record names a row of its address (${parent})`
  );
  assert.notStrictEqual(
    parent,
    'ME9_4N',
    'the trap is gone: the record names the ME9 row itself'
  );
  assert.strictEqual(
    hit.code,
    'ME9_4N',
    'it opens on the ME9 row, whose script declares ME9K_NG4'
  );
  ok('a variant opens on the row whose INPA script declares it');
  const named = onAddr.find((e) => String(e.code).toUpperCase() === parent);
  assert.ok(
    !irDeclaresSgbd(exec(named.sgbd), 'me9k_ng4'),
    "the named row's script does not declare it"
  );
}
{
  // GS20: the named parent is a row, so it wins outright
  const rec = JSON.parse(
    fs.readFileSync(path.join(T.ecuFolder('E46', 'gs20'), 'ecu.json'), 'utf8')
  );
  const hit = resolve('gs20', rec);
  assert.ok(hit, 'gs20 resolves');
  assert.strictEqual(
    String(hit.code).toLowerCase(),
    String(rec.identifiedVariantOf).toLowerCase(),
    'the named parent wins when it really is a row'
  );
  ok('a variant whose parent is a configured row opens that row');
}
{
  // a configured SGBD never reaches the fallback
  const hit = resolve('ms450ds0', null);
  assert.strictEqual(
    hit && hit.code,
    'MS450',
    'a configured row resolves directly'
  );
  ok('a configured SGBD resolves on the first pass');
}

console.log(`deep-link-variant: ${passed} checks passed`);
