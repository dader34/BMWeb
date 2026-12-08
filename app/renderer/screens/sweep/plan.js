/**
 * @file Whole-vehicle sweep plan: one target per diagnostic-address group
 * (whose ident job names the fitted variant), and how targets are named.
 * Both sweeps walk this plan.
 */

/* exported sweepPlan, targetLabel, nameFor, rowForVariant */

/**
 * One ECU row of a chassis config.
 * @typedef {object} ConfigEcu
 * @property {string} sgbd
 * @property {string} [label]
 * @property {string} [code] - INPA code
 * @property {string|null} [group] - address group SGBD
 * @property {string[]} [variants] - alias SGBDs
 */

/**
 * A chassis config from /api/chassis/<id>.
 * @typedef {object} ChassisConfig
 * @property {string} id
 * @property {{ key?: string, name: string, ecus: ConfigEcu[] }[]} sections
 *   - in INPA order
 * @property {{ sgbd: string, label: string }[]} [variants] - names for
 *   variants the menu does not list
 */

/**
 * One bus address to probe once.
 * @typedef {object} SweepTarget
 * @property {string|null} group - null for a row read directly
 * @property {string} section
 * @property {ConfigEcu[]} ecus - candidate variants
 * @property {string|undefined} label - first row's label
 * @property {Map<string, { sgbd: string, label: string }>} variantNames
 *   - by lower-case SGBD
 */

/**
 * How a target resolved.
 * @typedef {object} SweepResolution
 * @property {'ok'|'absent'|'unbuilt'} state - unbuilt: answered but this
 *   build cannot read it
 * @property {string} [sgbd] - (ok)
 * @property {ConfigEcu|null} [ecu] - (ok)
 * @property {boolean} [strict] - presence proven by the group (ok)
 * @property {string} [via] - variant the group named (unbuilt)
 */

/**
 * Build a chassis's targets in config order: rows sharing a group become
 * one target; ungrouped rows are read directly. Duplicate SGBDs count once.
 * @param {ChassisConfig} ch
 * @returns {SweepTarget[]}
 */
function sweepPlan(ch) {
  const targets = [];
  const variantNames = new Map();
  for (const v of ch.variants || []) {
    if (v && v.sgbd && v.label)
      variantNames.set(String(v.sgbd).toLowerCase(), v);
  }
  const byGroup = new Map();
  const seenSolo = new Set();
  for (const sec of ch.sections || []) {
    for (const ecu of sec.ecus || []) {
      const g = String(ecu.group || '').toLowerCase();
      if (g) {
        let t = byGroup.get(g);
        if (!t) {
          t = {
            group: g,
            section: sec.name,
            ecus: [],
            label: ecu.label,
            variantNames,
          };
          byGroup.set(g, t);
          targets.push(t);
        }
        if (!t.ecus.some((e) => sameSgbd(e.sgbd, ecu.sgbd))) t.ecus.push(ecu);
      } else {
        const key = String(ecu.sgbd || '').toLowerCase();
        if (!key || seenSolo.has(key)) continue;
        seenSolo.add(key);
        targets.push({
          group: null,
          section: sec.name,
          ecus: [ecu],
          label: ecu.label,
          variantNames,
        });
      }
    }
  }
  return targets;
}

/**
 * SGBD names equal ignoring case.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
const sameSgbd = (a, b) =>
  String(a || '').toLowerCase() === String(b || '').toLowerCase();

/**
 * A target's name before it answers.
 * @param {SweepTarget} t
 * @returns {string}
 */
const targetLabel = (t) =>
  t.label || (t.ecus[0] && t.ecus[0].label) || t.group || '?';

/**
 * A config label without its "(sgbd)" suffix; "(EWS)" style names stay.
 * @param {unknown} label
 * @param {unknown} sgbd
 * @returns {string}
 */
const baseLabel = (label, sgbd) => {
  const l = String(label || '').trim();
  const m = /^(.*?)\s*\(([^)]+)\)$/.exec(l);
  return m && m[2] === String(sgbd || '') ? m[1].trim() : l;
};

/**
 * The name all rows on an address share, or null.
 * @param {SweepTarget} t
 * @returns {string|null}
 */
function familyLabel(t) {
  const names = new Set(
    (t.ecus || []).map((e) => baseLabel(e.label, e.sgbd)).filter(Boolean)
  );
  return names.size === 1 ? [...names][0] : null;
}

/**
 * variantLabel cache by lower-case SGBD.
 * @type {Map<string, Promise<string|null>>}
 */
const variantLabels = new Map();

/**
 * The label from a variant's shipped record.
 * @param {unknown} sgbd
 * @returns {Promise<string|null>}
 */
async function variantLabel(sgbd) {
  const key = String(sgbd || '').toLowerCase();
  if (!key) return null;
  if (!variantLabels.has(key)) {
    variantLabels.set(
      key,
      api(`/api/ecu/${key}/ecu`)
        .then((info) =>
          info && info.label ? baseLabel(info.label, key) : null
        )
        .catch(() => null)
    );
  }
  return variantLabels.get(key);
}

/**
 * The name for what answered: its config row, the chassis's variant record,
 * the shipped record, the shared address name, else the SGBD. Never the
 * first row's label, which may be a different variant.
 * @param {SweepTarget} t
 * @param {SweepResolution} r - state ok
 * @returns {Promise<string>}
 */
async function nameFor(t, r) {
  if (r.ecu && r.ecu.label) return r.ecu.label;
  const own =
    t.variantNames && t.variantNames.get(String(r.sgbd || '').toLowerCase());
  if (own) return baseLabel(own.label, own.sgbd);
  return (await variantLabel(r.sgbd)) || familyLabel(t) || r.sgbd;
}

/**
 * The config row for an identified variant, by SGBD or alias.
 * @param {{ ecus: ConfigEcu[] }} t
 * @param {string} via - identified SGBD
 * @returns {ConfigEcu|null} null when no row lists it
 */
function rowForVariant(t, via) {
  return (
    t.ecus.find(
      (e) =>
        sameSgbd(e.sgbd, via) ||
        (e.variants || []).some((v) => sameSgbd(v, via))
    ) || null
  );
}
