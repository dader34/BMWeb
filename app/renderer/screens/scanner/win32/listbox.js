/**
 * @file Windows' LISTBOX class: a list of rows with one chosen, drawn by
 * itself or by its owner. It scrolls by wheel, keys and its window's scroll
 * bar, which it keeps in step.
 */

const LBS = { notify: 1, sort: 2, ownerDraw: 0x30, hasStrings: 0x40 };
/** Pause in typing, in ms, after which typing starts a new search. */
const LB_TYPE_GAP_MS = 1000;
/** Notification codes sent to the parent. */
const LBN = { selChange: 1, dblClk: 2, setFocus: 4, killFocus: 5 };

/**
 * @param {Win32ControlKit} kit
 */
function win32ListBoxClass(kit) {
  const { wm, draw, host } = kit;
  const m = host.mem;
  const lb = (w) => w.lb || (w.lb = { items: [], sel: -1, top: 0, itemH: 0 });
  const strings = (w) =>
    !(w.style & LBS.ownerDraw) || !!(w.style & LBS.hasStrings);
  const rowH = (w) =>
    lb(w).itemH || host.fonts.metrics(host.obj(kit.font(w), 'font').lf).height;
  const rows = (w) => Math.max(1, Math.floor(kit.size(w).h / rowH(w)));
  const tell = function* (w, code) {
    if (w.style & LBS.notify) yield* kit.notify(w, code);
  };
  /** Choose a row and keep it in view. Yields. */
  const choose = function* (w, i, told) {
    const s = lb(w);
    const n = s.items.length;
    const to = n ? Math.max(0, Math.min(n - 1, i)) : -1;
    if (to >= 0) {
      if (to < s.top) s.top = to;
      else if (to >= s.top + rows(w)) s.top = to - rows(w) + 1;
    }
    const changed = to !== s.sel;
    s.sel = to;
    yield* kit.repaint(w);
    if (changed && told) yield* tell(w, LBN.selChange);
  };
  /** Put the window's scroll bar in step with the list; redraw it when it moves. */
  const syncBar = (w) => {
    const info = w.scroll && w.scroll[1];
    if (!info || !info.shown) return;
    const s = lb(w);
    const want = {
      min: 0,
      max: Math.max(0, s.items.length - 1),
      page: rows(w),
      pos: s.top,
    };
    let moved = false;
    for (const k of ['min', 'max', 'page', 'pos'])
      if (info[k] !== want[k]) {
        info[k] = want[k];
        moved = true;
      }
    if (moved) host.user.ncPaint(w, wm.active === wm.topLevel(w));
  };
  const paint = function* (w, hdc, dc) {
    const s = lb(w);
    const { w: cw, h: ch } = kit.size(w);
    const off = !!(w.style & WS.disabled);
    dc.font = kit.font(w);
    dc.textColor = draw.sysColor(8);
    const brush = yield* kit.colors(w, hdc, WM.CTLCOLORLISTBOX);
    draw.fillRect(dc, { l: 0, t: 0, r: cw, b: ch }, brush);
    const ink = dc.textColor;
    const h = rowH(w);
    for (let i = s.top; i < s.items.length; i++) {
      const rc = { l: 0, t: (i - s.top) * h, r: cw, b: (i - s.top + 1) * h };
      if (rc.t >= ch) break;
      const picked = i === s.sel;
      if (w.style & LBS.ownerDraw) {
        yield* kit.drawItem(
          w,
          2,
          i,
          1,
          (picked ? 1 : 0) |
            (picked && wm.focus === w ? 0x10 : 0) |
            (off ? 4 : 0),
          hdc,
          rc,
          s.items[i].data
        );
        continue;
      }
      if (picked) draw.fillColor(dc, rc.l, rc.t, rc.r, rc.b, draw.sysColor(13));
      dc.textColor = off ? draw.sysColor(17) : picked ? draw.sysColor(14) : ink;
      dc.bkMode = 1;
      kit.gdi.text(dc, 2, rc.t, s.items[i].text, {
        clipRect: rc,
        noBack: true,
      });
      if (picked && wm.focus === w && kit.cues()) draw.focusRect(dc, rc);
    }
  };
  /** First row whose text starts with (or is) a string, searching after `from`. */
  const find = (w, from, text, exact) => {
    const s = lb(w);
    const want = text.toLowerCase();
    const n = s.items.length;
    for (let k = 1; k <= n; k++) {
      const i = ((((from | 0) + k) % n) + n) % n;
      const t = s.items[i].text.toLowerCase();
      if (exact ? t === want : t.startsWith(want)) return i;
    }
    return -1;
  };
  const insert = (w, at, lp) => {
    const s = lb(w);
    const item = strings(w)
      ? { text: lp ? host.str(lp) : '', data: 0 }
      : { text: '', data: lp >>> 0 };
    let i = at;
    if (i < 0 || i > s.items.length) i = s.items.length;
    if (at === -2) {
      // sorted insert
      i = s.items.findIndex(
        (x) => x.text.toLowerCase() > item.text.toLowerCase()
      );
      if (i < 0) i = s.items.length;
    }
    s.items.splice(i, 0, item);
    if (s.sel >= i) s.sel++;
    return i;
  };
  kit.register('ListBox', 0x8, function* (w, msg, wp, lp) {
    const s = lb(w);
    switch (msg) {
      case WM.PAINT:
      case WM.PRINTCLIENT:
        try {
          return yield* kit.paint(w, wp, (hdc, dc) => paint(w, hdc, dc));
        } finally {
          syncBar(w);
        }
      case WM.ERASEBKGND:
        return 1;
      case WM.GETDLGCODE:
        return 0x81;
      case WM.SETFONT:
        w.font = wp;
        if (lp) yield* kit.repaint(w);
        return 0;
      case WM.GETFONT:
        return w.font || 0;
      case WM.ENABLE:
      case WM.SETFOCUS:
      case WM.KILLFOCUS:
        yield* kit.repaint(w);
        if (msg !== WM.ENABLE)
          yield* tell(w, msg === WM.SETFOCUS ? LBN.setFocus : LBN.killFocus);
        return 0;
      case WM.LBUTTONDOWN:
      case WM.LBUTTONDBLCLK: {
        if (wm.focus !== w) yield* wm.setFocus(w);
        const i = s.top + Math.floor(kit.point(lp).y / rowH(w));
        if (i < s.items.length) {
          yield* choose(w, i, true);
          if (msg === WM.LBUTTONDBLCLK) yield* tell(w, LBN.dblClk);
        }
        return 0;
      }
      case WM.MOUSEWHEEL:
      case WM.VSCROLL: {
        const end = Math.max(0, s.items.length - rows(w));
        const code = wp & 0xffff;
        const to =
          msg === WM.MOUSEWHEEL
            ? s.top + (wp >> 16 > 0 ? -3 : 3)
            : code === 0
              ? s.top - 1
              : code === 1
                ? s.top + 1
                : code === 2
                  ? s.top - rows(w)
                  : code === 3
                    ? s.top + rows(w)
                    : code === 4 || code === 5
                      ? wp >>> 16
                      : code === 6
                        ? 0
                        : code === 7
                          ? end
                          : s.top;
        const top = Math.max(0, Math.min(end, to));
        if (top !== s.top) {
          s.top = top;
          yield* kit.repaint(w);
        }
        return 0;
      }
      case WM.KEYDOWN: {
        const step = {
          0x26: -1,
          0x28: 1,
          0x21: -rows(w),
          0x22: rows(w),
          0x24: -s.items.length,
          0x23: s.items.length,
        }[wp];
        if (step !== undefined) yield* choose(w, s.sel + step, true);
        return 0;
      }
      case WM.CHAR: {
        // typing picks the first row that starts with what was typed
        const ch = String.fromCharCode(wp & 0xff);
        if (wp < 0x20 || !s.items.length || !strings(w)) return 0;
        const now = host.ticks();
        s.typed =
          now - (s.typedAt || 0) < LB_TYPE_GAP_MS ? (s.typed || '') + ch : ch;
        s.typedAt = now;
        const want = s.typed.toLowerCase();
        const i = s.items.findIndex((x) =>
          x.text.toLowerCase().startsWith(want)
        );
        if (i >= 0) yield* choose(w, i, true);
        return 0;
      }
      case 0x180: // LB_ADDSTRING
        insert(w, w.style & LBS.sort && strings(w) ? -2 : -1, lp);
        yield* kit.repaint(w);
        return s.items.length - 1;
      case 0x181: {
        // LB_INSERTSTRING
        const i = insert(w, wp | 0, lp);
        yield* kit.repaint(w);
        return i;
      }
      case 0x182: // LB_DELETESTRING
        if (wp >= s.items.length) return -1;
        s.items.splice(wp, 1);
        if (s.sel === wp) s.sel = -1;
        else if (s.sel > wp) s.sel--;
        s.top = Math.max(0, Math.min(s.top, s.items.length - 1));
        yield* kit.repaint(w);
        return s.items.length;
      case 0x184: // LB_RESETCONTENT
        s.items = [];
        s.sel = -1;
        s.top = 0;
        yield* kit.repaint(w);
        return 0;
      case 0x185: // LB_SETSEL
        yield* choose(w, wp ? lp | 0 : -1, false);
        return 0;
      case 0x186: // LB_SETCURSEL
        if ((wp | 0) < 0 || wp >= s.items.length) {
          s.sel = -1;
          yield* kit.repaint(w);
          return -1;
        }
        yield* choose(w, wp, false);
        return wp;
      case 0x187:
        return wp === s.sel ? 1 : 0;
      case 0x188:
        return s.sel;
      case 0x189: {
        // LB_GETTEXT
        const it = s.items[wp];
        if (!it) return -1;
        if (!strings(w)) {
          m.w32(lp, it.data);
          return 4;
        }
        return host.putStr(lp, it.text, 0x10000);
      }
      case 0x18a:
        return s.items[wp] ? s.items[wp].text.length : -1;
      case 0x18b:
        return s.items.length;
      case 0x18c: // LB_SELECTSTRING
      case 0x18f: // LB_FINDSTRING
      case 0x1a2: {
        // LB_FINDSTRINGEXACT
        const i = s.items.length
          ? find(w, wp | 0, host.str(lp), msg === 0x1a2)
          : -1;
        if (msg === 0x18c && i >= 0) yield* choose(w, i, false);
        return i;
      }
      case 0x18e:
        return s.top;
      case 0x190:
        return s.sel >= 0 ? 1 : 0;
      case 0x197: // LB_SETTOPINDEX
        s.top = Math.max(0, Math.min(wp, Math.max(0, s.items.length - 1)));
        yield* kit.repaint(w);
        return 0;
      case 0x198: {
        // LB_GETITEMRECT
        const h = rowH(w);
        [0, (wp - s.top) * h, kit.size(w).w, (wp - s.top + 1) * h].forEach(
          (v, i) => m.w32(lp + 4 * i, v)
        );
        return 1;
      }
      case 0x199:
        return s.items[wp] ? s.items[wp].data : -1;
      case 0x19a:
        if (!s.items[wp]) return -1;
        s.items[wp].data = lp >>> 0;
        return 0;
      case 0x1a0: // LB_SETITEMHEIGHT
        s.itemH = lp & 0xffff;
        yield* kit.repaint(w);
        return 0;
      case 0x1a1:
        return rowH(w);
      case 0x1a9: {
        // LB_ITEMFROMPOINT
        const i = s.top + Math.floor(kit.point(lp).y / rowH(w));
        return i < s.items.length
          ? i
          : (1 << 16) | Math.max(0, s.items.length - 1);
      }
      case 0x194:
      case 0x1a8:
        return 0;
    }
    return yield* kit.def(w, msg, wp, lp);
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32ListBoxClass, LBS, LBN };
