/**
 * @file Persistent settings, the API base, and the skin (theme) machinery.
 * Loads first; the rest of the core reads it.
 */

/* exported LOGO_SVG_BODY, logoDraw, API, THEMES, DEFAULT_THEME, lang, testerOn, testerLocal, testerUnlock */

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
 * The stored settings; the old storage key when the new one is absent or
 * unreadable, and none when neither holds a settings map.
 * @returns {AppSettings & Object<string, any>}
 */
function settingsStored() {
  for (const key of ['bmweb.settings', 'bmacw.settings']) {
    try {
      const got = JSON.parse(localStorage.getItem(key) || 'null');
      if (got && typeof got === 'object' && !Array.isArray(got)) return got;
    } catch {
      /* unreadable: try the next */
    }
  }
  return {};
}

/**
 * Durable key/value settings, kept in localStorage.
 */
const Settings = {
  /** @type {AppSettings & Object<string, any>} */
  data: settingsStored(),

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
   * Write one setting and persist the whole map; a value that cannot be
   * stored is not kept in memory either.
   * @param {string} key
   * @param {any} val
   * @returns {void}
   * @throws when the browser refuses to store it
   */
  set(key, val) {
    const had = key in this.data;
    const old = this.data[key];
    this.data[key] = val;
    try {
      localStorage.setItem('bmweb.settings', JSON.stringify(this.data));
    } catch (e) {
      if (had) this.data[key] = old;
      else delete this.data[key];
      throw e;
    }
  },
};

/** SHA-256 of the tester code (upper case); the code itself is not kept here. */
const TESTER_CODE_SHA256 =
  'a487227193a213ef8302a9c70a12aafb1cb87137b5767a173f24f095c941a2da';

/**
 * Whether this browser entered the tester code, which shows the Workshop app,
 * opens the original NCS Expert from the Coding tile, offers the
 * transmission's log clear and opens the MS42's flashing tools.
 * @returns {boolean}
 */
function testerOn() {
  return testerLocal() || Settings.get('testerNcs', false) === true;
}

/**
 * Whether this is the development build served from this computer, where
 * tester access is always on. An offline build served locally is not.
 * @returns {boolean}
 */
function testerLocal() {
  try {
    if (window.BMWEB_OFFLINE) return false;
    return /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(location.hostname);
  } catch {
    return false;
  }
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

/** The logo's drawing, for a 100 x 100 view box. */
const LOGO_SVG_BODY =
  '<path d="M50 4.0 L89.84 27.0 V73.0 L50 96.0 L10.159999999999997 73.0 V27.0 Z" fill="#ffffff"/><g transform="matrix(39.84 -23.0 39.84 23.0 10.159999999999997 27.0)"><rect width="1" height="1" fill="#0b0b0d"/><rect x="0" y="0.0000" width="1" height="0.2983" fill="#21a8e0"/><rect x="0" y="0.3683" width="1" height="0.2633" fill="#22245e"/><rect x="0" y="0.7017" width="1" height="0.2983" fill="#ed1c24"/></g><g transform="matrix(39.84 23.0 0 46.0 10.159999999999997 27.0)" fill="#0b0b0d"><rect x="0.2958" y="0" width="0.075" height="0.6"/><rect x="0.6292" y="0" width="0.075" height="0.6"/><path d="M0.41 1 L0.5 0.74 L0.59 1 Z"/></g><g transform="matrix(39.84 -23.0 0 46.0 50 50)" fill="#0b0b0d"><rect x="0.3" y="0.2925" width="0.42" height="0.075"/><rect x="0.3" y="0.6325" width="0.42" height="0.075"/><path d="M1 0.41 L0.8 0.5 L1 0.59 Z"/></g><path d="M50 4.0 L89.84 27.0 V73.0 L50 96.0 L10.159999999999997 73.0 V27.0 Z M10.159999999999997 27.0 L50 50 L89.84 27.0 M50 50 V96.0" fill="none" stroke="#0b0b0d" stroke-width="4" stroke-linejoin="round"/>';

/**
 * Draws the logo on a canvas, filling an `n` pixel square.
 * @param {CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D} g
 * @param {number} n
 */
function logoDraw(g, n) {
  const A = 39.84;
  const B = 23;
  const R = 46;
  const L = 50 - A;
  const T = 4;
  const INK = '#0b0b0d';
  const outline = () => {
    g.beginPath();
    g.moveTo(50, T);
    g.lineTo(50 + A, T + B);
    g.lineTo(50 + A, T + B + R);
    g.lineTo(50, T + 2 * B + R);
    g.lineTo(L, T + B + R);
    g.lineTo(L, T + B);
    g.closePath();
  };
  /** Runs `draw` in a face's own unit square. */
  const face = (m, draw) => {
    g.save();
    g.transform(...m);
    draw();
    g.restore();
  };
  g.save();
  g.scale(n / 100, n / 100);
  outline();
  g.fillStyle = '#ffffff';
  g.fill();
  face([A, -B, A, B, L, T + B], () => {
    g.fillStyle = INK;
    g.fillRect(0, 0, 1, 1);
    ['#21a8e0', '#22245e', '#ed1c24'].forEach((c, i) => {
      const y0 = i / 3 + (i ? 0.035 : 0);
      const y1 = (i + 1) / 3 - (i < 2 ? 0.035 : 0);
      g.fillStyle = c;
      g.fillRect(0, y0, 1, y1 - y0);
    });
  });
  g.fillStyle = INK;
  face([A, B, 0, R, L, T + B], () => {
    g.fillRect(1 / 3 - 0.0375, 0, 0.075, 0.6);
    g.fillRect(2 / 3 - 0.0375, 0, 0.075, 0.6);
    g.fill(new Path2D('M0.41 1 L0.5 0.74 L0.59 1 Z'));
  });
  face([A, -B, 0, R, 50, 50], () => {
    g.fillRect(0.3, 0.33 - 0.0375, 0.42, 0.075);
    g.fillRect(0.3, 0.67 - 0.0375, 0.42, 0.075);
    g.fill(new Path2D('M1 0.41 L0.8 0.5 L1 0.59 Z'));
  });
  outline();
  g.moveTo(L, T + B);
  g.lineTo(50, 50);
  g.lineTo(50 + A, T + B);
  g.moveTo(50, 50);
  g.lineTo(50, T + 2 * B + R);
  g.strokeStyle = INK;
  g.lineWidth = 4;
  g.lineJoin = 'round';
  g.stroke();
  g.restore();
}

/**
 * The logo as SVG text.
 * @param {number} size - Width and height, px.
 * @returns {string}
 */
function logoSvg(size) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">${LOGO_SVG_BODY}</svg>`;
}

/**
 * Render the logo to a PNG favicon.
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

/**
 * The caption language: 'en' = translated English, 'orig' = raw EDIABAS names.
 * @returns {'en'|'orig'}
 */
const lang = () => Settings.get('lang', 'en');

// For the ES-module screens.
globalThis.Settings = Settings;
