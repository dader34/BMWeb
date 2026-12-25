/**
 * @file Windows' MDICLIENT class and the default procedures that go with
 * it: a frame window's workspace holding child windows, one of them active.
 *
 * - Children are ordinary child windows with a caption; the client keeps
 *   which one is active and tells them with WM_MDIACTIVATE.
 * - A maximised child fills the workspace with its frame out of sight.
 */

/** MDI messages. */
const WM_MDI = {
  CREATE: 0x220,
  DESTROY: 0x221,
  ACTIVATE: 0x222,
  RESTORE: 0x223,
  NEXT: 0x224,
  MAXIMIZE: 0x225,
  TILE: 0x226,
  CASCADE: 0x227,
  ICONARRANGE: 0x228,
  GETACTIVE: 0x229,
  SETMENU: 0x230,
  REFRESHMENU: 0x234,
};
/** Extended style of an MDI child. */
const WS_EX_MDICHILD = 0x40;
const WM_CHILDACTIVATE = 0x22;
/** Workspace style: children may have any window style. */
const MDIS_ALLCHILDSTYLES = 1;

/**
 * Install the class and the calls.
 * @param {Win32Host} host
 */
function win32Mdi(host) {
  const wm = host.wm;
  const user = host.user;
  const m = host.mem;
  const kit = new Win32ControlKit(host);
  const isClient = (w) => !!w && w.cls.name.toLowerCase() === 'mdiclient';
  const state = (w) =>
    w.ctl || (w.ctl = { first: 0, windowMenu: 0, active: null, count: 0 });
  const kids = (cw) =>
    cw.children.filter((c) => c.ex & WS_EX_MDICHILD && !c.destroyed);
  const shown = (c) => !!(c.style & WS.visible);
  const size = (w) => ({ w: w.cl.r - w.cl.l, h: w.cl.b - w.cl.t });

  /** Make a child the active one. Yields. */
  const activate = function* (cw, child) {
    const st = state(cw);
    const old = st.active && !st.active.destroyed ? st.active : null;
    if (old === child) return;
    const wasMax = !!(old && old.style & WS.maximize);
    st.active = child;
    if (old && !old.dying) {
      yield* wm.send(old, WM.NCACTIVATE, 0, 0);
      yield* wm.send(old, WM_MDI.ACTIVATE, old.hwnd, child ? child.hwnd : 0);
      if (wasMax && child) yield* restore(cw, old);
    }
    if (!child || child.destroyed) return;
    wm.zOrder(child, 0);
    wm.invalidate(child, null, true, true);
    child.ncDirty = true;
    if (wasMax) yield* maximize(cw, child);
    yield* wm.send(child, WM.NCACTIVATE, 1, 0);
    yield* wm.send(child, WM_MDI.ACTIVATE, old ? old.hwnd : 0, child.hwnd);
    yield* takeFocus(cw, child);
  };
  /** Give the active child the focus when its frame is the active window. Yields. */
  const takeFocus = function* (cw, child) {
    if (state(cw).active !== child || child.destroyed || !shown(child)) return;
    if (wm.active === wm.topLevel(cw)) yield* wm.setFocus(cw);
  };
  /** The next child after one, for when it goes away. */
  const nextAfter = (cw, gone) =>
    kids(cw).find((c) => c !== gone && shown(c)) || null;

  /** Put a maximised child's title after the frame's own. */
  const retitle = (frame) => {
    const own = frame.mdiTitle ?? frame.text;
    const c = frame.mdiMax && !frame.mdiMax.destroyed ? frame.mdiMax : null;
    frame.mdiTitle = c ? own : undefined;
    frame.text = c && c.text ? `${own} - [${c.text}]` : own;
    frame.ncDirty = true;
    wm.wake();
  };
  /** The frame's menu bar and title carry a maximised child's buttons and title. */
  const barChild = (cw, child) => {
    const frame = cw.parent;
    if (!frame || frame.mdiMax === child) return;
    frame.mdiMax = child;
    retitle(frame);
  };
  /** A child is no longer maximised. */
  const unbar = (cw, child) => {
    if (cw.parent && cw.parent.mdiMax === child) barChild(cw, null);
  };
  const maximize = function* (cw, child) {
    if (!child.restore)
      child.restore = { x: child.x, y: child.y, w: child.w, h: child.h };
    child.style = (child.style & ~WS.minimize) | WS.maximize;
    const s = size(cw);
    const l = child.cl.l;
    const t = child.cl.t;
    const r = child.w - child.cl.r;
    const b = child.h - child.cl.b;
    yield* wm.setPos(
      child,
      0,
      -l,
      -t,
      s.w + l + r,
      s.h + t + b,
      SWP.noZOrder | SWP.noActivate | SWP.frameChanged
    );
    yield* wm.sizeMsg(child, 2);
    barChild(cw, child);
  };
  const restore = function* (cw, child) {
    const r = child.restore;
    child.style &= ~(WS.maximize | WS.minimize);
    unbar(cw, child);
    if (!r) return;
    child.restore = null;
    yield* wm.setPos(
      child,
      0,
      r.x,
      r.y,
      r.w,
      r.h,
      SWP.noZOrder | SWP.noActivate | SWP.frameChanged
    );
    yield* wm.sizeMsg(child, 0);
  };
  /** Minimised children sit as title bars along the bottom of the workspace. */
  const ICON_W = 160;
  const iconSlot = (cw, child, k) => {
    const s = size(cw);
    const h = child.iconH || 24;
    const per = Math.max(1, Math.floor(s.w / ICON_W));
    return {
      x: (k % per) * ICON_W,
      y: s.h - h * (1 + Math.floor(k / per)),
      w: ICON_W,
      h,
    };
  };
  const minimize = function* (cw, child) {
    if (child.style & WS.minimize) return;
    const wasMax = child.style & WS.maximize;
    if (!child.restore)
      child.restore = { x: child.x, y: child.y, w: child.w, h: child.h };
    // title bar and frame, nothing of the inside
    child.iconH = child.cl.t + (child.h - child.cl.b);
    child.style = (child.style & ~WS.maximize) | WS.minimize;
    if (wasMax) unbar(cw, child);
    const taken = kids(cw).filter(
      (c) => c !== child && shown(c) && c.style & WS.minimize
    ).length;
    const r = iconSlot(cw, child, taken);
    yield* wm.setPos(
      child,
      0,
      r.x,
      r.y,
      r.w,
      r.h,
      SWP.noZOrder | SWP.noActivate | SWP.frameChanged
    );
    yield* wm.sizeMsg(child, 1);
    const st = state(cw);
    if (st.active === child) {
      const next = kids(cw).find(
        (c) => c !== child && shown(c) && !(c.style & WS.minimize)
      );
      if (next) yield* activate(cw, next);
    }
  };
  const arrangeIcons = function* (cw) {
    let k = 0;
    for (const c of kids(cw).filter(shown)) {
      if (!(c.style & WS.minimize)) continue;
      const r = iconSlot(cw, c, k++);
      yield* wm.setPos(c, 0, r.x, r.y, r.w, r.h, SWP.noZOrder | SWP.noActivate);
    }
  };
  // a document window's title bar stays where it can be reached: inside the
  // workspace, or over what the workspace reaches (cw.reach)
  const setPos = wm.setPos.bind(wm);
  wm.setPos = function* (w, after, x, y, cx, cy, flags) {
    if (
      w.ex & WS_EX_MDICHILD &&
      !(w.style & (WS.maximize | WS.minimize)) &&
      !(flags & SWP.noMove)
    ) {
      const cw = w.parent;
      const up = cw.reach ? wm.showRect(cw).t - wm.clientRect(cw).t : 0;
      x = Math.max(x, 0);
      y = Math.max(y, up);
    }
    return yield* setPos(w, after, x, y, cx, cy, flags);
  };
  wm.showChild = function* (w, cmd) {
    const cw = w.parent;
    if (!cw || !cw.ctl || !(w.ex & WS_EX_MDICHILD)) return false;
    if (!shown(w)) {
      if (!cmd) return false;
      const small = [2, 6, 7, 11].includes(cmd);
      const plain = [1, 9, 10].includes(cmd);
      // it takes its place first, so that it is not seen elsewhere
      const st = state(cw);
      const max = !!(st.active && st.active.style & WS.maximize);
      if (small) yield* minimize(cw, w);
      else if (cmd === 3) yield* maximize(cw, w);
      else if (plain && w.style & (WS.minimize | WS.maximize) && !max)
        yield* restore(cw, w);
      yield* wm.send(w, WM.SHOWWINDOW, 1, 0);
      const still = SWP.noSize | SWP.noMove | SWP.noZOrder | SWP.noActivate;
      if (!w.destroyed) yield* wm.setPos(w, 0, 0, 0, 0, 0, still | 0x40);
      if (w.destroyed) return true;
      if (!small && cmd !== 4 && cmd !== 8) yield* activate(cw, w);
      yield* takeFocus(cw, w);
      return true;
    }
    if (cmd === 2 || cmd === 6 || cmd === 7 || cmd === 11) {
      yield* minimize(cw, w);
      return true;
    }
    if (cmd === 3) {
      if (!(w.style & WS.maximize)) yield* maximize(cw, w);
      return true;
    }
    if (
      (cmd === 1 || cmd === 9 || cmd === 10) &&
      w.style & (WS.minimize | WS.maximize)
    ) {
      yield* restore(cw, w);
      return true;
    }
    return false;
  };
  /** Where a new child goes when the program leaves it to Windows. */
  const place = (cw) => {
    const st = state(cw);
    const s = size(cw);
    const k = st.count % 8;
    return {
      x: 22 * k,
      y: 22 * k,
      w: Math.max(120, Math.round(s.w * 0.75)),
      h: Math.max(60, Math.round(s.h * 0.6)),
    };
  };
  const cascade = function* (cw) {
    const s = size(cw);
    let k = 0;
    for (const c of kids(cw).filter(shown).reverse()) {
      if (c.style & (WS.maximize | WS.minimize)) yield* restore(cw, c);
      yield* wm.setPos(
        c,
        0,
        22 * k,
        22 * k,
        Math.max(120, Math.round(s.w * 0.75)),
        Math.max(60, Math.round(s.h * 0.6)),
        SWP.noZOrder | SWP.noActivate
      );
      k = (k + 1) % 8;
    }
  };
  const tile = function* (cw, across) {
    const list = kids(cw).filter(shown);
    if (!list.length) return;
    const s = size(cw);
    let i = 0;
    for (const c of list) {
      if (c.style & (WS.maximize | WS.minimize)) yield* restore(cw, c);
      const n = list.length;
      const x = across ? Math.floor((s.w * i) / n) : 0;
      const y = across ? 0 : Math.floor((s.h * i) / n);
      const w = across ? Math.floor(s.w / n) : s.w;
      const h = across ? s.h : Math.floor(s.h / n);
      yield* wm.setPos(c, 0, x, y, w, h, SWP.noZOrder | SWP.noActivate);
      i++;
    }
  };

  /**
   * Create an MDI child. Yields; returns the window or null.
   * @param {Win32Window} cw - the client
   * @param {object} a - as for `wm.create`, with `param` the caller's value
   */
  const createChild = function* (cw, a) {
    const st = state(cw);
    const def = 0x80000000 | 0;
    const at = place(cw);
    if (a.x === def) {
      a.x = at.x;
      a.y = at.y;
    }
    if (a.w === def) {
      a.w = at.w;
      a.h = at.h;
    }
    // the child's WM_CREATE gets an MDICREATESTRUCT
    const mcs = host.heap.alloc(36);
    [a.clsPtr, a.namePtr, a.inst, a.x, a.y, a.w, a.h, a.style, a.param].forEach(
      (v, i) => m.w32(mcs + 4 * i, v)
    );
    // shown, minimised and maximised in the workspace, not by wm.create
    const later = WS.visible | WS.minimize | WS.maximize;
    const w = yield* wm.create({
      ...a,
      ex: a.ex | WS_EX_MDICHILD,
      style: ((a.style | WS.child | WS.clipSiblings) & ~later) >>> 0,
      parent: cw.hwnd,
      menu: st.first + kids(cw).length,
      param: mcs,
    });
    host.heap.free(mcs);
    if (!w) return null;
    st.count++;
    if (a.style & WS.visible)
      yield* wm.show(
        w,
        a.style & WS.maximize ? 3 : a.style & WS.minimize ? 2 : 5
      );
    else if (a.style & WS.maximize) yield* maximize(cw, w);
    else if (a.style & WS.minimize) yield* minimize(cw, w);
    return w.destroyed ? null : w;
  };
  host.mdiCreateChild = createChild;
  /** The style a new child gets: any, or the usual one with a few choices. */
  const childStyle = (cw, style) => {
    if (cw.style & MDIS_ALLCHILDSTYLES) return style >>> 0;
    const free = WS.minimize | WS.maximize | WS.hscroll | WS.vscroll;
    const usual =
      WS.visible |
      WS.clipChildren |
      WS.caption |
      WS.sysMenu |
      WS.thickFrame |
      WS.minimizeBox |
      WS.maximizeBox;
    return ((style & free) | usual) >>> 0;
  };

  kit.register(
    'MDIClient',
    0,
    function* (w, msg, wp, lp) {
      const st = state(w);
      switch (msg) {
        case WM.CREATE: {
          const ccs = m.r32(lp) >>> 0;
          if (ccs) {
            st.windowMenu = m.r32(ccs) >>> 0;
            st.first = m.r32(ccs + 4) >>> 0;
          }
          return 0;
        }
        case WM_MDI.CREATE: {
          const cls = m.r32(lp) >>> 0;
          const name = m.r32(lp + 4) >>> 0;
          const c = yield* createChild(w, {
            ex: 0,
            cls: cls < 0x10000 ? cls : host.str(cls),
            clsPtr: cls,
            name: name ? host.str(name) : '',
            namePtr: name,
            inst: m.r32(lp + 8) >>> 0,
            x: m.r32(lp + 12),
            y: m.r32(lp + 16),
            w: m.r32(lp + 20),
            h: m.r32(lp + 24),
            style: childStyle(w, m.r32(lp + 28)),
            param: m.r32(lp + 32) >>> 0,
          });
          return c ? c.hwnd : 0;
        }
        case WM.PARENTNOTIFY: {
          const c = wm.win(lp);
          if ((wp & 0xffff) !== WM.DESTROY || !c || !(c.ex & WS_EX_MDICHILD))
            return 0;
          // the ids of the others stay in a row
          kids(w)
            .filter((k) => k !== c)
            .sort((p, q) => p.id - q.id)
            .forEach((k, i) => (k.id = st.first + i));
          if (st.active === c) yield* activate(w, nextAfter(w, c));
          if (st.active === c) st.active = null;
          unbar(w, c);
          return 0;
        }
        case WM_MDI.DESTROY: {
          const c = wm.win(wp);
          if (!c || c.parent !== w) return 0;
          if (st.active === c) yield* activate(w, nextAfter(w, c));
          if (st.active === c) st.active = null;
          yield* wm.destroy(c);
          return 0;
        }
        case WM_MDI.ACTIVATE: {
          const c = wm.win(wp);
          if (c && c.parent === w) yield* activate(w, c);
          return 0;
        }
        case WM_MDI.GETACTIVE: {
          const c = st.active && !st.active.destroyed ? st.active : null;
          if (lp) m.w32(lp, c && c.style & WS.maximize ? 1 : 0);
          return c ? c.hwnd : 0;
        }
        case WM_MDI.NEXT: {
          const list = kids(w).filter(shown);
          const from = wm.win(wp) || st.active;
          const i = list.indexOf(from);
          const to = list.length
            ? list[(i + (lp ? list.length - 1 : 1)) % list.length]
            : null;
          if (to && to !== from) {
            yield* activate(w, to);
            // the one left behind goes to the back
            if (from && !lp) wm.zOrder(from, 1);
          }
          return 0;
        }
        case WM_MDI.MAXIMIZE: {
          const c = wm.win(wp);
          if (c && c.parent === w) {
            if (!shown(c)) yield* wm.show(c, 3);
            yield* activate(w, c);
            yield* maximize(w, c);
          }
          return 0;
        }
        case WM_MDI.RESTORE: {
          const c = wm.win(wp);
          if (c && c.parent === w && !shown(c)) yield* wm.show(c, 9);
          else if (c && c.parent === w) yield* restore(w, c);
          return 0;
        }
        case WM_MDI.CASCADE:
          yield* cascade(w);
          return 1;
        case WM_MDI.TILE:
          yield* tile(w, !!(wp & 1));
          return 1;
        case WM_MDI.ICONARRANGE:
          yield* arrangeIcons(w);
          return 0;
        case WM_MDI.SETMENU: {
          const frame = w.parent;
          const old = frame ? frame.menu : 0;
          if (lp) st.windowMenu = lp;
          if (wp && frame) {
            frame.menu = wp;
            frame.ncDirty = true;
          }
          return old;
        }
        case WM_MDI.REFRESHMENU:
          return w.parent ? w.parent.menu : 0;
        case WM.SETFOCUS: {
          const c = st.active;
          if (c && !c.destroyed && shown(c) && !(c.style & WS.minimize))
            yield* wm.setFocus(c);
          return 0;
        }
        case WM.SIZE: {
          const c = st.active;
          if (c && !c.destroyed && c.style & WS.maximize) yield* maximize(w, c);
          return 0;
        }
        case WM.ERASEBKGND: {
          const dc = host.obj(wp, 'dc');
          const s = size(w);
          if (dc)
            user.draw.fillRect(
              dc,
              { l: 0, t: 0, r: s.w, b: s.h },
              user.sysBrushes[12]
            );
          return 1;
        }
        default:
          return yield* user.defProc(w, msg, wp, lp);
      }
    },
    0
  );

  const W = (h) => wm.win(h);
  const base = host.apis.get('user32.dll!CreateWindowExA').fn;
  host.define('user32.dll', {
    // a window made with the MDI child style goes through the client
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
        const cw = W(parent);
        if (!(ex & WS_EX_MDICHILD) || !isClient(cw))
          return yield* base.call(
            this,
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
          );
        const w = yield* createChild(cw, {
          ex,
          cls: cls < 0x10000 ? cls : this.str(cls),
          clsPtr: cls,
          name: name ? this.str(name) : '',
          namePtr: name,
          style,
          x: x | 0,
          y: y | 0,
          w: cx | 0,
          h: cy | 0,
          inst,
          param,
        });
        return w ? w.hwnd : 0;
      },
    ],
    CreateMDIWindowA: [
      10,
      function* (cls, name, style, x, y, cx, cy, client, inst, param) {
        const cw = W(client);
        if (!isClient(cw)) return 0;
        const w = yield* createChild(cw, {
          ex: 0,
          cls: cls < 0x10000 ? cls : this.str(cls),
          clsPtr: cls,
          name: name ? this.str(name) : '',
          namePtr: name,
          style: childStyle(cw, style),
          x: x | 0,
          y: y | 0,
          w: cx | 0,
          h: cy | 0,
          inst,
          param,
        });
        return w ? w.hwnd : 0;
      },
    ],
    DefFrameProcA: [
      5,
      function* (h, client, msg, wp, lp) {
        const w = W(h);
        const cw = W(client);
        if (!w) return 0;
        if (cw && isClient(cw)) {
          const st = state(cw);
          switch (msg) {
            case WM.COMMAND: {
              const id = wp & 0xffff;
              const c = kids(cw).find((k) => k.id === id);
              if (c && id >= st.first) {
                yield* activate(cw, c);
                return 0;
              }
              break;
            }
            case WM.SIZE:
              yield* wm.setPos(
                cw,
                0,
                0,
                0,
                lp & 0xffff,
                (lp >>> 16) & 0xffff,
                SWP.noZOrder | SWP.noActivate
              );
              return 0;
            case WM.SETFOCUS:
              yield* wm.setFocus(cw);
              return 0;
            case WM.SETTEXT: {
              w.mdiTitle = undefined;
              const r = yield* user.defProc(w, msg, wp, lp);
              if (w.mdiMax) retitle(w);
              return r;
            }
            case WM.NCACTIVATE:
              if (st.active && !st.active.destroyed)
                yield* wm.send(st.active, WM.NCACTIVATE, wp, lp);
              break;
          }
        }
        return yield* user.defProc(w, msg, wp, lp);
      },
    ],
    DefMDIChildProcA: [
      4,
      function* (h, msg, wp, lp) {
        const w = W(h);
        if (!w) return 0;
        const cw = w.parent;
        if (!isClient(cw)) return yield* user.defProc(w, msg, wp, lp);
        const st = state(cw);
        switch (msg) {
          case WM_CHILDACTIVATE:
            yield* activate(cw, w);
            return 0;
          case WM.MOUSEACTIVATE:
            if (st.active !== w) yield* activate(cw, w);
            return 1;
          case WM.SHOWWINDOW:
            if (wp) {
              if (!st.active || st.active.destroyed || !shown(st.active))
                yield* activate(cw, w);
            } else if (st.active === w) {
              yield* activate(cw, nextAfter(cw, w));
              if (st.active === w) st.active = null;
            }
            break;
          case WM.CLOSE:
            yield* wm.send(cw, WM_MDI.DESTROY, h, 0);
            return 0;
          case WM.SETTEXT: {
            const r = yield* user.defProc(w, msg, wp, lp);
            if (cw.parent && cw.parent.mdiMax === w) retitle(cw.parent);
            return r;
          }
          case WM.SETFOCUS:
            if (st.active !== w) yield* activate(cw, w);
            break;
          case WM.SYSCOMMAND: {
            const cmd = wp & 0xfff0;
            if (cmd === 0xf030) {
              yield* wm.send(cw, WM_MDI.MAXIMIZE, h, 0);
              return 0;
            }
            if (cmd === 0xf020 && !(w.style & WS.minimize)) {
              yield* minimize(cw, w);
              return 0;
            }
            if ((cmd === 0xf120 || cmd === 0xf020) && w.style & WS.minimize) {
              yield* restore(cw, w);
              yield* activate(cw, w);
              return 0;
            }
            if (cmd === 0xf120 && w.style & WS.maximize) {
              yield* wm.send(cw, WM_MDI.RESTORE, h, 0);
              return 0;
            }
            if (cmd === 0xf040) {
              yield* wm.send(cw, WM_MDI.NEXT, h, 0);
              return 0;
            }
            break;
          }
        }
        return yield* user.defProc(w, msg, wp, lp);
      },
    ],
    TranslateMDISysAccel: [2, () => 0],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32Mdi, WM_MDI, WS_EX_MDICHILD };
