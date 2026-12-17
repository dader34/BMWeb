/* exported jobLabel, showEcuDeep, FKEY_SLOTS */

// ECU menu: job labels, variant resolution, showEcu.

/**
 * A control module from the chassis config, plus fields set while it is open.
 * @typedef {Object} EcuRecord
 * @property {string} sgbd - may be replaced by the identified variant
 * @property {string} code - designation shown on the card
 * @property {string} label
 * @property {string} [group] - address group SGBD
 * @property {string} [chassis]
 * @property {string} [_variant] - variant the car answered, upper-cased
 * @property {'ungrouped'|'unavailable'|'nogroup'|'unverified'|'confirmed'|'identified'|null} [_variantSource] -
 *   How much the car confirmed about `sgbd`.
 * @property {string} [_sgbdBase] - configured SGBD, once replaced
 * @property {boolean} [_groupTried]
 * @property {object|null} [_ir] - loaded script
 * @property {string} [_irFrom] - where `_ir` came from, when not `sgbd`
 */

/**
 * English captions for common job names.
 * @type {Object<string, string>}
 */
const JOB_LABELS = {
  FS_LESEN: 'Read fault codes',
  FS_LESEN_DETAIL: 'Read fault codes (detail)',
  FS_LOESCHEN: 'Clear fault codes',
  IDENT: 'Identify ECU',
  INFO: 'ECU info',
  STATUS_LESEN: 'Read status',
  SERIENNUMMER_LESEN: 'Read serial number',
  CBS_DATEN_LESEN: 'Read CBS service data',
};

/**
 * A caption for a job name.
 * @param {string} j
 * @returns {string}
 */
const jobLabel = (j) => {
  if (JOB_LABELS[j]) return JOB_LABELS[j];
  return j
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
};

/** @type {Promise<{groups?: string[]}|null>|null} */
let _ecuGroupIndexP = null;

/**
 * The list of shipped address groups, fetched once; null if none.
 * @returns {Promise<{groups?: string[]}|null>}
 */
const ecuGroupIndex = () =>
  (_ecuGroupIndexP ??= fetch('data/groups/index.json')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null));

/**
 * Ask the module's address group which variant the car has, before the
 * script loads; switch `sgbd` only when that variant's SGBD ships.
 * @param {EcuRecord} ecu - mutated
 * @returns {Promise<void>}
 */
async function irResolveGroupVariant(ecu) {
  // Once per screen entry, unless it could not verify.
  if (
    ecu._groupTried &&
    !['unverified', 'unavailable'].includes(ecu._variantSource)
  )
    return;
  ecu._groupTried = true;
  ecu._variantSource = null;
  const g = String(ecu.group || '').toLowerCase();
  if (!g) {
    ecu._variantSource = 'ungrouped';
    return;
  }
  if (typeof webResolveVariant !== 'function') {
    ecu._variantSource = 'unavailable';
    return;
  }
  const idx = await ecuGroupIndex();
  if (!idx || !(idx.groups || []).includes(g)) {
    ecu._variantSource = 'nogroup';
    return;
  }
  let v = null;
  try {
    v = await webResolveVariant(g);
  } catch {
    /* no answer */
  }
  if (!v) {
    ecu._variantSource = 'unverified';
    return;
  }
  if (v === String(ecu.sgbd).toLowerCase()) {
    ecu._variant = v.toUpperCase();
    ecu._variantSource = 'confirmed';
    return;
  }
  // Record the variant even when no SGBD of its own ships; the script checks it.
  ecu._variant = v.toUpperCase();
  ecu._variantSource = 'confirmed';
  try {
    const jobs = await api(`/api/ecu/${v}/jobs`);
    if (!Array.isArray(jobs) || !jobs.length) return;
  } catch {
    return;
  }
  ecu._sgbdBase = ecu._sgbdBase || ecu.sgbd;
  ecu.sgbd = v;
  ecu._variantSource = 'identified';
  if (!ecu._variant) ecu._variant = v.toUpperCase();
}

/**
 * The chassis-config row for an SGBD, with its section; null if none.
 * @param {{sections?: Array<{name: string, ecus?: EcuRecord[]}>}|null} ch
 * @param {string} sgbd - case-insensitive
 * @returns {{sec: {name: string}, ecu: EcuRecord}|null}
 */
function chassisEntryFor(ch, sgbd) {
  const want = String(sgbd).toLowerCase();
  for (const sec of (ch && ch.sections) || []) {
    const ecu = (sec.ecus || []).find(
      (e) => String(e.sgbd).toLowerCase() === want
    );
    if (ecu) return { sec, ecu };
  }
  return null;
}

/**
 * Heading and crumb text for a module: from its configured row, or from the
 * identified SGBD's own row when the car carries a different one.
 * @param {EcuRecord} ecu
 * @param {string} sectionName - section of the configured row
 * @param {object|null} [ch] - chassis config, needed once the SGBD changed
 * @returns {{eyebrow: string, title: string}}
 */
function ecuHeading(ecu, sectionName, ch) {
  if (!ecu._sgbdBase || ecu._sgbdBase === ecu.sgbd)
    return { eyebrow: `${sectionName} · ${ecu.code}`, title: ecu.label };
  const own = chassisEntryFor(ch, ecu.sgbd);
  if (!own) return { eyebrow: `${sectionName} · ${ecu.sgbd}`, title: ecu.sgbd };
  return {
    eyebrow: `${own.sec.name} · ${own.ecu.code || own.ecu.sgbd}`,
    title: own.ecu.label || own.ecu.sgbd,
  };
}

/**
 * Open a module from a deep link (#car/<CHASSIS>/<SGBD>[/<MENU>[/<SCREEN>]]),
 * else the module list.
 * @param {string} chassisId
 * @param {string} sgbd - case-insensitive
 * @param {string|null} [menuName]
 * @param {string|null} [screenName]
 * @returns {Promise<void>}
 */
async function showEcuDeep(chassisId, sgbd, menuName, screenName) {
  const ch = await tryApi(
    `/api/chassis/${chassisId}`,
    null,
    view,
    `failed to load ${dispChassis(chassisId)}`
  );
  if (!ch) return;
  const want = String(sgbd).toLowerCase();
  // The chassis name opens the whole-vehicle script.
  if (want === String(chassisId).toLowerCase())
    return showVehicleScript(chassisId, menuName, screenName);
  const hit = chassisEntryFor(ch, want);
  if (hit)
    return showEcu(chassisId, hit.sec.name, hit.ecu, menuName, screenName);
  // The link may name an identified variant: open a configured row on the
  // same address with that variant set.
  const rec = await tryApi(`/api/ecu/${encodeURIComponent(want)}/ecu`, null);
  if (rec) {
    const par = String(rec.identifiedVariantOf || '').toLowerCase();
    const grp = String(rec.group || '').toLowerCase();
    /** @type {Array<{sec: object, ecu: object}>} rows on its address */
    const onAddr = [];
    /** @type {{sec: object, ecu: object}|null} row it was found under */
    let named = null;
    for (const sec of ch.sections || [])
      for (const e of sec.ecus || []) {
        if (
          par &&
          (String(e.sgbd).toLowerCase() === par ||
            String(e.code || '').toLowerCase() === par)
        )
          named = { sec, ecu: e };
        if (grp && String(e.group || '').toLowerCase() === grp)
          onAddr.push({ sec, ecu: e });
      }
    // Prefer the row whose script lists the variant, then the row it was
    // found under, then the first on its address.
    let byGroup = null;
    for (const r of onAddr)
      if (irDeclaresSgbd(await irLiveExec(r.ecu.sgbd), want)) {
        byGroup = r;
        break;
      }
    if (!byGroup) byGroup = named || onAddr[0] || null;
    if (byGroup)
      return showEcu(
        chassisId,
        byGroup.sec.name,
        { ...byGroup.ecu, _variant: want.toUpperCase() },
        menuName,
        screenName
      );
  }
  sbLeft.textContent = `${sgbd} not in ${dispChassis(chassisId)}`;
  return backToModules(chassisId);
}

/**
 * The module view: resolve the variant, load the INPA script and run it.
 * @param {string} chassisId
 * @param {string} sectionName
 * @param {EcuRecord} ecu - mutated
 * @param {string|null} [openMenu]
 * @param {string|null} [openScreen]
 * @param {RegExp|string|null} [pressKey] - caption of a key to press on arrival
 * @returns {Promise<void>}
 */
async function showEcu(
  chassisId,
  sectionName,
  ecu,
  openMenu,
  openScreen,
  pressKey
) {
  // Coming back does not press the key again.
  lastScreen = () => showEcu(chassisId, sectionName, ecu, openMenu, openScreen);
  ecu.chassis = chassisId;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: dispChassis(chassisId), fn: () => backToModules(chassisId) },
    { label: ecu.label },
  ]);
  const _mine = screenOwner();
  sbLeft.textContent = `${ecu.sgbd}.prg`;
  view.innerHTML = head(
    `${sectionName} · ${ecu.code}`,
    ecu.label,
    `SGBD ${ecu.sgbd}.prg`
  );

  const grid = document.createElement('div');
  grid.className = 'group-grid stagger';
  view.appendChild(grid);
  grid.innerHTML = skeletonList(6, false);

  // Wait for the reconnect on page load.
  if (window.cableReady) await window.cableReady.catch(() => {});

  await irResolveGroupVariant(ecu);
  // Name the identified module in the header and crumb.
  if (ecu._sgbdBase && ecu._sgbdBase !== ecu.sgbd) {
    const ch = await api(`/api/chassis/${chassisId}`).catch(() => null);
    if (_mine()) {
      const h = ecuHeading(ecu, sectionName, ch);
      const eyebrow = view.querySelector('.screen-head .eyebrow');
      if (eyebrow) eyebrow.textContent = h.eyebrow;
      const title = view.querySelector('.screen-head .title');
      if (title) title.textContent = h.title;
      const sub = view.querySelector('.screen-head .subtitle');
      if (sub)
        sub.textContent =
          `SGBD ${ecu.sgbd}.prg · identified by the car ` +
          `(configured ${ecu._sgbdBase})`;
      // Rename the last crumb in place; setCrumbs would start a new screen.
      const last = crumbsEl.querySelector('.crumb.active');
      if (last) last.textContent = h.title;
      if (crumbs.length) crumbs[crumbs.length - 1].label = h.title;
    }
  }
  // Jobs go to the SGBD; the script may come from the row's code, or the
  // configured SGBD when the variant has none.
  const code = String(ecu.code || '').toLowerCase();
  if (
    code &&
    code !== String(ecu.sgbd).toLowerCase() &&
    !ecu._irFrom &&
    typeof irLiveExec === 'function' &&
    (await irLiveExec(code))
  ) {
    ecu._irFrom = code;
  }
  const codeHint = ecu.code ? `?code=${encodeURIComponent(ecu.code)}` : '';
  ecu._ir = await api(
    `/api/ecu/${ecu._irFrom || ecu.sgbd}/ir${codeHint}`
  ).catch(() => null);
  if (
    (!ecu._ir || !Object.keys(ecu._ir.menus || {}).length) &&
    ecu._sgbdBase &&
    ecu._sgbdBase !== ecu.sgbd
  ) {
    const base = await api(`/api/ecu/${ecu._sgbdBase}/ir${codeHint}`).catch(
      () => null
    );
    if (base && Object.keys(base.menus || {}).length) {
      ecu._ir = base;
      ecu._irFrom = ecu._sgbdBase;
    }
  }

  const back = () => backToModules(chassisId);
  const took =
    typeof ipoProgramOpen === 'function' &&
    (await ipoProgramOpen(ecu, grid, back, openMenu, openScreen, pressKey));
  if (took) return;

  // No runnable script: INPA has no screen for this ECU.
  grid.className = 'results-panel';
  grid.innerHTML = errorBlock(
    'This ECU has no INPA screen definition (ScreenCount=0). ' +
      'Its jobs are shipped in ecus/ but INPA draws no UI for it.'
  );
  sbLeft.textContent = 'no screen';
  if (!_mine()) return;
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: back },
  ]);
}

/**
 * Footer F-keys reachable by number keys 1-9.
 * @type {number}
 */
const FKEY_SLOTS = 9;
