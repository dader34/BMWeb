/**
 * @file Vehicle identification page: find a car by VIN or by attributes and
 * open the parts catalogue filtered to it. `opts` lets other sections reuse it.
 */

import { bodyLabel, etkSteerAbbrev, etkYearMonth } from './labels.mjs';
import { VIN_PROD_LEN, decodeVin, loadVinIndex } from './vin.mjs';
import { etkAttributeSelector } from './attributes.mjs';
import { etkBackAction, showEtkChassis } from './catalogue.mjs';
import {
  dispChassis,
  esc,
  garageCarLabel,
  garageCars,
  head,
  inpaMode,
  setActions,
  setCrumbs,
  showApps,
  showChassis,
  showGarage,
  dom,
  setLastScreen,
} from './shell.mjs';

/**
 * Section overrides for the identification page.
 * @typedef {object} EtkIdentifyOpts
 * @property {string} [eyebrow] - caption over the title
 * @property {string} [title]
 * @property {string} [subtitle]
 * @property {{ label: string, fn?: () => void }[]} [crumbs]
 * @property {() => void} [back]
 * @property {string} [savedKey] - unused
 * @property {(hit: EtkVinHit) => void} [onResolve] - opens the vehicle
 * @property {(chassis: string) => boolean|Promise<boolean>} [resolvable] - can the section open this chassis
 * @property {(disp: string) => string} [openLabel]
 * @property {(disp: string) => string} [unavailable] - message when not resolvable
 */

/**
 * @typedef {object} EtkSavedPanel
 * @property {HTMLDivElement} el
 */

/** Shortest date string holding year and month. */
const ETK_DATE_MIN_LEN = 6;

/**
 * Captions for a resolved vehicle.
 * @param {EtkVinHit} hit
 * @returns {{ disp: string, bits: string, date: string }}
 */
export function etkVinSummary(hit) {
  const bits = [
    hit.model,
    bodyLabel(hit.body),
    hit.motor,
    etkSteerAbbrev(hit.steer),
  ]
    .filter(Boolean)
    .join(' · ');
  const date =
    hit.prod && String(hit.prod).length >= ETK_DATE_MIN_LEN
      ? etkYearMonth(String(hit.prod))
      : '';
  return { disp: dispChassis(hit.chassis), bits, date };
}

/**
 * Show the identification page.
 * @param {EtkIdentifyOpts} [opts] - omitted = parts catalogue
 * @returns {void}
 */
export function showVinDecoder(opts) {
  opts = opts || {};
  const onResolve = opts.onResolve || openDecoded;
  const backFn = opts.back || showApps;
  setLastScreen(() => showVinDecoder(opts));
  setCrumbs(
    opts.crumbs || [
      { label: 'Vehicles', fn: showChassis },
      { label: 'Apps', fn: showApps },
      { label: 'Parts Catalogue' },
    ]
  );
  document.body.classList.add('apps-section');
  dom.sbLeft.textContent = 'vin decoder';
  // The classic layout draws a window; the modern one a page.
  let host = dom.view;
  if (typeof inpaMode === 'function' && inpaMode()) {
    dom.view.innerHTML = `<div class="t32-win etk-win">
      <div class="t32-titlebar">${esc(opts.eyebrow || 'ETK')} - ${esc(opts.title || 'Vehicle identification')}</div>
      <div class="etk-win-body"></div>
    </div>`;
    host = dom.view.querySelector('.etk-win-body');
  } else {
    dom.view.innerHTML = head(
      opts.eyebrow || 'ETK',
      opts.title || 'Vehicle Identification',
      opts.subtitle ||
        'Enter your VIN, or identify your vehicle by series, body and model.'
    );
  }
  setActions([etkBackAction(backFn)]);

  // VIN and attribute boxes on the left, Garage cars on the right.
  const layout = document.createElement('div');
  layout.className = 'etk-vin-layout';
  const leftCol = document.createElement('div');
  leftCol.className = 'etk-vin-left';
  layout.appendChild(leftCol);

  const saved = etkSavedVehiclesPanel(onResolve);
  layout.appendChild(saved.el);
  host.appendChild(layout);

  const vinBox = etkVinBox(opts, onResolve);
  leftCol.appendChild(vinBox.el);
  vinBox.input.focus();

  leftCol.appendChild(etkAttributeSelector(opts, onResolve));
}

/**
 * List of Garage cars; a click opens that car.
 * @param {(hit: EtkVinHit) => void} onResolve
 * @returns {EtkSavedPanel}
 */
function etkSavedVehiclesPanel(onResolve) {
  const el = document.createElement('div');
  el.className = 'etk-saved-panel';

  /** @returns {GarageCar[]} */
  const read = () => (typeof garageCars === 'function' ? garageCars() : []);

  /** Redraw the list from the Garage. */
  function render() {
    const list = read();
    el.innerHTML = '';
    const heading = document.createElement('div');
    heading.className = 'etk-saved-head';
    heading.textContent = 'Garage';
    el.appendChild(heading);
    if (!list.length) {
      const e = document.createElement('div');
      e.className = 'etk-saved-empty';
      e.textContent =
        typeof showGarage === 'function'
          ? 'Cars saved to the Garage appear here.'
          : 'No saved vehicles in this build.';
      el.appendChild(e);
      if (typeof showGarage === 'function') {
        const go = document.createElement('button');
        go.type = 'button';
        go.className = 'btn etk-saved-go';
        go.textContent = 'Open Garage';
        go.onclick = () => showGarage();
        el.appendChild(go);
      }
      return;
    }
    list.forEach((car) => {
      const row = document.createElement('div');
      row.className = 'etk-saved-row';
      const name =
        typeof garageCarLabel === 'function'
          ? garageCarLabel(car)
          : car.label || dispChassis(car.chassis);
      const bits = [car.body, car.motor].filter(Boolean).join(' · ');
      row.innerHTML = `
        <button type="button" class="etk-saved-open" title="Open ${esc(name)}">
          <span class="etk-saved-veh">${esc(bits ? `${name} · ${bits}` : name)}</span>
          <span class="etk-saved-vin">${esc(car.vin || dispChassis(car.chassis))}</span>
        </button>`;
      row.querySelector('.etk-saved-open').onclick = () =>
        onResolve({
          chassis: car.chassis,
          model: car.model,
          body: car.body,
          motor: car.motor,
          steer: car.steer,
          gear: car.gear,
          prod: car.prod,
          vin: car.vin,
        });
      el.appendChild(row);
    });
  }
  render();
  return { el };
}

/**
 * The "Identification by VIN number" box.
 * @param {EtkIdentifyOpts} opts
 * @param {(hit: EtkVinHit) => void} onResolve
 * @returns {{ el: HTMLFieldSetElement, input: HTMLInputElement }}
 */
function etkVinBox(opts, onResolve) {
  const card = document.createElement('fieldset');
  card.className = 'etk-fs etk-fs-vin';
  card.innerHTML = `
    <legend>Identification by VIN number</legend>
    <div class="etk-vin-row">
      <span class="etk-vin-label">VIN number:</span>
      <input class="etk-vin-input" type="text" maxlength="17" spellcheck="false"
             autocapitalize="characters" placeholder="WBA… or last 7 chars">
      <button class="etk-vin-go" type="button" aria-label="Decode VIN">→</button>
    </div>
    <div class="etk-vin-hint">A BMW VIN's last 7 characters are the production
      number. Paste the full VIN or just those 7.</div>
    <div class="etk-vin-result" hidden></div>`;

  const input = card.querySelector('.etk-vin-input');
  const go = card.querySelector('.etk-vin-go');
  const result = card.querySelector('.etk-vin-result');

  /** Decode the VIN and show the result. */
  async function decode() {
    const vin = input.value.replace(/\s/g, '');
    if (vin.length < VIN_PROD_LEN) {
      result.hidden = false;
      result.className = 'etk-vin-result etk-vin-err';
      result.textContent =
        'Enter at least the 7-character production number (or a full VIN).';
      return;
    }
    result.hidden = false;
    result.className = 'etk-vin-result';
    result.innerHTML = `<span class="wiring-spinner"></span> Looking up ${esc(vin.toUpperCase())}…`;
    go.disabled = true;
    try {
      const idx = await loadVinIndex((loaded, total) => {
        if (total > 0) {
          const pct = Math.round((loaded / total) * 100);
          result.innerHTML = `<span class="wiring-spinner"></span> Loading VIN data… ${pct}%`;
        }
      });
      const hit = decodeVin(idx, vin);
      go.disabled = false;
      if (!hit) {
        result.className = 'etk-vin-result etk-vin-err';
        result.textContent = `No vehicle found for “${vin.toUpperCase()}”. Check the VIN, or pick a chassis on the previous screen.`;
        return;
      }
      // A number more than one chassis uses: each is offered.
      const hits = [hit, ...(hit.others || [])];
      delete hit.others;
      const rows = [];
      for (const [at, h] of hits.entries()) {
        h.vin = vin.toUpperCase();
        const { disp, bits, date } = etkVinSummary(h);
        const dateStr = date ? ` · ${date}` : '';
        // The section may not cover this chassis.
        const canOpen = opts.resolvable
          ? await opts.resolvable(h.chassis)
          : true;
        rows.push(
          `<div class="etk-vin-veh"><b>${esc(disp)}</b> ${esc(bits)}${esc(dateStr)}</div>` +
            (canOpen
              ? `<button class="etk-vin-open" type="button" data-at="${at}">${esc(opts.openLabel ? opts.openLabel(disp) : `Open ${disp} parts →`)}</button>`
              : `<div class="etk-vin-note">${esc(opts.unavailable ? opts.unavailable(disp) : `Not available for ${disp}.`)}</div>`)
        );
      }
      result.className = 'etk-vin-result etk-vin-ok';
      result.innerHTML = rows.join('');
      result.querySelectorAll('.etk-vin-open').forEach((b) => {
        b.onclick = () => onResolve(hits[Number(b.dataset.at)]);
      });
    } catch (e) {
      go.disabled = false;
      result.className = 'etk-vin-result etk-vin-err';
      result.textContent = String(e.message || e);
    }
  }

  go.onclick = () => decode();
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !go.disabled) decode();
  };
  return { el: card, input };
}

/**
 * Index of the variant that best matches a vehicle, most specific first.
 * @param {EtkVariant[]} variants
 * @param {EtkVinHit} hit
 * @returns {number} -1 when not even the model matches
 */
export function etkMatchVariant(variants, hit) {
  const eq = (a, b) => (a || '') === (b || '');
  // Without a build month, the picked variant's introduction decides.
  const date = String(hit.prod || '').length >= 6 ? hit.prod : hit.intro;
  // A full VIN's characters 4-7 are the type key; an exact match wins.
  const vin = String(hit.vin || '').toUpperCase();
  if (vin.length === 17) {
    const key = vin.slice(3, 7);
    const exact = [];
    variants.forEach((v, i) => {
      if (String(v.key || '').toUpperCase() === key) exact.push(i);
    });
    if (exact.length) return etkNearestVariant(variants, exact, date);
  }
  // Unknown steering matches any.
  const steerOk = (v) => !hit.steer || eq(v.steer, hit.steer);
  const tiers = [
    (v) =>
      !!hit.motor &&
      eq(v.model, hit.model) &&
      eq(v.body, hit.body) &&
      eq(v.motor, hit.motor) &&
      steerOk(v),
    (v) => eq(v.model, hit.model) && eq(v.body, hit.body) && steerOk(v),
    (v) => eq(v.model, hit.model),
  ];
  for (const ok of tiers) {
    const found = [];
    variants.forEach((v, i) => {
      if (ok(v)) found.push(i);
    });
    // Prefer the picked gearbox where the catalogue splits by it.
    const geared = hit.gear
      ? found.filter((i) => eq(variants[i].gear, hit.gear))
      : [];
    if (found.length)
      return etkNearestVariant(variants, geared.length ? geared : found, date);
  }
  return -1;
}

/**
 * Of several candidates, the one introduced last before the build date;
 * else the first.
 * @param {EtkVariant[]} variants
 * @param {number[]} found - candidate indexes
 * @param {string|number} [prod] - build date, YYYYMM or YYYYMMDD
 * @returns {number}
 */
export function etkNearestVariant(variants, found, prod) {
  const p = String(prod || '').slice(0, 6);
  if (p.length < 6 || found.length < 2) return found[0];
  let best = -1;
  let bestDate = '';
  for (const i of found) {
    const d = String(variants[i].date || '').slice(0, 6);
    if (d.length === 6 && d <= p && d > bestDate) {
      best = i;
      bestDate = d;
    }
  }
  return best >= 0 ? best : found[0];
}

/**
 * Open the vehicle's chassis filtered to its variant.
 * @param {EtkVinHit} hit
 * @returns {Promise<void>}
 */
async function openDecoded(hit) {
  await showEtkChassis(hit.chassis, { hit });
}
