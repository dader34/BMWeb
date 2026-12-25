/**
 * @file NCS Expert ECU actions: pick, read, run a job, file and profile
 * dialogs. Extends the base from ncs-actions.js.
 */

/* exported ncsBindActions2 */
/* global ncsFiles, ncsSaveFiles, NCS_NOT_STORED, ncsTraceText, ncsManEdits,
   ncsDownload, ncsProfile, ncsSaveProfile, NCS_PROFILES, NCS_JOBS_KNOWN,
   wkfpDialog, wkfpMessage,
   treeWriteModule, webReadCoding, webWriteCoding,
   codingNettoHex, saveCodingBackup, webCodingScript, ncsCarSlots,
   ncsReadSlot, ncsScriptJobs, ncsReadOnlyJob, codingScriptIndex,
   webCodingReadJob, ncsKeyProblem,
   loadTables, loadCvt, CodingSelect, CodingCvt */

/**
 * Add the ECU/read/code actions to the base from ncsBindActions.
 * @param {object} ctx - render context
 * @param {object} base - VIN/ZCS/FA actions and dialogs
 * @returns {object} the full action set
 */
/** Why a write was refused when the module's coding could not be saved first. */
const NCS_NO_BACKUP =
  'The coding the module holds now could not be saved in this browser ' +
  '(storage full or unavailable). Free some storage and code again.';

function ncsBindActions2(ctx, base) {
  const { state, profile, win, paint, setStatus, say, setMode, log } = ctx;
  const { ncsError, choose, textDialog, pickChassis } = base;

  /**
   * Let the user pick the coding script (CABD) when equipment did not decide it.
   * @returns {Promise<boolean>} false when cancelled
   */
  async function settleScript() {
    const src = state.read && state.read.source;
    if (!src || src.route !== 'script' || src.decided) return true;
    const choices = src.choices || [];
    if (choices.length < 2) {
      if (!src.why) return true;
      await ncsError(`No way to write ${state.mod.sgbd}: ${src.why}.`);
      return false;
    }
    state.cabdPick = state.cabdPick || {};
    const sg = String(state.mod.sgbd).toLowerCase();
    // the picked ECU entry names its script
    let pick = choices.find(
      (c) => c.script === (state.mod.cabd || state.cabdPick[sg])
    );
    if (!pick) {
      pick = await choose(
        'Choose CABD',
        choices.map((c) => ({
          label: `${c.script}.IPO   ${c.rule}`,
          value: c,
        })),
        `The coding key does not say which coding script ${String(
          state.mod.sgbd
        ).toUpperCase()} is coded with. PU01 marks a car built after the ` +
          'production change (coded by its vehicle order); enter or read ' +
          'the Vin/ZCS to have it chosen for you.'
      );
      if (!pick) return false;
      state.cabdPick[sg] = pick.script;
    }
    state.read.source = {
      ...src,
      script: pick.script,
      dispatchKey: pick.dispatchKey,
      decided: true,
    };
    log(`CABD ${pick.script} chosen for ${state.mod.sgbd}`);
    return true;
  }

  // ---- pick the ECU ----
  async function chooseEcu() {
    if (!state.chassis) {
      const ch = await pickChassis();
      if (!ch) return;
      state.chassis = ch;
    }
    // the car's module slots, as NCS Expert lists them from the ZCS/FA;
    // every slot of the chassis when neither is loaded
    const car = await ncsCarSlots(state.chassis, {
      zcs: state.zcs || null,
      fa: state.fa || null,
    });
    if (!car.slots.length) {
      await ncsError('No codeable control units for this chassis.');
      return;
    }
    const pick = await choose(
      'Choose ECU',
      car.slots.map((m) => ({
        label: `${m.umrsg.padEnd(6)} ${m.files.join(', ') || '-'}  (${m.asw})`,
        value: m,
      })),
      'Control unit:'
    );
    if (!pick) return;
    state.mod = pick;
    state.read = null;
    state.job = 'SG_CODIEREN';
    setMode('ecu');
    // read on pick; a failure keeps the module picked
    await readEcu(false);
  }

  /**
   * The jobs this module's coding script answers; the usual set before a read.
   * @returns {Promise<string[]>}
   */
  async function scriptJobs() {
    if (typeof webCodingScript !== 'function') return NCS_JOBS_KNOWN;
    const src = state.read && state.read.source;
    let key = src && src.dispatchKey;
    if (!key && state.mod && typeof codingScriptIndex === 'function') {
      const scripts = await codingScriptIndex().catch(() => ({}));
      key = scripts[String(state.mod.asw || '').toUpperCase()];
    }
    if (!key) return NCS_JOBS_KNOWN;
    try {
      // what the script answers to JOB_ERMITTELN, in its own order
      return ncsScriptJobs(await webCodingScript(key)) || NCS_JOBS_KNOWN;
    } catch {
      return NCS_JOBS_KNOWN;
    }
  }

  async function changeJob() {
    const jobs = await scriptJobs();
    const job = await choose(
      'Change job',
      jobs.map((j) => ({ label: j, value: j })),
      'Job:'
    );
    if (job) {
      state.job = job;
      paint();
    }
  }

  function basicFunctions() {
    return ncsError(
      'Basic functions (ZCS write, FA write, VIN) are not offered here.\n' +
        'This tool codes a control unit; it does not rewrite the car key.'
    );
  }

  // ---- read the ECU (FSW_PSW.TRC) ----
  /**
   * Read the picked module's coding into FSW_PSW.TRC.
   * @param {boolean} show - open the trace after
   * @returns {Promise<void>}
   */
  async function readEcu(show) {
    if (!state.mod) {
      await ncsError('Pick a control unit first (Change ECU).');
      return;
    }
    state.busy = true;
    // A read that fails must not leave the one before to be coded from.
    state.read = null;
    setStatus(`Reading ${state.mod.sgbd}...`);
    say('Reading ECU...');
    try {
      const got = await ncsReadSlot(state.chassis, state.mod);
      const { fns, image, source, ci } = got;
      if (!image && !fns.length) {
        say(`No values: ${got.why}`);
        log(`READ ${state.mod.umrsg}: ${got.why}`);
        await ncsError(`${state.mod.umrsg}: ${got.why}`);
        return;
      }
      state.read = { mod: state.mod, fns, image, source, ci, cbd: got.cbd };

      const { text, count } = ncsTraceText(fns, image);
      const f = ncsFiles();
      f.trc = text;
      // NETTODAT.TRC: raw coding bytes, 16 hex per line
      if (image && image.bytes && image.bytes.length) {
        const rows = [];
        for (let a = 0; a < image.bytes.length; a += 16) {
          const line = [];
          for (let i = 0; i < 16 && a + i < image.bytes.length; i++)
            line.push(image.bytes[a + i].toString(16).padStart(2, '0'));
          rows.push(a.toString(16).padStart(4, '0') + '  ' + line.join(' '));
        }
        f.netto = rows.join('\r\n') + '\r\n';
      }
      ncsSaveFiles(f);
      // explain an empty read
      const variants = (fns && fns.codingVariants) || [];
      const route = source
        ? `${source.route || 'none'}${source.sgbd ? ` via ${String(source.sgbd).toUpperCase()}` : ''}${source.script ? ` / ${source.script}` : ''}`
        : 'no source';
      const why = image
        ? ''
        : got.why
          ? got.why
          : ci == null
            ? 'no coding index was read'
            : !fns.codingIsResolved
              ? `coding index ${ci} selects no coding file`
              : (source && source.why) || `the ${route} read returned no data`;
      log(
        `READ ${state.mod.umrsg} index ${got.cbd || '?'} ` +
          `file ${variants.join('+') || '?'} route ${route}: ` +
          `${count} functions${why ? ` -- ${why}` : ''}`
      );
      say(
        `Read ${state.mod.umrsg}: ${count} function${count === 1 ? '' : 's'}.`,
        `Coding file ${got.file || '?'}.${got.cbd || 'C??'}, read by ${route}.`,
        ...(why ? [`No values: ${why}`] : [])
      );
      if (show) await showTrc();
    } catch (e) {
      say('Read failed.');
      await ncsError(`Read failed: ${e.message || e}`);
    } finally {
      state.busy = false;
      setStatus('Ready');
      paint();
    }
  }

  // ---- execute the job ----
  async function executeJob() {
    if (state.job === 'SG_CODIEREN') return codeEcu();
    if (state.job === 'ZCS_SCHREIBEN' || state.job === 'ZCS_LOESCHEN')
      return zcsWrite(state.job);
    // the coding read writes FSW_PSW.TRC
    if (state.job === 'CODIERDATEN_LESEN') return readEcu(true);
    if (ncsReadOnlyJob(state.job)) return runReadJob(state.job);
    await ncsError(
      `Job ${state.job} is not run here.\n` +
        "This tool runs the coding script's read jobs, codes a module " +
        '(SG_CODIEREN) and writes its ZCS (ZCS_SCHREIBEN, ZCS_LOESCHEN).'
    );
  }

  /**
   * Run one of the coding script's read jobs and show what it returns.
   * @param {string} job
   * @returns {Promise<void>}
   */
  async function runReadJob(job) {
    if (!state.mod) {
      await ncsError('Pick a control unit first (Change ECU).');
      return;
    }
    const src = state.read && state.read.source;
    let key = src && src.dispatchKey;
    if (!key && typeof codingScriptIndex === 'function') {
      const scripts = await codingScriptIndex().catch(() => ({}));
      key = scripts[String(state.mod.asw || '').toUpperCase()];
    }
    if (!key) {
      await ncsError(`Its coding script ${state.mod.asw} is not shipped.`);
      return;
    }
    const sgbd = String((src && src.sgbd) || state.mod.sgbd).toLowerCase();
    state.busy = true;
    setStatus(`${job}...`);
    say(`JOBNAME = ${job}`);
    try {
      const r = await webCodingReadJob(sgbd, {
        dispatchKey: key,
        jobname: job,
      });
      const pars = Object.entries((r && r.pars) || {}).filter(
        ([k]) => k !== 'JOBNAME'
      );
      const width = Math.max(16, ...pars.map(([k]) => k.length + 1));
      const lines = pars.map(([k, v]) => `${k.padEnd(width)}: ${v}`);
      log(
        `${job} ${state.mod.umrsg} (${sgbd.toUpperCase()}): ${r && r.ok ? 'ok' : (r && r.info) || 'failed'}`
      );
      if (!r || !r.ok) {
        say(`JOBNAME = ${job}`, `Job faulty: ${(r && r.info) || 'no answer'}`);
        await ncsError(`${job}: ${(r && r.info) || 'the job failed'}`);
        return;
      }
      say(`JOBNAME = ${job}`, 'Job ended successfully.');
      await textDialog(
        job,
        lines.length ? lines.join('\r\n') : '(the job returned no values)',
        ['Close'],
        true
      );
    } catch (e) {
      await ncsError(`${job} failed: ${e.message || e}`);
    } finally {
      state.busy = false;
      setStatus('Ready');
      paint();
    }
  }

  /**
   * Write the central coding key (GM/SA/VN) into the module, or blank it.
   * @param {'ZCS_SCHREIBEN'|'ZCS_LOESCHEN'} job
   * @returns {Promise<void>}
   */
  async function zcsWrite(job) {
    if (!state.read) {
      await ncsError('Read the control unit first (Read ECU).');
      return;
    }
    let src = state.read.source;
    const zcsGroup =
      src &&
      src.cabd &&
      (src.cabd.groups || []).find(
        (g) => String(g.name).toUpperCase() === 'ZCS'
      );
    if (!zcsGroup || zcsGroup.length !== 20) {
      await ncsError(
        `${state.mod.sgbd} holds no central coding key (ZCS).\n` +
          'On an E46 the key is kept by the EWS and the instrument cluster.'
      );
      return;
    }
    if (!(await settleScript())) return;
    src = state.read.source;
    if (!src || src.route !== 'script' || !src.decided) {
      await ncsError(
        `No way to write ${state.mod.sgbd}${src && src.why ? `: ${src.why}` : ''}.`
      );
      return;
    }
    const E = window.CodingEncode;
    const hexOnly = (s) =>
      String(s || '')
        .replace(/[^0-9A-Fa-f]/g, '')
        .toUpperCase();
    let gm;
    let sa;
    let vn;
    if (job === 'ZCS_LOESCHEN') {
      gm = 'FFFFFFFF';
      sa = 'FFFFFFFFFFFFFFFF';
      vn = 'FFFFFFFFFF';
    } else {
      if (!state.zcs) {
        await ncsError('Enter the key first (VIN/ZCS/FA > Enter FG/ZCS/FA).');
        return;
      }
      // each part whole, with the right check character if it has one
      for (const [label, text] of [
        ['GM', state.zcs.gm],
        ['SA', state.zcs.sa],
        ['VN', state.zcs.vn],
      ]) {
        const problem = ncsKeyProblem(label, text);
        if (problem) {
          await ncsError(`The key is not written.\n\n${problem}`);
          return;
        }
      }
      // write the body only; check characters are recomputed
      gm = hexOnly(state.zcs.gm).slice(0, 8);
      sa = hexOnly(state.zcs.sa).slice(0, 16);
      vn = hexOnly(state.zcs.vn).slice(0, 10);
    }
    const key = (body, kind) => body + E.mod36(kind, body);

    const cur = state.read.image && state.read.image.bytes;
    const showKey = (bytes) => {
      if (!bytes) return '?';
      const at = zcsGroup.start;
      const h = (a, n) =>
        Array.from(bytes.slice(a, a + n), (b) =>
          b.toString(16).padStart(2, '0')
        )
          .join('')
          .toUpperCase();
      const ch = (a) => String.fromCharCode(bytes[a] || 0x3f);
      return (
        `GM ${h(at, 4)}${ch(at + 4)}  SA ${h(at + 5, 8)}${ch(at + 13)}  ` +
        `VN ${h(at + 14, 5)}${ch(at + 19)}`
      );
    };
    const ok = await wkfpDialog(win, {
      title: job,
      cls: 'wkfp-msg',
      body:
        `<div class="wkfp-msg-row"><span class="wkfp-icon wkfp-icon-warn">!</span>` +
        `<div class="wkfp-msg-text" style="white-space:pre-wrap">${esc(
          `${job} writes the central coding key of ${state.mod.sgbd}.\n\n` +
            `now: ${showKey(cur)}\n` +
            `new: GM ${key(gm, 'C1')}  SA ${key(sa, 'C2')}  VN ${key(vn, 'C3')}\n\n` +
            'The module decides its equipment from this key. The current coding ' +
            'is backed up first and read back to verify.'
        )}</div></div>`,
      buttons: ['Write', 'Cancel'],
    });
    if (ok !== 'Write') return;

    state.busy = true;
    setStatus(`${job}...`);
    say(`JOBNAME = ${job}`, 'Coding active');
    try {
      const fresh = await webReadCoding(src.sgbd, {
        dispatchKey: src.dispatchKey,
        cabd: src.cabd,
      });
      const want = E.buildZcsRegion(
        gm,
        sa,
        vn,
        zcsGroup.start,
        Uint8Array.from(fresh.netto)
      );
      const baseHex = codingNettoHex(fresh.netto);
      // No backup, no write.
      const saved =
        typeof saveCodingBackup === 'function' &&
        saveCodingBackup(state.mod.sgbd, baseHex, {
          chassis: state.chassis || null,
          ci: state.read.fns ? state.read.fns.codingIndex : null,
          note: `pre-write (${job}, ${src.sgbd} via ${src.script})`,
        });
      if (!saved) {
        log(`${job} ${state.mod.sgbd}: not written, ${NCS_NO_BACKUP}`);
        say(`JOBNAME = ${job}`, 'Nothing was written.');
        await ncsError(`Nothing was written.\n\n${NCS_NO_BACKUP}`);
        return;
      }
      await webWriteCoding(src.sgbd, codingNettoHex(want), {
        confirmed: true,
        dispatchKey: src.dispatchKey,
        base: baseHex,
        cabd: src.cabd,
        jobname: job,
        vin: state.fg || undefined,
        fa: state.fa || undefined,
        systemData: {
          GM_SCHLUESSEL: key(gm, 'C1'),
          SA_SCHLUESSEL: key(sa, 'C2'),
          VN_SCHLUESSEL: key(vn, 'C3'),
        },
        onStage: (s) => setStatus(s),
      });
      log(
        `${job} ${state.mod.sgbd}: GM ${key(gm, 'C1')} SA ${key(sa, 'C2')} VN ${key(vn, 'C3')}`
      );
      say(`JOBNAME = ${job}`, 'Coding ended successfully.');
      await readEcu(false);
      await wkfpMessage(win, 'info', 'Coding ended successfully.', ['OK']);
    } catch (e) {
      log(`${job} FAILED ${state.mod.sgbd}: ${e.message || e}`);
      say(`JOBNAME = ${job}`, `Coding faulty: ${e.message || e}`);
      await ncsError(
        `Error in CABD!\n\nCOAPI-2060: coding faulty\n${state.mod.sgbd}: ${e.message || e}`
      );
    } finally {
      state.busy = false;
      setStatus('Ready');
      paint();
    }
  }

  /**
   * SG_CODIEREN: code the module with FSW_PSW.MAN.
   * @returns {Promise<void>}
   */
  async function codeEcu() {
    if (!state.read) {
      await ncsError('Read the control unit first (Read ECU).');
      return;
    }
    const man = ncsFiles().man;
    if (!man.trim()) {
      await ncsError(
        'FSW_PSW.MAN is empty.\n' +
          'Copy FSW_PSW.TRC to FSW_PSW.MAN (File > Edit FSW_PSW.MAN), ' +
          'change a parameter, then code.'
      );
      return;
    }
    const { edits, changes, unknown, same } = ncsManEdits(
      state.read.fns,
      state.read.image,
      man
    );
    if (unknown.length) log(`MAN warnings: ${unknown.join('; ')}`);
    if (!edits.length) {
      await ncsError(
        'Nothing in FSW_PSW.MAN differs from the control unit.\n\n' +
          ([...same, ...unknown].join('\n') || 'Nothing to code.')
      );
      return;
    }

    // Confirm before any EEPROM write.
    const rows = changes
      .map((c) => `${c.fsw}:  ${c.from}  →  ${c.to}`)
      .join('\n');
    const ok = await wkfpMessageConfirm(
      `SG_CODIEREN will write ${edits.length} change${edits.length === 1 ? '' : 's'} to ` +
        `${state.mod.sgbd}:\n\n${rows}\n\n` +
        'The current coding is backed up first, and read back to verify.'
    );
    if (ok !== 'Code') return;
    if (!(await settleScript())) return;

    state.busy = true;
    setStatus('Coding...');
    say('JOBNAME = SG_CODIEREN', 'Coding...');
    try {
      const built = {
        ...state.mod,
        sgbd: state.mod.sgbd,
        fns: state.read.fns,
        chassisId: state.chassis,
        source: state.read.source,
        vin: state.fg || undefined,
        fa: state.fa || undefined,
      };
      // empty state map: NCS keeps no staged flags
      const res = await treeWriteModule(
        built,
        edits,
        new Map(),
        (stage) => setStatus(stage),
        { needBackup: true }
      );
      if (res.ok) {
        log(
          `CODED ${state.mod.sgbd}: ${changes.map((c) => `${c.fsw}=${c.to}`).join(', ')}`
        );
        say(
          'JOBNAME = SG_CODIEREN',
          'Coding active',
          'Coding ended successfully.'
        );
        await readEcu(false);
        await wkfpMessage(win, 'info', 'Coding ended successfully.', ['OK']);
      } else {
        log(`CODE FAILED ${state.mod.sgbd}: ${res.err}`);
        say('JOBNAME = SG_CODIEREN', `Coding faulty: ${res.err}`);
        await ncsError(
          `Error in CABD!\n\nCOAPI-2060: coding faulty\n${state.mod.sgbd}: ${res.err}`
        );
      }
    } catch (e) {
      await ncsError(`Coding failed: ${e.message || e}`);
    } finally {
      state.busy = false;
      setStatus('Ready');
      paint();
    }
  }

  async function processCar() {
    await ncsError(
      'Process car (code every control unit from the vehicle order) is not ' +
        'offered here.\nPick one control unit with Process ECU.'
    );
  }

  /** A two-button confirm with the error icon, Code / Cancel. */
  function wkfpMessageConfirm(text) {
    return wkfpDialog(win, {
      title: 'Info',
      cls: 'wkfp-msg',
      body:
        `<div class="wkfp-msg-row"><span class="wkfp-icon wkfp-icon-question">?</span>` +
        `<div class="wkfp-msg-text" style="white-space:pre-wrap">${esc(text)}</div></div>`,
      buttons: ['Code', 'Cancel'],
    });
  }

  // ---- files ----
  async function showTrc() {
    const { button, text } = await textDialog(
      'FSW_PSW.TRC',
      ncsFiles().trc,
      ['Copy to FSW_PSW.MAN', 'Trace editor', 'Download', 'Close'],
      true
    );
    if (button === 'Trace editor' && typeof ctx.traceEditor === 'function') {
      await ctx.traceEditor();
    } else if (button === 'Copy to FSW_PSW.MAN') {
      const f = ncsFiles();
      f.man = f.trc;
      const stored = ncsSaveFiles(f);
      say(
        'FSW_PSW.TRC copied to FSW_PSW.MAN. Edit it (File > Edit FSW_PSW.MAN), then code.',
        ...(stored ? [] : [NCS_NOT_STORED])
      );
    } else if (button === 'Download') {
      ncsDownload('FSW_PSW.TRC', text);
    }
  }

  async function editMan() {
    const { button, text } = await textDialog('FSW_PSW.MAN', ncsFiles().man, [
      'Save',
      'Download',
      'Cancel',
    ]);
    if (button === 'Save') {
      const f = ncsFiles();
      f.man = text;
      say(
        ncsSaveFiles(f)
          ? 'FSW_PSW.MAN saved. Code the control unit (Execute job, SG_CODIEREN).'
          : `FSW_PSW.MAN was not saved. ${NCS_NOT_STORED}`
      );
    } else if (button === 'Download') {
      ncsDownload('FSW_PSW.MAN', text);
    }
  }

  function importMan() {
    const picker = ctx.$('ncs-file');
    picker.accept = '.man,.txt';
    picker.onchange = async () => {
      const file = (picker.files || [])[0];
      picker.value = '';
      if (!file) return;
      const text = await file.text();
      const f = ncsFiles();
      f.man = text;
      const stored = ncsSaveFiles(f);
      say(
        `FSW_PSW.MAN imported from ${file.name}.`,
        ...(stored ? [] : [NCS_NOT_STORED])
      );
    };
    picker.click();
  }

  async function showLog() {
    await textDialog('ERROR.LOG', ncsFiles().log.join('\n'), ['Close'], true);
  }
  async function showNetto() {
    await textDialog(
      'NETTODAT.TRC',
      ncsFiles().netto || '(no coding data read yet)',
      ['Close'],
      true
    );
  }
  /** CABD-Parameter: the coding description the read resolved to. */
  async function showCabdPar() {
    const r = state.read;
    if (!r) {
      await ncsError('Read a control unit first (Read ECU).');
      return;
    }
    const src = r.source || {};
    const variants = (r.fns && r.fns.codingVariants) || [];
    const lines = [
      `SGBD-name       : ${String(src.sgbd || state.mod.sgbd).toUpperCase()}`,
      `CABD-name       : ${(src.script || '').toUpperCase() || '(none)'}`,
      `Coding file     : ${String(src.file || (state.mod.files && state.mod.files[0]) || state.mod.umrsg).toUpperCase()}.${r.cbd || (variants.length === 1 ? variants[0] : 'C??')}`,
      `Coding index    : ${r.ci == null ? '(none)' : r.ci}`,
      `Variants        : ${variants.join(', ') || '(unresolved)'}`,
      `Functions read  : ${(r.fns || []).length}`,
    ];
    await textDialog('CABD-Parameter', lines.join('\r\n'), ['Close'], true);
  }
  /** Systemdata: the coding key and VIN the coding script holds. */
  async function showSystemdata() {
    const rows = [];
    if (state.fg) rows.push(`FAHRGESTELL_NR  : ${state.fg}`);
    if (state.zcs) {
      rows.push(`GM_SCHLUESSEL   : ${state.zcs.gm || ''}`);
      rows.push(`SA_SCHLUESSEL   : ${state.zcs.sa || ''}`);
      rows.push(`VN_SCHLUESSEL   : ${state.zcs.vn || ''}`);
    }
    if (state.fa) rows.push(`FA              : ${state.fa}`);
    await textDialog(
      'Systemdata',
      rows.length ? rows.join('\r\n') : '(no key read — VIN/ZCS/FA first)',
      ['Close'],
      true
    );
  }
  function about() {
    return wkfpMessage(
      win,
      'info',
      'BMWeb Coding\n\nExpert-mode coding over BMWeb’s coding engine, ' +
        'in NCS Expert’s way. It reads a control unit and codes it from ' +
        'FSW_PSW.MAN, backing up and verifying every write.',
      ['OK'],
      'About BMWeb Coding'
    );
  }

  // ---- profile ----
  async function editProfile() {
    const p = ncsProfile();
    const body = document.createElement('div');
    body.className = 'ncs-profile';
    body.innerHTML =
      `<label>Profile<select class="wkfp-input ncs-pid">${Object.entries(
        NCS_PROFILES
      )
        .map(
          ([id, name]) =>
            `<option value="${id}"${id === p.id ? ' selected' : ''}>${esc(name)}</option>`
        )
        .join('')}</select></label>` +
      '<fieldset class="ncs-fieldset"><legend>Read FSW/PSW</legend>' +
      radio('fsw', 'inactive', 'FSW/PSW-Treatment inactive', p.fswPsw) +
      radio('fsw', 'cvt', 'from CVT', p.fswPsw) +
      radio('fsw', 'file', 'From file', p.fswPsw) +
      '</fieldset>' +
      '<fieldset class="ncs-fieldset"><legend>Function buttons</legend>' +
      check('keyEnter', 'Enter Vin/ZCS', p.keyEnter) +
      check('keyEcu', 'Read Vin/ZCS from car', p.keyEcu) +
      check('keyFile', 'Read VIN/ZCS from file', p.keyFile) +
      check('keyChassis', 'Choose chassis', p.keyChassis) +
      '</fieldset>';
    const b = await wkfpDialog(win, {
      title: 'Profile editor',
      body,
      buttons: ['OK', 'Cancel'],
      cls: 'ncs-profiledlg',
    });
    if (b !== 'OK') return;
    const g = (c) => body.querySelector(c);
    p.id = g('.ncs-pid').value;
    p.fswPsw =
      (body.querySelector('input[name="fsw"]:checked') || {}).value || p.fswPsw;
    for (const k of ['keyEnter', 'keyEcu', 'keyFile', 'keyChassis'])
      p[k] = g(`.ncs-${k}`).checked;
    ncsSaveProfile(p);
    Object.assign(profile, p);
    paint();

    function radio(name, value, label, cur) {
      return `<label class="ncs-radio"><input type="radio" name="${name}" value="${value}"${
        cur === value ? ' checked' : ''
      }> ${esc(label)}</label>`;
    }
    function check(key, label, on) {
      return `<label class="ncs-check"><input type="checkbox" class="ncs-${key}"${
        on ? ' checked' : ''
      }> ${esc(label)}</label>`;
    }
  }

  // ---- vehicle order ----
  /**
   * The car's equipment ids, from the vehicle order or else the coding key.
   * @returns {{ids: number[]|null, source: string|null, errors: string[]}}
   */
  function orderEquipment() {
    return CodingSelect.carEquipment(state.chassis, {
      fa: state.fa || null,
      zcs: state.zcs || null,
    });
  }

  /**
   * Compare the read module with the coding its vehicle order gives. Writes
   * nothing; offers no copy where the factory tool would refuse.
   */
  async function compareOrder() {
    if (!state.read) {
      await ncsError('Read the control unit first (Read ECU).');
      return;
    }
    if (typeof loadTables === 'function') await loadTables();
    if (typeof loadCvt === 'function') await loadCvt();
    const eq = orderEquipment();
    if (!eq.ids) {
      await ncsError(
        'The car is not known: read or enter its Vin/ZCS/FA first (VIN/ZCS/FA).'
      );
      return;
    }
    const refusals = eq.errors.slice();
    let equipment = eq.ids;
    const sgvt = CodingSelect.sgvtRow(
      state.chassis,
      state.mod.umrsg,
      state.read.cbd,
      equipment
    );
    if (sgvt.found && !sgvt.holds)
      refusals.push(
        `the coding file ${state.mod.umrsg} ${state.read.cbd} does not fit this ${eq.source} (version table SGVT)`
      );
    equipment = [...new Set([...equipment, ...sgvt.add])].sort((x, y) => x - y);
    const t = CodingCvt.targets(state.chassis, equipment);
    if (!t) {
      await ncsError(
        `The ${state.chassis} has no coding table (CVT): its modules are not coded from the order here.`
      );
      return;
    }
    refusals.push(...t.errors);
    const { fns, image } = state.read;
    const order = CodingCvt.man(fns, t);
    refusals.push(...order.refused);
    const { changes, unknown } = ncsManEdits(fns, image, order.text);
    const out = [
      `${state.mod.umrsg || state.mod.sgbd} against its vehicle order (${eq.source})`,
      '',
    ];
    if (refusals.length)
      out.push(
        'NCS Expert would refuse to code this module from this order:',
        ...refusals.map((r) => `  ${r}`),
        ''
      );
    out.push(
      changes.length
        ? `${changes.length} function${changes.length === 1 ? '' : 's'} differ:`
        : 'The module is coded as its order says.',
      ...changes.map((c) => `  ${c.fsw}:  ${c.from}  ->  ${c.to}`)
    );
    if (order.personal.length)
      out.push(
        '',
        `Personal (Key Memory), left as they are: ${order.personal.join(', ')}`
      );
    if (order.single.length)
      out.push(
        '',
        `Not decided by the order, coded with their only value: ${order.single.join(', ')}`
      );
    if (unknown.length) out.push('', ...unknown);
    log(
      `ORDER ${state.mod.sgbd} (${eq.source}): ${changes.length} differ, ` +
        `${order.personal.length} personal, ${order.unknown.length} undecided, ` +
        `${refusals.length} refusal${refusals.length === 1 ? '' : 's'}`
    );
    const { button } = await textDialog(
      'Compare with vehicle order',
      out.join('\r\n'),
      changes.length && !refusals.length
        ? ['Copy to FSW_PSW.MAN', 'Close']
        : ['Close'],
      true
    );
    if (button !== 'Copy to FSW_PSW.MAN') return;
    const f = ncsFiles();
    f.man = changes.map((c) => `${c.fsw}\r\n\t${c.to}`).join('\r\n') + '\r\n';
    const stored = ncsSaveFiles(f);
    say(
      `FSW_PSW.MAN holds the ${changes.length} change${changes.length === 1 ? '' : 's'} to the order.`,
      'Check it (File > Edit FSW_PSW.MAN), then code (Execute job, SG_CODIEREN).',
      ...(stored ? [] : [NCS_NOT_STORED])
    );
  }

  return {
    ...base,
    chooseEcu,
    changeJob,
    basicFunctions,
    readEcu,
    executeJob,
    codeEcu,
    processCar,
    compareOrder,
    showTrc,
    editMan,
    importMan,
    showLog,
    showNetto,
    showCabdPar,
    showSystemdata,
    about,
    editProfile,
  };
}
