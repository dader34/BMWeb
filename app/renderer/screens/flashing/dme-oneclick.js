// Runs DME operations through the fast flasher started in RAM, without
// installing it, when no ready flasher is on the DME.
// Starting the flasher writes nothing to flash.
/* exported fbDmeOneClickDue, fbDmeOneClickFlashTune, fbDmeOneClickFlashProgram, fbDmeOneClickRead, fbOneClickToolsHtml, fbOneClickToolsRefresh */

/**
 * Whether operations should start the fast flasher in RAM.
 * @returns {boolean}
 */
function fbDmeOneClickDue() {
  const d = fbState.dme;
  return fbFastFlasherWanted() && !(d && d.fastFlasher && d.fastFlasher.ready);
}

/**
 * Why the fast flasher cannot be started in RAM, or null.
 * @param {{ms451?: boolean}} [opts] - ms451: require MS45.1.
 * @returns {string|null}
 */
function fbDmeOneClickGateWhy(opts = {}) {
  const d = fbState.dme;
  if (!d || !d.identified) return 'Identify the DME first.';
  // MS45 hardware only; refuse anything else.
  if (!d.ident || !d.ident.hwRef)
    return 'Identify did not report a hardware reference; the one-click needs it to confirm this is an MS45 DME.';
  const hw = String(d.ident.hwRef);
  if (!(hw === '0044570' || hw === '0044560'))
    return `The one-click is validated for MS45 DMEs only (hw 0044570 or 0044560); this DME reports hw ${hw}. Not running it.`;
  if (opts.ms451 && !fbDmeIsMs451()) return 'This tool is MS45.1 only.';
  if (typeof webBus === 'undefined' || !webBus.port)
    return 'Needs a cable (a Web Serial port or a gateway).';
  if (
    typeof fastFlasherBlob === 'undefined' ||
    typeof triggerWire === 'undefined' ||
    typeof oneClick === 'undefined'
  )
    return 'The one-click client is not loaded in this build.';
  return null;
}

/**
 * The gate for starting the fast flasher in RAM, with its dialog.
 * @param {string} title
 * @param {{ms451?: boolean}} [opts]
 * @returns {Promise<boolean>}
 */
async function fbDmeOneClickGate(title, opts = {}) {
  const why = fbDmeOneClickGateWhy(opts);
  if (why) {
    await fbMessage(why, title);
    return false;
  }
  return true;
}

/** Time limit for the RAM flasher's upload and HELLO, in ms. */
const FB_ONECLICK_PICKUP_MS = 20000;

/** The flasher code from the bootstrap blob. */
function fbDmeOneClickBody() {
  return triggerWire.triggerBodyFromBlob(fastFlasherBlob);
}

// Entry stage messages mapped to a progress percentage.
const FB_ENTRY_STAGE_PCT = [
  [/^Answering the selector-5 login \(seed (\d+)\)/, (m) => 4 + +m[1] * 5], // 9, 14, 19, 24
  [/^Opening the programming session/, 28],
  [/^Stopping the DME program/, 32],
  [/^Staging the fast flasher/, 36], // progress callback carries 36..48
  [/^Arming the fast flasher/, 50],
  [/^Firing/, 55],
  [/^Uploading the fast flasher/, 60],
  [/^Asking the flasher for its HELLO/, 92],
  [/^The flasher answered at/, 98],
];

/** Moves the entry progress bar for a stage message. */
function fbOneClickStage(s) {
  for (const [re, pct] of FB_ENTRY_STAGE_PCT) {
    const m = re.exec(s);
    if (!m) continue;
    const p = typeof pct === 'function' ? pct(m) : pct;
    fbEntryProgressSet(p);
    return;
  }
}

// Entry progress: forward only, creeping between stages.
let fbEntryPct = 0;
let fbEntryCap = 0;
let fbEntryNoted = false;
let fbEntryTimer = null;

function fbEntryProgressReset() {
  fbEntryPct = 0;
  fbEntryCap = 0;
  fbEntryNoted = false;
  if (fbEntryTimer) {
    clearInterval(fbEntryTimer);
    fbEntryTimer = null;
  }
}

function fbEntryProgressPaint() {
  fbSetStatusInPlace(`Entering fast flasher: ${fbEntryPct}%`);
  if (typeof fbProgress === 'function') fbProgress(fbEntryPct);
}

function fbEntryProgressStartDrift() {
  if (fbEntryTimer) return;
  fbEntryTimer = setInterval(() => {
    if (fbEntryPct >= fbEntryCap || fbEntryPct >= 99) return;
    fbEntryPct += 1;
    fbEntryProgressPaint();
  }, 100);
}

function fbEntryProgressSet(p) {
  const target = Math.max(0, Math.min(100, Math.round(p)));
  fbEntryPct = Math.max(fbEntryPct, target);
  fbEntryCap = Math.max(fbEntryCap, fbEntryProgressNextCap(target));
  if (!fbEntryNoted) {
    flashLog.note('Entering the fast flasher…');
    fbEntryNoted = true;
  }
  fbEntryProgressPaint();
  fbEntryProgressStartDrift();
}

// One short of the next stage's percentage.
function fbEntryProgressNextCap(pct) {
  const nexts = [9, 14, 19, 24, 28, 32, 36, 50, 55, 60, 92, 98, 100];
  for (const n of nexts) if (n > pct) return n - 1;
  return 99;
}

function fbEntryProgressDone() {
  if (fbEntryTimer) {
    clearInterval(fbEntryTimer);
    fbEntryTimer = null;
  }
  fbEntryPct = 100;
  fbEntryCap = 100;
  fbEntryProgressPaint();
  flashLog.note('Entered the fast flasher');
}

/**
 * Starts the fast flasher in RAM and connects to it, marking it ready.
 * @param {string} title - For the bus claim.
 * @param {{stage?: (s: string) => void, entry?: (pct: number) => void}} [ui]
 * @returns {Promise<object>} The detection (with `triggered`).
 * @throws {Error}
 */
async function fbDmeOneClickTrigger(title, ui = {}) {
  // Never fire at anything but an MS45.
  const d = fbState.dme;
  const hw = d && d.ident && d.ident.hwRef ? String(d.ident.hwRef) : '';
  if (!(hw === '0044570' || hw === '0044560'))
    throw new Error(
      `The one-click is validated for MS45 DMEs only (hw 0044570 or 0044560); this DME reports hw "${hw || '(none)'}". Not sending the chain.`
    );
  fbEntryProgressReset();
  const stage = ui.stage || fbOneClickStage;
  const sender = ms45LiveTuneSender({});
  const body = fbDmeOneClickBody();
  try {
    await oneClick.grantAndFire(sender, body, {
      stage,
      // Must match the DME's part number or the flasher never runs.
      partNo: hw,
      note: () => {},
      progress: (n, total) => {
        const pct = 36 + Math.floor(((48 - 36) * n) / Math.max(1, total));
        fbEntryProgressSet(pct);
        if (ui.entry) ui.entry(Math.max(1, Math.floor((n * 4) / total)));
      },
    });
  } catch (e) {
    fbEntryProgressReset();
    throw new Error(e.message, { cause: e });
  }
  // The flasher now owns the line; reconnect as to an interrupted session.
  webDropSession(MS45_SGBD);
  let det;
  const claim = await webClaimBus(title);
  try {
    const link = fastFlashWire.webLink(webBus, {
      onStep: (s) => stage(s),
    });
    try {
      let stamp;
      try {
        stamp = await link.upload(triggerWire.triggerUploadFrame(body), {
          within: FB_ONECLICK_PICKUP_MS,
        });
      } catch (e) {
        if (!e || !e.timedOut) throw e;
        throw new Error(
          `nothing came back within ${FB_ONECLICK_PICKUP_MS / 1000} s; switch the ignition off for ten seconds and back on, then Identify`,
          { cause: e }
        );
      }
      det = fastFlasher.parseDetection(null, stamp);
      if (!det || !det.supported) {
        // A RAM flasher has a blank stamp; describe the known flasher instead.
        // Flags: 0x02 boot area window, 0x10 EEPROM read window.
        det = {
          version: fastFlasher.VERSION,
          flags: 0x12,
          gateCpu: 0,
          entryCpu: 0,
          hooked: false,
          ours: true,
          supported: true,
          mpc: true,
          reads: true,
          aifWipe: true,
          ready: true,
        };
      }
    } finally {
      try {
        await link.leave();
      } catch (e) {
        /* the port is reset below anyway */
      }
    }
  } catch (e) {
    fbEntryProgressReset();
    fbSetStatus('The fast flasher did not answer');
    throw new Error(
      `The one-click fired, but the flasher did not answer its HELLO (${e.message}).`,
      { cause: e }
    );
  } finally {
    claim.release();
  }
  // Mark it live so the shared session resumes instead of resetting.
  det = {
    ...det,
    hooked: true,
    ready: true,
    triggered: true,
    bootLoader: false,
  };
  fbState.dme.fastFlasher = det;
  // Also present it as a bootloader; `triggered` tells the two apart.
  fbState.dme.bootLoader = {
    version: fastFlasher.VERSION,
    flags: det.flags,
    stampAt: 0, // In RAM, no installed stamp.
    triggered: true,
  };
  fbDmeSetFastLive(true);
  fbEntryProgressDone();
  return det;
}

// Old name of fbDmeOneClickTrigger.
const fbDmeOneClickInto = fbDmeOneClickTrigger;

/**
 * Asks before a flash through the RAM flasher.
 * @param {string} title
 * @param {'calibration'|'program'} what
 * @returns {Promise<boolean>}
 */
async function fbDmeOneClickConfirm(title, what) {
  const d = fbState.dme;
  const tune =
    what === 'program'
      ? `${fbDmeProgramTuneNote(d.flash.length >= 0x5d000 && !fbDmeProgramHasNoTune())}\n\n`
      : '';
  const ok = await fbConfirm(
    (what === 'program'
      ? `${fbDmeProgramLead(true)}\n\n`
      : `${title} starts the fast flasher on the DME (it runs from RAM, nothing is installed) and rewrites the calibration sector.\n\n`) +
      tune +
      `Keep the ignition on, a charger on the battery and the cable plugged in until it has finished. An interrupted write leaves the ${what} without its valid marks, and the DME stays in the flasher until a flash completes.\n\n` +
      `Write the ${what === 'program' ? 'program' : 'tune'}?`,
    title
  );
  if (!ok) flashLog.note(`${title} not confirmed: nothing was sent to the car`);
  return ok;
}

/** Flash Tune through the fast flasher started in RAM. */
async function fbDmeOneClickFlashTune() {
  const d = fbState.dme;
  if (!d.identified || !d.flash) return;
  if (!(await fbDmeOneClickGate('Flash Tune'))) return;
  if (!(await fbDmeMapSwitchTuneOk('Flash Tune'))) return;
  if (!(await fbDmeOneClickConfirm('Flash Tune', 'calibration'))) return;
  await fbDmeFastFlash({
    title: 'Flash Tune',
    operation: 'oneclick-flash-tune',
    what: 'calibration',
    confirmed: true,
    note: `DME ${d.ident.hwRef} / prog ${d.ident.progRef} / one-click (selector-5 grant)${d.flashName ? ` / file ${d.flashName}` : ''}`,
    async prepare() {
      // Check the calibration while the DME still runs its program.
      const cal = await fbDmePrepareTuneCal({ plainRead: true });
      const signedCal = ms45Checksums.signParameters(
        ms45Checksums.correctParameterChecksums(cal)
      );
      await fbDmeOneClickInto('Flash Tune');
      return { attach: ['fast_tune_cal_0x40000.bin', signedCal], signedCal };
    },
    push: (client, cb, p) => fastFlashWire.pushCal(client, p.signedCal, cb),
  });
}

/** Flash Program through the fast flasher started in RAM. */
async function fbDmeOneClickFlashProgram(opts = {}) {
  const d = fbState.dme;
  if (!d.identified || !d.flash || !d.mpc) return;
  if (!(await fbDmeOneClickGate('Flash Program'))) return;
  // Ask before the flasher starts, unless the caller already asked.
  if (
    !opts.confirmed &&
    !(await fbDmeOneClickConfirm('Flash Program', 'program'))
  )
    return;
  await fbDmeFastFlashProgram({
    confirmed: true,
    enter: () => fbDmeOneClickInto('Flash Program'),
  });
}

/** Read DME through the fast flasher started in RAM. */
async function fbDmeOneClickRead() {
  const d = fbState.dme;
  if (!d.identified) return;
  if (!(await fbDmeOneClickGate('Read DME'))) return;
  const full = !!d.fullBin;
  // Save once, however often the push runs.
  let saved = false;
  await fbDmeFastFlash({
    title: 'Read DME',
    operation: 'oneclick-read',
    what: 'read',
    confirmed: true,
    note: `DME ${d.ident.hwRef} / prog ${d.ident.progRef} / one-click read, ${full ? 'full' : 'tune'}`,
    async prepare() {
      await fbDmeOneClickInto('Read DME');
      return {};
    },
    push: async (client, cb) => {
      const t0 = Date.now();
      let flash;
      let mpc = null;
      if (full) {
        cb.stage('Reading the external flash');
        flash = await fastFlashWire.readArea(client, 0, 0x100000, (n) =>
          cb.progress(Math.floor((n * 85) / 0x100000))
        );
        cb.stage('Reading the MPC');
        mpc = await fastFlashWire.readArea(
          client,
          fastFlashWire.MPC_WINDOW,
          MS45_MPC_LENGTH,
          (n) => cb.progress(85 + Math.floor((n * 15) / MS45_MPC_LENGTH))
        );
      } else {
        cb.stage('Reading the calibration');
        flash = await fastFlashWire.readArea(
          client,
          MS45_CAL_START,
          MS45_CAL_LENGTH,
          (n) => cb.progress(Math.floor((n * 100) / MS45_CAL_LENGTH))
        );
      }
      const s = Math.round((Date.now() - t0) / 1000);
      // Save before the restart so a finished read is not lost.
      if (!saved) {
        fbDmeSaveRead(flash, mpc);
        saved = true;
      }
      flashLog.note(
        `One-click read: ${flash.length + (mpc ? mpc.length : 0)} bytes in ${s} s`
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

// ---- bootloader section ----
/** The Fast page's "Restore stock bootloader" section. */
function fbOneClickToolsHtml() {
  return `
      <div class="fb-section" id="fb-restore-stock-section" hidden>
        <div class="fb-code">BOOTLOADER</div>
        <div class="fb-row">
          <button class="btn danger" id="fb-restore-stock-btn" disabled
            title="Takes the fast flash bootloader ring off the boot sector. No files needed — the program, tune and MPC are kept.">Restore stock bootloader</button>
        </div>
        <div class="fb-faint" id="fb-restore-stock-reason"></div>
      </div>`;
}

/** Refreshes the Fast page's bootloader section. */
function fbOneClickToolsRefresh() {
  fbRestoreStockRefresh();
}

/** Shows the restore section when Identify found the bootloader. */
function fbRestoreStockRefresh() {
  const sec = fbEls['restore-stock-section'];
  if (!sec) return;
  const d = fbState.dme;
  const hasBl = !!(d && d.bootLoader);
  sec.hidden = !hasBl;
  if (!hasBl) return;

  if (!fbEls['restore-stock-btn'].dataset.wired) {
    fbEls['restore-stock-btn'].dataset.wired = '1';
    fbEls['restore-stock-btn'].onclick = () => {
      fbShowPage('flashing');
      fbDmeGuard('Restore stock bootloader', fbBlRestore);
    };
  }

  const why =
    (typeof fbBlRestoreWhyNot === 'function' ? fbBlRestoreWhyNot() : null) ||
    (fbState.running ? 'Busy.' : null);
  fbEls['restore-stock-btn'].disabled = !!why;
  fbEls['restore-stock-reason'].textContent =
    why ||
    (typeof fbBlHasInstallerRing === 'function' && fbBlHasInstallerRing()
      ? 'Ready: the installer ring is already on the DME, so only the second stage runs.'
      : 'Ready: takes the BL ring off the boot sector. No files needed — the program and tune are kept.');
}
