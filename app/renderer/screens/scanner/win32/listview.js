/**
 * @file Windows' list view (SysListView32) as a table: column headings,
 * rows of text, one row chosen. Every view style is shown as the table.
 *
 * - Text may be asked from the parent each time it is drawn (LVN_GETDISPINFO).
 * - It scrolls by wheel and keys; it has no scroll bars and no header window.
 */

/** Notification codes sent to the parent in WM_NOTIFY. */
const LVN = {
  itemChanging: -100,
  itemChanged: -101,
  deleteItem: -103,
  deleteAll: -104,
  getDispInfo: -150,
  click: -2,
  dblClk: -3,
  setFocus: -7,
  killFocus: -8,
};
/** Text pointer meaning "ask me". */
const LV_ASK = 0xffffffff;

/**
 * @param {Win32ControlKit} kit
 */
function win32ListViewClasses(kit) {
  const { wm, draw, host } = kit;
  const m = host.mem;
  const lv = (w) =>
    w.lv ||
    (w.lv = {
      cols: [],
      items: [],
      top: 0,
      bk: 0xffffff,
      ink: 0,
      textBk: 0xffffffff,
      ext: 0,
      images: [0, 0, 0],
    });
  // the colours the program gives the list follow the look, as its drawing does (host.lookColor)
  const own = (c) => (host.lookColor ? host.lookColor(c, 'back') : c);
  const fontH = (w) =>
    host.fonts.metrics(host.obj(kit.font(w), 'font').lf).height;
  const rowH = (w) => Math.max(fontH(w) + 1, 17);
  const headH = (w) => (w.style & 0x4000 ? 0 : fontH(w) + 6);
  const rows = (w) =>
    Math.max(1, Math.floor((kit.size(w).h - headH(w)) / rowH(w)));
  /** Send WM_NOTIFY with `size` bytes after the header; `after` reads the answer. Yields. */
  const notify = function* (w, code, size, fill, after) {
    const p = w.parent;
    if (!p || p === wm.desktop) return 0;
    const at = host.heap.alloc(12 + size);
    m.fill(at, 12 + size, 0);
    m.w32(at, w.hwnd);
    m.w32(at + 4, w.id);
    m.w32(at + 8, code);
    if (fill) fill(at + 12);
    const r = yield* wm.send(p, WM.NOTIFY, w.id, at);
    const out = after ? after(at + 12, r) : r;
    host.heap.free(at);
    return out;
  };
  /** NMLISTVIEW for a row. */
  const about = (w, i, fill) => (at) => {
    m.w32(at, i);
    const it = lv(w).items[i];
    if (it) m.w32(at + 28, it.param);
    if (fill) fill(at);
  };
  /** A cell's text, asking the parent where it is not kept here. Yields. */
  const cell = function* (w, i, sub) {
    const it = lv(w).items[i];
    if (!it) return '';
    const kept = sub ? it.sub[sub] : it.text;
    if (kept !== null && kept !== undefined) return kept;
    if (sub && kept === undefined && it.text !== null) return '';
    const buf = host.heap.alloc(264);
    m.w8(buf, 0);
    const text = yield* notify(
      w,
      LVN.getDispInfo,
      40,
      (at) => {
        m.w32(at, 1);
        m.w32(at + 4, i);
        m.w32(at + 8, sub);
        m.w32(at + 20, buf);
        m.w32(at + 24, 260);
        m.w32(at + 32, it.param);
      },
      (at) => {
        const p = m.r32(at + 20) >>> 0;
        return p && p !== LV_ASK ? host.str(p, 260) : '';
      }
    );
    host.heap.free(buf);
    return text || '';
  };
  /** Change a row's state bits and tell the parent. Yields. */
  const setState = function* (w, i, state, mask) {
    const { items } = lv(w);
    const it = items[i];
    if (!it) return;
    // LVS_SINGLESEL: choosing a row clears the one chosen before
    if (w.style & 4 && state & mask & 2)
      for (let k = 0; k < items.length; k++)
        if (k !== i && items[k].state & 2) yield* setState(w, k, 0, 2);
    const next = (it.state & ~mask) | (state & mask);
    if (next === it.state) return;
    const old = it.state;
    const fill = (at) => {
      m.w32(at + 8, next);
      m.w32(at + 12, old);
      m.w32(at + 16, 8);
    };
    if (yield* notify(w, LVN.itemChanging, 32, about(w, i, fill))) return;
    it.state = next;
    yield* notify(w, LVN.itemChanged, 32, about(w, i, fill));
  };
  /** Choose one row (or none with -1) and keep it in view. Yields. */
  const choose = function* (w, i) {
    const s = lv(w);
    for (let k = 0; k < s.items.length; k++)
      if (k !== i && s.items[k].state & 3) yield* setState(w, k, 0, 3);
    if (i >= 0 && i < s.items.length) {
      yield* setState(w, i, 3, 3);
      if (i < s.top) s.top = i;
      else if (i >= s.top + rows(w)) s.top = i - rows(w) + 1;
    }
    yield* kit.repaint(w);
  };
  const chosen = (w) => lv(w).items.findIndex((it) => it.state & 2);
  const rowRect = (w, i) => {
    const s = lv(w);
    const t = headH(w) + (i - s.top) * rowH(w);
    const wide = s.cols.reduce((n, c) => n + c.width, 0) || kit.size(w).w;
    return { l: 0, t, r: wide, b: t + rowH(w) };
  };
  const rowAt = (w, y) => {
    const s = lv(w);
    if (y < headH(w)) return -1;
    const i = s.top + Math.floor((y - headH(w)) / rowH(w));
    return i < s.items.length ? i : -1;
  };
  /** The column under a client x, or -1. */
  const colAt = (w, x) => {
    let r = 0;
    return x < 0 ? -1 : lv(w).cols.findIndex((c) => x < (r += c.width));
  };
  const paint = function* (w, hdc, dc) {
    const s = lv(w);
    const { w: cw, h: ch } = kit.size(w);
    const off = !!(w.style & WS.disabled);
    dc.font = kit.font(w);
    dc.bkMode = 1;
    draw.fillColor(dc, 0, 0, cw, ch, off ? draw.sysColor(15) : own(s.bk));
    const cols = s.cols.length ? s.cols : [{ text: '', width: cw, fmt: 0 }];
    const hh = headH(w);
    const pad = (rc, text, fmt, color) => {
      dc.textColor = color;
      const side = fmt & 3;
      draw.text(
        dc,
        text,
        { l: rc.l + 6, t: rc.t, r: rc.r - 6, b: rc.b },
        0x20 | 4 | 0x800 | 0x8000 | (side === 1 ? 2 : side === 2 ? 1 : 0)
      );
    };
    for (let i = s.top; i < s.items.length; i++) {
      const rc = rowRect(w, i);
      if (rc.t >= ch) break;
      const it = s.items[i];
      const picked = !!(it.state & 2) && (wm.focus === w || w.style & 8);
      const lit = picked && wm.focus === w;
      let x = 0;
      for (let c = 0; c < cols.length; c++) {
        const box = { l: x, t: rc.t, r: x + cols[c].width, b: rc.b };
        x = box.r;
        if (box.l >= cw) break;
        const text = yield* cell(w, i, c);
        if (picked && (c === 0 || s.ext & 0x20))
          draw.fillColor(
            dc,
            box.l,
            box.t,
            Math.min(box.r, cw),
            box.b,
            draw.sysColor(lit ? 13 : 15)
          );
        else if (s.textBk !== 0xffffffff)
          draw.fillColor(
            dc,
            box.l,
            box.t,
            Math.min(box.r, cw),
            box.b,
            own(s.textBk)
          );
        pad(
          box,
          text,
          cols[c].fmt,
          off
            ? draw.sysColor(17)
            : lit && (c === 0 || s.ext & 0x20)
              ? draw.sysColor(14)
              : s.ink
        );
        if (s.ext & 1) {
          draw.fillColor(dc, box.r - 1, box.t, box.r, box.b, draw.sysColor(15));
          draw.fillColor(dc, box.l, box.b - 1, box.r, box.b, draw.sysColor(15));
        }
      }
    }
    if (hh) {
      draw.fillColor(dc, 0, 0, cw, hh, draw.sysColor(15));
      let x = 0;
      for (const c of cols) {
        const box = { l: x, t: 0, r: x + c.width, b: hh };
        x = box.r;
        if (box.l >= cw) break;
        draw.edge(dc, box, 5, 15);
        pad(box, c.text, c.fmt, draw.sysColor(18));
      }
      if (x < cw) draw.edge(dc, { l: x, t: 0, r: cw + 2, b: hh }, 5, 15);
    }
  };
  /** Read an LVITEM's text; null means the parent is to be asked. */
  const itemText = (p) => {
    const t = m.r32(p + 20) >>> 0;
    return t === LV_ASK ? null : t ? host.str(t) : '';
  };
  const drop = function* (w, i) {
    const s = lv(w);
    yield* notify(w, LVN.deleteItem, 32, about(w, i));
    s.items.splice(i, 1);
    s.top = Math.max(0, Math.min(s.top, s.items.length - 1));
  };

  kit.register('SysListView32', 0x8, function* (w, msg, wp, lp) {
    const s = lv(w);
    switch (msg) {
      case WM.PAINT:
      case WM.PRINTCLIENT:
        return yield* kit.paint(w, wp, (hdc, dc) => paint(w, hdc, dc));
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
        yield* kit.repaint(w);
        return 0;
      case WM.SETFOCUS:
      case WM.KILLFOCUS:
        yield* kit.repaint(w);
        yield* notify(w, msg === WM.SETFOCUS ? LVN.setFocus : LVN.killFocus, 0);
        return 0;
      case WM.DESTROY:
        while (s.items.length) yield* drop(w, s.items.length - 1);
        break;
      case WM.LBUTTONDOWN:
      case WM.LBUTTONDBLCLK: {
        if (wm.focus !== w) yield* wm.setFocus(w);
        const p = kit.point(lp);
        const i = rowAt(w, p.y);
        if (i >= 0 || !(w.style & 4)) yield* choose(w, i);
        yield* notify(
          w,
          msg === WM.LBUTTONDOWN ? LVN.click : LVN.dblClk,
          32,
          (at) => {
            m.w32(at, i);
            m.w32(at + 20, p.x);
            m.w32(at + 24, p.y);
          }
        );
        return 0;
      }
      case WM.MOUSEWHEEL:
      case WM.VSCROLL: {
        const end = Math.max(0, s.items.length - rows(w));
        const code = wp & 0xffff;
        let to = s.top;
        if (msg === WM.MOUSEWHEEL) to += wp >> 16 > 0 ? -3 : 3;
        else if (code < 4) to += [-1, 1, -rows(w), rows(w)][code];
        else if (code < 6) to = wp >>> 16;
        else if (code < 8) to = code === 6 ? 0 : end;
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
        if (step !== undefined && s.items.length)
          yield* choose(
            w,
            Math.max(0, Math.min(s.items.length - 1, chosen(w) + step))
          );
        return 0;
      }
      case 0x1000:
        return s.bk;
      case 0x1001:
        s.bk = lp === 0xffffffff ? draw.sysColor(5) : lp & 0xffffff;
        yield* kit.repaint(w);
        return 1;
      case 0x1002:
        return s.images[wp] || 0;
      case 0x1003: {
        // LVM_SETIMAGELIST
        const old = s.images[wp] || 0;
        s.images[wp] = lp >>> 0;
        return old;
      }
      case 0x1004:
        return s.items.length;
      case 0x1005: {
        // LVM_GETITEMA
        const it = s.items[m.r32(lp + 4)];
        if (!it) return 0;
        const mask = m.r32(lp);
        const sub = m.r32(lp + 8);
        if (mask & 1)
          host.putStr(
            m.r32(lp + 20) >>> 0,
            yield* cell(w, m.r32(lp + 4), sub),
            m.r32(lp + 24)
          );
        if (mask & 8) m.w32(lp + 12, it.state & m.r32(lp + 16));
        if (mask & 2) m.w32(lp + 28, it.image);
        if (mask & 4) m.w32(lp + 32, it.param);
        return 1;
      }
      case 0x1006: {
        // LVM_SETITEMA
        const i = m.r32(lp + 4);
        const it = s.items[i];
        if (!it) return 0;
        const mask = m.r32(lp);
        const sub = m.r32(lp + 8);
        if (mask & 1) {
          if (sub) it.sub[sub] = itemText(lp);
          else it.text = itemText(lp);
        }
        if (!sub) {
          if (mask & 2) it.image = m.r32(lp + 28);
          if (mask & 4) it.param = m.r32(lp + 32) >>> 0;
          if (mask & 8) yield* setState(w, i, m.r32(lp + 12), m.r32(lp + 16));
        }
        yield* kit.repaint(w);
        return 1;
      }
      case 0x1007: {
        // LVM_INSERTITEMA
        const mask = m.r32(lp);
        const i = Math.max(0, Math.min(m.r32(lp + 4), s.items.length));
        s.items.splice(i, 0, {
          text: mask & 1 ? itemText(lp) : '',
          sub: [],
          state: mask & 8 ? m.r32(lp + 12) & m.r32(lp + 16) : 0,
          image: mask & 2 ? m.r32(lp + 28) : 0,
          param: mask & 4 ? m.r32(lp + 32) >>> 0 : 0,
        });
        yield* kit.repaint(w);
        return i;
      }
      case 0x1008: // LVM_DELETEITEM
        if (!s.items[wp]) return 0;
        yield* drop(w, wp);
        yield* kit.repaint(w);
        return 1;
      case 0x1009: // LVM_DELETEALLITEMS
        if (yield* notify(w, LVN.deleteAll, 32, (at) => m.w32(at, -1)))
          s.items = [];
        else while (s.items.length) yield* drop(w, s.items.length - 1);
        s.top = 0;
        yield* kit.repaint(w);
        return 1;
      case 0x100b:
        return 1;
      case 0x100c: {
        // LVM_GETNEXTITEM
        const want = lp & 0xf;
        // nothing is beside a row of the table
        if (lp & 0xc00) return -1;
        const step = lp & 0x120 ? -1 : 1;
        for (let i = (wp | 0) + step; s.items[i]; i += step)
          if ((s.items[i].state & want) === want) return i;
        return -1;
      }
      case 0x100d: {
        // LVM_FINDITEMA: by item data, or by text
        const flags = m.r32(lp);
        const from = (wp | 0) + 1;
        const want = flags & 1 ? m.r32(lp + 8) >>> 0 : null;
        const text =
          flags & 2 || flags & 8
            ? host.str(m.r32(lp + 4) >>> 0).toLowerCase()
            : null;
        for (let k = 0; k < s.items.length; k++) {
          const i = flags & 0x20 ? (from + k) % s.items.length : from + k;
          if (i >= s.items.length) break;
          const it = s.items[i];
          if (want !== null && it.param !== want) continue;
          if (text !== null) {
            const t = (yield* cell(w, i, 0)).toLowerCase();
            if (flags & 8 ? !t.startsWith(text) : t !== text) continue;
          }
          return i;
        }
        return -1;
      }
      case 0x100e: // LVM_GETITEMRECT
      case 0x1038: {
        // LVM_GETSUBITEMRECT
        const rc = rowRect(w, wp);
        if (msg === 0x1038) {
          const sub = m.r32(lp + 4);
          rc.l = s.cols.slice(0, sub).reduce((n, c) => n + c.width, 0);
          rc.r = rc.l + (s.cols[sub] ? s.cols[sub].width : 0);
        }
        [rc.l, rc.t, rc.r, rc.b].forEach((v, i) => m.w32(lp + 4 * i, v));
        return 1;
      }
      case 0x1010: {
        // LVM_GETITEMPOSITION
        const rc = rowRect(w, wp);
        m.w32(lp, rc.l);
        m.w32(lp + 4, rc.t);
        return 1;
      }
      case 0x1011:
        return host.fonts.extent(
          host.obj(kit.font(w), 'font').lf,
          lp ? host.str(lp) : ''
        );
      case 0x1012: {
        // LVM_HITTEST
        const i = rowAt(w, m.r32(lp + 4));
        m.w32(lp + 8, i >= 0 ? 4 : 1);
        m.w32(lp + 12, i);
        return i;
      }
      case 0x1039: {
        // LVM_SUBITEMHITTEST
        const i = rowAt(w, m.r32(lp + 4));
        const sub = colAt(w, m.r32(lp));
        const hit = i >= 0 && sub >= 0;
        m.w32(lp + 8, hit ? 4 : 1);
        m.w32(lp + 12, hit ? i : -1);
        m.w32(lp + 16, hit ? sub : 0);
        return hit ? i : -1;
      }
      case 0x1013: // LVM_ENSUREVISIBLE
        if (!s.items[wp]) return 0;
        if (wp < s.top) s.top = wp;
        else if (wp >= s.top + rows(w)) s.top = wp - rows(w) + 1;
        yield* kit.repaint(w);
        return 1;
      case 0x1015: // LVM_REDRAWITEMS
      case 0x102a: // LVM_UPDATE
        yield* kit.repaint(w);
        return 1;
      case 0x1019: {
        // LVM_GETCOLUMNA
        const c = s.cols[wp];
        if (!c) return 0;
        const mask = m.r32(lp);
        if (mask & 1) m.w32(lp + 4, c.fmt);
        if (mask & 2) m.w32(lp + 8, c.width);
        if (mask & 4) host.putStr(m.r32(lp + 12) >>> 0, c.text, m.r32(lp + 16));
        return 1;
      }
      case 0x101a: // LVM_SETCOLUMNA
      case 0x101b: {
        // LVM_INSERTCOLUMNA
        const mask = m.r32(lp);
        let c = s.cols[wp];
        if (msg === 0x101b) {
          c = { text: '', width: 50, fmt: 0 };
          const at = Math.max(0, Math.min(wp, s.cols.length));
          s.cols.splice(at, 0, c);
          // the cells after it move along
          for (const it of s.items)
            if (at && it.sub.length > at) it.sub.splice(at, 0, undefined);
        }
        if (!c) return msg === 0x101b ? -1 : 0;
        if (mask & 1) c.fmt = m.r32(lp + 4);
        if (mask & 2) c.width = Math.max(0, m.r32(lp + 8));
        if (mask & 4) c.text = host.str(m.r32(lp + 12) >>> 0);
        yield* kit.repaint(w);
        return msg === 0x101b ? s.cols.indexOf(c) : 1;
      }
      case 0x101c: // LVM_DELETECOLUMN
        if (!s.cols[wp]) return 0;
        s.cols.splice(wp, 1);
        // the cells after it move along
        if (wp) for (const it of s.items) it.sub.splice(wp, 1);
        yield* kit.repaint(w);
        return 1;
      case 0x101d:
        return s.cols[wp] ? s.cols[wp].width : 0;
      case 0x101e: {
        // LVM_SETCOLUMNWIDTH
        const c = s.cols[wp];
        if (!c) return 0;
        const cx = (lp << 16) >> 16;
        if (cx >= 0) c.width = cx;
        else if (wp === s.cols.length - 1)
          c.width = Math.max(
            20,
            kit.size(w).w - s.cols.slice(0, wp).reduce((n, x) => n + x.width, 0)
          );
        yield* kit.repaint(w);
        return 1;
      }
      case 0x101f:
        return 0;
      case 0x1023:
        return s.ink;
      case 0x1024:
        s.ink = lp & 0xffffff;
        yield* kit.repaint(w);
        return 1;
      case 0x1025:
        return s.textBk;
      case 0x1026:
        s.textBk = lp >>> 0 === 0xffffffff ? 0xffffffff : lp & 0xffffff;
        yield* kit.repaint(w);
        return 1;
      case 0x1027:
        return s.top;
      case 0x1028:
        return rows(w);
      case 0x102b: {
        // LVM_SETITEMSTATE
        const state = m.r32(lp + 12);
        const mask = m.r32(lp + 16);
        if ((wp | 0) < 0)
          for (let i = 0; i < s.items.length; i++)
            yield* setState(w, i, state, mask);
        else yield* setState(w, wp, state, mask);
        yield* kit.repaint(w);
        return 1;
      }
      case 0x102c:
        return s.items[wp] ? s.items[wp].state & lp : 0;
      case 0x102d: {
        // LVM_GETITEMTEXTA
        const text = yield* cell(w, wp, m.r32(lp + 8));
        return host.putStr(m.r32(lp + 20) >>> 0, text, m.r32(lp + 24));
      }
      case 0x102e: {
        // LVM_SETITEMTEXTA
        const it = s.items[wp];
        if (!it) return 0;
        const sub = m.r32(lp + 8);
        if (sub) it.sub[sub] = itemText(lp);
        else it.text = itemText(lp);
        yield* kit.repaint(w);
        return 1;
      }
      case 0x1032:
        return s.items.filter((it) => it.state & 2).length;
      case 0x1036: {
        // LVM_SETEXTENDEDLISTVIEWSTYLE
        const old = s.ext;
        s.ext = wp ? (s.ext & ~wp) | (lp & wp) : lp >>> 0;
        yield* kit.repaint(w);
        return old;
      }
      case 0x1037:
        return s.ext;
      case 0x1014:
      case 0x1016:
      case 0x102f:
      case 0x1030:
        return 1;
      case 0x2005:
      case 0x2006:
      case 0x2007:
        return 0;
    }
    return yield* kit.def(w, msg, wp, lp);
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32ListViewClasses, LVN };
