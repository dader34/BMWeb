/**
 * @file The coding scan: which modules can be coded, which variant the car
 * has, and their current coding.
 */

/**
 * A module the coding hub can show.
 * @typedef {Object} CodeableModule
 * @property {string} sgbd - the car's variant when it named one
 * @property {string} label
 * @property {string} [group] - diagnostic-address group
 * @property {string} [section] - chassis section
 * @property {'values'|'map'} kind - editable read, or reference-only map
 * @property {SlotSelection} [select] - selection-table row, when equipment decided
 * @property {'identified'|'confirmed'|'unverified'|'sole'|'unbuilt'} [_codingVariant]
 *   - what the bus said about the variant
 * @property {string} [_variantOf] - configured name it replaced
 * @property {string} [_variantVia] - named variant this build cannot decode
 * @property {ModuleStatus} [coding] - scan status
 */

/**
 * How one module answered the coding scan.
 * @typedef {Object} ModuleStatus
 * @property {'ok'|'raw'|'noread'|'silent'} state - decodable / raw blob only /
 *   no read job / no answer
 * @property {number} [fields] - decodable field count
 * @property {string} [job] - JOB_STATUS
 * @property {string} [error] - why it was silent
 */

/**
 * The scan result: sgbd -> read results, plus status, modules, images, sources.
 * @typedef {Map<string, Map<string, string>> & {status: Map<string, ModuleStatus>, mods: CodeableModule[], images: Map<string, CodingImage>, sources: Map<string, CodingSource>}} ScanCache
 */

/**
 * The modules that answered the scan, each with `coding` set.
 * @param {CodeableModule[]} mods
 * @param {ScanCache|null|undefined} scan
 * @returns {CodeableModule[]} input unchanged before a scan
 */
function codingPresent(mods, scan) {
  const status = (scan && scan.status) || new Map();
  if (!status.size) return mods;
  return mods
    .map((m) => ({ ...m, coding: status.get(m.sgbd) || { state: 'silent' } }))
    .filter((m) => m.coding.state === 'ok' || m.coding.state === 'raw');
}

/**
 * Result names that carry a coding index, in lookup order.
 * @type {string[]}
 */
const CI_RESULTS = [
  'ID_COD_INDEX',
  'CODIER_INDEX',
  'CODIERINDEX',
  'COD_INDEX',
  'ID_CODIERINDEX',
];

/**
 * The ECU's coding index from the scan (C06 -> 6).
 * @param {ScanCache|Map<string, Map<string, string>>|null|undefined} scan
 * @param {string} sgbd
 * @returns {number|null} null when the scan did not name it
 */
function codingIndexFromScan(scan, sgbd) {
  const res = scan && scan.get(String(sgbd).toLowerCase());
  if (!res) return null;
  for (const k of CI_RESULTS) {
    if (res.has(k)) {
      // the digits are the file extension, read as hex ("17" = .C17)
      const text = String(res.get(k)).trim();
      const n = /^0x[0-9a-f]+$/i.test(text)
        ? parseInt(text.slice(2), 16)
        : /^[0-9a-f]{1,2}$/i.test(text)
          ? parseInt(text, 16)
          : NaN;
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

/**
 * How one module's coding image is read.
 * @typedef {Object} CodingSource
 * @property {'script'|'blob'} route - coding script, or raw diagnostic block
 * @property {string} [sgbd] - coding SGBD
 * @property {string} [script] - script name
 * @property {string} [dispatchKey] - file the script ships in
 * @property {object} [cabd] - coding description
 * @property {boolean} [decided] - the script choice is settled; writes need it
 * @property {string} [why] - reason there is no source
 */

/** @type {Promise<Record<string, string>|null>|null} script name -> file key */
let _codingScripts = null;
/**
 * The shipped coding scripts, by name.
 * @returns {Promise<Record<string, string>>} uppercase name -> file key
 */
function codingScriptIndex() {
  if (!_codingScripts) {
    _codingScripts = (
      typeof webFetchJson === 'function'
        ? webFetchJson('data/coding-dispatch/scripts.json')
        : api('/data/coding-dispatch/scripts.json')
    )
      .then((d) => d || {})
      .catch(() => ({}));
  }
  return _codingScripts;
}

/**
 * Read one module's coding image from its source.
 * @param {CodingSource|{route: null}} source
 * @param {Map<string, string>|null} got - diagnostic read, for the raw route
 * @returns {Promise<CodingImage|null>}
 * @throws {Error} when a script read fails
 */
async function codingReadImage(source, got) {
  if (!source || !source.route) return null;
  if (source.route === 'script') {
    const r = await webReadCoding(source.sgbd, {
      dispatchKey: source.dispatchKey,
      cabd: source.cabd,
    });
    // if blocks cannot be told apart, only block 0 is known
    const proven =
      !source.blocked ||
      (typeof webCodingBlockProven === 'function' &&
        (await webCodingBlockProven(source.sgbd, codingBlocks(source.cabd))));
    const known = new Set(proven ? r.read : r.read.filter((a) => a < 256));
    return {
      bytes: r.netto,
      known,
      block: null,
      flat: !!source.blocked,
      route: 'script',
    };
  }
  // raw block from the diagnostic read
  const bytes = codBytesOf(
    got && (got.get('COD_DATEN') ?? got.get('CODE') ?? got.get('CODIERDATEN'))
  );
  return bytes ? { bytes, known: null, block: 0, route: 'blob' } : null;
}

/**
 * Scan the car's coding: read every codeable module once.
 * A silent module must never show defaults as the car's settings.
 * @param {string} chassisId
 * @param {HTMLElement} host - progress bar container
 * @param {string[]} [saCodes] - equipment codes, when known
 * @returns {Promise<ScanCache>}
 */
async function scanCoding(chassisId, host, saCodes) {
  const chId = String(chassisId || '').toUpperCase();
  const slots = await ncsSlots(chId);
  const cache = /** @type {ScanCache} */ (new Map());
  const status = new Map();
  cache.status = status;
  cache.images = new Map();
  cache.sources = new Map();
  let equipment = null;
  // the car's equipment, from the order or the coding key
  if (saCodes && saCodes.car && typeof CodingSelect !== 'undefined') {
    try {
      if (typeof loadTables === 'function') await loadTables();
      equipment = CodingSelect.carEquipment(chId, saCodes.car).ids;
    } catch {
      equipment = null;
    }
  }
  const total = slots.length;
  const paint = (done, name) => {
    host.innerHTML =
      `<div class="coding-scan">` +
      `<div class="coding-scan-title">Reading the car…</div>` +
      `<div class="coding-scan-bar"><span style="width:` +
      `${Math.round((100 * done) / Math.max(1, total))}%"></span></div>` +
      `<div class="coding-scan-mod mono">${esc(name || '')}` +
      ` · ${done}/${total} modules</div></div>`;
  };
  paint(0, '');

  // 1. Each slot's index and file. Two slots on one file are one module with
  // two scripts; equipment picks one when known.
  const byFile = new Map();
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    paint(i, slot.umrsg);
    let got;
    try {
      got = await ncsReadSlot(chId, slot, { image: false });
    } catch (e) {
      got = { fns: [], why: String((e && e.message) || e) };
    }
    if (!got.fns || !got.fns.length) continue; // not fitted / not answering
    if (
      equipment &&
      typeof CodingSelect !== 'undefined' &&
      got.row &&
      !CodingSelect.rowApplies(got.row, equipment)
    )
      continue; // slot for another build
    const key = `${got.file}.${got.cbd}`;
    const have = byFile.get(key);
    if (have) {
      have.choices.push({
        script: got.source.script,
        dispatchKey: got.source.dispatchKey,
        rule: got.row ? got.row.expr : '',
        slot: slot.umrsg,
      });
      continue;
    }
    byFile.set(key, {
      slot,
      got,
      choices: [
        {
          script: got.source.script,
          dispatchKey: got.source.dispatchKey,
          rule: got.row ? got.row.expr : '',
          slot: slot.umrsg,
        },
      ],
    });
  }

  // 2. One module per coding file: register the file, read the image once.
  const mods = [];
  let done = 0;
  for (const { slot, got, choices } of byFile.values()) {
    paint(Math.min(total, ++done), slot.umrsg);
    const k = slot.umrsg.toLowerCase();
    codingRegisterFile(k, got.entry);
    const scripts = [...new Set(choices.map((c) => c.script))];
    const source = {
      ...got.source,
      // vehicle order, for scripts that read it
      fa:
        saCodes && saCodes.car && saCodes.car.fa
          ? String(saCodes.car.fa.raw || '')
          : '',
      // two scripts: the user decides unless equipment settled it;
      // a coding file that could not be told from its slot's others stays unwritten
      decided: got.source.decided !== false && scripts.length === 1,
      choices,
    };
    cache.sources.set(k, source);
    // for codingIndexFromScan
    const read = new Map([['ID_COD_INDEX', got.cbd.slice(1)]]);
    cache.set(k, read);
    mods.push({
      sgbd: k,
      label: `${choices.map((c) => c.slot).join(' / ')} · ${got.file}.${got.cbd}`,
      file: `${got.file}.${got.cbd}`,
      slot,
      kind: 'map',
    });
    try {
      const image = await codingReadImage(source, read);
      if (image) cache.images.set(k, image);
      status.set(k, image ? { state: 'ok', fields: 0 } : { state: 'noread' });
    } catch (e) {
      source.why = String((e && e.message) || e);
      status.set(k, { state: 'silent', error: source.why });
    }
  }
  cache.mods = mods;
  paint(total, '');
  return cache;
}

/**
 * The car's equipment (SA) codes, from the vehicle order or the coding key.
 * @param {string} chassisId
 * @returns {Promise<string[]>} [] when unknown; never guess
 */
async function readVehicleSaCodes(chassisId) {
  if (
    typeof readIdentityCodes !== 'function' ||
    typeof VehicleIdentity === 'undefined'
  )
    return [];
  try {
    const got = await readIdentityCodes(chassisId);
    const codes = ((got && got.codes) || []).slice();
    // the coding key's keywords, for module selection
    Object.defineProperty(codes, 'keywords', {
      value: (got && got.keywords) || [],
    });
    // where the equipment came from: order or coding key
    Object.defineProperty(codes, 'car', {
      value: got && (got.fa || got.keys) ? { fa: got.fa, zcs: got.keys } : null,
    });
    return codes;
  } catch (e) {
    return [];
  }
}

// Shared with the other coding screens.
if (typeof window !== 'undefined') {
  window.codingPresent = codingPresent;
  window.codingIndexFromScan = codingIndexFromScan;
  window.codingScriptIndex = codingScriptIndex;
  window.codingReadImage = codingReadImage;
  window.scanCoding = scanCoding;
  window.readVehicleSaCodes = readVehicleSaCodes;
}
