/**
 * @file Module-view helpers for the INPA script runtime: script loading,
 * input dialogs, a key's job names, and caption translation.
 */

/** Helper-call depth followed when collecting a key's jobs. */
const IR_JOB_SCAN_DEPTH = 2;

/** Max tokens between a job-name constant and its job call. */
const IR_JOB_LOOKBACK = 8;

/** A job name: upper-case, at least four chars. */
const IR_JOB_NAME_RE = /^[A-Z][A-Z0-9_]{3,}$/;

/** The input dialog that takes a real number (inputnum). */
const IR_INPUT_REAL = 'builtin_40';

/** The INPAapiJob / INP1apiJob call names. */
const IR_JOB_CALL_RE = /^INP.?apiJob/;

/**
 * The SGBD whose script draws the module.
 * @param {object} ecu - {_irFrom, sgbd}
 * @returns {string} lower-case
 */
function irExecSgbd(ecu) {
  return String((ecu && (ecu._irFrom || ecu.sgbd)) || '').toLowerCase();
}

/** @type {Map<string, Promise<object|null>>} script per SGBD */
const _irExecCache = new Map();

/**
 * An ECU's runnable script ({procs, byid}), fetched once; null if none.
 * @param {string} sgbd
 * @returns {Promise<object|null>}
 */
function irLiveExec(sgbd) {
  const key = String(sgbd).toLowerCase();
  if (!_irExecCache.has(key)) {
    _irExecCache.set(
      key,
      api(`/api/ecu/${key}/ipoexec`)
        .then((x) => (x && x.procs ? x : null))
        .catch(() => {
          // a failed fetch is tried again next time
          _irExecCache.delete(key);
          return null;
        })
    );
  }
  return _irExecCache.get(key);
}

/** A script's comma-separated SGBD list. */
const IR_SGBD_LIST_RE = /^[A-Z0-9_]+(?:\s*,\s*[A-Z0-9_]+)*$/;

/**
 * Whether a script lists an SGBD (exact name) as one it handles.
 * @param {object|null} exec - {procs}
 * @param {string} sgbd
 * @returns {boolean}
 */
function irDeclaresSgbd(exec, sgbd) {
  const want = String(sgbd || '').toUpperCase();
  if (!exec || !exec.procs || !want) return false;
  for (const ops of Object.values(exec.procs))
    for (const o of ops || []) {
      if (!o || o.op !== 'const' || typeof o.v !== 'string') continue;
      const v = o.v.trim().toUpperCase();
      if (!v.includes(',') && v !== want) continue;
      if (!IR_SGBD_LIST_RE.test(v)) continue;
      if (v.split(',').some((x) => x.trim() === want)) return true;
    }
  return false;
}

/**
 * Cache a script under a name, so a user-supplied script opens like a
 * shipped one.
 * @param {string} sgbd
 * @param {object|null} exec - {procs, byid}
 * @returns {void}
 */
function irSeedExec(sgbd, exec) {
  _irExecCache.set(String(sgbd).toLowerCase(), Promise.resolve(exec || null));
}

/**
 * Show a script's input prompt and return the answer: a number, hex
 * string, 1/0 for a two-choice box, or one value per field.
 * @param {IpoStep} step - {name, prompts, refs, lo, hi}
 * @param {string} [fallbackTitle]
 * @returns {Promise<number|string|Array<number|string>|null>} null =
 *   cancelled
 */
async function irAskInput(step, fallbackTitle) {
  const refs = Math.max(1, Number(step.refs || 1));
  const name = String(step.name || '');
  const tr = (x) => esc(irLabel(x || '') || x || '');
  const p0 = step.prompts[0] || fallbackTitle || '';
  const p1 = step.prompts[1] || '';
  if (name === 'inputdigital') {
    // Two-choice box; neither button cancels, only Esc or the backdrop.
    const f = step.prompts[step.prompts.length - 2] || 'OFF';
    const t = step.prompts[step.prompts.length - 1] || 'ON';
    const yes = await confirmDialog({
      title: tr(p0),
      body: tr(p1),
      confirmLabel: tr(t),
      cancelLabel: tr(f),
      dismissValue: null,
    });
    if (yes == null) return null;
    return yes ? 1 : 0;
  }
  // Plain OK/Cancel box, nothing to type.
  if (name === 'builtin_3f' && step.prompts.length <= 2 && refs === 1) {
    const yes = await confirmDialog({
      title: tr(p0),
      body: tr(p1),
      confirmLabel: 'OK',
      cancelLabel: 'Cancel',
      dismissValue: null,
    });
    return yes ? 0 : null;
  }
  const hex = /hex/i.test(name);
  // For text, an empty line is an answer, not a cancel.
  const text = /text/i.test(name);
  const real = name === IR_INPUT_REAL;
  const vals = [];
  for (let k = 0; k < refs; k++) {
    const cap =
      refs > 1 ? step.prompts[2 + k] || `${p0} (${k + 1}/${refs})` : p1;
    const asked = await inputDialog({
      title: tr(p0),
      body:
        tr(cap) +
        (step.lo != null && step.hi != null && !hex
          ? `<br><br>Accepted range <b>${step.lo}</b> to <b>${step.hi}</b>.`
          : ''),
      kind: hex || text ? 'text' : 'number',
      example: hex || text ? '' : step.lo != null ? String(step.lo) : '',
      confirmLabel: 'OK',
    });
    if (asked == null) return null;
    if (text) {
      vals.push(String(asked));
      continue;
    }
    if (String(asked).trim() === '') return null;
    if (hex) {
      vals.push(String(asked).trim());
      continue;
    }
    const n = real ? Number(asked) : Math.trunc(Number(asked));
    if (!Number.isFinite(n)) return null;
    if (
      refs === 1 &&
      step.lo != null &&
      step.hi != null &&
      (n < step.lo || n > step.hi)
    )
      return null;
    vals.push(n);
  }
  return refs > 1 ? vals : vals[0];
}

/**
 * Every job name a menu item's body and its helpers can send.
 * @param {object} exec - {procs, byid}
 * @param {IpoToken[]} toks
 * @param {number} i0 - body start
 * @param {number} end - body end, exclusive
 * @returns {string[]}
 */
function irItemBodyJobs(exec, toks, i0, end) {
  const out = [];
  const scan = (tk, a, b, depth) => {
    for (let i = a; i < Math.min(b, tk.length); i++) {
      const t = tk[i];
      if (t.op === 'call' && IR_JOB_CALL_RE.test(t.name || '')) {
        for (let j = i - 1; j >= Math.max(0, i - IR_JOB_LOOKBACK); j--) {
          const c = tk[j];
          if (
            c.op === 'const' &&
            c.t === 's' &&
            IR_JOB_NAME_RE.test(String(c.v))
          ) {
            if (!out.includes(c.v)) out.push(c.v);
            break;
          }
          if (c.op === 'frame') break;
        }
      } else if (t.op === 'calluser' && depth < IR_JOB_SCAN_DEPTH) {
        const nm = (exec.byid || {})[`func:${t.n}`];
        const body = nm && exec.procs[nm];
        if (Array.isArray(body)) scan(body, 0, body.length, depth + 1);
      }
    }
  };
  scan(toks, i0, end, 0);
  return out;
}

// ---- captions ----
// Exact lookups only: the ECU's table, then the shared one; else as written.

/** @type {Record<string, string>|null} current ECU's captions */
let _irI18n = null;
/** @type {Map<string, string>|null} keyed by collapsed caption */
let _irI18nNorm = null;
/** @type {(Map<string, string> & {src?: object})|null} shared table, collapsed */
let _irSharedNorm = null;

/**
 * Use an ECU's caption table.
 * @param {{i18n?: Record<string, string>}|null} ir
 * @returns {void}
 */
function irUseTranslations(ir) {
  _irI18n = (ir && ir.i18n) || null;
  _irI18nNorm = null;
}

/**
 * The shared caption table, when loaded.
 * @returns {Record<string, string>|null}
 */
function irI18nShared() {
  return (typeof window !== 'undefined' && window.BMW_I18N_SHARED) || null;
}

/**
 * A caption's lookup key: whitespace collapsed, trailing ':' or '=' dropped.
 * @param {string} s
 * @returns {string}
 */
function irI18nKey(s) {
  return String(s)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*[:=]\s*$/, '');
}

/**
 * A table keyed by collapsed caption; first entry wins.
 * @param {Record<string, string>} map
 * @returns {Map<string, string>}
 */
function irNormMap(map) {
  const out = new Map();
  for (const k of Object.keys(map)) {
    const nk = irI18nKey(k);
    if (nk && !out.has(nk)) out.set(nk, map[k]);
  }
  return out;
}

/**
 * A key legend like "< F4 >  caption": group 1 the key, 2 the caption.
 * @type {RegExp}
 */
const IR_KEY_LEGEND =
  /^(\s*(?:<\s*Shift\s*>\s*\+\s*)?<\s*F\s*\d+\s*>\s*)(\S.*)$/i;

/**
 * Translate a caption, keeping its indentation and trailing ':'.
 * @param {string} s
 * @returns {string} `s` when not found or in original mode
 */
function irLabel(s) {
  if (!s) return s;
  if (typeof lang === 'function' && lang() === 'orig') return s;
  const shared = irI18nShared();
  if (!_irI18n && !shared) return s;
  const has = (m) => m && Object.prototype.hasOwnProperty.call(m, s);
  const legend = typeof s === 'string' ? s.match(IR_KEY_LEGEND) : null;
  if (legend && !has(_irI18n) && !has(shared)) {
    return legend[1] + irLabel(legend[2]);
  }
  if (has(_irI18n)) return _irI18n[s];
  if (has(shared)) return shared[s];
  const str = String(s);
  const nk = irI18nKey(str);
  let hit = null;
  if (_irI18n) {
    if (!_irI18nNorm) _irI18nNorm = irNormMap(_irI18n);
    hit = _irI18nNorm.get(nk);
  }
  if (hit == null && shared) {
    if (!_irSharedNorm || _irSharedNorm.src !== shared) {
      _irSharedNorm = irNormMap(shared);
      _irSharedNorm.src = shared;
    }
    hit = _irSharedNorm.get(nk);
  }
  if (hit == null) return s;
  const lead = (str.match(/^\s*/) || [''])[0];
  const tail = (str.match(/\s*[:=]?\s*$/) || [''])[0];
  return lead + hit + tail;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    irExecSgbd,
    irLiveExec,
    irSeedExec,
    irDeclaresSgbd,
    irAskInput,
    irItemBodyJobs,
    irUseTranslations,
    irLabel,
  };
}
