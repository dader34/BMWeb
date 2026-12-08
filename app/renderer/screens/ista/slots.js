/**
 * @file The vehicle's control units, one per slot.
 *
 * A slot is one bus map box or diagnostic group; the config's SGBDs under it
 * are candidates, of which the newest scans say which is fitted.
 */

/* exported istaSlots istaSlotFor istaSlotIdent */

/**
 * One control unit slot.
 * @typedef {object} IstaSlot
 * @property {string} id - box, group or sgbd key
 * @property {string} group - diagnostic group, or ''
 * @property {string} section - config section
 * @property {object|null} box - bus map box, if any
 * @property {string} abbr
 * @property {string} name
 * @property {object[]} candidates - config ECUs that could fill it
 * @property {object|null} ecu - the identified candidate
 * @property {string} state - ok | faults | silent | unread
 * @property {number} faults
 * @property {object|null} ident - identification read result
 * @property {string} sgbd - identified variant, or ''
 */

/**
 * Every identification a scan captured, by the sgbd that answered.
 * @param {object|null} report - a stored scan's report
 * @returns {Map<string, object>} lower-case sgbd to ident
 */
function istaSlotIdent(report) {
  const out = new Map();
  for (const m of (report && report.modules) || []) {
    if (!m.ident) continue;
    for (const key of [m.sgbd, m.via])
      if (key) out.set(String(key).toLowerCase(), m.ident);
  }
  return out;
}

/**
 * A chassis's control units, one per slot, with what the newest scans found.
 * @param {object|null} config - the chassis config
 * @param {object|null} faults - newest fault scan report
 * @param {object|null} ident - newest identification scan report
 * @returns {IstaSlot[]} in config order
 */
function istaSlots(config, faults, ident, tree) {
  /** @type {Map<string, IstaSlot>} */
  const slots = new Map();

  // Groups under one bus map box share it.
  /** @type {Map<string, object>} */
  const boxOf = new Map();
  for (const box of (tree && tree.ecus) || [])
    for (const g of box.groups || [])
      if (g) boxOf.set(String(g).toLowerCase(), box);

  for (const sec of (config && config.sections) || [])
    for (const ecu of sec.ecus || []) {
      const group = String(ecu.group || '');
      const box = group ? boxOf.get(group.toLowerCase()) || null : null;
      // Key by box, else group, else the ECU itself.
      const id = box
        ? `@${box.name}@${box.addr}`
        : String(group || ecu.sgbd || ecu.code || '').toUpperCase();
      if (!id) continue;
      if (!slots.has(id))
        slots.set(id, {
          id,
          group: group.toUpperCase(),
          section: sec.name || '',
          box,
          abbr: '',
          name: '',
          candidates: [],
          ecu: null,
          state: 'unread',
          faults: 0,
          ident: null,
          sgbd: '',
        });
      slots.get(id).candidates.push(ecu);
    }

  const identBy = istaSlotIdent(ident);
  const faultBy = new Map();
  /** group or sgbd -> the variant the car answered as */
  const variantBy = new Map();
  for (const m of [
    ...((ident && ident.modules) || []),
    ...((faults && faults.modules) || []),
  ])
    for (const key of [m.sgbd, m.via])
      if (key && m.sgbd) variantBy.set(String(key).toLowerCase(), m.sgbd);
  for (const m of (faults && faults.modules) || [])
    for (const key of [m.sgbd, m.via])
      if (key)
        faultBy.set(String(key).toLowerCase(), {
          state: (m.codes || []).length ? 'faults' : 'ok',
          n: (m.codes || []).length,
        });
  const silentBy = new Set();
  for (const s of (faults && faults.silent) || [])
    if (s.target) silentBy.add(String(s.target).toLowerCase());

  for (const slot of slots.values()) {
    // Match what answered by any of the slot's group names, then by sgbd.
    const names = [
      String(slot.group || ''),
      ...((slot.box && slot.box.groups) || []),
    ]
      .map((g) => String(g || '').toLowerCase())
      .filter(Boolean);
    const group =
      names.find((g) => identBy.has(g) || faultBy.has(g) || silentBy.has(g)) ||
      String(slot.group || '').toLowerCase();
    const byGroup =
      group &&
      (identBy.has(group) || faultBy.has(group) || silentBy.has(group));
    const hit =
      slot.candidates.find((c) => {
        const key = String(c.sgbd || '').toLowerCase();
        return identBy.has(key) || faultBy.has(key) || silentBy.has(key);
      }) || (byGroup ? slot.candidates[0] || null : null);
    if (hit) {
      slot.ecu = hit;
      slot.sgbd = hit.sgbd || '';
      // The read is filed under the variant, else the group.
      const own = String(hit.sgbd || '').toLowerCase();
      const key =
        identBy.has(own) || faultBy.has(own) || silentBy.has(own) ? own : group;
      slot.ident = identBy.get(key) || null;
      const f = faultBy.get(key);
      if (f) {
        slot.state = f.state;
        slot.faults = f.n;
      } else if (silentBy.has(key)) {
        slot.state = 'silent';
      } else if (slot.ident) {
        // Present, but fault memory not read.
        slot.state = 'unread';
      }
      slot.abbr = hit.code || hit.sgbd || slot.id;
      slot.name = hit.label || hit.sgbd || slot.id;
      // The car's answered variant beats the config's.
      const said = variantBy.get(key);
      if (said) slot.sgbd = said;
    } else {
      // Unidentified: use the family name, never guess a candidate.
      slot.abbr = istaSlotFamilyAbbr(slot);
      slot.name = istaSlotFamilyName(slot);
    }
  }
  return [...slots.values()];
}

/**
 * An unidentified slot's abbreviation: the box name, a sole candidate's, else
 * the group.
 * @param {IstaSlot} slot
 * @returns {string}
 */
function istaSlotFamilyAbbr(slot) {
  if (slot.box && slot.box.name) return slot.box.name;
  if (slot.candidates.length === 1)
    return slot.candidates[0].code || slot.candidates[0].sgbd || slot.id;
  return slot.group || slot.id;
}

/**
 * An unidentified slot's name.
 * @param {IstaSlot} slot
 * @returns {string}
 */
function istaSlotFamilyName(slot) {
  if (slot.candidates.length === 1)
    return slot.candidates[0].label || slot.candidates[0].sgbd || slot.id;
  // The candidates' shared label prefix if it ends on a word boundary, else
  // the section.
  const labels = slot.candidates.map((c) => c.label || c.sgbd || '');
  const first = labels[0] || '';
  let n = first.length;
  for (const l of labels.slice(1)) {
    let i = 0;
    while (i < n && i < l.length && first[i] === l[i]) i++;
    n = i;
  }
  const cut = first.slice(0, n);
  const whole =
    n === first.length || /[\s/,-]/.test(first.charAt(n) || '')
      ? cut.replace(/[\s/,-]+$/, '')
      : '';
  if (whole.length >= 3) return whole;
  return slot.section || slot.group || slot.id;
}

/**
 * The slot one sgbd belongs to.
 * @param {IstaSlot[]} slots - from istaSlots
 * @param {string} sgbd
 * @returns {IstaSlot|null}
 */
function istaSlotFor(slots, sgbd) {
  const want = String(sgbd || '').toLowerCase();
  if (!want) return null;
  return (
    (slots || []).find((s) =>
      (s.candidates || []).some(
        (c) => String(c.sgbd || '').toLowerCase() === want
      )
    ) || null
  );
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    istaSlots,
    istaSlotFor,
    istaSlotIdent,
    istaSlotFamilyAbbr,
    istaSlotFamilyName,
  };
}
