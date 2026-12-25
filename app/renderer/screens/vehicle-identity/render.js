/**
 * @file Vehicle identity: shared presentation helpers (VIN decode via the
 * parts catalogue, one equipment option as a list item).
 */

/* exported viEtkDecode, viOptionItem */

/**
 * Parts-catalogue decode of a VIN, plus gearbox.
 * @typedef {object} ViEtkDecode
 * @property {string} chassis
 * @property {string} body
 * @property {string} model
 * @property {string} [motor]
 * @property {string} mospid - Production variant id.
 * @property {number} [prod] - Build date, YYYYMMDD.
 * @property {string|null} gear - M or A.
 */

/**
 * What one column says about the car.
 * @typedef {object} ViColumnInfo
 * @property {string} chassis
 * @property {string|null} model
 * @property {string|null} body
 * @property {string|null} engine
 * @property {string|null} gearbox
 * @property {string|null} typeKey
 * @property {ZcsEquipment|null} sa - Decoded equipment (ZCS column).
 */

/** Numeric SA codes are shown 4 wide. */
const VI_SA_SHOWN_WIDTH = 4;

/**
 * Decode a VIN (full or short) via the parts catalogue; best effort.
 * @param {string|null} vin
 * @param {string} [chassis] - the chassis the car is known to be
 * @returns {Promise<ViEtkDecode|null>} null also when more than one chassis
 *   uses the number and `chassis` does not settle it
 */
async function viEtkDecode(vin, chassis) {
  if (typeof etk === 'undefined' || !vin) return null;
  try {
    const d = etk.decodeVin(await etk.loadVinIndex(), vin, chassis);
    if (!d || d.others) return null;
    let gear = null;
    {
      try {
        const veh = await etk.loadVehicles();
        const rows = ((veh[d.chassis] || {})[d.body] || {})[d.model] || [];
        const hit = rows.find((r) => r[3] === d.mospid);
        if (hit) gear = hit[1];
      } catch (e) {
        /* no gearbox */
      }
    }
    return { ...d, gear };
  } catch (e) {
    return null;
  }
}

/**
 * One option as a list item: code, English name, coding keyword.
 * @param {string} id - Upper-case chassis id.
 * @param {string} code - SA code.
 * @param {number} date - Build date for the name, 0 for none.
 * @returns {string} <li> HTML.
 */
function viOptionItem(id, code, date) {
  const kw = VehicleIdentity.saLabel(id, code);
  const name = VehicleIdentity.saName(code, date);
  const shown = /^\d+$/.test(String(code))
    ? String(code).padStart(VI_SA_SHOWN_WIDTH, '0')
    : String(code);
  const num = `<span class="mono">&lt;${esc(shown)}&gt;</span>`;
  if (name) {
    return (
      `<li>${num} <span class="vi-opt-name">${esc(name)}</span>` +
      (kw ? ` <span class="vi-opt-kw">${esc(kw)}</span>` : '') +
      `</li>`
    );
  }
  return `<li>${num} ${kw ? esc(kw) : ''}</li>`;
}
