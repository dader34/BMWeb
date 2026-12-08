#!/usr/bin/env node
/**
 * @file Resolves every caption an ECU displays into its IR's English map.
 *
 * Lookup order: data/inpa-i18n/<ECU>.json, _shared.json, then the corpus
 * dictionary; exact matches only, untranslated captions stay as written.
 * Also writes the shared table to app/renderer/data/i18n-shared.js.
 *
 *   node tools/decompile/ipo_i18n.js            # resolve every IR in place
 *   node tools/decompile/ipo_i18n.js MS450      # one ECU
 *   node tools/decompile/ipo_i18n.js --check    # report, write nothing
 *   node tools/decompile/ipo_i18n.js --gaps [ECU ...]  # untranslated captions
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const R = path.join(__dirname, '..', '..');
const IR_DIR = path.join(R, 'data/inpa-ir');
const OVR_DIR = path.join(R, 'data/inpa-i18n');

const SHARED = (() => {
  const p = path.join(OVR_DIR, '_shared.json');
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
})();
// corpus-wide dictionary (_corpus*.json, merged); not shipped to the page
const CORPUS = (() => {
  const out = {};
  for (const f of fs.readdirSync(OVR_DIR).sort()) {
    if (!/^_corpus.*\.json$/.test(f)) continue;
    Object.assign(
      out,
      JSON.parse(fs.readFileSync(path.join(OVR_DIR, f), 'utf8'))
    );
  }
  return out;
})();

// German-looking captions, to rank the --gaps report
const GERMAN_HINT =
  /[\u00e4\u00f6\u00fc\u00c4\u00d6\u00dc\u00df]|\b(und|nicht|oder|der|die|das|mit|ohne|ein|eine|ist|bei|nach|von|vor|zu|auf|aus|ueber|unter|lesen|loeschen|l\u00f6schen|schreiben|ansteuern|ansteuerung|fehler|speicher|zur\u00fcck|zurueck|weiter|abbruch|ende|ja|nein|wert|werte|z\u00e4hler|zaehler|drehzahl|temperatur|spannung|druck|geschwindigkeit|kennung|auswahl|pr\u00fcfen|pruefen|motor|k\u00fchl|kuehl|luft|oel|\u00f6l|wasser|heizung|schalter|ventil|pumpe|relais|lampe|leuchte|t\u00fcr|tuer|fenster|sitz|spiegel|dach|bremse|kupplung|getriebe|gang|hinten|vorne|links|rechts|oben|unten|innen|aussen|au\u00dfen|eingabe|anzeige|steuerger\u00e4t|steuergeraet|einstellen|abgleich|programmierung|codierung|bitte|taste|dr\u00fccken|druecken|beenden|starten|aktiv|inaktiv|vorhanden|betrieb)\b/i;

/**
 * Every caption an IR displays, sorted.
 * @param {object} ir
 * @returns {string[]}
 */
function captionsOf(ir) {
  const out = new Set();
  for (const m of Object.values(ir.menus || {})) {
    for (const it of m.items || []) if (it.label) out.add(it.label);
  }
  const scanScreens = (screens) => {
    for (const s of Object.values(screens || {})) {
      if (s.title) out.add(s.title);
      for (const l of s.lines || []) {
        if (l.caption) out.add(l.caption);
        for (const e of l.elements || []) {
          // 'unit' is a result key, filled at runtime
          for (const k of ['s', 'on', 'off']) if (e[k]) out.add(e[k]);
        }
      }
    }
  };
  scanScreens(ir.screens);
  return [...out].sort();
}

// override file names match the ECU case-insensitively
const OVR_FILES = new Map(
  fs
    .readdirSync(OVR_DIR)
    .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
    .map((f) => [f.slice(0, -5).toLowerCase(), path.join(OVR_DIR, f)])
);
/**
 * The per-ECU override dictionary, or null when the ECU has none.
 * @param {string} ecu
 * @returns {Object<string,string>|null} German -> English
 */
function overridesFor(ecu) {
  const p = OVR_FILES.get(String(ecu).toLowerCase());
  if (!p) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    console.error(`  ${ecu}: overrides unreadable -- ${e.message}`);
    return null;
  }
}

/**
 * The raw caption plus, when different, its trimmed form without ":"/"=".
 * @param {string} s
 * @returns {string[]}
 */
function keyForms(s) {
  const t = String(s)
    .trim()
    .replace(/\s*[:=]\s*$/, '');
  return t && t !== s ? [s, t] : [s];
}

/**
 * Lookup form: whitespace collapsed, trimmed, no trailing ":"/"=".
 * @param {string} s
 * @returns {string}
 */
function normKey(s) {
  return String(s)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*[:=]\s*$/, '');
}

/**
 * Resolve an ECU's captions against the dictionaries.
 * @param {string} ecu
 * @param {string[]} strings
 * @returns {{map: Object<string,string>, fromOvr: number, fromShared: number,
 *   hasOvr: boolean, gaps: string[]}}
 */
function resolve(ecu, strings) {
  const ovr = overridesFor(ecu);
  // exact spelling first, then normalised; the ECU's own file wins
  const byNorm = new Map();
  for (const src of [CORPUS, SHARED, ovr || {}]) {
    for (const k of Object.keys(src)) {
      if (!src[k] || src[k] === k) continue;
      byNorm.set(normKey(k), src[k]);
    }
  }
  const exact = Object.assign({}, CORPUS, SHARED, ovr || {});
  const out = {};
  let fromOvr = 0,
    fromShared = 0;
  const gaps = [];
  // every override ships; some captions arrive at runtime
  const all = new Set(strings);
  if (ovr) for (const k of Object.keys(ovr)) all.add(k);
  for (const s of all) {
    const en = Object.prototype.hasOwnProperty.call(exact, s)
      ? exact[s]
      : byNorm.get(normKey(s));
    if (!en || en === s) {
      if (!Object.prototype.hasOwnProperty.call(exact, s)) gaps.push(s);
      continue;
    }
    // also cover the trimmed form unless it has its own entry
    for (const k of keyForms(s)) {
      if (out[k] === undefined && !(k !== s && exact[k] !== undefined))
        out[k] = en;
    }
    if (ovr && byNorm.get(normKey(s)) === (ovr[s] || byNorm.get(normKey(s))))
      fromOvr++;
    else fromShared++;
  }
  return { map: out, fromOvr, fromShared, hasOvr: !!ovr, gaps };
}

/**
 * Write the shared table to app/renderer/data/i18n-shared.js when it changed.
 */
function writeSharedRuntime() {
  const p = path.join(R, 'app/renderer/data/i18n-shared.js');
  const body =
    '// GENERATED by tools/decompile/ipo_i18n.js from data/inpa-i18n/_shared.json.\n' +
    '// Whole-caption English for INPA chrome and softkeys shared across ECUs;\n' +
    "// irLabel (screens/module/ir.js) consults it after the ECU's own map. Exact\n" +
    '// strings only -- edit the JSON, not this file.\n' +
    'window.BMW_I18N_SHARED = ' +
    JSON.stringify(SHARED, null, 2) +
    ';\n';
  if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== body)
    fs.writeFileSync(p, body);
}

/**
 * CLI entry: resolve every IR (or the named ECUs), or report with --check/--gaps.
 */
function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const gapsMode = args.includes('--gaps');
  const only = args.filter((a) => !a.startsWith('--'));
  const files = only.length
    ? only.map((e) => e + '.json')
    : fs.readdirSync(IR_DIR).filter((f) => f.endsWith('.json'));

  let ecus = 0,
    strings = 0,
    translated = 0,
    overridden = 0,
    withOvr = 0;
  let problems = 0;
  if (!check && !gapsMode) writeSharedRuntime();
  for (const f of files) {
    const p = path.join(IR_DIR, f);
    if (!fs.existsSync(p)) {
      console.error(`no IR for ${f}`);
      problems++;
      continue;
    }
    const ir = JSON.parse(fs.readFileSync(p, 'utf8'));
    // `strings` is removed after the first run
    const src = Array.isArray(ir.strings) ? ir.strings : captionsOf(ir);
    if (!src.length) continue;
    const r = resolve(ir.ecu, src);
    ecus++;
    strings += src.length;
    translated += Object.keys(r.map).length;
    overridden += r.fromOvr;
    if (r.hasOvr) withOvr++;
    if (gapsMode) {
      // German-looking first
      const de = r.gaps.filter((g) => GERMAN_HINT.test(g));
      const other = r.gaps.filter((g) => !GERMAN_HINT.test(g));
      console.log(
        `${ir.ecu || f}: ${src.length} captions, ${r.gaps.length} untranslated ` +
          `(${de.length} look German)`
      );
      for (const g of [...de, ...other]) console.log('  ' + JSON.stringify(g));
      continue;
    }
    if (check) {
      // the IR must already carry what resolution would produce
      const have = ir.i18n || {};
      const missing = Object.keys(r.map).filter((k) => have[k] !== r.map[k]);
      if (Array.isArray(ir.strings)) {
        console.error(
          `  ${ir.ecu || f}: strings hand-off unconsumed -- ` +
            `run node tools/decompile/ipo_i18n.js`
        );
        problems++;
      } else if (missing.length) {
        console.error(
          `  ${ir.ecu || f}: ${missing.length} resolved captions ` +
            `missing from i18n (e.g. ${JSON.stringify(missing[0])}) -- ` +
            `run node tools/decompile/ipo_i18n.js`
        );
        problems++;
      }
      continue;
    }
    if (Object.keys(r.map).length) ir.i18n = r.map;
    else delete ir.i18n;
    delete ir.strings;
    const out = JSON.stringify(ir);
    fs.writeFileSync(p, out);
    // keep the committed .json.gz in step
    fs.writeFileSync(p + '.gz', zlib.gzipSync(out));
  }
  console.log(
    `  i18n       ${ecus} ECUs, ${strings} captions, ` +
      `${translated} translated (${overridden} from per-ECU files, ` +
      `${withOvr} ECUs have one; the rest show as written)`
  );
  if (check && problems) {
    console.error(`  i18n check FAILED: ${problems} IR(s) out of step`);
    process.exitCode = 1;
  }
}

main();
