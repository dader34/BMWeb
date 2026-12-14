// MS43 side of the DME in Flashing: found by Identify's DME sweep, then read
// and written the stock way (as WinKFP does) or through the fast flasher
// started in RAM, as the "Use the fast flasher" setting says. Localhost only.
// - Writes run on the MS43 emulator only until they have been proven on a car.
/* exported fbMs43Held, fbMs43FreshState, fbMs43PanelHtml, fbMs43Wire, fbMs43Refresh, fbMs43Sweep, fbMs43EwsBlocked, fbMs43Guard, fbMs43ReadIsn, fbMs43WriteIsn, fbMs43Virginize, fbMs43SyncEws */

/** SGBD the MS43 identifies through. */
const FB_MS43_SGBD = 'ms430ds0';
/** Group that tells which DME sits at the engine address. */
const FB_MS43_GROUP = 'd_0012';
const FB_MS43_FULL = 0x80000;
const FB_MS43_CAL = 0x70000;
const FB_MS43_CAL_LEN = 0x10000;

/**
 * Whether the MS43's tools are held back: anywhere but localhost it is only identified.
 * @returns {boolean}
 */
function fbMs43Held() {
  return !(typeof fbLocalhost === 'function' && fbLocalhost());
}

/** @returns {Object} A fresh MS43 state. */
function fbMs43FreshState() {
  return {
    identified: false,
    ident: { hwRef: '', swRef: '', vin: '' },
    fullBin: false,
    /** Apply the EWS delete to a Full Binary flash. */
    ews: false,
    /** The loaded file: a 64 KB tune, or the whole 512 KB flash with Full Binary. */
    file: null,
    fileName: '',
  };
}

/** @returns {string} The MS43 panel's markup. */
function fbMs43PanelHtml() {
  return `
    <div class="fb-panel" id="fb-ms43-panel" hidden>
      <button class="btn fb-wide" id="fb-ms43-read" disabled>Read Tune</button>
      <button class="btn fb-wide" id="fb-ms43-load" disabled>Load Tune</button>
      <div class="fb-mono fb-faint fb-name" id="fb-ms43-name" hidden></div>
      <button class="btn danger fb-wide" id="fb-ms43-flash-program" disabled hidden>Flash Program</button>
      <button class="btn danger fb-wide" id="fb-ms43-flash-tune" disabled>Flash Tune</button>
      <label class="fb-check"><input type="checkbox" id="fb-ms43-fullbin" disabled> Full Binary</label>
    </div>`;
}

function fbMs43Wire() {
  const fast = () => fbFastFlasherWanted();
  fbEls['ms43-read'].onclick = () =>
    fbMs43Guard(fbMs43ReadTitle(), () =>
      fast() ? fbMs43FastRead() : fbMs43StockRead()
    );
  fbEls['ms43-load'].onclick = () => fbMs43Load();
  fbEls['ms43-flash-tune'].onclick = () =>
    fbMs43Guard('Flash Tune', () =>
      fast() ? fbMs43FastFlash(false) : fbMs43StockFlash(false)
    );
  fbEls['ms43-flash-program'].onclick = () =>
    fbMs43Guard('Flash Program', () =>
      fast() ? fbMs43FastFlash(true) : fbMs43StockFlash(true)
    );
  fbEls['ms43-fullbin'].onchange = () => {
    const m = fbState.ms43;
    m.fullBin = fbEls['ms43-fullbin'].checked;
    m.ews = false;
    m.file = null;
    m.fileName = '';
    fbProgress(0);
    fbRefreshAll();
  };
}

/** @returns {string} The read button's name: the tune, or the whole flash with Full Binary. */
function fbMs43ReadTitle() {
  return fbState.ms43 && fbState.ms43.fullBin ? 'Read Program' : 'Read Tune';
}

/** Updates the MS43 controls from the state. */
function fbMs43Refresh() {
  const m = fbState.ms43;
  if (!m || !fbEls['ms43-panel']) return;
  const full = m.fullBin;
  const off = !m.identified || fbMs43Held();
  fbEls['ms43-read'].disabled = off;
  fbEls['ms43-fullbin'].disabled = off;
  fbEls['ms43-fullbin'].checked = full;
  fbEls['ms43-load'].disabled = off;
  fbEls['ms43-load'].textContent = full ? 'Load Program' : 'Load Tune';
  fbEls['ms43-read'].textContent = fbMs43ReadTitle();
  fbEls['ms43-flash-program'].hidden = !full;
  fbEls['ms43-flash-tune'].hidden = full;
  fbEls['ms43-flash-tune'].disabled = off || !m.file || full;
  fbEls['ms43-flash-program'].disabled = off || !m.file || !full;
  fbEls['ms43-name'].hidden = !(m.file && m.fileName);
  fbEls['ms43-name'].textContent = m.fileName;
  if (fbState.module === 'ms43') fbOptionsRefreshEwsGate();
}

/** Why the EWS delete is unavailable, or null. */
function fbMs43EwsBlocked() {
  const m = fbState.ms43;
  if (!m.identified) return 'Identify the DME first.';
  if (!m.fullBin)
    return 'EWS delete patches the program area, so it needs Full Binary mode.';
  if (!m.file) return 'Load a full binary to check it can take the EWS delete.';
  return ms43Ews.blocked(m.file);
}

/** Reads the DME's ISN over the stock read. Read only. */
async function fbMs43ReadIsn() {
  const m = fbState.ms43;
  if (!m.identified) return;
  fbSetStatus('Reading the ISN');
  const six = await ms43Stock.read(ms43Ews.ISN_AT, ms43Ews.ISN_LEN, {
    onTrace: (t) => flashLog.trace(t),
  });
  const isn = ms43Ews.isnText(six);
  fbLog(`MS43 ISN at 0x${ms43Ews.ISN_AT.toString(16)}: ${isn || 'blank'}`);
  fbSetStatus(
    isn ? `ISN: ${isn}` : 'ISN: blank. The DME is not paired to an EWS.'
  );
}

/**
 * Runs an MS43 action with the cable checked and errors shown.
 * @param {string} title
 * @param {() => Promise<void>} fn
 */
async function fbMs43Guard(title, fn) {
  if (fbState.running || fbMs43Held()) return;
  if (!(await fbEnsureCable())) return;
  fbBusy(true);
  try {
    await fn();
  } catch (e) {
    await fbMessage(fbDescribeError(e), title);
  } finally {
    fbBusy(false);
    fbFlashingBar(false);
    fbProgress(0);
    fbRefreshAll();
  }
}

/**
 * Asks the engine address which DME answers; an MS43 opens its tools.
 * @returns {Promise<boolean>} Whether an MS43 answered.
 */
async function fbMs43Sweep() {
  if (typeof webResolveVariant !== 'function') return false;
  const sgbd = await webResolveVariant(FB_MS43_GROUP).catch(() => null);
  if (!sgbd || !sgbd.startsWith('ms43')) return false;
  const keep = fbState.ms43 || fbMs43FreshState();
  fbState.module = 'ms43';
  fbState.ms43 = {
    ...fbMs43FreshState(),
    fullBin: keep.fullBin,
    ews: keep.ews,
    file: keep.file,
    fileName: keep.fileName,
  };
  const m = fbState.ms43;
  const info = await flashIdentify(FB_MS43_SGBD);
  m.ident = { hwRef: info.hwRef, swRef: info.swRef, vin: info.vin };
  m.identified = info.type === 'MS43';
  if (m.identified) {
    fbSetEcuBox(`MS43  ${info.swRef || ''}  ·  ${info.vin || 'no VIN'}`);
    fbSetStatus('Identified an MS43');
    fbLog(
      `MS43 identified: hardware ${info.hwRef}, software ${info.swRef || 'not read'}`
    );
    await fbMs43LogAif().catch((e) => fbLog(`Coding data: ${e.message}`));
    await fbMs43LogProgramming().catch((e) =>
      fbLog(`Programming status not read: ${e.message}`)
    );
  } else {
    fbSetEcuBox('DME not identified');
    fbSetStatus(
      `The engine address answered as ${sgbd}, but its identity could not be read`
    );
  }
  fbRefreshAll();
  return true;
}

/** Logs the MS43's programming record (AIF) like the MS45's. */
async function fbMs43LogAif() {
  const res = await _runJob(FB_MS43_SGBD, 'AIF_LESEN', '0');
  const f = (k) => String(_resultField(res, k) ?? '').trim();
  if (f('JOB_STATUS') && f('JOB_STATUS') !== 'OKAY')
    throw new Error(`AIF_LESEN: ${f('JOB_STATUS')}`);
  const aif = {};
  // the MS43's field names, as the shared log reads them
  for (const [from, to] of [
    ['AIF_FG_NR', 'AIF_FG_NR'],
    ['AIF_DATUM', 'AIF_DATUM'],
    ['AIF_AENDERUNGS_INDEX', 'AIF_AENDERUNGS_INDEX'],
    ['AIF_SW_NR', 'AIF_SW_NR'],
    ['AIF_ZB_NR', 'AIF_ZB_NR'],
    ['AIF_BEHOERDEN_NR', 'AIF_BEHOERDEN_NR'],
    ['AIF_PROGG_NR', 'AIF_PROG_NR'],
    ['AIF_WERKSCODE', 'AIF_HAENDLER_NR'],
    ['AIF_KM_STAND', 'AIF_KM'],
  ])
    if (f(from)) aif[to] = f(from);
  fbState.ms43.aif = aif;
  fbDmeLogAif(aif);
  const times = parseInt(f('AIF_ANZAHL_PROG'), 10);
  if (Number.isFinite(times)) fbLog(`    programmed ${times} times`);
}

/** Reads the end marks the DME writes after a complete program and calibration. */
async function fbMs43LogProgramming() {
  const done = {};
  for (const [name, at] of [
    ['program', ms43Fast.PROGRAM_MARK],
    ['calibration', ms43Fast.CAL_MARK],
  ]) {
    const got = await ms43Stock.read(at, 4, {
      onTrace: (t) => flashLog.trace(t),
    });
    done[name] = ms43Fast.MARKS[at].every((b, i) => got[i] === b);
  }
  const missing = Object.keys(done).filter((k) => !done[k]);
  const text = missing.length
    ? `${missing.join(' and ')} not complete (no end mark)`
    : 'program and calibration complete';
  fbState.ms43.programmingStatus = text;
  fbSetStatus(`Programming status: ${text}`);
}

/** Identifies again after a write, keeping the status line. */
async function fbMs43IdentifyAgain() {
  const status = fbEls.status ? fbEls.status.textContent : '';
  try {
    await fbMs43Sweep();
  } catch (e) {
    fbLog(`Identify after the flash: ${e.message}`);
  }
  if (status) fbSetStatus(status);
}

/**
 * Why a write may not run here, or null.
 * @param {boolean} fast
 */
function fbMs43WriteBlocked(fast) {
  const device = webBus && webBus.port && webBus.port.device;
  if (device === 'ms43-emu') return null;
  return fast
    ? 'Writing through the MS43 fast flasher is only enabled on the MS43 emulator. The fast flasher still needs its real-hardware limits (flash timeout and watchdog) before it writes a car.'
    : 'Writing an MS43 is only enabled on the MS43 emulator until the stock write has been proven on a car.';
}

/** Session-log line naming the car and the file. */
function fbMs43Note(route) {
  const m = fbState.ms43;
  return `DME MS43 ${m.ident.hwRef} / sw ${m.ident.swRef} / ${route}${m.fileName ? ` / file ${m.fileName}` : ''}${m.fullBin && m.ews ? ' / EWS delete' : ''}`;
}

/** Saves a read under the usual <VIN>_<hw> names. */
function fbMs43SaveRead(data, full) {
  const m = fbState.ms43;
  fbSaveBytes(
    `${m.ident.vin}_${m.ident.hwRef}${full ? '_Full' : ''}.bin`,
    data
  );
}

/** Loads a 64 KB tune, or a 512 KB full binary with Full Binary ticked. */
async function fbMs43Load() {
  const m = fbState.ms43;
  fbProgress(0);
  const file = await fbPickFile('.bin,.ori');
  if (!file) return;
  const data = await fbReadBytes(file);
  const want = m.fullBin ? FB_MS43_FULL : FB_MS43_CAL_LEN;
  if (data.length !== want) {
    fbSetStatus(
      m.fullBin ? 'Invalid full binary length' : 'Invalid tune file length'
    );
    if (!m.fullBin && data.length === FB_MS43_FULL)
      await fbMessage(
        `${file.name} is a full binary. Tick Full Binary to load it.`,
        'Load Tune'
      );
    else if (m.fullBin && data.length === FB_MS43_CAL_LEN)
      await fbMessage(
        `${file.name} is a tune. Untick Full Binary to load it.`,
        'Load Tune'
      );
    return;
  }
  m.file = data;
  m.fileName = file.name;
  fbSetStatus(`Loaded ${file.name}`);
  fbRefreshAll();
}

/**
 * The 512 KB image a write sends, checksums set and end marks checked.
 * @param {boolean} full
 * @param {?Uint8Array} ref - the program bytes that define the tune's word sum
 * @returns {Uint8Array}
 */
function fbMs43Image(full, ref) {
  const m = fbState.ms43;
  let image;
  if (full) {
    image = m.file;
    if (m.ews) {
      if (ms43Ews.state(image) !== 'deleted') image = ms43Ews.apply(image);
      flashLog.note(`EWS delete applied for program ${ms43Ews.VERSION}`);
    }
    image = ms43Checksum.fixFull(image);
    if (!ms43Fast.hasMark(image, ms43Fast.PROGRAM_MARK))
      throw new Error(
        `${m.fileName} has no program end mark, so the DME would not start with it. Nothing was sent to the car.`
      );
  } else {
    image = new Uint8Array(FB_MS43_FULL).fill(0xff);
    image.set(ms43Checksum.fixCal(m.file, ref), FB_MS43_CAL);
  }
  if (!ms43Fast.hasMark(image, ms43Fast.CAL_MARK))
    throw new Error(
      `${m.fileName} has no calibration end mark, so the DME would not start with it. Nothing was sent to the car.`
    );
  return image;
}

/**
 * Asks before a write, in the same words as the MS45.
 * @param {string} label
 * @param {string} [lead]
 * @param {string} [note]
 */
function fbMs43ConfirmFlash(label, lead, note) {
  return confirmDialog({
    title: esc(`${label}?`),
    body: fbHtml(
      `${lead || 'This will erase and rewrite part of the DME.'}\n\n` +
        (note ? `${note}\n\n` : '') +
        'Keep the ignition on, a charger on the battery and the cable plugged in until it has finished. ' +
        'An interrupted write can leave the DME unable to run until it is written again.'
    ),
    confirmLabel: 'Flash',
    cancelLabel: 'Cancel',
    danger: true,
  });
}

// ---- ISN ----
/** @returns {?string} The ISN in a full read or a boot block dump, as 12 hex digits. */
function fbMs43IsnFromDump(bytes) {
  const at = ms43Ews.ISN_AT;
  if (bytes.length < at + ms43Ews.ISN_LEN) return null;
  const isn = ms43Ews.isnText(bytes.subarray(at, at + ms43Ews.ISN_LEN));
  return isn ? isn.replace(/ /g, '') : null;
}

/**
 * Rewrites the DME's immobilizer data through the fast flasher.
 * @param {string} title
 * @param {string} operation
 * @param {(sector: Uint8Array) => void} change - edits the 16 KB sector in place
 */
async function fbMs43IsnRewrite(title, operation, change) {
  await fbMs43FastSession(
    title,
    operation,
    async (link, ui) => {
      const len = ms43Fast.ISN_SECTOR_LEN;
      ui.stage('Reading the ISN sector');
      const cur = await link.read(0, len);
      const again = await link.read(0, len);
      if (!cur.every((b, i) => b === again[i]))
        throw new Error(
          'The boot block read back differently twice, so nothing was written.'
        );
      flashLog.attach('isn_sector_before.bin', cur);
      const next = new Uint8Array(cur);
      change(next);
      const why = ms43Fast.isnSectorBlocked(cur, next);
      if (why) throw new Error(why);
      if (cur.every((b, i) => b === next[i])) return 'the DME already holds it';
      ui.stage('Writing the ISN');
      const erased = await link.writeIsnSector(cur, next, (n, total) =>
        ui.push(Math.floor((100 * n) / total))
      );
      flashLog.note(
        erased
          ? 'Erased and rewrote the 16 KB ISN sector'
          : 'Wrote the ISN without an erase'
      );
      ui.push(100);
      return '';
    },
    true
  );
}

/** Write ISN: asks for the car's ISN, then writes it into the DME. */
async function fbMs43WriteIsn() {
  const blocked = fbMs43WriteBlocked(true);
  if (blocked) return fbMessage(blocked, 'Write ISN');
  const isn = await fbIsnPrompt({
    title: 'Write ISN',
    action: 'Write',
    digits: 12,
    fromDump: fbMs43IsnFromDump,
    text: (v) => v.match(/../g).join(' '),
    dumpWhere: 'no ISN at 0x3ED4',
    body: `<p>Writes this ISN into the DME. Keep the ignition on and the cable plugged in until it finishes.</p>`,
  });
  if (isn === null) {
    flashLog.note('Write ISN not confirmed: nothing was sent to the car');
    return;
  }
  const bytes = Uint8Array.from(isn.match(/../g), (h) => parseInt(h, 16));
  await fbMs43Guard('Write ISN', () =>
    fbMs43IsnRewrite('Write ISN', 'isn-write', (sector) =>
      sector.set(bytes, ms43Ews.ISN_AT)
    )
  );
}

/** Virginize: blanks the DME's immobilizer data. */
async function fbMs43Virginize() {
  const blocked = fbMs43WriteBlocked(true);
  if (blocked) return fbMessage(blocked, 'Virginize');
  const ok = await fbConfirm(
    "Wipes the DME's ISN and the rest of its immobilizer data through the fast flasher. The program and tune are kept.\n\nThe car will not start until the DME is paired with the EWS again, unless it is EWS-deleted.\n\nKeep the ignition on, a charger connected and the cable plugged in until it finishes.\n\nVirginize the DME?",
    'Virginize'
  );
  if (!ok) {
    flashLog.note('Virginize not confirmed: nothing was sent to the car');
    return;
  }
  const [from, to] = ms43Fast.ISN_AREA;
  await fbMs43Guard('Virginize', () =>
    fbMs43IsnRewrite('Virginize', 'isn-virginize', (sector) =>
      sector.fill(0xff, from, to)
    )
  );
}

/** Sync EWS the way BMW's MS43 screen does: EWS change code, then the DME's start value sync. */
async function fbMs43SyncEws() {
  if (!fbState.ms43.identified) return;
  const ok = await fbConfirm(
    "Syncs the EWS start value with the DME. Key on, engine off. The DME's ISN must already match the EWS's.\n\nSync the EWS to the DME?",
    'Sync EWS'
  );
  if (!ok) {
    flashLog.note('Sync EWS not confirmed: nothing was sent to the car');
    return;
  }
  await fbSessionStart('ews-sync', {
    vin: fbState.ms43.ident.vin,
    module: fbState.ms43.ident.hwRef,
  });
  try {
    const note = (s) => flashLog.note(`Sync EWS · ${s}`);
    fbSetStatus('Sync EWS: running the start value sync…');
    const ews = await fbIsnRunJob(
      FB_ISN_EWS_SGBD,
      'WECHSELCODE_SYNC_DME',
      '',
      (s) => note(`EWS · ${s}`)
    );
    if (ews.JOB_STATUS !== 'OKAY') {
      flashLog.outcome('failed');
      fbSetStatus(
        `Sync EWS: the EWS did not answer (${ews.JOB_STATUS || 'no reply'}). Nothing was changed on the DME.`
      );
      return;
    }
    const sync = await fbIsnRunJob(
      FB_MS43_SGBD,
      'STEUERN_SYNC_MODE',
      '0x00',
      note
    );
    const status = await fbIsnRunJob(
      FB_MS43_SGBD,
      'STATUS_SYNC_MODE',
      '',
      note
    );
    const done = sync.JOB_STATUS === 'OKAY';
    flashLog.outcome(done ? 'ok' : 'failed');
    const text = status.STATUS_SYNC_MODE_TEXT || sync.STEUERN_SYNC_MODE_TEXT;
    fbSetStatus(
      `Sync EWS: ${done ? 'done' : 'the DME refused'}${text ? ` (${text})` : ''}. ${FB_ISN_AFTER_SYNC}`
    );
  } finally {
    await fbSessionStop();
  }
}

// ---- stock ----
/** Read Tune or Read Program the stock way. */
async function fbMs43StockRead() {
  const m = fbState.ms43;
  const full = m.fullBin;
  await fbSessionStart('read-dme', { vin: m.ident.vin, module: m.ident.hwRef });
  try {
    flashLog.note(fbMs43Note(`stock / ${full ? 'full' : 'tune'}`));
    const [off, len] = full
      ? [0, FB_MS43_FULL]
      : [FB_MS43_CAL, FB_MS43_CAL_LEN];
    fbSetStatus(full ? 'Reading Flash' : 'Reading parameters');
    const data = await ms43Stock.read(off, len, {
      onBytes: (n) => {
        const p = Math.floor((n * 100) / len);
        fbProgress(p);
        fbSetStatusInPlace(`${p}%`);
      },
      onTrace: (t) => flashLog.trace(t),
    });
    if (full)
      flashLog.note(
        'The DME does not give out 28 bytes of its boot block (0x3F20-0x3F27, 0x3F50-0x3F63); the file holds what it answered there'
      );
    flashLog.outcome('ok');
    fbMs43SaveRead(data, full);
    fbSetStatus(
      `Saved ${full ? 'the full flash' : 'the tune'} (${data.length} bytes)`
    );
  } catch (e) {
    flashLog.outcome('failed');
    fbSetStatus(`Read failed: ${(e && e.message) || e}`);
    throw e;
  } finally {
    await fbSessionStop();
  }
}

/**
 * Flash Tune or Flash Program the stock way, in WinKFP's order.
 * @param {boolean} full - program and calibration from a full binary
 */
async function fbMs43StockFlash(full) {
  const m = fbState.ms43;
  const title = full ? 'Flash Program' : 'Flash Tune';
  const blocked = fbMs43WriteBlocked(false);
  if (blocked) return fbMessage(blocked, title);
  if (!m.identified || !m.file) return;
  const ok = await fbMs43ConfirmFlash(
    full ? 'Flash Program (DME)' : 'Flash Tune (DME calibration)',
    full ? 'Flash a selected full binary.' : '',
    full
      ? 'The full binary carries a tune as well: the tune inside it is flashed along with the program, replacing the one on the DME.'
      : ''
  );
  if (!ok) {
    flashLog.note('Write not confirmed: nothing was sent to the car');
    fbSetStatus(FB_FLASH_CANCELLED);
    return;
  }
  let success = false;
  fbFlashingBar(true);
  await fbSessionStart(full ? 'flash-program' : 'flash-tune', {
    vin: m.ident.vin,
    module: m.ident.hwRef,
  });
  try {
    flashLog.note(fbMs43Note('stock'));
    let ref = null;
    if (!full) {
      ref = await ms43Stock.read(
        ms43Checksum.CAL_SUM_REF,
        ms43Checksum.CAL_SUM_REF_LEN
      );
      flashLog.note('Read the calibration checksum reference from the program');
    }
    const image = fbMs43Image(full, ref);
    flashLog.attach(
      full ? 'full_flash.bin' : 'tune_0x70000.bin',
      full ? image : image.subarray(FB_MS43_CAL, FB_MS43_CAL + FB_MS43_CAL_LEN)
    );
    await ms43Stock.flash(image, full ? ['program', 'cal'] : ['cal'], {
      stage: fbSetStatus,
      progress: (pct, what) => {
        fbProgress(pct);
        fbSetStatusInPlace(`${what ? `${what} ` : ''}${pct}%`);
      },
      note: (t) => flashLog.note(t),
      onTrace: (t) => flashLog.trace(t),
    });
    success = true;
    flashLog.outcome('ok');
    fbSetStatus('Flash successful');
  } catch (e) {
    flashLog.outcome('failed');
    fbSetStatus(`Flash failed: ${(e && e.message) || e}`);
    throw e;
  } finally {
    fbFlashingBar(false);
    fbProgress(0);
    try {
      if (success) await fbMs43IdentifyAgain();
    } finally {
      await fbSessionStop();
    }
  }
}

// ---- fast flasher ----
/**
 * Runs one fast flasher session with the MS45's progress line.
 * @param {string} title
 * @param {string} operation
 * @param {(link: object, ui: object) => Promise<string>} push - returns the summary
 * @param {boolean} writes
 */
async function fbMs43FastSession(title, operation, push, writes) {
  const m = fbState.ms43;
  fbFlashingBar(true);
  await fbSessionStart(operation, { vin: m.ident.vin, module: m.ident.hwRef });
  const ui = fbDmeFastUi(title);
  let claim = null;
  let link = null;
  let ok = false;
  try {
    claim = await webClaimBus(title);
    flashLog.note(fbMs43Note('fast flasher'));
    ui.active();
    ui.entry(1);
    link = ms43Fast.link(webBus, {
      onStep: (s) => ui.stage(s),
      onEnter: (share) => ui.entry(1 + 4 * Math.min(1, share)),
    });
    await link.enter(ms43FastBlob);
    ui.entry(5);
    const summary = await push(link, ui);
    ok = true;
    flashLog.outcome('ok');
    ui.stop();
    fbSetStatus(
      summary
        ? `${title}: ${summary} (${ui.elapsed()}s)`
        : `${title} successful in ${ui.elapsed()}s`
    );
  } catch (e) {
    flashLog.outcome('failed');
    ui.stop();
    fbSetStatus(
      `${title} failed after ${ui.elapsed()}s: ${fbDescribeError(e)}`
    );
    flashLog.note(`${title} failed: ${e.message}`);
  } finally {
    if (link) {
      try {
        await link.leave();
      } catch (e) {
        flashLog.note(`Leaving the fast flasher: ${e.message}`);
      }
    }
    if (claim) claim.release();
    ui.stop();
    fbFlashingBar(false);
    fbProgress(0);
    try {
      if (ok && writes) await fbMs43IdentifyAgain();
    } finally {
      await fbSessionStop();
    }
  }
}

/** Read Tune or Read Program through the fast flasher. Read only. */
async function fbMs43FastRead() {
  const m = fbState.ms43;
  const full = m.fullBin;
  if (
    !(await fbConfirm(
      `${fbMs43ReadTitle()} goes through the fast flasher: the DME restarts into it, ${full ? 'the whole 512 KB flash is' : 'the tune is'} read, and it restarts on its program. Nothing is written. Engine off.\n\nRead it?`,
      fbMs43ReadTitle()
    ))
  ) {
    flashLog.note(
      `${fbMs43ReadTitle()} not confirmed: nothing was sent to the car`
    );
    return;
  }
  await fbMs43FastSession(
    fbMs43ReadTitle(),
    'fast-read',
    async (link, ui) => {
      const [off, len] = full
        ? [0, FB_MS43_FULL]
        : [FB_MS43_CAL, FB_MS43_CAL_LEN];
      ui.stage(full ? 'Reading the flash' : 'Reading the tune');
      const data = await link.read(off, len, (n) =>
        ui.push(Math.floor((n * 100) / len))
      );
      fbMs43SaveRead(data, full);
      return full ? 'saved the full flash' : 'saved the tune';
    },
    false
  );
}

/**
 * Fast Flash Tune or Fast Flash Program.
 * @param {boolean} full
 */
async function fbMs43FastFlash(full) {
  const m = fbState.ms43;
  const title = full ? 'Fast Flash Program' : 'Fast Flash Tune';
  const blocked = fbMs43WriteBlocked(true);
  if (blocked) return fbMessage(blocked, title);
  if (!m.identified || !m.file) return;
  const lead = full
    ? 'Fast Flash Program restarts the DME into the fast flasher and rewrites the program and the calibration. The boot block is not touched.\n\n'
    : 'Fast Flash Tune restarts the DME into the fast flasher and rewrites the calibration sector.\n\n';
  if (
    !(await fbConfirm(
      lead +
        'Keep the ignition on, a charger on the battery and the cable plugged in until it has finished. ' +
        'An interrupted write leaves the DME unable to start until a flash completes.\n\n' +
        (full ? 'Write the program?' : 'Write the tune?'),
      title
    ))
  ) {
    flashLog.note(`${title} not confirmed: nothing was sent to the car`);
    return;
  }
  await fbMs43FastSession(
    title,
    full ? 'fast-flash-program' : 'fast-flash-tune',
    async (link, ui) => {
      let ref = null;
      if (!full) {
        ui.stage('Reading the checksum reference');
        ref = await link.read(
          ms43Checksum.CAL_SUM_REF,
          ms43Checksum.CAL_SUM_REF_LEN
        );
      }
      const image = fbMs43Image(full, ref);
      const start = full ? ms43Fast.PROGRAM : FB_MS43_CAL;
      const total = FB_MS43_FULL - start;
      for (let at = start; at < FB_MS43_FULL; at += ms43Fast.SECTOR) {
        ui.stage(`Writing sector 0x${at.toString(16)}`);
        await link.write(at, image.subarray(at, at + ms43Fast.SECTOR), {
          eraseFirst: true,
          onBytes: (n) => ui.push(Math.floor((90 * (at - start + n)) / total)),
        });
      }
      ui.stage('Verifying');
      await link.verify(start, image.subarray(start));
      ui.push(100);
      return '';
    },
    true
  );
}
