/**
 * @file Vehicle identity: reads the car's equipment codes as data, with no
 * DOM, for the coding hub.
 */

/* exported readIdentityCodes */

/**
 * The car's equipment as data.
 * @typedef {object} ViIdentityCodes
 * @property {string[]} codes - SA numbers. Empty means unknown, not no
 *   equipment.
 * @property {Object<string, number>} ci - Coding-index stamps (ZCS cars).
 * @property {FaOrder|null} fa - Parsed order (FA cars).
 * @property {ViReadKeys|null} keys - Coding keys (ZCS cars).
 * @property {boolean} [blank] - Key read back blank.
 * @property {string|null} source - "sgbd:JOB".
 */

/**
 * Reads under way by chassis. A finished read is not kept: the next car on
 * the cable may be another of the same chassis.
 * @type {Map<string, Promise<ViIdentityCodes>>}
 */
const _viCodesCache = new Map();

/**
 * Empty answer: nothing known.
 * @returns {ViIdentityCodes}
 */
function viNoCodes() {
  return { codes: [], ci: {}, fa: null, keys: null, source: null };
}

/**
 * Read the vehicle order (FA) from one master.
 * @param {ViIdentityModule} m - A master with `fa`.
 * @returns {Promise<ViIdentityCodes|null>} null if no order.
 */
async function viCodesFromOrder(m) {
  const d = await api(`/api/ecu/${m.sgbd}/run/${m.faJob.job}`, {
    method: 'POST',
  });
  const text = await viFaText(new Map(flatResults(d.sets)), m.faJob.result);
  if (!text) return null;
  const fa = VehicleIdentity.parseFa(text);
  return {
    codes: VehicleIdentity.saCodesFromFa(fa),
    ci: {},
    fa,
    keys: null,
    source: `${m.sgbd}:${m.faJob.job}`,
  };
}

/**
 * Read the coding key (ZCS) from one master and decode it.
 * @param {ViIdentityModule} m - A master with `zcs`.
 * @param {string} id - Upper-case chassis id.
 * @returns {Promise<ViIdentityCodes|null>} null if no valid key.
 */
async function viCodesFromKey(m, id) {
  const d = await api(`/api/ecu/${m.sgbd}/run/${m.zcsJob.job}`, {
    method: 'POST',
  });
  const keys = viKeysFrom(new Map(flatResults(d.sets)), m.zcsJob.keys);
  if (!keys) return null;
  const eq = VehicleIdentity.saCodesFromZcs(id, keys);
  return {
    codes: eq.codes,
    ci: eq.ci,
    fa: null,
    keys,
    blank: !!eq.blank,
    source: `${m.sgbd}:${m.zcsJob.job}`,
  };
}

/**
 * The car's equipment codes; calls made during a read share it.
 * @param {string|null|undefined} chassisId - Any case.
 * @returns {Promise<ViIdentityCodes>}
 */
async function readIdentityCodes(chassisId) {
  const id = String(chassisId || '').toUpperCase();
  if (_viCodesCache.has(id)) return _viCodesCache.get(id);
  const p = (async () => {
    if (typeof VehicleIdentity === 'undefined') return viNoCodes();
    if (typeof loadTables === 'function') await loadTables();
    let masters;
    try {
      masters = await viIdentityModulesCached(id);
    } catch (e) {
      return viNoCodes();
    }
    if (!masters.length) return viNoCodes();

    // Order first.
    for (const m of masters.filter((x) => x.fa)) {
      try {
        const got = await viCodesFromOrder(m);
        if (got) return got;
      } catch (e) {
        /* try the next master */
      }
    }

    // Then the coding key; a blank key is only a last resort.
    let blankFallback = null;
    for (const m of masters.filter((x) => x.zcs)) {
      try {
        const result = await viCodesFromKey(m, id);
        if (!result) continue;
        if (result.blank || !result.codes.length) {
          if (!blankFallback) blankFallback = result;
          continue;
        }
        return result;
      } catch (e) {
        /* try the next master */
      }
    }
    return blankFallback || viNoCodes();
  })();
  _viCodesCache.set(id, p);
  try {
    return await p;
  } finally {
    _viCodesCache.delete(id);
  }
}
