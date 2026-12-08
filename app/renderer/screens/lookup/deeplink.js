/**
 * @file Shareable fault links (?dtc=, &sgbd=, &n= in the URL) and the rule
 * for picking a fault's ECU-variant record by module.
 */

/* exported setDtcParam, getDtcParam, lookupVariantsFor, lookupPickVariant */

/**
 * The parts of a shared fault link.
 * @typedef {object} LookupDtcLink
 * @property {string} hex - the fault code, upper-cased
 * @property {string} sgbd - the module it was shared from ('' if none)
 * @property {string} name - the row label the sender saw ('' if none)
 */

/**
 * Put an open fault in the URL without a history entry, or clear it.
 * @param {string|null} hex - the fault code, or null to clear
 * @param {string} [sgbd] - the module
 * @param {string} [name] - the row's label
 * @returns {void}
 */
function setDtcParam(hex, sgbd, name) {
  try {
    const u = new URL(location.href);
    if (hex) {
      u.searchParams.set('dtc', String(hex).toUpperCase());
      if (sgbd) u.searchParams.set('sgbd', String(sgbd));
      else u.searchParams.delete('sgbd');
      // the label cannot be rebuilt from dtc and sgbd
      if (name) u.searchParams.set('n', String(name));
      else u.searchParams.delete('n');
    } else {
      u.searchParams.delete('dtc');
      u.searchParams.delete('sgbd');
      u.searchParams.delete('n');
    }
    history.replaceState(history.state, '', u.href);
  } catch (e) {
    /* best effort */
  }
}

/**
 * The shared fault link in the current URL, if any.
 * @returns {LookupDtcLink|null}
 */
function getDtcParam() {
  try {
    const p = new URLSearchParams(location.search);
    const dtc = p.get('dtc');
    return dtc
      ? {
          hex: dtc.toUpperCase(),
          sgbd: p.get('sgbd') || '',
          name: p.get('n') || '',
        }
      : null;
  } catch (e) {
    return null;
  }
}

/**
 * The ISTA variant records of a fault code; [] when not loaded.
 * @param {string} code
 * @returns {FaultMetaVariant[]}
 */
function lookupVariantsFor(code) {
  return (
    (typeof variantsForHex === 'function' ? variantsForHex(code) : []) || []
  );
}

/**
 * Pick the one variant record for a module: exact sgbd, sgbd-family prefix
 * (ms_s65 -> ms_s65_2), exact name (when given), else the first record.
 * @param {FaultMetaVariant[]} variants
 * @param {string} sgbd - the wanted module ('' = any)
 * @param {string|null} [name] - row label to match, or null to skip
 * @returns {FaultMetaVariant|null} null only when there are no records
 */
function lookupPickVariant(variants, sgbd, name) {
  const wantSgbd = (sgbd || '').toLowerCase();
  const famKey = wantSgbd.replace(/[^a-z0-9]/g, '');
  const wantName = name == null ? null : name.trim().toLowerCase();
  return (
    variants.find((v) => (v.sgbd || '').toLowerCase() === wantSgbd) ||
    variants.find((v) => {
      const s = (v.sgbd || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      return famKey && (s.startsWith(famKey) || famKey.startsWith(s));
    }) ||
    (wantName != null
      ? variants.find((v) => (v.name || '').trim().toLowerCase() === wantName)
      : null) ||
    variants[0] ||
    null
  );
}
