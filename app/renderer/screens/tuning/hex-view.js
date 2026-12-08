/**
 * @file Tuning screen: the virtualised hex grid, with cursor, selection,
 * find, context menu, keyboard and raw byte editing.
 *
 * - Write bytes through the hooks so changes are counted and saved.
 */

/* exported createHexView */

/**
 * @typedef {Object} HexViewHooks
 * @property {(off: number, opts?: { modal?: boolean }) => boolean} [onByteClick] -
 *   open the parameter owning a byte
 * @property {(off: number) => ({ start: number, end: number, title: string }|null)} [regionAt] -
 *   span and name of the parameter owning `off`
 * @property {(off: number, val: number) => boolean} [onWriteByte]
 * @property {(off: number, buf: Uint8Array) => boolean} [onWriteBytes] - one
 *   undo step for a range
 * @property {(off: number) => (number|null)} [nearestMapped]
 * @property {(off: number) => (string|null)} [ownerAt] - name of the owning parameter
 */

/**
 * @typedef {Object} HexMenuItem
 * @property {string} [label]
 * @property {string|null} [sub] - secondary text
 * @property {boolean} [disabled]
 * @property {boolean} [sep] - separator row
 * @property {() => void} [run]
 */

/** Viewport height before the pane is laid out. */
const TN_HEX_FALLBACK_VH = 480;
const TN_FIND_DEBOUNCE_MS = 140;
/** Bytes per visual group in a row. */
const TN_HEX_ASCII_GROUP = 8;

/**
 * Build the hex view over the screen's elements.
 * @param {TuningEls} els
 * @param {HexViewHooks} [hooks]
 * @returns {HexView}
 */
function createHexView(els, hooks = {}) {
  const { ROW_H, OVERSCAN } = TUNE_HEX;
  let raf = null;
  let cols = TUNE_HEX.BYTES_PER_ROW;

  // The selection is the inclusive range from `anchor` to `cursor`.
  let cursor = 0;
  let anchor = 0;
  let dragging = false;
  // Set ({ label }) while a whole mapped parameter is selected.
  let region = null;

  // `hits` holds sorted match offsets.
  const find = { pattern: null, hits: null, at: -1, mode: 'hex' };

  const clampOff = (o) => {
    const n = tuningState.bin ? tuningState.bin.length : 0;
    if (!n) return 0;
    return o < 0 ? 0 : o >= n ? n - 1 : o;
  };
  const selStart = () => Math.min(anchor, cursor);
  const selEnd = () => Math.max(anchor, cursor); // inclusive
  const viewportHeight = () => els.hexScroll.clientHeight || TN_HEX_FALLBACK_VH;
  const inSelection = (off) =>
    off >= selStart() && off <= selEnd() && selEnd() > selStart();

  // ---- find ----
  function runFind() {
    const raw = els.findQ ? els.findQ.value : '';
    const bytes = tuningState.bin;
    find.pattern = null;
    find.hits = null;
    find.at = -1;
    if (bytes && raw.trim()) {
      const pat =
        find.mode === 'hex' ? tnParseHexPattern(raw) : tnParseTextPattern(raw);
      if (pat) {
        find.pattern = pat;
        find.hits = Int32Array.from(tnSearchAll(bytes, pat));
      }
    }
    paintFindCount();
    schedule();
  }

  function paintFindCount() {
    if (!els.findCount) return;
    if (!find.hits) {
      els.findCount.textContent = '';
      return;
    }
    if (!find.hits.length) {
      els.findCount.textContent = 'no match';
      return;
    }
    const nth = find.at >= 0 ? `${find.at + 1}/` : '';
    els.findCount.textContent = `${nth}${find.hits.length} match${find.hits.length === 1 ? '' : 'es'}`;
  }

  function stepFind(dir) {
    if (!find.hits || !find.hits.length) return;
    let idx;
    if (find.at < 0) {
      // The first step starts from the cursor.
      idx = tnLowerBound(find.hits, dir > 0 ? cursor + 1 : cursor);
      if (dir < 0) idx -= 1;
    } else {
      idx = find.at + dir;
    }
    if (idx < 0) idx = find.hits.length - 1;
    if (idx >= find.hits.length) idx = 0;
    find.at = idx;
    const off = find.hits[idx];
    setCursor(off, false);
    // Select the whole match.
    anchor = off;
    cursor = clampOff(off + find.pattern.length - 1);
    scrollIntoView(off);
    paintFindCount();
    schedule();
  }

  // ---- status strip ----
  function paintStatus() {
    const bytes = tuningState.bin;
    if (region && bytes) {
      const s = selStart();
      const e = selEnd();
      if (els.hsCur) els.hsCur.textContent = region.label || `0x${tnHexOff(s)}`;
      if (els.hsSel)
        els.hsSel.textContent = `0x${tnHexOff(s)}–0x${tnHexOff(e)} · ${(e - s + 1).toLocaleString()} bytes`;
      return;
    }
    if (els.hsCur) {
      els.hsCur.textContent = bytes
        ? `0x${tnHexOff(cursor)} · ${cursor.toLocaleString()} · row ${Math.floor(cursor / cols)} col ${cursor % cols}`
        : '';
    }
    if (els.hsSel) {
      if (!bytes) {
        els.hsSel.textContent = '';
        return;
      }
      const s = selStart();
      const e = selEnd();
      const n = e - s + 1;
      els.hsSel.textContent =
        n > 1
          ? `sel 0x${tnHexOff(s)}–0x${tnHexOff(e)} · ${n.toLocaleString()} bytes`
          : `1 byte`;
    }
  }

  // ---- rendering ----
  function rowHtml(off, bytes, hitIdx) {
    const len = Math.min(cols, bytes.length - off);
    const hl = tuningState.highlight;
    const cover = tuningState.coverOn ? tuningState.cover : null;
    const ss = selStart();
    const se = selEnd();
    const curRow =
      !region && Math.floor(cursor / cols) === Math.floor(off / cols);
    const curCol = region ? -1 : cursor % cols;
    const patLen = find.pattern ? find.pattern.length : 0;
    let hexCells = '';
    let ascii = '';
    for (let i = 0; i < cols; i++) {
      const gap = i > 0 && i % TN_HEX_ASCII_GROUP === 0 ? ' tn-hb-gap' : '';
      if (i >= len) {
        hexCells += `<span class="tn-hb tn-hb-pad${gap}">  </span>`;
        ascii += ' ';
        continue;
      }
      const abs = off + i;
      const b = bytes[abs];
      const changed = tuningState.orig && tuningState.orig[abs] !== b;
      const inHl = hl && abs >= hl.start && abs < hl.end;
      const inSel = abs >= ss && abs <= se;
      // Runs per byte per scroll frame: keep it one array read.
      const slot = cover ? cover[abs] : 0;
      // Walk the match index forward from where the row started.
      let inHit = false;
      if (patLen) {
        while (
          hitIdx.i < hitIdx.hits.length &&
          hitIdx.hits[hitIdx.i] + patLen <= abs
        )
          hitIdx.i++;
        inHit = hitIdx.i < hitIdx.hits.length && hitIdx.hits[hitIdx.i] <= abs;
      }
      let cls = 'tn-hb' + gap;
      if (slot) cls += ' tn-cv tn-cv' + slot;
      if (changed) cls += ' tn-hb-changed';
      if (inHl) cls += ' tn-hb-hl';
      if (inHit) cls += ' tn-hb-hit';
      if (inSel) cls += ' tn-hb-sel';
      if (!region && abs === cursor) cls += ' tn-hb-cur';
      else if (curRow || i === curCol) cls += ' tn-hb-cross';
      hexCells += `<span class="${cls}" data-off="${abs}" title="0x${abs.toString(16).toUpperCase()}">${tnHex2(b)}</span>`;
      const ch = b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
      const acls =
        'tn-ha' +
        (inHl ? ' tn-ha-hl' : '') +
        (changed ? ' tn-ha-changed' : '') +
        (inSel ? ' tn-ha-sel' : '') +
        (inHit ? ' tn-ha-hit' : '');
      ascii += `<span class="${acls}" data-off="${abs}">${ch === '<' ? '&lt;' : ch === '&' ? '&amp;' : ch}</span>`;
    }
    return (
      `<div class="tn-hex-row${curRow ? ' tn-hex-row-cur' : ''}" style="height:${ROW_H}px">` +
      `<span class="tn-hoff">${tnHexOff(off)}</span>` +
      `<span class="tn-hbytes">${hexCells}</span>` +
      `<span class="tn-hascii">${ascii}</span></div>`
    );
  }

  function render() {
    raf = null;
    const bytes = tuningState.bin;
    if (!bytes) {
      els.hexEmpty.hidden = false;
      els.hexSpacer.hidden = true;
      els.hexWindow.innerHTML = '';
      if (els.inspRows) els.inspRows.innerHTML = '';
      paintStatus();
      return;
    }
    els.hexEmpty.hidden = true;
    els.hexSpacer.hidden = false;
    const totalRows = Math.ceil(bytes.length / cols);
    els.hexSpacer.style.height = totalRows * ROW_H + 'px';
    const st = els.hexScroll.scrollTop;
    const vh = viewportHeight();
    const first = Math.max(0, Math.floor(st / ROW_H) - OVERSCAN);
    const count = Math.min(
      totalRows - first,
      Math.ceil(vh / ROW_H) + 2 * OVERSCAN
    );
    els.hexWindow.style.transform = `translateY(${first * ROW_H}px)`;
    // One binary search per window, then a forward walk.
    const patLen = find.pattern ? find.pattern.length : 0;
    const hitIdx = { hits: find.hits || [], i: 0 };
    if (patLen && find.hits && find.hits.length) {
      hitIdx.i = Math.max(
        0,
        tnLowerBound(find.hits, first * cols - patLen + 1)
      );
    }
    let html = '';
    for (let r = 0; r < count; r++) {
      html += rowHtml((first + r) * cols, bytes, hitIdx);
    }
    els.hexWindow.innerHTML = html;
    if (els.hexMeta) {
      els.hexMeta.textContent = `${totalRows.toLocaleString()} rows · ${fmtBytes(bytes.length)}`;
    }
    paintStatus();
    if (els.inspRows)
      tnPaintInspector(els.inspRows, bytes, region ? selStart() : cursor);
  }

  const schedule = () => {
    if (raf == null) raf = requestAnimationFrame(render);
  };
  els.hexScroll.addEventListener('scroll', schedule, { passive: true });

  // Scroll the least needed to show the row.
  function scrollIntoView(off) {
    const row = Math.floor(off / cols);
    const top = row * ROW_H;
    const vh = viewportHeight();
    const st = els.hexScroll.scrollTop;
    if (top < st) els.hexScroll.scrollTop = top;
    else if (top + ROW_H > st + vh) els.hexScroll.scrollTop = top + ROW_H - vh;
  }

  function centreOn(off) {
    const row = Math.floor(off / cols);
    els.hexScroll.scrollTop = Math.max(0, row * ROW_H - viewportHeight() / 2);
  }

  function setCursor(off, extend) {
    region = null;
    cursor = clampOff(off);
    if (!extend) anchor = cursor;
    schedule();
  }

  function moveCursor(delta, extend) {
    setCursor(cursor + delta, extend);
    scrollIntoView(cursor);
    schedule();
  }

  // ---- pointer selection ----
  function offsetFromEvent(e) {
    const cell = e.target.closest && e.target.closest('[data-off]');
    return cell ? Number(cell.dataset.off) : null;
  }

  els.hexWindow.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !tuningState.bin) return;
    const off = offsetFromEvent(e);
    if (off == null) return;
    // A plain single click on a shaded byte selects its whole parameter.
    if (
      !e.shiftKey &&
      e.detail < 2 &&
      tuningState.coverOn &&
      typeof hooks.regionAt === 'function' &&
      hooks.regionAt(off)
    ) {
      e.preventDefault();
      els.hexScroll.focus();
      dragging = false;
      if (typeof hooks.onByteClick === 'function')
        hooks.onByteClick(off, { modal: false });
      return;
    }
    setCursor(off, e.shiftKey);
    dragging = true;
    e.preventDefault(); // no text selection during a drag
    els.hexScroll.focus();
    schedule();
  });

  els.hexWindow.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const off = offsetFromEvent(e);
    if (off == null || off === cursor) return;
    region = null;
    cursor = clampOff(off);
    schedule();
  });

  // On window, so a drag ending off the grid still ends.
  window.addEventListener('mouseup', () => {
    dragging = false;
  });

  // ---- context menu ----
  let menuEl = null;

  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove();
    menuEl = null;
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onMenuKey, true);
  }
  const onDocDown = (e) => {
    if (menuEl && !menuEl.contains(e.target)) closeMenu();
  };
  const onMenuKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeMenu();
    }
  };

  function hexOfRange(s, e) {
    const bytes = tuningState.bin;
    const out = [];
    for (let i = s; i <= e && i < bytes.length; i++) out.push(tnHex2(bytes[i]));
    return out.join(' ');
  }

  // Hidden-textarea copy; the async clipboard API is denied on plain http.
  function copyText(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }

  function writeBuffer(off, buf) {
    if (typeof hooks.onWriteBytes === 'function') {
      hooks.onWriteBytes(off, buf);
    } else if (typeof hooks.onWriteByte === 'function') {
      for (let i = 0; i < buf.length; i++) hooks.onWriteByte(off + i, buf[i]);
    }
  }

  async function pasteHexAt(off) {
    let text = '';
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        text = await navigator.clipboard.readText();
      }
    } catch (err) {
      text = '';
    }
    if (!text) {
      text =
        (await inputDialog({
          title: 'Paste bytes',
          body:
            `Paste hex bytes to write at 0x${tnHexOff(off)}. ` +
            'Spaces optional; 0x prefixes ignored.',
          kind: 'text',
          example: 'DE AD BE EF',
          confirmLabel: 'Write',
        })) || '';
    }
    const clean = String(text)
      .replace(/0x/gi, '')
      .replace(/[^0-9a-fA-F]/g, '');
    if (clean.length < 2) return;
    const bytes = [];
    for (let i = 0; i + 1 < clean.length; i += 2)
      bytes.push(parseInt(clean.substr(i, 2), 16));
    const room = tuningState.bin.length - off;
    const n = Math.min(bytes.length, room);
    if (n <= 0) return;
    writeBuffer(off, new Uint8Array(bytes.slice(0, n)));
    schedule();
  }

  // "FF" / "0xff" / "255" -> 0..255, or null.
  function parseByteText(v) {
    const raw = String(v).trim();
    const parsed =
      /^0x/i.test(raw) || /[a-f]/i.test(raw)
        ? parseInt(raw.replace(/^0x/i, ''), 16)
        : parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 0xff) return null;
    return parsed & 0xff;
  }

  async function fillRange(s, e) {
    const n = e - s + 1;
    const v = await inputDialog({
      title: `Write value across ${n} byte${n === 1 ? '' : 's'}`,
      body:
        `Every byte from 0x${tnHexOff(s)} to 0x${tnHexOff(e)} will be set to ` +
        'this value. Enter hex (00-FF) or decimal.',
      kind: 'text',
      example: 'FF',
      confirmLabel: 'Write',
      danger: true,
    });
    if (v == null) return;
    const byte = parseByteText(v);
    if (byte == null) return;
    writeBuffer(s, new Uint8Array(n).fill(byte));
    schedule();
  }

  /**
   * The menu's items for a right-click at `off`.
   * @param {number} off
   * @returns {HexMenuItem[]}
   */
  function menuItems(off) {
    // Act on the selection only when clicked inside it.
    const inSel = inSelection(off);
    const s = inSel ? selStart() : off;
    const e = inSel ? selEnd() : off;
    const n = e - s + 1;
    const owns =
      typeof hooks.ownerAt === 'function' ? hooks.ownerAt(off) : null;

    /** @type {HexMenuItem[]} */
    const items = [
      {
        label: `Copy ${n} byte${n === 1 ? '' : 's'} as hex`,
        run: () => copyText(hexOfRange(s, e)),
      },
      {
        label: 'Copy offset',
        sub: `0x${tnHexOff(off)}`,
        run: () => copyText('0x' + tnHexOff(off)),
      },
      { sep: true },
      { label: 'Paste hex here', run: () => pasteHexAt(off) },
      {
        label: n === 1 ? 'Write value…' : `Fill ${n} bytes…`,
        run: () => fillRange(s, e),
      },
      { label: 'Edit this byte…', run: () => editRawByte(off) },
      { sep: true },
      {
        label: owns ? `Open ${owns}` : 'Open in table view',
        sub: owns ? null : 'no parameter here',
        disabled: !owns,
        run: () => {
          if (typeof hooks.onByteClick === 'function') hooks.onByteClick(off);
        },
      },
    ];

    const near =
      typeof hooks.nearestMapped === 'function'
        ? hooks.nearestMapped(off)
        : null;
    if (!owns && near != null) {
      items.push({
        label: 'Go to nearest mapped byte',
        sub: '0x' + tnHexOff(near),
        run: () => {
          setCursor(near, false);
          scrollIntoView(near);
          schedule();
        },
      });
    }
    return items;
  }

  function openMenu(x, y, off) {
    closeMenu();
    if (!tuningState.bin) return;
    const items = menuItems(off);

    const m = document.createElement('div');
    m.className = 'tn-ctx';
    m.innerHTML = items
      .map((it, i) =>
        it.sep
          ? '<div class="tn-ctx-sep"></div>'
          : `<button type="button" class="tn-ctx-item${it.disabled ? ' disabled' : ''}"` +
            ` data-i="${i}"${it.disabled ? ' disabled' : ''}>` +
            `<span>${esc(it.label)}</span>` +
            (it.sub
              ? `<span class="tn-ctx-sub mono">${esc(it.sub)}</span>`
              : '') +
            '</button>'
      )
      .join('');
    document.body.appendChild(m);

    const r = m.getBoundingClientRect();
    m.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
    m.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';

    m.addEventListener('click', (ev) => {
      const b = ev.target.closest('.tn-ctx-item');
      if (!b || b.disabled) return;
      const it = items[Number(b.dataset.i)];
      closeMenu();
      if (it && typeof it.run === 'function') it.run();
    });
    menuEl = m;
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onMenuKey, true);
  }

  // Off a byte, the menu acts at the cursor.
  els.hexPane.addEventListener('contextmenu', (e) => {
    if (!tuningState.bin) return;
    // Inputs and toolbar keep the native menu.
    if (e.target.closest('input, select, textarea, .tn-hex-head, .tn-find'))
      return;
    e.preventDefault();
    const cell = e.target.closest && e.target.closest('[data-off]');
    const off = cell ? Number(cell.dataset.off) : cursor;
    // Outside the selection, move the cursor there first.
    if (cell && !inSelection(off)) {
      setCursor(off, false);
    }
    openMenu(e.clientX, e.clientY, off);
  });

  // Raw edit on double-click; render() replaces the cell, so 'dblclick' never fires.
  els.hexWindow.addEventListener('mousedown', (e) => {
    if (e.detail < 2) return;
    const cell = e.target.closest && e.target.closest('.tn-hb[data-off]');
    if (!cell || !tuningState.bin) return;
    e.preventDefault();
    editRawByte(Number(cell.dataset.off));
  });

  // ---- keyboard ----
  els.hexScroll.addEventListener('keydown', (e) => {
    if (!tuningState.bin) return;
    const ext = e.shiftKey;
    const page = Math.max(1, Math.floor(viewportHeight() / ROW_H) - 1) * cols;
    switch (e.key) {
      case 'ArrowLeft':
        moveCursor(-1, ext);
        break;
      case 'ArrowRight':
        moveCursor(1, ext);
        break;
      case 'ArrowUp':
        moveCursor(-cols, ext);
        break;
      case 'ArrowDown':
        moveCursor(cols, ext);
        break;
      case 'PageUp':
        moveCursor(-page, ext);
        break;
      case 'PageDown':
        moveCursor(page, ext);
        break;
      // Home/End: row ends; with Ctrl, image ends.
      case 'Home':
        moveCursor(e.ctrlKey || e.metaKey ? -cursor : -(cursor % cols), ext);
        break;
      case 'End':
        moveCursor(
          e.ctrlKey || e.metaKey
            ? tuningState.bin.length - 1 - cursor
            : cols - 1 - (cursor % cols),
          ext
        );
        break;
      case 'Enter':
        editRawByte(cursor);
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  async function editRawByte(off) {
    const cur = tuningState.bin[off];
    const v = await inputDialog({
      title: `Edit byte 0x${off.toString(16).toUpperCase()}`,
      body: `Current value 0x${tnHex2(cur)} (${cur}). Enter a new byte as hex (00–FF) or decimal.`,
      kind: 'text',
      example: 'FF',
      confirmLabel: 'Write',
    });
    if (v == null) return;
    const byte = parseByteText(v);
    if (byte == null) return;
    // Through the hook, so the change is counted and saved.
    if (typeof hooks.onWriteByte === 'function') {
      hooks.onWriteByte(off, byte);
    } else {
      tuningState.bin[off] = byte;
    }
    render();
  }

  // ---- chrome wiring ----
  if (els.cols) {
    els.cols.value = String(cols);
    els.cols.onchange = () => {
      cols = Number(els.cols.value) || TUNE_HEX.DEFAULT_COLS;
      // Remembered for the next visit.
      TUNE_HEX.BYTES_PER_ROW = cols;
      scrollIntoView(cursor);
      schedule();
    };
  }

  if (els.findQ) {
    let timer = null;
    els.findQ.oninput = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(runFind, TN_FIND_DEBOUNCE_MS);
    };
    els.findQ.onkeydown = (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (timer) {
        clearTimeout(timer);
        timer = null;
        runFind();
      }
      stepFind(e.shiftKey ? -1 : 1);
    };
  }
  if (els.findModes) {
    els.findModes.onclick = (e) => {
      const b = e.target.closest && e.target.closest('.tn-find-mode');
      if (!b) return;
      find.mode = b.dataset.mode;
      els.findModes
        .querySelectorAll('.tn-find-mode')
        .forEach((x) => x.classList.toggle('on', x === b));
      if (els.findQ) {
        els.findQ.placeholder = find.mode === 'hex' ? 'DE AD BE EF' : 'BOSCH';
        els.findQ.focus();
      }
      runFind();
    };
  }
  if (els.findPrev) els.findPrev.onclick = () => stepFind(-1);
  if (els.findNext) els.findNext.onclick = () => stepFind(1);

  return {
    refresh() {
      // Bytes may have changed: re-run find.
      if (tuningState.bin && cursor >= tuningState.bin.length) {
        cursor = 0;
        anchor = 0;
      }
      if (find.pattern) runFind();
      else schedule();
    },
    // Select a parameter's whole span; `scroll` centres it.
    selectRegion(range, opts = {}) {
      if (!tuningState.bin || !range || range.end <= range.start) return;
      const s = clampOff(range.start);
      const e = clampOff(range.end - 1);
      anchor = Math.min(s, e);
      cursor = Math.max(s, e);
      region = { label: opts.label || '' };
      if (opts.scroll) centreOn(anchor);
      schedule();
    },
    scrollTo(off) {
      setCursor(off, false);
      centreOn(off);
      schedule();
    },
    // "0x1000" / "4096" / "+0x100" / "-256"; true if the jump worked.
    gotoExpr(raw) {
      const bytes = tuningState.bin;
      if (!bytes) return false;
      const m = /^([+-]?)\s*(0x)?([0-9a-fA-F]+)$/.exec(String(raw).trim());
      if (!m) return false;
      // Hex with a 0x prefix or a letter, else decimal.
      const hexish = !!m[2] || /[a-fA-F]/.test(m[3]);
      const mag = parseInt(m[3], hexish ? 16 : 10);
      if (!Number.isFinite(mag)) return false;
      const target = m[1] ? cursor + (m[1] === '-' ? -mag : mag) : mag;
      if (target < 0 || target >= bytes.length) return false;
      this.scrollTo(target);
      return true;
    },
  };
}
