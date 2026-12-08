/**
 * @file Fault codes screen: offline search of the fault database by text,
 * chassis and module.
 */

/* exported showLookup */

/** Search input debounce, in ms. */
const LOOKUP_DEBOUNCE_MS = 120;

/** Delay before focusing the search box, in ms. */
const LOOKUP_FOCUS_MS = 30;

/**
 * The search box and the two filter slots.
 * @returns {{ el: HTMLDivElement, input: HTMLInputElement, clearBtn: HTMLButtonElement, chassisSlot: HTMLElement, moduleSlot: HTMLElement }}
 */
function lookupControls() {
  const el = document.createElement('div');
  el.className = 'lookup-controls';
  el.innerHTML = `
    <div class="lookup-search">
      <span class="lookup-search-icon">⌕</span>
      <input class="lookup-input" type="text" placeholder="Search fault text or code…"
             spellcheck="false" autocomplete="off" value="${esc(lookupState.q)}" />
      <button class="lookup-clear" title="Clear" hidden>×</button>
    </div>
    <div class="lookup-filters">
      <label class="lookup-filter">
        <span class="lookup-filter-lbl">Chassis</span>
        <span class="lookup-filter-slot" id="slot-chassis"></span>
      </label>
      <label class="lookup-filter">
        <span class="lookup-filter-lbl">Module</span>
        <span class="lookup-filter-slot" id="slot-module"></span>
      </label>
    </div>`;
  return {
    el,
    input: el.querySelector('.lookup-input'),
    clearBtn: el.querySelector('.lookup-clear'),
    chassisSlot: el.querySelector('#slot-chassis'),
    moduleSlot: el.querySelector('#slot-module'),
  };
}

/**
 * A result row's code cell, with the P-code above the hex when known.
 * @param {string} code - '' if unknown
 * @returns {string} HTML
 */
function lookupCodeCell(code) {
  if (!code) return `<span class="lookup-code lookup-code-none">—</span>`;
  const pc = typeof pcodeForHex === 'function' ? pcodeForHex(code) : null;
  return pc
    ? `<span class="lookup-code lookup-code-stack"><span class="lookup-pcode">${esc(pc)}</span><span class="lookup-hex">${esc(code)}</span></span>`
    : `<span class="lookup-code">${esc(code)}</span>`;
}

/**
 * One result row; opens the fault detail when there is one.
 * @param {LookupResultGroup} g
 * @param {LookupFaultRow} row
 * @returns {HTMLDivElement}
 */
function lookupResultRow(g, [k, en, code]) {
  const row = document.createElement('div');
  row.className = 'lookup-row';
  const keyCell =
    g.scheme === 'text'
      ? `<span class="lookup-key lookup-key-text">${esc(k)}</span>`
      : '';
  const hasDetail = !!code && lookupVariantsFor(code).length > 0;
  row.innerHTML =
    `${lookupCodeCell(code)}${keyCell}<span class="lookup-en">${esc(en)}</span>` +
    (hasDetail ? '<span class="lookup-more" aria-hidden="true">›</span>' : '');
  if (hasDetail) {
    row.classList.add('lookup-expandable');
    row.onclick = () => openFaultModal(code, en, g.sgbd);
  }
  return row;
}

/**
 * One module's result card, with up to `limit` rows.
 * @param {LookupResultGroup} g
 * @param {number} limit
 * @returns {{ el: HTMLDivElement, shown: number }}
 */
function lookupResultGroup(g, limit) {
  const card = document.createElement('div');
  card.className = 'lookup-group';
  card.innerHTML = `
        <div class="lookup-group-head">
          <span class="lookup-chip">${esc(g.chassis)}</span>
          <span class="lookup-group-name">${esc(lookupModuleLabel(g.chassis, g.module))}</span>
          ${g.sgbd ? `<span class="lookup-group-sgbd">${esc(g.sgbd)}</span>` : ''}
          <span class="lookup-group-count">${g.rows.length}</span>
        </div>`;
  const body = document.createElement('div');
  body.className = 'lookup-rows';
  const rowsToShow = g.rows.slice(0, Math.max(0, limit));
  for (const row of rowsToShow) body.appendChild(lookupResultRow(g, row));
  card.appendChild(body);
  return { el: card, shown: rowsToShow.length };
}

/**
 * The count line over the results.
 * @param {LookupSearchResult} res
 * @param {LookupTerm[]} terms
 * @returns {string}
 */
function lookupCountText(res, terms) {
  const { total, groups, useHiByte } = res;
  if (!total) {
    return terms.length
      ? `No faults match “${lookupState.q}”.`
      : 'No faults in scope.';
  }
  const scope = lookupState.chassis || 'all chassis';
  const capped = total > LOOKUP_MAX;
  // Say when results matched by the high byte only.
  const byLoc = useHiByte && terms.some((t) => t.hi);
  return (
    `${total.toLocaleString()} fault${total === 1 ? '' : 's'} across ${groups.length} module${groups.length === 1 ? '' : 's'} · ${scope}` +
    (byLoc ? ' · matched by location byte' : '') +
    (capped ? ` · showing first ${LOOKUP_MAX}` : '')
  );
}

/**
 * Show the fault lookup screen.
 * @returns {Promise<void>}
 */
async function showLookup() {
  document.body.classList.add('apps-section'); // the desktop Back arrow
  cancelSweep();
  lastScreen = showLookup;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Fault codes' },
  ]);
  const _mine = screenOwner();
  sbLeft.textContent = 'diagnostics';
  // No F-key bar here; Esc still goes back.
  document.body.classList.add('wds-nofkeys');

  // INPA layout: a Windows-style tool window; modern: a page.
  let host = view;
  let statusHost = null;
  if (typeof inpaMode === 'function' && inpaMode()) {
    view.innerHTML = `<div class="t32-win js-win lk-win">
      <div class="t32-titlebar">Fault codes</div>
      <div class="js-win-body"></div>
      <div class="js-win-status"></div>
    </div>`;
    host = view.querySelector('.js-win-body');
    statusHost = view.querySelector('.js-win-status');
    if (typeof winMaximizable === 'function')
      winMaximizable(view.querySelector('.lk-win'));
  } else {
    view.innerHTML = head('Reference', 'Fault codes');
  }

  // Loading state while the fault index loads.
  const loading = document.createElement('div');
  loading.className = 'empty';
  loading.innerHTML =
    '<span class="loader"></span><span>Loading fault database…</span>';
  host.appendChild(loading);

  // Set once the controls exist; the metadata may load first.
  let rerender = null;
  if (typeof loadPcodes === 'function') loadPcodes();
  // Re-render when the fault metadata arrives.
  if (typeof loadFaultMeta === 'function')
    loadFaultMeta().then(() => {
      if (
        rerender &&
        (lookupState.q || lookupState.chassis || lookupState.module)
      )
        rerender();
    });
  try {
    await loadFaultIndex();
  } catch (e) {
    loading.innerHTML = errorBlock(e.message, 'red');
    return;
  }
  loading.remove();

  /** @type {LookupIndexEntry[]} */
  const index = window.BMW_FAULT_INDEX || [];
  const inpa = typeof inpaMode === 'function' && inpaMode();

  const controls = lookupControls();
  if (!_mine()) return;
  host.appendChild(controls.el);
  const { input, clearBtn } = controls;

  // Count line (on the status line in INPA layout) and results.
  const countLine = document.createElement('div');
  countLine.className = 'lookup-count';
  if (!_mine()) return;
  (statusHost || host).appendChild(countLine);

  const results = document.createElement('div');
  results.className = 'lookup-results';
  if (!_mine()) return;
  host.appendChild(results);

  const chassisDd = lookupDropdown(
    'All chassis',
    lookupChassisOptions(index),
    lookupState.chassis,
    (v) => {
      lookupState.chassis = v;
      lookupState.module = '';
      rebuildModuleControl();
      render();
    }
  );
  controls.chassisSlot.appendChild(chassisDd.el);

  /** Rebuild the module control: a dropdown, or in INPA layout a picker button. */
  function rebuildModuleControl() {
    controls.moduleSlot.innerHTML = '';
    if (inpa) {
      const moduleBtn = document.createElement('button');
      moduleBtn.type = 'button';
      moduleBtn.className = 'lkd-btn lkd-inpa-btn';
      const cur = lookupState.module
        ? lookupModuleLabel(lookupState.chassis, lookupState.module)
        : 'All modules';
      moduleBtn.innerHTML = `<span class="lkd-val${lookupState.module ? '' : ' lkd-placeholder'}">${esc(cur)}</span><span class="lkd-caret">▾</span>`;
      moduleBtn.onclick = () =>
        lookupOpenInpaModulePicker(
          index,
          // No chassis yet: open the chassis dropdown.
          () => chassisDd.el.querySelector('.lkd-btn').click(),
          (moduleName) => {
            lookupState.module = moduleName;
            rebuildModuleControl();
            render();
          }
        );
      controls.moduleSlot.appendChild(moduleBtn);
    } else {
      const moduleDd = lookupDropdown(
        'All modules',
        lookupModuleOptions(index),
        lookupState.module,
        (v) => {
          lookupState.module = v;
          render();
        }
      );
      controls.moduleSlot.appendChild(moduleDd.el);
    }
  }
  rebuildModuleControl();

  /** Run the search for the current state and draw the results. */
  function render() {
    const terms = lookupParseTerms(lookupState.q);
    clearBtn.hidden = !lookupState.q;

    // Nothing to search: prompt instead of listing everything.
    if (!terms.length && !lookupState.chassis && !lookupState.module) {
      results.innerHTML = '';
      countLine.textContent =
        'Search a fault code or description, or select a chassis / module to get started.';
      sbRight.textContent = '';
      return;
    }

    const res = lookupSearch(index, terms);
    const { groups, total } = res;
    countLine.textContent = lookupCountText(res, terms);
    sbRight.textContent = total
      ? `${total.toLocaleString()} match${total === 1 ? '' : 'es'}`
      : '0 matches';

    results.innerHTML = '';
    if (!total) return;
    let shown = 0;
    const frag = document.createDocumentFragment();
    for (const g of groups) {
      if (shown >= LOOKUP_MAX) break;
      const card = lookupResultGroup(g, LOOKUP_MAX - shown);
      frag.appendChild(card.el);
      shown += card.shown;
    }
    results.appendChild(frag);
  }
  rerender = render;

  let debounce = null;
  input.oninput = () => {
    lookupState.q = input.value;
    clearTimeout(debounce);
    debounce = setTimeout(render, LOOKUP_DEBOUNCE_MS);
  };
  clearBtn.onclick = () => {
    input.value = '';
    lookupState.q = '';
    render();
    input.focus();
  };

  render();
  setTimeout(() => input.focus(), LOOKUP_FOCUS_MS);

  // Re-render once the readable ECU labels load.
  lookupEnsureLabels(index, [...new Set(index.map((e) => e.chassis))]).then(
    () => {
      rebuildModuleControl();
      render();
    }
  );

  if (!_mine()) return;
  setActions([
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: () => showApps(),
    },
    {
      key: '1',
      label: 'Clear filters',
      fn: () => {
        lookupState.q = '';
        lookupState.chassis = '';
        lookupState.module = '';
        input.value = '';
        chassisDd.set('');
        rebuildModuleControl();
        render();
        input.focus();
      },
    },
  ]);

  lookupOpenSharedFault();
}

/**
 * Open the fault named by a shared link (?dtc=HEX), unless a fault dialog is
 * already open.
 * @returns {void}
 */
function lookupOpenSharedFault() {
  const dtc = getDtcParam();
  if (!dtc || document.querySelector('.fault-modal')) return;
  (async () => {
    if (typeof loadFaultMeta === 'function') await loadFaultMeta();
    if (!getDtcParam()) return; // Closed before the data loaded.
    // One hex can belong to many modules: pick the variant by the link's SGBD.
    const v = lookupPickVariant(lookupVariantsFor(dtc.hex), dtc.sgbd, null);
    // The link's own name and SGBD win.
    openFaultModal(
      dtc.hex,
      dtc.name || (v ? v.name : ''),
      dtc.sgbd || (v ? v.sgbd : '')
    );
  })();
}
