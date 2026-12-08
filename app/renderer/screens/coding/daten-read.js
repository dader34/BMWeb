/**
 * @file Reads settings from a module's coding image, plus the coding map and
 * DATEN map loaders.
 *
 * - An unread setting is unknown, never guessed.
 * - The DATEN variant is chosen by the module's own coding index.
 */

/**
 * A module's entry in the coding map (data/codingmap.js).
 * @typedef {Object} CodingMapEntry
 * @property {string} [read] - read job
 * @property {string} [write] - write job
 * @property {Array<{name: string}>} [fields] - named results of the read
 */

/**
 * A module's entry in the DATEN map (data/datenmap.js).
 * @typedef {Object} DatenMapEntry
 * @property {string} daten - DATEN file name
 * @property {Record<string, Record<string, DatenField[]>>} chassis - chassis
 *   -> variant key ("C05+C06") -> fields
 * @property {Record<string, string>} [blocks] - block number -> name
 */

/**
 * A DATEN field, its variant, and whether the car's index selected it.
 * @typedef {DatenField & {variant: string, exact: boolean}} DatenFieldPick
 */

/**
 * Values that mean "on".
 * @type {Set<string>}
 */
const COD_TRUE = new Set([
  '1',
  'ja',
  'ein',
  'aktiv',
  'vorhanden',
  'yes',
  'on',
  'true',
]);
/**
 * Values that mean "off".
 * @type {Set<string>}
 */
const COD_FALSE = new Set([
  '0',
  'nein',
  'aus',
  'inaktiv',
  'nicht aktiv',
  'nicht_aktiv',
  'nicht vorhanden',
  'nicht_vorhanden',
  'no',
  'off',
  'false',
]);

/**
 * Is this raw value "on"?
 * @param {unknown} raw
 * @returns {boolean}
 */
function codIsOn(raw) {
  return COD_TRUE.has(
    String(raw ?? '')
      .trim()
      .toLowerCase()
  );
}

/**
 * Is this raw value a known on/off word? Anything else is unknown, not off.
 * @param {unknown} raw
 * @returns {boolean}
 */
function codKnown(raw) {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase();
  return COD_TRUE.has(s) || COD_FALSE.has(s);
}

/**
 * The bytes of a raw coding-blob result.
 * @param {unknown} v - byte array, typed array, or hex text
 * @returns {number[]|null} null when not bytes
 */
function codBytesOf(v) {
  if (v == null) return null;
  if (Array.isArray(v)) return v.map((b) => b & 0xff);
  if (ArrayBuffer.isView(v)) return Array.from(v, (b) => b & 0xff);
  const s = String(v).trim();
  if (/^[0-9A-Fa-f]{2}([\s-][0-9A-Fa-f]{2})+$/.test(s)) {
    return s.split(/[\s-]+/).map((h) => parseInt(h, 16));
  }
  return null;
}

/**
 * The DATEN field for `kw` on the variant the car's coding index selects;
 * with no index, any variant that has it.
 * @param {DatenMapEntry|null} daten
 * @param {string} chassis
 * @param {number|null} index - the car's coding index, if known
 * @param {string} kw - DATEN keyword
 * @returns {DatenFieldPick|null}
 */
function codDatenField(daten, chassis, index, kw) {
  const byChassis = (daten && daten.chassis) || {};
  const variants =
    byChassis[String(chassis || '').toUpperCase()] ||
    byChassis[Object.keys(byChassis)[0]] ||
    {};
  const names = Object.keys(variants);
  if (!names.length) return null;
  // the variant whose index list includes this index
  const chKey = byChassis[String(chassis || '').toUpperCase()]
    ? String(chassis || '').toUpperCase()
    : Object.keys(byChassis)[0];
  const serving =
    index == null || !daten ? [] : variantsForCI(daten, chKey, index);
  const pick = serving.length === 1 ? serving[0] : null;
  const order = pick ? [pick] : names; // no index: fall back to any
  for (const n of order) {
    const f = (variants[n] || []).find((x) => x.name === kw);
    if (f) return { ...f, variant: n, exact: !!pick };
  }
  return null;
}

/**
 * A module's coding, as read from the car.
 * @typedef {Object} CodingImage
 * @property {ArrayLike<number>} bytes - one byte per address
 * @property {Set<number>|null} known - addresses read; null = all
 * @property {number|null} block - block number; null for one address space
 * @property {'script'|'blob'} route - coding script, or raw diagnostic block
 */

/**
 * A function's value in a coding image, as masked lowercase hex.
 * @param {DatenField|null|undefined} f
 * @param {CodingImage|null|undefined} image
 * @returns {string|null} null = unknown, never a default
 */
function codingImageValue(f, image) {
  if (!f || !image || !image.bytes) return null;
  // block-addressed modules read by script come back flattened
  if (image.flat && typeof codingFlatRule === 'function') f = codingFlatRule(f);
  else if ((f.block || 0) !== (image.block || 0)) return null;
  const at = typeof f.word === 'number' ? f.word : -1;
  const width = typeof f.byte === 'number' && f.byte > 0 ? f.byte : 1;
  if (at < 0 || at + width > image.bytes.length) return null;
  if (image.known)
    for (let i = 0; i < width; i++) if (!image.known.has(at + i)) return null;
  return CodingEncode.fieldHex(f, image.bytes);
}

/**
 * Scanned module key -> its coding file. Filled by scanCoding.
 * @type {Map<string, object>}
 */
const _codingFiles = new Map();

/**
 * Record the coding file picked for a module.
 * @param {string} key - module key in the scan
 * @param {object} entry - coding file (data/daten/<CH>.json shape)
 * @returns {void}
 */
function codingRegisterFile(key, entry) {
  _codingFiles.set(String(key).toLowerCase(), entry);
}

/**
 * The coding map entry for an SGBD, loading the map once.
 * @param {string} sgbd
 * @returns {Promise<CodingMapEntry|null>}
 */
async function codingFor(sgbd) {
  if (typeof loadCodingMap !== 'function') return null;
  await loadCodingMap();
  const map = (typeof window !== 'undefined' && window.BMW_CODING_MAP) || null;
  if (!map || !sgbd) return null;
  return map[String(sgbd).toLowerCase()] || null;
}

/**
 * The DATEN description the scan registered for a module.
 * @param {string} sgbd
 * @returns {Promise<DatenMapEntry|null>}
 */
async function datenFor(sgbd) {
  // never looked up by diagnostic SGBD name
  return _codingFiles.get(String(sgbd || '').toLowerCase()) || null;
}

// Shared with the other coding screens.
if (typeof window !== 'undefined') {
  window.codIsOn = codIsOn;
  window.codKnown = codKnown;
  window.codBytesOf = codBytesOf;
  window.codDatenField = codDatenField;
  window.codingImageValue = codingImageValue;
  window.codingFor = codingFor;
  window.datenFor = datenFor;
  window.codingRegisterFile = codingRegisterFile;
}
