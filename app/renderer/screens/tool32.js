/* exported showTool32 */

// Web32 (Tool32): runs any job of any SGBD and shows the raw result
// registers, with no INPA screen in between.

/** Sorted SGBD names, cached. @type {string[]|null} */
let TOOL32_SGBDS = null;

/**
 * Load the SGBD list: inlined index, static file, then server route.
 * @returns {Promise<string[]>} sorted; empty when no data ships
 */
async function tool32SgbdList() {
  if (TOOL32_SGBDS) return TOOL32_SGBDS;
  const fromIndex = (idx) => {
    TOOL32_SGBDS = Object.keys(idx || {}).sort();
    return TOOL32_SGBDS;
  };
  if (typeof BMWEB_INLINE === 'object' && BMWEB_INLINE && BMWEB_INLINE._index) {
    return fromIndex(BMWEB_INLINE._index);
  }
  // Raw fetch: the shim's /api catch-all would 404 it.
  const base = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  const apiBase = typeof WEB_API_BASE === 'string' ? WEB_API_BASE : 'api';
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window);
  for (const u of [
    `${base}/${apiBase}/ecu-index.json`,
    '/api/ecu-index.json',
  ]) {
    try {
      const r = await real(u);
      if (r && r.ok) return fromIndex(await r.json());
    } catch (e) {
      /* try next */
    }
  }
  try {
    return fromIndex(await api('/api/ecu-index.json'));
  } catch (e) {
    TOOL32_SGBDS = [];
    return TOOL32_SGBDS;
  }
}

/**
 * A job entry's name (string or object entry).
 * @param {string|{name?: string}} j
 * @returns {string}
 */
function tool32JobName(j) {
  return typeof j === 'string' ? j : (j && j.name) || '';
}

// localStorage key for the open SGBD, job and argument.
const TOOL32_STORE = 'bmweb.tool32';
function tool32Remember(patch) {
  try {
    const cur = JSON.parse(localStorage.getItem(TOOL32_STORE) || '{}');
    localStorage.setItem(TOOL32_STORE, JSON.stringify({ ...cur, ...patch }));
  } catch (e) {
    /* storage unavailable */
  }
}
function tool32Remembered() {
  try {
    return JSON.parse(localStorage.getItem(TOOL32_STORE) || '{}') || {};
  } catch (e) {
    return {};
  }
}

/**
 * Show the Web32 screen.
 * @returns {void}
 */
function showTool32() {
  lastScreen = showTool32;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Web32' },
  ]);
  document.body.classList.add('apps-section');
  sbLeft.textContent = 'tool32';
  const classic = inpaMode();
  let win = null;
  if (classic) {
    view.innerHTML = '';
    win = document.createElement('div');
    win.className = 't32-win';
    win.innerHTML = `
    <div class="t32-titlebar">Web32</div>
    <div class="t32-banner"><span class="t32-banner-name">BMWeb Tool 32</span></div>`;
    winMaximizable(win);
  } else {
    view.innerHTML = head(
      'SGBD',
      'Web32',
      'Run any SGBD job directly and read its raw result registers.'
    );
  }
  setActions([
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: () => {
        stopRepeat();
        showApps();
      },
    },
  ]);

  const card = document.createElement('div');
  card.className = 'etk-idcard t32-card';

  const cols = document.createElement('div');
  cols.className = 't32-cols';

  // ---- SGBD pane ----
  const sgbdCol = document.createElement('div');
  sgbdCol.className = 'etk-idcol t32-col';
  const sgbdFilter = document.createElement('input');
  sgbdFilter.className = 't32-filter';
  sgbdFilter.type = 'text';
  sgbdFilter.placeholder = 'Filter SGBD…';
  sgbdFilter.spellcheck = false;
  const sgbdBox = tool32ListBox();
  sgbdCol.append(labelSpan('SGBDs'), sgbdFilter, sgbdBox);

  // ---- job pane ----
  const jobCol = document.createElement('div');
  jobCol.className = 'etk-idcol t32-col';
  const jobFilter = document.createElement('input');
  jobFilter.className = 't32-filter';
  jobFilter.type = 'text';
  jobFilter.placeholder = 'Filter job…';
  jobFilter.spellcheck = false;
  jobFilter.disabled = true;
  const jobBox = tool32ListBox();
  jobCol.append(labelSpan('Jobs'), jobFilter, jobBox);

  // ---- run pane ----
  const runCol = document.createElement('div');
  runCol.className = 'etk-idcol t32-col t32-runcol';
  const runHead = document.createElement('div');
  runHead.className = 't32-runhead';
  runHead.textContent = 'Select an SGBD and a job.';
  const runLabel = labelSpan('Arguments');
  // Always shown so it lines up with the filters.
  const argRow = document.createElement('div');
  argRow.className = 't32-argrow';
  const argInput = document.createElement('input');
  argInput.className = 't32-arg';
  argInput.type = 'text';
  argInput.spellcheck = false;
  argInput.placeholder = 'argument (optional)';
  argInput.disabled = true;
  const runBtn = document.createElement('button');
  runBtn.type = 'button';
  runBtn.className = 'etk-vin-go t32-run';
  runBtn.textContent = 'Run';
  runBtn.disabled = true;
  argRow.append(argInput, runBtn);

  // Repeat mode: Run loops the job until Stop.
  const repRow = document.createElement('div');
  repRow.className = 't32-reprow';
  repRow.hidden = true;
  const repChk = document.createElement('input');
  repChk.type = 'checkbox';
  repChk.id = 't32-repeat';
  repChk.className = 't32-check';
  const repLbl = document.createElement('label');
  repLbl.htmlFor = 't32-repeat';
  repLbl.textContent = 'Repeat every';
  const repMs = document.createElement('input');
  repMs.type = 'number';
  repMs.className = 't32-repms';
  repMs.value = '500';
  repMs.min = '100';
  repMs.step = '100';
  const repUnit = document.createElement('span');
  repUnit.className = 't32-repunit';
  repUnit.textContent = 'ms';
  repRow.append(repChk, repLbl, repMs, repUnit);

  const out = document.createElement('div');
  out.className = 't32-out';

  runCol.append(runLabel, argRow, runHead, repRow, labelSpan('Results'), out);

  cols.append(sgbdCol, jobCol, runCol);
  card.append(cols);

  // ---- trace ----
  const trace = buildTraceSection();
  card.append(trace.el);
  if (win) {
    win.appendChild(card);
    view.appendChild(win);
  } else {
    view.appendChild(card);
  }

  const state = { sgbds: [], jobs: [], sgbd: null, job: null };
  // Remembered job and argument, applied once the job list loads.
  let restoring = null;

  // ---- SGBD list ----
  function paintSgbds() {
    const q = sgbdFilter.value.trim().toLowerCase();
    const items = state.sgbds
      .filter((s) => !q || s.includes(q))
      .map((s) => ({ key: s, label: s }));
    sgbdBox.setItems(items);
  }
  sgbdFilter.oninput = paintSgbds;

  sgbdBox.onpick = async (sgbd) => {
    stopRepeat();
    state.sgbd = sgbd;
    state.job = null;
    state.jobs = [];
    jobFilter.value = '';
    jobFilter.disabled = false;
    jobBox.setItems([]);
    jobBox.setLoading('Loading jobs…');
    runHead.textContent = `${sgbd}.prg · pick a job.`;
    argInput.disabled = true;
    argInput.value = '';
    runBtn.disabled = true;
    repRow.hidden = true;
    out.innerHTML = '';
    try {
      const jobs = await api(`/api/ecu/${sgbd}/jobs`);
      const list = Array.isArray(jobs) ? jobs : (jobs && jobs.jobs) || [];
      state.jobs = list
        .map((j) =>
          typeof j === 'string'
            ? { name: j }
            : {
                name: tool32JobName(j),
                args: j.args,
                results: j.results,
                comment: j.comment,
              }
        )
        .filter((j) => j.name)
        .sort((a, b) => a.name.localeCompare(b.name));
      paintJobs();
      if (!state.jobs.length) jobBox.setLoading('This SGBD declares no jobs.');
      // Set the argument after picking the job, which clears it.
      if (restoring) {
        const r = restoring;
        restoring = null;
        if (r.job && jobBox.select(r.job)) {
          argInput.value = r.arg || '';
          tool32Remember({ sgbd, job: r.job, arg: argInput.value });
        } else {
          tool32Remember({ sgbd, job: null, arg: '' });
        }
      } else {
        tool32Remember({ sgbd, job: null, arg: '' });
      }
    } catch (e) {
      jobBox.setLoading(`Could not load jobs: ${e.message || e}`);
    }
  };

  // ---- job list ----
  function paintJobs() {
    const q = jobFilter.value.trim().toLowerCase();
    const items = state.jobs
      .filter((j) => !q || j.name.toLowerCase().includes(q))
      .map((j) => {
        const write = typeof isWriteJob === 'function' && isWriteJob(j.name);
        return { key: j.name, label: j.name, write };
      });
    jobBox.setItems(items);
  }
  jobFilter.oninput = paintJobs;

  jobBox.onpick = async (name) => {
    stopRepeat();
    state.job = state.jobs.find((j) => j.name === name) || { name };
    const write = typeof isWriteJob === 'function' && isWriteJob(name);
    runHead.innerHTML =
      `<span class="t32-jobname">${esc(name)}</span>` +
      (write ? ` <span class="t32-writetag">writes ECU</span>` : '') +
      (state.job.comment
        ? `<span class="t32-comment">${esc(state.job.comment)}</span>`
        : '');
    argInput.disabled = false;
    runBtn.disabled = false;
    repRow.hidden = false;
    argInput.value = '';
    argInput.placeholder = 'argument (optional)';
    out.innerHTML = '';
    tool32Remember({ sgbd: state.sgbd, job: name, arg: '' });
    const jobKey = name;
    try {
      const a = await api(
        `/api/ecu/${state.sgbd}/arguments/${encodeURIComponent(name)}`
      ).catch(() => null);
      if (jobKey !== state.job.name) return; // user moved on
      const argRows =
        a &&
        (Array.isArray(a.arguments) ? a.arguments : Array.isArray(a) ? a : []);
      if (argRows && argRows.length) {
        argInput.placeholder = `args: ${argRows.map((x) => x.ARG || x.name || x).join(', ')}`;
      }
    } catch (e) {
      /* no args declared */
    }
    try {
      const r = await api(
        `/api/ecu/${state.sgbd}/results/${encodeURIComponent(name)}`
      ).catch(() => null);
      if (jobKey !== state.job.name) return;
      renderResultSkeleton(r);
    } catch (e) {
      /* no results declared */
    }
  };

  // Results come as "NAME : comment" strings or {name, unit} objects.
  function renderResultSkeleton(results) {
    const rows = (Array.isArray(results) ? results : [])
      .map((r) => {
        if (typeof r === 'string') return { name: r.split(' : ')[0].trim() };
        return { name: r.name, unit: r.unit };
      })
      .filter((r) => r.name);
    if (!rows.length) {
      out.innerHTML = '';
      return;
    }
    out.innerHTML =
      `<div class="t32-outhead">declares ${rows.length} result` +
      `${rows.length === 1 ? '' : 's'}</div>` +
      `<table class="t32-table"><tbody>${rows
        .map(
          (r) =>
            `<tr class="t32-pending"><td class="t32-k">${esc(r.name)}` +
            `${r.unit ? ` <span class="t32-unit">[${esc(r.unit)}]</span>` : ''}</td>` +
            `<td class="t32-v">—</td></tr>`
        )
        .join('')}</tbody></table>`;
  }

  // ---- run ----
  async function run() {
    // The button is Stop while repeating.
    if (repTimer) {
      stopRepeat();
      return;
    }
    if (!state.sgbd || !state.job) return;
    const name = state.job.name;
    const write = typeof isWriteJob === 'function' && isWriteJob(name);
    // Confirm before any write job.
    if (
      write &&
      (typeof confirmActuators !== 'function' || confirmActuators())
    ) {
      const okGo =
        typeof confirmDialog === 'function'
          ? await confirmDialog({
              title: `${name} changes the ECU`,
              body:
                'This job commands or changes the ECU rather than reading ' +
                'it, and Web32 sends exactly what you type &mdash; no ' +
                'release-on-leave, no re-read. Make sure the module and ' +
                'anything it drives are safe to move.',
              confirmLabel: 'Run',
              danger: true,
            })
          : true;
      if (!okGo) return;
    }
    // Never repeat a write job.
    const repeat = repChk.checked && !write;
    if (repeat) {
      startRepeat(name);
      return;
    }
    await runOnce(name);
  }

  // Run the job once and show results and trace.
  async function runOnce(name, quiet) {
    const arg = argInput.value.trim();
    if (!quiet) {
      runBtn.disabled = true;
      out.innerHTML =
        `<div class="t32-running"><span class="wiring-spinner"></span> ` +
        `running ${esc(name)}…</div>`;
    }
    try {
      const q = arg ? `?arg=${encodeURIComponent(arg)}` : '';
      const r = await api(
        `/api/ecu/${state.sgbd}/run/${encodeURIComponent(name)}${q}`,
        { method: 'POST' }
      );
      renderResults(r);
      trace.refresh();
      return true;
    } catch (e) {
      out.innerHTML = `<div class="t32-err">${esc(String(e.message || e))}</div>`;
      trace.refresh();
      return false;
    } finally {
      if (!quiet) runBtn.disabled = false;
    }
  }

  // Repeat loop; leaving or picking another job stops it.
  let repTimer = null;
  function stopRepeat() {
    if (repTimer) {
      clearInterval(repTimer);
      repTimer = null;
    }
    runBtn.textContent = 'Run';
    runBtn.classList.remove('t32-stop');
  }
  function startRepeat(name) {
    stopRepeat();
    const ms = Math.max(100, parseInt(repMs.value, 10) || 500);
    runBtn.textContent = 'Stop';
    runBtn.classList.add('t32-stop');
    let inFlight = false;
    const tick = async () => {
      if (inFlight) return; // never overlap exchanges
      inFlight = true;
      const ok = await runOnce(name, true);
      inFlight = false;
      if (!ok) stopRepeat();
    };
    tick();
    repTimer = setInterval(tick, ms);
  }

  runBtn.onclick = run;
  argInput.onkeydown = (e) => {
    if (e.key === 'Enter') run();
  };
  argInput.oninput = () => tool32Remember({ arg: argInput.value });

  function renderResults(r) {
    const pairs = typeof flatResults === 'function' ? flatResults(r.sets) : [];
    const status = tool32Status(r.sets);
    if (!pairs.length) {
      out.innerHTML =
        `<div class="t32-outhead">` +
        `${status ? esc(status) : 'no result values'}</div>`;
      return;
    }
    out.innerHTML =
      `<div class="t32-outhead">${pairs.length} value` +
      `${pairs.length === 1 ? '' : 's'}${status ? ` · ${esc(status)}` : ''}</div>` +
      `<table class="t32-table"><tbody>${pairs
        .map(
          ([k, v]) =>
            `<tr><td class="t32-k">${esc(k)}</td>` +
            `<td class="t32-v">${esc(String(v))}</td></tr>`
        )
        .join('')}</tbody></table>`;
  }

  (async () => {
    sgbdBox.setLoading('Loading SGBDs…');
    state.sgbds = await tool32SgbdList();
    if (!state.sgbds.length) {
      sgbdBox.setLoading('No ECU data in this build.');
      return;
    }
    paintSgbds();
    // Restore the last SGBD; set `restoring` first so the pick cannot wipe it.
    const was = tool32Remembered();
    if (was.sgbd && state.sgbds.includes(was.sgbd)) {
      restoring = { job: was.job || null, arg: was.arg || '' };
      sgbdBox.select(was.sgbd);
    }
  })();
}

/**
 * Build the trace section: toggle, layer switch, merged job/wire log, Clear
 * and Export.
 * @returns {{el: HTMLElement, refresh: () => void}}
 */
function buildTraceSection() {
  const el = document.createElement('div');
  el.className = 't32-tracesec';

  const bar = document.createElement('div');
  bar.className = 't32-tracebar';

  const title = document.createElement('span');
  title.className = 't32-tracetitle';
  title.textContent = 'Trace';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 't32-tracetoggle';

  const LAYERS = [
    { val: 'both', label: 'API + Wire' },
    { val: 'api', label: 'API (job)' },
    { val: 'ifh', label: 'Wire (IFH)' },
  ];
  let layerVal = 'both';
  const layerDd =
    typeof lookupDropdown === 'function'
      ? lookupDropdown('API + Wire', LAYERS, 'both', (v) => {
          layerVal = v;
          refresh();
        })
      : null;
  // Native select if the shared dropdown is missing.
  const layerSel = layerDd ? null : document.createElement('select');
  if (layerSel) {
    layerSel.className = 't32-select';
    LAYERS.forEach(({ val, label }) => {
      const o = document.createElement('option');
      o.value = val;
      o.textContent = label;
      layerSel.append(o);
    });
    layerSel.onchange = () => {
      layerVal = layerSel.value;
      refresh();
    };
  }
  const layerEl = layerDd ? layerDd.el : layerSel;
  layerEl.classList.add('t32-tracelayer');

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 't32-tracebtn';
  clearBtn.textContent = 'Clear';
  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 't32-tracebtn';
  exportBtn.textContent = 'Export .trc';

  bar.append(title, toggle, layerEl, clearBtn, exportBtn);

  const log = document.createElement('div');
  log.className = 't32-tracelog';

  el.append(bar, log);

  const AT = () => (typeof window !== 'undefined' ? window.apiTrace : null);
  const BT = () => (typeof window !== 'undefined' ? window.busTrace : null);

  function isOn() {
    const a = AT();
    return !!(a && a.on);
  }
  function setToggle() {
    const on = isOn();
    toggle.textContent = on ? 'Tracing ON' : 'Tracing off';
    toggle.classList.toggle('on', on);
  }
  toggle.onclick = () => {
    const a = AT(),
      b = BT();
    if (isOn()) {
      if (a) a.stop();
      if (b) b.stop();
    } else {
      if (a) a.start();
      if (b) b.start();
    }
    setToggle();
    refresh();
  };
  clearBtn.onclick = () => {
    const a = AT(),
      b = BT();
    if (a) a.clear();
    if (b) {
      b.rows = [];
      b.recent = [];
    }
    refresh();
  };
  exportBtn.onclick = () => exportTrc(mergedRows());

  // Both layers in time order, filtered by the layer switch.
  function mergedRows() {
    const layer = layerVal;
    const a = AT(),
      b = BT();
    let rows = [];
    if (layer !== 'ifh' && a)
      rows = rows.concat(a.rows.map((r) => ({ ...r, _layer: 'api' })));
    if (layer !== 'api' && b) {
      // The trace buffer, else the always-on ring.
      const src = b.rows && b.rows.length ? b.rows : b.recent;
      rows = rows.concat((src || []).map((r) => ({ ...r, _layer: 'ifh' })));
    }
    rows.sort((x, y) => (x.t || 0) - (y.t || 0));
    return rows;
  }

  function refresh() {
    setToggle();
    const rows = mergedRows();
    if (!rows.length) {
      log.innerHTML = `<div class="t32-traceempty">${
        isOn()
          ? 'Tracing on. Run a job to record the API and wire layers.'
          : 'Turn tracing on, then run a job. The wire ring buffer also shows here.'
      }</div>`;
      return;
    }
    const t0 = rows[0].t || 0;
    log.innerHTML = rows
      .map((r) => {
        const ms = String((r.t || 0) - t0).padStart(5, ' ');
        if (r._layer === 'api') {
          const st = r.error ? `ERROR ${r.error}` : r.status || 'OKAY';
          const stcls = r.error
            ? 't32-terr'
            : /OKAY/i.test(st)
              ? 't32-rx'
              : 't32-tx';
          const nsets = r.sets
            ? `${r.sets.length} set${r.sets.length === 1 ? '' : 's'}`
            : '';
          return (
            `<div class="t32-trow t32-apirow">` +
            `<span class="t32-tms">${esc(ms)}</span>` +
            `<span class="t32-ttag t32-apitag">JOB</span>` +
            `<span class="t32-tapi">${esc(r.sgbd)}.${esc(r.job)}` +
            `${r.arg ? `(${esc(r.arg)})` : ''}</span>` +
            `<span class="t32-tnote ${stcls}">${esc(st)}${nsets ? ` · ${nsets}` : ''}</span></div>`
          );
        }
        if (r.tag === 'tx' || r.tag === 'rx') {
          const cls = r.tag === 'tx' ? 't32-tx' : 't32-rx';
          const tag = r.tag === 'tx' ? '→' : '←';
          return (
            `<div class="t32-trow ${cls}">` +
            `<span class="t32-tms">${esc(ms)}</span>` +
            `<span class="t32-ttag">${tag}</span>` +
            `<span class="t32-thex">${esc(r.hex || '')}</span>` +
            `<span class="t32-tnote">${esc(r.note || '')}</span></div>`
          );
        }
        if (r.tag === 'err') {
          return (
            `<div class="t32-trow t32-terr">` +
            `<span class="t32-tms">${esc(ms)}</span>` +
            `<span class="t32-ttag">!</span>` +
            `<span class="t32-thex">${esc(r.note || '')}</span></div>`
          );
        }
        // Anything else is an info note.
        return (
          `<div class="t32-trow t32-inforow">` +
          `<span class="t32-tms">${esc(ms)}</span>` +
          `<span class="t32-ttag t32-infotag">i</span>` +
          `<span class="t32-tinfo">${esc(r.note || '')}</span></div>`
        );
      })
      .join('');
    log.scrollTop = log.scrollHeight;
  }

  setToggle();
  refresh();
  return { el, refresh };
}

/**
 * Download the trace as a .trc-style text file.
 * @param {Array<{t?: number, _layer?: string, tag?: string, hex?: string, note?: string, sgbd?: string, job?: string, arg?: string, status?: string, error?: string, sets?: object[]}>} rows - time-ordered
 * @returns {void}
 */
function exportTrc(rows) {
  if (!rows || !rows.length) return;
  const t0 = rows[0].t || 0;
  const lines = rows.map((r) => {
    const ms = String((r.t || 0) - t0).padStart(7, ' ');
    if (r._layer === 'api') {
      const st = r.error ? `ERROR ${r.error}` : r.status || 'OKAY';
      const nsets = r.sets ? ` sets=${r.sets.length}` : '';
      return (
        `${ms}  JOB  ${r.sgbd}.${r.job}${r.arg ? `(${r.arg})` : ''}` +
        `  -> ${st}${nsets}`
      );
    }
    if (r.tag === 'tx' || r.tag === 'rx') {
      const tag = r.tag === 'tx' ? 'SEND' : 'RECV';
      return `${ms}  ${tag} ${r.hex || ''}${r.note ? `   ; ${r.note}` : ''}`;
    }
    if (r.tag === 'err') return `${ms}  ERR  ${r.note || ''}`;
    return `${ms}  INFO ${r.note || ''}`;
  });
  const header =
    `EDIABAS-style trace (BMWeb Web32)\n` +
    `exported ${new Date().toISOString()}\n` +
    `${rows.length} entries\n${'-'.repeat(60)}\n`;
  const blob = new Blob([header + lines.join('\n') + '\n'], {
    type: 'text/plain',
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `bmweb-trace-${new Date().toISOString().replace(/[:.]/g, '-')}.trc`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 0);
}

/**
 * The job status from the first set.
 * @param {object[]|null|undefined} sets
 * @returns {string}
 */
function tool32Status(sets) {
  const list = sets || [];
  const first = list[0] || {};
  return first.JOB_STATUS || first._STATUS || '';
}

/**
 * A column caption.
 * @param {string} text
 * @returns {HTMLSpanElement}
 */
function labelSpan(text) {
  const s = document.createElement('span');
  s.className = 'etk-idlabel';
  s.textContent = text;
  return s;
}

/**
 * A list box that badges write jobs.
 * @returns {HTMLDivElement}
 */
function tool32ListBox() {
  return makeListBox({ extraClass: 't32-lb', writeTag: true });
}
