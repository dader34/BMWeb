// DME fast flasher flows: Fast Flash Tune, Fast Flash Program and Read DME,
// sharing one session runner and progress line. Shares scope with dme.js.
/* exported fbDmeFastFlashTune, fbDmeFastFlashProgram, fbDmeFastFlasherAvailable, fbDmeFastRead, fbDmeFastReadDone, fbDmeFlasherNote, fbDmeViaStockLoader */

// ---- Fast Flash ----
/** Write the loaded calibration, signed, through the fast flasher. */
async function fbDmeFastFlashTune() {
  const d = fbState.dme;
  if (!d.identified || !d.flash) return;
  if (!(await fbDmeFastFlasherAvailable('Fast Flash Tune'))) return;
  if (!(await fbDmeMapSwitchTuneOk('Fast Flash Tune'))) return;
  await fbDmeFastFlash({
    title: 'Fast Flash Tune',
    operation: 'fast-flash-tune',
    what: 'calibration',
    confirm:
      'Fast Flash Tune resets the DME into its fast flasher and rewrites the calibration sector (compressed).\n\n' +
      'Keep the ignition on, a charger on the battery and the cable plugged in until it has finished. ' +
      'An interrupted write leaves the calibration without its valid marks, and the DME stays in the flasher until a flash completes.\n\n' +
      'Write the tune?',
    note: `DME ${d.ident.hwRef} / prog ${d.ident.progRef} / fast flasher${d.flashName ? ` / file ${d.flashName}` : ''}`,
    async prepare() {
      const cal = await fbDmePrepareTuneCal();
      const signedCal = ms45Checksums.signParameters(
        ms45Checksums.correctParameterChecksums(cal)
      );
      return { attach: ['fast_tune_cal_0x40000.bin', signedCal], signedCal };
    },
    // Through the bootloader a rerun sends only what is not yet written.
    push: (client, cb, p) =>
      fbDmeResumes()
        ? fbDmeResumablePushCal(client, p.signedCal, cb)
        : fastFlashWire.pushCal(client, p.signedCal, cb),
  });
}

/** Read the tune (or the full flash and MPC) through the fast flasher. Read only. */
async function fbDmeFastRead() {
  const d = fbState.dme;
  if (!d.identified) return;
  if (!(await fbDmeFastFlasherAvailable('Read DME'))) return;
  const full = !!d.fullBin;
  // Lets a dropped connection resume at the failed block.
  const resume = { ext: {}, mpc: {} };
  let saved = false;
  await fbDmeFastFlash({
    title: 'Read DME',
    operation: 'fast-read',
    what: 'read',
    noFasterLine: !full,
    confirm:
      `Read DME goes through the fast flasher: the DME restarts into it, ${full ? 'the 1 MB external flash and the 448 KB MPC are' : 'the tune is'} read, and it restarts on its program. Nothing is written. Engine off.\n\n` +
      'Read the DME?',
    note: `DME ${d.ident.hwRef} / prog ${d.ident.progRef} / ${fastFlasher.describe(d.fastFlasher)} / fast read, ${full ? 'full' : 'tune'}`,
    push: async (client, cb) => {
      const t0 = Date.now();
      let flash;
      let mpc = null;
      if (full) {
        const r = await fastFlashWire.readImage(client, {
          ...cb,
          mpc: true,
          resume,
        });
        flash = r.flash;
        mpc = r.mpc;
      } else {
        cb.stage('Reading the tune');
        flash = await fastFlashWire.readArea(
          client,
          fastFlashWire.CAL_SECTOR,
          fastFlashWire.CAL_LENGTH,
          (n) => cb.progress(Math.floor((n * 100) / fastFlashWire.CAL_LENGTH)),
          resume.ext
        );
      }
      const s = Math.round((Date.now() - t0) / 1000);
      // Save before the restart.
      if (!saved) {
        fbDmeSaveRead(flash, mpc);
        saved = true;
      }
      flashLog.note(
        `Fast read: ${flash.length + (mpc ? mpc.length : 0)} bytes in ${s} s`
      );
      return fbDmeFastReadDone(
        client,
        cb,
        full ? 'saved the full flash and MPC' : 'saved the tune'
      );
    },
    after: async () => {},
  });
}

/**
 * Restart the DME after a saved read; a missed reset reply does not fail it.
 * @param {object} client - fastFlashWire.Client
 * @param {{stage: (s: string) => void}} cb
 * @param {string} summary - for the status line
 * @returns {Promise<{ok: boolean, skipped: boolean, summary: string}>}
 */
async function fbDmeFastReadDone(client, cb, summary) {
  cb.stage('Restarting the DME');
  let restarted = true;
  try {
    await client.reset();
  } catch (e) {
    // A refused reset (boot area rewrite open) is a real error.
    if (e && e.rewriteOpen) throw e;
    restarted = false;
    flashLog.note(
      `The flasher's answer to RESET was not heard (${e.message}): the read is saved; Identify says whether the DME restarted`
    );
  }
  return {
    ok: true,
    skipped: false,
    summary:
      summary +
      (restarted
        ? ''
        : '; the DME did not confirm its restart, so Identify before going on'),
  };
}

/**
 * Run one fast flasher session: confirm, prepare, enter the flasher, push
 * (with resume), report and identify again.
 * @param {{title: string, operation: string, what: string, confirm: string,
 *   note: string, counter?: boolean, after?: () => Promise<void>,
 *   confirmed?: boolean,
 *   prepare?: () => Promise<{attach?: [string, Uint8Array]}>,
 *   push: (client: object, cb: object, prepared: object) => Promise<{skipped: boolean}>}} spec
 */
async function fbDmeFastFlash(spec) {
  const d = fbState.dme;
  // Anything that writes must always ask.
  const preConfirmed =
    spec.confirmed ||
    (spec.what === 'read' && !!(d && d.bootLoader && d.bootLoader.triggered));
  if (!preConfirmed && !(await fbConfirm(spec.confirm, spec.title))) {
    flashLog.note(`${spec.title} not confirmed: nothing was sent to the car`);
    return;
  }
  let ok = false;
  fbFlashingBar(true);
  await fbSessionStart(spec.operation, {
    vin: d.ident.vin,
    module: d.ident.hwRef,
  });
  let claim = null;
  let link = null;
  const ui = fbDmeFastUi(spec.title);
  try {
    flashLog.note(spec.note);
    const prepared = spec.prepare ? await spec.prepare() : {};
    if (prepared.attach) flashLog.attach(...prepared.attach);
    ui.active();
    ({ claim, link } = await fbDmeEnterFastFlasher(spec.title, ui, {
      late: !!spec.lateHold,
      intoInstaller: !!spec.intoInstaller,
    }));
    ui.entry(FB_FAST_ENTRY_PCT);
    const client = new fastFlashWire.Client(link, {
      trace: (t) => flashLog.trace(t),
    });
    // Options by flasher version; set before the probe.
    if (fbDmeBodyVersion() >= fastFlashWire.READ_WIDE_VERSION)
      client.readMax = fastFlashWire.READ_MAX_WIDE;
    client.bodyVersion = fbDmeBodyVersion();
    if (fbDmeBodyVersion() >= fastFlashWire.V26) {
      client.readBlank = true;
      client.pipelineExt = fbDmePipelineWanted();
      const t = fbDmeReplyTiming();
      if (t) {
        await client.setTiming(t.gap, t.pad);
        flashLog.note(
          `Reply timing: gap ${t.gap} passes, ${t.pad ? `replies padded to ${t.pad}-byte packets` : 'no padding'}`
        );
      }
    }
    await fbDmeFastProbe(client, ui);
    prepared.link = link;
    // Try the fastest line speed each session.
    if (d.fastFlasher && d.fastFlasher.ready && !spec.noFasterLine) {
      ui.stage('Trying a faster line');
      const rate = await fastFlashWire.fasterLine(
        client,
        link,
        (s) => flashLog.note(s),
        fastFlashWire.FAST_LINES[0][0]
      );
      ui.stage(`Line at ${rate} baud`);
      // Garbled replies step the line down one rate, not below the base rate.
      client.stepDown = async () => {
        const from = client.baud;
        if (from <= fastFlashWire.BAUD) return;
        const lines = fastFlashWire.FAST_LINES.filter(([r]) => r < from);
        const [lower, scbr] = lines.length
          ? lines[0]
          : [fastFlashWire.BAUD, 11];
        flashLog.note(
          `Garbled replies at ${from} baud: stepping the line down to ${lower}`
        );
        await client.setBaud(scbr);
        await link.rebaud(lower, { patience: 15000 });
        await client.setBaud(scbr);
        client.baud = lower;
        // Log only; keep the status line.
        flashLog.note(`Line at ${lower} baud`);
      };
    }
    const cb = {
      stage: (s) => ui.stage(s),
      progress: (pct) => ui.push(pct),
      note: (s) => flashLog.note(s),
    };
    const r = await fbDmeFastPushWithResume(client, ui, () =>
      spec.push(client, cb, prepared)
    );
    ok = true;
    flashLog.outcome('ok');
    ui.stop();
    fbSetStatus(
      r.summary
        ? `${spec.title}: ${r.summary} (${ui.elapsed()}s)`
        : r.skipped
          ? `${spec.title}: the DME already held this ${spec.what}; nothing written (${ui.elapsed()}s)`
          : `${spec.title} successful in ${ui.elapsed()}s`
    );
  } catch (e) {
    flashLog.outcome('failed');
    ui.stop();
    fbSetStatus(
      `${spec.title} failed after ${ui.elapsed()}s: ${fbDescribeError(e)}`
    );
    flashLog.note(`${spec.title} failed: ${e.message}`);
  } finally {
    if (link) {
      try {
        await link.leave();
      } catch (e) {
        /* port is reset below */
      }
    }
    if (claim) claim.release();
    ui.stop();
    fbFlashingBar(false);
    fbProgress(0);
    // `after` replaces the identify.
    try {
      if (ok) {
        if (spec.after) await spec.after();
        else {
          await fbDmeIdentify(true);
          if (spec.what === 'calibration' || spec.what === 'program')
            await fbFaultsClearAfterFlash('dme');
        }
      }
    } finally {
      await fbSessionStop();
    }
  }
}

/**
 * Read-only probes: a padded HELLO, then CRC queries over growing ranges.
 * @param {object} client - fastFlashWire.Client
 * @param {object} ui
 * @returns {Promise<void>}
 * @throws {Error} naming the first probe that failed
 */
async function fbDmeFastProbe(client, ui) {
  ui.stage('Checking the flasher: a 13-byte HELLO');
  const h0 = Date.now();
  try {
    await client.call(fastFlashWire.SVC.HELLO, [0, 0, 0, 0, 0, 0, 0, 0], 2000);
    flashLog.note(`Probe: 13-byte HELLO answered in ${Date.now() - h0} ms`);
  } catch (e) {
    flashLog.note(`Probe: 13-byte HELLO failed: ${e.message}`);
    throw new Error(
      `The flasher answered a short HELLO but not one padded to 13 bytes (${e.message}): it loses longer frames. Nothing was written.`,
      { cause: e }
    );
  }
  for (const len of [0x10, 0x1000, 0x10000]) {
    ui.stage(`Checking the flasher: CRC over ${len} bytes`);
    const t0 = Date.now();
    try {
      const crc = await client.sectorQuery(fastFlashWire.CAL_SECTOR, len);
      flashLog.note(
        `Probe: QUERY over ${len} bytes answered in ${Date.now() - t0} ms (crc ${(crc >>> 0).toString(16)})`
      );
    } catch (e) {
      flashLog.note(
        `Probe: QUERY over ${len} bytes failed after ${Date.now() - t0} ms: ${e.message}`
      );
      throw new Error(
        `The flasher answered a 13-byte HELLO but not a CRC over ${len} bytes (${e.message}): long frames get through, the QUERY handling is the fault. Nothing was written.`,
        { cause: e }
      );
    }
  }
}

/** Tune's share of a program push's progress bar, %. */
const FB_FAST_CAL_SHARE = 15;

/** Entering the flasher's share of the bar, %. */
const FB_FAST_ENTRY_PCT = 5;

/**
 * Live progress line for a session; steps go to the log, `notice` to the user.
 * @param {string} title
 * @returns {{stage: (s: string) => void, notice: (s: string) => void,
 *   entry: (pct: number) => void, push: (pct: number) => void,
 *   elapsed: () => number, stop: () => void}}
 */
function fbDmeFastUi(title) {
  const started = Date.now();
  let phase = 'entering the fast flasher';
  let pct = 0;
  // Quiet until active(), so prepare() owns the status line.
  let quiet = true;
  const elapsed = () => Math.round((Date.now() - started) / 1000);
  const paint = () => {
    if (quiet) return;
    fbSetStatusInPlace(`${title}: ${phase}… ${pct}%`);
  };
  const paintQuiet = (p) => fbSetStatusInPlace(`${title}: ${p}…`);
  const phaseOf = (s) =>
    /^Checking the flasher/.test(s)
      ? 'checking the flasher'
      : /^(Waiting|The DME is not ready)/.test(s)
        ? 'waiting for the DME to restart'
        : /^(Reading the DME token|Uploading the|Fast flasher running)/.test(s)
          ? 'entering the fast flasher'
          : /^(Trying a faster line|Line at)/.test(s)
            ? 'setting the line speed'
            : /^Read/.test(s)
              ? 'reading'
              : /^Compar/.test(s)
                ? 'comparing'
                : /^Test/.test(s)
                  ? 'testing the line'
                  : /^(Eras|Writ)/.test(s)
                    ? 'writing'
                    : /^Verif/.test(s)
                      ? 'verifying'
                      : /^(Mark|Restart)/.test(s)
                        ? 'finishing'
                        : null;
  const timer = setInterval(paint, 1000);
  return {
    stage(s) {
      flashLog.note(s);
      const p = phaseOf(s);
      phase = p || phase;
      if (quiet && p) paintQuiet(p);
      else paint();
    },
    notice(s) {
      fbSetStatus(s);
    },
    // The bar only moves forward.
    entry(p) {
      pct = Math.max(pct, Math.round(Math.min(FB_FAST_ENTRY_PCT, p)));
      fbProgress(pct);
      paint();
    },
    push(p) {
      pct = Math.max(
        pct,
        Math.round(FB_FAST_ENTRY_PCT + (p * (100 - FB_FAST_ENTRY_PCT)) / 100)
      );
      fbProgress(pct);
      paint();
    },
    // Take over the status line; the next entry() or push() paints.
    active() {
      quiet = false;
    },
    elapsed,
    stop() {
      clearInterval(timer);
    },
  };
}

/** Storage key set while a fast flasher session may still be running on the DME. */
const FB_FAST_LIVE_KEY = 'bmweb-fast-flasher-live';

/** @param {boolean} live */
function fbDmeSetFastLive(live) {
  try {
    if (live) localStorage.setItem(FB_FAST_LIVE_KEY, '1');
    else localStorage.removeItem(FB_FAST_LIVE_KEY);
  } catch (e) {
    // storage blocked
  }
  // After a reset a flasher started in RAM is gone: forget it.
  if (!live) {
    const d =
      typeof fbState !== 'undefined' && fbState && fbState.dme
        ? fbState.dme
        : null;
    if (d) {
      if (d.bootLoader && d.bootLoader.triggered) d.bootLoader = null;
      if (d.fastFlasher && d.fastFlasher.triggered) d.fastFlasher = null;
    }
  }
}

/** @returns {boolean} */
function fbDmeFastLive() {
  try {
    return localStorage.getItem(FB_FAST_LIVE_KEY) === '1';
  } catch (e) {
    return false;
  }
}

/**
 * Run a push; if it fails, reconnect to the still-running flasher and run it
 * once more.
 * @template T
 * @param {object} client
 * @param {ReturnType<typeof fbDmeFastUi>} ui
 * @param {() => Promise<T>} push
 * @returns {Promise<T>}
 */
async function fbDmeFastPushWithResume(client, ui, push) {
  try {
    const r = await push();
    fbDmeSetFastLive(false);
    return r;
  } catch (e) {
    flashLog.note(
      `The push stopped: ${e.message}; asking the flasher whether it is still running`
    );
    ui.notice(
      'The connection dropped: reconnecting to the flasher, which is still running…'
    );
    try {
      await client.hello();
    } catch (e2) {
      flashLog.note(`The flasher did not answer a HELLO: ${e2.message}`);
      throw new Error(
        fbDmeResumes()
          ? 'The fast flash stopped. Switch the ignition on, Identify, and run the same fast flash again. It continues where it stopped.'
          : 'The fast flash stopped. Run it again. If Identify shows "program missing", use Flash Program instead.',
        { cause: e2 }
      );
    }
    flashLog.note('The flasher answered: resuming');
    let r;
    try {
      r = await push();
    } catch (e3) {
      throw new Error(
        `${e3.message} (first attempt: ${e.message}; the flasher answered a HELLO in between)`,
        { cause: e3 }
      );
    }
    fbDmeSetFastLive(false);
    return r;
  }
}

/** First flasher version that can receive while writing flash. */
const FB_PIPELINE_VERSION = 25;

/**
 * Whether to pipeline page writes; off when bmweb-fast-pipeline = 0.
 * @returns {boolean}
 */
function fbDmePipelineWanted() {
  try {
    return localStorage.getItem('bmweb-fast-pipeline') !== '0';
  } catch (e) {
    return true;
  }
}

/**
 * Whether to send external flash chunks while the MPC writes; off when
 * bmweb-fast-interleave = 0.
 * @returns {boolean}
 */
function fbDmeInterleaveWanted() {
  try {
    return localStorage.getItem('bmweb-fast-interleave') !== '0';
  } catch (e) {
    return true;
  }
}

/**
 * Whether MPC block 0 is written with the other blocks (its reset-word page
 * still last), only when the DME stays reachable; bmweb-fast-block0 = 0
 * keeps it separate.
 * @returns {boolean}
 */
function fbDmeBlock0InSets() {
  try {
    if (localStorage.getItem('bmweb-fast-block0') === '0') return false;
  } catch (e) {
    /* storage blocked */
  }
  if (typeof fbBlRingReachable === 'function' && fbBlRingReachable())
    return true;
  const f = fbState.dme.fastFlasher;
  return !!f && (!!f.triggered || !!f.stampErased || !f.hooked);
}

/**
 * Reply timing to set, or null to keep the flasher's (bmweb-fast-timing = 0).
 * @returns {{gap: number, pad: number}|null}
 */
function fbDmeReplyTiming() {
  const get = (k) => {
    try {
      return localStorage.getItem(k);
    } catch (e) {
      return null;
    }
  };
  if (get('bmweb-fast-timing') === '0') return null;
  const num = (k, d, lo, hi) => {
    const v = Number(get(k));
    return get(k) !== null && Number.isInteger(v) && v >= lo && v <= hi ? v : d;
  };
  return {
    gap: num('bmweb-fast-gap', fastFlashWire.REPLY_GAP_PASSES, 1, 1000000),
    pad: num('bmweb-fast-pad', fastFlashWire.REPLY_PAD, 0, 255),
  };
}

/**
 * The session's flasher, for the log.
 * @returns {string}
 */
function fbDmeFlasherNote() {
  const d = fbState.dme;
  return d.bootLoader
    ? `BL${d.bootLoader.version}`
    : fastFlasher.describe(d.fastFlasher);
}

/**
 * The session flasher's version, 0 before it answers.
 * @returns {number}
 */
function fbDmeBodyVersion() {
  const f = fbState.dme && fbState.dme.fastFlasher;
  return (f && f.version) || 0;
}

/**
 * Whether a push can resume after a power loss (flasher is the bootloader).
 * @returns {boolean}
 */
function fbDmeResumes() {
  const f = fbState.dme.fastFlasher;
  return !!(f && f.bootLoader >= 15 && typeof pushResume !== 'undefined');
}

/**
 * Write only the calibration chunks the DME is missing, then restart.
 * @param {object} client
 * @param {Uint8Array} signedCal
 * @param {{stage: (s: string) => void, progress: (pct: number) => void,
 *   note: (s: string) => void}} cb
 * @returns {Promise<{skipped: boolean, summary: string}>}
 */
async function fbDmeResumablePushCal(client, signedCal, cb) {
  cb.stage('Comparing the calibration on the DME');
  const r = await pushResume.push(
    client,
    { base: fastFlashWire.CAL_SECTOR, data: signedCal, marks: 0 },
    cb
  );
  cb.stage('Restarting the DME');
  await client.reset();
  const n = signedCal.length / pushResume.CHUNK;
  return {
    skipped: r.sent === 0 && !r.erased,
    summary:
      r.sent === 0 && !r.erased
        ? 'the DME already held this calibration; checked and marked, nothing written'
        : r.erased
          ? `written (${r.sent} of ${n} chunks)`
          : `resumed: ${r.sent} of ${n} chunks were missing and are written`,
  };
}

/**
 * Restart a DME out of its fast flasher and identify it again.
 * @param {string} title - the operation
 * @returns {Promise<boolean>} true when the DME is out of the flasher
 */
async function fbDmeLeaveFastFlasher(title) {
  const d = fbState.dme;
  if (!(d.ident && d.ident.inFlasher)) return true;
  // Confirm: the restart gives up a resumable push.
  if (
    !(await fbConfirm(
      `The DME is in its fast flasher, and ${title} here goes through the stock loader.\n\n` +
        'The flasher will be told to restart the DME first. A fast flash that was cut short can then no longer be resumed -- the stock flash writes everything again.\n\n' +
        `Restart the DME and go on with ${title}?`,
      title
    ))
  ) {
    flashLog.note(`${title} not confirmed: nothing was sent to the car`);
    return false;
  }
  fbSetStatus(`${title}: leaving the fast flasher first…`);
  flashLog.note(
    `${title} by the stock loader, and the DME is in its fast flasher: restarting it`
  );
  let claim = null;
  let link = null;
  try {
    claim = await webClaimBus(title);
    link = fastFlashWire.webLink(webBus, { onStep: (s) => flashLog.note(s) });
    await link.resume();
    const client = new fastFlashWire.Client(link, {
      trace: (t) => flashLog.trace(t),
    });
    try {
      await client.reset();
    } catch (e) {
      // The identify below shows whether the reset took.
      flashLog.note(
        `The flasher's answer to RESET was not heard (${e.message})`
      );
    }
  } catch (e) {
    flashLog.note(`No flasher answered (${e.message})`);
  } finally {
    if (link) {
      try {
        await link.leave();
      } catch (e) {
        /* identify reopens the port */
      }
    }
    if (claim) claim.release();
  }
  fbDmeSetFastLive(false);
  d.fastFlasher = null;
  d.ident = { ...d.ident, inFlasher: false };
  await new Promise((resolve) => setTimeout(resolve, FB_FAST_REBOOT_MS));
  if (typeof webDropSession === 'function') webDropSession(MS45_SGBD);
  await fbDmeIdentifyRun(false);
  if (d.ident && d.ident.inFlasher) {
    fbSetStatus(`${title}: the DME is still in its fast flasher`);
    await fbMessage(
      'The DME did not leave its fast flasher.\n\nTurn "Use the fast flasher" back on and run the fast flash again (it resumes where it stopped), or pull the DME main relay for a few seconds and identify again.',
      title
    );
    return false;
  }
  if (!d.identified) return false;
  flashLog.note('The DME left its fast flasher');
  return true;
}

/**
 * Run a stock-loader operation, leaving the fast flasher first if needed.
 * @template T
 * @param {string} title
 * @param {() => Promise<T>} fn
 * @returns {Promise<T|undefined>}
 */
async function fbDmeViaStockLoader(title, fn) {
  if (!(await fbDmeLeaveFastFlasher(title))) return undefined;
  return fn();
}

/** Reset trigger attempts; a missed one is safe. */
const FB_FAST_ENTRY_TRIES = 2;
/** Time for the DME to reboot its program after a miss, ms. */
const FB_FAST_REBOOT_MS = 2500;
/** Delay before a late line hold, per attempt, ms. */
const FB_FAST_LATE_MS = [300, 120];

/**
 * Wire parameters for the raw reset request, opening a session if needed.
 * @returns {Promise<object>}
 * @throws {Error} when no job answers
 */
async function fbDmeFastWireParams() {
  const live = sessionFor(MS45_SGBD).comm;
  if (live) return live;
  const kept = fbState.dme.wire;
  if (kept) {
    flashLog.note(
      'The DME session has been dropped since identify; the reset request uses the wire parameters identify ended on'
    );
    return kept;
  }
  let seed = await ms45Job('aif_lesen', '');
  if (!seed.ok) {
    flashLog.note(
      `The session seed went unanswered (${seed.error || seed.status || 'no answer'}); asking again`
    );
    await new Promise((r) => setTimeout(r, 1500));
    seed = await ms45Job('aif_lesen', '');
  }
  const comm = sessionFor(MS45_SGBD).comm;
  if (!comm)
    throw new Error(
      `The DME did not open a session for the reset request (${seed.error || seed.status || 'no answer'}). Run Identify and try again.`
    );
  return comm;
}

/**
 * Reset the DME into the fast flasher by holding the K-line low across the
 * reboot, then take its HELLO; retried once.
 * @param {string} owner - named on the cable claim
 * @returns {Promise<{claim: object, link: object}>} caller releases both
 * @throws {Error} when no attempt reached the flasher
 */
async function fbDmeEnterFastFlasher(owner, ui, opts = {}) {
  let lastError = null;
  // A flasher may still be running: reconnect instead of resetting.
  if (fbDmeFastLive()) {
    const justTriggered = !!(
      fbState &&
      fbState.dme &&
      fbState.dme.bootLoader &&
      fbState.dme.bootLoader.triggered
    );
    ui.notice(
      opts.intoInstaller
        ? 'Reconnecting to the installer…'
        : justTriggered
          ? 'Fast flasher started…'
          : 'A fast flash was interrupted earlier: reconnecting to the flasher…'
    );
    const claim = await webClaimBus(owner);
    const link = fastFlashWire.webLink(webBus, {
      onStep: (st) => flashLog.note(st),
    });
    try {
      const stamp = await link.resume();
      // Installed flasher, bootloader, or a RAM flasher (blank stamp).
      const magic = String.fromCharCode(...stamp.subarray(0, 6));
      const blank = stamp.subarray(0, 16).every((b) => b === 0xff);
      if (/^MS45(QF|BL)$/.test(magic) || blank) {
        flashLog.note(
          blank
            ? 'Reconnected to the triggered fast flasher (blank ext stamp)'
            : 'Reconnected to the fast flasher left running by an interrupted session'
        );
        ui.entry(FB_FAST_ENTRY_PCT);
        return { claim, link };
      }
    } catch (e) {
      flashLog.note(
        `No flasher left running (${e.message}); entering it normally`
      );
    }
    try {
      await link.leave();
    } catch (e) {
      /* next job reopens the port */
    }
    claim.release();
    fbDmeSetFastLive(false);
  }
  for (let attempt = 1; attempt <= FB_FAST_ENTRY_TRIES; attempt++) {
    ui.stage(
      `Resetting the DME into the fast flasher…${attempt > 1 ? ` (attempt ${attempt})` : ''}`
    );
    ui.entry(attempt > 1 ? 3 : 1);
    // Get wire parameters before claiming the cable.
    const comm = await fbDmeFastWireParams();
    // Send the reset once; never retransmit to a rebooting DME.
    const claim = await webClaimBus(owner);
    let reply;
    try {
      reply = await claim.exchange([0xb8, 0x12, 0xf1, 0x02, 0x11, 0x01], {
        ...comm,
        noRetransmit: true,
      });
    } catch (e) {
      claim.release();
      throw new Error(
        `The DME did not answer the reset request (${e.message}). If a fast flash was just tried, the DME may be waiting in the flasher: switch the ignition off for ten seconds and back on, then Identify. Nothing was written.`,
        {
          cause: e,
        }
      );
    }
    if (!reply || !Array.from(reply).includes(0x51)) {
      claim.release();
      throw new Error('The DME refused the reset request.');
    }
    // Hold the line low at once; a late hold waits to pass the bootloader.
    if (opts.late) {
      const ms = FB_FAST_LATE_MS[Math.min(attempt, FB_FAST_LATE_MS.length) - 1];
      flashLog.note(
        `Late hold: the line goes low ${ms} ms after the reset's reply`
      );
      await new Promise((r) => setTimeout(r, ms));
    }
    try {
      await webBus.port.setSignals({ break: true });
    } catch (e) {
      // Release the claim or the cable stays taken.
      claim.release();
      webDropSession(MS45_SGBD);
      throw new Error(
        `The K-line could not be held low after the reset (${e.message}). The DME restarted on its program; nothing was written.`,
        { cause: e }
      );
    }
    // The DME may come up in the flasher.
    webDropSession(MS45_SGBD);
    fbDmeSetFastLive(true);
    const link = fastFlashWire.webLink(webBus, {
      onStep: (what) => {
        ui.stage(what);
        ui.entry(attempt > 1 ? 4 : 2);
      },
    });
    try {
      const stamp = await link.enter({ onLine: fbDmeNoteLine });
      const magic = String.fromCharCode(...stamp.subarray(0, 6));
      if (magic !== 'MS45QF' && magic !== 'MS45BL')
        throw new Error(
          `The DME answered, but its HELLO stamp read "${magic}", not a fast flasher.`
        );
      fbDmeSetFastLive(true);
      return { claim, link };
    } catch (e) {
      lastError = e;
      try {
        await link.leave();
      } catch (e2) {
        /* next job reopens the port */
      }
      claim.release();
      flashLog.note(
        `Fast flasher entry attempt ${attempt} missed: ${e.message}`
      );
      // Reset again only if the DME is back on its program.
      await new Promise((r) => setTimeout(r, FB_FAST_REBOOT_MS));
      const probe = await ms45Job('aif_lesen', '');
      if (!probe.ok) {
        flashLog.note(
          `The DME does not answer on its program after the reset (${probe.error || probe.status || 'no answer'}): it is most likely waiting in the fast flasher`
        );
        throw new Error(
          'The DME did not answer. Nothing was written. Switch the ignition off for ten seconds and back on.',
          { cause: e }
        );
      }
      fbDmeSetFastLive(false);
      flashLog.note(
        'The DME is back on its program: the reset was a safe miss'
      );
    }
  }
  // Key-on entry lands in the bootloader, so skip it for a late hold.
  const keyed = opts.late ? null : await fbDmeEnterAtKeyOn(owner, ui);
  if (keyed) return keyed;
  throw new Error(
    `The DME did not enter the fast flasher (${lastError ? lastError.message : 'no answer'}). It is running its normal program; nothing was written.`
  );
}

/** @param {{low: boolean, text: string}} line - heard while held low */
function fbDmeNoteLine(line) {
  flashLog.note(
    `Line check while held low: ${line.text}${line.low ? ' (the line went low)' : ' (the line did NOT go low)'}`
  );
}

/**
 * Enter the flasher by holding the K-line low through a user key cycle.
 * @param {string} owner
 * @param {object} ui
 * @returns {Promise<{claim: object, link: object}|null>} null when declined
 * @throws {Error} when the flasher did not answer
 */
async function fbDmeEnterAtKeyOn(owner, ui) {
  if (
    !(await fbConfirm(
      'The reset did not reach the fast flasher. It can also be entered at key-on: BMWeb holds the K-line low, you switch the ignition OFF, wait 10 seconds, and switch it back ON (engine off), then press OK.\n\nTry that now?',
      owner
    ))
  )
    return null;
  ui.stage('Holding the K-line low: switch the ignition off and on');
  const claim = await webClaimBus(owner);
  const link = fastFlashWire.webLink(webBus, {
    onStep: (what) => ui.stage(what),
  });
  const holdUntil = fbMessage(
    'The K-line is held low now.\n\n1. Switch the ignition OFF.\n2. Wait 10 seconds.\n3. Switch the ignition ON (do not start the engine).\n4. Press OK.',
    owner
  ).then(() => new Promise((r) => setTimeout(r, 1500)));
  fbDmeSetFastLive(true);
  try {
    const stamp = await link.enter({ holdUntil, onLine: fbDmeNoteLine });
    const magic = String.fromCharCode(...stamp.subarray(0, 6));
    // Key-on entry lands in the bootloader's flasher when one is installed.
    if (magic !== 'MS45QF' && magic !== bl.MAGIC)
      throw new Error(
        `The DME answered, but its HELLO stamp read "${magic}", not a fast flasher.`
      );
    flashLog.note('Entered the fast flasher at key-on');
    return { claim, link };
  } catch (e) {
    try {
      await link.leave();
    } catch (e2) {
      /* next job reopens the port */
    }
    claim.release();
    flashLog.note(`Key-on entry missed: ${e.message}`);
    throw new Error(
      `The fast flasher did not answer at key-on either (${e.message}). Nothing was written. Switch the ignition off for ten seconds and back on, then Identify: the DME starts its program again.`,
      { cause: e }
    );
  }
}

/**
 * Check for a ready flasher and a cable that can hold a break; explain if not.
 * @param {string} title
 * @returns {Promise<boolean>}
 */
async function fbDmeFastFlasherAvailable(title) {
  const d = fbState.dme;
  if (!(d.fastFlasher && d.fastFlasher.ready)) {
    await fbMessage(
      fastFlasher.describe(d.fastFlasher) +
        '\n\nRun Identify; without a fast flasher, install the fast flash bootloader from Custom Options.',
      title
    );
    return false;
  }
  return fbDmeFastCableOk(title);
}

/**
 * Check the cable can hold a break.
 * @param {string} title
 * @returns {Promise<boolean>}
 */
async function fbDmeFastCableOk(title) {
  if (
    typeof webBus === 'undefined' ||
    !webBus.port ||
    !webBus.port.setSignals
  ) {
    await fbMessage(
      `${title} needs a cable with a break line (a Web Serial port or a gateway). The macOS bridge cannot hold the line for the reset trigger.`,
      title
    );
    return false;
  }
  return true;
}

/**
 * Write the loaded program pair (and calibration) through the fast flasher.
 * @param {{carry?: (flash: Uint8Array, mpc: Uint8Array) =>
 *   {flash: Uint8Array, mpc: Uint8Array}, patch?: (flash: Uint8Array,
 *   mpc: Uint8Array) => {flash: Uint8Array, mpc: Uint8Array},
 *   patchName?: string, title?: string, confirmed?: boolean,
 *   after?: () => Promise<void>, enter?: () => Promise<*>}} [opts]
 *   - carry: replaces the flasher code; patch: applied last; after: replaces
 *   the identify; enter: starts a flasher before connecting.
 */
async function fbDmeFastFlashProgram(opts = {}) {
  const d = fbState.dme;
  if (!d.identified || !d.flash || !d.mpc) return;
  // With `enter` there is no flasher yet: check only the cable.
  if (
    !(await (opts.enter
      ? fbDmeFastCableOk('Fast Flash Program')
      : fbDmeFastFlasherAvailable('Fast Flash Program')))
  )
    return;

  const prompts = await fbDmeProgramMatchPrompts('Fast Flash Program');
  if (!prompts) return;
  let images;
  try {
    images = fbDmeApplyProgramEdits(prompts);
    // The program is written without an installed flasher unless carry says otherwise.
    const carry = opts.carry || fastFlasher.withoutFlasher;
    const carried = carry(images.source, images.mpc);
    images = { source: carried.flash, mpc: carried.mpc };
    // The patch goes last; it fixes its own checksums.
    if (opts.patch) {
      const patched = opts.patch(images.source, images.mpc);
      images = { source: patched.flash, mpc: patched.mpc };
    }
  } catch (e) {
    await fbMessage(e.message, e.title || 'Fast Flash Program');
    return;
  }
  const { source, mpc } = images;
  const hasCal = d.flash.length >= 0x5d000 && !fbDmeProgramHasNoTune();
  const progRef = ms45ReadAscii(source, 0x6031c, 12);
  // Signed external image, against this MPC.
  const chipImage = fbDmeChipImage(source, mpc, hasCal);
  await fbDmeFastFlash({
    title: opts.title || 'Fast Flash Program',
    confirmed: !!opts.confirmed,
    after: opts.after,
    operation: 'fast-flash-program',
    what: 'program',
    confirm:
      `${fbDmeProgramLead(true)}\n\n` +
      `${fbDmeProgramTuneNote(hasCal)}\n\n` +
      'Keep the ignition on, a charger on the battery and the cable plugged in until it has finished. An interrupted write leaves the program without its valid marks, and the DME stays in the flasher until a flash completes.\n\n' +
      'Write the program?',
    note: `DME ${d.ident.hwRef} / prog ${progRef || '(unreadable)'} / ${opts.enter ? 'one-click (selector-5 grant)' : fastFlasher.describe(d.fastFlasher)}${d.flashName ? ` / ${d.flashName}` : ''}${d.mpcName && d.mpcName !== d.flashName ? ` + ${d.mpcName}` : ''}`,
    prepare: async () => {
      if (opts.enter) await opts.enter();
      return { attach: ['fast_program_ext.bin', chipImage] };
    },
    push: async (client, cb) => {
      // Flashers 23+ take the calibration inside the program push; older ones first.
      const calInside = hasCal && fbDmeBodyVersion() >= 23;
      const calShare = hasCal && !calInside ? FB_FAST_CAL_SHARE : 0;
      if (hasCal && !calInside)
        await fastFlashWire.pushCal(
          client,
          chipImage.slice(MS45_CAL_START, MS45_CAL_START + MS45_CAL_LENGTH),
          { ...cb, progress: (p) => cb.progress((p * calShare) / 100) },
          { reset: false }
        );
      return fastFlashWire.pushProgram(
        client,
        chipImage,
        {
          ...cb,
          progress: (p) => cb.progress(calShare + (p * (100 - calShare)) / 100),
        },
        {
          mpc,
          cal: calInside
            ? chipImage.slice(MS45_CAL_START, MS45_CAL_START + MS45_CAL_LENGTH)
            : null,
          pagesets: true,
          // Erase the external sectors while the MPC phase runs.
          backgroundErase: fbDmeBodyVersion() >= 23,
          pipeline:
            fbDmeBodyVersion() >= FB_PIPELINE_VERSION && fbDmePipelineWanted(),
          // Write external chunks while the MPC pages write.
          interleave:
            fbDmeBodyVersion() >= fastFlashWire.INTERLEAVE_VERSION &&
            fbDmeInterleaveWanted(),
          block0InSets: fbDmeBlock0InSets(),
        }
      );
    },
  });
}
