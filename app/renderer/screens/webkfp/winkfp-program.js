/**
 * @file Runs the original WinKFP 5.3.1 program in the WebKFP screen, on the
 * x86 engine and Windows layer, with EDIABAS over the app's job runner.
 * - The program pack and its install pack (C:\EC-APPS\NFS, with every
 *   family's small files) come from data/winkfp or the data mirrors.
 * - A family's program and data files are fetched when the program opens
 *   one: from data/winkfp/sp-daten, the build's SP-Daten packs, or the
 *   bmw-files mirrors.
 * - Its code runs translated to WebAssembly; ?aot=0 in the address runs it
 *   on the interpreter.
 */

/* exported winkfpProgram, showWinKfp, winkfpProgressBar */

/** The program pack's path under the data root. */
const WINKFP_PROGRAM_REL = 'winkfp/program-5.3.1.bin.gz';
/**
 * The install pack (tools/export/winkfp_install_pack.py): nfs-manifest.json,
 * develop.json (for each PABD, the families that use it), nfs/<path> and
 * sp-daten/<family path> for each family's small files.
 */
const WINKFP_INSTALL_REL = 'winkfp/install-5.3.1.zip';
/** The install's folder on the program's disk. */
const WINKFP_NFS = { root: 'C:\\EC-APPS\\NFS' };
/** A local copy of the SP-Daten, as a checkout has it. */
const WINKFP_SPD_LOCAL = 'data/winkfp/sp-daten/';
/** How long after an export's last file its zip is made. */
const WINKFP_EXPORT_SETTLE_MS = 1500;
/** Browser storage for family files from the mirrors (shared with BMWeb's WebKFP). */
const WINKFP_SPD_CACHE = 'bmweb-webkfp-spdaten-v1';
/** Routines of the 5.3.1 program run natively. */
const WINKFP_FAST = {
  /** strncpy's zero padding: ecx dwords at edi */
  padStart: 0x5c6bb7,
  padEnd: 0x5c6bc3,
  /** cdecl (bytes, count): every byte XORed together, run per byte of a family file */
  xorBytes: 0x46c460,
  /** a family file's reader: one comma field, at most 20 characters */
  fieldLoop: 0x474a98,
  fieldEnd: 0x474aad,
  /** the next string of a buffer: its length, then its copy */
  lengthLoop: 0x46ca20,
  lengthEnd: 0x46ca27,
  copyLoop: 0x46ca60,
  copyEnd: 0x46ca70,
  /** string compare: 0 when equal, -1 otherwise */
  compareLoop: 0x474e98,
  compareSame: 0x474ea9,
  compareDiffer: 0x474ea5,
  /** the program's call of the C runtime's fgetc, and where it returns */
  getcCall: 0x4678f9,
  getcReturn: 0x4678fe,
  getc: 0x5c8232,
  /** MFC's module state, and the settings save its main window runs on close */
  moduleState: 0x4c2d5a,
  saveSettings: 0x43b0d0,
};

/**
 * The family table class (KFCONF): its constructor, "next row" routine (this,
 * row buffer), the point in it right after a row is read, its close routine,
 * and the table layer's status the program checks after each read.
 */
const WINKFP_KF = {
  construct: 0x46cb50,
  nextRow: 0x46ce50,
  rowRead: 0x46ce74,
  close: 0x46cd20,
  handle: 0x128,
  /** the table object's file path */
  path: 4,
  pathMax: 260,
  rowBytes: 4 * 0x22,
  status: 0x6e160c,
  statusBytes: 8,
};

/**
 * C runtime routines of the 5.3.1 program run natively in their common case
 * (else the program's own code runs): address and the bytes that start it.
 */
const WINKFP_CRT = {
  fread: [0x5c8af2, '8bff558becff7514ff7510ff750c6aff'],
  fgets: [0x5c7bf1, '6a1468282e6500e8c36b00008b5d088b'],
  memmove: [0x5ca740, '558bec57568b750c8b4d108b7d088bc1'],
  memcpy_s: [0x5c592c, '8bff558bec568b751485f6750433c0eb'],
  stricmp: [0x5d4bbc, '8bff558bec33c03905303b8900752739'],
  strnlen: [0x5c5d8e, '8bff558bec33c039450c760f8b4d0880'],
  getptd: [0x5d1465, '8bff5657ff1510e55f00ff35f4856600'],
  sscanf: [0x5c8587, '8bff558bec568b75088d4510506a00ff'],
};
/** TLS indexes of the runtime's thread data and of its (encoded) slot reader. */
const WINKFP_PTD = { index: 0x6685f4, getter: 0x6685f8 };
/** The runtime's locale is in use when this is not zero (_stricmp). */
const WINKFP_LOCALE_SET = 0x893b30;
/**
 * The program's texts as BMWeb shows them.
 * @param {string} s
 * @returns {string}
 */
const winkfpText = (s) =>
  s
    .replace(/WinKFP Tool 32 ?B(it)?/gi, 'WebKFP')
    .replace(/Winkfp - Winkfpt version/gi, 'WebKFP')
    // the program's name, but not in file names (WinKFPt.ctl, winkfpt.exe)
    .replace(/\bWinKFPT?\b(?![.\\\w])/gi, 'WebKFP');

/**
 * @typedef {object} WinKfpFamilySource
 * @property {(path: string) => Promise<Uint8Array>} get - a family file by
 *   its path under sp-daten/
 * @property {(path: string) => Uint8Array} getSync - the same, for a read
 *   that cannot wait (a loose copy or the mirrors; empty when none answers)
 */

/**
 * Where the family program and data files come from: a checkout's local
 * copy, else the build's SP-Daten packs (an offline build), else the
 * bmw-files mirrors, kept in the browser once fetched.
 * @param {Array} manifest - the install's file list
 * @returns {Promise<WinKfpFamilySource>}
 */
async function winkfpFamilySource(manifest) {
  const real = typeof webRealFetch === 'function' ? webRealFetch : fetch;
  const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
  const base = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  const at = (rel) => `${base}/${rel}`.replace(/([^:])\/\//g, '$1/');
  const answers = async (url) => {
    try {
      const r = await real(url, { method: 'HEAD' });
      return !!(r && r.ok);
    } catch {
      return false;
    }
  };
  const sample = manifest.find((e) => e[2]);
  const local =
    !!sample && (await answers(at(WINKFP_SPD_LOCAL + enc(sample[2]))));
  const packs =
    !local &&
    typeof wkfpSpdFetch === 'function' &&
    (await answers(at('data/sp-daten/index.json')));
  const mirrors =
    typeof HF_FILES_MIRRORS !== 'undefined'
      ? HF_FILES_MIRRORS.map((u) => `${u}sp-daten/`)
      : [];
  const syncUrls = (path) =>
    (local ? [at(WINKFP_SPD_LOCAL)] : mirrors).map((b) => b + enc(path));
  const getSync = (path) => {
    for (const url of syncUrls(path)) {
      const x = new XMLHttpRequest();
      x.open('GET', url, false);
      x.overrideMimeType('text/plain; charset=x-user-defined');
      try {
        x.send();
      } catch {
        continue;
      }
      if (x.status !== 200) continue;
      const t = x.responseText;
      const out = new Uint8Array(t.length);
      for (let i = 0; i < t.length; i++) out[i] = t.charCodeAt(i) & 0xff;
      return out;
    }
    return new Uint8Array(0);
  };
  const fromUrls = async (urls) => {
    for (const url of urls) {
      try {
        const r = await real(url);
        if (r && r.ok) return new Uint8Array(await r.arrayBuffer());
      } catch {
        /* next source */
      }
    }
    return null;
  };
  /** @param {string} path */
  const get = async (path) => {
    if (local) {
      const got = await fromUrls([at(WINKFP_SPD_LOCAL + enc(path))]);
      if (got) return got;
      throw new Error('not in the local SP-Daten');
    }
    // the packs read it whole and check it; a family left out of them is read online
    if (packs) return new Uint8Array(await wkfpSpdFetch(path));
    const key = mirrors[0] + path;
    let cache;
    try {
      cache = await caches.open(WINKFP_SPD_CACHE);
      const hit = await cache.match(key);
      if (hit) return new Uint8Array(await hit.arrayBuffer());
    } catch {
      cache = null;
    }
    const got = await fromUrls(mirrors.map((b) => b + enc(path)));
    if (!got) throw new Error('no mirror answered');
    if (cache) cache.put(key, new Response(got.slice())).catch(() => {});
    return got;
  };
  return { get, getSync };
}

/** Checks, 100 ms apart, the main window must keep still before it is shown. */
const WINKFP_SETTLE_CHECKS = 3;
/** Exchange limit for one job; a busy module is polled long (~3.5 min). */
const WINKFP_JOB_PASSES = 2048;
/** The cable is given back this long after the last programming job. */
const WINKFP_CLAIM_IDLE_MS = 30000;
/** Jobs of a programming session; the cable is held through them. */
const WINKFP_PROGRAMMING_JOB =
  /^(FLASH_|AIF_SCHREIBEN|AUTHENTISIERUNG_|STEUERGERAETE_RESET|SET_PARAMETER|ACCESS_TIMING_PARAMETER)/i;
/** Jobs that change the ECU; a flash counts as running from the first of them. */
const WINKFP_WRITE_JOB = /^(FLASH_LOESCHEN|FLASH_SCHREIBEN|AIF_SCHREIBEN)/i;
/**
 * File menu item, added here, that opens Winkfpt.ini for editing. It takes
 * the About command's number: the menu only enables commands the program
 * handles, and this one is caught before it gets there.
 */
const WINKFP_EDIT_INI = 57664;
/** Edit control style: the text cannot be changed (ES_READONLY). */
const WINKFP_ES_READONLY = 0x800;
/** Wait after an ini edit, for it to be stored, before WebKFP starts again. */
const WINKFP_RESTART_MS = 800;
/** The program's settings file. */
const WINKFP_INI = 'C:\\EC-APPS\\NFS\\BIN\\Winkfpt.ini';
/** File menu's Exit command; the new item goes before it. */
const WINKFP_EXIT = 57665;
/** Menu command that deletes the assembly line data; not offered. */
const WINKFP_DELETE_DATA = 32808;
/**
 * Developer menu: "Use fast flasher where applicable". It takes the delete
 * command's number, which the program enables and this page catches first.
 */
const WINKFP_DEV_FAST = WINKFP_DELETE_DATA;
/** Sent to the program as a menu opens. */
const WINKFP_INIT_MENU_POPUP = 0x117;
/** The setting the Developer menu's fast flasher item keeps. */
const WINKFP_FAST_SETTING = 'webkfpFastFlasher';
/** Whether writes go through a fast flasher where one applies. */
const winkfpFastWanted = () =>
  typeof Settings !== 'undefined' &&
  Settings.get(WINKFP_FAST_SETTING, false) === true;
/** MS43 data writes the fast flasher takes over: its programming SGBD and the calibration. */
const WINKFP_FAST_MS43 = { sgbd: '11mds43' };
/**
 * Flash areas the fast flasher writes, by chip address, with the end mark the
 * DME itself writes after a stock write. Program files address the chip 0x80000 up.
 */
const WINKFP_FAST_AREAS = [
  { name: 'program', start: 0x10000, len: 0x60000, mark: 0x6fff0 },
  { name: 'calibration', start: 0x70000, len: 0x10000, mark: 0x7fff0 },
];
const WINKFP_FAST_PROGRAM_OFFSET = 0x80000;
/** The flash's sectors above the boot block. */
const WINKFP_FAST_SECTOR = 0x10000;
/** Flash block buffer: byte count (16-bit LE), address (32-bit LE), then the data. */
const WINKFP_BLOCK_COUNT = 13;
const WINKFP_BLOCK_ADDR = 17;
const WINKFP_BLOCK_DATA = 21;
/** Line-rate jobs the MS43 script sends around its blocks. */
const WINKFP_FAST_BAUD_JOBS = /^(BAUDRATEN_UMSTELLUNG|SET_EDIC_BAUDRATE)$/;
/** Tries at opening the MS43's service mode before the stock write takes over. */
const WINKFP_MS43_ENTER_TRIES = 2;
/** The MS43 opens its unlock this long after a restart. */
const WINKFP_MS43_RESTART_MS = 10000;
/** Translated code is on unless ?aot=0 is in the address. */
const winkfpAotWanted = () =>
  typeof X86Aot === 'function' &&
  typeof WebAssembly === 'object' &&
  !(typeof location !== 'undefined' && /[?&]aot=0\b/.test(location.search));
/** EDIABAS's ECU folder, where the program looks for P-SGBDs. */
const WINKFP_ECU = 'C:\\EDIABAS\\ECU';
/** Browser storage for the ini files the user changed. */
const WINKFP_SETTINGS = 'bmweb-winkfp-ini-v1';
/** Settings the install ships with that WebKFP starts with changed. */
const WINKFP_INI_DEFAULTS = {
  // the fast programming rate, as BMWeb's own WebKFP uses
  'BIN/Winkfpt.ini': (t) =>
    winkfpIniClean(
      t.replace(/^SCHNELLE_BAUDRATE=OFF/m, 'SCHNELLE_BAUDRATE=ON')
    ),
};
/**
 * The install's ini carries the folder its last owner imported from; it is
 * not this user's, so it goes.
 * @param {string} t
 * @returns {string}
 */
const winkfpIniClean = (t) =>
  t.replace(/^(LastWDPImportPath=).*C:\\Users\\Riri\\.*$/m, '$1');
/** Instructions per turn before the page gets a turn. */
const WINKFP_SLICE = 2000000;

/** The look WinKFP is drawn in: classic with the app's classic layout, else modern. */
function winkfpLook() {
  if (typeof programLook === 'function' && programLook() === 'dark')
    return 'dark';
  return typeof inpaScreensNow === 'function' && inpaScreensNow() === 'on'
    ? 'classic'
    : 'modern';
}

/** CSS classes for the page's own boxes in the look. */
function winkfpLookClass() {
  return typeof programLookClass === 'function'
    ? programLookClass(winkfpLook())
    : '';
}

class WinkfpProgram {
  constructor() {
    /** 'off' | 'loading' | 'starting' | 'running' | 'failed' */
    this.state = 'off';
    this.error = '';
    this.host = null;
    this.canvas = null;
    this.display = null;
    this.started = null;
    /** called with the state when it changes */
    this.onState = null;
    /** programming SGBDs looked up, by name */
    this.provided = new Map();
    /** an export in progress: the files written so far */
    this.exporting = null;
    /** a file the program is saving, sent to the browser once written */
    this.saving = null;
    /** the cable, held through a programming session */
    this.claim = null;
    this.idle = 0;
    /** Esc on the program, when no dialog of the page wants it */
    this.onEscape = null;
    /** a programming session is on: its jobs hold the cable */
    this.programming = false;
    /** an MS43 calibration write collected for the fast flasher */
    this.fastWrite = null;
    /** an MS45 write the fast flasher takes over (WinkfpMs45Fast) */
    this.ms45 = null;
    /** flash files the program opened */
    this.flashFiles = [];
  }

  /** @private */
  set(state, error = '') {
    this.state = state;
    this.error = error;
    if (state !== 'loading') this.loaded = null;
    if (this.onState) this.onState(state);
  }

  /** @private How much of the download is here: 0..1, or null when unknown. */
  load(fraction) {
    this.loaded = fraction;
    if (this.onLoad) this.onLoad(fraction);
  }

  /** Start the program once; later calls return the same promise. */
  start() {
    if (!this.started)
      this.started = this.boot().catch((e) =>
        this.set('failed', String((e && e.message) || e))
      );
    return this.started;
  }

  /** @private */
  async boot() {
    this.set('loading');
    const [gz, zip] = await scannerProgramPacks(
      [WINKFP_PROGRAM_REL, WINKFP_INSTALL_REL],
      (f) => this.load(f)
    );
    if (!gz || !zip)
      throw new Error('the WebKFP program or its install is not available');
    const install = fflate.unzipSync(zip);
    const pack = fflate.gunzipSync(gz);
    const headLen = new DataView(pack.buffer, pack.byteOffset, 4).getUint32(
      0,
      true
    );
    const head = JSON.parse(
      new TextDecoder().decode(pack.subarray(4, 4 + headLen))
    );
    const image = pack.subarray(4 + headLen);
    const json = (name) =>
      install[name]
        ? JSON.parse(new TextDecoder().decode(install[name]))
        : null;
    const manifest = json('nfs-manifest.json');
    if (!manifest) throw new Error('the WebKFP install pack has no file list');
    const develop = json('develop.json') || {};
    const families = await winkfpFamilySource(manifest);
    this.set('starting');

    // a bare engine: memory, CPU, heap and thread block
    const L = SCN_LAYOUT;
    const exec = head.sections.filter((s) => s.exec);
    // translated code shares the memory, so it lives in a WebAssembly memory
    const aot = winkfpAotWanted();
    const mem = aot ? x86MemoryForAot(L.memory) : new X86Memory(L.memory);
    mem.write(head.base, image);
    const cpu = new X86Cpu(mem, {
      codeLo: Math.min(...exec.map((s) => s.start)),
      codeHi: Math.max(...exec.map((s) => s.end)),
      stop: L.stop,
    });
    const heap = new X86Heap(mem, L.heap, L.heapSize);
    heap.reset();
    cpu.r[ESP] = L.stackTop;
    cpu.r[EBP] = L.stackTop;
    cpu.fsBase = L.teb;
    cpu.setFlags(0x202, 0xffffffff);
    mem.w32(L.teb, -1);
    mem.w32(L.teb + 4, L.stackTop);
    mem.w32(L.teb + 8, L.stackTop - L.stackSize);
    mem.w32(L.teb + 0x18, L.teb);

    // drawn at twice the size at least, so text stays smooth on a 1x screen
    RgbSurface.scale = Math.min(
      3,
      Math.max(2, Math.ceil(window.devicePixelRatio || 1))
    );
    const host = new Win32Host({ mem, cpu, heap, image });
    win32Install(host, {
      image,
      imageSize: head.size,
      resourceRva: head.resourceRva,
      exeFile: {
        size: head.exe.size,
        tail: Uint8Array.from(head.exe.tail.match(/../g), (h) =>
          parseInt(h, 16)
        ),
      },
      fonts: {
        createCanvas: (w, h) => {
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          return c;
        },
      },
      look: winkfpLook(),
    });
    host.bind(head.imports);
    host.textFilter = winkfpText;
    // Ini Options: the folders the install is laid out in are not to be changed
    host.onDialog = (dlg) => {
      if (!/Ini Options/.test(dlg.text || '')) return;
      for (const c of dlg.children) {
        if (c.cls.name === 'Edit' && /\\|^\.\.?\\?$|^$/.test(c.text || ''))
          c.style |= WINKFP_ES_READONLY;
        else if (c.cls.name === 'Button' && (c.text || '').trim() === '...')
          c.style |= WS.disabled;
        else continue;
        host.wm.invalidate(c, null, true, false);
      }
    };
    // Open: the browser's file picker; Save: the file goes to the browser
    host.onFileDialog = (req) =>
      req.save
        ? this.saveAs(req)
        : scannerProgramPickFile(host, req, 'C:\\TEMP');
    // a folder to import from: the browser's folder picker
    host.onFolderDialog = () => this.pickFolder();
    // files the program opens in a text editor, shown in a window with Save
    host.onShellExecute = (req) => {
      // a file that is not there opens empty, as in the editor
      const data =
        (req.file && host.files.readFile(req.file)) || new Uint8Array(0);
      const name = req.file.slice(req.file.lastIndexOf('\\') + 1) || 'Untitled';
      return {
        title: name,
        text: winkfpText(new TextDecoder('windows-1252').decode(data)),
        onSave: () => scannerProgramDownload(name, data),
      };
    };
    // BMWeb's icon in place of WinKFP's
    host.iconFilter = scannerProgramIcon;
    // no Help menu
    host.onMenuLoaded = (h) => {
      // its text stays put when the program renames that command (About -> Info)
      const editItem = () => {
        const it = { type: 0, state: 0, id: WINKFP_EDIT_INI, sub: 0, data: 0 };
        Object.defineProperty(it, 'text', {
          get: () => '&Edit Webkfpt.ini...',
          set: () => {},
          enumerable: true,
        });
        return it;
      };
      const prune = (mn) => {
        if (!mn) return;
        mn.items = mn.items.filter(
          (it) =>
            !/^&?(Hilfe|Help|\?)$/i.test(it.text || '') &&
            it.id !== WINKFP_DELETE_DATA
        );
        for (const it of mn.items) if (it.sub) prune(host.menus.menu(it.sub));
        const exit = mn.items.findIndex((it) => it.id === WINKFP_EXIT);
        if (exit >= 0 && !mn.items.some((it) => it.id === WINKFP_EDIT_INI))
          mn.items.splice(exit, 0, editItem(), {
            type: 0x800,
            state: 0,
            id: 0,
            sub: 0,
            text: '',
            data: 0,
          });
      };
      prune(host.menus.menu(h));
      this.developerMenu(host, h);
    };
    this.fastPaths(host, aot);
    if (!/[?&]nokfrows=1\b/.test(location.search)) this.familyTableRows(host);
    this.mount(host, manifest, develop, install, families);
    this.keepSettings(host);
    this.saveOnIdle(host);
    this.batchControlFile(host);
    this.noCableWaits(host);
    this.watchFlashFiles(host);
    host.ediabas = { run: (ecu, job, arg) => this.job(ecu, job, arg) };
    win32Boot(host);
    this.host = host;
    if (aot)
      try {
        await this.translate(host);
      } catch (e) {
        // run on the interpreter, with its fast paths
        console.warn('WebKFP: translation failed, running interpreted', e);
        host.cpu.aot = null;
        this.fastPaths(host, false);
      }
    win32Run(host, head.entry, { slice: WINKFP_SLICE }).then(
      () => this.set('off'),
      (e) => this.set('failed', String((e && e.message) || e))
    );
    const main = await this.mainWindow();
    if (main) {
      // closing the main window would end the program; leaving the screen is the way out
      main.noClose = true;
      // the maximise button shows the program full screen, scaled to fit
      main.onZoom = (on) => this.fullScreen(on);
      main.ncDirty = true;
      host.wm.wake();
    }
    if (this.state === 'starting') this.set('running');
  }

  /** @private Remembers the flash files the program opens, oldest first. */
  watchFlashFiles(host) {
    this.flashFiles = [];
    const next = host.openDevice;
    host.openDevice = (path, access) => {
      if (/\.0(PA|DA)$/i.test(path)) {
        const full = host.files.full(path);
        this.flashFiles = this.flashFiles.filter((f) => f !== full);
        this.flashFiles.push(full);
      }
      return next ? next.call(host, path, access) : null;
    };
  }

  /**
   * @private With no cable the main thread's waits pass at once, since
   * nothing can answer; with a cable every wait is real. Other threads keep
   * real time, so a polling thread cannot spin.
   * @param {object} host
   */
  noCableWaits(host) {
    const clock = host.ticks;
    let skipped = 0;
    host.ticks = () => clock() + skipped;
    host.onSleep = (ms) => {
      const cable = typeof webBus !== 'undefined' && webBus.connected;
      const th = host.threads;
      // polling a running job: wake when it ends, not after the whole wait
      const job = host.ediabasJob;
      if (cable && job && ms && ms < 0xffffffff)
        return Promise.race([job, new Promise((r) => setTimeout(r, ms))]);
      if (cable || (th && th.current !== th.main)) return false;
      // INFINITE (0xFFFFFFFF) waits for something else to happen
      if (ms >= 0xffffffff) return false;
      skipped += ms;
      return true;
    };
  }

  /** @private Routines run natively: the same effect as the program's code, in one step. */
  fastPaths(host, translated = false) {
    const m = host.mem;
    host.cpu.hook(WINKFP_FAST.padStart, (c) => {
      const n = c.r[1] >>> 0;
      const at = c.r[7] >>> 0;
      if (n) m.fill(at, 4 * n, 0);
      c.r[7] = (at + 4 * n) | 0;
      c.r[1] = 0;
      c.r[0] = 0;
      c.eip = WINKFP_FAST.padEnd;
    });
    // translated code runs the loops below as fast itself; only the file
    // reads, which lock through the system each time, stay in JS
    if (translated) {
      this.crtNatives(host, ['fread', 'fgets', 'getptd', 'sscanf']);
      return;
    }
    // Hot loops of the family-file reader, run whole; each leaves the
    // registers as its last pass does.
    const F = WINKFP_FAST;
    const u8 = m.u8;
    const low8 = (v, b) => (v & ~0xff) | b;
    host.cpu.hook(F.fieldLoop, (c) => {
      let src = c.r[1] >>> 0;
      let dst = c.r[2] >>> 0;
      let n = c.r[6];
      let al;
      for (;;) {
        al = u8[src];
        if (al === 0x2c || al === 0) break;
        m.w8(dst, al);
        n++;
        dst++;
        src++;
        if ((n << 16) >> 16 >= 0x14) break;
      }
      c.r[0] = low8(c.r[0], al);
      c.r[1] = src | 0;
      c.r[2] = dst | 0;
      c.r[6] = n | 0;
      c.eip = F.fieldEnd;
    });
    host.cpu.hook(F.lengthLoop, (c) => {
      let at = c.r[0] >>> 0;
      while (u8[at] !== 0) at++;
      c.r[0] = (at + 1) | 0;
      c.r[2] = low8(c.r[2], 0);
      c.eip = F.lengthEnd;
    });
    host.cpu.hook(F.copyLoop, (c) => {
      const n = c.r[0] & 0xffff;
      const src = c.r[1] >>> 0;
      const off = c.r[6] >>> 0;
      let dl = c.r[2] & 0xff;
      for (let i = 0; i < n; i++) {
        dl = u8[src + i];
        m.w8((off + src + i) >>> 0, dl);
      }
      c.r[0] = (c.r[0] + 0xffff * n) | 0;
      c.r[1] = (src + n) | 0;
      c.r[2] = low8(c.r[2], dl);
      c.eip = F.copyEnd;
    });
    host.cpu.hook(F.compareLoop, (c) => {
      const off = c.r[2] >>> 0;
      let at = c.r[0] >>> 0;
      let cl = c.r[1] & 0xff;
      for (;;) {
        if (cl === 0) {
          c.eip = F.compareSame;
          break;
        }
        cl = u8[(off + at + 1) >>> 0];
        at++;
        if (cl !== u8[at]) {
          c.eip = F.compareDiffer;
          break;
        }
      }
      c.r[0] = at | 0;
      c.r[1] = low8(c.r[1], cl);
    });
    // fgetc locks the file for every character; a buffered one is taken
    // directly (FILE: next byte +0, bytes left +4)
    host.cpu.hook(F.getcCall, (c) => {
      const esp = c.r[4] >>> 0;
      const file = m.r32(esp) >>> 0;
      const left = file ? m.r32(file + 4) | 0 : 0;
      if (left > 0) {
        const at = m.r32(file) >>> 0;
        m.w32(file + 4, left - 1);
        m.w32(file, at + 1);
        c.r[0] = u8[at];
        c.r[1] = (at + 1) | 0;
        c.eip = F.getcReturn;
        return;
      }
      c.r[4] = (esp - 4) | 0;
      m.w32(esp - 4, F.getcReturn);
      c.eip = F.getc;
    });
    this.crtNatives(host);
    host.cpu.hook(WINKFP_FAST.xorBytes, (c) => {
      const esp = c.r[4] >>> 0;
      const at = m.r32(esp + 4) >>> 0;
      const n = m.r32(esp + 8) & 0xffff;
      const u8 = m.u8;
      let x = 0;
      for (let i = 0; i < n; i++) x ^= u8[at + i];
      // the registers as the original leaves them
      c.r[0] = (c.r[0] & ~0xff) | x;
      c.r[1] = n ? (at + n) | 0 : (c.r[1] & ~0xffff) | n;
      c.r[2] = 0;
      c.eip = m.r32(esp) >>> 0;
      c.r[4] = (esp + 4) | 0;
    });
  }

  /**
   * @private Batch mode waits for a control file another program would write;
   * here the user picks one. Asked once until the next click, so a cancel
   * does not ask again until Start is pressed again.
   */
  batchControlFile(host) {
    const files = host.files;
    const wm = host.wm;
    let asked = false;
    const input = wm.input.bind(wm);
    wm.input = (e) => {
      if (e.type === 'mouseup') asked = false;
      return input(e);
    };
    const get = files.get.bind(files);
    files.get = (p) => {
      const n = get(p);
      if (n || asked || !/\.ctl$/i.test(String(p))) return n;
      asked = true;
      const path = files.full(p);
      scannerProgramPickFile(
        host,
        { filters: [{ spec: '*.ctl' }], dir: 'C:\\TEMP' },
        'C:\\TEMP'
      ).then((picked) => {
        const data = picked && files.readFile(picked.path);
        if (data) files.writeFile(path, data);
      });
      return n;
    };
  }

  /**
   * @private The program keeps its settings (expert mode's files among them)
   * only when its main window closes, which it never does here; run that
   * save while it is idle after the user did something.
   */
  saveOnIdle(host) {
    const m = host.mem;
    const wm = host.wm;
    let wanted = false;
    let saving = false;
    const input = wm.input.bind(wm);
    wm.input = (e) => {
      if (e.type === 'mouseup' || e.type === 'keyup') wanted = true;
      return input(e);
    };
    // the File menu's ini editor: its command is taken here, the window opened when idle
    let editWanted = false;
    const isEdit = (msg, wp) =>
      msg === 0x111 && (wp & 0xffff) === WINKFP_EDIT_INI;
    // the Developer menu's switch never reaches the program
    const isDevFast = (msg, wp) =>
      msg === 0x111 && (wp & 0xffff) === WINKFP_DEV_FAST;
    const toggleFast = () =>
      Settings.set(WINKFP_FAST_SETTING, !winkfpFastWanted());
    // the program shows copies of its menus and clears their ticks as they open
    const tickFast = (hmenu) => {
      const mn = host.menus.menu(hmenu);
      if (!mn) return;
      for (const it of mn.items)
        if (it.id === WINKFP_DEV_FAST)
          it.state = (it.state & ~3 & ~8) | (winkfpFastWanted() ? 8 : 0);
    };
    const post = wm.post.bind(wm);
    wm.post = (hwnd, msg, wp, lp, thread) => {
      if (isDevFast(msg, wp)) {
        toggleFast();
        return wm.wake();
      }
      if (isEdit(msg, wp)) {
        editWanted = true;
        return wm.wake();
      }
      return post(hwnd, msg, wp, lp, thread);
    };
    const send = wm.send.bind(wm);
    wm.send = function* (w, msg, wp, lp) {
      if (isDevFast(msg, wp)) {
        toggleFast();
        return 0;
      }
      if (isEdit(msg, wp)) {
        editWanted = true;
        return 0;
      }
      const out = yield* send(w, msg, wp, lp);
      if (msg === WINKFP_INIT_MENU_POPUP) tickFast(wp);
      return out;
    };
    const editIni = function* () {
      editWanted = false;
      const data = host.files.readFile(WINKFP_INI) || new Uint8Array(0);
      yield* host.textWindow({
        title: 'Webkfpt.ini',
        text: new TextDecoder('windows-1252').decode(data),
        owner: wm.active ? wm.active.hwnd : 0,
        // the program reads its settings only when it starts, and would write
        // its own over them: keep the file and start WebKFP again
        onEdit: (text) => {
          saving = true;
          host.files.writeFile(
            WINKFP_INI,
            Uint8Array.from(text, (c) => charToCp1252(c.charCodeAt(0)) & 0xff)
          );
          setTimeout(() => location.reload(), WINKFP_RESTART_MS);
        },
      });
    };
    host.onIdle = function* () {
      if (editWanted) yield* editIni();
      if (!wanted || saving) return;
      const th = host.threads;
      if (th && th.current !== th.list[0]) return;
      wanted = false;
      saving = true;
      try {
        const state = yield host.callback(WINKFP_FAST.moduleState, []);
        yield host.callback(WINKFP_FAST.saveSettings, [m.r32(state + 4)]);
      } finally {
        saving = false;
      }
    };
  }

  /**
   * @private Adds the Developer menu to a menu bar that has File > Exit. Its
   * item keeps its own state: the program's menu updates cannot grey it.
   * @param {object} host
   * @param {number} h - the menu just loaded
   */
  developerMenu(host, h) {
    const bar = host.menus.menu(h);
    if (!bar || bar.popup) return;
    const hasExit = bar.items.some((it) => {
      const sub = it.sub && host.menus.menu(it.sub);
      return sub && sub.items.some((x) => x.id === WINKFP_EXIT);
    });
    if (!hasExit || bar.items.some((it) => it.developer)) return;
    const pinned = (it, text, state) => {
      Object.defineProperty(it, 'text', {
        get: () => text,
        set: () => {},
        enumerable: true,
      });
      Object.defineProperty(it, 'state', {
        get: state,
        set: () => {},
        enumerable: true,
      });
      return it;
    };
    const subH = host.menus.newMenu(true);
    host.menus
      .menu(subH)
      .items.push(
        pinned(
          { type: 0, id: WINKFP_DEV_FAST, sub: 0, data: 0 },
          'Use &fast flasher where applicable',
          () => (winkfpFastWanted() ? 8 : 0)
        )
      );
    bar.items.push(
      Object.assign(
        pinned({ type: 0, id: 0, sub: subH, data: 0 }, '&Developer', () => 0),
        { developer: true }
      )
    );
  }

  /**
   * @private The runtime's file and string routines in JS. Each takes the
   * common case and otherwise lets the program's code run; a routine whose
   * bytes differ (another build) is left alone.
   */
  crtNatives(host, only = null) {
    const m = host.mem;
    const u8 = m.u8;
    const arg = (c, k) => m.r32((c.r[4] >>> 0) + 4 + 4 * k) >>> 0;
    // a cdecl routine's return: the caller removes the arguments
    const ret = (c, v) => {
      const esp = c.r[4] >>> 0;
      c.eip = m.r32(esp) >>> 0;
      c.r[4] = (esp + 4) | 0;
      c.r[0] = v | 0;
    };
    const hexValue = (ch) =>
      ch >= 0x30 && ch <= 0x39
        ? ch - 0x30
        : ch >= 0x41 && ch <= 0x46
          ? ch - 0x37
          : ch >= 0x61 && ch <= 0x66
            ? ch - 0x57
            : -1;
    const lower = (ch) => (ch >= 0x41 && ch <= 0x5a ? ch + 0x20 : ch);
    // FILE: next byte +0, bytes left in the buffer +4, flags +0xc (_IOERR 0x20)
    const buffered = (f) =>
      f && !(m.r32(f + 0xc) & 0x20) ? Math.max(0, m.r32(f + 4) | 0) : 0;
    const take = (f, n) => {
      m.w32(f, (m.r32(f) + n) >>> 0);
      m.w32(f + 4, (m.r32(f + 4) | 0) - n);
    };
    const tlsGet = host.apis.get('kernel32.dll!TlsGetValue');
    const tls = (i) => (i < 64 ? m.r32(host.tlsArray + 4 * i) >>> 0 : 0);
    const routines = {
      // sscanf(buf, fmt, ...): formats of fixed-width hex fields over hex digits only
      sscanf: (c) => {
        let fmt = '';
        for (let a = arg(c, 1), i = 0; i < 32; i++) {
          const ch = u8[a + i];
          if (!ch) break;
          fmt += String.fromCharCode(ch);
        }
        if (!/^(%[1-8][xX])+$/.test(fmt)) return false;
        const widths = fmt.match(/\d/g).map(Number);
        const buf = arg(c, 0);
        let end = buf;
        for (const w of widths)
          for (let i = 0; i < w; i++, end++)
            if (hexValue(u8[end]) < 0) return false;
        let at = buf;
        widths.forEach((w, k) => {
          let v = 0;
          for (let i = 0; i < w; i++) v = v * 16 + hexValue(u8[at++]);
          m.w32(arg(c, 2 + k), v);
        });
        ret(c, widths.length);
      },
      // _getptd_noexit(): the thread's runtime data once it has some
      getptd: (c) => {
        if (!tlsGet || tls(m.r32(WINKFP_PTD.getter)) !== tlsGet.addr)
          return false;
        const v = tls(m.r32(WINKFP_PTD.index));
        if (!v) return false;
        ret(c, v);
      },
      // fread(buf, size, count, FILE*): what the buffer already holds
      fread: (c) => {
        const f = arg(c, 3);
        const total = arg(c, 1) * arg(c, 2);
        if (!total || total > buffered(f)) return false;
        const at = m.r32(f) >>> 0;
        m.write(arg(c, 0), u8.subarray(at, at + total));
        take(f, total);
        ret(c, arg(c, 2));
      },
      // fgets(buf, n, FILE*): a line, or n - 1 bytes, the buffer holds whole
      fgets: (c) => {
        const buf = arg(c, 0);
        const max = (arg(c, 1) | 0) - 1;
        const f = arg(c, 2);
        const left = buffered(f);
        if (max < 1 || !left) return false;
        const at = m.r32(f) >>> 0;
        const span = Math.min(max, left);
        let len = u8.subarray(at, at + span).indexOf(0x0a) + 1;
        if (!len) {
          if (left < max) return false;
          len = max;
        }
        m.write(buf, u8.subarray(at, at + len));
        m.w8(buf + len, 0);
        take(f, len);
        ret(c, buf);
      },
      // memmove/memcpy(dst, src, n), overlap-safe
      memmove: (c) => {
        const dst = arg(c, 0);
        const src = arg(c, 1);
        const n = arg(c, 2);
        if (n) m.write(dst, u8.slice(src, src + n));
        ret(c, dst);
      },
      // memcpy_s(dst, size, src, count) when it fits; errors take the program's path
      memcpy_s: (c) => {
        const dst = arg(c, 0);
        const size = arg(c, 1);
        const src = arg(c, 2);
        const count = arg(c, 3);
        if (count && (!dst || !src || size < count)) return false;
        if (count) m.write(dst, u8.slice(src, src + count));
        ret(c, 0);
      },
      // _stricmp(a, b) in the "C" locale
      stricmp: (c) => {
        let a = arg(c, 0);
        let b = arg(c, 1);
        if (m.r32(WINKFP_LOCALE_SET) || !a || !b) return false;
        let f;
        let l;
        do {
          f = lower(u8[a++]);
          l = lower(u8[b++]);
        } while (f && f === l);
        ret(c, f - l);
      },
      // strnlen(s, max)
      strnlen: (c) => {
        const at = arg(c, 0);
        const max = arg(c, 1);
        let n = 0;
        while (n < max && u8[at + n]) n++;
        ret(c, n);
      },
    };
    const hex = (a, n) =>
      Array.from(u8.subarray(a, a + n), (x) =>
        x.toString(16).padStart(2, '0')
      ).join('');
    for (const [name, [at, sig]] of Object.entries(WINKFP_CRT)) {
      if (only && !only.includes(name)) continue;
      if (hex(at, sig.length / 2) !== sig) continue;
      const fn = routines[name];
      host.cpu.hook(at, (c) => {
        if (fn(c) === false) c.stepOriginal();
      });
    }
  }

  /**
   * @private The install on the program's disk, from the install pack. A
   * family's program and data files are fetched when first opened. Expert
   * mode takes its files from DATA\develop, which shows the files of the
   * families that use the PABD loaded last.
   * @param {Win32Host} host
   * @param {Array} manifest - [path, size] or [path, size, family path]
   * @param {Object<string, string[]>} develop
   * @param {Object<string, Uint8Array>} install - the install pack's files
   * @param {WinKfpFamilySource} families
   */
  mount(host, manifest, develop, install, families) {
    const files = host.files;
    const root = WINKFP_NFS.root;
    const dir = (full) =>
      files.nodes.set(full.toUpperCase(), {
        name: full,
        dir: true,
        data: null,
        attrs: 0x10,
        time: Date.now(),
      });
    dir('C:\\EC-APPS');
    dir(root);
    // P-SGBDs: EDIABAS's ECU folder lists them; the job runner holds their code
    dir('C:\\EDIABAS');
    dir(WINKFP_ECU);
    const famFiles = new Map();
    const devDir = `${root}\\DATA\\DEVELOP`;
    let shown = [];
    let pabd = '';
    const showFor = (stem) => {
      if (stem === pabd) return;
      pabd = stem;
      for (const k of shown) files.nodes.delete(k);
      shown = [];
      for (const fam of develop[stem] || [])
        for (const n of famFiles.get(fam) || []) {
          const base = n.name.slice(n.name.lastIndexOf('\\') + 1);
          const key = `${devDir}\\${base}`.toUpperCase();
          if (files.nodes.has(key)) continue;
          files.nodes.set(key, {
            name: `${devDir}\\${base}`,
            dir: false,
            attrs: 0x20,
            time: n.time,
            get size() {
              return files.sizeOf(n);
            },
            get data() {
              return n.data;
            },
            fetch: () => n.fetch(),
          });
          shown.push(key);
        }
    };
    for (const [rel, size, family] of manifest) {
      if (rel.startsWith('@ECU/')) {
        files.nodes.set(`${WINKFP_ECU}\\${rel.slice(5)}`.toUpperCase(), {
          name: `${WINKFP_ECU}\\${rel.slice(5)}`,
          dir: false,
          data: new Uint8Array(0),
          attrs: 0x20,
          time: Date.now(),
        });
        continue;
      }
      const full = `${root}\\${rel.replace(/\//g, '\\')}`;
      if (size < 0) {
        dir(full);
        continue;
      }
      const packed = install[family ? `sp-daten/${family}` : `nfs/${rel}`];
      const change = WINKFP_INI_DEFAULTS[rel];
      let cache = null;
      /** @type {Promise<void>|null} */
      let coming = null;
      const node = {
        name: full,
        dir: false,
        attrs: 0x20,
        time: Date.now(),
      };
      // listings give a size without reading the file (an ini file the
      // install's defaults change is read instead)
      if (!change) node.size = packed ? packed.length : family ? size : 0;
      if (packed || !family) {
        // in the pack (a manual left out of it reads as empty)
        const load = () => {
          const data = packed || new Uint8Array(0);
          if (!change) return data;
          const t = change(String.fromCharCode(...data));
          return Uint8Array.from(t, (c) => c.charCodeAt(0) & 0xff);
        };
        node.fetch = () => null;
        node.load = load;
      } else {
        // a program or data file: fetched when the program opens it
        node.fetch = () =>
          cache
            ? null
            : (coming ||= families.get(family).then(
                (data) => {
                  if (!cache) cache = data;
                },
                (e) => {
                  coming = null;
                  console.warn(`WebKFP: ${family}: ${e.message || e}`);
                }
              ));
        node.load = () => families.getSync(family);
      }
      // reading a PABD's script is loading it
      const pabdStem = /^SGDAT\/[^/]+\.ipo$/i.test(rel)
        ? rel.slice(6, -4).toLowerCase()
        : '';
      Object.defineProperty(node, 'data', {
        get: () => {
          if (pabdStem) showFor(pabdStem);
          if (cache) return cache;
          // a family file no source gave is asked for again next time
          const data = node.load();
          if (data.length || !family) cache = data;
          return data;
        },
        set: (v) => {
          cache = v;
          node.size = v ? v.length : 0;
        },
        enumerable: true,
      });
      files.nodes.set(full.toUpperCase(), node);
      if (family) {
        const fam = rel.split('/')[1].toUpperCase();
        if (!famFiles.has(fam)) famFiles.set(fam, []);
        famFiles.get(fam).push(node);
      }
    }
    if (!files.nodes.has(devDir.toUpperCase())) dir(devDir);
    // the data has only the German info file; the English program asks for info.eng too
    const ger = files.nodes.get(
      `${root}\\DATA\\GDATEN\\INFO.GER`.toUpperCase()
    );
    if (ger)
      files.nodes.set(`${root}\\DATA\\GDATEN\\INFO.ENG`.toUpperCase(), {
        name: `${root}\\DATA\\GDATEN\\info.eng`,
        dir: false,
        attrs: 0x20,
        time: ger.time,
        get data() {
          return ger.data;
        },
      });
    Object.assign(host.modules.get(''), {
      name: 'winkfpt.exe',
      path: `${root}\\BIN\\WINKFPT.EXE`,
    });
    files.cwd = `${root}\\BIN`;
  }

  /**
   * @private Put back the ini files the user changed last time, and store
   * them again whenever the program writes one.
   */
  keepSettings(host) {
    const files = host.files;
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(WINKFP_SETTINGS) || '{}') || {};
    } catch {
      saved = {};
    }
    for (const [path, text] of Object.entries(saved))
      files.writeFile(
        path,
        Uint8Array.from(
          winkfpIniClean(String(text)),
          (c) => c.charCodeAt(0) & 0xff
        )
      );
    const root = WINKFP_NFS.root.toUpperCase();
    files.onChange = (full) => {
      this.written(full);
      const up = full.toUpperCase();
      if (!up.startsWith(`${root}\\`) || !up.endsWith('.INI')) return;
      const data = files.readFile(full);
      if (data) saved[up] = String.fromCharCode(...data);
      scannerProgramKeep(WINKFP_SETTINGS, () => JSON.stringify(saved));
    };
  }

  /**
   * @private Translate the program's functions (the targets of its direct
   * calls) to WebAssembly; the CPU enters them where they start.
   */
  async translate(host) {
    const cpu = host.cpu;
    const u8 = host.mem.u8;
    const entries = [];
    for (let a = cpu.codeLo; a < cpu.codeHi - 5; a++) {
      if (u8[a] !== 0xe8) continue;
      const to = (a + 5 + host.mem.r32(a + 1)) >>> 0;
      if (to >= cpu.codeLo && to < cpu.codeHi) entries.push(to);
    }
    const t0 = performance.now();
    const aot = new X86Aot(
      cpu,
      [...new Set(entries)].sort((x, y) => x - y)
    );
    const t1 = performance.now();
    cpu.aot = await aot.init();
    this.aotInfo = {
      functions: aot.fns.length,
      blocks: aot.blocks,
      bytes: aot.bytes.length,
      translateMs: Math.round(t1 - t0),
      compileMs: Math.round(performance.now() - t1),
    };
  }

  /**
   * @private The family table is read row by row from its file, start to end,
   * once per family looked up. The first full pass is kept; later reads take
   * their rows from it while the file is unchanged.
   */
  familyTableRows(host) {
    const cpu = host.cpu;
    const m = host.mem;
    const K = WINKFP_KF;
    /** per table file: its rows in file order, the last one the end ({code, row, status}) */
    const tables = new Map();
    /** per table object: its table and the index of its next row (-1: file closed) */
    const objs = new Map();
    const tableOf = (self) => {
      const path = m.cstring(self + K.path, K.pathMax).toUpperCase();
      let t = tables.get(path);
      if (!t)
        tables.set(path, (t = { path, rows: [], complete: false, data: null }));
      return t;
    };
    // a kept table holds while its file is the one it was read from
    const current = (t) => {
      const n = host.files.get(t.path);
      if (t.complete && n && n.data === t.data) return true;
      t.rows = [];
      t.complete = false;
      t.data = n ? n.data : null;
      return false;
    };
    cpu.hook(K.construct, (c) => {
      objs.delete(c.r[1] >>> 0);
      c.stepOriginal();
    });
    cpu.hook(K.close, (c) => {
      const self = c.r[1] >>> 0;
      const o = objs.get(self);
      // opening closes first; on the real file that is a close only once it is open
      if (o && (o.kept || m.r32(self + K.handle))) o.at = -1;
      c.stepOriginal();
    });
    cpu.hook(K.nextRow, (c) => {
      const self = c.r[1] >>> 0;
      let o = objs.get(self);
      if (!o)
        objs.set(self, (o = { table: tableOf(self), at: -1, kept: false }));
      if (o.at < 0) {
        // opening: from the first row, kept rows only if the file is unchanged
        o.at = 0;
        o.kept = current(o.table);
      }
      if (!o.kept) {
        c.stepOriginal();
        return;
      }
      const esp = c.r[4] >>> 0;
      const r = o.table.rows[o.at];
      m.write(m.r32(esp + 4) >>> 0, r.row);
      m.write(K.status, r.status);
      c.r[0] = r.code;
      o.at = r.code ? -1 : o.at + 1;
      c.r[4] = (esp + 8) | 0;
      c.eip = m.r32(esp) >>> 0;
    });
    cpu.hook(K.rowRead, (c) => {
      const o = objs.get(c.r[6] >>> 0);
      const code = c.r[0] >>> 0;
      if (o) {
        const t = o.table;
        if (!t.complete && o.at === t.rows.length) {
          const buf = m.r32((c.r[5] >>> 0) + 8) >>> 0;
          t.rows.push({
            code,
            row: m.read(buf, K.rowBytes).slice(),
            status: m.read(K.status, K.statusBytes).slice(),
          });
          if (code) t.complete = true;
        }
        o.at = code ? -1 : o.at + 1;
      }
      c.stepOriginal();
    });
  }

  /** @private The program's Save dialog: the file is downloaded once written. */
  saveAs(req) {
    const name =
      (req.file || 'file').replace(/^.*[\\/]/, '') +
      (req.defExt && !/\.[^.]+$/.test(req.file || '') ? `.${req.defExt}` : '');
    const path = `${req.dir || 'C:\\TEMP'}\\${name}`;
    this.saving = {
      full: this.host.files.full(path).toUpperCase(),
      name,
      timer: 0,
    };
    return { path };
  }

  /**
   * @private A folder from the user's computer. When one folder inside it
   * holds an export's log, that folder is the one the program is given.
   */
  async pickFolder() {
    const got = await scannerProgramPickFolder(this.host, 'C:\\TEMP');
    if (!got) return null;
    const under = `${got.path}\\`.toUpperCase();
    const logs = [...this.host.files.nodes.keys()].filter(
      (k) => k.startsWith(under) && /EXPORT\.LOG$/.test(k)
    );
    if (logs.length !== 1) return got;
    return { path: logs[0].slice(0, logs[0].lastIndexOf('\\')) };
  }

  /** @private An export's files go to the browser as one zip once the export settles. */
  exported(full) {
    const base = `${WINKFP_NFS.root}\\BACKUP\\`.toUpperCase();
    if (!full.toUpperCase().startsWith(base)) return;
    const batch = (this.exporting ||= { paths: new Set(), timer: 0 });
    batch.paths.add(full);
    clearTimeout(batch.timer);
    batch.timer = setTimeout(() => {
      this.exporting = null;
      const entries = [];
      for (const path of batch.paths) {
        const data = this.host.files.readFile(path);
        if (data)
          entries.push([path.slice(base.length).replace(/\\/g, '/'), data]);
      }
      if (!entries.length) return;
      const name = entries[0][0].split('/').slice(0, 2).join('-') || 'export';
      scannerProgramDownload(`webkfp-${name}.zip`, scannerProgramZip(entries));
    }, WINKFP_EXPORT_SETTLE_MS);
  }

  /** @private A file the program wrote; one it is saving goes to the browser once it settles. */
  written(full) {
    this.exported(full);
    const s = this.saving;
    if (!s || full.toUpperCase() !== s.full) return;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      if (this.saving !== s) return;
      this.saving = null;
      const data = this.host.files.readFile(full);
      if (data) scannerProgramDownload(s.name, data);
    }, SCANNER_PROGRAM_SAVE_SETTLE_MS);
  }

  /**
   * An EDIABAS job from the program, over the app's job runner.
   * @param {string} ecu
   * @param {string} job
   * @param {string|Uint8Array} arg
   * @returns {Promise<{sets: object[]}>}
   */
  async job(ecu, job, arg) {
    try {
      return await this.runJob(ecu, job, arg);
    } catch (e) {
      // the program shows only an error code; the console keeps the reason
      console.warn(`WebKFP: ${ecu} ${job} failed: ${e && e.message}`);
      throw e;
    }
  }

  /** @private The job itself, for job(). */
  async runJob(ecu, job, arg) {
    const text =
      arg instanceof Uint8Array
        ? String.fromCharCode(...arg)
        : String(arg || '');
    // with no cable EDIABAS answers at once, as a real interface does
    if (typeof webBus === 'undefined' || !webBus.connected)
      throw new Error('IFH-0002: No response from interface');
    await this.provide(ecu);
    const fast = await this.fastJob(ecu, job, arg);
    if (fast) return fast;
    const ecupm = /^DIAGNOSE_MODE$/i.test(job) && /ECUPM/i.test(text);
    if (ecupm || WINKFP_PROGRAMMING_JOB.test(job))
      await this.hold(ecupm || WINKFP_WRITE_JOB.test(job));
    try {
      // an EDIC interface: the flash SGBDs then move the line to the fast rate
      // themselves, on any K-line cable
      return await webRunJob(ecu, job, text, {
        interfaceType: 'EDIC',
        maxPasses: WINKFP_JOB_PASSES,
        exchange: this.claim ? this.claim.exchange : undefined,
      });
    } finally {
      // back to the normal session: the programming is over
      if (/^DIAGNOSE_MODE$/i.test(job) && /DEFAULT/i.test(text)) this.release();
      else if (this.claim) this.releaseLater();
      // the session is closed: the flash is over, whatever is read after it
      if (/^DIAGNOSE_ENDE$/i.test(job)) this.programming = false;
    }
  }

  /**
   * @private One job sent to the car as the program's jobs are.
   * @returns {Promise<{sets: object[]}>}
   */
  sendJob(ecu, job, text) {
    return webRunJob(ecu, job, text, {
      interfaceType: 'EDIC',
      maxPasses: WINKFP_JOB_PASSES,
      exchange: this.claim ? this.claim.exchange : undefined,
    });
  }

  /**
   * @private With the Developer switch on, an MS43 or MS45 program or calibration write goes
   * through the fast flasher: the erase opens it, each block is written as it
   * comes, and the end job checks the sector and restarts the DME.
   * @returns {Promise<?{sets: object[]}>} The answer, or null to send the job.
   */
  async fastJob(ecu, job, arg) {
    const name = String(ecu).toLowerCase();
    const J = String(job).toUpperCase();
    const bytes = arg instanceof Uint8Array ? arg : null;
    const text = bytes ? String.fromCharCode(...bytes) : String(arg || '');
    if (!this.ms45 && WinkfpMs45Fast.starts(ecu, job, text)) {
      this.ms45 = new WinkfpMs45Fast(this);
      this.programming = true;
    }
    if (this.ms45) return this.ms45.job(ecu, job, arg, text);
    const ok = (status) => ({ sets: [{ JOB_STATUS: 'OKAY', ...status }] });
    const f = this.fastWrite;
    if (!f) {
      if (J !== 'FLASH_LOESCHEN' || name !== WINKFP_FAST_MS43.sgbd) return null;
      const why = winkfpFastWhyNot(bytes);
      if (why) {
        if (winkfpFastWanted()) winkfpFastNote(`stock write: ${why}`);
        return null;
      }
      const area = winkfpFastArea(winkfpLe32(bytes, WINKFP_BLOCK_ADDR));
      return (await this.fastOpen(ecu, area))
        ? ok({ FLASH_LOESCHEN_STATUS: 1 })
        : null;
    }
    // the line's rate is the fast flasher's own business
    if (WINKFP_FAST_BAUD_JOBS.test(J)) return ok();
    try {
      if (J === 'FLASH_SCHREIBEN' && bytes) {
        await this.fastBlock(f, bytes);
        return ok({ FLASH_SCHREIBEN_STATUS: 1 });
      }
      if (J !== 'FLASH_SCHREIBEN_ENDE')
        throw new Error(`${J} came in the middle of the ${f.area.name} write`);
      const { start, name } = f.area;
      // the DME's end mark goes where the data left the flash erased
      const mark = ms43Fast.MARKS[f.area.mark];
      const markAt = f.area.mark - start;
      if (mark.every((_, i) => f.image[markAt + i] === 0xff)) {
        await f.link.write(f.area.mark, Uint8Array.from(mark));
        f.image.set(mark, markAt);
      }
      winkfpFastNote(`verifying the ${name}`);
      await f.link.verify(start, f.image);
      winkfpFastNote(`${name} written and verified (${f.blocks} blocks)`);
      await this.fastClose(f);
      await this.sendJob(f.ecu, 'SEED_KEY', '');
      return ok({ FLASH_SCHREIBEN_ENDE_STATUS: 1 });
    } catch (e) {
      winkfpFastNote(`the write failed: ${e.message}`);
      await this.fastClose(f).catch(() => {});
      throw new Error(`IFH-0018: fast flasher: ${e.message}`, { cause: e });
    }
  }

  /**
   * @private Starts the fast flasher and erases the area.
   * @param {string} ecu
   * @param {{name: string, start: number, len: number, mark: number}} area
   * @returns {Promise<boolean>} False when it would not start: nothing was erased.
   */
  async fastOpen(ecu, area) {
    winkfpFastNote(`entering the fast flasher for the ${area.name}…`);
    await this.hold();
    clearTimeout(this.idle);
    const link = ms43Fast.link(webBus, { onStep: winkfpFastNote });
    try {
      // right after the program's unlock the DME can be slow to open its service mode
      for (let attempt = 1; ; attempt++) {
        try {
          await link.enter(ms43FastBlob);
          break;
        } catch (e) {
          if (
            attempt >= WINKFP_MS43_ENTER_TRIES ||
            !/service mode/.test(e.message)
          )
            throw e;
          winkfpFastNote('trying the service mode again');
        }
      }
    } catch (e) {
      winkfpFastNote(
        `writing the stock way: the fast flasher did not start: ${e.message}`
      );
      await link.leave().catch(() => {});
      winkfpFastNote(
        `waiting ${WINKFP_MS43_RESTART_MS / 1000} s for the DME to restart`
      );
      await new Promise((r) => setTimeout(r, WINKFP_MS43_RESTART_MS));
      // the program's unlock again, then its erase goes to the DME
      await this.sendJob(ecu, 'SEED_KEY', '');
      winkfpStatusText(null);
      this.releaseLater();
      return false;
    }
    this.fastWrite = {
      ecu,
      link,
      area,
      blocks: 0,
      image: new Uint8Array(area.len).fill(0xff),
    };
    try {
      winkfpFastNote(`erasing the ${area.name}`);
      for (let at = 0; at < area.len; at += WINKFP_FAST_SECTOR)
        await link.erase(area.start + at);
    } catch (e) {
      await this.fastClose(this.fastWrite).catch(() => {});
      throw new Error(`IFH-0018: fast flasher: ${e.message}`, { cause: e });
    }
    return true;
  }

  /** @private Writes one of the program's flash blocks through the fast flasher. */
  async fastBlock(f, bytes) {
    const n = bytes[WINKFP_BLOCK_COUNT] | (bytes[WINKFP_BLOCK_COUNT + 1] << 8);
    if (WINKFP_BLOCK_DATA + n > bytes.length)
      throw new Error(`a block says ${n} bytes but carries fewer`);
    const addr = winkfpLe32(bytes, WINKFP_BLOCK_ADDR);
    const at = winkfpFastChip(addr) - f.area.start;
    if (at < 0 || at + n > f.image.length)
      throw new Error(
        `a block at 0x${addr.toString(16)}, 0x${n.toString(16)} bytes long, is outside the ${f.area.name}`
      );
    f.image.set(bytes.subarray(WINKFP_BLOCK_DATA, WINKFP_BLOCK_DATA + n), at);
    // whole words: the erased flash keeps FF where a block has no byte
    const lo = at & ~1;
    const hi = (at + n + 1) & ~1;
    await f.link.write(f.area.start + lo, f.image.slice(lo, hi));
    f.blocks++;
    // the program's own figure, from its title, so both agree
    const main = this.main();
    const pct = main && /\((\d+)%\)/.exec(main.text || '');
    winkfpStatusText(
      `Fast flasher: writing the ${f.area.name}${pct ? ` ${pct[1]}%` : ''}`
    );
  }

  /** @private Leaves the fast flasher and waits for the DME's restart. */
  async fastClose(f) {
    this.fastWrite = null;
    try {
      await f.link.leave();
      winkfpFastNote(
        `waiting ${WINKFP_MS43_RESTART_MS / 1000} s for the DME to restart`
      );
      await new Promise((r) => setTimeout(r, WINKFP_MS43_RESTART_MS));
    } finally {
      winkfpStatusText(null);
      this.releaseLater();
    }
  }

  /**
   * @private Hold the cable so nothing else sends between flash telegrams.
   * @param {boolean} [flashing] - false for a job that only reads
   */
  async hold(flashing = true) {
    if (flashing) this.programming = true;
    if (!this.claim)
      try {
        this.claim = await webClaimBus('WebKFP');
      } catch {
        // another tool holds it; the jobs share the bus as usual
        this.claim = null;
      }
    this.releaseLater();
  }

  /** @private Give the cable back once the programming jobs stop. */
  releaseLater() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.release(), WINKFP_CLAIM_IDLE_MS);
  }

  /** @private */
  release() {
    this.programming = false;
    clearTimeout(this.idle);
    if (this.claim) this.claim.release();
    this.claim = null;
  }

  /**
   * @private Programming SGBDs (P-SGBDs) come with the flash data, not with
   * the diagnosis SGBDs; register one for the job runner the first time.
   * @param {string} sgbd
   */
  provide(sgbd) {
    const key = String(sgbd).toLowerCase();
    if (!this.provided.has(key))
      this.provided.set(
        key,
        (async () => {
          const code = await webFetchGz(`data/kfp/${key}.job-code.json.gz`);
          if (!code) return;
          const tables = await webFetchGz(`data/kfp/${key}.tables.json.gz`);
          webProvideJobCode(key, code, tables || {});
        })().catch(() => {})
      );
    return this.provided.get(key);
  }

  /**
   * @private The program's main window once the program has finished
   * starting and the window has stopped moving; the program places it
   * again after it first appears.
   */
  mainWindow() {
    return new Promise((resolve) => {
      let last = '';
      let still = 0;
      const look = () => {
        if (this.state === 'failed' || this.state === 'off')
          return resolve(null);
        const w = this.main();
        const r = w ? this.host.wm.windowRect(w) : null;
        const now = r && this.ready(w) ? `${r.l},${r.t},${r.r},${r.b}` : '';
        still = now && now === last ? still + 1 : 0;
        last = now;
        if (still >= WINKFP_SETTLE_CHECKS) resolve(w);
        else setTimeout(look, 100);
      };
      look();
    });
  }

  /** @private Whether the program has finished starting: its F-key buttons have captions. */
  ready(main) {
    const wm = this.host.wm;
    const labelled = (w) =>
      (wm.visible(w) &&
        w.cls.name === 'Button' &&
        (w.style & 0xf) === 0 &&
        w.text.length > 1) ||
      w.children.some(labelled);
    return labelled(main);
  }

  /** @private The largest visible window with a caption. */
  main() {
    const wm = this.host && this.host.wm;
    if (!wm) return null;
    let best = null;
    for (const w of wm.desktop.children)
      if (
        wm.visible(w) &&
        (w.style & WS.caption) === WS.caption &&
        (!best || w.w * w.h > best.w * best.h)
      )
        best = w;
    return best;
  }

  /**
   * Show the program in an element, its main window at the top left.
   * @param {HTMLElement} el
   */
  attach(el) {
    if (!this.canvas) {
      const main = this.main();
      const at = main ? this.host.wm.windowRect(main) : { l: 0, t: 0 };
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'scn-program-screen';
      this.display = new Win32Display(this.host, this.canvas, {
        x: at.l,
        y: at.t,
        clearDesktop: true,
      });
      // the view follows the main window, which the program moves after it appears
      this.display.follow = () => {
        const w = this.main();
        if (!w) return null;
        const r = this.host.wm.windowRect(w);
        return { x: r.l, y: r.t };
      };
      this.display.onMove = () => this.fit();
      document.addEventListener('fullscreenchange', () => this.fitFullScreen());
      window.addEventListener('resize', () => {
        if (document.fullscreenElement) this.fitFullScreen();
      });
      this.display.onKey = (e) => {
        if (e.key !== 'Escape') return false;
        // Esc leaves full screen first
        if (document.fullscreenElement) {
          if (e.type === 'keydown') document.exitFullscreen();
          return true;
        }
        // Esc closes the program's own dialogs; with none open it leaves the screen
        const wm = this.host.wm;
        const open = wm.desktop.children.some(
          (w) =>
            wm.visible(w) &&
            w !== this.main() &&
            (w.style & WS.caption) === WS.caption
        );
        if (open) return false;
        if (e.type === 'keydown' && this.onEscape) this.onEscape();
        return true;
      };
      for (const type of ['keydown', 'keyup'])
        this.canvas.addEventListener(type, (e) => e.stopPropagation());
    }
    this.box = el;
    this.fit();
    el.appendChild(this.canvas);
    this.canvas.focus();
  }

  /** @private The page element takes the main window's size, so centring it centres the window. */
  fit() {
    const main = this.main();
    if (!main || !this.box) return;
    this.box.style.width = `${main.w}px`;
    this.box.style.height = `${main.h}px`;
  }

  /**
   * Show the program full screen, scaled to fit, or back on the page.
   * @param {boolean} on
   */
  fullScreen(on) {
    const wrap = this.canvas && this.canvas.closest('.scn-program');
    if (!wrap || !wrap.requestFullscreen) return;
    if (on && document.fullscreenElement !== wrap)
      wrap.requestFullscreen().catch(() => {});
    else if (!on && document.fullscreenElement) document.exitFullscreen();
  }

  /** @private Follow the browser's full screen: the window's button and the scale. */
  fitFullScreen() {
    const wrap = this.canvas && this.canvas.closest('.scn-program');
    const box = this.canvas && this.canvas.parentElement;
    const main = this.main();
    if (!wrap || !box || !this.host) return;
    const full = document.fullscreenElement === wrap;
    wrap.classList.toggle('scn-program-full', full);
    box.style.transform = '';
    if (full) {
      const k = Math.min(
        (window.innerWidth * 0.94) / box.offsetWidth,
        (window.innerHeight * 0.94) / box.offsetHeight
      );
      box.style.transform = `scale(${k})`;
    }
    if (main && !!main.zoomed !== full) {
      main.zoomed = full;
      this.host.user.ncPaint(main, this.host.wm.active === main);
    }
  }

  /**
   * Redraw the running program in another look.
   * @param {string} look - 'modern', 'dark' or 'classic'
   */
  setLook(look) {
    if (!this.host) return;
    win32SwitchLook(this.host, look);
    if (this.display) {
      this.display.full = true;
      this.display.schedule();
    }
  }
}

/** @returns {number} A 32-bit little-endian value. */
function winkfpLe32(b, at) {
  return (
    (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
  );
}

/** @returns {number} The chip address a flash job means. */
function winkfpFastChip(addr) {
  return addr >= WINKFP_FAST_PROGRAM_OFFSET + WINKFP_FAST_AREAS[0].start &&
    addr <
      WINKFP_FAST_PROGRAM_OFFSET +
        WINKFP_FAST_AREAS[0].start +
        WINKFP_FAST_AREAS[0].len
    ? addr - WINKFP_FAST_PROGRAM_OFFSET
    : addr;
}

/** @returns {?object} The area a flash job's erase opens, if it starts one. */
function winkfpFastArea(addr) {
  const chip = winkfpFastChip(addr);
  return WINKFP_FAST_AREAS.find((a) => a.start === chip) || null;
}

/** A line about the fast flasher in the console and in WebKFP's status bar. */
function winkfpFastNote(text) {
  console.info(`WebKFP fast flasher: ${text}`);
  clearInterval(winkfpCountdown);
  winkfpStatusText(`Fast flasher: ${text}`);
  // a wait counts down on the status line
  const wait = /waiting (\d+) s/.exec(text);
  if (!wait) return;
  const end = Date.now() + Number(wait[1]) * 1000;
  winkfpCountdown = setInterval(() => {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    winkfpStatusText(
      `Fast flasher: ${text.replace(wait[0], `waiting ${left} s`)}`
    );
    if (!left) clearInterval(winkfpCountdown);
  }, 250);
}

/** The status line's running countdown. */
let winkfpCountdown = 0;

/** Control ID of the frame WinKFP paints its progress bar in. */
const WINKFP_PROGRESS_FRAME = 1033;

/**
 * Shows a progress bar over WinKFP's own, or removes it with null.
 * @param {?number} pct - 0 to 100
 */
function winkfpProgressBar(pct) {
  const d = winkfpProgram.display;
  const box = winkfpProgram.canvas && winkfpProgram.canvas.parentElement;
  let bar = box && box.querySelector('.wkfp-fast-progress');
  if (pct === null) {
    if (bar) bar.remove();
    return;
  }
  if (!box || !d) return;
  const find = (w) =>
    w.id === WINKFP_PROGRESS_FRAME && d.wm.visible(w)
      ? w
      : (w.children || []).reduce((f, c) => f || find(c), null);
  const frame = find(d.wm.desktop);
  if (!frame) return;
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'wkfp-fast-progress';
    bar.setAttribute('role', 'progressbar');
    bar.innerHTML = '<div></div><span></span>';
    box.appendChild(bar);
  }
  // the frame's place on screen, in page pixels
  const r = d.wm.windowRect(frame);
  const c = d.canvas.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const sx = c.width / d.vw;
  const sy = c.height / d.vh;
  Object.assign(bar.style, {
    left: `${c.left - b.left + (r.l - d.ox) * sx}px`,
    top: `${c.top - b.top + (r.t - d.oy) * sy}px`,
    width: `${(r.r - r.l) * sx}px`,
    height: `${(r.b - r.t) * sy}px`,
  });
  const n = Math.max(0, Math.min(100, Math.floor(pct)));
  bar.firstChild.style.width = `${n}%`;
  bar.lastChild.textContent = `${n}%`;
  bar.setAttribute('aria-valuenow', String(n));
}

/**
 * Shows text over WebKFP's status bar, or removes it with null. The page draws
 * it, since the program does not repaint while it waits for a job.
 * @param {?string} text
 */
function winkfpStatusText(text) {
  const box = winkfpProgram.canvas && winkfpProgram.canvas.parentElement;
  let line = box && box.querySelector('.wkfp-fast-status');
  if (text === null) {
    clearInterval(winkfpCountdown);
    if (line) line.remove();
    return;
  }
  if (!box) return;
  if (!line) {
    line = document.createElement('div');
    line.className = 'wkfp-fast-status';
    line.setAttribute('role', 'status');
    box.appendChild(line);
  }
  line.textContent = text;
}

/**
 * Why an MS43 erase stays on the stock route, or null.
 * @param {?Uint8Array} erase - the erase job's block buffer
 */
function winkfpFastWhyNot(erase) {
  if (!winkfpFastWanted()) return 'the Developer switch is off';
  if (typeof ms43Fast === 'undefined' || typeof ms43FastBlob === 'undefined')
    return 'the MS43 fast flasher is not in this build';
  if (!erase || erase.length < WINKFP_BLOCK_DATA)
    return 'the erase carried no address';
  const addr = winkfpLe32(erase, WINKFP_BLOCK_ADDR);
  if (!winkfpFastArea(addr))
    return `0x${addr.toString(16)} is not the program or the calibration`;
  const device = webBus && webBus.port && webBus.port.device;
  if (device !== 'ms43-emu')
    return 'fast writes run on the MS43 emulator only, until proven on a car';
  return null;
}

const winkfpProgram = new WinkfpProgram();

/**
 * WebKFP: the original WinKFP program.
 * @returns {void}
 */
function showWinKfp() {
  lastScreen = showWinKfp;
  // leaving the screen never stops the program; during a flash it says so
  const away = (to) => {
    winkfpProgram.onState = null;
    to();
    if (winkfpProgram.programming)
      messageDialog({
        title: 'Flash still running',
        body:
          'WebKFP keeps programming the ECU in the background. Keep this tab ' +
          'open, the cable connected and the ignition on until it finishes. ' +
          'Open WebKFP again to follow it.',
        danger: true,
      });
  };
  setCrumbs([
    { label: 'Vehicles', fn: () => away(showChassis) },
    { label: 'Apps', fn: () => away(showApps) },
    { label: 'WebKFP' },
  ]);
  document.body.classList.add('apps-section');
  sbLeft.textContent = 'webkfp';
  view.innerHTML = '';
  winkfpProgram.setLook(winkfpLook());
  if (typeof programLookSwitch === 'function') programLookSwitch(showWinKfp);
  const leave = () => away(showApps);
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: leave },
    {
      key: 'b',
      label: "BMWeb's WebKFP",
      fn: () => away(showWebKfp),
    },
  ]);
  const wrap = document.createElement('div');
  wrap.className = 'scn-program';
  const box = document.createElement('div');
  box.className = `scn-program-window${winkfpLookClass()}`;
  wrap.appendChild(box);
  view.appendChild(wrap);
  const note = (title, text, bar = '') => {
    box.style.width = '';
    box.style.height = '';
    box.innerHTML = `
      <div class="scn-program-note${winkfpLookClass()}" role="status">
        <div class="scn-program-note-title">${esc(title)}</div>
        <div class="scn-program-note-body${bar ? ' scn-program-note-load' : ''}">${esc(text)}${bar}</div>
      </div>`;
  };
  const loader = scannerProgramLoader(box);
  const render = (state) => {
    if (lastScreen !== showWinKfp) return;
    if (state === 'starting') loader.starting();
    else if (state !== 'loading') loader.done();
    if (state === 'running') {
      box.innerHTML = '';
      winkfpProgram.onEscape = leave;
      winkfpProgram.attach(box);
    } else if (state === 'failed')
      note('WebKFP', `WebKFP could not start: ${winkfpProgram.error}`);
    else if (state === 'off') note('WebKFP', 'WebKFP has closed.');
    else if (!box.querySelector('.scn-program-bar'))
      note('WebKFP', '', SCANNER_PROGRAM_BAR);
  };
  winkfpProgram.onLoad = (f) => loader.arrived(f);
  winkfpProgram.onState = render;
  winkfpProgram.start();
  render(winkfpProgram.state);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { WinkfpProgram, winkfpLook };
