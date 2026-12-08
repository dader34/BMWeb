/**
 * @file Scanner unit algorithms: the number each identified unit gets from
 * its identification, which picks its clear sequence and unit functions.
 * Plain functions over bytes, no DOM.
 */

/* exported SCANNER_ALGO_TABLE, SCANNER_ALGO_WORD, scannerAlgoIdent, scannerAlgorithm, scannerIsDiesel, scannerUnitLabel */

/** Algorithm lookup tables, key -> algorithm number. */
const SCANNER_ALGO_TABLE = {
  dmePart: {
    1740732: 35,
    4380670: 35,
    1744606: 35,
    1744605: 36,
    1703820: 36,
    1744897: 60,
    1744160: 60,
    1427703: 61,
    1744598: 61,
    4380424: 61,
    1427643: 62,
    1427365: 62,
    1429373: 62,
    4343749: 62,
    1432401: 63,
    1740500: 64,
    1427644: 64,
    1429088: 64,
    4381638: 64,
    1429374: 64,
    1429519: 64,
    4381900: 64,
    1429542: 64,
    4341710: 64,
    1432402: 64,
    1405491: 64,
    1405854: 64,
    1429773: 64,
    1437806: 64,
    1440176: 65,
    4384048: 39,
    4380945: 39,
    4380946: 39,
    1739806: 39,
    1432763: 39,
    4466698: 49,
    4454318: 67,
    4457453: 67,
    4455049: 67,
    4462741: 68,
    4380564: 40,
    4380951: 40,
    4380953: 40,
    4381501: 40,
    4380419: 40,
    4381810: 40,
    4381958: 40,
    1740210: 40,
    1429578: 40,
    4381649: 42,
    4381650: 42,
    4381651: 42,
    4381652: 42,
    4381640: 37,
    4381641: 37,
    4381642: 37,
    4381643: 37,
    1739808: 1,
    4380443: 1,
    1429760: 1,
    1403699: 5,
    1405175: 5,
    1405169: 5,
    1405170: 5,
    1405177: 5,
    1404383: 5,
    1403700: 5,
    1405817: 5,
    1405871: 5,
    2245190: 27,
    X16SG32: 27,
    X20SG34: 27,
    X24SG34: 27,
    X23SG34: 27,
    '43GS42X': 27,
    2246273: 27,
    2246541: 27,
    2246616: 27,
    2246681: 27,
    2246682: 27,
    2246683: 27,
    2246684: 27,
    2246685: 27,
    2246763: 27,
    X65SG35: 27,
    X64SG35: 27,
    X63SG35: 27,
    X62SG35: 27,
    X07SG35: 27,
  },
  dmeHwDi: {
    '0710': 39,
    '0621': 40,
    '0631': 40,
    '0B10': 41,
    '0B20': 42,
    '0B31': 42,
    '0920': 37,
    1130: 63,
    1120: 64,
    1160: 65,
    1170: 65,
    1180: 65,
    1510: 66,
    1910: 67,
    1911: 67,
    '0FA8': 43,
    '0F98': 44,
    '0FA9': 44,
    '0FAA': 44,
    '0FAB': 44,
    '0FAC': 44,
    1410: 5,
    1810: 74,
    1820: 74,
    1840: 74,
    1850: 74,
    1830: 75,
    '1B30': 75,
    '1B31': 75,
    1860: 75,
    '1B60': 75,
    '1B61': 75,
    '1B70': 75,
    '1B80': 75,
    '1B90': 75,
    6024: 1,
    1010: 47,
    1012: 49,
    1013: 49,
    1014: 49,
    1015: 48,
    6107: 2,
    6110: 2,
    '61A7': 3,
    5110: 27,
    5210: 28,
    5301: 29,
    5302: 30,
    5303: 31,
    5304: 31,
    5305: 31,
    5310: 31,
    5311: 31,
    5312: 31,
    5313: 31,
    5314: 31,
    5315: 31,
    5316: 31,
    5370: 6,
    5410: 32,
    5716: 7,
    '580A': 34,
    5814: 34,
    '581E': 8,
    '581F': 8,
    '431E': 8,
    4230: 9,
    5920: 11,
    3920: 11,
    3940: 12,
    4440: 12,
  },
  dmeHw: {
    '06': 40,
    '07': 39,
    '09': 37,
    '0A': 49,
    '0B': 42,
    '0E': 38,
    '0F': 43,
    '0H': 37,
    11: 64,
    16: 64,
    15: 66,
    19: 67,
    14: 5,
    60: 1,
    61: 2,
    51: 27,
    52: 28,
    55: 32,
    54: 33,
    18: 73,
    57: 7,
    59: 11,
    '0L': 4,
  },
  dmeKwpPart: {
    4457539: 45,
    4464714: 49,
    4469012: 68,
    4462741: 68,
    4468017: 68,
    4470040: 68,
    4456162: 68,
  },
  dmeKwpVi: { 4345: 68, 3143: 68 },
  dmeKwpDi: { '0BA0': 83 },
  dmeKwpViDi: {
    '0Q000C': 46,
    '0Q000D': 46,
    '0Q000E': 46,
    '0Q000F': 46,
    '0Q0014': 51,
    '0Q0103': 46,
    '0R000E': 82,
    '0R000F': 82,
    '0R0010': 82,
    '0R0011': 82,
    440001: 84,
    '1C0000': 68,
    '1C0001': 68,
    '1C000A': 68,
    '1C0010': 68,
    '1C0011': 68,
    '1D0000': 55,
    '1D0001': 55,
    '1E0001': 142,
    '2L0001': 57,
    '2L0011': 57,
    '2M0020': 52,
    '2Q000E': 46,
    '2Q0014': 51,
    '2Q0020': 51,
    '2W000F': 50,
    320000: 72,
    330000: 69,
    660000: 70,
    340000: 78,
    340100: 78,
    '3L0011': 57,
    '4Q0020': 52,
    '00590010': 10,
    590010: 10,
    '005A0010': 17,
    '5A0010': 17,
    '5A0011': 17,
    '5Q0020': 80,
    '7Q0020': 81,
    990001: 71,
    CE0000: 68,
    CE0001: 68,
    CE000A: 68,
    CE0010: 68,
    CE0011: 68,
    DV0020: 21,
    JE0010: 13,
    JE0011: 13,
    JE0012: 15,
    JE0013: 15,
    JE0014: 15,
    JE0070: 14,
    JE0071: 15,
    JF0010: 14,
    JF0011: 15,
    JF0012: 15,
    JF0013: 15,
    JF0014: 15,
    JY0000: 58,
    JY0001: 59,
    JZ0000: 76,
    LP0010: 18,
    LP0011: 18,
    LP0012: 18,
    LP0020: 18,
    LP0021: 18,
    LP0030: 18,
    LP0031: 18,
    LQ0010: 18,
    LQ0011: 18,
    LQ0012: 18,
    LQ0020: 18,
    LQ0021: 18,
    LR0010: 20,
    LR0011: 20,
    LR0020: 20,
    LR0060: 19,
    LS0010: 24,
    LS0011: 24,
    LS0012: 24,
    LS0020: 24,
    LS0030: 24,
    LS0050: 23,
    LT0010: 25,
    LT0011: 25,
    MW0000: 79,
    NE0010: 22,
    NE0020: 21,
    PL0001: 54,
    PL0002: 54,
    PL0010: 54,
    PK0001: 53,
    PK0002: 53,
    PK0010: 53,
    WA0010: 26,
    WB0010: 26,
    '0W000F': 48,
    '0W0010': 50,
    '1L0001': 56,
    '0058000A': 34,
    '00580012': 9,
    '00580014': 34,
    '0058001E': 8,
    '0058001F': 8,
    '00590020': 11,
    590020: 11,
    590040: 12,
    590041: 16,
    JB0030: 9,
    JB0040: 9,
    JC001E: 8,
    JC0030: 9,
    JD0040: 12,
    JD0041: 16,
    JD0042: 16,
    JD0050: 16,
    K10000: 77,
    K10001: 77,
  },
  egsHw: {
    20: 1,
    21: 2,
    23: 14,
    24: 23,
    25: 16,
    26: 27,
    27: 13,
    28: 18,
    29: 10,
    '2A': 17,
    '2B': 20,
    '2C': 21,
    '2D': 24,
    '2F': 29,
    '2G': 19,
    '2H': 22,
  },
  absPart: {
    '033834': 2,
    '037345': 2,
    '037367': 2,
    '037331': 2,
    '037368': 2,
    '033845': 1,
    '037343': 1,
    '037371': 1,
    '037307': 6,
    '037329': 6,
    '037370': 6,
    '037330': 6,
    '037354': 6,
    '037355': 6,
    '037356': 6,
    '037465': 21,
    '033316': 21,
    '037668': 21,
    '037669': 21,
    '037480': 6,
    '037661': 6,
    '037494': 6,
    '037495': 6,
    '037477': 2,
    '037476': 6,
    '037660': 6,
    '037662': 6,
    '037663': 6,
    '037464': 6,
    '037684': 6,
    '037756': 6,
    '037757': 6,
    '037758': 6,
    '037759': 6,
    '037754': 6,
    '037755': 6,
    '058378': 2,
    '037232': 9,
    '037454': 20,
    '037772': 6,
    '037774': 6,
    '037776': 6,
    '037778': 6,
    '037781': 9,
    '037782': 21,
    '037783': 9,
    '037784': 6,
    '037785': 9,
    '037786': 6,
    '037797': 6,
    '034218': 20,
    '034238': 20,
    '034239': 20,
    '034203': 6,
    '034204': 6,
    '034006': 20,
    '034007': 20,
    '034158': 20,
    '034159': 20,
    '034528': 20,
    '034448': 20,
    '034526': 20,
    '034234': 20,
    '034450': 20,
    '034622': 20,
    '034624': 20,
    '034638': 20,
    '034648': 20,
    '034646': 20,
    '034786': 20,
    '024646': 22,
    '024316': 7,
    '024882': 7,
    '024884': 22,
    '024918': 22,
    '024938': 22,
    '024916': 7,
    '025012': 22,
    '025062': 22,
    '025094': 7,
    '025095': 7,
    '025444': 22,
    '024478': 22,
    '024444': 22,
    '025552': 22,
    '025553': 22,
    '025572': 22,
    '025622': 22,
    '025630': 22,
    '025632': 22,
    '025628': 22,
    '025629': 22,
    '025648': 22,
    '025570': 22,
    '025666': 22,
    '025682': 22,
    '025016': 8,
    '025490': 8,
    '025494': 8,
    '025492': 8,
    '024878': 22,
    '025702': 22,
    '025760': 22,
    '025694': 22,
    '024802': 22,
    '025970': 22,
    '025996': 22,
    '028112': 22,
    '028100': 22,
    '028200': 22,
    '025816': 22,
    '028176': 22,
    '028198': 22,
    '028180': 22,
    '028274': 22,
    '028188': 22,
    '028028': 22,
    '028394': 22,
    '028412': 22,
    '028422': 22,
    '028496': 22,
    '028918': 22,
    '028632': 22,
    '028916': 22,
    '036716': 22,
    '038660': 22,
  },
  absKwpDi: {
    '0001': 19,
    '0002': 19,
    '0003': 19,
    '0004': 19,
    '0005': 19,
    '0006': 19,
    '0007': 19,
    '0020': 26,
    '0021': 26,
    '0022': 24,
    '0023': 26,
    '0030': 15,
    '0270': 18,
    '05B0': 16,
    '05B1': 16,
    '05B2': 16,
    '05B3': 16,
    '0620': 13,
    '0621': 13,
    '0EE0': 12,
    '0EE1': 12,
    '0EE2': 12,
    '0BC0': 27,
    '0BC1': 25,
    '0BC2': 27,
    '0BC3': 27,
    '0BC4': 27,
    '0BC5': 23,
    '0BC6': 25,
    '0BC7': 25,
    '0D10': 14,
    '0D11': 14,
  },
  acDi: {
    '00': 3,
    '01': 4,
    '02': 5,
    '04': 17,
    10: 2,
    20: 6,
    21: 7,
    22: 8,
    23: 9,
    50: 10,
    24: 22,
    30: 11,
    31: 12,
    32: 12,
    33: 13,
    34: 18,
    40: 20,
    44: 19,
    60: 14,
    64: 21,
    68: 21,
    80: 15,
    81: 16,
  },
  smfPart: {
    8245383: 8,
    8245384: 8,
    8099398: 9,
    8099399: 9,
    8099067: 2,
    8099068: 2,
    8263133: 2,
    8263134: 2,
    8099069: 3,
    8099070: 3,
    8263135: 3,
    8263136: 3,
    8099139: 10,
    8099140: 10,
    8099141: 10,
    8099142: 10,
    8099237: 2,
    8099238: 2,
    8099239: 3,
    8099240: 3,
  },
  cvmPart: { 4147633: 2 },
};

/** PA Soft command words the rules probe with. */
const SCANNER_ALGO_WORD = {
  absPart: 0xc6c9,
  ewsKeys: 0xc68b,
  ewsFour: 0x2891,
  seatState: 0x2894,
  seatHeat: 0xe258,
};

/** Upper-case hex, `n` digits. */
const algoHex = (v, n) =>
  (v >>> 0).toString(16).toUpperCase().padStart(n, '0').slice(-n);

/** A byte shown as text: control bytes as ".", FF as "x". */
const algoChar = (b) =>
  b < 0x20 ? '.' : b === 0xff ? 'x' : String.fromCharCode(b);

/** BCD byte to its decimal value. */
const algoBcd = (b) => (b >> 4) * 10 + (b & 0xf);

/** Two hex characters as a number, or 0xff. */
function algoHexPair(a, b) {
  const s = algoChar(a) + algoChar(b);
  return /^[0-9A-Fa-f]{2}$/.test(s) ? parseInt(s, 16) : 0xff;
}

/**
 * The identification fields the rules read.
 * @typedef {object} ScannerAlgoIdent
 * @property {string} part - seven part-number characters, no dots
 * @property {string} hw - hardware number text
 * @property {number} ci - coding index
 * @property {number} di - diagnostic index; 16 bits over KWP2000
 * @property {string} bi - bus index text
 * @property {string} sw - software number text
 * @property {number} vi - KWP2000 variant index
 * @property {number[]} raw - the answer frame
 */

/**
 * Identification fields from an answer frame.
 * @param {ScannerModule} m
 * @param {ArrayLike<number>} raw - DS2 frame, or KWP2000 frame when `kwp`
 * @param {boolean} kwp
 * @returns {ScannerAlgoIdent}
 */
function scannerAlgoIdent(m, raw, kwp) {
  const r = Array.from(raw || []);
  const b = (i) => (r[i] == null ? 0 : r[i]);
  /** @type {ScannerAlgoIdent} */
  const id = {
    part: '',
    hw: '',
    ci: 0xff,
    di: kwp ? 0xffff : 0xff,
    bi: '',
    sw: '',
    vi: 0xffff,
    raw: r,
  };
  const digits = (o) =>
    algoHex(b(o) & 0xf, 1) +
    algoHex(b(o + 1), 2) +
    algoHex(b(o + 2), 2) +
    algoHex(b(o + 3), 2);
  if (kwp) {
    if (b(4) !== 0x5a) return id;
    id.part = digits(8);
    id.hw = algoHex(b(12), 2);
    id.ci = b(13);
    id.di = (b(14) << 8) | b(15);
    id.vi = (b(16) << 8) | b(17);
    return id;
  }
  if (b(2) !== 0xa0) return id;
  const len = b(1);
  if (len >= 0x19) {
    const text = (from, to) => r.slice(from, to).map(algoChar).join('');
    id.part = text(3, 10);
    id.hw = text(10, 12);
    id.ci = algoHexPair(b(12), b(13));
    id.di = algoHexPair(b(14), b(15));
    id.bi = text(22, 32);
    id.sw = text(32, 34);
  } else if (len >= 0x10) {
    id.part = digits(3);
    id.hw = algoHex(b(7), 2);
    id.ci = b(8);
    id.di = b(9);
    const ses = m.name === 'SES' && len === 0x15;
    id.bi = algoHex(b(ses ? 14 : 13), 2);
    id.sw = algoHex(b(ses ? 15 : 14), 2);
  }
  return id;
}

/** Whether a frame is a positive DS2 answer. */
const algoOk = (r) => !!r && r[2] === 0xa0;

/** The seat module's state bits to algorithm, per table. */
function algoSeat(bits, map) {
  for (const [vals, n] of map) if (vals.includes(bits)) return n;
  return 0;
}

/**
 * The unit's algorithm number; 0 for none. Some rules ask the unit again.
 * @param {ScannerModule} m
 * @param {{kwp: boolean, raw: ArrayLike<number>, addr?: number}} found - how
 *   it identified; `addr` is the address that answered
 * @param {(word: number, addr: number) => Promise<number[]|null>} [probe] -
 *   a PA Soft command word; without it those rules see no answer
 * @returns {Promise<number>}
 */
async function scannerAlgorithm(m, found, probe) {
  const ask = async (word, addr) => {
    if (!probe) return null;
    try {
      return await probe(word, addr);
    } catch (e) {
      return null;
    }
  };
  const id = scannerAlgoIdent(m, found.raw, found.kwp);
  const T = SCANNER_ALGO_TABLE;
  const r = id.raw;
  const di = id.di;
  const look = (table, key) => table[key] || 0;
  const name = m.name;
  let a = 0;
  switch (name) {
    case 'DME':
    case 'DME2':
      if (!found.kwp) {
        a =
          look(T.dmePart, id.part) ||
          look(T.dmeHwDi, id.hw + algoHex(di, 2)) ||
          look(T.dmeHw, id.hw);
      } else {
        const hwDi = { ...T.dmeHwDi };
        delete hwDi['5410'];
        const hw = { ...T.dmeHw };
        delete hw['55'];
        a =
          look(T.dmeKwpPart, id.part) ||
          look(hwDi, id.hw + String(di).padStart(2, '0')) ||
          look(hwDi, algoHex(id.vi, 4).slice(2) + algoHex(di, 4).slice(2)) ||
          look(hw, id.hw) ||
          look(T.dmeKwpVi, algoHex(id.vi, 4));
        if (!a) {
          a = look(T.dmeKwpDi, algoHex(di, 4));
          const c1 = String.fromCharCode((id.vi >> 8) & 0xff);
          const c2 = String.fromCharCode(id.vi & 0xff);
          const alnum = (c) => /^[0-9A-Z]$/.test(c);
          const key =
            (alnum(c1) && alnum(c2) ? c1 + c2 : algoHex(id.vi, 4)) +
            algoHex(di, 4);
          a = look(T.dmeKwpViDi, key) || a;
        }
      }
      break;
    case 'EGS':
      if (!found.kwp) {
        if (id.hw === '22')
          a = (di & 0xf0) === 0x10 || (di & 0xf0) === 0x40 ? 0xf : 0xc;
        else a = look(T.egsHw, id.hw);
      } else {
        if (found.addr === m.address && id.vi === 0x324d && di === 0x550)
          a = 0xb;
        const byDi = {
          0x200: 4,
          0x201: 6,
          0x202: 7,
          0x203: 8,
          0x204: 9,
          0x490: 0x1e,
          0x960: 0x1c,
          0xc80: 5,
          0xd00: 0x19,
          0xe20: 0x1a,
          0xf20: 3,
        };
        a = byDi[di] || a;
      }
      break;
    case 'ABS':
      if (found.kwp) {
        a = look(T.absKwpDi, algoHex(di, 4));
        break;
      }
      if (id.bi === '04') {
        a = { 0x67: 3, 0x68: 5, 0x69: 10, 0x6a: 0x11, 0x70: 0x11 }[di] || 0;
        if (a) break;
        a = id.ci === 0 ? 4 : 0xb;
      }
      if (id.bi === '24' && [0x6a, 0x70, 0x71].includes(di)) a = 0x11;
      if (a) break;
      {
        const p = await ask(SCANNER_ALGO_WORD.absPart, 0x56);
        if (algoOk(p) && p[1] > 0xb)
          a = look(
            T.absPart,
            algoHex(p[8], 2) + algoHex(p[9], 2) + algoHex(p[10], 2)
          );
      }
      break;
    case 'EWS': {
      a = di === 0x82 ? 3 : 2;
      if (!(di & 0x80)) a = 1;
      if (di === 0xff)
        a = algoOk(await ask(SCANNER_ALGO_WORD.ewsKeys, 0x44)) ? 2 : 1;
      if (algoOk(await ask(SCANNER_ALGO_WORD.ewsFour, 0x44))) a = 4;
      break;
    }
    case 'LEW':
      a = { 0x01: 1, 0x10: 2, 0x20: 3, 0x30: 3, 0xff: 4 }[di] || 0;
      break;
    case 'A/C':
      if (r[1] === 6) a = r[4] - 0x33 >= 0 && r[4] - 0x33 < 2 ? 1 : 0;
      else a = look(T.acDi, algoHex(di, 2));
      break;
    case 'SRS':
      if (found.kwp) {
        a = { 0x560: 10, 0xb20: 11 }[di] || 0;
        break;
      }
      if (di === 0x13 && id.ci > 7) a = 9;
      if (!a) {
        const lo = di & 0xf;
        if (lo >= 3 && lo <= 6) a = 3;
        else if (lo === 7) a = 4;
        else if (lo === 8) a = id.ci === 0x31 ? 6 : 5;
        else if (lo === 9) a = 7;
        if (di === 0x10) a = 8;
        else if (di === 0x11 || di === 0x12) a = 9;
        if (!a) a = { 0: 1, 1: 2, 2: 1 }[id.ci & 0xf] || 0;
      }
      break;
    case 'IKE': {
      const d = algoBcd(di);
      if (r[3] >> 4 === 0xd) {
        if (d === 1 || d === 2 || (d >= 80 && d <= 84)) a = 1;
        break;
      }
      const ranges = [
        [1, 4, 7],
        [5, 14, 8],
        [20, 29, 9],
        [30, 31, 10],
        [32, 40, 0xb],
        [41, 47, 0xc],
        [48, 53, 0xd],
        [54, 64, 0xe],
        [65, 69, 5],
        [70, 79, 6],
        [85, 86, 2],
        [87, 89, 3],
        [90, 94, 0xf],
        [95, 99, 4],
      ];
      for (const [lo, hi, n] of ranges) if (d >= lo && d <= hi) a = n;
      break;
    }
    case 'LCM':
      if (di < 0x10) a = 1;
      else if (di === 0x10) a = 2;
      else if (di === 0x11) a = 3;
      else if (di === 0x12) a = { 0x16: 4, 0x17: 5 }[id.ci] || 0;
      else if (di === 0x13) a = 5;
      else if (di === 0x14) a = 6;
      else if (di >= 0x20 && di <= 0x2f) a = 7;
      else if (di === 0x30) a = 8;
      else if (di === 0x40) a = 9;
      break;
    case 'PDC':
      a = { 0: 1, 1: 2 }[di] || 0;
      break;
    case 'AIC':
      a = algoBcd(di) < 10 ? 1 : 2;
      break;
    case 'ZKE':
      if (di < 0x20) a = 7;
      else if (di <= 0x22) a = 3;
      else if (di === 0x25) a = 5;
      else if ((di >= 0x40 && di <= 0x42) || (di >= 0x50 && di <= 0x52)) a = 8;
      else if ((di >= 0x45 && di <= 0x46) || (di >= 0x55 && di <= 0x56)) a = 9;
      else if (di === 0x80 || di === 0x81) a = 4;
      else if (di === 0x85) a = 6;
      else if (di === 0xa0) a = 1;
      else if (di === 0xa3) a = 2;
      break;
    case 'GR2': {
      const lo = di & 0xf;
      if (lo === 1) a = 1;
      else if (lo === 2 && algoBcd(id.ci) === 4) a = 2;
      else if (lo === 3 && algoBcd(id.ci) === 5) a = 3;
      break;
    }
    case 'RAD':
      a = di < 0x50 ? 1 : di <= 0xff ? 2 : 0;
      break;
    case 'TEL':
      a =
        {
          1: 1,
          2: 1,
          3: 1,
          4: 1,
          5: 8,
          7: 2,
          0x10: 3,
          0x15: 4,
          0x20: 5,
          0x21: 6,
          0x22: 7,
        }[di] || 0;
      break;
    case 'SZM':
      a = { 0x10: 1, 0x20: 2 }[di] || 0;
      break;
    case 'VID':
      a = { 0: 1, 1: 1, 2: 2, 3: 3, 5: 4, 6: 5 }[di] || 0;
      break;
    case 'NAV':
      a = { 1: 1, 2: 2, 3: 2, 4: 3, 5: 4, 6: 5 }[di] || 0;
      break;
    case 'BMBT':
      if (di < 0x11) a = 1;
      else if (di <= 0x20) a = 2;
      else if (di <= 0x30) a = 3;
      else if (di <= 0x39) a = 4;
      else if (di <= 0x50) a = 5;
      else if (di <= 0x60) a = 6;
      else if (di <= 0x80) a = 2;
      break;
    case 'MFL':
      if (r[3] >> 4 === 0xd) a = 3;
      else a = { 1: 1, 2: 2, 3: 2, 0x11: 4 }[di] || 0;
      break;
    case 'RDC': {
      const d = algoBcd(di);
      if (d < 50) a = 1;
      else if (d <= 95) a = 2;
      else if (d === 96) a = 3;
      else if (d === 97) a = 4;
      break;
    }
    case 'DSP':
      a = { 1: 1, 3: 2, 4: 3, 5: 4, 6: 5 }[di] || 6;
      break;
    case 'EHC':
      if ((r[3] & 0xc0) === 0x80) a = 1;
      else a = { 0x14: 2, 0x15: 3, 0x16: 4 }[di] || 0;
      break;
    case 'SMF': {
      a = look(T.smfPart, id.part);
      if (a) break;
      const state = async () => {
        const p = await ask(SCANNER_ALGO_WORD.seatState, 0x72);
        return algoOk(p) ? p : null;
      };
      const heat = async () => {
        const p = await ask(SCANNER_ALGO_WORD.seatHeat, 0x72);
        return algoOk(p) ? { 1: 8, 2: 9 }[p[3] & 3] || 0 : 0;
      };
      const front = [
        [[0x81, 1], 3],
        [[2, 0x82], 2],
        [[4, 0x84], 10],
      ];
      if (di < 0x10) {
        if ((parseInt(id.sw, 16) || 0) < 2) {
          a = 1;
          break;
        }
        const p = await state();
        if (!p) break;
        a = algoSeat(p[3] & 0x87, front);
        if (a) break;
        a = algoSeat(p[7] & 0x87, front);
        if ((p[7] & 0x87) === 0) a = (await heat()) || a;
      } else if (di < 0x20) {
        const p = await state();
        if (p)
          a = algoSeat(p[7] & 0x87, [
            [[0x81, 1], 7],
            [[2, 0x82], 6],
            [[3, 0x83], 5],
            [[4, 0x84], 4],
          ]);
      } else if (di < 0x30) a = await heat();
      break;
    }
    case 'SMB': {
      const p = await ask(SCANNER_ALGO_WORD.seatState, 0xda);
      if (!algoOk(p)) break;
      a = algoSeat(p[3] & 0x87, [
        [[0x81, 1], 2],
        [[2, 0x82], 1],
        [[4, 0x84], 5],
      ]);
      if (a) break;
      a = algoSeat(p[7] & 0x87, [
        [[0x81, 1, 3, 0x83], 4],
        [[2, 0x82, 4, 0x84], 3],
      ]);
      break;
    }
    case 'STH':
      a = di === 1 || di === 2 ? 1 : 0;
      break;
    case 'FGB':
      a = di < 2 ? 1 : di === 4 || di === 0x94 ? 2 : 0;
      break;
    case 'CVM':
      a = look(T.cvmPart, id.part);
      if (!a && di === 1) a = (r[3] & 0xf) === 6 ? 2 : 1;
      if (!a)
        a =
          { 0x20: 3, 1: 1, 2: 4, 0x10: 2, 0x21: 5, 0x22: 5, 0x23: 6 }[di] || 0;
      break;
    case 'SHD':
      if (di === 1 || di === 2) a = 1;
      else if (di === 3 || di === 4) a = 2;
      else if (di === 0x10) a = 3;
      break;
    case 'EKP':
      a = { 1: 1, 3: 2 }[di] || 0;
      break;
    case 'TOENS':
      a = { 1: 1, 0x10: 2 }[di] || 0;
      break;
    case 'EDC':
      a = di < 0x15 ? 2 : 1;
      break;
    case 'NAJ':
      a = di < 2 ? 1 : { 2: 2, 3: 3 }[di] || 0;
      break;
    default:
      a = [
        'VMGP',
        'MID',
        'FID',
        'FMBT',
        'VTG',
        'VTC1',
        'VTC2',
        'SES',
        'HKM',
        'LRA',
        'AHL',
        'XENL',
        'XENR',
        'SPMBT',
        'SPMFT',
        'EML',
        'SEC',
        'CCM',
        'SVT',
        'URS',
        'RIP',
        'ELV',
        'FBZV',
        'SBE',
        'SBBF',
        'RCC',
        'JBIT',
      ].includes(name)
        ? 1
        : 0;
  }
  return a;
}

/**
 * Whether a DME algorithm is a diesel unit; the log names those DDE.
 * @param {number} alg
 * @returns {boolean}
 */
const scannerIsDiesel = (alg) => alg >= 6 && alg <= 0x22;

/**
 * A unit's name as shown: a diesel engine unit is DDE, not DME.
 * @param {ScannerModule} m
 * @param {number|null} [alg]
 * @returns {string}
 */
function scannerUnitLabel(m, alg) {
  if ((m.name === 'DME' || m.name === 'DME2') && alg && scannerIsDiesel(alg))
    return m.name.replace('DME', 'DDE');
  return m.name;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SCANNER_ALGO_TABLE,
    SCANNER_ALGO_WORD,
    scannerAlgoIdent,
    scannerAlgorithm,
    scannerIsDiesel,
    scannerUnitLabel,
  };
}
