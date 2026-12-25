/**
 * @file Repair/maintenance sub-tab: browse (Product Structure) or search
 * (Text Search) the repair manual. Never talks to the car.
 */

/* exported showRepair */

/** Whether the body-text index has loaded. */
let repairBodyReady = false;
/** Whether the body-text index was requested. */
let repairBodyTried = false;

/** The views, keyed by tab id. */
const REPAIR_VIEWS = [
  { id: 'product-structure', label: 'Product Structure' },
  { id: 'text-search', label: 'Text Search' },
];

/**
 * The section's state, kept across visits.
 * @type {object}
 */
const repairState = {
  /** Chassis the state belongs to */
  chassis: null,
  view: 'product-structure',
  query: '',
  scopes: { structures: true, title: true, document: false, number: false },
  /** Product Structure browser state */
  browse: { path: null, open: new Set(), hits: [], doc: null, loading: null },
  /** Text Search results */
  found: [],
  foundDoc: null,
};

/**
 * Put the view and open document in the URL; needs a saved car.
 * @returns {void}
 */
function repairStamp() {
  if (typeof history === 'undefined' || !history.replaceState) return;
  if (typeof istaRouteBuild !== 'function') return;
  const car =
    typeof istaState === 'object' && istaState && istaState.car
      ? istaState.car.id
      : null;
  if (!car) return;
  const open =
    repairState.view === 'text-search'
      ? repairState.foundDoc
      : repairState.browse.doc;
  const route = istaRouteBuild(
    'management',
    'repair',
    repairState.view,
    car,
    repairState.view,
    open ? String(open.id) : null
  );
  history.replaceState(null, '', '#' + route);
}

/**
 * Fit the kept state to the index about to be shown: another chassis starts
 * afresh, another car on the same one gets its own lists.
 * @param {object} idx
 * @param {string} chassis
 * @returns {void}
 */
function repairStateFor(idx, chassis) {
  const b = repairState.browse;
  if (repairState.chassis !== chassis) {
    repairState.chassis = chassis;
    repairBodyReady = false;
    repairBodyTried = false;
    b.path = b.doc = repairState.foundDoc = null;
    b.open.clear();
  }
  const same = (d) => (d ? repairFindDoc(idx, d.id) : null);
  b.loading = null;
  b.hits = repairDocsUnder(idx, b.path);
  b.doc = same(b.doc);
  repairState.found = repairSearch(idx, repairState.query, repairState.scopes);
  repairState.foundDoc = same(repairState.foundDoc);
}

/**
 * The repair manual as a browser source.
 * @param {object} idx
 * @param {string} chassis
 * @returns {object} a BrowserSource
 */
function repairSource(idx, chassis) {
  return {
    tree: repairBrowserTree(idx),
    /**
     * Every document under a node.
     * @param {string[]} path
     * @returns {object[]}
     */
    list: (path) => repairDocsUnder(idx, path),
    /**
     * The Type column: the document class code.
     * @param {object} d
     * @returns {string}
     */
    rowType: (d) => String(d.type || ''),
    /**
     * The Title column.
     * @param {object} d
     * @returns {string}
     */
    rowTitle: (d) => String(d.title || '(untitled)'),
    /**
     * The viewer's title bar.
     * @param {object} d
     * @returns {string}
     */
    docTitle: (d) => {
      const num = repairDocNumber(d);
      return (
        (num ? `${num} - ` : '') +
        String(d.title || '(untitled)') +
        (d.unsure ? ' (applicability unread)' : '')
      );
    },
    /**
     * The document's body, fetched and drawn.
     * @param {object} d
     * @returns {Promise<string>}
     */
    docHtml: async (d) =>
      repairDocHtml(d, await repairBody(chassis, d), chassis),
  };
}

/**
 * The Text Search form with its four scope boxes.
 * @returns {string} HTML
 */
function repairSearchFormHtml() {
  const box = (id, label, note) => {
    const on = !!repairState.scopes[id];
    const off = id === 'document' && !repairBodyReady;
    return (
      `<label class="rp-check${off ? ' rp-check-off' : ''}">` +
      `<input type="checkbox" data-scope="${esc(id)}"` +
      `${on ? ' checked' : ''}${off ? ' disabled' : ''}> ` +
      `<span>${esc(label)}</span>` +
      (note ? `<span class="rp-check-note">${esc(note)}</span>` : '') +
      `</label>`
    );
  };
  return (
    `<div class="rp-search-form">` +
    `<label class="rp-search-label" for="rp-q">Search string:</label>` +
    `<input type="search" id="rp-q" class="rp-search-input" ` +
    `value="${esc(repairState.query)}">` +
    box('structures', 'Search in structures') +
    box('title', 'Search in document title') +
    // Disabled, with a reason, until the body-text index loads.
    box(
      'document',
      'Search in document',
      repairBodyReady
        ? ''
        : repairBodyTried
          ? 'no text index in this build'
          : 'loading the text index'
    ) +
    box('number', 'Search for the document number') +
    `</div>`
  );
}

/**
 * The Repair/maintenance sub-tab.
 * @param {HTMLElement} host
 * @param {object|null} car - GarageCar
 * @param {string} chassis
 * @returns {Promise<void>}
 */
async function showRepair(host, car, chassis, view) {
  const code = String(chassis || '').toUpperCase();
  host.innerHTML =
    `<div class="ista-repair"><div class="rp-loading">` +
    `<span class="wiring-spinner"></span>` +
    `<span>Loading the repair manual…</span></div></div>`;
  const idx = await repairNarrow(await repairIndex(code), car, code);
  if (!host.isConnected) return;
  if (!idx) {
    host.innerHTML =
      `<div class="ista-none-box">No repair data in this build for ` +
      `${esc(code || 'this vehicle')}. Run tools/ista/repair_extract.py ` +
      `to add it.</div>`;
    return;
  }
  repairStateFor(idx, code);
  const src = repairSource(idx, code);

  // A deep link may name a view and a document; an explicit view wins.
  const route =
    typeof istaRouteParse === 'function' && typeof location !== 'undefined'
      ? istaRouteParse(String(location.hash || '').replace(/^#/, ''))
      : null;
  if (view && REPAIR_VIEWS.some((v) => v.id === view)) repairState.view = view;
  if (route && route.sub === 'repair') {
    if (!view && route.view && REPAIR_VIEWS.some((v) => v.id === route.view))
      repairState.view = route.view;
    if (route.item) {
      const doc = repairFindDoc(idx, route.item);
      if (doc) {
        // Open the tree on the document's subgroup.
        const path = [String(doc.g), String(doc.s)];
        repairState.browse.path = path;
        repairState.browse.open.add(path[0]);
        repairState.browse.open.add(path.join('/'));
        repairState.browse.hits = repairDocsUnder(idx, path);
        const match = repairState.browse.hits.find(
          (d) => String(d.id) === String(doc.id)
        );
        if (repairState.view === 'text-search') repairState.foundDoc = doc;
        else repairState.browse.doc = match || doc;
      }
    }
  }

  host.innerHTML = `<div class="ista-repair"><div class="rp-body"></div></div>`;
  const body = host.querySelector('.rp-body');

  /** Redraw whichever view is on. */
  function paint() {
    repairStamp();
    if (repairState.view === 'product-structure') {
      browserPaint(body, src, repairState.browse, {
        emptyTitle: 'Product structure',
        onChange: repairStamp,
        // The workshop shell draws its own panes.
        panes:
          typeof istaBrowseShell === 'function' ? istaBrowseShell() : undefined,
      });
      return;
    }
    paintSearch();
  }

  /** The Text Search view: form, results, or an open document. */
  function paintSearch() {
    if (repairState.foundDoc) {
      // The viewer steps through the search results.
      browserPaint(
        body,
        src,
        {
          path: null,
          open: new Set(),
          hits: repairState.found,
          doc: repairState.foundDoc,
          loading: null,
        },
        {
          onChange: (st) => {
            repairState.foundDoc = st.doc;
            repairStamp();
            if (!st.doc) paintSearch();
          },
        }
      );
      return;
    }
    const rows = repairState.found;
    body.innerHTML =
      `<div class="rp-search">` +
      repairSearchFormHtml() +
      `<div class="rp-results">${
        repairState.query
          ? browserRowsHtml(rows, src)
          : `<div class="rp-none">Type a search string.</div>`
      }</div></div>` +
      `<div class="rp-status">` +
      `<span class="rp-hits">Hits: ${rows.length} / ${rows.length}` +
      `&nbsp;&nbsp;Filter: Default</span>` +
      `<span class="rp-bottom">` +
      `<button type="button" class="rp-btn" disabled>Keyboard</button>` +
      `<button type="button" class="rp-btn rp-go">Start search</button>` +
      `</span></div>`;
    const q = body.querySelector('#rp-q');
    /** Re-run the search and redraw. */
    const run = () => {
      repairState.query = q.value;
      repairState.found = repairSearch(idx, q.value, repairState.scopes);
      paintSearch();
      const again = body.querySelector('#rp-q');
      if (again) {
        again.focus();
        again.setSelectionRange(again.value.length, again.value.length);
      }
    };
    q.oninput = () => {
      repairState.query = q.value;
      repairState.found = repairSearch(idx, q.value, repairState.scopes);
      body.querySelector('.rp-results').innerHTML = repairState.query
        ? browserRowsHtml(repairState.found, src)
        : `<div class="rp-none">Type a search string.</div>`;
      const hits = body.querySelector('.rp-hits');
      if (hits)
        hits.innerHTML =
          `Hits: ${repairState.found.length} / ${repairState.found.length}` +
          `&nbsp;&nbsp;Filter: Default`;
      wireFound();
    };
    // Load the body index once, then redraw.
    if (!repairBodyReady && !repairBodyTried) {
      repairBodyTried = true;
      repairBodyIndex(chassis).then((ok) => {
        if (repairState.chassis !== code) return;
        repairBodyReady = ok;
        if (ok && repairState.scopes.document)
          repairState.found = repairSearch(
            idx,
            repairState.query,
            repairState.scopes
          );
        if (body.isConnected) paint();
      });
    }
    body.querySelectorAll('[data-scope]').forEach((cb) => {
      cb.onchange = () => {
        repairState.scopes[cb.dataset.scope] = cb.checked;
        run();
      };
    });
    const go = body.querySelector('.rp-go');
    if (go) go.onclick = run;
    q.focus();
    wireFound();
  }

  /** Make each search result open its document. */
  function wireFound() {
    body.querySelectorAll('.rp-row').forEach((tr) => {
      tr.onclick = () => {
        const d = repairState.found[Number(tr.dataset.i)];
        if (!d) return;
        repairState.foundDoc = d;
        paintSearch();
      };
    });
  }

  paint();
}

if (typeof window !== 'undefined') {
  window.showRepair = showRepair;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    REPAIR_VIEWS,
    repairState,
    repairStateFor,
    repairSource,
    repairSearchFormHtml,
    showRepair,
  };
}
