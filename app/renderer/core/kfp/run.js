/**
 * @file Programs a module the way WinKFP does, by running its programming
 * script (PABD) on the CDH host. Published as `kfp`.
 *
 * Steps: SG_STATUS_LESEN (which files, in what order), SG_AIF_LESEN (record
 * slot), then per file SG_PROGRAMMIEREN and SG_AIF_SCHREIBEN. The script does
 * everything else.
 *
 * Browser global, no imports; also exported for require() so a headless
 * test can drive it.
 */

/**
 * A module WebKFP programs.
 * @typedef {Object} KfpModule
 * @property {string} id - e.g. 'gs20', or the lower-case folder
 * @property {string} label
 * @property {string} folder - SP-Daten folder
 * @property {string} table - ZB table file
 * @property {string} pabd - programming script (data/kfp/<pabd>.json)
 * @property {string} sgbd - programming SGBD
 * @property {string} address - diagnosis address
 * @property {string} protocol
 */

/**
 * The programming record (AIF) for this programming.
 * @typedef {Object} KfpAif
 * @property {string} vin - 17 characters, or the last 7
 * @property {string} zb - ZB number programmed
 * @property {string} [km]
 * @property {string} [dealer] - 6 digits
 * @property {string} [tester] - 5 characters
 * @property {string} [approval]
 * @property {string} [progRef]
 * @property {string} [sw] - 7 digits
 * @property {string} [changeIndex] - e.g. "DA"; 9 characters with sw
 */

(function (root) {
  'use strict';

  const node = typeof module !== 'undefined' && module.exports;
  const { KfpHost } = node ? require('./host.js') : root.KfpHostApi;
  const { Interp, scriptCalls } = node
    ? require('../coding/dispatch.js')
    : root.codingDispatch;

  /**
   * The calls a script makes that this host cannot serve.
   * Refuse any script that has one before it starts.
   * @param {object} exec
   * @returns {string[]}
   */
  function unservedCalls(exec) {
    const has = (name) => {
      for (let p = KfpHost.prototype; p; p = Object.getPrototypeOf(p))
        if (
          Object.prototype.hasOwnProperty.call(p, name) &&
          typeof p[name] === 'function'
        )
          return true;
      return false;
    };
    return scriptCalls(exec).filter(
      (n) => !LIBRARY.has(n) && n !== 'exit' && !has(n)
    );
  }
  /** Calls the interpreter serves itself. */
  const LIBRARY = new Set(['strcat', 'strlen', 'midstr', 'inttostring']);

  /** @type {Record<string, KfpModule>} */
  const MODULES = {
    gs20: {
      id: 'gs20',
      label: 'GS20 transmission (A5S390R)',
      folder: 'GD20',
      table: 'GD20.DAT',
      pabd: '10gd20',
      sgbd: '10gd20',
      address: '32',
      protocol: 'DS2',
    },
    ms45: {
      id: 'ms45',
      label: 'MS45 engine (DME)',
      folder: 'MDS451',
      table: 'MDS451.DAT',
      pabd: '12mds451',
      sgbd: '10mds45',
      address: '12',
      protocol: 'KWP2000*',
    },
  };

  /** Interpreter step budget for a whole programming run. */
  const STEP_BUDGET = 50000000;

  /**
   * Run one of the script's jobs.
   * @param {object} exec
   * @param {string} jobname - SG_IDENT_LESEN, SG_PROGRAMMIEREN, ...
   * @param {object} opts - KfpHost's options
   * @returns {Promise<{ok: boolean, err: number, ret: number, info: string,
   *   errors: KfpError[], params: Record<string, string|number>,
   *   unsupported: boolean}>}
   */
  async function runJob(exec, jobname, opts) {
    const unserved = unservedCalls(exec);
    if (unserved.length) {
      const info =
        `this module's programming script calls ${unserved.join(', ')}, ` +
        'which WebKFP cannot serve; it is refused before anything is sent';
      return {
        ok: false,
        err: -1,
        ret: -1,
        info,
        errors: [{ code: -1, file: 'WebKFP', proc: 'WebKFP', line: 0, info }],
        params: {},
        unsupported: true,
      };
    }
    // Set the module address before every job; generic flash SGBDs lose it
    // when the session moves to another SGBD.
    if (
      opts.address &&
      jobname !== 'SET_ECU_ADDRESS' &&
      scriptJobs(exec).has('SET_ECU_ADDRESS')
    ) {
      const set = await runScriptJob(exec, 'SET_ECU_ADDRESS', {
        ...opts,
        params: { ECU_ADDRESS: String(opts.address) },
      });
      if (!set.ok) return set;
    }
    return runScriptJob(exec, jobname, opts);
  }

  /**
   * The job names a script's dispatcher lists.
   * @param {object} exec
   * @returns {Set<string>}
   */
  function scriptJobs(exec) {
    return new Set(
      ((exec.procs && exec.procs.cabimain) || [])
        .map((t) => t && t.v)
        .filter((v) => typeof v === 'string')
    );
  }

  /**
   * runJob without the address step.
   * @param {object} exec
   * @param {string} jobname
   * @param {object} opts
   * @returns {Promise<object>} as runJob
   */
  async function runScriptJob(exec, jobname, opts) {
    const host = new KfpHost(opts);
    host.CDHSetCabdPar('JOBNAME', jobname);
    const interp = new Interp(exec, host);
    interp.budget = STEP_BUDGET;
    let unsupported = false;
    try {
      await interp.run('__inpa_startup__');
    } catch (e) {
      if (!e || !e.dispatchAbort) throw e;
      unsupported = !!e.unsupported;
    }
    // only the return value decides; recovered errors stay listed
    return {
      ok: host.ret === 0 && !unsupported,
      err: host.err,
      ret: host.ret,
      info: host.errInfo || '',
      errors: host.errors,
      params: host.params(),
      unsupported,
    };
  }

  /**
   * Which files go, in order, from PROG_TYP / PROG_ORDER.
   * @param {number} typ
   * @param {number} order
   * @returns {Array<'program'|'data'>|null}
   */
  function progOrder(typ, order) {
    if (typ === 1) return ['data'];
    if (typ === 2) return ['program'];
    if (typ === 3 && order === 2) return ['program', 'data'];
    if (typ === 3 && order === 1) return ['data', 'program'];
    return null;
  }

  /**
   * The record's date as ddmmyy.
   * @param {Date} d
   * @returns {string}
   */
  function aifDate(d) {
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getDate()) + p(d.getMonth() + 1) + p(d.getFullYear() % 100);
  }

  /**
   * A programming record's fields; anything not given is carried forward from
   * the module's newest record, never zeroed.
   * @param {KfpAif} a
   * @param {Object<string, *>|null} previous - the module's newest record
   * @param {string} [programRef] - the program file's reference
   * @returns {Object<string, string>}
   */
  function aifFields(a, previous, programRef) {
    const p = previous || {};
    const s = (v) => String(v == null ? '' : v).trim();
    const first = (re, ...vals) => vals.map(s).find((v) => re.test(v));
    let vin = s(a.vin).toUpperCase();
    const recordVin = s(p.AIF_FG_NR).toUpperCase();
    if (vin.length === 7 && recordVin.length === 17 && recordVin.endsWith(vin))
      vin = recordVin;
    const ownSw = /^\d{7}$/.test(s(a.sw));
    return {
      AIF_FG_NR: vin,
      AIF_ZB_NR: s(a.zb),
      AIF_SW_NR: first(/^\d{7}$/, a.sw, p.AIF_SW_NR) || '',
      // the change index belongs to the software number it follows
      AIF_AENDERUNGS_INDEX: ownSw
        ? s(a.changeIndex)
        : s(p.AIF_AENDERUNGS_INDEX),
      AIF_BEHOERDEN_NR:
        first(/^[0-9A-Z]{7,9}$/, a.approval, p.AIF_BEHOERDEN_NR) || '',
      AIF_SERIEN_NR: s(a.tester) || 'BMWEB',
      AIF_HAENDLER_NR:
        first(/^\d{6}$/, a.dealer, p.AIF_HAENDLER_NR) || '000000',
      AIF_KM: first(/^\d+$/, a.km, p.AIF_KM) || '0',
      AIF_PROG_NR:
        first(/^[0-9A-Z]{12}$/, a.progRef, programRef, p.AIF_PROG_NR) || '',
    };
  }

  /**
   * The key to an asymmetric seed, from the MS45 signer (core/ms45/ms45.js).
   * @param {{type: string, userId: Uint8Array, seed: Uint8Array,
   *   serialAnswer: Uint8Array}} req
   * @returns {Uint8Array|null}
   */
  function ms45Key(req) {
    const checks = root.ms45Checksums;
    const serialOf = root.flasherSerialFromReply;
    if (!checks || !serialOf || !/^Asym/i.test(req.type)) return null;
    const serial = serialOf(req.serialAnswer);
    if (serial.length !== 4 || !req.seed.length) return null;
    const message = checks.securityAccessMessage(req.userId, serial, req.seed);
    return message.subarray(21, 21 + message[13]);
  }

  /**
   * Program a module from a ZB number's files.
   * @param {Object} opts
   * @param {boolean} opts.confirmed - operator confirmation, required
   * @param {KfpModule} opts.module
   * @param {object} opts.exec - programming script
   * @param {Function} opts.runJob - (sgbd, job, argText, {binary}) -> sets
   * @param {{program?: {name: string, file: object}, data?: {name: string, file: object}}} opts.files
   * @param {boolean} opts.programIsNew - program differs from the module's
   * @param {KfpAif|null} opts.aif - record to write, or null
   * @param {boolean} [opts.fast] - fast baud rate
   * @param {boolean} [opts.testChecksum=true]
   * @param {boolean} [opts.forceProgram] - send the program even for a data-only answer
   * @param {'program'|'data'} [opts.only] - the module must want just this file
   * @param {boolean} [opts.aifAfterData=true]
   * @param {boolean} [opts.aifAfterProgram=true]
   * @param {boolean} [opts.aifLastOnly] - write the record once, after the last file
   * @param {Function} [opts.authenticate] - default ms45Key
   * @param {(text: string) => void} [opts.onStage]
   * @param {(e: object) => void} [opts.onJob]
   * @param {(sent: number, total: number, file: string) => void} [opts.onProgress]
   * @param {(ms: number) => Promise<void>} [opts.sleep]
   * @param {Date} [opts.today] - record date
   * @returns {Promise<{ok: boolean, step: string, info: string,
   *   errors: KfpError[], written: string[]}>} `step` is where it stopped
   */
  async function program(opts) {
    if (!opts.confirmed)
      throw new Error('programming needs the operator to confirm it first');
    const mod = opts.module;
    const stage = opts.onStage || (() => {});
    const base = {
      sgbd: mod.sgbd,
      address: mod.address,
      runJob: opts.runJob,
      onJob: opts.onJob,
      sleep: opts.sleep,
      // serves every asymmetric-auth flash SGBD; null for other types
      authenticate: opts.authenticate || ms45Key,
    };
    const written = [];
    const fail = (step, r) => ({
      ok: false,
      step,
      info: r.info || `error ${r.err}, return ${r.ret}`,
      errors: r.errors || [],
      written,
    });

    // Always ask the module what it needs; refuse an order the files cannot
    // satisfy rather than send half.
    stage('Reading what the module needs');
    const status = await runJob(opts.exec, 'SG_STATUS_LESEN', {
      ...base,
      params: { HWNR_IS_NEW: opts.programIsNew || opts.forceProgram ? 1 : 0 },
    });
    if (!status.ok) return fail('SG_STATUS_LESEN', status);
    let order = progOrder(
      Number(status.params.PROG_TYP),
      Number(status.params.PROG_ORDER)
    );
    // forced program: data-only becomes program, then data
    if (opts.forceProgram && order && order.join() === 'data')
      order = ['program', 'data'];
    if (!order)
      return fail('SG_STATUS_LESEN', {
        info: `the module answered PROG_TYP ${status.params.PROG_TYP}, PROG_ORDER ${status.params.PROG_ORDER}`,
      });
    const missing = order.filter((k) => !opts.files[k]);
    if (missing.length)
      return fail('SG_STATUS_LESEN', {
        info: opts.only
          ? `the module wants the ${order.join(' and then the ')}, not the ${opts.only} alone: ` +
            'List of files to flash does not decrease (WinKFP error 208)'
          : `the module needs the ${missing.join(' and ')} file, and this ZB number has none`,
      });

    // Re-read the record slot before every record after the first.
    const readSlot = async () => {
      stage('Reading the programming record');
      const aif = await runJob(opts.exec, 'SG_AIF_LESEN', {
        ...base,
        params: { AIF_NUMMER: '0' },
      });
      if (!aif.ok) return { fail: fail('SG_AIF_LESEN', aif) };
      if (Number(aif.params.AIF_ANZ_FREI) <= 0)
        return {
          fail: fail('SG_AIF_LESEN', {
            info: 'the module has no free programming record left',
          }),
        };
      return {
        address: String(
          ((Number(aif.params.AIF_ADRESSE_HIGH) & 0xffff) << 16) |
            (Number(aif.params.AIF_ADRESSE_LOW) & 0xffff)
        ),
        // pass the record size on so the long record is written
        size: aif.params.AIF_GROESSE,
        record: aif.params,
      };
    };
    let aifAddress = '';
    let aifSize;
    let records = 0;
    // the module's newest record, carried forward by aifFields
    let previous = null;
    if (opts.aif) {
      const slot = await readSlot();
      if (slot.fail) return slot.fail;
      aifAddress = slot.address;
      aifSize = slot.size;
      previous = slot.record;
    }

    for (const [at, kind] of order.entries()) {
      const f = opts.files[kind];
      const withAif =
        !!opts.aif &&
        (opts.aifLastOnly
          ? at === order.length - 1
          : kind === 'program'
            ? opts.aifAfterProgram !== false
            : opts.aifAfterData !== false);
      const params = {
        PROG_MODE: kind === 'program' ? 2 : 1,
        SCHNELLE_BAUDRATE: opts.fast ? 'ON' : 'OFF',
        TEST_CHECKSUMME: opts.testChecksum === false ? 'OFF' : 'ON',
        PROG_WITH_AIF: withAif ? 1 : 0,
      };
      if (kind === 'program') params.PROG_HWNR = f.name.slice(0, 7);
      if (withAif && records > 0) {
        const slot = await readSlot();
        if (slot.fail) return slot.fail;
        aifAddress = slot.address;
        aifSize = slot.size;
      }
      if (withAif) {
        const programRef =
          (opts.files.program &&
            opts.files.program.file &&
            opts.files.program.file.reference) ||
          '';
        Object.assign(params, aifFields(opts.aif, previous, programRef), {
          AIF_DATUM: aifDate(opts.today || new Date()),
          AIF_ADRESSE: aifAddress,
        });
        if (aifSize !== undefined && aifSize !== '')
          params.AIF_GROESSE = Number(aifSize);
      }
      stage(`Programming the ${kind} (${f.name})`);
      const runs = root.kfpDaten
        ? root.kfpDaten.runs(f.file)
        : require('./daten.js').runs(f.file);
      const r = await runJob(opts.exec, 'SG_PROGRAMMIEREN', {
        ...base,
        params,
        runs,
        onProgress: (sent, total) =>
          opts.onProgress && opts.onProgress(sent, total, f.name),
      });
      if (!r.ok) return fail(`SG_PROGRAMMIEREN ${f.name}`, r);
      written.push(f.name);
      if (withAif) {
        stage('Writing the programming record');
        const w = await runJob(opts.exec, 'SG_AIF_SCHREIBEN', {
          ...base,
          params,
        });
        if (!w.ok) return fail('SG_AIF_SCHREIBEN', w);
        records += 1;
      }
    }
    stage('Done');
    return { ok: true, step: '', info: '', errors: [], written };
  }

  /**
   * A module from a data/kfp/families.json entry.
   * @param {{folder: string, table: string, pabd: string, sgbd: string,
   *   address: string, protocol: string}} fam
   * @returns {KfpModule}
   */
  function moduleOf(fam) {
    return {
      id: fam.folder.toLowerCase(),
      label: fam.folder,
      folder: fam.folder,
      table: fam.table,
      pabd: fam.pabd,
      sgbd: fam.sgbd,
      address: fam.address,
      protocol: fam.protocol || '',
    };
  }

  const api = {
    MODULES,
    moduleOf,
    runJob,
    program,
    progOrder,
    aifDate,
    aifFields,
    ms45Key,
    unservedCalls,
  };
  if (typeof root !== 'undefined') root.kfp = api;
  if (node) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
