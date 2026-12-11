/**
 * @file Runs the original Tool32 (EDIABAS Toolset 32) in the Web32 screen:
 * its own code and Microsoft's Visual Basic runtime on the x86 engine, its
 * windows on a canvas, its jobs answered by BMWeb's EDIABAS.
 *
 * - The program pack carries the program and the runtime files; without it
 *   BMWeb's own Web32 is shown.
 * - Every ECU description file BMWeb has is listed in the program's ECU
 *   folder; the program's Open dialog picks from them.
 * - The program's settings file is kept in the browser.
 */

/* exported tool32Program, showTool32Program, tool32Unpack, tool32WebBackend */

/** The program pack's path under the data root. */
const TOOL32_PROGRAM_REL = 'tool32/program-4.0.3.bin.gz';
/** Where the browser keeps the program's settings file. */
const TOOL32_PROGRAM_INI_STORE = 'bmweb.tool32.program.ini';
/** Instructions between yields to the page. */
const TOOL32_PROGRAM_SLICE = 3000000;
/** Window class of the program's main window. */
const TOOL32_PROGRAM_MAIN = 'ThunderRT6MDIForm';
/** Smallest and largest screen the program is given, in pixels. */
const TOOL32_PROGRAM_SCREEN = { minW: 800, minH: 560, maxW: 2560, maxH: 1600 };
/** Wait after the program's last write to a saved file before downloading it. */
const TOOL32_PROGRAM_SAVE_MS = 400;
/** Where the program's Save dialogs write, and where a file of the user's own is put. */
const TOOL32_PROGRAM_SAVE_DIR = 'C:\\EDIABAS';

/**
 * The program's texts as BMWeb shows them.
 * @param {string} s
 * @returns {string}
 */
const tool32Text = (s) =>
  s.replace(/EDIABAS(?=\s*Tool ?set)/gi, 'BMWeb').replace(/^BMW AG$/, 'BMWeb');

/**
 * Colours the program sets itself, as the dark look shows them (COLORREF):
 * black text, white boxes, the pale yellow of its hint boxes, the blue of
 * its headline.
 */
const TOOL32_DARK_COLORS = new Map([
  [0x000000, 0xf0f0f0],
  [0xffffff, 0x1e1e1e],
  [0xc0ffff, 0x1f3a3a],
  [0xe1ffff, 0x1f3a3a],
  [0xff0000, 0xffb45c],
]);
/** The accent on the dark look, lighter than on the light one (COLORREF). */
const TOOL32_ACCENT_DARK = 0xffb45c;

/**
 * A COLORREF as a CSS colour.
 * @param {number} c
 * @returns {string}
 */
const tool32Css = (c) =>
  `rgb(${c & 0xff},${(c >> 8) & 0xff},${(c >> 16) & 0xff})`;

/** Today's fonts for the program's text, off the classic look. */
const TOOL32_FONTS = {
  sans: "system-ui, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif",
  mono: "ui-monospace, 'SF Mono', Menlo, Consolas, 'Courier New', monospace",
  /** fonts this tall or taller are headlines */
  headline: 24,
};
/** The headline's blue, as the modern look shows it (COLORREF). */
const TOOL32_HEADLINE = { own: 0xff0000, modern: 0xc06700 };
/** System colours of raised and sunken edges: btnShadow, btnHighlight, 3dDkShadow, 3dLight. */
const TOOL32_EDGE_COLORS = { outer: [16, 20], inner: [21, 22] };

/** The colour the program paints its own windows (COLORREF). */
const TOOL32_OWN_FACE = 0xc0c0c0;
/**
 * Picture boxes BMWeb paints over, by their size: the two brand logos' box
 * goes blank, the language flag gives way to the logo (`logo`: its size).
 */
const TOOL32_LOGO_BOXES = [
  { w: 71, h: 85 },
  { w: 33, h: 25, logo: { w: 92, h: 22 } },
];
/** The header band is at least this tall; the toolbar above it is not. */
const TOOL32_HEADER_MIN_H = 60;
/** Where the toolbar's help button starts, inside the toolbar. */
const TOOL32_HELP_BUTTON = { x: 362, y: 2 };
/** The picture shown in their place. */
const TOOL32_LOGO_SRC = 'img/e46fanatics.png';

/**
 * The files in a program pack.
 * @param {Uint8Array} gz - The pack as fetched.
 * @returns {Object<string, Uint8Array>} Bytes by file name.
 */
function tool32Unpack(gz) {
  const pack = fflate.gunzipSync(gz);
  const view = new DataView(pack.buffer, pack.byteOffset, pack.byteLength);
  const headLen = view.getUint32(0, true);
  const head = JSON.parse(
    new TextDecoder().decode(pack.subarray(4, 4 + headLen))
  );
  const out = {};
  let at = 4 + headLen;
  for (const f of head.files) {
    out[f.name] = pack.subarray(at, at + f.size);
    at += f.size;
  }
  return out;
}

/**
 * BMWeb's EDIABAS as the job bridge sees it: the exported description of
 * each ECU file, and jobs run over the cable.
 * @returns {Tool32Backend}
 */
function tool32WebBackend() {
  const get = (sgbd, rest) =>
    api(`/api/ecu/${encodeURIComponent(sgbd.toLowerCase())}/${rest}`);
  const job = (name) => encodeURIComponent(name.toUpperCase());
  /** Job records by file: name, and the comment where the build has one. */
  const jobLists = new Map();
  const jobsOf = async (sgbd) => {
    const key = sgbd.toLowerCase();
    if (!jobLists.has(key)) {
      let list;
      try {
        const got = await get(sgbd, 'jobs');
        const rows = Array.isArray(got) ? got : (got && got.jobs) || [];
        list = rows
          .map((j) => (typeof j === 'string' ? { name: j } : j))
          .filter((j) => j && j.name);
        // an archive without a job list is a file BMWeb does not have
        if (!list.length) list = null;
      } catch {
        list = null;
      }
      jobLists.set(key, list);
    }
    return jobLists.get(key);
  };
  /** A file's tables as exported: their names, or all of them by name. */
  const tableSets = new Map();
  const tablesOf = (sgbd) => {
    const key = sgbd.toLowerCase();
    if (!tableSets.has(key))
      tableSets.set(
        key,
        get(sgbd, 'tables').then(
          (got) => got || [],
          () => []
        )
      );
    return tableSets.get(key);
  };
  return {
    jobs: async (sgbd) => {
      const list = await jobsOf(sgbd);
      return list && list.map((j) => j.name);
    },
    comments: async (sgbd, name) => {
      const list = (await jobsOf(sgbd)) || [];
      const j = list.find((x) => x.name.toUpperCase() === name.toUpperCase());
      const c = j && j.comment;
      return Array.isArray(c) ? c : c ? String(c).split(/\r?\n/) : [];
    },
    results: async (sgbd, name) => {
      const got = await get(sgbd, `results/${job(name)}`).catch(() => []);
      const rows = Array.isArray(got) ? got : (got && got.results) || [];
      return rows
        .map((r) => {
          if (typeof r !== 'string')
            return { name: r.name, type: r.type, comment: r.comment };
          const cut = r.indexOf(' : ');
          return cut < 0
            ? { name: r.trim() }
            : { name: r.slice(0, cut).trim(), comment: r.slice(cut + 3) };
        })
        .filter((r) => r.name);
    },
    args: async (sgbd, name) => {
      const got = await get(sgbd, `arguments/${job(name)}`).catch(() => null);
      const rows = Array.isArray(got) ? got : (got && got.arguments) || [];
      return rows.map((a) => ({
        name: a.ARG || a.name || '',
        type: a.ARGTYPE || a.type || 'string',
        comments:
          a.comments ||
          Object.keys(a)
            .filter((k) => /^ARGCOMMENT\d+$/.test(k))
            .sort((x, y) => Number(x.slice(10)) - Number(y.slice(10)))
            .map((k) => a[k]),
      }));
    },
    tables: async (sgbd) => {
      const got = await tablesOf(sgbd);
      return Array.isArray(got) ? got : Object.keys(got);
    },
    table: async (sgbd, name) => {
      // the export keeps a file's tables together, rows keyed by column
      const all = await tablesOf(sgbd);
      const key = Array.isArray(all)
        ? null
        : Object.keys(all).find((k) => k.toUpperCase() === name.toUpperCase());
      const got = key
        ? all[key]
        : await get(
            sgbd,
            `table/${encodeURIComponent(name.toUpperCase())}`
          ).catch(() => null);
      if (!got) return null;
      if (Array.isArray(got)) return got;
      // {columns, rows}
      if (Array.isArray(got.rows))
        return got.columns ? [got.columns, ...got.rows] : got.rows;
      return null;
    },
    run: (sgbd, name, para) =>
      api(
        `/api/ecu/${encodeURIComponent(sgbd.toLowerCase())}/run/${job(name)}${
          para ? `?arg=${encodeURIComponent(para)}` : ''
        }`,
        { method: 'POST' }
      ),
  };
}

/** The running program: one per page. */
class Tool32Program {
  constructor() {
    /** 'off', 'loading', 'starting', 'running' or 'failed' */
    this.state = 'off';
    /** why it failed, for the screen */
    this.error = '';
    this.host = null;
    this.display = null;
    this.canvas = null;
    this.run = { slice: TOOL32_PROGRAM_SLICE };
    this.started = null;
    /** called when `state` changes */
    this.onState = null;
    /** the element the program's windows are shown in */
    this.box = null;
    /** called when Esc is pressed with nothing of the program's to close */
    this.onEscape = null;
    /** the replacement logo: {img}, img null until it has loaded */
    this.logo = null;
    /** a file the program is saving: {full, name, timer} */
    this.saving = null;
    /** the screen size the program gets, from the page when it starts */
    this.size = { w: 1024, h: 768 };
  }

  /** @private */
  set(state, error = '') {
    this.state = state;
    this.error = error;
    if (this.onState) this.onState();
  }

  /** Start the program once; later calls return the same promise. */
  start() {
    if (!this.started)
      this.started = this.boot().catch((e) =>
        this.set('failed', String((e && e.message) || e))
      );
    return this.started;
  }

  /** Start the program afresh after it has closed or stopped. */
  restart() {
    if (this.state !== 'off' && this.state !== 'failed') return this.started;
    if (this.display) this.display.close();
    this.display = null;
    this.canvas = null;
    this.host = null;
    this.saving = null;
    this.started = null;
    return this.start();
  }

  /** @private */
  async boot() {
    this.set('loading');
    const [gz] = await scannerProgramPacks([TOOL32_PROGRAM_REL], (f) => {
      if (this.onLoad) this.onLoad(f);
    });
    if (!gz) throw new Error('the program pack is not available');
    const files = tool32Unpack(gz);
    const sgbds =
      typeof tool32SgbdList === 'function' ? await tool32SgbdList() : [];
    this.set('starting');
    // drawn at twice the size at least: smooth text also on a screen that
    // has one pixel a point, where the page scales the picture down
    RgbSurface.scale = Math.min(
      3,
      Math.max(2, Math.ceil(window.devicePixelRatio || 1))
    );
    const createCanvas = (w, h) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      return c;
    };
    const iniName = Object.keys(files).find(
      (n) => n.toUpperCase() === 'TOOL32.INI'
    );
    let ini = iniName ? files[iniName] : null;
    try {
      const kept = localStorage.getItem(TOOL32_PROGRAM_INI_STORE);
      if (kept) ini = Uint8Array.from(kept, (c) => c.charCodeAt(0) & 0xff);
    } catch {
      // storage blocked: the bundled settings
    }
    const backend = tool32WebBackend();
    const machine = tool32Machine(files, {
      job: tool32JobRunner(backend),
      describe: (sgbd) => tool32Describe(backend, sgbd),
      ini,
      look: programLook(),
      fonts: { createCanvas },
      width: this.size.w,
      height: this.size.h,
    });
    const host = machine.host;
    // every ECU description file BMWeb has, as a name in the ECU folder;
    // a file gets its description written when the program opens it, and
    // its jobs come through EDIABAS
    for (const s of sgbds)
      host.files.writeFile(
        `${TOOL32_DIRS.ecu}\\${s.toUpperCase()}.${/^d_/i.test(s) ? 'GRP' : 'PRG'}`,
        new Uint8Array(0)
      );
    host.onFileDialog = (req) =>
      req.save ? this.saveAs(req) : this.pickFile(req);
    host.textFilter = tool32Text;
    // the grey the program gives its own windows follows the look
    host.ownFace = TOOL32_OWN_FACE;
    // the colours it sets itself, readable on the dark look
    host.lookColor = (c) => {
      if (host.look === 'dark') return TOOL32_DARK_COLORS.get(c) ?? c;
      if (host.modern && c === TOOL32_HEADLINE.own)
        return TOOL32_HEADLINE.modern;
      return c;
    };
    // today's fonts off the classic look; symbol fonts stay
    host.fonts.faceFor = (lf, fixed) => {
      if (!host.modern || /wingdings|marlett|symbol/i.test(lf.face))
        return null;
      if (fixed) return { family: TOOL32_FONTS.mono };
      const bold = lf.weight >= 600;
      // the headline keeps its room; small bold text reads as medium
      if (Math.abs(lf.height) >= TOOL32_FONTS.headline)
        return { family: TOOL32_FONTS.sans, weight: '600', scale: 0.82 };
      return { family: TOOL32_FONTS.sans, weight: bold ? '500' : '400' };
    };
    host.onLook = [...(host.onLook || []), () => host.fonts.reset()];
    // the edges it draws round its text boxes: one flat line off the classic look
    host.sysColorFor = (i, c) => {
      if (!host.modern) return c;
      if (TOOL32_EDGE_COLORS.outer.includes(i)) return WIN_MODERN.line;
      if (TOOL32_EDGE_COLORS.inner.includes(i)) return WIN_SYSCOLORS[15];
      return c;
    };
    host.onPainted = (w) => this.paintLogo(w);
    host.onPicture = (w, x) => this.paintToolButton(w, x);
    // no Help menu
    host.menuBarHidden = (it) => /^&?(Hilfe|Help|\?)$/i.test(it.text || '');
    host.files.onChange = (full) => {
      this.written(full);
      if (full.toUpperCase() !== TOOL32_INI) return;
      const data = host.files.readFile(full);
      try {
        if (data)
          localStorage.setItem(
            TOOL32_PROGRAM_INI_STORE,
            String.fromCharCode(...data)
          );
      } catch {
        // storage full or off: the settings last until the page closes
      }
    };
    this.host = host;
    machine.run(this.run).then(
      () => this.set('off'),
      (e) => this.set('failed', String((e && e.message) || e))
    );
    const main = await this.mainWindow();
    if (main) {
      // closing the main window would end the program; leaving the screen is the way out
      main.noClose = true;
      // document windows may be dragged over the header above the workspace
      const mdi = main.children.find(
        (c) => c.cls && c.cls.name === 'MDIClient'
      );
      if (mdi)
        mdi.reach = () => {
          const top = host.wm.windowRect(mdi).t;
          const head = main.children.find((c) => {
            if (c === mdi || !(c.style & WS.visible) || c.destroyed)
              return false;
            const r = host.wm.windowRect(c);
            return r.b === top && r.b - r.t >= TOOL32_HEADER_MIN_H;
          });
          if (!head) return null;
          head.coveredBy = mdi;
          return host.wm.windowRect(head);
        };
      // no help button on the toolbar
      for (const w of host.wm.windows.values()) {
        if (!w.cls || !/CommandButton/.test(w.cls.name) || !w.parent) continue;
        const r = host.wm.windowRect(w);
        const pr = host.wm.windowRect(w.parent);
        if (
          r.l - pr.l === TOOL32_HELP_BUTTON.x &&
          r.t - pr.t === TOOL32_HELP_BUTTON.y &&
          w.parent.parent === main
        ) {
          w.style &= ~WS.visible;
          host.wm.invalidate(w.parent, null, true);
        }
      }
      // BMWeb's icon in place of the program's
      const icon =
        typeof scannerProgramIcon === 'function' &&
        scannerProgramIcon({ w: 32, h: 32 });
      if (icon)
        main.icon = host.icons.make(icon.w, icon.h, icon.color, icon.mask, {
          small: icon.small,
        });
      main.ncDirty = true;
      host.wm.wake();
    }
    if (this.state === 'starting') this.set('running');
  }

  /** @private The program's main window once it is on screen. */
  mainWindow() {
    return new Promise((resolve) => {
      const look = () => {
        if (this.state === 'failed' || this.state === 'off')
          return resolve(null);
        const wm = this.host.wm;
        const w =
          wm &&
          wm.desktop.children.find(
            (x) => x.cls.name === TOOL32_PROGRAM_MAIN && wm.visible(x)
          );
        if (w) resolve(w);
        else setTimeout(look, 100);
      };
      look();
    });
  }

  /**
   * Blank the brand logos' box and draw the replacement logo where the
   * language flag was, once a window they sit in has painted.
   * @private
   * @param {object} w - the window that painted
   */
  paintLogo(w) {
    const wm = this.host.wm;
    const slot = (x) => {
      if (!x.cls || !/PictureBox/.test(x.cls.name)) return null;
      const r = wm.windowRect(x);
      return (
        TOOL32_LOGO_BOXES.find((b) => r.r - r.l === b.w && r.b - r.t === b.h) ||
        null
      );
    };
    if (slot(w)) this.drawLogo(w, slot(w));
    else for (const c of w.children) if (slot(c)) this.drawLogo(c, slot(c));
  }

  /**
   * Put a canvas drawing on the program's screen, sharp at the screen's
   * finer scale too.
   * @private
   * @param {Array<{l, t, r, b}>} regions - where it may show, screen coordinates
   * @param {{l, t, r, b}} at - the rectangle it fills
   * @param {number} back - the colour under it (COLORREF)
   * @param {(g: OffscreenCanvasRenderingContext2D) => void} draw - draws in pixels of `at`
   */
  putDrawing(regions, at, back, draw) {
    if (typeof OffscreenCanvas === 'undefined') return;
    const s = this.host.screen;
    const k = RgbSurface.scale;
    const w = at.r - at.l;
    const h = at.b - at.t;
    const shot = (n) => {
      const g = new OffscreenCanvas(w * n, h * n).getContext('2d');
      g.fillStyle = tool32Css(back);
      g.fillRect(0, 0, w * n, h * n);
      g.scale(n, n);
      draw(g);
      const d = g.getImageData(0, 0, w * n, h * n).data;
      const px = new Uint32Array(w * n * h * n);
      for (let i = 0; i < px.length; i++)
        px[i] = d[4 * i] | (d[4 * i + 1] << 8) | (d[4 * i + 2] << 16);
      return px;
    };
    const plain = shot(1);
    const fine = k > 1 ? shot(k) : null;
    if (fine) s.refine();
    for (const v of regions) {
      const a = rcAnd(v, at);
      if (!a) continue;
      const x0 = Math.max(a.l, 0);
      const x1 = Math.min(a.r, s.w);
      const y0 = Math.max(a.t, 0);
      const y1 = Math.min(a.b, s.h);
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = y * s.w + x;
          s.px[i] = plain[(y - at.t) * w + (x - at.l)];
          if (!fine) continue;
          for (let dy = 0; dy < k; dy++)
            for (let dx = 0; dx < k; dx++)
              s.hi[(y * k + dy) * s.w * k + x * k + dx] =
                fine[((y - at.t) * k + dy) * w * k + (x - at.l) * k + dx];
          s.fine[i] = 1;
        }
      s.forgetText(x0, y0, x1, y1);
      const keep = s.keepFine;
      s.keepFine = true;
      s.touch(x0, y0, x1, y1);
      s.keepFine = keep;
    }
  }

  /**
   * A toolbar button has had its picture put on it: off the classic look,
   * a flat button with a line picture takes its place.
   * @private
   * @param {object} w - the window drawn on
   * @param {number} x - where the program put its picture; it moves when pressed
   */
  paintToolButton(w, x) {
    const host = this.host;
    const wm = host.wm;
    if (!host.modern || !w.cls || !/CommandButton/.test(w.cls.name)) return;
    const bar = w.parent;
    if (!bar || !bar.parent || bar.parent.cls.name !== TOOL32_PROGRAM_MAIN)
      return;
    const rc = wm.windowRect(w);
    const name = TOOL32_TOOLBAR[rc.l - wm.windowRect(bar).l];
    if (!name) return;
    const pressed = x > 1;
    const off = !!(w.style & WS.disabled);
    const face = WIN_SYSCOLORS[15];
    const bw = rc.r - rc.l;
    const bh = rc.b - rc.t;
    this.putDrawing(wm.visRegion(w, {}), rc, face, (g) => {
      if (pressed) {
        g.fillStyle = tool32Css(WIN_MODERN.hoverDown);
        g.beginPath();
        g.roundRect(1, 1, bw - 2, bh - 2, WIN_MODERN.radius);
        g.fill();
      }
      tool32ToolbarIcon(g, name, bw, bh, {
        ink: tool32Css(off ? WIN_MODERN.dim : WIN_MODERN.ink),
        accent: tool32Css(
          off
            ? WIN_MODERN.dim
            : host.look === 'dark'
              ? TOOL32_ACCENT_DARK
              : WIN_MODERN.accent
        ),
      });
    });
    if (wm.onPresent) wm.onPresent();
  }

  /**
   * @private
   * @param {object} box - the picture box
   * @param {{w: number, h: number, logo?: {w: number, h: number}}} slot
   */
  drawLogo(box, slot) {
    const host = this.host;
    const wm = host.wm;
    const s = host.screen;
    const rc = wm.windowRect(box);
    // the colour around the box, from beside it
    const back = s.px[Math.max(rc.t, 0) * s.w + Math.max(rc.l - 1, 0)];
    if (!this.logo) {
      this.logo = { img: null };
      // from its bytes: a picture a page opened from disk loads by address
      // cannot be read back off a canvas
      fetch(TOOL32_LOGO_SRC)
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error('no logo'))))
        .then((b) => createImageBitmap(b))
        .then((img) => {
          this.logo.img = img;
          if (this.host !== host) return;
          for (const x of wm.windows.values())
            if (x.cls && /PictureBox/.test(x.cls.name))
              wm.invalidate(x, null, true);
          wm.wake();
        })
        .catch(() => {
          /* the program runs without the logo */
        });
    }
    // the box itself goes blank
    for (const v of wm.visRegion(box, {})) {
      const a = rcAnd(v, rc);
      if (!a) continue;
      for (let y = Math.max(a.t, 0); y < Math.min(a.b, s.h); y++)
        s.px.fill(
          back,
          y * s.w + Math.max(a.l, 0),
          y * s.w + Math.min(a.r, s.w)
        );
      s.touch(a.l, a.t, a.r, a.b);
    }
    const img = this.logo.img;
    const L = slot.logo;
    if (L && img) {
      // over the box and the room beside it, in the window the box sits in
      const room = wm.clientRect(box.parent);
      const top = (room.t + room.b - L.h) >> 1;
      this.putDrawing(
        [
          ...wm.visRegion(box.parent, { client: true, clipChildren: true }),
          ...wm.visRegion(box, {}),
        ],
        { l: rc.l, t: top, r: rc.l + L.w, b: top + L.h },
        back,
        (g) => {
          g.imageSmoothingQuality = 'high';
          g.drawImage(img, 0, 0, L.w, L.h);
        }
      );
    }
    if (wm.onPresent) wm.onPresent();
  }

  /**
   * The program's Save dialog: it writes to its own disk under the name it
   * suggests, and the file is then handed to the browser to download.
   * @param {{file: string, dir: string, defExt: string}} req
   * @returns {{path: string}}
   * @private
   */
  saveAs(req) {
    const name =
      (req.file || 'tool32').replace(/^.*[\\/]/, '') +
      (req.defExt && !/\.[^.]+$/.test(req.file || '') ? `.${req.defExt}` : '');
    const path = `${TOOL32_PROGRAM_SAVE_DIR}\\${name}`;
    this.saving = {
      full: this.host.files.full(path).toUpperCase(),
      name,
      timer: 0,
    };
    return { path };
  }

  /** @private A file changed on the program's disk. */
  written(full) {
    const s = this.saving;
    if (!s || full.toUpperCase() !== s.full) return;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      if (this.saving !== s) return;
      this.saving = null;
      const data = this.host.files.readFile(full);
      if (!data) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([data]));
      a.download = s.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, TOOL32_PROGRAM_SAVE_MS);
  }

  /**
   * The program's Open dialog: a list of the files in the folder it asks
   * for and of the files saved in this session, with a box to narrow it
   * down and a button to bring a file in from this computer.
   * @param {{title: string, dir: string, filters: {name: string, spec: string}[], filterIndex: number}} req
   * @returns {Promise<{path: string, filterIndex?: number}|null>}
   * @private
   */
  pickFile(req) {
    return new Promise((resolve) => {
      const dir = (req.dir || TOOL32_DIRS.ecu).replace(/\\+$/, '');
      // name -> folder; what the program saved lives in its own folder
      const where = new Map();
      for (const d of [TOOL32_PROGRAM_SAVE_DIR, dir])
        for (const e of this.host.files.list(d))
          if (!e.dir) where.set(e.name.replace(/^.*\\/, ''), d);
      const names = [...where.keys()].sort();
      const shade = document.createElement('div');
      shade.className = `t32p-shade${this.host.modern ? ' t32p-modern' : ''}${this.host.look === 'dark' ? ' t32p-dark' : ''}`;
      shade.innerHTML = `
        <div class="t32p-pick" role="dialog" aria-label="${esc(req.title)}">
          <div class="t32p-pick-title">${esc(req.title.trim())}</div>
          <div class="t32p-pick-body">
            <input class="t32p-pick-filter" type="text" spellcheck="false"
              placeholder="Type to narrow the list" />
            <select class="t32p-pick-kind"></select>
            <select class="t32p-pick-list" size="14"></select>
            <div class="t32p-pick-count"></div>
            <div class="t32p-pick-buttons">
              <button type="button" class="t32p-pick-own">From this computer…</button>
              <input class="t32p-pick-file" type="file" hidden />
              <button type="button" class="t32p-pick-ok">Open</button>
              <button type="button" class="t32p-pick-cancel">Cancel</button>
            </div>
          </div>
        </div>`;
      const $ = (c) => shade.querySelector(c);
      const filter = $('.t32p-pick-filter');
      const kind = $('.t32p-pick-kind');
      const list = $('.t32p-pick-list');
      const filters = req.filters.length
        ? req.filters
        : [{ name: 'All files', spec: '*.*' }];
      filters.forEach((f, i) => {
        const o = document.createElement('option');
        o.value = String(i);
        o.textContent = f.name;
        kind.appendChild(o);
      });
      kind.value = String(
        Math.max(0, Math.min(filters.length - 1, (req.filterIndex || 1) - 1))
      );
      const matches = (name, spec) =>
        spec.split(';').some((one) => {
          const re = new RegExp(
            `^${one
              .trim()
              .replace(/[.+^${}()|[\]\\]/g, '\\$&')
              .replace(/\*/g, '.*')
              .replace(/\?/g, '.')}$`,
            'i'
          );
          return re.test(name);
        });
      const paint = () => {
        const q = filter.value.trim().toUpperCase();
        const spec = filters[Number(kind.value)].spec;
        const shown = names.filter(
          (n) => matches(n, spec) && (!q || n.toUpperCase().includes(q))
        );
        list.innerHTML = '';
        for (const n of shown) {
          const o = document.createElement('option');
          o.value = n;
          o.textContent = n;
          list.appendChild(o);
        }
        if (shown.length) list.selectedIndex = 0;
        $('.t32p-pick-count').textContent =
          `${shown.length} of ${names.length} files in ${dir}`;
      };
      const finish = (name) => {
        shade.remove();
        if (this.canvas) this.canvas.focus();
        resolve(
          name
            ? {
                path: `${where.get(name) || dir}\\${name}`,
                filterIndex: Number(kind.value) + 1,
              }
            : null
        );
      };
      filter.addEventListener('input', paint);
      kind.addEventListener('change', paint);
      list.addEventListener('dblclick', () => list.value && finish(list.value));
      $('.t32p-pick-ok').addEventListener('click', () =>
        finish(list.value || null)
      );
      $('.t32p-pick-cancel').addEventListener('click', () => finish(null));
      // a file of the user's own goes on the program's disk and is opened
      const own = $('.t32p-pick-file');
      own.accept = filters[Number(kind.value)].spec
        .split(';')
        .map((x) => x.trim().replace(/^\*/, ''))
        .filter((x) => /^\.\w+$/.test(x))
        .join(',');
      $('.t32p-pick-own').addEventListener('click', () => own.click());
      own.addEventListener('change', async () => {
        const file = own.files && own.files[0];
        if (!file) return;
        const name = file.name.replace(/[\\/:*?"<>|]/g, '_').toUpperCase();
        this.host.files.writeFile(
          `${TOOL32_PROGRAM_SAVE_DIR}\\${name}`,
          new Uint8Array(await file.arrayBuffer())
        );
        where.set(name, TOOL32_PROGRAM_SAVE_DIR);
        finish(name);
      });
      shade.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(list.value || null);
        else if (e.key === 'Escape') finish(null);
        else if (e.key === 'ArrowDown' && e.target === filter) list.focus();
      });
      for (const type of ['keyup', 'keypress'])
        shade.addEventListener(type, (e) => e.stopPropagation());
      paint();
      (this.box || document.body).appendChild(shade);
      filter.focus();
    });
  }

  /**
   * Redraw the running program in another look.
   * @param {string} look - 'modern', 'dark' or 'classic'
   */
  setLook(look) {
    if (!this.host || typeof win32SwitchLook !== 'function') return;
    win32SwitchLook(this.host, look);
    if (this.display) {
      this.display.full = true;
      this.display.schedule();
    }
  }

  /**
   * Put the program's screen in an element. The canvas is made once and
   * moved to wherever it is shown.
   * @param {HTMLElement} el
   */
  attach(el) {
    this.box = el;
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'scn-program-screen';
      this.display = new Win32Display(this.host, this.canvas, {});
      // every key typed into the program is the program's; Esc with no menu
      // or dialog of its own open leaves the screen
      this.display.onKey = (e) => {
        if (e.key !== 'Escape') return false;
        const host = this.host;
        const wm = host.wm;
        const busy =
          (host.menus && host.menus.session) ||
          wm.desktop.children.some(
            (w) =>
              wm.visible(w) &&
              w.cls.name !== TOOL32_PROGRAM_MAIN &&
              (w.style & WS.caption) === WS.caption
          );
        if (busy) return false;
        if (e.type === 'keydown' && this.onEscape) this.onEscape();
        return true;
      };
      // F5 starts the selected job
      this.display.programF5 = true;
      for (const type of ['keydown', 'keyup'])
        this.canvas.addEventListener(type, (e) => e.stopPropagation());
    }
    el.style.width = `${this.host.screen.w}px`;
    el.style.height = `${this.host.screen.h}px`;
    el.appendChild(this.canvas);
    this.display.full = true;
    this.display.schedule();
    this.canvas.focus();
  }
}

const tool32Program = new Tool32Program();

/**
 * Show the Web32 screen with the original program in it.
 * @returns {void}
 */
function showTool32Program() {
  lastScreen = showTool32Program;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Web32' },
  ]);
  tool32Program.setLook(programLook());
  document.body.classList.add('apps-section', 't32p-page');
  programLookSwitch(showTool32Program);
  sbLeft.textContent = 'tool32';
  view.innerHTML = '';
  const own = () => {
    tool32Program.onState = null;
    showTool32({ classic: true });
  };
  const leave = () => {
    tool32Program.onState = null;
    showApps();
  };
  tool32Program.onEscape = leave;
  setActions([
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: leave,
    },
    // a build that is this app alone has no other Web32 to go to
    ...(window.BMWEB_START_ROUTE
      ? []
      : [{ key: 'b', label: "BMWeb's Web32", fn: own }]),
  ]);
  const wrap = document.createElement('div');
  wrap.className = 'scn-program t32p';
  const box = document.createElement('div');
  box.className = 'scn-program-window';
  wrap.appendChild(box);
  view.appendChild(wrap);
  // the program has the whole page under the top bar
  const bar = document.querySelector('.topbar');
  wrap.style.top = `${bar ? Math.ceil(bar.getBoundingClientRect().bottom) : 0}px`;
  // its screen takes the room the page has when it first starts
  if (tool32Program.state === 'off' && !tool32Program.started) {
    const S = TOOL32_PROGRAM_SCREEN;
    const fit = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(v)));
    tool32Program.size = {
      w: fit(wrap.clientWidth || window.innerWidth, S.minW, S.maxW),
      h: fit(wrap.clientHeight || window.innerHeight - 60, S.minH, S.maxH),
    };
  }
  const note = (text, again = false, bar = '') => {
    box.style.width = '';
    box.style.height = '';
    box.innerHTML = `
      <div class="scn-program-note${programLookClass(programLook())}" role="status">
        <div class="scn-program-note-title">Web32</div>
        <div class="scn-program-note-body${bar ? ' scn-program-note-load' : ''}">${esc(text)}${bar}</div>
        ${again ? '<button type="button" class="t32p-again">Start Tool32 again</button>' : ''}
      </div>`;
    const b = box.querySelector('.t32p-again');
    if (b) b.addEventListener('click', () => tool32Program.restart());
  };
  // one per start: the program can be started again
  let loader = null;
  const paint = () => {
    if (!box.isConnected) return;
    const p = tool32Program;
    const busy = p.state === 'loading' || p.state === 'starting';
    if (busy && !loader) loader = scannerProgramLoader(box);
    if (p.state === 'starting') loader.starting();
    if (!busy && loader) {
      loader.done();
      loader = null;
    }
    if (p.state === 'running') {
      box.innerHTML = '';
      p.attach(box);
    } else if (p.state === 'failed') {
      // a program that was running and stopped says why; one that never
      // started gives way to BMWeb's own Web32
      if (p.canvas) note(`Tool32 stopped: ${p.error}.`, true);
      else {
        if (typeof tool32ProgramUnavailable === 'function')
          tool32ProgramUnavailable();
        own();
      }
    } else if (p.state === 'off' && p.started) note('Tool32 has closed.', true);
    else if (!box.querySelector('.scn-program-bar'))
      note('', false, SCANNER_PROGRAM_BAR);
  };
  tool32Program.onLoad = (f) => loader && loader.arrived(f);
  tool32Program.onState = paint;
  tool32Program.start();
  paint();
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { TOOL32_PROGRAM_REL, tool32Unpack, tool32WebBackend };
