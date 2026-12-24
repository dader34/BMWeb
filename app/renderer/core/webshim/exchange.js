/**
 * @file One request/answer exchange: echo handling, frame assembly,
 * response-pending polling, pacing and retransmission. Each transport
 * supplies only exchangeRaw and ensureConfig.
 */
/* exported readFrame, runExchange, setQuickProbe */

/** Idle between empty reads. */
const RX_POLL_MS = 4;
/** Once an answer has started, the least time it gets to finish. */
const FRAME_COMPLETE_MIN_MS = 3000;
/** Answer timeout when the SGBD names none. */
const DEFAULT_TIMEOUT_MS = 2000;
/** The most an SGBD `wait` may stall the bus. */
const WAIT_CAP_MS = 5000;
/** A regeneration time above this is ignored as bogus. */
const REGEN_MAX_MS = 1000;
/** Floor for the response-pending timeout when the SGBD names none. */
const NR78_MIN_MS = 5000;
/** "Response pending" polls before a stuck ECU fails. */
const MAX_PENDING_POLLS = 30;
/** Answers slower than this are logged. */
const SLOW_ANSWER_MS = 200;
/** Extra budget for a background page's late timers. */
const HIDDEN_PAGE_ALLOWANCE_MS = 500;
/** Send once, retransmit once. */
const EXCHANGE_ATTEMPTS = 2;
/** Per port, the modules that have answered: concept and address. */
const answeredOn = new WeakMap();
/** While set, a module that has never answered is asked once, without retransmits. */
let quickProbe = false;

/**
 * Turns quick probing on or off: a sweep over modules a car may not have
 * then spends one timeout on each absent one. Modules that have answered
 * keep their retransmits.
 * @param {boolean} on
 * @returns {void}
 */
function setQuickProbe(on) {
  quickProbe = !!on;
}

/**
 * The set of modules that have answered on the bus's port.
 * @param {object} bus
 * @returns {Set<string>}
 */
function answeredModules(bus) {
  const port = (bus && bus.port) || bus;
  if (!answeredOn.has(port)) answeredOn.set(port, new Set());
  return answeredOn.get(port);
}
/** Wait for an answer the SGBD set no limit on (a long flash erase). */
const UNBOUNDED_ANSWER_MS = 90000;
/** KWP negative response service id. */
const NEGATIVE_RESPONSE = 0x7f;
/** Negative-response code: still working, the answer will follow. */
const RESPONSE_PENDING = 0x78;
/** Negative-response code: busy, re-send the request. */
const BUSY_REPEAT = 0x23;
/** Busy re-sends before giving up. */
const MAX_BUSY_REPEATS = 30;
/** The most a busy re-send waits, so the next ask comes round quickly. */
const BUSY_RESEND_MS = 500;
/** KWP TransferData: one block of a flash write. */
const TRANSFER_DATA = 0x36;
/** BMW-FAST format bits of a telegram to a functional address. */
const FUNCTIONAL_FORMAT = 0xc0;
/** The least time a flash block gets to be answered. */
const TRANSFER_ANSWER_MS = 3000;
/** Gap before a flash block; the loader drops requests sent within 12 ms. */
const TRANSFER_GAP_MS = 14;

/** Format bit of a BMW-FAST or KWP2000* header that carries addresses. */
const ADDRESSED_FORMAT = 0x80;

/**
 * Whether a frame answers the request: sent to the tester by the unit asked.
 * Checked only where the header carries addresses; a request to every module
 * is answered by any of them.
 * @param {number[]} sent - The request as written.
 * @param {number[]} frame - The checksum-verified frame.
 * @param {CommParams} comm
 * @returns {boolean}
 */
function answersRequest(sent, frame, comm) {
  const c = conceptOf(comm);
  if (c === 6) {
    // The standard DS2 frame (length in byte 1) starts with the unit's address.
    const al = comm && comm.answerLen;
    const standard = !al || !al.length || al[0] === -1;
    return !standard || frame[0] === sent[0];
  }
  if (c === 0x10d || isBmwFast(c)) {
    if (!(sent[0] & ADDRESSED_FORMAT) || !(frame[0] & ADDRESSED_FORMAT))
      return true;
    if (frame[1] !== sent[2]) return false;
    return isToEveryModule(sent, comm) || frame[2] === sent[1];
  }
  return true;
}

/**
 * Pull whatever the port has right now.
 * @callback PumpFn
 * @returns {Promise<ArrayLike<number>|null|undefined>} Bytes, or nothing yet.
 */

/**
 * Read one answer off the K-line, dropping the echo of what was sent.
 * @param {number[]|null} sent - The request written; null for a continuation frame.
 * @param {number} timeoutMs - How long the ECU may take to start answering.
 * @param {PumpFn} pump
 * @param {CommParams} comm
 * @param {(rest: number[]) => void} [keepRest] - Given the bytes read past the frame.
 * @returns {Promise<number[]>} The checksum-verified answer frame from the unit asked.
 * @throws {Error} IFH-0003 when the echo never matches, IFH-0019 on a
 *   truncated or bad frame, IFH-0009 on silence.
 */
async function readFrame(sent, timeoutMs, pump, comm, keepRest) {
  const buf = [];
  const echoLen = sent ? sent.length : 0;
  const deadline = Date.now() + timeoutMs;

  // Where `sent` starts in buf; -1 until all of it is here.
  const findEcho = () => {
    for (let start = 0; start + echoLen <= buf.length; start++) {
      let ok = true;
      for (let i = 0; i < echoLen; i++) {
        if (buf[start + i] !== sent[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return start;
    }
    return -1;
  };

  // Read until the echo itself is found; it can arrive split or after noise.
  let at = -1;
  while (Date.now() < deadline) {
    if (echoLen && (at = findEcho()) >= 0) break;
    if (!echoLen && buf.length) break;
    const got = await pump();
    if (got && got.length) buf.push(...got);
    else await bmwSleep(RX_POLL_MS);
  }
  // The last read may have completed the echo.
  if (echoLen && at < 0) at = findEcho();
  if (echoLen && at < 0) {
    // Report what came back instead.
    if (buf.length)
      busTrace.add('rx', buf.slice(0, 48), "not the request's echo");
    const got =
      busTrace.hex(buf.slice(0, 12)) + (buf.length > 12 ? ' ...' : '');
    throw ifhError(
      'IFH-0003',
      buf.length
        ? `echo did not match the request (bus collision?): got ${got}`
        : 'no echo from the cable (is it connected to the car?)'
    );
  }
  buf.splice(0, at >= 0 ? at + echoLen : 0); // Drop leading noise and the echo.
  // A started frame gets its own completion budget.
  const completionBudget = () =>
    Date.now() + Math.max(timeoutMs, FRAME_COMPLETE_MIN_MS);
  let frameDeadline = deadline;
  let started = buf.length > 0;
  if (started) frameDeadline = completionBudget();
  // Frames from other units are skipped, but only for so long.
  const lastChance = completionBudget() + timeoutMs;
  while (Date.now() < frameDeadline) {
    const total = frameTotal(buf, comm);
    if (total !== null && buf.length >= total) {
      const frame = buf.slice(0, total);
      verifyChecksum(frame, comm);
      if (sent && !answersRequest(sent, frame, comm)) {
        busTrace.add('rx', frame, 'from another unit, ignored');
        buf.splice(0, total);
        started = buf.length > 0;
        frameDeadline = Math.min(
          started ? completionBudget() : Date.now() + timeoutMs,
          lastChance
        );
        continue;
      }
      // The start of the next frame may have come in the same read.
      if (keepRest && buf.length > total) keepRest(buf.slice(total));
      return frame;
    }
    const got = await pump();
    if (got && got.length) {
      buf.push(...got);
      if (!started) {
        started = true;
        frameDeadline = completionBudget();
      }
    } else await bmwSleep(RX_POLL_MS);
  }
  // A partial frame is not an answer.
  throw buf.length
    ? ifhError('IFH-0019', `incomplete answer from ECU (${buf.length} bytes)`)
    : ifhError('IFH-0009', 'no answer from ECU (timeout)');
}

/**
 * The payload of a frame, past its concept's header.
 * @param {number[]} frame
 * @param {CommParams} comm
 * @returns {number[]}
 */
function negativeBody(frame, comm) {
  const c = conceptOf(comm);
  if (isDs2(c)) return frame.slice(2);
  if (c === 0x10d) return frame.slice(4);
  // Length in the format byte, else in byte 3, else in bytes 4-5.
  if (frame[0] & 0x3f) return frame.slice(3);
  return frame.slice(frame[3] === 0 ? 6 : 4);
}

/**
 * Whether the ECU answered "still working, wait" (7F xx 78).
 * @param {number[]} frame
 * @param {CommParams} comm
 * @returns {boolean}
 */
function isResponsePending(frame, comm) {
  const body = negativeBody(frame, comm);
  return body[0] === NEGATIVE_RESPONSE && body[2] === RESPONSE_PENDING;
}

/**
 * Whether the ECU answered "busy, re-send the request" (7F xx 23).
 * @param {number[]} frame
 * @param {CommParams} comm
 * @returns {boolean}
 */
function isBusyRepeat(frame, comm) {
  const body = negativeBody(frame, comm);
  return body[0] === NEGATIVE_RESPONSE && body[2] === BUSY_REPEAT;
}

/**
 * The quiet gap the SGBD demands between an answer and the next request.
 * @param {CommParams|null|undefined} comm
 * @returns {number} ms; 0 when none or out of range
 */
function regenTimeOf(comm) {
  const raw = comm && comm.regen != null ? comm.regen : 0;
  return raw > 0 && raw <= REGEN_MAX_MS ? raw : 0;
}

/**
 * Wait out the SGBD's `wait` and the quiet gap since the ECU's last answer.
 * @param {Transport} bus
 * @param {CommParams} comm
 * @param {number} [capMs] - A shorter gap this request may use.
 * @returns {Promise<void>}
 */
async function paceBeforeWrite(bus, comm, capMs) {
  if (comm && comm.waitMs) {
    await bmwSleep(Math.min(comm.waitMs, WAIT_CAP_MS));
  }
  let regenMs = regenTimeOf(comm);
  if (capMs != null && regenMs > capMs) regenMs = capMs;
  if (regenMs && bus.lastResponseAt) {
    const since = Date.now() - bus.lastResponseAt;
    if (since < regenMs) {
      await bmwSleep(regenMs - since);
    }
  }
}

/**
 * Whether a request goes to a functional address, which several modules answer.
 * @param {ArrayLike<number>} out
 * @param {CommParams} comm
 * @returns {boolean}
 */
function isToEveryModule(out, comm) {
  return (
    !isDs2(conceptOf(comm)) &&
    (out[0] & FUNCTIONAL_FORMAT) === FUNCTIONAL_FORMAT
  );
}

/**
 * Keep reading while the ECU says "still working".
 * @param {Transport} bus
 * @param {number[]} frame - The answer so far.
 * @param {CommParams} comm
 * @param {number} timeoutMs
 * @returns {Promise<number[]>} The first answer that is not "still working".
 * @throws {Error} IFH-0009 when the ECU never gets past "still working".
 */
async function readPastPending(bus, frame, comm, timeoutMs) {
  for (
    let polls = 0;
    polls < MAX_PENDING_POLLS && isResponsePending(frame, comm);
    polls++
  )
    frame = await bus.exchangeRaw(
      null,
      (comm && comm.timeoutNr78) || Math.max(timeoutMs, NR78_MIN_MS),
      comm
    );
  if (isResponsePending(frame, comm))
    throw ifhError('IFH-0009', 'ECU stayed "still working" (no answer)');
  return frame;
}

/**
 * One request/answer exchange with retransmission, each telegram sent with
 * its own wire settings.
 * @param {Transport} bus
 * @param {ArrayLike<number>} out - The request without its checksum.
 * @param {CommParams} comm
 * @returns {Promise<number[]>} The answer frame.
 * @throws {Error} The last IFH error when all attempts fail, or a cable fault.
 */
async function runExchange(bus, out, comm) {
  assertReachable(comm);
  bus.sessionConcept = conceptOf(comm);
  await bus.ensureConfig(portConfig(comm));
  // After a request to every module, an empty telegram reads the next answer.
  if ((!out || !out.length) && bus.moreAnswers) {
    try {
      const frame = await bus.exchangeRaw(
        null,
        (comm && comm.timeout) || DEFAULT_TIMEOUT_MS,
        comm
      );
      busTrace.add('rx', frame, 'next answer');
      bus.lastResponseAt = Date.now();
      return frame;
    } catch (e) {
      bus.moreAnswers = false;
      throw e;
    }
  }
  // Otherwise an empty telegram only applies new wire parameters.
  if (!out || !out.length) {
    busTrace.add(
      'kline',
      null,
      `parameters applied, nothing sent (baud ${(comm && comm.baud) || '?'})`
    );
    return [];
  }
  const framed = withChecksum(out, comm);
  bus.moreAnswers = isToEveryModule(out, comm);
  // A background page's timers fire late, so it waits longer.
  const hidden =
    typeof document !== 'undefined' && document.visibilityState === 'hidden';
  // An emulator reports its own extra delay.
  const emulated = (bus.port && bus.port.timeoutAllowanceMs) || 0;
  const transfer =
    !isDs2(conceptOf(comm)) && negativeBody(framed, comm)[0] === TRANSFER_DATA;
  const timeoutMs =
    Math.max(
      (comm && comm.unbounded ? UNBOUNDED_ANSWER_MS : 0) ||
        (comm && comm.timeout) ||
        DEFAULT_TIMEOUT_MS,
      transfer ? TRANSFER_ANSWER_MS : 0
    ) +
    (hidden ? HIDDEN_PAGE_ALLOWANCE_MS : 0) +
    emulated;
  // The SGBD's retransmit count; a garbled answer always gets one retransmit.
  const repeats = Math.max(0, (comm && comm.repeats) | 0);
  // Never resend a telegram marked noRetransmit.
  const who = `${conceptOf(comm)}:${isDs2(conceptOf(comm)) ? framed[0] : framed[1]}`;
  const unheard = quickProbe && !answeredModules(bus).has(who);
  const attempts =
    comm && comm.noRetransmit ? 1 : Math.max(EXCHANGE_ATTEMPTS, repeats + 1);
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    // A retry is a plain retransmission, never a reinit.
    await paceBeforeWrite(bus, comm, transfer ? TRANSFER_GAP_MS : undefined);
    const sentAt = Date.now();
    try {
      busTrace.add(
        'tx',
        framed,
        `${attempt ? 'retransmit' : 'tx'} timeout=${timeoutMs}ms`
      );
      const askedAt = Date.now();
      let frame = await bus.exchangeRaw(framed, timeoutMs, comm);
      if (Date.now() - askedAt > SLOW_ANSWER_MS)
        console.warn(
          `[kline] ${(out[0] | 0).toString(16).padStart(2, '0')} answered after ${Date.now() - askedAt} ms (budget ${timeoutMs} ms, attempt ${attempt + 1}/${attempts}, page ${typeof document !== 'undefined' ? document.visibilityState : '?'})`
        );
      frame = await readPastPending(bus, frame, comm, timeoutMs);
      // "Busy, ask again": re-send while it answers busy or stays silent.
      for (
        let busy = 0;
        busy < MAX_BUSY_REPEATS && isBusyRepeat(frame, comm);
        busy++
      ) {
        await paceBeforeWrite(bus, comm);
        busTrace.add('tx', framed, `busy, re-sending (${busy + 1})`);
        try {
          const again = await bus.exchangeRaw(
            framed,
            Math.min(timeoutMs, BUSY_RESEND_MS),
            comm
          );
          // Kept only once past "still working", so silence there re-sends.
          frame = await readPastPending(bus, again, comm, timeoutMs);
        } catch (e) {
          // Silence while busy is not a failure; other errors are.
          if (!e || e.ifh !== 'IFH-0009') throw e;
          lastErr = e;
        }
      }
      // Still busy: fail rather than return the busy answer.
      if (isBusyRepeat(frame, comm))
        throw lastErr || ifhError('IFH-0009', 'ECU stayed busy (no answer)');
      busTrace.add('rx', frame, 'OK');
      bus.lastResponseAt = Date.now();
      answeredModules(bus).add(who);
      return frame;
    } catch (e) {
      lastErr = e;
      busTrace.add('err', null, `${e.ifh || ''} ${e.message}`.trim());
      console.warn(
        `[kline] ${(out[0] | 0).toString(16).padStart(2, '0')} ${e && e.ifh ? e.ifh : 'failed'} after ${Date.now() - sentAt} ms (budget ${timeoutMs} ms, attempt ${attempt + 1}/${attempts}, page ${typeof document !== 'undefined' ? document.visibilityState : '?'}): ${e && e.message}`
      );
      // A cable fault (IFH-0003) is final; silence is retried only as the SGBD asks.
      if (e.ifh === 'IFH-0003') {
        // A port that is not a diagnostic cable never echoes: say so.
        if (/no echo/.test(e.message) && typeof bus.portHint === 'function')
          e.message += bus.portHint();
        throw e;
      }
      const garbled = e.ifh === 'IFH-0019';
      // Counted so a long job can see a marginal line.
      if (garbled && bus) bus.garbles = (bus.garbles || 0) + 1;
      const spent = attempt + 1;
      // silence from a module never heard from: it is taken as absent
      if (unheard && !garbled) throw e;
      if (garbled ? spent >= attempts : spent > repeats) throw e;
    }
  }
  throw lastErr;
}
