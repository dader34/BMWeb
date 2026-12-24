/**
 * @file Tuning screen: builds the table editor dialog and manages its
 * lifetime; table-grid.js draws the grid, table-actions.js edits it.
 */

/* exported tnTableRefreshOpen, tnTableCloseOpen, tnTableStages */
/* exported tnOpenTableModal */

/**
 * @typedef {Object} TableModal
 * State of one open table dialog.
 * @property {TuningEditor} ed
 * @property {XdfTable} item
 * @property {XdfHeader} h
 * @property {DecodedTable} t - current decode
 * @property {(string|null)[]} xLabels
 * @property {(string|null)[]} yLabels
 * @property {boolean} invertible - else read-only
 * @property {number} dp
 * @property {number} fineStep - one raw LSB in engineering units
 * @property {number} coarseStep - +/- key step
 * @property {number|null|undefined} zLo - declared lower limit; display only
 * @property {number|null|undefined} zHi - declared upper limit; display only
 * @property {boolean} hasLimit
 * @property {number|null} storeLo - lowest storable value; bounds writes
 * @property {number|null} storeHi - highest storable value; bounds writes
 * @property {DecodedTable|null} baseTable - decode of the image as loaded
 * @property {HTMLDivElement} back - backdrop
 * @property {HTMLDivElement} box - dialog
 * @property {HTMLElement} gridWrap
 * @property {HTMLInputElement} heatBox
 * @property {HTMLInputElement} cmpBox
 * @property {HTMLElement} heatScale
 * @property {HTMLElement} heatLo
 * @property {HTMLElement} heatHi
 * @property {HTMLElement} selInfo
 * @property {HTMLInputElement} bulkVal
 * @property {Set<string>} sel - selected "r,c" keys
 * @property {{ r: number, c: number }|null} anchor - selection corner
 * @property {Set<string>|null} baseSel - selection kept during an additive drag
 * @property {boolean} dragging
 * @property {HTMLTextAreaElement|null} proxy - hidden clipboard/focus proxy
 * @property {EditHistory} history
 * @property {ReturnType<typeof setTimeout>|null} infoTimer
 * @property {() => void} endDrag - window mouseup handler
 * @property {() => void} close
 */

/**
 * The dialog's static markup.
 * @param {XdfTable} item
 * @param {DecodedTable} t
 * @param {TableModal} m
 * @returns {string}
 */
function tnTableModalHtml(item, t, m) {
  const ro = m.invertible ? '' : 'disabled';
  const dp = m.dp;
  // Show the storable range when it differs from the declared one.
  const fmtSpan = (lo, hi) =>
    (lo != null ? fmtNum(lo, dp) : '−∞') +
    '…' +
    (hi != null ? fmtNum(hi, dp) : '∞');
  const declared =
    m.zLo != null || m.zHi != null
      ? ' · def range ' + fmtSpan(m.zLo, m.zHi)
      : '';
  const showStore =
    (m.storeLo != null || m.storeHi != null) &&
    (m.storeLo !== m.zLo || m.storeHi !== m.zHi);
  const range =
    declared + (showStore ? ' · holds ' + fmtSpan(m.storeLo, m.storeHi) : '');
  return (
    `
      <div class="tn-modal-head">
        <div class="tn-modal-title">
          <span class="tn-item-kind tn-kind-table">TBL</span>
          <span>${esc(item.title || '(untitled)')}</span>
        </div>
        <button type="button" class="tn-modal-x" aria-label="Close">×</button>
      </div>
      ${item.description ? `<div class="tn-modal-desc">${esc(item.description)}</div>` : ''}
      <div class="tn-modal-tools">
        <label class="tn-tool-check tn-pill" title="Colour the cells by value"><input type="checkbox" class="tn-heat" checked> heat</label>
        <label class="tn-tool-check tn-pill" title="Shade cells by how far they are from the loaded file"><input type="checkbox" class="tn-cmp"> vs original</label>
        <button type="button" class="tn-pill tn-correct-toggle" title="Work out a correction for each cell from the lambda control while the cursor runs" ${ro}>correct</button>
        <span class="tn-tool-spacer"></span>
        <span class="tn-group" title="Type a value, then set the selection to it, add it, or scale by it as a percentage">
          <input type="text" class="tn-bulk-v" placeholder="value" spellcheck="false" ${ro} />
          <button type="button" class="tn-bulk" data-op="set" title="Set the selection to the value" ${ro}>set</button>
          <button type="button" class="tn-bulk" data-op="add" title="Add the value to the selection (negative subtracts)" ${ro}>+/−</button>
          <button type="button" class="tn-bulk" data-op="scale" title="Scale the selection by the value, as a percentage" ${ro}>×%</button>
        </span>
        <span class="tn-group">
          <button type="button" class="tn-op" data-op="interp-h" title="Interpolate across the selection, left to right (Shift+H)" ${ro}>interp ↔</button>
          <button type="button" class="tn-op" data-op="interp-v" title="Interpolate down the selection, top to bottom (Shift+V)" ${ro}>↕</button>
          <button type="button" class="tn-op" data-op="interp-2d" title="Interpolate both axes (Shift+I)" ${ro}>2D</button>
          <button type="button" class="tn-op" data-op="smooth" title="Smooth the selection (Shift+S)" ${ro}>smooth</button>
        </span>
        <span class="tn-group">
          <button type="button" class="tn-op" data-op="undo" title="Undo the last change (Cmd/Ctrl+Z)" ${ro}>undo</button>
          <button type="button" class="tn-op" data-op="redo" title="Redo the change you undid (Cmd/Ctrl+Shift+Z)" ${ro}>redo</button>
          <button type="button" class="tn-op" data-op="revert" title="Revert the selection to the values this file loaded with" ${ro}>revert</button>
        </span>
      </div>
      <div class="tn-correct-bar" hidden>
        <span class="tn-correct-status">off</span>
        <span class="tn-tool-spacer"></span>
        <span class="tn-correct-l">bank</span>
        <span class="tn-group tn-correct-bank">
          <button type="button" class="on" data-v="both">both</button>
          <button type="button" data-v="1">1</button>
          <button type="button" data-v="2">2</button>
        </span>
        <span class="tn-correct-l">apply</span>
        <span class="tn-group tn-correct-factor">
          <button type="button" data-v="0.25">25%</button>
          <button type="button" class="on" data-v="0.5">50%</button>
          <button type="button" data-v="1">100%</button>
        </span>
        <span class="tn-correct-l">of the mean trim</span>
        <span class="tn-group">
          <button type="button" class="tn-correct-clear">clear</button>
          <button type="button" class="tn-correct-apply">Apply</button>
        </span>
      </div>
      <div class="tn-modal-grid"></div>
      <div class="tn-modal-foot">
        <span class="tn-modal-meta">${t.rows} × ${t.cols} · MATH <code>${esc(t.z.mathEquation)}</code>` +
    `${t.z.units ? ' · ' + esc(t.z.units) : ''}` +
    range +
    `${m.invertible ? '' : ' · read-only (MATH not invertible)'}</span>
        <span class="tn-heat-scale" hidden><b class="tn-hs-lo"></b><i></i><b class="tn-hs-hi"></b></span>
        <span class="tn-sel-info">click, drag, or shift-click to select</span>
        <span class="tn-modal-keys">+/− step ${fmtNum(m.coarseStep, Math.max(dp, 2))} · [ ] fine ${fmtNum(m.fineStep, Math.max(dp, 2))} · ⇧H/⇧V/⇧I interp · ⇧S smooth · ⌘Z undo · ⇧⌘Z redo</span>
        <button type="button" class="btn tn-modal-done">Done</button>
      </div>`
  );
}

/**
 * Whether an image span belongs to the open table; live mode holds such
 * edits until Apply.
 * @param {number} start - image offset
 * @param {number} length
 * @returns {boolean}
 */
function tnTableStages(start, length) {
  const m = tnOpenTable;
  if (!m || !m.stageRanges) return false;
  return m.stageRanges.some((r) => start < r.end && start + length > r.start);
}

/**
 * Rule the rest of the pane as blank cells at the table's pitch (background only).
 * @param {TableModal} m
 * @returns {void}
 */
function tnTableBlankSheet(m) {
  if (!m.back.classList.contains('tn-docked')) return;
  const rule = () => {
    const cell = m.gridWrap.querySelector('.tn-cell');
    const table = m.gridWrap.querySelector('.tn-table');
    if (!cell || !table) return;
    const td = cell.parentElement.getBoundingClientRect();
    const tb = table.getBoundingClientRect();
    if (!td.width || !td.height) return;
    const s = m.gridWrap.style;
    s.setProperty('--sheet-w', `${td.width}px`);
    s.setProperty('--sheet-h', `${td.height}px`);
    // first data cell's origin
    s.setProperty('--sheet-x', `${td.left - tb.left}px`);
    s.setProperty('--sheet-y', `${td.top - tb.top}px`);
    m.gridWrap.classList.add('tn-sheet');
  };
  rule();
  if (typeof ResizeObserver === 'function') {
    m.sheet = new ResizeObserver(rule);
    m.sheet.observe(m.gridWrap);
  }
}

/**
 * Put a closing table's unsent live edits back to what the ECU holds, as one
 * undo step.
 * @param {TableModal} m
 * @returns {void}
 */
function tnTableDropUnsent(m) {
  if (typeof tnLive === 'undefined' || !tnLive.armed || !tnLive.staged.size)
    return;
  const ranges = [...tnLive.staged.values()];
  tnLiveDropStaged();
  tnLive.suppressWrite = true;
  m.history.begin();
  try {
    for (const r of ranges)
      m.history.write(
        TN_CAL_START + r.offset,
        tnLive.due.slice(r.offset, r.offset + r.length)
      );
  } finally {
    tnLive.suppressWrite = false;
  }
  m.history.end('dropped unsent edits');
}

/** The open table editor, if any. */
let tnOpenTable = null;

/**
 * Repaint the open table editor after an outside image change.
 * @returns {void}
 */
function tnTableRefreshOpen() {
  if (tnOpenTable) tnTableRefresh(tnOpenTable);
}

/**
 * Close the open table editor, before its image or definition is replaced.
 * @returns {void}
 */
function tnTableCloseOpen() {
  if (tnOpenTable) tnOpenTable.close();
}

/**
 * Open the table editor dialog for `item`.
 * @param {TuningEditor} ed
 * @param {XdfTable} item
 * @returns {void}
 */
function tnOpenTableModal(ed, item) {
  const h = tuningState.def.header;
  const t0 = window.XDF.decodeTable(item, tuningState.bin, h);
  if (!t0) return;
  // One table at a time.
  if (tnOpenTable) tnOpenTable.close();
  tuningState.openTable = item.key;
  tnSaveSoon();
  const invertible = window.XDF.invertLinear(t0.z.mathEquation) !== null;
  const dp = t0.z.decimalpl != null ? t0.z.decimalpl : h.defaults.sigdigits;
  const steps = tnStepSizes(t0.z, dp);
  const limits = tnEngineeringLimits(t0.z);
  const store = tnStorageLimits(t0.spec, t0.z);

  // Docks over the hex pane, else an overlay.
  const pane = document.getElementById('tn-hexpane');
  const back = document.createElement('div');
  back.className = pane ? 'tn-modal-back tn-docked' : 'tn-modal-back';
  const box = document.createElement('div');
  box.className = 'tn-modal';
  back.appendChild(box);

  /** @type {TableModal} */
  const m = {
    ed,
    item,
    h,
    t: t0,
    xLabels: tnAxisLabels(t0.x, t0.cols, h),
    yLabels: tnAxisLabels(t0.y, t0.rows, h),
    invertible,
    dp,
    fineStep: steps.fine,
    coarseStep: steps.coarse,
    zLo: limits.lo,
    zHi: limits.hi,
    hasLimit: limits.lo != null || limits.hi != null,
    storeLo: store.lo,
    storeHi: store.hi,
    baseTable: tuningState.orig
      ? window.XDF.decodeTable(item, tuningState.orig, h)
      : null,
    back,
    box,
    gridWrap: null,
    heatBox: null,
    cmpBox: null,
    heatScale: null,
    heatLo: null,
    heatHi: null,
    selInfo: null,
    bulkVal: null,
    sel: new Set(),
    anchor: null,
    baseSel: null,
    dragging: false,
    proxy: null,
    history: null,
    infoTimer: null,
    endDrag: null,
    close: null,
  };
  box.innerHTML = tnTableModalHtml(item, t0, m);
  m.gridWrap = box.querySelector('.tn-modal-grid');
  m.heatBox = box.querySelector('.tn-heat');
  m.cmpBox = box.querySelector('.tn-cmp');
  m.heatScale = box.querySelector('.tn-heat-scale');
  m.heatLo = box.querySelector('.tn-hs-lo');
  m.heatHi = box.querySelector('.tn-hs-hi');
  m.selInfo = box.querySelector('.tn-sel-info');
  m.bulkVal = box.querySelector('.tn-bulk-v');

  // The button reads "Apply" when there are changes; live, Apply sends the
  // held edits and closing without it drops them.
  const doneBtn = box.querySelector('.tn-modal-done');
  const undoAtOpen = tuningState.history.length;
  let typing = false;
  const live = () => typeof tnLive !== 'undefined' && tnLive.armed;
  const unapplied = () => live() && (tnLive.staged.size > 0 || typing);
  const labelDone = () => {
    doneBtn.textContent = live()
      ? unapplied()
        ? 'Apply'
        : 'Done'
      : typing || tuningState.history.length !== undoAtOpen
        ? 'Apply'
        : 'Done';
    doneBtn.classList.toggle('primary', unapplied());
  };
  m.labelDone = labelDone;
  m.gridWrap.addEventListener('input', () => {
    typing = true;
    labelDone();
  });
  m.gridWrap.addEventListener('focusout', () => {
    typing = false;
    setTimeout(labelDone, 0);
  });

  m.history = tnCreateEditHistory(ed, {
    onReplay: () => {
      tnTableRefresh(m);
      // The step may belong to the value open in the list.
      if (tuningState.selectedId !== item.key) tnRenderDefs(ed);
    },
    onStateChange: () => {
      tnTableUpdateOpState(m);
      labelDone();
    },
    onInfo: (msg) => tnTableFlashInfo(m, msg),
  });

  tnTableBuildGrid(m);
  tnTableWireTools(m);
  if (typeof tnCorrectWire === 'function') tnCorrectWire(m);
  if (typeof tnSurfaceAttach === 'function') tnSurfaceAttach(m);

  const onKey = (e) => tnTableOnKey(m, e);
  m.close = () => {
    // Commit a cell being typed in before the grid goes.
    const act = document.activeElement;
    if (act && act.blur && m.gridWrap.contains(act)) act.blur();
    tnTableDropUnsent(m);
    back.remove();
    if (pane) pane.classList.remove('tn-has-table');
    if (tnOpenTable === m) tnOpenTable = null;
    tuningState.openTable = null;
    tnSaveSoon();
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('mouseup', m.endDrag);
    if (typeof tnLiveCursorDetach === 'function') tnLiveCursorDetach(m);
    if (typeof tnSurfaceDetach === 'function') tnSurfaceDetach(m);
    if (m.sheet) m.sheet.disconnect();
    if (m.infoTimer) clearTimeout(m.infoTimer);
    tnRenderDefs(ed);
    ed.hex.refresh();
  };
  tnTableWireClipboard(m);

  document.addEventListener('keydown', onKey);
  box.querySelector('.tn-modal-x').onclick = m.close;
  doneBtn.onclick = () => {
    if (unapplied()) {
      typing = false;
      tnLiveApplyStaged();
      labelDone();
      tnTableFlashInfo(m, 'applied to the ECU');
      return;
    }
    m.close();
  };
  // Close on a backdrop click only if the press started there.
  let pressedBack = false;
  back.onmousedown = (e) => {
    pressedBack = e.target === back;
  };
  back.onclick = (e) => {
    if (e.target === back && pressedBack) m.close();
  };

  if (pane) {
    pane.classList.add('tn-has-table');
    pane.appendChild(back);
  } else document.body.appendChild(back);
  tnOpenTable = m;
  // Cells and axes, for holding live edits.
  m.stageRanges = [];
  try {
    const cells = tnItemByteRange(item);
    if (cells) m.stageRanges.push(cells);
    for (const [axis, count] of [
      [t0.x, t0.cols],
      [t0.y, t0.rows],
    ]) {
      if (!axis || !axis.embed || !axis.embed.address) continue;
      const spec = window.XDF.resolveEmbedded(
        axis.embed,
        h.baseOffset,
        h.defaults
      );
      const width = Math.max(1, Math.ceil(spec.sizeBits / 8));
      m.stageRanges.push({
        start: spec.address,
        end: spec.address + count * width,
      });
    }
  } catch (e) {
    /* nothing held */
  }
  tnTablePaint(m);
  tnTableBlankSheet(m);
  if (typeof tnLiveCursorAttach === 'function') tnLiveCursorAttach(m);

  // Live mode: read the map from the ECU, then repaint.
  if (typeof tnLiveFillTable === 'function') {
    tnLiveFillTable(item).then(() => {
      if (tuningState.openTable === item.key) tnTableRefresh(m);
    });
  }
}
