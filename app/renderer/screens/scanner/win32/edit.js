/**
 * @file Windows' EDIT class: one-line and many-line text boxes, and the
 * rich-text classes as the same box with a colour per character.
 *
 * - The text is the window's own text; lines break at CR LF and do not wrap.
 * - Rich text keeps colours only: fonts and sizes are ignored.
 */

const ES = {
  center: 1,
  right: 2,
  multiline: 4,
  upper: 8,
  lower: 0x10,
  password: 0x20,
  readOnly: 0x800,
  number: 0x2000,
  wantReturn: 0x1000,
};
/** Notification codes sent to the parent. */
const EN = { setFocus: 0x100, killFocus: 0x200, change: 0x300, update: 0x400 };

/**
 * Text and a colour per character from RTF. Fonts, sizes and pictures are
 * dropped; paragraphs become CR LF.
 * @param {string} rtf - the bytes as Western characters
 * @returns {{text: string, colors: number[]}} colours as COLORREF, -1 for the default
 */
function winRtfText(rtf) {
  let text = '';
  const colors = [];
  const table = [];
  let color = -1;
  const stack = [];
  let skip = 0;
  let inTable = false;
  let r = 0;
  let g = 0;
  let b = 0;
  let uc = 1;
  let drop = 0;
  const put = (ch) => {
    if (drop > 0) {
      drop--;
      return;
    }
    if (skip) return;
    text += ch;
    colors.push(color);
  };
  for (let i = 0; i < rtf.length; i++) {
    const c = rtf[i];
    if (c === '{') {
      stack.push({ color, skip, inTable });
      continue;
    }
    if (c === '}') {
      const top = stack.pop();
      if (top) ({ color, skip, inTable } = top);
      continue;
    }
    if (c === '\\') {
      const n = rtf[i + 1];
      if (n === '\\' || n === '{' || n === '}') {
        put(n);
        i++;
        continue;
      }
      if (n === "'") {
        put(
          String.fromCharCode(cp1252ToChar(parseInt(rtf.substr(i + 2, 2), 16)))
        );
        i += 3;
        continue;
      }
      if (n === '*') {
        skip = 1;
        i++;
        continue;
      }
      const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i + 1, i + 40));
      if (!m) {
        i++;
        continue;
      }
      i += m[0].length;
      const word = m[1];
      const arg = m[2] === undefined ? null : Number(m[2]);
      if (
        [
          'fonttbl',
          'stylesheet',
          'info',
          'pict',
          'header',
          'footer',
          'object',
          'listtable',
          'listoverridetable',
          'rsidtbl',
          'generator',
        ].includes(word)
      )
        skip = 1;
      else if (word === 'colortbl') {
        inTable = true;
        skip = 1;
      } else if (inTable && word === 'red') r = arg;
      else if (inTable && word === 'green') g = arg;
      else if (inTable && word === 'blue') b = arg;
      else if (word === 'par' || word === 'line') {
        put('\r');
        put('\n');
      } else if (word === 'tab') put('\t');
      else if (word === 'cf')
        color = arg && table[arg] !== undefined ? table[arg] : -1;
      else if (word === 'uc') uc = arg ?? 1;
      else if (word === 'u') {
        put(String.fromCharCode(arg < 0 ? arg + 65536 : arg));
        drop = uc;
      } else if (word === 'emdash') put('\u2014');
      else if (word === 'endash') put('\u2013');
      else if (word === 'bullet') put('\u2022');
      continue;
    }
    if (inTable && c === ';') {
      table.push(r | (g << 8) | (b << 16));
      r = g = b = 0;
      continue;
    }
    if (c === '\r' || c === '\n') continue;
    put(c);
  }
  text = text.replace(/(\r\n)+$/, '');
  return { text, colors: colors.slice(0, text.length) };
}

/**
 * @param {Win32ControlKit} kit
 */
function win32EditClass(kit) {
  const { wm, draw, host } = kit;
  const m = host.mem;
  const fonts = host.fonts;
  const lfOf = (w) => host.obj(kit.font(w), 'font').lf;
  const lineH = (w) => fonts.metrics(lfOf(w)).height;
  const multi = (w) => !!(w.style & ES.multiline);
  const readOnly = (w) => !!(w.style & ES.readOnly);
  /** Per-window state. `caret` and `anchor` bound the selection. */
  const ed = (w) =>
    w.ed ||
    (w.ed = {
      caret: 0,
      anchor: 0,
      scroll: 0,
      top: 0,
      limit: 0,
      modified: false,
      pass: w.style & ES.password ? '*' : '',
      colors: null,
      ink: -1,
      back: -1,
      // what a rich edit tells its parent of (ENM_*)
      mask: 0,
      // the rich edit's version, 0 for a plain edit
      rich: 0,
    });
  const shown = (w, s) => (ed(w).pass ? ed(w).pass.repeat(s.length) : s);
  /** Lines as {start, text}; a one-line box has one. */
  const lines = (w) => {
    const t = w.text || '';
    if (!multi(w)) return [{ start: 0, text: t }];
    const out = [];
    let from = 0;
    for (;;) {
      const nl = t.indexOf('\n', from);
      const end = nl < 0 ? t.length : nl;
      out.push({
        start: from,
        text: t.slice(from, end > from && t[end - 1] === '\r' ? end - 1 : end),
      });
      if (nl < 0) break;
      from = nl + 1;
    }
    return out;
  };
  const lineOf = (L, i) => {
    let k = L.length - 1;
    while (k > 0 && L[k].start > i) k--;
    return k;
  };
  const width = (w, s) => fonts.extent(lfOf(w), shown(w, s));
  /** Client position of a character index. */
  const where = (w, i) => {
    const e = ed(w);
    const L = lines(w);
    const k = lineOf(L, i);
    const col = Math.min(i - L[k].start, L[k].text.length);
    return {
      x: 1 + width(w, L[k].text.slice(0, col)) - e.scroll,
      y: (k - e.top) * lineH(w),
      line: k,
      col,
    };
  };
  /** Character index at a client point. */
  const indexAt = (w, x, y) => {
    const e = ed(w);
    const L = lines(w);
    const k = multi(w)
      ? Math.max(0, Math.min(L.length - 1, e.top + Math.floor(y / lineH(w))))
      : 0;
    const t = L[k].text;
    let at = 1 - e.scroll;
    for (let i = 0; i < t.length; i++) {
      const cw = width(w, t[i]);
      if (x < at + cw / 2) return L[k].start + i;
      at += cw;
    }
    return L[k].start + t.length;
  };
  /** Scroll so the caret shows, and move the system caret there. */
  const place = (w) => {
    const e = ed(w);
    const { w: cw, h: ch } = kit.size(w);
    const lh = lineH(w);
    let p = where(w, e.caret);
    if (p.x < 1) e.scroll = Math.max(0, e.scroll + p.x - 1);
    else if (p.x > cw - 2) e.scroll += p.x - (cw - 2);
    if (multi(w)) {
      const rows = Math.max(1, Math.floor(ch / lh));
      if (p.line < e.top) e.top = p.line;
      else if (p.line >= e.top + rows) e.top = p.line - rows + 1;
    }
    p = where(w, e.caret);
    if (wm.focus === w) {
      wm.caret = {
        hwnd: w.hwnd,
        w: 1,
        h: lh,
        x: p.x,
        y: multi(w) ? p.y : Math.max(0, (ch - lh) >> 1),
        hidden: 0,
      };
      if (wm.onCaret) wm.onCaret(wm.caret);
    }
  };
  const sel = (w) => {
    const e = ed(w);
    return [Math.min(e.caret, e.anchor), Math.max(e.caret, e.anchor)];
  };
  /** Text in the case the box's style asks for. */
  const fit = (w, s) => {
    if (!(w.style & (ES.upper | ES.lower))) return s;
    let t = '';
    for (const c of s) {
      const b = winCharByte(c.charCodeAt(0));
      const to = winCaseByte(b, !!(w.style & ES.upper));
      t += to === b ? c : String.fromCharCode(cp1252ToChar(to));
    }
    return t;
  };
  /** Tell the parent of a change: EN_UPDATE before it shows, EN_CHANGE after. Yields. */
  const changed = function* (w, code) {
    const { mask, rich } = ed(w);
    // version 2.0 always tells of EN_UPDATE
    if (code === EN.update ? rich === 1 && !(mask & 2) : rich && !(mask & 1))
      return;
    yield* kit.notify(w, code);
  };
  /** Replace the selection; tells the parent unless `quiet`. Yields. */
  const replace = function* (w, s, quiet) {
    const e = ed(w);
    const [a, b] = sel(w);
    const t = w.text || '';
    let ins = fit(w, s);
    const room =
      (e.limit || (multi(w) ? 0x7ffffffe : 30000)) - (t.length - (b - a));
    if (ins.length > room) ins = ins.slice(0, Math.max(0, room));
    if (e.colors || e.ink >= 0) {
      if (!e.colors) e.colors = new Array(t.length).fill(-1);
      e.colors = e.colors
        .slice(0, a)
        .concat(new Array(ins.length).fill(e.ink), e.colors.slice(b));
    }
    w.text = t.slice(0, a) + ins + t.slice(b);
    e.caret = e.anchor = a + ins.length;
    e.modified = true;
    place(w);
    if (!quiet) yield* changed(w, EN.update);
    yield* kit.repaint(w);
    if (!quiet) yield* changed(w, EN.change);
  };
  /** Delete what is selected, if anything is. Yields. */
  const erase = function* (w) {
    if (ed(w).caret !== ed(w).anchor) yield* replace(w, '');
  };
  const copy = (w) => {
    const [a, b] = sel(w);
    if (a === b || ed(w).pass) return;
    const text = (w.text || '').slice(a, b);
    host.clipboard.data.clear();
    host.clipboard.data.set(
      1,
      Uint8Array.from(text + '\0', (c) => winCharByte(c.charCodeAt(0)))
    );
    host.clipboard.seq++;
    if (host.onClipboard) host.onClipboard(host.clipboard);
  };
  /** The clipboard's text; a one-line box gets its lines joined by spaces. */
  const pasted = (w) => {
    const d = host.clipboard.data.get(1);
    if (!d) return '';
    let s = '';
    for (const b of d) {
      if (!b) break;
      s += String.fromCharCode(cp1252ToChar(b));
    }
    return multi(w) ? s : s.replace(/[\r\n]+/g, ' ');
  };
  /** Widest line in pixels, kept until the text changes. */
  const widest = (w) => {
    const e = ed(w);
    if (e.wideOf !== w.text) {
      e.wideOf = w.text;
      e.wide = Math.max(0, ...lines(w).map((l) => width(w, l.text))) + 2;
    }
    return e.wide;
  };
  /** Put the window's own scroll bars in step with the text; redraw them when they move. */
  const syncBars = (w) => {
    if (!multi(w) || !w.scroll) return;
    const e = ed(w);
    const { w: cw, h: ch } = kit.size(w);
    const want = [
      { min: 0, max: Math.max(0, widest(w) - 1), page: cw, pos: e.scroll },
      {
        min: 0,
        max: Math.max(0, lines(w).length - 1),
        page: Math.max(1, Math.floor(ch / lineH(w))),
        pos: e.top,
      },
    ];
    let moved = false;
    for (const bar of [0, 1]) {
      const info = w.scroll[bar];
      if (!info || !info.shown) continue;
      for (const k of ['min', 'max', 'page', 'pos'])
        if (info[k] !== want[bar][k]) {
          info[k] = want[bar][k];
          moved = true;
        }
    }
    if (moved) host.user.ncPaint(w, wm.active === wm.topLevel(w));
  };
  /**
   * Where a scroll-bar action takes the first line or the left edge.
   * @param {number} code - SB_LINEUP .. SB_BOTTOM
   */
  const scrolledTo = (code, pos, line, page, at, end) => {
    switch (code) {
      case 0:
        return at - line;
      case 1:
        return at + line;
      case 2:
        return at - page;
      case 3:
        return at + page;
      case 4:
      case 5:
        return pos;
      case 6:
        return 0;
      case 7:
        return end;
      default:
        return at;
    }
  };
  const paint = function* (w, hdc, dc) {
    const e = ed(w);
    const { w: cw, h: ch } = kit.size(w);
    const off = !!(w.style & WS.disabled);
    dc.font = kit.font(w);
    dc.textColor = draw.sysColor(8);
    const brush = yield* kit.colors(
      w,
      hdc,
      off || readOnly(w) ? WM.CTLCOLORSTATIC : WM.CTLCOLOREDIT
    );
    if (e.back >= 0) draw.fillColor(dc, 0, 0, cw, ch, e.back);
    else draw.fillRect(dc, { l: 0, t: 0, r: cw, b: ch }, brush);
    const ink = off ? draw.sysColor(17) : dc.textColor;
    const lh = lineH(w);
    const L = lines(w);
    const [a, b] = wm.focus === w ? sel(w) : [0, 0];
    const clipRect = { l: 0, t: 0, r: cw, b: ch };
    dc.bkMode = 1;
    const first = multi(w) ? e.top : 0;
    for (let k = first; k < L.length; k++) {
      const y = multi(w) ? (k - e.top) * lh : Math.max(0, (ch - lh) >> 1);
      if (y >= ch) break;
      const t = L[k].text;
      let x = 1 - e.scroll;
      if (!multi(w) && w.style & (ES.center | ES.right)) {
        const tw = width(w, t);
        if (tw < cw - 2) x = w.style & ES.right ? cw - 1 - tw : (cw - tw) >> 1;
      }
      // runs of one colour and one selection state
      for (let i = 0; i < t.length;) {
        const at = L[k].start + i;
        const inSel = (n) => n >= a && n < b;
        const colorAt = (n) => (e.colors ? e.colors[n] : -1);
        const picked = inSel(at);
        const color = colorAt(at);
        let j = i + 1;
        while (
          j < t.length &&
          inSel(L[k].start + j) === picked &&
          colorAt(L[k].start + j) === color
        )
          j++;
        const run = shown(w, t.slice(i, j));
        const rw = fonts.extent(lfOf(w), run);
        if (x + rw > 0 && x < cw) {
          if (picked)
            draw.fillColor(
              dc,
              Math.max(x, 0),
              y,
              Math.min(x + rw, cw),
              Math.min(y + lh, ch),
              draw.sysColor(13)
            );
          dc.textColor = picked
            ? draw.sysColor(14)
            : color >= 0 && !off
              ? color
              : ink;
          kit.gdi.text(dc, x, y, run, { clipRect, noBack: true });
        }
        x += rw;
        i = j;
      }
    }
  };
  const proc = function* (w, msg, wp, lp) {
    const e = ed(w);
    const text = w.text || '';
    switch (msg) {
      case WM.PAINT:
      case WM.PRINTCLIENT:
        try {
          return yield* kit.paint(w, wp, (hdc, dc) => paint(w, hdc, dc));
        } finally {
          syncBars(w);
        }
      case WM.ERASEBKGND:
        return 1;
      case WM.GETDLGCODE: {
        if (!multi(w)) return 0x89;
        // in a dialog, Tab, Esc and Enter without ES_WANTRETURN are the dialog's
        const vk = lp && m.r32(lp + 4) === WM.KEYDOWN ? wp : 0;
        const theirs =
          vk === 0x09 ||
          vk === 0x1b ||
          (vk === 0x0d && !(w.style & ES.wantReturn));
        return theirs && !(wm.keys[0x11] & 0x80) ? 0x89 : 0x8d;
      }
      case WM.SETFONT:
        w.font = wp;
        place(w);
        if (lp) yield* kit.repaint(w);
        return 0;
      case WM.GETFONT:
        return w.font || 0;
      case WM.ENABLE:
        yield* kit.repaint(w);
        return 0;
      case WM.SETTEXT: {
        const r = yield* kit.def(w, msg, wp, lp);
        w.text = fit(w, w.text || '');
        e.caret = e.anchor = e.scroll = e.top = 0;
        e.colors = null;
        e.modified = false;
        place(w);
        yield* kit.repaint(w);
        if (!multi(w) || e.rich) {
          yield* changed(w, EN.update);
          yield* changed(w, EN.change);
        }
        return r;
      }
      case WM.SETFOCUS:
        place(w);
        yield* kit.repaint(w);
        yield* kit.notify(w, EN.setFocus);
        return 0;
      case WM.KILLFOCUS:
        if (wm.caret && wm.caret.hwnd === w.hwnd) {
          wm.caret = null;
          if (wm.onCaret) wm.onCaret(null);
        }
        yield* kit.repaint(w);
        yield* kit.notify(w, EN.killFocus);
        return 0;
      case WM.LBUTTONDOWN:
      case WM.LBUTTONDBLCLK: {
        if (wm.focus !== w) yield* wm.setFocus(w);
        const p = kit.point(lp);
        if (msg === WM.LBUTTONDBLCLK) {
          e.anchor = 0;
          e.caret = text.length;
        } else {
          e.caret = indexAt(w, p.x, p.y);
          if (!(wp & 4)) e.anchor = e.caret;
          e.drag = true;
          yield* wm.setCapture(w);
        }
        place(w);
        yield* kit.repaint(w);
        return 0;
      }
      case WM.MOUSEMOVE:
        if (e.drag) {
          const p = kit.point(lp);
          const i = indexAt(w, p.x, p.y);
          if (i !== e.caret) {
            e.caret = i;
            place(w);
            yield* kit.repaint(w);
          }
        }
        return 0;
      case WM.LBUTTONUP:
        if (e.drag) {
          e.drag = false;
          yield* wm.setCapture(null);
        }
        return 0;
      case WM.HSCROLL: {
        const cw = kit.size(w).w;
        const end = Math.max(0, widest(w) - cw);
        const next = Math.max(
          0,
          Math.min(
            end,
            scrolledTo(wp & 0xffff, wp >>> 16, 24, cw, e.scroll, end)
          )
        );
        if (next !== e.scroll) {
          e.scroll = next;
          yield* kit.repaint(w);
        }
        return 0;
      }
      case WM.MOUSEWHEEL:
      case WM.VSCROLL: {
        if (!multi(w)) return 0;
        const rows = Math.max(1, Math.floor(kit.size(w).h / lineH(w)));
        const end = Math.max(0, lines(w).length - rows);
        const to =
          msg === WM.MOUSEWHEEL
            ? e.top + (wp >> 16 > 0 ? -3 : 3)
            : scrolledTo(wp & 0xffff, wp >>> 16, 1, rows, e.top, end);
        const top = Math.max(0, Math.min(end, to));
        if (top !== e.top) {
          e.top = top;
          yield* kit.repaint(w);
        }
        return 0;
      }
      case WM.KEYDOWN: {
        const shift = !!(wm.keys[0x10] & 0x80);
        const ctrl = !!(wm.keys[0x11] & 0x80);
        const L = lines(w);
        const p = where(w, e.caret);
        let to = -1;
        if (wp === 0x25)
          to = Math.max(
            0,
            e.caret -
              (text[e.caret - 1] === '\n' && text[e.caret - 2] === '\r' ? 2 : 1)
          );
        else if (wp === 0x27)
          to = Math.min(
            text.length,
            e.caret +
              (text[e.caret] === '\r' && text[e.caret + 1] === '\n' ? 2 : 1)
          );
        else if (wp === 0x24) to = ctrl ? 0 : L[p.line].start;
        else if (wp === 0x23)
          to = ctrl ? text.length : L[p.line].start + L[p.line].text.length;
        else if ((wp === 0x26 || wp === 0x28) && multi(w)) {
          const k = p.line + (wp === 0x26 ? -1 : 1);
          if (k >= 0 && k < L.length)
            to = indexAt(w, p.x, (k - e.top) * lineH(w));
        } else if (wp === 0x2e && !readOnly(w)) {
          if (e.caret === e.anchor && e.caret < text.length)
            e.caret = Math.min(
              text.length,
              e.caret + (text[e.caret] === '\r' ? 2 : 1)
            );
          if (e.caret !== e.anchor) yield* replace(w, '');
          return 0;
        } else if (ctrl && wp === 0x41) {
          e.anchor = 0;
          e.caret = text.length;
          place(w);
          yield* kit.repaint(w);
          return 0;
        }
        if (to < 0) return 0;
        e.caret = to;
        if (!shift) e.anchor = to;
        place(w);
        yield* kit.repaint(w);
        return 0;
      }
      case WM.CHAR: {
        if (wp === 3) return (copy(w), 0);
        if (readOnly(w)) return 0;
        if (wp === 24) {
          copy(w);
          yield* erase(w);
        } else if (wp === 22) yield* replace(w, pasted(w));
        else if (wp === 8) {
          if (e.caret === e.anchor && e.caret > 0)
            e.caret -=
              text[e.caret - 1] === '\n' && text[e.caret - 2] === '\r' ? 2 : 1;
          if (e.caret !== e.anchor) yield* replace(w, '');
        } else if (wp === 13) {
          if (multi(w)) yield* replace(w, '\r\n');
        } else if (
          wp >= 32 &&
          !(w.style & ES.number && (wp < 0x30 || wp > 0x39))
        )
          yield* replace(w, String.fromCharCode(cp1252ToChar(wp & 0xff)));
        return 0;
      }
      case WM.COPY:
        return (copy(w), 1);
      case WM.CUT:
        copy(w);
        if (!readOnly(w)) yield* erase(w);
        return 1;
      case WM.PASTE:
        if (!readOnly(w)) yield* replace(w, pasted(w));
        return 1;
      case WM.CLEAR:
        if (!readOnly(w)) yield* erase(w);
        return 1;
      case 0xb0: {
        // EM_GETSEL
        const [a, b] = sel(w);
        if (wp) m.w32(wp, a);
        if (lp) m.w32(lp, b);
        return ((Math.min(b, 0xffff) << 16) | Math.min(a, 0xffff)) >>> 0;
      }
      case 0xb1: // EM_SETSEL
        if ((wp | 0) < 0) e.anchor = e.caret;
        else {
          e.anchor = Math.min(wp >>> 0, text.length);
          e.caret =
            (lp | 0) < 0 ? text.length : Math.min(lp >>> 0, text.length);
        }
        place(w);
        yield* kit.repaint(w);
        return 1;
      case 0x434: {
        // EM_EXGETSEL
        const [a, b] = sel(w);
        m.w32(lp, a);
        m.w32(lp + 4, b);
        return 0;
      }
      case 0x437: {
        // EM_EXSETSEL
        const a = m.r32(lp);
        const b = m.r32(lp + 4);
        e.anchor = a < 0 ? text.length : Math.min(a, text.length);
        e.caret = b < 0 ? text.length : Math.min(b, text.length);
        place(w);
        yield* kit.repaint(w);
        return e.caret;
      }
      case 0xb2: {
        // EM_GETRECT
        const s = kit.size(w);
        [0, 0, s.w, s.h].forEach((v, i) => m.w32(lp + 4 * i, v));
        return 0;
      }
      case 0xb6: // EM_LINESCROLL
        if (multi(w)) {
          e.top = Math.max(0, Math.min(lines(w).length - 1, e.top + (lp | 0)));
          yield* kit.repaint(w);
        }
        return multi(w) ? 1 : 0;
      case 0xb7: // EM_SCROLLCARET
        place(w);
        yield* kit.repaint(w);
        return 1;
      case 0xb8:
        return e.modified ? 1 : 0;
      case 0xb9:
        e.modified = !!wp;
        return 0;
      case 0xba:
        return lines(w).length;
      case 0xbb: {
        // EM_LINEINDEX
        const L = lines(w);
        const k = (wp | 0) < 0 ? lineOf(L, e.caret) : wp;
        return k < L.length ? L[k].start : -1;
      }
      case 0xc1: {
        // EM_LINELENGTH
        const L = lines(w);
        if ((wp | 0) !== -1)
          return wp > text.length ? 0 : L[lineOf(L, wp)].text.length;
        if (!multi(w)) return text.length;
        // what is not selected on the lines the selection touches
        const [a, b] = sel(w);
        const from = L[lineOf(L, a)];
        const to = L[lineOf(L, b)];
        return a - from.start + Math.max(0, to.start + to.text.length - b);
      }
      case 0xc2: // EM_REPLACESEL
        yield* replace(w, lp ? host.str(lp) : '', false);
        return 0;
      case 0xc4: {
        // EM_GETLINE
        const L = lines(w);
        const line = L[multi(w) ? wp : 0];
        const t = line ? line.text.slice(0, m.r16(lp)) : '';
        if (!t && e.rich) m.w8(lp, 0);
        for (let i = 0; i < t.length; i++)
          m.w8(lp + i, winCharByte(t.charCodeAt(i)));
        return t.length;
      }
      case 0xc5: // EM_LIMITTEXT
      case 0x435: // EM_EXLIMITTEXT
        e.limit = (msg === 0xc5 ? wp : lp) >>> 0;
        return 0;
      case 0xc6:
      case 0xc7:
        return 0;
      case 0xc9: // EM_LINEFROMCHAR
        return lineOf(
          lines(w),
          (wp | 0) === -1 ? sel(w)[0] : Math.min(wp, text.length)
        );
      case 0xcc:
        e.pass = wp ? String.fromCharCode(wp) : '';
        yield* kit.repaint(w);
        return 0;
      case 0xce:
        return e.top;
      case 0xcf: // EM_SETREADONLY
        w.style = wp ? w.style | ES.readOnly : w.style & ~ES.readOnly;
        yield* kit.repaint(w);
        return 1;
      case 0xd2:
        return e.pass ? e.pass.charCodeAt(0) : 0;
      case 0xd5:
        return e.limit || 30000;
      case 0x449: {
        // EM_STREAMIN: the program hands the text over in pieces
        const cookie = m.r32(lp);
        const fn = m.r32(lp + 8) >>> 0;
        const buf = host.heap.alloc(4096);
        const got = host.heap.alloc(4);
        const bytes = [];
        for (let n = 0; n < 4096; n++) {
          m.w32(got, 0);
          const err = yield host.callback(fn, [cookie, buf, 4096, got]);
          const k = m.r32(got);
          if (err || k <= 0) {
            if (err) m.w32(lp + 4, err);
            break;
          }
          for (const x of m.read(buf, k)) bytes.push(x);
        }
        host.heap.free(buf);
        host.heap.free(got);
        const raw = bytes
          .map((x) => String.fromCharCode(cp1252ToChar(x)))
          .join('');
        const doc =
          wp & 2 || raw.startsWith('{\\rtf')
            ? winRtfText(raw)
            : { text: raw, colors: null };
        if (wp & 0x8000) {
          const [a, b] = sel(w);
          const keep = e.colors;
          e.colors =
            keep || (doc.colors ? new Array(text.length).fill(-1) : null);
          if (e.colors)
            e.colors = e.colors
              .slice(0, a)
              .concat(
                doc.colors || new Array(doc.text.length).fill(-1),
                e.colors.slice(b)
              );
          w.text = text.slice(0, a) + doc.text + text.slice(b);
          e.caret = e.anchor = a + doc.text.length;
        } else {
          w.text = doc.text;
          e.colors = doc.colors;
          e.caret = e.anchor = e.scroll = e.top = 0;
        }
        place(w);
        yield* kit.repaint(w);
        return doc.text.length;
      }
      case 0x44a: {
        // EM_STREAMOUT: the program takes the text back in pieces
        const cookie = m.r32(lp);
        const fn = m.r32(lp + 8) >>> 0;
        const part = wp & 0x8000 ? text.slice(sel(w)[0], sel(w)[1]) : text;
        const plain = [...part].map((c) => winCharByte(c.charCodeAt(0)));
        let bytes = plain;
        if (wp & 2) {
          const rtf = [
            '{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0\\fmodern Courier New;}}\\f0 ',
          ];
          for (const b of plain)
            rtf.push(
              b === 13
                ? ''
                : b === 10
                  ? '\\par\r\n'
                  : b === 9
                    ? '\\tab '
                    : b === 0x5c || b === 0x7b || b === 0x7d
                      ? `\\${String.fromCharCode(b)}`
                      : b > 126
                        ? `\\'${b.toString(16).padStart(2, '0')}`
                        : String.fromCharCode(b)
            );
          rtf.push('}');
          bytes = Array.from(rtf.join(''), (c) => c.charCodeAt(0));
        }
        const buf = host.heap.alloc(4096);
        const put = host.heap.alloc(4);
        let at = 0;
        while (at < bytes.length) {
          const k = Math.min(4096, bytes.length - at);
          for (let i = 0; i < k; i++) m.w8(buf + i, bytes[at + i]);
          m.w32(put, 0);
          const err = yield host.callback(fn, [cookie, buf, k, put]);
          if (err) {
            m.w32(lp + 4, err);
            break;
          }
          at += m.r32(put) || k;
        }
        host.heap.free(buf);
        host.heap.free(put);
        return at;
      }
      case 0x43b:
        return e.mask;
      case 0x445: {
        // EM_SETEVENTMASK
        const old = e.mask;
        e.mask = lp >>> 0;
        return old;
      }
      case 0x446: // EM_SETOLECALLBACK
        return 1;
      case 0x43c: {
        // EM_GETOLEINTERFACE: a reference for the caller to release
        if (!host.richEditOle || !lp) return 0;
        if (!e.ole) e.ole = host.richEditOle();
        host.comState(e.ole).refs++;
        m.w32(lp, e.ole);
        return 1;
      }
      case 0x443: // EM_SETBKGNDCOLOR
        e.back = wp ? -1 : lp & 0xffffff;
        yield* kit.repaint(w);
        return 0;
      case 0x444: {
        // EM_SETCHARFORMAT: the colour only
        const mask = m.r32(lp + 4);
        if (!(mask & 0x40000000)) return 1;
        const color =
          m.r32(lp + 8) & 0x40000000 ? -1 : m.r32(lp + 20) & 0xffffff;
        const [a, b] = sel(w);
        if (!(wp & 1)) {
          e.colors = color < 0 ? null : new Array(text.length).fill(color);
          e.ink = color;
        } else if (a === b) e.ink = color;
        else {
          if (!e.colors) e.colors = new Array(text.length).fill(-1);
          e.colors.fill(color, a, b);
        }
        yield* kit.repaint(w);
        return 1;
      }
    }
    return yield* kit.def(w, msg, wp, lp);
  };
  kit.register('Edit', 0x88, proc);
  // rich text: the same box, loadable under its usual library and class names
  // it paints through its own DC whatever DC WM_PAINT names
  const richProc = (version) =>
    function* (w, msg, wp, lp) {
      ed(w).rich = version;
      return yield* proc(w, msg, msg === WM.PAINT ? 0 : wp, lp);
    };
  kit.register('RICHEDIT', 0x88, richProc(1));
  kit.register('RichEdit20A', 0x88, richProc(2));
  if (host.addModule)
    for (const lib of ['riched32.dll', 'riched20.dll']) host.addModule(lib);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32EditClass, winRtfText, ES, EN };
