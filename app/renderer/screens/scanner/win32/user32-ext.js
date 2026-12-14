/**
 * @file user32 and gdi32 calls MFC programs use beyond the base set, dialogs
 * built from dialog templates, and menus built from menu resources.
 * - A dialog's own procedure runs before the default handling, as in
 *   DefDlgProc.
 */

/**
 * Install the stand-ins.
 * @param {Win32Host} host
 */
function win32User32Ext(host) {
  const m = host.mem;
  const wm = host.wm;
  const user = host.user;
  const api = (dll, name) => host.apis.get(`${dll}!${name}`);
  function* run(dll, name, ...a) {
    const r = api(dll, name).fn.apply(host, a);
    return r && typeof r.next === 'function' ? yield* r : r;
  }
  const U = (name, ...a) => run('user32.dll', name, ...a);
  const G = (name, ...a) => run('gdi32.dll', name, ...a);
  const sync = (dll, name, ...a) => api(dll, name).fn.apply(host, a);
  const W = (h) => wm.win(h);
  const wa = (p) => (p < 0x10000 ? p : host.dataStr(host.wstr(p)));
  const rect = (p) => ({
    l: m.r32(p) | 0,
    t: m.r32(p + 4) | 0,
    r: m.r32(p + 8) | 0,
    b: m.r32(p + 12) | 0,
  });
  const putRect = (p, r) =>
    [r.l, r.t, r.r, r.b].forEach((v, i) => m.w32(p + 4 * i, v));
  const WM_QUIT = 0x12;

  // ---- keyboard shortcuts and dialog keys ------------------------------------
  // Both are off unless the program's page sets host.dialogKeys.
  /** Shortcut table from the program's resources. */
  function loadAccel(name) {
    let key = name < 0x10000 ? name : host.str(name);
    // the page may point a table the program asks for at another it has
    if (host.accelNames && host.accelNames[key] !== undefined)
      key = host.accelNames[key];
    const res = host.res.find(9, key);
    const rows = [];
    if (res) {
      const { at, size } = host.res.data(res);
      for (let p = at; p + 8 <= at + size; p += 8)
        rows.push({
          flags: m.r16(p),
          key: m.r16(p + 2),
          cmd: m.r16(p + 4),
        });
    }
    return host.newHandle({ kind: 'accel', rows });
  }
  const held = (vk) => !!(wm.keys[vk] & 0x80);
  /** Send the command of a shortcut that matches the key message. */
  function* translateAccel(h, acc, pmsg) {
    const t = host.dialogKeys ? host.obj(acc, 'accel') : null;
    const w = W(h);
    if (!t || !t.rows || !w || w.style & WS.disabled) return 0;
    const msg = m.r32(pmsg + 4);
    const key = m.r32(pmsg + 8) & 0xffff;
    const virt = msg === WM.KEYDOWN || msg === WM.SYSKEYDOWN;
    if (!virt && msg !== WM.CHAR) return 0;
    const row = t.rows.find(
      (r) =>
        !!(r.flags & 1) === virt &&
        r.key === key &&
        (!virt ||
          (!!(r.flags & 4) === held(0x10) &&
            !!(r.flags & 8) === held(0x11) &&
            !!(r.flags & 0x10) === held(0x12)))
    );
    if (!row) return 0;
    yield* wm.send(w, WM.COMMAND, (0x10000 | row.cmd) >>> 0, 0);
    return 1;
  }
  /** Enter, Esc and Tab in a dialog the program runs itself. */
  function* dialogKey(h, pmsg) {
    const d = host.dialogKeys ? W(h) : null;
    const target = W(m.r32(pmsg));
    if (!d || !target || m.r32(pmsg + 4) !== WM.KEYDOWN) return 0;
    if (target !== d && !wm.isAncestor(d, target)) return 0;
    const vk = m.r32(pmsg + 8);
    if (vk !== 0x0d && vk !== 0x1b && vk !== 9) return 0;
    const wants = yield* wm.send(target, WM.GETDLGCODE, vk, pmsg);
    if (wants & 4 || (vk === 9 && wants & 2)) return 0;
    const live = (c) => wm.visible(c) && !(c.style & WS.disabled);
    const button = (c) => c.cls.name.toLowerCase() === 'button';
    if (vk === 9) {
      const stops = [...d.children]
        .reverse()
        .filter((c) => c.style & WS.tabStop && live(c));
      const i = stops.indexOf(wm.focus);
      const next =
        stops[(i + (held(0x10) ? -1 : 1) + stops.length) % stops.length];
      if (next) yield* wm.setFocus(next);
      return 1;
    }
    let c;
    if (vk === 0x1b) c = d.children.find((x) => x.id === 2);
    else {
      const push = (x) => button(x) && (x.style & 0xf) <= 1;
      c =
        (wm.focus && wm.focus.parent === d && push(wm.focus) && wm.focus) ||
        d.children.find((x) => button(x) && (x.style & 0xf) === 1) ||
        d.children.find((x) => x.id === 1);
    }
    if (c && !live(c)) return 1;
    if (c || vk === 0x1b)
      yield* wm.send(d, WM.COMMAND, c ? c.id : 2, c ? c.hwnd : 0);
    return 1;
  }

  // ---- menus from resources -------------------------------------------------
  /** A menu built from the program's menu resource (standard or extended template). */
  function loadMenu(name) {
    const key = name < 0x10000 ? name : host.str(name);
    const res = host.res.find(4, key);
    if (!res) return 0;
    let p = host.res.data(res).at;
    const ex = m.r16(p) === 1;
    const make = (popup) => host.menus.newMenu(popup);
    const add = (h, it) =>
      host.menus.menu(h).items.push({
        type: 0,
        state: 0,
        id: 0,
        sub: 0,
        text: '',
        data: 0,
        ...it,
      });
    const readStd = (h) => {
      for (;;) {
        const opt = m.r16(p);
        p += 2;
        let id = 0;
        if (!(opt & 0x10)) {
          id = m.r16(p);
          p += 2;
        }
        const text = host.wstr(p);
        p += 2 * (text.length + 1);
        if (opt & 0x10) {
          const sub = make(true);
          add(h, { sub, text, state: opt & 0xb, type: opt & 0x4060 });
          readStd(sub);
        } else if (!id && !text && !(opt & ~0x80)) add(h, { type: 0x800 });
        else add(h, { id, text, state: opt & 0xb, type: opt & 0x4060 });
        if (opt & 0x80) return;
      }
    };
    const readEx = (h) => {
      for (;;) {
        p = (p + 3) & ~3;
        const type = m.r32(p);
        const state = m.r32(p + 4);
        const id = m.r32(p + 8);
        const flags = m.r16(p + 12);
        p += 14;
        const text = host.wstr(p);
        p += 2 * (text.length + 1);
        if (flags & 1) {
          p = ((p + 3) & ~3) + 4;
          const sub = make(true);
          add(h, { sub, text, state, type });
          readEx(sub);
        } else add(h, { id, text, state, type });
        if (flags & 0x80) return;
      }
    };
    const h = make(false);
    if (ex) {
      p += 4 + m.r16(p + 2);
      readEx(h);
    } else {
      p += 4;
      readStd(h);
    }
    // the page may change a menu before the program sees it (host.onMenuLoaded)
    if (host.onMenuLoaded) host.onMenuLoaded(h);
    return h;
  }

  // ---- dialogs from templates ---------------------------------------------
  const ATOM_CLASS = {
    0x80: 'Button',
    0x81: 'Edit',
    0x82: 'Static',
    0x83: 'ListBox',
    0x84: 'ScrollBar',
    0x85: 'ComboBox',
  };
  const rdSzOrd = (p) => {
    const v = m.r16(p);
    if (v === 0) return { v: '', p: p + 2 };
    if (v === 0xffff) return { v: m.r16(p + 2), p: p + 4 };
    const s = host.wstr(p);
    return { v: s, p: p + 2 * (s.length + 1) };
  };
  const align4 = (p) => (p + 3) & ~3;
  function parseTemplate(p) {
    const ex = m.r16(p) === 1 && m.r16(p + 2) === 0xffff;
    const d = {};
    if (ex) {
      d.ex = m.r32(p + 8);
      d.style = m.r32(p + 12);
      d.n = m.r16(p + 16);
      [d.x, d.y, d.cx, d.cy] = [18, 20, 22, 24].map(
        (o) => (m.r16(p + o) << 16) >> 16
      );
      p += 26;
    } else {
      d.style = m.r32(p);
      d.ex = m.r32(p + 4);
      d.n = m.r16(p + 8);
      [d.x, d.y, d.cx, d.cy] = [10, 12, 14, 16].map(
        (o) => (m.r16(p + o) << 16) >> 16
      );
      p += 18;
    }
    let r = rdSzOrd(p);
    d.menu = r.v;
    r = rdSzOrd(r.p);
    d.cls = r.v;
    r = rdSzOrd(r.p);
    d.title = r.v;
    p = r.p;
    if (d.style & 0x40) {
      d.pt = m.r16(p);
      p += 2;
      if (ex) {
        d.weight = m.r16(p);
        d.italic = m.r8(p + 2);
        p += 4;
      }
      d.face = host.wstr(p);
      p += 2 * (d.face.length + 1);
    }
    d.items = [];
    for (let i = 0; i < d.n; i++) {
      p = align4(p);
      const it = {};
      if (ex) {
        it.ex = m.r32(p + 4);
        it.style = m.r32(p + 8);
        [it.x, it.y, it.cx, it.cy] = [12, 14, 16, 18].map(
          (o) => (m.r16(p + o) << 16) >> 16
        );
        it.id = m.r32(p + 20);
        p += 24;
      } else {
        it.style = m.r32(p);
        it.ex = m.r32(p + 4);
        [it.x, it.y, it.cx, it.cy] = [8, 10, 12, 14].map(
          (o) => (m.r16(p + o) << 16) >> 16
        );
        it.id = m.r16(p + 16);
        p += 18;
      }
      r = rdSzOrd(p);
      it.cls = typeof r.v === 'number' ? ATOM_CLASS[r.v] || `#${r.v}` : r.v;
      r = rdSzOrd(r.p);
      it.title = r.v;
      p = r.p;
      const extra = m.r16(p);
      p += 2 + extra;
      d.items.push(it);
    }
    return d;
  }
  host.dialogLog = [];
  function* createDialog(inst, tmpl, parent, proc, param) {
    const d = parseTemplate(tmpl);
    const face = !d.face || /ms shell dlg/i.test(d.face) ? 'Tahoma' : d.face;
    const lf = {
      height: -Math.round(((d.pt || 8) * 96) / 72),
      width: 0,
      escapement: 0,
      weight: d.weight || 400,
      italic: d.italic || 0,
      underline: 0,
      strike: 0,
      charset: 0,
      pitch: 0,
      face,
    };
    const font = host.newHandle({ kind: 'font', lf });
    const met = host.fonts.metrics(lf);
    const bx =
      Math.round(
        host.fonts.extent(
          lf,
          'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
        ) /
          26 +
          1
      ) / 2;
    const by = met.height;
    const X = (v) => Math.round((v * bx) / 4);
    const Y = (v) => Math.round((v * by) / 8);
    const style = d.style & ~0x10000000;
    const f = user.frame({
      style,
      ex: d.ex,
      menu: 0,
      scroll: [{ shown: false }, { shown: false }],
    });
    const cw = X(d.cx);
    const ch = Y(d.cy);
    const ww = cw + 2 * (f.b + f.edge);
    const wh = ch + 2 * (f.b + f.edge) + f.caption;
    let x = X(d.x);
    let y = Y(d.y);
    const pw = W(parent);
    if (d.style & 0x800 /* DS_CENTER */ || !(style & 0x40000000)) {
      const around =
        pw && !(style & 0x40000000)
          ? wm.windowRect(wm.topLevel(pw))
          : { l: 0, t: 0, r: wm.screen.w, b: wm.screen.h };
      if (d.style & 0x800 || (!d.x && !d.y)) {
        x = Math.max(0, (around.l + around.r - ww) >> 1);
        y = Math.max(0, (around.t + around.b - wh) >> 1);
      } else if (pw) {
        x += around.l;
        y += around.t;
      }
    }
    const dlg = yield* wm.create({
      ex: d.ex,
      cls: typeof d.cls === 'string' && d.cls ? d.cls : '#32770',
      name: d.title,
      style,
      x,
      y,
      w: ww,
      h: wh,
      parent: parent || 0,
      menu: 0,
      inst,
      param: 0,
      namePtr: 0,
      clsPtr: 0,
    });
    if (!dlg) return 0;
    dlg.dlg = { proc, font };
    dlg.font = font;
    const made = [];
    for (const it of d.items) {
      const c = yield* wm.create({
        ex: it.ex,
        cls: it.cls,
        name: typeof it.title === 'string' ? it.title : '',
        style: it.style,
        x: X(it.x),
        y: Y(it.y),
        w: X(it.cx),
        h: Y(it.cy),
        parent: dlg.hwnd,
        menu: it.id,
        inst,
        param: 0,
        namePtr: 0,
        clsPtr: 0,
      });
      host.dialogLog.push(
        `${d.title} | ${it.cls} ${it.id} "${typeof it.title === 'string' ? it.title : '#' + it.title}"${c ? '' : '  <- NOT CREATED'}`
      );
      if (!c) continue;
      c.font = font;
      made.push(c);
    }
    const first = made.find(
      (c) => c.style & 0x10000 && !(c.style & 0x08000000)
    );
    const r = yield* wm.send(dlg, 0x110, first ? first.hwnd : 0, param);
    if (r && first) yield* wm.setFocus(first);
    // the page may adjust a program dialog once it is set up (host.onDialog);
    // a routine it returns runs here
    const adjust = host.onDialog && host.onDialog(dlg);
    if (adjust && typeof adjust.next === 'function') yield* adjust;
    if (d.style & 0x10000000) {
      yield* wm.show(dlg, 5);
      yield* wm.activate(dlg, 1);
    }
    return dlg.hwnd;
  }
  // the dialog procedure runs first, as DefDlgProc does
  const dp = api('user32.dll', '#DialogProc');
  const orig = dp.fn;
  const direct = new Set([
    0x110, 0x132, 0x133, 0x134, 0x135, 0x136, 0x137, 0x138, 0x39, 0x2e, 0x2f,
    0x37,
  ]);
  host.define('user32.dll', {
    '#DialogProc': [
      4,
      function* (h, msg, wp, lp) {
        const w = W(h);
        if (w && w.dlg && w.dlg.proc) {
          const r = yield host.callback(w.dlg.proc, [h, msg, wp, lp]);
          if (w.destroyed) return 0;
          if (r) return direct.has(msg) ? r : w.dlg.result || 0;
        }
        if (msg === 0x110) return 1;
        // closing a program's dialog is a Cancel, as DefDlgProc makes it
        if (msg === 0x10 && w && w.dlg && w.dlg.proc && !w.dlg.onCommand) {
          yield* wm.send(w, 0x111, 2, 0);
          return 0;
        }
        return yield* orig.call(host, h, msg, wp, lp);
      },
    ],
  });

  host.define('user32.dll', {
    CreateDialogIndirectParamA: [
      5,
      function* (inst, tmpl, parent, proc, param) {
        return yield* createDialog(inst, tmpl, parent, proc, param);
      },
    ],
    EndDialog: [
      2,
      function* (h, r) {
        const w = W(h);
        if (!w) return 0;
        if (w.dlg) w.dlg.end = r;
        // the owner takes input again before the dialog hides, as on Windows
        if (w.dlg && host.enableDialogOwners) yield* host.enableDialogOwners(w);
        const wasActive = wm.active === w;
        yield* wm.show(w, 0);
        // its owner becomes the active window, enabled yet or not
        const o = w.owner;
        if (wasActive && o && !o.destroyed && wm.active !== o)
          yield* wm.activate(o, 1);
        return 1;
      },
    ],
    IsDialogMessageA: [
      2,
      function* (h, pmsg) {
        return yield* dialogKey(h, pmsg);
      },
    ],
    GetMessageA: [
      4,
      function* (p, h, lo, hi) {
        for (;;) {
          if (yield* U('PeekMessageA', p, h, lo, hi, 1))
            return m.r32(p + 4) === WM_QUIT ? 0 : 1;
          yield* U('WaitMessage');
        }
      },
    ],
    MsgWaitForMultipleObjects: [
      5,
      function* () {
        yield* U('WaitMessage');
        return 0;
      },
    ],
    GetSysColorBrush: [1, (i) => user.sysBrushes[i] || 0],
    LoadCursorW: [
      2,
      (inst, n) => sync('user32.dll', 'LoadCursorA', inst, wa(n)),
    ],
    LoadIconW: [2, (inst, n) => sync('user32.dll', 'LoadIconA', inst, wa(n))],
    LoadBitmapW: [
      2,
      (inst, n) => sync('user32.dll', 'LoadBitmapA', inst, wa(n)),
    ],
    LoadImageA: [
      6,
      // LR_CREATEDIBSECTION asks for the bitmap's own format
      (inst, n, type, cx, cy, flags) =>
        type === 0
          ? sync('user32.dll', 'LoadBitmapA', inst, n, !!(flags & 0x2000))
          : type === 1
            ? sync('user32.dll', 'LoadIconA', inst, n)
            : sync('user32.dll', 'LoadCursorA', inst, n),
    ],
    LoadImageW: [
      6,
      (inst, n, type, cx, cy, flags) =>
        type === 0
          ? sync('user32.dll', 'LoadBitmapA', inst, wa(n), !!(flags & 0x2000))
          : type === 1
            ? sync('user32.dll', 'LoadIconA', inst, wa(n))
            : sync('user32.dll', 'LoadCursorA', inst, wa(n)),
    ],
    LoadMenuA: [2, (inst, name) => loadMenu(name)],
    LoadMenuW: [2, (inst, name) => loadMenu(wa(name))],
    LoadAcceleratorsA: [2, (inst, name) => loadAccel(name)],
    LoadAcceleratorsW: [2, (inst, name) => loadAccel(wa(name))],
    CreateAcceleratorTableA: [2, () => host.newHandle({ kind: 'accel' })],
    CopyAcceleratorTableA: [3, () => 0],
    DestroyAcceleratorTable: [1, () => 1],
    TranslateAcceleratorA: [
      3,
      function* (h, acc, pmsg) {
        return yield* translateAccel(h, acc, pmsg);
      },
    ],
    GetClassInfoExA: [
      3,
      (inst, name, p) => {
        const r = sync('user32.dll', 'GetClassInfoA', inst, name, p + 4);
        if (r) m.w32(p, 48);
        return r;
      },
    ],
    GetClassLongA: [
      2,
      (h, i) => {
        const w = W(h);
        if (!w) return 0;
        if (i === -12) return w.cls.cursor || 0;
        if (i === -14 || i === -34) return w.cls.icon || 0;
        if (i === -10) return w.cls.background || 0;
        if (i === -26) return w.cls.style || 0;
        if (i === -24) return w.cls.wndProc || 0;
        return 0;
      },
    ],
    CopyRect: [2, (d, s) => (putRect(d, rect(s)), 1)],
    SetRectEmpty: [1, (p) => (putRect(p, { l: 0, t: 0, r: 0, b: 0 }), 1)],
    SubtractRect: [3, (d, a, b) => (putRect(d, rect(a)), 1)],
    CharUpperA: [
      1,
      (p) => {
        if (p < 0x10000)
          return String.fromCharCode(p).toUpperCase().charCodeAt(0);
        host.putStr(p, host.str(p).toUpperCase(), 0x10000);
        return p;
      },
    ],
    IsCharLowerA: [
      1,
      (c) =>
        String.fromCharCode(c & 0xff) !==
        String.fromCharCode(c & 0xff).toUpperCase()
          ? 1
          : 0,
    ],
    OemToCharBuffA: [3, (s, d, n) => (m.write(d, m.read(s, n)), 1)],
    GetAsyncKeyState: [1, (k) => (wm.keys[k & 0xff] & 0x80 ? 0x8000 : 0)],
    MonitorFromWindow: [2, () => 1],
    MonitorFromPoint: [3, () => 1],
    GetMonitorInfoA: [
      2,
      (h, p) => {
        putRect(p + 4, { l: 0, t: 0, r: wm.screen.w, b: wm.screen.h });
        putRect(p + 20, { l: 0, t: 0, r: wm.screen.w, b: wm.screen.h - 30 });
        m.w32(p + 36, 1);
        return 1;
      },
    ],
    // one monitor, the whole screen
    EnumDisplayMonitors: [
      4,
      function* (hdc, clip, proc, lp) {
        const rc = host.heap.alloc(16);
        putRect(rc, { l: 0, t: 0, r: wm.screen.w, b: wm.screen.h });
        yield host.callback(proc, [1, hdc, rc, lp]);
        host.heap.free(rc);
        return 1;
      },
    ],
    BringWindowToTop: [
      1,
      function* (h) {
        return yield* U('SetWindowPos', h, 0, 0, 0, 0, 0, 3);
      },
    ],
    MoveWindow: [
      6,
      function* (h, x, y, cx, cy, rp) {
        return yield* U(
          'SetWindowPos',
          h,
          0,
          x,
          y,
          cx,
          cy,
          0x14 | (rp ? 0 : 8)
        );
      },
    ],
    SetParent: [
      2,
      (h, p) => {
        const w = W(h);
        const np = W(p) || wm.desktop;
        if (!w) return 0;
        const old = w.parent;
        old.children.splice(old.children.indexOf(w), 1);
        w.parent = np;
        np.children.unshift(w);
        wm.changed();
        return old === wm.desktop ? 0 : old.hwnd;
      },
    ],
    IsMenu: [1, (h) => (host.obj(h, 'menu') ? 1 : 0)],
    GetDlgCtrlID: [1, (h) => (W(h) ? W(h).id || 0 : 0)],
    GetWindowTextLengthA: [1, (h) => (W(h) ? (W(h).text || '').length : 0)],
    SetDlgItemTextA: [
      3,
      function* (h, id, s) {
        const c = yield* U('GetDlgItem', h, id);
        return c ? yield* U('SetWindowTextA', c, s) : 0;
      },
    ],
    SendDlgItemMessageA: [
      5,
      function* (h, id, msg, wp, lp) {
        const c = yield* U('GetDlgItem', h, id);
        return c ? yield* U('SendMessageA', c, msg, wp, lp) : 0;
      },
    ],
    CheckDlgButton: [
      3,
      function* (h, id, v) {
        const c = yield* U('GetDlgItem', h, id);
        return c ? yield* U('SendMessageA', c, 0xf1, v, 0) : 0;
      },
    ],
    GetNextDlgTabItem: [3, (h, c) => c],
    GetNextDlgGroupItem: [3, (h, c) => c],
    MapDialogRect: [
      2,
      (h, p) => {
        const r = rect(p);
        putRect(p, {
          l: Math.round((r.l * 6) / 4),
          t: Math.round((r.t * 13) / 8),
          r: Math.round((r.r * 6) / 4),
          b: Math.round((r.b * 13) / 8),
        });
        return 1;
      },
    ],
    AppendMenuA: [
      4,
      function* (h, flags, id, p) {
        return yield* U('InsertMenuA', h, 0xffffffff, flags | 0x400, id, p);
      },
    ],
    ModifyMenuA: [
      5,
      (h, pos, flags, idOrSub, p) => {
        const f = host.menus.find(h, pos, !!(flags & 0x400));
        if (!f) return 0;
        const it = f.item;
        it.type = flags & (0x800 | 4 | 0x100 | 0x40 | 0x20 | 0x4000);
        it.state = flags & (1 | 2 | 8 | 0x1000);
        if (flags & 0x10) {
          it.sub = idOrSub;
          it.id = 0;
        } else {
          it.id = idOrSub;
          it.sub = 0;
        }
        if (!(flags & (0x800 | 4 | 0x100))) it.text = p ? host.str(p) : '';
        return 1;
      },
    ],
    SetMenuDefaultItem: [3, () => 1],
    GetMenuDefaultItem: [3, () => 0xffffffff],
    GetMenuCheckMarkDimensions: [0, () => (13 << 16) | 13],
    SetMenuItemBitmaps: [5, () => 1],
    DrawTextExA: [
      6,
      function* (dc, s, n, r, fmt) {
        return yield* U('DrawTextA', dc, s, n, r, fmt);
      },
    ],
    PostThreadMessageA: [
      4,
      (t, msg, wp, lp) => {
        wm.post(0, msg, wp, lp, t);
        return 1;
      },
    ],
    NotifyWinEvent: [4, () => 0],
    CopyIcon: [1, (h) => h],
    CopyImage: [
      5,
      function (h, type, cx, cy, flags) {
        // icons and cursors are shared; a bitmap gets its own pixels
        if (type !== 0) return h;
        const copy = this.gdi.copyBitmap(h, cx | 0, cy | 0, !!(flags & 0x2000));
        // LR_COPYDELETEORG
        if (copy && flags & 8)
          this.apis.get('gdi32.dll!DeleteObject').fn.call(this, h);
        return copy;
      },
    ],
    MapVirtualKeyExA: [3, (k, t) => sync('user32.dll', 'MapVirtualKeyA', k, t)],
    ToAsciiEx: [6, () => 0],
    InvertRect: [2, () => 1],
    RealChildWindowFromPoint: [
      3,
      (h, x, y) => sync('user32.dll', 'ChildWindowFromPoint', h, x, y),
    ],
    SetCursorPos: [2, () => 1],
    DrawStateA: [10, () => 1],
    GrayStringA: [9, () => 1],
    TabbedTextOutA: [8, () => 0],
    GetTabbedTextExtentW: [5, () => 0],
    IsClipboardFormatAvailable: [1, () => 0],
    GetWindowRgn: [2, () => 0],
    SetWindowRgn: [3, () => 1],
    SetLayeredWindowAttributes: [4, () => 1],
    UpdateLayeredWindow: [9, () => 1],
    BeginDeferWindowPos: [1, () => host.newHandle({ kind: 'defer', list: [] })],
    DeferWindowPos: [
      8,
      (hd, h, after, x, y, cx, cy, f) => {
        const d = host.obj(hd, 'defer');
        if (d) d.list.push([h, after, x, y, cx, cy, f]);
        return hd;
      },
    ],
    EndDeferWindowPos: [
      1,
      function* (hd) {
        const d = host.obj(hd, 'defer');
        for (const a of d ? d.list : []) yield* U('SetWindowPos', ...a);
        return 1;
      },
    ],
    UnpackDDElParam: [4, () => 1],
    ReuseDDElParam: [5, (l) => l],
    wsprintfA: [
      -1,
      function () {
        const sp = host.cpu.r[4] >>> 0;
        const out = m.r32(sp) >>> 0;
        const fmt = m.r32(sp + 4) >>> 0;
        let k = 2;
        const arg = () => m.r32(host.cpu.r[4] + 4 * k++) >>> 0;
        const s = host
          .str(fmt)
          .replace(
            /%([-0#]*)(\d*)(l|h)?([sdiuxXc%])/g,
            (all, flags, width, len, conv) => {
              if (conv === '%') return '%';
              let v = arg();
              let t;
              if (conv === 's') t = v ? host.str(v) : '(null)';
              else if (conv === 'c') t = String.fromCharCode(v & 0xff);
              else if (conv === 'd' || conv === 'i') t = String(v | 0);
              else if (conv === 'u') t = String(v);
              else {
                t = v.toString(16);
                if (conv === 'X') t = t.toUpperCase();
              }
              const wd = Number(width) || 0;
              if (t.length < wd)
                t = flags.includes('-')
                  ? t.padEnd(wd)
                  : t.padStart(wd, flags.includes('0') ? '0' : ' ');
              return t;
            }
          );
        host.putStr(out, s, 1025);
        return s.length;
      },
      { cdecl: true },
    ],
  });

  // ---- gdi32 -----------------------------------------------------------------
  const D = (h) => host.obj(h, 'dc');
  const field = (name, def) => [
    [1, (h) => (D(h) && D(h)[name] !== undefined ? D(h)[name] : def)],
    [
      2,
      (h, v) => {
        const d = D(h);
        if (!d) return 0;
        const o = d[name] !== undefined ? d[name] : def;
        d[name] = v;
        return o;
      },
    ],
  ];
  const [getAlign, setAlign] = field('textAlign', 0);
  const [getPoly, setPoly] = field('polyFill', 1);
  const region = (rects) => host.newHandle({ kind: 'region', rects });
  host.define('gdi32.dll', {
    GetTextAlign: getAlign,
    SetTextAlign: setAlign,
    GetPolyFillMode: getPoly,
    SetPolyFillMode: setPoly,
    GetBkColor: [1, (h) => (D(h) ? D(h).bkColor : 0)],
    GetTextColor: [1, (h) => (D(h) ? D(h).textColor : 0)],
    GetBkMode: [1, (h) => (D(h) ? D(h).bkMode : 2)],
    GetROP2: [1, (h) => (D(h) ? D(h).rop2 || 13 : 13)],
    GetStretchBltMode: [1, () => 3],
    GetLayout: [1, () => 0],
    SetLayout: [2, () => 0],
    CreatePen: [
      3,
      (style, width, color) =>
        host.newHandle({
          kind: 'pen',
          style: style & 0xf,
          width,
          color: color >>> 0,
        }),
    ],
    CreateHatchBrush: [
      2,
      (hatch, color) =>
        host.newHandle({ kind: 'brush', style: 0, color: color >>> 0 }),
    ],
    CreatePatternBrush: [
      1,
      () => host.newHandle({ kind: 'brush', style: 0, color: 0xc0c0c0 }),
    ],
    GetObjectType: [
      1,
      (h) => {
        const o = host.obj(h);
        return o
          ? {
              pen: 1,
              brush: 2,
              dc: 3,
              palette: 5,
              font: 6,
              bitmap: 7,
              region: 8,
            }[o.kind] || 0
          : 0;
      },
    ],
    TextOutA: [
      5,
      function* (dc, x, y, s, n) {
        return yield* G('ExtTextOutA', dc, x, y, 0, 0, s, n, 0);
      },
    ],
    GetTextExtentPoint32W: [
      4,
      function* (dc, s, n, sz) {
        const tmp = host.dataStr(
          String.fromCharCode(
            ...Array.from({ length: n }, (_, i) => m.r16(s + 2 * i))
          )
        );
        return yield* G('GetTextExtentPoint32A', dc, tmp, n, sz);
      },
    ],
    GetTextFaceA: [
      3,
      (dc, n, p) => {
        const d = D(dc);
        const f = d && host.obj(d.font, 'font');
        const face = f ? f.lf.face : 'Tahoma';
        if (p) host.putStr(p, face, n);
        return face.length + 1;
      },
    ],
    GetTextCharsetInfo: [3, () => 0],
    GetCharWidthA: [
      4,
      (dc, a, b, p) => {
        const d = D(dc);
        const f = d && host.obj(d.font, 'font');
        for (let c = a; c <= b; c++)
          m.w32(
            p + 4 * (c - a),
            f ? host.fonts.extent(f.lf, String.fromCharCode(c)) : 6
          );
        return 1;
      },
    ],
    CreateRectRgn: [4, (l, t, r, b) => region([{ l, t, r, b }])],
    CreateRectRgnIndirect: [1, (p) => region([rect(p)])],
    CreateRoundRectRgn: [6, (l, t, r, b) => region([{ l, t, r, b }])],
    CreateEllipticRgn: [4, (l, t, r, b) => region([{ l, t, r, b }])],
    CreatePolygonRgn: [3, () => region([])],
    SetRectRgn: [
      5,
      (h, l, t, r, b) => {
        const g = host.obj(h, 'region');
        if (g) g.rects = [{ l, t, r, b }];
        return 1;
      },
    ],
    CombineRgn: [
      4,
      (d, a, b, mode) => {
        const D2 = host.obj(d, 'region');
        const A = host.obj(a, 'region');
        if (D2 && A) D2.rects = A.rects.slice();
        return D2 && D2.rects.length ? 2 : 1;
      },
    ],
    OffsetRgn: [
      3,
      (h, x, y) => {
        const g = host.obj(h, 'region');
        if (g)
          g.rects = g.rects.map((r) => ({
            l: r.l + x,
            t: r.t + y,
            r: r.r + x,
            b: r.b + y,
          }));
        return 2;
      },
    ],
    GetRgnBox: [
      2,
      (h, p) => {
        const g = host.obj(h, 'region');
        const r =
          g && g.rects.length
            ? g.rects.reduce((a, c) => ({
                l: Math.min(a.l, c.l),
                t: Math.min(a.t, c.t),
                r: Math.max(a.r, c.r),
                b: Math.max(a.b, c.b),
              }))
            : { l: 0, t: 0, r: 0, b: 0 };
        putRect(p, r);
        return g && g.rects.length ? 2 : 1;
      },
    ],
    PtInRegion: [
      3,
      (h, x, y) => {
        const g = host.obj(h, 'region');
        return g &&
          g.rects.some((r) => x >= r.l && x < r.r && y >= r.t && y < r.b)
          ? 1
          : 0;
      },
    ],
    SelectClipRgn: [2, () => 2],
    ExtSelectClipRgn: [3, () => 2],
    FillRgn: [
      3,
      function* (dc, h, br) {
        const g = host.obj(h, 'region');
        for (const r of g ? g.rects : []) {
          const p = host.dataAlloc(16);
          putRect(p, r);
          yield* U('FillRect', dc, p, br);
        }
        return 1;
      },
    ],
    FrameRgn: [5, () => 1],
    PtVisible: [3, () => 1],
    Escape: [5, () => 0],
    GetViewportOrgEx: [2, (dc, p) => (m.w32(p, 0), m.w32(p + 4, 0), 1)],
    GetViewportExtEx: [2, (dc, p) => (m.w32(p, 1), m.w32(p + 4, 1), 1)],
    GetWindowExtEx: [2, (dc, p) => (m.w32(p, 1), m.w32(p + 4, 1), 1)],
    OffsetViewportOrgEx: [4, () => 1],
    OffsetWindowOrgEx: [4, () => 1],
    ScaleViewportExtEx: [6, () => 1],
    ScaleWindowExtEx: [6, () => 1],
    LPtoDP: [3, () => 1],
    DPtoLP: [3, () => 1],
    GetNearestColor: [2, (dc, c) => c],
    GetNearestPaletteIndex: [2, () => 0],
    SetPaletteEntries: [4, (h, s, n) => n],
    SetPixelV: [
      4,
      function* (dc, x, y, c) {
        yield* G('SetPixel', dc, x, y, c);
        return 1;
      },
    ],
    RoundRect: [
      7,
      function* (dc, l, t, r, b) {
        return yield* G('Rectangle', dc, l, t, r, b);
      },
    ],
    Ellipse: [
      5,
      function* (dc, l, t, r, b) {
        return yield* G('Rectangle', dc, l, t, r, b);
      },
    ],
    Polygon: [3, () => 1],
    ExtFloodFill: [5, () => 0],
    GetBoundsRect: [3, () => 0],
    EnumFontFamiliesA: [4, () => 1],
    EnumFontFamiliesExA: [5, () => 1],
    CopyMetaFileA: [2, () => 0],
    AbortDoc: [1, () => 0],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32User32Ext };
