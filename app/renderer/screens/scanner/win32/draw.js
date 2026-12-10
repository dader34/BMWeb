/**
 * @file user32 drawing in the classic Windows look: DrawText, 3D edges,
 * frame controls (check boxes, radio buttons, arrows, caption buttons),
 * focus rectangles and system colours. All of it draws through a DC.
 */

/** Edge colours by edge bits, as COLOR_* indexes (-1 for none). */
const EDGE_LT_INNER = [
  -1, -1, -1, -1, -1, 20, 20, -1, -1, 21, 21, -1, -1, -1, -1, -1,
];
const EDGE_LT_OUTER = [
  -1, 22, 16, -1, 20, 22, 16, -1, 21, 22, 16, -1, -1, 22, 16, -1,
];
const EDGE_RB_INNER = [
  -1, -1, -1, -1, -1, 16, 16, -1, -1, 22, 22, -1, -1, -1, -1, -1,
];
const EDGE_RB_OUTER = [
  -1, 21, 20, -1, 21, 21, 20, -1, 21, 21, 20, -1, -1, 21, 20, -1,
];
const EDGE_LT_INNER_SOFT = [
  -1, -1, -1, -1, -1, 22, 22, -1, -1, 16, 16, -1, -1, -1, -1, -1,
];
const EDGE_LT_OUTER_SOFT = [
  -1, 20, 21, -1, 22, 20, 21, -1, 16, 20, 21, -1, -1, 20, 21, -1,
];

/** One-bit glyphs, '#' = ink. */
const GLYPHS = {
  check: [
    '......#',
    '.....##',
    '#...###',
    '##.###.',
    '#####..',
    '.###...',
    '..#....',
  ],
  down: ['#######', '.#####.', '..###..', '...#...'],
  up: ['...#...', '..###..', '.#####.', '#######'],
  right: ['#...', '##..', '###.', '####', '###.', '##..', '#...'],
  left: ['...#', '..##', '.###', '####', '.###', '..##', '...#'],
  close: [
    '##....##',
    '.##..##.',
    '..####..',
    '...##...',
    '..####..',
    '.##..##.',
    '##....##',
  ],
  min: ['######', '######'],
  max: [
    '#########',
    '#########',
    '#.......#',
    '#.......#',
    '#.......#',
    '#.......#',
    '#.......#',
    '#.......#',
    '#########',
  ],
  restore: [
    '..######',
    '..######',
    '..#....#',
    '######.#',
    '######.#',
    '#....###',
    '#....#..',
    '#....#..',
    '######..',
  ],
  help: [
    '.####.',
    '##..##',
    '....##',
    '...##.',
    '..##..',
    '..##..',
    '......',
    '..##..',
    '..##..',
  ],
  bullet: ['.##.', '####', '####', '.##.'],
  grip: [
    '..........#',
    '.........##',
    '........#..',
    '.......##..',
    '......#..#.',
    '.....##..##',
    '....#..#...',
    '...##..##..',
    '..#..#..#..',
    '.##..##..##',
    '...........',
  ],
};

class Win32Draw {
  /**
   * @param {Win32Host} host
   */
  constructor(host) {
    this.host = host;
    this.gdi = host.gdi;
  }

  sysColor(i) {
    return WIN_SYSCOLORS[i] ?? 0;
  }

  /** Fill a logical rectangle with a colour. */
  fillColor(dc, l, t, r, b, c) {
    const g = this.gdi;
    const s = g.surface(dc);
    if (!s || r <= l || b <= t) return;
    rasterFill(
      s,
      g.clip(dc),
      g.toSurf(dc, l, t, r, b),
      solidColor(c & 0xffffff)
    );
  }

  /** FillRect: a brush handle, or COLOR_* + 1. */
  fillRect(dc, rc, hb) {
    if (hb > 0 && hb <= 31)
      this.fillColor(dc, rc.l, rc.t, rc.r, rc.b, this.sysColor(hb - 1));
    else this.gdi.fill(dc, rc.l, rc.t, rc.r, rc.b, hb);
  }

  /** FrameRect: a one-pixel border with a brush. */
  frameRect(dc, rc, hb) {
    if (rc.r <= rc.l || rc.b <= rc.t) return;
    this.fillRect(dc, { l: rc.l, t: rc.t, r: rc.r, b: rc.t + 1 }, hb);
    this.fillRect(dc, { l: rc.l, t: rc.b - 1, r: rc.r, b: rc.b }, hb);
    this.fillRect(dc, { l: rc.l, t: rc.t, r: rc.l + 1, b: rc.b }, hb);
    this.fillRect(dc, { l: rc.r - 1, t: rc.t, r: rc.r, b: rc.b }, hb);
  }

  /** DrawFocusRect: invert every other pixel of the border. */
  focusRect(dc, rc) {
    const g = this.gdi;
    const s = g.surface(dc);
    if (!s) return;
    const clip = g.clip(dc);
    const r = g.toSurf(dc, rc.l, rc.t, rc.r, rc.b);
    const inv = (x, y) => {
      for (const a of clip)
        if (
          x >= a.l &&
          x < a.r &&
          y >= a.t &&
          y < a.b &&
          x >= 0 &&
          y >= 0 &&
          x < s.w &&
          y < s.h
        ) {
          s.put(x, y, ~s.get(x, y) & 0xffffff);
          s.touch(x, y, x + 1, y + 1);
          return;
        }
    };
    for (let x = r.l; x < r.r; x++) {
      if (!((x + r.t) & 1)) inv(x, r.t);
      if (r.b - 1 > r.t && !((x + r.b - 1) & 1)) inv(x, r.b - 1);
    }
    for (let y = r.t + 1; y < r.b - 1; y++) {
      if (!((r.l + y) & 1)) inv(r.l, y);
      if (r.r - 1 > r.l && !((r.r - 1 + y) & 1)) inv(r.r - 1, y);
    }
  }

  /**
   * DrawEdge. Returns the rectangle left inside when BF_ADJUST is set.
   * @param {object} dc
   * @param {{l, t, r, b}} rc
   * @param {number} edge - BDR_* bits
   * @param {number} flags - BF_* bits
   */
  edge(dc, rc, edge, flags) {
    if (this.host.modern && !(flags & 0xc000))
      return this.host.modern.edge(dc, rc, edge, flags);
    let { l, t, r, b } = rc;
    const soft = flags & 0x1000;
    const e = edge & 0xf;
    const mono = flags & 0x8000;
    const flat = flags & 0x4000;
    let ltO = (soft ? EDGE_LT_OUTER_SOFT : EDGE_LT_OUTER)[e];
    let ltI = (soft ? EDGE_LT_INNER_SOFT : EDGE_LT_INNER)[e];
    let rbO = EDGE_RB_OUTER[e];
    let rbI = EDGE_RB_INNER[e];
    if (mono) {
      ltO = rbO = 6;
      ltI = rbI = -1;
    } else if (flat) {
      ltO = rbO = 16;
      ltI = rbI = flags & 0x800 ? 15 : -1;
    }
    const line = (ci, x0, y0, x1, y1) => {
      if (ci < 0) return;
      this.fillColor(dc, x0, y0, x1, y1, this.sysColor(ci));
    };
    const drawRing = (lt, rb) => {
      if (flags & 1) line(lt, l, t, l + 1, b);
      if (flags & 2) line(lt, l, t, r, t + 1);
      if (flags & 4) line(rb, r - 1, t, r, b);
      if (flags & 8) line(rb, l, b - 1, r, b);
    };
    if (ltO >= 0 || rbO >= 0) {
      drawRing(ltO, rbO);
    }
    const outer = ltO >= 0 || rbO >= 0 ? 1 : 0;
    if (outer) {
      if (flags & 1) l++;
      if (flags & 2) t++;
      if (flags & 4) r--;
      if (flags & 8) b--;
    }
    if (ltI >= 0 || rbI >= 0) {
      drawRing(ltI, rbI);
      if (flags & 1) l++;
      if (flags & 2) t++;
      if (flags & 4) r--;
      if (flags & 8) b--;
    }
    if (flags & 0x800 && l < r && t < b)
      this.fillColor(dc, l, t, r, b, this.sysColor(mono ? 5 : 15));
    return { l, t, r, b };
  }

  /** Draw a one-bit glyph centred in a rectangle. */
  glyph(dc, name, rc, color, dx = 0, dy = 0) {
    const rows = GLYPHS[name];
    const gw = rows[0].length;
    const gh = rows.length;
    const x0 = rc.l + ((rc.r - rc.l - gw) >> 1) + dx;
    const y0 = rc.t + ((rc.b - rc.t - gh) >> 1) + dy;
    for (let y = 0; y < gh; y++)
      for (let x = 0; x < gw; x++)
        if (rows[y][x] === '#')
          this.fillColor(dc, x0 + x, y0 + y, x0 + x + 1, y0 + y + 1, color);
  }

  /** A glyph drawn grey with a white shadow, as Windows draws disabled ones. */
  grayGlyph(dc, name, rc, dx = 0, dy = 0) {
    this.glyph(dc, name, rc, this.sysColor(20), dx + 1, dy + 1);
    this.glyph(dc, name, rc, this.sysColor(16), dx, dy);
  }

  /** A push button frame, raised or pushed. */
  buttonFrame(dc, rc, pushed, flat) {
    if (this.host.modern && !flat) {
      this.host.modern.button(dc, rc, { pushed });
      return;
    }
    if (flat) {
      this.edge(dc, rc, pushed ? 2 : 4, 0x800 | 15);
      return;
    }
    if (pushed) {
      this.fillColor(dc, rc.l, rc.t, rc.r, rc.b, this.sysColor(15));
      this.edge(dc, rc, 10, 15 | 0x4000);
    } else this.edge(dc, rc, 5, 15 | 0x800);
  }

  /**
   * DrawFrameControl.
   * @param {object} dc
   * @param {{l, t, r, b}} rc
   * @param {number} type - DFC_*
   * @param {number} state - DFCS_*
   */
  frameControl(dc, rc, type, state) {
    const inactive = state & 0x100;
    const pushed = state & 0x200;
    const checked = state & 0x400;
    const flat = state & 0x4000;
    const mono = state & 0x8000;
    const kind = state & 0xff;
    const modern = this.host.modern;
    if (modern && !mono) {
      const box = (n) => {
        const size = Math.min(rc.r - rc.l, rc.b - rc.t, n);
        const l = rc.l + ((rc.r - rc.l - size) >> 1);
        const t = rc.t + ((rc.b - rc.t - size) >> 1);
        return { l, t, r: l + size, b: t + size };
      };
      if (type === 4 && kind & 0x10) {
        modern.button(dc, rc, {
          pushed: pushed || checked,
          disabled: inactive,
        });
        return 1;
      }
      if (type === 4) {
        const st = {
          checked,
          indet: (kind & 0xf) === 8 || (kind & 0xf) === 9,
          disabled: inactive,
          pushed,
        };
        if ((kind & 0xf) === 4 || (kind & 0xf) === 6)
          modern.radio(dc, box(13), st);
        else modern.check(dc, box(13), st);
        return 1;
      }
      if (type === 3 && kind !== 8) {
        const dir =
          ['up', 'down', 'left', 'right', 'down', 'down'][kind] || 'down';
        // a drop-down's button sits on the white of its box
        modern.arrow(dc, rc, dir, { pushed, inactive, window: kind === 5 });
        return 1;
      }
      if (type === 1) {
        const g = ['close', 'min', 'max', 'restore', 'help'][kind] || 'close';
        modern.captionButton(dc, rc, g, { pushed, inactive });
        return 1;
      }
      if (type === 2) {
        const color = this.sysColor(inactive ? 17 : 7);
        if (kind === 1) modern.tick(dc, box(13), color);
        else if (kind === 2) {
          const b = box(6);
          modern.roundRect(dc, b, 3, color);
        } else modern.arrowGlyph(dc, rc, 'right', color, 3);
        return 1;
      }
    }
    if (type === 4) {
      if (kind & 0x10) {
        this.buttonFrame(dc, rc, pushed || checked, flat);
        return 1;
      }
      const size = Math.min(rc.r - rc.l, rc.b - rc.t, 13);
      const box = {
        l: rc.l + ((rc.r - rc.l - size) >> 1),
        t: rc.t + ((rc.b - rc.t - size) >> 1),
      };
      box.r = box.l + size;
      box.b = box.t + size;
      if ((kind & 0xf) === 4 || (kind & 0xf) === 6)
        return this.radio(dc, box, checked, inactive || pushed, flat || mono);
      if (flat || mono) this.frameRect(dc, box, this.gdi.stock[mono ? 4 : 2]);
      else this.edge(dc, box, 10, 15);
      const inner = { l: box.l + 2, t: box.t + 2, r: box.r - 2, b: box.b - 2 };
      if (flat || mono)
        Object.assign(inner, {
          l: box.l + 1,
          t: box.t + 1,
          r: box.r - 1,
          b: box.b - 1,
        });
      const indet = (kind & 0xf) === 8 || (kind & 0xf) === 9;
      this.fillColor(
        dc,
        inner.l,
        inner.t,
        inner.r,
        inner.b,
        this.sysColor(inactive || pushed ? 15 : 5)
      );
      if (checked || indet)
        this.glyph(
          dc,
          'check',
          inner,
          this.sysColor(inactive || indet ? 16 : 8)
        );
      return 1;
    }
    if (type === 3) {
      if (kind === 8) {
        this.glyph(dc, 'grip', rc, this.sysColor(16));
        return 1;
      }
      this.buttonFrame(dc, rc, pushed, flat);
      const g = ['up', 'down', 'left', 'right', 'down', 'down'][kind] || 'down';
      const shift = pushed ? 1 : 0;
      if (inactive) this.grayGlyph(dc, g, rc, shift, shift);
      else this.glyph(dc, g, rc, this.sysColor(18), shift, shift);
      return 1;
    }
    if (type === 1) {
      this.buttonFrame(dc, rc, pushed, flat);
      const g = ['close', 'min', 'max', 'restore', 'help'][kind] || 'close';
      const shift = pushed ? 1 : 0;
      const dy = g === 'min' ? 3 : 0;
      if (inactive) this.grayGlyph(dc, g, rc, shift, shift + dy);
      else this.glyph(dc, g, rc, this.sysColor(18), shift, shift + dy);
      return 1;
    }
    if (type === 2) {
      const g = ['right', 'check', 'bullet'][kind] || 'right';
      this.glyph(dc, g, rc, this.sysColor(inactive ? 16 : 7));
      return 1;
    }
    return 0;
  }

  /** A classic radio button, 12 pixels across. */
  radio(dc, box, checked, grey, flat) {
    const cx = box.l + 6;
    const cy = box.t + 6;
    for (let y = 0; y < 12; y++)
      for (let x = 0; x < 12; x++) {
        const dx = x - 5.5;
        const dy = y - 5.5;
        const d = Math.sqrt(dx * dx + dy * dy);
        const lt = x + y < 11;
        let c = -1;
        if (d >= 5 && d < 6.1) c = flat ? 16 : lt ? 16 : 20;
        else if (d >= 4 && d < 5) c = flat ? (grey ? 15 : 5) : lt ? 21 : 22;
        else if (d < 4) c = grey ? 15 : 5;
        if (c >= 0)
          this.fillColor(
            dc,
            box.l + x,
            box.t + y,
            box.l + x + 1,
            box.t + y + 1,
            this.sysColor(c)
          );
      }
    if (checked) {
      const col = this.sysColor(grey ? 16 : 8);
      this.fillColor(dc, cx - 2, cy - 1, cx + 2, cy + 1, col);
      this.fillColor(dc, cx - 1, cy - 2, cx + 1, cy + 2, col);
    }
    return 1;
  }

  /**
   * DrawText.
   * @returns {{height: number, rect: {l, t, r, b}}} rect is the measured box for DT_CALCRECT
   */
  text(dc, str, rc, fmt) {
    const g = this.gdi;
    const host = this.host;
    if (host.textFilter) str = host.textFilter(str);
    const font = host.obj(dc.font, 'font');
    const lf = font.lf;
    str = winCharsetText(str, lf.charset, lf.face);
    const fonts = host.fonts;
    const tm = fonts.metrics(lf);
    const lh = tm.height + (fmt & 0x200 ? tm.external : 0);
    const noPrefix = fmt & 0x800;
    const tabW = 8 * tm.ave;
    const width = rc.r - rc.l;
    // characters with an underline flag from '&' prefixes
    const toRuns = (s) => {
      const out = [];
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (!noPrefix && ch === '&') {
          if (s[i + 1] === '&') {
            out.push({ ch: '&', u: false });
            i++;
          } else if (i + 1 < s.length) {
            out.push({ ch: s[i + 1], u: !(fmt & 0x100000) });
            i++;
          }
          continue;
        }
        out.push({ ch, u: false });
      }
      return out;
    };
    const runWidth = (run, x0 = 0) => {
      let x = x0;
      for (const c of run)
        x +=
          c.ch === '\t' && fmt & 0x40
            ? tabW - (x % tabW || 0)
            : fonts.width(lf, c.ch);
      return x - x0;
    };
    let lines;
    if (fmt & 0x20) lines = [toRuns(str.replace(/\r\n|\r|\n/g, ' '))];
    else lines = str.split(/\r\n|\r|\n/).map(toRuns);
    if (fmt & 0x10 && !(fmt & 0x20)) {
      const wrapped = [];
      for (const line of lines) {
        let cur = [];
        let i = 0;
        if (!line.length) wrapped.push([]);
        while (i < line.length) {
          let j = i;
          while (j < line.length && line[j].ch === ' ') j++;
          let k = j;
          while (k < line.length && line[k].ch !== ' ') k++;
          const word = line.slice(i, k);
          const trial = cur.concat(word);
          if (cur.length && runWidth(trial) > width) {
            wrapped.push(cur);
            cur = line.slice(j, k);
          } else cur = trial;
          if (fmt & 0x2000 && runWidth(cur) > width && cur.length > 1) {
            let n = cur.length;
            while (n > 1 && runWidth(cur.slice(0, n)) > width) n--;
            wrapped.push(cur.slice(0, n));
            cur = cur.slice(n);
          }
          i = k;
        }
        if (cur.length || !line.length) wrapped.push(cur);
      }
      lines = wrapped.map((l) => {
        let e = l.length;
        while (e > 0 && l[e - 1].ch === ' ') e--;
        return l.slice(0, e);
      });
      if (!lines.length) lines = [[]];
    }
    const ellipsis = fmt & (0x8000 | 0x4000 | 0x40000);
    if (ellipsis)
      lines = lines.map((l) => {
        if (runWidth(l) <= width) return l;
        const dots = [
          { ch: '.', u: false },
          { ch: '.', u: false },
          { ch: '.', u: false },
        ];
        let n = l.length;
        while (n > 0 && runWidth(l.slice(0, n).concat(dots)) > width) n--;
        return l.slice(0, n).concat(dots);
      });
    const widths = lines.map((l) => runWidth(l));
    const maxW = widths.length ? Math.max(...widths) : 0;
    const total = lines.length * lh;
    if (fmt & 0x400) {
      const out = {
        l: rc.l,
        t: rc.t,
        r: fmt & 0x10 ? rc.l + Math.max(maxW, 0) : rc.l + maxW,
        b: rc.t + total,
      };
      if (fmt & 0x10 && maxW > width) out.r = rc.l + maxW;
      return { height: total, rect: out };
    }
    let y = rc.t;
    if (fmt & 0x20) {
      if (fmt & 4) y = rc.t + Math.floor((rc.b - rc.t - lh) / 2);
      else if (fmt & 8) y = rc.b - lh;
    }
    const clip = fmt & 0x100 ? null : rc;
    const saveMode = dc.bkMode;
    for (let n = 0; n < lines.length; n++) {
      const line = lines[n];
      const w = widths[n];
      let x = rc.l;
      if (fmt & 1) x = rc.l + Math.floor((width - w) / 2);
      else if (fmt & 2) x = rc.r - w;
      let pos = x;
      const segs = [];
      let cur = '';
      let curX = pos;
      for (const c of line) {
        if (c.ch === '\t' && fmt & 0x40) {
          if (cur) segs.push({ s: cur, x: curX });
          const adv = tabW - ((pos - x) % tabW || 0);
          pos += adv;
          cur = '';
          curX = pos;
          continue;
        }
        if (c.u) segs.push({ under: true, x: pos, w: fonts.width(lf, c.ch) });
        cur += c.ch;
        pos += fonts.width(lf, c.ch);
      }
      if (cur) segs.push({ s: cur, x: curX });
      for (const sg of segs)
        if (sg.s !== undefined) g.text(dc, sg.x, y, sg.s, { clipRect: clip });
      for (const sg of segs)
        if (sg.under) {
          const uy = y + tm.ascent + 1;
          const s = g.surface(dc);
          let cl = g.clip(dc);
          if (clip)
            cl = rgnAndRect(cl, g.toSurf(dc, clip.l, clip.t, clip.r, clip.b));
          if (s)
            rasterFill(
              s,
              cl,
              g.toSurf(dc, sg.x, uy, sg.x + sg.w, uy + 1),
              solidColor(g.rgb(dc.textColor))
            );
        }
      y += lh;
    }
    dc.bkMode = saveMode;
    let height = total;
    if (fmt & 0x20 && fmt & (4 | 8)) height = y - rc.t;
    return { height, rect: rc };
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32Draw, GLYPHS };
