/**
 * @file Which cars the Scanner covers. Kept out of the Scanner's own folder so
 * asking does not load the Scanner.
 */

/* exported scannerScansChassis */

/** The bus the scanner can reach (K-line cars). */
const SCANNER_KLINE_BUS = 'KBUS';

/**
 * Whether the scanner can scan this chassis.
 * @param {string} chassis
 * @param {(chassis: string) => Promise<string[]>} [busesFor] - ecuTreeBusesFor
 * @returns {Promise<boolean>}
 */
async function scannerScansChassis(chassis, busesFor) {
  const ask =
    busesFor ||
    (typeof ecuTreeBusesFor === 'function' ? ecuTreeBusesFor : null);
  if (!ask || !chassis) return false;
  const buses = await ask(chassis).catch(() => []);
  return buses.includes(SCANNER_KLINE_BUS);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { SCANNER_KLINE_BUS, scannerScansChassis };
