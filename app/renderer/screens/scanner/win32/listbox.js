/**
 * @file Windows' LISTBOX class: a list of rows with one or several chosen,
 * drawn by itself or by its owner. It scrolls by wheel, keys and its window's scroll
 * bar, which it keeps in step.
 */

const LBS = {
  notify: 1,
  sort: 2,
  multiple: 8,
  ownerDraw: 0x30,
  hasStrings: 0x40,
  extended: 0x800,
};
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
  // where several rows can be chosen, `sel` is the row with the focus and each
  // chosen item has `on`
  const lb = (w) =>
    w.lb || (w.lb = { items: [], sel: -1, top: 0, itemH: 0, anchor: 0 });
  const multi = (w) => !!(w.style & (LBS.multiple | LBS.extended));
  const isOn = (w, i) => (multi(w) ? !!lb(w).items[i].on : i === lb(w).sel);
  const strings = (w) =>
    !(w.style & LBS.ownerDraw) || !!(w.style & LBS.hasStrings);
  const rowH = (w) =>
    lb(w).itemH || host.fonts.metrics(host.obj(kit.font(w), 'font').lf).height;
  const rows = (w) => Math.max(1, Math.floor(kit.size(w).h / rowH(w)));
  /** The last row the list can have at its top. */
  const topEnd = (w) => Math.max(0, lb(w).items.length - rows(w));
  const tell = function* (w, code) {
    if (w.style & LBS.notify) yield* kit.notify(w, code);
  };
  const show = (w, i) => {
    const s = lb(w);
    if (i < s.top) s.top = i;
    else if (i >= s.top + rows(w)) s.top = i - rows(w) + 1;
  };
  /** Choose or clear the rows from `a` to `b`. */
  const mark = (w, a, b, on) => {
    lb(w).items.forEach((it, i) => {
      if (i >= Math.min(a, b) && i <= Math.max(a, b)) it.on = on;
    });
  };
  /**
   * The user went to a row of a list where several can be chosen. Yields.
   * @param {{add?: boolean, range?: boolean, move?: boolean}} o - Ctrl, Shift,
   *   and an arrow key rather than a click
   */
  const go = function* (w, i, o) {
    const s = lb(w);
    s.sel = i;
    show(w, i);
    if (w.style & LBS.extended) {
      if (!o.add) mark(w, 0, s.items.length, false);
      if (o.range) mark(w, s.anchor, i, true);
      else {
        s.items[i].on = o.add ? !s.items[i].on : true;
        s.anchor = i;
      }
    } else if (!o.move) s.items[i].on = !s.items[i].on;
    yield* kit.repaint(w);
    yield* tell(w, LBN.selChange);
  };
  /** Choose a row and keep it in view. Yields. */
  const choose = function* (w, i, told) {
    const s = lb(w);
    const n = s.items.length;
    const to = n ? Math.max(0, Math.min(n - 1, i)) : -1;
    if (to >= 0) show(w, to);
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
      const picked = isOn(w, i);
      const focused = i === s.sel && wm.focus === w;
      if (w.style & LBS.ownerDraw) {
        yield* kit.drawItem(
          w,
          2,
          i,
          1,
          (picked ? 1 : 0) | (focused ? 0x10 : 0) | (off ? 4 : 0),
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
      if (focused && kit.cues()) draw.focusRect(dc, rc);
    }
  };
  /** The first row after `from` whose text starts with (or is) the string at `lp`. */
  const find = (w, from, lp, exact) => {
    const s = lb(w);
    const want = strings(w) ? host.str(lp).toLowerCase() : '';
    const n = s.items.length;
    for (let k = 1; k <= n; k++) {
      const i = ((((from | 0) + k) % n) + n) % n;
      if (!strings(w)) {
        if (s.items[i].data === lp >>> 0) return i;
        continue;
      }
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
        if (i >= 0 && i < s.items.length) {
          if (multi(w)) yield* go(w, i, { add: !!(wp & 8), range: !!(wp & 4) });
          else yield* choose(w, i, true);
          if (msg === WM.LBUTTONDBLCLK) yield* tell(w, LBN.dblClk);
        }
        return 0;
      }
      case WM.MOUSEWHEEL:
      case WM.VSCROLL: {
        const end = topEnd(w);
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
        if (multi(w)) {
          const n = s.items.length;
          if (!n) return 0;
          const to = Math.max(0, Math.min(n - 1, s.sel + (step || 0)));
          if (step !== undefined)
            yield* go(w, to, { range: !!(wm.keys[0x10] & 0x80), move: true });
          else if (wp === 0x20)
            yield* go(w, to, { add: !!(wm.keys[0x11] & 0x80) });
        } else if (step !== undefined) yield* choose(w, s.sel + step, true);
        return 0;
      }
      case WM.CHAR: {
        // typing picks the first row that starts with what was typed
        const ch = String.fromCharCode(wp & 0xff);
        if (wp < 0x20 || !s.items.length || !strings(w)) return 0;
        // the space bar chooses here
        if (multi(w) && ch === ' ') return 0;
        const now = host.ticks();
        s.typed =
          now - (s.typedAt || 0) < LB_TYPE_GAP_MS ? (s.typed || '') + ch : ch;
        s.typedAt = now;
        const want = s.typed.toLowerCase();
        const i = s.items.findIndex((x) =>
          x.text.toLowerCase().startsWith(want)
        );
        if (i >= 0 && multi(w)) yield* go(w, i, { move: true });
        else if (i >= 0) yield* choose(w, i, true);
        return 0;
      }
      case 0x180: {
        // LB_ADDSTRING
        const i = insert(w, w.style & LBS.sort && strings(w) ? -2 : -1, lp);
        yield* kit.repaint(w);
        return i;
      }
      case 0x181: {
        // LB_INSERTSTRING
        if ((wp | 0) !== -1 && wp > s.items.length) return -1;
        const i = insert(w, wp | 0, lp);
        yield* kit.repaint(w);
        return i;
      }
      case 0x182: // LB_DELETESTRING
        if (wp >= s.items.length) return -1;
        s.items.splice(wp, 1);
        if (s.sel === wp) s.sel = -1;
        else if (s.sel > wp) s.sel--;
        s.top = Math.min(s.top, topEnd(w));
        yield* kit.repaint(w);
        return s.items.length;
      case 0x184: // LB_RESETCONTENT
        s.items = [];
        s.sel = -1;
        s.top = 0;
        yield* kit.repaint(w);
        return 0;
      case 0x185: // LB_SETSEL
        if (!multi(w)) return -1;
        if ((lp | 0) === -1) mark(w, 0, s.items.length, !!wp);
        else {
          if (!s.items[lp]) return -1;
          s.items[lp].on = !!wp;
          s.sel = lp;
          show(w, lp);
        }
        yield* kit.repaint(w);
        return 0;
      case 0x183: // LB_SELITEMRANGEEX
      case 0x19b: {
        // LB_SELITEMRANGE
        if (!multi(w)) return -1;
        if (msg === 0x183) mark(w, wp, lp, wp <= lp);
        else mark(w, lp & 0xffff, lp >>> 16, !!wp);
        yield* kit.repaint(w);
        return 0;
      }
      case 0x186: // LB_SETCURSEL
        if (multi(w)) return -1;
        if ((wp | 0) < 0 || wp >= s.items.length) {
          s.sel = -1;
          yield* kit.repaint(w);
          return -1;
        }
        yield* choose(w, wp, false);
        return wp;
      case 0x187:
        return s.items[wp] ? (isOn(w, wp) ? 1 : 0) : -1;
      case 0x188: // LB_GETCURSEL
        if (!multi(w)) return s.sel;
        return s.items.some((it) => it.on) ? Math.max(0, s.sel) : 0;
      case 0x19e: // LB_SETCARETINDEX
        if (!s.items[wp] || (!multi(w) && s.sel >= 0)) return -1;
        if (multi(w)) s.sel = wp;
        show(w, wp);
        yield* kit.repaint(w);
        return 0;
      case 0x19f:
        return Math.max(0, s.sel);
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
        if (!s.items[wp]) return -1;
        return strings(w) ? s.items[wp].text.length : 4;
      case 0x18b:
        return s.items.length;
      case 0x18c: // LB_SELECTSTRING
      case 0x18f: // LB_FINDSTRING
      case 0x1a2: {
        // LB_FINDSTRINGEXACT
        const i = s.items.length ? find(w, wp | 0, lp, msg === 0x1a2) : -1;
        if (msg === 0x18c && i >= 0) yield* choose(w, i, false);
        return i;
      }
      case 0x18e:
        return s.top;
      case 0x190:
        return multi(w) ? s.items.filter((it) => it.on).length : -1;
      case 0x191: {
        // LB_GETSELITEMS
        if (!multi(w)) return -1;
        const on = [...s.items.keys()].filter((i) => s.items[i].on);
        const n = Math.min(on.length, wp);
        for (let i = 0; i < n; i++) m.w32(lp + 4 * i, on[i]);
        return n;
      }
      case 0x197: // LB_SETTOPINDEX
        if (wp && !s.items[wp]) return -1;
        s.top = Math.min(wp, topEnd(w));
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
