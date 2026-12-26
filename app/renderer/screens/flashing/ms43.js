// MS43 side of the DME in Flashing: found by Identify's DME sweep, then read
// and written the stock way (as WinKFP does) or through the fast flasher
// started in RAM, as the "Use the fast flasher" setting says.
// - Rewriting the boot block's ISN sector runs on the MS43 emulator only.
/* exported fbMs43BootWrite, fbMs43FreshState, fbMs43PanelHtml, fbMs43Wire, fbMs43Refresh, fbMs43Sweep, fbMs43EwsBlocked, fbMs43Guard, fbMs43ReadIsn, fbMs43WriteIsn, fbMs43Virginize, fbMs43SyncEws, fbMs43ReadEeprom, fbMs43BootPark, fbMs43BootRead */

/** SGBD the MS43 identifies through. */
const FB_MS43_SGBD = 'ms430ds0';
/** Group that tells which DME sits at the engine address. */
const FB_MS43_GROUP = 'd_0012';
const FB_MS43_FULL = 0x80000;
const FB_MS43_CAL = 0x70000;
const FB_MS43_CAL_LEN = 0x10000;

/** @returns {Object} A fresh MS43 state. */
function fbMs43FreshState() {
  return {
    identified: false,
    ident: { hwRef: '', swRef: '', vin: '' },
    fullBin: false,
    /** Whether this DME's fast flasher unlock is known here. */
    unlocked: false,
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
  const fast = () => fbFastFlasherWanted() && fbState.ms43.unlocked;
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
  const off = !m.identified;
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

/** Reads the DME's ISN through the measurement telegram. Read only. */
async function fbMs43ReadIsn() {
  const m = fbState.ms43;
  if (!m.identified) return;
  fbSetStatus('Reading the ISN');
  // The telegram read shows the bytes as they are; the stock read is the fallback.
  const six =
    (await ms43Stock.session(
      (io) => ms43Fast.readCells(io, ms43Ews.ISN_AT, ms43Ews.ISN_LEN),
      { onTrace: (t) => flashLog.trace(t) }
    )) ||
    (await ms43Stock.read(ms43Ews.ISN_AT, ms43Ews.ISN_LEN, {
      onTrace: (t) => flashLog.trace(t),
    }));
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
  if (fbState.running) return;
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
 * Asks the engine address which DME answers; an MS43 or MS42 opens its tools.
 * @returns {Promise<boolean>} Whether one answered.
 */
async function fbMs43Sweep() {
  if (typeof webResolveVariant !== 'function') return false;
  const sgbd = await webResolveVariant(FB_MS43_GROUP).catch(() => null);
  if (sgbd && sgbd.startsWith('ms42')) return fbMs42Found(sgbd);
  if (!sgbd || !sgbd.startsWith('ms43'))
    return (await fbMs43SweepBootBlock()) || fbMs42SweepBootBlock();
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
    await fbMs43ReadUnlocked().catch((e) =>
      fbLog(`Fast flasher not available: ${e.message}`)
    );
    await fbMs43LogAif().catch((e) => fbLog(`Coding data: ${e.message}`));
    await fbMs43LogProgramming().catch((e) =>
      fbLog(`Programming status not read: ${e.message}`)
    );
  } else if (!(await fbMs43SweepBootBlock())) {
    fbSetEcuBox('DME not identified');
    fbSetStatus(
      'No response from the DME. For one on the bench that stays silent, see Boot Mode in Settings.'
    );
  }
  fbRefreshAll();
  return true;
}

/** The first bytes of every MS43 boot block: its reset jump. */
const FB_MS43_RESET_JUMP = [0xfa, 0x00, 0x06, 0x2d];

/**
 * Finds an MS43 that answers from its boot block because its program is
 * incomplete, and offers it for Flash Program by the stock route.
 * @returns {Promise<boolean>} Whether one answered.
 */
async function fbMs43SweepBootBlock() {
  let serial;
  try {
    serial = await ms43Stock.session(async (io) => {
      if (!(await io.ask([0x00]))) return null;
      const jump = await io.read(0, FB_MS43_RESET_JUMP.length);
      if (!FB_MS43_RESET_JUMP.every((b, i) => jump[i] === b)) return null;
      return io.read(ms43Fast.SERIAL_AT, ms43Fast.SERIAL_LEN);
    });
  } catch {
    return false;
  }
  if (!serial) return false;
  const keep = fbState.ms43 || fbMs43FreshState();
  fbState.module = 'ms43';
  fbState.ms43 = {
    ...fbMs43FreshState(),
    fullBin: true,
    file: keep.file,
    fileName: keep.fileName,
    identified: true,
    unlocked: !!ms43Fast.unlockKnown(serial),
    ident: { hwRef: 'MS43', swRef: '', vin: '' },
  };
  fbSetEcuBox('MS43  ·  boot block only');
  fbSetStatus('Identified an MS43 answering from its boot block');
  fbLog(`DME serial ${String.fromCharCode(...serial)}`);
  fbLog(
    'Its program is not complete. Load a full binary and use Flash Program to restore it.'
  );
  fbRefreshAll();
  return true;
}

/** Finds this DME's fast flasher unlock, reading and keeping it when new. Reads only. */
async function fbMs43ReadUnlocked() {
  const m = fbState.ms43;
  const serial = await ms43Stock.read(ms43Fast.SERIAL_AT, ms43Fast.SERIAL_LEN);
  m.unlocked = ms43Fast.unlockKnown(serial);
  if (!m.unlocked) {
    const pair = await ms43Stock.session((io) =>
      ms43Fast.readUnlock(io, fbSetStatusInPlace)
    );
    if (pair) ms43Fast.saveUnlock(pair);
    m.unlocked = !!pair;
  }
  fbLog(
    m.unlocked
      ? 'Fast flasher: ready for this DME'
      : 'Fast flasher: this DME did not give its unlock, so the stock route is used'
  );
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
 * Why a rewrite of the boot block's ISN sector may not run here, or null.
 * @returns {?string}
 */
function fbMs43IsnWriteBlocked() {
  const device = webBus && webBus.port && webBus.port.device;
  if (device === 'ms43-emu') return null;
  return "Rewriting the DME's immobilizer data erases part of its boot block, so it is only enabled on the MS43 emulator.";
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
  const blocked = fbMs43IsnWriteBlocked();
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
  const blocked = fbMs43IsnWriteBlocked();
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
      onTrace: (t) => flashLog.trace(t),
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

/** Read EEPROM: saves the DME's serial EEPROM through the fast flasher. Read only. */
async function fbMs43ReadEeprom() {
  const m = fbState.ms43;
  if (!m.identified) return;
  if (!m.unlocked)
    return fbMessage(
      'Read EEPROM goes through the fast flasher, which is not available for this DME.',
      'Read EEPROM'
    );
  if (
    !(await fbConfirm(
      'Read EEPROM goes through the fast flasher: the DME restarts into it, its EEPROM is read, and it restarts on its program. Nothing is written. Engine off.\n\nRead it?',
      'Read EEPROM'
    ))
  ) {
    flashLog.note('Read EEPROM not confirmed: nothing was sent to the car');
    return;
  }
  await fbMs43FastSession(
    'Read EEPROM',
    'eeprom-read',
    async (link, ui) => {
      ui.stage('Reading the EEPROM');
      const size = ms43Fast.EEPROM_SIZE;
      const data = await link.readEeprom((n) =>
        ui.push(Math.floor((n * 100) / size))
      );
      const who =
        [m.ident.vin, m.ident.hwRef].filter(Boolean).join('_') || 'dme';
      const name = `${who}_EEPROM_${size >> 10}K.bin`;
      fbSaveBytes(name, data);
      return `saved ${name}`;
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
      let done = 0;
      for (const step of ms43Fast.writeOrder(start)) {
        const at = step.at;
        if (!step.write) {
          ui.stage(`Erasing sector 0x${at.toString(16)}`);
          await link.erase(at);
          continue;
        }
        ui.stage(`Writing sector 0x${at.toString(16)}`);
        const base = done;
        await link.write(at, image.subarray(at, at + ms43Fast.SECTOR), {
          eraseFirst: step.erase,
          onBytes: (n) => ui.push(Math.floor((90 * (base + n)) / total)),
        });
        done += ms43Fast.SECTOR;
      }
      ui.stage('Verifying');
      await link.verify(start, image.subarray(start));
      ui.push(100);
      return '';
    },
    true
  );
}

/** Stops a boot-mode MS43's program from starting, by one word in its end mark. */
async function fbMs43BootPark() {
  if (fbState.running) return;
  const title = 'Park in Boot Block';
  const yes = await fbConfirm(
    "This programs one word in the DME's flash: the first word of the program's end mark becomes zero. The DME then stays in its boot block at power-up until Flash Program has rewritten the program.\n\nGo on?",
    title
  );
  if (!yes || !(await fbEnsureCable())) return;
  const hex = ms43BootMode.hex;
  let claim = null;
  fbBusy(true);
  try {
    claim = await webClaimBus(title);
    const r = await ms43BootMode.park(
      webBus,
      ms43BootModeBlob,
      (text) => fbSetStatus(`${title}: ${text}`),
      () =>
        fbMessage(
          'The cable is ready.\n\n1. Switch the DME off.\n2. Hold the boot pin low.\n3. Switch the DME on and wait 5 seconds.\n4. Let go of the boot pin.\n\nThen close this message.',
          title
        )
    );
    fbLog(`End mark was ${hex(r.was)}, now ${hex(r.now)}`);
    fbSetStatus(
      r.changed
        ? `${title}: done. Switch the DME off and on without the boot pin, then Identify.`
        : `${title}: the end mark was already zeroed, nothing was written`
    );
  } catch (e) {
    fbSetStatus(`${title} failed: ${fbDescribeError(e)}`);
  } finally {
    if (claim) claim.release();
    fbBusy(false);
  }
}

/** Reads a boot-mode MS43's whole flash chip into a file. Read only. */
async function fbMs43BootRead() {
  if (fbState.running || !(await fbEnsureCable())) return;
  const title = 'Boot Mode Read';
  let claim = null;
  fbBusy(true);
  try {
    claim = await webClaimBus(title);
    const data = await ms43BootMode.readAll(
      webBus,
      ms43BootFlashBlob,
      (text) => fbSetStatus(`${title}: ${text}`),
      () =>
        fbMessage(
          'The cable is ready.\n\n1. Switch the DME off.\n2. Hold the boot pin low.\n3. Switch the DME on and wait 5 seconds.\n4. Let go of the boot pin.\n\nThen close this message.',
          title
        ),
      (done, total) => {
        fbProgress((100 * done) / total);
        if (done % 0x8000 === 0)
          fbSetStatusInPlace(
            `${title}: reading ${Math.floor((100 * done) / total)}%`
          );
      }
    );
    fbSaveBytes('ms43-boot-mode-read.bin', data);
    fbSetStatus(
      `${title}: saved ms43-boot-mode-read.bin, nothing was written.${
        ms43BootMode.leftRunning()
          ? ' The DME is still in boot mode: you can go straight on to Boot Mode Write.'
          : ''
      }`
    );
  } catch (e) {
    fbSetStatus(`${title} failed: ${fbDescribeError(e)}`);
  } finally {
    if (claim) claim.release();
    fbBusy(false);
    fbProgress(0);
  }
}

/** The steps to power a DME up in boot mode, shown once the cable is ready. */
const FB_MS43_BOOT_STEPS =
  'The cable is ready.\n\n1. Switch the DME off.\n2. Hold the boot pin low.\n3. Switch the DME on and wait 5 seconds.\n4. Let go of the boot pin.\n\nThen close this message.';

/** Writes a full 512 KB file to a boot-mode MS43 through the fast flasher. */
async function fbMs43BootWrite() {
  if (fbState.running) return;
  const title = 'Boot Mode Write';
  const file = await fbPickFile('.bin,.ori');
  if (!file) return;
  const data = await fbReadBytes(file);
  if (data.length !== FB_MS43_FULL)
    return fbMessage(
      `${file.name} is not a 512 KB full read, so nothing was sent.`,
      title
    );
  let image;
  try {
    image = ms43Checksum.fixFull(data);
  } catch (e) {
    return fbMessage(`${fbDescribeError(e)}\n\nNothing was sent.`, title);
  }
  const yes = await fbConfirm(
    `Erases and rewrites the DME's program and tune with ${file.name}, in boot mode on the bench.\n\nKeep the power on and the cable plugged in until it finishes.\n\nGo on?`,
    title
  );
  if (!yes || !(await fbEnsureCable())) return;
  let claim = null;
  fbBusy(true);
  const t0 = Date.now();
  try {
    claim = await webClaimBus(title);
    const r = await ms43BootMode.writeAll(webBus, ms43BootFlashBlob, image, {
      step: (text) => fbSetStatus(`${title}: ${text}`),
      powerOn: () => fbMessage(FB_MS43_BOOT_STEPS, title),
      onBytes: (done, total) => {
        fbProgress((100 * done) / total);
        if (done % 0x8000 < 240)
          fbSetStatusInPlace(
            `${title}: writing ${Math.floor((100 * done) / total)}%`
          );
      },
      keep: (boot) => fbSaveBytes('ms43-boot-block-before.bin', boot),
      ask: (boot) =>
        fbConfirm(
          `${
            boot.damaged
              ? "The DME's boot block is damaged."
              : "The DME's boot block is intact, and differs from the file's."
          } It was saved as ms43-boot-block-before.bin.\n\nRewriting it also replaces the DME's ISN and stored data with the file's.\n\nYes rewrites the boot block too. No writes only the program and tune.`,
          title
        ),
    });
    const secs = Math.round((Date.now() - t0) / 1000);
    if (r.bootSectors) fbLog(`${title}: rewrote the boot block`);
    if (r.bootLeft)
      fbLog(
        `${title}: the boot block differs from the file's and was left alone${
          r.bootWhy ? `: the file's cannot be written, ${r.bootWhy}` : ''
        }`
      );
    fbSetStatus(
      `${title} successful in ${secs}s. The DME is still in boot mode for another read or write. When you are done, switch it off and on without the boot pin, then Identify.`
    );
  } catch (e) {
    fbSetStatus(`${title} failed: ${fbDescribeError(e)}`);
  } finally {
    if (claim) claim.release();
    fbBusy(false);
    fbProgress(0);
  }
}
