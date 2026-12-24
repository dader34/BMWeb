/**
 * @file NCS Expert work files, profile, and the FSW_PSW format (function
 * flush left, parameter indented on the next line).
 */

/* exported ncsProfile, ncsSaveProfile, ncsFiles, ncsSaveFiles, ncsParamName,
   ncsParamHex, NCS_NOT_STORED, ncsTraceText, ncsParseMan, ncsManEdits, ncsDownload,
   ncsScriptJobs, ncsReadOnlyJob, NCS_PROFILES, NCS_JOBS_KNOWN */

/** Storage key for the profile. */
const NCS_PROFILE_STORE = 'bmweb.ncs.profile';
/** Storage key for the work files. */
const NCS_FILES_STORE = 'bmweb.ncs.files';
/** ERROR.LOG lines kept. */
const NCS_LOG_KEEP = 2000;

/** The profiles NCS ships with. */
const NCS_PROFILES = {
  expert: 'Expertmode',
};

/** @type {object} */
const NCS_PROFILE_DEFAULTS = {
  id: 'expert',
  /** Read FSW/PSW: 'inactive' | 'cvt' | 'file' */
  fswPsw: 'cvt',
  fswFile: '',
  trace: true,
  manipulate: true,
  keyEnter: true,
  keyEcu: true,
  keyFile: true,
  keyChassis: true,
  deleteBeforeInput: false,
};

/** The jobs a coding script answers, as NCS lists them. */
const NCS_JOBS_KNOWN = [
  'SG_CODIEREN',
  'CODIERDATEN_LESEN',
  'CODIERINDEX_LESEN',
  'FGNR_LESEN',
  'FGNR_SCHREIBEN',
  'ZCS_LESEN',
  'ZCS_SCHREIBEN',
  'ZCS_LOESCHEN',
  'NETTODATEN_SCHREIBEN',
  'TEILBEREICH_CODIEREN',
  'ID_LESEN',
];

/**
 * The jobs a coding script reports to JOB_ERMITTELN, in its order: the
 * JOB[1]..JOB[n] it sets, n being the JOB_ANZAHL it sets.
 * @param {{procs?: Record<string, Array<object>>}|null} script
 * @returns {string[]|null} null when the script sets no job list
 */
function ncsScriptJobs(script) {
  const procs = (script && script.procs) || {};
  for (const toks of Object.values(procs)) {
    if (!Array.isArray(toks)) continue;
    const isConst = (t) => t && t.op === 'const';
    if (!toks.some((t) => isConst(t) && t.v === 'JOB_ANZAHL')) continue;
    const named = [];
    let count = null;
    for (let i = 0; i + 1 < toks.length; i++) {
      if (!isConst(toks[i]) || !isConst(toks[i + 1])) continue;
      const m = /^JOB\[(\d+)\]$/.exec(String(toks[i].v));
      if (m) named[Number(m[1]) - 1] = String(toks[i + 1].v);
      else if (toks[i].v === 'JOB_ANZAHL') count = parseInt(toks[i + 1].v, 10);
    }
    if (!Number.isInteger(count) || count < 1) return null;
    const jobs = named.slice(0, count);
    return jobs.length === count && jobs.every(Boolean) ? jobs : null;
  }
  return null;
}

/**
 * Whether a script job only reads: NCS runs it and shows what it returns.
 * @param {string} job
 * @returns {boolean}
 */
function ncsReadOnlyJob(job) {
  return /_LESEN$|^(SG_IDENT|INFO|JOB_ERMITTELN|FA_READ)$/.test(
    String(job || '')
  );
}

/**
 * The profile, defaults filled in.
 * @returns {object}
 */
function ncsProfile() {
  try {
    const p = JSON.parse(localStorage.getItem(NCS_PROFILE_STORE) || 'null');
    return { ...NCS_PROFILE_DEFAULTS, ...(p || {}) };
  } catch {
    return { ...NCS_PROFILE_DEFAULTS };
  }
}

/**
 * @param {object} p
 * @returns {void}
 */
function ncsSaveProfile(p) {
  try {
    localStorage.setItem(NCS_PROFILE_STORE, JSON.stringify(p));
  } catch {
    /* private window: the profile lasts the visit */
  }
}

/** The work files while the browser will not store them. */
let ncsFilesHeld = null;

/**
 * The work files.
 * @returns {{man: string, trc: string, netto: string, log: string[]}}
 */
function ncsFiles() {
  if (ncsFilesHeld) return JSON.parse(ncsFilesHeld);
  try {
    const f = JSON.parse(localStorage.getItem(NCS_FILES_STORE) || 'null');
    return { man: '', trc: '', netto: '', log: [], ...(f || {}) };
  } catch {
    return { man: '', trc: '', netto: '', log: [] };
  }
}

/**
 * Store the work files; they last the visit when the browser refuses.
 * @param {object} f
 * @returns {boolean} false when they are kept for this visit only
 */
function ncsSaveFiles(f) {
  f.log = (f.log || []).slice(-NCS_LOG_KEEP);
  const text = JSON.stringify(f);
  try {
    localStorage.setItem(NCS_FILES_STORE, text);
    ncsFilesHeld = null;
    return true;
  } catch {
    ncsFilesHeld = text;
    return false;
  }
}

/** What to tell the user when a work file was not stored. */
const NCS_NOT_STORED =
  'The browser did not store it (storage full or unavailable): it is kept until this page is closed.';

/**
 * The parameter name for a function's bytes; a value with no name is written
 * raw, in a form no parameter of the function is called.
 * @param {{values?: Array<[string, string]>}} f
 * @param {string|null} hex - fieldHex form
 * @returns {string|null} null when no form is free
 */
function ncsParamName(f, hex) {
  if (hex == null) return null;
  const h = String(hex).toLowerCase();
  const names = new Set();
  for (const [name, vh] of f.values || []) {
    if (String(vh).toLowerCase() === h) return name;
    names.add(String(name).toLowerCase());
  }
  for (const raw of [`wert_${h}`, `0x${h}`]) if (!names.has(raw)) return raw;
  return null;
}

/**
 * A parameter name back to the function's bytes.
 * @param {{values?: Array<[string, string]>}} f
 * @param {string} name - PSW name, wert_<hex> or 0x<hex>
 * @returns {string|null}
 */
function ncsParamHex(f, name) {
  const n = String(name).trim().toLowerCase();
  for (const [pn, vh] of f.values || [])
    if (String(pn).toLowerCase() === n) return String(vh).toLowerCase();
  const m = /^(?:wert_|0x)([0-9a-f]+)$/i.exec(n);
  return m ? m[1].toLowerCase() : null;
}

/**
 * FSW_PSW.TRC for a module; unread functions are left out.
 * @param {object[]} fns
 * @param {object|null} image - coding image
 * @returns {{text: string, count: number}}
 */
function ncsTraceText(fns, image) {
  const out = [];
  let count = 0;
  for (const f of fns) {
    if (!(f.values || []).length) continue;
    // skip manufacturer and reserved data
    if (fns.codingLocked && fns.codingLocked.has(f.name)) continue;
    const name = ncsParamName(
      f,
      typeof codingImageValue === 'function' ? codingImageValue(f, image) : null
    );
    if (name == null) continue;
    out.push(f.name, `\t${name}`);
    count++;
  }
  return { text: out.join('\r\n') + (out.length ? '\r\n' : ''), count };
}

/**
 * Parse FSW_PSW.MAN into function -> parameter pairs.
 * @param {string} text
 * @returns {Array<[string, string]>}
 */
function ncsParseMan(text) {
  const pairs = [];
  let fsw = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/(;|\/\/).*$/, '');
    if (!line.trim()) continue;
    if (/^\s/.test(line)) {
      if (fsw) pairs.push([fsw, line.trim()]);
    } else {
      fsw = line.trim();
    }
  }
  return pairs;
}

/**
 * What FSW_PSW.MAN changes in a module.
 * @param {object[]} fns
 * @param {object|null} image - what it holds
 * @param {string} man
 * @returns {{edits: object[], changes: object[], unknown: string[], same: string[]}}
 */
function ncsManEdits(fns, image, man) {
  const byName = new Map();
  const places = new Map();
  for (const f of fns) {
    const key = String(f.name).toUpperCase();
    byName.set(key, f);
    places.set(key, (places.get(key) || 0) + 1);
  }
  const edits = [];
  const changes = [];
  const unknown = [];
  const same = [];
  const value = (f) =>
    typeof codingImageValue === 'function' ? codingImageValue(f, image) : null;
  for (const [fsw, psw] of ncsParseMan(man)) {
    const f = byName.get(fsw.toUpperCase());
    if (!f) {
      unknown.push(`${fsw}: no such function`);
      continue;
    }
    if (fns.codingLocked && fns.codingLocked.has(f.name)) {
      unknown.push(`${fsw}: not coding data, left alone`);
      continue;
    }
    // One name stored in several places has a value for each.
    if (places.get(fsw.toUpperCase()) > 1) {
      unknown.push(
        `${fsw}: stored in ${places.get(fsw.toUpperCase())} places with a value for each, left alone`
      );
      continue;
    }
    const problem =
      typeof CodingEncode !== 'undefined' && CodingEncode.fieldProblem
        ? CodingEncode.fieldProblem(f)
        : null;
    if (problem) {
      unknown.push(problem);
      continue;
    }
    const hex = ncsParamHex(f, psw);
    if (hex == null || hex.length !== (f.byte || 1) * 2) {
      unknown.push(`${fsw}: no parameter ${psw}`);
      continue;
    }
    const cur = value(f);
    if (cur != null && String(cur).toLowerCase() === hex) {
      // another name for the same bytes changes nothing
      const held = ncsParamName(f, cur);
      same.push(
        held && String(held).toLowerCase() !== String(psw).toLowerCase()
          ? `${f.name}: ${psw} is the same data (${hex}) as ${held}, which it holds`
          : `${f.name}: already ${psw}`
      );
      continue;
    }
    edits.push({ rule: f, hex });
    changes.push({
      fsw: f.name,
      from: cur == null ? '?' : ncsParamName(f, cur),
      to: ncsParamName(f, hex),
    });
  }
  return { edits, changes, unknown, same };
}

/**
 * Download text as a file.
 * @param {string} name
 * @param {string} text
 * @returns {void}
 */
function ncsDownload(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { ncsScriptJobs, ncsReadOnlyJob, ncsParseMan, ncsTraceText };
