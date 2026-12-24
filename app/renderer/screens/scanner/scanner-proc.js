/**
 * @file Scanner fault-count and clear procedures, and the links that carry
 * them over the K+DCAN cable or the PA Soft cable.
 */

/* exported SCANNER_KWP_ADDRESS, SCANNER_COMM, SCANNER_CLEAR_WORD, SCANNER_COUNT_WORD, scannerCountWords, scannerKwpAddress, scannerReadCounts, scannerClearProc, scannerClearWords, scannerSendWord, scannerWordTelegram, scannerProcLink, scannerPasoftWord, scannerPasoftLink */

/** KWP2000 addresses that differ from the module's DS2 address. */
const SCANNER_KWP_ADDRESS = {
  EGS: 0x18,
  ABS: 0x29,
  GR2: 0x02,
  SHD: 0x44,
  EKP: 0x17,
};

/**
 * @param {ScannerModule} m
 * @returns {number} KWP2000 address
 */
const scannerKwpAddress = (m) =>
  SCANNER_KWP_ADDRESS[m.name] != null ? SCANNER_KWP_ADDRESS[m.name] : m.address;

/** Modules with shadow memory. */
const SCANNER_SHADOW = ['SRS', 'ZKE', 'TEL', 'SZM'];

/** Wait before resending once after a busy answer. */
const SCANNER_BUSY_MS = 1200;

/**
 * A link the procedures send through.
 * @typedef {object} ScannerLink
 * @property {(addr: number, payload: number[]) => Promise<number[]>} ds2 -
 *   one DS2 telegram; resolves to the whole answer frame
 * @property {(addr: number, payload: number[]) => Promise<number[]>} kwp -
 *   one KWP2000* telegram; resolves to the answer frame
 * @property {(ms: number) => Promise<void>} sleep
 */

/**
 * Send a DS2 telegram, resending once after a busy (A1) answer.
 * @param {ScannerLink} link
 * @param {number} addr
 * @param {number[]} payload
 * @returns {Promise<number[]|null>} null on silence
 */
async function ds2Busy(link, addr, payload) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = await link.ds2(addr, payload);
    } catch (e) {
      return null;
    }
    if (r && r[2] === 0xa1 && attempt === 0) {
      await link.sleep(SCANNER_BUSY_MS);
      continue;
    }
    return r;
  }
  return null;
}

/**
 * Send a KWP2000 telegram, resending once after a busy (7F xx 21/23) answer.
 * @param {ScannerLink} link
 * @param {number} addr
 * @param {number[]} payload
 * @returns {Promise<number[]|null>}
 */
async function kwpBusy(link, addr, payload) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = await link.kwp(addr, payload);
    } catch (e) {
      return null;
    }
    if (
      r &&
      r[4] === 0x7f &&
      (r[6] === 0x21 || r[6] === 0x23) &&
      attempt === 0
    ) {
      await link.sleep(SCANNER_BUSY_MS);
      continue;
    }
    return r;
  }
  return null;
}

/** PA Soft command words the fault counts are read with. */
const SCANNER_COUNT_WORD = {
  modeOne: 0x66e1,
  ident: 0x46f1,
  count: 0xe350,
  block: 0xc731,
  shadow: 0x9e56,
  shadowBlock: 0xc6c3,
  kwpCount: 0xc358,
  kwpCountOld: 0x20d4,
  kwpShadow: 0x209c,
};

/** Units the reference program reads no fault count from. */
function scannerNoCount(m, unit) {
  const a = unit.alg || 0;
  return (
    (m.name === 'MFL' && a !== 1) ||
    (m.name === 'TEL' && a === 1) ||
    (m.name === 'VMGP' && unit.di !== 1) ||
    ['RCC', 'VTC1', 'VTC2', 'RIP'].includes(m.name)
  );
}

/** Whether a DS2 unit's shadow memory is read without a 14 probe first. */
function scannerShadowDirect(name, a) {
  return (
    [
      'ZKE',
      'DME',
      'CVM',
      'AHL',
      'EKP',
      'ELV',
      'SPMFT',
      'SPMBT',
      'SZM',
      'TOENS',
      'LRA',
    ].includes(name) ||
    (name === 'SHD' && a !== 1 && a !== 2) ||
    (name === 'LCM' && a !== 1) ||
    (name === 'SRS' && [7, 8, 9].includes(a)) ||
    (name === 'VID' && a !== 3) ||
    (name === 'NAV' && a !== 1) ||
    (name === 'EWS' && a === 4) ||
    (name === 'EGS' && a === 0x1d)
  );
}

/** Units (and algorithms) with no shadow memory. */
const SCANNER_NO_SHADOW = {
  EWS: true,
  IKE: true,
  PDC: true,
  SES: true,
  AIC: true,
  MFL: true,
  CCM: true,
  FBZV: true,
  HKM: true,
  EML: true,
  MID: true,
  SBBF: true,
  XENL: true,
  XENR: true,
  FID: true,
  EGS: [10, 0x14, 0x15, 0x16, 0xc, 0xe, 1],
  ABS: [2, 10, 6, 9, 7, 0x16, 0x11],
  SRS: [1, 3, 4, 5, 6],
  LCM: [1],
  LEW: [1, 3],
  GR2: [1, 3],
  'A/C': [0x11, 5, 6, 7, 8, 10, 0x13, 0xb, 0xc, 0xd, 0xe],
  TEL: [4, 8],
  RAD: [1],
  DSP: [1, 6, 3],
  BMBT: [4, 2],
  STH: [1],
  EHC: [1, 4],
  RDC: [1],
  SHD: [1, 2],
  SMF: [2, 3, 8, 9],
};

/** KWP2000 units whose second fault memory is not read. */
function scannerNoKwpShadow(name, a) {
  return (
    name === 'VTG' ||
    (name === 'DME' && [0x2b, 0x2c, 0x33, 0x44].includes(a)) ||
    (name === 'EGS' && a === 0xb) ||
    (name === 'ABS' && (a === 0x13 || a === 0x1a))
  );
}

/**
 * Read the fault and shadow-memory counts with the reference program's
 * procedure for the unit and its algorithm.
 * @param {(word: number, payload?: number[], mode?: number) => Promise<number[]|null>} send
 * @param {ScannerModule} m
 * @param {{kwp: boolean, alg?: number, flags?: number, di?: number, addr?: number}} unit -
 *   `flags` are the unit's flags (default the table's); `di` its diagnostic
 *   index; `addr` the address that answered
 * @param {() => Promise<void>} [unlock] - the airbag unit's access
 * @returns {Promise<{errors: number, shadow: number, flags: number, lists: number[][]}>}
 *   counts as the program keeps them: -1 not read, -2 no answer, -3 none on
 *   this unit; `lists` are the fault lists it would read next, [kind, count]
 */
async function scannerCountWords(send, m, unit, unlock) {
  const W = SCANNER_COUNT_WORD;
  const name = m.name;
  const a = unit.alg || 0;
  let flags = unit.flags != null ? unit.flags : m.flags || 0;
  const lists = [];
  let buf = [];
  const b = (i) => buf[i] || 0;
  const ask = async (word, payload = [], mode = 2) => {
    const r = await send(word, payload, mode);
    buf = r ? Array.from(r) : [];
    return !!r;
  };
  const ok = async (word, payload) =>
    (await ask(word, payload)) && b(2) === 0xa0;
  const clamp3 = () => {
    if (b(3) > 0xf) buf[3] = 0xf;
  };
  const out = (errors, shadow) => ({ errors, shadow, flags, lists });
  let errors = -1;
  let shadow = -2;

  if (scannerNoCount(m, unit)) return out(-3, -3);

  if (flags & SCANNER_MODE_ONE) {
    // The answer is checked against the cable's own request echo, which only
    // the PA Soft cable sees; the count stays unknown.
    const addr = unit.addr != null ? unit.addr : m.address;
    await ask(W.modeOne, [0x00, 0x05, 0x07, addr ^ 2], 1);
    return out(-2, -2);
  }

  if (flags & 0x40) {
    let current = false;
    if (name === 'DME' && [0x1f, 0x20, 0x21, 6].includes(a)) {
      if (!(await ask(W.kwpCountOld, [], 3)) || b(4) !== 0x58) errors = -2;
    } else {
      current = (await ask(W.kwpCount, [], 3)) && b(4) === 0x58;
      if (!current && (!(await ask(W.kwpCountOld, [], 3)) || b(4) !== 0x58))
        errors = -2;
    }
    if (b(4) === 0x58) {
      const at = flags & 0x80 && current ? 6 : 5;
      if (flags & 0x80) errors = -2;
      if (!(flags & 0x80) || name === 'DME' || name === 'DME2') {
        if (b(at) > 0xf) buf[at] = 0xf;
        if (b(3) >= at - 3) errors = b(at);
      }
    }
    if (errors > 0) lists.push([0, errors]);
    if (!scannerNoKwpShadow(name, a)) {
      if ((await ask(W.kwpShadow, [], 3)) && b(4) === 0x62) {
        if (b(5) === 0x20 && b(6) === 0 && (b(3) - 4) % 3 === 0) {
          if (b(7) > 0xf) buf[7] = 0xf;
          if (b(3) > 3) shadow = b(7);
        } else {
          if (b(5) > 0xf) buf[5] = 0xf;
          if (b(3) > 1) shadow = b(5);
        }
      }
      if (shadow > 0) lists.push([1, shadow]);
    }
    return out(errors, shadow);
  }

  await ask(W.ident);

  // Fault count.
  count: {
    if (name === 'ZKE' && a === 1) {
      errors = 0;
      for (let blk = 0; blk < 3; blk++) {
        if (!(await ok(W.block, [blk]))) continue;
        for (let k = 0; k < 8; k++) if (b(3 + 3 * k) !== 0xff) errors++;
      }
      if (errors > 0xf) errors = 0xf;
      break count;
    }
    let status = false;
    if (
      ['SHD', 'MID', 'FID', 'LRA', 'HKM', 'SEC', 'FBZV', 'AIC'].includes(
        name
      ) ||
      (name === 'TEL' && a === 4)
    )
      status = await ok(W.count);
    if (!status) {
      let first = ['ABS', 'GR2', 'MID', 'PDC', 'RAD', 'JBIT'].includes(name)
        ? 1
        : 0;
      if (name === 'A/C' && a === 0xf) first = 0xff;
      status =
        (await ok(W.block, [first])) ||
        (await ok(W.block, [first === 0 ? 1 : 0])) ||
        (await ok(W.count));
      if (!status) {
        errors = -2;
        buf[2] = 0xb0;
        break count;
      }
    }
    if (name === 'A/C' && a === 0xf) {
      errors = Math.min(b(4), 0xf);
      const codes = [];
      for (let i = 1; i <= errors; i++) codes.push(b(4 + i));
      for (const c of codes) await ask(W.block, [c]);
      break count;
    }
    if (name === 'JBIT') {
      errors = 0;
      for (let i = 0; i < 4; i++)
        if (b(4 + i) !== 0 && b(4 + i) !== 0xff) errors++;
      break count;
    }
    if (name === 'NAJ') {
      errors = 0;
      let bits = (b(3) << 8) + b(4);
      for (let i = 1; i < 12; i++, bits >>= 1) if (bits & 1) errors++;
      break count;
    }
    if (name === 'LRA') {
      errors = Math.min(b(3), 0xf);
      break count;
    }
    if (name === 'EHC') {
      errors = Math.min(b(3), 0xf);
      if (a === 1 && errors > 0 && (await ok(W.block, [3])))
        errors = Math.min(b(3), 0xf);
      if (a === 2) {
        errors = 0;
        for (let blk = 1; blk < 5; blk++) {
          if (!(await ok(W.block, [blk]))) continue;
          if (b(3) === 0 || b(3) > 3) break;
          errors += b(3);
        }
      }
      if (a === 4 && errors > 0)
        for (let i = 1; i <= errors; i++) await ask(W.block, [i]);
      break count;
    }
    if (name === 'LCM') {
      let last = 4;
      if (a === 7 || a === 8) last = 3;
      if (a === 9) last = 9;
      for (let blk = 1; blk <= last; blk++) {
        if (!(await ok(W.block, [blk]))) continue;
        errors = errors < 0 ? b(3) : errors + b(3);
      }
      if (errors > 0xf) errors = 0xf;
      break count;
    }
    if (name === 'AHL') {
      clamp3();
      errors = b(1) > 4 ? b(3) : -2;
      break count;
    }
    if (name === 'ABS') {
      if ((b(1) - 5) % 5 !== 0) {
        flags |= 0x80;
        errors = 0;
        const n = b(1) > 6 ? Math.trunc((b(1) - 4) / 3) : 0;
        for (let k = 0; k < n; k++) if (b(3 + 3 * k) !== 0) errors++;
      } else {
        clamp3();
        if (b(1) > 4) errors = b(3);
      }
    }
    if (name === 'AIC') {
      errors = 0;
      if (a === 1) {
        if (b(3) > 0) errors = 1;
      } else if (b(4) & 0xf0) errors = 1;
    }
    if (name === 'RAD') {
      errors = 0;
      if (b(3) > 0) errors = Math.trunc((b(1) - 5) / 2);
    }
    if (errors === -1) {
      clamp3();
      if (b(1) > 4) errors = b(3);
    }
    if (errors > 0) lists.push([0, errors]);
  }

  // Shadow memory; other units are probed with 14 first.
  shadow = -2;
  if (!scannerShadowDirect(name, a)) {
    const no = SCANNER_NO_SHADOW[name];
    if (no === true || (Array.isArray(no) && no.includes(a)))
      return out(errors, shadow);
    if (!(await ok(W.shadow, [0])) && !(await ok(W.shadow, [1])))
      return out(errors, shadow);
  }
  if (name === 'SHD' && (await ok(W.shadowBlock))) {
    shadow = Math.min(b(3), 0xf);
    return out(errors, shadow);
  }
  if (name === 'LRA') {
    if ((await ok(W.shadowBlock)) && b(1) === 9) {
      shadow = 0;
      for (let i = 0; i < 4; i++)
        for (let bit = 0; bit < 8; bit++) if ((b(3 + i) >> bit) & 1) shadow++;
      if (shadow > 0xf) shadow = 0xf;
    }
    return out(errors, shadow);
  }
  if (name === 'LCM') {
    let blk = 5;
    let last = 12;
    if (a >= 2 && a <= 4) last = 10;
    if (a === 7 || a === 8) {
      blk = 4;
      last = 8;
    }
    if (a === 9) {
      blk = 10;
      last = 17;
    }
    for (; blk <= last; blk++) {
      if (!(await ok(W.block, [blk]))) continue;
      shadow = shadow < 0 ? b(3) : shadow + b(3);
    }
    if (shadow > 0xf) shadow = 0xf;
    return out(errors, shadow);
  }
  if (name === 'AHL') {
    for (let blk = 2; blk < 13; blk++) {
      if (!(await ok(W.block, [blk])) || b(1) <= 4) continue;
      shadow = shadow < 0 ? b(3) : shadow + b(3);
    }
    if (shadow > 0xf) shadow = 0xf;
    return out(errors, shadow);
  }
  if (name === 'ZKE' && a === 1) {
    shadow = 0;
    for (let blk = 3; blk < 5; blk++) {
      if (!(await ok(W.block, [blk]))) continue;
      for (let k = 0; k < 15; k++) if (b(3 + 2 * k) !== 0xff) shadow++;
    }
    if (shadow > 0xf) shadow = 0xf;
    return out(errors, shadow);
  }
  if (name === 'SRS' && [7, 8, 9].includes(a) && unlock) await unlock();
  if (!(await ok(W.shadow, [0]))) await ask(W.shadow, [1]);
  if (b(2) === 0xa0) {
    if (name === 'SPMFT' || name === 'SPMBT') {
      shadow = 0;
      for (let i = 0; i < 5; i++)
        if (b(3 + i) !== 0xff && b(3 + i) !== 0) shadow++;
      return out(errors, shadow);
    }
    clamp3();
    if (b(1) > 4) shadow = b(3);
  }
  if (shadow > 0) lists.push([1, shadow]);
  return out(errors, shadow);
}

/**
 * Read the fault and shadow-memory counts over a link.
 * @param {ScannerLink} link
 * @param {ScannerModule} m
 * @param {{kwp: boolean, raw: number[]|null, addr?: number, alg?: number, di?: number}} found -
 *   how it identified
 * @param {string[]} [sent] - what went out, appended
 * @returns {Promise<{errors: number|null, shadow: number|null, none?: boolean, flags?: number}>}
 *   null where not read; `none` when the unit keeps no count
 */
async function scannerReadCounts(link, m, found, sent) {
  const addr =
    found.addr != null
      ? found.addr
      : found.kwp
        ? scannerKwpAddress(m)
        : m.address;
  const send = (word, payload = [], mode = 2) =>
    scannerSendWord(link, addr, word, payload, mode, sent);
  const flags = (m.flags || 0) | (found.kwp ? 0x40 : 0);
  const unlock = async () => {
    if (pos(await send(0x44db)) && found.raw && found.raw.length > 14)
      await send(0xc751, found.raw.slice(11, 15));
  };
  const pos = (r) => !!r && r[2] === 0xa0;
  const c = await scannerCountWords(
    send,
    m,
    { kwp: !!found.kwp, alg: found.alg, flags, di: found.di, addr },
    unlock
  );
  const v = (n) => (n >= 0 ? n : null);
  const res = { errors: v(c.errors), shadow: v(c.shadow) };
  if (c.errors === -3) res.none = true;
  if (c.flags !== flags) res.flags = c.flags;
  return res;
}

/** Unit flag: asked in the PA Soft cable's mode 1 (SCANNER_FLAG.modeOne). */
const SCANNER_MODE_ONE = 0x400;

/** PA Soft command words the clear sends. */
const SCANNER_CLEAR_WORD = {
  modeOne: 0x9bc7,
  kwpAll: 0x41ac,
  kwpZero: 0xc370,
  kwpShadow: 0x6094,
  absPrepare: 0x7122,
  clearAll: 0xc6a3,
  ahlA: 0x8dc7,
  ahlB: 0x46b3,
  ahlC: 0xa351,
  ahlD: 0x8d67,
  clear: 0x1bcf,
  lcmBlock: 0xe390,
  ses: 0xa361,
  ident: 0x46f1,
  shd: 0x2494,
  engine: 0xe245,
  climate: 0x4ed1,
};

/**
 * The telegram a PA Soft command word stands for, where it is known.
 * @param {number} word
 * @param {number[]} payload
 * @returns {{kind: 'ds2'|'kwp', pl: number[]}|null}
 */
function scannerWordTelegram(word, payload = []) {
  const row = scannerWordRow(word);
  if (!row) return null;
  const pl = [];
  for (const x of row.bytes) {
    if (typeof x === 'number') pl.push(x);
    else if (x.rest) {
      if (!payload.length) return null;
      for (const b of payload) pl.push(b & 0xff);
    } else if (x.p < payload.length) pl.push(payload[x.p] & 0xff);
    // the cable would send stale bytes here: never guess them
    else return null;
  }
  return { kind: row.kind, pl };
}

/** Parsed SCANNER_WORD_TELEGRAM rows, by word. */
let scannerWordRows = null;

/**
 * One parsed row of the word table.
 * @param {number} word
 * @returns {{kind: 'ds2'|'kwp', bytes: Array<number|{p?: number, rest?: boolean}>, slots: number, whole: boolean}|null}
 */
function scannerWordRow(word) {
  if (!scannerWordRows) {
    const table =
      typeof SCANNER_WORD_TELEGRAM !== 'undefined'
        ? SCANNER_WORD_TELEGRAM
        : require('./scanner-words.js').SCANNER_WORD_TELEGRAM;
    scannerWordRows = new Map();
    for (const [w, text] of Object.entries(table)) {
      const [kind, ...rest] = text.split(' ');
      const bytes = rest.map((t) =>
        t === 'p*'
          ? { rest: true }
          : t[0] === 'p'
            ? { p: Number(t.slice(1)) }
            : parseInt(t, 16)
      );
      const slots = bytes.reduce(
        (n, x) => (x.p == null ? n : Math.max(n, x.p + 1)),
        0
      );
      const whole = bytes.some((x) => x.rest);
      scannerWordRows.set(Number(w), { kind, bytes, slots, whole });
    }
  }
  return scannerWordRows.get(word) || null;
}

/**
 * Send one PA Soft command word: as itself on the PA Soft cable, as its
 * telegram on K+DCAN. A word with no known telegram is skipped there.
 * @param {ScannerLink & {word?: Function}} link
 * @param {number} addr
 * @param {number} word
 * @param {number[]} [payload]
 * @param {number} [mode] - 1, 2 (DS2) or 3 (KWP2000)
 * @param {string[]} [sent] - what went out, appended
 * @returns {Promise<number[]|null>} null on silence or when skipped
 */
async function scannerSendWord(link, addr, word, payload = [], mode = 2, sent) {
  const hex = (a) => a.map((b) => b.toString(16).padStart(2, '0')).join(' ');
  const name = `word ${word.toString(16).padStart(4, '0')}`;
  if (link.word) {
    if (sent) sent.push(payload.length ? `${name} ${hex(payload)}` : name);
    try {
      return await link.word(word, addr, payload, mode);
    } catch (e) {
      return null;
    }
  }
  const t = scannerWordTelegram(word, payload);
  if (!t || (mode === 3) !== (t.kind === 'kwp')) {
    if (sent) sent.push(`${name}: no K+DCAN telegram, skipped`);
    return null;
  }
  if (sent) sent.push(hex(t.pl));
  return t.kind === 'kwp'
    ? kwpBusy(link, addr, t.pl)
    : ds2Busy(link, addr, t.pl);
}

/**
 * Clear one module's faults with the reference program's sequence for its
 * unit and algorithm, then wait for it to settle.
 * @param {(word: number, payload?: number[], mode?: number) => Promise<number[]|null>} send
 * @param {(ms: number) => Promise<void>} sleep
 * @param {ScannerModule} m
 * @param {{kwp: boolean, alg?: number, shadow?: number|null}} unit - `shadow`
 *   is the second fault memory's count, null when not read
 * @returns {Promise<boolean>} whether a clear was accepted
 */
async function scannerClearWords(send, sleep, m, unit) {
  const W = SCANNER_CLEAR_WORD;
  const name = m.name;
  const alg = unit.alg || 0;
  const pos = (r) => !!r && r[2] === 0xa0;
  let ok = false;
  const done = async () => {
    await sleep(2000);
    return ok;
  };
  if (m.flags & SCANNER_MODE_ONE) {
    await send(
      W.modeOne,
      [0x00, 0x05, 0x05, unit.addr != null ? unit.addr : m.address],
      1
    );
    return done();
  }
  if (unit.kwp) {
    let r = await send(W.kwpAll, [], 3);
    if (!r || r[4] === 0x7f) r = await send(W.kwpZero, [], 3);
    ok = !!r && r[4] === 0x54;
    if (unit.shadow != null && unit.shadow >= 0) {
      await send(W.kwpShadow, [], 3);
      await sleep(1000);
    }
    return done();
  }
  if (name === 'ABS' && [3, 10, 4, 11, 5, 17].includes(alg)) {
    await send(W.absPrepare);
    await sleep(500);
  }
  if (
    name === 'CVM' ||
    (name === 'EKP' && alg === 1) ||
    (name === 'ZKE' && (alg === 2 || alg === 8))
  ) {
    if (pos(await send(W.clearAll))) {
      ok = true;
      return done();
    }
  }
  if (name === 'AHL') {
    for (const w of [W.ahlA, W.ahlB, W.ahlC]) await send(w);
    ok = pos(await send(W.ahlD));
    return done();
  }
  if (name === 'ABS') {
    for (let i = 1; i < 5; i++) {
      const r = await send(W.clear);
      if (!r) break;
      ok = ok || pos(r);
      await sleep(500);
    }
  }
  if (name === 'LCM') {
    let n = 12;
    if (alg > 1 && alg < 5) n = 10;
    if (alg === 7 || alg === 8) n = 8;
    if (alg === 9) n = 17;
    for (let i = 1; i <= n; i++) {
      ok = pos(await send(W.lcmBlock, [i])) || ok;
      await sleep(300);
    }
    return done();
  }
  if (name === 'SES') {
    ok = pos(await send(W.ses));
    return done();
  }
  if (name === 'ZKE' && (alg === 8 || alg === 9)) {
    ok = pos(await send(W.clearAll));
    return done();
  }
  let r = await send(W.clear);
  let status = r ? r[2] : 0xb0;
  if (name === 'SRS') {
    for (let i = 0; i < 8 && status !== 0xa0; i++) {
      await send(W.ident);
      await sleep(50 * i);
      r = await send(W.clear);
      status = r ? r[2] : 0xb0;
      await sleep(50 * i);
    }
    await sleep(3000);
  } else if (status !== 0xa0) {
    await send(W.ahlA);
    await send(W.ahlB);
    if (pos(await send(W.clearAll))) ok = true;
  }
  if (status === 0xa0) ok = true;
  if (name === 'SHD' && alg === 3) await send(W.shd);
  if (name === 'DME' || name === 'EGS') {
    await send(W.engine);
    await sleep(3000);
  }
  if (name === 'A/C' || name === 'DSP') {
    await send(W.climate);
    await sleep(3000);
  }
  return done();
}

/**
 * Clear one module's faults over a link, recording what was sent.
 * @param {ScannerLink} link
 * @param {ScannerModule} m
 * @param {{kwp: boolean, raw: number[]|null, addr?: number, alg?: number, shadow?: number|null}} found -
 *   how it identified; `addr` is the address that answered
 * @returns {Promise<{sent: string[], ok: boolean}>} what was sent, and
 *   whether the clear was accepted
 */
async function scannerClearProc(link, m, found) {
  const sent = [];
  const addr =
    found.addr != null
      ? found.addr
      : found.kwp
        ? scannerKwpAddress(m)
        : m.address;
  const send = (word, payload = [], mode = 2) =>
    scannerSendWord(link, addr, word, payload, mode, sent);
  const ok = await scannerClearWords(send, (ms) => link.sleep(ms), m, found);
  return { sent, ok };
}

/**
 * Line parameters; identification uses shorter timeouts since most units
 * are not fitted.
 */
const SCANNER_COMM = {
  ds2Ident: {
    concept: 6,
    baud: 9600,
    timeout: 400,
    regen: 30,
    timeoutNr78: null,
    repeats: 0,
    answerLen: [-1, 0],
  },
  kwpIdent: {
    concept: 0x10d,
    baud: 9600,
    timeout: 600,
    regen: 25,
    timeoutNr78: 5000,
    repeats: 0,
  },
  ds2: {
    concept: 6,
    baud: 9600,
    timeout: 600,
    regen: 30,
    timeoutNr78: null,
    repeats: 0,
    answerLen: [-1, 0],
  },
  kwp: {
    concept: 0x10d,
    baud: 9600,
    timeout: 800,
    regen: 25,
    timeoutNr78: 5000,
    repeats: 0,
  },
};

/**
 * The link over the K+DCAN cable, one bus lock per telegram.
 * @param {(out: number[], comm: CommParams) => Promise<number[]>} exchange -
 *   webBusRawExchange
 * @param {(fn: () => Promise<any>) => Promise<any>} lock - withBusLock
 * @returns {ScannerLink}
 */
function scannerProcLink(exchange, lock) {
  // an identification request gets the short timeouts: most units are not fitted
  const ds2Ident = (pl) => pl.length === 1 && pl[0] === 0x00;
  const kwpIdent = (pl) => pl.length === 2 && pl[0] === 0x1a && pl[1] === 0x80;
  return {
    ds2: (addr, payload) =>
      lock(() =>
        exchange([addr, payload.length + 3, ...payload], {
          ...(ds2Ident(payload) ? SCANNER_COMM.ds2Ident : SCANNER_COMM.ds2),
        })
      ),
    kwp: (addr, payload) =>
      lock(() =>
        exchange([0xb8, addr, 0xf1, payload.length, ...payload], {
          ...(kwpIdent(payload) ? SCANNER_COMM.kwpIdent : SCANNER_COMM.kwp),
        })
      ),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/**
 * The PA Soft cable's command word for a telegram.
 * @param {'ds2'|'kwp'} kind
 * @param {number[]} pl - payload after address and length
 * @returns {{word: number, payload: number[], mode: number}|null} null if none
 */
function scannerPasoftWord(kind, pl) {
  if (!scannerWordIndex) {
    scannerWordRow(0);
    // where words overlap, the reference program's own choice wins, then the
    // row with the most fixed bytes
    const rank = (w, row) =>
      (SCANNER_PREFERRED_WORDS.includes(w) ? 1000 : 0) +
      row.bytes.filter((x) => typeof x === 'number').length;
    scannerWordIndex = [...scannerWordRows].sort(
      (a, b) => rank(b[0], b[1]) - rank(a[0], a[1])
    );
  }
  for (const [word, row] of scannerWordIndex) {
    if (row.kind !== kind) continue;
    if (row.whole) {
      const head = row.bytes.length - 1;
      if (
        pl.length > head &&
        row.bytes.every((x, i) => i === head || x === pl[i])
      )
        return { word, payload: pl.slice(head), mode: 2 };
      continue;
    }
    if (row.bytes.length !== pl.length) continue;
    const payload = new Array(row.slots).fill(null);
    const fits = row.bytes.every((x, i) => {
      if (typeof x === 'number') return x === pl[i];
      if (payload[x.p] === null) payload[x.p] = pl[i];
      return payload[x.p] === pl[i];
    });
    if (fits && payload.every((b) => b !== null))
      return { word, payload, mode: kind === 'kwp' ? 3 : 2 };
  }
  return null;
}

/** Words the reference program sends for their telegrams, where others fit too. */
const SCANNER_PREFERRED_WORDS = [
  0x06f3, 0xc358, 0x4ee3, 0x41ac, 0xc370, 0x46f1, 0xc6e1, 0x8de3, 0xa370,
  0xe350, 0xc731, 0x9e56, 0x79de, 0x71a0, 0x1bcf, 0xc6a3, 0xe390, 0xe245,
  0x4ed1, 0x44db, 0xc751, 0xc563, 0x514c, 0xa394,
];

/** Word table rows, best match first. */
let scannerWordIndex = null;

/**
 * The link over the PA Soft cable; a telegram with no command word throws
 * rather than reading as silence. Busy retries are left to the procedures.
 * @param {{run: (fn: (port: any) => Promise<any>) => Promise<any>}} cable -
 *   pasoftCable
 * @returns {ScannerLink & {word: (w: number, addr: number, payload: number[], mode?: number) => Promise<number[]|null>}}
 */
function scannerPasoftLink(cable) {
  const hex = (p) => p.map((b) => b.toString(16).padStart(2, '0')).join(' ');
  // A whole DS2 answer with a refusing status counts as an answer, not silence.
  const refusal = (r, mode) =>
    mode === 2 &&
    r.status === 'error' &&
    r.reply.length >= 4 &&
    r.reply.length === r.reply[1] &&
    r.reply.reduce((a, b) => a ^ b, 0) === 0;
  const answer = (r, mode) =>
    r &&
    r.reply &&
    (['ok', 'busy', 'negative'].includes(r.status) || refusal(r, mode))
      ? Array.from(r.reply)
      : null;
  const send = (kind) => async (addr, pl) => {
    const w = scannerPasoftWord(kind, pl);
    if (!w) {
      const e = new Error(
        `not supported on the BMW Scanner cable: ${kind.toUpperCase()} ${hex(pl)}`
      );
      e.unsupported = true;
      throw e;
    }
    return answer(
      await cable.run((port) =>
        port.transfer(w.word, addr, w.payload, w.mode, { retries: 0 })
      ),
      w.mode
    );
  };
  return {
    ds2: send('ds2'),
    kwp: send('kwp'),
    // A raw command word; mode 2 is DS2, 3 is KWP2000.
    word: async (w, addr, pl, mode = 2) =>
      answer(
        await cable.run((port) =>
          port.transfer(w, addr, pl, mode, { retries: 0 })
        ),
        mode
      ),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SCANNER_KWP_ADDRESS,
    SCANNER_SHADOW,
    SCANNER_NO_SHADOW,
    scannerKwpAddress,
    scannerReadCounts,
    scannerClearProc,
    scannerClearWords,
    scannerCountWords,
    SCANNER_COUNT_WORD,
    scannerSendWord,
    scannerWordTelegram,
    SCANNER_CLEAR_WORD,
    scannerProcLink,
    scannerPasoftWord,
    scannerPasoftLink,
    SCANNER_COMM,
  };
}
