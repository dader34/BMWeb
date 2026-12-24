/**
 * @file Screen parts shared by both whole-vehicle sweeps: the cable gate,
 * results panel, module rows, and clearing one module's faults.
 */

/* exported sweepNeedsCable, sweepScreen, sweepBar, addSweepRow, setRowLabel, setRowNoResponse, appendFaultDetailRows */

/**
 * A module with faults.
 * @typedef {object} FaultyModule
 * @property {{ sgbd: string, label: string, code?: string }} ecu - resolved
 * @property {HTMLElement} row
 * @property {FaultEntry[]} codes
 */

/**
 * @typedef {object} SweepScreen
 * @property {HTMLElement} out - results panel
 * @property {() => boolean} alive - true while this run owns the bus and its
 *   screen is showing
 * @property {() => void} leave - cancel and go back
 */

/**
 * Block the sweep with a notice when no cable is connected, or silently when
 * another screen opened meanwhile.
 * @param {string} id - chassis id
 * @param {string} title
 * @param {() => void} leave
 * @returns {Promise<boolean>} true when blocked
 */
async function sweepNeedsCable(id, title, leave) {
  const mine = screenOwner();
  let port = null;
  try {
    ({ port } = await api('/api/port'));
  } catch {
    /* treated as none */
  }
  if (!mine()) return true;
  if (port) return false;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: dispChassis(id), fn: leave },
    { label: title },
  ]);
  view.innerHTML = head('Whole vehicle', title, '');
  const need = document.createElement('div');
  need.className = 'empty';
  need.innerHTML =
    `<div class="empty-big" style="color:var(--amber)">Connect a cable to scan</div>` +
    `<div>A scan asks every module on the car to answer. With nothing ` +
    `connected there is nothing to ask, and reporting modules as present ` +
    `or absent would be a guess.</div>` +
    `<div style="font-size:12px;color:var(--ink-faint);max-width:48ch">` +
    `Connect the cable and start the scan again.</div>`;
  view.appendChild(need);
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: leave },
  ]);
  sbLeft.textContent = 'scanning needs a cable';
  return true;
}

/**
 * Claim a run and draw the empty sweep screen.
 * @param {string} id
 * @param {string} title
 * @param {string} subtitle
 * @returns {SweepScreen}
 */
function sweepScreen(id, title, subtitle) {
  const running = claimSweep();
  const leave = () => {
    cancelSweep();
    showSections(id);
  };
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: dispChassis(id), fn: leave },
    { label: title },
  ]);
  const mine = screenOwner();
  const alive = () => running() && mine();
  view.innerHTML = head('Whole vehicle', title, subtitle);
  const out = document.createElement('div');
  out.className = 'results-panel';
  view.appendChild(out);
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: leave },
  ]);
  return { out, alive, leave };
}

/**
 * Draw the headline bar and an empty row list.
 * @param {HTMLElement} out
 * @param {string} headText
 * @param {string} buttonsHtml
 * @returns {{ rows: HTMLElement, headEl: HTMLElement }}
 */
function sweepBar(out, headText, buttonsHtml) {
  out.innerHTML = `<div class="quick-sweep">
    <div class="quick-bar">
      <div class="quick-head">${headText}</div>
      <div class="quick-bar-btns">${buttonsHtml}</div>
    </div>
    <div class="quick-rows" id="quick-rows"></div></div>`;
  return {
    rows: out.querySelector('#quick-rows'),
    headEl: out.querySelector('.quick-head'),
  };
}

/**
 * Append a "scanning" row.
 * @param {HTMLElement} rows
 * @param {string} label
 * @returns {HTMLElement}
 */
function addSweepRow(rows, label) {
  const row = document.createElement('div');
  row.className = 'quick-row';
  row.innerHTML = `<span class="quick-ecu">${esc(label)}</span><span class="quick-status">scanning…</span>`;
  rows.appendChild(row);
  return row;
}

/**
 * Rename a row to the module that answered.
 * @param {HTMLElement} row
 * @param {string|null|undefined} label
 * @param {string|null} [note] - tooltip
 * @returns {void}
 */
function setRowLabel(row, label, note) {
  const el = row.querySelector('.quick-ecu');
  if (!el || !label) return;
  el.textContent = label;
  if (note) el.title = note;
}

/**
 * Mark a row as no response (absent, unbuilt, duplicate).
 * @param {HTMLElement} row
 * @param {string} text
 * @returns {void}
 */
function setRowNoResponse(row, text) {
  row.classList.add('noresp');
  row.querySelector('.quick-status').textContent = text;
}

/**
 * Bold "N faults".
 * @param {number} n
 * @returns {string}
 */
const faultCountHtml = (n) => `<b>${n} fault${n === 1 ? '' : 's'}</b>`;

/**
 * Show the fault count and a Clear button.
 * @param {FaultyModule} f
 * @returns {void}
 */
function setRowFaultStatus(f) {
  const st = f.row.querySelector('.quick-status');
  st.innerHTML =
    faultCountHtml(f.codes.length) +
    `<button class="quick-clear" title="Clear ${esc(f.ecu.label)}">Clear</button>`;
  st.querySelector('.quick-clear').onclick = () => clearModule(f);
}

/** "clear failed" note lifetime, ms. */
const CLEAR_FAIL_NOTE_MS = 4000;

/**
 * Confirm, clear a module's fault memory, then re-read to prove it.
 * @param {FaultyModule} f
 * @returns {Promise<void>}
 */
async function clearModule(f) {
  const n = f.codes.length;
  const ok = await confirmDialog({
    title: `Clear ${esc(f.ecu.label)} fault memory?`,
    body:
      `Erases ${n} stored fault${n === 1 ? '' : 's'} on ` +
      `<b>${esc(f.ecu.label)}</b> (<span class="mono">FS_LOESCHEN</span>). ` +
      `The memory is re-read afterwards; anything still present will ` +
      `show again.`,
    confirmLabel: 'Clear',
    danger: true,
  });
  if (!ok) return;
  const st = f.row.querySelector('.quick-status');
  st.innerHTML = '<span class="quick-clearing">clearing…</span>';
  try {
    const cleared = await api(`/api/ecu/${f.ecu.sgbd}/run/FS_LOESCHEN`, {
      method: 'POST',
    });
    const refused = jobRefusal(cleared);
    if (refused) throw new Error(`FS_LOESCHEN: ${refused}`);
    // trust the re-read, not the clear
    st.innerHTML = '<span class="quick-clearing">re-reading…</span>';
    let remaining = null;
    try {
      const codes = await readFaults(f.ecu.sgbd);
      remaining = codes.length;
      if (remaining) f.codes = codes;
    } catch {
      /* re-read failed */
    }
    if (remaining) {
      setRowFaultStatus(f);
      const back = document.createElement('span');
      back.className = 'quick-clear-fail';
      back.textContent = ' still present after clear';
      st.appendChild(back);
      return;
    }
    if (remaining === null) {
      // unconfirmed: the row keeps its faults
      setRowFaultStatus(f);
      const unsure = document.createElement('span');
      unsure.className = 'quick-clear-fail';
      unsure.textContent = ' clear sent · re-read failed';
      st.appendChild(unsure);
      return;
    }
    f.row.classList.remove('has-faults');
    f.row.classList.add('clean');
    st.innerHTML = '<span class="quick-cleared">cleared · re-read clean</span>';
    if (f.row.nextElementSibling?.classList.contains('quick-detail'))
      f.row.nextElementSibling.remove();
  } catch (e) {
    setRowFaultStatus(f);
    const fail = document.createElement('span');
    fail.className = 'quick-clear-fail';
    fail.textContent = ' clear failed';
    fail.title = e.message;
    st.appendChild(fail);
    setTimeout(() => fail.remove(), CLEAR_FAIL_NOTE_MS);
  }
}

/**
 * List a module's faults under its row.
 * @param {HTMLElement} row
 * @param {FaultEntry[]} codes
 * @param {string} sgbd
 * @returns {void}
 */
function appendFaultDetailRows(row, codes, sgbd) {
  const wrap = document.createElement('div');
  wrap.className = 'quick-detail';
  wrap.innerHTML = codes
    .map((c) => {
      const { code, name, present } = faultFields(c, sgbd);
      return `<div class="quick-detail-row${present ? ' present' : ''}">
      <span class="quick-detail-code">${esc(code)}</span>
      <span class="quick-detail-name">${esc(name)}</span>
      <span class="quick-detail-state">${present ? 'PRESENT' : 'stored'}</span>
    </div>`;
    })
    .join('');
  row.insertAdjacentElement('afterend', wrap);
}
