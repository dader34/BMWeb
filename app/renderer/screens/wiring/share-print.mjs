/**
 * @file Wiring Share (copy the deep link) and Print.
 */

import { dispChassis, printDoc, printHtml, printSvg } from './shell.mjs';

/** "Copied" confirmation time, ms. */
export const WIRING_COPY_FLASH_MS = 1600;
/** Width-to-height ratio per print slice. */
export const WIRING_PRINT_SLICE_ASPECT = 1.8;
export const WIRING_PRINT_MAX_SLICES = 3;
/** Slice overlap, as a fraction of slice width. */
export const WIRING_PRINT_SLICE_OVERLAP = 0.03;

/**
 * A Share button.
 * @param {boolean} classic - Use the classic button style.
 * @returns {HTMLButtonElement}
 */
export function wiringShareButton(classic) {
  const share = document.createElement('button');
  share.className = (classic ? 'wds-btn' : 'btn wiring-fit') + ' wiring-share';
  share.textContent = 'Share';
  share.title = 'Copy a link to this document';
  share.onclick = () => wiringShareCurrent(share);
  return share;
}

/**
 * Copy text to the clipboard, with a textarea fallback.
 * @param {string} text
 * @returns {Promise<boolean>} Whether it worked.
 */
export async function wiringCopyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* try the fallback */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * Copy the current URL (the document's deep link) and flash the button.
 * @param {HTMLButtonElement | null} btn
 * @returns {Promise<void>}
 */
export async function wiringShareCurrent(btn) {
  const ok = await wiringCopyText(location.href);
  if (!btn) return;
  const original = btn.textContent;
  btn.textContent = ok ? '✓ Copied' : 'Copy failed';
  btn.classList.toggle('copied', ok);
  clearTimeout(btn._copyTimer);
  btn._copyTimer = setTimeout(() => {
    btn.textContent = original;
    btn.classList.remove('copied');
  }, WIRING_COPY_FLASH_MS);
}

/**
 * Print section for a schematic; wide ones are cut into overlapping slices.
 * @param {SVGSVGElement} svg
 * @returns {{html: string}}
 */
export function wiringPrintSection(svg) {
  // a clone at the unzoomed view
  const clone = svg.cloneNode(true);
  if (clone.dataset.homeViewbox)
    clone.setAttribute('viewBox', clone.dataset.homeViewbox);
  clone.removeAttribute('style');
  const vb = (clone.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const aspect = vb.length === 4 && vb[3] > 0 ? vb[2] / vb[3] : 1;
  const slices = Math.min(
    WIRING_PRINT_MAX_SLICES,
    Math.max(1, Math.round(aspect / WIRING_PRINT_SLICE_ASPECT))
  );
  if (slices <= 1) return printSvg(clone.outerHTML);
  const w = vb[2] / slices,
    pad = w * WIRING_PRINT_SLICE_OVERLAP;
  const parts = [];
  for (let i = 0; i < slices; i++) {
    const s = clone.cloneNode(true);
    const x0 = Math.max(vb[0], vb[0] + i * w - pad);
    const x1 = Math.min(vb[0] + vb[2], vb[0] + (i + 1) * w + pad);
    s.setAttribute('viewBox', `${x0} ${vb[1]} ${x1 - x0} ${vb[3]}`);
    s.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    parts.push(`<figure class="pr-fig pr-fig-svg">${s.outerHTML}</figure>`);
  }
  return { html: parts.join('') };
}

/**
 * Print the open diagram (whole, unzoomed) or description.
 * @param {string} chassisId
 * @returns {void}
 */
export function printWiring(chassisId) {
  const stage = document.querySelector('.wiring-stage');
  const svg = stage && stage.querySelector('svg');
  const doc = document.querySelector('.wiring-doc');
  const title = document.querySelector('.wiring-title');
  const kind = document.querySelector('.wiring-kind');
  const titleText = (title && title.textContent) || 'Wiring diagram';
  const kindText = (kind && kind.textContent) || 'Wiring diagram';

  let section;
  if (svg) section = wiringPrintSection(svg);
  else if (doc)
    section = printHtml(doc.innerHTML);
  else section = printHtml('');

  printDoc({
    title: titleText,
    meta: [
      ['Vehicle', dispChassis(chassisId)],
      ['Type', kindText],
    ],
    sections: [section],
    landscape: !!svg,
    footer: `BMWeb · ${dispChassis(chassisId)} · printed ${new Date().toLocaleDateString()}`,
  });
}
