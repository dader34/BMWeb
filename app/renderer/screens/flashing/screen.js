// Flashing/Tuning: the flasher app's frame, shared state, log and status
// helpers, dialogs, and the History and Settings pages.
/* exported showFlashing, fbMountHidden, fbQuietly, FB_AIF_SLOTS, fbApplyLayout, fbState, fbEls, fbSetStatus, fbSetStage, fbSetStatusInPlace, fbLog, fbProgress, fbFlashingBar, fbBusy, fbConfirm, fbMessage, fbChoose, fbConfirmAck, fbPickFile, fbIsIos, fbReadBytes, fbReadText, fbSaveBytes, fbEnsureCable, fbDescribeError, fbRefreshCustomOptionsGate, fbShowOptions, fbOnSharedCar, fbRemoteAction, fbFlashRun, fbFastFlasherWanted, fbSetEcuBox, fbRefreshAll, fbDevUi, fbTesterSerial, fbSessionStart, fbSessionStop */

/** The app's skins, chosen on its own Settings page. */
const FB_SKINS = {
  modern: 'Modern',
  classic: 'Classic',
  tabs: 'Light, tabs across the top',
  rail: 'Light, dark rail down the side',
};

/**
 * The chosen skin.
 * @returns {string}
 */
function fbSkin() {
  const s = Settings.get('flashSkin', 'modern');
  return Object.prototype.hasOwnProperty.call(FB_SKINS, s) ? s : 'modern';
}

/**
 * Applies the chosen skin in place. Never redraw: that would lose the state mid-flash.
 * @returns {void}
 */
function fbApplyLayout() {
  const wrap = document.querySelector('#view .fb');
  if (!wrap) return;
  const skin = fbSkin();
  const classic = skin === 'classic';
  const other = skin === 'tabs' || skin === 'rail' ? skin : '';
  // Hides the top bar's Classic/Modern switch on this screen.
  document.body.classList.add('fb-screen-on');
  wrap.classList.toggle('fb-classic', classic);
  // Body tags so dialogs outside .fb share the skin.
  document.body.classList.toggle('fb-classic-on', classic);
  for (const s of ['tabs', 'rail']) {
    wrap.classList.toggle(`fb-skin-${s}`, s === other);
    document.body.classList.toggle(`fb-skin-${s}-on`, s === other);
  }
  let bar = wrap.querySelector('#fb-titlebar');
  if ((classic || other) && !bar) {
    bar = document.createElement('div');
    bar.className = 'fb-titlebar';
    bar.id = 'fb-titlebar';
    wrap.prepend(bar);
    fbEls.titlebar = bar;
    const cur = wrap.querySelector('.fb-rail-btn.current');
    const page = cur ? cur.id.slice('fb-rail-'.length) : 'flashing';
    bar.textContent = `BMWeb Flasher - ${FB_PAGE_TITLES[page] || page}`;
  } else if (!classic && !other && bar) {
    bar.remove();
    delete fbEls.titlebar;
  }
}

/** Page names for the title bar. */
const FB_PAGE_TITLES = {
  flashing: 'Flashing',
  tuning: 'Tuning',
  logging: 'Data logging',
  faults: 'Fault codes',
  history: 'History',
  aif: 'AIF editor',
  isn: 'ISN / EWS',
  fast: 'Fast flasher',
  settings: 'Settings',
};

/**
 * Whether the "Use the fast flasher" setting is on (off by default).
 * @returns {boolean}
 */
function fbFastFlasherWanted() {
  return Settings.get('flashUseFastFlasher', false) === true;
}

/** The tester serial in every programming-log entry. */
const fbTesterSerial = 'BMWEB';
/** Log lines kept on screen. */
const FB_LOG_LINES = 300;
/** Entries in a module's programming log (AIF). */
const FB_AIF_SLOTS = 14;

/** The screen's state, kept across visits. */
const fbState = {
  /** 'dme' | 'tcu' | 'ms43' | 'ms42' | null. */
  module: null,
  /** True while anything talks to the car. */
  running: false,
  /** Duration of the last or running operation, ms. */
  elapsed: 0,
  page: 'flashing',
  actions: [],
  tuningActions: null,
  optionsOpen: false,
  log: [],
  lastInPlace: false,
  /** The progress bar as last painted, restored on rebuild. */
  barPct: 0,
  barFlashing: false,
  dme: null,
  tcu: null,
  ms43: null,
  ms42: null,
};

/** The screen's elements, by id without the fb- prefix. @type {Object<string, HTMLElement>} */
let fbEls = {};
/** The control unit dropdown. */
let fbModuleDd = null;
/** @type {?function(Event): void} The bmweb-cable listener, registered once. */
let fbCableListener = null;
/** Whether the History listener is registered. */
let fbHistoryListening = false;

/**
 * Whether the dev setting allows loading files and Custom Options without a car.
 * @returns {boolean}
 */
function fbDevUi() {
  return !!Settings.get('flashDevUi', false);
}

// ---- screen ----
/**
 * Renders the Flashing/Tuning screen.
 * @param {string} [page] - The page to open on.
 * @returns {Promise<void>}
 */
async function showFlashing(page) {
  lastScreen = showFlashing;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Flashing/Tuning & Logging' },
  ]);
  document.body.classList.add('apps-section');
  sbLeft.textContent = 'flashing';
  fbState.actions = [
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: showApps,
    },
  ];
  setActions(fbState.actions);
  const returning = fbStateBegin();
  fbMount(view, returning);
  // The requested page, else the one last left.
  const open =
    page && page !== 'flashing' ? page : returning ? fbState.page : null;
  if (open && open !== 'flashing' && fbEls[`page-${open}`]) fbShowPage(open);
  if (typeof feedbackMaybeAsk === 'function')
    feedbackMaybeAsk(
      fbState.page || 'flashing',
      () => lastScreen === showFlashing && !!document.querySelector('#view .fb')
    );
}

/**
 * Sets up fresh state on first use; later visits keep it.
 * @returns {boolean} Whether this is a return visit.
 */
function fbStateBegin() {
  const returning = !!fbState.dme;
  if (!returning) {
    fbState.module = null;
    fbState.running = false;
    fbState.page = 'flashing';
    fbState.optionsOpen = false;
    fbState.log = [];
    fbState.lastInPlace = false;
    fbState.ecuBox = null;
    fbState.status = null;
    fbState.dme = fbDmeFreshState();
    fbState.tcu = fbTcuFreshState();
    fbState.ms43 = fbMs43FreshState();
    fbState.ms42 = fbMs42FreshState();
  }
  return returning;
}

/**
 * Builds the app's window into an element and wires it.
 * @param {HTMLElement} host - Emptied first.
 * @param {boolean} returning - Restore the earlier visit's view.
 */
function fbMount(host, returning) {
  fbState.tuningActions = null;
  host.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'fb';
  wrap.innerHTML = `
    <div class="fb-rail">
      <button class="fb-rail-btn current" id="fb-rail-flashing" title="Flashing"><svg class="fb-rail-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3L5 13.5h6L10 21l9-11h-6.5z"/></svg></button>
      <button class="fb-rail-btn" id="fb-rail-tuning" title="Tuning"><svg class="fb-rail-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10"/><path d="M18 7h2"/><circle cx="16" cy="7" r="2"/><path d="M4 17h2"/><path d="M10 17h10"/><circle cx="8" cy="17" r="2"/></svg></button>
      <button class="fb-rail-btn" id="fb-rail-logging" title="Data logging"><svg class="fb-rail-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg></button>
      <button class="fb-rail-btn" id="fb-rail-faults" title="Fault codes"><svg class="fb-rail-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 15.5H3z"/><path d="M12 10v4.5"/><circle cx="12" cy="17" r=".6"/></svg></button>
      <button class="fb-rail-btn" id="fb-rail-history" title="History"><svg class="fb-rail-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3 4v4h4"/><path d="M12 7.5V12l3 2"/></svg></button>
      <button class="fb-rail-btn fb-rail-word" id="fb-rail-aif" title="AIF" hidden><span>AIF</span></button>
      <button class="fb-rail-btn fb-rail-word" id="fb-rail-isn" title="ISN / EWS" hidden><span>EWS</span><span>ISN</span></button>
      <button class="fb-rail-btn fb-rail-word" id="fb-rail-fast" title="Fast flasher" hidden><span>FAST</span></button>
      <button class="fb-rail-btn" id="fb-rail-settings" title="Settings"><svg class="fb-rail-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2.6"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg></button>
    </div>
    <div class="fb-main">
      <div class="fb-topbar" id="fb-topbar">
        <div class="fb-module" id="fb-module"></div>
        <div class="fb-ecu" id="fb-ecu">Select a control unit</div>
        <button class="btn primary fb-identify" id="fb-identify" disabled>Identify ECU</button>
      </div>

      <div class="fb-page" id="fb-page-flashing">
        <div class="fb-flashing" id="fb-flashing-main">
          <div class="fb-log-wrap">
            <div class="fb-log" id="fb-log"></div>
            <button class="fb-log-clear" id="fb-log-clear" title="Clear the log">clear</button>
          </div>
          <div class="fb-side">
            <div class="fb-actions" id="fb-actions">
              ${fbDmePanelHtml()}
              ${fbTcuPanelHtml()}
              ${fbMs43PanelHtml()}
              ${fbMs42PanelHtml()}
            </div>
            <div class="fb-custom" id="fb-custom" hidden>
              <button class="btn fb-wide" id="fb-custom-open">&#x2699;&#xFE0E; Custom Options</button>
              <div class="fb-faint" id="fb-custom-summary"></div>
            </div>
          </div>
        </div>
        <div class="fb-options" id="fb-options" hidden>
          ${fbOptionsHtml()}
        </div>
      </div>

      <div class="fb-page" id="fb-page-tuning" hidden></div>

      <div class="fb-page fb-page-logging" id="fb-page-logging" hidden></div>

      ${fbFaultsPageHtml()}

      <div class="fb-page" id="fb-page-history" hidden>
        <div class="fb-row">
          <button class="btn" id="fb-history-log" disabled>Open Log</button>
          <button class="btn" id="fb-history-files" disabled>Save Files</button>
          <button class="btn" id="fb-history-remove" disabled>Remove</button>
          <button class="btn danger" id="fb-history-clear">Clear History</button>
          <span class="fb-mono fb-dim" id="fb-history-count"></span>
        </div>
        <div class="fb-table-wrap">
          <table class="fb-table" id="fb-history-table">
            <thead><tr><th>Date</th><th>Operation</th><th>Result</th><th>Car</th><th>Details</th><th></th></tr></thead>
            <tbody></tbody>
          </table>
        </div>
        <div class="fb-mono fb-dim" id="fb-history-status">Select a session to see how it ended.</div>
      </div>

      ${fbAifEdPageHtml()}

      ${fbIsnPageHtml()}

      ${fbFastPageHtml()}

      <div class="fb-page" id="fb-page-settings" hidden>
        <div class="fb-section">
          <div class="fb-code">SKIN</div>
          <select id="fb-set-skin">
            ${Object.entries(FB_SKINS)
              .map(([v, label]) => `<option value="${v}">${label}</option>`)
              .join('')}
          </select>
          <div class="fb-dim">How this app looks; the top bar's Classic / Modern switch does not change it. A skin changes nothing about what it does.</div>
        </div>
        <div class="fb-section">
          <div class="fb-code">FILES</div>
          <label class="fb-check"><input type="checkbox" id="fb-set-keep"> Keep a copy of every file written to a module</label>
          <label class="fb-check"><input type="checkbox" id="fb-set-onefile"> Save full reads as one file (external flash + MPC)</label>
          <div class="fb-dim">A Full Binary read then saves one 1.5 MB file, the 1 MB external flash followed by the 448 KB MPC, instead of two. Load External takes either: a one-file full read loads both halves.</div>
          <div class="fb-dim">Each flash or write session keeps the exact images sent to the module with its History entry; Save Files hands them back. Everything stays in this browser.</div>
        </div>
        <div class="fb-section">
          <div class="fb-code">AFTER A FLASH</div>
          <label class="fb-check"><input type="checkbox" id="fb-set-clearfaults"> Clear the DME's and the TCU's fault memories after a flash</label>
          <div class="fb-dim">Once Flash Tune, Flash Program or a transmission write has finished and the module answers again, both modules' stored faults are cleared: a programming session leaves faults in the module written, and the other one logs losing it on the bus meanwhile. A transmission not identified is tried by variant. Nothing is cleared after a read or after a write that failed.</div>
        </div>
        <div class="fb-section" id="fb-boot-section" hidden>
          <div class="fb-code" id="fb-boot-title">BOOT MODE</div>
          <div id="fb-boot-pick" hidden>
            <select id="fb-set-boot-type">
              <option value="">DME type…</option>
              <option value="ms42">MS42</option>
              <option value="ms43">MS43</option>
            </select>
            <div class="fb-dim">For a DME that does not answer Identify. Choose its type to get its boot mode tools.</div>
          </div>
          <div id="fb-boot-tools">
          <button class="btn" id="fb-set-boot-read">Boot Mode Read</button>
          <div class="fb-dim">For a DME on the bench that no longer answers. Press this with the DME switched off and follow the steps: the boot pin is held low while the power comes on. Reads the whole 512 KB flash chip and saves it as a file, about one minute. Nothing is erased or written. The DME stays in boot mode afterwards, so a read and a write need only one power-up.</div>
          <button class="btn danger" id="fb-set-boot-write">Boot Mode Write</button>
          <div class="fb-dim">For a DME on the bench that no longer answers. In boot mode, writes a full 512 KB file: the program and tune, about two minutes. The boot block is compared with the file's and rewritten only when it differs and you agree.</div>
          <button class="btn danger" id="fb-set-boot-park">Park in Boot Block</button>
          <div class="fb-dim">For a DME whose program no longer starts. In boot mode, programs one word of the mark the boot block looks for to zero. At the next normal power-up the DME then stays in its boot block and answers Identify, and Flash Program rewrites the program. Have the full backup file ready first.</div>
          </div>
        </div>
        <div class="fb-section">
          <div class="fb-code">DEVELOPMENT</div>
          <label class="fb-check"><input type="checkbox" id="fb-set-dev"> Allow loading files and Custom Options without an identified module</label>
          <div class="fb-dim">For building and checking files on the bench. Also shows the AIF and ISN/EWS rail pages at all times. Every write still needs the car identified.</div>
        </div>
      </div>

      <div class="fb-statusbar" id="fb-statusbar">
        <div class="fb-status" id="fb-status">ready</div>
        <div class="fb-status-pair">
          <div id="fb-status-time">Time: ${fbClock(fbState.elapsed || 0)}</div>
          <div id="fb-status-cable"></div>
        </div>
        <div class="fb-bar"><span class="fb-bar-fill" id="fb-fill"></span></div>
      </div>
    </div>`;
  host.appendChild(wrap);

  fbEls = {};
  wrap.querySelectorAll('[id^="fb-"]').forEach((el) => {
    fbEls[el.id.slice(3)] = el;
  });

  fbApplyLayout();

  fbEls['rail-flashing'].onclick = () => fbShowPage('flashing');
  fbEls['rail-tuning'].onclick = () => fbShowPage('tuning');
  fbEls['rail-logging'].onclick = () => fbShowPage('logging');
  fbEls['rail-faults'].onclick = () => fbShowPage('faults');
  fbEls['rail-history'].onclick = () => fbShowPage('history');
  fbEls['rail-aif'].onclick = () => fbShowPage('aif');
  fbEls['rail-isn'].onclick = () => fbShowPage('isn');
  fbEls['rail-fast'].onclick = () => fbShowPage('fast');
  fbEls['rail-settings'].onclick = () => fbShowPage('settings');

  fbModuleDd = makeDropdown({
    items: [
      { val: 'dme', label: 'DME (engine)' },
      { val: 'tcu', label: 'TCU (transmission)' },
    ],
    value: '',
    placeholder: 'Control unit...',
    classPrefix: 'lkd',
    parts: { cur: 'val', menu: 'pop', opt: 'item' },
    searchable: false,
    renderRow: (o) => `<span class="lkd-item-label">${esc(o.label)}</span>`,
    onChange: () => fbModuleChanged(),
  });
  fbEls.module.appendChild(fbModuleDd.el);
  fbEls.identify.onclick = () => fbIdentify();
  fbEls['custom-open'].onclick = () => fbOpenOptions();
  fbEls['log-clear'].onclick = () => {
    fbState.log = [];
    fbState.lastInPlace = false;
    fbPaintLog();
  };

  fbEls['set-skin'].value = fbSkin();
  fbEls['set-skin'].onchange = () => {
    Settings.set('flashSkin', fbEls['set-skin'].value);
    fbApplyLayout();
  };
  fbEls['set-keep'].checked = !!Settings.get('flashKeepFiles', false);
  fbEls['set-dev'].checked = fbDevUi();
  fbEls['set-keep'].onchange = () =>
    Settings.set('flashKeepFiles', fbEls['set-keep'].checked);
  fbEls['set-onefile'].checked = fbDmeFullOneFile();
  fbEls['set-onefile'].onchange = () => {
    Settings.set('flashFullOneFile', fbEls['set-onefile'].checked);
    fbRefreshAll();
  };
  fbEls['set-clearfaults'].checked = fbFaultsClearAfterFlashWanted();
  fbEls['set-clearfaults'].onchange = () =>
    Settings.set('flashClearFaults', fbEls['set-clearfaults'].checked);
  fbEls['set-boot-park'].onclick = () =>
    fbBootTarget() === 'ms42' ? fbMs42BootPark() : fbMs43BootPark();
  fbEls['set-boot-read'].onclick = () =>
    fbBootTarget() === 'ms42' ? fbMs42BootRead() : fbMs43BootRead();
  fbEls['set-boot-write'].onclick = () =>
    fbBootTarget() === 'ms42' ? fbMs42BootWrite() : fbMs43BootWrite();
  fbEls['set-boot-type'].onchange = () => fbRefreshAll();
  fbEls['set-dev'].onchange = () => {
    Settings.set('flashDevUi', fbEls['set-dev'].checked);
    fbRefreshAll();
  };

  fbEls['history-clear'].onclick = () => fbHistoryClear();
  fbEls['history-remove'].onclick = () => fbHistoryRemove();
  fbEls['history-log'].onclick = () => fbHistoryOpenLog();
  fbEls['history-files'].onclick = () => fbHistorySaveFiles();
  // Register once; the window is rebuilt on every visit.
  if (!fbHistoryListening) {
    fbHistoryListening = true;
    flashHistory.onChange(() => {
      if (lastScreen === showFlashing) fbHistoryRefresh();
    });
  }

  fbDmeWire();
  fbTcuWire();
  fbMs43Wire();
  fbMs42Wire();
  fbOptionsWire();
  fbFastWire();
  fbFaultsWire();
  if (returning) {
    fbRestoreView();
    fbProgress(fbState.barPct);
    fbFlashingBar(fbState.barFlashing);
  }
  fbRefreshAll();
  fbHistoryRefresh();
  fbPaintCable();
  if (returning && fbState.status) fbEls.status.textContent = fbState.status;
  else
    fbSetStatus(
      fbOnSharedCar()
        ? "Remote: using the shared car's cable"
        : webBus.connected
          ? 'Cable connected'
          : 'No cable connected'
    );
  // Follow the cable as it reconnects.
  if (!fbCableListener) {
    fbCableListener = (e) => {
      if (lastScreen === showFlashing) fbPaintCable();
      if (
        lastScreen !== showFlashing ||
        fbState.running ||
        !fbEls.status ||
        fbOnSharedCar()
      )
        return;
      fbSetStatus(
        e.detail && e.detail.connected
          ? 'Cable connected'
          : 'Cable disconnected'
      );
    };
    window.addEventListener('bmweb-cable', fbCableListener);
  }
}

/**
 * Builds the app's window off-page if it does not exist yet.
 * @returns {void}
 */
function fbMountHidden() {
  if (fbEls.actions) return;
  fbMount(document.createElement('div'), fbStateBegin());
}

/** Restores the kept state onto a freshly built screen. */
function fbRestoreView() {
  const m = fbState.module;
  if (m) {
    fbModuleDd.set(m);
    fbEls.identify.disabled = false;
    fbEls.identify.textContent = 'Identify';
  }
  fbSetEcuBox(
    fbState.ecuBox ||
      (m === 'tcu'
        ? 'TCU not identified'
        : m === 'dme' || m === 'ms43' || m === 'ms42'
          ? 'DME not identified'
          : 'Select a control unit')
  );
  if (fbEls['dme-fullbin'])
    fbEls['dme-fullbin'].checked = !!(fbState.dme && fbState.dme.fullBin);
  fbPaintLog();
  if (
    (m === 'dme' || m === 'ms43') &&
    typeof fbOptionsRefreshEwsGate === 'function'
  ) {
    fbOptionsRefreshEwsGate();
  }
  if (fbState.optionsOpen && m) {
    fbOptionsShowFor(m);
    fbShowOptions(true);
  }
}

/**
 * Shows one page and highlights its rail button.
 * @param {string} page
 */
function fbShowPage(page) {
  fbState.page = page;
  if (fbEls.titlebar)
    fbEls.titlebar.textContent = `BMWeb Flasher - ${FB_PAGE_TITLES[page] || page}`;
  // Keep the address in step so a reload stays on the page.
  if (typeof routeSetFlashingPage === 'function') routeSetFlashingPage(page);
  for (const p of [
    'flashing',
    'tuning',
    'logging',
    'faults',
    'history',
    'aif',
    'isn',
    'fast',
    'settings',
  ]) {
    fbEls[`page-${p}`].hidden = p !== page;
    fbEls[`rail-${p}`].classList.toggle('current', p === page);
  }
  const tuning = page === 'tuning';
  const logging = page === 'logging';
  // Hide the editor's floating windows off its page.
  document.body.classList.toggle('tn-away', !tuning);
  fbEls.topbar.hidden = page !== 'flashing' && page !== 'faults';
  const wrap = document.querySelector('#view .fb');
  if (wrap) wrap.classList.toggle('fb-page-wide', tuning || logging);
  fbEls.statusbar.hidden = tuning || logging;
  if (tuning && !fbState.tuningActions && typeof tnMount === 'function')
    fbState.tuningActions = tnMount(fbEls['page-tuning'], fbState.actions[0]);
  if (tuning && typeof feedbackMaybeAsk === 'function')
    feedbackMaybeAsk(
      'tuning',
      () => fbState.page === 'tuning' && !!document.querySelector('#view .fb')
    );
  // Leaving the logger stops it and frees the bus.
  if (!logging && typeof logUnmount === 'function') logUnmount();
  setActions((tuning && fbState.tuningActions) || fbState.actions);
  // After setActions: the logger sets its own action bar.
  if (logging && typeof logMount === 'function')
    logMount(fbEls['page-logging'], fbState.actions[0]);
  if (page === 'flashing') fbShowOptions(false);
  if (page === 'history') fbHistoryRefresh();
  if (page === 'faults') fbFaultsShow();
  else fbFaultsLeave();
  if (page === 'aif') fbAifEdShow();
  if (page === 'isn') fbIsnShow();
  if (page === 'fast') fbFastShow();
}

/**
 * Switches between the flashing controls and Custom Options.
 * @param {boolean} show - True for Custom Options.
 */
function fbShowOptions(show) {
  fbState.optionsOpen = show;
  fbEls['flashing-main'].hidden = show;
  fbEls.options.hidden = !show;
}

// ---- status, log, progress ----
function fbStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}  `;
}

function fbPaintLog() {
  if (fbState.log.length > FB_LOG_LINES)
    fbState.log.splice(0, fbState.log.length - FB_LOG_LINES);
  const el = fbEls.log;
  if (!el) return;
  el.textContent = fbState.log.join('\n');
  el.scrollTop = el.scrollHeight;
}

/**
 * Sets the status line and adds it to the log and session.
 * @param {string} text
 */
function fbSetStatus(text) {
  if (!text) return;
  fbState.status = text;
  if (fbEls.status) fbEls.status.textContent = text;
  fbState.log.push(fbStamp() + text);
  fbState.lastInPlace = false;
  fbPaintLog();
  flashLog.status(text);
}

/**
 * Shows a stage as the status and notes it in the session.
 * @param {string} text
 */
function fbSetStage(text) {
  if (!text) return;
  if (fbEls.status) fbEls.status.textContent = text;
  fbState.log.push(fbStamp() + text);
  fbState.lastInPlace = false;
  fbPaintLog();
  flashLog.note(text);
}

/**
 * A progress status that replaces the previous progress line in the log.
 * @param {string} text
 */
function fbSetStatusInPlace(text) {
  if (!text) return;
  fbState.status = text;
  if (fbEls.status) fbEls.status.textContent = text;
  const line = fbStamp() + text;
  if (fbState.lastInPlace && fbState.log.length)
    fbState.log[fbState.log.length - 1] = line;
  else fbState.log.push(line);
  fbState.lastInPlace = true;
  fbPaintLog();
  flashLog.status(text);
}

/**
 * A log-only line.
 * @param {string} text
 */
function fbLog(text) {
  if (!text) return;
  fbState.log.push(fbStamp() + text);
  fbState.lastInPlace = false;
  fbPaintLog();
}

/**
 * Sets the progress bar.
 * @param {number} pct - 0..100.
 */
function fbProgress(pct) {
  fbState.barPct = Math.max(0, Math.min(100, pct));
  if (fbEls.fill) fbEls.fill.style.width = `${fbState.barPct}%`;
}

/**
 * Colours the bar for a write and locks navigation.
 * @param {boolean} flashing
 */
function fbFlashingBar(flashing) {
  fbState.barFlashing = !!flashing;
  navSetLocked(fbState.barFlashing);
  if (fbEls.fill) fbEls.fill.classList.toggle('flashing', fbState.barFlashing);
}

if (typeof window !== 'undefined')
  // Ask before a reload or close cuts off a running operation.
  window.addEventListener('beforeunload', (e) => {
    if (!fbState.running) return;
    e.preventDefault();
    e.returnValue = '';
  });

/**
 * Marks the screen busy and locks its controls.
 * @param {boolean} busy
 */
function fbBusy(busy) {
  if (busy && !fbState.running) fbTimerStart();
  else if (!busy && fbState.running) fbTimerStop();
  fbState.running = !!busy;
  if (!fbEls.identify) return;
  fbEls.identify.disabled = busy || !fbState.module;
  fbEls.module.querySelector('.lkd-btn').disabled = !!busy;
  if (busy) fbModuleDd.close();
  fbEls.actions.classList.toggle('fb-locked', !!busy);
  // Inert also blocks the keyboard, so the loaded files cannot change mid-flash.
  fbEls.actions.inert = !!busy;
}

// ---- elapsed time and cable status ----
let fbTimer = null;

/** mm:ss. */
function fbClock(ms) {
  const t = Math.floor(ms / 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(t / 60))}:${p(t % 60)}`;
}

/** Starts the elapsed-time clock. */
function fbTimerStart() {
  const t0 = Date.now();
  const tick = () => {
    fbState.elapsed = Date.now() - t0;
    if (fbEls['status-time'])
      fbEls['status-time'].textContent = `Time: ${fbClock(fbState.elapsed)}`;
  };
  clearInterval(fbTimer);
  tick();
  fbTimer = setInterval(tick, 1000);
}

/** Stops the clock, keeping the last time shown. */
function fbTimerStop() {
  clearInterval(fbTimer);
  fbTimer = null;
}

/** Paints the cable status. */
function fbPaintCable() {
  const el = fbEls['status-cable'];
  if (!el) return;
  const on = fbOnSharedCar() || webBus.connected;
  el.textContent = on ? 'Cable connected!' : 'No cable connected';
  el.classList.toggle('on', !!on);
}

/**
 * Sets the ECU box text.
 * @param {string} text
 */
function fbSetEcuBox(text) {
  fbState.ecuBox = text;
  if (fbEls.ecu) fbEls.ecu.textContent = text;
}

// ---- dialogs ----
function fbHtml(text) {
  return esc(String(text || '')).replace(/\n/g, '<br>');
}

/**
 * Yes / No, defaulting to No.
 * @param {string} message
 * @param {string} title
 * @returns {Promise<boolean>}
 */
function fbConfirm(message, title) {
  return confirmDialog({
    title: esc(title),
    body: fbHtml(message),
    confirmLabel: 'Yes',
    cancelLabel: 'No',
  });
}

/** True while messages go to the log instead of the screen. */
let fbQuiet = false;

/**
 * Runs fn with messages logged instead of shown; questions are still asked.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function fbQuietly(fn) {
  const was = fbQuiet;
  fbQuiet = true;
  try {
    return await fn();
  } finally {
    fbQuiet = was;
  }
}

/**
 * A message with an OK button.
 * @param {string} message
 * @param {string} [title]
 * @returns {Promise<void>}
 */
async function fbMessage(message, title = 'Flashing/Tuning & Logging') {
  if (fbQuiet) {
    fbLog(`${title}: ${String(message).split('\n')[0]}`);
    return;
  }
  await messageDialog({ title: esc(title), body: fbHtml(message) });
}

/**
 * Several named choices; resolves the index pressed, or -1.
 * @param {string} message
 * @param {string} title
 * @param {string[]} choices
 * @returns {Promise<number>}
 */
function fbChoose(message, title, choices) {
  return new Promise((resolve) => {
    const { overlay, close } = openModal(
      `<div class="modal" role="dialog" aria-modal="true">
        <div class="modal-title">${esc(title)}</div>
        <div class="modal-body">${fbHtml(message)}</div>
        <div class="modal-actions fb-modal-actions">
          <button class="btn modal-cancel">Cancel<span class="modal-key">Esc</span></button>
          ${choices.map((c, i) => `<button class="btn fb-choice" data-i="${i}">${esc(c)}</button>`).join('')}
        </div>
      </div>`,
      { onClose: resolve, backdropValue: -1 }
    );
    overlay.querySelector('.modal-cancel').onclick = () => close(-1);
    overlay.querySelectorAll('.fb-choice').forEach((b) => {
      b.onclick = () => close(Number(b.dataset.i));
    });
  });
}

/**
 * A confirmation that needs a ticked acknowledgement.
 * @param {string} message
 * @param {string} acknowledgement - The checkbox text.
 * @param {string} title
 * @returns {Promise<boolean>}
 */
function fbConfirmAck(message, acknowledgement, title) {
  return new Promise((resolve) => {
    const { overlay, close } = openModal(
      `<div class="modal danger" role="dialog" aria-modal="true">
        <div class="modal-title">${esc(title)}</div>
        <div class="modal-body">${fbHtml(message)}
          <label class="fb-check fb-ack"><input type="checkbox" class="fb-ack-box"> ${esc(acknowledgement)}</label>
        </div>
        <div class="modal-actions">
          <button class="btn modal-cancel">Cancel<span class="modal-key">Esc</span></button>
          <button class="btn danger modal-confirm" disabled>Confirm</button>
        </div>
      </div>`,
      { onClose: resolve, backdropValue: false }
    );
    const box = overlay.querySelector('.fb-ack-box');
    const go = overlay.querySelector('.modal-confirm');
    box.onchange = () => {
      go.disabled = !box.checked;
    };
    overlay.querySelector('.modal-cancel').onclick = () => close(false);
    go.onclick = () => close(true);
  });
}

/**
 * An error's cause chain as text, without repeats.
 * @param {any} e
 * @returns {string}
 */
function fbDescribeError(e) {
  const parts = [];
  for (let x = e; x; x = x.cause) {
    const m = ((x && x.message) || String(x) || '').trim();
    if (!m) continue;
    if (parts.length && parts[parts.length - 1].includes(m)) continue;
    parts.push(m);
    if (!(x instanceof Error)) break;
  }
  return parts.join('\n\n') || 'unknown error';
}

// ---- files ----
/**
 * Opens the browser's file picker.
 * @param {string} accept - The accept attribute.
 * @returns {Promise<File|null>}
 */
function fbPickFile(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    // iOS greys out unknown types, so accept everything there.
    input.accept = fbIsIos() ? '' : accept || '';
    input.hidden = true;
    document.body.appendChild(input);
    let done = false;
    const finish = (f) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(f || null);
    };
    input.onchange = () => finish(input.files && input.files[0]);
    if ('oncancel' in input) {
      input.oncancel = () => finish(null);
    } else {
      // No cancel event: wait a moment after focus returns.
      window.addEventListener(
        'focus',
        () => {
          setTimeout(() => finish(input.files && input.files[0]), 1500);
        },
        { once: true }
      );
    }
    input.click();
  });
}

/** Whether this is an iPhone or iPad (iPadOS reports a Mac with touch). */
function fbIsIos() {
  return (
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/**
 * @param {File} file
 * @returns {Promise<Uint8Array>}
 */
async function fbReadBytes(file) {
  return new Uint8Array(await file.arrayBuffer());
}

/**
 * A file as Latin-1 text.
 * @param {File} file
 * @returns {Promise<string>}
 */
async function fbReadText(file) {
  return new TextDecoder('latin1').decode(await file.arrayBuffer());
}

/**
 * Downloads bytes or text as a file.
 * @param {string} name
 * @param {Uint8Array|string} data
 */
function fbSaveBytes(name, data) {
  const blob = new Blob([data], {
    type: typeof data === 'string' ? 'text/plain' : 'application/octet-stream',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * Connects the cable, asking for the port if needed. Call from a click.
 * @returns {Promise<boolean>}
 */
async function fbEnsureCable() {
  if (fbOnSharedCar()) {
    webSetRemoteAction(fbRemoteAction('identify'));
    return true;
  }
  if (webBus.connected) return true;
  try {
    await webBus.connect();
  } catch (e) {
    await fbMessage(
      `The cable could not be opened.\n\n${fbDescribeError(e)}`,
      'Cable'
    );
    return false;
  }
  return !!webBus.connected;
}

// ---- sessions ----
/**
 * Starts a logged session that records every job until fbSessionStop.
 * @param {string} operation - e.g. flash-tune.
 * @param {{vin?: string, module?: string}} [car]
 * @returns {Promise<void>}
 */
async function fbSessionStart(operation, car) {
  webSetRemoteAction(fbRemoteAction(operation));
  await flashLog.start(operation, car);
  ms45SetJobTrace((job, arg, status, tx, rx) =>
    flashLog.job(job, arg, status, tx, rx)
  );
}

/** Ends the session. @returns {Promise<void>} */
async function fbSessionStop() {
  ms45SetJobTrace(null);
  webSetRemoteAction(null);
  await flashLog.stop();
}

/** The session operation for each flash-ops operation. */
const FB_FLASH_OPERATION = {
  'dme-tune': 'flash-tune',
  'dme-program': 'flash-program',
  'dme-read': 'read-dme',
  'dme-maps-read': 'read-maps',
  'tcu-cal': 'tcu-cal-write',
  'tcu-program': 'tcu-program-write',
  'tcu-cal-read': 'tcu-cal-read',
  'tcu-full-read': 'tcu-full-read',
  'tcu-log-clear': 'tcu-log-clear',
};

/** The status of an unconfirmed write. */
const FB_FLASH_CANCELLED = 'Cancelled: nothing was written';

/**
 * The confirmation every write asks before it starts.
 * @param {string} op - A write operation.
 * @returns {Promise<boolean>}
 */
function fbConfirmFlash(op, note, lead) {
  const label = flashOps.label(op);
  const module = flashOps.module(op) === 'GS20' ? 'transmission' : 'DME';
  return confirmDialog({
    title: esc(`${label}?`),
    body: fbHtml(
      `${lead || `This will erase and rewrite part of the ${module}.`}\n\n` +
        (note ? `${note}\n\n` : '') +
        'Keep the ignition on, a charger on the battery and the cable plugged in until it has finished. ' +
        `An interrupted write can leave the ${module} unable to run until it is written again.`
    ),
    confirmLabel: 'Flash',
    cancelLabel: 'Cancel',
    danger: true,
  });
}

/**
 * Runs a flashing operation here or on a shared car's owner's cable, asking
 * first for a write unless `ui.confirm === false`.
 * @param {string} op
 * @param {object} payload
 * @param {{stage?: Function, progress?: Function, confirm?: boolean, confirmNote?: string, confirmLead?: string}} [ui]
 */
async function fbFlashRun(op, payload, ui = {}) {
  let r;
  try {
    r = await fbFlashRunOp(op, payload, ui);
  } catch (e) {
    flashLog.outcome('failed');
    throw e;
  }
  flashLog.outcome(
    r && r.ok ? 'ok' : r && r.cancelled ? 'cancelled' : 'failed'
  );
  return r;
}

/**
 * {@link fbFlashRun} without recording the outcome.
 * @param {string} op
 * @param {object} payload
 * @param {object} ui
 * @returns {Promise<object>}
 */
async function fbFlashRunOp(op, payload, ui) {
  if (
    flashOps.writes(op) &&
    ui.confirm !== false &&
    !(await fbConfirmFlash(op, ui.confirmNote, ui.confirmLead))
  ) {
    flashLog.note('Write not confirmed: nothing was sent to the car');
    return { ok: false, cancelled: true, status: FB_FLASH_CANCELLED };
  }
  const cb = {
    stage: ui.stage || fbSetStatus,
    progress:
      ui.progress ||
      ((pct, what) => {
        fbProgress(pct);
        fbSetStatusInPlace(`${what ? `${what} ` : ''}${pct}%`);
      }),
    note: (text) => flashLog.note(text),
    attach: (name, bytes) => flashLog.attach(name, bytes),
    trace: (text) => flashLog.trace(text),
  };
  if (!fbOnSharedCar()) return flashOps.run(op, payload, cb);
  flashLog.note(
    `Remote: ${payload.describe || flashOps.label(op)} handed to the car's owner to run`
  );
  fbSetStatus(
    flashOps.writes(op)
      ? "Waiting for the car's owner to approve the write"
      : "Running on the car's owner's cable"
  );
  try {
    const res = await Remote.requestOperation(
      `/api/flash/${op}`,
      flashOps.encode(payload),
      {
        action: fbRemoteAction(FB_FLASH_OPERATION[op] || op),
        onProgress: (m) => {
          if (m.stage) cb.stage(m.stage);
          if (m.pct != null) cb.progress(m.pct, m.what || '');
          if (m.note) cb.note(`owner: ${m.note}`);
        },
      }
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      return { ok: false, status: body.error || `remote: ${res.status}` };
    const r = flashOps.decodeResult(body);
    return {
      ...r,
      ok: !!r.ok,
      status: r.status || (r.ok ? 'Done' : 'Failed'),
    };
  } catch (e) {
    return { ok: false, status: fbDescribeError(e) };
  }
}

/** Whether this browser drives a shared car remotely. */
function fbOnSharedCar() {
  return typeof Remote !== 'undefined' && !!Remote && Remote.role === 'helper';
}

/** Operation names shown to a shared car's owner for approval. */
const FB_REMOTE_LABELS = {
  identify: 'Flashing: identify the module',
  'read-dme': 'Flashing: read the DME',
  'read-maps': 'Flashing: read the installed maps',
  'flash-tune': 'Flashing: Flash Tune (DME calibration)',
  'flash-program': 'Flashing: Flash Program (DME program + calibration)',
  'verify-program': 'Flashing: verify the programming',
  'read-faults': 'Flashing: read the fault memory',
  'clear-faults': 'Flashing: clear the fault memory',
  'tcu-cal-read': 'Flashing: read the TCU calibration',
  'tcu-full-read': 'Flashing: read the whole TCU',
  'tcu-cal-write': 'Flashing: write the TCU calibration',
  'tcu-program-write': 'Flashing: write the TCU program',
  'tcu-log-clear': 'Flashing: clear the TCU programming log',
};

/**
 * The action a shared car's owner approves once for all of an operation's jobs.
 * @param {string} operation - e.g. flash-tune.
 * @returns {{id: string, label: string, jobs: string[]}}
 */
function fbRemoteAction(operation) {
  return {
    id: `flashing-${operation}-${Date.now().toString(36)}`,
    label: FB_REMOTE_LABELS[operation] || `Flashing: ${operation}`,
    jobs: [],
  };
}

// ---- module choice and Identify ----
function fbModuleChanged() {
  const m = fbModuleDd.value() || null;
  fbState.module = m;
  fbShowOptions(false);
  fbDmeReset();
  fbTcuReset();
  fbState.ms43 = fbMs43FreshState();
  fbState.ms42 = fbMs42FreshState();
  fbFaultsReset();
  fbEls.identify.disabled = !m;
  fbEls.identify.textContent = 'Identify';
  fbSetEcuBox(
    m === 'tcu'
      ? 'TCU not identified'
      : m === 'dme'
        ? 'DME not identified'
        : 'Select a control unit'
  );
  fbRefreshAll();
  if (m)
    fbSetStatus(
      `Module: ${m === 'tcu' ? 'TCU (transmission)' : 'DME (engine)'}`
    );
}

async function fbIdentify() {
  if (!fbState.module || fbState.running) return;
  if (!(await fbEnsureCable())) return;
  fbProgress(0);
  fbBusy(true);
  fbEls.identify.textContent = 'Identifying...';
  fbEls.fill.classList.add('indeterminate');
  fbSetStatus(
    fbState.module === 'tcu'
      ? 'Identifying the TCU...'
      : 'Identifying the DME...'
  );
  try {
    // An MS43 or MS42 found earlier is looked for again from the start.
    if (fbState.module === 'ms43') {
      fbState.module = 'dme';
      fbState.ms43 = fbMs43FreshState();
    }
    if (fbState.module === 'ms42') fbState.module = 'dme';
    if (fbState.module === 'tcu') await fbTcuIdentify();
    else await fbDmeIdentify();
  } catch (e) {
    fbSetStatus(`Identify failed: ${(e && e.message) || e}`);
    await fbMessage(fbDescribeError(e), 'Identify');
  } finally {
    fbEls.fill.classList.remove('indeterminate');
    fbEls.identify.textContent = 'Identify';
    fbBusy(false);
    fbProgress(0);
    fbRefreshAll();
  }
}

/**
 * The identified DME that has boot mode tools here.
 * @returns {?string} 'ms43', 'ms42' or null
 */
function fbBootModule() {
  const m = fbState.module;
  if (m === 'ms43' && fbState.ms43.identified) return m;
  if (m === 'ms42' && fbState.ms42.identified) return m;
  return null;
}

/**
 * The DME the boot mode tools are for: the identified one, or the type
 * chosen while no module is identified.
 * @returns {?string} 'ms43', 'ms42' or null
 */
function fbBootTarget() {
  const m = fbBootModule();
  if (m || fbBootOther()) return m;
  return fbEls['set-boot-type'].value || null;
}

/** Whether a module without boot mode tools here is identified. */
function fbBootOther() {
  return !!(
    (fbState.dme && fbState.dme.identified) ||
    (fbState.tcu && fbState.tcu.identified)
  );
}

/** Re-evaluates every panel, button and rail page from the state. */
function fbRefreshAll() {
  if (!fbEls.actions) return;
  fbEls['dme-panel'].hidden = fbState.module !== 'dme';
  fbEls['tcu-panel'].hidden = fbState.module !== 'tcu';
  fbEls['ms43-panel'].hidden = fbState.module !== 'ms43';
  fbEls['ms42-panel'].hidden = fbState.module !== 'ms42';
  fbDmeRefresh();
  fbTcuRefresh();
  fbMs43Refresh();
  fbMs42Refresh();
  const boot = fbBootTarget();
  fbEls['boot-section'].hidden = fbBootOther();
  fbEls['boot-pick'].hidden = !!fbBootModule();
  fbEls['boot-tools'].hidden = !boot;
  fbEls['boot-title'].textContent = boot
    ? `${boot.toUpperCase()} BOOT MODE`
    : 'BOOT MODE';
  fbFaultsPaint();
  fbRefreshCustomOptionsGate();
  fbEls['rail-aif'].hidden = !fbAifEdAvailable();
  if (fbState.page === 'aif') {
    if (fbEls['rail-aif'].hidden) fbShowPage('flashing');
    else fbAifEdPaint();
  }
  fbEls['rail-isn'].hidden = !fbIsnAvailable();
  if (fbState.page === 'isn') {
    if (fbEls['rail-isn'].hidden) fbShowPage('flashing');
    else fbIsnPaint();
  }
  fbEls['rail-fast'].hidden = !fbFastAvailable();
  if (fbState.page === 'fast') {
    if (fbEls['rail-fast'].hidden) fbShowPage('flashing');
    else fbFastPaint();
  }
}

/**
 * Whether Custom Options is offered: a supported MS45.1 in Full Binary mode, a GS20, or the dev UI.
 * @returns {boolean}
 */
function fbCustomOptionsAllowed() {
  if (fbState.module === 'ms42') return false;
  if (fbDevUi())
    return fbState.module === 'dme' ? fbState.dme.fullBin : !!fbState.module;
  if (fbState.module === 'tcu') return fbState.tcu.sgbd === 'gs20';
  if (fbState.module === 'ms43')
    return !!(fbState.ms43.identified && fbState.ms43.fullBin);
  if (fbState.module === 'dme') {
    const d = fbState.dme;
    return (
      d.fullBin &&
      d.identified &&
      d.ident.hwRef === '0044570' &&
      !!d.ident.progRef &&
      d.ident.progRef.includes(ewsDelete.SUPPORTED_PROGRAM_VERSION)
    );
  }
  return false;
}

function fbRefreshCustomOptionsGate() {
  const allowed = fbCustomOptionsAllowed();
  fbEls.custom.hidden = !allowed;
  fbEls['custom-open'].title =
    fbState.module === 'tcu'
      ? 'Remove auto upshift.'
      : fbState.module === 'ms43'
        ? 'EWS delete.'
        : 'EWS delete, spark cut rev limiter, engine protection and map switch.';
  if (!allowed) fbShowOptions(false);
  fbOptionsRefreshSummary();
}

function fbOpenOptions() {
  if (!fbCustomOptionsAllowed()) return;
  fbOptionsShowFor(fbState.module);
  fbShowOptions(true);
}

// ---- History ----
let fbHistoryRows = [];
let fbHistorySelected = null;
/** The open log viewer, if any. */
let fbHistoryReplay = null;

/**
 * Closes the open log viewer.
 * @returns {void}
 */
function fbHistoryCloseReplay() {
  const open = fbHistoryReplay;
  fbHistoryReplay = null;
  if (!open) return;
  open.viewer.close();
  document.removeEventListener('keydown', open.onKey);
  open.overlay.remove();
}

/**
 * Opens a saved data log in its replay viewer.
 * @param {{id: number, started: number}} row
 * @returns {Promise<void>}
 */
async function fbHistoryOpenReplay(row) {
  fbHistoryCloseReplay();
  if (typeof logReplayOpen !== 'function') return;
  const full = await flashHistory.get(row.id);
  // Another row may have been picked meanwhile.
  if (!full || !full.dataLog || fbHistorySelected !== row) return;
  const log = full.dataLog;
  // Use plain reading names.
  if (typeof logComfortLabel === 'function')
    for (const s of log.series)
      s.label = logComfortLabel(s.sgbd, s.job, s.key) || s.label;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay show log-replay-overlay';
  overlay.innerHTML = '<div class="log-replay-modal"></div>';
  document.body.appendChild(overlay);
  // Close only when the press both starts and ends on the backdrop.
  let downOutside = false;
  overlay.onmousedown = (e) => {
    downOutside = e.target === overlay;
  };
  overlay.onclick = (e) => {
    if (downOutside && e.target === overlay) fbHistoryCloseReplay();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') fbHistoryCloseReplay();
  };
  document.addEventListener('keydown', onKey);
  const viewer = logReplayOpen(
    overlay.querySelector('.log-replay-modal'),
    log,
    {
      title: new Date(full.started).toLocaleString(),
      save: fbSaveBytes,
      onClose: () => {
        if (fbHistoryReplay) fbHistoryCloseReplay();
      },
    }
  );
  fbHistoryReplay = { viewer, overlay, onKey };
}

async function fbHistoryRefresh() {
  if (!fbEls['history-table']) return;
  fbHistoryCloseReplay();
  fbHistoryRows = await flashHistory.load();
  const tbody = fbEls['history-table'].querySelector('tbody');
  tbody.innerHTML = '';
  for (const r of fbHistoryRows) {
    const tr = document.createElement('tr');
    const when = new Date(r.started);
    const p = (n) => String(n).padStart(2, '0');
    tr.innerHTML =
      `<td class="fb-mono">${when.getFullYear()}-${p(when.getMonth() + 1)}-${p(when.getDate())} ${p(when.getHours())}:${p(when.getMinutes())}</td>` +
      `<td>${esc(flashHistory.describe(r.operation))}</td>` +
      `<td class="fb-result-${esc(r.result || 'ended')}">${esc(r.result || '')}</td>` +
      `<td class="fb-mono">${esc([r.vin, r.module].filter(Boolean).join(' '))}</td>` +
      `<td class="fb-details">${esc(r.details || '')}</td>` +
      '<td class="fb-row-x"><button type="button" title="Remove this session" aria-label="Remove">×</button></td>';
    tr.querySelector('.fb-row-x button').onclick = (e) => {
      e.stopPropagation();
      fbHistoryRemove(r);
    };
    tr.onclick = () => {
      tbody.querySelectorAll('tr').forEach((x) => x.classList.remove('active'));
      tr.classList.add('active');
      fbHistorySelected = r;
      fbEls['history-status'].textContent = r.hasData
        ? r.seconds > 0
          ? `Logged for ${r.seconds} s. Open Log plays it back.`
          : 'Open Log plays it back.'
        : (r.status || '') + (r.seconds > 0 ? `  (${r.seconds} s)` : '');
      fbEls['history-log'].disabled = !r.hasLog && !r.hasData;
      fbEls['history-files'].disabled = !r.fileCount && !r.hasData;
      fbEls['history-remove'].disabled = false;
    };
    tr.ondblclick = () => {
      if (r.hasData) fbHistoryOpenReplay(r);
      else if (r.hasLog) fbHistoryOpenLog();
    };
    tbody.appendChild(tr);
  }
  fbHistorySelected = null;
  fbEls['history-count'].textContent =
    fbHistoryRows.length === 1
      ? '1 session'
      : `${fbHistoryRows.length} sessions`;
  fbEls['history-log'].disabled = true;
  fbEls['history-files'].disabled = true;
  fbEls['history-remove'].disabled = true;
  fbEls['history-status'].textContent = 'Select a session to see how it ended.';
}

/**
 * Opens the selected data log or flash session log in its viewer.
 * @returns {Promise<void>}
 */
async function fbHistoryOpenLog() {
  const row = fbHistorySelected;
  if (!row) return;
  if (row.hasData) return fbHistoryOpenReplay(row);
  const full = await flashHistory.get(row.id);
  if (!full || !full.log || fbHistorySelected !== row) return;
  const saveFile = () => {
    const d = new Date(full.started);
    const p = (n) => String(n).padStart(2, '0');
    const name = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_${full.operation}.log`;
    fbSaveBytes(name, full.log);
  };
  if (typeof fbLogOpen !== 'function') return saveFile();
  fbHistoryCloseReplay();
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay show log-replay-overlay';
  overlay.innerHTML = '<div class="log-replay-modal"></div>';
  document.body.appendChild(overlay);
  let downOutside = false;
  overlay.onmousedown = (e) => {
    downOutside = e.target === overlay;
  };
  overlay.onclick = (e) => {
    if (downOutside && e.target === overlay) fbHistoryCloseReplay();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') fbHistoryCloseReplay();
  };
  document.addEventListener('keydown', onKey);
  const viewer = fbLogOpen(overlay.querySelector('.log-replay-modal'), full, {
    title: flashHistory.describe(full.operation),
    saveFile,
    onClose: () => {
      if (fbHistoryReplay) fbHistoryCloseReplay();
    },
  });
  fbHistoryReplay = { viewer, overlay, onKey };
}

async function fbHistorySaveFiles() {
  if (!fbHistorySelected) return;
  const full = await flashHistory.get(fbHistorySelected.id);
  if (full && full.dataLog && typeof logReplayCsv === 'function') {
    const log = full.dataLog;
    if (typeof logComfortLabel === 'function')
      for (const s of log.series)
        s.label = logComfortLabel(s.sgbd, s.job, s.key) || s.label;
    const d = new Date(full.started);
    const p = (n) => String(n).padStart(2, '0');
    fbSaveBytes(
      `datalog-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.csv`,
      logReplayCsv(log)
    );
    return;
  }
  if (!full || !full.files || !full.files.length) return;
  for (const f of full.files) fbSaveBytes(f.name, f.bytes);
}

/**
 * Removes one session after asking.
 * @param {{id: number, operation: string, started: number}} [row]
 * @returns {Promise<void>}
 */
async function fbHistoryRemove(row = fbHistorySelected) {
  if (!row) return;
  const what = `${flashHistory.describe(row.operation)} of ${new Date(row.started).toLocaleString()}`;
  if (
    !(await fbConfirm(
      `Remove the ${what} from the history, with its log and anything saved with it?`,
      'Remove'
    ))
  )
    return;
  await flashHistory.remove(row.id);
}

async function fbHistoryClear() {
  if (
    !(await fbConfirm(
      'Forget every session in the history, with its log and the saved copies of the flashed files?',
      'Clear History'
    ))
  )
    return;
  await flashHistory.clear();
}

if (typeof window !== 'undefined') {
  window.showFlashing = showFlashing;
}
