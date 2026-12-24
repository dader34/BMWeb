/**
 * @file Shows the Windows screen on a page canvas and feeds the page's
 * mouse and keyboard to the window manager as raw input.
 */

/** Virtual-key codes by KeyboardEvent.code for keys that are not letters or digits. */
const WIN_VK_BY_CODE = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  NumpadEnter: 13,
  ShiftLeft: 16,
  ShiftRight: 16,
  ControlLeft: 17,
  ControlRight: 17,
  AltLeft: 18,
  AltRight: 18,
  Pause: 19,
  CapsLock: 20,
  Escape: 27,
  Space: 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  PrintScreen: 44,
  Insert: 45,
  Delete: 46,
  MetaLeft: 91,
  MetaRight: 92,
  ContextMenu: 93,
  NumpadMultiply: 106,
  NumpadAdd: 107,
  NumpadSubtract: 109,
  NumpadDecimal: 110,
  NumpadDivide: 111,
  NumLock: 144,
  ScrollLock: 145,
  Semicolon: 0xba,
  Equal: 0xbb,
  Comma: 0xbc,
  Minus: 0xbd,
  Period: 0xbe,
  Slash: 0xbf,
  Backquote: 0xc0,
  BracketLeft: 0xdb,
  Backslash: 0xdc,
  BracketRight: 0xdd,
  Quote: 0xde,
  IntlBackslash: 0xe2,
};

/** Wheel or trackpad travel, in pixels, that makes one scroll step. */
const WIN_WHEEL_STEP = 24;
/** How long Cmd+V waits for the browser's paste event before pasting what the program already holds. */
const WIN_PASTE_WAIT_MS = 150;

/**
 * Puts text on the program's clipboard as Windows text (CF_TEXT, CF_UNICODETEXT).
 * @param {{data: Map<number, Uint8Array>, seq: number}} clip
 * @param {string} text
 */
function winClipboardSetText(clip, text) {
  const t = text.replace(/\r?\n/g, '\r\n');
  const ansi = Uint8Array.from(t + '\0', (ch) => winCharByte(ch.charCodeAt(0)));
  const wide = new Uint8Array((t.length + 1) * 2);
  for (let i = 0; i < t.length; i++) {
    wide[i * 2] = t.charCodeAt(i) & 0xff;
    wide[i * 2 + 1] = t.charCodeAt(i) >> 8;
  }
  clip.data.clear();
  clip.data.set(1, ansi);
  clip.data.set(13, wide);
  clip.seq++;
}

/**
 * The text on the program's clipboard, with Mac line ends, or ''.
 * @param {{data: Map<number, Uint8Array>}} clip
 */
function winClipboardText(clip) {
  const wide = clip.data.get(13);
  let s = '';
  if (wide) {
    for (let i = 0; i + 1 < wide.length; i += 2) {
      const c = wide[i] | (wide[i + 1] << 8);
      if (!c) break;
      s += String.fromCharCode(c);
    }
  } else {
    const ansi = clip.data.get(1);
    if (!ansi) return '';
    for (const b of ansi) {
      if (!b) break;
      s += String.fromCharCode(cp1252ToChar(b));
    }
  }
  return s.replace(/\r\n/g, '\n');
}
/** Scroll steps that may wait for the program at once. */
const WIN_WHEEL_QUEUE = 3;

/** Keys that set the extended-key bit. */
const WIN_VK_EXTENDED = new Set([
  'ControlRight',
  'AltRight',
  'Insert',
  'Delete',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowLeft',
  'ArrowUp',
  'ArrowRight',
  'ArrowDown',
  'NumpadEnter',
  'NumpadDivide',
  'NumLock',
]);

/** Number pad keys as they act with Num Lock off, by the key they give. */
const WIN_VK_NUMPAD_NAV = {
  Insert: 0x2d,
  Delete: 0x2e,
  Home: 0x24,
  End: 0x23,
  PageUp: 0x21,
  PageDown: 0x22,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  Clear: 0x0c,
};

/**
 * Characters a Mac types with Option that a Windows keyboard types without
 * Alt; they arrive as typed characters, not as Alt with a key.
 */
const WIN_OPTION_TYPED = new Set('@\\[]{}|~\u20ac');

/** Virtual-key code for a keyboard event, or 0. */
function winVkOf(e) {
  const c = e.code || '';
  const k = e.key || '';
  if (/^Key[A-Z]$/.test(c))
    // the letter the layout gives the key (Z and Y swap on a German one)
    return /^[a-z]$/i.test(k) ? k.toUpperCase().charCodeAt(0) : c.charCodeAt(3);
  if (/^Digit[0-9]$/.test(c)) return c.charCodeAt(5);
  if (/^Numpad([0-9]|Decimal)$/.test(c) && WIN_VK_NUMPAD_NAV[k])
    return WIN_VK_NUMPAD_NAV[k];
  if (/^Numpad[0-9]$/.test(c)) return 0x60 + Number(c[6]);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(c)) return 0x6f + Number(c.slice(1));
  return WIN_VK_BY_CODE[c] || 0;
}

class Win32Display {
  /**
   * @param {Win32Host} host
   * @param {HTMLCanvasElement} canvas
   * @param {{x?: number, y?: number, clearDesktop?: boolean}} [opts] - show
   *   the screen from (x, y) to its bottom right; clearDesktop leaves the
   *   canvas transparent where no window is
   */
  constructor(host, canvas, opts = {}) {
    this.host = host;
    this.wm = host.wm;
    this.canvas = canvas;
    /** canvas pixels per screen pixel, each way */
    this.k = RgbSurface.scale;
    /** the part of the screen shown */
    this.clear = !!opts.clearDesktop;
    canvas.tabIndex = 0;
    this.ctx = canvas.getContext('2d', { alpha: this.clear });
    /** where the view starts follows this, when set: () => {x, y} | null */
    this.follow = null;
    /** called after the view moved */
    this.onMove = null;
    this.origin(opts.x || 0, opts.y || 0);
    this.queued = false;
    /** true when F5 is the program's key and not the browser's reload */
    this.programF5 = false;
    /** wheel travel not yet turned into steps */
    this.wheel = { x: 0, y: 0 };
    this.caretOn = true;
    this.caretDrawn = null;
    this.wm.onPresent = () => this.schedule();
    this.wm.onCaret = () => {
      this.caretOn = true;
      this.schedule();
    };
    this.wm.onCursor = (h) => {
      canvas.style.cursor =
        this.wm.cursorCount < 0
          ? 'none'
          : host.cursors
            ? host.cursors.css(h)
            : 'default';
    };
    this.blink = setInterval(() => {
      if (!this.wm.caret) return;
      this.caretOn = !this.caretOn;
      this.schedule();
    }, 530);
    this.listen();
    this.full = true;
    this.schedule();
  }

  /** @private Show the screen from (x, y) to its bottom right. */
  origin(x, y) {
    const s = this.wm.screen;
    this.ox = Math.max(0, Math.min(x, s.w - 1));
    this.oy = Math.max(0, Math.min(y, s.h - 1));
    this.vw = s.w - this.ox;
    this.vh = s.h - this.oy;
    const c = this.canvas;
    c.width = this.vw * this.k;
    c.height = this.vh * this.k;
    c.style.width = `${this.vw}px`;
    c.style.height = `${this.vh}px`;
    this.image = this.ctx.createImageData(this.vw * this.k, this.vh * this.k);
    this.view = new Uint32Array(this.image.data.buffer);
    this.full = true;
  }

  /** Draw on the next animation frame. */
  schedule() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.draw();
    });
  }

  /** Copy changed pixels to the canvas and draw the caret over them. */
  draw() {
    if (typeof win32LookUse === 'function') win32LookUse(this.host);
    // the page may touch up what changed before it is shown (this.beforeDraw)
    if (this.beforeDraw && (this.full || this.wm.screen.dirty))
      this.beforeDraw(this.full ? null : this.wm.screen.dirty);
    if (this.follow) {
      const at = this.follow();
      if (at && (at.x !== this.ox || at.y !== this.oy)) {
        this.origin(at.x, at.y);
        if (this.onMove) this.onMove();
      }
    }
    const s = this.wm.screen;
    let d = this.full ? { l: 0, t: 0, r: s.w, b: s.h } : s.dirty;
    this.full = false;
    s.dirty = null;
    if (this.caretDrawn)
      d = d
        ? {
            l: Math.min(d.l, this.caretDrawn.l),
            t: Math.min(d.t, this.caretDrawn.t),
            r: Math.max(d.r, this.caretDrawn.r),
            b: Math.max(d.b, this.caretDrawn.b),
          }
        : this.caretDrawn;
    const caret = this.caretRect();
    if (caret)
      d = d
        ? {
            l: Math.min(d.l, caret.l),
            t: Math.min(d.t, caret.t),
            r: Math.max(d.r, caret.r),
            b: Math.max(d.b, caret.b),
          }
        : caret;
    if (!d) return;
    const { ox, oy } = this;
    const l = Math.max(ox, d.l);
    const t = Math.max(oy, d.t);
    const r = Math.min(s.w, d.r);
    const b = Math.min(s.h, d.b);
    if (r <= l || b <= t) return;
    const px = s.px;
    const out = this.view;
    const k = this.k;
    const W = s.w * k;
    const VW = this.vw * k;
    const fine = s.fine;
    const hi = s.hi;
    let wins = this.clear
      ? this.wm.desktop.children
          .filter((w) => this.wm.visible(w))
          .flatMap((w) => this.wm.shapeOf(w))
      : null;
    // nothing to clear when one window covers all that changed
    if (wins && wins.some((w) => l >= w.l && r <= w.r && t >= w.t && b <= w.b))
      wins = null;
    for (let y = t; y < b; y++) {
      const row = y * s.w;
      const spans = wins && wins.filter((w) => y >= w.t && y < w.b);
      for (let x = l; x < r; x++) {
        const to = (y - oy) * k * VW + (x - ox) * k;
        if (spans && !spans.some((w) => x >= w.l && x < w.r)) {
          for (let dy = 0; dy < k; dy++)
            out.fill(0, to + dy * VW, to + dy * VW + k);
        } else if (fine !== null && fine[row + x]) {
          const at = y * k * W + x * k;
          for (let dy = 0; dy < k; dy++)
            for (let dx = 0; dx < k; dx++)
              out[to + dy * VW + dx] = hi[at + dy * W + dx] | 0xff000000;
        } else {
          const v = px[row + x] | 0xff000000;
          for (let dy = 0; dy < k; dy++)
            out.fill(v, to + dy * VW, to + dy * VW + k);
        }
      }
    }
    if (this.clear && this.host.modern) this.roundCorners(l, t, r, b);
    if (caret) {
      const c = {
        l: Math.max(caret.l, ox),
        t: Math.max(caret.t, oy),
        r: Math.min(caret.r, s.w),
        b: Math.min(caret.b, s.h),
      };
      for (let y = (c.t - oy) * k; y < (c.b - oy) * k; y++)
        for (let x = (c.l - ox) * k; x < (c.r - ox) * k; x++)
          out[y * VW + x] ^= 0x00ffffff;
    }
    this.caretDrawn = caret;
    this.ctx.putImageData(
      this.image,
      0,
      0,
      (l - ox) * k,
      (t - oy) * k,
      (r - l) * k,
      (b - t) * k
    );
  }

  /** Screen rectangle of a visible, blinked-on caret, or null. */
  caretRect() {
    const c = this.wm.caret;
    if (!c || c.hidden > 0 || !this.caretOn) return null;
    const w = this.wm.win(c.hwnd);
    if (!w || !this.wm.visible(w) || this.wm.focus !== w) return null;
    const o = this.wm.clientOrigin(w);
    const cl = {
      l: o.x,
      t: o.y,
      r: o.x + w.cl.r - w.cl.l,
      b: o.y + w.cl.b - w.cl.t,
    };
    const rc = {
      l: o.x + c.x,
      t: o.y + c.y,
      r: o.x + c.x + c.w,
      b: o.y + c.y + c.h,
    };
    return rcAnd(rc, cl);
  }

  /** @private Canvas pixel for a mouse event. */
  at(e) {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: this.ox + Math.floor(((e.clientX - r.left) * this.vw) / r.width),
      y: this.oy + Math.floor(((e.clientY - r.top) * this.vh) / r.height),
    };
  }

  /** @private */
  listen() {
    const c = this.canvas;
    const wm = this.wm;
    const vkButton = [1, 4, 2];
    const mouse = (type) => (e) => {
      // back and forward buttons have no Windows message here
      if (!vkButton[e.button]) return;
      const p = this.at(e);
      if (type === 'mousedown') {
        c.focus();
        if (c.setPointerCapture && e.pointerId !== undefined)
          c.setPointerCapture(e.pointerId);
      }
      wm.input({
        type,
        x: p.x,
        y: p.y,
        button: e.button,
        vkButton: vkButton[e.button],
      });
      e.preventDefault();
    };
    c.addEventListener('pointerdown', mouse('mousedown'));
    c.addEventListener('pointerup', mouse('mouseup'));
    c.addEventListener('pointermove', (e) => {
      const p = this.at(e);
      const last = wm.raw[wm.raw.length - 1];
      // coalesce moves that the program has not read yet
      if (last && last.type === 'mousemove' && !last.cooked) {
        last.x = p.x;
        last.y = p.y;
        return;
      }
      wm.input({ type: 'mousemove', x: p.x, y: p.y });
    });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener(
      'wheel',
      (e) => {
        const p = this.at(e);
        // a trackpad sends many small moves: one step per WIN_WHEEL_STEP of travel
        for (const axis of ['x', 'y']) {
          const d = axis === 'x' ? e.deltaX : e.deltaY;
          const px = e.deltaMode === 1 ? d * WIN_WHEEL_STEP : d;
          this.wheel[axis] += px;
          // steps the program has not taken yet; more than a few would only pile up
          const waiting = wm.raw.filter(
            (x) => x.type === 'wheel' && !x.cooked
          ).length;
          for (
            let n = waiting;
            n < WIN_WHEEL_QUEUE && Math.abs(this.wheel[axis]) >= WIN_WHEEL_STEP;
            n++
          ) {
            const up = this.wheel[axis] < 0;
            this.wheel[axis] -= up ? -WIN_WHEEL_STEP : WIN_WHEEL_STEP;
            wm.input({
              type: 'wheel',
              axis,
              x: p.x,
              y: p.y,
              delta: up ? 120 : -120,
            });
          }
          if (Math.abs(this.wheel[axis]) >= WIN_WHEEL_STEP)
            this.wheel[axis] = 0;
        }
        e.preventDefault();
      },
      { passive: false }
    );
    /** Press and release keys in order, the first ones held around the last: [vk, char?][]. */
    const chord = (keys) => {
      const press = (vk, char, type) =>
        wm.input({
          type,
          vk,
          char: char || null,
          extended: vk >= 0x21 && vk <= 0x28,
          alt: false,
        });
      for (const [vk, char] of keys) press(vk, char, 'keydown');
      for (const [vk] of [...keys].reverse()) press(vk, null, 'keyup');
    };
    /** Mac editing shortcuts, as the Windows keys that do the same. */
    const macKeys = {
      a: [[0x11], [0x41, '\x01']],
      c: [[0x11], [0x43, '\x03']],
      v: [[0x11], [0x56, '\x16']],
      x: [[0x11], [0x58, '\x18']],
      arrowleft: [[0x24]],
      arrowright: [[0x23]],
      arrowup: [[0x11], [0x24]],
      arrowdown: [[0x11], [0x23]],
    };
    // paste: the browser's paste event brings the Mac clipboard, then the program gets Ctrl+V
    let pasting = null;
    const pasteKeys = () => {
      clearTimeout(pasting);
      pasting = null;
      chord(macKeys.v);
    };
    c.addEventListener('paste', (e) => {
      const text = e.clipboardData && e.clipboardData.getData('text/plain');
      if (text && this.host.clipboard)
        winClipboardSetText(this.host.clipboard, text);
      e.preventDefault();
      pasteKeys();
    });
    // copy: what the program puts on its clipboard goes on the Mac's too
    const copied = this.host.onClipboard;
    this.host.onClipboard = (clip) => {
      if (copied) copied(clip);
      const text = winClipboardText(clip);
      if (text && navigator.clipboard)
        navigator.clipboard.writeText(text).catch(() => {});
    };
    const key = (type) => (e) => {
      // the page may keep a key for itself (this.onKey returns true)
      if (this.onKey && this.onKey(e)) return;
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'v'
      ) {
        // leave the key to the browser so its paste event comes; without one, paste what the program holds
        if (type === 'keydown' && !pasting)
          pasting = setTimeout(pasteKeys, WIN_PASTE_WAIT_MS);
        return;
      }
      if (e.metaKey && !e.ctrlKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'backspace') {
          // delete back to the start of the line
          if (type === 'keydown') {
            chord([[0x10], [0x24]]);
            chord([[0x08, '\b']]);
          }
          e.preventDefault();
          return;
        }
        const keys = macKeys[k];
        if (keys && !(e.shiftKey && k.length === 1)) {
          if (type === 'keydown') chord(e.shiftKey ? [[0x10], ...keys] : keys);
          e.preventDefault();
          return;
        }
      }
      // the browser keeps Cmd combinations, and F5 unless the program uses it
      if (
        e.metaKey ||
        (e.key === 'F5' && !this.programF5) ||
        (e.ctrlKey && e.key.toLowerCase() === 'r')
      )
        return;
      const vk = winVkOf(e);
      if (!vk) return;
      const typed =
        e.altKey &&
        !e.ctrlKey &&
        e.key.length === 1 &&
        WIN_OPTION_TYPED.has(e.key);
      const char =
        type === 'keydown' && !e.ctrlKey && !e.metaKey
          ? e.key.length === 1
            ? e.key
            : vk === 8
              ? '\b'
              : vk === 13
                ? '\r'
                : vk === 27
                  ? '\x1b'
                  : vk === 9
                    ? '\t'
                    : null
          : type === 'keydown' &&
              e.ctrlKey &&
              e.key.length === 1 &&
              /[a-z]/i.test(e.key)
            ? String.fromCharCode(e.key.toUpperCase().charCodeAt(0) - 64)
            : null;
      wm.input({
        type,
        vk,
        char,
        extended: WIN_VK_EXTENDED.has(e.code),
        alt: e.altKey && !typed,
        typed,
      });
      e.preventDefault();
    };
    c.addEventListener('keydown', key('keydown'));
    c.addEventListener('keyup', key('keyup'));
    // a key held as the page loses the keyboard is let go: its release never arrives
    c.addEventListener('blur', () => {
      for (let vk = 8; vk < wm.keys.length; vk++) wm.keys[vk] &= ~0x80;
    });
  }

  /**
   * Smooth the round corners of top-level windows in the modern look: the
   * window's edge colour over what shows beneath, by how much of each
   * sharper pixel the curve covers. Lowest window first.
   */
  roundCorners(l, t, r, b) {
    const wm = this.wm;
    const tops = wm.desktop.children.filter((w) => wm.visible(w));
    const R = WIN_MODERN.windowRadius;
    const { ox, oy, k } = this;
    const out = this.view;
    const VW = this.vw * k;
    const fc = WIN_MODERN.frame;
    for (let i = tops.length - 1; i >= 0; i--) {
      const cuts = wm.corners(tops[i]);
      if (!cuts.length) continue;
      const rc = wm.windowRect(tops[i]);
      const above = tops.slice(0, i).flatMap((a) => wm.shapeOf(a));
      for (const c of cuts)
        for (let y = Math.max(c.t, t, oy); y < Math.min(c.b, b); y++)
          for (let x = Math.max(c.l, l, ox); x < Math.min(c.r, r); x++) {
            if (above.some((a) => x >= a.l && x < a.r && y >= a.t && y < a.b))
              continue;
            for (let dy = 0; dy < k; dy++)
              for (let dx = 0; dx < k; dx++) {
                const d = winModernRoundDist(
                  x + (dx + 0.5) / k,
                  y + (dy + 0.5) / k,
                  rc,
                  R
                );
                const cov = Math.min(1, Math.max(0, 0.5 - d * k));
                if (cov <= 0) continue;
                const at = (y - oy) * k * VW + (x - ox) * k + dy * VW + dx;
                const u = out[at];
                const ua = (u >>> 24) / 255;
                const a = cov + ua * (1 - cov);
                const ch = (s) =>
                  Math.round(
                    (((fc >> s) & 0xff) * cov +
                      ((u >> s) & 0xff) * ua * (1 - cov)) /
                      a
                  );
                out[at] =
                  ((Math.round(a * 255) << 24) |
                    ch(0) |
                    (ch(8) << 8) |
                    (ch(16) << 16)) >>>
                  0;
              }
          }
    }
  }

  /** Stop drawing and listening. */
  close() {
    clearInterval(this.blink);
    this.wm.onPresent = null;
    this.wm.onCaret = null;
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32Display, winVkOf };
