/**
 * @file The fault detail modal: ISTA's service document, the component's
 * diagnostic procedure, and a printable sheet of both.
 */

/* exported openFaultModal */

/**
 * Service-document fields in display order: [FaultInfo key, label].
 * @type {[string, string][]}
 */
const LOOKUP_INFO_FIELDS = [
  ['description', 'Description'],
  ['setCondition', 'Set condition'],
  ['monitoring', 'Monitoring'],
  ['timeCondition', 'Time condition'],
  ['terminal', 'Terminal'],
  ['impact', 'Fault impact'],
  ['warningLamp', 'Warning lamp'],
  ['ccMessage', 'CC message'],
  ['serviceMeasure', 'Service measure'],
  ['serviceNote', 'Service note'],
  ['breakdownNote', 'Breakdown note'],
  ['driverInfo', 'Driver info'],
];

/**
 * The non-empty service-document fields, in display order.
 * @param {FaultInfo} info
 * @returns {[string, string][]} [label, text] pairs
 */
function lookupInfoRows(info) {
  return LOOKUP_INFO_FIELDS.filter(
    ([k]) => info[k] && String(info[k]).trim()
  ).map(([k, label]) => [label, String(info[k])]);
}

/**
 * The service document as a key/value grid.
 * @param {FaultInfo|null} info
 * @returns {string} HTML, '' when empty
 */
function lookupInfoTable(info) {
  if (!info) return '';
  const rows = lookupInfoRows(info)
    .map(
      ([label, text]) =>
        `<div class="fi-k">${esc(label)}</div>` +
        `<div class="fi-v">${esc(text).replace(/\n/g, '<br>')}</div>`
    )
    .join('');
  return rows ? `<div class="fi-grid">${rows}</div>` : '';
}

/**
 * The component's ISTA procedure as a collapsible section.
 * @param {IstaTestDoc|null} doc
 * @returns {string} HTML, '' when there is no procedure
 */
function lookupTestPlanSection(doc) {
  if (!doc || !doc.chapters || !doc.chapters.length) return '';
  const chapters = doc.chapters
    .map((ch) => renderTpChapter(ch, { legend: true }))
    .join('');
  return `<details class="fm-tp" open>
        <summary class="fm-tp-sum">Diagnostic procedure${
          doc.title ? ` · ${esc(doc.title)}` : ''
        }</summary>
        <div class="fm-tp-body">${chapters}</div>
      </details>`;
}

/**
 * Show ISTA detail for the clicked fault.
 * @param {string} code - the fault code
 * @param {string} clickedName - the clicked row's label, used as the title
 * @param {string} sgbd - the row's module
 * @returns {Promise<void>}
 */
async function openFaultModal(code, clickedName, sgbd) {
  const hex = String(code).toUpperCase();
  const meta = (window.BMW_FAULT_META && window.BMW_FAULT_META[hex]) || {};
  const pcodes = meta.pcodes || [];
  const picked = lookupPickVariant(
    lookupVariantsFor(code),
    sgbd,
    clickedName || ''
  );
  const title = clickedName || picked?.name || '';

  const pcodeBar = pcodes.length
    ? `<div class="fm-pcodes">${pcodes.map((p) => `<span class="fm-pcode">${esc(p)}</span>`).join('')}</div>`
    : '';
  // shareable link while open
  setDtcParam(hex, sgbd, title);
  const { overlay, close } = openModal(
    `
      <div class="modal fault-modal" role="dialog" aria-modal="true">
        <div class="fm-head">
          <div class="fm-code">${esc(hex)}</div>
          <div class="fm-title">${esc(title)}</div>
          <button class="fm-print" aria-label="Print" title="Print this fault and its diagnostic plan">Print</button>
          <button class="fm-close" aria-label="Close">✕</button>
        </div>
        ${pcodeBar}
        <div class="fm-body" id="fm-body"><div class="fm-loading">Loading service data…</div></div>
      </div>`,
    { backdropValue: null, onClose: () => setDtcParam(null) }
  );
  overlay.querySelector('.fm-close').onclick = () => close();

  if (typeof loadFaultInfo === 'function') await loadFaultInfo();
  if (!document.body.contains(overlay)) return; // closed while loading

  const info =
    picked && picked.info != null && typeof faultInfoFor === 'function'
      ? faultInfoFor(code, picked.info)
      : null;
  const body = overlay.querySelector('#fm-body');
  body.innerHTML =
    lookupInfoTable(info) ||
    '<div class="fm-noinfo">No service document for this fault.</div>';

  // print from the data, with whatever has loaded
  let istaDoc = null;
  overlay.querySelector('.fm-print').onclick = () =>
    printFaultDetail(hex, title, pcodes, info, istaDoc);

  // the component procedure loads in the background
  const tpSlot = document.createElement('div');
  tpSlot.className = 'fm-tp-slot';
  body.appendChild(tpSlot);
  loadIstaTests().then(() => {
    if (!document.body.contains(overlay)) return; // closed while loading
    const doc = istaTestFor(title);
    if (doc) {
      istaDoc = doc;
      tpSlot.innerHTML = lookupTestPlanSection(doc);
    }
  });
}

/**
 * A chapter's typed blocks, also from the older flat `paras` shape.
 * @param {IstaChapter} ch
 * @returns {{ t: string, s?: string }[]}
 */
function lookupChapterBlocks(ch) {
  return (
    ch.blocks ||
    (ch.paras || []).map((p) =>
      p.startsWith('• ') ? { t: 'bullet', s: p.slice(2) } : { t: 'p', s: p }
    )
  );
}

/**
 * Print a fault with its service fields and diagnostic procedure.
 * @param {string} hex - the fault code
 * @param {string} title - the fault name
 * @param {string[]} pcodes - SAE P-codes
 * @param {FaultInfo|null} info
 * @param {IstaTestDoc|null} doc - the procedure, if loaded
 * @returns {void}
 */
function printFaultDetail(hex, title, pcodes, info, doc) {
  const sections = [];
  if (info) {
    const rows = lookupInfoRows(info);
    if (rows.length)
      sections.push(printTable(['Field', 'Detail'], rows, ['pr-mono', '']));
  }
  if (doc && doc.chapters && doc.chapters.length) {
    sections.push(
      printHeading(
        'Diagnostic procedure' + (doc.title ? ` · ${doc.title}` : '')
      )
    );
    for (const ch of doc.chapters) {
      if (ch.heading) sections.push(printHeading(ch.heading));
      sections.push(printBlocks(lookupChapterBlocks(ch)));
    }
  }
  if (!sections.length)
    sections.push(
      printHtml('<p class="pr-p">No service document for this fault.</p>')
    );
  printDoc({
    title: `${hex} · ${title}`,
    subtitle: pcodes && pcodes.length ? `P-codes: ${pcodes.join(', ')}` : '',
    sections,
    footer: `${APP_NAME} · Fault codes · printed ${new Date().toLocaleDateString()}`,
  });
}
