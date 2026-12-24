/**
 * @file The window manager: window tree and classes, the message queue,
 * timers, input routing, painting and invalidation, activation and focus.
 *
 * - Methods that send messages are generators; use them with `yield*`
 *   from a stand-in.
 * - Window rectangles are kept relative to the parent's client area
 *   (the screen for top-level windows); client rectangles relative to
 *   the window's own corner.
 */

const WS = {
  overlapped: 0,
  popup: 0x80000000,
  child: 0x40000000,
  minimize: 0x20000000,
  visible: 0x10000000,
  disabled: 0x8000000,
  clipSiblings: 0x4000000,
  clipChildren: 0x2000000,
  maximize: 0x1000000,
  caption: 0xc00000,
  border: 0x800000,
  dlgFrame: 0x400000,
  vscroll: 0x200000,
  hscroll: 0x100000,
  sysMenu: 0x80000,
  thickFrame: 0x40000,
  minimizeBox: 0x20000,
  maximizeBox: 0x10000,
  group: 0x20000,
  tabStop: 0x10000,
};

const WS_EX = {
  dlgModalFrame: 1,
  noParentNotify: 4,
  topmost: 8,
  transparent: 0x20,
  toolWindow: 0x80,
  windowEdge: 0x100,
  clientEdge: 0x200,
  contextHelp: 0x400,
  staticEdge: 0x20000,
  appWindow: 0x40000,
};

/** Message numbers. */
const WM = {
  NULL: 0,
  CREATE: 1,
  DESTROY: 2,
  MOVE: 3,
  SIZE: 5,
  ACTIVATE: 6,
  SETFOCUS: 7,
  KILLFOCUS: 8,
  ENABLE: 0xa,
  SETREDRAW: 0xb,
  SETTEXT: 0xc,
  GETTEXT: 0xd,
  GETTEXTLENGTH: 0xe,
  PAINT: 0xf,
  CLOSE: 0x10,
  QUERYENDSESSION: 0x11,
  QUIT: 0x12,
  ERASEBKGND: 0x14,
  SYSCOLORCHANGE: 0x15,
  SHOWWINDOW: 0x18,
  ACTIVATEAPP: 0x1c,
  CANCELMODE: 0x1f,
  SETCURSOR: 0x20,
  MOUSEACTIVATE: 0x21,
  GETMINMAXINFO: 0x24,
  DRAWITEM: 0x2b,
  MEASUREITEM: 0x2c,
  DELETEITEM: 0x2d,
  SETFONT: 0x30,
  GETFONT: 0x31,
  WINDOWPOSCHANGING: 0x46,
  WINDOWPOSCHANGED: 0x47,
  NOTIFY: 0x4e,
  HELP: 0x53,
  CONTEXTMENU: 0x7b,
  STYLECHANGING: 0x7c,
  STYLECHANGED: 0x7d,
  GETICON: 0x7f,
  SETICON: 0x80,
  NCCREATE: 0x81,
  NCDESTROY: 0x82,
  NCCALCSIZE: 0x83,
  NCHITTEST: 0x84,
  NCPAINT: 0x85,
  NCACTIVATE: 0x86,
  GETDLGCODE: 0x87,
  NCMOUSEMOVE: 0xa0,
  NCLBUTTONDOWN: 0xa1,
  NCLBUTTONUP: 0xa2,
  NCLBUTTONDBLCLK: 0xa3,
  NCRBUTTONDOWN: 0xa4,
  NCRBUTTONUP: 0xa5,
  KEYDOWN: 0x100,
  KEYUP: 0x101,
  CHAR: 0x102,
  DEADCHAR: 0x103,
  SYSKEYDOWN: 0x104,
  SYSKEYUP: 0x105,
  SYSCHAR: 0x106,
  INITDIALOG: 0x110,
  COMMAND: 0x111,
  SYSCOMMAND: 0x112,
  TIMER: 0x113,
  HSCROLL: 0x114,
  VSCROLL: 0x115,
  INITMENU: 0x116,
  INITMENUPOPUP: 0x117,
  MENUSELECT: 0x11f,
  MENUCHAR: 0x120,
  ENTERIDLE: 0x121,
  CTLCOLORMSGBOX: 0x132,
  CTLCOLOREDIT: 0x133,
  CTLCOLORLISTBOX: 0x134,
  CTLCOLORBTN: 0x135,
  CTLCOLORDLG: 0x136,
  CTLCOLORSCROLLBAR: 0x137,
  CTLCOLORSTATIC: 0x138,
  MOUSEMOVE: 0x200,
  LBUTTONDOWN: 0x201,
  LBUTTONUP: 0x202,
  LBUTTONDBLCLK: 0x203,
  RBUTTONDOWN: 0x204,
  RBUTTONUP: 0x205,
  RBUTTONDBLCLK: 0x206,
  MBUTTONDOWN: 0x207,
  MBUTTONUP: 0x208,
  MBUTTONDBLCLK: 0x209,
  MOUSEWHEEL: 0x20a,
  PARENTNOTIFY: 0x210,
  ENTERMENULOOP: 0x211,
  EXITMENULOOP: 0x212,
  CAPTURECHANGED: 0x215,
  ENTERSIZEMOVE: 0x231,
  EXITSIZEMOVE: 0x232,
  MOUSELEAVE: 0x2a3,
  CUT: 0x300,
  COPY: 0x301,
  PASTE: 0x302,
  CLEAR: 0x303,
  UNDO: 0x304,
  PRINT: 0x317,
  PRINTCLIENT: 0x318,
  USER: 0x400,
};

/** Hit-test codes. */
const HT = {
  error: -2,
  transparent: -1,
  nowhere: 0,
  client: 1,
  caption: 2,
  sysMenu: 3,
  size: 4,
  menu: 5,
  hscroll: 6,
  vscroll: 7,
  minButton: 8,
  maxButton: 9,
  left: 10,
  right: 11,
  top: 12,
  topLeft: 13,
  topRight: 14,
  bottom: 15,
  bottomLeft: 16,
  bottomRight: 17,
  border: 18,
  close: 20,
};

/** Window class style: save the screen under the window (CS_SAVEBITS). */
const WIN_CS_SAVEBITS = 0x800;

const SWP = {
  noSize: 1,
  noMove: 2,
  noZOrder: 4,
  noRedraw: 8,
  noActivate: 0x10,
  frameChanged: 0x20,
  showWindow: 0x40,
  hideWindow: 0x80,
  noCopyBits: 0x100,
  noOwnerZOrder: 0x200,
  noSendChanging: 0x400,
  noClientSize: 0x800,
  noClientMove: 0x1000,
};

/** Classic Windows colours (COLORREF) by COLOR_* index. */
const WIN_SYSCOLORS = [
  0xc8d0d4, 0xa56e3a, 0x6a240a, 0x808080, 0xc8d0d4, 0xffffff, 0x000000,
  0x000000, 0x000000, 0xffffff, 0xc8d0d4, 0xc8d0d4, 0x808080, 0x6a240a,
  0xffffff, 0xc8d0d4, 0x808080, 0x808080, 0x000000, 0xc8d0d4, 0xffffff,
  0x404040, 0xc8d0d4, 0x000000, 0xe1ffff, 0xb5b5b5, 0x800000, 0xf0caa6,
  0xc0c0c0, 0x6a240a, 0xc8d0d4,
];

/** Metrics by SM_* index. */
function winMetric(i, screen) {
  switch (i) {
    case 0:
    case 16:
    case 61:
    case 78:
      return screen.w;
    case 1:
    case 62:
    case 79:
      return screen.h;
    case 17:
      return screen.h - 19;
    case 2:
    case 3:
    case 20:
    case 21:
    case 9:
    case 10:
      return 16;
    case 4:
      return 19;
    case 5:
    case 6:
      return 1;
    case 7:
    case 8:
      return 3;
    case 11:
    case 12:
    case 13:
    case 14:
      return 32;
    case 15:
      return 19;
    case 19:
      return 1;
    case 23:
      return 0;
    case 28:
      return 112;
    case 29:
      return 27;
    case 30:
    case 31:
      return 18;
    case 32:
    case 33:
      return 4;
    case 34:
      return 112;
    case 35:
      return 27;
    case 36:
    case 37:
      return 4;
    case 43:
      return 3;
    case 45:
    case 46:
      return 2;
    case 49:
    case 50:
      return 16;
    case 51:
      return 13;
    case 52:
      return 15;
    case 53:
      return 12;
    case 54:
      return 15;
    case 55:
    case 56:
      return 18;
    case 57:
    case 58:
      return 160;
    case 59:
      return screen.w + 8;
    case 60:
      return screen.h + 8;
    case 63:
      return 0;
    case 68:
    case 69:
      return 4;
    case 71:
    case 72:
      return 13;
    case 76:
    case 77:
      return 0;
    case 80:
      return 1;
    case 81:
      return 1;
    default:
      return 0;
  }
}

class Win32Window {
  constructor(hwnd, cls) {
    this.hwnd = hwnd;
    this.cls = cls;
    this.style = 0;
    this.ex = 0;
    this.parent = null;
    this.owner = null;
    /** children, topmost first */
    this.children = [];
    this.x = 0;
    this.y = 0;
    this.w = 0;
    this.h = 0;
    this.cl = { l: 0, t: 0, r: 0, b: 0 };
    this.text = '';
    this.id = 0;
    this.menu = 0;
    this.wndProc = cls ? cls.wndProc : 0;
    this.userData = 0;
    this.extra = new DataView(
      new ArrayBuffer(Math.max(cls ? cls.wndExtra : 0, 4))
    );
    this.props = new Map();
    this.upd = [];
    this.erase = false;
    this.ncDirty = false;
    this.internalPaint = false;
    this.scroll = [
      {
        min: 0,
        max: 100,
        page: 0,
        pos: 0,
        track: undefined,
        shown: false,
        disabled: 0,
      },
      {
        min: 0,
        max: 100,
        page: 0,
        pos: 0,
        track: undefined,
        shown: false,
        disabled: 0,
      },
    ];
    this.destroyed = false;
    this.redraw = true;
    this.restore = null;
    this.font = 0;
    /** state for built-in control classes */
    this.ctl = null;
  }
}

class Win32Windows {
  /**
   * @param {Win32Host} host
   * @param {{width?: number, height?: number}} [opts]
   */
  constructor(host, opts = {}) {
    this.host = host;
    this.classes = new Map();
    this.windows = new Map();
    this.nextHwnd = 0x10020;
    host.screen = new RgbSurface(opts.width || 1024, opts.height || 768);
    this.screen = host.screen;
    this.desktop = new Win32Window(0x10010, {
      name: '#32769',
      style: 0,
      wndExtra: 0,
      wndProc: 0,
      background: 2,
    });
    this.desktop.w = this.screen.w;
    this.desktop.h = this.screen.h;
    this.desktop.cl = { l: 0, t: 0, r: this.screen.w, b: this.screen.h };
    this.desktop.style = WS.visible | WS.clipChildren;
    this.windows.set(this.desktop.hwnd, this.desktop);
    this.active = null;
    this.focus = null;
    /** the window already told that it loses the focus it still has */
    this.losing = null;
    this.capture = null;
    this.appActive = false;
    /** whether Alt is down, or was let go, with nothing else pressed */
    this.altAlone = false;
    /** posted messages */
    this.queue = [];
    /** raw mouse and keyboard events from the page */
    this.raw = [];
    this.timers = new Map();
    this.quit = null;
    this.waiters = [];
    this.keys = new Uint8Array(256);
    this.cursorPos = { x: 0, y: 0 };
    this.msgTime = 0;
    this.msgPos = { x: 0, y: 0 };
    this.lastClick = null;
    this.gen = 1;
    this.hooks = [];
    this.caret = null;
    this.cursor = 0;
    this.cursorCount = 0;
    this.drag = null;
    this.trackLeave = null;
    /** called when the screen surface has pixels to show */
    this.onPresent = null;
    this.fillDesktop();
  }

  // ---- lookups and geometry ----------------------------------------------

  win(h) {
    const w = this.windows.get(h >>> 0);
    return w && !w.destroyed ? w : null;
  }

  /** Screen position of a window's top-left corner. */
  origin(w) {
    if (!w.parent || w.parent === this.desktop) return { x: w.x, y: w.y };
    const p = this.clientOrigin(w.parent);
    return { x: p.x + w.x, y: p.y + w.y };
  }

  clientOrigin(w) {
    if (w === this.desktop) return { x: 0, y: 0 };
    const o = this.origin(w);
    return { x: o.x + w.cl.l, y: o.y + w.cl.t };
  }

  /** Window rectangle in screen coordinates. */
  windowRect(w) {
    const o = this.origin(w);
    return { l: o.x, t: o.y, r: o.x + w.w, b: o.y + w.h };
  }

  /** Client rectangle in screen coordinates. */
  clientRect(w) {
    const o = this.clientOrigin(w);
    return {
      l: o.x,
      t: o.y,
      r: o.x + (w.cl.r - w.cl.l),
      b: o.y + (w.cl.b - w.cl.t),
    };
  }

  /** Whether a window and all its ancestors are visible. */
  visible(w) {
    for (let a = w; a && a !== this.desktop; a = a.parent)
      if (!(a.style & WS.visible) || a.destroyed) return false;
    return true;
  }

  topLevel(w) {
    let a = w;
    while (a && a.parent && a.parent !== this.desktop && a.style & WS.child)
      a = a.parent;
    return a;
  }

  isTopLevel(w) {
    return w && w.parent === this.desktop;
  }

  /** Every window under a window (not itself), depth first, parents before children. */
  *descendants(w) {
    for (const c of w.children) {
      yield c;
      yield* this.descendants(c);
    }
  }

  /** Mark that geometry, order or visibility changed. */
  changed() {
    this.gen++;
  }

  /**
   * Corner pixels a top-level window leaves to what is under it, in the
   * modern look, where windows have round corners. Screen rectangles.
   */
  corners(w) {
    if (!this.host.modern || w.parent !== this.desktop || w.style & WS.maximize)
      return [];
    // a program's own popups (menus with drop shadows, tips) keep square corners
    const titled = (w.style & WS.caption) === WS.caption;
    if (!titled && !(w.cls && w.cls.name === '#32768')) return [];
    const R = WIN_MODERN.windowRadius;
    const rc = this.windowRect(w);
    if (rc.r - rc.l < 2 * R || rc.b - rc.t < 2 * R) return [];
    const out = [];
    winModernCornerCut(R).forEach((e, i) => {
      if (!e) return;
      out.push(
        { l: rc.l, t: rc.t + i, r: rc.l + e, b: rc.t + i + 1 },
        { l: rc.r - e, t: rc.t + i, r: rc.r, b: rc.t + i + 1 },
        { l: rc.l, t: rc.b - 1 - i, r: rc.l + e, b: rc.b - i },
        { l: rc.r - e, t: rc.b - 1 - i, r: rc.r, b: rc.b - i }
      );
    });
    return out;
  }

  /** The screen pixels a top-level window covers: its rectangle less its corners. */
  shapeOf(w) {
    let rgn = [this.windowRect(w)];
    for (const c of this.corners(w)) rgn = rgnMinusRect(rgn, c);
    return rgn;
  }

  /** Where a window's children may show: its client rectangle and what its `reach()` adds. */
  showRect(p) {
    const c = this.clientRect(p);
    const more = p.reach ? p.reach() : null;
    if (!more) return c;
    return {
      l: Math.min(c.l, more.l),
      t: Math.min(c.t, more.t),
      r: Math.max(c.r, more.r),
      b: Math.max(c.b, more.b),
    };
  }

  /** The child of a window's `coveredBy` that lies over a screen point, or null. */
  coverAt(w, x, y) {
    const by = w.coveredBy;
    if (!by || !by.reach) return null;
    const s = this.showRect(by);
    if (!(x >= s.l && x < s.r && y >= s.t && y < s.b)) return null;
    return this.childAt(by, x, y);
  }

  /**
   * Visible region of a window in screen coordinates.
   * @param {Win32Window} w
   * @param {{client?: boolean, clipChildren?: boolean, clipSiblings?: boolean}} o
   */
  visRegion(w, o = {}) {
    if (w === this.desktop) {
      let rgn = [{ l: 0, t: 0, r: this.screen.w, b: this.screen.h }];
      if (o.clipChildren)
        for (const c of w.children)
          if (c.style & WS.visible)
            for (const p of this.shapeOf(c)) rgn = rgnMinusRect(rgn, p);
      return rgn;
    }
    if (!this.visible(w)) return [];
    let rgn = [o.client ? this.clientRect(w) : this.windowRect(w)];
    for (let a = w; a.parent && a.parent !== this.desktop; a = a.parent)
      rgn = rgnAndRect(rgn, this.showRect(a.parent));
    rgn = rgnAndRect(rgn, { l: 0, t: 0, r: this.screen.w, b: this.screen.h });
    for (const c of this.corners(this.topLevel(w))) rgn = rgnMinusRect(rgn, c);
    for (let a = w; a.parent; a = a.parent) {
      const top = a.parent === this.desktop;
      if (a.coveredBy && a.coveredBy.reach) {
        const show = this.showRect(a.coveredBy);
        for (const s of a.coveredBy.children) {
          const part =
            s.style & WS.visible && !s.destroyed
              ? rcAnd(this.windowRect(s), show)
              : null;
          if (part) rgn = rgnMinusRect(rgn, part);
        }
      }
      if (!top && !(a.style & WS.clipSiblings) && !(a === w && o.clipSiblings))
        continue;
      for (const s of a.parent.children) {
        if (s === a) break;
        const parts =
          s.style & WS.visible && !s.destroyed
            ? top
              ? this.shapeOf(s)
              : [rcAnd(this.windowRect(s), this.showRect(a.parent))]
            : [];
        for (const part of parts) if (part) rgn = rgnMinusRect(rgn, part);
      }
      if (!rgn.length) break;
    }
    if (o.clipChildren) {
      // a child covers only what its parent's client area lets it show
      const cl = this.clientRect(w);
      for (const c of w.children) {
        const part =
          c.style & WS.visible ? rcAnd(this.windowRect(c), cl) : null;
        if (part) rgn = rgnMinusRect(rgn, part);
      }
    }
    return rgn;
  }

  /** The region a window DC may draw in (gdi32 asks). */
  dcVisible(dc) {
    if (dc.type === 'screen')
      return [{ l: 0, t: 0, r: this.screen.w, b: this.screen.h }];
    const w = this.win(dc.hwnd) || this.desktop;
    if (dc.visGen === this.gen && dc.vis) return dc.vis;
    const clipChildren = dc.clipChildren ?? !!(w.style & WS.clipChildren);
    let rgn = this.visRegion(w, {
      client: dc.client,
      clipChildren,
      clipSiblings: dc.clipSiblings,
    });
    if (dc.paint) rgn = rgnAnd(rgn, dc.paint);
    dc.vis = rgn;
    dc.visGen = this.gen;
    return rgn;
  }

  /** The window under a screen point, by z-order only (no hit testing). */
  childAt(parent, x, y) {
    for (const c of parent.children) {
      if (!(c.style & WS.visible) || c.destroyed) continue;
      const r = this.windowRect(c);
      if (x >= r.l && x < r.r && y >= r.t && y < r.b) return c;
    }
    return null;
  }

  /**
   * The deepest window under a screen point, asking each candidate's hit
   * test, as WindowFromPoint does. Yields.
   * @returns {Generator<any, {w: Win32Window | null, ht: number}>}
   */
  *fromPoint(x, y) {
    let list = this.desktop.children;
    let found = null;
    let ht = HT.nowhere;
    for (;;) {
      let hit = null;
      for (const c of list) {
        if (!(c.style & WS.visible) || c.destroyed) continue;
        const r = this.windowRect(c);
        // a workspace is also hit where one of its windows shows past it
        const past =
          !(x >= r.l && x < r.r && y >= r.t && y < r.b) &&
          !!c.reach &&
          !!this.childAt(c, x, y);
        if (!past && !(x >= r.l && x < r.r && y >= r.t && y < r.b)) continue;
        if (c.parent !== this.desktop) {
          const pc = this.showRect(c.parent);
          if (!(x >= pc.l && x < pc.r && y >= pc.t && y < pc.b)) continue;
        }
        if (c.style & WS.disabled && c.parent !== this.desktop) continue;
        if (this.coverAt(c, x, y)) continue;
        const h = past
          ? HT.client
          : (yield* this.send(
              c,
              WM.NCHITTEST,
              0,
              ((y & 0xffff) << 16) | (x & 0xffff)
            )) | 0;
        if (h === HT.transparent) continue;
        hit = c;
        ht = h;
        break;
      }
      if (!hit) return { w: found, ht: found ? ht : HT.nowhere };
      found = hit;
      if (ht !== HT.client) return { w: found, ht };
      list = hit.children;
    }
  }

  // ---- classes ------------------------------------------------------------

  /** Register a class; returns its atom or 0 if the name is taken. */
  registerClass(c) {
    const k = c.name.toLowerCase();
    if (this.classes.has(k) && !this.classes.get(k).builtin) return 0;
    c.atom = this.host.atoms.add(c.name);
    c.extra = new DataView(new ArrayBuffer(Math.max(c.clsExtra || 0, 4)));
    this.classes.set(k, c);
    return c.atom;
  }

  findClass(nameOrAtom) {
    if (typeof nameOrAtom === 'number') {
      const n = this.host.atoms.name(nameOrAtom);
      return n ? this.classes.get(n.toLowerCase()) || null : null;
    }
    return this.classes.get(nameOrAtom.toLowerCase()) || null;
  }

  // ---- messages -----------------------------------------------------------

  /** Send a message to a window and return its result. Yields. */
  *send(w, msg, wp = 0, lp = 0) {
    if (!w || w.destroyed) return 0;
    if (w === this.desktop) return 0;
    return (
      (yield this.host.callback(w.wndProc, [
        w.hwnd,
        msg,
        wp >>> 0,
        lp >>> 0,
      ])) >>> 0
    );
  }

  /**
   * Queue a message for a window, or with no window for a thread (the
   * current one unless `thread` is given).
   */
  post(hwnd, msg, wp, lp, thread) {
    this.queue.push({
      hwnd: hwnd >>> 0,
      msg: msg >>> 0,
      wp: wp >>> 0,
      lp: lp >>> 0,
      time: this.host.ticks(),
      pt: { ...this.cursorPos },
      thread: hwnd ? undefined : (thread ?? this.threadId()),
    });
    this.wake();
  }

  /** The running thread's id; the main thread's when the program has no others. */
  threadId() {
    const t = this.host.threads;
    return t ? t.current.id : 0x104;
  }

  /** @private Whether a queued message belongs to the running thread. */
  mine(m) {
    const me = this.threadId();
    if (m.thread !== undefined) return m.thread === me;
    const w = this.win(m.hwnd);
    return (w ? w.thread || 0x104 : 0x104) === me;
  }

  /** Let a waiting GetMessage or WaitMessage look again. */
  wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  /** A promise for the next reason to look at the queue. */
  waitAny() {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      const next = this.nextTimerDue();
      if (next !== null) {
        const ms = Math.max(0, next - this.host.ticks());
        setTimeout(() => this.wake(), Math.min(ms, 0x7fffffff));
      }
      if (this.onIdle) this.onIdle();
    });
  }

  nextTimerDue() {
    let best = null;
    for (const t of this.timers.values())
      if (best === null || t.next < best) best = t.next;
    return best;
  }

  /** @private Whether a message passes a GetMessage filter. */
  static pass(m, hwnd, lo, hi, wm) {
    if (hwnd === 0xffffffff) {
      if (m.hwnd) return false;
    } else if (hwnd && m.hwnd !== hwnd) {
      const w = wm.win(m.hwnd);
      if (!w) return false;
      let ok = false;
      for (let a = w; a; a = a.parent) if (a.hwnd === hwnd) ok = true;
      if (!ok) return false;
    }
    if (lo || hi) {
      if (m.msg < lo || m.msg > hi) return false;
    }
    return true;
  }

  /**
   * Take the next message passing a filter, as PeekMessage with PM_REMOVE
   * (or without, `remove` false). Yields; returns the message or null.
   */
  *take(hwnd, lo, hi, remove) {
    const root = hwnd ? this.win(hwnd) : this.desktop;
    if (!root && hwnd !== 0xffffffff) return null;
    for (let i = 0; i < this.queue.length; i++) {
      const m = this.queue[i];
      if (!this.mine(m)) continue;
      if (!Win32Windows.pass(m, hwnd, lo, hi, this)) continue;
      if (remove) this.queue.splice(i, 1);
      this.msgTime = m.time;
      this.msgPos = m.pt;
      return m;
    }
    // input, timers and quitting are the main thread's
    if (this.threadId() !== 0x104) return null;
    if (this.quit) {
      const q = this.quit;
      if (remove) this.quit = null;
      return {
        hwnd: 0,
        msg: WM.QUIT,
        wp: q.code,
        lp: 0,
        time: this.host.ticks(),
        pt: this.cursorPos,
      };
    }
    while (this.raw.length) {
      const ev = this.raw[0];
      // working an event out sends messages, and the program may look for input
      // again meanwhile; the event is worked out once
      if (ev.cooking) break;
      ev.cooking = true;
      const m = yield* this.cook(ev);
      ev.cooking = false;
      if (this.raw[0] !== ev) continue;
      if (m === null) {
        this.raw.shift();
        continue;
      }
      if (!Win32Windows.pass(m, hwnd, lo, hi, this)) break;
      if (remove) {
        this.raw.shift();
        this.commitInput(ev, m);
        if (ev.type === 'keydown') {
          this.lastKeyChar = { time: m.time, vk: ev.vk, char: ev.char };
          // focus rectangles show once the keyboard has been used
          this.focusCues = true;
        }
      }
      this.msgTime = m.time;
      this.msgPos = m.pt;
      return m;
    }
    if (root && ((!lo && !hi) || (lo <= WM.PAINT && hi >= WM.PAINT))) {
      const p = this.paintCandidate(root);
      if (p) {
        if (p.ncDirty && !p.upd.length && !p.internalPaint) {
          p.ncDirty = false;
          yield* this.send(p, WM.NCPAINT, 1, 0);
          return yield* this.take(hwnd, lo, hi, remove);
        }
        return {
          hwnd: p.hwnd,
          msg: WM.PAINT,
          wp: 0,
          lp: 0,
          time: this.host.ticks(),
          pt: this.cursorPos,
        };
      }
    }
    if (root && ((!lo && !hi) || (lo <= WM.TIMER && hi >= WM.TIMER))) {
      const now = this.host.ticks();
      for (const [k, t] of this.timers) {
        if (t.next > now) continue;
        const m = { hwnd: t.hwnd, msg: WM.TIMER };
        if (!Win32Windows.pass(m, hwnd, lo, hi, this)) continue;
        if (remove) {
          t.next = now + t.ms;
          this.timers.delete(k);
          this.timers.set(k, t);
        }
        return {
          hwnd: t.hwnd,
          msg: WM.TIMER,
          wp: t.id,
          lp: t.proc,
          time: now,
          pt: this.cursorPos,
        };
      }
    }
    return null;
  }

  /** @private First window needing paint, parents before children. */
  paintCandidate(root) {
    const need = (w) =>
      (w.upd.length || w.ncDirty || w.internalPaint) && this.visible(w);
    if (root !== this.desktop && need(root)) return root;
    for (const w of this.descendants(root)) if (need(w)) return w;
    return null;
  }

  // ---- input --------------------------------------------------------------

  /** Queue a mouse or keyboard event from the page. */
  input(ev) {
    this.raw.push({ ...ev, time: this.host.ticks() });
    this.wake();
  }

  /**
   * Turn a raw event into the message GetMessage would return, sending
   * hit tests, WM_MOUSEACTIVATE and WM_SETCURSOR on the way. Yields.
   * Returns null when the event produces no message.
   */
  *cook(ev) {
    const pt = { x: ev.x ?? this.cursorPos.x, y: ev.y ?? this.cursorPos.y };
    if (ev.cooked) return ev.cooked;
    if (ev.type === 'keydown' || ev.type === 'keyup') {
      // a character typed with the Mac's Option key is no Alt keystroke
      const alt = !ev.typed && (!!(this.keys[0x12] & 0x80) || ev.alt);
      const target = this.focus || this.active;
      if (!target) return null;
      const sys = alt || (!this.focus && ev.vk !== undefined);
      const msg =
        ev.type === 'keydown'
          ? sys
            ? WM.SYSKEYDOWN
            : WM.KEYDOWN
          : sys
            ? WM.SYSKEYUP
            : WM.KEYUP;
      const scan = WIN_SCANCODES[ev.vk] || 0;
      let lp = 1 | (scan << 16);
      if (ev.extended) lp |= 1 << 24;
      if (alt) lp |= 1 << 29;
      if (ev.type === 'keydown' && this.keys[ev.vk] & 0x80) lp |= 1 << 30;
      if (ev.type === 'keyup') lp |= (1 << 30) | (1 << 31);
      ev.cooked = {
        hwnd: target.hwnd,
        msg,
        wp: ev.vk,
        lp: lp >>> 0,
        time: ev.time,
        pt,
        char: ev.char,
      };
      return ev.cooked;
    }
    // mouse
    let target = this.capture;
    let ht = HT.client;
    if (!target) {
      const r = yield* this.fromPoint(pt.x, pt.y);
      target = r.w;
      ht = r.ht;
    }
    if (!target) {
      this.cursorPos = pt;
      return null;
    }
    // the page follows the pointer over things it drew
    if (ev.type === 'mousemove' && this.host.onMouse)
      this.host.onMouse(target, 'mousemove', pt);
    // the page may take a click on something it drew (host.onMouse returns true)
    if (
      (ev.type === 'mousedown' || ev.type === 'mouseup') &&
      !this.capture &&
      this.host.onMouse &&
      this.host.onMouse(target, ev.type, pt)
    ) {
      this.cursorPos = pt;
      return null;
    }
    const top = this.topLevel(target);
    const btnDown = ev.type === 'mousedown';
    if (btnDown && top && top.style & WS.disabled) {
      if (this.onBeep) this.onBeep();
      return null;
    }
    if (
      btnDown &&
      !this.capture &&
      top &&
      top !== this.active &&
      this.isTopLevel(top)
    ) {
      const ma = yield* this.send(
        target,
        WM.MOUSEACTIVATE,
        top.hwnd,
        (ht & 0xffff) | (WM_BUTTON_MSG[ev.button][0] << 16)
      );
      if (ma === 1 || ma === 2 || !ma) yield* this.activate(top, 2);
      if (ma === 4 || ma === 2) return null;
    } else if (btnDown && !this.capture && top === this.active) {
      // a press inside a document window still asks, so that it becomes the current one
      let doc = target;
      while (doc && !(doc.ex & 0x40)) doc = doc.parent;
      if (doc) {
        const ma = yield* this.send(
          target,
          WM.MOUSEACTIVATE,
          top.hwnd,
          (ht & 0xffff) | (WM_BUTTON_MSG[ev.button][0] << 16)
        );
        if (ma === 4 || ma === 2) return null;
      }
    }
    const nc = !this.capture && ht !== HT.client;
    const msgDown = WM_BUTTON_MSG[ev.button || 0];
    let msg;
    if (ev.type === 'mousemove') msg = nc ? WM.NCMOUSEMOVE : WM.MOUSEMOVE;
    else if (ev.type === 'wheel') msg = WM.MOUSEWHEEL;
    else if (btnDown) {
      msg = msgDown[0];
      const dbl = target.cls && target.cls.style & 8;
      const lc = this.lastClick;
      if (
        lc &&
        lc.hwnd === target.hwnd &&
        lc.button === ev.button &&
        ev.time - lc.time < 500 &&
        Math.abs(lc.x - pt.x) <= 2 &&
        Math.abs(lc.y - pt.y) <= 2 &&
        (dbl || nc)
      ) {
        msg = msgDown[2];
        this.lastClick = null;
      } else
        this.lastClick = {
          hwnd: target.hwnd,
          button: ev.button,
          time: ev.time,
          x: pt.x,
          y: pt.y,
        };
    } else msg = msgDown[1];
    if (nc && msg !== WM.MOUSEWHEEL) msg = msg - WM.MOUSEMOVE + WM.NCMOUSEMOVE;
    if (msg !== WM.MOUSEWHEEL && !this.capture) {
      yield* this.send(
        target,
        WM.SETCURSOR,
        target.hwnd,
        (ht & 0xffff) |
          ((ev.type === 'mousemove' ? WM.MOUSEMOVE : msgDown[0]) << 16)
      );
    }
    let wp;
    let lp;
    if (msg === WM.MOUSEWHEEL) {
      // over something with a scroll bar the wheel moves it a line, as a click on its arrow does
      const bar = ev.axis === 'x' ? WS.hscroll : WS.vscroll;
      let sw = target;
      while (sw && sw !== this.desktop && !(sw.style & bar)) sw = sw.parent;
      if (sw && sw !== this.desktop) {
        ev.cooked = {
          hwnd: sw.hwnd,
          msg: ev.axis === 'x' ? WM.HSCROLL : WM.VSCROLL,
          wp: ev.delta > 0 ? 0 : 1,
          lp: 0,
          time: ev.time,
          pt,
        };
        return ev.cooked;
      }
      if (ev.axis === 'x') return null;
      wp = ((ev.delta & 0xffff) << 16) | this.mouseKeys(ev);
      lp = ((pt.y & 0xffff) << 16) | (pt.x & 0xffff);
      const f = this.focus || target;
      ev.cooked = {
        hwnd: f.hwnd,
        msg,
        wp: wp >>> 0,
        lp: lp >>> 0,
        time: ev.time,
        pt,
      };
      return ev.cooked;
    }
    if (nc) {
      wp = ht & 0xffff;
      lp = ((pt.y & 0xffff) << 16) | (pt.x & 0xffff);
    } else {
      const c = this.clientOrigin(target);
      wp = this.mouseKeys(ev);
      lp = (((pt.y - c.y) & 0xffff) << 16) | ((pt.x - c.x) & 0xffff);
    }
    ev.cooked = {
      hwnd: target.hwnd,
      msg,
      wp: wp >>> 0,
      lp: lp >>> 0,
      time: ev.time,
      pt,
      ht,
    };
    return ev.cooked;
  }

  /** @private MK_* flags after an event. */
  mouseKeys(ev) {
    const k = this.keys;
    let f = 0;
    const down = (vk) =>
      vk === ev.vkButton ? ev.type === 'mousedown' : k[vk] & 0x80;
    if (down(1)) f |= 1;
    if (down(2)) f |= 2;
    if (k[0x10] & 0x80 || ev.shift) f |= 4;
    if (k[0x11] & 0x80 || ev.ctrl) f |= 8;
    if (down(4)) f |= 0x10;
    return f;
  }

  /** @private Update key state and the cursor once a message is removed. */
  commitInput(ev, m) {
    this.cursorPos = m.pt;
    if (ev.type === 'keydown' && ev.vk === 0x12) {
      const other = (this.keys[0x10] | this.keys[0x11]) & 0x80;
      if (!(this.keys[0x12] & 0x80)) this.altAlone = !other;
    } else if (ev.type === 'keydown' || ev.type === 'mousedown')
      this.altAlone = false;
    if (ev.type === 'keydown')
      this.keys[ev.vk] = 0x80 | ((this.keys[ev.vk] & 1) ^ 1);
    else if (ev.type === 'keyup') this.keys[ev.vk] &= 1;
    else if (ev.type === 'mousedown')
      this.keys[ev.vkButton] = 0x80 | ((this.keys[ev.vkButton] & 1) ^ 1);
    else if (ev.type === 'mouseup') this.keys[ev.vkButton] &= 1;
    if (ev.shift !== undefined)
      this.keys[0x10] = ev.shift ? this.keys[0x10] | 0x80 : this.keys[0x10] & 1;
    if (ev.ctrl !== undefined)
      this.keys[0x11] = ev.ctrl ? this.keys[0x11] | 0x80 : this.keys[0x11] & 1;
    if (ev.alt !== undefined && ev.type !== 'keydown' && ev.type !== 'keyup')
      this.keys[0x12] = ev.alt ? this.keys[0x12] | 0x80 : this.keys[0x12] & 1;
  }

  // ---- timers ---------------------------------------------------------------

  setTimer(hwnd, id, ms, proc) {
    const key = `${hwnd}:${id}`;
    const now = this.host.ticks();
    ms = Math.max(ms >>> 0, 10);
    this.timers.set(key, { hwnd, id, ms, proc, next: now + ms });
    this.wake();
    return id || 1;
  }

  killTimer(hwnd, id) {
    return this.timers.delete(`${hwnd}:${id}`);
  }

  // ---- painting -------------------------------------------------------------

  /** Fill the screen where no window covers it. */
  fillDesktop(rc = { l: 0, t: 0, r: this.screen.w, b: this.screen.h }) {
    let rgn = [rc];
    for (const c of this.desktop.children)
      if (c.style & WS.visible && !c.destroyed)
        rgn = rgnMinusRect(rgn, this.windowRect(c));
    rasterFill(this.screen, rgn, rc, solidColor(WIN_SYSCOLORS[1]));
    this.present();
  }

  /** Tell the page that pixels changed. */
  present() {
    if (this.onPresent && this.screen.dirty) this.onPresent();
  }

  /**
   * Add a client-area rectangle to a window's update region.
   * @param {Win32Window} w
   * @param {{l, t, r, b} | null} rc - client coordinates; null for all of it
   * @param {boolean} erase
   * @param {boolean} children - also invalidate children under it
   */
  invalidate(w, rc, erase, children) {
    if (!w || w.destroyed) return;
    const cw = w.cl.r - w.cl.l;
    const ch = w.cl.b - w.cl.t;
    const area = rc
      ? rcAnd(rc, { l: 0, t: 0, r: cw, b: ch })
      : cw > 0 && ch > 0
        ? { l: 0, t: 0, r: cw, b: ch }
        : null;
    if (area) {
      w.upd = rgnOrRect(w.upd, area);
      if (erase) w.erase = true;
    }
    if (children && area) {
      const co = this.clientOrigin(w);
      for (const c of w.children) {
        if (!(c.style & WS.visible)) continue;
        const wr = this.windowRect(c);
        const sr = rcAnd(wr, {
          l: co.x + area.l,
          t: co.y + area.t,
          r: co.x + area.r,
          b: co.y + area.b,
        });
        if (!sr) continue;
        const cc = this.clientOrigin(c);
        // the frame repaints only when the rectangle reaches it
        if (
          sr.l < cc.x ||
          sr.t < cc.y ||
          sr.r > cc.x + c.cl.r - c.cl.l ||
          sr.b > cc.y + c.cl.b - c.cl.t
        )
          c.ncDirty = true;
        this.invalidate(
          c,
          { l: sr.l - cc.x, t: sr.t - cc.y, r: sr.r - cc.x, b: sr.b - cc.y },
          erase,
          true
        );
      }
    }
    if (w.upd.length) this.wake();
  }

  /** Invalidate everything under a screen rectangle, frames included. */
  invalidateScreen(rc) {
    this.changed();
    this.fillDesktop(rc);
    const walk = (list) => {
      for (const c of list) {
        if (!(c.style & WS.visible) || c.destroyed) continue;
        const wr = this.windowRect(c);
        const sr = rcAnd(wr, rc);
        if (!sr) {
          if (c.reach && rcAnd(this.showRect(c), rc)) walk(c.children);
          continue;
        }
        const cc = this.clientOrigin(c);
        // the frame repaints only when the rectangle reaches it
        if (
          sr.l < cc.x ||
          sr.t < cc.y ||
          sr.r > cc.x + c.cl.r - c.cl.l ||
          sr.b > cc.y + c.cl.b - c.cl.t
        )
          c.ncDirty = true;
        this.invalidate(
          c,
          { l: sr.l - cc.x, t: sr.t - cc.y, r: sr.r - cc.x, b: sr.b - cc.y },
          true,
          false
        );
        walk(c.children);
      }
    };
    walk(this.desktop.children);
    this.wake();
  }

  /** Remove a client rectangle (or all) from the update region. */
  validate(w, rc) {
    w.beganPaint = true;
    if (!rc) {
      w.upd = [];
      w.erase = false;
      w.internalPaint = false;
    } else w.upd = rgnMinusRect(w.upd, rc);
  }

  /** Send WM_PAINT now to a window (and children) that need it. Yields. */
  *updateNow(w, children = true) {
    if (!w || w.destroyed || !this.visible(w)) return;
    if (w.ncDirty && w !== this.desktop) {
      w.ncDirty = false;
      yield* this.send(w, WM.NCPAINT, 1, 0);
    }
    if (w !== this.desktop && (w.upd.length || w.internalPaint))
      yield* this.send(w, WM.PAINT, 0, 0);
    if (children)
      for (const c of [...w.children].reverse()) yield* this.updateNow(c, true);
  }

  // ---- window state -----------------------------------------------------------

  /** Move a window in its parent's z-order. */
  zOrder(w, after) {
    const sib = w.parent.children;
    const i = sib.indexOf(w);
    if (i >= 0) sib.splice(i, 1);
    const topmost = (x) => x.ex & WS_EX.topmost;
    if (after === 0 || after === -1 >>> 0) {
      if (after === -1 >>> 0) w.ex |= WS_EX.topmost;
      let k = 0;
      if (!topmost(w)) while (k < sib.length && topmost(sib[k])) k++;
      sib.splice(k, 0, w);
    } else if (after === 1) sib.push(w);
    else if (after === -2 >>> 0) {
      w.ex &= ~WS_EX.topmost;
      let k = 0;
      while (k < sib.length && topmost(sib[k])) k++;
      sib.splice(k, 0, w);
    } else {
      const a = this.win(after);
      const k = a ? sib.indexOf(a) : -1;
      sib.splice(k < 0 ? 0 : k + 1, 0, w);
    }
    this.changed();
  }

  /**
   * SetWindowPos. Yields.
   * @returns {Generator<any, boolean>}
   */
  *setPos(w, after, x, y, cx, cy, flags) {
    const host = this.host;
    const m = host.mem;
    if (!w || w === this.desktop) return false;
    if (w.style & WS.visible && flags & SWP.showWindow)
      flags &= ~SWP.showWindow;
    if (!(w.style & WS.visible) && flags & SWP.hideWindow)
      flags &= ~SWP.hideWindow;
    if (x === w.x && y === w.y) flags |= SWP.noMove;
    if (cx === w.w && cy === w.h) flags |= SWP.noSize;
    if (!(flags & SWP.noSendChanging)) {
      const wp = host.heap.alloc(28);
      [w.hwnd, after, x, y, cx, cy, flags].forEach((v, i) =>
        m.w32(wp + 4 * i, v)
      );
      yield* this.send(w, WM.WINDOWPOSCHANGING, 0, wp);
      after = m.r32(wp + 4) >>> 0;
      x = m.r32(wp + 8);
      y = m.r32(wp + 12);
      cx = m.r32(wp + 16);
      cy = m.r32(wp + 20);
      flags = m.r32(wp + 24) >>> 0;
      host.heap.free(wp);
    }
    if (flags & SWP.noMove) {
      x = w.x;
      y = w.y;
    }
    if (flags & SWP.noSize) {
      cx = w.w;
      cy = w.h;
    }
    cx = Math.max(cx, 0);
    cy = Math.max(cy, 0);
    const wasVisible = this.visible(w);
    const oldRect = this.windowRect(w);
    // CS_SAVEBITS: keep the screen under a top-level window while it shows
    const saveBits =
      this.isTopLevel(w) && w.cls && w.cls.style & WIN_CS_SAVEBITS;
    const geomChange = !(flags & SWP.noMove && flags & SWP.noSize);
    let client = {
      l: w.cl.l,
      t: w.cl.t,
      r: w.cl.r - w.w + cx,
      b: w.cl.b - w.h + cy,
    };
    if (!(flags & SWP.noSize) || flags & SWP.frameChanged)
      client = yield* this.calcClient(w, x, y, cx, cy, true);
    // Windows adds these so WM_SIZE / WM_MOVE go out only when the client area changed
    const oldCl = w.cl;
    if (
      client.r - client.l === oldCl.r - oldCl.l &&
      client.b - client.t === oldCl.b - oldCl.t
    )
      flags |= SWP.noClientSize;
    if (x + client.l === w.x + oldCl.l && y + client.t === w.y + oldCl.t)
      flags |= SWP.noClientMove;
    w.x = x;
    w.y = y;
    w.w = cx;
    w.h = cy;
    w.cl = client;
    if (!(flags & SWP.noZOrder) && w.parent) this.zOrder(w, after);
    if (flags & SWP.showWindow) w.style |= WS.visible;
    if (flags & SWP.hideWindow) w.style &= ~WS.visible;
    this.changed();
    const nowVisible = this.visible(w);
    if (!(flags & SWP.noRedraw)) {
      if (
        wasVisible &&
        (geomChange || flags & SWP.hideWindow || !(flags & SWP.noZOrder))
      ) {
        // put back what was under it until the windows there repaint
        if (w.under && !nowVisible) rasterRestore(this.screen, w.under);
        w.under = null;
        this.invalidateScreen(oldRect);
      }
      if (saveBits && nowVisible && !wasVisible)
        w.under = rasterSave(this.screen, this.windowRect(w));
      if (
        nowVisible &&
        (geomChange ||
          flags & (SWP.showWindow | SWP.frameChanged) ||
          !(flags & SWP.noZOrder))
      ) {
        const nr = this.windowRect(w);
        this.invalidateScreen(nr);
        w.ncDirty = true;
        this.invalidate(w, null, true, true);
      }
    }
    // hidden without activation, a window stays the active one
    if (
      flags & SWP.hideWindow &&
      !(flags & SWP.noActivate) &&
      this.active === w
    )
      yield* this.activateNext(w);
    if (
      nowVisible &&
      flags & SWP.showWindow &&
      this.isTopLevel(w) &&
      !(flags & SWP.noActivate)
    )
      yield* this.activate(w, 1);
    const wp = host.heap.alloc(28);
    [w.hwnd, after, x, y, cx, cy, flags].forEach((v, i) =>
      m.w32(wp + 4 * i, v)
    );
    yield* this.send(w, WM.WINDOWPOSCHANGED, 0, wp);
    host.heap.free(wp);
    return true;
  }

  /** @private Ask a window for its client area. Yields. */
  *calcClient(w, x, y, cx, cy, change) {
    const host = this.host;
    const m = host.mem;
    const blk = host.heap.alloc(64);
    [x, y, x + cx, y + cy].forEach((v, i) => m.w32(blk + 4 * i, v));
    if (change) {
      [w.x, w.y, w.x + w.w, w.y + w.h].forEach((v, i) =>
        m.w32(blk + 16 + 4 * i, v)
      );
      [w.x + w.cl.l, w.y + w.cl.t, w.x + w.cl.r, w.y + w.cl.b].forEach((v, i) =>
        m.w32(blk + 32 + 4 * i, v)
      );
      m.w32(blk + 48, 0);
    }
    yield* this.send(w, WM.NCCALCSIZE, change ? 1 : 0, blk);
    const l = m.r32(blk) - x;
    const t = m.r32(blk + 4) - y;
    const r = m.r32(blk + 8) - x;
    const b = m.r32(blk + 12) - y;
    host.heap.free(blk);
    return { l, t, r: Math.max(l, r), b: Math.max(t, b) };
  }

  isAncestor(a, w) {
    for (let p = w.parent; p; p = p.parent) if (p === a) return true;
    return false;
  }

  /** ShowWindow. Yields; returns whether it was visible before. */
  *show(w, cmd) {
    const was = !!(w.style & WS.visible);
    // a document window is minimised, maximised and restored inside its workspace
    if (this.showChild && w.ex & 0x40 && (yield* this.showChild(w, cmd)))
      return was;
    let flags = SWP.noSize | SWP.noMove | SWP.noZOrder;
    let show = true;
    switch (cmd) {
      case 0:
        show = false;
        flags |= SWP.hideWindow;
        break;
      case 4:
      case 8:
        flags |= SWP.showWindow | SWP.noActivate;
        break;
      case 2:
      case 6:
      case 7:
      case 11:
        flags |= SWP.showWindow | (cmd === 6 || cmd === 7 ? SWP.noActivate : 0);
        w.style |= WS.minimize;
        break;
      case 3: {
        flags = SWP.showWindow | SWP.frameChanged;
        if (!w.restore) w.restore = { x: w.x, y: w.y, w: w.w, h: w.h };
        w.restoreMax = false;
        w.style = (w.style & ~WS.minimize) | WS.maximize;
        const r = this.maxRect(w);
        yield* this.send(w, WM.SHOWWINDOW, 1, 0);
        yield* this.setPos(w, 0, r.x, r.y, r.w, r.h, flags);
        yield* this.sizeMsg(w, 2);
        return was;
      }
      case 9:
      case 1:
      case 10:
        if (w.style & WS.minimize && w.restoreMax)
          return yield* this.show(w, 3);
        flags |= SWP.showWindow;
        if (w.style & (WS.minimize | WS.maximize) && w.restore) {
          const r = w.restore;
          w.restore = null;
          w.style &= ~(WS.minimize | WS.maximize);
          if (!was) yield* this.send(w, WM.SHOWWINDOW, 1, 0);
          yield* this.setPos(
            w,
            0,
            r.x,
            r.y,
            r.w,
            r.h,
            SWP.showWindow | SWP.frameChanged
          );
          return was;
        }
        w.style &= ~WS.minimize;
        break;
      default:
        flags |= SWP.showWindow;
    }
    if (show === was && !(flags & SWP.frameChanged)) {
      if (show && this.isTopLevel(w) && !(flags & SWP.noActivate))
        yield* this.activate(w, 1);
      return was;
    }
    yield* this.send(w, WM.SHOWWINDOW, show ? 1 : 0, 0);
    if (w.destroyed) return was;
    // hiding with ShowWindow takes the focus away; hiding with SetWindowPos leaves it
    if (
      !show &&
      this.focus &&
      (this.focus === w || this.isAncestor(w, this.focus))
    )
      yield* this.setFocus(null);
    yield* this.setPos(w, 0, 0, 0, 0, 0, flags);
    return was;
  }

  /** @private Where a maximised window goes: over the screen, or its parent's client area. */
  maxRect(w) {
    const c = (w.parent || this.desktop).cl;
    const b = w.style & WS.thickFrame ? 4 : 3;
    return { x: -b, y: -b, w: c.r - c.l + 2 * b, h: c.b - c.t + 2 * b };
  }

  /**
   * Ask a window for its smallest and largest size when dragged. Yields.
   * @returns {Generator<any, {minW: number, minH: number, maxW: number, maxH: number}>}
   */
  *trackSize(w) {
    const m = this.host.mem;
    const mm = this.host.heap.alloc(40);
    const sw = this.screen.w;
    const sh = this.screen.h;
    [0, 0, sw, sh, -4, -4, 112, 27, sw + 8, sh + 8].forEach((v, i) =>
      m.w32(mm + 4 * i, v)
    );
    yield* this.send(w, WM.GETMINMAXINFO, 0, mm);
    const [minW, minH, maxW, maxH] = [24, 28, 32, 36].map((o) => m.r32(mm + o));
    this.host.heap.free(mm);
    return { minW, minH, maxW, maxH };
  }

  /** @private WM_SIZE with the current client size. */
  *sizeMsg(w, type) {
    const cw = w.cl.r - w.cl.l;
    const ch = w.cl.b - w.cl.t;
    yield* this.send(w, WM.SIZE, type, ((ch & 0xffff) << 16) | (cw & 0xffff));
  }

  // ---- activation, focus, capture -------------------------------------------

  /**
   * Make a top-level window the active one. Yields.
   * @param {number} how - 1 activated, 2 by a click
   */
  *activate(w, how = 1) {
    if (w && (w.destroyed || w === this.desktop)) return;
    if (w === this.active) {
      if (w && how) this.zToTop(w);
      return;
    }
    const old = this.active;
    for (const h of this.hooks.filter((x) => x.type === 5)) {
      const st = this.host.heap.alloc(8);
      this.host.mem.w32(st, how === 2 ? 1 : 0);
      this.host.mem.w32(st + 4, old ? old.hwnd : 0);
      const r = yield this.host.callback(h.proc, [5, w ? w.hwnd : 0, st]);
      this.host.heap.free(st);
      if (r) return;
    }
    if (w && w.destroyed) return;
    if (old && !old.destroyed) {
      yield* this.send(old, WM.NCACTIVATE, 0, 0);
      yield* this.send(old, WM.ACTIVATE, 0, w ? w.hwnd : 0);
    }
    if (w && w.destroyed) {
      // the one before it was told it is inactive, so choose again
      if (this.active === old) {
        this.active = null;
        yield* this.activateNext(w);
      }
      return;
    }
    this.active = w;
    if (!this.appActive && w) {
      this.appActive = true;
      for (const t of [...this.desktop.children])
        yield* this.send(t, WM.ACTIVATEAPP, 1, 0);
    } else if (!w && this.appActive) {
      this.appActive = false;
      for (const t of [...this.desktop.children])
        yield* this.send(t, WM.ACTIVATEAPP, 0, 0);
    }
    // what it was told may have destroyed it or activated another
    if (!w || w.destroyed || this.active !== w) return;
    this.zToTop(w);
    yield* this.send(w, WM.NCACTIVATE, 1, 0);
    if (w.destroyed || this.active !== w) return;
    yield* this.send(
      w,
      WM.ACTIVATE,
      ((w.style & WS.minimize ? 1 : 0) << 16) | how,
      old ? old.hwnd : 0
    );
  }

  /** @private Raise a top-level window and the windows it owns. */
  zToTop(w) {
    const sib = this.desktop.children;
    if (sib[0] === w) return;
    this.zOrder(w, 0);
    for (const o of [...sib].reverse())
      if (o.owner === w && o.style & WS.visible) this.zOrder(o, 0);
    this.invalidateScreen(this.windowRect(w));
  }

  /** @private Activate something else when the active window goes. */
  *activateNext(gone) {
    const cand =
      (gone.owner &&
        !gone.owner.destroyed &&
        this.visible(gone.owner) &&
        !(gone.owner.style & WS.disabled) &&
        gone.owner) ||
      this.desktop.children.find(
        (c) =>
          c !== gone &&
          c.style & WS.visible &&
          !(c.style & WS.disabled) &&
          !c.destroyed
      ) ||
      null;
    yield* this.activate(cand, 1);
    if (!cand) this.active = null;
  }

  /** SetFocus. Yields; returns the window that had it. */
  *setFocus(w) {
    const first = this.focus;
    if (w === first) return first;
    let old = first;
    if (w) {
      const top = this.topLevel(w);
      if (top !== this.active && this.isTopLevel(top)) {
        // the loser hears of it before the activation, and only once
        if (old && this.losing !== old) {
          this.losing = old;
          yield* this.send(old, WM.KILLFOCUS, w.hwnd, 0);
        }
        yield* this.activate(top, 1);
        old = this.focus;
        if (w === old || w.destroyed) return first;
      }
      for (const h of this.hooks.filter((x) => x.type === 5)) {
        const r = yield this.host.callback(h.proc, [
          9,
          w.hwnd,
          old ? old.hwnd : 0,
        ]);
        if (r) return first;
      }
    }
    this.focus = w;
    const told = this.losing;
    this.losing = null;
    if (old && old !== told && !old.destroyed)
      yield* this.send(old, WM.KILLFOCUS, w ? w.hwnd : 0, 0);
    if (w && this.focus === w && !w.destroyed)
      yield* this.send(w, WM.SETFOCUS, old ? old.hwnd : 0, 0);
    return first;
  }

  /** SetCapture / ReleaseCapture. Yields. */
  *setCapture(w) {
    const old = this.capture;
    if (old === w) return old;
    this.capture = w;
    if (old && !old.destroyed)
      yield* this.send(old, WM.CAPTURECHANGED, 0, w ? w.hwnd : 0);
    return old;
  }

  // ---- creation and destruction -----------------------------------------------

  /**
   * CreateWindowEx. Yields; returns the new window or null.
   * @param {object} a - {ex, cls, name, style, x, y, w, h, parent, menu, inst, param, namePtr, clsPtr}
   */
  *create(a) {
    const host = this.host;
    const m = host.mem;
    const cls = this.findClass(a.cls);
    if (!cls) return null;
    const hwnd = this.nextHwnd;
    this.nextHwnd += 2;
    const w = new Win32Window(hwnd, cls);
    // its messages go to the thread that made it
    w.thread = this.threadId();
    w.style = a.style & ~WS.visible;
    w.ex = a.ex;
    w.inst = a.inst;
    // a window made from JS brings its text as a string
    if (!a.namePtr && a.name) w.text = a.name;
    let parent = this.win(a.parent);
    if (a.style & WS.child) {
      if (!parent) return null;
      w.parent = parent;
      w.id = a.menu;
    } else {
      w.parent = this.desktop;
      w.owner =
        parent && parent !== this.desktop ? this.topLevel(parent) : null;
      w.menu = a.menu;
      if (!(w.style & WS.popup)) w.style |= WS.clipSiblings | WS.caption;
      w.style |= WS.clipSiblings;
    }
    if (
      w.ex & WS_EX.dlgModalFrame ||
      ((w.style & WS.caption) === WS.caption && !(w.style & WS.child))
    )
      w.ex |= WS_EX.windowEdge;
    const def = 0x80000000 | 0;
    let { x, y, w: cx, h: cy } = a;
    if (x === def) {
      if (w.parent === this.desktop && !(w.style & WS.popup)) {
        const k = (this.cascade = ((this.cascade || 0) + 1) % 8);
        x = 22 + 26 * k;
        y = 22 + 26 * k;
        if (cx === def) {
          cx = Math.round(this.screen.w * 0.75);
          cy = Math.round(this.screen.h * 0.75);
        }
      } else {
        x = 0;
        y = 0;
      }
    }
    if (cx === def) {
      cx = 0;
      cy = 0;
    }
    if (y === def) y = 0;
    w.x = x;
    w.y = y;
    w.w = Math.max(cx, 0);
    w.h = Math.max(cy, 0);
    this.windows.set(hwnd, w);
    const sib = w.parent.children;
    if (w.parent !== this.desktop) sib.push(w);
    else {
      let k = 0;
      if (!(w.ex & WS_EX.topmost))
        while (k < sib.length && sib[k].ex & WS_EX.topmost) k++;
      sib.splice(k, 0, w);
    }
    this.changed();
    const cs = host.heap.alloc(48 + 8);
    [
      a.param,
      a.inst,
      a.menu,
      a.parent,
      w.h,
      w.w,
      w.y,
      w.x,
      a.style,
      a.namePtr,
      a.clsPtr,
      a.ex,
    ].forEach((v, i) => m.w32(cs + 4 * i, v));
    for (const h of this.hooks.filter((x) => x.type === 5)) {
      m.w32(cs + 48, cs);
      m.w32(cs + 52, 0);
      const r = yield host.callback(h.proc, [3, hwnd, cs + 48]);
      if (r) {
        host.heap.free(cs);
        yield* this.destroy(w);
        return null;
      }
    }
    if (!(w.style & WS.child) || w.style & WS.thickFrame)
      yield* this.trackSize(w);
    const ok = yield* this.send(w, WM.NCCREATE, 0, cs);
    if (!ok || w.destroyed) {
      host.heap.free(cs);
      if (!w.destroyed) yield* this.destroy(w);
      return null;
    }
    w.cl = yield* this.calcClient(w, w.x, w.y, w.w, w.h, false);
    const r = (yield* this.send(w, WM.CREATE, 0, cs)) | 0;
    host.heap.free(cs);
    if (r === -1 || w.destroyed) {
      if (!w.destroyed) yield* this.destroy(w);
      return null;
    }
    yield* this.sizeMsg(w, 0);
    yield* this.send(
      w,
      WM.MOVE,
      0,
      (((w.y + w.cl.t) & 0xffff) << 16) | ((w.x + w.cl.l) & 0xffff)
    );
    if (w.style & WS.child && !(w.ex & WS_EX.noParentNotify)) {
      for (let p = w.parent; p && p !== this.desktop; p = p.parent) {
        yield* this.send(p, WM.PARENTNOTIFY, (w.id << 16) | WM.CREATE, hwnd);
        if (!(p.style & WS.child) || p.ex & WS_EX.noParentNotify) break;
      }
    }
    if (a.style & WS.visible && !w.destroyed) {
      if (a.style & WS.maximize) yield* this.show(w, 3);
      else if (a.style & WS.minimize) yield* this.show(w, 6);
      else yield* this.show(w, 5);
    } else if (a.style & WS.maximize && !w.destroyed) {
      // hidden, it already has the place it is shown in
      w.restore = { x: w.x, y: w.y, w: w.w, h: w.h };
      const to = this.maxRect(w);
      const quiet = SWP.noZOrder | SWP.noActivate | SWP.frameChanged;
      yield* this.setPos(w, 0, to.x, to.y, to.w, to.h, quiet);
    }
    return w.destroyed ? null : w;
  }

  /** DestroyWindow. Yields. */
  *destroy(w) {
    if (!w || w.destroyed || w === this.desktop) return false;
    if (w.dying) return true;
    w.dying = true;
    for (const h of this.hooks.filter((x) => x.type === 5))
      yield this.host.callback(h.proc, [4, w.hwnd, 0]);
    if (w.style & WS.child && !(w.ex & WS_EX.noParentNotify) && w.parent)
      yield* this.send(
        w.parent,
        WM.PARENTNOTIFY,
        (w.id << 16) | WM.DESTROY,
        w.hwnd
      );
    for (const o of [...this.windows.values()])
      if (o.owner === w && !o.destroyed) yield* this.destroy(o);
    if (w.style & WS.visible)
      yield* this.setPos(
        w,
        0,
        0,
        0,
        0,
        0,
        SWP.hideWindow | SWP.noSize | SWP.noMove | SWP.noZOrder | SWP.noActivate
      );
    if (this.active === w) yield* this.activateNext(w);
    if (this.focus && (this.focus === w || this.isAncestor(w, this.focus)))
      this.focus = null;
    if (this.capture === w) yield* this.setCapture(null);
    yield* this.sendDestroy(w);
    yield* this.finalDestroy(w);
    return true;
  }

  /** @private WM_DESTROY, parent first. */
  *sendDestroy(w) {
    yield* this.send(w, WM.DESTROY, 0, 0);
    for (const c of [...w.children]) yield* this.sendDestroy(c);
  }

  /** @private WM_NCDESTROY children first, then unlink. */
  *finalDestroy(w) {
    for (const c of [...w.children]) yield* this.finalDestroy(c);
    yield* this.send(w, WM.NCDESTROY, 0, 0);
    w.destroyed = true;
    if (w.parent) {
      const i = w.parent.children.indexOf(w);
      if (i >= 0) w.parent.children.splice(i, 1);
    }
    for (const [k, t] of this.timers)
      if (t.hwnd === w.hwnd) this.timers.delete(k);
    this.queue = this.queue.filter((q) => q.hwnd !== w.hwnd);
    if (w.ownDC) this.host.closeHandle(w.ownDC);
    if (this.active === w) this.active = null;
    if (this.focus === w) this.focus = null;
    if (this.capture === w) this.capture = null;
    this.windows.delete(w.hwnd);
    this.changed();
  }
}

/** [down, up, double-click] messages per button (0 left, 1 middle, 2 right). */
const WM_BUTTON_MSG = [
  [WM.LBUTTONDOWN, WM.LBUTTONUP, WM.LBUTTONDBLCLK],
  [WM.MBUTTONDOWN, WM.MBUTTONUP, WM.MBUTTONDBLCLK],
  [WM.RBUTTONDOWN, WM.RBUTTONUP, WM.RBUTTONDBLCLK],
];

/** Scan codes by virtual key, for key message lParams. */
const WIN_SCANCODES = (() => {
  const t = {};
  const row = (vks, start) =>
    [...vks].forEach((c, i) => (t[c.charCodeAt(0)] = start + i));
  row('1234567890', 2);
  row('QWERTYUIOP', 0x10);
  row('ASDFGHJKL', 0x1e);
  row('ZXCVBNM', 0x2c);
  Object.assign(t, {
    8: 0x0e,
    9: 0x0f,
    13: 0x1c,
    16: 0x2a,
    17: 0x1d,
    18: 0x38,
    27: 0x01,
    32: 0x39,
    33: 0x49,
    34: 0x51,
    35: 0x4f,
    36: 0x47,
    37: 0x4b,
    38: 0x48,
    39: 0x4d,
    40: 0x50,
    45: 0x52,
    46: 0x53,
  });
  for (let i = 0; i < 10; i++) t[0x70 + i] = 0x3b + i;
  t[0x7a] = 0x57;
  t[0x7b] = 0x58;
  return t;
})();

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    Win32Windows,
    Win32Window,
    WS,
    WS_EX,
    WM,
    HT,
    SWP,
    WIN_SYSCOLORS,
    winMetric,
    WM_BUTTON_MSG,
    WIN_SCANCODES,
  };
