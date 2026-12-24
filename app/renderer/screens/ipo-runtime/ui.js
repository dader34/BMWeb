/**
 * @file The UI adapter: draws a running program in the app (F-key bar,
 * screen, dialogs, status line).
 */

/**
 * Set the key bar's caption to the menu title; empty restores the default.
 * @param {string} title
 * @returns {void}
 */
function ipoSetKeysCaption(title) {
  if (typeof document === 'undefined') return;
  const st = document.documentElement.style;
  if (title && title.trim())
    st.setProperty('--fkeys-caption', JSON.stringify(title));
  else st.removeProperty('--fkeys-caption');
}

/**
 * The Esc Back action for a menu without its own F10.
 * @param {() => void} fn - what Back does
 * @returns {object} an action-bar entry
 */
function ipoBackAction(fn) {
  return { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn };
}

/**
 * Build the UI adapter for a module's container.
 * @param {object} ecu - the module (sgbd, label, chassis)
 * @param {HTMLElement} container - where the view is drawn
 * @param {() => void} back - leave the module view
 * @returns {IpoUi}
 */
function ipoMakeUi(ecu, container, back) {
  const inpa = typeof inpaMode === 'function' && inpaMode();
  let gridEl = null,
    statusEl = null,
    machineEl = null;
  /** INPA's progress window, while open. */
  let progress = null;
  /** The viewopen file currently in the DOM. */
  let paintedView = null;

  const build = () => {
    container.className = inpa ? 'ipo-view ipo-inpa' : 'ipo-view results-panel';
    container.innerHTML =
      `<div class="ipo-screen"></div>` +
      `<div class="ipo-machine" hidden></div>` +
      `<div class="ipo-status mono"></div>`;
    gridEl = container.querySelector('.ipo-screen');
    machineEl = container.querySelector('.ipo-machine');
    statusEl = container.querySelector('.ipo-status');
  };
  build();

  /**
   * Draw the F-key bar; the script's F10 is Back, else the app adds an Esc Back.
   * @param {IpoProgram} p - the program
   * @returns {void}
   */
  const renderKeys = (p) => {
    const shown = (it) => !it.hidden || !!it.legendLabel;
    const plain = p.items.filter((it) => !it.shift && shown(it));
    const shifted = p.items.filter((it) => it.shift && shown(it));
    const asAction = (it) => {
      const n = it.shift ? it.nr - IPO_SHIFT_BASE : it.nr;
      return {
        key: n === 20 ? null : String(n % 10),
        keyLabel: it.shift ? `⇧F${it.nr - IPO_SHIFT_BASE}` : `F${it.nr}`,
        label: ipoKeyLabel(p, it),
        kind: it.nr === IPO_BACK_KEY ? 'back' : undefined,
        fn: () => p.press(it.nr),
      };
    };
    const acts = plain.map(asAction);
    if (!plain.some((it) => it.nr === IPO_BACK_KEY)) {
      acts.push(ipoBackAction(() => p.back()));
    }
    const put = () =>
      setActions(acts, shifted.length ? shifted.map(asAction) : undefined);
    if (typeof setActions === 'function') {
      if (typeof keepActivationsDuring === 'function')
        keepActivationsDuring(put);
      else put();
    }
    ipoSetKeysCaption(ipoText(p.title || ''));
    if (machineEl) machineEl.hidden = true;
  };

  /** @type {IpoUi} */
  const ui = {
    // Worker timer, so hidden tabs do not stretch scripted waits.
    sleep: (ms) =>
      typeof bmwSleep === 'function'
        ? bmwSleep(ms)
        : new Promise((r) => setTimeout(r, ms)),
    loadExec: async (sgbd) => {
      try {
        return typeof irLiveExec === 'function' ? await irLiveExec(sgbd) : null;
      } catch (e) {
        return null;
      }
    },
    route: (p) => {
      if (typeof routeSetCar === 'function' && ecu.chassis && ecu.sgbd) {
        const rootMenu = p.rootMenu || (p.rootMenu = p.menu);
        routeSetCar(ecu.chassis, ecu.sgbd, p.menu === rootMenu ? null : p.menu);
      }
    },
    status: (p, text) => {
      if (statusEl) statusEl.textContent = text;
      sbLeft.textContent = `${(p.ecu || ecu).sgbd}.prg · ${p.menu || ''} · ${text}`;
    },
    error: (p, text) => {
      if (statusEl) statusEl.textContent = `error: ${text}`;
      sbLeft.textContent = `${(p.ecu || ecu).sgbd}.prg · ${text}`;
    },
    message: (title, body) =>
      messageDialog({
        title: esc(ipoText(title)),
        body: esc(ipoText(body || '')),
      }),
    askInput: (step, label) => irAskInput(step, label),
    confirmKey: (p, it, jobs, writes) =>
      confirmDialog({
        title: `${esc(ipoKeyLabel(p, it))} on ${esc((p.ecu || ecu).label)}?`,
        body:
          `Runs INPA's own key script live; it can send ` +
          `<span class="mono">${jobs.map(esc).join(' · ')}</span>.` +
          `<br><br>The argument is computed by the script, exactly as INPA ` +
          `computes it.`,
        confirmLabel: 'Run',
        danger: writes.length > 0,
      }),
    confirmWrite: (p, job, arg, ctx) =>
      confirmDialog({
        title: `Send ${esc(job)} on ${esc((p.ecu || ecu).label)}?`,
        body:
          `The ${esc(ctx && ctx.label ? ctx.label : 'script')} wants to send ` +
          `<span class="mono">${esc(job)}${arg ? ' ' + esc(arg) : ''}</span>` +
          ` to the module.` +
          (ctx && String(ctx.scope || '').startsWith('screen:')
            ? ` This screen sends it on every refresh; confirming allows it ` +
              `for as long as the screen is open.`
            : ''),
        confirmLabel: 'Send',
        danger: true,
      }),
    pickComponent: (p, step) => ipoPickComponent(p, step),
    pickHome: (p, step) => ipoPickHome(p, step),
    // Save-as: the browser's file picker, else a download.
    saveFile: (p, step) => ipoSaveFilePick(p, step),
    writeFile: (p, picked, lines) => ipoSaveFileWrite(picked, lines),
    pickLines: (p, names, multiple, current, hints) =>
      ipoPickLines(names, multiple, current, hints),
    printScreen: (p) => ipoPrintScreen(p, p.ecu || ecu, inpa),
    printFile: (p, name, lines) => ipoPrintFile(p, p.ecu || ecu, name, lines),
    resolveScriptEcu: (from, script, exec) =>
      // The home script names modules from the chassis config.
      from && from.sgbd === IPO_HOME_SGBD
        ? ipoHomeEcuFor(from, script)
        : ipoResolveScriptEcu(from, script, exec),
    machineTick: (p, step, guards) => ipoMachineTick(machineEl, step, guards),
    // INPA's progress window; Cancel ends the body between jobs.
    userbox: (p, box) => {
      if (!box) {
        if (progress) progress.close();
        progress = null;
        return;
      }
      const lines = box.lines || [];
      const text = lines.length ? ipoText(lines[lines.length - 1]) : '';
      if (!progress) {
        progress = progressDialog({
          title: esc(ipoText(box.title || '')),
          text,
          onCancel: () => {
            progress = null;
            p.cancel();
          },
        });
      } else {
        progress.update(text);
      }
    },
    renderKeys,
    paint: (p) => {
      if (!gridEl) return;
      ipoSetKeysCaption(ipoText(p.title || ''));
      // viewopen: the file stays in the DOM so its scroll survives cycles.
      if (p.view) {
        if (p.view !== paintedView) {
          paintedView = p.view;
          if (
            p.view.report &&
            p.view.showReport &&
            typeof ipoProtocolRender === 'function'
          ) {
            const drawn = p.view;
            // Then attach freeze frames and offer to save the report.
            Promise.resolve(ipoProtocolRender(gridEl, p)).then(async () => {
              if (p.view !== drawn) return;
              if (typeof garageAttachEnv === 'function')
                await garageAttachEnv(gridEl, drawn.report, {
                  screensFor:
                    typeof garageScreensFor === 'function'
                      ? garageScreensFor
                      : null,
                });
              if (p.view === drawn && typeof garageOfferSave === 'function')
                garageOfferSave(gridEl, drawn, p.ecu);
            });
          } else {
            // Translate whole lines only, keeping their indent.
            const tr =
              typeof phraseText === 'function'
                ? (l) => {
                    const s = String(l);
                    const body = s.trimStart();
                    const pad = s.slice(0, s.length - body.length);
                    const out = phraseText(body.trimEnd());
                    return out === body.trimEnd() ? s : pad + out;
                  }
                : (l) => l;
            gridEl._ipoHtml = null;
            gridEl.innerHTML = `<pre class="ipo-protocol mono">${esc(
              (p.view.lines || []).map(tr).join('\n')
            )}</pre>`;
          }
        }
        return;
      }
      paintedView = null;
      if (inpa) ipoPaintGrid(gridEl, p);
      else ipoPaintLines(gridEl, p);
    },
    left: () => {
      ipoSetKeysCaption('');
      ipoProgramLeft();
      if (typeof back === 'function') back();
    },
  };
  return ui;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ipoBackAction, ipoMakeUi };
}
