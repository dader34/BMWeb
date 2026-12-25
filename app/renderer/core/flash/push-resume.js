// Resumable flash push: brings a span to its target from whatever state the
// DME is in after a dropped link or power cut. Bench only.
//
// - Never program over bits a torn write can't explain; erase instead.

const pushWire =
  typeof fastFlashWire !== 'undefined'
    ? fastFlashWire
    : require('./fast-flasher-wire.js').fastFlashWire;

const PR_CHUNK = 0x1000;
/** Full-erase restarts allowed for a chunk that won't take. */
const PR_RESTARTS = 2;

/**
 * Find the first differing chunk by searching cumulative CRCs.
 * @param {object} client
 * @param {number} base - The span's ext offset.
 * @param {Uint8Array} data - Target bytes.
 * @param {number} chunk
 * @returns {Promise<{k: number, probes: number}>} k is n when all match.
 */
async function prFirstUnpushed(client, base, data, chunk) {
  const crc = pushWire.crc32;
  const n = data.length / chunk;
  let done = 0;
  let step = 1;
  let span = n; // [0,done) matches; (done,span) holds a miss
  let probes = 0;
  while (done < n) {
    const k = Math.min(done + step, n);
    probes++;
    const want = crc(data.subarray(0, k * chunk)) >>> 0;
    if ((await client.sectorQuery(base, k * chunk)) >>> 0 === want) {
      done = k;
      step *= 2;
    } else {
      span = k;
      break;
    }
  }
  if (done >= n) return { k: n, probes };
  while (span - done > 1) {
    const mid = (done + span) >> 1;
    probes++;
    const want = crc(data.subarray(0, mid * chunk)) >>> 0;
    if ((await client.sectorQuery(base, mid * chunk)) >>> 0 === want) {
      done = mid;
    } else {
      span = mid;
    }
  }
  return { k: done, probes };
}

/**
 * Bring the span to `data`, sending only what is missing.
 * @param {object} client - fastFlashWire.Client on an open link.
 * @param {{base: number, data: Uint8Array, marks?: 0|1|null, chunk?: number}} spec
 *   marks: 0 burns the cal marks when done, 1 the program's, null skips.
 * @param {{stage: (s: string) => void, progress: (pct: number) => void, note: (msg: string) => void}} cb
 * @returns {Promise<{sent: number, erased: boolean, verdict: string}>}
 * @throws {Error} When a freshly erased chunk keeps refusing, or on a wire error.
 */
async function prPush(client, spec, cb) {
  const chunk = spec.chunk || PR_CHUNK;
  const { base, data } = spec;
  if (data.length === 0 || data.length % chunk)
    throw new Error(
      `the push span must be a multiple of ${chunk} bytes (got ${data.length})`
    );
  const crc = pushWire.crc32;
  const n = data.length / chunk;
  const blank = crc(new Uint8Array(chunk).fill(0xff)) >>> 0;
  let sent = 0;
  let erased = false;
  let verdict;
  let restarts = 0;

  const erase = async () => {
    cb.note(`erasing the sector at 0x${base.toString(16)}`);
    await client.erase(base);
    erased = true;
  };

  // last chunk: done, blank (find resume point) or old (erase)
  const tail = data.subarray((n - 1) * chunk);
  const tailCrc =
    (await client.sectorQuery(base + (n - 1) * chunk, chunk)) >>> 0;
  let k;
  // A matching last chunk says nothing about the chunks before it.
  if (
    tailCrc !== blank &&
    tailCrc === crc(tail) >>> 0 &&
    (await client.sectorQuery(base, data.length)) >>> 0 === crc(data) >>> 0
  ) {
    verdict = 'push complete';
    k = n;
  } else if (tailCrc === blank) {
    const r = await prFirstUnpushed(client, base, data, chunk);
    if (r.k >= n) {
      verdict = `push complete (${r.probes} probes)`;
      k = n;
    } else {
      // a torn write only has bits the target also clears
      const at = base + r.k * chunk;
      const have = await client.read(at, chunk);
      const want = data.subarray(r.k * chunk, (r.k + 1) * chunk);
      let torn = true;
      for (let i = 0; i < chunk; i++)
        if ((have[i] & want[i]) !== want[i]) {
          torn = false;
          break;
        }
      if (torn) {
        verdict = `erased, resume at chunk ${r.k} (${r.probes} probes)`;
        k = r.k;
      } else {
        cb.note(
          `chunk ${r.k} holds bits the target does not: a full erase, not a resume`
        );
        verdict = 'foreign content -> erase';
        await erase();
        k = 0;
      }
    }
  } else {
    verdict = 'old content -> erase';
    await erase();
    k = 0;
  }
  cb.note(`the DME says: ${verdict}`);

  cb.stage(k >= n ? 'Confirming the push' : 'Pushing');
  while (k < n) {
    const piece = data.subarray(k * chunk, (k + 1) * chunk);
    try {
      await client.chunk(base + k * chunk, piece);
    } catch (e) {
      if (!(e instanceof pushWire.Nak && e.reason === 4)) throw e;
      restarts++;
      if (restarts > PR_RESTARTS)
        throw new Error(
          `the DME refused chunk ${k} (the bytes would not take) again after a full erase: ` +
            'the chip is not programming as erased. Nothing more was written.',
          { cause: e }
        );
      cb.note(
        `chunk ${k} would not take -> full erase, restart (${restarts}/${PR_RESTARTS})`
      );
      await erase();
      k = 0;
      sent = 0;
      continue;
    }
    sent++;
    k++;
    cb.progress(Math.floor((k * 100) / n));
  }

  await client.verify(base, data.length, crc(data) >>> 0);
  if (spec.marks !== null && spec.marks !== undefined)
    await client.marks(spec.marks);
  return { sent, erased, verdict };
}

const pushResume = {
  CHUNK: PR_CHUNK,
  RESTARTS: PR_RESTARTS,
  firstUnpushed: prFirstUnpushed,
  push: prPush,
};

if (typeof window !== 'undefined') {
  window.pushResume = pushResume;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { pushResume };
}
