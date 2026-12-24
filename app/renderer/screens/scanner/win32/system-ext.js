/**
 * @file shlwapi, shell32, ole32, oleaut32, version, imm32, oleacc, winmm,
 * msimg32 and gdiplus calls MFC programs make. GDI+ answers that it is not
 * there, so programs draw without it.
 */

/**
 * Install the stand-ins.
 * @param {Win32Host} host
 */
function win32SystemExt(host) {
  const m = host.mem;
  const s = (p) => (p ? host.str(p) : '');
  const fail = (n) => [n, () => 0x80004005];
  host.define('shlwapi.dll', {
    PathFindExtensionA: [
      1,
      (p) => {
        const t = s(p);
        const dot = t.lastIndexOf('.');
        return dot > t.lastIndexOf('\\') ? p + dot : p + t.length;
      },
    ],
    PathFindFileNameA: [
      1,
      (p) => {
        const t = s(p);
        return p + t.lastIndexOf('\\') + 1;
      },
    ],
    PathIsUNCA: [1, (p) => (s(p).startsWith('\\\\') ? 1 : 0)],
    PathStripToRootA: [
      1,
      (p) => {
        const t = s(p);
        host.putStr(p, t.slice(0, 3), 4);
        return 1;
      },
    ],
    PathRemoveFileSpecW: [
      1,
      (p) => {
        const t = host.wstr(p);
        const i = t.lastIndexOf('\\');
        if (i < 0) return 0;
        m.w16(p + 2 * (i === 2 ? 3 : i), 0);
        return 1;
      },
    ],
  });
  // the shell's memory allocator, as the object programs free picked folders with
  host.define('bmweb.shmalloc', {
    QueryInterface: [3, (self, iid, out) => (m.w32(out, self), 0)],
    AddRef: [1, () => 1],
    Release: [1, () => 1],
    Alloc: [2, (self, n) => host.heap.alloc(Math.max(n, 1))],
    Realloc: [3, () => 0],
    Free: [2, (self, p) => (p && host.heap.free(p), 0)],
    GetSize: [2, (self, p) => host.heap.sizeOf(p)],
    DidAlloc: [2, () => 1],
    HeapMinimize: [1, () => 0],
  });
  const shMalloc = host.dataAlloc(4);
  {
    const names = [
      'QueryInterface',
      'AddRef',
      'Release',
      'Alloc',
      'Realloc',
      'Free',
      'GetSize',
      'DidAlloc',
      'HeapMinimize',
    ];
    const table = host.dataAlloc(4 * names.length);
    names.forEach((n, i) =>
      m.w32(table + 4 * i, host.procAddress('bmweb.shmalloc', n))
    );
    m.w32(shMalloc, table);
  }
  /** picked folders: item list address -> path */
  const picked = new Map();
  host.define('shell32.dll', {
    SHGetSpecialFolderLocation: fail(3),
    SHGetPathFromIDListA: [
      2,
      (list, buf) => {
        const path = picked.get(list);
        if (path === undefined) return 0;
        host.putStr(buf, path, 260);
        return 1;
      },
    ],
    SHGetDesktopFolder: fail(1),
    SHGetMalloc: [1, (out) => (m.w32(out, shMalloc), 0)],
    SHGetFileInfoA: [5, () => 0],
    // the page picks the folder through `host.onFolderDialog`
    SHBrowseForFolderA: [
      1,
      function* (info) {
        if (!host.onFolderDialog) return 0;
        const title = m.r32(info + 12) ? s(m.r32(info + 12) >>> 0) : '';
        const res = yield Promise.resolve(host.onFolderDialog({ title }));
        if (!res || !res.path) return 0;
        const list = host.heap.alloc(8);
        picked.set(list, res.path);
        const name = m.r32(info + 8) >>> 0;
        if (name)
          host.putStr(
            name,
            res.path.slice(res.path.lastIndexOf('\\') + 1),
            260
          );
        return list;
      },
    ],
    SHAddToRecentDocs: [2, () => 0],
    SHAppBarMessage: [2, () => 0],
    ExtractIconA: [3, () => 0],
    DragAcceptFiles: [2, () => 0],
    DragFinish: [1, () => 0],
    DragQueryFileA: [4, () => 0],
  });
  host.define('ole32.dll', {
    CoInitialize: [1, () => 0],
    CoInitializeEx: [2, () => 0],
    CoUninitialize: [0, () => 0],
    CoCreateInstance: [5, (c, o, ctx, iid, out) => (m.w32(out, 0), 0x80040154)],
    CoCreateGuid: [
      1,
      (p) => {
        for (let i = 0; i < 16; i++) m.w8(p + i, (Math.random() * 256) | 0);
        return 0;
      },
    ],
    CoTaskMemAlloc: [1, (n) => host.heap.alloc(Math.max(n, 1))],
    CoTaskMemFree: [1, (p) => (p && host.heap.free(p), 0)],
    CoLockObjectExternal: [3, () => 0],
    CreateStreamOnHGlobal: fail(3),
    StringFromCLSID: fail(2),
    OleLockRunning: [3, () => 0],
    OleCreateMenuDescriptor: [2, () => 0],
    OleDestroyMenuDescriptor: [1, () => 0],
    OleTranslateAccelerator: [3, () => 1],
    IsAccelerator: [4, () => 0],
    RegisterDragDrop: [2, () => 0],
    RevokeDragDrop: [1, () => 0],
    DoDragDrop: [4, () => 0x40100],
    OleGetClipboard: fail(1),
    OleDuplicateData: [3, () => 0],
    ReleaseStgMedium: [1, () => 0],
  });
  host.define('oleaut32.dll', {
    SysStringLen: [1, (b) => (b ? m.r32(b - 4) >>> 1 : 0)],
    VarBstrFromDate: [5, () => 0x80020005],
    VariantTimeToSystemTime: [3, () => 0],
    SystemTimeToVariantTime: [2, () => 0],
  });
  // the program's own version resource, for any file name (only it asks)
  const verRes = () => {
    const r = host.res.find(16, 1);
    return r ? host.res.data(r) : null;
  };
  host.define('version.dll', {
    GetFileVersionInfoSizeA: [
      2,
      (p, h) => {
        if (h) m.w32(h, 0);
        const v = verRes();
        return v ? v.size : 0;
      },
    ],
    GetFileVersionInfoA: [
      4,
      (p, h, n, out) => {
        const v = verRes();
        if (!v) return 0;
        m.write(out, m.read(v.at, Math.min(n, v.size)));
        return 1;
      },
    ],
    VerQueryValueA: [
      4,
      (blk, sub, out, len) => {
        const want = s(sub).replace(/^\\+/, '').split('\\').filter(Boolean);
        // walk VS_VERSIONINFO nodes: wLength, wValueLength, wType, szKey, padding, value, children
        const node = (p) => {
          const L = m.r16(p);
          const VL = m.r16(p + 2);
          const type = m.r16(p + 4);
          const key = host.wstr(p + 6);
          let v = (p + 6 + 2 * (key.length + 1) + 3) & ~3;
          const valueBytes = type === 1 ? VL * 2 : VL;
          const kids = (v + valueBytes + 3) & ~3;
          return { p, L, VL, type, key, v, valueBytes, kids, end: p + L };
        };
        let cur = node(blk);
        if (!want.length) {
          m.w32(out, cur.v);
          m.w32(len, cur.VL);
          return 1;
        }
        for (const k of want) {
          let c = cur.kids;
          let hit = null;
          while (c < cur.end) {
            const n = node(c);
            if (!n.L) break;
            if (n.key.toLowerCase() === k.toLowerCase()) {
              hit = n;
              break;
            }
            c = (c + n.L + 3) & ~3;
          }
          if (!hit) return 0;
          cur = hit;
        }
        let at = cur.v;
        let size = cur.VL;
        if (cur.type === 1) {
          // strings are UTF-16 in the resource; the caller asks for ANSI
          const t = cur.VL ? host.wstr(cur.v) : '';
          // a name with no value answers an empty string of length 0
          size = cur.VL ? t.length + 1 : 0;
          at = host.heap.alloc(t.length + 1);
          host.putStr(at, t, t.length + 1);
        }
        m.w32(out, at);
        m.w32(len, size);
        return 1;
      },
    ],
  });
  host.define('imm32.dll', {
    ImmGetContext: [1, () => 0],
    ImmReleaseContext: [2, () => 1],
    ImmGetOpenStatus: [1, () => 0],
  });
  host.define('oleacc.dll', {
    AccessibleObjectFromWindow: fail(4),
    CreateStdAccessibleObject: fail(4),
    LresultFromObject: [3, () => 0],
  });
  host.define('winmm.dll', { PlaySoundA: [3, () => 1] });
  // msimg32 hands its drawing to gdi32
  const gdiApi = (name) => host.apis.get(`gdi32.dll!${name}`).fn;
  host.define('msimg32.dll', {
    TransparentBlt: [
      11,
      function (...a) {
        return gdiApi('GdiTransparentBlt').call(this, ...a);
      },
    ],
    AlphaBlend: [
      11,
      function (...a) {
        return gdiApi('GdiAlphaBlend').call(this, ...a);
      },
    ],
  });
  host.define('comdlg32.dll', {
    GetFileTitleA: [
      3,
      (p, out, n) => (host.putStr(out, s(p).replace(/^.*\\/, ''), n), 0),
    ],
  });
  host.define('winspool.drv', { GetJobA: [6, () => 0] });
  host.define('comctl32.dll', { ImageList_GetIcon: [3, () => 0] });
  // GDI+ answers that it is not there
  const gp = {};
  for (const [name, n] of [
    ['GdiplusStartup', 3],
    ['GdiplusShutdown', 1],
    ['GdipAlloc', 1],
    ['GdipFree', 1],
    ['GdipCreateFromHDC', 2],
    ['GdipDeleteGraphics', 1],
    ['GdipCreateBitmapFromHBITMAP', 3],
    ['GdipCreateBitmapFromStream', 2],
    ['GdipCreateBitmapFromScan0', 6],
    ['GdipDisposeImage', 1],
    ['GdipDrawImageI', 4],
    ['GdipDrawImageRectI', 6],
    ['GdipGetImageWidth', 2],
    ['GdipGetImageHeight', 2],
    ['GdipGetImagePixelFormat', 2],
    ['GdipGetImagePalette', 3],
    ['GdipGetImagePaletteSize', 2],
    ['GdipCloneImage', 2],
    ['GdipBitmapLockBits', 5],
    ['GdipBitmapUnlockBits', 2],
    ['GdipGetImageGraphicsContext', 2],
    ['GdipSetInterpolationMode', 2],
  ])
    gp[name] = [
      n,
      name === 'GdipAlloc' ? () => 0 : name === 'GdipFree' ? () => 0 : () => 18,
    ];
  host.define('gdiplus.dll', gp);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32SystemExt };
