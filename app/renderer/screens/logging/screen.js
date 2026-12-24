/**
 * @file The Logging page: chassis and module pickers, controls, and the run.
 */

/* exported showLogging, showLoggingChassis, stopDataLogging, logMount, logUnmount */

/**
 * The live run, if any.
 * @type {{store: LogStore, grid: LogChartGrid, sched: LogScheduler, chassis: string, onCable: Function, timer: any, save: () => Promise<object|null>}|null}
 */
let _logRun = null;

/**
 * Settles when the run left last is off the bus.
 * @type {Promise<void>}
 */
let _logEnding = Promise.resolve();

/**
 * True while the page repaints its F-key row, so the leave hook keeps the run.
 * @type {boolean}
 */
let _logRepainting = false;

/**
 * Stop a logging run, keep it in the History and release the bus.
 * @returns {void}
 */
function stopDataLogging() {
  if (!_logRun || _logRepainting) return;
  const run = _logRun;
  _logRun = null;
  try {
    if (run.timer) clearInterval(run.timer);
    window.removeEventListener('bmweb-cable', run.onCable);
    run.grid.destroy();
    run.sched.stop();
    _logEnding = run.sched.ended;
    run.save();
  } catch (e) {
    /* leaving */
  }
}

/**
 * The mounted Logging page and the app's Back entry.
 * @type {{host: HTMLElement, back: object}|null}
 */
let logPage = null;

/**
 * Open the Logging page of the Flashing/Tuning & Logging app.
 * @returns {Promise<void>}
 */
async function showLogging() {
  if (typeof showFlashing === 'function') return showFlashing('logging');
}

/**
 * Open the logging workspace for one car.
 * @param {string} chassis
 * @returns {Promise<void>}
 */
async function showLoggingChassis(chassis) {
  if (typeof showFlashing !== 'function') return;
  await showFlashing('logging');
  if (logPage) await logShowChassis(chassis);
}

/**
 * Fill the Logging page each time it is shown.
 * @param {HTMLElement} host
 * @param {object} back - the app's Back entry for the action bar
 * @returns {Promise<void>}
 */
async function logMount(host, back) {
  logPage = { host, back };
  await logShowChassis(logChassisGet());
}

/** Storage key for the last logged chassis. */
const LOG_CHASSIS_KEY = 'bmweb.logging.chassis';

/**
 * The chassis logged last, else E46.
 * @returns {string}
 */
function logChassisGet() {
  try {
    return localStorage.getItem(LOG_CHASSIS_KEY) || 'E46';
  } catch (e) {
    return 'E46';
  }
}

/**
 * Leave the page: stop any run and release the bus.
 * @returns {void}
 */
function logUnmount() {
  stopDataLogging();
  logPage = null;
}

/**
 * The logging workspace for one car: selection panel and charts.
 * @param {string} chassis
 * @returns {Promise<void>}
 */
async function logShowChassis(chassis) {
  if (!logPage) return;
  const view = logPage.host;
  const car = String(chassis).toUpperCase();
  const _mine = screenOwner();
  // put the car in the address for reloads
  if (typeof history !== 'undefined' && history.replaceState)
    history.replaceState(null, '', `#apps/logging/${car}`);
  sbLeft.textContent = 'idle';
  try {
    localStorage.setItem(LOG_CHASSIS_KEY, car);
  } catch (e) {
    /* not remembered */
  }
  stopDataLogging(); // stop a run on the previous car
  view.innerHTML = `
    <div class="log-pagehead">
      <span class="log-pagehead-t">Data logging</span>
      <span class="log-chassis-slot"></span>
      <span class="log-ecu" hidden>
        <span class="log-ecu-slot"></span>
        <span class="log-ecu-note"></span>
      </span>
      <span class="log-pagehead-d">Pick modules, then the readings to chart. Only read-only jobs are offered.</span>
    </div>`;
  const carRow = (id) => ({
    val: id,
    label: dispChassis(id),
    meta: (typeof CHASSIS_TAG === 'object' && CHASSIS_TAG[id]) || '',
  });
  const pick = lookupDropdown('Chassis…', [carRow(car)], car, (id) => {
    if (id && id !== car) logShowChassis(id);
  });
  pick.el.classList.add('log-chassis');
  view.querySelector('.log-chassis-slot').replaceWith(pick.el);
  api('/api/chassis')
    .then((ids) => {
      if (!Array.isArray(ids) || !pick.el.isConnected) return;
      pick.setOptions(
        (ids.includes(car) ? ids : [car, ...ids]).map(carRow),
        car
      );
    })
    .catch(() => {});

  const store = new LogStore();
  const selection = new LogSelection();
  const last = logLastGet(car);
  if (last) selection.fromJSON(last.rows);

  const wrap = document.createElement('div');
  wrap.className = 'log-wrap';
  wrap.innerHTML = `
    <div class="log-side">
      <div class="log-side-head">
        <div class="seg log-mode" hidden>
          <button class="seg-btn" data-mode="comfort">Comfort</button>
          <button class="seg-btn" data-mode="expert">Expert</button>
        </div>
        <input class="log-search modal-input" type="text" placeholder="Search modules, jobs, keys…" />
      </div>
      <div class="log-tree"></div>
      <div class="log-summary"></div>
    </div>
    <div class="log-main">
      <div class="log-bar"></div>
      <div class="log-grid"></div>
    </div>`;
  view.appendChild(wrap);
  const treeEl = wrap.querySelector('.log-tree');
  const summaryEl = wrap.querySelector('.log-summary');
  const barEl = wrap.querySelector('.log-bar');
  const gridEl = wrap.querySelector('.log-grid');
  const searchEl = wrap.querySelector('.log-search');

  const grid = new LogChartGrid(gridEl, store);
  // restore the window before the first sync saves state
  const keptWin =
    last && LOG_WINDOWS.some((w) => w.ms === last.windowMs)
      ? last.windowMs
      : LOG_WINDOWS[0].ms;
  grid.setWindow(keptWin);
  /** @type {LogScheduler|null} */
  let sched = null;

  treeEl.innerHTML = '<div class="empty"><span class="loader"></span></div>';
  let modules = [];
  try {
    modules = await logModulesFor(car);
  } catch (e) {
    treeEl.innerHTML = errorBlock(e.message);
    return;
  }
  if (!_mine()) return;
  if (!logPage || !wrap.isConnected) return;

  /**
   * The note under a summary row for an empty or failed job.
   * @param {{state: string, msg: string}|undefined} st - the scheduler's note
   * @returns {string} HTML
   */
  const logJobNoteHtml = (st) => {
    if (!st || st.state === 'ok') return '';
    if (st.state === 'pending') return '';
    const cls =
      st.state === 'error' ? 'log-sum-note-error' : 'log-sum-note-empty';
    const lead = st.state === 'error' ? 'dropped: ' : '';
    return `<div class="log-sum-note ${cls}">${esc(lead + st.msg)}</div>`;
  };

  /**
   * Redraw the selection summary and achieved rates.
   * @returns {void}
   */
  const paintSummary = () => {
    const targets = selection.targets();
    if (!targets.length) {
      summaryEl.innerHTML =
        '<div class="log-sum-empty">Nothing selected yet.</div>';
      return;
    }
    const rows = targets
      .map((t) => {
        const rate = store.rateFor(t.sgbd);
        const hz = rate ? `${rate.toFixed(rate < 10 ? 1 : 0)}/s` : '—';
        return (
          `<div class="log-sum-row"><span class="log-sum-job">${esc(t.label)} · ` +
          `${esc(t.job === LOG_PACKET_JOB ? 'measurement values' : t.job)}</span><span class="log-sum-n">${t.keys.length} key${
            t.keys.length === 1 ? '' : 's'
          }</span><span class="log-sum-rate" title="achieved rounds per second">${esc(hz)}</span></div>` +
          logJobNoteHtml(sched && sched.status.get(`${t.sgbd}/${t.job}`)) +
          (t.job === LOG_PACKET_JOB && logPacket.resent > 2
            ? `<div class="log-sum-note log-sum-note-empty">value list re-sent ${logPacket.resent}×: something else is using the DME's packet</div>`
            : '')
        );
      })
      .join('');
    summaryEl.innerHTML =
      `<div class="log-sum-head">${selection.size} reading${
        selection.size === 1 ? '' : 's'
      } on ${targets.length} job${targets.length === 1 ? '' : 's'}</div>` +
      rows;
  };

  /**
   * Drop one reading from its card's remove button.
   * @param {string} id - the series id
   * @returns {void}
   */
  grid.onRemove = (id) => {
    selection.remove(id);
    const cb = treeEl.querySelector(
      `input[type="checkbox"][data-series="${CSS.escape(id)}"]`
    );
    if (cb) cb.checked = false;
    syncCharts();
  };

  /**
   * Declare every selected key in the store and rebuild the chart grid.
   * @returns {void}
   */
  const syncCharts = () => {
    for (const it of selection.items.values())
      store.declare(
        it.sgbd,
        it.job,
        it.key,
        logComfortLabel(it.sgbd, it.job, it.key) || humanizeKey(it.key)
      );
    for (const id of [...store.meta.keys()]) {
      if (!selection.items.has(id)) {
        store.meta.delete(id);
        store.series.delete(id);
      }
    }
    // a running log follows the selection
    if (sched && sched.running) sched.targets = selection.targets();
    grid.build();
    grid.draw();
    paintSummary();
    logLastSet(car, { rows: selection.toJSON(), windowMs: grid.windowMs });
  };

  // ---- picker tree ----
  /** @type {Map<string, string[]>} SGBD -> its readable job names */
  const jobCache = new Map();
  /** @type {Map<string, Array<{name: string, comment: string, unit: string}>>} */
  const keyCache = new Map();

  // Comfort lists, one per engine control unit; shown: the last picked, or the
  // only one, or none until picked.
  const comfortLists = logComfortLists(modules);
  /** @type {(typeof comfortLists)[number]|null} */
  let comfort =
    comfortLists.find((l) => l.sgbd === logComfortEcuGet(car)) ||
    (comfortLists.length === 1 ? comfortLists[0] : null);
  let comfortOn = comfortLists.length > 0 && logComfortModeGet();
  const modeEl = wrap.querySelector('.log-mode');
  const ecuEl = view.querySelector('.log-ecu');
  const ecuNote = view.querySelector('.log-ecu-note');

  /**
   * How many selected readings are measurement values of a control unit.
   * @param {string} sgbd
   * @returns {number}
   */
  const packetCount = (sgbd) => {
    let n = 0;
    for (const it of selection.items.values())
      if (
        it.job === LOG_PACKET_JOB &&
        String(it.sgbd).toLowerCase() === String(sgbd).toLowerCase()
      )
        n++;
    return n;
  };

  /**
   * Build the comfort list's checkboxes.
   * @param {string} needle - search text, trimmed and lower-cased
   * @returns {void}
   */
  const paintComfort = (needle) => {
    treeEl.innerHTML = '';
    if (!comfort) {
      treeEl.innerHTML =
        '<div class="log-sum-empty">Pick the engine control unit above. With the cable connected it is read from the car.</div>';
      return;
    }
    const list = comfort;
    for (const g of list.groups) {
      const rows = g.rows.filter(
        (r) =>
          !needle ||
          r.label.toLowerCase().includes(needle) ||
          g.name.toLowerCase().includes(needle)
      );
      if (!rows.length) continue;
      const head = document.createElement('div');
      head.className = 'log-comfort-group';
      head.textContent = g.name;
      treeEl.appendChild(head);
      for (const r of rows) {
        const row = document.createElement('label');
        row.className = 'log-key log-comfort-row';
        row.title = r.value
          ? `measurement value ${r.value.id.toString(16).toUpperCase()}`
          : `${r.job} · ${r.key}`;
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.dataset.series = logSeriesKey(list.mod.sgbd, r.job, r.key);
        cb.checked = selection.has(list.mod.sgbd, r.job, r.key);
        cb.onchange = () => {
          if (
            cb.checked &&
            r.value &&
            packetCount(list.mod.sgbd) >= LOG_PACKET_MAX
          ) {
            cb.checked = false;
            sbLeft.textContent = `the ${list.title} sends at most ${LOG_PACKET_MAX} values at once: untick one first`;
            return;
          }
          selection.set(list.mod, r.job, r.key, cb.checked);
          syncCharts();
        };
        row.appendChild(cb);
        const name = document.createElement('span');
        name.className = 'log-comfort-name';
        name.textContent = r.label;
        row.appendChild(name);
        if (r.unit) {
          const unit = document.createElement('span');
          unit.className = 'log-key-unit';
          unit.textContent = r.unit;
          row.appendChild(unit);
        }
        treeEl.appendChild(row);
      }
    }
    if (!treeEl.firstChild)
      treeEl.innerHTML =
        '<div class="log-sum-empty">No reading matches that.</div>';
  };

  /**
   * Reflect the picker mode on the switch and search box.
   * @returns {void}
   */
  const paintMode = () => {
    for (const b of modeEl.querySelectorAll('.seg-btn'))
      b.classList.toggle(
        'active',
        (b.dataset.mode === 'comfort') === comfortOn
      );
    ecuEl.hidden = !comfortOn;
    searchEl.placeholder = !comfortOn
      ? 'Search modules, jobs, keys…'
      : comfort
        ? `Search ${comfort.title} readings…`
        : 'Search readings…';
  };
  if (comfortLists.length) {
    modeEl.hidden = false;
    modeEl.onclick = (e) => {
      const b = e.target.closest('.seg-btn');
      if (!b) return;
      comfortOn = b.dataset.mode === 'comfort';
      logComfortModeSet(comfortOn);
      paintMode();
      paintTree(searchEl.value);
    };
    const ecuPick = lookupDropdown(
      'Engine control unit…',
      comfortLists.map((l) => ({
        val: l.sgbd,
        label: l.title,
        meta: l.mod.label || '',
      })),
      comfort ? comfort.sgbd : '',
      (sgbd) => showEcu(sgbd, '')
    );
    ecuPick.el.classList.add('log-ecu-pick');
    view.querySelector('.log-ecu-slot').replaceWith(ecuPick.el);

    /**
     * Show one control unit's list.
     * @param {string} sgbd
     * @param {string} note - text under the dropdown
     * @returns {void}
     */
    const showEcu = (sgbd, note) => {
      const list = comfortLists.find((l) => l.sgbd === sgbd);
      if (!list) return;
      comfort = list;
      logComfortEcuSet(car, sgbd);
      if (ecuPick.value() !== sgbd) ecuPick.set(sgbd);
      ecuNote.textContent = note;
      paintMode();
      paintTree(searchEl.value);
    };

    // with a cable, ask the car which engine control unit it has
    (async () => {
      if (
        typeof webBus === 'undefined' ||
        !webBus.connected ||
        typeof webResolveVariant !== 'function' ||
        (typeof webOnSharedCar === 'function' && webOnSharedCar())
      )
        return;
      const groups = [
        ...new Set(comfortLists.map((l) => l.mod.group).filter(Boolean)),
      ];
      for (const group of groups) {
        let found;
        try {
          found = await webResolveVariant(group);
        } catch (e) {
          found = null;
        }
        if (!wrap.isConnected || !found) continue;
        const sgbd = String(found).toLowerCase();
        if (comfortLists.some((l) => l.sgbd === sgbd)) {
          showEcu(sgbd, 'read from the car');
        } else {
          ecuNote.textContent = `the car answers as ${sgbd.toUpperCase()}, which has no Comfort list yet: use Expert`;
        }
        return;
      }
    })();
    paintMode();
  }

  /**
   * Build the module list, filtered by the search box.
   * @param {string} q - search text
   * @returns {void}
   */
  const paintTree = (q) => {
    const needle = String(q || '')
      .trim()
      .toLowerCase();
    if (comfortOn) return paintComfort(needle);
    const shown = modules.filter(
      (m) =>
        !needle ||
        m.label.toLowerCase().includes(needle) ||
        m.sgbd.toLowerCase().includes(needle) ||
        m.section.toLowerCase().includes(needle)
    );
    if (!shown.length) {
      treeEl.innerHTML =
        '<div class="log-sum-empty">No module matches that.</div>';
      return;
    }
    treeEl.innerHTML = '';
    for (const m of shown) {
      const det = document.createElement('details');
      det.className = 'log-mod';
      det.innerHTML =
        `<summary class="log-mod-head"><span class="log-mod-name">${esc(m.label)}</span>` +
        `<span class="log-mod-sgbd">${esc(m.sgbd)}</span></summary>` +
        `<div class="log-mod-body"></div>`;
      const body = det.querySelector('.log-mod-body');
      // fetch jobs on open
      det.addEventListener('toggle', async () => {
        if (!det.open || body.dataset.loaded) return;
        body.dataset.loaded = '1';
        body.innerHTML =
          '<div class="log-load"><span class="loader"></span></div>';
        let jobs = jobCache.get(m.sgbd);
        if (!jobs) {
          jobs = await logReadableJobs(m.sgbd);
          jobCache.set(m.sgbd, jobs);
        }
        if (!jobs.length) {
          body.innerHTML =
            '<div class="log-sum-empty">No readable jobs in this build.</div>';
          return;
        }
        body.innerHTML = '';
        for (const job of jobs) {
          const jd = document.createElement('details');
          jd.className = 'log-job';
          jd.innerHTML =
            `<summary class="log-job-head">${esc(job)}</summary>` +
            `<div class="log-keys"></div>`;
          const keysEl = jd.querySelector('.log-keys');
          jd.addEventListener('toggle', async () => {
            if (!jd.open || keysEl.dataset.loaded) return;
            keysEl.dataset.loaded = '1';
            keysEl.innerHTML =
              '<div class="log-load"><span class="loader"></span></div>';
            const ck = `${m.sgbd}/${job}`;
            let keys = keyCache.get(ck);
            if (!keys) {
              keys = await logResultKeys(m.sgbd, job);
              keyCache.set(ck, keys);
            }
            if (!keys.length) {
              keysEl.innerHTML =
                '<div class="log-sum-empty">This job declares no result registers.</div>';
              return;
            }
            keysEl.innerHTML = '';
            for (const k of keys) {
              const row = document.createElement('label');
              row.className = 'log-key';
              const cb = document.createElement('input');
              cb.type = 'checkbox';
              // found by series id from the chart's remove button
              cb.dataset.series = logSeriesKey(m.sgbd, job, k.name);
              cb.checked = selection.has(m.sgbd, job, k.name);
              cb.onchange = () => {
                selection.set(m, job, k.name, cb.checked);
                syncCharts();
              };
              const text = document.createElement('span');
              text.className = 'log-key-text';
              text.innerHTML =
                `<span class="log-key-name">${esc(k.name)}</span>` +
                (k.unit
                  ? `<span class="log-key-unit">${esc(k.unit)}</span>`
                  : '') +
                (k.comment
                  ? `<span class="log-key-note">${esc(k.comment)}</span>`
                  : '');
              row.appendChild(cb);
              row.appendChild(text);
              keysEl.appendChild(row);
            }
          });
          body.appendChild(jd);
        }
      });
      treeEl.appendChild(det);
    }
  };

  searchEl.oninput = () => paintTree(searchEl.value);
  paintTree('');
  if (last) syncCharts();
  paintSummary();

  // ---- controls ----
  barEl.innerHTML = `
    <button class="btn primary log-start">Start</button>
    <button class="btn log-clear">Clear</button>
    <span class="log-win"></span>
    <span class="log-spacer"></span>
    <button class="btn log-preset-save">Save preset</button>
    <span class="log-preset-slot"></span>
    <button class="btn log-csv">Export CSV</button>`;
  const startBtn = barEl.querySelector('.log-start');
  const winEl = barEl.querySelector('.log-win');

  LOG_WINDOWS.forEach((w) => {
    const b = document.createElement('button');
    b.className = 'btn log-win-btn' + (w.ms === keptWin ? ' on' : '');
    b.textContent = w.label;
    b.onclick = () => {
      grid.setWindow(w.ms);
      [...winEl.children].forEach((c) => c.classList.remove('on'));
      b.classList.add('on');
      logLastSet(car, { rows: selection.toJSON(), windowMs: w.ms });
    };
    winEl.appendChild(b);
  });

  /**
   * The saved presets as dropdown rows with reading counts.
   * @returns {Array<{val: string, label: string, count: number}>}
   */
  const presetRows = () => {
    const saved = logPresetsGet(car);
    return Object.keys(saved)
      .sort()
      .map((n) => ({ val: n, label: n, count: saved[n].length }));
  };

  /**
   * Load a preset by name, clearing samples.
   * @param {string} name
   * @returns {void}
   */
  const loadPreset = (name) => {
    const saved = name && logPresetsGet(car)[name];
    if (!saved) return;
    selection.fromJSON(saved);
    store.clear();
    syncCharts();
    paintTree(searchEl.value);
    sbLeft.textContent = `preset "${name}"`;
  };

  // a loader dropdown: resets to the placeholder after each choice
  const presetDd = lookupDropdown('Load preset…', presetRows(), '', (name) => {
    loadPreset(name);
    presetDd.set('');
  });
  presetDd.el.classList.add('log-preset-load');
  barEl.querySelector('.log-preset-slot').replaceWith(presetDd.el);

  /**
   * Refresh the preset dropdown from the store.
   * @returns {void}
   */
  const paintPresets = () => presetDd.setOptions(presetRows(), '');

  barEl.querySelector('.log-preset-save').onclick = async () => {
    if (!selection.size) return;
    const name = await inputDialog({
      title: 'Save preset',
      body: 'A name for this selection.',
      example: 'Cold start',
      confirmLabel: 'Save',
    });
    if (!name) return;
    logPresetSave(car, name, selection.toJSON());
    paintPresets();
    sbLeft.textContent = `saved "${name}"`;
  };

  barEl.querySelector('.log-clear').onclick = () => {
    store.clear();
    grid.draw();
    paintSummary();
    sbLeft.textContent = 'cleared';
  };

  barEl.querySelector('.log-csv').onclick = async () => {
    const csv = logCsv(store);
    if (!csv) {
      sbLeft.textContent = 'nothing logged yet';
      return;
    }
    await logSaveCsv(`${car.toLowerCase()}-log.csv`, csv);
  };

  /** When the current run started. */
  let runFrom = 0;
  /** Whether the current run still has to go to the History. */
  let runUnsaved = false;
  /**
   * Save the run just ended to the History, once.
   * @returns {Promise<object|null>} the entry, or null when there is none
   */
  const saveRun = async () => {
    if (!runUnsaved) return null;
    runUnsaved = false;
    const log = logSnapshot(store, runFrom, Date.now());
    if (!log || !log.series.some((s) => s.t.length > 1)) return null;
    const mods = [...new Set(log.series.map((s) => s.sgbd.toUpperCase()))];
    return logSaveToHistory(log, {
      chassis: dispChassis(car),
      module: mods.join(' '),
    }).catch(() => null);
  };
  /** Whether this page is still the one showing. */
  const showing = () => !!_logRun && _logRun.store === store;
  /** Save the stretch around a DME reset to the History. */
  const onReset = (at) => {
    const when = new Date(at).toLocaleTimeString();
    sbLeft.textContent = `DME reset at ${when} · keeping the moment`;
    setTimeout(async () => {
      // the DME's self-reset record, if any; never read once the page is left
      let record = null;
      if (
        showing() &&
        typeof ms45ReadResetRecord === 'function' &&
        [...store.meta.values()].some((m) => m.sgbd === 'ms450ds0')
      )
        record = await ms45ReadResetRecord().catch(() => null);
      const log = logSnapshot(
        store,
        at - LOG_RESET_BEFORE_MS,
        at + LOG_RESET_AFTER_MS
      );
      if (!log) return;
      const mods = [...new Set(log.series.map((s) => s.sgbd.toUpperCase()))];
      const saved = await logSaveToHistory(log, {
        chassis: dispChassis(car),
        module: mods.join(' '),
        reset: at,
        record,
      });
      if (saved && showing())
        sbLeft.textContent = `DME reset at ${when} · the moment is in the History`;
    }, LOG_RESET_AFTER_MS + 500);
  };
  const blackBox = logResetWatch(store, onReset, () => runFrom);
  /**
   * Start or pause the run.
   * @returns {Promise<void>}
   */
  const toggle = async () => {
    if (sched && sched.running) {
      const stopped = sched.stop();
      const saved = await saveRun();
      await stopped;
      if (saved && showing() && !sched.running)
        sbLeft.textContent = 'paused · this run is in the History';
      return;
    }
    if (!selection.size) {
      sbLeft.textContent = 'select a reading first';
      return;
    }
    syncCharts();
    // the last run may still be ending on its own
    saveRun();
    const ending = sched ? sched.ended : _logEnding;
    const run = new LogScheduler({
      targets: selection.targets(),
      store,
      onState: (s) => {
        // a run that was replaced or left paints nothing
        if (!_logRun || _logRun.sched !== run) return;
        startBtn.textContent = s.running ? 'Pause' : 'Start';
        startBtn.classList.toggle('primary', !s.running);
        grid.live = s.running;
        sbLeft.textContent = s.error || (s.running ? 'logging' : 'paused');
        if (s.error) saveRun();
        if (!s.running) grid.draw();
        paintActions();
      },
      onSample: () => {
        grid.schedule();
        blackBox();
      },
      onJob: () => paintSummary(),
    });
    sched = run;
    if (_logRun && _logRun.grid === grid) {
      // a restart keeps the charts
      clearInterval(_logRun.timer);
      window.removeEventListener('bmweb-cable', _logRun.onCable);
    } else if (_logRun) {
      stopDataLogging();
    }
    const onCable = (ev) => {
      // stop on cable loss
      if (ev && ev.detail && ev.detail.connected === false) {
        run.stop();
        saveRun();
        sbLeft.textContent = 'cable disconnected · logging stopped';
      }
    };
    window.addEventListener('bmweb-cable', onCable);
    _logRun = {
      store,
      grid,
      sched: run,
      chassis: car,
      onCable,
      // repaint rates every second
      timer: setInterval(paintSummary, 1000),
      save: saveRun,
    };
    runFrom = Date.now();
    runUnsaved = true;
    store.rounds.clear();
    run.start(ending);
  };

  startBtn.onclick = toggle;

  /**
   * Repaint the F-key bar for the run state.
   * @returns {void}
   */
  const paintActions = () => {
    const running = !!(sched && sched.running);
    _logRepainting = true; // this row is ours, not a screen change
    try {
      paintActionRow(running);
    } finally {
      _logRepainting = false;
    }
  };

  /**
   * The F-key row itself.
   * @param {boolean} running
   * @returns {void}
   */
  const paintActionRow = (running) => {
    setActions([
      { key: '1', label: running ? 'Pause' : 'Start', fn: toggle },
      {
        key: '2',
        label: 'Clear',
        fn: () => barEl.querySelector('.log-clear').click(),
      },
      {
        key: '3',
        label: 'CSV',
        fn: () => barEl.querySelector('.log-csv').click(),
      },
      {
        key: 'Escape',
        keyLabel: 'Esc',
        label: 'Back',
        kind: 'back',
        fn: logPage.back.fn,
      },
    ]);
  };
  paintActions();
  grid.build();
}

/**
 * Save CSV to a picked file, or download it without the File System Access API.
 * @param {string} suggested - suggested file name
 * @param {string} text
 * @returns {Promise<void>}
 */
async function logSaveCsv(suggested, text) {
  /** @type {{name: string, handle?: FileSystemFileHandle}|null} */
  let picked;
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: suggested,
        types: [{ description: 'CSV', accept: { 'text/csv': ['.csv'] } }],
      });
      picked = { name: handle.name, handle };
    } catch (e) {
      return; // cancelled
    }
  } else {
    const name = await inputDialog({
      title: 'Export CSV',
      body: 'File name for the download.',
      example: suggested,
      confirmLabel: 'Save',
    });
    if (name == null || !String(name).trim()) return;
    picked = { name: String(name).trim() };
  }
  if (picked.handle && typeof picked.handle.createWritable === 'function') {
    const w = await picked.handle.createWritable();
    await w.write(text);
    await w.close();
    sbLeft.textContent = `saved ${picked.name}`;
    return;
  }
  const blob = new Blob([text], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = picked.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  sbLeft.textContent = `saved ${picked.name}`;
}
