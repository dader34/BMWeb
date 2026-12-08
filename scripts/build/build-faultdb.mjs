/**
 * @file Build app/renderer/data/faultdb.js (fault code and German fault text
 * -> English) from data/faults.
 *
 *   node scripts/build/build-faultdb.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
);
const faultsDir = path.join(root, 'data', 'faults');

// Optional per-variant fault location codes for text-scheme ECUs (data/ort-codes.json).
let ortMap = {};
{
  // absent is fine; corrupt is an error
  const ortPath = path.join(root, 'data', 'ort-codes.json');
  if (!fs.existsSync(ortPath)) {
    console.warn(
      'warning: no data/ort-codes.json - text rows will carry no ORT codes'
    );
  } else {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(ortPath, 'utf8'));
    } catch (e) {
      console.error(
        `FAILED: data/ort-codes.json exists but is unreadable: ${e.message}`
      );
      process.exit(1);
    }
    for (const [sgbd, m] of Object.entries(raw)) ortMap[sgbd.toLowerCase()] = m;
  }
}

const codes = {}; // HEXCODE -> English
const phrases = {}; // German fault text -> English
// per-SGBD codes, since the flat map collides across ECU families
const scoped = {};
const errors = [];
let codeFiles = 0,
  ecuFiles = 0;

// the per-ECU index for the Lookup screen
const index = []; // [{ chassis, module, sgbd, scheme, faults: [[key, en], ...] }]

/**
 * Add a validated hex code -> English entry.
 * @param {string} key - 2-6 hex digits
 * @param {string} val
 * @param {string} where - source file, for errors
 */
function addCode(key, val, where) {
  key = String(key).toUpperCase();
  if (!/^[0-9A-F]{2,6}$/.test(key)) {
    errors.push(`${where}: bad code "${key}"`);
    return;
  }
  if (typeof val !== 'string' || !val.trim()) {
    errors.push(`${where}: empty desc for "${key}"`);
    return;
  }
  if (/[ÄÖÜäöüß]/.test(val))
    errors.push(`${where}: German chars in "${key}": ${val}`);
  codes[key] = val;
}
/**
 * Add a German fault text -> English entry.
 * @param {string} de
 * @param {string} en
 * @param {string} where - source file, for errors
 */
function addPhrase(de, en, where) {
  if (typeof de !== 'string' || !de.trim()) return;
  if (typeof en !== 'string' || !en.trim()) {
    errors.push(`${where}: empty translation for "${de}"`);
    return;
  }
  if (/[ÄÖÜäöüß]/.test(en))
    errors.push(`${where}: German chars in value "${en}"`);
  phrases[de.trim()] = en;
}

// 1) flat files; ista-dtc.json first so the others override it
{
  const flat = fs.readdirSync(faultsDir).filter((f) => f.endsWith('.json'));
  const ordered = [
    ...flat.filter((f) => f === 'ista-dtc.json'),
    ...flat.filter((f) => f !== 'ista-dtc.json').sort(),
  ];
  for (const file of ordered) {
    const obj = JSON.parse(fs.readFileSync(path.join(faultsDir, file), 'utf8'));
    for (const [code, desc] of Object.entries(obj)) addCode(code, desc, file);
    codeFiles++;
  }
}

// 2) per-ECU files, sorted; later files win
for (const chassis of fs
  .readdirSync(faultsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
  const dir = path.join(faultsDir, chassis.name);
  for (const file of fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    const where = `${chassis.name}/${file}`;
    const obj = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (!obj || typeof obj.faults !== 'object') {
      errors.push(`${where}: missing "faults" object`);
      continue;
    }
    const scheme = obj.scheme === 'text' ? 'text' : 'code';
    for (const [k, v] of Object.entries(obj.faults)) {
      if (scheme === 'text') addPhrase(k, v, where);
      else addCode(k, v, where);
    }
    // Lookup entries: [key, english, code]
    const chId = (obj.chassis || chassis.name).toUpperCase();
    const baseModule = obj.module || obj.sgbd || file.replace(/\.json$/i, '');
    const baseSgbd = obj.sgbd || '';
    const enFor = (k) => obj.faults[k];
    const pushEntry = (module, sgbd, faultRows) => {
      if (faultRows.length)
        index.push({ chassis: chId, module, sgbd, scheme, faults: faultRows });
    };

    if (scheme === 'code') {
      pushEntry(
        baseModule,
        baseSgbd,
        Object.entries(obj.faults)
          .filter(([, v]) => typeof v === 'string' && v.trim())
          .map(([k, v]) => [k, v, k])
      );
      // scoped codespace under the base sgbd and every declared variant
      const vars = new Set(
        [baseSgbd, ...(Array.isArray(obj.variants) ? obj.variants : [])]
          .filter(Boolean)
          .map((s) => String(s).toLowerCase())
      );
      for (const v of vars) {
        scoped[v] = scoped[v] || {};
        for (const [k, val] of Object.entries(obj.faults)) {
          const key = String(k).toUpperCase();
          if (
            /^[0-9A-F]{2,6}$/.test(key) &&
            typeof val === 'string' &&
            val.trim()
          )
            scoped[v][key] = val;
        }
      }
    } else {
      // text scheme: codes differ per variant, so one entry per distinct variant code map
      const vmap = ortMap[baseSgbd.toLowerCase()] || null;
      const rowsFor = (codeByPhrase) => {
        const rows = [];
        for (const [k, v] of Object.entries(obj.faults)) {
          if (typeof v !== 'string' || !v.trim()) continue;
          rows.push([k, v, (codeByPhrase && codeByPhrase[k]) || '']);
        }
        return rows;
      };
      if (!vmap) {
        pushEntry(baseModule, baseSgbd, rowsFor(null));
      } else {
        // group variants with identical code maps
        const phrases = Object.keys(obj.faults).filter(
          (k) => typeof obj.faults[k] === 'string' && obj.faults[k].trim()
        );
        const sig = (m) => phrases.map((k) => (m && m[k]) || '').join('|');
        const groups = new Map(); // signature -> { variants, map }
        for (const [variant, m] of Object.entries(vmap)) {
          const s = sig(m);
          if (!groups.has(s)) groups.set(s, { variants: [], map: m });
          groups.get(s).variants.push(variant);
        }
        // same module name, sgbd per group (the base sgbd for the base group)
        for (const { variants, map } of groups.values()) {
          const isBaseGroup = variants.some(
            (v) => v.toLowerCase() === baseSgbd.toLowerCase()
          );
          const primaryVar = variants.slice().sort()[0]; // stable pick
          const sgbd = isBaseGroup ? baseSgbd : primaryVar;
          pushEntry(baseModule, sgbd, rowsFor(map));
        }
      }
    }
    ecuFiles++;
  }
}

if (errors.length) {
  for (const e of errors.slice(0, 40)) console.error(`error: ${e}`);
  console.error(`\nFAILED: ${errors.length} error(s).`);
  process.exit(1);
}

// emit code DB, grouped by 2-char prefix for readable diffs
const ck = Object.keys(codes).sort();
let cbody = '',
  last = null;
for (const k of ck) {
  const pre = k.slice(0, 2);
  if (pre !== last) {
    cbody += `  // ${pre}xx\n`;
    last = pre;
  }
  cbody += `  ${JSON.stringify(k)}: ${JSON.stringify(codes[k])},\n`;
}
// emit phrase map, sorted
let pbody = '';
for (const k of Object.keys(phrases).sort())
  pbody += `  ${JSON.stringify(k)}: ${JSON.stringify(phrases[k])},\n`;

const header = `// GENERATED FILE - do not edit by hand. Regenerate: node scripts/build/build-faultdb.mjs
// Source of truth: BMW SGBD FORTTEXTE tables (data/faults/**). Injected lazily via
// loadFaultDb() in faults.js so this literal isn't parsed before first paint.
// BMW_FAULT_DB: hex DTC -> English. BMW_FAULT_PHRASES: German fault text -> English.
`;
const out = path.join(root, 'app', 'renderer', 'data', 'faultdb.js');
const scopedSorted = {};
for (const s of Object.keys(scoped).sort()) scopedSorted[s] = scoped[s];
fs.writeFileSync(
  out,
  `${header}window.BMW_FAULT_DB = {\n${cbody}};\nwindow.BMW_FAULT_PHRASES = {\n${pbody}};\n` +
    `// per-SGBD codespaces (collision-free): sgbd -> { code -> English }\n` +
    `window.BMW_FAULT_DB_SCOPED = ${JSON.stringify(scopedSorted)};\n`
);
console.log(
  `Wrote ${ck.length} codes + ${Object.keys(phrases).length} phrases + ${Object.keys(scoped).length} scoped sgbds to ${path.relative(root, out)} (${codeFiles} flat + ${ecuFiles} per-ECU files).`
);

// emit the Lookup index, sorted by code unit (not locale) for stable diffs
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
index.sort(
  (a, b) =>
    byCodeUnit(a.chassis, b.chassis) ||
    byCodeUnit(String(a.module), String(b.module))
);
const idxHeader = `// GENERATED FILE - do not edit by hand. Regenerate: node scripts/build/build-faultdb.mjs
// Structured per-ECU fault index for the Lookup screen (lookup.js). One entry per
// per-ECU file: { chassis, module, sgbd, scheme, faults: [[key, english, code], ...] }.
// scheme "code": key IS the hex DTC (code === key). scheme "text": key is the SGBD
// German fault text; code is its ORT hex from the FORTTEXTE table (data/ort-codes.json),
// or "" when the SGBD had no dump.
`;
const idxOut = path.join(root, 'app', 'renderer', 'data', 'faultindex.js');
const idxTotal = index.reduce((n, e) => n + e.faults.length, 0);
fs.writeFileSync(
  idxOut,
  `${idxHeader}window.BMW_FAULT_INDEX = ${JSON.stringify(index)};\n`
);
console.log(
  `Wrote ${index.length} modules + ${idxTotal} faults to ${path.relative(root, idxOut)}.`
);
