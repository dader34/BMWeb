/**
 * @file user32 stand-ins: classes, windows, messages, timers, input state,
 * painting, DCs, coordinates, rectangles, scroll bars, carets, clipboard,
 * hooks, resources and drawing helpers.
 */

/** Pause, in ms, between looks at the objects of a wait for objects and messages. */
const MSG_WAIT_POLL_MS = 2;

/**
 * Install user32 stand-ins and the window system.
 * @param {Win32Host} host
 * @param {{width?: number, height?: number}} [opts]
 */
function win32User32(host, opts = {}) {
  const wm = (host.wm = new Win32Windows(host, opts));
  const user = (host.user = new Win32User(host));
  host.fonts = host.fonts || new Win32Fonts(opts.fonts || {});
  if (typeof Win32Icons === 'function') host.icons = new Win32Icons(host);
  if (typeof Win32Cursors === 'function') host.cursors = new Win32Cursors(host);
  if (typeof Win32Menus === 'function') host.menus = new Win32Menus(host);
  const m = host.mem;
  const W = (h) => wm.win(h);
  const rect = (p) => ({
    l: m.r32(p),
    t: m.r32(p + 4),
    r: m.r32(p + 8),
    b: m.r32(p + 12),
  });
  const putRect = (p, r) => {
    m.w32(p, r.l);
    m.w32(p + 4, r.t);
    m.w32(p + 8, r.r);
    m.w32(p + 12, r.b);
  };
  const putMsg = (p, q) => {
    m.w32(p, q.hwnd);
    m.w32(p + 4, q.msg);
    m.w32(p + 8, q.wp);
    m.w32(p + 12, q.lp);
    m.w32(p + 16, q.time);
    m.w32(p + 20, q.pt.x);
    m.w32(p + 24, q.pt.y);
  };
  const getMsg = (p) => ({
    hwnd: m.r32(p) >>> 0,
    msg: m.r32(p + 4) >>> 0,
    wp: m.r32(p + 8) >>> 0,
    lp: m.r32(p + 12) >>> 0,
    time: m.r32(p + 16) >>> 0,
    pt: { x: m.r32(p + 20), y: m.r32(p + 24) },
  });
  const err = (e, v = 0) => {
    host.lastError = e;
    m.w32(host.cpu.fsBase + 0x34, e);
    return v;
  };
  const clsName = (p) => (p < 0x10000 ? p : host.str(p));
  const dcOf = (h) => host.obj(h, 'dc');
  const scrollInfoOf = (w, bar) =>
    bar === 2 ? w.ctl && w.ctl.scroll : w.scroll[bar];
  const caretInvalidate = () => {
    if (wm.onCaret) wm.onCaret(wm.caret);
  };
  const clip = (host.clipboard = { open: 0, data: new Map(), seq: 0 });
  /** Characters 0x80 to 0xff of code page 437, the OEM one (GetOEMCP). */
  const OEM =
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»' +
    '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
    'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\xa0';
  const oemToAnsi = (b) =>
    b < 0x80 ? b : winCharByte(OEM.charCodeAt(b - 0x80));
  const ansiToOem = (b) => {
    if (b < 0x80) return b;
    const c = String.fromCharCode(cp1252ToChar(b));
    const i = OEM.indexOf(c);
    if (i >= 0) return 0x80 + i;
    // a letter the code page lacks goes without its accent
    const plain = c.normalize('NFD').charCodeAt(0);
    return plain < 0x80 ? plain : 0x3f;
  };
  /**
   * Whether input of the kinds in a QS_* mask waits in the queue. Yields.
   * @param {number} mask
   */
  const inputWaiting = function* (mask) {
    if ((mask & 0xbf) === 0xbf) return !!(yield* wm.take(0, 0, 0, false));
    const kinds = [
      [1, 0x100, 0x109],
      [2, 0x200, 0x200],
      [4, 0x201, 0x20e],
      [0x10, 0x113, 0x113],
      [0x20, 0xf, 0xf],
      [0x80, 0x312, 0x312],
    ];
    for (const [bit, lo, hi] of kinds)
      if (mask & bit && (yield* wm.take(0, lo, hi, false))) return true;
    // QS_POSTMESSAGE, QS_ALLPOSTMESSAGE: any other posted message
    return (
      !!(mask & 0x108) &&
      (!!wm.quit ||
        wm.queue.some(
          (q) =>
            wm.mine(q) &&
            !kinds.some(([, lo, hi]) => q.msg >= lo && q.msg <= hi)
        ))
    );
  };
  /** Convert `n` bytes from one place to another, or in place. */
  const recode = (from, to, n, f) => {
    for (let i = 0; i < n; i++) m.w8(to + i, f(m.r8(from + i)));
    return 1;
  };
  host.define('user32.dll', {
    // ---- classes
    RegisterClassA: [
      1,
      function (p) {
        const name = clsName(m.r32(p + 36) >>> 0);
        const c = {
          name:
            typeof name === 'number'
              ? this.atoms.name(name) || `#${name}`
              : name,
          style: m.r32(p) >>> 0,
          wndProc: m.r32(p + 4) >>> 0,
          clsExtra: m.r32(p + 8),
          wndExtra: m.r32(p + 12),
          inst: m.r32(p + 16) >>> 0,
          icon: m.r32(p + 20) >>> 0,
          cursor: m.r32(p + 24) >>> 0,
          background: m.r32(p + 28) >>> 0,
          menuName: m.r32(p + 32) >>> 0,
        };
        return wm.registerClass(c) || err(1410);
      },
    ],
    UnregisterClassA: [
      2,
      function (p) {
        const c = wm.findClass(clsName(p));
        if (!c || c.builtin) return 0;
        wm.classes.delete(c.name.toLowerCase());
        return 1;
      },
    ],
    GetClassInfoA: [
      3,
      function (inst, p, out) {
        const c = wm.findClass(clsName(p));
        if (!c) return err(1411);
        [
          c.style,
          c.wndProc,
          c.clsExtra || 0,
          c.wndExtra || 0,
          c.inst || 0x400000,
          c.icon || 0,
          c.cursor || 0,
          c.background || 0,
          c.menuName || 0,
        ].forEach((v, i) => m.w32(out + 4 * i, v));
        m.w32(out + 36, p);
        return c.atom || 1;
      },
    ],
    GetClassNameA: [
      3,
      function (h, buf, n) {
        const w = W(h);
        return w ? this.putStr(buf, w.cls.name, n) : err(1400);
      },
    ],
    SetClassLongA: [
      3,
      function (h, i, v) {
        const w = W(h);
        if (!w) return err(1400);
        const c = w.cls;
        const key = {
          [-26]: 'style',
          [-24]: 'wndProc',
          [-14]: 'icon',
          [-12]: 'cursor',
          [-10]: 'background',
          [-8]: 'menuName',
          [-16]: 'inst',
          [-18]: 'wndExtra',
          [-20]: 'clsExtra',
          [-34]: 'iconSm',
        }[i | 0];
        if (key) {
          const old = c[key] || 0;
          c[key] = v >>> 0;
          return old;
        }
        if (i >= 0 && i + 4 <= c.extra.byteLength) {
          const old = c.extra.getInt32(i, true);
          c.extra.setInt32(i, v, true);
          return old;
        }
        return 0;
      },
    ],

    // ---- creating and destroying windows
    CreateWindowExA: [
      12,
      function* (
        ex,
        cls,
        name,
        style,
        x,
        y,
        cx,
        cy,
        parent,
        menu,
        inst,
        param
      ) {
        const a = {
          ex,
          cls: clsName(cls),
          name: name ? this.str(name) : '',
          style,
          x: x | 0,
          y: y | 0,
          w: cx | 0,
          h: cy | 0,
          parent,
          menu,
          inst,
          param,
          namePtr: name,
          clsPtr: cls,
        };
        const w = yield* wm.create(a);
        return w ? w.hwnd : err(1407);
      },
    ],
    DestroyWindow: [
      1,
      function* (h) {
        const w = W(h);
        if (!w) return err(1400);
        return (yield* wm.destroy(w)) ? 1 : 0;
      },
    ],

    // ---- window state
    ShowWindow: [
      2,
      function* (h, cmd) {
        const w = W(h);
        return w ? ((yield* wm.show(w, cmd)) ? 1 : 0) : 0;
      },
    ],
    SetWindowPos: [
      7,
      function* (h, after, x, y, cx, cy, flags) {
        const w = W(h);
        return w
          ? (yield* wm.setPos(
              w,
              after >>> 0,
              x | 0,
              y | 0,
              cx | 0,
              cy | 0,
              flags
            ))
            ? 1
            : 0
          : err(1400);
      },
    ],
    EnableWindow: [
      2,
      function* (h, en) {
        const w = W(h);
        if (!w) return 0;
        const was = !!(w.style & WS.disabled);
        if (en && was) {
          w.style &= ~WS.disabled;
          yield* wm.send(w, WM.ENABLE, 1, 0);
        } else if (!en && !was) {
          w.style |= WS.disabled;
          if (wm.focus && (wm.focus === w || wm.isAncestor(w, wm.focus)))
            yield* wm.setFocus(null);
          if (wm.capture === w) yield* wm.setCapture(null);
          yield* wm.send(w, WM.ENABLE, 0, 0);
        }
        return was ? 1 : 0;
      },
    ],
    IsWindowEnabled: [
      1,
      (h) => {
        const w = W(h);
        return w && !(w.style & WS.disabled) ? 1 : 0;
      },
    ],
    IsWindowVisible: [
      1,
      (h) => {
        const w = W(h);
        return w && wm.visible(w) ? 1 : 0;
      },
    ],
    IsWindow: [1, (h) => (W(h) || h === wm.desktop.hwnd ? 1 : 0)],
    IsIconic: [
      1,
      (h) => {
        const w = W(h);
        return w && w.style & WS.minimize ? 1 : 0;
      },
    ],
    IsZoomed: [
      1,
      (h) => {
        const w = W(h);
        return w && w.style & WS.maximize ? 1 : 0;
      },
    ],
    IsChild: [
      2,
      (p, c) => {
        const a = W(p);
        const b = W(c);
        if (!a || !b) return 0;
        for (let x = b; x && x.style & WS.child; x = x.parent)
          if (x.parent === a) return 1;
        return 0;
      },
    ],
    GetWindowLongA: [
      2,
      function (h, i) {
        const w = W(h);
        if (!w) return err(1400);
        switch (i | 0) {
          case -4:
            return w.wndProc;
          case -6:
            return w.inst || 0x400000;
          case -8:
            return w.style & WS.child
              ? w.parent
                ? w.parent.hwnd
                : 0
              : w.owner
                ? w.owner.hwnd
                : 0;
          case -12:
            return w.style & WS.child ? w.id : w.menu;
          case -16:
            return w.style;
          case -20:
            return w.ex;
          case -21:
            return w.userData;
        }
        if (i >= 0 && i + 4 <= w.extra.byteLength)
          return w.extra.getInt32(i, true);
        return err(1413);
      },
    ],
    SetWindowLongA: [
      3,
      function* (h, i, v) {
        const w = W(h);
        if (!w) return err(1400);
        let old;
        switch (i | 0) {
          case -4:
            old = w.wndProc;
            w.wndProc = v >>> 0;
            return old;
          case -8:
            old = w.owner ? w.owner.hwnd : 0;
            if (!(w.style & WS.child)) w.owner = W(v);
            return old;
          case -12:
            old = w.style & WS.child ? w.id : w.menu;
            if (w.style & WS.child) w.id = v;
            else w.menu = v;
            return old;
          case -16:
          case -20: {
            const key = (i | 0) === -16 ? 'style' : 'ex';
            old = w[key];
            const ss = this.heap.alloc(8);
            m.w32(ss, old);
            m.w32(ss + 4, v);
            yield* wm.send(w, WM.STYLECHANGING, i, ss);
            const nv = m.r32(ss + 4) >>> 0;
            w[key] =
              key === 'style'
                ? (nv & ~WS.visible) | (old & WS.visible) | (nv & WS.visible)
                : nv;
            if (key === 'style') {
              w.scroll[1].shown = !!(w.style & WS.vscroll);
              w.scroll[0].shown = !!(w.style & WS.hscroll);
            }
            wm.changed();
            yield* wm.send(w, WM.STYLECHANGED, i, ss);
            this.heap.free(ss);
            return old;
          }
          case -21:
            old = w.userData;
            w.userData = v;
            return old;
        }
        if (i >= 0 && i + 4 <= w.extra.byteLength) {
          old = w.extra.getInt32(i, true);
          w.extra.setInt32(i, v, true);
          return old;
        }
        return err(1413);
      },
    ],
    GetWindowTextA: [
      3,
      function* (h, buf, n) {
        const w = W(h);
        if (!w || n <= 0) return 0;
        return yield* wm.send(w, WM.GETTEXT, n, buf);
      },
    ],
    SetWindowTextA: [
      2,
      function* (h, p) {
        const w = W(h);
        if (!w) return 0;
        return (yield* wm.send(w, WM.SETTEXT, 0, p)) ? 1 : 0;
      },
    ],
    GetPropA: [
      2,
      function (h, p) {
        const w = W(h);
        if (!w) return 0;
        const k = p < 0x10000 ? `#${p}` : this.str(p).toUpperCase();
        return w.props.get(k) || 0;
      },
    ],
    SetPropA: [
      3,
      function (h, p, v) {
        const w = W(h);
        if (!w) return 0;
        w.props.set(p < 0x10000 ? `#${p}` : this.str(p).toUpperCase(), v);
        return 1;
      },
    ],
    RemovePropA: [
      2,
      function (h, p) {
        const w = W(h);
        if (!w) return 0;
        const k = p < 0x10000 ? `#${p}` : this.str(p).toUpperCase();
        const v = w.props.get(k) || 0;
        w.props.delete(k);
        return v;
      },
    ],
    GetWindowPlacement: [
      2,
      function (h, p) {
        const w = W(h);
        if (!w) return err(1400);
        if (m.r32(p) !== 44) return err(87);
        m.w32(p + 4, 0);
        m.w32(p + 8, w.style & WS.minimize ? 2 : w.style & WS.maximize ? 3 : 1);
        m.w32(p + 12, -1);
        m.w32(p + 16, -1);
        m.w32(p + 20, -1);
        m.w32(p + 24, -1);
        const r = w.restore || w;
        putRect(p + 28, { l: r.x, t: r.y, r: r.x + r.w, b: r.y + r.h });
        return 1;
      },
    ],
    SetWindowPlacement: [
      2,
      function* (h, p) {
        const w = W(h);
        if (!w) return err(1400);
        if (m.r32(p) !== 44) return err(87);
        const r = rect(p + 28);
        const cmd = m.r32(p + 8);
        const { w: sw, h: sh } = wm.screen;
        // a place wholly off the screen moves onto it
        if (
          wm.isTopLevel(w) &&
          (r.l >= sw || r.t >= sh || r.r <= 0 || r.b <= 0)
        ) {
          const x = Math.max(0, Math.min(r.l, sw - (r.r - r.l)));
          const y = Math.max(0, Math.min(r.t, sh - (r.b - r.t)));
          Object.assign(r, { l: x, t: y, r: x + r.r - r.l, b: y + r.b - r.t });
        }
        if (w.style & (WS.maximize | WS.minimize))
          w.restore = { x: r.l, y: r.t, w: r.r - r.l, h: r.b - r.t };
        else
          yield* wm.setPos(
            w,
            0,
            r.l,
            r.t,
            r.r - r.l,
            r.b - r.t,
            SWP.noZOrder | SWP.noActivate
          );
        yield* wm.show(w, cmd);
        // WPF_RESTORETOMAXIMIZED, for the next time it is restored
        w.restoreMax = cmd === 2 && !!(m.r32(p + 4) & 2);
        return 1;
      },
    ],
    ShowOwnedPopups: [
      2,
      function* (h, show) {
        const w = W(h);
        if (!w) return 0;
        for (const o of [...wm.windows.values()]) {
          if (o.owner !== w || o.destroyed) continue;
          if (!show && o.style & WS.visible) {
            o.hiddenByOwner = true;
            yield* wm.show(o, 0);
          } else if (show && o.hiddenByOwner) {
            o.hiddenByOwner = false;
            yield* wm.show(o, 4);
          }
        }
        return 1;
      },
    ],

    // ---- relationships
    GetParent: [
      1,
      (h) => {
        const w = W(h);
        if (!w) return 0;
        if (w.style & WS.child)
          return w.parent && w.parent !== wm.desktop ? w.parent.hwnd : 0;
        return w.style & WS.popup && w.owner ? w.owner.hwnd : 0;
      },
    ],
    GetDesktopWindow: [0, () => wm.desktop.hwnd],
    GetTopWindow: [
      1,
      (h) => {
        const w = h ? W(h) : wm.desktop;
        return w && w.children.length ? w.children[0].hwnd : 0;
      },
    ],
    GetWindow: [
      2,
      (h, cmd) => {
        const w = W(h) || (h === wm.desktop.hwnd ? wm.desktop : null);
        if (!w) return 0;
        const sib = w.parent ? w.parent.children : [];
        const i = sib.indexOf(w);
        switch (cmd) {
          case 0:
            return sib.length ? sib[0].hwnd : 0;
          case 1:
            return sib.length ? sib[sib.length - 1].hwnd : 0;
          case 2:
            return i >= 0 && i + 1 < sib.length ? sib[i + 1].hwnd : 0;
          case 3:
            return i > 0 ? sib[i - 1].hwnd : 0;
          case 4:
            return w.owner ? w.owner.hwnd : 0;
          case 5:
            return w.children.length ? w.children[0].hwnd : 0;
          case 6: {
            const pop = [...wm.desktop.children].find(
              (o) =>
                o.owner === w &&
                o.style & WS.visible &&
                !(o.style & WS.disabled)
            );
            return pop ? pop.hwnd : 0;
          }
        }
        return 0;
      },
    ],
    GetLastActivePopup: [
      1,
      (h) => {
        const w = W(h);
        if (!w) return 0;
        const a = wm.active;
        return a && a.owner === w && a.style & WS.visible ? a.hwnd : w.hwnd;
      },
    ],
    GetDlgItem: [
      2,
      (h, id) => {
        const w = W(h);
        if (!w) return 0;
        const c = w.children.find((x) => x.id === (id | 0));
        return c ? c.hwnd : 0;
      },
    ],
    EnumWindows: [
      2,
      function* (proc, lp) {
        for (const t of [...wm.desktop.children]) {
          if (t.destroyed) continue;
          if (!(yield this.callback(proc, [t.hwnd, lp]))) break;
        }
        return 1;
      },
    ],
    EnumThreadWindows: [
      3,
      function* (tid, proc, lp) {
        for (const t of [...wm.desktop.children]) {
          if (t.destroyed) continue;
          if (!(yield this.callback(proc, [t.hwnd, lp]))) break;
        }
        return 1;
      },
    ],
    FindWindowA: [
      2,
      function (cls, title) {
        const cn = cls ? clsName(cls) : null;
        const cname = typeof cn === 'number' ? this.atoms.name(cn) : cn;
        const t = title ? this.str(title) : null;
        const w = wm.desktop.children.find(
          (x) =>
            (!cname || x.cls.name.toLowerCase() === cname.toLowerCase()) &&
            (t === null || x.text === t)
        );
        return w ? w.hwnd : 0;
      },
    ],
    GetWindowThreadProcessId: [
      2,
      (h, p) => {
        if (p) m.w32(p, 0x100);
        return W(h) ? 0x104 : 0;
      },
    ],
    WindowFromPoint: [
      2,
      function* (x, y) {
        const r = yield* wm.fromPoint(x | 0, y | 0);
        return r.w ? r.w.hwnd : 0;
      },
    ],
    ChildWindowFromPoint: [
      3,
      (h, x, y) => {
        const w = W(h) || (h === wm.desktop.hwnd ? wm.desktop : null);
        if (!w) return 0;
        const c = wm.clientOrigin(w);
        const sx = (x | 0) + c.x;
        const sy = (y | 0) + c.y;
        const inside = (r) => sx >= r.l && sx < r.r && sy >= r.t && sy < r.b;
        if (w !== wm.desktop && !inside(wm.windowRect(w))) return 0;
        const ch = w.children.find((k) => inside(wm.windowRect(k)));
        return ch ? ch.hwnd : w.hwnd;
      },
    ],
    ChildWindowFromPointEx: [
      4,
      (h, x, y, flags) => {
        const w = W(h) || (h === wm.desktop.hwnd ? wm.desktop : null);
        if (!w) return 0;
        const c = wm.clientOrigin(w);
        const sx = (x | 0) + c.x;
        const sy = (y | 0) + c.y;
        const inside = (r) => sx >= r.l && sx < r.r && sy >= r.t && sy < r.b;
        if (w !== wm.desktop && !inside(wm.windowRect(w))) return 0;
        const ch = w.children.find(
          (k) =>
            inside(wm.windowRect(k)) &&
            !(flags & 1 && !(k.style & WS.visible)) &&
            !(flags & 2 && k.style & WS.disabled) &&
            !(flags & 4 && k.ex & 0x20)
        );
        return ch ? ch.hwnd : w.hwnd;
      },
    ],

    // ---- activation, focus, capture
    GetActiveWindow: [0, () => (wm.active ? wm.active.hwnd : 0)],
    SetActiveWindow: [
      1,
      function* (h) {
        const old = wm.active ? wm.active.hwnd : 0;
        const w = W(h);
        if (w) yield* wm.activate(wm.topLevel(w), 1);
        return old;
      },
    ],
    GetForegroundWindow: [0, () => (wm.active ? wm.active.hwnd : 0)],
    SetForegroundWindow: [
      1,
      function* (h) {
        const w = W(h);
        if (w) yield* wm.activate(wm.topLevel(w), 1);
        return w ? 1 : 0;
      },
    ],
    GetFocus: [0, () => (wm.focus ? wm.focus.hwnd : 0)],
    SetFocus: [
      1,
      function* (h) {
        const w = h ? W(h) : null;
        if (h && !w) return err(1400);
        const old = yield* wm.setFocus(w);
        return old ? old.hwnd : 0;
      },
    ],
    GetCapture: [0, () => (wm.capture ? wm.capture.hwnd : 0)],
    SetCapture: [
      1,
      function* (h) {
        const old = yield* wm.setCapture(W(h));
        return old ? old.hwnd : 0;
      },
    ],
    ReleaseCapture: [
      0,
      function* () {
        yield* wm.setCapture(null);
        return 1;
      },
    ],

    // ---- messages
    SendMessageA: [
      4,
      function* (h, msg, wp, lp) {
        if (h === 0xffff) {
          for (const t of [...wm.desktop.children])
            yield* wm.send(t, msg, wp, lp);
          return 0;
        }
        const w = W(h);
        if (!w) return err(1400);
        return yield* wm.send(w, msg, wp, lp);
      },
    ],
    PostMessageA: [
      4,
      function (h, msg, wp, lp) {
        if (h === 0xffff) {
          for (const t of wm.desktop.children) wm.post(t.hwnd, msg, wp, lp);
          return 1;
        }
        if (h && !W(h)) return err(1400);
        wm.post(h, msg, wp, lp);
        return 1;
      },
    ],
    PostQuitMessage: [
      1,
      function (code) {
        wm.quit = { code };
        wm.wake();
      },
    ],
    PeekMessageA: [
      5,
      function* (p, h, lo, hi, flags) {
        const q = yield* wm.take(h, lo, hi, !!(flags & 1));
        if (!q) {
          if (this.onPeekIdle) {
            const r = this.onPeekIdle();
            if (r) yield r;
          }
          return 0;
        }
        putMsg(p, q);
        for (const hk of wm.hooks.filter((x) => x.type === 3))
          yield this.callback(hk.proc, [0, flags & 1, p]);
        return 1;
      },
    ],
    WaitMessage: [
      0,
      function* () {
        // the page's own work in the program, while it has nothing to do
        if (this.onIdle) yield* this.onIdle();
        const q = yield* wm.take(0, 0, 0, false);
        if (!q) yield wm.waitAny();
        return 1;
      },
    ],
    MsgWaitForMultipleObjects: [
      5,
      function* (n, handles, all, ms, mask) {
        const wait = (name, ...a) =>
          this.apis.get(`kernel32.dll!${name}`).fn.apply(this, a);
        const t0 = this.ticks();
        let woken = null;
        for (;;) {
          const input = yield* inputWaiting(mask);
          if (all && n) {
            // every object, and input too
            if (input) {
              let r = wait('WaitForMultipleObjects', n, handles, 1, 0);
              if (r && r.next) r = yield* r;
              if (!r) return 0;
            }
          } else
            for (let i = 0; i < n; i++) {
              const h = m.r32(handles + 4 * i) >>> 0;
              let r = wait('WaitForSingleObject', h, 0);
              if (r && r.next) r = yield* r;
              if (!r) return i;
              if ((r | 0) === -1) return -1;
            }
          if (input && !all) return n;
          if (input && !n) return 0;
          const left = ms === 0xffffffff ? ms : ms - (this.ticks() - t0);
          if (left <= 0) return 0x102;
          // the page's own work in the program, as in WaitMessage
          if (!woken && this.onIdle) {
            yield* this.onIdle();
            woken = { done: true };
            continue;
          }
          if (!woken || woken.done) {
            const next = (woken = { done: false });
            next.promise = wm.waitAny().then(() => (next.done = true));
          }
          // an object can be set without waking the queue
          const nap = Math.min(left, n ? MSG_WAIT_POLL_MS : 0x7fffffff);
          let timer;
          const late = new Promise((r) => (timer = setTimeout(r, nap)));
          yield ms === 0xffffffff && !n
            ? woken.promise
            : Promise.race([woken.promise, late]);
          clearTimeout(timer);
        }
      },
    ],
    TranslateMessage: [
      1,
      function (p) {
        const q = getMsg(p);
        const raw =
          wm.lastKeyChar &&
          wm.lastKeyChar.time === q.time &&
          wm.lastKeyChar.vk === q.wp
            ? wm.lastKeyChar.char
            : null;
        return user.translate({ ...q, char: raw }) ? 1 : 0;
      },
    ],
    DispatchMessageA: [
      1,
      function* (p) {
        return yield* user.dispatch(getMsg(p));
      },
    ],
    IsDialogMessage: [2, () => 0],
    GetMessagePos: [
      0,
      () => (((wm.msgPos.y & 0xffff) << 16) | (wm.msgPos.x & 0xffff)) >>> 0,
    ],
    GetMessageTime: [0, () => wm.msgTime],
    CallWindowProcA: [
      5,
      function* (proc, h, msg, wp, lp) {
        return yield this.callback(proc, [h, msg, wp, lp]);
      },
    ],
    DefWindowProcA: [
      4,
      function* (h, msg, wp, lp) {
        return yield* user.defProc(W(h), msg, wp, lp);
      },
    ],
    DefFrameProcA: [
      5,
      function* (h, client, msg, wp, lp) {
        return yield* user.defProc(W(h), msg, wp, lp);
      },
    ],
    DefMDIChildProcA: [
      4,
      function* (h, msg, wp, lp) {
        return yield* user.defProc(W(h), msg, wp, lp);
      },
    ],
    TranslateMDISysAccel: [2, () => 0],
    SetTimer: [
      4,
      function (h, id, ms, proc) {
        if (h && !W(h)) return err(1400);
        if (!h) id = id || (wm.nextTimerId = (wm.nextTimerId || 0x7f00) + 1);
        return wm.setTimer(h, id, ms, proc);
      },
    ],
    KillTimer: [2, (h, id) => (wm.killTimer(h, id) ? 1 : 0)],
    SetWindowsHookExA: [
      4,
      function (type, proc) {
        const hk = { kind: 'hook', type: type | 0, proc };
        wm.hooks.push(hk);
        return this.newHandle(hk);
      },
    ],
    UnhookWindowsHookEx: [
      1,
      function (h) {
        const hk = this.obj(h, 'hook');
        if (!hk) return 0;
        wm.hooks.splice(wm.hooks.indexOf(hk), 1);
        this.closeHandle(h);
        return 1;
      },
    ],
    CallNextHookEx: [4, () => 0],

    // ---- painting
    BeginPaint: [
      2,
      function* (h, ps) {
        const w = W(h);
        return w ? yield* user.beginPaint(w, ps) : 0;
      },
    ],
    EndPaint: [
      2,
      (h, ps) => {
        const w = W(h);
        if (!w) return 0;
        const r = user.endPaint(w, ps);
        // the page may draw over what a window has just painted
        if (host.onPainted) host.onPainted(w);
        return r;
      },
    ],
    GetDC: [
      1,
      (h) => {
        if (!h) return user.windowDC(null, { client: true });
        const w = W(h);
        if (!w) return 0;
        return user.privateDC(w) || user.windowDC(w, { client: true });
      },
    ],
    GetDCEx: [
      3,
      (h, rgn, flags) => {
        const w = h ? W(h) : null;
        if (h && !w) return 0;
        // DCX_WINDOW and DCX_CACHE ask for another than the private one
        const own = w && !(flags & 3) ? user.privateDC(w) : 0;
        if (own) return own;
        return user.windowDC(w, {
          client: !(flags & 1),
          clipChildren: flags & 8 ? true : undefined,
          clipSiblings: !!(flags & 0x10),
        });
      },
    ],
    GetWindowDC: [
      1,
      (h) => {
        const w = h ? W(h) : null;
        return user.windowDC(w, { client: false });
      },
    ],
    ReleaseDC: [
      2,
      (h, dc) => {
        const r = user.releaseDC(dc);
        // what was drawn through the window's DC shows now, not at the next paint
        wm.present();
        return r;
      },
    ],
    InvalidateRect: [
      3,
      (h, p, erase) => {
        if (!h) {
          wm.invalidateScreen({ l: 0, t: 0, r: wm.screen.w, b: wm.screen.h });
          return 1;
        }
        const w = W(h);
        if (!w) return 0;
        wm.invalidate(
          w,
          p ? rect(p) : null,
          !!erase,
          !(w.style & WS.clipChildren)
        );
        return 1;
      },
    ],
    ValidateRect: [
      2,
      (h, p) => {
        const w = W(h);
        if (!w) return 0;
        wm.validate(w, p ? rect(p) : null);
        return 1;
      },
    ],
    GetUpdateRect: [
      3,
      function* (h, p, erase) {
        const w = W(h);
        if (!w) return 0;
        const box = rgnBox(w.upd);
        if (p) putRect(p, box || { l: 0, t: 0, r: 0, b: 0 });
        if (box && erase && w.erase) {
          const dc = user.windowDC(w, { client: true });
          w.erase = false;
          yield* wm.send(w, WM.ERASEBKGND, dc, 0);
          user.releaseDC(dc);
        }
        return box ? 1 : 0;
      },
    ],
    RedrawWindow: [
      4,
      function* (h, p, rgn, flags) {
        const w = h ? W(h) : wm.desktop;
        if (!w) return 0;
        const rc = p ? rect(p) : null;
        const kids =
          flags & 0x80
            ? true
            : flags & 0x40
              ? false
              : !(w.style & WS.clipChildren);
        if (flags & 0x400) {
          w.ncDirty = true;
          if (kids) for (const d of wm.descendants(w)) d.ncDirty = true;
        }
        if (flags & 1) {
          if (w === wm.desktop)
            wm.invalidateScreen(
              rc || { l: 0, t: 0, r: wm.screen.w, b: wm.screen.h }
            );
          else wm.invalidate(w, rc, !!(flags & 4), kids);
        }
        if (flags & 2) w.internalPaint = true;
        if (flags & 8) {
          wm.validate(w, rc);
          if (flags & 0x800) w.ncDirty = false;
        }
        if (flags & 0x100) yield* wm.updateNow(w, kids);
        else if (flags & 0x200 && w.erase) {
          const dc = user.windowDC(w, { client: true });
          w.erase = false;
          yield* wm.send(w, WM.ERASEBKGND, dc, 0);
          user.releaseDC(dc);
        }
        wm.present();
        return 1;
      },
    ],
    UpdateWindow: [
      1,
      function* (h) {
        const w = W(h);
        if (!w) return 0;
        yield* wm.updateNow(w, true);
        wm.present();
        return 1;
      },
    ],
    LockWindowUpdate: [1, () => 1],
    ScrollWindow: [
      5,
      function* (h, dx, dy, p, clipP) {
        const w = W(h);
        if (!w) return 0;
        dx |= 0;
        dy |= 0;
        if (!p)
          for (const c of w.children)
            yield* wm.setPos(
              c,
              0,
              c.x + dx,
              c.y + dy,
              c.w,
              c.h,
              SWP.noSize | SWP.noZOrder | SWP.noActivate
            );
        wm.invalidate(w, p ? rect(p) : null, true, true);
        return 1;
      },
    ],
    ScrollWindowEx: [
      8,
      function* (h, dx, dy, p, clipP, rgn, upd, flags) {
        const w = W(h);
        if (!w) return 0;
        dx |= 0;
        dy |= 0;
        if (flags & 1)
          for (const c of w.children)
            yield* wm.setPos(
              c,
              0,
              c.x + dx,
              c.y + dy,
              c.w,
              c.h,
              SWP.noSize | SWP.noZOrder | SWP.noActivate
            );
        const area = p
          ? rect(p)
          : { l: 0, t: 0, r: w.cl.r - w.cl.l, b: w.cl.b - w.cl.t };
        if (flags & 2) wm.invalidate(w, area, !!(flags & 4), true);
        if (upd) putRect(upd, area);
        return 2;
      },
    ],

    // ---- coordinates and rectangles
    GetWindowRect: [
      2,
      (h, p) => {
        const w = W(h) || (h === wm.desktop.hwnd ? wm.desktop : null);
        if (!w) return 0;
        putRect(
          p,
          w === wm.desktop
            ? { l: 0, t: 0, r: wm.screen.w, b: wm.screen.h }
            : wm.windowRect(w)
        );
        return 1;
      },
    ],
    GetClientRect: [
      2,
      (h, p) => {
        const w = W(h) || (h === wm.desktop.hwnd ? wm.desktop : null);
        if (!w) return 0;
        putRect(p, { l: 0, t: 0, r: w.cl.r - w.cl.l, b: w.cl.b - w.cl.t });
        return 1;
      },
    ],
    ClientToScreen: [
      2,
      (h, p) => {
        const w = W(h) || wm.desktop;
        const o = wm.clientOrigin(w);
        m.w32(p, m.r32(p) + o.x);
        m.w32(p + 4, m.r32(p + 4) + o.y);
        return 1;
      },
    ],
    ScreenToClient: [
      2,
      (h, p) => {
        const w = W(h) || wm.desktop;
        const o = wm.clientOrigin(w);
        m.w32(p, m.r32(p) - o.x);
        m.w32(p + 4, m.r32(p + 4) - o.y);
        return 1;
      },
    ],
    MapWindowPoints: [
      4,
      (from, to, p, n) => {
        const a = from
          ? wm.clientOrigin(W(from) || wm.desktop)
          : { x: 0, y: 0 };
        const b = to ? wm.clientOrigin(W(to) || wm.desktop) : { x: 0, y: 0 };
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        for (let i = 0; i < n; i++) {
          m.w32(p + 8 * i, m.r32(p + 8 * i) + dx);
          m.w32(p + 8 * i + 4, m.r32(p + 8 * i + 4) + dy);
        }
        return ((dy & 0xffff) << 16) | (dx & 0xffff);
      },
    ],
    AdjustWindowRectEx: [
      4,
      (p, style, menu, ex) => {
        const fake = {
          style,
          ex,
          menu: menu ? 1 : 0,
          scroll: [
            { shown: !!(style & WS.hscroll) },
            { shown: !!(style & WS.vscroll) },
          ],
        };
        const f = user.frame(fake);
        const r = rect(p);
        putRect(p, {
          l: r.l - f.b - f.edge,
          t: r.t - f.b - f.caption - f.menu - f.edge,
          r: r.r + f.b + f.edge,
          b: r.b + f.b + f.edge,
        });
        return 1;
      },
    ],
    SetRect: [
      5,
      (p, l, t, r, b) => {
        putRect(p, { l, t, r, b });
        return 1;
      },
    ],
    OffsetRect: [
      3,
      (p, dx, dy) => {
        const r = rect(p);
        putRect(p, { l: r.l + dx, t: r.t + dy, r: r.r + dx, b: r.b + dy });
        return 1;
      },
    ],
    InflateRect: [
      3,
      (p, dx, dy) => {
        const r = rect(p);
        putRect(p, { l: r.l - dx, t: r.t - dy, r: r.r + dx, b: r.b + dy });
        return 1;
      },
    ],
    IntersectRect: [
      3,
      (d, a, b) => {
        const x = rcAnd(rect(a), rect(b));
        putRect(d, x || { l: 0, t: 0, r: 0, b: 0 });
        return x ? 1 : 0;
      },
    ],
    SubtractRect: [
      3,
      (d, a, b) => {
        const box = rgnBox(rgnMinusRect([rect(a)], rect(b)));
        putRect(d, box || { l: 0, t: 0, r: 0, b: 0 });
        return box ? 1 : 0;
      },
    ],
    UnionRect: [
      3,
      (d, a, b) => {
        const A = rect(a);
        const B = rect(b);
        const ea = A.l >= A.r || A.t >= A.b;
        const eb = B.l >= B.r || B.t >= B.b;
        const u = ea
          ? B
          : eb
            ? A
            : {
                l: Math.min(A.l, B.l),
                t: Math.min(A.t, B.t),
                r: Math.max(A.r, B.r),
                b: Math.max(A.b, B.b),
              };
        putRect(d, ea && eb ? { l: 0, t: 0, r: 0, b: 0 } : u);
        return ea && eb ? 0 : 1;
      },
    ],
    EqualRect: [
      2,
      (a, b) => {
        const A = rect(a);
        const B = rect(b);
        return A.l === B.l && A.t === B.t && A.r === B.r && A.b === B.b ? 1 : 0;
      },
    ],
    IsRectEmpty: [
      1,
      (p) => {
        const r = rect(p);
        return r.l >= r.r || r.t >= r.b ? 1 : 0;
      },
    ],
    PtInRect: [
      3,
      (p, x, y) => {
        const r = rect(p);
        x |= 0;
        y |= 0;
        return x >= r.l && x < r.r && y >= r.t && y < r.b ? 1 : 0;
      },
    ],

    // ---- system information
    GetSystemMetrics: [1, (i) => winMetric(i, wm.screen)],
    GetSysColor: [
      1,
      (i) => {
        const c = WIN_SYSCOLORS[i] ?? 0;
        // the page may give a program its own system colours (host.sysColorFor)
        return host.sysColorFor ? host.sysColorFor(i, c) : c;
      },
    ],
    GetDoubleClickTime: [0, () => 500],
    SystemParametersInfoA: [
      4,
      function (action, wp, p) {
        switch (action) {
          case 0x30:
            putRect(p, { l: 0, t: 0, r: wm.screen.w, b: wm.screen.h });
            return 1;
          case 0x29: {
            m.fill(p + 4, 336, 0);
            [1, 16, 16, 18, 18].forEach((v, i) => m.w32(p + 4 + 4 * i, v));
            const font = (at, weight) => {
              m.w32(at, -11);
              m.w32(at + 16, weight);
              this.putStr(at + 28, 'Tahoma', 32);
            };
            font(p + 24, 700);
            m.w32(p + 84, 16);
            m.w32(p + 88, 16);
            font(p + 92, 700);
            m.w32(p + 152, 18);
            m.w32(p + 156, 18);
            font(p + 160, 400);
            font(p + 220, 400);
            font(p + 280, 400);
            return 1;
          }
          case 0x1f:
            m.fill(p, 60, 0);
            m.w32(p, -11);
            m.w32(p + 16, 400);
            this.putStr(p + 28, 'Tahoma', 32);
            return 1;
          case 0x26:
          case 0x1008:
          case 0x1012:
          case 0x100a:
          case 0x1018:
            if (p) m.w32(p, action === 0x1008 ? 1 : 0);
            return 1;
          default:
            if (p && action < 0x2000 && (action & 1) === 0) m.w32(p, 0);
            return 1;
        }
      },
    ],
    MessageBeep: [
      1,
      () => {
        if (wm.onBeep) wm.onBeep();
        return 1;
      },
    ],
    WinHelpA: [4, () => 0],

    // ---- keyboard
    GetKeyState: [
      1,
      (vk) =>
        (((wm.keys[vk & 0xff] & 0x80 ? 0xff80 : 0) |
          (wm.keys[vk & 0xff] & 1)) <<
          16) >>
        16,
    ],
    GetKeyboardState: [
      1,
      (p) => {
        m.write(p, wm.keys);
        return 1;
      },
    ],
    SetKeyboardState: [
      1,
      (p) => {
        wm.keys.set(m.read(p, 256));
        return 1;
      },
    ],
    GetKeyboardType: [1, (t) => (t === 0 ? 4 : t === 1 ? 0 : t === 2 ? 12 : 0)],
    GetKeyboardLayout: [1, () => 0x04090409],
    GetKeyboardLayoutList: [
      2,
      (n, p) => {
        if (n && p) m.w32(p, 0x04090409);
        return 1;
      },
    ],
    LoadKeyboardLayoutA: [2, () => 0x04090409],
    ActivateKeyboardLayout: [2, () => 0x04090409],
    MapVirtualKeyA: [
      2,
      (code, type) => {
        if (type === 0) return WIN_SCANCODES[code] || 0;
        if (type === 1) {
          for (const [vk, sc] of Object.entries(WIN_SCANCODES))
            if (sc === code) return Number(vk);
          return 0;
        }
        if (type === 2)
          return code >= 0x30 && code <= 0x5a ? code : code === 0x20 ? 0x20 : 0;
        return 0;
      },
    ],
    GetKeyNameTextA: [
      3,
      function (lp, buf, n) {
        const sc = (lp >> 16) & 0xff;
        let vk = 0;
        for (const [k, s] of Object.entries(WIN_SCANCODES))
          if (s === sc) vk = Number(k);
        const names = {
          8: 'Backspace',
          9: 'Tab',
          13: 'Enter',
          16: 'Shift',
          17: 'Ctrl',
          18: 'Alt',
          27: 'Esc',
          32: 'Space',
          33: 'Page Up',
          34: 'Page Down',
          35: 'End',
          36: 'Home',
          37: 'Left',
          38: 'Up',
          39: 'Right',
          40: 'Down',
          45: 'Insert',
          46: 'Delete',
        };
        const s =
          names[vk] ||
          (vk >= 0x70 && vk <= 0x7b
            ? `F${vk - 0x6f}`
            : vk
              ? String.fromCharCode(vk)
              : '');
        return this.putStr(buf, s, n);
      },
    ],

    // ---- characters
    CharLowerA: [
      1,
      function (p) {
        if (p < 0x10000) return winCaseByte(p & 0xff, false);
        winCaseMem(m, p, this.str(p).length, false);
        return p;
      },
    ],
    CharLowerBuffA: [
      2,
      (p, n) => {
        winCaseMem(m, p, n, false);
        return n;
      },
    ],
    CharUpperBuffA: [
      2,
      (p, n) => {
        winCaseMem(m, p, n, true);
        return n;
      },
    ],
    CharNextA: [1, (p) => (m.r8(p) ? p + 1 : p)],
    // the length includes the NUL, which converts to itself
    CharToOemA: [2, (s, d) => recode(s, d, host.str(s).length + 1, ansiToOem)],
    CharToOemBuffA: [3, (s, d, n) => recode(s, d, n, ansiToOem)],
    OemToCharA: [2, (s, d) => recode(s, d, host.str(s).length + 1, oemToAnsi)],
    OemToCharBuffA: [3, (s, d, n) => recode(s, d, n, oemToAnsi)],
    IsCharAlphaA: [1, (c) => (winCtype1(c & 0xff) & 0x100 ? 1 : 0)],
    IsCharAlphaNumericA: [1, (c) => (winCtype1(c & 0xff) & 0x104 ? 1 : 0)],

    // ---- carets
    CreateCaret: [
      4,
      (h, bmp, cw, ch) => {
        wm.caret = { hwnd: h, w: cw || 1, h: ch || 13, x: 0, y: 0, hidden: 1 };
        caretInvalidate();
        return 1;
      },
    ],
    DestroyCaret: [
      0,
      () => {
        wm.caret = null;
        caretInvalidate();
        return 1;
      },
    ],
    SetCaretPos: [
      2,
      (x, y) => {
        if (!wm.caret) return 0;
        wm.caret.x = x | 0;
        wm.caret.y = y | 0;
        caretInvalidate();
        return 1;
      },
    ],
    GetCaretPos: [
      1,
      (p) => {
        m.w32(p, wm.caret ? wm.caret.x : 0);
        m.w32(p + 4, wm.caret ? wm.caret.y : 0);
        return 1;
      },
    ],
    ShowCaret: [
      1,
      () => {
        if (!wm.caret) return 0;
        if (wm.caret.hidden > 0) wm.caret.hidden--;
        caretInvalidate();
        return 1;
      },
    ],
    HideCaret: [
      1,
      () => {
        if (!wm.caret) return 0;
        wm.caret.hidden++;
        caretInvalidate();
        return 1;
      },
    ],

    // ---- cursors
    SetCursor: [1, (h) => user.setCursor(h)],
    GetCursor: [0, () => wm.cursor],
    ShowCursor: [
      1,
      (show) => {
        wm.cursorCount += show ? 1 : -1;
        if (wm.onCursor) wm.onCursor(wm.cursor);
        return wm.cursorCount;
      },
    ],
    GetCursorPos: [
      1,
      (p) => {
        m.w32(p, wm.cursorPos.x);
        m.w32(p + 4, wm.cursorPos.y);
        return 1;
      },
    ],

    // ---- scroll bars
    GetScrollInfo: [
      3,
      function* (h, bar, p) {
        const w = W(h);
        if (!w) return 0;
        if (bar === 2) return yield* wm.send(w, 0xea, 0, p);
        const info = w.scroll[bar];
        const mask = m.r32(p + 4);
        if (mask & 1) {
          m.w32(p + 8, info.min);
          m.w32(p + 12, info.max);
        }
        if (mask & 2) m.w32(p + 16, info.page);
        if (mask & 4) m.w32(p + 20, info.pos);
        if (mask & 0x10) m.w32(p + 24, info.track ?? info.pos);
        return 1;
      },
    ],
    SetScrollInfo: [
      4,
      function* (h, bar, p, redraw) {
        const w = W(h);
        if (!w) return 0;
        if (bar === 2) return yield* wm.send(w, 0xe9, redraw, p);
        const si = {
          mask: m.r32(p + 4),
          min: m.r32(p + 8),
          max: m.r32(p + 12),
          page: m.r32(p + 16) >>> 0,
          pos: m.r32(p + 20),
        };
        return yield* user.setScroll(w, bar, si, !!redraw);
      },
    ],
    GetScrollPos: [
      2,
      function* (h, bar) {
        const w = W(h);
        if (!w) return 0;
        if (bar === 2) return yield* wm.send(w, 0xe1, 0, 0);
        return w.scroll[bar].pos;
      },
    ],
    SetScrollPos: [
      4,
      function* (h, bar, pos, redraw) {
        const w = W(h);
        if (!w) return 0;
        if (bar === 2) return yield* wm.send(w, 0xe0, pos, redraw);
        const old = w.scroll[bar].pos;
        yield* user.setScroll(w, bar, { mask: 4, pos: pos | 0 }, !!redraw);
        return old;
      },
    ],
    GetScrollRange: [
      4,
      function* (h, bar, lo, hi) {
        const w = W(h);
        if (!w) return 0;
        if (bar === 2) {
          yield* wm.send(w, 0xe3, lo, hi);
          return 1;
        }
        m.w32(lo, w.scroll[bar].min);
        m.w32(hi, w.scroll[bar].max);
        return 1;
      },
    ],
    SetScrollRange: [
      5,
      function* (h, bar, lo, hi, redraw) {
        const w = W(h);
        if (!w) return 0;
        if (bar === 2) return yield* wm.send(w, redraw ? 0xe6 : 0xe2, lo, hi);
        yield* user.setScroll(
          w,
          bar,
          { mask: 1, min: lo | 0, max: hi | 0 },
          !!redraw
        );
        return 1;
      },
    ],
    ShowScrollBar: [
      3,
      function* (h, bar, show) {
        const w = W(h);
        if (!w) return 0;
        if (bar === 2) {
          yield* wm.show(w, show ? 5 : 0);
          return 1;
        }
        const bars = bar === 3 ? [0, 1] : [bar];
        let change = false;
        for (const b of bars) {
          if (w.scroll[b].shown !== !!show) change = true;
          w.scroll[b].shown = !!show;
          const bit = b ? WS.vscroll : WS.hscroll;
          w.style = show ? w.style | bit : w.style & ~bit;
        }
        if (change)
          yield* wm.setPos(
            w,
            0,
            0,
            0,
            0,
            0,
            SWP.noSize |
              SWP.noMove |
              SWP.noZOrder |
              SWP.noActivate |
              SWP.frameChanged
          );
        return 1;
      },
    ],
    EnableScrollBar: [
      3,
      function (h, bar, arrows) {
        const w = W(h);
        if (!w) return 0;
        for (const b of bar === 3 ? [0, 1] : [bar]) {
          const info = scrollInfoOf(w, b);
          if (info) info.disabled = arrows;
        }
        user.ncPaint(w, wm.active === wm.topLevel(w));
        return 1;
      },
    ],

    // ---- drawing helpers
    DrawTextA: [
      5,
      function (h, s, n, p, fmt) {
        const dc = dcOf(h);
        if (!dc) return 0;
        const str =
          (n | 0) < 0 ? this.str(s) : String.fromCharCode(...m.read(s, n));
        const r = user.draw.text(dc, str, rect(p), fmt);
        if (fmt & 0x400) putRect(p, r.rect);
        return r.height;
      },
    ],
    DrawEdge: [
      4,
      (h, p, edge, flags) => {
        const dc = dcOf(h);
        if (!dc) return 0;
        const r = user.draw.edge(dc, rect(p), edge, flags);
        if (flags & 0x2000) putRect(p, r);
        return 1;
      },
    ],
    DrawFocusRect: [
      2,
      (h, p) => {
        const dc = dcOf(h);
        if (dc) user.draw.focusRect(dc, rect(p));
        return 1;
      },
    ],
    DrawFrameControl: [
      4,
      (h, p, type, state) => {
        const dc = dcOf(h);
        return dc ? user.draw.frameControl(dc, rect(p), type, state) : 0;
      },
    ],
    FillRect: [
      3,
      (h, p, br) => {
        const dc = dcOf(h);
        if (dc) user.draw.fillRect(dc, rect(p), br);
        return 1;
      },
    ],
    FrameRect: [
      3,
      (h, p, br) => {
        const dc = dcOf(h);
        if (dc) user.draw.frameRect(dc, rect(p), br);
        return 1;
      },
    ],

    // ---- resources
    LoadStringA: [
      4,
      function (inst, id, buf, n) {
        const s = this.res.string(id);
        if (s === null) {
          if (n > 0) m.w8(buf, 0);
          return 0;
        }
        let out = '';
        for (const ch of s) {
          const b = charToCp1252(ch.charCodeAt(0));
          out += String.fromCharCode(b < 0 ? 0x3f : b);
        }
        return this.putStr(buf, out, n);
      },
    ],

    // ---- clipboard
    OpenClipboard: [
      1,
      (h) => {
        if (clip.open) return 0;
        clip.open = h || -1;
        return 1;
      },
    ],
    CloseClipboard: [
      0,
      function () {
        if (!clip.open) return 0;
        clip.open = 0;
        if (this.onClipboard) this.onClipboard(clip);
        return 1;
      },
    ],
    EmptyClipboard: [
      0,
      () => {
        clip.data.clear();
        clip.seq++;
        return 1;
      },
    ],
    SetClipboardData: [
      2,
      function (fmt, hmem) {
        const n = hmem ? this.heap.sizeOf(hmem) : 0;
        clip.data.set(fmt, hmem ? m.read(hmem, n) : null);
        clip.seq++;
        return hmem;
      },
    ],
    GetClipboardData: [
      1,
      function (fmt) {
        const d = clip.data.get(fmt);
        if (!d) return 0;
        const p = this.heap.alloc(Math.max(d.length, 1));
        m.write(p, d);
        return p;
      },
    ],
    EnumClipboardFormats: [
      1,
      (fmt) => {
        const list = [...clip.data.keys()];
        if (!fmt) return list[0] || 0;
        const i = list.indexOf(fmt);
        return i >= 0 && i + 1 < list.length ? list[i + 1] : 0;
      },
    ],
    RegisterClipboardFormatA: [
      1,
      function (p) {
        return this.atoms.add(this.str(p));
      },
    ],
    RegisterWindowMessageA: [
      1,
      function (p) {
        return this.atoms.add(this.str(p));
      },
    ],
  });

  // ---- clip regions and coordinates of a device context
  const point = (p, q) => {
    if (!p) return;
    m.w32(p, q.x);
    m.w32(p + 4, q.y);
  };
  /** Region kind: NULLREGION, SIMPLEREGION or COMPLEXREGION. */
  const kindOf = (rects) => Math.min(rects.length, 2) + 1;
  /** Give a field of a DC to the program. */
  const get = (key) => [
    2,
    (h, p) => {
      const dc = dcOf(h);
      if (dc) point(p, dc[key]);
      return dc ? 1 : 0;
    },
  ];
  const offset = (key) => [
    4,
    (h, dx, dy, old) => {
      const dc = dcOf(h);
      if (!dc) return 0;
      const { x, y } = dc[key];
      point(old, dc[key]);
      dc[key] = { x: x + (dx | 0), y: y + (dy | 0) };
      return 1;
    },
  ];
  const scale = (key) => [
    6,
    (h, xn, xd, yn, yd, old) => {
      const dc = dcOf(h);
      if (!dc) return 0;
      const { x, y } = dc[key];
      point(old, dc[key]);
      // the fixed mapping modes keep their extents
      if (dc.mapMode >= 7)
        dc[key] = {
          x: Math.trunc((x * (xn | 0)) / (xd | 0)) || 1,
          y: Math.trunc((y * (yn | 0)) / (yd | 0)) || 1,
        };
      return 1;
    },
  ];
  /** Convert an array of points in place. */
  const convert = (how) => [
    3,
    (h, p, n) => {
      const dc = dcOf(h);
      if (!dc) return 0;
      for (let q = p; q < p + 8 * n; q += 8)
        point(q, host.gdi[how](dc, m.r32(q), m.r32(q + 4)));
      return 1;
    },
  ];
  /** Combine a region (0 for none) with a DC's clip region; `mode` is RGN_*. */
  const clipTo = (h, rgn, mode) => {
    const dc = dcOf(h);
    if (!dc || mode < 1 || mode > 5) return 0;
    if (!rgn && mode === 5) {
      dc.appClip = null;
      return 2;
    }
    const o = rgn ? host.obj(rgn) : null;
    if (!o || !o.rects) return 0;
    const minus = (x, y) => y.reduce((acc, rc) => rgnMinusRect(acc, rc), x);
    const B = o.rects.filter((r) => r.r > r.l && r.b > r.t);
    // without a clip region of its own a DC draws everywhere
    const A = dc.appClip || [{ l: -0x8000, t: -0x8000, r: 0x8000, b: 0x8000 }];
    const out = {
      1: () => rgnAnd(A, B),
      2: () => [...A, ...minus(B, A)],
      3: () => [...minus(A, B), ...minus(B, A)],
      4: () => minus(A, B),
      5: () => B,
    }[mode]();
    dc.appClip = out.map((r) => ({ ...r }));
    return kindOf(dc.appClip);
  };
  host.define('gdi32.dll', {
    SelectClipRgn: [2, (h, rgn) => clipTo(h, rgn, 5)],
    ExtSelectClipRgn: [3, clipTo],
    GetViewportOrgEx: get('vpOrg'),
    GetViewportExtEx: get('vpExt'),
    GetWindowExtEx: get('winExt'),
    OffsetViewportOrgEx: offset('vpOrg'),
    OffsetWindowOrgEx: offset('winOrg'),
    ScaleViewportExtEx: scale('vpExt'),
    ScaleWindowExtEx: scale('winExt'),
    LPtoDP: convert('toDev'),
    DPtoLP: convert('toLog'),
  });

  host.define('ntdll.dll', {
    NtdllDefWindowProc_A: [
      4,
      function* (h, msg, wp, lp) {
        return yield* user.defProc(W(h), msg, wp, lp);
      },
    ],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32User32 };
