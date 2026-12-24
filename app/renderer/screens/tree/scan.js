// Control unit tree live scan: runs INPA's whole-car fault read headless
// with a UI that declines every write, colouring boxes as modules answer.

/** Repaint interval while a read runs, ms. */
const ECU_TREE_SCAN_TICK_MS = 250;

/**
 * @typedef {object} EcuTreeScanHooks
 * @property {(report: object, text: string) => void} [onProgress] - report
 *   so far and the script's progress line
 * @property {(title: string, body: string) => void} [onMessage] - a script
 *   message box
 */

/**
 * A headless UI adapter that declines writes and abandons prompts, so the
 * script can only read.
 * @param {EcuTreeScanHooks} hooks
 * @returns {object}
 */
function ecuTreeHeadlessUi(hooks) {
  const h = hooks || {};
  let lastBox = '';
  return {
    /** Leaves the address bar alone. */
    headless: true,
    sleep: (ms) =>
      typeof bmwSleep === 'function'
        ? bmwSleep(ms)
        : new Promise((r) => setTimeout(r, ms)),
    loadExec: async (sgbd) => {
      try {
        return typeof irLiveExec === 'function' ? await irLiveExec(sgbd) : null;
      } catch (e) {
        return null;
      }
    },
    route: () => {},
    status: () => {},
    error: (p, text) => {
      if (h.onProgress) h.onProgress(null, `error: ${text}`);
    },
    message: async (title, body) => {
      if (h.onMessage) h.onMessage(String(title || ''), String(body || ''));
    },
    askInput: async () => null,
    confirmKey: async () => false,
    confirmWrite: async () => false,
    pickComponent: async () => null,
    pickHome: async () => null,
    pickLines: async () => null,
    saveFile: async () => null,
    writeFile: async () => {},
    printScreen: () => {},
    printFile: () => {},
    resolveScriptEcu: (from, script, exec) =>
      typeof ipoResolveScriptEcu === 'function'
        ? ipoResolveScriptEcu(from, script, exec)
        : null,
    machineTick: async () => {
      await new Promise((r) => setTimeout(r, 100));
      return 'tick';
    },
    userbox: (p, box) => {
      if (!box) return;
      const lines = box.lines || [];
      const raw = lines.length ? String(lines[lines.length - 1]) : '';
      const text = (typeof ipoText === 'function' ? ipoText(raw) : raw).trim();
      if (text && text !== lastBox) {
        lastBox = text;
        if (h.onProgress) h.onProgress(null, text);
      }
    },
    renderKeys: () => {},
    paint: () => {},
    left: () => {},
  };
}

/**
 * @typedef {object} EcuTreeScanHandle
 * @property {Promise<{report: object, lines: string[]}>} done - rejects on
 *   no cable, no script or no read key
 * @property {() => void} cancel - stops between jobs
 */

/**
 * Run the vehicle script's fault-memory read headless and report progress.
 * @param {string} chassis
 * @param {EcuTreeScanHooks} hooks
 * @param {object} [deps] - runtime pieces, faked in tests
 * @returns {EcuTreeScanHandle}
 */
function ecuTreeScanStart(chassis, hooks, deps) {
  const D = {
    Program: typeof IpoProgram !== 'undefined' ? IpoProgram : null,
    loadExec: typeof irLiveExec === 'function' ? irLiveExec : null,
    report: typeof ipoProtocolReport === 'function' ? ipoProtocolReport : null,
    /** The script's caption translations. */
    loadLabels:
      typeof api === 'function' ? (sgbd) => api(`/api/ecu/${sgbd}/ir`) : null,
    faultMenu:
      typeof IPO_VEHICLE_FAULT_MENU !== 'undefined'
        ? IPO_VEHICLE_FAULT_MENU
        : 'm_fs',
    faultKey:
      typeof GARAGE_FAULT_KEY !== 'undefined'
        ? GARAGE_FAULT_KEY
        : /^(FS lesen|Fehlerspeicher lesen|Read fault memory)$/i,
    cableReady: typeof window !== 'undefined' ? window.cableReady : null,
    label: (id) => (typeof dispChassis === 'function' ? dispChassis(id) : id),
    ...(deps || {}),
  };
  const id = String(chassis).toUpperCase();
  /** @type {object|null} */
  let program = null;
  let cancelled = false;
  const done = (async () => {
    if (!D.Program || !D.loadExec || !D.report)
      throw new Error('the script runtime is not loaded');
    const exec = await D.loadExec(id.toLowerCase());
    if (!exec)
      throw new Error(`INPA ships no whole-car script for ${D.label(id)}`);
    if (D.loadLabels && typeof irUseTranslations === 'function') {
      const ir = await Promise.resolve(D.loadLabels(id.toLowerCase())).catch(
        () => null
      );
      if (ir) irUseTranslations(ir);
    }
    // Wait for the reconnect on load.
    if (D.cableReady) await D.cableReady.catch(() => {});
    const ecu = {
      code: id,
      sgbd: id.toLowerCase(),
      label: `INPA ${D.label(id)} script`,
      group: null,
      kind: 'vehicle',
      chassis: id,
    };
    const p = new D.Program(ecu, exec, ecuTreeHeadlessUi(hooks));
    program = p;
    if (cancelled) {
      p.close();
      throw new Error('cancelled');
    }
    const r = await p.start();
    if (p.noCable) {
      p.close();
      throw new Error('No adapter connected');
    }
    if (!r || !r.ok) {
      const last = p.messages[p.messages.length - 1];
      p.close();
      throw new Error(
        `the script did not start (${(r && r.reason) || 'stopped'})` +
          (last ? `: ${last.title}${last.body ? ` ${last.body}` : ''}` : '')
      );
    }
    if (exec.procs[D.faultMenu] && p.menu !== D.faultMenu)
      await p.openMenu(D.faultMenu);
    const key = p.items.find((it) =>
      D.faultKey.test(String(it.label || it.legendLabel || '').trim())
    );
    if (!key) {
      await p.leaveModule();
      throw new Error(`no fault-memory read key on ${p.menu}`);
    }
    const tick = () => {
      if (hooks && hooks.onProgress)
        hooks.onProgress(D.report(p.wireReads, []), '');
    };
    // cancelled while the script started: read nothing
    tick();
    if (cancelled) {
      await p.leaveModule();
      throw new Error('cancelled');
    }
    const timer = setInterval(tick, ECU_TREE_SCAN_TICK_MS);
    try {
      await p.press(key.nr);
    } finally {
      clearInterval(timer);
    }
    // No cable, not a car of silent modules.
    if (p.noCable) {
      await p.leaveModule();
      throw new Error('No adapter connected');
    }
    const lines = (p.view && p.view.lines) || [];
    const report = (p.view && p.view.report) || D.report(p.wireReads, lines);
    await p.leaveModule();
    return { report, lines: lines.slice(), cancelled };
  })();
  return {
    done,
    cancel: () => {
      cancelled = true;
      if (program && typeof program.cancel === 'function') program.cancel();
    },
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ECU_TREE_SCAN_TICK_MS,
    ecuTreeHeadlessUi,
    ecuTreeScanStart,
  };
}
