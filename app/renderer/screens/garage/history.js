/**
 * @file One car's scan history, and a stored scan drawn and printed by the
 * live view's own protocol renderer.
 */

/* exported showGarageCar, showGarageScan, garageViewFor */

/**
 * A stand-in for a running program that the protocol renderer accepts.
 * @param {GarageScan} scan
 * @returns {{view: {report: object, lines: string[]}}}
 */
function garageViewFor(scan) {
  return {
    view: {
      report: (scan && scan.report) || null,
      lines: (scan && scan.lines) || [],
    },
  };
}

/**
 * Removes the Clear buttons from a stored report; it may be of another car.
 * @param {HTMLElement} el
 * @returns {void}
 */
function garageDisarmStoredReport(el) {
  el.querySelectorAll('.quick-clear').forEach((b) => b.remove());
}

/**
 * A scan's headline counts.
 * @param {GarageScan} scan
 * @returns {string}
 */
function garageScanCountsText(scan) {
  const s = scan.summary || garageScanSummary(scan.report);
  if (scan.kind === 'ident')
    return `${s.modules} module${s.modules === 1 ? '' : 's'} answered · ${s.silent} no response`;
  return (
    `${s.withFaults} with faults · ${s.faults} fault${s.faults === 1 ? '' : 's'} · ` +
    `${s.modules} read · ${s.silent} no response`
  );
}

/**
 * One car and its scans, newest first.
 * @param {string} carId
 * @returns {Promise<void>}
 */
async function showGarageCar(carId) {
  const car = garageCar(carId);
  if (!car) return showGarage();
  lastScreen = () => showGarageCar(carId);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Garage', fn: showGarage },
    { label: garageCarLabel(car) },
  ]);
  // The user may leave while this loads.
  const _mine = screenOwner();
  document.body.classList.add('apps-section');
  garageRouteSet(`garage/${carId}`);
  sbLeft.textContent = 'scan history';
  view.innerHTML = head(
    'Garage',
    garageCarLabel(car),
    [garageCarBits(car), car.vin].filter(Boolean).join('  ·  ')
  );

  const scans = garageScans(carId);
  sbRight.textContent = `${scans.length} scan${scans.length === 1 ? '' : 's'}`;

  const notes = garageNotesBox(car);
  view.appendChild(notes);

  // A scan run from here is saved to this car.
  const run = await garageRunBox(car);
  if (run) view.appendChild(run);

  if (!scans.length) {
    const empty = document.createElement('div');
    empty.className = 'garage-empty';
    empty.textContent = run
      ? 'No scans yet. Run a fault scan or an identification read above and it is kept here.'
      : 'No scans yet. Run the whole-car fault or identification read in the module view, then press Save to garage.';
    view.appendChild(empty);
    setActions([
      ...(run ? garageRunActions(car, 0, run) : []),
      garageBackAction(showGarage),
    ]);
    return;
  }

  const wrap = document.createElement('div');
  wrap.className = 'quick-sweep garage-history';
  wrap.innerHTML =
    `<div class="quick-bar"><div class="quick-head">${esc(
      `${scans.length} scan${scans.length === 1 ? '' : 's'}`
    )}</div><div class="quick-bar-btns"></div></div>` +
    `<div class="quick-rows"></div>`;
  const rowsEl = wrap.querySelector('.quick-rows');
  if (!_mine()) return;
  view.appendChild(wrap);

  // Compare the latest two scans of the same kind.
  const pair = garageScanPair(scans);
  if (pair) {
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.textContent =
      pair.to.kind === 'ident'
        ? 'Compare latest identifications'
        : 'Compare latest fault scans';
    btn.onclick = () => showGarageDiff(carId, pair.from.id, pair.to.id);
    wrap.querySelector('.quick-bar-btns').appendChild(btn);
  }

  scans.forEach((scan) => {
    const row = document.createElement('div');
    row.className = 'quick-row garage-scan-row';
    const bad = scan.kind === 'faults' && scan.summary.faults > 0;
    row.classList.add(bad ? 'has-faults' : 'clean');
    row.innerHTML = `
      <span class="quick-ecu">
        <span class="garage-scan-when">${esc(garageDateText(scan.at))}</span>
        <span class="garage-scan-counts">${esc(garageScanCountsText(scan))}</span>
      </span>
      <span class="quick-status">
        <span class="garage-scan-kind">${esc(scan.kind === 'ident' ? 'Ident' : 'Faults')}</span>
        <button type="button" class="btn garage-scan-open">Open</button>
        <span class="garage-scan-share"></span>
        <button type="button" class="garage-scan-del" title="Delete this scan" aria-label="Delete">✕</button>
      </span>`;
    if (typeof garageShareButton === 'function')
      row
        .querySelector('.garage-scan-share')
        .appendChild(garageShareButton(scan, car));
    row.querySelector('.garage-scan-open').onclick = () =>
      showGarageScan(carId, scan.id);
    row.querySelector('.garage-scan-del').onclick = async () => {
      const ok = await confirmDialog({
        title: 'Delete scan',
        body: esc(`Delete the scan from ${garageDateText(scan.at)}?`),
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
      garageRemoveScan(carId, scan.id);
      showGarageCar(carId);
    };
    rowsEl.appendChild(row);
  });

  const acts = [
    {
      key: '1',
      label: 'Open latest',
      fn: () => showGarageScan(carId, scans[0].id),
    },
  ];
  if (pair)
    acts.push({
      key: '2',
      label: 'Compare',
      fn: () => showGarageDiff(carId, pair.from.id, pair.to.id),
    });
  if (run) acts.push(...garageRunActions(car, acts.length, run));
  acts.push(garageBackAction(showGarage));
  if (!_mine()) return;
  setActions(acts);
}

/**
 * Opens the whole-car script for a car and presses a read key; the next save goes to the car.
 * @param {GarageCar} car
 * @param {string|null} menu - The script menu to open.
 * @param {RegExp} pressKey - The key caption to press.
 * @returns {void}
 */
function garageRunScan(car, menu, pressKey) {
  garageScanFor(car.id);
  showVehicleScript(car.chassis, menu, null, pressKey);
}

/** The fault-memory read key caption in INPA's whole-vehicle scripts. */
const GARAGE_FAULT_KEY = /^(FS lesen|Fehlerspeicher lesen|Read fault memory)$/i;

/** The identification key caption on those scripts' main menu. */
const GARAGE_IDENT_KEY = /^(Ident|Identifikation|Identification)$/i;

/**
 * The "Run a scan" row: BMWeb Scanner where supported, else INPA's
 * whole-car script, else null.
 * @param {GarageCar} car
 * @returns {Promise<HTMLDivElement|null>}
 */
async function garageRunBox(car) {
  if (!car.chassis) return null;
  const hasScanner =
    typeof showScanner === 'function' &&
    typeof scannerScansChassis === 'function' &&
    (await scannerScansChassis(car.chassis).catch(() => false));
  const hasScript =
    typeof showVehicleScript === 'function' &&
    typeof vehicleScriptShipped === 'function' &&
    (await vehicleScriptShipped(car.chassis).catch(() => false));
  if (!hasScanner && !hasScript) return null;
  const box = document.createElement('div');
  box.className = 'garage-run';
  box.innerHTML = `
    <span class="garage-run-text">
      <span class="garage-run-title">Run a scan</span>
      <span class="garage-run-note">${esc(
        hasScanner
          ? `BMWeb Scanner asks every control unit on ${dispChassis(car.chassis)}'s diagnostic line; the result is kept here.`
          : `INPA's ${dispChassis(car.chassis)} script reads every module on the cable; the result is kept here.`
      )}</span>
    </span>
    <button type="button" class="btn garage-run-faults">Fault scan</button>
    <button type="button" class="btn garage-run-ident">Identification</button>
    <button type="button" class="btn garage-run-tree" hidden>Control unit tree</button>`;
  box.querySelector('.garage-run-faults').onclick = hasScanner
    ? () => showScanner({ car, scan: true })
    : () => garageRunScan(car, IPO_VEHICLE_FAULT_MENU, GARAGE_FAULT_KEY);
  box.querySelector('.garage-run-ident').onclick = hasScanner
    ? () => showScanner({ car, ident: true })
    : () => garageRunScan(car, null, GARAGE_IDENT_KEY);
  // Shown when the chassis has a control unit tree.
  const treeBtn = box.querySelector('.garage-run-tree');
  if (
    typeof ecuTreeNameFor === 'function' &&
    typeof showEcuTreeChassis === 'function'
  ) {
    ecuTreeNameFor(car.chassis)
      .then((name) => {
        if (!name) return;
        treeBtn.hidden = false;
        treeBtn.onclick = () => showEcuTreeChassis(car.chassis, car.id);
      })
      .catch(() => {});
  }
  return box;
}

/**
 * Action keys that press the run row's buttons.
 * @param {GarageCar} car
 * @param {number} from - Number keys already on the bar.
 * @returns {Array<{key: string, label: string, fn: Function}>}
 */
function garageRunActions(car, from, box) {
  const click = (sel) => () => {
    const b = box && box.querySelector(sel);
    if (b && !b.hidden && !b.disabled) b.click();
  };
  return [
    {
      key: String(from + 1),
      label: 'Fault scan',
      fn: click('.garage-run-faults'),
    },
    {
      key: String(from + 2),
      label: 'Identification',
      fn: click('.garage-run-ident'),
    },
  ];
}

/**
 * The car's notes box, saved on change.
 * @param {GarageCar} car
 * @returns {HTMLDivElement}
 */
function garageNotesBox(car) {
  const box = document.createElement('div');
  box.className = 'garage-notes';
  box.innerHTML = `
    <label class="garage-notes-label" for="garage-notes-input">Notes</label>
    <textarea id="garage-notes-input" class="garage-notes-input" rows="2"
      placeholder="Mileage, work done, anything to remember about this car."></textarea>`;
  const ta = box.querySelector('.garage-notes-input');
  ta.value = car.notes || '';
  ta.onchange = () => garageUpdateCar(car.id, { notes: ta.value });
  return box;
}

/**
 * Shows one stored scan.
 * @param {string} carId
 * @param {string} scanId
 * @returns {Promise<void>}
 */
async function showGarageScan(carId, scanId) {
  const car = garageCar(carId);
  const scan = car && garageScan(carId, scanId);
  if (!scan) return showGarageCar(carId);
  lastScreen = () => showGarageScan(carId, scanId);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Garage', fn: showGarage },
    { label: garageCarLabel(car), fn: () => showGarageCar(carId) },
    { label: garageDateText(scan.at) },
  ]);
  // The user may leave while this loads.
  const _mine = screenOwner();
  document.body.classList.add('apps-section');
  garageRouteSet(`garage/${carId}/${scanId}`);
  sbLeft.textContent = 'saved scan';
  view.innerHTML = head(
    'Garage',
    garageCarLabel(car),
    `${scan.kind === 'ident' ? 'Identification' : 'Fault memories'} · ${garageDateText(scan.at)}`
  );
  sbRight.textContent = garageScanCountsText(scan);

  const body = document.createElement('div');
  view.appendChild(body);
  if (typeof ipoProtocolRender === 'function')
    await ipoProtocolRender(body, garageViewFor(scan));
  garageDisarmStoredReport(body);
  if (typeof garageAttachEnv === 'function')
    await garageAttachEnv(body, scan.report, {
      screensFor:
        typeof garageScreensFor === 'function' ? garageScreensFor : null,
    });

  const bar = body.querySelector('.quick-bar-btns');
  if (bar && typeof garageShareButton === 'function')
    bar.appendChild(garageShareButton(scan, car));

  const scans = garageScans(carId);
  const prev = garagePrevSameKind(scans, scanId);
  const acts = [];
  if (prev)
    acts.push({
      key: '1',
      label: 'Compare previous',
      fn: () => showGarageDiff(carId, prev.id, scanId),
    });
  acts.push({
    key: 'p',
    label: 'Print',
    kind: 'print',
    fn: () => garagePrintScan(car, scan),
  });
  if (typeof garageShareButton === 'function')
    acts.push({
      key: 's',
      label: 'Share',
      fn: () => {
        const b = view.querySelector('.garage-share');
        if (b) b.click();
      },
    });
  acts.push(garageBackAction(() => showGarageCar(carId)));
  if (!_mine()) return;
  setActions(acts);
}

/**
 * Prints one stored scan.
 * @param {GarageCar} car
 * @param {GarageScan} scan
 * @returns {Promise<void>}
 */
function garagePrintScan(car, scan) {
  if (typeof printDoc !== 'function') return Promise.resolve();
  const sections =
    typeof ipoProtocolPrintSections === 'function'
      ? ipoProtocolPrintSections(garageViewFor(scan).view)
      : [];
  return printDoc({
    title: garageCarLabel(car),
    subtitle:
      scan.kind === 'ident' ? 'Identification' : 'Vehicle fault memories',
    meta: [
      ['Read', garageDateText(scan.at)],
      ['VIN', car.vin || '—'],
      ['Chassis', scan.chassis || car.chassis || '—'],
    ],
    sections,
  });
}
