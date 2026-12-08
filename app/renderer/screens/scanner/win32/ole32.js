/**
 * @file ole32 for programs that bring their own COM libraries: the task
 * allocator, identifiers and their text forms, creating objects from the
 * libraries named in the registry, and memory-backed streams. Also the
 * rest of the registry calls those libraries use to look themselves up.
 *
 * - One apartment, one thread: nothing is marshalled.
 * - An object made here is a block whose first word points at a table of
 *   host hooks; its JavaScript state is kept by address.
 */

/** Result codes. */
const HR = {
  ok: 0,
  false: 1,
  noInterface: 0x80004002 | 0,
  pointer: 0x80004003 | 0,
  fail: 0x80004005 | 0,
  notImpl: 0x80004001 | 0,
  outOfMemory: 0x8007000e | 0,
  invalidArg: 0x80070057 | 0,
  classNotRegistered: 0x80040154 | 0,
  classString: 0x800401f3 | 0,
  noAggregation: 0x80040110 | 0,
  stgInvalidFunction: 0x80030001 | 0,
};

const IID_IUNKNOWN = '00000000-0000-0000-C000-000000000046';

/** Install the calls. */
function win32Ole32(host) {
  const m = host.mem;
  const reg = host.registry;

  // ---- identifiers
  const hex = (v, n) => (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
  /** Text of the identifier at p, without braces. */
  const guidAt = (p) => {
    let s = `${hex(m.r32(p), 8)}-${hex(m.r16(p + 4), 4)}-${hex(m.r16(p + 6), 4)}-`;
    for (let i = 8; i < 16; i++) {
      s += hex(m.r8(p + i), 2);
      if (i === 9) s += '-';
    }
    return s;
  };
  /** Write an identifier from text, with or without braces; false if it is not one. */
  const putGuid = (p, text) => {
    const t =
      /^\{?([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\}?$/i.exec(
        text || ''
      );
    if (!t) return false;
    m.w32(p, parseInt(t[1], 16));
    m.w16(p + 4, parseInt(t[2], 16));
    m.w16(p + 6, parseInt(t[3], 16));
    const tail = t[4] + t[5];
    for (let i = 0; i < 8; i++)
      m.w8(p + 8 + i, parseInt(tail.substr(2 * i, 2), 16));
    return true;
  };
  host.guidAt = guidAt;
  host.putGuid = putGuid;
  const wideOnHeap = (s) => {
    const p = host.heap.alloc(2 * s.length + 2);
    host.putWStr(p, s, s.length + 1);
    return p;
  };
  const regString = (path, name = '') => {
    const key = reg.get(path);
    const v = key && key.values.get(name.toUpperCase());
    if (!v) return null;
    let s = '';
    for (const b of v.data) {
      if (!b) break;
      s += String.fromCharCode(b);
    }
    return s;
  };

  // ---- objects made here
  /** address -> {state, iids} */
  const objects = new Map();
  let classCount = 0;
  /**
   * Make a method table. Each method is [stack arguments after `this`,
   * function(state, ...args)] called with `this` = host.
   * @param {string} name
   * @param {Array<[number, Function]>} methods - after QueryInterface, AddRef, Release
   * @param {string[]} iids - interfaces the object answers to, besides IUnknown
   */
  host.comClass = (name, methods, iids = []) => {
    const id = `${name}#${classCount++}`;
    const all = [
      [
        2,
        function (st, iid, out) {
          const want = guidAt(iid);
          if (want !== IID_IUNKNOWN && !st.iids.includes(want)) {
            m.w32(out, 0);
            return HR.noInterface;
          }
          st.refs++;
          m.w32(out, st.self);
          return 0;
        },
      ],
      [0, (st) => ++st.refs],
      [
        0,
        function (st) {
          if (--st.refs > 0) return st.refs;
          if (st.onFree) st.onFree.call(this, st);
          objects.delete(st.self);
          host.heap.free(st.self);
          return 0;
        },
      ],
      ...methods,
    ];
    const table = {};
    all.forEach(([n, fn], i) => {
      table[`${id}.${i}`] = [
        n + 1,
        function (self, ...args) {
          const st = objects.get(self >>> 0);
          if (!st) return HR.pointer;
          return fn.call(this, st, ...args);
        },
      ];
    });
    host.define('com', table);
    const vt = host.dataAlloc(4 * all.length);
    all.forEach((x, i) =>
      m.w32(vt + 4 * i, host.procAddress('com', `${id}.${i}`))
    );
    return { vt, iids };
  };
  /** Make an object of a class with one reference; returns its address. */
  host.comNew = (cls, state = {}) => {
    const p = host.heap.alloc(8);
    m.w32(p, cls.vt);
    Object.assign(state, { self: p, refs: 1, iids: cls.iids });
    objects.set(p, state);
    return p;
  };
  host.comState = (p) => objects.get(p >>> 0) || null;

  /** Call method `index` of the object at `obj` in the program. Yields. */
  const invoke = (obj, index, args) =>
    host.callback(m.r32(m.r32(obj) + 4 * index), [obj, ...args]);
  host.comInvoke = invoke;
  const release = (obj) => invoke(obj, 2, []);

  // ---- the task allocator
  const mallocClass = host.comClass(
    'IMalloc',
    [
      [1, (st, n) => host.heap.alloc(Math.max(n, 1))],
      [2, (st, p, n) => host.heap.realloc(p, Math.max(n, 1))],
      [
        1,
        (st, p) => {
          if (p) host.heap.free(p);
        },
      ],
      [1, (st, p) => host.heap.sizeOf(p) ?? -1],
      [1, (st, p) => (host.heap.sizeOf(p) === undefined ? 0 : 1)],
      [0, () => 0],
    ],
    ['00000002-0000-0000-C000-000000000046']
  );
  let theMalloc = 0;

  // ---- what a rich-text box offers a control built on it: no embedded
  // objects, so every count is zero
  const richOleClass = host.comClass(
    'IRichEditOle',
    [
      [
        1,
        (st, out) => {
          m.w32(out, 0);
          return HR.notImpl;
        },
      ],
      [0, () => 0],
      [0, () => 0],
      [3, () => HR.invalidArg],
      [1, () => HR.notImpl],
      [3, () => HR.notImpl],
      [2, () => HR.notImpl],
      [2, () => 0],
      [2, () => 0],
      [2, () => 0],
      [1, () => 0],
      [2, () => 0],
      [0, () => 0],
      [1, () => 0],
      [
        3,
        (st, range, how, out) => {
          m.w32(out, 0);
          return HR.notImpl;
        },
      ],
      [3, () => HR.notImpl],
    ],
    ['00020D00-0000-0000-C000-000000000046']
  );
  /** A rich-text box's object interface, with one reference. */
  host.richEditOle = () => host.comNew(richOleClass, {});

  // ---- memory streams
  const IID_ISTREAM = '0000000C-0000-0000-C000-000000000046';
  const streamRoom = (node, n) => {
    if (n <= node.data.length) return;
    const bigger = new Uint8Array(Math.max(n, 2 * node.data.length, 256));
    bigger.set(node.data.subarray(0, node.size));
    node.data = bigger;
  };
  // a stream's state is {node: {data, size}, pos}; streams opened on the
  // same storage element share the node
  const streamClass = host.comClass(
    'IStream',
    [
      // Read(buf, n, *got)
      [
        3,
        (st, buf, n, got) => {
          const nd = st.node;
          const take = Math.max(0, Math.min(n, nd.size - st.pos));
          if (take) m.write(buf, nd.data.subarray(st.pos, st.pos + take));
          st.pos += take;
          if (got) m.w32(got, take);
          return take === n ? 0 : 1;
        },
      ],
      // Write(buf, n, *put)
      [
        3,
        (st, buf, n, put) => {
          const nd = st.node;
          streamRoom(nd, st.pos + n);
          nd.data.set(m.read(buf, n), st.pos);
          st.pos += n;
          nd.size = Math.max(nd.size, st.pos);
          if (put) m.w32(put, n);
          return 0;
        },
      ],
      // Seek(move lo, move hi, origin, *newpos)
      [
        4,
        (st, lo, hi, origin, out) => {
          const by = (lo >>> 0) + (hi | 0) * 0x100000000;
          const from = origin === 0 ? 0 : origin === 1 ? st.pos : st.node.size;
          const to = from + by;
          if (to < 0) return HR.stgInvalidFunction;
          st.pos = to;
          if (out) {
            m.w32(out, to >>> 0);
            m.w32(out + 4, Math.floor(to / 0x100000000));
          }
          return 0;
        },
      ],
      // SetSize(lo, hi)
      [
        2,
        (st, lo) => {
          streamRoom(st.node, lo);
          if (lo > st.node.size) st.node.data.fill(0, st.node.size, lo);
          st.node.size = lo;
          return 0;
        },
      ],
      // CopyTo(dest, n lo, n hi, *read, *written)
      [
        5,
        function* (st, dest, lo, hi, readp, writtenp) {
          const nd = st.node;
          const n = hi ? nd.size - st.pos : Math.min(lo, nd.size - st.pos);
          const buf = host.heap.alloc(Math.max(n, 1));
          m.write(buf, nd.data.subarray(st.pos, st.pos + n));
          st.pos += n;
          const hr = yield invoke(dest, 4, [buf, n, 0]);
          host.heap.free(buf);
          for (const p of [readp, writtenp])
            if (p) {
              m.w32(p, n);
              m.w32(p + 4, 0);
            }
          return hr | 0;
        },
      ],
      [1, () => 0], // Commit
      [0, () => 0], // Revert
      [5, () => 0], // LockRegion
      [5, () => 0], // UnlockRegion
      // Stat(*stat, flags)
      [
        2,
        (st, out, flags) => {
          m.fill(out, 72, 0);
          if (!(flags & 1) && st.name) m.w32(out, wideOnHeap(st.name));
          m.w32(out + 4, 2);
          m.w32(out + 8, st.node.size);
          return 0;
        },
      ],
      // Clone(**out)
      [
        1,
        (st, out) => {
          m.w32(out, host.comNew(streamClass, { node: st.node, pos: st.pos }));
          return 0;
        },
      ],
    ],
    [IID_ISTREAM, '0C733A30-2A1C-11CE-ADE5-00AA0044773D']
  );
  const newNode = (bytes) => ({
    data: bytes ? Uint8Array.from(bytes) : new Uint8Array(0),
    size: bytes ? bytes.length : 0,
  });
  /** A stream over a copy of some bytes. */
  host.newStream = (bytes) =>
    host.comNew(streamClass, { node: newNode(bytes), pos: 0 });
  /** The bytes a stream made here holds. */
  host.streamBytes = (p) => {
    const st = host.comState(p);
    return st && st.node ? st.node.data.subarray(0, st.node.size) : null;
  };

  // ---- storages kept in memory: a tree of named streams and storages
  const STG = {
    fileNotFound: 0x80030002 | 0,
    fileExists: 0x80030050 | 0,
    create: 0x1000,
  };
  const IID_ISTORAGE = '0000000B-0000-0000-C000-000000000046';
  const child = (st, name) => st.dir.kids.get(name.toUpperCase());
  const storageClass = host.comClass(
    'IStorage',
    [
      // CreateStream(name, mode, r1, r2, **out)
      [
        5,
        (st, name, mode, r1, r2, out) => {
          const nm = host.wstr(name);
          const old = child(st, nm);
          if (old && !(mode & STG.create)) return STG.fileExists;
          const e = { name: nm, node: newNode() };
          st.dir.kids.set(nm.toUpperCase(), e);
          m.w32(
            out,
            host.comNew(streamClass, { node: e.node, pos: 0, name: nm })
          );
          return 0;
        },
      ],
      // OpenStream(name, r1, mode, r2, **out)
      [
        5,
        (st, name, r1, mode, r2, out) => {
          const nm = host.wstr(name);
          const e = child(st, nm);
          m.w32(out, 0);
          if (!e || !e.node) return STG.fileNotFound;
          m.w32(
            out,
            host.comNew(streamClass, { node: e.node, pos: 0, name: nm })
          );
          return 0;
        },
      ],
      // CreateStorage(name, mode, r1, r2, **out)
      [
        5,
        (st, name, mode, r1, r2, out) => {
          const nm = host.wstr(name);
          const old = child(st, nm);
          if (old && !(mode & STG.create)) return STG.fileExists;
          const e = { name: nm, dir: { kids: new Map(), clsid: null } };
          st.dir.kids.set(nm.toUpperCase(), e);
          m.w32(out, host.comNew(storageClass, { dir: e.dir, name: nm }));
          return 0;
        },
      ],
      // OpenStorage(name, priority, mode, exclude, r, **out)
      [
        6,
        (st, name, prio, mode, snb, r, out) => {
          const nm = host.wstr(name);
          const e = child(st, nm);
          m.w32(out, 0);
          if (!e || !e.dir) return STG.fileNotFound;
          m.w32(out, host.comNew(storageClass, { dir: e.dir, name: nm }));
          return 0;
        },
      ],
      [4, () => HR.notImpl], // CopyTo
      [4, () => HR.notImpl], // MoveElementTo
      [1, () => 0], // Commit
      [0, () => 0], // Revert
      [4, () => HR.notImpl], // EnumElements
      // DestroyElement(name)
      [
        1,
        (st, name) =>
          st.dir.kids.delete(host.wstr(name).toUpperCase())
            ? 0
            : STG.fileNotFound,
      ],
      // RenameElement(old, new)
      [
        2,
        (st, a, b) => {
          const e = child(st, host.wstr(a));
          if (!e) return STG.fileNotFound;
          st.dir.kids.delete(e.name.toUpperCase());
          e.name = host.wstr(b);
          st.dir.kids.set(e.name.toUpperCase(), e);
          return 0;
        },
      ],
      [4, () => 0], // SetElementTimes
      // SetClass(clsid)
      [
        1,
        (st, clsid) => {
          st.dir.clsid = m.read(clsid, 16);
          return 0;
        },
      ],
      [2, () => 0], // SetStateBits
      // Stat(*stat, flags)
      [
        2,
        (st, out, flags) => {
          m.fill(out, 72, 0);
          if (!(flags & 1)) m.w32(out, wideOnHeap(st.name || ''));
          m.w32(out + 4, 1);
          if (st.dir.clsid) m.write(out + 48, st.dir.clsid);
          return 0;
        },
      ],
    ],
    [IID_ISTORAGE]
  );
  /** storages by file path, so a file written here can be opened again */
  const storageFiles = new Map();
  const openStorage = (name, out, make) => {
    const key = name ? name.toUpperCase() : null;
    let dir = key ? storageFiles.get(key) : null;
    if (!dir) {
      if (!make) {
        m.w32(out, 0);
        return STG.fileNotFound;
      }
      dir = { kids: new Map(), clsid: null };
      if (key) storageFiles.set(key, dir);
    }
    m.w32(out, host.comNew(storageClass, { dir, name: name || '' }));
    return 0;
  };

  // ---- creating objects from registered libraries
  /** Path of the library that serves a class, or null. */
  const serverOf = (clsid) =>
    regString(`HKEY_CLASSES_ROOT\\CLSID\\{${clsid}}\\InprocServer32`);
  /**
   * Ask a class's library for its class object. Yields; returns a result code.
   */
  const classObject = function* (clsidPtr, iidPtr, out) {
    m.w32(out, 0);
    const clsid = guidAt(clsidPtr);
    const path = serverOf(clsid);
    if (host.onCom) host.onCom('class', clsid, path);
    if (!path) return HR.classNotRegistered;
    const mod = yield* host.loadLibrary(path);
    if (!mod) return HR.classNotRegistered;
    const get = host.exportAddress(mod, 'DllGetClassObject');
    if (!get) return HR.classNotRegistered;
    return (yield host.callback(get, [clsidPtr, iidPtr, out])) | 0;
  };
  const IID_ICLASSFACTORY = '00000001-0000-0000-C000-000000000046';
  const IID_IPERSISTSTREAM = '00000109-0000-0000-C000-000000000046';
  /** Make an object of a class. Yields; returns a result code. */
  const createObject = function* (clsid, outer, iid, out) {
    m.w32(out, 0);
    const slot = host.heap.alloc(32);
    putGuid(slot + 8, IID_ICLASSFACTORY);
    let hr = yield* classObject(clsid, slot + 8, slot);
    const factory = m.r32(slot) >>> 0;
    if (hr >= 0 && factory) {
      hr = (yield invoke(factory, 3, [outer, iid, out])) | 0;
      yield release(factory);
    }
    host.heap.free(slot);
    return hr;
  };
  // the font and picture objects every control uses live in oleaut32
  for (const id of ['0BE35203', '0BE35204'])
    reg.set(
      `HKEY_CLASSES_ROOT\\CLSID\\{${id}-8F91-11CE-9DE3-00AA004BB851}\\InprocServer32`,
      '',
      1,
      Uint8Array.from('oleaut32.dll\0', (c) => c.charCodeAt(0))
    );

  host.define('ole32.dll', {
    CoInitialize: [1, () => 0],
    CoInitializeEx: [2, () => 0],
    CoUninitialize: [0, () => 0],
    OleInitialize: [1, () => 0],
    OleUninitialize: [0, () => 0],
    CoGetMalloc: [
      2,
      (ctx, out) => {
        if (!theMalloc) theMalloc = host.comNew(mallocClass, {});
        host.comState(theMalloc).refs++;
        m.w32(out, theMalloc);
        return 0;
      },
    ],
    CoTaskMemAlloc: [1, (n) => host.heap.alloc(Math.max(n, 1))],
    CoTaskMemRealloc: [2, (p, n) => host.heap.realloc(p, Math.max(n, 1))],
    CoTaskMemFree: [
      1,
      (p) => {
        if (p) host.heap.free(p);
      },
    ],
    CoRegisterMessageFilter: [
      2,
      (now, old) => {
        if (old) m.w32(old, 0);
        return 0;
      },
    ],
    CoFreeUnusedLibraries: [0, () => 0],
    CoSetState: [1, () => 0],
    CoLockObjectExternal: [3, () => 0],
    CoDisconnectObject: [2, () => 0],
    CoRegisterClassObject: [
      5,
      (clsid, unk, ctx, flags, cookie) => {
        if (cookie) m.w32(cookie, 1);
        return 0;
      },
    ],
    CoRevokeClassObject: [1, () => 0],
    CoIsOle1Class: [1, () => 0],
    CoCreateGuid: [
      1,
      (p) => {
        for (let i = 0; i < 16; i++)
          m.w8(p + i, Math.floor(Math.random() * 256));
        m.w8(p + 7, (m.r8(p + 7) & 0x0f) | 0x40);
        m.w8(p + 8, (m.r8(p + 8) & 0x3f) | 0x80);
        return 0;
      },
    ],
    StringFromGUID2: [
      3,
      (guid, buf, size) => {
        if (size < 39) return 0;
        host.putWStr(buf, `{${guidAt(guid)}}`, size);
        return 39;
      },
    ],
    StringFromCLSID: [
      2,
      (guid, out) => {
        m.w32(out, wideOnHeap(`{${guidAt(guid)}}`));
        return 0;
      },
    ],
    StringFromIID: [
      2,
      (guid, out) => {
        m.w32(out, wideOnHeap(`{${guidAt(guid)}}`));
        return 0;
      },
    ],
    CLSIDFromString: [
      2,
      (text, out) => {
        const s = host.wstr(text) || '';
        if (putGuid(out, s)) return 0;
        const id = regString(`HKEY_CLASSES_ROOT\\${s}\\CLSID`);
        return id && putGuid(out, id) ? 0 : HR.classString;
      },
    ],
    IIDFromString: [
      2,
      (text, out) => (putGuid(out, host.wstr(text)) ? 0 : HR.invalidArg),
    ],
    CLSIDFromProgID: [
      2,
      (text, out) => {
        const id = regString(`HKEY_CLASSES_ROOT\\${host.wstr(text)}\\CLSID`);
        return id && putGuid(out, id) ? 0 : HR.classString;
      },
    ],
    ProgIDFromCLSID: [
      2,
      (guid, out) => {
        const id = regString(
          `HKEY_CLASSES_ROOT\\CLSID\\{${guidAt(guid)}}\\ProgID`
        );
        m.w32(out, id ? wideOnHeap(id) : 0);
        return id ? 0 : HR.classNotRegistered;
      },
    ],
    CoGetClassObject: [
      5,
      function* (clsid, ctx, server, iid, out) {
        return yield* classObject(clsid, iid, out);
      },
    ],
    CoCreateInstance: [
      5,
      function* (clsid, outer, ctx, iid, out) {
        return yield* createObject(clsid, outer, iid, out);
      },
    ],
    ReadClassStm: [
      2,
      function* (stm, clsid) {
        const got = host.heap.alloc(4);
        m.w32(got, 0);
        const hr = (yield invoke(stm, 3, [clsid, 16, got])) | 0;
        const n = m.r32(got);
        host.heap.free(got);
        return hr < 0 ? hr : n === 16 ? 0 : HR.fail;
      },
    ],
    WriteClassStm: [
      2,
      function* (stm, clsid) {
        return (yield invoke(stm, 4, [clsid, 16, 0])) | 0;
      },
    ],
    // an object kept in a stream as its class followed by its own data
    OleLoadFromStream: [
      3,
      function* (stm, iid, out) {
        m.w32(out, 0);
        const a = host.heap.alloc(48);
        m.w32(a + 32, 0);
        let hr = (yield invoke(stm, 3, [a, 16, a + 32])) | 0;
        if (hr >= 0 && m.r32(a + 32) !== 16) hr = HR.fail;
        putGuid(a + 16, IID_IPERSISTSTREAM);
        if (hr >= 0) hr = yield* createObject(a, 0, a + 16, a + 36);
        const obj = m.r32(a + 36) >>> 0;
        if (hr >= 0 && obj) {
          hr = (yield invoke(obj, 5, [stm])) | 0;
          if (hr >= 0) hr = (yield invoke(obj, 0, [iid, out])) | 0;
          yield release(obj);
        }
        host.heap.free(a);
        return hr;
      },
    ],
    OleSaveToStream: [
      2,
      function* (obj, stm) {
        const a = host.heap.alloc(16);
        let hr = (yield invoke(obj, 3, [a])) | 0;
        if (hr >= 0) hr = (yield invoke(stm, 4, [a, 16, 0])) | 0;
        if (hr >= 0) hr = (yield invoke(obj, 6, [stm, 1])) | 0;
        host.heap.free(a);
        return hr;
      },
    ],
    CreateStreamOnHGlobal: [
      3,
      (hglobal, freeIt, out) => {
        const n = hglobal ? (host.heap.sizeOf(hglobal) ?? 0) : 0;
        m.w32(out, host.newStream(n ? m.read(hglobal, n) : undefined));
        return 0;
      },
    ],
    StgCreateDocfile: [
      4,
      (name, mode, r, out) =>
        openStorage(name ? host.wstr(name) : null, out, true),
    ],
    StgOpenStorage: [
      6,
      (name, prio, mode, snb, r, out) =>
        openStorage(name ? host.wstr(name) : null, out, false),
    ],
    StgIsStorageFile: [
      1,
      (name) =>
        storageFiles.has((host.wstr(name) || '').toUpperCase()) ? 0 : 1,
    ],
    WriteClassStg: [
      2,
      (stg, clsid) => {
        const st = host.comState(stg);
        if (!st || !st.dir) return HR.invalidArg;
        st.dir.clsid = m.read(clsid, 16);
        return 0;
      },
    ],
    ReadClassStg: [
      2,
      (stg, out) => {
        const st = host.comState(stg);
        if (!st || !st.dir) return HR.invalidArg;
        m.write(out, st.dir.clsid || new Uint8Array(16));
        return 0;
      },
    ],
    RegisterDragDrop: [2, () => 0],
    RevokeDragDrop: [1, () => 0],
    OleFlushClipboard: [0, () => 0],
    OleIsCurrentClipboard: [1, () => 1],
    OleSetClipboard: [1, () => 0],
    OleLockRunning: [3, () => 0],
    OleSetContainedObject: [2, () => 0],
    // in-place menus: the container keeps its own menu bar
    OleCreateMenuDescriptor: [
      2,
      (menu, widths) => host.newHandle({ kind: 'olemenu', menu, widths }),
    ],
    OleSetMenuDescriptor: [5, () => 0],
    OleDestroyMenuDescriptor: [
      1,
      (h) => {
        host.closeHandle(h);
        return 0;
      },
    ],
    // linking, monikers, conversion and marshalling: not offered
    OleRegGetMiscStatus: [
      3,
      (clsid, aspect, out) => {
        if (out) m.w32(out, 0);
        return 0x80040154 | 0;
      },
    ],
    OleRegGetUserType: [
      3,
      (clsid, form, out) => {
        if (out) m.w32(out, 0);
        return 0x80040154 | 0;
      },
    ],
    OleGetClipboard: [
      1,
      (out) => {
        if (out) m.w32(out, 0);
        return 0x800401d0 | 0;
      },
    ],
    OleQueryCreateFromData: [1, () => 1],
    OleQueryLinkFromData: [1, () => 1],
    OleDuplicateData: [3, () => 0],
    OleGetIconOfClass: [3, () => 0],
    OleGetAutoConvert: [2, () => 0x80040154 | 0],
    OleDoAutoConvert: [2, () => 0x80040154 | 0],
    WriteFmtUserTypeStg: [3, () => 0],
    GetClassFile: [2, () => 0x800401e4 | 0],
    ...Object.fromEntries(
      [
        ['OleCreate', 7],
        ['OleCreateFromData', 7],
        ['OleCreateFromFile', 8],
        ['OleCreateLink', 7],
        ['OleCreateLinkFromData', 7],
        ['OleCreateLinkToFile', 7],
        ['OleLoad', 4],
        ['OleSave', 3],
        ['OleConvertIStorageToOLESTREAM', 2],
        ['OleConvertOLESTREAMToIStorage', 3],
        ['BindMoniker', 4],
        ['CreateBindCtx', 2],
        ['CreateItemMoniker', 3],
        ['MkParseDisplayName', 4],
        ['GetRunningObjectTable', 2],
        ['CreateDataAdviseHolder', 1],
        ['CreateOleAdviseHolder', 1],
        ['CreateILockBytesOnHGlobal', 3],
        ['StgCreateDocfileOnILockBytes', 4],
        ['StgOpenStorageOnILockBytes', 6],
        ['StgIsStorageILockBytes', 1],
        ['CoMarshalInterface', 6],
        ['CoUnmarshalInterface', 3],
        ['CoMarshalHresult', 2],
        ['CoUnmarshalHresult', 2],
      ].map(([name, n]) => [name, [n, () => 0x80004001 | 0]])
    ),
    DoDragDrop: [4, () => 0x40101],
    OleRun: [1, () => 0],
    OleIsRunning: [1, () => 1],
    IsAccelerator: [4, () => 0],
    OleTranslateAccelerator: [3, () => 1],
    ReleaseStgMedium: [
      1,
      function* (p) {
        const unk = m.r32(p + 8) >>> 0;
        if (unk) yield release(unk);
        else if (m.r32(p) === 1 && m.r32(p + 4)) host.heap.free(m.r32(p + 4));
        m.fill(p, 12, 0);
      },
    ],
  });

  // ---- the registry calls the libraries use on themselves
  const pathOf = (hk, sub) => {
    const base = HKEY_ROOTS[hk >>> 0] || (host.obj(hk, 'regkey') || {}).path;
    if (!base) return null;
    return sub ? `${base}\\${sub}` : base;
  };
  const text = (p, wide) => (p ? (wide ? host.wstr(p) : host.str(p)) : '');
  const open = (wide) =>
    function (hk, sub, out) {
      const path = pathOf(hk, text(sub, wide));
      if (!path) return 6;
      const key = reg.get(path);
      if (host.onRegistry) host.onRegistry('open', path, '', key ? 0 : -1);
      if (!key) return 2;
      m.w32(out, this.newHandle({ kind: 'regkey', path: key.name }));
      return 0;
    };
  const create = (wide) =>
    function (hk, sub, out) {
      const path = pathOf(hk, text(sub, wide));
      if (!path) return 6;
      const [key] = reg.create(path);
      m.w32(out, this.newHandle({ kind: 'regkey', path: key.name }));
      return 0;
    };
  /** Names of the keys directly under a path. */
  const children = (path) => {
    const up = path.toUpperCase() + '\\';
    const out = [];
    for (const [k, key] of reg.keys)
      if (k.startsWith(up) && !k.slice(up.length).includes('\\'))
        out.push(key.name.slice(up.length));
    return out;
  };
  const removeKey = (path) => {
    const up = path.toUpperCase();
    for (const k of [...reg.keys.keys()])
      if (k === up || k.startsWith(up + '\\')) reg.keys.delete(k);
  };
  const putText = (buf, s, wide, size) =>
    wide ? host.putWStr(buf, s, size) : host.putStr(buf, s, size);
  const enumKey = (wide) =>
    function (hk, i, buf, size) {
      const path = pathOf(hk, '');
      if (!path || !reg.get(path)) return 6;
      const names = children(path);
      if (i >= names.length) return 259;
      if (names[i].length + 1 > size) return 234;
      putText(buf, names[i], wide, size);
      return 0;
    };
  const enumKeyEx = (wide) =>
    function (hk, i, buf, sizep) {
      const path = pathOf(hk, '');
      if (!path || !reg.get(path)) return 6;
      const names = children(path);
      if (i >= names.length) return 259;
      if (names[i].length + 1 > m.r32(sizep)) return 234;
      m.w32(sizep, putText(buf, names[i], wide, m.r32(sizep)));
      return 0;
    };
  /** Value bytes as the caller's character width wants them. */
  const valueBytes = (v, wide) => {
    if (!wide || (v.type !== 1 && v.type !== 2)) return v.data;
    const out = new Uint8Array(2 * v.data.length);
    v.data.forEach((b, i) => (out[2 * i] = b));
    return out;
  };
  const queryEx = (wide) =>
    function (hk, name, res, typep, data, sizep) {
      const path = pathOf(hk, '');
      const key = path && reg.get(path);
      if (!key) return 6;
      const nm = text(name, wide);
      const v = key.values.get(nm.toUpperCase());
      if (host.onRegistry) host.onRegistry('query', path, nm, v ? 0 : -1);
      if (!v) return 2;
      const bytes = valueBytes(v, wide);
      if (typep) m.w32(typep, v.type);
      if (!sizep) return data ? 87 : 0;
      const have = m.r32(sizep) >>> 0;
      m.w32(sizep, bytes.length);
      if (!data) return 0;
      if (have < bytes.length) return 234;
      m.write(data, bytes);
      return 0;
    };
  // the default value of a key or of a key under it
  const query = (wide) =>
    function (hk, sub, data, sizep) {
      const path = pathOf(hk, text(sub, wide));
      const key = path && reg.get(path);
      if (host.onRegistry)
        host.onRegistry('query', path || '?', '', key ? 0 : -1);
      if (!key) return 2;
      const v = key.values.get('');
      const bytes = v ? valueBytes(v, wide) : new Uint8Array(wide ? 2 : 1);
      if (!sizep) return 0;
      const have = m.r32(sizep) | 0;
      m.w32(sizep, bytes.length);
      if (!data) return 0;
      if (have < bytes.length) return 234;
      m.write(data, bytes);
      return 0;
    };
  const narrow = (data, size, wide, type) => {
    if (!data) return new Uint8Array(0);
    if (wide && (type === 1 || type === 2)) {
      const out = [];
      for (let i = 0; i + 1 < size; i += 2) out.push(m.r16(data + i) & 0xff);
      if (!out.length || out[out.length - 1]) out.push(0);
      return Uint8Array.from(out);
    }
    let bytes = m.read(data, size);
    if (
      (type === 1 || type === 2) &&
      (!bytes.length || bytes[bytes.length - 1])
    )
      bytes = Uint8Array.from([...bytes, 0]);
    return bytes;
  };
  const setEx = (wide) =>
    function (hk, name, res, type, data, size) {
      const path = pathOf(hk, '');
      if (!path) return 6;
      reg.set(path, text(name, wide), type, narrow(data, size, wide, type));
      return 0;
    };
  const set = (wide) =>
    function (hk, sub, type, data) {
      const path = pathOf(hk, text(sub, wide));
      if (!path) return 6;
      const s = text(data, wide);
      reg.set(
        path,
        '',
        1,
        Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0xff).concat(0))
      );
      return 0;
    };
  const delKey = (wide) =>
    function (hk, sub) {
      const path = pathOf(hk, text(sub, wide));
      if (!path || !reg.get(path)) return 2;
      removeKey(path);
      return 0;
    };
  const delValue = (wide) =>
    function (hk, name) {
      const key = reg.get(pathOf(hk, '') || '');
      if (!key) return 6;
      return key.values.delete(text(name, wide).toUpperCase()) ? 0 : 2;
    };
  const enumValue = (wide) =>
    function (hk, i, name, namep, res, typep, data, sizep) {
      const key = reg.get(pathOf(hk, '') || '');
      if (!key) return 6;
      const v = [...key.values.values()][i];
      if (!v) return 259;
      if (v.name.length + 1 > m.r32(namep)) return 234;
      m.w32(namep, putText(name, v.name, wide, m.r32(namep)));
      if (typep) m.w32(typep, v.type);
      const bytes = valueBytes(v, wide);
      if (sizep) {
        const have = m.r32(sizep) >>> 0;
        m.w32(sizep, bytes.length);
        if (data) {
          if (have < bytes.length) return 234;
          m.write(data, bytes);
        }
      }
      return 0;
    };
  host.define('advapi32.dll', {
    RegOpenKeyA: [3, open(false)],
    RegOpenKeyW: [3, open(true)],
    RegOpenKeyExW: [
      5,
      function (hk, sub, opts, sam, out) {
        return open(true).call(this, hk, sub, out);
      },
    ],
    RegCreateKeyA: [3, create(false)],
    RegCreateKeyW: [3, create(true)],
    RegCreateKeyExW: [
      9,
      function (hk, sub, res, cls, opts, sam, sa, out, disp) {
        if (disp) m.w32(disp, 2);
        return create(true).call(this, hk, sub, out);
      },
    ],
    RegEnumKeyA: [4, enumKey(false)],
    RegEnumKeyW: [4, enumKey(true)],
    RegEnumKeyExA: [8, enumKeyEx(false)],
    RegEnumKeyExW: [8, enumKeyEx(true)],
    RegEnumValueA: [8, enumValue(false)],
    RegEnumValueW: [8, enumValue(true)],
    RegQueryValueExW: [6, queryEx(true)],
    RegQueryValueA: [4, query(false)],
    RegQueryValueW: [4, query(true)],
    RegSetValueA: [5, set(false)],
    RegSetValueW: [5, set(true)],
    RegSetValueExW: [6, setEx(true)],
    RegDeleteKeyA: [2, delKey(false)],
    RegDeleteKeyW: [2, delKey(true)],
    RegDeleteValueA: [2, delValue(false)],
    RegDeleteValueW: [2, delValue(true)],
    RegQueryInfoKeyA: [
      12,
      function (
        hk,
        cls,
        clsn,
        res,
        nsub,
        maxsub,
        maxcls,
        nval,
        maxname,
        maxval
      ) {
        const path = pathOf(hk, '');
        const key = path && reg.get(path);
        if (!key) return 6;
        const names = children(path);
        const vals = [...key.values.values()];
        if (nsub) m.w32(nsub, names.length);
        if (maxsub) m.w32(maxsub, Math.max(0, ...names.map((n) => n.length)));
        if (maxcls) m.w32(maxcls, 0);
        if (nval) m.w32(nval, vals.length);
        if (maxname)
          m.w32(maxname, Math.max(0, ...vals.map((v) => v.name.length)));
        if (maxval)
          m.w32(maxval, Math.max(0, ...vals.map((v) => v.data.length)));
        return 0;
      },
    ],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32Ole32, HR, IID_IUNKNOWN };
