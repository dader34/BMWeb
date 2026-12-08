/**
 * @file First-run tutorial: a one-time offer, then a tour over the app's
 * real controls. Replayable from Settings.
 *
 * - Step selectors name other screens' controls; a missing target is skipped.
 */

/* exported maybeOfferTutorial, startTutorial, runTour */

/**
 * One tour step.
 * @typedef {object} TourStep
 * @property {'home'|'module'|'apps'} screen - screen the target is on
 * @property {string} sel - CSS selector to spotlight
 * @property {string} title
 * @property {string} body
 */

/** Spotlight ring padding, px. */
const TOUR_RING_PAD = 8;

/** Tip margin from the viewport edge, px. */
const TOUR_VIEWPORT_MARGIN = 12;

/** Fade-out time, ms. */
const TOUR_FADE_MS = 160;

/** Demo module chassis; renders offline. */
const TOUR_MODULE_CHASSIS = 'E46';

/** Config section key for the engine group. */
const TOUR_MODULE_SECTION = 'ROOT_MOTOR';

/** Demo module SGBD (engine ECU). */
const TOUR_MODULE_SGBD_RE = /ms45/i;

/**
 * Open the demo module, else the first module of the first section.
 * @returns {Promise<void>}
 */
async function openTourModule() {
  const ch = await api(`/api/chassis/${TOUR_MODULE_CHASSIS}`);
  const sec =
    ch.sections.find((s) => s.key === TOUR_MODULE_SECTION) || ch.sections[0];
  const ecu =
    sec.ecus.find((e) => TOUR_MODULE_SGBD_RE.test(e.sgbd)) || sec.ecus[0];
  await showEcu(TOUR_MODULE_CHASSIS, sec.name, ecu);
}

/**
 * How to reach each step's screen.
 * @type {Record<TourStep['screen'], () => Promise<void>|void>}
 */
const TOUR_SCREENS = {
  home: () => showChassis(),
  module: () => openTourModule(),
  apps: () => showApps(),
};

/**
 * Optional tour of the Apps hub.
 * @returns {TourStep[]}
 */
function appsTourSteps() {
  return [
    {
      screen: 'apps',
      sel: '.apps-list',
      title: 'The Apps hub',
      body:
        'Beyond live diagnostics, ' +
        APP_NAME +
        " ports BMW's own dealer " +
        "reference tools -- offline, no login. Here they are; let's look " +
        'at each one.',
    },
    {
      screen: 'apps',
      sel: '.app-entry[data-app="lookup"]:not(.app-absent)',
      title: 'Diagnostic Plans & Trouble Codes',
      body:
        'Search any fault code and read its plain-English meaning, then the ' +
        "ISTA service data and step-by-step diagnostic procedure BMW's own " +
        'technicians follow. Works with no car attached.',
    },
    {
      screen: 'apps',
      sel: '.app-entry[data-app="wiring"]:not(.app-absent)',
      title: 'Wiring Diagrams (WDS)',
      body:
        "BMW's own WDS schematics, component locations and connector views. " +
        "Enter a VIN and it opens straight to your car's diagrams and " +
        'filters them to your exact engine and body.',
    },
    {
      screen: 'apps',
      sel: '.app-entry[data-app="etk"]:not(.app-absent)',
      title: 'Parts Catalogue (ETK)',
      body:
        "BMW's ETK parts catalogue: exploded diagrams, part numbers and " +
        'supersessions by chassis. Decode a VIN to jump straight to your ' +
        "exact vehicle's parts.",
    },
    {
      screen: 'apps',
      sel: '.app-entry[data-app="tool32"]:not(.app-absent)',
      title: 'Web32',
      body:
        'The power tool: run any SGBD job on a module directly and read its ' +
        'raw result registers -- the same low-level access the factory ' +
        'ToolSet32 gives, in your browser.',
    },
    {
      screen: 'apps',
      sel: '.app-entry[data-app="backup"]:not(.app-absent)',
      title: 'Flashing/Tuning & Logging',
      body:
        'Read and flash the DME and transmission, and tune: its Tuning ' +
        'page opens a firmware BIN as raw hex, or a TunerPro .xdf to edit ' +
        'constants, flags and maps by name.',
    },
    {
      screen: 'apps',
      sel: '.apps-list',
      title: "That's the tour",
      body:
        "That's everything. Plug in a K+DCAN cable when you're ready, or " +
        'keep exploring offline -- and you can replay this tour any time ' +
        'from Settings.',
    },
  ];
}

/**
 * Base tour steps for the current layout mode.
 * @returns {TourStep[]}
 */
function tourSteps() {
  const classic = typeof inpaMode === 'function' && inpaMode();
  const steps = [
    {
      screen: 'home',
      sel: '#link-status',
      title: 'Cable & connection',
      body:
        APP_NAME +
        ' talks to the car over a K+DCAN USB cable. This LED shows ' +
        'the link state: green when the cable answers, red when it does ' +
        'not. With no cable connected you can still browse every screen ' +
        'offline, so feel free to explore before you plug in.',
    },
    classic
      ? {
          screen: 'home',
          sel: '.inpa-vsel',
          title: 'Select your vehicle',
          body:
            'Each row is a chassis. Press the function key shown, the ' +
            'matching number key, or click the row. Common models are ' +
            'listed here; everything else lives under "Other models".',
        }
      : {
          screen: 'home',
          sel: '.chassis-grid',
          title: 'Select your vehicle',
          body:
            'Click a chassis card to load its control modules, grouped by ' +
            'system: engine, transmission, brakes, body. The number keys ' +
            'jump to common chassis directly.',
        },
  ];
  steps.push(
    {
      screen: 'module',
      sel: '.inpa-haupt, .group-grid',
      title: 'Inside a module',
      body:
        'This is a real module: the E46 engine ECU. Its functions are ' +
        'grouped the way the factory tool groups them. Fault memory ' +
        'reads codes with plain English descriptions, detail, freeze ' +
        'frames, and clear; Status screens show live values; ' +
        'Activations run actuator tests.',
    },
    {
      screen: 'module',
      sel: '.breadcrumbs',
      title: 'Breadcrumbs',
      body:
        'Always shows where you are: vehicle, module, screen. Click any ' +
        'part to jump straight back to it.',
    },
    {
      screen: 'module',
      sel: '#fkeybar',
      title: 'Function keys',
      body:
        'Every action on the current screen has a key: digits select, ' +
        'Esc or Delete goes back. The status line in the corner shows ' +
        'what the app is doing at all times. Live values poll ' +
        'continuously as gauges, and several can be watched together ' +
        'or streamed to a CSV file with timestamps.',
    },
    {
      screen: 'module',
      sel: '#settings-btn',
      title: 'Make it yours',
      body:
        'Pick a theme, switch between classic and modern screen ' +
        'layouts, choose English or original EDIABAS labels, enable ' +
        'auto-scan on open, set a startup vehicle, and replay this ' +
        'tour, any time, from Settings.',
    }
  );
  return steps;
}

/**
 * Whether the page opened on a deep link (#apps/... or ?dtc=).
 * @returns {boolean}
 */
function bootedIntoDeepLink() {
  try {
    const h = (location.hash || '').replace(/^#\/?/, '').replace(/\/$/, '');
    if (h && h !== 'apps' && /^apps\//.test(h)) return true;
    if (new URLSearchParams(location.search).get('dtc')) return true;
    return false;
  } catch (e) {
    return false;
  }
}

/**
 * Offer the tour once, on first start.
 * @returns {Promise<void>}
 */
async function maybeOfferTutorial() {
  if (Settings.get('tutorialSeen', 'no') === 'yes') return;
  // deep link: skip without marking it seen
  if (bootedIntoDeepLink()) return;
  Settings.set('tutorialSeen', 'yes');
  const go = await confirmDialog({
    title: `Welcome to ${APP_NAME}`,
    body:
      'Would you like to walk through the tutorial? It takes under a ' +
      'minute and shows where everything lives.',
    confirmLabel: 'Take the tour',
    cancelLabel: 'Not now',
  });
  if (go) startTutorial();
}

/**
 * Run the tutorial tour.
 * @param {{ full?: boolean }} [opts] - full: base and apps tour, no offer between
 * @returns {Promise<void>}
 */
async function startTutorial(opts) {
  opts = opts || {};
  const steps = opts.full ? tourSteps().concat(appsTourSteps()) : tourSteps();
  const baseLen = tourSteps().length;
  let offeredMore = opts.full;
  await runTour(steps, {
    screens: TOUR_SCREENS,
    /** At the end of the base tour, offer the Apps tour. */
    beforeNext: async (i) => {
      if (offeredMore || i !== baseLen - 1) return null;
      offeredMore = true;
      const more = await confirmDialog({
        title: 'Want the full tour?',
        body:
          'That covers live diagnostics. ' +
          APP_NAME +
          " also ports BMW's " +
          'own reference tools -- fault plans, wiring diagrams, the parts ' +
          'catalogue and more. Take a quick guided tour of them, or head ' +
          'off on your own.',
        confirmLabel: 'Show me more',
        cancelLabel: "I'll explore on my own",
      });
      return more ? appsTourSteps() : false;
    },
    // the base tour's last step reads "Next" while the apps offer is pending
    isFinish: (i, n) => i === n - 1 && (offeredMore || i !== baseLen - 1),
    // end on the Apps hub or the vehicle screen
    onEnd: (screen) => {
      if (screen === 'apps') return;
      if (screen !== 'home') {
        try {
          showChassis();
        } catch {}
      }
    },
  });
}

/**
 * The selector's element if it is visible, else null.
 * @param {string} sel
 * @returns {Element|null}
 */
function tourVisible(sel) {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? el : null;
}

/**
 * Wait up to `ms` for a selector to become visible.
 * @param {string} sel
 * @param {number} ms
 * @returns {Promise<Element|null>}
 */
function tourWaitFor(sel, ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const look = () => {
      const el = tourVisible(sel);
      if (el || Date.now() - t0 > ms) resolve(el);
      else setTimeout(look, 60);
    };
    look();
  });
}

/**
 * Run a spotlight tour over the live UI.
 * @param {TourStep[]} initial
 * @param {object} opts
 * @param {Record<string, () => Promise<void>|void>} opts.screens - how each screen is reached
 * @param {(i: number) => Promise<TourStep[]|false|null>} [opts.beforeNext] - steps to
 *   append, false to end, null to advance
 * @param {(i: number, n: number) => boolean} [opts.isFinish] - whether step i is the last
 * @param {(screen: string|null) => void} [opts.onEnd]
 * @returns {Promise<void>}
 */
async function runTour(initial, opts) {
  if (document.querySelector('.tour-overlay')) return;
  let steps = initial.slice();
  const screens = opts.screens;
  let currentScreen = null;
  let navigating = false;

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay tour-overlay show';
  overlay.innerHTML = `
    <div class="tour-ring" aria-hidden="true"></div>
    <div class="tour-tip" role="dialog" aria-modal="true">
      <div class="tour-title"></div>
      <div class="tour-body"></div>
      <div class="tour-foot">
        <div class="tour-dots"></div>
        <div class="tour-btns">
          <button class="btn tour-skip">Skip</button>
          <button class="btn tour-back">Back</button>
          <button class="btn primary tour-next">Next</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const ring = overlay.querySelector('.tour-ring');
  const tip = overlay.querySelector('.tour-tip');
  const dots = overlay.querySelector('.tour-dots');
  const backBtn = overlay.querySelector('.tour-back');
  const nextBtn = overlay.querySelector('.tour-next');
  let i = 0;

  /** Redraw the progress dots. */
  function renderDots() {
    if (dots.children.length !== steps.length) {
      dots.innerHTML = steps
        .map((_, n) => `<span class="tour-dot" data-n="${n}"></span>`)
        .join('');
    }
    dots
      .querySelectorAll('.tour-dot')
      .forEach((d, n) => d.classList.toggle('active', n === i));
  }

  /**
   * Show step n, skipping steps with no target in direction `dir`.
   * @param {number} n
   * @param {number} [dir]
   */
  async function show(n, dir = 1) {
    if (navigating) return;
    while (n >= 0 && n < steps.length) {
      const step = steps[n];
      if (step.screen && step.screen !== currentScreen) {
        navigating = true;
        try {
          await screens[step.screen]();
          currentScreen = step.screen;
          await tourWaitFor(step.sel, 1500);
        } catch {
          /* screen unavailable: skip */
        }
        navigating = false;
      }
      if (tourVisible(step.sel)) {
        i = n;
        place();
        return;
      }
      n += dir;
    }
    end();
  }

  /** Place the ring and tip for the current step. */
  function place() {
    const step = steps[i];
    const el = tourVisible(step.sel);
    if (!el) {
      show(i + 1, 1);
      return;
    }
    const pad = TOUR_RING_PAD;
    const r = el.getBoundingClientRect();
    ring.style.left = `${r.left - pad}px`;
    ring.style.top = `${r.top - pad}px`;
    ring.style.width = `${r.width + pad * 2}px`;
    ring.style.height = `${r.height + pad * 2}px`;

    overlay.querySelector('.tour-title').textContent = step.title;
    overlay.querySelector('.tour-body').textContent = step.body;
    renderDots();
    backBtn.style.visibility = i === 0 ? 'hidden' : 'visible';
    const atFinish = opts.isFinish
      ? opts.isFinish(i, steps.length)
      : i === steps.length - 1;
    nextBtn.textContent = atFinish ? 'Done' : 'Next';

    // tip below the target if it fits, else above
    const margin = TOUR_VIEWPORT_MARGIN;
    tip.style.visibility = 'hidden';
    requestAnimationFrame(() => {
      const t = tip.getBoundingClientRect();
      let top = r.bottom + pad * 2;
      if (top + t.height > innerHeight - margin)
        top = r.top - t.height - pad * 2;
      top = Math.max(margin, Math.min(top, innerHeight - t.height - margin));
      let left = r.left + r.width / 2 - t.width / 2;
      left = Math.max(margin, Math.min(left, innerWidth - t.width - margin));
      tip.style.top = `${top}px`;
      tip.style.left = `${left}px`;
      tip.style.visibility = 'visible';
    });
  }

  /** Close the tour. */
  function end() {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    overlay.classList.remove('show');
    setTimeout(() => overlay.remove(), TOUR_FADE_MS);
    if (opts.onEnd) opts.onEnd(currentScreen);
  }

  /** Go to the next step. */
  async function next() {
    if (opts.beforeNext) {
      overlay.classList.remove('show');
      // let a dialog own Enter and Esc
      window.removeEventListener('keydown', onKey, true);
      const more = await opts.beforeNext(i);
      if (more === false) {
        end();
        return;
      }
      window.addEventListener('keydown', onKey, true);
      overlay.classList.add('show');
      if (more && more.length) {
        const at = steps.length;
        steps = steps.concat(more);
        show(at, 1);
        return;
      }
    }
    if (i >= steps.length - 1) end();
    else show(i + 1, 1);
  }
  const back = () => {
    if (i > 0) show(i - 1, -1);
  };
  const onResize = () => place();

  /**
   * Handle Esc, Enter and arrows.
   * @param {KeyboardEvent} e
   */
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      end();
    } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      next();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      back();
    }
  }

  overlay.querySelector('.tour-skip').onclick = end;
  backBtn.onclick = back;
  nextBtn.onclick = next;
  overlay.onclick = (e) => {
    if (e.target === overlay) end();
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  await show(0, 1);
}
