/**
 * @file Background engine/gearbox fault scan on chassis open, and the corner
 * popup it raises for stored faults. Reads only.
 */

/* exported stateSgbd, setStateSgbd, autoScan, dismissAttention */

/**
 * A module the background scan found faults on.
 * @typedef {object} AutoScanFinding
 * @property {string} label
 * @property {string} sgbd - SGBD the faults were read from
 * @property {string} code - INPA code, else the SGBD
 * @property {string} group
 * @property {string} section
 * @property {string} chassis
 * @property {FaultEntry[]} faults
 */

/**
 * Engine SGBD for the battery/ignition read; null lets the server pick.
 * @type {string|null}
 */
let stateSgbd = null;

/** Sections the background scan covers. */
const AUTOSCAN_SECTIONS = new Set(['ROOT_MOTOR', 'ROOT_GETRIEBE']);

/**
 * Point the status poll at this chassis's DME (first ROOT_MOTOR ecu).
 * @param {ChassisConfig|null} [ch] - null to clear
 * @returns {void}
 */
function setStateSgbd(ch = null) {
  const sec = ch && (ch.sections || []).find((s) => s.key === 'ROOT_MOTOR');
  stateSgbd = (sec && sec.ecus && sec.ecus[0] && sec.ecus[0].sgbd) || null;
}

/** The once-per-session scan has run. */
let _autoScanRan = false;
let _autoScanning = false;

/**
 * One target per group in the scanned sections, with the section's full ecu
 * list (a variant's row may carry no group).
 * @param {ChassisConfig} ch
 * @returns {{ group: string, section: string, secEcus: ConfigEcu[], ecus: ConfigEcu[] }[]}
 */
function autoScanTargets(ch) {
  const targets = [];
  const byGroup = new Map();
  for (const sec of ch.sections) {
    if (!AUTOSCAN_SECTIONS.has(sec.key)) continue;
    for (const e of sec.ecus || []) {
      if (!e.group) continue;
      const g = String(e.group).toLowerCase();
      let t = byGroup.get(g);
      if (!t) {
        t = { group: g, section: sec.name, secEcus: sec.ecus, ecus: [] };
        byGroup.set(g, t);
        targets.push(t);
      }
      t.ecus.push(e);
    }
  }
  return targets;
}

/**
 * Scan engine and gearbox faults once per session; show a popup if any.
 * Reads only.
 * @param {string} chassisId
 * @param {ChassisConfig|null|undefined} ch
 * @returns {Promise<void>}
 */
async function autoScan(chassisId, ch) {
  if (Settings.get('autoScan', 'off') !== 'on') return; // opt-in
  if (_autoScanRan || _autoScanning) return;
  if (!ch || !Array.isArray(ch.sections)) return;

  const targets = autoScanTargets(ch);
  if (!targets.length) return;

  _autoScanning = true;
  loadFaultDb(); // warm fault names for the popup
  try {
    const findings = [];
    let anyResponse = false;
    for (const t of targets) {
      let faults = null,
        sgbd,
        ecu;
      // A runnable group names the variant; else try each configured one.
      if (await groupRunnable(t.group)) {
        let via = null;
        try {
          via = await webResolveVariant(t.group);
        } catch {
          via = null;
        }
        if (!via) continue; // absent
        anyResponse = true;
        try {
          faults = await readFaults(via);
        } catch {
          continue; // not readable in this build
        }
        sgbd = via;
        ecu = rowForVariant({ ecus: t.secEcus }, via) || t.ecus[0];
      } else {
        for (const e of t.ecus) {
          try {
            faults = await readFaults(e.sgbd);
          } catch {
            continue; // not this variant
          }
          anyResponse = true;
          sgbd = e.sgbd;
          ecu = e;
          break;
        }
        if (!faults) continue; // absent
      }
      if (!faults.length) continue;
      await fillFaultDetail(sgbd, faults); // on the resolved SGBD
      findings.push({
        label: ecu.label,
        sgbd,
        code: ecu.code || sgbd,
        group: t.group,
        section: t.section,
        chassis: chassisId,
        faults,
      });
    }
    if (anyResponse) _autoScanRan = true; // a late connect rescans
    if (findings.length) {
      await loadFaultDb();
      showAttentionPopup(findings);
    }
  } finally {
    _autoScanning = false;
  }
}

/**
 * Teardown of the showing popup; navigation calls it.
 * @type {(() => void)|null}
 */
let _attDismiss = null;

/**
 * Remove the attention popup, if any.
 * @returns {void}
 */
function dismissAttention() {
  if (_attDismiss) _attDismiss();
}

/**
 * One finding's block in the popup.
 * @param {AutoScanFinding} g
 * @returns {string} HTML
 */
function attentionBlock(g) {
  const faults = g.faults
    .map((c) => {
      const pstr = c.F_PCODE_STRING || c.F_PCODE7_STRING || '';
      const { name, present } = faultFields(c, g.sgbd);
      return `<div class="att-fault${present ? ' present' : ''}">
          <div class="att-name">${esc(name)}${present ? '<span class="att-badge">PRESENT</span>' : ''}</div>
          <div class="att-meta">${esc(`${phraseText(c.F_SYMPTOM_TEXT) || ''}${pstr ? ` · ${pstr}` : ''}${c.F_HFK || c.F_LZ ? ` · seen ${c.F_HFK || c.F_LZ}×` : ''}`)}</div>
        </div>`;
    })
    .join('');
  return `
    <div class="att-group">
      <div class="att-ecu">${esc(g.label)} · ${g.faults.length} fault${g.faults.length === 1 ? '' : 's'}</div>
      ${faults}
    </div>`;
}

/**
 * Show a corner badge for stored faults that expands to the list.
 * @param {AutoScanFinding[]} findings
 * @returns {void}
 */
function showAttentionPopup(findings) {
  document.getElementById('att-badge')?.remove();
  document.getElementById('att-panel')?.remove();
  const total = findings.reduce((n, f) => n + f.faults.length, 0);

  const badge = document.createElement('button');
  badge.id = 'att-badge';
  badge.className = 'att-corner';
  badge.title = `${total} stored fault${total === 1 ? '' : 's'} - click for detail`;
  badge.innerHTML = `<span class="att-tri">▲</span><span class="att-count">${total}</span>`;
  document.body.appendChild(badge);
  requestAnimationFrame(() => badge.classList.add('show'));

  const panel = document.createElement('div');
  panel.id = 'att-panel';
  panel.className = 'att-panel';
  panel.innerHTML = `
    <div class="att-panel-head">
      <span>⚠︎ ${total} stored fault${total === 1 ? '' : 's'}</span>
      <button class="att-x" title="Dismiss">✕</button>
    </div>
    <div class="att-body">${findings.map(attentionBlock).join('')}</div>
    <div class="att-panel-foot"><button class="btn primary att-open">Open faults</button></div>`;
  document.body.appendChild(panel);

  let open = false;
  const setOpen = (v) => {
    open = v;
    panel.classList.toggle('show', v);
    badge.classList.toggle('expanded', v);
  };
  const onDocClick = (e) => {
    if (
      open &&
      !panel.contains(e.target) &&
      e.target !== badge &&
      !badge.contains(e.target)
    )
      setOpen(false);
  };
  const dismiss = () => {
    document.removeEventListener('click', onDocClick);
    badge.remove();
    panel.remove();
    if (_attDismiss === dismiss) _attDismiss = null;
  };
  _attDismiss = dismiss;
  badge.onclick = () => setOpen(!open);
  panel.querySelector('.att-x').onclick = (e) => {
    e.stopPropagation();
    dismiss();
  };
  panel.querySelector('.att-open').onclick = () => {
    const g = findings[0];
    dismiss();
    // The group lets the module re-resolve its variant.
    showEcu(g.chassis, g.section, {
      sgbd: g.sgbd,
      code: g.code,
      label: g.label,
      group: g.group,
    });
  };
  document.addEventListener('click', onDocClick);
}
