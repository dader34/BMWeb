/* exported istaAblWindow istaAblStepHtml istaAblDocPanes ISTA_ABL_STATE
   ISTA_ABL_DESIG_LABEL */
/* global esc AblEngine AblHalt istaBottomBar */

// The test module window: a Procedure pane with one step at a time and
// document tabs beside it. core/abl/engine.js drives it.
// Back only re-shows earlier steps; the car's state cannot be rewound.

/** How long a live frame stays up before the module reads again, in ms. */
const ISTA_ABL_LIVE_MS = 300;

/** Jobs a closed module may still send to end what it was driving. */
const ISTA_ABL_AFTER_CLOSE = 20;

/** States a test plan row can show. */
const ISTA_ABL_STATE = {
  none: { cls: 'irst-none', label: 'not called' },
  performed: { cls: 'irst-ok', label: 'performed' },
  canceled: { cls: 'irst-cancel', label: 'canceled' },
  suspected: { cls: 'irst-susp', label: 'suspected' },
};

/**
 * HTML for one step in the Procedure pane.
 * @param {object|null} shown - what the engine is asking for
 * @param {object} [state] - {value, busy}
 * @returns {string} HTML for the Procedure pane's body
 */
function istaAblStepHtml(shown, state) {
  const st = state || {};
  if (st.busy)
    return (
      `<div class="irabl-busy">` +
      `<div class="irabl-busy-h">Ongoing background process</div>` +
      `<div class="irabl-busy-b">It will take a moment...</div>` +
      `<div class="irabl-busy-bar"><i></i></div></div>`
    );
  if (!shown) return '';
  const para = (t) =>
    String(t || '')
      .split('\n')
      .map((line) =>
        line.trim()
          ? `<div class="irabl-l">${esc(line)}</div>`
          : `<div class="irabl-gap"></div>`
      )
      .join('');

  if (shown.kind === 'message' || shown.kind === 'end')
    return (
      `<div class="irabl-text">${para(shown.text)}` +
      (shown.value ? `<div class="irabl-val">${esc(shown.value)}</div>` : '') +
      `</div>`
    );

  if (shown.kind === 'selection') {
    const rows = (shown.choices || [])
      .map(
        (c, i) =>
          `<div class="irabl-pick" data-pick="${i + 1}">` +
          `<span class="irabl-num">${esc(c.label || String(i + 1))}</span>` +
          `<span class="irabl-pick-t">${esc(c.text)}</span></div>`
      )
      .join('');
    return (
      `<div class="irabl-text">${para(shown.prior)}</div>` +
      `<div class="irabl-picks">${rows}</div>` +
      (shown.past ? `<div class="irabl-text">${para(shown.past)}</div>` : '')
    );
  }

  if (shown.kind === 'question')
    return (
      `<div class="irabl-text">${para(shown.text)}</div>` +
      `<div class="irabl-picks">` +
      `<div class="irabl-pick" data-pick="1">` +
      `<span class="irabl-num">1</span>` +
      `<span class="irabl-pick-t">Yes</span></div>` +
      `<div class="irabl-pick" data-pick="2">` +
      `<span class="irabl-num">2</span>` +
      `<span class="irabl-pick-t">No</span></div></div>`
    );

  if (shown.kind === 'input') {
    const val = st.value == null ? '' : String(st.value);
    return (
      `<div class="irabl-text">${para(shown.text)}</div>` +
      `<div class="irabl-entry">` +
      `<input type="text" class="irabl-in" value="${esc(val)}" ` +
      (shown.max > 0 ? `maxlength="${Number(shown.max)}" ` : '') +
      `aria-label="entry"></div>`
    );
  }

  if (shown.kind === 'value') {
    // A blank line then "Note" starts the Notice text.
    const q = String(shown.question || '');
    const cut = q.search(/\n\s*\n\s*(?:Note|Notice)\b/i);
    const ask = cut >= 0 ? q.slice(0, cut) : q;
    const note = cut >= 0 ? q.slice(cut).replace(/^\s*\n\s*\n/, '') : '';
    const val = st.value == null ? '' : String(st.value);
    return (
      `<div class="irabl-text">${para(shown.instruction)}</div>` +
      `<div class="irabl-entry">` +
      `<input type="text" class="irabl-in" value="${esc(val)}" ` +
      `inputmode="decimal" aria-label="measured value">` +
      `<span class="irabl-unit">${esc(shown.unit || '')}</span></div>` +
      `<div class="irabl-text">${para(ask)}</div>` +
      (note
        ? `<div class="irabl-note"><div class="irabl-note-h">Notice!</div>` +
          `<div class="irabl-note-b">${esc(
            note.replace(/^\s*(?:Note|Notice)\s*:?\s*/i, '')
          )}</div></div>`
        : '') +
      `<div class="irabl-picks">` +
      `<div class="irabl-pick" data-pick="1">` +
      `<span class="irabl-num">1</span>` +
      `<span class="irabl-pick-t">Yes</span></div>` +
      `<div class="irabl-pick" data-pick="2">` +
      `<span class="irabl-num">2</span>` +
      `<span class="irabl-pick-t">No</span></div></div>`
    );
  }

  if (shown.kind === 'halt')
    return `<div class="irabl-text"><div class="irabl-l">${esc(
      shown.text
    )}</div></div>`;
  return '';
}

/** Tab names for component document kinds. */
const ISTA_ABL_DESIG_LABEL = {
  location: 'Installation Location',
  connector: 'Connector View',
  pinout: 'Pin Assignment',
};

/**
 * The two document tabs: wiring diagram and functional description.
 * @param {object[]} documents - what the engine collected
 * @returns {Array<{label: string, doc: object|null}>} the two tabs
 */
function istaAblDocPanes(documents) {
  const docs = documents || [];
  const pick = (re) => docs.find((d) => re.test(String(d.info || ''))) || null;
  return [
    { label: 'Wiring Diagram', doc: pick(/Schaltplan|Wiring/i) },
    {
      label: 'Functional Description',
      doc: pick(/Funktionsbeschreibung|Functional/i),
    },
  ];
}

/**
 * Open a test module in its own page.
 * @param {HTMLElement} host - where to draw
 * @param {object} ctx - {graph, runner, docs, onDone, onClose}
 * @returns {object} {engine, close}
 */
function istaAblWindow(host, ctx) {
  const graph = (ctx && ctx.graph) || {};
  /** @type {object|null} the current request */
  let shown = null;
  /** @type {Function|null} */
  let answer = null;
  /** @type {Function|null} ends the module at the current step */
  let refuse = null;
  /** @type {string} the kind of step waiting for an answer */
  let asked = '';
  /** @type {boolean} true while a live frame is up */
  let live = false;
  /** @type {boolean} Continue was pressed between two live frames */
  let leave = false;
  /** @type {boolean} the next live frame waits for Continue */
  let hold = false;
  /** @type {boolean} true while the module may be driving a component */
  let driving = false;
  /** @type {number} jobs sent since the window closed */
  let afterClose = 0;
  /** @type {boolean} true while a job is on the bus */
  let busy = false;
  /** @type {object[]} steps drawn, for Back */
  const history = [];
  /** @type {number} open document tab */
  let tab = 0;
  /** @type {string} typed entry */
  let typed = '';
  /** @type {number|null} clicked choice */
  let picked = null;
  /** @type {boolean} */
  let closed = false;
  /**
   * The component a designator click opened.
   * @type {{key: string, docs: object[], pick: number}|null}
   */
  let split = null;
  /** @type {object|null} the diagram's camera */
  let lens = null;
  /** @type {string} */
  let verdict = '';

  /** @returns {boolean} the window was closed or left */
  const gone = () => closed || !host.isConnected;

  const engine = new AblEngine(graph, {
    job: async (spec) => {
      // A closed module may only go on to end what it is driving.
      if (gone() && (!driving || ++afterClose > ISTA_ABL_AFTER_CLOSE))
        throw new AblHalt('the test module was closed');
      const ends = /^DIAGNOSE_ENDE$/i.test(String(spec.job || ''));
      const write =
        !ends && typeof isWriteJob === 'function' && isWriteJob(spec.job);
      const before = driving;
      // Never repeat a command unasked: the next live frame waits.
      if (write) driving = hold = true;
      // A live frame stays up while its next values are read.
      busy = !live;
      if (busy) paint();
      try {
        const r =
          ctx.runner && typeof ctx.runner.job === 'function'
            ? await ctx.runner.job(spec)
            : null;
        if (write && r && r.refused) driving = before;
        if (ends) driving = false;
        // A closed module ends when one of its commands is declined.
        if (gone() && r && r.refused)
          throw new AblHalt('the test module was closed');
        return r;
      } finally {
        if (busy) {
          busy = false;
          paint();
        }
      }
    },
    module: ctx.runner && ctx.runner.module,
    native: (ctx.runner && ctx.runner.native) || {},
    sleep: ctx.runner && ctx.runner.sleep,
    vehicleText: ctx.runner && ctx.runner.vehicleText,
    ui: {
      message: (m) => ask(m),
      input: (i) => ask(i),
      selection: (s) => ask(s),
      question: (q) => ask(q),
      value: (v) => ask(v),
      hide: async () => {
        shown = null;
        live = leave = false;
        paint();
      },
    },
  });

  /**
   * Draw a step and wait for the technician.
   * @param {object} what - the engine's request
   * @returns {Promise<*>} whatever the step's dialog returns
   */
  function ask(what) {
    return new Promise((resolve, reject) => {
      if (gone()) {
        // Never answer a question for the technician.
        if (what.kind === 'message') resolve({ quit: true });
        else reject(new AblHalt('the test module was closed'));
        return;
      }
      asked = what.kind;
      if (what.live && !hold) {
        askLive(what, resolve);
        return;
      }
      live = leave = hold = false;
      refuse = reject;
      shown = what;
      picked = null;
      typed = '';
      history.push(what);
      answer = resolve;
      paint();
      // A message needing no acknowledgement moves on after its timeout.
      if (what.kind === 'message' && !what.wait && what.timeout > 0) {
        const mine = resolve;
        setTimeout(() => {
          if (answer !== mine || closed) return;
          answer = null;
          mine({ quit: false });
        }, what.timeout);
      }
    });
  }

  /**
   * Show a live frame, then let the module read again until Continue.
   * @param {object} what - the engine's request
   * @param {Function} resolve
   * @returns {void}
   */
  function askLive(what, resolve) {
    if (leave) {
      live = leave = false;
      resolve({ quit: true });
      return;
    }
    const again = live;
    live = true;
    if (again) history[history.length - 1] = what;
    else history.push(what);
    if (again && shown && shown._replay) shown._next = what;
    else {
      shown = what;
      if (again) paintLive();
      else paint();
    }
    answer = resolve;
    setTimeout(() => {
      if (answer !== resolve) return;
      answer = null;
      resolve({ quit: false });
    }, ISTA_ABL_LIVE_MS);
  }

  /**
   * Answer the current step with whatever its kind returns.
   * @returns {void}
   */
  function advance() {
    if (live && !answer) leave = true;
    if (!shown || !answer) return;
    const done = answer;
    answer = null;
    if (shown.kind === 'selection') {
      if (picked == null) {
        answer = done;
        return;
      }
      done(picked);
      return;
    }
    if (shown.kind === 'question') {
      if (picked == null) {
        answer = done;
        return;
      }
      done({ yes: picked === 1 });
      return;
    }
    if (shown.kind === 'input') {
      done({ text: typed });
      return;
    }
    if (shown.kind === 'value') {
      if (picked == null) {
        answer = done;
        return;
      }
      done({
        value: typed === '' ? null : Number(typed.replace(',', '.')),
        reached: picked === 1,
      });
      return;
    }
    done({ quit: true });
  }

  /**
   * Re-show the previous step, read-only.
   * @returns {void}
   */
  function back() {
    if (history.length < 2) return;
    const here = history[history.length - 1];
    const prev = history[history.length - 2];
    shown = Object.assign({}, prev, { _replay: true, _next: here });
    paint();
  }

  /** @returns {void} leave the replay and show the waiting step again */
  function forward() {
    if (!shown || !shown._replay) return;
    shown = shown._next;
    paint();
  }

  /**
   * Redraw only the step, so the documents keep their place.
   * @returns {void}
   */
  function paintLive() {
    if (split) return;
    const body = host.querySelector('.irabl-proc-b');
    if (!body) return;
    body.innerHTML = istaAblStepHtml(shown, {});
    bar();
  }

  /** @returns {void} */
  function paint() {
    if (closed || !host.isConnected) return;
    if (split) {
      paintDoc();
      return;
    }
    const panes = istaAblDocPanes(engine.documents);
    const tabs = panes
      .map(
        (p, i) =>
          `<div class="irabl-tab${i === tab ? ' on' : ''}" data-tab="${i}">` +
          `${esc(p.label)}</div>`
      )
      .join('');
    const title =
      `${engine.identifier}` +
      (engine.title ? ` - ${engine.title}` : '') +
      (engine.version ? ` - ${engine.version}` : '');
    host.innerHTML =
      `<div class="irablwin">` +
      `<div class="irablwin-title">${esc(title)}` +
      `<span class="irablwin-x" role="button" tabindex="0" ` +
      `aria-label="Close">✕</span></div>` +
      `<div class="irablwin-body">` +
      `<div class="irabl-pane irabl-proc">` +
      `<div class="irabl-tabrow"><div class="irabl-tab on">Procedure</div>` +
      `</div><div class="irabl-proc-b"></div></div>` +
      `<div class="irabl-pane irabl-docs">` +
      `<div class="irabl-tabrow">${tabs}</div>` +
      `<div class="irabl-docs-b"></div></div>` +
      `</div></div>`;

    const body = host.querySelector('.irabl-proc-b');
    body.innerHTML = istaAblStepHtml(
      shown && shown._replay ? shown._next && shown : shown,
      { busy, value: typed }
    );
    const replay = !!(shown && shown._replay);
    if (replay) body.classList.add('irabl-replay');
    else body.classList.remove('irabl-replay');

    body.querySelectorAll('.irabl-pick').forEach((el) => {
      if (!replay && picked === Number(el.dataset.pick)) el.classList.add('on');
      el.onclick = () => {
        if (replay) return;
        picked = Number(el.dataset.pick);
        body.querySelectorAll('.irabl-pick').forEach((x) => {
          x.classList.remove('on');
        });
        el.classList.add('on');
        bar();
      };
    });
    const input = body.querySelector('.irabl-in');
    if (input) {
      input.oninput = () => {
        typed = input.value;
        bar();
      };
      if (!replay && !busy) input.focus();
    }

    host.querySelector('.irablwin-x').onclick = () => closeWin();
    host.querySelectorAll('.irabl-tab[data-tab]').forEach((el) => {
      el.onclick = () => {
        tab = Number(el.dataset.tab);
        paint();
      };
    });
    drawDoc(panes[tab], panes);
    bar();
  }

  /**
   * Fill the right pane with the open tab's document.
   * @param {object|null} pane - {label, doc}
   * @param {object[]} panes - the module's two panes
   * @returns {Promise<void>}
   */
  async function drawDoc(pane, panes) {
    const box = host.querySelector('.irabl-docs-b');
    if (!box) return;
    if (!pane || !pane.doc) {
      box.innerHTML =
        `<div class="irgrey-w">The module does not name a ` +
        `${esc((pane && pane.label) || 'document')} for this component.</div>`;
      return;
    }
    box.innerHTML = `<div class="irgrey-w">Loading...</div>`;
    const html =
      ctx.docs && typeof ctx.docs === 'function'
        ? await ctx.docs(pane.doc, pane.label)
        : null;
    if (!box.isConnected) return;
    box.innerHTML =
      html ||
      `<div class="irgrey-w">No ${esc(pane.label.toLowerCase())} in ` +
        `this vehicle's set matches what the module asked for ` +
        `(${esc(pane.doc.name || pane.doc.info || 'unnamed')}).</div>`;
    camera(box);
    bindDesig(box, panes);
  }

  /**
   * Show a component's documents beside the diagram, replacing the module window.
   * @returns {Promise<void>}
   */
  async function paintDoc() {
    const doc = split.docs[split.pick] || null;
    const label = ISTA_ABL_DESIG_LABEL[doc && doc.type] || 'Document';
    const title = (doc && (doc.title || doc.identifier)) || split.key;
    host.innerHTML =
      `<div class="irablwin">` +
      `<div class="irablwin-title">${esc(title)}` +
      `<span class="irablwin-x" role="button" tabindex="0" ` +
      `aria-label="Close">✕</span></div>` +
      `<div class="irablwin-body">` +
      `<div class="irabl-pane irabl-proc">` +
      `<div class="irabl-tabrow"><div class="irabl-tab on">Wiring Diagram` +
      `</div></div><div class="irabl-docl"></div></div>` +
      `<div class="irabl-pane irabl-docs">` +
      `<div class="irabl-tabrow">` +
      split.docs
        .map((d, i) => {
          const kind = ISTA_ABL_DESIG_LABEL[d.type] || d.type;
          const detail = split.docs.length > 1 && d.detail ? d.detail : '';
          return (
            `<div class="irabl-tab${i === split.pick ? ' on' : ''}" ` +
            `data-doc="${i}"${detail ? ` title="${esc(detail)}"` : ''}>` +
            `${esc(kind)}` +
            (detail ? `<span class="irabl-tabd">${esc(detail)}</span>` : '') +
            `</div>`
          );
        })
        .join('') +
      `</div><div class="irabl-docs-b"></div></div>` +
      `</div></div>`;

    host.querySelector('.irablwin-x').onclick = () => closeDoc();
    host.querySelectorAll('.irabl-tab[data-doc]').forEach((el) => {
      el.onclick = () => {
        split.pick = Number(el.dataset.doc);
        paintDoc();
      };
    });

    const left = host.querySelector('.irabl-docl');
    const right = host.querySelector('.irabl-docs-b');
    left.innerHTML = `<div class="irgrey-w">Loading...</div>`;
    right.innerHTML = `<div class="irgrey-w">Loading...</div>`;
    docBar();

    const panes = istaAblDocPanes(engine.documents);
    const diagram = panes[0];
    const [dhtml, rhtml] = await Promise.all([
      diagram && diagram.doc && ctx.docs
        ? ctx.docs(diagram.doc, diagram.label)
        : null,
      doc && ctx.designatorHtml ? ctx.designatorHtml(doc.id) : null,
    ]);
    if (!host.isConnected || !split) return;
    left.innerHTML =
      dhtml || `<div class="irgrey-w">No wiring diagram is open.</div>`;
    right.innerHTML =
      rhtml ||
      `<div class="irgrey-w">No ${esc(label.toLowerCase())} for ` +
        `${esc(split.key)} in this vehicle's set.</div>`;
    // Zoom buttons drive the diagram.
    lens = camera(left)[0] || null;
    camera(right);
    // Bind first: anchors carry their designator only once bound.
    await bindDesig(left, panes);
    markDesignator(left, split.key);
  }

  /**
   * Light the component the technician clicked.
   * @param {HTMLElement} box - the pane holding the drawing
   * @param {string} key - the designator
   * @returns {void}
   */
  function markDesignator(box, key) {
    box.querySelectorAll('a.irabl-desig').forEach((a) => {
      const raw = (a.dataset && a.dataset.desig) || '';
      if (raw && raw === key) a.classList.add('on');
    });
  }

  /** @returns {void} */
  function closeDoc() {
    split = null;
    paint();
    bar();
  }

  /** @returns {void} */
  function docBar() {
    if (typeof istaBottomBar !== 'function') return;
    istaBottomBar('abl-doc', {
      // k > 1 zooms out.
      'zoom-in': () => lens && lens.by(1 / wiring.WIRING_ZOOM_STEP),
      'zoom-out': () => lens && lens.by(wiring.WIRING_ZOOM_STEP),
      full: () => host.classList.toggle('irabl-full'),
      close: () => closeDoc(),
    });
  }

  /**
   * Give every drawing in the pane pan and zoom.
   * @param {HTMLElement} box - the pane's body
   * @returns {void}
   */
  function camera(box) {
    if (typeof fitAndPan !== 'function') return [];
    const made = [];
    box.querySelectorAll('.irabl-svg').forEach((stage) => {
      const svg = stage.querySelector('svg');
      if (!svg) return;
      const bar =
        (stage.parentElement &&
          stage.parentElement.querySelector('.irabl-doct')) ||
        stage;
      made.push(fitAndPan(svg, stage, bar));
    });
    return made;
  }

  /**
   * Make the diagram's component anchors open their documents.
   * @param {HTMLElement} box - the pane's body
   * @param {object[]} panes - the module's two panes
   * @returns {Promise<number>|null} how many anchors were bound
   */
  function bindDesig(box, panes) {
    if (!ctx.bindDesignators || !ctx.designatorDocs) return null;
    return ctx.bindDesignators(box, async (key) => {
      const docs = await ctx.designatorDocs(key);
      if (!docs || !docs.length || closed) return;
      split = { key, docs, pick: 0 };
      paint();
    });
  }

  /** @returns {void} */
  function bar() {
    if (typeof istaBottomBar !== 'function') return;
    const replay = !!(shown && shown._replay);
    const answerable =
      !busy &&
      !replay &&
      !!shown &&
      (shown.kind === 'message' ||
        shown.kind === 'end' ||
        shown.kind === 'input' ||
        picked != null ||
        (shown.kind === 'value' && picked != null));
    istaBottomBar('abl', {
      back: history.length > 1 && !replay ? () => back() : null,
      full: () => host.classList.toggle('irabl-full'),
      continue: replay ? () => forward() : answerable ? () => advance() : null,
    });
  }

  /** @returns {void} */
  function closeWin() {
    if (closed) return;
    closed = true;
    // Release a waiting step, or the engine's promise never settles.
    if (answer) {
      const done = answer;
      answer = null;
      if (asked !== 'message' && refuse)
        refuse(new AblHalt('the test module was closed'));
      else done({ quit: true, cancelled: true });
    }
    if (typeof ctx.onClose === 'function') ctx.onClose(verdict);
  }

  paint();
  engine.run().then(
    (v) => {
      verdict = v;
      if (closed) return;
      shown = {
        kind: 'end',
        text:
          `End of test module. Continue in testing schedule.\n\n` +
          `Result: ${v}`,
      };
      answer = null;
      paint();
      if (typeof ctx.onDone === 'function') ctx.onDone(v, engine);
    },
    (e) => {
      if (closed) return;
      shown = {
        kind: 'halt',
        text:
          e instanceof AblHalt
            ? e.message
            : `This test module stopped: ${(e && e.message) || String(e)}`,
      };
      answer = null;
      verdict = 'canceled';
      paint();
      if (typeof ctx.onDone === 'function') ctx.onDone('canceled', engine);
    }
  );

  return { engine, close: closeWin };
}

if (typeof window !== 'undefined') {
  window.istaAblWindow = istaAblWindow;
}

if (typeof module !== 'undefined')
  module.exports = {
    istaAblWindow,
    istaAblStepHtml,
    istaAblDocPanes,
    ISTA_ABL_STATE,
  };
