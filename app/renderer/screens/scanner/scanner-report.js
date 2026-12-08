/**
 * @file Scanner results as a whole-car fault report for the Garage (the
 * IpoProtocolReport shape). Units are filed under their address group.
 */

/* exported SCANNER_KLINE_BUS, scannerScansChassis, scannerGroupsByAddress, scannerUnitGroup, scannerFaultEntry, scannerUnitCodes, scannerReport, scannerGarageReport */

/** The bus the scanner can reach (K-line cars). */
const SCANNER_KLINE_BUS = 'KBUS';

/** Presence texts the report readers look for. */
const SCANNER_PRESENT_TEXT = 'Fehler momentan vorhanden';
const SCANNER_STORED_TEXT = 'Fehler momentan nicht vorhanden';

/** The marker for a fault present now. */
const SCANNER_STATE_PRESENT = 2;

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

/**
 * Each address's group in a control unit tree; the first entry wins.
 * @param {EcuTree|null} tree
 * @returns {Map<number, string>} address -> lower-case group
 */
function scannerGroupsByAddress(tree) {
  const out = new Map();
  for (const e of (tree && tree.ecus) || []) {
    const group = String((e.groups || [])[0] || '').toLowerCase();
    if (typeof e.addr !== 'number' || !group || out.has(e.addr)) continue;
    out.set(e.addr, group);
  }
  return out;
}

/**
 * A unit's group: the tree's group for the address it answered on, else
 * d_00xx.
 * @param {ScannerModule} m
 * @param {boolean} kwp - identified over KWP2000
 * @param {Map<number, string>} groups - scannerGroupsByAddress
 * @returns {string}
 */
function scannerUnitGroup(m, kwp, groups) {
  const answeredOn = kwp ? scannerKwpAddress(m) : m.address;
  return (
    groups.get(answeredOn) ||
    groups.get(m.address) ||
    `d_00${m.address.toString(16).padStart(2, '0')}`
  );
}

/**
 * One fault as a report entry; F_CODE_STRING makes readers show it as is.
 * @param {string} unit - short name
 * @param {ScannerFault} f
 * @param {boolean} shadow
 * @returns {object}
 */
function scannerFaultEntry(unit, f, shadow) {
  const t = scannerFaultText(unit, f.code, f.param, shadow);
  return {
    F_ORT_NR: f.code,
    F_CODE_STRING: f.code
      .toString(16)
      .toUpperCase()
      .padStart(f.code > 0xff ? 4 : 2, '0'),
    F_ORT_TEXT: shadow ? `${t.text} (shadow memory)` : t.text,
    F_VORHANDEN_TEXT:
      t.state === SCANNER_STATE_PRESENT
        ? SCANNER_PRESENT_TEXT
        : SCANNER_STORED_TEXT,
  };
}

/**
 * A unit's faults as report entries, then its shadow memory. An unread
 * list gets an entry saying so, never an empty list.
 * @param {ScannerUnitResult} r
 * @returns {object[]}
 */
function scannerUnitCodes(r) {
  const unit = r.module.name;
  const lists = r.faults || { errors: null, shadow: null };
  const unread = (count, what) => ({
    F_ORT_TEXT:
      count == null
        ? `The ${what} could not be read`
        : `${count} fault${count === 1 ? '' : 's'} counted in the ${what}; the list could not be read`,
    F_VORHANDEN_TEXT: SCANNER_STORED_TEXT,
  });
  const codes = [];
  if (lists.errors) {
    for (const f of lists.errors) codes.push(scannerFaultEntry(unit, f, false));
  } else if (r.errors !== 0) {
    codes.push(unread(r.errors, 'fault memory'));
  }
  if (lists.shadow) {
    for (const f of lists.shadow) codes.push(scannerFaultEntry(unit, f, true));
  } else if (r.shadow) {
    codes.push(unread(r.shadow, 'shadow memory'));
  }
  return codes;
}

/**
 * The identification under the usual ID_* result names.
 * @param {ScannerIdent} id
 * @returns {object}
 */
function scannerReportIdent(id) {
  return {
    ID_BMW_NR: id.part,
    ID_HW_NR: id.hw,
    ID_SW_NR: id.sw,
    ID_COD_INDEX: id.ci,
    ID_DIAG_INDEX: id.di,
    ID_BUS_INDEX: id.bi,
  };
}

/**
 * A scan as a whole-car fault report.
 * @param {ScannerUnitResult[]} answered
 * @param {ScannerModule[]} silent
 * @param {Map<number, string>} groups - scannerGroupsByAddress
 * @returns {IpoProtocolReport}
 */
function scannerReport(answered, silent, groups) {
  return {
    kind: 'faults',
    modules: answered.map((r) => {
      const group = scannerUnitGroup(r.module, !!r.id.kwp, groups);
      return {
        sgbd: group,
        via: group,
        label: r.module.desc,
        codes: scannerUnitCodes(r),
        ident: scannerReportIdent(r.id),
      };
    }),
    silent: silent.map((m) => ({
      target: scannerUnitGroup(m, false, groups),
      label: m.desc,
      error: 'no response',
    })),
    showText: false,
  };
}

/**
 * A scan as the Garage report, after loading the unit tree and text pack.
 * @param {string} chassis
 * @param {ScannerUnitResult[]} answered
 * @param {ScannerModule[]} silent
 * @param {{tree?: (chassis: string) => Promise<EcuTree|null>, assets?: () => Promise<boolean>}} [deps] -
 *   data sources
 * @returns {Promise<IpoProtocolReport>}
 */
async function scannerGarageReport(chassis, answered, silent, deps) {
  const D = {
    tree: typeof ecuTreeForChassis === 'function' ? ecuTreeForChassis : null,
    assets: () => scannerAssetsLoad(),
    ...(deps || {}),
  };
  const [tree] = await Promise.all([
    D.tree ? D.tree(chassis).catch(() => null) : null,
    D.assets(),
  ]);
  return scannerReport(answered, silent, scannerGroupsByAddress(tree));
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SCANNER_KLINE_BUS,
    scannerScansChassis,
    scannerGroupsByAddress,
    scannerUnitGroup,
    scannerFaultEntry,
    scannerUnitCodes,
    scannerReport,
    scannerGarageReport,
  };
}
