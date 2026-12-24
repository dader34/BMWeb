/**
 * @file Shows a whole-vehicle script's fault or ident protocol as a scan
 * report built from the job answers, with INPA's own text one toggle away.
 */

/* exported ipoReportBeatsText, ipoProtocolRender */

/** Fault-memory read per module. */
const IPO_FAULT_READ_RE = /^(FS|IS)_LESEN$/;
/** Per-fault detail read. */
const IPO_FAULT_DETAIL_RE = /^(FS|IS)_LESEN_DETAIL$/;
/** Identification read per module. */
const IPO_IDENT_READ_RE = /^IDENT$/;
/** Module info read before IDENT. */
const IPO_INFO_READ_RE = /^INFO$/;
/**
 * Identification fields in print order, with captions; several keys share a row.
 * @type {Array<[string[], string]>}
 */
const IPO_IDENT_ROWS = [
  [['VARIANTE'], 'Variant'],
  [['REVISION'], 'Version'],
  [['ID_BMW_NR'], 'BMW part number'],
  [['ID_HW_NR'], 'Hardware number'],
  [['ID_SW_NR'], 'Software number'],
  [['ID_LIEF_TEXT'], 'Supplier'],
  [['ID_LIEF_NR'], 'Supplier number'],
  [['ID_COD_INDEX'], 'Coding index'],
  [['ID_VAR_INDEX'], 'Variant index'],
  [['ID_DIAG_INDEX'], 'Diagnosis index'],
  [['ID_BUS_INDEX'], 'Bus index'],
  [['ID_DATUM_KW', 'ID_DATUM_JAHR'], 'Build date (week/year)'],
  [['FG_NR'], 'Chassis number'],
  [['COD_AE_INDEX'], 'Coding data change index'],
];
/** Overview line: name, count or "*", label. */
const IPO_PROTOCOL_OVERVIEW_RE = /^(\S+)\s+(\d+|\*)\s+(\S.*)$/;

/**
 * Whether the report table replaces the script's text: for idents or more than one module.
 * @param {object|null} rep - from ipoProtocolReport
 * @returns {boolean}
 */
function ipoReportBeatsText(rep) {
  if (!rep || !rep.modules || !rep.modules.length) return false;
  if (rep.kind === 'ident') return true;
  const reached = rep.modules.length + (rep.silent ? rep.silent.length : 0);
  return reached > 1;
}

/**
 * @typedef {object} IpoWireRead
 * @property {string} target - the SGBD the script named
 * @property {string} [variant] - the SGBD that answered
 * @property {string} job
 * @property {string|null} [arg]
 * @property {object[]} [sets] - the job's data sets
 * @property {string} [error]
 */

/**
 * @typedef {object} IpoProtocolModule
 * @property {string} sgbd - the variant that answered, lower-case
 * @property {string} via - the group it was reached through
 * @property {string} label
 * @property {object[]} codes - FS_LESEN entries, detail merged in
 * @property {object} [ident] - IDENT answer plus INFO's REVISION
 */

/**
 * @typedef {object} IpoProtocolReport
 * @property {'faults'|'ident'} kind
 * @property {IpoProtocolModule[]} modules - modules that answered, script order
 * @property {{target: string, label: string, error: string}[]} silent - addresses that did not
 * @property {boolean} showText - showing INPA's text, not the table
 */

/**
 * Fold the body's job answers into one record per module.
 * @param {IpoWireRead[]} reads - the body's wire log
 * @param {string[]} [lines] - the protocol's text, for module names
 * @returns {IpoProtocolReport}
 */
function ipoProtocolReport(reads, lines) {
  const names = ipoProtocolNames(lines);
  const modules = new Map();
  const silent = new Map();
  /** Modules whose fault memory was read. */
  const faultsRead = new Set();
  let asksFaults = false;
  let asksIdent = false;
  const first = (sets) => (sets || []).find((s) => Object.keys(s).length) || {};
  const revisions = new Map();
  for (const r of reads || []) {
    const job = String(r.job || '').toUpperCase();
    if (IPO_FAULT_READ_RE.test(job)) asksFaults = true;
    if (IPO_IDENT_READ_RE.test(job)) asksIdent = true;
    if (r.error) {
      if (
        (IPO_FAULT_READ_RE.test(job) || IPO_IDENT_READ_RE.test(job)) &&
        !silent.has(r.target)
      )
        silent.set(r.target, r.error);
      continue;
    }
    const sgbd = String(r.variant || r.target).toLowerCase();
    if (IPO_IDENT_READ_RE.test(job)) {
      silent.delete(r.target);
      if (!modules.has(sgbd)) {
        modules.set(sgbd, {
          sgbd,
          via: String(r.target).toLowerCase(),
          label:
            names.get(sgbd) ||
            names.get(String(r.target).toLowerCase()) ||
            sgbd,
          codes: [],
          ident: { REVISION: revisions.get(sgbd), ...first(r.sets) },
        });
      }
    } else if (IPO_INFO_READ_RE.test(job)) {
      const rev = first(r.sets).REVISION;
      if (rev != null) revisions.set(sgbd, rev);
      const m = modules.get(sgbd);
      if (m && m.ident && rev != null && m.ident.REVISION == null)
        m.ident.REVISION = rev;
    } else if (IPO_FAULT_READ_RE.test(job)) {
      const codes = (r.sets || []).filter((c) => c.F_HEX_CODE || c.F_ORT_NR);
      // a refused read is not a clean module
      const refused = (r.sets || [])
        .map((s) => s.JOB_STATUS)
        .find((v) => v != null && String(v) !== 'OKAY');
      if (refused != null && !codes.length) {
        if (!faultsRead.has(sgbd) && !silent.has(r.target))
          silent.set(r.target, String(refused));
        continue;
      }
      silent.delete(r.target);
      faultsRead.add(sgbd);
      const m = modules.get(sgbd);
      if (!m) {
        modules.set(sgbd, {
          sgbd,
          via: String(r.target).toLowerCase(),
          label:
            names.get(sgbd) ||
            names.get(String(r.target).toLowerCase()) ||
            sgbd,
          codes,
        });
      } else if (codes.length && !m.codes.length) {
        m.codes = codes;
      }
    } else if (IPO_FAULT_DETAIL_RE.test(job)) {
      const m = modules.get(sgbd);
      if (!m) continue;
      const nr = ipoProtocolFaultNr(r.arg);
      const code = m.codes.find((c) => Number(c.F_ORT_NR) === nr);
      const det = code ? ipoProtocolMatchDetail(r.sets, nr) : null;
      if (det) {
        // Keep the fault memory's own hex and text.
        const { F_HEX_CODE: _hex, F_ORT_TEXT: _ort, ...rich } = det;
        Object.assign(code, rich);
      }
    }
  }
  // A script that identifies each module before its fault read reports faults.
  const kind = asksIdent && !asksFaults ? 'ident' : 'faults';
  // In a fault report, a module that was only identified is not a clean one.
  const listed = [...modules.values()].filter(
    (m) => kind === 'ident' || faultsRead.has(m.sgbd)
  );
  const reached = new Set(listed.flatMap((m) => [m.via, m.sgbd]));
  return {
    kind,
    modules: listed,
    silent: [...silent.entries()]
      .filter(([target]) => !reached.has(String(target).toLowerCase()))
      .map(([target, error]) => ({
        target,
        label: names.get(target) || target.toUpperCase(),
        error,
      })),
    showText: false,
  };
}

/**
 * The detail set for one fault: the one naming its number, else one with a code.
 * @param {object[]} sets - the detail job's data sets
 * @param {number} nr - the fault number asked about
 * @returns {object|null}
 */
function ipoProtocolMatchDetail(sets, nr) {
  const list = sets || [];
  const named = list.find((s) => Number(s.F_ORT_NR) === nr);
  if (named) return named;
  if (list.some((s) => s.F_ORT_NR != null)) return null;
  return list.find((s) => s.F_PCODE_STRING || s.F_HEX_CODE) || null;
}

/**
 * Parse a detail read's fault number, hex or decimal.
 * @param {string|null|undefined} arg
 * @returns {number}
 */
function ipoProtocolFaultNr(arg) {
  const s = String(arg == null ? '' : arg).trim();
  return /^0x/i.test(s) ? parseInt(s.slice(2), 16) : parseInt(s, 10);
}

/**
 * Module names from the protocol's overview, keyed by lowercase SGBD or group.
 * @param {string[]} [lines]
 * @returns {Map<string, string>}
 */
function ipoProtocolNames(lines) {
  const names = new Map();
  for (const l of lines || []) {
    const m = IPO_PROTOCOL_OVERVIEW_RE.exec(String(l).trim());
    if (m && /^[A-Za-z0-9_]+$/.test(m[1]))
      names.set(m[1].toLowerCase(), m[3].trim());
  }
  return names;
}

/**
 * Draw the report as scan rows, with a toggle to INPA's text.
 * @param {HTMLElement} el - the screen area
 * @param {object} p - the running program
 * @returns {Promise<void>}
 */
async function ipoProtocolRender(el, p) {
  const view = p.view;
  const rep = view && view.report;
  if (!rep) return;
  const withFaults = rep.modules.filter((m) => m.codes.length);
  const total = withFaults.reduce((n, m) => n + m.codes.length, 0);
  const head =
    rep.kind === 'ident'
      ? `${rep.modules.length} module${rep.modules.length === 1 ? '' : 's'} answered · ` +
        `${rep.silent.length} no response`
      : `${withFaults.length} module${withFaults.length === 1 ? '' : 's'} with faults · ` +
        `${total} fault${total === 1 ? '' : 's'} · ` +
        `${rep.modules.length} read · ${rep.silent.length} no response`;
  el.innerHTML =
    `<div class="quick-sweep ipo-protocol-report">` +
    `<div class="quick-bar"><div class="quick-head">${esc(head)}</div>` +
    `<div class="quick-bar-btns"><button class="btn ipo-protocol-toggle"></button></div></div>` +
    `<div class="quick-rows"></div>` +
    `<pre class="ipo-protocol mono" hidden></pre></div>`;
  const rowsEl = el.querySelector('.quick-rows');
  const pre = el.querySelector('.ipo-protocol');
  const toggle = el.querySelector('.ipo-protocol-toggle');
  pre.textContent = (view.lines || []).join('\n');
  const side = () => {
    rowsEl.hidden = !!rep.showText;
    pre.hidden = !rep.showText;
    toggle.textContent = rep.showText ? 'Report' : 'INPA text';
  };
  toggle.onclick = () => {
    rep.showText = !rep.showText;
    side();
  };
  side();
  if (typeof loadFaultDb === 'function') await loadFaultDb();
  if (p.view !== view) return;
  for (const m of rep.modules) {
    const row = addSweepRow(rowsEl, ipoText(m.label || m.sgbd));
    if (rep.kind === 'ident') {
      row.classList.add('clean');
      row.querySelector('.quick-status').textContent = m.sgbd;
      ipoProtocolIdentRows(row, m);
      ipoProtocolBetterLabel(m, row, null);
      continue;
    }
    if (!m.codes.length) {
      row.classList.add('clean');
      row.querySelector('.quick-status').textContent = 'OK';
    } else {
      row.classList.add('has-faults');
      const f = { row, codes: m.codes, ecu: { sgbd: m.sgbd, label: m.label } };
      setRowFaultStatus(f);
      appendFaultDetailRows(row, m.codes, m.sgbd);
      ipoProtocolLinkLookup(row.nextElementSibling, m);
      ipoProtocolBetterLabel(m, row, f);
      continue;
    }
    ipoProtocolBetterLabel(m, row, null);
  }
  for (const s of rep.silent) {
    const row = addSweepRow(rowsEl, ipoText(s.label));
    setRowNoResponse(row, 'no response');
  }
}

/**
 * Add the module's answered identification fields under its row.
 * @param {HTMLElement} row - the module's row
 * @param {IpoProtocolModule} m
 * @returns {void}
 */
function ipoProtocolIdentRows(row, m) {
  const id = m.ident || {};
  const val = (keys) =>
    keys
      .map((k) => (id[k] == null ? '' : String(id[k]).trim()))
      .filter((v) => v && !v.startsWith('_'))
      .join(' / ');
  const items = IPO_IDENT_ROWS.map(([keys, cap]) => [cap, val(keys)]).filter(
    ([, v]) => v
  );
  if (!items.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'quick-detail';
  wrap.innerHTML = items
    .map(
      ([cap, v]) =>
        `<div class="quick-detail-row"><span class="quick-detail-code">${esc(cap)}</span>` +
        `<span class="quick-detail-name mono">${esc(v)}</span></div>`
    )
    .join('');
  row.insertAdjacentElement('afterend', wrap);
}

/**
 * Relabel the row with the app's name for the variant once it loads.
 * @param {IpoProtocolModule} m
 * @param {HTMLElement} row
 * @param {object|null} f - the row's clear record
 * @returns {void}
 */
function ipoProtocolBetterLabel(m, row, f) {
  if (typeof variantLabel !== 'function') return;
  variantLabel(m.sgbd)
    .then((name) => {
      if (name && row.isConnected) {
        m.label = name;
        if (f) f.ecu.label = name;
        setRowLabel(row, name, `${m.sgbd} via ${m.via}`);
      }
    })
    .catch(() => {});
}

/**
 * Each fault detail row opens the Fault Lookup on that code.
 * @param {HTMLElement|null} detailEl - the rows appendFaultDetailRows added
 * @param {IpoProtocolModule} m
 * @returns {void}
 */
function ipoProtocolLinkLookup(detailEl, m) {
  if (!detailEl || typeof setDtcParam !== 'function') return;
  const rows = detailEl.querySelectorAll('.quick-detail-row');
  rows.forEach((row, i) => {
    const c = m.codes[i];
    if (!c) return;
    const ff = faultFields(c, m.sgbd);
    row.classList.add('ipo-protocol-link');
    row.title = 'Open in Fault Lookup';
    row.onclick = () => {
      setDtcParam(hexText(c.F_HEX_CODE) || ff.code, m.sgbd, ff.name);
      if (typeof showLookup === 'function') showLookup();
    };
  });
}

/**
 * Print sections for a protocol: fault tables, silent modules, then INPA's text.
 * @param {object} view - the program's view ({lines, report})
 * @returns {object[]} print sections
 */
function ipoProtocolPrintSections(view) {
  const rep = view.report;
  const sections = [];
  const text = {
    html: `<pre class="pr-screen">${esc((view.lines || []).join('\n'))}</pre>`,
  };
  if (rep.kind === 'ident') return ipoProtocolIdentPrint(rep, text);
  if (
    typeof faultColumns !== 'function' ||
    typeof printFaultTable !== 'function'
  )
    return [text];
  const withFaults = rep.modules.filter((m) => m.codes.length);
  const columns = faultColumns();
  if (!withFaults.length) {
    sections.push(
      printHtml(
        `<p class="pr-p">No stored faults. ${rep.modules.length} module` +
          `${rep.modules.length === 1 ? '' : 's'} read, ${rep.silent.length} did not answer.</p>`
      )
    );
  }
  for (const m of withFaults) {
    sections.push(
      printHeading(
        `${ipoText(m.label)}  ·  ${m.sgbd}  ·  ` +
          `${m.codes.length} fault${m.codes.length === 1 ? '' : 's'}`
      )
    );
    sections.push({
      html: printFaultTable(
        { ecu: { sgbd: m.sgbd, label: ipoText(m.label) }, codes: m.codes },
        columns
      ),
    });
  }
  if (rep.silent.length) {
    sections.push(
      printHtml(
        `<p class="pr-p">No response: ${esc(
          rep.silent.map((s) => ipoText(s.label)).join(', ')
        )}</p>`
      )
    );
  }
  sections.push(printHeading("INPA's protocol"));
  sections.push(text);
  return sections;
}

/**
 * Print sections for an identification read.
 * @param {IpoProtocolReport} rep
 * @param {object} text - the section with INPA's text
 * @returns {object[]} print sections
 */
function ipoProtocolIdentPrint(rep, text) {
  if (typeof printTable !== 'function') return [text];
  const sections = [];
  const t = printTable(
    ['Module', 'SGBD', 'Part no.', 'HW', 'SW', 'Build wk/yr'],
    rep.modules.map((m) => {
      const id = m.ident || {};
      const v = (k) => (id[k] == null ? '—' : String(id[k]));
      return [
        ipoText(m.label),
        m.sgbd,
        v('ID_BMW_NR'),
        v('ID_HW_NR'),
        v('ID_SW_NR'),
        `${v('ID_DATUM_KW')}/${v('ID_DATUM_JAHR')}`,
      ];
    }),
    ['', 'pr-code2', 'pr-code2', '', '', '']
  );
  t.avoidBreak = false;
  sections.push(
    printHeading(
      `${rep.modules.length} module${rep.modules.length === 1 ? '' : 's'} answered`
    ),
    t
  );
  if (rep.silent.length)
    sections.push(
      printHtml(
        `<p class="pr-p">No response: ${esc(
          rep.silent.map((s) => ipoText(s.label)).join(', ')
        )}</p>`
      )
    );
  sections.push(printHeading("INPA's protocol"), text);
  return sections;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipoProtocolReport,
    ipoProtocolNames,
    ipoProtocolFaultNr,
    ipoProtocolPrintSections,
  };
}
