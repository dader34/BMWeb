/**
 * @file The control unit window and the bus map's hover panel.
 *
 * - Nothing reaches the car until Read state or Trigger component.
 * - Unclassified jobs count as writes (isWriteJob) and sit behind a confirm.
 */

/* exported istaEcuFnLists istaEcuFnRows istaEcuWindow istaEcuTip istaEcuScreens */

/**
 * Identification rows: [label, result names, first present wins].
 * @type {Array<[string, string[]]>}
 */
const ISTA_IDENT_ROWS = [
  [
    'BMW part number',
    ['BMW_NUMMER', 'ID_BMW_NR', 'AIF_ZB_NR', 'ID_ZB_NR', 'ZB_NR'],
  ],
  ['Hardware number', ['HARDWARE_NUMMER', 'ID_HW_NR', 'AIF_HW_NR', 'HW_NR']],
  ['Software number', ['SOFTWARE_NUMMER', 'AIF_SW_NR', 'ID_SW_NR', 'SW_NR']],
  [
    'Coding index',
    ['CODIERINDEX', 'ID_COD_INDEX', 'AIF_CODIERINDEX', 'ID_CODIERINDEX'],
  ],
  [
    'Diagnosis index',
    ['DIAGNOSEINDEX', 'ID_DIAG_INDEX', 'AIF_DIAGNOSEINDEX', 'ID_DIAGNOSEINDEX'],
  ],
  ['Bus index', ['BUSINDEX', 'ID_BUS_INDEX', 'AIF_BUSINDEX', 'ID_BUSINDEX']],
  [
    'Supplier',
    [
      'LIEFERANT',
      'ID_LIEF_TEXT',
      'AIF_LIEFERANT',
      'ID_LIEFERANT',
      'HERSTELLER',
    ],
  ],
  ['Build date', ['DATUM', 'AIF_DATUM', 'ID_DATUM', 'BAU_DATUM']],
  ['Serial number', ['SERIENNUMMER', 'AIF_SERIENNUMMER', 'ID_SERIENNUMMER']],
  ['Data number', ['AIF_DATEN_NR', 'ID_DATEN_NR', 'DATEN_NR']],
  ['Variant', ['SG_VARIANTE', 'VARIANTE', 'AIF_SG_VARIANTE', 'ID_SG_VARIANTE']],
];

/**
 * The first present value among preferred result names.
 * @param {object|null} ident
 * @param {string[]} keys - best first
 * @returns {string} the value, or ''
 */
function istaIdentValue(ident, keys) {
  if (!ident) return '';
  // Build date given as calendar week and year.
  if (keys[0] === 'DATUM' && ident.ID_DATUM_KW != null) {
    const kw = String(ident.ID_DATUM_KW).trim();
    const raw = String(
      ident.ID_DATUM_JAHR == null ? '' : ident.ID_DATUM_JAHR
    ).trim();
    const yr = raw ? raw.padStart(2, '0') : '';
    if (kw) return yr ? `KW ${kw}/${yr}` : `KW ${kw}`;
  }
  for (const k of keys) {
    const v = ident[k];
    if (v != null && String(v).trim() && !String(v).startsWith('_'))
      return String(v).trim();
  }
  return '';
}

/**
 * The bus map's hover panel over a control unit.
 * @param {object} box - the tree's ECU box {name, addr, bus, col, row}
 * @param {object|null} slot - from istaSlots
 * @returns {string} HTML
 */
function istaEcuTip(box, slot) {
  const id = (slot && slot.ident) || null;
  const dash = (v) => (v ? esc(String(v)) : '-');
  const hex = (v) => {
    const n = Number(v);
    return Number.isFinite(n)
      ? `0x${n.toString(16).toUpperCase().padStart(2, '0')}`
      : '';
  };
  const rows = [
    ['Address', hex(box.addr)],
    ['Group type', (box && box.name) || (slot && slot.abbr) || ''],
    ['Name', (slot && slot.name) || ''],
    ['Variant', istaIdentValue(id, ISTA_IDENT_ROWS[10][1])],
    ['Part number', istaIdentValue(id, ISTA_IDENT_ROWS[0][1])],
    ['Hardware number', istaIdentValue(id, ISTA_IDENT_ROWS[1][1])],
    ['Serial number', istaIdentValue(id, ISTA_IDENT_ROWS[8][1])],
    ['Data bus', box.bus || ''],
    [
      'Tree coordinates',
      box.col != null && box.row != null ? `${box.col} / ${box.row}` : '',
    ],
  ];
  return (
    `<div class="irtip">` +
    rows
      .map(
        ([k, v]) =>
          `<div class="irtip-row"><span class="irtip-k">${esc(k)}</span>` +
          `<span class="irtip-s">:</span>` +
          `<span class="irtip-v">${dash(v)}</span></div>`
      )
      .join('') +
    `</div>`
  );
}

/**
 * A module's screens, split into reads and writes by the jobs they send.
 * @param {object|null} ir - the module's decoded script
 * @returns {{read: object[], write: object[]}}
 */
function istaEcuScreens(ir) {
  /** @type {object[]} */
  const read = [];
  /** @type {object[]} */
  const write = [];
  const seen = new Set();
  const screens = (ir && ir.screens) || {};

  for (const menu of Object.values((ir && ir.menus) || {}))
    for (const item of menu.items || []) {
      const name = item.screen;
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const label = item.label || item.short || name;
      // A screen with no caption is a jump target, not a function to choose.
      if (!item.label && !item.short) continue;
      const scr = screens[name] || {};
      const jobs = [];
      for (const j of scr.jobs || []) jobs.push(j.job || j.name || j);
      const writes = jobs.length
        ? jobs.some((j) => typeof isWriteJob === 'function' && isWriteJob(j))
        : // no job: the screen only draws
          false;
      (writes ? write : read).push({ name, label, jobs, writes });
    }
  return { read, write };
}

/**
 * The window's read and trigger lists from ISTA's per-variant function data.
 * @param {object|null} fn - data/ista/ecufn/<variant>.json, or null
 * @returns {{read: object[], write: object[]}} groups of items
 */
function istaEcuFnLists(fn) {
  const groups = (list) =>
    (Array.isArray(list) ? list : [])
      .filter((g) => g && Array.isArray(g.items) && g.items.length)
      .map((g) => ({
        title: String(g.title || ''),
        items: g.items.map((it) => ({
          title: String(it.title || it.job || ''),
          job: String(it.job || ''),
          args: String(it.args || ''),
          results: Array.isArray(it.results) ? it.results : [],
          ms: it.ms || 0,
        })),
      }));
  return { read: groups(fn && fn.reads), write: groups(fn && fn.acts) };
}

/**
 * The result rows for an item: its declared results, else the whole first set.
 * @param {object} item - the list item that ran
 * @param {object[]} sets - the job's result sets
 * @returns {Array<[string, string]>} label/value pairs
 */
function istaEcuFnRows(item, sets) {
  const data = (Array.isArray(sets) ? sets : []).filter(
    (x) => x && typeof x === 'object'
  );
  const find = (name) => {
    const want = String(name || '').toUpperCase();
    for (const set of data)
      for (const k of Object.keys(set))
        if (k.toUpperCase() === want) return set[k];
    return undefined;
  };
  const text = (v) =>
    v === undefined || v === null
      ? '-'
      : Array.isArray(v)
        ? v.map((b) => Number(b).toString(16).padStart(2, '0')).join(' ')
        : String(v);
  const rows = [];
  const declared = (item && item.results) || [];
  if (declared.length) {
    for (const r of declared) {
      const v = find(r.name);
      const unit = r.unit && v !== undefined && v !== null ? ` ${r.unit}` : '';
      rows.push([r.title || r.name, `${text(v)}${unit}`]);
    }
    return rows;
  }
  const first = data[0] || {};
  for (const k of Object.keys(first)) {
    if (/^_|^JOB_STATUS$|^SAETZE$/.test(k)) continue;
    rows.push([k, text(first[k])]);
  }
  const status = find('JOB_STATUS');
  if (status !== undefined) rows.push(['Job status', text(status)]);
  return rows;
}

/**
 * The control unit window.
 * @param {object} ctx
 * @param {object} ctx.slot - from istaSlots
 * @param {object|null} ctx.box - its tree box, when opened from the map
 * @param {object|null} ctx.ir - the module's decoded script
 * @param {(screen: object) => Promise<object[]>} ctx.run - run one screen,
 *   giving [label, value] rows
 * @param {string} [ctx.notice] - result pane text before anything runs
 * @returns {void}
 */
function istaEcuWindow(ctx) {
  if (typeof openModal !== 'function') return;
  const slot = ctx.slot || {};
  const abbr = slot.abbr || '';
  const title = `${slot.name || abbr} (${abbr})`;
  let tab = 'ident';
  let picked = null;
  /** @type {Array<[string, string]>} rows the last run produced */
  let results = ctx.notice ? [['Control unit', String(ctx.notice)]] : [];
  // Groups then items; without ISTA data, the script's flat screen list.
  const fn = ctx.fn ? istaEcuFnLists(ctx.fn) : null;
  /** @type {object|null} the group opened on the current tab */
  let group = null;
  /** @type {Set<number>} item indexes ticked for Read state */
  let chosen = new Set();
  /** @type {string} the right pane's heading: the opened group */
  let resultHead = '';
  /** @type {boolean} true while a read or trigger is on the bus */
  let running = false;

  const html =
    `<div class="modal irecu" role="dialog" aria-modal="true">` +
    `<div class="modal-title irecu-title">${esc(title)}` +
    `<button type="button" class="irecu-x" aria-label="Close">` +
    `${typeof istaRealIcon === 'function' ? istaRealIcon('close') : ''}` +
    `</button></div>` +
    `<div class="iradmin-tabs irecu-tabs"></div>` +
    `<div class="irecu-host"></div>` +
    `<div class="modal-actions irecu-actions"></div>` +
    `</div>`;
  const { overlay, close } = openModal(html);

  /** The Identification tab, from the stored scan. */
  function identHtml() {
    const id = slot.ident || null;
    const state =
      slot.state === 'silent'
        ? 'ECU not responding'
        : slot.state === 'unread'
          ? 'ECU not read'
          : 'ECU responding properly';
    const head = [
      ['ECU name:', `${abbr} - ${slot.name || ''}`],
      ['Data bus:', (ctx.box && ctx.box.bus) || '-'],
      ['ECU state:', state],
    ];
    const info = ISTA_IDENT_ROWS.map(([label, keys]) => [
      label,
      istaIdentValue(id, keys),
    ]).filter(([, v]) => v || id);
    return (
      `<div class="irecu-ident">` +
      head
        .map(
          ([k, v]) =>
            `<div class="irecu-h"><span class="irecu-hk">${esc(k)}</span>` +
            `<span class="irecu-hv">${esc(v)}</span></div>`
        )
        .join('') +
      `<div class="irecu-h"><span class="irecu-hk">ECU information:</span>` +
      `</div>` +
      (id
        ? `<table class="irtable irecu-info"><tbody>` +
          info
            .map(
              ([k, v]) =>
                `<tr><td>${esc(k)}</td><td>${v ? esc(v) : '-'}</td></tr>`
            )
            .join('') +
          `</tbody></table>`
        : `<div class="irgrey-w">This control unit has not been ` +
          `identified yet. Run Start vehicle test, or the Ident key on the ` +
          `Control unit list, to fill this in.</div>`)
    );
  }

  /** The two-pane tabs: a list of screens, and what the last one returned. */
  function paneHtml(list, headLeft) {
    let rows;
    if (fn) {
      rows = group
        ? group.items
            .map(
              (it, i) =>
                `<div class="irbf-row${chosen.has(i) ? ' on' : ''}" ` +
                `data-i="${i}">${esc(it.title)}</div>`
            )
            .join('')
        : list.length
          ? list
              .map(
                (g, i) =>
                  `<div class="irbf-row" data-g="${i}">- ${esc(g.title)}</div>`
              )
              .join('')
          : `<div class="irbf-none">The tool lists no functions of this ` +
            `kind for this control unit.</div>`;
    } else {
      rows = list.length
        ? list
            .map(
              (s, i) =>
                `<div class="irbf-row${
                  picked && picked.name === s.name ? ' on' : ''
                }" data-s="${i}">- ${esc(s.label)}</div>`
            )
            .join('')
        : `<div class="irbf-none">This module's script offers nothing of ` +
          `this kind.</div>`;
    }
    const out =
      (resultHead
        ? `<div class="irbf-row irbf-sub">- ${esc(resultHead)}</div>`
        : '') +
      (results.length
        ? `<table class="irtable"><tbody>` +
          results
            .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`)
            .join('') +
          `</tbody></table>`
        : '');
    return (
      `<div class="irecu-split">` +
      `<div class="irbf-pane"><div class="irbf-head">${esc(headLeft)}</div>` +
      `<div class="irbf-list">${rows}</div></div>` +
      `<div class="irbf-pane"><div class="irbf-head">Function and state ` +
      `information</div><div class="irbf-list">${out}</div></div></div>`
    );
  }

  /** Redraw the strip, the body and the buttons. */
  function paint() {
    const tabs = [
      ['ident', 'Identification'],
      ['scan', 'Diagnosis scan'],
      ['trigger', 'Component triggering'],
      // No Software information tab: it needs programming data.
    ];
    overlay.querySelector('.irecu-tabs').innerHTML = tabs
      .map(
        ([id, label, off]) =>
          `<button type="button" class="iradmin-tab${
            id === tab ? ' on' : ''
          }${off ? ' off' : ''}" data-t="${id}"${off ? ' disabled' : ''}>` +
          `${esc(label)}</button>`
      )
      .join('');
    overlay.querySelectorAll('.irecu-tabs [data-t]').forEach((b) => {
      b.onclick = () => {
        tab = b.dataset.t;
        picked = null;
        results = [];
        group = null;
        chosen = new Set();
        resultHead = '';
        paint();
      };
    });

    const split = fn
      ? fn
      : ctx.ir
        ? istaEcuScreens(ctx.ir)
        : { read: [], write: [] };
    const list = tab === 'scan' ? split.read : split.write;
    const host = overlay.querySelector('.irecu-host');
    host.innerHTML =
      tab === 'ident'
        ? identHtml()
        : paneHtml(list, tab === 'scan' ? 'ECU function' : 'Component');
    host.querySelectorAll('[data-s]').forEach((el) => {
      el.onclick = () => {
        picked = list[Number(el.dataset.s)];
        paint();
      };
    });
    host.querySelectorAll('[data-g]').forEach((el) => {
      el.onclick = () => {
        group = list[Number(el.dataset.g)];
        chosen = new Set();
        results = [];
        resultHead = group.title;
        paint();
      };
    });
    host.querySelectorAll('[data-i]').forEach((el) => {
      el.onclick = () => {
        const i = Number(el.dataset.i);
        if (tab === 'trigger')
          chosen = chosen.has(i) ? new Set() : new Set([i]);
        else if (chosen.has(i)) chosen.delete(i);
        else chosen.add(i);
        paint();
      };
    });

    const act = overlay.querySelector('.irecu-actions');
    const btns = [];
    const undo = () => {
      group = null;
      chosen = new Set();
      results = [];
      resultHead = '';
      paint();
    };
    const ready = !running && (fn ? group && chosen.size > 0 : !!picked);
    if (tab === 'scan')
      btns.push(
        ['Undo all', fn && (group || results.length) ? undo : null],
        ['Undo', fn && group ? undo : null],
        [
          'Read state',
          ready ? () => (fn ? fireItems(false) : fire(picked)) : null,
        ]
      );
    else if (tab === 'trigger')
      btns.push([
        'Trigger component',
        ready ? () => (fn ? fireItems(true) : fire(picked)) : null,
      ]);
    btns.push(['Close', () => close()]);
    act.innerHTML = btns
      .map(
        ([label, fn], i) =>
          `<button type="button" class="btn irbtn" data-b="${i}"` +
          `${fn ? '' : ' disabled'}>${esc(label)}</button>`
      )
      .join('');
    act.querySelectorAll('[data-b]').forEach((b) => {
      const fn = btns[Number(b.dataset.b)][1];
      if (fn) b.onclick = () => fn();
    });
  }

  /**
   * Run the picked screen on the car and show the answer.
   * @param {object} screen
   * @returns {Promise<void>}
   */
  async function fire(screen) {
    if (typeof ctx.run !== 'function' || running) return;
    running = true;
    const from = tab;
    results = [['Reading...', '']];
    paint();
    let rows;
    try {
      rows = (await ctx.run(screen)) || [];
    } catch (e) {
      rows = [['Error', (e && e.message) || String(e)]];
    }
    running = false;
    // The answer belongs to the tab it was asked on.
    if (tab === from) results = rows;
    paint();
  }

  /**
   * Run the ticked items, once per distinct job and argument, and show results.
   * @param {boolean} write - Component triggering
   * @returns {Promise<void>}
   */
  async function fireItems(write) {
    if (typeof ctx.runJob !== 'function' || !group || running) return;
    running = true;
    const from = group;
    const items = [...chosen].sort((a, b) => a - b).map((i) => from.items[i]);
    results = [['Reading...', '']];
    paint();
    const rows = [];
    const done = new Map();
    for (const it of items) {
      const key = `${it.job}\u0000${it.args}`;
      try {
        if (!done.has(key))
          done.set(key, await ctx.runJob(it.job, it.args, write));
        const r = done.get(key);
        if (r === null) {
          rows.push([it.title, 'not sent']);
          continue;
        }
        rows.push(...istaEcuFnRows(it, (r && r.sets) || []));
      } catch (e) {
        rows.push([it.title, (e && e.message) || String(e)]);
      }
    }
    running = false;
    // The answer belongs to the group it was asked in.
    if (group === from)
      results = rows.length ? rows : [['-', 'the module answered nothing']];
    paint();
  }

  const x = overlay.querySelector('.irecu-x');
  if (x) x.onclick = () => close();
  paint();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ISTA_IDENT_ROWS,
    istaIdentValue,
    istaEcuTip,
    istaEcuScreens,
    istaEcuFnLists,
    istaEcuFnRows,
    istaEcuWindow,
  };
}
