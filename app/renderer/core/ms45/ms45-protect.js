// Engine protection and spark-cut rev limiter patch for MS45.1 program
// 0044570LO02S. Cuts ignition only, above the lowest limit in force (rev,
// cold, oil, coolant), via a gate at the spark-scheduling routine's entry.
//
// - Never touch the program's own rev limiter: the safety monitor resets the DME.
// - The gate must sit at the routine's entry (it has two callers).
// - Checksums and signatures are the caller's (ms45Checksums).
/* exported ms45Protect */

const MSP_PROGRAM_VERSION = '0044570LO02S';
const MSP_PROGRAM_VERSION_OFFSET = 0x6031c;
const MSP_FULL_FLASH_LENGTH = 0x100000;
const MSP_MPC_LENGTH = 0x70000;
const MSP_EXT = 0xfff00000;
const MSP_R13 = 0x4017f0;
const MSP_CODE_START = 0xdc860;
const MSP_CODE_END = 0xdcc00; // map switch blocks start here
const MSP_VAR_OIL = -0x4026;
const MSP_VAR_COOLANT = -0x4038;
const MSP_VAR_ENGINE_SPEED = -0x4bec;
const MSP_VAR_OIL_WARNING = -0x2f4c;
const MSP_VAR_LIMIT = -0x4bd6;
const MSP_VAR_LIMP = -0x406b;
const MSP_TEMP_OFFSET = 40;
const MSP_NO_CUT = 0x7fff;
const MSP_ENTRY = 0x377a8; // spark scheduling routine
const MSP_ENTRY_WORD = 0x7c0802a6; // its first instruction (mflr r0)
/** Calls an older patch redirected: [call site in MPC, stock target]. */
const MSP_OLD_SITES = [
  [0x379cc, 0x377a8],
  [0x193c4, 0x1f938],
  [0x1976c, 0x1f938],
];
// Limiter store an older patch hooked; restore it on rebuild.
const MSP_LIMIT_SITE = 0x96950;
const MSP_LIMIT_STORE = 0xb3cdb42a;
// Stock limit tables, one 16-bit rpm per gear (0 = neutral).
const MSP_CAL_START = 0x40000;
const MSP_LIMIT_TABLES = { 1: 0x612e, 2: 0x60d4, 3: 0x60e6 }; // manual, automated manual, automatic
const MSP_LIMIT_TABLE_GEARS = 9;
const MSP_RAM_TRANSMISSION = 0x3feaab;
const MSP_RPM_MIN = 2000;
const MSP_RPM_MAX = 8000;
const MSP_TEMP_MIN = 0;
const MSP_TEMP_MAX = 200;
const MSP_DEFAULTS = Object.freeze({
  sparkCut: true,
  oilC: 130,
  oilRpm: 4500,
  coolantC: 115,
  coolantRpm: 4500,
  coldWarmC: 50,
  coldRpm: 3500,
});
const MSP_BLT = 12;
const MSP_BGE = 4;
const MSP_BNE = 4; // with bi 2 (EQ bit)

function mspD(op, rt, ra, imm) {
  return ((op << 26) | (rt << 21) | (ra << 16) | (imm & 0xffff)) >>> 0;
}
function mspRead32(data, at) {
  return (
    ((data[at] << 24) |
      (data[at + 1] << 16) |
      (data[at + 2] << 8) |
      data[at + 3]) >>>
    0
  );
}
function mspWrite32(data, at, v) {
  data[at] = (v >>> 24) & 0xff;
  data[at + 1] = (v >>> 16) & 0xff;
  data[at + 2] = (v >>> 8) & 0xff;
  data[at + 3] = v & 0xff;
}
/** Target of a branch-and-link at `pc`, or null. */
function mspCallTarget(word, pc) {
  if (word >>> 26 !== 18 || (word & 3) !== 1) return null;
  let offset = word & 0x03fffffc;
  if (offset & 0x02000000) offset -= 0x04000000;
  return (pc + offset) >>> 0;
}
function mspBranch(from, to, link) {
  const d = (to - from) | 0;
  if (d < -0x2000000 || d >= 0x2000000 || d & 3)
    throw new Error('branch out of range');
  return ((18 << 26) | (d & 0x03fffffc) | (link ? 1 : 0)) >>> 0;
}
function mspInArea(address) {
  return (
    address != null &&
    address >= MSP_EXT + MSP_CODE_START &&
    address < MSP_EXT + MSP_CODE_END
  );
}
/** Gate an older patch's site calls, or null. */
function mspOldGateOf(mpc, site) {
  const target = mspCallTarget(mspRead32(mpc, site), site);
  return mspInArea(target) ? target : null;
}
/** Gate the scheduling routine jumps to first, or null. */
function mspGateOf(mpc) {
  const word = mspRead32(mpc, MSP_ENTRY);
  if (word >>> 26 !== 18 || (word & 3) !== 0) return null;
  let offset = word & 0x03fffffc;
  if (offset & 0x02000000) offset -= 0x04000000;
  const target = (MSP_ENTRY + offset) >>> 0;
  return mspInArea(target) ? target : null;
}
/** Whether an older patch hooked the limiter store. */
function mspLimitHooked(flash) {
  const target = mspCallTarget(
    mspRead32(flash, MSP_LIMIT_SITE),
    MSP_EXT + MSP_LIMIT_SITE
  );
  return mspInArea(target);
}
const mspHex = (v) => `0x${v.toString(16).toUpperCase()}`;

/** Config with defaults filled in. */
function mspConfig(config) {
  return { ...MSP_DEFAULTS, ...(config || {}) };
}
function mspHasLimits(cfg) {
  return cfg.coldWarmC != null || cfg.oilC != null || cfg.coolantC != null;
}
function mspEnabled(cfg) {
  return cfg.sparkCut || mspHasLimits(cfg);
}

/**
 * Gate code: returns without scheduling a spark once engine speed reaches
 * the lowest cut rpm in force (r12), else runs the routine on.
 */
function mspGate(at, cfg) {
  const items = [];
  const labels = new Map();
  let serial = 0;
  const emit = (w) => items.push(w >>> 0);
  const branchIf = (bo, bi, label) => items.push({ bo, bi, label });
  const place = (label) => labels.set(label, at + 4 * items.length);
  const li = (rt, v) => emit(mspD(14, rt, 0, v));
  const lower = (rpm) => {
    const keep = `keep${serial++}`;
    emit(mspD(10, 0, 12, rpm)); // cmplwi r12,rpm
    branchIf(MSP_BLT, 0, keep); // already lower: keep it
    li(12, rpm);
    place(keep);
  };
  const when = (variable, temp, skipIf, limit, extra) => {
    const skip = `skip${serial++}`;
    emit(mspD(34, 11, 13, variable)); // lbz r11,temp(r13)
    emit(mspD(10, 0, 11, temp + MSP_TEMP_OFFSET)); // cmplwi r11,temp
    branchIf(skipIf, 0, skip);
    lower(limit);
    if (extra) extra();
    place(skip);
  };

  li(12, MSP_NO_CUT);
  if (cfg.sparkCut) {
    emit(mspD(34, 11, 13, MSP_VAR_LIMP)); // lbz r11,limp(r13)
    emit(mspD(11, 0, 11, 0)); // cmpwi r11,0
    branchIf(MSP_BNE, 2, 'limp');
    emit(mspD(40, 12, 13, MSP_VAR_LIMIT)); // lhz r12,limit(r13)
    place('limp');
  }
  if (cfg.coldWarmC != null)
    when(MSP_VAR_COOLANT, cfg.coldWarmC, MSP_BGE, cfg.coldRpm);
  if (cfg.oilC != null)
    when(MSP_VAR_OIL, cfg.oilC, MSP_BLT, cfg.oilRpm, () => {
      li(11, 1);
      emit(mspD(38, 11, 13, MSP_VAR_OIL_WARNING)); // stb r11,warning(r13)
    });
  if (cfg.coolantC != null)
    when(MSP_VAR_COOLANT, cfg.coolantC, MSP_BLT, cfg.coolantRpm);
  emit(mspD(40, 0, 13, MSP_VAR_ENGINE_SPEED)); // lhz r0,N(r13)
  emit(((31 << 26) | (0 << 16) | (12 << 11) | (32 << 1)) >>> 0); // cmplw r0,r12
  emit(((19 << 26) | (MSP_BGE << 21) | (16 << 1)) >>> 0); // bgelr: no spark
  emit(MSP_ENTRY_WORD);
  items.push({ address: MSP_ENTRY + 4 });

  return items.map((it, i) => {
    const pc = at + 4 * i;
    if (typeof it === 'number') return it;
    if (it.address != null) return mspBranch(pc, it.address, false);
    const d = labels.get(it.label) - pc;
    return ((16 << 26) | (it.bo << 21) | (it.bi << 16) | (d & 0xfffc)) >>> 0;
  });
}

/** Gate code and its address (null when everything is off). */
function mspBuildCode(cfg) {
  const gate = mspEnabled(cfg) ? MSP_EXT + MSP_CODE_START : null;
  const words = gate == null ? [] : mspGate(gate, cfg);
  const code = new Uint8Array(4 * words.length);
  words.forEach((w, i) => mspWrite32(code, 4 * i, w));
  if (MSP_CODE_START + code.length > MSP_CODE_END)
    throw new Error('the code does not fit in the free flash area');
  return { code, gate };
}

/** Config read back from the gate code, unchecked. */
function mspDecode(flash, mpc) {
  const cfg = {
    ...MSP_DEFAULTS,
    sparkCut: false,
    oilC: null,
    coolantC: null,
    coldWarmC: null,
  };
  const gate = mspGateOf(mpc);
  if (gate == null) return cfg;
  const imm = (w) => w & 0xffff;
  let at = gate - MSP_EXT + 4; // past li r12,NO_CUT
  if (mspRead32(flash, at) === mspD(34, 11, 13, MSP_VAR_LIMP)) {
    cfg.sparkCut = true;
    at += 16;
  }
  for (let guard = 0; guard < 3; guard++) {
    const load = mspRead32(flash, at);
    const temp = imm(mspRead32(flash, at + 4)) - MSP_TEMP_OFFSET;
    const kind = (mspRead32(flash, at + 8) >>> 21) & 31;
    const rpm = imm(mspRead32(flash, at + 12));
    if (load === mspD(34, 11, 13, MSP_VAR_OIL)) {
      cfg.oilC = temp;
      cfg.oilRpm = rpm;
      at += 32;
    } else if (load !== mspD(34, 11, 13, MSP_VAR_COOLANT)) break;
    else if (kind === MSP_BGE) {
      cfg.coldWarmC = temp;
      cfg.coldRpm = rpm;
      at += 24;
    } else {
      cfg.coolantC = temp;
      cfg.coolantRpm = rpm;
      at += 24;
    }
  }
  return cfg;
}

const ms45Protect = {
  SUPPORTED_PROGRAM_VERSION: MSP_PROGRAM_VERSION,
  DEFAULTS: MSP_DEFAULTS,
  RPM_RANGE: [MSP_RPM_MIN, MSP_RPM_MAX],
  TEMP_RANGE: [MSP_TEMP_MIN, MSP_TEMP_MAX],
  CODE_START: MSP_CODE_START,
  /** RAM to check on the car before trusting the limits. */
  RAM: {
    oilTemp: MSP_R13 + MSP_VAR_OIL,
    coolantTemp: MSP_R13 + MSP_VAR_COOLANT,
    oilWarning: MSP_R13 + MSP_VAR_OIL_WARNING,
    revLimit: MSP_R13 + MSP_VAR_LIMIT,
    transmission: MSP_RAM_TRANSMISSION,
  },
  /** Span covering all three stock limit tables. */
  LIMIT_TABLES_START: MSP_CAL_START + MSP_LIMIT_TABLES[2],
  LIMIT_TABLES_END:
    MSP_CAL_START + MSP_LIMIT_TABLES[1] + 2 * MSP_LIMIT_TABLE_GEARS - 1,

  /**
   * The stock in-gear rev limit from the limit tables.
   * @param {Uint8Array} tables
   * @param {number|null} [transmission] - 1 manual, 2 SMG, 3 auto; lowest if absent.
   * @returns {number|null}
   */
  stockLimit(tables, transmission) {
    const length =
      ms45Protect.LIMIT_TABLES_END - ms45Protect.LIMIT_TABLES_START;
    if (!tables || tables.length !== length + 1) return null;
    const highest = (kind) => {
      const at =
        MSP_CAL_START + MSP_LIMIT_TABLES[kind] - ms45Protect.LIMIT_TABLES_START;
      let rpm = 0;
      for (let gear = 1; gear < MSP_LIMIT_TABLE_GEARS; gear++)
        rpm = Math.max(
          rpm,
          (tables[at + 2 * gear] << 8) | tables[at + 2 * gear + 1]
        );
      return rpm;
    };
    const rpm = MSP_LIMIT_TABLES[transmission]
      ? highest(transmission)
      : Math.min(highest(1), highest(2), highest(3));
    return rpm >= MSP_RPM_MIN && rpm <= MSP_RPM_MAX ? rpm : null;
  },

  /**
   * What is wrong with a config, or null. A null temperature turns its limit off.
   * @param {object} config
   * @returns {string|null}
   */
  configError(config) {
    const c = mspConfig(config);
    const whole = (v) => Number.isInteger(v);
    const rpms = [
      ['oil limit', c.oilRpm, c.oilC != null],
      ['coolant limit', c.coolantRpm, c.coolantC != null],
      ['cold limit', c.coldRpm, c.coldWarmC != null],
    ];
    for (const [name, rpm, used] of rpms) {
      if (!used) continue;
      if (!whole(rpm) || rpm < MSP_RPM_MIN || rpm > MSP_RPM_MAX)
        return `The ${name} must be ${MSP_RPM_MIN} to ${MSP_RPM_MAX} rpm.`;
    }
    const temps = [
      ['oil temperature', c.oilC],
      ['coolant temperature', c.coolantC],
      ['warm-up temperature', c.coldWarmC],
    ];
    for (const [name, t] of temps) {
      if (t == null) continue;
      if (!whole(t) || t < MSP_TEMP_MIN || t > MSP_TEMP_MAX)
        return `The ${name} must be ${MSP_TEMP_MIN} to ${MSP_TEMP_MAX} °C.`;
    }
    if (!mspEnabled(c)) return 'Everything is switched off.';
    if (c.coolantC != null && c.coldWarmC != null && c.coldWarmC > c.coolantC)
      return 'The warm-up temperature is above the maximum coolant temperature.';
    return null;
  },

  /**
   * One line per part that is on.
   * @param {object} config
   * @returns {string[]}
   */
  describe(config) {
    const c = mspConfig(config);
    const lines = [];
    if (c.sparkCut) lines.push('spark cut at the rev limit');
    if (c.coldWarmC != null)
      lines.push(
        `cold: spark cut at ${c.coldRpm} rpm until the coolant is at ${c.coldWarmC} °C`
      );
    if (c.oilC != null)
      lines.push(
        `oil at ${c.oilC} °C or more: spark cut at ${c.oilRpm} rpm, oil-temperature warning`
      );
    if (c.coolantC != null)
      lines.push(
        `coolant at ${c.coolantC} °C or more: spark cut at ${c.coolantRpm} rpm`
      );
    return lines;
  },

  /**
   * Whether the pair carries any version of the patch.
   * @param {Uint8Array} flash
   * @param {Uint8Array} mpc
   * @returns {boolean}
   */
  isApplied(flash, mpc) {
    if (!flash || flash.length !== MSP_FULL_FLASH_LENGTH) return false;
    if (!mpc || mpc.length !== MSP_MPC_LENGTH) return false;
    return mspGateOf(mpc) != null || ms45Protect.isOutdated(flash, mpc);
  },

  /**
   * Whether the pair carries an older version of the patch.
   * @param {Uint8Array} flash
   * @param {Uint8Array} mpc
   * @returns {boolean}
   */
  isOutdated(flash, mpc) {
    if (!flash || flash.length !== MSP_FULL_FLASH_LENGTH) return false;
    if (!mpc || mpc.length !== MSP_MPC_LENGTH) return false;
    return (
      mspLimitHooked(flash) ||
      MSP_OLD_SITES.some(([site]) => mspOldGateOf(mpc, site) != null)
    );
  },

  /**
   * Config this builder patched the pair with, or null.
   * @param {Uint8Array} flash
   * @param {Uint8Array} mpc
   * @returns {object|null}
   */
  installed(flash, mpc) {
    if (!ms45Protect.isApplied(flash, mpc)) return null;
    if (ms45Protect.isOutdated(flash, mpc)) return null;
    const cfg = mspDecode(flash, mpc);
    if (ms45Protect.configError(cfg)) return null;
    const built = mspBuildCode(cfg);
    for (let i = 0; i < built.code.length; i++)
      if (flash[MSP_CODE_START + i] !== built.code[i]) return null;
    if (mspRead32(mpc, MSP_ENTRY) !== mspBranch(MSP_ENTRY, built.gate, false))
      return null;
    return cfg;
  },

  /**
   * Why this pair cannot take the patch, or null.
   * @param {Uint8Array} flash
   * @param {Uint8Array} mpc
   * @returns {string|null}
   */
  blockedReason(flash, mpc) {
    if (!flash || flash.length !== MSP_FULL_FLASH_LENGTH)
      return 'This needs a full 1 MB external flash image.';
    if (!mpc || mpc.length !== MSP_MPC_LENGTH)
      return 'This needs the 448 KB MPC (internal flash) image.';
    let version = '';
    for (let i = 0; i < MSP_PROGRAM_VERSION.length; i++)
      version += String.fromCharCode(flash[MSP_PROGRAM_VERSION_OFFSET + i]);
    if (version !== MSP_PROGRAM_VERSION)
      return `This is only built for program ${MSP_PROGRAM_VERSION}, and this image is another one.`;
    if (mspRead32(mpc, MSP_ENTRY) !== MSP_ENTRY_WORD && mspGateOf(mpc) == null)
      return `The MPC does not carry the expected spark scheduling routine at ${mspHex(MSP_ENTRY)}.`;
    for (const [site, original] of MSP_OLD_SITES) {
      const stock = mspRead32(mpc, site) === mspBranch(site, original, true);
      if (!stock && mspOldGateOf(mpc, site) == null)
        return `The MPC does not carry the expected ignition call at ${mspHex(site)}.`;
    }
    if (
      mspRead32(flash, MSP_LIMIT_SITE) !== MSP_LIMIT_STORE &&
      !mspLimitHooked(flash)
    )
      return `The program does not store its engine speed limit at ${mspHex(MSP_LIMIT_SITE)} the expected way.`;
    if (ms45Protect.isApplied(flash, mpc)) return null;
    // defaults turn everything on: the largest code
    const need = MSP_CODE_START + mspBuildCode(MSP_DEFAULTS).code.length;
    for (let i = MSP_CODE_START; i < need; i++) {
      if (flash[i] !== 0xff)
        return `The external flash is not empty at ${mspHex(MSP_CODE_START)}, so it carries some other modification there.`;
    }
    return null;
  },

  /**
   * Copies of the pair with any version of the patch removed.
   * @param {Uint8Array} flash
   * @param {Uint8Array} mpc
   * @returns {{flash: Uint8Array, mpc: Uint8Array}}
   */
  remove(flash, mpc) {
    const out = { flash: Uint8Array.from(flash), mpc: Uint8Array.from(mpc) };
    if (mspGateOf(out.mpc) != null)
      mspWrite32(out.mpc, MSP_ENTRY, MSP_ENTRY_WORD);
    else if (mspRead32(out.mpc, MSP_ENTRY) !== MSP_ENTRY_WORD)
      throw new Error(
        `the routine at ${mspHex(MSP_ENTRY)} begins with neither its own instruction nor a protection gate`
      );
    for (const [site, original] of MSP_OLD_SITES) {
      const stock = mspBranch(site, original, true);
      if (mspRead32(out.mpc, site) === stock) continue;
      if (mspOldGateOf(out.mpc, site) == null)
        throw new Error(
          `the call at ${mspHex(site)} is neither stock nor a protection gate`
        );
      mspWrite32(out.mpc, site, stock);
    }
    if (mspLimitHooked(out.flash))
      mspWrite32(out.flash, MSP_LIMIT_SITE, MSP_LIMIT_STORE);
    else if (mspRead32(out.flash, MSP_LIMIT_SITE) !== MSP_LIMIT_STORE)
      throw new Error(
        `the limiter's store at ${mspHex(MSP_LIMIT_SITE)} is neither stock nor an earlier protection hook`
      );
    out.flash.fill(0xff, MSP_CODE_START, MSP_CODE_END);
    return out;
  },

  /**
   * Patched copies of the pair; checksums are the caller's.
   * @param {Uint8Array} flash
   * @param {Uint8Array} mpc
   * @param {object} [config]
   * @returns {{flash: Uint8Array, mpc: Uint8Array, config: object, codeBytes: number, replaced: boolean, log: string[]}}
   */
  apply(flash, mpc, config) {
    const cfg = mspConfig(config);
    const bad = ms45Protect.configError(cfg);
    if (bad) throw new Error(bad);
    const blocked = ms45Protect.blockedReason(flash, mpc);
    if (blocked) throw new Error(blocked);
    const replaced = ms45Protect.isApplied(flash, mpc);
    const out = replaced
      ? ms45Protect.remove(flash, mpc)
      : { flash: Uint8Array.from(flash), mpc: Uint8Array.from(mpc) };
    const { code, gate } = mspBuildCode(cfg);
    for (let i = 0; i < code.length; i++) {
      if (out.flash[MSP_CODE_START + i] !== 0xff)
        throw new Error(
          `the external flash is not empty at ${mspHex(MSP_CODE_START + i)}`
        );
    }
    out.flash.set(code, MSP_CODE_START);
    mspWrite32(out.mpc, MSP_ENTRY, mspBranch(MSP_ENTRY, gate, false));
    const log = [
      `Engine protection: ${replaced ? 'replaced; ' : ''}a gate on the spark scheduling routine, ${code.length} bytes at external flash ${mspHex(MSP_CODE_START)}`,
      ...ms45Protect.describe(cfg).map((l) => `Engine protection: ${l}`),
    ];
    return { ...out, config: cfg, codeBytes: code.length, replaced, log };
  },
};

if (typeof window !== 'undefined') window.ms45Protect = ms45Protect;
if (typeof module !== 'undefined' && module.exports)
  module.exports = { ms45Protect };
