// Selector-5 login: gets programming rights from the stock MS45 loader so a
// stock DME can start the fast flasher in one session. The grant is RAM only.
//
// - The loader answers 71 08 even on failure; trust only VARIANT turning 5.
/* exported oneClick */

const OC = {
  // the slot-5 512-bit modulus
  N: 0xa11aaf573b4c04cf54b5ec854cd091c21db4edd825f8719e4c1cd903a89a39d37cbce04a4a2b0eb6bbe357012c71936f42be238ba9b394e135c4197f91b6ec7fn,
  // its factors; d5 = 7^-1 mod lcm(p-1, q-1)
  P: 74769050067128434612246568372696544010339320960641983151222512918045189742617n,
  Q: 112850351646210428555254918204904215866361426064140447195761575233770091488343n,
  D5: 0xf57dfefed4431385135e5c38d69327402d44769eb3c3b952bd1fc497dc58b9a15230d9a7b42bacf717129de3b135adacb05a824676f79beba466138c96c6557n,
  EB3: 0x3f993d, // 4 B, hashed first
  EB7: 0x3f9939, // 4 B, hashed second
  VARIANT: 0x3f99c4, // 5 after a grant
  A36: 0x3f9a36, // 1 stock, 3 when granted
  A37: 0x3f9a37,
  STOCK_A36: 1,
  GRANT_VARIANT: 5,
  SEED_ROUNDS: 4,
};

if (OC.P * OC.Q !== OC.N)
  throw new Error('oneClick: the slot-5 constants are inconsistent (p*q != n)');

// globals in the app, require under node
const ocMd5 = typeof _md5 !== 'undefined' ? _md5 : require('./flasher.js')._md5;
const ocModPow =
  typeof _modPow !== 'undefined' ? _modPow : require('./flasher.js')._modPow;
const ocTrigger =
  typeof triggerWire !== 'undefined'
    ? triggerWire
    : require('./trigger.js').triggerWire;

/**
 * The answer as 16 big-endian dwords, least significant first.
 * @param {bigint} v - The answer x (< 2^512).
 * @returns {Uint8Array} 64 bytes.
 */
function oneClickLimbsLe(v) {
  const out = new Uint8Array(64);
  for (let i = 0; i < 16; i++) {
    const limb = Number((v >> BigInt(32 * i)) & 0xffffffffn);
    out[i * 4] = (limb >>> 24) & 0xff;
    out[i * 4 + 1] = (limb >>> 16) & 0xff;
    out[i * 4 + 2] = (limb >>> 8) & 0xff;
    out[i * 4 + 3] = limb & 0xff;
  }
  return out;
}

/** @returns {bigint} oneClickLimbsLe's bytes parsed back. */
function oneClickLimbsLeToBigInt(bytes) {
  let v = 0n;
  for (let i = 15; i >= 0; i--)
    v =
      (v << 32n) |
      BigInt(
        ((bytes[i * 4] << 24) |
          (bytes[i * 4 + 1] << 16) |
          (bytes[i * 4 + 2] << 8) |
          bytes[i * 4 + 3]) >>>
          0
      );
  return v;
}

/**
 * Read RAM by address; no login needed.
 * @param {(data: number[]) => Promise<number[]|Uint8Array|null>} sender
 * @param {number} address
 * @param {number} length
 * @returns {Promise<Uint8Array>}
 * @throws {Error} When the DME stays silent or refuses the read.
 */
async function oneClickRead(sender, address, length) {
  const out = new Uint8Array(length);
  for (let done = 0; done < length;) {
    const n = Math.min(250, length - done);
    const at = address + done;
    const r = await sender([
      0x23,
      (at >> 16) & 0xff,
      (at >> 8) & 0xff,
      at & 0xff,
      n,
    ]);
    if (!r)
      throw new Error(
        `one-click: the DME did not answer a read at 0x${at.toString(16)}`
      );
    if (r[0] !== 0x63 || r.length < n + 1)
      throw new Error(
        `one-click: the DME refused a read at 0x${at.toString(16)}`
      );
    out.set(Array.from(r.slice(1, 1 + n)), done);
    done += n;
  }
  return out;
}

/**
 * The two candidate answers for one seed.
 * @param {Uint8Array} t - The 16-byte MD5.
 * @returns {bigint[]} Two x values.
 */
function oneClickCandidates(t) {
  let le = 0n; // int.from_bytes(T, 'little')
  for (let i = 15; i >= 0; i--) le = (le << 8n) | BigInt(t[i]);
  const rot = new Uint8Array(16); // T[12:16]+T[8:12]+T[4:8]+T[0:4]
  rot.set(t.subarray(12, 16), 0);
  rot.set(t.subarray(8, 12), 4);
  rot.set(t.subarray(4, 8), 8);
  rot.set(t.subarray(0, 4), 12);
  let be = 0n; // int.from_bytes(rot, 'big')
  for (let i = 0; i < 16; i++) be = (be << 8n) | BigInt(rot[i]);
  return [ocModPow(le, OC.D5, OC.N), ocModPow(be, OC.D5, OC.N)];
}

/**
 * Run the selector-5 login and confirm the grant from RAM.
 * @param {(data: number[]) => Promise<number[]|Uint8Array|null>} sender
 * @param {{stage?: (s: string) => void, note?: (s: string) => void}} [cb]
 * @returns {Promise<{variant: number, a36: number, a37: number,
 *   seed: Uint8Array, x: bigint}>}
 * @throws {Error} When the DME never grants (its refusals quoted).
 */
async function oneClickLogin(sender, cb = {}) {
  const stage = cb.stage || (() => {});
  const note = cb.note || (() => {});
  const hex8 = (b) =>
    Array.from(b)
      .map((x) => x.toString(16).padStart(2, '0'))
      .join(' ');

  let lastWords = 'no answer';
  let shownFields = '';
  for (let round = 0; round < OC.SEED_ROUNDS; round++) {
    stage(`Answering the selector-5 login (seed ${round + 1})`);
    const ask = await sender([0x31, 0x07, 0x05, 0x00, 0x00, 0x00, 0x00]);
    if (!ask || ask[0] !== 0x71 || ask.length < 10)
      throw new Error(
        `one-click: selector 5 did not answer a seed${
          ask ? ` (answered ${hex8(ask)})` : ''
        }`
      );
    const seed = Uint8Array.from(ask.slice(2, 10));
    // the ask sets the login fields
    const pair = await oneClickRead(sender, OC.EB7, 8);
    const eb7 = pair.slice(0, 4);
    const eb3 = pair.slice(4, 8);
    const fields = `${hex8(eb3)} / ${hex8(eb7)}`;
    if (fields !== shownFields) {
      note(
        `login fields (seed ${round + 1}): EB3 ${hex8(eb3)} / EB7 ${hex8(eb7)}`
      );
      shownFields = fields;
    }
    // MD5(EB3, EB7, seed); EB3 first
    const t = ocMd5(new Uint8Array([...eb3, ...eb7, ...seed]));
    for (const x of oneClickCandidates(t)) {
      // the check takes about 1.5 s
      const r = await sender(
        [0x31, 0x08, 0x00, 0x00, 0x00, 0x10, ...oneClickLimbsLe(x)],
        { timeout: 3000 }
      );
      // the reply means nothing; read the grant from RAM
      const slots = await oneClickRead(sender, OC.VARIANT, 0x74);
      const variant = slots[0];
      const a36 = slots[OC.A36 - OC.VARIANT];
      const a37 = slots[OC.A37 - OC.VARIANT];
      const ok = variant === OC.GRANT_VARIANT || a36 !== OC.STOCK_A36;
      note(
        `31 08 -> ${
          r
            ? Array.from(r)
                .slice(0, 3)
                .map((b) => b.toString(16).padStart(2, '0'))
                .join(' ')
            : 'silence'
        } · slots ${variant}/${a36}/${a37}` + (ok ? ' — granted' : '')
      );
      if (ok) return { variant, a36, a37, seed, x };
      lastWords = r
        ? Array.from(r)
            .map((b) => b.toString(16).padStart(2, '0'))
            .join(' ')
        : 'silence';
    }
  }
  throw new Error(
    `one-click: the DME refused every answer (${lastWords}); it stays on ` +
      'its stock loader and nothing was written'
  );
}

/**
 * Log in, then stage and start the flasher.
 * After return, send only the flasher's HELLO at 115200, never another KWP telegram.
 * @param {(data: number[]) => Promise<number[]|Uint8Array|null>} sender
 * @param {Uint8Array} body - The fast-flash body.
 * @param {{stage?: (s: string) => void, note?: (s: string) => void,
 *   progress?: (n: number, total: number) => void}} [cb]
 * @returns {Promise<{grant: object, replied: number[]|Uint8Array|null}>}
 */
async function oneClickGrantAndFire(sender, body, cb = {}) {
  const grant = await oneClickLogin(sender, cb);
  // no marker check: the grant is enough
  const fired = await ocTrigger.triggerFire(sender, body, cb);
  return { grant, replied: fired.replied };
}

const oneClick = {
  ...OC,
  limbsLe: oneClickLimbsLe,
  limbsLeToBigInt: oneClickLimbsLeToBigInt,
  read: oneClickRead,
  candidates: oneClickCandidates,
  login: oneClickLogin,
  grantAndFire: oneClickGrantAndFire,
};

if (typeof window !== 'undefined') window.oneClick = oneClick;
if (typeof module !== 'undefined' && module.exports)
  module.exports = { oneClick };
