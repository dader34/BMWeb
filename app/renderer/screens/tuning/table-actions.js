/**
 * @file Tuning screen, table editor: every action that changes cells. All
 * writes go through the edit history so they can be undone.
 */

/* exported tnTableApplyCell, tnTableCommitCell, tnTableWireTools, tnTableRunOp, tnTableWireClipboard, tnTableFocusProxy, tnTableOnKey */

/** Smoothing blend of original and neighbourhood average. */
const TN_SMOOTH_ALPHA = 0.5;

/**
 * Write one cell from an engineering value; values the storage cannot hold
 * are refused unless `clampToStorage`.
 * @param {TableModal} m
 * @param {number} r
 * @param {number} c
 * @param {number} v
 * @param {{ clampToStorage?: boolean }} [opts] - pin to the storage ends instead
 * @returns {{ ok: boolean, clamped: boolean, unrepresentable: boolean }}
 */
function tnTableApplyCell(m, r, c, v, opts) {
  let val = v;
  let clamped = false;
  if (opts && opts.clampToStorage) {
    if (m.storeLo != null && val < m.storeLo) {
      val = m.storeLo;
      clamped = true;
    }
    if (m.storeHi != null && val > m.storeHi) {
      val = m.storeHi;
      clamped = true;
    }
  }
  // The encoder returns null for values the bytes cannot hold; never bypass it.
  const enc = window.XDF.encodeTableCell(m.item, m.h, r, c, val);
  if (!enc) return { ok: false, clamped, unrepresentable: true };
  return {
    ok: m.history.write(enc.address, enc.bytes),
    clamped,
    unrepresentable: false,
  };
}

/**
 * Why a value was refused, in the user's units.
 * @param {TableModal} m
 * @param {number} v
 * @returns {string}
 */
function tnStorageRefusalText(m, v) {
  const dp = m.dp;
  const units = m.t.z.units ? ' ' + m.t.z.units : '';
  const width =
    m.t.spec && m.t.spec.sizeBits
      ? `${m.t.spec.sizeBits}-bit${m.t.spec.signed ? ' signed' : ''} `
      : '';
  if (m.storeLo == null || m.storeHi == null)
    return `${fmtNum(v, dp)}${units} does not fit this cell's ${width}storage`;
  return (
    `${fmtNum(v, dp)}${units} does not fit: this ${width}cell holds ` +
    `${fmtNum(m.storeLo, dp)}…${fmtNum(m.storeHi, dp)}${units}`
  );
}

/**
 * Whether the open table still has to be read from the ECU; reads it and says so.
 * @param {TableModal} m
 * @returns {boolean} true when it must not be edited yet
 */
function tnTableHeld(m) {
  if (typeof tnLiveUnread !== 'function') return false;
  const r = tnItemByteRange(m.item);
  if (!r || !tnLiveUnread(r.start, r.end - r.start)) return false;
  tnLiveReadFirst(r.start, r.end - r.start);
  tnTableFlashInfo(m, TN_LIVE_UNREAD);
  return true;
}

/**
 * Commit a typed cell value on Enter or blur.
 * @param {TableModal} m
 * @param {HTMLInputElement} input
 * @returns {void}
 */
function tnTableCommitCell(m, input) {
  const r = Number(input.dataset.r),
    c = Number(input.dataset.c);
  const v = Number(input.value);
  const dp = m.dp;
  const cur = m.t.cells[r][c];
  // Nothing typed, or emptied: show what is stored now.
  if (tnUntouched(input) || tnTableHeld(m)) {
    tnShowValue(input, fmtNum(cur, dp));
    return;
  }
  m.history.begin();
  const res = tnTableApplyCell(m, r, c, v);
  m.history.end('cell edit');
  if (!res.ok) {
    shake(input);
    if (res.unrepresentable) {
      tnShowValue(input, fmtNum(cur, dp));
      tnTableFlashInfo(m, tnStorageRefusalText(m, v));
    }
    return;
  }
  m.t = window.XDF.decodeTable(m.item, tuningState.bin, m.h);
  tnTablePaint(m);
  // Paint skips the focused cell: show the stored (quantised) value by hand.
  const back = m.t.cells[r][c];
  tnShowValue(input, fmtNum(back, dp));
  input.classList.add('tn-cell-edited');
  // Say when quantising changed the typed value.
  if (
    !res.clamped &&
    back != null &&
    Math.abs(back - v) > Math.pow(10, -dp) / 2
  ) {
    tnTableFlashInfo(
      m,
      `${fmtNum(v, dp)} stored as ${fmtNum(back, dp)} · this map's resolution is ${fmtNum(m.fineStep, Math.max(dp, 2))}${m.t.z.units ? ' ' + m.t.z.units : ''}`
    );
  }
}

/**
 * Apply a list of [r, c, value] as one undo step, then refresh.
 * @param {TableModal} m
 * @param {CellValue[]} values
 * @param {string} label - undo label
 * @param {{ clampToStorage?: boolean }} [opts]
 * @returns {{ n: number, clamped: number, refused: number }}
 */
function tnTableApplyMany(m, values, label, opts) {
  let n = 0,
    clamped = 0,
    refused = 0;
  if (tnTableHeld(m)) return { n, clamped, refused };
  m.history.begin();
  for (const [r, c, v] of values) {
    const res = tnTableApplyCell(m, r, c, v, opts);
    if (res.ok) n++;
    if (res.clamped) clamped++;
    if (res.unrepresentable) refused++;
  }
  m.history.end(label);
  tnTableRefresh(m);
  return { n, clamped, refused };
}

/**
 * Selected cells with finite values, as [r, c, value].
 * @param {TableModal} m
 * @returns {CellValue[]}
 */
function tnSelectedValues(m) {
  const out = [];
  for (const k of m.sel) {
    const [r, c] = tnParseCellKey(k);
    const cur = m.t.cells[r][c];
    if (cur == null || !Number.isFinite(cur)) continue;
    out.push([r, c, cur]);
  }
  return out;
}

/**
 * Wire the toolbar: bulk set/offset/scale, op buttons and view checkboxes.
 * @param {TableModal} m
 * @returns {void}
 */
function tnTableWireTools(m) {
  m.box.querySelectorAll('.tn-bulk').forEach((b) => {
    b.onclick = () => {
      const raw = Number(m.bulkVal.value);
      if (m.bulkVal.value.trim() === '' || !Number.isFinite(raw)) {
        shake(m.bulkVal);
        return;
      }
      const op = b.dataset.op;
      if (!m.sel.size) {
        shake(m.bulkVal); // never touch the whole table by accident
        return;
      }
      const values = tnSelectedValues(m).map(([r, c, cur]) => [
        r,
        c,
        op === 'set' ? raw : op === 'add' ? cur + raw : cur * (1 + raw / 100),
      ]);
      // A typed `set` is refused out of range; offset and scale pin instead.
      const derived = op !== 'set';
      const { n, clamped, refused } = tnTableApplyMany(
        m,
        values,
        op === 'set' ? 'set' : op === 'add' ? 'offset' : 'scale',
        { clampToStorage: derived }
      );
      if (!n) {
        shake(m.bulkVal);
        if (refused) tnTableFlashInfo(m, tnStorageRefusalText(m, raw));
      } else if (refused)
        tnTableFlashInfo(
          m,
          `${n} cells · ${refused} refused · ${tnStorageRefusalText(m, raw)}`
        );
      else if (clamped)
        tnTableFlashInfo(m, `${n} cells · ${clamped} pinned to storage limit`);
    };
  });

  m.box.querySelectorAll('.tn-op').forEach((b) => {
    b.onclick = () => tnTableRunOp(m, b.dataset.op);
  });
  tnTableUpdateOpState(m);
  m.cmpBox.onchange = () => tnTablePaint(m);
  m.heatBox.onchange = () => tnTablePaint(m);
}

/**
 * Revert the selection to the values the file loaded with.
 * @param {TableModal} m
 * @param {SelBounds} b
 * @returns {void}
 */
function tnTableRevert(m, b) {
  if (!m.baseTable) {
    tnTableFlashInfo(m, 'no original to revert to');
    return;
  }
  // Never revert to an unread live original; it would write 0xFF to the car.
  if (
    typeof tnLiveBaselineKnown === 'function' &&
    !tnLiveBaselineKnown(m.item)
  ) {
    tnTableFlashInfo(
      m,
      'the original values have not been read from the ECU yet'
    );
    return;
  }
  const values = [];
  for (let r = b.r0; r <= b.r1; r++) {
    for (let c = b.c0; c <= b.c1; c++) {
      if (!m.sel.has(tnCellKey(r, c))) continue;
      const was = m.baseTable.cells[r] && m.baseTable.cells[r][c];
      if (was == null || !Number.isFinite(was)) continue;
      values.push([r, c, was]);
    }
  }
  const { n } = tnTableApplyMany(m, values, 'revert');
  tnTableFlashInfo(
    m,
    n ? `reverted ${n} cell${n === 1 ? '' : 's'}` : 'nothing to revert'
  );
}

/**
 * Run a toolbar or shortcut operation.
 * @param {TableModal} m
 * @param {string} op - undo | redo | revert | interp-h | interp-v | interp-2d | smooth
 * @returns {void}
 */
function tnTableRunOp(m, op) {
  if (!m.invertible) return;
  if (op === 'undo') {
    if (!m.history.undo()) tnTableFlashInfo(m, 'nothing to undo');
    return;
  }
  if (op === 'redo') {
    if (!m.history.redo()) tnTableFlashInfo(m, 'nothing to redo');
    return;
  }
  const b = tnSelectionBounds(m.sel);
  if (!b) {
    tnTableFlashInfo(m, 'select some cells first');
    return;
  }
  if (tnTableHeld(m)) return;
  if (op === 'revert') {
    tnTableRevert(m, b);
    return;
  }

  const t = m.t;
  const out = [];
  if (op === 'interp-h') tnInterpolateH(t.cells, m.xLabels, b, out);
  else if (op === 'interp-v') tnInterpolateV(t.cells, m.yLabels, b, out);
  else if (op === 'interp-2d')
    tnInterpolate2D(t.cells, m.xLabels, m.yLabels, b, out);
  else if (op === 'smooth')
    tnSmoothSelection(
      t.cells,
      (r, c) => m.sel.has(tnCellKey(r, c)),
      b,
      out,
      TN_SMOOTH_ALPHA
    );

  if (!out.length) {
    tnTableFlashInfo(
      m,
      op === 'smooth'
        ? 'select cells to smooth'
        : 'select at least 3 cells across to interpolate'
    );
    return;
  }
  // Derived values pin to the storage range.
  const { n, clamped } = tnTableApplyMany(
    m,
    out,
    op === 'smooth' ? 'smooth' : 'interpolate',
    { clampToStorage: true }
  );
  tnTableFlashInfo(
    m,
    `${op === 'smooth' ? 'smoothed' : 'interpolated'} ${n} cell${n === 1 ? '' : 's'}` +
      (clamped ? ` · ${clamped} pinned to storage limit` : '')
  );
}

/**
 * Focus the hidden key proxy unless a cell is being typed in.
 * @param {TableModal} m
 * @param {boolean} force - take focus from a cell too
 * @returns {void}
 */
function tnTableFocusProxy(m, force) {
  const act = document.activeElement;
  const inCell = !!(act && act.classList && act.classList.contains('tn-cell'));
  if (!force && inCell) return;
  if (force && inCell) act.blur(); // commits any typed value
  try {
    m.proxy.focus({ preventScroll: true });
  } catch (e) {
    m.proxy.focus();
  }
}

/**
 * Paste a TSV block at the selection's top-left; out-of-range values are
 * refused, and the pasted block becomes the selection.
 * @param {TableModal} m
 * @param {string} text
 * @returns {void}
 */
function tnTablePasteTsv(m, text) {
  if (!m.invertible) {
    tnTableFlashInfo(m, 'read-only table');
    return;
  }
  const b = tnSelectionBounds(m.sel);
  if (!b) {
    tnTableFlashInfo(m, 'select a cell first');
    return;
  }
  const grid = tnParseTsvGrid(text);
  if (!grid.length || !grid[0].length) return;
  if (tnTableHeld(m)) return;

  let wrote = 0,
    refused = 0,
    clipped = 0;
  let maxR = b.r0,
    maxC = b.c0;
  m.history.begin();
  for (let i = 0; i < grid.length; i++) {
    const r = b.r0 + i;
    for (let j = 0; j < grid[i].length; j++) {
      const c = b.c0 + j;
      if (r >= m.t.rows || c >= m.t.cols) {
        clipped++;
        continue;
      }
      const raw = String(grid[i][j]).trim().replace(/,/g, '');
      if (raw === '') continue; // blank leaves the cell alone
      const v = Number(raw);
      if (!Number.isFinite(v)) {
        clipped++;
        continue;
      }
      // A cell pasted with the value it shows keeps its finer stored bytes.
      const shown = fmtNum(m.t.cells[r][c], m.dp);
      const same = shown !== '' && v === Number(shown);
      if (same || tnTableApplyCell(m, r, c, v).ok) {
        wrote++;
        if (r > maxR) maxR = r;
        if (c > maxC) maxC = c;
      } else refused++;
    }
  }
  m.history.end('paste');
  if (!wrote && !refused) {
    tnTableFlashInfo(m, 'nothing to paste');
    return;
  }

  m.t = window.XDF.decodeTable(m.item, tuningState.bin, m.h);
  m.sel.clear();
  for (let r = b.r0; r <= maxR; r++) {
    for (let c = b.c0; c <= maxC; c++) m.sel.add(tnCellKey(r, c));
  }
  m.anchor = { r: b.r0, c: b.c0 };
  tnTablePaint(m);
  tnTableFlashInfo(
    m,
    `pasted ${wrote}` +
      (refused ? `, ${refused} out of range` : '') +
      (clipped ? `, ${clipped} off-table` : '')
  );
}

/**
 * Clipboard via a hidden focused textarea (navigator.clipboard fails on
 * plain http); it also keeps shortcuts working after a drag-select.
 * @param {TableModal} m
 * @returns {void}
 */
function tnTableWireClipboard(m) {
  const proxy = document.createElement('textarea');
  proxy.className = 'tn-clip-proxy';
  proxy.setAttribute('aria-hidden', 'true');
  proxy.tabIndex = -1;
  m.box.appendChild(proxy);
  m.proxy = proxy;

  const copySelection = (e) => {
    const b = tnSelectionBounds(m.sel);
    if (!b) return;
    const tsv = tnCellsTsv(m.t.cells, b, m.dp);
    e.preventDefault();
    e.clipboardData.setData('text/plain', tsv.text);
    tnTableFlashInfo(m, `copied ${tsv.rows} × ${tsv.cols}`);
  };
  proxy.addEventListener('copy', copySelection);
  proxy.addEventListener('cut', copySelection);
  proxy.addEventListener('paste', (e) => {
    const txt = e.clipboardData && e.clipboardData.getData('text/plain');
    if (!txt) return;
    e.preventDefault();
    tnTablePasteTsv(m, txt);
  });
}

/**
 * Move or extend the selection with the arrow keys.
 * @param {TableModal} m
 * @param {KeyboardEvent} e
 * @returns {void}
 */
function tnTableArrowKey(m, e) {
  const t = m.t;
  const b = tnSelectionBounds(m.sel);
  const dr = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
  const dc = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
  if (e.shiftKey && m.anchor) {
    const r = Math.min(
      t.rows - 1,
      Math.max(0, (b.r1 === m.anchor.r ? b.r0 : b.r1) + dr)
    );
    const c = Math.min(
      t.cols - 1,
      Math.max(0, (b.c1 === m.anchor.c ? b.c0 : b.c1) + dc)
    );
    tnTableSelectRect(m, r, c, false);
  } else {
    const r = Math.min(t.rows - 1, Math.max(0, b.r0 + dr));
    const c = Math.min(t.cols - 1, Math.max(0, b.c0 + dc));
    m.sel.clear();
    m.sel.add(tnCellKey(r, c));
    m.anchor = { r, c };
    tnTablePaint(m);
  }
}

/**
 * Nudge the selection: +/- by a coarse step, [ ] by a fine step.
 * @param {TableModal} m
 * @param {string} key
 * @returns {boolean} whether the key was handled
 */
function tnTableStepKey(m, key) {
  let dir = 0,
    fine = false;
  if (key === '+' || key === '=') dir = 1;
  else if (key === '-' || key === '_') dir = -1;
  else if (key === ']') {
    dir = 1;
    fine = true;
  } else if (key === '[') {
    dir = -1;
    fine = true;
  }
  if (!dir) return false;
  const step = (fine ? m.fineStep : m.coarseStep) * dir;
  const values = tnSelectedValues(m).map(([r, c, cur]) => [r, c, cur + step]);
  // Pin at the storage ends rather than refuse.
  const { n, clamped } = tnTableApplyMany(
    m,
    values,
    dir > 0 ? 'increment' : 'decrement',
    { clampToStorage: true }
  );
  if (clamped)
    tnTableFlashInfo(m, `${n} cells · ${clamped} pinned to storage limit`);
  return true;
}

/**
 * The dialog's keyboard handler.
 * @param {TableModal} m
 * @param {KeyboardEvent} e
 * @returns {void}
 */
function tnTableOnKey(m, e) {
  // Not shown (another page is up): its shortcuts must not edit the image.
  if (!m.back.getClientRects().length) return;
  if (e.key === 'Escape') {
    m.close();
    return;
  }
  const act = document.activeElement;
  // While typing in a field, shortcuts must not take its keys.
  const inCell = !!(
    act &&
    act !== m.proxy &&
    (act.tagName === 'INPUT' || act.tagName === 'TEXTAREA')
  );

  if (!inCell && m.sel.size && /^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
    e.preventDefault();
    tnTableArrowKey(m, e);
    tnTableFocusProxy(m, false);
    return;
  }

  const mod = e.metaKey || e.ctrlKey;

  if (mod && /^z$/i.test(e.key) && !inCell) {
    e.preventDefault();
    tnTableRunOp(m, e.shiftKey ? 'redo' : 'undo');
    return;
  }
  if (mod && /^y$/i.test(e.key) && !inCell) {
    e.preventDefault();
    tnTableRunOp(m, 'redo');
    return;
  }

  if (!inCell && m.sel.size && m.invertible) {
    if (tnTableStepKey(m, e.key)) {
      e.preventDefault();
      tnTableFocusProxy(m, false);
      return;
    }
  }

  // Shift+H/V/I/S: interpolate and smooth.
  if (!inCell && e.shiftKey && !mod && m.sel.size) {
    const k = e.key.toUpperCase();
    if (k === 'H' || k === 'V' || k === 'I' || k === 'S') {
      e.preventDefault();
      tnTableRunOp(
        m,
        k === 'H'
          ? 'interp-h'
          : k === 'V'
            ? 'interp-v'
            : k === 'I'
              ? 'interp-2d'
              : 'smooth'
      );
      tnTableFocusProxy(m, false);
      return;
    }
  }

  // Copy and paste run on the proxy; give it focus.
  if (mod && /^[cxv]$/i.test(e.key) && !inCell && m.sel.size)
    tnTableFocusProxy(m, false);
}
