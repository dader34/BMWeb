// GS8.60.4 transmission (ZF 5HP19): calibration and program write, and the
// reads. Shares the GS20's wire code in gs20.js.
//
// - Stock software answers a read of the whole 512 KB, boot block included.
// - Never write the boot block: it keeps a failed write recoverable.
// - The program goes first; its calibration follows.
// - The program and the calibration must belong together.
/* exported GS8604_FULL_LENGTH, GS8604_CAL_ADDRESS, GS8604_PROGRAM_ADDRESS, GS8604_PROGRAM_LENGTH, GS8604_UNIT, gs8604Checksum, gs8604DatenFile, gs8604IsPart, gs8604CheckImage, gs8604ReadFull, gs8604ReadWritesLeft, gs8604WriteProgram, gs8604ProgramChecksum */

const GS8604_FULL_LENGTH = 0x80000;
const GS8604_CAL_ADDRESS = 0x70000;
const GS8604_CAL_LENGTH = 0x10000;
const GS8604_PROGRAM_ADDRESS = 0x8000;
const GS8604_PROGRAM_LENGTH = 0x68000;
/** The program's reference, e.g. "B223K_0522C0"; its checksum ends here. */
const GS8604_PROGRAM_REF_AT = 0x67f7c;
const GS8604_PROGRAM_CRC_AT = 0x67ffe;
/** The calibration's reference; its checksum ends here. */
const GS8604_CAL_REF_AT = 0xffce;
const GS8604_CAL_CRC_AT = 0xfffe;
/** Characters of a calibration reference that name its program. */
const GS8604_PROGRAM_REF_LENGTH = 12;
/** Info block bytes holding the address of the write size limit. */
const GS8604_INFO_LIMIT_AT = 66;
/** The boot block's logs of writes: 8-byte records, never erased. */
const GS8604_LOG_AT = { calibration: 0x4c50, program: 0x52e8 };
const GS8604_LOG_RECORDS = 211;
const GS8604_LOG_RECORD_LENGTH = 8;
/** Records one write uses. */
const GS8604_LOG_PER_WRITE = 4;
/** The boot block's list of programs; each finished program write adds one. */
const GS8604_PROGRAM_LIST_AT = 0x4420;
const GS8604_PROGRAM_LIST_ENTRIES = 60;
const GS8604_PROGRAM_LIST_ENTRY_LENGTH = 32;
/** Telegram bytes around the data of a write. */
const GS8604_WRITE_OVERHEAD = 9;

/** Part numbers a GS8.60.4 identifies with. */
const GS8604_PARTS = [
  '1423768',
  '7508732',
  '7512045',
  '7514265',
  '7515810',
  '7522980',
  '7548312',
];

/**
 * Whether an identified part number is a GS8.60.4.
 * @param {string} part
 * @returns {boolean}
 */
function gs8604IsPart(part) {
  return GS8604_PARTS.includes(String(part || '').trim());
}

/**
 * CRC-16/CCITT over a span, starting from 0.
 * @param {Uint8Array} data
 * @param {number} start
 * @param {number} end - Exclusive.
 * @returns {number}
 */
function _gs8604Crc(data, start, end) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++)
      crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc;
}

/**
 * The reference text at an offset, or null.
 * @param {Uint8Array} data
 * @param {number} at
 * @param {number} length
 * @returns {string|null}
 */
function _gs8604Reference(data, at, length) {
  const text = String.fromCharCode(...data.subarray(at, at + length));
  return /^B223K_\d{4}[0-9A-Z]+$/.test(text) ? text : null;
}

/**
 * The checksum calls gs20Checksum has, for one region.
 * @param {string} region
 * @param {number} length
 * @param {number} refAt - The checksum ends here.
 * @param {number} refLength
 * @param {number} crcAt
 */
function _gs8604ChecksumFor(region, length, refAt, refLength, crcAt) {
  const check = (data) => {
    if (!data || data.length !== length)
      throw new Error(
        `a GS8.60.4 ${region} is ${length / 1024} KB; this one is ${data ? data.length : 0} bytes`
      );
  };
  const sum = {
    /** @param {Uint8Array} data @returns {number} */
    compute(data) {
      check(data);
      return _gs8604Crc(data, 0, refAt);
    },
    /** @param {Uint8Array} data @returns {number} */
    stored(data) {
      check(data);
      return (data[crcAt] << 8) | data[crcAt + 1];
    },
    /** @param {Uint8Array} data @returns {boolean} */
    verify(data) {
      return sum.stored(data) === sum.compute(data);
    },
    /** A copy with the checksum corrected. @param {Uint8Array} data @returns {Uint8Array} */
    correct(data) {
      const out = Uint8Array.from(data);
      const crc = sum.compute(out);
      out[crcAt] = crc >> 8;
      out[crcAt + 1] = crc & 0xff;
      return out;
    },
    /** The reference, e.g. "B223K_0522C04128", or null. @param {Uint8Array} data @returns {string|null} */
    version(data) {
      if (!data || data.length !== length) return null;
      return _gs8604Reference(data, refAt, refLength);
    },
    /** The release as the transmission identifies it, e.g. "22", or null. @param {Uint8Array} data @returns {string|null} */
    release(data) {
      const version = sum.version(data);
      return version ? version.slice(8, 10) : null;
    },
  };
  return sum;
}

const gs8604Checksum = _gs8604ChecksumFor(
  'calibration',
  GS8604_CAL_LENGTH,
  GS8604_CAL_REF_AT,
  16,
  GS8604_CAL_CRC_AT
);
const gs8604ProgramChecksum = _gs8604ChecksumFor(
  'program',
  GS8604_PROGRAM_LENGTH,
  GS8604_PROGRAM_REF_AT,
  GS8604_PROGRAM_REF_LENGTH,
  GS8604_PROGRAM_CRC_AT
);

/** BMW .0DA and .0PA files for the GS8.60.4. */
const gs8604DatenFile = {
  /**
   * Decode a .0DA to the calibration image.
   * @param {string} text
   * @returns {Uint8Array}
   */
  decode(text) {
    return gs20DatenFile._decode(text, GS8604_CAL_ADDRESS, GS8604_CAL_LENGTH);
  },
  /**
   * Decode a .0PA to the program.
   * @param {string} text
   * @returns {Uint8Array}
   */
  decodeProgram(text) {
    return gs20DatenFile._decode(
      text,
      GS8604_PROGRAM_ADDRESS,
      GS8604_PROGRAM_LENGTH
    );
  },
  /**
   * The vehicle named in the header, or null.
   * @param {string} text
   * @returns {string|null}
   */
  readVehicle(text) {
    const m = /^;;K_F2:[ \t]*(\S.*?)[ \t]*\r?$/m.exec(String(text || ''));
    return m ? m[1] : null;
  },
};

/**
 * Check a full read's program and calibration.
 * @param {Uint8Array} image - 512 KB.
 * @returns {string|null} null when both checksums hold, else what is wrong.
 */
function gs8604CheckImage(image) {
  if (!image || image.length !== GS8604_FULL_LENGTH)
    return 'the image is not 512 KB';
  const wrong = [];
  if (
    !gs8604ProgramChecksum.verify(
      image.subarray(GS8604_PROGRAM_ADDRESS, GS8604_CAL_ADDRESS)
    )
  )
    wrong.push('program');
  if (!gs8604Checksum.verify(image.subarray(GS8604_CAL_ADDRESS)))
    wrong.push('calibration');
  return wrong.length ? `${wrong.join(' and ')} checksum does not match` : null;
}

/**
 * Writes a log still has room for.
 * @param {Uint8Array} log - The whole log area.
 * @returns {number|null} null when it does not look like the log.
 */
function gs8604WritesLeft(log) {
  let free = 0;
  for (let i = 0; i < GS8604_LOG_RECORDS; i++) {
    const at = i * GS8604_LOG_RECORD_LENGTH;
    const record = log.subarray(at, at + GS8604_LOG_RECORD_LENGTH);
    if (record.every((b) => b === 0xff)) free++;
    else if (free || record[0] !== 0xa5 || record[1] !== 0xa5) return null;
  }
  return Math.floor(free / GS8604_LOG_PER_WRITE);
}

/**
 * Read a span with plain memory reads.
 * @param {{readBytes: (address: number, length: number) => Promise<Uint8Array>}} from
 * @param {number} address
 * @param {number} length
 * @returns {Promise<Uint8Array>}
 */
async function _gs8604ReadSpan(from, address, length) {
  const out = new Uint8Array(length);
  for (let at = 0; at < length; at += Gs20CalReader.CHUNK) {
    const n = Math.min(Gs20CalReader.CHUNK, length - at);
    out.set(await from.readBytes(address + at, n), at);
  }
  return out;
}

/**
 * Read how many more times a region can be written.
 * @param {{readBytes: (address: number, length: number) => Promise<Uint8Array>}} from
 * @param {'calibration'|'program'} region
 * @returns {Promise<number|null>} null when unknown.
 */
async function _gs8604ReadLeft(from, region) {
  const left = gs8604WritesLeft(
    await _gs8604ReadSpan(
      from,
      GS8604_LOG_AT[region],
      GS8604_LOG_RECORDS * GS8604_LOG_RECORD_LENGTH
    )
  );
  if (left == null || region !== 'program') return left;
  const size = GS8604_PROGRAM_LIST_ENTRY_LENGTH;
  const list = await _gs8604ReadSpan(
    from,
    GS8604_PROGRAM_LIST_AT,
    GS8604_PROGRAM_LIST_ENTRIES * size
  );
  let free = 0;
  for (let at = 0; at < list.length; at += size)
    if (list.subarray(at, at + size).every((b) => b === 0xff)) free++;
  return Math.min(left, free);
}

/**
 * Read a reference off the transmission.
 * @param {Gs20CalWriter} writer
 * @param {number} address
 * @returns {Promise<{answered: boolean, blank: boolean, text: string|null}>}
 */
async function _gs8604ReadReference(writer, address) {
  const reply = await writer._exchange(
    [
      0x06,
      0x00,
      address >> 16,
      (address >> 8) & 0xff,
      address & 0xff,
      GS8604_PROGRAM_REF_LENGTH,
    ],
    GS20_NORMAL_TIMEOUT_MS,
    'program version',
    { allowAnyStatus: true }
  );
  const answered = ds2Status(reply) === DS2_STATUS.ok;
  const bytes = Uint8Array.from(
    answered ? reply.slice(3, 3 + GS8604_PROGRAM_REF_LENGTH) : []
  );
  return {
    answered,
    blank: answered && bytes.every((b) => b === 0xff),
    text: answered
      ? _gs8604Reference(bytes, 0, GS8604_PROGRAM_REF_LENGTH)
      : null,
  };
}

/**
 * Refuse a region that cannot be written again.
 * @param {Gs20CalWriter} writer
 * @param {'calibration'|'program'} region
 * @returns {Promise<void>}
 * @throws {Error} When no writes are left.
 */
async function _gs8604RequireLeft(writer, region) {
  const left = await _gs8604ReadLeft(writer, region);
  if (left === 0)
    throw new Error(
      `the transmission has no ${region} writes left. Nothing was erased`
    );
  if (left != null) writer._note(`${region} writes left: ${left}`);
}

/**
 * The largest write the transmission takes.
 * @param {Gs20CalWriter} writer
 * @returns {Promise<number>}
 * @throws {Error} When it does not report one.
 */
async function _gs8604WriteSize(writer) {
  const info = await writer.readInfo();
  const at = GS8604_INFO_LIMIT_AT;
  if (info.length < at + 3)
    throw new Error(
      'the transmission did not report its write size. Nothing was erased'
    );
  const limit = await writer.readBytes(
    (info[at] << 16) | (info[at + 1] << 8) | info[at + 2],
    2
  );
  // Even, so no write splits a flash word.
  const size = (limit[0] - GS8604_WRITE_OVERHEAD) & ~1;
  if (!(size >= 2))
    throw new Error(
      'the transmission reported no usable write size. Nothing was erased'
    );
  return size;
}

/** The program a calibration is made for. @param {string} version @returns {string} */
function _gs8604ProgramOf(version) {
  return version.slice(0, GS8604_PROGRAM_REF_LENGTH);
}

/** @type {TcuUnit} */
const GS8604_UNIT = {
  name: 'GS8.60.4',
  region: 'calibration',
  address: GS8604_CAL_ADDRESS,
  length: GS8604_CAL_LENGTH,
  checksum: gs8604Checksum,
  voltageScale: 16 / 198,
  reportsLastWrite: false,
  statusEndsWriting: true,
  sessionOptional: true,
  fastAfterErase: true,
  checksumCheckOptional: true,
  /**
   * Check the program on the transmission takes this calibration.
   * @param {Gs20CalWriter} writer
   * @param {Uint8Array} image
   * @returns {Promise<number>} The largest write the transmission takes.
   * @throws {Error} Before anything is erased.
   */
  async prepare(writer, image) {
    const wanted = gs8604Checksum.version(image);
    if (!wanted) throw new Error('this is not a GS8.60.4 calibration');
    const program = await _gs8604ReadReference(
      writer,
      GS8604_PROGRAM_ADDRESS + GS8604_PROGRAM_REF_AT
    );
    if (program.answered && program.text !== _gs8604ProgramOf(wanted))
      throw new Error(
        `the calibration is for program ${_gs8604ProgramOf(wanted)}, ` +
          `the transmission has ${program.text || 'no GS8.60.4 program'}. Nothing was erased`
      );
    await _gs8604RequireLeft(writer, 'calibration');
    return _gs8604WriteSize(writer);
  },
};

/**
 * The program region, checked together with the calibration it will run with.
 * @param {Uint8Array|null} calibration - Written next; null keeps the one on the transmission.
 * @returns {TcuUnit}
 */
function _gs8604ProgramUnit(calibration) {
  return {
    ...GS8604_UNIT,
    region: 'program',
    address: GS8604_PROGRAM_ADDRESS,
    length: GS8604_PROGRAM_LENGTH,
    checksum: gs8604ProgramChecksum,
    async prepare(writer, image) {
      const wanted = gs8604ProgramChecksum.version(image);
      if (!wanted) throw new Error('this is not a GS8.60.4 program');
      const running = await _gs8604ReadReference(
        writer,
        GS8604_PROGRAM_ADDRESS + GS8604_PROGRAM_REF_AT
      );
      if (!running.text && !running.blank)
        throw new Error(
          'the transmission did not identify as a GS8.60.4. Nothing was erased'
        );
      let version;
      if (calibration) version = gs8604Checksum.version(calibration);
      else
        version = (
          await _gs8604ReadReference(
            writer,
            GS8604_CAL_ADDRESS + GS8604_CAL_REF_AT
          )
        ).text;
      if (!version || _gs8604ProgramOf(version) !== wanted)
        throw new Error(
          `program ${wanted} needs a calibration made for it, ` +
            `${calibration ? 'the loaded one' : 'the one on the transmission'} is ` +
            `${version ? `for ${_gs8604ProgramOf(version)}` : 'not valid'}. Nothing was erased`
        );
      await _gs8604RequireLeft(writer, 'program');
      if (calibration) await _gs8604RequireLeft(writer, 'calibration');
      return _gs8604WriteSize(writer);
    },
  };
}

/**
 * Write a program, then the calibration made for it.
 * @param {Uint8Array} program - 416 KB; checksum corrected here.
 * @param {{confirmed: boolean, fast?: boolean, calibration?: Uint8Array|null, onStage?: (t: string) => void, onNote?: (t: string) => void, onProgress?: (p: number, what?: string) => void, abort?: AbortSignal, onTrace?: (t: string) => void}} opts -
 *   calibration: required unless the one on the transmission fits the program.
 * @returns {Promise<{checksumCorrected: boolean, volts: number|null}>}
 * @throws {Error} Carries `eraseStarted`, `programWritten` and `calibrationEraseStarted`.
 */
function gs8604WriteProgram(program, opts = {}) {
  if (!opts.confirmed)
    throw new Error(
      'a program write requires an explicit confirmation from the UI'
    );
  const stage = opts.onStage || (() => {});
  const note = opts.onNote || (() => {});
  const calibration = opts.calibration || null;
  return ds2WireSession(
    async (wire) => {
      const writer = new Gs20CalWriter(wire, {
        note,
        unit: _gs8604ProgramUnit(calibration),
      });
      const calWriter = new Gs20CalWriter(wire, {
        note,
        unit: GS8604_UNIT,
      });
      const run = {
        fast: opts.fast,
        onStage: stage,
        onProgress: opts.onProgress,
        abort: opts.abort,
      };
      let programWritten = false;
      try {
        await writer.openSession(opts.abort);
        const volts = await _gs20CheckBattery(writer, note);
        const result = await writer.write(program, {
          ...run,
          calibrationFollows: !!calibration,
        });
        programWritten = true;
        if (calibration)
          await calWriter.write(calibration, { ...run, afterProgram: true });
        return { ...result, volts };
      } catch (e) {
        if (e && typeof e === 'object') {
          e.eraseStarted = writer.eraseStarted;
          e.programWritten = programWritten;
          e.calibrationEraseStarted = calWriter.eraseStarted;
        }
        throw e;
      } finally {
        await _gs20BackToDefault(wire);
        await writer.closeSession();
      }
    },
    { trace: opts.onTrace }
  );
}

/**
 * Read how many more times the program and the calibration can be written.
 * @param {{fast?: boolean, onNote?: (t: string) => void, onTrace?: (t: string) => void}} [opts]
 * @returns {Promise<{program: number|null, calibration: number|null}>} null when unknown.
 */
function gs8604ReadWritesLeft(opts = {}) {
  const note = opts.onNote || (() => {});
  return ds2WireSession(
    async (wire) => {
      if (opts.fast !== false) await _gs20TryFast(wire, note);
      try {
        const reader = new Gs20CalReader(wire, {
          note,
          unit: GS8604_UNIT,
        });
        return {
          program: await _gs8604ReadLeft(reader, 'program'),
          calibration: await _gs8604ReadLeft(reader, 'calibration'),
        };
      } finally {
        await _gs20BackToDefault(wire);
      }
    },
    { trace: opts.onTrace }
  );
}

/**
 * Read the whole 512 KB off the transmission.
 * @param {{fast?: boolean, onStage?: (t: string) => void, onNote?: (t: string) => void, onProgress?: (p: number, what?: string) => void, abort?: AbortSignal, onTrace?: (t: string) => void}} [opts]
 * @returns {Promise<Uint8Array>}
 */
function gs8604ReadFull(opts = {}) {
  const stage = opts.onStage || (() => {});
  const note = opts.onNote || (() => {});
  return ds2WireSession(
    async (wire) => {
      if (opts.fast !== false) await _gs20TryFast(wire, note);
      try {
        stage('Reading Flash');
        const reader = new Gs20CalReader(wire, {
          note,
          unit: GS8604_UNIT,
        });
        const image = new Uint8Array(GS8604_FULL_LENGTH);
        for (let at = 0; at < image.length; at += Gs20CalReader.CHUNK) {
          const length = Math.min(Gs20CalReader.CHUNK, image.length - at);
          image.set(await reader.readBytes(at, length, opts.abort), at);
          if (opts.onProgress)
            opts.onProgress(Math.round(((at + length) * 100) / image.length));
        }
        return image;
      } finally {
        await _gs20BackToDefault(wire);
      }
    },
    { trace: opts.onTrace }
  );
}

if (typeof window !== 'undefined') {
  window.GS8604_UNIT = GS8604_UNIT;
  window.gs8604Checksum = gs8604Checksum;
  window.gs8604DatenFile = gs8604DatenFile;
  window.gs8604IsPart = gs8604IsPart;
  window.gs8604CheckImage = gs8604CheckImage;
  window.gs8604ReadFull = gs8604ReadFull;
  window.gs8604ProgramChecksum = gs8604ProgramChecksum;
  window.gs8604WriteProgram = gs8604WriteProgram;
  window.gs8604ReadWritesLeft = gs8604ReadWritesLeft;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GS8604_UNIT,
    GS8604_PARTS,
    GS8604_FULL_LENGTH,
    GS8604_CAL_ADDRESS,
    gs8604Checksum,
    gs8604DatenFile,
    gs8604IsPart,
    gs8604CheckImage,
    gs8604WritesLeft,
    gs8604ReadFull,
    gs8604ProgramChecksum,
    gs8604WriteProgram,
    gs8604ReadWritesLeft,
  };
}
