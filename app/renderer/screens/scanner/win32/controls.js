/**
 * @file Windows' built-in control classes BUTTON, STATIC and SCROLLBAR, and
 * the helpers every built-in control shares (painting into the DC a caller
 * passes in wParam, parent notifications, colours from WM_CTLCOLOR*).
 */

const BS = {
  push: 0,
  defPush: 1,
  check: 2,
  autoCheck: 3,
  radio: 4,
  state3: 5,
  auto3: 6,
  group: 7,
  autoRadio: 9,
  ownerDraw: 0xb,
  typeMask: 0xf,
  leftText: 0x20,
  left: 0x100,
  right: 0x200,
  center: 0x300,
  top: 0x400,
  bottom: 0x800,
  vcenter: 0xc00,
  pushLike: 0x1000,
  multiLine: 0x2000,
  notify: 0x4000,
  flat: 0x8000,
};
const BST = { checked: 1, indeterminate: 2, pushed: 4, focus: 8 };

/** Helpers shared by the built-in controls. */
class Win32ControlKit {
  /**
   * @param {Win32Host} host
   */
  constructor(host) {
    this.host = host;
    this.wm = host.wm;
    this.user = host.user;
    this.draw = host.user.draw;
    this.gdi = host.gdi;
  }

  /** Register a built-in class whose procedure is a JavaScript generator. */
  register(name, style, proc, extra = 0) {
    const host = this.host;
    const key = `#${name}Proc`;
    host.define('user32.dll', {
      [key]: [
        4,
        function* (h, msg, wp, lp) {
          const w = host.wm.win(h);
          if (!w) return 0;
          return yield* proc(w, msg, wp, lp);
        },
      ],
    });
    this.wm.registerClass({
      name,
      style,
      wndProc: host.procAddress('user32.dll', key),
      clsExtra: 0,
      wndExtra: extra,
      background: 0,
      cursor: host.cursors ? host.cursors.system(32512) : 0,
      builtin: true,
    });
  }

  /** The control's font, or the default GUI font. */
  font(w) {
    return w.font || this.gdi.stock[17];
  }

  /** Send WM_COMMAND with a notification code to the parent. Yields. */
  *notify(w, code) {
    const p = w.parent;
    if (!p || p === this.wm.desktop) return 0;
    return yield* this.wm.send(
      p,
      WM.COMMAND,
      ((code & 0xffff) << 16) | (w.id & 0xffff),
      w.hwnd
    );
  }

  /** Ask the parent for colours (WM_CTLCOLOR*); returns the brush. Yields. */
  *colors(w, hdc, msg) {
    const p = w.parent && w.parent !== this.wm.desktop ? w.parent : w;
    const br = yield* this.wm.send(p, msg, hdc, w.hwnd);
    return (
      br ||
      this.user.sysBrushes[
        msg === WM.CTLCOLOREDIT || msg === WM.CTLCOLORLISTBOX ? 5 : 15
      ]
    );
  }

  /** Run a painter on WM_PAINT, into the DC in wParam when one is given. Yields. */
  *paint(w, wp, painter) {
    if (wp) {
      const dc = this.host.obj(wp, 'dc');
      if (dc) yield* painter(wp, dc);
      return 0;
    }
    const ps = this.host.heap.alloc(64);
    const hdc = yield* this.user.beginPaint(w, ps);
    yield* painter(hdc, this.host.obj(hdc, 'dc'));
    this.user.endPaint(w, ps);
    this.host.heap.free(ps);
    return 0;
  }

  /** Repaint a control now. Yields. */
  *repaint(w) {
    if (w.destroyed || !this.wm.visible(w)) return;
    this.wm.invalidate(w, null, true, false);
    yield* this.wm.updateNow(w, false);
    this.wm.present();
  }

  /** Client size of a window. */
  size(w) {
    return { w: w.cl.r - w.cl.l, h: w.cl.b - w.cl.t };
  }

  /** Text with a grey embossed look for disabled controls. */
  text(dc, str, rc, fmt, disabled) {
    if (!disabled) return this.draw.text(dc, str, rc, fmt);
    if (this.host.modern) {
      const old = dc.textColor;
      dc.textColor = this.draw.sysColor(17);
      const r = this.draw.text(dc, str, rc, fmt);
      dc.textColor = old;
      return r;
    }
    const old = dc.textColor;
    dc.textColor = this.draw.sysColor(20);
    this.draw.text(
      dc,
      str,
      { l: rc.l + 1, t: rc.t + 1, r: rc.r + 1, b: rc.b + 1 },
      fmt
    );
    dc.textColor = this.draw.sysColor(16);
    const r = this.draw.text(dc, str, rc, fmt);
    dc.textColor = old;
    return r;
  }

  /** Whether keyboard focus cues are shown (after the keyboard was used). */
  cues() {
    return !!this.wm.focusCues;
  }

  /** The point in lParam as signed client coordinates. */
  point(lp) {
    return { x: (lp << 16) >> 16, y: lp >> 16 };
  }

  /** Default handling for messages controls pass on. Yields. */
  *def(w, msg, wp, lp) {
    return yield* this.user.defProc(w, msg, wp, lp);
  }

  /** Write a DRAWITEMSTRUCT and send WM_DRAWITEM to the parent. Yields. */
  *drawItem(w, type, item, action, state, hdc, rc, data) {
    const m = this.host.mem;
    const p = this.host.heap.alloc(48);
    [
      type,
      w.id,
      item,
      action,
      state,
      w.hwnd,
      hdc,
      rc.l,
      rc.t,
      rc.r,
      rc.b,
      data,
    ].forEach((v, i) => m.w32(p + 4 * i, v));
    const r = yield* this.wm.send(w.parent, WM.DRAWITEM, w.id, p);
    this.host.heap.free(p);
    return r;
  }
}

/**
 * The BUTTON class: push buttons, check boxes, radio buttons, group boxes and
 * owner-drawn buttons.
 * @param {Win32ControlKit} kit
 */
function win32ButtonClass(kit) {
  const { wm, draw } = kit;
  const type = (w) => w.style & BS.typeMask;
  const isCheck = (t) =>
    t === BS.check || t === BS.autoCheck || t === BS.state3 || t === BS.auto3;
  const isRadio = (t) => t === BS.radio || t === BS.autoRadio;
  const state = (w) => {
    if (!w.btn) w.btn = { state: 0, image: 0, imageType: 0 };
    return w.btn;
  };

  const textFormat = (w, t) => {
    let fmt = 0;
    const st = w.style;
    const h = st & BS.center;
    if (t === BS.push || t === BS.defPush || st & BS.pushLike)
      fmt |= h === BS.left ? 0 : h === BS.right ? 2 : 1;
    else fmt |= h === BS.center ? 1 : h === BS.right ? 2 : 0;
    if (st & BS.multiLine) fmt |= 0x10;
    else fmt |= 0x20;
    return fmt;
  };

  /** Place text vertically in a rectangle; returns the text rectangle. */
  const placeText = (dc, w, str, rc, fmt) => {
    const calc = draw.text(
      dc,
      str,
      { ...rc },
      fmt | 0x400 | (fmt & 0x10 ? 0 : 0x20)
    );
    const th = calc.rect.b - calc.rect.t;
    const v = w.style & BS.vcenter;
    let top = rc.t + ((rc.b - rc.t - th) >> 1);
    if (v === BS.top) top = rc.t;
    else if (v === BS.bottom) top = rc.b - th;
    const tw = calc.rect.r - calc.rect.l;
    let left = rc.l;
    if (fmt & 1) left = rc.l + ((rc.r - rc.l - tw) >> 1);
    else if (fmt & 2) left = rc.r - tw;
    return { l: left, t: top, r: left + tw, b: top + th };
  };

  const paint = function* (w, hdc, dc) {
    const t = type(w);
    const s = state(w);
    const { w: cw, h: ch } = kit.size(w);
    const rc = { l: 0, t: 0, r: cw, b: ch };
    const disabled = !!(w.style & WS.disabled);
    const focused = wm.focus === w;
    dc.font = kit.font(w);
    if (t === BS.ownerDraw) {
      const ods =
        (s.state & BST.pushed ? 1 : 0) |
        (disabled ? 4 : 0) |
        (focused ? 0x10 : 0);
      // like Windows, a change of pressed or focus state is drawn as that
      // change (ODA_SELECT, ODA_FOCUS): some programs act on it
      const was = s.drawn;
      const action = !was
        ? 1
        : was.ods !== (ods & 1)
          ? 2
          : was.focus !== (ods & 0x10)
            ? 4
            : 1;
      s.drawn = { ods: ods & 1, focus: ods & 0x10 };
      // a page may put the program's own buttons on the look's button face
      // (host.skinOwnerButtons: {radius}): its fills and lines are then left
      // out, and the whole button is drawn again after a change
      const skin = kit.host.modern && kit.host.skinOwnerButtons;
      const face = () => {
        dc.skin = {
          ink: kit.host.modern.button(dc, rc, {
            pushed: !!(s.state & BST.pushed),
            disabled,
            radius: skin.radius,
          }),
        };
      };
      try {
        if (skin) face();
        yield* kit.drawItem(w, 4, 0, action, ods, hdc, rc, 0);
        if (skin && action !== 1) {
          face();
          yield* kit.drawItem(w, 4, 0, 1, ods, hdc, rc, 0);
        }
      } finally {
        dc.skin = null;
      }
      return;
    }
    const pushLike = t === BS.push || t === BS.defPush || w.style & BS.pushLike;
    const brush = yield* kit.colors(
      w,
      hdc,
      pushLike ? WM.CTLCOLORBTN : WM.CTLCOLORSTATIC
    );
    dc.bkMode = 1;
    const str = w.text;
    if (pushLike && kit.host.modern && !(w.style & BS.flat)) {
      const pushed =
        s.state & BST.pushed ||
        (w.style & BS.pushLike && s.state & BST.checked);
      dc.textColor = kit.host.modern.button(dc, rc, {
        pushed,
        def: t === BS.defPush,
        disabled,
      });
      const inner = { l: 4, t: 2, r: cw - 4, b: ch - 2 };
      if (str) {
        const fmt = textFormat(w, t);
        draw.text(dc, str, placeText(dc, w, str, inner, fmt), fmt & ~3);
      }
      if (focused && kit.cues())
        kit.host.modern.roundFrame(
          dc,
          { l: 1, t: 1, r: cw - 1, b: ch - 1 },
          WIN_MODERN.radius,
          WIN_MODERN.ink
        );
      return;
    }
    if (pushLike) {
      let r = { ...rc };
      if (t === BS.defPush) {
        draw.frameRect(dc, r, kit.gdi.stock[4]);
        r = { l: r.l + 1, t: r.t + 1, r: r.r - 1, b: r.b - 1 };
      }
      const pushed =
        s.state & BST.pushed ||
        (w.style & BS.pushLike && s.state & BST.checked);
      if (w.style & BS.flat) {
        draw.fillColor(dc, r.l, r.t, r.r, r.b, draw.sysColor(15));
        draw.frameRect(dc, r, kit.gdi.stock[pushed ? 2 : 4]);
      } else draw.frameControl(dc, r, 4, 0x10 | (pushed ? 0x200 : 0));
      const fmt = textFormat(w, t);
      const inner = { l: r.l + 4, t: r.t + 2, r: r.r - 4, b: r.b - 2 };
      const off = pushed ? 1 : 0;
      if (s.image && s.imageType === 0) {
        const b = kit.host.obj(s.image, 'bitmap');
        if (b) {
          const bx = inner.l + ((inner.r - inner.l - b.surface.w) >> 1) + off;
          const by = inner.t + ((inner.b - inner.t - b.surface.h) >> 1) + off;
          const mem = kit.gdi.newDC({ type: 'memory' });
          const md = kit.host.obj(mem);
          md.bitmap = s.image;
          kit.gdi.blit(
            dc,
            bx,
            by,
            b.surface.w,
            b.surface.h,
            md,
            0,
            0,
            b.surface.w,
            b.surface.h,
            0xcc0020
          );
          kit.host.closeHandle(mem);
        }
      } else if (str) {
        const tr = placeText(dc, w, str, inner, fmt);
        kit.text(
          dc,
          str,
          { l: tr.l + off, t: tr.t + off, r: tr.r + off, b: tr.b + off },
          fmt & ~3,
          disabled
        );
      }
      if (focused && kit.cues())
        draw.focusRect(dc, { l: r.l + 3, t: r.t + 3, r: r.r - 3, b: r.b - 3 });
      return;
    }
    if (t === BS.group) {
      // a group box draws its frame and caption only; what it encloses shows through
      const tm = kit.host.fonts.metrics(kit.host.obj(dc.font, 'font').lf);
      const frame = { l: 0, t: (tm.height >> 1) - 1, r: cw, b: ch };
      if (kit.host.modern) kit.host.modern.group(dc, frame);
      else draw.edge(dc, frame, 6, 15);
      if (str) {
        const calc = draw.text(
          dc,
          str,
          { l: 0, t: 0, r: cw, b: ch },
          0x20 | 0x400
        );
        const tw = calc.rect.r - calc.rect.l;
        const tr = { l: 8, t: 0, r: Math.min(cw - 2, 8 + tw), b: tm.height };
        draw.fillRect(
          dc,
          { l: tr.l - 1, t: tr.t, r: tr.r + 1, b: tr.b },
          brush
        );
        kit.text(dc, str, tr, 0x20, disabled);
      }
      return;
    }
    // check boxes and radio buttons
    draw.fillRect(dc, rc, brush);
    const tm = kit.host.fonts.metrics(kit.host.obj(dc.font, 'font').lf);
    const boxSize = 13;
    const leftText = !!(w.style & BS.leftText);
    const v = w.style & BS.vcenter;
    let by = (ch - boxSize) >> 1;
    if (v === BS.top) by = Math.max(0, (tm.height - boxSize) >> 1);
    else if (v === BS.bottom) by = ch - boxSize;
    const bx = leftText ? cw - boxSize : 0;
    const box = { l: bx, t: by, r: bx + boxSize, b: by + boxSize };
    const st =
      (isRadio(t) ? 4 : 0) |
      (s.state & BST.checked ? 0x400 : 0) |
      (s.state & BST.indeterminate ? 8 | 0x400 : 0) |
      (s.state & BST.pushed ? 0x200 : 0) |
      (disabled ? 0x100 : 0) |
      (w.style & BS.flat ? 0x4000 : 0);
    draw.frameControl(dc, box, 4, st);
    const textRc = leftText
      ? { l: 0, t: 0, r: cw - boxSize - 4, b: ch }
      : { l: boxSize + 4, t: 0, r: cw, b: ch };
    if (str) {
      const fmt = textFormat(w, t);
      const tr = placeText(dc, w, str, textRc, fmt);
      kit.text(dc, str, tr, fmt & ~3, disabled);
      if (focused && kit.cues())
        draw.focusRect(dc, {
          l: tr.l - 1,
          t: tr.t - 1,
          r: Math.min(tr.r + 1, cw),
          b: Math.min(tr.b + 1, ch),
        });
    }
  };

  /** Click: toggle automatic boxes, check automatic radios, tell the parent. */
  const click = function* (w) {
    const t = type(w);
    const s = state(w);
    // the box sets its new state with a message to itself, which a program
    // that wraps the control sees and may change
    if (t === BS.autoCheck)
      yield* kit.wm.send(w, 0xf1, s.state & BST.checked ? 0 : 1, 0);
    else if (t === BS.auto3)
      yield* kit.wm.send(
        w,
        0xf1,
        (s.state & 3) === 0 ? 1 : (s.state & 3) === 1 ? 2 : 0,
        0
      );
    else if (t === BS.autoRadio) {
      s.state |= BST.checked;
      for (const sib of groupOf(w)) {
        if (sib === w || type(sib) !== BS.autoRadio) continue;
        const ss = state(sib);
        if (ss.state & BST.checked) {
          ss.state &= ~BST.checked;
          yield* kit.repaint(sib);
        }
      }
      if (!(w.style & WS.tabStop)) w.style |= WS.tabStop;
    }
    yield* kit.repaint(w);
    yield* kit.notify(w, 0);
  };

  /** Sibling windows in the same WS_GROUP run as a window. */
  const groupOf = (w) => {
    const sib = w.parent ? [...w.parent.children].reverse() : [w];
    const i = sib.indexOf(w);
    let a = i;
    while (a > 0 && !(sib[a].style & WS.group)) a--;
    let b = i + 1;
    while (b < sib.length && !(sib[b].style & WS.group)) b++;
    return sib.slice(a, b);
  };

  kit.register('Button', 0x4b, function* (w, msg, wp, lp) {
    const t = type(w);
    const s = state(w);
    switch (msg) {
      case WM.CREATE:
        return 0;
      case WM.PAINT:
        return yield* kit.paint(w, wp, (hdc, dc) => paint(w, hdc, dc));
      case WM.PRINTCLIENT:
        return yield* kit.paint(w, wp, (hdc, dc) => paint(w, hdc, dc));
      case WM.ERASEBKGND:
        return 1;
      case WM.ENABLE:
      case WM.SETTEXT: {
        const r = msg === WM.SETTEXT ? yield* kit.def(w, msg, wp, lp) : 0;
        yield* kit.repaint(w);
        return r;
      }
      case WM.SETFONT:
        w.font = wp;
        if (lp) yield* kit.repaint(w);
        return 0;
      case WM.GETDLGCODE:
        if (t === BS.group) return 0x100;
        if (isRadio(t)) return 0x2000 | 0x40;
        if (t === BS.defPush) return 0x2000 | 0x10;
        if (t === BS.push) return 0x2000 | 0x20;
        return 0x2000;
      case WM.NCHITTEST:
        return t === BS.group ? HT.transparent : HT.client;
      case WM.SETFOCUS:
        s.state |= BST.focus;
        yield* kit.repaint(w);
        if (w.style & BS.notify) yield* kit.notify(w, 6);
        return 0;
      case WM.KILLFOCUS:
        s.state &= ~BST.focus;
        if (s.state & BST.pushed) {
          s.state &= ~BST.pushed;
          if (wm.capture === w) yield* wm.setCapture(null);
        }
        yield* kit.repaint(w);
        if (w.style & BS.notify) yield* kit.notify(w, 7);
        return 0;
      case WM.LBUTTONDBLCLK:
        if (isRadio(t) || t === BS.ownerDraw) {
          yield* kit.notify(w, 5);
          return 0;
        }
      // falls through
      case WM.LBUTTONDOWN:
        if (t === BS.group) return 0;
        yield* wm.setCapture(w);
        if (wm.focus !== w) yield* wm.setFocus(w);
        s.state |= BST.pushed;
        s.mouse = true;
        yield* kit.repaint(w);
        return 0;
      case WM.MOUSEMOVE:
        if (wm.capture === w && s.mouse) {
          const p = kit.point(lp);
          const { w: cw, h: ch } = kit.size(w);
          const inside = p.x >= 0 && p.y >= 0 && p.x < cw && p.y < ch;
          if (!!(s.state & BST.pushed) !== inside) {
            s.state = inside ? s.state | BST.pushed : s.state & ~BST.pushed;
            yield* kit.repaint(w);
          }
        }
        return 0;
      case WM.LBUTTONUP: {
        if (!s.mouse) return 0;
        s.mouse = false;
        const was = s.state & BST.pushed;
        s.state &= ~BST.pushed;
        if (wm.capture === w) yield* wm.setCapture(null);
        if (was) yield* click(w);
        else yield* kit.repaint(w);
        return 0;
      }
      case WM.CAPTURECHANGED:
        if (s.mouse && lp !== w.hwnd) {
          s.mouse = false;
          if (s.state & BST.pushed) {
            s.state &= ~BST.pushed;
            yield* kit.repaint(w);
          }
        }
        return 0;
      case WM.KEYDOWN:
        if (wp === 0x20 && !(s.state & BST.pushed)) {
          s.state |= BST.pushed;
          s.key = true;
          yield* kit.repaint(w);
          return 0;
        }
        return yield* kit.def(w, msg, wp, lp);
      case WM.KEYUP:
        if (wp === 0x20 && s.key) {
          s.key = false;
          const was = s.state & BST.pushed;
          s.state &= ~BST.pushed;
          if (was) yield* click(w);
          return 0;
        }
        return yield* kit.def(w, msg, wp, lp);
      case WM.CHAR:
        if (wp === 0x2b || wp === 0x3d) {
          if (
            t === BS.check ||
            t === BS.autoCheck ||
            t === BS.state3 ||
            t === BS.auto3
          ) {
            s.state = (s.state & ~3) | 1;
            yield* kit.repaint(w);
            yield* kit.notify(w, 0);
          }
          return 0;
        }
        if (wp === 0x2d && isCheck(t)) {
          s.state &= ~3;
          yield* kit.repaint(w);
          yield* kit.notify(w, 0);
          return 0;
        }
        return yield* kit.def(w, msg, wp, lp);
      case 0xf0: // BM_GETCHECK
        return s.state & 3;
      case 0xf1: {
        // BM_SETCHECK
        const v = (t === BS.state3 || t === BS.auto3 ? wp : wp ? 1 : 0) & 3;
        if ((s.state & 3) !== v) {
          s.state = (s.state & ~3) | v;
          yield* kit.repaint(w);
        }
        if (isRadio(t)) {
          if (v) w.style |= WS.tabStop;
          else w.style &= ~WS.tabStop;
        }
        return 0;
      }
      case 0xf2: // BM_GETSTATE
        return s.state;
      case 0xf3: {
        // BM_SETSTATE
        const v = wp ? s.state | BST.pushed : s.state & ~BST.pushed;
        if (v !== s.state) {
          s.state = v;
          yield* kit.repaint(w);
        }
        return 0;
      }
      case 0xf4: // BM_SETSTYLE
        w.style = (w.style & ~0xffff) | (wp & 0xffff);
        if (lp & 0xffff) yield* kit.repaint(w);
        return 0;
      case 0xf5: // BM_CLICK
        if (w.style & WS.disabled) return 0;
        yield* click(w);
        return 0;
      case 0xf6: // BM_GETIMAGE
        return s.image;
      case 0xf7: {
        // BM_SETIMAGE
        const old = s.image;
        s.image = lp;
        s.imageType = wp;
        yield* kit.repaint(w);
        return old;
      }
    }
    return yield* kit.def(w, msg, wp, lp);
  });
}

/**
 * The STATIC class: text, frames, rectangles, icons and bitmaps.
 * @param {Win32ControlKit} kit
 */
function win32StaticClass(kit) {
  const { draw, host } = kit;
  const kind = (w) => w.style & 0x1f;
  const paint = function* (w, hdc, dc) {
    const { w: cw, h: ch } = kit.size(w);
    const rc = { l: 0, t: 0, r: cw, b: ch };
    const k = kind(w);
    dc.font = kit.font(w);
    if (k === 0xd) {
      yield* kit.drawItem(
        w,
        5,
        0,
        1,
        w.style & WS.disabled ? 4 : 0,
        hdc,
        rc,
        0
      );
      return;
    }
    const sunken = w.style & 0x1000;
    const rects = { 4: 21, 5: 16, 6: 20, 7: 21, 8: 16, 9: 20 };
    if (rects[k] !== undefined) {
      const c = draw.sysColor(rects[k] === 21 ? 7 : rects[k] === 16 ? 17 : 5);
      if (k <= 6) draw.fillColor(dc, 0, 0, cw, ch, c);
      else {
        draw.fillColor(dc, 0, 0, cw, 1, c);
        draw.fillColor(dc, 0, ch - 1, cw, ch, c);
        draw.fillColor(dc, 0, 0, 1, ch, c);
        draw.fillColor(dc, cw - 1, 0, cw, ch, c);
      }
      return;
    }
    if (k === 0x10 || k === 0x11 || k === 0x12) {
      const flags = k === 0x10 ? 2 | 8 : k === 0x11 ? 1 | 4 : 15;
      draw.edge(dc, rc, 6, flags);
      return;
    }
    const brush = yield* kit.colors(w, hdc, WM.CTLCOLORSTATIC);
    draw.fillRect(dc, rc, brush);
    const st = w.stat || {};
    if (k === 3 || k === 0xe) {
      if (st.image) {
        if (k === 3 && host.icons) {
          const ic = host.obj(st.image, 'icon');
          if (ic) {
            const center = w.style & 0x200;
            const x = center ? (cw - ic.w) >> 1 : 0;
            const y = center ? (ch - ic.h) >> 1 : 0;
            host.icons.draw(dc, st.image, x, y, 0, 0, 3);
          }
        } else if (k === 0xe) {
          const b = host.obj(st.image, 'bitmap');
          if (b) {
            const mem = kit.gdi.newDC({ type: 'memory' });
            host.obj(mem).bitmap = st.image;
            kit.gdi.blit(
              dc,
              0,
              0,
              b.surface.w,
              b.surface.h,
              host.obj(mem),
              0,
              0,
              b.surface.w,
              b.surface.h,
              0xcc0020
            );
            host.closeHandle(mem);
          }
        }
      }
    } else if (w.text) {
      let fmt =
        k === 1
          ? 1 | 0x10
          : k === 2
            ? 2 | 0x10
            : k === 0xb
              ? 0x20
              : k === 0xc
                ? 0x40
                : 0x10 | 0x40;
      if (w.style & 0x80) fmt |= 0x800;
      if (w.style & 0x200) fmt = (fmt & ~0x10) | 0x20 | 4;
      const ell = w.style & 0xc000;
      if (ell === 0x4000) fmt |= 0x8000;
      else if (ell === 0x8000) fmt |= 0x4000;
      else if (ell === 0xc000) fmt |= 0x40000;
      dc.bkMode = 1;
      kit.text(dc, w.text, rc, fmt, !!(w.style & WS.disabled));
    }
    if (sunken) draw.edge(dc, rc, 2, 15);
  };
  kit.register('Static', 0x8b, function* (w, msg, wp, lp) {
    if (!w.stat) w.stat = { image: 0 };
    switch (msg) {
      case WM.PAINT:
      case WM.PRINTCLIENT:
        return yield* kit.paint(w, wp, (hdc, dc) => paint(w, hdc, dc));
      case WM.ERASEBKGND:
        return 1;
      case WM.NCHITTEST:
        return w.style & 0x100 ? HT.client : HT.transparent;
      case WM.GETDLGCODE:
        return 0x100;
      case WM.ENABLE:
        yield* kit.repaint(w);
        return 0;
      case WM.SETTEXT: {
        const r = yield* kit.def(w, msg, wp, lp);
        if (kind(w) === 3 && host.icons && lp)
          w.stat.image = host.icons.fromResource(host.str(lp), false) || 0;
        yield* kit.repaint(w);
        return r;
      }
      case WM.SETFONT:
        w.font = wp;
        if (lp) yield* kit.repaint(w);
        return 0;
      case WM.LBUTTONDOWN:
      case WM.LBUTTONDBLCLK:
        if (w.style & 0x100)
          yield* kit.notify(w, msg === WM.LBUTTONDOWN ? 0 : 1);
        return 0;
      case 0x170: // STM_SETICON
      case 0x172: {
        // STM_SETIMAGE
        const old = w.stat.image;
        w.stat.image = msg === 0x170 ? wp : lp;
        yield* kit.repaint(w);
        return old;
      }
      case 0x171:
      case 0x173:
        return w.stat.image;
    }
    return yield* kit.def(w, msg, wp, lp);
  });
}

/**
 * The SCROLLBAR class (stand-alone scroll bars and size boxes).
 * @param {Win32ControlKit} kit
 */
function win32ScrollBarClass(kit) {
  const { wm, user, draw, host } = kit;
  const ctlOf = (w) => {
    if (!w.ctl) {
      const info = {
        min: 0,
        max: 0,
        page: 0,
        pos: 0,
        track: undefined,
        shown: true,
        disabled: 0,
      };
      w.ctl = {
        scroll: info,
        info,
        vert: !!(w.style & 1),
        notify: w.parent,
        get rc() {
          const s = kit.size(w);
          return { l: 0, t: 0, r: s.w, b: s.h };
        },
        repaint: () => {
          const dc = user.windowDC(w, { client: true });
          paintTo(w, host.obj(dc, 'dc'));
          user.releaseDC(dc);
          wm.present();
        },
      };
    }
    return w.ctl;
  };
  const paintTo = (w, dc) => {
    const c = ctlOf(w);
    const { w: cw, h: ch } = kit.size(w);
    if (w.style & 0x18) {
      draw.fillColor(dc, 0, 0, cw, ch, draw.sysColor(15));
      if (w.style & 0x10)
        draw.frameControl(dc, { l: 0, t: 0, r: cw, b: ch }, 3, 8);
      return;
    }
    user.paintScrollBar(
      dc,
      w,
      c.vert ? 1 : 0,
      { l: 0, t: 0, r: cw, b: ch },
      c.info
    );
  };
  // eslint-disable-next-line require-yield
  const set = function* (w, si, redraw) {
    const info = ctlOf(w).info;
    if (si.mask & 1) {
      info.min = si.min;
      info.max = si.max;
    }
    if (si.mask & 2)
      info.page = Math.max(0, Math.min(si.page, info.max - info.min + 1));
    if (si.mask & 4) info.pos = si.pos;
    const span = info.max - info.min + 1 - Math.max(info.page, 1);
    info.pos = Math.max(
      info.min,
      Math.min(info.pos, info.min + Math.max(span, 0))
    );
    if (redraw) ctlOf(w).repaint();
    return info.pos;
  };
  kit.register('ScrollBar', 0x4b, function* (w, msg, wp, lp) {
    const c = ctlOf(w);
    const info = c.info;
    const m = host.mem;
    switch (msg) {
      case WM.PAINT:
      case WM.PRINTCLIENT:
        // eslint-disable-next-line require-yield
        return yield* kit.paint(w, wp, function* (hdc, dc) {
          paintTo(w, dc);
        });
      case WM.ERASEBKGND:
        return 1;
      case WM.LBUTTONDOWN:
      case WM.LBUTTONDBLCLK: {
        if (w.style & 0x18) return 0;
        if (w.style & WS.tabStop && wm.focus !== w) yield* wm.setFocus(w);
        const o = wm.clientOrigin(w);
        const p = kit.point(lp);
        c.notify = w.parent;
        yield* user.trackScroll(w, 2, p.x + o.x, p.y + o.y, c);
        return 0;
      }
      case WM.KEYDOWN: {
        const codes = {
          0x21: 2,
          0x22: 3,
          0x23: 7,
          0x24: 6,
          0x25: 0,
          0x26: 0,
          0x27: 1,
          0x28: 1,
        };
        const code = codes[wp];
        if (code === undefined) return 0;
        const msgId = c.vert ? WM.VSCROLL : WM.HSCROLL;
        yield* wm.send(w.parent, msgId, code, w.hwnd);
        yield* wm.send(w.parent, msgId, 8, w.hwnd);
        return 0;
      }
      case WM.GETDLGCODE:
        return 1;
      case WM.ENABLE:
        info.disabled = wp ? 0 : 3;
        c.repaint();
        return 0;
      case 0xe0: {
        // SBM_SETPOS
        const old = info.pos;
        yield* set(w, { mask: 4, pos: wp | 0 }, !!lp);
        return old;
      }
      case 0xe1:
        return info.pos;
      case 0xe2:
      case 0xe6: // SBM_SETRANGE(REDRAW)
        yield* set(w, { mask: 1, min: wp | 0, max: lp | 0 }, msg === 0xe6);
        return info.pos;
      case 0xe3:
        if (wp) m.w32(wp, info.min);
        if (lp) m.w32(lp, info.max);
        return 0;
      case 0xe4: // SBM_ENABLE_ARROWS
        info.disabled = wp & 3;
        c.repaint();
        return 1;
      case 0xe9: {
        // SBM_SETSCROLLINFO
        const si = {
          mask: m.r32(lp + 4),
          min: m.r32(lp + 8),
          max: m.r32(lp + 12),
          page: m.r32(lp + 16) >>> 0,
          pos: m.r32(lp + 20),
        };
        return yield* set(w, si, !!wp);
      }
      case 0xea: {
        // SBM_GETSCROLLINFO
        const mask = m.r32(lp + 4);
        if (mask & 1) {
          m.w32(lp + 8, info.min);
          m.w32(lp + 12, info.max);
        }
        if (mask & 2) m.w32(lp + 16, info.page);
        if (mask & 4) m.w32(lp + 20, info.pos);
        if (mask & 0x10) m.w32(lp + 24, info.track ?? info.pos);
        return 1;
      }
    }
    return yield* kit.def(w, msg, wp, lp);
  });
}

/**
 * Install the built-in control classes.
 * @param {Win32Host} host
 */
function win32Controls(host) {
  const kit = (host.controls = new Win32ControlKit(host));
  win32ButtonClass(kit);
  win32StaticClass(kit);
  win32ScrollBarClass(kit);
  if (typeof win32EditClass === 'function') win32EditClass(kit);
  if (typeof win32ListBoxClass === 'function') win32ListBoxClass(kit);
  if (typeof win32ComboBoxClass === 'function') win32ComboBoxClass(kit);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32ControlKit, win32Controls, BS, BST };
