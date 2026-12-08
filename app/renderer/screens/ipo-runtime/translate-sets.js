/**
 * @file Translates job results to English before the VM sees them, since
 * scripts build their own lines from them. Exact dictionary lookups only;
 * anything without an entry stays as the ECU sent it.
 */

/** A P-code text: code, then location " - " type. */
const IPO_PCODE_RE = /^(P[0-9A-F]{4}\s+)([\s\S]*)$/i;

/** Result keys of freeze-frame labels and values. */
const IPO_ENV_TEXT_KEY_RE = /^F_(UW|FF)\d*_TEXT$/;
const IPO_ENV_VALUE_KEY_RE = /^F_(UW|FF)\d*_WERT$/;

/** Result keys of a fault's P-code text. */
const IPO_PCODE_KEY_RE = /^F_PCODE7?_TEXT$/;

/**
 * Whether results are translated: dictionaries loaded and language not Original.
 * @returns {boolean}
 */
function ipoTranslating() {
  return (
    typeof phraseText === 'function' &&
    typeof lang === 'function' &&
    lang() !== 'orig'
  );
}

/**
 * Translate F_ORT_TEXT by phrase, else by fault code; the ECU's own codes win.
 * @param {Record<string, string>} set - the result set the text belongs to
 * @param {string} text - the F_ORT_TEXT value
 * @param {string} sgbd - the SGBD that answered
 * @returns {string}
 */
function ipoLocationText(set, text, sgbd) {
  const hit = phraseText(text);
  if (hit !== text) return hit;
  const own = typeof scopedFaultDb === 'function' ? scopedFaultDb(sgbd) : null;
  const flat = (typeof window !== 'undefined' && window.BMW_FAULT_DB) || null;
  if (!own && !flat) return text;
  const codes = [];
  const led =
    typeof bmwCode === 'function'
      ? bmwCode(text, set.F_HEX_CODE, set.F_ORT_NR)
      : null;
  if (led) codes.push({ code: led, flatOk: true });
  const full = typeof ortNrFull === 'function' ? ortNrFull(set.F_ORT_NR) : null;
  if (full) codes.push({ code: full, flatOk: !own });
  for (const { code, flatOk } of codes) {
    const name = (own && own[code]) || (flatOk && flat && flat[code]) || null;
    if (!name) continue;
    return new RegExp(`^${code}\\b`, 'i').test(String(text).trim())
      ? `${code} ${name}`
      : name;
  }
  return text;
}

/**
 * Translate F_PCODE_TEXT part by part, keeping the code prefix.
 * @param {string} v - the value
 * @returns {string}
 */
function ipoPcodeText(v) {
  const whole = phraseText(v);
  if (whole !== v) return whole;
  const m = String(v).match(IPO_PCODE_RE);
  const code = m ? m[1] : '';
  const rest = m ? m[2] : String(v);
  const parts = rest.split(' - ');
  if (parts.length < 2) return v;
  const en = parts.map((x) => phraseText(x.trim()));
  if (en.every((x, i) => x === parts[i].trim())) return v;
  return code + en.join(' - ');
}

/**
 * Translate a freeze-frame label or enum value.
 * @param {string} v - the value
 * @returns {string}
 */
function ipoEnvText(v) {
  const e = typeof envLabel === 'function' ? envLabel(v) : v;
  return e !== v ? e : phraseText(v);
}

/**
 * A copy of a result set with its text values translated.
 * @param {Record<string, *>} set - a result set
 * @param {string} sgbd - the SGBD that answered
 * @returns {Record<string, *>}
 */
function ipoTranslateSet(set, sgbd) {
  const out = {};
  for (const [k, v] of Object.entries(set || {})) {
    let t = v;
    if (typeof v === 'string') {
      if (k === 'F_ORT_TEXT') t = ipoLocationText(set, v, sgbd);
      else if (IPO_PCODE_KEY_RE.test(k)) t = ipoPcodeText(v);
      else if (IPO_ENV_TEXT_KEY_RE.test(k)) t = ipoEnvText(v);
      else if (IPO_ENV_VALUE_KEY_RE.test(k) && /[A-Za-z]/.test(v))
        t = ipoEnvText(v); // an enum value, not a number
      else if (/_TEXT$/.test(k)) t = ipoEnvText(v);
    }
    out[k] = t;
  }
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ipoTranslating, ipoTranslateSet };
}
