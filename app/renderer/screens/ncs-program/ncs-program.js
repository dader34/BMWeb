/**
 * @file The original NCS Expert program on the x86 engine, shown as BMWeb
 * Coding Tool, with the trace editor built in.
 *
 * - The program and its install come as two packs; nothing else is fetched.
 * - Its EDIABAS jobs run through the app's job runner, on the cable.
 * - The files it keeps (profiles, work files, settings) stay in the browser.
 * - The trace editor reads the program's FSW_PSW.TRC and writes FSW_PSW.MAN
 *   into the program's work folder.
 */

/* exported ncsProgram, showNcsProgram */
/* global WinkfpProgram, winkfpLook, winkfpLookClass,
   SCN_LAYOUT, X86Memory, X86Cpu, X86Heap, ESP, EBP, RgbSurface, Win32Host,
   win32Install, win32Boot, win32Run, scannerProgramPickFile,
   scannerProgramDownload, scannerProgramIcon, scannerProgramKeep, winCharByte, webBus,
   webRunJob, ncsDatenFile, ncsDummyVariant, ncsDummyRows, ncsDummyMan, WS, WS_EX, SWP, moduleFunctions, programLookSwitch, showNcsExpert,
   showChassis, showApps, setCrumbs, setActions, sbLeft, view, esc */

/** The program image, a pack on the data mirrors. */
const NCS_PROGRAM_REL = 'ncs/program-4.0.1.bin.gz';
/** The install's files as one zip. */
const NCS_INSTALL_REL = 'ncs/install-4.0.1.zip';
/** Where the install sits on the program's disk. */
const NCS_ROOT = 'C:\\NCSEXPER';
/** The program's work folder. */
const NCS_WORK = `${NCS_ROOT}\\WORK`;
/** Browser storage for the files the program changed. */
const NCS_KEPT = 'bmweb-ncs-program-files-v1';
/** Files larger than this are not kept. */
const NCS_KEEP_MAX = 200000;
/** Folders whose changed files are kept, and the settings file. */
const NCS_KEEP_IN = [`${NCS_WORK}\\`, `${NCS_ROOT}\\PFL\\`];
const NCS_INI = `${NCS_ROOT}\\BIN\\NCSEXPER.INI`;
/** Instructions run between looks at the page. */
const NCS_SLICE = 2000000;
/** The program's Help menu command ids. */
const NCS_HELP = [57667, 57664];
/** View menu: the trace editor's entry, under the command id of About. */
const NCS_TRACE_EDITOR = 57664;
/** The View menu entry it is put after (FSW-/PSW-Tracefile). */
const NCS_VIEW_FSW_TRACE = 32780;
/** File menu: the work files window, under the command id of Help's Contents. */
const NCS_WORK_FILES = 57667;
/** The File menu entry it is put after (Save Profile as). */
const NCS_FILE_SAVE_AS = 32788;
/**
 * The buttons beside a file name box: the labels that mark such a box, how
 * far a label may sit above or below it, sizes, and the first command id.
 */
const NCS_FILE_BUTTONS = {
  label: /file|datei/i,
  labelRow: 8,
  workW: 52,
  pcW: 40,
  gap: 4,
  firstId: 0x7e00,
};
/** The work files window: client size and control ids. */
const NCS_FILES = { w: 460, h: 330, list: 10, add: 20, save: 21 };
/**
 * The frame asks for shortcut table 2; the program's F-key table is
 * numbered 1.
 */
const NCS_ACCEL = { 2: 1 };
/** Trace files the program shows after reading a control unit. */
const NCS_TRACES = /^(FSW_PSW|NETTODAT)\.TRC$/i;
/**
 * Room on the program's screen left and right of the main window, for
 * dragging its other windows to.
 */
const NCS_SIDE = 360;
const NCS_SCREEN = { width: 1680, height: 768 };
const NCS_WINDOW_AT = '0,1,-1,-1,-1,-1,360,52,1320,631';
/** Room kept around the scaled window, and the smallest scale. */
const NCS_FIT_MARGIN = 24;
const NCS_FIT_MIN = 0.4;
/** The trace editor window: client size, list height, name column, control ids. */
const NCS_EDITOR = {
  w: 760,
  h: 470,
  listH: 292,
  nameCols: 52,
  filter: 10,
  only: 11,
  list: 12,
  combo: 13,
  save: 20,
  download: 21,
};
/** File menu: Load Profile. */
const NCS_LOAD_PROFILE = 32777;
/** The profile loaded at the start. */
const NCS_PROFILE = 'Expert Mode';
/** Waits while the profile is chosen for the user, ms. */
const NCS_PROFILE_WAIT_MS = 8000;
const NCS_STEP_MS = 60;
/** The profile editor's password, and the style of the box it is typed in. */
const NCS_PROFILE_PASSWORD = 'repxet';
const NCS_PASSWORD_BOX = 0x20;
/** The program's own icon in its resources. */
const NCS_APP_ICON = 2;
/** The name the program is shown under. */
const NCS_NAME = 'BMWeb Coding Tool';
const ncsText = (t) =>
  typeof t === 'string'
    ? t.replace(/NCS[- ]?Expert(entool|en-Tool| tool)?/gi, NCS_NAME)
    : t;
/** Error text files the program reads by their German names. */
const NCS_ENGLISH = {
  'COAPIERR.GER': 'COAPIERR.ENG',
  'EDIERROR.GER': 'EDIERROR.ENG',
};

const ncsLatin1 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
};
/** Text as the Windows-1252 bytes the program reads. */
const ncsAnsi = (text) =>
  Uint8Array.from(text, (c) => winCharByte(c.charCodeAt(0)));
const ncsBytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);

class NcsProgram extends WinkfpProgram {
  constructor() {
    super();
    /** called when the program writes its FSW/PSW trace */
    this.onTrace = null;
    /** called when Trace editor is chosen in the program's View menu */
    this.onTraceEditor = null;
  }

  /** @private */
  async boot() {
    this.set('loading');
    const [gz, zip] = await scannerProgramPacks(
      [NCS_PROGRAM_REL, NCS_INSTALL_REL],
      (f) => this.load(f)
    );
    if (!gz || !zip)
      throw new Error(
        `the ${NCS_NAME} program or its install is not available`
      );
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
    this.set('starting');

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
      ...NCS_SCREEN,
    });
    host.bind(head.imports);
    host.dialogKeys = true;
    host.accelNames = NCS_ACCEL;
    host.onFileDialog = (req) =>
      req.save ? this.saveAs(req) : scannerProgramPickFile(host, req, NCS_WORK);
    // files the program opens in a text editor, shown in a window with Save
    host.onShellExecute = (req) => {
      const data =
        (req.file && host.files.readFile(req.file)) || new Uint8Array(0);
      const name = req.file.slice(req.file.lastIndexOf('\\') + 1) || 'Untitled';
      return {
        title: name,
        text: new TextDecoder('windows-1252').decode(data),
        onSave: () => scannerProgramDownload(name, data),
        // a trace of the coding just read opens in the trace editor
        action: NCS_TRACES.test(name)
          ? {
              label: 'Open in &trace editor',
              run: () => this.onTraceEditor && this.onTraceEditor(),
            }
          : undefined,
      };
    };
    // only the program's own icon is replaced; its other pictures stay
    host.iconFilter = (own, name) =>
      name === NCS_APP_ICON ? scannerProgramIcon(own) : null;
    host.textFilter = ncsText;
    // the page shows the main window's area: other windows stay inside it
    host.dragArea = () => {
      const main = this.main();
      if (!main) return null;
      const r = host.wm.windowRect(main);
      const side = this.sideRoom();
      return { l: r.l - side, t: r.t, r: r.r + side, b: r.b };
    };
    // the profile editor's password is filled in and confirmed for the user
    host.onDialog = (dlg) => {
      const box = dlg.children.find(
        (c) => c.cls.name === 'Edit' && c.style & NCS_PASSWORD_BOX
      );
      if (!box) return this.fileButtons(dlg);
      box.text = NCS_PROFILE_PASSWORD;
      host.wm.post(dlg.hwnd, 0x111, 1, 0);
      return null;
    };
    // no Help menu: its file is not in the install
    host.onMenuLoaded = (h) => {
      const prune = (mn) => {
        if (!mn) return;
        mn.items = mn.items.filter(
          (it) =>
            !/^&?(Hilfe|Help|\?)$/i.test(it.text || '') &&
            !NCS_HELP.includes(it.id)
        );
        for (const it of mn.items) if (it.sub) prune(host.menus.menu(it.sub));
        const at = mn.items.findIndex((it) => it.id === NCS_VIEW_FSW_TRACE);
        if (at >= 0)
          mn.items.splice(at + 1, 0, {
            type: 0,
            state: 0,
            id: NCS_TRACE_EDITOR,
            sub: 0,
            text: 'Trace &editor...',
            data: 0,
          });
        const save = mn.items.findIndex((it) => it.id === NCS_FILE_SAVE_AS);
        if (save >= 0)
          mn.items.splice(save + 1, 0, {
            type: 0,
            state: 0,
            id: NCS_WORK_FILES,
            sub: 0,
            text: '&Work files...',
            data: 0,
          });
      };
      prune(host.menus.menu(h));
    };
    /** file buttons added to the program's dialogs, by command id */
    this.fileCommands = {};
    this.pageCommands(host, (id) =>
      id === NCS_TRACE_EDITOR
        ? () => this.onTraceEditor && this.onTraceEditor()
        : id === NCS_WORK_FILES
          ? () => this.filesWindow()
          : this.fileCommands[id]
    );
    // windows the page opens in the program, once it has nothing to do
    host.onIdle = function* () {
      while (this.ncsQueue && this.ncsQueue.length)
        yield* this.ncsQueue.shift()();
    };
    host.ncsQueue = [];
    this.mount(host, install);
    this.keepFiles(host);
    host.files.iniSet(
      NCS_INI,
      'Einstellungen',
      'WindowPosition',
      NCS_WINDOW_AT
    );
    host.ediabas = { run: (ecu, job, arg) => this.job(ecu, job, arg) };
    win32Boot(host);
    this.host = host;
    win32Run(host, head.entry, { slice: NCS_SLICE }).then(
      () => this.set('off'),
      (e) => this.set('failed', String((e && e.message) || e))
    );
    const main = await this.mainWindow();
    if (main) {
      main.noClose = true;
      main.noMove = true;
      main.onZoom = (on) => this.fullScreen(on);
      main.ncDirty = true;
      host.wm.wake();
      await this.loadProfile(main, NCS_PROFILE);
    }
    if (this.state === 'starting') this.set('running');
  }

  /**
   * @private Menu commands the page added go to the page, not the program.
   * @param {object} host
   * @param {(id: number) => ((() => void)|undefined)} command - the page's handler for a command id
   */
  pageCommands(host, command) {
    const wm = host.wm;
    const mine = (msg, wp) => (msg === 0x111 ? command(wp & 0xffff) : null);
    const post = wm.post.bind(wm);
    wm.post = (hwnd, msg, wp, lp, thread) => {
      const run = mine(msg, wp);
      if (!run) return post(hwnd, msg, wp, lp, thread);
      setTimeout(run, 0);
      return wm.wake();
    };
    const send = wm.send.bind(wm);
    wm.send = function* (w, msg, wp, lp) {
      const run = mine(msg, wp);
      if (!run) return yield* send(w, msg, wp, lp);
      setTimeout(run, 0);
      return 0;
    };
  }

  /**
   * @private Two buttons beside each file name box of a program dialog: pick
   * a work file, or bring one in from the computer. Yields.
   * @param {object} dlg
   */
  *fileButtons(dlg) {
    const host = this.host;
    const wm = host.wm;
    const B = NCS_FILE_BUTTONS;
    const boxes = dlg.children.filter(
      (c) =>
        c.cls.name === 'Edit' &&
        c.style & WS.visible &&
        dlg.children.some(
          (l) =>
            l.cls.name === 'Static' &&
            l.style & WS.visible &&
            l.x < c.x &&
            Math.abs(l.y - c.y) <= B.labelRow &&
            B.label.test(l.text)
        )
    );
    if (!boxes.length) return;
    this.fileCommands = {};
    const put = (box, path) =>
      this.inProgram(function* () {
        if (box.destroyed) return;
        const p = host.heap.alloc(path.length + 1);
        host.putStr(p, path, path.length + 1);
        yield* wm.send(box, 0x0c, 0, p);
        host.heap.free(p);
      });
    const extra = B.workW + B.pcW + 3 * B.gap;
    yield* wm.setPos(
      dlg,
      0,
      dlg.x - (extra >> 1),
      dlg.y,
      dlg.w + extra,
      dlg.h,
      SWP.noZOrder | SWP.noActivate
    );
    let id = B.firstId;
    for (const box of boxes) {
      const x = box.x + box.w + B.gap;
      yield* this.control(
        'Button',
        'Work...',
        WS.tabStop,
        x,
        box.y,
        B.workW,
        box.h,
        dlg,
        id
      );
      this.fileCommands[id++] = () =>
        this.pickWorkFile(dlg, (name) => put(box, `${NCS_WORK}\\${name}`));
      yield* this.control(
        'Button',
        'PC...',
        WS.tabStop,
        x + B.workW + B.gap,
        box.y,
        B.pcW,
        box.h,
        dlg,
        id
      );
      this.fileCommands[id++] = () =>
        scannerProgramPickFile(
          host,
          { filters: [], dir: NCS_WORK },
          NCS_WORK
        ).then((got) => got && put(box, got.path));
    }
  }

  /**
   * @private Choose one of the work files in a window.
   * @param {object} owner - the dialog it belongs to
   * @param {(name: string) => void} done
   */
  pickWorkFile(owner, done) {
    const self = this;
    this.inProgram(function* () {
      const host = self.host;
      const wm = host.wm;
      const F = NCS_FILES;
      const m = 11;
      const d = yield* self.window('Choose a work file', F.w, F.h);
      const names = host.files
        .list(NCS_WORK)
        .filter((n) => !n.dir)
        .map((n) => n.name.slice(n.name.lastIndexOf('\\') + 1))
        .sort((a, b) => a.localeCompare(b));
      const list = yield* self.control(
        'ListBox',
        '',
        WS.tabStop | WS.border | WS.vscroll | 1,
        m,
        m,
        F.w - 2 * m,
        F.h - 58,
        d,
        F.list
      );
      list.lb.items = names.map((text) => ({ text, data: 0 }));
      yield* wm.send(list, 0x186, names.length ? 0 : -1, 0);
      const by = F.h - m - 23;
      const ok = yield* self.control(
        'Button',
        'OK',
        WS.tabStop | 1,
        F.w - m - 156,
        by,
        75,
        23,
        d,
        1
      );
      yield* self.control(
        'Button',
        'Cancel',
        WS.tabStop,
        F.w - m - 75,
        by,
        75,
        23,
        d,
        2
      );
      d.dlg.onCommand = function* (id, code) {
        const pick = id === 1 || (id === F.list && code === 2);
        if (!pick && id !== 2) return;
        const name = pick ? names[list.lb.sel] : null;
        if (!d.destroyed) yield* wm.destroy(d);
        if (!owner.destroyed) yield* wm.activate(owner, 1);
        if (name) done(name);
      };
      d.dlg.focus = list;
      d.dlg.defButton = ok;
      yield* wm.show(d, 5);
      yield* wm.activate(d, 1);
      yield* wm.setFocus(list);
    });
  }

  /**
   * The work folder in a window: add a file from the computer, or save one
   * to it.
   */
  filesWindow() {
    const self = this;
    this.inProgram(function* () {
      const host = self.host;
      const wm = host.wm;
      const F = NCS_FILES;
      const m = 11;
      const d = yield* self.window('Work files', F.w, F.h);
      yield* self.control(
        'Static',
        `${NCS_WORK}\\`,
        0,
        m,
        m,
        F.w - 2 * m,
        16,
        d,
        0xffff
      );
      const list = yield* self.control(
        'ListBox',
        '',
        WS.tabStop | WS.border | WS.vscroll | 1,
        m,
        m + 22,
        F.w - 2 * m,
        F.h - 80,
        d,
        F.list
      );
      const by = F.h - m - 23;
      yield* self.control(
        'Button',
        '&Add file...',
        WS.tabStop,
        m,
        by,
        100,
        23,
        d,
        F.add
      );
      yield* self.control(
        'Button',
        '&Save to computer',
        WS.tabStop,
        m + 106,
        by,
        130,
        23,
        d,
        F.save
      );
      const close = yield* self.control(
        'Button',
        'Close',
        WS.tabStop,
        F.w - m - 75,
        by,
        75,
        23,
        d,
        2
      );
      let names = [];
      const fill = function* () {
        const nodes = host.files
          .list(NCS_WORK)
          .filter((n) => !n.dir)
          .map((n) => ({
            name: n.name.slice(n.name.lastIndexOf('\\') + 1),
            size: host.files.sizeOf(n),
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
        names = nodes.map((n) => n.name);
        yield* wm.send(list, 0x184, 0, 0);
        list.lb.items = nodes.map((n) => ({
          text: `${n.name}  (${n.size} bytes)`,
          data: 0,
        }));
        yield* wm.send(list, 0x186, names.length ? 0 : -1, 0);
      };
      d.dlg.onCommand = function* (id, code) {
        if (id === F.add && code === 0) {
          // the new file shows once it is on the program's disk
          scannerProgramPickFile(
            host,
            { filters: [], dir: NCS_WORK },
            NCS_WORK
          ).then((got) => got && !d.destroyed && self.inProgram(fill));
        } else if (id === F.save && code === 0) {
          const name = names[list.lb.sel];
          const data = name && host.files.readFile(`${NCS_WORK}\\${name}`);
          if (data) scannerProgramDownload(name, data);
        } else if (id === F.list && code === 2) {
          // a double click opens the file as text; Save writes it back
          const name = names[list.lb.sel];
          const path = `${NCS_WORK}\\${name}`;
          const data = name && host.files.readFile(path);
          if (!data) return;
          yield* host.textWindow({
            title: name,
            text: new TextDecoder('windows-1252').decode(data),
            owner: d.hwnd,
            onEdit: (text) => {
              host.files.writeFile(
                path,
                Uint8Array.from(text, (c) => winCharByte(c.charCodeAt(0)))
              );
              if (!d.destroyed) self.inProgram(fill);
            },
          });
        } else if (id === 2 && !d.destroyed) yield* wm.destroy(d);
      };
      d.dlg.focus = list;
      d.dlg.defButton = close;
      yield* fill();
      yield* wm.show(d, 5);
      yield* wm.activate(d, 1);
      yield* wm.setFocus(list);
    });
  }

  /**
   * @private Put the install on the program's disk.
   * @param {object} host
   * @param {Object<string, Uint8Array>} install - path in the zip -> bytes
   */
  mount(host, install) {
    const files = host.files;
    files.mkdir(NCS_ROOT);
    for (const d of ['BIN', 'WORK', 'PFL', 'CFGDAT', 'DATEN', 'SGDAT'])
      files.mkdir(`${NCS_ROOT}\\${d}`);
    files.mkdir('C:\\EDIABAS');
    files.mkdir('C:\\EDIABAS\\ECU');
    const english = new Map();
    for (const [rel, data] of Object.entries(install)) {
      const full = `${NCS_ROOT}\\${rel.replace(/\/$/, '').replace(/\//g, '\\')}`;
      if (rel.endsWith('/')) {
        files.mkdir(full);
        continue;
      }
      files.writeFile(full, data);
      const base = rel.slice(rel.lastIndexOf('/') + 1).toUpperCase();
      for (const [ger, eng] of Object.entries(NCS_ENGLISH))
        if (base === eng)
          english.set(`${full.slice(0, full.lastIndexOf('\\'))}\\${ger}`, data);
    }
    for (const [full, data] of english) files.writeFile(full, data);
    Object.assign(host.modules.get(''), {
      name: 'ncsexper.exe',
      path: `${NCS_ROOT}\\BIN\\NCSEXPER.EXE`,
    });
    files.cwd = `${NCS_ROOT}\\BIN`;
  }

  /**
   * @private Put back the files the program changed last time, and store
   * them again whenever it writes one.
   */
  keepFiles(host) {
    const files = host.files;
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(NCS_KEPT) || '{}') || {};
    } catch {
      saved = {};
    }
    for (const [path, text] of Object.entries(saved))
      files.writeFile(path, ncsBytes(String(text)));
    const kept = (up) =>
      up === NCS_INI || NCS_KEEP_IN.some((d) => up.startsWith(d));
    files.onChange = (full) => {
      this.written(full);
      const up = full.toUpperCase();
      if (!kept(up)) return;
      const data = files.readFile(full);
      if (data && data.length <= NCS_KEEP_MAX) saved[up] = ncsLatin1(data);
      else delete saved[up];
      scannerProgramKeep(NCS_KEPT, () => JSON.stringify(saved));
      if (up === `${NCS_WORK}\\FSW_PSW.TRC` && this.onTrace) this.onTrace();
    };
  }

  /**
   * An EDIABAS job from the program, over the app's job runner.
   * @param {string} ecu
   * @param {string} job
   * @param {string|Uint8Array} arg
   * @returns {Promise<{sets: object[]}>}
   */
  async job(ecu, job, arg) {
    const text = arg instanceof Uint8Array ? ncsLatin1(arg) : String(arg || '');
    // with no cable EDIABAS answers at once, as a real interface does
    if (typeof webBus === 'undefined' || !webBus.connected)
      throw new Error('IFH-0002: No response from interface');
    return webRunJob(ecu, job, text, {});
  }

  /** @private Started once the F-key labels are on screen. */
  ready(main) {
    const wm = this.host.wm;
    const label = (w) =>
      (wm.visible(w) && w.cls.name === 'Static' && w.text === 'F1') ||
      w.children.some(label);
    return label(main);
  }

  /**
   * @private Choose a profile in the program's Load Profile window.
   * @param {object} main
   * @param {string} name
   */
  async loadProfile(main, name) {
    const wm = this.host.wm;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const key = (vk, char) => {
      for (const type of ['keydown', 'keyup'])
        wm.input({
          type,
          vk,
          char: type === 'keydown' ? char : null,
          extended: vk === 0x28,
          alt: false,
        });
    };
    const find = () => {
      let hit = null;
      const walk = (w) => {
        if (
          wm.visible(w) &&
          w.cls.name === 'ListBox' &&
          w.lb &&
          w.lb.items.some((i) => i.text === name)
        )
          hit = w;
        w.children.forEach(walk);
      };
      walk(wm.desktop);
      return hit;
    };
    wm.post(main.hwnd, 0x111, NCS_LOAD_PROFILE, 0);
    const until = Date.now() + NCS_PROFILE_WAIT_MS;
    let list = find();
    while (!list && Date.now() < until) {
      await sleep(NCS_STEP_MS);
      list = find();
    }
    if (!list) return;
    const o = wm.clientOrigin(list);
    for (const type of ['mousemove', 'mousedown', 'mouseup'])
      wm.input({ type, x: o.x + 30, y: o.y + 6, button: 0, vkButton: 1 });
    await sleep(NCS_STEP_MS);
    const want = list.lb.items.findIndex((i) => i.text === name);
    while (list.lb.sel < want && Date.now() < until) {
      key(0x28, null);
      await sleep(NCS_STEP_MS);
    }
    key(0x0d, '\r');
    while (find() && Date.now() < until) await sleep(NCS_STEP_MS);
  }

  /** @private Screen pixels of page shown beside the main window, each side. */
  sideRoom() {
    const wrap = this.box && this.box.closest('.scn-program');
    if (!wrap) return 0;
    const k = Number(this.box.style.zoom) || 1;
    const free = (wrap.clientWidth - this.box.offsetWidth * k) / 2 / k;
    return Math.max(0, Math.min(NCS_SIDE, Math.floor(free)));
  }

  /**
   * Show the program in a page element. The picture starts left of the main
   * window, so windows dragged off its sides stay in view.
   * @param {HTMLElement} el
   */
  attach(el) {
    super.attach(el);
    this.display.follow = () => {
      const w = this.main();
      if (!w) return null;
      const r = this.host.wm.windowRect(w);
      return { x: r.l - NCS_SIDE, y: r.t };
    };
    this.canvas.style.marginLeft = `-${NCS_SIDE}px`;
  }

  /** @private The window at its own size, scaled down when the page is smaller. */
  fit() {
    super.fit();
    const main = this.main();
    const wrap = this.box && this.box.closest('.scn-program');
    if (!main || !wrap) return;
    if (!this.fitting) {
      this.fitting = true;
      window.addEventListener('resize', () => this.fit());
    }
    this.box.style.zoom = '';
    if (document.fullscreenElement) return;
    const room = wrap.parentElement.getBoundingClientRect();
    const top = wrap.getBoundingClientRect().top;
    const wide =
      Math.min(room.right, window.innerWidth) - Math.max(room.left, 0);
    const k = Math.min(
      1,
      (wide - NCS_FIT_MARGIN) / main.w,
      (window.innerHeight - top - NCS_FIT_MARGIN) / main.h
    );
    if (k < 1) this.box.style.zoom = String(Math.max(NCS_FIT_MIN, k));
  }

  /** @private Run a window-building routine in the program when it is idle. */
  inProgram(routine) {
    this.host.ncsQueue.push(routine);
    this.host.wm.wake();
  }

  /** @private A window of the program's kind, centred on the main window. Yields. */
  *window(title, clientW, clientH) {
    const host = this.host;
    const wm = host.wm;
    const style = WS.popup | WS.caption | WS.sysMenu | WS.clipSiblings;
    const ex = WS_EX.windowEdge;
    const f = host.user.frame({
      style,
      ex,
      menu: 0,
      scroll: [{ shown: false }, { shown: false }],
    });
    const w = clientW + 2 * (f.b + f.edge);
    const h = clientH + 2 * (f.b + f.edge) + f.caption;
    const main = this.main();
    const r = wm.windowRect(main);
    const d = yield* wm.create({
      ex,
      cls: '#32770',
      name: title,
      style,
      x: Math.max(0, (r.l + r.r - w) >> 1),
      y: Math.max(0, (r.t + r.b - h) >> 1),
      w,
      h,
      parent: main.hwnd,
      menu: 0,
      inst: 0,
      param: 0,
      namePtr: 0,
      clsPtr: 0,
    });
    d.dlg = {};
    return d;
  }

  /** @private A control in a window. Yields. */
  *control(cls, text, style, x, y, w, h, parent, id) {
    const c = yield* this.host.wm.create({
      ex: 0,
      cls,
      name: text,
      style: WS.child | WS.visible | style,
      x,
      y,
      w,
      h,
      parent: parent.hwnd,
      menu: id,
      inst: 0,
      param: 0,
      namePtr: 0,
      clsPtr: 0,
    });
    c.font = this.host.user.menuFont;
    return c;
  }

  /**
   * A message in a window of the program's kind.
   * @param {string} text - lines split with \n
   */
  notice(text) {
    const self = this;
    this.inProgram(function* () {
      const wm = self.host.wm;
      const lines = text.split('\n');
      const w = 470;
      const h = 22 + lines.length * 16 + 50;
      const d = yield* self.window('Trace editor', w, h);
      yield* self.control(
        'Static',
        text,
        0,
        14,
        14,
        w - 28,
        lines.length * 16,
        d,
        0xffff
      );
      const ok = yield* self.control(
        'Button',
        'OK',
        WS.tabStop | 1,
        (w - 75) >> 1,
        h - 34,
        75,
        23,
        d,
        1
      );
      d.dlg.focus = ok;
      d.dlg.defButton = ok;
      d.dlg.onCommand = function* (id) {
        if ((id === 1 || id === 2) && !d.destroyed) yield* wm.destroy(d);
      };
      yield* wm.show(d, 5);
      yield* wm.activate(d, 1);
      yield* wm.setFocus(ok);
    });
  }

  /**
   * The trace editor as one of the program's windows.
   * @param {string} title
   * @param {string} origin - line under the list
   * @param {object[]} rows - from ncsDummyRows
   * @returns {Promise<{button: string, picks: Map<string, string>}|null>} null when cancelled
   */
  traceWindow(title, origin, rows) {
    const self = this;
    return new Promise((resolve) => {
      this.inProgram(function* () {
        const host = self.host;
        const wm = host.wm;
        const E = NCS_EDITOR;
        const picks = new Map();
        const d = yield* self.window(title, E.w, E.h);
        const font = host.newHandle({
          kind: 'font',
          lf: {
            height: -12,
            width: 0,
            escapement: 0,
            weight: 400,
            italic: 0,
            underline: 0,
            strike: 0,
            charset: 0,
            pitch: 1,
            face: 'Courier New',
          },
        });
        const m = 11;
        const wide = E.w - 2 * m;
        yield* self.control(
          'Static',
          'Filter:',
          0,
          m,
          m + 3,
          40,
          16,
          d,
          0xffff
        );
        const filter = yield* self.control(
          'Edit',
          '',
          WS.tabStop | WS.border | 0x80,
          m + 44,
          m,
          280,
          21,
          d,
          E.filter
        );
        const only = yield* self.control(
          'Button',
          '&Changed only',
          WS.tabStop | 3,
          m + 340,
          m,
          110,
          21,
          d,
          E.only
        );
        const count = yield* self.control(
          'Static',
          '',
          2,
          E.w - m - 220,
          m + 3,
          220,
          16,
          d,
          0xffff
        );
        const head = yield* self.control(
          'Static',
          `  ${'Function'.padEnd(E.nameCols)} Set to`,
          0,
          m + 3,
          m + 30,
          wide,
          16,
          d,
          0xffff
        );
        const list = yield* self.control(
          'ListBox',
          '',
          WS.tabStop | WS.border | WS.vscroll | 1,
          m,
          m + 48,
          wide,
          E.listH,
          d,
          E.list
        );
        const below = m + 48 + E.listH + 8;
        const what = yield* self.control(
          'Static',
          '',
          0,
          m,
          below,
          wide,
          16,
          d,
          0xffff
        );
        yield* self.control(
          'Static',
          'Set to:',
          0,
          m,
          below + 27,
          50,
          16,
          d,
          0xffff
        );
        const combo = yield* self.control(
          'ComboBox',
          '',
          WS.tabStop | WS.vscroll | 3,
          m + 54,
          below + 24,
          wide - 54,
          220,
          d,
          E.combo
        );
        yield* self.control(
          'Static',
          origin,
          0,
          m,
          below + 54,
          wide,
          16,
          d,
          0xffff
        );
        const by = E.h - m - 23;
        const cancel = yield* self.control(
          'Button',
          'Cancel',
          WS.tabStop,
          E.w - m - 75,
          by,
          75,
          23,
          d,
          2
        );
        yield* self.control(
          'Button',
          'Save && &download',
          WS.tabStop,
          E.w - m - 75 - 6 - 120,
          by,
          120,
          23,
          d,
          E.download
        );
        yield* self.control(
          'Button',
          '&Save FSW_PSW.MAN',
          WS.tabStop,
          E.w - m - 75 - 12 - 120 - 130,
          by,
          130,
          23,
          d,
          E.save
        );
        for (const c of [head, list, what]) c.font = font;

        const optText = (o) =>
          o.label
            ? `${o.label}  (${o.name})`
            : `${o.name}${o.hex && !/^wert_/i.test(o.name) ? `  = ${o.hex}` : ''}`;
        const option = (r, name) =>
          r.options.find((o) => o.name.toLowerCase() === name.toLowerCase());
        const search = rows.map((r) =>
          `${r.label} ${r.fsw} ${r.options.map((o) => `${o.label} ${o.name}`).join(' ')}`.toLowerCase()
        );
        const line = (r) => {
          const name = picks.get(r.fsw) || r.psw;
          const o = option(r, name);
          const fn = String(r.label || r.fsw);
          return {
            text: `${picks.has(r.fsw) ? '* ' : '  '}${(fn.length > E.nameCols ? `${fn.slice(0, E.nameCols - 1)}~` : fn).padEnd(E.nameCols)} ${o && o.label ? o.label : name}`,
            data: 0,
          };
        };
        const say = (c, text) => {
          c.text = text;
          wm.invalidate(c, null, true, false);
        };
        /** rows in the list, by their index in `rows` */
        let shown = [];
        const chosen = () => rows[shown[list.lb ? list.lb.sel : -1]] || null;
        const showChosen = function* () {
          const r = chosen();
          combo.cb.items = r
            ? r.options.map((o) => ({ text: optText(o), data: 0 }))
            : [];
          const name = r ? picks.get(r.fsw) || r.psw : '';
          yield* wm.send(
            combo,
            0x14e,
            r ? r.options.indexOf(option(r, name)) : -1,
            0
          );
          say(
            what,
            r ? `${r.fsw}   holds ${r.psw}${r.hex ? ` ${r.hex}` : ''}` : ''
          );
        };
        const refresh = function* (keep) {
          const q = String(filter.text || '')
            .trim()
            .toLowerCase();
          const changed = (yield* wm.send(only, 0xf0, 0, 0)) === 1;
          const was = keep ? shown[list.lb.sel] : -1;
          shown = [];
          rows.forEach((r, i) => {
            if ((!q || search[i].includes(q)) && (!changed || picks.has(r.fsw)))
              shown.push(i);
          });
          yield* wm.send(list, 0x184, 0, 0);
          list.lb.items = shown.map((i) => line(rows[i]));
          yield* wm.send(
            list,
            0x186,
            Math.max(shown.length ? 0 : -1, shown.indexOf(was)),
            0
          );
          say(count, `${shown.length} shown, ${picks.size} changed`);
          yield* showChosen();
        };
        const close = function* (button) {
          if (!d.destroyed) yield* wm.destroy(d);
          host.closeHandle(font);
          resolve(button ? { button, picks } : null);
        };
        d.dlg.onCommand = function* (id, code) {
          if (id === E.filter && code === 0x300) yield* refresh(false);
          else if (id === E.only && code === 0) yield* refresh(false);
          else if (id === E.list && code === 1) yield* showChosen();
          else if (id === E.combo && code === 1) {
            const r = chosen();
            const o = r && r.options[combo.cb.sel];
            if (!o) return;
            // the held parameter, or another name for the same data
            if (
              o.name.toLowerCase() === r.psw.toLowerCase() ||
              (r.hex && o.hex === r.hex)
            )
              picks.delete(r.fsw);
            else picks.set(r.fsw, o.name);
            list.lb.items[list.lb.sel] = line(r);
            wm.invalidate(list, null, true, false);
            say(count, `${shown.length} shown, ${picks.size} changed`);
          } else if (id === E.save && code === 0) yield* close('save');
          else if (id === E.download && code === 0) yield* close('download');
          else if (id === 2) yield* close(null);
        };
        d.dlg.focus = filter;
        d.dlg.defButton = cancel;
        yield* refresh(false);
        yield* wm.show(d, 5);
        yield* wm.activate(d, 1);
        yield* wm.setFocus(list);
      });
    });
  }

  /** A work file's text, '' when the program has not written it. */
  workFile(name) {
    const data = this.host && this.host.files.readFile(`${NCS_WORK}\\${name}`);
    return data ? new TextDecoder('windows-1252').decode(data) : '';
  }

  /** The chassis the program has open, '' when none. */
  chassis() {
    const main = this.main();
    if (!main) return '';
    const all = [];
    const walk = (w) => (all.push(w), w.children.forEach(walk));
    walk(main);
    // the value sits right after its label
    const i = all.findIndex(
      (w) => w.cls.name === 'Static' && /^(CHASSIS|BAUREIHE):$/i.test(w.text)
    );
    const m =
      i >= 0 && all[i + 1] ? /^\s*([A-Z0-9]+)/i.exec(all[i + 1].text) : null;
    return m ? m[1].toUpperCase() : '';
  }

  /**
   * Write FSW_PSW.MAN into the program's work folder.
   * @param {string} text
   */
  writeMan(text) {
    this.host.files.writeFile(`${NCS_WORK}\\FSW_PSW.MAN`, ncsAnsi(text));
  }
}

const ncsProgram = new NcsProgram();

/**
 * The trace editor on the program's FSW_PSW.TRC; its changes go to the
 * program's FSW_PSW.MAN.
 * @returns {Promise<void>}
 */
async function ncsProgramTraceEditor() {
  const say = (text) => ncsProgram.notice(text);
  const trc = ncsProgram.workFile('FSW_PSW.TRC');
  if (!trc.trim())
    return say(
      'No control unit has been read yet.\nChoose the control unit (Process ECU), read it (Read ECU),\nthen open the trace editor.'
    );
  const chassis = ncsProgram.chassis();
  const daten = chassis ? await ncsDatenFile(chassis) : null;
  if (!daten || !daten.modules)
    return say(
      chassis
        ? `BMWeb has no coding data for ${chassis}.`
        : 'Choose the chassis first.'
    );
  // the coding file that knows most of the trace is the module it is from
  let best = null;
  for (const [name, entry] of Object.entries(daten.modules)) {
    const v = ncsDummyVariant(entry, chassis, trc);
    if (v && (!best || v.hits > best.v.hits)) best = { name, entry, v };
  }
  if (!best)
    return say(
      `None of the coding files for ${chassis} names the functions in this trace.`
    );
  const fns = await moduleFunctions(
    chassis,
    best.name,
    best.v.ci,
    null,
    best.entry
  );
  const { rows, unknown } = ncsDummyRows(fns, trc);
  if (!rows.length)
    return say('The trace names no function this control unit has.');
  const result = await ncsProgram.traceWindow(
    `Trace editor - ${best.name}.${best.v.key}`,
    `${rows.length} functions from FSW_PSW.TRC${
      unknown.length
        ? `, ${unknown.length} in the trace not in this coding file`
        : ''
    }`,
    rows
  );
  if (!result) return;
  const man = ncsDummyMan(rows, result.picks);
  ncsProgram.writeMan(man.text);
  if (result.button === 'download')
    scannerProgramDownload('FSW_PSW.MAN', ncsAnsi(man.text));
  const n = man.count;
  if (!n) return say('Nothing was changed; FSW_PSW.MAN is empty.');
  return say(
    `FSW_PSW.MAN holds ${n} change${n === 1 ? '' : 's'}.\nTo code the control unit choose the job SG_CODIEREN\n(Change job) and press Execute job.`
  );
}

/**
 * NCS Expert: the original program.
 * @returns {void}
 */
function showNcsProgram() {
  lastScreen = showNcsProgram;
  const away = (to) => {
    ncsProgram.onState = null;
    to();
  };
  setCrumbs([
    { label: 'Vehicles', fn: () => away(showChassis) },
    { label: 'Apps', fn: () => away(showApps) },
    { label: 'Coding' },
  ]);
  document.body.classList.add('apps-section');
  sbLeft.textContent = 'coding';
  view.innerHTML = '';
  ncsProgram.setLook(winkfpLook());
  if (typeof programLookSwitch === 'function')
    programLookSwitch(showNcsProgram);
  const leave = () => away(showApps);
  const wrap = document.createElement('div');
  wrap.className = 'scn-program';
  const box = document.createElement('div');
  box.className = `scn-program-window${winkfpLookClass()}`;
  wrap.appendChild(box);
  view.appendChild(wrap);
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: leave },
    {
      key: 't',
      label: 'Trace editor',
      fn: () => ncsProgramTraceEditor(),
    },
    { key: 'b', label: "BMWeb's coding", fn: () => away(showNcsExpert) },
  ]);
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
    if (lastScreen !== showNcsProgram) return;
    if (state === 'starting') loader.starting();
    else if (state !== 'loading') loader.done();
    if (state === 'running') {
      box.innerHTML = '';
      ncsProgram.onEscape = leave;
      ncsProgram.onTraceEditor = () => ncsProgramTraceEditor();
      ncsProgram.attach(box);
    } else if (state === 'failed') {
      // one that never started gives way to BMWeb's own coding
      if (ncsProgram.canvas)
        note(NCS_NAME, `${NCS_NAME} stopped: ${ncsProgram.error}`);
      else away(showNcsExpert);
    } else if (state === 'off') note(NCS_NAME, `${NCS_NAME} has closed.`);
    else if (!box.querySelector('.scn-program-bar'))
      note(NCS_NAME, '', SCANNER_PROGRAM_BAR);
  };
  ncsProgram.onLoad = (f) => loader.arrived(f);
  ncsProgram.onState = render;
  ncsProgram.start();
  render(ncsProgram.state);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { NcsProgram };
