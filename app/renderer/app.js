// settings, connection status, boot + wiring

/**
 * Screen to return to when leaving Settings.
 * @type {() => (void|Promise<void>)}
 */
let lastScreen = showChassis;

/**
 * Render the Settings screen.
 * @returns {void}
 */
/** The Settings screen's sections, in order: id and heading. */
const SETTINGS_SECTIONS = [
  ['look', 'Appearance'],
  ['diag', 'Diagnostics'],
  ['help', 'Help and feedback'],
  ['access', 'Access'],
];

/**
 * An on/off switch for a settings row.
 * @param {string} id
 * @param {boolean} on
 * @returns {string} Markup.
 */
function switchButton(id, on) {
  return `<button class="btn switch${on ? ' on' : ''}" id="${id}" role="switch" aria-checked="${on}" aria-label="${on ? 'On' : 'Off'}"><span class="switch-knob"></span></button>`;
}

function showSettings() {
  if (typeof cancelSweep === 'function') cancelSweep();
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Settings' },
  ]);
  sbLeft.textContent = 'settings';
  view.innerHTML = head(
    'Preferences',
    'Settings',
    `Configure how ${APP_NAME} displays diagnostics.`
  );

  const wrap = document.createElement('div');
  wrap.className = inpaMode()
    ? 'settings-list inpa-settings'
    : 'settings-list stagger';
  // rows are grouped in sections, except in INPA mode where each row is an F-key
  const sections = new Map();
  for (const [id, title] of SETTINGS_SECTIONS) {
    const sec = document.createElement('section');
    sec.className = 'settings-section';
    sec.innerHTML = `<h2 class="settings-section-title">${title}</h2>`;
    sections.set(id, sec);
    if (!inpaMode()) wrap.appendChild(sec);
  }
  const add = (section, row) =>
    (inpaMode() ? wrap : sections.get(section)).appendChild(row);

  const themeRow = document.createElement('div');
  themeRow.className = 'setting-row theme-row';
  themeRow.innerHTML = `
    <div class="setting-text" style="margin-bottom:14px">
      <div class="setting-title">Skin</div>
      <div class="setting-desc">Pick a look. Applies instantly and persists.</div>
    </div>`;
  const themeGrid = document.createElement('div');
  themeGrid.className = 'theme-grid';
  const cur = Settings.get('theme', DEFAULT_THEME);
  THEMES.forEach((t) => {
    const card = document.createElement('button');
    card.className = 'theme-card' + (t.id === cur ? ' active' : '');
    card.dataset.theme = t.id;
    card.innerHTML = `
      <span class="theme-swatch sw-${t.id}"></span>
      <span class="theme-meta"><span class="theme-name">${t.name}</span></span>`;
    card.onclick = () => {
      Settings.set('theme', t.id);
      applyTheme(t.id);
      themeGrid
        .querySelectorAll('.theme-card')
        .forEach((c) => c.classList.toggle('active', c === card));
    };
    themeGrid.appendChild(card);
  });
  themeRow.appendChild(themeGrid);
  add('look', themeRow);

  const cursorRow = document.createElement('div');
  cursorRow.className = 'setting-row';
  const cursorOn = typeof bmwebCursor === 'function' ? bmwebCursor() : false;
  cursorRow.innerHTML = `
    <div class="setting-text">
      <div class="setting-title">${APP_NAME} cursor</div>
      <div class="setting-desc">Use the ${APP_NAME} logo as the mouse pointer.
        It follows the skin, so it always matches the icon in the tab.</div>
    </div>
    ${switchButton('set-cursor-toggle', cursorOn)}`;
  cursorRow.querySelector('#set-cursor-toggle').onclick = () => {
    Settings.set('bmwebCursor', !cursorOn);
    if (typeof applyCursor === 'function') applyCursor();
    showSettings();
  };
  add('look', cursorRow);

  add(
    'look',
    settingRow(
      'Function labels',
      'Show translated English names, or the original EDIABAS job names.',
      [
        { val: 'en', label: 'English' },
        { val: 'orig', label: 'Original (EDIABAS)' },
      ],
      lang(),
      (v) => Settings.set('lang', v)
    )
  );

  // Desktop only: INPA mode is always off below 760px.
  if (!window.matchMedia('(max-width: 760px)').matches) {
    add(
      'look',
      settingRow(
        'INPA-style screens',
        'Lay out the ECU menu and fault memory exactly like the original INPA frontend.',
        [
          { val: 'on', label: 'Classic' },
          { val: 'off', label: 'Modern' },
        ],
        Settings.get('inpaScreens', 'off'),
        (v) => setScreenLayout(v)
      )
    );
  }

  // Actuator tests move real parts; keep the confirm on by default.
  add(
    'diag',
    settingRow(
      'Confirm actuator tests',
      'Ask before firing activations',
      [
        { val: 'on', label: 'Ask first' },
        { val: 'off', label: 'Send immediately' },
      ],
      Settings.get('confirmActuators', 'on'),
      (v) => Settings.set('confirmActuators', v)
    )
  );

  const tourRow = document.createElement('div');
  tourRow.className = 'setting-row tour-setting';
  tourRow.innerHTML = `
    <div class="setting-text">
      <div class="setting-title">Tutorial</div>
      <div class="setting-desc">Walk through the app's main controls again.</div>
    </div>`;
  const tourBtn = document.createElement('button');
  tourBtn.className = 'btn';
  tourBtn.textContent = 'Show the tour';
  tourBtn.onclick = () => startTutorial();
  tourRow.appendChild(tourBtn);
  add('help', tourRow);

  const testerRow = document.createElement('div');
  testerRow.className = 'setting-row';
  const tester = typeof testerOn === 'function' && testerOn();
  testerRow.innerHTML = tester
    ? `
    <div class="setting-text">
      <div class="setting-title">Tester access</div>
      <div class="setting-desc">The Workshop app shows, and the original NCS
        Expert opens from the Coding tile, in this browser.</div>
    </div>
    <button class="btn" id="set-tester-off">Turn off</button>`
    : `
    <div class="setting-text">
      <div class="setting-title">Tester access</div>
      <div class="setting-desc">Enter the code you were given to try the
        Workshop app and the original NCS Expert.</div>
      <div class="setting-desc" id="set-tester-msg"></div>
    </div>
    <div class="setting-btns">
      <input class="tester-code" id="set-tester-code" type="text"
        spellcheck="false" autocomplete="off" placeholder="Code" />
      <button class="btn" id="set-tester-go">Unlock</button>
    </div>`;
  if (tester)
    testerRow.querySelector('#set-tester-off').onclick = () => {
      Settings.set('testerNcs', false);
      showSettings();
    };
  else {
    const input = testerRow.querySelector('#set-tester-code');
    const go = async () => {
      if (!input.value.trim()) return;
      if (await testerUnlock(input.value)) return showSettings();
      testerRow.querySelector('#set-tester-msg').textContent =
        'That code is not right.';
    };
    testerRow.querySelector('#set-tester-go').onclick = go;
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') go();
    });
  }
  add('access', testerRow);

  const betaRow = document.createElement('div');
  betaRow.className = 'setting-row';
  const betaOn = Settings.get('betaReports', true) !== false;
  betaRow.innerHTML = `
    <div class="setting-text">
      <div class="setting-title">Beta reports</div>
      <div class="setting-desc">The Report button collects this session's
        screens, jobs, wire telegrams and errors into one file. VINs are
        masked.</div>
    </div>
    <div class="setting-btns">
      <button class="btn" id="set-beta-file">File a report…</button>
      ${switchButton('set-beta-toggle', betaOn)}
    </div>`;
  betaRow.querySelector('#set-beta-file').onclick = () =>
    typeof showBetaReport === 'function' ? showBetaReport() : null;
  betaRow.querySelector('#set-beta-toggle').onclick = () => {
    Settings.set('betaReports', !betaOn);
    const b = document.getElementById('beta-btn');
    if (b && betaOn) b.remove();
    if (!betaOn && typeof _journalButton === 'function') _journalButton();
    showSettings();
  };
  const remoteRow = document.createElement('div');
  remoteRow.className = 'setting-row';
  remoteRow.innerHTML = `
    <div class="setting-text">
      <div class="setting-title">Remote session</div>
      <div class="setting-desc">Share your cabled car with someone, or connect
        to theirs. The car stays on its own machine; only jobs cross, direct
        browser-to-browser.</div>
    </div>
    <button class="btn" id="set-remote">Open…</button>`;
  remoteRow.querySelector('#set-remote').onclick = () =>
    typeof showRemoteDialog === 'function' ? showRemoteDialog() : null;
  // Not in offline builds: a session needs the internet.
  if (!(typeof window !== 'undefined' && window.BMWEB_OFFLINE)) {
    add('help', remoteRow);
  }

  // Offline builds have no report collector.
  if (!(typeof window !== 'undefined' && window.BMWEB_OFFLINE)) {
    add('help', betaRow);
  }

  for (const sec of sections.values())
    if (!sec.querySelector('.setting-row')) sec.remove();
  view.appendChild(wrap);

  const ver = document.createElement('div');
  ver.className = 'settings-version';
  ver.textContent =
    `${APP_NAME} ${window.BMWEB_VERSION ? 'v' + window.BMWEB_VERSION : ''}`.trim();
  view.appendChild(ver);

  stagger(wrap, 40);

  // INPA mode: each row gets an F-key label and a click on the row activates it.
  if (inpaMode()) {
    const activate = (row) => {
      const seg = [...row.querySelectorAll('.seg-btn')];
      if (seg.length) {
        const i = seg.findIndex((b) => b.classList.contains('active'));
        return seg[(i + 1) % seg.length].click();
      }
      const cards = [...row.querySelectorAll('.theme-card')];
      if (cards.length) {
        const i = cards.findIndex((c) => c.classList.contains('active'));
        return cards[(i + 1) % cards.length].click();
      }
      const btn = row.querySelector('.combo-btn, .btn');
      if (btn) btn.click();
    };
    [...wrap.children].forEach((row, i) => {
      const shift = i >= FKEY_SLOTS;
      const n = shift ? i - FKEY_SLOTS + 1 : i + 1;
      if (n > FKEY_SLOTS) return;
      const tag = document.createElement('span');
      tag.className = 'inpa-fn-key';
      tag.innerHTML = shift
        ? `&lt; Shift &gt; + &lt; F${n} &gt;`
        : `&lt; F${n} &gt;`;
      row.prepend(tag);
      row.onclick = (e) => {
        if (e.target.closest('button, .combo')) return;
        activate(row);
      };
    });
  }

  setActions([
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: () => lastScreen(),
    },
  ]);
}

/**
 * A segmented-control settings row.
 * @param {string} title
 * @param {string} desc
 * @param {Array<{val: string, label: string}>} options
 * @param {string} current
 * @param {(val: string) => void} onChange
 * @returns {HTMLElement}
 */
function settingRow(title, desc, options, current, onChange) {
  const row = document.createElement('div');
  row.className = 'setting-row';
  row.innerHTML = `
    <div class="setting-text">
      <div class="setting-title">${title}</div>
      <div class="setting-desc">${desc}</div>
    </div>
    <div class="seg" role="group"></div>`;
  const seg = row.querySelector('.seg');
  options.forEach((opt) => {
    const b = document.createElement('button');
    b.className = 'seg-btn' + (opt.val === current ? ' active' : '');
    b.textContent = opt.label;
    b.onclick = () => {
      seg
        .querySelectorAll('.seg-btn')
        .forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      onChange(opt.val);
    };
    seg.appendChild(b);
  });
  return row;
}

// ---------- connection status ----------
/**
 * Polls the engine and cable for the top bar status light.
 */
class StatusPoller {
  constructor() {
    /** Whether the engine answered its health check. */
    this.engineUp = false;
    /** @type {ReturnType<typeof setInterval>|null} */
    this.timer = null;
  }

  /**
   * Ping the engine and set `engineUp`.
   * @returns {Promise<void>}
   */
  async _pollEngine() {
    try {
      await api('/api/health');
      this.engineUp = true;
    } catch {
      this.engineUp = false;
    }
  }

  /**
   * Read which cable is attached and paint the status light.
   * @returns {Promise<string|null>} The port, or null.
   */
  async _pollCable() {
    if (!this.engineUp) {
      led.className = 'led off';
      linkText.textContent = 'engine offline';
      return null;
    }
    try {
      const { port } = await api('/api/port');
      if (port) {
        led.className = 'led ok';
        linkText.textContent = 'cable: ' + port.replace('/dev/', '');
      } else if (typeof pasoftCable !== 'undefined' && pasoftCable.connected) {
        // PA Soft cable: only the scanner can use it
        led.className = 'led ok';
        linkText.textContent = 'cable: ' + pasoftCable.label;
      } else {
        led.className = 'led idle';
        linkText.textContent = 'no cable';
      }
      return port;
    } catch {
      led.className = 'led idle';
      linkText.textContent = 'no cable';
      return null;
    }
  }

  /**
   * One poll cycle: engine, then cable.
   * @returns {Promise<void>}
   */
  async refresh() {
    await this._pollEngine();
    await this._pollCable();
    if (typeof syncVselState === 'function') syncVselState();
  }

  /**
   * Start polling every 3 s (idempotent).
   * @returns {void}
   */
  start() {
    if (this.timer == null)
      this.timer = setInterval(() => this.refresh(), 3000);
  }
  /**
   * Stop polling.
   * @returns {void}
   */
  stop() {
    if (this.timer != null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

/** Line drawings for the cable picker: a USB plug, the gateway's Ethernet plug, a scanner. */
const CABLE_ICONS = {
  usb: '<path d="M9 3h6v5H9zM7 8h10v6a5 5 0 0 1-10 0zM12 19v2"/>',
  // the gateway program's own icon: plug head with its latch, the boot, the cable
  enet: '<rect x="7" y="2.5" width="10" height="10" rx="1.4"/><path d="M10 12.5V8.5h4v4"/><rect x="7" y="12.5" width="10" height="5" rx="1.4"/><path d="M10 17.5V22M14 17.5V22"/>',
  scanner: '<path d="M7 3h10v18H7zM10 6h4M10 17h4"/>',
};

/** The gateway program's Ethernet cable on this computer, on the port the Workshop keeps. */
const ENET_DEFAULT_PORT = 6802;
const ENET_PORT_KEY = 'bmweb-workshop-gateway-port';
/** Where the cable used before the Ethernet cable is kept, shared with the Workshop. */
const CABLE_BEFORE_KEY = 'bmweb-workshop-cable-before';

/** The address of the gateway program's Ethernet cable. */
function enetCableUrl() {
  const set = Number(localStorage.getItem(ENET_PORT_KEY));
  const port =
    Number.isInteger(set) && set >= 1024 && set <= 65535
      ? set
      : ENET_DEFAULT_PORT;
  return `enet://127.0.0.1:${port}`;
}

/**
 * Show the cable picker under the status chip, one row per cable kind.
 * @param {HTMLElement} anchor - The chip.
 * @param {{id: string, icon: string, name: string, uses: string,
 *   connected: boolean, detail?: string, unavailable?: string,
 *   connect: () => void, disconnect: () => void}[]} cables
 * @returns {void}
 */
function showCablePicker(anchor, cables) {
  const old = document.querySelector('.cable-picker');
  if (old) {
    // second click closes it
    old.remove();
    return;
  }
  const pop = document.createElement('div');
  pop.className = 'cable-picker';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Cable');
  const r = anchor.getBoundingClientRect();
  pop.style.top = `${Math.round(r.bottom + 6)}px`;
  pop.style.right = `${Math.round(Math.max(8, window.innerWidth - r.right))}px`;
  const close = () => {
    pop.remove();
    document.removeEventListener('click', away, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const away = (e) => {
    if (!pop.contains(e.target) && !anchor.contains(e.target)) close();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  const head = document.createElement('div');
  head.className = 'cable-picker-head';
  head.textContent = 'Connect to the car';
  pop.appendChild(head);
  for (const c of cables) {
    const row = document.createElement('div');
    row.className =
      'cable-card' +
      (c.connected ? ' is-on' : '') +
      (c.unavailable ? ' is-off' : '');
    row.innerHTML = `
      <span class="cable-card-ico" aria-hidden="true"><svg viewBox="0 0 24 24">${CABLE_ICONS[c.icon] || ''}</svg></span>
      <div class="cable-card-body">
        <div class="cable-card-name">${esc(c.name)}</div>
        <div class="cable-card-uses">${esc(c.uses)}</div>
        <div class="cable-card-state"><span class="led ${c.connected ? 'ok' : 'idle'}"></span>${esc(
          c.unavailable ||
            (c.connected ? c.detail || 'Connected' : 'Not connected')
        )}</div>
      </div>`;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn cable-card-btn' + (c.connected ? '' : ' primary');
    b.textContent = c.connected ? 'Disconnect' : 'Connect';
    b.disabled = !!c.unavailable;
    b.onclick = (e) => {
      e.stopPropagation();
      close();
      (c.connected ? c.disconnect : c.connect)();
    };
    row.appendChild(b);
    pop.appendChild(row);
  }
  document.body.appendChild(pop);
  document.addEventListener('click', away, true);
  document.addEventListener('keydown', onKey, true);
}

const statusPoller = new StatusPoller();

/**
 * Fade out and remove the boot splash.
 * @returns {void}
 */
function dismissSplash() {
  const s = document.getElementById('splash');
  if (!s || s.classList.contains('hide')) return;
  s.classList.add('hide');
  setTimeout(() => s.remove(), 600);
}

/**
 * Set the splash status line.
 * @param {string} msg
 * @returns {void}
 */
function splashStatus(msg) {
  const el = document.getElementById('splash-status');
  if (el) el.textContent = msg;
}

// pause polling while the window is hidden
document.addEventListener('visibilitychange', () => {
  if (document.hidden) statusPoller.stop();
  else {
    statusPoller.refresh();
    statusPoller.start();
  }
});

/**
 * Wait up to about 30 s for the engine to answer.
 * @returns {Promise<boolean>} false on timeout.
 */
async function waitForEngine() {
  for (let i = 0; i < 100; i++) {
    await statusPoller._pollEngine();
    if (statusPoller.engineUp) return true;
    if (i === 8) splashStatus('warming up the engine');
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

/**
 * Drop the splash and show a boot error.
 * @param {Error|any} e
 * @returns {void}
 */
function bootFail(e) {
  dismissSplash();
  view.innerHTML = errorBlock((e && e.message) || String(e), 'red');
  sbLeft.textContent = 'boot failed';
}

/**
 * On mobile, show the screen title in the nav bar once it scrolls off.
 * @returns {void}
 */
function armNavCollapse() {
  if (!window.matchMedia || !window.matchMedia('(max-width: 760px)').matches) {
    document.body.classList.remove('nav-collapsed');
    return;
  }
  const view = document.getElementById('view');
  const nameEl = document.querySelector('.brand-name');
  const titleEl = view && view.querySelector('.screen-head .title');
  if (nameEl) nameEl.dataset.navTitle = titleEl ? titleEl.textContent : 'BMWeb';
  document.body.classList.remove('nav-collapsed');
  if (window._navCollapseObs) window._navCollapseObs.disconnect();
  if (!titleEl || !('IntersectionObserver' in window)) return;
  window._navCollapseObs = new IntersectionObserver(
    ([e]) => {
      document.body.classList.toggle('nav-collapsed', !e.isIntersecting);
    },
    { rootMargin: '-6px 0px 0px 0px', threshold: 0 }
  );
  window._navCollapseObs.observe(titleEl);
}

/**
 * Wire the mobile tab bar and move the cable status into it (back to the top
 * bar on desktop).
 * @returns {void}
 */
function setupMobileTabbar() {
  const isMobile =
    window.matchMedia && window.matchMedia('(max-width: 760px)').matches;
  const host = document.getElementById('mtab-status');
  if (!host) return;
  const cars = document.getElementById('mtab-cars');
  const gear = document.getElementById('mtab-settings');
  if (cars)
    cars.onclick = () =>
      typeof showChassis === 'function' ? showChassis() : null;
  if (gear)
    gear.onclick = () =>
      typeof showSettings === 'function' ? showSettings() : null;
  const cable = document.getElementById('link-status');
  if (isMobile) {
    if (cable && cable.parentElement !== host) host.appendChild(cable);
  } else {
    const right = document.querySelector('.topbar-right');
    if (right && cable && cable.parentElement === host) {
      const btn = document.getElementById('settings-btn');
      right.insertBefore(cable, btn);
    }
  }
}

/**
 * Mark the top bar's layout switch with the current setting.
 * @returns {void}
 */
function paintLayoutToggle() {
  const now = inpaScreensNow();
  document.querySelectorAll('#layout-toggle button').forEach((b) => {
    const on = b.dataset.layout === now;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

/**
 * Switch the screen layout (INPA 'on' / modern 'off') and redraw.
 * Never redraw the Flashing app or a busy coding window; a flash must not be
 * interrupted.
 * @param {'on'|'off'} v
 * @returns {void}
 */
function setScreenLayout(v) {
  if (
    typeof ncsLive === 'object' &&
    ncsLive.state &&
    ncsLive.state.busy &&
    ncsLive.win &&
    document.body.contains(ncsLive.win)
  ) {
    paintLayoutToggle();
    return;
  }
  Settings.set('inpaScreens', v);
  paintLayoutToggle();
  if (document.querySelector('#view .fb')) {
    if (typeof fbApplyLayout === 'function') fbApplyLayout();
    return;
  }
  if (document.querySelector('#view .settings-list')) showSettings();
  else if (typeof lastScreen === 'function') lastScreen();
}

/**
 * Boot: wire the UI, wait for the engine, then open the startup screen.
 */
(async function boot() {
  document.getElementById('settings-btn').onclick = showSettings;
  document.querySelectorAll('#layout-toggle button').forEach((b) => {
    b.onclick = () => setScreenLayout(b.dataset.layout);
  });
  paintLayoutToggle();
  tipify(document.querySelector('.topbar'));
  setupMobileTabbar();
  window.addEventListener('resize', setupMobileTabbar);
  const _view = document.getElementById('view');
  if (_view && 'MutationObserver' in window) {
    new MutationObserver(() => armNavCollapse()).observe(_view, {
      childList: true,
    });
  }
  // The status chip connects the cable (port pickers need a click).
  if (window.webBus) {
    const chip = document.getElementById('link-status');
    chip.style.cursor = 'pointer';
    chip.title = 'Click to choose, connect or disconnect the cable';
    const pa = typeof pasoftCable !== 'undefined' ? pasoftCable : null;
    const paUsable = () =>
      !!pa &&
      PasoftCable.available() &&
      !(typeof busShell !== 'undefined' && busShell);
    /**
     * Connect one cable; call from a click.
     * @param {'kdcan'|'pasoft'} which
     */
    const connectCable = async (which) => {
      try {
        linkText.textContent = 'connecting…';
        if (which === 'pasoft') await pa.connect();
        else await webBus.connect();
      } catch (e) {
        led.className = 'led off';
        linkText.textContent = e.message;
        return;
      }
      await statusPoller.refresh();
    };
    /** Release any held cable. */
    const releaseCables = async () => {
      if (webBus.connected) await webBus.disconnect();
      if (pa && pa.connected) await pa.disconnect();
    };
    /** Run a picker action and show the result on the chip. */
    const act = async (fn) => {
      try {
        await fn();
      } catch (e) {
        led.className = 'led off';
        linkText.textContent = e.message;
        return;
      }
      await statusPoller.refresh();
    };
    /** Whether the cable in use is the car's Ethernet port through the gateway program. */
    const onEnet = () =>
      webBus.connected && !!webBus.port && webBus.port.device === 'enet';
    /** Points BMWeb's cable at the gateway program's Ethernet cable, or back at what was used before. */
    const useEnet = (on) => {
      const now = Settings.get('gatewayUrl', '') || '';
      const isEnet = /^enet:\/\//i.test(now);
      if (on && !isEnet) {
        localStorage.setItem(CABLE_BEFORE_KEY, now);
        Settings.set('gatewayUrl', enetCableUrl());
      } else if (!on && isEnet) {
        Settings.set(
          'gatewayUrl',
          localStorage.getItem(CABLE_BEFORE_KEY) || ''
        );
      }
    };
    chip.onclick = () => {
      const cables = [
        {
          id: 'kdcan',
          icon: 'usb',
          name: 'K+DCAN cable',
          uses: 'Diagnostics, coding, flashing and the scanner',
          connected: webBus.connected && !onEnet(),
          detail: linkText.textContent.replace(/^cable:\s*/, ''),
          unavailable:
            'serial' in navigator ? '' : 'Needs Chrome or Edge on a computer',
          connect: () =>
            act(async () => {
              await releaseCables();
              useEnet(false);
              await connectCable('kdcan');
            }),
          disconnect: () => act(() => webBus.disconnect()),
        },
        {
          id: 'enet',
          icon: 'enet',
          name: 'ENET cable',
          uses: 'F, G and I series through the BMWeb gateway program',
          connected: onEnet(),
          detail: linkText.textContent.replace(/^cable:\s*/, ''),
          connect: () =>
            act(async () => {
              await releaseCables();
              useEnet(true);
              await connectCable('kdcan');
            }),
          disconnect: () => act(() => webBus.disconnect()),
        },
      ];
      if (pa)
        cables.push({
          id: 'pasoft',
          icon: 'scanner',
          name: 'BMW Scanner cable',
          uses: 'BMWeb Scanner only',
          connected: pa.connected,
          detail: pa.connected ? pa.label : '',
          unavailable: paUsable() ? '' : 'Needs Chrome or Edge on a computer',
          connect: () =>
            act(async () => {
              await releaseCables();
              await connectCable('pasoft');
            }),
          disconnect: () => act(() => pa.disconnect()),
        });
      showCablePicker(chip, cables);
    };
    // reopen a PA Soft cable picked last time
    if (paUsable() && !webBus.connected) {
      pa.reconnect()
        .then((label) => label && statusPoller.refresh())
        .catch(() => {});
    }

    // cable unplugged or replugged
    window.addEventListener('bmweb-cable', () => {
      statusPoller.refresh();
    });
    const canSilentReconnect = typeof webBus.reconnect === 'function';
    if (canSilentReconnect && !webBus.connected) {
      linkText.textContent = 'reconnecting…';
      // Reopen the granted port after a reload; never connect() here (needs a
      // click). Screens can wait on cableReady.
      window.cableReady = webBus
        .reconnect()
        .then((label) => {
          if (!label) {
            linkText.textContent = 'no cable';
            return;
          }
          return statusPoller.refresh();
        })
        .catch(() => {
          linkText.textContent = 'no cable';
        });
    }
  }

  if (typeof installRouter === 'function') installRouter();
  if (typeof installPrintHotkey === 'function') installPrintHotkey();

  // open the startup vehicle (and module) if set, else home
  const startChassis = Settings.get('startChassis', '');
  const startEcu = Settings.get('startEcu', '');
  const openStart = async () => {
    // a deep link wins
    if (typeof routeApplyHash === 'function' && routeApplyHash()) return;
    // a one-app offline build opens its app
    if (
      typeof window.BMWEB_START_ROUTE === 'string' &&
      typeof routeApplyHash === 'function'
    ) {
      history.replaceState(null, '', '#' + window.BMWEB_START_ROUTE);
      if (routeApplyHash()) return;
    }
    if (startChassis) {
      const ids = await api('/api/chassis').catch(() => []);
      if (ids.includes(startChassis)) {
        if (startEcu) {
          const [sgbd, code, label] = startEcu.split('|');
          if (sgbd) {
            await showEcu(startChassis, dispChassis(startChassis), {
              sgbd,
              code,
              label,
            });
            return;
          }
        }
        if (inpaMode()) showScriptSelection(startChassis);
        else showSections(startChassis);
        return;
      }
    }
    await showApps();
  };

  const start = async () => {
    const splashStart = Date.now();
    // Offline build: pick the data folder before the first read.
    if (typeof initOfflineFs === 'function') {
      splashStatus('opening offline folder');
      try {
        await initOfflineFs();
      } catch {
        /* fall through; reads will error visibly */
      }
    }
    splashStatus('starting engine');
    if (!(await waitForEngine())) {
      splashStatus('engine did not start');
      dismissSplash();
      statusPoller.start(); // notices a late engine
      view.innerHTML =
        errorBlock('engine failed to start', 'red') +
        `<div style="text-align:center"><button class="btn primary" id="boot-retry">Retry</button></div>`;
      sbLeft.textContent = 'engine offline';
      const retry = () => {
        view.innerHTML = `<div class="empty"><span class="loader"></span><span>Waiting for the engine…</span></div>`;
        start().catch(bootFail);
      };
      document.getElementById('boot-retry').onclick = retry;
      setActions([{ key: '1', label: 'Retry', kind: 'primary', fn: retry }]);
      return;
    }
    splashStatus('connecting to interface');
    await statusPoller._pollCable();
    statusPoller.start();
    // hold the splash briefly so it never just flickers
    const minMs = 1100;
    const wait = Math.max(0, minMs - (Date.now() - splashStart));
    setTimeout(() => {
      dismissSplash();
      maybeOfferTutorial();
      // resume a remote share after a reload (online builds only)
      if (
        typeof resumeRemoteShare === 'function' &&
        !(typeof window !== 'undefined' && window.BMWEB_OFFLINE)
      ) {
        resumeRemoteShare();
      }
    }, wait);
    openStart().catch((e) => {
      view.innerHTML = errorBlock(e.message, 'red');
      sbLeft.textContent = 'failed';
    });
  };
  start().catch(bootFail);
})().catch(bootFail);
