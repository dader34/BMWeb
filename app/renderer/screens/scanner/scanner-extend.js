/**
 * @file Extension points for the original scanner program, and the
 * extensions BMWeb adds: more units, menu items of our own, and code that
 * runs when the program reaches a routine.
 *
 * - Addresses are for program version 1.4.0.9 only.
 * - An extension is a function taking the kit; list it in
 *   SCANNER_PROGRAM_EXTENSIONS. They run once, when the main window is up.
 * - Added units are scanned with the program's own telegrams, like its own.
 */

/* exported ScannerProgramKit, SCANNER_PROGRAM_EXTENSIONS, scannerProgramExtend */

/** Where things are in the 1.4.0.9 program. */
const SCANNER_PROGRAM_MAP = {
  /** the program's folder on its disk */
  folder: 'C:\\BMWScan140',
  /** pointer to the pointer to the main form */
  mainForm: 0x6da4a0,
  /** unit records: form + index * size, index from 1 */
  unit: {
    size: 0x304,
    max: 100,
    name: 0x28c,
    ident: 0x292,
    counts: [0x2bc, 0x2c0, 0x404, 0x408],
    desc: 0x54c,
    address: [0x580, 0x584, 0x588],
    flags: 0x58c,
  },
  /** number of units, in the form */
  unitCount: 0x13320,
  /** the routines that show a page of 20 units */
  page: [0x6bfef0, 0x6c0274, 0x6c0618],
  /** in the Page 3 routine: the byte saying how many units come before the page */
  page3Skip: 0x6c06fd,
  /**
   * the scan routine: its start; where it decides what follows a page
   * (reached when Page 1 is not the one on show); where it goes on to
   * Page 3; and the Page 2 menu item with its ticked flag
   */
  scan: {
    start: 0x6beb84,
    afterPage: 0x6bfda7,
    toPage3: 0x6bfdb3,
    page2Item: 0x514,
    checked: 0x38,
  },
  /**
   * pauses that only the PA Soft cable needs, each with where the program
   * carries on after it: before scanning a unit; closing the cable;
   * opening it; waiting for its greeting; after telling it which unit
   * comes next. The program stops if its second wait for the greeting,
   * at 0x6c9f2e, is skipped as well.
   */
  cablePauses: [
    { at: 0x6be5a3, after: 0x6be5ad },
    { at: 0x6c5488, after: 0x6c548f },
    { at: 0x6c5285, after: 0x6c528f },
    { at: 0x6c9740, after: 0x6c9747 },
    { at: 0x6ca0e8, after: 0x6ca0f2 },
  ],
  /** in a control object: its Enabled flag */
  controlEnabled: 0x58,
  /** the Page 3 menu command, used until the program has built its menu */
  page3Command: 4,
};

/**
 * The toolbar: its panel and tall buttons top to bottom, and where they
 * go once a place is made at `slot` for a button of ours.
 */
const SCANNER_PROGRAM_TOOLBAR = {
  panel: 'ButtonsPanel',
  buttons: [
    'SpeedButton8',
    'SpeedButton5',
    'SpeedButton6',
    'SpeedButton1',
    'SpeedButton2',
    'SpeedButton7',
    'SpeedButton3',
  ],
  slot: 4,
  top: 4,
  pitch: 54,
  /** where a button's picture starts inside it */
  glyph: { x: 3, y: 3 },
};

/** Edge colours of a raised or held button, as the program's own buttons have them. */
const SCANNER_PROGRAM_EDGE = { dark: 0x808080, light: 0xffffff };
/** Rows on a page. */
const SCANNER_PROGRAM_PAGE_ROWS = 20;
/** Command numbers for menu items we add; the program's own are small. */
const SCANNER_PROGRAM_MENU_BASE = 0xe100;

/** What an extension may do to the running program. */
class ScannerProgramKit {
  /** @param {Win32Host} host */
  constructor(host) {
    this.host = host;
    this.mem = host.mem;
    this.cpu = host.cpu;
    /** menu items we added: {menu, after, label, id, onClick, checked} */
    this.items = [];
    /** the program's own menu items we take out: {menu, label} */
    this.removed = [];
    /** pictures we draw on the program's windows: {win, rect, pixels, onClick} */
    this.buttons = [];
    this.pressed = null;
    this.hover = null;
    host.onPainted = (w) => {
      for (const b of this.buttons) if (b.win() === w) this.paintButton(b);
    };
    host.onMouse = (w, type, pt) => this.mouse(w, type, pt);
    host.onMenuOpen = (w) => this.syncMenu(w);
    host.onMenuCommand = (w, id) => {
      const it = this.items.find((x) => x.id === id);
      if (!it) return false;
      it.onClick();
      return true;
    };
  }

  /**
   * Run a routine in the program once it has nothing to do: a window of ours.
   * @param {() => Generator} routine
   */
  later(routine) {
    const host = this.host;
    if (!host.kitQueue) {
      host.kitQueue = [];
      host.onIdle = function* () {
        while (host.kitQueue.length) yield* host.kitQueue.shift()();
      };
    }
    host.kitQueue.push(routine);
    host.wm.wake();
  }

  /** A menu text without its shortcut mark and padding. */
  static plain(text) {
    return text.replace(/&/g, '').trim();
  }

  /** Address of the program's main form object. */
  get form() {
    return this.mem.r32(this.mem.r32(SCANNER_PROGRAM_MAP.mainForm)) >>> 0;
  }

  /** The main window. */
  get window() {
    return (
      this.host.wm.desktop.children.find((x) => x.cls.name === 'TForm1') || null
    );
  }

  /**
   * Run `fn(cpu)` each time the program reaches an address, then let the
   * program carry on from there, or from the address `fn` returns.
   * @param {number} addr - the start of an instruction
   * @param {(cpu: X86Cpu) => number|void} fn
   */
  before(addr, fn) {
    this.cpu.hook(addr, (c) => {
      const go = fn(c);
      if (typeof go === 'number') {
        c.eip = go >>> 0;
        return;
      }
      const ins = x86Decode(c, addr);
      ins.fn(c);
      if (!ins.flow) c.eip = addr + ins.len;
    });
  }

  /**
   * One of the main form's components by its name, as an object address.
   * @param {string} name
   * @returns {number} 0 when there is none
   */
  component(name) {
    const m = this.mem;
    const list = m.r32(this.form + 0x10) >>> 0;
    const items = m.r32(list + 4) >>> 0;
    for (let i = m.r32(list + 8) - 1; i >= 0; i--) {
      const c = m.r32(items + 4 * i) >>> 0;
      const at = m.r32(c + 8) >>> 0;
      if (at && this.host.str(at) === name) return c;
    }
    return 0;
  }

  /** A control's place in its parent: {x, y, w, h}. */
  bounds(control) {
    const m = this.mem;
    return {
      x: m.r32(control + 0x40),
      y: m.r32(control + 0x44),
      w: m.r32(control + 0x48),
      h: m.r32(control + 0x4c),
    };
  }

  /** Move a control that has no window of its own; its parent repaints. */
  moveTo(control, x, y) {
    this.mem.w32(control + 0x40, x);
    this.mem.w32(control + 0x44, y);
    const w = this.window;
    if (w) this.host.wm.invalidate(w, null, true, true);
  }

  /** The window of a panel-like control directly inside the main window, by its size. */
  windowOf(control) {
    const b = this.bounds(control);
    const main = this.window;
    return (
      (main && main.children.find((c) => c.w === b.w && c.h === b.h)) || null
    );
  }

  /**
   * Draw a picture on one of the program's windows and take clicks on it.
   * @param {{win: () => object|null, rect: {x: number, y: number, w: number, h: number},
   *   pixels: () => Uint32Array|null, onClick: () => void, enabled?: () => boolean}} b -
   *   `rect` is in the window's client area; `pixels` gives its colours row
   *   by row (`pixels(true)`: greyed), or null while it has nothing to show;
   *   while `enabled` is false it is greyed and takes no clicks
   */
  addButton(b) {
    this.buttons.push(b);
  }

  /** Colour of a pixel in a window's client area, as drawn on the screen. */
  pixel(win, x, y) {
    const o = this.host.wm.clientOrigin(win);
    const s = this.host.screen;
    const sx = o.x + x;
    const sy = o.y + y;
    return sx >= 0 && sy >= 0 && sx < s.w && sy < s.h ? s.px[sy * s.w + sx] : 0;
  }

  /** Whether a part of a window's client area is on screen with nothing over it. */
  inView(win, r) {
    const o = this.host.wm.clientOrigin(win);
    const rc = {
      l: o.x + r.x,
      t: o.y + r.y,
      r: o.x + r.x + r.w,
      b: o.y + r.y + r.h,
    };
    let area = 0;
    for (const v of this.host.wm.visRegion(win, { client: true })) {
      const a = rcAnd(v, rc);
      if (a) area += (a.r - a.l) * (a.b - a.t);
    }
    return area === r.w * r.h;
  }

  /**
   * @private
   * @param {object} b
   * @param {'up'|'hover'|'down'} [state] - hover: a raised edge; down: a
   *   sunken edge and the picture one pixel down and right. Default: as the
   *   pointer has it.
   */
  paintButton(
    b,
    state = this.pressed === b ? 'down' : this.hover === b ? 'hover' : 'up'
  ) {
    const win = b.win();
    const up = win && b.pixels();
    if (!up) return;
    let px = up;
    const greyed = b.enabled && !b.enabled();
    const own = greyed ? b.pixels(true) : null;
    if (own) {
      // greyed the way the program greys its own pictures
      px = own;
    } else if (greyed) {
      // until the program's own greyed pictures can be copied: the ink in shadow over a white offset copy
      const { w, h } = b.rect;
      const face = up[0];
      px = new Uint32Array(w * h).fill(face);
      for (let y = 0; y < h - 1; y++)
        for (let x = 0; x < w - 1; x++)
          if (up[y * w + x] !== face)
            px[(y + 1) * w + x + 1] = SCANNER_PROGRAM_EDGE.light;
      for (let i = 0; i < w * h; i++)
        if (up[i] !== face) px[i] = SCANNER_PROGRAM_EDGE.dark;
    } else if (state !== 'up') {
      const { w, h } = b.rect;
      const down = state === 'down';
      const E = SCANNER_PROGRAM_EDGE;
      const [first, last] = down ? [E.dark, E.light] : [E.light, E.dark];
      px = up.slice();
      if (down) {
        px.fill(up[0]);
        for (let y = 1; y < h; y++)
          for (let x = 1; x < w; x++) px[y * w + x] = up[(y - 1) * w + x - 1];
      }
      for (let x = 0; x < w; x++) {
        px[x] = first;
        px[(h - 1) * w + x] = last;
      }
      for (let y = 0; y < h; y++) {
        px[y * w] = first;
        px[y * w + w - 1] = last;
      }
    }
    const wm = this.host.wm;
    const s = this.host.screen;
    const o = wm.clientOrigin(win);
    const { x, y, w, h } = b.rect;
    const rc = { l: o.x + x, t: o.y + y, r: o.x + x + w, b: o.y + y + h };
    for (const v of wm.visRegion(win, { client: true })) {
      const a = rcAnd(v, rc);
      if (!a) continue;
      for (let sy = Math.max(a.t, 0); sy < Math.min(a.b, s.h); sy++)
        for (let sx = Math.max(a.l, 0); sx < Math.min(a.r, s.w); sx++)
          s.px[sy * s.w + sx] = px[(sy - rc.t) * w + (sx - rc.l)];
      s.touch(a.l, a.t, a.r, a.b);
    }
    if (wm.onPresent) wm.onPresent();
  }

  /** @private Follows the pointer; a click that starts and ends on one of our pictures is ours. */
  mouse(w, type, pt) {
    const hit = this.buttons.find((b) => {
      if (b.win() !== w || (b.enabled && !b.enabled())) return false;
      const o = this.host.wm.clientOrigin(w);
      const r = b.rect;
      return (
        pt.x >= o.x + r.x &&
        pt.x < o.x + r.x + r.w &&
        pt.y >= o.y + r.y &&
        pt.y < o.y + r.y + r.h
      );
    });
    if (type === 'mousemove') {
      const old = this.hover;
      if (hit === old) return false;
      this.hover = hit || null;
      if (old) this.paintButton(old);
      if (hit) this.paintButton(hit);
      return false;
    }
    if (type === 'mousedown') {
      this.pressed = hit || null;
      if (hit) this.paintButton(hit);
      return !!hit;
    }
    const was = this.pressed;
    this.pressed = null;
    if (!was) return false;
    this.paintButton(was);
    if (hit === was) was.onClick();
    return true;
  }

  /** @private A Pascal short string field. */
  putShort(at, text, max) {
    const s = text.slice(0, max);
    this.mem.w8(at, s.length);
    for (let i = 0; i < s.length; i++)
      this.mem.w8(at + 1 + i, s.charCodeAt(i) & 0xff);
  }

  /** How many units the program knows. */
  unitCount() {
    return this.mem.r32(this.form + SCANNER_PROGRAM_MAP.unitCount);
  }

  /**
   * Add a unit after the program's own.
   * @param {{name: string, desc: string, address: number, flags?: number}} u -
   *   name up to 5 characters, desc up to 51; flags as the program's table has them
   * @returns {number} its index, or 0 when the table is full
   */
  addUnit(u) {
    const U = SCANNER_PROGRAM_MAP.unit;
    const index = this.unitCount() + 1;
    if (index > U.max) return 0;
    const at = this.form + index * U.size;
    this.mem.fill(at + U.name, U.size, 0);
    this.putShort(at + U.name, u.name, 5);
    this.putShort(at + U.desc, u.desc || '', 51);
    for (const o of U.counts) this.mem.w32(at + o, -1);
    for (const o of U.address) this.mem.w32(at + o, u.address);
    this.mem.w32(at + U.flags, u.flags || 0);
    this.mem.w32(this.form + SCANNER_PROGRAM_MAP.unitCount, index);
    return index;
  }

  /**
   * Add an item to one of the main window's menus.
   * @param {string} menu - the menu's title without its shortcut mark, e.g. 'Scanner'
   * @param {{label: string, after?: RegExp, onClick: () => void, checked?: () => boolean, unticks?: RegExp}} item -
   *   `after` picks the item it follows (without it the item goes last);
   *   while `checked` is true, items matching `unticks` lose their tick
   */
  addMenuItem(menu, item) {
    this.items.push({
      ...item,
      menu,
      id: SCANNER_PROGRAM_MENU_BASE + this.items.length,
    });
  }

  /**
   * Take one of the program's own menu items out.
   * @param {string} menu - the top menu's title
   * @param {RegExp} label
   */
  removeMenuItem(menu, label) {
    this.removed.push({ menu, label });
  }

  /** Command number of one of the program's own menu items, or 0. */
  commandOf(menu, label) {
    const sub = this.submenu(menu);
    const it =
      sub && sub.items.find((x) => label.test(ScannerProgramKit.plain(x.text)));
    return it ? it.id : 0;
  }

  /** Have the program run one of its own menu commands. */
  command(id) {
    const w = this.window;
    if (w && id) this.host.wm.post(w.hwnd, WM.COMMAND, id, 0);
  }

  /** @private A top menu's item list, by title. */
  submenu(title) {
    const w = this.window;
    const bar = w && w.menu ? this.host.menus.menu(w.menu) : null;
    const top =
      bar && bar.items.find((x) => ScannerProgramKit.plain(x.text) === title);
    return top && top.sub ? this.host.menus.menu(top.sub) : null;
  }

  /** @private Put our items back if the program rebuilt its menu, and set their ticks. */
  syncMenu(w) {
    if (w !== this.window) return;
    for (const { menu, label } of this.removed) {
      const sub = this.submenu(menu);
      if (sub)
        sub.items = sub.items.filter(
          (x) => !label.test(ScannerProgramKit.plain(x.text))
        );
    }
    for (const it of this.items) {
      const sub = this.submenu(it.menu);
      if (!sub) continue;
      let mine = sub.items.find((x) => x.id === it.id);
      if (!mine) {
        mine = {
          type: 0,
          state: 0,
          id: it.id,
          sub: 0,
          text: it.label,
          data: 0,
          bmpChecked: 0,
          bmpUnchecked: 0,
        };
        const k = it.after
          ? sub.items.findIndex((x) =>
              it.after.test(ScannerProgramKit.plain(x.text))
            )
          : -1;
        sub.items.splice(k < 0 ? sub.items.length : k + 1, 0, mine);
      }
      if (!it.checked) continue;
      const on = it.checked();
      mine.state = on ? mine.state | 8 : mine.state & ~8;
      // our tick takes the place of the program's own
      if (on && it.unticks)
        for (const x of sub.items)
          if (x !== mine && it.unticks.test(ScannerProgramKit.plain(x.text)))
            x.state &= ~8;
    }
  }
}

/**
 * Page 4: the units BMWeb asks beyond the program's own, shown by the
 * program's Page 3 routine starting three pages in.
 * @param {ScannerProgramKit} kit
 */
function scannerProgramPage4(kit) {
  const M = SCANNER_PROGRAM_MAP;
  const own = kit.unitCount();
  for (const u of SCANNER_EXTRA_MODULES)
    kit.addUnit({
      name: u.name,
      desc: u.desc,
      address: u.address,
      flags: u.flags,
    });
  if (kit.unitCount() === own) return;
  // units before each page that the grid shows; the hidden second DME is not one
  const skip = (page) => (page - 1) * SCANNER_PROGRAM_PAGE_ROWS;
  let wanted = false;
  let shown = false;
  // a scan walks the pages by pressing their buttons; after Page 3 it stops.
  // Sent round once more, with Page 3's button showing our page, it scans that too.
  let pass = false;
  kit.before(M.scan.start, () => {
    pass = false;
  });
  kit.before(M.scan.afterPage, () => {
    const page2 = kit.mem.r8(
      (kit.mem.r32(kit.form + M.scan.page2Item) >>> 0) + M.scan.checked
    );
    if (!page2 && !pass) {
      pass = true;
      return M.scan.toPage3;
    }
    pass = false;
  });
  kit.before(M.page[0], () => (shown = pass = false));
  kit.before(M.page[1], () => (shown = pass = false));
  kit.before(M.page[2], () => {
    shown = wanted || pass;
    kit.mem.w8(M.page3Skip, skip(shown ? 4 : 3));
    wanted = false;
  });
  const page3 = /^Page 3/;
  const show = () => {
    wanted = true;
    kit.command(
      kit.commandOf('Scanner', page3) || SCANNER_PROGRAM_MAP.page3Command
    );
  };
  kit.addMenuItem('Scanner', {
    label: 'Page 4',
    after: page3,
    checked: () => shown,
    unticks: page3,
    onClick: show,
  });
  scannerProgramPage4Button(kit, show);
}

/**
 * The Page 4 button: the toolbar's buttons close up to make a place after
 * Page 3, and the picture is put together from the Page 1 and Page 2
 * buttons as the program drew them.
 * @param {ScannerProgramKit} kit
 * @param {() => void} onClick
 */
function scannerProgramPage4Button(kit, onClick) {
  const T = SCANNER_PROGRAM_TOOLBAR;
  const G = SCANNER_PAGE_GLYPH;
  const digit = SCANNER_PAGE_DIGITS[4];
  const buttons = T.buttons.map((name) => kit.component(name));
  const panel = kit.component(T.panel);
  if (!panel || buttons.some((b) => !b) || !digit) return;
  const size = kit.bounds(buttons[0]);
  // every button but the short last one moves up; ours takes the place after Page 3
  const tops = buttons.map(
    (_, i) => T.top + T.pitch * (i < T.slot ? i : i + 1)
  );
  buttons.forEach((b, i) => kit.moveTo(b, size.x, tops[i]));
  const rect = { x: size.x, y: T.top + T.pitch * T.slot, w: size.w, h: size.h };
  const win = () => kit.windowOf(panel);
  /** the picture as the buttons are drawn now and greyed, made from the program's own */
  const pictures = { up: null, grey: null };
  // copied again after a change of look
  (kit.host.onLook = kit.host.onLook || []).push(() => {
    pictures.up = null;
    pictures.grey = null;
  });
  /** Build the picture once the buttons it copies from are painted and uncovered. */
  const pixels = (grey = false) => {
    const kind = grey ? 'grey' : 'up';
    if (pictures[kind]) return pictures[kind];
    const w = win();
    const [p1, p2] = [1, 2].map((i) => ({
      x: size.x,
      y: tops[i],
      w: size.w,
      h: size.h,
    }));
    if (!w || !kit.inView(w, p1) || !kit.inView(w, p2)) return null;
    const lit = (x, y) =>
      kit.pixel(w, p1.x + T.glyph.x + x, p1.y + T.glyph.y + y);
    const unlit = (x, y) =>
      kit.pixel(w, p2.x + T.glyph.x + x, p2.y + T.glyph.y + y);
    const face = kit.pixel(w, p1.x + 1, p1.y + 1);
    // the program has not drawn its pictures yet while a button is all one colour
    if (lit(G.window.x, G.window.y) === face) return null;
    const out = new Uint32Array(size.w * size.h).fill(face);
    const put = (x, y, c) => {
      const X = T.glyph.x + x;
      const Y = T.glyph.y + y;
      if (X >= 0 && Y >= 0 && X < size.w && Y < size.h) out[Y * size.w + X] = c;
    };
    // four windows, back to front; the fourth is the lit one
    for (let k = 3; k >= 0; k--)
      for (let y = 0; y < G.window.h; y++)
        for (let x = 0; x < G.window.w; x++)
          put(
            G.window.x + x + k * G.step.x,
            G.window.y + y - k * G.step.y,
            (k === 3 ? lit : unlit)(G.window.x + x, G.window.y + y)
          );
    // "Page" from the first button, then the digit
    for (let y = G.caption.y; y < G.height; y++)
      for (let x = 0; x < G.caption.numberX; x++) put(x, y, lit(x, y));
    // the digit in the caption's own ink, which is lighter while greyed
    let inkRef = 0;
    let darkest = 766;
    for (let y = G.caption.y; y < G.height; y++)
      for (let x = 0; x < G.caption.numberX; x++) {
        const c = lit(x, y);
        const sum = (c & 0xff) + ((c >> 8) & 0xff) + ((c >> 16) & 0xff);
        if (c !== face && sum < darkest) {
          darkest = sum;
          inkRef = c;
        }
      }
    digit.forEach((row, y) => {
      for (let x = 0; x < row.length; x++)
        if (row[x] === '#')
          put(G.caption.digitX + x, G.caption.digitY + y, inkRef);
    });
    pictures[kind] = out;
    return out;
  };
  // greyed whenever the program greys its own page buttons
  const page3Button = buttons[T.buttons.indexOf('SpeedButton1')];
  const enabled = () =>
    kit.mem.r8(page3Button + SCANNER_PROGRAM_MAP.controlEnabled) !== 0;
  const pageOne = buttons[T.buttons.indexOf('SpeedButton5')];
  const pageTwo = buttons[T.buttons.indexOf('SpeedButton6')];
  const sourcesGrey = () =>
    !kit.mem.r8(pageOne + SCANNER_PROGRAM_MAP.controlEnabled) &&
    !kit.mem.r8(pageTwo + SCANNER_PROGRAM_MAP.controlEnabled);
  kit.addButton({
    win,
    rect,
    pixels: (grey) => (grey && !sourcesGrey() ? null : pixels(grey)),
    onClick,
    enabled,
  });
}

/** Extensions applied to the program, in order. */
/**
 * Help: only Hardware info stays.
 * @param {ScannerProgramKit} kit
 */
function scannerProgramHelp(kit) {
  kit.removeMenuItem('Help', /^Subscribe for updates/);
  kit.removeMenuItem('Help', /^About us/);
}

/**
 * Scanner: switch between the modern and the classic look, the same
 * setting as the app's Classic / Modern switch.
 * @param {ScannerProgramKit} kit
 */
function scannerProgramLookItem(kit) {
  const classic = () => !kit.host.modern;
  kit.addMenuItem('Scanner', {
    label: 'Classic look',
    after: /^Settings/,
    checked: classic,
    onClick: () => {
      if (typeof setScreenLayout === 'function')
        setScreenLayout(classic() ? 'off' : 'on');
    },
  });
}

/**
 * Scanner: the program's folder in a window, to bring files in and save
 * them out.
 * @param {ScannerProgramKit} kit
 */
function scannerProgramWorkFiles(kit) {
  const root = SCANNER_PROGRAM_MAP.folder;
  kit.addMenuItem('Scanner', {
    label: 'Work files...',
    after: /^Settings/,
    onClick: () =>
      kit.later(() =>
        programWorkFiles(kit.host, {
          root,
          main: kit.window,
          later: (routine) => kit.later(routine),
          pick: (folder) =>
            scannerProgramPickFile(
              kit.host,
              { filters: [], dir: folder },
              folder
            ),
          save: scannerProgramDownload,
        })
      ),
  });
}

/**
 * On a K+DCAN cable the program goes without the pauses it makes for the
 * PA Soft cable; the cable link paces the bus itself. The PA Soft cable
 * keeps them.
 * @param {ScannerProgramKit} kit
 */
function scannerProgramQuickScan(kit) {
  const kline = () => {
    const cable = kit.host.ftdi;
    return !!cable && typeof cable.kline === 'function' && cable.kline();
  };
  for (const pause of SCANNER_PROGRAM_MAP.cablePauses)
    kit.before(pause.at, () => (kline() ? pause.after : undefined));
}

const SCANNER_PROGRAM_EXTENSIONS = [
  scannerProgramQuickScan,
  scannerProgramPage4,
  scannerProgramHelp,
  scannerProgramLookItem,
  scannerProgramWorkFiles,
];

/**
 * Apply every extension to a running program.
 * @param {Win32Host} host
 * @returns {ScannerProgramKit}
 */
function scannerProgramExtend(host) {
  const kit = new ScannerProgramKit(host);
  for (const ext of SCANNER_PROGRAM_EXTENSIONS) ext(kit);
  return kit;
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    ScannerProgramKit,
    SCANNER_PROGRAM_MAP,
    SCANNER_PROGRAM_EXTENSIONS,
    scannerProgramExtend,
    scannerProgramPage4,
  };
