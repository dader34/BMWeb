/**
 * @file Tree, document list and document viewer for structure pages such
 * as the repair manual.
 *
 * @typedef {object} BrowserNode
 * @property {string} id - unique among siblings
 * @property {string} label
 * @property {string} [num] - leading number
 * @property {number} [n] - documents under it, all levels
 * @property {BrowserNode[]} [kids]
 *
 * @typedef {object} BrowserSource
 * @property {BrowserNode[]} tree
 * @property {(path: string[]) => object[]|Promise<object[]>} list - every
 *   document under the node at this path
 * @property {(doc: object) => string} rowType
 * @property {(doc: object) => string} rowTitle
 * @property {(doc: object) => string} docTitle
 * @property {(doc: object) => Promise<string>} docHtml
 * @property {(doc: object) => string} [docId] - stable id for deep links
 */

/* exported browserPaint browserNodeAt browserCrumb browserTreeHtml
   browserRowsHtml browserFlatten */

/** Max rows drawn in the table. */
const BROWSER_ROW_CAP = 800;

/**
 * Every node of a tree, depth first, with its path.
 * @param {BrowserNode[]} nodes
 * @param {string[]} [prefix]
 * @returns {Array<{node: BrowserNode, path: string[], depth: number}>}
 */
function browserFlatten(nodes, prefix) {
  const base = prefix || [];
  const out = [];
  for (const node of nodes || []) {
    const path = base.concat([String(node.id)]);
    out.push({ node, path, depth: path.length - 1 });
    if (node.kids && node.kids.length)
      out.push(...browserFlatten(node.kids, path));
  }
  return out;
}

/**
 * The node a path of ids reaches, or null.
 * @param {BrowserNode[]} tree
 * @param {string[]|null} path
 * @returns {BrowserNode|null}
 */
function browserNodeAt(tree, path) {
  if (!path || !path.length) return null;
  let nodes = tree || [];
  let found = null;
  for (const want of path) {
    found = (nodes || []).find((n) => String(n.id) === String(want)) || null;
    if (!found) return null;
    nodes = found.kids || [];
  }
  return found;
}

/**
 * The pane title: the selected node's path ("21 Clutch / 2100 Clutch, check").
 * @param {BrowserNode[]} tree
 * @param {string[]|null} path
 * @param {string} fallback - when nothing is selected
 * @returns {string} plain text
 */
function browserCrumb(tree, path, fallback) {
  if (!path || !path.length) return fallback;
  const bits = [];
  let nodes = tree || [];
  for (const want of path) {
    const node = (nodes || []).find((n) => String(n.id) === String(want));
    if (!node) break;
    bits.push([node.num, node.label].filter(Boolean).join(' ').trim());
    nodes = node.kids || [];
  }
  return bits.length ? bits.join(' / ') : fallback;
}

/**
 * The tree as rows, with +/- expanders and indent by depth.
 * @param {BrowserNode[]} tree
 * @param {Set<string>} open - expanded paths, joined by '/'
 * @param {string[]|null} sel
 * @returns {string} HTML
 */
function browserTreeHtml(tree, open, sel) {
  if (!tree || !tree.length)
    return `<div class="rp-none">Nothing in this structure.</div>`;
  const selKey = sel ? sel.join('/') : null;

  /**
   * One level of nodes, with their open children.
   * @param {BrowserNode[]} nodes
   * @param {string[]} prefix
   * @returns {string} HTML
   */
  const level = (nodes, prefix) =>
    (nodes || [])
      .map((node) => {
        const path = prefix.concat([String(node.id)]);
        const key = path.join('/');
        const kids = node.kids || [];
        const isOpen = open.has(key);
        const on = selKey === key;
        const depth = path.length - 1;
        return (
          `<button type="button" class="rp-node` +
          `${depth ? ' rp-node-deep' : ''}${on ? ' on' : ''}" ` +
          `data-path="${esc(key)}" ` +
          `style="padding-left:${8 + depth * 18}px" ` +
          (kids.length ? `aria-expanded="${isOpen}"` : '') +
          `>` +
          `<span class="rp-twist">${
            kids.length ? (isOpen ? '−' : '+') : ''
          }</span>` +
          (node.num
            ? `<span class="rp-node-num">${esc(node.num)}</span>`
            : '') +
          `<span class="rp-node-name">${esc(node.label || '')}</span>` +
          (node.n
            ? `<span class="rp-node-n">${node.n}</span>`
            : '<span class="rp-node-n"></span>') +
          `</button>` +
          (isOpen && kids.length ? level(kids, path) : '')
        );
      })
      .join('');
  return level(tree, []);
}

/**
 * The Type / Title table.
 * @param {object[]} rows
 * @param {BrowserSource} src
 * @param {number} [selected] - open row index
 * @returns {string} HTML
 */
function browserRowsHtml(rows, src, selected) {
  const head =
    `<table class="rp-rows"><thead><tr>` +
    `<th class="rp-col-type">Type</th><th class="rp-col-title">Title</th>` +
    `</tr></thead>`;
  if (!rows || !rows.length) return head + `<tbody></tbody></table>`;
  const shown = rows.slice(0, BROWSER_ROW_CAP);
  const body = shown
    .map(
      (d, i) =>
        `<tr class="rp-row${i === selected ? ' on' : ''}" data-i="${i}">` +
        `<td class="rp-col-type">${esc(src.rowType(d))}</td>` +
        `<td class="rp-col-title">${esc(src.rowTitle(d))}</td></tr>`
    )
    .join('');
  return (
    head +
    `<tbody>${body}</tbody></table>` +
    (rows.length > shown.length
      ? `<p class="rp-more">${rows.length - shown.length} more not shown. ` +
        `Pick a node further down, or search.</p>`
      : '')
  );
}

/**
 * Draw and run the browser in a host element.
 * @param {HTMLElement} host
 * @param {BrowserSource} src
 * @param {object} state - {path, open, hits, doc, loading}, kept by the caller
 * @param {object} [opts] - {emptyTitle, onChange, panes}
 * @returns {void}
 */
function browserPaint(host, src, state, opts) {
  const options = opts || {};
  const stamp = () => {
    if (typeof options.onChange === 'function') options.onChange(state);
  };

  /** Redraw everything for the current state. */
  function paint() {
    stamp();
    if (state.doc) return paintDoc();
    // A caller may draw the panes itself; false means draw them here.
    if (typeof options.panes === 'function') {
      Promise.resolve(options.panes({ host, src, state, paint })).then((ok) => {
        if (!ok && host.isConnected && !state.doc) paintPanes();
      });
      return;
    }
    paintPanes();
  }

  /** The two panes, the hits line and the bottom bar. */
  function paintPanes() {
    const rows = state.hits || [];
    const title = browserCrumb(
      src.tree,
      state.path,
      options.emptyTitle || 'Structure'
    );
    host.innerHTML =
      `<div class="rp-split">` +
      `<aside class="rp-pane">` +
      `<div class="rp-pane-head">` +
      `<span class="rp-pane-title">${esc(title)}</span>` +
      `<button type="button" class="rp-collapse">Collapse all</button>` +
      `</div>` +
      `<div class="rp-tree">${browserTreeHtml(
        src.tree,
        state.open,
        state.path
      )}</div></aside>` +
      `<section class="rp-results">` +
      (state.loading
        ? `<div class="rp-searching">` +
          `<div class="rp-searching-t">Searching...</div>` +
          `<div class="rp-bar"><div class="rp-bar-fill"></div></div>` +
          `<button type="button" class="rp-cancel">Cancel</button></div>`
        : browserRowsHtml(rows, src)) +
      `</section></div>` +
      `<div class="rp-status">` +
      `<span class="rp-hits">Hits: ${rows.length} / ${rows.length}` +
      `&nbsp;&nbsp;Filter: Default</span></div>`;

    host.querySelectorAll('.rp-node').forEach((b) => {
      b.onclick = () => pick(String(b.dataset.path).split('/'));
    });
    const collapse = host.querySelector('.rp-collapse');
    if (collapse)
      collapse.onclick = () => {
        state.open.clear();
        paint();
      };
    const cancel = host.querySelector('.rp-cancel');
    if (cancel)
      cancel.onclick = () => {
        // A cancelled load leaves the previous list standing.
        state.loading = null;
        paint();
      };
    wireRows(rows);
  }

  /**
   * Select a node, expand it and list its documents; a second click closes it.
   * @param {string[]} path
   * @returns {void}
   */
  function pick(path) {
    const key = path.join('/');
    if (state.path && state.path.join('/') === key && state.open.has(key))
      state.open.delete(key);
    else state.open.add(key);
    state.path = path;
    const token = {};
    state.loading = token;
    paint();
    Promise.resolve(src.list(path)).then((rows) => {
      // Ignore a stale load.
      if (state.loading !== token) return;
      state.loading = null;
      state.hits = rows || [];
      if (host.isConnected) paint();
    });
  }

  /** The open document, over both panes. */
  function paintDoc() {
    const doc = state.doc;
    const rows = state.hits || [];
    const at = rows.indexOf(doc);
    host.innerHTML =
      `<div class="rp-doc">` +
      `<div class="rp-doc-bar">` +
      `<span class="rp-doc-bar-t">${esc(src.docTitle(doc))}</span>` +
      `<span class="rp-doc-nav">` +
      `<button type="button" class="rp-prev" title="Previous document"` +
      `${at > 0 ? '' : ' disabled'}>◀</button>` +
      `<button type="button" class="rp-next" title="Next document"` +
      `${at >= 0 && at < rows.length - 1 ? '' : ' disabled'}>▶</button>` +
      `<button type="button" class="rp-x" title="Close">✕</button>` +
      `</span></div>` +
      `<div class="rp-doc-body"><div class="rp-loading">` +
      `<span class="wiring-spinner"></span></div></div></div>` +
      `<div class="rp-status">` +
      `<span class="rp-hits">Hits: ${rows.length} / ${rows.length}` +
      `&nbsp;&nbsp;Filter: Default</span>` +
      `<span class="rp-bottom">` +
      `<button type="button" class="rp-btn" disabled>Parts information</button>` +
      `<button type="button" class="rp-btn rp-close">Close</button>` +
      `</span></div>`;
    const body = host.querySelector('.rp-doc-body');
    Promise.resolve(src.docHtml(doc)).then((html) => {
      if (state.doc === doc && body.isConnected) body.innerHTML = html;
    });
    const close = () => {
      state.doc = null;
      paint();
    };
    host.querySelector('.rp-x').onclick = close;
    host.querySelector('.rp-close').onclick = close;
    const prev = host.querySelector('.rp-prev');
    const next = host.querySelector('.rp-next');
    if (prev && at > 0)
      prev.onclick = () => {
        state.doc = rows[at - 1];
        paint();
      };
    if (next && at >= 0 && at < rows.length - 1)
      next.onclick = () => {
        state.doc = rows[at + 1];
        paint();
      };
  }

  /**
   * Make each drawn row open its document.
   * @param {object[]} rows
   * @returns {void}
   */
  function wireRows(rows) {
    host.querySelectorAll('.rp-row').forEach((tr) => {
      tr.onclick = () => {
        const d = rows[Number(tr.dataset.i)];
        if (!d) return;
        state.doc = d;
        paint();
      };
    });
  }

  paint();
  return { paint, pick };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    BROWSER_ROW_CAP,
    browserFlatten,
    browserNodeAt,
    browserCrumb,
    browserTreeHtml,
    browserRowsHtml,
    browserPaint,
  };
}
