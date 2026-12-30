/**
 * @file WebKFP's MS45 writes through the fast flasher. With the Developer
 * switch on, WinKFP's programming-mode jobs and its erase and blocks are
 * kept back; the program or calibration they carry is written in one
 * session of the fast flasher started in the DME's RAM, and WinKFP's checks
 * that follow go to the DME as usual. The write starts at the erase, from
 * the flash file WinKFP opened, while WinKFP still hands over its blocks.
 *
 * - The DME is marked valid only once WinKFP's blocks equal what was written.
 * - Only MS45 hardware (0044560, 0044570) ever gets the one-click chain.
 * - A program goes out as external program and MPC together.
 * - Before anything reaches the DME, the kept jobs can still be sent the stock way.
 */
/* exported WinkfpMs45Fast */

/** WinKFP's programming SGBD for MS45.0 and MS45.1. */
const WKFP45_SGBD = '10mds45';
/** MS45 hardware numbers the one-click is made for. */
const WKFP45_HW = /\b00445[67]0\b/;
/** Top address byte of a block: external flash, or the MPC's internal flash. */
const WKFP45_EXT = 0x02;
const WKFP45_MPC = 0x00;
const WKFP45_EXT_SIZE = 0x100000;
const WKFP45_MPC_SIZE = 0x70000;
const WKFP45_CAL_START = 0x40000;
const WKFP45_CAL_LENGTH = 0x1d000;
/** Jobs that put the DME into programming mode or set the line for it. */
const WKFP45_MODE_JOBS =
  /^(DIAGNOSE_MODE|SET_PARAMETER|ACCESS_TIMING_PARAMETER)$/;
/** The flasher in RAM must answer within this long after the chain fires. */
const WKFP45_PICKUP_MS = 20000;
/** The DME restarts on its program this long after the flasher's reset. */
const WKFP45_RESTART_MS = 2500;
/** First flasher version that writes several external chunks ahead. */
const WKFP45_PIPELINE_VERSION = 25;
/** The flasher writes the external program and the calibration while it erases. */
const WKFP45_BACKGROUND_ERASE_VERSION = 23;

/** One MS45 write that WebKFP takes over, from the first mode job to the push. */
class WinkfpMs45Fast {
  /**
   * @param {object} kfp - the running WebKFP (sendJob, release, main)
   */
  constructor(kfp) {
    this.kfp = kfp;
    /** jobs kept back, in order, to be sent the stock way if the fast write cannot run */
    this.kept = [];
    /** 'mode' while mode jobs are kept, 'collect' after the erase */
    this.phase = 'mode';
    this.area = null;
    this.ext = null;
    this.mpc = null;
    /** blocks since the last write-address job, as the DME numbers them */
    this.count = 0;
    this.blocks = 0;
    /** images from WinKFP's flash file, when the write runs ahead of its blocks */
    this.ahead = null;
    /** settles when WinKFP's blocks are compared with the file's */
    this.checked = null;
  }

  /** Whether this job starts a takeover. */
  static starts(ecu, job, text) {
    return (
      String(ecu).toLowerCase() === WKFP45_SGBD &&
      WKFP45_MODE_JOBS.test(String(job).toUpperCase()) &&
      (!/^DIAGNOSE_MODE$/i.test(job) || /ECUPM/i.test(text)) &&
      winkfpFastWanted() &&
      !winkfpMs45WhyNot()
    );
  }

  /**
   * One of WinKFP's jobs while the takeover runs.
   * @returns {Promise<?{sets: object[]}>} The answer, or null to send the job.
   */
  async job(ecu, job, arg, text) {
    const J = String(job).toUpperCase();
    const bytes = arg instanceof Uint8Array ? arg : null;
    const ok = (status) => ({ sets: [{ JOB_STATUS: 'OKAY', ...status }] });
    if (String(ecu).toLowerCase() !== WKFP45_SGBD) return null;
    if (this.phase === 'mode') {
      if (WKFP45_MODE_JOBS.test(J)) {
        this.kept.push({ ecu, job, arg });
        return ok();
      }
      if (J !== 'FLASH_LOESCHEN') return null;
      const why = await this.whyStock(ecu, bytes);
      if (why) {
        winkfpFastNote(`stock write: ${why}`);
        await this.sendKept();
        this.kfp.ms45 = null;
        return null;
      }
      this.kept.push({ ecu, job, arg });
      this.phase = 'collect';
      this.area = winkfpMs45Area(winkfpLe32(bytes, WINKFP_BLOCK_ADDR));
      this.ext = new Uint8Array(WKFP45_EXT_SIZE).fill(0xff);
      this.mpc = new Uint8Array(WKFP45_MPC_SIZE).fill(0xff);
      this.ahead = this.fromFile(winkfpLe32(bytes, WINKFP_BLOCK_ADDR));
      if (this.ahead) {
        this.checked = new Promise((pass, fail) => {
          this.pass = pass;
          this.fail = fail;
        });
        this.checked.catch(() => {});
        // settles as {result} or {error}; read when WinKFP's blocks are in
        this.writing = this.write(this.ahead).then(
          (result) => ({ result }),
          (error) => ({ error })
        );
      } else winkfpFastNote(`collecting the ${this.area} for the fast flasher`);
      return ok({ FLASH_LOESCHEN_STATUS: 1 });
    }
    // collecting: keep everything until the writes are over
    if (WKFP45_MODE_JOBS.test(J) && !/^DIAGNOSE_MODE$/.test(J)) {
      this.kept.push({ ecu, job, arg });
      return ok();
    }
    if (J === 'FLASH_SCHREIBEN_ADRESSE') {
      this.kept.push({ ecu, job, arg });
      this.count = 0;
      return ok();
    }
    if (J === 'FLASH_SCHREIBEN' && bytes) {
      this.kept.push({ ecu, job, arg });
      this.block(bytes);
      this.count = (this.count + 1) & 0xffff;
      return ok({
        FLASH_SCHREIBEN_STATUS: 1,
        FLASH_SCHREIBEN_ANZAHL: this.count,
      });
    }
    if (J === 'FLASH_SCHREIBEN_ENDE') {
      this.kept.push({ ecu, job, arg });
      return ok();
    }
    // the first other job ends the writes; then WinKFP carries on with the DME
    this.kfp.ms45 = null;
    const last = this.kept[this.kept.length - 1];
    const whole =
      last && String(last.job).toUpperCase() === 'FLASH_SCHREIBEN_ENDE';
    let did;
    if (this.ahead) {
      const same =
        winkfpMs45Same(this.ext, this.ahead.ext) &&
        winkfpMs45Same(this.mpc, this.ahead.mpc);
      if (whole && same) this.pass();
      else
        this.fail(
          new Error(
            whole
              ? "WinKFP's blocks differ from its flash file; the DME was not marked valid"
              : `WinKFP's writes stopped before the end (${J} came in between); the DME was not marked valid`
          )
        );
      const { result, error } = await this.writing;
      if (error) throw error;
      did = result;
    } else {
      if (!whole)
        throw new Error(
          `IFH-0018: fast flasher: WinKFP's writes stopped before the end (${J} came in between); nothing was written`
        );
      did = await this.write({ ext: this.ext, mpc: this.mpc });
    }
    if (did === 'stock') await this.sendKept();
    else await this.handBack();
    return null;
  }

  /**
   * @private The images of the flash file WinKFP opened for this erase, or null.
   * @param {number} addr - the erase job's first block address
   * @returns {?{ext: Uint8Array, mpc: Uint8Array}}
   */
  fromFile(addr) {
    if (typeof kfpDaten === 'undefined') return null;
    const files = this.kfp.host && this.kfp.host.files;
    for (const path of [...(this.kfp.flashFiles || [])].reverse()) {
      const data = files && files.readFile(path);
      if (!data) continue;
      try {
        const file = kfpDaten.parseFile(new TextDecoder('latin1').decode(data));
        if (file.records[0].address !== addr) continue;
        const img = {
          ext: new Uint8Array(WKFP45_EXT_SIZE).fill(0xff),
          mpc: new Uint8Array(WKFP45_MPC_SIZE).fill(0xff),
        };
        if (file.records.every((r) => winkfpMs45Place(img, r.address, r.bytes)))
          return img;
      } catch {
        // not a file this can read: WinKFP's blocks are collected instead
      }
    }
    return null;
  }

  /** @private Copies one of WinKFP's blocks into the images. */
  block(bytes) {
    const n = bytes[WINKFP_BLOCK_COUNT] | (bytes[WINKFP_BLOCK_COUNT + 1] << 8);
    if (WINKFP_BLOCK_DATA + n > bytes.length)
      throw new Error(`IFH-0018: a block says ${n} bytes but carries fewer`);
    const addr = winkfpLe32(bytes, WINKFP_BLOCK_ADDR);
    const data = bytes.subarray(WINKFP_BLOCK_DATA, WINKFP_BLOCK_DATA + n);
    if (!winkfpMs45Place(this, addr, data))
      throw new Error(
        `IFH-0018: a block at 0x${addr.toString(16)} is outside the DME's flash`
      );
    this.blocks++;
    // the write is already running and shows its own progress
    if (this.ahead) return;
    const main = this.kfp.main();
    const pct = main && /\((\d+)%\)/.exec(main.text || '');
    winkfpStatusText(
      `Fast flasher: collecting the ${this.area}${pct ? ` ${pct[1]}%` : ''}`
    );
  }

  /**
   * @private Why this erase stays on the stock route, or null.
   * @param {string} ecu
   * @param {?Uint8Array} erase
   */
  async whyStock(ecu, erase) {
    if (!erase || erase.length < WINKFP_BLOCK_DATA)
      return 'the erase carried no address';
    const addr = winkfpLe32(erase, WINKFP_BLOCK_ADDR);
    if (!winkfpMs45Area(addr))
      return `0x${addr.toString(16)} is not the program or the calibration`;
    const hw = await this.hardware(ecu);
    if (!hw) return 'the DME did not report MS45 hardware (0044560 or 0044570)';
    this.hw = hw;
    return null;
  }

  /** @private The DME's MS45 hardware number, or null. */
  async hardware(ecu) {
    try {
      const r = await this.kfp.sendJob(ecu, 'HARDWARE_REFERENZ_LESEN', '');
      const m = WKFP45_HW.exec(JSON.stringify(r && r.sets));
      return m ? m[0] : null;
    } catch {
      return null;
    }
  }

  /** @private Sends the kept jobs to the DME, in order. */
  async sendKept() {
    const kept = this.kept;
    this.kept = [];
    await this.kfp.hold();
    for (const k of kept) await this.kfp.sendJob(k.ecu, k.job, k.arg);
  }

  /**
   * @private The signed images for the area, or a reason they cannot go.
   * @param {{ext: Uint8Array, mpc: Uint8Array}} src
   */
  images(src) {
    const C = ms45Checksums;
    if (this.area === 'calibration') {
      const cal = src.ext.slice(
        WKFP45_CAL_START,
        WKFP45_CAL_START + WKFP45_CAL_LENGTH
      );
      const bad = C.parameterProblem(cal);
      if (bad) return { bad };
      return { cal: C.signParameters(C.correctParameterChecksums(cal)) };
    }
    const bad = C.programProblem(src.ext, src.mpc);
    if (bad) return { bad };
    return {
      chip: C.signProgram(C.correctProgramChecksums(src.ext, src.mpc), src.mpc),
    };
  }

  /**
   * @private Writes the images through the fast flasher.
   * @param {{ext: Uint8Array, mpc: Uint8Array}} src
   * @returns {Promise<'written'|'stock'>} 'stock': nothing was written, the stock write is due
   */
  async write(src) {
    winkfpStatusText(null);
    const img = this.images(src);
    if (img.bad) {
      winkfpFastNote(
        `stock write: the ${this.area} would not pass: ${img.bad}`
      );
      return 'stock';
    }
    this.kfp.release();
    const body = triggerWire.triggerBodyFromBlob(fastFlasherBlob);
    winkfpFastNote('starting the fast flasher in the DME');
    try {
      await oneClick.grantAndFire(ms45LiveTuneSender({}), body, {
        // the steps go to the console; the status line only says it is getting ready
        stage: (step) => {
          if (!/^Stopping the DME program/.test(step))
            console.info(
              `WebKFP fast flasher: ${step.replace(/^(Staging the fast flasher) \(\d+ chunks?\)$/, '$1')}`
            );
          winkfpStatusText('Fast flasher: preparing...');
        },
        partNo: this.hw,
        note: () => {},
        progress: () => {},
      });
    } catch (e) {
      // nothing was written: the stock write takes over
      winkfpFastNote(
        `stock write: the fast flasher did not start: ${e.message}`
      );
      return 'stock';
    }
    webDropSession(MS45_SGBD);
    const claim = await webClaimBus('WebKFP');
    const link = fastFlashWire.webLink(webBus, { onStep: winkfpFastNote });
    try {
      await link.upload(triggerWire.triggerUploadFrame(body), {
        within: WKFP45_PICKUP_MS,
      });
      const client = new fastFlashWire.Client(link, {});
      const v = fastFlasher.VERSION;
      client.bodyVersion = v;
      if (v >= fastFlashWire.READ_WIDE_VERSION)
        client.readMax = fastFlashWire.READ_MAX_WIDE;
      if (v >= fastFlashWire.V26) {
        client.readBlank = true;
        client.pipelineExt = winkfpMs45Wanted('bmweb-fast-pipeline');
      }
      const rate = fastFlashWire.fasterLineAllowed(this.hw)
        ? await fastFlashWire.fasterLine(
            client,
            link,
            winkfpFastNote,
            fastFlashWire.FAST_LINES[0][0]
          )
        : fastFlashWire.BAUD;
      winkfpFastNote(`line at ${rate} baud`);
      const cb = {
        stage: winkfpFastNote,
        note: winkfpFastNote,
        // no valid marks before WinKFP's blocks are compared
        beforeMarks: () => this.checked,
        progress: (pct) => {
          winkfpStatusText(
            `Fast flasher: writing the ${this.area} ${Math.floor(pct)}%`
          );
          winkfpProgressBar(pct);
        },
      };
      if (img.cal) await fastFlashWire.pushCal(client, img.cal, cb);
      else
        await fastFlashWire.pushProgram(client, img.chip, cb, {
          mpc: src.mpc,
          pagesets: true,
          backgroundErase: v >= WKFP45_BACKGROUND_ERASE_VERSION,
          pipeline:
            v >= WKFP45_PIPELINE_VERSION &&
            winkfpMs45Wanted('bmweb-fast-pipeline'),
          interleave:
            v >= fastFlashWire.INTERLEAVE_VERSION &&
            winkfpMs45Wanted('bmweb-fast-interleave'),
        });
      winkfpFastNote(`${this.area} written`);
    } catch (e) {
      winkfpFastNote(`the write failed: ${e.message}`);
      throw new Error(
        `IFH-0018: fast flasher: ${e.message}. The DME waits in the fast flasher: run the update again.`,
        { cause: e }
      );
    } finally {
      await link.leave().catch(() => {});
      claim.release();
      winkfpStatusText(null);
      winkfpProgressBar(null);
    }
    this.restarted = Date.now();
    return 'written';
  }

  /** @private After the write: the DME logged in and in its loader, for WinKFP's own steps. */
  async handBack() {
    const wait = this.restarted + WKFP45_RESTART_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    // the restart dropped WinKFP's login; its checks need programming mode
    if (!(await ms45Login(winkfpFastNote)))
      throw new Error(
        `IFH-0018: fast flasher: the ${this.area} is written, but the DME refused the login after its restart`
      );
    // WinKFP's record write needs the DME in its loader, as after a stock write
    await this.stopProgram();
    webDropSession(MS45_SGBD);
    winkfpStatusText(null);
  }

  /** @private Stops the DME program so its loader runs; the refused erase erases nothing. */
  async stopProgram() {
    const send = ms45LiveTuneSender({});
    const T = triggerWire.TRIGGER;
    let r = await send([0x10, 0x85, 0x01]);
    if (r && r[0] === 0x50)
      r = await send([
        0x31,
        0x02,
        ...triggerWire.triggerRegion(T.ENABLE_AT, T.ENABLE_LEN),
      ]);
    if (!r || r[0] !== 0x7f || r[1] !== 0x31 || r[2] !== 0x22)
      throw new Error(
        `IFH-0018: fast flasher: the ${this.area} is written, but the DME did not hand over to its loader for the programming record`
      );
    winkfpFastNote('the DME runs its loader for the programming record');
  }
}

/**
 * The area an erase starts, from its first block's address, or null.
 * @param {number} addr
 */
function winkfpMs45Area(addr) {
  if (addr < WKFP45_MPC_SIZE || (addr >= 0x02060000 && addr < 0x02100000))
    return 'program';
  if (addr >= 0x02040000 && addr < 0x02040000 + WKFP45_CAL_LENGTH)
    return 'calibration';
  return null;
}

/**
 * Copies bytes at a flash job address into the external or the MPC image.
 * @param {{ext: Uint8Array, mpc: Uint8Array}} img
 * @param {number} addr
 * @param {Uint8Array} bytes
 * @returns {boolean} false when the address is outside the DME's flash
 */
function winkfpMs45Place(img, addr, bytes) {
  const at = addr & 0xffffff;
  const into =
    addr >>> 24 === WKFP45_EXT
      ? img.ext
      : addr >>> 24 === WKFP45_MPC
        ? img.mpc
        : null;
  if (!into || at + bytes.length > into.length) return false;
  into.set(bytes, at);
  return true;
}

/** Whether two images hold the same bytes. */
function winkfpMs45Same(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Whether a fast flasher option the Flashing screen keeps is on (on unless set to '0'). */
function winkfpMs45Wanted(key) {
  try {
    return localStorage.getItem(key) !== '0';
  } catch {
    return true;
  }
}

/** Why MS45 writes stay on the stock route in this build or on this cable, or null. */
function winkfpMs45WhyNot() {
  if (
    typeof ms45Checksums === 'undefined' ||
    typeof oneClick === 'undefined' ||
    typeof triggerWire === 'undefined' ||
    typeof fastFlasherBlob === 'undefined' ||
    typeof fastFlashWire === 'undefined' ||
    typeof fastFlasher === 'undefined' ||
    typeof ms45LiveTuneSender === 'undefined' ||
    typeof ms45Login === 'undefined'
  )
    return 'the MS45 fast flasher is not in this build';
  const device = webBus && webBus.port && webBus.port.device;
  if (device !== 'ms45-emu')
    return 'fast writes run on the MS45 emulator only, until proven on a car';
  return null;
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { WinkfpMs45Fast };
