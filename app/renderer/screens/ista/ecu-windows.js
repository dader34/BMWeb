/** @file ISTA shell: its route, wrapped screens, and the windows for one control unit. */

/* exported istaTestFaults, istaSlotAtBox, istaRouteStamp, istaOpen, istaBottomBar, istaTreeBind, istaLoadSlots, istaTestLiveState, istaTestLive, istaOpenEcuWindow, istaTestPlan, istaDiagFetch, istaDiagBodies, istaOpenDiagDoc, istaTechDataFilter, istaOpenBasic, istaOpenStoredScan */

// ---- entry point ----

/**
 * Write the shell's route into the URL, keeping the sub-tab's own slots while the tabs match.
 * @returns {void}
 */
function istaRouteStamp() {
  if (typeof history === 'undefined' || !history.replaceState) return;
  const now =
    typeof location !== 'undefined'
      ? istaRouteParse(String(location.hash || '').replace(/^#/, ''))
      : null;
  const same =
    now &&
    now.tab === istaState.tab &&
    now.sub === istaState.sub &&
    now.sub3 === istaState.sub3;
  const route = istaRouteBuild(
    istaState.tab,
    istaState.sub,
    istaState.sub3,
    istaState.car ? istaState.car.id : null,
    same ? now.view : null,
    same ? now.item : null
  );
  // Only entering the shell adds a history entry.
  const inside = /^#?\/?ista(\/|$)/.test(String(location.hash || ''));
  if (!inside && typeof routeEnter === 'function') routeEnter(route);
  else history.replaceState(null, '', '#' + route);
}

/**
 * Open a wrapped app screen inside the shell, keeping the shell's route and Esc.
 * @param {IstaSub|IstaSub3} sub - the leaf being opened
 * @returns {Promise<void>}
 */
async function istaOpen(sub) {
  const fn = sub._call || window[sub.open];
  istaOpeningSet(true);
  try {
    await fn();
  } catch (e) {
    const host = document.getElementById('view');
    if (host && typeof errorBlock === 'function')
      host.innerHTML = errorBlock(
        `${esc(sub.label)} could not open: ${esc(e && e.message ? e.message : e)}`
      );
  } finally {
    istaOpeningSet(false);
  }
  lastScreen = () => showIsta(istaState.tab, istaState.sub, istaState.sub3);
  istaRouteStamp();
  istaBackAction();
  if (istaSkinOn()) istaRealChromeBars(sub);
}

/**
 * Bind Esc to the shell's Back, keeping the screen's other keys.
 * @returns {void}
 */
function istaBackAction() {
  const keep = (
    (typeof actionBar !== 'undefined' && actionBar.current) ||
    []
  ).filter((a) => a && a.kind !== 'back');
  setActions([
    ...keep,
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Workshop',
      kind: 'back',
      fn: () => showIsta(ISTA_HOME_TAB, null, null),
    },
  ]);
}

/**
 * Draw a page's bottom bar from ISTA_BOTTOM; buttons without an action are greyed.
 * @param {string} pageId - the key into ISTA_BOTTOM
 * @param {Object<string, Function|null>} [actions] - id to what it does
 * @returns {void}
 */
function istaBottomBar(pageId, actions) {
  const act = actions || {};
  const rows = istaBottomFor(pageId).map((b) => {
    if (b.nav)
      return { nav: true, back: act._back || null, fwd: act._fwd || null };
    if (b.spacer) return { spacer: true };
    const fn = act[b.id];
    // The model's `off` must not disable a bound button.
    return {
      label: b.label,
      fn: fn || null,
      off: !fn,
      title: b.title || '',
    };
  });
  istaRealBottom(rows.length ? rows : null);
}

/**
 * Status line and bottom bar for a wrapped screen.
 * @param {IstaSub|IstaSub3} sub - the leaf that was opened
 * @returns {void}
 */
function istaRealChromeBars(sub) {
  istaRealStatus({ items: [{ k: 'Filter:', v: 'Default' }] });
  istaBottomBar(sub.id, {
    'delete-faults': null,
    'filter-faults': null,
    'show-all': null,
    filters: null,
    display: null,
    back: () => showIsta(istaState.tab, istaState.sub, istaState.sub3),
  });
}

/**
 * The slot a bus map box stands for; names repeat, so the address decides.
 * @param {object[]} slots - from istaSlots
 * @param {string} key - the box's "<name>@<addr>", or a bare name
 * @returns {object|null}
 */
function istaSlotAtBox(slots, key) {
  const at = String(key).lastIndexOf('@');
  const name = at > 0 ? String(key).slice(0, at) : String(key);
  const addr = at > 0 ? String(key).slice(at + 1) : null;
  return (
    (slots || []).find(
      (x) =>
        x.box &&
        x.box.name === name &&
        (addr == null || String(x.box.addr) === addr)
    ) || null
  );
}

/**
 * Make bus map boxes show details on hover and select on click.
 * @param {IstaSlot[]} slots - the car's slots
 * @param {string} chassis - the chassis id
 * @param {(p: {slot: object, box: object}|null) => void} onPick - selection
 * @returns {void}
 */
function istaTreeBind(slots, chassis, onPick) {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('view');
  if (!host) return;
  let tip = null;
  const drop = () => {
    if (tip && tip.parentNode) tip.parentNode.removeChild(tip);
    tip = null;
  };
  host.querySelectorAll('.tree-box').forEach((el) => {
    // data-key is "<name>@<addr>".
    const key = String(el.getAttribute('data-key') || '');
    const at = key.lastIndexOf('@');
    const name = at > 0 ? key.slice(0, at) : key;
    const addr = at > 0 ? key.slice(at + 1) : '';
    const slot = istaSlotAtBox(slots, key);
    const box = {
      name,
      addr: slot && slot.box ? slot.box.addr : addr,
      bus: slot && slot.box ? slot.box.bus : '',
      col: slot && slot.box ? slot.box.col : null,
      row: slot && slot.box ? slot.box.row : null,
    };
    el.onmouseenter = () => {
      if (typeof istaEcuTip !== 'function') return;
      drop();
      const d = document.createElement('div');
      d.className = 'irtip-wrap';
      d.innerHTML = istaEcuTip(box, slot);
      document.body.appendChild(d);
      // Below the box, kept inside the window.
      const r = el.getBoundingClientRect();
      const t = d.getBoundingClientRect();
      const x = Math.min(r.left, window.innerWidth - t.width - 8);
      const y =
        r.bottom + t.height + 8 > window.innerHeight
          ? Math.max(4, r.top - t.height - 4)
          : r.bottom + 4;
      d.style.left = `${Math.round(Math.max(4, x))}px`;
      d.style.top = `${Math.round(y)}px`;
      tip = d;
    };
    el.onmouseleave = drop;
    el.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      host.querySelectorAll('.tree-box.ista-sel').forEach((x) => {
        x.classList.remove('ista-sel');
      });
      el.classList.add('ista-sel');
      if (onPick) onPick(slot ? { slot, box } : null);
    };
  });
}

/**
 * The car's control unit slots, with the newest scans' faults and variants.
 * @param {string} chassis - the chassis id
 * @param {object|null} car - the picked GarageCar
 * @returns {Promise<IstaSlot[]>}
 */
async function istaLoadSlots(chassis, car) {
  // The bus map decides what counts as one control unit.
  const [cfg, tree] = await Promise.all([
    istaProbe(() => api(`/api/chassis/${chassis}`)),
    istaProbe(() =>
      typeof ecuTreeForChassis === 'function'
        ? ecuTreeForChassis(chassis)
        : null
    ),
  ]);
  const scans =
    car && typeof garageScans === 'function' ? garageScans(car.id) : [];
  let faults = (scans.find((x) => x.kind === 'faults') || {}).report || null;
  let ident = (scans.find((x) => x.kind === 'ident') || {}).report || null;
  // Only this vehicle's own test counts.
  const vehicle = istaVehicleKey(car, chassis);
  const mine = (t) => (t && t.vehicle === vehicle ? t : null);
  const live = mine(istaTestLive());
  const now = live || mine(istaTestDone);
  if (now) {
    ident = now.ident || ident;
    faults = now.faults || faults;
  }
  // While a test runs, draw only what it has heard.
  if (live) {
    ident = live.ident || null;
    faults = live.faults || null;
  }
  return typeof istaSlots === 'function'
    ? istaSlots(cfg, faults, ident, tree)
    : [];
}

/**
 * The faults the running or last vehicle test read on this vehicle.
 * @param {string} chassis - the chassis id
 * @param {object|null} car - the picked GarageCar
 * @returns {object|null} a report
 */
function istaTestFaults(chassis, car) {
  const vehicle = istaVehicleKey(car, chassis);
  const now = istaTestLive() || istaTestDone;
  return (now && now.vehicle === vehicle && now.faults) || null;
}

/** @type {{ident: object|null, faults: object|null}|null} */
let istaTestLiveState = null;

/**
 * The vehicle test's reads so far, while one is running.
 * @returns {{ident: object|null, faults: object|null}|null}
 */
function istaTestLive() {
  return istaTestLiveState;
}

/**
 * Open the control unit window for a slot.
 * @param {object} slot - the slot, from istaSlots
 * @param {object|null} box - its tree box, when opened from the map
 * @param {string} chassis - the chassis id
 * @returns {Promise<void>}
 */
async function istaOpenEcuWindow(slot, box, chassis) {
  if (!slot || typeof istaEcuWindow !== 'function') return;
  const code =
    slot.ecu && slot.ecu.code
      ? `?code=${encodeURIComponent(slot.ecu.code)}`
      : '';
  // Identify the slot by probing its group first.
  // Never send jobs to an unidentified module; show candidates read-only.
  let variant = slot.sgbd || '';
  let identified = !!variant;
  if (!variant && typeof webResolveVariant === 'function') {
    const groups = [slot.group]
      .concat((slot.box && slot.box.groups) || [])
      .map((g) => String(g || '').toLowerCase())
      .filter((g, i, a) => g && a.indexOf(g) === i);
    for (const g of groups) {
      const got = await istaProbe(() => webResolveVariant(g));
      if (got) {
        variant = String(got).toLowerCase();
        identified = true;
        break;
      }
    }
  }
  const candidates = (slot.candidates || [])
    .map((c) => c && String(c.sgbd || '').toLowerCase())
    .filter((n, i, a) => n && a.indexOf(n) === i);
  let fn = variant ? await istaEcuFnLoad(variant) : null;
  if (!variant) {
    for (const n of candidates) {
      fn = await istaEcuFnLoad(n);
      if (fn) {
        variant = n;
        break;
      }
    }
    if (!variant && candidates.length) variant = candidates[0];
  }
  const ir = variant
    ? await istaProbe(() => api(`/api/ecu/${variant}/ir${code}`))
    : null;
  istaEcuWindow({
    slot,
    box,
    ir,
    fn,
    notice: identified
      ? ''
      : `Control unit not identified. The lists show candidate ` +
        `${variant || '-'}; run Identification (Start vehicle test) ` +
        `before reading or triggering it.`,
    runJob: async (job, args, write) => {
      if (!identified)
        throw new Error(
          'control unit not identified: run Identification first'
        );
      // Confirm a job that commands the ECU, unless actuator confirms are off.
      if (
        write &&
        (typeof confirmActuators !== 'function' || confirmActuators())
      ) {
        const okGo =
          typeof confirmDialog === 'function'
            ? await confirmDialog({
                title: `${job} commands ${slot.abbr || variant}`,
                body:
                  'This function drives a component rather than reading ' +
                  'it. Make sure the module and anything it moves are safe.',
                confirmLabel: 'Trigger',
                danger: true,
              })
            : true;
        if (!okGo) return null;
      }
      const q = args ? `?arg=${encodeURIComponent(args)}` : '';
      return api(`/api/ecu/${variant}/run/${encodeURIComponent(job)}${q}`, {
        method: 'POST',
      });
    },
    run: async (screen) => {
      // Open the module view at that screen; it handles confirms and release.
      if (typeof showEcu !== 'function' || !slot.ecu) return [];
      await istaOpen({
        label: slot.name || slot.abbr,
        _call: () =>
          showEcu(chassis, slot.section, slot.ecu, null, screen.name),
      });
      return [];
    },
  });
}

/**
 * The test plan rows for a car, in priority order.
 * @param {object|null} [car] - defaults to the shell's car
 * @returns {object[]}
 */
function istaTestPlan(car) {
  const c = car === undefined ? istaState.car : car;
  if (typeof istaPlanRows !== 'function') return [];
  return typeof istaPlanSort === 'function'
    ? istaPlanSort(istaPlanRows(c), istaState.planDesc)
    : istaPlanRows(c);
}

/**
 * Load ISTA's function lists for one ECU variant, local first.
 * @param {string} variant - the SGBD name
 * @returns {Promise<object|null>}
 */
async function istaEcuFnLoad(variant) {
  const v = String(variant || '').toLowerCase();
  if (!v || typeof fflate === 'undefined') return null;
  const base = typeof WEB_BASE === 'string' && WEB_BASE ? WEB_BASE : '.';
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window);
  for (const u of [
    `${base}/data/ista/ecufn/${v}.json.gz`,
    ...hfUrls(`ista/ecufn/${v}.json.gz`).slice(1),
  ]) {
    try {
      const r = await real(u);
      if (!r || !r.ok) continue;
      const bytes = new Uint8Array(await r.arrayBuffer());
      return JSON.parse(
        new TextDecoder('utf-8').decode(fflate.gunzipSync(bytes))
      );
    } catch (e) {
      /* try the next source */
    }
  }
  return null;
}

/**
 * Fetch one diagnosis-structure file, local first.
 * @param {string} rel - the path under data/ista/diag/
 * @returns {Promise<Response|null>}
 */
async function istaDiagFetch(rel) {
  const cut = String(rel || '').indexOf('/');
  if (cut > 0 && typeof istaBundleFile === 'function') {
    const hit = await istaBundleFile(
      rel.slice(0, cut),
      `diag/${rel.slice(cut + 1)}`
    );
    if (hit) return hit;
  }
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window);
  for (const u of hfUrls(`ista/diag/${rel}`)) {
    try {
      const r = await real(u);
      if (r && r.ok) return r;
    } catch (e) {
      /* try the next source */
    }
  }
  return null;
}

/**
 * Every diagnosis document's lowercased body text by id, for full-text search.
 * @param {string} chassis - the chassis id
 * @returns {Promise<Map<string, string>>}
 */
async function istaDiagBodies(chassis) {
  const code = String(chassis || '').toUpperCase();
  const out = new Map();
  if (!code) return out;
  const raw = await istaProbe(async () => {
    const r = await istaDiagFetch(`${code}/search-index.json.gz`);
    if (!r || typeof fflate === 'undefined') return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    return JSON.parse(
      new TextDecoder('utf-8').decode(fflate.gunzipSync(bytes))
    );
  });
  for (const [id, text] of Object.entries(raw || {}))
    out.set(String(id), String(text || ''));
  return out;
}

/**
 * Open one diagnosis document in the viewer.
 * @param {string} chassis - the chassis id
 * @param {object} doc - the document row
 * @returns {Promise<void>}
 */
async function istaOpenDiagDoc(chassis, doc) {
  if (!doc || typeof openModal !== 'function') return;
  const body = await istaDiagBody(chassis, doc);
  const { overlay, close } = openModal(
    `<div class="modal irdoc" role="dialog" aria-modal="true">` +
      `<div class="irdoc-title">${esc(
        `${doc.type || ''} ${doc.title || ''}`.trim()
      )}</div>` +
      `<div class="irdoc-body ista-repair">${body}</div>` +
      `<div class="modal-actions">` +
      `<button type="button" class="btn irdoc-close">Close</button>` +
      `</div></div>`
  );
  overlay.querySelector('.irdoc-close').onclick = () => close();
}

/**
 * The Workshop page's Filter dialog, driving its Show all checkbox.
 * @param {HTMLElement} host - the page
 * @returns {void}
 */
function istaTechDataFilter(host) {
  const box = host.querySelector('#td-all');
  if (!box || typeof openModal !== 'function') return;
  const { overlay, close } = openModal(
    `<div class="modal iradmin" role="dialog" aria-modal="true">` +
      `<div class="modal-title iradmin-title">Filter</div>` +
      `<div class="iradmin-host"><div class="iradmin-row">` +
      `<label class="iradmin-opt"><input type="checkbox" id="ista-td-only"` +
      `${box.checked ? '' : ' checked'} /> ` +
      `<span>Only this vehicle</span></label></div></div>` +
      `<div class="modal-actions iradmin-actions">` +
      `<button type="button" class="btn iradmin-cancel">Cancel</button>` +
      `<button type="button" class="btn iradmin-ok">OK</button>` +
      `</div></div>`
  );
  overlay.querySelector('.iradmin-cancel').onclick = () => close();
  overlay.querySelector('.iradmin-ok').onclick = () => {
    const only = overlay.querySelector('#ista-td-only').checked;
    if (box.checked === only) box.click();
    close();
  };
}

/**
 * Open the vehicle basic features narrowed to, saved without a VIN.
 * @param {object} row - the single matching catalogue row
 * @returns {Promise<void>}
 */
async function istaOpenBasic(row) {
  if (!row) return;
  let car = null;
  // Omit an unknown build date rather than saving an empty one.
  const prod = `${row._year || ''}${row._month || ''}`;
  if (typeof garageAddCar === 'function')
    car = garageAddCar({
      chassis: row.chassis,
      model: row.model,
      body: row.body,
      motor: row.motor,
      ...(prod ? { prod } : {}),
    });
  if (car) istaSetCar(car);
  else istaSetCar(null, row.chassis);
  return istaGo('information', 'details', null);
}

/**
 * Open a stored scan's report inside the shell.
 * @param {object} scan - a GarageScan
 * @returns {Promise<void>}
 */
function istaOpenStoredScan(scan) {
  if (!scan) return Promise.resolve();
  // Modern skin uses the Garage's sheet.
  if (!istaSkinOn()) {
    if (typeof showGarageScan !== 'function' || !istaState.car)
      return Promise.resolve();
    return istaOpen({
      label: 'Operations report',
      _call: () => showGarageScan(istaState.car.id, scan.id),
    });
  }
  view.innerHTML = '';
  const host = document.createElement('div');
  view.appendChild(host);
  istaPageReport(host, scan);
  const sum = scan.summary || {};
  istaRealStatus({
    items: [
      { k: 'Modules:', v: String(sum.modules || 0) },
      { k: 'Faults:', v: String(sum.faults || 0) },
    ],
  });
  istaBottomBar('report', {
    close: () => showIsta(istaState.tab, istaState.sub, istaState.sub3),
  });
  return Promise.resolve();
}
