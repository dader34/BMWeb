/**
 * @file Finds a module's coding the way NCS Expert does: module slot, then its
 * coding index, then the selection table row, then the coding file. Never by
 * matching names.
 */

/* exported ncsSlots, ncsCarSlots, ncsReadSlot, ncsDatenFile */
/* global loadTables, loadSget, codingScriptIndex, webCodingReadJob,
   webFetchJson, moduleFunctions, codingCabdOf, codingReadImage,
   api, flatResults, CodingSelect */

/** @type {Map<string, Promise<object|null>>} chassis -> its coding files */
const _ncsDaten = new Map();

/**
 * A chassis's coding files; their English labels join the shared dictionary.
 * @param {string} chassis
 * @returns {Promise<object|null>} {modules, i18n}, or null when not shipped
 */
function ncsDatenFile(chassis) {
  const ch = String(chassis || '').toUpperCase();
  if (!_ncsDaten.has(ch)) {
    _ncsDaten.set(
      ch,
      webFetchJson(`data/daten/${ch}.json`)
        .then((d) => {
          if (d && d.i18n && typeof window !== 'undefined')
            window.BMW_DATEN_I18N = {
              ...d.i18n,
              ...(window.BMW_DATEN_I18N || {}),
            };
          return d || null;
        })
        .catch(() => null)
    );
  }
  return _ncsDaten.get(ch);
}

/**
 * The chassis's module slots, in order.
 * @param {string} chassis
 * @returns {Promise<Array<{umrsg: string, sgbd: string, asw: string,
 *   zcs: boolean, fa: boolean, files: string[]}>>}
 */
async function ncsSlots(chassis) {
  if (typeof loadTables === 'function') await loadTables();
  if (typeof loadSget === 'function') await loadSget();
  const ch = String(chassis || '').toUpperCase();
  const t = (typeof window !== 'undefined' && window.BMW_TABLES) || {};
  const sgfam = (t[ch] && t[ch].sgfam) || {};
  const all = (typeof window !== 'undefined' && window.BMW_SGET) || {};
  const rows = (all[ch] && (all[ch].rows || all[ch])) || [];
  return Object.entries(sgfam).map(([umrsg, r]) => ({
    umrsg,
    sgbd: String(r.cabd || '').toLowerCase(),
    asw: String(r.asw || '').toUpperCase(),
    zcs: !!r.zcs,
    fa: !!r.fa,
    // coding files this slot can route to
    files: [
      ...new Set(
        rows
          .filter((x) => String(x.UMRSG).toUpperCase() === umrsg)
          .map((x) => String(x.SGNAME).toUpperCase())
      ),
    ],
  }));
}

/**
 * The slots this car has, as NCS Expert lists them once a ZCS or FA is
 * loaded: a slot stays when one of its selection rows holds for the car's
 * equipment, and names the coding file that row gives.
 * - No ZCS or FA, or no equipment from them: every slot, as ncsSlots.
 * @param {string} chassis
 * @param {{zcs?: object|null, fa?: string|object|null}|null} car
 * @returns {Promise<{slots: Array<object>, filtered: boolean,
 *   source: string|null}>} source: 'FA' or 'ZCS' when filtered
 */
async function ncsCarSlots(chassis, car) {
  const all = await ncsSlots(chassis);
  const S =
    (typeof window !== 'undefined' && window.CodingSelect) ||
    (typeof CodingSelect !== 'undefined' ? CodingSelect : null);
  const unfiltered = { slots: all, filtered: false, source: null };
  if (!S || !car || (!car.zcs && !car.fa)) return unfiltered;
  const eq = S.carEquipment(chassis, {
    zcs: car.zcs || null,
    fa: car.fa || null,
  });
  if (!eq || !eq.ids || !eq.ids.length) return unfiltered;
  const slots = [];
  for (const slot of all) {
    const got = S.resolveSlot(chassis, slot.umrsg, eq.ids);
    if (!got) continue;
    const file = String(got.sgname || '').toUpperCase();
    slots.push({ ...slot, files: file ? [file] : slot.files, select: got });
  }
  // nothing holds: the equipment was not understood, so hide nothing
  if (!slots.length) return unfiltered;
  return { slots, filtered: true, source: eq.source };
}

/**
 * The module's coding index, read through its coding script.
 * @param {object} slot - from ncsSlots
 * @param {string} dispatchKey - script file
 * @returns {Promise<{text: string, why: string}>} text '' when unread, with why
 */
async function ncsCodingIndex(slot, dispatchKey) {
  try {
    const r = await webCodingReadJob(slot.sgbd, {
      dispatchKey,
      jobname: 'CODIERINDEX_LESEN',
    });
    const v = String((r.pars && r.pars.CODIERINDEX) || '').trim();
    if (r.ok && v) return { text: v.padStart(2, '0').toUpperCase(), why: '' };
    // no such job in the script: use the SGBD's IDENT
    const d = await api(`/api/ecu/${slot.sgbd}/run/IDENT`, { method: 'POST' });
    const got = new Map(flatResults(d.sets));
    const t = String(got.get('ID_COD_INDEX') || '').trim();
    if (t) return { text: t.padStart(2, '0').toUpperCase(), why: '' };
    return { text: '', why: r.info || 'the module returned no coding index' };
  } catch (e) {
    return { text: '', why: String((e && e.message) || e) };
  }
}

/**
 * Read one slot: index, selection-table row, coding file, then coding image.
 * @param {string} chassis
 * @param {object} slot - from ncsSlots
 * @param {{image?: boolean}} [opts] - `image: false` stops once the file is known
 * @returns {Promise<{fns: object[], image: object|null, source: object,
 *   ci: number|null, cbd: string, file: string, entry: object|null,
 *   row: object|null, why: string}>}
 */
async function ncsReadSlot(chassis, slot, opts = {}) {
  const ch = String(chassis || '').toUpperCase();
  const scripts =
    typeof codingScriptIndex === 'function' ? await codingScriptIndex() : {};
  const fail = (why, extra = {}) => ({
    fns: [],
    image: null,
    source: { route: null, why },
    ci: null,
    cbd: '',
    file: '',
    why,
    ...extra,
  });
  const ownKey = scripts[slot.asw];
  if (!ownKey) return fail(`its coding script ${slot.asw} is not shipped`);

  const idx = await ncsCodingIndex(slot, ownKey);
  if (!idx.text) return fail(`no coding index: ${idx.why}`);
  const cbd = `C${idx.text}`;
  const ci = parseInt(idx.text, 16);

  // selection table: slot + CBD -> coding file, SGBD and script
  const all = (typeof window !== 'undefined' && window.BMW_SGET) || {};
  const rows = ((all[ch] && (all[ch].rows || all[ch])) || []).filter(
    (r) =>
      String(r.UMRSG).toUpperCase() === slot.umrsg &&
      String(r.CBD).toUpperCase() === cbd &&
      r.SGBD &&
      r.CABD
  );
  // NCS: "Fehler CBD nicht in SGET vorhanden!"
  if (!rows.length)
    return fail(`${cbd} is not in the selection table for ${slot.umrsg}`, {
      ci,
      cbd,
    });
  // Several coding files can share one slot and index; only the car's order tells them apart.
  const fileOf = (r) => String(r.SGNAME).toUpperCase();
  const files = [...new Set(rows.map(fileOf))];
  const wanted =
    slot.select && slot.select.sgname
      ? String(slot.select.sgname).toUpperCase()
      : '';
  // Not told apart: shown with the first file's layout, never written.
  const unsettled = files.length > 1 && !files.includes(wanted);
  const row =
    files.length > 1 && !unsettled
      ? rows.find((r) => fileOf(r) === wanted)
      : rows[0];
  const file = fileOf(row);
  const daten = await ncsDatenFile(ch);
  const entry = daten && daten.modules && daten.modules[file];
  if (!entry)
    return fail(`the coding file ${file} is not shipped for ${ch}`, {
      ci,
      cbd,
      file,
    });
  const sgbd = String(row.SGBD).toLowerCase();
  const fns = await moduleFunctions(ch, sgbd, ci, null, entry);
  const cabd = codingCabdOf(fns);
  if (!cabd)
    return fail(`${file}.${cbd} has no layout for index ${idx.text}`, {
      fns,
      ci,
      cbd,
      file,
    });
  const script = String(row.CABD).toUpperCase();
  const numbered =
    cabd.typ === 'BLOCK' ||
    cabd.fields.some((f) => f.block > 0) ||
    cabd.groups.some((g) => g.block > 0);
  const source = {
    route: 'script',
    sgbd,
    script,
    dispatchKey: scripts[script] || ownKey,
    cabd,
    decided: !unsettled,
    why: unsettled
      ? `${cbd} names ${files.length} coding files for ${slot.umrsg} (${files.join(', ')}); read or enter the car's Vin/ZCS/FA so the right one is used`
      : undefined,
    blocked: numbered,
    file,
    cbd,
  };
  let image = null;
  let why = '';
  if (opts.image !== false) {
    try {
      image = await codingReadImage(source, null);
    } catch (e) {
      why = String((e && e.message) || e);
    }
  }
  return { fns, image, source, ci, cbd, file, entry, row, why };
}

if (typeof window !== 'undefined') {
  window.ncsSlots = ncsSlots;
  window.ncsCarSlots = ncsCarSlots;
  window.ncsReadSlot = ncsReadSlot;
  window.ncsDatenFile = ncsDatenFile;
}
