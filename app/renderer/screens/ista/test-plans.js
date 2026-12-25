/** @file ISTA shell: fault clearing, diagnosis documents, the test plan and its test module runner. */

/* exported istaClearPicked, istaBrowse, istaDiagLoad, istaDiagBody, istaPlanGroups, istaOpenPlanDoc, istaCalcPlan, istaOpenPlanRow, istaAblRunner */

/**
 * Clear the picked fault's module through the app's confirming clear.
 * Keep the re-read after clearing so a returning fault shows.
 * @param {object} row - the picked fault row
 * @param {() => void} after - redraw the table
 * @returns {Promise<void>}
 */
async function istaClearPicked(row, after) {
  if (!row || !row.sgbd) return;
  if (typeof clearModule !== 'function') return;
  const scan = istaNewestScan(istaState.car);
  // clearModule reports into a status row; this page shows it as a toast.
  const line = document.createElement('div');
  line.innerHTML = '<span class="quick-status"></span>';
  const status = line.querySelector('.quick-status');
  await istaProbe(() =>
    clearModule({
      ecu: { sgbd: row.sgbd, label: row.module || row.sgbd },
      codes: istaFaultRows(scan && scan.report)
        .filter((r) => r.sgbd === row.sgbd)
        .map((r) => r.raw),
      row: line,
    })
  );
  const failed = status.querySelector('.quick-clear-fail');
  const said = String((failed || status).textContent || '').trim();
  if (said && typeof toast === 'function')
    toast(`${row.module || row.sgbd}: ${said}`);
  if (typeof after === 'function') after();
}

/**
 * Draw a structure browser page (tree, list, document).
 * @param {HTMLElement} host
 * @param {object} src - a BrowserSource
 * @param {string} key - browser state key
 * @param {object} [opts] - passed to browserPaint
 * @returns {void}
 */
function istaBrowse(host, src, key, opts) {
  if (typeof browserPaint !== 'function') {
    host.innerHTML =
      `<div class="irgrey-w">The structure browser did not ship in this ` +
      `build.</div>`;
    return;
  }
  // The browser's styles are scoped under .ista-repair.
  host.classList.add('ista-repair');
  if (!istaState.browse) istaState.browse = {};
  if (!istaState.browse[key])
    istaState.browse[key] = {
      path: null,
      open: new Set(),
      hits: [],
      doc: null,
    };
  const options = { ...(opts || {}) };
  if (!options.panes && typeof istaBrowseShell === 'function')
    options.panes = istaBrowseShell(options.shell);
  browserPaint(host, src, istaState.browse[key], options);
}

/**
 * Load a diagnosis structure, narrowed to the car when given.
 * @param {string} chassis
 * @param {string} which - fault-pattern, function-structure, component-structure
 * @returns {Promise<object|null>}
 */
async function istaDiagLoad(chassis, which, car) {
  const code = String(chassis || '').toUpperCase();
  if (!code) return null;
  const res = await istaDiagFetch(`${code}/${which}.json.gz`);
  if (!res) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  if (typeof fflate === 'undefined') return null;
  const tree = JSON.parse(
    new TextDecoder('utf-8').decode(fflate.gunzipSync(buf))
  );
  // Narrow here so the tree, hit count and Text Search agree.
  if (!car || typeof istaDiagGate !== 'function') return tree;
  const keys = await istaProbe(() =>
    typeof techDataCarKeys === 'function' ? techDataCarKeys(car, chassis) : null
  );
  if (!keys || !keys.ids || !keys.ids.size) return tree;
  const facts =
    typeof techDataVehicleFacts === 'function'
      ? await techDataVehicleFacts(car, chassis)
      : {};
  return istaDiagGate(tree, keys.ids, facts) || tree;
}

/**
 * A diagnosis document's body, rendered.
 * @param {string} chassis
 * @param {object} doc - the document row
 * @returns {Promise<string>} HTML
 */
async function istaDiagBody(chassis, doc) {
  const code = String(chassis || '').toUpperCase();
  if (doc && doc.type === 'ABL')
    return (
      `<div class="irabl"><div class="irabl-pane">` +
      `<div class="irpane-head">Procedure</div>` +
      `<div class="irgrey-w">This test module is a compiled procedure and ` +
      `cannot run in this build. Its linked documents are on the right.` +
      `</div></div></div>`
    );
  const body = await istaProbe(async () => {
    const r = await istaDiagFetch(`${code}/docs/${doc.id}.json.gz`);
    if (!r || typeof fflate === 'undefined') return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    return JSON.parse(
      new TextDecoder('utf-8').decode(fflate.gunzipSync(bytes))
    );
  });
  return istaDiagBodyHtml(body);
}

/**
 * A Service plan list's groups: by component for the test plan, by fault for
 * the hit list.
 * @param {string} which - hit-list, test-plan or programming-plan
 * @param {object|null} car - the picked GarageCar
 * @returns {Promise<object[]>}
 */
async function istaPlanGroups(which, car) {
  if (which === 'programming-plan') return [];
  if (which === 'test-plan') {
    const rows = istaTestPlan(car);
    return rows.length && typeof istaPlanGroupRows === 'function'
      ? istaPlanGroupRows(rows)
      : rows.length
        ? [{ title: 'Test plan', rows }]
        : [];
  }
  const scan =
    typeof istaNewestScan === 'function' ? istaNewestScan(car) : null;
  const rows =
    typeof istaFaultRows === 'function'
      ? istaFaultRows(scan && scan.report)
      : [];
  if (!rows.length) return [];
  await istaProbe(() =>
    typeof loadIstaTests === 'function' ? loadIstaTests() : null
  );
  return rows.map((r) => {
    const doc = typeof istaTestFor === 'function' ? istaTestFor(r.desc) : null;
    return {
      title: `${r.code}  ${r.desc}`,
      none: 'no procedure is linked to this fault in this build',
      rows: doc
        ? [{ type: 'ABL', title: doc.title || r.desc, state: '', _doc: doc }]
        : [],
    };
  });
}

/**
 * Open a Service plan row's document.
 * @param {object} row
 * @returns {void}
 */
function istaOpenPlanDoc(row) {
  if (!row || !row._doc || typeof openModal !== 'function') return;
  const doc = row._doc;
  const chapters = (doc.chapters || [])
    .map(
      (ch) =>
        `<h3>${esc(ch.heading || '')}</h3>` +
        (ch.paras || []).map((p) => `<p>${esc(p)}</p>`).join('')
    )
    .join('');
  const { overlay, close } = openModal(
    `<div class="modal irdoc" role="dialog" aria-modal="true">` +
      `<div class="irdoc-title">${esc(doc.title || row.title)}</div>` +
      `<div class="irdoc-body">${chapters}</div>` +
      `<div class="modal-actions">` +
      `<button type="button" class="btn irdoc-close">Close</button>` +
      `</div></div>`
  );
  overlay.querySelector('.irdoc-close').onclick = () => close();
}

/**
 * Calculate the test plan rows for one stored fault: test modules from the
 * index, else the linked document.
 * @param {object} fault - from istaFaultRows
 * @param {object|null} car - the picked GarageCar
 * @param {string} chassis - development code
 * @returns {Promise<object[]>}
 */
async function istaCalcPlan(fault, car, chassis, opts) {
  if (!fault) return [];
  /** @type {object[]} */
  const out = [];
  const code = String(fault.code || '').toUpperCase();
  const idx = await istaProbe(() =>
    typeof istaAblIndex === 'function' ? istaAblIndex(chassis) : null
  );
  const byFault = (idx && idx.faults) || {};
  const modules = (idx && idx.modules) || {};
  // The table may show only the location byte; recover the full fault word.
  const raw = fault.raw || {};
  const sgbd = String(fault.sgbd || '').toLowerCase();
  const full =
    typeof hexText === 'function'
      ? String(hexText(raw.F_HEX_CODE) || '').replace(/[^0-9a-fA-F]/g, '')
      : '';

  // Links are keyed scoped ("dsc_e46:B7") and bare ("B7"); try the most
  // specific first.
  const spell = (h) => {
    const out = [];
    for (const k of [h, h.replace(/^0+/, ''), h.padStart(4, '0')])
      if (k && !out.includes(k)) out.push(k);
    return out;
  };
  const tiers = [];
  // 0. fault location number under the module's variant
  const ort = Number(raw.F_ORT_NR);
  if (
    sgbd &&
    raw.F_ORT_NR != null &&
    raw.F_ORT_NR !== '' &&
    Number.isFinite(ort)
  )
    tiers.push([`${sgbd}:${ort.toString(16).toUpperCase()}`]);
  // 1. this module's own link for this code
  if (sgbd)
    tiers.push(
      [...(full ? spell(full) : []), ...spell(code)].map((k) => `${sgbd}:${k}`)
    );
  // An exact calculation stops here; the tiers below are guesses.
  const exact = !!(opts && opts.exact);
  // 2. the full fault word
  if (!exact && full && full !== code) tiers.push(spell(full));
  // 3. the bare code, unless it is just a location byte
  if (!exact && code.replace(/^0+/, '').length > 2) tiers.push(spell(code));

  const collect = (list) => {
    const got = [];
    for (const k of list)
      for (const one of byFault[k] || []) if (!got.includes(one)) got.push(one);
    return got;
  };
  let ids = [];
  for (const tier of tiers) {
    ids = collect(tier);
    if (ids.length) break;
  }
  for (const id of ids) {
    const m = modules[id] || {};
    out.push({
      id,
      type: 'ABL',
      title: m.title || id,
      component: m.component || m.title || fault.desc || id,
      priority: m.priority == null ? 0 : Number(m.priority),
      state: 'none',
      fault: code,
    });
  }
  if (out.length || exact) return out;
  // No module link: fall back to the fault's document.
  await istaProbe(() =>
    typeof loadIstaTests === 'function' ? loadIstaTests() : null
  );
  const doc =
    typeof istaTestFor === 'function' ? istaTestFor(fault.desc) : null;
  if (doc)
    out.push({
      id: `DOC ${doc.slug || doc.title || fault.desc}`,
      type: 'ABL',
      title: doc.title || fault.desc,
      component: fault.desc || doc.title,
      priority: 0,
      state: 'none',
      fault: code,
      doc,
    });
  return out;
}

/**
 * Open a test plan row: its module, else its document, else a note.
 * @param {object} row
 * @param {object|null} car - the picked GarageCar
 * @param {string} chassis - development code
 * @param {Function} [after] - called when the window closes
 * @returns {Promise<void>}
 */
async function istaOpenPlanRow(row, car, chassis, after) {
  if (!row) return;
  const graph =
    row.id && typeof istaAblLoad === 'function'
      ? await istaProbe(() => istaAblLoad(row.id, chassis))
      : null;
  if (!graph) {
    if (row.doc) return istaOpenPlanDoc(row);
    if (typeof istaPageGrey === 'function' && typeof showIsta === 'function')
      return istaOpenPlanNote(row);
    return;
  }
  await istaOpen({
    label: row.title || row.id,
    _call: () => istaRunAblModule(graph, row, car, chassis, after),
  });
}

/**
 * The host hooks a test module needs to run against this car.
 * @param {object|null} car - the picked GarageCar
 * @param {string} chassis - development code
 * @param {object|null} vehicleText - vehicle state names
 * @returns {object} {job, module, native, vehicleText}
 */
function istaAblRunner(car, chassis, vehicleText) {
  return {
    job: async (spec) => {
      let sgbd = spec.sgbd;
      if (!sgbd && spec.group && typeof webResolveVariant === 'function')
        sgbd = await istaProbe(() => webResolveVariant(spec.group));
      if (!sgbd || spec.expired) return null;
      const q = spec.argText ? `?arg=${encodeURIComponent(spec.argText)}` : '';
      // Confirm every activation (DIAGNOSE_ENDE drives nothing).
      const write =
        typeof isWriteJob === 'function' &&
        isWriteJob(spec.job) &&
        !/^DIAGNOSE_ENDE$/i.test(String(spec.job || ''));
      if (
        write &&
        (typeof confirmActuators !== 'function' || confirmActuators()) &&
        typeof confirmDialog === 'function'
      ) {
        spec.asking = true;
        const okGo = await confirmDialog({
          title: `${spec.job} commands ${sgbd}`,
          body:
            'The test module is about to drive a component rather than ' +
            'read it. Make sure the module and anything it moves are safe.',
          confirmLabel: 'Trigger',
          danger: true,
        });
        spec.asking = false;
        if (!okGo) return { refused: true, job: spec.job, sgbd };
      }
      // Return a failed job's reason, not null.
      try {
        return await api(
          `/api/ecu/${sgbd}/run/${encodeURIComponent(spec.job)}${q}`,
          { method: 'POST' }
        );
      } catch (e) {
        return {
          error: String((e && e.message) || e),
          notify: write,
          job: spec.job,
          sgbd,
        };
      }
    },
    module: ({ identifier }) =>
      typeof istaAblLoad === 'function'
        ? istaAblLoad(identifier, chassis)
        : null,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    vehicleText: vehicleText || null,
    native: {
      // Fault lists come from the stored scan; other libraries run themselves.
      submodule: async ({ identifier, seed }) =>
        /FSLISTE/i.test(String(identifier || ''))
          ? istaAblFaultList(seed, car)
          : null,
      faultList: async ({ vars }) => istaAblFaultList(vars, car),
    },
  };
}

/**
 * Run a test module in the shell's content area.
 * @param {object} graph - the module
 * @param {object} row - its plan row
 * @param {object|null} car - the picked GarageCar
 * @param {string} chassis - development code
 * @param {Function} [after] - called when the window closes
 * @returns {Promise<void>} resolves when the window closes
 */
async function istaRunAblModule(graph, row, car, chassis, after) {
  const view = document.getElementById('view');
  if (!view || typeof istaAblWindow !== 'function') return Promise.resolve();
  view.innerHTML = '';
  const host = document.createElement('div');
  host.className = 'irablhost';
  view.appendChild(host);
  if (typeof setActions === 'function') setActions([]);

  // Test hook; keep it behind the query flag.
  const fake =
    typeof location !== 'undefined' &&
    /[?&]abltest=1\b/.test(location.search) &&
    typeof window !== 'undefined' &&
    typeof window.__ablRunner === 'object'
      ? window.__ablRunner
      : null;

  // the module's linked documents
  const idx = await istaProbe(() =>
    typeof istaAblIndex === 'function' ? istaAblIndex(chassis) : null
  );
  const linked =
    (idx &&
      idx.modules &&
      idx.modules[(row && row.id) || (graph && graph.identifier)] &&
      idx.modules[(row && row.id) || (graph && graph.identifier)].documents) ||
    [];

  // vehicle state names, shared by every module
  const vehicleText = await istaProbe(() =>
    typeof istaAblFetch === 'function'
      ? istaAblFetch('vehicle-states.json')
      : null
  );

  return new Promise((resolve) => {
    istaAblWindow(host, {
      graph,
      docs: (doc, label) => istaAblDocHtml(doc, label, chassis, linked),
      // schematic component clicks
      bindDesignators: (box, open) =>
        istaWiringBindDesignators(box, chassis, open),
      designatorDocs: (key) => istaWiringForDesignator(chassis, key),
      designatorHtml: (id) => istaWiringDocHtml(chassis, id),
      runner: fake || istaAblRunner(car, chassis, vehicleText),
      // Save the result as the plan row's state.
      onDone: (verdict) => {
        if (!row || !row.id || typeof istaPlanSetState !== 'function') return;
        const state =
          typeof istaPlanStateFor === 'function'
            ? istaPlanStateFor(verdict)
            : verdict === 'canceled'
              ? 'canceled'
              : 'performed';
        istaPlanSetState(car, row.id, state);
      },
      onClose: () => {
        if (typeof after === 'function') after();
        resolve();
      },
    });
  });
}

/**
 * The fault-memory library module's results, from the stored scan.
 * @param {object} vars - the caller's variables (SG_gruppe_v, Fehlerorte_v)
 * @param {object|null} car - the picked GarageCar
 * @returns {object} the variables the caller reads back
 */
function istaAblFaultList(vars, car) {
  const v = vars || {};
  const first = (x) => (Array.isArray(x) ? x[0] : x);
  const group = String(first(v.SG_gruppe_v) || '').toUpperCase();
  const places = (Array.isArray(v.Fehlerorte_v) ? v.Fehlerorte_v : [])
    .filter(Boolean)
    .map((x) => String(x).toUpperCase().replace(/^0X/, ''));
  const scan =
    typeof istaNewestScan === 'function' ? istaNewestScan(car) : null;
  const rows =
    typeof istaFaultRows === 'function'
      ? istaFaultRows(scan && scan.report)
      : [];
  // Match by fault location; the group is not compared.
  const mine = rows.filter((r) => {
    if (!places.length) return true;
    const code = String(r.code || '')
      .toUpperCase()
      .replace(/^0X/, '');
    return places.some((p) => code.endsWith(p));
  });
  const sgbd = (mine[0] && mine[0].sgbd) || (rows[0] && rows[0].sgbd) || '';
  return {
    Status_Fehlerspeicher_v: mine.length,
    Anzahl_Fehlerspeicher_v: mine.length,
    Sgbd_v: [sgbd],
    gSgbd_v: sgbd,
    Status_Ident_v: [scan ? 'OKAY' : ''],
    gJobstat1_v: scan ? 'OKAY' : '',
    Fkode_hex_v: mine.map((r) => String(r.code || '')),
    Fkode_Text_v: mine.map((r) => String(r.desc || '')),
    Fkode_Anzahl_ges_v: mine.length,
    Status_Ident_ges_v: scan ? 'OKAY' : '',
    SG_gruppe_v: [group],
  };
}
