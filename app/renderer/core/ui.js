/**
 * @file Shared DOM handles and the small render helpers every screen uses:
 * escaping, the breadcrumb strip, headings, skeleton placeholders, tooltips.
 */

/* exported view, led, linkText, sbLeft, sbRight, fkeysEl, dispChassis, CHASSIS_TAG, crumbs, hex, inpaMode, inpaScreensNow, inpaTheme, screenOwner, setCrumbs, tipify, head, stagger, skeletonList */

/** The screen body every show*() renders into. @type {HTMLElement} */
const view = document.getElementById('view');
/** The breadcrumb strip. @type {HTMLElement} */
const crumbsEl = document.getElementById('crumbs');
/** The cable/engine status light. @type {HTMLElement} */
const led = document.getElementById('led');
/** The cable/engine status text beside the light. @type {HTMLElement} */
const linkText = document.getElementById('link-text');
/** Status bar, left half (what the screen is doing). @type {HTMLElement} */
const sbLeft = document.getElementById('sb-left');
/** Status bar, right half (counts). @type {HTMLElement} */
const sbRight = document.getElementById('sb-right');
/** The F-key bar container. @type {HTMLElement} */
const fkeysEl = document.getElementById('fkeys');

/**
 * Display names for chassis ids.
 * @type {Object<string, string>}
 */
const CHASSIS_DISPLAY = { F010: 'F10', F025: 'F25' };

/**
 * A chassis id as shown to the user.
 * @param {string} id - Chassis id (E46, F010, ...).
 * @returns {string}
 */
const dispChassis = (id) => CHASSIS_DISPLAY[id] || id;

/**
 * Short model tags for the chassis cards.
 * @type {Object<string, string>}
 */
const CHASSIS_TAG = {
  E36: '3-series 90s',
  E46: '3-series 98-06',
  E60: '5-series',
  E65: '7-series',
  E70: 'X5',
  E83: 'X3',
  E85: 'Z4',
  E87: '1-series',
  E89: 'Z4',
  E90: '3-series 05-12',
  E39: '5-series 95-03',
  E52: 'Z8',
  E53: 'X5 99-06',
  F01: '7-series',
  F07: '5 GT',
  F30: '3-series 12+',
  R50: 'Mini',
  R56: 'Mini',
  RR1: 'Rolls-Royce',
  F010: '5-series',
  F025: 'X3',
};

/**
 * One breadcrumb.
 * @typedef {Object} Crumb
 * @property {string} label
 * @property {() => void} [fn] - Click handler.
 */

/** The breadcrumbs currently shown. @type {Crumb[]} */
let crumbs = [];

/**
 * Escape text for innerHTML.
 * @param {any} s - null/undefined become ''.
 * @returns {string}
 */
const esc = (s) =>
  String(s == null ? '' : s).replace(
    /[&<>"]/g,
    (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m]
  );

/**
 * "0x"-prefixed uppercase hex, zero-padded to `width` nibbles.
 * @param {number} n - treated as unsigned 32-bit
 * @param {number} [width=2]
 * @returns {string}
 */
const hex = (n, width = 2) =>
  '0x' + (n >>> 0).toString(16).toUpperCase().padStart(width, '0');

/**
 * The phone breakpoint.
 * @type {string}
 */
const MOBILE_MEDIA = '(max-width: 760px)';

/**
 * True when the viewport is at or below the phone breakpoint.
 * @returns {boolean}
 */
const isMobileViewport = () =>
  !!(window.matchMedia && window.matchMedia(MOBILE_MEDIA).matches);

/**
 * Whether the screen showing defaults to the classic layout (NCS Expert, WebKFP).
 * Compared by reference, since the bundle is minified.
 * @returns {boolean}
 */
const inpaFirstScreen = () =>
  (typeof showNcsExpert === 'function' && lastScreen === showNcsExpert) ||
  (typeof showWebKfp === 'function' && lastScreen === showWebKfp) ||
  (typeof showWinKfp === 'function' && lastScreen === showWinKfp) ||
  (typeof showNcsProgram === 'function' && lastScreen === showNcsProgram);

/**
 * The layout setting for the screen showing: the saved choice, else the screen's default.
 * @returns {'on'|'off'}
 */
const inpaScreensNow = () => {
  const saved = Settings.get('inpaScreens', null);
  if (saved === 'on' || saved === 'off') return saved;
  return inpaFirstScreen() ? 'on' : 'off';
};

/**
 * INPA-style layout on; always off on a phone.
 * @returns {boolean}
 */
const inpaMode = () => inpaScreensNow() === 'on' && !isMobileViewport();

/**
 * The INPA skin is on; always off on a phone.
 * @returns {boolean}
 */
const inpaTheme = () =>
  Settings.get('theme', DEFAULT_THEME) === 'inpa' && !isMobileViewport();

/**
 * How many screens have been drawn; bumped by setCrumbs().
 * @type {number}
 */
let _screenGen = 0;

/**
 * Claim the screen; the returned check says whether the caller still owns it.
 * Guard every write after an await with it.
 * @returns {() => boolean}
 */
function screenOwner() {
  const gen = _screenGen;
  return () => gen === _screenGen;
}

/**
 * Root a "Vehicles" trail at Home; car trails go under Diagnostics.
 * @param {Crumb[]} items - Crumbs, root first.
 * @returns {Crumb[]}
 */
function homeCrumbs(items) {
  if (!items.length || items[0].label !== 'Vehicles') return items;
  const home = {
    label: 'Home',
    fn: typeof showApps === 'function' ? showApps : undefined,
  };
  const next = items[1];
  if (next && next.label === 'Apps') return [home, ...items.slice(2)];
  const isCar =
    next &&
    (Object.prototype.hasOwnProperty.call(CHASSIS_TAG, next.label) ||
      /^[A-Z]{1,2}\d{2,3}$/.test(next.label));
  if (!next || isCar)
    return [home, { ...items[0], label: 'Diagnostics' }, ...items.slice(1)];
  return [home, ...items.slice(1)];
}

/**
 * Draw the breadcrumb strip and mirror the screen into the URL.
 * @param {Crumb[]} items - Crumbs, root first.
 * @returns {void}
 */
function setCrumbs(items) {
  _screenGen += 1;
  // Clear the body classes screens set for themselves.
  document.body.classList.remove('wds-nofkeys');
  document.body.classList.remove('apps-section');
  document.body.classList.remove(
    'scn-page',
    'scn-program-page',
    't32p-page',
    'program-look-page'
  );
  document.body.classList.remove(
    'fb-screen-on',
    'fb-classic-on',
    'fb-skin-tabs-on',
    'fb-skin-rail-on'
  );
  if (typeof paintLayoutToggle === 'function') paintLayoutToggle();
  items = homeCrumbs(items);
  crumbs = items;
  crumbsEl.innerHTML = '';
  items.forEach((c, i) => {
    if (i) {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '/';
      crumbsEl.appendChild(sep);
    }
    const el = document.createElement('span');
    el.className = 'crumb' + (i === items.length - 1 ? ' active' : '');
    el.textContent = c.label;
    if (c.fn) el.onclick = c.fn;
    crumbsEl.appendChild(el);
  });
  if (typeof routeSyncFromScreen === 'function')
    routeSyncFromScreen(lastScreen);
}

/** Widest a tooltip may grow, in CSS pixels. */
const TIP_MAX_WIDTH = 320;
/** Rough width of one tooltip character. */
const TIP_CHAR_WIDTH = 6.2;
/** Nearer the top than this, a tooltip is drawn below its element. */
const TIP_FLIP_BELOW_Y = 92;
/** Margin a tooltip keeps from the viewport edges. */
const TIP_EDGE_MARGIN = 8;

/**
 * Turn `title=` into an instant tooltip.
 * @param {ParentNode} root
 * @returns {void}
 */
function tipify(root) {
  root.querySelectorAll('[title]:not([data-tip])').forEach((el) => {
    const text = el.getAttribute('title');
    if (!text) return;
    el.dataset.tip = text;
    el.addEventListener(
      'pointerenter',
      () => {
        const r = el.getBoundingClientRect();
        const half = Math.min(text.length * TIP_CHAR_WIDTH, TIP_MAX_WIDTH) / 2;
        el.classList.toggle(
          'tip-left',
          r.left + r.width / 2 - half < TIP_EDGE_MARGIN
        );
        el.classList.toggle(
          'tip-right',
          r.left + r.width / 2 + half > window.innerWidth - TIP_EDGE_MARGIN
        );
        el.classList.toggle('tip-below', r.top < TIP_FLIP_BELOW_Y);
      },
      { once: false }
    );
  });
}

/**
 * The standard screen heading block.
 * @param {string} eyebrow - Small line above the title.
 * @param {string} [title]
 * @param {string} [subtitle]
 * @returns {string} HTML.
 */
function head(eyebrow, title, subtitle) {
  return `<div class="screen-head">
    <div class="eyebrow">${esc(eyebrow)}</div>
    ${title ? `<h1 class="title">${esc(title)}</h1>` : ''}
    ${subtitle ? `<p class="subtitle">${esc(subtitle)}</p>` : ''}
  </div>`;
}

/**
 * Stagger the entrance animation of a container's children.
 * @param {Element} container
 * @param {number} [step=35] - Delay between siblings, in ms.
 * @returns {void}
 */
function stagger(container, step = 35) {
  const kids = [...container.children];
  kids.forEach((c, i) => {
    c.style.animationDelay = `${i * step}ms`;
  });
  // Drop the animation afterwards so a frozen one cannot leave tiles transparent.
  const settle = kids.length * step + STAGGER_RISE_MS + STAGGER_GRACE_MS;
  setTimeout(() => {
    if (container.isConnected) container.classList.remove('stagger');
  }, settle);
}

/** Length of the rise animation in styles.css. */
const STAGGER_RISE_MS = 500;

/** Slack before the animation is dropped. */
const STAGGER_GRACE_MS = 250;

/**
 * Shimmering placeholder list.
 * @param {number} [rows=6]
 * @param {boolean} [sub=true] - Add a second bar per row.
 * @returns {string} HTML.
 */
function skeletonList(rows = 6, sub = true) {
  const row =
    `<div class="sk-row" aria-hidden="true">` +
    `<div class="sk-bar sk-title"></div>` +
    (sub ? `<div class="sk-bar sk-sub"></div>` : '') +
    `</div>`;
  return (
    `<div class="skeleton sk-list" role="status" aria-label="Loading">` +
    row.repeat(rows) +
    `</div>`
  );
}

// For the ES-module screens.
globalThis.esc = esc;
globalThis.dispChassis = dispChassis;
globalThis.inpaMode = inpaMode;
globalThis.inpaTheme = inpaTheme;
