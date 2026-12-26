// MS42 side of the DME in Flashing: found by Identify's DME sweep, then read
// and written the stock way (as WinKFP does) or through the fast flasher
// started in RAM, as the "Use the fast flasher" setting says.
// A tune is the 64 KB sector at 0x40000; a 32 KB file is its upper half.
/* exported fbMs42BootWrite, fbMs42FreshState, fbMs42PanelHtml, fbMs42Wire, fbMs42Refresh, fbMs42Found, fbMs42SweepBootBlock, fbMs42Guard, fbMs42ReadIsn, fbMs42WriteIsn, fbMs42Virginize, fbMs42SyncEws, fbMs42ReadEeprom, fbMs42BootPark, fbMs42BootRead */

/** SGBD the MS42 identifies through. */
const FB_MS42_SGBD = 'ms420ds0';
const FB_MS42_FULL = 0x80000;
const FB_MS42_CAL = 0x40000;
const FB_MS42_CAL_LEN = 0x10000;

/** @returns {Object} A fresh MS42 state. */
function fbMs42FreshState() {
  return {
    identified: false,
    ident: { hwRef: '', swRef: '', vin: '' },
    fullBin: false,
    /** Whether the boot block is answering although the program is complete. */
    inBootBlock: false,
    /** Whether this DME's fast flasher unlock is known here. */
    unlocked: false,
    /** The loaded file: a 64 KB tune, or the whole 512 KB flash with Full Binary. */
    file: null,
    fileName: '',
  };
}

/** @returns {string} The MS42 panel's markup. */
function fbMs42PanelHtml() {
  return `
    <div class="fb-panel" id="fb-ms42-panel" hidden>
      <button class="btn fb-wide" id="fb-ms42-read" disabled>Read Tune</button>
      <button class="btn fb-wide" id="fb-ms42-load" disabled>Load Tune</button>
      <div class="fb-mono fb-faint fb-name" id="fb-ms42-name" hidden></div>
      <button class="btn danger fb-wide" id="fb-ms42-flash-program" disabled hidden>Flash Program</button>
      <button class="btn danger fb-wide" id="fb-ms42-flash-tune" disabled>Flash Tune</button>
      <label class="fb-check"><input type="checkbox" id="fb-ms42-fullbin" disabled> Full Binary</label>
    </div>`;
}

function fbMs42Wire() {
  const fast = () => fbFastFlasherWanted() && fbState.ms42.unlocked;
  fbEls['ms42-read'].onclick = () =>
    fbMs42Guard(fbMs42ReadTitle(), () =>
      fast() ? fbMs42FastRead() : fbMs42StockRead()
    );
  fbEls['ms42-load'].onclick = () => fbMs42Load();
  fbEls['ms42-flash-tune'].onclick = () =>
    fbMs42Guard('Flash Tune', () =>
      fast() ? fbMs42FastFlash(false) : fbMs42StockFlash(false)
    );
  fbEls['ms42-flash-program'].onclick = () =>
    fbMs42Guard('Flash Program', () =>
      fast() ? fbMs42FastFlash(true) : fbMs42StockFlash(true)
    );
  fbEls['ms42-fullbin'].onchange = () => {
    const m = fbState.ms42;
    m.fullBin = fbEls['ms42-fullbin'].checked;
    m.file = null;
    m.fileName = '';
    fbProgress(0);
    fbRefreshAll();
  };
}

/** @returns {string} The read button's name: the tune, or the whole flash with Full Binary. */
function fbMs42ReadTitle() {
  return fbState.ms42 && fbState.ms42.fullBin ? 'Read Program' : 'Read Tune';
}

/** Updates the MS42 controls from the state. */
function fbMs42Refresh() {
  const m = fbState.ms42;
  if (!m || !fbEls['ms42-panel']) return;
  const full = m.fullBin;
  const off = !m.identified;
  fbEls['ms42-read'].disabled = off;
  fbEls['ms42-fullbin'].disabled = off;
  fbEls['ms42-fullbin'].checked = full;
  fbEls['ms42-load'].disabled = off;
  fbEls['ms42-load'].textContent = full ? 'Load Program' : 'Load Tune';
  fbEls['ms42-read'].textContent = fbMs42ReadTitle();
  fbEls['ms42-flash-program'].hidden = !full;
  fbEls['ms42-flash-tune'].hidden = full;
  fbEls['ms42-flash-tune'].disabled = off || !m.file || full;
  fbEls['ms42-flash-program'].disabled = off || !m.file || !full;
  fbEls['ms42-name'].hidden = !(m.file && m.fileName);
  fbEls['ms42-name'].textContent = m.fileName;
}

/** Reads the DME's ISN by the stock read. Read only. */
async function fbMs42ReadIsn() {
  if (!fbState.ms42.identified) return;
  fbSetStatus('Reading the ISN');
  const six = await ms42Stock.read(ms42Fast.ISN_AT, ms42Fast.ISN_LEN, {
    onTrace: (t) => flashLog.trace(t),
  });
  const isn = ms42Fast.isn(six);
  const two = isn.text.slice(0, 5);
  fbLog(
    `MS42 ISN at 0x${ms42Fast.ISN_AT.toString(16)}: ${isn.blank ? 'blank' : isn.consistent ? two : isn.text}`
  );
  if (isn.blank) fbSetStatus('ISN: blank. The DME is not paired to an EWS.');
  else if (!isn.consistent)
    fbSetStatus(`ISN bytes: ${isn.text}. Its stored copies do not agree.`);
  else fbSetStatus(`ISN: ${two}`);
}

/**
 * Runs an MS42 action with the cable checked and errors shown.
 * @param {string} title
 * @param {() => Promise<void>} fn
 */
async function fbMs42Guard(title, fn) {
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
 * Whether the boot block is answering for a DME whose program is complete,
 * as it does after a stock flash until the ignition is cycled.
 * @param {string} software - the software the DME identified with
 * @returns {Promise<boolean>}
 */
async function fbMs42InBootBlock(software) {
  const index = await ms42Stock.read(ms42Fast.SOFTWARE_AT, 2);
  // The running program reports its own index; the boot block reports something else.
  return !!software && String.fromCharCode(...index) !== software;
}

/**
 * Opens the MS42's tools for a DME the engine address named as one.
 * @param {string} sgbd - what the group resolved to
 * @returns {Promise<boolean>} Always true: the sweep ends here.
 */
async function fbMs42Found(sgbd) {
  const keep = fbState.ms42 || fbMs42FreshState();
  fbState.module = 'ms42';
  fbState.ms42 = {
    ...fbMs42FreshState(),
    fullBin: keep.fullBin,
    file: keep.file,
    fileName: keep.fileName,
  };
  const m = fbState.ms42;
  const info = await flashIdentify(FB_MS42_SGBD);
  m.ident = { hwRef: info.hwRef, swRef: info.swRef, vin: info.vin };
  m.identified = info.type === 'MS42';
  if (m.identified) {
    m.inBootBlock = await fbMs42InBootBlock(info.swRef).catch(() => false);
    fbSetEcuBox(
      m.inBootBlock
        ? `MS42  ·  programming mode  ·  ${info.vin || 'no VIN'}`
        : `MS42  ${info.swRef || ''}  ·  ${info.vin || 'no VIN'}`
    );
    fbSetStatus('Identified an MS42');
    fbLog(
      m.inBootBlock
        ? `MS42 identified: hardware ${info.hwRef}, in programming mode`
        : `MS42 identified: hardware ${info.hwRef}, software ${info.swRef || 'not read'}`
    );
    if (m.inBootBlock)
      fbLog(
        'The DME is still in programming mode after a flash. Switch the ignition off and on to start its program.'
      );
    await fbMs42ReadUnlocked().catch((e) =>
      fbLog(`Fast flasher not available: ${e.message}`)
    );
    await fbMs42LogAif().catch((e) => fbLog(`Coding data: ${e.message}`));
    await fbMs42LogProgramming().catch((e) =>
      fbLog(`Programming status not read: ${e.message}`)
    );
  } else if (!(await fbMs42SweepBootBlock())) {
    fbSetEcuBox('DME not identified');
    fbSetStatus(
      'No response from the DME. For one on the bench that stays silent, see Boot Mode in Settings.'
    );
  }
  fbRefreshAll();
  return true;
}

/** The first bytes of every MS42 boot block: its reset jump. */
const FB_MS42_RESET_JUMP = [0xfa, 0x00, 0x60, 0x06];

/**
 * Finds an MS42 that answers from its boot block because its program is
 * incomplete, and offers it for Flash Program by the stock route.
 * @returns {Promise<boolean>} Whether one answered.
 */
async function fbMs42SweepBootBlock() {
  let serial;
  try {
    serial = await ms42Stock.session(async (io) => {
      if (!(await io.ask([0x00]))) return null;
      const jump = await io.read(0, FB_MS42_RESET_JUMP.length);
      if (!FB_MS42_RESET_JUMP.every((b, i) => jump[i] === b)) return null;
      return io.read(ms42Fast.SERIAL_AT, ms42Fast.SERIAL_LEN);
    });
  } catch {
    return false;
  }
  if (!serial) return false;
  const keep = fbState.ms42 || fbMs42FreshState();
  fbState.module = 'ms42';
  fbState.ms42 = {
    ...fbMs42FreshState(),
    fullBin: true,
    file: keep.file,
    fileName: keep.fileName,
    identified: true,
    unlocked: !!ms42Fast.unlockKnown(serial),
    ident: { hwRef: 'MS42', swRef: '', vin: '' },
  };
  fbSetEcuBox('MS42  ·  boot block only');
  fbSetStatus('Identified an MS42 answering from its boot block');
  fbLog(`DME serial ${String.fromCharCode(...serial)}`);
  fbLog(
    'Its program is not complete. Load a full binary and use Flash Program to restore it.'
  );
  fbRefreshAll();
  return true;
}

/** Finds this DME's fast flasher unlock, reading and keeping it when new. Reads only. */
async function fbMs42ReadUnlocked() {
  const m = fbState.ms42;
  const serial = await ms42Stock.read(ms42Fast.SERIAL_AT, ms42Fast.SERIAL_LEN);
  m.unlocked = ms42Fast.unlockKnown(serial);
  if (!m.unlocked) {
    const pair = await ms42Stock.session((io) =>
      ms42Fast.readUnlock(io, fbSetStatusInPlace)
    );
    if (pair) ms42Fast.saveUnlock(pair);
    m.unlocked = !!pair;
  }
  fbLog(
    m.unlocked
      ? 'Fast flasher: ready for this DME'
      : 'Fast flasher: this DME did not give its unlock, so the stock route is used'
  );
}

/** Logs the MS42's programming record (AIF) like the MS45's. */
async function fbMs42LogAif() {
  const res = await _runJob(FB_MS42_SGBD, 'AIF_LESEN', '0');
  const f = (k) => String(_resultField(res, k) ?? '').trim();
  if (f('JOB_STATUS') && f('JOB_STATUS') !== 'OKAY')
    throw new Error(`AIF_LESEN: ${f('JOB_STATUS')}`);
  const aif = {};
  // the MS42's field names, as the shared log reads them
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
  fbState.ms42.aif = aif;
  fbDmeLogAif(aif);
  const times = parseInt(f('AIF_ANZAHL_PROG'), 10);
  if (Number.isFinite(times)) fbLog(`    programmed ${times} times`);
}

/** Reads the end marks the DME writes after a complete program and calibration. */
async function fbMs42LogProgramming() {
  const done = {};
  for (const [name, at] of [
    ['program', ms42Fast.PROGRAM_MARK],
    ['calibration', ms42Fast.CAL_MARK],
  ]) {
    const got = await ms42Stock.read(at, 4, {
      onTrace: (t) => flashLog.trace(t),
    });
    done[name] = ms42Fast.MARKS[at].every((b, i) => got[i] === b);
  }
  const missing = Object.keys(done).filter((k) => !done[k]);
  const text = missing.length
    ? `${missing.join(' and ')} not complete (no end mark)`
    : 'program and calibration complete';
  fbState.ms42.programmingStatus = text;
  fbSetStatus(`Programming status: ${text}`);
}

/** Identifies again after a write, keeping the status line. */
async function fbMs42IdentifyAgain() {
  const status = fbEls.status ? fbEls.status.textContent : '';
  try {
    await fbMs43Sweep();
  } catch (e) {
    fbLog(`Identify after the flash: ${e.message}`);
  }
  if (status) fbSetStatus(status);
}

/** Session-log line naming the car and the file. */
function fbMs42Note(route) {
  const m = fbState.ms42;
  return `DME MS42 ${m.ident.hwRef} / sw ${m.ident.swRef} / ${route}${m.fileName ? ` / file ${m.fileName}` : ''}`;
}

/** Saves a read under the usual <VIN>_<hw> names. */
function fbMs42SaveRead(data, full) {
  const m = fbState.ms42;
  fbSaveBytes(
    `${m.ident.vin}_${m.ident.hwRef}${full ? '_Full' : ''}.bin`,
    data
  );
}

/** Loads a 64 KB tune, or a 512 KB full binary with Full Binary ticked. */
async function fbMs42Load() {
  const m = fbState.ms42;
  fbProgress(0);
  const file = await fbPickFile('.bin,.ori');
  if (!file) return;
  let data = await fbReadBytes(file);
  if (!m.fullBin && data.length === ms42Fast.CAL_LEN) {
    const sector = new Uint8Array(FB_MS42_CAL_LEN).fill(0xff);
    sector.set(data, FB_MS42_CAL_LEN - data.length);
    data = sector;
  }
  const want = m.fullBin ? FB_MS42_FULL : FB_MS42_CAL_LEN;
  if (data.length !== want) {
    fbSetStatus(
      m.fullBin ? 'Invalid full binary length' : 'Invalid tune file length'
    );
    if (!m.fullBin && data.length === FB_MS42_FULL)
      await fbMessage(
        `${file.name} is a full binary. Tick Full Binary to load it.`,
        'Load Tune'
      );
    else if (m.fullBin && data.length === FB_MS42_CAL_LEN)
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
 * @param {?Uint8Array} ref - the program's pointers into the calibration
 * @returns {Uint8Array}
 */
function fbMs42Image(full, ref) {
  const m = fbState.ms42;
  let image;
  if (full) {
    image = ms42Checksum.fixFull(m.file);
    if (!ms42Fast.hasMark(image, ms42Fast.PROGRAM_MARK))
      throw new Error(
        `${m.fileName} has no program start mark, so the DME would not start with it. Nothing was sent to the car.`
      );
  } else {
    image = new Uint8Array(FB_MS42_FULL).fill(0xff);
    image.set(ms42Checksum.fixCal(m.file, ref), FB_MS42_CAL);
  }
  if (!ms42Fast.hasMark(image, ms42Fast.CAL_MARK))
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
function fbMs42ConfirmFlash(label, lead, note) {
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
/** @returns {?string} The ISN in a full read or a boot block dump, as 4 hex digits. */
function fbMs42IsnFromDump(bytes) {
  const at = ms42Fast.ISN_AT;
  if (bytes.length < at + ms42Fast.ISN_LEN) return null;
  const isn = ms42Fast.isn(bytes.subarray(at, at + ms42Fast.ISN_LEN));
  return isn.blank || !isn.consistent
    ? null
    : isn.text.replace(/ /g, '').slice(0, 4);
}

/** @returns {Uint8Array} The stored bytes for an ISN given as 4 hex digits. */
function fbMs42IsnBytes(digits) {
  return ms42Fast.isnStored(
    parseInt(digits.slice(0, 2), 16),
    parseInt(digits.slice(2), 16)
  );
}

/**
 * Rewrites the DME's immobilizer data through the fast flasher.
 * @param {string} title
 * @param {string} operation
 * @param {(sector: Uint8Array) => void} change - edits the 16 KB sector in place
 */
async function fbMs42IsnRewrite(title, operation, change) {
  await fbMs42FastSession(
    title,
    operation,
    async (link, ui) => {
      const len = ms42Fast.ISN_SECTOR_LEN;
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
      const why = ms42Fast.isnSectorBlocked(cur, next);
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
async function fbMs42WriteIsn() {
  const isn = await fbIsnPrompt({
    title: 'Write ISN',
    action: 'Write',
    digits: 4,
    fromDump: fbMs42IsnFromDump,
    text: (v) => `${v.slice(0, 2)} ${v.slice(2)}`,
    dumpWhere: 'no ISN at 0x3EDE',
    body: `<p>Writes this ISN into the DME. Keep the ignition on and the cable plugged in until it finishes.</p>`,
  });
  if (isn === null) {
    flashLog.note('Write ISN not confirmed: nothing was sent to the car');
    return;
  }
  const bytes = fbMs42IsnBytes(isn);
  await fbMs42Guard('Write ISN', () =>
    fbMs42IsnRewrite('Write ISN', 'isn-write', (sector) =>
      sector.set(bytes, ms42Fast.ISN_AT)
    )
  );
}

/** Virginize: blanks the DME's ISN. */
async function fbMs42Virginize() {
  const ok = await fbConfirm(
    "Wipes the DME's ISN through the fast flasher. The program and tune are kept.\n\nThe car will not start until the DME is paired with the EWS again, unless it is EWS-deleted.\n\nKeep the ignition on, a charger connected and the cable plugged in until it finishes.\n\nVirginize the DME?",
    'Virginize'
  );
  if (!ok) {
    flashLog.note('Virginize not confirmed: nothing was sent to the car');
    return;
  }
  const [from, to] = ms42Fast.ISN_AREA;
  await fbMs42Guard('Virginize', () =>
    fbMs42IsnRewrite('Virginize', 'isn-virginize', (sector) =>
      sector.fill(0xff, from, to)
    )
  );
}

/** Sync EWS the way BMW's MS42 screen does: EWS change code, then the DME's start value sync. */
async function fbMs42SyncEws() {
  if (!fbState.ms42.identified) return;
  const ok = await fbConfirm(
    "Syncs the EWS start value with the DME. Key on, engine off. The DME's ISN must already match the EWS's.\n\nSync the EWS to the DME?",
    'Sync EWS'
  );
  if (!ok) {
    flashLog.note('Sync EWS not confirmed: nothing was sent to the car');
    return;
  }
  await fbSessionStart('ews-sync', {
    vin: fbState.ms42.ident.vin,
    module: fbState.ms42.ident.hwRef,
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
      FB_MS42_SGBD,
      'STEUERN_SYNC_MODE',
      '0x00',
      note
    );
    const status = await fbIsnRunJob(
      FB_MS42_SGBD,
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

/** The stored-data area: the two flash sectors the MS42 uses as its EEPROM. */
const FB_MS42_EEPROM = [0x4000, 0x8000];

/** Read EEPROM: saves the stored-data area to a file by the stock read. Read only. */
async function fbMs42ReadEeprom() {
  const m = fbState.ms42;
  if (!m.identified) return;
  const [from, to] = FB_MS42_EEPROM;
  const len = to - from;
  fbSetStatus('Reading the EEPROM');
  const data = await ms42Stock.read(from, len, {
    onBytes: (n) => {
      const p = Math.floor((n * 100) / len);
      fbProgress(p);
      fbSetStatusInPlace(`Reading the EEPROM ${p}%`);
    },
    onTrace: (t) => flashLog.trace(t),
  });
  const who = [m.ident.vin, m.ident.hwRef].filter(Boolean).join('_') || 'dme';
  const name = `${who}_EEPROM_${len >> 10}K.bin`;
  fbSaveBytes(name, data);
  fbSetStatus(
    `Saved ${name}: the two flash sectors the MS42 keeps its stored data in`
  );
}

// ---- stock ----
/** Read Tune or Read Program the stock way. */
async function fbMs42StockRead() {
  const m = fbState.ms42;
  const full = m.fullBin;
  await fbSessionStart('read-dme', { vin: m.ident.vin, module: m.ident.hwRef });
  try {
    flashLog.note(fbMs42Note(`stock / ${full ? 'full' : 'tune'}`));
    const [off, len] = full
      ? [0, FB_MS42_FULL]
      : [FB_MS42_CAL, FB_MS42_CAL_LEN];
    fbSetStatus(full ? 'Reading Flash' : 'Reading parameters');
    const data = await ms42Stock.read(off, len, {
      onBytes: (n) => {
        const p = Math.floor((n * 100) / len);
        fbProgress(p);
        fbSetStatusInPlace(`${p}%`);
      },
      onTrace: (t) => flashLog.trace(t),
    });
    if (full)
      flashLog.note(
        'The stock read does not give out the boot block from 0xC000 or its bytes 0x3F01-0x3F63; the file holds FF there'
      );
    flashLog.outcome('ok');
    fbMs42SaveRead(data, full);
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
async function fbMs42StockFlash(full) {
  const m = fbState.ms42;
  if (!m.identified || !m.file) return;
  const ok = await fbMs42ConfirmFlash(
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
    flashLog.note(fbMs42Note('stock'));
    let ref = null;
    if (!full) {
      ref = await ms42Stock.read(
        ms42Checksum.CAL_REF,
        ms42Checksum.CAL_REF_LEN
      );
      flashLog.note('Read the calibration checksum reference from the program');
    }
    const image = fbMs42Image(full, ref);
    flashLog.attach(
      full ? 'full_flash.bin' : 'tune_0x40000.bin',
      full ? image : image.subarray(FB_MS42_CAL, FB_MS42_CAL + FB_MS42_CAL_LEN)
    );
    await ms42Stock.flash(image, full ? ['program', 'cal'] : ['cal'], {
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
    fbSetStatus(
      'Flash successful. Switch the ignition off and on to start the program.'
    );
  } catch (e) {
    flashLog.outcome('failed');
    fbSetStatus(`Flash failed: ${(e && e.message) || e}`);
    throw e;
  } finally {
    fbFlashingBar(false);
    fbProgress(0);
    try {
      if (success) await fbMs42IdentifyAgain();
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
async function fbMs42FastSession(title, operation, push, writes) {
  const m = fbState.ms42;
  fbFlashingBar(true);
  await fbSessionStart(operation, { vin: m.ident.vin, module: m.ident.hwRef });
  const ui = fbDmeFastUi(title);
  let claim = null;
  let link = null;
  let ok = false;
  try {
    claim = await webClaimBus(title);
    flashLog.note(fbMs42Note('fast flasher'));
    ui.active();
    ui.entry(1);
    link = ms42Fast.link(webBus, {
      onStep: (s) => ui.stage(s),
      onEnter: (share) => ui.entry(1 + 4 * Math.min(1, share)),
      onTrace: (t) => flashLog.trace(t),
    });
    await link.enter(ms42FastBlob);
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
      if (ok && writes) await fbMs42IdentifyAgain();
    } finally {
      await fbSessionStop();
    }
  }
}

/** Read Tune or Read Program through the fast flasher. Read only. */
async function fbMs42FastRead() {
  const m = fbState.ms42;
  const full = m.fullBin;
  if (
    !(await fbConfirm(
      `${fbMs42ReadTitle()} goes through the fast flasher: the DME restarts into it, ${full ? 'the whole 512 KB flash is' : 'the tune is'} read, and it restarts on its program. Nothing is written. Engine off.\n\nRead it?`,
      fbMs42ReadTitle()
    ))
  ) {
    flashLog.note(
      `${fbMs42ReadTitle()} not confirmed: nothing was sent to the car`
    );
    return;
  }
  await fbMs42FastSession(
    fbMs42ReadTitle(),
    'fast-read',
    async (link, ui) => {
      const [off, len] = full
        ? [0, FB_MS42_FULL]
        : [FB_MS42_CAL, FB_MS42_CAL_LEN];
      ui.stage(full ? 'Reading the flash' : 'Reading the tune');
      const data = await link.read(off, len, (n) =>
        ui.push(Math.floor((n * 100) / len))
      );
      fbMs42SaveRead(data, full);
      return full ? 'saved the full flash' : 'saved the tune';
    },
    false
  );
}

/**
 * Fast Flash Tune or Fast Flash Program.
 * @param {boolean} full
 */
async function fbMs42FastFlash(full) {
  const m = fbState.ms42;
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
  await fbMs42FastSession(
    title,
    full ? 'fast-flash-program' : 'fast-flash-tune',
    async (link, ui) => {
      let ref = null;
      if (!full) {
        ui.stage('Reading the checksum reference');
        ref = await link.read(ms42Checksum.CAL_REF, ms42Checksum.CAL_REF_LEN);
      }
      const image = fbMs42Image(full, ref);
      const start = full ? ms42Fast.PROGRAM : FB_MS42_CAL;
      const end = full ? FB_MS42_FULL : start + FB_MS42_CAL_LEN;
      const total = end - start;
      let done = 0;
      for (const step of ms42Fast.writeOrder(start)) {
        const at = step.at;
        if (!step.write) {
          ui.stage(`Erasing sector 0x${at.toString(16)}`);
          await link.erase(at);
          continue;
        }
        ui.stage(`Writing sector 0x${at.toString(16)}`);
        const base = done;
        await link.write(at, image.subarray(at, at + step.len), {
          eraseFirst: step.erase,
          onBytes: (n) => ui.push(Math.floor((90 * (base + n)) / total)),
        });
        done += step.len;
      }
      ui.stage('Verifying');
      await link.verify(start, image.subarray(start, end));
      ui.push(100);
      return '';
    },
    true
  );
}

/** Stops a boot-mode MS42's program from starting, by one word in its start mark. */
async function fbMs42BootPark() {
  if (fbState.running) return;
  const title = 'Park in Boot Block';
  const yes = await fbConfirm(
    "This programs one word in the DME's flash: the first word of the program's start mark becomes zero. The DME then stays in its boot block at power-up until Flash Program has rewritten the program.\n\nGo on?",
    title
  );
  if (!yes || !(await fbEnsureCable())) return;
  const hex = ms42BootMode.hex;
  let claim = null;
  fbBusy(true);
  try {
    claim = await webClaimBus(title);
    const r = await ms42BootMode.park(
      webBus,
      ms43BootModeBlob,
      (text) => fbSetStatus(`${title}: ${text}`),
      () =>
        fbMessage(
          'The cable is ready.\n\n1. Switch the DME off.\n2. Hold the boot pin low.\n3. Switch the DME on and wait 5 seconds.\n4. Let go of the boot pin.\n\nThen close this message.',
          title
        )
    );
    fbLog(`Start mark was ${hex(r.was)}, now ${hex(r.now)}`);
    fbSetStatus(
      r.changed
        ? `${title}: done. Switch the DME off and on without the boot pin, then Identify.`
        : `${title}: the start mark was already zeroed, nothing was written`
    );
  } catch (e) {
    fbSetStatus(`${title} failed: ${fbDescribeError(e)}`);
  } finally {
    if (claim) claim.release();
    fbBusy(false);
  }
}

/** Reads a boot-mode MS42's whole flash chip into a file. Read only. */
async function fbMs42BootRead() {
  if (fbState.running || !(await fbEnsureCable())) return;
  const title = 'Boot Mode Read';
  let claim = null;
  fbBusy(true);
  try {
    claim = await webClaimBus(title);
    const data = await ms42BootMode.readAll(
      webBus,
      ms42BootModeBlob,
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
    fbSaveBytes('ms42-boot-mode-read.bin', data);
    fbSetStatus(
      `${title}: saved ms42-boot-mode-read.bin, nothing was written.${
        ms42BootMode.leftRunning()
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
const FB_MS42_BOOT_STEPS =
  'The cable is ready.\n\n1. Switch the DME off.\n2. Hold the boot pin low.\n3. Switch the DME on and wait 5 seconds.\n4. Let go of the boot pin.\n\nThen close this message.';

/** Writes a full 512 KB file to a boot-mode MS42 through the fast flasher. */
async function fbMs42BootWrite() {
  if (fbState.running) return;
  const title = 'Boot Mode Write';
  const file = await fbPickFile('.bin,.ori');
  if (!file) return;
  const data = await fbReadBytes(file);
  if (data.length !== FB_MS42_FULL)
    return fbMessage(
      `${file.name} is not a 512 KB full read, so nothing was sent.`,
      title
    );
  let image;
  try {
    image = ms42Checksum.fixFull(data);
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
    const r = await ms42BootMode.writeAll(webBus, ms42BootModeBlob, image, {
      step: (text) => fbSetStatus(`${title}: ${text}`),
      powerOn: () => fbMessage(FB_MS42_BOOT_STEPS, title),
      onBytes: (done, total) => {
        fbProgress((100 * done) / total);
        if (done % 0x8000 < 240)
          fbSetStatusInPlace(
            `${title}: writing ${Math.floor((100 * done) / total)}%`
          );
      },
      keep: (boot) => fbSaveBytes('ms42-boot-block-before.bin', boot),
      ask: (boot) =>
        fbConfirm(
          `${
            boot.damaged
              ? "The DME's boot block is damaged."
              : "The DME's boot block is intact, and differs from the file's."
          } It was saved as ms42-boot-block-before.bin.\n\nRewriting it also replaces the DME's ISN and stored data with the file's.\n\nYes rewrites the boot block too. No writes only the program and tune.`,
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
