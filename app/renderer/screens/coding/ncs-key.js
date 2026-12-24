/**
 * @file Reads the car's coding key (ZCS), vehicle order (FA) and VIN from the
 * modules the chassis marks as holders. An all-F key is skipped for the next.
 */

/* exported ncsReadKeyFromCar, ncsKeyProblem, ncsVinIsReal */
/* global loadTables, codingScriptIndex, webCodingScript, webCodingReadJob,
   CodingEncode */

/** Hex digits and check-character prefix of each part of the coding key. */
const NCS_KEY_PARTS = {
  GM: { digits: 8, prefix: 'C1' },
  SA: { digits: 16, prefix: 'C2' },
  VN: { digits: 10, prefix: 'C3' },
};

/**
 * Why one part of a coding key cannot be used, or null.
 * @param {'GM'|'SA'|'VN'} label
 * @param {string} text - its hex digits, optionally with the check character
 * @param {boolean} [recompute] - the check character will be worked out anew
 * @returns {string|null}
 */
function ncsKeyProblem(label, text, recompute) {
  const { digits, prefix } = NCS_KEY_PARTS[label];
  const s = String(text || '')
    .trim()
    .toUpperCase();
  if (!new RegExp(`^[0-9A-F]{${digits}}[0-9A-Z]?$`).test(s))
    return `${label} needs ${digits} hex digits, optionally followed by its check character.`;
  if (recompute) return null;
  const check = (body) => CodingEncode.mod36(prefix, body);
  if (s.length > digits) {
    const want = check(s.slice(0, digits));
    return s[digits] === want
      ? null
      : `COAPI-1030: ${label} check character is wrong.\n${label} ${s.slice(0, digits)}: expected ${want}, entered ${s[digits]}.`;
  }
  // One digit short with its check character looks like a whole key.
  if (check(s.slice(0, digits - 1)) === s[digits - 1])
    return (
      `${label} ${s} also reads as ${digits - 1} digits followed by their check character.\n` +
      `Enter it with its own check character (Enter Vin/ZCS, Calculate checksum adds it).`
    );
  return null;
}

/**
 * Whether 17 characters are a car's VIN and not what an uncoded module holds.
 * @param {string} vin
 * @returns {boolean}
 */
function ncsVinIsReal(vin) {
  const v = String(vin || '').toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return false;
  // one character repeated, or no maker (no maker's code starts with 0)
  return !/^(.)\1+$/.test(v) && v[0] !== '0';
}

/**
 * @typedef {object} NcsKeyRead
 * @property {{gm: string, sa: string, vn: string}|null} keys
 * @property {string} vin - 17 characters, or ''
 * @property {string} vinPart - last 7, when that is all that was read
 * @property {string} fa - vehicle order stream, or ''
 * @property {Array<{sg: string, sgbd: string, job: string, ok: boolean,
 *   info: string}>} tried - every job run, in order
 */

/**
 * Read the car's key, order and VIN.
 * @param {string} chassisId
 * @returns {Promise<NcsKeyRead>}
 */
async function ncsReadKeyFromCar(chassisId) {
  const out = { keys: null, vin: '', vinPart: '', fa: '', tried: [] };
  if (typeof loadTables === 'function') await loadTables();
  const tables = (typeof window !== 'undefined' && window.BMW_TABLES) || {};
  const ch = tables[String(chassisId || '').toUpperCase()];
  const sgfam = (ch && ch.sgfam) || {};
  const scripts =
    typeof codingScriptIndex === 'function' ? await codingScriptIndex() : {};
  // key holders first (ZCS), then order holders (FA), each in SGFAM's order
  const masters = Object.entries(sgfam)
    .filter(([, r]) => r && (r.zcs || r.fa))
    .sort(([, a], [, b]) => Number(!!b.zcs) - Number(!!a.zcs));

  const run = async (sg, row, job) => {
    const sgbd = String(row.cabd).toLowerCase();
    const dispatchKey = scripts[String(row.asw).toUpperCase()];
    if (!dispatchKey) {
      out.tried.push({
        sg,
        sgbd,
        job,
        ok: false,
        info: `${row.asw} not shipped`,
      });
      return null;
    }
    try {
      const r = await webCodingReadJob(sgbd, { dispatchKey, jobname: job });
      out.tried.push({ sg, sgbd, job, ok: r.ok, info: r.info || '' });
      return r.ok ? r.pars : null;
    } catch (e) {
      out.tried.push({
        sg,
        sgbd,
        job,
        ok: false,
        info: String((e && e.message) || e),
      });
      return null;
    }
  };
  /** The read jobs a script answers (its job list names them). */
  const jobsOf = async (row) => {
    const key = scripts[String(row.asw).toUpperCase()];
    const d = key && (await webCodingScript(key));
    const names = new Set();
    for (const ops of Object.values((d && d.procs) || {}))
      for (const o of ops || [])
        if (o && o.op === 'const' && typeof o.v === 'string') names.add(o.v);
    return names;
  };
  const vinOf = (p) => {
    const v = String((p && p.FAHRGESTELL_NR) || '')
      .trim()
      .toUpperCase();
    if (ncsVinIsReal(v.slice(0, 17))) return v.slice(0, 17);
    if (v && !out.vinPart) out.vinPart = v;
    return '';
  };
  const hexKey = (v) =>
    String(v || '')
      .replace(/[^0-9A-Fa-f]/g, '')
      .toUpperCase();

  for (const [sg, row] of masters) {
    if (out.keys && out.vin && out.fa) break;
    const jobs = await jobsOf(row);
    if (row.zcs && !out.keys && jobs.has('ZCS_LESEN')) {
      const p = await run(sg, row, 'ZCS_LESEN');
      const gm = hexKey(p && p.GM_SCHLUESSEL);
      const sa = hexKey(p && p.SA_SCHLUESSEL);
      const vn = hexKey(p && p.VN_SCHLUESSEL);
      const erased = [gm.slice(0, 8), sa.slice(0, 16), vn.slice(0, 10)].every(
        (k) => /^F+$/.test(k)
      );
      if (gm && sa && vn && erased) {
        const last = out.tried[out.tried.length - 1];
        if (last) last.info = 'erased key (all F), next holder';
      } else if (gm && sa && vn) out.keys = { gm, sa, vn };
    }
    if (row.fa && !out.fa) {
      const job = ['FA_READ', 'FA_LESEN'].find((j) => jobs.has(j));
      if (job) {
        const p = await run(sg, row, job);
        const fa = String((p && p.FA_STREAM) || '').trim();
        if (fa) out.fa = fa;
      }
    }
    if (!out.vin && jobs.has('FGNR_LESEN')) {
      out.vin = vinOf(await run(sg, row, 'FGNR_LESEN'));
    }
  }
  return out;
}

if (typeof window !== 'undefined') {
  window.ncsKeyProblem = ncsKeyProblem;
  window.ncsVinIsReal = ncsVinIsReal;
  window.ncsReadKeyFromCar = ncsReadKeyFromCar;
}
