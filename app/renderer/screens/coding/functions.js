/**
 * @file One module's DATEN functions for a car: variant pick by coding index,
 * user overlay, block names, and the write guard.
 *
 * - Never write from a view whose coding index did not resolve.
 */

/**
 * A module's function list, with its resolution as non-enumerable properties.
 * @typedef {DatenField[] & {codingIsResolved: boolean, codingIndex: number|null, codingVariants: string[]}} FunctionList
 */

/**
 * Does a variant key ("C06" or "C06+C07") contain coding index n?
 * @param {string} key
 * @param {number} n
 * @returns {boolean}
 */
function variantHasCI(key, n) {
  // the extension is the index in hex (C34 = 52)
  return String(key)
    .split('+')
    .some((k) => {
      const m = /^C([0-9A-F]{2})$/i.exec(k.trim());
      return !!m && parseInt(m[1], 16) === n;
    });
}

/**
 * The variant keys that serve a coding index, by index list or file extension.
 * @param {DatenMapEntry} daten
 * @param {string} chKey - chassis key
 * @param {number} ci - coding index
 * @returns {string[]} one key unless the data is ambiguous
 */
function variantsForCI(daten, chKey, ci) {
  const keys = Object.keys((daten.chassis && daten.chassis[chKey]) || {});
  const lay = (daten.layout && daten.layout[chKey]) || {};
  const listed = keys.filter(
    (k) => lay[k] && Array.isArray(lay[k].index) && lay[k].index.includes(ci)
  );
  return listed.length ? listed : keys.filter((k) => variantHasCI(k, ci));
}

/**
 * Block names per "sgbd:block", cached for the session.
 * @type {Map<string, {name: string, en: string}|null>}
 */
const _blockNameCache = new Map();

/**
 * BMW's name for a coding block. Synchronous; needs moduleFunctions first.
 * @param {string} sgbd
 * @param {number|null|undefined} block
 * @returns {{name: string, en: string}|null} null when the module has no block table
 */
function blockName(sgbd, block) {
  if (block == null) return null;
  const key = `${sgbd}:${block}`;
  if (_blockNameCache.has(key)) return _blockNameCache.get(key);
  const map = (typeof window !== 'undefined' && window.BMW_DATEN_MAP) || null;
  const entry = map && map[String(sgbd).toLowerCase()];
  const raw = entry && entry.blocks && entry.blocks[String(block)];
  const out = raw
    ? { name: raw, en: typeof datI18n === 'function' ? datI18n(raw) : '' }
    : null;
  _blockNameCache.set(key, out);
  return out;
}

/**
 * One module's DATEN functions for a chassis: the variant for the coding
 * index, else the union of all (reference only, never written).
 * @param {string} chassisId
 * @param {string} sgbd
 * @param {number|null} [ci] - the car's coding index
 * @param {string[]|null} [saCodes] - drops fields the equipment rules out
 * @param {object|null} [file] - the coding file; else looked up by SGBD name
 * @returns {Promise<FunctionList>}
 */
async function moduleFunctions(
  chassisId,
  sgbd,
  ci = null,
  saCodes = null,
  file = null
) {
  const daten =
    file || (typeof datenFor === 'function' ? await datenFor(sgbd) : null);
  const byKey = new Map();
  let resolved = false; // ci picked its variants
  let variants = [];
  let layout = null; // memory layout and named blocks

  if (daten) {
    const chId = String(chassisId || '').toUpperCase();
    const chassis =
      daten.chassis[chId] || daten.chassis[Object.keys(daten.chassis)[0]];
    if (chassis) {
      const keys = Object.keys(chassis);
      const chKey = daten.chassis[chId] ? chId : Object.keys(daten.chassis)[0];
      const pick = ci != null ? variantsForCI(daten, chKey, ci) : [];
      const use = pick.length ? pick : keys; // matched index, else all
      // only a matched index gives this ECU's addresses
      resolved = pick.length > 0;
      variants = use.slice();
      // a single variant carries its layout for the write
      if (resolved && use.length === 1) {
        layout =
          (daten.layout &&
            daten.layout[chKey] &&
            daten.layout[chKey][use[0]]) ||
          null;
      }
      for (const vk of use) {
        for (const f of chassis[vk]) {
          const key = `${f.block || 0}:${f.word || 0}:${f.byte || 0}:${f.mask || 0}`;
          if (!byKey.has(key)) {
            byKey.set(key, f);
          }
        }
      }
    }
  }

  let fns = [...byKey.values()];

  // user overlay for this variant
  if (typeof CodingCustom !== 'undefined' && variants.length) {
    fns = CodingCustom.mergeCustom(fns, sgbd, chassisId, variants.join('+'));
  }

  if (saCodes && typeof CodingZcs !== 'undefined' && CodingZcs.matchesAsw) {
    fns = fns.filter((f) => CodingZcs.matchesAsw(f, saCodes));
  }

  Object.defineProperty(fns, 'codingIsResolved', { value: resolved });
  Object.defineProperty(fns, 'codingIndex', { value: ci });
  Object.defineProperty(fns, 'codingVariants', { value: variants });
  Object.defineProperty(fns, 'codingLayout', { value: layout });
  // only coding blocks are editable; manufacturer and reserved are shown only
  const locked = new Set();
  const kinds = ((layout && layout.groups) || []).filter((g) => g[4]);
  if (kinds.length) {
    const coding = kinds.filter((g) => g[4] === 'coding');
    for (const f of fns) {
      if (f.custom) continue;
      const start = f.word || 0;
      const end = start + (f.byte || 1);
      const inside = coding.some(
        ([, at, len, block]) =>
          (block || 0) === (f.block || 0) && start >= at && end <= at + len
      );
      if (!inside) locked.add(f.name);
    }
  }
  Object.defineProperty(fns, 'codingLocked', { value: locked });
  return /** @type {FunctionList} */ (fns);
}

/**
 * The coding description for a dispatcher write; null unless one resolved
 * variant with a known layout.
 * @param {FunctionList} fns - from moduleFunctions()
 * @returns {{fields: object[], groups: object[], codingIndex: number[], typ: string}|null}
 */
function codingCabdOf(fns) {
  const lay = fns && fns.codingLayout;
  if (!lay || !fns.codingIsResolved) return null;
  return {
    // BMW's rows only, no user overlay
    fields: fns
      .filter((f) => !f.custom)
      .map((f) => ({
        name: f.name,
        word: f.word || 0,
        byte: f.byte || 1,
        block: f.block || 0,
        mask: f.mask,
        masks: f.masks,
      })),
    groups: (lay.groups || []).map(([name, start, length, block, kind]) => ({
      name,
      start,
      length,
      block: block || 0,
      kind: kind || null,
    })),
    // unused bits and their fill value, when present
    ...(Array.isArray(lay.own)
      ? {
          own: lay.own.map(([block, start, length, masks]) => ({
            block: block || 0,
            start,
            length,
            masks,
          })),
        }
      : {}),
    ...(Array.isArray(lay.fill)
      ? {
          fill: lay.fill.map(([block, start, length, masks, values]) => ({
            block: block || 0,
            start,
            length,
            masks,
            values,
          })),
        }
      : {}),
    codingIndex: lay.index || [],
    typ: lay.typ || 'FREI',
  };
}

/**
 * Refuse to write unless the view is provably this ECU's layout.
 * @param {string} sgbd
 * @param {FunctionList|null} fns
 * @param {CodeableModule|null|undefined} mod - for the variant check
 * @returns {void}
 * @throws {Error} when the variant or coding index is not confirmed
 */
function assertResolvedForWrite(sgbd, fns, mod) {
  // Refuse an unconfirmed variant unless the coding script's SGBD is exactly
  // the one the bus named.
  const variant = mod && mod._codingVariant;
  const src = mod && mod.source;
  const named = String((mod && mod._variantVia) || '').toLowerCase();
  const agreed =
    variant === 'unbuilt' &&
    !!named &&
    !!src &&
    src.route === 'script' &&
    String(src.sgbd || '').toLowerCase() === named;
  if ((variant === 'unverified' || variant === 'unbuilt') && !agreed) {
    throw new Error(
      `refusing to write ${sgbd}: nothing confirmed this is the variant ` +
        `fitted. ${mod.label || sgbd} shares diagnostic address ` +
        `${mod.group || '?'} with other modules, and a coding write is a ` +
        `delta against the layout of whichever one answers. ` +
        (variant === 'unbuilt'
          ? `The car named ${named || 'another variant'}` +
            (src && src.sgbd
              ? `, but its coding is selected for ${src.sgbd}.`
              : ', and no coding source for it is known.')
          : `Reconnect and re-read so the address group can identify itself.`)
    );
  }
  if (fns && fns.codingIsResolved) return;
  const ci = fns ? fns.codingIndex : null;
  const vs = (fns && fns.codingVariants) || [];
  throw new Error(
    `refusing to write ${sgbd}: coding index unresolved` +
      (ci == null
        ? ' (the scan did not report one)'
        : ` (C${String(ci).padStart(2, '0')} matches no shipped variant)`) +
      (vs.length > 1 ? `; showing a union of ${vs.join(', ')}` : '') +
      '. Addresses move between coding indices, so this view is a reference ' +
      'only -- re-scan with the ECU connected to resolve its index.'
  );
}

// Shared with the other coding screens.
if (typeof window !== 'undefined') {
  window.variantHasCI = variantHasCI;
  window.variantsForCI = variantsForCI;
  window.blockName = blockName;
  window.moduleFunctions = moduleFunctions;
  window.codingCabdOf = codingCabdOf;
  window.assertResolvedForWrite = assertResolvedForWrite;
}
