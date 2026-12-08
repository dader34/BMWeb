/**
 * @file INPA-mode screen: one DOM row per screen row, each cell at the
 * column the script gave it.
 */

/** A logical line at least this tall gets space above it. */
const IPO_BAND_MIN_ROWS = 3;

/** Columns a lamp's dot and spacing take beyond its word. */
const IPO_LAMP_EXTRA_COLS = 2;

/**
 * Group the cells by row, translated; a shorter translation keeps the German width.
 * @param {IpoProgram} p - the program
 * @returns {Map<number, Array<{col: number, text: string, kind: string, key: string|null, meta: IpoCellMeta|null}>>}
 */
function ipoGridRows(p) {
  const byRow = new Map();
  for (const c of p.cells.values()) {
    const r = Number(c.row),
      col = Number(c.col);
    if (!(r >= 0) || !(col >= 0)) continue;
    let text = ipoText(c.text);
    if (!text) continue;
    if (text !== c.text && text.length < c.text.length)
      text = text.padEnd(c.text.length);
    if (!byRow.has(r)) byRow.set(r, []);
    byRow.get(r).push({ col, text, kind: c.kind, key: c.key, meta: c.meta });
  }
  return byRow;
}

/**
 * One screen row's HTML, cells in column order with at least one space between.
 * @param {Array<{col: number, text: string, kind: string, key: string|null, meta: IpoCellMeta|null}>} cells - the row's cells
 * @returns {string} HTML
 */
function ipoGridRowHtml(cells) {
  let out = '';
  let at = 0;
  for (const c of cells) {
    const gap = Math.max(c.col - at, at > 0 ? 1 : 0);
    out += ' '.repeat(gap);
    if (c.kind === 'lamp') {
      out += ipoLampHtml(c);
      at = c.col + c.text.length + IPO_LAMP_EXTRA_COLS;
      continue;
    }
    if (c.kind === 'gauge') {
      out += ipoGaugeHtml(c);
      at = c.col + IPO_GAUGE_COLS + c.text.length;
      continue;
    }
    const cls = c.kind === 'value' ? 'ipo-val' : 'ipo-cap';
    out += `<span class="${cls}"${c.key ? ` data-key="${esc(c.key)}"` : ''}>${esc(c.text)}</span>`;
    at = c.col + c.text.length;
  }
  return out.replace(/\s+$/, '');
}

/**
 * Paint the INPA grid into the screen container.
 * @param {HTMLElement} gridEl - the screen container
 * @param {IpoProgram} p - the program
 * @returns {void}
 */
function ipoPaintGrid(gridEl, p) {
  const byRow = ipoGridRows(p);
  const rows = [...byRow.keys()].sort((a, b) => a - b);
  if (!rows.length) {
    const empty = `<div class="ipo-empty">${esc(ipoText(p.title || ''))}</div>`;
    if (gridEl._ipoHtml !== empty) {
      gridEl._ipoHtml = empty;
      gridEl.innerHTML = empty;
    }
    return;
  }
  const last = rows[rows.length - 1];
  const html = [];
  for (let r = 0; r <= last; r++) {
    const cells = (byRow.get(r) || []).sort((a, b) => a.col - b.col);
    const band =
      r > 0 && p.bandTops && (p.bandTops.get(r) || 0) >= IPO_BAND_MIN_ROWS
        ? ' ipo-band'
        : '';
    if (!cells.length) {
      html.push(`<div class="ipo-row${band}">&nbsp;</div>`);
      continue;
    }
    html.push(`<div class="ipo-row${band}">${ipoGridRowHtml(cells)}</div>`);
  }
  // Skip unchanged screens so hover is not lost.
  const next = html.join('');
  if (gridEl._ipoHtml === next) return;
  gridEl._ipoHtml = next;
  gridEl.innerHTML = next;
  ipoWireScreenKeys(gridEl, p);
}

/**
 * A key legend the script prints, such as "< F4 >" or "< Shift > + < F6 >".
 * @type {RegExp}
 */
const IPO_SCREEN_KEY_RE =
  /(&lt;\s*Shift\s*&gt;\s*\+\s*)?&lt;\s*F(\d{1,2})\s*&gt;/gi;

/**
 * Make every "< Fn >" the script printed into the screen clickable.
 * @param {HTMLElement} gridEl - the painted grid
 * @param {IpoProgram} p - the program, for press()
 * @returns {void}
 */
function ipoWireScreenKeys(gridEl, p) {
  if (!p || typeof p.press !== 'function') return;
  const shiftBase = typeof IPO_SHIFT_BASE === 'number' ? IPO_SHIFT_BASE : 10;
  for (const cap of gridEl.querySelectorAll('.ipo-cap')) {
    const html = cap.innerHTML;
    if (!/&lt;\s*F\d/i.test(html)) continue;
    // Each legend's button runs up to the next legend or the end of the row.
    IPO_SCREEN_KEY_RE.lastIndex = 0;
    const hits = [];
    for (
      let m = IPO_SCREEN_KEY_RE.exec(html);
      m;
      m = IPO_SCREEN_KEY_RE.exec(html)
    ) {
      const nr = Number(m[2]) + (m[1] ? shiftBase : 0);
      // Only keys the current menu offers.
      if ((p.items || []).some((it) => it.nr === nr))
        hits.push({ start: m.index, end: m.index + m[0].length, nr });
    }
    if (!hits.length) continue;
    let next = '';
    let at = 0;
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      const stop = i + 1 < hits.length ? hits[i + 1].start : html.length;
      next += html.slice(at, h.start);
      const body = html.slice(h.start, stop);
      // Trailing blanks stay outside the button.
      const tail = (body.match(/\s+$/) || [''])[0];
      const label = tail ? body.slice(0, -tail.length) : body;
      next += `<button type="button" class="ipo-key" data-nr="${h.nr}">${label}</button>${tail}`;
      at = stop;
    }
    next += html.slice(at);
    if (next !== html) cap.innerHTML = next;
  }
  for (const b of gridEl.querySelectorAll('.ipo-key')) {
    b.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      p.press(Number(b.dataset.nr));
    };
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ipoPaintGrid, ipoWireScreenKeys };
}
