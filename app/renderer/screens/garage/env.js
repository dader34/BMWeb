/**
 * @file Draws a fault's freeze frame under its row, with range flags.
 */

/* exported garageAttachEnv, garageEnvRowHtml, garageEnvSummary */

/**
 * The freeze-frame block for one fault, or ''.
 * @param {object} code - The fault with its detail merged in.
 * @param {object} [ctx] - {screens}: the module's IR.
 * @returns {string} markup
 */
function garageEnvRowHtml(code, ctx) {
  const checks =
    typeof garageEnvChecks === 'function' ? garageEnvChecks(code, ctx) : [];
  if (!checks.length) return '';
  const items = checks
    .map((f) => {
      const label =
        typeof envLabel === 'function' ? envLabel(f.label) : f.label;
      const value =
        typeof envValueText === 'function'
          ? envValueText(f.value, f.unit)
          : `${f.value} ${f.unit}`.trim();
      const w = f.warn;
      return (
        `<span class="garage-env${w ? ' garage-env-' + w.level : ''}"${
          w ? ` title="${esc(w.text)}"` : ''
        }>` +
        `<span class="garage-env-k">${esc(label)}</span>` +
        `<span class="garage-env-v">${esc(value)}</span>` +
        (w ? `<span class="garage-env-flag">${esc(w.source)}</span>` : '') +
        `</span>`
      );
    })
    .join('');
  // Each warning reason once.
  const why = [
    ...new Map(
      checks.filter((f) => f.warn).map((f) => [f.warn.text, f.warn])
    ).values(),
  ]
    .map(
      (w) =>
        `<div class="garage-env-why garage-env-why-${esc(w.level)}">${esc(w.text)}</div>`
    )
    .join('');
  return `<div class="garage-envrow">${items}${why}</div>`;
}

/**
 * Adds each fault's freeze frame under its rendered detail row, matched by order.
 * @param {HTMLElement} el - Where the report was drawn.
 * @param {object} report
 * @param {object} [ctx] - {screensFor}: async lookup of a module's IR.
 * @returns {Promise<void>}
 */
async function garageAttachEnv(el, report, ctx) {
  if (!el || !report || typeof garageEnvChecks !== 'function') return;
  const c = ctx || {};
  const mods = (report.modules || []).filter((m) => (m.codes || []).length);
  const blocks = [...el.querySelectorAll('.quick-detail')];
  let bi = 0;
  for (const m of mods) {
    const block = blocks[bi++];
    if (!block) break;
    const screens = c.screensFor ? await c.screensFor(m.sgbd) : null;
    const rows = [...block.querySelectorAll('.quick-detail-row')];
    rows.forEach((row, i) => {
      const code = m.codes[i];
      if (!code) return;
      const html = garageEnvRowHtml(code, { screens });
      if (!html) return;
      row.insertAdjacentHTML('afterend', html);
    });
  }
}

/**
 * Whether a fault recurred between two reads, and which freeze-frame values changed.
 * @param {object} a - Older.
 * @param {object} b - Newer.
 * @returns {{recurred: boolean, changed: string[]}}
 */
function garageEnvSummary(a, b) {
  const keys = typeof garageEnvKeys === 'function' ? garageEnvKeys : null;
  if (!keys) return { recurred: false, changed: [] };
  const A = new Map(keys(a || {}).map((f) => [f.label, f.value]));
  const B = new Map(keys(b || {}).map((f) => [f.label, f.value]));
  const changed = [];
  for (const [k, v] of B) if (A.has(k) && A.get(k) !== v) changed.push(k);
  // A higher occurrence count means it was logged again.
  const countA = Number(a && (a.F_HFK != null ? a.F_HFK : a.F_LZ));
  const countB = Number(b && (b.F_HFK != null ? b.F_HFK : b.F_LZ));
  const counted = isFinite(countA) && isFinite(countB) && countB > countA;
  return { recurred: counted || changed.length > 0, changed };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { garageEnvRowHtml, garageAttachEnv, garageEnvSummary };
}
