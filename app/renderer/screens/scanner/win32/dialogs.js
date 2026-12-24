/**
 * @file The dialog class (#32770) with the dialog manager's keyboard
 * handling, and MessageBoxA built from it the way Windows lays one out.
 */

const MB_BUTTONS = [
  [[1, 'OK']],
  [
    [1, 'OK'],
    [2, 'Cancel'],
  ],
  [
    [3, '&Abort'],
    [4, '&Retry'],
    [5, '&Ignore'],
  ],
  [
    [6, '&Yes'],
    [7, '&No'],
    [2, 'Cancel'],
  ],
  [
    [6, '&Yes'],
    [7, '&No'],
  ],
  [
    [4, '&Retry'],
    [2, 'Cancel'],
  ],
];

/** Stock icon (IDI_*) for MB_ICON* bits. */
const MB_ICONS = { 0x10: 32513, 0x20: 32514, 0x30: 32515, 0x40: 32516 };

/**
 * Install the dialog class and MessageBoxA.
 * @param {Win32Host} host
 */
function win32Dialogs(host) {
  const wm = host.wm;
  const user = host.user;

  host.define('user32.dll', {
    '#DialogProc': [
      4,
      function* (h, msg, wp, lp) {
        const w = wm.win(h);
        if (!w) return 0;
        const dlg = w.dlg || {};
        switch (msg) {
          case WM.ERASEBKGND: {
            const dc = host.obj(wp, 'dc');
            if (dc)
              user.draw.fillColor(
                dc,
                0,
                0,
                w.cl.r - w.cl.l,
                w.cl.b - w.cl.t,
                WIN_SYSCOLORS[15]
              );
            return 1;
          }
          case WM.COMMAND:
            if (dlg.onCommand) yield* dlg.onCommand(wp & 0xffff, wp >>> 16, lp);
            return 0;
          case WM.CLOSE:
            if (dlg.onCommand) yield* dlg.onCommand(2, 0, 0);
            return 0;
          case WM.CTLCOLORSTATIC: {
            // a read-only text box in the window colour, as a text viewer has it
            const dc = host.obj(wp, 'dc');
            if (dlg.white && lp === dlg.white.hwnd && dc) {
              dc.bkColor = WIN_SYSCOLORS[5];
              return user.sysBrushes[5];
            }
            break;
          }
          case WM.ACTIVATE:
            if (wp & 0xffff && dlg.focus && !dlg.focus.destroyed) {
              yield* wm.setFocus(dlg.focus);
              return 0;
            }
            break;
        }
        return yield* user.defProc(w, msg, wp, lp);
      },
    ],
  });
  wm.registerClass({
    name: '#32770',
    style: 0x808,
    wndProc: host.procAddress('user32.dll', '#DialogProc'),
    clsExtra: 0,
    wndExtra: 30,
    background: 0,
    cursor: host.cursors ? host.cursors.system(32512) : 0,
    builtin: true,
  });

  const live = (c) => wm.visible(c) && !(c.style & WS.disabled);
  /** Controls of a dialog in creation order, those of its control parents included. */
  const controls = (d) =>
    d.children.flatMap((c) =>
      c.ex & 0x10000 && c.children.length ? controls(c) : [c]
    );
  /** The control a window is, or is part of. */
  const controlOf = (all, w) => {
    let c = w;
    while (c && !all.includes(c)) c = c.parent;
    return c || null;
  };
  /** Tab stops of a dialog, in creation order. */
  const tabStops = (d) =>
    controls(d).filter((c) => c.style & WS.tabStop && live(c));
  /** First control passing a test, going round from the one at `i`; the one at `i` if none does. */
  const around = (list, i, back, test) => {
    const n = list.length;
    for (let k = 1; k < n; k++) {
      const c = list[(i + (back ? n - k : k)) % n];
      if (test(c)) return c;
    }
    return list[i];
  };
  /**
   * The tab stop after (or before) a control, as GetNextDlgTabItem finds it.
   * @param {Win32Window} d - the dialog
   * @param {Win32Window|null} w - a control or a part of one; null for the
   *   first (or last) tab stop
   * @param {boolean} back
   * @returns {Win32Window|null}
   */
  host.nextDialogTab = (d, w, back) => {
    const all = controls(d);
    const c = controlOf(all, w);
    if (!c) return tabStops(d).at(back ? -1 : 0) || null;
    return around(
      all,
      all.indexOf(c),
      back,
      (x) => x.style & WS.tabStop && live(x)
    );
  };
  /**
   * The next (or previous) control of a control's WS_GROUP run, as
   * GetNextDlgGroupItem finds it. Without a control the search starts at the
   * last (or first) one.
   * @returns {Win32Window|null}
   */
  host.nextDialogGroup = (d, w, back) => {
    const all = controls(d);
    if (!all.length) return null;
    const c = controlOf(all, w) || all.at(back ? 0 : -1);
    let a = all.indexOf(c);
    let b = a + 1;
    while (a > 0 && !(all[a].style & WS.group)) a--;
    while (b < all.length && !(all[b].style & WS.group)) b++;
    const group = all.slice(a, b);
    return around(group, group.indexOf(c), back, live);
  };
  const isButton = (c) => c.cls.name.toLowerCase() === 'button';
  const child = (h, id) => {
    const d = wm.win(h);
    return d ? d.children.find((c) => c.id === (id | 0)) : null;
  };
  host.define('user32.dll', {
    GetNextDlgTabItem: [
      3,
      (h, c, back) => {
        const d = wm.win(h);
        const next = d && c ? host.nextDialogTab(d, wm.win(c), !!back) : null;
        return next ? next.hwnd : 0;
      },
    ],
    GetNextDlgGroupItem: [
      3,
      (h, c, back) => {
        const d = wm.win(h);
        const next = d ? host.nextDialogGroup(d, wm.win(c), !!back) : null;
        return next ? next.hwnd : 0;
      },
    ],
    CheckDlgButton: [
      3,
      function* (h, id, v) {
        const c = child(h, id);
        if (c) yield* wm.send(c, 0xf1, v, 0);
        return c ? 1 : 0;
      },
    ],
    CheckRadioButton: [
      4,
      function* (h, first, last, id) {
        if (!wm.win(h)) return 0;
        for (let i = first; i <= last; i++) {
          const c = child(h, i);
          if (c) yield* wm.send(c, 0xf1, i === id ? 1 : 0, 0);
        }
        return 1;
      },
    ],
  });

  /** Give the input back to the windows a modal dialog disabled. */
  const enableOwners = function* (d) {
    for (const o of d.dlg.owners || []) {
      if (!(o.style & WS.disabled)) continue;
      o.style &= ~WS.disabled;
      yield* wm.send(o, WM.ENABLE, 1, 0);
    }
  };
  host.enableDialogOwners = enableOwners;
  /**
   * Run a dialog modally with the dialog manager's keys until `end` is set.
   * Yields; returns the result.
   */
  const runModal = function* (d, owners) {
    d.dlg.owners = owners;
    for (const o of owners) {
      o.style |= WS.disabled;
      yield* wm.send(o, WM.ENABLE, 0, 0);
    }
    yield* wm.show(d, 5);
    yield* wm.activate(d, 1);
    if (d.dlg.focus) yield* wm.setFocus(d.dlg.focus);
    yield* user.modal(function* (msg) {
      if (d.dlg.end !== undefined || d.destroyed) return 'done';
      const target = wm.win(msg.hwnd);
      const inDialog = target && (target === d || wm.isAncestor(d, target));
      if (msg.msg === WM.KEYDOWN && inDialog) {
        const moveTo = function* (c) {
          if (!c) return;
          wm.focusCues = true;
          yield* wm.setFocus(c);
          if (isButton(c)) setDefault(d, c);
        };
        if (msg.wp === 9) {
          yield* moveTo(
            host.nextDialogTab(d, wm.focus, !!(wm.keys[0x10] & 0x80))
          );
          return true;
        }
        if (msg.wp >= 0x25 && msg.wp <= 0x28) {
          yield* moveTo(host.nextDialogGroup(d, wm.focus, msg.wp < 0x27));
          return true;
        }
        if (msg.wp === 0x0d) {
          const def = d.dlg.defButton;
          const f = wm.focus && isButton(wm.focus) ? wm.focus : def;
          if (f) yield* d.dlg.onCommand(f.id, 0, f.hwnd);
          return true;
        }
        if (msg.wp === 0x1b) {
          yield* d.dlg.onCommand(2, 0, 0);
          return true;
        }
        if (msg.wp === 0x43 && wm.keys[0x11] & 0x80 && d.dlg.copyText) {
          const text = d.dlg.copyText();
          host.clipboard.data.clear();
          host.clipboard.data.set(
            1,
            Uint8Array.from(text + '\0', (c) => winCharByte(c.charCodeAt(0)))
          );
          host.clipboard.seq++;
          if (host.onClipboard) host.onClipboard(host.clipboard);
          return true;
        }
      }
      if ((msg.msg === WM.SYSCHAR || msg.msg === WM.CHAR) && inDialog) {
        const ch = String.fromCharCode(msg.wp).toUpperCase();
        const hit = tabStops(d).find((c) => {
          const k = c.text.indexOf('&');
          return k >= 0 && c.text[k + 1] && c.text[k + 1].toUpperCase() === ch;
        });
        if (hit) {
          yield* d.dlg.onCommand(hit.id, 0, hit.hwnd);
          return true;
        }
        if (msg.msg === WM.CHAR) return true;
      }
      return d.dlg.end !== undefined ? 'done' : false;
    });
    yield* enableOwners(d);
    const result = d.dlg.end;
    if (owners.length && owners[0] && !owners[0].destroyed)
      yield* wm.activate(owners[0], 1);
    if (!d.destroyed) yield* wm.destroy(d);
    return result;
  };

  /** Make a button the default push button of a dialog. */
  const setDefault = (d, b) => {
    for (const c of d.children) {
      if (!isButton(c)) continue;
      const t = c.style & 0xf;
      if (c === b && t === 0) c.style = (c.style & ~0xf) | 1;
      else if (c !== b && t === 1) c.style &= ~0xf;
      if (t <= 1) wm.invalidate(c, null, true, false);
    }
    d.dlg.defButton = b;
  };

  const create = function* (cls, text, style, x, y, cw, ch, parent, id) {
    return yield* wm.create({
      ex: 0,
      cls,
      name: text,
      style,
      x,
      y,
      w: cw,
      h: ch,
      parent: parent.hwnd,
      menu: id,
      inst: 0,
      param: 0,
      namePtr: 0,
      clsPtr: 0,
    });
  };

  host.define('user32.dll', {
    MessageBoxA: [
      4,
      function* (owner, textP, capP, type, told) {
        const text = textP ? host.str(textP, 0x10000) : '';
        const caption = capP ? host.str(capP) : 'Error';
        const buttons = MB_BUTTONS[type & 0xf] || MB_BUTTONS[0];
        const iconId = MB_ICONS[type & 0xf0] || 0;
        const defIndex = Math.min((type >> 8) & 0xf, buttons.length - 1);
        const font = user.menuFont;
        const lf = host.obj(font, 'font').lf;
        const fonts = host.fonts;
        // measure the text the way the static control will wrap it
        const memDC = host.gdi.newDC({ type: 'memory' });
        const md = host.obj(memDC, 'dc');
        md.font = font;
        const maxW = Math.floor((wm.screen.w * 3) / 5);
        const calc = user.draw.text(
          md,
          text,
          { l: 0, t: 0, r: maxW, b: 0 },
          0x10 | 0x40 | 0x400 | 0x800
        );
        host.closeHandle(memDC);
        const tw = calc.rect.r - calc.rect.l;
        const th = Math.max(
          calc.rect.b - calc.rect.t,
          fonts.metrics(lf).height
        );
        const bw = Math.max(
          75,
          ...buttons.map(
            ([, label]) => fonts.extent(lf, label.replace('&', '')) + 16
          )
        );
        const bh = 23;
        const gap = 6;
        const margin = 11;
        const iconW = iconId ? 32 : 0;
        const textX = margin + (iconId ? iconW + 17 : 0);
        const bodyH = Math.max(th, iconW);
        const buttonsW = buttons.length * bw + (buttons.length - 1) * gap;
        const clientW = Math.max(
          textX + tw + margin + 7,
          buttonsW + 2 * margin,
          150
        );
        const clientH = margin + bodyH + 18 + bh + margin;
        const style =
          WS.popup | WS.caption | WS.sysMenu | 0x80 | WS.clipSiblings;
        const ex =
          WS_EX.dlgModalFrame |
          WS_EX.windowEdge |
          (type & 0x40000 ? WS_EX.topmost : 0);
        const f = user.frame({
          style,
          ex,
          menu: 0,
          scroll: [{ shown: false }, { shown: false }],
        });
        const ww = clientW + 2 * (f.b + f.edge);
        const wh = clientH + 2 * (f.b + f.edge) + f.caption;
        let ownerWin = wm.win(owner);
        if (ownerWin) ownerWin = wm.topLevel(ownerWin);
        const around =
          ownerWin && wm.visible(ownerWin)
            ? wm.windowRect(ownerWin)
            : { l: 0, t: 0, r: wm.screen.w, b: wm.screen.h };
        const x = Math.max(
          0,
          Math.min(wm.screen.w - ww, (around.l + around.r - ww) >> 1)
        );
        const y = Math.max(
          0,
          Math.min(wm.screen.h - wh, (around.t + around.b - wh) >> 1)
        );
        const d = yield* wm.create({
          ex,
          cls: '#32770',
          name: caption,
          style,
          x,
          y,
          w: ww,
          h: wh,
          parent: ownerWin ? ownerWin.hwnd : 0,
          menu: 0,
          inst: 0,
          param: 0,
          namePtr: 0,
          clsPtr: 0,
        });
        if (!d) return 0;
        d.dlg = {};
        if (iconId && host.icons) {
          const st = yield* create(
            'Static',
            '',
            WS.child | WS.visible | 3,
            margin,
            margin + Math.max(0, (bodyH - iconW) >> 1),
            32,
            32,
            d,
            0xffff
          );
          st.stat = { image: host.icons.stock(iconId) };
        }
        const label = yield* create(
          'Static',
          text,
          WS.child | WS.visible | 0x80 | WS.group,
          textX,
          margin + ((bodyH - th) >> 1),
          tw + 7,
          th,
          d,
          0xffff
        );
        label.font = font;
        const bx0 = (clientW - buttonsW) >> 1;
        const by = clientH - margin - bh;
        const made = [];
        for (let i = 0; i < buttons.length; i++) {
          const [id, name] = buttons[i];
          const b = yield* create(
            'Button',
            name,
            WS.child |
              WS.visible |
              WS.tabStop |
              (i === 0 ? WS.group : 0) |
              (i === defIndex ? 1 : 0),
            bx0 + i * (bw + gap),
            by,
            bw,
            bh,
            d,
            id
          );
          b.font = font;
          made.push(b);
        }
        const cancel = buttons.find(([id]) => id === 2)
          ? 2
          : buttons.length === 1
            ? buttons[0][0]
            : 0;
        d.dlg.focus = made[defIndex];
        d.dlg.defButton = made[defIndex];
        d.dlg.copyText = () => {
          const line = '---------------------------\r\n';
          return `${line}${caption}\r\n${line}${text}\r\n${line}${buttons.map(([, n]) => n.replace('&', '')).join('   ')}   \r\n${line}`;
        };
        // eslint-disable-next-line require-yield
        d.dlg.onCommand = function* (id) {
          if (id === 2 && !cancel) return;
          d.dlg.end = id === 2 ? cancel : id;
          // wakes the modal loop, which ends on its next message
          wm.post(d.hwnd, 0, 0, 0);
        };
        let owners = [];
        if (ownerWin && !(ownerWin.style & WS.disabled)) owners = [ownerWin];
        else if (!ownerWin && type & 0x2000)
          owners = wm.desktop.children.filter(
            (t) => t !== d && wm.visible(t) && !(t.style & WS.disabled)
          );
        if (iconId && wm.onBeep) wm.onBeep(type & 0xf0);
        // told: the caller has passed the box to the hook already
        if (host.onMessageBox && !told) host.onMessageBox(text, caption, type);
        return yield* runModal(d, owners);
      },
    ],
  });

  /**
   * A text file in a window of its own, with Save... and OK; with onEdit the
   * text can be changed and Save hands it back. It does not block the
   * program. Yields.
   * @param {{title: string, text: string, owner?: number, onSave?: () => void, onEdit?: (text: string) => void, action?: {label: string, run: () => void}}} o
   *   action: one more button; it closes the window, then runs.
   */
  host.textWindow = function* (o) {
    const font = host.newHandle({
      kind: 'font',
      lf: {
        height: -12,
        width: 0,
        escapement: 0,
        weight: 400,
        italic: 0,
        underline: 0,
        strike: 0,
        charset: 0,
        pitch: 1,
        face: 'Courier New',
      },
    });
    const margin = 11;
    const bw = 75;
    const bh = 23;
    const clientW = 620;
    const clientH = 400;
    const style = WS.popup | WS.caption | WS.sysMenu | WS.clipSiblings;
    const ex = WS_EX.windowEdge;
    const f = user.frame({
      style,
      ex,
      menu: 0,
      scroll: [{ shown: false }, { shown: false }],
    });
    const ww = clientW + 2 * (f.b + f.edge);
    const wh = clientH + 2 * (f.b + f.edge) + f.caption;
    let ownerWin = o.owner ? wm.win(o.owner) : null;
    if (ownerWin) ownerWin = wm.topLevel(ownerWin);
    const around =
      ownerWin && wm.visible(ownerWin)
        ? wm.windowRect(ownerWin)
        : { l: 0, t: 0, r: wm.screen.w, b: wm.screen.h };
    const d = yield* wm.create({
      ex,
      cls: '#32770',
      name: o.title,
      style,
      x: Math.max(
        0,
        Math.min(wm.screen.w - ww, (around.l + around.r - ww) >> 1)
      ),
      y: Math.max(
        0,
        Math.min(wm.screen.h - wh, (around.t + around.b - wh) >> 1)
      ),
      w: ww,
      h: wh,
      parent: ownerWin ? ownerWin.hwnd : 0,
      menu: 0,
      inst: 0,
      param: 0,
      namePtr: 0,
      clsPtr: 0,
    });
    if (!d) return 0;
    d.dlg = {};
    const by = clientH - margin - bh;
    const box = yield* create(
      'Edit',
      o.text.replace(/\r?\n/g, '\r\n'),
      WS.child |
        WS.visible |
        WS.tabStop |
        WS.vscroll |
        WS.hscroll |
        WS.border |
        ES.multiline |
        // editable: Enter starts a new line (ES_WANTRETURN)
        (o.onEdit ? 0x1000 : ES.readOnly) |
        0x40 |
        0x80,
      margin,
      margin,
      clientW - 2 * margin,
      by - 2 * margin,
      d,
      100
    );
    box.font = font;
    d.dlg.white = box;
    const buttons = (
      o.onEdit
        ? [
            [1, '&Save', true],
            [2, 'Cancel', true],
          ]
        : [
            [4, o.action ? o.action.label : '', !!o.action, 150],
            [3, '&Save...', !!o.onSave],
            [1, 'OK', true],
          ]
    ).filter(([, , on]) => on);
    const made = [];
    let right = clientW - margin;
    const lefts = [];
    for (let i = buttons.length - 1; i >= 0; i--) {
      right -= buttons[i][3] || bw;
      lefts[i] = right;
      right -= 6;
    }
    for (let i = 0; i < buttons.length; i++) {
      const [id, name, , width] = buttons[i];
      const b = yield* create(
        'Button',
        name,
        WS.child | WS.visible | WS.tabStop | (id === 1 ? 1 : 0),
        lefts[i],
        by,
        width || bw,
        bh,
        d,
        id
      );
      b.font = user.menuFont;
      made.push(b);
    }
    d.dlg.focus = o.onEdit ? box : made[made.length - 1];
    d.dlg.defButton = made[made.length - 1];
    d.dlg.onCommand = function* (id) {
      if (id === 3) {
        if (o.onSave) o.onSave();
        return;
      }
      if (id !== 1 && id !== 2 && id !== 4) return;
      if (id === 4) setTimeout(o.action.run, 0);
      if (id === 1 && o.onEdit) o.onEdit(String(box.text || ''));
      if (!d.destroyed) yield* wm.destroy(d);
      host.closeHandle(font);
    };
    yield* wm.show(d, 5);
    yield* wm.activate(d, 1);
    yield* wm.setFocus(d.dlg.focus);
    return d.hwnd;
  };
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32Dialogs };
