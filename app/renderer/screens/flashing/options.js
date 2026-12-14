// Flashing/Tuning: the Custom Options view, with the EWS delete and
// remove auto upshift options. Other options have their own files.
/* exported fbOptionsHtml, fbOptionsWire, fbOptionsShowFor, fbOptionsRefreshSummary, fbOptionsEwsBlockedReason, fbOptionsRefreshEwsGate, fbOptionsRefreshUpshiftGate */

/** @returns {string} The Custom Options markup. */
function fbOptionsHtml() {
  return `
    <div class="fb-row">
      <button class="btn" id="fb-opt-back">&#x2039;&nbsp; Back</button>
      <span class="fb-h1">Custom Options</span>
    </div>

    <div class="fb-section" id="fb-opt-ews-section">
      <div class="fb-code">PROGRAM FLASH</div>
      <div class="fb-row">
        <label class="fb-check"><input type="checkbox" id="fb-opt-ews" disabled> EWS Delete</label>
      </div>
      <div class="fb-faint" id="fb-opt-ews-reason"></div>
    </div>

    <div class="fb-section" id="fb-opt-livetune-section" hidden>
      ${fbLtInstallHtml()}
    </div>

    ${fbProtectHtml()}

    ${fbMsHtml()}

    <div class="fb-section" id="fb-opt-upshift-section" hidden>
      <div class="fb-code">REMOVE AUTO UPSHIFT</div>
      <div class="fb-dim">Raises every upshift point out of reach, so the gearbox holds whichever gear is selected and never changes up on its own. The engine runs to the limiter instead of shifting, and the car will not move off again until you shift by hand. Applied to the loaded calibration before it is written; the file on disk is not changed.</div>
      <label class="fb-check"><input type="checkbox" id="fb-opt-upshift" disabled> Remove auto upshift</label>
      <div class="fb-dim" id="fb-opt-upshift-reason"></div>
    </div>`;
}

function fbOptionsWire() {
  fbEls['opt-back'].onclick = () => fbShowOptions(false);
  fbEls['opt-ews'].onchange = () => fbOptionsEwsChanged();
  fbEls['opt-upshift'].onchange = () => fbOptionsUpshiftChanged();
  fbProtectWire();
  fbMsWire();
}

/**
 * Shows only the given module's sections.
 * @param {string} module - 'dme' or 'tcu'.
 */
function fbOptionsShowFor(module) {
  const tcu = module === 'tcu';
  const ms45 = module === 'dme';
  fbEls['opt-ews-section'].hidden = tcu;
  fbEls['opt-revcut-section'].hidden = !ms45 || !fbProtectTesting();
  fbEls['opt-protect-section'].hidden = !ms45 || !fbProtectTesting();
  fbEls['opt-ms-section'].hidden = !ms45;
  fbEls['opt-upshift-section'].hidden = !tcu;
  fbEls['opt-livetune-section'].hidden = !ms45;
  if (tcu) fbOptionsRefreshUpshiftGate();
  else if (!ms45) fbOptionsRefreshEwsGate();
  else {
    fbOptionsRefreshEwsGate();
    fbLtInstallRefresh();
  }
  fbMsInputsChanged();
}

/** The line under the Custom Options button listing what is on. */
function fbOptionsRefreshSummary() {
  if (!fbEls['custom-summary']) return;
  if (fbState.module === 'tcu') {
    fbEls['custom-summary'].textContent = fbState.tcu.noUpshift
      ? 'On: no auto upshift'
      : '';
    return;
  }
  if (fbState.module === 'ms43') {
    fbEls['custom-summary'].textContent =
      fbState.ms43 && fbState.ms43.ews ? 'On: EWS delete' : '';
    return;
  }
  const active = [];
  const d = fbState.dme;
  if (d && d.ews) active.push('EWS delete');
  const protect = d && fbDmeProtectPlanned();
  if (protect && protect.sparkCut) active.push('spark cut');
  if (
    protect &&
    (protect.oilC != null ||
      protect.coolantC != null ||
      protect.coldWarmC != null)
  )
    active.push('engine protection');
  if (d && d.mpc && mapSwitch.isAlreadyPatched(d.mpc))
    active.push('map switch');
  fbEls['custom-summary'].textContent = active.length
    ? `On: ${active.join(', ')}`
    : '';
}

// ---- EWS delete ----
/** @returns {Object} The state the EWS delete option belongs to: the MS43's or the MS45's. */
function fbOptionsEwsOwner() {
  return fbState.module === 'ms43' ? fbState.ms43 : fbState.dme;
}

/** Why EWS delete is unavailable, or null. */
function fbOptionsEwsBlockedReason() {
  if (fbState.module === 'ms43') return fbMs43EwsBlocked();
  const d = fbState.dme;
  if (!d) return 'Identify the DME first.';
  const id = d.ident;
  if (!fbDevUi() || d.identified) {
    if (!id.hwRef) return 'Identify the DME first.';
    if (!fbDmeIsMs451())
      return `EWS delete is MS45.1 only; this DME reports ${id.hwRef}.`;
    if (!id.progRef)
      return 'The DME did not report a program version. EWS delete stays off.';
    if (!id.progRef.includes(ewsDelete.SUPPORTED_PROGRAM_VERSION)) {
      return `EWS delete is only verified for program ${ewsDelete.SUPPORTED_PROGRAM_VERSION}; this DME reports ${id.progRef}.`;
    }
  }
  if (!d.fullBin)
    return 'EWS delete patches the program area, so it needs Full Binary mode.';
  if (d.exchangeKind === '0PA' && !d.exchangeTuneLoaded)
    return 'EWS delete also edits the tune: load the .0DA as well.';
  // Files are checked once loaded.
  if (!d.flash) return null;
  if (ewsDelete.isAlreadyPatched(d.flash)) return null;
  const version = ewsDelete.readProgramVersion(d.flash);
  if (version !== ewsDelete.SUPPORTED_PROGRAM_VERSION) {
    return `EWS delete is only verified for program ${ewsDelete.SUPPORTED_PROGRAM_VERSION}; the loaded program reports ${version || 'an unreadable version'}.`;
  }
  if (!ewsDelete.isApplicable(d.flash)) {
    return 'The loaded program’s immobilizer bytes are neither stock nor deleted: it may be modified some other way.';
  }
  return null;
}

function fbOptionsRefreshEwsGate() {
  if (!fbEls['opt-ews']) return;
  const blocked = fbOptionsEwsBlockedReason();
  const d = fbOptionsEwsOwner();
  fbEls['opt-ews'].disabled = !!blocked;
  if (blocked) {
    if (d) d.ews = false;
    fbEls['opt-ews'].checked = false;
  } else {
    fbEls['opt-ews'].checked = !!(d && d.ews);
  }
  fbEls['opt-ews-reason'].textContent = blocked || '';
  fbOptionsRefreshProtectGate();
  fbOptionsRefreshSummary();
  fbRefreshCustomOptionsGate();
}

async function fbOptionsEwsChanged() {
  const d = fbOptionsEwsOwner();
  if (!fbEls['opt-ews'].checked) {
    d.ews = false;
    fbOptionsRefreshSummary();
    return;
  }
  const blocked = fbOptionsEwsBlockedReason();
  if (blocked) {
    fbEls['opt-ews'].checked = false;
    fbEls['opt-ews'].disabled = true;
    d.ews = false;
    await fbMessage(blocked, 'EWS Delete');
    return;
  }
  if (
    !(await fbConfirm(
      'EWS delete disables the immobilizer check.\n\nThe car will start without the EWS handshake. Only do this on a car you own.\n\nContinue?',
      'EWS Delete'
    ))
  ) {
    fbEls['opt-ews'].checked = false;
    d.ews = false;
    fbOptionsRefreshSummary();
    return;
  }
  d.ews = true;
  fbOptionsRefreshSummary();
  fbSetStatus('EWS delete will be applied to the program before flashing.');
}

// ---- remove auto upshift ----
function fbOptionsRefreshUpshiftGate() {
  if (!fbEls['opt-upshift']) return;
  const blocked = fbTcuNoUpshiftBlockedReason();
  fbEls['opt-upshift'].disabled = !!blocked;
  if (blocked) fbState.tcu.noUpshift = false;
  // A calibration that already has the patch shows the box ticked but locked.
  const t = fbState.tcu;
  fbEls['opt-upshift'].checked =
    !!t.noUpshift || (!!t.cal && gs20NoUpshift.isApplied(t.cal));
  fbEls['opt-upshift-reason'].textContent = blocked || '';
  fbOptionsRefreshSummary();
}

async function fbOptionsUpshiftChanged() {
  const t = fbState.tcu;
  if (!fbEls['opt-upshift'].checked) {
    t.noUpshift = false;
    fbOptionsRefreshSummary();
    return;
  }
  const blocked = fbTcuNoUpshiftBlockedReason();
  if (blocked) {
    fbEls['opt-upshift'].checked = false;
    fbEls['opt-upshift'].disabled = true;
    await fbMessage(blocked, 'Remove auto upshift');
    return;
  }
  if (
    !(await fbConfirm(
      'The gearbox will hold the selected gear and never upshift on its own. The engine runs to the limiter instead of shifting.\n\nApply it to the loaded calibration?',
      'Remove auto upshift'
    ))
  ) {
    fbEls['opt-upshift'].checked = false;
    t.noUpshift = false;
  } else {
    t.noUpshift = true;
  }
  fbOptionsRefreshSummary();
}
