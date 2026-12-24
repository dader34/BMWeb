/**
 * @file Menus: menu objects and their user32 calls, menu bars in window
 * frames, popup menu windows, and the modal tracking loop for bars,
 * drop-downs and TrackPopupMenu.
 */

const MF = {
  grayed: 1,
  disabled: 2,
  bitmap: 4,
  checked: 8,
  popup: 0x10,
  menuBarBreak: 0x20,
  menuBreak: 0x40,
  ownerDraw: 0x100,
  byPosition: 0x400,
  separator: 0x800,
  hilite: 0x80,
  default: 0x1000,
  rightJustify: 0x4000,
};

const MENU_ITEM_H = 17;
const MENU_SEP_H = 9;
const MENU_BAR_H = 19;

class Win32Menus {
  /**
   * @param {Win32Host} host
   */
  constructor(host) {
    this.host = host;
    this.wm = host.wm;
    this.user = host.user;
    /** the active tracking session, if any */
    this.session = null;
    this.registerClass();
  }

  /** @private The popup menu window class (#32768). */
  registerClass() {
    const host = this.host;
    host.define('user32.dll', {
      '#PopupMenuProc': [
        4,
        function* (h, msg, wp, lp) {
          return yield* host.menus.popupProc(host.wm.win(h), msg, wp, lp);
        },
      ],
    });
    this.wm.registerClass({
      name: '#32768',
      style: 0x803,
      wndProc: host.procAddress('user32.dll', '#PopupMenuProc'),
      clsExtra: 0,
      wndExtra: 4,
      background: 0,
      cursor: 0,
      builtin: true,
    });
  }

  newMenu(popup) {
    return this.host.newHandle({ kind: 'menu', popup, items: [] });
  }

  menu(h) {
    return this.host.obj(h, 'menu');
  }

  /**
   * Find an item by position or command, searching submenus for commands.
   * @returns {{menu: object, index: number, item: object} | null}
   */
  find(h, key, byPos) {
    const mn = this.menu(h);
    if (!mn) return null;
    if (byPos)
      return key < mn.items.length
        ? { menu: mn, index: key, item: mn.items[key] }
        : null;
    for (let i = 0; i < mn.items.length; i++) {
      const it = mn.items[i];
      if (it.sub) {
        const r = this.find(it.sub, key, false);
        if (r) return r;
        if (it.id === key) return { menu: mn, index: i, item: it };
      } else if (it.id === key && !(it.type & MF.separator))
        return { menu: mn, index: i, item: it };
    }
    return null;
  }

  /** Plain text of an item without '&' marks, and its accelerator text. */
  label(it) {
    const t = it.text || '';
    const tab = t.indexOf('\t');
    return {
      main: tab >= 0 ? t.slice(0, tab) : t,
      accel: tab >= 0 ? t.slice(tab + 1) : '',
    };
  }

  /** The mnemonic letter of an item, upper case, or ''. */
  mnemonic(it) {
    const t = this.label(it).main;
    for (let i = 0; i < t.length - 1; i++) {
      if (t[i] !== '&') continue;
      if (t[i + 1] === '&') {
        i++;
        continue;
      }
      return t[i + 1].toUpperCase();
    }
    return '';
  }

  // ---- menu bar -------------------------------------------------------------

  /** Whether the page keeps a menu bar item off the bar (host.menuBarHidden). */
  barHidden(it) {
    return !!(this.host.menuBarHidden && this.host.menuBarHidden(it));
  }

  /** The next bar item that shows, from `from` in direction `dir`. */
  barStep(items, from, dir) {
    const n = items.length;
    let k = from;
    for (let i = 0; i < n; i++) {
      k = (k + dir + n) % n;
      if (!this.barHidden(items[k])) break;
    }
    return k;
  }

  /** Lay out a window's menu bar; rectangles in window coordinates. */
  barLayout(w, bar) {
    const mn = this.menu(w.menu);
    if (!mn) return [];
    const fonts = this.host.fonts;
    const lf = this.host.obj(this.user.menuFont).lf;
    let x = bar.l;
    const out = [];
    for (let i = 0; i < mn.items.length; i++) {
      const it = mn.items[i];
      if (this.barHidden(it)) continue;
      const tw = fonts.extent(lf, this.label(it).main.replace(/&(.)/g, '$1'));
      const width = it.type & MF.separator ? 6 : tw + 16;
      out.push({
        index: i,
        item: it,
        rc: { l: x, t: bar.t, r: x + width, b: bar.t + MENU_BAR_H - 1 },
      });
      x += width;
    }
    const right = out.findIndex((o) => o.item.type & MF.rightJustify);
    if (right >= 0) {
      const shift = bar.r - out[out.length - 1].rc.r;
      for (let k = right; k < out.length; k++) {
        out[k].rc.l += shift;
        out[k].rc.r += shift;
      }
    }
    return out;
  }

  /**
   * The buttons of a maximised document window, which sit at the right end
   * of its frame's menu bar.
   * @returns {{cmd: number, kind: number, rc: object}[]} window coordinates
   */
  barButtons(w, bar) {
    const c = w.mdiMax;
    if (!bar || !c || c.destroyed || !(c.style & 0x01000000)) return [];
    const t = bar.t + 2;
    const at = (r) => ({ l: r - 16, t, r, b: t + 14 });
    return [
      { cmd: 0xf060, kind: 0, rc: at(bar.r - 2) },
      { cmd: 0xf120, kind: 3, rc: at(bar.r - 20) },
      { cmd: 0xf020, kind: 1, rc: at(bar.r - 36) },
    ];
  }

  /** Paint a menu bar into a window DC (window coordinates). */
  paintBar(dc, w, bar) {
    const draw = this.user.draw;
    const modern = this.host.modern;
    draw.fillColor(
      dc,
      bar.l,
      bar.t,
      bar.r,
      bar.b,
      draw.sysColor(modern ? 30 : 4)
    );
    const s = this.session;
    const oldFont = dc.font;
    dc.font = this.user.menuFont;
    dc.bkMode = 1;
    for (const b of this.barLayout(w, bar)) {
      const it = b.item;
      const sel = s && s.barWin === w && s.barIndex === b.index;
      if (sel && modern)
        modern.menuHighlight(
          dc,
          { l: b.rc.l, t: b.rc.t + 1, r: b.rc.r, b: b.rc.b - 1 },
          s.open
        );
      else if (sel) draw.edge(dc, b.rc, s.open ? 2 : 4, 15);
      const off = sel && s.open && !modern ? 1 : 0;
      const rc = {
        l: b.rc.l + off,
        t: b.rc.t + off,
        r: b.rc.r + off,
        b: b.rc.b + off,
      };
      const grey = it.state & (MF.grayed | MF.disabled);
      if (grey && modern) dc.textColor = draw.sysColor(17);
      else if (grey) {
        dc.textColor = draw.sysColor(20);
        draw.text(
          dc,
          this.label(it).main,
          { l: rc.l + 1, t: rc.t + 1, r: rc.r + 1, b: rc.b + 1 },
          0x25
        );
        dc.textColor = draw.sysColor(16);
      } else dc.textColor = draw.sysColor(7);
      draw.text(dc, this.label(it).main, rc, 0x25);
    }
    dc.font = oldFont;
    for (const b of this.barButtons(w, bar))
      draw.frameControl(dc, b.rc, 1, b.kind);
  }

  /** @private Repaint a menu bar now. */
  repaintBar(w) {
    if (w && !w.destroyed) this.user.ncPaint(w, this.wm.active === w);
  }

  // ---- popup layout and painting --------------------------------------------

  /** @private Measure the items of a popup. Yields (owner-draw items ask the owner). */
  *measure(mn, owner) {
    const host = this.host;
    const fonts = host.fonts;
    const lf = host.obj(this.user.menuFont).lf;
    const m = host.mem;
    let y = 3;
    let textW = 0;
    let accelW = 0;
    const rows = [];
    for (let i = 0; i < mn.items.length; i++) {
      const it = mn.items[i];
      let h = it.type & MF.separator ? MENU_SEP_H : MENU_ITEM_H;
      let ow = 0;
      if (it.type & MF.ownerDraw && owner) {
        const mis = host.heap.alloc(24);
        [1, 0, it.id, 0, 0, it.data].forEach((v, k) => m.w32(mis + 4 * k, v));
        yield* this.wm.send(owner, WM.MEASUREITEM, 0, mis);
        ow = m.r32(mis + 12);
        h = m.r32(mis + 16) || h;
        host.heap.free(mis);
      } else if (!(it.type & MF.separator)) {
        const lb = this.label(it);
        textW = Math.max(
          textW,
          fonts.extent(lf, lb.main.replace(/&(.)/g, '$1'))
        );
        if (lb.accel) accelW = Math.max(accelW, fonts.extent(lf, lb.accel));
      }
      rows.push({ index: i, item: it, y, h, ow });
      y += h;
    }
    const width = Math.max(
      3 + 16 + textW + (accelW ? 24 + accelW : 0) + 16 + 3 + 3,
      ...rows.map((r) => r.ow + 6),
      40
    );
    for (const r of rows) r.rc = { l: 3, t: r.y, r: width - 3, b: r.y + r.h };
    return { rows, width, height: y + 3, textW, accelW };
  }

  /** @private Paint a popup window. Yields for owner-draw items. */
  *paintPopup(w, hdc) {
    const host = this.host;
    const draw = this.user.draw;
    const dc = host.obj(hdc, 'dc');
    const st = w.ctl;
    const lay = st.layout;
    const modern = host.modern;
    if (modern) modern.popup(dc, w.w, w.h);
    else {
      draw.fillColor(dc, 0, 0, w.w, w.h, draw.sysColor(4));
      draw.edge(dc, { l: 0, t: 0, r: w.w, b: w.h }, 5, 15);
    }
    dc.font = this.user.menuFont;
    dc.bkMode = 1;
    const m = host.mem;
    for (const row of lay.rows) {
      const it = row.item;
      const rc = row.rc;
      const sel = st.sel === row.index;
      const grey = it.state & (MF.grayed | MF.disabled);
      if (it.type & MF.separator && modern) {
        const y = rc.t + 3;
        draw.fillColor(dc, rc.l + 4, y, rc.r - 4, y + 1, WIN_MODERN.softLine);
        continue;
      }
      if (it.type & MF.separator) {
        const y = rc.t + 3;
        draw.fillColor(dc, rc.l + 1, y, rc.r - 1, y + 1, draw.sysColor(16));
        draw.fillColor(dc, rc.l + 1, y + 1, rc.r - 1, y + 2, draw.sysColor(20));
        continue;
      }
      if (it.type & MF.ownerDraw && st.owner) {
        const dis = host.heap.alloc(48);
        const state =
          (sel ? 1 : 0) |
          (it.state & MF.grayed ? 2 : 0) |
          (it.state & MF.disabled ? 4 : 0) |
          (it.state & MF.checked ? 8 : 0);
        [
          1,
          0,
          it.id,
          1,
          state,
          st.hmenu,
          hdc,
          rc.l,
          rc.t,
          rc.r,
          rc.b,
          it.data,
        ].forEach((v, k) => m.w32(dis + 4 * k, v));
        yield* this.wm.send(st.owner, WM.DRAWITEM, 0, dis);
        host.heap.free(dis);
        continue;
      }
      if (sel && modern)
        modern.menuHighlight(dc, {
          l: rc.l + 1,
          t: rc.t,
          r: rc.r - 1,
          b: rc.b,
        });
      else if (sel)
        draw.fillColor(dc, rc.l, rc.t, rc.r, rc.b, draw.sysColor(13));
      const lb = this.label(it);
      const textRc = { l: rc.l + 19, t: rc.t, r: rc.r - 16, b: rc.b };
      const paintText = (color, d) => {
        dc.textColor = color;
        draw.text(
          dc,
          lb.main,
          {
            l: textRc.l + d,
            t: textRc.t + d,
            r: textRc.r + d,
            b: textRc.b + d,
          },
          0x24
        );
        if (lb.accel)
          draw.text(
            dc,
            lb.accel,
            {
              l: textRc.l + d,
              t: textRc.t + d,
              r: textRc.r - 3 + d,
              b: textRc.b + d,
            },
            0x26 | 0x800
          );
      };
      if (modern) paintText(draw.sysColor(grey ? 17 : 7), 0);
      else if (grey && !sel) {
        paintText(draw.sysColor(20), 1);
        paintText(draw.sysColor(16), 0);
      } else
        paintText(grey ? draw.sysColor(16) : draw.sysColor(sel ? 14 : 7), 0);
      const glyphColor = modern
        ? draw.sysColor(grey ? 17 : 7)
        : draw.sysColor(sel ? 14 : grey ? 16 : 7);
      if (it.state & MF.checked && modern) {
        const gb = { l: rc.l + 3, t: rc.t + ((rc.b - rc.t - 13) >> 1) };
        gb.r = gb.l + 13;
        gb.b = gb.t + 13;
        if (it.type & 0x200)
          modern.roundRect(
            dc,
            { l: gb.l + 4, t: gb.t + 4, r: gb.r - 4, b: gb.b - 4 },
            2.5,
            glyphColor
          );
        else modern.tick(dc, gb, glyphColor);
      } else if (it.state & MF.checked)
        draw.glyph(
          dc,
          it.type & 0x200 ? 'bullet' : 'check',
          { l: rc.l, t: rc.t, r: rc.l + 19, b: rc.b },
          glyphColor
        );
      if (it.sub && modern)
        modern.arrowGlyph(
          dc,
          { l: rc.r - 16, t: rc.t, r: rc.r, b: rc.b },
          'right',
          glyphColor,
          3
        );
      else if (it.sub)
        draw.glyph(
          dc,
          'right',
          { l: rc.r - 16, t: rc.t, r: rc.r, b: rc.b },
          glyphColor
        );
    }
  }

  /** @private Window procedure of popup menu windows. Yields. */
  *popupProc(w, msg, wp, lp) {
    switch (msg) {
      case WM.PAINT: {
        const ps = this.host.heap.alloc(64);
        const hdc = yield* this.user.beginPaint(w, ps);
        if (w.ctl) yield* this.paintPopup(w, hdc);
        this.user.endPaint(w, ps);
        this.host.heap.free(ps);
        return 0;
      }
      case WM.ERASEBKGND:
        return 1;
      case WM.MOUSEACTIVATE:
        return 3;
      case WM.NCHITTEST:
        return HT.client;
      default:
        return yield* this.user.defProc(w, msg, wp, lp);
    }
  }

  /**
   * @private Open a popup window for a menu at a screen point. Yields.
   * @param {number} hmenu
   * @param {number} x
   * @param {number} y
   * @param {Win32Window} owner
   * @param {number} [flags] - TPM_*
   * @param {{l: number} | null} [avoid] - open left of this instead of past the screen
   * @param {number} [pos] - position of the item that opens it
   */
  *openPopup(hmenu, x, y, owner, flags = 0, avoid = null, pos = 0) {
    const wm = this.wm;
    const mn = this.menu(hmenu);
    if (!mn) return null;
    if (owner && !(flags & 0x80))
      yield* wm.send(
        owner,
        WM.INITMENUPOPUP,
        hmenu,
        (pos & 0xffff) | (owner.sysMenu === hmenu ? 0x10000 : 0)
      );
    // once the program has set the menu up, the page may add items of its own
    if (owner && this.host.onMenuOpen) this.host.onMenuOpen(owner);
    const lay = yield* this.measure(mn, owner);
    let px = x;
    let py = y;
    if (flags & 8) px -= lay.width;
    else if (flags & 4) px -= lay.width >> 1;
    if (flags & 0x20) py -= lay.height;
    else if (flags & 0x10) py -= lay.height >> 1;
    if (px + lay.width > wm.screen.w)
      px = avoid ? avoid.l - lay.width : wm.screen.w - lay.width;
    if (py + lay.height > wm.screen.h)
      py = avoid
        ? Math.max(0, wm.screen.h - lay.height)
        : Math.max(0, y - lay.height);
    px = Math.max(0, px);
    py = Math.max(0, py);
    const w = yield* wm.create({
      ex: WS_EX.topmost | WS_EX.toolWindow,
      cls: '#32768',
      name: '',
      style: WS.popup,
      x: px,
      y: py,
      w: lay.width,
      h: lay.height,
      parent: 0,
      menu: 0,
      inst: 0,
      param: 0,
      namePtr: 0,
      clsPtr: 0,
    });
    w.ctl = { hmenu, layout: lay, sel: -1, owner };
    yield* wm.setPos(
      w,
      -1 >>> 0,
      px,
      py,
      lay.width,
      lay.height,
      SWP.showWindow | SWP.noActivate
    );
    yield* wm.updateNow(w);
    return w;
  }

  /** @private Item row of a popup under a screen point, or -1. */
  rowAt(w, x, y) {
    const o = this.wm.origin(w);
    const px = x - o.x;
    const py = y - o.y;
    if (px < 0 || py < 0 || px >= w.w || py >= w.h) return -1;
    const row = w.ctl.layout.rows.find((r) => py >= r.rc.t && py < r.rc.b);
    return row ? row.index : -1;
  }

  /** @private Select a row in a popup and tell the owner. Yields. */
  *select(pw, index) {
    if (pw.ctl.sel === index) return;
    pw.ctl.sel = index;
    this.wm.invalidate(pw, null, false, false);
    yield* this.wm.updateNow(pw);
    const it = index >= 0 ? this.menu(pw.ctl.hmenu).items[index] : null;
    const owner = pw.ctl.owner;
    if (owner && it)
      yield* this.wm.send(
        owner,
        WM.MENUSELECT,
        ((it.sub ? index : it.id) & 0xffff) |
          (((it.state & 0xff) | (it.sub ? MF.popup : 0) | MF.hilite) << 16),
        pw.ctl.hmenu
      );
  }

  // ---- tracking ----------------------------------------------------------------

  /**
   * The tracking loop shared by menu bars and popup menus. Yields; returns
   * the chosen item ({id, sys}) or null.
   */
  *track(s) {
    const wm = this.wm;
    this.session = s;
    s.popups = [];
    const owner = s.owner;
    yield* wm.send(owner, WM.ENTERMENULOOP, s.bar ? 0 : 1, 0);
    yield* wm.setCapture(owner);
    const closeFrom = function* (level) {
      while (s.popups.length > level) {
        const pw = s.popups.pop();
        yield* wm.destroy(pw);
      }
      yield* wm.updateNow(wm.desktop, true);
    };
    const openBar = function* (index, keyboard) {
      yield* closeFrom(0);
      s.barIndex = index;
      s.open = false;
      const L = this.barLayout(s.barWin, this.user.layout(s.barWin).menu);
      const b = L.find((o) => o.index === index);
      this.repaintBar(s.barWin);
      if (!b) return;
      if (
        s.dropped &&
        b.item.sub &&
        !(b.item.state & (MF.grayed | MF.disabled))
      ) {
        s.open = true;
        this.repaintBar(s.barWin);
        const o = wm.origin(s.barWin);
        const pw = yield* this.openPopup(
          b.item.sub,
          o.x + b.rc.l,
          o.y + b.rc.b + 1,
          owner,
          0,
          null,
          index
        );
        if (pw) {
          s.popups.push(pw);
          if (keyboard) yield* this.select(pw, this.firstSelectable(pw, 0, 1));
        }
      }
      const it = b.item;
      yield* wm.send(
        owner,
        WM.MENUSELECT,
        ((it.sub ? index : it.id) & 0xffff) |
          (((it.state & 0xff) | (it.sub ? MF.popup : 0) | MF.hilite) << 16),
        s.barWin.menu
      );
    }.bind(this);
    const openSub = function* (level, index) {
      const pw = s.popups[level];
      const it = this.menu(pw.ctl.hmenu).items[index];
      yield* closeFrom(level + 1);
      if (!it || !it.sub || it.state & (MF.grayed | MF.disabled)) return null;
      const row = pw.ctl.layout.rows[index];
      const o = wm.origin(pw);
      const sub = yield* this.openPopup(
        it.sub,
        o.x + pw.w - 3,
        o.y + row.rc.t - 3,
        owner,
        0,
        { l: o.x + 3 },
        index
      );
      if (sub) s.popups.push(sub);
      return sub;
    }.bind(this);
    if (s.bar) yield* openBar(s.barIndex, s.keyboard);
    else {
      const pw = yield* this.openPopup(s.hmenu, s.x, s.y, owner, s.flags);
      if (pw) s.popups.push(pw);
    }
    let result = null;
    let pressed = s.pressed;
    yield* this.user.modal(
      function* (msg) {
        if (
          msg.msg === WM.MOUSEMOVE ||
          msg.msg === WM.LBUTTONDOWN ||
          msg.msg === WM.LBUTTONUP ||
          msg.msg === WM.RBUTTONDOWN ||
          msg.msg === WM.RBUTTONUP
        ) {
          const { x, y } = msg.pt;
          for (let lv = s.popups.length - 1; lv >= 0; lv--) {
            const pw = s.popups[lv];
            const row = this.rowAt(pw, x, y);
            const r = wm.windowRect(pw);
            if (!(x >= r.l && x < r.r && y >= r.t && y < r.b)) continue;
            if (msg.msg === WM.MOUSEMOVE) {
              if (
                row >= 0 &&
                this.menu(pw.ctl.hmenu).items[row].type & MF.separator
              )
                return true;
              if (row !== pw.ctl.sel) {
                yield* closeFrom(lv + 1);
                yield* this.select(pw, row);
                if (row >= 0 && this.menu(pw.ctl.hmenu).items[row].sub)
                  yield* openSub(lv, row);
              }
              return true;
            }
            if (msg.msg === WM.LBUTTONDOWN || msg.msg === WM.RBUTTONDOWN) {
              pressed = true;
              return true;
            }
            if (row < 0) return true;
            const it = this.menu(pw.ctl.hmenu).items[row];
            if (it.type & MF.separator || it.state & (MF.grayed | MF.disabled))
              return true;
            if (it.sub) {
              if (s.popups.length <= lv + 1) yield* openSub(lv, row);
              return true;
            }
            if (msg.msg === WM.RBUTTONUP && !(s.flags & 2) && !s.bar)
              return true;
            result = { id: it.id, sys: !!pw.ctl.sys };
            return 'done';
          }
          if (s.bar) {
            const L = this.barLayout(s.barWin, this.user.layout(s.barWin).menu);
            const o = wm.origin(s.barWin);
            const hit = L.find(
              (b) =>
                x >= o.x + b.rc.l &&
                x < o.x + b.rc.r &&
                y >= o.y + b.rc.t &&
                y < o.y + b.rc.b
            );
            if (hit) {
              if (msg.msg === WM.MOUSEMOVE && hit.index !== s.barIndex)
                yield* openBar(hit.index, false);
              else if (
                msg.msg === WM.LBUTTONDOWN &&
                hit.index === s.barIndex &&
                s.popups.length &&
                !s.justOpened
              )
                return 'done';
              else if (msg.msg === WM.LBUTTONDOWN && !s.dropped) {
                s.dropped = true;
                yield* openBar(hit.index, false);
              } else if (
                msg.msg === WM.LBUTTONUP &&
                !hit.item.sub &&
                !(hit.item.state & (MF.grayed | MF.disabled))
              ) {
                result = { id: hit.item.id, sys: false };
                return 'done';
              }
              s.justOpened = false;
              return true;
            }
          }
          if (msg.msg === WM.LBUTTONDOWN || msg.msg === WM.RBUTTONDOWN)
            return 'done';
          if (
            (msg.msg === WM.LBUTTONUP || msg.msg === WM.RBUTTONUP) &&
            pressed &&
            !s.bar
          )
            return 'done';
          return true;
        }
        if (msg.msg === WM.KEYDOWN || msg.msg === WM.SYSKEYDOWN) {
          const vk = msg.wp;
          const lv = s.popups.length - 1;
          const pw = lv >= 0 ? s.popups[lv] : null;
          if (vk === 0x1b) {
            if (lv > 0) {
              yield* closeFrom(lv);
              return true;
            }
            return 'done';
          }
          if (vk === 0x12 || vk === 0x79) return 'done';
          if (pw && (vk === 0x26 || vk === 0x28)) {
            yield* closeFrom(lv + 1);
            yield* this.select(
              pw,
              this.firstSelectable(
                pw,
                pw.ctl.sel + (vk === 0x28 ? 1 : -1),
                vk === 0x28 ? 1 : -1
              )
            );
            return true;
          }
          if (s.bar && !pw && (vk === 0x26 || vk === 0x28)) {
            s.dropped = true;
            yield* openBar(s.barIndex, true);
            return true;
          }
          if (vk === 0x27) {
            if (
              pw &&
              pw.ctl.sel >= 0 &&
              this.menu(pw.ctl.hmenu).items[pw.ctl.sel].sub
            ) {
              const sub = yield* openSub(lv, pw.ctl.sel);
              if (sub) yield* this.select(sub, this.firstSelectable(sub, 0, 1));
            } else if (s.bar) {
              const bar = this.menu(s.barWin.menu).items;
              yield* openBar(this.barStep(bar, s.barIndex, 1), true);
            }
            return true;
          }
          if (vk === 0x25) {
            if (lv > 0) yield* closeFrom(lv);
            else if (s.bar) {
              const bar = this.menu(s.barWin.menu).items;
              yield* openBar(this.barStep(bar, s.barIndex, -1), true);
            }
            return true;
          }
          if (vk === 0x0d) {
            if (pw && pw.ctl.sel >= 0) {
              const it = this.menu(pw.ctl.hmenu).items[pw.ctl.sel];
              if (it.sub) {
                const sub = yield* openSub(lv, pw.ctl.sel);
                if (sub)
                  yield* this.select(sub, this.firstSelectable(sub, 0, 1));
                return true;
              }
              if (!(it.state & (MF.grayed | MF.disabled))) {
                result = { id: it.id, sys: !!pw.ctl.sys };
                return 'done';
              }
            } else if (s.bar && !s.popups.length) {
              s.dropped = true;
              yield* openBar(s.barIndex, true);
            }
            return true;
          }
          return true;
        }
        if (msg.msg === WM.CHAR || msg.msg === WM.SYSCHAR) {
          const ch = String.fromCharCode(msg.wp).toUpperCase();
          const lv = s.popups.length - 1;
          if (lv >= 0) {
            const pw = s.popups[lv];
            const items = this.menu(pw.ctl.hmenu).items;
            const k = items.findIndex((it) => this.mnemonic(it) === ch);
            if (k >= 0) {
              const it = items[k];
              yield* this.select(pw, k);
              if (it.sub) {
                const sub = yield* openSub(lv, k);
                if (sub)
                  yield* this.select(sub, this.firstSelectable(sub, 0, 1));
              } else if (!(it.state & (MF.grayed | MF.disabled))) {
                result = { id: it.id, sys: !!pw.ctl.sys };
                return 'done';
              }
            }
          } else if (s.bar) {
            const items = this.menu(s.barWin.menu).items;
            const k = items.findIndex(
              (it) => !this.barHidden(it) && this.mnemonic(it) === ch
            );
            if (k >= 0) {
              s.dropped = true;
              yield* openBar(k, true);
            }
          }
          return true;
        }
        if (msg.msg === WM.KEYUP || msg.msg === WM.SYSKEYUP) return true;
        return false;
      }.bind(this)
    );
    yield* closeFrom(0);
    this.session = null;
    // letting go of the Alt that left the menu does not come back to it
    wm.altAlone = false;
    if (s.bar) this.repaintBar(s.barWin);
    yield* wm.setCapture(null);
    yield* wm.send(owner, WM.MENUSELECT, 0xffff0000, 0);
    yield* wm.send(owner, WM.EXITMENULOOP, s.bar ? 0 : 1, 0);
    return result;
  }

  /** @private Next selectable row from `start` going `dir`, wrapping. */
  firstSelectable(pw, start, dir) {
    const items = this.menu(pw.ctl.hmenu).items;
    const n = items.length;
    if (!n) return -1;
    let i = ((start % n) + n) % n;
    for (let k = 0; k < n; k++) {
      if (!(items[i].type & MF.separator)) return i;
      i = (((i + dir) % n) + n) % n;
    }
    return -1;
  }

  /** Track a click on a window's menu bar (screen point). Yields. */
  *trackBar(w, x, y) {
    const L = this.barLayout(w, this.user.layout(w).menu);
    const o = this.wm.origin(w);
    const press = this.barButtons(w, this.user.layout(w).menu).find(
      (b) =>
        x >= o.x + b.rc.l &&
        x < o.x + b.rc.r &&
        y >= o.y + b.rc.t &&
        y < o.y + b.rc.b
    );
    if (press) {
      yield* this.wm.send(w.mdiMax, WM.SYSCOMMAND, press.cmd, 0);
      return;
    }
    const hit = L.find(
      (b) =>
        x >= o.x + b.rc.l &&
        x < o.x + b.rc.r &&
        y >= o.y + b.rc.t &&
        y < o.y + b.rc.b
    );
    if (!hit) return;
    yield* this.wm.send(w, WM.INITMENU, w.menu, 0);
    const r = yield* this.track({
      bar: true,
      barWin: w,
      barIndex: hit.index,
      owner: w,
      flags: 0,
      justOpened: true,
      dropped: true,
      pressed: true,
    });
    // the page takes the commands of items it added
    if (
      r &&
      !r.sys &&
      this.host.onMenuCommand &&
      this.host.onMenuCommand(w, r.id)
    )
      return;
    if (r)
      this.wm.post(
        w.hwnd,
        r.sys ? WM.SYSCOMMAND : WM.COMMAND,
        r.id & 0xffff,
        0
      );
  }

  /** Keyboard access to the menu bar (Alt, F10 or Alt+letter). Yields. */
  *keyMenu(w, ch) {
    const top = this.wm.topLevel(w);
    if (!top.menu) return;
    const items = this.menu(top.menu).items;
    // without a letter the first item is only highlighted
    let index = items.length ? this.barStep(items, -1, 1) : 0;
    if (ch) {
      index = items.findIndex(
        (it) =>
          !this.barHidden(it) &&
          this.mnemonic(it) === String.fromCharCode(ch).toUpperCase()
      );
      if (index < 0) {
        if (this.wm.onBeep) this.wm.onBeep();
        return;
      }
    }
    yield* this.wm.send(top, WM.INITMENU, top.menu, 0);
    const r = yield* this.track({
      bar: true,
      barWin: top,
      barIndex: index,
      owner: top,
      flags: 0,
      keyboard: true,
      dropped: !!ch,
      pressed: false,
    });
    if (
      r &&
      !r.sys &&
      this.host.onMenuCommand &&
      this.host.onMenuCommand(top, r.id)
    )
      return;
    if (r)
      this.wm.post(
        top.hwnd,
        r.sys ? WM.SYSCOMMAND : WM.COMMAND,
        r.id & 0xffff,
        0
      );
  }

  /** TrackPopupMenu. Yields; returns the chosen command (with TPM_RETURNCMD) or 1/0. */
  *trackPopup(hmenu, flags, x, y, owner) {
    if (!owner) return 0;
    yield* this.wm.send(owner, WM.INITMENU, hmenu, 0);
    const r = yield* this.track({
      bar: false,
      hmenu,
      x,
      y,
      owner,
      flags,
      pressed: !!(this.wm.keys[1] & 0x80 || this.wm.keys[2] & 0x80),
    });
    if (flags & 0x100) return r ? r.id : 0;
    if (r && !(flags & 0x80))
      this.wm.post(owner.hwnd, WM.COMMAND, r.id & 0xffff, 0);
    return r ? 1 : 0;
  }
}

/**
 * Install the menu stand-ins.
 * @param {Win32Host} host
 */
function win32MenuApis(host) {
  const menus = host.menus;
  const wm = host.wm;
  const m = host.mem;
  const readMii = (p) => {
    const size = m.r32(p);
    return {
      mask: m.r32(p + 4),
      type: m.r32(p + 8),
      state: m.r32(p + 12),
      id: m.r32(p + 16),
      sub: m.r32(p + 20) >>> 0,
      checked: m.r32(p + 24) >>> 0,
      unchecked: m.r32(p + 28) >>> 0,
      data: m.r32(p + 32) >>> 0,
      typeData: m.r32(p + 36) >>> 0,
      cch: m.r32(p + 40),
      bmp: size >= 48 ? m.r32(p + 44) >>> 0 : 0,
    };
  };
  const applyMii = (it, mi) => {
    if (mi.mask & 0x10) {
      it.type = mi.type;
      if (!(mi.type & (MF.separator | MF.bitmap | MF.ownerDraw)))
        it.text = mi.typeData ? host.str(mi.typeData) : '';
      else if (mi.type & MF.ownerDraw && !it.data) it.data = mi.typeData;
    }
    if (mi.mask & 0x100) it.type = (it.type & ~0x7fff) | mi.type;
    if (mi.mask & 0x40) it.text = mi.typeData ? host.str(mi.typeData) : '';
    if (mi.mask & 1) it.state = mi.state;
    if (mi.mask & 2) it.id = mi.id;
    if (mi.mask & 4) it.sub = mi.sub;
    if (mi.mask & 8) {
      it.bmpChecked = mi.checked;
      it.bmpUnchecked = mi.unchecked;
    }
    if (mi.mask & 0x20) it.data = mi.data;
    if (mi.mask & 0x80) it.bmp = mi.bmp;
  };
  const insertAt = (mn, pos, it) => {
    if (pos < 0 || pos >= mn.items.length) mn.items.push(it);
    else mn.items.splice(pos, 0, it);
  };
  const destroyMenu = (h) => {
    const mn = menus.menu(h);
    if (!mn) return 0;
    for (const it of mn.items) if (it.sub) destroyMenu(it.sub);
    host.closeHandle(h);
    return 1;
  };
  const changed = (h) => {
    for (const w of wm.windows.values())
      if (w.menu === h && !(w.style & WS.child))
        host.user.ncPaint(w, wm.active === w);
  };

  host.define('user32.dll', {
    CreateMenu: [0, () => menus.newMenu(false)],
    CreatePopupMenu: [0, () => menus.newMenu(true)],
    DestroyMenu: [1, (h) => destroyMenu(h)],
    InsertMenuA: [
      5,
      function (h, pos, flags, idOrSub, p) {
        const mn = menus.menu(h);
        if (!mn) return 0;
        const it = {
          type:
            flags &
            (MF.separator |
              MF.bitmap |
              MF.ownerDraw |
              MF.menuBreak |
              MF.menuBarBreak |
              MF.rightJustify |
              0x200),
          state: flags & (MF.grayed | MF.disabled | MF.checked | MF.default),
          id: flags & MF.popup ? 0 : idOrSub,
          sub: flags & MF.popup ? idOrSub : 0,
          text: '',
          data: 0,
        };
        if (!(flags & (MF.separator | MF.bitmap | MF.ownerDraw)))
          it.text = p ? this.str(p) : '';
        else if (flags & MF.ownerDraw) it.data = p;
        const f = flags & MF.byPosition ? null : menus.find(h, pos, false);
        if (f) insertAt(f.menu, f.index, it);
        else insertAt(mn, flags & MF.byPosition ? pos : -1, it);
        changed(h);
        return 1;
      },
    ],
    InsertMenuItemA: [
      4,
      function (h, item, byPos, p) {
        const mn = menus.menu(h);
        if (!mn) return 0;
        const it = { type: 0, state: 0, id: 0, sub: 0, text: '', data: 0 };
        applyMii(it, readMii(p));
        const f = byPos ? null : menus.find(h, item, false);
        if (f) insertAt(f.menu, f.index, it);
        else insertAt(mn, byPos ? item : -1, it);
        changed(h);
        return 1;
      },
    ],
    SetMenuItemInfoA: [
      4,
      function (h, item, byPos, p) {
        const f = menus.find(h, item, !!byPos);
        if (!f) return 0;
        applyMii(f.item, readMii(p));
        changed(h);
        return 1;
      },
    ],
    GetMenuItemInfoA: [
      4,
      function (h, item, byPos, p) {
        const f = menus.find(h, item, !!byPos);
        if (!f) return 0;
        const it = f.item;
        const mask = m.r32(p + 4);
        if (mask & (0x10 | 0x100)) m.w32(p + 8, it.type);
        if (mask & 1) m.w32(p + 12, it.state);
        if (mask & 2) m.w32(p + 16, it.id);
        if (mask & 4) m.w32(p + 20, it.sub);
        if (mask & 0x20) m.w32(p + 32, it.data);
        if (
          mask & (0x10 | 0x40) &&
          !(it.type & (MF.separator | MF.bitmap | MF.ownerDraw))
        ) {
          const buf = m.r32(p + 36) >>> 0;
          const cch = m.r32(p + 40);
          if (buf && cch) this.putStr(buf, it.text, cch);
          m.w32(p + 40, it.text.length);
        }
        return 1;
      },
    ],
    DeleteMenu: [
      3,
      (h, pos, flags) => {
        const f = menus.find(h, pos, !!(flags & MF.byPosition));
        if (!f) return 0;
        f.menu.items.splice(f.index, 1);
        if (f.item.sub) destroyMenu(f.item.sub);
        changed(h);
        return 1;
      },
    ],
    RemoveMenu: [
      3,
      (h, pos, flags) => {
        const f = menus.find(h, pos, !!(flags & MF.byPosition));
        if (!f) return 0;
        f.menu.items.splice(f.index, 1);
        changed(h);
        return 1;
      },
    ],
    GetMenuItemCount: [
      1,
      (h) => {
        const mn = menus.menu(h);
        return mn ? mn.items.length : -1;
      },
    ],
    GetMenuItemID: [
      2,
      (h, pos) => {
        const mn = menus.menu(h);
        const it = mn && mn.items[pos];
        return !it ? -1 : it.sub ? -1 : it.id;
      },
    ],
    GetMenuState: [
      3,
      (h, id, flags) => {
        const f = menus.find(h, id, !!(flags & MF.byPosition));
        if (!f) return -1;
        const it = f.item;
        if (it.sub) {
          const sub = menus.menu(it.sub);
          return (
            ((sub ? sub.items.length : 0) << 8) |
            MF.popup |
            (it.state & 0xff) |
            (it.type & 0xff)
          );
        }
        return it.state | (it.type & ~MF.ownerDraw & 0xffff);
      },
    ],
    GetMenuStringA: [
      5,
      function (h, id, buf, n, flags) {
        const f = menus.find(h, id, !!(flags & MF.byPosition));
        if (!f) return 0;
        if (!buf || !n) return f.item.text.length;
        return this.putStr(buf, f.item.text, n);
      },
    ],
    GetSubMenu: [
      2,
      (h, pos) => {
        const mn = menus.menu(h);
        const it = mn && mn.items[pos];
        return it && it.sub ? it.sub : 0;
      },
    ],
    EnableMenuItem: [
      3,
      (h, id, flags) => {
        const f = menus.find(h, id, !!(flags & MF.byPosition));
        if (!f) return -1;
        const old = f.item.state & 3;
        f.item.state = (f.item.state & ~3) | (flags & 3);
        changed(h);
        return old;
      },
    ],
    CheckMenuItem: [
      3,
      (h, id, flags) => {
        const f = menus.find(h, id, !!(flags & MF.byPosition));
        if (!f) return -1;
        const old = f.item.state & MF.checked;
        f.item.state = (f.item.state & ~MF.checked) | (flags & MF.checked);
        return old;
      },
    ],
    GetMenu: [
      1,
      (h) => {
        const w = wm.win(h);
        return w && !(w.style & WS.child) ? w.menu : 0;
      },
    ],
    SetMenu: [
      2,
      function* (h, hm) {
        const w = wm.win(h);
        if (!w || w.style & WS.child) return 0;
        w.menu = hm;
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
    DrawMenuBar: [
      1,
      (h) => {
        const w = wm.win(h);
        if (w) host.user.ncPaint(w, wm.active === w);
        return 1;
      },
    ],
    GetSystemMenu: [
      2,
      (h, revert) => {
        const w = wm.win(h);
        if (!w) return 0;
        if (revert) return 0;
        if (!w.sysMenu) {
          w.sysMenu = menus.newMenu(true);
          const mn = menus.menu(w.sysMenu);
          const add = (text, id, state = 0) =>
            mn.items.push({
              type: id ? 0 : MF.separator,
              state,
              id,
              sub: 0,
              text,
              data: 0,
            });
          add('&Restore', SC.restore, MF.grayed);
          add('&Move', SC.move);
          add('&Size', SC.size, w.style & WS.thickFrame ? 0 : MF.grayed);
          add(
            'Mi&nimize',
            SC.minimize,
            w.style & WS.minimizeBox ? 0 : MF.grayed
          );
          add(
            'Ma&ximize',
            SC.maximize,
            w.style & WS.maximizeBox ? 0 : MF.grayed
          );
          add('', 0);
          add('&Close\tAlt+F4', SC.close);
        }
        return w.sysMenu;
      },
    ],
    TrackPopupMenu: [
      7,
      function* (h, flags, x, y, res, hwnd) {
        return yield* menus.trackPopup(h, flags, x | 0, y | 0, wm.win(hwnd));
      },
    ],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32Menus, win32MenuApis, MF };
