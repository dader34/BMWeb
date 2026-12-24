// Theme-independent printing: screens hand printDoc() structured content,
// rendered into #pr-root with its own fixed light stylesheet; @media print
// shows only that. Section builders escape their inputs; printHtml() trusts
// its argument, so pass it only markup that is already escaped.

// ---- section builders ----

/**
 * One section of a print document.
 * @typedef {Object} PrintSection
 * @property {string} html - Escaped markup.
 * @property {boolean} [needsImages] - Wait for images to decode first.
 * @property {boolean} [avoidBreak] - Keep on one page when possible.
 */

/**
 * A typed content block (ISTA test plans).
 * @typedef {Object} PrintBlock
 * @property {'p'|'bullet'|'table'} t
 * @property {string} [s] - Paragraph or bullet text.
 * @property {string[][]} [rows] - First row is the header.
 */

/**
 * A figure section.
 * @param {string} url
 * @param {string} [alt]
 * @returns {PrintSection}
 */
function printImage(url, alt) {
  if (!url) return { html: '' };
  return {
    html: `<figure class="pr-fig"><img class="pr-img" src="${esc(url)}" alt="${esc(alt || '')}"></figure>`,
    needsImages: true,
  };
}

/**
 * An inline SVG figure section; the markup is trusted.
 * @param {string} svgMarkup
 * @returns {PrintSection}
 */
function printSvg(svgMarkup) {
  if (!svgMarkup) return { html: '' };
  return { html: `<figure class="pr-fig pr-fig-svg">${svgMarkup}</figure>` };
}

/**
 * A table section.
 * @param {string[]} headers - Empty for none.
 * @param {Array<Array<string|number|null>>} rows
 * @param {string[]} [colClasses] - Per-column class names.
 * @returns {PrintSection}
 */
function printTable(headers, rows, colClasses) {
  const cls = (i) =>
    colClasses && colClasses[i] ? ` class="${colClasses[i]}"` : '';
  const thead =
    headers && headers.length
      ? `<thead><tr>${headers.map((h, i) => `<th${cls(i)}>${esc(h)}</th>`).join('')}</tr></thead>`
      : '';
  const body = (rows || [])
    .map(
      (r) =>
        `<tr>${r.map((c, i) => `<td${cls(i)}>${esc(c == null ? '' : c)}</td>`).join('')}</tr>`
    )
    .join('');
  return {
    html: `<table class="pr-table">${thead}<tbody>${body}</tbody></table>`,
  };
}

/**
 * Typed blocks as print markup.
 * @param {PrintBlock[]} blocks
 * @returns {PrintSection}
 */
function printBlocks(blocks) {
  const one = (b) => {
    if (!b) return '';
    if (b.t === 'p') return `<p class="pr-p">${esc(b.s)}</p>`;
    if (b.t === 'bullet') return `<p class="pr-p pr-bullet">${esc(b.s)}</p>`;
    if (b.t === 'table' && b.rows && b.rows.length) {
      const cols = Math.max(...b.rows.map((r) => r.length));
      const rows = b.rows
        .map((r, ri) => {
          const cells = [];
          for (let i = 0; i < cols; i++) {
            cells.push(
              `<${ri === 0 ? 'th' : 'td'}>${esc(r[i] || '')}</${ri === 0 ? 'th' : 'td'}>`
            );
          }
          return `<tr>${cells.join('')}</tr>`;
        })
        .join('');
      return `<table class="pr-table pr-table-grid">${rows}</table>`;
    }
    return '';
  };
  return { html: (blocks || []).map(one).join('') };
}

/**
 * A chapter heading section.
 * @param {string} text
 * @returns {PrintSection}
 */
function printHeading(text) {
  return { html: `<h2 class="pr-h2">${esc(text)}</h2>` };
}

/**
 * A section of already-escaped markup. Trusted input only.
 * @param {string} html
 * @returns {PrintSection}
 */
function printHtml(html) {
  return { html: html || '' };
}

// ---- the document ----

/** Print stylesheet. @type {string} */
const PRINT_CSS = `
  #pr-root { display: none; }
  @media print {
    @page { margin: 8mm; }
    /* Only take over the sheet when WE built a print document (body.pr-active,
       set while #pr-root is mounted). Otherwise a bare Cmd+P prints the normal
       page rather than a blank one -- the hide-everything rule below would blank
       any screen that has no print handler. */
    /* The app runs as a fixed-viewport SPA (html/body are height:100% and
       overflow:hidden). Left as-is that clips the print to a SINGLE page -- a
       long table just gets cut off with no page 2. Release the height/overflow
       so content flows and paginates across sheets. */
    html, body.pr-active {
      height: auto !important; min-height: 0 !important;
      overflow: visible !important; position: static !important;
      background: #fff !important;
    }
    body.pr-active > *:not(#pr-root) { display: none !important; }
    body.pr-active #pr-root {
      display: block !important; position: static !important;
      height: auto !important; max-height: none !important; overflow: visible !important;
      color: #14181d; background: #fff;
      font: 13px/1.45 -apple-system, "Helvetica Neue", Arial, sans-serif;
    }
    #pr-root * { box-sizing: border-box; }
    .pr-head { border-bottom: 2px solid #14181d; padding-bottom: 9px; margin-bottom: 14px; }
    .pr-title { font-size: 20px; font-weight: 800; letter-spacing: .01em; margin: 0; }
    .pr-subtitle { color: #555; font-size: 12.5px; margin-top: 3px; }
    .pr-meta { margin-top: 9px; display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 11px; color: #333; }
    .pr-meta b { color: #14181d; font-weight: 700; }
    .pr-section { margin: 0 0 14px; }
    .pr-section.avoid-break { page-break-inside: avoid; }
    .pr-h2 { font-size: 14px; font-weight: 700; margin: 14px 0 6px;
             border-left: 4px solid #c0392b; padding-left: 8px; page-break-after: avoid; }
    /* figures: never overflow the sheet; a big diagram scales down to fit */
    .pr-fig { margin: 0 0 12px; text-align: center; page-break-inside: avoid; }
    /* fill the sheet width: ETK exploded views are small rasters, so let them
       scale up to the content width -- bigger and a touch soft reads far better
       on paper than tiny and sharp. Cap the height so a tall diagram still fits. */
    .pr-img { width: 100%; max-height: 21cm; height: auto; object-fit: contain; }
    .pr-fig-svg svg { width: 100% !important; height: auto !important; max-height: 17cm; }
    .pr-fig-svg { border: 1px solid #999; padding: 4mm; }
    /* tables: a long table paginates; its header repeats atop each page */
    .pr-table { width: 100%; border-collapse: collapse; font-size: 12px; }
    .pr-table thead { display: table-header-group; }
    /* The fault report drives every module table from ONE shared <colgroup>
       (screens/sweep/report.js faultColumns). table-layout:fixed makes the
       browser honour those widths exactly instead of auto-sizing per block, so
       Code/Type/Count/State sit at the same x-position in every module table
       and on every printed page. Description takes the remaining width. */
    .pr-fault-table { table-layout: fixed; }
    .pr-fault-table td, .pr-fault-table th { overflow-wrap: anywhere; }
    /* a fault row and its freeze-frame row must not split across a page */
    .pr-faultrow, .pr-envtr { page-break-inside: avoid; break-inside: avoid; }
    .pr-table th { text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: .04em;
                   color: #666; border-bottom: 1px solid #bbb; padding: 4px 6px; }
    .pr-table td { padding: 4px 6px; border-bottom: 1px solid #e4e4e4; vertical-align: top; }
    .pr-table tr { page-break-inside: avoid; }
    .pr-mono { font: 600 11.5px "SF Mono", Menlo, Consolas, monospace; white-space: nowrap; }
    /* a code cell carrying its raw fault word on a second line: pre-line keeps
       the newline the caller put in, which plain .pr-mono would collapse */
    .pr-code2 { font: 600 11.5px "SF Mono", Menlo, Consolas, monospace;
                white-space: pre-line; line-height: 1.35;
                width: 128px; max-width: 128px; overflow-wrap: anywhere; }
    .pr-num { text-align: right; white-space: nowrap; }
    .pr-table-grid { margin: 6px 0; border: 1px solid #ccc; }
    .pr-table-grid th, .pr-table-grid td { border: 1px solid #ddd; padding: 3px 6px; }
    .pr-table-grid th { background: #f3f3f3; }
    /* freeze-frame snapshot under a fault table: a two-column key/value list
       that flows into as many columns as the page width allows, so eight values
       take a few lines instead of a full page of near-empty rows */
    .pr-env { margin: 4px 0 10px; padding: 5px 8px; border-left: 3px solid #bbb;
              background: #fafafa; page-break-inside: avoid; break-inside: avoid;
              display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px 22px; }
    /* env grid riding inside the fault table, under its own code's row */
    .pr-envtr td { padding: 0 0 8px; border-bottom: 1px solid #e4e4e4; }
    .pr-envtr .pr-env { margin: 2px 0 0; }
    .pr-env-head { grid-column: 1 / -1; font-size: 9.5px; text-transform: uppercase;
                   letter-spacing: .05em; color: #777; margin-bottom: 3px; }
    /* each label:value pair is its own two-track sub-grid, so the value can
       never drop onto a line of its own away from its label */
    .pr-env-row { display: grid; grid-template-columns: auto 1fr; align-items: baseline;
                  column-gap: 10px; min-width: 0; padding: 1px 0; font-size: 11px;
                  page-break-inside: avoid; break-inside: avoid; }
    .pr-env-k { color: #555; white-space: nowrap; }
    .pr-env-v { font: 600 11px "SF Mono", Menlo, Consolas, monospace; color: #14181d;
                text-align: right; overflow-wrap: anywhere; }
    /* a module screen: INPA's 80-column grid as printed text, or its rows */
    .pr-screen { font: 10.5px/1.35 "SF Mono", Menlo, Consolas, monospace; white-space: pre;
                 margin: 0; padding: 8px 10px; border: 1px solid #ccc; background: #fafafa;
                 color: #14181d; overflow: hidden; }
    .pr-screen-table td { font-size: 12px; }
    .pr-screen-table td:first-child { width: 46%; color: #333; }
    .pr-screen-table .pr-unit { color: #666; white-space: nowrap; }
    .pr-screen-table .pr-note { color: #555; padding-top: 6px; }
    .pr-screen-table tr.pr-band td { border-top: 2px solid #ddd; padding-top: 7px; }
    /* the F-key bar under a printed screen: ten slots, a Shift row when needed */
    .pr-keys { margin: 6px 0 0; }
    .pr-fkeys { display: grid; grid-template-columns: repeat(10, minmax(0, 1fr)); gap: 4px; margin-top: 4px; }
    .pr-fkey { display: flex; flex-direction: column; gap: 1px; min-height: 30px; padding: 4px 5px;
               border: 1px solid #ccc; border-radius: 4px; background: #fafafa; min-width: 0; }
    .pr-fkey.empty { background: #fff; border-color: #e2e2e2; }
    .pr-fkey-k { font: 600 8.5px "SF Mono", Menlo, Consolas, monospace; color: #777; }
    .pr-fkey-l { font-size: 10px; font-weight: 600; line-height: 1.2; overflow-wrap: anywhere; }
    .pr-fkey-s { font-size: 8.5px; color: #666; line-height: 1.2; overflow-wrap: anywhere; }
    /* the INPA layout's bar: key numbers over flat boxes, captions centred */
    .pr-ikeys { margin-top: 6px; }
    .pr-ikey-nums, .pr-ikey-btns { display: grid; grid-template-columns: repeat(10, minmax(0, 1fr)); gap: 4px; }
    .pr-ikey-num { font: 700 8.5px -apple-system, "Helvetica Neue", Arial, sans-serif; color: #888; text-align: center; line-height: 12px; }
    .pr-ikey { display: block; height: 22px; line-height: 22px; padding: 0 3px; border: 1px solid #bbb; border-radius: 3px;
               background: #f3f3f3; font-size: 10px; font-weight: 700; text-align: center; white-space: nowrap;
               overflow: hidden; text-overflow: ellipsis; min-width: 0; }
    .pr-ikey.empty { background: #fff; border-color: #e2e2e2; }
    /* text blocks */
    .pr-p { margin: 0 0 6px; }
    .pr-bullet { padding-left: 16px; position: relative; }
    .pr-bullet::before { content: "•"; position: absolute; left: 4px; color: #c0392b; }
    .pr-footer { margin-top: 16px; padding-top: 8px; border-top: 1px solid #ddd;
                 font-size: 10px; color: #999; }
  }`;

/**
 * Add the print stylesheet once.
 * @returns {void}
 */
function ensurePrintCss() {
  if (document.getElementById('pr-css')) return;
  const s = document.createElement('style');
  s.id = 'pr-css';
  s.textContent = PRINT_CSS;
  document.head.appendChild(s);
}

/**
 * Open the browser's print dialog.
 * @returns {Promise<void>} Settled at once.
 */
function triggerPrint() {
  window.print();
  return Promise.resolve();
}

/**
 * What a screen hands printDoc().
 * @typedef {Object} PrintDocOptions
 * @property {string} [title] - Defaults to the app name.
 * @property {string} [subtitle]
 * @property {Array<[string, string]>} [meta] - Key/value chips.
 * @property {Array<PrintSection|string>} [sections] - Falsy entries skipped.
 * @property {string|null} [footer] - Defaults to app and date.
 * @property {boolean} [landscape]
 * @property {() => void} [onReady] - After images decode, before the dialog.
 */

/** How long the print document stays where the browser has no afterprint, in ms. */
const PRINT_NO_EVENT_MS = 60000;

/** @type {(() => void)|null} removes the print document now on the page */
let printCleanup = null;

/**
 * Build the print document, print it, then remove it.
 * @param {PrintDocOptions} opts
 * @returns {Promise<void>}
 */
function printDoc(opts) {
  ensurePrintCss();
  const o = opts || {};
  const sections = (o.sections || []).filter(Boolean);
  const bodyHtml = sections
    .map((sec) => {
      const inner = typeof sec === 'string' ? sec : sec.html || '';
      if (!inner) return '';
      return `<section class="pr-section${sec.avoidBreak ? ' avoid-break' : ''}">${inner}</section>`;
    })
    .join('');

  const meta = (o.meta || [])
    .filter(Boolean)
    .map(([k, v]) => `<span>${esc(k)} <b>${esc(v)}</b></span>`)
    .join('');
  const app = typeof APP_NAME === 'string' ? APP_NAME : 'BMWeb';
  const footer =
    o.footer != null
      ? o.footer
      : `${app} · printed ${new Date().toLocaleDateString()}`;

  const root = document.createElement('div');
  root.id = 'pr-root';
  root.innerHTML = `
    <div class="pr-head">
      <h1 class="pr-title">${esc(o.title || app)}</h1>
      ${o.subtitle ? `<div class="pr-subtitle">${esc(o.subtitle)}</div>` : ''}
      ${meta ? `<div class="pr-meta">${meta}</div>` : ''}
    </div>
    ${bodyHtml}
    ${footer ? `<div class="pr-footer">${esc(footer)}</div>` : ''}`;

  const pageStyle = document.createElement('style');
  pageStyle.textContent = `@media print { @page { size: ${o.landscape ? 'landscape' : 'portrait'}; } }`;

  document.body.appendChild(root);
  document.head.appendChild(pageStyle);
  document.body.classList.add('pr-active'); // gates the @media print takeover

  // A document still up from an earlier print goes first.
  if (printCleanup) printCleanup();
  let done = false;
  let timer = null;
  const cleanup = () => {
    if (done) return;
    done = true;
    if (timer) clearTimeout(timer);
    if (printCleanup === cleanup) printCleanup = null;
    root.remove();
    pageStyle.remove();
    // A later document may be up by now.
    if (!document.getElementById('pr-root'))
      document.body.classList.remove('pr-active');
    window.removeEventListener('afterprint', cleanup);
  };
  printCleanup = cleanup;
  window.addEventListener('afterprint', cleanup);

  // Wait (capped) for images to decode, else they print blank.
  const imgs = [...root.querySelectorAll('img')];
  const ready = imgs.length
    ? Promise.race([
        Promise.all(
          imgs.map((im) =>
            im.complete ? Promise.resolve() : im.decode().catch(() => {})
          )
        ),
        new Promise((r) => setTimeout(r, 4000)),
      ])
    : Promise.resolve();

  return ready.then(() => {
    if (typeof o.onReady === 'function') {
      try {
        o.onReady();
      } catch {}
    }
    // The dialog may still be open when print() returns: afterprint cleans up.
    if (!('onafterprint' in window))
      timer = setTimeout(cleanup, PRINT_NO_EVENT_MS);
    return triggerPrint();
  });
}

/**
 * The current screen's Print action, or null.
 * @returns {{label: string, fn: () => void, kind?: string, key?: string}|null}
 */
function currentPrintAction() {
  const bar = typeof actionBar !== 'undefined' ? actionBar : null;
  const list = (bar && bar.current) || [];
  const fromBar = list.find(
    (a) =>
      a && a.fn && (a.kind === 'print' || a.label === 'Print' || a.key === 'p')
  );
  if (fromBar) return fromBar;
  // A module view always prints, Print key on this menu or not.
  if (
    typeof window !== 'undefined' &&
    typeof window.ipoPrintCurrent === 'function' &&
    typeof window.ipoPrintAvailable === 'function' &&
    window.ipoPrintAvailable()
  ) {
    return {
      label: 'Print',
      kind: 'print',
      fn: () => window.ipoPrintCurrent(),
    };
  }
  return null;
}

/**
 * Route Cmd/Ctrl+P to the screen's Print action, else to the browser's print.
 * @returns {void}
 */
function installPrintHotkey() {
  window.addEventListener(
    'keydown',
    (e) => {
      const p = e.key === 'p' || e.key === 'P';
      if (!p || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (document.getElementById('pr-root')) return; // already printing
      const act = currentPrintAction();
      if (!act) return;
      e.preventDefault();
      // lets an action with nothing to print fall back to the native dialog
      window.__printViaHotkey = true;
      try {
        act.fn();
      } finally {
        setTimeout(() => {
          window.__printViaHotkey = false;
        }, 0);
      }
    },
    true
  ); // capture: run before the app's key handlers
}

if (typeof window !== 'undefined') {
  window.printDoc = printDoc;
  window.installPrintHotkey = installPrintHotkey;
  window.printImage = printImage;
  window.printSvg = printSvg;
  window.printTable = printTable;
  window.printBlocks = printBlocks;
  window.printHeading = printHeading;
  window.printHtml = printHtml;
  window.triggerPrint = triggerPrint;
}
