/**
 * @file Parts catalogue screens above the diagrams: chassis picker, main-group
 * grid with vehicle filter, printable index, and deep links.
 */

import { etkChassisList, etkImageUrl, loadEtk } from './data.mjs';
import { etkCarLabel, etkVariantLabel } from './labels.mjs';
import { etkMatchVariant, showVinDecoder } from './identify.mjs';
import { showEtkGroup } from './diagram.mjs';
import {
  dispChassis,
  errorBlock,
  esc,
  garageFindByVin,
  head,
  makeDropdown,
  printDoc,
  printTable,
  routeSetFiltered,
  screenOwner,
  setActions,
  setCrumbs,
  showApps,
  showChassis,
  stagger,
  appName,
  chassisTag,
  dom,
  setLastScreen,
} from './shell.mjs';

/**
 * The vehicle filter for the current chassis.
 * @typedef {object} EtkFilterState
 * @property {number|null} variant - index into EtkTree.variants, null = all
 * @property {string|null} variantLabel - variant caption, for printouts
 */

/** @type {EtkFilterState} */
export const ETK_STATE = {
  variant: null,
  variantLabel: null,
  showAll: false,
  // Car facts for line validity; a hand-picked variant has no build month.
  prod: null,
  steer: null,
  auto: null,
  // Source VIN, null for a hand-picked variant.
  vin: null,
  // Line-condition inputs: type key, plant, option codes, user answers.
  typ: null,
  werk: null,
  sa: [],
  answers: {},
};

/**
 * Set the car facts used to judge line validity.
 * @param {object|null} variant - EtkVariant
 * @param {{prod?: string|number, steer?: string}|null} [hit] - decoded VIN
 * @returns {void}
 */
function etkSetCarFacts(variant, hit) {
  const prod = hit && hit.prod ? String(hit.prod).slice(0, 6) : '';
  ETK_STATE.prod = /^\d{6}$/.test(prod) ? Number(prod) : null;
  const steer = String((hit && hit.steer) || (variant && variant.steer) || '');
  ETK_STATE.steer = steer === 'L' || steer === 'R' ? steer : null;
  const gear = String((variant && variant.gear) || '');
  ETK_STATE.auto = gear === 'A' || gear === 'M' ? gear : null;
  ETK_STATE.vin = hit && hit.vin ? String(hit.vin).toUpperCase() : null;
  ETK_STATE.typ = variant && variant.key ? String(variant.key) : null;
  ETK_STATE.werk = null;
  // Option codes the Garage has for this VIN.
  const saved =
    ETK_STATE.vin && typeof garageFindByVin === 'function'
      ? garageFindByVin(ETK_STATE.vin)
      : null;
  ETK_STATE.sa = saved && Array.isArray(saved.sa) ? saved.sa.slice() : [];
  ETK_STATE.answers = {};
}

const ETK_FKEY_SLOTS = 9;

/** Animation stagger, ms. */
const ETK_STAGGER_CARDS = 22;

const ETK_STAGGER_GRID = 16;

const ETK_VARIANT_ROW_CAP = 200;

/**
 * The Esc / Back action.
 * @param {() => void} fn
 * @returns {{ key: string, keyLabel: string, label: string, kind: string, fn: () => void }}
 */
export function etkBackAction(fn) {
  return { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn };
}

/**
 * Card that opens the VIN decoder.
 * @returns {HTMLButtonElement}
 */
function etkVinEntryCard() {
  const vinCard = document.createElement('button');
  vinCard.className = 'lookup-entry etk-vin-entry';
  vinCard.innerHTML = `
    <span class="lookup-entry-text">
      <span class="lookup-entry-title">VIN Decoder</span>
      <span class="lookup-entry-desc">Enter a VIN to jump straight to your exact vehicle</span>
    </span>
    <span class="lookup-entry-arrow">→</span>`;
  vinCard.onclick = () => showVinDecoder();
  return vinCard;
}

/**
 * Empty state when this build has no parts data.
 * @returns {HTMLDivElement}
 */
function etkNoDataNote() {
  const note = document.createElement('div');
  note.className = 'empty wiring-absent';
  note.innerHTML = `
      <div class="empty-big">No parts data in this build</div>
      <div>The catalogue comes from BMW's ETK, a separate import not part of this repository.</div>
      <div style="font-size:12px;color:var(--ink-faint)">Offline, it is in the
           <em>offline-complete</em> build linked from each release; from source,
           <code>tools/etk_import.py --db etk.sqlite --out data/etk</code>.</div>`;
  return note;
}

/**
 * One chassis card.
 * @param {string} id
 * @returns {HTMLButtonElement}
 */
function etkChassisCard(id) {
  const tag = chassisTag(id) || 'BMW';
  const card = document.createElement('button');
  card.className = 'chassis-card';
  card.innerHTML = `
      <div class="chassis-code">${esc(dispChassis(id))}</div>
      <div class="chassis-tag">${esc(tag)}</div>
      <div class="chassis-arrow">→</div>`;
  card.onclick = () => showEtkChassis(id);
  return card;
}

/**
 * Parts catalogue landing: the VIN decoder.
 * @returns {void}
 */
export function showEtk() {
  return showVinDecoder({
    back: showApps,
    crumbs: [
      { label: 'Vehicles', fn: showChassis },
      { label: 'Apps', fn: showApps },
      { label: 'Parts Catalogue' },
    ],
  });
}

/**
 * Grid of every chassis with parts data.
 * @returns {Promise<void>}
 */
export async function showEtkGrid() {
  setLastScreen(showEtkGrid);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Parts Catalogue' },
  ]);
  const _mine = screenOwner();
  document.body.classList.add('apps-section');
  dom.sbLeft.textContent = 'parts';
  dom.view.innerHTML = head(
    'ETK',
    'Parts Catalogue',
    "BMW's own parts diagrams. Pick a vehicle to browse its catalogue."
  );
  setActions([etkBackAction(showApps)]);

  dom.view.appendChild(etkVinEntryCard());

  const grid = document.createElement('div');
  grid.className = 'chassis-grid stagger';
  const wait = document.createElement('div');
  wait.className = 'wiring-loading';
  wait.innerHTML = `<span class="wiring-spinner"></span><span>Looking for vehicles with parts data…</span>`;
  dom.view.appendChild(wait);
  dom.view.appendChild(grid);

  const ids = await etkChassisList();
  if (!_mine()) return;
  wait.remove();
  if (!ids.length) {
    dom.view.appendChild(etkNoDataNote());
    return;
  }
  ids.forEach((id) => grid.appendChild(etkChassisCard(id)));
  stagger(grid, ETK_STAGGER_CARDS);
  if (!_mine()) return;
  dom.sbRight.textContent = `${ids.length} chassis`;
  if (!_mine()) return;
  setActions([
    ...ids.slice(0, ETK_FKEY_SLOTS).map((id, i) => ({
      key: String(i + 1),
      label: dispChassis(id),
      fn: () => showEtkChassis(id),
    })),
    etkBackAction(showApps),
  ]);
}

/**
 * Download progress bar for a chassis archive.
 * @param {string} id
 * @returns {{ el: HTMLDivElement, onProgress: EtkProgressFn }}
 */
function etkProgressBlock(id) {
  const el = document.createElement('div');
  el.className = 'etk-loading';
  el.innerHTML = `
    <span class="wiring-spinner"></span>
    <div class="etk-progress-wrap">
      <div class="etk-progress-label">Loading ${esc(dispChassis(id))} parts catalogue…</div>
      <div class="etk-progress-track"><div class="etk-progress-bar" id="etk-progress"></div></div>
    </div>`;
  const bar = el.querySelector('#etk-progress');
  const onProgress = (loaded, total) => {
    if (total > 0) {
      const pct = Math.min(100, Math.round((loaded / total) * 100));
      bar.style.width = pct + '%';
      el.querySelector('.etk-progress-label').textContent =
        `Loading ${dispChassis(id)} parts catalogue… ${pct}%`;
    } else {
      bar.classList.add('etk-progress-indeterminate');
    }
  };
  return { el, onProgress };
}

/**
 * Chassis landing: main-group grid and vehicle filter.
 * @param {string} chassisId - any case
 * @param {{variant: number, label: string}|{hit: EtkVinHit}|null} [preselect] - variant, or a vehicle to match one from
 * @returns {Promise<boolean>} false when it failed or the user moved on
 */
export async function showEtkChassis(chassisId, preselect) {
  const id = chassisId.toUpperCase();
  setLastScreen(() => showEtkChassis(id, preselect));
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Parts', fn: showEtk },
    { label: dispChassis(id) },
  ]);
  const _mine = screenOwner();
  dom.sbLeft.textContent = 'loading parts…';
  dom.view.innerHTML = head(
    'ETK',
    dispChassis(id),
    'Pick a variant to filter, then a main group.'
  );
  document.body.classList.remove('wds-nofkeys');
  document.body.classList.add('apps-section');

  const loading = etkProgressBlock(id);
  dom.view.appendChild(loading.el);

  let data;
  try {
    data = await loadEtk(id, loading.onProgress);
  } catch (e) {
    if (!_mine()) return false;
    loading.el.remove();
    dom.view.insertAdjacentHTML(
      'beforeend',
      errorBlock(String(e.message || e))
    );
    return false;
  }
  // The user may have opened another screen while this loaded.
  if (!_mine()) return false;
  loading.el.remove();
  // Clear the filter unless a vehicle was passed in; match it to a variant.
  let pre = preselect || null;
  if (pre && pre.hit) {
    const vs = data.tree.variants || [];
    const m =
      typeof etkMatchVariant === 'function' ? etkMatchVariant(vs, pre.hit) : -1;
    pre =
      m >= 0
        ? {
            variant: m,
            label:
              typeof etkCarLabel === 'function'
                ? etkCarLabel(vs[m], pre.hit)
                : etkVariantLabel(vs[m]),
          }
        : null;
  }
  ETK_STATE.variant = pre ? pre.variant : null;
  ETK_STATE.variantLabel = pre ? pre.label : null;
  etkSetCarFacts(
    pre ? (data.tree.variants || [])[pre.variant] : null,
    preselect && preselect.hit ? preselect.hit : null
  );

  // --- variant selector ---
  const vbar = document.createElement('div');
  vbar.className = 'etk-variant-bar';
  const label = document.createElement('span');
  label.className = 'etk-variant-label';
  label.textContent = 'Vehicle:';
  vbar.appendChild(label);
  vbar.appendChild(buildVariantDropdown(data.tree.variants || []));
  dom.view.appendChild(vbar);

  // --- main-group grid ---
  const grid = document.createElement('div');
  grid.className = 'etk-grid stagger';
  dom.view.appendChild(grid);

  (data.tree.maingroups || []).forEach((mg) => {
    const card = document.createElement('button');
    card.className = 'etk-gcard';
    const iconUrl = etkImageUrl(data, mg.icon);
    card.innerHTML = `
      <span class="etk-gnum">${esc(mg.hg)}</span>
      <span class="etk-gicon">${iconUrl ? `<img src="${iconUrl}" alt="">` : ''}</span>
      <span class="etk-gname">${esc(mg.name)}</span>`;
    card.onclick = () => showEtkGroup(data, id, mg);
    grid.appendChild(card);
  });
  stagger(grid, ETK_STAGGER_GRID);

  dom.sbLeft.textContent = `${(data.tree.maingroups || []).length} main groups`;
  dom.sbRight.textContent = `${(data.tree.variants || []).length} variants`;
  // Keep the filtered vehicle in the URL.
  if (typeof routeSetFiltered === 'function')
    routeSetFiltered('parts', id, ETK_STATE.vin);
  setActions([
    etkBackAction(showEtk),
    {
      key: 'p',
      keyLabel: 'P',
      label: 'Print',
      fn: () => printEtkIndex(data, id),
    },
  ]);
  return true;
}

/**
 * Print the main-group index.
 * @param {EtkBundle} data
 * @param {string} chassisId
 * @returns {void}
 */
function printEtkIndex(data, chassisId) {
  const mgs = data.tree.maingroups || [];
  const rows = mgs.map((mg) => [mg.hg, mg.name]);
  printDoc({
    title: `${dispChassis(chassisId)} · parts catalogue`,
    subtitle: ETK_STATE.variantLabel || '',
    meta: [
      ['Main groups', String(mgs.length)],
      ['Variants', String((data.tree.variants || []).length)],
    ],
    sections: [printTable(['Group', 'Name'], rows, ['pr-mono', ''])],
    footer: `${appName()} · BMW ETK · printed ${new Date().toLocaleDateString()}`,
  });
}

/**
 * Searchable variant dropdown; a pick sets ETK_STATE.
 * @param {EtkVariant[]} variants
 * @returns {HTMLElement}
 */
function buildVariantDropdown(variants) {
  // Sorted by model then date, keeping each original index.
  const order = variants
    .map((v, i) => ({
      i,
      v,
      text:
        i === ETK_STATE.variant && ETK_STATE.variantLabel
          ? ETK_STATE.variantLabel
          : etkVariantLabel(v),
    }))
    .sort(
      (a, b) =>
        (a.v.model || '').localeCompare(b.v.model || '') ||
        String(a.v.date).localeCompare(String(b.v.date))
    );
  const allLabel = `All variants (${variants.length})`;

  const dd = makeDropdown({
    items: order,
    value: ETK_STATE.variant != null ? ETK_STATE.variant : null,
    classPrefix: 'lkd',
    parts: { cur: 'val', menu: 'pop', opt: 'item' },
    searchType: 'search',
    searchPlaceholder: 'Search 316i, LHD, N42, 2003…',
    itemValue: (o) => o.i,
    itemLabel: (o) => o.text,
    filterItem: (o, q) => o.text.toLowerCase().includes(q),
    renderRow: (o) => `<span class="lkd-item-label">${esc(o.text)}</span>`,
    emptyText: 'No matches',
    synthetic: { value: null, label: allLabel },
    placeholder: allLabel,
    rowCap: ETK_VARIANT_ROW_CAP,
    flip: false,
    escClose: false,
    closeOn: 'click',
    focusDelay: null,
    activeClass: 'etk-vdd-filtered',
    onChange: (idx, item) => {
      ETK_STATE.variant = idx;
      ETK_STATE.variantLabel = idx != null && item ? item.text : null;
      etkSetCarFacts(idx != null ? variants[idx] : null, null);
    },
  });
  dd.el.classList.add('etk-vdd');
  return dd.el;
}

/**
 * Deep link to a main group and optionally a diagram, e.g. #apps/parts/E46/11.
 * @param {string} chassisId - any case
 * @param {string} [hg] - main group
 * @param {string} [btnr] - diagram
 * @returns {Promise<void>}
 */
export async function showEtkDeep(chassisId, hg, btnr, preselect = null) {
  const id = String(chassisId || '').toUpperCase();
  const shown = await showEtkChassis(id, preselect);
  if (!hg || !shown) return;
  try {
    const data = await loadEtk(id);
    const mg = (data.tree.maingroups || []).find(
      (m) => String(m.hg) === String(hg)
    );
    if (mg) showEtkGroup(data, id, mg, btnr || null);
  } catch {
    /* chassis screen already shown */
  }
}
