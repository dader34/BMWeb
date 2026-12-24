// Runs shipped job files through the job runner against a scripted wire.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const { loadBestvm } = require('../load_bestvm.js');
const { readWebshimSource } = require('../webshim_src');

const ROOT = path.join(__dirname, '..', '..', '..');
const gz = (f) =>
  JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, f))));

/**
 * The job runner in its own context.
 * @returns {object} webRunJob, driveJobOverBus, runExchange, ... and `provide(sgbd)`.
 */
function loadJobRunner() {
  const ctx = {
    module: { exports: {} },
    console: { ...console, warn: () => {}, debug: () => {}, info: () => {} },
    Date,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URLSearchParams,
    TextDecoder,
    Response: class {},
    navigator: {},
    fetch: async () => ({ ok: false }),
  };
  vm.createContext(ctx);
  loadBestvm(ctx);
  vm.runInContext(
    `${readWebshimSource('coding.js')}
    module.exports = { webRunJob, webProvideJobCode, webDropSession, sessionFor,
      driveJobOverBus, newTally, runExchange, Best2Vm };`,
    ctx
  );
  const shim = ctx.module.exports;
  /** Register a shipped SGBD's job code and tables; returns them. */
  shim.provide = (sgbd) => {
    const code = gz(`data/ecu-src/${sgbd}.job-code.json.gz`);
    const tables = gz(`data/ecu-src/${sgbd}.tables.json.gz`);
    shim.webProvideJobCode(sgbd, code, tables);
    return { code, tables };
  };
  return shim;
}

/** @returns {Error} Silence, as the wire reports it. */
function silence() {
  const e = new Error('IFH-0009: no answer from ECU (timeout)');
  e.ifh = 'IFH-0009';
  return e;
}

/**
 * A positive answer to a request frame, as a unit would send it.
 * @param {number[]} framed - The request with its checksum.
 * @param {{concept: number}} comm
 * @returns {number[]}
 */
function positiveAnswer(framed, comm) {
  if (comm.concept === 6) {
    const a = [framed[0], 6, 0xa0, 0x11, 0x22];
    return [...a, a.reduce((x, y) => x ^ y, 0)];
  }
  const n = framed[0] & 0x3f;
  const body = framed.slice(3, 3 + n);
  const a = [0x80 | n, framed[2], framed[1], body[0] + 0x40, ...body.slice(1)];
  return [...a, a.reduce((x, y) => (x + y) & 0xff, 0)];
}

module.exports = { loadJobRunner, silence, positiveAnswer };
