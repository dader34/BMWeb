/**
 * @file Host for the MS45 recovery script: identifies the DME and, if it
 * needs its program, flashes the newest program and data from SP-Daten.
 * The script (home/bmweb-recovery.ips) draws the screen and reads the fields below.
 */

/* exported fbRecoveryFor, IPO_RECOVERY_HOST, FB_RECOVERY_TARGETS, fbRecoveryVerdict, fbRecoveryPick, fbRecoveryNewest, fbRecoveryBar */

/** The programming status of a DME running its program. */
const FB_RECOVERY_NORMAL = 'Normalbetrieb';

/**
 * A DME a recovery is for.
 * @typedef {object} FbRecoveryTarget
 * @property {string} name
 * @property {string} hwRef
 * @property {string} folder - SP-Daten folder.
 * @property {boolean} stockLoader - Flash only through the DME's own loader.
 */

/**
 * The DMEs that have a recovery.
 * @type {Object<string, FbRecoveryTarget>}
 */
const FB_RECOVERY_TARGETS = {
  ms451: {
    name: 'MS45.1',
    hwRef: '0044570',
    folder: 'MDS451',
    stockLoader: false,
  },
  ms450: {
    name: 'MS45.0',
    hwRef: '0044560',
    folder: 'MDS450',
    stockLoader: true,
  },
};

/** Pause between the screen's automatic identify tries. */
const FB_RECOVERY_RETRY_MS = 1000;

const FB_RECOVERY_BAR_CELLS = 40;

/**
 * What an identification says about a DME: not read, silent, another DME,
 * fine, or needing recovery.
 * @param {object|null} dme - fbState.dme.
 * @param {FbRecoveryTarget} [target] - Default MS45.1.
 * @returns {''|'silent'|'other'|'ok'|'recover'}
 */
function fbRecoveryVerdict(dme, target = FB_RECOVERY_TARGETS.ms451) {
  const id = dme && dme.ident;
  if (!id || id.answered == null) return '';
  if (!id.answered) return 'silent';
  if (id.hwRef !== target.hwRef) return 'other';
  if (id.inFlasher) return 'recover';
  return String(id.programmingStatus || '').trim() === FB_RECOVERY_NORMAL
    ? 'ok'
    : 'recover';
}

/**
 * The newest assembly number that replaces the DME's own, and its two files.
 * @param {string} zb - The DME's assembly number.
 * @param {string} tableText - ZB table (.DAT).
 * @param {string} historyText - ZB history (.HIS), or ''.
 * @param {string[]} names - Files in the folder.
 * @returns {{zb: string, program: string, data: string}}
 * @throws {Error}
 */
function fbRecoveryPick(zb, tableText, historyText, names) {
  if (!/^\d{7}$/.test(String(zb || '')))
    throw new Error(
      'The DME does not report its assembly number, so the data that belongs to this car cannot be chosen for it.'
    );
  const rows = kfpDaten.parseZbTable(tableText);
  const row = kfpDaten.latestZb(kfpDaten.parseHistory(historyText), zb, rows);
  if (!row)
    throw new Error(
      `The SP-Daten do not list assembly number ${zb} or anything that replaced it.`
    );
  const files = kfpDaten.filesFor(row, names);
  if (!files.program || !files.data)
    throw new Error(
      `The SP-Daten name assembly number ${row.zb} but do not hold its ${files.program ? 'data' : 'program'} file.`
    );
  return { zb: row.zb, program: files.program, data: files.data };
}

/**
 * Every unreplaced assembly number with both files present, newest first.
 * @param {string} tableText - ZB table (.DAT).
 * @param {string} historyText - ZB history (.HIS), or ''.
 * @param {string[]} names - Files in the folder.
 * @returns {{zb: string, program: string, data: string}[]}
 */
function fbRecoveryNewest(tableText, historyText, names) {
  const rows = kfpDaten.parseZbTable(tableText);
  const history = kfpDaten.parseHistory(historyText);
  const out = [];
  for (const row of rows) {
    const last = kfpDaten.latestZb(history, row.zb, rows);
    if (!last || last.zb !== row.zb) continue;
    const files = kfpDaten.filesFor(row, names);
    if (files.program && files.data)
      out.push({ zb: row.zb, program: files.program, data: files.data });
  }
  return out.sort((a, b) => Number(b.zb) - Number(a.zb));
}

/** Whether an assembly number is valid (seven digits). */
const fbRecoveryZbKnown = (zb) => /^\d{7}$/.test(String(zb || ''));

/**
 * A text progress bar.
 * @param {number} pct - 0..100.
 * @returns {string} "[#####...............]  25 %"
 */
function fbRecoveryBar(pct) {
  const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  const on = Math.round((p / 100) * FB_RECOVERY_BAR_CELLS);
  return `[${'#'.repeat(on)}${'.'.repeat(FB_RECOVERY_BAR_CELLS - on)}]  ${p} %`;
}

/** How many of the newest assembly numbers to try when the DME reports none. */
const FB_RECOVERY_NEWEST_TRIES = 6;

/**
 * Fetches and builds the program pair to flash; `guessed` when the DME
 * reports no assembly number.
 * @param {object} dme - fbState.dme, identified.
 * @param {FbRecoveryTarget} target
 * @returns {Promise<{zb: string, program: string, data: string,
 *   flash: Uint8Array, mpc: Uint8Array, guessed: boolean}>}
 * @throws {Error}
 */
async function fbRecoveryFetch(dme, target) {
  const folder = target.folder;
  const index = await wkfpSpdIndex();
  const byChassis = index && index.modules && index.modules[folder];
  const chassisList = byChassis ? Object.keys(byChassis).sort() : [];
  if (!chassisList.length)
    throw new Error(
      'The SP-Daten could not be fetched. The recovery needs a connection to get the program and data.'
    );
  const textOf = (e) => (name) =>
    wkfpText(wkfpRemoteFile(e.path + name, name, e.files[name]));
  /** A chassis folder's table, history and file names. */
  const folderOf = async (chassis) => {
    const entry = byChassis[chassis];
    const names = Object.keys(entry.files);
    const history = names.find(
      (x) => x.toUpperCase() === `${folder.toUpperCase()}.HIS`
    );
    return {
      entry,
      names,
      table: await textOf(entry)(entry.table),
      history: history ? await textOf(entry)(history) : '',
    };
  };
  /** Decodes a choice's files and checks them against this DME. */
  const build = async (entry, pick) => {
    const text = textOf(entry);
    const program = ms45ExchangeFile.decodeProgramText(
      await text(pick.program)
    );
    if (!ms45VerifyFlashMpcMatch(program.flash, program.mpc))
      throw new Error(
        `${pick.program}: its external program and its MPC do not belong together.`
      );
    if (!ms45VerifyProgramMatch(program.flash, dme.ident.hwRef))
      throw new Error(
        `${pick.program} is not a program for this DME's hardware (${dme.ident.hwRef}).`
      );
    const cal = ms45ExchangeFile.decodeCalibrationText(await text(pick.data));
    if (!ms45ExchangeFile.isMatchingPair(program.flash, cal.data))
      throw new Error(`${pick.data} does not belong to ${pick.program}.`);
    const flash = Uint8Array.from(program.flash);
    flash.set(cal.data, MS45_CAL_START);
    return { ...pick, flash, mpc: program.mpc };
  };

  const zb = dme.aif && dme.aif.AIF_ZB_NR;
  if (fbRecoveryZbKnown(zb)) {
    // Use the chassis folder that knows this assembly number.
    let why = null;
    for (const chassis of chassisList) {
      const f = await folderOf(chassis);
      let pick;
      try {
        pick = fbRecoveryPick(zb, f.table, f.history, f.names);
      } catch (err) {
        if (!why) why = err;
        continue;
      }
      return { ...(await build(f.entry, pick)), guessed: false };
    }
    throw why;
  }

  // No assembly number: try the newest across all chassis folders.
  const seen = new Set();
  const newest = [];
  for (const chassis of chassisList) {
    const f = await folderOf(chassis);
    for (const pick of fbRecoveryNewest(f.table, f.history, f.names)) {
      const key = `${pick.zb} ${pick.program} ${pick.data}`.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      newest.push({ entry: f.entry, pick });
    }
  }
  newest.sort((a, b) => Number(b.pick.zb) - Number(a.pick.zb));
  let why = null;
  for (const { entry, pick } of newest.slice(0, FB_RECOVERY_NEWEST_TRIES)) {
    try {
      return { ...(await build(entry, pick)), guessed: true };
    } catch (err) {
      if (!why) why = err;
    }
  }
  throw (
    why ||
    new Error(
      'The SP-Daten hold no program and data for this DME to recover with.'
    )
  );
}

/**
 * The recovery as the script calls it.
 * @type {{start: (what: string) => void, read: (what: string) => string,
 *   use: (kind: string) => void}}
 */
const IPO_RECOVERY_HOST = (() => {
  /** 'ident', 'watch', 'recover' or null. */
  let running = null;
  /** When the next automatic identify may run. */
  let watchAfter = 0;
  /** The last step's message. */
  let note = '';
  /** The files the last recovery chose. */
  let newest = '';
  let target = FB_RECOVERY_TARGETS.ms451;

  /**
   * Points the recovery at a DME and clears the last state.
   * @param {string} kind - A key of FB_RECOVERY_TARGETS.
   */
  function use(kind) {
    target = FB_RECOVERY_TARGETS[kind] || FB_RECOVERY_TARGETS.ms451;
    note = '';
    newest = '';
    watchAfter = 0;
  }

  const verdictNow = () => fbRecoveryVerdict(dme(), target);

  const dme = () => (typeof fbState !== 'undefined' && fbState.dme) || null;

  /** Whether a cable is open, without asking for one. */
  const cabled = () =>
    (typeof fbOnSharedCar === 'function' && fbOnSharedCar()) ||
    (typeof webBus !== 'undefined' && !!webBus && !!webBus.connected);

  /**
   * Runs the Flashing app's Identify on the DME.
   * @param {boolean} [quiet] - No message dialogs.
   */
  async function identify(quiet) {
    fbMountHidden();
    if (fbState.module !== 'dme') {
      fbModuleDd.set('dme');
      fbModuleChanged();
    }
    fbState.dme.ident = { ...fbState.dme.ident, answered: null };
    if (quiet) await fbQuietly(fbIdentify);
    else await fbIdentify();
  }

  /**
   * A quiet Identify step while no DME is identified and a cable is open.
   * @returns {(() => Promise<void>)|null} Null when not due.
   */
  function watch() {
    const verdict = verdictNow();
    if (verdict !== '' && verdict !== 'silent') return null;
    if (!cabled() || Date.now() < watchAfter) return null;
    return async () => {
      try {
        await identify(true);
      } finally {
        watchAfter = Date.now() + FB_RECOVERY_RETRY_MS;
      }
    };
  }

  /** Chooses the files, asks, flashes them and identifies again. */
  async function recover() {
    const title = `${target.name} recovery`;
    const d = dme();
    fbSetStatus('Recovery: fetching the newest program and data...');
    const got = await fbRecoveryFetch(d, target);
    newest = `${got.zb}  ${got.program} + ${got.data}`;
    const from = d.aif && d.aif.AIF_ZB_NR;
    // Say first when the files are a guess.
    const which = got.guessed
      ? `This DME does not report its assembly number, so the data for this car cannot be chosen. The newest in the SP-Daten is ${got.zb}; its data may be for a different engine or gearbox.\n\n`
      : `This DME is assembly number ${from}` +
        `${got.zb === from ? '' : `; the newest that replaced it is ${got.zb}`}.\n\n`;
    const options = [
      d.ews ? 'EWS delete' : '',
      d.protect ? 'spark cut / engine protection' : '',
    ].filter(Boolean);
    const go = await fbConfirm(
      which +
        `Program ${got.program} will be loaded along with data ${got.data}, this will overwrite your current program and tune.\n\n` +
        (options.length
          ? `Custom Options are set in Flashing (${options.join(', ')}) and Flash Program applies them on top. Clear them there first for the files as released.\n\n`
          : '') +
        'Keep the ignition on, a charger on the battery and the cable plugged in until it has finished.\n\n' +
        'Write the program?',
      title
    );
    if (!go) {
      note = 'Recovery not started: nothing was sent to the car.';
      return;
    }
    await fbDmeLoadBuiltPair(
      { flash: got.flash, mpc: got.mpc },
      {
        flashName: `${got.program} + ${got.data}`,
        mpcName: `${got.program} (MPC)`,
        status: `Recovery: loaded ${got.program} and ${got.data}.`,
      }
    );
    if (!d.flash || !d.mpc) {
      note = 'Recovery not started: the files were not accepted.';
      return;
    }
    // Already asked above.
    await fbDmeGuard('Flash Program', () =>
      target.stockLoader
        ? fbDmeViaStockLoader('Flash Program', () =>
            fbDmeFlashProgram({ confirmed: true })
          )
        : fbDmeFlashProgramRoute({ confirmed: true })
    );
    const outcome = fbState.status || '';
    await identify();
    note =
      verdictNow() === 'ok'
        ? 'Recovery finished: the DME is on its program again.'
        : `Recovery did not finish. ${outcome}`;
  }

  /**
   * Starts a step without waiting; one at a time, none while flashing runs.
   * @param {string} what - 'ident', 'watch' or 'recover'.
   */
  function start(what) {
    if (running || (typeof fbState !== 'undefined' && fbState.running)) return;
    const step =
      what === 'ident'
        ? () => identify(false)
        : what === 'watch'
          ? watch()
          : what === 'recover' && verdictNow() === 'recover'
            ? recover
            : null;
    if (!step) return;
    running = what;
    note = '';
    if (what !== 'recover') newest = '';
    step()
      .catch((e) => {
        if (what === 'watch') return;
        note = `${what === 'ident' ? 'Identify' : 'Recovery'} failed: ${(e && e.message) || e}`;
      })
      .then(() => {
        running = null;
      });
  }

  /** The status headline. */
  function headline() {
    if (running === 'ident') return 'Identifying the DME...';
    if (running === 'watch') return 'Looking for the DME...';
    if (running === 'recover') return 'Recovering the DME. Do not switch off.';
    const d = dme();
    const verdict = verdictNow();
    if ((verdict === '' || verdict === 'silent') && !cabled())
      return 'No cable connected. Connect it in the top bar.';
    if (verdict === 'silent')
      return 'The DME did not answer. Check the ignition and the cable.';
    if (verdict === 'other')
      return `This is not an ${target.name}. This recovery is for the ${target.name} only.`;
    if (verdict === 'ok') return 'The DME is fine. Nothing to recover.';
    if (verdict === 'recover')
      return d.ident.inFlasher
        ? 'The DME is in a flasher, not on its program. It can be recovered.'
        : 'The DME is not on a working program. It can be recovered.';
    return 'Looking for the DME...';
  }

  /**
   * A reference as text, or '' when not printable (erased).
   * @param {string} ref
   * @returns {string}
   */
  const reference = (ref) =>
    /^[\x20-\x7e]+$/.test(String(ref || '')) ? String(ref).trim() : '';

  /**
   * One field as text.
   * @param {string} what - Listed in home/bmweb-recovery.h.
   * @returns {string}
   */
  function read(what) {
    const d = dme();
    const id = (d && d.ident) || {};
    const known = verdictNow() !== '' && !!id.answered;
    switch (what) {
      case 'title':
        return `${target.name} recovery`;
      case 'state':
        return running ? 'busy' : verdictNow();
      case 'headline':
        return headline();
      case 'dme':
        return known ? `${id.type || ''}  ${id.hwRef || ''}`.trim() : '';
      case 'vin':
        return known ? id.vin || '' : '';
      case 'program':
        return known ? reference(id.progRef) : '';
      case 'data':
        return known ? reference(id.swRef) : '';
      case 'assembly':
        return known ? reference(d.aif && d.aif.AIF_ZB_NR) : '';
      case 'status':
        return known
          ? id.inFlasher
            ? 'In a flasher'
            : fbDmeProgrammingStatus(id.programmingStatus || '')
          : '';
      case 'newest':
        return newest;
      case 'step':
        return running ? fbState.status || '' : note;
      case 'bar':
        return running === 'recover' ? fbRecoveryBar(fbState.barPct) : '';
      default:
        return '';
    }
  }

  return { start, read, use };
})();

/**
 * The recovery host set up for one DME.
 * @param {string} kind - A key of FB_RECOVERY_TARGETS.
 * @returns {{host: typeof IPO_RECOVERY_HOST, name: string}}
 */
function fbRecoveryFor(kind) {
  IPO_RECOVERY_HOST.use(kind);
  return { host: IPO_RECOVERY_HOST, name: FB_RECOVERY_TARGETS[kind].name };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    FB_RECOVERY_TARGETS,
    IPO_RECOVERY_HOST,
    fbRecoveryFor,
    fbRecoveryVerdict,
    fbRecoveryPick,
    fbRecoveryNewest,
    fbRecoveryBar,
  };
}
