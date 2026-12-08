/**
 * @file Tuning screen: the definition tree, and its links to the hex view.
 */

/* exported tnRenderDefs, tnOpenItemAt, tnSpotlight, tnDefsDeselect */

const TN_FILTER_DEBOUNCE_MS = 100;

/**
 * Render the whole definition pane.
 * @param {TuningEditor} ed
 * @returns {void}
 */
function tnRenderDefs(ed) {
  const els = ed.els;
  const def = tuningState.def;
  // Keep the scroll position across rebuilds.
  const was = els.defs.querySelector('.tn-defs-list');
  const scrolled = was ? was.scrollTop : 0;
  els.defs.innerHTML = '';
  if (!def) {
    els.defs.appendChild(tnDefsEmptyState());
    return;
  }

  const searchWrap = document.createElement('div');
  searchWrap.className = 'tn-defs-search';
  searchWrap.innerHTML = `
      <span class="tn-defs-title">${esc(def.header.deftitle || 'Definition')}</span>
      <input type="text" class="tn-defs-filter" placeholder="Filter parameters…"
             spellcheck="false" autocomplete="off" value="${esc(tuningState.filter)}" />`;
  els.defs.appendChild(searchWrap);
  const filterInput = searchWrap.querySelector('.tn-defs-filter');

  const listWrap = document.createElement('div');
  listWrap.className = 'tn-defs-list';
  const catName = tnCategoryNamer(def);
  // Plain-named list, if any; the "open on the ECU" filter always shows the full tree.
  const comfort = tnComfortFor(def);
  const comfortOn = () => !!comfort && tnComfortModeGet();
  let kindBar = null;
  const renderList = () => {
    const short = comfortOn() && !tuningState.liveOnly;
    if (kindBar) kindBar.style.display = short ? 'none' : '';
    if (short) tnRenderComfortList(ed, listWrap, comfort);
    else tnRenderDefList(ed, listWrap, def, catName);
  };

  if (comfort) {
    const mode = document.createElement('div');
    mode.className = 'seg tn-defs-mode';
    mode.innerHTML =
      '<button type="button" class="seg-btn" data-mode="comfort">Comfort</button>' +
      '<button type="button" class="seg-btn" data-mode="expert">Expert</button>';
    const paintMode = () => {
      for (const b of mode.querySelectorAll('.seg-btn'))
        b.classList.toggle(
          'active',
          (b.dataset.mode === 'comfort') === comfortOn()
        );
    };
    mode.onclick = (e) => {
      const b = e.target.closest('.seg-btn');
      if (!b) return;
      tnComfortModeSet(b.dataset.mode === 'comfort');
      // The two trees name their sections differently.
      tuningState.openCats = null;
      paintMode();
      renderList();
    };
    paintMode();
    els.defs.appendChild(mode);
  }

  kindBar = tnRenderKindBar(def, renderList);
  if (kindBar) els.defs.appendChild(kindBar);
  els.defs.appendChild(listWrap);

  let debounce = null;
  filterInput.oninput = () => {
    tuningState.filter = filterInput.value;
    clearTimeout(debounce);
    debounce = setTimeout(renderList, TN_FILTER_DEBOUNCE_MS);
  };

  renderList();
  listWrap.scrollTop = scrolled;
}

/**
 * The kind filter chips, one per kind present.
 * @param {XdfFile} def
 * @param {() => void} onChange - re-renders the list
 * @returns {HTMLDivElement|null} null when there is only one kind
 */
function tnRenderKindBar(def, onChange) {
  const kindCounts = new Map();
  for (const it of def.items) {
    kindCounts.set(it.kind, (kindCounts.get(it.kind) || 0) + 1);
  }
  const presentKinds = [...kindCounts.keys()].sort(
    (a, b) => kindCounts.get(b) - kindCounts.get(a)
  );
  if (presentKinds.length <= 1) return null;

  const kindBar = document.createElement('div');
  kindBar.className = 'tn-kind-bar';
  const paintKinds = () => {
    const on = tuningState.kinds;
    kindBar.innerHTML = presentKinds
      .map((k) => {
        const sel = !on || on.has(k);
        return (
          `<button type="button" class="tn-kind-chip tn-kind-${esc(k)}` +
          `${sel ? ' on' : ''}" data-kind="${esc(k)}"` +
          ` title="${esc(k)} — click to show only this, click again for all">` +
          `<span class="tn-kind-chip-t">${esc(TN_KIND_LABEL[k] || k)}</span>` +
          `<span class="tn-kind-chip-n">${kindCounts.get(k)}</span>` +
          `</button>`
        );
      })
      .join('');
  };
  paintKinds();
  kindBar.addEventListener('click', (e) => {
    const b = e.target.closest('.tn-kind-chip');
    if (!b) return;
    const k = b.dataset.kind;
    const cur = tuningState.kinds;
    if (!cur) {
      tuningState.kinds = new Set([k]);
    } else if (cur.has(k)) {
      cur.delete(k);
      // None left means all.
      if (!cur.size) tuningState.kinds = null;
    } else {
      cur.add(k);
      if (cur.size === presentKinds.length) tuningState.kinds = null;
    }
    paintKinds();
    onChange();
  });
  return kindBar;
}

/**
 * Category index to name lookup.
 * @param {XdfFile} def
 * @returns {(idx: number) => string}
 */
function tnCategoryNamer(def) {
  const cats = def.header.categories || [];
  return (idx) => {
    const c = cats.find((x) => x.index === idx);
    return c ? c.name : `Category ${idx}`;
  };
}

/**
 * Group the filtered items by category; uncategorised go under "Other".
 * @param {XdfFile} def
 * @param {string} filter
 * @param {(idx: number) => string} catName
 * @returns {Map<string, XdfItem[]>}
 */
function tnBuildGroups(def, filter, catName) {
  const f = filter.trim().toLowerCase();
  const kinds = tuningState.kinds;
  // Live mode's "open on the ECU" filter.
  const live =
    tuningState.liveOnly && typeof tnLiveOpenItems === 'function'
      ? tnLiveOpenItems()
      : null;
  const match = (it) =>
    (!live || live.has(it)) &&
    (!kinds || kinds.has(it.kind)) &&
    (!f ||
      (it.title || '').toLowerCase().includes(f) ||
      (it.description || '').toLowerCase().includes(f) ||
      it.kind.includes(f));
  const groups = new Map();
  const push = (name, it) => {
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(it);
  };
  for (const it of def.items) {
    if (!match(it)) continue;
    if (it.categoryIndices && it.categoryIndices.length) {
      for (const ci of it.categoryIndices) push(catName(ci), it);
    } else {
      push('Other', it);
    }
  }
  return groups;
}

/**
 * Render the category sections into `listWrap`.
 * @param {TuningEditor} ed
 * @param {HTMLElement} listWrap
 * @param {XdfFile} def
 * @param {(idx: number) => string} catName
 * @returns {void}
 */
function tnRenderDefList(ed, listWrap, def, catName) {
  const scrolled = listWrap.scrollTop;
  listWrap.innerHTML = '';
  const groups = tnBuildGroups(def, tuningState.filter, catName);
  if (!groups.size) {
    listWrap.appendChild(
      makeEmpty(
        '⌕',
        tuningState.liveOnly
          ? 'Nothing is open on the ECU.'
          : 'No parameters match.',
        ''
      )
    );
    return;
  }
  if (!tuningState.openCats) tuningState.openCats = new Set();
  if (!tuningState.shutCats) tuningState.shutCats = new Set();
  const open = tuningState.openCats;
  const shut = tuningState.shutCats; // collapsed while filtering
  const filtering =
    !!tuningState.filter.trim() ||
    !!tuningState.kinds ||
    !!tuningState.liveOnly;

  let shown = 0;
  for (const [name, items] of groups) {
    const holdsSelected =
      tuningState.selectedId != null &&
      items.some((it) => it.key === tuningState.selectedId);
    // Filtering opens every match except sections the user collapsed; the
    // section holding the selected row is always open.
    const isOpen =
      holdsSelected || (filtering ? !shut.has(name) : open.has(name));

    const cat = document.createElement('div');
    cat.className = 'tn-cat' + (isOpen ? ' open' : '');
    cat.innerHTML = `<button class="tn-cat-head" type="button"
            aria-expanded="${isOpen ? 'true' : 'false'}">
            <span class="tn-cat-caret">${isOpen ? '▾' : '▸'}</span>
            <span class="tn-cat-name">${esc(name)}</span>
            <span class="tn-cat-count">${items.length}</span>
          </button>`;
    const body = document.createElement('div');
    body.className = 'tn-cat-body';
    if (isOpen) {
      for (const it of items) {
        shown++;
        body.appendChild(tnRenderItemRow(ed, it));
      }
    } else {
      shown += items.length;
    }
    cat.appendChild(body);

    cat.querySelector('.tn-cat-head').onclick = () => {
      if (holdsSelected) {
        // The open row holds the section open: deselect it too.
        tnDefsDeselect(ed);
        open.delete(name);
        if (filtering) shut.add(name);
      } else if (filtering) {
        if (shut.has(name)) shut.delete(name);
        else shut.add(name);
      } else if (open.has(name)) {
        open.delete(name);
      } else {
        open.add(name);
      }
      tnRenderDefList(ed, listWrap, def, catName);
    };
    listWrap.appendChild(cat);
  }
  listWrap.scrollTop = scrolled;
  if (ed.els.hexMeta) ed.els.hexMeta.dataset.shown = String(shown);
}

/**
 * Deselect the open tree row and clear its highlight.
 * @param {TuningEditor} ed
 * @returns {void}
 */
function tnDefsDeselect(ed) {
  tuningState.selectedId = null;
  tuningState.highlight = null;
  ed.hex.refresh();
}

/**
 * One definition row; opening it shows its editor (one open row at a time).
 * @param {TuningEditor} ed
 * @param {XdfItem} item
 * @param {string} [label] - plainer display name
 * @returns {HTMLDivElement}
 */
function tnRenderItemRow(ed, item, label) {
  const row = document.createElement('div');
  row.className =
    'tn-item' + (tuningState.selectedId === item.key ? ' open' : '');
  row.dataset.key = item.key;
  const kindTag = TN_KIND_LABEL[item.kind] || item.kind;
  const addr = tnItemAddress(item);
  row.innerHTML = `
      <button class="tn-item-head" type="button">
        <span class="tn-item-kind tn-kind-${item.kind}">${kindTag}</span>
        <span class="tn-item-title"${label ? ` title="${esc(item.title || '')}"` : ''}>${esc(label || item.title || '(untitled)')}</span>
        <span class="tn-item-live-at">${typeof tnLiveItemBadge === 'function' ? tnLiveItemBadge(item) : ''}</span>
        <span class="tn-item-addr">${addr != null ? '0x' + addr.toString(16).toUpperCase() : ''}</span>
      </button>
      <div class="tn-item-body"></div>`;
  const headBtn = row.querySelector('.tn-item-head');
  const body = row.querySelector('.tn-item-body');
  headBtn.onclick = () => {
    const isOpen = tuningState.selectedId === item.key;
    // Keep the pressed row in place when a row above closes.
    const list = row.closest('.tn-defs-list');
    const before = headBtn.getBoundingClientRect().top;
    const hold = () => {
      if (list) list.scrollTop += headBtn.getBoundingClientRect().top - before;
    };
    ed.els.defs.querySelectorAll('.tn-item.open').forEach((n) => {
      n.classList.remove('open');
      const b = n.querySelector('.tn-item-body');
      if (b) b.innerHTML = '';
    });
    hold();
    if (isOpen) {
      tuningState.selectedId = null;
      tuningState.highlight = null;
      ed.hex.refresh();
      return;
    }
    tuningState.selectedId = item.key;
    row.classList.add('open');
    tnRenderEditor(ed, item, body);
    tnSpotlight(ed, item);
  };
  if (tuningState.selectedId === item.key) {
    tnRenderEditor(ed, item, body);
    tnSpotlight(ed, item, { noScroll: !!ed.suppressSpotlightScroll });
  }
  return row;
}

/**
 * Open the parameter that owns byte `off`.
 * @param {TuningEditor} ed
 * @param {number} off
 * @param {{ modal?: boolean }} [opts] - `modal:false` selects a table without opening it
 * @returns {boolean} false on an unmapped byte
 */
function tnOpenItemAt(ed, off, opts = {}) {
  const rec = tnOwnerRecordAt(off);
  if (!rec) return false;

  tuningState.highlight = { start: rec.start, end: rec.end };
  tuningState.selectedId = rec.item.key;

  // The re-render opens the selected row's section.
  ed.suppressSpotlightScroll = true;
  try {
    tnRenderDefs(ed);
  } finally {
    ed.suppressSpotlightScroll = false;
  }
  const row = ed.els.defs.querySelector(`.tn-item.open`);
  if (row && row.scrollIntoView) {
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  ed.hex.selectRegion(
    { start: rec.start, end: rec.end },
    { scroll: false, label: rec.item.title || '' }
  );
  ed.hex.refresh();

  if (opts.modal !== false && rec.item.kind === 'table' && tuningState.bin) {
    tnOpenTableModal(ed, rec.item);
  }
  return true;
}

/**
 * Highlight an item's bytes in the hex view; unless noScroll, also select
 * and scroll to them.
 * @param {TuningEditor} ed
 * @param {XdfItem} item
 * @param {{ noScroll?: boolean }} [opts]
 * @returns {void}
 */
function tnSpotlight(ed, item, opts = {}) {
  const range = tnItemByteRange(item);
  tuningState.highlight = range;
  ed.hex.refresh();
  if (range && !opts.noScroll)
    ed.hex.selectRegion(range, { scroll: true, label: item.title || '' });
}
