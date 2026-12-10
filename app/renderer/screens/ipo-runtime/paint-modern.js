/**
 * @file Modern skin: one row per LINE block the script painted, and a
 * menu's key legend shown as tiles.
 */

/**
 * A key legend line, "< Shift > + < F6 >  caption": groups shift, number, caption.
 * @type {RegExp}
 */
const IPO_KEY_LEGEND =
  /^\s*(<\s*Shift\s*>\s*\+\s*)?<\s*F\s*(\d+)\s*>\s*(\S.*)$/i;

/** Tiles animated in with a stagger. */
const IPO_TILE_STAGGER = 20;

/**
 * One row of the modern skin.
 * @typedef {object} IpoRow
 * @property {string} caption - the caption pieces joined
 * @property {string[]} parts - the caption pieces as printed
 * @property {IpoRowCell[]} cells - the value/lamp/gauge cells
 * @property {string} trailer - text after the values (a unit)
 * @property {boolean} band - first row of its logical line
 */

/**
 * A cell of a modern row.
 * @typedef {object} IpoRowCell
 * @property {'text'|'value'|'lamp'|'gauge'} kind
 * @property {string|null} key - the result key
 * @property {string} text
 * @property {string} [on] - a lamp's TrueText
 * @property {string} [off] - a lamp's FalseText
 * @property {IpoCellMeta|null} meta - the instrument's declaration
 */

/**
 * A menu shown as tiles.
 * @typedef {object} IpoMenuTiles
 * @property {Array<{nr: number, shift: boolean, label: string, legend: string, cat: string}>} tiles - one per key
 * @property {IpoRow[]} rest - rows that are not legend lines
 */

/**
 * The last cycle's rows, one per LINE screen row: caption, cells, then unit.
 * @param {IpoProgram} p - the program
 * @returns {IpoRow[]}
 */
function ipoLineRows(p) {
  const rows = [];
  for (const ln of p.lines || []) {
    const els = (ln.elements || [])
      .filter((el) => el.row != null && el.col != null)
      .sort((a, b) => a.row - b.row || a.col - b.col);
    if (!els.length) continue;
    const cellOf = (el) => p.cells.get(`${el.row}:${el.col}`);
    const byRow = new Map();
    for (const el of els) {
      if (!byRow.has(el.row)) byRow.set(el.row, []);
      byRow.get(el.row).push(el);
    }
    let first = true;
    // Readings side by side, each a caption over its unit and value: one row each.
    const stacked = ipoStackedColumns(els, cellOf);
    if (stacked) {
      for (const r of stacked) {
        rows.push({ ...r, band: first });
        first = false;
      }
      continue;
    }
    const groups = [...byRow.values()];
    for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi];
      // Captions on one row with their lamps or bars below: pair them by column.
      const paired = ipoPairCaptionRow(group, groups[gi + 1], cellOf);
      if (paired) {
        for (const r of paired) {
          rows.push({ ...r, band: first });
          first = false;
        }
        gi += 1;
        continue;
      }
      const caption = [];
      const cells = [];
      const trailer = [];
      for (const el of group) {
        const c = cellOf(el);
        const text = c ? c.text : '';
        if (el.t === 'text') {
          if (!text.trim()) continue;
          (cells.length ? trailer : caption).push(text.trim());
        } else {
          cells.push({
            kind: el.t,
            key: el.key || null,
            text,
            on: el.on,
            off: el.off,
            meta: c ? c.meta : null,
          });
        }
      }
      if (!caption.length && !cells.length) continue;
      if (
        !cells.length &&
        caption.length >= 2 &&
        !IPO_KEY_LEGEND.test(caption[0])
      ) {
        // Text printed in pieces: first is the caption, the rest the value.
        const rest = caption.slice(1).filter((t) => t !== ':');
        if (rest.length) {
          for (const t of rest)
            cells.push({ kind: 'text', key: null, text: t, meta: null });
          caption.length = 1;
        }
      }
      rows.push({
        caption: caption.join('  '),
        parts: caption,
        cells,
        trailer: trailer.join(' '),
        band: first,
      });
      first = false;
    }
  }
  return rows;
}

/**
 * Rows for a line of two or more columns, each texts over one value; null if not that shape.
 * @param {IpoElement[]} els - the line's elements, sorted by row then column
 * @param {(el: IpoElement) => IpoCell|undefined} cellOf - painted cell for an element
 * @returns {Array<{caption: string, parts: string[], cells: IpoRowCell[], trailer: string}>|null}
 */
function ipoStackedColumns(els, cellOf) {
  const textOf = (el) => ((cellOf(el) || {}).text || '').trim();
  const byCol = new Map();
  for (const el of els) {
    if (el.t === 'text' && !textOf(el)) continue;
    if (!byCol.has(el.col)) byCol.set(el.col, []);
    byCol.get(el.col).push(el);
  }
  if (byCol.size < 2) return null;
  const out = [];
  for (const col of [...byCol.keys()].sort((a, b) => a - b)) {
    const stack = byCol.get(col);
    const value = stack[stack.length - 1];
    const texts = stack.slice(0, -1);
    if (value.t === 'text' || !texts.length) return null;
    if (texts.some((el) => el.t !== 'text')) return null;
    const c = cellOf(value);
    const caption = textOf(texts[0]);
    out.push({
      caption,
      parts: [caption],
      cells: [
        {
          kind: value.t,
          key: value.key || null,
          text: c ? c.text : '',
          on: value.on,
          off: value.off,
          meta: c ? c.meta : null,
        },
      ],
      trailer: texts.slice(1).map(textOf).join(' '),
    });
  }
  return out;
}

/**
 * Pair a caption row with the lamp or bar row below it, by column; null if not that shape.
 * @param {IpoElement[]} top - one screen row
 * @param {IpoElement[]|undefined} bottom - the next row
 * @param {(el: IpoElement) => IpoCell|undefined} cellOf - painted cell for an element
 * @returns {Array<{caption: string, parts: string[], cells: IpoRowCell[], trailer: string}>|null}
 */
function ipoPairCaptionRow(top, bottom, cellOf) {
  if (!bottom || !bottom.length) return null;
  const textOf = (el) => ((cellOf(el) || {}).text || '').trim();
  // A caption is text, or a result that reads as a label.
  const isLabel = (el) =>
    el.t === 'text' ||
    (el.t === 'value' &&
      /[A-Za-z]/.test(textOf(el)) &&
      !/^-?\d/.test(textOf(el)));
  if (!top.every(isLabel)) return null;
  if (!bottom.some((el) => el.t === 'lamp' || el.t === 'gauge')) return null;
  if (
    bottom.some((el) => el.t !== 'lamp' && el.t !== 'gauge' && el.t !== 'text')
  )
    return null;
  const caps = top
    .map((el) => ({ col: el.col, text: textOf(el) }))
    .sort((a, b) => a.col - b.col);
  if (!caps.length) return null;
  const sorted = [...bottom].sort((a, b) => a.col - b.col);
  const used = new Set();
  const out = [];
  for (const el of sorted) {
    if (el.t === 'text') {
      // Text after a cell belongs to that cell.
      const t = textOf(el);
      if (!out.length) return null;
      if (t) {
        const last = out[out.length - 1];
        last.trailer = `${last.trailer} ${t}`.trim();
      }
      continue;
    }
    let cap = null;
    for (const c of caps) if (c.col <= el.col + 1) cap = c;
    if (!cap) cap = caps[0];
    if (used.has(cap)) return null;
    used.add(cap);
    const c = cellOf(el);
    out.push({
      caption: cap.text,
      parts: cap.text ? [cap.text] : [],
      cells: [
        {
          kind: el.t,
          key: el.key || null,
          text: c ? c.text : '',
          on: el.on,
          off: el.off,
          meta: c ? c.meta : null,
        },
      ],
      trailer: '',
    });
  }
  return out;
}

/**
 * A tile's category class from the job its key sends.
 * @param {string|null|undefined} job - job name
 * @returns {string}
 */
function ipoJobCategory(job) {
  if (!job) return '';
  if (/^(FS|IS|HS)_/i.test(job)) return 'gt-fault';
  if (/^(STATUS|MESSWERT)/i.test(job)) return 'gt-live';
  if (/^(STEUERN|START)/i.test(job)) return 'gt-act';
  if (/IDENT|^INFO$/i.test(job)) return 'gt-info';
  if (/COD|ADAPT|ABGLEICH/i.test(job)) return 'gt-code';
  return '';
}

/**
 * Key number to the caption the screen's legend printed for it.
 * @param {IpoProgram} p - the program
 * @param {string[]|null} [notes] - collects pieces that are not legend lines
 * @returns {Map<number, string>}
 */
function ipoLegendMap(p, notes) {
  const legend = new Map();
  for (const r of ipoLineRows(p)) {
    for (const t of r.parts || []) {
      const m = t.match(IPO_KEY_LEGEND);
      if (!m) {
        if (notes) notes.push(t);
        continue;
      }
      const nr = Number(m[2]) + (m[1] ? IPO_SHIFT_BASE : 0);
      if (!legend.has(nr)) legend.set(nr, m[3].trim());
    }
  }
  return legend;
}

/**
 * A menu as tiles, one per declared key; null for a screen with no legend.
 * @param {IpoProgram} p - the program
 * @returns {IpoMenuTiles|null}
 */
function ipoMenuTiles(p) {
  const rows = ipoLineRows(p);
  const legend = ipoLegendMap(p, null);
  if (!legend.size) return null;
  const items = (p.items || []).filter((it) => !it.hidden || legend.has(it.nr));
  if (!items.length || !items.some((it) => legend.has(it.nr))) return null;
  const rest = rows.filter(
    (r) => !(r.parts || []).some((t) => IPO_KEY_LEGEND.test(t))
  );
  const toks = p.exec && p.exec.procs ? p.exec.procs[p.menu] : null;
  const tiles = items.map((it) => {
    let cat = '';
    if (toks && typeof irItemBodyJobs === 'function') {
      const jobs = irItemBodyJobs(p.exec, toks, it.start, it.end) || [];
      for (const j of jobs) {
        cat = ipoJobCategory(j);
        if (cat) break;
      }
    }
    return {
      nr: it.nr,
      shift: !!it.shift,
      label: it.label || legend.get(it.nr) || '',
      legend: legend.get(it.nr) || '',
      cat: cat || 'gt-default',
    };
  });
  return { tiles, rest };
}

/**
 * Paint a menu's tiles, rebuilding only when they changed.
 * @param {HTMLElement} gridEl - the screen container
 * @param {IpoProgram} p - the program
 * @param {IpoMenuTiles} menu
 * @returns {void}
 */
function ipoPaintTiles(gridEl, p, menu) {
  const sig = JSON.stringify([p.menu, menu.tiles, menu.rest]);
  if (gridEl._ipoTilesSig === sig) return;
  gridEl._ipoTilesSig = sig;
  const notes = ipoRowsHtml(menu.rest);
  const grid = document.createElement('div');
  grid.className = 'group-grid stagger';
  for (const t of menu.tiles) {
    const tile = document.createElement('div');
    tile.className = `group-tile ${t.cat}`;
    const fk = `${t.shift ? 'Shift+' : ''}F${t.nr > IPO_SHIFT_BASE ? t.nr - IPO_SHIFT_BASE : t.nr}`;
    const name = ipoText(t.label);
    const desc = t.legend ? ipoText(t.legend) : '';
    tile.innerHTML =
      `<div class="group-header-row"><span class="group-fkey">${esc(fk)}</span></div>` +
      `<div class="group-name">${esc(name)}</div>` +
      `<div class="group-count">${esc(desc !== name ? desc : '')}</div>` +
      `<div class="group-arrow">→</div>`;
    tile.onclick = () => p.press(t.nr);
    grid.appendChild(tile);
  }
  gridEl.classList.add('ipo-tiles');
  gridEl.innerHTML = notes ? `<div class="ipo-notes">${notes}</div>` : '';
  gridEl.appendChild(grid);
  if (typeof stagger === 'function') stagger(grid, IPO_TILE_STAGGER);
}

/**
 * Paint the modern skin: tiles, LINE rows, or plain text rows.
 * @param {HTMLElement} gridEl - the screen container
 * @param {IpoProgram} p - the program
 * @returns {void}
 */
function ipoPaintLines(gridEl, p) {
  const menu = ipoMenuTiles(p);
  if (menu) {
    ipoPaintTiles(gridEl, p, menu);
    return;
  }
  gridEl._ipoTilesSig = null;
  gridEl.classList.remove('ipo-tiles');
  const rows = ipoLineRows(p);
  if (!rows.length) {
    const texts = [...p.cells.values()]
      .filter((c) => c.text && c.text.trim())
      .sort((a, b) => a.row - b.row || a.col - b.col);
    if (!texts.length) {
      gridEl.innerHTML = `<div class="ipo-empty">${esc(ipoText(p.title || ''))}</div>`;
      return;
    }
    const byRow = new Map();
    for (const c of texts) {
      if (!byRow.has(c.row)) byRow.set(c.row, []);
      byRow.get(c.row).push(ipoText(c.text).trim());
    }
    gridEl.innerHTML = [...byRow.values()]
      .map(
        (parts) =>
          `<div class="ipo-line ipo-line-note">${esc(parts.join(' '))}</div>`
      )
      .join('');
    return;
  }
  gridEl.innerHTML = ipoRowsHtml(rows);
}

/**
 * The modern rows' HTML.
 * @param {IpoRow[]} rows
 * @returns {string} HTML
 */
function ipoRowsHtml(rows) {
  const html = [];
  const capHtml = (parts) =>
    parts
      .map((t) => esc(ipoText(t).replace(/\s*[:=]\s*$/, '')))
      .join('<span class="ipo-line-gap"></span>');
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const cap = capHtml(r.parts || [r.caption]);
    const band = i > 0 && r.band ? ' ipo-band' : '';
    if (!r.cells.length) {
      html.push(`<div class="ipo-line ipo-line-note${band}">${cap}</div>`);
      continue;
    }
    const cells = r.cells
      .map((c) => {
        const text = ipoText(c.text);
        const key = c.key ? ` data-key="${esc(c.key)}"` : '';
        if (c.kind === 'lamp') return ipoLampHtml(c);
        if (c.kind === 'gauge') return ipoGaugeHtml(c);
        return `<span class="ipo-line-val ipo-${c.kind}"${key}>${esc(text.trim())}</span>`;
      })
      .join('');
    const unit = r.trailer
      ? `<span class="ipo-line-unit">${esc(ipoText(r.trailer))}</span>`
      : '';
    const nocap = r.parts && r.parts.length ? '' : ' ipo-nocap';
    html.push(
      `<div class="ipo-line${band}${nocap}">` +
        `<span class="ipo-line-cap">${cap}</span>` +
        `<span class="ipo-line-cells">${cells}${unit}</span>` +
        `</div>`
    );
  }
  return html.join('');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    IPO_KEY_LEGEND,
    ipoLineRows,
    ipoPairCaptionRow,
    ipoJobCategory,
    ipoLegendMap,
    ipoMenuTiles,
    ipoPaintTiles,
    ipoPaintLines,
    ipoRowsHtml,
  };
}
