/**
 * @file Vehicle identity: decodes a module's reply into the build record
 * (coding keys, vehicle order, VIN), and runs the jobs for it.
 */

/* exported viKeysFrom, viFaText, viVinBody */

/**
 * Coding keys read off a reply.
 * @typedef {object} ViReadKeys
 * @property {string} gm - 8 hex digits.
 * @property {string} sa - 16 hex digits.
 * @property {string} vn - 10 hex digits.
 * @property {'named'|'region'} source - Named results, or found in a blob.
 * @property {string} [from] - Result the region was found in.
 * @property {number} [offset] - Region byte offset.
 */

/**
 * A coding-key region found in a blob.
 * @typedef {object} ViFoundRegion
 * @property {string} gm
 * @property {string} sa
 * @property {string} vn
 * @property {number} offset
 */

/** Hex digits per key body, without check character. */
const VI_KEY_WIDTH = { gm: 8, sa: 16, vn: 10 };

/** Region size: three keys with check characters. */
const VI_REGION_BYTES = 20;

/** Decoder for a packed vehicle order. */
const VI_FA_DECODER = {
  sgbd: 'fa',
  job: 'FA_STREAM2STRUCT',
  result: 'STANDARD_FA',
};

/** Block to decode (the whole order). */
const VI_FA_BLOCK = 1;

/** VIN with check character. */
const VI_VIN_CHECKED_LEN = 18;
const VI_VIN_LEN = 17;
/**
 * Hex text or a byte array to bytes.
 * @param {unknown} v
 * @returns {number[]|null}
 */
function viBytes(v) {
  if (v == null) return null;
  if (Array.isArray(v)) return v.map((b) => b & 0xff);
  if (ArrayBuffer.isView(v)) return Array.from(v, (b) => b & 0xff);
  const s = String(v).trim().replace(/^0x/i, '');
  if (/^[0-9A-Fa-f]{2}([\s-][0-9A-Fa-f]{2})+$/.test(s)) {
    return s.split(/[\s-]+/).map((h) => parseInt(h, 16));
  }
  if (/^[0-9A-Fa-f]+$/.test(s) && s.length % 2 === 0) {
    const out = [];
    for (let i = 0; i < s.length; i += 2)
      out.push(parseInt(s.substr(i, 2), 16));
    return out;
  }
  return null;
}

/**
 * The three coding keys from a reply: named results, else a raw region.
 * @param {Map<string, unknown>} values - Results by name.
 * @param {ViKeyNames|null|undefined} keyNames - Declared key results.
 * @returns {ViReadKeys|null}
 */
function viKeysFrom(values, keyNames) {
  const pick = (n) => {
    if (!n || !values.has(n)) return null;
    const s = String(values.get(n)).replace(/[^0-9A-Fa-f]/g, '');
    return s ? s.toUpperCase() : null;
  };
  const gm = pick(keyNames && keyNames.gm);
  const sa = pick(keyNames && keyNames.sa);
  const vn = pick(keyNames && keyNames.vn);
  // drop any check character
  if (gm && sa && vn) {
    return {
      gm: gm.slice(0, VI_KEY_WIDTH.gm),
      sa: sa.slice(0, VI_KEY_WIDTH.sa),
      vn: vn.slice(0, VI_KEY_WIDTH.vn),
      source: 'named',
    };
  }
  // search every result for a region whose check characters verify
  for (const [name, v] of values) {
    if (VI_INTERNAL.test(name)) continue;
    const bytes = viBytes(v);
    if (!bytes || bytes.length < VI_REGION_BYTES) continue;
    const found = viFindRegion(bytes);
    if (found) return { ...found, source: 'region', from: name };
  }
  return null;
}

/**
 * Find the coding-key region in a blob by its check characters.
 * @param {number[]} bytes
 * @returns {ViFoundRegion|null}
 */
function viFindRegion(bytes) {
  if (typeof CodingZcs === 'undefined' || !CodingZcs.parseZcsRegion)
    return null;
  for (let off = 0; off + VI_REGION_BYTES <= bytes.length; off++) {
    let r;
    try {
      r = CodingZcs.parseZcsRegion(bytes.slice(off, off + VI_REGION_BYTES));
    } catch (e) {
      continue;
    }
    // all three must verify; one alone passes by chance
    if (r.gm.valid && r.sa.valid && r.vn.valid) {
      return { gm: r.gm.body, sa: r.sa.body, vn: r.vn.body, offset: off };
    }
  }
  return null;
}

/**
 * The vehicle order text from its declared result.
 * @param {Map<string, unknown>} values
 * @param {string|null|undefined} resultName
 * @returns {string|null} null if absent or without markers.
 */
function viFaFrom(values, resultName) {
  if (!resultName || !values.has(resultName)) return null;
  const s = String(values.get(resultName)).trim();
  return s && /[_#*%&|$]/.test(s) ? s : null;
}

/**
 * Whether a value is binary (any non-printable character).
 * @param {string} s
 * @returns {boolean}
 */
function viIsPacked(s) {
  return Array.from(s).some((c) => {
    const b = c.charCodeAt(0);
    return b < 0x20 || b > 0x7e;
  });
}

/**
 * Whether every byte is 0x00 or 0xFF.
 * @param {string} s
 * @returns {boolean}
 */
function viIsErased(s) {
  return (
    !s ||
    !Array.from(s).some((c) => {
      const b = c.charCodeAt(0);
      return b !== 0 && b !== 0xff;
    })
  );
}

/**
 * The vehicle order as text; a packed stream is decoded by FA_STREAM2STRUCT.
 * @param {Map<string, unknown>} values
 * @param {string|null|undefined} resultName
 * @returns {Promise<string|null>}
 */
async function viFaText(values, resultName) {
  if (!resultName || !values.has(resultName)) return null;
  const raw = values.get(resultName);
  const stream = Array.isArray(raw)
    ? String.fromCharCode(...raw.map((b) => Number(b) & 0xff))
    : String(raw);
  if (!viIsPacked(stream)) return viFaFrom(values, resultName);
  if (viIsErased(stream)) return null;
  try {
    const decoded = await viRunValues(
      VI_FA_DECODER.sgbd,
      VI_FA_DECODER.job,
      `${VI_FA_BLOCK};${stream}`
    );
    const status = decoded.has('JOB_STATUS')
      ? String(decoded.get('JOB_STATUS'))
      : '';
    if (status !== 'OKAY') return null;
    return viFaFrom(decoded, VI_FA_DECODER.result);
  } catch (e) {
    return null;
  }
}

/**
 * Run a job and return its results by name, JOB_STATUS included.
 * @param {string} sgbd
 * @param {string} job
 * @param {string|null} [arg]
 * @returns {Promise<Map<string, unknown>>}
 */
async function viRunValues(sgbd, job, arg) {
  const q = arg != null ? `?arg=${encodeURIComponent(arg)}` : '';
  const d = await api(`/api/ecu/${sgbd}/run/${job}${q}`, { method: 'POST' });
  const values = new Map(flatResults(d.sets));
  const status = (d.sets || [])
    .map((s) => s && s.JOB_STATUS)
    .find((v) => v != null);
  if (status != null) values.set('JOB_STATUS', String(status));
  return values;
}

/**
 * The VIN without its appended check character, if it has one.
 * @param {unknown} v
 * @returns {string}
 */
function viVinBody(v) {
  const s = String(v || '')
    .toUpperCase()
    .replace(/\s/g, '');
  if (!new RegExp(`^[A-Z0-9]{${VI_VIN_CHECKED_LEN}}$`).test(s)) return s;
  if (typeof CodingEncode !== 'undefined' && CodingEncode.vinCheckChar) {
    try {
      if (CodingEncode.vinCheckChar(s.slice(0, VI_VIN_LEN)) !== s[VI_VIN_LEN])
        return s;
    } catch (e) {
      /* no helper: trust the shape */
    }
  }
  return s.slice(0, VI_VIN_LEN);
}
