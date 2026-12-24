/**
 * @file Tuning screen: reads the MS45 DME's calibration and opens it in the
 * editor. Read only; live-mode edits are laid over the result.
 */
/* exported tnOpenReadTune */

/** Calibration bytes read from TN_CAL_START. */
const TN_TUNE_LENGTH = 0x1d000;

/**
 * Seconds as m:ss.
 * @param {number} seconds
 * @returns {string}
 */
function tnTuneClock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Read the calibration with the edits running on the ECU laid over it. Run it
 * through tnLiveWhileBusy, so nothing else goes out at the raised baud rate.
 * @param {(text: string) => void} say - progress text
 * @param {AbortSignal} signal
 * @returns {Promise<{cal: Uint8Array, live: number}>} the bytes, and how many edits are in them
 */
async function tnReadTune(say, signal) {
  let baud = 9600;
  let cal;
  // Always restore the baud rate.
  try {
    if (typeof ms45RaiseBaud === 'function') baud = await ms45RaiseBaud();
    const started = Date.now();
    cal = await ms45ReadMemory(
      TN_CAL_START,
      TN_CAL_START + TN_TUNE_LENGTH - 1,
      'ROMX',
      {
        abort: signal,
        onProgress: (pct) => {
          const spent = (Date.now() - started) / 1000;
          const left = pct > 0 ? (spent * (100 - pct)) / pct : 0;
          say(
            `reading the tune… ${pct}% · about ${tnTuneClock(left)} left` +
              (baud !== 9600 ? ` · ${baud} baud` : '')
          );
        },
      }
    );
  } finally {
    if (baud !== 9600 && typeof ms45DefaultBaud === 'function')
      await ms45DefaultBaud();
  }
  if (!cal.length)
    throw new Error(
      'the DME did not answer the read. Check the cable and that the ignition is on.'
    );
  if (cal.length !== TN_TUNE_LENGTH)
    throw new Error(
      `the read stopped at ${Math.round((cal.length * 100) / TN_TUNE_LENGTH)}%. Nothing was loaded.`
    );
  cal = Uint8Array.from(cal);
  let live = 0;
  if (tnLive.armed && tnLive.lt) {
    say('reading the live edits…');
    // After a restart the ECU holds no edits, and their old RAM is random.
    if (!(await tnLive.lt.inSync())) await tnLiveRestarted();
    const lt = tnLive.lt;
    if (lt) live = await tnLiveLayEdits(lt, 0, cal, await lt.readPool());
  }
  return { cal, live };
}

/**
 * Ask, read the calibration, and open it in the editor.
 * @param {TuningEditor} ed
 * @param {() => void} [onRead] - called after the tune opens
 * @returns {Promise<void>}
 */
async function tnOpenReadTune(ed, onRead) {
  const els = ed.els;
  const abort = new AbortController();
  let reading = false;
  const { overlay, close } = openModal(
    `<div class="modal" role="dialog" aria-modal="true">
       <div class="modal-title">Read tune from ECU</div>
       <div class="modal-body">
         <p>Reads the DME's calibration (${fmtBytes(TN_TUNE_LENGTH)}) and opens it here.</p>
         <div class="tn-live-connecting" id="tn-tune-progress" hidden>
           <span class="modal-spinner" aria-hidden="true"></span>
           <span class="tn-live-prog" id="tn-tune-say"></span>
         </div>
       </div>
       <div class="modal-actions">
         <button class="btn" id="tn-tune-cancel">Cancel</button>
         <button class="btn primary" id="tn-tune-go">Read tune</button>
       </div>
     </div>`,
    { backdropValue: null, onClose: () => abort.abort() }
  );
  const $ = (sel) => overlay.querySelector(sel);
  const say = (text) => {
    $('#tn-tune-progress').hidden = false;
    $('#tn-tune-say').textContent = text;
  };
  $('#tn-tune-cancel').onclick = () => {
    abort.abort();
    close();
  };
  $('#tn-tune-go').onclick = async () => {
    if (reading) return;
    reading = true;
    $('#tn-tune-go').disabled = true;
    try {
      if (typeof ms45ReadMemory !== 'function')
        throw new Error('the MS45 engine is not loaded');
      say('reaching the DME…');
      const { cal, live } = await tnLiveWhileBusy('reading the tune…', () =>
        tnReadTune(say, abort.signal)
      );
      const image = new Uint8Array(TN_CAL_START + TN_TUNE_LENGTH);
      image.set(cal, TN_CAL_START);

      if (!tuningState.def && typeof tnDownloadDefinition === 'function') {
        say('loading the MS45 definition…');
        for (const base of typeof XDF_MIRRORS !== 'undefined'
          ? XDF_MIRRORS
          : [])
          if (await tnDownloadDefinition(ed, base, TN_LIVE_XDF)) break;
      }

      tnAdoptImage(image, 'ms45-tune (from ecu).bin');
      tnLiveWholeRead();
      tnShowLoadedImage(ed);
      els.clear.disabled = false;
      tnBuildCoverage();
      tnSaveSoon();
      ed.hex.refresh();
      if (tuningState.def) tnRenderDefs(ed);
      tnUpdateStatus(ed);
      els.status.textContent =
        `read the tune from the ECU · ${fmtBytes(TN_TUNE_LENGTH)}` +
        (live ? ` · ${live} live edit${live === 1 ? '' : 's'} included` : '');
      close();
      if (typeof onRead === 'function') onRead();
    } catch (e) {
      if (abort.signal.aborted) return;
      reading = false;
      $('#tn-tune-go').disabled = false;
      $('#tn-tune-progress').hidden = true;
      const p = document.createElement('p');
      p.className = 'tn-tune-error';
      p.textContent = (e && e.message) || String(e);
      overlay.querySelectorAll('.tn-tune-error').forEach((el) => el.remove());
      $('.modal-body').appendChild(p);
    }
  };
}
