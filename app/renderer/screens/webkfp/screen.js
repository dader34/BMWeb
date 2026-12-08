// WebKFP: WinKFP 5.3 (ECU flash programming) in the browser, with its window,
// modes, F-keys and dialogs. SP-Daten files are fetched only when needed.

/* exported showWebKfp */

/**
 * Page-wide WebKFP state; a programming keeps running off-screen. `pending`
 * is a result to show on return; `restored` is true once the saved choice is
 * back ('restoring' meanwhile).
 * @type {{state: object|null, win: HTMLElement|null,
 *   pending: (() => void)|null, restored: boolean|string}}
 */
const wkfpLive = {
  state: null,
  win: null,
  pending: null,
  restored: false,
  /** Current render's painter. */
  paint: null,
};
/** @returns {boolean} Whether WebKFP's window is on screen. */
function wkfpOnScreen() {
  return !!(wkfpLive.win && document.body.contains(wkfpLive.win));
}
/**
 * Show or hide the progress badge on other screens while programming.
 * @returns {void}
 */
function wkfpBadge() {
  const st = wkfpLive.state;
  const want = !!(st && (st.running || wkfpLive.pending)) && !wkfpOnScreen();
  let b = document.getElementById('wkfp-badge');
  if (!want) {
    if (b) b.remove();
    return;
  }
  if (!b) {
    b = document.createElement('button');
    b.id = 'wkfp-badge';
    b.className = 'wkfp-badge';
    b.onclick = () => showWebKfp();
    document.body.appendChild(b);
  }
  b.textContent = st.running
    ? `WebKFP programming${st.pct != null ? ` ${st.pct}%` : '...'}`
    : 'WebKFP finished: open';
}
if (typeof window !== 'undefined')
  // warn before a reload or close mid-flash
  window.addEventListener('beforeunload', (e) => {
    if (wkfpLive.state) wkfpSaveLog(wkfpLive.state.log);
    if (wkfpLive.state && wkfpLive.state.running) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
/**
 * Render WebKFP.
 * @returns {void}
 */
function showWebKfp() {
  lastScreen = showWebKfp;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'WebKFP' },
  ]);
  document.body.classList.add('apps-section');
  sbLeft.textContent = 'webkfp';
  view.innerHTML = '';

  // one state per page
  const state =
    wkfpLive.state ||
    (wkfpLive.state = {
      /** 'main' | 'comfort' | 'expert' | 'diag' | 'special' | 'vs20' | 'abgl' */
      mode: 'main',
      /** Expert setup: {pabd, sgbd, address, data, program, naab}, or null. */
      exp: null,
      ini: wkfpIni(),
      picked: [],
      folderName: '',
      /** SP-Daten source: 'hf' or 'local' */
      source: 'hf',
      /** per module id: {rows, files} */
      tables: {},
      mod: null,
      row: null,
      vin: '',
      running: false,
      ubattWaived: false,
      pct: null,
      /** last programming's log (ERROR.LOG) */
      log: wkfpLoadLog(),
      /** module and ZB being programmed */
      prog: null,
      /** message panel and status line text */
      stage: '',
      status: '',
    });

  // programming continues after leaving
  const leave = () => showApps();
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: leave },
  ]);

  // Classic is WinKFP's window; modern uses the same element ids.
  const modern = !inpaMode();
  const win = document.createElement('div');
  win.className = modern ? 'ncs-modern wkfp-modern' : 'wkfp-win';
  win.innerHTML = modern
    ? `
    <div class="ncsm-head">
      <div><div class="ncsm-eyebrow">Programming</div><div class="ncsm-title" id="wkfp-title"></div></div>
      <div class="ncsm-menubar" id="wkfp-menubar"></div>
    </div>
    <div class="wkfpm-mode" id="wkfpm-mode"></div>
    <div class="ncsm-grid">
      <section class="ncsm-card">
        <div class="ncsm-label">Control unit</div>
        <div class="wkfpm-kv">
          <span>Address</span><span id="wkfp-adr"></span>
          <span>VIN</span><span id="wkfp-fg"></span>
          <span>Assembly (ZB)</span><span id="wkfp-zb"></span>
          <span>Hardware</span><span id="wkfp-hw"></span>
          <span>Interface</span><span id="wkfp-hwif">STD:OBD</span>
          <span>Protocol</span><span id="wkfp-prot"></span>
        </div>
      </section>
      <section class="ncsm-card">
        <div class="ncsm-label">Programming</div>
        <div class="wkfpm-bsu">Boot sector update: <span id="wkfp-bsu"></span></div>
        <div class="wkfpm-kv" id="wkfp-pabd" hidden>
          <span>PABD</span><span id="wkfp-pabd-name"></span>
          <span>P-SGBD</span><span id="wkfp-psgbd-name"></span>
        </div>
        <div class="wkfpm-kv" id="wkfp-expfiles" hidden></div>
        <div class="wkfpm-stage" id="wkfp-stage"></div>
        <div class="wkfpm-bar" id="wkfp-bar" hidden><div class="wkfpm-fill" id="wkfp-fill"></div><div class="wkfpm-pct" id="wkfp-pct"></div></div>
      </section>
    </div>
    <div class="ncsm-actions wkfpm-actions" id="wkfp-fkeys"></div>
    <div class="ncsm-status"><span id="wkfp-status">Ready</span></div>
    <input type="file" id="wkfp-picker" multiple webkitdirectory hidden>`
    : `
    <div class="wkfp-titlebar" id="wkfp-title"></div>
    <div class="wkfp-menubar" id="wkfp-menubar"></div>
    <div class="wkfp-client">
      <fieldset class="wkfp-panel wkfp-info">
        <div class="wkfp-grid">
          <span>ECU address/integration position:</span><span id="wkfp-adr"></span>
          <span>Vehicle identification number :</span><span id="wkfp-fg"></span>
          <span>Assembly identification number :</span><span id="wkfp-zb"></span>
          <span>Hardware number :</span><span id="wkfp-hw"></span>
        </div>
        <div class="wkfp-ifrow">
          <span>HW interface:&nbsp; <span id="wkfp-hwif">STD:OBD</span></span>
          <span>Diagnosis protocol:&nbsp; <span id="wkfp-prot"></span></span>
        </div>
      </fieldset>
      <fieldset class="wkfp-panel wkfp-msgpanel">
        <div>Bootsectorupdate</div>
        <div id="wkfp-bsu"></div>
        <div class="wkfp-pabd" id="wkfp-pabd" hidden>
          <span>PABD:</span><span id="wkfp-pabd-name"></span>
          <span>P-SGBD:</span><span id="wkfp-psgbd-name"></span>
        </div>
        <div class="wkfp-pabd wkfp-expfiles" id="wkfp-expfiles" hidden></div>
        <div class="wkfp-stage" id="wkfp-stage"></div>
      </fieldset>
      <fieldset class="wkfp-panel wkfp-progpanel">
        <div class="wkfp-bar" id="wkfp-bar" hidden><div class="wkfp-bar-fill" id="wkfp-fill"></div><div class="wkfp-bar-text" id="wkfp-pct"></div></div>
      </fieldset>
      <fieldset class="wkfp-panel wkfp-fkeys" id="wkfp-fkeys"></fieldset>
    </div>
    <div class="wkfp-statusbar"><span id="wkfp-status">Ready</span><span class="wkfp-lock">CAP</span><span class="wkfp-lock">NUM</span><span class="wkfp-lock">SCRL</span></div>
    <input type="file" id="wkfp-picker" multiple webkitdirectory hidden>`;
  view.appendChild(win);
  wkfpLive.win = win;
  wkfpLive.paint = paint;
  if (!modern) winMaximizable(win);
  // the live window, not this render's
  const $ = (id) => wkfpLive.win.querySelector('#' + id);
  const picker = $('wkfp-picker');

  // ---- painting ----
  function paint() {
    if (wkfpLive.paint && wkfpLive.paint !== paint) return wkfpLive.paint();
    // save only after the saved choice is restored
    if (wkfpLive.restored === true) wkfpSaveChoice(state);
    const exp = state.exp;
    const prog = state.running && state.prog;
    const mod = prog
      ? prog.mod
      : exp
        ? exp.pabd && expReady() && expModule()
        : state.mod;
    const row = prog ? prog.row : exp ? null : state.row;
    $('wkfp-title').textContent =
      'WebKFP' + (state.pct != null ? ` (${state.pct}%)` : '');
    $('wkfp-adr').innerHTML = mod
      ? `${esc(mod.address)}&nbsp;&nbsp;&nbsp;${exp ? '' : '&lt;default&gt;'}`
      : '';
    $('wkfp-fg').textContent = state.vin;
    $('wkfp-zb').textContent = row ? row.zb : '';
    $('wkfp-hw').textContent = row ? row.hw : '';
    $('wkfp-prot').textContent = mod ? mod.protocol : '';
    $('wkfp-bsu').textContent = state.ini.BSU_ZULASSEN
      ? 'ACTIVATED'
      : 'NOT ACTIVATED';
    const pabd = exp ? exp.pabd && exp.pabd.pabd : mod && mod.pabd;
    const sgbd = exp ? exp.sgbd : mod && mod.sgbd;
    $('wkfp-pabd').hidden = !pabd && !sgbd;
    $('wkfp-pabd-name').textContent = pabd ? `${pabd.toUpperCase()}.IPO` : '';
    $('wkfp-psgbd-name').textContent = sgbd ? `${sgbd.toUpperCase()}.PRG` : '';
    const files = $('wkfp-expfiles');
    files.hidden = !exp;
    if (exp)
      files.innerHTML = [
        ['Data file:', exp.data],
        ['Program file:', exp.program],
        ['NAAB file:', exp.naab],
      ]
        .map(
          ([label, f]) =>
            `<span>${label}</span><span>${f ? `${esc(f.mod.folder)}/${esc(f.name)}` : ''}</span>`
        )
        .join('');
    $('wkfp-bar').hidden = state.pct == null;
    if (state.pct != null) {
      $('wkfp-fill').style.width = `${state.pct}%`;
      $('wkfp-pct').textContent = `${state.pct}%`;
    }
    $('wkfp-stage').textContent = state.stage;
    $('wkfp-status').textContent = state.status || 'Ready';
    if (modern) {
      const names = {
        main: 'Choose a mode',
        comfort: 'Comfort mode · program by assembly number (ZUSB)',
        expert: 'Expert mode · choose the PABD, SGBD and files yourself',
        diag: 'Diagnosis',
        special: 'Special functions',
        vs20: 'Special functions · VS20/DS2 mode',
        abgl: 'Special functions · calibration values',
      };
      $('wkfpm-mode').textContent = names[state.mode] || state.mode;
    }
    paintKeys();
    paintMenu();
    wkfpBadge();
  }

  function setStatus(text) {
    state.status = text || '';
    $('wkfp-status').textContent = state.status || 'Ready';
  }
  function setStage(text) {
    state.stage = text || '';
    $('wkfp-stage').textContent = state.stage;
    wkfpBadge();
  }

  // ---- F-keys ----
  function keys() {
    const idle = !state.running;
    // pad to eight slots
    const fill = (list) => [
      ...list,
      ...Array.from({ length: 8 - list.length }, () => ['', false]),
    ];
    if (state.mode === 'comfort')
      return [
        ['Enter ZUSB', idle, enterZusb],
        ['Choose ZUSB', idle, chooseZusb],
        ['Update ZUSB', idle, comfortUpdate],
        ['Enter VIN', idle, enterVin],
        ['', false],
        ['', false],
        ['', false],
        ['Done', idle, () => setMode('main')],
      ];
    if (state.mode === 'diag')
      return [
        ['ECU Status', idle, diagStatus],
        ['ECU Ident', idle, diagIdent],
        ['ECU intern. Temp.', idle, diagTemp],
        ['', false],
        ['', false],
        ['', false],
        ['', false],
        ['Done', idle, () => setMode('main')],
      ];
    if (state.mode === 'special')
      return [
        // HDDownload and HDD-Test need a download server: not offered
        ['Read UIF', idle, specialAif],
        ['ECU baudrates', idle, specialBaud],
        ['Calibration values', idle, () => setMode('abgl')],
        ['VS20/DS2 mode', idle, () => setMode('vs20')],
        ['EWS-Alignment', idle, notImplemented],
        ['', false],
        ['', false],
        ['Done', idle, () => setMode('main')],
      ];
    if (state.mode === 'abgl')
      return [
        ['Read Calib.', idle, specialAbglRead],
        // only after a read has stored values
        ['Write Calib.', idle && abglStored() != null, specialAbglWrite],
        ['', false],
        ['', false],
        ['', false],
        ['', false],
        ['', false],
        ['Done', idle, () => setMode('special')],
      ];
    if (state.mode === 'vs20')
      return [
        ['VS20 mode', idle, () => specialMode('VS20_MODE', 'VS20')],
        ['DS2 mode', idle, () => specialMode('D2_MODE', 'DS2')],
        ['', false],
        ['', false],
        ['', false],
        ['', false],
        ['', false],
        ['Done', idle, () => setMode('special')],
      ];
    if (state.mode === 'expert') {
      const list = [
        ['PABD', idle, expPabd],
        ['P-SGBD', idle, expSgbd],
      ];
      if (expReady())
        list.push(
          ['ECU Address', idle, expAddress],
          ['Data file', idle, () => expFile('data')],
          ['Program file', idle, () => expFile('program')],
          ['NAAB file', idle, () => expFile('naab')]
        );
      list.push(['Done', idle, () => setMode('main')]);
      return fill(list);
    }
    const list = [
      ['Comfort mode', idle, () => setMode('comfort')],
      ['Expert mode', idle, () => setMode('expert')],
    ];
    const e = state.exp;
    if (e && expReady()) {
      // NAAB (boot sector) files are not programmed
      if (e.naab) list.push(['Prog. NAAB', false]);
      if (e.program)
        list.push(['Prog. Program', idle, () => expProgram('program')]);
      if (e.data) list.push(['Prog. Data', idle, () => expProgram('data')]);
      list.push([
        'Program',
        idle && !!(e.program || e.data),
        () => expProgram(null),
      ]);
    } else {
      // a chosen ZB, else update the module's own
      list.push(
        state.row
          ? ['Program', idle, () => programZb(state.mod, state.row)]
          : ['Prog. ZB-Update', idle, progZbUpdate]
      );
    }
    list.push(
      ['Special', idle && !!diagModule(), () => setMode('special')],
      ['Diagnosis', idle && !!diagModule(), () => setMode('diag')]
    );
    return fill(list);
  }
  function paintKeys() {
    const box = $('wkfp-fkeys');
    box.innerHTML = '';
    if (modern) {
      // buttons; writes highlighted, blanks skipped
      keys().forEach(([label, on, fn], i) => {
        if (!label) return;
        const b = document.createElement('button');
        const write = /^Prog|^Program$|^Update ZUSB$/.test(label);
        b.className = 'btn ncsm-key' + (write ? ' primary' : '');
        b.innerHTML = `<kbd>F${i + 1}</kbd><span>${esc(label)}</span>`;
        b.disabled = !on;
        if (on && fn) b.onclick = fn;
        box.appendChild(b);
      });
      return;
    }
    keys().forEach(([label, on, fn], i) => {
      const cell = document.createElement('div');
      cell.className = 'wkfp-fkey';
      const b = document.createElement('button');
      b.className = 'wkfp-btn';
      b.textContent = label;
      b.disabled = !on;
      if (on && fn) b.onclick = fn;
      cell.append(`F${i + 1}`, b);
      box.appendChild(cell);
    });
  }
  function setMode(mode) {
    // expert setup and a chosen ZB exclude each other
    if (mode === 'expert' && !state.exp) {
      state.exp = {
        pabd: null,
        sgbd: '',
        address: '',
        data: null,
        program: null,
        naab: null,
      };
      state.mod = null;
      state.row = null;
    }
    if (mode === 'comfort') state.exp = null;
    state.mode = mode;
    paint();
  }
  const onKey = (e) => {
    if (!document.body.contains(win)) {
      document.removeEventListener('keydown', onKey);
      return;
    }
    const m = /^F([1-8])$/.exec(e.key);
    if (!m) return;
    e.preventDefault();
    const k = keys()[Number(m[1]) - 1];
    if (k && k[1] && k[2]) k[2]();
  };
  document.addEventListener('keydown', onKey);

  // ---- menu bar ----
  function menus() {
    const idle = !state.running;
    const display = [['ERROR.LOG', true, showLog]];
    const importExport = [
      ['Import assembly line data...', idle, importData],
      ['Use online SP-Daten', idle && state.source === 'local', useOnline],
    ];
    const communication = [
      ['HW interface...', true, showInterface],
      ['Diagnosis protocol...', true, showProtocol],
    ];
    const configuration = [
      ['Ini Options...', idle, iniOptions],
      ['Clear fields', idle, clearFields],
    ];
    const list = [
      ['Display', display],
      ['Import/Export', importExport],
      ['Communication', communication],
      ['Configuration', configuration],
    ];
    if (state.mode !== 'main') list.push(['End', () => setMode('main')]);
    else list.unshift(['File', [['Exit', idle, leave]]]);
    return list;
  }
  let openMenu = null;
  function closeMenu() {
    if (openMenu) openMenu.remove();
    openMenu = null;
  }
  function paintMenu() {
    const bar = $('wkfp-menubar');
    bar.innerHTML = '';
    for (const [name, items] of menus()) {
      const b = document.createElement('button');
      b.className = modern ? 'btn ncsm-menu' : 'wkfp-menu';
      // arrow only on entries with a list
      b.textContent =
        modern && typeof items !== 'function' ? `${name} ▾` : name;
      b.onclick = (e) => {
        e.stopPropagation();
        const wasMine = openMenu && openMenu.dataset.menu === name;
        closeMenu();
        if (typeof items === 'function') {
          if (!state.running) items();
          return;
        }
        if (wasMine) return;
        const drop = document.createElement('div');
        drop.className = 'wkfp-drop';
        drop.dataset.menu = name;
        for (const [label, on, fn] of items) {
          const it = document.createElement('button');
          it.className = 'wkfp-drop-item';
          it.textContent = label;
          it.disabled = !on;
          it.onclick = (ev) => {
            ev.stopPropagation();
            closeMenu();
            fn();
          };
          drop.appendChild(it);
        }
        drop.style.left = `${b.offsetLeft}px`;
        bar.appendChild(drop);
        openMenu = drop;
      };
      bar.appendChild(b);
    }
  }
  win.addEventListener('click', closeMenu);

  // ---- import SP-Daten folder ----
  function importData() {
    picker.click();
  }
  picker.onchange = async () => {
    const files = Array.from(picker.files || []);
    picker.value = '';
    if (!files.length) return;
    state.picked = files;
    state.source = 'local';
    state.folderName = (files[0].webkitRelativePath || '').split('/')[0];
    state.tables = {};
    state.mod = null;
    state.row = null;
    // clear expert file picks from the old source
    if (state.exp) state.exp.data = state.exp.program = state.exp.naab = null;
    setStatus('Reading the assembly line data...');
    const found = [];
    const all = await wkfpFamilies();
    for (const mod of all) {
      const m = wkfpModuleFiles(mod, files);
      if (!m) continue;
      try {
        const names = Array.from(m.files.keys());
        const rows = kfpDaten
          .parseZbTable(await wkfpText(m.table))
          .map((r) => ({ ...r, ...kfpDaten.filesFor(r, names) }));
        state.tables[mod.id] = {
          rows,
          files: m.files,
          histories: [...m.files]
            .filter(([name]) => isHistory(mod, name))
            .map(([, file]) => file),
        };
        found.push(`${mod.folder}: ${rows.length} ZB numbers`);
      } catch (e) {
        found.push(
          `${mod.folder}: ${mod.table} unreadable (${e.message || e})`
        );
      }
    }
    // nothing usable: stay online
    if (!Object.keys(state.tables).length) state.source = 'hf';
    setStatus('');
    paint();
    await wkfpMessage(
      wkfpLive.win,
      found.length ? 'info' : 'error',
      found.length
        ? `Imported from ${state.folderName || 'the folder'}:\n${found.join('\n')}`
        : `No ZB table of any module family (${all
            .map((m) => m.table)
            .join(
              ', '
            )}) in ${state.folderName || 'the folder'}.\n\nChoose the SP-Daten "data" folder, the chassis folder, or the module's own folder.`
    );
  };

  /**
   * Modules with SP-Daten available; offers an import when none.
   * @returns {Promise<KfpModule[]>}
   */
  async function families() {
    const all = await wkfpFamilies();
    if (state.source === 'local') {
      const mods = all.filter((m) => state.tables[m.id]);
      if (mods.length) return mods;
    } else {
      setStatus('Fetching the SP-Daten list...');
      const idx = await wkfpSpdIndex();
      setStatus('');
      const mods = idx ? all.filter((m) => idx.modules[m.folder]) : [];
      if (mods.length) return mods;
    }
    const b = await wkfpMessage(
      wkfpLive.win,
      'warn',
      state.source === 'local'
        ? 'No assembly line data imported.\n\nImport the SP-Daten folder now?'
        : 'The SP-Daten could not be fetched from Hugging Face.\n\nImport an SP-Daten folder from this computer instead?',
      ['OK', 'Cancel']
    );
    if (b === 'OK') importData();
    return [];
  }

  /** @returns {boolean} Whether a file is the family's .HIS history. */
  function isHistory(mod, name) {
    return name.toUpperCase() === `${mod.folder.toUpperCase()}.HIS`;
  }

  /**
   * A family's online files across chassis; ZB tables and histories per chassis.
   * @param {KfpModule} mod
   * @returns {Promise<{files: Map<string, object>, tables: object[],
   *   histories: object[]}|null>} null if the index lacks the family.
   */
  async function familyOnline(mod) {
    const idx = await wkfpSpdIndex();
    const byChassis = idx && idx.modules[mod.folder];
    if (!byChassis || !Object.keys(byChassis).length) return null;
    const files = new Map();
    const tables = [];
    const histories = [];
    for (const chassis of Object.keys(byChassis).sort()) {
      const entry = byChassis[chassis];
      for (const [name, size] of Object.entries(entry.files)) {
        const file = wkfpRemoteFile(entry.path + name, name, size);
        if (name === entry.table) tables.push(file);
        else if (isHistory(mod, name)) histories.push(file);
        else if (!files.has(name)) files.set(name, file);
      }
    }
    return { files, tables, histories };
  }

  /**
   * Fetch a module's ZB table on first need.
   * @param {KfpModule} mod
   * @param {boolean} [quiet] - Don't show failures.
   * @returns {Promise<boolean>} Whether the table is there.
   */
  async function ensureTable(mod, quiet) {
    if (state.tables[mod.id]) return true;
    if (state.source !== 'hf') return false;
    const online = await familyOnline(mod);
    if (!online) return false;
    const { files, tables, histories } = online;
    if (!quiet) setStatus(`Fetching ${mod.table}...`);
    try {
      const names = Array.from(files.keys());
      const rows = kfpDaten
        .mergeZbTables(await Promise.all(tables.map(wkfpText)))
        .map((r) => ({ ...r, ...kfpDaten.filesFor(r, names) }));
      state.tables[mod.id] = { rows, files, histories };
      return true;
    } catch (e) {
      if (!quiet)
        await wkfpMessage(wkfpLive.win, 'error', (e && e.message) || String(e));
      return false;
    } finally {
      if (!quiet) setStatus('');
    }
  }

  /** Back to the online SP-Daten after an import. */
  function useOnline() {
    state.source = 'hf';
    state.folderName = '';
    state.tables = {};
    state.mod = null;
    state.row = null;
    // clear expert file picks from the old source
    if (state.exp) state.exp.data = state.exp.program = state.exp.naab = null;
    paint();
  }

  // ---- comfort mode ----
  /**
   * Choose the ZB number to program.
   * @param {KfpModule} mod
   * @param {object} row - ZB table row.
   * @returns {void}
   */
  function choose(mod, row) {
    state.mod = mod;
    state.row = row;
    paint();
  }

  /** Choose assembly identification number / integration position. */
  async function chooseZusb() {
    const fams = await families();
    if (!fams.length) return;
    const first = state.mod && fams.includes(state.mod) ? state.mod : fams[0];
    if (!(await ensureTable(first))) return;
    const byId = (id) => fams.find((m) => m.id === id);
    const body = document.createElement('div');
    body.className = 'wkfp-choose';
    body.innerHTML = `
      <label>ECU family:<select size="12" id="wkfp-c-fam"></select></label>
      <label>ZB-Number:<select size="12" id="wkfp-c-zb"></select></label>
      <label class="wkfp-choose-pos">Integration position:<select size="12" id="wkfp-c-pos"></select></label>`;
    const fam = body.querySelector('#wkfp-c-fam');
    const zb = body.querySelector('#wkfp-c-zb');
    const pos = body.querySelector('#wkfp-c-pos');
    fam.innerHTML = fams
      .map((m) => `<option value="${m.id}">${esc(m.folder)}</option>`)
      .join('');
    const fillZb = () => {
      const t = state.tables[fam.value];
      zb.innerHTML = (t ? t.rows : [])
        .map(
          (r, i) =>
            `<option value="${i}"${r.program || r.data ? '' : ' class="wkfp-nofile"'}>${esc(r.zb)}</option>`
        )
        .join('');
      pos.innerHTML = '';
    };
    const fillPos = () => {
      pos.innerHTML =
        zb.value === '' ? '' : '<option selected>&lt;default&gt;</option>';
    };
    fam.onchange = async () => {
      zb.innerHTML = '';
      pos.innerHTML = '';
      if (await ensureTable(byId(fam.value))) fillZb();
    };
    zb.onchange = fillPos;
    fam.value = first.id;
    fillZb();
    if (state.row && state.mod && state.mod.id === fam.value) {
      zb.value = String(state.tables[fam.value].rows.indexOf(state.row));
      fillPos();
    }
    const b = await wkfpDialog(wkfpLive.win, {
      title: 'Choose assembly identification number / integration position',
      cls: 'wkfp-choose-dlg',
      body,
      buttons: ['OK', 'Cancel'],
      check: (btn) =>
        btn !== 'OK' || (zb.value !== '' && !!state.tables[fam.value]),
    });
    if (b !== 'OK') return;
    const mod = byId(fam.value);
    choose(mod, state.tables[mod.id].rows[Number(zb.value)]);
  }

  /** Enter ZUSB: look up a typed ZB number in every table. */
  async function enterZusb() {
    const fams = await families();
    if (!fams.length) return;
    const body = document.createElement('div');
    body.className = 'wkfp-form';
    body.innerHTML = `<label>Assembly identification number:<input class="wkfp-input" id="wkfp-e-zb" maxlength="7" inputmode="numeric" value="${state.row ? esc(state.row.zb) : ''}"></label>`;
    const input = body.querySelector('input');
    const b = await wkfpDialog(wkfpLive.win, {
      title: 'Enter assembly identification number',
      body,
      buttons: ['OK', 'Cancel'],
      check: (btn) => btn !== 'OK' || /^\d{7}$/.test(input.value.trim()),
    });
    if (b !== 'OK') return;
    const want = input.value.trim();
    const hit = (mod) => {
      const t = state.tables[mod.id];
      return t && t.rows.find((r) => r.zb === want);
    };
    // Likeliest families first; fetch the rest in batches until found.
    const cur = state.mod && fams.includes(state.mod) ? state.mod : null;
    const order = [
      ...(cur ? [cur] : []),
      ...fams.filter((m) => m !== cur && cur && m.address === cur.address),
      ...fams.filter((m) => m !== cur && !(cur && m.address === cur.address)),
    ];
    for (const mod of order.filter((m) => state.tables[m.id])) {
      const row = hit(mod);
      if (row) return choose(mod, row);
    }
    const todo = order.filter((m) => !state.tables[m.id]);
    const BATCH = 6;
    for (let i = 0; i < todo.length; i += BATCH) {
      const batch = todo.slice(i, i + BATCH);
      setStatus(
        `Looking for ${want} in ${batch.map((m) => m.folder).join(', ')}...`
      );
      await Promise.all(batch.map((m) => ensureTable(m, true)));
      for (const mod of batch) {
        const row = hit(mod);
        if (row) {
          setStatus('');
          return choose(mod, row);
        }
      }
    }
    setStatus('');
    await wkfpMessage(
      wkfpLive.win,
      'error',
      `Assembly identification number ${want} not found.`
    );
  }

  /**
   * Enter VIN: 17 characters, or the last 7.
   * @param {string} [suggested] - Prefill when no VIN is set.
   * @returns {Promise<boolean>} Whether one was entered.
   */
  async function enterVin(suggested) {
    // a key press passes its event, not a string
    const start = state.vin || (typeof suggested === 'string' ? suggested : '');
    const body = document.createElement('div');
    body.className = 'wkfp-form';
    body.innerHTML = `<label>Vehicle identification number:<input class="wkfp-input wkfp-vin" maxlength="17" spellcheck="false" value="${esc(start)}"></label>`;
    const input = body.querySelector('input');
    input.oninput = () => (input.value = input.value.toUpperCase());
    const b = await wkfpDialog(wkfpLive.win, {
      title: 'Enter vehicle identification number',
      body,
      buttons: ['OK', 'Cancel'],
      check: (btn) =>
        btn !== 'OK' ||
        /^([A-HJ-NPR-Z0-9]{7}|[A-HJ-NPR-Z0-9]{17})$/.test(input.value.trim()),
    });
    if (b !== 'OK') return false;
    state.vin = input.value.trim();
    paint();
    return true;
  }

  // ---- programming a ZB ----

  /**
   * Read the module's ZB and hardware numbers.
   * @param {object} exec - The script.
   * @param {object} base - Job options.
   * @returns {Promise<{zb: string, hw: string}>} '' where unknown.
   */
  async function identifyModule(exec, base) {
    try {
      const r = await kfp.runJob(exec, 'SG_IDENT_LESEN', base);
      if (!r.ok) return { zb: '', hw: '' };
      return {
        zb: String(r.params.ID_BMW_NR || '').trim(),
        hw: String(r.params.ID_HW_NR || '').trim(),
      };
    } catch (e) {
      return { zb: '', hw: '' };
    }
  }

  /** @returns {Promise<string>} The module's ZB, or ''. */
  async function identify(exec, base) {
    return (await identifyModule(exec, base)).zb;
  }

  /** Job options for a module (EDIC interface). */
  function jobBase(mod) {
    return {
      sgbd: mod.sgbd,
      address: mod.address,
      runJob: async (sgbd, job, arg) =>
        (await webRunJob(sgbd, job, arg, { interfaceType: 'EDIC' })).sets,
    };
  }

  /** Choose ECU family / integration position. */
  async function chooseFamily() {
    const fams = await families();
    if (!fams.length) return null;
    const body = document.createElement('div');
    body.className = 'wkfp-choose wkfp-choose-file';
    body.innerHTML = `
      <label>ECU familiy:<select size="14" id="wkfp-cf-fam">${fams
        .map(
          (m) =>
            `<option value="${m.id}"${state.mod && state.mod.id === m.id ? ' selected' : ''}>${esc(m.folder)}</option>`
        )
        .join('')}</select></label>
      <label>Integration position:<select size="14"><option selected>&lt;default&gt;</option></select></label>`;
    const fam = body.querySelector('#wkfp-cf-fam');
    const b = await wkfpDialog(wkfpLive.win, {
      title: 'Choose ECU family / integration position',
      body,
      buttons: ['OK', 'Cancel'],
      check: (btn) => btn !== 'OK' || !!fam.value,
    });
    return b === 'OK' ? fams.find((m) => m.id === fam.value) : null;
  }

  /**
   * The module's current ZB and its newest replacement from the history file.
   * @param {KfpModule} mod
   * @returns {Promise<{uif: string, row: object|null}|null>} null if it
   *   could not be asked.
   */
  async function findUpdate(mod) {
    if (!(await ensureTable(mod))) return null;
    const t = state.tables[mod.id];
    setStatus('Reading the user info field...');
    try {
      const exec = await wkfpScript(mod);
      const base = jobBase(mod);
      let uif = '';
      try {
        const r = await kfp.runJob(exec, 'SG_AIF_LESEN', {
          ...base,
          params: { AIF_NUMMER: '0' },
        });
        if (r.ok) uif = String(r.params.AIF_ZB_NR || '').trim();
      } catch (e) {
        /* no record: field stays empty */
      }
      setStatus('Identifying the module...');
      const id = await identifyModule(exec, base);
      const from = /^\d{7}$/.test(uif) ? uif : id.zb;
      const history = kfpDaten.mergeHistories(
        await Promise.all(t.histories.map(wkfpText))
      );
      return {
        uif,
        row: from ? kfpDaten.latestZb(history, from, t.rows) : null,
      };
    } catch (e) {
      await wkfpMessage(wkfpLive.win, 'error', (e && e.message) || String(e));
      return null;
    } finally {
      setStatus('');
    }
  }

  /** Result text: the record's ZB and the update ("0" for none). */
  function updateText(found) {
    return (
      `ECU -> ZBNr. from UIF: ${found.uif}\n` +
      `Update -> current ZBNr.: ${found.row ? found.row.zb : '0'}`
    );
  }

  /** Update ZUSB: select the module's newest ZB. */
  async function comfortUpdate() {
    const mod = state.mod || (await chooseFamily());
    if (!mod) return;
    const found = await findUpdate(mod);
    if (!found) return;
    if (found.row) choose(mod, found.row);
    await wkfpMessage(
      wkfpLive.win,
      'info',
      updateText(found),
      ['OK'],
      'Result - Assembly identification number update'
    );
  }

  /** Prog. ZB-Update (no ZB chosen). */
  async function progZbUpdate() {
    const mod = state.mod || (await chooseFamily());
    if (!mod) return;
    const found = await findUpdate(mod);
    if (!found) return;
    // always asked, even when nothing was found
    const b = await wkfpMessage(
      wkfpLive.win,
      'question',
      `${updateText(found)}\n\nProgram current ZBNr.?`,
      ['Yes', 'No'],
      'Result - Assembly identification number update'
    );
    if (b !== 'Yes') return;
    if (!found.row)
      return wkfpMessage(wkfpLive.win, 'error', 'Programming not possible!');
    await programZb(mod, found.row, { okText: 'ZUSB-Update programming OK' });
  }

  /**
   * Program one ZB's program and data files.
   * @param {KfpModule} mod
   * @param {object} row - ZB table row.
   * @param {{okText?: string}} [o] - Success message.
   */
  async function programZb(mod, row, o = {}) {
    if (!mod || !row || state.running) return;
    if (!row.program && !row.data) {
      await wkfpMessage(
        wkfpLive.win,
        'error',
        `No program or data file for ZB ${row.zb} in ${mod.folder}.`
      );
      return;
    }
    const withAif = state.ini.KOMFORT_MIT_AIF;
    if (withAif && !(await vinForRecord(mod))) return;
    const files = state.tables[mod.id].files;
    const pick = {};
    for (const kind of ['program', 'data'])
      if (row[kind])
        pick[kind] = { name: row[kind], file: files.get(row[kind]) };
    state.prog = { mod, row };
    try {
      await runProgramming({
        mod,
        what: `ZB ${row.zb} into the ${mod.label}`,
        files: pick,
        // program is new if the current ZB is unknown or on other hardware
        programIsNew: async (exec, base, log) => {
          const cur = await identify(exec, base);
          const curRow =
            cur && state.tables[mod.id].rows.find((r) => r.zb === cur);
          const isNew = !curRow || curRow.hw !== row.hw;
          log(
            `  current ZB ${cur || '?'}${curRow ? ` (hardware ${curRow.hw})` : ''}: program ${isNew ? 'is new' : 'unchanged'}`
          );
          return isNew;
        },
        forceProgram: state.ini.PROGRAMM_ERZWINGEN,
        aif: withAif
          ? {
              vin: state.vin,
              zb: row.zb,
              sw: row.sw,
              changeIndex: row.swIndex,
              approval: row.typ,
            }
          : null,
        okText: o.okText || 'Programming OK',
      });
    } finally {
      state.prog = null;
    }
  }

  /**
   * The module's newest programming record.
   * @param {KfpModule} mod
   * @returns {Promise<Object<string, *>|null>}
   */
  async function moduleRecord(mod) {
    setStatus('Reading the user info field...');
    try {
      const r = await kfp.runJob(await wkfpScript(mod), 'SG_AIF_LESEN', {
        ...jobBase(mod),
        params: { AIF_NUMMER: '0' },
      });
      return r.ok ? r.params : null;
    } catch (e) {
      return null;
    } finally {
      setStatus('');
    }
  }

  /**
   * How many more programming records the module takes.
   * @param {KfpModule} mod
   * @returns {Promise<number|null>}
   */
  async function freeRecords(mod) {
    const record = await moduleRecord(mod);
    const n = Number(record && record.AIF_ANZ_FREI);
    return record && Number.isFinite(n) ? n : null;
  }

  /**
   * Ensure a VIN for the programming record, prefilled from the module.
   * @param {KfpModule} mod
   * @returns {Promise<boolean>} Whether there is a VIN.
   */
  async function vinForRecord(mod) {
    if (state.vin) return true;
    const record = await moduleRecord(mod);
    const own = String((record && record.AIF_FG_NR) || '')
      .trim()
      .toUpperCase();
    return enterVin(/^[A-HJ-NPR-Z0-9]{17}$/.test(own) ? own : '');
  }

  /**
   * Warn if the cable reads the ignition off before programming.
   * @returns {Promise<boolean>} Whether to go on.
   */
  async function ignitionPreflight() {
    let st;
    try {
      st = await api('/api/state');
    } catch {
      return true;
    }
    if (!st || !st.connected || st.derived || st.ignition !== false)
      return true;
    // check turned off by the user
    if (state.ini.UBATT_PRUEFEN === false) {
      state.ubattWaived = true;
      return true;
    }
    const DONT_ASK = "Yes, don't ask again";
    const go = await wkfpMessage(
      wkfpLive.win,
      'warn',
      'The cable reports the ignition OFF (its KL15 line is low).\n\n' +
        'If the ignition really is off, stop here: a programming needs it on ' +
        'until the end. If it is on, this cable does not wire the KL15 line ' +
        'and the reading means nothing.\n\n' +
        `Program ECU anyway? "${DONT_ASK}" turns the check off for this ` +
        'browser (Options > Ini Options > Check battery / ignition).',
      ['Yes', DONT_ASK, 'No'],
      'Ignition'
    );
    if (go === DONT_ASK) {
      state.ini.UBATT_PRUEFEN = false;
      wkfpSaveIni(state.ini);
    }
    state.ubattWaived = go === 'Yes' || go === DONT_ASK;
    return state.ubattWaived;
  }

  /**
   * Program a module: confirm, fetch files, run the script, show the result.
   * @param {{mod: KfpModule, what: string,
   *   files: {program?: {name: string, file: object},
   *     data?: {name: string, file: object}},
   *   only?: 'program'|'data', forceProgram?: boolean,
   *   programIsNew: boolean|((exec: object, base: object,
   *     log: (s: string) => void) => Promise<boolean>),
   *   aif: KfpAif|null, okText: string, expert?: boolean}} job
   */
  async function runProgramming(job) {
    const mod = job.mod;
    if (state.running) return;
    if (typeof webOnSharedCar === 'function' && webOnSharedCar()) {
      await wkfpMessage(
        wkfpLive.win,
        'error',
        "WebKFP programs over this computer's own cable only, not over a shared car."
      );
      return;
    }
    const free = await freeRecords(mod);
    // Refuse before sending anything if no record can be written.
    if (job.aif && free === 0) {
      await wkfpMessage(
        wkfpLive.win,
        'error',
        'The user info field is full: the module takes no further programming record.\n\n' +
          `Turn off "UIF write in ${job.expert ? 'expert' : 'comfort'} mode" (Options > Ini Options) to program it without one.`,
        ['OK'],
        'UIF-Info'
      );
      return;
    }
    const go = await wkfpMessage(
      wkfpLive.win,
      'question',
      (free != null
        ? `The user info field can still be programmed ${free} times\n\n`
        : '') +
        (job.aif
          ? ''
          : 'No user info field entry is written: the module keeps the VIN and assembly number of its last entry.\n\n') +
        'Program ECU?',
      ['Yes', 'No'],
      'UIF-Info'
    );
    if (go !== 'Yes') return;
    state.ubattWaived = false;
    if (!(await ignitionPreflight())) return;

    state.running = true;
    state.log = [];
    state.pct = 0;
    paint();
    const t0 = Date.now();
    const stamp = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(7);
    const log = (line) => state.log.push(`${stamp()}  ${line}`);
    if (state.ubattWaived)
      log('The cable reads KL15 (ignition) low; programming anyway, as asked');
    const stage = (s) => {
      wkfpSaveLog(state.log);
      setStage(s);
      setStatus(s);
      log(s);
    };
    let result;
    let claim = null;
    try {
      stage('Loading the programming script');
      const exec = await wkfpScript(mod);
      const parsed = {};
      for (const kind of ['program', 'data']) {
        const pick = job.files[kind];
        if (!pick) continue;
        const f = pick.file;
        stage(
          f.remote
            ? `Fetching ${pick.name} (${Math.round(f.size / 1024)} KB)`
            : `Reading ${pick.name}`
        );
        parsed[kind] = {
          name: pick.name,
          file: kfpDaten.parseFile(await wkfpText(f)),
        };
      }
      // Hold the cable to the end: nothing else may send between flash telegrams.
      claim = await webClaimBus('WebKFP');
      const exchange = claim.exchange;
      const runJob = async (sgbd, job, arg) =>
        (
          await webRunJob(sgbd, job, arg, {
            interfaceType: 'EDIC',
            exchange,
            maxPasses: WKFP_JOB_PASSES,
          })
        ).sets;
      const onJob = (e) => {
        if (e.job === 'FLASH_SCHREIBEN' && e.status === 'OKAY') return;
        log(
          `  ${e.job} [${e.arg.slice(0, 60)}] -> ${e.status}${e.error ? ` (${e.error})` : ''}`
        );
      };
      let programIsNew = job.programIsNew;
      if (typeof programIsNew === 'function') {
        stage('Identifying the module');
        programIsNew = await programIsNew(
          exec,
          { sgbd: mod.sgbd, address: mod.address, runJob, onJob },
          log
        );
      }
      result = await kfp.program({
        confirmed: true,
        module: mod,
        exec,
        files: parsed,
        only: job.only,
        programIsNew,
        fast: state.ini.SCHNELLE_BAUDRATE,
        testChecksum: state.ini.TEST_CHECKSUMME,
        forceProgram: !!job.forceProgram,
        // comfort mode writes one record after the last file
        aifLastOnly: !job.expert,
        aifAfterData: job.expert ? state.ini.AIF_SCHREIBEN_NACH_DATEN : true,
        aifAfterProgram: job.expert
          ? state.ini.AIF_SCHREIBEN_NACH_PROGRAMM
          : true,
        aif: job.aif,
        runJob,
        onStage: stage,
        onJob,
        onProgress: (sent, total) => {
          const pct = total ? Math.floor((sent * 100) / total) : 0;
          if (pct !== state.pct) {
            state.pct = pct;
            paintProgress();
          }
        },
      });
    } catch (e) {
      result = {
        ok: false,
        step: 'WebKFP',
        info: (e && e.message) || String(e),
        errors: [],
        written: [],
      };
    } finally {
      if (claim) claim.release();
    }
    state.running = false;
    state.pct = null;
    log(
      result.ok
        ? `OK: ${result.written.join(', ')}`
        : `FAILED at ${result.step}: ${result.info}`
    );
    wkfpSaveLog(state.log);
    setStage('');
    setStatus('');
    paint();
    // show the result now, or on return
    const answer = () =>
      result.ok
        ? wkfpMessage(wkfpLive.win, 'info', job.okText)
        : showError(result);
    if (wkfpOnScreen()) await answer();
    else {
      wkfpLive.pending = answer;
      wkfpBadge();
    }
  }

  // ---- expert mode ----
  // The user picks PABD, P-SGBD, address and files instead of a ZB number.

  /** @returns {boolean} whether the PABD and P-SGBD are set. */
  function expReady() {
    return !!(state.exp && state.exp.pabd && state.exp.sgbd);
  }

  /** @returns {KfpModule} the module expert mode programs. */
  function expModule() {
    const e = state.exp;
    return {
      ...e.pabd,
      sgbd: e.sgbd,
      address: e.address || e.pabd.address,
    };
  }

  /**
   * Pick one item from a list.
   * @param {string} label
   * @param {string[]} items
   * @param {string} [current]
   * @returns {Promise<string|null>}
   */
  async function chooseOne(label, items, current) {
    const body = document.createElement('div');
    body.className = 'wkfp-form';
    body.innerHTML = `<label>${esc(label)}<select size="14" class="wkfp-pick">${items
      .map(
        (it) =>
          `<option${it === current ? ' selected' : ''}>${esc(it)}</option>`
      )
      .join('')}</select></label>`;
    const sel = body.querySelector('select');
    sel.ondblclick = () =>
      sel.value &&
      body
        .closest('.wkfp-dlg')
        .querySelector('.wkfp-dlg-btns .wkfp-btn')
        .click();
    const b = await wkfpDialog(wkfpLive.win, {
      title: 'Choose',
      body,
      buttons: ['OK', 'Cancel'],
      check: (btn) => btn !== 'OK' || !!sel.value,
    });
    return b === 'OK' ? sel.value : null;
  }

  async function expPabd() {
    const fams = await wkfpFamilies();
    const names = [...new Set(fams.map((m) => `${m.pabd.toUpperCase()}.IPO`))];
    const cur = state.exp.pabd && `${state.exp.pabd.pabd.toUpperCase()}.IPO`;
    const pick = await chooseOne('PABD:', names, cur);
    if (!pick) return;
    state.exp.pabd = fams.find((m) => `${m.pabd.toUpperCase()}.IPO` === pick);
    state.exp.address = state.exp.pabd.address;
    paint();
  }

  async function expSgbd() {
    const fams = await wkfpFamilies();
    const names = [...new Set(fams.map((m) => `${m.sgbd.toUpperCase()}.PRG`))];
    // preselect the PABD's own P-SGBD
    const cur = state.exp.sgbd
      ? `${state.exp.sgbd.toUpperCase()}.PRG`
      : state.exp.pabd && `${state.exp.pabd.sgbd.toUpperCase()}.PRG`;
    const pick = await chooseOne('P-SGBD:', names, cur);
    if (!pick) return;
    state.exp.sgbd = pick.slice(0, -4).toLowerCase();
    paint();
  }

  async function expAddress() {
    const body = document.createElement('div');
    body.className = 'wkfp-form';
    body.innerHTML = `<label>ECU-Address<input class="wkfp-input wkfp-adr-in" maxlength="2" spellcheck="false" value="${esc(state.exp.address || '')}"></label><div class="wkfp-hint">Range: 00 - FF&nbsp;&nbsp;&nbsp;&nbsp;hexadecimal</div>`;
    const input = body.querySelector('input');
    input.oninput = () => (input.value = input.value.toUpperCase());
    const b = await wkfpDialog(wkfpLive.win, {
      title: 'Enter ECU-Address',
      body,
      buttons: ['OK', 'Cancel'],
      check: (btn) =>
        btn !== 'OK' || /^[0-9A-F]{1,2}$/.test(input.value.trim()),
    });
    if (b !== 'OK') return;
    state.exp.address = input.value.trim().padStart(2, '0');
    paint();
  }

  /**
   * A family's files by name, imported or online.
   * @param {KfpModule} mod
   * @returns {Promise<Map<string, object>|null>}
   */
  async function familyFiles(mod) {
    if (state.tables[mod.id]) return state.tables[mod.id].files;
    if (state.source !== 'hf') return null;
    const online = await familyOnline(mod);
    return online ? online.files : null;
  }

  /**
   * Choose a family, then one of its files.
   * @param {'data'|'program'|'naab'} kind
   */
  async function expFile(kind) {
    const ext = { data: /\.0DA$/i, program: /\.0PA$/i, naab: /\.0BA$/i }[kind];
    const title = {
      data: 'Data file:',
      program: 'Program file:',
      naab: 'NAAB file:',
    }[kind];
    const fams = await families();
    if (!fams.length) return;
    const body = document.createElement('div');
    body.className = 'wkfp-choose wkfp-choose-file';
    body.innerHTML = `
      <label>ECU familiy:<select size="14" id="wkfp-f-fam"></select></label>
      <label>${esc(title)}<select size="14" id="wkfp-f-file"></select></label>`;
    const fam = body.querySelector('#wkfp-f-fam');
    const file = body.querySelector('#wkfp-f-file');
    fam.innerHTML = fams
      .map((m) => `<option value="${m.id}">${esc(m.folder)}</option>`)
      .join('');
    let map = null;
    const fill = async () => {
      file.innerHTML = '';
      map = await familyFiles(fams.find((m) => m.id === fam.value));
      const names = map
        ? [...map.keys()].filter((n) => ext.test(n)).sort()
        : [];
      file.innerHTML = names.length
        ? names.map((n) => `<option>${esc(n)}</option>`).join('')
        : '<option disabled>No file found</option>';
    };
    fam.onchange = fill;
    const cur = state.exp[kind];
    const start =
      (cur && cur.mod) ||
      fams.find((m) => state.exp.pabd && m.folder === state.exp.pabd.folder) ||
      fams[0];
    fam.value = start.id;
    await fill();
    if (cur && cur.mod.id === fam.value) file.value = cur.name;
    const b = await wkfpDialog(wkfpLive.win, {
      title: 'Choose',
      body,
      buttons: ['OK', 'Cancel'],
      check: (btn) => btn !== 'OK' || !!file.value,
    });
    if (b !== 'OK') return;
    state.exp[kind] = {
      mod: fams.find((m) => m.id === fam.value),
      name: file.value,
      file: map.get(file.value),
    };
    paint();
  }

  /**
   * The programming record for expert mode, if enabled.
   * Never guess the ZB when several share the files; refuse instead.
   * @param {{program?: {name: string}, data?: {name: string}}} files
   * @returns {Promise<KfpAif|null|false>} null for none, false to stop.
   */
  async function expAif(files) {
    if (!state.ini.EXPERT_MIT_AIF) return null;
    const pick = state.exp.data || state.exp.program;
    if (!(await ensureTable(pick.mod))) return false;
    if (!(await vinForRecord(expModule()))) return false;
    const named = [files.program, files.data]
      .filter(Boolean)
      .map((f) => f.name)
      .join(' and ');
    const off =
      'Turn off "UIF write in expert mode" to program without a record.';
    const rows = state.tables[pick.mod.id].rows.filter(
      (r) =>
        (!files.program || r.program === files.program.name) &&
        (!files.data || r.data === files.data.name)
    );
    let row = rows.length === 1 ? rows[0] : null;
    if (rows.length > 1) {
      const record = await moduleRecord(expModule());
      const own = String((record && record.AIF_ZB_NR) || '').trim();
      row = rows.find((r) => r.zb === own) || null;
      if (!row) {
        await wkfpMessage(
          wkfpLive.win,
          'error',
          `${rows.length} ZB numbers in ${pick.mod.table} use ${named}, and the module's own record ` +
            `(${own || 'none'}) is not one of them, so the record cannot say which this module becomes. ` +
            (files.data
              ? off
              : `Choose its data file as well, or ${off[0].toLowerCase()}${off.slice(1)}`)
        );
        return false;
      }
    }
    if (!row) {
      await wkfpMessage(
        wkfpLive.win,
        'error',
        `${named} ${files.program && files.data ? 'belong together to' : 'belongs to'} no ZB number in ${pick.mod.table}, so the record has none to name. ${off}`
      );
      return false;
    }
    return {
      vin: state.vin,
      zb: row.zb,
      sw: row.sw,
      changeIndex: row.swIndex,
      approval: row.typ,
    };
  }

  /** Prog. Data / Prog. Program / Program. */
  async function expProgram(only) {
    const e = state.exp;
    const files = {};
    if (e.program && only !== 'data')
      files.program = { name: e.program.name, file: e.program.file };
    if (e.data && only !== 'program')
      files.data = { name: e.data.name, file: e.data.file };
    const aif = await expAif(files);
    if (aif === false) return;
    const mod = expModule();
    await runProgramming({
      mod,
      what: `the ${only || 'program and data'} into the ECU at address ${mod.address}`,
      files,
      only,
      expert: true,
      programIsNew: !!files.program,
      aif,
      okText:
        only === 'data'
          ? 'Data programming OK'
          : only === 'program'
            ? 'Program programming OK'
            : 'Programming OK',
    });
  }

  /** Repaint only the progress bar and title. */
  function paintProgress() {
    wkfpBadge();
    $('wkfp-title').textContent = `WebKFP (${state.pct}%)`;
    $('wkfp-bar').hidden = false;
    $('wkfp-fill').style.width = `${state.pct}%`;
    $('wkfp-pct').textContent = `${state.pct}%`;
  }

  /**
   * Show the error box with its COAPI error entries.
   * @param {{step: string, info: string, errors: KfpError[]}} r
   */
  async function showError(r) {
    const texts = await wkfpCoapi().catch(() => ({}));
    const text = (code) => texts[String(code)] || `COAPI error ${code}`;
    const rows = r.errors.map((e) => ({
      code: e.code,
      level: 'PABD',
      text: `${text(e.code)}  ${e.file}, ${e.info}`,
      where: `${e.proc}:${e.line}`,
    }));
    const last = r.errors.length ? r.errors[r.errors.length - 1].code : 0;
    if (last) {
      rows.push({
        code: last,
        level: 'Error',
        text: `${text(last)}  ${r.step}`,
        where: '',
      });
      rows.push({ code: last, level: 'Error', text: text(last), where: '' });
    } else {
      rows.push({
        code: '',
        level: 'Error',
        text: `${r.step}: ${r.info}`,
        where: '',
      });
    }
    const body = document.createElement('div');
    body.className = 'wkfp-err';
    body.innerHTML = `
      <div class="wkfp-err-head">Error ${WKFP_ERR_FLASH.code}:<br><br>${esc(WKFP_ERR_FLASH.text)}</div>
      <div>COAPI error entries:</div>
      <div class="wkfp-list"><table>
        <thead><tr><th>Code</th><th>Level</th><th class="wkfp-ext">Procedure</th><th>Text</th></tr></thead>
        <tbody>${rows
          .map(
            (x) =>
              `<tr><td>${esc(String(x.code))}</td><td>${esc(x.level)}</td><td class="wkfp-ext">${esc(x.where)}</td><td>${esc(x.text)}</td></tr>`
          )
          .join('')}</tbody></table></div>
      <div class="wkfp-views">
        <label><input type="radio" name="wkfp-view" value="n" checked> Normal view</label>
        <label><input type="radio" name="wkfp-view" value="x"> Extended view</label>
      </div>`;
    const list = body.querySelector('.wkfp-list');
    body
      .querySelectorAll('input[name="wkfp-view"]')
      .forEach(
        (i) =>
          (i.onchange = () =>
            list.classList.toggle(
              'wkfp-extended',
              i.value === 'x' && i.checked
            ))
      );
    await wkfpDialog(wkfpLive.win, {
      title: 'Error',
      cls: 'wkfp-err-dlg',
      body,
      buttons: ['OK'],
    });
  }

  // ---- diagnosis mode ----

  const DIAG_RULE = '--------------------------------------';

  /** @returns {KfpModule|null} The module Diagnosis talks to. */
  function diagModule() {
    if (state.exp) return expReady() ? expModule() : null;
    return state.mod;
  }

  /**
   * Run the script's read jobs in order.
   * @param {KfpModule} mod
   * @param {Array<string|[string, object]>} jobs - Job names, optionally with params.
   * @returns {Promise<Array<object|null>>} null for jobs the script lacks.
   */
  async function diagJobs(mod, jobs) {
    const exec = await wkfpScript(mod);
    const base = jobBase(mod);
    // only jobs the script's dispatcher names
    const known = new Set(
      ((exec.procs && exec.procs.cabimain) || [])
        .map((t) => t && t.v)
        .filter((v) => typeof v === 'string')
    );
    const out = [];
    for (const entry of jobs) {
      const [job, params] = Array.isArray(entry) ? entry : [entry, null];
      if (!known.has(job)) {
        out.push(null);
        continue;
      }
      setStatus(`${job}...`);
      const r = await kfp.runJob(exec, job, {
        ...base,
        params: params || (job === 'SG_STATUS_LESEN' ? { HWNR_IS_NEW: 0 } : {}),
      });
      out.push(r.unsupported ? null : r);
    }
    return out;
  }

  /** "label: value" lines for the results that were set. */
  function diagLines(params, fields) {
    const lines = [];
    for (const f of fields) {
      if (f === '') {
        if (lines.length && lines[lines.length - 1] !== '') lines.push('');
        continue;
      }
      const [label, names, fmt] = f;
      const name = names.find(
        (n) => params[n] !== undefined && params[n] !== ''
      );
      if (!name) continue;
      const v = params[name];
      lines.push(`${label}: ${fmt ? fmt(v) : String(v).trim()}`);
    }
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  const hex = (n) => (v) =>
    Number(v).toString(16).toUpperCase().padStart(n, '0');

  /** Show a Diagnosis result as text. */
  function diagShow(text) {
    const pre = document.createElement('pre');
    pre.className = 'wkfp-logview';
    pre.textContent = text;
    return wkfpDialog(wkfpLive.win, {
      title: 'Show file content',
      cls: 'wkfp-log-dlg',
      body: pre,
      buttons: ['OK'],
    });
  }

  /**
   * Run a Diagnosis or Special key and show its text or errors.
   * @param {string[]|((mod: KfpModule) => Promise<Array<object|null>>)} jobs -
   *   Job names, or a function running them (results carry `job`).
   * @param {(results: Array<object|null>) => string|null} render - null if
   *   the script has none of the jobs.
   */
  async function diagRun(jobs, render) {
    const mod = diagModule();
    if (!mod || state.running) return;
    state.running = true;
    paint();
    let text = null;
    let fail = null;
    try {
      const results =
        typeof jobs === 'function'
          ? await jobs(mod)
          : await diagJobs(mod, jobs);
      const failed = results.find((r) => r && !r.ok);
      if (failed && results.every((r) => !r || !r.ok))
        fail = {
          step:
            typeof jobs === 'function'
              ? failed.job
              : jobs[results.indexOf(failed)],
          ...failed,
        };
      else text = render(results);
    } catch (e) {
      fail = {
        step: 'WebKFP',
        info: (e && e.message) || String(e),
        errors: [],
      };
    }
    state.running = false;
    setStatus('');
    paint();
    if (fail) return showError(fail);
    if (text == null)
      return wkfpMessage(
        wkfpLive.win,
        'info',
        'The function is not implemented at the moment!'
      );
    return diagShow(text);
  }

  /** ECU Status: references, ZIF, ZIF backup, status byte. */
  function diagStatus() {
    const blocks = [
      ['Entries of data reference', 'DATEN_REF'],
      ['Entries of HW reference', 'HW_REF'],
      ['Entries of ZIF', 'ZIF'],
      ['Entries of ZIF-Backup', 'ZIF_BACKUP'],
    ];
    return diagRun(
      ['DATEN_REFERENZ', 'HW_REFERENZ', 'ZIF', 'ZIF_BACKUP', 'SG_STATUS_LESEN'],
      (rs) => {
        if (rs.every((r) => !r)) return null;
        const out = [];
        blocks.forEach(([title, p], i) => {
          const r = rs[i];
          if (!r || !r.ok) return;
          out.push(
            `${title}:`,
            DIAG_RULE,
            ...diagLines(r.params, [
              ['ECU identifier', [`${p}_SG_KENNUNG`]],
              ['Project', [`${p}_PROJEKT`]],
              ['Program version', [`${p}_PROGRAMM_STAND`]],
              ['Data version', [`${p}_DATENSATZ`]],
              ['BMW hardware number', [`${p}_BMW_HW`]],
              ['BMW program version', [`${p}_BMW_PST`]],
              ['Status', [`${p}_STATUS`], hex(2)],
            ]),
            DIAG_RULE,
            ''
          );
        });
        const st = rs[4];
        if (st && st.ok && st.params.SG_STATUS !== undefined)
          out.push(`ECU-Status: ${hex(2)(st.params.SG_STATUS)}`, DIAG_RULE);
        return out.join('\n');
      }
    );
  }

  /** ECU Ident: identification and physical hardware number. */
  function diagIdent() {
    return diagRun(['SG_IDENT_LESEN', 'SG_PHYS_HWNR_LESEN'], ([id, phys]) => {
      if (!id && !phys) return null;
      const out = ['Entries of ECU identification:', DIAG_RULE];
      if (id && id.ok) {
        const p = { ...id.params };
        // build the date from its parts if needed
        if (p.ID_DATUM === undefined && p.ID_DATUM_TAG !== undefined)
          p.ID_DATUM = `${p.ID_DATUM_TAG}.${p.ID_DATUM_MONAT}.${p.ID_DATUM_JAHR}`;
        if (p.ID_DATUM === undefined && p.ID_DATUM_KW !== undefined)
          p.ID_DATUM_WOCHE = `week ${p.ID_DATUM_KW}, ${p.ID_DATUM_JAHR}`;
        out.push(
          ...diagLines(p, [
            ['BMW part number', ['ID_BMW_NR']],
            ['BMW hardware number', ['ID_HW_NR']],
            '',
            ['Coding index', ['ID_COD_INDEX', 'ID_CODE_IND']],
            ['Diagnosis index', ['ID_DIAG_INDEX', 'ID_DIAG_IND']],
            ['Variant index', ['ID_VAR_INDEX']],
            ['Bus index', ['ID_BUS_INDEX']],
            '',
            ['Manufacturing date (DD.MM.YYYY)', ['ID_DATUM']],
            ['Manufacturing date', ['ID_DATUM_WOCHE']],
            '',
            ['Supplier number', ['ID_LIEF_NR']],
            ['Supplier', ['ID_LIEF_TEXT']],
            '',
            ['Software number', ['ID_SW_NR']],
            ['Software number (message catalogue version)', ['ID_SW_NR_MCV']],
            ['Software number (functional software version)', ['ID_SW_NR_FSV']],
            ['Software number (operating system version)', ['ID_SW_NR_OSV']],
            ['Software number (reserved - currently unused)', ['ID_SW_NR_RES']],
          ]),
          DIAG_RULE
        );
      }
      if (phys && phys.ok)
        out.push(
          '',
          ...diagLines(phys.params, [
            ['Physical Hardware number', ['PHYSIKALISCHE_HW_NR']],
          ]),
          DIAG_RULE
        );
      return out.join('\n');
    });
  }

  /** ECU internal temperature. */
  function diagTemp() {
    return diagRun(['SG_INNENTEMP_LESEN'], ([t]) => {
      if (!t) return null;
      const unit = String(t.params.SG_INNENTEMP_EINH || '').trim();
      return [
        'Entries of ECU internal temperature:',
        DIAG_RULE,
        ...diagLines(t.params, [
          [
            'internal ECU temperature',
            ['SG_INNENTEMP'],
            (v) =>
              `${v} ${!unit || /^(°?C|degC|Grad C)$/i.test(unit) ? 'degrees C' : unit}`,
          ],
        ]),
      ].join('\n');
    });
  }

  // ---- special mode ----

  /** Message for an unavailable function. */
  function notImplemented() {
    return wkfpMessage(
      wkfpLive.win,
      'info',
      'The function is not implemented at the moment!'
    );
  }

  /**
   * Read numbered records from 1 until refused or `more` says stop.
   * @param {KfpModule} mod
   * @param {string} job
   * @param {string} arg - Record-number parameter.
   * @param {(r: object) => boolean} more
   * @returns {Promise<Array<object|null>>} [null] if the script lacks the job.
   */
  async function specialRecords(mod, job, arg, more) {
    const out = [];
    for (let n = 1; n <= 16; n++) {
      const [r] = await diagJobs(mod, [[job, { [arg]: String(n) }]]);
      if (!r) return out.length ? out : [null];
      if (!r.ok) {
        if (!out.length) out.push({ ...r, job });
        break;
      }
      out.push({ ...r, job });
      if (!more(r)) break;
    }
    return out;
  }

  /** Read UIF: every user info field entry. */
  function specialAif() {
    return diagRun(
      (mod) =>
        specialRecords(mod, 'SG_AIF_LESEN', 'AIF_NUMMER', (r) => {
          const free = Number(r.params.AIF_ANZ_FREI);
          return Number.isFinite(free) && free !== 0;
        }),
      (records) => {
        if (!records[0]) return null;
        const out = ['Entries of user info field:', '', DIAG_RULE];
        records.forEach((r, i) => {
          out.push(
            ` Entry ${i + 1}:`,
            '',
            ...diagLines(r.params, [
              ['VIN', ['AIF_FG_NR']],
              ['Date', ['AIF_DATUM']],
              ['Change index', ['AIF_AENDERUNGS_INDEX']],
              ['Software number', ['AIF_SW_NR']],
              ['Authority number', ['AIF_BEHOERDEN_NR']],
              ['Assembly number', ['AIF_ZB_NR']],
              ['Serial number', ['AIF_SERIEN_NR']],
              ['Programming number', ['AIF_PROG_NR']],
              ['Mileage', ['AIF_KM']],
              ['Dealer number', ['AIF_HAENDLER_NR']],
            ]),
            '',
            DIAG_RULE
          );
        });
        const free = records[records.length - 1].params.AIF_ANZ_FREI;
        if (free !== undefined && free !== '')
          out.push(`Free entries: ${free}`);
        return out.join('\n');
      }
    );
  }

  /** ECU baudrates the module supports. */
  function specialBaud() {
    return diagRun(
      (mod) =>
        specialRecords(
          mod,
          'BAUDRATE_LESEN',
          'BAUDRATE_NUMMER',
          (r) => String(r.params.BAUDRATE ?? '').trim() !== ''
        ),
      (records) => {
        if (!records[0]) return null;
        const out = ['Possible baudrates of the ECU:', DIAG_RULE];
        records.forEach((r, i) => {
          const bd = String(r.params.BAUDRATE ?? '').trim();
          if (bd) out.push(`Baudrate ${i + 1}: ${bd} Bd`, DIAG_RULE);
        });
        return out.join('\n');
      }
    );
  }

  /**
   * Confirm, then run a writing job and report the result.
   * @param {string} job - Job name, or [name, params].
   * @param {string} question
   * @param {string} done - Success message.
   */
  async function specialWrite(job, question, done) {
    const name = Array.isArray(job) ? job[0] : job;
    const mod = diagModule();
    if (!mod || state.running) return;
    if (typeof webOnSharedCar === 'function' && webOnSharedCar())
      return wkfpMessage(
        wkfpLive.win,
        'error',
        "WebKFP writes over this computer's own cable only, not over a shared car."
      );
    const go = await wkfpMessage(wkfpLive.win, 'question', question, [
      'Yes',
      'No',
    ]);
    if (go !== 'Yes') return;
    state.running = true;
    paint();
    let r = null;
    let fail = null;
    try {
      [r] = await diagJobs(mod, [job]);
      if (r && !r.ok) fail = { step: name, ...r };
    } catch (e) {
      fail = {
        step: 'WebKFP',
        info: (e && e.message) || String(e),
        errors: [],
      };
    }
    state.running = false;
    setStatus('');
    paint();
    if (fail) return showError(fail);
    if (!r) return notImplemented();
    return wkfpMessage(wkfpLive.win, 'info', done);
  }

  /** Storage key prefix for calibration values. */
  const WKFP_ABGL_STORE = 'bmweb.webkfp.abgleich.';

  /** @returns {string} Storage key for a module's calibration values. */
  function abglKey(mod) {
    return WKFP_ABGL_STORE + String(mod.folder || mod.id).toUpperCase();
  }

  /**
   * Stored calibration values for a module, or null.
   * @param {KfpModule} [mod] - Defaults to the Diagnosis module.
   * @returns {string|null}
   */
  function abglStored(mod) {
    const m = mod || diagModule();
    if (!m) return null;
    try {
      return localStorage.getItem(abglKey(m));
    } catch (e) {
      return null;
    }
  }

  /** Read Calib.: read and store calibration values for Write Calib. */
  function specialAbglRead() {
    return diagRun(['ABGLEICHWERTE_LESEN'], ([r]) => {
      if (!r) return null;
      const v = String(r.params.ABGLEICHWERTE_LESEN_WERT ?? '').trim();
      if (v.length >= 1024)
        throw new Error('AbgleichDaten > COAPIKF_MAX_DDE_ABGLEICHWERTE');
      const mod = diagModule();
      try {
        localStorage.setItem(abglKey(mod), v);
      } catch (e) {
        /* storage unavailable */
      }
      paint();
      return ['Calibration values:', DIAG_RULE, v || '(none)'].join('\n');
    });
  }

  /** Write Calib.: write the stored values back to the module. */
  function specialAbglWrite() {
    const v = abglStored();
    if (v == null) return notImplemented();
    return specialWrite(
      ['ABGLEICHWERTE_SCHREIBEN', { ABGLEICHWERTE_SCHREIBEN_WERT: v }],
      `Write the calibration values read earlier back into the ECU?\n\n${v}`,
      'Calibration values written.'
    );
  }

  /**
   * Switch the module's diagnosis protocol.
   * @param {string} job - VS20_MODE or D2_MODE.
   * @param {string} name
   */
  function specialMode(job, name) {
    return specialWrite(
      job,
      `Switch the ECU to ${name} mode?`,
      `ECU switched to ${name} mode.`
    );
  }

  // ---- menu dialogs ----
  /** Show the last programming's log. */
  function showLog() {
    const pre = document.createElement('pre');
    pre.className = 'wkfp-logview';
    pre.textContent = state.log.length ? state.log.join('\n') : '(empty)';
    wkfpDialog(wkfpLive.win, {
      title: 'ERROR.LOG',
      cls: 'wkfp-log-dlg',
      body: pre,
      buttons: ['OK'],
    });
  }

  /** Clear the ZB, VIN and expert setup; return to the main window. */
  function clearFields() {
    if (state.running) return;
    state.mod = null;
    state.row = null;
    state.vin = '';
    state.exp = null;
    state.mode = 'main';
    setStage('');
    setStatus('');
    paint();
  }

  /** Ini Options dialog. */
  async function iniOptions() {
    const ini = state.ini;
    const cb = (key, label, off) =>
      `<label class="wkfp-cb${off ? ' wkfp-off' : ''}"><input type="checkbox" data-k="${key}"${ini[key] ? ' checked' : ''}${off ? ' disabled' : ''}> ${label}</label>`;
    const dir = (label, value) =>
      `<div class="wkfp-dir">${esc(label)}<div><input class="wkfp-input" value="${esc(value)}" disabled><button class="wkfp-btn" disabled>...</button></div></div>`;
    const body = document.createElement('div');
    body.className = 'wkfp-ini';
    body.innerHTML = `
      <div class="wkfp-group wkfp-lang">Sprache / Language <select class="wkfp-input"><option>English</option></select></div>
      <div class="wkfp-ini-cols">
        <div class="wkfp-group">
          ${cb('U_PROG', 'Programming voltage', true)}
          ${cb('ANZEIGE_U_PROG', 'Show programming voltage', true)}
          ${cb('SCHNELLE_BAUDRATE', 'Fast baudrate')}
          ${cb('TEST_CHECKSUMME', 'Test Checksum')}
          <div class="wkfp-gap"></div>
          ${cb('PROGRAMM_ERZWINGEN', 'Force program programming in comfort mode')}
          <div class="wkfp-gap"></div>
          ${cb('BSU_ZULASSEN', 'activate Bootsectorupdate', true)}
          <div class="wkfp-gap"></div>
          ${cb('UBATT_PRUEFEN', 'Check battery / ignition (KL15) from the cable')}
        </div>
        <div class="wkfp-group">
          ${cb('AIF_SCHREIBEN_NACH_DATEN', 'UIF write after data')}
          ${cb('AIF_SCHREIBEN_NACH_PROGRAMM', 'UIF write after program')}
          ${cb('EXPERT_MIT_AIF', 'UIF write in expert mode')}
          ${cb('KOMFORT_MIT_AIF', 'UIF write in comfort mode')}
        </div>
      </div>
      <div class="wkfp-group wkfp-levels">
        <label>PABD format<select class="wkfp-input" disabled><option>IPO</option></select></label>
        <label>API tracelevel<select class="wkfp-input" disabled><option>1</option></select></label>
        <label>IFH tracelevel<select class="wkfp-input" disabled><option>1</option></select></label>
      </div>
      <div class="wkfp-group">
        ${dir('Directory for error file "error.log"', '(this browser)')}
        ${dir('Base directory for working directories of WinKFPT', state.source === 'hf' ? 'Hugging Face: bmw-files/sp-daten' : state.folderName)}
      </div>`;
    const b = await wkfpDialog(wkfpLive.win, {
      title: 'Ini Options',
      cls: 'wkfp-ini-dlg',
      body,
      buttons: ['OK', 'Cancel'],
    });
    if (b !== 'OK') return;
    body.querySelectorAll('input[data-k]:not([disabled])').forEach((i) => {
      ini[i.dataset.k] = i.checked;
    });
    wkfpSaveIni(ini);
    paint();
  }

  function showInterface() {
    const gw = new URLSearchParams(location.search).get('gateway');
    wkfpMessage(
      wkfpLive.win,
      'info',
      `HW interface: STD:OBD\n\n${gw ? `Gateway: ${gw}` : "This computer's own cable."}`
    );
  }
  async function showProtocol() {
    const mods = state.mod ? [state.mod] : await wkfpFamilies();
    wkfpMessage(
      wkfpLive.win,
      'info',
      mods
        .map(
          (m) =>
            `${m.folder}: address ${m.address}${m.protocol ? `, ${m.protocol}` : ''}`
        )
        .join('\n')
    );
  }

  /**
   * Restore the saved choice; an imported folder must be imported again.
   * @returns {Promise<void>}
   */
  async function restoreChoice() {
    const c = wkfpLoadChoice();
    if (!c) return;
    state.vin = c.vin || '';
    if (c.source === 'local') {
      state.folderName = c.folderName || '';
      setStatus(
        `Import ${state.folderName || 'the SP-Daten folder'} again to continue where you left off`
      );
      return;
    }
    const fams = await wkfpFamilies();
    const fam = (id) => fams.find((m) => m.id === id) || null;
    setStatus('Restoring the last selection...');
    try {
      if (c.exp) {
        const file = async (x) => {
          const mod = x && fam(x.mod);
          const map = mod && (await familyFiles(mod));
          return map && map.has(x.name)
            ? { mod, name: x.name, file: map.get(x.name) }
            : null;
        };
        state.exp = {
          pabd: fam(c.exp.pabd),
          sgbd: c.exp.sgbd || '',
          address: c.exp.address || '',
          data: await file(c.exp.data),
          program: await file(c.exp.program),
          naab: await file(c.exp.naab),
        };
      } else if (c.mod && fam(c.mod)) {
        const mod = fam(c.mod);
        state.mod = mod;
        if (c.zb && (await ensureTable(mod)))
          state.row =
            state.tables[mod.id].rows.find((r) => r.zb === c.zb) || null;
      }
    } finally {
      setStatus('');
    }
  }

  paint();
  if (wkfpLive.pending) {
    const answer = wkfpLive.pending;
    wkfpLive.pending = null;
    answer();
  }
  // once per page
  if (!wkfpLive.restored) {
    wkfpLive.restored = 'restoring';
    const done = () => {
      wkfpLive.restored = true;
      paint();
    };
    restoreChoice().then(done, done);
  }
  // prefetch the index
  wkfpSpdIndex();
}
