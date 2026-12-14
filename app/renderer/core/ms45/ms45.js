// MS45 DME flashing: checksums, RSA signatures, EWS delete, .0PA/.0DA
// exchange files and the KWP2000 flash sequence via the SGBD's jobs.
// Nothing here prompts. Needs core/flash/flasher.js loaded first.
// Ported from BMWeb-Flasher, itself descended from terraphantm/MS45-Flasher.
/* exported MS45_SGBD, MS45_FULL_FLASH_LENGTH, MS45_MPC_LENGTH, MS45_CAL_START, MS45_CAL_LENGTH, MS45_PROGRAM_START, ms45Crc32, ms45Checksums, ewsDelete, ms45ExchangeFile, ms45Job, ms45SetJobTrace, ms45Identify, ms45ReadMemory, ms45ReadCarBytes, ms45SecurityAccess, ms45LeaveProgrammingMode, ms45RaiseBaud, ms45DefaultBaud, ms45FinishFlash, ms45Erase, ms45FlashBlock, ms45AifFields, ms45ReadAscii, ms45VerifyParameterMatch, ms45VerifyProgramMatch, ms45VerifyFlashMpcMatch, ms45LiveTuneSender, ms45ReadResetRecord, ms45ResetRecordText */

const MS45_SGBD = 'ms450ds0';
const MS45_FULL_FLASH_LENGTH = 0x100000;
const MS45_MPC_LENGTH = 0x70000;
const MS45_CAL_START = 0x40000;
const MS45_CAL_LENGTH = 0x1d000;
const MS45_PROGRAM_START = 0x60000;
/** External flash base address over the diagnostic link. */
const MS45_EXTERNAL_BASE = 0x2000000;

// ---- CRC-32 (MPEG-2) ----
const MS45_CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = (i << 24) >>> 0;
    for (let b = 0; b < 8; b++)
      c = c & 0x80000000 ? ((c << 1) ^ 0x04c11db7) >>> 0 : (c << 1) >>> 0;
    t[i] = c;
  }
  return t;
})();

/**
 * The DME loader's CRC-32, continued from `initial`.
 * @param {Uint8Array} bytes
 * @param {number} initial
 * @returns {number}
 */
function ms45Crc32(bytes, initial) {
  let crc = initial >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc =
      (((crc << 8) & 0xffffff00) ^
        MS45_CRC32_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>>
      0;
  }
  return crc >>> 0;
}

function _ms45Be32(data, at) {
  return (
    ((data[at] << 24) |
      (data[at + 1] << 16) |
      (data[at + 2] << 8) |
      data[at + 3]) >>>
    0
  );
}

function _ms45PutBe32(data, at, v) {
  data[at] = (v >>> 24) & 0xff;
  data[at + 1] = (v >>> 16) & 0xff;
  data[at + 2] = (v >>> 8) & 0xff;
  data[at + 3] = v & 0xff;
}

// Signing key pair.
const MS45_SIGN_N =
  8470472580328006956677424405159809178175955696534718361218518906571634405286747173565502454089691240931470915432212928785673566143706092135925769557255439n;
const MS45_SIGN_D =
  7260405068852577391437792347279836438436533454172615738187301919918543775959908116508429649500721130520546364846625732843778800986047617824899475327781303n;
// Level-3 security access key pair.
const MS45_LOGIN_N =
  8972339025878534711764289273376673716657892103603163846525142300863027035823902824753024958104010374518577719658056297243325957293507856591918471309133927n;
const MS45_LOGIN_D =
  3845288153947943447898981117161431592853382330115641648510775271798440158210161294390718397115404567798616968157688687573437683643982238798574542074351303n;

/**
 * RSA-sign an MD5 hash as the DME checks it.
 * @param {Uint8Array} hash
 * @param {bigint} d - Private exponent.
 * @param {bigint} n - Modulus.
 * @returns {Uint8Array} 64 bytes.
 */
function _ms45Sign(hash, d, n) {
  const m = _bytesLEToBigInt(hash);
  const enc = _bigIntToBytesLE(_modPow(m, d, n), 64);
  const out = new Uint8Array(64);
  for (let i = 0; i < 16; i++) {
    out[0 + 4 * i] = enc[3 + 4 * i];
    out[1 + 4 * i] = enc[2 + 4 * i];
    out[2 + 4 * i] = enc[1 + 4 * i];
    out[3 + 4 * i] = enc[0 + 4 * i];
  }
  return out;
}

function _ms45Concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** CRC over the segments listed at `tablePointer`. */
function _ms45TableChecksum(binary, tablePointer, initial, memSubtract) {
  const count = _ms45Be32(binary, tablePointer);
  let crc = initial >>> 0;
  for (let i = 0; i < count; i++) {
    const start =
      (_ms45Be32(binary, tablePointer + 4 + 8 * i) - memSubtract) >>> 0;
    const end =
      (_ms45Be32(binary, tablePointer + 8 + 8 * i) - memSubtract) >>> 0;
    crc = ms45Crc32(binary.subarray(start, end + 1), crc);
  }
  return crc;
}

/**
 * Whether [start, start + length) lies inside an image.
 * @param {number} start
 * @param {number} length
 * @param {Uint8Array} image
 * @returns {boolean}
 */
function _ms45Inside(start, length, image) {
  return length > 0 && start >= 0 && start + length <= image.length;
}

/** Checksums and signatures the DME verifies; every call returns a copy. */
const ms45Checksums = {
  /**
   * Why a calibration can't be checksummed and signed, or null. Check before erasing.
   * @param {Uint8Array} cal
   * @returns {string|null}
   */
  parameterProblem(cal) {
    if (!cal || cal.length < MS45_CAL_LENGTH)
      return 'it is not a whole calibration';
    // exactly one checksum segment
    if (_ms45Be32(cal, 0x104) !== 1)
      return 'its header does not name one checksum segment';
    const from = (_ms45Be32(cal, 0x108) - 0xffe40000) >>> 0;
    const to = (_ms45Be32(cal, 0x10c) - 0xffe40000) >>> 0;
    if (to < from || !_ms45Inside(from, to - from + 1, cal))
      return 'its checksum segment lies outside the calibration';
    // at most two signed segments
    const count = _ms45Be32(cal, 0x130);
    if (count < 1 || count > 2)
      return 'its header does not name the signed segments';
    for (let i = 0; i < count; i++) {
      const start = (_ms45Be32(cal, 0x134 + i * 8) - 0xfff40000) >>> 0;
      if (!_ms45Inside(start, _ms45Be32(cal, 0x144 + i * 4), cal))
        return 'a signed segment lies outside the calibration';
    }
    return null;
  },
  /**
   * Why a program can't be checksummed and signed, or null.
   * @param {Uint8Array} flash - 1 MB external image.
   * @param {Uint8Array} mpc - 448 KB MPC image.
   * @returns {string|null}
   */
  programProblem(flash, mpc) {
    if (!flash || flash.length !== MS45_FULL_FLASH_LENGTH)
      return 'the external image is not 1 MB';
    if (!mpc || mpc.length !== MS45_MPC_LENGTH)
      return 'the MPC image is not 448 KB';
    for (const [sAt, eAt] of [
      [0x60008, 0x60010],
      [0x6000c, 0x60014],
    ]) {
      const start = _ms45Be32(flash, sAt);
      const end = _ms45Be32(flash, eAt);
      const external = start > 0xfff00000;
      const from = external ? start - 0xfff00000 : start;
      if (
        end < start ||
        !_ms45Inside(from, end - start + 1, external ? flash : mpc)
      )
        return 'a checksum segment its header names lies outside the image';
    }
    // at most three signed segments
    const count = _ms45Be32(flash, 0x60030);
    if (count < 1 || count > 3)
      return 'its header does not name the signed segments';
    for (let i = 0; i < count; i++) {
      const start = _ms45Be32(flash, 0x60034 + i * 8);
      const length = _ms45Be32(flash, 0x6004c + i * 4);
      const external = start >= 0xfff00000;
      if (
        !_ms45Inside(
          external ? start - 0xfff00000 : start,
          length,
          external ? flash : mpc
        )
      )
        return 'a signed segment its header names lies outside the image';
    }
    return null;
  },
  /**
   * Recompute the calibration's CRC.
   * @param {Uint8Array} cal
   * @returns {Uint8Array}
   */
  correctParameterChecksums(cal) {
    const out = Uint8Array.from(cal);
    const initial = _ms45Be32(out, 0x110);
    const crc = _ms45TableChecksum(out, 0x104, initial, 0xffe40000);
    _ms45PutBe32(out, 0x100, crc);
    return out;
  },
  /**
   * Recompute the program's two CRCs.
   * @param {Uint8Array} external
   * @param {Uint8Array} mpc
   * @returns {Uint8Array} The corrected external image.
   */
  correctProgramChecksums(external, mpc) {
    const out = Uint8Array.from(external);
    const twoSegments = (initialAt, s1, e1, s2, e2, storeAt) => {
      let crc = _ms45Be32(out, initialAt);
      for (const [sAt, eAt] of [
        [s1, e1],
        [s2, e2],
      ]) {
        const start = _ms45Be32(out, sAt);
        const end = _ms45Be32(out, eAt);
        const image = start > 0xfff00000 ? out : mpc;
        const from = start > 0xfff00000 ? start - 0xfff00000 : start;
        const to = (start > 0xfff00000 ? end - 0xfff00000 : end) + 1;
        crc = ms45Crc32(image.subarray(from, to), crc);
      }
      _ms45PutBe32(out, storeAt, crc);
    };
    twoSegments(0x60004, 0x60008, 0x60010, 0x6000c, 0x60014, 0x60000);
    // second CRC, kept for programs that may check it
    twoSegments(0x60358, 0x60348, 0x6034c, 0x60350, 0x60354, 0x60340);
    return out;
  },
  /**
   * Sign the calibration.
   * @param {Uint8Array} cal
   * @returns {Uint8Array}
   */
  signParameters(cal) {
    const out = Uint8Array.from(cal);
    const count = _ms45Be32(out, 0x130);
    const parts = [];
    for (let i = 0; i < count; i++) {
      const start = (_ms45Be32(out, 0x134 + i * 8) - 0xfff40000) >>> 0;
      const length = _ms45Be32(out, 0x144 + i * 4);
      parts.push(out.subarray(start, start + length));
    }
    out.set(
      _ms45Sign(_md5(_ms45Concat(parts)), MS45_SIGN_D, MS45_SIGN_N),
      0x174
    );
    return out;
  },
  /**
   * Sign the program (segments span external flash and MPC).
   * @param {Uint8Array} flash
   * @param {Uint8Array} mpc
   * @returns {Uint8Array} The signed external image.
   */
  signProgram(flash, mpc) {
    const out = Uint8Array.from(flash);
    const count = _ms45Be32(out, 0x60030);
    const parts = [];
    for (let i = 0; i < count; i++) {
      const start = _ms45Be32(out, 0x60034 + i * 8);
      const length = _ms45Be32(out, 0x6004c + i * 4);
      if (start < 0xfff00000) parts.push(mpc.subarray(start, start + length));
      else
        parts.push(
          out.subarray(start - 0xfff00000, start - 0xfff00000 + length)
        );
    }
    out.set(
      _ms45Sign(_md5(_ms45Concat(parts)), MS45_SIGN_D, MS45_SIGN_N),
      0x60074
    );
    return out;
  },
  /**
   * The 90-byte security-access message.
   * @param {Uint8Array} userId - 4 random bytes.
   * @param {Uint8Array} serial - DME's 4-byte serial.
   * @param {Uint8Array} seed
   * @returns {Uint8Array}
   */
  securityAccessMessage(userId, serial, seed) {
    const signed = _ms45Sign(
      _md5(_ms45Concat([userId, serial, seed])),
      MS45_LOGIN_D,
      MS45_LOGIN_N
    );
    const payload = new Uint8Array(65);
    payload.set(signed, 0);
    payload[64] = 3;
    const header = [
      1, 0, 0, 0, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0x44, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0x10,
    ];
    return _ms45Concat([Uint8Array.from(header), payload]);
  },
};

// ---- EWS delete ----
// Program 0044570LO02S only. Flash both halves (calibration and program) together.
const EWS_EDITS = [
  [0x48f2c, 0x10, 0x00],
  [0x48f3e, 0x10, 0x00],
  [0xdb1c7, 0x01, 0x00],
  [0xdb1d3, 0x3f, 0x00],
];

const ewsDelete = {
  SUPPORTED_PROGRAM_VERSION: '0044570LO02S',
  PROGRAM_STATE_OFFSET: 0xdb1c7,
  PROGRAM_MASK_OFFSET: 0xdb1d3,
  CAL_FLAG2_OFFSET: 0x48f2c,
  CAL_FLAG3_OFFSET: 0x48f3e,
  /**
   * @param {Uint8Array} flash - Full external image.
   * @returns {string|null}
   */
  readProgramVersion(flash) {
    return ms45ReadAscii(flash, 0x6031c, 12);
  },
  _half(flash, program) {
    let stock = true;
    let deleted = true;
    for (const [offset, s, d] of EWS_EDITS) {
      if (offset >= MS45_PROGRAM_START !== program) continue;
      stock = stock && flash[offset] === s;
      deleted = deleted && flash[offset] === d;
    }
    return stock ? 'stock' : deleted ? 'deleted' : 'unknown';
  },
  /**
   * @param {Uint8Array} flash - A full external image.
   * @returns {boolean}
   */
  isApplicable(flash) {
    if (!flash || flash.length !== MS45_FULL_FLASH_LENGTH) return false;
    if (
      ewsDelete.readProgramVersion(flash) !==
      ewsDelete.SUPPORTED_PROGRAM_VERSION
    )
      return false;
    const p = ewsDelete._half(flash, true);
    const c = ewsDelete._half(flash, false);
    if (p === 'unknown' || c === 'unknown') return false;
    return p === 'stock' || c === 'stock';
  },
  /**
   * @param {Uint8Array} flash - A full external image.
   * @returns {boolean}
   */
  isAlreadyPatched(flash) {
    if (!flash || flash.length !== MS45_FULL_FLASH_LENGTH) return false;
    if (
      ewsDelete.readProgramVersion(flash) !==
      ewsDelete.SUPPORTED_PROGRAM_VERSION
    )
      return false;
    return EWS_EDITS.every(([o, , d]) => flash[o] === d);
  },
  /**
   * A copy with the delete applied to both partitions.
   * @param {Uint8Array} flash - Full external image.
   * @returns {Uint8Array}
   */
  apply(flash) {
    if (!flash || flash.length !== MS45_FULL_FLASH_LENGTH) {
      throw new Error(
        `EWS delete needs a full 1 MB external flash image (got 0x${(flash ? flash.length : 0).toString(16).toUpperCase()} bytes)`
      );
    }
    if (ewsDelete.isAlreadyPatched(flash)) return Uint8Array.from(flash);
    if (!ewsDelete.isApplicable(flash)) {
      const version = ewsDelete.readProgramVersion(flash);
      if (version !== ewsDelete.SUPPORTED_PROGRAM_VERSION) {
        throw new Error(
          `EWS delete is only verified for program version ${ewsDelete.SUPPORTED_PROGRAM_VERSION}, ` +
            `but this image reports ${version || 'an unreadable version'}`
        );
      }
      throw new Error(
        'this image is the right program version but its EWS bytes are not at their expected stock ' +
          'values, so it may already be modified; refusing to patch'
      );
    }
    const out = Uint8Array.from(flash);
    for (const [o, , d] of EWS_EDITS) out[o] = d;
    return out;
  },
  /**
   * @param {number} stateByte - The byte at 0xDB1C7.
   * @param {number} maskByte - The byte at 0xDB1D3.
   * @returns {boolean}
   */
  programBytesAreDeleted(stateByte, maskByte) {
    return stateByte === 0x00 && maskByte === 0x00;
  },
  /**
   * Whether the calibration still has the stock immobilizer flags.
   * @param {Uint8Array} cal - Bare calibration or full image.
   * @param {number} calFileOffset - Where the calibration starts in `cal`.
   * @returns {boolean}
   */
  calibrationHasStockImmobilizer(cal, calFileOffset) {
    const f2 = ewsDelete.CAL_FLAG2_OFFSET - MS45_CAL_START + calFileOffset;
    const f3 = ewsDelete.CAL_FLAG3_OFFSET - MS45_CAL_START + calFileOffset;
    if (!cal || f3 >= cal.length) return false;
    return cal[f2] === 0x10 && cal[f3] === 0x10;
  },
  /**
   * @param {Uint8Array} cal - Bare calibration or full image.
   * @param {number} calFileOffset - Where the calibration starts in `cal`.
   * @returns {boolean}
   */
  calibrationHasDeletedImmobilizer(cal, calFileOffset) {
    const f2 = ewsDelete.CAL_FLAG2_OFFSET - MS45_CAL_START + calFileOffset;
    const f3 = ewsDelete.CAL_FLAG3_OFFSET - MS45_CAL_START + calFileOffset;
    if (!cal || f3 >= cal.length) return false;
    return cal[f2] === 0x00 && cal[f3] === 0x00;
  },
  /**
   * A copy with the two immobilizer flags cleared.
   * @param {Uint8Array} cal - Bare calibration or full image.
   * @param {number} calFileOffset - Where the calibration starts in `cal`.
   * @returns {Uint8Array}
   */
  applyCalibrationDelete(cal, calFileOffset) {
    const f2 = ewsDelete.CAL_FLAG2_OFFSET - MS45_CAL_START + calFileOffset;
    const f3 = ewsDelete.CAL_FLAG3_OFFSET - MS45_CAL_START + calFileOffset;
    if (!cal || f3 >= cal.length)
      throw new Error('calibration buffer too small for the EWS flag offsets');
    const out = Uint8Array.from(cal);
    out[f2] = 0x00;
    out[f3] = 0x00;
    return out;
  },
  /** @returns {string[]} The edits, for a log. */
  describe() {
    return EWS_EDITS.map(
      ([o, s, d]) =>
        `${o >= MS45_PROGRAM_START ? 'prog' : 'cal'} 0x${o.toString(16).toUpperCase().padStart(5, '0')}: ` +
        `${s.toString(16).toUpperCase().padStart(2, '0')} -> ${d.toString(16).toUpperCase().padStart(2, '0')}`
    );
  },
};

/**
 * Printable ASCII at an offset, or null.
 * @param {Uint8Array} data
 * @param {number} offset
 * @param {number} length
 * @returns {string|null}
 */
function ms45ReadAscii(data, offset, length) {
  if (!data || data.length < offset + length) return null;
  let s = '';
  for (let i = 0; i < length; i++) {
    const b = data[offset + i];
    if (b < 0x20 || b > 0x7e) return null;
    s += String.fromCharCode(b);
  }
  return s;
}

// ---- .0PA/.0DA exchange files ----
// Intel HEX with a header. .0PA: MPC and external program; .0DA: calibration.
const ms45ExchangeFile = {
  /** @param {string} name @returns {boolean} */
  isProgramFile(name) {
    return /\.0pa$/i.test(name || '');
  },
  /** @param {string} name @returns {boolean} */
  isDataFile(name) {
    return /\.0da$/i.test(name || '');
  },
  /**
   * Project token a program shares with its calibrations (e.g. 457O0L).
   * @param {Uint8Array} flash - Full external image.
   * @returns {string|null}
   */
  programProjectToken(flash) {
    return ms45ReadAscii(flash, 0x60302, 6);
  },
  /** @param {Uint8Array} cal @returns {string|null} */
  calibrationProjectToken(cal) {
    return ms45ReadAscii(cal, 8, 6);
  },
  /**
   * @param {Uint8Array} flash - Full external image.
   * @param {Uint8Array} cal
   * @returns {boolean}
   */
  isMatchingPair(flash, cal) {
    const p = ms45ExchangeFile.programProjectToken(flash);
    return p != null && p === ms45ExchangeFile.calibrationProjectToken(cal);
  },
  /**
   * @param {string} text - .0PA text, Latin-1 decoded.
   * @returns {{flash: Uint8Array, mpc: Uint8Array, reference: string|null}}
   */
  decodeProgramText(text) {
    const parsed = ms45ExchangeFile._parse(text);
    const flash = new Uint8Array(MS45_FULL_FLASH_LENGTH).fill(0xff);
    const mpc = new Uint8Array(MS45_MPC_LENGTH).fill(0xff);
    const mpcSeen = new Uint8Array(MS45_MPC_LENGTH);
    const flashSeen = new Uint8Array(MS45_FULL_FLASH_LENGTH);
    const programEnd = 0xfff40;
    for (const [address, data] of parsed.records) {
      for (let i = 0; i < data.length; i++) {
        const a = address + i;
        if (a < MS45_MPC_LENGTH) {
          mpc[a] = data[i];
          mpcSeen[a] = 1;
        } else if (
          a >= MS45_EXTERNAL_BASE + MS45_PROGRAM_START &&
          a < MS45_EXTERNAL_BASE + programEnd
        ) {
          flash[a - MS45_EXTERNAL_BASE] = data[i];
          flashSeen[a - MS45_EXTERNAL_BASE] = 1;
        } else {
          throw new Error(
            `this is not an MS45 program file: it has data at 0x${a.toString(16).toUpperCase()}, ` +
              'outside the MPC and the external program area'
          );
        }
      }
    }
    for (let i = 0; i < MS45_MPC_LENGTH; i++) {
      if (!mpcSeen[i])
        throw new Error(
          `the program file is incomplete: the MPC has no data at 0x${i.toString(16).toUpperCase()}`
        );
    }
    for (let i = MS45_PROGRAM_START + 0x100; i < programEnd; i++) {
      if (!flashSeen[i]) {
        throw new Error(
          `the program file is incomplete: the external program has no data at 0x${i.toString(16).toUpperCase()}`
        );
      }
    }
    if (!flashSeen[MS45_PROGRAM_START])
      throw new Error('the program file has no program header');
    return { flash, mpc, reference: parsed.reference };
  },
  /**
   * @param {string} text - .0DA text.
   * @returns {{data: Uint8Array, reference: string|null}}
   */
  decodeCalibrationText(text) {
    const parsed = ms45ExchangeFile._parse(text);
    const data = new Uint8Array(MS45_CAL_LENGTH).fill(0xff);
    const seen = new Uint8Array(MS45_CAL_LENGTH);
    const start = MS45_EXTERNAL_BASE + MS45_CAL_START;
    for (const [address, bytes] of parsed.records) {
      for (let i = 0; i < bytes.length; i++) {
        const a = address + i;
        if (a < start || a >= start + MS45_CAL_LENGTH) {
          throw new Error(
            `this is not an MS45 data file: it has data at 0x${a.toString(16).toUpperCase()}, outside the calibration`
          );
        }
        data[a - start] = bytes[i];
        seen[a - start] = 1;
      }
    }
    for (let i = 0x200; i < MS45_CAL_LENGTH; i++) {
      if (!seen[i])
        throw new Error(
          `the data file is incomplete: no data at calibration offset 0x${i.toString(16).toUpperCase()}`
        );
    }
    if (!seen[0]) throw new Error('the data file has no calibration header');
    return { data, reference: parsed.reference };
  },
  _parse(text) {
    if (text == null) throw new Error('no file text');
    const out = { reference: null, records: [] };
    let linear = 0;
    let segment = 0;
    let ended = false;
    let lineNumber = 0;
    for (const raw of String(text).split(/\r?\n/)) {
      lineNumber++;
      const line = raw.trim();
      if (!line) continue;
      if (line[0] === '$') {
        const parts = line.split(/\s+/);
        if (parts.length >= 2 && parts[0] === '$REFERENZ')
          out.reference = parts[1];
        continue;
      }
      if (line[0] !== ':') continue;
      if (ended)
        throw new Error(`line ${lineNumber}: data after the end record`);
      const hex = line.slice(1);
      if (hex.length < 2 || hex.length % 2)
        throw new Error(`line ${lineNumber}: odd number of hex digits`);
      const record = new Uint8Array(hex.length / 2);
      for (let i = 0; i < record.length; i++) {
        const pair = hex.substr(2 * i, 2);
        if (!/^[0-9a-fA-F]{2}$/.test(pair))
          throw new Error(`line ${lineNumber}: not hexadecimal`);
        record[i] = parseInt(pair, 16);
      }
      if (record.length < 5 || record.length !== record[0] + 5)
        throw new Error(`line ${lineNumber}: record length does not match`);
      let sum = 0;
      for (const b of record) sum += b;
      if (sum & 0xff)
        throw new Error(`line ${lineNumber}: record checksum is wrong`);
      const count = record[0];
      const offset = (record[1] << 8) | record[2];
      const type = record[3];
      switch (type) {
        case 0x00:
        case 0x10:
          out.records.push([
            linear + segment + offset,
            record.subarray(4, 4 + count),
          ]);
          break;
        case 0x01:
          ended = true;
          break;
        case 0x02:
          if (count !== 2)
            throw new Error(`line ${lineNumber}: bad segment record`);
          segment = ((record[4] << 8) | record[5]) << 4;
          break;
        case 0x04:
          if (count !== 2)
            throw new Error(`line ${lineNumber}: bad linear address record`);
          linear = ((record[4] << 8) | record[5]) * 0x10000;
          break;
        default:
          throw new Error(
            `line ${lineNumber}: unknown record type 0x${type.toString(16).toUpperCase().padStart(2, '0')}`
          );
      }
    }
    if (!out.records.length) throw new Error('the file has no data records');
    if (!ended) throw new Error('the file is cut short: it has no end record');
    return out;
  },
};

// ---- file / DME agreement ----
/** @param {Uint8Array} tune - Calibration. @param {string} swRef - DATEN_REFERENZ. @returns {boolean} */
function ms45VerifyParameterMatch(tune, swRef) {
  const binref = ms45ReadAscii(tune, 0x10, 0xc);
  return !!swRef && binref != null && swRef.includes(binref);
}
/** @param {Uint8Array} flash - Full image. @param {string} hwRef - HARDWARE_REFERENZ. @returns {boolean} */
function ms45VerifyProgramMatch(flash, hwRef) {
  const binref = ms45ReadAscii(flash, 0x6031c, 0xc);
  return !!hwRef && binref != null && binref.includes(hwRef);
}
/** @param {Uint8Array} flash - Full image. @param {Uint8Array} mpc @returns {boolean} */
function ms45VerifyFlashMpcMatch(flash, mpc) {
  const a = ms45ReadAscii(flash, 0x60310, 0xa);
  const b = ms45ReadAscii(mpc, 0x100, 0xa);
  if (a == null || b == null || !/^\d+$/.test(a) || !/^\d+$/.test(b))
    return false;
  return Number(a) - Number(b) === 500;
}

// ---- jobs over the SGBD ----
/** Logger for every job while a session logs. */
let _ms45JobTrace = null;

/**
 * Send every job to a logger (the flash log), or null.
 * @param {((job: string, argSummary: string, status: string, tx: Uint8Array|null, rx: Uint8Array|null) => void)|null} fn
 */
function ms45SetJobTrace(fn) {
  _ms45JobTrace = fn;
}

/**
 * A result field as text; '' when absent.
 * @param {{sets?: object[]}} res
 * @param {string} field
 * @returns {string}
 */
function _ms45Field(res, field) {
  const sets = (res && res.sets) || [];
  for (const s of sets) {
    if (s && Object.prototype.hasOwnProperty.call(s, field)) {
      const v = s[field];
      if (v == null) return '';
      if (v instanceof Uint8Array || Array.isArray(v))
        return Array.from(v, (b) =>
          Number(b).toString(16).padStart(2, '0')
        ).join('');
      return String(v).trim();
    }
  }
  return '';
}

/**
 * A result field as bytes (dashed hex or number array).
 * @param {{sets?: object[]}} res
 * @param {string} field
 * @returns {Uint8Array}
 */
function _ms45Bytes(res, field) {
  const sets = (res && res.sets) || [];
  for (const s of sets) {
    if (!s || !Object.prototype.hasOwnProperty.call(s, field)) continue;
    const v = s[field];
    if (v instanceof Uint8Array) return v;
    if (Array.isArray(v)) return Uint8Array.from(v.map(Number));
    if (typeof v === 'string' && v) {
      const out = [];
      for (const p of v.split('-')) {
        const n = parseInt(p, 16);
        if (!Number.isFinite(n)) return new Uint8Array(0);
        out.push(n);
      }
      return Uint8Array.from(out);
    }
  }
  return new Uint8Array(0);
}

/**
 * A binary job argument as a Latin-1 string.
 * @param {Iterable<number>} bytes
 * @returns {string}
 */
function _ms45BinArg(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b & 0xff);
  return s;
}

function _ms45ArgSummary(arg) {
  if (arg instanceof Uint8Array) {
    const n = Math.min(arg.length, 8);
    return `${arg.length}B: ${Array.from(arg.subarray(0, n), (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}${arg.length > n ? ' ...' : ''}`;
  }
  return arg == null ? '' : String(arg);
}

/**
 * The job runner: the owner's on a shared car, else local (chosen per call).
 * @returns {(sgbd: string, job: string, arg: string) => Promise<{sets?: object[]}>}
 */
function _ms45Runner() {
  if (
    typeof webBus !== 'undefined' &&
    typeof webRunJob === 'function' &&
    typeof ifhError === 'function' &&
    !(typeof webOnSharedCar === 'function' && webOnSharedCar())
  )
    return (sgbd, job, arg) =>
      webRunJob(sgbd, job, arg, { exchange: _ms45Wire });
  return typeof webRunJobAnywhere === 'function'
    ? webRunJobAnywhere
    : webRunJob;
}

// The SGBD tries BMW-FAST first, which an MS45 never answers; once known,
// skip that probe instead of waiting out the silence.
const MS45_CONCEPT_BMW_FAST = 271;
const MS45_NOT_FAST_KEY = 'bmweb.ms45.notFast';
/** This DME ignores BMW-FAST and answers KWP2000*. */
let _ms45NotFast = (() => {
  try {
    return localStorage.getItem(MS45_NOT_FAST_KEY) === '1';
  } catch (e) {
    return false;
  }
})();
/** A BMW-FAST telegram went unanswered, nothing since. */
let _ms45FastWentSilent = false;

/**
 * Remember (or forget) that the DME does not speak BMW-FAST.
 * @param {boolean} on
 * @returns {void}
 */
function _ms45SetNotFast(on) {
  _ms45NotFast = on;
  try {
    if (on) localStorage.setItem(MS45_NOT_FAST_KEY, '1');
    else localStorage.removeItem(MS45_NOT_FAST_KEY);
  } catch (e) {
    // private window: keep in memory only
  }
}

/**
 * Send one telegram, skipping BMW-FAST probes to a DME known not to answer.
 * @param {number[]|Uint8Array} out
 * @param {{concept?: number}} comm
 * @returns {Promise<Uint8Array|number[]>}
 */
async function _ms45Wire(out, comm) {
  const fast = !!comm && comm.concept === MS45_CONCEPT_BMW_FAST;
  if (fast && _ms45NotFast)
    throw ifhError('IFH-0009', 'not asked: this DME answers KWP2000*');
  try {
    const answer = await webBus.exchange(out, comm);
    if (fast) {
      _ms45FastWentSilent = false;
    } else if (_ms45FastWentSilent) {
      _ms45FastWentSilent = false;
      _ms45SetNotFast(true);
    }
    return answer;
  } catch (e) {
    // silence, or a garbled echo
    if (fast && e && (e.ifh === 'IFH-0009' || e.ifh === 'IFH-0003'))
      _ms45FastWentSilent = true;
    throw e;
  }
}

/**
 * Run one job on the DME's SGBD; ok only when JOB_STATUS is OKAY.
 * @param {string} job
 * @param {string|Uint8Array} [arg] - Uint8Array is binary.
 * @returns {Promise<{ok: boolean, status: string, res: {sets?: object[]}|null, error: string|null}>}
 */
async function ms45Job(job, arg) {
  const text =
    arg instanceof Uint8Array
      ? _ms45BinArg(arg)
      : arg == null
        ? ''
        : String(arg);
  let res;
  try {
    res = await _ms45Runner()(MS45_SGBD, job, text);
  } catch (e) {
    const msg = (e && e.message) || String(e);
    if (_ms45JobTrace)
      _ms45JobTrace(job, _ms45ArgSummary(arg), `EXCEPTION: ${msg}`, null, null);
    return { ok: false, status: '', res: null, error: msg };
  }
  const status = _ms45Field(res, 'JOB_STATUS');
  if (_ms45JobTrace) {
    const tx = _ms45Bytes(res, '_TEL_AUFTRAG');
    const rx = _ms45Bytes(res, '_TEL_ANTWORT');
    _ms45JobTrace(
      job,
      _ms45ArgSummary(arg),
      status,
      tx.length ? tx : null,
      rx.length ? rx : null
    );
  }
  return { ok: status === 'OKAY', status, res, error: null };
}

/** AIF results identify keeps. */
const ms45AifFields = [
  'AIF_FG_NR',
  'AIF_FG_NR_LANG',
  'AIF_DATUM',
  'AIF_ZB_NR',
  'AIF_SW_NR',
  'AIF_BEHOERDEN_NR',
  'AIF_HAENDLER_NR',
  'AIF_SERIEN_NR',
  'AIF_KM',
  'AIF_PROG_NR',
  'AIF_ANZ_FREI',
  'AIF_ANZAHL_PROG',
  'AIF_ADRESSE_HIGH',
  'AIF_ADRESSE_LOW',
  'AIF_AENDERUNGS_INDEX',
];

/**
 * What identifying the DME returned.
 * @typedef {Object} Ms45Ident
 * @property {boolean} answered
 * @property {string} vin
 * @property {string} hwRef - HARDWARE_REFERENZ.
 * @property {string} swRef - DATEN_REFERENZ.
 * @property {string} progRef - ZIF_PROGRAMM_REFERENZ, or ''.
 * @property {string} programmingStatus - FLASH_PROGRAMMIER_STATUS_TEXT.
 * @property {string} diagProtocol - DIAG_PROT_IST.
 * @property {string} type - MS45.0, MS45.1 or 'Unknown / Unsupported'.
 * @property {Object<string,string>} aif - Newest AIF entry's fields.
 */

/**
 * Identify the DME: coding data, references, programming status, protocol.
 * With `opts.raise` the line rate stays raised; the caller restores it (ms45DefaultBaud).
 * @param {{raise?: boolean, onSilent?: (() => Promise<boolean>)|null, afterFlash?: boolean}} [opts] - onSilent: called on first silence, true stops; afterFlash: DME may still be booting.
 */
async function ms45Identify(opts = {}) {
  let aifRes = await ms45Job('aif_lesen', '');
  if (!aifRes.ok && _ms45NotFast) {
    // the skipped BMW-FAST probe may be wrong for this DME: retry from scratch
    _ms45SetNotFast(false);
    if (typeof webDropSession === 'function') webDropSession(MS45_SGBD);
    aifRes = await ms45Job('aif_lesen', '');
  }
  // silent: let the caller try another way before the retry below
  if (!aifRes.ok && opts.onSilent && (await opts.onSilent()))
    return {
      answered: false,
      vin: '',
      hwRef: '',
      swRef: '',
      progRef: '',
      programmingStatus: '',
      diagProtocol: '',
      diagProblem: 'no answer',
      type: 'Unknown / Unsupported',
      aif: {},
      baud: 9600,
    };
  // after a flash, retry sooner and more often while the DME boots
  for (let i = 0; !aifRes.ok && i < (opts.afterFlash ? 4 : 1); i++) {
    await new Promise((resolve) =>
      setTimeout(resolve, opts.afterFlash ? 400 : 1500)
    );
    aifRes = await ms45Job('aif_lesen', '');
  }
  let baud = 9600;
  if (opts.raise && aifRes.ok) {
    try {
      baud = await ms45RaiseBaud();
    } catch (e) {
      baud = 9600;
    }
  }
  const aif = {};
  for (const f of ms45AifFields) {
    const v = _ms45Field(aifRes.res, f);
    if (v) aif[f] = v;
  }
  const vin = _ms45Field(aifRes.res, 'AIF_FG_NR');
  const hwRef = _ms45Field(
    (await ms45Job('hardware_referenz_lesen', '')).res,
    'HARDWARE_REFERENZ'
  );
  // no AIF and no hardware reference: not running its program, stop here
  if (!aifRes.ok && !hwRef)
    return {
      answered: false,
      vin: '',
      hwRef: '',
      swRef: '',
      progRef: '',
      programmingStatus: '',
      diagProtocol: '',
      diagProblem: 'no answer',
      type: 'Unknown / Unsupported',
      aif,
      baud,
    };
  const swRef = _ms45Field(
    (await ms45Job('daten_referenz_lesen', '')).res,
    'DATEN_REFERENZ'
  );
  // program reference: tells the two MS45.1 programs apart (EWS patch needs it)
  const zif = await ms45Job('ZIF_LESEN', '');
  const progRef = zif.ok ? _ms45Field(zif.res, 'ZIF_PROGRAMM_REFERENZ') : '';
  const programmingStatus = _ms45Field(
    (await ms45Job('flash_programmier_status_lesen', '')).res,
    'FLASH_PROGRAMMIER_STATUS_TEXT'
  );
  let type = 'Unknown / Unsupported';
  if (hwRef === '0044560') type = 'MS45.0';
  if (hwRef === '0044570') type = 'MS45.1';
  const diag = await ms45Job('DIAGNOSEPROTOKOLL_LESEN', '');
  // a failed protocol query alone does not mean the DME is silent
  const answered = !!hwRef;
  const diagProtocol = diag.ok ? _ms45Field(diag.res, 'DIAG_PROT_IST') : '';
  const diagProblem = diag.ok ? '' : diag.error || diag.status || 'no answer';
  return {
    answered,
    vin,
    hwRef,
    swRef,
    progRef,
    programmingStatus,
    diagProtocol,
    diagProblem,
    type,
    aif,
    baud,
  };
}

/**
 * Read memory in chunks; returns what was read before the first failure.
 * @param {number} start
 * @param {number} end - Inclusive.
 * @param {string} segment - ROMX (external flash) or LAR (MPC / RAM).
 * @param {{onProgress?: (pct: number) => void, abort?: AbortSignal}} [opts]
 * @returns {Promise<Uint8Array>}
 */
async function ms45ReadMemory(start, end, segment, opts = {}) {
  const length = end - start + 1;
  const out = new Uint8Array(length);
  let done = 0;
  let addr = start;
  while (done < length) {
    if (opts.abort && opts.abort.aborted) throw new Error('cancelled');
    const want = Math.min(254, length - done);
    const r = await ms45Job(
      'speicher_lesen_ascii',
      `${segment};${addr};${want}`
    );
    if (!r.ok) return out.subarray(0, done);
    const bytes = _ms45Bytes(r.res, 'DATEN');
    if (!bytes.length) return out.subarray(0, done);
    const n = Math.min(bytes.length, want);
    out.set(bytes.subarray(0, n), done);
    done += n;
    addr += n;
    opts.onProgress && opts.onProgress(Math.round((done * 100) / length));
    if (n < want) return out.subarray(0, done);
  }
  return out;
}

/** The DME's self-reset record in RAM: count and last cause. */
const MS45_RESET_RECORD = {
  start: 0x3fa0a2, // last cause code
  end: 0x3fa0b4, // cause code + 0x6d when valid
  count: 0x3fa0b2, // count, then count + 0x6d
  check: 0x6d,
  causes: {
    1: 'the monitoring module answered wrongly',
    2: 'the monitoring module answered wrongly',
    3: 'the monitoring module answered wrongly',
    4: 'the monitoring module answered wrongly',
    5: 'the monitoring module answered wrongly',
    9: 'the monitoring level found the calibration checksum wrong',
    10: 'a safety monitor check failed (torque or speed)',
    11: 'the program checksum was wrong',
    12: 'the RAM test at start failed',
  },
};

/**
 * Read the DME's self-reset record.
 * @returns {Promise<{count: number, code?: number}|null>} null when unreadable.
 */
async function ms45ReadResetRecord() {
  const r = MS45_RESET_RECORD;
  let bytes;
  try {
    bytes = await ms45ReadMemory(r.start, r.end, 'LAR');
  } catch (e) {
    return null;
  }
  if (bytes.length !== r.end - r.start + 1) return null;
  const at = (a) => bytes[a - r.start];
  const count = at(r.count);
  const code = at(r.start);
  const valid =
    at(r.count + 1) === (count + r.check) % 256 &&
    at(r.end) === (code + r.check) % 256;
  return valid && count ? { count, code } : { count: 0 };
}

/**
 * The record in words.
 * @param {{count: number, code?: number}} r
 * @returns {string}
 */
function ms45ResetRecordText(r) {
  if (!r.count) return 'none recorded';
  const why = MS45_RESET_RECORD.causes[r.code] || `code ${r.code}`;
  return `${r.count}${r.count >= 8 ? ' (the limit; the DME no longer resets for this)' : ''}, last because ${why}`;
}

/**
 * Read a memory range, with security access only if the plain read fails.
 * @param {number} start
 * @param {number} end - Inclusive.
 * @param {string} segment - ROMX or LAR.
 * @param {string} diagProtocol - DIAG_PROT_IST.
 * @returns {Promise<Uint8Array|null>}
 */
async function ms45ReadCarBytes(start, end, segment, diagProtocol) {
  const wanted = end - start + 1;
  let data = await ms45ReadMemory(start, end, segment);
  if (
    data.length !== wanted &&
    diagProtocol !== 'BMW-FAST' &&
    (await ms45SecurityAccess(diagProtocol))
  ) {
    data = await ms45ReadMemory(start, end, segment);
  }
  return data.length === wanted ? data : null;
}

/**
 * Security access, then programming mode.
 * @param {string} diagProtocol - DIAG_PROT_IST.
 * @param {(text: string) => void} [onStage]
 * @returns {Promise<boolean>}
 */
async function ms45SecurityAccess(diagProtocol, onStage) {
  const stage = onStage || (() => {});
  if (!(await ms45Login(stage))) return false;
  return _ms45ProgrammingMode(diagProtocol, stage);
}

/**
 * Logs in to the DME (serial number, seed, key); the mode does not change.
 * @param {(text: string) => void} [onStage]
 * @returns {Promise<boolean>}
 */
async function ms45Login(onStage) {
  const stage = onStage || (() => {});
  stage('Requesting Security Access');
  const serialRes = await ms45Job('seriennummer_lesen', '');
  if (!serialRes.ok) {
    stage('Could not read the DME serial number');
    return false;
  }
  const serial = flasherSerialFromReply(
    _ms45Bytes(serialRes.res, '_TEL_ANTWORT')
  );
  if (serial.length !== 4) {
    stage('Could not read the DME serial number');
    return false;
  }
  const userId = new Uint8Array(4);
  (globalThis.crypto || require('crypto').webcrypto).getRandomValues(userId);
  const userIdHex =
    '0x' +
    Array.from(userId, (b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
  const seedRes = await ms45Job(
    'authentisierung_zufallszahl_lesen',
    `3;${userIdHex}`
  );
  const seed = seedRes.ok ? _ms45Bytes(seedRes.res, 'ZUFALLSZAHL') : [];
  if (!seed.length) {
    stage('The DME gave no seed');
    return false;
  }
  if (
    !(
      await ms45Job(
        'authentisierung_start',
        ms45Checksums.securityAccessMessage(userId, serial, seed)
      )
    ).ok
  ) {
    stage('The DME refused the key');
    return false;
  }
  return true;
}

/** @private Programming mode after the login. */
async function _ms45ProgrammingMode(diagProtocol, stage) {
  if (diagProtocol !== 'BMW-FAST') {
    const fast = ms45FastLineBaud();
    _ms45LineBaud = fast || flasherProgrammingBaud();
    for (const [job, arg] of ms45ProgrammingSteps(fast)) {
      if (!(await ms45Job(job, arg)).ok) {
        stage(`Could not enter programming mode (${job} ${arg})`);
        return false;
      }
    }
    if (fast) stage(`Programming at ${fast} baud`);
  } else if (!(await ms45Job('diagnose_mode', 'ECUPM')).ok) {
    stage('Could not enter programming mode');
    return false;
  }
  return true;
}

/** Rates to step down through on a bad line. Never add 416667: the loader stops answering mid-flash. */
const MS45_LINE_STEPS = [312500, 250000, 208333, 156250, 115200];
/** Current programming session rate. */
let _ms45LineBaud = 115200;

/**
 * Programming session start rate; 0 means the standard 115200. Keep 0 until a faster rate is proven.
 * @returns {number}
 */
function ms45FastLineBaud() {
  return 0;
}

/**
 * Jobs that put an authenticated DME into programming mode at a rate.
 * @param {number} baud - 0 or 115200 for the standard rate.
 * @returns {Array<[string, string]>}
 */
function ms45ProgrammingSteps(baud) {
  if (!baud || baud === 115200)
    return [
      ['diagnose_mode', 'ECUPM;PC115200'],
      ['SET_PARAMETER', ';115200'],
      ['ACCESS_TIMING_PARAMETER', '00;120;24;240;00'],
      ['SET_PARAMETER', ';115200;;15'],
    ].map(([j, a]) => [j, flasherProgrammingArg(a)]);
  return [
    ['diagnose_mode', `ECUPM;SB;${baud}`],
    ['SET_PARAMETER', `;${baud}`],
    ['ACCESS_TIMING_PARAMETER', '00;120;24;240;00'],
    ['SET_PARAMETER', `;${baud};;15`],
  ];
}

/**
 * Step the line rate down one notch after two garbled answers, and remember it.
 * @param {number} since - Garble count to measure from.
 * @param {(s: string) => void} stage
 * @returns {Promise<number>} Garble count to measure from next.
 */
async function ms45MaybeStepDown(since, stage) {
  const bus = typeof webBus !== 'undefined' ? webBus : null;
  const now = (bus && bus.garbles) || 0;
  if (now - since < 2 || _ms45LineBaud <= 115200) return since;
  const at = MS45_LINE_STEPS.indexOf(_ms45LineBaud);
  const lower = MS45_LINE_STEPS[at + 1] || 115200;
  stage(
    `${now - since} garbled answers at ${_ms45LineBaud} baud: stepping the line down to ${lower}`
  );
  for (const [job, arg] of ms45ProgrammingSteps(lower)) {
    if (!(await ms45Job(job, arg)).ok) {
      stage(`Could not step the line down (${job} ${arg})`);
      return now;
    }
  }
  _ms45LineBaud = lower;
  if (typeof Settings !== 'undefined')
    Settings.set('fastLineBest', lower > 115200 ? lower : 0);
  return now;
}

/**
 * Raise the default session's line rate for a long read. Always restore with ms45DefaultBaud in a finally.
 * @returns {Promise<number>} Rate in use; 9600 when unchanged.
 */
async function ms45RaiseBaud() {
  const baud =
    typeof flasherProgrammingBaud === 'function'
      ? flasherProgrammingBaud()
      : 115200;
  if (baud === 9600) return 9600;
  if (!(await ms45Job('diagnose_mode', `DEFAULT;PC${baud}`)).ok) return 9600;
  if (!(await ms45Job('SET_PARAMETER', `;${baud}`)).ok) {
    // the DME switched but we didn't: bring it back
    await ms45DefaultBaud();
    return 9600;
  }
  return baud;
}

/**
 * Return the default session to 9600 baud.
 * @returns {Promise<boolean>}
 */
async function ms45DefaultBaud() {
  const a = await ms45Job('diagnose_mode', 'DEFAULT;PC9600');
  const b = await ms45Job('SET_PARAMETER', ';9600');
  return a.ok && b.ok;
}

/**
 * Back to the normal diagnostic session at 9600.
 * @param {string} diagProtocol - DIAG_PROT_IST.
 * @returns {Promise<boolean>}
 */
async function ms45LeaveProgrammingMode(diagProtocol) {
  if (diagProtocol === 'BMW-FAST') return true;
  if (!(await ms45Job('diagnose_mode', 'DEFAULT;PC9600')).ok) return false;
  return (await ms45Job('SET_PARAMETER', ';9600')).ok;
}

/**
 * Whether a flash job's status field is 1 (done); OKAY alone is not enough.
 * @param {{res: object}} r - From ms45Job.
 * @param {string} field
 * @returns {boolean}
 */
function _ms45ResultIsOne(r, field) {
  return _ms45Field(r.res, field) === '1';
}

/**
 * After a flash: back to normal comms, check the signature, reset.
 * @param {'Programm'|'Daten'} area
 * @param {boolean} resetEcu - Only on the session's last partition.
 * @param {string} diagProtocol - DIAG_PROT_IST.
 * @param {(text: string) => void} [onStage]
 * @param {boolean} [runSignatureCheck=true] - false only when the valid marks were kept.
 * @returns {Promise<boolean>}
 */
async function ms45FinishFlash(
  area,
  resetEcu,
  diagProtocol,
  onStage,
  runSignatureCheck = true
) {
  const stage = onStage || (() => {});
  if (diagProtocol !== 'BMW-FAST') {
    if (!(await ms45Job('diagnose_mode', 'DEFAULT;PC9600')).ok) return false;
    if (!(await ms45Job('SET_PARAMETER', ';9600')).ok) return false;
  } else {
    if (area === 'Daten' && !(await ms45Job('diagnose_mode', 'DEFAULT')).ok)
      return false;
    if (!(await ms45Job('normaler_datenverkehr', 'ja;nein;ja')).ok)
      return false;
  }
  if (!(await ms45Job('FLASH_PROGRAMMIER_STATUS_LESEN', '')).ok) return false;
  if (runSignatureCheck) {
    stage('Checking signature');
    if (!(await ms45Job('FLASH_SIGNATUR_PRUEFEN', `${area};64`)).ok) {
      stage('Signature check failed');
      await ms45Reset();
      return false;
    }
  } else {
    // kept marks fail the check; the reboot proves the program instead
    stage('Skipping signature check (the valid marks were kept)');
  }
  const after = await ms45Job('FLASH_PROGRAMMIER_STATUS_LESEN', '');
  if (!after.ok) return false;
  if (!resetEcu) return true;
  if (!_ms45ResultIsOne(after, 'FLASH_PROGRAMMIER_STATUS')) {
    const status = _ms45Field(after.res, 'FLASH_PROGRAMMIER_STATUS') || '?';
    const text = _ms45Field(after.res, 'FLASH_PROGRAMMIER_STATUS_TEXT');
    stage(
      `The DME is not back to normal operation: programming status ${status}${text ? ` (${text})` : ''}`
    );
    await ms45Reset();
    return false;
  }
  stage('Resetting ECU');
  return ms45Reset();
}

/**
 * Reset the DME and drop its session so the next job opens a fresh one.
 * @returns {Promise<boolean>}
 */
async function ms45Reset() {
  const ok = (await ms45Job('STEUERGERAETE_RESET', '')).ok;
  if (typeof webDropSession === 'function') webDropSession(MS45_SGBD);
  return ok;
}

function _ms45Le32(v) {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

/**
 * Erase exactly this range.
 * @param {number} blockStart - DME address (0x2040000 ...).
 * @param {number} blockLength
 * @param {(text: string) => void} [onStage] - Told why on failure.
 * @returns {Promise<boolean>}
 */
async function ms45Erase(blockStart, blockLength, onStage) {
  const cmd = new Uint8Array(22);
  cmd[0] = 1;
  cmd[4] = 0xfe;
  cmd.set(_ms45Le32(blockLength), 13);
  cmd.set(_ms45Le32(blockStart), 17);
  const r = await ms45Job('flash_loeschen', cmd);
  if (!r.ok) return false;
  if (!_ms45ResultIsOne(r, 'FLASH_LOESCHEN_STATUS')) {
    onStage &&
      onStage(
        `The DME did not erase 0x${blockStart.toString(16).toUpperCase()}: erase status ` +
          `${_ms45Field(r.res, 'FLASH_LOESCHEN_STATUS') || 'missing'}`
      );
    return false;
  }
  return true;
}

/** Most data one flash_schreiben telegram carries. */
const MS45_FLASH_SEGMENT = 0xfd;

/**
 * Runs of segments that aren't all 0xFF (erased flash already reads 0xFF).
 * Never let a run reach past the block.
 * @param {Uint8Array} toFlash
 * @param {number} [seg=0xFD]
 * @returns {{from: number, length: number}[]}
 */
function ms45FlashRuns(toFlash, seg = MS45_FLASH_SEGMENT) {
  const runs = [];
  let run = null;
  for (let at = 0; at < toFlash.length; at += seg) {
    const end = Math.min(at + seg, toFlash.length);
    let blank = true;
    for (let i = at; i < end; i++) {
      if (toFlash[i] !== 0xff) {
        blank = false;
        break;
      }
    }
    if (blank) {
      run = null;
    } else if (run) {
      run.length = end - run.from;
    } else {
      run = { from: at, length: end - at };
      runs.push(run);
    }
  }
  return runs;
}

/**
 * Argument for flash_schreiben_adresse / flash_schreiben_ende.
 * @param {number} start - DME address.
 * @param {number} length
 * @returns {Uint8Array}
 */
function _ms45RangeArg(start, length) {
  const arg = new Uint8Array(22);
  arg[0] = 1;
  arg[21] = 3;
  arg.set(_ms45Le32(length), 13);
  arg.set(_ms45Le32(start), 17);
  return arg;
}

/**
 * Write a block, one download range per non-blank run; a failure resets the DME.
 * @param {Uint8Array} toFlash
 * @param {number} blockStart - DME address.
 * @param {number} blockEnd - DME address, inclusive.
 * @param {{onProgress?: (pct: number) => void, onStage?: (text: string) => void, onNote?: (text: string) => void, abort?: AbortSignal}} [opts]
 * @returns {Promise<boolean>}
 */
async function ms45FlashBlock(toFlash, blockStart, blockEnd, opts = {}) {
  const stage = opts.onStage || (() => {});
  const note = opts.onNote || (() => {});
  const total = blockEnd - blockStart + 1;
  if (toFlash.length < total) {
    stage(`Flash image is ${toFlash.length} bytes for a ${total}-byte block`);
    return false;
  }
  if (toFlash.length > total) toFlash = toFlash.subarray(0, total);
  const progress = (done) => {
    opts.onProgress &&
      opts.onProgress(Math.floor((done * 100) / Math.max(1, total - 1)));
  };
  const runs = ms45FlashRuns(toFlash);
  const sending = runs.reduce((n, r) => n + r.length, 0);
  const skipped = Math.ceil((total - sending) / MS45_FLASH_SEGMENT);
  if (skipped)
    note(
      `Skipping ${skipped} blank (0xFF) blocks of ${Math.ceil(total / MS45_FLASH_SEGMENT)}: ${runs.length} download range${runs.length === 1 ? '' : 's'}`
    );
  let garblesFrom =
    (typeof webBus !== 'undefined' && webBus && webBus.garbles) || 0;
  for (const run of runs) {
    garblesFrom = await ms45MaybeStepDown(garblesFrom, stage);
    const rangeArg = _ms45RangeArg(blockStart + run.from, run.length);
    if (!(await ms45Job('flash_schreiben_adresse', rangeArg)).ok) {
      stage('Failed to set flash address');
      return false;
    }
    let at = run.from;
    const runEnd = run.from + run.length;
    while (at < runEnd) {
      if (opts.abort && opts.abort.aborted) throw new Error('cancelled');
      const seg = Math.min(MS45_FLASH_SEGMENT, runEnd - at);
      const address = blockStart + at;
      const header = new Uint8Array(21);
      header[0] = 1;
      header[13] = seg;
      header.set(_ms45Le32(address), 17);
      const telegram = _ms45Concat([
        header,
        toFlash.subarray(at, at + seg),
        Uint8Array.from([3]),
      ]);
      const r = await ms45Job('flash_schreiben', telegram);
      if (!r.ok || !_ms45ResultIsOne(r, 'FLASH_SCHREIBEN_STATUS')) {
        const why = r.ok
          ? ` (write status ${_ms45Field(r.res, 'FLASH_SCHREIBEN_STATUS') || 'missing'})`
          : '';
        stage(
          `Flash failed at 0x${address.toString(16).toUpperCase()}${why}. Resetting DME.`
        );
        if (!(await ms45Reset())) stage('Error Resetting ECU');
        return false;
      }
      at += seg;
      progress(at);
    }
    if (!(await ms45Job('flash_schreiben_ende', rangeArg)).ok) {
      stage('Failed to end flash job');
      return false;
    }
  }
  progress(total - 1);
  return true;
}

if (typeof window !== 'undefined') {
  Object.assign(window, {
    MS45_SGBD,
    MS45_FULL_FLASH_LENGTH,
    MS45_MPC_LENGTH,
    MS45_CAL_START,
    MS45_CAL_LENGTH,
    MS45_PROGRAM_START,
    ms45Crc32,
    ms45Checksums,
    ewsDelete,
    ms45ExchangeFile,
    ms45Job,
    ms45SetJobTrace,
    ms45Identify,
    ms45ReadMemory,
    ms45ReadCarBytes,
    ms45SecurityAccess,
    ms45Login,
    ms45LeaveProgrammingMode,
    ms45FinishFlash,
    ms45Erase,
    ms45FlashBlock,
    ms45FlashRuns,
    ms45AifFields,
    ms45ReadAscii,
    ms45VerifyParameterMatch,
    ms45VerifyProgramMatch,
    ms45VerifyFlashMpcMatch,
  });
}
/**
 * Send function for LiveTune: raw KWP2000 telegrams under the bus lock; null on silence.
 * @param {{waitMs?: number, wireMs?: number}} [timing] - Filled per telegram: bus wait and wire time.
 * @returns {(data: number[]) => Promise<number[]|Uint8Array|null>}
 */
function ms45LiveTuneSender(timing) {
  if (
    typeof webBusRawExchange !== 'function' ||
    typeof withBusLock !== 'function'
  )
    throw new Error('the K-line bus is not available');
  return (data, opts) => {
    const askedAt = Date.now();
    return withBusLock(async () => {
      const gotBusAt = Date.now();
      if (timing) {
        timing.waitMs = gotBusAt - askedAt;
        timing.wireMs = 0;
      }
      try {
        return await _ms45RawTelegram(data, opts || {});
      } finally {
        if (timing) timing.wireMs = Date.now() - gotBusAt;
      }
    });
  };
}

/**
 * One raw telegram and its answer's data; the caller holds the bus.
 * @param {number[]|Uint8Array} data - Service and bytes.
 * @returns {Promise<number[]|Uint8Array|null>} null on silence.
 */
async function _ms45RawTelegram(data, opts = {}) {
  await switchSession(MS45_SGBD);
  let comm = sessionFor(MS45_SGBD).comm;
  if (!comm) {
    // run a cheap job to get the wire settings
    await webRunJob(MS45_SGBD, 'aif_lesen', '', {
      exchange: (out, c) => webBusRawExchange(out, c),
    });
    comm = sessionFor(MS45_SGBD).comm;
  }
  if (!comm) throw new Error('the MS45 session has no wire parameters yet');
  const out = [0xb8, 0x12, 0xf1, data.length, ...data];
  // never resend the save: a second one reverts the value
  const isSave = data[0] === 0x2c && data[1] === 0x6c && data[2] === 0x05;
  // opts: noRetransmit for telegrams with no answer; timeout to wait longer
  const noTx = !!(opts && opts.noRetransmit);
  let txComm = isSave || noTx ? { ...comm, noRetransmit: true } : comm;
  if (opts && opts.timeout) {
    txComm = { ...txComm, timeout: opts.timeout };
  }
  let frame;
  try {
    frame = await webBusRawExchange(out, txComm);
  } catch (e) {
    if (e && e.ifh === 'IFH-0009') return null; // silence
    throw e;
  }
  if (!frame || frame.length < 5) return null;
  // B8 F1 12 <len> <data...> <xor>
  const len = frame[3];
  return frame.slice(4, 4 + len);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MS45_SGBD,
    ms45LiveTuneSender,
    MS45_FULL_FLASH_LENGTH,
    MS45_MPC_LENGTH,
    MS45_CAL_START,
    MS45_CAL_LENGTH,
    MS45_PROGRAM_START,
    ms45Crc32,
    ms45Checksums,
    ewsDelete,
    ms45ExchangeFile,
    ms45Job,
    ms45SetJobTrace,
    ms45Identify,
    ms45ReadMemory,
    ms45ReadCarBytes,
    ms45SecurityAccess,
    ms45Login,
    ms45LeaveProgrammingMode,
    ms45FinishFlash,
    ms45Erase,
    ms45FlashBlock,
    ms45FlashRuns,
    ms45AifFields,
    ms45ReadAscii,
    ms45VerifyParameterMatch,
    ms45VerifyProgramMatch,
    ms45VerifyFlashMpcMatch,
  };
}
