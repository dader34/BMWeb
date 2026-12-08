/**
 * @file Runs the original WinKFP 5.3.1 program in the WebKFP screen, on the
 * x86 engine and Windows layer, with EDIABAS over the app's job runner.
 * - The program pack and its install (C:\EC-APPS\NFS) come from data/winkfp;
 *   an install file is fetched when the program first opens it.
 */

/* exported winkfpProgram, showWinKfp */

/** The program pack's path under the data root. */
const WINKFP_PROGRAM_REL = 'winkfp/program-5.3.1.bin.gz';
/** The install: its file list, where its files are served, and its folder on the program's disk. */
const WINKFP_NFS = {
  manifest: 'winkfp/nfs-manifest.json',
  /** for each PABD, the families that use it */
  develop: 'winkfp/develop.json',
  files: 'data/winkfp/nfs/',
  /** ECU family files: a local copy first, then the mirrors */
  families: ['data/winkfp/sp-daten/'].concat(
    typeof HF_FILES_MIRRORS !== 'undefined'
      ? HF_FILES_MIRRORS.map((u) => `${u}sp-daten/`)
      : []
  ),
  root: 'C:\\EC-APPS\\NFS',
};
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

/** Checks, 100 ms apart, the main window must keep still before it is shown. */
const WINKFP_SETTLE_CHECKS = 3;
/** Exchange limit for one job; a busy module is polled long (~3.5 min). */
const WINKFP_JOB_PASSES = 2048;
/** The cable is given back this long after the last programming job. */
const WINKFP_CLAIM_IDLE_MS = 30000;
/** Jobs of a programming session; the cable is held through them. */
const WINKFP_PROGRAMMING_JOB =
  /^(FLASH_|AIF_SCHREIBEN|AUTHENTISIERUNG_|STEUERGERAETE_RESET|SET_PARAMETER|ACCESS_TIMING_PARAMETER)/i;
/**
 * File menu item, added here, that opens Winkfpt.ini for editing. It takes
 * the About command's number: the menu only enables commands the program
 * handles, and this one is caught before it gets there.
 */
const WINKFP_EDIT_INI = 57664;
/** Wait after an ini edit, for it to be stored, before WebKFP starts again. */
const WINKFP_RESTART_MS = 800;
/** The program's settings file. */
const WINKFP_INI = 'C:\\EC-APPS\\NFS\\BIN\\Winkfpt.ini';
/** File menu's Exit command; the new item goes before it. */
const WINKFP_EXIT = 57665;
/** Menu command that deletes the assembly line data; not offered. */
const WINKFP_DELETE_DATA = 32808;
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
  return typeof inpaScreensNow === 'function' && inpaScreensNow() === 'on'
    ? 'classic'
    : 'modern';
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
    /** a file the program is saving, sent to the browser once written */
    this.saving = null;
    /** the cable, held through a programming session */
    this.claim = null;
    this.idle = 0;
    /** Esc on the program, when no dialog of the page wants it */
    this.onEscape = null;
  }

  /** @private */
  set(state, error = '') {
    this.state = state;
    this.error = error;
    if (this.onState) this.onState(state);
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
    const [gz, manifestBytes, developBytes] = await Promise.all([
      hfFetchFirst(WINKFP_PROGRAM_REL, { as: 'bytes' }),
      hfFetchFirst(WINKFP_NFS.manifest, { as: 'bytes' }),
      hfFetchFirst(WINKFP_NFS.develop, { as: 'bytes' }),
    ]);
    if (!gz || !manifestBytes)
      throw new Error('the WebKFP program or its install is not available');
    const pack = fflate.gunzipSync(gz);
    const headLen = new DataView(pack.buffer, pack.byteOffset, 4).getUint32(
      0,
      true
    );
    const head = JSON.parse(
      new TextDecoder().decode(pack.subarray(4, 4 + headLen))
    );
    const image = pack.subarray(4 + headLen);
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    const develop = developBytes
      ? JSON.parse(new TextDecoder().decode(developBytes))
      : {};
    this.set('starting');

    // a bare engine: memory, CPU, heap and thread block
    const L = SCN_LAYOUT;
    const exec = head.sections.filter((s) => s.exec);
    const mem = new X86Memory(L.memory);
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

    RgbSurface.scale = Math.min(
      3,
      Math.max(1, Math.round(window.devicePixelRatio || 1))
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
    // Open: the browser's file picker; Save: the file goes to the browser
    host.onFileDialog = (req) =>
      req.save
        ? this.saveAs(req)
        : scannerProgramPickFile(host, req, 'C:\\TEMP');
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
    };
    this.fastPaths(host);
    this.mount(host, manifest, develop);
    this.keepSettings(host);
    this.saveOnIdle(host);
    this.batchControlFile(host);
    host.ediabas = { run: (ecu, job, arg) => this.job(ecu, job, arg) };
    win32Boot(host);
    this.host = host;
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

  /** @private Routines run natively: the same effect as the program's code, in one step. */
  fastPaths(host) {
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
    const post = wm.post.bind(wm);
    wm.post = (hwnd, msg, wp, lp, thread) => {
      if (isEdit(msg, wp)) {
        editWanted = true;
        return wm.wake();
      }
      return post(hwnd, msg, wp, lp, thread);
    };
    const send = wm.send.bind(wm);
    wm.send = function* (w, msg, wp, lp) {
      if (isEdit(msg, wp)) {
        editWanted = true;
        return 0;
      }
      return yield* send(w, msg, wp, lp);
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
   * @private The install on the program's disk; a file is fetched when first
   * read. Expert mode takes its files from DATA\develop, which shows the files
   * of the families that use the PABD loaded last.
   */
  mount(host, manifest, develop = {}) {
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
    /** The first URL that answers; the program reads files without waiting. */
    const fetchSync = (urls) => {
      for (const url of urls) {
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
    const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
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
            get data() {
              return n.data;
            },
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
      let cache = null;
      const urls = family
        ? WINKFP_NFS.families.map((b) => b + enc(family))
        : [WINKFP_NFS.files + enc(rel)];
      const change = WINKFP_INI_DEFAULTS[rel];
      const load = () => {
        const data = fetchSync(urls);
        if (!change) return data;
        const t = change(String.fromCharCode(...data));
        return Uint8Array.from(t, (c) => c.charCodeAt(0) & 0xff);
      };
      const node = { name: full, dir: false, attrs: 0x20, time: Date.now() };
      // reading a PABD's script is loading it
      const pabdStem = /^SGDAT\/[^/]+\.ipo$/i.test(rel)
        ? rel.slice(6, -4).toLowerCase()
        : '';
      Object.defineProperty(node, 'data', {
        get: () => {
          if (pabdStem) showFor(pabdStem);
          return cache || (cache = load());
        },
        set: (v) => {
          cache = v;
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

  /** @private A file the program wrote; one it is saving goes to the browser once it settles. */
  written(full) {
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
    const text =
      arg instanceof Uint8Array
        ? String.fromCharCode(...arg)
        : String(arg || '');
    // with no cable EDIABAS answers at once, as a real interface does
    if (typeof webBus === 'undefined' || !webBus.connected)
      throw new Error('IFH-0002: No response from interface');
    await this.provide(ecu);
    const programming =
      WINKFP_PROGRAMMING_JOB.test(job) ||
      (/^DIAGNOSE_MODE$/i.test(job) && /ECUPM/i.test(text));
    if (programming) await this.hold();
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
    }
  }

  /** @private Hold the cable so nothing else sends between flash telegrams. */
  async hold() {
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
   * @param {string} look - 'modern' or 'classic'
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

const winkfpProgram = new WinkfpProgram();

/**
 * WebKFP: the original WinKFP program.
 * @returns {void}
 */
function showWinKfp() {
  lastScreen = showWinKfp;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'WebKFP' },
  ]);
  document.body.classList.add('apps-section');
  sbLeft.textContent = 'webkfp';
  view.innerHTML = '';
  winkfpProgram.setLook(winkfpLook());
  const leave = () => {
    winkfpProgram.onState = null;
    showApps();
  };
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: leave },
    {
      key: 'b',
      label: "BMWeb's WebKFP",
      fn: () => {
        winkfpProgram.onState = null;
        showWebKfp();
      },
    },
  ]);
  const wrap = document.createElement('div');
  wrap.className = 'scn-program';
  const box = document.createElement('div');
  box.className = `scn-program-window${winkfpLook() === 'modern' ? ' scn-program-modern' : ''}`;
  wrap.appendChild(box);
  view.appendChild(wrap);
  const note = (title, text) => {
    box.style.width = '';
    box.style.height = '';
    box.innerHTML = `
      <div class="scn-program-note${winkfpLook() === 'modern' ? ' scn-program-modern' : ''}" role="status">
        <div class="scn-program-note-title">${esc(title)}</div>
        <div class="scn-program-note-body">${esc(text)}</div>
      </div>`;
  };
  const render = (state) => {
    if (lastScreen !== showWinKfp) return;
    if (state === 'running') {
      box.innerHTML = '';
      winkfpProgram.onEscape = leave;
      winkfpProgram.attach(box);
    } else if (state === 'failed')
      note('WebKFP', `WebKFP could not start: ${winkfpProgram.error}`);
    else if (state === 'off') note('WebKFP', 'WebKFP has closed.');
    else note('WebKFP', 'Loading...');
  };
  winkfpProgram.onState = render;
  winkfpProgram.start();
  render(winkfpProgram.state);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { WinkfpProgram, winkfpLook };
