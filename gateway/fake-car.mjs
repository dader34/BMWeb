#!/usr/bin/env node
/**
 * @file A stand-in car for trying the gateway without one: it answers the
 * identification search on UDP 6811 and diagnostic requests on TCP 6801 of
 * this machine. Only the modules in MODULES answer, each with its job-file
 * index, the VIN and its own reads; other reads are refused as out of range.
 * A profile (JSON: modules by address, each with a name and reads as hex) adds
 * more modules; requests to the functional address get one answer per module.
 * A module's "lists" are the lists it has stored (installed software and
 * the like), by list number as hex.
 * A module's "flashed" is a list of reads, one per flash it takes: each
 * replaces its reads when that flash has been checked, and --state keeps it.
 * Its "faults" are the
 * fault codes it has stored (hex, 3 bytes each) until they are cleared.
 * Its "follows" answer a read with part of the last write to another id, as
 * a motor reports the position it was sent to:
 * { "d941": { "from": "d86e", "bytes": [2, 4], "times": 2 } }.
 * Its "results" answer routines with what follows the routine id, keyed by
 * id ("10ab"), sub-function and id ("030fff"), or those and the data the
 * routine was started with ("030fff:ff10").
 * Its "swt" holds its enabling codes (FSC): "apps" the software ids it
 * knows (application number and upgrade index, 8 hex digits), "fsc" the codes
 * stored by software id, "certs" its certificates by type (1 signature,
 * 2 enabling codes, 3 root). Codes are kept as written, never checked.
 * Its "memory" answers memory reads (23): { "base": "80000000", "file":
 * "flash.bin", "readable": [["80180000", "801ffc03"]], "most": 512 }. A read
 * not wholly inside a readable range is answered with FF, one past the file
 * or longer than "most" bytes is refused.
 * --state FILE keeps what is written to the modules (coding data, stored
 * lists, enabling codes) across restarts.
 * Connections that open with DoIP framing are answered in DoIP.
 * --port N and --control-port N move the car off 6801 and 6811, to run
 * several at once.
 * It answers on this machine only (127.0.0.1); --host ADDR names another of
 * the machine's addresses, 0.0.0.0 all of them.
 * --real HOST with --pass 10,40 hands requests for those modules to the real
 * car at HOST, writes and flashes included, and answers for the rest itself.
 * Made-up data.
 *
 *   node gateway/fake-car.mjs [--vin WBA...] [--profile car.json] [--state state.json] [--port N] [--control-port N]
 *     [--host ADDR]
 *     [--real HOST --pass 10,40 [--nc]]
 */
import fs, { readFileSync } from 'node:fs';
import { createSocket } from 'node:dgram';
import { connect, createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const vinAt = process.argv.indexOf('--vin');
const VIN = vinAt > 0 ? process.argv[vinAt + 1] : 'WBAFR71C7BC263215';
/** The car's ports, as a real one has them, unless set. */
const portArg = (flag, fallback) => {
  const at = process.argv.indexOf(flag);
  return at > 0 ? Number(process.argv[at + 1]) : fallback;
};
const DIAG_PORT = portArg('--port', 6801);
const CONTROL_PORT = portArg('--control-port', 6811);
/** The address the car answers on: this machine only, unless set. */
const hostAt = process.argv.indexOf('--host');
const HOST = hostAt > 0 ? process.argv[hostAt + 1] : '127.0.0.1';
/** The real car and the modules it answers for, when set. */
const realAt = process.argv.indexOf('--real');
const [REAL, realPort] =
  realAt > 0 ? process.argv[realAt + 1].split(':') : [null];
const REAL_PORT = Number(realPort) || 6801;
const passAt = process.argv.indexOf('--pass');
const PASSED = new Set(
  REAL && passAt > 0
    ? process.argv[passAt + 1].split(',').map((a) => parseInt(a, 16))
    : []
);
/** --nc: reach the real car through the system's nc, for a shell macOS keeps off the local network. */
const VIA_NC = process.argv.includes('--nc');
/** --via IF: the network port nc uses, so a second network with the same range cannot take the connection. */
const viaAt = process.argv.indexOf('--via');
const VIA_PORT = viaAt > 0 ? process.argv[viaAt + 1] : '';
/**
 * A connection to the real car through nc, with a socket's write, destroy and events.
 * @returns {object}
 */
function throughNc() {
  const nc = spawn('/usr/bin/nc', [
    ...(VIA_PORT ? ['-b', VIA_PORT] : []),
    REAL,
    String(REAL_PORT),
  ]);
  const link = {
    write: (bytes) => nc.stdin.write(bytes),
    destroy: () => nc.kill(),
    on: (what, then) => {
      if (what === 'data') nc.stdout.on('data', then);
      else if (what === 'close') nc.on('close', then);
      else if (what === 'error') {
        nc.on('error', then);
        nc.stdin.on('error', then);
        nc.stderr.on('data', (d) => then(new Error(String(d).trim())));
      }
      return link;
    },
  };
  return link;
}
// the gateway's second address goes where the gateway goes
if (PASSED.has(0x10)) PASSED.add(0xf0);
/** HSFZ control words: diagnostic data, and the receipt for it. */
const DATA = 0x0001;
const ACK = 0x0002;

/**
 * One HSFZ frame.
 * @param {number} control
 * @param {Buffer} body
 * @returns {Buffer}
 */
function frame(control, body) {
  const head = Buffer.alloc(6);
  head.writeUInt32BE(body.length, 0);
  head.writeUInt16BE(control, 4);
  return Buffer.concat([head, body]);
}

/** The I-level the car left the factory with and still has. */
const ISTUFE = 'F010-10-12-503';
/** The vehicle order: F10 535i, built 01/2011, as F010's profile table knows it (date code 0910, paint, upholstery, options). */
const FA =
  '034194509904509b25d1421613b23cf784638524d04946125554d04934925124d44985134144d15144545595195154125506154d45546164195914165555975966585a18d6ba65b68d75906154d8610000';
/** The vehicle profile the programming engine derives from that order. */
const FP =
  '01120001013480010006010101818101001e22010b80040100a6070100a7091c000e000f0011001600220023002400250026002d0036003b003c0042004f0050005d00600067009c00c100d100e302040263027f046208310b01008e0c0100b90d0101621101009b1301021415010b7f170106fd19010b7d1c010b6cff0103f1';

/**
 * An I-level as the gateway stores it: series, year, month, 2-byte count.
 * @param {string} istufe - e.g. F010-10-12-503
 * @returns {Buffer}
 */
function istufeBytes(istufe) {
  const [series, year, month, count] = istufe.split('-');
  const b = Buffer.alloc(8);
  b.write(series, 0, 'ascii');
  b[4] = Number(year);
  b[5] = Number(month);
  b.writeUInt16BE(Number(count), 6);
  return b;
}

/**
 * Vehicle data with its 2-byte length in front, unsigned.
 * @param {Buffer} data
 * @returns {Buffer}
 */
function withLength(data) {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(data.length, 0);
  return Buffer.concat([len, data]);
}

/**
 * The modules fitted, by diagnostic address: their job-file index (read as
 * 22 F150, looked up in the group files' variant table) as hex, and what
 * else they answer to a read.
 * @type {Record<number, {name: string, index: string, reads?: Record<number, Buffer>, flashed?: Record<number, Buffer>[], faults?: Buffer[]}>}
 */
const MODULES = {
  0x10: {
    name: 'gateway (ZGW_01)',
    index: '0f1310',
    reads: {
      // current, last and factory I-level
      0x100b: Buffer.concat([ISTUFE, ISTUFE, ISTUFE].map(istufeBytes)),
      0x3f06: withLength(Buffer.from(FA, 'hex')),
      0x3f09: withLength(Buffer.from(FP, 'hex')),
      // the default diagnostic session
      0xf186: Buffer.from([0x01]),
      // the layout version of the stored list of installed software; the engine writes 4, 5 or 6
      0x3f1a: Buffer.from([0x05]),
      // IP settings, read before flashing: IPv4, address, mask, default gateway; loopback, where the tester reaches it
      0x172a: Buffer.from([0x00, 127, 0, 0, 1, 255, 0, 0, 0, 0, 0, 0, 0]),
    },
  },
};

/** Buffers by number, from and to hex by hex number. */
const fromHex = (kept) =>
  Object.fromEntries(
    Object.entries(kept || {}).map(([id, hex]) => [
      parseInt(id, 16),
      Buffer.from(hex, 'hex'),
    ])
  );
const toHex = (held) =>
  Object.fromEntries(
    Object.entries(held || {}).map(([id, data]) => [
      Number(id).toString(16),
      data.toString('hex'),
    ])
  );

/** The routine of a unit's enabling codes (FSC); its option byte picks the step. */
const SWT_ROUTINE = 0x0f1f;
/** Its steps. */
const SWT = {
  SWIDS: 1,
  SIGNATURE_ID: 3,
  STATUS: 4,
  CERT_CHECK: 5,
  CERT_READ: 6,
  FSC_WRITE: 7,
  CERT_WRITE: 8,
  FSC_CHECK: 9,
  FSC_CANCEL: 10,
  FSC_READ: 11,
  PERIODIC_CHECK: 12,
  UNIT_DATA: 13,
  SIGNATURE_STATUS: 15,
};
/** Its results: done, no such code, bad parameter. */
const SWT_OK = 0x00,
  SWT_INVALID_FSC = 0xd1,
  SWT_BAD_PARAM = 0xd6;
/** Code and certificate states: none, accepted, cancelled. */
const SWT_NONE = 0,
  SWT_ACCEPTED = 2,
  SWT_CANCELLED = 4;
/** The type every stored code reports: classic, full. */
const SWT_CLASSIC_FULL = 2;
/** Certificate types. */
const CERT_SIGNATURE = '1',
  CERT_FSC = '2',
  CERT_ROOT = '3';

/**
 * A profile's enabling codes as the module keeps them.
 * @param {{apps?: string[], fsc?: Record<string, string>, certs?: Record<string, string>}} swt
 */
function swtFrom(swt) {
  return {
    apps: swt.apps || [],
    fsc: Object.fromEntries(
      Object.entries(swt.fsc || {}).map(([id, data]) => [
        id,
        { data, status: SWT_ACCEPTED },
      ])
    ),
    certs: { ...swt.certs },
  };
}

/**
 * The answer to the enabling-code routine.
 * @param {Object} module
 * @param {number[]} rest The request after its service byte.
 */
function swtAnswer(module, rest) {
  const swt = module.swt;
  const [, , , step, ...args] = rest;
  const head = (result, ...data) =>
    Buffer.concat([
      Buffer.from([0x71, ...rest.slice(0, 4), result]),
      ...data.map((d) => Buffer.from(d)),
    ]);
  const hex = (bytes) => Buffer.from(bytes).toString('hex');
  const certState = (type) => (swt.certs[type] ? SWT_ACCEPTED : SWT_NONE);
  // software id, and the code stored under it
  const id = (at) => hex(args.slice(at, at + 4));
  const code = swt.fsc[id(0)];
  switch (step) {
    case SWT.SWIDS:
      return head(
        SWT_OK,
        [0x01],
        Buffer.concat(swt.apps.map((a) => Buffer.from(a, 'hex')))
      );
    case SWT.STATUS: {
      const ids = [...new Set([...swt.apps, ...Object.keys(swt.fsc)])];
      return head(
        SWT_OK,
        [certState(CERT_ROOT), certState(CERT_SIGNATURE), SWT_ACCEPTED],
        ...ids.map((a) => [
          ...Buffer.from(a, 'hex'),
          certState(CERT_FSC),
          swt.fsc[a] ? swt.fsc[a].status : SWT_NONE,
          SWT_CLASSIC_FULL,
        ])
      );
    }
    case SWT.SIGNATURE_STATUS:
      return head(
        SWT_OK,
        ...swt.apps.map((a) => [...Buffer.from(a, 'hex'), SWT_ACCEPTED])
      );
    case SWT.CERT_READ: {
      const cert = swt.certs[String(args[0])];
      return cert
        ? head(SWT_OK, Buffer.from(cert, 'hex'))
        : head(SWT_BAD_PARAM);
    }
    case SWT.CERT_CHECK:
      return head(swt.certs[String(args[0])] ? SWT_OK : SWT_BAD_PARAM);
    case SWT.CERT_WRITE:
      swt.certs[String(args[0])] = hex(args.slice(5));
      saveState();
      return head(SWT_OK);
    case SWT.FSC_WRITE:
      swt.fsc[id(0)] = { data: hex(args.slice(4)), status: SWT_ACCEPTED };
      saveState();
      return head(SWT_OK);
    case SWT.FSC_READ:
      return code
        ? head(SWT_OK, Buffer.from(code.data, 'hex'))
        : head(SWT_INVALID_FSC);
    case SWT.FSC_CHECK:
    case SWT.PERIODIC_CHECK:
      return head(
        code && code.status === SWT_ACCEPTED ? SWT_OK : SWT_INVALID_FSC
      );
    case SWT.FSC_CANCEL:
      if (!code) return head(SWT_INVALID_FSC);
      code.status = SWT_CANCELLED;
      saveState();
      return head(SWT_OK);
    case SWT.SIGNATURE_ID:
    case SWT.UNIT_DATA:
      return head(SWT_OK);
    default:
      // a unit older than the version read
      return Buffer.from([0x7f, 0x31, OUT_OF_RANGE]);
  }
}

const profileAt = process.argv.indexOf('--profile');
if (profileAt > 0) {
  const profile = JSON.parse(readFileSync(process.argv[profileAt + 1], 'utf8'));
  for (const [addr, m] of Object.entries(profile.modules)) {
    const reads = fromHex(m.reads);
    const known = MODULES[parseInt(addr, 16)];
    if (known) {
      Object.assign(known.reads, reads);
      known.lists = fromHex(m.lists);
      known.results = m.results;
      if (m.swt) known.swt = swtFrom(m.swt);
    } else
      MODULES[parseInt(addr, 16)] = {
        name: m.name,
        index: m.index || '',
        reads,
        lists: fromHex(m.lists),
        flashed: (m.flashed || []).map(fromHex),
        faults: (m.faults || []).map((hex) => Buffer.from(hex, 'hex')),
        follows: Object.fromEntries(
          Object.entries(m.follows || {}).map(([did, f]) => [
            parseInt(did, 16),
            { ...f, from: parseInt(f.from, 16) },
          ])
        ),
        swt: m.swt && swtFrom(m.swt),
        results: m.results,
      };
    if (m.memory)
      MODULES[parseInt(addr, 16)].memory = {
        base: parseInt(m.memory.base, 16),
        data: readFileSync(m.memory.file),
        readable: (m.memory.readable || []).map((r) =>
          r.map((x) => parseInt(x, 16))
        ),
        most: m.memory.most || 0xfff,
      };
  }
}

const stateAt = process.argv.indexOf('--state');
/** The file what is written to the modules is kept in across restarts, if any: by module, its written identifiers and stored lists as hex, and how many flashes it has taken. */
const STATE_FILE = stateAt > 0 ? process.argv[stateAt + 1] : null;
if (STATE_FILE && fs.existsSync(STATE_FILE)) {
  const kept = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  for (const [addr, { written, lists, flashes, swt }] of Object.entries(kept)) {
    const module = MODULES[parseInt(addr, 16)];
    if (!module) continue;
    module.written = fromHex(written);
    module.lists = { ...module.lists, ...fromHex(lists) };
    // flashes taken are not taken again
    module.flashes = flashes || 0;
    module.flashed?.splice(0, module.flashes);
    if (swt) module.swt = swt;
  }
}

/** Writes what every module has been written to the state file. */
function saveState() {
  if (!STATE_FILE) return;
  const all = {};
  for (const [addr, module] of Object.entries(MODULES)) {
    if (!module.written && !module.lists && !module.swt) continue;
    all[Number(addr).toString(16)] = {
      written: toHex(module.written),
      lists: toHex(module.lists),
      ...(module.flashes ? { flashes: module.flashes } : {}),
      swt: module.swt,
    };
  }
  fs.writeFileSync(STATE_FILE, JSON.stringify(all));
}

/** The supply voltage the car reports. */
const SUPPLY_VOLTS = 13.8;
/** Supply voltage reads any module answers, by identifier: volts per count. */
const SUPPLY_READS = {
  // terminal 15
  0xdad1: 0.1,
  // terminal 30 and its switched feeds
  0xdad8: 0.1,
  0xdada: 0.1,
  0xdadb: 0.1,
  0xdadd: 0.1,
  // battery voltage at the engine electronics
  0x460a: 0.015,
};

/** The answer to a supply voltage read, or null for any other identifier. */
function supply(did) {
  const step = SUPPLY_READS[did];
  if (!step) return null;
  const counts = Buffer.alloc(2);
  counts.writeUInt16BE(Math.round(SUPPLY_VOLTS / step));
  return counts;
}

/** A unit's serial number read, and the gateway's list of every unit's serial number. */
const SERIAL_NUMBER = 0xf18c;
const SERIAL_LIST = 0x3f05;

/**
 * A unit's serial number: its own read if it has one, else 10 characters
 * made from its address and the VIN.
 * @param {number} addr
 * @returns {Buffer}
 */
function serialNumber(addr) {
  const own = MODULES[addr].reads?.[SERIAL_NUMBER];
  if (own) return own;
  const hex = addr.toString(16).toUpperCase().padStart(2, '0');
  return Buffer.from(`SN${hex}${VIN.slice(-6)}`, 'ascii');
}

/**
 * The gateway's list of serial numbers: every unit by address with its
 * serial number. A profile's own list for the gateway shows exchanged units.
 * @returns {Buffer}
 */
function serialList() {
  const units = Object.keys(MODULES).map(Number);
  const count = Buffer.alloc(2);
  count.writeUInt16BE(units.length);
  return Buffer.concat([
    count,
    ...units.map((u) => Buffer.concat([Buffer.from([u]), serialNumber(u)])),
  ]);
}

/** The unit that keeps a backup of the gateway's vehicle order and I-levels, and the two halves of the order it holds. */
const VCM_BACKUP = 0x40;
const BACKUP_FA_PARTS = [0x3f1c, 0x3f1d];
const BACKUP_FA_PART_BYTES = 160;
/** The gateway's vehicle order and I-levels, and the length of the I-levels without a signature. */
const VCM_FA = 0x3f06;
const VCM_ISTUFE = 0x100b;
const ISTUFE_BYTES = 24;

/**
 * The backup unit's copy of the gateway's vehicle order or I-levels until
 * its own are written, or null for any other read.
 * @param {number} did
 * @returns {Buffer|null}
 */
function backupRead(did) {
  const gateway = MODULES[GATEWAY];
  const kept = (id) => gateway.written?.[id] || gateway.reads[id];
  if (did === VCM_ISTUFE) return kept(VCM_ISTUFE).subarray(0, ISTUFE_BYTES);
  const part = BACKUP_FA_PARTS.indexOf(did);
  if (part < 0) return null;
  const record = kept(VCM_FA);
  const fa = record.subarray(2, 2 + record.readUInt16BE(0));
  const out = Buffer.alloc(BACKUP_FA_PART_BYTES);
  fa.subarray(part * BACKUP_FA_PART_BYTES).copy(out);
  return out;
}

/** The routine that asks where a stored list (installed software, vehicle order) may be written. */
const LIST_ENTRY = 0x0200;
/** Routines the modules do not have: the status block of the key master and of a key client, and the status of a unit's enabling codes. */
const NOT_FITTED = [0x0215, 0x0233, 0x0f1f];
/** The routine run before and after a stored list is transferred. */
const LIST_PROCESSING = 0x7000;
/** The gateway's routine that takes the VIN from the unit that holds the master VIN. */
const MASTER_VIN = 0x1007;
/** The gateway's routine that checks every unit's identity and rebuilds the list of installed software. */
const GENERATE_SVT = 0x0207;
/** A unit's identity check result in that list: identity correct. */
const IDENTITY_OK = 0x01;
/** The gateway's stored lists: target software, installed software. */
const SVT_SOLL = 1;
const SVT_IST = 2;
/** How a unit is entered in that list when the old list does not name it: UDS unit, on one bus. */
const SVT_UNIT_FLAGS = [0x87, 0x02];
const SVT_UNIT_BUS = 0x01;
/** A unit's software identification read. */
const SVK = 0xf101;

/** A unit's current software identification, or undefined for a unit without one. */
const svkOf = (u) => MODULES[u].written?.[SVK] || MODULES[u].reads?.[SVK];
/** The units the installed-software list names: those with a software identification. */
const svtUnits = () =>
  Object.keys(MODULES)
    .map(Number)
    .filter(svkOf)
    .sort((a, b) => a - b);

/**
 * A unit's software identification as the list keeps it: its read without
 * the fingerprint between the header and the parts.
 * @param {Buffer} svk - the unit's 22 F101 answer
 */
function listedSvk(svk) {
  const parts = svk.readUInt16BE(2);
  return Buffer.concat([
    svk.subarray(0, 4),
    svk.subarray(svk.length - parts * 8),
  ]);
}

/**
 * Rebuilds the gateway's list of installed software from every unit's
 * current software identification, keeping each unit's flags and buses from
 * the old list. The new list is unsigned.
 */
function rebuildSvt() {
  const gateway = MODULES[GATEWAY];
  const old = gateway.lists?.[SVT_IST];
  const kept = new Map();
  let version = gateway.reads[0x3f1a][0];
  let tail = Buffer.alloc(10);
  if (old) {
    const mvt = old.subarray(2, 2 + old.readUInt16BE(0));
    version = mvt[0];
    const count = mvt.readUInt16BE(1);
    const at = (i) => mvt.readUInt16BE(3 + 2 * i);
    const end = at(count);
    for (let i = 0; i < count; i++) {
      const entry = mvt.subarray(at(i), i + 1 < count ? at(i + 1) : end);
      const das = entry[2];
      const buses = entry[3 + das];
      kept.set(entry[3], entry.subarray(0, 4 + das + buses));
    }
    // the HO signature and date
    tail = mvt.subarray(end, end + 10);
  }
  const units = svtUnits();
  const entries = units.map((u) => {
    const head =
      kept.get(u) || Buffer.from([...SVT_UNIT_FLAGS, 1, u, 1, SVT_UNIT_BUS]);
    return Buffer.concat([head, listedSvk(svkOf(u))]);
  });
  const header = Buffer.alloc(5 + 2 * units.length);
  header[0] = version;
  header.writeUInt16BE(units.length, 1);
  let offset = header.length;
  entries.forEach((e, i) => {
    header.writeUInt16BE(offset, 3 + 2 * i);
    offset += e.length;
  });
  header.writeUInt16BE(offset, 3 + 2 * units.length);
  (gateway.lists ||= {})[SVT_IST] = withLength(
    Buffer.concat([header, ...entries, tail])
  );
  saveState();
}

/**
 * A module's stored list by name. The gateway builds its installed-software
 * list when it has none, and its target list is the installed one until a
 * target is written.
 * @param {Object} module
 * @param {number} name
 * @returns {Buffer|undefined}
 */
function storedList(module, name) {
  const stored = module.lists && module.lists[name];
  if (stored || module !== MODULES[GATEWAY]) return stored;
  if (name !== SVT_SOLL && name !== SVT_IST) return undefined;
  if (!module.lists?.[SVT_IST]) rebuildSvt();
  return module.lists[SVT_IST];
}

/**
 * The answer to the identity check: a start rebuilds the list and finishes
 * at once; its results give every listed unit with its check result.
 * @param {number[]} rest The request after its service byte.
 */
function generateSvt(rest) {
  const head = Buffer.from([0x71, rest[0], rest[1], rest[2]]);
  if (rest[0] !== 0x03) {
    rebuildSvt();
    return Buffer.concat([head, Buffer.from([0x00])]);
  }
  const units = svtUnits();
  const count = Buffer.alloc(2);
  count.writeUInt16BE(units.length);
  return Buffer.concat([
    head,
    count,
    Buffer.from(units.flatMap((u) => [u, IDENTITY_OK])),
  ]);
}

/** The most bytes of a stored list a module takes. */
const LIST_BYTES = 0x8000;
/** How a transfer of a stored list gives its address and size: a 1-byte list name, a 4-byte size. */
const LIST_TRANSFER = 0x41;

/** The coding stamp a module keeps: written after each coding, read before. */
const CODING_STAMP = 0x37fe;
/** The stamp of a module not coded here yet: the last 7 characters of the VIN, as the tester writes it. */
const FACTORY_STAMP = Buffer.from(VIN.slice(-7), 'ascii');

/**
 * The answer to a list entry request: the entry is open, uncompressed, and
 * named by the request's last byte; its size is the stored list's, or
 * LIST_BYTES for a list not stored yet.
 * @param {Object} module
 * @param {number[]} rest The request after its service byte.
 */
function listEntry(module, rest) {
  const stored = storedList(module, rest[rest.length - 1]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(stored ? stored.length : LIST_BYTES);
  return Buffer.concat([
    Buffer.from([0x71, rest[0], rest[1], rest[2]]),
    // read method as asked, entry valid and not final
    Buffer.from([rest[3], 0x00]),
    // four processing times, then no compression or encryption
    Buffer.alloc(8),
    Buffer.from([0x00]),
    // lengths of the size and of the name that follow
    Buffer.from([0x41, rest[rest.length - 1]]),
    size,
    Buffer.from([0x00]),
  ]);
}

/** The address every UDS module answers. */
const FUNCTIONAL = 0xdf;
/** The gateway, and the second address it takes routing requests at. */
const GATEWAY = 0x10;
const GATEWAY_ROUTING = 0xf0;
/** The gateway routine that hands a request on to one module. */
const HAND_ON = 0x0f0b;

/**
 * Whether a request to the real gateway is one to hand on to a module this stand-in answers for.
 * @param {number} unit
 * @param {number[]} req
 * @returns {boolean}
 */
function handedToOurs(unit, req) {
  return (
    unit === GATEWAY_ROUTING &&
    req[0] === 0x31 &&
    ((req[2] << 8) | req[3]) === HAND_ON &&
    !PASSED.has(req[4])
  );
}
/** Bit in a sub-function asking for no positive answer. */
const SUPPRESS = 0x80;

/** The longest block a module takes in one transfer, service and counter included. */
const MAX_BLOCK = 0x0ffe;

/** How long a module says its flash steps take, in seconds: erase, check, bootloader install, authentication, reset. */
const FLASH_TIMES = Buffer.from([0, 5, 0, 5, 0, 5, 0, 5, 0, 3]);

/** The status a stored fault reports: test failed, and confirmed. */
const FAULT_STATUS = 0x09;

/** Diagnostic sessions. */
const DEFAULT = 0x01,
  PROGRAMMING = 0x02,
  EXTENDED = 0x03,
  CODING = 0x41;

/** UDS refusal codes. */
const OUT_OF_RANGE = 0x31;
const NOT_SUPPORTED = 0x11;

/**
 * A read answered from the last write it follows, when there has been one.
 * @param {Object} module
 * @param {number} did - id read
 * @returns {Buffer|null}
 */
function followed(module, did) {
  const rule = module.follows && module.follows[did];
  const sent = rule && module.written && module.written[rule.from];
  if (!sent) return null;
  const part = sent.subarray(rule.bytes[0], rule.bytes[1]);
  return Buffer.concat(Array(rule.times || 1).fill(part));
}

/**
 * The fitted module's answer to a UDS request, or null for silence.
 * @param {number} unit - diagnostic address asked
 * @param {number[]} req - service and parameters
 * @returns {Buffer|null}
 */
function answer(unit, req) {
  const module = MODULES[unit === GATEWAY_ROUTING ? GATEWAY : unit];
  if (!module) return null;
  const [sid, ...rest] = req;
  const now = (module.now ||= { session: DEFAULT, state: 0x81, energy: 0 });
  if (sid === 0x22) {
    const did = (rest[0] << 8) | rest[1];
    const data =
      did === 0xf190
        ? Buffer.from(VIN, 'ascii')
        : did === 0xf150
          ? Buffer.from(module.index, 'hex')
          : did === 0xf186
            ? Buffer.from([now.session])
            : did === 0xf100
              ? Buffer.from([now.session, now.state, now.energy, 0])
              : did === 0x2504
                ? FLASH_TIMES
                : did === 0x100a
                  ? Buffer.from([now.energy])
                  : followed(module, did) ||
                    (module.written && module.written[did]) ||
                    (module.reads && module.reads[did]) ||
                    supply(did) ||
                    (did === SERIAL_NUMBER &&
                      serialNumber(
                        unit === GATEWAY_ROUTING ? GATEWAY : unit
                      )) ||
                    (did === SERIAL_LIST &&
                      module === MODULES[GATEWAY] &&
                      serialList()) ||
                    (module === MODULES[VCM_BACKUP] && backupRead(did)) ||
                    (did === CODING_STAMP ? FACTORY_STAMP : null);
    if (!data) return Buffer.from([0x7f, sid, OUT_OF_RANGE]);
    return Buffer.concat([Buffer.from([0x62, rest[0], rest[1]]), data]);
  }
  if (sid === 0x23 && module.memory) {
    const [addrBytes, lenBytes] = [rest[0] & 0x0f, rest[0] >> 4];
    const number = (bytes) => bytes.reduce((n, x) => n * 256 + x, 0);
    const at = number(rest.slice(1, 1 + addrBytes));
    const len = number(rest.slice(1 + addrBytes, 1 + addrBytes + lenBytes));
    const { base, data, readable, most } = module.memory;
    if (!len || len > most || at < base || at + len > base + data.length)
      return Buffer.from([0x7f, sid, OUT_OF_RANGE]);
    const given = readable.some(([a, z]) => at >= a && at + len - 1 <= z);
    return Buffer.concat([
      Buffer.from([0x63]),
      given
        ? data.subarray(at - base, at - base + len)
        : Buffer.alloc(len, 0xff),
    ]);
  }
  if (sid === 0x19) {
    const stored = module.faults || [];
    // each stored fault: its 3-byte code and a status (test failed, confirmed)
    const list = Buffer.concat(
      stored.map((code) => Buffer.from([...code, FAULT_STATUS]))
    );
    if (rest[0] === 0x02 || rest[0] === 0x0a)
      return Buffer.concat([Buffer.from([0x59, rest[0], 0xff]), list]);
    if (rest[0] === 0x01)
      return Buffer.from([0x59, 0x01, 0xff, 0x01, 0, stored.length]);
    // a stored fault's snapshot or extended data: the fault and its status, no records
    if ((rest[0] === 0x04 || rest[0] === 0x06) && rest.length >= 4) {
      const code = rest.slice(1, 4);
      if (!stored.some((c) => c.equals(Buffer.from(code))))
        return Buffer.from([0x7f, sid, OUT_OF_RANGE]);
      return Buffer.from([0x59, rest[0], ...code, FAULT_STATUS]);
    }
    return Buffer.from([0x7f, sid, OUT_OF_RANGE]);
  }
  // clearing the fault memory empties it
  if (sid === 0x14) {
    module.faults = [];
    return Buffer.from([0x54]);
  }
  // coding data written is kept, and read back as written
  if (sid === 0x2e && rest.length >= 2) {
    const did = (rest[0] << 8) | rest[1];
    if (did === 0xf15a && now.session === PROGRAMMING) now.state = 3;
    (module.written ||= {})[did] = Buffer.from(rest.slice(2));
    saveState();
    return Buffer.from([0x6e, rest[0], rest[1]]);
  }
  // a stored list is kept as sent, and sent back as kept
  if (sid === 0x34 && rest[1] === LIST_TRANSFER) {
    now.list = { name: rest[2], taken: [] };
    return Buffer.from([0x74, 0x20, MAX_BLOCK >> 8, MAX_BLOCK & 0xff]);
  }
  if (sid === 0x35 && rest[1] === LIST_TRANSFER) {
    const stored = storedList(module, rest[2]);
    if (!stored) return Buffer.from([0x7f, sid, OUT_OF_RANGE]);
    now.list = { left: stored };
    return Buffer.from([0x75, 0x20, MAX_BLOCK >> 8, MAX_BLOCK & 0xff]);
  }
  if (sid === 0x36 && now.list) {
    if (now.list.taken) {
      now.list.taken.push(Buffer.from(rest.slice(1)));
      return Buffer.from([0x76, rest[0]]);
    }
    // a block holds its service and counter, then data
    const block = now.list.left.subarray(0, MAX_BLOCK - 2);
    now.list.left = now.list.left.subarray(block.length);
    return Buffer.concat([Buffer.from([0x76, rest[0]]), block]);
  }
  if (sid === 0x37 && now.list) {
    if (now.list.taken) {
      (module.lists ||= {})[now.list.name] = Buffer.concat(now.list.taken);
      saveState();
    }
    now.list = null;
    return Buffer.from([0x77]);
  }
  // flashing: any download is taken, in blocks of up to MAX_BLOCK bytes
  if (sid === 0x34) {
    now.state = 5;
    return Buffer.from([0x74, 0x20, MAX_BLOCK >> 8, MAX_BLOCK & 0xff]);
  }
  if (sid === 0x36) {
    now.state = 6;
    module.received = (module.received || 0) + rest.length - 1;
    return Buffer.from([0x76, rest[0]]);
  }
  if (sid === 0x37) {
    now.state = 7;
    return Buffer.from([0x77]);
  }
  // routines (checks, erase, signature checks) all succeed
  if (sid === 0x31 && rest.length >= 3) {
    const routine = (rest[1] << 8) | rest[2];
    // the steps of a flash, each a state the tester reads back
    if (now.session === PROGRAMMING) {
      if (routine === 0xff00) now.state = 4;
      if (routine === 0x0202) now.state = 8;
      if (routine === 0xff01) now.state = 9;
    } else if (routine === 0x0f0c) {
      // energy mode: 3 is the flash mode
      now.energy = rest[3] || 0;
      if (now.session === EXTENDED && now.energy === 3) now.state = 0x81;
    } else if (routine === 0x1003 && now.session === EXTENDED) now.state = 0x84;
    // the closing check of a flash: the module now holds what that flash brought
    if (routine === 0xff01 && module.received && module.flashed?.length) {
      // kept as written, so the state file holds the new software
      Object.assign((module.written ||= {}), module.flashed.shift());
      module.flashes = (module.flashes || 0) + 1;
      saveState();
      console.log(`${module.name}: flashed, ${module.received} bytes received`);
      module.received = 0;
    }
    if (routine === SWT_ROUTINE && module.swt) return swtAnswer(module, rest);
    // kept results: by sub-function, id and what the routine was started
    // with (030fff:ff10), by sub-function and id (030fff), or by id (10ab)
    const id = routine.toString(16).padStart(4, '0');
    const sub = rest[0].toString(16).padStart(2, '0') + id;
    if (rest[0] === 1)
      (now.started ||= {})[id] = Buffer.from(rest.slice(3)).toString('hex');
    const results = module.results || {};
    const kept =
      results[`${sub}:${now.started?.[id]}`] ?? results[sub] ?? results[id];
    if (kept !== undefined)
      return Buffer.concat([
        Buffer.from([0x71, ...rest.slice(0, 3)]),
        Buffer.from(kept, 'hex'),
      ]);
    // the tester then treats the unit as one without them
    if (NOT_FITTED.includes(routine))
      return Buffer.from([0x7f, sid, OUT_OF_RANGE]);
    if (routine === LIST_ENTRY) return listEntry(module, rest);
    if (routine === GENERATE_SVT && module === MODULES[GATEWAY])
      return generateSvt(rest);
    // the flash check, the list processing steps and the VIN update answer 1 for a correct result; the others answer 0
    const result =
      routine === 0xff01 ||
      routine === LIST_PROCESSING ||
      routine === MASTER_VIN
        ? 0x01
        : 0x00;
    return Buffer.from([0x71, rest[0], rest[1], rest[2], result]);
  }
  // security access: a random seed, as a real unit gives; any key is taken
  if (sid === 0x27) {
    if (rest[0] % 2)
      return Buffer.concat([Buffer.from([0x67, rest[0]]), randomBytes(8)]);
    if (now.session === PROGRAMMING || now.session === CODING) now.state = 2;
    return Buffer.from([0x67, rest[0]]);
  }
  // a session starts in its first state; a reset ends in the default session
  if (sid === 0x10 || sid === 0x11) {
    const session = sid === 0x10 ? rest[0] & ~SUPPRESS : DEFAULT;
    if (session !== now.session || sid === 0x11) {
      now.session = session;
      now.state =
        session === PROGRAMMING || session === CODING
          ? 1
          : session === EXTENDED
            ? 0x86
            : 0x81;
    }
  }
  if (now.session === EXTENDED) {
    if (sid === 0x85) now.state = 0x82;
    if (sid === 0x28) now.state = 0x83;
  }
  if (rest[0] & SUPPRESS && [0x10, 0x11, 0x28, 0x3e, 0x85].includes(sid))
    return null;
  // sessions answer with their timing: 50 ms, 5 s while pending
  if (sid === 0x10) return Buffer.from([0x50, rest[0], 0x00, 0x32, 0x01, 0xf4]);
  // tester present, reset, communication control, fault-memory switch
  if ([0x3e, 0x11, 0x28, 0x85].includes(sid))
    return Buffer.from([sid + 0x40, ...rest.slice(0, 1)]);
  return Buffer.from([0x7f, sid, NOT_SUPPORTED]);
}

// the identification search: answer with the diagnostic address, MAC and VIN
const udp = createSocket({ type: 'udp4', reuseAddr: true });
udp.on('message', (msg, from) => {
  if (msg.length < 6 || msg.readUInt16BE(4) !== 0x11) return;
  const body = Buffer.from(`DIAGADR10BMWMAC001A37B8A3FFBMWVIN${VIN}`);
  udp.send(frame(0x11, body), from.port, from.address);
  console.log(`search from ${from.address}: answered with ${VIN}`);
});
udp.bind(CONTROL_PORT, HOST);

/** --capture FILE: every telegram in full, with its time and connection. */
const captureAt = process.argv.indexOf('--capture');
const capture =
  captureAt > 0 ? fs.openSync(process.argv[captureAt + 1], 'a') : null;
let connections = 0;
/**
 * Writes one telegram to the capture file.
 * @param {number} conn
 * @param {string} way - '->' to the car, '<-' from it
 * @param {number} from
 * @param {number} to
 * @param {Buffer|number[]} data
 */
function captured(conn, way, from, to, data) {
  if (capture === null) return;
  const hex = (n) => n.toString(16).padStart(2, '0');
  const bytes = Buffer.from(data);
  // a block of flash data: its start and its length
  const text =
    bytes[0] === 0x36 && bytes.length > 24
      ? `${bytes.subarray(0, 10).toString('hex')}... (${bytes.length} bytes)`
      : bytes.toString('hex');
  fs.writeSync(
    capture,
    `${new Date().toISOString()} #${conn} ${way} ${hex(from)}>${hex(to)} ${text}\n`
  );
}

/** DoIP payload types: routing activation, alive check, diagnostic message and its receipt. */
const DOIP = {
  ACTIVATE: 0x0005,
  ACTIVATED: 0x0006,
  ALIVE: 0x0007,
  ALIVE_ANSWER: 0x0008,
  MESSAGE: 0x8001,
  RECEIPT: 0x8002,
};
/** The gateway's DoIP address; units take their diagnostic address. */
const DOIP_GATEWAY = 0x0010;

/** Whether a connection's first bytes are a DoIP header (version, then its inverse). */
const isDoip = (b) =>
  (b[0] === 0x02 || b[0] === 0x03) && b[1] === (~b[0] & 0xff);

/**
 * One DoIP frame.
 * @param {number} type
 * @param {Buffer} payload
 */
function doipFrame(type, payload) {
  const head = Buffer.from([0x03, 0xfc, 0, 0, 0, 0, 0, 0]);
  head.writeUInt16BE(type, 2);
  head.writeUInt32BE(payload.length, 4);
  return Buffer.concat([head, payload]);
}

/**
 * Answers the whole DoIP frames in a connection's buffer, as the gateway does
 * for the units behind it; returns what is left.
 * @param {import('node:net').Socket} s
 * @param {number} conn
 * @param {Buffer} buf
 */
function doipFrames(s, conn, buf) {
  while (buf.length >= 8 && buf.length >= 8 + buf.readUInt32BE(4)) {
    const type = buf.readUInt16BE(2);
    const body = buf.subarray(8, 8 + buf.readUInt32BE(4));
    buf = buf.subarray(8 + body.length);
    if (type === DOIP.ACTIVATE) {
      // routing activated for the tester that asked
      const reply = Buffer.alloc(9);
      body.copy(reply, 0, 0, 2);
      reply.writeUInt16BE(DOIP_GATEWAY, 2);
      reply[4] = 0x10;
      s.write(doipFrame(DOIP.ACTIVATED, reply));
    } else if (type === DOIP.ALIVE) {
      s.write(doipFrame(DOIP.ALIVE_ANSWER, Buffer.from([0x0e, 0xf4])));
    } else if (type === DOIP.MESSAGE && body.length >= 5) {
      const tester = body.readUInt16BE(0);
      const target = body.readUInt16BE(2);
      const req = [...body.subarray(4)];
      captured(conn, '->', tester & 0xff, target & 0xff, req);
      s.write(
        doipFrame(
          DOIP.RECEIPT,
          Buffer.concat([
            body.subarray(2, 4),
            body.subarray(0, 2),
            Buffer.from([0]),
          ])
        )
      );
      const unit = target & 0xff;
      const from =
        unit === FUNCTIONAL ? Object.keys(MODULES).map(Number) : [unit];
      for (const u of from) {
        const r = answer(u, req);
        if (!r || (unit === FUNCTIONAL && r[0] === 0x7f)) continue;
        captured(conn, '<-', u, tester & 0xff, r);
        const addr = Buffer.alloc(4);
        addr.writeUInt16BE((target & 0xff00) | u, 0);
        addr.writeUInt16BE(tester, 2);
        s.write(doipFrame(DOIP.MESSAGE, Buffer.concat([addr, r])));
      }
    }
  }
  return buf;
}

// diagnostic requests: a receipt, then the answer from the unit asked
createServer((s) => {
  const conn = ++connections;
  let buf = Buffer.alloc(0);
  // this connection's own connection to the real car, opened at its first request for it
  let real = null;
  const toReal = (bytes) => {
    if (!real) {
      real = VIA_NC ? throughNc() : connect(REAL_PORT, REAL);
      let got = Buffer.alloc(0);
      real.on('data', (d) => {
        got = Buffer.concat([got, d]);
        while (got.length >= 6 && got.length >= 6 + got.readUInt32BE(0)) {
          const end = 6 + got.readUInt32BE(0);
          // the receipt for a functional request has been sent from here
          const twice = got.readUInt16BE(4) === ACK && got[7] === FUNCTIONAL;
          if (!twice) s.write(got.subarray(0, end));
          got = got.subarray(end);
        }
      });
      real.on('error', (e) => console.log(`real car: ${e.message}`));
      real.on('close', () => s.destroy());
    }
    real.write(bytes);
  };
  s.on('close', () => real && real.destroy());
  s.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    // the newer cars' units are reached over DoIP on the same port
    if (s.doip || (buf.length >= 2 && isDoip(buf))) {
      s.doip = true;
      buf = doipFrames(s, conn, buf);
      return;
    }
    while (buf.length >= 6 && buf.length >= 6 + buf.readUInt32BE(0)) {
      const len = buf.readUInt32BE(0);
      const control = buf.readUInt16BE(4);
      const body = buf.subarray(6, 6 + len);
      buf = buf.subarray(6 + len);
      if (body.length < 3) continue;
      const [tester, unit, ...req] = body;
      captured(conn, '->', tester, unit, req);
      const whole = frame(control, body);
      // the real gateway would wait on a module that is not on its bus
      if (PASSED.has(unit) && !handedToOurs(unit, req)) {
        toReal(whole);
        continue;
      }
      // the real car gets a functional request too
      if (unit === FUNCTIONAL && PASSED.size > 0) toReal(whole);
      // a functional request: every module answers for itself, refusals left out
      const from = (
        unit === FUNCTIONAL ? Object.keys(MODULES).map(Number) : [unit]
      ).filter((u) => !PASSED.has(u) || handedToOurs(u, req));
      const replies = from
        .map((u) => [u === GATEWAY_ROUTING ? GATEWAY : u, answer(u, req)])
        .filter(([, r]) => r && (unit !== FUNCTIONAL || r[0] !== 0x7f));
      console.log(
        `unit ${unit.toString(16).padStart(2, '0')} <- ${Buffer.from(req.slice(0, 40)).toString('hex')}` +
          (replies.length
            ? replies
                .map(
                  ([u, r]) =>
                    ` ${u.toString(16)}-> ${r.toString('hex').slice(0, 40)}`
                )
                .join('')
            : ' (no answer)')
      );
      s.write(frame(ACK, body.subarray(0, 7)));
      for (const [u, r] of replies) {
        captured(conn, '<-', u, tester, r);
        s.write(frame(DATA, Buffer.concat([Buffer.from([u, tester]), r])));
      }
    }
  });
  s.on('error', () => {});
}).listen(DIAG_PORT, HOST, () =>
  console.log(
    `fake car ${VIN} at ${HOST}: search on UDP ${CONTROL_PORT}, diagnostics on TCP ${DIAG_PORT}`
  )
);
