/**
 * @file Windows' COMBOBOX class: a box showing one choice, a button, and a
 * list that drops below it. The editable kinds hold a child EDIT.
 *
 * - The window is one line high; the height it was made with is the drop.
 * - While the list is down the box holds the mouse.
 */

/** Notification codes sent to the parent. */
const CBN = {
  selChange: 1,
  setFocus: 3,
  killFocus: 4,
  editChange: 5,
  dropDown: 7,
  closeUp: 8,
  selEndOk: 9,
  selEndCancel: 10,
};
/** Width of the drop button. */
const COMBO_BUTTON = 17;
/** Rows the list shows at most. */
const COMBO_ROWS = 8;

/**
 * @param {Win32ControlKit} kit
 */
function win32ComboBoxClass(kit) {
  const { wm, draw, host } = kit;
  const m = host.mem;
  const cb = (w) =>
    w.cb ||
    (w.cb = {
      items: [],
      sel: -1,
      list: null,
      hover: -1,
      edit: null,
      fixing: false,
    });
  /** 1 simple, 2 editable with a drop, 3 a drop of fixed choices. */
  const kind = (w) => w.style & 3 || 1;
  const fontH = (w) =>
    host.fonts.metrics(host.obj(kit.font(w), 'font').lf).height;
  const boxH = (w) => fontH(w) + 8;
  /** Keep the window one line high and its edit field filling it. Yields. */
  const fix = function* (w) {
    const s = cb(w);
    const want = boxH(w);
    if (s.fixing) return;
    if (w.h !== want) {
      s.fixing = true;
      yield* wm.setPos(w, 0, 0, 0, w.w, want, 0x16);
      s.fixing = false;
    }
    if (s.edit)
      yield* wm.setPos(
        s.edit,
        0,
        3,
        3,
        Math.max(1, w.cl.r - w.cl.l - COMBO_BUTTON - 6),
        Math.max(1, w.cl.b - w.cl.t - 6),
        0x14
      );
  };
  const shownText = (w) => {
    const s = cb(w);
    return kind(w) === 3
      ? s.sel >= 0
        ? s.items[s.sel].text
        : ''
      : w.text || '';
  };
  /** Show a choice in the box; with `told`, tell the parent. Yields. */
  const choose = function* (w, i, told) {
    const s = cb(w);
    s.sel = i >= 0 && i < s.items.length ? i : -1;
    if (kind(w) !== 3 && s.sel >= 0) {
      w.text = s.items[s.sel].text;
      if (s.edit) {
        s.edit.text = w.text;
        if (s.edit.ed)
          s.edit.ed.caret = s.edit.ed.anchor = s.edit.ed.scroll = 0;
        yield* kit.repaint(s.edit);
      }
    }
    yield* kit.repaint(w);
    if (told) yield* kit.notify(w, CBN.selChange);
  };
  const listRect = (w) => {
    const s = cb(w);
    const r = wm.windowRect(w);
    const h = Math.max(1, Math.min(s.items.length, COMBO_ROWS)) * fontH(w) + 2;
    const below = r.b + h <= wm.screen.h;
    return {
      l: r.l,
      t: below ? r.b : r.t - h,
      r: r.r,
      b: below ? r.b + h : r.t,
    };
  };
  /** Tell the box which window is its list, the way Windows does: WM_CTLCOLORLISTBOX. Yields. */
  const introduce = function* (w, list) {
    const hdc = host.user.windowDC(list, { client: true });
    yield* wm.send(w, WM.CTLCOLORLISTBOX, hdc, list.hwnd);
    host.user.releaseDC(hdc);
  };
  /** The list window, made hidden with the box and kept until the box goes. Yields. */
  const listOf = function* (w) {
    const s = cb(w);
    if (s.box && !s.box.destroyed) return s.box;
    s.box = yield* wm.create({
      ex: 0x88,
      cls: 'ComboLBox',
      name: '',
      style: WS.popup | WS.border,
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      parent: w.hwnd,
      menu: 0,
      inst: 0,
      param: 0,
    });
    if (s.box) s.box.combo = w;
    return s.box;
  };
  const drop = function* (w) {
    const s = cb(w);
    if (s.list) return;
    const box = yield* listOf(w);
    if (!box) return;
    // the owner may size the list while told it drops, so it learns which window that is first
    yield* introduce(w, box);
    yield* kit.notify(w, CBN.dropDown);
    const r = listRect(w);
    s.hover = s.sel;
    s.first = Math.max(0, Math.min(s.sel, s.items.length - COMBO_ROWS));
    s.list = box;
    yield* wm.setPos(box, 0, r.l, r.t, r.r - r.l, r.b - r.t, 0x40 | 0x10);
    yield* wm.setCapture(w);
    yield* kit.repaint(w);
  };
  /** Take the list away; `pick` is the row chosen, or -1. Yields. */
  const close = function* (w, pick) {
    const s = cb(w);
    const list = s.list;
    if (!list) return;
    s.list = null;
    if (wm.capture === w) yield* wm.setCapture(null);
    yield* wm.setPos(list, 0, 0, 0, 0, 0, 0x80 | 0x1 | 0x2 | 0x4 | 0x10);
    yield* kit.notify(w, pick >= 0 ? CBN.selEndOk : CBN.selEndCancel);
    yield* kit.notify(w, CBN.closeUp);
    if (pick >= 0 && pick !== s.sel) yield* choose(w, pick, true);
    else yield* kit.repaint(w);
  };
  /** The list row under a point in the box's client area, or -1. */
  const rowAt = (w, p) => {
    const s = cb(w);
    if (!s.list) return -1;
    const o = wm.clientOrigin(w);
    const r = wm.windowRect(s.list);
    const x = o.x + p.x;
    const y = o.y + p.y;
    if (x < r.l || x >= r.r || y < r.t + 1 || y >= r.b - 1) return -1;
    const i = s.first + Math.floor((y - r.t - 1) / fontH(w));
    return i < s.items.length ? i : -1;
  };
  const paint = function* (w, hdc, dc) {
    const s = cb(w);
    const { w: cw, h: ch } = kit.size(w);
    const off = !!(w.style & WS.disabled);
    dc.font = kit.font(w);
    dc.textColor = draw.sysColor(8);
    const brush = yield* kit.colors(
      w,
      hdc,
      off ? WM.CTLCOLORSTATIC : WM.CTLCOLOREDIT
    );
    draw.fillRect(dc, { l: 0, t: 0, r: cw, b: ch }, brush);
    const modern = kit.host.modern;
    const btn = modern
      ? { l: cw - COMBO_BUTTON, t: 1, r: cw - 1, b: ch - 1 }
      : { l: cw - COMBO_BUTTON, t: 0, r: cw, b: ch };
    draw.frameControl(dc, btn, 3, 5 | (s.list ? 0x200 : 0) | (off ? 0x100 : 0));
    if (modern)
      modern.roundFrame(
        dc,
        { l: 0, t: 0, r: cw, b: ch },
        WIN_MODERN.radius,
        WIN_MODERN.line
      );
    if (s.edit) return;
    const rc = { l: 1, t: 1, r: btn.l - 1, b: ch - 1 };
    const lit = wm.focus === w && !s.list;
    if (lit && modern)
      modern.roundRect(
        dc,
        { l: rc.l + 1, t: rc.t + 1, r: rc.r, b: rc.b - 1 },
        3,
        draw.sysColor(13)
      );
    else if (lit) draw.fillColor(dc, rc.l, rc.t, rc.r, rc.b, draw.sysColor(13));
    dc.textColor = off
      ? draw.sysColor(17)
      : lit
        ? draw.sysColor(14)
        : dc.textColor;
    dc.bkMode = 1;
    kit.gdi.text(dc, 3, Math.max(0, (ch - fontH(w)) >> 1), shownText(w), {
      clipRect: rc,
      noBack: true,
    });
  };
  const find = (w, from, text, exact) => {
    const s = cb(w);
    const want = text.toLowerCase();
    const n = s.items.length;
    for (let k = 1; k <= n; k++) {
      const i = ((((from | 0) + k) % n) + n) % n;
      const t = s.items[i].text.toLowerCase();
      if (exact ? t === want : t.startsWith(want)) return i;
    }
    return -1;
  };

  kit.register('ComboLBox', 0x808, function* (w, msg, wp, lp) {
    const c = w.combo;
    switch (msg) {
      case WM.PAINT:
      case WM.PRINTCLIENT:
        return yield* kit.paint(w, wp, function* (hdc, dc) {
          const { w: cw, h: ch } = kit.size(w);
          draw.fillColor(dc, 0, 0, cw, ch, draw.sysColor(5));
          if (!c) return;
          yield* wm.send(c, WM.CTLCOLORLISTBOX, hdc, w.hwnd);
          const s = cb(c);
          const h = fontH(c);
          dc.font = kit.font(c);
          dc.bkMode = 1;
          for (
            let i = s.first;
            i < s.items.length && (i - s.first) * h < ch;
            i++
          ) {
            const rc = {
              l: 0,
              t: (i - s.first) * h,
              r: cw,
              b: (i - s.first + 1) * h,
            };
            if (i === s.hover)
              draw.fillColor(dc, rc.l, rc.t, rc.r, rc.b, draw.sysColor(13));
            dc.textColor = draw.sysColor(i === s.hover ? 14 : 8);
            kit.gdi.text(dc, 2, rc.t, s.items[i].text, {
              clipRect: rc,
              noBack: true,
            });
          }
        });
      case WM.ERASEBKGND:
        return 1;
      case WM.MOUSEACTIVATE:
        return 3;
    }
    return yield* kit.def(w, msg, wp, lp);
  });

  kit.register('ComboBox', 0x8, function* (w, msg, wp, lp) {
    const s = cb(w);
    // scroll bar styles belong to the drop-down list, not to the box
    if (msg === WM.NCCREATE) w.style &= ~(WS.vscroll | WS.hscroll);
    switch (msg) {
      case WM.CREATE: {
        const r = yield* kit.def(w, msg, wp, lp);
        if (kind(w) !== 3) {
          s.edit = yield* wm.create({
            ex: 0,
            cls: 'Edit',
            name: '',
            style: WS.child | WS.visible | 0x80,
            x: 3,
            y: 3,
            w: 10,
            h: 10,
            parent: w.hwnd,
            menu: 1001,
            inst: 0,
            param: 0,
          });
        }
        yield* fix(w);
        yield* listOf(w);
        return r;
      }
      case WM.DESTROY:
        if (s.list) yield* close(w, -1);
        if (s.box && !s.box.destroyed) yield* wm.destroy(s.box);
        s.box = null;
        break;
      case WM.SIZE:
        yield* fix(w);
        break;
      case WM.PAINT:
      case WM.PRINTCLIENT:
        return yield* kit.paint(w, wp, (hdc, dc) => paint(w, hdc, dc));
      case WM.ERASEBKGND:
        return 1;
      case WM.GETDLGCODE:
        return 0x81;
      case WM.SETFONT:
        w.font = wp;
        if (s.edit) yield* wm.send(s.edit, WM.SETFONT, wp, lp);
        yield* fix(w);
        if (lp) yield* kit.repaint(w);
        return 0;
      case WM.GETFONT:
        return w.font || 0;
      case WM.ENABLE:
        if (s.edit)
          s.edit.style = wp
            ? s.edit.style & ~WS.disabled
            : s.edit.style | WS.disabled;
        yield* kit.repaint(w);
        return 0;
      case WM.SETTEXT: {
        const r = yield* kit.def(w, msg, wp, lp);
        if (s.edit) {
          s.edit.text = w.text || '';
          yield* kit.repaint(s.edit);
        }
        yield* kit.repaint(w);
        return r;
      }
      case WM.COMMAND:
        // the child box's text is ours
        if (s.edit && lp >>> 0 === s.edit.hwnd && wp >>> 16 === 0x300) {
          w.text = s.edit.text || '';
          yield* kit.notify(w, CBN.editChange);
        }
        return 0;
      case WM.SETFOCUS:
        if (s.edit) yield* wm.setFocus(s.edit);
        else yield* kit.repaint(w);
        yield* kit.notify(w, CBN.setFocus);
        return 0;
      case WM.KILLFOCUS:
        if (s.list) yield* close(w, -1);
        yield* kit.repaint(w);
        yield* kit.notify(w, CBN.killFocus);
        return 0;
      case WM.CAPTURECHANGED:
        if (s.list) {
          // the owner letting go after its own click keeps the list down; another window taking the mouse closes it
          if (!lp) yield* wm.setCapture(w);
          else if (lp >>> 0 !== w.hwnd) yield* close(w, -1);
        }
        return 0;
      case WM.LBUTTONDOWN:
      case WM.LBUTTONDBLCLK: {
        if (s.list) {
          if (rowAt(w, kit.point(lp)) < 0) yield* close(w, -1);
          return 0;
        }
        if (!s.edit && wm.focus !== w) yield* wm.setFocus(w);
        yield* drop(w);
        return 0;
      }
      case WM.MOUSEMOVE: {
        if (!s.list) return 0;
        const i = rowAt(w, kit.point(lp));
        if (i >= 0 && i !== s.hover) {
          s.hover = i;
          yield* kit.repaint(s.list);
        }
        return 0;
      }
      case WM.LBUTTONUP: {
        const i = rowAt(w, kit.point(lp));
        if (s.list && i >= 0) yield* close(w, i);
        return 0;
      }
      case WM.MOUSEWHEEL:
      case WM.KEYDOWN: {
        const step =
          msg === WM.MOUSEWHEEL
            ? wp >> 16 > 0
              ? -1
              : 1
            : { 0x26: -1, 0x28: 1 }[wp];
        if (msg === WM.KEYDOWN && (wp === 0x73 || wp === 0x0d || wp === 0x1b)) {
          if (s.list) yield* close(w, wp === 0x1b ? -1 : s.hover);
          else if (wp === 0x73) yield* drop(w);
          return 0;
        }
        if (step === undefined || !s.items.length) return 0;
        if (s.list) {
          s.hover = Math.max(0, Math.min(s.items.length - 1, s.hover + step));
          s.first = Math.max(
            Math.min(s.first, s.hover),
            s.hover - COMBO_ROWS + 1
          );
          yield* kit.repaint(s.list);
        } else {
          const to = Math.max(0, Math.min(s.items.length - 1, s.sel + step));
          if (to !== s.sel) yield* choose(w, to, true);
        }
        return 0;
      }
      case 0x143: // CB_ADDSTRING
      case 0x14a: {
        // CB_INSERTSTRING
        const text = lp ? host.str(lp) : '';
        let i =
          msg === 0x14a && (wp | 0) >= 0
            ? Math.min(wp, s.items.length)
            : s.items.length;
        if (msg === 0x143 && w.style & 0x100) {
          i = s.items.findIndex(
            (x) => x.text.toLowerCase() > text.toLowerCase()
          );
          if (i < 0) i = s.items.length;
        }
        s.items.splice(i, 0, { text, data: 0 });
        if (s.sel >= i) s.sel++;
        return i;
      }
      case 0x144: // CB_DELETESTRING
        if (wp >= s.items.length) return -1;
        s.items.splice(wp, 1);
        if (s.sel === wp) s.sel = -1;
        else if (s.sel > wp) s.sel--;
        yield* kit.repaint(w);
        return s.items.length;
      case 0x146:
        return s.items.length;
      case 0x147:
        return s.sel;
      case 0x148: // CB_GETLBTEXT
        return s.items[wp] ? host.putStr(lp, s.items[wp].text, 0x10000) : -1;
      case 0x149:
        return s.items[wp] ? s.items[wp].text.length : -1;
      case 0x14b: // CB_RESETCONTENT
        s.items = [];
        s.sel = -1;
        if (kind(w) !== 3) w.text = '';
        if (s.edit) s.edit.text = '';
        yield* kit.repaint(w);
        return 0;
      case 0x14c: // CB_FINDSTRING
      case 0x14d: // CB_SELECTSTRING
      case 0x158: {
        // CB_FINDSTRINGEXACT
        const i = s.items.length
          ? find(w, wp | 0, host.str(lp), msg === 0x158)
          : -1;
        if (msg === 0x14d && i >= 0) yield* choose(w, i, false);
        return i;
      }
      case 0x14e: // CB_SETCURSEL
        yield* choose(w, wp | 0, false);
        return s.sel;
      case 0x14f: // CB_SHOWDROPDOWN
        if (wp) yield* drop(w);
        else yield* close(w, -1);
        return 1;
      case 0x150:
        return s.items[wp] ? s.items[wp].data : -1;
      case 0x151:
        if (!s.items[wp]) return -1;
        s.items[wp].data = lp >>> 0;
        return 0;
      case 0x152: {
        // CB_GETDROPPEDCONTROLRECT
        const r = listRect(w);
        [r.l, wm.windowRect(w).t, r.r, r.b].forEach((v, i) =>
          m.w32(lp + 4 * i, v)
        );
        return 1;
      }
      case 0x154:
        return fontH(w);
      case 0x157:
        return s.list ? 1 : 0;
      case 0x15f:
        return w.w;
      case 0x140: // CB_GETEDITSEL
      case 0x142: // CB_SETEDITSEL
        return s.edit
          ? yield* wm.send(
              s.edit,
              msg === 0x140 ? 0xb0 : 0xb1,
              msg === 0x140 ? wp : lp & 0xffff,
              msg === 0x140 ? lp : lp >>> 16
            )
          : -1;
      case 0x141: // CB_LIMITTEXT
        if (s.edit) yield* wm.send(s.edit, 0xc5, wp, 0);
        return 1;
      case 0x153:
      case 0x155:
      case 0x160:
        return 0;
    }
    return yield* kit.def(w, msg, wp, lp);
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32ComboBoxClass, CBN };
