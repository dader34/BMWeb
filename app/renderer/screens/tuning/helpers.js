/**
 * @file Tuning screen: shared formatting and DOM helpers, and the heat ramp.
 */

/* exported fmtBytes, fmtNum, tnHex2, tnHexOff, tnDefSizeLabel, makeEmpty, makeNote, tnDefsEmptyState, tnShowValue, tnUntouched, shake, tnFlash, heatColor, heatColorBright */

const TN_MB = 1048576;

/**
 * "512 B" / "1.5 KB" / "1.00 MB".
 * @param {number} n
 * @returns {string}
 */
function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < TN_MB) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / TN_MB).toFixed(2)} MB`;
}

/**
 * A number for display, trailing decimal zeros trimmed.
 * @param {number|null|undefined} v
 * @param {number|null|undefined} dp - decimal places (default 2, max 8)
 * @returns {string} '' for a missing or non-finite value
 */
function fmtNum(v, dp) {
  if (v == null || !Number.isFinite(v)) return '';
  if (dp == null || dp < 0) dp = 2;
  if (Number.isInteger(v)) return String(v);
  const s = v.toFixed(Math.min(dp, 8));
  if (s.indexOf('.') === -1) return s;
  return s.replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * One byte as two upper-case hex digits.
 * @param {number} b
 * @returns {string}
 */
function tnHex2(b) {
  return b.toString(16).padStart(2, '0').toUpperCase();
}

/**
 * An image offset as six upper-case hex digits.
 * @param {number} o
 * @returns {string}
 */
function tnHexOff(o) {
  return o.toString(16).padStart(6, '0').toUpperCase();
}

/**
 * Size label for a library definition: MB, or whole KB below 1 MB.
 * @param {number|undefined} bytes
 * @returns {string}
 */
function tnDefSizeLabel(bytes) {
  const n = bytes || 0;
  return n >= TN_MB
    ? `${(n / TN_MB).toFixed(1)} MB`
    : `${Math.max(1, Math.round(n / 1024))} KB`;
}

/**
 * An empty-state block; `title` and `sub` are HTML.
 * @param {string} icon
 * @param {string} title
 * @param {string} sub
 * @returns {HTMLDivElement}
 */
function makeEmpty(icon, title, sub) {
  const d = document.createElement('div');
  d.className = 'tn-empty';
  d.innerHTML =
    `<div class="tn-empty-icon">${icon}</div><div>${title}</div>` +
    (sub ? `<div class="tn-empty-sub">${sub}</div>` : '');
  return d;
}

/**
 * A one-line note block (text, not HTML).
 * @param {string} text
 * @returns {HTMLDivElement}
 */
function makeNote(text) {
  const d = document.createElement('div');
  d.className = 'tn-note';
  d.textContent = text;
  return d;
}

/**
 * The definition pane's empty state.
 * @returns {HTMLDivElement}
 */
function tnDefsEmptyState() {
  return makeEmpty(
    '⛃',
    'Load a .xdf definition to edit named parameters.',
    'Without one you can still browse and edit raw hex.'
  );
}

/**
 * Show a stored value in an input, remembering the text shown.
 * @param {HTMLInputElement} input
 * @param {string|number} text
 * @returns {void}
 */
function tnShowValue(input, text) {
  input.value = String(text);
  input.dataset.shown = input.value;
}

/**
 * Whether an input holds nothing usable, or just the value it was showing.
 * @param {HTMLInputElement} input
 * @returns {boolean}
 */
function tnUntouched(input) {
  const text = input.value.trim();
  if (text === '' || text === input.dataset.shown) return true;
  const v = Number(text);
  if (!Number.isFinite(v)) return true;
  const shown = input.dataset.shown;
  return !!shown && v === Number(shown);
}

/**
 * Wobble an element to show refused input.
 * @param {Element} el
 * @returns {void}
 */
function shake(el) {
  el.classList.add('tn-shake');
  setTimeout(() => el.classList.remove('tn-shake'), 350);
}

/**
 * Flash an element to show it applied.
 * @param {Element} el
 * @returns {void}
 */
function tnFlash(el) {
  el.classList.add('tn-flash');
  setTimeout(() => el.classList.remove('tn-flash'), 400);
}

/**
 * Dark heat ramp for table cells, teal to red.
 * @type {number[][]}
 */
const HEAT_STOPS = [
  [0x0f, 0x55, 0x60],
  [0x26, 0x3d, 0x45],
  [0x4a, 0x33, 0x36],
  [0x9a, 0x2c, 0x2c],
];
/**
 * Bright heat ramp for drawing on a dark plot.
 * @type {number[][]}
 */
const HEAT_STOPS_BRIGHT = [
  [0x9c, 0xf2, 0xf2],
  [0xb4, 0xc8, 0xca],
  [0xc8, 0xb2, 0xb2],
  [0xea, 0x74, 0x74],
];

/**
 * Fill and contrasting ink for a 0..1 position on a heat ramp.
 * @param {number} f - clamped to 0..1
 * @param {number[][]} [stops]
 * @returns {{ bg: string, ink: string }}
 */
function heatColor(f, stops = HEAT_STOPS) {
  if (!Number.isFinite(f)) f = 0;
  f = f < 0 ? 0 : f > 1 ? 1 : f;
  const n = stops.length - 1;
  const pos = f * n;
  const i = Math.min(n - 1, Math.floor(pos));
  const k = pos - i;
  const a = stops[i];
  const b = stops[i + 1];
  const r = Math.round(a[0] + (b[0] - a[0]) * k);
  const g = Math.round(a[1] + (b[1] - a[1]) * k);
  const bl = Math.round(a[2] + (b[2] - a[2]) * k);
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * bl) / 255;
  return {
    bg: `rgb(${r}, ${g}, ${bl})`,
    ink: lum > 0.5 ? '#0b0f14' : '#f4f7fa',
  };
}

/**
 * Heat colour on the bright ramp.
 * @param {number} f
 * @returns {{ bg: string, ink: string }}
 */
function heatColorBright(f) {
  return heatColor(f, HEAT_STOPS_BRIGHT);
}
