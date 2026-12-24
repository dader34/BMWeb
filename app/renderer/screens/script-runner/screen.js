/**
 * @file Script runner app: drop an INPA script, inspect it, run it.
 * User scripts run through the same runtime, confirmations and write checks
 * as shipped ones.
 */

/** The loaded script, or null. */
let _scriptRunnerLoaded = null;

/** Name the user's script is cached under; no shipped script uses it. */
const SR_EXEC_NAME = 'bmweb_user_script';

/** sessionStorage key keeping the user's files for this tab. */
const SR_KEEP = 'bmweb.scriptRunner';

/**
 * Keep the files for this tab as base64.
 * @param {File[]} files
 * @returns {Promise<void>}
 */
async function scriptRunnerKeep(files) {
  try {
    const list = [];
    for (const f of Array.from(files || [])) {
      const b = new Uint8Array(await f.arrayBuffer());
      let bin = '';
      for (let i = 0; i < b.length; i += 0x8000)
        bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
      list.push({ name: f.name, b64: btoa(bin) });
    }
    sessionStorage.setItem(
      SR_KEEP,
      JSON.stringify({ files: list, running: false })
    );
  } catch (e) {
    // storage blocked or full: not kept
  }
}

/** @returns {{files: {name: string, b64: string}[], running: boolean}|null} */
function scriptRunnerKept() {
  try {
    return JSON.parse(sessionStorage.getItem(SR_KEEP) || 'null');
  } catch (e) {
    return null;
  }
}

/**
 * Record whether the kept script is running, to restart it on reload.
 * @param {boolean} on
 * @returns {void}
 */
function scriptRunnerKeepRunning(on) {
  const k = scriptRunnerKept();
  if (!k) return;
  k.running = on;
  try {
    sessionStorage.setItem(SR_KEEP, JSON.stringify(k));
  } catch (e) {
    // not kept
  }
}

/**
 * Reload the kept files and restart the script if it was running.
 * @returns {Promise<void>}
 */
async function scriptRunnerRestore() {
  const k = scriptRunnerKept();
  if (!k || !Array.isArray(k.files) || !k.files.length) return;
  const files = k.files.map(
    (f) =>
      new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name)
  );
  await scriptRunnerLoad(files, false);
  const loaded = _scriptRunnerLoaded;
  if (!k.running || !loaded || lastScreen !== showScriptRunner) return;
  await scriptRunnerTarget(loaded);
  if (lastScreen === showScriptRunner) scriptRunnerRun(loaded);
}

/**
 * Open the Script runner.
 * @returns {void}
 */
function showScriptRunner() {
  lastScreen = showScriptRunner;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Script runner' },
  ]);
  document.body.classList.add('apps-section');
  sbLeft.textContent = 'script runner';
  const input = `<input type="file" id="sr-input" multiple hidden
             accept=".ipo,.IPO,.ips,.IPS,.src,.SRC,.h,.H" />`;
  // INPA-style and modern layouts share element ids.
  view.innerHTML = inpaMode()
    ? `<div class="t32-win sr-win" id="sr-win">
      <div class="t32-titlebar">Script runner</div>
      <div class="sr-win-body">
        <fieldset class="sr-win-group" id="sr-drop" tabindex="0"
                  role="button" aria-label="Choose an INPA script">
          <legend>Script file</legend>
          <div class="sr-win-file">
            <span class="sr-win-field" id="sr-loaded">(no script loaded)</span>
            <button class="sr-win-btn" id="sr-pick" type="button">Open...</button>
          </div>
          <div class="sr-win-hint">A compiled .IPO, or a .IPS / .SRC source with the .h and .SRC
            files it includes. Drop them anywhere on this window; nothing is uploaded, and only this tab keeps them.</div>
        </fieldset>
        ${input}
        <div class="sr-win-results">
          <div id="sr-report"></div>
          <div id="sr-run"></div>
        </div>
      </div>
      <div class="sr-win-status"><span id="sr-status">Ready</span></div>
    </div>`
    : head(
        'INPA',
        'Script runner',
        'Run an INPA script against the car: a compiled .IPO, or a .IPS / .SRC source compiled here.'
      ) +
      `<div class="sr-modern">
      <div class="sr-mdrop" id="sr-drop" tabindex="0" role="button"
           aria-label="Choose an INPA script">
        <div class="sr-mdrop-icon" aria-hidden="true">⇪</div>
        <div class="sr-mdrop-text">
          <div class="sr-mdrop-title">Drop an INPA script here</div>
          <div class="sr-mdrop-sub">
            <span class="sr-chip">.IPO</span> compiled, or
            <span class="sr-chip">.IPS</span><span class="sr-chip">.SRC</span> source with its
            <span class="sr-chip">.h</span> includes. Nothing is uploaded; only this tab keeps them.
          </div>
          <div class="sr-loaded-line" id="sr-loaded" hidden></div>
        </div>
        <button class="btn primary" id="sr-pick" type="button">Choose files</button>
      </div>
      ${input}
      <div class="sr-mgrid">
        <div id="sr-report"></div>
        <div id="sr-run"></div>
      </div>
    </div>`;
  scriptRunnerWire();
  scriptRunnerActions();
  if (_scriptRunnerLoaded) scriptRunnerRender(_scriptRunnerLoaded);
  else scriptRunnerRestore();
}

/**
 * Set the F-key bar.
 * @param {Array<Object>} [extra] Keys before Back.
 * @returns {void}
 */
function scriptRunnerActions(extra) {
  setActions([
    ...(extra || []),
    {
      key: 'p',
      label: 'Print',
      kind: 'print',
      fn: () => (typeof window.print === 'function' ? window.print() : null),
    },
    {
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: () => showApps(),
    },
  ]);
}

/**
 * Wire the drop zone and the file picker.
 * @returns {void}
 */
function scriptRunnerWire() {
  const input = document.getElementById('sr-input');
  // Drop target: the whole classic window, or the modern drop card.
  const area = document.getElementById('sr-drop');
  const drop = document.getElementById('sr-win') || area;
  if (!area || !drop || !input) return;
  const open = () => input.click();
  document.getElementById('sr-pick').addEventListener('click', (e) => {
    e.stopPropagation();
    open();
  });
  area.addEventListener('click', open);
  area.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  });
  input.addEventListener('change', () => {
    if (input.files && input.files.length) scriptRunnerLoad(input.files);
  });
  for (const ev of ['dragenter', 'dragover']) {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add('is-over');
    });
  }
  for (const ev of ['dragleave', 'drop']) {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.remove('is-over');
    });
  }
  drop.addEventListener('drop', (e) => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) scriptRunnerLoad(files);
  });
}

/**
 * Read, decode or compile the dropped files and show what they are.
 * @param {FileList} files
 * @param {boolean} [keep=true] Keep them for this tab.
 * @returns {Promise<void>}
 */
async function scriptRunnerLoad(files, keep = true) {
  const report = document.getElementById('sr-report');
  const runner = document.getElementById('sr-run');
  if (runner) runner.innerHTML = '';
  if (report) report.innerHTML = '<div class="result-card">Reading…</div>';
  let read;
  try {
    read = await scriptRunnerRead(files);
  } catch (e) {
    if (report)
      report.innerHTML = errorBlock(
        `could not read the files: ${e && e.message}`
      );
    return;
  }
  if (!read.script) {
    if (report) {
      report.innerHTML = errorBlock(
        'no script among those files -- one of them has to be a .IPO, .IPS or .SRC'
      );
    }
    return;
  }
  if (keep) await scriptRunnerKeep(files);
  const built = scriptRunnerBuild(read.script, read.includes);
  const loaded = {
    name: read.script.name,
    stem: ipofStem(read.script.name),
    dropped: Object.keys(read.includes),
    ignored: read.ignored,
    built,
  };
  _scriptRunnerLoaded = loaded;
  scriptRunnerRender(loaded);
}

/**
 * Set the classic window's status line.
 * @param {string} text
 * @returns {void}
 */
function scriptRunnerStatus(text) {
  const s = document.getElementById('sr-status');
  if (s) s.textContent = text || 'Ready';
}

/**
 * Draw the parse report and, when the script is runnable, the Run button.
 * @param {Object} loaded
 * @returns {void}
 */
function scriptRunnerRender(loaded) {
  // Shrink the drop zone to one line.
  const drop = document.getElementById('sr-drop');
  const line = document.getElementById('sr-loaded');
  if (drop && line) {
    drop.classList.add('sr-loaded');
    line.hidden = false;
    line.innerHTML =
      `<span class="sr-loaded-name">${esc(loaded.name)}</span>` +
      `<span class="sr-loaded-hint">Drop or choose another script to replace it</span>`;
  }
  const report = document.getElementById('sr-report');
  if (!report) return;
  const b = loaded.built;
  const rows = [];
  const kv = (k, v) =>
    `<div class="kv"><span class="kv-k">${esc(k)}</span>` +
    `<span class="kv-v">${esc(v)}</span></div>`;
  rows.push(kv('File', loaded.name));
  rows.push(
    kv(
      'Form',
      b.kind === 'compiled' ? 'compiled .IPO' : 'source, compiled here'
    )
  );
  if (b.includes && b.includes.length)
    rows.push(kv('Includes', b.includes.join(', ')));
  if (loaded.dropped.length)
    rows.push(kv('Dropped alongside', loaded.dropped.join(', ')));
  if (loaded.ignored.length)
    rows.push(kv('Ignored', loaded.ignored.join(', ')));

  if (!b.ok) {
    const lines = b.errors
      .map(
        (e) =>
          `<div class="kv"><span class="kv-k">${e.line ? `line ${e.line}` : 'error'}</span>` +
          `<span class="kv-v">${esc(e.text || e.message)}</span></div>`
      )
      .join('');
    report.innerHTML =
      `<div class="result-card"><div class="result-head">Script</div>${rows.join('')}</div>` +
      `<div class="result-card sr-bad"><div class="result-head">` +
      `${b.errors.length} problem${b.errors.length === 1 ? '' : 's'}</div>${lines}</div>` +
      (b.missing && b.missing.length
        ? `<div class="result-card"><div class="result-head">What is missing</div>` +
          `<div class="kv"><span class="kv-v">Drop ${esc(b.missing.join(', '))} in with the ` +
          `script. These are BMW's own files and are not part of this app.</span></div></div>`
        : '');
    const run = document.getElementById('sr-run');
    if (run) run.innerHTML = '';
    scriptRunnerStatus(
      `${loaded.name}: ${b.errors.length} problem${b.errors.length === 1 ? '' : 's'}`
    );
    scriptRunnerActions();
    return;
  }

  const exec = b.exec;
  const inv = ipofInventory(exec);
  const entry = exec.procs.inpainit
    ? 'inpainit'
    : exec.procs.SgbdInpaCheck
      ? 'SgbdInpaCheck'
      : null;
  if (inv.menus.length) rows.push(kv('Menus', inv.menus.join(', ')));
  if (exec.imports && Object.keys(exec.imports).length) {
    rows.push(kv('DLL imports', Object.values(exec.imports).join(', ')));
  }
  rows.push(
    kv('Entry', entry || 'none -- this script has no INPA entry point')
  );
  if (exec.coding) {
    rows.push(
      kv('Dialect', 'an NCS coding dispatcher, not a diagnostic script')
    );
  }

  report.innerHTML = `<div class="result-card"><div class="result-head">Script</div>${rows.join('')}</div>`;
  scriptRunnerStatus(
    `${loaded.name}: ${b.kind === 'compiled' ? 'compiled .IPO' : 'source, compiled here'}`
  );

  const run = document.getElementById('sr-run');
  if (!run) return;
  if (!entry || exec.coding) {
    run.innerHTML =
      `<div class="result-card"><div class="result-head">Not runnable</div>` +
      `<div class="kv"><span class="kv-v">${
        exec.coding
          ? 'This is a coding dispatcher. It reads correctly, but it drives the coding host, not a diagnostic session.'
          : 'INPA starts a script at inpainit or SgbdInpaCheck. This file declares neither, so there is nothing to start.'
      }</span></div></div>`;
    scriptRunnerActions();
    return;
  }
  run.innerHTML =
    `<div class="result-card"><div class="result-head">Run</div>` +
    `<div class="sr-run-row"><span class="kv-v" id="sr-target">Choosing the module…</span>` +
    `<button class="btn primary" id="sr-go" type="button">Run this script</button></div>` +
    '</div>';
  scriptRunnerTarget(loaded);
}

/**
 * Pick the module the script drives and offer to run it.
 * @param {Object} loaded
 * @returns {Promise<void>}
 */
async function scriptRunnerTarget(loaded) {
  const line = document.getElementById('sr-target');
  const go = document.getElementById('sr-go');
  let target;
  try {
    target = await scriptRunnerSgbd(loaded.built.exec, loaded.stem);
  } catch (e) {
    target = {
      sgbd: loaded.stem.toLowerCase(),
      how: "the script's own name",
      choices: [],
    };
  }
  loaded.target = target;
  if (line) {
    line.textContent =
      `Jobs go to ${target.sgbd.toUpperCase()}: ${target.how}` +
      (target.choices.length > 1
        ? ` (of ${target.choices.length} it names)`
        : '');
  }
  if (go) go.addEventListener('click', () => scriptRunnerRun(loaded));
  scriptRunnerActions([
    { key: '1', label: 'Run', fn: () => scriptRunnerRun(loaded) },
  ]);
}

/**
 * Run the script in the live runtime under its SGBD, like a shipped module.
 * @param {Object} loaded
 * @returns {Promise<void>}
 */
async function scriptRunnerRun(loaded) {
  lastScreen = () => scriptRunnerRun(loaded);
  scriptRunnerKeepRunning(true);
  const target = loaded.target || { sgbd: loaded.stem.toLowerCase() };
  const sgbd = target.sgbd;
  if (
    typeof irSeedExec !== 'function' ||
    typeof ipoProgramOpen !== 'function'
  ) {
    const run = document.getElementById('sr-run');
    if (run) run.innerHTML = errorBlock('the live script runtime did not load');
    return;
  }
  irSeedExec(SR_EXEC_NAME, loaded.built.exec);
  const ecu = {
    sgbd,
    _irFrom: SR_EXEC_NAME,
    code: loaded.stem.toUpperCase(),
    label: `${loaded.name} (supplied script)`,
    _variant: sgbd.toUpperCase(),
    // No chassis, or the runtime routes to the vehicle view.
  };
  view.innerHTML =
    '<div class="etk-idcard sr-card"><div class="results-panel" id="sr-host"></div></div>';
  const host = document.getElementById('sr-host');
  const back = () => {
    scriptRunnerKeepRunning(false);
    showScriptRunner();
  };
  sbLeft.textContent = `${sgbd}.prg · starting`;
  let opened;
  try {
    opened = await ipoProgramOpen(ecu, host, back);
  } catch (e) {
    opened = false;
    if (host)
      host.innerHTML = errorBlock(`the script stopped: ${e && e.message}`);
  }
  if (!opened && host && !host.innerHTML) {
    host.innerHTML = errorBlock(
      `${sgbd} did not start -- the runtime would not take this script`
    );
  }
  if (!opened) {
    setActions([
      {
        key: 'Escape',
        keyLabel: 'Esc',
        label: 'Back',
        kind: 'back',
        fn: back,
      },
    ]);
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    showScriptRunner,
    scriptRunnerLoad,
    scriptRunnerRender,
    scriptRunnerRun,
  };
}
