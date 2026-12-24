// Starts the fast flasher on an MS45 with its stock loader, over KWP, with no
// bootstrap and no reset. triggerFire stages a small receiver in RAM and
// starts it; the caller then uploads the flasher itself at 115200 baud
// (triggerUploadFrame, fastFlashWire link.upload).
//
// - The DME needs the one-time unlock first (boot markers MARKER1 and MARKER2
//   blank). The caller reads them and passes the result in `cb.markers`.
// - Never call the flasher's ee_write here: its module is not in flash.
// - `sender` takes and returns KWP data bytes, null for silence (ms45LiveTuneSender).
/* exported triggerWire */

const trigBytes =
  typeof bytes !== 'undefined' ? bytes : require('../bytes/index.mjs');

/** The loader's RAM layout and the staged image's places in it. */
const TRIGGER = {
  DESC: 0x3fa104, // the loader's table-A descriptor pool
  D_ENTRY: 0x3fa174, // the entry branch, which the loader calls
  STUB_AT: 0x3fbaa0, // the receiver: above the uploaded body, inside the pool
  SRAM_BASE: 0x3f9800, // where the body runs
  POOL_END: 0x3fc003, // table-A pool range, inclusive
  // The write enable: an erase the loader refuses. It stops the DME program
  // and erases nothing.
  ENABLE_AT: 0x3f9800,
  ENABLE_LEN: 0x80,
  CHUNK: 249, // 6 telegram bytes + chunk <= the length byte's 255
  BODY_WORDS: 2136, // the body's size; re-test the trigger on the emulator when it changes
  EE_MODULE_AT: 0xffa00, // the ee_write module's place in the blob: the body ends below it
  MARKER1: 0x1f9c2, // the boot-sector markers the one-time unlock blanks
  MARKER2: 0x1fb18,
  MTOS_SEED: 0x4d544f53, // 'MTOS', big-endian: the gate CRC's seed
  BODY_IN_BLOB: 0xfd500, // where the body starts in the bootstrap blob
};

/** The staged image must end below this. */
const TRIGGER_POOL_WARN = 0x3fb0e0;

// The RSA signature the loader checks when arming: the MD5 of an empty string,
// signed with key slot 6.
const MTOS_DESC_SIG = new Uint8Array([
  0xdb, 0xa0, 0xf1, 0x95, 0xd8, 0x50, 0x07, 0xcd, 0xc3, 0x4a, 0xef, 0x38, 0xee,
  0x66, 0xb4, 0x21, 0x57, 0xa4, 0x9a, 0x34, 0xee, 0x35, 0x74, 0xeb, 0x4c, 0xcb,
  0x7e, 0xd3, 0x2e, 0xef, 0x50, 0x06, 0x72, 0xd8, 0x14, 0x8f, 0x3e, 0xea, 0xc0,
  0xe8, 0x8c, 0x08, 0xd5, 0x73, 0xdf, 0xe9, 0xae, 0xba, 0x22, 0x05, 0x7c, 0xb8,
  0x5e, 0x33, 0x4e, 0x5f, 0xfc, 0xfb, 0x9a, 0xe4, 0x78, 0x5a, 0xc8, 0xb2,
]);

/**
 * The receiver staged at STUB_AT: it takes one upload frame
 * (triggerUploadFrame) at 115200 8E1 into SRAM_BASE, checks its sum and jumps
 * to it. On a bad frame it waits for another.
 * @returns {{entry: number, words: number[]}}
 */
function triggerReceiver() {
  return {
    // b STUB_AT, relative from D_ENTRY
    entry: 0x48000000 | ((TRIGGER.STUB_AT - TRIGGER.D_ENTRY) & 0x03fffffc),
    words: [
      0x7cc000a6, 0x54c6045e, 0x7cc00124, 0x4c00012c, 0x3e20002f, 0x6231c00e,
      0x3a40556c, 0x3a60aa39, 0x3f800030, 0x639c500c, 0x3fa00030, 0x63bd500e,
      0x3fc00030, 0x63de5008, 0x3860000b, 0xb07e0000, 0x3c600030, 0x6063500a,
      0x3880060c, 0xb0830000, 0x480000bd, 0x280300a5, 0x4082fff8, 0x480000b1,
      0x2803005a, 0x41820010, 0x280300a5, 0x4182fff0, 0x4bffffe0, 0x48000099,
      0x2803ffff, 0x4182ffd4, 0x5474442e, 0x48000089, 0x2803ffff, 0x4182ffc4,
      0x7e941b78, 0x28140000, 0x4182ffb8, 0x281422a0, 0x4181ffb0, 0x3ea0003f,
      0x62b59800, 0x3ac00000, 0x3af40000, 0x48000059, 0x2803ffff, 0x4182ff94,
      0x98750000, 0x3ab50001, 0x7ed61a14, 0x36f7ffff, 0x4082ffe4, 0x48000039,
      0x2803ffff, 0x4182ff74, 0x5478442e, 0x48000029, 0x2803ffff, 0x4182ff64,
      0x7f181b78, 0x72d6ffff, 0x7c76c050, 0x28030000, 0x4082ff50, 0x4c00012c,
      0x483f9802, 0x3c600001, 0x6063bd50, 0xa09c0000, 0x70840040, 0x40820020,
      0xb2510000, 0xb2710000, 0x3463ffff, 0x4082ffe8, 0x3c600000, 0x6063ffff,
      0x4e800020, 0xa07d0000, 0x706300ff, 0x4e800020,
    ],
  };
}

/**
 * The staged image: the descriptor and entry branch, and the receiver as a
 * second piece. The body is only checked for size.
 * @param {Uint8Array} body - The fast-flash body.
 * @param {string} [partNo] - The DME's own part number, six characters:
 *   "004457" (MS45.1) or "004456" (MS45.0). With the wrong one the loader
 *   does not run the image.
 * @returns {{img: Uint8Array, stub: Uint8Array, crc: number, end: number}}
 * @throws {Error} When the body would overrun the receiver, or the part
 *   number is not six characters.
 */
function triggerImage(body, partNo = '004457') {
  const id = String(partNo).slice(0, 6);
  if (id.length !== 6)
    throw new Error(
      `the MTOS part number must be six characters, got "${partNo}"`
    );
  if (body.length % 4)
    throw new Error('the body is not a whole number of words');
  if (TRIGGER.SRAM_BASE + body.length > TRIGGER.STUB_AT)
    throw new Error(
      `the body (${body.length} B from 0x${TRIGGER.SRAM_BASE.toString(16)}) would overwrite the receiver at 0x${TRIGGER.STUB_AT.toString(16)}`
    );
  const recv = triggerReceiver();
  const codeLen = 4 + 0x40;
  const end = TRIGGER.D_ENTRY + codeLen - 1;
  const code = new Uint8Array(codeLen); // entry branch + the zero gap
  trigBytes.putBe32(code, 0, recv.entry);
  const crc = trigBytes.crc32Mpeg2(code, TRIGGER.MTOS_SEED) >>> 0;
  const img = new Uint8Array(0x70 + codeLen);
  trigBytes.putBe32(img, 0x00, 0x10); // version
  img.set(MTOS_DESC_SIG, 0x04);
  trigBytes.putBe32(img, 0x48, 1); // the first-0xFA gate
  trigBytes.putBe32(img, 0x58, crc);
  trigBytes.putBe32(img, 0x5e, TRIGGER.D_ENTRY); // range start (unaligned by design)
  trigBytes.putBe32(img, 0x62, end); // range end
  img.set(
    Array.from(`${id}MTOS`, (c) => c.charCodeAt(0)),
    0x66
  );
  img.set(code, 0x70);
  const stub = new Uint8Array(recv.words.length * 4);
  recv.words.forEach((w, i) => trigBytes.putBe32(stub, 4 * i, w));
  return { img, stub, crc, end };
}

/**
 * The upload frame for the receiver: A5 5A, u16be length, the body, u16be sum
 * of the body.
 * @param {Uint8Array} body
 * @returns {Uint8Array}
 */
function triggerUploadFrame(body) {
  let sum = 0;
  for (const b of body) sum = (sum + b) & 0xffff;
  const f = new Uint8Array(4 + body.length + 2);
  f[0] = 0xa5;
  f[1] = 0x5a;
  f[2] = (body.length >> 8) & 0xff;
  f[3] = body.length & 0xff;
  f.set(body, 4);
  f[4 + body.length] = sum >> 8;
  f[5 + body.length] = sum & 0xff;
  return f;
}

/**
 * The flasher body alone, out of a bootstrap blob; gaps between runs are blank.
 * Refuses a body of another size than BODY_WORDS.
 * @param {{runs: [number, string][]}} blob - A fastFlasherBlob.
 * @returns {Uint8Array}
 * @throws {Error} When the blob's body does not match BODY_WORDS.
 */
function triggerBodyFromBlob(blob) {
  const have = new Map(); // byte offset -> byte, only what the runs cover
  let end = 0; // end of the last run below the ee_write module
  for (const [at, hex] of blob.runs) {
    if (at >= TRIGGER.EE_MODULE_AT) continue;
    end = Math.max(end, at + hex.length / 2);
    for (let i = 0; i < hex.length; i += 2)
      have.set(at + i / 2, parseInt(hex.slice(i, i + 2), 16));
  }
  const at = TRIGGER.BODY_IN_BLOB;
  const want = TRIGGER.BODY_WORDS * 4;
  if (end - at !== want)
    throw new Error(
      `the blob's body is ${end - at} B, the proof staged ${want} B -- ` +
        're-run ms45-emu trigger_flasher and update BODY_WORDS'
    );
  const body = new Uint8Array(want);
  for (let i = 0; i < want; i++)
    body[i] = have.has(at + i) ? have.get(at + i) : 0xff;
  return body;
}

/**
 * An erase region as 31 02 takes it: address bytes 2, 1, 0, then byte 3, then
 * a 3-byte length.
 * @param {number} start - Start, KWP window address.
 * @param {number} length - Length.
 * @returns {number[]}
 */
function triggerRegion(start, length) {
  return [
    (start >> 16) & 0xff,
    (start >> 8) & 0xff,
    start & 0xff,
    (start >> 24) & 0xff,
    (length >> 16) & 0xff,
    (length >> 8) & 0xff,
    length & 0xff,
  ];
}

/**
 * The 3D telegrams that write the pieces to RAM, in order.
 * @param {...[Uint8Array, number]} pieces - (bytes, pool address) pairs.
 * @returns {number[][]}
 */
function triggerStageTelegrams(...pieces) {
  const tgs = [];
  for (const [data, at] of pieces) {
    for (let off = 0; off < data.length; off += TRIGGER.CHUNK) {
      const chunk = data.slice(off, off + TRIGGER.CHUNK);
      const a = at + off;
      tgs.push([
        0x3d,
        (a >> 16) & 0xff,
        (a >> 8) & 0xff,
        a & 0xff,
        0x00,
        chunk.length,
        ...chunk,
      ]);
    }
  }
  return tgs;
}

/** @returns {string} The NRC text for a 7F answer, or ''. */
function _triggerNrc(r) {
  if (!r || r[0] !== 0x7f || r.length < 3) return '';
  const nrc = r[2];
  const known = {
    0x10: 'general reject',
    0x11: 'service not supported',
    0x12: 'sub-function not supported',
    0x22: 'conditions not correct',
    0x23: 'routine not complete / busy',
    0x31: 'out of range',
    0x33: 'security refused',
    0x72: 'programming error',
    0x78: 'response pending',
  }[nrc];
  return (
    ` the DME refused it (7F ${r[1].toString(16).padStart(2, '0')} ` +
    `${nrc.toString(16).padStart(2, '0')}` +
    `${known ? `: ${known}` : ''})`
  );
}

/**
 * Stage the receiver and start it. Afterwards the flasher owns the line: the
 * caller's next step is the upload, not another KWP request.
 * @param {(data: number[]) => Promise<number[]|Uint8Array|null>} sender
 * @param {Uint8Array} body - The fast-flash body (triggerBodyFromBlob).
 * @param {{stage?: (s: string) => void, note?: (s: string) => void,
 *   progress?: (n: number, total: number) => void, partNo?: string,
 *   markers?: {unlocked: boolean, note?: string}}} [cb] - markers: whether
 *   the boot markers read blank; `unlocked: false` refuses before anything
 *   is sent. partNo: see triggerImage.
 * @returns {Promise<{replied: number[]|Uint8Array|null}>}
 * @throws {Error} When a step is refused or answered unexpectedly.
 */
async function triggerFire(sender, body, cb = {}) {
  const stage = cb.stage || (() => {});
  const note = cb.note || (() => {});
  if (cb.markers) {
    stage('Checking the one-time unlock');
    if (!cb.markers.unlocked) {
      throw new Error(
        'this DME still carries its stock boot markers -- the one-time ' +
          'unlock has not been delivered, and the fire would be refused. ' +
          'Nothing was sent.'
      );
    }
    note(
      cb.markers.note || 'the boot markers read blank: the unlock is in place'
    );
  }

  stage('Opening the programming session (no login)');
  let r = await sender([0x10, 0x86]);
  if (!r || r[0] !== 0x50)
    throw new Error(
      `10 86 did not open the session${_triggerNrc(r) || ' (no answer)'}`
    );

  stage('Stopping the DME program (the write enable, nothing erased)');
  r = await sender([
    0x31,
    0x02,
    ...triggerRegion(TRIGGER.ENABLE_AT, TRIGGER.ENABLE_LEN),
  ]);
  // The refusal 7F 31 22 is the expected answer; stop on anything else.
  if (!r || r[0] !== 0x7f || r[1] !== 0x31 || r[2] !== 0x22)
    throw new Error(
      `the write enable was not answered as expected (${r ? Array.from(r, (x) => x.toString(16).padStart(2, '0')).join(' ') : 'no answer'})`
    );

  const image = triggerImage(body, cb.partNo);
  const tgs = triggerStageTelegrams(
    [image.img, TRIGGER.DESC],
    [image.stub, TRIGGER.STUB_AT]
  );
  stage(`Staging the fast flasher (${tgs.length} chunks)`);
  let done = 0;
  for (const tg of tgs) {
    r = await sender(tg);
    if (!r || r[0] !== 0x7d)
      throw new Error(
        `staging chunk ${done + 1}/${tgs.length} was not accepted` +
          `${_triggerNrc(r) || ' (no answer)'}`
      );
    done++;
    if (cb.progress) cb.progress(done, tgs.length);
  }

  // The first 31 FA checks the signature, the second runs the staged code.
  stage('Arming the fast flasher');
  r = await sender([0x31, 0xfa]);
  if (!r || r[0] !== 0x71)
    throw new Error(`the arm was refused${_triggerNrc(r) || ' (no answer)'}`);

  stage('Firing');
  // The staged code takes the line at once, so no clean answer comes: a garbled
  // or missing one is expected. Only a real 7F refusal is a failure.
  r = null;
  try {
    // never resend the fire; a refusal comes back well within 400 ms
    r = await sender([0x31, 0xfa], { noRetransmit: true, timeout: 400 });
  } catch (e) {
    note(
      `fire sent; the client's 9600 read saw ${e && e.message ? e.message : 'garbage'} (the body is answering at 115200 now)`
    );
  }
  if (r && r[0] === 0x7f)
    throw new Error(`the fire was refused${_triggerNrc(r)}`);
  note(
    r
      ? 'armed and fired (71 FA answered; the body has the line)'
      : 'fired (the body has the line)'
  );
  return { replied: r };
}

const triggerWire = {
  TRIGGER,
  TRIGGER_POOL_WARN,
  triggerReceiver,
  triggerImage,
  triggerUploadFrame,
  triggerBodyFromBlob,
  triggerRegion,
  triggerStageTelegrams,
  triggerFire,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { triggerWire };
}
