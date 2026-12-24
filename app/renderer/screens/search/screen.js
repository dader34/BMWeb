/**
 * @file Job search app: finds any INPA key or screen and opens the module
 * there. The query lives in the route (#apps/job-search/<query>).
 */

/* exported showJobSearch, jobSearchState, jobSearchChassisOptions */

const JOB_SEARCH_DEBOUNCE_MS = 140;

/** Delay before focusing the box, after paint. */
const JOB_SEARCH_FOCUS_MS = 30;

/** Query and filter, kept across visits. */
const jobSearchState = { q: '', chassis: '' };

/**
 * Build the search box with the fault lookup's controls.
 * @returns {{el: HTMLDivElement, input: HTMLInputElement, clearBtn: HTMLButtonElement}}
 */
function jobSearchControls() {
  const el = document.createElement('div');
  el.className = 'lookup-controls';
  el.innerHTML = `
    <div class="lookup-search">
      <span class="lookup-search-icon">⌕</span>
      <input class="lookup-input" type="text" spellcheck="false"
             autocomplete="off"
             placeholder="Search every INPA screen: fault memory, lambda, FS_LESEN…"
             value="${esc(jobSearchState.q)}" />
      <button class="lookup-clear" title="Clear" hidden>×</button>
    </div>
    <div class="lookup-filters">
      <label class="lookup-filter">
        <span class="lookup-filter-lbl">Chassis</span>
        <span class="lookup-filter-slot"></span>
      </label>
    </div>`;
  return {
    el,
    input: el.querySelector('.lookup-input'),
    clearBtn: el.querySelector('.lookup-clear'),
    chassisSlot: el.querySelector('.lookup-filter-slot'),
  };
}

/**
 * Chassis filter rows with entry counts, "All chassis" first.
 * @param {SearchIndex} index
 * @returns {Array<{val: string, label: string, meta?: string, count: number}>}
 */
function jobSearchChassisOptions(index) {
  const mods = (index && index.modules) || [];
  const entries = (index && index.entries) || [];
  const perModule = new Map();
  for (const e of entries) perModule.set(e.i, (perModule.get(e.i) || 0) + 1);
  const counts = new Map();
  mods.forEach((m, i) => {
    const n = perModule.get(i) || 0;
    for (const c of m.chassis || []) counts.set(c, (counts.get(c) || 0) + n);
  });
  const rows = [...counts.keys()].sort().map((id) => ({
    val: id,
    label: id,
    meta: (typeof CHASSIS_TAG !== 'undefined' && CHASSIS_TAG[id]) || '',
    count: counts.get(id),
  }));
  return [{ val: '', label: 'All chassis', count: entries.length }].concat(
    rows
  );
}

/**
 * The count line.
 * @param {SearchResult} res
 * @returns {string}
 */
function jobSearchCountText(res) {
  if (!res.total) return 'No matches.';
  const capped =
    res.shown < res.total ? ` · showing the best ${res.shown}` : '';
  return `${res.total} result${res.total === 1 ? '' : 's'}${capped}`;
}

/**
 * Show the Job search screen.
 * @param {string|null} [query] - from the route
 * @returns {Promise<void>}
 */
async function showJobSearch(query) {
  document.body.classList.add('apps-section');
  cancelSweep();
  if (typeof query === 'string') jobSearchState.q = query;
  lastScreen = () => showJobSearch();
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Job search' },
  ]);
  const _mine = screenOwner();
  sbLeft.textContent = 'job search';
  // No F-key bar; Esc still goes back.
  document.body.classList.add('wds-nofkeys');

  const classic = inpaMode();
  let host = view;
  let statusHost = null;
  if (classic) {
    view.innerHTML = `<div class="t32-win js-win">
      <div class="t32-titlebar">Job search</div>
      <div class="js-win-body"></div>
      <div class="js-win-status"></div>
    </div>`;
    host = view.querySelector('.js-win-body');
    statusHost = view.querySelector('.js-win-status');
    if (typeof winMaximizable === 'function')
      winMaximizable(view.querySelector('.js-win'));
  } else {
    view.innerHTML = head(
      'Reference',
      'Job search',
      "Search every screen and key in INPA's scripts by what it does, then " +
        'open the module right there. Works offline, no cable needed.'
    );
  }

  const controls = jobSearchControls();
  host.appendChild(controls.el);
  const { input, clearBtn, chassisSlot } = controls;

  const countLine = document.createElement('div');
  countLine.className = 'lookup-count';
  (statusHost || host).appendChild(countLine);

  const results = document.createElement('div');
  results.className = 'job-search-results';
  host.appendChild(results);

  // Load the index on open, before the first keystroke.
  let index = searchIndexPeek();
  if (!index) {
    countLine.textContent = '';
    results.innerHTML =
      '<div class="empty"><span class="loader"></span>' +
      '<span>Loading the script index…</span></div>';
    index = await searchIndexLoad();
    if (!index) {
      results.innerHTML = errorBlock(
        'No script index in this build. Re-run the export ' +
          '(tools/export/web_export.py) to add one.'
      );
      countLine.textContent = '';
      setActions([
        {
          key: 'Escape',
          keyLabel: 'Esc',
          label: 'Back',
          kind: 'back',
          fn: () => showApps(),
        },
      ]);
      return;
    }
  }

  // chassis filter
  if (typeof lookupDropdown === 'function') {
    const dd = lookupDropdown(
      'All chassis',
      jobSearchChassisOptions(index),
      jobSearchState.chassis,
      (v) => {
        jobSearchState.chassis = v;
        render();
      }
    );
    chassisSlot.appendChild(dd.el);
  }

  /** The query the results on screen are for. */
  let drawn = null;

  /**
   * Run and draw the current query.
   * @returns {void}
   */
  function render() {
    const q = jobSearchState.q;
    drawn = q;
    if (typeof routeSetJobSearch === 'function') routeSetJobSearch(q);
    clearBtn.hidden = !q;
    if (!searchTerms(q).length) {
      countLine.textContent = '';
      results.innerHTML = jobSearchEmptyHtml();
      sbRight.textContent = '';
      return;
    }
    const res = searchRun(index, q, { chassis: jobSearchState.chassis });
    countLine.textContent = jobSearchCountText(res);
    sbRight.textContent = res.total ? `${res.total} results` : '';
    if (!res.total) {
      searchRenderMessage(
        results,
        jobSearchState.chassis
          ? `Nothing matches “${q.trim()}” on ${dispChassis(jobSearchState.chassis)}.`
          : `Nothing matches “${q.trim()}”.`
      );
      return;
    }
    searchRenderResults(results, res, (hit, chassis) =>
      searchOpenHit(hit, chassis)
    );
  }

  let debounce = null;
  input.oninput = () => {
    jobSearchState.q = input.value;
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      if (_mine()) render();
    }, JOB_SEARCH_DEBOUNCE_MS);
  };
  input.onkeydown = (ev) => {
    if (ev.key === 'Enter') {
      // Search now if the results are for another query, else open the first.
      ev.preventDefault();
      clearTimeout(debounce);
      jobSearchState.q = input.value;
      if (drawn !== input.value) {
        render();
        return;
      }
      const first = results.querySelector('.search-row');
      if (first) first.click();
    }
  };
  clearBtn.onclick = () => {
    input.value = '';
    jobSearchState.q = '';
    render();
    input.focus();
  };

  render();
  setTimeout(() => input.focus(), JOB_SEARCH_FOCUS_MS);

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
      label: 'Clear',
      fn: () => {
        input.value = '';
        jobSearchState.q = '';
        render();
        input.focus();
      },
    },
  ]);
}

/**
 * The empty-query help.
 * @returns {string} HTML
 */
function jobSearchEmptyHtml() {
  return `
    <div class="empty">
      <div class="empty-big">Search INPA's scripts</div>
      <div>Every menu key and screen in every module this build ships,
        by its label in English or German, the screen it opens, the jobs it
        sends, or the result keys it reads.</div>
    </div>`;
}

if (typeof window !== 'undefined') {
  window.showJobSearch = showJobSearch;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    showJobSearch,
    jobSearchState,
    jobSearchCountText,
    jobSearchChassisOptions,
  };
}
