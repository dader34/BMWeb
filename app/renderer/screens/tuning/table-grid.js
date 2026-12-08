/**
 * @file Tuning screen, table editor: the grid, its selection gestures, and
 * painting values, heat and selection.
 */

/* exported tnTableBuildGrid, tnTableSelectRect, tnTablePaint, tnTableRefresh, tnTableFlashInfo, tnTableUpdateOpState */

/** Minimum data column width: seven digits. */
const TN_GRID_CELL_W = 64;
/** Max data column width in the dialog. */
const TN_GRID_CELL_COMFORT = 84;
/** Max data column width when docked. */
const TN_GRID_CELL_DOCKED = 116;
const TN_GRID_ROWHEAD_W = 60;
const TN_INFO_FLASH_MS = 1800;

/**
 * Select the rectangle anchor..(r,c), plus the earlier selection if additive.
 * @param {TableModal} m
 * @param {number} r
 * @param {number} c
 * @param {boolean} additive
 * @returns {void}
 */
function tnTableSelectRect(m, r, c, additive) {
  if (!m.anchor) m.anchor = { r, c };
  const r0 = Math.min(m.anchor.r, r),
    r1 = Math.max(m.anchor.r, r);
  const c0 = Math.min(m.anchor.c, c),
    c1 = Math.max(m.anchor.c, c);
  m.sel.clear();
  if (additive && m.baseSel) for (const k of m.baseSel) m.sel.add(k);
  for (let rr = r0; rr <= r1; rr++) {
    for (let cc = c0; cc <= c1; cc++) m.sel.add(tnCellKey(rr, cc));
  }
  tnTablePaint(m);
}

/**
 * Show a brief message in the info slot.
 * @param {TableModal} m
 * @param {string} msg
 * @returns {void}
 */
function tnTableFlashInfo(m, msg) {
  m.selInfo.textContent = msg;
  if (m.infoTimer) clearTimeout(m.infoTimer);
  m.infoTimer = setTimeout(() => tnTablePaint(m), TN_INFO_FLASH_MS);
}

/**
 * Enable the undo and redo buttons to match the stacks.
 * @param {TableModal} m
 * @returns {void}
 */
function tnTableUpdateOpState(m) {
  const u = m.box.querySelector('.tn-op[data-op="undo"]');
  if (u) u.disabled = !m.invertible || !tuningState.history.length;
  const r = m.box.querySelector('.tn-op[data-op="redo"]');
  if (r) r.disabled = !m.invertible || !tuningState.redo.length;
}

/**
 * Decode and repaint after the image changed.
 * @param {TableModal} m
 * @returns {void}
 */
function tnTableRefresh(m) {
  m.t = window.XDF.decodeTable(m.item, tuningState.bin, m.h);
  // The original can change too (live mode fills it from the car).
  m.baseTable = tuningState.orig
    ? window.XDF.decodeTable(m.item, tuningState.orig, m.h)
    : null;
  m.xLabels = tnAxisLabels(m.t.x, m.t.cols, m.h);
  m.yLabels = tnAxisLabels(m.t.y, m.t.rows, m.h);
  for (const th of m.gridWrap.querySelectorAll('th[data-axis="x"]')) {
    const i = +th.dataset.i;
    const inp = th.querySelector('.tn-axis-cell');
    if (inp && inp !== document.activeElement)
      inp.value = m.xLabels[i] != null ? m.xLabels[i] : i;
  }
  for (const th of m.gridWrap.querySelectorAll('th[data-axis="y"]')) {
    const i = +th.dataset.i;
    const inp = th.querySelector('.tn-axis-cell');
    if (inp && inp !== document.activeElement)
      inp.value = m.yLabels[i] != null ? m.yLabels[i] : i;
  }
  tnTablePaint(m);
}

/**
 * Whether an engineering value sits inside the definition's limits.
 * @param {TableModal} m
 * @param {number} v
 * @returns {boolean}
 */
function tnTableInRange(m, v) {
  if (m.zLo != null && v < m.zLo) return false;
  if (m.zHi != null && v > m.zHi) return false;
  return true;
}

/**
 * Paint one cell's background and ink for the current mode.
 * @param {TableModal} m
 * @param {HTMLInputElement} inp
 * @param {number|null} v
 * @param {number|null|undefined} b0 - original value, when comparing
 * @param {{ cmp: boolean, heatOn: boolean, lo: number, span: number, dMax: number }} mode
 * @returns {void}
 */
function tnPaintCellColour(m, inp, v, b0, mode) {
  if (mode.cmp) {
    // green raised, red lowered
    const d = v == null || b0 == null ? 0 : v - b0;
    if (d !== 0 && mode.dMax > 0) {
      const f = Math.min(1, Math.abs(d) / mode.dMax);
      inp.style.backgroundColor =
        d > 0
          ? `rgba(56, 224, 138, ${0.22 + 0.5 * f})`
          : `rgba(255, 66, 66, ${0.22 + 0.5 * f})`;
    } else {
      inp.style.backgroundColor = '';
    }
    inp.style.color = '';
  } else if (mode.heatOn && v != null && Number.isFinite(v)) {
    const hc = heatColor(mode.span > 0 ? (v - mode.lo) / mode.span : 0);
    inp.style.backgroundColor = hc.bg;
    inp.style.color = hc.ink;
  } else {
    inp.style.backgroundColor = '';
    inp.style.color = '';
  }
}

/**
 * Repaint values, heat or comparison shading, selection and axis highlights.
 * @param {TableModal} m
 * @returns {void}
 */
function tnTablePaint(m) {
  const t = m.t;
  const { lo, span } = tnCellBounds(t.cells);
  const heat = m.heatBox.checked;
  const cmp = !!(m.cmpBox.checked && m.baseTable);
  // The largest change sets full shading strength.
  const dMax = cmp ? tnMaxDelta(t.cells, m.baseTable.cells, t.rows, t.cols) : 0;
  const focused = document.activeElement;
  const tableEl = m.gridWrap.querySelector('.tn-table');
  const heatOn = !!(heat && !cmp);
  if (tableEl) tableEl.classList.toggle('tn-heat-on', heatOn);
  if (m.heatScale) {
    m.heatScale.hidden = !heatOn || !(span > 0);
    if (heatOn) {
      m.heatLo.textContent = fmtNum(lo, m.dp);
      m.heatHi.textContent = fmtNum(lo + span, m.dp);
    }
  }
  const mode = { cmp, heatOn, lo, span, dMax };
  // All cells out of the declared range means the range is wrong: mark none.
  const allOor =
    m.hasLimit &&
    t.cells.every((row) =>
      row.every(
        (v) => v == null || !Number.isFinite(v) || !tnTableInRange(m, v)
      )
    );
  for (const inp of m.gridWrap.querySelectorAll('.tn-cell')) {
    const r = +inp.dataset.r,
      c = +inp.dataset.c;
    const v = t.cells[r][c];
    // Never overwrite the cell being typed in.
    if (inp !== focused) inp.value = v == null ? '' : fmtNum(v, m.dp);
    inp.classList.toggle('sel', m.sel.has(tnCellKey(r, c)));
    const b0 = cmp ? m.baseTable.cells[r] && m.baseTable.cells[r][c] : null;
    tnPaintCellColour(m, inp, v, b0, mode);
    inp.classList.toggle(
      'tn-cell-oor',
      m.hasLimit &&
        !allOor &&
        v != null &&
        Number.isFinite(v) &&
        !tnTableInRange(m, v)
    );
    if (cmp) {
      inp.title =
        v != null && b0 != null && v !== b0
          ? `was ${fmtNum(b0, m.dp)} · ${v - b0 > 0 ? '+' : ''}${fmtNum(v - b0, m.dp)}`
          : '';
    } else if (inp.title) inp.title = '';
  }
  // Highlight the selection's breakpoints.
  if (tableEl) {
    const selR = new Set();
    const selC = new Set();
    for (const k of m.sel) {
      const [r, c] = tnParseCellKey(k);
      selR.add(r);
      selC.add(c);
    }
    for (const th of tableEl.querySelectorAll('th[data-axis]')) {
      const on = (th.dataset.axis === 'x' ? selC : selR).has(+th.dataset.i);
      th.classList.toggle('tn-ax-hl', on);
    }
  }
  m.selInfo.textContent = m.sel.size
    ? `${m.sel.size} cell${m.sel.size === 1 ? '' : 's'} selected`
    : 'click, drag, or shift-click to select';
  if (typeof tnSurfaceRequest === 'function') tnSurfaceRequest(m);
}

/**
 * Commit an edited axis breakpoint.
 * @param {TableModal} m
 * @param {XdfAxis} axis
 * @param {number} index
 * @param {HTMLInputElement} input
 * @param {boolean} isX
 * @returns {void}
 */
function tnTableCommitAxis(m, axis, index, input, isX) {
  const v = Number(input.value);
  const labels = isX ? m.xLabels : m.yLabels;
  if (!Number.isFinite(v)) {
    input.value = labels[index] != null ? labels[index] : index;
    return;
  }
  // Unchanged: no write, no undo step.
  const adp = axis.decimalpl != null ? axis.decimalpl : 0;
  const cur = window.XDF.decodeAxisPoint(axis, tuningState.bin, m.h, index);
  if (cur != null && fmtNum(v, adp) === fmtNum(cur, adp)) {
    input.value = fmtNum(cur, adp);
    return;
  }
  const enc = window.XDF.encodeAxisPoint(axis, m.h, index, v);
  if (!enc) {
    shake(input);
    return;
  }
  m.history.begin();
  m.history.write(enc.address, enc.bytes);
  m.history.end('axis edit');
  tnTableRefresh(m);
  const back = window.XDF.decodeAxisPoint(axis, tuningState.bin, m.h, index);
  input.value = back == null ? '' : fmtNum(back, adp);
  input.classList.add('tn-cell-edited');
}

/**
 * An axis header cell: an input when editable, else text.
 * @param {TableModal} m
 * @param {XdfAxis|undefined} axis
 * @param {number} i - breakpoint index
 * @param {boolean} isX
 * @param {boolean} editable
 * @returns {HTMLTableCellElement}
 */
function tnAxisHeaderCell(m, axis, i, isX, editable) {
  const th = document.createElement('th');
  if (!isX) th.className = 'tn-rowhead';
  th.dataset.axis = isX ? 'x' : 'y';
  th.dataset.i = String(i);
  const labels = isX ? m.xLabels : m.yLabels;
  const label = labels[i] != null ? labels[i] : i;
  if (editable) {
    const ai = document.createElement('input');
    ai.type = 'text';
    ai.className = 'tn-axis-cell';
    ai.value = label;
    ai.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        ai.blur();
      }
    };
    ai.onblur = () => tnTableCommitAxis(m, axis, i, ai, isX);
    th.appendChild(ai);
  } else {
    th.textContent = label;
  }
  return th;
}

/**
 * One data cell with spreadsheet selection (click, drag, shift-extend,
 * cmd/ctrl-add).
 * @param {TableModal} m
 * @param {number} r
 * @param {number} c
 * @returns {HTMLTableCellElement}
 */
function tnGridCell(m, r, c) {
  const td = document.createElement('td');
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'tn-cell';
  input.dataset.r = String(r);
  input.dataset.c = String(c);
  input.disabled = !m.invertible || m.t.cells[r][c] == null;
  input.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      tnTableCommitCell(m, input);
    }
  };
  input.onblur = () => tnTableCommitCell(m, input);
  input.onmousedown = (e) => {
    if (e.button !== 0) return;
    // Commit another cell's typing first; mousedown comes before its blur.
    const act = document.activeElement;
    if (
      act &&
      act !== input &&
      act.classList &&
      act.classList.contains('tn-cell')
    ) {
      tnTableCommitCell(m, act);
    }
    const add = e.metaKey || e.ctrlKey;
    if (e.shiftKey) {
      // Extend from the anchor without moving it.
      e.preventDefault();
      m.dragging = true;
      m.baseSel = add ? new Set(m.sel) : null;
      tnTableSelectRect(m, r, c, add);
      return;
    }
    // Start a range; no preventDefault so the cell takes focus for typing.
    m.dragging = true;
    m.anchor = { r, c };
    m.baseSel = add ? new Set(m.sel) : null;
    if (!add) {
      m.sel.clear();
      tnTablePaint(m);
    }
  };
  input.onmouseenter = () => {
    if (m.dragging && m.anchor) tnTableSelectRect(m, r, c, !!m.baseSel);
  };
  // A click that never moved selects just this cell.
  input.onclick = (e) => {
    if (e.shiftKey || e.metaKey || e.ctrlKey) return;
    if (m.sel.size > 1) return; // a drag just happened
    m.sel.clear();
    m.sel.add(tnCellKey(r, c));
    m.anchor = { r, c };
    tnTablePaint(m);
  };
  td.appendChild(input);
  return td;
}

/**
 * Build the grid once and install the mouseup handler that ends a drag.
 * @param {TableModal} m
 * @returns {void}
 */
function tnTableBuildGrid(m) {
  const t = m.t;
  const table = document.createElement('table');
  table.className = 'tn-table tn-table-modal';
  // Fixed layout so inputs fill their cells exactly.
  table.style.tableLayout = 'fixed';
  table.style.width = '100%';
  const natural = TN_GRID_ROWHEAD_W + t.cols * TN_GRID_CELL_W;
  table.style.minWidth = `${natural}px`;
  const docked = m.back.classList.contains('tn-docked');
  table.style.maxWidth = `${TN_GRID_ROWHEAD_W + t.cols * (docked ? TN_GRID_CELL_DOCKED : TN_GRID_CELL_COMFORT)}px`;
  const comfortable = TN_GRID_ROWHEAD_W + t.cols * TN_GRID_CELL_COMFORT + 2;
  m.box.style.width = `min(96vw, max(560px, ${comfortable}px))`;
  m.box.style.minWidth = '0';
  const cg = document.createElement('colgroup');
  const c0 = document.createElement('col');
  c0.style.width = `${TN_GRID_ROWHEAD_W}px`;
  cg.appendChild(c0);
  for (let c = 0; c < t.cols; c++)
    cg.appendChild(document.createElement('col'));
  table.appendChild(cg);

  // Editable: has an address and invertible math.
  const xEditable = !!(
    t.x &&
    t.x.embed &&
    t.x.embed.address &&
    window.XDF.invertLinear(t.x.mathEquation) !== null
  );
  const yEditable = !!(
    t.y &&
    t.y.embed &&
    t.y.embed.address &&
    window.XDF.invertLinear(t.y.mathEquation) !== null
  );

  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  const corner = document.createElement('th');
  corner.className = 'tn-corner';
  // Axis names: units if given, else the letter.
  const xName = (t.x && t.x.units) || 'x';
  const yName = (t.y && t.y.units) || 'y';
  corner.innerHTML =
    (t.rows > 1 ? `<span class="tn-corner-y">${esc(yName)} ↓</span>` : '') +
    (t.cols > 1 ? `<span class="tn-corner-x">${esc(xName)} →</span>` : '');
  htr.appendChild(corner);
  for (let c = 0; c < t.cols; c++) {
    htr.appendChild(tnAxisHeaderCell(m, t.x, c, true, xEditable));
  }
  thead.appendChild(htr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (let r = 0; r < t.rows; r++) {
    const tr = document.createElement('tr');
    tr.appendChild(tnAxisHeaderCell(m, t.y, r, false, yEditable));
    for (let c = 0; c < t.cols; c++) tr.appendChild(tnGridCell(m, r, c));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  m.gridWrap.appendChild(table);

  m.endDrag = () => {
    // Only a drag that started on a cell may move focus.
    const wasDragging = m.dragging;
    m.dragging = false;
    m.baseSel = null;
    if (!wasDragging) return;
    // After a multi-cell drag the proxy takes the keys; one cell keeps focus.
    if (m.sel.size > 1) tnTableFocusProxy(m, true);
    else if (m.sel.size) tnTableFocusProxy(m, false);
  };
  window.addEventListener('mouseup', m.endDrag);
}
