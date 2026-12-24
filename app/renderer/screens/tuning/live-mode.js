/**
 * @file Tuning screen, live mode: sends each calibration edit to a running
 * DME with the live-tune build; Save keeps the open tables.
 *
 * - Every edit goes through tnWriteBytes, which is where live mode hooks in.
 * - Never send a byte that was neither read from the car nor typed by the user.
 * - Writes outside the calibration are program code and wait for a reflash.
 */
/* exported tnLiveBeat, tnLiveOpenItems, tnLiveBaselineKnown, tnLiveApplyStaged, tnLiveDropStaged, tnLiveItemBadge */
/* exported tnLive, tnLiveInit, tnLiveToolbarHtml, tnLivePaint, tnLiveOnWrite, tnLiveDisarm, tnLiveFillTable, tnLiveImageReplaced */
/* exported TN_LIVE_UNREAD, tnLiveUnread, tnLiveReadFirst, tnLiveReset, tnLiveWholeRead, tnLiveLayEdits, tnLiveWhileBusy, tnLiveRestarted */

/** Calibration start as an image offset. */
const TN_CAL_START = 0x40000;
const TN_CAL_LENGTH = 0x1d000;
const TN_CAL_END = TN_CAL_START + TN_CAL_LENGTH;
/** Definition auto-loaded from the shared library. */
const TN_LIVE_XDF = 'Siemens_MS451_457LO02S_1024K.xdf';
/** Never send these live: the monitor's checksum and its off switch. */
const TN_LIVE_LOCKED = [
  [0x57bf, 0x57c0],
  [0x57dc, 0x57e4],
];

/** Max reads per second a watched range may cost the DME before it is not armed. */
const TN_LIVE_WATCH_BUDGET = 1000;

/** Storage key: live mode was on, so a reload rejoins. */
const TN_LIVE_KEY = 'bmweb.tuning.live';
/** How long a reload waits for the cable before rejoining. */
const TN_LIVE_REJOIN_MS = 8000;

/**
 * Remember whether live mode is on, for the next page load.
 * @param {boolean} on
 * @returns {void}
 */
function tnLiveRemember(on) {
  try {
    if (on) localStorage.setItem(TN_LIVE_KEY, '1');
    else localStorage.removeItem(TN_LIVE_KEY);
  } catch (e) {
    /* private mode: no rejoin */
  }
}

/** Name of the blank image live mode fills from the car when no BIN is loaded. */
const TN_LIVE_IMAGE = 'ecu (live).bin';

/**
 * Whether the working image is the blank live one.
 * @returns {boolean}
 */
function tnLiveBlankImage() {
  return tuningState.fileName === TN_LIVE_IMAGE;
}

/**
 * Record the DME's stored bytes for a span as the image's originals.
 * @param {number} start - image offset
 * @param {Uint8Array} stored
 * @returns {void}
 */
function tnLiveBaseline(start, stored) {
  if (!tnLiveBlankImage() || !tuningState.orig) return;
  tuningState.orig.set(stored, start);
  const at = start - TN_CAL_START;
  tnLive.baseKnown.fill(1, at, at + stored.length);
}

/**
 * Whether an item's original bytes are known (on the blank image, once read).
 * @param {XdfItem} item
 * @returns {boolean}
 */
function tnLiveBaselineKnown(item) {
  if (!tnLiveBlankImage()) return true;
  let range;
  try {
    range = tnItemByteRange(item);
  } catch (e) {
    range = null;
  }
  if (!range) return false;
  for (
    let a = Math.max(TN_CAL_START, range.start);
    a < Math.min(TN_CAL_END, range.end);
    a++
  )
    if (!tnLive.baseKnown[a - TN_CAL_START]) return false;
  return true;
}

/** Link check interval. */
const TN_LIVE_BEAT_MS = 1000;
/** Silence after which the DME is probed. */
const TN_LIVE_QUIET_MS = 3000;
/** Probe interval while it is not answering. */
const TN_LIVE_RETRY_MS = 1500;
/** Unanswered probes in a row before the link counts as lost. */
const TN_LIVE_MISSES = 2;
/** Probe timeout. */
const TN_LIVE_PROBE_MS = 6000;

/**
 * Live mode state; `lt` exists only while armed.
 * @type {{armed:boolean, lt:LiveTune|null, busy:boolean, error:string|null,
 *   ed:TuningEditor|null, els:{bar:HTMLElement, arm:HTMLButtonElement,
 *   save:HTMLButtonElement, keep:HTMLElement, keepBox:HTMLInputElement,
 *   discard:HTMLButtonElement, open:HTMLButtonElement, rest:HTMLElement,
 *   status:HTMLElement}|null, cell:1|2}}
 */
const tnLive = {
  armed: false,
  lt: null,
  busy: false,
  error: null,
  ed: null,
  els: null,
  cell: 1,
  suppressWrite: false, // set while a write only repeats what the ECU holds
  note: '', // what the last edit could not do live
  progress: '', // current slow step on the ECU
  painted: false, // armed state the list's live dots were drawn for
  pending: new Map(), // cal offset -> range still to send
  poked: new Set(), // cal offsets of pooled values edited in place
  staged: new Map(), // cal offset -> range held until Apply
  pumping: false,
  saveAsked: false, // the DME will save open tables at key-off
  wholeRead: false, // image is a whole tune read off the ECU
  editedAt: 0,
  baseKnown: new Uint8Array(TN_CAL_LENGTH), // 1 per cal byte whose original has been read
  seen: new Uint8Array(TN_CAL_LENGTH), // 1 per cal byte read from the ECU since arming
  car: new Uint8Array(TN_CAL_LENGTH), // the seen bytes as the ECU holds them
  due: new Uint8Array(TN_CAL_LENGTH), // the same once the queued edits are sent
  turn: Promise.resolve(), // the running wire step; the next one waits for it
  steps: 0, // wire steps running or waiting
  link: 'up', // 'lost' while the DME is out of reach
  why: 'silent', // 'ignition', 'cable' or 'silent'
  probe: null, // the outstanding state read
  heardAt: 0, // last answer from the DME
  checkedAt: 0,
  misses: 0, // unanswered probes in a row
  beatTimer: null,
};

/**
 * The live-mode toolbar.
 * @returns {string}
 */
function tnLiveToolbarHtml() {
  return `
    <div class="tn-live" id="tn-live" hidden>
      <button class="btn tn-live-arm" id="tn-live-arm" title="Mirror edits onto a running DME">● LIVE</button>
      <button class="btn tn-live-discard" id="tn-live-discard" hidden title="Close every open table on the ECU and put back the values its calibration holds">Discard edits</button>
      <span class="tn-live-status" id="tn-live-status"></span>
      <button type="button" class="tn-live-open" id="tn-live-open" hidden title="Show only these in the list on the left; click again for everything"></button>
      <button type="button" class="btn tn-live-pool" id="tn-live-pool" title="Pick the single values that get RAM of their own when live tune is next installed">RAM values…</button>
      <span class="tn-live-status" id="tn-live-rest"></span>
      ${typeof tnGaugesToolbarHtml === 'function' ? tnGaugesToolbarHtml() : ''}
      <!-- the save to the ECU sits apart, at the far right -->
      <label class="tn-tool-check tn-live-keep" id="tn-live-keep" hidden title="Keep these edits: the ECU writes them into its calibration when the ignition is switched off"><input type="checkbox" id="tn-live-keep-box"> Save to ECU (on key off)</label>
    </div>`;
}

/**
 * Repaint the live toolbar from the state.
 * @returns {void}
 */
function tnLivePaint() {
  const e = tnLive.els;
  if (!e) return;
  if (tnLive.painted !== tnLive.armed) {
    tnLive.painted = tnLive.armed;
    tnLiveRefreshBadges();
  }
  e.bar.hidden = false; // also with no BIN loaded
  const lost = tnLive.armed && tnLive.link === 'lost';
  if (typeof tnGaugesSync === 'function') tnGaugesSync();
  // No loading another image or definition while live.
  for (const cls of [
    'tn-load-bin',
    'tn-read-ecu',
    'tn-load-xdf',
    'tn-browse-xdf',
    'tn-clear',
  ]) {
    const b = document.querySelector(`.${cls}`);
    if (b) b.hidden = tnLive.armed;
  }
  // Save BIN moves next to LIVE while live.
  const saveBin = document.querySelector('.tn-save');
  const clear = document.querySelector('.tn-clear');
  if (saveBin && clear) {
    if (tnLive.armed && saveBin.parentElement !== e.bar) e.arm.after(saveBin);
    else if (!tnLive.armed && saveBin.parentElement === e.bar)
      clear.before(saveBin);
  }
  e.arm.classList.toggle('on', tnLive.armed);
  e.arm.classList.toggle('lost', lost);
  e.arm.textContent = lost
    ? tnLive.why === 'ignition'
      ? '● LIVE · IGNITION OFF'
      : tnLive.why === 'cable'
        ? '● LIVE · NO CABLE'
        : '● LIVE · NO ECU'
    : tnLive.armed
      ? '● LIVE ON'
      : '○ LIVE';
  e.keep.hidden = !tnLive.armed;
  e.keepBox.checked = tnLive.saveAsked;
  e.keepBox.disabled = tnLive.busy;
  const openCount =
    tnLive.armed && tnLive.lt ? tnLive.lt.tables.length + tnLive.poked.size : 0;
  e.discard.hidden = !tnLive.armed;
  e.discard.disabled = tnLive.busy || lost || !openCount;
  // The open count doubles as a filter switch for the list.
  const counting = tnLive.armed && !lost && !tnLive.error && !tnLive.busy;
  e.open.hidden = !counting;
  e.open.classList.toggle('on', !!tuningState.liveOnly);
  e.open.textContent = `${openCount} edit${openCount === 1 ? '' : 's'} on the ECU`;
  e.rest.textContent = '';
  e.rest.className = 'tn-live-status on';
  if (lost) {
    const waiting = tnLive.pending.size;
    e.status.textContent = waiting
      ? `${waiting} edit${waiting === 1 ? '' : 's'} waiting to be sent`
      : '';
    e.status.className = 'tn-live-status err';
  } else if (tnLive.error) {
    e.status.textContent = tnLive.error;
    e.status.className = 'tn-live-status err';
  } else if (tnLive.armed) {
    const open = openCount;
    e.status.textContent = tnLive.busy
      ? tnLive.progress || 'syncing…'
      : 'armed ·';
    e.status.className = 'tn-live-status on';
    if (!tnLive.busy)
      e.rest.textContent =
        `${tuningState.liveOnly ? '(only these are listed) ' : ''}${tnLiveSaveNote(open)}${tnLive.note || ''}`.replace(
          /^ · /,
          '· '
        );
  } else {
    e.status.textContent = '';
    e.status.className = 'tn-live-status';
  }
  // Full text in the tooltip.
  e.status.title = e.status.textContent;
  e.rest.title = e.rest.textContent;
}

/**
 * Status note on what happens to open edits at key-off.
 * @param {number} open - tables open on the DME
 * @returns {string}
 */
function tnLiveSaveNote(open) {
  if (!open || !tnLive.lt) return '';
  return tnLive.saveAsked
    ? ' · will be saved when you switch the ignition off'
    : ' · not saved: lost at key-off unless you tick Save to ECU';
}

/**
 * A connecting dialog with progress text and Cancel.
 * @param {string} title
 * @returns {{say:(t:string)=>void, close:()=>void, cancelled:()=>boolean}}
 */
function tnLiveConnectingModal(title) {
  let cancelled = false;
  const { close } = openModal(
    `<div class="modal" role="dialog" aria-modal="true">
       <div class="modal-title">${title}</div>
       <div class="modal-body">
         <div class="tn-live-connecting">
           <span class="modal-spinner" aria-hidden="true"></span>
           <span class="tn-live-prog" id="tn-live-prog">reaching the ECU…</span>
         </div>
       </div>
       <div class="modal-actions">
         <button class="btn modal-cancel">Cancel</button>
       </div>
     </div>`,
    {
      onClose: () => {
        cancelled = true;
      },
    }
  );
  const prog = document.getElementById('tn-live-prog');
  const btn = document.querySelector('.modal-overlay .modal-cancel');
  if (btn)
    btn.onclick = () => {
      cancelled = true;
      close();
    };
  return {
    say: (t) => {
      if (prog) prog.textContent = t;
    },
    close,
    cancelled: () => cancelled,
  };
}

/**
 * Run a step that holds the wire, after any running one; the step sets any error.
 * Never start one from inside another and wait for it.
 * @template T
 * @param {string} progress - status text ('' for "syncing…")
 * @param {() => Promise<T>} fn
 * @param {boolean} [keepError] - leave the shown error up
 * @returns {Promise<T>}
 */
async function tnLiveWhileBusy(progress, fn, keepError = false) {
  const before = tnLive.turn;
  let end;
  tnLive.turn = new Promise((resolve) => {
    end = resolve;
  });
  tnLive.steps++;
  tnLive.busy = true;
  tnLivePaint();
  await before;
  if (!keepError) tnLive.error = null;
  tnLive.progress = progress;
  tnLivePaint();
  try {
    return await fn();
  } finally {
    tnLive.steps--;
    tnLive.busy = tnLive.steps > 0;
    tnLive.progress = '';
    end();
    tnLivePaint();
  }
}

/** Shown when an edit is refused because its values were never read. */
const TN_LIVE_UNREAD =
  'not changed: these values have not been read from the ECU yet. Enter the edit again once they show.';

/**
 * Take calibration bytes as what the ECU holds, with nothing queued.
 * @param {number} offset - calibration offset
 * @param {Uint8Array} bytes
 * @returns {void}
 */
function tnLiveHold(offset, bytes) {
  tnLive.car.set(bytes, offset);
  tnLive.due.set(bytes, offset);
  tnLive.seen.fill(1, offset, offset + bytes.length);
}

/**
 * Whether every byte of a calibration range has been read from the ECU.
 * @param {number} offset
 * @param {number} length
 * @returns {boolean}
 */
function tnLiveSeen(offset, length) {
  for (let i = offset; i < offset + length; i++)
    if (!tnLive.seen[i]) return false;
  return true;
}

/**
 * Put bytes read from the ECU into the image, keeping edits not sent yet.
 * @param {number} offset - calibration offset
 * @param {Uint8Array} bytes
 * @returns {boolean} whether image bytes changed
 */
function tnLiveTake(offset, bytes) {
  const { seen, car, due } = tnLive;
  const bin = tuningState.bin;
  let changed = false;
  for (let i = 0; i < bytes.length; i++) {
    const at = offset + i;
    const shown = TN_CAL_START + at;
    const queued = seen[at] && due[at] !== car[at];
    const edited = seen[at] && bin[shown] !== due[at];
    car[at] = bytes[i];
    seen[at] = 1;
    if (queued) continue;
    due[at] = bytes[i];
    if (edited || bin[shown] === bytes[i]) continue;
    bin[shown] = bytes[i];
    changed = true;
  }
  return changed;
}

/**
 * Put a range back to bytes read from the ECU, edits included.
 * @param {number} offset - calibration offset
 * @param {Uint8Array} bytes
 * @returns {void}
 */
function tnLiveReset(offset, bytes) {
  tnLive.seen.fill(0, offset, offset + bytes.length);
  tnLiveTake(offset, bytes);
}

/**
 * Mark the image as a whole tune read from the ECU, live edits included.
 * @returns {void}
 */
function tnLiveWholeRead() {
  tnLive.wholeRead = true;
  tnLiveHold(0, tuningState.bin.slice(TN_CAL_START, TN_CAL_END));
}

/**
 * Lay the edits running on the ECU over bytes read from its calibration.
 * @param {LiveTune} lt
 * @param {number} offset - calibration offset of the bytes
 * @param {Uint8Array} bytes - changed in place
 * @param {Map<number, Uint8Array>} pool - values with RAM of their own
 * @returns {Promise<number>} how many tables and values were laid over
 */
async function tnLiveLayEdits(lt, offset, bytes, pool) {
  const end = offset + bytes.length;
  let laid = 0;
  const lay = (at, part) => {
    let differs = false;
    for (let i = 0; i < part.length; i++) {
      const to = at + i - offset;
      if (to < 0 || to >= bytes.length || bytes[to] === part[i]) continue;
      bytes[to] = part[i];
      differs = true;
    }
    return differs;
  };
  for (const [at, value] of pool)
    if (at < end && offset < at + value.length && lay(at, value)) {
      tnLive.poked.add(at);
      laid++;
    }
  // The ECU reads the first slot covering a range, so that one goes on last.
  const open = lt.tables
    .filter((t) => t.offset < end && offset < t.offset + t.length)
    .sort((a, b) => b.slot - a.slot);
  for (const t of open) {
    lay(t.offset, await lt.readTable(t, 0, t.length));
    laid++;
  }
  return laid;
}

/**
 * Arm live mode; on failure `armed` stays false and an error is set.
 * @returns {Promise<void>}
 */
async function tnLiveArm(rejoin = false) {
  if (tnLive.busy) return;
  await tnLiveWhileBusy('', () => tnLiveConnect(rejoin));
}

/**
 * Connect for `tnLiveArm`, behind a modal.
 * @param {boolean} rejoin
 * @returns {Promise<void>}
 */
async function tnLiveConnect(rejoin) {
  const modal = tnLiveConnectingModal(
    rejoin ? 'Reconnecting to the ECU' : 'Connecting to the ECU'
  );
  try {
    if (typeof ms45LiveTuneSender !== 'function')
      throw new Error('the MS45 engine is not loaded');
    // Any answer counts as a sign of life.
    const raw = ms45LiveTuneSender();
    const send = async (data) => {
      const answer = await raw(data);
      if (answer) tnLive.heardAt = Date.now();
      return answer;
    };
    const lt = new LiveTune(send);
    modal.say('checking for the live-tune program…');
    const st = await lt.ping(); // null without the live-tune build
    if (modal.cancelled()) throw new LtError('cancelled', 'cancelled');
    if (st === null)
      throw new Error('this ECU is not running the live-tune program');

    // No definition: fetch one from the library; only warn on failure.
    if (
      !tuningState.def &&
      tnLive.ed &&
      typeof tnDownloadDefinition === 'function'
    ) {
      modal.say('loading the MS45 definition…');
      let loaded = false;
      for (const base of typeof XDF_MIRRORS !== 'undefined'
        ? XDF_MIRRORS
        : []) {
        if (modal.cancelled()) break;
        loaded = await tnDownloadDefinition(tnLive.ed, base, TN_LIVE_XDF);
        if (loaded) break;
      }
      if (!loaded && !modal.cancelled())
        tnLive.error = 'could not fetch the MS45 definition; load one by hand';
    }

    // No image: start blank and read each map when opened.
    if (!tuningState.bin) {
      const image = new Uint8Array(TN_CAL_END);
      image.fill(0xff, TN_CAL_START); // unread = erased flash
      tnAdoptImage(image, TN_LIVE_IMAGE);
      if (tnLive.ed) {
        tnShowLoadedImage(tnLive.ed);
        tnBuildCoverage();
        tnLive.ed.hex.refresh();
        if (tuningState.def) tnRenderDefs(tnLive.ed);
        tnUpdateStatus(tnLive.ed);
      }
    }

    lt.onProgress = (text) => {
      tnLive.progress = text;
      tnLivePaint();
    };
    modal.say('reading which single values are live…');
    await lt.loadSingles();
    await lt.adopt(); // tables the DME already has open
    tnLive.saveAsked = await lt.saveAsked();
    // The calibration may have been saved over: forget earlier reads.
    tnLive.baseKnown.fill(0);
    tnLive.seen.fill(0);
    if (tnLive.wholeRead) {
      const stored = tuningState.orig.slice(TN_CAL_START, TN_CAL_END);
      tnLiveHold(0, stored);
      for (const t of lt.tables)
        tnLive.seen.fill(0, t.offset, t.offset + t.length);
      for (const [at, value] of lt.pokes)
        if (value.some((v, i) => v !== stored[at + i]))
          tnLive.seen.fill(0, at, at + value.length);
    }
    tnLive.pending.clear();
    tnLive.staged.clear();
    tnLive.poked.clear();
    tnLive.lt = lt;
    tnLive.note = '';
    tnLive.armed = true;
    tnLive.link = 'up';
    tnLive.misses = 0;
    tnLive.checkedAt = Date.now();
    clearTimeout(tnLive.beatTimer);
    tnLive.beatTimer = setTimeout(tnLiveBeat, TN_LIVE_BEAT_MS);
    tnLiveRemember(true);
    tnLiveReloadOpen();
  } catch (e) {
    // Cancel or no live-tune build: stop rejoining. Other errors retry next load.
    if (
      e instanceof LtError
        ? e.code === 'cancelled' || e.code === 'absent'
        : /not running the live-tune/.test(String(e && e.message))
    )
      tnLiveRemember(false);
    tnLive.armed = false;
    tnLive.lt = null;
    tnLive.error =
      e instanceof LtError && e.code === 'cancelled'
        ? null
        : (e && e.message) || String(e);
  } finally {
    modal.close();
  }
}

/**
 * Forget what was read into, or queued from, an image that is being replaced.
 * @returns {void}
 */
function tnLiveImageReplaced() {
  tnLive.wholeRead = false;
  tnLive.seen.fill(0);
  tnLive.staged.clear();
  tnLive.pending.clear();
}

/** Shown when the edits on the ECU could not be taken off at disarm. */
const TN_LIVE_LEFT_ON =
  'LIVE is off, but the ECU did not answer: edits already sent stay on it until the ignition is switched off';

/**
 * Disarm: take every edit off the ECU and drop the link.
 * @returns {Promise<void>}
 */
async function tnLiveDisarm() {
  const lt = tnLive.lt;
  const lost = tnLive.link === 'lost';
  const had = !!lt && lt.tables.length + tnLive.poked.size > 0;
  tnLiveRemember(false);
  tnLive.staged.clear();
  tnLive.pending.clear();
  tnLive.poked.clear();
  tnLive.armed = false;
  tnLive.lt = null;
  tnLive.error = null;
  tnLive.link = 'up';
  clearTimeout(tnLive.beatTimer);
  if (tuningState.liveOnly) tnLiveShowOpenOnly(false);
  tnLivePaint();
  // Values edited in place hold no table, so ask even with none open.
  if (!lt || !(had || lt.canSpan())) return;
  if (lost) {
    if (had) tnLive.error = TN_LIVE_LEFT_ON;
    tnLivePaint();
    return;
  }
  await tnLiveWhileBusy('', async () => {
    try {
      await lt.closeAll();
    } catch (e) {
      if (had) tnLive.error = TN_LIVE_LEFT_ON;
    }
  });
}

/**
 * The calibration range of the item owning an edited byte, as DME offsets.
 * @param {number} address - image offset
 * @param {Map<XdfItem,1|2>} [cells] - cell width cache
 * @returns {{offset:number, length:number, cell:1|2}|null}
 */
function tnLiveRangeAt(address, cells) {
  if (address < TN_CAL_START || address >= TN_CAL_END) return null;
  const rec = tnOwnerRecordAt(address);
  if (!rec) return null;
  const start = Math.max(TN_CAL_START, rec.start);
  const end = Math.min(TN_CAL_END, rec.end);
  if (end <= start) return null;
  const table = rec.item.kind === 'table';
  let cell = cells && cells.get(rec.item);
  if (!cell) {
    cell = tnLiveCellWidth(rec.item);
    if (cells) cells.set(rec.item, cell);
  }
  return { offset: start - TN_CAL_START, length: end - start, cell, table };
}

/**
 * An item's cell width, so a sync never half-writes a 16-bit cell.
 * @param {XdfItem} item
 * @returns {1|2}
 */
function tnLiveCellWidth(item) {
  try {
    if (item.kind === 'table') {
      const t = window.XDF.decodeTable(
        item,
        tuningState.bin,
        tuningState.def.header
      );
      if (t && t.spec.sizeBits > 8) return 2;
    }
  } catch (e) {
    /* shown as single bytes */
  }
  return 1;
}

/**
 * The calibration ranges of the items owning a span of the image.
 * @param {number} address - image offset
 * @param {number} length
 * @returns {Array<{offset:number, length:number, cell:1|2, table:boolean}>}
 */
function tnLiveRanges(address, length) {
  const ranges = new Map();
  const cells = new Map();
  const end = Math.min(TN_CAL_END, address + length);
  for (let a = Math.max(TN_CAL_START, address); a < end; a++) {
    const r = tnLiveRangeAt(a, cells);
    if (r) ranges.set(r.offset, r);
  }
  return [...ranges.values()];
}

/**
 * Whether an edit would send values never read from the ECU.
 * @param {number} address - image offset
 * @param {number} length
 * @returns {boolean}
 */
function tnLiveUnread(address, length) {
  if (!tnLive.armed || !tnLive.lt || tnLive.suppressWrite) return false;
  return tnLiveRanges(address, length).some(
    (r) => !tnLiveSeen(r.offset, r.length)
  );
}

/**
 * Read the items owning a span from the ECU, then repaint.
 * @param {number} address - image offset
 * @param {number} length
 * @returns {Promise<void>}
 */
async function tnLiveReadFirst(address, length) {
  if (tnLive.link === 'lost') return;
  let filled = false;
  for (const r of tnLiveRanges(address, length)) {
    const start = TN_CAL_START + r.offset;
    if (tnLiveSeen(r.offset, r.length)) continue;
    if (await tnLiveFillRange({ start, end: start + r.length })) filled = true;
  }
  if (!filled || !tnLive.ed) return;
  tnTableRefreshOpen();
  tnRenderDefs(tnLive.ed);
}

/**
 * Read the open table from the ECU again and repaint it.
 * @returns {Promise<void>}
 */
async function tnLiveReloadOpen() {
  if (typeof tnOpenTable === 'undefined' || !tnOpenTable) return;
  await tnLiveFillTable(tnOpenTable.item);
  tnTableRefreshOpen();
}

/**
 * Queue a range for sending, as the image holds it now.
 * @param {{offset:number,length:number,cell:1|2}} r
 * @returns {void}
 */
function tnLiveQueue(r) {
  const start = TN_CAL_START + r.offset;
  tnLive.due.set(tuningState.bin.slice(start, start + r.length), r.offset);
  tnLive.pending.set(r.offset, r);
}

/**
 * Queue an image write for sending to the DME (fire and forget).
 * @param {number} address - image offset
 * @param {number} length
 * @returns {void}
 */
function tnLiveOnWrite(address, length) {
  if (!tnLive.armed || !tnLive.lt) return;
  if (tnLive.suppressWrite) return; // the ECU holds this already
  tnLive.editedAt = Date.now();
  // A bulk write may span several tables.
  const ranges = tnLiveRanges(address, length);
  if (!ranges.length) {
    if (address < TN_CAL_END && address + length > TN_CAL_START) {
      tnLive.error = 'edit outside any defined table is not sent live';
      tnLivePaint();
    }
    return;
  }
  let locked = false;
  for (const r of ranges) {
    if (
      TN_LIVE_LOCKED.some(
        ([lo, hi]) => r.offset < hi && r.offset + r.length > lo
      )
    ) {
      locked = true;
      continue;
    }
    if (
      typeof tnTableStages === 'function' &&
      tnTableStages(TN_CAL_START + r.offset, r.length)
    )
      tnLive.staged.set(r.offset, r); // sent on Apply
    else tnLiveQueue(r);
  }
  if (locked) {
    tnLive.error =
      'not sent: this is the safety monitor’s own checksum or its off switch, which live mode leaves alone';
    tnLivePaint();
  }
  tnLivePump();
}

/**
 * Send the edits the open table is holding.
 * @returns {void}
 */
function tnLiveApplyStaged() {
  for (const r of tnLive.staged.values()) tnLiveQueue(r);
  tnLive.staged.clear();
  tnLivePump();
}

/**
 * Drop held edits when the table closes without Apply.
 * @returns {void}
 */
function tnLiveDropStaged() {
  tnLive.staged.clear();
}

/**
 * Send pending ranges one sync at a time.
 * @returns {Promise<void>}
 */
async function tnLivePump() {
  if (tnLive.pumping) return;
  tnLive.pumping = true;
  try {
    await null; // let the rest of this edit's writes land first
    // While the link is lost, edits wait for the link check.
    while (
      tnLive.pending.size &&
      tnLive.armed &&
      tnLive.lt &&
      tnLive.link !== 'lost'
    ) {
      const batch = [...tnLive.pending.values()];
      tnLive.pending.clear();
      await tnLiveSync(batch);
    }
  } finally {
    tnLive.pumping = false;
  }
}

/**
 * Send calibration ranges in sequence; the wire is half duplex.
 * @param {Array<{offset:number,length:number,cell:1|2}>} ranges
 * @returns {Promise<void>}
 */
async function tnLiveSync(ranges) {
  await tnLiveWhileBusy('', () => tnLiveSend(ranges));
  if (tuningState.liveOnly && tnLive.ed && !tuningState.openTable)
    tnRenderDefs(tnLive.ed);
  else tnLiveRefreshBadges();
}

/**
 * Send for `tnLiveSync`, handling a DME that went quiet or restarted.
 * @param {Array<{offset:number,length:number,cell:1|2}>} ranges
 * @returns {Promise<void>}
 */
async function tnLiveSend(ranges) {
  const lt = tnLive.lt;
  if (!lt) return; // disarmed while waiting
  // No update reload while edits go to the ECU.
  const release = typeof navHoldReload === 'function' ? navHoldReload() : null;
  try {
    return await tnLiveSendHeld(lt, ranges);
  } finally {
    if (release) release();
  }
}

/**
 * Send the ranges; see tnLiveSend.
 * @param {object} lt - the live link the send started on
 * @param {Array<{offset: number, length: number}>} ranges
 * @returns {Promise<void>}
 */
async function tnLiveSendHeld(lt, ranges) {
  let unread = false;
  try {
    let moved = false;
    for (const r of ranges) {
      if (tnLive.lt !== lt) return;
      if (!tnLiveSeen(r.offset, r.length)) {
        unread = true;
        continue;
      }
      const want = tnLive.due.slice(r.offset, r.offset + r.length);
      // A pooled value is written in place, taking no slot.
      if (
        lt.canSpan() &&
        lt.pooled(r.offset, r.length) &&
        !tnLiveStale(r.offset, r.length) &&
        !lt.tables.some((t) => t.offset === r.offset && t.length === r.length)
      ) {
        if (await lt.poke(r.offset, want)) tnLive.poked.add(r.offset);
        tnLive.car.set(want, r.offset);
        continue;
      }
      const table = await lt.open(r.offset, r.length);
      try {
        await lt.sync(table, want, r.cell);
        tnLive.car.set(want, r.offset);
      } catch (e) {
        // Part of it may have been written.
        if (table.shadow && table.shadow.length === r.length)
          tnLive.car.set(table.shadow, r.offset);
        throw e;
      }
      await tnLiveReadBack(table);
      if (lt.canSpan()) {
        // Back to the stored values: free the slot.
        if (await tnLiveIsStored(r.offset, want)) await lt.closeOne(table);
      } else if (
        !r.table &&
        lt.canWatch() &&
        !lt.liveSingle(r.offset, r.length)
      ) {
        // Older builds watch only the last single value edited.
        const was = lt.watching;
        await lt.watch(table);
        if (was && was.offset !== r.offset) moved = true;
      }
    }
    if (tnLive.lt !== lt) return;
    tnLive.note = lt.canSpan()
      ? await tnLiveRewatch()
      : tnLiveOldNote(ranges, moved);
    if (unread)
      tnLive.error =
        'not sent: the rest of this table has not been read from the ECU';
  } catch (e) {
    if (tnLive.lt !== lt) return; // disarmed meanwhile: nothing to keep
    tnLive.error = (e && e.message) || String(e) || 'the live sync failed';
    if (e instanceof LtError && e.code === 'lost') {
      await tnLiveRestarted();
    } else if (e instanceof LtError && e.code === 'silent') {
      // Keep the edits until the DME answers again.
      tnLive.error = null;
      tnLive.link = 'lost';
      tnLive.why = 'silent';
      for (const r of ranges) tnLive.pending.set(r.offset, r);
    } else if (e instanceof LtError && e.code === 'absent') {
      tnLive.armed = false;
      tnLive.lt = null;
    }
  }
}

/**
 * Status note for builds without span support.
 * @param {Array<{offset:number,length:number,table:boolean}>} ranges
 * @param {boolean} moved - the breakpoint left another value
 * @returns {string}
 */
function tnLiveOldNote(ranges, moved) {
  const lt = tnLive.lt;
  const later = ranges.filter(
    (r) => !r.table && !lt.liveSingle(r.offset, r.length)
  );
  if (!later.length)
    return moved ? ' · only the last single value edited is live' : '';
  return later.length === ranges.filter((r) => !r.table).length && !lt.singles
    ? ' · single values and flags only take effect after a save'
    : ' · this value only takes effect after a save';
}

/**
 * Whether bytes match the DME's stored calibration (an edit put back).
 * @param {number} offset - calibration offset
 * @param {Uint8Array} want
 * @returns {Promise<boolean>}
 */
async function tnLiveIsStored(offset, want) {
  const orig = tuningState.orig;
  if (!orig) return false;
  for (let i = 0; i < want.length; i++) {
    if (tnLiveBlankImage() && !tnLive.baseKnown[offset + i]) return false;
    if (orig[TN_CAL_START + offset + i] !== want[i]) return false;
  }
  const cal = await tnLive.lt.readCal(offset, want.length);
  return cal.every((v, i) => v === want[i]);
}

/** The generated map of calibration readers, or null. */
function tnLiveMap() {
  return typeof liveTuneMap !== 'undefined' ? liveTuneMap : null;
}

/**
 * Whether a range overlaps any [offset, length] of a sorted, disjoint list.
 * @param {Array<number[]>} list
 * @param {number} offset
 * @param {number} length
 * @returns {boolean}
 */
function tnLiveOverlaps(list, offset, length) {
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid][0] + list[mid][1] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return lo < list.length && list[lo][0] < offset + length;
}

/** Whether unpatched code reads part of a range (live only on the breakpoint). */
function tnLiveStale(offset, length) {
  const map = tnLiveMap();
  return !!map && tnLiveOverlaps(map.stale, offset, length);
}

/**
 * Whether an open range is live only while the breakpoint covers it.
 * @param {number} offset
 * @param {number} length
 * @param {boolean} [table] - used when there is no map
 * @returns {boolean}
 */
function tnLiveNeedsWatch(offset, length, table) {
  const lt = tnLive.lt;
  const map = tnLiveMap();
  if (!map) return !table && !lt.pooled(offset, length);
  if (tnLiveOverlaps(map.stale, offset, length)) return true;
  return (
    tnLiveOverlaps(map.direct, offset, length) && !lt.pooled(offset, length)
  );
}

/**
 * Reads per second a breakpoint over [lo, hi) would catch.
 * @param {number} lo - calibration offset
 * @param {number} hi - exclusive
 * @returns {number}
 */
function tnLiveSpanCost(lo, hi) {
  const map = tnLiveMap();
  if (!map) return 0;
  const lt = tnLive.lt;
  const B = map.block;
  let cost = 0;
  for (let b = Math.floor(lo / B); b * B < hi; b++) {
    const share = (Math.min(hi, (b + 1) * B) - Math.max(lo, b * B)) / B;
    const held = lt.tables.some(
      (t) =>
        !lt.shelved(t) &&
        t.offset <= b * B &&
        (b + 1) * B <= t.offset + t.length
    );
    cost +=
      ((map.otherReads[b] || 0) + (held ? 0 : map.libReads[b] || 0)) * share;
  }
  return cost;
}

/**
 * Place the breakpoint over the open ranges that need it, within the read
 * budget, else over the last edited one.
 * @returns {Promise<string>} status note
 */
async function tnLiveRewatch() {
  const lt = tnLive.lt;
  const need = lt.tables.filter((t) => tnLiveNeedsWatch(t.offset, t.length));
  let span = null;
  if (need.length) {
    const lo = Math.min(...need.map((t) => t.offset));
    const hi = Math.max(...need.map((t) => t.offset + t.length));
    if (tnLiveSpanCost(lo, hi) <= TN_LIVE_WATCH_BUDGET) span = [lo, hi];
    else {
      const last = need.reduce((a, b) => (b.used > a.used ? b : a));
      if (
        tnLiveSpanCost(last.offset, last.offset + last.length) <=
        TN_LIVE_WATCH_BUDGET
      )
        span = [last.offset, last.offset + last.length];
    }
  }
  const w = lt.watching;
  if (!span) {
    if (w) await lt.unwatch();
  } else if (!w || w.offset !== span[0] || w.offset + w.length !== span[1])
    await lt.watchRange(span[0], span[1]);
  const waiting = need.filter((t) => !lt.watched(t.offset, t.length)).length;
  if (!waiting) return '';
  return need.length === waiting && need.length === 1
    ? ' · the program reads this too often to follow it live: it takes effect after a save'
    : ` · ${waiting} edit${waiting === 1 ? '' : 's'} take effect after a save (too much read to follow live at once)`;
}

/**
 * A definition item's live state while armed (see TN_LIVE_STATE_TEXT).
 * @param {XdfItem} item
 * @returns {'pool'|'open'|'watch'|'save'|null}
 */
function tnLiveItemState(item) {
  const lt = tnLive.lt;
  if (!tnLive.armed || !lt) return null;
  let range;
  try {
    range = tnItemByteRange(item);
  } catch (e) {
    return null;
  }
  if (!range || range.start < TN_CAL_START || range.end > TN_CAL_END)
    return null;
  const off = range.start - TN_CAL_START;
  const len = range.end - range.start;
  if (lt.canSpan() && lt.pooled(off, len) && !tnLiveStale(off, len))
    return 'pool';
  const open = lt.tables.some(
    (t) => t.offset < off + len && off < t.offset + t.length
  );
  if (!open) return null;
  if (!lt.canSpan())
    return lt.liveSingle(off, len) || item.kind === 'table' ? 'open' : 'save';
  if (!tnLiveNeedsWatch(off, len, item.kind === 'table')) return 'open';
  return lt.watched(off, len) ? 'watch' : 'save';
}

const TN_LIVE_STATE_TEXT = {
  pool: 'Live: has RAM of its own on the ECU',
  open: 'Open on the ECU: live',
  watch: 'Open on the ECU: live on the data breakpoint',
  save: 'Edited on the ECU: takes effect after a save',
};

/**
 * Update the rows' live dots in place, so an open editor stays open.
 * @returns {void}
 */
function tnLiveRefreshBadges() {
  const ed = tnLive.ed;
  const def = tuningState.def;
  if (!ed || !ed.els || !ed.els.defs || !def) return;
  const byKey = new Map(def.items.map((it) => [String(it.key), it]));
  for (const row of ed.els.defs.querySelectorAll('.tn-item[data-key]')) {
    const item = byKey.get(row.dataset.key);
    const at = row.querySelector('.tn-item-live-at');
    if (item && at) at.innerHTML = tnLiveItemBadge(item);
  }
}

/**
 * The live dot for an item's row, or ''.
 * @param {XdfItem} item
 * @returns {string}
 */
function tnLiveItemBadge(item) {
  const state = tnLiveItemState(item);
  return state
    ? `<span class="tn-item-live tn-item-live-${state}" title="${TN_LIVE_STATE_TEXT[state]}">●</span>`
    : '';
}

/**
 * The definition items open on the DME.
 * @returns {Set<XdfItem>}
 */
function tnLiveOpenItems() {
  const items = new Set();
  if (!tnLive.lt) return items;
  const own = (off) => tnLive.lt.singles && tnLive.lt.singles.pool.get(off);
  const poked = [...tnLive.poked]
    .filter(own)
    .map((offset) => ({ offset, length: own(offset).length }));
  for (const t of [...tnLive.lt.tables, ...poked])
    for (
      let a = TN_CAL_START + t.offset;
      a < TN_CAL_START + t.offset + t.length;
      a++
    ) {
      const rec = tnOwnerRecordAt(a);
      if (rec) items.add(rec.item);
    }
  return items;
}

/**
 * Filter the list to what is open on the DME, or not.
 * @param {boolean} on
 * @returns {void}
 */
function tnLiveShowOpenOnly(on) {
  tuningState.liveOnly = on;
  tnLivePaint();
  if (tnLive.ed) tnRenderDefs(tnLive.ed);
}

/**
 * Discard every unsaved live edit: close the DME's tables, withdraw the
 * save request, and restore the stored values in the editor.
 * @returns {Promise<void>}
 */
async function tnLiveDiscard() {
  const lt = tnLive.lt;
  if (!lt || tnLive.busy || !(lt.tables.length || tnLive.poked.size)) return;
  const own = (off) => lt.singles && lt.singles.pool.get(off);
  const ranges = new Map();
  for (const r of [
    ...lt.tables,
    ...[...tnLive.poked]
      .filter(own)
      .map((offset) => ({ offset, length: own(offset).length })),
    ...tnLive.pending.values(),
    ...tnLive.staged.values(),
  ])
    ranges.set(`${r.offset}:${r.length}`, r);
  const open = [...ranges.values()];
  const ok = await confirmDialog({
    title: 'Discard the live edits?',
    body: `<p>${open.length} edit${open.length === 1 ? '' : 's'} on the ECU will go back to the values its calibration holds. This cannot be undone.</p>`,
    confirmLabel: 'Discard edits',
    cancelLabel: 'Cancel',
  });
  if (!ok || tnLive.lt !== lt) return;
  await tnLiveWhileBusy('discarding…', async () => {
    try {
      tnLive.pending.clear();
      tnLive.staged.clear();
      tnLive.poked.clear();
      // Closing refills every value with RAM of its own: read them again.
      const pool = lt.singles ? lt.singles.pool : [];
      await lt.closeAll();
      for (const [at, value] of pool)
        tnLive.seen.fill(0, at, at + value.length);
      if (tnLive.saveAsked) {
        await lt.askSave(false);
        tnLive.saveAsked = false;
      }
      for (const r of open) tnLive.seen.fill(0, r.offset, r.offset + r.length);
      for (const r of open) {
        const stock = await lt.readCal(r.offset, r.length);
        tnLiveReset(r.offset, stock);
        tnLiveBaseline(TN_CAL_START + r.offset, stock);
      }
      tnLive.note = '';
    } catch (e) {
      tnLive.error = `could not discard: ${(e && e.message) || e}`;
    } finally {
      if (tuningState.liveOnly) tuningState.liveOnly = false;
    }
  });
  if (tnLive.ed) {
    if (typeof tnRecountChanges === 'function') tnRecountChanges();
    tnLive.ed.hex.refresh();
    tnRenderDefs(tnLive.ed);
    if (typeof tnTableRefreshOpen === 'function') tnTableRefreshOpen();
  }
}

/**
 * Link check: probe a quiet DME; mark it lost, back up (send waiting
 * edits), or restarted.
 * @returns {Promise<void>}
 */
async function tnLiveBeat() {
  const lt = tnLive.lt;
  if (!tnLive.armed || !lt) return;
  const again = () => {
    if (tnLive.armed && tnLive.lt === lt)
      tnLive.beatTimer = setTimeout(tnLiveBeat, TN_LIVE_BEAT_MS);
  };
  const lose = (why) => {
    if (tnLive.link === 'lost' && tnLive.why === why) return;
    tnLive.link = 'lost';
    tnLive.why = why;
    tnLivePaint();
  };

  // Report ignition off at once; edits sent while the DME shuts down are lost.
  const line = await tnLiveLine();
  if (tnLive.lt !== lt) return;
  if (line) {
    lose(line);
    again();
    return;
  }

  const now = Date.now();
  const lost = tnLive.link === 'lost';
  const due =
    now - Math.max(tnLive.heardAt, tnLive.checkedAt) >=
    (lost ? TN_LIVE_RETRY_MS : TN_LIVE_QUIET_MS);
  if (
    (due || (lost && tnLive.why !== 'silent')) &&
    !tnLive.busy &&
    !tnLive.pumping
  ) {
    tnLive.checkedAt = now;
    if (!tnLive.probe) {
      const asked = lt.readState().then(
        (state) => ({ answered: true, state }),
        () => ({ answered: false })
      );
      tnLive.probe = asked;
      asked.then(() => {
        if (tnLive.probe === asked) tnLive.probe = null;
      });
    }
    const r = await Promise.race([
      tnLive.probe,
      new Promise((resolve) =>
        setTimeout(() => resolve({ answered: false }), TN_LIVE_PROBE_MS)
      ),
    ]);
    if (tnLive.lt !== lt) return; // disarmed meanwhile
    if (!r.answered) {
      if (++tnLive.misses >= TN_LIVE_MISSES || lost) lose('silent');
    } else {
      tnLive.misses = 0;
      tnLive.link = 'up';
      // Fewer tables than we opened means it restarted.
      if (!r.state || r.state.count < lt.tables.length) await tnLiveRestarted();
      if (lost || !r.state) tnLivePaint();
      if (tnLive.pending.size) tnLivePump();
    }
  }
  again();
}

/**
 * What the cable itself reports: unplugged or ignition off.
 * @returns {Promise<'cable'|'ignition'|null>}
 */
async function tnLiveLine() {
  if (typeof webBus === 'undefined' || !webBus) return null;
  if (!webBus.connected) return 'cable';
  if (typeof webBus.readState !== 'function') return null;
  try {
    const st = await Promise.race([
      webBus.readState(),
      new Promise((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    return st && !st.derived && st.ignition === false ? 'ignition' : null;
  } catch (e) {
    return null;
  }
}

/**
 * After a DME restart, forget what was open and read so values are re-read.
 * @returns {Promise<void>}
 */
async function tnLiveRestarted() {
  if (!tnLive.lt) return;
  const had =
    tnLive.lt.tables.length +
    tnLive.poked.size +
    tnLive.pending.size +
    tnLive.staged.size;
  try {
    await tnLive.lt.resync();
    tnLive.poked.clear();
    tnLive.saveAsked = false;
    tnLive.seen.fill(0);
    tnLive.baseKnown.fill(0);
    tnLive.wholeRead = false;
    tnLive.pending.clear();
    tnLive.staged.clear();
    tnLive.error = null;
    if (had)
      tnLive.note =
        ' · the ECU restarted: edits it had not saved are gone, and values are read again when opened';
    tnLiveReloadOpen();
  } catch (e2) {
    tnLive.armed = false;
    tnLive.lt = null;
    tnLive.error = 'the ECU restarted and did not answer again';
  }
}

/**
 * Read an opened item's calibration bytes from the DME into the image, once.
 * @param {XdfItem} item
 * @returns {Promise<boolean>} whether image bytes changed
 */
async function tnLiveFillTable(item) {
  if (!tnLive.armed || !tnLive.lt || !tuningState.bin) return false;
  if (
    typeof ms45ReadMemory !== 'function' ||
    typeof tnItemByteRange !== 'function'
  )
    return false;
  const ranges = [];
  try {
    ranges.push(tnItemByteRange(item));
    // Axis values are stored separately.
    if (item.kind === 'table') {
      const h = tuningState.def.header;
      const t = window.XDF.decodeTable(item, tuningState.bin, h);
      for (const [axis, count] of t
        ? [
            [t.x, t.cols],
            [t.y, t.rows],
          ]
        : []) {
        if (!axis || !axis.embed || !axis.embed.address) continue;
        const spec = window.XDF.resolveEmbedded(
          axis.embed,
          h.baseOffset,
          h.defaults
        );
        const bytes = Math.max(1, Math.ceil(spec.sizeBits / 8));
        ranges.push({ start: spec.address, end: spec.address + count * bytes });
      }
    }
  } catch (e) {
    /* read what could be worked out */
  }
  let filled = false;
  for (const range of ranges)
    if (range && (await tnLiveFillRange(range))) filled = true;
  return filled;
}

/**
 * The open table holding a whole calibration range, if any.
 * @param {LiveTune} lt
 * @param {number} offset
 * @param {number} length
 * @returns {object|undefined}
 */
function tnLiveOpenOver(lt, offset, length) {
  return lt.tables.find(
    (t) => t.offset <= offset && offset + length <= t.offset + t.length
  );
}

/**
 * Read one calibration span from the DME into the image, unless already read.
 * @param {{start:number, end:number}} range - image offsets
 * @returns {Promise<boolean>} whether image bytes changed
 */
async function tnLiveFillRange(range) {
  if (!tnLive.armed || !tnLive.lt) return false;
  const offset = Math.max(TN_CAL_START, range.start) - TN_CAL_START;
  const length = Math.min(TN_CAL_END, range.end) - TN_CAL_START - offset;
  if (length <= 0) return false;
  if (!tnLiveOpenOver(tnLive.lt, offset, length) && tnLiveSeen(offset, length))
    return false;
  return tnLiveWhileBusy('', () => tnLiveFillRead(offset, length), true);
}

/**
 * Read for `tnLiveFillRange`.
 * @param {number} offset - calibration offset
 * @param {number} length
 * @returns {Promise<boolean>} whether image bytes changed
 */
async function tnLiveFillRead(offset, length) {
  const lt = tnLive.lt;
  if (!lt) return false;
  const start = TN_CAL_START + offset;
  // An open range's live value is in its RAM mirror, not the calibration.
  let open = tnLiveOpenOver(lt, offset, length);
  // Read a mirror only if the DME still holds the table; after a key cycle it is random RAM.
  if (open) {
    let held;
    try {
      held = await lt.inSync();
    } catch (e) {
      held = false;
    }
    if (!held) {
      await tnLiveRestarted();
      if (!tnLive.lt) return false;
      open = undefined;
    }
  }
  if (!open && tnLiveSeen(offset, length)) return false;
  const stored = async () => {
    // ROMX address equals the image offset here.
    const bytes = await ms45ReadMemory(start, start + length - 1, 'ROMX');
    if (!bytes || bytes.length !== length)
      throw new Error('the read stopped early');
    return Uint8Array.from(bytes);
  };
  try {
    let bytes;
    let base = null;
    if (open) {
      bytes = await lt.readTable(open, offset - open.offset, length);
      // On the blank image, also read the stored original.
      if (tnLiveBlankImage() && !tnLive.baseKnown[offset])
        base = await stored();
    } else {
      base = await stored();
      bytes = base.slice();
      await tnLiveLayEdits(lt, offset, bytes, lt.pokes || new Map());
    }
    if (tnLive.lt !== lt) return false;
    const replaced =
      ' · edits that were not on the ECU were replaced by the values it holds';
    if (tnLiveReplaces(offset, bytes) && !tnLive.note.includes(replaced))
      tnLive.note += replaced;
    if (base) tnLiveBaseline(start, base);
    const filled = tnLiveTake(offset, bytes);
    if (tnLive.ed) {
      if (typeof tnRecountChanges === 'function') tnRecountChanges();
      tnLive.ed.hex.refresh();
    }
    return filled;
  } catch (e) {
    tnLive.error = `could not read the map from the ECU: ${(e && e.message) || e}`;
    return false;
  }
}

/**
 * Whether reading a range for the first time replaces edits in the image.
 * @param {number} offset - calibration offset
 * @param {Uint8Array} bytes - as the ECU holds them
 * @returns {boolean}
 */
function tnLiveReplaces(offset, bytes) {
  const { bin, orig } = tuningState;
  if (!orig) return false;
  for (let i = 0; i < bytes.length; i++) {
    const at = TN_CAL_START + offset + i;
    if (
      !tnLive.seen[offset + i] &&
      bin[at] !== orig[at] &&
      bin[at] !== bytes[i]
    )
      return true;
  }
  return false;
}

/**
 * Copy an open table's mirror from the DME into the image, keeping newer edits.
 * @param {{slot:number,offset:number,length:number}} table
 * @returns {Promise<void>}
 */
async function tnLiveReadBack(table) {
  if (!tnLive.lt || !tuningState.bin) return;
  const mirror = tnLive.lt.tables.find((t) => t.slot === table.slot);
  if (!mirror) return;
  const lt = tnLive.lt;
  const bytes = await lt.readTable(mirror, 0, table.length);
  if (tnLive.lt !== lt) return;
  const changed = tnLiveTake(table.offset, bytes);
  if (tnLive.ed) {
    if (changed && typeof tnTableRefreshOpen === 'function')
      tnTableRefreshOpen();
    if (typeof tnRecountChanges === 'function') tnRecountChanges();
    tnLive.ed.hex.refresh();
    if (tuningState.openTable && typeof tnRenderDefs === 'function')
      tnRenderDefs(tnLive.ed);
  }
}

/**
 * Toggle the request for the DME to save open tables at key-off.
 * @returns {Promise<void>}
 */
async function tnLiveSave() {
  if (!tnLive.lt || tnLive.busy) return;
  await tnLiveWhileBusy('', async () => {
    try {
      await tnLive.lt.askSave(!tnLive.saveAsked);
      tnLive.saveAsked = !tnLive.saveAsked;
    } catch (e) {
      tnLive.error = (e && e.message) || String(e);
    }
  });
}

/**
 * Re-arm after a reload if live mode was on; gives up quietly without a cable.
 * @returns {Promise<void>}
 */
async function tnLiveRejoin() {
  let was;
  try {
    was = localStorage.getItem(TN_LIVE_KEY) === '1';
  } catch (e) {
    was = false;
  }
  if (!was || tnLive.armed) return;
  const ed = tnLive.ed;
  // Let the saved session load first.
  await new Promise((resolve) => setTimeout(resolve, 0));
  try {
    await (ed && ed.restored);
  } catch (e) {
    /* nothing saved */
  }
  const deadline = Date.now() + TN_LIVE_REJOIN_MS;
  while (
    typeof webBus !== 'undefined' &&
    webBus &&
    !webBus.connected &&
    Date.now() < deadline
  )
    await new Promise((resolve) => setTimeout(resolve, 250));
  if (tnLive.ed !== ed || tnLive.armed || tnLive.busy) return;
  if (typeof webBus !== 'undefined' && webBus && !webBus.connected) return; // no cable
  await tnLiveArm(true);
}

/**
 * Wire the live toolbar once the screen is built.
 * @param {TuningEditor} ed
 * @returns {void}
 */
function tnLiveInit(ed) {
  tnLive.ed = ed;
  tnLive.armed = false;
  tnLive.lt = null;
  tnLive.busy = false;
  tnLive.error = null;
  tnLive.pending.clear();
  tnLive.staged.clear();
  tnLive.poked.clear();
  tnLive.link = 'up';
  clearTimeout(tnLive.beatTimer);
  const bar = document.getElementById('tn-live');
  if (!bar) return;
  tnLive.els = {
    bar,
    arm: document.getElementById('tn-live-arm'),
    keep: document.getElementById('tn-live-keep'),
    keepBox: document.getElementById('tn-live-keep-box'),
    discard: document.getElementById('tn-live-discard'),
    open: document.getElementById('tn-live-open'),
    rest: document.getElementById('tn-live-rest'),
    status: document.getElementById('tn-live-status'),
    pool: document.getElementById('tn-live-pool'),
  };
  if (tnLive.els.pool && typeof tnLivePoolOpen === 'function')
    tnLive.els.pool.onclick = () => tnLivePoolOpen();
  tnLive.els.arm.onclick = () => (tnLive.armed ? tnLiveDisarm() : tnLiveArm());
  if (typeof tnGaugesInit === 'function') tnGaugesInit();
  tnLiveRejoin();
  tnLive.els.keepBox.onchange = () => tnLiveSave();
  tnLive.els.discard.onclick = () => tnLiveDiscard();
  tnLive.els.open.onclick = () => tnLiveShowOpenOnly(!tuningState.liveOnly);
  tnLivePaint();
}
