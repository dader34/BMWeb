/**
 * @file BMWeb Scanner: a full car scan modelled on BMW Scanner 1.4.0.9.
 * Identifies each module with raw telegrams (no SGBD), reads its fault
 * counts and writes one log. Data and formatting live in scanner-data.js.
 */

/* exported showScanner */

/** Identification line parameters. */
const scannerDs2Comm = () => ({ ...SCANNER_COMM.ds2Ident });
const scannerKwpComm = () => ({ ...SCANNER_COMM.kwpIdent });

/**
 * Identify one module over DS2, then KWP2000, holding the bus throughout.
 * A unit flagged for it is also asked in KWP2000 at its DS2 address.
 * @param {ScannerModule} m
 * @returns {Promise<{id: ScannerIdent, raw: number[], addr: number}|null>}
 *   Null if silent; `addr` is the address that answered.
 */
function scannerIdentify(m) {
  const pa = scannerPasoft();
  if (pa) return scannerIdentifyPasoft(pa, m);
  return withBusLock(async () => {
    if (!scannerKwpOnly(m)) {
      try {
        const r = await webBusRawExchange(
          [m.address, 4, 0x00],
          scannerDs2Comm()
        );
        const id = scannerParseDs2Ident(r);
        if (id) return { id, raw: Array.from(r), addr: m.address };
      } catch (e) {
        // absent, or KWP2000 only
      }
    }
    if (scannerTriesKwp(m)) {
      for (const addr of scannerKwpAddresses(m)) {
        try {
          const r = await webBusRawExchange(
            [0xb8, addr, 0xf1, 0x02, 0x1a, 0x80],
            scannerKwpComm()
          );
          const id = scannerParseKwpIdent(r);
          if (id) return { id, raw: Array.from(r), addr };
        } catch (e) {
          // silent
        }
      }
    }
    return null;
  });
}

/**
 * KWP2000 addresses to ask a unit at, in order.
 * @param {ScannerModule} m
 * @returns {number[]}
 */
function scannerKwpAddresses(m) {
  const own = scannerKwpAddress(m);
  return m.flags & SCANNER_FLAG.kwpAtDs2 && own !== m.address
    ? [own, m.address]
    : [own];
}

/**
 * The PA Soft cable, if connected and no K+DCAN cable is.
 * @returns {PasoftCable|null}
 */
function scannerPasoft() {
  if (typeof webBus !== 'undefined' && webBus && webBus.connected) return null;
  if (typeof pasoftCable === 'undefined' || !pasoftCable) return null;
  return pasoftCable.connected ? pasoftCable : null;
}

/**
 * Whether a cable the scanner can use is connected.
 * @returns {boolean}
 */
const scannerConnected = () =>
  (typeof webBus !== 'undefined' && !!webBus && webBus.connected) ||
  !!scannerPasoft();

/** Modules PA Soft talks to with slow bus timing. */
const SCANNER_PASOFT_SLOW = ['DME', 'DME2', 'SRS', 'TEL', 'SBE', 'URS'];

/**
 * Identify one module through the PA Soft cable's own adapter commands.
 * @param {PasoftCable} pa
 * @param {ScannerModule} m
 * @returns {Promise<{id: ScannerIdent, raw: number[]}|null>}
 */
function scannerIdentifyPasoft(pa, m) {
  const slow = SCANNER_PASOFT_SLOW.includes(m.name);
  return pa.run(async (port) => {
    if (!scannerKwpOnly(m)) {
      const r = await port.identifyDs2(m.address, slow);
      const id = r.status === 'ok' && scannerParseDs2Ident(r.reply);
      if (id) return { id, raw: Array.from(r.reply), addr: m.address };
    }
    if (scannerTriesKwp(m)) {
      for (const addr of scannerKwpAddresses(m)) {
        const r = await port.identifyKwp(addr);
        const id = r.status === 'ok' && scannerParseKwpIdent(r.reply);
        if (id) return { id, raw: Array.from(r.reply), addr };
      }
    }
    return null;
  });
}

/**
 * The telegram link over whichever cable is connected; logs to `rec` if given.
 * @param {string[]} [rec]
 * @returns {ScannerLink}
 */
const scannerLink = (rec) => {
  const pa = scannerPasoft();
  const base = pa
    ? scannerPasoftLink(pa)
    : scannerProcLink(webBusRawExchange, withBusLock);
  if (!rec) return base;
  const hex = (a) =>
    Array.from(a || [], (b) => b.toString(16).padStart(2, '0')).join(' ');
  const noted = (kind, fn) => async (addr, payload) => {
    const out = `${kind} ${hex([addr])}: ${hex(payload)}`;
    try {
      const r = await fn(addr, payload);
      rec.push(`${out}  ->  ${r && r.length ? hex(r) : '(empty)'}`);
      return r;
    } catch (e) {
      rec.push(`${out}  ->  ${(e && (e.ifh || e.message)) || e}`);
      throw e;
    }
  };
  const out = {
    ...base,
    ds2: noted('DS2', base.ds2),
    kwp: noted('KWP', base.kwp),
  };
  if (base.word)
    out.word = async (w, addr, payload, mode) => {
      const pl = payload.length ? ' ' + hex(payload) : '';
      const what = `word ${w.toString(16).padStart(4, '0')} ${hex([addr])}:${pl}`;
      try {
        const r = await base.word(w, addr, payload, mode);
        rec.push(`${what}  ->  ${r && r.length ? hex(r) : '(empty)'}`);
        return r;
      } catch (e) {
        rec.push(`${what}  ->  ${(e && e.message) || e}`);
        throw e;
      }
    };
  return out;
};

/** Tool button glyphs by tool id. */
const SCANNER_GLYPH = {
  ident: 'car-ident',
  page1: 'page-1',
  page2: 'page-2',
  page3: 'page-3',
  page4: 'page-4',
  scan: 'scan',
  clear: 'clear-dtc',
  settings: 'settings',
  stop: 'stop',
};

/**
 * Read the fault and shadow-memory counts; null where not given.
 * @param {ScannerModule} m
 * @param {{kwp: boolean, raw: number[]|null}} found - How it identified.
 * @returns {Promise<{errors: number|null, shadow: number|null}>}
 */
async function scannerCounts(m, found, rec) {
  try {
    return await scannerReadCounts(scannerLink(rec), m, found);
  } catch (e) {
    return { errors: null, shadow: null };
  }
}

/**
 * Clear one module's fault memory, then re-read its count.
 * @param {ScannerModule} m
 * @param {{kwp: boolean, raw: number[]|null}} found - How it identified.
 * @param {string[]} [rec] - Telegram log.
 * @returns {Promise<{ok: boolean, left: number|null, sent?: string[], error?: string}>}
 */
async function scannerClearFaults(m, found, rec) {
  try {
    const out = await scannerClearProc(scannerLink(rec), m, found);
    const after = await scannerCounts(m, found, rec);
    return { ok: out.ok, left: after.errors, sent: out.sent };
  } catch (e) {
    return { ok: false, left: null, error: String((e && e.message) || e) };
  }
}

/**
 * Scan I/O over the connected cable.
 * @returns {ScannerScanIo}
 */
const scannerCableIo = () => ({
  connected: scannerConnected,
  identify: scannerIdentify,
  algorithm: async (m, found) => {
    try {
      return await scannerAlgorithm(m, found, (word, addr) =>
        scannerSendWord(scannerLink(), addr, word)
      );
    } catch (e) {
      return 0;
    }
  },
  counts: scannerCounts,
  faultList: (m, found) => scannerReadFaultList(scannerLink(), m, found),
  clearFaults: scannerClearFaults,
});

/** The log's title line. */
function scannerTitle() {
  const left = `${typeof APP_NAME === 'string' ? APP_NAME : 'BMWeb'} Scanner`;
  const right = `Time: ${new Date().toLocaleString('en-US')}`;
  return (
    left + ' '.repeat(Math.max(2, 123 - left.length - right.length)) + right
  );
}

/** Rows per grid page. */
const SCANNER_PAGE_ROWS = 20;

/**
 * The modules on a page; the last page holds the rest.
 * @param {number} page - 1-based.
 * @returns {ScannerModule[]}
 */
function scannerPage(page) {
  const list = scannerGridModules();
  const pages = scannerPageCount();
  const from = (page - 1) * SCANNER_PAGE_ROWS;
  const to = page === pages ? list.length : from + SCANNER_PAGE_ROWS;
  return list.slice(from, to);
}

/**
 * The modules the grid and scan walk (all but the second DME).
 * @returns {ScannerModule[]}
 */
const scannerGridModules = () =>
  scannerUnits().filter((m) => m.name !== 'DME2');

/**
 * A module's page.
 * @param {ScannerModule} m
 * @returns {number}
 */
const scannerPageOf = (m) =>
  Math.min(
    scannerPageCount(),
    Math.floor(scannerGridModules().indexOf(m) / SCANNER_PAGE_ROWS) + 1
  );

/** @returns {number} */
const scannerPageCount = () =>
  Math.max(1, Math.ceil(scannerGridModules().length / SCANNER_PAGE_ROWS));

/**
 * Ident cell text: part number, hardware and software.
 * @param {ScannerIdent} id
 * @returns {string}
 */
const scannerIdentText = (id) => `${id.part}   hw: ${id.hw}  sw: ${id.sw}`;

/**
 * Fault count text.
 * @param {number|null|undefined} n
 * @returns {string}
 */
const scannerCountText = (n) =>
  n == null ? '' : n === 0 ? 'no errors' : n === 1 ? '1 error' : `${n} errors`;

/** Scan token; bumped to cancel the running scan. */
let _scannerToken = 0;

/** Scanner state kept between visits. */
const scannerLive = {
  page: 1,
  /** @type {Map<string, {id: ScannerIdent|null, raw: number[]|null, errors: number|null, state: string}>} */
  results: new Map(),
  log: '',
  running: false,
  /** Garage car the results belong to, null for none. */
  car: null,
  /** Token of the run that may still write here. */
  owner: 0,
  /** Grid follows the scan until the user picks a page. */
  follow: true,
};

/**
 * Show the scanner screen; for a Garage car, scans are saved to it.
 * @param {object} [opts]
 * @param {GarageCar} [opts.car] - Garage car to save scans to.
 * @param {boolean} [opts.scan] - Start a scan at once.
 * @param {boolean} [opts.ident] - Start Car ident at once.
 * @returns {void}
 */
function showScanner(opts) {
  // The original program runs here unless it failed to start or a Garage car is being scanned.
  if (
    !(opts && (opts.car || opts.scan || opts.ident || opts.classic)) &&
    typeof scannerProgram !== 'undefined' &&
    (scannerProgram.state !== 'failed' || scannerProgram.canvas)
  )
    return showScannerProgram();
  const car = (opts && opts.car) || null;
  // a run from an earlier visit is over
  _scannerToken++;
  scannerLive.running = false;
  // one car's results are never shown or used for another
  if (scannerLive.car !== (car ? car.id : null)) {
    scannerLive.car = car ? car.id : null;
    scannerLive.results.clear();
    scannerLive.log = '';
    scannerLive.page = 1;
    scannerLive.owner = 0;
  }
  // Coming back redraws without scanning again.
  lastScreen = car ? () => showScanner({ car }) : showScanner;
  setCrumbs(
    car
      ? [
          { label: 'Vehicles', fn: showChassis },
          { label: 'Garage', fn: showGarage },
          { label: garageCarLabel(car), fn: () => showGarageCar(car.id) },
          { label: 'BMWeb Scanner' },
        ]
      : [
          { label: 'Vehicles', fn: showChassis },
          { label: 'Apps', fn: showApps },
          { label: 'BMWeb Scanner' },
        ]
  );
  if (car && typeof garageRouteSet === 'function')
    garageRouteSet(`scanner/${car.id}`);
  document.body.classList.add('apps-section', 'scn-page');
  sbLeft.textContent = 'scanner';
  // Window layouts and texts, fetched once in the background.
  scannerAssetsLoad();
  view.innerHTML = '';
  const leave = () => {
    _scannerToken++;
    scannerLive.running = false;
    if (car) showGarageCar(car.id);
    else showApps();
  };
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: leave },
  ]);

  // Classic window only, whatever the setting.
  const modern = false;
  const TIP = "Tip : double-click on unit's name to explore it";
  const win = document.createElement('div');
  win.className = modern ? 'ncs-modern scn-modern' : 'wkfp-win scn-win';
  win.innerHTML = modern
    ? `
    <div class="ncsm-head">
      <div><div class="ncsm-eyebrow">Diagnostics</div><div class="ncsm-title">BMWeb Scanner</div></div>
      <div class="ncsm-menubar" id="scn-menubar"></div>
    </div>
    <div class="scn-body">
      <section class="ncsm-card scn-tools" id="scn-tools"></section>
      <section class="ncsm-card scn-gridcard"><div class="scn-grid" id="scn-grid"></div></section>
    </div>
    <div class="ncsm-status"><span id="scn-status">${esc(TIP)}</span></div>`
    : `
    <div class="wkfp-titlebar">BMWeb Scanner</div>
    <div class="wkfp-menubar" id="scn-menubar"></div>
    <div class="scn-body">
      <div class="scn-tools" id="scn-tools"></div>
      <div class="scn-grid" id="scn-grid"></div>
    </div>
    <div class="wkfp-statusbar"><span id="scn-status">${esc(TIP)}</span></div>`;
  view.appendChild(win);
  if (!modern && typeof winMaximizable === 'function') winMaximizable(win);
  const $ = (id) => win.querySelector('#' + id);
  const setStatus = (t) => {
    $('scn-status').textContent = t || TIP;
  };

  // ---- unit grid ----
  /** @type {Map<string, HTMLElement>} row per module on the page */
  const rows = new Map();
  function paintGrid() {
    const grid = $('scn-grid');
    grid.innerHTML = '';
    rows.clear();
    for (const m of scannerPage(scannerLive.page)) {
      const row = document.createElement('div');
      row.className = 'scn-row';
      row.innerHTML = `
        <button type="button" class="scn-name" title="${esc(m.desc)}">${esc(m.name)}</button>
        <div class="scn-cell scn-id"></div>
        <div class="scn-cell scn-err"></div>
        <div class="scn-cell scn-shadow"></div>
        <div class="scn-cell scn-desc">${esc(m.desc)}</div>`;
      row.querySelector('.scn-name').ondblclick = () => explore(m);
      row.querySelector('.scn-err').ondblclick = () => errorsWindow(m);
      grid.appendChild(row);
      rows.set(m.name, row);
      paintRow(m);
    }
    paintTools();
  }
  function paintRow(m) {
    const row = rows.get(m.name);
    if (!row) return;
    const r = scannerLive.results.get(m.name);
    const idCell = row.querySelector('.scn-id');
    const errCell = row.querySelector('.scn-err');
    const shadowCell = row.querySelector('.scn-shadow');
    row.classList.toggle('scn-busy', !!r && r.state === 'asking');
    // Green: no faults; blue: KWP2000; grey: no answer.
    const faults = !r
      ? null
      : r.after !== undefined && r.errors
        ? r.after
        : r.errors;
    row.classList.toggle('scn-found', !!(r && r.id));
    row.classList.toggle('scn-clean', !!(r && r.id) && faults === 0);
    row.classList.toggle('scn-kwp', !!(r && r.id && r.id.kwp));
    row.classList.toggle('scn-missing', !!r && r.state === 'silent');
    if (!r) {
      idCell.textContent = '';
      errCell.textContent = '';
      errCell.classList.remove('scn-bad');
      shadowCell.textContent = '';
      shadowCell.classList.remove('scn-bad');
      return;
    }
    shadowCell.textContent =
      r.id && r.shadow != null ? scannerCountText(r.shadow) : '';
    shadowCell.classList.toggle('scn-bad', !!(r.id && r.shadow));
    if (r.state === 'asking') idCell.textContent = 'scanning…';
    else if (r.id) idCell.textContent = scannerIdentText(r.id);
    else idCell.textContent = '<not found>';
    idCell.title = r.raw
      ? 'Answer: ' + r.raw.map((b) => b.toString(16).padStart(2, '0')).join(' ')
      : '';
    errCell.textContent = r.id
      ? scannerCountText(r.errors) +
        (r.after !== undefined && r.errors
          ? ` → ${r.after == null ? '?' : r.after}`
          : '')
      : '';
    errCell.classList.toggle('scn-bad', !!faults);
    row.querySelector('.scn-name').textContent =
      scannerUnitLabel(m, r.alg) + (r.id && r.id.kwp ? '*' : '');
  }

  // ---- tool buttons and menus ----
  const tools = () => [
    {
      id: 'ident',
      label: 'Car ident',
      icon: '🚗',
      on: !scannerLive.running,
      fn: carIdent,
    },
    ...Array.from({ length: scannerPageCount() }, (_, i) => ({
      id: 'page' + (i + 1),
      label: `Page ${i + 1}`,
      icon: '▤',
      on: true,
      active: scannerLive.page === i + 1,
      fn: () => {
        scannerLive.page = i + 1;
        scannerLive.follow = false;
        paintGrid();
      },
    })),
    {
      id: 'scan',
      label: 'Scan!',
      icon: '⌕',
      on: !scannerLive.running,
      fn: scan,
    },
    {
      id: 'clear',
      label: 'Clear DTC',
      icon: '✎',
      on: !scannerLive.running,
      fn: clearDtc,
    },
    { id: 'settings', label: 'Settings', icon: '⚙', on: false, fn: () => {} },
    { id: 'stop', label: 'Stop', icon: '⊘', on: scannerLive.running, fn: stop },
  ];
  function paintTools() {
    const box = $('scn-tools');
    box.innerHTML = '';
    for (const t of tools()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className =
        (modern ? 'btn scn-tool' : 'scn-tool') +
        (t.active ? ' scn-active' : '');
      b.disabled = !t.on;
      const glyph = SCANNER_GLYPH[t.id];
      if (glyph) b.classList.add('scn-has-glyph', 'scn-ico-' + glyph);
      b.title = t.label;
      // the icon shows until the glyph pictures have loaded
      b.innerHTML =
        (glyph ? '<span class="scn-glyph"></span>' : '') +
        `<span class="scn-icon">${t.icon}</span><span class="scn-label">${esc(t.label)}</span>`;
      b.onclick = () => t.fn();
      box.appendChild(b);
    }
    paintMenu();
  }
  const menus = () => [
    [
      'Scanner',
      [
        ['Car ident', !scannerLive.running, carIdent],
        ['Scan!', !scannerLive.running, scan],
        ['Stop', scannerLive.running, stop],
        ['Exit', true, leave],
      ],
    ],
    [
      'Units',
      Array.from({ length: scannerPageCount() }, (_, i) => [
        `Page ${i + 1}`,
        true,
        () => {
          scannerLive.page = i + 1;
          scannerLive.follow = false;
          paintGrid();
        },
      ]),
    ],
    ['View log', [['Scan log', !!scannerLive.log, viewLog]]],
    [
      'Help',
      [
        ['About', true, about],
        ...(typeof showScannerProgram === 'function'
          ? [
              [
                'Original BMW Scanner…',
                !scannerLive.running,
                showScannerProgram,
              ],
            ]
          : []),
      ],
    ],
  ];
  let openMenu = null;
  const closeMenu = () => {
    if (openMenu) openMenu.remove();
    openMenu = null;
  };
  function paintMenu() {
    const bar = $('scn-menubar');
    bar.innerHTML = '';
    for (const [name, items] of menus()) {
      const b = document.createElement('button');
      b.className = modern ? 'btn ncsm-menu' : 'wkfp-menu';
      b.textContent = modern ? `${name} ▾` : name;
      b.onclick = (e) => {
        e.stopPropagation();
        const wasMine = openMenu && openMenu.dataset.menu === name;
        closeMenu();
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

  // ---- actions ----
  const message = (kind, text, buttons, title) =>
    wkfpMessage(win, kind, text, buttons, title);

  async function needCable(where = win) {
    if (scannerConnected()) return true;
    await wkfpMessage(
      where,
      'warn',
      'No cable is connected. Connect it in the top bar first.'
    );
    return false;
  }

  function begin() {
    const token = ++_scannerToken;
    scannerLive.running = true;
    scannerLive.owner = token;
    scannerLive.follow = true;
    paintTools();
    // a run stops when it is cancelled or its screen is left
    const alive = () => token === _scannerToken && win.isConnected;
    /** Whether a newer run or another car has taken over. */
    alive.replaced = () => token !== scannerLive.owner;
    return alive;
  }
  /**
   * End a run; a newer run's state is left alone.
   * @param {{replaced: () => boolean}} alive - the run's own check
   */
  function end(alive) {
    if (alive.replaced()) return;
    scannerLive.running = false;
    paintTools();
  }

  /** Read and show the car's FA, VIN and odometer from the IKE and LCM. */
  async function carIdent() {
    if (!(await needCable())) return;
    await scannerAssetsLoad();
    const go = await message(
      'info',
      'Switch ON ignition and press "Continue"',
      ['Continue >', 'Cancel'],
      'Car identification'
    );
    if (go !== 'Continue >') return;
    const alive = begin();
    let info = null;
    try {
      setStatus('Car identification: reading the IKE and the LCM…');
      info = await scannerReadCarInfo(scannerLink());
    } catch (e) {
      if (!alive.replaced()) setStatus('Stopped: ' + ((e && e.message) || e));
    }
    end(alive);
    if (alive.replaced()) return;
    if (!alive() && !info) return;
    if (!info || (!info.ike && !info.lcm)) {
      setStatus(
        'Car identification: neither the IKE nor the LCM answered. Is the ignition on?'
      );
      await message(
        'warn',
        'Neither the IKE nor the LCM answered. Is the ignition on?',
        ['OK'],
        'Car identification'
      );
      return;
    }
    const car = (info.ike && info.ike.car) || (info.lcm && info.lcm.car);
    setStatus(
      car
        ? `Car identification: ${car.chassis} ${car.model} (${car.engine}, ${car.gearbox}).`
        : 'Car identification: the FA did not match a known type key.'
    );
    await wkfpDialog(win, {
      title: 'Information about car and ZCS/FA coding',
      body: scannerCarInfoBody(info),
      cls: 'scn-cidlg',
      buttons: ['Close'],
    });
  }

  /**
   * Scan every unit for its fault count; with `clear`, also clear and re-read.
   * @param {boolean} [clear]
   */
  async function scan(clear = false) {
    if (!(await needCable())) return;
    const alive = begin();
    const title = scannerTitle();
    const started = Date.now();
    const list = scannerGridModules();
    const verb = clear ? 'Clear DTC' : 'Scanning';
    // A Garage car's scan is saved, so it reads the full fault lists.
    const keep = !!car && !clear;
    /** Units read fully, and the silent ones, for the Garage. */
    const read = [];
    const silent = [];
    const { answered, cleared, error } = await scannerScanUnits({
      units: list,
      alive,
      clear,
      faults: keep,
      io: scannerCableIo(),
      on: (phase, m, r, i) => {
        if (phase === 'ask') {
          const page = scannerPageOf(m);
          if (scannerLive.follow && page !== scannerLive.page) {
            scannerLive.page = page;
            paintGrid();
          }
          setStatus(`${verb}: ${m.name} (${i + 1}/${list.length})…`);
          scannerLive.results.set(m.name, {
            id: null,
            raw: null,
            errors: null,
            state: 'asking',
          });
        } else if (phase === 'failed') {
          scannerLive.results.delete(m.name);
        } else if (phase === 'silent') {
          silent.push(m);
          scannerLive.results.set(m.name, {
            id: null,
            raw: null,
            errors: null,
            state: 'silent',
          });
        } else if (phase === 'found') {
          scannerLive.results.set(m.name, r);
        } else if (phase === 'clearing') {
          setStatus(`Clear DTC: clearing ${m.name}…`);
        } else if (phase === 'done' && alive()) {
          read.push(r);
        }
        paintRow(m);
      },
    });
    if (alive.replaced()) {
      // the car this run was for still keeps what was read
      if (keep && read.length && scannerLive.car !== car.id)
        await keepInGarage(read, silent, true);
      return;
    }
    scannerLive.log = scannerLog({
      title,
      clear,
      rows: answered.map((r) => ({
        module: r.module,
        name: scannerUnitLabel(r.module, r.alg),
        id: r.id,
        errors: r.errors,
        shadow: r.shadow == null ? null : r.shadow,
        trace: r.trace || null,
        after: clear ? (r.errors || r.shadow ? r.after : r.errors) : undefined,
      })),
    });
    const secs = Math.round((Date.now() - started) / 1000);
    if (error)
      setStatus(
        (error.lost
          ? `${verb} ended: the cable connection was lost.`
          : `${verb} ended: ${error.message}.`) +
          ` ${answered.length} unit(s) answered before that.`
      );
    else if (!alive())
      setStatus(`Stopped: ${answered.length} unit(s) answered so far.`);
    else if (clear)
      setStatus(
        `Clear DTC finished: ${cleared} unit(s) cleared in ${secs} s. View log > Scan log.`
      );
    else
      setStatus(
        `Scan finished: ${answered.length} unit(s) answered in ${secs} s. View log > Scan log.`
      );
    const stopped = !alive() || !!error;
    end(alive);
    if (keep && read.length) await keepInGarage(read, silent, stopped);
  }

  /**
   * Save a scan to the Garage car and say so.
   * @param {ScannerUnitResult[]} read
   * @param {ScannerModule[]} silent
   * @param {boolean} stopped
   */
  async function keepInGarage(read, silent, stopped) {
    const said = $('scn-status') ? $('scn-status').textContent : '';
    const report = await scannerGarageReport(car.chassis, read, silent);
    const kept = garageAddScan(car.id, { report }, { chassis: car.chassis });
    // The user may have left or rescanned meanwhile.
    if (!kept || !win.isConnected || scannerLive.running) return;
    setStatus(
      `${said} ${stopped ? 'What was read is kept' : 'Kept'} in the Garage against ${garageCarLabel(car)}.`
    );
  }

  /** Clear DTC changes the car: it asks first. */
  const clearDtc = async () => {
    if (!(await needCable())) return;
    const go = await message(
      'warn',
      'Clear the fault memory of every unit that has faults?',
      ['Clear', 'Cancel'],
      'Clear DTC'
    );
    if (go === 'Clear') await scan(true);
  };

  function stop() {
    _scannerToken++;
    scannerLive.running = false;
    for (const [name, r] of scannerLive.results)
      if (r.state === 'asking') scannerLive.results.delete(name);
    paintGrid();
    setStatus('Stopped.');
  }

  function viewLog() {
    const pre = document.createElement('pre');
    pre.className = 'wkfp-logview scn-logview';
    pre.textContent = scannerLive.log;
    wkfpDialog(win, {
      title: 'Scan log',
      body: pre,
      cls: 'scn-logdlg',
      buttons: ['Save', 'Copy', 'Close'],
      check: (b) => {
        if (b === 'Copy') {
          navigator.clipboard.writeText(scannerLive.log).then(
            () => setStatus('Log copied.'),
            () => setStatus('Copy failed.')
          );
          return false;
        }
        if (b === 'Save') {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(
            new Blob([scannerLive.log], { type: 'text/plain' })
          );
          const t = new Date();
          const p = (n) => String(n).padStart(2, '0');
          a.download = `scan-${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}.log`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          return false;
        }
        return true;
      },
    });
  }

  /**
   * Open a unit's fault list window.
   * @param {ScannerModule} m
   * @param {HTMLElement} [where] - Parent window.
   */
  async function errorsWindow(m, where = win) {
    const tell = (kind, text, buttons) =>
      wkfpMessage(where, kind, text, buttons, m.name);
    const r = scannerLive.results.get(m.name);
    if (!r || !r.id) {
      await tell(
        'info',
        `${m.name} has not answered a scan yet. Scan the car first.`,
        ['OK']
      );
      return;
    }
    if (!(await needCable(where))) return;
    await scannerAssetsLoad();
    // as the scan found the unit, so a clear here goes the way Clear DTC does
    const found = {
      kwp: !!r.id.kwp,
      raw: r.raw,
      alg: r.alg,
      addr: r.addr,
      shadow: r.shadow,
    };
    await scannerErrorsWindow(where, m, found, {
      read: async () => {
        const res = await scannerReadFaultList(scannerLink(), m, found);
        if (res.errors) r.errors = res.errors.length;
        if (res.shadow) r.shadow = res.shadow.length;
        // an earlier clear's count no longer describes the unit
        delete r.after;
        paintRow(m);
        return res;
      },
      clear: async () => {
        const go = await tell('warn', `Clear the fault memory of ${m.name}?`, [
          'Clear',
          'Cancel',
        ]);
        if (go !== 'Clear') return;
        const out = await scannerClearFaults(m, found);
        if (out.error) setStatus(`${m.name}: ${out.error}`);
      },
    });
  }

  /**
   * Open a unit's info window.
   * @param {ScannerModule} m
   */
  async function explore(m) {
    if (!(await scannerAssetsLoad())) {
      await message(
        'warn',
        'The window layouts could not be loaded (no connection to the data mirrors). Try again when online.',
        ['OK'],
        m.name
      );
      return;
    }
    return scannerUnitInfo(win, m, scannerLive.results.get(m.name), {
      errors: (where) => errorsWindow(m, where),
      link: () => (scannerConnected() ? scannerLink() : null),
    });
  }

  function about() {
    message(
      'info',
      'BMWeb Scanner\n\nA full car scan modelled on BMW Scanner 1.4.0.7.',
      ['OK'],
      'About'
    );
  }

  paintGrid();
  if (!scannerConnected())
    setStatus('Connect the cable in the top bar, then Car ident or Scan!');
  if (opts && opts.scan) whenCableIsUp(scan);
  else if (opts && opts.ident) whenCableIsUp(carIdent);

  /**
   * Run `start` once the cable has reconnected.
   * @param {() => void} start
   */
  async function whenCableIsUp(start) {
    if (typeof window !== 'undefined' && window.cableReady)
      await window.cableReady.catch(() => {});
    if (win.isConnected && !scannerLive.running) start();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    scannerIdentify,
    scannerPasoft,
    scannerCounts,
    scannerClearFaults,
    scannerCableIo,
    scannerPageOf,
    scannerDs2Comm,
    scannerKwpComm,
    scannerPage,
    scannerGridModules,
    scannerPageCount,
    scannerIdentText,
  };
}
