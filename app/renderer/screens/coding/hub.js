/**
 * @file The Coding hub: a Features tab (curated toggles) and an Expert tab
 * (every codeable module). Reads the whole car first.
 */

/**
 * Does this chassis have anything to code?
 * @param {string} chassisId
 * @returns {Promise<boolean>}
 */
async function chassisHasCoding(chassisId) {
  return (await ncsSlots(chassisId)).length > 0;
}

/**
 * The "Connect a cable to code" empty state.
 * @param {() => void} back
 * @returns {void}
 */
function codingNeedsCable(back) {
  const need = document.createElement('div');
  need.className = 'empty';
  need.innerHTML =
    `<div class="empty-big" style="color:var(--amber)">Connect a cable to code</div>` +
    `<div>Coding shows what the car is set to now, and stages changes ` +
    `against it. With nothing connected there is nothing to read.</div>` +
    `<div style="font-size:12px;color:var(--ink-faint);max-width:48ch">` +
    `Showing defaults here would look like the car’s own settings. ` +
    `Connect the cable and open Coding again.</div>`;
  view.appendChild(need);
  setActions([
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: back,
    },
  ]);
  sbLeft.textContent = 'coding needs a cable';
}

/**
 * Loading shell shown while the car identifies itself.
 * @param {string} title
 * @param {string} [sub] - line under the bar
 * @returns {string} HTML
 */
function codingScanShell(title, sub) {
  return (
    `<div class="coding-scan">` +
    `<div class="coding-scan-title">${esc(title)}</div>` +
    `<div class="coding-scan-bar coding-scan-indef"><span></span></div>` +
    `<div class="coding-scan-mod mono">${esc(sub || '')}</div></div>`
  );
}

/**
 * The Coding hub screen.
 * @param {string} chassisId
 * @param {'features'|'expert'} [initialTab]
 * @returns {Promise<void>}
 */
async function showCodingHub(chassisId, initialTab) {
  // stop painting if the user leaves during the read
  const myToken = () => showCodingHub(chassisId, initialTab);
  lastScreen = myToken;
  const alive = () => lastScreen === myToken;
  const back = () =>
    typeof backToModules === 'function'
      ? backToModules(chassisId)
      : typeof showSections === 'function'
        ? showSections(chassisId)
        : showChassis();
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: dispChassis(chassisId), fn: back },
    { label: 'Coding' },
  ]);
  const _mine = screenOwner();
  sbLeft.textContent = `${dispChassis(chassisId)} · coding`;

  const curated = typeof hasCurated === 'function' && hasCurated(chassisId);
  let tab = initialTab || (curated ? 'features' : 'expert');

  view.innerHTML = head(
    'Coding',
    dispChassis(chassisId),
    'Change how the car is configured. Nothing is sent — changes are staged ' +
      'for review.'
  );

  // nothing is drawn without a cable and a read
  {
    let port = null;
    try {
      ({ port } = await api('/api/port'));
    } catch {
      /* treated as none */
    }
    if (!port) {
      codingNeedsCable(back);
      return;
    }
  }

  // one loading area for the whole read
  const loadHost = document.createElement('div');
  if (!_mine()) return;
  view.appendChild(loadHost);
  loadHost.innerHTML = codingScanShell(
    'Reading the car…',
    'identifying equipment…'
  );
  if (!_mine()) return;
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: back },
  ]);

  // equipment first: it decides which module fills each slot
  const saCodes = await readVehicleSaCodes(chassisId);
  if (!alive()) return; // backed out during identify

  let scan = await scanCoding(chassisId, loadHost, saCodes);
  if (!alive()) {
    loadHost.remove();
    return;
  } // backed out mid-scan
  loadHost.remove();

  const tabs = document.createElement('div');
  tabs.className = 'coding-tabs';
  tabs.innerHTML =
    (curated
      ? `<button class="coding-tab" data-tab="features">Features</button>`
      : '') + `<button class="coding-tab" data-tab="expert">Expert</button>`;
  if (!_mine()) return;
  view.appendChild(tabs);
  const panel = document.createElement('div');
  panel.className = 'coding-panel';
  if (!_mine()) return;
  view.appendChild(panel);

  // re-read the whole car and redraw the active tab
  const reScan = async () => {
    const host = document.createElement('div');
    panel.replaceWith(host);
    host.id = 'coding-panel';
    host.className = 'coding-panel';
    scan = await scanCoding(chassisId, host, saCodes);
    if (!alive()) {
      host.remove();
      return;
    }
    host.replaceWith(panel);
    panel.innerHTML = '';
    select(tab);
  };

  const select = (t) => {
    tab = t;
    tabs
      .querySelectorAll('.coding-tab')
      .forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
    if (t === 'features' && typeof showCuratedCoding === 'function') {
      showCuratedCoding(chassisId, panel, back, scan, reScan);
    } else {
      showExpertCoding(chassisId, panel, back, scan, reScan);
    }
  };
  tabs
    .querySelectorAll('.coding-tab')
    .forEach((b) => (b.onclick = () => select(b.dataset.tab)));
  select(tab);
}

/** Below this width the Expert tab drills down instead of nesting. */
const CODING_MOBILE_QUERY = '(max-width: 760px)';

/**
 * Expert tab: nested tree on desktop, drill-down list on mobile.
 * @param {string} chassisId
 * @param {HTMLElement} cont
 * @param {() => void} back
 * @param {ScanCache|null} scan
 * @param {(() => Promise<void>)|null} reScan - the hub's re-read
 * @returns {Promise<void>}
 */
async function showExpertCoding(chassisId, cont, back, scan, reScan) {
  const mobile =
    window.matchMedia && window.matchMedia(CODING_MOBILE_QUERY).matches;
  // the scan's own list, so both agree on each slot's variant
  const all = (scan && scan.mods) || [];
  if (!all.length) {
    cont.innerHTML = errorBlock('No codeable modules on this chassis.');
    return;
  }
  // only modules that answered
  const mods = codingPresent(all, scan);
  if (!mods.length) {
    cont.innerHTML = errorBlock(
      'No module answered a coding read. Check the cable and ignition ' +
        '(engine off, key on), then re-read.'
    );
    return;
  }
  if (mobile) expertModuleList(chassisId, mods, cont, back, scan, reScan);
  else expertTree(chassisId, mods, cont, back, scan, reScan);
}

if (typeof window !== 'undefined') {
  window.showCodingHub = showCodingHub;
  window.chassisHasCoding = chassisHasCoding;
}
