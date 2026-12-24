/**
 * @file Runs BMW TIS (the workshop manuals, 12/2007) in the TIS screen: the
 * original program on the x86 engine, its database in SQLite in a worker,
 * its documents and pictures fetched from the data mirrors as it opens them.
 *
 * - The program pack carries the program, its install files and the list of
 *   the disc's files; the database is downloaded once and kept in the browser.
 * - A document's files are fetched when the program looks up its file name,
 *   before it opens them.
 * - Opened from disk (an offline build's folder), the database and the
 *   documents are read from that folder.
 */

/* exported showTisProgram, tisProgram, tisUnpack */

/** The edition the app runs: its folder under the data root and its files. */
const TIS_EDITION = {
  folder: 'tis/en-1207/',
  program: 'program-3.4.2.0.bin.gz',
  /** the database's folder of pieces */
  database: 'db-1/',
  /** the database's name in the browser's storage; a new copy needs a new name */
  kept: 'en-1207-1',
};
/** The database worker's script. */
const TIS_SQL_WORKER = 'screens/tis-program/sql-worker.js';
/** Instructions between yields to the page. */
const TIS_PROGRAM_SLICE = 3000000;
/** Where its bookmarks are kept in the browser, and how often they are checked (ms). */
const TIS_BOOKMARK_STORE = 'bmweb-tis-bookmarks';
const TIS_BOOKMARK_CHECK = 2000;

/**
 * Print pages through the browser's print dialog.
 * @param {{title: string, pages: {w: number, h: number, px: Uint32Array}[]}} doc - pages with 0x00BBGGRR pixels
 */
async function tisPrint(doc) {
  const urls = await Promise.all(
    doc.pages.map((p) => {
      const c = document.createElement('canvas');
      c.width = p.w;
      c.height = p.h;
      const img = new ImageData(p.w, p.h);
      const out = new Uint32Array(img.data.buffer);
      for (let i = 0; i < p.px.length; i++) out[i] = p.px[i] | 0xff000000;
      c.getContext('2d').putImageData(img, 0, 0);
      return new Promise((ok) =>
        c.toBlob((b) => ok(URL.createObjectURL(b)), 'image/png')
      );
    })
  );
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
  document.body.append(frame);
  const d = frame.contentDocument;
  d.title = doc.title.trim() || 'BIS';
  const style = d.createElement('style');
  style.textContent =
    '@page{size:A4;margin:0}body{margin:0}' +
    'img{display:block;width:210mm;height:297mm;break-after:page}';
  d.head.append(style);
  await Promise.all(
    urls.map((u) => {
      const img = d.createElement('img');
      d.body.append(img);
      return new Promise((ok) => {
        img.onload = img.onerror = ok;
        img.src = u;
      });
    })
  );
  const done = () => {
    frame.remove();
    urls.forEach((u) => URL.revokeObjectURL(u));
  };
  frame.contentWindow.addEventListener('afterprint', () => setTimeout(done));
  frame.contentWindow.print();
}

/** Windows showing a document's page: white paper in every look. */
const TIS_PAGE_WINDOWS = new Set(['Canvas', 'ZoomCanvas']);
/** TIS's status line (VIN, series, model...), painted in its own grey. */
const TIS_STATUS_WINDOW = 'StateLine';
/** Where the bar stands when the program pack is in, and when the program starts. */
const TIS_PROGRAM_BAR = { pack: 0.8, starting: 0.95 };
/** Pixels the mouse moves before a press becomes a drag that marks text. */
const TIS_COPY_DRAG = 4;
/** Room kept round the screen when it is scaled to fit, in pixels. */
const TIS_PROGRAM_MARGIN = 24;
/** The program's own screen size. */
const TIS_PROGRAM_SCREEN = { w: 1024, h: 768 };
/** The query that names a document's files, and the column holding the name. */
const TIS_DOC_QUERY = /\bFROM\s+tinfo_file\b/i;
/** A picture named in a document's link file (.HS). */
const TIS_HS_PICTURE = /grafik\/([0-9/]+\.itw)/gi;

/**
 * A program pack's contents.
 * @param {Uint8Array} gz - The pack as fetched.
 * @returns {{version: string, files: Object<string, Uint8Array>, disc: Array<[string, number]>}}
 *   `files` by name (program files bare, install files by Windows path);
 *   `disc` the disc's other files as [path under the edition's folder, size].
 */
function tisUnpack(gz) {
  const pack = fflate.gunzipSync(gz);
  const view = new DataView(pack.buffer, pack.byteOffset, pack.byteLength);
  const headLen = view.getUint32(0, true);
  const head = JSON.parse(
    new TextDecoder().decode(pack.subarray(4, 4 + headLen))
  );
  const files = {};
  let at = 4 + headLen;
  for (const f of head.files) {
    files[f.name] = pack.subarray(at, at + f.size);
    at += f.size;
  }
  return { version: head.version, files, disc: head.disc };
}

/** TIS's database, answered by the worker. */
class TisSql {
  constructor() {
    this.worker = null;
    /** what the worker needs when the page was opened from disk */
    this.local = null;
    this.next = 0;
    /** id -> {resolve} */
    this.waiting = new Map();
  }

  /**
   * @private Start the worker. A page opened from disk may not load a worker
   * or fetch from it: the worker is made from the files' text and reads the
   * database from the picked folder.
   */
  async start() {
    const fromDisk =
      typeof offlineFsActive === 'function' &&
      offlineFsActive() &&
      typeof offlineDirectory === 'function';
    if (!fromDisk) this.worker = new Worker(TIS_SQL_WORKER);
    else {
      const read = async (rel, as) => {
        const r = await offlineReadFile(rel);
        if (!r.ok) throw new Error(`${rel} is not in the folder`);
        return r[as]();
      };
      const [zstd, worker, sqlite, wasm, folder] = await Promise.all([
        read('vendor/fzstd.js', 'text'),
        read(TIS_SQL_WORKER, 'text'),
        read('vendor/sqlite/sqlite3.mjs', 'text'),
        read('vendor/sqlite/sqlite3.wasm', 'arrayBuffer'),
        offlineDirectory(`data/${TIS_EDITION.folder}${TIS_EDITION.database}`),
      ]);
      if (!folder) throw new Error('the database is not in the folder');
      const url = (text) =>
        URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
      this.local = { folder, sqlite, wasm };
      this.worker = new Worker(url(`${zstd}\n${worker}`));
    }
    this.worker.onmessage = (e) => {
      const d = e.data;
      const w = this.waiting.get(d.id);
      if (!w) return;
      this.waiting.delete(d.id);
      w.resolve(d);
    };
    this.worker.onerror = (e) => {
      for (const w of this.waiting.values())
        w.resolve({ error: String(e.message || 'the database stopped') });
      this.waiting.clear();
    };
  }

  /** @private */
  ask(msg) {
    const id = ++this.next;
    return new Promise((resolve) => {
      this.waiting.set(id, { resolve });
      this.worker.postMessage({ id, ...msg });
    });
  }

  /**
   * Open the edition's database, downloading it the first time.
   * @returns {Promise<void>}
   * @throws {Error} It could not be had.
   */
  async open() {
    await this.start();
    const r = await this.ask({
      op: 'open',
      name: TIS_EDITION.kept,
      local: this.local,
      // the worker reads addresses from its own folder: whole ones
      urls: hfUrls(TIS_EDITION.folder + TIS_EDITION.database).map(
        (u) => new URL(u, location.href).href
      ),
    });
    if (r.error) throw new Error(r.error);
  }

  /**
   * Run one statement.
   * @param {string} sql
   * @param {any[]} params
   * @returns {Promise<{rows?: any[][], changes?: number, error?: string}>}
   */
  query(sql, params) {
    return this.ask({ op: 'query', sql, params });
  }

  close() {
    if (this.worker) this.worker.terminate();
  }
}

/**
 * The disc's documents and pictures, fetched from the data mirrors as the
 * program needs them.
 */
class TisDisc {
  /**
   * @param {Array<[string, number]>} list - [path under the edition's folder, size]
   */
  constructor(list) {
    /** Windows path, upper case -> path under the edition's folder */
    this.where = new Map(
      list.map(([rel]) => [
        `${TIS_DIRS.disc}\\${rel.replace(/\//g, '\\')}`.toUpperCase(),
        rel,
      ])
    );
    /** path under the edition's folder -> bytes fetched ahead */
    this.got = new Map();
  }

  /**
   * Put every listed file on the program's disk, its bytes read when first used.
   * @param {Win32Files} files
   * @param {Array<[string, number]>} list
   */
  mount(files, list) {
    const dirs = new Set();
    for (const [rel, size] of list) {
      const win = `${TIS_DIRS.disc}\\${rel.replace(/\//g, '\\')}`;
      for (let i = win.indexOf('\\', 3); i > 0; i = win.indexOf('\\', i + 1))
        dirs.add(win.slice(0, i));
      const disc = this;
      let bytes = null;
      const node = {
        name: win,
        dir: false,
        attrs: 0x20,
        time: 0,
        size,
        // an open waits for the bytes
        fetch: () =>
          bytes
            ? null
            : disc.fetch(rel).then((b) => {
                // a failed fetch is tried again at the next open
                if (b.length || !size) bytes = b;
              }),
      };
      Object.defineProperty(node, 'data', {
        get: () => {
          if (bytes) return bytes;
          const b = disc.read(rel);
          if (b.length || !size) bytes = b;
          return b;
        },
        set: (v) => {
          bytes = v;
        },
        enumerable: true,
      });
      files.nodes.set(win.toUpperCase(), node);
    }
    for (const d of [...dirs].sort())
      if (!files.nodes.has(d.toUpperCase())) files.mkdir(d);
  }

  /**
   * A file's bytes without blocking the page: fetched ahead, else fetched now.
   * @private
   * @param {string} rel
   * @returns {Promise<Uint8Array>} empty when no source has it
   */
  async fetch(rel) {
    return (
      this.got.get(rel) ||
      (await hfFetchFirst(TIS_EDITION.folder + rel, { as: 'bytes' })) ||
      new Uint8Array(0)
    );
  }

  /**
   * A file's bytes: fetched ahead, else fetched now and waited for.
   * @private
   * @param {string} rel
   * @returns {Uint8Array}
   */
  read(rel) {
    const ahead = this.got.get(rel);
    if (ahead) return ahead;
    for (const url of hfUrls(TIS_EDITION.folder + rel)) {
      try {
        const x = new XMLHttpRequest();
        x.open('GET', url, false);
        x.overrideMimeType('text/plain; charset=x-user-defined');
        x.send();
        if (x.status !== 200) continue;
        const t = x.responseText;
        const out = new Uint8Array(t.length);
        for (let i = 0; i < t.length; i++) out[i] = t.charCodeAt(i) & 0xff;
        return out;
      } catch {
        /* the next source */
      }
    }
    return new Uint8Array(0);
  }

  /**
   * Fetch files ahead of the program, by Windows path relative to the disc.
   * @param {string[]} paths - e.g. 'DOCS/2/37/97.RTF', any letter case
   * @returns {Promise<Uint8Array[]>} what came, in order (null for a miss)
   */
  ahead(paths) {
    return Promise.all(
      paths.map(async (p) => {
        const rel = this.where.get(
          `${TIS_DIRS.disc}\\${p.replace(/\//g, '\\')}`.toUpperCase()
        );
        if (!rel) return null;
        if (!this.got.has(rel)) {
          const bytes = await hfFetchFirst(TIS_EDITION.folder + rel, {
            as: 'bytes',
          });
          if (bytes) this.got.set(rel, bytes);
        }
        return this.got.get(rel) || null;
      })
    );
  }

  /**
   * Fetch a document's text, link file and pictures ahead.
   * @param {string} name - its file name as the database has it, e.g. '2/37/97'
   */
  async document(name) {
    const [, links] = await this.ahead([`DOCS/${name}.RTF`, `DOCS/${name}.HS`]);
    if (!links) return;
    const text = new TextDecoder('latin1').decode(links);
    const pictures = new Set(
      [...text.matchAll(TIS_HS_PICTURE)].map((m) => `GRAFIK/${m[1]}`)
    );
    await this.ahead([...pictures]);
  }
}

/** Saved bookmarks, oldest first. */
function tisSavedBookmarks() {
  try {
    const v = JSON.parse(localStorage.getItem(TIS_BOOKMARK_STORE) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** The running program: one per page. */
class TisProgram {
  constructor() {
    /** 'off', 'loading', 'starting', 'running' or 'failed' */
    this.state = 'off';
    /** why it failed, for the screen */
    this.error = '';
    this.host = null;
    this.display = null;
    this.canvas = null;
    this.sql = null;
    this.run = { slice: TIS_PROGRAM_SLICE };
    this.started = null;
    /** called when `state` changes */
    this.onState = null;
    /** called with the share of the downloads here, 0..1, or null while unknown */
    this.onLoad = null;
    /** called when Esc is pressed with nothing of the program's to close */
    this.onEscape = null;
    this.box = null;
    /** refits the screen when the window changes size */
    this.onResize = null;
    /** stops saving the bookmarks of the program that ran */
    this.forget = null;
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
    if (this.forget) this.forget();
    this.forget = null;
    if (this.display) this.display.close();
    if (this.sql) this.sql.close();
    this.display = null;
    this.canvas = null;
    this.host = null;
    this.sql = null;
    this.started = null;
    return this.start();
  }

  /** @private */
  async boot() {
    this.set('loading');
    // the pack, then the database's first pieces; the bar follows the pack
    const sql = new TisSql();
    this.sql = sql;
    const [gz] = await Promise.all([
      hfFetchPack(TIS_EDITION.folder + TIS_EDITION.program, (l, t) => {
        if (this.onLoad) this.onLoad(t ? (l / t) * TIS_PROGRAM_BAR.pack : null);
      }),
      sql.open(),
    ]);
    if (!gz) throw new Error('the program pack is not available');
    const pack = tisUnpack(gz);
    this.set('starting');
    RgbSurface.scale = Math.min(
      3,
      Math.max(2, Math.ceil(window.devicePixelRatio || 1))
    );
    const disc = new TisDisc(pack.disc);
    const machine = tisMachine(pack.files, {
      query: async (text, params) => {
        const r = await sql.query(text, params);
        // a document's files arrive before the program opens them
        if (r.rows && TIS_DOC_QUERY.test(text))
          await Promise.all(
            r.rows.map((row) => row[0] && disc.document(String(row[0])))
          );
        return r;
      },
      disk: (files) => {
        for (const [name, bytes] of Object.entries(pack.files)) {
          if (!/^[A-Z]:\\/i.test(name)) continue;
          const dir = name.slice(0, name.lastIndexOf('\\'));
          if (dir.length > 2) files.mkdir(dir);
          files.writeFile(name, bytes);
        }
        disc.mount(files, pack.disc);
      },
      fonts: {
        createCanvas: (w, h) => {
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          return c;
        },
      },
      look: programLook(),
      width: TIS_PROGRAM_SCREEN.w,
      height: TIS_PROGRAM_SCREEN.h,
    });
    const host = machine.host;
    host.onMessageBox = () => 1;
    // drawn text is kept so the documents can be copied
    host.keepText = true;
    // its buttons take the look's button face
    host.skinOwnerButtons = { radius: 8 };
    // in the dark look its black text turns light, except on the document's
    // page, and its status line takes a dark ground
    host.lookColor = (c, use, dc) => {
      if (host.look !== 'dark' || !dc || dc.type !== 'window') return c;
      const name = host.wm.win(dc.hwnd)?.text;
      if (use === 'text')
        return c === 0 && !TIS_PAGE_WINDOWS.has(name) ? WIN_SYSCOLORS[18] : c;
      return name === TIS_STATUS_WINDOW ? WIN_SYSCOLORS[4] : c;
    };
    host.onPrint = (doc) => tisPrint(doc);
    this.host = host;
    // its bookmarks are saved in the browser whenever the list changes
    const marks = tisBookmarks(host, tisSavedBookmarks());
    let kept = localStorage.getItem(TIS_BOOKMARK_STORE) || '[]';
    const keep = () => {
      if (!marks.ready() || this.host !== host) return;
      const now = JSON.stringify(marks.read());
      if (now === kept) return;
      try {
        localStorage.setItem(TIS_BOOKMARK_STORE, now);
        kept = now;
      } catch {
        // storage full or off: they last until the page closes
      }
    };
    const timer = setInterval(keep, TIS_BOOKMARK_CHECK);
    addEventListener('pagehide', keep);
    this.forget = () => {
      keep();
      clearInterval(timer);
      removeEventListener('pagehide', keep);
    };
    machine.run(this.run).then(
      () => this.set('off'),
      (e) => this.set('failed', String((e && e.message) || e))
    );
    if (this.state === 'starting') this.set('running');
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
      // Esc leaves the screen when the program has no dialog open
      this.display.onKey = (e) => {
        if (e.key !== 'Escape') return false;
        const wm = this.host.wm;
        const dialog = wm.desktop.children.filter((w) => wm.visible(w));
        if (dialog.length > 1) return false;
        if (e.type === 'keydown' && this.onEscape) this.onEscape();
        return true;
      };
      for (const type of ['keydown', 'keyup'])
        this.canvas.addEventListener(type, (e) => e.stopPropagation());
      this.copy = new TisTextCopy(this);
    }
    this.copy.attach(el);
    el.style.width = `${this.host.screen.w}px`;
    el.style.height = `${this.host.screen.h}px`;
    el.appendChild(this.canvas);
    this.fit();
    if (!this.onResize) {
      this.onResize = () => this.fit();
      window.addEventListener('resize', this.onResize);
    }
    this.display.full = true;
    this.display.schedule();
    this.canvas.focus();
  }

  /**
   * Scale the screen down to the room under the top bar; never up.
   * @private
   */
  fit() {
    const el = this.box;
    if (!el || !el.isConnected || !this.host) return;
    const { w, h } = this.host.screen;
    const top = el.parentElement.getBoundingClientRect().top;
    const k = Math.min(
      1,
      (window.innerWidth - TIS_PROGRAM_MARGIN) / w,
      (window.innerHeight - top - TIS_PROGRAM_MARGIN) / h
    );
    el.style.transformOrigin = 'top left';
    el.style.transform = k < 1 ? `scale(${k})` : '';
    // the page lays the screen out at its scaled size
    el.style.marginRight = `${w * (k - 1)}px`;
    el.style.marginBottom = `${h * (k - 1)}px`;
  }
}

/**
 * Text on the program's screen copied as text: a drag over it marks it, and
 * Cmd/Ctrl+C puts it on the clipboard. The program still gets the mouse.
 */
class TisTextCopy {
  /** @param {TisProgram} program */
  constructor(program) {
    this.program = program;
    /** the window the drag started in, screen rectangle */
    this.area = null;
    /** where the drag started and is now, screen pixels; null when none */
    this.from = null;
    this.to = null;
    this.dragging = false;
    /** the marked characters: [{run, i0, i1}] in reading order */
    this.picked = [];
    this.layer = document.createElement('div');
    this.layer.className = 'tis-copy-layer';
    const canvas = program.canvas;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.from = program.display.at(e);
      this.area = this.windowAt(this.from);
      this.dragging = false;
      this.clear();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.from || !(e.buttons & 1)) return;
      const p = program.display.at(e);
      if (
        !this.dragging &&
        Math.hypot(p.x - this.from.x, p.y - this.from.y) < TIS_COPY_DRAG
      )
        return;
      this.dragging = true;
      this.to = p;
      this.pick();
    });
    canvas.addEventListener('pointerup', () => {
      this.from = null;
    });
    // before the program sees the key
    canvas.addEventListener(
      'keydown',
      (e) => {
        if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'c') return;
        const text = this.text();
        if (!text) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        navigator.clipboard.writeText(text).catch(() => {});
      },
      true
    );
  }

  /**
   * The screen rectangle of the innermost window under a point; marking
   * stays inside it.
   * @private
   */
  windowAt(p) {
    const wm = this.program.host.wm;
    let w = null;
    for (let c = wm.desktop; (c = wm.childAt(c, p.x, p.y));) w = c;
    return w ? wm.windowRect(w) : null;
  }

  /** Put the marking layer over the screen in an element. */
  attach(el) {
    el.appendChild(this.layer);
    this.clear();
  }

  /** Unmark. */
  clear() {
    this.picked = [];
    this.layer.innerHTML = '';
  }

  /** @private Mark the characters between the drag's ends, in reading order. */
  pick() {
    const q = this.area;
    const runs = (this.program.host.screen.texts || [])
      .filter(
        (r) =>
          !q || (r.t >= q.t && r.b <= q.b && r.xs[0] >= q.l && r.xs[0] < q.r)
      )
      .sort((a, b) => a.t - b.t || a.xs[0] - b.xs[0]);
    // a point is before a character when it is above its line, or on it and left of the middle
    const before = (p, run, c) => p.y < run.t || (p.y < run.b && p.x <= c);
    let [a, b] = [this.from, this.to];
    const above = (p, q) =>
      Math.abs(p.y - q.y) < TIS_COPY_DRAG ? p.x < q.x : p.y < q.y;
    if (above(b, a)) [a, b] = [b, a];
    this.picked = [];
    for (const run of runs) {
      let i0 = -1;
      let i1 = -1;
      for (let i = 0; i < run.str.length; i++) {
        const c = (run.xs[i] + run.xs[i + 1]) / 2;
        if (before(a, run, c) && !before(b, run, c)) {
          if (i0 < 0) i0 = i;
          i1 = i + 1;
        }
      }
      if (i0 >= 0) this.picked.push({ run, i0, i1 });
    }
    this.paint();
  }

  /** @private Shade the marked characters. */
  paint() {
    const d = this.program.display;
    const c = this.program.canvas;
    this.layer.innerHTML = '';
    for (const { run, i0, i1 } of this.picked) {
      const box = document.createElement('div');
      box.className = 'tis-copy-mark';
      box.style.left = `${c.offsetLeft + run.xs[i0] - d.ox}px`;
      box.style.top = `${c.offsetTop + run.t - d.oy}px`;
      box.style.width = `${run.xs[i1] - run.xs[i0]}px`;
      box.style.height = `${run.b - run.t}px`;
      this.layer.appendChild(box);
    }
  }

  /**
   * The marked text: pieces on one line joined, a space where they stand
   * apart, lines on lines of their own.
   * @returns {string}
   */
  text() {
    let out = '';
    let last = null;
    for (const { run, i0, i1 } of this.picked) {
      const part = run.str.slice(i0, i1);
      if (last) {
        const sameLine = run.t < last.b && run.b > last.t;
        const gap = run.xs[i0] - last.x;
        out += sameLine ? (gap > (run.b - run.t) / 4 ? ' ' : '') : '\n';
      }
      out += part;
      last = { t: run.t, b: run.b, x: run.xs[i1] };
    }
    return out
      .split('\n')
      .map((l) => l.replace(/\s+$/, ''))
      .join('\n')
      .trim();
  }
}

const tisProgram = new TisProgram();

/**
 * Show the TIS screen with the original program in it.
 * @returns {void}
 */
function showTisProgram() {
  lastScreen = showTisProgram;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'BIS' },
  ]);
  tisProgram.setLook(programLook());
  document.body.classList.add('apps-section', 't32p-page');
  programLookSwitch(showTisProgram);
  sbLeft.textContent = 'tis';
  view.innerHTML = '';
  const leave = () => {
    tisProgram.onState = null;
    showApps();
  };
  tisProgram.onEscape = leave;
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: leave },
  ]);
  const wrap = document.createElement('div');
  wrap.className = 'scn-program t32p';
  const box = document.createElement('div');
  box.className = 'scn-program-window';
  wrap.appendChild(box);
  view.appendChild(wrap);
  const bar = document.querySelector('.topbar');
  wrap.style.top = `${bar ? Math.ceil(bar.getBoundingClientRect().bottom) : 0}px`;
  const note = (text, again = false, loading = '') => {
    box.style.width = '';
    box.style.height = '';
    box.innerHTML = `
      <div class="scn-program-note${programLookClass(programLook())}" role="status">
        <div class="scn-program-note-title">BIS</div>
        <div class="scn-program-note-body${loading ? ' scn-program-note-load' : ''}">${esc(text)}${loading}</div>
        ${again ? '<button type="button" class="t32p-again">Start BIS again</button>' : ''}
      </div>`;
    const b = box.querySelector('.t32p-again');
    if (b) b.addEventListener('click', () => tisProgram.restart());
  };
  // the bar follows the downloads; starting takes the last step
  let shown = 0;
  const setBar = (fraction) => {
    shown = Math.max(shown, fraction);
    const fill = box.querySelector('.scn-program-bar-fill');
    const pct = box.querySelector('.scn-program-bar-pct');
    if (fill) fill.style.width = `${(shown * 100).toFixed(1)}%`;
    if (pct) pct.textContent = `${Math.floor(shown * 100)}%`;
  };
  const paint = () => {
    if (!box.isConnected) return;
    const p = tisProgram;
    if (p.state === 'running') {
      box.innerHTML = '';
      p.attach(box);
    } else if (p.state === 'failed') note(`BIS stopped: ${p.error}.`, true);
    else if (p.state === 'off' && p.started) note('BIS has closed.', true);
    else if (!box.querySelector('.scn-program-bar'))
      note('', false, SCANNER_PROGRAM_BAR);
    if (p.state === 'starting') setBar(TIS_PROGRAM_BAR.starting);
  };
  tisProgram.onLoad = (f) => f !== null && setBar(f);
  tisProgram.onState = paint;
  tisProgram.start();
  paint();
}
