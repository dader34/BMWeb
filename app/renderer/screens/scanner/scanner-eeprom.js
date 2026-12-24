/**
 * @file Scanner's body module (ZKE) EEPROM read and write, and its hex
 * editor. The range and commands depend on the module variant; some
 * commands exist only on the PA Soft cable.
 *
 * - Every write is read back and compared.
 * - Check the unit is still the scanned one before a write (scannerEepromSameUnit).
 */

/* exported SCANNER_EEPROM, scannerZkeVariant, scannerLcmVariant, scannerLcmGroup, scannerEepromCan, scannerHexQuery, scannerHexFind, scannerEepromPlan, scannerEepromRead, scannerEepromSameUnit, scannerEepromWrite, scannerHexEditor */

/** The ZKE's EEPROM range per variant. */
const SCANNER_EEPROM = {
  ZKE: {
    9: { base: 0x2800, size: 0x400 },
    8: { base: 0x0d80, size: 0x280 },
    3: { base: 0x0d00, size: 0x300 },
    4: { base: 0x0d00, size: 0x300 },
    6: { base: 0x3000, size: 0x400 },
  },
};

/**
 * The body module variant, from the diagnostic index in its ident answer.
 * @param {number[]|null} raw - ident answer
 * @returns {number} 0 when unknown
 */
function scannerZkeVariant(raw) {
  if (!raw || raw.length < 10) return 0;
  const di = raw[9];
  if (di < 0x20) return 7;
  if (di <= 0x22) return 3;
  if (di === 0x25) return 5;
  if (di >= 0x40 && di <= 0x42) return 8;
  if (di === 0x45 || di === 0x46) return 9;
  if (di >= 0x50 && di <= 0x52) return 8;
  if (di === 0x55 || di === 0x56) return 9;
  if (di === 0x80 || di === 0x81) return 4;
  if (di === 0x85) return 6;
  if (di === 0xa0) return 1;
  if (di === 0xa3) return 2;
  return 0;
}

/** The light module's EEPROM range per variant span; the first match wins. */
const SCANNER_LCM_RANGES = [
  { from: 0x00, to: 0x04, base: 0x0d80, size: 0x280 },
  { from: 0x10, to: 0x13, base: 0x0d00, size: 0x300 },
  { from: 0x30, to: 0x31, base: 0xb600, size: 0x200 },
  { from: 0x2e, to: 0x2f, base: 0x0b00, size: 0x500 },
  { from: 0x21, to: 0x23, base: 0x3000, size: 0x400 },
  { from: 0x28, to: 0x2b, base: 0x3000, size: 0x400 },
  { from: 0x20, to: 0x2d, base: 0x0c00, size: 0x400 },
];

/**
 * Variant rules by hardware number (exclusive bounds, or one value) and
 * software number. Applied in order; a later match wins within a group.
 * @type {{only: number[], rules: [number|[number, number], number, number][]}[]}
 */
const SCANNER_LCM_RULES = [
  {
    only: [0x00],
    rules: [
      [0x00, 0x11, 1],
      [0x00, 0x31, 2],
      [0x01, 0x11, 1],
      [0x00, 0x20, 1],
      [0x01, 0x20, 1],
      [0x01, 0x21, 1],
      [0x01, 0x31, 2],
      [0x04, 0x11, 4],
      [0x05, 0x11, 4],
      [0x06, 0x11, 4],
      [0x07, 0x11, 4],
      [0x08, 0x11, 4],
      [0x08, 0x13, 4],
      [0x09, 0x13, 4],
      [0x10, 0x20, 3],
      [0x10, 0x31, 2],
      [0x10, 0x32, 2],
    ],
  },
  {
    only: [0x10],
    rules: [
      [0x00, 0x41, 0x11],
      [0x00, 0x42, 0x11],
      [0x00, 0x43, 0x11],
      [0x01, 0x12, 0x13],
      [0x01, 0x41, 0x11],
      [0x02, 0x42, 0x11],
      [0x02, 0x43, 0x11],
      [0x07, 0x40, 0x12],
      [0x08, 0x40, 0x12],
      [0x09, 0x40, 0x12],
      [0x10, 0x41, 0x11],
      [0x11, 0x41, 0x11],
      [0xc1, 0x40, 0x12],
      [0xc1, 0x41, 0x11],
      [0xc1, 0x43, 0x11],
      [0xd1, 0x41, 0x11],
      [0xd1, 0x42, 0x11],
    ],
  },
  { only: [0x30], rules: [[0x05, 0x95, 0x31]] },
  {
    only: [0x20],
    rules: [
      [[0x02, 0x07], 0x51, 0x22],
      [[0x02, 0x07], 0x52, 0x28],
      [[0x02, 0x07], 0x53, 0x23],
      [[0x04, 0x09], 0x20, 0x29],
      [[0x04, 0x09], 0x65, 0x21],
      [[0x05, 0x09], 0x70, 0x2a],
      [[0x05, 0x0b], 0x76, 0x2b],
      [[0x05, 0x0b], 0x77, 0x2b],
      [[0x05, 0x0a], 0x36, 0x24],
      [[0x10, 0x19], 0x30, 0x25],
      [[0x04, 0x08], 0x31, 0x27],
      [[0x10, 0x1a], 0x31, 0x27],
      [[0x1f, 0x28], 0x35, 0x26],
      [[0x11, 0x28], 0x36, 0x24],
      [0x10, 0x40, 0x2c],
      [[-1, 0x02], 0x45, 0x2d],
      [0x10, 0x15, 0x2e],
      [0x09, 0x15, 0x2e],
      [0x08, 0x09, 0x2f],
    ],
  },
];

/** No variant group known yet. */
const SCANNER_LCM_UNKNOWN = 0xf0;

/**
 * The light module variant, from the hardware and software number.
 * @param {number} hw
 * @param {number} sw
 * @param {number} [group] - variant group found by scannerLcmGroup
 * @returns {number|null} null when unknown
 */
function scannerLcmVariant(hw, sw, group = SCANNER_LCM_UNKNOWN) {
  let v = group;
  for (const g of SCANNER_LCM_RULES) {
    if (v !== SCANNER_LCM_UNKNOWN && !g.only.includes(v)) continue;
    for (const [c, d, to] of g.rules) {
      const hit = Array.isArray(c) ? hw > c[0] && hw < c[1] : hw === c;
      if (hit && sw === d) v = to;
    }
  }
  return v === SCANNER_LCM_UNKNOWN ? null : v;
}

/**
 * The four probes for the variant group: each reads the part number from
 * where one group keeps it. `first` is the answer byte it starts at.
 */
const SCANNER_LCM_PROBES = [
  { word: 0x5138, first: 4, group: 0x20 },
  { word: 0xc4f1, first: 3, group: 0x10 },
  { word: 0xe270, first: 3, group: 0x00 },
  { word: 0x512c, first: 3, group: 0x30 },
];

/**
 * Find the light module's variant group by probing where it keeps its part
 * number.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {string} part - "6.940.877"
 * @param {number} di - diagnostic index
 * @returns {Promise<number>} SCANNER_LCM_UNKNOWN if none
 */
async function scannerLcmGroup(link, m, part, di) {
  const want = part.replace(/\D/g, '');
  const hex2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');
  const maybe = [];
  for (const p of SCANNER_LCM_PROBES) {
    const r = await link.word(p.word, m.address, []);
    if (!r) throw new Error(`Connection error with ${m.name}`);
    // An answer too short to check keeps the group possible.
    if (r[1] <= 7 || r[2] !== 0xa0) {
      maybe.push(p.group);
      continue;
    }
    const f = p.first;
    if (!(r[f + 1] | r[f + 2] | r[f + 3])) continue;
    const got =
      hex2(r[f])[1] + hex2(r[f + 1]) + hex2(r[f + 2]) + hex2(r[f + 3]);
    if (got === want) return p.group;
  }
  if (maybe.length === 1) return maybe[0];
  if (!maybe.length && (di === 0x30 || di === 0x40)) return 0x20;
  return SCANNER_LCM_UNKNOWN;
}

/**
 * The light module's EEPROM plan; PA Soft cable only. The range
 * is filled in by scannerLcmResolve before the first read.
 * @param {number[]|null} raw - ident answer
 * @returns {{base: number, size: number, variant: number|null, lcm: true,
 *   hw: number, sw: number, ci: number, di: number, part: string}|null} null
 *   without an ident
 */
function scannerLcmPlan(raw) {
  const id = scannerParseDs2Ident(raw);
  if (!id) return null;
  return {
    base: 0,
    size: 0,
    variant: null,
    lcm: true,
    hw: parseInt(id.hw, 16),
    sw: parseInt(id.sw, 16),
    ci: parseInt(id.ci, 16),
    di: parseInt(id.di, 16),
    part: id.part,
  };
}

/**
 * Probe the unit and set the plan's variant and range.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {NonNullable<ReturnType<typeof scannerLcmPlan>>} plan
 * @returns {Promise<void>}
 */
async function scannerLcmResolve(link, m, plan) {
  if (plan.variant != null) return;
  const group = await scannerLcmGroup(link, m, plan.part, plan.di);
  const v = scannerLcmVariant(plan.hw, plan.sw, group);
  const r =
    v == null ? null : SCANNER_LCM_RANGES.find((x) => v >= x.from && v <= x.to);
  if (!r) {
    const hex = (n) =>
      Number.isNaN(n) ? '?' : n.toString(16).toUpperCase().padStart(2, '0');
    throw new Error(
      `BMWeb does not know this ${m.name} variant (HW ${hex(plan.hw)}, SW ${hex(plan.sw)})`
    );
  }
  plan.variant = v;
  plan.base = r.base;
  plan.size = r.size;
}

/** Whether BMWeb can read and write this unit's EEPROM. */
const scannerEepromCan = (m) => !!SCANNER_EEPROM[m.name] || m.name === 'LCM';

/**
 * The EEPROM range and commands for a unit.
 * @param {ScannerModule} m
 * @param {number|null} variant - null to take it from `raw`
 * @param {number[]|null} raw - ident answer
 * @returns {{base: number, size: number, variant: number|null,
 *   readWord: number, writeWord: number, ds2: boolean, byteWrite: boolean}|null}
 */
function scannerEepromPlan(m, variant, raw) {
  if (m.name === 'LCM') return scannerLcmPlan(raw);
  const t = SCANNER_EEPROM[m.name];
  if (!t) return null;
  if (variant == null && m.name === 'ZKE') variant = scannerZkeVariant(raw);
  let r = variant != null ? t[variant] : null;
  if (!r)
    r =
      raw && raw.length > 14 && raw[14] < 0x30
        ? { base: 0x0d00, size: 0x300 }
        : { base: 0x3000, size: 0x400 };
  return {
    ...r,
    variant,
    readWord: variant === 9 ? 0x514c : variant === 8 ? 0x4733 : 0x8ed3,
    writeWord: variant === 8 || variant === 9 ? 0xa394 : 0x5348,
    // Plain DS2 telegrams are known only for variant 9.
    ds2: variant === 9,
    byteWrite: variant === 8 || variant === 9,
  };
}

/**
 * A scanner link, plus `word` for PA Soft cable commands.
 * @typedef {ScannerLink & {word?: (w: number, addr: number,
 *   payload: number[]) => Promise<number[]|null>}} ScannerEepromLink
 */

/**
 * How many data bytes a DS2 answer really carries: address, length, status
 * and checksum taken off.
 * @param {number[]} r
 * @returns {number}
 */
const scannerDataBytes = (r) => Math.min(r[1], r.length) - 4;

/**
 * The error for a cancel; `at` is the offset reached.
 * @param {number} at
 * @param {number} [refused] - bytes or blocks a write had refused so far
 * @returns {Error & {stopped: boolean, at: number, refused: number}}
 */
function scannerStopped(at, refused = 0) {
  return Object.assign(new Error('stopped'), { stopped: true, at, refused });
}

/**
 * The error for a write that broke off at offset `at`, whose own byte may
 * or may not be written.
 * @param {ScannerModule} m
 * @param {number} at
 * @param {number} refused - bytes or blocks refused so far
 * @param {any} [cause] - the cable's error, none for silence
 * @returns {Error & {broke: boolean, at: number, refused: number}}
 */
function scannerBroke(m, at, refused, cause) {
  const why = (cause && cause.message) || `Connection error with ${m.name}`;
  return Object.assign(new Error(why), { broke: true, at, refused });
}

/**
 * Send one write; silence or a cable error ends the whole write.
 * @param {ScannerModule} m
 * @param {number} at - offset written
 * @param {number} refused - bytes or blocks refused so far
 * @param {() => Promise<number[]|null>} send
 * @returns {Promise<number[]>} the answer
 */
async function scannerWriteStep(m, at, refused, send) {
  let r;
  try {
    r = await send();
  } catch (e) {
    throw scannerBroke(m, at, refused, e);
  }
  if (!r || !r.length) throw scannerBroke(m, at, refused);
  return r;
}

/**
 * Read back what was written; `unread` marks an error here, after the write.
 * @template T
 * @param {() => Promise<T>} read
 * @returns {Promise<T>}
 */
async function scannerReadBack(read) {
  try {
    return await read();
  } catch (e) {
    throw Object.assign(new Error((e && e.message) || String(e)), {
      unread: true,
    });
  }
}

/**
 * Identify the unit again and compare with the scan; throws unless it is
 * the same one.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {number[]|null} raw - ident answer of the scan
 * @returns {Promise<void>}
 */
async function scannerEepromSameUnit(link, m, raw) {
  // status and data, without the checksum
  const part = (r) => Array.from(r.slice(2, r[1] - 1)).join(' ');
  let r = null;
  let why = '';
  try {
    r = await link.ds2(m.address, [0x00]);
  } catch (e) {
    why = ` (${(e && e.message) || e})`;
  }
  if (!r || !r.length)
    throw new Error(
      `${m.name} did not answer the identification${why}. Nothing was written.`
    );
  if (!raw || r[2] !== 0xa0 || part(r) !== part(raw))
    throw new Error(
      `This is not the ${m.name} that was scanned. Nothing was written. Scan the car again.`
    );
}

/**
 * Read the range.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {ReturnType<typeof scannerEepromPlan>} plan
 * @param {(address: number) => void} [progress]
 * @param {() => boolean} [cancelled]
 * @param {{incomplete?: boolean}} [report] - set when parts could not be read
 * @returns {Promise<Uint8Array>}
 */
async function scannerEepromRead(link, m, plan, progress, cancelled, report) {
  if (plan.lcm)
    return scannerLcmRead(link, m, plan, progress, cancelled, report);
  const out = new Uint8Array(plan.size);
  for (let at = 0; at < plan.size; at += 0x10) {
    if (cancelled && cancelled()) throw scannerStopped(at);
    const a = plan.base + at;
    const hi = (a >> 8) & 0xff;
    const lo = a & 0xff;
    if (progress) progress(a);
    let r;
    if (plan.ds2) r = await link.ds2(m.address, [0x06, 0x10, hi, lo, 0x00]);
    else if (link.word)
      r = await link.word(
        plan.readWord,
        m.address,
        plan.variant === 8 ? [hi, lo] : [0, 0, 0, hi, lo, 0x10]
      );
    else
      throw new Error(
        `this ${m.name} variant is read with a command only the PA Soft cable knows`
      );
    if (!r || r[2] !== 0xa0)
      throw new Error(
        `${m.name} refused the read at ${a.toString(16).toUpperCase()}`
      );
    const want = Math.min(0x10, plan.size - at);
    if (scannerDataBytes(r) < want)
      throw new Error(
        `${m.name} answered the read at ${a.toString(16).toUpperCase()} with too few bytes`
      );
    out.set(r.slice(3, 3 + want), at);
  }
  return out;
}

/**
 * Read the light module's range, 32 bytes a block. A unit that refuses the
 * first block gets its start rebuilt from identification and coding reads.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {NonNullable<ReturnType<typeof scannerLcmPlan>>} plan
 * @param {(address: number) => void} [progress]
 * @param {() => boolean} [cancelled]
 * @param {{incomplete?: boolean}} [report] - set when parts could not be read
 * @returns {Promise<Uint8Array>} unread bytes are B1
 */
async function scannerLcmRead(link, m, plan, progress, cancelled, report) {
  if (!link.word)
    throw new Error(
      `the ${m.name} EEPROM is read with a command only the PA Soft cable knows`
    );
  await scannerLcmResolve(link, m, plan);
  const BLOCK = 0x20;
  const READ = 0x4763;
  const v = plan.variant;
  const group20 = v >= 0x20 && v <= 0x2f;
  const group30 = v === 0x30 || v === 0x31;
  const out = new Uint8Array(plan.size).fill(0xb1);
  let complete = true;
  const ok = (r) => r[2] === 0xa0;
  const word = async (w, payload) => {
    const r = await link.word(w, m.address, payload);
    if (!r) throw new Error(`Connection error with ${m.name}`);
    return r;
  };
  const block = async (hi, lo, at) => {
    const r = await word(READ, [hi, lo & 0xff]);
    if (r[1] !== 0x24 || !ok(r) || scannerDataBytes(r) < BLOCK) return false;
    out.set(r.slice(3, 3 + Math.min(BLOCK, plan.size - at)), at);
    return true;
  };
  for (let a = plan.base; a < plan.base + plan.size; a += BLOCK) {
    if (cancelled && cancelled()) throw scannerStopped(a - plan.base);
    if (progress) progress(a);
    const hi = (a >> 8) & 0xff;
    const lo = a & 0xff;
    if (await block(hi, lo, a - plan.base)) continue;
    if (a !== plan.base) {
      complete = false;
      continue;
    }
    // First block refused: identification, coding, then the rest of it.
    let at = 0;
    const put = (r, from, count) => {
      for (let i = 0; i < count; i++) out[at++] = r[from + i];
    };
    if (group20) out[at++] = 0xff;
    const id = await word(0x46f1, []);
    const short =
      v === 0x24 ||
      (v >= 0x2c && v <= 0x2f) ||
      (plan.di === 0x30 && [0x35, 0x36, 0x37, 0x05].includes(plan.ci)) ||
      plan.di === 0x40;
    if (!ok(id) || scannerDataBytes(id) < 12) {
      at += 12;
      complete = false;
    } else if (short) {
      put(id, 8, 2);
      put(id, 14, 1);
      put(id, 3, 5);
      put(id, 10, 4);
    } else put(id, 3, Math.max(0, id[1] - 5));
    const coding = await word(0xa370, []);
    if (ok(coding)) put(coding, 4, Math.max(0, coding[1] - 5));
    else {
      at += 13;
      complete = true;
    }
    if (group20) {
      const more = await word(0xc6c9, []);
      if (ok(more)) put(more, 3, Math.max(0, more[1] - 4));
      else {
        at += 10;
        complete = true;
      }
    }
    if (group30) out.fill(0xff, 0x19, 0x19 + 13);
    const rest = group20 ? 0x24 : group30 ? 0x26 : 0x19;
    await block(hi, lo + rest, rest);
    if (group20 || group30) a += BLOCK;
  }
  if (report) report.incomplete = !complete;
  return out;
}

/**
 * Write the light module's changed bytes, one command a byte, then read
 * back. Bytes the unit protects are left to it: this does not unlock them.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {NonNullable<ReturnType<typeof scannerLcmPlan>>} plan - resolved
 * @param {Uint8Array} data - exactly plan.size bytes
 * @param {(address: number, verifying: boolean) => void} [progress]
 * @param {() => boolean} [cancelled] - stops the write, not the reads
 * @returns {Promise<{refused: number[], differ: number[], back: Uint8Array,
 *   identical: boolean}>}
 */
async function scannerLcmWrite(link, m, plan, data, progress, cancelled) {
  if (!link.word)
    throw new Error(
      `the ${m.name} EEPROM is written with a command only the PA Soft cable knows`
    );
  const WRITE = 0xa394;
  const v = plan.variant;
  const group20 = v >= 0x20 && v <= 0x2f;
  const group30 = v === 0x30 || v === 0x31;
  const reading = progress && ((a) => progress(a, true));
  const now = await scannerLcmRead(link, m, plan, reading);
  const refused = [];
  let changed = false;
  for (let at = 0; at < plan.size; at++) {
    if (data[at] === now[at]) continue;
    changed = true;
    // Never written: the first byte in one group, 13 bytes in another.
    if (group20 && at === 0) continue;
    if (group30 && at >= 0x19 && at <= 0x25) continue;
    if (cancelled && cancelled()) throw scannerStopped(at, refused.length);
    const a = plan.base + at;
    if (progress) progress(a, false);
    const r = await scannerWriteStep(m, at, refused.length, () =>
      link.word(WRITE, m.address, [(a >> 8) & 0xff, a & 0xff, data[at]])
    );
    if (r[2] !== 0xa0) refused.push(at);
  }
  if (!changed) return { refused, differ: [], back: now, identical: true };
  // Never cancel the read back.
  const back = await scannerReadBack(() =>
    scannerLcmRead(link, m, plan, reading)
  );
  const differ = [];
  for (let i = 0; i < plan.size; i++) if (back[i] !== data[i]) differ.push(i);
  return { refused, differ, back, identical: false };
}

/**
 * Write the whole range from `data`, then read it back. Throws with `at`
 * when it is stopped (`stopped`) or the unit falls silent (`broke`), and
 * with `unread` when only the read back failed.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {ReturnType<typeof scannerEepromPlan>} plan
 * @param {Uint8Array} data - exactly plan.size bytes
 * @param {(address: number, verifying: boolean) => void} [progress]
 * @param {() => boolean} [cancelled] - stops the write, not the read back
 * @returns {Promise<{refused: number[], differ: number[]}>} offsets refused,
 *   and offsets that read back different
 */
async function scannerEepromWrite(link, m, plan, data, progress, cancelled) {
  if (plan.lcm && plan.variant == null)
    throw new Error('EEPROM must be read or loaded at first');
  if (data.length !== plan.size)
    throw new Error(
      `the editor holds ${data.length} bytes; ${m.name} EEPROM is ${plan.size}`
    );
  if (plan.lcm)
    return scannerLcmWrite(link, m, plan, data, progress, cancelled);
  if (!plan.ds2 && !link.word)
    throw new Error(
      `this ${m.name} variant is written with a command only the PA Soft cable knows`
    );
  const refused = [];
  const step = plan.byteWrite ? 1 : 0x10;
  for (let at = 0; at < plan.size; at += step) {
    if (cancelled && cancelled()) throw scannerStopped(at, refused.length);
    const a = plan.base + at;
    const hi = (a >> 8) & 0xff;
    const lo = a & 0xff;
    if (progress) progress(a, false);
    let r = null;
    for (let tries = 0; tries < 2; tries++) {
      r = await scannerWriteStep(m, at, refused.length, () => {
        if (plan.ds2) return link.ds2(m.address, [0x07, hi, lo, data[at]]);
        return link.word(
          plan.writeWord,
          m.address,
          plan.byteWrite
            ? [hi, lo, data[at]]
            : [hi, lo, 0x10, ...data.slice(at, at + 0x10)]
        );
      });
      // A1 is busy: retry once.
      if (r[2] === 0xa1 && tries === 0) {
        await link.sleep(1300);
        continue;
      }
      break;
    }
    if (r[2] !== 0xa0) refused.push(at);
  }
  // Never cancel the read back.
  const back = await scannerReadBack(() =>
    scannerEepromRead(link, m, plan, progress && ((a) => progress(a, true)))
  );
  const differ = [];
  for (let i = 0; i < plan.size; i++) if (back[i] !== data[i]) differ.push(i);
  return { refused, differ, back };
}

/**
 * Find text as bytes: hex pairs, else the characters.
 * @param {string} q
 * @returns {number[]}
 */
function scannerHexQuery(q) {
  const hex = String(q || '').replace(/\s+/g, '');
  if (/^([0-9a-fA-F]{2})+$/.test(hex))
    return hex.match(/../g).map((x) => parseInt(x, 16));
  return Array.from(String(q || ''), (c) => c.charCodeAt(0) & 0xff);
}

/**
 * The first offset of `pat` in `data` at or after `from`.
 * @param {Uint8Array} data
 * @param {number[]} pat
 * @param {number} [from]
 * @returns {number} -1 if absent
 */
function scannerHexFind(data, pat, from = 0) {
  if (!pat.length) return -1;
  for (let i = Math.max(0, from); i + pat.length <= data.length; i++) {
    let k = 0;
    while (k < pat.length && data[i + k] === pat[k]) k++;
    if (k === pat.length) return i;
  }
  return -1;
}

/** Editor row height, px; matches .scn-hex-row. */
const SCANNER_HEX_ROW = 17;

/**
 * The hex editor: type two hex digits to change a byte, Shift selects,
 * Backspace/Delete set to FF. Draws only visible rows.
 * @param {HTMLElement} host
 * @param {(text: string) => void} status
 * @returns {{set: (data: Uint8Array, base: number, name: string) => void,
 *   get: () => Uint8Array|null, name: () => string, dirty: () => boolean,
 *   saved: () => void, find: (q: string, next?: boolean) => boolean}}
 */
function scannerHexEditor(host, status) {
  let data = null;
  let base = 0;
  let name = '';
  let cursor = -1;
  let anchor = -1;
  let found = -1;
  let typed = '';
  let dirty = false;
  host.innerHTML = '';
  const view = document.createElement('div');
  view.className = 'scn-hex';
  view.tabIndex = 0;
  const sizer = document.createElement('div');
  sizer.className = 'scn-hex-sizer';
  const rowsEl = document.createElement('div');
  rowsEl.className = 'scn-hex-rows';
  sizer.appendChild(rowsEl);
  view.appendChild(sizer);
  host.appendChild(view);
  const h2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');
  const ch = (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.');
  const off = (i) => (base + i).toString(16).toUpperCase().padStart(6, '0');
  const range = () => {
    const a = anchor < 0 ? cursor : anchor;
    return [Math.min(a, cursor), Math.max(a, cursor)];
  };
  const paint = () => {
    if (!data) {
      sizer.style.height = '0';
      rowsEl.innerHTML = '';
      return;
    }
    const total = Math.ceil(data.length / 16);
    sizer.style.height = `${total * SCANNER_HEX_ROW}px`;
    const first = Math.max(0, Math.floor(view.scrollTop / SCANNER_HEX_ROW) - 4);
    const shown = Math.ceil((view.clientHeight || 420) / SCANNER_HEX_ROW) + 8;
    const last = Math.min(total, first + shown);
    const [lo, hi] = cursor >= 0 ? range() : [-1, -1];
    const rows = [];
    for (let r = first; r < last; r++) {
      const at = r * 16;
      let hex = '';
      let txt = '';
      for (let i = at; i < Math.min(at + 16, data.length); i++) {
        const cls =
          i === cursor
            ? ' class="scn-hex-cur"'
            : i >= lo && i <= hi
              ? ' class="scn-hex-sel"'
              : '';
        hex += `<span data-i="${i}"${cls}>${h2(data[i])}</span>`;
        txt += `<span data-i="${i}"${cls}>${esc(ch(data[i]))}</span>`;
      }
      rows.push(
        `<div class="scn-hex-row"><span class="scn-hex-off">${off(at)}</span><span class="scn-hex-b">${hex}</span><span class="scn-hex-t">${txt}</span></div>`
      );
    }
    rowsEl.style.transform = `translateY(${first * SCANNER_HEX_ROW}px)`;
    rowsEl.innerHTML = rows.join('');
  };
  const show = () => {
    if (cursor < 0) return;
    const [lo, hi] = range();
    status(lo === hi ? off(cursor) : `${off(lo)}-${off(hi)}`);
  };
  /** Scroll so the cursor's row is in view, then draw. */
  const reveal = (center) => {
    if (cursor >= 0) {
      const top = Math.floor(cursor / 16) * SCANNER_HEX_ROW;
      const h = view.clientHeight || 420;
      if (center) view.scrollTop = Math.max(0, top - h / 2);
      else if (top < view.scrollTop) view.scrollTop = top;
      else if (top + SCANNER_HEX_ROW > view.scrollTop + h)
        view.scrollTop = top + SCANNER_HEX_ROW - h;
    }
    paint();
    show();
  };
  view.onscroll = paint;
  view.onclick = (e) => {
    const t = e.target.closest('[data-i]');
    if (!t) return;
    const i = Number(t.dataset.i);
    if (e.shiftKey && cursor >= 0) {
      if (anchor < 0) anchor = cursor;
    } else anchor = -1;
    cursor = i;
    typed = '';
    paint();
    show();
    view.focus();
  };
  view.onkeydown = (e) => {
    // Keep keys such as Backspace away from the app.
    if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation();
    if (!data || cursor < 0) return;
    const page =
      Math.max(
        1,
        Math.floor((view.clientHeight || 420) / SCANNER_HEX_ROW) - 1
      ) * 16;
    const move = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -16,
      ArrowDown: 16,
      PageUp: -page,
      PageDown: page,
    };
    if (move[e.key] != null) {
      if (e.shiftKey) {
        if (anchor < 0) anchor = cursor;
      } else anchor = -1;
      cursor = Math.max(0, Math.min(data.length - 1, cursor + move[e.key]));
      typed = '';
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      const [lo, hi] = range();
      data.fill(0xff, lo, hi + 1);
      dirty = true;
      typed = '';
    } else if (/^[0-9a-fA-F]$/.test(e.key)) {
      anchor = -1;
      typed += e.key;
      if (typed.length === 2) {
        data[cursor] = parseInt(typed, 16);
        dirty = true;
        typed = '';
        if (cursor < data.length - 1) cursor++;
      }
    } else return;
    e.preventDefault();
    reveal(false);
  };
  return {
    set(d, b, n) {
      data = d;
      base = b;
      name = n;
      cursor = -1;
      anchor = -1;
      found = -1;
      dirty = false;
      view.scrollTop = 0;
      paint();
      status(n);
    },
    get: () => data,
    name: () => name,
    dirty: () => dirty,
    saved() {
      dirty = false;
    },
    find(q, next = false) {
      if (!data || !q) return false;
      const pat = scannerHexQuery(q);
      const i = scannerHexFind(data, pat, next ? found + 1 : 0);
      if (i < 0) return false;
      found = i;
      cursor = i;
      anchor = pat.length > 1 ? i + pat.length - 1 : -1;
      reveal(true);
      return true;
    },
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SCANNER_EEPROM,
    scannerZkeVariant,
    scannerLcmVariant,
    scannerLcmGroup,
    scannerEepromCan,
    scannerEepromPlan,
    scannerEepromRead,
    scannerEepromSameUnit,
    scannerEepromWrite,
    scannerHexQuery,
    scannerHexFind,
  };
}
