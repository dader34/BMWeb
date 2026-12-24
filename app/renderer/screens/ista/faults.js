/**
 * @file Fault memory table, fault detail dialog and SAE code lookup.
 *
 * - Reads nothing from the car: the table comes from the newest Garage scan.
 * - Fault rows and texts vary by SGBD: always go through faultFields(c, sgbd).
 */

/* exported istaFaultRows istaPageFaultMemory istaFaultDialog istaPageSae
   istaEnvFind istaFaultKm */

/**
 * A reading's whole kilometres as bare digits.
 * @param {unknown} v - such as "183 432 km" or "123456.50 km"
 * @returns {string}
 */
function istaKmDigits(v) {
  return String(v)
    .replace(/[.,]\d{1,2}(?!\d)/, '')
    .replace(/[^0-9]/g, '');
}

/**
 * The odometer reading a fault was stored at, or ''.
 * @param {object} c - the wire fault row
 * @param {Array<[string, string]>} pairs - its ambient rows, if any
 * @returns {string} km digits, or ''
 */
function istaFaultKm(c, pairs) {
  for (const k of ['F_UW_KM', 'F_KM_STAND', 'F_KM']) {
    const v = c && c[k];
    if (v == null || String(v).trim() === '') continue;
    const digits = istaKmDigits(v);
    if (digits) return digits;
  }
  // Else match the freeze-frame label.
  const env = istaEnvFind(
    pairs,
    /km(?!\s*\/\s*h)|mileage|kilometer|laufleistung/i
  );
  return env ? istaKmDigits(env) : '';
}

/**
 * The first environment value whose label matches (labels vary by SGBD).
 * @param {Array<[string, string]>} pairs - the env rows
 * @param {RegExp} re
 * @returns {string} the value, or ''
 */
function istaEnvFind(pairs, re) {
  for (const [k, v] of pairs || []) if (re.test(k)) return String(v);
  return '';
}

/**
 * One row of the fault table.
 * @typedef {object} IstaFaultRow
 * @property {string} code
 * @property {string} desc
 * @property {string} km - odometer, or ''
 * @property {boolean} present
 * @property {string} sgbd - the module it came from
 * @property {string} module - its display name
 * @property {object} raw - the wire row
 */

/**
 * Every fault in a stored scan, flattened across modules.
 * @param {object|null} report - a stored scan's report
 * @returns {IstaFaultRow[]}
 */
function istaFaultRows(report) {
  const out = [];
  for (const m of (report && report.modules) || []) {
    const sgbd = m.sgbd || m.via || '';
    for (const c of m.codes || []) {
      const f =
        typeof faultFields === 'function'
          ? faultFields(c, sgbd)
          : { code: c.F_HEX_CODE || '', name: '', present: false };
      const pairs = typeof envPairs === 'function' ? envPairs(c) : [];
      const km = istaFaultKm(c, pairs);
      out.push({
        code: f.code || '',
        desc: f.name || '',
        km,
        present: !!f.present,
        sgbd,
        module: m.label || sgbd,
        raw: c,
      });
    }
  }
  return out;
}

/**
 * The newest stored scan for a car, or null.
 * @param {object|null} car - the picked GarageCar
 * @returns {object|null}
 */
function istaNewestScan(car) {
  if (!car || typeof garageScans !== 'function') return null;
  const scans = garageScans(car.id) || [];
  return scans.find((s) => s.kind === 'faults') || scans[0] || null;
}

/**
 * Why the fault table is empty.
 * @param {object|null} scan - the newest stored scan
 * @returns {string}
 */
function istaNoFaultsText(scan) {
  return scan && scan.kind === 'faults'
    ? 'The last vehicle test found no stored faults.'
    : 'No fault memory has been read on this vehicle yet. Run Start ' +
        'vehicle test on Vehicle details or the Control unit list.';
}

/**
 * Troubleshooting / Fault memory.
 * @param {HTMLElement} host
 * @param {object} ctx - the shell's hooks
 * @param {object|null} ctx.car - the picked GarageCar
 * @param {(row: IstaFaultRow|null) => void} ctx.onPick - selection changed
 * @returns {IstaFaultRow[]} the rows drawn
 */
function istaPageFaultMemory(host, ctx) {
  const scan = istaNewestScan(ctx.car);
  const rows = istaFaultRows(scan && scan.report);
  const filter = ctx.filter || '';
  const shown = filter ? rows.filter((r) => r.sgbd === filter) : rows;

  const body = shown
    .map(
      (r, i) =>
        `<tr data-i="${i}">` +
        `<td>${esc(r.code)}</td>` +
        `<td>${esc(r.desc)}</td>` +
        `<td>${esc(r.km || '')}</td>` +
        `<td>${r.present ? 'yes' : 'No'}</td>` +
        // Class is blank, as in ISTA: XEP_FAULTCODES.WEIGHTING is the only
        // classification and nothing maps it to words.
        `<td>-</td></tr>`
    )
    .join('');

  host.innerHTML =
    `<table class="irtable irfaults"><thead><tr>` +
    `<th>Code</th><th>Description</th><th>Mileage</th>` +
    `<th>Existent</th><th>Class</th>` +
    `</tr></thead><tbody>${body}</tbody></table>` +
    (rows.length
      ? ''
      : `<div class="irvin-empty">${esc(istaNoFaultsText(scan))}</div>`);

  host.querySelectorAll('tbody tr[data-i]').forEach((tr) => {
    tr.onclick = () => {
      host.querySelectorAll('tbody tr.sel').forEach((x) => {
        x.classList.remove('sel');
      });
      tr.classList.add('sel');
      if (ctx.onPick) ctx.onPick(shown[Number(tr.dataset.i)]);
    };
    tr.ondblclick = () => istaFaultDialog(shown[Number(tr.dataset.i)]);
  });
  return shown;
}

/**
 * The fault detail dialog: Description, Details, System context.
 * @param {IstaFaultRow} row
 * @param {{rows: IstaFaultRow[], index: number}} [nav] - list for Back and
 *   Forward
 * @returns {void}
 */
function istaFaultDialog(row, nav) {
  if (!row || typeof openModal !== 'function') return;
  let tab = 'description';
  const c = row.raw || {};

  const title = `${row.module} ${row.code} ${row.desc}`;
  const html =
    `<div class="modal irfd" role="dialog" aria-modal="true">` +
    `<div class="modal-title irfd-title">${esc(title)}` +
    `<span class="irfd-icons">` +
    `<button type="button" class="irfd-print" aria-label="Print">` +
    `${typeof istaRealIcon === 'function' ? istaRealIcon('print') : ''}` +
    `</button>` +
    `<button type="button" class="irfd-x" aria-label="Close">` +
    `${typeof istaRealIcon === 'function' ? istaRealIcon('close') : ''}` +
    `</button></span></div>` +
    `<div class="irfd-tabs"></div>` +
    `<div class="irfd-host"></div>` +
    `<div class="modal-actions irfd-actions">` +
    `<button type="button" class="btn irfd-back" disabled>Back</button>` +
    `<button type="button" class="btn irfd-fwd" disabled>Forward</button>` +
    `<button type="button" class="btn irfd-close">Close</button>` +
    `</div></div>`;
  const { overlay, close } = openModal(html);

  /** The two-column Description table. */
  function descriptionHtml() {
    // The fault's ISTA document, if linked.
    const doc =
      typeof istaTestFor === 'function' ? istaTestFor(row.desc) : null;
    const rows = [['Fault description', row.desc || '-']];
    for (const ch of (doc && doc.chapters) || [])
      rows.push([ch.heading || '', (ch.paras || []).join('\n')]);
    if (!doc)
      for (const k of [
        'Condition for fault identification',
        'Condition for fault memory entry',
        'Action in service',
        'Note on effect of fault',
        'Driver information',
        'Service instruction',
      ])
        rows.push([k, '-']);
    return (
      `<table class="irtable irfd-two"><tbody>` +
      rows
        .map(
          ([k, v]) =>
            `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`
        )
        .join('') +
      `</tbody></table>`
    );
  }

  /** The fault's recorded counters and status. */
  function detailsHtml() {
    // A code looked up in the SAE box was never read from the car.
    if (!row.sgbd)
      return (
        `<div class="irgrey-w">This fault code was looked up, not read on ` +
        `this car, so there is nothing the module recorded about it.</div>`
      );
    const f = typeof faultFields === 'function' ? faultFields(c, row.sgbd) : {};
    const pairs = typeof envPairs === 'function' ? envPairs(c) : [];
    const head = [
      ['Fault code', row.code || '-'],
      ['Fault class', '-'],
      ['Fault text', row.desc || '-'],
      [
        'Fault types',
        row.present ? 'Fault currently present' : 'Fault currently not present',
      ],
      ['Occurrence [km]', row.km || '-'],
      ['Occurrence time [s]', istaEnvFind(pairs, /zeit|time/i) || '-'],
      ['Frequency', f.count || '-'],
    ];
    // Everything else the module returned.
    const known = /km|mileage|kilometer|laufleistung|zeit|time/i;
    const rest = pairs.filter(([k]) => !known.test(k));
    return (
      `<table class="irtable irfd-two"><tbody>` +
      head
        .map(
          ([k, v]) =>
            `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`
        )
        .join('') +
      `</tbody></table>` +
      (rest.length
        ? `<div class="irfd-sub">Fault memory ambient conditions</div>` +
          `<table class="irtable"><thead><tr>` +
          `<th>Condition</th><th>First entry</th></tr></thead><tbody>` +
          rest
            .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`)
            .join('') +
          `</tbody></table>`
        : '')
    );
  }

  /** The freeze frame. */
  function contextHtml() {
    if (!row.sgbd)
      return (
        `<div class="irgrey-w">This fault code was looked up, not read on ` +
        `this car, so there is no ambient snapshot for it.</div>`
      );
    const pairs = typeof envPairs === 'function' ? envPairs(c) : [];
    // ISTA's eight columns; unmatched rows are listed below.
    const want = [
      ['Timestamp', /zeit|time|stamp/i],
      ['Mileage', /km|mileage|kilometer|laufleistung/i],
      ['Vehicle voltage', /spannung|voltage|batt/i],
      ['Outdoor temp.', /aussen|ambient|outdoor/i],
      ['Engine temp.', /motor.*temp|coolant|kuehl/i],
      ['Terminal', /klemme|terminal/i],
      ['Velocity', /geschw|speed|velocit/i],
      ['Engine speed', /drehzahl|rpm|engine speed/i],
    ];
    const mapped = want.map(([label, re]) => [
      label,
      (label === 'Mileage' ? istaFaultKm(c, pairs) : istaEnvFind(pairs, re)) ||
        '-',
    ]);
    const used = new Set();
    for (const [, re] of want)
      for (const [k] of pairs) if (re.test(k)) used.add(k);
    const rest = pairs.filter(([k]) => !used.has(k));
    return (
      `<table class="irtable irfd-two"><tbody>` +
      mapped
        .map(
          ([k, v]) =>
            `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`
        )
        .join('') +
      `</tbody></table>` +
      (rest.length
        ? `<div class="irfd-sub">Also recorded</div>` +
          `<table class="irtable"><tbody>` +
          rest
            .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`)
            .join('') +
          `</tbody></table>`
        : !pairs.length
          ? `<div class="irgrey-w">This module stored no ambient ` +
            `conditions with the fault.</div>`
          : '')
    );
  }

  /** Redraw the tab strip and the body. */
  function paint() {
    const strip = overlay.querySelector('.irfd-tabs');
    const tabs = [
      ['description', 'Description'],
      ['details', 'Details'],
      ['context', 'System context'],
    ];
    strip.innerHTML = tabs
      .map(
        ([id, label]) =>
          `<button type="button" class="iradmin-tab${
            id === tab ? ' on' : ''
          }" data-t="${id}">${esc(label)}</button>`
      )
      .join('');
    strip.querySelectorAll('[data-t]').forEach((b) => {
      b.onclick = () => {
        tab = b.dataset.t;
        paint();
      };
    });
    overlay.querySelector('.irfd-host').innerHTML =
      tab === 'description'
        ? descriptionHtml()
        : tab === 'details'
          ? detailsHtml()
          : contextHtml();
  }

  overlay.querySelector('.irfd-close').onclick = () => close();
  const step = (sel, to) => {
    const b = overlay.querySelector(sel);
    const next = nav && nav.rows ? nav.rows[to] : null;
    if (!b || !next) return;
    b.disabled = false;
    b.onclick = () => {
      close();
      istaFaultDialog(next, { rows: nav.rows, index: to });
    };
  };
  if (nav) {
    step('.irfd-back', nav.index - 1);
    step('.irfd-fwd', nav.index + 1);
  }
  const x = overlay.querySelector('.irfd-x');
  if (x) x.onclick = () => close();
  const pr = overlay.querySelector('.irfd-print');
  if (pr) pr.onclick = () => window.print();
  paint();
}

/**
 * Troubleshooting / SAE fault code input: P-code to BMW code and back.
 * @param {HTMLElement} host
 * @param {object} ctx - the shell's hooks
 * @returns {void}
 */
function istaPageSae(host, ctx) {
  host.innerHTML =
    `<div class="irsae">` +
    `<div class="irsae-form">` +
    `<label class="irsae-f"><span>SAE fault code input</span>` +
    `<input class="irvin-box" id="ista-sae" maxlength="8" ` +
    `autocomplete="off" /></label>` +
    `<label class="irsae-f"><span>Fault code input</span>` +
    `<input class="irvin-box" id="ista-bmw" maxlength="8" ` +
    `autocomplete="off" /></label>` +
    `</div>` +
    `<table class="irtable"><thead><tr>` +
    `<th>SAE fault code</th><th>Code</th><th>Fault text</th>` +
    `</tr></thead><tbody id="ista-sae-rows"></tbody></table>` +
    `</div>`;

  const tb = host.querySelector('#ista-sae-rows');
  const sae = host.querySelector('#ista-sae');
  const bmw = host.querySelector('#ista-bmw');

  /**
   * A code's text: the car's own modules first, then the shared table.
   * @param {string} code - the BMW hex code
   * @returns {{text: string, sgbd: string}} the text and which module knew it
   */
  const textFor = (code) => {
    if (typeof faultName !== 'function') return { text: '', sgbd: '' };
    for (const sgbd of ctx && ctx.sgbds ? ctx.sgbds : []) {
      const own =
        typeof scopedFaultDb === 'function' ? scopedFaultDb(sgbd) : null;
      if (own && own[code]) {
        const t = faultName('', code, sgbd);
        if (t) return { text: t, sgbd };
      }
    }
    return { text: faultName('', code, '') || '', sgbd: '' };
  };

  /** Look up both boxes and draw the rows. */
  const run = () => {
    const p = String(sae.value || '')
      .trim()
      .toUpperCase();
    const b = String(bmw.value || '')
      .trim()
      .toUpperCase();
    /** @type {Array<[string, string, string, string]>} */
    const found = [];
    if (p && typeof hexForPcode === 'function') {
      const hex = hexForPcode(p);
      if (hex) {
        const t = textFor(hex);
        found.push([p, hex, t.text, t.sgbd]);
      }
    }
    if (b) {
      const ps =
        typeof pcodesForHex === 'function' ? pcodesForHex(b) || [] : [];
      const t = textFor(b);
      if (ps.length) for (const one of ps) found.push([one, b, t.text, t.sgbd]);
      else found.push(['-', b, t.text, t.sgbd]);
    }
    tb.innerHTML = found.length
      ? found
          .map(
            ([a, code, text, sgbd]) =>
              `<tr><td>${esc(a)}</td><td>${esc(code)}</td>` +
              `<td>${esc(text || '-')}` +
              // The module whose table answered.
              (sgbd ? ` <span class="irsae-of">(${esc(sgbd)})</span>` : '') +
              `</td></tr>`
          )
          .join('')
      : '';
    if (ctx && ctx.onRows) ctx.onRows(found);
  };
  sae.oninput = run;
  bmw.oninput = run;
  // Rerun once the P-code table and fault texts load.
  Promise.all([
    typeof loadPcodes === 'function' ? loadPcodes() : null,
    typeof loadFaultDb === 'function' ? loadFaultDb() : null,
  ])
    .then(() => {
      if (host.isConnected) run();
    })
    .catch(() => {
      /* the mapping is optional */
    });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    istaFaultRows,
    istaFaultKm,
    istaEnvFind,
    istaNewestScan,
    istaPageFaultMemory,
    istaFaultDialog,
    istaPageSae,
  };
}
