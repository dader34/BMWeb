/**
 * @file ISTA shell data, no DOM: tabs, routes, favourites, banner line.
 *
 * Tab labels are BMW's exact strings, inconsistencies included; do not tidy them.
 */

/* exported istaBodyLabel istaBuildDate ISTA_TABS istaRouteParse istaRouteBuild istaFavourites
   istaFavouriteToggle istaIsFavourite istaCarBits istaTab istaSub
   istaSubsOf istaFirstSub istaSub3 istaSubs3Of istaFirstSub3 istaLeaf
   ISTA_BOTTOM istaBottomFor */

/** Settings key for the pinned sub-tabs, newest first. */
const ISTA_FAVS_KEY = 'bmweb.ista.favourites';

const ISTA_FAVS_CAP = 24;

/** Default tab, sub-tab and level-3: Operations / New / VIN. */
const ISTA_HOME_TAB = 'operations';

const ISTA_HOME_SUB = 'new';

const ISTA_HOME_SUB3 = 'vin';

/**
 * A level-3 tab under a sub-tab.
 * @typedef {object} IstaSub3
 * @property {string} id - fourth route part
 * @property {string} label
 * @property {string} [desc] - home card line
 * @property {string} [open] - app screen function to call
 * @property {string} [page] - a page this shell draws
 * @property {string} [why] - greyed, with this reason
 * @property {boolean} [needsCar] - the opener takes the car's id
 * @property {boolean} [dev] - dev hosts only
 */

/**
 * A sub-tab in a tab's strip.
 * @typedef {object} IstaSub
 * @property {string} id - third route part
 * @property {string} label
 * @property {string} [desc] - home card line
 * @property {string} [open] - app screen function to call
 * @property {string} [page] - a page this shell draws
 * @property {IstaSub3[]} [subs3] - level-3 strip
 * @property {string} [why] - greyed, with this reason
 * @property {boolean} [needsCar] - the opener takes the car's id
 * @property {boolean} [dev] - dev hosts only
 */

/**
 * A tab: a group of sub-tabs.
 * @typedef {object} IstaTab
 * @property {string} id - second route part
 * @property {string} label
 * @property {string} [desc] - home card line
 * @property {IstaSub[]} subs - in strip order
 */

/**
 * The shell's tabs, in bar order. Programming is deliberately not offered.
 * @type {IstaTab[]}
 */
const ISTA_TABS = [
  {
    // The only tab open with no operation started.
    entry: true,
    id: 'operations',
    label: 'Operations',
    desc: 'Open a vehicle: by VIN, off the cable, or by model code',
    subs: [
      {
        id: 'new',
        label: 'New',
        desc: 'Start work on a vehicle',
        subs3: [
          {
            id: 'vin',
            label: 'VIN',
            desc: 'Type a VIN, or pick a car the Garage already holds',
            page: 'vin',
          },
          {
            id: 'readout',
            label: 'Read Out Vehicle Data',
            desc: 'Ask the car on the cable what it is',
            page: 'readout',
          },
          {
            id: 'basic-features',
            label: 'Basic Features',
            desc: 'Pick what the car IS, and open the vehicle those choices describe',
            page: 'basic',
          },
        ],
      },
      {
        id: 'finished',
        label: 'Finished',
        desc: 'Every operation finished on this machine, newest first',
        page: 'finished',
      },
      {
        id: 'active',
        label: 'Active',
        desc: 'The vehicle this session is open on',
        page: 'active',
      },
    ],
  },
  {
    id: 'information',
    label: 'Vehicle information',
    desc: 'What the car is, what it was built with, and what has been read off it',
    subs: [
      {
        id: 'details',
        label: 'Vehicle details',
        desc: 'VIN, chassis, model, engine, body and build date',
        page: 'details',
        needsCar: true,
      },
      {
        id: 'equipment',
        label: 'Vehicle equipment',
        desc: 'Every SA option the build record carries, with its name',
        page: 'equipment',
        needsCar: true,
      },
      // No Repair history tab: it is BMW's online service.
      {
        id: 'tree',
        label: 'Control unit tree',
        desc: 'Every module the chassis can carry, drawn on its bus',
        page: 'tree',
        needsCar: true,
      },
      {
        id: 'unit-list',
        label: 'Control unit list',
        desc: 'Every module the chassis carries, with what the newest test found',
        page: 'unit-list',
        needsCar: true,
      },
    ],
  },
  {
    id: 'management',
    label: 'Vehicle management',
    desc: 'Repair documents, fault memory, service functions and the write paths',
    subs: [
      {
        id: 'repair',
        label: 'Repair/maintenance',
        desc: 'Repair instructions, tightening torques and technical data',
        subs3: [
          {
            id: 'product-structure',
            label: 'Product Structure',
            desc: 'Browse the repair documents by assembly group',
            page: 'repair',
          },
          {
            id: 'text-search',
            label: 'Text Search',
            desc: 'Find a repair document by what it is called',
            page: 'repair',
          },
        ],
      },
      {
        id: 'troubleshooting',
        label: 'Troubleshooting',
        desc: 'Fault memory, fault patterns and the structures that index them',
        subs3: [
          {
            id: 'fault-memory',
            label: 'Fault memory',
            desc: 'Every fault the newest vehicle test found, whichever module it came from',
            page: 'fault-memory',
            needsCar: true,
          },
          {
            id: 'fault-pattern',
            label: 'Fault pattern',
            desc: "BMW's symptom catalogue, and the documents each symptom points at",
            page: 'diag',
            needsCar: true,
          },
          {
            id: 'function-structure',
            label: 'Function Structure',
            desc: "BMW's function net: what the car does, and the documents behind it",
            page: 'diag',
            needsCar: true,
          },
          {
            id: 'component-structure',
            label: 'Component Structure',
            desc: "BMW's component tree: what the car is made of, and its documents",
            page: 'diag',
            needsCar: true,
          },
          {
            id: 'text-search',
            label: 'Text Search',
            desc: 'Find a diagnosis document by its title or where it sits',
            page: 'diag-search',
            needsCar: true,
          },
          {
            id: 'sae-input',
            label: 'SAE fault code input',
            desc: 'Look a fault code up by its SAE number, or the other way round',
            page: 'sae',
          },
        ],
      },
      {
        id: 'service-functions',
        label: 'Service functions',
        desc: 'Calibrations, adaptation resets and service routines',
        subs3: [
          {
            id: 'service-functions',
            label: 'Service Functions',
            desc: 'Calibrations, adaptation resets and service routines, by module',
            page: 'service-tree',
            needsCar: true,
          },
        ],
      },
      {
        id: 'software-update',
        label: 'Software update',
        desc: 'Programming: deliberately not offered',
        subs3: [
          {
            id: 'comfort',
            label: 'Comfort',
            why: 'programming is deliberately not offered: flashing a module can brick it',
          },
          {
            id: 'advanced',
            label: 'Advanced',
            why: 'programming is deliberately not offered: flashing a module can brick it',
          },
          {
            id: 'additional',
            label: 'Additional software',
            why: 'programming is deliberately not offered: flashing a module can brick it',
          },
        ],
      },
      {
        id: 'unit-replacement',
        label: 'Control Unit Replacement',
        desc: 'What a swapped module needs before and after the exchange',
        subs3: [
          {
            id: 'before',
            label: 'Before Replacement',
            why: 'the replacement workflow needs programming, which is deliberately not offered',
          },
          {
            id: 'after',
            label: 'After Replacement',
            why: 'the replacement workflow needs programming, which is deliberately not offered',
          },
        ],
      },
    ],
  },
  {
    id: 'service-plan',
    label: 'Service plan',
    desc: 'The documents a stored fault points at, and the plans built from them',
    subs: [
      {
        id: 'hit-list',
        label: 'Hit list',
        desc: 'The documents each stored fault points at',
        page: 'plan',
        needsCar: true,
      },
      {
        id: 'test-plan',
        label: 'Test plan',
        desc: 'What this session added from the fault patterns',
        page: 'plan',
      },
    ],
  },
  // No Favourites tab; the store below serves the home page.
  {
    id: 'workshop',
    label: 'Workshop/\nOperating fluids',
    desc: 'Technical data, tightening torques, operating fluids and special tools',
    subs: [
      {
        id: 'techdata',
        label: 'Workshop/Operating fluids',
        desc: 'Browse the reference documents by category, filtered to this car',
        subs3: [
          // The first three browse different trees (info-tree.js).
          {
            id: 'equipment',
            label: 'Workshop Equipment',
            desc: 'Workshop equipment documents, by category',
            page: 'infotree',
            tree: 'sws',
            types: 'workshop',
            needsCar: true,
          },
          {
            id: 'fluids',
            label: 'Operating Fluids',
            desc: 'Operating fluids and special tools, by assembly group',
            page: 'infotree',
            tree: 'product',
            types: 'workshop',
            needsCar: true,
          },
          {
            id: 'mobile',
            label: 'Mobile Service',
            desc: 'Mobile service documents',
            page: 'infotree',
            tree: 'mob',
            types: 'mobile',
            needsCar: true,
          },
          {
            id: 'text-search',
            label: 'Text Search',
            desc: 'Find a reference document by its title',
            page: 'techdata',
            needsCar: true,
          },
        ],
      },
    ],
  },
];

/**
 * The bottom button bar per page, left to right. `off` greys a button; `nav`
 * places the arrow pair, and what follows goes right. screen.js binds `id`.
 * @type {Object<string, Array<object>>}
 */
const ISTA_BOTTOM = {
  vin: [
    { id: 'keyboard', label: 'Keyboard', off: true },
    { spacer: true },
    { id: 'open-operation', label: 'Open operation' },
  ],
  // Open operation enables once the choices narrow to one vehicle.
  basic: [
    { id: 'keyboard', label: 'Keyboard', off: true },
    { spacer: true },
    { id: 'open-operation', label: 'Open operation' },
  ],
  readout: [
    { id: 'cancel', label: 'Cancel' },
    { spacer: true },
    { id: 'ident-only', label: 'Identification without vehicle test' },
    { id: 'ident-full', label: 'Complete identification' },
  ],
  details: [
    { spacer: true },
    { id: 'measures-plan', label: 'Display measures plan', off: true },
    { id: 'service-history', label: 'Write service history', off: true },
    { id: 'vehicle-test', label: 'Start vehicle test' },
    { id: 'info-search', label: 'Information search' },
  ],
  equipment: [
    { spacer: true },
    { id: 'measures-plan', label: 'Display measures plan', off: true },
    { id: 'service-history', label: 'Write service history', off: true },
    { id: 'show-test', label: 'Show vehicle test' },
    { id: 'info-search', label: 'Information search' },
  ],
  'fault-memory': [
    { id: 'show-code', label: 'Show fault code', off: true },
    { id: 'delete-faults', label: 'Delete fault\nmemory' },
    { id: 'filter-faults', label: 'Filter fault memory' },
    { id: 'delete-filter', label: 'Delete filter', off: true },
    { id: 'show-all', label: 'Show completely' },
    { spacer: true },
    { id: 'calc-plan', label: 'Calculate test plan', off: true },
  ],
  // two-pane browsers step through hits
  'service-functions': [
    { id: 'filters', label: 'Filters' },
    { nav: true },
    { id: 'add-plan', label: 'Add to test plan', off: true },
    { id: 'display', label: 'Display' },
  ],
  'product-structure': [
    { id: 'filters', label: 'Filters' },
    { nav: true },
    { id: 'display', label: 'Display' },
  ],
  'diag-search': [
    { id: 'keyboard', label: 'Keyboard', off: true },
    { id: 'filter', label: 'Filter', off: true },
    { spacer: true },
    { id: 'search', label: 'Start search' },
  ],
  'fault-pattern': [
    { spacer: true },
    { id: 'add-pattern', label: 'Add fault pattern', off: true },
    { id: 'show-pattern', label: 'Show fault pattern', off: true },
    { id: 'calc-plan', label: 'Calculate test plan', off: true },
  ],
  'hit-list': [
    { id: 'back', label: 'Back' },
    { id: 'filters', label: 'Filters' },
    { id: 'symptoms', label: 'Show symptoms', off: true },
    { nav: true },
    { id: 'std-filter', label: 'Set standard filter', off: true },
    { id: 'display', label: 'Display' },
  ],
  // a running test module
  abl: [
    { id: 'back', label: 'Back' },
    { id: 'devices', label: 'Measuring devices', off: true },
    { id: 'keyboard', label: 'Keyboard', off: true },
    { spacer: true },
    { id: 'full', label: 'Full Screen' },
    { id: 'continue', label: 'Continue' },
  ],
  // a component document opened from a schematic
  'abl-doc': [
    { id: 'documents', label: 'Documents', off: true },
    { spacer: true },
    { id: 'zoom-in', label: 'Zoom in' },
    { id: 'zoom-out', label: 'Zoom out' },
    { id: 'full', label: 'Full Screen' },
    { id: 'close', label: 'Close' },
  ],
  techdata: [
    { id: 'filters', label: 'Filters' },
    { nav: true },
    { id: 'display', label: 'Display' },
  ],
  finished: [
    { spacer: true },
    { id: 'open-operation', label: 'Open operation' },
  ],
  history: [{ spacer: true }, { id: 'display', label: 'Display' }],
  // a stored scan report
  report: [{ spacer: true }, { id: 'close', label: 'Close' }],
  'unit-list': [
    { id: 'vehicle-test', label: 'Start vehicle test' },
    { id: 'ecu-functions', label: 'Call up ECU\nfunctions' },
    { spacer: true },
    { id: 'display-faults', label: 'Display fault\nmemory' },
  ],
  // During a vehicle test: keep the rest greyed while the script owns the cable.
  'unit-list-busy': [
    { id: 'cancel', label: 'Cancel vehicle test' },
    { id: 'ecu-functions', label: 'Call up ECU\nfunctions', off: true },
    { spacer: true },
    { id: 'display-faults', label: 'Display fault\nmemory', off: true },
  ],
  sae: [
    { id: 'show-code', label: 'Show fault code' },
    { id: 'keyboard', label: 'Keyboard', off: true },
    { id: 'delete-pcode', label: 'Delete P-code', off: true },
  ],
  none: [],
};

/**
 * The bottom bar a page offers.
 * @param {string} id - leaf id or page name
 * @returns {Array<object>} possibly empty
 */
function istaBottomFor(id) {
  return ISTA_BOTTOM[id] || ISTA_BOTTOM.none;
}

/**
 * A tab by id.
 * @param {string} id
 * @returns {IstaTab|null}
 */
function istaTab(id) {
  return ISTA_TABS.find((t) => t.id === id) || null;
}

/**
 * Whether dev-only sub-tabs show here: the same gate as Coding.
 * @returns {boolean}
 */
function istaDevHost() {
  return typeof codingReady === 'function' ? codingReady() : true;
}

/**
 * Whether a sub-tab exists on this host (hidden ones still route).
 * @param {IstaSub|IstaSub3} s
 * @returns {boolean}
 */
function istaSubShown(s) {
  return !s.dev || istaDevHost();
}

/**
 * Whether a sub-tab joins the strip. Keep apart from istaSubShown so hidden
 * pages still route.
 * @param {IstaSub|IstaSub3} s
 * @returns {boolean}
 */
function istaSubInStrip(s) {
  return !s.hidden && istaSubShown(s);
}

/**
 * A sub-tab by tab and sub id.
 * @param {string} tabId
 * @param {string} subId
 * @returns {IstaSub|null}
 */
function istaSub(tabId, subId) {
  const t = istaTab(tabId);
  if (!t) return null;
  const s = (t.subs || []).find((x) => x.id === subId) || null;
  return s && istaSubShown(s) ? s : null;
}

/**
 * A tab's sub-tabs.
 * @param {string} tabId
 * @returns {IstaSub[]}
 */
function istaSubsOf(tabId) {
  if (tabId !== 'favourites') {
    const t = istaTab(tabId);
    return t ? (t.subs || []).filter(istaSubInStrip) : [];
  }
  return istaFavourites()
    .map((f) => {
      const s = istaSub(f.tab, f.sub);
      if (!s) return null;
      // keep the owning tab so the pin can route back
      return Object.assign({}, s, { _tab: f.tab, _sub3: f.sub3 || null });
    })
    .filter(Boolean);
}

/**
 * A sub-tab's level-3 strip, possibly empty.
 * @param {string} tabId
 * @param {string} subId
 * @returns {IstaSub3[]}
 */
function istaSubs3Of(tabId, subId) {
  const s = istaSub(tabId, subId);
  return s && s.subs3 ? s.subs3.filter(istaSubInStrip) : [];
}

/**
 * A level-3 tab by tab, sub and sub3 id.
 * @param {string} tabId
 * @param {string} subId
 * @param {string} sub3Id
 * @returns {IstaSub3|null}
 */
function istaSub3(tabId, subId, sub3Id) {
  return istaSubs3Of(tabId, subId).find((x) => x.id === sub3Id) || null;
}

/**
 * The sub-tab a tab opens on: its first, even when greyed.
 * @param {string} tabId
 * @returns {IstaSub|null}
 */
function istaFirstSub(tabId) {
  return istaSubsOf(tabId)[0] || null;
}

/**
 * The level-3 tab a sub-tab opens on: its first, or null.
 * @param {string} tabId
 * @param {string} subId
 * @returns {IstaSub3|null}
 */
function istaFirstSub3(tabId, subId) {
  return istaSubs3Of(tabId, subId)[0] || null;
}

/**
 * The row a route lands on: the level-3 tab if any, else the sub-tab.
 * @param {string} tabId
 * @param {string} subId
 * @param {string|null} [sub3Id]
 * @returns {IstaSub|IstaSub3|null}
 */
function istaLeaf(tabId, subId, sub3Id) {
  const s = istaSub(tabId, subId);
  if (!s) return null;
  if (!s.subs3) return s;
  return (
    (sub3Id && istaSub3(tabId, subId, sub3Id)) || istaFirstSub3(tabId, subId)
  );
}

/**
 * Parse an ISTA route: `#ista[/<tab>[/<sub>[/<sub3>[/<car>[/<view>[/<item>]]]]]]`.
 * @param {string} route - the hash without its '#'
 * @returns {{tab: string, sub: string|null, sub3: string|null,
 *   car: string|null, view: string|null, item: string|null}|null} null when
 *   not an ISTA route.
 */
function istaRouteParse(route) {
  const part = '(?:\\/([A-Za-z0-9_-]+))?';
  const m = new RegExp(`^ista${part}${part}${part}${part}${part}${part}$`).exec(
    String(route || '')
  );
  if (!m) return null;
  // '-' marks a skipped slot.
  const at = (i) => {
    const v = m[i] ? decodeURIComponent(m[i]) : null;
    return v === '-' ? null : v;
  };
  const tab = at(1) || ISTA_HOME_TAB;
  const sub = at(2);
  const third = at(3);
  const rest = { view: at(5), item: at(6) };
  if (m[4]) return Object.assign({ tab, sub, sub3: third, car: at(4) }, rest);
  // Three parts: the third is a sub3 if one has that name, else a car.
  const isSub3 = !!(third && sub && istaSub3(tab, sub, third));
  return Object.assign(
    { tab, sub, sub3: isSub3 ? third : null, car: isSub3 ? null : third },
    rest
  );
}

/**
 * Build an ISTA route, dropping trailing empty slots.
 * @param {string|null} [tab]
 * @param {string|null} [sub]
 * @param {string|null} [sub3]
 * @param {string|null} [car]
 * @param {string|null} [view] - the sub-tab's own page
 * @param {string|null} [item] - what that page has open
 * @returns {string} the route, without its '#'
 */
function istaRouteBuild(tab, sub, sub3, car, view, item) {
  const t = tab ? String(tab) : '';
  if (!t) return 'ista';
  const parts = ['ista', encodeURIComponent(t)];
  if (!sub) return parts.join('/');
  parts.push(encodeURIComponent(String(sub)));
  // Skipped slots become '-'.
  const tail = [sub3 || '', car || '', view || '', item || ''];
  while (tail.length && !tail[tail.length - 1]) tail.pop();
  for (const v of tail) parts.push(v ? encodeURIComponent(String(v)) : '-');
  return parts.join('/');
}

/**
 * Read a Settings value, falling back when its shape is wrong.
 * @param {string} key
 * @param {*} fallback
 * @param {(v: *) => boolean} shapeOk
 * @returns {*}
 */
function istaRead(key, fallback, shapeOk) {
  if (typeof Settings !== 'object' || !Settings || !Settings.get)
    return fallback;
  const v = Settings.get(key, fallback);
  return shapeOk(v) ? v : fallback;
}

/**
 * The pinned sub-tabs that still exist, newest first.
 * @returns {Array<{tab: string, sub: string, sub3?: string}>}
 */
function istaFavourites() {
  const raw = istaRead(ISTA_FAVS_KEY, [], Array.isArray);
  return raw
    .filter((f) => f && typeof f.tab === 'string' && typeof f.sub === 'string')
    .filter((f) => !!istaSub(f.tab, f.sub))
    .filter((f) => !f.sub3 || !!istaSub3(f.tab, f.sub, f.sub3))
    .slice(0, ISTA_FAVS_CAP);
}

/**
 * Is this sub-tab pinned?
 * @param {string} tab
 * @param {string} sub
 * @param {string|null} [sub3]
 * @returns {boolean}
 */
function istaIsFavourite(tab, sub, sub3) {
  return istaFavourites().some(
    (f) => f.tab === tab && f.sub === sub && (f.sub3 || null) === (sub3 || null)
  );
}

/**
 * Pin or unpin a sub-tab.
 * @param {string} tab
 * @param {string} sub
 * @param {string|null} [sub3]
 * @returns {boolean} true when now pinned
 */
function istaFavouriteToggle(tab, sub, sub3) {
  const s3 = sub3 || null;
  const now = istaFavourites();
  const at = now.findIndex(
    (f) => f.tab === tab && f.sub === sub && (f.sub3 || null) === s3
  );
  let next;
  let pinned;
  if (at >= 0) {
    next = now.filter((_, i) => i !== at);
    pinned = false;
  } else {
    const entry = s3 ? { tab, sub, sub3: s3 } : { tab, sub };
    next = [entry, ...now].slice(0, ISTA_FAVS_CAP);
    pinned = true;
  }
  if (typeof Settings === 'object' && Settings && Settings.set)
    Settings.set(ISTA_FAVS_KEY, next);
  return pinned;
}

/** How long a load that gave nothing is kept before it is tried again, in ms. */
const ISTA_MISS_HOLD_MS = 15000;

/**
 * Load a file once per key. A load that gave nothing is not kept for good:
 * it is tried again after a while.
 * @param {Map<string, {missed: number, got: Promise<*>}>} cache
 * @param {string} key
 * @param {() => Promise<*>|*} load - gives null, or throws, when there is nothing
 * @returns {Promise<*>} null when there is nothing
 */
function istaLoadKept(cache, key, load) {
  const kept = cache.get(key);
  if (kept && (!kept.missed || Date.now() - kept.missed < ISTA_MISS_HOLD_MS))
    return kept.got;
  const rec = { missed: 0, got: null };
  rec.got = Promise.resolve()
    .then(load)
    .then(
      (v) => (v == null ? null : v),
      () => null
    )
    .then((v) => {
      if (v === null) rec.missed = Date.now();
      return v;
    });
  cache.set(key, rec);
  return rec.got;
}

/**
 * A body code as the parts catalogue names it; the code itself when unknown.
 * @param {string|null|undefined} code
 * @returns {string}
 */
function istaBodyLabel(code) {
  const parts = globalThis.etk;
  if (!code) return '';
  return parts && typeof parts.bodyLabel === 'function'
    ? parts.bodyLabel(code)
    : String(code);
}

/**
 * A build date (YYYYMM, YYYYMMDD or a year alone) as "MM/YYYY" or the year.
 * @param {string|number|null|undefined} prod
 * @returns {string}
 */
function istaBuildDate(prod) {
  const d = String(prod || '');
  if (!/^\d{4}/.test(d)) return '';
  if (!/^\d{6}/.test(d)) return d.slice(0, 4);
  const parts = globalThis.etk;
  return parts && typeof parts.etkYearMonth === 'function'
    ? parts.etkYearMonth(d)
    : `${d.slice(4, 6)}/${d.slice(0, 4)}`;
}

/**
 * The banner's one-line car description, without the chassis.
 * @param {object|null} car - a GarageCar
 * @returns {string} empty when nothing is known
 */
function istaCarBits(car) {
  if (!car) return '';
  const date = istaBuildDate(car.prod);
  const body = istaBodyLabel(car.body);
  return [car.model, body, car.motor, date].filter(Boolean).join(' · ');
}

if (typeof window !== 'undefined') {
  window.ISTA_TABS = ISTA_TABS;
  window.istaRouteParse = istaRouteParse;
  window.istaRouteBuild = istaRouteBuild;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    istaLoadKept,
    ISTA_TABS,
    ISTA_HOME_TAB,
    ISTA_HOME_SUB,
    ISTA_HOME_SUB3,
    ISTA_FAVS_KEY,
    ISTA_FAVS_CAP,
    ISTA_BOTTOM,
    istaBottomFor,
    istaTab,
    istaSub,
    istaSub3,
    istaSubsOf,
    istaSubs3Of,
    istaFirstSub,
    istaFirstSub3,
    istaLeaf,
    istaRouteParse,
    istaRouteBuild,
    istaFavourites,
    istaIsFavourite,
    istaFavouriteToggle,
    istaCarBits,
  };
}
