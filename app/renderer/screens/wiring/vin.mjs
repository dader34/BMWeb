/**
 * @file VIN identification for wiring: scores diagrams and documents against
 * a decoded VIN and draws the "my car" filter banner.
 */

import {
  bodyLabel,
  esc,
  hasVinDecoder,
  showApps,
  showChassis,
  showVinDecoder,
} from './shell.mjs';
import { wiringApplicability } from './applicability.mjs';
import { wiringHasChassis } from './archive.mjs';
import { showWiringChassis } from './picker.mjs';
import { showWiring } from './screen.mjs';

/**
 * A decoded VIN.
 * @typedef {Object} WiringVinHit
 * @property {string} chassis - chassis code (E46, ...)
 * @property {string} [vin] - the VIN as typed, upper-cased
 * @property {string} [model] - model name (325i, ...)
 * @property {string} [body] - body code
 * @property {string} [motor] - engine code
 * @property {string} [steer] - 'L' or 'R'
 * @property {string} [prod] - build date, YYYYMM(..)
 */

/** localStorage key of wiring's own saved-vehicles list. */
export const WIRING_VINS_KEY = 'wiringVins';

/**
 * The VIN the current wiring view is filtered against.
 * @type {WiringVinHit | null}
 */
export let wiringVinHit = null;

/**
 * Set the VIN the tree and search filter by.
 * @param {object|null} hit
 * @returns {void}
 */
export function setWiringVinHit(hit) {
  wiringVinHit = hit;
}

/**
 * Whether the "my car" filter is on.
 * @type {boolean}
 */
export let wiringVinFilterOn = false;

/**
 * Match a diagram against the current VIN, by doc id.
 * @param {string} doc - doc id
 * @returns {WiringVinMatch}
 */
export function wiringDiagramMatch(doc) {
  if (!wiringVinHit || typeof wiringApplicability === 'undefined')
    return 'neutral';
  return wiringApplicability.match(doc, wiringVinHit);
}

/**
 * Whether a folder stays visible under the "my car" filter: hidden only when every diagram is 'off'.
 * @param {WiringTreeNode} node
 * @returns {boolean}
 */
export function wiringSubtreeHasMatch(node) {
  let sawDoc = false;
  const stack = [node];
  while (stack.length) {
    const n = stack.pop();
    for (const c of n.children || []) {
      if (c.doc) {
        sawDoc = true;
        if (wiringDiagramMatch(c.doc) !== 'off') return true;
      } else if (c.children) stack.push(c);
    }
  }
  return !sawDoc; // keep folders with no diagrams
}

/**
 * Match an ISTA document against the current VIN.
 * @param {DocsEntry} d
 * @returns {WiringVinMatch}
 */
export function docsVinMatch(d) {
  if (!wiringVinHit || !d.a) return 'neutral';
  return wiringApplicability.matchRule(d.a, wiringVinHit);
}

/**
 * Whether a docs folder has any document not 'off' for the VIN.
 * @param {DocsTreeNode} node
 * @returns {boolean}
 */
export function docsSubtreeHasMatch(node) {
  if (!wiringVinHit) return true;
  for (const d of node.docs || []) if (docsVinMatch(d) !== 'off') return true;
  for (const c of node.children || []) if (docsSubtreeHasMatch(c)) return true;
  return false;
}

/**
 * The parts catalogue's VIN decoder, set up to open wiring.
 * @returns {void}
 */
export function showWiringVinDecoder() {
  if (!hasVinDecoder()) {
    showWiringChassis();
    return;
  }
  showVinDecoder({
    eyebrow: 'WDS',
    title: 'Vehicle Identification',
    subtitle:
      'Enter your VIN, or identify your vehicle by series, body and model, to open its wiring.',
    crumbs: [
      { label: 'Vehicles', fn: showChassis },
      { label: 'Apps', fn: showApps },
      { label: 'Wiring', fn: showWiringChassis },
      { label: 'VIN' },
    ],
    back: showWiringChassis,
    savedKey: WIRING_VINS_KEY,
    resolvable: (chassis) => wiringHasChassis(chassis),
    openLabel: (disp) => `Open ${disp} diagrams →`,
    unavailable: (disp) => `⚠ No wiring diagrams shipped for ${disp} yet.`,
    onResolve: (hit) => showWiring(hit.chassis, null, hit),
  });
}

/**
 * The "Identify by VIN" card on the wiring chassis picker.
 * @returns {HTMLButtonElement}
 */
export function buildWiringVinBox() {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'wiring-vin-entry';
  card.innerHTML = `
    <span class="wiring-vin-entry-body">
      <span class="wiring-vin-entry-title">Identify by VIN</span>
      <span class="wiring-vin-entry-desc">Enter a VIN, or pick year / make / model, to open its wiring</span>
    </span>
    <span class="wiring-vin-entry-arrow">→</span>`;
  card.onclick = () => showWiringVinDecoder();
  return card;
}

/**
 * One-line description of the decoded car.
 * @param {WiringVinHit} hit
 * @returns {string}
 */
export function wiringVinDescription(hit) {
  return [
    hit.model,
    hit.body ? bodyLabel(hit.body) : '',
    hit.motor,
    // a build date may be just the year
    String(hit.prod || '').replace(/^(\d{4})(\d{2}).*$/, '$1-$2'),
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The "my car" banner with a My car / Show all toggle; call `_applyFilter` once the tree exists.
 * @param {WiringVinHit} hit
 * @param {HTMLElement | null} body - the element whose class carries the filter
 * @param {() => void} refreshCount - re-count the shown documents
 * @returns {HTMLDivElement & {_applyFilter: (on: boolean) => void}}
 */
export function buildWiringVinBanner(hit, body, refreshCount) {
  const banner = document.createElement('div');
  banner.className = 'wiring-vinbanner';
  banner.innerHTML = `
        <div class="wiring-vinbanner-veh">
          <span class="wiring-vinbanner-desc">${esc(wiringVinDescription(hit))}</span>
          <span class="wiring-vinbanner-vin">${esc(hit.vin || '')}</span>
        </div>
        <div class="wiring-vinseg" role="group" aria-label="Diagram filter">
          <button type="button" class="wiring-vinseg-btn" data-mode="mine">My car</button>
          <button type="button" class="wiring-vinseg-btn" data-mode="all">Show all</button>
        </div>`;
  const seg = banner.querySelector('.wiring-vinseg');
  const applyFilter = (on) => {
    wiringVinFilterOn = on;
    body?.classList.toggle('vin-filtered', on);
    seg
      .querySelectorAll('.wiring-vinseg-btn')
      .forEach((b) =>
        b.classList.toggle('active', b.dataset.mode === (on ? 'mine' : 'all'))
      );
    refreshCount();
  };
  seg
    .querySelectorAll('.wiring-vinseg-btn')
    .forEach((b) => (b.onclick = () => applyFilter(b.dataset.mode === 'mine')));
  wiringVinFilterOn = true;
  banner._applyFilter = applyFilter;
  return banner;
}
