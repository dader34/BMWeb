/**
 * @file Tuning screen: session persistence across reloads, saving the
 * edited BIN, and clearing everything.
 */

/* exported tnSaveSoon, tnRestoreSession, tnClearEverything, tnSaveBin */

const TN_DOWNLOAD_URL_TTL_MS = 30000;

/**
 * The state to persist; derived state is rebuilt on restore.
 * @returns {Object}
 */
function tnSessionSnapshot() {
  return {
    fileName: tuningState.fileName,
    defName: tuningState.defName,
    bin: tuningState.bin,
    orig: tuningState.orig,
    defText: tuningState.defText,
    filter: tuningState.filter,
    coverOn: tuningState.coverOn,
    kinds: tuningState.kinds,
    openCats: tuningState.openCats,
    openTable: tuningState.openTable,
    history: tuningState.history,
    redo: tuningState.redo,
  };
}

/**
 * Whether there is anything to persist.
 * @returns {boolean}
 */
function tnHasSession() {
  if (typeof TuningStore === 'undefined') return false;
  return !!(tuningState.bin || tuningState.defText);
}

/**
 * Schedule a debounced save of the current session.
 * @returns {void}
 */
function tnSaveSoon() {
  if (!tnHasSession()) return;
  TuningStore.scheduleSave(tnSessionSnapshot);
}

/**
 * Flush a pending save when the page goes away (pagehide covers Safari/iOS).
 * @returns {void}
 */
function tnFlushSession() {
  if (!tnHasSession()) return;
  TuningStore.flushSave(tnSessionSnapshot);
}
window.addEventListener('pagehide', tnFlushSession);
window.addEventListener('beforeunload', tnFlushSession);

/**
 * Restore a previous session unless an image is already loaded.
 * @param {TuningEditor} ed
 * @returns {Promise<void>}
 */
async function tnRestoreSession(ed) {
  const els = ed.els;
  if (typeof TuningStore === 'undefined') return;
  if (tuningState.bin || tuningState.def) return;
  let rec = null;
  try {
    rec = await TuningStore.loadSession();
  } catch (e) {
    rec = null;
  }
  if (!rec || (!rec.bin && !rec.defText)) return;

  if (rec.bin) {
    tuningState.bin = rec.bin;
    tuningState.orig = rec.orig || rec.bin.slice();
    tuningState.fileName = rec.fileName || 'firmware.bin';
    tnShowLoadedImage(ed);
  }
  if (rec.defText) {
    try {
      tuningState.def = window.XDF.parseXdf(rec.defText);
      tuningState.defText = rec.defText;
      tuningState.defName = rec.defName || 'definition.xdf';
    } catch (e) {
      tuningState.def = null; // drop a definition that no longer parses
      tuningState.defText = null;
    }
  }
  tuningState.filter = rec.filter || '';
  tuningState.coverOn = rec.coverOn !== false;
  tuningState.kinds = rec.kinds && rec.kinds.length ? new Set(rec.kinds) : null;
  tuningState.openCats = rec.openCats ? new Set(rec.openCats) : null;
  tuningState.history = Array.isArray(rec.history) ? rec.history : [];
  tuningState.redo = Array.isArray(rec.redo) ? rec.redo : [];
  // The selection is not restored.
  tuningState.selectedId = null;
  tuningState.highlight = null;

  tnRecountChanges();
  tnBuildCoverage();
  if (tuningState.def) tnRenderDefs(ed);
  ed.hex.refresh();
  tnUpdateStatus(ed);

  // Reopen a table editor that was open.
  if (rec.openTable && tuningState.def && tuningState.bin) {
    const item = tuningState.def.items.find(
      (it) => it.key === rec.openTable && it.kind === 'table'
    );
    if (item) tnOpenTableModal(ed, item);
  }

  // Say the files were restored.
  const when = rec.savedAt ? new Date(rec.savedAt) : null;
  els.status.innerHTML =
    `<span class="tn-restored">restored` +
    `${when ? ' from ' + esc(when.toLocaleString()) : ''}</span>` +
    `<span class="tn-sep">·</span><span>` +
    `<button type="button" class="tn-linklike" id="tn-forget">clear</button></span>`;
  const forget = els.status.querySelector('#tn-forget');
  if (forget) forget.onclick = () => tnClearEverything(ed);
}

/**
 * Unload the session and wipe the store, asking first if there are edits.
 * @param {TuningEditor} ed
 * @returns {Promise<void>}
 */
async function tnClearEverything(ed) {
  const els = ed.els;
  const dirty = tuningState.changed > 0;
  if (dirty) {
    const ok = await confirmDialog({
      title: 'Clear the editor?',
      body:
        `<p>${tuningState.changed.toLocaleString()} byte` +
        `${tuningState.changed === 1 ? '' : 's'} changed. Clearing discards ` +
        'the loaded firmware and definition along with those edits. ' +
        'Save the BIN first if you want to keep them.</p>',
      confirmLabel: 'Clear anyway',
      cancelLabel: 'Cancel',
      danger: true,
    });
    if (!ok) return;
  }
  // Clear memory before the store so no save re-stores it.
  tnResetState();
  if (typeof tnLiveDisarm === 'function') tnLiveDisarm();

  try {
    await TuningStore.clearSession();
  } catch (e) {
    /* best-effort */
  }

  els.loadXdf.disabled = true;
  els.save.disabled = true;
  els.file.textContent = '';
  els.status.textContent = '';
  els.defs.innerHTML = '';
  els.defs.appendChild(tnDefsEmptyState());
  ed.hex.refresh();
  tnUpdateStatus(ed);
}

/**
 * Save the edited image to disk; checksums are not corrected here.
 * @param {TuningEditor} ed
 * @param {boolean} [fresh] - image was just read off the ECU
 * @returns {Promise<void>}
 */
async function tnSaveBin(ed, fresh = false) {
  const els = ed.els;
  if (!tuningState.bin) return;

  // Live: read the ECU's tune first, then come back with `fresh`.
  const liveNow = typeof tnLive !== 'undefined' && tnLive.armed;
  if (!fresh && liveNow && tnLive.staged.size + tnLive.pending.size) {
    els.status.textContent =
      'not saved: apply or undo the edits still waiting for the ECU first';
    return;
  }
  const blank = typeof tnLiveBlankImage === 'function' && tnLiveBlankImage();
  if (!fresh && (liveNow || blank) && typeof tnOpenReadTune === 'function') {
    tnOpenReadTune(ed, () => {
      if (typeof tnLiveDropStaged === 'function') tnLiveDropStaged();
      if (typeof tnTableRefreshOpen === 'function') tnTableRefreshOpen();
      tnSaveBin(ed, true);
    });
    return;
  }

  const name =
    tuningState.fileName.replace(/\.(bin|hex|ori|orig)$/i, '') + '-tuned.bin';
  try {
    const blob = new Blob([tuningState.bin], {
      type: 'application/octet-stream',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), TN_DOWNLOAD_URL_TTL_MS);
    els.status.textContent = `saved ${name}`;
  } catch (e) {
    els.status.textContent = `save failed: ${e.message}`;
  }
}
