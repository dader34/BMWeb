/**
 * @file Repair instruction document model to HTML. No DOM.
 *
 * - Styled ISTA's way, scoped by `.ista-repair`.
 * - Each torque figure is its own table row, unit beside the number.
 */

/* exported repairDocHtml repairStepHtml repairHintHtml repairTorqueHtml */

/** Hint kind captions, most severe first. */
const REPAIR_HINT_LABELS = {
  danger: 'Danger',
  warning: 'Warning',
  caution: 'Caution',
  disposal: 'Disposal',
  install: 'Installation',
  before: 'Necessary preliminary work',
  note: 'Note',
};

/**
 * One hint call-out. Never reword, shorten or merge its text.
 * @param {object} hint - {kind, title, text}
 * @returns {string} HTML
 */
function repairHintHtml(hint) {
  if (!hint) return '';
  const kind = String(hint.kind || 'note');
  const label = hint.title || REPAIR_HINT_LABELS[kind] || 'Note';
  const lines = (hint.text || [])
    .map((t) => `<p class="rp-hint-p">${esc(t)}</p>`)
    .join('');
  if (!lines && !label) return '';
  return (
    `<div class="rp-hint rp-hint-${esc(kind)}">` +
    `<div class="rp-hint-title">${esc(label)}</div>` +
    lines +
    `</div>`
  );
}

/**
 * A step's tightening torques as tables: connection, screws, figures.
 * @param {Array<object>} torques
 * @returns {string} HTML
 */
function repairTorqueHtml(torques) {
  if (!torques || !torques.length) return '';
  const blocks = torques
    .map((t) => {
      const rows = [];
      for (const screw of t.screws || []) {
        const vals = screw.values || [];
        // One row per figure; thread named on the first.
        vals.forEach((v, i) => {
          const figure = [v.value, v.unit].filter(Boolean).join(' ');
          rows.push(
            `<tr>` +
              `<td class="rp-tq-thread">${i === 0 ? esc(screw.thread || '') : ''}</td>` +
              `<td class="rp-tq-note">${i === 0 ? esc(screw.note || '') : ''}</td>` +
              `<td class="rp-tq-kind">${esc(v.kind || 'Tightening torque')}</td>` +
              `<td class="rp-tq-val">${esc(figure)}</td>` +
              `</tr>`
          );
        });
        if (!vals.length)
          rows.push(
            `<tr><td class="rp-tq-thread">${esc(screw.thread || '')}</td>` +
              `<td class="rp-tq-note">${esc(screw.note || '')}</td>` +
              `<td class="rp-tq-kind"></td><td class="rp-tq-val"></td></tr>`
          );
      }
      if (!rows.length) return '';
      return (
        `<div class="rp-tq">` +
        (t.connection
          ? `<div class="rp-tq-head">${esc(t.connection)}</div>`
          : '') +
        `<table class="rp-tq-table"><tbody>${rows.join('')}</tbody></table>` +
        `</div>`
      );
    })
    .filter(Boolean);
  return blocks.join('');
}

/**
 * One numbered step: pictures, text, hints and torques.
 * @param {object} step
 * @param {number} n - number within its section
 * @param {string} chassis
 * @returns {string} HTML
 */
function repairStepHtml(step, n, chassis) {
  if (!step) return '';
  const pics = (step.pics || [])
    .map(
      (p) =>
        `<img class="rp-pic" loading="lazy" alt="Illustration for step ${n}" ` +
        `src="${esc(repairPicUrl(p))}">`
    )
    .join('');
  const text = (step.text || [])
    .map((t) => `<p class="rp-step-p">${esc(t)}</p>`)
    .join('');
  const hints = (step.hints || []).map(repairHintHtml).join('');
  const torques = repairTorqueHtml(step.torques);
  if (!pics && !text && !hints && !torques) return '';
  return (
    `<li class="rp-step">` +
    `<div class="rp-step-n">${n}</div>` +
    `<div class="rp-step-body">` +
    (pics ? `<div class="rp-pics">${pics}</div>` : '') +
    text +
    hints +
    torques +
    `</div></li>`
  );
}

/**
 * A whole document's body, without the title bar.
 * @param {object} doc - index entry
 * @param {object|null} body - null when it did not load
 * @param {string} chassis
 * @returns {string} HTML
 */
function repairDocHtml(doc, body, chassis) {
  const head =
    `<h2 class="rp-doc-h">` +
    (repairDocNumber(doc) ? `${esc(repairDocNumber(doc))} ` : '') +
    `${esc((doc && doc.title) || '(untitled)')}</h2>` +
    (doc && doc.unsure
      ? `<div class="rp-unsure">This document's applicability could not be ` +
        `read, so it is shown for every vehicle. Check that it matches this ` +
        `car before working to it.</div>`
      : '');
  if (!body)
    return (
      head +
      `<div class="rp-none">This document's body is not in this build.</div>`
    );

  const parts = [head];
  for (const h of body.hints || []) parts.push(repairHintHtml(h));
  for (const sec of body.sections || []) {
    const steps = (sec.steps || [])
      .map((s, i) => repairStepHtml(s, i + 1, chassis))
      .filter(Boolean)
      .join('');
    if (!steps) continue;
    const label = [sec.phase, sec.title].filter(Boolean).join(' -- ');
    parts.push(
      `<section class="rp-sec">` +
        (label ? `<div class="rp-sec-h">${esc(label)}</div>` : '') +
        `<ol class="rp-steps">${steps}</ol></section>`
    );
  }
  const drawn = parts.filter(Boolean).join('');
  return drawn === head
    ? head + `<div class="rp-none">This document has no steps.</div>`
    : drawn;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    REPAIR_HINT_LABELS,
    repairHintHtml,
    repairTorqueHtml,
    repairStepHtml,
    repairDocHtml,
  };
}
