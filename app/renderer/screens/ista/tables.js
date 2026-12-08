/**
 * @file ISTA table pages: Finished operations, Control unit list, Repair
 * history, Service plan lists and stored scan reports. None reads the car.
 */

/* exported istaPageFinished istaPageUnitList istaUnitListOrder istaPageHistory
   istaPageServicePlan istaModuleGroups istaPageReport istaPlanStateCell */

/** State square class per module state. */
const ISTA_STATE_CLASS = {
  ok: 'ok',
  faults: 'warn',
  silent: 'bad',
  unread: 'dim',
};

/**
 * Operations / Finished: every scan the Garage kept for this car.
 * @param {HTMLElement} host
 * @param {object} ctx - {car, onPick}
 * @returns {object[]} the scans drawn
 */
function istaPageFinished(host, ctx) {
  const car = ctx.car;
  const scans =
    car && typeof garageScans === 'function' ? garageScans(car.id) : [];
  const name =
    car && typeof garageCarLabel === 'function' ? garageCarLabel(car) : '';
  const body = scans
    .map((s, i) => {
      const sum = s.summary || {};
      const result =
        s.kind === 'ident'
          ? `${sum.modules || 0} modules identified`
          : `${sum.faults || 0} fault${sum.faults === 1 ? '' : 's'} in ` +
            `${sum.withFaults || 0} of ${sum.modules || 0} modules`;
      return (
        `<tr data-i="${i}">` +
        `<td>${esc(String(s.at || '').slice(0, 10))}</td>` +
        `<td>${esc((car && car.vin) || '-')}</td>` +
        `<td>${esc(name || '-')}</td>` +
        `<td>${esc(result)}</td></tr>`
      );
    })
    .join('');

  host.innerHTML =
    `<table class="irtable"><thead><tr>` +
    `<th>Date</th><th>VIN</th><th>Vehicle</th><th>Result</th>` +
    `</tr></thead><tbody>${body}</tbody></table>` +
    (scans.length
      ? ''
      : `<div class="irvin-empty">No operation has been finished on this ` +
        `vehicle yet.</div>`);

  host.querySelectorAll('tbody tr[data-i]').forEach((tr) => {
    tr.onclick = () => {
      host.querySelectorAll('tbody tr.sel').forEach((x) => {
        x.classList.remove('sel');
      });
      tr.classList.add('sel');
      if (ctx.onPick) ctx.onPick(scans[Number(tr.dataset.i)]);
    };
  });
  return scans;
}

/**
 * Repair history: the same scans, in three columns.
 * @param {HTMLElement} host
 * @param {object} ctx - {car, onPick}
 * @returns {object[]} the scans drawn
 */
function istaPageHistory(host, ctx) {
  const car = ctx.car;
  const scans =
    car && typeof garageScans === 'function' ? garageScans(car.id) : [];
  const body = scans
    .map((s, i) => {
      const sum = s.summary || {};
      return (
        `<tr data-i="${i}">` +
        `<td>${esc(
          String(s.at || '')
            .replace('T', ' ')
            .slice(0, 16)
        )}</td>` +
        `<td>${s.kind === 'ident' ? 'Identification' : 'Vehicle test'}</td>` +
        `<td>${esc(
          s.kind === 'ident'
            ? `${sum.modules || 0} modules`
            : `${sum.faults || 0} faults, ${sum.silent || 0} silent`
        )}</td></tr>`
      );
    })
    .join('');
  host.innerHTML =
    `<table class="irtable"><thead><tr>` +
    `<th>Date</th><th>Type</th><th>Result</th>` +
    `</tr></thead><tbody>${body}</tbody></table>` +
    (scans.length
      ? ''
      : `<div class="irvin-empty">Nothing has been read on this vehicle ` +
        `yet.</div>`);
  host.querySelectorAll('tbody tr[data-i]').forEach((tr) => {
    tr.onclick = () => {
      host.querySelectorAll('tbody tr.sel').forEach((x) => {
        x.classList.remove('sel');
      });
      tr.classList.add('sel');
      if (ctx.onPick) ctx.onPick(scans[Number(tr.dataset.i)]);
    };
  });
  return scans;
}

/**
 * The ISTA group a config section belongs to.
 * @param {string} section - config section name
 * @returns {string} Power train, Chassis and suspension, or Body
 */
function istaModuleGroup(section) {
  const s = String(section || '').toLowerCase();
  if (/engine|motor|transmission|gearbox|getriebe/.test(s))
    return 'Power train';
  if (/chassis|brake|abs|dsc|steer|suspension|axle/.test(s))
    return 'Chassis and suspension';
  return 'Body';
}

/**
 * The chassis's modules, in ISTA's groups.
 * @param {object|null} config - a chassis config
 * @returns {Array<{name: string, ecus: object[]}>} in ISTA order
 */
function istaModuleGroups(config) {
  const order = [
    'Power train',
    'Chassis and suspension',
    'Body',
    'BMW Group Mobile Service',
  ];
  /** @type {Object<string, object[]>} */
  const by = {};
  for (const g of order) by[g] = [];
  for (const sec of (config && config.sections) || [])
    for (const ecu of sec.ecus || [])
      by[istaModuleGroup(sec.name)].push(
        Object.assign({ _section: sec.name }, ecu)
      );
  return order.map((name) => ({ name, ecus: by[name] }));
}

/**
 * Stable sort: faults, then ok, silent, unread.
 * @param {object[]} slots - from istaSlots
 * @returns {object[]} a sorted copy
 */
function istaUnitListOrder(slots) {
  const rank = { faults: 0, ok: 1, silent: 2, unread: 3 };
  return (slots || [])
    .map((s, i) => [s, i])
    .sort(
      (a, b) => (rank[a[0].state] ?? 9) - (rank[b[0].state] ?? 9) || a[1] - b[1]
    )
    .map(([s]) => s);
}

/**
 * Control unit list: one row per slot.
 * @param {HTMLElement} host
 * @param {object} ctx - {slots, onPick}
 * @returns {object[]} the rows drawn
 */
function istaPageUnitList(host, ctx) {
  const rows = istaUnitListOrder(ctx.slots || []);
  const body = rows
    .map(
      (s, i) =>
        `<tr data-i="${i}" data-slot="${esc(s.id || '')}">` +
        `<td class="irstate"><i class="${
          ISTA_STATE_CLASS[s.state] || 'dim'
        }"></i></td>` +
        `<td>${esc(s.abbr)}</td>` +
        `<td>${esc(s.name)}</td></tr>`
    )
    .join('');

  host.innerHTML =
    `<table class="irtable irunits"><thead><tr>` +
    `<th>State</th><th>Abbreviation</th><th>Control unit name</th>` +
    `</tr></thead><tbody>${body}</tbody></table>` +
    (rows.length
      ? ''
      : `<div class="irvin-empty">No module list ships for this ` +
        `chassis.</div>`);

  host.querySelectorAll('tbody tr[data-i]').forEach((tr) => {
    tr.onclick = () => {
      host.querySelectorAll('tbody tr.sel').forEach((x) => {
        x.classList.remove('sel');
      });
      tr.classList.add('sel');
      if (ctx.onPick) ctx.onPick(rows[Number(tr.dataset.i)]);
    };
  });
  return rows;
}

/**
 * A plan row's State square; unrun rows show an empty one.
 * @param {string} state - none | performed | canceled | suspected | minimized
 * @returns {string} HTML
 */
function istaPlanStateCell(state) {
  const s = String(state || 'none');
  const label =
    {
      performed: 'performed',
      canceled: 'canceled',
      suspected: 'suspected',
      minimized: 'minimized',
    }[s] || 'not called';
  return (
    `<span class="irplan-st irplan-st-${esc(s)}" ` +
    `title="${esc(label)}" aria-label="${esc(label)}"></span>`
  );
}

/**
 * A Service plan list: documents grouped under what pointed at them.
 * @param {HTMLElement} host
 * @param {object} ctx - {groups, onPick, onOpen, onSort, state, sortable,
 *   desc, empty}
 * @returns {object[]} the flat rows, in draw order
 */
function istaPageServicePlan(host, ctx) {
  const groups = ctx.groups || [];
  /** @type {object[]} */
  const flat = [];
  let html = '';
  for (const g of groups) {
    const gp = g.priority == null ? '' : String(g.priority);
    html +=
      `<tr class="irgroup"><td colspan="3">${esc(g.title)}</td>` +
      `<td>${esc(gp)}</td></tr>`;
    if (!(g.rows || []).length)
      html +=
        `<tr class="irgroup-none"><td colspan="4">` +
        `${esc(g.none || 'no document in this build')}</td></tr>`;
    for (const r of g.rows || []) {
      const i = flat.length;
      flat.push(r);
      html +=
        `<tr data-i="${i}">` +
        `<td>${esc(r.type || '-')}</td>` +
        `<td>${esc(r.title || '')}</td>` +
        `<td>${ctx.state ? istaPlanStateCell(r.state) : esc(r.state || '')}` +
        `</td>` +
        `<td>${esc(r.priority == null ? '' : String(r.priority))}</td>` +
        `</tr>`;
    }
  }

  // Priority is the only sortable column.
  const arrow = ctx.desc ? '▼' : '▲';
  const prio = ctx.sortable
    ? `<th class="irplan-sort" role="button" tabindex="0">Priority ` +
      `<span class="irplan-arrow">${arrow}</span></th>`
    : `<th>Priority</th>`;
  host.innerHTML =
    `<table class="irtable irplan"><thead><tr>` +
    `<th>Type</th><th>Title</th><th>State</th>${prio}` +
    `</tr></thead><tbody>${html}</tbody></table>` +
    (groups.length
      ? ''
      : `<div class="irvin-empty">${esc(
          ctx.empty || 'Nothing in the plan.'
        )}</div>`);

  const sorter = host.querySelector('.irplan-sort');
  if (sorter && ctx.onSort) {
    sorter.onclick = () => ctx.onSort();
    sorter.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        ctx.onSort();
      }
    };
  }

  host.querySelectorAll('tbody tr[data-i]').forEach((tr) => {
    tr.onclick = () => {
      host.querySelectorAll('tbody tr.sel').forEach((x) => {
        x.classList.remove('sel');
      });
      tr.classList.add('sel');
      if (ctx.onPick) ctx.onPick(flat[Number(tr.dataset.i)]);
    };
    tr.ondblclick = () => {
      if (ctx.onOpen) ctx.onOpen(flat[Number(tr.dataset.i)]);
    };
  });
  return flat;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ISTA_STATE_CLASS,
    istaModuleGroup,
    istaModuleGroups,
    istaPageFinished,
    istaPageHistory,
    istaPageUnitList,
    istaUnitListOrder,
    istaPageServicePlan,
    istaPlanStateCell,
    istaPageReport,
  };
}

/**
 * A stored scan as one table per module.
 * @param {HTMLElement} host
 * @param {object} scan - a GarageScan
 * @returns {void}
 */
function istaPageReport(host, scan) {
  const report = (scan && scan.report) || null;
  const mods = (report && report.modules) || [];
  const silent = (report && report.silent) || [];
  const faults = report && report.kind !== 'ident';

  const head = (label, sgbd) =>
    `<thead><tr><th colspan="5">${esc(label || sgbd || '')}` +
    (sgbd ? ` <span class="irrep-sgbd">${esc(sgbd)}</span>` : '') +
    `</th></tr>` +
    (faults
      ? `<tr class="irrep-cols"><th>Code</th><th>Description</th>` +
        `<th>Mileage</th><th>Existent</th><th>Class</th></tr>`
      : '') +
    `</thead>`;

  const blocks = mods
    .map((m) => {
      const sgbd = m.sgbd || m.via || '';
      let body;
      if (faults) {
        const rows =
          typeof istaFaultRows === 'function'
            ? istaFaultRows({ modules: [m] })
            : [];
        body = rows.length
          ? rows
              .map(
                (r) =>
                  `<tr><td>${esc(r.code)}</td><td>${esc(r.desc)}</td>` +
                  `<td>${esc(r.km || '')}</td>` +
                  `<td>${r.present ? 'yes' : 'No'}</td><td>-</td></tr>`
              )
              .join('')
          : `<tr><td colspan="5" class="irrep-none">No fault memory ` +
            `entries.</td></tr>`;
      } else {
        const id = m.ident || {};
        const keys = Object.keys(id).filter(
          (k) => !k.startsWith('_') && id[k] != null && String(id[k]).trim()
        );
        body = keys.length
          ? keys
              .map(
                (k) =>
                  `<tr><td>${esc(k)}</td><td colspan="4">${esc(
                    String(id[k])
                  )}</td></tr>`
              )
              .join('')
          : `<tr><td colspan="5" class="irrep-none">Nothing was ` +
            `returned.</td></tr>`;
      }
      return (
        `<table class="irtable irrep">${head(m.label, sgbd)}` +
        `<tbody>${body}</tbody></table>`
      );
    })
    .join('');

  const quiet = silent.length
    ? `<table class="irtable irrep">` +
      `<thead><tr><th colspan="5">Did not answer</th></tr></thead><tbody>` +
      silent
        .map(
          (s) =>
            `<tr><td>${esc(s.label || s.target || '')}</td>` +
            `<td colspan="4">${esc(s.error || 'no answer')}</td></tr>`
        )
        .join('') +
      `</tbody></table>`
    : '';

  host.innerHTML =
    `<div class="irrep-wrap">` +
    (mods.length || silent.length
      ? blocks + quiet
      : `<div class="irvin-empty">This scan holds no modules.</div>`) +
    `</div>`;
}
