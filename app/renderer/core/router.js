// Hash routing: mirrors show*() calls into location.hash and replays the hash
// into the matching show*() on load and Back/Forward.

/**
 * Exact route to opener; a missing screen ignores its route.
 * @type {Object<string, () => any>}
 */
const APPS_ROUTES = {
  apps: () => (typeof showApps === 'function' ? showApps() : null),
  diagnostics: () => (typeof showChassis === 'function' ? showChassis() : null),
  'apps/diagnostics': () =>
    typeof showLookup === 'function' ? showLookup() : null,
  'apps/wiring': () =>
    typeof wiring !== 'undefined' ? wiring.showWiringChassis() : null,
  'apps/wiring/vin': () =>
    typeof wiring !== 'undefined' ? wiring.showWiringVinDecoder() : null,
  'apps/parts': () => etk.showEtk(),
  'apps/parts/vin': () =>
    typeof showVinDecoder === 'function' ? showVinDecoder() : null,
  // the Workshop page sends here when it was opened without its data folders; Back then skips it
  'apps/workshop': () => {
    history.replaceState(null, '', '#apps');
    // testers only
    if (typeof testerOn !== 'function' || !testerOn()) return showApps();
    return typeof workshopOpen === 'function' ? workshopOpen() : null;
  },
  'apps/tool32': () => (typeof showTool32 === 'function' ? showTool32() : null),
  'apps/tis': () =>
    typeof showTisProgram === 'function' ? showTisProgram() : null,
  'apps/webkfp': () => (typeof showWinKfp === 'function' ? showWinKfp() : null),
  'apps/webkfp/bmweb': () =>
    typeof showWebKfp === 'function' ? showWebKfp() : null,
  scanner: () => (typeof showScanner === 'function' ? showScanner() : null),
  'apps/scanner': () =>
    typeof showScanner === 'function' ? showScanner() : null,
  'apps/coding': () =>
    typeof showNcsExpert === 'function' ? showNcsExpert() : null,
  // the original coding program; no tile opens it yet
  'apps/coding/program': () =>
    typeof showNcsProgram === 'function' ? showNcsProgram() : null,
  'apps/job-search': () =>
    typeof showJobSearch === 'function' ? showJobSearch('') : null,
  'apps/backup': () =>
    typeof showFlashing === 'function' ? showFlashing() : null,
  'apps/flashing': () =>
    typeof showFlashing === 'function' ? showFlashing() : null,
  'apps/tuning': () => (typeof showTuning === 'function' ? showTuning() : null),
  'apps/workspace': () =>
    typeof showWorkspace === 'function' ? showWorkspace() : null,
  'apps/history': () =>
    typeof showFlashing === 'function' ? showFlashing('history') : null,
  'apps/faults': () =>
    typeof showFlashing === 'function' ? showFlashing('faults') : null,
  'apps/flashing-settings': () =>
    typeof showFlashing === 'function' ? showFlashing('settings') : null,
  garage: () => (typeof showGarage === 'function' ? showGarage() : null),
  'apps/logging': () =>
    typeof showLogging === 'function' ? showLogging() : null,
  'apps/script': () =>
    typeof showScriptRunner === 'function' ? showScriptRunner() : null,
  'apps/tree': () => (typeof showEcuTree === 'function' ? showEcuTree() : null),
  'apps/service': () =>
    typeof showService === 'function' ? showService() : null,
  'apps/documents': () =>
    typeof wiring !== 'undefined' ? wiring.showWiringChassis() : null,
  // The app's home as an INPA script.
  inpa: () => (typeof showIpoHome === 'function' ? showIpoHome() : null),
  // DME recovery script.
  recovery: () =>
    typeof showIpoRecovery === 'function' ? showIpoRecovery() : null,
  'recovery/ms450': () =>
    typeof showIpoRecoveryMs450 === 'function' ? showIpoRecoveryMs450() : null,
  // Workshop mode.
  ista: () => (typeof showIsta === 'function' ? showIsta() : null),
};

// Screen function name to route, so clicks update the hash.
/** @type {Object<string, string>} */
const ROUTE_FOR_SCREEN = {
  showApps: 'apps',
  showChassis: 'diagnostics',
  showLookup: 'apps/diagnostics',
  showWiringChassis: 'apps/wiring',
  showEtk: 'apps/parts',
  showVinDecoder: 'apps/parts/vin',
  showTool32: 'apps/tool32',
  showWinKfp: 'apps/webkfp',
  showWebKfp: 'apps/webkfp/bmweb',
  showTool32Program: 'apps/tool32',
  showTisProgram: 'apps/tis',
  showScanner: 'scanner',
  showScannerProgram: 'apps/scanner',
  showNcsProgram: 'apps/coding/program',
  showNcsExpert: 'apps/coding',
  showJobSearch: 'apps/job-search',
  showFlashing: 'apps/flashing',
  showTuning: 'apps/tuning',
  showWorkspace: 'apps/workspace',
  showGarage: 'garage',
  showLogging: 'apps/logging',
  showScriptRunner: 'apps/script',
  showEcuTree: 'apps/tree',
  showService: 'apps/service',
  showIpoHome: 'inpa',
  showIpoRecovery: 'recovery',
  showIpoRecoveryMs450: 'recovery/ms450',
};

/**
 * Resolve a route (the hash without '#') to a screen opener.
 * @param {string} route - e.g. 'apps/parts/E46'.
 * @returns {(() => any)|null} null for an unknown route.
 */
function resolveRoute(route) {
  const exact = APPS_ROUTES[route];
  if (exact) return exact;
  // #ista/<TAB>[/<SUB>[/<SUB3>[/<CAR>]]]: workshop mode on a tab.
  if (/^ista\//.test(route) && typeof istaRouteParse === 'function') {
    const r = istaRouteParse(route);
    if (r && typeof showIsta === 'function')
      return () => showIsta(r.tab, r.sub, r.sub3, r.car);
  }
  // #car/<CHASSIS>[/<SGBD>[/<MENU>[/<SCREEN>]]]: a module, by SGBD and menu name.
  const c = /^car\/([A-Za-z0-9]+)(?:\/([A-Za-z0-9_-]+)(?:\/(.+))?)?$/.exec(
    route
  );
  if (c) {
    const chassis = c[1].toUpperCase();
    const sgbd = c[2] ? decodeURIComponent(c[2]).toLowerCase() : null;
    const tail = c[3] ? c[3].split('/') : [];
    // An empty menu part uses the script's entry menu.
    const menu = tail[0] ? decodeURIComponent(tail[0]) : null;
    const screen = tail[1] ? decodeURIComponent(tail[1]) : null;
    if (sgbd && typeof showEcuDeep === 'function') {
      return () => showEcuDeep(chassis, sgbd, menu, screen);
    }
    // The car's module list, in the user's chosen layout.
    if (typeof backToModules === 'function')
      return () => backToModules(chassis);
    if (typeof showSections === 'function') return () => showSections(chassis);
  }
  // #garage/<CAR>[/<SCAN>]: a saved vehicle or one of its scans; ids kept as is.
  const g = /^garage\/([A-Za-z0-9_-]+)(?:\/([A-Za-z0-9_-]+))?$/.exec(route);
  if (g) {
    const carId = decodeURIComponent(g[1]);
    const scanId = g[2] ? decodeURIComponent(g[2]) : null;
    if (scanId && typeof showGarageScan === 'function')
      return () => showGarageScan(carId, scanId);
    if (typeof showGarageCar === 'function') return () => showGarageCar(carId);
  }
  // #scanner/<CAR>: the Scanner for a saved vehicle.
  const sc = /^scanner\/([A-Za-z0-9_-]+)$/.exec(route);
  if (sc && typeof showScanner === 'function') {
    const carId = decodeURIComponent(sc[1]);
    return () => {
      const car = typeof garageCar === 'function' ? garageCar(carId) : null;
      return showScanner(car ? { car } : undefined);
    };
  }
  // #report/<payload>: a shared scan report (deflated, base64url).
  const rp = /^report\/([A-Za-z0-9_-]+)$/.exec(route);
  if (rp && typeof showGarageSharedReport === 'function') {
    const payload = rp[1];
    return () => showGarageSharedReport(payload);
  }
  // #apps/job-search/<QUERY>: the query is the whole encoded tail.
  const js = /^apps\/job-search\/(.+)$/.exec(route);
  if (js && typeof showJobSearch === 'function') {
    const q = decodeURIComponent(js[1]);
    return () => showJobSearch(q);
  }
  // #apps/service/<CHASSIS>[/<TASK>]: service functions; the task id is kept as is.
  const sv = /^apps\/service\/([A-Za-z0-9]+)(?:\/([A-Za-z0-9_-]+))?$/.exec(
    route
  );
  if (sv && typeof showService === 'function') {
    const chassis = sv[1].toUpperCase();
    const task = sv[2] ? decodeURIComponent(sv[2]) : null;
    return () => showService(chassis, task);
  }
  // #apps/wiring/<CHASSIS>[/<DOC>][/~<VIN>]
  const w =
    /^apps\/wiring\/([A-Za-z0-9]+)(?:\/([A-Za-z0-9_-]+))?(?:\/~([A-Za-z0-9_-]+))?$/.exec(
      route
    );
  if (w && typeof wiring !== 'undefined') {
    const chassis = w[1].toUpperCase();
    const doc = w[2] ? decodeURIComponent(w[2]) : null;
    const vin = routeVinFrom(w[3]);
    return async () => wiring.showWiring(chassis, doc, await routeVinHit(vin));
  }
  // #apps/tree/<CHASSIS>[/<CAR>]: the control unit tree, coloured by the car's last scan.
  const tr = /^apps\/tree\/([A-Za-z0-9]+)(?:\/([A-Za-z0-9_-]+))?$/.exec(route);
  if (tr && typeof showEcuTreeChassis === 'function') {
    const chassis = tr[1].toUpperCase();
    const carId = tr[2] ? decodeURIComponent(tr[2]) : null;
    return () => showEcuTreeChassis(chassis, carId);
  }
  // #apps/logging/<CHASSIS>
  const lg = /^apps\/logging\/([A-Za-z0-9]+)$/.exec(route);
  if (lg && typeof showLoggingChassis === 'function') {
    const chassis = lg[1].toUpperCase();
    return () => showLoggingChassis(chassis);
  }
  // #apps/documents/<CHASSIS>[/<DOCID>]: the wiring screen's documents.
  const dq = /^apps\/documents\/([A-Za-z0-9]+)(?:\/([0-9]+))?$/.exec(route);
  if (dq && typeof wiring !== 'undefined') {
    const chassis = dq[1].toUpperCase();
    const docId = dq[2] ? 'd:' + dq[2] : null;
    return () => wiring.showWiring(chassis, docId, null, 'repair');
  }
  // #apps/parts/<CHASSIS>[/<HG>[/<BTNR>]][/~<VIN>]
  const p =
    /^apps\/parts\/([A-Za-z0-9]+)(?:\/([A-Za-z0-9_-]+)(?:\/([A-Za-z0-9_-]+))?)?(?:\/~([A-Za-z0-9_-]+))?$/.exec(
      route
    );
  if (p && p[1].toLowerCase() !== 'vin') {
    const chassis = p[1].toUpperCase();
    const hg = p[2] ? decodeURIComponent(p[2]) : null;
    const btnr = p[3] ? decodeURIComponent(p[3]) : null;
    const vin = routeVinFrom(p[4]);
    if (hg)
      return async () => {
        const hit = await routeVinHit(vin);
        return etk.showEtkDeep(chassis, hg, btnr, hit ? { hit } : null);
      };
    return async () => {
      const hit = await routeVinHit(vin);
      return etk.showEtkChassis(chassis, hit ? { hit } : null);
    };
  }
  return null;
}

// A filtered view keeps its VIN in a trailing `~<code>` URL segment (an
// encoding, not a secret).

/**
 * The URL segment for a VIN: base64url of the upper-cased VIN, no padding.
 * @param {string|null|undefined} vin - VIN or 7-character production number
 * @returns {string} '' when there is no usable VIN
 */
function routeVinCode(vin) {
  const v = String(vin || '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9]{7,17}$/.test(v)) return '';
  const b64 =
    typeof btoa === 'function'
      ? btoa(v)
      : Buffer.from(v, 'utf8').toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The VIN a URL segment carries, or null.
 * @param {string|null|undefined} code - the segment without the tilde
 * @returns {string|null}
 */
function routeVinFrom(code) {
  if (!code) return null;
  try {
    const b64 = String(code).replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const v = (
      typeof atob === 'function'
        ? atob(pad)
        : Buffer.from(pad, 'base64').toString('utf8')
    ).toUpperCase();
    return /^[A-Z0-9]{7,17}$/.test(v) ? v : null;
  } catch (e) {
    return null;
  }
}

/**
 * Decode a URL VIN into the vehicle a view filters by; null opens it unfiltered.
 * @param {string|null} vin
 * @returns {Promise<object|null>} an EtkVinHit with `vin` set
 */
async function routeVinHit(vin) {
  if (!vin) return null;
  if (typeof etk === 'undefined') return null;
  try {
    const idx = await etk.loadVinIndex();
    const hit = etk.decodeVin(idx, vin);
    if (!hit) return null;
    hit.vin = vin;
    return hit;
  } catch (e) {
    return null;
  }
}

/**
 * A route with the filtered vehicle appended, when there is one.
 * @param {string} route
 * @param {string|null|undefined} vin
 * @returns {string}
 */
function routeWithVin(route, vin) {
  const code = routeVinCode(vin);
  return code ? `${route}/~${code}` : route;
}

// Screens that clear the apps hash when reached.
/** @type {Set<string>} */
const EXIT_APPS_SCREEN = new Set(['showSettings']);

// True while the router itself navigates, so its own hash writes are ignored.
/** @type {boolean} */
let _routing = false;
// The route last opened, so a repeat hashchange does not re-render it.
/** @type {string|null} */
let _openRoute = null;

/**
 * The current hash as a route: no '#', no leading or trailing slash.
 * @returns {string}
 */
function currentRoute() {
  const h = (location.hash || '').replace(/^#\/?/, '').replace(/\/$/, '');
  return h;
}

/**
 * Mirror a rendered screen into the URL hash (called from setCrumbs).
 * @param {Function|null|undefined} fn - The screen function (matched by name).
 * @returns {void}
 */
function routeSyncFromScreen(fn) {
  const name = fn && fn.name;
  // A screen the workshop shell did not open means the user left workshop mode.
  if (
    typeof istaChromeActive === 'function' &&
    istaChromeActive() &&
    !(typeof istaOpening === 'function' && istaOpening())
  ) {
    istaChromeHide();
  }
  if (_routing) return;
  const route = ROUTE_FOR_SCREEN[name];
  if (route === undefined) {
    // Exit screens clear the hash; other unrouted screens leave it.
    if (name === 'showSections') return;
    const here = currentRoute();
    if (
      EXIT_APPS_SCREEN.has(name) &&
      (here.startsWith('apps') ||
        here.startsWith('car') ||
        here.startsWith('garage') ||
        here.startsWith('scanner') ||
        here.startsWith('recovery'))
    ) {
      _routing = true;
      _openRoute = null;
      try {
        history.replaceState(null, '', location.pathname + location.search);
      } finally {
        _routing = false;
      }
    }
    return;
  }
  if (currentRoute() === route) {
    _openRoute = route;
    return;
  } // already there
  _routing = true;
  try {
    const from = currentRoute();
    // The vehicle picker replaces the vehicle's entry rather than stacking.
    if (route === 'diagnostics' && from.startsWith('car')) {
      history.replaceState(null, '', '#diagnostics');
      _openRoute = route;
      return;
    }
    // Seed the hub behind a sub-app so Back reaches it.
    if (route !== 'apps' && !from.startsWith('apps')) {
      location.hash = '#apps';
    }
    location.hash = '#' + route; // pushes a history entry
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/**
 * Push a screen's own route, with the hub seeded behind it.
 * @param {string} route - The route, no '#'.
 * @returns {void}
 */
function routeEnter(route) {
  if (_routing) {
    // Navigating by URL: the entry exists already.
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
    return;
  }
  _routing = true;
  try {
    if (!currentRoute().startsWith('apps'))
      history.pushState(null, '', '#apps');
    history.pushState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/**
 * Open whatever the current hash names, seeding the hub behind an app route.
 * @returns {boolean} false for an empty or unknown hash.
 */
function routeApplyHash() {
  const route = currentRoute();
  const open = resolveRoute(route);
  if (!open) return false;
  _routing = true;
  try {
    // Apps routes only; #car routes keep the vehicle's own Back order. A
    // one-app build has no hub.
    if (
      route !== 'apps' &&
      route.startsWith('apps') &&
      typeof window.BMWEB_START_ROUTE !== 'string'
    ) {
      history.replaceState(null, '', '#apps');
      history.pushState(null, '', '#' + route);
    }
    _openRoute = route;
    open();
  } finally {
    _routing = false;
  }
  return true;
}

/**
 * hashchange/popstate handler: replay the hash, or go home when it was cleared.
 * @returns {void}
 */
function _onLocationChange() {
  if (_routing) return;
  const route = currentRoute();
  if (route === _openRoute) return;
  // Do not leave the screen while a flash runs; put the address back.
  if (typeof navRefuse === 'function' && navRefuse()) {
    _routing = true;
    try {
      history.pushState(
        null,
        '',
        _openRoute ? '#' + _openRoute : location.pathname + location.search
      );
    } finally {
      _routing = false;
    }
    return;
  }
  // The workshop shell is opening a screen itself; replaying would open it twice.
  if (typeof istaOpening === 'function' && istaOpening()) {
    _openRoute = route;
    return;
  }
  const open = resolveRoute(route);
  if (open) {
    _routing = true;
    _openRoute = route;
    try {
      open();
    } finally {
      _routing = false;
    }
  } else if (route === '' && typeof showApps === 'function') {
    _routing = true;
    _openRoute = null;
    try {
      showApps();
    } finally {
      _routing = false;
    }
  }
}

/**
 * Listen for hash and history changes. Called once at boot.
 * @returns {void}
 */
function installRouter() {
  window.addEventListener('hashchange', _onLocationChange);
  window.addEventListener('popstate', _onLocationChange);
}

/**
 * Set the hash to a module link, #car/<CHASSIS>/<SGBD>[/<MENU>[/<SCREEN>]]; replaces.
 * @param {string|null} chassis
 * @param {string|null} sgbd
 * @param {string|null} [menu] - null for the module's root
 * @param {string|null} [screen]
 * @returns {void}
 */
function routeSetCar(chassis, sgbd, menu, screen) {
  if (_routing) return;
  if (!chassis || !sgbd) return;
  const parts = [
    'car',
    String(chassis).toUpperCase(),
    encodeURIComponent(sgbd),
  ];
  if (menu) {
    parts.push(encodeURIComponent(menu));
    if (screen) parts.push(encodeURIComponent(screen));
  }
  const route = parts.join('/');
  if (currentRoute() === route) {
    _openRoute = route;
    return;
  }
  _routing = true;
  try {
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/**
 * Set the hash to a chassis's module list: #car/<CHASSIS>.
 * @param {string|null} chassis
 * @returns {void}
 */
function routeSetCarList(chassis) {
  if (_routing || !chassis) return;
  const route = `car/${String(chassis).toUpperCase()}`;
  if (currentRoute() === route) {
    _openRoute = route;
    return;
  }
  _routing = true;
  try {
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/** The route of each page of the Flashing app. */
const FLASHING_PAGE_ROUTES = {
  flashing: 'apps/flashing',
  tuning: 'apps/tuning',
  logging: 'apps/logging',
  faults: 'apps/faults',
  history: 'apps/history',
  settings: 'apps/flashing-settings',
};

/**
 * Set the hash to the Flashing app page that is showing; replaces.
 * @param {string} page - a FLASHING_PAGE_ROUTES key
 * @returns {void}
 */
function routeSetFlashingPage(page) {
  if (_routing) return;
  const route = FLASHING_PAGE_ROUTES[page] || FLASHING_PAGE_ROUTES.flashing;
  if (currentRoute() === route) {
    _openRoute = route;
    return;
  }
  _routing = true;
  try {
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/**
 * Set the hash to a Job search query as the user types; replaces.
 * @param {string} q - empty for the bare route
 * @returns {void}
 */
function routeSetJobSearch(q) {
  if (_routing) return;
  const query = String(q || '').trim();
  const route = query
    ? `apps/job-search/${encodeURIComponent(query)}`
    : 'apps/job-search';
  if (currentRoute() === route) {
    _openRoute = route;
    return;
  }
  _routing = true;
  try {
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/**
 * Set the hash to a Service functions vehicle; replaces.
 * @param {string|null} chassis - empty for the bare route
 * @returns {void}
 */
function routeSetService(chassis) {
  if (_routing) return;
  const cid = String(chassis || '')
    .trim()
    .toUpperCase();
  const route = cid ? `apps/service/${cid}` : 'apps/service';
  if (currentRoute() === route) {
    _openRoute = route;
    return;
  }
  _routing = true;
  try {
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/**
 * Set the hash to an open wiring diagram; replaces.
 * @param {string|null} chassis
 * @param {string|null} doc - schematic id
 * @param {string|null} [vin]
 * @returns {void}
 */
function routeSetWiringDoc(chassis, doc, vin) {
  if (_routing || !chassis || !doc) return;
  const route = routeWithVin(
    `apps/wiring/${String(chassis).toUpperCase()}/${encodeURIComponent(doc)}`,
    vin
  );
  if (currentRoute() === route) return;
  _routing = true;
  try {
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/**
 * Set the hash to a garage route, #garage/<CAR>[/<SCAN>]; replaces.
 * @param {string} route - without the '#'
 * @returns {void}
 */
function garageRouteSet(route) {
  if (_routing || !route) return;
  if (currentRoute() === route) {
    _openRoute = route;
    return;
  }
  _routing = true;
  try {
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/**
 * Set the hash to an open reference document.
 * @param {string|null} chassis
 * @param {string|null} docId
 * @returns {void}
 */
function routeSetDocsDoc(chassis, docId) {
  if (_routing || !chassis || !docId) return;
  const route = `apps/documents/${String(chassis).toUpperCase()}/${encodeURIComponent(docId)}`;
  if (currentRoute() === route) return;
  _routing = true;
  try {
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/**
 * Set the hash to an open parts diagram.
 * @param {string|null} chassis
 * @param {string|null} hg - main group
 * @param {string|null} btnr - diagram number
 * @param {string|null} [vin]
 * @returns {void}
 */
function routeSetEtkDiagram(chassis, hg, btnr, vin) {
  if (_routing || !chassis || !hg || !btnr) return;
  const route = routeWithVin(
    `apps/parts/${String(chassis).toUpperCase()}/` +
      `${encodeURIComponent(hg)}/${encodeURIComponent(btnr)}`,
    vin
  );
  if (currentRoute() === route) return;
  _routing = true;
  try {
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

/**
 * Set the hash to a parts or wiring view filtered to a VIN; no VIN leaves it.
 * @param {'parts'|'wiring'} section
 * @param {string|null} chassis
 * @param {string|null|undefined} vin
 * @returns {void}
 */
function routeSetFiltered(section, chassis, vin) {
  if (_routing || !chassis) return;
  const code = routeVinCode(vin);
  if (!code) return;
  const route = `apps/${section}/${String(chassis).toUpperCase()}/~${code}`;
  if (currentRoute() === route) return;
  _routing = true;
  try {
    history.replaceState(null, '', '#' + route);
    _openRoute = route;
  } finally {
    _routing = false;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    resolveRoute,
    routeVinCode,
    routeVinFrom,
    routeWithVin,
    routeSetFiltered,
  };
}

if (typeof window !== 'undefined') {
  window.installRouter = installRouter;
  window.routeSetFiltered = routeSetFiltered;
  window.routeVinCode = routeVinCode;
  window.routeApplyHash = routeApplyHash;
  window.routeSyncFromScreen = routeSyncFromScreen;
  window.routeEnter = routeEnter;
  window.routeSetWiringDoc = routeSetWiringDoc;
  window.routeSetDocsDoc = routeSetDocsDoc;
  window.routeSetEtkDiagram = routeSetEtkDiagram;
  window.routeSetCar = routeSetCar;
  window.routeSetCarList = routeSetCarList;
  window.garageRouteSet = garageRouteSet;
  window.routeSetJobSearch = routeSetJobSearch;
  window.routeSetFlashingPage = routeSetFlashingPage;
  window.routeSetService = routeSetService;
}
