/**
 * @file Scanner data pack (window layouts, fault texts, option tables,
 * button glyphs): one gzipped JSON from the data mirrors, loaded on first
 * open. Without it the scanner still scans, counts and clears, with less text.
 */

/* exported SCANNER_FORMS, SCANNER_FORM_IMAGES, SCANNER_FAULT_TEXTS, SCANNER_FAULT_ALPHABET, SCANNER_FA_TABLES, SCANNER_ASSETS_REL, scannerAssetsLoad, scannerAssetsApply */

/** The pack's path under the data root. */
const SCANNER_ASSETS_REL = 'scanner/reference-1.4.0.7.json.gz';

/** Window layouts by class. */
let SCANNER_FORMS = null;
/** Form pictures: {pool: [src, w, h][], map}. */
let SCANNER_FORM_IMAGES = null;
/** Fault texts and present markers per unit. */
let SCANNER_FAULT_TEXTS = null;
/** The alphabet the fault texts' state strings index. */
let SCANNER_FAULT_ALPHABET = '';
/** Type keys and option texts. */
let SCANNER_FA_TABLES = null;

/**
 * Geometry of the page button picture: a stack of windows over "Page n".
 */
const SCANNER_PAGE_GLYPH = {
  width: 75,
  height: 51,
  /** The front window. */
  window: { x: 13, y: 13, w: 27, h: 22 },
  /** Offset of each window behind: right and up. */
  step: { x: 8, y: 4 },
  /** Caption top row and where its number goes. */
  caption: { y: 36, numberX: 50, digitX: 53, digitY: 38 },
  ink: '#191919',
};

/**
 * Caption digits the pack lacks (it stops at 3).
 * @type {Object<number, string[]>}
 */
const SCANNER_PAGE_DIGITS = {
  4: [
    '    ###',
    '   ####',
    '  ## ##',
    ' ##  ##',
    '##   ##',
    '#######',
    '     ##',
    '     ##',
    '     ##',
  ],
};

/**
 * Decode one of the pack's pictures.
 * @param {string} uri - data URI
 * @returns {Promise<HTMLImageElement>}
 */
function scannerGlyphImage(uri) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('glyph did not decode'));
    img.src = uri;
  });
}

/** The CSS selector of a page button's picture. */
const scannerPageGlyphSelector = (n) =>
  `.scn-tool.scn-ico-page-${n} .scn-glyph`;

/**
 * Redraw the page button pictures for more than three pages, from the
 * pack's pixels.
 * @param {Object<string, string>} glyphs - by selector
 * @param {number} pages
 * @returns {Promise<Object<string, string>>} by selector; empty when not needed
 *   or not possible
 */
async function scannerPageGlyphs(glyphs, pages) {
  const G = SCANNER_PAGE_GLYPH;
  const packed = [1, 2, 3].map((n) => glyphs[scannerPageGlyphSelector(n)]);
  if (pages <= packed.length || packed.some((uri) => !uri)) return {};
  for (let n = packed.length + 1; n <= pages; n++)
    if (!SCANNER_PAGE_DIGITS[n]) return {};
  const pictures = await Promise.all(packed.map(scannerGlyphImage));
  const [lit, unlit] = pictures;
  const out = {};
  for (let page = 1; page <= pages; page++) {
    const canvas = document.createElement('canvas');
    canvas.width = G.width;
    canvas.height = G.height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    // Windows back to front.
    for (let k = pages - 1; k >= 0; k--) {
      const w = G.window;
      ctx.drawImage(
        k === page - 1 ? lit : unlit,
        w.x,
        w.y,
        w.w,
        w.h,
        w.x + k * G.step.x,
        w.y - k * G.step.y,
        w.w,
        w.h
      );
    }
    // Caption: "Page", then the number.
    const c = G.caption;
    const rows = G.height - c.y;
    ctx.drawImage(lit, 0, c.y, c.numberX, rows, 0, c.y, c.numberX, rows);
    const own = pictures[page - 1];
    if (own) {
      const cols = G.width - c.numberX;
      ctx.drawImage(
        own,
        c.numberX,
        c.y,
        cols,
        rows,
        c.numberX,
        c.y,
        cols,
        rows
      );
    } else {
      ctx.fillStyle = G.ink;
      SCANNER_PAGE_DIGITS[page].forEach((row, y) => {
        for (let x = 0; x < row.length; x++)
          if (row[x] === '#') ctx.fillRect(c.digitX + x, c.digitY + y, 1, 1);
      });
    }
    out[scannerPageGlyphSelector(page)] = canvas.toDataURL('image/png');
  }
  return out;
}

/** The pack load; null after a failure. */
let _scannerAssets = null;

/**
 * Use a loaded pack.
 * @param {{forms: object, formImages: object, faultTexts: object,
 *   faultAlphabet: string, faTables: object,
 *   glyphs?: Object<string, string>}} pack
 */
function scannerAssetsApply(pack) {
  SCANNER_FORMS = pack.forms || null;
  SCANNER_FORM_IMAGES = pack.formImages || null;
  SCANNER_FAULT_TEXTS = pack.faultTexts || null;
  SCANNER_FAULT_ALPHABET = pack.faultAlphabet || '';
  SCANNER_FA_TABLES = pack.faTables || null;
  if (typeof document === 'undefined' || !pack.glyphs) return;
  // One CSS rule per button glyph.
  let style = document.getElementById('scn-assets');
  if (!style) {
    style = document.createElement('style');
    style.id = 'scn-assets';
    document.head.appendChild(style);
  }
  const rules = (glyphs) =>
    Object.entries(glyphs)
      .filter(
        ([sel, uri]) =>
          /^[.\w:\- ]+$/.test(sel) &&
          /^data:image\/png;base64,[\w+/=]+$/.test(uri)
      )
      .map(([sel, uri]) => `${sel}{background-image:url('${uri}')}`)
      .join('\n');
  style.textContent = rules(pack.glyphs);
  document.documentElement.classList.add('scn-glyphs');
  // Extra page pictures, added after the pack's rules so they win.
  const pages = typeof scannerPageCount === 'function' ? scannerPageCount() : 0;
  scannerPageGlyphs(pack.glyphs, pages)
    .then((drawn) => {
      style.textContent += '\n' + rules(drawn);
    })
    .catch(() => {
      // Keep the pack's own pictures.
    });
}

/**
 * Fetch the pack once and use it.
 * @returns {Promise<boolean>} false when unavailable; retried on next call
 */
function scannerAssetsLoad() {
  if (!_scannerAssets)
    _scannerAssets = hfFetchPack(SCANNER_ASSETS_REL)
      .then((gz) =>
        gz ? JSON.parse(fflate.strFromU8(fflate.gunzipSync(gz))) : null
      )
      .then((pack) => {
        if (!pack || !pack.forms) {
          _scannerAssets = null;
          return false;
        }
        scannerAssetsApply(pack);
        return true;
      })
      .catch(() => {
        _scannerAssets = null;
        return false;
      });
  return _scannerAssets;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SCANNER_ASSETS_REL };
}
