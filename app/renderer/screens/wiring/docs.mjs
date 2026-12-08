/**
 * @file ISTA reference documents (.docs archives): loading, category split
 * and rendering helpers for the Wiring & Documents screen.
 */

import { dispChassis, fflate, inlineDocs, renderTpChapter } from './shell.mjs';
import { wiringFetchArchive } from './archive.mjs';

/**
 * One ISTA document in the tree.
 * @typedef {Object} DocsEntry
 * @property {string | number} id
 * @property {string} title
 * @property {string} type - A DOCS_TYPE_LABEL key.
 * @property {WiringApplicabilityRule} [a] - Embedded applicability.
 */

/**
 * A folder of the component tree.
 * @typedef {Object} DocsTreeNode
 * @property {string} name - '' at the root.
 * @property {DocsTreeNode[]} [children]
 * @property {DocsEntry[]} [docs]
 */

/**
 * A loaded .docs archive.
 * @typedef {Object} DocsArchive
 * @property {DocsTreeNode} tree
 * @property {Map<string, Uint8Array>} files
 */

/**
 * A search hit with its folder path.
 * @typedef {DocsEntry & {trail: string[]}} DocsIndexEntry
 */

/**
 * Screen categories: 'diagrams' is the wiring tree; the others split ISTA documents.
 * @typedef {'diagrams' | 'components' | 'repair'} WiringCategory
 */

/** @type {Map<string, DocsArchive>} chassis -> archive */
export const DOCS_CACHE = new Map();

/**
 * Document type -> label.
 * @type {Object<string, string>}
 */
export const DOCS_TYPE_LABEL = {
  REP: 'Repair',
  FKB: 'Fault code',
  EBO: 'Installation location',
  STA: 'Connector view',
  FUB: 'Functional description',
  PIB: 'Pin assignment',
  TED: 'Technical data',
  AZD: 'Tightening torques',
  SWZ: 'Special tool',
  FTD: 'Technical information',
  SIT: 'Service information',
  SBS: 'Reference',
  SWS: 'Special equipment',
  NEU: "What's new",
  MSM: 'Mobile service',
  FEB: 'Troubleshooting',
  REH: 'Repair note',
  COM: 'Compilation',
  GPI: 'Programming/coding',
};

/**
 * Document type -> wiring kind, for the dot colour.
 * @type {Object<string, string>}
 */
export const DOCS_TYPE_KIND = {
  REP: 'test',
  FEB: 'test',
  REH: 'test',
  PIB: 'pins',
  STA: 'connector',
  EBO: 'location',
  TED: 'specs',
  AZD: 'specs',
  SWZ: 'specs',
  SWS: 'specs',
  FUB: 'description',
  FTD: 'description',
  SIT: 'description',
  SBS: 'description',
  NEU: 'description',
  MSM: 'description',
  COM: 'description',
  GPI: 'description',
  FKB: 'schematic',
};

/**
 * Types in the Components category; Repair is the rest.
 * @type {Set<string>}
 */
export const DOCS_COMPONENT_TYPES = new Set(['PIB', 'STA', 'EBO', 'FUB']);

/**
 * Label for a document type.
 * @param {string} type
 * @returns {string}
 */
export function docsTypeLabel(type) {
  return DOCS_TYPE_LABEL[type] || type;
}

/**
 * Wiring kind for a document type.
 * @param {string} type
 * @returns {string}
 */
export function docsTypeKind(type) {
  return DOCS_TYPE_KIND[type] || 'document';
}

/**
 * Load a car's .docs archive once.
 * @param {string} chassisId - Any case.
 * @returns {Promise<DocsArchive>}
 */
export async function loadDocs(chassisId) {
  const id = chassisId.toUpperCase();
  if (DOCS_CACHE.has(id)) return DOCS_CACHE.get(id);
  const inline = (inlineDocs() || {})[id] || null;
  const data = await wiringFetchArchive(
    `docs/${id}.docs`,
    inline,
    `no reference documents shipped for ${dispChassis(id)}`
  );
  DOCS_CACHE.set(id, data);
  return data;
}

/**
 * A parsed document body, or null.
 * @param {DocsArchive} data
 * @param {string | number} docId
 * @returns {{chapters?: any[]} | null}
 */
export function docsDoc(data, docId) {
  const raw = data.files.get(`docs/${docId}.json`);
  if (!raw) return null;
  try {
    return JSON.parse(fflate.strFromU8(raw));
  } catch {
    return null;
  }
}

/**
 * One chapter as HTML.
 * @param {any} ch
 * @returns {string}
 */
export function docsChapterHtml(ch) {
  return renderTpChapter(ch, { breaks: true });
}

/**
 * The type filter for a category.
 * @param {WiringCategory} cat - 'components' or 'repair'
 * @returns {(type: string) => boolean}
 */
export function docsCategoryKeep(cat) {
  return cat === 'components'
    ? (t) => DOCS_COMPONENT_TYPES.has(t)
    : (t) => !DOCS_COMPONENT_TYPES.has(t);
}

/**
 * A copy of the tree with only kept types and no empty branches.
 * @param {DocsTreeNode} node
 * @param {(type: string) => boolean} keep
 * @returns {DocsTreeNode | null}
 */
export function docsPruneTree(node, keep) {
  const docs = (node.docs || []).filter((d) => keep(d.type));
  const kids = (node.children || [])
    .map((c) => docsPruneTree(c, keep))
    .filter(Boolean);
  if (!docs.length && !kids.length) return null;
  const out = { name: node.name };
  if (kids.length) out.children = kids;
  if (docs.length) out.docs = docs;
  return out;
}

/**
 * Documents in a subtree.
 * @param {DocsTreeNode} node
 * @returns {number}
 */
export function docsCount(node) {
  let n = (node.docs || []).length;
  for (const c of node.children || []) n += docsCount(c);
  return n;
}

/**
 * Every kept document with its folder path, for search.
 * @param {DocsTreeNode | null | undefined} tree
 * @param {(type: string) => boolean} keep
 * @returns {DocsIndexEntry[]}
 */
export function docsFlatIndex(tree, keep) {
  if (!tree) return [];
  const out = [];
  (function walk(node, trail) {
    const here = node.name ? [...trail, node.name] : trail;
    for (const d of node.docs || []) {
      if (keep(d.type)) out.push({ ...d, trail: here });
    }
    for (const c of node.children || []) walk(c, here);
  })(tree, []);
  return out;
}

/**
 * Find a document by id.
 * @param {DocsTreeNode} node
 * @param {string | number} docId
 * @returns {DocsEntry | null}
 */
export function docsFindById(node, docId) {
  for (const d of node.docs || []) if (String(d.id) === String(docId)) return d;
  for (const c of node.children || []) {
    const hit = docsFindById(c, docId);
    if (hit) return hit;
  }
  return null;
}

/**
 * A tab entry for an ISTA document, keyed "d:<id>".
 * @param {DocsEntry} d
 * @returns {WiringTabEntry}
 */
export function docsTabEntry(d) {
  return {
    doc: 'd:' + d.id,
    docId: d.id,
    name: d.title,
    kind: d.type,
    isDoc: true,
  };
}

/**
 * Rebuild an ISTA document tab entry from its id.
 * @param {string} docId
 * @param {string} name
 * @param {string} kind - Document type, or ''.
 * @returns {WiringTabEntry}
 */
export function docsTabEntryById(docId, name, kind) {
  return { doc: 'd:' + docId, docId, name, kind, isDoc: true };
}
