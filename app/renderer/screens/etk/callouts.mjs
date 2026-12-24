/**
 * @file Links a parts drawing's callout numbers and its parts rows both ways.
 * Callout rectangles are in the image's own pixels, scaled to the drawn size.
 */

/**
 * A callout rectangle in drawn-image pixels.
 * @typedef {object} EtkPlacedHotspot
 * @property {string} pos - callout number
 * @property {number} left
 * @property {number} top
 * @property {number} width
 * @property {number} height
 */

/**
 * Scale one callout rectangle to the drawn image size.
 * @param {EtkHotspot} hs - [pos, x1, y1, x2, y2] in image pixels
 * @param {number} naturalW
 * @param {number} naturalH
 * @param {number} renderW
 * @param {number} renderH
 * @returns {EtkPlacedHotspot|null}
 */
export function etkScaleHotspot(hs, naturalW, naturalH, renderW, renderH) {
  if (!hs || hs.length < 5) return null;
  if (!naturalW || !naturalH || !renderW || !renderH) return null;
  const sx = renderW / naturalW;
  const sy = renderH / naturalH;
  const left = hs[1] * sx;
  const top = hs[2] * sy;
  const width = (hs[3] - hs[1]) * sx;
  const height = (hs[4] - hs[2]) * sy;
  if (!(width > 0) || !(height > 0)) return null;
  return { pos: String(hs[0]), left, top, width, height };
}

/**
 * Index parts rows by callout number.
 * @param {ArrayLike<HTMLTableRowElement>} rows
 * @param {(row: HTMLTableRowElement) => string} posOf - a row's callout number
 * @returns {Map<string, HTMLTableRowElement[]>}
 */
export function etkPosRowIndex(rows, posOf) {
  /** @type {Map<string, HTMLTableRowElement[]>} */
  const idx = new Map();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const pos = String(posOf(row) || '').trim();
    // '--' means no callout on the drawing.
    if (!pos || pos === '--') continue;
    if (!idx.has(pos)) idx.set(pos, []);
    idx.get(pos).push(row);
  }
  return idx;
}

/**
 * Accessible name and tooltip of a callout.
 * @param {string} pos
 * @param {number} [count] - parts rows carrying it
 * @returns {string}
 */
export function etkHotspotName(pos, count) {
  const base = `callout ${pos}`;
  if (!count) return base;
  return `${base}, ${count} part${count === 1 ? '' : 's'}`;
}

/**
 * Redraw the lit callouts inside the magnifier, centred on the pointer.
 * @param {HTMLElement} loupe - its width is its diameter
 * @param {HTMLElement} host - holds the `.etk-hotspot` buttons
 * @param {HTMLImageElement} img
 * @param {number} fx - pointer x as a fraction of width
 * @param {number} fy - pointer y as a fraction of height
 * @param {number} bw - magnified width, px
 * @param {number} bh - magnified height, px
 * @returns {number} marks drawn
 */
export function etkLoupeMarks(loupe, host, img, fx, fy, bw, bh) {
  let wrap = loupe.querySelector('.etk-loupe-marks');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'etk-loupe-marks';
    loupe.appendChild(wrap);
  }
  wrap.innerHTML = '';
  const half = loupe.clientWidth / 2;
  let n = 0;
  for (const a of host.querySelectorAll('.etk-hotspot.on')) {
    const box = etkScaleHotspot(
      /** @type {any} */ (a)._hs,
      img.naturalWidth,
      img.naturalHeight,
      bw,
      bh
    );
    if (!box) continue;
    const d = document.createElement('div');
    d.className =
      'etk-loupe-mark' + (a.classList.contains('pinned') ? ' pinned' : '');
    d.style.left = half - fx * bw + box.left + 'px';
    d.style.top = half - fy * bh + box.top + 'px';
    d.style.width = box.width + 'px';
    d.style.height = box.height + 'px';
    wrap.appendChild(d);
    n++;
  }
  return n;
}

/**
 * Overlay callout rectangles on a drawing and cross-highlight them with the
 * parts table. Hover highlights; a click pins until another click or Escape.
 * @param {object} opts
 * @param {HTMLImageElement} opts.img
 * @param {HTMLElement} opts.layerHost - positioned element the overlay goes in
 * @param {EtkHotspot[]} opts.hotspots
 * @param {HTMLElement|null} [opts.table]
 * @param {boolean} [opts.scrollRows] - scroll the first match into view on a pick
 * @param {(pos: string) => void} [opts.onPick] - called after a pin
 * @param {string|null} [opts.initialPin] - callout to start pinned
 * @returns {() => void} teardown
 */
export function etkAttachHotspots({
  img,
  layerHost,
  hotspots,
  table = null,
  scrollRows = false,
  onPick = null,
  initialPin = null,
}) {
  const layer = document.createElement('div');
  layer.className = 'etk-hotspots';
  layer.setAttribute('aria-label', 'Diagram callouts');
  layerHost.appendChild(layer);

  const rows = table ? table.querySelectorAll('tbody tr') : [];
  const byPos = etkPosRowIndex(rows, (r) => {
    const cell = r.querySelector('.etk-pos');
    return cell ? cell.textContent : '';
  });

  /** @type {HTMLButtonElement[]} */
  const areas = [];
  /**
   * Pinned callout, optionally narrowed to one row.
   * @type {{pos: string, row: HTMLTableRowElement|null}|null}
   */
  let pinned = null;

  /**
   * Highlight a callout on both the drawing and the rows.
   * @param {string|null} pos - null for none
   * @param {boolean} isPinned
   * @param {HTMLTableRowElement|null} [only] - light this row alone
   * @returns {void}
   */
  function paint(pos, isPinned, only = null) {
    for (const a of areas) {
      const on = pos != null && a.dataset.pos === pos;
      a.classList.toggle('on', on);
      a.classList.toggle('pinned', on && isPinned);
    }
    for (let i = 0; i < rows.length; i++) {
      rows[i].classList.remove('etk-row-on', 'etk-row-pinned');
    }
    if (pos == null) return;
    const lit = only ? [only] : byPos.get(pos) || [];
    for (const r of lit) {
      r.classList.add('etk-row-on');
      if (isPinned) r.classList.add('etk-row-pinned');
      // Unfold the group of a pinned hidden row.
      if (isPinned && r.hidden) {
        let g = r.previousElementSibling;
        while (g && !g.classList.contains('etk-group'))
          g = g.previousElementSibling;
        const tgl = g && g.querySelector('.etk-tgl');
        if (tgl && tgl.getAttribute('aria-expanded') !== 'true') tgl.click();
      }
    }
  }

  /**
   * Hover highlight, ignored while something is pinned.
   * @param {string|null} pos
   * @param {HTMLTableRowElement|null} [only]
   * @returns {void}
   */
  function hover(pos, only = null) {
    if (pinned) return;
    paint(pos, false, only);
  }

  /**
   * Toggle a pin and scroll its first row into view.
   * @param {string} pos
   * @param {HTMLTableRowElement|null} [only] - pin this row alone
   * @returns {void}
   */
  function pick(pos, only = null) {
    const same =
      pinned && pinned.pos === pos && (pinned.row || null) === (only || null);
    pinned = same ? null : { pos, row: only || null };
    paint(
      pinned ? pinned.pos : null,
      pinned != null,
      pinned ? pinned.row : null
    );
    if (!pinned) return;
    if (scrollRows) {
      const first = pinned.row || (byPos.get(pinned.pos) || [])[0];
      if (first && first.scrollIntoView)
        first.scrollIntoView({ block: 'nearest' });
    }
    if (onPick) onPick(pinned.pos);
  }

  // ---- rectangles ----
  for (const hs of hotspots) {
    const pos = String(hs[0]);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'etk-hotspot';
    btn.dataset.pos = pos;
    const n = (byPos.get(pos) || []).length;
    btn.setAttribute('aria-label', etkHotspotName(pos, n));
    btn.title = etkHotspotName(pos, n);
    btn._hs = hs;
    btn.onpointerenter = () => hover(pos);
    btn.onpointerleave = () => hover(null);
    btn.onfocus = () => hover(pos);
    btn.onblur = () => hover(null);
    btn.onclick = (ev) => {
      // Keep the figure's click (lightbox) from firing.
      ev.stopPropagation();
      ev.preventDefault();
      pick(pos);
    };
    layer.appendChild(btn);
    areas.push(btn);
  }

  /**
   * Re-place every rectangle over the image as drawn now.
   * @returns {void}
   */
  function relayout() {
    const w = img.clientWidth;
    const h = img.clientHeight;
    if (!w || !h || !img.naturalWidth) return;
    const ir = img.getBoundingClientRect();
    const hr = layerHost.getBoundingClientRect();
    layer.style.left = ir.left - hr.left + 'px';
    layer.style.top = ir.top - hr.top + 'px';
    layer.style.width = w + 'px';
    layer.style.height = h + 'px';
    for (const a of areas) {
      const box = etkScaleHotspot(
        a._hs,
        img.naturalWidth,
        img.naturalHeight,
        w,
        h
      );
      if (!box) {
        a.hidden = true;
        continue;
      }
      a.hidden = false;
      a.style.left = box.left + 'px';
      a.style.top = box.top + 'px';
      a.style.width = box.width + 'px';
      a.style.height = box.height + 'px';
    }
  }

  if (initialPin && areas.some((a) => a.dataset.pos === String(initialPin))) {
    pinned = { pos: String(initialPin), row: null };
    paint(pinned.pos, true);
    const first = (byPos.get(pinned.pos) || [])[0];
    if (first && first.scrollIntoView)
      first.scrollIntoView({ block: 'nearest' });
  }

  // ---- rows ----
  /** @type {HTMLTableRowElement[]} */
  const wired = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const cell = row.querySelector('.etk-pos');
    const pos = cell ? String(cell.textContent || '').trim() : '';
    if (!pos || pos === '--' || !byPos.has(pos)) continue;
    const drawn = areas.some((a) => a.dataset.pos === pos);
    if (!drawn) continue;
    row.classList.add('etk-row-linked');
    // A part under a group lights alone; other rows light the whole callout.
    const alone = row.classList.contains('etk-sub') ? row : null;
    row.onpointerenter = () => hover(pos, alone);
    row.onpointerleave = () => hover(null);
    row.onclick = () => pick(pos, alone);
    wired.push(row);
  }

  /**
   * Escape releases a pin.
   * @param {KeyboardEvent} e
   * @returns {void}
   */
  const onKey = (e) => {
    // The drawing left the page: let the key through.
    if (!layer.isConnected) return teardown();
    if (e.key === 'Escape' && pinned) {
      // Keep this Escape from also closing the lightbox.
      e.stopPropagation();
      e.preventDefault();
      pinned = null;
      paint(null, false);
    }
  };
  window.addEventListener('keydown', onKey, true);

  const onResize = () => {
    if (layer.isConnected) relayout();
    else teardown();
  };
  window.addEventListener('resize', onResize);
  if (img.complete) relayout();
  img.addEventListener('load', relayout);
  // CSS can resize the image without a resize event.
  let ro = null;
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(() => relayout());
    ro.observe(img);
  }

  /** Remove the overlay, its listeners and the row wiring. */
  function teardown() {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    img.removeEventListener('load', relayout);
    if (ro) ro.disconnect();
    layer.remove();
    // Fully restore the rows; the lightbox reuses them.
    for (const row of wired) {
      row.classList.remove('etk-row-linked', 'etk-row-on', 'etk-row-pinned');
      row.onpointerenter = null;
      row.onpointerleave = null;
      row.onclick = null;
    }
  }
  return teardown;
}
