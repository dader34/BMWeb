/**
 * @file The ISTA shell's banner (car, VIN, KL15/KL30) and tab bar. It sits
 * outside `#view`, so app screens render below it unchanged.
 */

/* exported istaChromeEnsure istaChromeShow istaChromeHide istaChromeActive
   istaBannerSync istaStateStart istaStateStop istaOpening istaOpeningSet */

/** How often the banner re-reads KL15 / KL30, in ms. */
const ISTA_STATE_MS = 3000;

/** The chrome container's id. */
const ISTA_CHROME_ID = 'ista-chrome';

/** The state poll's timer. @type {*} */
let istaStateTimer = null;

/**
 * True while the shell opens a wrapped app screen, so the router keeps the chrome.
 * @type {boolean}
 */
let istaOpeningFlag = false;

/**
 * Whether the shell is opening a wrapped screen.
 * @returns {boolean}
 */
function istaOpening() {
  return istaOpeningFlag;
}

/**
 * Mark the shell as opening a wrapped screen, or done.
 * @param {boolean} on - true while the screen renders
 * @returns {void}
 */
function istaOpeningSet(on) {
  istaOpeningFlag = !!on;
}

/**
 * The chrome container, created before `#view` on first use.
 * @returns {HTMLElement|null} null with no DOM
 */
function istaChromeEnsure() {
  if (typeof document === 'undefined') return null;
  let el = document.getElementById(ISTA_CHROME_ID);
  if (el) return el;
  const host = document.getElementById('view');
  if (!host || !host.parentNode) return null;
  el = document.createElement('div');
  el.id = ISTA_CHROME_ID;
  el.className = 'ista-chrome';
  el.hidden = true;
  host.parentNode.insertBefore(el, host);
  return el;
}

/**
 * Whether the shell is up.
 * @returns {boolean}
 */
function istaChromeActive() {
  return (
    typeof document !== 'undefined' &&
    document.body.classList.contains('ista-mode')
  );
}

/**
 * Put the shell up: show the chrome and start the state poll.
 * @returns {void}
 */
function istaChromeShow() {
  const el = istaChromeEnsure();
  if (!el) return;
  el.hidden = false;
  document.body.classList.add('ista-mode');
  istaStateStart();
}

/**
 * Take the shell down when a non-ISTA route opens.
 * @returns {void}
 */
function istaChromeHide() {
  istaStateStop();
  istaOpeningSet(false);
  if (typeof document === 'undefined') return;
  document.body.classList.remove('ista-mode');
  // Remove the body class, status line and bottom bar too.
  document.body.classList.remove('ista-real-body');
  if (typeof istaRealStatus === 'function') istaRealStatus(null);
  if (typeof istaRealBottom === 'function') istaRealBottom(null);
  const el = document.getElementById(ISTA_CHROME_ID);
  if (el) el.hidden = true;
}

/**
 * The banner's markup for one car, VIN in full.
 * @param {object|null} car - the picked GarageCar, or null
 * @param {string|null} chassis - the chassis, when no car is picked
 * @returns {string} HTML
 */
function istaBannerHtml(car, chassis) {
  const cid = (car && car.chassis) || chassis || '';
  const disp =
    cid && typeof dispChassis === 'function' ? dispChassis(cid) : cid;
  const name =
    car && typeof garageCarLabel === 'function'
      ? garageCarLabel(car)
      : disp || 'No vehicle';
  const bits = typeof istaCarBits === 'function' ? istaCarBits(car) : '';
  const vin = (car && car.vin) || '';
  return (
    `<div class="ista-banner">` +
    `<div class="ista-banner-id">` +
    `<button type="button" class="ista-car-pick" id="ista-car-pick" ` +
    `title="Choose which vehicle the shell works on">` +
    `<span class="ista-car-name">${esc(name)}</span>` +
    `<span class="ista-car-caret" aria-hidden="true">▾</span>` +
    `</button>` +
    (disp ? `<span class="ista-chassis">${esc(disp)}</span>` : '') +
    (vin
      ? `<span class="ista-vin mono" title="Vehicle identification number">` +
        `${esc(vin)}</span>`
      : '') +
    `</div>` +
    (bits ? `<div class="ista-banner-desc">${esc(bits)}</div>` : '') +
    `<div class="ista-banner-state">` +
    `<span class="ista-kl" title="Terminal 30: battery">` +
    `<span class="ista-kl-name">KL30</span>` +
    `<span class="ista-kl-led" id="ista-kl30"></span>` +
    `<span class="ista-kl-val" id="ista-kl30-v">--</span></span>` +
    `<span class="ista-kl" title="Terminal 15: ignition">` +
    `<span class="ista-kl-name">KL15</span>` +
    `<span class="ista-kl-led" id="ista-kl15"></span>` +
    `<span class="ista-kl-val" id="ista-kl15-v">--</span></span>` +
    `</div></div>`
  );
}

/**
 * Read KL15 / KL30 and paint the banner's lamps; "--" means unknown.
 * @returns {Promise<void>}
 */
async function istaBannerSync() {
  if (typeof document === 'undefined') return;
  const b = document.getElementById('ista-kl30');
  const bv = document.getElementById('ista-kl30-v');
  const i = document.getElementById('ista-kl15');
  const iv = document.getElementById('ista-kl15-v');
  // The ISTA layout has no lamps, only the values.
  if (!bv || !iv) return;
  let st = { battery: null, ignition: null, connected: false };
  try {
    st = await api('/api/state');
  } catch {
    /* lamps stay unknown */
  }
  // The banner may have been redrawn meanwhile.
  if (document.getElementById('ista-kl30-v') !== bv) return;
  const known = !!st.connected;
  const batOn = st.battery != null;
  const ignOn = st.ignition === true;
  if (b) b.className = 'ista-kl-led' + (known && batOn ? ' on' : '');
  if (i) i.className = 'ista-kl-led' + (known && ignOn ? ' on' : '');
  if (!known) {
    bv.textContent = '--';
    iv.textContent = '--';
    return;
  }
  // Show "on" when the cable cannot measure the voltage.
  bv.textContent = batOn
    ? st.derived
      ? 'on'
      : `${Number(st.battery).toFixed(1)} V`
    : 'off';
  iv.textContent = ignOn ? 'on' : 'off';
}

/**
 * Start the banner's state poll (idempotent).
 * @returns {void}
 */
function istaStateStart() {
  istaBannerSync();
  if (istaStateTimer != null) return;
  if (typeof setInterval !== 'function') return;
  istaStateTimer = setInterval(() => {
    if (!istaChromeActive()) return istaStateStop();
    istaBannerSync();
  }, ISTA_STATE_MS);
}

/**
 * Stop the banner's state poll.
 * @returns {void}
 */
function istaStateStop() {
  if (istaStateTimer != null && typeof clearInterval === 'function')
    clearInterval(istaStateTimer);
  istaStateTimer = null;
}

if (typeof window !== 'undefined') {
  window.istaChromeHide = istaChromeHide;
  window.istaChromeActive = istaChromeActive;
  window.istaOpening = istaOpening;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ISTA_STATE_MS,
    ISTA_CHROME_ID,
    istaChromeEnsure,
    istaChromeShow,
    istaChromeHide,
    istaChromeActive,
    istaBannerHtml,
    istaBannerSync,
    istaStateStart,
    istaStateStop,
    istaOpening,
    istaOpeningSet,
  };
}
