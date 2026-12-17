/**
 * @file Persistent settings, the API base, and the skin (theme) machinery.
 * Loads first; the rest of the core reads it.
 */

/* exported API, THEMES, DEFAULT_THEME, itemLabel, testerOn, testerUnlock */

/**
 * Base URL of the diagnostic engine, answered in-page by the fetch shim; `?api=` overrides.
 * @type {string}
 */
const API =
  new URLSearchParams(location.search).get('api') || 'http://127.0.0.1:8777';

/**
 * The keys the app persists; all optional.
 * @typedef {Object} AppSettings
 * @property {string} [theme] - Skin id from {@link THEMES}.
 * @property {'en'|'orig'} [lang] - Translated captions, or raw EDIABAS names.
 * @property {'on'|'off'} [inpaScreens] - INPA layout on desktop; off by default.
 * @property {'on'|'off'} [confirmActuators] - Ask before firing an actuator test.
 * @property {boolean} [betaReports] - Show the Report button and auto-file wire errors.
 * @property {string} [betaEndpoint] - Collector / signaling worker URL.
 * @property {string} [gatewayUrl] - ws:// URL of a cable another machine
 *   serves; empty for the local cable.
 * @property {{urls: string, username?: string, credential?: string}} [turn] - TURN server for remote sessions.
 * @property {string} [startChassis] - Chassis to open at boot.
 * @property {string} [startEcu] - "sgbd|code|label" of a module to open at boot.
 */

/**
 * Durable key/value settings, kept in localStorage.
 */
const Settings = {
  /** @type {AppSettings & Object<string, any>} */
  // Falls back to the old storage key.
  data: JSON.parse(
    localStorage.getItem('bmweb.settings') ||
      localStorage.getItem('bmacw.settings') ||
      '{}'
  ),

  /**
   * Read one setting.
   * @template T
   * @param {string} key
   * @param {T} [def] - when the key was never set
   * @returns {T}
   */
  get(key, def) {
    return key in this.data ? this.data[key] : def;
  },

  /**
   * Write one setting and persist the whole map.
   * @param {string} key
   * @param {any} val
   * @returns {void}
   */
  set(key, val) {
    this.data[key] = val;
    const json = JSON.stringify(this.data);
    localStorage.setItem('bmweb.settings', json);
  },
};

/** SHA-256 of the tester code (upper case); the code itself is not kept here. */
const TESTER_CODE_SHA256 =
  'a487227193a213ef8302a9c70a12aafb1cb87137b5767a173f24f095c941a2da';

/**
 * Whether this browser entered the tester code, which shows the Workshop app
 * and opens the original NCS Expert from the Coding tile.
 * @returns {boolean}
 */
function testerOn() {
  return Settings.get('testerNcs', false) === true;
}

/**
 * Check a tester code and turn tester access on when it matches.
 * @param {string} code
 * @returns {Promise<boolean>} Whether it matched.
 */
async function testerUnlock(code) {
  const bytes = new TextEncoder().encode(String(code).trim().toUpperCase());
  const sum = await crypto.subtle.digest('SHA-256', bytes);
  const hex = [...new Uint8Array(sum)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  if (hex !== TESTER_CODE_SHA256) return false;
  Settings.set('testerNcs', true);
  return true;
}

/** The skin a first-time user gets (no theme saved yet). */
const DEFAULT_THEME = 'gateway';

/**
 * The skins the Settings screen offers.
 * @type {Array<{id: string, name: string}>}
 */
const THEMES = [
  { id: 'gateway', name: 'Gateway' },
  { id: 'instrument', name: 'Instrument' },
  { id: 'inpa', name: 'INPA' },
  { id: 'aero', name: 'Frutiger' },
  { id: 'metal', name: 'Brushed Metal' },
  { id: 'brackets', name: 'Brackets' },
  { id: 'gt1', name: 'GT1' },
  { id: 'christmas', name: 'Christmas' },
];

/** Favicon edge, px. */
const LOGO_PNG_SIZE = 256;
/** Cursor logo edge, px; browsers refuse cursors over 128px. */
const LOGO_CURSOR_SIZE = 28;
/** Delay before redrawing the logo after a theme swap. */
const LOGO_REPAINT_MS = 100;
/** Panel translucency under the aero skin. */
const AERO_OPACITY = '0.82';

/**
 * Apply a skin and redraw the parts that depend on it.
 * @param {string} id - Theme id from {@link THEMES}.
 * @returns {void}
 */
function applyTheme(id) {
  if (!id || id === 'instrument')
    document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', id);
  try {
    actionBar.paint(actionBar.current);
  } catch {
    /* bar not built yet */
  }
  applyAeroOpacity();
  setTimeout(updateFavicon, LOGO_REPAINT_MS);
  setTimeout(applyCursor, LOGO_REPAINT_MS);
}

/**
 * Is the logo cursor turned on? Off by default.
 * @returns {boolean}
 */
function bmwebCursor() {
  return Settings.get('bmwebCursor', false) === true;
}

/**
 * Use the logo as the mouse pointer, or restore the system pointer when off.
 * @returns {void}
 */
function applyCursor() {
  const root = document.documentElement;
  if (!bmwebCursor()) {
    root.classList.remove('bmweb-cursor');
    root.style.removeProperty('--app-cursor');
    return;
  }
  const svg = logoSvg(LOGO_CURSOR_SIZE);
  const mid = Math.round(LOGO_CURSOR_SIZE / 2);
  root.style.setProperty(
    '--app-cursor',
    `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${mid} ${mid}, auto`
  );
  root.classList.add('bmweb-cursor');
}

/**
 * Publish the aero skin's translucency as a CSS custom property.
 * @returns {void}
 */
function applyAeroOpacity() {
  document.documentElement.style.setProperty('--aero-opacity', AERO_OPACITY);
}

/**
 * Point the page's favicon at a data URL.
 * @param {string} dataUrl - PNG data URL.
 * @returns {void}
 */
function setFavicon(dataUrl) {
  let link = document.querySelector('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.type = 'image/png';
  link.href = dataUrl;
}

/**
 * The logo as SVG text, in the current theme's colours.
 * @param {number} size - Width and height, px.
 * @returns {string}
 */
function logoSvg(size) {
  const styles = getComputedStyle(document.documentElement);
  const bg = styles.getPropertyValue('--logo-bg').trim() || '#11161c';
  const border = styles.getPropertyValue('--logo-border').trim() || '#9aa6b2';
  const q1 = styles.getPropertyValue('--logo-quad-1').trim() || '#eef2f5';
  const q2 = styles.getPropertyValue('--logo-quad-2').trim() || '#ff9e2c';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">` +
    `<rect x="1.5" y="1.5" width="97" height="97" rx="21" fill="${bg}" stroke="${border}" stroke-width="3"/>` +
    `<g transform="translate(17 18.5) scale(0.126)"><path fill="${q2}" d="M88 0 H400 C470 0 520 40 516 100 C512 160 480 196 432 214 C488 236 512 290 500 352 C486 440 420 490 320 490 H0 Z"/><path fill="${q1}" d="M318 26 L128 262 L230 262 L176 452 L384 210 L282 210 Z"/></g>` +
    `</svg>`
  );
}

/**
 * Render the logo to a PNG favicon in the current theme's colours.
 * @returns {void}
 */
function updateFavicon() {
  const resolvedSvg = logoSvg(LOGO_PNG_SIZE);

  // The spinners use the same logo.
  document.documentElement.style.setProperty(
    '--app-logo',
    `url("data:image/svg+xml,${encodeURIComponent(resolvedSvg)}")`
  );

  const img = new Image();
  const svgBlob = new Blob([resolvedSvg], {
    type: 'image/svg+xml;charset=utf-8',
  });
  const url = URL.createObjectURL(svgBlob);

  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = LOGO_PNG_SIZE;
    canvas.height = LOGO_PNG_SIZE;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    setFavicon(dataUrl);
    URL.revokeObjectURL(url);
  };
  img.onerror = (e) => {
    console.error('Failed to load dynamic logo SVG to image:', e);
    URL.revokeObjectURL(url);
  };
  img.src = url;
}
applyTheme(Settings.get('theme', DEFAULT_THEME));
applyCursor();

/**
 * The caption language: 'en' = translated English, 'orig' = raw EDIABAS names.
 * @returns {'en'|'orig'}
 */
const lang = () => Settings.get('lang', 'en');

/**
 * Caption for a layout item: the raw job name in Original mode, else the translated caption.
 * @param {{job: string, label: string}} it - A layout item.
 * @returns {string}
 */
const itemLabel = (it) => (lang() === 'orig' ? it.job : irLabel(it.label));

// For the ES-module screens.
globalThis.Settings = Settings;
