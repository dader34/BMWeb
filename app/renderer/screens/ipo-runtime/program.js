/**
 * @file IpoProgram: runs a module's INPA script as INPA does (entry, menus,
 * keys, screen cycles, Back, inpaexit) in one VM, answering each VM
 * suspension through the UI adapter.
 */

/** Cycle period of a frequent screen and a parked state machine. */
const IPO_TICK_MS = 600;

/** How many scriptchange hand-offs runEntry follows. */
const IPO_MAX_HOPS = 4;

/** Suspensions per drive before a script counts as runaway. */
const IPO_MAX_STEPS = 4000;

/** VM step budget per run. */
const IPO_VM_BUDGET = 800000;

/** Suspensions allowed in the startup proc. */
const IPO_STARTUP_STEPS = 200;

/** Longest scripted wait honoured, in ms. */
const IPO_WAIT_MAX_MS = 30000;

/** Sent jobs kept in the log. */
const IPO_LOG_MAX = 200;

/** Job names an action record carries. */
const IPO_ACTION_JOBS_MAX = 30;

/** INPA's Back key: F10 when the menu declares one. */
const IPO_BACK_KEY = 10;

/** A job the wire could not run at all. */
const IPO_STATUS_NO_ANSWER = 'ERROR_NO_ANSWER';

/** JOB_STATUS of a startup write the user declined; it was not sent. */
const IPO_STATUS_DECLINED = 'Not sent: declined';

/**
 * Plain-word JOB_STATUS for a remote owner's refusals.
 * @type {Array<[RegExp, string]>}
 */
const IPO_REMOTE_STATUS = [
  [/remote: .*declined/i, 'The host rejected your request'],
  [/remote: .*read-only/i, 'The host shared this car read-only'],
  [/remote: .*not admitted/i, 'The host has not admitted you yet'],
];

/** A job that energises something... */
const IPO_ENERGISE_RE = /^(STEUERN|START)/i;
/** ...unless it is the release half of the pair. */
const IPO_RELEASE_SUFFIX_RE = /(_AUS|_ENDE|_OFF|_STOP)$/i;

/** The job whose answer names the module's variant. */
const IPO_INIT_JOB_RE = /^INITIALISIERUNG$/i;

/** Wire errors meaning the module did not answer. */
const IPO_SILENT_RE = /IFH-0009|IFH-0019|no answer/i;

/**
 * Harmless inpainit advisory boxes, shown on the status line instead of blocking.
 * @type {Set<string>}
 */
const IPO_PROLOGUE_ADVISORY_TITLES = new Set([
  'Checking versions',
  'Versionskontrolle',
  'Checking language variants',
  'Sprachvariantenkontrolle',
]);

/**
 * Labels for the fault protocol INPAapiFsLesen writes, German only in Original mode.
 * @returns {{readFailed: string, none: string, count: (n: number) => string,
 *   type: string, frequency: string, counter: string}}
 */
function ipoFaultFileLabels() {
  if (typeof lang === 'function' && lang() === 'orig')
    return {
      readFailed: 'Fehlerspeicher lesen',
      none: 'Kein Fehler im Fehlerspeicher',
      count: (n) => `${n} Fehler im Fehlerspeicher`,
      type: 'Fehlerart',
      frequency: 'Häufigkeit',
      counter: 'Logistikzähler',
    };
  return {
    readFailed: 'Read fault memory',
    none: 'No fault in the fault memory',
    count: (n) => `${n} fault${n === 1 ? '' : 's'} in the fault memory`,
    type: 'Fault type',
    frequency: 'Frequency',
    counter: 'Logistics counter',
  };
}

/**
 * One freeze-frame value, reals rounded to two places.
 * @param {*} v - F_UWn_WERT
 * @param {*} u - F_UWn_EINH
 * @returns {string}
 */
function ipoEnvValueText(v, u) {
  if (v == null) return '';
  if (typeof envValueText === 'function') return envValueText(v, u);
  const s = String(v);
  const n = parseFloat(s);
  const shown =
    isFinite(n) && !Number.isInteger(n) && /^-?\d/.test(s) ? n.toFixed(2) : s;
  return `${shown}${u ? ` ${u}` : ''}`;
}

/**
 * What a run is, for confirm dialogs and the confirm cache.
 * @typedef {object} IpoRunContext
 * @property {string} label - a key caption or proc name
 * @property {string} scope - entry | exit | menu:<name> | screen:<name> |
 *   key:<menu>:<nr> | machine:<name>
 * @property {boolean} [preConfirmed] - writes already confirmed
 * @property {string[]} [confirmedJobs] - the only writes that confirm named
 */

/**
 * What drive() reports when a run settles.
 * @typedef {object} IpoDriveResult
 * @property {boolean} done - the run finished
 * @property {boolean} [exit] - the script ended itself
 * @property {boolean} [cancelled] - the user declined a prompt, or the view closed
 * @property {boolean} [noCable] - entry stopped for lack of an adapter
 */

/**
 * The user action a job belongs to, so a remote owner approves it once.
 * @typedef {object} IpoAction
 * @property {string} id - unique per press
 * @property {string} label - the key's caption
 * @property {string[]} jobs - jobs the body can send
 */

/**
 * The UI adapter the program drives (see ipoMakeUi).
 * @typedef {object} IpoUi
 * @property {(ms: number) => Promise<void>} sleep - a scripted wait
 * @property {(sgbd: string) => Promise<object|null>} loadExec - another script's exec (scriptchange)
 * @property {(p: IpoProgram) => void} route - reflect the menu in the URL
 * @property {(p: IpoProgram, text: string) => void} status - the status line
 * @property {(p: IpoProgram, text: string) => void} error - an error on the status line
 * @property {(title: string, body: string|null) => Promise<void>} message - a blocking message box
 * @property {(step: IpoStep, label: string|undefined) => Promise<*>} askInput - an INPA prompt
 * @property {(p: IpoProgram, it: IpoMenuItem, jobs: string[], writes: string[]) => Promise<boolean>} confirmKey - confirm a key whose body can write
 * @property {(p: IpoProgram, job: string, arg: string|null, ctx: IpoRunContext) => Promise<boolean>} confirmWrite - confirm one write
 * @property {(p: IpoProgram, step: IpoStep) => Promise<IpoPick|null>} pickComponent - the togglelist picker
 * @property {(p: IpoProgram, names: string[], multiple: boolean, current: Set<string>|null, hints?: Array<{key: string, label: string, lines: number}>) => Promise<string[]|null>} pickLines - INPA's Select
 * @property {(p: IpoProgram) => void} printScreen - INPA's printscreen
 * @property {(p: IpoProgram, name: string, lines: string[]) => void} [printFile] - INPA's printfile
 * @property {(ecu: EcuRecord, script: string, exec: IpoExec) => Promise<EcuRecord|null>} [resolveScriptEcu] - module a scriptchange addresses
 * @property {(p: IpoProgram, step: IpoStep, guards: Set<number>) => Promise<'tick'|'press'|'stop'>} machineTick - a %STATE park
 * @property {(p: IpoProgram) => void} renderKeys - the F-key bar
 * @property {(p: IpoProgram) => void} paint - the screen
 * @property {(p: IpoProgram) => void} left - the module was left
 */

/** One module's script, running. */
class IpoProgram {
  /**
   * @param {object} ecu - the module
   * @param {object} exec - the decoded script ({procs, byid})
   * @param {IpoUi} ui - the UI adapter
   */
  constructor(ecu, exec, ui) {
    this.ecu = ecu;
    this.exec = exec;
    this.ui = ui;
    /** @type {IpoVm|null} */
    this.vm = null;
    /** @type {string|null} the current menu proc */
    this.menu = null;
    /** @type {IpoMenuItem[]} */
    this.items = [];
    /** @type {string|null} the current screen proc */
    this.screen = null;
    this.frequent = false;
    /** @type {string|null} */
    this.title = null;
    /** @type {Map<string, IpoCell>} "row:col" -> cell */
    this.cells = new Map();
    /** @type {IpoLine[]} last painted lines (modern mode) */
    this.lines = [];
    this.cycleTimer = null;
    this.busy = false; // a key body or cycle is on the wire
    /** @type {Map<number, number>} first row of a logical line -> its height */
    this.bandTops = new Map();
    /** @type {Set<string>|null} Select's choice of logical lines, null = all */
    this.lineFilter = null;
    /** @type {IpoAction|null} */
    this.action = null;
    this.actionSeq = 0;
    this.cycleToken = 0; // drops stale ticks
    this.filterChanged = false;
    this.running = false; // a key press is in progress
    /** @type {number|'back'|null} the key pressed meanwhile */
    this.queued = null;
    this.gen = 0; // bumped on navigation; stops stale cycles
    this.closed = false;
    this.leaving = false; // inpaexit is running
    /** @type {Promise<IpoDriveResult>|null} the run being driven */
    this.inFlight = null;
    /** @type {Set<string>} scope, job and argument confirmed in this menu */
    this.confirmedWrites = new Set();
    /** @type {Set<string>} "screen:name:job" declined in this menu; the refresh stops asking */
    this.declinedWrites = new Set();
    /** @type {Array<{target: string, job: string, arg: string|null, status: string}>} sent jobs, newest last */
    this.log = [];
    /** @type {IpoWireRead[]} the current body's answers (protocol.js) */
    this.wireReads = [];
    /**
     * Files the save-as dialog named, written when the key body ends.
     * @type {Map<string, {name: string, handle?: object}>}
     */
    this.pendingSaves = new Map();
    /** @type {IpoMessage[]} messageboxes shown, in order */
    this.messages = [];
    /** @type {IpoMessage[]} prologue advisories, in order */
    this.advisories = [];
    this.hops = 0;
    /** @type {string|null} the script scriptchange handed control to */
    this.script = null;
    /** @type {string|null} the entry's root menu */
    this.rootMenu = null;
    /** @type {string|null} the screen the entry set on the root menu */
    this.rootScreen = null;
    this.answered = false; // INITIALISIERUNG returned any result
    this.silent = false; // INITIALISIERUNG got no answer at all
    this.noCable = false; // no adapter connected
  }

  // ---- VM ----

  /**
   * A fresh VM for a script, with its startup defaults already run.
   * @param {object} exec - the decoded script
   * @returns {IpoVm}
   */
  newVm(exec) {
    const vm = new IpoVm(exec, {
      budget: IPO_VM_BUDGET,
      wireJobs: true,
      host: new FeedHost(),
    });
    // INPA's progress window.
    vm.onUserbox = (box) => {
      if (typeof this.ui.userbox === 'function') this.ui.userbox(this, box);
    };
    if (exec.procs.__inpa_startup__) {
      try {
        let st = vm.stepStart('__inpa_startup__');
        for (
          let n = 0;
          n < IPO_STARTUP_STEPS && st && st.kind !== 'done';
          n++
        ) {
          st = vm.resume(new Map());
        }
      } catch (e) {
        /* defaults only */
      }
    }
    vm.out = new vm.out.constructor();
    return vm;
  }

  /**
   * Start a run with empty emissions; state (globals, timers) persists.
   * @returns {Emissions}
   */
  fresh() {
    this.vm.out = new this.vm.out.constructor();
    return this.vm.out;
  }

  // ---- suspension loop ----

  /**
   * Drive a started run to completion, answering every suspension.
   * @param {IpoStep} step - the first pending action
   * @param {IpoRunContext} ctx - what is running
   * @returns {Promise<IpoDriveResult>}
   * @throws {Error} when the run raises more suspensions than IPO_MAX_STEPS
   */
  async drive(step, ctx) {
    const run = this._driveSteps(step, ctx);
    this.inFlight = run;
    try {
      return await run;
    } finally {
      if (this.inFlight === run) this.inFlight = null;
    }
  }

  /**
   * End the run in flight before its next job, and wait for it.
   * @returns {Promise<void>}
   */
  async _settleRun() {
    const run = this.inFlight;
    if (!run) return;
    this.cancelRequested = true;
    try {
      await run;
    } catch (e) {
      /* its starter reports it */
    }
    this.cancelRequested = false;
  }

  /**
   * The suspension loop behind drive().
   * @param {IpoStep} step - the first pending action
   * @param {IpoRunContext} ctx - what is running
   * @returns {Promise<IpoDriveResult>}
   * @throws {Error} when the run raises more suspensions than IPO_MAX_STEPS
   */
  async _driveSteps(step, ctx) {
    const vm = this.vm;
    let n = 0;
    while (step && step.kind !== 'done') {
      if (++n > IPO_MAX_STEPS) throw new Error('script did not settle');
      if (this.closed) return { done: false, cancelled: true };
      if (this.cancelRequested) {
        this.cancelRequested = false;
        return { done: false, cancelled: true };
      }
      if (step.kind === 'job') {
        const fed = await this.runJob(step.sgbd, step.job, step.arg, ctx);
        if (fed == null) return { done: false, cancelled: true };
        // No adapter during entry: stop; the opener shows the notice.
        if (this.noCable && ctx && ctx.scope === 'entry')
          return { done: false, cancelled: true, noCable: true };
        step = vm.resume(fed);
      } else if (step.kind === 'wait') {
        await this.ui.sleep(Math.min(Number(step.ms) || 0, IPO_WAIT_MAX_MS));
        step = vm.resume();
      } else if (step.kind === 'input') {
        const got = await this.ui.askInput(step, ctx && ctx.label);
        if (got == null) return { done: false, cancelled: true };
        step = vm.resume(got);
      } else if (step.kind === 'file') {
        // Save-as dialog; the file is written when the body ends.
        const picked =
          typeof this.ui.saveFile === 'function'
            ? await this.ui.saveFile(this, step)
            : null;
        if (picked && picked.name) this.pendingSaves.set(picked.name, picked);
        step = vm.resume(picked ? picked.name : '');
      } else if (step.kind === 'message') {
        if (
          ctx &&
          ctx.scope === 'entry' &&
          IPO_PROLOGUE_ADVISORY_TITLES.has(String(step.title || '').trim())
        ) {
          this.advise(step.title, step.body);
          step = vm.resume();
          continue;
        }
        this.reflect(vm.out);
        this.messages.push({ title: step.title, body: step.body });
        await this.ui.message(step.title, step.body);
        step = vm.resume();
      } else if (step.kind === 'fsread') {
        // INPA's API fault read, written as a protocol file.
        const lines = await this.apiFaultRead(step.sgbd, step.file, ctx);
        if (lines == null) return { done: false, cancelled: true };
        vm.files.set(step.file, lines);
        vm.lastWritten = step.file;
        step = vm.resume();
      } else if (step.kind === 'pick') {
        // The home script's picker.
        this.reflect(vm.out);
        const choice =
          typeof this.ui.pickHome === 'function'
            ? await this.ui.pickHome(this, step)
            : null;
        if (choice == null) return { done: false, cancelled: true };
        if (step.what === 'chassis' && this.ecu) this.ecu.chassis = choice;
        step = vm.resume(String(choice));
      } else if (step.kind === 'toggle') {
        // The picker lists the screen the machine just set.
        this.reflect(vm.out);
        const pick = await this.ui.pickComponent(this, step);
        if (pick == null) return { done: false, cancelled: true };
        step = vm.resume(pick);
      } else if (step.kind === 'print') {
        this.ui.printScreen(this);
        step = vm.resume();
      } else if (step.kind === 'printfile') {
        this.printFile(step.file);
        step = vm.resume();
      } else if (step.kind === 'select') {
        // INPA's Select: which named logical lines to show.
        const names = ipoScreenLineNames(this.exec, this.screen);
        // With none here, hint at keys leading to screens that have some.
        const hints = names.length
          ? []
          : ipoSelectableKeys(this.exec, this.menu, this.items).map((h) => {
              const it = this.items.find((x) => x.nr === h.nr);
              return {
                key: h.shift ? `Shift+F${h.nr - IPO_SHIFT_BASE}` : `F${h.nr}`,
                label: it ? ipoKeyLabel(this, it) : h.screen,
                lines: h.lines,
              };
            });
        const pick = await this.ui.pickLines(
          this,
          names,
          step.multiple,
          this.lineFilter,
          hints
        );
        if (pick != null) this.setLineFilter(pick.length ? pick : null);
        step = vm.resume();
      } else if (step.kind === 'exit') {
        return { done: true, exit: true };
      } else if (step.kind === 'yield') {
        this.reflect(vm.out);
        // A parked state machine: tick it.
        const guards = vm.pendingGuards();
        const go = await this.ui.machineTick(this, step, guards);
        if (go === 'stop') return { done: false, cancelled: true };
        if (go === 'press') guards.forEach((g) => vm.pressKey(g));
        step = vm.resume();
      } else {
        break;
      }
    }
    return { done: true, exit: !!(vm.out && vm.out.exit) };
  }

  /**
   * INPA's printfile; falls back to the last file written, as viewopen does.
   * @param {string} name - the file name the script passed
   * @returns {void}
   */
  printFile(name) {
    if (typeof this.ui.printFile !== 'function' || !this.vm) return;
    const { files, lastWritten } = this.vm;
    let path = name;
    if (!files.has(path) && lastWritten && files.has(lastWritten))
      path = lastWritten;
    this.ui.printFile(this, path, [...(files.get(path) || [])]);
  }

  /**
   * Set which logical lines to show (null for all); kept until Deselect.
   * @param {string[]|null} names - the lines to keep
   * @returns {void}
   */
  setLineFilter(names) {
    this.lineFilter = names ? new Set(names) : null;
    this.cells = new Map();
    this.lines = [];
    this.filterChanged = true;
  }

  /**
   * Note a prologue advisory on the status line and in the session journal.
   * @param {string} title - the box's title
   * @param {string|null} body - its text
   * @returns {void}
   */
  advise(title, body) {
    const text = `${title}: ${String(body || '')
      .replace(/\s+/g, ' ')
      .trim()}`;
    this.advisories.push({ title, body });
    this.ui.status(this, text);
    if (typeof Journal !== 'undefined' && Journal && Journal.log) {
      Journal.log('ipo', `${(this.ecu || {}).sgbd || this.script} ${text}`);
    }
  }

  /**
   * Show what a suspended run has set so far, without cycling the screen.
   * @param {Emissions} out - the run's emissions so far
   * @returns {void}
   */
  reflect(out) {
    if (!out) return;
    if (out.title) this.title = out.title;
    if (
      out.screen &&
      out.screen !== this.screen &&
      this.exec.procs[out.screen]
    ) {
      this.screen = out.screen;
      this.frequent = !!out.screenFrequent;
      this.cells = new Map();
      this.lines = [];
    }
    this.takeCells(out);
    this.ui.paint(this);
  }

  /**
   * JOB_STATUS for a failed send.
   * @param {string} message - the error's message
   * @returns {string}
   */
  static failStatus(message) {
    for (const [re, text] of IPO_REMOTE_STATUS)
      if (re.test(message)) return text;
    return IPO_STATUS_NO_ANSWER;
  }

  /**
   * INPAapiFsLesen: read faults and their details, and write INPA's protocol file.
   * @param {string} sgbd - the module the script names
   * @param {string} file - the file the script will viewopen
   * @param {object} ctx - the body's context (scope, label)
   * @returns {Promise<string[]|null>} the file's lines, or null when cancelled
   */
  async apiFaultRead(sgbd, file, ctx) {
    const fed = await this.runJob(sgbd, 'FS_LESEN', null, ctx);
    if (fed == null) return null;
    const sets = (fed.sets || []).slice(1);
    const faults = sets.filter(
      (s) => s && (s.F_ORT_NR != null || s.F_HEX_CODE)
    );
    const name = String(sgbd || this.ecu.sgbd || '').toUpperCase();
    const lines = [name, ''];
    const L = ipoFaultFileLabels();
    if (String(fed.get('JOB_STATUS') || 'OKAY') !== 'OKAY') {
      lines.push(`${L.readFailed}: ${fed.get('JOB_STATUS')}`);
      return lines;
    }
    if (!faults.length) {
      lines.push(L.none);
      return lines;
    }
    lines.push(L.count(faults.length), '');
    let hasDetail = true;
    for (const f of faults) {
      const nr = f.F_ORT_NR != null ? String(f.F_ORT_NR) : '';
      let det = f;
      if (nr && hasDetail) {
        // A module without the detail job errors: keep the basic fields and stop asking.
        const d = await this.runJob(sgbd, 'FS_LESEN_DETAIL', nr, ctx);
        if (d == null) return null;
        if (String(d.get('JOB_STATUS') || 'OKAY') !== 'OKAY') {
          hasDetail = false;
          this.ui.status(this, `FS_LESEN · ${fed.get('JOB_STATUS') || 'OKAY'}`);
        } else {
          const ds = (d.sets || [])
            .slice(1)
            .find((s) => s && s.F_ORT_NR != null);
          if (ds) det = Object.assign({}, f, ds);
        }
      }
      const hex =
        typeof hexText === 'function'
          ? hexText(det.F_HEX_CODE)
          : String(det.F_HEX_CODE || '');
      lines.push(
        `${nr}${hex ? ` (${hex})` : ''}  ${det.F_ORT_TEXT || ''}`.trim()
      );
      const bits = [];
      if (det.F_ART1_TEXT) bits.push(`${L.type}: ${det.F_ART1_TEXT}`);
      if (det.F_HFK != null) bits.push(`${L.frequency}: ${det.F_HFK}`);
      if (det.F_LZ != null) bits.push(`${L.counter}: ${det.F_LZ}`);
      if (det.F_VORHANDEN_TEXT) bits.push(det.F_VORHANDEN_TEXT);
      if (bits.length) lines.push(`    ${bits.join('  ')}`);
      const n = Number(det.F_UW_ANZ) || 0;
      for (let i = 1; i <= n; i++) {
        const t = det[`F_UW${i}_TEXT`];
        if (t == null) continue;
        const v = det[`F_UW${i}_WERT`];
        const u = det[`F_UW${i}_EINH`];
        lines.push(`    ${t}: ${ipoEnvValueText(v, u)}`);
      }
      lines.push('');
    }
    return lines;
  }

  /**
   * Send one job and build the VM's feed; a write asks to confirm once per
   * context and argument. A write declined while the module opens is not
   * sent and the script carries on.
   * @param {string|null} sgbd - the SGBD the script named
   * @param {string} job - job name
   * @param {string|null} arg - job argument
   * @param {IpoRunContext} ctx - what is running
   * @returns {Promise<IpoFeed|null>} the feed, or null when the user declined
   */
  async runJob(sgbd, job, arg, ctx) {
    // A closed program sends nothing more.
    if (this.closed) return null;
    const target = ipoWireTarget(this.ecu, sgbd);
    const scope = ctx && ctx.scope ? ctx.scope : '*';
    const entry = scope === 'entry';
    // Release on leave never asks; the startup proc asks for its own writes.
    const write =
      scope === 'exit'
        ? false
        : entry
          ? ipoEntryNeedsConfirm(job)
          : ipoNeedsConfirm(job);
    const ckey = JSON.stringify([scope, job, arg == null ? '' : String(arg)]);
    const covered =
      !!(ctx && ctx.preConfirmed) &&
      (!ctx.confirmedJobs || ctx.confirmedJobs.includes(job));
    if (
      write &&
      ipoConfirmWanted(job) &&
      !this.confirmedWrites.has(ckey) &&
      !covered
    ) {
      if (this.declinedWrites.has(ckey)) return null;
      const ok = await this.ui.confirmWrite(this, job, arg, ctx);
      if (!ok) {
        if (scope.startsWith('screen:')) this.declinedWrites.add(ckey);
        return entry ? this._declinedFeed(target, job, arg) : null;
      }
      this.confirmedWrites.add(ckey);
    }
    if (
      write &&
      IPO_ENERGISE_RE.test(job) &&
      !IPO_RELEASE_SUFFIX_RE.test(job) &&
      typeof markEnergized === 'function'
    ) {
      markEnergized();
    }
    /** @type {IpoFeed} */
    const fed = new Map();
    let status;
    try {
      const q =
        arg != null && arg !== '' ? `?arg=${encodeURIComponent(arg)}` : '';
      const d = await api(`/api/ecu/${target}/run/${job}${q}`, {
        method: 'POST',
        action: this.action || undefined,
      });
      for (const [k, v] of Object.entries(d.system || {}))
        fed.set(k, String(v));
      // Translate *_TEXT results when the language setting asks.
      const sets = ipoTranslating()
        ? dataSets(d.sets).map((s) => ipoTranslateSet(s, target))
        : dataSets(d.sets);
      for (const set of sets) {
        for (const [k, v] of Object.entries(set)) {
          if (!k.startsWith('_')) fed.set(k, v);
        }
      }
      // As EDIABAS numbers them: 0 is the system record.
      fed.sets = [d.system || {}, ...sets];
      // Result types of the same sets, so number formats know their type.
      const types = d.types || [];
      fed.types = [{}, ...types.slice(types.length - sets.length)];
      // Kept so a written protocol can be shown as data.
      this.wireReads.push({
        target,
        variant: d.system && d.system.VARIANTE ? String(d.system.VARIANTE) : '',
        job,
        arg: arg == null ? null : String(arg),
        sets,
      });
      if (!fed.has('JOB_STATUS')) fed.set('JOB_STATUS', 'OKAY');
      status = String(fed.get('JOB_STATUS'));
      // The group probe's variant beats the engine's synthetic one.
      if (IPO_INIT_JOB_RE.test(job) && this.ecu._variant) {
        fed.set('VARIANTE', String(this.ecu._variant));
      }
      if (IPO_INIT_JOB_RE.test(job)) {
        this.answered =
          this.answered ||
          dataSets(d.sets).some((s) =>
            Object.keys(s).some((k) => !k.startsWith('_'))
          );
      }
    } catch (e) {
      const m = String((e && e.message) || '');
      status = IpoProgram.failStatus(m);
      fed.set('JOB_STATUS', status);
      fed.sets = [{}];
      this.wireReads.push({
        target,
        job,
        arg: arg == null ? null : String(arg),
        error: status,
      });
      if (/no cable/i.test(m)) this.noCable = true;
      if (IPO_INIT_JOB_RE.test(job) && IPO_SILENT_RE.test(e.message || ''))
        this.silent = true;
    }
    this.log.push({ target, job, arg: arg || null, status });
    if (this.log.length > IPO_LOG_MAX) this.log.shift();
    const where =
      target !== String(this.ecu.sgbd || '').toLowerCase()
        ? `${target} > `
        : '';
    this.ui.status(this, `${where}${job}${arg ? ` ${arg}` : ''} · ${status}`);
    return fed;
  }

  /**
   * The feed for a write the user declined: nothing sent, a failed status.
   * @param {string} target - the SGBD it would have gone to
   * @param {string} job - job name
   * @param {string|null} arg - job argument
   * @returns {IpoFeed}
   */
  _declinedFeed(target, job, arg) {
    /** @type {IpoFeed} */
    const fed = new Map();
    fed.set('JOB_STATUS', IPO_STATUS_DECLINED);
    fed.sets = [{}];
    this.log.push({
      target,
      job,
      arg: arg || null,
      status: IPO_STATUS_DECLINED,
    });
    if (this.log.length > IPO_LOG_MAX) this.log.shift();
    this.ui.status(this, `${job} · ${IPO_STATUS_DECLINED}`);
    return fed;
  }

  // ---- entry ----

  /**
   * Run the script from its entry proc to its root menu.
   * @returns {Promise<{ok: boolean, reason?: string, messages?: IpoMessage[]}>}
   */
  async start() {
    this.vm = this.newVm(this.exec);
    const r = await this.runEntry();
    if (!r.ok) return r;
    if (!this.menu) return { ok: false, reason: 'the script opened no menu' };
    await this.openMenu(this.menu, { fromEntry: true });
    return { ok: true };
  }

  /**
   * Run inpainit (or SgbdInpaCheck), following scriptchange.
   * @returns {Promise<{ok: boolean, reason?: string, messages?: IpoMessage[]}>}
   */
  async runEntry() {
    const exec = this.exec;
    const proc = exec.procs.inpainit
      ? 'inpainit'
      : exec.procs.SgbdInpaCheck
        ? 'SgbdInpaCheck'
        : null;
    if (!proc) return { ok: false, reason: 'no entry proc' };
    const out = this.fresh();
    let step;
    try {
      step = this.vm.stepStart(proc);
      const r = await this.drive(step, { label: proc, scope: 'entry' });
      if (r.cancelled) return { ok: false, reason: 'cancelled' };
      if (r.exit) {
        return { ok: false, reason: 'stopped', messages: this.messages };
      }
    } catch (e) {
      return { ok: false, reason: e.message };
    }
    if (out.scriptChange && this.hops < IPO_MAX_HOPS) {
      const next = String(out.scriptChange).toLowerCase();
      const nexec = await this.ui.loadExec(next);
      if (nexec && nexec.procs && Object.keys(nexec.procs).length) {
        this.hops += 1;
        this.exec = nexec;
        this.script = next;
        this.vm = this.newVm(nexec);
        return this.runEntry();
      }
    }
    this.menu = out.menu || null;
    this.screen = out.screen || null;
    this.frequent = !!out.screenFrequent;
    this.rootMenu = this.menu;
    this.rootScreen = this.screen;
    this.title = out.title || null;
    return { ok: true };
  }

  /**
   * Follow a key's scriptchange: identify the target module, then run the new script.
   * @param {string} name - the script the key named
   * @param {number} gen - the key press's generation
   * @returns {Promise<boolean>} always true
   */
  async _changeScript(name, gen) {
    const next = String(name || '')
      .trim()
      .toLowerCase();
    const nexec = next ? await this.ui.loadExec(next) : null;
    if (!nexec || !nexec.procs || !Object.keys(nexec.procs).length) {
      await this.ui.message(
        'Script not in this build',
        `${name} is not shipped with this vehicle.`
      );
      this._rescheduleIfFrequent(gen);
      return true;
    }
    const target = this.ui.resolveScriptEcu
      ? await this.ui.resolveScriptEcu(this.ecu, next, nexec)
      : null;
    if (this.closed || gen !== this.gen) return true;
    if (!target) {
      await this.ui.message(
        'Module not answering',
        `The module ${name} addresses did not identify itself.`
      );
      this._rescheduleIfFrequent(gen);
      return true;
    }
    this.stopCycle();
    this.ecu = target;
    this.exec = nexec;
    this.script = next;
    this.hops = 0;
    this.confirmedWrites.clear();
    this.declinedWrites.clear();
    this.lineFilter = null;
    this.messages = [];
    this.advisories = [];
    this.vm = this.newVm(nexec);
    this.ui.status(this, `${next}.ipo · starting`);
    const r = await this.runEntry();
    if (this.closed) return true;
    if (!r.ok) {
      if (r.reason !== 'stopped' && r.reason !== 'cancelled')
        this.ui.error(this, r.reason);
      return true;
    }
    if (!this.menu) return true;
    await this.openMenu(this.menu, { fromEntry: true });
    return true;
  }

  // ---- menus ----

  /**
   * Open a menu: run its prologue, pick its screen, register its release, paint.
   * @param {string} name - the menu proc
   * @param {{fromEntry?: boolean, screen?: string|null, frequent?: boolean, view?: object|null}} [opts] - what the opening key set
   * @returns {Promise<boolean>} false when the menu does not exist
   */
  async openMenu(name, opts = {}) {
    this.view = null;
    if (!this.exec.procs[name]) return false;
    this.stopCycle();
    const gen = ++this.gen;
    this.menu = name;
    this.items = ipoMenuItems(this.exec, name);
    const end = ipoPrologueEnd(this.exec, name);
    const out = this.fresh();
    if (end > 0) {
      this.busy = true;
      try {
        const step = this.vm.stepStartRange(name, 0, end);
        const r = await this.drive(step, {
          label: name,
          scope: `menu:${name}`,
        });
        if (r.exit) {
          this.busy = false;
          return this.leaveModule();
        }
      } catch (e) {
        this.ui.error(this, e.message);
      } finally {
        this.busy = false;
      }
    }
    if (gen !== this.gen) return true;
    if (out.title) this.title = out.title;
    // The address bar follows the menu, except in a headless UI.
    if (
      typeof routeSetCar === 'function' &&
      this.ecu &&
      this.ecu.chassis &&
      !(this.ui && this.ui.headless)
    )
      routeSetCar(
        this.ecu.chassis,
        this.ecu.sgbd,
        name,
        out.screen || opts.screen || null
      );
    if (out.menu && out.menu !== name && this.exec.procs[out.menu]) {
      return this.openMenu(out.menu, {
        screen: out.screen || opts.screen,
        frequent: out.screen ? out.screenFrequent : opts.frequent,
        view: out.view || opts.view,
      });
    }
    // The prologue's setscreen wins over the opening key's.
    if (out.screen) {
      this.screen = out.screen;
      this.frequent = !!out.screenFrequent;
    } else if (opts.screen) {
      this.screen = opts.screen;
      this.frequent = !!opts.frequent;
    } else if (!opts.fromEntry) {
      // A deep link: use the screen the opening key would have set.
      const bd = ipoScreenForMenu(this.exec, name);
      if (bd) {
        this.screen = bd.screen;
        this.frequent = bd.frequent;
      }
    }
    this.confirmedWrites.clear();
    this.declinedWrites.clear();
    // Paint the keys before registering the release, or the key bar's leave
    // hook sends the new menu's Back job at once.
    this.ui.renderKeys(this);
    this.registerRelease();
    this.ui.route(this);
    if (this.screen) await this.showScreen(this.screen, this.frequent);
    else this.ui.paint(this);
    // A view opened after setmenu stays on top.
    const view = out.view || opts.view;
    if (view && gen === this.gen) {
      this.adoptView(view);
      this.ui.paint(this);
    }
    return true;
  }

  /**
   * Make a file the body opened with viewopen the current view.
   * @param {object} view - the body's view (the file's lines)
   * @returns {void}
   */
  adoptView(view) {
    this.view = view;
    // Always build the report; `showReport` decides whether it is shown.
    if (typeof ipoProtocolReport === 'function') {
      const rep = ipoProtocolReport(this.wireReads, view.lines);
      this.view.report = rep.modules.length ? rep : null;
      this.view.showReport = ipoReportBeatsText(rep);
    }
  }

  /**
   * The Back key's first job that needs confirming, and its argument.
   * @returns {{job: string|null, arg: string|null}}
   */
  _backItemJob() {
    const back = this.items.find((it) => it.nr === IPO_BACK_KEY);
    if (!back) return { job: null, arg: null };
    const toks = this.exec.procs[this.menu];
    for (let i = back.start; i < back.end; i++) {
      const t = toks[i];
      if (!(t.op === 'call' && /^INP.?apiJob/.test(t.name || ''))) continue;
      const consts = [];
      for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
        const c = toks[j];
        if (c.op === 'frame') break;
        if (c.op === 'const' && c.t === 's') consts.unshift(String(c.v));
      }
      const jn = consts.find((v) => /^[A-Z][A-Z0-9_]{3,}$/.test(v));
      if (jn && ipoNeedsConfirm(jn)) {
        const a = consts[consts.indexOf(jn) + 1];
        return { job: jn, arg: a != null && a !== '' ? a : null };
      }
      return { job: null, arg: null };
    }
    return { job: null, arg: null };
  }

  /**
   * Register this menu's Back job so leaving the page still sends it.
   * @returns {void}
   */
  registerRelease() {
    if (typeof registerMenuLeave !== 'function' || this.ui.headless) return;
    const { job, arg } = this._backItemJob();
    registerMenuLeave(this.ecu, `${this.ecu.sgbd}:${this.menu}`, job, arg);
  }

  /**
   * Forget this menu's release.
   * @returns {void}
   */
  forgetRelease() {
    if (typeof registerMenuLeave !== 'function' || this.ui.headless) return;
    registerMenuLeave(this.ecu, `${this.ecu.sgbd}:${this.menu}`, null, null);
  }

  // ---- screens ----

  /**
   * Show a screen: cycle it once, then let a frequent one keep cycling.
   * @param {string} name - the screen proc
   * @param {boolean} frequent - re-run on a timer
   * @returns {Promise<void>}
   */
  async showScreen(name, frequent) {
    this.view = null;
    if (!this.exec.procs[name]) {
      this.ui.paint(this);
      return;
    }
    this.stopCycle();
    this.screen = name;
    this.frequent = !!frequent;
    this.cells = new Map();
    this.lines = [];
    await this.cycle(this.gen);
    this.relabelFromLegend();
  }

  /**
   * Save the files named in the save-as dialog.
   * @returns {Promise<void>}
   */
  async flushSavedFiles() {
    for (const [name, picked] of this.pendingSaves) {
      const lines = this.vm && this.vm.files ? this.vm.files.get(name) : null;
      if (!lines || typeof this.ui.writeFile !== 'function') continue;
      try {
        await this.ui.writeFile(this, picked, lines);
      } catch (e) {
        this.ui.error(this, `save ${name}: ${e.message}`);
      }
    }
    this.pendingSaves.clear();
  }

  /**
   * Cancel from the progress window: the body ends before its next job.
   * @returns {void}
   */
  cancel() {
    if (this.busy) this.cancelRequested = true;
  }

  /**
   * Close a progress window the body left open (cancelled, or an error).
   * @returns {void}
   */
  closeUserbox() {
    if (this.vm && this.vm.userbox) {
      this.vm.userbox = null;
      if (typeof this.ui.userbox === 'function') this.ui.userbox(this, null);
    }
  }

  /**
   * Apply setitem(): relabel, show or hide keys.
   * @param {IpoOut} out - the run's emissions
   * @returns {void}
   */
  applySetitems(out) {
    let changed = false;
    for (const s of out.items || []) {
      if (!s.fromSetitem) continue;
      const it = this.items.find((x) => x.nr === s.nr);
      if (!it) continue;
      const cap = s.label == null ? '' : String(s.label);
      if (cap.trim() && cap !== it.label) {
        it.label = cap;
        it.hidden = false;
        changed = true;
      }
      if (s.on != null && it.hidden !== !s.on) {
        it.hidden = !s.on;
        changed = true;
      }
    }
    if (changed) this.ui.renderKeys(this);
  }

  /**
   * Label caption-less keys from the screen's legend.
   * @returns {void}
   */
  relabelFromLegend() {
    if (!this.items.some((it) => it.hidden)) return;
    const legend = ipoLegendMap(this);
    let changed = false;
    for (const it of this.items) {
      if (!it.hidden) continue;
      const l = legend.get(it.nr) || '';
      if (l && it.legendLabel !== l) {
        it.legendLabel = l;
        changed = true;
      }
    }
    if (changed) this.ui.renderKeys(this);
  }

  /**
   * Run one cycle of the current screen and paint it.
   * @param {number} gen - the navigation generation
   * @returns {Promise<void|boolean>}
   */
  async cycle(gen) {
    if (this.closed || this.leaving || gen !== this.gen || !this.screen) return;
    if (this.busy) {
      this.scheduleCycle(gen);
      return;
    }
    this.busy = true;
    const out = this.fresh();
    try {
      const step = this.vm.stepStart(this.screen);
      const r = await this.drive(step, {
        label: this.screen,
        scope: `screen:${this.screen}`,
      });
      if (r.exit) {
        this.busy = false;
        return this.leaveModule();
      }
    } catch (e) {
      this.ui.error(this, e.message);
      this.busy = false;
      return;
    } finally {
      this.busy = false;
    }
    if (gen !== this.gen || this.closed) return;
    this.takeCells(out);
    this.ui.paint(this);
    if (this.queued != null) {
      this._drain();
      return;
    }
    // A LINE body may switch menu or screen.
    if (out.menu && out.menu !== this.menu && this.exec.procs[out.menu]) {
      // The release was already sent; do not send it again.
      this.forgetRelease();
      return this.openMenu(out.menu, {
        screen: out.screen || null,
        frequent: out.screen ? out.screenFrequent : false,
      });
    }
    if (out.screen && out.screen !== this.screen) {
      return this.showScreen(out.screen, out.screenFrequent);
    }
    if (this.frequent) this.scheduleCycle(gen);
  }

  /**
   * Schedule the next cycle; prefers the worker timer, which hidden tabs do not throttle.
   * @param {number} gen - the navigation generation
   * @returns {void}
   */
  scheduleCycle(gen) {
    this.stopCycle();
    const my = ++this.cycleToken;
    if (typeof bmwSleep === 'function') {
      this.cycleTimer = true;
      bmwSleep(IPO_TICK_MS).then(() => {
        if (this.cycleToken !== my || this.closed) return;
        this.cycleTimer = null;
        this.cycle(gen);
      });
      return;
    }
    this.cycleTimer = setTimeout(() => {
      this.cycleTimer = null;
      this.cycle(gen);
    }, IPO_TICK_MS);
    if (this.cycleTimer && typeof this.cycleTimer.unref === 'function')
      this.cycleTimer.unref();
  }

  /**
   * Cancel a pending cycle.
   * @returns {void}
   */
  stopCycle() {
    this.cycleToken = (this.cycleToken || 0) + 1;
    if (this.cycleTimer) {
      clearTimeout(this.cycleTimer);
      this.cycleTimer = null;
    }
  }

  /**
   * Schedule the next cycle if a frequent screen is showing.
   * @param {number} gen - the navigation generation
   * @returns {void}
   */
  _rescheduleIfFrequent(gen) {
    if (this.frequent && this.screen) this.scheduleCycle(gen);
  }

  /**
   * Update the cells from a cycle's output, stacking logical lines.
   * @param {Emissions} out - the run's emissions
   * @returns {void}
   */
  takeCells(out) {
    this.applySetitems(out);
    if (out.blank) {
      this.cells = new Map();
      this.lines = [];
    }
    // clearrect / ftextclear, in script coordinates.
    for (const r of out.clears || []) {
      for (const [k, c] of this.cells) {
        const row = c.lrow != null ? c.lrow : c.row;
        if (
          row >= r.row &&
          row < r.row + r.h &&
          c.col >= r.col &&
          c.col < r.col + r.w
        )
          this.cells.delete(k);
      }
    }
    if (out.deselect && this.lineFilter) this.setLineFilter(null);
    // Logical lines Select kept, plus unnamed ones.
    const lines = (out.lines || []).filter(
      (ln) => !this.lineFilter || !ln.label || this.lineFilter.has(ln.label)
    );
    // Keep the last full cycle's lines; a key body usually emits none.
    if (lines.some((ln) => (ln.elements || []).some((el) => el.row != null)))
      this.lines = lines;
    let top = 0;
    if (lines.length) this.bandTops = new Map();
    for (const ln of lines) {
      let height = 0;
      for (const el of ln.elements || []) {
        if (el.row == null || el.col == null) continue;
        if (el.lrow == null) el.lrow = el.row;
        el.row = top + el.lrow;
        height = Math.max(height, el.lrow + 1);
      }
      if (height) this.bandTops.set(top, height);
      top += height;
      for (const el of ln.elements || []) {
        if (el.row == null || el.col == null) continue;
        this.cells.set(`${el.row}:${el.col}`, IpoProgram.cellOf(el));
      }
    }
  }

  /**
   * A grid cell from a drawn element.
   * @param {IpoElement} el - row already absolute
   * @returns {IpoCell}
   */
  static cellOf(el) {
    return {
      row: el.row,
      lrow: el.lrow != null ? el.lrow : el.row,
      col: el.col,
      text: el.s != null ? String(el.s) : '',
      key: el.key || null,
      kind: el.t,
      meta:
        el.t === 'gauge' || el.t === 'lamp'
          ? {
              min: el.min,
              max: el.max,
              lo: el.warnLo,
              hi: el.warnHi,
              fmt: el.fmt,
              on: el.on,
              off: el.off,
            }
          : null,
    };
  }

  // ---- keys ----

  /**
   * Press a key; while busy, the last key pressed is queued.
   * @param {number} nr - the F-key number
   * @returns {Promise<boolean>} false when the menu has no such key
   */
  async press(nr) {
    if (!this.items.some((x) => x.nr === nr)) return false;
    if (this.leaving) return true;
    if (this.running || this.busy) {
      this.queued = nr;
      return true;
    }
    this.running = true;
    try {
      return await this._press(nr);
    } finally {
      this.running = false;
      this._drain();
    }
  }

  /**
   * Run the queued key, if any, on the next turn.
   * @returns {void}
   */
  _drain() {
    const q = this.queued;
    if (q == null || this.closed || this.leaving) return;
    this.queued = null;
    setTimeout(() => {
      if (q === 'back') this.back();
      else this.press(q);
    }, 0);
  }

  /**
   * Confirm the key's writes once, then run its body.
   * @param {number} nr - the F-key number
   * @returns {Promise<boolean>}
   */
  async _press(nr) {
    const it = this.items.find((x) => x.nr === nr);
    if (!it) return false;
    this.stopCycle();
    const gen = ++this.gen;
    const jobs =
      typeof irItemBodyJobs === 'function'
        ? irItemBodyJobs(
            this.exec,
            this.exec.procs[this.menu],
            it.start,
            it.end
          )
        : [];
    const writes = jobs.filter(ipoNeedsConfirm);
    this.action = {
      id: `${Date.now().toString(36)}-${++this.actionSeq}`,
      label: it.label || it.legendLabel || `F${it.nr}`,
      jobs: jobs.slice(0, IPO_ACTION_JOBS_MAX),
    };
    let preConfirmed = false;
    const asks = writes.filter(ipoConfirmWanted);
    if (asks.length) {
      const ok = await this.ui.confirmKey(this, it, jobs, asks);
      if (!ok) {
        this._rescheduleIfFrequent(gen);
        return true;
      }
      preConfirmed = true;
    }
    return this._runForKey(
      it,
      gen,
      {
        label: it.label,
        scope: `key:${this.menu}:${nr}`,
        preConfirmed,
        confirmedJobs: asks,
      },
      () => this.vm.stepStartItem(this.menu, nr),
      it.label,
      true
    );
  }

  /**
   * Run a state machine a key started with setstate.
   * @param {string} name - the state machine proc
   * @param {IpoMenuItem} it - the key that started it
   * @param {number} gen - the navigation generation
   * @param {boolean} preConfirmed - the key's confirm covered its writes
   * @param {string[]} [confirmedJobs] - the writes that confirm named
   * @returns {Promise<boolean>}
   */
  async runMachine(name, it, gen, preConfirmed, confirmedJobs) {
    return this._runForKey(
      it,
      gen,
      {
        label: it.label || name,
        scope: `machine:${name}`,
        preConfirmed,
        confirmedJobs,
      },
      () => {
        this.vm.currentMachine = name;
        return this.vm.stepStart(name);
      },
      it.label || name,
      false
    );
  }

  /**
   * Run a key's body or machine and follow where it went.
   * @param {IpoMenuItem} it - the key
   * @param {number} gen - the navigation generation
   * @param {IpoRunContext} ctx - what is running
   * @param {() => IpoStep} start - begins the run on the VM
   * @param {string} cancelLabel - what a cancel announces
   * @param {boolean} followMachine - honour a setstate the run emitted
   * @returns {Promise<boolean>}
   */
  async _runForKey(it, gen, ctx, start, cancelLabel, followMachine) {
    this.busy = true;
    this.cancelRequested = false;
    /** @type {IpoWireRead[]} */
    this.wireReads = [];
    const out = this.fresh();
    let result;
    try {
      result = await this.drive(start(), ctx);
    } catch (e) {
      this.closeUserbox();
      this.ui.error(this, e.message);
      this.busy = false;
      this._rescheduleIfFrequent(gen);
      return true;
    } finally {
      this.busy = false;
    }
    if (this.closed || gen !== this.gen) return true;
    await this.flushSavedFiles();
    if (result.exit || out.exit) return this.leaveModule();
    if (result.cancelled) {
      this.closeUserbox();
      this.ui.status(this, `${cancelLabel} · cancelled`);
      this._rescheduleIfFrequent(gen);
      return true;
    }
    if (out.title) this.title = out.title;
    if (out.scriptChange)
      return this._changeScript(String(out.scriptChange), gen);
    // viewopen: the written file shows until another menu or screen opens.
    if (out.view) {
      this.adoptView(out.view);
    } else if (out.viewClose) {
      this.view = null;
    }
    this.takeCells(out);
    if (followMachine && out.stateEnter && this.exec.procs[out.stateEnter]) {
      return this.runMachine(
        out.stateEnter,
        it,
        gen,
        ctx.preConfirmed,
        ctx.confirmedJobs
      );
    }
    return this.settle(out, it, gen);
  }

  /**
   * After a key or a machine ran: follow the menu/screen it set.
   * @param {Emissions} out - the run's emissions
   * @param {IpoMenuItem} it - unused
   * @param {number} gen - the navigation generation
   * @returns {Promise<boolean>}
   */
  async settle(out, it, gen) {
    if (this.filterChanged && !out.menu && !out.screen && this.screen) {
      this.filterChanged = false;
      await this.showScreen(this.screen, this.frequent);
      return true;
    }
    this.filterChanged = false;
    // A view opened with a menu switch stays on top of the new menu.
    if (out.menu && out.menu !== this.menu && this.exec.procs[out.menu]) {
      return this.openMenu(out.menu, {
        screen: out.screen || null,
        frequent: out.screen ? out.screenFrequent : false,
        view: out.view || null,
      });
    }
    if (out.screen) {
      // setscreen restarts even the same screen.
      await this.showScreen(out.screen, out.screenFrequent);
      if (out.view && gen === this.gen) {
        this.adoptView(out.view);
        this.ui.paint(this);
      }
      return true;
    }
    this.ui.paint(this);
    this._rescheduleIfFrequent(gen);
    return true;
  }

  /**
   * Back: INPA's F10 when the menu has one; on the root menu, exit.
   * @returns {Promise<boolean|void>}
   */
  async back() {
    // Stay put while a flash runs.
    if (typeof navRefuse === 'function' && navRefuse()) return;
    if (this.leaving) return;
    if (this.running || this.busy) {
      this.queued = 'back';
      return;
    }
    // On the root menu, Esc first returns to the entry's screen.
    if (
      this.menu &&
      this.menu === this.rootMenu &&
      this.rootScreen &&
      this.screen !== this.rootScreen &&
      this.exec.procs[this.rootScreen]
    ) {
      await this.showScreen(this.rootScreen, false);
      return;
    }
    if (this.items.some((it) => it.nr === IPO_BACK_KEY))
      return this.press(IPO_BACK_KEY);
    return this.leaveModule();
  }

  /**
   * Leave the module by running inpaexit, without prompting.
   * @returns {Promise<void>}
   */
  async leaveModule() {
    if (this.closed || this.leaving) return;
    // Never leave while a flash runs.
    if (typeof navRefuse === 'function' && navRefuse()) return;
    // Mark closed only after inpaexit, or drive() cancels it before it ends the session.
    this.leaving = true;
    this.stopCycle();
    // One run at a time on the VM: the run in flight ends first, and nothing
    // it set is followed.
    this.gen += 1;
    await this._settleRun();
    // Send the menu's release first, while the session is open. A headless
    // run leaves the open module's release alone.
    if (typeof registerMenuLeave === 'function' && !this.ui.headless)
      registerMenuLeave(null, null, null, null);
    if (this.exec.procs.inpaexit) {
      try {
        this.fresh();
        const step = this.vm.stepStart('inpaexit');
        await this.drive(step, {
          label: 'inpaexit',
          scope: 'exit',
          preConfirmed: true,
        });
      } catch (e) {
        /* leaving anyway */
      }
    }
    this.closed = true;
    this.ui.left(this);
  }

  /**
   * Stop for navigation, keeping the release registered.
   * @returns {void}
   */
  close() {
    this.closed = true;
    this.stopCycle();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { IPO_TICK_MS, IpoProgram };
}
