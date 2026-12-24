/**
 * @file Opens the live program for a module and pauses it while a remote
 * helper has the cable. Loads last in screens/ipo-runtime/ and exports its API.
 */

/** @type {IpoProgram|null} the program whose view is showing */
let _ipoCurrent = null;

/**
 * Forget the current program once it leaves its view.
 * @returns {void}
 */
function ipoProgramLeft() {
  _ipoCurrent = null;
}

/**
 * True while an admitted remote helper drives the cable; the owner's module screens stay off.
 * @returns {boolean}
 */
function ipoRemoteDriving() {
  return (
    typeof Remote !== 'undefined' &&
    Remote &&
    Remote.role === 'owner' &&
    !!Remote.accepted
  );
}

/**
 * Close the owner's running program because a helper was admitted.
 * @returns {void}
 */
function ipoPauseForRemote() {
  if (_ipoCurrent) {
    _ipoCurrent.close();
    _ipoCurrent = null;
  }
}

/**
 * Show a notice in the module container with only a Back key.
 * @param {HTMLElement} container - the view
 * @param {string} html - the notice
 * @param {string} status - the status-bar text
 * @param {() => void} back - leave the module view
 * @returns {void}
 */
function ipoNotice(container, html, status, back) {
  container.className = 'results-panel';
  container.innerHTML = html;
  sbLeft.textContent = status;
  setActions([ipoBackAction(() => back())]);
}

/**
 * HTML for "module did not identify itself", with the variant probe's result.
 * @param {object} ecu - the module
 * @param {IpoProgram} program - the program that failed to start
 * @returns {string} HTML
 */
function ipoStoppedHtml(ecu, program) {
  const m = (program.messages || []).slice(-1)[0];
  const rd =
    typeof webResolveVariantLast === 'function'
      ? webResolveVariantLast()
      : null;
  const g = String(ecu.group || '').toLowerCase();
  const why =
    rd && g && rd.group === g && rd.path !== 'resolved'
      ? `<div style="margin-top:14px;font-size:12px;color:var(--ink-faint)">` +
        `Variant probe ${esc(g)}: <b>${esc(rd.path)}</b>` +
        (rd.empty != null || rd.real != null
          ? ` (${Number(rd.real || 0)} answered, ${Number(rd.empty || 0)} silent)`
          : '') +
        (rd.error ? ` — ${esc(String(rd.error))}` : '') +
        `. The car did not name this module, so the script checked the ` +
        `SGBD filename instead. Ignition on, reopen the module.</div>`
      : '';
  return (
    `<div class="empty"><div class="empty-big" style="color:var(--amber)">` +
    `${esc(m ? ipoText(m.title) : `${ecu.label} is not answering`)}</div>` +
    `<div>${esc(
      m
        ? ipoText(m.body || '')
        : 'The cable is connected, but this module did not identify itself. It may not be fitted to this car, or the ignition may need to be on.'
    )}</div>${why}</div>`
  );
}

/**
 * Load the set of shipped SGBDs onto the module, once.
 * @param {object} ecu - the module
 * @returns {Promise<void>}
 */
async function ipoLoadKnownSgbds(ecu) {
  if (ecu._ipoKnownSgbds) return;
  const idx = await fetch('api/ecu-index.json')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  // a failed fetch is tried again next time
  if (!idx) return;
  ecu._ipoKnownSgbds = new Set(Object.keys(idx).map((k) => k.toLowerCase()));
}

/** @type {Promise<Object<string, string[]>|null>|null} */
let _ipoVariantsByGroupP = null;
/**
 * Group to variants map, fetched once; null when the fetch fails.
 * @returns {Promise<Object<string, string[]>|null>}
 */
function ipoVariantsByGroup() {
  return (_ipoVariantsByGroupP ??= fetch('data/groups/variants-by-group.json')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((map) => {
      // a failed fetch is tried again next time
      if (!map) _ipoVariantsByGroupP = null;
      return map;
    }));
}

/**
 * Variant names a script's inpainit accepts (its string constants naming a shipped SGBD).
 * @param {IpoExec} exec - the script
 * @param {Set<string>} known - every shipped SGBD, lowercased
 * @returns {string[]} lowercased
 */
function ipoScriptVariants(exec, known) {
  const toks =
    (exec.procs && (exec.procs.inpainit || exec.procs.SgbdInpaCheck)) || [];
  const out = [];
  for (const t of toks) {
    if (t.op !== 'const' || typeof t.v !== 'string') continue;
    const v = t.v.trim().toLowerCase();
    if (v && known.has(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

/**
 * Resolve the module a scriptchange target addresses by asking the car's group live.
 * @param {EcuRecord} ecu - the module the view opened
 * @param {string} script - the target script, lowercased
 * @param {IpoExec} exec - that script
 * @returns {Promise<EcuRecord|null>} null when nothing answered
 */
async function ipoResolveScriptEcu(ecu, script, exec) {
  const known = ecu._ipoKnownSgbds || new Set();
  const wants = ipoScriptVariants(exec, known);
  const byGroup = (await ipoVariantsByGroup()) || {};
  let group = null;
  let best = 0;
  for (const [g, list] of Object.entries(byGroup)) {
    const hits = (list || []).filter((v) =>
      wants.includes(String(v).toLowerCase())
    ).length;
    if (hits > best) {
      best = hits;
      group = g;
    }
  }
  let sgbd = null;
  if (group && typeof webResolveVariant === 'function') {
    try {
      sgbd = await webResolveVariant(group);
    } catch (e) {
      sgbd = null;
    }
    if (!sgbd) return null;
  } else if (wants.length) {
    sgbd = wants[0];
  } else if (known.has(script)) {
    sgbd = script;
  }
  if (!sgbd) return null;
  return {
    ...ecu,
    code: script,
    sgbd: String(sgbd).toLowerCase(),
    group: group ? group.toUpperCase() : ecu.group,
    _variant: String(sgbd).toUpperCase(),
    _irFrom: script,
    _sgbdBase: undefined,
    _scriptChangeOf: ecu.sgbd,
  };
}

/**
 * Close a program as soon as another screen replaces its view, so it sends
 * nothing more. An exit already running finishes.
 * @param {IpoProgram} program
 * @param {() => boolean} mine - whether its view is still showing
 * @returns {void}
 */
function ipoTieToScreen(program, mine) {
  let { closed, gen } = program;
  Object.defineProperties(program, {
    closed: {
      get: () => closed || (!program.leaving && !mine()),
      set: (v) => {
        closed = v;
      },
    },
    // NaN matches no generation, so a late answer changes nothing
    gen: {
      get: () => (program.closed ? NaN : gen),
      set: (v) => {
        gen = v;
      },
    },
  });
  const drive = program.drive;
  program.drive = async (...args) => {
    const r = await drive.apply(program, args);
    if (program.closed) program.closeUserbox();
    return r;
  };
}

/**
 * Stop a UI adapter from drawing once another screen replaces its view.
 * @param {IpoUi} ui - mutated
 * @param {() => boolean} mine - whether its view is still showing
 * @returns {IpoUi}
 */
function ipoTieUi(ui, mine) {
  for (const name of [
    'route',
    'status',
    'error',
    'message',
    'renderKeys',
    'paint',
    'left',
  ]) {
    const draw = ui[name];
    ui[name] = (...args) => (mine() ? draw(...args) : undefined);
  }
  return ui;
}

/**
 * Open the live program for a module; false when it cannot run live.
 * @param {object} ecu - the module
 * @param {HTMLElement} container
 * @param {() => void} back - leave the module view
 * @param {string|null} [openMenu] - deep-link menu
 * @param {string|null} [openScreen] - deep-link screen
 * @param {RegExp|string|null} [pressKey] - caption of a read key to press on arrival
 * @returns {Promise<boolean>}
 */
async function ipoProgramOpen(
  ecu,
  container,
  back,
  openMenu,
  openScreen,
  pressKey
) {
  if (typeof IpoVm === 'undefined' || typeof FeedHost === 'undefined')
    return false;
  const mine = typeof screenOwner === 'function' ? screenOwner() : () => true;
  if (ipoRemoteDriving()) {
    ipoNotice(
      container,
      `<div class="empty"><div class="empty-big" style="color:var(--amber)">A helper is driving your car</div>` +
        `<div>Your own module screens stay off while the remote session is live, so the helper's reads are not queued behind them. End the session to use this module yourself.</div></div>`,
      `${ecu.sgbd}.prg · remote session live`,
      back
    );
    return true;
  }
  if (typeof irLiveExec !== 'function' || typeof irExecSgbd !== 'function')
    return false;
  const exec = await irLiveExec(irExecSgbd(ecu));
  if (!exec || !exec.procs || !Object.keys(exec.procs).length) return false;
  if (!(exec.procs.inpainit || exec.procs.SgbdInpaCheck)) return false;
  // another screen opened while loading: start nothing, close nothing
  if (!mine()) return true;
  if (_ipoCurrent) _ipoCurrent.close();
  if (ecu._ir && typeof irUseTranslations === 'function')
    irUseTranslations(ecu._ir);
  await ipoLoadKnownSgbds(ecu);
  // Load fault dictionaries for translation.
  if (ipoTranslating() && typeof loadFaultDb === 'function') {
    try {
      await loadFaultDb();
    } catch (e) {
      /* results stay as sent */
    }
  }
  if (!mine()) return true;
  if (_ipoCurrent) _ipoCurrent.close();
  const ui = ipoTieUi(ipoMakeUi(ecu, container, back), mine);
  const program = new IpoProgram(ecu, exec, ui);
  ipoTieToScreen(program, mine);
  _ipoCurrent = program;
  sbLeft.textContent = `${ecu.sgbd}.prg · starting`;
  const r = await program.start();
  // another screen or program took over while the script started
  if (!mine() || (_ipoCurrent && _ipoCurrent !== program)) return true;
  // No adapter: show it even if the script opened its menu anyway.
  if (program.noCable) {
    program.close();
    _ipoCurrent = null;
    ipoNotice(
      container,
      errorBlock('no cable connected'),
      `${ecu.sgbd}.prg · no cable`,
      back
    );
    return true;
  }
  if (!r.ok) {
    _ipoCurrent = null;
    if (program.silent || r.reason === 'stopped') {
      ipoNotice(
        container,
        ipoStoppedHtml(ecu, program),
        `${ecu.sgbd}.prg · ${program.silent ? 'no response' : 'stopped'}`,
        back
      );
      return true;
    }
    if (r.reason === 'cancelled') {
      back();
      return true;
    }
    // Failed before the root menu: an app error, not the car.
    ipoNotice(
      container,
      errorBlock(
        `vm error: INPA's script for ${ecu.sgbd} did not start (${r.reason})`
      ),
      `${ecu.sgbd}.prg · failed`,
      back
    );
    return true;
  }
  // A deep link only opens menus and screens; it never presses a key.
  const wantScreen = openScreen && exec.procs[openScreen] ? openScreen : null;
  // Land on the menu that shows the linked screen.
  let landMenu = openMenu && exec.procs[openMenu] ? openMenu : null;
  if (wantScreen) {
    const shownHere = landMenu ? ipoScreenForMenu(exec, landMenu) : null;
    if (!(shownHere && shownHere.screen === wantScreen)) {
      const owner = ipoMenuForScreen(exec, wantScreen);
      if (owner) landMenu = owner;
    }
  }
  if (landMenu && landMenu !== program.menu) {
    await program.openMenu(landMenu, wantScreen ? { screen: wantScreen } : {});
  }
  // The menu prologue's setscreen wins; apply the link's screen after it.
  if (wantScreen && wantScreen !== program.screen) {
    await program.showScreen(wantScreen, false);
  }
  // Pressed as the user would, so a writing key still asks to confirm.
  if (pressKey) {
    const re =
      pressKey instanceof RegExp
        ? pressKey
        : new RegExp(
            `^${String(pressKey).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
            'i'
          );
    const it = (program.items || []).find((x) =>
      re.test(String(x.label || '').trim())
    );
    if (it && !program.closed) program.press(it.nr).catch(() => {});
  }
  return true;
}

if (typeof window !== 'undefined') {
  window.ipoProgramOpen = ipoProgramOpen;
  window.ipoResolveScriptEcu = ipoResolveScriptEcu;
  window.ipoPauseForRemote = ipoPauseForRemote;
  // Cmd/Ctrl+P prints the open module view.
  window.ipoPrintAvailable = () => !!(_ipoCurrent && !_ipoCurrent.closed);
  window.ipoPrintCurrent = () =>
    _ipoCurrent
      ? ipoPrintScreen(
          _ipoCurrent,
          _ipoCurrent.ecu,
          typeof inpaMode === 'function' && inpaMode()
        )
      : null;
  window.IpoProgram = IpoProgram;
  window.ipoMenuItems = ipoMenuItems;
  window.ipoWireTarget = ipoWireTarget;
  window.ipoScreenForMenu = ipoScreenForMenu;
  window.ipoNeedsConfirm = ipoNeedsConfirm;
  window.ipoMakeUi = ipoMakeUi;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipoNeedsConfirm,
    IpoProgram,
    ipoMenuItems,
    ipoWireTarget,
    ipoProgramOpen,
    ipoResolveScriptEcu,
    ipoScriptVariants,
    ipoMakeUi,
    ipoLineRows,
    ipoMenuTiles,
    ipoScreenComponents,
    ipoLampHtml,
    ipoGaugeHtml,
    ipoScreenLineNames,
    ipoProgramLeft,
    ipoPauseForRemote,
  };
}
