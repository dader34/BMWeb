/**
 * @file The modern look for the Windows layer, after Windows 11: its system
 * colours and how it draws frames, buttons, boxes, scroll bars and menus.
 * Every size stays that of the classic look, so windows keep their layout.
 * Shapes are drawn smooth into a surface's sharper copy.
 */

/** System colours by COLOR_* index, as COLORREF (0xBBGGRR). */
// none may equal a colour the program sets itself (it fills its grid 0xf0f0f0)
const WIN_MODERN_COLORS = [
  0xf2f2f2, 0xa56e3a, 0xf3f3f3, 0xf3f3f3, 0xf9f9f9, 0xffffff, 0xc8c8c8,
  0x1a1a1a, 0x1a1a1a, 0x1a1a1a, 0xf3f3f3, 0xf3f3f3, 0xababab, 0xc06700,
  0xffffff, 0xf3f3f3, 0xd5d5d5, 0x9d9d9d, 0x1a1a1a, 0x8a8a8a, 0xfbfbfb,
  0xc8c8c8, 0xf3f3f3, 0x1a1a1a, 0xffffff, 0xb5b5b5, 0xc06700, 0xf3f3f3,
  0xf3f3f3, 0xc06700, 0xf3f3f3,
];

/** The look's own colours, as COLORREF. */
const WIN_MODERN = {
  accent: 0xc06700,
  accentDown: 0xa15600,
  onAccent: 0xffffff,
  control: 0xfdfdfd,
  controlDown: 0xf3f3f3,
  controlLine: 0xd6d6d6,
  controlBottom: 0xb7b7b7,
  line: 0xd0d0d0,
  softLine: 0xe3e3e3,
  frame: 0xbcbcbc,
  ink: 0x1a1a1a,
  muted: 0x8a8a8a,
  dim: 0xb0b0b0,
  track: 0xf7f7f7,
  thumb: 0x8f8f8f,
  thumbDown: 0x6b6b6b,
  hover: 0xeaeaea,
  hoverDown: 0xdedede,
  close: 0x1c2bc4,
  radius: 4,
  /** corner radius of top-level windows */
  windowRadius: 8,
};

/** The dark look's system colours, in the same order. */
// none is pure white or black, or a colour a program sets itself (0xf0f0f0):
// a page may show those differently (host.lookColor)
const WIN_DARK_COLORS = [
  0x2b2b2b, 0x1a1a1a, 0x202020, 0x202020, 0x2c2c2c, 0x1e1e1e, 0x4a4a4a,
  0xeeeeee, 0xeeeeee, 0xeeeeee, 0x202020, 0x202020, 0x181818, 0xc06700,
  0xfefefe, 0x202020, 0x3a3a3a, 0x7a7a7a, 0xeeeeee, 0x9a9a9a, 0x2a2a2a,
  0x3b3b3b, 0x212121, 0xeeeeee, 0x2c2c2c, 0x5a5a5a, 0xffcd60, 0x222222,
  0x232323, 0xc06700, 0x242424,
];

/** The modern look's own colours, light and dark; WIN_MODERN holds the ones in use. */
const WIN_MODERN_LIGHT = { ...WIN_MODERN };
const WIN_MODERN_DARK = {
  ...WIN_MODERN,
  onAccent: 0xfefefe,
  control: 0x2d2d2d,
  controlDown: 0x272727,
  controlLine: 0x3d3d3d,
  controlBottom: 0x484848,
  line: 0x3d3d3d,
  softLine: 0x2e2e2e,
  frame: 0x454545,
  ink: 0xeeeeee,
  muted: 0x9a9a9a,
  dim: 0x5c5c5c,
  track: 0x262626,
  thumb: 0x8a8a8a,
  thumbDown: 0xa8a8a8,
  hover: 0x303030,
  hoverDown: 0x383838,
};

/**
 * For each of a corner's rows, from the outermost in, how many pixels lie
 * partly outside a circle of radius `r`.
 */
function winModernCornerCut(r) {
  const out = [];
  for (let i = 0; i < r; i++) {
    let e = 0;
    while (e < r && (r - e) * (r - e) + (r - i) * (r - i) > r * r) e++;
    out.push(e);
  }
  return out;
}

const winModernClamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Signed distance from a point to a rounded rectangle; negative inside. */
function winModernRoundDist(x, y, rc, r) {
  const cx = (rc.l + rc.r) / 2;
  const cy = (rc.t + rc.b) / 2;
  const hx = (rc.r - rc.l) / 2 - r;
  const hy = (rc.b - rc.t) / 2 - r;
  const qx = Math.abs(x - cx) - hx;
  const qy = Math.abs(y - cy) - hy;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Distance from a point to a line segment. */
function winModernSegDist(x, y, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const k = len ? winModernClamp(((x - a[0]) * dx + (y - a[1]) * dy) / len) : 0;
  const px = a[0] + k * dx - x;
  const py = a[1] + k * dy - y;
  return Math.sqrt(px * px + py * py);
}

class Win32Modern {
  /**
   * @param {Win32Host} host
   */
  constructor(host) {
    this.host = host;
  }

  get gdi() {
    return this.host.gdi;
  }

  /**
   * Paint a colour where `cover(x, y)` says, at the surface's sharper scale.
   * @param {object} dc
   * @param {{l, t, r, b}} rc - bounds, logical
   * @param {(x: number, y: number) => number} cover - 0..1 at a logical point
   * @param {number} color
   */
  shape(dc, rc, cover, color) {
    const g = this.gdi;
    const s = g.surface(dc);
    if (!s || rc.r <= rc.l || rc.b <= rc.t) return;
    const sr = g.toSurf(dc, rc.l, rc.t, rc.r, rc.b);
    const ox = sr.l - rc.l;
    const oy = sr.t - rc.t;
    const k = RgbSurface.scale;
    const c = color & 0xffffff;
    // a bitmap with no sharper copy takes the pixels the shape mostly covers
    if (!s.px) {
      for (const cl of g.clip(dc)) {
        const a = rcAnd(cl, sr);
        if (!a) continue;
        for (let y = Math.max(a.t, 0); y < Math.min(a.b, s.h); y++)
          for (let x = Math.max(a.l, 0); x < Math.min(a.r, s.w); x++)
            if (cover(x - ox + 0.5, y - oy + 0.5) >= 0.5) s.put(x, y, c);
      }
      return;
    }
    const mix = (d, a) => {
      if (a >= 1) return c;
      const na = 1 - a;
      return (
        Math.round((d & 0xff) * na + (c & 0xff) * a) |
        (Math.round(((d >> 8) & 0xff) * na + ((c >> 8) & 0xff) * a) << 8) |
        (Math.round(((d >> 16) & 0xff) * na + ((c >> 16) & 0xff) * a) << 16)
      );
    };
    const alphas = new Float64Array(k * k);
    for (const cl of g.clip(dc)) {
      const a = rcAnd(cl, sr);
      if (!a) continue;
      const l = Math.max(a.l, 0);
      const t = Math.max(a.t, 0);
      const r = Math.min(a.r, s.w);
      const b = Math.min(a.b, s.h);
      if (l >= r || t >= b) continue;
      // only the pixels the shape covers change; the sharper copy elsewhere stays
      const keep = s.keepFine;
      s.keepFine = true;
      s.touch(l, t, r, b);
      s.keepFine = keep;
      s.forgetText(l, t, r, b);
      s.refine();
      const W = s.w * k;
      for (let y = t; y < b; y++)
        for (let x = l; x < r; x++) {
          const i = y * s.w + x;
          const at = y * k * W + x * k;
          let sum = 0;
          for (let dy = 0; dy < k; dy++)
            for (let dx = 0; dx < k; dx++)
              sum += alphas[dy * k + dx] = cover(
                x - ox + (dx + 0.5) / k,
                y - oy + (dy + 0.5) / k
              );
          if (sum <= 0) continue;
          if (!s.fine[i]) {
            const v = s.px[i];
            for (let dy = 0; dy < k; dy++)
              s.hi.fill(v, at + dy * W, at + dy * W + k);
            s.fine[i] = 1;
          }
          for (let dy = 0; dy < k; dy++)
            for (let dx = 0; dx < k; dx++) {
              const al = alphas[dy * k + dx];
              if (al > 0)
                s.hi[at + dy * W + dx] = mix(s.hi[at + dy * W + dx], al);
            }
          s.px[i] = mix(s.px[i], sum / (k * k));
        }
    }
  }

  /** Coverage of a shape from its signed distance, smoothed over a sharper pixel. */
  static edge(d) {
    return winModernClamp(0.5 - d * RgbSurface.scale);
  }

  /** A filled rounded rectangle. */
  roundRect(dc, rc, r, color) {
    this.shape(
      dc,
      rc,
      (x, y) => Win32Modern.edge(winModernRoundDist(x, y, rc, r)),
      color
    );
  }

  /** A rounded outline `width` wide, inside the rectangle. */
  roundFrame(dc, rc, r, color, width = 1) {
    const inner = {
      l: rc.l + width,
      t: rc.t + width,
      r: rc.r - width,
      b: rc.b - width,
    };
    const ri = Math.max(0, r - width);
    this.shape(
      dc,
      rc,
      (x, y) =>
        Win32Modern.edge(winModernRoundDist(x, y, rc, r)) -
        Win32Modern.edge(winModernRoundDist(x, y, inner, ri)),
      color
    );
  }

  /** Lines through points, `width` wide, in logical coordinates. */
  lines(dc, pts, width, color) {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const pad = width + 1;
    const rc = {
      l: Math.floor(Math.min(...xs) - pad),
      t: Math.floor(Math.min(...ys) - pad),
      r: Math.ceil(Math.max(...xs) + pad),
      b: Math.ceil(Math.max(...ys) + pad),
    };
    this.shape(
      dc,
      rc,
      (x, y) => {
        let d = Infinity;
        for (let i = 1; i < pts.length; i++)
          d = Math.min(d, winModernSegDist(x, y, pts[i - 1], pts[i]));
        return Win32Modern.edge(d - width / 2);
      },
      color
    );
  }

  /** A filled triangle pointing up, down, left or right, centred in a rectangle. */
  arrowGlyph(dc, rc, dir, color, size = 4) {
    const cx = (rc.l + rc.r) / 2;
    const cy = (rc.t + rc.b) / 2;
    const h = size / 2;
    const pts = {
      up: [
        [cx - size, cy + h],
        [cx, cy - h],
        [cx + size, cy + h],
      ],
      down: [
        [cx - size, cy - h],
        [cx, cy + h],
        [cx + size, cy - h],
      ],
      left: [
        [cx + h, cy - size],
        [cx - h, cy],
        [cx + h, cy + size],
      ],
      right: [
        [cx - h, cy - size],
        [cx + h, cy],
        [cx - h, cy + size],
      ],
    }[dir];
    this.lines(dc, pts, 1.3, color);
  }

  /** A tick mark inside a box. */
  tick(dc, box, color) {
    const w = box.r - box.l;
    const h = box.b - box.t;
    this.lines(
      dc,
      [
        [box.l + w * 0.24, box.t + h * 0.52],
        [box.l + w * 0.42, box.t + h * 0.7],
        [box.l + w * 0.76, box.t + h * 0.32],
      ],
      1.4,
      color
    );
  }

  /**
   * DrawEdge in the modern look: one hairline where the classic look draws
   * its outer edge, the inner one in the colour behind it. Returns what
   * DrawEdge returns.
   */
  edge(dc, rc, edge, flags) {
    let { l, t, r, b } = rc;
    const fill = (c, x0, y0, x1, y1) =>
      this.host.user.draw.fillColor(dc, x0, y0, x1, y1, c);
    const ring = (c) => {
      if (flags & 1) fill(c, l, t, l + 1, b);
      if (flags & 2) fill(c, l, t, r, t + 1);
      if (flags & 4) fill(c, r - 1, t, r, b);
      if (flags & 8) fill(c, l, b - 1, r, b);
      if (flags & 1) l++;
      if (flags & 2) t++;
      if (flags & 4) r--;
      if (flags & 8) b--;
    };
    const e = edge & 0xf;
    const sunken = e === 10 || e === 2 || e === 8;
    if (e & 3) ring(e === 6 || e === 9 ? WIN_MODERN.softLine : WIN_MODERN.line);
    if (e & 0xc) ring(WIN_SYSCOLORS[sunken ? 5 : 15]);
    if (flags & 0x800 && l < r && t < b) fill(WIN_SYSCOLORS[15], l, t, r, b);
    return { l, t, r, b };
  }

  /**
   * A push button. Returns the colour its text takes.
   * @param {{pushed?: boolean, def?: boolean, disabled?: boolean, radius?: number}} st
   */
  button(dc, rc, st = {}) {
    const R = st.radius || WIN_MODERN.radius;
    const face = WIN_SYSCOLORS[15];
    this.host.user.draw.fillColor(dc, rc.l, rc.t, rc.r, rc.b, face);
    if (st.def && !st.disabled) {
      this.roundRect(
        dc,
        rc,
        R,
        st.pushed ? WIN_MODERN.accentDown : WIN_MODERN.accent
      );
      return WIN_MODERN.onAccent;
    }
    this.roundRect(
      dc,
      rc,
      R,
      st.disabled ? WIN_MODERN.controlDown : WIN_MODERN.controlBottom
    );
    const body = {
      l: rc.l,
      t: rc.t,
      r: rc.r,
      b: rc.b - (st.pushed || st.disabled ? 0 : 1),
    };
    this.roundRect(dc, body, R, WIN_MODERN.controlLine);
    const inner = { l: rc.l + 1, t: rc.t + 1, r: rc.r - 1, b: rc.b - 1 };
    this.roundRect(
      dc,
      inner,
      R - 1,
      st.pushed
        ? WIN_MODERN.controlDown
        : st.disabled
          ? face
          : WIN_MODERN.control
    );
    return st.disabled
      ? WIN_SYSCOLORS[17]
      : st.pushed
        ? WIN_MODERN.muted
        : WIN_MODERN.ink;
  }

  /** A check box, 13 pixels across. */
  check(dc, box, st = {}) {
    const on = st.checked || st.indet;
    if (on && !st.disabled) this.roundRect(dc, box, 3, WIN_MODERN.accent);
    else if (on) this.roundRect(dc, box, 3, WIN_MODERN.dim);
    else {
      this.roundRect(
        dc,
        box,
        3,
        st.disabled ? WIN_MODERN.dim : WIN_MODERN.muted
      );
      const inner = { l: box.l + 1, t: box.t + 1, r: box.r - 1, b: box.b - 1 };
      this.roundRect(
        dc,
        inner,
        2,
        st.pushed ? WIN_MODERN.controlDown : WIN_MODERN.control
      );
    }
    if (st.indet) {
      const y = (box.t + box.b) / 2;
      this.lines(
        dc,
        [
          [box.l + 3.5, y],
          [box.r - 3.5, y],
        ],
        1.4,
        WIN_MODERN.onAccent
      );
    } else if (st.checked) this.tick(dc, box, WIN_MODERN.onAccent);
  }

  /** A radio button, 13 pixels across. */
  radio(dc, box, st = {}) {
    const R = (box.r - box.l) / 2;
    if (st.checked) {
      this.roundRect(
        dc,
        box,
        R,
        st.disabled ? WIN_MODERN.dim : WIN_MODERN.accent
      );
      const d = 3.5;
      const dot = { l: box.l + d, t: box.t + d, r: box.r - d, b: box.b - d };
      this.roundRect(dc, dot, (dot.r - dot.l) / 2, WIN_MODERN.onAccent);
      return;
    }
    this.roundRect(dc, box, R, st.disabled ? WIN_MODERN.dim : WIN_MODERN.muted);
    const inner = { l: box.l + 1, t: box.t + 1, r: box.r - 1, b: box.b - 1 };
    this.roundRect(
      dc,
      inner,
      R - 1,
      st.pushed ? WIN_MODERN.controlDown : WIN_MODERN.control
    );
  }

  /** A caption button: minimise, maximise, restore, close or help. */
  captionButton(dc, rc, kind, st = {}) {
    const close = kind === 'close';
    if (st.pushed)
      this.host.user.draw.fillColor(
        dc,
        rc.l,
        rc.t,
        rc.r,
        rc.b,
        close ? WIN_MODERN.close : WIN_MODERN.hoverDown
      );
    const color =
      st.pushed && close
        ? 0xffffff
        : st.inactive
          ? WIN_MODERN.dim
          : WIN_MODERN.ink;
    const cx = Math.round((rc.l + rc.r) / 2) - 0.5;
    const cy = Math.round((rc.t + rc.b) / 2) - 0.5;
    const s = 3.5;
    const w = 1;
    if (kind === 'close') {
      this.lines(
        dc,
        [
          [cx - s, cy - s],
          [cx + s, cy + s],
        ],
        w,
        color
      );
      this.lines(
        dc,
        [
          [cx + s, cy - s],
          [cx - s, cy + s],
        ],
        w,
        color
      );
    } else if (kind === 'min')
      this.lines(
        dc,
        [
          [cx - s, cy + 0.5],
          [cx + s, cy + 0.5],
        ],
        w,
        color
      );
    else if (kind === 'max')
      this.roundFrame(
        dc,
        { l: cx - s, t: cy - s, r: cx + s + 1, b: cy + s + 1 },
        1.5,
        color,
        w
      );
    else if (kind === 'restore') {
      this.roundFrame(
        dc,
        { l: cx - s, t: cy - s + 2, r: cx + s - 1, b: cy + s + 1 },
        1.5,
        color,
        w
      );
      this.lines(
        dc,
        [
          [cx - s + 2, cy - s + 0.5],
          [cx + s + 0.5, cy - s + 0.5],
          [cx + s + 0.5, cy + s - 2],
        ],
        w,
        color
      );
    } else this.host.user.draw.glyph(dc, 'help', rc, color);
  }

  /** A scroll bar or drop-down arrow: no frame, a small triangle. */
  arrow(dc, rc, dir, st = {}) {
    this.host.user.draw.fillColor(
      dc,
      rc.l,
      rc.t,
      rc.r,
      rc.b,
      st.pushed
        ? WIN_MODERN.hoverDown
        : st.track
          ? WIN_MODERN.track
          : WIN_SYSCOLORS[st.window ? 5 : 15]
    );
    this.arrowGlyph(
      dc,
      rc,
      dir,
      st.inactive
        ? WIN_MODERN.dim
        : st.pushed
          ? WIN_MODERN.ink
          : WIN_MODERN.muted,
      st.size || 3
    );
  }

  /**
   * A scroll bar's track and thumb.
   * @param {{l, t, r, b}} track - between the arrows
   * @param {{l, t, r, b}|null} thumb
   */
  scrollBar(dc, rc, track, thumb, vert, st = {}) {
    const draw = this.host.user.draw;
    draw.fillColor(dc, track.l, track.t, track.r, track.b, WIN_MODERN.track);
    if (!thumb) return;
    const w = 6;
    const pill = vert
      ? {
          l: (rc.l + rc.r) / 2 - w / 2,
          t: thumb.t + 1,
          r: (rc.l + rc.r) / 2 + w / 2,
          b: thumb.b - 1,
        }
      : {
          l: thumb.l + 1,
          t: (rc.t + rc.b) / 2 - w / 2,
          r: thumb.r - 1,
          b: (rc.t + rc.b) / 2 + w / 2,
        };
    this.roundRect(
      dc,
      pill,
      w / 2,
      st.pushed ? WIN_MODERN.thumbDown : WIN_MODERN.thumb
    );
  }

  /** A window frame: the border colour outside, the face inside. */
  frame(dc, rc, width) {
    const draw = this.host.user.draw;
    for (let i = 0; i < width; i++) {
      const c = i === 0 ? WIN_MODERN.frame : WIN_SYSCOLORS[15];
      const r = { l: rc.l + i, t: rc.t + i, r: rc.r - i, b: rc.b - i };
      draw.fillColor(dc, r.l, r.t, r.r, r.t + 1, c);
      draw.fillColor(dc, r.l, r.b - 1, r.r, r.b, c);
      draw.fillColor(dc, r.l, r.t, r.l + 1, r.b, c);
      draw.fillColor(dc, r.r - 1, r.t, r.r, r.b, c);
    }
  }

  /** A group box outline, rounded. */
  group(dc, rc) {
    this.roundFrame(dc, rc, WIN_MODERN.radius, WIN_MODERN.softLine);
  }

  /** The highlight behind a menu bar item or a popup row. */
  menuHighlight(dc, rc, open) {
    this.roundRect(
      dc,
      rc,
      WIN_MODERN.radius,
      open ? WIN_MODERN.hoverDown : WIN_MODERN.hover
    );
  }

  /** A popup menu's background and outline. */
  popup(dc, w, h) {
    const draw = this.host.user.draw;
    draw.fillColor(dc, 0, 0, w, h, WIN_SYSCOLORS[4]);
    for (const [x0, y0, x1, y1] of [
      [0, 0, w, 1],
      [0, h - 1, w, h],
      [0, 0, 1, h],
      [w - 1, 0, w, h],
    ])
      draw.fillColor(dc, x0, y0, x1, y1, WIN_MODERN.line);
  }
}

/**
 * Pick the look before anything draws: 'modern', 'dark' (the modern look
 * in dark colours), or the classic one.
 * @param {Win32Host} host
 * @param {string} [look]
 */
function win32Look(host, look) {
  const dark = look === 'dark';
  const modern = dark || look === 'modern';
  host.look = dark ? 'dark' : modern ? 'modern' : 'classic';
  win32LookColors(host.look);
  host.modern = modern ? new Win32Modern(host) : null;
}

/** @private Put a look's colours in the shared tables. */
function win32LookColors(look) {
  if (!win32Look.classic) win32Look.classic = WIN_SYSCOLORS.slice();
  const colors =
    look === 'dark'
      ? WIN_DARK_COLORS
      : look === 'modern'
        ? WIN_MODERN_COLORS
        : win32Look.classic;
  for (let i = 0; i < colors.length; i++) WIN_SYSCOLORS[i] = colors[i];
  Object.assign(
    WIN_MODERN,
    look === 'dark' ? WIN_MODERN_DARK : WIN_MODERN_LIGHT
  );
  win32Look.now = look;
}

/**
 * Make a program's look the one in use. The colour tables are shared by
 * every program on the page, so each takes them back before it runs or draws.
 * @param {Win32Host} host
 */
function win32LookUse(host) {
  if (host.look && win32Look.now !== host.look) win32LookColors(host.look);
}

/** WM_SYSCOLORCHANGE. */
const WM_SYSCOLORCHANGE = 0x15;

/** System colour indexes, most used first: a colour is taken as the first index that has it. */
const WIN_LOOK_ORDER = [
  15, 5, 8, 18, 7, 9, 14, 13, 16, 20, 21, 22, 17, 12, 6, 10, 11, 2, 3, 26, 27,
  28, 29, 30, 4, 0, 19, 23, 24, 25, 1,
];

/**
 * Change look while the program runs: new system colours, the program's
 * brushes and pens made from system colours recoloured, its own pictures'
 * face colour too, then everything redrawn.
 * @param {Win32Host} host
 * @param {string} look - 'modern', 'dark' or 'classic'
 */
function win32SwitchLook(host, look) {
  if (look !== 'modern' && look !== 'dark') look = 'classic';
  win32LookUse(host);
  if (host.look === look) return;
  const before = WIN_SYSCOLORS.slice();
  win32Look(host, look);
  const faceOld = before[15];
  const faceNew = WIN_SYSCOLORS[15];
  const swap = (arr) => {
    for (let i = 0; i < arr.length; i++)
      if ((arr[i] & 0xffffff) === faceOld) arr[i] = faceNew;
  };
  for (const o of host.handles.values()) {
    if (o.kind === 'brush' || o.kind === 'pen') {
      // the system colour it was made from, found once, kept for later switches
      if (o.sys === undefined)
        o.sys = WIN_LOOK_ORDER.find((i) => before[i] === o.color >>> 0) ?? -1;
      if (o.sys >= 0) o.color = WIN_SYSCOLORS[o.sys];
    } else if (
      o.kind === 'bitmap' &&
      o.surface &&
      o.surface.px &&
      !o.surface.mono
    ) {
      swap(o.surface.px);
      if (o.surface.hi) swap(o.surface.hi);
    }
  }
  const user = host.user;
  if (user) {
    user.sysBrushes.forEach((h, i) => {
      const b = host.obj(h);
      if (b) b.color = WIN_SYSCOLORS[i];
    });
    const cf = host.obj(user.captionFont);
    if (cf) cf.lf.weight = host.modern ? 400 : 700;
  }
  for (const fn of host.onLook || []) fn(look);
  const wm = host.wm;
  // programs that keep copies of the colours read them again
  for (const w of wm.desktop.children)
    if (!w.destroyed) wm.post(w.hwnd, WM_SYSCOLORCHANGE, 0, 0);
  wm.changed();
  const all = (w) => {
    if (w !== wm.desktop && wm.visible(w)) {
      wm.invalidate(w, null, true, false);
      if (user) user.ncPaint(w, wm.active === wm.topLevel(w));
    }
    for (const c of w.children) all(c);
  };
  all(wm.desktop);
  wm.present();
  wm.wake();
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    Win32Modern,
    win32Look,
    win32SwitchLook,
    win32LookUse,
    winModernCornerCut,
    winModernRoundDist,
    WIN_MODERN,
    WIN_MODERN_COLORS,
  };
