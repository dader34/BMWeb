/**
 * @file Coding reads and the one coding write path, under the bus lock.
 *
 * - Never build a write-enabled VM in the shim; only core/coding/write.js
 *   does, after the confirmation check here.
 */
/* exported webWriteCoding, webReadCoding, webCodingReadJob, webCodingBlockProven */

/**
 * A module's coding script.
 * @param {string} key - file key under data/coding-dispatch
 * @returns {Promise<object|null>}
 */
async function webCodingScript(key) {
  const d = await webFetchJson(
    `data/coding-dispatch/${String(key).toLowerCase()}.json`
  );
  return d && d.coding && d.procs ? d : null;
}

/**
 * Read a module's whole coding image through its coding script; read-only.
 * @param {string} sgbd - The coding SGBD.
 * @param {{dispatchKey: string, cabd: object, fa?: string}} opts - script
 *   file, coding description, vehicle order
 * @returns {Promise<{netto: number[], read: number[], size: number}>}
 * @throws {Error} When no cable is connected, nothing is shipped, or the read fails.
 */
async function webReadCoding(sgbd, opts = {}) {
  if (typeof window.readCoding !== 'function')
    throw new Error('coding-write.js is not loaded');
  if (!webBus.connected) throw new Error('no cable connected');
  const key = String(sgbd).toLowerCase();
  const code = await webFetchJson(`data/job-code/${key}.json`);
  if (!code) throw new Error(`no job code shipped for ${sgbd}`);
  const tables = (await webFetchJson(`data/sgbd-tables/${key}.json`)) || {};
  const dispatch = await webCodingScript(opts.dispatchKey || key);
  if (!dispatch) throw new Error(`no coding script shipped for ${sgbd}`);
  // The session switch and the read share one bus lock.
  return withBusLock(async () => {
    const exchange = (out, comm) => webBusRawExchange(out, comm);
    await switchSession(sgbd, exchange);
    return window.readCoding(sgbd, {
      code,
      tables,
      exchange,
      session: sessionFor(sgbd),
      dispatch,
      dataOrg: dispatch.dataOrg || null,
      // Jobs of other SGBDs run on those SGBDs.
      codeFor: jobCodeFor,
      cabd: opts.cabd,
      fa: opts.fa || undefined,
    });
  });
}

/**
 * Run one read job of a module's coding script (ZCS_LESEN, FA_READ, ...).
 * @param {string} sgbd - the coding SGBD
 * @param {{dispatchKey?: string, jobname: string}} opts
 * @returns {Promise<{ok: boolean, pars: object, info: string}>}
 * @throws {Error} When no cable is connected or nothing is shipped for it.
 */
async function webCodingReadJob(sgbd, opts) {
  if (typeof window.runCodingReadJob !== 'function')
    throw new Error('coding-write.js is not loaded');
  if (!webBus.connected) throw new Error('no cable connected');
  const key = String(sgbd).toLowerCase();
  const code = await webFetchJson(`data/job-code/${key}.json`);
  if (!code) throw new Error(`no job code shipped for ${sgbd}`);
  const tables = (await webFetchJson(`data/sgbd-tables/${key}.json`)) || {};
  const dispatch = await webCodingScript(opts.dispatchKey || key);
  if (!dispatch) throw new Error(`no coding script shipped for ${sgbd}`);
  // The session switch and the job share one bus lock.
  return withBusLock(async () => {
    const exchange = (out, comm) => webBusRawExchange(out, comm);
    await switchSession(sgbd, exchange);
    return window.runCodingReadJob(sgbd, {
      code,
      tables,
      exchange,
      session: sessionFor(sgbd),
      dispatch,
      dataOrg: dispatch.dataOrg || null,
      codeFor: jobCodeFor,
      jobname: opts.jobname,
    });
  });
}

/** @type {Map<string, Promise<boolean>>} sgbd+blocks to the cached answer */
const _webBlockProof = new Map();

/**
 * Do this coding SGBD's jobs tell the coding blocks apart on the wire?
 * Checked in the VM, without a cable, once per SGBD and block set.
 * @param {string} sgbd
 * @param {number[]} [blocks]
 * @returns {Promise<boolean>}
 */
function webCodingBlockProven(sgbd, blocks = [0]) {
  const list = [...new Set(blocks.map((b) => b | 0))].sort((a, b) => a - b);
  if (list.length < 2) return Promise.resolve(true);
  const name = String(sgbd).toLowerCase();
  const key = `${name}:${list.join(',')}`;
  if (!_webBlockProof.has(key)) {
    _webBlockProof.set(
      key,
      (async () => {
        if (typeof window.codingBlockOnTheWire !== 'function') return false;
        const code = await webFetchJson(`data/job-code/${name}.json`);
        if (!code) return false;
        const tables =
          (await webFetchJson(`data/sgbd-tables/${name}.json`)) || {};
        return window.codingBlockOnTheWire(code, tables, window.Best2Vm, list);
      })().catch(() => false)
    );
  }
  return _webBlockProof.get(key);
}

/**
 * Write coding data to a module through core/coding/write.js.
 * @param {string} sgbd
 * @param {string} nettoHex - netto coding bytes as hex
 * @param {{confirmed?: boolean, jobname?: string, dispatchKey?: string, base?: string, cabd?: object,
 *   vin?: string, fa?: string, systemData?: Record<string, string>}} [opts] - `confirmed`
 *   must be true; `base` is the image the edits were made on.
 * @returns {Promise<any>} Whatever writeCoding resolves with.
 * @throws {Error} When unconfirmed, not connected, or nothing is shipped for the SGBD.
 */
async function webWriteCoding(sgbd, nettoHex, opts = {}) {
  if (typeof window.writeCoding !== 'function') {
    throw new Error('coding-write.js is not loaded');
  }
  if (!opts.confirmed) {
    throw new Error(
      'coding write requires an explicit confirmation ' +
        '(opts.confirmed) from the UI before it can transmit'
    );
  }
  if (!webBus.connected) throw new Error('no cable connected');

  const key = String(sgbd).toLowerCase();
  const code = await webFetchJson(`data/job-code/${key}.json`);
  if (!code) throw new Error(`no job code shipped for ${sgbd}`);
  const tables = (await webFetchJson(`data/sgbd-tables/${key}.json`)) || {};

  // Write only through the module's coding script; without it, refuse.
  const dispatch = await webCodingScript(opts.dispatchKey || key);
  if (!dispatch) {
    throw new Error(
      `coding write refused: the coding script for ${sgbd} could not be ` +
        'loaded, so nothing was sent. Reload the page and try again.'
    );
  }

  // The session switch and the whole write sequence share one bus lock.
  return withBusLock(async () => {
    // Raw exchange: the bus lock is already held.
    const exchange = (out, comm) => webBusRawExchange(out, comm);
    await switchSession(sgbd, exchange);
    return window.writeCoding(sgbd, nettoHex, {
      confirmed: true,
      code,
      tables,
      jobs: code.jobs,
      exchange,
      session: sessionFor(sgbd),
      dispatch: dispatch,
      dataOrg: dispatch.dataOrg || null,
      codeFor: jobCodeFor,
      jobname: opts.jobname || 'SG_CODIEREN',
      cabd: opts.cabd || null,
      base: opts.base || null,
      systemData: opts.systemData || undefined,
      sget: opts.sget || undefined,
      vin: opts.vin || undefined,
      fa: opts.fa || undefined,
      onStage: opts.onStage,
    });
  });
}
