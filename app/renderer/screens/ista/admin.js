/**
 * @file The Administration dialog, drawn from ISTA's layout with unused
 * controls removed: page language, workshop country, breakdown preselection,
 * and versions. Nothing is written until OK.
 *
 * Left out: brand, printing type, news range, order data deletion, dealer
 * numbers, licence, dealer data update, initial operation settings,
 * vehicle interface and data protection.
 */

/* exported istaAdminOpen ISTA_ADMIN_KEEP istaAdminPrune istaAdminLanguage
   ISTA_ADMIN_LANG_KEY ISTA_ADMIN_BREAKDOWN_KEY */

/** Settings key: the workshop pages' language, such as en-GB. */
const ISTA_ADMIN_LANG_KEY = 'bmweb.ista.lang';
/** Settings key: Workshop | Breakdown, or unset for neither. */
const ISTA_ADMIN_BREAKDOWN_KEY = 'bmweb.ista.breakdownPre';

/** The parts of ISTA's dialog kept. */
const ISTA_ADMIN_KEEP = {
  tabs: ['admClient', 'admDealer', 'admVersion'],
  radios: ['Settings.AppLanguage', 'Settings.BreakdownPreSelection'],
  labels: ['#SelectLanguage', '#BreakdownPreSelection'],
  texts: ['#Address:'],
  values: ['OutletCountry'],
};

/** Workshop countries offered. */
const ISTA_ADMIN_COUNTRIES = [
  ['', 'Browser region'],
  ['US', 'US'],
  ['CA', 'CA'],
  ['GB', 'GB'],
  ['DE', 'DE'],
  ['AU', 'AU'],
  ['JP', 'JP'],
];

/**
 * Prune ISTA's dialog to what ISTA_ADMIN_KEEP names.
 * @param {object} node - a node of the compiled layout
 * @returns {object|null} the kept copy, or null when nothing stays
 */
function istaAdminPrune(node) {
  const K = ISTA_ADMIN_KEEP;
  const t = node.t;
  if (t === 'TabItem' && !K.tabs.includes(node.n)) return null;
  if (t === 'RadioButton') {
    if (!node.checked || !K.radios.includes(node.checked.bind)) return null;
    const find = (n) =>
      n.t === 'TextBlock' && n.text
        ? n
        : (n.kids || []).map(find).find(Boolean) || null;
    const caption = (node.kids || []).map(find).find(Boolean);
    return {
      ...node,
      kids: [],
      text: node.text || (caption && caption.text) || { lit: '' },
      en: undefined,
      vis: undefined,
    };
  }
  if (t === 'Label')
    return node.text && K.labels.includes(node.text.loc) ? node : null;
  if (t === 'TextBlock') {
    const x = node.text || {};
    if (x.loc && K.texts.includes(x.loc)) return node;
    if (x.bind && K.values.includes(x.bind)) return { ...node, n: x.bind };
    return null;
  }
  if (node.columns && node.columns.length) return node;
  if (
    /^(Button|CheckBox|TextBox|PasswordBox|ComboBox|GroupBox|Image|DialogHeader)$/.test(
      t
    )
  )
    return null;
  const kids = (node.kids || []).map(istaAdminPrune).filter(Boolean);
  if (!kids.length) return null;
  // Only the country left: put caption and value on one row.
  if (node.t === 'Grid' && node.rows && kids.every((k) => k.t === 'TextBlock'))
    return {
      ...node,
      rows: ['Auto'],
      cols: kids.map((k, i) => (i < kids.length - 1 ? 'Auto' : '*')),
      a: { ...(node.a || {}), margin: '6,10,0,14' },
      kids: kids.map((k, i) => ({
        ...k,
        a: { ...(k.a || {}), row: '0', col: String(i), margin: '0,0,12,0' },
      })),
    };
  return { ...node, kids };
}

/**
 * The workshop pages' language as the dialog names it, such as en_GB.
 * @returns {string}
 */
function istaAdminLanguage() {
  const culture =
    typeof istaXamlCulture === 'function' ? istaXamlCulture() : 'en-GB';
  return String(culture).replace('-', '_');
}

/**
 * The Version tab's rows.
 * @returns {Array<object>}
 */
function istaAdminVersions() {
  const app =
    typeof remoteVersion === 'function'
      ? remoteVersion()
      : (typeof window !== 'undefined' && window.BMWEB_VERSION) || '';
  const rows = [
    { Package: 'BMWeb', SubSystem: 'Application', VersionNumber: app || '-' },
    {
      Package: 'ISTA',
      SubSystem: 'Layouts and data',
      VersionNumber: '4.15.16',
    },
  ];
  for (const r of rows) {
    r.Date = '';
    r.Size = '';
  }
  return rows;
}

/**
 * Open the Administration dialog.
 * @param {() => void} [onApply] - called after OK
 * @returns {Promise<void>}
 */
async function istaAdminOpen(onApply) {
  if (typeof openModal !== 'function') return;
  const [tpl, strings, fallback] = await Promise.all([
    istaXamlLoad('AdministrationDialog'),
    istaXamlStrings(istaXamlCulture()),
    istaXamlStrings('en-GB'),
  ]);
  const words = strings || fallback || {};
  const root = tpl && tpl.root ? istaAdminPrune(tpl.root) : null;
  const get = (key, def) =>
    typeof Settings === 'object' && Settings ? Settings.get(key, def) : def;
  const state = {
    AppLanguage: istaAdminLanguage(),
    BreakdownPreSelection: get(ISTA_ADMIN_BREAKDOWN_KEY, ''),
    country: get('istaCountry', ''),
  };

  const first = { ...state };

  const title = istaXamlText({ strings: words }, '#Administration');
  const text = (key) => esc(istaXamlText({ strings: words }, key));
  const { overlay, close } = openModal(
    `<div class="modal iradmin ixdialog" role="dialog" aria-modal="true">` +
      `<div class="modal-title iradmin-title">${esc(title)}` +
      `<button type="button" class="iradmin-x" aria-label="Close">` +
      `✕</button></div>` +
      `<div class="ixdialog-host ista-real-body iradmin-host"></div>` +
      `<div class="modal-actions iradmin-actions">` +
      `<button type="button" class="btn iradmin-cancel">` +
      `${text('#Button.Cancel')}</button>` +
      `<button type="button" class="btn iradmin-ok">` +
      `${text('#Button.OK')}</button>` +
      `</div></div>`
  );
  const host = overlay.querySelector('.iradmin-host');
  const ctx = {
    strings: words,
    tabs: {},
    data: {},
    converters: {
      LanguageAvailabilityConverter: () => true,
      BrandAvailabilityConverter: () => false,
    },
    set: (path, checked, n) => {
      if (!checked || !n || !n.checked) return;
      state[path.split('.').pop()] = n.checked.param;
      draw();
    },
    commands: {},
  };

  function draw() {
    ctx.data = {
      Settings: {
        AppLanguage: state.AppLanguage,
        BreakdownPreSelection: state.BreakdownPreSelection,
      },
      OutletCountry: state.country,
      VersionInformation: istaAdminVersions(),
    };
    if (!root) {
      host.innerHTML =
        `<div class="irgrey-w">The Administration layout is not in this ` +
        `build.</div>`;
      return;
    }
    host.replaceChildren(
      ...(root.kids || [root]).map((k) => istaXamlNode(k, ctx.data, ctx))
    );
    // The country is the one editable field.
    const cell = host.querySelector('[data-xname="OutletCountry"]');
    if (cell) {
      const pick = document.createElement('select');
      pick.className = 'iradmin-country';
      for (const [val, label] of ISTA_ADMIN_COUNTRIES) {
        const o = document.createElement('option');
        o.value = val;
        o.textContent = label;
        o.selected = val === state.country;
        pick.appendChild(o);
      }
      pick.onchange = () => {
        state.country = pick.value;
      };
      cell.replaceChildren(pick);
    }
  }
  ctx.redraw = draw;

  overlay.querySelector('.iradmin-x').onclick = () => close();
  overlay.querySelector('.iradmin-cancel').onclick = () => close();
  overlay.querySelector('.iradmin-ok').onclick = () => {
    // Write only what changed.
    if (typeof Settings === 'object' && Settings && Settings.set) {
      if (state.AppLanguage !== first.AppLanguage)
        Settings.set(ISTA_ADMIN_LANG_KEY, state.AppLanguage.replace('_', '-'));
      if (state.BreakdownPreSelection !== first.BreakdownPreSelection)
        Settings.set(ISTA_ADMIN_BREAKDOWN_KEY, state.BreakdownPreSelection);
      if (state.country !== first.country)
        Settings.set('istaCountry', state.country);
    }
    close();
    if (typeof onApply === 'function') onApply();
  };
  draw();
}

if (typeof window !== 'undefined') window.istaAdminOpen = istaAdminOpen;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ISTA_ADMIN_KEEP,
    ISTA_ADMIN_LANG_KEY,
    ISTA_ADMIN_BREAKDOWN_KEY,
    istaAdminPrune,
    istaAdminLanguage,
    istaAdminOpen,
  };
}
