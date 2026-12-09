/**
 * @file Small libraries: shell32 (ShellExecute), winmm timers, winspool
 * (no printers) and comdlg32 open/save dialogs, which the page answers
 * through `host.onFileDialog`.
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
    DocumentPropertiesA: [6, () => -1],
  });
  host.define('comdlg32.dll', {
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
