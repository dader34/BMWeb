/**
 * @file ISTA pages drawn from ISTA's own layout templates (Fault memory,
 * Test plan, Basic Features and others).
 *
 * - Each function builds one view's data and commands for xaml.js.
 * - Returns false when the template is missing; the shell then draws its own page.
 * - A command not supplied draws its button greyed out.
 */

/* exported istaXamlFaultMemory istaXamlTestPlan istaXamlBasic
   istaXamlCulture istaXamlUnitList istaXamlSae istaXamlActive
   istaXamlHitList istaXamlDetails istaSaeLookup istaXamlVin
   istaXamlReadout istaXamlDiagSearch istaDiagSearchHits
   istaXamlBrowsePanes istaBrowseLeft istaBrowseRight istaBrowseNodes
   istaBrowseShell istaXamlTextSearch istaXamlFinished istaOpFilterDefault
   istaOpFilterIsDefault istaOpFilterHolds */

/** The cultures the tool's string tables ship for. */
const ISTA_XAML_CULTURES = [
  'en-US',
  'en-GB',
  'de-DE',
  'es-ES',
  'fr-FR',
  'it-IT',
  'pl-PL',
  'cs-CZ',
  'pt-PT',
  'tr-TR',
  'sv-SE',
  'nl-NL',
  'id-ID',
  'el-GR',
  'ru-RU',
  'zh-CN',
  'zh-TW',
  'ja-JP',
  'ko-KR',
  'th-TH',
];

/**
 * The string table's culture for the app's language setting.
 * @returns {string} e.g. 'en-GB'
 */
function istaXamlCulture() {
  // The ISTA language setting comes first, then the app's language.
  const own =
    typeof Settings === 'object' && Settings
      ? String(Settings.get('bmweb.ista.lang', '') || '')
      : '';
  if (ISTA_XAML_CULTURES.includes(own)) return own;
  const lang =
    typeof Settings === 'object' && Settings
      ? String(Settings.get('lang', 'en') || 'en')
      : 'en';
  const known = {
    en: 'en-GB',
    de: 'de-DE',
    es: 'es-ES',
    fr: 'fr-FR',
    it: 'it-IT',
    pl: 'pl-PL',
    cs: 'cs-CZ',
    pt: 'pt-PT',
    tr: 'tr-TR',
    sv: 'sv-SE',
    nl: 'nl-NL',
    ru: 'ru-RU',
    ja: 'ja-JP',
    ko: 'ko-KR',
    th: 'th-TH',
    zh: 'zh-CN',
  };
  return known[lang.slice(0, 2).toLowerCase()] || 'en-GB';
}

/**
 * Load a view and its strings, split into the shell's three parts.
 * @param {string} view - the view's class name
 * @param {object} [opts] - passed to istaXamlParts
 * @returns {Promise<{parts: object, strings: object}|null>} null when the
 *   template is missing
 */
async function istaXamlOpen(view, opts) {
  const [tpl, strings, fallback] = await Promise.all([
    istaXamlLoad(view),
    istaXamlStrings(istaXamlCulture()),
    istaXamlStrings('en-GB'),
  ]);
  if (!tpl || !tpl.root) return null;
  return {
    parts: istaXamlParts(tpl, opts),
    strings: strings || fallback || {},
  };
}

/**
 * Paint one view: content into the page, status into the status line,
 * buttons into the bottom bar.
 * @param {HTMLElement|null} host - the page, or null for the chrome alone
 * @param {object} parts - from istaXamlParts
 * @param {object} ctx - the render context
 * @param {{items?: Array<object>}} [extra] - extra status items
 * @returns {void}
 */
function istaXamlPaint(host, parts, ctx, extra) {
  ctx.declared = parts.resources;
  // Null host repaints only the chrome, so a double click is not swallowed.
  if (host) istaXamlRender(host, parts.content, ctx);
  const st = istaXamlStatus(parts.status, ctx);
  istaRealStatus({
    items: [...st.items, ...((extra && extra.items) || [])],
    // a page may hide the legend
    legend: st.legend.length && ctx.legend !== false ? st.legend : null,
  });
  let rows = istaXamlButtons(parts.buttons, ctx);
  // a page may reshape its button row
  if (typeof ctx.buttons === 'function') rows = ctx.buttons(rows);
  istaRealBottom(rows.length ? rows : null);
}

// ---- Troubleshooting / Fault memory -----------------------------------------

/** @type {Map<string, object>} ECU variant -> its fault codes */
const istaFaultCodeTables = new Map();

/**
 * One ECU variant's fault code table, {"<decimal code>": [weighting, relevance]}, or null.
 * @param {string} sgbd - the variant, e.g. ms450ds0
 * @returns {Promise<object|null>}
 */
function istaFaultCodes(sgbd) {
  const key = String(sgbd || '').toLowerCase();
  if (!key) return Promise.resolve(null);
  return istaLoadKept(istaFaultCodeTables, key, () =>
    typeof hfFetchFirst === 'function'
      ? hfFetchFirst(`ista/faultcodes/${key}.json`)
      : null
  );
}

/**
 * A fault's location number, from F_ORT_NR or else the hex code.
 * @param {object} row - a fault row
 * @returns {number|null}
 */
function istaFaultOrt(row) {
  const raw = (row && row.raw) || {};
  const ort = Number(raw.F_ORT_NR);
  if (raw.F_ORT_NR != null && raw.F_ORT_NR !== '' && Number.isFinite(ort))
    return ort;
  const hex = parseInt(String((row && row.code) || ''), 16);
  return Number.isFinite(hex) ? hex : null;
}

/** @type {Map<string, object>} chassis -> its plan links */
const istaTestPlanTables = new Map();

/**
 * A chassis's test plan links (fault -> diagnosis objects -> documents), or null.
 * @param {string} chassis - e.g. 'E46'
 * @returns {Promise<object|null>}
 */
function istaTestPlanData(chassis) {
  const key = String(chassis || '').toUpperCase();
  if (!key) return Promise.resolve(null);
  return istaLoadKept(istaTestPlanTables, key, () =>
    typeof hfFetchFirst === 'function'
      ? hfFetchFirst(`ista/testplan/${key}.json.gz`, { as: 'gzjson' })
      : null
  );
}

/**
 * Build a check of whether a validity rule holds for this car; undecidable rules hold.
 * @param {object|null} car - the picked car
 * @param {string} chassis
 * @returns {Promise<(rule: object|undefined) => boolean>}
 */
async function istaCarRuleCheck(car, chassis) {
  const always = () => true;
  if (!car || typeof techDataRuleApplies !== 'function') return always;
  const keys = await istaProbe(() =>
    typeof techDataCarKeys === 'function' ? techDataCarKeys(car, chassis) : null
  );
  if (!keys || !keys.ids || !keys.ids.size) return always;
  const facts =
    typeof techDataVehicleFacts === 'function'
      ? (await istaProbe(() => techDataVehicleFacts(car, chassis))) || {}
      : {};
  return (rule) => !rule || techDataRuleApplies(rule, keys.ids, facts);
}

/**
 * Open a plan row's document, from the wiring data or the diagnosis documents.
 * @param {string} chassis
 * @param {{id: number, title: string, type: string}} doc
 * @returns {Promise<void>}
 */
async function istaOpenPlanDiag(chassis, doc) {
  if (!doc) return;
  const wiring = () =>
    typeof istaWiringDocHtml === 'function'
      ? istaProbe(() => istaWiringDocHtml(chassis, doc.id))
      : null;
  const html = doc.type === 'SSP' ? await wiring() : null;
  if (!html) {
    // A miss may still be a wiring diagram filed under another type.
    const body = await istaProbe(() => istaDiagBody(chassis, doc));
    const missing = !body || /not in this build/i.test(String(body));
    const other = missing && doc.type !== 'SSP' ? await wiring() : null;
    if (!other) return istaOpenDiagDoc(chassis, doc);
    return istaPlanDocModal(doc, other);
  }
  return istaPlanDocModal(doc, html);
}

/**
 * Show a document body in a dialog.
 * @param {{title: string, type: string}} doc
 * @param {string} html
 * @returns {void}
 */
function istaPlanDocModal(doc, html) {
  if (typeof openModal !== 'function') return;
  const { overlay, close } = openModal(
    `<div class="modal irdoc" role="dialog" aria-modal="true">` +
      `<div class="irdoc-title">${esc(
        `${doc.type || ''} ${doc.title || ''}`.trim()
      )}</div>` +
      `<div class="irdoc-body ista-repair">${html}</div>` +
      `<div class="modal-actions">` +
      `<button type="button" class="btn irdoc-close">Close</button>` +
      `</div></div>`
  );
  overlay.querySelector('.irdoc-close').onclick = () => close();
}

/**
 * The plan rows for a list of faults, one per (diagnosis object, document or
 * test module). Port of ISTA's TestplanCalculator.ProcessDiagObjects.
 * @param {object} data - istaTestPlanData output
 * @param {object[]} faults - fault rows
 * @param {(rule: object|undefined) => boolean} [ok] - the car's validity check
 * @returns {object[]} plan rows, in ISTA's order
 */
function istaPlanExact(data, faults, ok) {
  const holds = ok || (() => true);
  /** @type {Map<string, object>} "object:info" -> its row */
  const by = new Map();
  const objects = (data && data.objects) || {};
  const infos = (data && data.infos) || {};
  const walk = (ids, link, path) => {
    for (const oid of ids || []) {
      const o = objects[String(oid)];
      if (!o || !o.t || !o.i || path.includes(oid)) continue;
      // not valid for this car: skip it and everything under it
      if (!holds(o.r)) continue;
      const own = o.i
        .map((i) => [i, infos[String(i)]])
        .filter(([, x]) => x && holds(x.r));
      if (own.every(([, x]) => x.y !== 'ABL'))
        walk(o.k, null, path.concat([oid]));
      for (const [iid, x] of own) {
        const key = `${oid}:${iid}`;
        if (!by.has(key))
          by.set(key, {
            key,
            // a test module is opened by its identifier, a document by its id
            id: x.y === 'ABL' && x.n ? x.n : `DIAG-${iid}`,
            type: x.y || '-',
            title: x.t || x.n || '',
            component: o.t,
            group: String(oid),
            priority: 0,
            state: 'none',
            fault: link ? link.label : '',
            diag:
              x.y === 'ABL' ? null : { id: Number(iid), title: x.t, type: x.y },
            links: [],
          });
        if (link) by.get(key).links.push(link);
      }
    }
  };
  for (const f of faults || []) {
    const ort = istaFaultOrt(f);
    if (ort == null || !f.sgbd) continue;
    const fkey = `${String(f.sgbd).toLowerCase()}:${ort}`;
    const hit = data.faults[fkey];
    if (!hit || !holds((data.faultRules || {})[fkey])) continue;
    walk(
      hit,
      {
        fault: `${f.sgbd}:${ort}`,
        label: f.code || '',
        weight: f.meta ? f.meta.weight : null,
        present: istaFaultPresent(f),
      },
      []
    );
  }
  return [...by.values()];
}

/**
 * Add the plan rows for the picked symptoms; every object reached gets priority F.
 * @param {object} data - istaTestPlanData output
 * @param {Array<{id: number, label: string}>} patterns - the picked symptoms
 * @param {Map<string, object>} by - "object:info" -> row, added to in place
 * @param {(rule: object|undefined) => boolean} [ok] - the car's validity check
 * @returns {void}
 */
function istaPlanPatternsExact(data, patterns, by, ok) {
  const holds = ok || (() => true);
  const objects = (data && data.objects) || {};
  const infos = (data && data.infos) || {};
  const links = (data && data.symptoms) || {};
  /** @type {Set<string>} the objects a pattern reached */
  const marked = new Set();
  const walk = (ids, label, path) => {
    for (const oid of ids || []) {
      const o = objects[String(oid)];
      if (!o || path.includes(oid) || !holds(o.r)) continue;
      marked.add(String(oid));
      if (!o.t || !o.i) continue;
      for (const iid of o.i) {
        const x = infos[String(iid)];
        if (!x || !holds(x.r)) continue;
        const key = `${oid}:${iid}`;
        if (!by.has(key))
          by.set(key, {
            key,
            id: x.y === 'ABL' && x.n ? x.n : `DIAG-${iid}`,
            type: x.y || '-',
            title: x.t || x.n || '',
            component: o.t,
            group: String(oid),
            priority: 'F',
            state: 'none',
            fault: label,
            diag:
              x.y === 'ABL' ? null : { id: Number(iid), title: x.t, type: x.y },
            links: [],
          });
      }
      walk(o.k, label, path.concat([oid]));
    }
  };
  /** Find a symptom's node in the trees. */
  const find = (nodes, id) => {
    for (const n of nodes || []) {
      if (n.id === id) return n;
      const hit = find(n.kids, id);
      if (hit) return hit;
    }
    return null;
  };
  const collect = (node, id, label) => {
    walk(links[String(id)], label, []);
    for (const k of (node && node.kids) || [])
      if (holds(k.r)) collect(k, k.id, k.label);
  };
  for (const p of patterns || [])
    collect(find(data.trees, p.id), p.id, p.label);
  for (const row of by.values())
    if (marked.has(String(row.group))) row.priority = 'F';
}

/**
 * A fault's relevance and weighting from its variant's fault code table.
 * Null relevance keeps the fault out of the test plan.
 * @param {object} row - a fault row
 * @param {object|null} table - the variant's fault codes
 * @returns {{known: boolean, relevance: boolean|null, weight: number|null}}
 */
function istaFaultMeta(row, table) {
  if (!table) return { known: false, relevance: null, weight: null };
  const code = istaFaultOrt(row);
  const hit = code == null ? null : table[String(code)];
  if (!hit) return { known: true, relevance: null, weight: null };
  return { known: true, relevance: hit[1] !== 0, weight: hit[0] };
}

/**
 * Whether a fault is present now, from its status number or else its status text.
 * @param {object} row - a fault row
 * @returns {boolean}
 */
function istaFaultPresent(row) {
  const raw = (row && row.raw) || {};
  const nr = Number(raw.F_VORHANDEN_NR);
  const ver = Number(raw.F_VERSION);
  const has = (v) => v != null && v !== '';
  if (has(raw.F_VORHANDEN_NR) && has(raw.F_VERSION) && Number.isFinite(nr)) {
    if (ver === 3) return (nr & 1) === 1 && (nr & 0x40) === 0;
    if (ver === 2) return nr === 0x23 || nr === 0x22;
    return false;
  }
  return !!(row && row.present);
}

/**
 * The Existent column for a fault: yes, no or unknown, from the status number.
 * @param {object} row - a fault row
 * @param {object} [strings] - ISTA's string table
 * @returns {string}
 */
function istaFaultExisting(row, strings) {
  const word = (key) => istaXamlText({ strings: strings || {} }, key);
  if (row && row.virtual) return word('#YesSmall');
  const raw = (row && row.raw) || {};
  const has = (v) => v != null && v !== '';
  const nr = Number(raw.F_VORHANDEN_NR);
  if (!has(raw.F_VORHANDEN_NR) || !Number.isFinite(nr))
    return word('#UnknownSmall');
  const ver = Number(raw.F_VERSION);
  const yes = ver === 3 ? [5, 9, 13, 33, 37, 41, 45] : [34, 35];
  const no = ver === 3 ? [4, 8, 12, 32, 36, 40, 44] : [32, 33];
  if (ver !== 2 && ver !== 3) return word('#UnknownSmall');
  if (yes.includes(nr)) return word('#YesSmall');
  if (no.includes(nr)) return word('#NoSmall');
  return word('#UnknownSmall');
}

/**
 * Compare two components for test plan order.
 * @param {object} x - {sure, strong, middle, low, present}
 * @param {object} y
 * @returns {number}
 */
function istaPlanCompare(x, y) {
  for (const k of ['sure', 'strong', 'middle', 'low']) {
    const d = Math.sign((x[k] || 0) - (y[k] || 0));
    if (d) return d;
  }
  if (!!x.present !== !!y.present) return x.present ? 1 : -1;
  return 0;
}

/**
 * Give every plan row its component's priority, as ISTA ranks them.
 * F (fault pattern) and M (manual) rows keep their letter.
 * @param {object[]} rows - plan rows with `links` [{fault, weight, present}]
 * @returns {object[]} the same rows, strongest first
 */
function istaPlanPrioritise(rows) {
  /** @type {Map<string, object>} component -> its counts */
  const by = new Map();
  const bucket = { 100: 'sure', 75: 'strong', 50: 'middle', 25: 'low' };
  for (const r of rows) {
    const key = r.group || r.component || r.title || '-';
    if (!by.has(key))
      by.set(key, {
        sure: 0,
        strong: 0,
        middle: 0,
        low: 0,
        present: false,
        seen: new Set(),
      });
    const c = by.get(key);
    for (const l of r.links || []) {
      if (c.seen.has(l.fault)) continue;
      c.seen.add(l.fault);
      if (l.present) c.present = true;
      if (bucket[l.weight]) c[bucket[l.weight]]++;
    }
  }
  const of = (r) => by.get(r.group || r.component || r.title || '-');
  const fixed = (r) => r.priority === 'F' || r.priority === 'M';
  const out = rows
    .map((r, i) => [r, i])
    .sort((a, b) => istaPlanCompare(of(b[0]), of(a[0])) || a[1] - b[1])
    .map(([r]) => r);
  let num = 3;
  /** @type {Map<object, number|string>} counts -> the priority they got */
  const given = new Map();
  out.forEach((r, i) => {
    if (fixed(r)) return;
    if (i > 0 && istaPlanCompare(of(out[i - 1]), of(r)) !== 0) num++;
    // suspected rows read a tenth lower, except the first
    given.set(of(r), i > 0 && r.state === 'suspected' ? num + 0.1 : num);
  });
  for (const r of out) if (!fixed(r)) r.priority = given.get(of(r));
  return out;
}

/**
 * Whether the fault filter lets a fault through.
 * @param {object} f - {relevance, current, first, cls}
 * @param {object} [filter] - {lower, upper, hidden}
 * @param {object} [opts] - {hideBogus = true, hideUnknown = false}
 * @returns {boolean}
 */
function istaFaultRelevant(f, filter, opts) {
  if (!f) return false;
  const o = opts || {};
  const flt = filter || {};
  if (f.relevance == null) {
    if (o.hideUnknown) return false;
  } else if (f.relevance !== true && o.hideBogus !== false) return false;
  const lower = flt.lower == null ? null : Number(flt.lower);
  const upper = flt.upper == null ? null : Number(flt.upper);
  if (!f.current) {
    if (upper != null || lower != null) return false;
  } else {
    const cur = f.current.km == null ? -1 : Number(f.current.km);
    const first = f.first && f.first.km != null ? Number(f.first.km) : cur;
    if (lower != null && !(lower <= cur) && !(lower <= first)) return false;
    if (upper != null && upper < cur && upper < first) return false;
  }
  return !(flt.hidden && flt.hidden.includes(f.cls));
}

/**
 * Whether a fault filter is the default one: no bounds, no class hidden.
 * @param {object} [f] - {lower, upper, hidden}
 * @returns {boolean}
 */
function istaFaultFilterDefault(f) {
  return (
    !f || (f.lower == null && f.upper == null && !(f.hidden && f.hidden.length))
  );
}

/**
 * How far one press of a cursor arrow moves it; quick repeat presses grow the step.
 * @param {number} increment - -1 or 1
 * @param {number} max - km left in that direction
 * @param {object} run - {time, count, button}, kept between presses
 * @param {string} button
 * @param {number} now - ms
 * @returns {number} the signed step in km
 */
function istaFaultCursorStep(increment, max, run, button, now) {
  if (button === run.button && now - run.time < 300) run.count++;
  else run.count = 0;
  run.button = button;
  run.time = now;
  let step = increment;
  if (run.count > 15) step *= Math.trunc(max / 10);
  else if (run.count > 10) step *= Math.trunc(max / 100);
  else if (run.count > 3) step *= Math.trunc(max / 1000);
  if (step === 0) step = increment;
  if (Math.abs(step) > Math.abs(max)) step = Math.sign(increment) * max;
  return step;
}

/**
 * The fault filter dialog: a mileage axis with two cursors and a fault class
 * tab. Nothing changes until Accept.
 * @param {object} o
 * @param {Array<{code: string, km: number|null, cls: string}>} o.faults
 * @param {object} o.filter - {lower, upper, hidden}
 * @param {object} o.strings - the string table
 * @param {(filter: object) => void} o.commit - Accept
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlFaultFilter(o) {
  const tpl = await istaXamlLoad('InteractionFaultFilterSettingsView');
  if (!tpl || typeof openModal !== 'function') return false;
  const kms = o.faults.map((f) => f.km).filter((k) => k != null && k >= 0);
  const span = kms.length ? Math.max(...kms) - Math.min(...kms) : 0;
  const pad = Math.max(1000, Math.ceil(span * 0.1));
  const min = kms.length ? Math.max(0, Math.min(...kms) - pad) : 0;
  const max = kms.length ? Math.max(...kms) + pad : 1000;
  const g = {
    min,
    max,
    scale: 1,
    on: o.filter.lower != null || o.filter.upper != null,
    left: o.filter.lower == null ? min : Number(o.filter.lower),
    right: o.filter.upper == null ? max : Number(o.filter.upper),
  };
  const classes = [...new Set(o.faults.map((f) => f.cls).filter(Boolean))]
    .sort()
    .map((name) => ({
      Name: name,
      IsChecked: !(o.filter.hidden || []).includes(name),
    }));
  const run = { time: 0, count: 0, button: '' };

  const title = istaXamlText({ strings: o.strings }, '#FilterFaultCode');
  const { overlay, close } = openModal(
    `<div class="modal ixdialog" role="dialog" aria-modal="true">` +
      `<div class="modal-title">${esc(title)}</div>` +
      `<div class="ixdialog-host ista-real-body"></div></div>`
  );
  const host = overlay.querySelector('.ixdialog-host');
  const ctx = {
    strings: o.strings,
    tabs: {},
    data: { FaultClassList: classes },
    elements: { faultFilterGraph: {} },
    set: (path, value, n, row) => {
      if (row && path === 'IsChecked') row.IsChecked = value;
    },
    commands: {
      CmdCancel: () => close(),
      CmdCommit: () => {
        o.commit({
          lower: g.on ? g.left : null,
          upper: g.on ? g.right : null,
          hidden: classes.filter((c) => !c.IsChecked).map((c) => c.Name),
        });
        close();
      },
      CmdZoomIn: () => {
        g.scale *= 2;
        draw();
      },
    },
    widgets: {
      coordinateSystem: (el) => {
        el.innerHTML = istaFaultGraphSvg(o.faults, g);
      },
    },
  };
  const move = (button, increment, from, room) => () => {
    const step = istaFaultCursorStep(
      increment,
      Math.max(0, room()),
      run,
      button,
      Date.now()
    );
    if (from) g.left = Math.min(g.right, Math.max(g.min, g.left + step));
    else g.right = Math.max(g.left, Math.min(g.max, g.right + step));
    draw();
  };
  function draw() {
    const e = ctx.elements.faultFilterGraph;
    e.LowerKMBound = g.on ? g.left : '';
    e.UpperKMBound = g.on ? g.right : '';
    e.IsCursorFromDownEnabled = g.on && g.left > g.min;
    e.IsCursorFromUpEnabled = g.on && g.left < g.right;
    e.IsCursorToDownEnabled = g.on && g.right > g.left;
    e.IsCursorToUpEnabled = g.on && g.right < g.max;
    ctx.toggles = {
      btnCursor: {
        on: g.on,
        toggle: () => {
          g.on = !g.on;
          // cursors start at the axis ends
          if (g.on) {
            g.left = g.min;
            g.right = g.max;
          }
          draw();
        },
      },
    };
    ctx.commands.CmdZoomOut =
      g.scale > 1
        ? () => {
            g.scale /= 2;
            draw();
          }
        : null;
    ctx.clicks = {
      cursorFromDown: move('fd', -1, true, () => g.left - g.min),
      cursorFromUp: move('fu', 1, true, () => g.right - g.left),
      cursorToDown: move('td', -1, false, () => g.right - g.left),
      cursorToUp: move('tu', 1, false, () => g.max - g.right),
    };
    host.replaceChildren(
      ...(tpl.root.kids || []).map((k) => istaXamlNode(k, ctx.data, ctx))
    );
  }
  ctx.redraw = draw;
  draw();
  return true;
}

/**
 * The mileage axis as SVG: one row per fault, plus the cursors.
 * @param {Array<{code: string, km: number|null}>} faults
 * @param {object} g - {min, max, scale, on, left, right}
 * @returns {string}
 */
function istaFaultGraphSvg(faults, g) {
  const W = 840;
  const rowH = 22;
  const top = 12;
  const x0 = 70;
  const H = Math.max(160, top + faults.length * rowH + 40);
  const hi = g.min + (g.max - g.min) / g.scale;
  const x = (km) => x0 + ((km - g.min) / (hi - g.min || 1)) * (W - x0 - 20);
  const inView = (km) => km >= g.min && km <= hi;
  let out =
    `<svg class="ixgraph" viewBox="0 0 ${W} ${H}" width="${W}" ` +
    `height="${H}" role="img" aria-label="Faults by mileage">`;
  const base = H - 28;
  out += `<line x1="${x0}" y1="${base}" x2="${W - 20}" y2="${base}" class="ax"/>`;
  for (let i = 0; i <= 4; i++) {
    const km = Math.round(g.min + ((hi - g.min) * i) / 4);
    out +=
      `<line x1="${x(km)}" y1="${base}" x2="${x(km)}" y2="${base + 5}" ` +
      `class="ax"/><text x="${x(km)}" y="${base + 18}" ` +
      `text-anchor="middle">${km}</text>`;
  }
  faults.forEach((f, i) => {
    const y = top + i * rowH + rowH / 2;
    out +=
      `<text x="${x0 - 8}" y="${y + 4}" text-anchor="end">` +
      `${esc(f.code)}</text>` +
      `<line x1="${x0}" y1="${y}" x2="${W - 20}" y2="${y}" class="row"/>`;
    if (f.km != null && f.km >= 0 && inView(f.km))
      out += `<rect x="${x(f.km) - 3}" y="${y - 6}" width="6" height="12" class="mark"/>`;
  });
  if (g.on)
    for (const km of [g.left, g.right])
      if (inView(km))
        out += `<line x1="${x(km)}" y1="${top}" x2="${x(km)}" y2="${base}" class="cursor"/>`;
  return `${out}</svg>`;
}

/**
 * Fault memory: the newest stored scan's faults, through the fault filter.
 * @param {HTMLElement} host
 * @param {object} o - {car, chassis}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlFaultMemory(host, o) {
  const car = o.car;
  let picked = null;
  let expanded = false;
  let cable = false;
  const filter = () => istaState.faultRange || null;

  const api = await istaXamlMount(host, 'FaultMemoryView', async (page) => {
    const scan = istaNewestScan(car);
    const found = istaFaultRows(scan && scan.report);
    const sgbds = [...new Set(found.map((r) => r.sgbd).filter(Boolean))];
    const tables = {};
    await Promise.all(
      sgbds.map(async (sg) => {
        tables[sg] = await istaFaultCodes(sg);
      })
    );
    const all = found.map((r) => {
      const meta = istaFaultMeta(r, tables[r.sgbd] || null);
      const km = r.km === '' || r.km == null ? null : Number(r.km);
      // any stored environment value counts as a current record
      const stored =
        km != null || Object.keys(r.raw || {}).some((k) => /^F_UW/.test(k));
      return {
        DTC: { FortAsHexString: r.code, F_UW_KM: r.km || '' },
        ECU: { TITLE_ECUTREE: r.module, VARIANTE: r.sgbd, BUS: '' },
        FaultLabel: r.desc,
        Existing: istaFaultExisting(r, page.strings),
        FaultClass: '-',
        meta,
        test: {
          relevance: meta.relevance,
          current: stored ? { km: Number.isFinite(km) ? km : null } : null,
          first: null,
          cls: '',
        },
        row: r,
      };
    });
    // A unit that did not answer gets a virtual fault, kept out of the test plan.
    const plan = await istaTestPlanData(o.chassis);
    if (plan && plan.noAnswer) {
      const holds = await istaCarRuleCheck(car, o.chassis);
      for (const quiet of (scan && scan.report && scan.report.silent) || []) {
        const group = String((quiet && quiet.target) || '').toLowerCase();
        for (const v of plan.noAnswer[group] || []) {
          if (!holds(v.r)) continue;
          all.push({
            DTC: { FortAsHexString: v.c, F_UW_KM: '' },
            ECU: { TITLE_ECUTREE: quiet.label || group, VARIANTE: '', BUS: '' },
            FaultLabel: v.t,
            Existing: istaFaultExisting({ virtual: true }, page.strings),
            FaultClass: '-',
            meta: { known: true, relevance: null, weight: null },
            test: {
              relevance: null,
              current: { km: null },
              first: null,
              cls: '',
            },
            row: {
              code: v.c,
              desc: v.t,
              km: '',
              present: true,
              sgbd: '',
              module: quiet.label || group,
              // a stable object, so a pick survives redraws
              raw: v,
              virtual: true,
            },
          });
        }
      }
    }
    const shown = all.filter((x) => istaFaultRelevant(x.test, filter()));
    // keep the pick by its raw row
    picked = picked
      ? shown.find((x) => x.row.raw === picked.row.raw) || null
      : null;
    const open = (it) =>
      istaFaultDialog(it.row, {
        rows: shown.map((x) => x.row),
        index: shown.indexOf(it),
      });
    const modules = ((scan && scan.report && scan.report.modules) || []).filter(
      (m) => m.sgbd
    );
    return {
      data: {
        FaultsCollectionView: shown,
        SelectedItem: picked,
        FaultFilterSettings: { IsDefault: istaFaultFilterDefault(filter()) },
        IsAirActive: false,
        Logic: {
          VecInfo: { PerceivedSymptoms: istaPatterns(car) },
          CurrentOperation: {
            DataContext: { VecInfo: { FaultCodeSum: all.length } },
          },
        },
      },
      resources: { FaultCollectionViewSource: shown },
      converters: { FaultCodeSumStateConverter: (v) => v },
      empty: {
        lvFaultList: !all.length
          ? istaNoFaultsText(scan)
          : istaFaultFilterDefault(filter())
            ? 'None of the stored faults is relevant for a test plan.'
            : 'The filter hides every fault. Press Delete filter to see them.',
      },
      select: (name, row) => {
        picked = row;
        page.chrome();
      },
      toggles: {
        ExpandViewButton: {
          on: expanded,
          toggle: () => {
            expanded = !expanded;
            page.draw();
          },
        },
      },
      commands: {
        // the button needs a pick; a double click brings its own row
        CmdDislpayFaultCode: {
          off: !picked,
          run: (it) => open(it && it.row ? it : picked),
        },
        // Needs the car connected and nothing else running.
        CmdQuickDelete:
          cable && modules.length && !istaTestRun
            ? () => istaQuickDelete(modules, car, o.chassis)
            : null,
        CmdShowFaultFilterSettings: all.length
          ? () =>
              istaXamlFaultFilter({
                faults: all.map((x) => ({
                  code: x.row.code,
                  km: x.test.current ? x.test.current.km : null,
                  cls: x.test.cls,
                })),
                filter: filter() || {},
                strings: page.strings,
                commit: (f) => {
                  istaState.faultRange = istaFaultFilterDefault(f) ? null : f;
                  page.draw();
                },
              })
          : null,
        CmdDefaultFaultFilterSettings: istaFaultFilterDefault(filter())
          ? null
          : () => {
              istaState.faultRange = null;
              page.draw();
            },
        CmdCalculateTestplan:
          shown.length || istaPatterns(car).length
            ? async () => {
                const rows = await istaCalcPlanAll(
                  shown.map((x) => ({ ...x.row, meta: x.meta })),
                  car,
                  o.chassis,
                  istaPatterns(car)
                );
                istaPlanReplace(car, rows);
                if (!rows.length && typeof toast === 'function')
                  toast(
                    'No procedure is linked to these faults in this build.'
                  );
                return istaGo('service-plan', 'test-plan', null);
              }
            : null,
      },
      after: (h) => {
        // expanded view wraps long fault texts
        const table = h.querySelector('.ixtable');
        if (table) table.classList.toggle('ixfull', expanded);
      },
    };
  });
  if (!api) return false;
  // Delete fault memory needs the car connected.
  try {
    const st = await window.api('/api/state');
    cable = !!(st && st.connected);
  } catch (e) {
    /* no engine: the button stays off */
  }
  if (!cable && typeof webBus === 'object' && webBus && webBus.connected)
    cable = true;
  if (cable && host.isConnected) api.chrome();
  return true;
}

/**
 * Clear the fault memory of every module the last test reached that still
 * answers, then test again. Refuses when another car is on the cable.
 * @param {Array<{sgbd: string, label?: string}>} modules
 * @param {object|null} car - the picked GarageCar
 * @param {string} chassis - the chassis id
 * @returns {Promise<void>}
 */
async function istaQuickDelete(modules, car, chassis) {
  const other = await istaOtherCar(car, chassis);
  if (other) {
    const body = `${esc(other)} No fault memory was deleted.`;
    if (typeof messageDialog === 'function')
      await messageDialog({ title: 'Another car is connected', body });
    else if (typeof toast === 'function') toast(body);
    return;
  }
  const ok =
    typeof confirmDialog === 'function'
      ? await confirmDialog({
          title: 'Delete fault memory?',
          body:
            `Erases the fault memory of all ${modules.length} control ` +
            `units the last vehicle test reached, then reads the vehicle ` +
            `again. Anything still present will show again.`,
          confirmLabel: 'Delete',
          danger: true,
        })
      : false;
  if (!ok) return;
  const failed = [];
  for (const m of modules) {
    // Only a unit that answers its fault read now is on this car.
    try {
      if (typeof readFaults === 'function') await readFaults(m.sgbd);
      else
        await window.api(`/api/ecu/${m.sgbd}/run/FS_LESEN`, { method: 'POST' });
    } catch (e) {
      failed.push(`${m.label || m.sgbd} (no answer)`);
      continue;
    }
    try {
      await window.api(`/api/ecu/${m.sgbd}/run/FS_LOESCHEN`, {
        method: 'POST',
      });
    } catch (e) {
      failed.push(m.label || m.sgbd);
    }
  }
  if (failed.length && typeof toast === 'function')
    toast(`Did not clear: ${failed.join(', ')}`);
  return istaOpenVehicleTest();
}

/**
 * The ranked test plan for a list of relevant faults and picked fault patterns.
 * @param {object[]} faults - fault rows, each with its `meta` (istaFaultMeta)
 * @param {object|null} car - the picked car
 * @param {string} chassis
 * @param {object[]} [patterns] - the picked fault patterns (istaPatterns)
 * @returns {Promise<object[]>} plan rows, strongest component first
 */
async function istaCalcPlanAll(faults, car, chassis, patterns) {
  /** @type {Map<string, object>} procedure id -> its plan row */
  const by = new Map();
  // A fault pattern's documents, and those beneath it, at priority F.
  const collect = (node, title) => {
    for (const d of node.docs || []) {
      const id = `DIAG-${d.id}`;
      if (!by.has(id))
        by.set(id, {
          id,
          type: d.type || '-',
          title: d.title || '',
          component: title,
          priority: 'F',
          state: 'none',
          fault: title,
          diag: d,
          links: [],
        });
    }
    for (const k of node.kids || []) collect(k, title);
  };
  // Use the chassis's plan links; fall back to the test module index.
  const data = await istaTestPlanData(chassis);
  if (data && data.faults) {
    const relevant = faults.filter((f) => f.meta && f.meta.relevance === true);
    /** @type {Map<string, object>} "object:info" -> row */
    const rows = new Map();
    const ok = await istaCarRuleCheck(car, chassis);
    for (const row of istaPlanExact(data, relevant, ok)) rows.set(row.key, row);
    if (data.symptoms) istaPlanPatternsExact(data, patterns, rows, ok);
    return istaPlanPrioritise([...rows.values()]);
  }
  for (const p of patterns || []) if (p.node) collect(p.node, p.label);
  for (const f of faults) {
    const meta = f.meta || { known: false, relevance: null, weight: null };
    if (meta.known && meta.relevance !== true) continue;
    // exact match only when the module's code table is known
    const found = await istaCalcPlan(f, car, chassis, { exact: meta.known });
    for (const row of found) {
      if (!by.has(row.id)) by.set(row.id, { ...row, links: [] });
      by.get(row.id).links.push({
        fault: `${f.sgbd}:${f.code}`,
        weight: meta.weight,
        present: istaFaultPresent(f),
      });
    }
  }
  return istaPlanPrioritise([...by.values()]);
}

// ---- Service plan / Test plan -----------------------------------------------

/**
 * Test plan: rows grouped by diagnosis object (component).
 * @param {HTMLElement} host
 * @param {object} o - {car, chassis}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlTestPlan(host, o) {
  const view = await istaXamlOpen('TestPlanView');
  if (!view || !host.isConnected) return !!view;
  const car = o.car;
  let picked = null;
  let collapsed = false;

  const draw = async (chromeOnly) => {
    const groups = await istaPlanGroups('test-plan', car);
    if (!host.isConnected) return;
    // F (fault pattern) and M (manual) come before every number
    const rank = (p) => (p === 'F' ? -2 : p === 'M' ? -1 : Number(p) || 0);
    const sorted = [...groups].sort(
      (a, b) =>
        (rank(a.priority) - rank(b.priority)) * (istaState.planDesc ? -1 : 1)
    );
    const items = [];
    for (const g of sorted)
      for (const r of g.rows || [])
        items.push({
          InfoObjectSource: {
            XepInfoObject: { InfoType: r.type || '-' },
            Title: r.title || '',
            State: r.state || 'none',
            Note: '',
          },
          DiagParent: {
            Id: g.title,
            Title: g.title,
            MainPriority: { Prio: r.priority == null ? '' : r.priority },
            GroupPrio: g.priority == null ? '' : g.priority,
          },
          row: r,
        });
    // keep the pick by id and title
    picked = picked
      ? items.find(
          (x) => x.row.id === picked.row.id && x.row.title === picked.row.title
        ) || null
      : null;
    const open = (it) =>
      it.row.diag
        ? istaOpenPlanDiag(o.chassis, it.row.diag)
        : istaOpenPlanRow(it.row, car, o.chassis, () => draw());

    const ctx = {
      strings: view.strings,
      data: {
        SelectedTestPlanEntry: picked,
        PruefplanFilterSettings: { IsDefault: true },
        IsAirActive: false,
        Logic: { VecInfo: { Testplan: { Item: items } } },
      },
      resources: { TestPlanCollectionViewSource: items },
      converters: { NoteVisibilityConverter: (v) => !!(v && v.Note) },
      empty: {
        testPlanDataGrid:
          'Nothing has been calculated into the test plan for this vehicle ' +
          'yet. Pick a fault on Fault memory and press Calculate test plan.',
      },
      groups: {
        testPlanDataGrid: (it) => ({
          key: it.DiagParent.Id,
          cells: [it.DiagParent.Title, it.DiagParent.GroupPrio],
        }),
      },
      cells: {
        testPlanDataGrid: {
          columnStatus: (it) => istaPlanStateCell(it.InfoObjectSource.State),
          columnType: (it) => esc(it.InfoObjectSource.XepInfoObject.InfoType),
        },
      },
      // only Priority sorts
      sort: {
        testPlanDataGrid: {
          cols: ['columnPriority'],
          run: () => {
            istaState.planDesc = !istaState.planDesc;
            draw();
          },
        },
      },
      select: (name, it) => {
        picked = it;
        draw(true);
      },
      commands: {
        CommandNavBackToGuidedTroubleShootingPage: () =>
          istaGo('management', 'troubleshooting', 'fault-memory'),
        CommandCollapseExpand: items.length
          ? () => {
              collapsed = !collapsed;
              draw();
            }
          : null,
        CommandDisplay: picked ? () => open(picked) : null,
      },
    };
    istaXamlPaint(chromeOnly === true ? null : host, view.parts, ctx);
    if (chromeOnly === true) return;
    const table = host.querySelector('.ixtable');
    if (table) {
      table.classList.add('irplan');
      table.classList.toggle('ixcollapsed', collapsed);
      // double click displays the row
      table.querySelectorAll('tbody tr[data-i]').forEach((tr) => {
        tr.ondblclick = () => open(items[Number(tr.dataset.i)]);
      });
    }
  };
  await draw();
  return true;
}

// ---- Operations / New / Basic Features --------------------------------------

/**
 * Basic Features: pick feature values until one vehicle is left, then Accept opens it.
 * @param {HTMLElement} host
 * @param {object} [o] - {model} a prebuilt model, for tests
 * @returns {Promise<boolean>} false when the template or the tree is missing
 */
async function istaXamlBasic(host, o) {
  const [view, model] = await Promise.all([
    istaXamlOpen('BasicFeaturesView'),
    o && o.model !== undefined ? o.model : istaBasicLoad().catch(() => null),
  ]);
  if (!view || !model || !model.roots.length) return false;
  if (!host.isConnected) return true;
  /** @type {Object<string, string>} root id -> chosen value */
  const picked = {};
  /** @type {string[]} root ids, in the order they were chosen */
  const order = [];
  let active = model.roots[0].id;

  const draw = () => {
    const features = model.roots.map((r) => ({
      id: r.id,
      Title: r.label,
      Value: picked[r.id] || '',
    }));
    const current = features.find((f) => f.id === active) || features[0];
    const values = istaBasicValues(model, picked, current.id);
    const hits = istaBasicHits(model, picked);
    const one = hits.length === 1 ? istaBasicRow(model, hits[0]) : null;

    const ctx = {
      strings: view.strings,
      data: {
        BasicFeatureItems: features,
        SelectedBasicFeature: current,
        BasicFeatureValues: values,
        SelectedBasicFeatureValue: picked[current.id] || null,
        IsWorking: false,
      },
      select: (name, row) => {
        if (name === 'BasicFeatureItems') active = row.id;
        else if (picked[current.id] === row) {
          // picking the chosen value again clears it
          delete picked[current.id];
          order.splice(order.indexOf(current.id), 1);
        } else {
          if (!(current.id in picked)) order.push(current.id);
          picked[current.id] = row;
        }
        draw();
      },
      commands: {
        CommandUndoAllBasicFeature: order.length
          ? () => {
              for (const id of order.splice(0)) delete picked[id];
              draw();
            }
          : null,
        CommandUndoBasicFeature: order.length
          ? () => {
              delete picked[order.pop()];
              draw();
            }
          : null,
        CommandAcceptBasicFeatures: one ? () => istaOpenBasic(one) : null,
      },
    };
    istaXamlPaint(host, view.parts, ctx, {
      items: [{ k: 'Hits:', v: `${hits.length} / ${hits.length}` }],
    });
    const root = host.querySelector('.ixaml');
    if (root) root.classList.add('ixbasic');
  };
  host._istaBasic = () => ({ picked, hits: istaBasicHits(model, picked) });
  draw();
  return true;
}

// ---- mount ----

/**
 * Mount a view on a page; `draw` redraws it all, `chrome` only the status and
 * bottom bars. Focus and scroll survive a redraw.
 * @param {HTMLElement} host - the page
 * @param {string} name - the view's class name
 * @param {(api: object) => object|Promise<object>} build - the view model
 * @param {object} [opts] - passed to istaXamlParts
 * @returns {Promise<object|null>} {draw, chrome}, or null when the template
 *   is missing
 */
async function istaXamlMount(host, name, build, opts) {
  const view = await istaXamlOpen(name, opts);
  if (!view) return null;
  const api = {
    strings: view.strings,
    draw: async (chromeOnly) => {
      const ctx = await build(api);
      if (!host.isConnected || !ctx) return;
      ctx.strings = view.strings;
      const active =
        typeof document !== 'undefined' ? document.activeElement : null;
      // text boxes and panes are matched by position
      const boxes = () => [...host.querySelectorAll('input, textarea')];
      const typing =
        !chromeOnly && active && host.contains(active)
          ? { at: boxes().indexOf(active), caret: active.selectionStart }
          : null;
      const panes = () => [
        ...host.querySelectorAll('.ixtree, .ixscroll, .ixaml, .ixtable'),
      ];
      const scrolled = chromeOnly ? [] : panes().map((p) => p.scrollTop);
      istaXamlPaint(
        chromeOnly === true ? null : host,
        view.parts,
        ctx,
        ctx.extra
      );
      if (chromeOnly !== true && ctx.after) ctx.after(host);
      if (scrolled.some(Boolean))
        panes().forEach((p, i) => {
          if (scrolled[i]) p.scrollTop = scrolled[i];
        });
      if (typing && typing.at >= 0) {
        const again = boxes()[typing.at];
        if (again) {
          again.focus();
          if (typing.caret != null && again.setSelectionRange)
            again.setSelectionRange(typing.caret, typing.caret);
        }
      }
      if (ctx.chrome) ctx.chrome();
    },
    chrome: () => api.draw(true),
  };
  await api.draw();
  return api;
}

// ---- Vehicle information / Control unit list --------------------------------

/**
 * Control unit list: one row per slot (istaLoadSlots).
 * @param {HTMLElement} host
 * @param {object} o - {car, chassis}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlUnitList(host, o) {
  const slots = await istaLoadSlots(o.chassis, o.car);
  if (!host.isConnected) return true;
  let picked = null;
  let sort = null;
  const rank = { faults: 0, ok: 1, silent: 2, unread: 3 };
  const keys = {
    '#Status': (x) => rank[x.slot.state] ?? 9,
    '#Abbreviation': (x) => String(x.TITLE_ECUTREE).toLowerCase(),
    '#ControlUnitName': (x) => String(x.XepEcuClique.Title).toLowerCase(),
  };
  const api = await istaXamlMount(host, 'EcuListView', () => {
    const rows = istaUnitListOrder(slots).map((slot) => ({
      TITLE_ECUTREE: slot.abbr,
      XepEcuClique: { Title: slot.name },
      slot,
    }));
    if (sort) {
      const key = keys[sort.col];
      rows.sort((a, b) => {
        const x = key(a);
        const y = key(b);
        return (x < y ? -1 : x > y ? 1 : 0) * (sort.desc ? -1 : 1);
      });
    }
    const faults = slots.reduce((a, x) => a + x.faults, 0);
    const read = slots.some((x) => x.state !== 'unread');
    const sel = picked ? rows.find((r) => r.slot === picked) || null : null;
    return {
      data: {
        DefaultEcuStateBarVisibility: true,
        IstaEcuStateBarVisibility: false,
        TeleServiceEcuStateBarVisibility: false,
        Logic: {
          IndustrialCustomer: { UsesFaultMemory: true },
          VecInfo: { ECU: rows, SelectedECU: sel, FaultCodeSum: faults },
        },
      },
      resources: { EcuCollectionViewSource: rows },
      converters: {
        FaultCodeSumStateConverter: (v) => (read ? String(v) : 'Unknown'),
      },
      empty: {
        EcuCollectionViewSource: 'No module list ships for this chassis.',
      },
      cells: {
        EcuCollectionViewSource: {
          '#Status': (r) =>
            `<span class="irstate"><i class="${
              ISTA_STATE_CLASS[r.slot.state] || 'dim'
            }"></i></span>`,
        },
      },
      sort: {
        EcuCollectionViewSource: (col) => {
          sort = { col, desc: !!(sort && sort.col === col && !sort.desc) };
          api.draw();
        },
      },
      select: (name, r) => {
        picked = r.slot;
        api.chrome();
      },
      commands: {
        CommandStartVehicleTest: istaTestRun
          ? null
          : () => istaOpenVehicleTest(),
        CommandECUFunctions:
          picked && !istaTestRun
            ? () => istaOpenEcuWindow(picked, null, o.chassis)
            : null,
        CommandNav32: istaTestRun
          ? null
          : () => istaGo('management', 'troubleshooting', 'fault-memory'),
      },
      extra: {
        items: istaTestRun
          ? [{ k: 'Vehicle test:', v: istaTestPhase() }]
          : istaTestError
            ? [{ k: 'Vehicle test:', v: istaTestError }]
            : [],
      },
      // only Stop while the vehicle test runs
      chrome: () => {
        if (istaTestRun)
          istaBottomBar('unit-list-busy', { cancel: () => istaTestCancel() });
      },
    };
  });
  return !!api;
}

// ---- Troubleshooting / SAE fault code input ---------------------------------

/**
 * Look up an SAE code and/or BMW fault code, the car's own modules first.
 * @param {string} pcode - typed SAE code
 * @param {string} bmw - typed BMW fault code
 * @param {string[]} sgbds - the car's modules
 * @returns {Array<{PKode: string, DTC: object, FaultLabel: string, sgbd: string}>}
 */
function istaSaeLookup(pcode, bmw, sgbds) {
  const textFor = (code) => {
    if (typeof faultName !== 'function') return { text: '', sgbd: '' };
    for (const sgbd of sgbds || []) {
      const own =
        typeof scopedFaultDb === 'function' ? scopedFaultDb(sgbd) : null;
      if (own && own[code]) {
        const t = faultName('', code, sgbd);
        if (t) return { text: t, sgbd };
      }
    }
    return { text: faultName('', code, '') || '', sgbd: '' };
  };
  const p = String(pcode || '')
    .trim()
    .toUpperCase();
  const b = String(bmw || '')
    .trim()
    .toUpperCase();
  const found = [];
  const row = (sae, code, t) => ({
    PKode: sae,
    DTC: { FortAsHexString: code },
    // name the module: codes differ between ECUs
    FaultLabel: (t.text || '-') + (t.sgbd ? ` (${t.sgbd})` : ''),
    desc: t.text,
    sgbd: t.sgbd,
  });
  if (p && typeof hexForPcode === 'function') {
    const hex = hexForPcode(p);
    if (hex) found.push(row(p, hex, textFor(hex)));
  }
  if (b) {
    const ps = typeof pcodesForHex === 'function' ? pcodesForHex(b) || [] : [];
    const t = textFor(b);
    if (ps.length) for (const one of ps) found.push(row(one, b, t));
    else found.push(row('-', b, t));
  }
  return found;
}

/**
 * SAE fault code input.
 * @param {HTMLElement} host
 * @param {object} o - {car, chassis}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlSae(host, o) {
  const slots = await istaLoadSlots(o.chassis, o.car);
  if (!host.isConnected) return true;
  const sgbds = slots.map((x) => x.sgbd).filter(Boolean);
  const state = { PCode: '', FaultCode: '' };
  let picked = null;
  const api = await istaXamlMount(host, 'PCodeView', () => {
    const rows = istaSaeLookup(state.PCode, state.FaultCode, sgbds);
    const sel =
      (picked &&
        rows.find(
          (r) =>
            r.PKode === picked.PKode &&
            r.DTC.FortAsHexString === picked.DTC.FortAsHexString
        )) ||
      null;
    const show = sel || rows[0] || null;
    return {
      data: {
        PCode: state.PCode,
        FaultCode: state.FaultCode,
        SelectedItem: sel,
        Logic: {
          VecInfo: { PerceivedSymptoms: [] },
          CurrentOperation: { DataContext: { VecInfo: { PKodeList: rows } } },
        },
      },
      resources: { FaultCollectionViewSource: rows },
      set: (path, value) => {
        state[path] = value;
        api.draw();
      },
      select: (name, r) => {
        picked = r;
        api.chrome();
      },
      commands: {
        CmdShowPCode: show
          ? () =>
              istaFaultDialog({
                code: show.DTC.FortAsHexString,
                desc: show.desc,
                module: '',
                sgbd: show.sgbd,
                raw: {},
              })
          : null,
        CmdDeletePCode:
          state.PCode || state.FaultCode
            ? () => {
                state.PCode = '';
                state.FaultCode = '';
                picked = null;
                api.draw();
              }
            : null,
      },
    };
  });
  // redraw once the P-code table and fault texts load
  if (api)
    Promise.all([
      typeof loadPcodes === 'function' ? loadPcodes() : null,
      typeof loadFaultDb === 'function' ? loadFaultDb() : null,
    ])
      .then(() => api.draw())
      .catch(() => {
        /* both optional */
      });
  return !!api;
}

// ---- Operations / Active ----------------------------------------------------

/**
 * Operations / Active: the one open vehicle, if any.
 * @param {HTMLElement} host
 * @param {object} o - {car, chassis}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlActive(host, o) {
  let picked = null;
  const api = await istaXamlMount(host, 'OperationActiveListView', () => {
    const car = o.car;
    let port = '';
    if (typeof webBus === 'object' && webBus && webBus.connected)
      port = typeof webBus.portLabel === 'function' ? webBus.portLabel() : '';
    const rows = car
      ? [
          {
            Number: 1,
            DataContext: {
              VecInfo: { VIN17: car.vin || '', VCI: { DevId: port } },
            },
            car,
          },
        ]
      : [];
    if (picked && !rows.includes(picked)) picked = rows[0] || null;
    const one = picked || (rows.length === 1 ? rows[0] : null);
    return {
      data: { Logic: { IstaOperationController: { Operations: rows } } },
      resources: { OperationsCollectionViewSource: rows },
      empty: {
        operationsListView:
          'No vehicle is open. Start one on Operations / New.',
      },
      cells: {
        operationsListView: {
          '#Color': () => `<i class="ixdot ixdot-op"></i>`,
          '#BasicFeatures': (r) =>
            esc(
              typeof garageCarLabel === 'function'
                ? garageCarLabel(r.car)
                : r.car.label || ''
            ),
        },
      },
      select: (name, r) => {
        picked = r;
        api.chrome();
      },
      commands: {
        CommandAcceptIstaOperation: one
          ? () => istaGo('information', 'details', null)
          : null,
        CommandCloseIstaOperation: one
          ? () => {
              istaSetCar(null);
              return istaGo('operations', 'new', 'vin');
            }
          : null,
      },
    };
  });
  return !!api;
}

// ---- Operations / Finished ----------------------------------------------------

/** Settings key for the operation filter {vin, start, end}. */
const ISTA_OP_FILTER_KEY = 'bmweb.ista.operationFilter';

/**
 * A day as yyyy-mm-dd, local time.
 * @param {Date} d
 * @returns {string}
 */
function istaOpDay(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * The default operation filter: no VIN, the last three days.
 * @param {Date} [now]
 * @returns {{vin: string, start: string, end: string}}
 */
function istaOpFilterDefault(now) {
  const today = now || new Date();
  const from = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  from.setDate(from.getDate() - 3);
  return { vin: '', start: istaOpDay(from), end: istaOpDay(today) };
}

/**
 * Whether a filter equals today's default.
 * @param {{vin: string, start: string, end: string}} f
 * @param {Date} [now]
 * @returns {boolean}
 */
function istaOpFilterIsDefault(f, now) {
  const d = istaOpFilterDefault(now);
  return !f.vin && f.start === d.start && f.end === d.end;
}

/**
 * Whether an operation falls within the filter's dates and VIN (any case).
 * @param {{vin: string, start: string, end: string}} f
 * @param {{start: Date, end: Date, vin: string}} op
 * @returns {boolean}
 */
function istaOpFilterHolds(f, op) {
  const day = (s) => {
    const [y, m, d] = String(s).split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  };
  const until = day(f.end);
  until.setDate(until.getDate() + 1);
  if (!(op.start >= day(f.start) && op.end <= until)) return false;
  if (!f.vin) return true;
  return String(op.vin || '')
    .toUpperCase()
    .includes(String(f.vin).toUpperCase());
}

/**
 * The operation filter dialog: VIN, start date, end date.
 * @param {object} o - {filter, strings, commit(filter)}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlOpFilter(o) {
  const tpl = await istaXamlLoad('InteractionOperationFilterSettingsView');
  if (!tpl || typeof openModal !== 'function') return false;
  const f = { ...o.filter };
  const title = istaXamlText({ strings: o.strings }, '#FilterOperationList');
  const { overlay, close } = openModal(
    `<div class="modal ixdialog ixopfilter" role="dialog" aria-modal="true">` +
      `<div class="modal-title">${esc(title)}</div>` +
      `<div class="ixdialog-host ista-real-body"></div></div>`
  );
  const host = overlay.querySelector('.ixdialog-host');
  const ctx = {
    strings: o.strings,
    data: { Vin: f.vin },
    set: (path, value) => {
      if (path === 'Vin') f.vin = String(value || '').trim();
    },
    commands: {
      CmdCancel: () => close(),
      CmdCommit: () => {
        o.commit(f);
        close();
      },
    },
  };
  host.replaceChildren(
    ...(tpl.root.kids || []).map((k) => istaXamlNode(k, ctx.data, ctx))
  );
  // drop the on-screen keyboard button
  const kb = host.querySelector('[data-xname="btnKB"]');
  if (kb) kb.remove();
  // unbound date pickers: start, then end
  [...host.querySelectorAll('[data-xstyle="DatePickerStyle"]')].forEach(
    (cell, i) => {
      const key = i === 0 ? 'start' : 'end';
      const pick = document.createElement('input');
      pick.type = 'date';
      pick.className = 'ixinput ixdate';
      pick.value = f[key];
      pick.onchange = () => {
        if (pick.value) f[key] = pick.value;
      };
      cell.replaceWith(pick);
    }
  );
  return true;
}

/**
 * Operations / Finished: every scan the Garage kept, through the saved filter.
 * The Transfer column is not drawn: nothing is sent to BMW.
 * @param {HTMLElement} host
 * @param {object} o - {car}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlFinished(host, o) {
  let picked = null;
  const read = () => {
    const saved =
      typeof Settings === 'object' && Settings
        ? Settings.get(ISTA_OP_FILTER_KEY, null)
        : null;
    return saved && saved.start && saved.end
      ? { vin: saved.vin || '', start: saved.start, end: saved.end }
      : istaOpFilterDefault();
  };
  let filter = read();
  const save = (f) => {
    filter = f;
    // The default is relative to today, so it is not stored as dates.
    if (typeof Settings === 'object' && Settings && Settings.set)
      Settings.set(ISTA_OP_FILTER_KEY, istaOpFilterIsDefault(f) ? null : f);
  };
  const api = await istaXamlMount(host, 'OperationFinishedListView', () => {
    const cars = typeof garageCars === 'function' ? garageCars() : [];
    const all = [];
    for (const car of cars)
      for (const scan of typeof garageScans === 'function'
        ? garageScans(car.id)
        : []) {
        const at = new Date(scan.at);
        if (Number.isNaN(at.getTime())) continue;
        all.push({
          LabelShortDescription:
            typeof garageCarLabel === 'function'
              ? garageCarLabel(car)
              : car.label || '',
          // short VIN
          DisplayVIN17: String(car.vin || '').slice(-7),
          StartDate: at,
          VehicleCommunication: scan.port || scan.interface || '',
          key: `${car.id}:${scan.id}`,
          car,
          scan,
        });
      }
    const rows = all
      .filter((r) =>
        istaOpFilterHolds(filter, {
          start: r.StartDate,
          end: r.StartDate,
          vin: r.car.vin,
        })
      )
      .sort((a, b) => b.StartDate - a.StartDate);
    picked = picked ? rows.find((r) => r.key === picked.key) || null : null;
    const isDefault = istaOpFilterIsDefault(filter);
    return {
      data: {
        SelectedItem: picked,
        SelectedMetaData: picked,
        OperationFilter: { IsDefault: isDefault },
        IsRefreshButtonVisible: false,
        IsRefreshButtonAllVisible: false,
      },
      rows: { TreeList: rows },
      hideColumns: { TreeList: ['TransferState'] },
      legend: false,
      empty: {
        TreeList: all.length
          ? 'No finished operation matches the operations filter.'
          : 'No operation has been finished on this machine yet.',
      },
      converters: {
        DateConverter: (v) =>
          v instanceof Date ? v.toLocaleString() : v == null ? '' : String(v),
      },
      cells: {
        TreeList: { Grundmerkmale: (r) => esc(r.LabelShortDescription) },
      },
      select: (name, r) => {
        picked = r;
        api.chrome();
      },
      commands: {
        CommandShowOperationFilterSettings: () =>
          istaXamlOpFilter({
            filter,
            strings: api.strings,
            commit: (f) => {
              save(f);
              api.draw();
            },
          }),
        CommandDefaultOperationFilterSettings: isDefault
          ? null
          : () => {
              save(istaOpFilterDefault());
              api.draw();
            },
        CommandDisplayOperation: picked
          ? () => istaOpenStoredScan(picked.scan)
          : null,
        CommandAcceptOperation: picked
          ? () => istaOpenOperation(picked.car, picked.car.vin)
          : null,
      },
      buttons: (list) => list.filter((b) => b.id !== 'btnTransferState'),
    };
  });
  return !!api;
}

// ---- Service plan / Hit list ------------------------------------------------

/**
 * Hit list: the documents each stored fault points at, grouped by fault.
 * @param {HTMLElement} host
 * @param {object} o - {car, chassis}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlHitList(host, o) {
  const api = await istaXamlHitView(host, {
    load: async () => {
      const groups = await istaPlanGroups('hit-list', o.car);
      const items = [];
      for (const g of groups)
        for (const r of g.rows || [])
          items.push({
            XepInfoObject: { InfoType: r.type || '-', AwNummer: '' },
            Title: r.title || '',
            State: r.state || 'none',
            group: g.title,
            key: r._doc,
            row: r,
          });
      return items;
    },
    grouped: true,
    empty:
      'No stored fault on this vehicle points at a document in this build.',
    back: () => showIsta('information', 'details', null),
    open: (it) => istaOpenPlanDoc(it.row),
  });
  return !!api;
}

/**
 * The hit list view over any list of documents.
 * @param {HTMLElement} host
 * @param {object} o
 * @param {() => Promise<object[]>|object[]} o.load - rows, each with a stable `key`
 * @param {boolean} [o.grouped] - rows carry a `group` heading
 * @param {string} o.empty - empty-list text
 * @param {() => void} o.back - the Back button
 * @param {(item: object) => void} o.open - Display and double click
 * @returns {Promise<object|null>} the mounted page, or null with no template
 */
async function istaXamlHitView(host, o) {
  let picked = null;
  let expanded = false;
  const api = await istaXamlMount(host, 'HitListView', async () => {
    const items = [...(await o.load())];
    items.SourceCollection = items;
    picked = picked ? items.find((x) => x.key === picked.key) || null : null;
    return {
      data: {
        CollectionViewSource: { View: items },
        IsDocumentExportAllowed: false,
        IsAirActive: false,
        LogicData: {
          CurrentSearchResult: { InfoObjectFilter: { IsDefault: true } },
        },
      },
      empty: { hitListViewDataGrid: o.empty },
      groups: o.grouped
        ? {
            hitListViewDataGrid: (it) => ({
              key: it.group,
              cells: [it.group],
            }),
          }
        : null,
      cells: {
        hitListViewDataGrid: {
          columnType: (it) => esc(it.XepInfoObject.InfoType),
          '#Status': (it) => istaPlanStateCell(it.State),
        },
      },
      select: (name, it) => {
        picked = it;
        api.chrome();
      },
      commands: {
        CommandNavBackToSearchPage: o.back,
        CommandExpandView: items.length
          ? () => {
              expanded = !expanded;
              api.draw();
            }
          : null,
        // the button needs a pick; a double click brings its own row
        CommandDisplay: {
          off: !picked,
          run: (it) => o.open(it && it.XepInfoObject ? it : picked),
        },
      },
      after: (h) => {
        const table = h.querySelector('.ixtable');
        if (table) {
          table.classList.add('irplan');
          table.classList.toggle('ixfull', expanded);
        }
      },
    };
  });
  return api;
}

// ---- Vehicle information / Vehicle details ----------------------------------

/**
 * Vehicle details from istaDetailColumns and the saved option list; nothing is
 * read from the car.
 * @param {HTMLElement} host
 * @param {object} o - {car, chassis}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlDetails(host, o) {
  const car = o.car;
  const names =
    typeof VehicleIdentity === 'object' &&
    VehicleIdentity &&
    typeof VehicleIdentity.saName === 'function'
      ? VehicleIdentity.saName
      : null;
  if (names && typeof loadSaNames === 'function')
    await istaProbe(() => loadSaNames());
  if (!host.isConnected) return true;
  const api = await istaXamlMount(host, 'VehicleDetailsView', () => {
    const cols = istaDetailColumns(car, istaState.etk, {});
    /** @type {Object<string, string>} label -> value */
    const by = {};
    for (const [label, value] of cols.flat())
      by[String(label).replace(/:$/, '')] = value || '';
    const construction = String(by['Construction date'] || '').split(' / ');
    const date = car && car.prod ? Number(String(car.prod).padEnd(8, '0')) : 0;
    const options = ((car && car.sa) || [])
      .filter((c) => /^[0-9A-Z]{3,4}$/.test(String(c)))
      .map((c) => ({ Id: c, Title: names ? names(c, date) || '' : '' }));
    const tested =
      !!car &&
      typeof garageScans === 'function' &&
      (garageScans(car.id) || []).some((s) => s.kind === 'faults');
    const text = (v) => (v == null || v === '' ? undefined : v);
    return {
      data: {
        ShowDefaultTechnicalCampaign: true,
        IsToyota: false,
        IsTherapyPlanCmdVisible: false,
        LogicData: {
          VecInfo: {
            Prodart: 'P',
            VIN17: by.VIN,
            Baureihe: by.Series,
            Ereihe: by['Development code'],
            VerkaufsBezeichnung: by['Sales designation'],
            Gwsz: text(by.Mileage),
            Motor: by.Engine,
            Getriebe: by.Gearbox,
            Antrieb: by['Drive type'],
            MOTBezeichnung: by['Engine label'],
            ProductionDate: by['Production date'],
            Modelljahr: construction[0] || '',
            Modellmonat: construction[1] || '',
            Karosserie: by.Body,
            Lenkung: by.Steering,
            Typ: by['Model code'],
            BaseVersion: by['Basic version'],
            FA: { POLSTER: by['Upholstery code'], LACK: by['Paint code'] },
            // unanswered: use the dealer-data preselection
            Pannenfall:
              istaState.breakdown == null
                ? { Breakdown: true, Workshop: false }[
                    typeof Settings === 'object' && Settings
                      ? Settings.get('bmweb.ista.breakdownPre', '')
                      : ''
                  ]
                : istaState.breakdown,
            TechnicalCampaigns: [],
          },
        },
      },
      resources: { SaItems: options, SaDealerItems: [] },
      converters: {
        VehicleCharacteristicsConverter: text,
        VinConverter: (v) => (v && v[0]) || '-',
        DateConverter: text,
        FirstRegistrationConverter: (v) => text(v) || '-',
        ProgmanVersionConverter: (v) => text(v) || '-',
        TechnicalActionStateConverter: (v) => v,
        ProductTypeInVisibilityConverter: (v, p) =>
          String(p || '').includes(String(v || 'P')),
        NullableBooleanConverter: (v, p) =>
          v != null && String(v) === String(p),
        // Start before a test has run, Show after
        VehicleTestButtonConverter: (v, p) => (p === 'SHOW') === tested,
      },
      commands: {
        CommandStartVehicleTest: () => istaOpenVehicleTest(),
        CommandNav2: () => istaGo('information', 'tree', null),
        CommandNav31: () =>
          istaGo('management', 'troubleshooting', 'text-search'),
        CommandPannenfall: (answer) => {
          istaState.breakdown = answer === 'true';
        },
      },
      after: (h) => {
        const root = h.querySelector('.ixaml');
        if (root) root.classList.add('ixdetails');
      },
    };
  });
  // redraw once the parts-catalogue VIN decode arrives
  if (
    api &&
    car &&
    car.vin &&
    !istaState.etk &&
    typeof viEtkDecode === 'function'
  )
    viEtkDecode(car.vin, car.chassis)
      .then((e) => {
        if (istaState.car !== car) return;
        if (!istaState.etk) istaState.etk = e;
        api.draw();
      })
      .catch(() => {
        /* the parts index is optional */
      });
  return !!api;
}

// ---- Operations / New / VIN -------------------------------------------------

/**
 * Operations / New / VIN, with the Garage list under it to reopen a saved car.
 * @param {HTMLElement} host
 * @param {object} o - {open(car, vin)}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlVin(host, o) {
  const cars = typeof garageCars === 'function' ? garageCars() : [];
  const state = { VIN: '' };
  let picked = null;
  const ready = () => picked != null || istaVinOk(state.VIN);
  const go = () => o.open(picked, state.VIN);
  const api = await istaXamlMount(host, 'VinInputView', () => ({
    data: { VIN: state.VIN },
    set: (path, value) => {
      state.VIN = value;
      // typing a different VIN drops the picked row
      if (picked && String(value).toUpperCase() !== String(picked.vin)) {
        picked = null;
        host.querySelectorAll('.irvin-garage tr.sel').forEach((r) => {
          r.classList.remove('sel');
        });
      }
      api.chrome();
    },
    commands: { CommandVinVehicleData: ready() ? go : null },
    after: (h) => {
      const root = h.querySelector('.ixaml');
      const box = h.querySelector('input');
      if (!root || !box) return;
      root.classList.add('ixvin');
      box.onkeydown = (e) => {
        if (e.key === 'Enter' && ready()) go();
      };
      const rows = cars
        .map((c) => {
          const scans =
            typeof garageScans === 'function' ? garageScans(c.id) : [];
          const when = scans.length ? String(scans[0].at).slice(0, 10) : '-';
          const name =
            typeof garageCarLabel === 'function' ? garageCarLabel(c) : c.label;
          return (
            `<tr data-car="${esc(c.id)}"><td>${istaVal(c.vin)}</td>` +
            `<td>${istaVal(name)}</td><td>${esc(when)}</td></tr>`
          );
        })
        .join('');
      const garage = document.createElement('div');
      garage.className = 'irvin-garage';
      garage.innerHTML =
        `<h3>Garage</h3><table class="irtable"><thead><tr>` +
        `<th>VIN</th><th>Vehicle</th><th>Last scan</th>` +
        `</tr></thead><tbody>${rows}</tbody></table>` +
        (rows
          ? ''
          : `<div class="irvin-empty">No vehicles saved yet. Type a VIN ` +
            `above, or read one off the car on Read Out Vehicle Data.</div>`);
      root.appendChild(garage);
      garage.querySelectorAll('tr[data-car]').forEach((tr) => {
        const car = cars.find((c) => c.id === tr.dataset.car) || null;
        tr.onclick = () => {
          garage.querySelectorAll('tr.sel').forEach((r) => {
            r.classList.remove('sel');
          });
          tr.classList.add('sel');
          picked = car;
          if (car && car.vin) {
            state.VIN = car.vin;
            box.value = car.vin;
          }
          api.chrome();
        };
        tr.ondblclick = () => {
          if (car) o.open(car, car.vin || '');
        };
      });
      if (box.focus) box.focus();
    },
  }));
  // read by the shell's Open operation
  host._istaPick = () => ({ car: picked, vin: state.VIN });
  return !!api;
}

// ---- Operations / New / Read Out Vehicle Data --------------------------------

/**
 * Read Out Vehicle Data; both buttons need an interface connected.
 * @param {HTMLElement} host
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlReadout(host) {
  let label = '';
  let connected = false;
  const page = await istaXamlMount(host, 'StartVehicleTestView', () => ({
    data: {
      BrandVisibilityPKW: true,
      BrandVisibilityNoPKW: false,
      IsProgrammingAndStartWithMeasurePlanEnabled: false,
      IsIdentifyVehicleAllowed: true,
    },
    commands: {
      CommandReadVehicleDataWithTest: connected
        ? () => istaOpenVehicleTest()
        : null,
      CommandReadVehicleData: connected
        ? () => istaGo('information', 'details', null)
        : null,
    },
    extra: {
      items: [
        {
          k: 'Vehicle interface:',
          v: `${label || 'none'} (${connected ? 'connected' : 'not connected'})`,
        },
      ],
    },
  }));
  if (!page) return false;
  try {
    const st = await api('/api/state');
    connected = !!st.connected;
    label = st.port || '';
  } catch (e) {
    /* no engine: not connected */
  }
  if (!label && typeof webBus === 'object' && webBus && webBus.connected)
    label = webBus.portLabel();
  if (host.isConnected) page.chrome();
  return true;
}

// ---- Troubleshooting / Text Search -------------------------------------------

/**
 * Every document in the loaded diagnosis structures a search string finds.
 * @param {Object<string, object|null>} data - structure id -> its tree
 * @param {string} query
 * @param {object} scopes - {structures, title, number, document}
 * @param {Map<string, string>|null} [bodies] - document id -> body text
 * @returns {Array<{doc: object, where: string, path: string}>} at most 500
 */
function istaDiagSearchHits(data, query, scopes, bodies) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (q.length < 2) return [];
  const hits = [];
  const seen = new Set();
  const has = (v) =>
    String(v || '')
      .toLowerCase()
      .includes(q);
  const walk = (n, trail, where) => {
    const here = trail.concat([n.label || '']);
    for (const d of n.docs || []) {
      if (hits.length >= 500) return;
      const key = `${where}:${d.id}`;
      if (seen.has(key)) continue;
      const found =
        (scopes.title && has(d.title)) ||
        (scopes.structures && has(here.join(' > '))) ||
        (scopes.number && has(d.id)) ||
        (scopes.document && bodies && has(bodies.get(String(d.id))));
      if (!found) continue;
      seen.add(key);
      hits.push({ doc: d, where, path: here.join(' > ') });
    }
    for (const k of n.kids || []) walk(k, here, where);
  };
  for (const [where, tree] of Object.entries(data || {})) {
    const roots = !tree
      ? []
      : Array.isArray(tree)
        ? tree
        : Array.isArray(tree.tree)
          ? tree.tree
          : Array.isArray(tree.kids)
            ? tree.kids
            : [];
    for (const r of roots) walk(r, [], where);
  }
  return hits;
}

/**
 * Troubleshooting / Text Search; results show in the hit list.
 * @param {HTMLElement} host
 * @param {object} o - {data, open(hit), loadBodies()}, or `find(state)`
 *   returning [{doc}] in place of `data`
 * @returns {Promise<boolean>} false when a template is missing
 */
async function istaXamlDiagSearch(host, o) {
  const state = {
    SearchString: '',
    SelectStructures: true,
    SelectTitel: true,
    SelectContent: false,
    SelectIdentifikator: false,
  };
  /** @type {Map<string, string>|null} */
  let bodies = null;
  /** @type {Promise<void>|null} the body index on its way */
  let loading = null;
  let form = null;

  const search = async () => {
    if (state.SelectContent && loading) await loading;
    const hits = o.find
      ? await o.find(state)
      : istaDiagSearchHits(
          o.data,
          state.SearchString,
          {
            structures: state.SelectStructures,
            title: state.SelectTitel,
            number: state.SelectIdentifikator,
            document: state.SelectContent,
          },
          bodies
        );
    const shown = await istaXamlHitView(host, {
      load: () =>
        hits.map((h) => ({
          XepInfoObject: { InfoType: h.doc.type || '-', AwNummer: '' },
          Title: h.doc.title || '',
          State: 'none',
          key: `${h.where}:${h.doc.id}`,
          hit: h,
        })),
      empty: `Nothing matched "${state.SearchString.trim()}".`,
      back: () => form.draw(),
      open: (it) => o.open(it.hit),
    });
    if (!shown) form.draw();
  };

  form = await istaXamlMount(host, 'FullTextSearchView', () => ({
    data: {
      ...state,
      IsStructureSearchAvailable: true,
      CheckBoxTextFulltextSearchVisibility: true,
    },
    set: (path, value) => {
      state[path] = value;
      // fetch the body index on first use
      if (path === 'SelectContent' && value && !bodies && o.loadBodies)
        loading = Promise.resolve(o.loadBodies())
          .then((m) => {
            bodies = m || new Map();
          })
          .catch(() => {
            /* the index is optional */
          });
      form.chrome();
    },
    commands: {
      // needs text and a search scope
      CommandFullTextSearch: (
        o.find
          ? state.SearchString.trim() &&
            (state.SelectStructures ||
              state.SelectTitel ||
              state.SelectIdentifikator ||
              state.SelectContent)
          : state.SearchString.trim().length >= 2
      )
        ? search
        : null,
    },
    extra: { items: [{ k: 'Hits:', v: '0 / 0' }] },
    after: (h) => {
      const root = h.querySelector('.ixaml');
      if (root) root.classList.add('ixsearch');
      const box = h.querySelector('input[type="text"]');
      if (box && box.focus) box.focus();
    },
  }));
  return !!form;
}

/**
 * A Text Search page over ISTA's own search (text-search.js), filtered to `types`.
 * @param {HTMLElement} host
 * @param {object} o - {car, chassis, types}
 * @returns {Promise<boolean>} false with no search index or template
 */
async function istaXamlTextSearch(host, o) {
  const [index, trees, synonyms, holds] = await Promise.all([
    istaProbe(() => istaSearchLoad(o.chassis)),
    istaProbe(() => istaInfoTreeLoad(o.chassis)),
    istaProbe(() => istaSearchSynonyms()),
    istaCarRuleCheck(o.car, o.chassis),
  ]);
  if (!index) return false;
  return istaXamlDiagSearch(host, {
    find: async (state) => {
      // "Search in document" uses the word index
      const content = state.SelectContent
        ? await istaProbe(() =>
            istaSearchContent(state.SearchString, synonyms || {})
          )
        : null;
      if (state.SelectContent && !content && typeof toast === 'function')
        toast('Searching inside documents is not available for this term.');
      const got = istaSearchRun({
        text: state.SearchString,
        modes: {
          title: state.SelectTitel,
          number: state.SelectIdentifikator,
          structure: state.SelectStructures,
          content: state.SelectContent,
        },
        content,
        index,
        trees,
        synonyms: synonyms || {},
        holds,
        types: o.types,
      });
      if (got.exceeded && typeof toast === 'function')
        toast(
          'The search found more than 100 hits. Only the first 100 are ' +
            'shown; narrow the search term.'
        );
      return got.hits.map((doc) => ({ doc, where: 'search' }));
    },
    open: async (hit) =>
      istaPlanDocModal(hit.doc, await istaInfoDocHtml(o.chassis, hit.doc)),
  });
}

// ---- Troubleshooting / Fault pattern ----------------------------------------

/**
 * The fault patterns (symptoms) picked for a car; kept in memory only.
 * @param {object|null} car
 * @returns {Array<{id: number, label: string, node: object}>} the live list
 */
function istaPatterns(car) {
  const key = car && car.id ? car.id : '-';
  if (!istaState.patterns || typeof istaState.patterns !== 'object')
    istaState.patterns = {};
  if (!Array.isArray(istaState.patterns[key])) istaState.patterns[key] = [];
  return istaState.patterns[key];
}

/**
 * The symptom tree as view nodes; roots and unselectable nodes are headings.
 * @param {object[]} nodes - {id, label, kids, sel}
 * @param {boolean} [root] - first level of the tree
 * @returns {object[]} {id, Title, Children, IsSelectable, node}
 */
function istaPatternNodes(nodes, root) {
  return (nodes || []).map((n) => ({
    id: n.id,
    Title: n.label || '',
    IsSelectable: n.sel !== 0 && !root && !/^Root/.test(n.vfc || ''),
    Children: istaPatternNodes(n.kids, false),
    node: n,
  }));
}

/**
 * Search symptom names: open each hit's ancestors, count pickable hits.
 * @param {object[]} nodes - istaPatternNodes output
 * @param {string} query
 * @returns {{open: Set<number>, hits: number, first: object|null}}
 */
function istaPatternSearch(nodes, query) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  const open = new Set();
  let hits = 0;
  let first = null;
  const walk = (list, trail) => {
    for (const n of list) {
      if (q && String(n.Title).toLowerCase().includes(q)) {
        for (const id of trail) open.add(id);
        if (n.IsSelectable) {
          hits++;
          if (!first) first = n;
        }
      }
      walk(n.Children, trail.concat([n.id]));
    }
  };
  walk(nodes, []);
  return { open, hits, first };
}

/**
 * Fault pattern: the symptom tree with its search, and pattern and test plan buttons.
 * @param {HTMLElement} host
 * @param {object} o - {car, chassis, data} with `data` the loaded tree
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlFaultPattern(host, o) {
  const car = o.car;
  const data = o.data || {};
  // Prefer the test plan's symptom trees; else the bare groups from `data`.
  const plan = await istaTestPlanData(o.chassis);
  const exact = !!(plan && Array.isArray(plan.trees) && plan.trees.length);
  const roots = exact
    ? plan.trees
    : Array.isArray(data)
      ? data
      : Array.isArray(data.tree)
        ? data.tree
        : Array.isArray(data.kids)
          ? data.kids
          : [];
  // hide symptoms not valid for this car
  const holds = exact ? await istaCarRuleCheck(car, o.chassis) : () => true;
  const prune = (list) =>
    (list || [])
      .filter((n) => holds(n.r))
      .map((n) => ({ ...n, kids: prune(n.kids) }));
  const nodes = istaPatternNodes(prune(roots), exact);
  const tree = { open: new Set(), selected: null, node: null };
  const state = { SearchString: '', ResultNumber: '', SearchSynonym: '' };
  const patterns = () => istaPatterns(car);

  const page = await istaXamlMount(host, 'FaultPatternView', (api) => {
    tree.select = (n) => {
      tree.node = n;
      api.draw();
    };
    const picked = tree.node;
    const scan = istaNewestScan(car);
    const stored = istaFaultRows(scan && scan.report).length > 0;
    const canAdd =
      !!picked &&
      picked.IsSelectable &&
      !patterns().some((p) => p.id === picked.id);
    const vm = {
      ...state,
      TreeObjects: nodes,
      SelectedPerceivedSymptom: picked,
      IsSearchInProgress: false,
      IsProcessingResult: false,
    };
    return {
      trees: { perceivedSymptomsTreeView: tree },
      elements: { perceivedSymptomsTreeView: { SelectedItem: picked } },
      data: {
        TraversablePerceivedSymptomsTreeViewModel: vm,
        IsRefreshButtonVisible: false,
        IsAirActive: false,
        Logic: { VecInfo: { PerceivedSymptoms: patterns() } },
      },
      converters: {
        SelectedTreeItemTitleConverter: (v) => (v && v.Title) || '',
      },
      set: (path, value) => {
        state[path.split('.').pop()] = value;
        // full redraw: the search buttons are in the page
        api.draw();
      },
      commands: {
        CmdStartSearch: state.SearchString.trim()
          ? () => {
              const found = istaPatternSearch(nodes, state.SearchString);
              tree.open = found.open;
              state.ResultNumber = String(found.hits);
              state.SearchSynonym = '';
              api.draw();
            }
          : null,
        CmdCollapseAll: () => {
          tree.open = new Set();
          api.draw();
        },
        CmdAddFaultPattern: canAdd
          ? () => {
              patterns().push({
                id: picked.id,
                label: picked.Title,
                node: picked.node,
              });
              api.draw();
            }
          : null,
        CmdShowFaultPattern: patterns().length
          ? () =>
              istaXamlPatternDialog({
                patterns: patterns(),
                strings: api.strings,
                commit: (keep) => {
                  const list = patterns();
                  list.splice(0, list.length, ...keep);
                  api.draw();
                },
              })
          : null,
        // needs a stored fault or a fault pattern
        CmdCalculateTestplan:
          stored || patterns().length
            ? async () => {
                const faults = await istaPlanFaults(car);
                const rows = await istaCalcPlanAll(
                  faults,
                  car,
                  o.chassis,
                  patterns()
                );
                istaPlanReplace(car, rows);
                if (!rows.length && typeof toast === 'function')
                  toast(
                    'Nothing is linked to these fault patterns or faults ' +
                      'for this vehicle, so the test plan is empty.'
                  );
                return istaGo('service-plan', 'test-plan', null);
              }
            : null,
      },
      after: (h) => {
        const root = h.querySelector('.ixaml');
        if (root) root.classList.add('ixpattern');
      },
    };
  });
  return !!page;
}

/**
 * Replace the car's test plan; every row starts at "not called".
 * @param {object|null} car
 * @param {object[]} rows - the new plan
 * @returns {void}
 */
function istaPlanReplace(car, rows) {
  if (typeof istaPlanClear === 'function') istaPlanClear(car);
  if (typeof istaPlanSet === 'function') istaPlanSet(car, rows);
}

/**
 * The newest scan's faults that pass the fault filter, each with its `meta`.
 * @param {object|null} car
 * @returns {Promise<object[]>} fault rows carrying `meta`
 */
async function istaPlanFaults(car) {
  const scan = istaNewestScan(car);
  const found = istaFaultRows(scan && scan.report);
  const out = [];
  for (const r of found) {
    const meta = istaFaultMeta(r, await istaFaultCodes(r.sgbd));
    const km = r.km === '' || r.km == null ? null : Number(r.km);
    const stored =
      km != null || Object.keys(r.raw || {}).some((k) => /^F_UW/.test(k));
    const test = {
      relevance: meta.relevance,
      current: stored ? { km: Number.isFinite(km) ? km : null } : null,
      first: null,
      cls: '',
    };
    if (istaFaultRelevant(test, istaState.faultRange || null))
      out.push({ ...r, meta });
  }
  return out;
}

/**
 * The Show fault pattern dialog; deletes apply only on Close.
 * @param {object} o - {patterns, strings, commit(kept)}
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlPatternDialog(o) {
  const tpl = await istaXamlLoad('FaultPatternDialog');
  if (!tpl || typeof openModal !== 'function') return false;
  const copy = o.patterns.slice();
  let picked = null;
  const title = istaXamlText({ strings: o.strings }, '#ChosenFaultPatterns');
  const { overlay, close } = openModal(
    `<div class="modal ixdialog ixdialog-narrow" role="dialog" ` +
      `aria-modal="true"><div class="modal-title">${esc(title)}</div>` +
      `<div class="ixdialog-host ista-real-body"></div></div>`
  );
  const host = overlay.querySelector('.ixdialog-host');
  const ctx = { strings: o.strings };
  const draw = () => {
    ctx.data = { FaultPattern: copy };
    ctx.cells = {
      lvContentFaultPattern: { '#ListFaultPatterns': (p) => esc(p.label) },
    };
    ctx.select = (name, row) => {
      picked = row;
      draw();
    };
    ctx.commands = {
      CommandCancelDialog: () => close(),
      CommandDeleteFaultPattern:
        picked && copy.includes(picked)
          ? () => {
              copy.splice(copy.indexOf(picked), 1);
              picked = null;
              draw();
            }
          : null,
      CommandCommitDialog: () => {
        o.commit(copy);
        close();
      },
    };
    host.replaceChildren(
      ...(tpl.root.kids || []).map((k) => istaXamlNode(k, ctx.data, ctx))
    );
    // mark the pick by hand
    host.querySelectorAll('.ixtable tbody tr').forEach((tr) => {
      if (copy[Number(tr.dataset.i)] === picked) tr.classList.add('sel');
    });
  };
  ctx.redraw = draw;
  draw();
  return true;
}

// ---- Vehicle information / Control unit tree ---------------------------------

/**
 * Control unit tree (drawn by ecu-tree.js): units read, plus those the car
 * should or might carry.
 * @param {HTMLElement} host
 * @param {object} o - {car, chassis}
 * @returns {Promise<boolean>} false when the template or the tree is missing
 */
async function istaXamlTree(host, o) {
  const car = o.car;
  const tree = await istaProbe(() =>
    typeof ecuTreeForChassis === 'function'
      ? ecuTreeForChassis(o.chassis)
      : null
  );
  if (!tree || !tree.ecus) return false;
  let picked = null;

  const api = await istaXamlMount(host, 'EcuTreeView', async (page) => {
    const slots = await istaLoadSlots(o.chassis, car);
    // the vehicle test's own read first, as istaLoadSlots does
    const scan = istaNewestScan(car);
    const report = istaTestFaults(o.chassis, car) || (scan && scan.report);
    // faults per module, skipping irrelevant ones
    const counted = new Map();
    for (const r of istaFaultRows(report)) {
      const meta = istaFaultMeta(r, await istaFaultCodes(r.sgbd));
      if (meta.relevance === false) continue;
      const key = String(r.sgbd || '').toLowerCase();
      counted.set(key, (counted.get(key) || 0) + 1);
    }
    const sa = new Set(
      ((car && car.sa) || []).map((c) => String(c).toUpperCase())
    );
    const etk = istaState.etk || {};
    const prod = String((car && car.prod) || etk.prod || '');
    const expected = ecuTreeExpected(tree, {
      sa,
      motor: etk.motor || (car && car.motor) || '',
      gearbox: istaGearbox(etk, car) === 'AUTO' ? 'AUT' : '',
      typ: String(etk.mospid || etk.typ || '').toUpperCase(),
      prod: prod.length >= 6 ? Number(prod.slice(0, 6)) : 0,
      absOnly: false,
      mk60: slots.some((x) => /^dsc_mk60/i.test(x.sgbd || '')),
    });
    const names = await istaProbe(() =>
      hfFetchFirst(`ista/ecu-names/${String(o.chassis).toUpperCase()}.json`)
    );
    // units the car might also carry, grey until one answers
    const holds = await istaCarRuleCheck(car, o.chassis);
    const possible = ecuTreePossible(tree, names && names.full, holds);
    let units = [];
    for (const slot of slots) {
      const box = slot.box;
      if (!box) continue;
      const heard =
        slot.state === 'ok' || slot.state === 'faults' || !!slot.ident;
      const wanted = !expected || expected.has(box.addr);
      if (!heard && !wanted && !possible.has(box.addr)) continue;
      let state = slot.state;
      if (state === 'faults' && !counted.get(String(slot.sgbd).toLowerCase()))
        state = 'ok';
      // a silent unit that was not expected is not fitted
      if (state === 'silent' && !wanted) state = 'unread';
      const variant = heard ? slot.sgbd || '' : '';
      units.push({
        addr: box.addr,
        sub: box.sub,
        name: ecuTreeTitle(
          names,
          {
            name: box.name || slot.abbr,
            addr: box.addr,
            variant,
            groups: wanted ? box.groups : possible.get(box.addr) || box.groups,
          },
          holds,
          true
        ),
        bus: box.bus,
        subBus: box.subBus,
        variant,
        identified: heard,
        col: box.col,
        row: box.row,
        state,
        slot,
        box,
      });
    }
    // units with no app module still get a box
    const drawn = new Set(units.map((u) => u.addr));
    for (const box of tree.ecus) {
      if (drawn.has(box.addr)) continue;
      if (!(expected && expected.has(box.addr)) && !possible.has(box.addr))
        continue;
      drawn.add(box.addr);
      units.push({
        addr: box.addr,
        sub: box.sub,
        name: ecuTreeTitle(
          names,
          {
            name: box.name,
            addr: box.addr,
            variant: '',
            groups:
              expected && expected.has(box.addr)
                ? box.groups
                : possible.get(box.addr) || box.groups,
          },
          holds,
          true
        ),
        bus: box.bus,
        subBus: box.subBus,
        variant: '',
        identified: false,
        col: box.col,
        row: box.row,
        state: 'unread',
        slot: null,
        box,
      });
    }
    units = ecuTreeShape(tree, units);
    // in a shared cell the unit that answered goes first
    units.sort((a, b) => Number(b.identified) - Number(a.identified));
    const built = ecuTreeBuild(tree, units);
    const total = [...counted.values()].reduce((a, n) => a + n, 0);
    const read = slots.some((x) => x.state !== 'unread');
    if (picked) picked = units.find((u) => u.addr === picked.addr) || null;
    return {
      data: {
        DefaultEcuStateBarVisibility: true,
        IstaEcuStateBarVisibility: false,
        TeleServiceEcuStateBarVisibility: false,
        IsCommandSwitchEcuTreeViewModeVisible: false,
        EcuTreeNewViewModel: { EcuTreeViewMode: 'Diagnosis' },
        Logic: {
          IndustrialCustomer: { UsesFaultMemory: true },
          VecInfo: { FaultCodeSum: total },
        },
      },
      converters: {
        FaultCodeSumStateConverter: (v) => (read ? String(v) : 'Unknown'),
        EcuTreeViewModeVisibilityConverter: () => true,
      },
      widgets: {
        ecuTree: (el) =>
          ecuTreeDraw(el, built, {
            selected: (u) => !!picked && u.addr === picked.addr,
            pick: (u) => {
              picked = u;
              page.draw();
            },
            tip: (u) =>
              typeof istaEcuTip === 'function' ? istaEcuTip(u.box, u.slot) : '',
          }),
      },
      commands: {
        CommandStartVehicleTest: istaTestRun
          ? null
          : () => istaOpenVehicleTest(),
        CommandECUFunctions:
          picked && picked.slot && !istaTestRun
            ? () => istaOpenEcuWindow(picked.slot, picked.box, o.chassis)
            : null,
        CommandNav32: istaTestRun
          ? null
          : () => istaGo('management', 'troubleshooting', 'fault-memory'),
      },
      extra: {
        items: istaTestRun
          ? [{ k: 'Vehicle test:', v: istaTestPhase() }]
          : istaTestError
            ? [{ k: 'Vehicle test:', v: istaTestError }]
            : [],
      },
      chrome: () => {
        if (istaTestRun)
          istaBottomBar('unit-list-busy', { cancel: () => istaTestCancel() });
      },
      after: (h) => {
        const root = h.querySelector('.ixaml');
        if (root) root.classList.add('ixtreepage');
      },
    };
  });
  return !!api;
}

// ---- structure browsers ----

/**
 * The document type Filters dialog; changes apply on Accept.
 * @param {object} o
 * @param {string|null} o.types - the current filter
 * @param {boolean} [o.fault] - for the fault pattern page
 * @param {object} o.strings - the string table
 * @param {(types: string) => void} o.commit - Accept
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlInfoFilter(o) {
  const tpl = await istaXamlLoad('InteractionFilterSettingsView');
  if (!tpl || typeof openModal !== 'function') return false;
  const labels = await istaInfoTypeLabels();
  const on = new Set(
    ISTA_INFO_DIALOG_TYPES.filter(
      (t) => o.types != null && String(o.types).includes(t)
    )
  );
  const title = istaXamlText({ strings: o.strings }, '#FilterSettings');
  const { overlay, close } = openModal(
    `<div class="modal ixdialog ixinfofilter" role="dialog" aria-modal="true">` +
      `<div class="modal-title">${esc(title)}</div>` +
      `<div class="ixdialog-host ista-real-body"></div></div>`
  );
  const host = overlay.querySelector('.ixdialog-host');
  const ctx = {
    strings: o.strings,
    data: {},
    converters: {
      InfoTypeLabelConverter: (v, p) => labels[p] || p,
    },
    set: (path, value) => {
      const m = /InfoType([A-Z]{3})$/.exec(path);
      if (!m) return;
      if (value) on.add(m[1]);
      else on.delete(m[1]);
    },
    commands: {
      CmdCancel: () => close(),
      CommandDefaultSettings: () => {
        const next = istaInfoFilterDefault(!!o.fault);
        on.clear();
        for (const t of next) on.add(t);
        draw();
      },
      CommandSelectAll: () => {
        istaInfoFilterSet(on, true);
        draw();
      },
      CommandDeselectAll: () => {
        istaInfoFilterSet(on, false);
        draw();
      },
      CmdCommit: () => {
        o.commit(ISTA_INFO_DIALOG_TYPES.filter((t) => on.has(t)).join(','));
        close();
      },
    },
  };
  function draw() {
    const filter = {};
    for (const t of ISTA_INFO_DIALOG_TYPES) filter[`InfoType${t}`] = on.has(t);
    ctx.data = { Filter: filter };
    host.replaceChildren(
      ...(tpl.root.kids || []).map((k) => istaXamlNode(k, ctx.data, ctx))
    );
  }
  ctx.redraw = draw;
  draw();
  return true;
}

/**
 * The browser's `panes` option in the ISTA layout shell; undefined otherwise.
 * @param {object} [facts] - {car, chassis, plan, types}
 * @returns {((o: object) => Promise<boolean>)|undefined}
 */
function istaBrowseShell(facts) {
  const real =
    typeof document !== 'undefined' &&
    document.body.classList.contains('ista-real-body');
  if (!real || !istaXamlOn('browse')) return undefined;
  return (o) => istaXamlBrowsePanes({ ...o, ...(facts || {}) });
}

/**
 * The layout after the left arrow, or null when it is off.
 * @param {string} layout - both | tree | list
 * @returns {string|null}
 */
function istaBrowseLeft(layout) {
  return layout === 'list' ? null : layout === 'tree' ? 'both' : 'list';
}

/**
 * The layout after the right arrow, or null when it is off.
 * @param {string} layout - both | tree | list
 * @returns {string|null}
 */
function istaBrowseRight(layout) {
  return layout === 'tree' ? null : layout === 'list' ? 'both' : 'tree';
}

/**
 * The state of each of a car's plan documents.
 * @param {object|null} car
 * @returns {Map<string, string>} document id -> state
 */
function istaBrowsePlanStates(car) {
  const out = new Map();
  if (!car || typeof istaPlanRows !== 'function') return out;
  for (const r of istaPlanRows(car) || []) {
    const id = r.diag ? String(r.diag.id) : String(r.id).replace(/^DIAG-/, '');
    // any real state beats "not called"
    if (!out.has(id) || out.get(id) === 'none') out.set(id, r.state || 'none');
  }
  return out;
}

/**
 * A browser tree as tree control nodes, each keyed by its path.
 * @param {object[]} nodes - BrowserNode[]
 * @param {string[]} [above] - the path above them
 * @returns {object[]}
 */
function istaBrowseNodes(nodes, above) {
  const base = above || [];
  return (nodes || []).map((n) => {
    const path = base.concat([String(n.id)]);
    return {
      id: path.join('/'),
      Title: [n.num, n.label].filter((x) => x != null && x !== '').join(' '),
      Children: istaBrowseNodes(n.kids, path),
      path,
    };
  });
}

/**
 * The two panes of a structure browser: the tree, and the documents under
 * the picked node. Shares the browser's state. The arrows resize the panes.
 * @param {object} o
 * @param {HTMLElement} o.host
 * @param {object} o.src - the BrowserSource
 * @param {object} o.state - the browser's state; `layout` and `pick` are added
 * @param {() => void} o.paint - the browser's repaint (opens a document)
 * @param {object|null} [o.car] - for Add to test plan
 * @param {string} [o.chassis] - for running a test module
 * @param {boolean} [o.plan] - whether Add to test plan is offered
 * @param {string|null} [o.types] - document type filter, a comma list;
 *   null or undefined lists every type
 * @returns {Promise<boolean>} false when the template is missing
 */
async function istaXamlBrowsePanes(o) {
  const { host, src, state } = o;
  if (!state.layout) state.layout = 'both';
  const nodes = istaBrowseNodes(src.tree);
  const byId = new Map();
  (function index(list) {
    for (const n of list) {
      byId.set(n.id, n);
      index(n.Children);
    }
  })(nodes);
  const tree = {
    open: state.open,
    selected: state.path ? state.path.join('/') : null,
  };
  const docKey = (d) => (src.docId ? src.docId(d) : src.rowTitle(d));

  const page = await istaXamlMount(
    host,
    'TreeviewInfoSearchView',
    (api) => {
      tree.selected = state.path ? state.path.join('/') : null;
      tree.select = (n) => {
        state.path = n.path;
        state.pick = null;
        const token = {};
        state.loading = token;
        api.draw();
        Promise.resolve(src.list(n.path)).then((rows) => {
          // ignore stale loads
          if (state.loading !== token) return;
          state.loading = null;
          state.hits = rows || [];
          if (host.isConnected) api.draw();
        });
      };
      const node = tree.selected ? byId.get(tree.selected) || null : null;
      const busy = !!state.loading;
      const found = state.hits || [];
      const planState = istaBrowsePlanStates(o.car);
      // no filter: every type, no dialog; null filter passes everything
      const filtered = o.types !== undefined;
      const types =
        !filtered || o.types === null
          ? null
          : state.types !== undefined
            ? state.types
            : o.types;
      const items = found
        .filter(
          (d) =>
            typeof istaInfoTypeOk !== 'function' ||
            istaInfoTypeOk(types, src.rowType(d))
        )
        .map((d) => ({
          XepInfoObject: { InfoType: src.rowType(d), AwNummer: '' },
          Title: src.rowTitle(d),
          State: planState.get(docKey(d)) || 'none',
          key: docKey(d),
          doc: d,
        }));
      items.Count = items.length;
      const picked = state.pick
        ? items.find((x) => x.key === state.pick) || null
        : null;
      // A hand-added test module's plan row, under "Manual selection".
      const manual = (d) => ({
        id: d.ident || `DIAG-${docKey(d)}`,
        type: src.rowType(d),
        title: src.rowTitle(d),
        component: istaXamlText({ strings: api.strings }, '#ManualSelection'),
        group: 'manual',
        priority: 'M',
        state: 'none',
        diag: { id: docKey(d), type: src.rowType(d), title: src.rowTitle(d) },
      });
      const isAbl = (it) => !!it && it.XepInfoObject.InfoType === 'ABL';
      const show = (it) => {
        const row = it && it.doc ? it : picked;
        if (!row) return;
        // A test module is added to the plan, then run, or opened as a document.
        if (isAbl(row) && o.car) istaPlanAdd(o.car, [manual(row.doc)]);
        if (
          isAbl(row) &&
          row.doc.ident &&
          o.chassis &&
          typeof istaAblLoad === 'function' &&
          typeof istaOpenPlanRow === 'function'
        ) {
          const ident = row.doc.ident;
          istaProbe(() => istaAblLoad(ident, o.chassis)).then((graph) => {
            if (!host.isConnected) return;
            if (graph)
              return istaOpenPlanRow(manual(row.doc), o.car, o.chassis, () =>
                api.draw()
              );
            state.doc = row.doc;
            istaRealStatus({ items: [] });
            istaRealBottom(null);
            o.paint();
          });
          return;
        }
        state.doc = row.doc;
        istaRealStatus({ items: [] });
        istaRealBottom(null);
        o.paint();
      };
      const selected = {
        Title: node ? node.Title : '',
        IsSearchInProgress: busy,
        SingleTreeSearchResult: { InfoObjResult: { Count: found.length } },
      };
      const vm = {
        TreeObjects: nodes,
        IsTreeViewVisible: state.layout !== 'list',
        IsTreeViewHitlistVisible: state.layout !== 'tree',
        IsCollapsAllVisible: state.layout !== 'list',
        IsAddToTestPlanEnabled: !!o.plan,
        IsAirActive: false,
        SelectedDiagnosisObject: selected,
        InfoObjFilter: {
          IsDefault:
            !filtered ||
            typeof istaInfoFilterSame !== 'function' ||
            istaInfoFilterSame(types, o.types),
        },
        Mode: 'Search',
      };
      return {
        trees: { diagObjTreeView: tree },
        elements: { diagObjTreeView: { SelectedItem: selected } },
        data: { ...vm, TraversableDiagnosisObjectTreeViewModel: vm },
        resources: {
          DiagObjectsCollectionViewSource: items,
          ProxyDataContext: {
            Data: { IsAwNumberVisible: false, IsStatusVisible: true },
          },
        },
        converters: {
          SelectedTreeItemTitleConverter: (v) => (v && v.Title) || '',
          SearchPageVisibilityConverter: () => true,
        },
        cells: {
          DiagObjectsCollectionViewSource: {
            '#Type': (it) => esc(it.XepInfoObject.InfoType),
            '#Status': (it) => istaPlanStateCell(it.State),
          },
        },
        picked: {
          DiagObjectsCollectionViewSource: (it) => it.key === state.pick,
        },
        select: (name, it) => {
          state.pick = it ? it.key : null;
          api.chrome();
        },
        commands: {
          CommandShowFilterSettings: filtered
            ? () =>
                istaXamlInfoFilter({
                  types,
                  strings: api.strings,
                  commit: (next) => {
                    state.types = next;
                    state.pick = null;
                    api.draw();
                  },
                })
            : null,
          CmdCollapseAll: () => {
            state.open.clear();
            api.draw();
          },
          CancelSearchCommand: () => {
            // keep the previous list
            state.loading = null;
            api.draw();
          },
          ResizeLeftCommand: istaBrowseLeft(state.layout)
            ? () => {
                state.layout = istaBrowseLeft(state.layout);
                api.draw();
              }
            : null,
          ResizeRightCommand: istaBrowseRight(state.layout)
            ? () => {
                state.layout = istaBrowseRight(state.layout);
                api.draw();
              }
            : null,
          // test modules only
          CommandAddToTestPlan:
            o.plan && o.car && isAbl(picked)
              ? () => {
                  const added = istaPlanAdd(o.car, [manual(picked.doc)]);
                  if (typeof toast === 'function')
                    toast(
                      added
                        ? 'Added to the test plan.'
                        : 'Already in the test plan.'
                    );
                  api.draw();
                }
              : null,
          // the button needs a pick; a double click brings its own row
          CommandDisplay: { off: !picked, run: show },
          CommandDoNothing: () => {},
        },
        // resize buttons become the centred arrow pair
        buttons: (rows) => {
          const arrow = (name) => rows.find((r) => r.command === name);
          const left = arrow('ResizeLeftCommand');
          const right = arrow('ResizeRightCommand');
          if (!left || !right) return rows;
          const rest = rows.filter(
            (r) => r !== left && r !== right && !r.spacer
          );
          const at = rows.indexOf(left);
          const before = rest.filter((r) => rows.indexOf(r) < at);
          const after = rest.filter((r) => rows.indexOf(r) > at);
          return [
            ...before,
            { nav: true, back: left.fn, fwd: right.fn },
            ...after,
          ];
        },
        after: (h) => {
          const root = h.querySelector('.ixaml');
          if (!root) return;
          root.classList.add('ixbrowse', `ixbrowse-${state.layout}`);
          const table = root.querySelector('.ixtable');
          if (table) table.classList.add('irplan');
        },
      };
    },
    { inner: true }
  );
  return !!page;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    istaBrowseShell,
    istaXamlTextSearch,
    istaXamlFinished,
    istaOpFilterDefault,
    istaOpFilterIsDefault,
    istaOpFilterHolds,
    istaBrowseLeft,
    istaBrowseRight,
    istaBrowseNodes,
    istaXamlCulture,
    istaXamlFaultMemory,
    istaFaultRelevant,
    istaFaultFilterDefault,
    istaFaultCursorStep,
    istaFaultGraphSvg,
    istaXamlFaultFilter,
    istaQuickDelete,
    istaCalcPlanAll,
    istaFaultCodes,
    istaFaultMeta,
    istaPlanCompare,
    istaFaultExisting,
    istaFaultOrt,
    istaTestPlanData,
    istaPlanExact,
    istaPlanPatternsExact,
    istaCarRuleCheck,
    istaOpenPlanDiag,
    istaFaultPresent,
    istaPlanPrioritise,
    istaXamlTestPlan,
    istaXamlBasic,
    istaXamlMount,
    istaXamlUnitList,
    istaSaeLookup,
    istaXamlSae,
    istaXamlActive,
    istaXamlHitList,
    istaXamlDetails,
    istaXamlTree,
    istaPatterns,
    istaPatternNodes,
    istaPatternSearch,
    istaXamlFaultPattern,
    istaPlanFaults,
    istaXamlPatternDialog,
    istaXamlHitView,
    istaXamlVin,
    istaXamlReadout,
    istaDiagSearchHits,
    istaXamlDiagSearch,
  };
}
