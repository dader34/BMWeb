// Flashing/Tuning: the transmission side (GS20 and GS8.60.4): identify, read and
// write calibration and program, the read patch and full read.
/* exported fbTcuFreshState, fbTcuPanelHtml, fbTcuWire, fbTcuReset, fbTcuRefresh, fbTcuIdentify, fbTcuNoUpshiftBlockedReason, FB_TCU_VARIANTS */

/** E46 automatic transmission SGBDs, GS20 first. */
const FB_TCU_VARIANTS = ['gs20', 'gs8600', 'gs8602', 'gs8603', 'gs8604'];
/** Asks for the identity; the GS8.60.4 answers it too. */
const FB_TCU_SGBD = 'gs20';

/** @returns {boolean} Whether a GS8.60.4 is identified. */
function fbTcuIs8604() {
  return !!fbState.tcu && fbState.tcu.sgbd === 'gs8604';
}

/** @returns {string} The identified transmission's module name. */
function fbTcuName() {
  return fbTcuIs8604() ? 'GS8.60.4' : 'GS20';
}

/** @returns {typeof gs20Checksum} The identified transmission's calibration checksum. */
function fbTcuChecksum() {
  return fbTcuIs8604() ? gs8604Checksum : gs20Checksum;
}

/** @returns {typeof gs20ProgramChecksum} The identified transmission's program checksum. */
function fbTcuProgramChecksum() {
  return fbTcuIs8604() ? gs8604ProgramChecksum : gs20ProgramChecksum;
}

/**
 * A program's release, as the transmission reports it.
 * @param {Uint8Array} program
 * @returns {string|null}
 */
function fbTcuProgramRelease(program) {
  return fbTcuIs8604()
    ? gs8604ProgramChecksum.release(program)
    : gs20ProgramRelease(program);
}

/** @returns {string} The identified transmission's calibration address. */
function fbTcuCalAddress() {
  return fbTcuIs8604() ? '0x070000' : '0x090000';
}
/** Identify tries, and the pause between them in ms. */
const FB_TCU_IDENT_TRIES = 3;
const FB_TCU_IDENT_PAUSE_MS = 400;

/** @returns {Object} A fresh TCU state. */
function fbTcuFreshState() {
  return {
    sgbd: null,
    identSw: '',
    identBmw: '',
    hasReadPatch: false,
    hasLogClear: false,
    aif: {},
    fullBin: false,
    fast: true,
    cal: null,
    calName: '',
    program: null,
    programName: '',
    noUpshift: false,
  };
}

/** The GS20's Write Program tooltip; the GS8.60.4 has its own. */
const FB_TCU_WRITE_PROGRAM_TITLE =
  'Erase the four program sectors (0x0A0000-0x0DFFFF) and reprogram them, then write the calibration shown above if there is one. Not recoverable over the diagnostic port if it fails.';
const FB_TCU_8604_WRITE_PROGRAM_TITLE =
  'Erase and reprogram the program, then write the calibration shown above if there is one.';

/** @returns {string} The TCU panel's markup. */
function fbTcuPanelHtml() {
  return `
    <div class="fb-panel" id="fb-tcu-panel" hidden>
      <button class="btn fb-wide" id="fb-tcu-read" disabled title="Save the transmission calibration (64 KB) to a file.">Read Calibration</button>
      <button class="btn fb-wide" id="fb-tcu-load-cal" disabled title="Pick a 64 KB calibration to write. Its checksum is corrected automatically.">Load Calibration File</button>
      <div class="fb-mono fb-faint fb-name" id="fb-tcu-cal-name" hidden></div>
      <button class="btn danger fb-wide" id="fb-tcu-write-cal" disabled title="Erase and reprogram the transmission calibration over raw DS2.">Write Calibration</button>
      <button class="btn fb-wide" id="fb-tcu-load-program" disabled hidden title="A program .bin, a 512 KB full image, or a BMW .0PA. Its checksum is corrected on the way in.">Load Program File</button>
      <div class="fb-mono fb-faint fb-name" id="fb-tcu-program-name" hidden></div>
      <div class="fb-pill" id="fb-tcu-program-tune" hidden><span id="fb-tcu-program-tune-text"></span><button class="fb-x" id="fb-tcu-program-tune-remove" title="Remove the calibration. If the program is of another release than the transmission, a calibration is required and Write Program will ask for one.">&#x2715;</button></div>
      <button class="btn danger fb-wide" id="fb-tcu-write-program" disabled hidden title="${FB_TCU_WRITE_PROGRAM_TITLE}">Write Program</button>
      <button class="btn fb-wide" id="fb-tcu-read-patch" disabled hidden title="Write the built-in 7552700 program with the full-read patch. Only for a transmission already on G2210_0090C0; the calibration is not touched.">Install Read Patch</button>
      <label class="fb-check" id="fb-tcu-fullbin-row"><input type="checkbox" id="fb-tcu-fullbin"> Full Binary</label>
      <label class="fb-check"><input type="checkbox" id="fb-tcu-fast" checked> Fast mode</label>
      <div class="fb-faint">Take a backup read first and keep the engine off with a charger on.</div>
      <hr class="fb-sep">
      <button class="btn fb-wide" id="fb-tcu-read-full" disabled title="Read the whole 512 KB module image (boot block, calibration, program). A GS20 needs the patched program; identify checks for it.">Read Full</button>
      <button class="btn danger fb-wide" id="fb-tcu-clear-log" hidden title="Empty the transmission's programming log (AIF/UIF), so all 14 entries are free again. Testers only, when the program on the transmission carries the log clear.">Clear Programming Log</button>
    </div>`;
}

function fbTcuWire() {
  fbEls['tcu-read'].onclick = () =>
    fbTcuGuard('Read Calibration', fbTcuReadCal);
  fbEls['tcu-load-cal'].onclick = () => fbTcuLoadCalClick();
  fbEls['tcu-write-cal'].onclick = () =>
    fbTcuGuard('Write Calibration', fbTcuWriteCal);
  fbEls['tcu-load-program'].onclick = () => fbTcuLoadProgramClick();
  fbEls['tcu-program-tune-remove'].onclick = () => {
    fbState.tcu.cal = null;
    fbState.tcu.calName = '';
    fbTcuRefresh();
    fbOptionsRefreshSummary();
    fbSetStatus('Calibration removed; only the program will be written');
  };
  fbEls['tcu-write-program'].onclick = () =>
    fbTcuGuard('Write Program', fbTcuWriteProgram);
  fbEls['tcu-read-patch'].onclick = () =>
    fbTcuGuard('Install Read Patch', fbTcuInstallReadPatch);
  fbEls['tcu-read-full'].onclick = () => fbTcuGuard('Read Full', fbTcuReadFull);
  fbEls['tcu-clear-log'].onclick = () =>
    fbTcuGuard('Clear Programming Log', fbTcuClearLog);
  fbEls['tcu-fullbin'].onchange = () => {
    fbState.tcu.fullBin = fbEls['tcu-fullbin'].checked;
    fbTcuRefresh();
  };
  fbEls['tcu-fast'].onchange = () => {
    fbState.tcu.fast = fbEls['tcu-fast'].checked;
  };
}

function fbTcuReset() {
  fbState.tcu = fbTcuFreshState();
  if (fbEls['tcu-fullbin']) {
    fbEls['tcu-fullbin'].checked = false;
    fbEls['tcu-fast'].checked = true;
  }
}

/** Updates the TCU controls from the state. */
function fbTcuRefresh() {
  const t = fbState.tcu;
  if (!t || !fbEls['tcu-panel']) return;
  const gs20 = t.sgbd === 'gs20';
  const gs8604 = fbTcuIs8604();
  // Testers only until proven on a real unit.
  const canWrite = gs20 || (gs8604 && testerOn());
  const dev = fbDevUi();
  if (!canWrite && gs8604 && t.fullBin) {
    t.fullBin = false;
    fbEls['tcu-fullbin'].checked = false;
  }
  const full = t.fullBin;
  fbEls['tcu-fullbin-row'].hidden = gs8604 && !canWrite;
  fbEls['tcu-read'].disabled = !t.sgbd;
  fbEls['tcu-load-cal'].hidden = gs8604 && !canWrite;
  fbEls['tcu-load-cal'].disabled = !(canWrite || dev);
  fbEls['tcu-write-cal'].hidden = full || (gs8604 && !canWrite);
  fbEls['tcu-write-cal'].disabled = !(canWrite && t.cal);
  fbEls['tcu-load-program'].hidden = !full;
  fbEls['tcu-load-program'].disabled = !(canWrite || dev);
  fbEls['tcu-write-program'].title = gs8604
    ? FB_TCU_8604_WRITE_PROGRAM_TITLE
    : FB_TCU_WRITE_PROGRAM_TITLE;
  fbEls['tcu-write-program'].hidden = !full;
  fbEls['tcu-write-program'].disabled = !(canWrite && t.program);
  fbEls['tcu-read-patch'].hidden = !full || gs8604;
  fbEls['tcu-read-patch'].disabled = !(gs20 && !t.hasReadPatch);
  fbEls['tcu-clear-log'].hidden = !(gs20 && t.hasLogClear);
  fbEls['tcu-read-full'].disabled = !(t.hasReadPatch || gs8604);
  const calVersion = t.cal ? fbTcuChecksum().version(t.cal) : null;
  const calText = t.cal
    ? `${t.calName || 'calibration'}${calVersion ? `  ${calVersion}` : ''}`
    : '';
  fbEls['tcu-cal-name'].textContent = calText;
  fbEls['tcu-cal-name'].hidden = !calText || full;
  fbEls['tcu-program-name'].textContent = t.programName || '';
  fbEls['tcu-program-name'].hidden = !(full && t.program);
  fbEls['tcu-program-tune-text'].textContent = calText ? `+ ${calText}` : '';
  fbEls['tcu-program-tune'].hidden = !(full && t.program && calText);
}

/**
 * Runs a TCU action with the cable checked and errors shown.
 * @param {string} title
 * @param {() => Promise<void>} fn
 */
async function fbTcuGuard(title, fn) {
  if (fbState.running) return;
  if (!(await fbEnsureCable())) return;
  fbBusy(true);
  try {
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

/** The identified transmission's name, for dialogs. */
function fbTcuDescribeSoftware() {
  const t = fbState.tcu;
  const sw = (t.identSw || '').trim() || null;
  const part = (t.identBmw || '').trim() || null;
  if (!sw && !part) return 'not identified';
  if (sw && part) return `${part} (software ${sw})`;
  return sw || part;
}

// ---- identify ----
/**
 * The job runner, the owner's on a shared car.
 * @returns {(sgbd: string, job: string, arg: string) => Promise<{sets?: object[]}>}
 */
function fbTcuRunner() {
  return typeof webRunJobAnywhere === 'function'
    ? webRunJobAnywhere
    : webRunJob;
}

/**
 * Identifies the transmission, reads its programming log and probes a GS20 for
 * the read patch.
 * @returns {Promise<void>}
 */
async function fbTcuIdentify() {
  const t = fbState.tcu;
  const found = FB_TCU_SGBD;
  let res = null;
  let lastProblem = '';
  for (let attempt = 1; attempt <= FB_TCU_IDENT_TRIES && !res; attempt++) {
    if (attempt > 1) {
      // Retry on a fresh session after a pause.
      if (typeof webDropSession === 'function') webDropSession(found);
      await new Promise((resolve) =>
        setTimeout(resolve, FB_TCU_IDENT_PAUSE_MS)
      );
    }
    try {
      const r = await fbTcuRunner()(found, 'IDENT', '');
      const status = fbTcuField(r, 'JOB_STATUS');
      if (status === 'OKAY') res = r;
      else lastProblem = status || 'no answer';
    } catch (e) {
      lastProblem = fbDescribeError(e);
    }
    if (!res)
      flashLog.note(
        `TCU identify, try ${attempt} of ${FB_TCU_IDENT_TRIES}: ${lastProblem}`
      );
  }
  if (!res) {
    // Forget the unit's facts so no write trusts them; keep the module so a
    // silent, part-written transmission can still be written again.
    t.identSw = '';
    t.identBmw = '';
    t.hasReadPatch = false;
    t.hasLogClear = false;
    t.aif = {};
    fbLog(`${found}: ${lastProblem}`);
    fbSetStatus('No response from the TCU');
    await fbMessage(
      `No transmission answered. Check the ignition and the cable.\n\nLast attempt: ${lastProblem}`,
      'Identify TCU'
    );
    return;
  }
  const part = fbTcuField(res, 'ID_BMW_NR');
  // A unit with an unreadable part number stays what it last was.
  const is8604 = /^\d{7}$/.test(part) ? gs8604IsPart(part) : fbTcuIs8604();
  const sgbd = is8604 ? 'gs8604' : found;
  // A calibration loaded for the other type must not stay.
  if (t.sgbd && t.sgbd !== sgbd) {
    t.cal = null;
    t.calName = '';
    t.program = null;
    t.programName = '';
    t.noUpshift = false;
  }
  t.sgbd = sgbd;
  t.identBmw = part;
  t.identSw = fbTcuField(res, 'ID_SW_NR');
  const hw = fbTcuField(res, 'ID_HW_NR');
  fbSetEcuBox(`TCU  ${hw}  ·  ${t.identSw}`);
  t.aif = {};
  try {
    const a = await fbTcuRunner()(sgbd, 'AIF_LESEN', '0');
    if (fbTcuField(a, 'JOB_STATUS') === 'OKAY') {
      for (const f of [
        'AIF_FG_NR',
        'AIF_DATUM',
        'AIF_AENDERUNGS_INDEX',
        'AIF_SW_NR',
        'AIF_BEHOERDEN_NR',
        'AIF_ZB_NR',
        'AIF_PROGG_NR',
        'AIF_WERKSCODE',
        'AIF_KM_STAND',
        'AIF_ANZAHL_PROG',
        'AIF_ANZ_FREI',
        'AIF_ADRESSE',
      ]) {
        const v = fbTcuField(a, f);
        if (v) t.aif[f] = v;
      }
    }
  } catch (e) {
    /* the counter stays unknown */
  }
  fbTcuLogAif(t.aif);
  if (is8604) {
    t.hasReadPatch = false;
    t.hasLogClear = false;
    fbSetStatus('TCU identified (GS8.60.4)');
    return;
  }
  const problem = await gs20ProbeReadPatch();
  t.hasReadPatch = problem == null;
  // Testers only.
  t.hasLogClear =
    testerOn() && t.hasReadPatch && (await gs20ProbeLogClear()) == null;
  fbSetStatus(
    t.hasLogClear
      ? 'TCU identified (gs20.prg), patched program: full read and log clear available'
      : t.hasReadPatch
        ? 'TCU identified (gs20.prg), patched program: full read available'
        : 'TCU identified (gs20.prg), stock program: full read unavailable'
  );
}

function fbTcuField(res, field) {
  const sets = (res && res.sets) || [];
  for (const s of sets) {
    if (s && Object.prototype.hasOwnProperty.call(s, field) && s[field] != null)
      return String(s[field]).trim();
  }
  return '';
}

function fbTcuLogAif(aif) {
  if (!aif || !Object.keys(aif).length) {
    fbLog('Coding data: the programming record (AIF) was not answered');
    return;
  }
  const f = (k) => aif[k] || '';
  fbLog(
    `Coding data: VIN ${f('AIF_FG_NR') || '-'} · date ${f('AIF_DATUM') || '-'}${f('AIF_AENDERUNGS_INDEX') ? ` · index ${f('AIF_AENDERUNGS_INDEX')}` : ''}`
  );
  fbLog(
    `    software ${f('AIF_SW_NR') || '-'} · assembly ${f('AIF_ZB_NR') || '-'} · official ${f('AIF_BEHOERDEN_NR') || '-'}`
  );
  const extra = [];
  if (f('AIF_PROGG_NR')) extra.push(`program ${f('AIF_PROGG_NR')}`);
  if (f('AIF_WERKSCODE') && f('AIF_WERKSCODE') !== '0')
    extra.push(`dealer ${f('AIF_WERKSCODE')}`);
  if (f('AIF_KM_STAND')) extra.push(`${f('AIF_KM_STAND')} km`);
  const addr = parseInt(f('AIF_ADRESSE'), 10);
  if (Number.isFinite(addr))
    extra.push(`base 0x${addr.toString(16).toUpperCase().padStart(6, '0')}`);
  const free = parseInt(f('AIF_ANZ_FREI'), 10);
  if (Number.isFinite(free))
    extra.push(`${free} of ${FB_AIF_SLOTS} entries free`);
  if (extra.length) fbLog(`    ${extra.join(' · ')}`);
}

// ---- read ----
async function fbTcuReadCal() {
  const t = fbState.tcu;
  if (!t.sgbd) {
    fbSetStatus('Identify the TCU first');
    return;
  }
  await fbSessionStart('tcu-cal-read', { module: fbTcuName() });
  try {
    const r = await fbFlashRun(
      fbTcuIs8604() ? 'gs8604-cal-read' : 'tcu-cal-read',
      {
        fast: !!t.fast,
        describe: `TCU calibration read, 64 KB at ${fbTcuCalAddress()}`,
      }
    );
    if (!r.ok) {
      fbSetStatus(`Read failed: ${r.status}`);
      return;
    }
    const cal = r.image;
    const stamp = fbTcuStamp();
    fbSaveBytes(`TCU_cal_${stamp}.bin`, cal);
    fbSetStatus(
      `Saved the tune (${cal.length} bytes)${fbTcuDescribeChecksum(cal)}`
    );
  } finally {
    await fbSessionStop();
  }
}

function fbTcuStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function fbTcuDescribeChecksum(cal) {
  if (!cal || cal.length < GS20_CAL_LENGTH) return '';
  const h4 = (v) => `0x${v.toString(16).toUpperCase().padStart(4, '0')}`;
  const sum = fbTcuChecksum();
  return sum.verify(cal)
    ? ', checksum valid'
    : `, checksum does NOT match (stored ${h4(sum.stored(cal))}, expected ${h4(sum.compute(cal))})`;
}

async function fbTcuReadFull() {
  const t = fbState.tcu;
  if (!t.sgbd) {
    fbSetStatus('Identify the TCU first');
    return;
  }
  if (fbTcuIs8604()) {
    await fbTcu8604ReadFull();
    return;
  }
  const minutesAt9600 = Math.ceil(((GS20_FULL_LENGTH / 123) * 0.28) / 60);
  if (
    !(await fbConfirm(
      'Only works on a transmission with the read patch installed.\n\n' +
        `Reading 0x${GS20_FULL_LENGTH.toString(16).toUpperCase()} bytes from 0x${GS20_FULL_ADDRESS.toString(16).toUpperCase().padStart(6, '0')}.` +
        (t.fast
          ? ''
          : ` At 9600 baud this takes roughly ${minutesAt9600} minutes; turn on fast mode to shorten it.`) +
        '\n\nRead it?',
      'Read Full'
    ))
  ) {
    return;
  }
  await fbSessionStart('tcu-full-read', { module: 'GS20' });
  try {
    flashLog.note(
      `TCU gs20 / subcode-8 read of the full region / fast mode ${t.fast ? 'on' : 'off'}`
    );
    const r = await fbFlashRun('tcu-full-read', {
      fast: !!t.fast,
      describe: 'TCU full read (subcode 8), 512 KB from 0x080000',
    });
    if (!r.ok) {
      fbSetStatus(`Read failed: ${r.status}`);
      return;
    }
    const image = r.image;
    const vectors =
      image[0] === 0xfa &&
      image[4] === 0xfa &&
      image[8] === 0xfa &&
      image[12] === 0xfa;
    let blank = 0;
    for (const b of image.subarray(0, 0x10000))
      if (b === 0x00 || b === 0xff) blank++;
    const verdict = !vectors
      ? ' -- WARNING: the reset vectors are not JMPS (0xFA). This boot block looks damaged.'
      : blank > 0x8000
        ? ` -- warning: the vectors are intact but ${blank} of 65536 boot-block bytes are blank.`
        : ' -- boot vectors intact (FA at 0x00/04/08/0C).';
    flashLog.note(
      `RESULT: 0x${image.length.toString(16).toUpperCase()} bytes${verdict}`
    );
    fbSaveBytes(`TCU_full_080000_${fbTcuStamp()}.bin`, image);
    fbSetStatus(
      `Saved the full flash (${image.length} bytes)${/warning/i.test(verdict) ? verdict : ''}`
    );
    if (/warning/i.test(verdict))
      await fbMessage(
        `The read completed, but the contents look wrong:${verdict.replace(' -- ', '\n\n')}`,
        'Read Full'
      );
  } finally {
    await fbSessionStop();
  }
}

/** Reads the whole GS8.60.4; its stock program allows it. */
async function fbTcu8604ReadFull() {
  const t = fbState.tcu;
  await fbSessionStart('tcu-full-read', { module: fbTcuName() });
  try {
    const r = await fbFlashRun('gs8604-full-read', {
      fast: !!t.fast,
      describe: 'TCU full read, 512 KB',
    });
    if (!r.ok) {
      fbSetStatus(`Read failed: ${r.status}`);
      return;
    }
    fbSaveBytes(`TCU_GS8604_full_${fbTcuStamp()}.bin`, r.image);
    const problem = gs8604CheckImage(r.image);
    flashLog.note(`RESULT: 512 KB read, ${problem || 'checksums valid'}`);
    fbSetStatus(
      `Saved the full flash (${r.image.length} bytes)${problem ? `, but the ${problem}` : ', checksum valid'}`
    );
  } finally {
    await fbSessionStop();
  }
}

/** Clears the programming log of a transmission whose program carries the clear. */
async function fbTcuClearLog() {
  const title = 'Clear Programming Log';
  const t = fbState.tcu;
  if (t.sgbd !== 'gs20') {
    fbSetStatus('Identify the TCU first');
    return;
  }
  if (!t.hasLogClear) {
    fbSetStatus(
      'The program on this transmission does not carry the log clear'
    );
    return;
  }
  if (
    !(await confirmDialog({
      title: 'Clear Programming Log?',
      body: fbHtml(
        'Empties the programming log (AIF/UIF).\n\n' +
          'If power is lost while it runs, the transmission will not start and has to be recovered on the bench.\n\n' +
          'Engine off, ignition on, a charger on the battery and the cable plugged in.'
      ),
      confirmLabel: 'Clear log',
      cancelLabel: 'Cancel',
      danger: true,
    }))
  ) {
    fbSetStatus(FB_FLASH_CANCELLED);
    return;
  }
  const r = await fbTcuRunLogClear();
  if (r.ok) t.aif = { ...t.aif, AIF_ANZ_FREI: String(FB_AIF_SLOTS) };
  const outcome = r.ok ? r.status : `Log not cleared: ${r.status}`;
  fbSetStatus(outcome);
  if (!r.ok) await fbMessage(outcome, title);
}

/**
 * Runs the clear on a transmission that carries it, in its own session.
 * @returns {Promise<{ok: boolean, status: string, unchanged?: boolean}>}
 */
async function fbTcuRunLogClear() {
  const t = fbState.tcu;
  await fbSessionStart('tcu-log-clear', { module: 'GS20' });
  try {
    flashLog.note(
      `TCU gs20 / programming log clear / fast mode ${t.fast ? 'on' : 'off'}`
    );
    const r = await fbFlashRun(
      'tcu-log-clear',
      { fast: !!t.fast, describe: 'TCU programming log clear' },
      {
        confirm: false,
      }
    );
    flashLog.note(`RESULT: ${r.status}`);
    return r;
  } finally {
    await fbSessionStop();
  }
}

// ---- loading a calibration ----
async function fbTcuLoadCalClick() {
  const file = await fbPickFile('.bin,.0DA,.0da');
  if (!file) return;
  await fbTcuLoadCalibration(file, false);
  fbRefreshAll();
}

/**
 * Whether a calibration's release matches the transmission's software number.
 * @param {string|null} version - e.g. "G2210_0090C0ER10".
 * @returns {boolean}
 */
function fbTcuCalMatches(version) {
  const m = /_(\d{4})/.exec(version || '');
  if (!m) return false;
  if (fbTcuIs8604())
    return m[1].slice(2) === (fbState.tcu.identSw || '').trim();
  const release = m[1].replace(/^0+(?=\d)/, '');
  const reported = (fbState.tcu.identSw || '').trim().replace(/^0+(?=\d)/, '');
  return !!reported && release === reported;
}

/**
 * Loads a GS8.60.4 calibration (raw 64 KB or .0DA) to write.
 * @param {File} file
 * @returns {Promise<boolean>} Whether a calibration is now loaded.
 */
async function fbTcu8604LoadCalibration(file) {
  const t = fbState.tcu;
  t.cal = null;
  t.calName = '';
  t.noUpshift = false;
  try {
    let cal;
    let vehicle = '';
    if (gs20DatenFile.isDatenFile(file.name)) {
      const text = await fbReadText(file);
      cal = gs8604DatenFile.decode(text);
      vehicle = gs8604DatenFile.readVehicle(text) || '';
    } else {
      cal = await fbReadBytes(file);
      // Take the calibration out of a full read.
      if (cal.length === GS8604_FULL_LENGTH)
        cal = Uint8Array.from(cal.subarray(GS8604_CAL_ADDRESS));
    }
    const version = gs8604Checksum.version(cal);
    if (!version) {
      fbSetStatus('Not loaded: this is not a GS8.60.4 calibration');
      return false;
    }
    const valid = gs8604Checksum.verify(cal);
    t.cal = gs8604Checksum.correct(cal);
    t.calName = file.name;
    fbSetStatus(
      `Loaded ${file.name} (${vehicle ? `${vehicle}, ` : ''}${version})` +
        (valid ? '' : ', checksum corrected') +
        (fbTcuCalMatches(version) ? '' : ' - does NOT match the transmission')
    );
    return true;
  } catch (e) {
    await fbMessage(fbDescribeError(e), 'Load Calibration');
    fbSetStatus(`Could not load the calibration: ${e.message}`);
    return false;
  }
}

/**
 * Loads a calibration (raw 64 KB or .0DA) to write.
 * @param {File} file
 * @param {boolean} forProgram - Paired with a loaded program; skip the save question.
 * @returns {Promise<boolean>} Whether a calibration is now loaded.
 */
async function fbTcuLoadCalibration(file, forProgram) {
  if (fbTcuIs8604()) return fbTcu8604LoadCalibration(file);
  const t = fbState.tcu;
  const fail = (status) => {
    t.cal = null;
    t.calName = '';
    fbTcuRefresh();
    fbOptionsRefreshSummary();
    if (status) fbSetStatus(status);
    return false;
  };
  try {
    let cal;
    let datenNote = '';
    if (gs20DatenFile.isDatenFile(file.name)) {
      const text = await fbReadText(file);
      try {
        cal = gs20DatenFile.decode(text);
      } catch (e) {
        await fbMessage(
          `This file could not be decoded, so nothing was loaded.\n\n${e.message}`,
          'Load Calibration'
        );
        return fail(`Could not read that Daten file: ${e.message}`);
      }
      const vehicle = gs20DatenFile.readVehicle(text);
      const reference = gs20DatenFile.readReference(text);
      const choice = forProgram
        ? 1
        : await fbChoose(
            `${file.name} was converted to a 64 KB calibration.\n\n${reference ? `Calibration:  ${reference}\n` : ''}${vehicle ? `Vehicle:      ${vehicle}\n` : ''}\nWhat would you like to do with it?`,
            'Load Calibration',
            ['Save as .bin', 'Use for flashing', 'Save and use']
          );
      if (choice < 0) {
        fbSetStatus('Nothing loaded');
        return false;
      }
      if (choice === 0 || choice === 2)
        fbSaveBytes(
          `${file.name.replace(/\.[^.]+$/, '')}_converted.bin`,
          gs20Checksum.correct(cal)
        );
      if (choice === 0) {
        fbSetStatus(
          `Converted ${file.name}${reference ? ` (${reference})` : ''}`
        );
        return false;
      }
      datenNote = ` [.0DA${vehicle ? `, ${vehicle}` : ''}]`;
    } else {
      cal = await fbReadBytes(file);
    }
    if (cal.length !== GS20_CAL_LENGTH)
      return fail(
        `A GS20 calibration is 64 KB; that file is 0x${cal.length.toString(16).toUpperCase()} bytes`
      );
    if (!gs20DatenFile.hasTrailer(cal)) {
      await fbMessage(
        'Not loaded: this file is missing the end marker of a GS20 calibration (C7 A3 8C 44), so the transmission would refuse it.',
        'Load Calibration'
      );
      return fail('That calibration is missing its trailer; not loaded');
    }
    const stored = gs20Checksum.stored(cal);
    t.cal = gs20Checksum.correct(cal);
    const corrected = gs20Checksum.stored(t.cal);
    t.calName = file.name;
    t.noUpshift = false;
    fbTcuRefresh();
    fbOptionsRefreshUpshiftGate();
    const version = gs20Checksum.version(t.cal);
    const h4 = (v) => `0x${v.toString(16).toUpperCase().padStart(4, '0')}`;
    fbSetStatus(
      `Loaded ${file.name}${datenNote}${version ? ` (${version})` : ''}` +
        (stored === corrected
          ? ', checksum already correct'
          : `, checksum corrected ${h4(stored)} to ${h4(corrected)}`) +
        (fbTcuCalMatches(version)
          ? ''
          : ' - does NOT match the identified transmission')
    );
    return true;
  } catch (e) {
    await fbMessage(fbDescribeError(e), 'Load Calibration');
    return fail(`Could not load the calibration: ${e.message}`);
  }
}

/** Why the upshift patch cannot be offered, or null. */
function fbTcuNoUpshiftBlockedReason() {
  const t = fbState.tcu;
  if (!t.cal)
    return 'Load a calibration first. The patch is applied to the file, not to the car.';
  if (!gs20NoUpshift.isApplicable(t.cal))
    return 'This calibration does not have the upshift tables the patch expects, so it cannot be applied to it safely.';
  if (gs20NoUpshift.isApplied(t.cal))
    return 'Already applied: auto upshift is removed in this calibration.';
  return null;
}

// ---- writing a calibration ----
/**
 * Reads how many more times a GS8.60.4 can be written, for the question before a write.
 * @param {('program'|'calibration')[]} regions - What is about to be written.
 * @param {string} title
 * @returns {Promise<string|null>} Text for the question, or null when nothing can be written.
 */
async function fbTcuWritesLeft(regions, title) {
  if (!fbTcuIs8604()) return '';
  fbSetStatus('Checking how many writes are left');
  const r = await fbFlashRunOp(
    'gs8604-writes-left',
    { fast: !!fbState.tcu.fast, describe: 'TCU writes left' },
    {}
  );
  const used = regions.find((region) => r.ok && r[region] === 0);
  if (used) {
    fbSetStatus(`Not written: no ${used} writes left`);
    await fbMessage(
      `This transmission has no ${used} writes left, so nothing was erased.`,
      title
    );
    return null;
  }
  const lines = regions.map((region) => {
    const left = r.ok && r[region] != null ? r[region] : 'unknown';
    return `${region === 'program' ? 'Program' : 'Calibration'} writes left: ${left}`;
  });
  fbSetStatus(lines.join(', '));
  return `${lines.join('\n')}\n\n`;
}

async function fbTcuWriteCal() {
  const t = fbState.tcu;
  if (!t.cal) {
    fbSetStatus('Load a calibration first');
    return;
  }
  const gs8604 = fbTcuIs8604();
  if (gs8604 && !testerOn()) return;
  const sum = fbTcuChecksum();
  const fileVersion = sum.version(t.cal);
  // After an interrupted write the transmission may not name its program.
  const named = /^\d\d$/.test((t.identSw || '').trim());
  if (gs8604 && named && !fbTcuCalMatches(fileVersion)) {
    fbSetStatus('Not written: the calibration is for another program');
    await fbMessage(
      `This calibration does not fit the program on the transmission.\n\nTransmission: ${fbTcuDescribeSoftware()}\nCalibration: ${fileVersion || 'unknown'}`,
      'Write Calibration'
    );
    return;
  }
  if (!gs8604 && !fbTcuCalMatches(fileVersion)) {
    if (
      !(await fbConfirmAck(
        `This calibration was not built for the transmission that answered.\n\nTransmission: ${fbTcuDescribeSoftware()}\nCalibration file: ${fileVersion || 'no version found'}\n\n` +
          'Software for another gearbox can make it shift badly or not at all.',
        'I understand this calibration may not match, and I accept the risk.',
        'Calibration does not match'
      ))
    ) {
      fbSetStatus(
        'Write cancelled: the calibration does not match the transmission'
      );
      return;
    }
  }
  const left = await fbTcuWritesLeft(['calibration'], 'Write Calibration');
  if (left == null) return;
  const patchNote = t.noUpshift
    ? 'Automatic upshifts will be removed from the calibration first.\n\n'
    : '';
  if (
    !(await fbConfirm(
      `This erases and reprograms the transmission calibration at ${fbTcuCalAddress()}.\n\n${left}${patchNote}` +
        'Do not switch the ignition off or unplug the cable. Keep a charger on the battery.\n\nWrite now?',
      'Write Calibration'
    ))
  ) {
    return;
  }

  let eraseStarted;
  fbFlashingBar(true);
  await fbSessionStart('tcu-cal-write', { module: fbTcuName() });
  try {
    flashLog.note(
      `TCU ${t.sgbd} / cal ${fbTcuCalAddress()} / checksum 0x${sum.stored(t.cal).toString(16).toUpperCase().padStart(4, '0')}`
    );
    const image = t.noUpshift ? gs20NoUpshift.apply(t.cal) : t.cal;
    if (image !== t.cal) flashLog.note('auto upshift removed');
    flashLog.attach(`tcu_calibration_${fbTcuCalAddress()}.bin`, image);
    const res = await fbFlashRun(gs8604 ? 'gs8604-cal' : 'tcu-cal', {
      calibration: image,
      fast: !!t.fast,
      describe: `TCU calibration ${sum.version(image) || 'of unknown version'}${t.noUpshift ? ', auto upshift removed' : ''}, 64 KB at ${fbTcuCalAddress()}`,
    });
    if (res.ok) {
      eraseStarted = !!res.eraseStarted;
      fbSetStatus(res.status);
      await fbFaultsClearAfterFlash('tcu');
      await fbMessage(
        'Calibration written.\n\nCycle the ignition, then check for faults before driving.',
        'Write Calibration'
      );
    } else if (res.cancelled) {
      fbSetStatus(res.status);
    } else {
      eraseStarted = !!res.eraseStarted;
      fbSetStatus(`Flash failed: ${res.status}`);
      const aftermath = eraseStarted
        ? '\n\nThe calibration may be incomplete, but the transmission can still be written. Write a known-good calibration before driving.'
        : '\n\nNothing was erased or written.';
      await fbMessage(res.status + aftermath, 'Write Calibration');
    }
  } finally {
    fbFlashingBar(false);
    fbProgress(0);
    await fbSessionStop();
  }
}

// ---- loading and writing a program ----
/**
 * Loads a GS8.60.4 program (.0PA, 416 KB or a full read) to write.
 * @param {File} file
 */
async function fbTcu8604LoadProgram(file) {
  const t = fbState.tcu;
  t.program = null;
  t.programName = '';
  try {
    let program;
    if (gs20DatenFile.isProgramFile(file.name))
      program = gs8604DatenFile.decodeProgram(await fbReadText(file));
    else {
      program = await fbReadBytes(file);
      // Take the program out of a full read.
      if (program.length === GS8604_FULL_LENGTH)
        program = Uint8Array.from(
          program.subarray(GS8604_PROGRAM_ADDRESS, GS8604_CAL_ADDRESS)
        );
    }
    const version = gs8604ProgramChecksum.version(program);
    if (!version) {
      fbSetStatus('Not loaded: this is not a GS8.60.4 program');
      return;
    }
    const valid = gs8604ProgramChecksum.verify(program);
    t.program = gs8604ProgramChecksum.correct(program);
    t.programName = `${file.name}  ${version}`;
    fbSetStatus(
      `Loaded ${file.name} (${version})${valid ? '' : ', checksum corrected'}`
    );
    await fbTcuPairCalibrationWithProgram(
      gs8604ProgramChecksum.release(program)
    );
  } catch (e) {
    t.program = null;
    fbSetStatus(`Could not load that program: ${e.message}`);
    await fbMessage(fbDescribeError(e), 'Load Program');
  } finally {
    fbRefreshAll();
  }
}

async function fbTcuLoadProgramClick() {
  const t = fbState.tcu;
  const file = await fbPickFile('.bin,.0PA,.0pa');
  if (!file) return;
  if (fbTcuIs8604()) {
    await fbTcu8604LoadProgram(file);
    return;
  }
  try {
    let program;
    let origin;
    if (gs20DatenFile.isProgramFile(file.name)) {
      program = gs20DatenFile.decodeProgram(await fbReadText(file));
      origin = '.0PA';
    } else {
      const raw = await fbReadBytes(file);
      if (raw.length === GS20_FULL_LENGTH) {
        program = Uint8Array.from(
          raw.subarray(
            GS20_PROGRAM_ADDRESS - GS20_FULL_ADDRESS,
            GS20_PROGRAM_ADDRESS - GS20_FULL_ADDRESS + GS20_PROGRAM_LENGTH
          )
        );
        origin = '512 KB image';
      } else if (raw.length === GS20_PROGRAM_LENGTH) {
        program = raw;
        origin = '256 KB program';
      } else {
        t.program = null;
        fbSetStatus(
          `A GS20 program is 256 KB (or a 512 KB full image); that file is 0x${raw.length.toString(16).toUpperCase()} bytes`
        );
        return;
      }
    }
    const release = gs20ProgramRelease(program);
    if (!release) {
      t.program = null;
      await fbMessage(
        'Not loaded: this is not a GS20 program (no G2210 version string).',
        'Load Program'
      );
      return;
    }
    const stored = gs20ProgramChecksum.stored(program);
    const { image, checksum } = gs20ProgramChecksum.corrected(program);
    t.program = image;
    t.programName = `${file.name}  release ${release}`;
    const h4 = (v) => `0x${v.toString(16).toUpperCase().padStart(4, '0')}`;
    fbSetStatus(
      `Loaded ${file.name} [${origin}] release ${release}${gs20ProgramHasReadPatch(image) ? ', read patch present' : ', stock'}` +
        (stored === checksum
          ? ', checksum already correct'
          : `, checksum corrected ${h4(stored)} -> ${h4(checksum)}`)
    );
    await fbTcuPairCalibrationWithProgram(release);
  } catch (e) {
    t.program = null;
    fbSetStatus(`Could not load that program: ${e.message}`);
    await fbMessage(fbDescribeError(e), 'Load Program');
  } finally {
    fbRefreshAll();
  }
}

/**
 * Asks for a calibration to follow the program: required when the release changes.
 * @param {string} release - The program's release.
 */
async function fbTcuPairCalibrationWithProgram(release) {
  const t = fbState.tcu;
  const reported = (t.identSw || '').trim().replace(/^0+(?=\d)/, '');
  const required = release !== reported;
  const loadedRelease = t.cal ? fbTcuChecksum().release(t.cal) : null;
  if (t.cal && (!required || loadedRelease === release)) return;
  for (;;) {
    const pick = required
      ? await fbConfirm(
          `This program is release ${release}; the transmission reports ${reported ? `software ${reported}` : 'no software (boot block only)'}.\n\n` +
            `It needs a release-${release} calibration written right after it.\n\nChoose one now? A .0DA or a 64 KB tune.`,
          'Program needs a matching calibration'
        )
      : await fbConfirm(
          'Also write a calibration after this program?\n\nWithout one, the current calibration is kept.',
          'Add a calibration'
        );
    if (!pick) {
      if (!required) return;
      t.program = null;
      t.programName = '';
      fbTcuRefresh();
      fbSetStatus(
        `Program not loaded: it needs a release-${release} calibration`
      );
      return;
    }
    const file = await fbPickFile('.bin,.0DA,.0da');
    if (!file) {
      if (!required) return;
      continue;
    }
    if (!(await fbTcuLoadCalibration(file, true))) {
      if (!required) return;
      continue;
    }
    const chosen = fbTcuChecksum().release(t.cal);
    if (required && chosen !== release) {
      await fbMessage(
        `That calibration is release ${chosen || 'unknown'}; the program is release ${release}. They have to match.`,
        'Calibration does not match the program'
      );
      t.cal = null;
      t.calName = '';
      fbTcuRefresh();
      continue;
    }
    return;
  }
}

async function fbTcuInstallReadPatch() {
  const t = fbState.tcu;
  const reported = (t.identSw || '').trim().replace(/^0+(?=\d)/, '');
  const part = (t.identBmw || '').trim();
  if (reported !== '90' || !part.includes('7552700')) {
    await fbMessage(
      `The read patch only works on program 7552700, release 90. This transmission reports ${fbTcuDescribeSoftware()}.\n\n` +
        'Update it to 7552700 first.',
      'Install Read Patch'
    );
    return;
  }
  let program;
  try {
    const res = await fetch('data/gs20_7552700_readpatch_program.bin');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    program = new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    await fbMessage(
      `The built-in program could not be loaded: ${e.message}`,
      'Install Read Patch'
    );
    return;
  }
  if (
    program.length !== GS20_PROGRAM_LENGTH ||
    !gs20ProgramHasReadPatch(program) ||
    !gs20ProgramChecksum.verify(program)
  ) {
    await fbMessage(
      'The built-in program failed its own checks, so it is not being written.',
      'Install Read Patch'
    );
    return;
  }
  t.program = program;
  t.programName = 'Built-in 7552700 read-patch program  release 90';
  fbSetStatus('Built-in 7552700 read-patch program loaded');
  fbTcuRefresh();
  // Program only; the release matches the transmission's.
  await fbTcuWriteProgram({ programOnly: true });
}

/**
 * Writes the loaded program, then the loaded calibration if any.
 * @param {{programOnly?: boolean}} [opts] - programOnly: skip the calibration.
 * @returns {Promise<void>}
 */
async function fbTcuWriteProgram(opts = {}) {
  const t = fbState.tcu;
  if (!t.program) {
    fbSetStatus('Load a program first');
    return;
  }
  const gs8604 = fbTcuIs8604();
  if (gs8604 && !testerOn()) return;
  const sum = fbTcuChecksum();
  const release = fbTcuProgramRelease(t.program);
  const reported = (t.identSw || '').trim().replace(/^0+(?=\d)/, '');
  const releaseChanges = release !== reported;
  const calibrationFollows = !!t.cal && !opts.programOnly;
  const calRelease = calibrationFollows ? sum.release(t.cal) : null;
  if (releaseChanges) {
    // A release change needs a calibration of the same release.
    if (!release || !calRelease || calRelease !== release) {
      fbSetStatus(
        `Write cancelled: a calibration of release ${release || '?'} must be loaded first`
      );
      await fbMessage(
        `This program is release ${release || 'unknown'}, and the transmission ${reported ? `runs release ${reported}` : 'has no software'}. Load a release-${release || '?'} calibration first.` +
          (calibrationFollows
            ? `\n\nThe loaded calibration is release ${calRelease || 'unknown'}.`
            : ''),
        'Program needs a matching calibration'
      );
      return;
    }
  } else if (calibrationFollows && calRelease !== release) {
    // Never write a calibration of another release after the program.
    fbSetStatus(
      "Write cancelled: the loaded calibration is not of the program's release"
    );
    await fbMessage(
      `The loaded calibration is release ${calRelease || 'unknown'}; the program is release ${release || 'unknown'}. They have to match.\n\nRemove the calibration, or load a release-${release || '?'} one.`,
      'Calibration does not match the program'
    );
    return;
  }
  const left = await fbTcuWritesLeft(
    calibrationFollows ? ['program', 'calibration'] : ['program'],
    'Write Program'
  );
  if (left == null) return;
  if (
    !(await fbConfirm(
      'This will overwrite the program' +
        (calibrationFollows
          ? releaseChanges
            ? ` (release ${release}, replacing ${reported ? `software ${reported}` : 'an unknown release'}) and then write the loaded release-${release} calibration.`
            : ` and then write the loaded calibration (${sum.version(t.cal) || 'unknown version'}).`
          : '.') +
        ` Keep the engine off with a charger on, and do not switch off or unplug until it reports done.\n\n${left}Proceed?`,
      'Write Program'
    ))
  ) {
    return;
  }

  let erased;
  fbFlashingBar(true);
  await fbSessionStart('tcu-program-write', { module: fbTcuName() });
  try {
    const image = t.program;
    const at = gs8604 ? '0x008000' : '0x0A0000';
    const patched = !gs8604 && gs20ProgramHasReadPatch(image);
    flashLog.attach(`tcu_program_${at}.bin`, image);
    flashLog.note(
      `TCU ${t.sgbd} / ident ${fbTcuDescribeSoftware()} / program release ${release} / checksum 0x${fbTcuProgramChecksum().stored(image).toString(16).toUpperCase().padStart(4, '0')}` +
        (patched ? ' / read patch present' : gs8604 ? '' : ' / stock')
    );
    // The calibration follows in the same session, without another question.
    let calImage = null;
    if (calibrationFollows) {
      calImage = t.noUpshift ? gs20NoUpshift.apply(t.cal) : t.cal;
      if (calImage !== t.cal) flashLog.note('auto upshift removed');
      flashLog.attach(`tcu_calibration_${fbTcuCalAddress()}.bin`, calImage);
      flashLog.note(
        `calibration ${sum.version(t.cal) || 'unknown version'} / checksum 0x${sum.stored(t.cal).toString(16).toUpperCase().padStart(4, '0')} follows the program`
      );
    }
    const res = await fbFlashRun(gs8604 ? 'gs8604-program' : 'tcu-program', {
      program: image,
      calibration: calImage,
      fast: !!t.fast,
      describe: `TCU program release ${release}${patched ? ' (read patch)' : ''}${calImage ? ` + calibration ${sum.version(t.cal) || 'of unknown version'}` : ''}, ${image.length / 1024} KB at ${at}`,
    });
    if (res.ok) {
      flashLog.note('RESULT: written and committed');
      fbSetStatus(res.status);
      await fbFaultsClearAfterFlash('tcu');
      if (calImage) t.identSw = release;
      await fbMessage(
        'Program written.\n\nCycle the ignition, then check for faults before driving.',
        'Write Program'
      );
    } else if (res.cancelled) {
      fbSetStatus(res.status);
    } else {
      erased = res.erasedSectors || 0;
      if (res.programWritten) {
        // The program is on; the calibration failed.
        t.identSw = release;
        fbSetStatus(`Flash failed: ${res.status}`);
        const aftermath = res.calibrationEraseStarted
          ? '\n\nThe calibration may be incomplete, but the transmission can still be written. Write a known-good calibration before driving.'
          : '\n\nNothing was erased or written.';
        await fbMessage(res.status + aftermath, 'Write Calibration');
        return;
      }
      fbSetStatus(`Flash failed: ${res.status}`);
      const aftermath =
        erased > 0
          ? `\n\n${erased} of 4 program sectors were erased before this failed.`
          : res.eraseStarted
            ? '\n\nPart of the program may be erased, but the transmission can still be written. Write the program again before driving.'
            : '\n\nNothing was erased or written.';
      await fbMessage(res.status + aftermath, 'Write Program');
    }
  } finally {
    fbFlashingBar(false);
    fbProgress(0);
    if (flashLog.isActive) await fbSessionStop();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    fbTcuIdentify,
    fbTcuFreshState,
    FB_TCU_SGBD,
    FB_TCU_VARIANTS,
    FB_TCU_IDENT_TRIES,
  };
}
