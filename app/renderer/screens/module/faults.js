/**
 * @file Fault views (INPA-style and modern card), the fault-name database
 * and freeze-frame values.
 */

/* exported renderFaults, loadFaultDb */

/**
 * One fault's display fields, shared by screens and reports.
 * @typedef {object} FaultFields
 * @property {string} code - the code shown
 * @property {string} hex - raw fault word, when it differs from `code`
 * @property {string} pcode - P-code, when it differs from `code`
 * @property {string} name - English name
 * @property {boolean} present - present now, not just stored
 * @property {string} ftype - 'static', 'intermittent' or the ECU's text
 * @property {string|number} count - occurrence count
 */

/**
 * The module a fault view is drawn for.
 * @typedef {object} FaultEcu
 * @property {string} sgbd
 * @property {string} [label]
 * @property {string} [chassis]
 */

/**
 * The pending fault-name database load.
 * @type {Promise<void>|null}
 */
let _faultDbPromise = null;

/** Mirrors of faultdb.js, when the build has no local copy. */
const FAULT_DB_HF = hfFolderMirrors(HF_MIRRORS, 'faults/faultdb.js');

/** Highest F_UWn field number. */
const ENV_FIELDS_MAX = 8;
/** F_UWn fields shown on the modern card. */
const ENV_INLINE_MAX = 4;
/** The unit EDIABAS reports for a unitless value. */
const ENV_NO_UNIT = '0-n';

/**
 * Load the fault-name database on demand, from the local copy, then the
 * mirrors. Screens start it before rendering.
 * @returns {Promise<void>} resolves when loaded or unavailable
 */
function loadFaultDb() {
  if (typeof loadPcodes === 'function') loadPcodes();
  if (typeof loadFaultMeta === 'function') loadFaultMeta();
  if (window.BMW_FAULT_DB) return Promise.resolve();
  if (_faultDbPromise) return _faultDbPromise;
  const base = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  const urls = [`${base}/data/faultdb.js`, ...FAULT_DB_HF];
  _faultDbPromise = webInjectFirst(urls).then((loaded) => {
    if (!loaded) _faultDbPromise = null;
  });
  return _faultDbPromise;
}

/**
 * This ECU's own fault names (code -> English), which win over the shared
 * table since codes clash across ECUs.
 * @param {string|null|undefined} sgbd
 * @returns {Object<string, string>|null}
 */
function scopedFaultDb(sgbd) {
  const s =
    (typeof window !== 'undefined' && window.BMW_FAULT_DB_SCOPED) || null;
  return (s && sgbd && s[String(sgbd).toLowerCase()]) || null;
}

/**
 * A fault's English name: the ECU's own table, the shared table, else a
 * translation of the text. Original mode keeps the German.
 * @param {string|null|undefined} loc - F_ORT_TEXT
 * @param {string} hex - dashed hex
 * @param {string|null|undefined} sgbd
 * @param {string|number|null} [nr] - F_ORT_NR
 * @returns {string} "CODE Name" when known
 */
function faultName(loc, hex, sgbd, nr) {
  if (lang() === 'orig') return loc || '';
  const code = bmwCode(loc, hex, nr);
  const own = scopedFaultDb(sgbd);
  if (code && own && own[code]) return `${code} ${own[code]}`;
  const db = (typeof window !== 'undefined' && window.BMW_FAULT_DB) || {};
  if (code && db[code]) return `${code} ${db[code]}`;
  return phraseText(loc) || loc || '';
}

/**
 * The fault-type list (F_ART1..F_ART_ANZ) on one line, "--" entries dropped.
 * @param {FaultEntry} c
 * @returns {string}
 */
function faultTypeText(c) {
  const n = parseInt(c.F_ART_ANZ, 10) || 0;
  const parts = [];
  for (let a = 1; a <= n; a++) {
    const t = c[`F_ART${a}_TEXT`];
    if (t != null && String(t).trim() && String(t).trim() !== '--') {
      parts.push(phraseText(t));
    }
  }
  return parts.join(', ');
}

/**
 * A fault's display fields. A 16-bit F_ORT_NR is either a full code or a
 * location byte plus detail; the ECU's own table decides.
 * @param {FaultEntry} c
 * @param {string|null|undefined} sgbd
 * @returns {FaultFields}
 */
function faultFields(c, sgbd) {
  const hex = hexText(c.F_HEX_CODE);
  // Only a code the fault text itself starts with.
  const textCode = bmwTextCode(c.F_ORT_TEXT, c.F_HEX_CODE, c.F_ORT_NR);
  const pstr = c.F_PCODE_STRING || c.F_PCODE7_STRING || '';
  const vt = String(c.F_VORHANDEN_TEXT || '').toLowerCase();
  const present =
    vt.includes('momentan vorhanden') && !vt.includes('nicht vorhanden');
  const ortFull = ortNrFull(c.F_ORT_NR);
  const own = scopedFaultDb(sgbd);
  const flat = (typeof window !== 'undefined' && window.BMW_FAULT_DB) || {};
  // A module with its own table reports full 16-bit codes, named or not.
  const knownFull = ortFull && (own ? true : !!flat[ortFull]);
  const ortNr = knownFull ? ortFull : ortNrCode(c.F_ORT_NR);
  const art = c.F_ART1_TEXT || '';
  const ftype = /statisch/i.test(art)
    ? 'static'
    : /sporadisch/i.test(art)
      ? 'intermittent'
      : phraseText(art) || art || '';
  const count = c.F_HFK || c.F_LZ || '';
  // A fault that already has its code and text is shown as it came.
  const worded = c.F_CODE_STRING != null && c.F_CODE_STRING !== '';
  const code = worded
    ? String(c.F_CODE_STRING)
    : textCode || pstr || ortNr || hex || '—';
  const pcode = c.F_PCODE_STRING || c.F_PCODE7_STRING || '';
  return {
    code,
    hex: hex !== code ? hex : '',
    pcode: pcode !== code ? pcode : '',
    name: worded
      ? String(c.F_ORT_TEXT || '')
      : faultName(c.F_ORT_TEXT, hex, sgbd, c.F_ORT_NR),
    present,
    ftype,
    count,
  };
}

/**
 * One freeze-frame value with its unit, decimals rounded to 2 places.
 * @param {unknown} val - F_UWn_WERT
 * @param {unknown} unit - F_UWn_EINH
 * @returns {string}
 */
function envValueText(val, unit) {
  const s = String(val);
  let shown = s;
  const n = parseFloat(s);
  if (isFinite(n) && !Number.isInteger(n) && /^-?\d/.test(s))
    shown = n.toFixed(2);
  const u = unit && String(unit) !== ENV_NO_UNIT ? ` ${unit}` : '';
  return envLabel(String(shown)) + u;
}

/**
 * The values captured when the fault was stored, as [label, value] pairs;
 * only after a detailed read.
 * @param {FaultEntry} c
 * @returns {[string, string][]}
 */
function envPairs(c) {
  const out = [];
  for (let i = 1; i <= ENV_FIELDS_MAX; i++) {
    const t = c[`F_UW${i}_TEXT`];
    if (t == null) continue;
    const val = c[`F_UW${i}_WERT`];
    if (val == null) continue;
    out.push([envLabel(t), envValueText(val, c[`F_UW${i}_EINH`])]);
  }
  return out;
}

/**
 * The INPA-style freeze-frame block for one fault.
 * @param {FaultEntry} c
 * @returns {string} HTML, '' if none
 */
function envBlock(c) {
  const rows = envPairs(c).map(
    ([k, v]) =>
      `<div class="inpa-uw"><span class="inpa-uw-k">${esc(k)}</span><span class="inpa-uw-v">${esc(v)}</span></div>`
  );
  if (!rows.length) return '';
  return `<div class="inpa-env"><div class="inpa-env-head">environment: values at code entry</div>${rows.join('')}</div>`;
}

/**
 * INPA-style fault view: a numbered block per fault, showing only the
 * fields the ECU returned.
 * @param {FaultEntry[]|null|undefined} codes
 * @param {HTMLElement} container
 * @param {FaultEcu|null|undefined} ecu
 * @returns {void}
 */
function renderFaultsInpa(codes, container, ecu) {
  const faults = (codes || []).filter((c) => c.F_HEX_CODE || c.F_ORT_NR);
  container.className = 'inpa-faults';
  if (faults.length === 0) {
    container.innerHTML = `<div class="inpa-fault-title">${esc(ecu && ecu.sgbd ? ecu.sgbd.toUpperCase() : 'ECU')} error memory</div>
      <div class="inpa-noerr">No faults stored. Fault memory is clean.</div>`;
    return;
  }
  const total = faults.length;
  const blocks = faults
    .map((c, i) => {
      const hex = hexText(c.F_HEX_CODE);
      const code = bmwCode(c.F_ORT_TEXT, hex, c.F_ORT_NR);
      const pstr = c.F_PCODE_STRING || c.F_PCODE7_STRING || '';
      const ptext = phraseText(c.F_PCODE_TEXT || c.F_PCODE7_TEXT || '');
      const freq = c.F_HFK || c.F_LZ;
      const km = c.F_UW_KM;
      const { present } = faultFields(c, ecu && ecu.sgbd);
      const has = (k) => c[k] != null && String(c[k]).trim() !== '';
      const row = (label, k, nrKey) =>
        has(k)
          ? `<div class="inpa-ff"><span class="inpa-ff-k">${label}</span><span class="inpa-ff-v">` +
            `${esc(`${nrKey && c[nrKey] != null ? `(${c[nrKey]}) ` : ''}${phraseText(c[k])}`)}</span></div>`
          : '';
      // Fault-type rows; "--" means not this type.
      const artN = parseInt(c.F_ART_ANZ, 10) || 0;
      const artRows = [];
      for (let a = 1; a <= artN; a++) {
        const t = c[`F_ART${a}_TEXT`];
        if (t != null && String(t).trim() && String(t).trim() !== '--') {
          artRows.push(
            `<div class="inpa-ff"><span class="inpa-ff-k">` +
              `${artRows.length ? '' : 'type of error:'}</span>` +
              `<span class="inpa-ff-v">${esc(phraseText(t))}</span></div>`
          );
        }
      }
      return `
      <div class="inpa-fault">
        <div class="inpa-fault-head">
          <span class="inpa-fault-idx">Error: ${i + 1}(${total})</span>
          <span class="inpa-fault-nr">Nr: ${esc(c.F_ORT_NR || '-')}</span>
          <span class="inpa-fault-name">${esc(faultName(c.F_ORT_TEXT, hexText(c.F_HEX_CODE), ecu && ecu.sgbd, c.F_ORT_NR) || 'Unknown')}</span>
          ${present ? '<span class="inpa-fault-present">PRESENT</span>' : ''}
          ${freq ? `<span class="inpa-fault-freq">frequency: ${esc(freq)}</span>` : ''}
        </div>
        <div class="inpa-fault-fields">
          ${c.F_SYMPTOM_TEXT != null ? row('type of error:', 'F_SYMPTOM_TEXT', 'F_SYMPTOM_NR') : artRows.join('')}
          ${row('readiness flag:', 'F_READY_TEXT', 'F_READY_NR')}
          ${row('error status:', 'F_VORHANDEN_TEXT', 'F_VORHANDEN_NR')}
          ${row('warning lamp:', 'F_WARNUNG_TEXT', 'F_WARNUNG_NR')}
          ${pstr ? `<div class="inpa-ff"><span class="inpa-ff-k">P-Code:</span><span class="inpa-ff-v mono">${esc(`${pstr}${ptext ? ` - ${ptext}` : ''}`)}</span></div>` : ''}
          <div class="inpa-ff"><span class="inpa-ff-k">F-Code:</span><span class="inpa-ff-v mono">${esc(`${hex || '-'}${code ? `  ·  ${code}` : ''}`)}</span></div>
          ${km ? `<div class="inpa-ff"><span class="inpa-ff-k">entry at km:</span><span class="inpa-ff-v">${esc(km)}</span></div>` : ''}
        </div>
        ${envBlock(c)}
      </div>`;
    })
    .join('');
  container.innerHTML = `<div class="inpa-fault-title">${esc(ecu && ecu.sgbd ? ecu.sgbd.toUpperCase() : 'ECU')} error memory with environment</div>${blocks}`;
}

/**
 * Draw a fault list in the current UI mode.
 * @param {FaultEntry[]|null|undefined} codes - entries without a code are skipped
 * @param {HTMLElement} container
 * @param {FaultEcu|null|undefined} ecu
 * @returns {void}
 */
function renderFaults(codes, container, ecu) {
  lastFaultRead = (codes || []).filter((c) => c.F_HEX_CODE || c.F_ORT_NR);
  if (inpaMode()) return renderFaultsInpa(codes, container, ecu);
  container.className = 'faults';
  const faults = (codes || []).filter((c) => c.F_HEX_CODE || c.F_ORT_NR);
  if (faults.length === 0) {
    container.innerHTML = `<div class="empty">
      <div class="empty-big">No stored faults</div>
      <div>The module reported a clean fault memory.</div></div>`;
    return;
  }
  container.innerHTML = '';
  container.className = 'faults stagger';
  faults.forEach((c) => {
    container.appendChild(faultCard(c, ecu));
  });
  stagger(container, 40);
}

/**
 * One fault as a modern card.
 * @param {FaultEntry} c
 * @param {FaultEcu|null|undefined} ecu
 * @returns {HTMLElement}
 */
function faultCard(c, ecu) {
  const ff = faultFields(c, ecu && ecu.sgbd);
  const present = ff.present;
  const hex = hexText(c.F_HEX_CODE);
  const pstr = c.F_PCODE_STRING || c.F_PCODE7_STRING || ff.pcode || '';
  const ptext = phraseText(c.F_PCODE_TEXT || c.F_PCODE7_TEXT || '');
  const warn = phraseText(c.F_WARNUNG_TEXT);
  const freq = c.F_HFK || c.F_LZ;
  const km = c.F_UW_KM;
  const has = (k) => c[k] != null && String(c[k]).trim() !== '';
  const numbered = (k, nrKey) =>
    `${nrKey && c[nrKey] != null ? `(${c[nrKey]}) ` : ''}${phraseText(c[k])}`;
  const detRow = (label, k, nrKey) =>
    has(k)
      ? `<div class="fd-row"><span class="fd-k">${label}</span>` +
        `<span class="fd-v">${esc(numbered(k, nrKey))}</span></div>`
      : '';
  // Fault type: F_SYMPTOM, or the F_ART1..N list (body modules).
  const typeText = has('F_SYMPTOM_TEXT')
    ? numbered('F_SYMPTOM_TEXT', 'F_SYMPTOM_NR')
    : faultTypeText(c) || '';
  const rows = [
    typeText
      ? `<div class="fd-row"><span class="fd-k">Type of error</span><span class="fd-v">${esc(typeText)}</span></div>`
      : '',
    detRow('Readiness flag', 'F_READY_TEXT', 'F_READY_NR'),
    detRow('Error status', 'F_VORHANDEN_TEXT', 'F_VORHANDEN_NR'),
    detRow('Warning lamp', 'F_WARNUNG_TEXT', 'F_WARNUNG_NR'),
    ptext
      ? `<div class="fd-row"><span class="fd-k">Meaning</span><span class="fd-v">${esc(ptext)}</span></div>`
      : '',
    `<div class="fd-row"><span class="fd-k">F-Code</span><span class="fd-v mono">${esc(`${hex || '-'}${ff.code ? `  ·  ${ff.code}` : ''}`)}</span></div>`,
    freq
      ? `<div class="fd-row"><span class="fd-k">Frequency</span><span class="fd-v">${esc(freq)}</span></div>`
      : '',
    km
      ? `<div class="fd-row"><span class="fd-k">At mileage</span><span class="fd-v">${esc(km)} km</span></div>`
      : '',
    faultEnvInline(c),
  ]
    .filter(Boolean)
    .join('');
  const el = document.createElement('div');
  el.className = 'fault';
  el.innerHTML = `
      <div class="fault-code">
        <div class="fault-hex">${esc(ff.code)}</div>
        ${pstr ? `<div class="fault-pcode">${esc(pstr)}</div>` : ''}
      </div>
      <div class="fault-main">
        <div class="fault-loc">${esc(ff.name || 'Unknown location')}</div>
        <div class="fault-symptom">${esc(phraseText(c.F_SYMPTOM_TEXT) || faultTypeText(c) || '')}</div>
        ${rows ? `<div class="fault-detail">${rows}</div>` : ''}
      </div>
      <div class="fault-flags">
        ${present ? '<span class="flag present">present</span>' : '<span class="flag">stored</span>'}
        ${warn ? `<span class="flag">${esc(warn)}</span>` : ''}
      </div>`;
  return el;
}

/**
 * Freeze-frame values for the modern fault card.
 * @param {FaultEntry} c
 * @returns {string} HTML, '' if none
 */
function faultEnvInline(c) {
  const items = [];
  for (let i = 1; i <= ENV_INLINE_MAX; i++) {
    const t = c[`F_UW${i}_TEXT`];
    if (t == null) continue;
    const v = c[`F_UW${i}_WERT`];
    if (v == null) continue;
    items.push(
      `<span class="fd-env"><span class="fd-env-k">${esc(envLabel(t))}:</span> ${esc(envValueText(v, c[`F_UW${i}_EINH`]))}</span>`
    );
  }
  return items.length ? `<div class="fd-env-row">${items.join('')}</div>` : '';
}
