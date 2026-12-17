/**
 * @file The ISTA shell's Vehicle details and Vehicle equipment pages, built
 * on existing reads. Garage data and car data show side by side, not merged.
 */

/* exported istaShowDetails istaShowEquipment */

/** Odometer readings above this are ignored. */
const ISTA_KM_MAX = 2000000;

/**
 * One labelled row of the details table.
 * @param {string} label - the field name
 * @param {string} saved - what the Garage has, or ''
 * @param {string} read - what the car said, or ''
 * @returns {string} HTML
 */
function istaDetailRow(label, saved, read) {
  const same = saved && read && saved === read;
  const differs = saved && read && saved !== read;
  return (
    `<tr${differs ? ' class="ista-differs"' : ''}>` +
    `<th scope="row">${esc(label)}</th>` +
    `<td>${saved ? esc(saved) : '<span class="ista-none">—</span>'}</td>` +
    `<td>${
      read
        ? esc(read) + (same ? ' <span class="ista-match">✓</span>' : '')
        : '<span class="ista-none">—</span>'
    }</td></tr>`
  );
}

/**
 * Format kilometres, such as "184 300 km".
 * @param {number|null|undefined} km
 * @returns {string} '' when there is none
 */
function istaKm(km) {
  if (km == null || !Number.isFinite(Number(km))) return '';
  const n = Number(km);
  if (n <= 0 || n >= ISTA_KM_MAX) return '';
  return `${Math.round(n).toLocaleString('en-GB').replace(/,/g, ' ')} km`;
}

/**
 * Read the car's VIN, odometer and build order; nulls instead of throwing.
 * @param {string} chassis - the chassis id
 * @param {(t: string) => void} [say] - progress callback
 * @returns {Promise<{vin: string|null, km: number|null, fa: object|null,
 *   prod: number, etk: object|null, sources: number}>} etk is the parts
 *   catalogue's decode of the VIN
 */
async function istaReadCar(chassis, say) {
  const out = { vin: null, km: null, fa: null, prod: 0, etk: null, sources: 0 };
  if (typeof viIdentityModulesCached !== 'function') return out;
  const id = String(chassis || '').toUpperCase();
  try {
    if (typeof loadTables === 'function') await loadTables();
    if (typeof loadSaNames === 'function') await loadSaNames();
    if (say) say('Looking up which modules hold the build record…');
    const masters = await viIdentityModulesCached(id);
    if (!masters || !masters.length) return out;
    const fam =
      typeof VehicleIdentity !== 'undefined' && VehicleIdentity.familyMap
        ? VehicleIdentity.familyMap(id)
        : null;
    const famName = (m) =>
      typeof viFamilyName === 'function' ? viFamilyName(fam, m) : null;
    const sources = [];
    // The first module to answer a field fills it.
    for (let i = 0; i < masters.length; i++) {
      const m = masters[i];
      if (say)
        say(
          `Reading ${famName(m) || m.label || m.sgbd} ` +
            `(${i + 1} of ${masters.length})…`
        );
      let col;
      try {
        col = await viReadColumn(m, sources, famName);
      } catch (e) {
        continue;
      }
      out.sources++;
      if (!out.vin && col.vin) out.vin = col.vin;
      if (out.km == null && col.km != null) out.km = col.km;
      if (!out.fa && col.fa) out.fa = col.fa;
    }
    // The catalogue's VIN decode, including the build date.
    if (out.vin && typeof viEtkDecode === 'function') {
      try {
        const etk = await viEtkDecode(out.vin);
        if (etk) out.etk = etk;
        if (etk && etk.prod) out.prod = etk.prod;
      } catch (e) {
        /* the parts index is optional */
      }
    }
  } catch (e) {
    /* the saved half still draws */
  }
  return out;
}

/**
 * Draw Vehicle details from the Garage and from the car.
 * @param {HTMLElement} host - where the page draws
 * @param {object|null} car - the picked GarageCar
 * @param {string} chassis - the chassis id
 * @returns {Promise<void>}
 */
async function istaShowDetails(host, car, chassis) {
  const id = String(chassis || '').toUpperCase();
  const disp = typeof dispChassis === 'function' ? dispChassis(id) : id;
  host.innerHTML =
    `<div class="ista-page">` +
    `<h2 class="ista-page-title">Vehicle details</h2>` +
    `<p class="ista-page-note">What the Garage has saved for this car, ` +
    `beside what the car itself reports. A row that disagrees is marked.</p>` +
    `<div class="ista-page-body"></div></div>`;
  const body = host.querySelector('.ista-page-body');
  const say = (t) => {
    if (body.querySelector('.ista-wait'))
      body.querySelector('.ista-wait span:last-child').textContent = t;
  };
  body.innerHTML =
    `<div class="ista-wait"><span class="wiring-spinner"></span>` +
    `<span>Asking the car…</span></div>`;

  const read = await istaReadCar(id, say);
  if (!host.isConnected) return;

  const savedProd =
    car && car.prod && typeof etkYearMonth === 'function'
      ? etkYearMonth(String(car.prod))
      : '';
  const readProd =
    read.prod && typeof etkYearMonth === 'function'
      ? etkYearMonth(String(read.prod))
      : '';
  const fa = read.fa;
  const etk = read.etk;
  const bodyText = (b) =>
    b && typeof bodyLabel === 'function' ? bodyLabel(b) : b || '';
  const rows =
    istaDetailRow('VIN', (car && car.vin) || '', read.vin || '') +
    istaDetailRow('Chassis', disp, fa && fa.br ? fa.br : '') +
    istaDetailRow('Type key', '', fa && fa.typ ? fa.typ : '') +
    istaDetailRow('Model', (car && car.model) || '', (etk && etk.model) || '') +
    istaDetailRow(
      'Engine',
      (car && car.motor) || '',
      (etk && etk.motor) || ''
    ) +
    istaDetailRow(
      'Body',
      bodyText(car && car.body),
      bodyText(etk && etk.body)
    ) +
    istaDetailRow('Build date', savedProd, readProd || (fa && fa.date) || '') +
    istaDetailRow('Paint', '', fa && fa.lack ? fa.lack : '') +
    istaDetailRow('Upholstery', '', fa && fa.polster ? fa.polster : '') +
    istaDetailRow('Odometer', '', istaKm(read.km));

  body.innerHTML =
    `<table class="ista-details">` +
    `<thead><tr><th scope="col">Field</th>` +
    `<th scope="col">Saved in the Garage</th>` +
    `<th scope="col">Read from the car</th></tr></thead>` +
    `<tbody>${rows}</tbody></table>` +
    (read.sources
      ? `<p class="ista-page-foot">${read.sources} module${
          read.sources === 1 ? '' : 's'
        } answered.</p>`
      : `<p class="ista-page-foot">Nothing answered on the bus, so the ` +
        `right-hand column is empty. The saved column is what the Garage ` +
        `holds.</p>`);
}

/**
 * Draw Vehicle equipment: the option list with names.
 * @param {HTMLElement} host - where the page draws
 * @param {object|null} car - the picked GarageCar
 * @param {string} chassis - the chassis id
 * @returns {Promise<void>}
 */
async function istaShowEquipment(host, car, chassis) {
  const id = String(chassis || '').toUpperCase();
  host.innerHTML =
    `<div class="ista-page">` +
    `<h2 class="ista-page-title">Vehicle equipment</h2>` +
    `<p class="ista-page-note">Every option the car's build record carries. ` +
    `The number is BMW's; the name beside it is the catalogue's, picked by ` +
    `the build date.</p>` +
    `<div class="ista-page-body"><div class="ista-wait">` +
    `<span class="wiring-spinner"></span>` +
    `<span>Reading the build record…</span></div></div></div>`;
  const body = host.querySelector('.ista-page-body');

  if (typeof readIdentityCodes !== 'function') {
    body.innerHTML =
      `<div class="ista-none-box">This build has no vehicle-identity ` +
      `reader, so there is nothing to decode the option list with.</div>`;
    return;
  }

  const got = await (async () => {
    try {
      if (typeof loadTables === 'function') await loadTables();
      if (typeof loadSaNames === 'function') await loadSaNames();
      return await readIdentityCodes(id);
    } catch (e) {
      return null;
    }
  })();
  if (!host.isConnected) return;

  const codes = (got && got.codes) || [];
  // Save the codes on the car for later rule checks without a cable.
  if (car && codes.length && typeof garageUpdateCar === 'function')
    garageUpdateCar(car.id, {
      sa: typeof istaOrderWords === 'function' ? istaOrderWords(got) : codes,
    });
  if (!codes.length) {
    body.innerHTML =
      `<div class="ista-none-box">No option list came back. Either no ` +
      `module on this car holds the build record, or nothing answered on ` +
      `the bus.</div>`;
    if (typeof istaReadOnCable === 'function')
      istaReadOnCable(body.firstElementChild, () =>
        istaShowEquipment(host, car, chassis)
      );
    return;
  }

  // Option names depend on the build date.
  let date = 0;
  if (car && car.prod) date = Number(String(car.prod).padEnd(8, '0')) || 0;
  const items =
    typeof viOptionItem === 'function'
      ? codes.map((c) => viOptionItem(id, c, date)).join('')
      : codes
          .map((c) => `<li><span class="mono">${esc(c)}</span></li>`)
          .join('');
  body.innerHTML =
    `<ul class="vi-opt ista-equip">${items}</ul>` +
    `<p class="ista-page-foot">${codes.length} option${
      codes.length === 1 ? '' : 's'
    }${got && got.source ? ` · read from ${esc(got.source)}` : ''}</p>`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ISTA_KM_MAX,
    istaDetailRow,
    istaKm,
    istaReadCar,
    istaShowDetails,
    istaShowEquipment,
  };
}
