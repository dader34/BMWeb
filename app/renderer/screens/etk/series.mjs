/**
 * @file Groups chassis codes into marketing series ("5'", "X3", "MINI"),
 * derived from their model names, in display order.
 */

/**
 * @typedef {object} EtkSeriesGroups
 * @property {string[]} order - series in display order
 * @property {Record<string, string[]>} groups - series -> sorted chassis codes
 */

/** Era rank of a chassis code's first letter. */
const ETK_ERA_RANK = { E: 0, F: 1, G: 2, I: 3, U: 4 };

/** Chassis whose series cannot come from model names. */
const ETK_SERIES_HARD = {
  E52: 'Z',
  E26: 'M',
  E72: 'X6',
  E169: 'Moto',
  F04: "7'",
  F52: "1'",
  E3: 'Classic',
  E9: 'Classic',
};

/** Named series in display order. */
const ETK_SERIES_ORDER = ['Z', 'M', 'i', 'MINI', 'Moto'];

/** Numbered and X series sort before named ones. */
const ETK_SERIES_RANK_NUMBER = 0;
const ETK_SERIES_RANK_X = 1;
const ETK_SERIES_RANK_NAMED = 2;

/**
 * Sort key for a chassis code: cars, then Minis, then the rest.
 * @param {string} code
 * @returns {[number, number, number, string]}
 */
function seriesRank(code) {
  if (/^[EFGIU]\d/.test(code)) {
    const era = ETK_ERA_RANK[code[0]];
    const num = parseInt(code.slice(1), 10) || 0;
    return [0, era, num, code];
  }
  if (/^(R5|F5|F6)/.test(code)) return [1, 0, 0, code]; // MINI
  return [2, 0, 0, code];
}

/**
 * Chassis codes sorted cars first, then Minis, then the rest.
 * @param {string[]} codes
 * @returns {string[]} new array
 */
function seriesSort(codes) {
  return codes.slice().sort((a, b) => {
    const ra = seriesRank(a),
      rb = seriesRank(b);
    for (let i = 0; i < ra.length; i++) {
      if (ra[i] < rb[i]) return -1;
      if (ra[i] > rb[i]) return 1;
    }
    return 0;
  });
}

/**
 * Whether a model name is a motorcycle.
 * @param {string} model
 * @returns {boolean}
 */
function etkIsBikeModel(model) {
  const m = model.trim();
  return (
    /^[RKC]\s?\d/.test(m) ||
    /^[FGS] \d{3}/.test(m) ||
    /^(HP\d|R nineT|C evolution)/.test(m)
  );
}

/**
 * Series a model name suggests: X3 -> "X3", Z4 -> "Z", M3 -> "M", 525i -> "5'".
 * @param {string} model
 * @returns {string|null}
 */
function etkModelSeriesKey(model) {
  const t = model.trim();
  const x = t.match(/^(X\d)/);
  if (x) return x[1];
  if (/^Z\d/.test(t)) return 'Z';
  if (/^M(\d)\b/.test(t)) return 'M';
  if (/^\d/.test(t)) return t[0] + "'";
  return null;
}

/**
 * A chassis's series, by the most common model prefix.
 * @param {string} code
 * @param {Iterable<string>} models
 * @returns {string} e.g. "5'", "X3", "MINI", "Moto", "Other"
 */
function chassisSeries(code, models) {
  if (ETK_SERIES_HARD[code]) return ETK_SERIES_HARD[code];
  if (/^I\d/.test(code)) return 'i';
  if (/^(R5|R6|R13|F5|F6)/.test(code)) return 'MINI';
  const list = [...models];
  const bike = list.filter(etkIsBikeModel).length;
  if (bike > list.length / 2) return 'Moto';
  const tally = {};
  for (const m of list) {
    const key = etkModelSeriesKey(m);
    if (key) tally[key] = (tally[key] || 0) + 1;
  }
  let best = null,
    n = -1;
  for (const k in tally)
    if (tally[k] > n) {
      n = tally[k];
      best = k;
    }
  return best || 'Other';
}

/**
 * Sort key for a series: numbered, X, then named, then the rest.
 * @param {string} s
 * @returns {[number, number]}
 */
function seriesGroupRank(s) {
  if (/^\d'$/.test(s)) return [ETK_SERIES_RANK_NUMBER, parseInt(s, 10)];
  if (/^X\d$/.test(s)) return [ETK_SERIES_RANK_X, parseInt(s.slice(1), 10)];
  const named = ETK_SERIES_ORDER.indexOf(s);
  if (named >= 0) return [ETK_SERIES_RANK_NAMED + named, 0];
  return [ETK_SERIES_RANK_NAMED + ETK_SERIES_ORDER.length, 0];
}

/**
 * Group every chassis by series, sorted.
 * @param {EtkVehicleTree} veh
 * @returns {EtkSeriesGroups}
 */
export function groupBySeries(veh) {
  const groups = {};
  for (const code of Object.keys(veh)) {
    const models = new Set();
    for (const body in veh[code])
      for (const m in veh[code][body]) models.add(m);
    const s = chassisSeries(code, models);
    (groups[s] = groups[s] || []).push(code);
  }
  const order = Object.keys(groups).sort((a, b) => {
    const ra = seriesGroupRank(a),
      rb = seriesGroupRank(b);
    return ra[0] - rb[0] || ra[1] - rb[1] || (a < b ? -1 : 1);
  });
  for (const s of order) groups[s] = seriesSort(groups[s]);
  return { order, groups };
}
