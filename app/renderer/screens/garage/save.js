/**
 * @file Saves a live whole-car read to the Garage: automatically when the
 * car's VIN is known, else through a Save button on the report.
 */

/* exported garageOfferSave, garageVinFromView */

/** The protocol header line carrying the VIN. */
const GARAGE_VIN_LINE_RE =
  /^\s*(?:Fg-Nummer|Fahrgestellnummer|VIN)\s*:\s*(.+)$/i;

/** A full VIN or its 7-character short form; blanks and words do not pass. */
const GARAGE_VIN_SHAPE_RE = /^(?=.*\d)(?!(.)\1*$)[A-Z0-9]{7,17}$/;

/**
 * The VIN a finished read reported, from module idents or the protocol header.
 * @param {object} view - {report, lines}
 * @returns {string} '' when none.
 */
function garageVinFromView(view) {
  const v = view || {};
  for (const m of (v.report && v.report.modules) || []) {
    const id = m.ident || {};
    const raw = id.FG_NR || id.AIF_FG_NR || id.VIN;
    const s = String(raw == null ? '' : raw)
      .trim()
      .toUpperCase();
    if (GARAGE_VIN_SHAPE_RE.test(s)) return s;
  }
  for (const line of v.lines || []) {
    const m = GARAGE_VIN_LINE_RE.exec(String(line));
    if (!m) continue;
    // The VIN is the line's first word.
    const s = m[1].trim().split(/\s+/)[0].toUpperCase();
    if (GARAGE_VIN_SHAPE_RE.test(s)) return s;
  }
  return '';
}

/**
 * Saves the drawn report to a known car, or adds a Save button.
 * @param {HTMLElement} el - Where the report was drawn.
 * @param {object} view - {report, lines}
 * @param {object} [ecu] - For its chassis.
 * @returns {void}
 */
function garageOfferSave(el, view, ecu) {
  const rep = view && view.report;
  if (!rep || !(rep.modules || []).length) return;
  const bar = el.querySelector('.quick-bar-btns');
  if (!bar || bar.querySelector('.garage-save')) return;

  const chassis = (ecu && ecu.chassis) || '';
  const vin = garageVinFromView(view);
  const known = vin ? garageFindByVin(vin) : null;

  const btn = document.createElement('button');
  btn.className = 'btn garage-save';
  bar.appendChild(btn);

  /**
   * Turns the button into a link to the saved scan.
   * @param {GarageCar} car
   * @param {GarageScan} scan
   * @returns {void}
   */
  const kept = (car, scan) => {
    btn.textContent = `Saved to ${garageCarLabel(car)}`;
    btn.title = 'Open this scan in the garage';
    btn.onclick = () => showGarageScan(car.id, scan.id);
  };

  // A read started from a car's page goes to that car, unless the VIN differs.
  const target = garageScanTarget(vin);
  if (target) {
    const scan = garageAddScan(target.id, view, { chassis });
    if (scan) {
      if (vin && !target.vin) garageUpdateCar(target.id, { vin });
      garageScanTargetClear();
      kept(garageCar(target.id) || target, scan);
      return;
    }
  }

  if (known) {
    const scan = garageAddScan(known.id, view, { chassis });
    if (scan) {
      kept(known, scan);
      return;
    }
  }

  btn.textContent = 'Save to garage';
  btn.onclick = async () => {
    const car = await garagePickCar({ vin, chassis });
    if (!car) return;
    const scan = garageAddScan(car.id, view, { chassis });
    if (scan) kept(car, scan);
  };
}

/**
 * Asks which car the read belongs to, or adds a new one.
 * @param {{vin: string, chassis: string}} ctx
 * @returns {Promise<GarageCar|null>}
 */
async function garagePickCar(ctx) {
  const cars = garageCars();
  const addLabel = ctx.vin
    ? `Add a new vehicle (${ctx.vin})`
    : 'Add a new vehicle';
  if (!cars.length) {
    const ok = await confirmDialog({
      title: 'Save to garage',
      body: esc(
        ctx.vin
          ? `Keep this read against a new vehicle, ${ctx.vin}?`
          : 'The garage is empty. Keep this read against a new vehicle?'
      ),
      confirmLabel: 'Add vehicle',
    });
    return ok ? garageNewCarFrom(ctx) : null;
  }
  const choice = await garageCarDialog([
    ...cars.map((c) => ({
      value: c.id,
      label: garageCarLabel(c),
      note: c.vin || garageCarBits(c),
    })),
    { value: '_new', label: addLabel, note: '' },
  ]);
  if (!choice) return null;
  if (choice === '_new') return garageNewCarFrom(ctx);
  return garageCar(choice);
}

/**
 * Picks one car from a list.
 * @param {{value: string, label: string, note: string}[]} options
 * @returns {Promise<string|null>}
 */
function garageCarDialog(options) {
  return new Promise((resolve) => {
    const { overlay, close } = openModal(
      `
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-title">Save to garage</div>
        <div class="modal-body">Which vehicle is this?</div>
        <div class="garage-pick">
          ${options
            .map(
              (o) =>
                `<button type="button" class="garage-pick-row" data-v="${esc(o.value)}">` +
                `<span class="garage-pick-name">${esc(o.label)}</span>` +
                (o.note
                  ? `<span class="garage-pick-note mono">${esc(o.note)}</span>`
                  : '') +
                `</button>`
            )
            .join('')}
        </div>
        <div class="modal-actions">
          <button class="btn modal-cancel">Cancel<span class="modal-key">Esc</span></button>
        </div>
      </div>`,
      { onClose: resolve, backdropValue: null }
    );
    overlay
      .querySelectorAll('.garage-pick-row')
      .forEach((b) => (b.onclick = () => close(b.dataset.v)));
    overlay.querySelector('.modal-cancel').onclick = () => close(null);
  });
}

/**
 * Adds the car a read identified, decoding its VIN for the model.
 * @param {{vin: string, chassis: string}} ctx
 * @returns {Promise<GarageCar>}
 */
async function garageNewCarFrom(ctx) {
  /** @type {object} */
  let entry = { vin: ctx.vin, chassis: ctx.chassis };
  if (ctx.vin && typeof etk !== 'undefined') {
    try {
      const hit = etk.decodeVin(await etk.loadVinIndex(), ctx.vin, ctx.chassis);
      // A number other chassis use too keeps the chassis that was read.
      if (hit && !hit.others) {
        hit.vin = ctx.vin;
        entry = garageCarFromHit(hit);
      }
    } catch (e) {
      // No VIN index: keep the chassis only.
    }
  }
  if (!entry.chassis) entry.chassis = ctx.chassis;
  return garageAddCar(entry);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { garageVinFromView };
}
