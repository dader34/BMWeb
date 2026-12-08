/**
 * @file An open main group: diagram tree beside the selected drawing and its
 * parts table, filtered to the chosen vehicle, plus its printout.
 */

import { etkImageUrl, loadEtkHotspots } from './data.mjs';
import { fmtSachnr } from './labels.mjs';
import {
  ETK_STATE,
  etkBackAction,
  showEtk,
  showEtkChassis,
} from './catalogue.mjs';
import { etkAttachHotspots, etkLoupeMarks } from './callouts.mjs';
import {
  etkLineFits,
  etkMonth,
  etkPartInfoSections,
  etkRows,
} from './lines.mjs';
import { etkRulesCar, etkRulesCarKey, etkRulesEvaluate } from './rules.mjs';
import {
  dispChassis,
  esc,
  openModal,
  printDoc,
  printImage,
  printTable,
  routeSetEtkDiagram,
  setActions,
  setCrumbs,
  showApps,
  showChassis,
  appName,
  dom,
  setLastScreen,
} from './shell.mjs';

/** Below this width the tree and diagram are separate panes. */
const ETK_PHONE_QUERY = '(max-width: 760px)';

/** Drawings narrower than this are upscaled. */
const ETK_IMG_SMALL_PX = 500;

const ETK_IMG_UPSCALE = 2;

const ETK_IMG_MAX_PX = 700;

/** @type {(() => void)|null} */
let etkDropHotspots = null;

/**
 * Bumped per render so a late callout file is discarded.
 * @type {number}
 */
let etkRenderToken = 0;

/**
 * Parts that fit the chosen vehicle.
 * @param {EtkPart[]} parts
 * @returns {EtkPart[]}
 */
function etkFitParts(parts, d) {
  if (ETK_STATE.variant == null || ETK_STATE.showAll) return parts.slice();
  const res = etkRulesFor(d, parts);
  if (res) return parts.filter((_, i) => res.keep.has(i));
  return parts.filter(etkPartFits);
}

/** @type {Map<string, EtkRulesResult>} diagram number -> evaluation */
const ETK_RULES_EVAL = new Map();

/** The car the cached evaluations are for. */
let etkRulesEvalKey = '';

/**
 * A diagram's rules evaluation for the current car, cached; null without rules.
 * @param {EtkDiagram|undefined} d
 * @param {EtkPart[]} parts - must be the diagram's own
 * @returns {EtkRulesResult|null}
 */
function etkRulesFor(d, parts) {
  if (
    !d ||
    !d.rules ||
    parts !== d.parts ||
    typeof etkRulesEvaluate !== 'function'
  )
    return null;
  const key = etkRulesCarKey(ETK_STATE);
  if (key !== etkRulesEvalKey) {
    ETK_RULES_EVAL.clear();
    etkRulesEvalKey = key;
  }
  let res = ETK_RULES_EVAL.get(d.btnr);
  if (!res) {
    res = etkRulesEvaluate(d, etkRulesCar(ETK_STATE));
    ETK_RULES_EVAL.set(d.btnr, res);
  }
  return res.applies ? res : null;
}

/**
 * Whether a part fits the chosen vehicle.
 * @param {EtkPart} p
 * @returns {boolean}
 */
function etkPartFits(p) {
  if (p.fit && !p.fit.includes(ETK_STATE.variant)) return false;
  return typeof etkLineFits === 'function' ? etkLineFits(p, ETK_STATE) : true;
}

/**
 * How many parts fit the chosen vehicle, ignoring Show all.
 * @param {EtkPart[]} parts
 * @returns {number}
 */
function etkFitCount(parts, d) {
  if (ETK_STATE.variant == null) return parts.length;
  const res = etkRulesFor(d, parts);
  if (res) return res.keep.size;
  return parts.filter(etkPartFits).length;
}

/**
 * Recount the tree's parts and diagrams after the filter changed.
 * @param {HTMLElement|null} treeEl
 * @returns {void}
 */
function etkRefreshTreeCounts(treeEl) {
  if (!treeEl) return;
  const on = !ETK_STATE.showAll;
  treeEl.querySelectorAll('.etk-tleaf').forEach((l) => {
    const n = l.querySelector('.etk-lcount');
    if (n && l._parts)
      n.textContent = String(etkFitParts(l._parts, l._diagram).length);
    if (l._parts && ETK_STATE.variant != null) {
      if (etkFitCount(l._parts, l._diagram)) delete l.dataset.off;
      else l.dataset.off = '1';
    }
  });
  treeEl.querySelectorAll('.etk-tgroup').forEach((grp) => {
    const fit = [...grp.querySelectorAll('.etk-tleaf')].filter(
      (l) => !l.dataset.off
    ).length;
    const c = grp.querySelector('.etk-tcount');
    if (c) {
      c.dataset.fit = String(fit);
      c.textContent = on ? c.dataset.fit : c.dataset.all;
    }
    if (ETK_STATE.variant != null) {
      if (fit) delete grp.dataset.off;
      else grp.dataset.off = '1';
    }
  });
}

/**
 * One collapsible group in the tree.
 * @param {EtkGroup} g
 * @param {(leaf: HTMLButtonElement, d: EtkDiagram) => void} onLeaf
 * @returns {HTMLDivElement}
 */
function etkTreeGroup(g, onLeaf) {
  const grp = document.createElement('div');
  grp.className = 'etk-tgroup';
  const hdr = document.createElement('button');
  hdr.className = 'etk-tgroup-hdr';
  const fitting = g.diagrams.filter((d) => etkFitCount(d.parts, d) > 0);
  const count =
    ETK_STATE.variant != null && !ETK_STATE.showAll
      ? fitting.length
      : g.diagrams.length;
  hdr.innerHTML = `<span class="etk-tw">▾</span>
                     <span class="etk-tname">${esc(g.name)}</span>
                     <span class="etk-tcount" data-fit="${fitting.length}" data-all="${g.diagrams.length}">${count}</span>`;
  if (ETK_STATE.variant != null && !fitting.length) grp.dataset.off = '1';
  const kids = document.createElement('div');
  kids.className = 'etk-tkids';
  hdr.onclick = () => {
    const open = kids.style.display !== 'none';
    kids.style.display = open ? 'none' : 'block';
    hdr.querySelector('.etk-tw').textContent = open ? '▸' : '▾';
  };
  g.diagrams.forEach((d) => {
    const leaf = document.createElement('button');
    leaf.className = 'etk-tleaf';
    const n = etkFitParts(d.parts, d).length;
    leaf.innerHTML = `<span class="etk-lname">${esc(d.name)}</span>
                        <span class="etk-lcount">${n}</span>`;
    if (ETK_STATE.variant != null && !etkFitCount(d.parts, d))
      leaf.dataset.off = '1';
    leaf._btnr = d.btnr;
    leaf._parts = d.parts;
    leaf._diagram = d;
    leaf.onclick = () => onLeaf(leaf, d);
    kids.appendChild(leaf);
  });
  grp.appendChild(hdr);
  grp.appendChild(kids);
  return grp;
}

/**
 * Tree header with the My car / Show all toggle.
 * @param {HTMLElement} treeEl
 * @param {() => void} redraw - redraws the open diagram
 * @returns {HTMLDivElement}
 */
function etkTreeBanner(treeEl, redraw) {
  const banner = document.createElement('div');
  banner.className = 'etk-vinbanner';
  banner.innerHTML = `
    <div class="etk-vinbanner-veh">${esc(ETK_STATE.variantLabel || 'Filtered by variant')}</div>
    <div class="wiring-vinseg" role="group" aria-label="Diagram filter">
      <button type="button" class="wiring-vinseg-btn" data-mode="mine">My car</button>
      <button type="button" class="wiring-vinseg-btn" data-mode="all">Show all</button>
    </div>`;
  const seg = banner.querySelector('.wiring-vinseg');
  const apply = (on) => {
    ETK_STATE.showAll = !on;
    treeEl.classList.toggle('etk-fit-only', on);
    etkRefreshTreeCounts(treeEl);
    if (redraw) redraw();
    seg
      .querySelectorAll('.wiring-vinseg-btn')
      .forEach((b) =>
        b.classList.toggle('active', b.dataset.mode === (on ? 'mine' : 'all'))
      );
  };
  seg
    .querySelectorAll('.wiring-vinseg-btn')
    .forEach((b) => (b.onclick = () => apply(b.dataset.mode === 'mine')));
  apply(true);
  return banner;
}

/**
 * Show one main group.
 * @param {EtkBundle} data
 * @param {string} chassisId - any case
 * @param {EtkMainGroup} mg
 * @param {string|null} [openBtnr] - diagram to open, else the first
 * @returns {void}
 */
export function showEtkGroup(data, chassisId, mg, openBtnr = null) {
  const id = chassisId.toUpperCase();
  setLastScreen(() => showEtkGroup(data, id, mg));
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Parts', fn: showEtk },
    { label: dispChassis(id), fn: () => showEtkChassis(id) },
    { label: `${mg.hg} ${mg.name}` },
  ]);
  dom.view.innerHTML = '';
  // Hide the F-key bar; show the top bar Back button.
  document.body.classList.add('wds-nofkeys');
  document.body.classList.add('apps-section');

  const split = document.createElement('div');
  split.className = 'etk-split';
  split.innerHTML = `
    <div class="etk-body">
      <nav class="etk-nav"><div class="etk-tree" id="etk-tree"></div></nav>
      <div class="etk-view" id="etk-view"></div>
    </div>`;
  dom.view.appendChild(split);
  const treeEl = split.querySelector('#etk-tree');
  const viewEl = split.querySelector('#etk-view');
  // On a phone, data-pane shows either the tree or the diagram.
  const bodyEl = split.querySelector('.etk-body');
  const phone = () => window.matchMedia(ETK_PHONE_QUERY).matches;
  bodyEl.dataset.pane = 'tree';

  let selectedLeaf = null;
  let shownDiagram = null;
  ETK_STATE.showAll = false;
  if (ETK_STATE.variant != null)
    split.querySelector('.etk-nav').prepend(
      etkTreeBanner(treeEl, () => {
        if (shownDiagram) renderDiagram(data, id, shownDiagram, viewEl);
      })
    );
  const onLeaf = (leaf, d) => {
    if (selectedLeaf) selectedLeaf.classList.remove('active');
    leaf.classList.add('active');
    selectedLeaf = leaf;
    shownDiagram = d;
    renderDiagram(data, id, d, viewEl);
    if (phone()) bodyEl.dataset.pane = 'doc';
    if (typeof routeSetEtkDiagram === 'function') {
      routeSetEtkDiagram(id, mg.hg, d.btnr, ETK_STATE.vin);
    }
  };
  mg.groups.forEach((g) => treeEl.appendChild(etkTreeGroup(g, onLeaf)));

  // Open the requested diagram, expanding its group.
  let target = null;
  if (openBtnr) {
    target = [...treeEl.querySelectorAll('.etk-tleaf')].find(
      (l) => l._btnr === openBtnr
    );
    if (target) {
      const kids = target.closest('.etk-tkids');
      if (kids && kids.style.display === 'none') {
        const hdr = kids.previousElementSibling;
        if (hdr) hdr.click();
      }
      target.scrollIntoView({ block: 'center' });
    }
  }
  // Else the first diagram that fits.
  (
    target ||
    treeEl.querySelector('.etk-tleaf:not([data-off])') ||
    treeEl.querySelector('.etk-tleaf')
  )?.click();
  // On a phone, stay on the tree unless deep-linked.
  if (!openBtnr) bodyEl.dataset.pane = 'tree';

  dom.sbLeft.textContent = mg.name;
  // On a phone, Back from a diagram goes to the tree first.
  const leaveGroup = () => {
    if (phone() && bodyEl.dataset.pane === 'doc') {
      bodyEl.dataset.pane = 'tree';
      return;
    }
    showEtkChassis(id);
  };
  setActions([
    etkBackAction(leaveGroup),
    {
      key: 'p',
      keyLabel: 'P',
      label: 'Print',
      fn: () => {
        if (shownDiagram) printEtkDiagram(data, id, mg, shownDiagram);
      },
    },
  ]);
}

/**
 * Print one diagram and its filtered parts list.
 * @param {EtkBundle} data
 * @param {string} chassisId
 * @param {EtkMainGroup} mg
 * @param {EtkDiagram} d
 * @returns {void}
 */
function printEtkDiagram(data, chassisId, mg, d) {
  const parts = etkFitParts(d.parts, d);
  const groups =
    typeof etkRows === 'function'
      ? etkRows(parts, ETK_STATE)
      : parts.map((p) => ({ pos: p.pos, items: [{ part: p, line: null }] }));
  const month = (ym) => (typeof etkMonth === 'function' ? etkMonth(ym) : '');
  const rows = [];
  for (const g of groups)
    for (const it of g.items) {
      const ln = it.line || {};
      if (ln.n) rows.push(['', ln.n, '', '', '', '', '', '', '', '']);
      rows.push([
        it.part.pos,
        it.part.name,
        it.part.sup || '',
        ln.q || '1',
        month(ln.f),
        month(ln.t),
        ln.k || '',
        ln.a || '',
        ln.s || '',
        fmtSachnr(it.part.sachnr, it.part.pre),
      ]);
    }
  const veh = ETK_STATE.variantLabel || dispChassis(chassisId);
  printDoc({
    title: d.name,
    subtitle: veh,
    meta: [
      ['Main group', `${mg.hg} ${mg.name}`],
      ['Parts', String(parts.length)],
    ],
    sections: [
      printImage(etkImageUrl(data, d.img), d.name),
      printTable(
        [
          'No.',
          'Description',
          'Supplement',
          'Qty',
          'From',
          'Up to',
          'Kat',
          'Ge',
          'Le',
          'Part number',
        ],
        rows,
        ['pr-num', '', '', 'pr-num', '', '', '', '', '', 'pr-mono']
      ),
    ],
    footer: `${appName()} · BMW ETK · ${dispChassis(chassisId)} · printed ${new Date().toLocaleDateString()}`,
  });
}

/**
 * Draw one diagram and its filtered parts list.
 * @param {EtkBundle} data
 * @param {string} chassisId
 * @param {EtkDiagram} d
 * @param {HTMLElement} viewEl
 * @returns {void}
 */
function renderDiagram(data, chassisId, d, viewEl) {
  viewEl.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'etk-diagram';

  const title = document.createElement('div');
  title.className = 'etk-dtitle';
  title.textContent = d.name;
  wrap.appendChild(title);

  const url = etkImageUrl(data, d.img);
  /** @type {HTMLImageElement|null} */
  let figImg = null;
  /** @type {HTMLElement|null} */
  let figEl = null;
  if (url) {
    const fig = document.createElement('div');
    fig.className = 'etk-figure';
    const img = document.createElement('img');
    img.alt = d.name;
    img.loading = 'lazy';
    img.onload = () => {
      const w = img.naturalWidth;
      if (w && w < ETK_IMG_SMALL_PX)
        img.style.width = Math.min(w * ETK_IMG_UPSCALE, ETK_IMG_MAX_PX) + 'px';
    };
    img.src = url;
    img.title = 'Click to enlarge';
    fig.appendChild(img);
    fig.onclick = () => etkOpenLightbox(url, d.name, d.btnr, chassisId);
    wrap.appendChild(fig);
    figImg = img;
    figEl = fig;
  }

  // Options the rules ask about; an answer re-evaluates.
  const res = etkRulesFor(d, d.parts);
  if (res && res.conds.length)
    wrap.appendChild(
      etkConditionPanel(res, () => {
        renderDiagram(data, chassisId, d, viewEl);
        etkRefreshTreeCounts(document.getElementById('etk-tree'));
      })
    );

  const parts = etkFitParts(d.parts, d);

  const table = document.createElement('table');
  table.className = 'etk-parts';
  table.innerHTML =
    `<thead><tr><th class="etk-ctl"></th><th>No.</th><th>Description</th>` +
    `<th>Supplement</th><th class="etk-num">Qty</th><th>From</th>` +
    `<th>Up to</th><th class="etk-flag">Kat</th><th class="etk-flag">Ge</th>` +
    `<th class="etk-flag">Le</th><th>Part number</th></tr></thead>`;
  const tb = document.createElement('tbody');
  etkTableRows(tb, parts, (data.tree && data.tree.pt) || null);
  table.appendChild(tb);
  wrap.appendChild(table);
  viewEl.appendChild(wrap);
  viewEl.scrollTop = 0;

  // Release the previous overlay; its listeners outlive the DOM.
  if (etkDropHotspots) etkDropHotspots();
  etkDropHotspots = null;
  const token = ++etkRenderToken;
  if (figImg && figEl) {
    loadEtkHotspots(chassisId).then((hs) => {
      if (token !== etkRenderToken) return;
      const rects = hs && hs.bt ? hs.bt[d.btnr] : null;
      if (!rects || !rects.length) return;
      etkDropHotspots = etkAttachHotspots({
        img: figImg,
        layerHost: figEl,
        hotspots: rects,
        table,
        scrollRows: true,
      });
    });
  }
  const filtered = ETK_STATE.variant != null && parts.length < d.parts.length;
  dom.sbRight.textContent =
    `${parts.length} part${parts.length === 1 ? '' : 's'}` +
    (filtered ? ` (of ${d.parts.length})` : '');
}

/**
 * Yes / No / ? panel for the options a diagram's rules ask about.
 * @param {EtkRulesResult} res
 * @param {() => void} redraw
 * @returns {HTMLDivElement}
 */
function etkConditionPanel(res, redraw) {
  const box = document.createElement('div');
  box.className = 'etk-cond';
  const mark = { decided: '✓', open: '?', false: '✗' };
  const sum = res.rules
    .map((r) => `${r.k} ${mark[r.verdict] || '?'}`)
    .join(' · ');
  box.innerHTML =
    `<div class="etk-cond-h"><span class="etk-cond-t">Conditions</span>` +
    `<span class="etk-cond-sum" title="The rules on this diagram: decided, open, or not met">${esc(sum)}</span></div>`;
  for (const c of res.conds) {
    const row = document.createElement('div');
    row.className = 'etk-cond-row';
    if (c.fromOrder) row.dataset.order = '1';
    row.innerHTML =
      `<span class="etk-cond-name">${esc(c.name)}` +
      (c.code ? ` <span class="etk-cond-code">${esc(c.code)}</span>` : '') +
      `</span>` +
      `<span class="wiring-vinseg etk-cond-seg" role="group" aria-label="${esc(c.name)}">` +
      `<button type="button" class="wiring-vinseg-btn" data-v="1">Yes</button>` +
      `<button type="button" class="wiring-vinseg-btn" data-v="2">No</button>` +
      `<button type="button" class="wiring-vinseg-btn" data-v="0">?</button></span>`;
    row.querySelectorAll('.wiring-vinseg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === c.value);
      b.onclick = () => {
        if (!ETK_STATE.answers) ETK_STATE.answers = {};
        ETK_STATE.answers[c.id] = b.dataset.v;
        redraw();
      };
    });
    box.appendChild(row);
  }
  return box;
}

/**
 * The Part information dialog for one part.
 * @param {EtkPart} p
 * @param {object} ln - line shown for the car ({} when none)
 * @param {object|null} info - extra part record
 * @returns {void}
 */
function etkPartInfoDialog(p, ln, info) {
  const sec = etkPartInfoSections(p, ln, info, fmtSachnr);
  const facts = sec.facts.length
    ? `<dl class="etk-pi-facts">` +
      sec.facts
        .map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`)
        .join('') +
      `</dl>`
    : '';
  const note = sec.note
    ? `<div class="etk-pi-sec"><div class="etk-pi-h">Note</div>` +
      `<p class="etk-pi-note">${esc(sec.note)}</p></div>`
    : '';
  const tables = sec.tables
    .map(
      (t) =>
        `<div class="etk-pi-sec"><div class="etk-pi-h">${esc(t.title)}</div>` +
        `<table class="etk-pi-table"><thead><tr>` +
        t.cols.map((c) => `<th>${esc(c)}</th>`).join('') +
        `</tr></thead><tbody>` +
        t.rows
          .map(
            (r) =>
              `<tr>` +
              r
                .map(
                  (c, i) =>
                    `<td class="${t.cols[i] === 'Part number' ? 'etk-sachnr' : t.cols[i] === 'Qty' || t.cols[i] === 'Weight %' ? 'etk-num' : ''}">${esc(c)}</td>`
                )
                .join('') +
              `</tr>`
          )
          .join('') +
        `</tbody></table></div>`
    )
    .join('');
  const { overlay, close } = openModal(
    `<div class="modal etk-pi-modal" role="dialog" aria-modal="true">` +
      `<div class="modal-title">Part information</div>` +
      `<div class="modal-body">` +
      `<div class="etk-pi-head"><span class="etk-pi-num">${esc(sec.head.sachnr)}</span>` +
      `<span class="etk-pi-name">${esc(sec.head.name)}</span></div>` +
      facts +
      note +
      tables +
      `</div>` +
      `<div class="modal-actions"><button class="btn primary modal-confirm">` +
      `Close<span class="modal-key">Esc</span></button></div></div>`
  );
  overlay.querySelector('.modal-confirm').onclick = () => close();
  overlay.querySelector('.modal-confirm').focus();
}

/**
 * Fill the parts table; callouts with several parts fold into a group.
 * @param {HTMLTableSectionElement} tb
 * @param {EtkPart[]} parts - already filtered
 * @param {Object<string, object>|null} [pt] - Part information by part number
 * @returns {void}
 */
function etkTableRows(tb, parts, pt = null) {
  const groups =
    typeof etkRows === 'function'
      ? etkRows(parts, ETK_STATE)
      : (parts || []).map((p) => ({
          pos: String(p.pos == null ? '' : p.pos),
          name: p.name || '',
          items: [{ part: p, line: null }],
        }));
  const month = (ym) => (typeof etkMonth === 'function' ? etkMonth(ym) : '');
  /**
   * One part's row.
   * @param {{part: EtkPart, line: object|null}} it
   * @param {boolean} sub - under a group row
   * @returns {HTMLTableRowElement}
   */
  const itemRow = (it, sub) => {
    const p = it.part;
    const ln = it.line || {};
    const tr = document.createElement('tr');
    if (sub) tr.className = 'etk-sub';
    tr.innerHTML =
      `<td class="etk-ctl"><button type="button" class="etk-info" ` +
      `aria-label="Part information">i</button></td>` +
      `<td class="etk-pos">${esc(p.pos)}</td>` +
      `<td class="etk-name">${esc(p.name)}</td>` +
      `<td class="etk-sup">${esc(p.sup || '')}</td>` +
      `<td class="etk-qty etk-num">${esc(ln.q || '1')}</td>` +
      `<td class="etk-from">${esc(month(ln.f))}</td>` +
      `<td class="etk-to">${esc(month(ln.t))}</td>` +
      `<td class="etk-flag">${esc(ln.k || '')}</td>` +
      `<td class="etk-flag">${esc(ln.a || '')}</td>` +
      `<td class="etk-flag">${esc(ln.s || '')}</td>` +
      `<td class="etk-sachnr">${esc(fmtSachnr(p.sachnr, p.pre))}</td>`;
    tr.querySelector('.etk-info').onclick = (e) => {
      e.stopPropagation();
      etkPartInfoDialog(p, ln, pt && p.sachnr ? pt[p.sachnr] : null);
    };
    return tr;
  };
  for (const g of groups) {
    if (g.items.length === 1) {
      tb.appendChild(itemRow(g.items[0], false));
      continue;
    }
    const head = document.createElement('tr');
    head.className = 'etk-group';
    head.innerHTML =
      `<td class="etk-ctl"><button type="button" class="etk-tgl" ` +
      `aria-expanded="false" aria-label="Show ${g.items.length} parts">+</button></td>` +
      `<td class="etk-pos">${esc(g.pos)}</td>` +
      `<td class="etk-name">${esc(g.name)}</td>` +
      `<td class="etk-sup"></td><td class="etk-qty etk-num"></td>` +
      `<td class="etk-from"></td><td class="etk-to"></td>` +
      `<td class="etk-flag"></td><td class="etk-flag"></td><td class="etk-flag"></td>` +
      `<td class="etk-sachnr etk-count">${g.items.length} parts</td>`;
    tb.appendChild(head);
    const kids = g.items.map((it) => itemRow(it, true));
    for (const k of kids) {
      k.hidden = true;
      tb.appendChild(k);
    }
    const tgl = head.querySelector('.etk-tgl');
    const toggle = () => {
      const open = tgl.getAttribute('aria-expanded') === 'true';
      tgl.setAttribute('aria-expanded', open ? 'false' : 'true');
      tgl.textContent = open ? '+' : '−';
      for (const k of kids) k.hidden = open;
    };
    tgl.onclick = (e) => {
      e.stopPropagation();
      toggle();
    };
  }
}

/**
 * Restore the pane's callout overlay after the lightbox closes.
 * @param {string|undefined} btnr
 * @param {string|undefined} chassisId
 * @param {string|null} [pin] - callout to start pinned
 * @returns {void}
 */
function etkRestorePaneHotspots(btnr, chassisId, pin) {
  if (!btnr || !chassisId || typeof loadEtkHotspots !== 'function') return;
  const fig = document.querySelector('.etk-figure');
  const img = fig ? fig.querySelector('img') : null;
  if (!fig || !img) return;
  loadEtkHotspots(chassisId).then((hs) => {
    const rects = hs && hs.bt ? hs.bt[btnr] : null;
    if (!rects || !rects.length) return;
    if (etkDropHotspots || !img.isConnected) return;
    etkDropHotspots = etkAttachHotspots({
      img: /** @type {HTMLImageElement} */ (img),
      layerHost: /** @type {HTMLElement} */ (fig),
      hotspots: rects,
      table: document.querySelector('.etk-parts'),
      scrollRows: true,
      initialPin: pin || null,
    });
  });
}

const ETK_LOUPE_ZOOM = 2.5;

/** Magnifier diameter, px. */
const ETK_LOUPE_PX = 220;

/**
 * Enlarged drawing with a magnifier and the callout overlay.
 * @param {string} url
 * @param {string} name
 * @param {string} [btnr]
 * @param {string} [chassisId]
 * @returns {void}
 */
function etkOpenLightbox(url, name, btnr, chassisId) {
  if (typeof openModal !== 'function') return;
  const m = openModal(
    `<div class="etk-lightbox">
       <div class="etk-lightbox-head">
         <span class="etk-lightbox-title">${esc(name)}</span>
         <span class="etk-lightbox-hint">Move over the drawing to magnify</span>
         <button type="button" class="etk-lightbox-close" aria-label="Close">×</button>
       </div>
       <div class="etk-lightbox-plate">
         <img class="etk-lightbox-img" alt="${esc(name)}" src="${esc(url)}" />
         <div class="etk-loupe" hidden></div>
       </div>
     </div>`
  );
  const box = m.overlay.querySelector('.etk-lightbox');
  const img = box.querySelector('.etk-lightbox-img');
  const loupe = box.querySelector('.etk-loupe');
  box.querySelector('.etk-lightbox-close').onclick = () => m.close();

  /** @type {(() => void)|null} */
  let dropHs = null;
  /** @type {string|null} */
  let carry = null;
  /** @type {HTMLElement|null} */
  const paneTable = document.querySelector('.etk-parts');
  if (btnr && chassisId && typeof loadEtkHotspots === 'function') {
    loadEtkHotspots(chassisId).then((hs) => {
      if (!box.isConnected) return;
      const rects = hs && hs.bt ? hs.bt[btnr] : null;
      if (!rects || !rects.length) return;
      // Only one overlay may own the rows; the pane's is restored on close.
      if (etkDropHotspots) etkDropHotspots();
      etkDropHotspots = null;
      dropHs = etkAttachHotspots({
        img,
        layerHost: box.querySelector('.etk-lightbox-plate'),
        hotspots: rects,
        table: paneTable,
        scrollRows: false,
        // A pick closes the view and pins the callout in the pane.
        onPick: (pos) => {
          carry = pos;
          m.close();
        },
      });
    });
  }
  // Tear down when the box leaves the DOM, however it closed.
  if (typeof MutationObserver === 'function') {
    const gone = new MutationObserver(() => {
      if (box.isConnected) return;
      gone.disconnect();
      if (!dropHs) return;
      dropHs();
      dropHs = null;
      etkRestorePaneHotspots(btnr, chassisId, carry);
    });
    gone.observe(document.body, { childList: true });
  }
  loupe.style.width = loupe.style.height = ETK_LOUPE_PX + 'px';
  loupe.style.backgroundImage = `url("${url}")`;
  const plate = box.querySelector('.etk-lightbox-plate');
  // Track the plate, not the image, since the overlay covers the image.
  plate.onpointermove = (ev) => {
    const r = img.getBoundingClientRect();
    const pr = plate.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const fx = (ev.clientX - r.left) / r.width;
    const fy = (ev.clientY - r.top) / r.height;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) {
      loupe.hidden = true;
      return;
    }
    const bw = r.width * ETK_LOUPE_ZOOM;
    const bh = r.height * ETK_LOUPE_ZOOM;
    loupe.hidden = false;
    loupe.style.left = ev.clientX - pr.left - ETK_LOUPE_PX / 2 + 'px';
    loupe.style.top = ev.clientY - pr.top - ETK_LOUPE_PX / 2 + 'px';
    loupe.style.backgroundSize = `${bw}px ${bh}px`;
    loupe.style.backgroundPosition = `${ETK_LOUPE_PX / 2 - fx * bw}px ${ETK_LOUPE_PX / 2 - fy * bh}px`;
    if (typeof etkLoupeMarks === 'function')
      etkLoupeMarks(loupe, plate, img, fx, fy, bw, bh);
  };
  plate.onpointerleave = () => {
    loupe.hidden = true;
  };
}
