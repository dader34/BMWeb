// Reads and backs up DME firmware, one profile per DME family (FLASH_PROFILES).
// - Read only: keep erase and write out of this file.
// Read paths ported from terraphantm/MS45-Flasher and MSx70-Flasher (GPLv3).

// ---- crypto ----
/**
 * MD5 (RFC 1321), for the MS45-family security access.
 * @param {Uint8Array|number[]} bytes
 * @returns {Uint8Array} 16-byte digest.
 */
function _md5(bytes) {
  const add = (...xs) => xs.reduce((a, b) => (a + b) >>> 0, 0) >>> 0;
  function rl(x, c) {
    x >>>= 0;
    return ((x << c) | (x >>> (32 - c))) >>> 0;
  }
  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5,
    9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11,
    16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10,
    15, 21,
  ];
  const K = [];
  for (let i = 0; i < 64; i++) {
    K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
  }
  const msg = Array.from(bytes);
  const origLenBits = msg.length * 8;
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  // 64-bit length as two 32-bit halves.
  const lenLo = origLenBits >>> 0;
  const lenHi = Math.floor(origLenBits / 4294967296) >>> 0;
  for (let i = 0; i < 4; i++) msg.push((lenLo >>> (8 * i)) & 0xff);
  for (let i = 0; i < 4; i++) msg.push((lenHi >>> (8 * i)) & 0xff);

  let a0 = 0x67452301,
    b0 = 0xefcdab89,
    c0 = 0x98badcfe,
    d0 = 0x10325476;
  for (let off = 0; off < msg.length; off += 64) {
    const M = [];
    for (let i = 0; i < 16; i++) {
      M[i] =
        msg[off + i * 4] |
        (msg[off + i * 4 + 1] << 8) |
        (msg[off + i * 4 + 2] << 16) |
        (msg[off + i * 4 + 3] << 24);
    }
    let A = a0,
      B = b0,
      C = c0,
      D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      F = add(F, A, K[i], M[g] >>> 0);
      A = D;
      D = C;
      C = B;
      B = add(B, rl(F, s[i]));
    }
    a0 = add(a0, A);
    b0 = add(b0, B);
    c0 = add(c0, C);
    d0 = add(d0, D);
  }
  const out = new Uint8Array(16);
  [a0, b0, c0, d0].forEach((h, i) => {
    out[i * 4] = h & 0xff;
    out[i * 4 + 1] = (h >>> 8) & 0xff;
    out[i * 4 + 2] = (h >>> 16) & 0xff;
    out[i * 4 + 3] = (h >>> 24) & 0xff;
  });
  return out;
}

/**
 * Modular exponentiation (base^exp mod mod).
 * @param {bigint} base
 * @param {bigint} exp
 * @param {bigint} mod
 * @returns {bigint}
 */
function _modPow(base, exp, mod) {
  let r = 1n,
    b = base % mod;
  if (b < 0n) b += mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return r;
}

/**
 * Little-endian bytes to a BigInt.
 * @param {Uint8Array|number[]} bytes
 * @returns {bigint}
 */
function _bytesLEToBigInt(bytes) {
  let v = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i]);
  return v;
}

/**
 * BigInt to fixed-length little-endian bytes.
 * @param {bigint} value
 * @param {number} outLen
 * @returns {Uint8Array}
 */
function _bigIntToBytesLE(value, outLen) {
  const o = new Uint8Array(outLen);
  let v = value;
  for (let i = 0; i < outLen; i++) {
    o[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return o;
}

// ---- ECU profiles ----
// - Take address ranges from the reference tool for each DME; never infer them.

/**
 * One span of a memory segment.
 * @typedef {Object} RegionPart
 * @property {string} segment - SGBD segment (ROMX, LAR, FLASH, LIN).
 * @property {number} start - Inclusive.
 * @property {number} end - Inclusive.
 */

/**
 * A backup choice: parts read in order and concatenated.
 * @typedef {Object} FlashRegion
 * @property {string} name - 'data' | 'full'.
 * @property {string} label
 * @property {RegionPart[]} parts
 */

/**
 * RSA private key (512-bit).
 * @typedef {Object} RsaKey
 * @property {bigint} n - Modulus.
 * @property {bigint} d - Private exponent.
 */

/**
 * One DME family's read/backup description.
 * @typedef {Object} FlashProfile
 * @property {string} id - MS45, MSV70, ...
 * @property {string} label
 * @property {string} sgbd
 * @property {Object<string,string>|null} hwRefs - HARDWARE_REFERENZ -> type;
 *   null when identified by SGBD.
 * @property {{hw: [string,string], sw: [string,string], vin: [string,string]}} identJobs -
 *   [job, resultField] pairs.
 * @property {Object} security - `{kind:'rsa', ...}` or `{kind:'none'}`;
 *   `unless` skips the unlock, `teardown` always runs after the read.
 * @property {{name: string, arg: (seg: string, start: number, len: number) => string, result: string, chunk: number}} readJob -
 *   Chunk read job; `chunk` is max bytes per call.
 * @property {FlashRegion[]} regions
 * @property {boolean} verified - Read end-to-end on a real car.
 */

/**
 * Build an MSx70-family profile (MS45 jobs, per-hardware key, 2 MB backup).
 * @param {string} id - MSV70, MSS70.
 * @param {string} label
 * @param {string} sgbd
 * @param {string} hwRef - Exact HARDWARE_REFERENZ matched.
 * @param {RsaKey} key - Level-3 login key.
 * @returns {FlashProfile}
 */
function _msx70Profile(id, label, sgbd, hwRef, key) {
  return {
    id,
    label,
    sgbd,
    hwRefs: { [hwRef]: id },
    identJobs: {
      hw: ['hardware_referenz_lesen', 'HARDWARE_REFERENZ'],
      sw: ['daten_referenz_lesen', 'DATEN_REFERENZ'],
      vin: ['aif_lesen', 'AIF_FG_NR'],
    },
    security: {
      kind: 'rsa',
      keys: { [id]: key },
      serialJob: ['seriennummer_lesen', '_TEL_ANTWORT'],
      seedJob: ['authentisierung_zufallszahl_lesen', 'ZUFALLSZAHL'],
      startJob: 'authentisierung_start',
      // BMW-FAST cars read without unlocking.
      unless: {
        job: 'DIAGNOSEPROTOKOLL_LESEN',
        field: 'DIAG_PROT_IST',
        equals: 'BMW-FAST',
      },
      afterAuth: [
        ['diagnose_mode', 'ECUPM;PC115200'],
        ['SET_PARAMETER', ';115200'],
        ['ACCESS_TIMING_PARAMETER', '00;120;0;240;00'],
        ['SET_PARAMETER', ';115200;;15'],
      ],
      teardown: [
        ['diagnose_mode', 'DEFAULT;PC9600'],
        ['SET_PARAMETER', ';9600'],
      ],
    },
    readJob: {
      name: 'speicher_lesen_ascii',
      arg: (seg, start, len) => `${seg};${start};${len}`,
      result: 'DATEN',
      chunk: 254,
    },
    regions: [
      {
        name: 'data',
        label: 'Tune / data region',
        parts: [{ segment: 'LAR', start: 0x40000, end: 0x5ffff }],
      },
      {
        name: 'full',
        label: 'Full flash (2 MB: external + internal)',
        parts: [
          { segment: 'LAR', start: 0x000000, end: 0x17ffff },
          { segment: 'FLASH', start: 0x00000, end: 0x7ffff },
        ],
      },
    ],
    verified: false,
  };
}

/**
 * Build a DS2 linear-read profile (MS42/MS43): no unlock, 512 KB flash from 0.
 * @param {string} id - MS42, MS43.
 * @param {string} label
 * @param {string} sgbd
 * @param {string} hwNr - The ident's hardware number (ID_HW_NR).
 * @param {number} dataStart - Calibration start.
 * @param {number} dataEnd - Calibration end.
 * @returns {FlashProfile}
 */
function _ds2LinearProfile(id, label, sgbd, hwNr, dataStart, dataEnd) {
  return {
    id,
    label,
    sgbd,
    // MS42 and MS43 answer the same ident telegram; only this tells them apart
    hwRefs: { [hwNr]: id },
    identJobs: {
      hw: ['IDENT', 'ID_HW_NR'],
      sw: ['IDENT', 'ID_SW_NR'],
      vin: ['AIF_LESEN', 'AIF_FG_NR'],
    },
    security: { kind: 'none' },
    readJob: {
      name: 'SPEICHER_LIN_LESEN',
      arg: (seg, start, len) =>
        `0x${start.toString(16).padStart(6, '0')};${len}`,
      result: 'SPEICHER_LIN_LESEN_WERT',
      // A DS2 answer is at most 255 bytes.
      chunk: 128,
    },
    regions: [
      {
        name: 'data',
        label: 'Calibration data',
        parts: [{ segment: 'LIN', start: dataStart, end: dataEnd }],
      },
      {
        name: 'full',
        label: 'Full flash (512 KB)',
        parts: [{ segment: 'LIN', start: 0x00000, end: 0x7ffff }],
      },
    ],
    verified: false,
  };
}

/**
 * DME families the ECU-backup screen can read. @type {FlashProfile[]}
 */
const FLASH_PROFILES = [
  {
    id: 'MS45',
    label: 'MS45.0 / MS45.1 (M54/M56)',
    sgbd: 'ms450ds0',
    hwRefs: { '0044560': 'MS45.0', '0044570': 'MS45.1' },
    identJobs: {
      hw: ['hardware_referenz_lesen', 'HARDWARE_REFERENZ'],
      sw: ['daten_referenz_lesen', 'DATEN_REFERENZ'],
      vin: ['aif_lesen', 'AIF_FG_NR'],
    },
    security: {
      kind: 'rsa',
      // Level-3 login key.
      n: 8972339025878534711764289273376673716657892103603163846525142300863027035823902824753024958104010374518577719658056297243325957293507856591918471309133927n,
      d: 3845288153947943447898981117161431592853382330115641648510775271798440158210161294390718397115404567798616968157688687573437683643982238798574542074351303n,
      serialJob: ['seriennummer_lesen', '_TEL_ANTWORT'],
      seedJob: ['authentisierung_zufallszahl_lesen', 'ZUFALLSZAHL'],
      startJob: 'authentisierung_start',
      afterAuth: [
        ['diagnose_mode', 'ECUPM;PC115200'],
        ['SET_PARAMETER', ';115200'],
        ['ACCESS_TIMING_PARAMETER', '00;120;24;240;00'],
        ['SET_PARAMETER', ';115200;;15'],
      ],
      teardown: [
        ['diagnose_mode', 'DEFAULT;PC9600'],
        ['SET_PARAMETER', ';9600'],
      ],
    },
    readJob: {
      name: 'speicher_lesen_ascii',
      arg: (seg, start, len) => `${seg};${start};${len}`,
      result: 'DATEN',
      chunk: 254,
    },
    regions: [
      {
        name: 'data',
        label: 'Tune / data region',
        parts: [{ segment: 'ROMX', start: 0x40000, end: 0x5cfff }],
      },
      {
        name: 'full',
        label: 'Full flash (1 MB)',
        parts: [{ segment: 'ROMX', start: 0x00000, end: 0xfffff }],
      },
    ],
    verified: false,
  },
  _msx70Profile('MSV70', 'MSV70 (N52)', 'msv70', '0049PP0', {
    n: 8806306843379798992853111245198774700528705475723069265707220991618051039931302477183469869457986639335679139019018788335207607895197742283782592839289633n,
    d: 3774131504305628139794190533656617728798016632452743971017380424979164731399047585139420836879747609597530237254645640097349845943512098793420096824927003n,
  }),
  _msx70Profile('MSS70', 'MSS70 (S85, E60 M5)', 'mss70', '0049R20', {
    n: 8217010497678429229943401791603749355846925215942375750258843727037258323774333432291824564430360214786797252479495103649991108486846288119543565027508177n,
    d: 7043151855152939339951487249946070876440221613664893500221866051746221420377841774672464468823790466059829844480042727836817363328493068037797229849955103n,
  }),
  _ds2LinearProfile(
    'MS43',
    'MS43 (M54, 2001–2005)',
    'ms430ds0',
    '19',
    0x70000,
    0x7ffff
  ),
  _ds2LinearProfile(
    'MS42',
    'MS42 (M52TU, 1999–2000)',
    'ms420ds0',
    '15',
    0x48000,
    0x4ffff
  ),
];

/**
 * @param {string} id
 * @returns {FlashProfile|null}
 */
function flashProfileById(id) {
  return FLASH_PROFILES.find((p) => p.id === id) || null;
}

/**
 * Profiles driven by an SGBD.
 * @param {string} sgbd
 * @returns {FlashProfile[]}
 */
function flashProfilesForSgbd(sgbd) {
  return FLASH_PROFILES.filter((p) => p.sgbd === sgbd);
}

/**
 * Type name for a hardware reference (exact match), or null.
 * @param {FlashProfile} profile
 * @param {string} hwRef
 * @returns {string|null}
 */
function flashTypeForHwRef(profile, hwRef) {
  if (!profile.hwRefs) return profile.id;
  const h = String(hwRef || '').trim();
  return Object.prototype.hasOwnProperty.call(profile.hwRefs, h)
    ? profile.hwRefs[h]
    : null;
}

/**
 * Total bytes in a region.
 * @param {FlashRegion} region
 * @returns {number}
 */
function flashRegionSize(region) {
  return region.parts.reduce((n, p) => n + (p.end - p.start + 1), 0);
}

// ---- jobs ----
/**
 * First value of `field` across the result sets.
 * @param {{sets?: object[]}} res
 * @param {string} field
 * @returns {any}
 */
function _resultField(res, field) {
  const sets = (res && res.sets) || [];
  for (const s of sets) {
    if (s && Object.prototype.hasOwnProperty.call(s, field)) return s[field];
  }
  return undefined;
}

/**
 * A result field as bytes, from "AA-BB-CC" text or an array.
 * @param {{sets?: object[]}} res
 * @param {string} field
 * @returns {Uint8Array} Empty when absent or unparseable.
 */
function _resultBytes(res, field) {
  const v = _resultField(res, field);
  if (v instanceof Uint8Array) return v;
  if (Array.isArray(v)) return Uint8Array.from(v.map(Number));
  if (typeof v === 'string' && v) {
    const parts = v.split('-');
    const out = [];
    for (const p of parts) {
      const n = parseInt(p, 16);
      if (!Number.isFinite(n)) return new Uint8Array(0);
      out.push(n);
    }
    return Uint8Array.from(out);
  }
  return new Uint8Array(0);
}

/**
 * ECU serial: the last 4 payload bytes, framed or not.
 * @param {Uint8Array} reply - _TEL_ANTWORT of the serial job.
 * @returns {Uint8Array} Empty when too short.
 */
function flasherSerialFromReply(reply) {
  if (!reply || reply.length < 4) return new Uint8Array(0);
  let payload = reply;
  if ((reply[0] & 0x80) !== 0) {
    const lengthByte = reply[0] === 0xb8 || (reply[0] & 0x3f) === 0;
    const start = lengthByte ? 4 : 3;
    const n = lengthByte ? reply[3] : reply[0] & 0x3f;
    if (n >= 4 && start + n <= reply.length) {
      payload = reply.subarray(start, start + n);
    }
  }
  return payload.length >= 4
    ? payload.subarray(payload.length - 4)
    : new Uint8Array(0);
}

/**
 * Programming baud: 115200, or 19200 on a WiFi adapter.
 * @returns {number}
 */
function flasherProgrammingBaud() {
  const url = typeof gatewaySetting === 'function' ? gatewaySetting() : '';
  return typeof adapterSetting === 'function' && adapterSetting(url)
    ? 19200
    : 115200;
}

/**
 * Replace 115200 in a job argument with the session's programming baud.
 * @param {string} arg
 * @returns {string}
 */
function flasherProgrammingArg(arg) {
  const baud = flasherProgrammingBaud();
  return baud === 115200 ? arg : String(arg).replace(/115200/g, String(baud));
}

/**
 * Bytes as a Latin-1 string, the VM's form for a binary argument.
 * @param {Iterable<number>} bytes
 * @returns {string}
 */
function _binArg(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

/**
 * Job runner: the owner's on a shared car, else local (looked up per call).
 * @returns {(sgbd: string, job: string, arg: string) => Promise<{sets?: object[]}>}
 */
function _flasherRunner() {
  return typeof webRunJobAnywhere === 'function'
    ? webRunJobAnywhere
    : webRunJob;
}

/**
 * Run one job on the per-SGBD session.
 * @param {string} sgbd
 * @param {string} job
 * @param {string|null} [arg]
 * @returns {Promise<{sets?: object[]}>}
 */
async function _runJob(sgbd, job, arg) {
  return _flasherRunner()(sgbd, job, arg == null ? '' : arg);
}

/**
 * Run a job, throwing if JOB_STATUS is present and not OKAY.
 * @param {string} sgbd
 * @param {string} job
 * @param {string} [arg]
 * @returns {Promise<{sets?: object[]}>}
 * @throws {Error} `${job}: ${JOB_STATUS}` when JOB_STATUS is not OKAY.
 */
async function _runJobOk(sgbd, job, arg) {
  const res = await _runJob(sgbd, job, arg);
  const status = _resultField(res, 'JOB_STATUS');
  if (status != null && String(status).trim() !== 'OKAY') {
    throw new Error(`${job}: ${String(status).trim()}`);
  }
  return res;
}

// ---- identify ----
/**
 * Identification result.
 * @typedef {Object} FlashInfo
 * @property {string} hwRef
 * @property {string} swRef
 * @property {string} vin
 * @property {string} type - Matched type, or 'unknown'.
 * @property {FlashProfile|null} profile
 */

/**
 * Identify the DME by exact hardware reference; hwRef is kept even without a match.
 * @param {string} sgbd
 * @returns {Promise<FlashInfo>}
 */
async function flashIdentify(sgbd) {
  const read = async (pair) => {
    if (!pair) return '';
    const res = await _runJob(sgbd, pair[0], '');
    const v = _resultField(res, pair[1]);
    return v == null ? '' : String(v).trim();
  };
  let seen = '';
  for (const p of flashProfilesForSgbd(sgbd)) {
    let hw;
    try {
      hw = await read(p.identJobs.hw);
    } catch (e) {
      continue;
    }
    if (hw) seen = hw;
    const type = flashTypeForHwRef(p, hw);
    // An SGBD-keyed profile still needs an ident answer.
    if (!type || (!p.hwRefs && !hw)) continue;
    const sw = await read(p.identJobs.sw).catch(() => '');
    const vin = await read(p.identJobs.vin).catch(() => '');
    return { hwRef: hw, swRef: sw, vin, type, profile: p };
  }
  return { hwRef: seen, swRef: '', vin: '', type: 'unknown', profile: null };
}

// ---- detect ----
/**
 * Find the DME by trying each profile's SGBD.
 * @param {Object} [opts]
 * @param {(text: string) => void} [opts.onStage]
 * @param {AbortSignal} [opts.abort]
 * @returns {Promise<{profile: FlashProfile|null, info: Partial<FlashInfo>}>}
 * @throws {Error} 'detect cancelled' when aborted.
 */
async function flashDetect(opts = {}) {
  const onStage = opts.onStage || (() => {});
  const tried = new Set();
  let lastRef = '';
  for (const p of FLASH_PROFILES) {
    if (tried.has(p.sgbd)) continue;
    tried.add(p.sgbd);
    if (opts.abort && opts.abort.aborted) throw new Error('detect cancelled');
    onStage(`trying ${p.label}`);
    let info;
    try {
      info = await flashIdentify(p.sgbd);
    } catch (e) {
      continue;
    }
    if (info.profile) return { profile: info.profile, info };
    if (info.hwRef) lastRef = info.hwRef;
  }
  return { profile: null, info: { hwRef: lastRef, type: 'unknown' } };
}

// ---- security access (RSA seed/key) ----
/**
 * Build the 90-byte security-access message.
 * @param {Object} sec - The profile's `security` block.
 * @param {Uint8Array} userId - Random 4 bytes.
 * @param {Uint8Array} serial - 4-byte ECU serial.
 * @param {Uint8Array} seed
 * @param {string} type - DME type, to pick the key.
 * @returns {Uint8Array}
 * @throws {Error} When no key exists for `type`.
 */
function _rsaSecurityMessage(sec, userId, serial, seed, type) {
  const key = sec.keys ? sec.keys[type] : sec;
  if (!key || !key.n || !key.d) {
    throw new Error(`no security key for ${type || 'this ECU'}`);
  }
  const toHash = new Uint8Array(userId.length + serial.length + seed.length);
  toHash.set(userId, 0);
  toHash.set(serial, userId.length);
  toHash.set(seed, userId.length + serial.length);
  const hash = _md5(toHash);
  const m = _bytesLEToBigInt(hash);
  const c = _modPow(m, key.d, key.n);
  const enc = _bigIntToBytesLE(c, 64);
  const payload = new Uint8Array(65);
  payload[64] = 3; // access level
  for (let i = 0; i < 16; i++) {
    payload[0 + 4 * i] = enc[3 + 4 * i];
    payload[1 + 4 * i] = enc[2 + 4 * i];
    payload[2 + 4 * i] = enc[1 + 4 * i];
    payload[3 + 4 * i] = enc[0 + 4 * i];
  }
  const header = [
    1, 0, 0, 0, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0x44, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0x10,
  ];
  const msg = new Uint8Array(header.length + payload.length);
  msg.set(header, 0);
  msg.set(payload, header.length);
  return msg;
}

/**
 * Unlock the DME for a read and enter programming mode, if the profile needs it.
 * - Once `onOpened` fires, the caller must tear down, even if this throws.
 * @param {string} sgbd
 * @param {FlashProfile} profile
 * @param {string} type - DME type, to pick the key.
 * @param {(text: string) => void} [onStage]
 * @param {() => void} [onOpened] - Fires when the key is accepted.
 * @returns {Promise<boolean>} Whether teardown is needed.
 * @throws {Error} On an unknown security kind or a refused step.
 */
async function flashSecurityAccess(sgbd, profile, type, onStage, onOpened) {
  const sec = profile.security;
  if (!sec || sec.kind === 'none') return false;
  if (sec.kind !== 'rsa') {
    throw new Error(`security kind '${sec.kind}' not implemented`);
  }
  if (sec.unless) {
    const res = await _runJob(sgbd, sec.unless.job, '');
    const v = _resultField(res, sec.unless.field);
    if (v != null && String(v).trim() === sec.unless.equals) {
      onStage && onStage(`${sec.unless.equals}: no unlock needed for a read`);
      return false;
    }
  }
  onStage && onStage('reading serial number');
  const serial = flasherSerialFromReply(
    _resultBytes(await _runJobOk(sgbd, sec.serialJob[0], ''), sec.serialJob[1])
  );
  if (serial.length !== 4) throw new Error('could not read ECU serial');

  const userId = new Uint8Array(4);
  (globalThis.crypto || require('crypto').webcrypto).getRandomValues(userId);
  const userIdHex =
    '0x' +
    Array.from(userId)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();

  onStage && onStage('requesting seed');
  const seed = _resultBytes(
    await _runJobOk(sgbd, sec.seedJob[0], `3;${userIdHex}`),
    sec.seedJob[1]
  );
  if (!seed.length) throw new Error('ECU returned no seed');

  onStage && onStage('sending key');
  const msg = _rsaSecurityMessage(sec, userId, serial, seed, type);
  // Sent as a binary argument.
  await _runJobOk(sgbd, sec.startJob, _binArg(msg));
  onOpened && onOpened();

  onStage && onStage('entering programming mode');
  for (const [job, arg] of sec.afterAuth || []) {
    await _runJobOk(sgbd, job, flasherProgrammingArg(arg));
  }
  return true;
}

/**
 * Return the DME to its normal session; best effort, errors go to onStage.
 * @param {string} sgbd
 * @param {FlashProfile} profile
 * @param {(text: string) => void} [onStage]
 * @returns {Promise<void>}
 */
async function flashTeardown(sgbd, profile, onStage) {
  const steps = (profile.security && profile.security.teardown) || [];
  if (!steps.length) return;
  onStage && onStage('leaving programming mode');
  for (const [job, arg] of steps) {
    try {
      await _runJob(sgbd, job, arg);
    } catch (e) {
      onStage && onStage(`teardown ${job} failed: ${(e && e.message) || e}`);
    }
  }
}

// ---- keep alive in a background tab ----
/**
 * Run `fn` under a Web Lock and screen Wake Lock (best effort) so a
 * background tab isn't throttled.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 * @throws Whatever `fn` throws.
 */
async function _runWithHold(fn) {
  let wakeLock = null;
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.wakeLock &&
      navigator.wakeLock.request
    ) {
      wakeLock = await navigator.wakeLock.request('screen').catch(() => null);
    }
  } catch (e) {
    wakeLock = null;
  }
  // Reacquire the wake lock when the tab is shown again; hiding the tab releases it.
  const onVisible = () => {
    if (
      (wakeLock === null || wakeLock.released) &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      typeof navigator !== 'undefined' &&
      navigator.wakeLock
    ) {
      navigator.wakeLock
        .request('screen')
        .then((l) => (wakeLock = l))
        .catch(() => {});
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisible);
  }
  const release = () => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisible);
    }
    if (wakeLock) {
      try {
        wakeLock.release();
      } catch (e) {
        /* already gone */
      }
      wakeLock = null;
    }
  };

  const locks =
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    navigator.locks.request
      ? navigator.locks
      : null;
  if (!locks) {
    try {
      return await fn();
    } finally {
      release();
    }
  }
  // The lock is held until fn settles.
  let result,
    error,
    settled = false;
  await locks.request('bmweb-ecu-backup', async () => {
    try {
      result = await fn();
    } catch (e) {
      error = e;
    } finally {
      settled = true;
      release();
    }
  });
  if (!settled) release();
  if (error) throw error;
  return result;
}

// ---- read a region ----
/**
 * Read a region chunk by chunk.
 * - Refuse a short chunk; never pad it.
 * @param {string} sgbd
 * @param {FlashProfile} profile
 * @param {FlashRegion} region
 * @param {Object} [opts]
 * @param {(pct: number) => void} [opts.onProgress] - 0..100.
 * @param {AbortSignal} [opts.abort]
 * @returns {Promise<Uint8Array>}
 * @throws {Error} On cancel, an empty answer, or a short read.
 */
async function flashReadRegion(sgbd, profile, region, opts = {}) {
  const rj = profile.readJob;
  const total = flashRegionSize(region);
  const out = new Uint8Array(total);
  let done = 0;
  for (const part of region.parts) {
    const partTotal = part.end - part.start + 1;
    let addr = part.start;
    let partDone = 0;
    while (partDone < partTotal) {
      if (opts.abort && opts.abort.aborted) {
        throw new Error('backup cancelled');
      }
      const want = Math.min(rj.chunk, partTotal - partDone);
      const arg = rj.arg(part.segment, addr, want);
      const bytes = _resultBytes(
        await _runJobOk(sgbd, rj.name, arg),
        rj.result
      );
      if (!bytes.length) {
        throw new Error(
          `read failed at 0x${addr.toString(16)} (${part.segment})`
        );
      }
      if (bytes.length < want) {
        throw new Error(
          `short read at 0x${addr.toString(16)}: got ${bytes.length}, ` +
            `wanted ${want}`
        );
      }
      out.set(bytes.subarray(0, want), done);
      done += want;
      partDone += want;
      addr += want;
      opts.onProgress && opts.onProgress(Math.round((done * 100) / total));
    }
  }
  return out;
}

// ---- full backup ----
/**
 * A finished backup.
 * @typedef {Object} FlashResult
 * @property {string} name - Suggested filename.
 * @property {Uint8Array} bytes
 * @property {FlashInfo} info
 * @property {FlashRegion} region
 */

/**
 * Identify, unlock, read a region and tear down.
 * @param {string} sgbd
 * @param {Object} [opts]
 * @param {'data'|'full'} [opts.region='full']
 * @param {(pct: number) => void} [opts.onProgress] - 0..100.
 * @param {(text: string) => void} [opts.onStage]
 * @param {AbortSignal} [opts.abort]
 * @returns {Promise<FlashResult>}
 * @throws {Error} When no profile matches, or the unlock/read fails.
 */
async function flashBackup(sgbd, opts = {}) {
  const onStage = opts.onStage || (() => {});

  onStage('identifying ECU');
  const info = await flashIdentify(sgbd);
  if (!info.profile) {
    throw new Error(
      `no flash profile for this ECU (hardware ref ${info.hwRef || 'unknown'})`
    );
  }
  const profile = info.profile;
  const region =
    profile.regions.find((r) => r.name === (opts.region || 'full')) ||
    profile.regions[profile.regions.length - 1];

  const bytes = await _runWithHold(async () => {
    let opened = false;
    let data;
    try {
      opened = await flashSecurityAccess(
        sgbd,
        profile,
        info.type,
        onStage,
        () => (opened = true)
      );
      onStage(`reading ${region.label}`);
      data = await flashReadRegion(sgbd, profile, region, {
        onProgress: opts.onProgress,
        abort: opts.abort,
      });
    } finally {
      if (opened) await flashTeardown(sgbd, profile, onStage);
    }
    return data;
  });

  const name =
    `${info.type || profile.id}_${region.name}` +
    (info.vin ? `_${info.vin}` : '') +
    '.bin';
  return { name, bytes, info, region };
}

if (typeof window !== 'undefined') {
  window.flashBackup = flashBackup;
  window.flashIdentify = flashIdentify;
  window.flashDetect = flashDetect;
  window.flashProfileById = flashProfileById;
  window.flashRegionSize = flashRegionSize;
  window.FLASH_PROFILES = FLASH_PROFILES;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    flashBackup,
    flashIdentify,
    flashDetect,
    flashTypeForHwRef,
    flashRegionSize,
    FLASH_PROFILES,
    _md5,
    _rsaSecurityMessage,
    _modPow,
    flasherSerialFromReply,
    flasherProgrammingArg,
  };
}
