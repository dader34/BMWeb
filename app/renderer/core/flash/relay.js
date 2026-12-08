// DME relay: a patched DME services the GS20 transmission over PT-CAN by
// itself. This side patches the pair, then reads and judges the verdict
// block the DME leaves in RAM. Load relay-blob.js first.
/* exported relayPatchPair, relayDecodeState, relayReadState, relayVerdict,
   relayDiagnoseLast, relayServiceMs, relayAwaitVerdict */

const relayBlob_ =
  typeof relayBlob !== 'undefined'
    ? relayBlob
    : require('../generated/relay-blob.js').relayBlob;
const oneClick_ =
  typeof oneClick !== 'undefined'
    ? oneClick
    : require('./oneclick.js').oneClick;

const RELAY_FLASH_LENGTH = 0x100000;
const RELAY_MPC_LENGTH = 0x70000;

/**
 * Copies of the pair with the relay blob and hook patched in.
 * Never overwrite a window that isn't erased.
 * @param {Uint8Array} flash - external image
 * @param {Uint8Array} mpc - MPC image
 * @returns {{flash: Uint8Array, mpc: Uint8Array}} still to be checksummed and signed
 */
function relayPatchPair(flash, mpc) {
  if (!(flash instanceof Uint8Array) || flash.length !== RELAY_FLASH_LENGTH)
    throw new Error('relay: the external image is not 1 MB');
  if (!(mpc instanceof Uint8Array) || mpc.length !== RELAY_MPC_LENGTH)
    throw new Error('relay: the MPC image is not 448 KB');
  const b = relayBlob_;
  const out = { flash: new Uint8Array(flash), mpc: new Uint8Array(mpc) };

  let first = Infinity;
  let end = 0;
  for (const [at, hex] of b.runs) {
    const bytes = hex.length / 2;
    if (at < b.stubAt || at + bytes > b.stubEnd)
      throw new Error(
        `relay: blob run at 0x${at.toString(16)} is outside the free window`
      );
    first = Math.min(first, at);
    end = Math.max(end, at + bytes);
  }
  // refuse unless the hook site holds the stock word or our own hook
  const w0 = b.stockHookWord;
  const w1 = b.hookWord >>> 0;
  const found =
    ((mpc[b.hookAt] << 24) |
      (mpc[b.hookAt + 1] << 16) |
      (mpc[b.hookAt + 2] << 8) |
      mpc[b.hookAt + 3]) >>>
    0;
  const alreadyOurs = found === w1;
  if (found !== w0 && !alreadyOurs)
    throw new Error(
      `relay: MPC 0x${b.hookAt.toString(16)} carries 0x` +
        `${found.toString(16)}, not this program's 0x${w0.toString(16)} -- ` +
        `the relay payload is not built for that program`
    );

  // the window must be erased unless it holds our payload
  if (!alreadyOurs)
    for (let i = first - b.guardBefore; i < end; i++)
      if (out.flash[i] !== 0xff)
        throw new Error(
          `relay: external flash not erased at 0x${i.toString(16)}`
        );

  for (const [at, hex] of b.runs)
    for (let i = 0; i < hex.length; i += 2)
      out.flash[at + i / 2] = parseInt(hex.slice(i, i + 2), 16);

  const w = b.hookWord;
  out.mpc.set(
    [(w >>> 24) & 0xff, (w >>> 16) & 0xff, (w >>> 8) & 0xff, w & 0xff],
    b.hookAt
  );
  return out;
}

/**
 * Decode the 24-byte verdict block; phase is 0 send, 1 wait, 2 done.
 * @param {Uint8Array} bytes
 */
function relayDecodeState(bytes) {
  const u16 = (i) => (bytes[i] << 8) | bytes[i + 1];
  return {
    step: u16(0),
    phase: u16(2),
    magic: u16(4),
    replies: u16(6),
    good: u16(8),
    digest: u16(10),
    last: Array.from(bytes.slice(16, 24)),
  };
}

/**
 * Read the verdict block from the booted relay DME; no login needed.
 * @param {(data: number[]) => Promise<number[]|Uint8Array|null>} sender
 * @returns {Promise<ReturnType<typeof relayDecodeState>>}
 */
async function relayReadState(sender) {
  return relayDecodeState(
    await oneClick_.read(sender, relayBlob_.state, relayBlob_.stateSize)
  );
}

/**
 * Poll the verdict block until done, not a relay, or the deadline passes.
 * Don't claim the bus here; the sender already takes the bus lock.
 * @param {(data: number[]) => Promise<number[]|Uint8Array|null>} sender
 * @param {{deadlineMs?: number, sleepMs?: number}} [opts]
 * @returns {Promise<{state: ReturnType<typeof relayDecodeState>|null,
 *   attempts: number, lastWhy: string}>} state null when nothing was read
 */
async function relayAwaitVerdict(sender, opts = {}) {
  const deadlineMs = opts.deadlineMs ?? 300000;
  const sleepMs = opts.sleepMs ?? 1500;
  const deadline = Date.now() + deadlineMs;
  let state;
  let attempts = 0;
  let lastWhy;
  for (;;) {
    attempts++;
    try {
      state = await relayReadState(sender);
      lastWhy = '';
    } catch (e) {
      state = null; // maybe still booting; keep the error
      lastWhy = (e && e.message) || String(e);
    }
    if (
      state &&
      (state.magic !== relayBlob_.magic ||
        state.phase === 2 ||
        state.step >= relayBlob_.steps)
    )
      break;
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, sleepMs));
  }
  return { state, attempts, lastWhy };
}

/**
 * What the last answer says for the probe build.
 * @param {number[]} last
 * @returns {string}
 */
function relayDiagnoseProbe(last) {
  const b = relayBlob_;
  if (last.length >= 8 && last.every((v, i) => v === b.expectLast[i]))
    return (
      'the payload SURVIVED staging: word 0 reads back cc 00 on the real ' +
      'transmission -- the span holds, so the killer of the service ' +
      'builds is the redirect/landing, not staging'
    );
  if (
    last[0] === 0x20 &&
    last[1] === 0x81 &&
    last[2] === b.probeWord[0] &&
    last[3] === b.probeWord[1]
  )
    return (
      'word 0 survived (cc 00) but the reply tail differs from the ' +
      'emulated one -- the span held; save the full answer'
    );
  if (last[0] === 0x20 && last[1] === 0x81)
    return (
      'the span did NOT hold: word 0 came back ' +
      `${last[2].toString(16)} ${last[3].toString(16)}, not the staged ` +
      'cc 00 -- the emulated clean-span bitmap does not describe ' +
      'this transmission (next: probe other spans)'
    );
  if (last.every((v) => v === 0))
    return (
      'no answer was ever recorded -- the staging itself stalled on the ' +
      'real box (the step counter says where)'
    );
  if (last[1] === 0x81)
    return (
      'a stock answer of an unexpected class (' +
      `${last[0].toString(16)}) -- save the full answer`
    );
  return 'an answer the stock read format does not shape -- save it';
}

/**
 * What the last answer (readback of the payload's first word) says about the run.
 * @param {number[]} last
 * @returns {string}
 */
function relayDiagnoseLast(last) {
  const b = relayBlob_;
  if (b.mode === 'probe') return relayDiagnoseProbe(last);
  if (last.length >= 8 && last.every((v, i) => v === b.expectLast[i]))
    return (
      'the monitor itself answered the readback probe -- alive at ' +
      'the final step'
    );
  if (
    last[0] === 0x20 &&
    last[1] === 0x81 &&
    last[2] === b.probeWord[0] &&
    last[3] === b.probeWord[1]
  )
    return (
      'the staged code is intact and survived the reset -- the monitor ' +
      'died before or at its first instruction (the first instruction ' +
      'itself is the killer, not staging)'
    );
  if (
    last[0] === 0x20 &&
    last[1] === 0x81 &&
    last[3] === 0 &&
    last[2] === b.markers.length
  )
    return (
      'the monitor RAN, went DEAF (no command ever reached it) and ' +
      'self-rescued: it reset the transmission cleanly when its silence ' +
      'deadline fired, so the box came back by itself -- the monitor ' +
      'lives; its CAN receive never armed on this box'
    );
  // 01 00 is the boot's reset counter
  if (last[0] === 0x20 && last[1] === 0x81 && last[2] === 1 && last[3] === 0)
    return (
      'word 0 came back 01 00 -- a boot value, not the staged pad: the ' +
      'transmission had reset by the time of the readback and no monitor ' +
      'answered the tail. Died at entry (a fast reset) or ran deaf and ' +
      'self-rescued (the clicking stopped by itself after about a minute)'
    );
  if (
    last[0] === 0x20 &&
    last[1] === 0x81 &&
    last[3] === 0 &&
    last[2] >= 2 &&
    last[2] < b.markers.length
  )
    return (
      `the monitor RAN and died in the "${b.markers[last[2] - 1]}"` +
      ` block (marker ${last[2]} of ${b.markers.length})`
    );
  if (last[0] === 0x20 && last[1] === 0x81 && last[2] === 0 && last[3] === 0)
    return (
      'word 0 read back zeros: the boot rewrote the span after a reset ' +
      '-- no monitor answered the tail (stock did). Either it died at ' +
      'entry (the box reset fast) or it ran deaf and its silence ' +
      'deadline rescued it (about a minute of clicking, then it stopped ' +
      'by itself)'
    );
  if (last[0] === 0x2a && last[1] === 0x81)
    return (
      'an echo answer: this verdict block is from the previous ' +
      "build's run (its table ended at the echo; re-run to refresh it)"
    );
  if (last[0] === 0x20 && last[1] === 0x81)
    return (
      `word 0 came back ${last[2].toString(16)} ${last[3].toString(16)} ` +
      '-- a boot value, not the staged pad: the transmission had reset ' +
      'by the time of the readback and no monitor answered the tail'
    );
  if (last[1] === 0x81)
    return (
      'the stock program is answering (class ' +
      `${last[0].toString(16)} reply), not the monitor`
    );
  if (last.every((v) => v === 0)) return 'no answer was ever recorded';
  return 'an answer neither the monitor nor the stock program formats';
}

/**
 * Judge a verdict block against the blob's expected counts and last answer.
 * @param {ReturnType<typeof relayDecodeState>} s
 * @returns {{ok: boolean, checks: {what: string, ok: boolean}[],
 *   note: string}}
 */
function relayVerdict(s) {
  const b = relayBlob_;
  const checks = [
    { what: 'magic', ok: s.magic === b.magic },
    { what: 'steps', ok: s.step === b.steps },
    { what: 'done', ok: s.phase === 2 },
    { what: 'replies', ok: s.replies === b.expectReplies },
    { what: 'ok answers', ok: s.good === b.expectGood },
    {
      what: 'last answer',
      ok:
        s.last.length === b.expectLast.length &&
        s.last.every((v, i) => v === b.expectLast[i]),
    },
  ];
  return {
    ok: checks.every((c) => c.ok),
    checks,
    note: relayDiagnoseLast(s.last),
  };
}

/** The service's run time in ms, before reconnect slack. */
function relayServiceMs() {
  return relayBlob_.steps * relayBlob_.stepMs;
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    relayPatchPair,
    relayDecodeState,
    relayReadState,
    relayVerdict,
    relayDiagnoseLast,
    relayServiceMs,
    relayAwaitVerdict,
  };
