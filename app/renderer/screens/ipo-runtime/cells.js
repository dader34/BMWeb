/**
 * @file Cells both skins draw: translated text, the lamp (digitalout) and the
 * bar gauge (analogout).
 */

/** Words a lamp reads as "on" when its declared TrueText is unknown. */
const IPO_LAMP_ON_RE = /^(1|ein|on|an|ja|yes|aktiv|true)$/i;

/** A bar's width on the text grid, in columns. */
const IPO_GAUGE_COLS = 34;

/** Band edge labels within this percent of a scale end are hidden. */
const IPO_GAUGE_EDGE_MARGIN = 8;

/**
 * A painted cell of the program's grid.
 * @typedef {object} IpoCell
 * @property {number} row - Absolute screen row.
 * @property {number} col
 * @property {string} text
 * @property {string|null} key - Bound result key.
 * @property {'text'|'value'|'lamp'|'gauge'} kind
 * @property {IpoCellMeta|null} meta
 */

/**
 * What analogout/digitalout declared for a cell.
 * @typedef {object} IpoCellMeta
 * @property {number} [min] - Scale minimum.
 * @property {number} [max] - Scale maximum.
 * @property {number} [lo] - Valid-band low edge.
 * @property {number} [hi] - Valid-band high edge.
 * @property {string} [fmt]
 * @property {string} [on] - The lamp's TrueText.
 * @property {string} [off] - The lamp's FalseText.
 */

/**
 * A key's translated caption: its label, else the legend's.
 * @param {IpoProgram} program - Unused.
 * @param {IpoMenuItem} it
 * @returns {string}
 */
function ipoKeyLabel(program, it) {
  const raw = it.label || it.legendLabel || '';
  return irLabel(raw) || raw;
}

/**
 * Printed text, translated; blank text is kept as is.
 * @param {*} s
 * @returns {string}
 */
function ipoText(s) {
  const raw = String(s == null ? '' : s);
  if (!raw.trim()) return raw;
  return irLabel(raw) || raw;
}

/**
 * A scale number rounded to two decimals.
 * @param {number|null|undefined} v
 * @returns {string}
 */
function ipoScaleLabel(v) {
  if (v == null || !Number.isFinite(v)) return '';
  const r = Math.round(v * 100) / 100;
  return String(r);
}

/**
 * Whether a lamp is lit, by its TrueText/FalseText, else common on-words.
 * @param {{text: string, meta: IpoCellMeta|null}} c
 * @returns {boolean}
 */
function ipoLampOn(c) {
  const m = c.meta || {};
  const word = String(c.text || '').trim();
  return m.on != null && word && word === String(m.on).trim()
    ? true
    : m.off != null && word === String(m.off).trim()
      ? false
      : IPO_LAMP_ON_RE.test(word);
}

/**
 * A lamp cell: a filled or empty circle with its word.
 * @param {IpoCell} c
 * @returns {string} HTML
 */
function ipoLampHtml(c) {
  const word = String(c.text || '').trim();
  const on = ipoLampOn(c);
  const key = c.key ? ` data-key="${esc(c.key)}"` : '';
  return (
    `<span class="ipo-lamp-cell"${key}>` +
    `<span class="ipo-dot${on ? ' on' : ''}"></span>` +
    `<span class="ipo-lamp-word">${esc(ipoText(word))}</span></span>`
  );
}

/**
 * A bar gauge cell with its valid band; plain text when there is no scale or number.
 * @param {IpoCell} c
 * @returns {string} HTML
 */
function ipoGaugeHtml(c) {
  const m = c.meta || {};
  const text = String(c.text || '').trim();
  const n = parseFloat(text);
  const key = c.key ? ` data-key="${esc(c.key)}"` : '';
  const hasScale =
    m.min != null &&
    m.max != null &&
    Number.isFinite(m.min) &&
    Number.isFinite(m.max);
  if (!hasScale || Number.isNaN(n)) {
    return `<span class="ipo-val ipo-gauge-val"${key}>${esc(text)}</span>`;
  }
  const span = m.max - m.min || 1;
  const at = (v) => Math.max(0, Math.min(100, ((v - m.min) / span) * 100));
  const pct = at(n).toFixed(1);
  let bg = 'var(--gauge-ok)';
  let edges = '';
  if (
    m.lo != null &&
    m.hi != null &&
    Number.isFinite(m.lo) &&
    Number.isFinite(m.hi)
  ) {
    const a = at(m.lo),
      b = at(m.hi);
    bg =
      `linear-gradient(to right, var(--gauge-warn) 0 ${a.toFixed(1)}%, ` +
      `var(--gauge-ok) ${a.toFixed(1)}% ${b.toFixed(1)}%, ` +
      `var(--gauge-warn) ${b.toFixed(1)}% 100%)`;
    for (const [v, pos] of [
      [m.lo, a],
      [m.hi, b],
    ]) {
      if (pos > IPO_GAUGE_EDGE_MARGIN && pos < 100 - IPO_GAUGE_EDGE_MARGIN)
        edges += `<span class="ipo-gauge-edge" style="left:${pos.toFixed(1)}%">${esc(ipoScaleLabel(v))}</span>`;
    }
  }
  return (
    `<span class="ipo-gauge"${key}>` +
    `<span class="ipo-gauge-bar">` +
    `<span class="ipo-gauge-track" style="background:${bg}">` +
    `<span class="ipo-gauge-fill" style="width:${pct}%"></span></span>` +
    `<span class="ipo-gauge-foot"><span>${esc(ipoScaleLabel(m.min))}</span>${edges}` +
    `<span>${esc(ipoScaleLabel(m.max))}</span></span></span>` +
    `<span class="ipo-gauge-val">${esc(text)}</span></span>`
  );
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipoLampOn,
    IPO_GAUGE_COLS,
    ipoKeyLabel,
    ipoText,
    ipoScaleLabel,
    ipoLampHtml,
    ipoGaugeHtml,
  };
}
