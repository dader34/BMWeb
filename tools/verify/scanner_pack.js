// Loads the scanner's reference data pack (not in the repo); tests skip
// without it. Fetch with
//   curl -L -o data/scanner/reference-1.4.0.7.json.gz --create-dirs \
//     https://huggingface.co/datasets/CraigFf/bmweb-etk/resolve/main/scanner/reference-1.4.0.7.json.gz
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const {
  SCANNER_ASSETS_REL,
} = require('../../app/renderer/screens/scanner/scanner-assets.js');

/**
 * @returns {object|null} null without a local copy
 */
function scannerPack() {
  const p = path.join(__dirname, '../../data', SCANNER_ASSETS_REL);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(p)).toString('utf8'));
}

/**
 * The pack, or end the test as skipped.
 * @param {string} what - test name
 * @returns {object}
 */
function scannerPackOrSkip(what) {
  const pack = scannerPack();
  if (pack) return pack;
  console.log(
    `SKIP ${what}: no data/${SCANNER_ASSETS_REL} (see tools/verify/scanner_pack.js)`
  );
  process.exit(0);
}

module.exports = { scannerPack, scannerPackOrSkip };
