/**
 * @file The Fault codes rail page: reads, lists and clears the chosen
 * module's fault memory, with an optional live scan and CSV export.
 */
/* exported fbFaultsPageHtml, fbFaultsWire, fbFaultsShow, fbFaultsLeave, fbFaultsPaint, fbFaultsReset, fbFaultsClearAfterFlash, fbFaultsClearAfterFlashWanted */

const FB_FAULTS_DME_SGBD = 'ms450ds0';
/** Pause between live scan reads. */
const FB_FAULTS_SCAN_MS = 4000;

/** The page's state. */
const fbFaults = {
  /** The SGBD the rows were read from. */
  sgbd: '',
  /** @type {Array<{code:string, pcode:string, name:string, present:boolean, ftype:string, count:string|number, km:string, warn:string, env:Array<[string,string]>}>} */
  rows: [],
  /** @type {?Date} */
  readAt: null,
  reading: false,
  scan: false,
  /** @type {?ReturnType<typeof setTimeout>} */
  timer: null,
  error: '',
  /** The transmission SGBD that last answered a clear after a flash. */
  tcuSgbd: '',
};

/** @returns {string} The page's markup. */
function fbFaultsPageHtml() {
  return `
      <div class="fb-page" id="fb-page-faults" hidden>
        <div class="fb-section">
          <div class="fb-code">FAULT MEMORY</div>
          <div class="fb-row">
            <button class="btn primary" id="fb-dtc-read" disabled>Read Faults</button>
            <button class="btn" id="fb-dtc-csv" disabled>Save CSV</button>
            <button class="btn danger" id="fb-dtc-clear" disabled>Clear Faults</button>
            <span class="fb-faults-status" id="fb-dtc-status"></span>
          </div>
          <div class="fb-faults-opts">
            <label class="fb-check" title="Read each fault's freeze frame as well: P-code, mileage, the values at code entry"><input type="checkbox" id="fb-dtc-detail"> Freeze frames</label>
            <label class="fb-check" title="Read the fault memory again every few seconds while this page is open"><input type="checkbox" id="fb-dtc-scan" disabled> Live scan</label>
          </div>
        </div>
        <div class="fb-table-wrap">
          <div class="fb-dtc-list" id="fb-dtc-list"></div>
        </div>
      </div>`;
}

function fbFaultsWire() {
  fbEls['dtc-read'].onclick = () => fbFaultsRead();
  fbEls['dtc-clear'].onclick = () => fbFaultsClear();
  fbEls['dtc-csv'].onclick = () => fbFaultsSaveCsv();
  fbEls['dtc-detail'].checked = fbFaultsDetailWanted();
  fbEls['dtc-detail'].onchange = () =>
    Settings.set('flashFaultDetail', fbEls['dtc-detail'].checked);
  fbEls['dtc-scan'].checked = fbFaults.scan;
  fbEls['dtc-scan'].onchange = () => {
    fbFaults.scan = fbEls['dtc-scan'].checked;
    fbFaultsSchedule();
  };
  fbFaultsPaint();
}

/** Whether a read also fetches each fault's freeze frame. */
function fbFaultsDetailWanted() {
  return Settings.get('flashFaultDetail', false) === true;
}

/**
 * The chosen module's SGBD.
 * @returns {string} The SGBD, or '' when there is none to read.
 */
function fbFaultsSgbd() {
  if (fbState.module === 'dme') return FB_FAULTS_DME_SGBD;
  if (fbState.module === 'tcu') return (fbState.tcu && fbState.tcu.sgbd) || '';
  if (fbState.module === 'ms43')
    return fbState.ms43 && fbState.ms43.identified ? FB_MS43_SGBD : '';
  if (fbState.module === 'ms42')
    return fbState.ms42 && fbState.ms42.identified && !fbMs42Held()
      ? FB_MS42_SGBD
      : '';
  return '';
}

function fbFaultsModuleName() {
  return fbState.module === 'tcu' ? 'TCU' : 'DME';
}

/**
 * The job runner, the owner's on a shared car.
 * @returns {(sgbd: string, job: string, arg: string) => Promise<{sets?: object[]}>}
 */
function fbFaultsRunner() {
  return typeof webRunJobAnywhere === 'function'
    ? webRunJobAnywhere
    : webRunJob;
}

/** Whether a read can start now. */
function fbFaultsMayRead() {
  return (
    !!fbFaultsSgbd() &&
    !fbFaults.reading &&
    !fbState.running &&
    fbState.page === 'faults'
  );
}

function fbFaultsShow() {
  fbFaultsPaint();
  fbFaultsSchedule();
}

/** Pauses the live scan. */
function fbFaultsLeave() {
  clearTimeout(fbFaults.timer);
  fbFaults.timer = null;
}

/**
 * Clears the listed rows.
 * @returns {void}
 */
function fbFaultsReset() {
  fbFaults.sgbd = '';
  fbFaults.rows = [];
  fbFaults.readAt = null;
  fbFaults.error = '';
  fbFaultsPaint();
}

/** Queues the next live scan read. */
function fbFaultsSchedule() {
  clearTimeout(fbFaults.timer);
  fbFaults.timer = null;
  if (!fbFaults.scan || fbState.page !== 'faults') return;
  fbFaults.timer = setTimeout(async () => {
    if (!document.hidden && fbFaultsMayRead()) await fbFaultsRead(true);
    fbFaultsSchedule();
  }, FB_FAULTS_SCAN_MS);
}

/**
 * One fault as a table row, with mileage and freeze frame when read.
 * @param {object} c - The job's fault entry.
 * @param {string} sgbd
 * @returns {object}
 */
function fbFaultsRow(c, sgbd) {
  const f = faultFields(c, sgbd);
  let km = '';
  for (const k of ['F_UW_KM', 'F_KM_STAND', 'F_KM']) {
    const v = c[k];
    if (v == null || String(v).trim() === '') continue;
    km = String(v).replace(/[^0-9]/g, '');
    if (km) break;
  }
  return {
    ...f,
    ftype: /^-*$/.test(f.ftype || '') ? '' : f.ftype,
    km,
    warn:
      typeof phraseText === 'function'
        ? phraseText(c.F_WARNUNG_TEXT || '')
        : '',
    env: typeof envPairs === 'function' ? envPairs(c) : [],
  };
}

/**
 * Merges each fault's detail read onto its entry.
 * @param {string} sgbd
 * @param {object[]} faults - Enriched in place.
 * @returns {Promise<void>}
 */
async function fbFaultsFillDetail(sgbd, faults) {
  const run = fbFaultsRunner();
  for (const f of faults) {
    if (f.F_ORT_NR == null) continue;
    try {
      const det = await run(sgbd, 'FS_LESEN_DETAIL', String(f.F_ORT_NR));
      const sets = det && det.sets ? det.sets : [];
      const dset =
        typeof matchDetail === 'function'
          ? matchDetail(sets, f.F_ORT_NR)
          : sets.find((s) => s && s.F_ORT_NR == f.F_ORT_NR) || null;
      if (dset) {
        const { F_HEX_CODE: _hex, F_ORT_TEXT: _ort, ...rich } = dset;
        Object.assign(f, rich);
      }
    } catch {
      /* keep the base entry */
    }
  }
}

/**
 * Reads the fault memory and lists it.
 * @param {boolean} [quiet] - A live scan read: no busy screen, nothing logged.
 * @returns {Promise<void>}
 */
async function fbFaultsRead(quiet = false) {
  if (fbFaults.reading || fbState.running) return;
  const sgbd = fbFaultsSgbd();
  if (!sgbd) return;
  // A timer cannot open the port picker; wait for the cable.
  if (quiet && !fbOnSharedCar() && !webBus.connected) return;
  if (!(await fbEnsureCable())) return;
  const shared = fbOnSharedCar();
  fbFaults.reading = true;
  fbFaults.error = '';
  if (quiet) fbState.running = true;
  else fbBusy(true);
  if (shared) webSetRemoteAction(fbRemoteAction('read-faults'));
  if (!quiet)
    fbSetStatus(`Reading the ${fbFaultsModuleName()}'s fault memory...`);
  fbFaultsPaint();
  try {
    if (typeof loadFaultDb === 'function') loadFaultDb();
    const arg =
      typeof faultReadArg === 'function' ? await faultReadArg(sgbd) : '';
    const base = await fbFaultsRunner()(sgbd, 'FS_LESEN', arg || '');
    const faults = dataSets(base.sets).filter(
      (c) => c.F_HEX_CODE || c.F_ORT_NR
    );
    if (fbFaultsDetailWanted()) await fbFaultsFillDetail(sgbd, faults);
    if (typeof loadFaultDb === 'function') await loadFaultDb();
    fbFaults.rows = faults.map((c) => fbFaultsRow(c, sgbd));
    fbFaults.sgbd = sgbd;
    fbFaults.readAt = new Date();
    if (!quiet) {
      for (const r of fbFaults.rows)
        fbLog(
          `  ${r.code}${r.pcode ? ` (${r.pcode})` : ''}  ${r.name || ''}  ·  ${r.present ? 'present' : 'stored'}${r.count ? ` · ${r.count}x` : ''}${r.km ? ` · ${r.km} km` : ''}`
        );
      const n = fbFaults.rows.length;
      fbSetStatus(
        n
          ? `${n} fault${n === 1 ? '' : 's'} stored in the ${fbFaultsModuleName()}`
          : `No faults stored in the ${fbFaultsModuleName()}`
      );
    }
  } catch (e) {
    fbFaults.error = fbDescribeError(e);
    if (!quiet) fbSetStatus(`Fault read failed: ${fbFaults.error}`);
  } finally {
    fbFaults.reading = false;
    if (shared) webSetRemoteAction(null);
    if (quiet) fbState.running = false;
    else fbBusy(false);
    fbFaultsPaint();
  }
}

/**
 * Clears the fault memory after asking, then reads it again.
 * @returns {Promise<void>}
 */
async function fbFaultsClear() {
  if (fbFaults.reading || fbState.running) return;
  const sgbd = fbFaultsSgbd();
  if (!sgbd) return;
  const name = fbFaultsModuleName();
  fbFaultsLeave();
  const ok =
    (await fbConfirm(
      `Clear the ${name}'s fault memory?\n\nEvery stored fault and its freeze frame is erased. Save the list first if you want a record.`,
      'Clear faults'
    )) && (await fbEnsureCable());
  if (!ok) {
    fbFaultsSchedule();
    return;
  }
  const shared = fbOnSharedCar();
  fbFaults.reading = true;
  fbFaults.error = '';
  fbBusy(true);
  if (shared) webSetRemoteAction(fbRemoteAction('clear-faults'));
  fbSetStatus(`Clearing the ${name}'s fault memory...`);
  fbFaultsPaint();
  try {
    const r = await fbFaultsRunner()(sgbd, 'FS_LOESCHEN', '');
    if (!fbFaultsJobOk(r)) throw new Error(`the ${name} refused`);
    fbSetStatus(`${name} fault memory cleared`);
  } catch (e) {
    fbFaults.error = `could not clear: ${fbDescribeError(e)}`;
    fbSetStatus(`Clear failed: ${fbDescribeError(e)}`);
  } finally {
    fbFaults.reading = false;
    if (shared) webSetRemoteAction(null);
    fbBusy(false);
    fbFaultsPaint();
  }
  if (!fbFaults.error) await fbFaultsRead();
  fbFaultsSchedule();
}

/**
 * The listed faults as CSV.
 * @returns {string}
 */
function fbFaultsCsv() {
  const cell = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const at = fbFaults.readAt ? fbFaults.readAt.toISOString() : '';
  const lines = [
    [
      'module',
      'code',
      'p_code',
      'fault',
      'status',
      'type',
      'count',
      'mileage_km',
      'freeze_frame',
      'read_at',
    ].join(','),
  ];
  for (const r of fbFaults.rows)
    lines.push(
      [
        fbFaults.sgbd,
        r.code,
        r.pcode,
        r.name,
        r.present ? 'present' : 'stored',
        r.ftype,
        r.count,
        r.km,
        r.env.map(([k, v]) => `${k}: ${v}`).join('; '),
        at,
      ]
        .map(cell)
        .join(',')
    );
  return lines.join('\n') + '\n';
}

function fbFaultsSaveCsv() {
  if (!fbFaults.readAt) return;
  const stamp = fbFaults.readAt.toISOString().replace(/[:.]/g, '-');
  fbSaveBytes(
    `${fbFaultsModuleName().toLowerCase()}-faults-${stamp}.csv`,
    fbFaultsCsv()
  );
}

/**
 * A fault's name without its leading code.
 * @param {{code: string, name: string}} r
 * @returns {string}
 */
function fbFaultsNameText(r) {
  const name = r.name || '';
  return r.code && name.startsWith(`${r.code} `)
    ? name.slice(r.code.length + 1)
    : name;
}

/**
 * A mileage with thousands separators.
 * @param {string} km
 * @returns {string}
 */
function fbFaultsKmText(km) {
  const n = Number(km);
  return Number.isFinite(n) ? n.toLocaleString('en-US') : km;
}

/**
 * One fault's table row, with its freeze frame on a line below.
 * @param {object} r - From fbFaultsRow.
 * @param {boolean} km - Whether there is a mileage column.
 * @returns {string}
 */
function fbFaultsRowHtml(r, km) {
  const cols = km ? 5 : 4;
  const warn = r.warn && !/^(no|keine) mil/i.test(r.warn) ? r.warn : '';
  const status = [r.present ? 'present' : 'stored', r.ftype, warn]
    .filter(Boolean)
    .join(' · ');
  const env = r.env.length
    ? `<tr class="fb-faults-env"><td colspan="${cols}">${r.env
        .map(
          ([k, v]) =>
            `<span class="fb-faults-kv"><span class="fb-faults-k">${esc(k)}</span> ${esc(v)}</span>`
        )
        .join('')}</td></tr>`
    : '';
  return (
    `<tr class="${r.present ? 'present' : ''}${env ? ' fb-faults-has-env' : ''}">` +
    `<td class="mono">${esc(r.code)}${r.pcode ? ` <span class="tn-faults-p">${esc(r.pcode)}</span>` : ''}</td>` +
    `<td>${esc(fbFaultsNameText(r))}</td>` +
    `<td>${esc(status)}</td>` +
    `<td class="mono">${esc(String(r.count || ''))}</td>` +
    (km
      ? `<td class="mono">${r.km ? esc(fbFaultsKmText(r.km)) : ''}</td>`
      : '') +
    '</tr>' +
    env
  );
}

/** Whether a finished flash clears the fault memories. */
function fbFaultsClearAfterFlashWanted() {
  return Settings.get('flashClearFaults', false) === true;
}

/**
 * Transmission SGBDs to try: the identified one, else every variant, last answering first.
 * @returns {string[]}
 */
function fbFaultsTcuCandidates() {
  const t = fbState.tcu;
  if (t && t.sgbd) return [t.sgbd];
  const all =
    typeof FB_TCU_VARIANTS !== 'undefined' ? FB_TCU_VARIANTS : ['gs20'];
  const known = fbFaults.tcuSgbd;
  return known ? [known, ...all.filter((v) => v !== known)] : all.slice();
}

/**
 * Whether a job succeeded: no JOB_STATUS, or OKAY.
 * @param {{sets?: object[]}} r
 * @returns {boolean}
 */
function fbFaultsJobOk(r) {
  for (const set of (r && r.sets) || [])
    if (set && set.JOB_STATUS != null)
      return String(set.JOB_STATUS).trim() === 'OKAY';
  return true;
}

/**
 * After a flash, if the setting asks, clears both modules' fault memories,
 * the written one first. A failed clear never fails the flash.
 * @param {'dme'|'tcu'} module - The module just written.
 * @returns {Promise<boolean>} True when at least one was cleared.
 */
async function fbFaultsClearAfterFlash(module) {
  if (!fbFaultsClearAfterFlashWanted()) return false;
  const note = (text) => {
    if (typeof flashLog !== 'undefined') flashLog.note(text);
  };
  const run = fbFaultsRunner();
  let cleared = false;
  const dme = async () => {
    try {
      if (fbFaultsJobOk(await run(FB_FAULTS_DME_SGBD, 'FS_LOESCHEN', ''))) {
        cleared = true;
        fbLog('DME fault memory cleared after the flash');
        note(`${FB_FAULTS_DME_SGBD} FS_LOESCHEN: DME fault memory cleared`);
      } else {
        fbLog('DME fault memory not cleared after the flash: the DME refused');
        note(`${FB_FAULTS_DME_SGBD} FS_LOESCHEN refused`);
      }
    } catch (e) {
      fbLog(
        `DME fault memory not cleared after the flash: ${fbDescribeError(e)}`
      );
      note(`DME fault clear failed: ${(e && e.message) || e}`);
    }
  };
  const tcu = async () => {
    let answered = '';
    for (const sgbd of fbFaultsTcuCandidates()) {
      try {
        if (fbFaultsJobOk(await run(sgbd, 'FS_LOESCHEN', ''))) {
          cleared = true;
          fbFaults.tcuSgbd = sgbd;
          fbLog(`TCU (${sgbd}) fault memory cleared after the flash`);
          note(`${sgbd} FS_LOESCHEN: TCU fault memory cleared`);
          return;
        }
        answered = `${sgbd} refused`;
      } catch (e) {
        /* try the next variant */
      }
    }
    const why = answered || 'no transmission answered';
    fbLog(`TCU fault memory not cleared after the flash: ${why}`);
    note(`TCU fault clear failed: ${why}`);
  };
  if (module === 'tcu') {
    await tcu();
    await dme();
  } else {
    await dme();
    await tcu();
  }
  fbFaultsReset();
  return cleared;
}

/** Redraws the page from its state. */
function fbFaultsPaint() {
  const e = fbEls;
  if (!e || !e['dtc-read']) return;
  const sgbd = fbFaultsSgbd();
  const busy = fbFaults.reading || fbState.running;
  e['dtc-read'].disabled = !sgbd || busy;
  e['dtc-clear'].disabled = !sgbd || busy;
  e['dtc-scan'].disabled = !sgbd;
  e['dtc-csv'].disabled = !fbFaults.readAt;
  const n = fbFaults.rows.length;
  const present = fbFaults.rows.filter((r) => r.present).length;
  e['dtc-status'].className =
    'fb-faults-status' + (fbFaults.error ? ' err' : '');
  e['dtc-status'].textContent = fbFaults.error
    ? fbFaults.error
    : fbFaults.reading
      ? 'reading...'
      : fbFaults.readAt
        ? `${n} fault${n === 1 ? '' : 's'}${present ? ` · ${present} present` : ''} · ${fbFaults.sgbd} · ${fbFaults.readAt.toLocaleTimeString()}`
        : !fbState.module
          ? 'Choose a control unit above.'
          : !sgbd
            ? `Identify the ${fbFaultsModuleName()} first.`
            : '';
  const list = e['dtc-list'];
  if (!fbFaults.readAt) {
    list.innerHTML = `<div class="tn-faults-empty">${fbFaults.reading ? 'Reading the fault memory...' : 'Not read yet.'}</div>`;
    return;
  }
  if (!n) {
    list.innerHTML = '<div class="tn-faults-empty">No faults stored.</div>';
    return;
  }
  const km = fbFaults.rows.some((r) => r.km);
  list.innerHTML =
    `<table class="tn-faults-table fb-faults-table"><thead><tr><th>Code</th><th>Fault</th><th>Status</th><th>Count</th>${km ? '<th>Mileage</th>' : ''}</tr></thead><tbody>` +
    fbFaults.rows.map((r) => fbFaultsRowHtml(r, km)).join('') +
    '</tbody></table>';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    fbFaults,
    fbFaultsCsv,
    fbFaultsRow,
    fbFaultsRowHtml,
    fbFaultsPaint,
    fbFaultsClearAfterFlash,
    fbFaultsRead,
    fbFaultsClear,
    fbFaultsSchedule,
  };
}
