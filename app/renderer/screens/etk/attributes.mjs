/**
 * @file Parts catalogue "Identification by attributes" box: filters, then
 * Series, Chassis, Body, Model and the Steering / Gearbox / Year / Month
 * dropdowns, each pick filling the next.
 */

import { etkThumbUrl, loadEtkThumbs, loadVehicles } from './data.mjs';
import { bodyLabel, etkGearLabel, etkSteerLabel } from './labels.mjs';
import { makeSelect } from './select.mjs';
import { groupBySeries } from './series.mjs';
import { loadVinIndex } from './vin.mjs';
import { dispChassis, makeListBox } from './shell.mjs';

/**
 * One series and its chassis codes.
 * @typedef {{ series: string, codes: string[] }} EtkSeriesEntry
 */

/**
 * Year of a YYYYMMDD date.
 * @param {string|number} d
 * @returns {string}
 */
function etkYearOf(d) {
  return String(d).slice(0, 4);
}

/**
 * Month of a YYYYMMDD date.
 * @param {string|number} d
 * @returns {string}
 */
function etkMonthOf(d) {
  return String(d).slice(4, 6);
}

/**
 * Raw code picked in a dropdown, or null.
 * @param {EtkSelect} sel - with `_vals` set
 * @returns {string|null}
 */
function etkSelValue(sel) {
  return sel._vals && sel.value !== '' ? sel._vals[+sel.value] : null;
}

/**
 * A heading over a control.
 * @param {string} labelText
 * @param {HTMLElement} el
 * @param {string} [cls] - extra class
 * @returns {HTMLDivElement}
 */
function etkLabelledCol(labelText, el, cls) {
  const c = document.createElement('div');
  c.className = 'etk-idcol' + (cls ? ' ' + cls : '');
  const l = document.createElement('span');
  l.className = 'etk-idlabel';
  l.textContent = labelText;
  c.append(l, el);
  return c;
}

/**
 * The Brand / Prod. type / Catalogue filter row.
 * @returns {{
 *   el: HTMLDivElement,
 *   prodType: () => string,
 *   scope: () => string,
 *   brand: () => string,
 *   onChange: (fn: () => void) => void,
 * }}
 */
function etkAttrFilters() {
  const el = document.createElement('div');
  el.className = 'etk-idfilters';
  el.innerHTML = `
    <div class="etk-idfilter etk-idfilter-brand"><span class="etk-idflabel">Brand</span></div>
    <div class="etk-idfilter"><span class="etk-idflabel">Prod. type</span>
      <label class="etk-idradio"><input type="radio" name="etk-ptype" value="auto" checked> Auto</label>
      <label class="etk-idradio"><input type="radio" name="etk-ptype" value="moto"> Moto</label>
    </div>
    <div class="etk-idfilter"><span class="etk-idflabel">Catalogue</span>
      <label class="etk-idradio"><input type="radio" name="etk-scope" value="main" checked> Main catalogue</label>
      <label class="etk-idradio"><input type="radio" name="etk-scope" value="classic"> BMW Classic</label>
    </div>
    <span class="etk-idreq">* required attributes</span>`;
  const selBrand = makeSelect('BMW');
  selBrand.setOptions(['BMW', 'MINI'], 'BMW');
  selBrand.selectedIndex = 1;
  el.querySelector('.etk-idfilter-brand').appendChild(selBrand);
  return {
    el,
    prodType: () => el.querySelector('input[name="etk-ptype"]:checked').value,
    scope: () => el.querySelector('input[name="etk-scope"]:checked').value,
    brand: () => (selBrand.value === '1' ? 'MINI' : 'BMW'),
    onChange: (fn) => {
      el.querySelectorAll('input[type="radio"]').forEach((r) => {
        r.onchange = fn;
      });
      selBrand.onchange = fn;
    },
  };
}

/**
 * Whether the chassis belongs to the BMW Classic catalogue.
 * @param {string} code
 * @param {string} series
 * @returns {boolean}
 */
function etkIsClassicCode(code, series) {
  return (
    series === 'Classic' || series === 'Other' || !/^[EFGIUZ]\d/.test(code)
  );
}

/**
 * Series and chassis left visible by the filters.
 * @param {EtkSeriesGroups} grouped
 * @param {string} type - 'auto' | 'moto'
 * @param {string} brand - 'BMW' | 'MINI'
 * @param {string} scope - 'main' | 'classic'
 * @returns {EtkSeriesEntry[]}
 */
function etkVisibleSeries(grouped, type, brand, scope) {
  const out = [];
  for (const s of grouped.order) {
    let codes = grouped.groups[s];
    if (type === 'moto') {
      if (s !== 'Moto') continue;
    } else {
      if (s === 'Moto') continue;
      if (brand === 'MINI') {
        if (s !== 'MINI') continue;
      } else {
        if (s === 'MINI') continue;
        codes = codes.filter(
          (c) => etkIsClassicCode(c, s) === (scope === 'classic')
        );
      }
    }
    if (codes.length) out.push({ series: s, codes });
  }
  return out;
}

/**
 * Newest introduction year in a chassis, a stand-in for end of build.
 * @param {Record<string, Record<string, EtkVehicleRow[]>>} bodies - chassis node
 * @returns {number} 0 when none
 */
function etkMaxIntroYear(bodies) {
  let max = 0;
  for (const mods of Object.values(bodies)) {
    for (const variants of Object.values(mods)) {
      for (const v of variants) {
        const y = +etkYearOf(v[2]);
        if (y && y > max) max = y;
      }
    }
  }
  return max;
}

/** @type {Map<string, number>|null} */
let etkProdEndCache = null;

/**
 * Each variant's end-of-build year from the VIN index.
 * @param {EtkVinIndex} idx
 * @returns {Map<string, number>} "chassis|mospid|steer" -> year
 */
function etkProdEndYears(idx) {
  if (etkProdEndCache) return etkProdEndCache;
  const byVariant = [];
  for (const r of idx.ranges) {
    const y = +String(r[3]).slice(0, 4);
    if (y && y > (byVariant[r[2]] || 0)) byVariant[r[2]] = y;
  }
  const out = new Map();
  idx.variants.forEach((v, i) => {
    const y = byVariant[i];
    if (!y) return;
    const key = `${v[0]}|${v[1]}|${v[5]}`;
    if (y > (out.get(key) || 0)) out.set(key, y);
  });
  etkProdEndCache = out;
  return out;
}

/**
 * Newest end-of-build year across variant rows, else the fallback.
 * @param {EtkVehicleRow[]} vs - [steer,gear,date,mospid] rows
 * @param {string} chassis
 * @param {Map<string, number>|null} prodEnds
 * @param {number} fallback
 * @returns {number}
 */
function etkVariantEndYear(vs, chassis, prodEnds, fallback) {
  if (!prodEnds) return fallback;
  let end = 0;
  for (const v of vs) {
    const y = prodEnds.get(`${chassis}|${v[3]}|${v[0]}`);
    if (y && y > end) end = y;
  }
  return end || fallback;
}

/**
 * Every build year, each mapped to the introduction year in force then.
 * @param {string[]} introYears - sorted ascending
 * @param {number} maxYear - end of build
 * @returns {{ years: string[], byYear: Record<string, string>|null }}
 */
function etkYearsInForce(introYears, maxYear) {
  if (!introYears.length) return { years: introYears, byYear: null };
  const lo = +introYears[0];
  const hi = Math.max(+introYears[introYears.length - 1], maxYear || 0);
  const years = [];
  const byYear = {};
  for (let y = lo; y <= hi; y++) {
    const ys = String(y);
    const inForce = introYears.filter((iy) => +iy <= y).pop();
    if (inForce) {
      years.push(ys);
      byYear[ys] = inForce;
    }
  }
  return { years, byYear };
}

/**
 * The "Identification by attributes" box.
 * @param {EtkIdentifyOpts} opts
 * @param {(hit: EtkVinHit) => void} onResolve - opens the picked vehicle
 * @returns {HTMLFieldSetElement}
 */
export function etkAttributeSelector(opts, onResolve) {
  const idCard = document.createElement('fieldset');
  idCard.className = 'etk-fs etk-fs-attr';
  const idLegend = document.createElement('legend');
  idLegend.textContent = 'Identification by attributes';
  idCard.appendChild(idLegend);

  const filters = etkAttrFilters();
  idCard.appendChild(filters.el);

  const listBox = () => makeListBox({ focusable: true });
  const lbSeries = listBox();
  const lbChassis = listBox();
  const lbBody = listBox();
  const lbModel = listBox();
  const selSteer = makeSelect('All values');
  const selGear = makeSelect('All values');
  const selYear = makeSelect('All values');
  const selMonth = makeSelect('All values');
  [selSteer, selGear, selYear, selMonth].forEach((s) => {
    s.disabled = true;
  });

  const lists = document.createElement('div');
  lists.className = 'etk-idlists';

  // Only Series is labelled.
  const leftBlock = document.createElement('div');
  leftBlock.className = 'etk-idpair';
  leftBlock.append(
    etkLabelledCol('Series*', lbSeries, 'etk-idcol-series'),
    etkLabelledCol(' ', lbChassis, 'etk-idcol-chassis')
  );

  const midBlock = document.createElement('div');
  midBlock.className = 'etk-idmid';
  const thumb = document.createElement('div');
  thumb.className = 'etk-idthumb';
  thumb.hidden = true;
  midBlock.append(etkLabelledCol('Body*', lbBody), thumb);

  const rightBlock = document.createElement('div');
  rightBlock.className = 'etk-idright';
  const drops = document.createElement('div');
  drops.className = 'etk-iddrops';
  drops.append(
    etkLabelledCol('Steering', selSteer),
    etkLabelledCol('Gearbox', selGear),
    etkLabelledCol('Year', selYear),
    etkLabelledCol('Month', selMonth)
  );
  rightBlock.append(etkLabelledCol('Model*', lbModel), drops);

  lists.append(leftBlock, midBlock, rightBlock);

  const foot = document.createElement('div');
  foot.className = 'etk-idfoot';
  const idHint = document.createElement('span');
  idHint.className = 'etk-idhint';
  idHint.textContent = 'Loading vehicles…';
  const idOpen = document.createElement('button');
  idOpen.type = 'button';
  idOpen.className = 'etk-vin-go etk-idgo';
  idOpen.hidden = true;
  idOpen.setAttribute('aria-label', 'Open parts catalogue');
  idOpen.textContent = '→';
  foot.append(idHint, idOpen);

  idCard.append(lists, foot);

  /** @type {EtkVehicleTree|null} */
  let veh = null;
  /** @type {EtkSeriesGroups|null} */
  let grouped = null;
  /** @type {EtkVinHit|null} */
  let picked = null;
  let chassisMaxYear = 0;
  /** @type {Map<string, number>|null} */
  let prodEnds = null;
  const state = {
    series: null,
    chassis: null,
    body: null,
    model: null,
    /** @type {Record<string, string[]>} */
    codesBySeries: {},
    /** @type {EtkVehicleRow[]} */
    variants: [],
  };

  /** Clear the four dropdowns and hide the go arrow. */
  function resetDrops() {
    picked = null;
    idOpen.hidden = true;
    [selSteer, selGear, selYear, selMonth].forEach((s) => {
      s.setDisabledEmpty();
      s.disabled = true;
    });
  }

  // ---- filters ----
  /** Refill Series from the filters and clear the rest. */
  function refreshSeries() {
    if (!grouped) return;
    const out = etkVisibleSeries(
      grouped,
      filters.prodType(),
      filters.brand(),
      filters.scope()
    );
    state.series = state.chassis = state.body = state.model = null;
    state.codesBySeries = Object.fromEntries(
      out.map((o) => [o.series, o.codes])
    );
    lbChassis.clear();
    lbBody.clear();
    lbModel.clear();
    resetDrops();
    thumb.hidden = true;
    lbSeries.setItems(out.map((o) => ({ key: o.series, label: o.series })));
    idHint.textContent = 'Pick a series to begin.';
  }
  filters.onChange(refreshSeries);

  lbSeries.onpick = (series) => {
    state.series = series;
    state.chassis = state.body = state.model = null;
    lbBody.clear();
    lbModel.clear();
    resetDrops();
    thumb.hidden = true;
    lbChassis.setItems(
      state.codesBySeries[series].map((c) => ({
        key: c,
        label: dispChassis(c),
      }))
    );
    idHint.textContent = 'Pick a chassis.';
  };

  /**
   * Show the car photo, else the silhouette.
   * @param {string|null} ch
   * @param {string|null} body
   */
  function setThumb(ch, body) {
    const url = etkThumbUrl(ch, body);
    if (url) {
      thumb.style.background = `var(--bg) url("${url}") center/contain no-repeat`;
      thumb.classList.add('etk-idthumb-photo');
    } else {
      thumb.style.background = '';
      thumb.classList.remove('etk-idthumb-photo');
    }
  }

  lbChassis.onpick = (ch) => {
    state.chassis = ch;
    state.body = state.model = null;
    lbModel.clear();
    resetDrops();
    thumb.hidden = false;
    setThumb(null, null);
    chassisMaxYear = etkMaxIntroYear(veh[ch]);
    const bodies = Object.keys(veh[ch]);
    lbBody.setItems(bodies.map((b) => ({ key: b, label: bodyLabel(b) })));
    idHint.textContent = 'Pick a body style.';
  };
  lbBody.onpick = (body) => {
    state.body = body;
    state.model = null;
    resetDrops();
    setThumb(state.chassis, body);
    const models = Object.keys(veh[state.chassis][body]);
    lbModel.setItems(models.map((m) => ({ key: m, label: m })));
    idHint.textContent = 'Pick a model.';
  };
  lbModel.onpick = (model) => {
    state.model = model;
    resetDrops();
    const variants = veh[state.chassis][state.body][model];
    state.variants = variants;
    const steers = [...new Set(variants.map((v) => v[0]))].filter(Boolean);
    selSteer.setOptions(
      steers.map(etkSteerLabel),
      steers.length > 1 ? 'All values' : ''
    );
    selSteer._vals = steers;
    selSteer.disabled = false;
    if (steers.length === 1) {
      selSteer.selectedIndex = 1;
    }
    selSteer.onchange();
  };

  selSteer.onchange = () => {
    [selGear, selYear, selMonth].forEach((s) => {
      s.setDisabledEmpty();
      s.disabled = true;
    });
    const steer = etkSelValue(selSteer);
    const vs = state.variants.filter((v) => !steer || v[0] === steer);
    const gears = [...new Set(vs.map((v) => v[1]))].filter(Boolean);
    selGear.setOptions(
      gears.map(etkGearLabel),
      gears.length > 1 ? 'All values' : ''
    );
    selGear._vs = vs;
    selGear._vals = gears;
    selGear.disabled = false;
    if (gears.length === 1) {
      selGear.selectedIndex = 1;
    }
    selGear.onchange();
  };
  selGear.onchange = () => {
    [selYear, selMonth].forEach((s) => {
      s.setDisabledEmpty();
      s.disabled = true;
    });
    const gear = etkSelValue(selGear);
    const vs = selGear._vs.filter((v) => !gear || v[1] === gear);
    const introYears = [...new Set(vs.map((v) => etkYearOf(v[2])))]
      .filter(Boolean)
      .sort();
    const maxYear = etkVariantEndYear(
      vs,
      state.chassis,
      prodEnds,
      chassisMaxYear
    );
    const { years, byYear } = etkYearsInForce(introYears, maxYear);
    selYear.setOptions(years, years.length > 1 ? 'All values' : '');
    selYear._vs = vs;
    selYear._vals = years;
    selYear._byYear = byYear;
    selYear.disabled = false;
    if (years.length === 1) {
      selYear.selectedIndex = 1;
    }
    selYear.onchange();
  };
  selYear.onchange = () => {
    selMonth.setDisabledEmpty();
    selMonth.disabled = true;
    const yearPick = etkSelValue(selYear);
    const introYear =
      yearPick && selYear._byYear ? selYear._byYear[yearPick] : yearPick;
    const vs = selYear._vs.filter(
      (v) => !introYear || etkYearOf(v[2]) === introYear
    );
    const months = [...new Set(vs.map((v) => etkMonthOf(v[2])))]
      .filter(Boolean)
      .sort();
    selMonth.setOptions(months, months.length > 1 ? 'All values' : '');
    selMonth._vs = vs;
    selMonth._vals = months;
    selMonth.disabled = false;
    if (months.length === 1) {
      selMonth.selectedIndex = 1;
    }
    recompute();
  };
  selMonth.onchange = recompute;

  /** Resolve the picks to the first matching vehicle and show the go arrow. */
  function recompute() {
    let vs = state.variants || [];
    const steer = etkSelValue(selSteer);
    if (steer) vs = vs.filter((v) => v[0] === steer);
    const gear = etkSelValue(selGear);
    if (gear) vs = vs.filter((v) => v[1] === gear);
    const yearSel = etkSelValue(selYear);
    const year =
      yearSel && selYear._byYear ? selYear._byYear[yearSel] : yearSel;
    if (year) vs = vs.filter((v) => etkYearOf(v[2]) === year);
    const month = etkSelValue(selMonth);
    if (month) vs = vs.filter((v) => etkMonthOf(v[2]) === month);
    const v = vs[0];
    if (!v || !state.model) {
      picked = null;
      idOpen.hidden = true;
      return;
    }
    // Only an introduction year picked as such dates the car to a month.
    const prod = yearSel && yearSel === year && month ? v[2] : yearSel;
    picked = {
      chassis: state.chassis,
      mospid: v[3],
      model: state.model,
      body: state.body,
      steer: v[0],
      gear: v[1],
      intro: v[2],
      prod: prod || '',
    };
    idHint.textContent =
      `${dispChassis(picked.chassis)} · ${picked.model} · ` +
      `${bodyLabel(picked.body)} · ${etkSteerLabel(picked.steer)}`;
    idOpen.hidden = false;
  }

  idOpen.onclick = async () => {
    if (!picked) return;
    // The section may not cover this chassis.
    const canOpen = opts.resolvable
      ? await opts.resolvable(picked.chassis)
      : true;
    if (!canOpen) {
      idHint.textContent = opts.unavailable
        ? opts.unavailable(dispChassis(picked.chassis))
        : `Not available for ${dispChassis(picked.chassis)}.`;
      return;
    }
    onResolve(picked);
  };

  (async () => {
    try {
      loadEtkThumbs();
      veh = await loadVehicles();
      grouped = groupBySeries(veh);
      refreshSeries();
      // End-of-build years load in the background; rebuild the Year list then.
      loadVinIndex()
        .then((idx) => {
          prodEnds = etkProdEndYears(idx);
          if (!state.model || selGear.disabled) return;
          // Keep the year and month already picked.
          const picks = [selYear, selMonth].map((s) => [s, etkSelValue(s)]);
          selGear.onchange();
          for (const [sel, val] of picks) {
            const at = val && sel._vals ? sel._vals.indexOf(val) : -1;
            if (at < 0) continue;
            sel.selectedIndex = at + 1;
            sel.onchange();
          }
        })
        .catch(() => {});
    } catch (e) {
      idHint.textContent = String(e.message || e);
    }
  })();

  return idCard;
}
