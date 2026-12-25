/**
 * @file The Garage's car list, and adding a car through the shared VIN decoder.
 */

/* exported showGarage, showGarageAdd, garageDateText */

/** How many cars get a number key on the action bar. */
const GARAGE_FKEY_SLOTS = 8;

/** Settings key for the add screen's recent VINs. */
const GARAGE_SAVED_VINS_KEY = 'garageVins';

/**
 * The Back action for Garage screens.
 * @param {() => void} fn
 * @returns {object}
 */
function garageBackAction(fn) {
  return {
    key: 'Escape',
    keyLabel: 'Esc',
    label: 'Back',
    kind: 'back',
    fn,
  };
}

/**
 * An ISO timestamp as a short local date and time.
 * @param {string} iso
 * @returns {string}
 */
function garageDateText(iso) {
  const d = new Date(iso || '');
  if (isNaN(d.getTime())) return '';
  return (
    d.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }) +
    ' ' +
    d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  );
}

/**
 * A car's one-line description: chassis, body, engine, build date.
 * @param {GarageCar} car
 * @returns {string}
 */
function garageCarBits(car) {
  const disp =
    typeof dispChassis === 'function' && car.chassis
      ? dispChassis(car.chassis)
      : car.chassis || '';
  const date =
    String(car.prod || '').length >= 6 && typeof etk !== 'undefined'
      ? etk.etkYearMonth(String(car.prod))
      : String(car.prod || '');
  const body =
    car.body && typeof etk !== 'undefined' ? etk.bodyLabel(car.body) : '';
  return [disp, body, car.motor, date].filter(Boolean).join(' · ');
}

/**
 * The Garage: every saved car, newest first.
 * @returns {Promise<void>}
 */
async function showGarage() {
  lastScreen = showGarage;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Garage' },
  ]);
  document.body.classList.add('apps-section'); // After setCrumbs, which clears it.
  sbLeft.textContent = 'garage';
  view.innerHTML = head(
    'Garage',
    'My Vehicles',
    'Cars you keep, with the scan history read from each.'
  );

  const cars = garageCars();
  const list = document.createElement('div');
  list.className = 'garage-list stagger';
  view.appendChild(list);

  const addCard = document.createElement('button');
  addCard.type = 'button';
  addCard.className = 'lookup-entry garage-add';
  addCard.innerHTML = `
    <span class="lookup-entry-icon">+</span>
    <span class="lookup-entry-text">
      <span class="lookup-entry-title">Add a vehicle</span>
      <span class="lookup-entry-desc">Enter a VIN, or pick the chassis, to keep it here</span>
    </span>
    <span class="lookup-entry-arrow">→</span>`;
  addCard.onclick = () => showGarageAdd();
  list.appendChild(addCard);

  if (!cars.length) {
    const empty = document.createElement('div');
    empty.className = 'garage-empty';
    empty.textContent =
      'No vehicles yet. Add one, then save a whole-car scan to it from the module view.';
    list.appendChild(empty);
  }

  for (const car of cars) list.appendChild(garageCarCard(car));
  stagger(list, 20);
  sbRight.textContent = `${cars.length} vehicle${cars.length === 1 ? '' : 's'}`;

  setActions([
    ...cars.slice(0, GARAGE_FKEY_SLOTS).map((c, i) => ({
      key: String(i + 1),
      label: garageCarLabel(c).split(' ')[0],
      fn: () => showGarageCar(c.id),
    })),
    garageBackAction(showApps),
  ]);
}

/**
 * One car's card.
 * @param {GarageCar} car
 * @returns {HTMLDivElement}
 */
function garageCarCard(car) {
  const scans = garageScans(car.id);
  const last = scans[0];
  const row = document.createElement('div');
  row.className = 'garage-car';
  const faults = last ? last.summary.faults : 0;
  const state = !last
    ? 'no scans yet'
    : `${scans.length} scan${scans.length === 1 ? '' : 's'} · last ${garageDateText(last.at)}`;
  // Markup; the rest of the line is escaped.
  const faultBit =
    last && last.kind === 'faults'
      ? ` · <b class="${faults ? 'garage-bad' : 'garage-good'}">${faults} fault${
          faults === 1 ? '' : 's'
        }</b>`
      : '';
  row.innerHTML = `
    <button type="button" class="garage-car-open">
      <span class="garage-car-name">${esc(garageCarLabel(car))}</span>
      <span class="garage-car-bits">${esc(garageCarBits(car))}</span>
      <span class="garage-car-state">${esc(state)}${faultBit}</span>
      ${car.vin ? `<span class="garage-car-vin mono">${esc(car.vin)}</span>` : ''}
    </button>
    <button type="button" class="garage-car-del" title="Remove this vehicle" aria-label="Remove">✕</button>`;
  row.querySelector('.garage-car-open').onclick = () => showGarageCar(car.id);
  row.querySelector('.garage-car-del').onclick = async () => {
    const n = scans.length;
    const ok = await confirmDialog({
      title: 'Remove vehicle',
      body: esc(
        `Remove ${garageCarLabel(car)}?` +
          (n ? ` Its ${n} saved scan${n === 1 ? '' : 's'} go too.` : '')
      ),
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    garageRemoveCar(car.id);
    showGarage();
  };
  return row;
}

/**
 * Adds a vehicle through the shared VIN decoder.
 * @returns {void}
 */
function showGarageAdd() {
  if (typeof etk === 'undefined') {
    showGarageAddChassis();
    return;
  }
  etk.showVinDecoder({
    eyebrow: 'Garage',
    title: 'Add a Vehicle',
    subtitle:
      'Enter your VIN, or identify the vehicle by series, body and model, to keep it in the garage.',
    crumbs: [
      { label: 'Vehicles', fn: showChassis },
      { label: 'Apps', fn: showApps },
      { label: 'Garage', fn: showGarage },
      { label: 'Add' },
    ],
    back: showGarage,
    savedKey: GARAGE_SAVED_VINS_KEY,
    openLabel: (disp) => `Keep this ${disp} in the garage →`,
    onResolve: (hit) => {
      const car = garageAddCar(garageCarFromHit(hit));
      showGarageCar(car.id);
    },
  });
}

/**
 * Fallback add screen without a VIN index: pick a chassis.
 * @returns {Promise<void>}
 */
async function showGarageAddChassis() {
  lastScreen = showGarageAddChassis;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Garage', fn: showGarage },
    { label: 'Add' },
  ]);
  // The user may leave while this loads.
  const _mine = screenOwner();
  document.body.classList.add('apps-section');
  sbLeft.textContent = 'add vehicle';
  view.innerHTML = head(
    'Garage',
    'Add a Vehicle',
    'Pick the chassis to keep in the garage.'
  );
  setActions([garageBackAction(showGarage)]);
  const ids = (await tryApi('/api/chassis', null, view)) || [];
  const grid = document.createElement('div');
  grid.className = 'chassis-grid stagger';
  for (const id of ids) {
    const card = document.createElement('div');
    card.className = 'chassis-card';
    card.innerHTML = `
      <div class="chassis-code">${esc(dispChassis(id))}</div>
      <div class="chassis-tag">${CHASSIS_TAG[id] || 'BMW'}</div>
      <div class="chassis-arrow">→</div>`;
    card.onclick = () => {
      const car = garageAddCar({ chassis: id, label: dispChassis(id) });
      showGarageCar(car.id);
    };
    grid.appendChild(card);
  }
  if (!_mine()) return;
  view.appendChild(grid);
  stagger(grid, 18);
}

// The top bar's Garage button.
if (typeof document !== 'undefined' && document.getElementById) {
  const garageBtn = document.getElementById('garage-btn');
  if (garageBtn) garageBtn.onclick = () => showGarage();
}
