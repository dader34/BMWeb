/**
 * @file Tuning screen: the shared XDF definition library, matching a loaded
 * BIN against it, and a browser by ECU.
 *
 * - A match needs evidence from the image; BIN size alone is never a match.
 * - Never load a definition without the user confirming.
 */

/* exported tnOfferDefinitionFor, tnOpenXdfBrowser, tnApplyDefinition */

/**
 * @typedef {Object} XdfIndexEntry
 * One definition as the library's index.json lists it.
 * @property {string} file - File name on the mirror.
 * @property {string} [title]
 * @property {string} [ecu]
 * @property {string} [software] - Version string that must appear in the image.
 * @property {number} [binSize] - Image length it fits.
 * @property {number} [bytes] - .xdf file size.
 * @property {number} [items]
 * @property {string} [author]
 * @property {number} [baseOffset]
 * @property {number} [identityOffset] - Identity block offset (else baseOffset).
 * @property {number} [identityLength]
 * @property {boolean} [identityReversed] - Reversed ASCII digits.
 * @property {string[]} [knownParts] - Known chip numbers.
 * @property {string} [identityPattern] - Part number regex.
 * @property {number} [regionSize]
 */

/**
 * @typedef {Object} XdfMatch
 * @property {XdfIndexEntry} def
 * @property {string} ident - Trimmed identity string from the image.
 * @property {boolean} confirmed - Always true.
 * @property {'software'|'part'|'pattern'} via - What confirmed it.
 */

const TN_IDENTITY_LEN = 24;
const TN_IDENTITY_REVERSED_LEN = 10;

/**
 * Fetch the library index: the local copy, else the first mirror that answers.
 * @returns {Promise<{ base: string, index: { definitions: XdfIndexEntry[] } }|null>}
 */
async function tnFetchXdfIndex() {
  const web = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  const local = `${web}/data/tuning/xdf/`;
  try {
    const r = await fetch(local + 'index.json');
    if (r && r.ok) {
      const j = await r.json();
      if (j && Array.isArray(j.definitions)) return { base: local, index: j };
    }
  } catch (e) {
    /* no local copy */
  }
  for (const base of XDF_MIRRORS) {
    try {
      const r = await fetch(base + 'index.json', { cache: 'no-store' });
      if (!r.ok) continue;
      const j = await r.json();
      if (j && Array.isArray(j.definitions)) return { base, index: j };
    } catch (e) {
      /* try the next mirror */
    }
  }
  return null;
}

/**
 * Read an ASCII identity block; non-printable bytes become spaces.
 * @param {Uint8Array} bin
 * @param {number} offset
 * @param {number} [len]
 * @returns {string}
 */
function tnIdentityAt(bin, offset, len = TN_IDENTITY_LEN) {
  if (!bin || offset < 0 || offset + 2 > bin.length) return '';
  let out = '';
  const end = Math.min(bin.length, offset + len);
  for (let i = offset; i < end; i++) {
    const b = bin[i];
    out += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ' ';
  }
  return out;
}

/**
 * Read a chip number stored as reversed ASCII digits (older DME images).
 * @param {Uint8Array} bin
 * @param {number} offset
 * @param {number} [len]
 * @returns {string}
 */
function tnIdentityAtReversed(bin, offset, len = TN_IDENTITY_REVERSED_LEN) {
  const fwd = tnIdentityAt(bin, offset, len);
  return fwd.split('').reverse().join('');
}

/**
 * Index entries the image confirms, strongest evidence first.
 * @param {Uint8Array} bin
 * @param {XdfIndexEntry[]} defs
 * @returns {XdfMatch[]}
 */
function tnMatchDefinitions(bin, defs) {
  const out = [];
  for (const d of defs) {
    if (!d || typeof d.binSize !== 'number') continue;
    if (d.binSize !== bin.length) continue;
    const at = d.identityOffset != null ? d.identityOffset : d.baseOffset || 0;
    const identLen =
      typeof d.identityLength === 'number' ? d.identityLength : TN_IDENTITY_LEN;
    const ident = d.identityReversed
      ? tnIdentityAtReversed(bin, at, identLen)
      : tnIdentityAt(bin, at, identLen);
    // Evidence, strongest first: software string, known chip, part number shape.
    const trimmed = ident.trim();
    let confirmed = false;
    let via = '';
    if (d.software && ident.includes(d.software)) {
      confirmed = true;
      via = 'software';
    } else if (Array.isArray(d.knownParts) && d.knownParts.includes(trimmed)) {
      confirmed = true;
      via = 'part';
    } else if (
      d.identityPattern &&
      new RegExp(d.identityPattern).test(trimmed)
    ) {
      confirmed = true;
      via = 'pattern';
    }
    if (!confirmed) continue;
    out.push({ def: d, ident: trimmed, confirmed, via });
  }
  const rank = (h) => (h.via === 'pattern' ? 1 : 2);
  out.sort((a, b) => rank(b) - rank(a));
  return out;
}

/**
 * Body of the "Definition found" prompt.
 * @param {XdfMatch} best
 * @returns {string} HTML.
 */
function tnMatchPromptHtml(best) {
  const d = best.def;
  const sizeKb = tnDefSizeLabel(d.bytes);
  const chip = esc(best.ident.slice(0, 20));
  let evidence;
  if (best.via === 'software')
    evidence = `software <code>${esc(d.software)}</code>`;
  else if (best.ident) evidence = `chip <code>${chip}</code>`;
  else evidence = `${esc(d.items || '?')} items`;
  let verdict;
  if (best.via === 'pattern') {
    verdict =
      `<div class="tn-match-warn">⚠ this looks like the right DME ` +
      `family — part number <code>${chip}</code> ` +
      `reads where this definition expects one, but it is not a chip ` +
      `we have seen. The addresses may not line up; check the maps ` +
      `look sane before editing.</div>`;
  } else {
    verdict =
      `<div class="tn-match-ok">✓ version confirmed in the image ` +
      `(<code>${chip}</code>)</div>`;
  }
  return (
    `<p>This image matches a definition in the shared library.</p>` +
    `<div class="tn-match">` +
    `<div><b>${esc(d.title || d.file)}</b></div>` +
    `<div class="tn-match-row">${esc(d.ecu || '')} · ${evidence} · ${sizeKb}</div>` +
    verdict +
    `</div>` +
    `<p class="tn-match-foot">Downloading ${sizeKb}. Nothing is uploaded.</p>`
  );
}

/**
 * Offer a matching definition for a loaded BIN; never load it silently.
 * @param {TuningEditor} ed
 * @param {Uint8Array} bin
 * @returns {Promise<void>}
 */
async function tnOfferDefinitionFor(ed, bin) {
  if (tuningState.def) return; // user already chose one
  if (!bin || typeof fetch !== 'function') return;
  let found;
  try {
    found = await tnFetchXdfIndex();
  } catch (e) {
    return;
  }
  if (!found) return;
  const hits = tnMatchDefinitions(bin, found.index.definitions);
  if (!hits.length) return;
  if (tuningState.def) return; // user loaded one meanwhile

  const best = hits[0];
  const ok = await confirmDialog({
    title: 'Definition found',
    body: tnMatchPromptHtml(best),
    confirmLabel: 'Load definition',
    cancelLabel: 'Not now',
    // pattern-only match proves the family, not the chip
    danger: best.via === 'pattern',
  });
  if (!ok) return;

  await tnDownloadDefinition(ed, found.base, best.def.file);
}

/**
 * One browser row.
 * @param {XdfIndexEntry} d
 * @returns {string} HTML.
 */
function tnXdfBrowserRow(d) {
  const bin =
    d.regionSize >= 1048576 || d.binSize >= 1048576 ? '1 MB image' : '';
  return (
    `<button class="tn-xdfb-row" data-file="${esc(d.file)}">` +
    `<span class="tn-xdfb-title">${esc(d.title || d.file)}</span>` +
    `<span class="tn-xdfb-meta">` +
    (d.software ? `sw <code>${esc(d.software)}</code> · ` : '') +
    (d.items ? `${esc(d.items)} params · ` : '') +
    `${tnDefSizeLabel(d.bytes)}${bin ? ' · ' + bin : ''}` +
    (d.author ? ` · ${esc(d.author)}` : '') +
    `</span></button>`
  );
}

/**
 * Open the library browser, grouped by ECU.
 * @param {TuningEditor} ed
 * @returns {Promise<void>}
 */
async function tnOpenXdfBrowser(ed) {
  const { overlay, close } = openModal(
    `<div class="modal tn-xdfb" role="dialog" aria-modal="true">
         <div class="modal-title">Definition library</div>
         <input class="tn-xdfb-search" type="search"
                placeholder="Filter by ECU, software or file name…" aria-label="Filter definitions" />
         <div class="tn-xdfb-list" id="tn-xdfb-list">
           <div class="tn-xdfb-loading"><span class="wiring-spinner"></span> loading the shared library…</div>
         </div>
         <div class="modal-actions">
           <button class="btn modal-cancel">Close<span class="modal-key">Esc</span></button>
         </div>
       </div>`
  );
  const listEl = overlay.querySelector('#tn-xdfb-list');
  const searchEl = overlay.querySelector('.tn-xdfb-search');
  overlay.querySelector('.modal-cancel').onclick = () => close();

  const found = await tnFetchXdfIndex().catch(() => null);
  if (!found) {
    listEl.innerHTML =
      `<div class="tn-xdfb-empty">Could not reach the definition library. ` +
      `Check your connection, or load a .xdf file directly.</div>`;
    return;
  }
  const defs = (found.index.definitions || [])
    .slice()
    .sort(
      (a, b) =>
        String(a.ecu || '').localeCompare(String(b.ecu || '')) ||
        String(a.title || a.file).localeCompare(String(b.title || b.file))
    );

  function render(filter) {
    const q = (filter || '').trim().toLowerCase();
    const shown = defs.filter(
      (d) =>
        !q ||
        `${d.ecu} ${d.title} ${d.file} ${d.software || ''} ${d.author || ''}`
          .toLowerCase()
          .includes(q)
    );
    if (!shown.length) {
      listEl.innerHTML = `<div class="tn-xdfb-empty">No definitions match “${esc(filter)}”.</div>`;
      return;
    }
    let html = '';
    let group = null;
    for (const d of shown) {
      const ecu = d.ecu || 'Other';
      if (ecu !== group) {
        group = ecu;
        html += `<div class="tn-xdfb-group">${esc(ecu)}</div>`;
      }
      html += tnXdfBrowserRow(d);
    }
    listEl.innerHTML = html;
    listEl.querySelectorAll('.tn-xdfb-row').forEach((row) => {
      row.onclick = async () => {
        row.classList.add('loading');
        const ok = await tnDownloadDefinition(ed, found.base, row.dataset.file);
        if (ok) close();
        else row.classList.remove('loading');
      };
    });
  }

  render('');
  searchEl.oninput = () => render(searchEl.value);
  searchEl.focus();
}

/**
 * Refresh the editor after a definition is adopted.
 * @param {TuningEditor} ed
 * @returns {void}
 */
function tnApplyDefinition(ed) {
  tnBuildCoverage();
  tnSaveSoon();
  tnRenderDefs(ed);
  ed.hex.refresh();
  tnUpdateStatus(ed);
}

/**
 * Fetch a .xdf from a mirror and open it.
 * @param {TuningEditor} ed
 * @param {string} base - Mirror base URL.
 * @param {string} file
 * @returns {Promise<boolean>} Whether it loaded.
 */
async function tnDownloadDefinition(ed, base, file) {
  ed.els.status.textContent = `downloading ${file}…`;
  try {
    const r = await fetch(base + file, { cache: 'no-store' });
    if (!r.ok) throw new Error(`mirror returned ${r.status}`);
    const text = await r.text();
    tnAdoptDefinition(window.XDF.parseXdf(text), text, file);
    tnApplyDefinition(ed);
    return true;
  } catch (e) {
    ed.els.status.textContent = `could not load ${file}: ${e.message}`;
    return false;
  }
}
