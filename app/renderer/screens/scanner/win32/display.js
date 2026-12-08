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

/** Virtual-key code for a keyboard event, or 0. */
function winVkOf(e) {
  const c = e.code || '';
  if (/^Key[A-Z]$/.test(c)) return c.charCodeAt(3);
  if (/^Digit[0-9]$/.test(c)) return c.charCodeAt(5);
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
    const s = this.wm.screen;
    /** canvas pixels per screen pixel, each way */
    this.k = RgbSurface.scale;
    /** the part of the screen shown */
    this.ox = Math.max(0, Math.min(opts.x || 0, s.w - 1));
    this.oy = Math.max(0, Math.min(opts.y || 0, s.h - 1));
    this.vw = s.w - this.ox;
    this.vh = s.h - this.oy;
    this.clear = !!opts.clearDesktop;
    canvas.width = this.vw * this.k;
    canvas.height = this.vh * this.k;
    canvas.style.width = `${this.vw}px`;
    canvas.style.height = `${this.vh}px`;
    canvas.tabIndex = 0;
    this.ctx = canvas.getContext('2d', { alpha: this.clear });
    this.image = this.ctx.createImageData(this.vw * this.k, this.vh * this.k);
    this.view = new Uint32Array(this.image.data.buffer);
    this.queued = false;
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
          .map((w) => this.wm.windowRect(w))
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
        vkButton: vkButton[e.button] || 1,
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
        // a trackpad sends many small moves: one step per WIN_WHEEL_STEP of travel, each way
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
    const key = (type) => (e) => {
      // the page may keep a key for itself (this.onKey returns true)
      if (this.onKey && this.onKey(e)) return;
      // the browser keeps its own shortcuts: Cmd combinations and reload
      if (
        e.metaKey ||
        e.key === 'F5' ||
        (e.ctrlKey && e.key.toLowerCase() === 'r')
      )
        return;
      const vk = winVkOf(e);
      if (!vk) return;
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
        alt: e.altKey,
      });
      e.preventDefault();
    };
    c.addEventListener('keydown', key('keydown'));
    c.addEventListener('keyup', key('keyup'));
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
