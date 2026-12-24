/**
 * @file Small libraries: shell32 (ShellExecute), winmm timers, winspool,
 * and comdlg32 open/save dialogs, which the page answers through
 * `host.onFileDialog`.
 *
 * - The print dialogs pick the one A4 printer without asking (the browser
 *   asks when the pages arrive); with no `host.onPrint` there is no printer.
 */

/**
 * Install shell32, winmm, winspool and comdlg32 stand-ins.
 * @param {Win32Host} host
 */
function win32Shell(host) {
  const m = host.mem;

  /** @param {number} p OPENFILENAME */
  const fileDialog = function* (p, save) {
    const filterP = m.r32(p + 12) >>> 0;
    const filters = [];
    if (filterP) {
      let at = filterP;
      for (;;) {
        const name = host.str(at);
        if (!name) break;
        at += name.length + 1;
        const spec = host.str(at);
        at += spec.length + 1;
        filters.push({ name, spec });
      }
    }
    const fileP = m.r32(p + 28) >>> 0;
    const req = {
      save,
      title: m.r32(p + 48)
        ? host.str(m.r32(p + 48) >>> 0)
        : save
          ? 'Save As'
          : 'Open',
      filters,
      filterIndex: m.r32(p + 24),
      file: fileP ? host.str(fileP) : '',
      dir: m.r32(p + 44) ? host.str(m.r32(p + 44) >>> 0) : '',
      defExt: m.r32(p + 60) ? host.str(m.r32(p + 60) >>> 0) : '',
      flags: m.r32(p + 52) >>> 0,
      files: host.files,
    };
    m.w32(host.commDlgError, 0);
    if (!host.onFileDialog) return 0;
    const res = yield Promise.resolve(host.onFileDialog(req));
    if (!res || !res.path) return 0;
    let path = res.path;
    if (req.defExt && !/\.[^\\.]+$/.test(path)) path += `.${req.defExt}`;
    const size = m.r32(p + 32);
    if (path.length + 1 > size) {
      m.w32(host.commDlgError, 0x3003);
      return 0;
    }
    host.putStr(fileP, path, size);
    const slash = path.lastIndexOf('\\');
    const dot = path.lastIndexOf('.');
    m.w16(p + 56, slash + 1);
    m.w16(p + 58, dot > slash ? dot + 1 : path.length);
    if (m.r32(p + 36))
      host.putStr(m.r32(p + 36) >>> 0, path.slice(slash + 1), m.r32(p + 40));
    if (res.filterIndex) m.w32(p + 24, res.filterIndex);
    // the dialog leaves the program in the folder that was picked from
    if (!(req.flags & 8) && slash > 1) host.files.cwd = path.slice(0, slash);
    return 1;
  };

  host.commDlgError = host.dataAlloc(4);

  const DEVMODE_SIZE = 156;
  /** A DEVMODEA for the A4 printer, in new memory. */
  const devMode = () => {
    const d = host.heap.alloc(DEVMODE_SIZE);
    m.fill(d, DEVMODE_SIZE, 0);
    host.putStr(d, GDI_PRINTER.name, 32);
    m.w16(d + 32, 0x400);
    m.w16(d + 36, DEVMODE_SIZE);
    m.w32(d + 40, 0x1 | 0x2 | 0x100 | 0x400); // orientation, paper, copies, quality
    m.w16(d + 44, 1); // portrait
    m.w16(d + 46, 9); // A4
    m.w16(d + 54, 1);
    m.w16(d + 58, GDI_PRINTER.dpi);
    return d;
  };
  /** A DEVNAMES naming the printer, in new memory. */
  const devNames = () => {
    const parts = ['winspool', GDI_PRINTER.name, 'BROWSER:'];
    const d = host.heap.alloc(8 + parts.join('\0').length + 1);
    let at = 8;
    parts.forEach((t, i) => {
      m.w16(d + 2 * i, at);
      host.putStr(d + at, t, t.length + 1);
      at += t.length + 1;
    });
    m.w16(d + 6, 1);
    return d;
  };
  /** Fill a dialog's printer settings where the program left them empty. */
  const pickPrinter = (p) => {
    if (!m.r32(p + 8)) m.w32(p + 8, devMode());
    if (!m.r32(p + 12)) m.w32(p + 12, devNames());
  };

  host.define('shell32.dll', {
    ShellExecuteA: [
      6,
      function* (hwnd, verb, file, params) {
        const f = file ? this.str(file) : '';
        // the page opens it and answers with an error number (2: not found),
        // or with a text to show in a window of its own
        const r = this.onShellExecute
          ? this.onShellExecute({
              verb: verb ? this.str(verb) : 'open',
              file: f,
              params: params ? this.str(params) : '',
            })
          : 0;
        if (r && typeof r === 'object') {
          yield* this.textWindow({ ...r, owner: hwnd });
          return 42;
        }
        return r || 42;
      },
    ],
  });
  host.define('winmm.dll', {
    timeGetTime: [
      0,
      function () {
        return this.ticks() >>> 0;
      },
    ],
    timeBeginPeriod: [1, () => 0],
  });
  host.define('winspool.drv', {
    EnumPrintersA: [
      7,
      (flags, name, level, buf, size, needed, count) => {
        if (needed) m.w32(needed, 0);
        if (count) m.w32(count, 0);
        return 1;
      },
    ],
    OpenPrinterA: [
      3,
      (name, out) => {
        if (out) m.w32(out, 0);
        return 0;
      },
    ],
    ClosePrinter: [1, () => 1],
    DocumentPropertiesA: [
      6,
      function (hwnd, printer, name, out, inMode, mode) {
        if (!this.onPrint) return -1;
        if (!mode) return DEVMODE_SIZE;
        if (mode & 2 && out) {
          const d = devMode();
          m.write(out, m.read(d, DEVMODE_SIZE));
          this.heap.free(d);
        }
        return 1;
      },
    ],
  });
  host.define('comdlg32.dll', {
    PrintDlgA: [
      1,
      function (p) {
        if (!this.onPrint) {
          m.w32(this.commDlgError, 0x1008); // no default printer
          return 0;
        }
        pickPrinter(p);
        const flags = m.r32(p + 20);
        if (flags & 0x300) m.w32(p + 16, this.gdi.newPrinterDC());
        m.w16(p + 32, 1);
        return 1;
      },
    ],
    PageSetupDlgA: [
      1,
      function (p) {
        if (!this.onPrint) {
          m.w32(this.commDlgError, 0x1008);
          return 0;
        }
        pickPrinter(p);
        // hundredths of a millimetre, or thousandths of an inch
        const mm = m.r32(p + 16) & 8;
        const k = mm ? 100 : 1000 / 25.4;
        m.w32(p + 20, Math.round(GDI_PRINTER.mmW * k));
        m.w32(p + 24, Math.round(GDI_PRINTER.mmH * k));
        return 1;
      },
    ],
    GetOpenFileNameA: [
      1,
      function* (p) {
        return yield* fileDialog(p, false);
      },
    ],
    GetSaveFileNameA: [
      1,
      function* (p) {
        return yield* fileDialog(p, true);
      },
    ],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32Shell };
