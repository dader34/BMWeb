// Control unit tree app: a chassis's bus map, boxes coloured by a fault scan
// run here; clicking a box opens its module.

/** The running scan, ended on leave. */
let ecuTreeActiveScan = null;
/** Render generation; stale renders stop after an await. */
let ecuTreeGen = 0;

/**
 * Stop the running tree scan, if any.
 * @returns {void}
 */
function ecuTreeStopScan() {
  if (ecuTreeActiveScan) {
    ecuTreeActiveScan.cancel();
    ecuTreeActiveScan = null;
  }
}

/**
 * Show the chassis picker.
 * @returns {Promise<void>}
 */
async function showEcuTree() {
  ecuTreeStopScan();
  lastScreen = showEcuTree;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Control unit tree' },
  ]);
  const _mine = screenOwner();
  sbLeft.textContent = 'select chassis';
  sbRight.textContent = '';
  view.innerHTML = head(
    'Control unit tree',
    'Control unit tree',
    "ISTA's bus map of every module a chassis can carry, coloured by the last fault scan."
  );
  setActions([
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: showApps,
    },
    { key: 'p', label: 'Print', kind: 'print', fn: () => window.print() },
  ]);
  const list = document.createElement('div');
  list.className = 'chassis-grid stagger';
  view.appendChild(list);
  const [ids, idx] = await Promise.all([
    tryApi('/api/chassis', null, view, 'failed to load vehicles'),
    ecuTreeIndex(),
  ]);
  if (!ids) return;
  const have = (idx && idx.chassis) || {};
  ids.forEach((id) => {
    const card = document.createElement('button');
    card.className = 'chassis-card';
    const tag = (typeof CHASSIS_TAG === 'object' && CHASSIS_TAG[id]) || 'BMW';
    const tree = have[String(id).toUpperCase()];
    card.innerHTML =
      `<div class="chassis-code">${esc(dispChassis(id))}</div>` +
      `<div class="chassis-tag">${esc(tree ? tag : 'no ISTA tree')}</div>` +
      `<div class="chassis-arrow">→</div>`;
    if (!tree) card.disabled = true;
    card.onclick = () => showEcuTreeChassis(id);
    list.appendChild(card);
  });
  stagger(list);
  if (!_mine()) return;
  sbRight.textContent = `${Object.keys(have).length} chassis with a tree`;
}

/**
 * Addresses the car's last stored fault scan reached, for the progress bar.
 * @param {string|null} carId
 * @returns {number} 0 when none
 */
function ecuTreeLastScanSize(carId) {
  if (!carId || typeof garageScans !== 'function') return 0;
  const scan = garageScans(carId).find((s) => s.kind === 'faults');
  if (!scan || !scan.report) return 0;
  return (scan.report.modules || []).length + (scan.report.silent || []).length;
}

/**
 * Show a box's faults, with a button to open the module.
 * @param {string} car - chassis id
 * @param {EcuTreeEcu} ecu
 * @param {EcuTreeStatus|null} st
 * @param {{section: string, row: object}|null} hit - config row
 * @returns {Promise<void>}
 */
async function ecuTreeModuleSheet(car, ecu, st, hit) {
  if (typeof openModal !== 'function') return;
  const codes = (st && st.module && st.module.codes) || [];
  const nm = ecuTreeBoxName(ecu, st);
  const sub =
    (hit
      ? hit.row.label || hit.row.sgbd
      : `not in ${dispChassis(car)}'s module list`) +
    (nm.names !== nm.label ? ` · slot: ${nm.names}` : '');
  const state =
    !st || st.state === 'unread'
      ? 'Not read yet. Fault scan reads the car; the boxes colour in as modules answer.'
      : st.state === 'silent'
        ? 'No response on the bus.'
        : st.state === 'ok'
          ? 'Fault memory read: nothing stored.'
          : `${codes.length} stored fault${codes.length === 1 ? '' : 's'}`;
  const { overlay, close } = openModal(
    `<div class="modal tree-sheet" role="dialog" aria-modal="true">` +
      `<div class="modal-title">${esc(nm.label)}` +
      `<span class="tree-sheet-sub">${esc(sub)}</span></div>` +
      `<div class="modal-body"><div class="tree-sheet-state">${esc(state)}</div>` +
      `<div class="quick-detail tree-sheet-codes"></div></div>` +
      `<div class="modal-actions">` +
      `<button class="btn tree-sheet-close">Close</button>` +
      `<button class="btn primary tree-sheet-open"${hit ? '' : ' disabled'}>Open module</button>` +
      `</div></div>`
  );
  overlay.querySelector('.tree-sheet-close').onclick = () => close();
  overlay.querySelector('.tree-sheet-open').onclick = () => {
    close();
    if (hit && typeof showEcu === 'function')
      showEcu(car, hit.section, hit.row);
  };
  if (!codes.length) return;
  // Fault names, loaded on demand.
  if (typeof loadFaultDb === 'function') await loadFaultDb().catch(() => {});
  if (!overlay.isConnected) return;
  const sgbd = st.module.sgbd;
  overlay.querySelector('.tree-sheet-codes').innerHTML = codes
    .map((c) => {
      const f =
        typeof faultFields === 'function'
          ? faultFields(c, sgbd)
          : {
              code: String(c.F_HEX_CODE || ''),
              name: String(c.F_ORT_TEXT || ''),
              present: false,
            };
      return (
        `<div class="quick-detail-row${f.present ? ' present' : ''}">` +
        `<span class="quick-detail-code">${esc(f.code)}</span>` +
        `<span class="quick-detail-name">${esc(f.name)}</span>` +
        `<span class="quick-detail-state">${f.present ? 'PRESENT' : 'stored'}</span></div>`
      );
    })
    .join('');
}

/**
 * Set the URL to #apps/tree/<CHASSIS>[/<CAR>], except inside the workshop
 * shell, which owns the route.
 * @param {string} car - upper-case chassis id
 * @param {{id: string}|null} picked - Garage car
 * @returns {void}
 */
function ecuTreeRouteStamp(car, picked) {
  if (typeof istaChromeActive === 'function' && istaChromeActive()) return;
  if (typeof history === 'undefined' || !history.replaceState) return;
  history.replaceState(
    null,
    '',
    `#apps/tree/${car}${picked ? `/${encodeURIComponent(picked.id)}` : ''}`
  );
}

/**
 * Show one chassis's tree.
 * @param {string} chassis
 * @param {string|null} [carId] - Garage car to save the read to
 * @param {{scan?: boolean}} [opts] - scan: start the read on arrival
 * @returns {Promise<void>}
 */
async function showEcuTreeChassis(chassis, carId, opts) {
  ecuTreeStopScan();
  const gen = ++ecuTreeGen;
  const car = String(chassis).toUpperCase();
  const cars =
    typeof garageCars === 'function'
      ? garageCars().filter((c) => String(c.chassis).toUpperCase() === car)
      : [];
  let picked = (carId && cars.find((c) => c.id === carId)) || cars[0] || null;
  lastScreen = () => showEcuTreeChassis(car, picked ? picked.id : null);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Control unit tree', fn: showEcuTree },
    { label: dispChassis(car) },
  ]);
  const _mine = screenOwner();
  ecuTreeRouteStamp(car, picked);
  sbLeft.textContent = 'loading tree';
  view.innerHTML = head(
    dispChassis(car),
    'Control unit tree',
    'Every module the chassis can carry, on its bus. Click a box for what the read found and a way into the module.'
  );
  const wrap = document.createElement('div');
  wrap.className = 'tree-wrap';
  wrap.innerHTML =
    `<div class="tree-bar">` +
    `<label class="tree-bar-item"><span class="tree-bar-lbl">Keep under</span><span class="tree-car-slot"></span></label>` +
    `<span class="tree-bar-note"></span>` +
    `<span class="tree-bar-spacer"></span>` +
    `<button type="button" class="btn tree-scan" hidden>Fault scan</button>` +
    `<button type="button" class="btn tree-stop" hidden>Stop</button>` +
    `</div>` +
    `<div class="tree-progress" hidden><i></i></div>` +
    `<div class="tree-canvas"><div class="empty"><span class="loader"></span></div></div>` +
    `<div class="tree-legend-slot"></div>`;
  view.appendChild(wrap);
  const carSlot = wrap.querySelector('.tree-car-slot');
  const note = wrap.querySelector('.tree-bar-note');
  const canvas = wrap.querySelector('.tree-canvas');
  const legendSlot = wrap.querySelector('.tree-legend-slot');
  const scanBtn = wrap.querySelector('.tree-scan');
  const stopBtn = wrap.querySelector('.tree-stop');
  const progress = wrap.querySelector('.tree-progress');

  const [tree, config] = await Promise.all([
    ecuTreeForChassis(car),
    tryApi(
      `/api/chassis/${car}`,
      null,
      canvas,
      `failed to load ${dispChassis(car)}`
    ),
  ]);
  if (gen !== ecuTreeGen || !_mine()) return;
  if (!tree) {
    canvas.innerHTML = `<div class="empty">ISTA has no control unit tree for ${esc(dispChassis(car))}.</div>`;
    sbLeft.textContent = 'no tree';
    return;
  }
  const layout = ecuTreeLayout(tree);
  legendSlot.innerHTML = ecuTreeLegendHtml(layout);

  // Where the read is saved.
  const carOptions = [
    { val: '', label: 'Nowhere (not kept)' },
    ...cars.map((c) => ({
      val: c.id,
      label:
        typeof garageCarLabel === 'function'
          ? garageCarLabel(c)
          : c.label || c.id,
    })),
  ];
  const onPickCar = (v) => {
    picked = cars.find((c) => c.id === v) || null;
    lastScreen = () => showEcuTreeChassis(car, picked ? picked.id : null);
    ecuTreeRouteStamp(car, picked);
    paint();
  };
  if (typeof lookupDropdown === 'function') {
    carSlot.appendChild(
      lookupDropdown(
        'Nowhere (not kept)',
        carOptions,
        picked ? picked.id : '',
        onPickCar
      ).el
    );
  }
  if (!cars.length) carSlot.classList.add('tree-busy');

  /** @type {Map<string, EcuTreeStatus>} */
  let status = new Map();
  /** The read in progress. */
  let live = null;
  /** The read finished on this screen; the only one shown. */
  let done = null;
  const paint = () => {
    const report = live ? live.report : done ? done.report : null;
    status = ecuTreeStatus(tree, report);
    canvas.innerHTML = `<div class="tree-scroll">${ecuTreeSvg(layout, status)}</div>`;
    const n = { ok: 0, faults: 0, silent: 0, unread: 0 };
    for (const s of status.values()) n[s.state]++;
    const counts = `${n.ok + n.faults} answered, ${n.faults} with faults, ${n.silent} not responding`;
    note.textContent = live
      ? `reading${live.text ? `: ${live.text}` : '\u2026'}  ${counts}`
      : done
        ? `${done.stopped ? 'stopped' : 'read'} ${done.at.toLocaleTimeString()}: ${counts}${done.kept ? `, kept under ${done.kept}` : done.unkept ? ', not kept (no Garage car picked)' : ''}`
        : 'press Fault scan to read the car';
    wrap.classList.toggle('tree-live', !!live);
    // Progress against the last scan's size, else the tree's groups.
    progress.hidden = !live;
    if (live) {
      const expected =
        ecuTreeLastScanSize(picked ? picked.id : null) ||
        new Set(layout.boxes.flatMap((b) => b.ecu.groups)).size;
      const sofar = n.ok + n.faults + n.silent;
      const pct = expected
        ? Math.min(100, Math.round((100 * sofar) / expected))
        : 0;
      progress.firstElementChild.style.width = `${pct}%`;
      progress.title = `${sofar} of about ${expected} addresses`;
    }
    sbLeft.textContent = `${layout.boxes.length} modules`;
    sbRight.textContent = tree.series !== car ? `ISTA tree ${tree.series}` : '';
    canvas.querySelectorAll('.tree-box').forEach((g) => {
      const open = () => {
        // The workshop skin handles clicks itself.
        if (typeof istaSkinOn === 'function' && istaSkinOn()) return;
        const key = g.getAttribute('data-key');
        const box = layout.boxes.find((b) => ecuTreeKey(b.ecu) === key);
        if (!box) return;
        const st = status.get(key) || null;
        const hit = ecuTreeModuleRow(box.ecu, config, st && st.module);
        ecuTreeModuleSheet(car, box.ecu, st, hit);
      };
      g.addEventListener('click', open);
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });
    });
  };
  paint();

  // Fault scan: the whole-car read, saved to the picked car.
  const shipped =
    typeof vehicleScriptShipped === 'function' &&
    (await vehicleScriptShipped(car).catch(() => false));
  if (gen !== ecuTreeGen || !_mine()) return;
  const acts = [
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: showEcuTree,
    },
    { key: 'p', label: 'Print', kind: 'print', fn: () => window.print() },
  ];
  const run = () => {
    if (ecuTreeActiveScan || typeof ecuTreeScanStart !== 'function') return;
    live = { report: null, text: '' };
    scanBtn.hidden = true;
    stopBtn.hidden = false;
    carSlot.classList.add('tree-busy');
    paint();
    const handle = ecuTreeScanStart(car, {
      onProgress: (report, text) => {
        if (!live || ecuTreeActiveScan !== handle) return;
        // the scan ends when the tree is left
        if (!_mine()) {
          ecuTreeStopScan();
          return;
        }
        if (report) live.report = report;
        if (text) live.text = text;
        paint();
      },
      onMessage: (title, body) => {
        if (!live || ecuTreeActiveScan !== handle) return;
        if (!_mine()) return;
        live.text = `${title}${body ? `: ${body}` : ''}`;
        paint();
      },
    });
    ecuTreeActiveScan = handle;
    const finish = () => {
      if (ecuTreeActiveScan === handle) ecuTreeActiveScan = null;
      live = null;
      scanBtn.hidden = false;
      stopBtn.hidden = true;
      carSlot.classList.toggle('tree-busy', !cars.length);
    };
    handle.done.then(
      ({ report, lines, cancelled }) => {
        finish();
        if (!_mine()) return;
        const got = report && (report.modules || []).length;
        done = {
          report,
          at: new Date(),
          stopped: !!cancelled,
          kept: '',
          unkept: false,
        };
        if (picked && got && typeof garageAddScan === 'function') {
          garageAddScan(picked.id, { report, lines }, { chassis: car });
          done.kept =
            typeof garageCarLabel === 'function'
              ? garageCarLabel(picked)
              : picked.label || picked.id;
        } else if (got && !picked) done.unkept = true;
        paint();
      },
      (e) => {
        finish();
        if (!_mine()) return;
        paint();
        note.textContent = String((e && e.message) || e);
      }
    );
  };
  if (shipped) {
    scanBtn.hidden = false;
    scanBtn.onclick = run;
    stopBtn.onclick = () => ecuTreeStopScan();
    acts.push({ key: '1', label: 'Fault scan', fn: run });
  }
  setActions(acts);
  if (opts && opts.scan && shipped) run();
}
