// Flashing/Tuning: the ISN / EWS rail page, for pairing a used DME.
// Write the car's ISN into the DME's flash, then Sync EWS. The EWS's ISN
// cannot be read over the wire, so the user supplies it. An MS43 gets
// Read, Write and Virginize (ms43.js).
/* exported fbIsnPageHtml, fbIsnShow, fbIsnAvailable */

/** Whether the rail offers the page: an identified MS45, or the dev UI. */
function fbIsnAvailable() {
  if (fbState.module === 'ms42') return !!fbState.ms42.identified;
  if (fbDevUi()) return true;
  if (fbState.module === 'ms43') return !!fbState.ms43.identified;
  const d = fbState.dme;
  return !!(fbState.module === 'dme' && d && d.identified && fbDmeIsMs45());
}

/**
 * Why the DME cannot be worked on from here, or null.
 * @param {boolean} eeprom - True for the EEPROM dump.
 */
function fbIsnWhyNot(eeprom) {
  const d = fbState.dme;
  if (fbState.module !== 'dme' || !d || !d.identified)
    return 'Identify the DME on the Flashing tab first.';
  if (!fbDmeIsMs45()) return 'The ISN tools are for the MS45 only.';
  if (typeof webBus === 'undefined' || !webBus.port || !webBus.port.setSignals)
    return 'Needs a cable that can hold the break line (Web Serial or a gateway).';
  if (eeprom && typeof eepromDump === 'undefined')
    return 'The EEPROM client (core/flash/eeprom.js) is not loaded in this build.';
  return null;
}

// ---- rail page ----
function fbIsnPageHtml() {
  return `
    <div class="fb-page fb-isn" id="fb-page-isn" hidden>
      <div class="fb-section">
        <div class="fb-code">ONE-CLICK TOOLS</div>
        <div class="fb-row">
          <button class="btn" id="fb-isnp-read" disabled title="Reads the ISN off the DME's flash. Nothing is written.">Read ISN</button>
          <button class="btn danger" id="fb-isnp-write" disabled title="Burns a new ISN into the DME's flash boot sector.">Write ISN</button>
          <button class="btn danger" id="fb-isnp-virgin" disabled title="Wipes the ISN to blank (0xFFFF). The car will not start until an ISN is written back.">Virginize</button>
          <button class="btn" id="fb-isnp-sync" disabled title="Runs the EWS start-value sync on the DME.">Sync EWS</button>
          <button class="btn" id="fb-isnp-dump" disabled title="Reads the DME's EEPROM and saves it to a file. Nothing is written.">Read EEPROM to file</button>
        </div>
        <div class="fb-faint" id="fb-isnp-reason"></div>
      </div>
    </div>`;
}

const FB_ISN_DME_SGBD = 'ms450ds0';
const FB_ISN_EWS_SGBD = 'ews3';

/** Runs one job and returns its first result set; never throws. */
async function fbIsnRunJob(sgbd, job, arg, note) {
  let set;
  try {
    const r = await webRunJob(sgbd, job, arg || '');
    set = (r && r.sets && r.sets[0]) || {};
  } catch (e) {
    set = { JOB_STATUS: 'ERROR', _err: String((e && e.message) || e) };
  }
  if (note) {
    const extra =
      set.STEUERN_SYNC_MODE_TEXT ||
      set.STATUS_SYNC_MODE_TEXT ||
      set.EWS_STATUS ||
      set.EWS_EMPFANGSSTATUS ||
      set._err ||
      '';
    const label = arg ? `${job}(${arg})` : job;
    note(
      `${label}: ${set.JOB_STATUS || '?'}${extra ? ' (' + extra + ')' : ''}`
    );
  }
  return set;
}

/** Runs INPA's "program start value" EWS sync; returns the EWS_EMPFANG set. */
async function fbIsnRunSync(note) {
  await fbIsnRunJob(
    FB_ISN_EWS_SGBD,
    'WECHSELCODE_SYNC_DME',
    '',
    note && ((s) => note('EWS · ' + s))
  );
  await fbIsnRunJob(FB_ISN_DME_SGBD, 'EWS_STARTWERT', '1', note);
  await fbIsnRunJob(FB_ISN_DME_SGBD, 'EWS_STARTWERT', '0', note);
  if (note) note('waiting 2 s for the DME/EWS exchange');
  await new Promise((r) => setTimeout(r, 1500));
  return fbIsnRunJob(FB_ISN_DME_SGBD, 'EWS_EMPFANG', '', note);
}

/** Reads the EWS lock bit; 1 right after a sync is normal. */
async function fbIsnReadLock() {
  try {
    const r = await webRunJob(FB_ISN_DME_SGBD, 'STATUS_EWS_LOCK', '');
    const set = (r && r.sets && r.sets[0]) || {};
    return typeof set.STAT_EWS_LOCK_WERT === 'number'
      ? set.STAT_EWS_LOCK_WERT
      : null;
  } catch {
    return null;
  }
}

const FB_ISN_AFTER_SYNC =
  'Switch the ignition off, wait 20 s, then start the engine (a second crank may be needed).';

// ---- ISN prompt ----
/**
 * The ISN in a full flash dump or a boot area dump.
 * @param {Uint8Array} bytes
 * @returns {number|null}
 */
function fbIsnFromDump(bytes) {
  let at = -1;
  if (bytes.length >= isnFlash.AT + isnFlash.LEN) at = isnFlash.AT;
  else if (bytes.length === 0x18000) at = isnFlash.AT - 0x8000;
  if (at < 0) return null;
  return isnFlash.fromTriple(bytes.subarray(at, at + isnFlash.LEN));
}

/**
 * Asks for an ISN, typed or from a dump; resolves null if cancelled.
 * @param {{title: string, body: string, action: string, digits?: number, fromDump?: (bytes: Uint8Array) => *, text?: (v: *) => string, dumpWhere?: string}} o
 */
function fbIsnPrompt(o) {
  const digits = o.digits || 4;
  const digitsText = digits === 4 ? 'four hex digits' : `${digits} hex digits`;
  const fromDump = o.fromDump || fbIsnFromDump;
  const text = o.text || ((v) => isnFlash.text(v));
  const toValue = o.digits ? (s) => s : (s) => parseInt(s, 16);
  return new Promise((resolve) => {
    const { overlay, close } = openModal(
      `<div class="modal danger" role="dialog" aria-modal="true">
        <div class="modal-title">${o.title}</div>
        <div class="modal-body">
          ${o.body}
          <div class="fb-row" style="align-items:stretch;margin:12px 0">
            <input class="modal-input fb-mono" id="fb-isn-value" type="text" placeholder="${'A356F9D306D3'.slice(0, digits)}" style="width:${digits + 2}em;margin-bottom:0">
            <button class="btn" id="fb-isn-from-dump" title="Reads the ISN out of a flash dump of the original DME (a full read, or its boot sector).">From a dump file…</button>
          </div>
          <div class="fb-dim fb-isn-hint">${digitsText}</div>
        </div>
        <div class="modal-actions">
          <button class="btn modal-cancel">Cancel<span class="modal-key">Esc</span></button>
          <button class="btn danger modal-confirm" disabled>${o.action}</button>
        </div>
      </div>`,
      {
        onClose: (v) =>
          resolve(typeof v === 'number' || typeof v === 'string' ? v : null),
        backdropValue: null,
      }
    );
    const input = overlay.querySelector('#fb-isn-value');
    const hint = overlay.querySelector('.fb-isn-hint');
    const confirm = overlay.querySelector('.modal-confirm');
    const parse = () =>
      new RegExp(`^[0-9A-F]{${digits}}$`).test(input.value)
        ? toValue(input.value)
        : null;
    const paint = (note) => {
      const v = parse();
      confirm.disabled = v === null;
      hint.textContent = note || (v === null ? digitsText : `ISN ${text(v)}`);
    };
    input.oninput = () => {
      // No length limit on the box itself, so a value pasted with spaces fits.
      input.value = input.value
        .replace(/[^0-9a-fA-F]/g, '')
        .toUpperCase()
        .slice(0, digits);
      paint();
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && parse() !== null) close(parse());
    };
    overlay.querySelector('#fb-isn-from-dump').onclick = async () => {
      const file = await fbPickFile('.bin,application/octet-stream');
      if (!file) return;
      const bytes = await fbReadBytes(file);
      const isn = fromDump(bytes);
      if (isn === null) {
        paint(
          `${file.name}: ${o.dumpWhere || 'no ISN triple at 0x1FB00'} (not a full flash read or a boot sector?)`
        );
        return;
      }
      input.value = o.digits ? isn : isnFlash.text(isn);
      paint(`ISN ${text(isn)} from ${file.name}`);
      input.focus();
    };
    overlay.querySelector('.modal-cancel').onclick = () => close(null);
    confirm.onclick = () => {
      const v = parse();
      if (v !== null) close(v);
    };
    setTimeout(() => input.focus(), 0);
  });
}

// ---- flows ----
/** Reads the ISN from the DME's flash. */
async function fbIsnFlashRead() {
  const why = fbIsnWhyNot(false);
  if (why) {
    await fbMessage(why, 'Read ISN');
    return;
  }
  await fbDmeFastFlash({
    title: 'Read ISN',
    operation: 'isn-read',
    what: 'read',
    noFasterLine: true,
    confirm: '',
    confirmed: true,
    note: `DME ${fbState.dme.ident.hwRef} / flash ISN read`,
    push: async (client, cb) => {
      cb.stage('Reading the ISN');
      const six = await client.read(isnFlash.AT, isnFlash.LEN);
      const isn = isnFlash.fromTriple(six);
      const hex = Array.from(six)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join(' ');
      if (isn === null) {
        fbSetStatus(`Read ISN: the triple did not vote (0x1FB00 = ${hex})`);
      } else {
        fbSetStatus(`Read ISN: ${isnFlash.text(isn)} (0x1FB00 = ${hex})`);
      }
      cb.stage('Restarting the DME');
      await client.reset();
      return {
        skipped: false,
        summary: isn === null ? 'no vote' : isnFlash.text(isn),
      };
    },
    after: async () => {},
  });
}

/**
 * Writes an ISN into the DME's boot area.
 * @returns {Promise<boolean>} Whether the DME now holds the ISN.
 */
async function fbIsnBurn(title, operation, isn) {
  let holds = false;
  await fbDmeFastFlash({
    title,
    operation,
    what: 'boot loader',
    noFasterLine: true,
    confirmed: true,
    confirm: '',
    note: `DME ${fbState.dme.ident.hwRef} / burn ISN ${isnFlash.text(isn)} at flash 0x1FB00`,
    push: async (client, cb) => {
      const r = await bl.burnIsn(client, isn, cb);
      holds = true;
      cb.stage('Restarting the DME');
      await client.reset();
      return r;
    },
    after: async () => {},
  });
  return holds;
}

/** Asks for the ISN to write; null when cancelled or blocked. */
async function fbIsnPromptWrite() {
  const why = fbIsnWhyNot(false);
  if (why) {
    await fbMessage(why, 'Write ISN');
    return null;
  }
  return fbIsnPrompt({
    title: 'Write ISN',
    action: 'Write',
    body: `<p>Burns a new ISN into the DME's flash boot sector (erase + rewrite). The program, tune and log are kept.</p>
          <p>Keep the ignition on, a charger on the battery and the cable plugged in until it has finished. A power or cable loss mid-write can leave the DME unbootable.</p>
          <p>The car starts only when this matches the EWS's ISN and the rolling code has been synced (Sync EWS).</p>`,
  });
}

/** Write ISN, asking for the value unless given. */
async function fbIsnFlashWrite(isn) {
  if (isn === undefined) {
    isn = await fbIsnPromptWrite();
  }
  if (isn === null || isn === undefined) {
    flashLog.note('Write ISN not confirmed: nothing was sent to the car');
    return;
  }
  if (await fbIsnBurn('Write ISN', 'isn-write', isn))
    fbSetStatus(`Write ISN: done, ${isnFlash.text(isn)} is on the DME`);
}

/**
 * Asks before Virginize.
 * @returns {Promise<boolean>}
 */
async function fbIsnConfirmVirginize() {
  const why = fbIsnWhyNot(false);
  if (why) {
    await fbMessage(why, 'Virginize');
    return false;
  }
  const ok = await fbConfirm(
    "Wipes the DME's ISN. The program, tune and log are kept.\n\nThe car will not start while the DME's ISN differs from the EWS's, unless the DME is EWS-deleted.\n\nKeep the ignition on, a charger connected and the cable plugged in until it finishes.\n\nVirginize the DME?",
    'Virginize'
  );
  if (!ok)
    flashLog.note('Virginize not confirmed: nothing was sent to the car');
  return ok;
}

/**
 * Blanks the DME's ISN.
 * @param {boolean} [confirmed] - Already asked.
 */
async function fbIsnFlashVirginize(confirmed = false) {
  if (!confirmed && !(await fbIsnConfirmVirginize())) return;
  await fbDmeFastFlash({
    title: 'Virginize',
    operation: 'isn-virginize',
    what: 'boot loader',
    noFasterLine: true,
    confirmed: true,
    confirm: '',
    note: `DME ${fbState.dme.ident.hwRef} / blank ISN at flash 0x1FB00`,
    push: async (client, cb) => {
      const r = await bl.virginize(client, cb);
      cb.stage('Restarting the DME');
      await client.reset();
      return r;
    },
    after: async () => {
      fbSetStatus(
        'Virginize: done, the DME ISN is blank. Write the car’s ISN back (Write ISN) before the next start.'
      );
    },
  });
}

/** Sync EWS: realigns the rolling code between the EWS and the DME. */
async function fbIsnSyncEws() {
  const why = fbIsnWhyNot(false);
  if (why) {
    await fbMessage(why, 'Sync EWS');
    return;
  }
  const ok = await fbConfirm(
    "Programs the EWS start value (the EWS realign job, then the DME/EWS exchange) -- the same as the EWS screen's \"program start value\". Key on, engine off. The DME's flash ISN must already match the EWS's.\n\nSync the EWS to the DME?",
    'Sync EWS'
  );
  if (!ok) {
    flashLog.note('Sync EWS not confirmed: nothing was sent to the car');
    return;
  }
  fbSetStatus('Sync EWS: running the start-value sync…');
  const last = await fbIsnRunSync((s) => flashLog.note('Sync EWS · ' + s));
  const lock = await fbIsnReadLock();
  fbSetStatus(
    `Sync EWS: ${last && last.JOB_STATUS === 'OKAY' ? 'done' : 'see the log'}${lock !== null ? `, EWS lock = ${lock}` : ''}. ${FB_ISN_AFTER_SYNC}`
  );
}

// ---- EEPROM dump ----
/** Reads the DME's EEPROM to a file. */
async function fbIsnDump() {
  const why = fbIsnWhyNot(true);
  if (why) {
    await fbMessage(why, 'Read EEPROM');
    return;
  }
  const d = fbState.dme;
  let img = null;
  await fbDmeFastFlash({
    title: 'Read EEPROM',
    operation: 'eeprom-read',
    what: 'read',
    noFasterLine: true,
    confirm:
      'Read EEPROM resets the DME into its fast flash bootloader, reads the EEPROM and restarts the DME. Nothing is written.\n\nRead the EEPROM?',
    note: `DME ${d.ident.hwRef} / ${fbDmeFlasherNote()} / EEPROM read`,
    push: async (client, cb) => {
      cb.stage('Reading the EEPROM');
      img = await eepromDump.dump(client, {
        progress: (n) => cb.progress(Math.floor((n * 90) / eepromDump.SIZE)),
      });
      cb.stage('Restarting the DME');
      await client.reset();
      return {
        skipped: false,
        summary: `the EEPROM read, ${img.length >> 10} KB`,
      };
    },
    after: async () => {},
  });
  if (!img) return;
  const who = [d.ident.vin, d.ident.hwRef].filter(Boolean).join('_') || 'dme';
  fbSaveBytes(`${who}_EEPROM_${img.length >> 10}K.bin`, img);
}

// ---- wiring and painting ----
/** Wires the buttons once and paints the page. */
function fbIsnShow() {
  const page = fbEls['page-isn'];
  if (!page) return;
  if (!fbIsnAvailable()) {
    fbShowPage('flashing');
    return;
  }
  if (!page.dataset.wired) {
    page.dataset.wired = '1';
    const ms43 = () => fbState.module === 'ms43';
    fbEls['isnp-read'].onclick = () =>
      fbState.module === 'ms42'
        ? fbMs42Guard('Read ISN', fbMs42ReadIsn)
        : ms43()
          ? fbMs43Guard('Read ISN', fbMs43ReadIsn)
          : fbDmeGuard('Read ISN', fbIsnFlashRead, { autoEnter: true });
    // Ask before the flasher starts.
    fbEls['isnp-write'].onclick = async () => {
      if (fbState.module === 'ms42') return fbMs42WriteIsn();
      if (ms43()) return fbMs43WriteIsn();
      const isn = await fbIsnPromptWrite();
      if (isn === null || isn === undefined) {
        flashLog.note('Write ISN not confirmed: nothing was sent to the car');
        return;
      }
      await fbDmeGuard('Write ISN', () => fbIsnFlashWrite(isn), {
        autoEnter: true,
      });
    };
    fbEls['isnp-virgin'].onclick = async () => {
      if (fbState.module === 'ms42') return fbMs42Virginize();
      if (ms43()) return fbMs43Virginize();
      if (fbState.running || !(await fbIsnConfirmVirginize())) return;
      await fbDmeGuard('Virginize', () => fbIsnFlashVirginize(true), {
        autoEnter: true,
      });
    };
    // A stock job; no fast flasher.
    fbEls['isnp-sync'].onclick = () =>
      fbState.module === 'ms42'
        ? fbMs42Guard('Sync EWS', fbMs42SyncEws)
        : ms43()
          ? fbMs43Guard('Sync EWS', fbMs43SyncEws)
          : fbDmeGuard('Sync EWS', fbIsnSyncEws);
    fbEls['isnp-dump'].onclick = () =>
      fbState.module === 'ms42'
        ? fbMs42Guard('Read EEPROM', fbMs42ReadEeprom)
        : ms43()
          ? fbMs43Guard('Read EEPROM', fbMs43ReadEeprom)
          : fbDmeGuard('Read EEPROM', fbIsnDump, { autoEnter: true });
  }
  fbIsnPaint();
}

function fbIsnPaint() {
  if (!fbEls['isnp-read']) return;
  if (fbState.module === 'ms42') {
    const off = !fbState.ms42.identified || fbState.running;
    for (const id of [
      'isnp-read',
      'isnp-write',
      'isnp-virgin',
      'isnp-sync',
      'isnp-dump',
    ])
      fbEls[id].disabled = off;
    fbEls['isnp-reason'].textContent =
      'Read, write, virginize, or sync. Read EEPROM saves the 16 KB of stored data.';
    return;
  }
  if (fbState.module === 'ms43') {
    const off = !fbState.ms43.identified || fbState.running;
    for (const id of ['isnp-read', 'isnp-write', 'isnp-virgin', 'isnp-sync'])
      fbEls[id].disabled = off;
    fbEls['isnp-dump'].disabled = off || !fbState.ms43.unlocked;
    fbEls['isnp-reason'].textContent =
      'Read, write, virginize, or sync. Read EEPROM saves the 2 KB EEPROM chip.';
    return;
  }
  const why = fbIsnWhyNot(false);
  const busy = why || fbState.running;
  for (const id of ['isnp-read', 'isnp-write', 'isnp-virgin', 'isnp-sync'])
    if (fbEls[id]) fbEls[id].disabled = !!busy;
  const whyEe = fbIsnWhyNot(true);
  if (fbEls['isnp-dump'])
    fbEls['isnp-dump'].disabled = !!(whyEe || fbState.running);
  fbEls['isnp-reason'].textContent =
    why ||
    `Read, write, virginize, or sync.${whyEe ? ' EEPROM: ' + whyEe : ''}`;
}
