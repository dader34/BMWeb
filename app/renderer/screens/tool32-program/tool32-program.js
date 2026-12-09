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
const TOOL32_PROGRAM_REL = 'tool32/program.bin.gz';
/** Where the browser keeps the program's settings file. */
const TOOL32_PROGRAM_INI_STORE = 'bmweb.tool32.program.ini';
/** Instructions between yields to the page. */
const TOOL32_PROGRAM_SLICE = 3000000;
/** Window class of the program's main window. */
const TOOL32_PROGRAM_MAIN = 'ThunderRT6MDIForm';
/** Smallest and largest screen the program is given, in pixels. */
const TOOL32_PROGRAM_SCREEN = { minW: 800, minH: 560, maxW: 1600, maxH: 1100 };
/** Wait after the program's last write to a saved file before downloading it. */
const TOOL32_PROGRAM_SAVE_MS = 400;
/** Where the program's Save dialogs write, and where a file of the user's own is put. */
const TOOL32_PROGRAM_SAVE_DIR = 'C:\\EDIABAS';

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
    const gz = await hfFetchFirst(TOOL32_PROGRAM_REL, { as: 'bytes' });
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
      look:
        typeof scannerProgramLook === 'function'
          ? scannerProgramLook()
          : 'classic',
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
      shade.className = 't32p-shade';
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
   * @param {string} look - 'modern' or 'classic'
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
      // every key typed into the program is the program's, none one of the app's shortcuts
      this.display.onKey = () => false;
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
  if (typeof scannerProgramLook === 'function')
    tool32Program.setLook(scannerProgramLook());
  document.body.classList.add('apps-section', 't32p-page');
  sbLeft.textContent = 'tool32';
  view.innerHTML = '';
  const own = () => {
    tool32Program.onState = null;
    showTool32({ classic: true });
  };
  setActions([
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: () => {
        tool32Program.onState = null;
        showApps();
      },
    },
    { key: 'b', label: "BMWeb's Web32", fn: own },
  ]);
  const wrap = document.createElement('div');
  wrap.className = 'scn-program t32p';
  const box = document.createElement('div');
  box.className = 'scn-program-window';
  wrap.appendChild(box);
  view.appendChild(wrap);
  // the program's screen takes the room the page has when it first starts
  if (tool32Program.state === 'off' && !tool32Program.started) {
    const S = TOOL32_PROGRAM_SCREEN;
    const fit = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(v)));
    tool32Program.size = {
      w: fit((view.clientWidth || window.innerWidth) - 16, S.minW, S.maxW),
      h: fit(window.innerHeight - 190, S.minH, S.maxH),
    };
  }
  const note = (text, again = false) => {
    box.style.width = '';
    box.style.height = '';
    box.innerHTML = `
      <div class="scn-program-note" role="status">
        <div class="scn-program-note-title">Web32</div>
        <div class="scn-program-note-body">${esc(text)}</div>
        ${again ? '<button type="button" class="t32p-again">Start Tool32 again</button>' : ''}
      </div>`;
    const b = box.querySelector('.t32p-again');
    if (b) b.addEventListener('click', () => tool32Program.restart());
  };
  const paint = () => {
    if (!box.isConnected) return;
    const p = tool32Program;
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
    else note('Loading...');
  };
  tool32Program.onState = paint;
  tool32Program.start();
  paint();
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { TOOL32_PROGRAM_REL, tool32Unpack, tool32WebBackend };
