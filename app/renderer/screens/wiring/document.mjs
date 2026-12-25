/**
 * @file Wiring document pane: draws a tab's schematic, description, ISTA
 * document or glossary entry.
 */

import {
  dom,
  esc,
  routeSetDocsDoc,
  routeSetWiringDoc,
  setActions,
} from './shell.mjs';
import {
  WIRING_KIND_LABEL,
  wiringDoc,
  wiringFetchImage,
  wiringImageUrl,
  wiringNeed,
} from './archive.mjs';
import { docsChapterHtml, docsDoc, docsTypeLabel, loadDocs } from './docs.mjs';
import { printWiring, wiringShareButton } from './share-print.mjs';
import { wiringExpandTreeToDoc } from './tree.mjs';
import { WIRING_ZOOM_STEP, fitAndPan } from './viewer.mjs';
import { wiringVinHit } from './vin.mjs';

/** Below this width only one pane shows. */
export const WIRING_PHONE_QUERY = '(max-width: 760px)';

/**
 * Whether the one-pane phone layout is active.
 * @returns {boolean}
 */
export function wiringIsPhone() {
  return window.matchMedia(WIRING_PHONE_QUERY).matches;
}

/**
 * State of one open wiring view.
 * @typedef {Object} WiringViewCtx
 * @property {string} chassisId
 * @property {boolean} classic - Classic (WDS-style) layout.
 * @property {HTMLElement} split - Whole frame.
 * @property {HTMLElement} body - Holds both panes.
 * @property {HTMLElement} treeEl
 * @property {HTMLElement} viewEl
 * @property {HTMLInputElement} searchEl
 * @property {HTMLElement | null} catHost - Category tabs (modern layout).
 * @property {(mode: 'tree' | 'split' | 'doc', remember?: boolean) => void} setPane
 * @property {() => void} leaveWiring - Back.
 * @property {Array<Object>} browseActions - F-keys while browsing.
 * @property {WiringArchive} data
 * @property {WiringIndexEntry[]} index - Flat index, tree order.
 * @property {WiringTabStrip} tabs
 * @property {DocsArchive | null} docsData
 * @property {WiringCategory} cat
 * @property {number} atIndex - Open document's position in `index`.
 * @property {() => void} refreshCount
 */

/**
 * The title bar above a document.
 * @param {string} title
 * @param {string} kind
 * @returns {HTMLDivElement}
 */
export function wiringDocBar(title, kind) {
  const bar = document.createElement('div');
  bar.className = 'wiring-bar';
  bar.innerHTML =
    `<div class="wiring-title">${esc(title)}</div>` +
    `<div class="wiring-kind">${esc(kind)}</div>`;
  return bar;
}

/**
 * Draw a tab's document into the view pane.
 * @param {WiringViewCtx} ctx
 * @param {WiringTabEntry} entry
 * @returns {void}
 */
export function wiringRenderEntry(ctx, entry) {
  // so a late draw never covers a newer one
  ctx.renderSeq = (ctx.renderSeq || 0) + 1;
  if (entry.isDoc || (entry.doc && String(entry.doc).startsWith('d:')))
    wiringRenderIstaDoc(ctx, entry);
  else if (!entry.doc) wiringRenderGlossary(ctx, entry);
  else wiringRenderDocument(ctx, entry);
}

/**
 * Empty state: document count and a hint.
 * @param {WiringViewCtx} ctx
 * @returns {void}
 */
export function wiringRenderPlaceholder(ctx) {
  ctx.renderSeq = (ctx.renderSeq || 0) + 1;
  ctx.viewEl.innerHTML =
    `<div class="empty"><div>` +
    `<strong class="wiring-emptycount">${ctx.index.length} documents</strong></div>` +
    `<div>Pick a diagram on the left, or search. Open documents stack as ` +
    `tabs above. Diagrams are vector: scroll to zoom, drag to pan.</div></div>`;
  setActions(ctx.browseActions);
  ctx.refreshCount();
}

/**
 * Render an ISTA reference document, loading the archive if needed.
 * @param {WiringViewCtx} ctx
 * @param {WiringTabEntry} entry
 * @returns {Promise<void>}
 */
export async function wiringRenderIstaDoc(ctx, entry) {
  const id = entry.docId || String(entry.doc).replace(/^d:/, '');
  if (wiringIsPhone()) ctx.setPane('doc', false);
  if (typeof routeSetDocsDoc === 'function') routeSetDocsDoc(ctx.chassisId, id);
  const viewEl = ctx.viewEl;
  const seq = ctx.renderSeq;
  viewEl.innerHTML = '';
  const bar = wiringDocBar(entry.name, docsTypeLabel(entry.kind) || 'Document');
  bar.appendChild(wiringShareButton(false));
  viewEl.appendChild(bar);
  setActions(ctx.browseActions);
  if (!ctx.docsData) {
    try {
      ctx.docsData = await loadDocs(ctx.chassisId);
    } catch {
      ctx.docsData = null;
    }
  }
  if (ctx.docsData) await wiringNeed(ctx.docsData, [`docs/${id}.json`]);
  // another tab was opened, or the screen left, meanwhile
  if (ctx.renderSeq !== seq || !viewEl.isConnected) return;
  const doc = ctx.docsData ? docsDoc(ctx.docsData, id) : null;
  if (!doc || !doc.chapters || !doc.chapters.length) {
    viewEl.insertAdjacentHTML(
      'beforeend',
      `<div class="empty"><div>This document has no readable content.</div></div>`
    );
    return;
  }
  const art = document.createElement('article');
  art.className = 'wiring-doc fm-tp-body docs-doc';
  art.innerHTML = doc.chapters.map(docsChapterHtml).join('');
  viewEl.appendChild(art);
  viewEl.scrollTop = 0;
  dom.sbLeft.textContent = entry.name;
}

/**
 * A glossary entry's "referenced in" list, or a search hint.
 * @param {WiringIndexEntry[]} related
 * @param {string} code
 * @returns {string}
 */
export function wiringGlossaryRelatedHtml(related, code) {
  if (related.length > 0) {
    return `
          <div style="margin-top: 20px;">
            <h2 style="font-size: 14px; font-weight: 700; color: var(--amber); margin: 0 0 10px; text-transform: uppercase; letter-spacing: 0.5px;">
              Referenced in ${related.length} Diagram${related.length === 1 ? '' : 's'}
            </h2>
            <div style="display: flex; flex-direction: column; gap: 6px;">
              ${related
                .map(
                  (r) => `
                <div class="setting-row" style="cursor: pointer; padding: 10px 14px; border-radius: 6px; background: var(--panel-2); border: 1px solid var(--line);" data-doc="${esc(r.doc)}">
                  <div>
                    <div style="font-weight: 700; font-size: 13.5px; color: var(--ink);">${esc(r.name)}</div>
                    <div style="font-size: 11px; color: var(--ink-dim); margin-top: 2px;">${esc(r.trail.slice(-2).join(' › '))}</div>
                  </div>
                  <span style="color: var(--amber); font-size: 12px; font-weight: 700; white-space: nowrap;">View →</span>
                </div>
              `
                )
                .join('')}
            </div>
          </div>`;
  }
  return `
          <div style="margin-top: 20px; padding: 14px; background: var(--panel-2); border: 1px solid var(--line); border-radius: 6px;">
            <div style="font-size: 13px; color: var(--ink-dim);">
              Use the search bar at the top to search across all vehicle schematics for <strong>${esc(code)}</strong>.
            </div>
          </div>`;
}

/**
 * Show a glossary entry and the diagrams it appears in.
 * @param {WiringViewCtx} ctx
 * @param {WiringTabEntry} entry
 * @returns {void}
 */
export function wiringRenderGlossary(ctx, entry) {
  if (wiringIsPhone()) ctx.setPane('doc', false);
  const viewEl = ctx.viewEl;
  viewEl.innerHTML = '';
  viewEl.appendChild(
    wiringDocBar(entry.name, 'Signal / Component Information')
  );

  const parts = entry.name.split(/\s+/);
  const code = parts[0] || entry.name;
  const desc = parts.slice(1).join(' ') || entry.name;

  const codeLower = code.toLowerCase();
  const related = ctx.index
    .filter((e) => e.name.toLowerCase().includes(codeLower))
    .slice(0, 40);

  const art = document.createElement('article');
  art.className = 'wiring-doc';
  art.innerHTML = `
        <div style="padding: 16px 18px; background: var(--panel); border: 1px solid var(--line); border-radius: 8px;">
          <div style="display: inline-block; font-family: var(--mono); font-size: 12px; font-weight: 800; color: var(--amber); background: rgba(255, 158, 44, 0.12); border: 1px solid rgba(255, 158, 44, 0.3); border-radius: 4px; padding: 2px 7px; margin-bottom: 8px;">
            ${esc(code)}
          </div>
          <h1 style="font-size: 17px; font-weight: 800; margin: 0 0 6px;">${esc(desc)}</h1>
          <p style="color: var(--ink-dim); margin: 0; font-size: 12.5px;">
            BMW WDS Component / Signal Reference Designation.
          </p>
        </div>
        ${wiringGlossaryRelatedHtml(related, code)}
      `;

  art.querySelectorAll('[data-doc]').forEach((el) => {
    el.onclick = () => {
      const did = el.getAttribute('data-doc');
      const hit = ctx.index.find((e) => e.doc === did);
      if (hit) ctx.tabs.openTab(hit);
    };
  });

  viewEl.appendChild(art);
  viewEl.scrollTop = 0;
  setActions(ctx.browseActions);
}

/**
 * Load a description's images from the archive or mirrors; drop missing ones.
 * @param {HTMLElement} art
 * @param {WiringArchive} data
 * @returns {void}
 */
export function wiringResolveImages(art, data) {
  art.querySelectorAll('img[src^="img/"]').forEach((im) => {
    const path = im.getAttribute('src');
    const bytes = data.files.get(path);
    if (bytes) {
      im.src = wiringImageUrl(data, path, bytes);
      return;
    }
    im.classList.add('wiring-img-loading');
    wiringNeed(data, [path])
      .then(() => data.files.get(path) || wiringFetchImage(path.slice(4)))
      .then((got) => {
        im.classList.remove('wiring-img-loading');
        if (!got) {
          im.remove();
          return;
        }
        im.src = wiringImageUrl(data, path, got);
      });
  });
}

/**
 * Open "#wds/<DOC>" links as tabs.
 * @param {HTMLElement} art
 * @param {WiringViewCtx} ctx
 * @returns {void}
 */
export function wiringBindCrossLinks(art, ctx) {
  art.querySelectorAll('a[href^="#wds/"]').forEach((a) => {
    const target = a.getAttribute('href').slice(5);
    a.onclick = (ev) => {
      ev.preventDefault();
      const hit = ctx.index.find((e) => e.doc === target);
      ctx.tabs.openTab(hit || { name: target, kind: 'document', doc: target });
    };
  });
}

/**
 * Documents about a component id, matched as a whole token in names and folders.
 * @param {WiringIndexEntry[]} index
 * @param {string} id - e.g. X60004
 * @returns {WiringIndexEntry[]}
 */
export function wiringComponentDocs(index, id) {
  const tok = new RegExp(
    `(^|[\\s,(/])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s,)/])`
  );
  return index.filter(
    (e) => tok.test(e.name) || (e.trail || []).some((t) => tok.test(t))
  );
}

/** Kind preference when a link opens a component's document. */
export const WIRING_LOCATE_ORDER = [
  'connector',
  'location',
  'pins',
  'description',
  'schematic',
];

/**
 * Make schematic component labels open their document in a tab.
 * Always remove the original href so its script never runs.
 * @param {SVGElement} svg
 * @param {WiringViewCtx} ctx
 * @returns {void}
 */
export function wiringBindSvgLinks(svg, ctx) {
  const XLINK = 'http://www.w3.org/1999/xlink';
  svg.querySelectorAll('a').forEach((a) => {
    const raw =
      a.getAttribute('xlink:href') ||
      a.getAttributeNS(XLINK, 'href') ||
      a.getAttribute('href') ||
      '';
    const m = raw.match(/locateTree\(\s*['"]([^'"]+)['"]\s*\)/);
    a.removeAttribute('href');
    a.removeAttribute('xlink:href');
    a.removeAttributeNS(XLINK, 'href');
    if (!m) return;
    const docs = wiringComponentDocs(ctx.index, m[1]);
    if (!docs.length) return;
    const rank = (e) => {
      const r = WIRING_LOCATE_ORDER.indexOf(e.kind);
      return r < 0 ? WIRING_LOCATE_ORDER.length : r;
    };
    const hit = docs.slice().sort((x, y) => rank(x) - rank(y))[0];
    a.classList.add('wiring-svg-link');
    // not a pan
    a.addEventListener('mousedown', (ev) => ev.stopPropagation());
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      ctx.tabs.openTab(hit);
      if (ctx.treeEl && ctx.data && ctx.data.tree)
        wiringExpandTreeToDoc(ctx.treeEl, ctx.data.tree, hit.doc);
    });
  });
}

/**
 * F-keys while a schematic is shown: zoom, fit, print, back.
 * @param {WiringViewCtx} ctx
 * @param {WiringPanZoom} zoom
 * @returns {Array<Object>}
 */
export function wiringSchematicActions(ctx, zoom) {
  return [
    {
      key: '+',
      keyLabel: '+',
      label: 'Zoom in',
      fn: () => zoom.by(1 / WIRING_ZOOM_STEP),
    },
    {
      key: '-',
      keyLabel: '-',
      label: 'Zoom out',
      fn: () => zoom.by(WIRING_ZOOM_STEP),
    },
    { key: '0', keyLabel: '0', label: 'Fit', fn: () => zoom.fit() },
    {
      key: 'p',
      keyLabel: 'P',
      label: 'Print',
      kind: 'print',
      fn: () => printWiring(ctx.chassisId),
    },
    // on a phone, Back goes to the tree first
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: ctx.leaveWiring,
    },
  ];
}

/**
 * Render a description with its images and links.
 * @param {WiringViewCtx} ctx
 * @param {HTMLElement} bar
 * @param {WiringDocContent} doc
 * @returns {void}
 */
export function wiringRenderDescription(ctx, bar, doc) {
  bar.appendChild(wiringShareButton(false));
  const art = document.createElement('article');
  art.className = 'wiring-doc';
  art.innerHTML = doc.text;
  wiringResolveImages(art, ctx.data);
  wiringBindCrossLinks(art, ctx);
  ctx.viewEl.appendChild(art);
  ctx.viewEl.scrollTop = 0;
}

/**
 * Render a schematic with pan and zoom.
 * @param {WiringViewCtx} ctx
 * @param {HTMLElement} bar
 * @param {WiringDocContent} doc
 * @returns {void}
 */
export function wiringRenderSchematic(ctx, bar, doc) {
  const stage = document.createElement('div');
  stage.className = 'wiring-stage';
  stage.innerHTML = doc.text;
  ctx.viewEl.appendChild(stage);
  const svg = stage.querySelector('svg');
  if (!svg) return;
  // drop BMW's per-drawing <title> ("...Copyright BMW AG 2004"): it's an SVG
  // tooltip, so hovering popped a copyright notice. Name's in the bar.
  svg.querySelectorAll(':scope > title').forEach((t) => t.remove());
  wiringBindSvgLinks(svg, ctx);
  // zoom buttons: footer in classic, bar in modern
  const zoomHost = ctx.classic
    ? ctx.split.querySelector('#wds-zoomgroup')
    : bar;
  const zoom = fitAndPan(svg, stage, zoomHost, ctx.classic);
  setActions(wiringSchematicActions(ctx, zoom));
}

/**
 * Show a wiring leaf and put it in the URL as a deep link.
 * @param {WiringViewCtx} ctx
 * @param {WiringTabEntry} entry
 * @returns {void}
 */
export function wiringRenderDocument(ctx, entry) {
  ctx.atIndex = ctx.index.findIndex((e) => e.doc === entry.doc);
  if (typeof routeSetWiringDoc === 'function' && entry && entry.doc) {
    // keep the VIN filter in the link
    const vin =
      typeof wiringVinHit !== 'undefined' && wiringVinHit && wiringVinHit.vin
        ? wiringVinHit.vin
        : null;
    routeSetWiringDoc(ctx.chassisId, entry.doc, vin);
  }
  // show the pane first so the stage has a size
  if (wiringIsPhone()) ctx.setPane('doc', false);
  if (ctx.data && ctx.data.packed) {
    // draw once read, unless another was opened meanwhile
    const seq = ctx.renderSeq;
    wiringNeed(ctx.data, [
      `svg/${entry.doc}.svgz`,
      `doc/${entry.doc}.html`,
    ]).then(() => {
      if (ctx.renderSeq === seq && ctx.viewEl.isConnected)
        wiringDrawDocument(ctx, entry);
    });
    return;
  }
  wiringDrawDocument(ctx, entry);
}

/**
 * Draw a loaded wiring leaf.
 * @param {WiringViewCtx} ctx
 * @param {WiringTabEntry} entry
 * @returns {void}
 */
function wiringDrawDocument(ctx, entry) {
  const doc = wiringDoc(ctx.data, entry.doc);
  const viewEl = ctx.viewEl;
  viewEl.innerHTML = '';
  const bar = wiringDocBar(
    entry.name,
    WIRING_KIND_LABEL[entry.kind] || entry.kind
  );
  viewEl.appendChild(bar);

  setActions(ctx.browseActions);
  if (!doc) {
    viewEl.insertAdjacentHTML(
      'beforeend',
      `<div class="empty"><div>This document is not in the WDS release the ` +
        `data was built from.</div></div>`
    );
    return;
  }
  if (doc.type === 'html') {
    wiringRenderDescription(ctx, bar, doc);
    return;
  }
  wiringRenderSchematic(ctx, bar, doc);
  dom.sbLeft.textContent = entry.name;
}
