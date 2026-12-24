/**
 * @file Navigation: chassis select, INPA script picker, functional-jobs menu,
 * sections. Sweeps and reports live in screens/sweep/.
 */

/* exported backToModules, codingReady */

/**
 * One control module from the chassis config.
 * @typedef {Object} EcuRecord
 * @property {string} sgbd
 * @property {string} code - Designation (DME, KOMBI, ...).
 * @property {string} label
 * @property {string} [group] - Group SGBD, when grouped.
 */

/**
 * Whether Coding entries may be shown; the single gate callers use.
 * @returns {boolean}
 */
function codingReady() {
  return true;
}

/**
 * The vehicle picker (INPA vehicle-select or the modern card grid).
 * @returns {Promise<void>}
 */
async function showChassis() {
  cancelSweep();
  lastScreen = showChassis;
  setCrumbs([{ label: 'Vehicles' }]);
  const _mine = screenOwner();
  sbLeft.textContent = 'select chassis';
  const ids = await tryApi('/api/chassis', null, view);
  if (!ids || !_mine()) return;

  if (inpaMode()) {
    // Common chassis on F1-F8, the rest under F9. Keep COMMON at 8.
    const COMMON = ['E46', 'E39', 'E60', 'E65', 'E83', 'E85', 'E90', 'E70'];
    const main = COMMON.filter((id) => ids.includes(id));
    const old = ids.filter((id) => !main.includes(id));

    view.innerHTML = head('Vehicles', '', 'Select your vehicle.');
    const panel = document.createElement('div');
    panel.className = 'inpa-vsel';
    const fnRow = (i, id, label) => `
      <button class="inpa-fn" data-id="${esc(id)}">
        <span class="inpa-fn-key">&lt; F${i} &gt;</span>
        <span class="inpa-fn-label">${esc(label)}</span>
      </button>`;
    panel.innerHTML = `
      <div class="inpa-klrow">
        <span class="inpa-kl"><span class="inpa-kl-name">Battery :</span><span class="inpa-kl-led" id="vsel-bat"></span><span class="inpa-kl-state" id="vsel-bat-s">off</span></span>
        <span class="inpa-kl"><span class="inpa-kl-name">Ignition :</span><span class="inpa-kl-led" id="vsel-ign"></span><span class="inpa-kl-state" id="vsel-ign-s">off</span></span>
      </div>
      <div class="inpa-vsplit">
        <div class="inpa-vlist">${main.map((id, i) => fnRow(i + 1, id, `${dispChassis(id)}${CHASSIS_TAG[id] ? ` · ${CHASSIS_TAG[id]}` : ''}`)).join('')}</div>
        <div class="inpa-vlist inpa-vlist-right">
          ${old.length ? `<button class="inpa-fn inpa-fn-more" id="vsel-old"><span class="inpa-fn-key">&lt; F9 &gt;</span><span class="inpa-fn-label">Other models …</span></button>` : ''}
        </div>
      </div>`;
    view.appendChild(panel);
    panel
      .querySelectorAll('.inpa-fn[data-id]')
      .forEach((b) => (b.onclick = () => showScriptSelection(b.dataset.id)));
    const oldBtn = panel.querySelector('#vsel-old');
    if (oldBtn) oldBtn.onclick = () => showOtherModels(old);
    sbRight.textContent = `${main.length} common · ${old.length} more`;
    syncVselState();
    const acts = main.slice(0, 8).map((id, i) => ({
      key: String(i + 1),
      label: dispChassis(id),
      fn: () => showScriptSelection(id),
    }));
    if (old.length)
      acts.push({
        key: '9',
        label: 'Other models',
        fn: () => showOtherModels(old),
      });
    acts.push(chassisBackAction());
    setActions(acts);
    return;
  }

  if (!_mine()) return;
  view.innerHTML = head(
    'Vehicles',
    'Select your vehicle',
    'Choose a chassis to load its diagnostic modules.'
  );

  const filterRow = document.createElement('div');
  filterRow.className = 'chassis-filter-row';
  const tag = (id) => (CHASSIS_TAG[id] || '').toLowerCase();
  const filters = [
    { label: 'All', match: () => true },
    {
      label: '3-Series',
      match: (id) =>
        ['E30', 'E36', 'E46', 'E90', 'F030'].includes(id) ||
        tag(id).includes('3-series'),
    },
    {
      label: '5-Series',
      match: (id) =>
        ['E34', 'E39', 'E60', 'F010'].includes(id) ||
        tag(id).includes('5-series') ||
        tag(id).includes('5 gt'),
    },
    {
      label: '7-Series',
      match: (id) =>
        ['E32', 'E38', 'E65', 'F001', 'F01'].includes(id) ||
        tag(id).includes('7-series'),
    },
    {
      label: 'X-Series',
      match: (id) =>
        id.startsWith('E53') ||
        id.startsWith('E70') ||
        id.startsWith('E83') ||
        /^x\d/.test(tag(id)),
    },
    {
      label: 'Z / Mini',
      match: (id) =>
        id.startsWith('E52') ||
        id.startsWith('E85') ||
        id.startsWith('E89') ||
        id.startsWith('R5') ||
        tag(id).startsWith('z') ||
        tag(id).includes('mini'),
    },
  ];

  let activeFilter = filters[0];
  const grid = document.createElement('div');
  grid.className = 'chassis-grid stagger';

  function renderGrid() {
    grid.innerHTML = '';
    const filtered = ids.filter((id) => activeFilter.match(id));
    filtered.forEach((id) => {
      const card = document.createElement('div');
      card.className = 'chassis-card';
      card.innerHTML = `
        <div class="chassis-code">${esc(dispChassis(id))}</div>
        <div class="chassis-tag">${CHASSIS_TAG[id] || 'BMW'}</div>
        <div class="chassis-arrow">→</div>`;
      card.onclick = () => showSections(id);
      grid.appendChild(card);
    });
    stagger(grid, 18);
    sbRight.textContent = `${filtered.length} chassis`;
  }

  filters.forEach((f) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className =
      'chassis-filter-chip' + (f === activeFilter ? ' active' : '');
    chip.textContent = f.label;
    chip.onclick = () => {
      activeFilter = f;
      filterRow
        .querySelectorAll('.chassis-filter-chip')
        .forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      renderGrid();
    };
    filterRow.appendChild(chip);
  });

  if (!_mine()) return;
  view.appendChild(filterRow);
  if (!_mine()) return;
  view.appendChild(grid);
  renderGrid();

  const quick = ['E46', 'E60', 'E90'].filter((id) => ids.includes(id));
  const acts = quick.map((id, i) => ({
    key: String(i + 1),
    label: id,
    fn: () => showSections(id),
  }));
  acts.push(chassisBackAction());
  if (!_mine()) return;
  setActions(acts);
}

/**
 * The vehicle picker's Esc: back to Home.
 * @returns {{key: string, keyLabel: string, label: string, kind: string, fn: () => void}}
 */
function chassisBackAction() {
  return {
    key: 'Escape',
    keyLabel: 'Esc',
    label: 'Back',
    kind: 'back',
    fn: () => showApps(),
  };
}

/**
 * The INPA script-selection popup: sections on the left, their ECUs on the
 * right. Falls back to the sections screen when the config cannot load.
 * @param {string} chassisId
 * @param {(() => void)|null} [onAbort] - Where Esc goes; default vehicle select.
 * @returns {Promise<void>}
 */
async function showScriptSelection(chassisId, onAbort) {
  setStateSgbd(null); // re-aimed below
  // Show progress only for slow loads.
  let busy = null;
  let cancelled = false;
  const showBusy = setTimeout(() => {
    if (typeof progressDialog !== 'function') return;
    busy = progressDialog({
      title: `Loading ${esc(dispChassis(chassisId))}`,
      text: 'Fetching the chassis data…',
      onCancel: () => {
        cancelled = true;
      },
    });
  }, 150);
  let ch;
  try {
    ch = await api(`/api/chassis/${chassisId}`);
  } catch (e) {
    clearTimeout(showBusy);
    if (busy) busy.close();
    if (cancelled) return;
    showSections(chassisId);
    return;
  } finally {
    clearTimeout(showBusy);
    if (busy) busy.close();
  }
  if (cancelled) return;
  setStateSgbd(ch); // poll battery/ignition via this chassis's DME
  autoScan(chassisId, ch).catch(() => {}); // background engine/trans scan

  // Esc aborts to vehicle select; picking an ECU closes without navigating.
  const modalOpts = {
    onKey: (e, c) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        c('abort');
      }
    },
    onClose: (val) => {
      if (val === 'abort')
        (typeof onAbort === 'function' ? onAbort : showChassis)();
    },
    backdropValue: 'abort',
  };
  const { overlay, close } = openModal(
    `
    <div class="inpa-scriptsel" role="dialog" aria-modal="true">
      <div class="inpa-ss-bar">Script selection&nbsp;&nbsp;&nbsp;<span class="inpa-ss-hint">(&lt;TAB&gt; to change listbox, &lt;ESC&gt; to abort)</span></div>
      <div class="inpa-ss-panes">
        <div class="inpa-ss-left" id="ss-left">
          <button class="inpa-ss-item inpa-ss-chassis" data-i="-1">${esc(dispChassis(chassisId))}</button>
          ${ch.sections.map((s, i) => `<button class="inpa-ss-item" data-i="${i}">${esc(s.name)}</button>`).join('')}
        </div>
        <div class="inpa-ss-right" id="ss-right">
          <div class="inpa-ss-head" id="ss-head">Functional jobs</div>
          <div class="inpa-ss-jobs" id="ss-jobs"></div>
        </div>
      </div>
    </div>`,
    modalOpts
  );

  const jobsPane = overlay.querySelector('#ss-jobs');
  const headEl = overlay.querySelector('#ss-head');
  const items = overlay.querySelectorAll('.inpa-ss-item');
  const allowFunc = (ch.sections || []).some((s) => (s.ecus || []).length > 0);

  // Chassis row: the "Functional jobs" header is the entry.
  const showChassisJobs = () => {
    items.forEach((it) => it.classList.toggle('active', it.dataset.i === '-1'));
    headEl.hidden = false;
    headEl.textContent = 'Functional jobs';
    jobsPane.innerHTML = '';
    headEl.classList.toggle('func', allowFunc);
    headEl.onclick = allowFunc
      ? () => {
          close();
          showFunctionalJobs(chassisId);
        }
      : null;
  };

  // Section row: list its ECUs.
  const showSection = (i) => {
    items.forEach((it) =>
      it.classList.toggle('active', it.dataset.i === String(i))
    );
    const sec = ch.sections[i];
    headEl.hidden = true;
    headEl.classList.remove('func');
    headEl.onclick = null;
    jobsPane.innerHTML = sec.ecus.length
      ? sec.ecus.map(() => '<button class="inpa-ss-job"></button>').join('')
      : '<div class="inpa-ss-empty">No modules</div>';
    // Pass the full config row: `group` is needed for variant resolution.
    jobsPane.querySelectorAll('.inpa-ss-job').forEach((b, i) => {
      const e = sec.ecus[i];
      b.textContent = e.label;
      b.onclick = () => {
        close();
        showEcu(chassisId, sec.name, e);
      };
    });
  };

  items.forEach((it) => {
    const i = Number(it.dataset.i);
    it.onclick = () => (i === -1 ? showChassisJobs() : showSection(i));
  });

  showChassisJobs();
}

/**
 * Functional Jobs: INPA's whole-vehicle script where one ships, else the
 * identification sweep.
 * @param {string} chassisId
 * @returns {Promise<void>}
 */
async function showFunctionalJobs(chassisId) {
  const id = chassisId || 'E46';
  if (await vehicleScriptShipped(id)) return showVehicleScript(id);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: dispChassis(id) },
    { label: 'Functional Jobs' },
  ]);
  const _mine = screenOwner();
  sbLeft.textContent = 'functional jobs';
  view.innerHTML = head(
    'Functional Jobs',
    `${dispChassis(id)} · all modules`,
    'Whole-vehicle operations across every control unit.'
  );
  const grid = document.createElement('div');
  grid.className = 'group-grid stagger';
  view.appendChild(grid);
  const tile = document.createElement('div');
  tile.className = 'group-tile';
  tile.innerHTML = `<div class="group-name">F2 · Identification</div>
      <div class="group-count">Identify every module on the car: which are fitted, and each one\u2019s variant and build</div><div class="group-arrow">→</div>`;
  tile.onclick = () => quickIdentSweep(id);
  grid.appendChild(tile);
  stagger(grid, 40);
  setActions([
    {
      key: '2',
      label: 'Identification',
      kind: 'primary',
      fn: () => quickIdentSweep(id),
    },
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: () => showChassis(),
    },
  ]);
}

/** Fault-memory menu of the whole-vehicle scripts. */
const IPO_VEHICLE_FAULT_MENU = 'm_fs';

/**
 * Whether INPA's whole-vehicle script ships for a chassis.
 * @param {string} chassisId
 * @returns {Promise<boolean>}
 */
async function vehicleScriptShipped(chassisId) {
  try {
    const idx = await fetch('api/ecu-index.json').then((r) =>
      r.ok ? r.json() : null
    );
    return !!(idx && idx[String(chassisId).toLowerCase()]);
  } catch (e) {
    return false;
  }
}

/**
 * Open the whole-vehicle script like any module script.
 * @param {string} chassisId
 * @param {string|null} [openMenu] - Menu to open.
 * @param {string|null} [openScreen] - Screen to show on it.
 * @param {RegExp|string|null} [pressKey] - Read key to press on arrival, by caption.
 * @returns {Promise<void>}
 */
function showVehicleScript(chassisId, openMenu, openScreen, pressKey) {
  const id = String(chassisId);
  return showEcu(
    id,
    'Functional Jobs',
    {
      code: id,
      sgbd: id.toLowerCase(),
      label: `INPA ${dispChassis(id)} script`,
      group: null,
      kind: 'vehicle',
    },
    openMenu || null,
    openScreen || null,
    pressKey || null
  );
}

/**
 * The "Other models" popup: chassis not on the main list.
 * @param {string[]} ids
 * @returns {void}
 */
function showOtherModels(ids) {
  const { overlay, close } = openModal(`
    <div class="modal inpa-pop" role="dialog" aria-modal="true">
      <div class="modal-title">Other models</div>
      <div class="inpa-pop-list">${ids
        .map(
          (id, i) => `
        <button class="inpa-pop-row" data-id="${esc(id)}">
          <span class="inpa-pop-key">F${i + 1}</span>
          <span class="inpa-pop-label">${esc(dispChassis(id))}${CHASSIS_TAG[id] ? ` · ${CHASSIS_TAG[id]}` : ''}</span>
        </button>`
        )
        .join('')}</div>
      <div class="modal-actions"><button class="btn modal-cancel">Close<span class="modal-key">Esc</span></button></div>
    </div>`);
  overlay.querySelector('.modal-cancel').onclick = () => close();
  overlay.querySelectorAll('.inpa-pop-row').forEach(
    (b) =>
      (b.onclick = () => {
        close();
        showScriptSelection(b.dataset.id);
      })
  );
}

/**
 * Paint the vehicle-select Battery / Ignition lamps from /api/state.
 * @returns {Promise<void>}
 */
async function syncVselState() {
  const bs = document.getElementById('vsel-bat'),
    bv = document.getElementById('vsel-bat-s');
  const is = document.getElementById('vsel-ign'),
    iv = document.getElementById('vsel-ign-s');
  if (!bs) return;
  let st = { battery: null, ignition: null };
  try {
    st = await api('/api/state');
  } catch {
    /* No engine: lamps off. */
  }
  if (!document.getElementById('vsel-bat')) return; // screen changed
  const batOn = st.battery != null;
  const ignOn = st.ignition === true;
  bs.className = 'inpa-kl-led' + (batOn ? ' on' : '');
  bv.textContent = batOn ? 'on' : 'off';
  is.className = 'inpa-kl-led' + (ignOn ? ' on' : '');
  iv.textContent = ignOn ? 'on' : 'off';
}

/**
 * Return from a module to its chassis's module list.
 * @param {string} chassisId
 * @returns {void}
 */
function backToModules(chassisId) {
  if (typeof inpaMode === 'function' && inpaMode())
    showScriptSelection(chassisId);
  else showSections(chassisId);
}

/**
 * The system rail and the selected section's module cards.
 * @param {string} id - Chassis id.
 * @param {number} [selectIndex=0] - Section to open first.
 * @returns {Promise<void>}
 */
async function showSections(id, selectIndex = 0) {
  let wiringKey = null; // only with WDS data
  cancelSweep();
  lastScreen = () => showSections(id, selectIndex);
  setStateSgbd(null); // re-aimed once the config loads
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: dispChassis(id) },
  ]);
  const _mine = screenOwner();
  if (typeof routeSetCarList === 'function') routeSetCarList(id);
  sbLeft.textContent = `loading ${dispChassis(id)}…`;
  // No side names: on narrow screens the rail sits above the modules.
  view.innerHTML = head(
    'Control modules',
    dispChassis(id),
    'Pick a system, then a module.'
  );

  const split = document.createElement('div');
  split.className = 'split';
  split.innerHTML = `<nav class="split-nav" id="split-nav"></nav>
                     <div class="split-content" id="split-content"></div>`;
  view.appendChild(split);

  // Placeholders while the chassis loads.
  split.querySelector('#split-nav').innerHTML = skeletonList(6, false);
  split.querySelector('#split-content').innerHTML = skeletonList(7, true);

  const ch = await tryApi(
    `/api/chassis/${id}`,
    null,
    view,
    `failed to load ${dispChassis(id)}`
  );
  if (!ch || !_mine()) return;
  setStateSgbd(ch); // poll battery/ignition via this chassis's DME
  autoScan(id, ch).catch(() => {}); // background engine/trans scan
  const nav = split.querySelector('#split-nav');
  const content = split.querySelector('#split-content');

  function selectSection(idx) {
    selectIndex = idx;
    const sec = ch.sections[idx];
    [...nav.children].forEach((n, i) =>
      n.classList.toggle('active', i === idx)
    );
    content.innerHTML = '';
    const listWrap = document.createElement('div');
    listWrap.className = 'ecu-grid stagger';
    sec.ecus.forEach((ecu) => {
      const card = document.createElement('div');
      card.className = 'ecu-card';
      card.innerHTML = `
        <span class="ecu-code">${esc(ecu.code)}</span>
        <span class="ecu-name">${esc(ecu.label)}</span>
        <span class="ecu-prg">${esc(ecu.sgbd)}.prg</span>`;
      card.onclick = () => showEcu(id, sec.name, ecu);
      listWrap.appendChild(card);
    });
    content.appendChild(listWrap);
    stagger(listWrap, 14);
    sbRight.textContent = `${sec.ecus.length} module${sec.ecus.length === 1 ? '' : 's'}`;
  }

  nav.innerHTML = '';
  ch.sections.forEach((sec, idx) => {
    const item = document.createElement('button');
    item.className = 'sys-item';
    item.innerHTML = `<span class="nav-name">${esc(sec.name)}</span>
                      <span class="nav-count">${sec.ecus.length}</span>`;
    item.onclick = () => selectSection(idx);
    nav.appendChild(item);
  });

  // Whole-vehicle fault scan, where a script ships for this car.
  const hasScript = await vehicleScriptShipped(id);
  if (hasScript) {
    const scan = document.createElement('button');
    scan.className = 'sys-item sys-scan';
    scan.innerHTML = `<span class="nav-name">Error scan</span>
                    <span class="nav-count">all</span>`;
    scan.onclick = () => showVehicleScript(id, IPO_VEHICLE_FAULT_MENU);
    nav.appendChild(scan);
  }

  if (typeof hasWiring === 'function' && (await hasWiring(id))) {
    const wire = document.createElement('button');
    wire.className = 'sys-item sys-wiring';
    wire.innerHTML = `<span class="nav-name">Wiring</span>
                      <span class="nav-count">WDS</span>`;
    wire.onclick = () => wiring.showWiring(id);
    nav.appendChild(wire);
    wiringKey = { key: '0', label: 'Wiring', fn: () => wiring.showWiring(id) };
  }

  if (!_mine()) return;
  sbLeft.textContent = ch.description;
  selectSection(Math.min(selectIndex, ch.sections.length - 1));

  const actions = ch.sections.slice(0, 8).map((s, i) => ({
    key: String(i + 1),
    label: s.name,
    fn: () => selectSection(i),
  }));
  if (hasScript) {
    actions.push({
      key: '9',
      label: 'Error scan',
      fn: () => showVehicleScript(id, IPO_VEHICLE_FAULT_MENU),
    });
  }
  if (wiringKey) actions.push(wiringKey);
  actions.push({
    key: 'Escape',
    keyLabel: 'Esc',
    label: 'Vehicles',
    kind: 'back',
    fn: showChassis,
  });
  if (!_mine()) return;
  setActions(actions);
}
