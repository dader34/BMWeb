/**
 * @file Wiring landing page: pick a car or enter a VIN.
 */

import {
  chassisTag,
  dispChassis,
  dom,
  esc,
  head,
  inpaMode,
  inpaTheme,
  screenOwner,
  setActions,
  setCrumbs,
  setLastScreen,
  showApps,
  showChassis,
  stagger,
} from './shell.mjs';
import { wiringChassisList } from './archive.mjs';
import { showWiring, wiringOn } from './screen.mjs';
import { wiringLoadingEl } from './tree.mjs';
import { buildWiringVinBox } from './vin.mjs';

/** Chassis that get a number key. */
export const WIRING_PICKER_HOTKEYS = 9;

/**
 * One car on the picker: an F-key row (classic) or a card.
 * @param {string} id
 * @param {number} i - List position.
 * @param {boolean} classic
 * @returns {HTMLButtonElement}
 */
export function wiringChassisCard(id, i, classic) {
  const tag = chassisTag(id) || 'BMW';
  const card = document.createElement('button');
  if (classic) {
    card.className = 'inpa-fn';
    card.innerHTML =
      `<span class="inpa-fn-key">&lt; F${i + 1} &gt;</span>` +
      `<span class="inpa-fn-label">${esc(dispChassis(id))} · ${esc(tag)}</span>`;
  } else {
    card.className = 'chassis-card';
    card.innerHTML = `
        <div class="chassis-code">${esc(dispChassis(id))}</div>
        <div class="chassis-tag">${esc(tag)}</div>
        <div class="chassis-arrow">→</div>`;
  }
  card.onclick = () => showWiring(id);
  return card;
}

/**
 * Note shown when the build has no wiring data.
 * @returns {HTMLDivElement}
 */
export function wiringAbsentNote() {
  const note = document.createElement('div');
  note.className = 'empty wiring-absent';
  note.innerHTML = `
      <div class="empty-big">No wiring data in this build</div>
      <div>The diagrams come from BMW's WDS, which is a separate download and
           not part of this repository.</div>
      <div style="font-size:12px;color:var(--ink-faint)">To add them:
           <code>scripts/setup/fetch-wds.sh</code> then
           <code>tools/wds_import.py --wds vendor/WDS</code>.</div>`;
  return note;
}

/**
 * Whether to use the classic WDS look.
 * @returns {boolean}
 */
export function wiringClassic() {
  return inpaMode() || inpaTheme();
}

/** Series name per chassis. */
export const WDS_SERIES = {
  E38: '7',
  E39: '5',
  E46: '3',
  E52: 'Z8',
  E53: 'X5',
  E60: '5',
  E63: '6',
  E65: '7',
  E70: 'X5',
  E71: 'X6',
  E83: 'X3',
  E85: 'Z4',
  E87: '1',
  E89: 'Z4',
  E90: '3',
  F01: '7',
};

/**
 * Car silhouette used when there is no series photo.
 * @returns {string} SVG markup
 */
export function wiringCarSilhouette() {
  return `<svg class="wds-car-svg" viewBox="0 0 160 70" aria-hidden="true">
    <path d="M8 48 L12 36 Q16 31 26 30 L48 28 Q60 16 76 14 L104 14 Q118 15 130 27 L146 30 Q154 32 154 40 L154 48 Z"
          fill="#c9ccd2" stroke="#5a5f68" stroke-width="1.5"/>
    <path d="M56 28 Q66 18 78 17 L100 17 Q112 18 120 28 Z" fill="#8fa3bd" stroke="#5a5f68" stroke-width="1"/>
    <line x1="88" y1="17" x2="88" y2="28" stroke="#5a5f68" stroke-width="1.5"/>
    <circle cx="40" cy="49" r="11" fill="#2b2e33"/><circle cx="40" cy="49" r="5" fill="#9aa0a8"/>
    <circle cx="124" cy="49" r="11" fill="#2b2e33"/><circle cx="124" cy="49" r="5" fill="#9aa0a8"/>
  </svg>`;
}

/**
 * One series tile: caption over its photo, else the silhouette.
 * @param {string} id
 * @returns {HTMLButtonElement}
 */
export function wiringSeriesTile(id) {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = 'wds-car';
  const series = WDS_SERIES[id] || '';
  tile.innerHTML =
    `<span class="wds-car-cap">${esc(series)}&nbsp;&nbsp;${esc(dispChassis(id))}</span>` +
    `<span class="wds-car-pic">${wiringCarSilhouette()}</span>`;
  const img = new Image();
  img.alt = '';
  img.onload = () => {
    const pic = tile.querySelector('.wds-car-pic');
    pic.innerHTML = '';
    pic.appendChild(img);
  };
  img.src = `img/wds-series/${encodeURIComponent(id)}.jpg`;
  tile.onclick = () => showWiring(id);
  return tile;
}

/**
 * Classic series-selection page frame.
 * @returns {string}
 */
export function wiringSeriesFrameHtml() {
  return `
    <div class="wds-series">
      <div class="wds-toolbar">
        <button class="wds-btn" id="wds-sel-print" title="Print this page">Print</button>
        <button class="wds-btn" id="wds-sel-exit" title="Leave wiring and return home">Exit</button>
      </div>
      <div class="wds-titlebar">
        <span>WDS BMW Wiring Diagram System - English</span>
        <span class="wds-version">Version 5.0</span>
      </div>
      <div class="wds-sectionbar">Series selection</div>
      <div class="wds-series-body">
        <div class="wds-series-head">
          <span>Select series</span>
        </div>
      </div>
    </div>`;
}

/**
 * Back to the Apps hub.
 * @returns {{key: string, keyLabel: string, label: string, kind: string, fn: () => void}}
 */
export function wiringPickerBackAction() {
  return {
    key: 'Escape',
    keyLabel: 'Esc',
    label: 'Back',
    kind: 'back',
    fn: showApps,
  };
}

/**
 * Show the picker: a VIN box, then every car with diagrams.
 * @returns {Promise<void>}
 */
export async function showWiringChassis() {
  setLastScreen(showWiringChassis);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Wiring' },
  ]);
  // the user may leave while this loads
  const _mine = screenOwner();
  dom.sbLeft.textContent = 'wiring';
  // hide the F-key bar; keys still work
  document.body.classList.add('wds-nofkeys');
  setActions([wiringPickerBackAction()]);

  const classic = wiringClassic();
  let host = dom.view;
  if (classic) {
    dom.view.innerHTML = wiringSeriesFrameHtml();
    host = dom.view.querySelector('.wds-series-body');
    wiringOn(dom.view, '#wds-sel-exit', showApps);
    wiringOn(dom.view, '#wds-sel-print', () => window.print());
  } else {
    dom.view.innerHTML = head(
      'WDS',
      'Wiring Diagrams',
      'BMW’s own schematics. Enter a VIN or pick a vehicle to browse its diagrams.'
    );
  }

  host.appendChild(buildWiringVinBox());

  const grid = document.createElement('div');
  grid.className = classic ? 'wds-series-grid' : 'chassis-grid stagger';

  // loading state while the chassis are probed
  const wait = wiringLoadingEl('Looking for the vehicles with diagrams…');
  host.appendChild(wait);
  host.appendChild(grid);

  const ids = await wiringChassisList();
  wait.remove();
  if (!ids.length) {
    host.appendChild(wiringAbsentNote());
    return;
  }
  ids.forEach((id, i) =>
    grid.appendChild(
      classic ? wiringSeriesTile(id) : wiringChassisCard(id, i, false)
    )
  );
  if (!classic) stagger(grid, 22);
  if (!_mine()) return;
  dom.sbRight.textContent = `${ids.length} chassis`;
  if (!_mine()) return;
  setActions([
    ...ids.slice(0, WIRING_PICKER_HOTKEYS).map((id, i) => ({
      key: String(i + 1),
      label: dispChassis(id),
      fn: () => showWiring(id),
    })),
    wiringPickerBackAction(),
  ]);
}
