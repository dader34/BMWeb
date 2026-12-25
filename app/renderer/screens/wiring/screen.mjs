/**
 * @file Wiring & Documents screen for one car: frame, tree and document
 * panes, categories, search, tabs, deep links and Help.
 */

import {
  Settings,
  dispChassis,
  dom,
  errorBlock,
  esc,
  head,
  routeSetFiltered,
  setActions,
  setCrumbs,
  setLastScreen,
  showApps,
  showChassis,
  tipify,
  screenOwner,
} from './shell.mjs';
import { wiringApplicability } from './applicability.mjs';
import { loadWiring, wiringIndex } from './archive.mjs';
import {
  docsCategoryKeep,
  docsCount,
  docsFindById,
  docsPruneTree,
  docsTabEntryById,
  loadDocs,
} from './docs.mjs';
import {
  wiringIsPhone,
  wiringRenderEntry,
  wiringRenderPlaceholder,
} from './document.mjs';
import { showWiringChassis, wiringClassic } from './picker.mjs';
import { printWiring } from './share-print.mjs';
import { WiringTabStrip, wiringTabKey, wiringTabsLoad } from './tabs.mjs';
import {
  wiringCountShown,
  wiringExpandTreeToDoc,
  wiringLoadingEl,
  wiringRenderDocsTree,
  wiringRenderTree,
  wiringSearchHits,
  wiringSearchResultsEl,
} from './tree.mjs';
import {
  buildWiringVinBanner,
  setWiringVinHit,
  wiringVinFilterOn,
  wiringVinHit,
} from './vin.mjs';

/**
 * Pane button icons.
 * @type {{doc: string, split: string, tree: string}}
 */
export const WDS_PANE_GLYPH = {
  doc: `<svg viewBox="0 0 16 14" width="16" height="14" aria-hidden="true">
    <rect x="1" y="1" width="14" height="12" fill="none" stroke="currentColor" stroke-width="1.5"/>
    <rect x="1" y="1" width="3.5" height="12" fill="currentColor"/></svg>`,
  split: `<svg viewBox="0 0 16 14" width="16" height="14" aria-hidden="true">
    <rect x="1" y="1" width="14" height="12" fill="none" stroke="currentColor" stroke-width="1.5"/>
    <rect x="6.5" y="1" width="3" height="12" fill="currentColor"/></svg>`,
  tree: `<svg viewBox="0 0 16 14" width="16" height="14" aria-hidden="true">
    <rect x="1" y="1" width="14" height="12" fill="none" stroke="currentColor" stroke-width="1.5"/>
    <rect x="11.5" y="1" width="3.5" height="12" fill="currentColor"/></svg>`,
};

export const WIRING_DEFAULT_CATEGORY = 'diagrams';

/**
 * Classic toolbar and title bar.
 * @param {string} chassisId
 * @returns {string}
 */
export function wiringWdsChromeHtml(chassisId) {
  return `
    <div class="wds-toolbar">
      <button class="wds-btn" id="wds-series"
              title="Back to the vehicle list">&lt;&lt; Series</button>
      <button class="wds-btn" id="wds-print"
              title="Print this diagram, filling the sheet">Print</button>
      <button class="wds-btn" id="wds-exit"
              title="Leave wiring and return to the vehicles">Exit</button>
      <button class="wds-btn" id="wds-start"
              title="Back to the top of this vehicle's tree">Start</button>
      <span class="wds-nav-pair">
        <button class="wds-btn wds-btn-sq" id="wds-prev"
                title="Previous document in tree order">&lt;&lt;</button>
        <button class="wds-btn wds-btn-sq" id="wds-next"
                title="Next document in tree order">&gt;&gt;</button>
      </span>
      <button class="wds-btn wds-help" id="wds-help"
              title="How to use this screen">Help</button>
    </div>
    <div class="wds-titlebar">
      <span>WDS BMW Wiring Diagram System - ${esc(dispChassis(chassisId))}</span>
      <span class="wds-version">Version</span>
    </div>`;
}

/**
 * Classic footer: search, pane buttons, zoom group.
 * @returns {string}
 */
export function wiringWdsFooterHtml() {
  return `
    <div class="wds-footer">
      <label class="wds-searchlabel" for="wiring-search">Enter search word</label>
      <input class="wds-input" id="wiring-search" type="search" autocomplete="off"
             title="Search every document title in this vehicle">
      <button class="wds-btn" id="wds-find"
              title="Search for the word above">Search</button>
      <button class="wds-btn" id="wds-new"
              title="Clear the search and show the whole tree">New</button>
      <span class="wds-panegroup">
        <button class="wds-btn wds-btn-sq wds-pane" id="wds-pane-doc"
                title="Give the whole window to the diagram">${WDS_PANE_GLYPH.doc}</button>
        <button class="wds-btn wds-btn-sq wds-pane" id="wds-pane-split"
                title="Show the tree and the diagram side by side">${WDS_PANE_GLYPH.split}</button>
        <button class="wds-btn wds-btn-sq wds-pane" id="wds-pane-tree"
                title="Give the whole window to the tree">${WDS_PANE_GLYPH.tree}</button>
      </span>
      <span class="wds-zoomgroup" id="wds-zoomgroup"></span>
    </div>`;
}

/**
 * Modern toolbar.
 * @returns {string}
 */
export function wiringModernToolbarHtml() {
  return `
    <div class="wiring-toolbar">
      <button class="btn wiring-tbtn" id="wds-back"
              title="Back to the vehicle list (Esc)">←&nbsp;Back</button>
      <span class="wiring-tsep"></span>
      <span class="wiring-cats" id="wiring-cats" role="tablist">
        <button class="btn wiring-tbtn wiring-cat" data-cat="diagrams"
                title="Wiring diagrams (WDS schematics)">Diagrams</button>
        <button class="btn wiring-tbtn wiring-cat" data-cat="components"
                title="Pin assignments, connector views, component locations">Components</button>
        <button class="btn wiring-tbtn wiring-cat" data-cat="repair"
                title="Repair instructions, technical data, torques">Repair</button>
      </span>
      <span class="wiring-tsep"></span>
      <input class="wiring-search" id="wiring-search" type="search"
             placeholder="Search…" autocomplete="off"
             title="Search every document title in this vehicle">
      <button class="btn wiring-tbtn" id="wds-new"
              title="Clear the search and show the whole tree">Clear</button>
      <span class="wiring-tsep"></span>
      <button class="btn wiring-tbtn" id="wds-prev"
              title="Previous document in tree order">←</button>
      <button class="btn wiring-tbtn" id="wds-next"
              title="Next document in tree order">→</button>
      <span class="wiring-panegroup">
        <button class="btn wiring-tbtn wds-pane" id="wds-pane-tree"
                title="Give the whole window to the tree">${WDS_PANE_GLYPH.tree}</button>
        <button class="btn wiring-tbtn wds-pane" id="wds-pane-split"
                title="Show the tree and the diagram side by side">${WDS_PANE_GLYPH.split}</button>
        <button class="btn wiring-tbtn wds-pane" id="wds-pane-doc"
                title="Give the whole window to the diagram">${WDS_PANE_GLYPH.doc}</button>
      </span>
      <span class="wiring-tspacer"></span>
      <button class="btn wiring-tbtn" id="wds-print"
              title="Print this diagram, filling the sheet">Print</button>
      <button class="btn wiring-tbtn" id="wds-help"
              title="How to use this screen">Help</button>
    </div>`;
}

/**
 * The whole frame, classic or modern.
 * @param {string} chassisId
 * @param {boolean} classic
 * @returns {string}
 */
export function wiringFrameHtml(chassisId, classic) {
  return `
    ${classic ? wiringWdsChromeHtml(chassisId) : wiringModernToolbarHtml()}
    <div class="wiring-tabs" id="wiring-tabs" role="tablist" hidden></div>
    <div class="wiring-body">
      <nav class="split-nav wiring-nav">
        <div class="wiring-tree" id="wiring-tree"></div>
      </nav>
      <div class="split-content wiring-view" id="wiring-view"></div>
    </div>
    ${classic ? wiringWdsFooterHtml() : ''}`;
}

/**
 * Bind a click handler if the control exists.
 * @param {HTMLElement} root
 * @param {string} sel
 * @param {() => void} fn
 * @returns {void}
 */
export function wiringOn(root, sel, fn) {
  const el = root.querySelector(sel);
  if (el) el.onclick = fn;
}

/**
 * Show the tree, document or both.
 * @param {HTMLElement} split
 * @param {'tree' | 'split' | 'doc'} mode
 * @param {boolean} [remember] - Save as the user's choice.
 * @returns {void}
 */
export function wiringSetPane(split, mode, remember = true) {
  split.querySelector('.wiring-body').dataset.pane = mode;
  split
    .querySelectorAll('.wds-pane')
    .forEach((b) => b.classList.toggle('active', b.id === `wds-pane-${mode}`));
  if (remember) Settings.set('wdsPane', mode);
}

/**
 * Keys while browsing: Back and Print (Print also serves Cmd/Ctrl+P).
 * @param {string} chassisId
 * @param {() => void} leaveWiring
 * @returns {Array<Object>}
 */
export function wiringBrowseActions(chassisId, leaveWiring) {
  return [
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: leaveWiring,
    },
    {
      key: 'p',
      keyLabel: 'P',
      label: 'Print',
      kind: 'print',
      fn: () => printWiring(chassisId),
    },
  ];
}

/**
 * The ISTA document id in a deep link ("d:<id>" or numeric), else null.
 * @param {string | null} openDoc
 * @returns {string | null}
 */
export function wiringDeepDocId(openDoc) {
  if (!openDoc) return null;
  if (/^d:/.test(openDoc)) return openDoc.slice(2);
  if (/^\d+$/.test(openDoc)) return openDoc;
  return null;
}

/**
 * Match a saved tab to a live entry; null if its document is gone.
 * @param {WiringTabEntry} t
 * @param {WiringIndexEntry[]} index
 * @returns {WiringTabEntry | null}
 */
export function wiringResolveSavedTab(t, index) {
  if (t.doc && String(t.doc).startsWith('d:'))
    return docsTabEntryById(String(t.doc).slice(2), t.name, t.kind);
  if (t.doc) return index.find((e) => e.doc === t.doc) || null;
  return { name: t.name, kind: t.kind };
}

/**
 * Update the shown diagram count.
 * @param {WiringViewCtx} ctx
 * @returns {void}
 */
export function wiringRefreshCount(ctx) {
  const n = wiringCountShown(ctx.data.tree);
  const label =
    `${n} diagram${n === 1 ? '' : 's'}` +
    (wiringVinHit && wiringVinFilterOn ? ' for your car' : '');
  dom.sbRight.textContent = label;
  const empty = ctx.viewEl.querySelector('.wiring-emptycount');
  if (empty) empty.textContent = label;
}

/**
 * Render the tree for the active category.
 * @param {WiringViewCtx} ctx
 * @returns {Promise<void>}
 */
export async function wiringRenderCurrentTree(ctx) {
  const { catHost, searchEl, treeEl } = ctx;
  // a newer pick, or leaving the screen, drops this draw
  const seq = (ctx.treeSeq = (ctx.treeSeq || 0) + 1);
  const current = () => ctx.treeSeq === seq && treeEl.isConnected;
  const openTab = (entry) => ctx.tabs.openTab(entry);
  catHost &&
    catHost
      .querySelectorAll('.wiring-cat')
      .forEach((b) => b.classList.toggle('active', b.dataset.cat === ctx.cat));
  searchEl.value = '';
  searchEl.dispatchEvent(new Event('input'));
  // keep the VIN banner
  const banner = treeEl.querySelector('.wiring-vinbanner');
  treeEl.innerHTML = '';
  if (banner) treeEl.appendChild(banner);
  if (ctx.cat === 'diagrams') {
    wiringRenderTree(ctx.data.tree, treeEl, 0, openTab);
    ctx.refreshCount();
    return;
  }
  if (!ctx.docsData) {
    const wait = wiringLoadingEl('Loading documents…');
    treeEl.appendChild(wait);
    try {
      ctx.docsData = await loadDocs(ctx.chassisId);
      if (!current()) return;
    } catch {
      if (!current()) return;
      wait.innerHTML = `<div class="wiring-empty">No documents shipped for ${esc(dispChassis(ctx.chassisId))}.</div>`;
      return;
    }
    wait.remove();
  }
  const pruned = docsPruneTree(
    ctx.docsData.tree,
    docsCategoryKeep(ctx.cat)
  ) || {
    name: '',
  };
  wiringRenderDocsTree(pruned, treeEl, 0, openTab);
  if (wiringVinHit) {
    const b = treeEl.querySelector('.wiring-vinbanner');
    if (b && b._applyFilter) b._applyFilter(wiringVinFilterOn);
  }
  const n = docsCount(pruned);
  dom.sbRight.textContent = `${n} document${n === 1 ? '' : 's'}`;
}

/**
 * Bind the category tabs.
 * @param {WiringViewCtx} ctx
 * @returns {void}
 */
export function wiringBindCategories(ctx) {
  if (!ctx.catHost) return;
  ctx.catHost.querySelectorAll('.wiring-cat').forEach((btn) => {
    btn.onclick = () => {
      if (ctx.cat === btn.dataset.cat) return;
      ctx.cat = btn.dataset.cat;
      Settings.set('wiringCat', ctx.cat);
      wiringRenderCurrentTree(ctx);
    };
  });
}

/**
 * Bind search: flat results replace the tree while typing.
 * @param {WiringViewCtx} ctx
 * @returns {void}
 */
export function wiringBindSearch(ctx) {
  const { searchEl, treeEl } = ctx;
  let searchWrap = null;
  searchEl.oninput = () => {
    const q = searchEl.value.trim().toLowerCase();
    if (searchWrap) {
      searchWrap.remove();
      searchWrap = null;
    }
    treeEl.hidden = !!q;
    if (!q) return;
    const hits = wiringSearchHits(
      q,
      ctx.cat,
      ctx.index,
      ctx.docsData ? ctx.docsData.tree : null
    );
    searchWrap = wiringSearchResultsEl(hits, ctx.cat, (entry) =>
      ctx.tabs.openTab(entry)
    );
    treeEl.parentNode.appendChild(searchWrap);
    dom.sbRight.textContent = `${hits.length} match${hits.length === 1 ? '' : 'es'}`;
  };
}

/**
 * Step to the previous or next document in the active tab.
 * @param {WiringViewCtx} ctx
 * @param {number} d - +1 or -1
 * @returns {void}
 */
export function wiringStep(ctx, d) {
  const index = ctx.index;
  if (!index.length) return;
  // with nothing open, step in from either end
  const from = ctx.atIndex < 0 && d < 0 ? 0 : ctx.atIndex;
  ctx.atIndex = (from + d + index.length) % index.length;
  const entry = index[ctx.atIndex];
  const active = ctx.tabs.activeEntry();
  if (active && active.doc) ctx.tabs.replaceActive(entry);
  else ctx.tabs.openTab(entry);
}

/**
 * Open the deep-linked document, else the last active tab, else the placeholder.
 * @param {WiringViewCtx} ctx
 * @param {string | null} openDoc
 * @param {string | null} deepDocId - ISTA id, if openDoc names one.
 * @returns {void}
 */
export function wiringOpenInitial(ctx, openDoc, deepDocId) {
  const { tabs, treeEl, data, index } = ctx;
  // an already active tab must be drawn explicitly
  const openOrRedraw = (entry) => {
    if (tabs.isActive(entry) && tabs.has(entry)) tabs.renderActive();
    else tabs.openTab(entry);
  };
  if (deepDocId) {
    const entry = docsTabEntryById(deepDocId, 'Document', '');
    const d = ctx.docsData ? docsFindById(ctx.docsData.tree, deepDocId) : null;
    if (d) {
      entry.name = d.title;
      entry.kind = d.type;
    }
    openOrRedraw(entry);
  } else if (openDoc) {
    const hit =
      index.find((e) => e.doc === openDoc) ||
      index.find((e) => e.name === openDoc);
    if (hit) {
      openOrRedraw(hit);
      wiringExpandTreeToDoc(treeEl, data.tree, hit.doc);
    } else if (tabs.active) {
      tabs.renderActive();
    } else wiringRenderPlaceholder(ctx);
  } else if (tabs.active) {
    tabs.renderActive();
    const act = tabs.open.find((t) => t.doc && wiringTabKey(t) === tabs.active);
    if (act) wiringExpandTreeToDoc(treeEl, data.tree, act.doc);
  } else {
    wiringRenderPlaceholder(ctx);
  }
}

/**
 * Fill the frame once the archive is loaded.
 * @param {WiringViewCtx} ctx - With data and index set.
 * @param {string | null} openDoc
 * @returns {void}
 */
export function wiringPopulate(ctx, openDoc) {
  const { split, treeEl, data } = ctx;
  ctx.tabs = new WiringTabStrip(
    split.querySelector('#wiring-tabs'),
    ctx.chassisId,
    {
      render: (entry) => wiringRenderEntry(ctx, entry),
      empty: () => wiringRenderPlaceholder(ctx),
    }
  );
  const openTab = (entry) => ctx.tabs.openTab(entry);
  wiringOn(split, '#wds-prev', () => wiringStep(ctx, -1));
  wiringOn(split, '#wds-next', () => wiringStep(ctx, 1));

  treeEl.innerHTML = '';
  ctx.refreshCount = () => wiringRefreshCount(ctx);
  if (wiringVinHit) {
    // its filter is applied after the tree renders
    treeEl.appendChild(
      buildWiringVinBanner(wiringVinHit, ctx.body, ctx.refreshCount)
    );
  }
  wiringBindCategories(ctx);

  // a deep-linked ISTA document forces a document category
  const deepDocId = wiringDeepDocId(openDoc);
  if (ctx.cat === 'diagrams' && !deepDocId) {
    wiringRenderTree(data.tree, treeEl, 0, openTab);
    if (wiringVinHit) {
      const banner = treeEl.querySelector('.wiring-vinbanner');
      banner && banner._applyFilter(true);
    }
    ctx.refreshCount();
  } else {
    if (deepDocId && ctx.cat === 'diagrams') ctx.cat = 'repair';
    wiringRenderCurrentTree(ctx);
  }
  wiringBindSearch(ctx);

  // restore saved tabs
  ctx.tabs.restore(wiringTabsLoad(ctx.chassisId), (t) =>
    wiringResolveSavedTab(t, ctx.index)
  );
  wiringOpenInitial(ctx, openDoc, deepDocId);
}

/**
 * Show the Wiring & Documents screen for one car.
 * @param {string} chassisId
 * @param {string | null} [openDoc] - Document to open first.
 * @param {WiringVinHit | null} [vin] - Decoded VIN to filter by.
 * @param {WiringCategory | null} [category]
 * @returns {void}
 */
export function showWiring(
  chassisId,
  openDoc = null,
  vin = null,
  category = null
) {
  setLastScreen(() => showWiring(chassisId, null, vin));
  setWiringVinHit(vin || null);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Wiring & Documents', fn: showWiringChassis },
    { label: dispChassis(chassisId) },
  ]);
  const _mine = screenOwner();
  // keep the VIN filter in the URL
  if (!openDoc && typeof routeSetFiltered === 'function')
    routeSetFiltered('wiring', chassisId, vin && vin.vin);
  dom.sbLeft.textContent = 'loading…';
  // no heading: schematics need the height
  dom.view.innerHTML = '';

  const classic = wiringClassic();
  // hide the F-key bar; the frame has its own controls
  document.body.classList.add('wds-nofkeys');
  const split = document.createElement('div');
  split.className = 'split wiring-split' + (classic ? ' wds-frame' : '');
  split.innerHTML = wiringFrameHtml(chassisId, classic);
  dom.view.appendChild(split);

  const treeEl = split.querySelector('#wiring-tree');
  treeEl.appendChild(
    wiringLoadingEl(`Loading ${dispChassis(chassisId)} diagrams…`)
  );
  const viewEl = split.querySelector('#wiring-view');
  const searchEl = split.querySelector('#wiring-search');
  const body = split.querySelector('.wiring-body');

  wiringOn(split, '#wds-series', showWiringChassis);
  wiringOn(split, '#wds-exit', showChassis);
  wiringOn(split, '#wds-back', showWiringChassis);
  wiringOn(split, '#wds-start', () => showWiring(chassisId, null, vin));
  wiringOn(split, '#wds-help', () => showWiringHelp(chassisId));
  wiringOn(split, '#wds-print', () => printWiring(chassisId));
  wiringOn(split, '#wds-new', () => {
    searchEl.value = '';
    searchEl.dispatchEvent(new Event('input'));
  });
  wiringOn(split, '#wds-find', () =>
    searchEl.dispatchEvent(new Event('input'))
  );

  const setPane = (mode, remember = true) =>
    wiringSetPane(split, mode, remember);
  wiringOn(split, '#wds-pane-doc', () => setPane('doc'));
  wiringOn(split, '#wds-pane-split', () => setPane('split'));
  wiringOn(split, '#wds-pane-tree', () => setPane('tree'));
  // with a VIN, show the tree without changing the saved choice
  if (wiringVinHit) {
    const pref = Settings.get('wdsPane', 'split');
    setPane(pref === 'doc' ? 'split' : pref, false);
  } else {
    setPane(Settings.get('wdsPane', 'split'));
  }
  tipify(split);

  // on a phone, Back from a diagram goes to the tree first
  const leaveWiring = () => {
    if (wiringIsPhone() && body.dataset.pane === 'doc') {
      setPane('tree', false);
      return;
    }
    showWiringChassis();
  };
  const browseActions = wiringBrowseActions(chassisId, leaveWiring);
  setActions(browseActions);

  /** @type {WiringViewCtx} */
  const ctx = {
    chassisId,
    classic,
    split,
    body,
    treeEl,
    viewEl,
    searchEl,
    catHost: split.querySelector('#wiring-cats'),
    setPane,
    leaveWiring,
    browseActions,
    data: null,
    index: [],
    tabs: null,
    docsData: null,
    cat: category || Settings.get('wiringCat', WIRING_DEFAULT_CATEGORY),
    atIndex: -1,
    refreshCount: () => {},
  };

  // load the archive and, with a VIN, the applicability index
  Promise.all([
    loadWiring(chassisId),
    wiringVinHit && typeof wiringApplicability !== 'undefined'
      ? wiringApplicability.load(wiringVinHit).catch(() => null)
      : Promise.resolve(),
  ])
    .then(([data]) => {
      if (!_mine()) return;
      ctx.data = data;
      ctx.index = wiringIndex(data.tree);
      dom.sbLeft.textContent = 'wiring';
      wiringPopulate(ctx, openDoc);
    })
    .catch((e) => {
      if (!_mine()) return;
      treeEl.innerHTML = '';
      viewEl.innerHTML = errorBlock(e.message);
      dom.sbLeft.textContent = 'no wiring data';
    });
}

/**
 * Show the Help page.
 * @param {string} chassisId - To return to.
 * @returns {void}
 */
export function showWiringHelp(chassisId) {
  const back = () => showWiring(chassisId, null, wiringVinHit);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Wiring', fn: showWiringChassis },
    { label: dispChassis(chassisId), fn: back },
    { label: 'Help' },
  ]);
  dom.view.innerHTML = head('WDS', 'Operation and navigation', '');
  const art = document.createElement('article');
  art.className = 'wiring-doc wds-help-doc';
  art.innerHTML = `
    <h2>Navigation</h2>
    <ul>
      <li>Click a folder in the tree to open it, click again to close it.</li>
      <li><strong>New</strong> clears the search and returns to the full tree.</li>
      <li><strong>&lt;&lt;</strong> and <strong>&gt;&gt;</strong> step through the
          documents in tree order.</li>
    </ul>
    <h2>Search</h2>
    <ul>
      <li>Type in the field at the bottom left; results replace the tree as
          you type, and <strong>Search</strong> repeats the current word.</li>
      <li>Every document title in this vehicle is searched at once.</li>
    </ul>
    <h2>Zooming and moving a diagram</h2>
    <ul>
      <li>Scroll the wheel over a diagram to zoom about the pointer.</li>
      <li>Drag with the mouse to move it.</li>
      <li>The footer buttons and the keys <strong>+</strong>,
          <strong>-</strong> and <strong>0</strong> (fit) do the same.</li>
      <li>Diagrams are vector, so they stay sharp at any magnification.</li>
    </ul>
    <h2>What the marks in the tree mean</h2>
    <ul>
      <li><span class="wiring-dot" style="background:var(--amber)"></span>
          wiring diagram &nbsp;
          <span class="wiring-dot" style="background:var(--green)"></span>
          component location &nbsp;
          <span class="wiring-dot" style="background:#6ab0ff"></span>
          connector view</li>
      <li><span class="wiring-dot" style="background:#b98cff;border-radius:50%"></span>
          pin assignment &nbsp;
          <span class="wiring-dot" style="background:#ffd166;border-radius:50%"></span>
          specification values &nbsp;
          <span class="wiring-dot" style="background:var(--red)"></span>
          test procedure</li>
    </ul>
    <p>The diagrams, their titles and their arrangement are BMW's own, taken
       from WDS. Printing uses the browser's print dialog.</p>`;
  dom.view.appendChild(art);
  setActions([
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: back,
    },
  ]);
}
