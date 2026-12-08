// Renders ISTA typed blocks (paragraph, bullet, heading, table) to HTML.

/**
 * One ISTA typed block.
 * @typedef {Object} TypedBlock
 * @property {'p'|'bullet'|'h'|'table'} t
 * @property {string} [s] - text
 * @property {string[][]} [rows] - table rows; the first is the header
 */

/**
 * A chapter: a heading and its blocks.
 * @typedef {Object} TypedChapter
 * @property {string} [heading]
 * @property {TypedBlock[]} [blocks]
 * @property {string[]} [paras] - flat paragraphs ('• ' prefix = bullet)
 */

/**
 * Rendering options.
 * @typedef {Object} TypedBlockOpts
 * @property {boolean} [legend] - render key|label tables as lists
 * @property {boolean} [breaks] - newlines to <br>
 */

/**
 * Whether a cell looks like a legend key (12, A, X12, ABS3).
 * @param {any} s
 * @returns {boolean}
 */
function _tbIsLegendKey(s) {
  return /^([0-9]{1,2}|[A-Z]{1,4}\s?[0-9]{0,2})$/.test(String(s).trim());
}

/**
 * Escape inline text, optionally keeping its line breaks.
 * @param {string} s
 * @param {boolean} [breaks]
 * @returns {string}
 */
function _tbInline(s, breaks) {
  const e = esc(s);
  return breaks ? e.replace(/\n/g, '<br>') : e;
}

/**
 * One typed block to HTML.
 * @param {TypedBlock} b
 * @param {TypedBlockOpts} [opts]
 * @returns {string} '' for an empty or unknown block
 */
function renderTpBlock(b, opts = {}) {
  if (b.t === 'h') return `<div class="fm-tp-subh">${esc(b.s)}</div>`;
  if (b.t === 'p')
    return `<p class="fm-tp-p">${_tbInline(b.s, opts.breaks)}</p>`;
  if (b.t === 'bullet') {
    return `<p class="fm-tp-p fm-tp-bullet">${_tbInline(b.s, opts.breaks)}</p>`;
  }
  if (b.t !== 'table' || !b.rows || !b.rows.length) return '';
  const cols = Math.max(...b.rows.map((r) => r.length));

  if (opts.legend) {
    // Even columns are keys, odd are their labels, repeating.
    const looksLegend =
      cols >= 2 &&
      cols % 2 === 0 &&
      b.rows.every((r) => {
        for (let i = 0; i < r.length; i += 2) {
          if (r[i] && !_tbIsLegendKey(r[i])) return false;
        }
        return true;
      });
    if (looksLegend) {
      const pairs = [];
      for (const r of b.rows) {
        for (let i = 0; i + 1 < r.length; i += 2) {
          if (r[i] || r[i + 1]) pairs.push([r[i], r[i + 1]]);
        }
      }
      return pairs
        .map(
          ([k, v]) =>
            `<div class="fm-tp-leg">` +
            `<span class="fm-tp-leg-k">${esc(k)}</span>` +
            `<span>${esc(v)}</span></div>`
        )
        .join('');
    }
  }

  const rows = b.rows
    .map((r, ri) => {
      const cells = [];
      for (let i = 0; i < cols; i++) {
        cells.push(
          `<span class="fm-tp-td${ri === 0 ? ' fm-tp-th' : ''}">` +
            `${esc(r[i] || '')}</span>`
        );
      }
      return `<div class="fm-tp-tr">${cells.join('')}</div>`;
    })
    .join('');
  return `<div class="fm-tp-table" style="--cols:${cols}">${rows}</div>`;
}

/**
 * One chapter to HTML.
 * @param {TypedChapter} ch
 * @param {TypedBlockOpts} [opts]
 * @returns {string}
 */
function renderTpChapter(ch, opts = {}) {
  const head = ch.heading
    ? `<div class="fm-tp-h">${esc(ch.heading)}</div>`
    : '';
  const items =
    ch.blocks ||
    (ch.paras || []).map((p) =>
      p.startsWith('• ') ? { t: 'bullet', s: p.slice(2) } : { t: 'p', s: p }
    );
  const body = items.map((b) => renderTpBlock(b, opts)).join('');
  return `<div class="fm-tp-chap">${head}${body}</div>`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { renderTpBlock, renderTpChapter };
}
