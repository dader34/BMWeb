/**
 * @file Read-only lookup of an ECU's generated files in data/chassis/ for the
 * JS tests (mirror of tools/sgbd/ecu_tree.py).
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..', '..');
const TREE = path.join(ROOT, 'data', 'chassis');
const CONFIG = path.join(ROOT, 'data', 'chassis-config');

let _owners = null;

/**
 * Which cars use each SGBD (cached).
 * @returns {Object<string, Array<[string, string]>>} sgbd -> [[chassis, ecuCode], ...]
 */
function owners() {
  if (_owners) return _owners;
  _owners = {};
  if (!fs.existsSync(CONFIG)) return _owners;
  for (const f of fs.readdirSync(CONFIG)) {
    if (!f.endsWith('.json') || f === 'index.json') continue;
    let cfg;
    try {
      cfg = JSON.parse(fs.readFileSync(path.join(CONFIG, f), 'utf8'));
    } catch {
      continue;
    }
    const cid = f.slice(0, -5);
    for (const sec of cfg.sections || []) {
      for (const e of sec.ecus || []) {
        const sgbd = (e.sgbd || '').toLowerCase();
        if (!sgbd) continue;
        (_owners[sgbd] = _owners[sgbd] || []).push([cid, e.code]);
      }
    }
  }
  return _owners;
}

/**
 * Every tree folder holding this SGBD's files, one per car.
 * @param {string} sgbd - any case
 * @returns {string[]}
 */
function ecuDirs(sgbd) {
  return (owners()[String(sgbd).toLowerCase()] || []).map(([cid, code]) =>
    path.join(TREE, cid, code)
  );
}

/**
 * One ECU's folder in a car's tree, matched case-insensitively.
 * @param {string} chassis - the car's folder (E46, other, ...)
 * @param {string} name - ECU code or SGBD
 * @returns {string|null}
 */
function ecuFolder(chassis, name) {
  const cd = path.join(TREE, chassis);
  if (!fs.existsSync(cd)) return null;
  const want = String(name).toLowerCase();
  const hit = fs.readdirSync(cd).find((d) => d.toLowerCase() === want);
  return hit ? path.join(cd, hit) : null;
}

/**
 * Read one file for an SGBD, inflating a .gz sibling.
 * @param {string} sgbd
 * @param {string} name - file name inside the ECU folder
 * @returns {string|null} null when no car ships it
 */
function readEcu(sgbd, name) {
  for (const d of ecuDirs(sgbd)) {
    const p = path.join(d, name);
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
    if (fs.existsSync(`${p}.gz`)) {
      return zlib.gunzipSync(fs.readFileSync(`${p}.gz`)).toString('utf8');
    }
  }
  return null;
}

/**
 * readEcu(), parsed as JSON.
 * @param {string} sgbd
 * @param {string} name
 * @returns {*} null when absent or unparsable
 */
function readEcuJson(sgbd, name) {
  const s = readEcu(sgbd, name);
  if (s == null) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/**
 * Every screens.json in the tree, once per SGBD.
 * @returns {Array<{sgbd: string, chassis: string, code: string, path: string}>}
 */
function screenCorpus() {
  const seen = new Set();
  const out = [];
  if (!fs.existsSync(TREE)) return out;
  for (const cid of fs.readdirSync(TREE).sort()) {
    const cd = path.join(TREE, cid);
    if (!fs.statSync(cd).isDirectory()) continue;
    for (const code of fs.readdirSync(cd).sort()) {
      const p = path.join(cd, code, 'screens.json');
      if (!fs.existsSync(p)) continue;
      let sgbd = code.toLowerCase();
      const ep = path.join(cd, code, 'ecu.json');
      if (fs.existsSync(ep)) {
        try {
          sgbd = JSON.parse(fs.readFileSync(ep, 'utf8')).sgbd || sgbd;
        } catch {
          /* keep the folder name */
        }
      }
      if (seen.has(sgbd)) continue;
      seen.add(sgbd);
      out.push({ sgbd, chassis: cid, code, path: p });
    }
  }
  return out;
}

module.exports = {
  ROOT,
  TREE,
  owners,
  ecuDirs,
  ecuFolder,
  readEcu,
  readEcuJson,
  screenCorpus,
};
