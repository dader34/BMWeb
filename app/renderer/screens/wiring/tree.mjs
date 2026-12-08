/**
 * @file The wiring tree pane: diagram and document trees, search results,
 * deep-link expansion and document counts.
 */

import { esc } from './shell.mjs';
import { WIRING_KIND_LABEL } from './archive.mjs';
import {
  docsCategoryKeep,
  docsFlatIndex,
  docsTabEntry,
  docsTypeKind,
  docsTypeLabel,
} from './docs.mjs';
import {
  docsSubtreeHasMatch,
  docsVinMatch,
  wiringDiagramMatch,
  wiringSubtreeHasMatch,
  wiringVinFilterOn,
  wiringVinHit,
} from './vin.mjs';

/** Left padding of a top-level tree row, px. */
export const WIRING_TREE_INDENT_BASE = 10;
/** Extra left padding per nesting level, px. */
export const WIRING_TREE_INDENT_STEP = 12;
/** Most search results shown. */
export const WIRING_SEARCH_MAX_HITS = 300;
/** The kind-coloured dot at the start of a row. */
export const WIRING_DOT_HTML = '<span class="wiring-dot"></span>';
/** Star on a row that matches the decoded VIN. */
export const WIRING_VIN_STAR_HTML =
  '<span class="wiring-vinstar" title="Matches your vehicle">★</span>';

/**
 * Row indentation for a nesting depth.
 * @param {number} depth - 0 at the root
 * @returns {string} a CSS length
 */
export function wiringTreeIndent(depth) {
  return `${WIRING_TREE_INDENT_BASE + depth * WIRING_TREE_INDENT_STEP}px`;
}

/**
 * A row's class for its VIN verdict.
 * @param {WiringVinMatch} vm
 * @returns {string}
 */
export function wiringVinClass(vm) {
  return vm === 'match' ? ' vin-match' : vm === 'off' ? ' vin-off' : '';
}

/**
 * The star markup for a matching row.
 * @param {WiringVinMatch} vm
 * @returns {string}
 */
export function wiringVinStar(vm) {
  return vm === 'match' ? WIRING_VIN_STAR_HTML : '';
}

/**
 * What a leaf row needs to draw.
 * @typedef {Object} WiringLeafSpec
 * @property {string} kind - sets the dot colour
 * @property {string} html - inner markup, already escaped
 * @property {() => void} onClick
 * @property {WiringVinMatch} [vm] - VIN verdict
 * @property {number} [depth] - nesting depth; omitted on a search result
 * @property {string} [title] - tooltip
 */

/**
 * A leaf row button.
 * @param {WiringLeafSpec} spec
 * @returns {HTMLButtonElement}
 */
export function wiringLeafButton(spec) {
  const leaf = document.createElement('button');
  leaf.className =
    `wiring-leaf kind-${spec.kind}` + (spec.vm ? wiringVinClass(spec.vm) : '');
  if (spec.vm) leaf.dataset.vin = spec.vm;
  if (spec.depth != null) leaf.style.paddingLeft = wiringTreeIndent(spec.depth);
  leaf.innerHTML = spec.html;
  if (spec.title) leaf.title = spec.title;
  leaf.onclick = spec.onClick;
  return leaf;
}

/**
 * A spinner with a caption.
 * @param {string} text
 * @returns {HTMLDivElement}
 */
export function wiringLoadingEl(text) {
  const wait = document.createElement('div');
  wait.className = 'wiring-loading';
  wait.innerHTML =
    `<span class="wiring-spinner"></span>` + `<span>${esc(text)}</span>`;
  return wait;
}

/**
 * A collapsing folder row that builds its children on first open.
 * @template T
 * @param {T & {name: string}} c - the folder node
 * @param {HTMLElement} parent
 * @param {number} depth
 * @param {(node: T, parent: HTMLElement, depth: number) => void} recurse - draws the children
 * @param {(node: T) => boolean} hasMatch - whether the subtree matches the VIN
 * @returns {void}
 */
export function wiringMakeFolder(c, parent, depth, recurse, hasMatch) {
  const wrap = document.createElement('div');
  wrap.className = 'wiring-folderwrap';
  if (wiringVinHit && !hasMatch(c)) wrap.dataset.vinEmpty = '1';
  const btn = document.createElement('button');
  btn.className = 'wiring-folder';
  btn.style.paddingLeft = wiringTreeIndent(depth);
  btn.innerHTML =
    `<span class="wiring-caret">▸</span>` + `<span>${esc(c.name)}</span>`;
  const kids = document.createElement('div');
  kids.className = 'wiring-kids';
  kids.hidden = true;
  btn.onclick = () => {
    kids.hidden = !kids.hidden;
    btn.classList.toggle('open', !kids.hidden);
    if (!kids.dataset.built) {
      recurse(c, kids, depth + 1);
      kids.dataset.built = '1';
    }
  };
  wrap.appendChild(btn);
  wrap.appendChild(kids);
  parent.appendChild(wrap);
}

/**
 * Draw the wiring diagram tree; a childless leaf without a doc is a glossary entry.
 * @param {WiringTreeNode} node - subtree root
 * @param {HTMLElement} parent
 * @param {number} depth
 * @param {(entry: WiringTreeNode) => void} onOpen - opens a leaf
 * @returns {void}
 */
export function wiringRenderTree(node, parent, depth, onOpen) {
  const recurse = (n, p, d) => wiringRenderTree(n, p, d, onOpen);
  for (const c of node.children || []) {
    if (c.doc) {
      const vm = wiringDiagramMatch(c.doc);
      parent.appendChild(
        wiringLeafButton({
          kind: c.kind,
          vm,
          depth,
          html:
            WIRING_DOT_HTML +
            `<span class="wiring-leaf-name">${esc(c.name)}</span>` +
            wiringVinStar(vm),
          title: WIRING_KIND_LABEL[c.kind] || c.kind,
          onClick: () => onOpen(c),
        })
      );
    } else if (c.children && c.children.length > 0) {
      wiringMakeFolder(c, parent, depth, recurse, wiringSubtreeHasMatch);
    } else {
      parent.appendChild(
        wiringLeafButton({
          kind: 'specs',
          depth,
          html:
            `<span class="wiring-dot" style="background: var(--amber);"></span>` +
            `<span class="wiring-leaf-name">${esc(c.name)}</span>`,
          title: 'Signal / Component definition',
          onClick: () => onOpen(c),
        })
      );
    }
  }
}

/**
 * Draw the ISTA document tree.
 * @param {DocsTreeNode} node - subtree root
 * @param {HTMLElement} parent
 * @param {number} depth
 * @param {(entry: WiringTabEntry) => void} onOpen - opens a document tab
 * @returns {void}
 */
export function wiringRenderDocsTree(node, parent, depth, onOpen) {
  const recurse = (n, p, d) => wiringRenderDocsTree(n, p, d, onOpen);
  for (const d of node.docs || []) {
    const vm = docsVinMatch(d);
    parent.appendChild(
      wiringLeafButton({
        kind: docsTypeKind(d.type),
        vm,
        depth,
        html:
          WIRING_DOT_HTML +
          `<span class="wiring-leaf-name">${esc(d.title)}</span>` +
          wiringVinStar(vm) +
          `<span class="docs-badge">${esc(d.type)}</span>`,
        title: docsTypeLabel(d.type),
        onClick: () => onOpen(docsTabEntry(d)),
      })
    );
  }
  for (const c of node.children || []) {
    if (!c.children && !c.docs) continue;
    wiringMakeFolder(c, parent, depth, recurse, docsSubtreeHasMatch);
  }
}

/**
 * Count the diagrams shown under the current VIN filter.
 * @param {WiringTreeNode} tree
 * @returns {number}
 */
export function wiringCountShown(tree) {
  let n = 0;
  (function walk(node) {
    for (const c of node.children || []) {
      if (c.doc) {
        if (!wiringVinFilterOn || wiringDiagramMatch(c.doc) !== 'off') n++;
      } else if (c.children) walk(c);
    }
  })(tree);
  return n;
}

/**
 * The nodes from the root down to a document, leaf last.
 * @param {WiringTreeNode} node - subtree root
 * @param {string} doc - doc id
 * @param {WiringTreeNode[]} [trail] - folders walked so far
 * @returns {WiringTreeNode[] | null}
 */
export function wiringDocPath(node, doc, trail = []) {
  for (const c of node.children || []) {
    if (c.doc === doc) return trail.concat(c);
    if (c.children && c.children.length) {
      const r = wiringDocPath(c, doc, trail.concat(c));
      if (r) return r;
    }
  }
  return null;
}

/**
 * A folder button's label, without the caret.
 * @param {HTMLElement} b - a .wiring-folder button
 * @returns {string}
 */
export function wiringFolderLabel(b) {
  const span = b.querySelector('span:not(.wiring-caret)');
  return (span ? span.textContent : b.textContent).trim();
}

/**
 * Expand the tree down to a document and highlight it.
 * @param {HTMLElement} treeEl - the tree pane
 * @param {WiringTreeNode} tree
 * @param {string} doc - doc id
 * @returns {void}
 */
export function wiringExpandTreeToDoc(treeEl, tree, doc) {
  const path = wiringDocPath(tree, doc);
  if (!path) return;
  let container = treeEl;
  for (let i = 0; i < path.length - 1; i++) {
    const name = path[i].name;
    const folder = [
      ...container.querySelectorAll(
        ':scope > div > .wiring-folder, :scope > .wiring-folder'
      ),
    ].find((b) => wiringFolderLabel(b) === name);
    if (!folder) return;
    if (!folder.classList.contains('open')) folder.click();
    container = folder.parentElement.querySelector('.wiring-kids') || container;
  }
  const leaf = [...container.querySelectorAll(':scope > .wiring-leaf')].find(
    (b) =>
      (b.querySelector('.wiring-leaf-name') || {}).textContent ===
      path[path.length - 1].name
  );
  if (leaf) {
    treeEl
      .querySelectorAll('.wiring-leaf.active')
      .forEach((a) => a.classList.remove('active'));
    leaf.classList.add('active');
    leaf.scrollIntoView({ block: 'center' });
  }
}

/**
 * Title search in the active category.
 * @param {string} q - trimmed, lower-cased
 * @param {WiringCategory} cat
 * @param {WiringIndexEntry[]} index - the flat diagram index
 * @param {DocsTreeNode | null} docsTree - null before it loads
 * @returns {WiringIndexEntry[] | DocsIndexEntry[]}
 */
export function wiringSearchHits(q, cat, index, docsTree) {
  if (cat === 'diagrams') {
    return index
      .filter((e) => e.name.toLowerCase().includes(q))
      .slice(0, WIRING_SEARCH_MAX_HITS);
  }
  return docsFlatIndex(docsTree, docsCategoryKeep(cat))
    .filter((d) => d.title.toLowerCase().includes(q))
    .slice(0, WIRING_SEARCH_MAX_HITS);
}

/**
 * Flat search results, each with its folder.
 * @param {WiringIndexEntry[] | DocsIndexEntry[]} hits
 * @param {WiringCategory} cat
 * @param {(entry: WiringTabEntry) => void} onOpen
 * @returns {HTMLDivElement}
 */
export function wiringSearchResultsEl(hits, cat, onOpen) {
  const wrap = document.createElement('div');
  wrap.className = 'wiring-results';
  if (cat === 'diagrams') {
    hits.forEach((e) => {
      wrap.appendChild(
        wiringLeafButton({
          kind: e.kind,
          html:
            WIRING_DOT_HTML +
            `<span class="wiring-leaf-name">${esc(e.name)}</span>` +
            `<span class="wiring-trail">${esc(e.trail.slice(-1)[0] || '')}</span>`,
          onClick: () => onOpen(e),
        })
      );
    });
  } else {
    hits.forEach((d) => {
      wrap.appendChild(
        wiringLeafButton({
          kind: docsTypeKind(d.type),
          html:
            WIRING_DOT_HTML +
            `<span class="wiring-leaf-name">${esc(d.title)}` +
            `<span class="wiring-trail">${esc((d.trail || []).slice(-2).join(' › '))}</span></span>` +
            `<span class="docs-badge">${esc(d.type)}</span>`,
          onClick: () => onOpen(docsTabEntry(d)),
        })
      );
    });
  }
  if (!hits.length) wrap.innerHTML = `<div class="wiring-empty">no match</div>`;
  return wrap;
}
