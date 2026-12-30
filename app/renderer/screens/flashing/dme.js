// DME (MS45) side of Flashing/Tuning: panel, state, Identify and Read DME.
// Every write asks before it starts and logs to a session.
/* exported fbDmeFreshState, fbDmePanelHtml, fbDmeWire, fbDmeReset, fbDmeRefresh, fbDmeIdentify, fbDmeIsMs45, fbDmeIsMs451,fbDmeReadProtocol, fbDmeGuard, fbDmeReadCarCalibration, fbDmeFlashProgramRoute */

/** @returns {Object} A fresh DME state. */
function fbDmeFreshState() {
  return {
    identified: false,
    ident: {
      vin: '',
      hwRef: '',
      swRef: '',
      progRef: '',
      programmingStatus: '',
      diagProtocol: '',
      type: '',
    },
    aif: {},
    fullBin: false,
    flash: null,
    mpc: null,
    flashName: '',
    mpcName: '',
    /** '0PA' | '0DA' | null for raw binaries. */
    exchangeKind: null,
    exchangeTuneLoaded: false,
    ews: false,
    /** Engine protection to flash: undefined = as loaded, null = none. */
    protect: undefined,
    carProgramEwsDeleted: null,
    carTuneEwsDeleted: null,
    carMapSwitch: null,
    /** 'blocks' or 'copy' (older layout). */
    carMapLayout: null,
    /** Maps on the car including map 1; null when only map 1. */
    carMapCount: null,
    /** The car's rev limit in rpm, or null. */
    carRevLimit: null,
    /** 'livetune' when the MPC free area holds the live-tune program, else null. */
    carProgramKind: null,
    /** The installed fast flasher's detection, or null. */
    fastFlasher: null,
  };
}

/** @returns {string} The DME panel's markup. */
function fbDmePanelHtml() {
  return `
    <div class="fb-panel" id="fb-dme-panel" hidden>
      <button class="btn fb-wide" id="fb-dme-read" disabled>Read DME</button>
      <button class="btn fb-wide" id="fb-dme-read-maps" hidden title="Reads map 1 and map 2 from the car and saves each as a tune file.">Read Installed Maps</button>
      <button class="btn fb-wide" id="fb-dme-load1" disabled>Load File / .0da</button>
      <div class="fb-mono fb-faint fb-name" id="fb-dme-name1" hidden></div>
      <div class="fb-pill" id="fb-dme-exchange" hidden><span id="fb-dme-exchange-text"></span><button class="fb-x" id="fb-dme-exchange-remove" title="Remove the loaded file.">&#x2715;</button></div>
      <button class="btn fb-wide" id="fb-dme-load2" disabled hidden>Load File 2 (MPC Flash)</button>
      <div class="fb-mono fb-faint fb-name" id="fb-dme-name2" hidden></div>
      <div class="fb-pill" id="fb-dme-tune" hidden><span id="fb-dme-tune-text"></span><button class="fb-x" id="fb-dme-tune-remove" title="Remove the tune. The tune on the car is then left as it is.">&#x2715;</button></div>
      <button class="btn danger fb-wide" id="fb-dme-flash-program" disabled hidden>Flash Program</button>
      <button class="btn danger fb-wide" id="fb-dme-flash-tune" disabled>Flash Tune</button>
      <label class="fb-check"><input type="checkbox" id="fb-dme-fullbin" disabled> Full Binary</label>
    </div>`;
}

function fbDmeWire() {
  fbEls['dme-read'].onclick = () =>
    fbDmeGuard('Read DME', () =>
      fbDmeUseFastFlasher() && fbState.dme.fastFlasher.reads
        ? fbDmeFastRead()
        : fbDmeOneClickDue()
          ? fbDmeOneClickRead()
          : fbDmeRead()
    );
  fbEls['dme-read-maps'].onclick = () =>
    fbDmeGuard('Read Installed Maps', fbDmeReadInstalledMaps);
  fbEls['dme-load1'].onclick = () => fbDmeLoadFile1();
  fbEls['dme-load2'].onclick = () => fbDmeLoadFile2();
  fbEls['dme-exchange-remove'].onclick = () => {
    fbDmeClearExchangeFile(true);
    fbOptionsRefreshEwsGate();
  };
  fbEls['dme-tune-remove'].onclick = () => {
    fbDmeRemovePairedTune();
    fbOptionsRefreshEwsGate();
    fbSetStatus('Removed the tune. The tune on the car will be left as it is.');
  };
  // Installed fast flasher, else one started in RAM, else the stock loader.
  fbEls['dme-flash-tune'].onclick = () =>
    fbDmeGuard('Flash Tune', () =>
      fbDmeUseFastFlasher()
        ? fbDmeFastFlashTune()
        : fbDmeOneClickDue()
          ? fbDmeOneClickFlashTune()
          : fbDmeViaStockLoader('Flash Tune', fbDmeFlashTune)
    );
  fbEls['dme-flash-program'].onclick = () =>
    fbDmeGuard('Flash Program', fbDmeFlashProgramRoute);
  fbEls['dme-fullbin'].onchange = () => fbDmeFullBinChanged();
}

/**
 * Flash Program by whichever route reaches this DME.
 * @param {{confirmed?: boolean}} [opts] - confirmed: the caller already asked.
 * @returns {Promise<*>}
 */
function fbDmeFlashProgramRoute(opts = {}) {
  const confirmed = !!opts.confirmed;
  return fbDmeUseFastFlasher()
    ? fbDmeFastFlashProgram({ confirmed })
    : fbDmeOneClickDue()
      ? fbDmeOneClickFlashProgram({ confirmed })
      : fbDmeViaStockLoader('Flash Program', () =>
          fbDmeFlashProgram({ confirmed })
        );
}

/**
 * Whether to use the installed fast flasher: wanted, ready, and the cable can hold a break.
 * @returns {boolean}
 */
function fbDmeUseFastFlasher() {
  const f = fbState.dme.fastFlasher;
  if (!fbFastFlasherWanted() || !f || !f.ready) return false;
  const breakLine =
    typeof webBus !== 'undefined' && webBus.port && !!webBus.port.setSignals;
  if (!breakLine)
    flashLog.note(
      'Fast flasher on the DME, but this cable cannot hold the break line: using the stock loader'
    );
  return breakLine;
}

function fbDmeReset() {
  const keepSettings = fbState.dme;
  fbState.dme = fbDmeFreshState();
  if (keepSettings) fbState.dme.fullBin = false;
  if (fbEls['dme-fullbin']) fbEls['dme-fullbin'].checked = false;
}

/** Updates the DME controls from the state. */
function fbDmeRefresh() {
  const d = fbState.dme;
  if (!d || !fbEls['dme-panel']) return;
  const dev = fbDevUi();
  const full = d.fullBin;
  const canLoad = d.identified || dev;
  fbEls['dme-read'].disabled = !d.identified;
  fbEls['dme-read-maps'].hidden = !(
    d.carMapSwitch === 'current' || d.carMapSwitch === 'earlier'
  );
  fbEls['dme-fullbin'].disabled = !canLoad;
  fbEls['dme-load1'].disabled = !canLoad || d.exchangeKind != null;
  // One-file full reads need no separate MPC.
  const oneFile = full && fbDmeFullOneFile() && d.exchangeKind !== '0PA';
  fbEls['dme-load1'].textContent = !full
    ? 'Load File / .0da'
    : oneFile
      ? 'Load full program'
      : 'Load External / .0pa';
  fbEls['dme-load2'].hidden = !full || oneFile;
  fbEls['dme-load2'].disabled =
    !canLoad ||
    (d.exchangeKind === '0PA' ? d.exchangeTuneLoaded : d.exchangeKind != null);
  fbEls['dme-load2'].textContent =
    d.exchangeKind === '0PA'
      ? 'Load .0da (optional)'
      : full
        ? 'Load MPC'
        : 'Load File 2 (MPC Flash)';
  fbEls['dme-flash-program'].hidden = !full;
  fbEls['dme-flash-tune'].hidden = full;
  const noTune = d.exchangeKind === '0PA' && !d.exchangeTuneLoaded;
  fbEls['dme-flash-tune'].disabled = !(
    d.identified &&
    d.flash &&
    !noTune &&
    (full ? d.mpc : true)
  );
  fbEls['dme-flash-program'].disabled = !(
    d.identified &&
    full &&
    d.flash &&
    d.mpc
  );
  const raw = d.exchangeKind == null;
  fbEls['dme-name1'].hidden = !(raw && d.flash && d.flashName);
  fbEls['dme-name1'].textContent = d.flashName || '';
  fbEls['dme-name2'].hidden = !(
    raw &&
    full &&
    d.mpc &&
    d.mpcName &&
    d.mpcName !== d.flashName
  );
  fbEls['dme-name2'].textContent = d.mpcName || '';
  fbEls['dme-exchange'].hidden = d.exchangeKind == null;
  fbEls['dme-tune'].hidden = !d.exchangeTuneLoaded;
}

/**
 * Runs a DME action with the cable checked and errors shown.
 * @param {string} title
 * @param {() => Promise<void>} fn
 */
async function fbDmeGuard(title, fn, opts = {}) {
  if (fbState.running) return;
  if (!(await fbEnsureCable())) return;
  fbBusy(true);
  try {
    // Start the fast flasher in RAM unless the DME already has one.
    if (opts.autoEnter) {
      const d = fbState.dme;
      const hasRing =
        d && d.bootLoader && d.bootLoader.version && !d.bootLoader.triggered;
      const hasResidentBody =
        d && d.fastFlasher && d.fastFlasher.ready && !d.fastFlasher.triggered;
      const bodyLive =
        d &&
        d.bootLoader &&
        d.bootLoader.triggered &&
        typeof fbDmeFastLive === 'function' &&
        fbDmeFastLive();
      if (!hasRing && !hasResidentBody && !bodyLive) {
        if (typeof fbDmeOneClickTrigger !== 'function')
          throw new Error('the one-click trigger chain is not loaded');
        await fbDmeOneClickTrigger(title);
      }
    }
    await fn();
  } catch (e) {
    fbSetStatus(`${title} failed: ${(e && e.message) || e}`);
    await fbMessage(fbDescribeError(e), title);
  } finally {
    fbBusy(false);
    fbFlashingBar(false);
    fbProgress(0);
    fbRefreshAll();
  }
}

// ---- identify ----
/**
 * Reads the DME's identity and what is installed on it.
 * @param {boolean} [afterFlash] - Keep the flash's result on the status line.
 * @returns {Promise<void>}
 */
async function fbDmeIdentify(afterFlash = false) {
  if (!afterFlash) return fbDmeIdentifyRun(false);
  const result = fbEls.status ? fbEls.status.textContent : '';
  if (fbEls.status)
    fbEls.status.textContent = `${result ? `${result} -- ` : ''}identifying the DME…`;
  if (fbEls.fill) fbEls.fill.classList.add('indeterminate');
  try {
    return await fbDmeIdentifyRun(true);
  } finally {
    if (fbEls.fill) fbEls.fill.classList.remove('indeterminate');
    if (
      fbEls.status &&
      fbEls.status.textContent.endsWith('identifying the DME…')
    )
      fbEls.status.textContent = result;
  }
}

/**
 * Unloads the files and options chosen for the DME identified before, when another one answers.
 * @param {{vin?: string, hwRef?: string}} before
 * @param {{vin?: string, hwRef?: string}} now
 */
function fbDmeDropFilesOfAnotherDme(before, now) {
  if (!fbDmeIsAnotherDme(before, now)) return;
  fbDmeDropLoadedFiles();
}

/** Whether two identifications name different DMEs; an unread field decides nothing. */
function fbDmeIsAnotherDme(before, now) {
  const differs = (a, b) => !!a && !!b && a !== b;
  // A VIN may be read whole or as its last seven characters.
  const serial = (vin) => (vin || '').slice(-7);
  return (
    differs(serial(before.vin), serial(now.vin)) ||
    differs(before.hwRef, now.hwRef)
  );
}

/** Unloads the files and options chosen for the DME identified before. */
function fbDmeDropLoadedFiles() {
  const d = fbState.dme;
  if (!d.flash && !d.mpc && !d.ews && d.protect === undefined) return;
  d.flash = null;
  d.mpc = null;
  d.flashName = '';
  d.mpcName = '';
  d.exchangeKind = null;
  d.exchangeTuneLoaded = false;
  d.ews = false;
  d.protect = undefined;
  fbLog(
    'Another DME answered: the loaded files and options were for the one before and have been removed'
  );
}

/** @param {boolean} afterFlash */
async function fbDmeIdentifyRun(afterFlash) {
  const d = fbState.dme;
  // The DMEs below are on the K-line; the car's Ethernet port reaches others.
  if (!afterFlash && fbMevd17OnEnet()) return fbMevd17Identify();
  if (await fbDmeInBootMode()) {
    d.identified = false;
    fbRefreshAll();
    fbSetStatus(
      'The DME is still in boot mode. Switch it off and on, then Identify.'
    );
    return;
  }
  let inFlasher = false;
  // A flasher left live by a cut-short flash answers no KWP; ask it first.
  if (fbDmeFastLive() && (await fbDmeIdentifyThroughFlasher())) return;
  if (!afterFlash && (await fbMs43Sweep())) return;
  const ident = await ms45Identify({
    raise: true,
    // A silent DME may be in a flasher, unless it is just rebooting after a flash.
    onSilent: afterFlash
      ? null
      : async () => (inFlasher = await fbDmeIdentifyThroughFlasher()),
    afterFlash,
  });
  if (inFlasher) return;
  if (!afterFlash && ident.answered) fbDmeDropFilesOfAnotherDme(d.ident, ident);
  d.ident = ident;
  d.aif = ident.aif || {};
  if (!afterFlash) {
    fbDmeLogAif(d.aif);
    if (ident.programmingStatus)
      fbSetStatus(
        `Programming status: ${fbDmeProgrammingStatus(ident.programmingStatus)}`
      );
  }
  if (!ident.answered) {
    if (ident.baud > 9600) await ms45DefaultBaud();
    // A flasher may still be running from a cut-short flash.
    if (await fbDmeIdentifyThroughFlasher()) return;
    d.identified = false;
    fbSetStatus('No response from the DME');
    await fbMessage(
      'The DME did not respond.\n\nCheck that:\n• the ignition is on\n• the cable is plugged in at both ends\n• it is a K+DCAN cable\n• the battery is charged',
      'Identify DME'
    );
    return;
  }
  d.identified = ident.type !== 'Unknown / Unsupported';
  fbSetEcuBox(`${ident.type}  ${ident.hwRef}  ·  ${ident.vin}`);
  if (!ident.diagProtocol)
    fbLog(
      `Diagnostic protocol not read (${ident.diagProblem || 'no answer'}); a read will unlock the DME as for KWP2000`
    );
  await fbDmeReadCar();
  // Keep the wire parameters for the fast flasher's raw telegrams.
  if (typeof sessionFor === 'function')
    d.wire = sessionFor(MS45_SGBD).comm || d.wire || null;
  if (afterFlash)
    fbLog(
      `Identified again: ${fbDmeProgrammingStatus(ident.programmingStatus) || 'status not read'}` +
        `${ident.progRef ? `, program ${ident.progRef}` : ''}` +
        `${d.fastFlasher ? `, ${fastFlasher.describe(d.fastFlasher).replace(/^Fast flasher /, 'fast flasher ')}` : ''}`
    );
  else if (d.fastFlasher) fbLog(fastFlasher.describe(d.fastFlasher));
  fbRefreshAll();
  fbOptionsRefreshEwsGate();
  fbLtInstallRefresh();
  const summary = fbDmeImmobilizerSummary() + fbDmeMapSwitchSummary();
  const carRead = d.carProgramEwsDeleted !== null || d.carMapSwitch !== null;
  if (!afterFlash && carRead && summary !== 'Identified') fbSetStatus(summary);
  if (!d.identified)
    await fbMessage(
      `This DME (${ident.hwRef || 'no hardware reference'}) is not an MS45.0 / MS45.1, so the flashing tools stay shut.`,
      'Identify DME'
    );
}

/**
 * Whether an MS42 or MS43 is still in boot mode after a read or write.
 * @returns {Promise<boolean>}
 */
async function fbDmeInBootMode() {
  for (const mode of [
    typeof ms43BootMode === 'undefined' ? null : ms43BootMode,
    typeof ms42BootMode === 'undefined' ? null : ms42BootMode,
  ]) {
    if (!mode || !mode.leftRunning()) continue;
    const claim = await webClaimBus('Identify');
    try {
      if (await mode.stillRunning(webBus)) return true;
    } finally {
      claim.release();
    }
  }
  return false;
}

/**
 * Identifies a DME whose fast flasher is running, by its HELLO stamp.
 * @returns {Promise<boolean>} Whether the flasher answered.
 */
async function fbDmeIdentifyThroughFlasher() {
  const d = fbState.dme;
  let claim = null;
  let link = null;
  try {
    claim = await webClaimBus('Identify');
    link = fastFlashWire.webLink(webBus, { onStep: (s) => flashLog.note(s) });
    // One ask per rate; usually no flasher is running.
    const stamp = await link.resume({ quick: true });
    const magic = String.fromCharCode(...stamp.subarray(0, 6));
    // A blank stamp is still our flasher (a cut-short push erased it).
    const blank = stamp.subarray(0, 16).every((b) => b === 0xff);
    const loader = magic === bl.MAGIC;
    if (magic !== 'MS45QF' && !loader && !blank) return false;
    if (loader) {
      // The installed bootloader's own flasher.
      d.bootLoader = { version: stamp[6], flags: stamp[7] };
      d.fastFlasher = fbAifEdLoaderAsFlasher(d.bootLoader);
    } else if (blank) {
      d.fastFlasher = {
        version: fastFlasher.VERSION,
        flags: 0,
        gateCpu: 0,
        entryCpu: 0,
        hooked: false,
        ours: true,
        supported: true,
        mpc: true,
        reads: true,
        aifWipe: false,
        ready: true,
        stampErased: true,
      };
    } else {
      const gate =
        ((stamp[8] << 24) | (stamp[9] << 16) | (stamp[10] << 8) | stamp[11]) >>>
        0;
      const hookWord = (0x48000002 | (gate & 0x03fffffc)) >>> 0; // `ba gate`
      d.fastFlasher = fastFlasher.parseDetection(
        Uint8Array.from([
          hookWord >>> 24,
          (hookWord >>> 16) & 255,
          (hookWord >>> 8) & 255,
          hookWord & 255,
        ]),
        stamp
      );
    }
    // Which DME this is comes from its own flash, never from the one before.
    const now = await fbDmeIdentityThroughFlasher(link);
    const before = d.ident || {};
    const known = !!(before.hwRef || before.vin);
    const same =
      known &&
      !!now.hwRef &&
      before.hwRef === now.hwRef &&
      !fbDmeIsAnotherDme(before, now);
    if (known && !same) {
      fbDmeDropLoadedFiles();
      d.aif = {};
      d.carProgramEwsDeleted = null;
      d.carTuneEwsDeleted = null;
      d.carMapSwitch = null;
      d.carMapLayout = null;
      d.carMapCount = null;
      d.carRevLimit = null;
      d.carProgramKind = null;
      d.carResetRecord = null;
    }
    d.identified = true;
    d.ident = {
      ...(same ? before : fbDmeFreshState().ident),
      answered: true,
      type: FB_MS45_TYPES[now.hwRef] || 'MS45',
      hwRef: now.hwRef,
      vin: (same && before.vin) || now.vin,
      inFlasher: true,
    };
    fbDmeSetFastLive(true);
    const installer = bl.isLateInstaller(d.fastFlasher);
    fbSetEcuBox(
      `${d.ident.type}  ${d.ident.hwRef || 'hardware number not read'}  ·  ${installer ? 'in the bootloader installer' : 'in the fast flasher'}`
    );
    fbSetStatus(
      installer
        ? 'The DME is in the bootloader installer'
        : 'The DME is in its fast flasher'
    );
    fbRefreshAll();
    return true;
  } catch (e) {
    // Error detail on localhost only.
    fbLog(
      typeof fbLocalhost === 'function' && fbLocalhost()
        ? `No fast flasher answered (${e.message})`
        : 'No fast flasher answered'
    );
    return false;
  } finally {
    if (link) {
      try {
        await link.leave();
      } catch (e) {
        /* the port is reset by the next job */
      }
    }
    if (claim) claim.release();
  }
}

/**
 * The hardware number and newest logged VIN, read from the DME's boot sector
 * through its running flasher; '' for what could not be read.
 * @param {object} link - The flasher's link, already answering.
 * @returns {Promise<{hwRef: string, vin: string}>}
 */
async function fbDmeIdentityThroughFlasher(link) {
  const out = { hwRef: '', vin: '' };
  try {
    const client = new fastFlashWire.Client(link, {
      trace: (t) => flashLog.trace(t),
    });
    const tail = await client.read(bl.HW_AT, FB_AIF_ED_END - bl.HW_AT);
    const hw = String.fromCharCode(...tail.subarray(0, 7));
    if (/^\d{7}$/.test(hw)) out.hwRef = hw;
    const log = tail.subarray(FB_AIF_ED_START - bl.HW_AT);
    const used = fbAifEdUsed(log, FB_AIF_ED_MS45);
    if (used)
      out.vin = fbAifEdField(fbAifEdSlot(log, used - 1, FB_AIF_ED_MS45), {
        kind: 'vin',
      });
  } catch (e) {
    flashLog.note(
      `The flasher did not return the DME's hardware number (${e.message})`
    );
  }
  return out;
}

/** MS45.1 and MS45.0 hardware references. */
const FB_MS45_HWREFS = ['0044570', '0044560'];
const FB_MS45_TYPES = { '0044570': 'MS45.1', '0044560': 'MS45.0' };

/**
 * Whether the identified DME is an MS45.0 or MS45.1.
 * @returns {boolean}
 */
function fbDmeIsMs45() {
  const d = fbState.dme;
  return !!(d && d.ident && FB_MS45_HWREFS.includes(d.ident.hwRef));
}

/** Whether the identified DME is an MS45.1, which the patches are built for. */
function fbDmeIsMs451() {
  const d = fbState.dme;
  return !!(d && d.ident && d.ident.hwRef === '0044570');
}

/** German programming status texts in English. */
const FB_DME_PROGRAMMING_STATUS = {
  Anlieferzustand: 'As delivered',
  Normalbetrieb: 'Normal operation',
  'nicht benutzt': 'Not used',
  'Speicher gelöscht': 'Memory erased',
  'Signaturprüfung PAF nicht durchgeführt': 'Program signature not checked',
  'Signaturprüfung DAF nicht durchgeführt': 'Data signature not checked',
  'Programmprogrammiersitzung aktiv': 'Program programming session active',
  'Datenprogrammiersitzung aktiv': 'Data programming session active',
  'Hardwarereferenzeintrag fehlerhaft': 'Hardware reference entry faulty',
  'Programmreferenzeintrag fehlerhaft': 'Program reference entry faulty',
  'Referenzierungsfehler Hardware -> Programm':
    'Hardware and program references do not match',
  'Programm nicht vorhanden oder nicht vollständig':
    'Program missing or incomplete',
  'Datenreferenzeintrag fehlerhaft': 'Data reference entry faulty',
  'Referenzierungsfehler Programm -> Daten':
    'Program and data references do not match',
  'Daten nicht vorhanden oder nicht vollständig': 'Data missing or incomplete',
  'Reserviert fuer BMW': 'Reserved for BMW',
  'Reserviert fuer Zulieferer': 'Reserved for the supplier',
  'unbekannter Programmierstatus': 'Unknown programming status',
};

/**
 * A programming status in English, or as given when unknown.
 * @param {string} text - FLASH_PROGRAMMIER_STATUS_TEXT.
 * @returns {string}
 */
function fbDmeProgrammingStatus(text) {
  return FB_DME_PROGRAMMING_STATUS[String(text).trim()] || text;
}

/** True while identify's reads run at the raised line rate. */
let fbDmeFastReads = false;

/**
 * The protocol for identify's memory reads; never security access at the raised rate.
 * @returns {string}
 */
function fbDmeReadProtocol() {
  return fbDmeFastReads ? 'BMW-FAST' : fbState.dme.ident.diagProtocol;
}

/**
 * Reads what is installed on the car, at a raised line rate when possible.
 * @returns {Promise<void>}
 */
async function fbDmeReadCar() {
  const d = fbState.dme;
  const reads = async () => {
    await fbDmeReadCarImmobilizer();
    await fbDmeReadCarMapSwitch();
    await fbDmeReadCarRevLimit();
    await fbDmeReadCarResetRecord();
    await fbDmeReadCarFastFlasher();
    await fbAifEdReadLoader();
    await fbBlHealthRead();
  };
  let baud = d.ident.baud || 9600;
  const worthIt =
    baud === 9600 &&
    fbDmeIsMs451() &&
    (d.ident.progRef || '').includes(mapSwitch.SUPPORTED_PROGRAM_VERSION) &&
    typeof ms45RaiseBaud === 'function';
  if (worthIt) {
    try {
      baud = await ms45RaiseBaud();
    } catch (e) {
      baud = 9600;
    }
  }
  if (baud === 9600) return reads();
  fbDmeFastReads = true;
  try {
    await reads();
  } finally {
    fbDmeFastReads = false;
    await ms45DefaultBaud();
  }
  // Nothing came back at speed: read at the normal rate.
  if (d.carMapSwitch === null && d.carProgramEwsDeleted === null) await reads();
}

/**
 * Reads the installed fast flasher's hook word and stamp.
 * @returns {Promise<void>}
 */
async function fbDmeReadCarFastFlasher() {
  const d = fbState.dme;
  d.fastFlasher = null;
  if (d.identified) fbDmeSetFastLive(false);
  if (!fbDmeIsMs451()) return;
  try {
    const stamp = await ms45ReadCarBytes(
      fastFlasher.STAMP_AT,
      fastFlasher.STAMP_AT + fastFlasher.STAMP_LENGTH - 1,
      'ROMX',
      fbDmeReadProtocol()
    );
    if (!stamp || stamp[0] === 0xff) return;
    const hook = await ms45ReadCarBytes(
      fastFlasher.HOOK_AT,
      fastFlasher.HOOK_AT + 3,
      'LAR',
      fbDmeReadProtocol()
    );
    d.fastFlasher = fastFlasher.parseDetection(hook, stamp);
    // A late installer switched off cannot be entered.
    if (bl.hasLateOff(d.fastFlasher)) {
      try {
        const off = await ms45ReadCarBytes(
          bl.LATE_OFF_AT,
          bl.LATE_OFF_AT + bl.LATE_OFF_LEN - 1,
          'ROMX',
          fbDmeReadProtocol()
        );
        if (off && off.some((b) => b !== 0xff)) {
          d.fastFlasher.lateOff = true;
          d.fastFlasher.ready = false;
        }
      } catch (e) {
        // Unread: taken as armed.
      }
    }
    // A DME not in normal operation cannot reach its flasher.
    const status = d.ident.programmingStatus;
    if (d.fastFlasher && status && status !== 'Normalbetrieb') {
      d.fastFlasher.ready = false;
      d.fastFlasher.notRunning = fbDmeProgrammingStatus(status);
    }
  } catch (e) {
    d.fastFlasher = null;
  }
}

function fbDmeLogAif(aif) {
  if (!aif || !Object.keys(aif).length) {
    fbLog('Coding data: the programming record (AIF) was not answered');
    return;
  }
  const f = (k) => aif[k] || '';
  const vin = f('AIF_FG_NR_LANG') || f('AIF_FG_NR');
  fbLog(
    `Coding data: VIN ${vin || '-'} · date ${f('AIF_DATUM') || '-'}${f('AIF_AENDERUNGS_INDEX') ? ` · index ${f('AIF_AENDERUNGS_INDEX')}` : ''}`
  );
  fbLog(
    `    software ${f('AIF_SW_NR') || '-'} · assembly ${f('AIF_ZB_NR') || '-'} · official ${f('AIF_BEHOERDEN_NR') || '-'}`
  );
  const extra = [];
  if (f('AIF_PROG_NR')) extra.push(`program ${f('AIF_PROG_NR')}`);
  if (f('AIF_HAENDLER_NR') && f('AIF_HAENDLER_NR') !== '0')
    extra.push(`dealer ${f('AIF_HAENDLER_NR')}`);
  if (f('AIF_KM')) extra.push(`${f('AIF_KM')} km`);
  const free = parseInt(f('AIF_ANZ_FREI'), 10);
  if (Number.isFinite(free))
    extra.push(`${free} of ${FB_AIF_SLOTS} entries free`);
  if (extra.length) fbLog(`    ${extra.join(' · ')}`);
}

/**
 * Whether the MPC's free area holds the live-tune program.
 * @param {Uint8Array} free
 * @param {number} read - Valid bytes.
 * @returns {boolean}
 */
function fbDmeLooksLikeLiveTune(free, read) {
  const from = 0x6e904 - mapSwitch.CAR_CHECK_OFFSET;
  const to = from + 0x40;
  if (read < to) return false;
  for (let at = from; at + 4 <= to; at += 4)
    if (
      free[at] === 0x28 &&
      free[at + 1] === 0x00 &&
      free[at + 2] === 0x6c &&
      free[at + 3] === 0x69
    )
      return true;
  return false;
}

/** Reads the immobilizer state of the car's program and tune. */
async function fbDmeReadCarImmobilizer() {
  const d = fbState.dme;
  d.carProgramEwsDeleted = null;
  d.carTuneEwsDeleted = null;
  if (
    !fbDmeIsMs451() ||
    !(d.ident.progRef || '').includes(ewsDelete.SUPPORTED_PROGRAM_VERSION)
  )
    return;
  try {
    const program = await ms45ReadCarBytes(
      ewsDelete.PROGRAM_STATE_OFFSET,
      ewsDelete.PROGRAM_MASK_OFFSET,
      'ROMX',
      fbDmeReadProtocol()
    );
    const tune = await ms45ReadCarBytes(
      ewsDelete.CAL_FLAG2_OFFSET,
      ewsDelete.CAL_FLAG3_OFFSET,
      'ROMX',
      fbDmeReadProtocol()
    );
    if (program)
      d.carProgramEwsDeleted = ewsDelete.programBytesAreDeleted(
        program[0],
        program[program.length - 1]
      );
    if (tune) {
      const a = tune[0];
      const b = tune[tune.length - 1];
      if (a === 0x00 && b === 0x00) d.carTuneEwsDeleted = true;
      else if (a === 0x10 && b === 0x10) d.carTuneEwsDeleted = false;
    }
  } catch (e) {
    d.carProgramEwsDeleted = null;
    d.carTuneEwsDeleted = null;
  }
}

/** Reads the map switch state and map count. */
async function fbDmeReadCarMapSwitch() {
  const d = fbState.dme;
  d.carMapSwitch = null;
  d.carMapLayout = null;
  d.carMapCount = null;
  d.carTrigger = null;
  d.carPresses = null;
  d.carProgramKind = null;
  if (
    !fbDmeIsMs451() ||
    !(d.ident.progRef || '').includes(mapSwitch.SUPPORTED_PROGRAM_VERSION)
  )
    return;
  try {
    // Read in pieces until the state is known.
    const piece = 254;
    const free = new Uint8Array(mapSwitch.CAR_CHECK_LENGTH);
    let s = null;
    let read = 0;
    for (let at = 0; at < free.length && !s; at += piece) {
      const end = Math.min(free.length, at + piece);
      const part = await ms45ReadCarBytes(
        mapSwitch.CAR_CHECK_OFFSET + at,
        mapSwitch.CAR_CHECK_OFFSET + end - 1,
        'LAR',
        fbDmeReadProtocol()
      );
      if (!part) return;
      free.set(part, at);
      read = end;
      s = mapSwitch.stateFromStart(free.subarray(0, end));
    }
    if (!s) return;
    d.carMapSwitch = s.state;
    if (s.state === 'unrecognised' && fbDmeLooksLikeLiveTune(free, read))
      d.carProgramKind = 'livetune';
    d.carTrigger = s.trigger;
    d.carPresses = s.presses;
    d.carMapLayout = s.layout;
    if (s.state === 'current' || s.state === 'earlier') {
      if (s.layout === 'blocks' || s.layout === 'chunks') {
        const header = await ms45ReadCarBytes(
          mapSwitch.TABLES_OFFSET,
          mapSwitch.TABLES_OFFSET + 0x3f,
          'ROMX',
          fbDmeReadProtocol()
        );
        d.carMapCount = mapSwitch.mapCountFrom(header);
      } else {
        const field = await ms45ReadCarBytes(
          mapSwitch.MAP2_DATA_VERSION_OFFSET,
          mapSwitch.MAP2_DATA_VERSION_OFFSET +
            mapSwitch.DATA_VERSION_LENGTH -
            1,
          'ROMX',
          fbDmeReadProtocol()
        );
        d.carMapCount = mapSwitch.dataVersionFrom(field) ? 2 : null;
      }
    }
  } catch (e) {
    d.carMapSwitch = null;
  }
}

function fbDmeImmobilizerSummary() {
  const d = fbState.dme;
  if (d.carProgramEwsDeleted === true) {
    return d.carTuneEwsDeleted === false
      ? 'Identified, DME already EWS deleted, but its tune still has the immobilizer on'
      : 'Identified, DME already EWS deleted';
  }
  if (d.carProgramEwsDeleted === false && d.carTuneEwsDeleted === true)
    return 'Identified, the tune has the immobilizer off';
  return 'Identified';
}

/** Reads the car's rev limit from the running tune. */
async function fbDmeReadCarRevLimit() {
  const d = fbState.dme;
  d.carRevLimit = null;
  if (
    fbDmeIsMs451() &&
    (d.ident.progRef || '').includes(ms45Protect.SUPPORTED_PROGRAM_VERSION)
  ) {
    try {
      const byteAt = async (address) => {
        const b = await ms45ReadMemory(address, address, 'LAR');
        return b.length === 1 ? b[0] : null;
      };
      // Use the selected map.
      let index = 0;
      if (d.carMapSwitch === 'current' || d.carMapSwitch === 'earlier')
        index = mapSwitch.selectedIndex(
          await byteAt(mapSwitch.RAM.flag),
          d.carMapLayout
        );
      const tables = await fbDmeReadCarCalibration(
        index,
        ms45Protect.LIMIT_TABLES_START - mapSwitch.CALIBRATION_START,
        ms45Protect.LIMIT_TABLES_END - mapSwitch.CALIBRATION_START
      );
      if (tables)
        d.carRevLimit = ms45Protect.stockLimit(
          tables,
          await byteAt(ms45Protect.RAM.transmission)
        );
    } catch (e) {
      d.carRevLimit = null;
    }
  }
  fbOptionsCarRevLimitRead();
}

/** Reads the DME's own reset count and cause from RAM. */
async function fbDmeReadCarResetRecord() {
  const d = fbState.dme;
  d.carResetRecord = null;
  if (
    !fbDmeIsMs451() ||
    !(d.ident.progRef || '').includes(ms45Protect.SUPPORTED_PROGRAM_VERSION)
  )
    return;
  const r = await ms45ReadResetRecord();
  if (!r) return;
  d.carResetRecord = r;
}

/**
 * Calibration bytes [calStart, calEnd] of map `index` (0 = map 1), or null on a short read.
 * @returns {Promise<Uint8Array|null>}
 */
async function fbDmeReadCarCalibration(index, calStart, calEnd) {
  const d = fbState.dme;
  const readRange = async (start, end) => {
    const data = await ms45ReadMemory(start, end, 'ROMX');
    return data.length === end - start + 1 ? data : null;
  };
  if (!index || d.carMapLayout === 'copy') {
    const shift = index
      ? mapSwitch.MAP2_START - mapSwitch.CALIBRATION_START
      : 0;
    return readRange(
      mapSwitch.CALIBRATION_START + shift + calStart,
      mapSwitch.CALIBRATION_START + shift + calEnd
    );
  }
  const area = await readRange(
    mapSwitch.TABLES_OFFSET,
    mapSwitch.TABLES_OFFSET + mapSwitch.tablesLength(d.carMapLayout) - 1
  );
  if (!area) return null;
  const out = new Uint8Array(calEnd - calStart + 1);
  const block = mapSwitch.pieceLength(area);
  for (let at = calStart; at <= calEnd;) {
    const pieceEnd = Math.min(calEnd, (Math.floor(at / block) + 1) * block - 1);
    const where = mapSwitch.locateFrom(area, index, at);
    const piece = await readRange(where, where + pieceEnd - at);
    if (!piece) return null;
    out.set(piece, at - calStart);
    at = pieceEnd + 1;
  }
  // Single values sit next to their load sites, not in the chunks.
  const sites = mapSwitch.siteRangeFrom(area);
  if (sites) {
    const siteArea = await readRange(sites.start, sites.end - 1);
    if (!siteArea) return null;
    for (const v of mapSwitch.scalarsFrom(siteArea, index))
      for (let k = 0; k < v.data.length; k++) {
        const at = v.offset + k;
        if (at >= calStart && at <= calEnd) out[at - calStart] = v.data[k];
      }
  }
  return out;
}

function fbDmeMapSwitchSummary() {
  const d = fbState.dme;
  switch (d.carMapSwitch) {
    case 'notInstalled':
      return '';
    case 'current':
    case 'earlier':
      return (
        `, map switch installed (${d.carTrigger ? mapSwitch.describeTrigger(d.carTrigger, d.carPresses || mapSwitch.DEFAULT_DSC_PRESSES) : 'unknown trigger'}` +
        `${d.carMapSwitch === 'earlier' ? ', earlier version)' : ')'}` +
        `${d.carMapCount == null ? ', no map 2 stored' : d.carMapCount > 2 ? `, ${d.carMapCount} maps` : ''}`
      );
    case 'unrecognised':
      return d.carProgramKind === 'livetune'
        ? ', custom program (live tune)'
        : ', MPC carries an unrecognised modification';
    default:
      return '';
  }
}

// ---- read ----
async function fbDmeRead() {
  const d = fbState.dme;
  if (!d.identified) return;
  await fbSessionStart('read-dme', { vin: d.ident.vin, module: d.ident.hwRef });
  try {
    flashLog.note(
      `DME ${d.ident.hwRef} / prog ${d.ident.progRef} / diag ${d.ident.diagProtocol} / ${d.fullBin ? 'full' : 'tune'}`
    );
    const r = await fbFlashRun(
      'dme-read',
      {
        diagProtocol: d.ident.diagProtocol,
        full: !!d.fullBin,
        describe: d.fullBin
          ? 'DME full read: 1 MB external + 448 KB MPC'
          : 'DME tune read: the calibration',
        vin: d.ident.vin,
        hwRef: d.ident.hwRef,
      },
      {
        progress: (p) => {
          fbProgress(p);
          fbSetStatusInPlace(`${p}%`);
        },
      }
    );
    if (!r.ok) {
      fbSetStatus(r.status);
      return;
    }
    fbDmeSaveRead(r.flash, d.fullBin ? r.mpc : null);
    fbSetStatus(
      `Saved ${d.fullBin ? 'the full flash and MPC' : 'the tune'} (${r.flash.length} bytes)`
    );
  } finally {
    await fbSessionStop();
  }
}

async function fbDmeReadInstalledMaps() {
  const d = fbState.dme;
  if (!(d.carMapSwitch === 'current' || d.carMapSwitch === 'earlier')) return;
  await fbSessionStart('read-maps', {
    vin: d.ident.vin,
    module: d.ident.hwRef,
  });
  try {
    const r = await fbFlashRun(
      'dme-maps-read',
      {
        diagProtocol: d.ident.diagProtocol,
        layout: d.carMapLayout === 'copy' ? 'copy' : 'blocks',
        describe: `DME installed maps read (${d.carMapCount || '?'} maps)`,
        vin: d.ident.vin,
        hwRef: d.ident.hwRef,
      },
      {
        progress: (p) => {
          fbProgress(p);
          fbSetStatusInPlace(`${p}%`);
        },
      }
    );
    if (!r.ok) {
      fbSetStatus(r.status);
      return;
    }
    const name = `${d.ident.vin}_${d.ident.hwRef}`;
    fbSaveBytes(`${name}_map1.bin`, r.map1);
    r.maps.forEach((cal, i) => fbSaveBytes(`${name}_map${i + 2}.bin`, cal));
    const v1 = mapSwitch.readDataVersion(r.map1) || 'unknown data version';
    fbSetStatus(
      r.maps.length
        ? `Read map 1 (${v1}) and ${r.maps.length === 1 ? 'map 2' : `maps 2-${r.maps.length + 1}`} (${mapSwitch.readDataVersion(r.maps[0])})`
        : `Read map 1 (${v1}). No other map is stored on the car.`
    );
  } finally {
    await fbSessionStop();
  }
}
