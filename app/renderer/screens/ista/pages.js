/**
 * @file Pages the ISTA layout draws itself: VIN, Read Out Vehicle Data,
 * Vehicle details and equipment, the session list, and greyed pages.
 *
 * Nothing reads the car on arrival; a read starts only on a button press.
 */

/* exported istaPageVin istaPageReadout istaPageActive istaPageGrey
   istaRealDetails istaRealEquipment */

/** A full VIN, or its last 7 characters. */
const ISTA_VIN_RE = /^(?:[A-HJ-NPR-Z0-9]{17}|[A-Z0-9]{7})$/;

/**
 * Is this a VIN the shell will act on?
 * @param {string} v
 * @returns {boolean}
 */
function istaVinOk(v) {
  return ISTA_VIN_RE.test(
    String(v || '')
      .trim()
      .toUpperCase()
  );
}

/**
 * A value, or "-".
 * @param {*} v
 * @returns {string} HTML-escaped text
 */
function istaVal(v) {
  return v == null || v === '' ? '-' : esc(String(v));
}

// ---- Operations / New / VIN ----

/**
 * The VIN start page: the input and the Garage's cars.
 * @param {HTMLElement} host
 * @param {object} ctx - the shell's callbacks
 * @param {(car: object|null, vin: string) => void} ctx.open - open a vehicle
 * @param {(fn: (ok: boolean) => void) => void} ctx.onValid - whether Open
 *   operation is live
 * @returns {void}
 */
function istaPageVin(host, ctx) {
  const cars = typeof garageCars === 'function' ? garageCars() : [];
  const rows = cars
    .map((c) => {
      const scans = typeof garageScans === 'function' ? garageScans(c.id) : [];
      const last = scans.length ? scans[0].at : '';
      const when = last ? String(last).slice(0, 10) : '-';
      const name =
        typeof garageCarLabel === 'function' ? garageCarLabel(c) : c.label;
      return (
        `<tr data-car="${esc(c.id)}">` +
        `<td>${istaVal(c.vin)}</td>` +
        `<td>${istaVal(name)}</td>` +
        `<td>${esc(when)}</td></tr>`
      );
    })
    .join('');

  host.innerHTML =
    `<div class="irvin">` +
    `<div class="irvin-label">Input VIN:</div>` +
    `<input class="irvin-box" id="ista-vin-box" maxlength="17" ` +
    `autocomplete="off" spellcheck="false" aria-label="Input VIN" />` +
    `<div class="irvin-garage">` +
    `<h3>Garage</h3>` +
    `<table class="irtable"><thead><tr>` +
    `<th>VIN</th><th>Vehicle</th><th>Last scan</th>` +
    `</tr></thead><tbody>${rows}</tbody></table>` +
    (rows
      ? ''
      : `<div class="irvin-empty">No vehicles saved yet. Type a VIN ` +
        `above, or read one off the car on Read Out Vehicle Data.</div>`) +
    `</div></div>`;

  const box = host.querySelector('#ista-vin-box');
  let picked = null;

  const sync = () => {
    const ok = picked != null || istaVinOk(box.value);
    if (ctx.onValid) ctx.onValid(ok);
  };

  box.oninput = () => {
    // Typing clears the picked row.
    if (picked) {
      picked = null;
      host.querySelectorAll('tbody tr.sel').forEach((r) => {
        r.classList.remove('sel');
      });
    }
    sync();
  };
  box.onkeydown = (e) => {
    if (e.key === 'Enter' && (picked || istaVinOk(box.value)))
      ctx.open(picked, box.value);
  };

  host.querySelectorAll('tbody tr[data-car]').forEach((tr) => {
    tr.onclick = () => {
      host.querySelectorAll('tbody tr.sel').forEach((r) => {
        r.classList.remove('sel');
      });
      tr.classList.add('sel');
      picked = cars.find((c) => c.id === tr.dataset.car) || null;
      if (picked && picked.vin) box.value = picked.vin;
      sync();
    };
    tr.ondblclick = () => {
      const c = cars.find((x) => x.id === tr.dataset.car) || null;
      if (c) ctx.open(c, c.vin || '');
    };
  });

  // read by the Open operation button
  host._istaPick = () => ({ car: picked, vin: box.value });
  sync();
  if (box.focus) box.focus();
}

// ---- Operations / New / Read Out Vehicle Data ----

/**
 * Read Out Vehicle Data: instructions and a connection manager row for the cable.
 * @param {HTMLElement} host
 * @param {object} ctx - the shell's callbacks
 * @returns {Promise<void>}
 */
async function istaPageReadout(host, ctx) {
  host.innerHTML =
    `<div class="irread">` +
    `<ul class="irread-lines">` +
    `<li>- Connect the vehicle interface.</li>` +
    `<li>- Switch on the ignition or activate the ` +
    `testing-analysis-diagnosis at the vehicle.</li>` +
    `</ul>` +
    `<div class="irconn">` +
    `<div class="irconn-head">Connection manager</div>` +
    `<table class="irtable"><thead><tr>` +
    `<th>Device ID</th><th>Color</th><th>Type</th><th>VIN</th>` +
    `<th>Connection</th><th>KL15 [V]</th><th>State</th>` +
    `</tr></thead><tbody id="ista-conn-rows"></tbody></table>` +
    `<div class="irconn-foot">` +
    `<button type="button" class="irbtn" disabled>Configure vehicle ` +
    `interface</button>` +
    `<button type="button" class="irbtn" disabled>Break connection</button>` +
    `<button type="button" class="irbtn" disabled>Set up connection</button>` +
    `</div></div></div>`;

  const tb = host.querySelector('#ista-conn-rows');
  let label = '';
  let connected = false;
  let kl15 = '';
  try {
    const st = await api('/api/state');
    connected = !!st.connected;
    label = st.port || '';
    if (st.ignition === true && st.battery != null && !st.derived)
      kl15 = Number(st.battery).toFixed(1);
  } catch (e) {
    /* no engine: draw as not connected */
  }
  if (!host.isConnected) return;
  if (!label && typeof webBus === 'object' && webBus && webBus.connected)
    label = webBus.portLabel();

  if (ctx && typeof ctx.onCable === 'function') ctx.onCable(connected);
  tb.innerHTML =
    `<tr class="sel"><td>${istaVal(label || 'No interface')}</td>` +
    `<td>-</td><td>K+DCAN</td><td>-</td>` +
    `<td>${connected ? 'USB' : '-'}</td>` +
    `<td>${istaVal(kl15)}</td>` +
    `<td>${connected ? 'Connected' : 'Free'}</td></tr>`;
}

// ---- Operations / Active ----

/**
 * The session list: the vehicle this shell is open on.
 * @param {HTMLElement} host
 * @param {object|null} car - the picked GarageCar
 * @param {string} chassis
 * @returns {void}
 */
function istaPageActive(host, car, chassis) {
  const name =
    car && typeof garageCarLabel === 'function' ? garageCarLabel(car) : '';
  const rows = car
    ? `<tr class="sel"><td>${istaVal(car.vin)}</td>` +
      `<td>${istaVal(name)}</td>` +
      `<td>${istaVal(typeof dispChassis === 'function' ? dispChassis(chassis) : chassis)}</td>` +
      `<td>${istaVal(String(car.added || '').slice(0, 10))}</td></tr>`
    : '';
  host.innerHTML =
    `<div class="irread">` +
    `<table class="irtable"><thead><tr>` +
    `<th>VIN</th><th>Vehicle</th><th>Chassis</th><th>Opened</th>` +
    `</tr></thead><tbody>${rows}</tbody></table>` +
    (rows
      ? ''
      : `<div class="irvin-empty">No vehicle is open. Start one on ` +
        `Operations / New.</div>`) +
    `</div>`;
}

// ---- Greyed page ----

/**
 * A greyed page: the real layout, with the reason written in it.
 * @param {HTMLElement} host
 * @param {string} title
 * @param {string} why
 * @param {object} [shape] - the layout under the reason
 * @param {string[]} [shape.cols] - empty table column heads
 * @param {string} [shape.attention] - Attention box text
 * @returns {void}
 */
function istaPageGrey(host, title, why, shape) {
  const s = shape || {};
  host.innerHTML =
    `<div class="irgrey">` +
    `<div class="irgrey-t">${esc(title)}</div>` +
    `<div class="irgrey-w">${esc(why)}</div>` +
    (s.cols
      ? `<table class="irtable" style="margin-top:16px"><thead><tr>` +
        s.cols.map((c) => `<th>${esc(c)}</th>`).join('') +
        `</tr></thead><tbody></tbody></table>` +
        `<div class="irempty-box"></div>`
      : '') +
    (s.attention
      ? `<div class="irgrey-att"><b>Attention:</b> ${esc(s.attention)}</div>`
      : '') +
    `</div>`;
}

// ---- Vehicle details ----

/**
 * The four columns of Vehicle details, in ISTA's order.
 * @param {object|null} car - the picked GarageCar
 * @param {object|null} etk - the VIN decode
 * @param {object} read - {km, fa, vin}
 * @returns {Array<Array<Array>>} four columns of [label, value, warn]
 */
function istaDetailColumns(car, etk, read) {
  const e = etk || {};
  const c = car || {};
  const fa = read.fa || {};
  const prod = String(e.prod || c.prod || '');
  const yr = prod.length >= 4 ? prod.slice(0, 4) : '';
  const mo = prod.length >= 6 ? prod.slice(4, 6) : '';
  const date =
    prod.length >= 8
      ? `${prod.slice(6, 8)}/${prod.slice(4, 6)}/${prod.slice(0, 4)}`
      : prod.length >= 6
        ? `${mo}/${yr}`
        : '';
  // Same formatting as the header line.
  const asc = (v) => (typeof istaAscii === 'function' ? istaAscii(v) : v);
  const body = asc(
    typeof bodyLabel === 'function' ? bodyLabel(e.body || c.body) : e.body
  );
  const series =
    typeof istaSeries === 'function'
      ? istaSeries(e.model || c.model || '')
      : e.model || c.model || '';
  const gear = typeof istaGearbox === 'function' ? istaGearbox(e, c) : '';
  const market = typeof istaMarket === 'function' ? istaMarket(e, c) : '';
  const steer = e.steer === 'R' ? 'RL' : e.steer === 'L' ? 'LL' : '';
  // four-character type key, e.g. BN53
  const typeKey = String(e.mospid || e.typ || (read.fa && read.fa.typ) || '')
    .toUpperCase()
    .slice(0, 4);
  const km = typeof istaKm === 'function' ? istaKm(read.km) : '';
  // fields that get a warning triangle when empty
  const flagged = new Set(['Sales designation']);
  const f = (label, value) => [label, value, flagged.has(label) && !value];
  return [
    [
      f('VIN', read.vin || c.vin || ''),
      f('Mileage:', km),
      f('Drive type', ''),
      f('Production date', date),
      f('Body', body),
      f('First registration', ''),
      f('Basic version', market),
    ],
    [
      f('Series', series),
      f('Engine', e.motor || c.motor || ''),
      f('Engine label', fa.motor || ''),
      f('Construction date:', yr && mo ? `${yr} / ${mo}` : ''),
      f('Steering', steer),
      f('Engine number', ''),
      f('Upholstery code', fa.polster || ''),
    ],
    [
      f(
        'Development code:',
        String(e.chassis || c.chassis || '').toUpperCase()
      ),
      f('Electrical drive unit', ''),
      f('E-drive unit designation', ''),
      f('I-Level factory:', ''),
      f('Model code', typeKey),
      f('Gearbox number', ''),
      f('Paint code', fa.lack || ''),
    ],
    [
      f('Sales designation', ''),
      f('Gearbox', gear),
      f('HMI version', ''),
      f('I-Level actual:', ''),
      f('Last used program version:', ''),
      f('Type approval no.:', ''),
      f('Road-Map/Abo', ''),
    ],
  ];
}

/**
 * Vehicle details, in four columns.
 * @param {HTMLElement} host
 * @param {object|null} car - the picked GarageCar
 * @param {object|null} etk - the VIN decode
 * @param {object} read - what a read found, or {}
 * @returns {void}
 */
function istaRealDetails(host, car, etk, read) {
  const cols = istaDetailColumns(car, etk, read || {});
  const warn = `<span class="irdet-warn">${istaRealIcon('warn')}</span>`;
  const field = ([label, value, flag]) =>
    `<div class="irdet-f">` +
    `<div class="irdet-l">${esc(label)}` +
    (flag ? warn : '') +
    `</div>` +
    `<div class="irdet-v">${istaVal(value)}</div></div>`;

  host.innerHTML =
    `<div class="irdet">` +
    cols
      .map((col, i) => {
        const fields = col.map(field).join('');
        // Technical actions table under the first column
        const extra =
          i === 0
            ? `<div class="irdet-sub">Technical actions:</div>` +
              `<table class="irdet-ta"><thead><tr>` +
              `<th>State</th><th>Special defect code</th><th>Title</th>` +
              `</tr></thead><tbody></tbody></table>`
            : '';
        return `<div class="irdet-col">${fields}${extra}</div>`;
      })
      .join('') +
    `<div class="irdet-bd">` +
    `<div class="irdet-bd-l">Breakdown:</div>` +
    `<div class="irdet-bd-r">` +
    `<label><input type="radio" name="ista-bd" value="yes" /> Yes</label>` +
    `<label><input type="radio" name="ista-bd" value="no" checked /> No` +
    `</label></div></div>` +
    `</div>`;
}

// ---- Vehicle equipment ----

/**
 * Vehicle equipment: activation codes, Retrofit, then the option list.
 * @param {HTMLElement} host
 * @param {string[]} codes - SA codes from the build record
 * @param {(code: string) => string} nameOf - catalogue name for a code
 * @returns {void}
 */
function istaRealEquipment(host, codes, nameOf) {
  const list = (codes || [])
    .map(
      (c) => `<li><b>${esc(c)}</b>${esc(nameOf ? nameOf(c) || '' : '')}</li>`
    )
    .join('');
  host.innerHTML =
    `<div class="ireq">` +
    `<h3>Activation code status (before implementation of the measures ` +
    `plan)</h3>` +
    `<table class="irtable"><thead><tr>` +
    `<th>Control unit</th><th>SWID</th><th>Description</th><th>Status</th>` +
    `</tr></thead><tbody></tbody></table>` +
    `<h3>Retrofit</h3>` +
    `<div class="ireq-empty">-</div>` +
    `<h3>Optional equipment</h3>` +
    (list
      ? `<ul class="ireq-list">${list}</ul>`
      : `<div class="ireq-empty">No option list came back. Either no ` +
        `module on this car holds the build record, or nothing answered ` +
        `on the bus.</div>`) +
    `</div>`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ISTA_VIN_RE,
    istaVinOk,
    istaVal,
    istaPageVin,
    istaPageReadout,
    istaPageActive,
    istaPageGrey,
    istaDetailColumns,
    istaRealDetails,
    istaRealEquipment,
  };
}
