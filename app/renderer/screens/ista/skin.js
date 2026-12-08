/**
 * @file ISTA-style window chrome: toolbar, header, tab strips, status line
 * and bottom button bar.
 *
 * Icons are inline SVG, never emoji (fonts may lack them).
 */

/* exported istaSkinOn istaPaintReal istaRealBottom istaRealStatus
   istaRealIcon istaRealProgress istaAscii istaSeries istaGearbox
   istaMarket */

const ISTA_BOTTOM_ID = 'ista-bottom';

const ISTA_STATUS_ID = 'ista-status';

/**
 * Whether the ISTA layout is on: everywhere but phone-width screens.
 * @returns {boolean}
 */
function istaSkinOn() {
  return typeof isMobileViewport === 'function' ? !isMobileViewport() : true;
}

/**
 * One icon on a 16x16 grid, stroked in currentColor.
 * @param {string} name
 * @returns {string} an <svg> element, or '' for an unknown name
 */
function istaRealIcon(name) {
  const paths = {
    home: '<path d="M2 8 L8 2.5 L14 8"/><path d="M4 8 V14 H12 V8"/>',
    print:
      '<path d="M4.5 6 V2.5 H11.5 V6"/><path d="M2.5 6 H13.5 V11 H2.5 Z"/>' +
      '<path d="M4.5 9.5 H11.5 V14 H4.5 Z"/>',
    wrench:
      '<path d="M10.6 2.2 a3.4 3.4 0 1 0 3.2 3.2 l-2.3 2.3 -1.6 -0.3 ' +
      '-0.3 -1.6 Z"/><path d="M9.1 7.4 L3 13.5"/>',
    gear:
      '<path d="M12.4 8 a4.4 4.4 0 1 0 -8.8 0 a4.4 4.4 0 1 0 8.8 0 Z"/>' +
      '<path d="M9.9 8 a1.9 1.9 0 1 0 -3.8 0 a1.9 1.9 0 1 0 3.8 0 Z"/>' +
      '<path d="M12.4 8.0 L14.3 8.0"/>' +
      '<path d="M11.1 11.1 L12.5 12.5"/>' +
      '<path d="M8.0 12.4 L8.0 14.3"/>' +
      '<path d="M4.9 11.1 L3.5 12.5"/>' +
      '<path d="M3.6 8.0 L1.7 8.0"/>' +
      '<path d="M4.9 4.9 L3.5 3.5"/>' +
      '<path d="M8.0 3.6 L8.0 1.7"/>' +
      '<path d="M11.1 4.9 L12.5 3.5"/>',
    help:
      '<path d="M5.6 5.4 a2.6 2.6 0 1 1 2.9 2.7 V10"/>' +
      '<path d="M8.4 12.4 h0.01"/>',
    close: '<path d="M3.5 3.5 L12.5 12.5"/><path d="M12.5 3.5 L3.5 12.5"/>',
    list:
      '<path d="M3 4.5 h1"/><path d="M6 4.5 h7"/><path d="M3 8 h1"/>' +
      '<path d="M6 8 h7"/><path d="M3 11.5 h1"/><path d="M6 11.5 h7"/>',
    star:
      '<path d="M8 1.8 L9.9 6 L14.3 6.4 L11 9.3 L12 13.6 L8 11.3 ' +
      'L4 13.6 L5 9.3 L1.7 6.4 L6.1 6 Z"/>',
    warn: '<path d="M8 1.6 L15 14 H1 Z"/>',
  };
  const d = paths[name];
  if (!d) return '';
  return `<svg viewBox="0 0 16 16" aria-hidden="true">${d}</svg>`;
}

/**
 * A left or right nav triangle.
 * @param {boolean} back - left-pointing
 * @returns {string} an <svg> element
 */
function istaRealArrow(back) {
  const d = back ? 'M14 1 L14 13 L2 7 Z' : 'M2 1 L2 13 L14 7 Z';
  return `<svg viewBox="0 0 16 14" aria-hidden="true"><path d="${d}"/></svg>`;
}

/**
 * The toolbar clock text.
 * @param {Date} [now]
 * @returns {string} e.g. "27/01/2021 17:02:32"
 */
function istaRealClock(now) {
  const d = now || new Date();
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  );
}

/**
 * The header line's slash-separated vehicle description; unknown parts are "-".
 * @param {object|null} car - the picked GarageCar
 * @param {object|null} etk - viEtkDecode result
 * @returns {string} '' when nothing is known
 */
function istaRealVehicleLine(car, etk) {
  if (!car && !etk) return '';
  const e = etk || {};
  const c = car || {};
  const dash = (v) => (v == null || v === '' ? '-' : String(v));
  const prod = String(e.prod || c.prod || '');
  const year = prod.length >= 4 ? prod.slice(0, 4) : '';
  const month = prod.length >= 6 ? prod.slice(4, 6) : '';
  const body = istaAscii(
    typeof bodyLabel === 'function' ? bodyLabel(e.body || c.body) : e.body
  );
  const series = istaSeries(e.model || c.model || '');
  const chassis = String(e.chassis || c.chassis || '').toUpperCase();
  const gear = istaGearbox(e, c);
  const steer = e.steer === 'R' ? 'RL' : e.steer === 'L' ? 'LL' : '';
  return [
    dash(series),
    dash(chassis),
    dash(body),
    '-',
    dash(e.motor || c.motor),
    dash(gear),
    dash(istaMarket(e, c)),
    dash(steer),
    dash(year),
    dash(month),
  ].join('/');
}

/**
 * Strip accents from a label.
 * @param {string} v
 * @returns {string}
 */
function istaAscii(v) {
  return String(v == null ? '' : v)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * A model name's series ("330Ci" -> "3'"); names without a leading digit pass.
 * @param {string} model
 * @returns {string}
 */
function istaSeries(model) {
  const m = String(model || '').trim();
  if (!m) return '';
  if (/^\d/.test(m)) return `${m[0]}'`;
  return m;
}

/**
 * The gearbox, from the VIN decode else the saved car.
 * @param {object} etk - the VIN decode
 * @param {object} car - the saved GarageCar
 * @returns {string} MANUAL, AUTO, or ''
 */
function istaGearbox(etk, car) {
  const g = String((etk && etk.gear) || (car && car.gear) || '').toUpperCase();
  if (g.startsWith('A')) return 'AUTO';
  if (g.startsWith('M')) return 'MANUAL';
  return '';
}

/**
 * The market the car was built for (US, ECE ...).
 * @param {object} etk - the VIN decode
 * @param {object} car - the saved GarageCar
 * @returns {string} market code, or ''
 */
function istaMarket(etk, car) {
  return String(
    (etk && (etk.market || etk.land)) || (car && car.market) || ''
  ).toUpperCase();
}

/**
 * A strip's shape class: the last strip gets a cut corner.
 * @param {boolean} last
 * @returns {string}
 */
function istaStripClass(last) {
  return last ? 'irstrip-cut' : 'irstrip-grid';
}

/**
 * One tab button, at any level.
 * @param {object} o
 * @param {string} o.label
 * @param {string} o.cls - irtab or irsub
 * @param {boolean} o.on - active
 * @param {boolean} o.off - greyed
 * @param {object} o.data - data-* attributes
 * @param {string} [o.title] - tooltip
 * @param {string} [o.extra] - markup appended inside
 * @returns {string} HTML
 */
function istaRealTab(o) {
  const data = Object.keys(o.data || {})
    .map((k) => ` data-${k}="${esc(o.data[k])}"`)
    .join('');
  return (
    `<button type="button" class="${o.cls}${o.on ? ' on' : ''}` +
    `${o.off ? ' off' : ''}"${data}` +
    (o.title ? ` title="${esc(o.title)}"` : '') +
    (o.on ? ' aria-current="page"' : '') +
    `>${esc(o.label)}${o.extra || ''}</button>`
  );
}

/**
 * The toolbar row: session squares on the left, clock and icons on the right.
 * @param {object[]} sessions - open cars, as {id, n, label}
 * @param {string} activeId
 * @returns {string} HTML
 */
function istaRealToolbar(sessions, activeId) {
  const sq = (sessions.length ? sessions : [{ id: '', n: 1, label: '' }])
    .slice(0, 3)
    .map(
      (s, i) =>
        `<button type="button" class="irt-sq${
          s.id && s.id === activeId ? ' on' : ''
        }" data-sess="${esc(s.id)}" title="${esc(s.label || 'Session')}">` +
        `${i + 1}</button>`
    )
    .join('');
  const ico = (name, act, title) =>
    `<button type="button" class="irt-ico" data-act="${act}" ` +
    `title="${esc(title)}" aria-label="${esc(title)}">` +
    `${istaRealIcon(name)}</button>`;
  return (
    `<div class="irt">` +
    `<div class="irt-sess">${sq}` +
    `<button type="button" class="irt-ico" data-act="sessions" ` +
    `title="Sessions" aria-label="Sessions">${istaRealIcon('list')}</button>` +
    `</div>` +
    `<div class="irt-spacer"></div>` +
    `<span class="irt-clock" id="ista-clock">${esc(istaRealClock())}</span>` +
    ico('home', 'home', 'Back to the app') +
    ico('print', 'print', 'Print this view') +
    ico('gear', 'settings', 'Settings') +
    ico('help', 'help', 'Documentation') +
    ico('close', 'close', 'Leave the workshop view') +
    `</div>`
  );
}

/**
 * The header line: VIN, vehicle description, and terminal voltages.
 * @param {object|null} car - the picked GarageCar
 * @param {object|null} etk - its VIN decode
 * @param {boolean} tested - a vehicle test finished this session
 * @returns {string} HTML
 */
function istaRealHeader(car, etk, tested) {
  const vin = (car && car.vin) || '';
  // last seven VIN characters
  const tail = vin ? vin.slice(-7) : '';
  const line = istaRealVehicleLine(car, etk);
  return (
    `<div class="irhead">` +
    `<span class="irhead-vin"><span class="irhead-k">VIN</span> ` +
    `<b>${esc(tail)}</b></span>` +
    `<span class="irhead-veh"><span class="irhead-k">Vehicle</span> ` +
    `<b>${esc(line)}</b></span>` +
    (tested ? `<span class="irhead-test">Vehicle test (Finished)</span>` : '') +
    `<span class="irhead-kl">` +
    `<span><span class="irhead-k">KL 15:</span> ` +
    `<b id="ista-kl15-v">--</b></span>` +
    `<span><span class="irhead-k">KL 30:</span> ` +
    `<b id="ista-kl30-v">--</b></span>` +
    `</span></div>`
  );
}

/**
 * Paint the whole ISTA chrome into the container.
 * @param {HTMLElement} el - the chrome container
 * @param {object} ctx
 * @param {object|null} ctx.car - the picked GarageCar
 * @param {object|null} ctx.etk - its VIN decode
 * @param {boolean} ctx.tested - a vehicle test finished this session
 * @param {string} ctx.tab
 * @param {string|null} ctx.sub
 * @param {string|null} ctx.sub3
 * @param {(kind: string, ids: object) => void} ctx.go - navigate
 * @param {(act: string) => void} ctx.act - toolbar icon pressed
 * @param {(ids: object) => void} ctx.pin - star pressed
 * @returns {void}
 */
function istaPaintReal(el, ctx) {
  const car = ctx.car;
  const sessions = car
    ? [{ id: car.id, n: 1, label: car.label || car.vin || '' }]
    : [];
  // With no vehicle, every tab but Operations is greyed.
  const locked = !car;
  const tabs = ISTA_TABS.map((t) =>
    istaRealTab({
      label: t.label,
      cls: 'irtab',
      on: t.id === ctx.tab,
      off: locked && !t.entry,
      title: locked && !t.entry ? 'Start an operation first' : '',
      data: { tab: t.id },
    })
  ).join('');

  const subs = istaSubsOf(ctx.tab);
  const subs3 = ctx.sub ? istaSubs3Of(ctx.tab, ctx.sub) : [];
  const lvl2Last = !subs3.length;

  const strip2 = subs.length
    ? `<div class="irstrip ${istaStripClass(lvl2Last)}">` +
      subs
        .map((s) => {
          const owner = s._tab || ctx.tab;
          const on = s.id === ctx.sub && owner === ctx.tab;
          const off = !!s.why;
          return istaRealTab({
            label: s.label,
            cls: 'irsub',
            on,
            off,
            title: s.why || '',
            data: { sub: s.id, owner },
            extra: '',
          });
        })
        .join('') +
      `</div>`
    : '';

  const strip3 = subs3.length
    ? `<div class="irstrip irstrip-3 irstrip-cut">` +
      subs3
        .map((s) =>
          istaRealTab({
            label: s.label,
            cls: 'irsub',
            on: s.id === ctx.sub3,
            off: !!s.why,
            title: s.why || '',
            data: { sub3: s.id },
            extra: '',
          })
        )
        .join('') +
      `</div>`
    : '';

  el.innerHTML =
    istaRealToolbar(sessions, car ? car.id : '') +
    `<div class="irtitle">BMWeb workshop</div>` +
    istaRealHeader(car, ctx.etk, ctx.tested) +
    `<div class="irtabs" role="tablist">${tabs}</div>` +
    strip2 +
    strip3;

  el.querySelectorAll('.irtab[data-tab]').forEach((b) => {
    if (b.classList.contains('off')) {
      b.disabled = true;
      return;
    }
    b.onclick = () => ctx.go('tab', { tab: b.dataset.tab });
  });
  el.querySelectorAll('.irsub[data-sub]').forEach((b) => {
    b.onclick = (e) => {
      if (e.target.closest('.irsub-star'))
        return ctx.pin({ tab: b.dataset.owner, sub: b.dataset.sub });
      ctx.go('sub', { tab: b.dataset.owner, sub: b.dataset.sub });
    };
  });
  el.querySelectorAll('.irsub[data-sub3]').forEach((b) => {
    b.onclick = (e) => {
      if (e.target.closest('.irsub-star'))
        return ctx.pin({ tab: ctx.tab, sub: ctx.sub, sub3: b.dataset.sub3 });
      ctx.go('sub3', { sub3: b.dataset.sub3 });
    };
  });
  el.querySelectorAll('.irt-ico[data-act]').forEach((b) => {
    b.onclick = () => ctx.act(b.dataset.act);
  });
  el.querySelectorAll('.irt-sq[data-sess]').forEach((b) => {
    b.onclick = () => ctx.act('sessions');
  });

  // Measure the chrome so the content starts below it.
  if (typeof requestAnimationFrame === 'function')
    requestAnimationFrame(() => istaRealMeasure(el));
  else istaRealMeasure(el);
}

/**
 * Publish the chrome's height as CSS variables.
 * @param {HTMLElement} el - the chrome container
 * @returns {void}
 */
function istaRealMeasure(el) {
  if (!el || !el.isConnected || typeof document === 'undefined') return;
  const h = el.getBoundingClientRect().height;
  if (h > 0) document.body.style.setProperty('--ista-h', `${Math.round(h)}px`);
  // Opened documents draw from the tab bar down.
  const tabs = el.querySelector('.irtabs');
  if (tabs) {
    const top = tabs.getBoundingClientRect().top;
    if (top > 0)
      document.body.style.setProperty('--ista-doc-top', `${Math.round(top)}px`);
  }
}

/**
 * A floating bar's element, created next to #view on first use.
 * @param {string} id
 * @param {string} cls
 * @returns {HTMLElement|null}
 */
function istaRealBarEnsure(id, cls) {
  if (typeof document === 'undefined') return null;
  let el = document.getElementById(id);
  if (el) return el;
  const host = document.getElementById('view');
  if (!host || !host.parentNode) return null;
  el = document.createElement('div');
  el.id = id;
  el.className = cls;
  host.parentNode.insertBefore(el, host.nextSibling);
  return el;
}

/**
 * Draw the status line under the content.
 * @param {object|null} o - null clears it
 * @param {Array<{k: string, v: string}>} [o.items] - left-hand pairs
 * @param {Array<{cls: string, label: string}>} [o.legend]
 * @returns {void}
 */
function istaRealStatus(o) {
  const el = istaRealBarEnsure(ISTA_STATUS_ID, 'irstatus');
  if (!el) return;
  if (!o) {
    el.innerHTML = '';
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const items = (o.items || [])
    .map((i) => `<span>${esc(i.k)} <b>${esc(i.v)}</b></span>`)
    .join('');
  const legend = (o.legend || []).length
    ? `<span class="irlegend">` +
      o.legend
        .map((l) => `<span><i class="${esc(l.cls)}"></i>${esc(l.label)}</span>`)
        .join('') +
      `</span>`
    : '';
  el.innerHTML = items + `<span class="irstatus-spacer"></span>` + legend;
}

/**
 * Draw the bottom button bar; `nav` or `spacer` pushes what follows right.
 * @param {Array<object>|null} buttons - {label, fn, off, nav, spacer};
 *   null clears the bar
 * @returns {void}
 */
function istaRealBottom(buttons) {
  const el = istaRealBarEnsure(ISTA_BOTTOM_ID, 'irbottom');
  if (!el) return;
  if (!buttons) {
    el.innerHTML = '';
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const fns = [];
  const html = buttons
    .map((b) => {
      if (b.spacer) return `<span class="irbottom-spacer"></span>`;
      if (b.nav) {
        // spacers on both sides centre the pair
        const one = (back, i) => {
          fns.push(back ? b.back : b.fwd);
          return (
            `<button type="button" class="irnav" data-i="${fns.length - 1}"` +
            `${(back ? b.back : b.fwd) ? '' : ' disabled'} ` +
            `aria-label="${back ? 'Back' : 'Forward'}">` +
            `${istaRealArrow(back)}</button>`
          );
        };
        return (
          `<span class="irbottom-spacer"></span>` +
          one(true) +
          one(false) +
          `<span class="irbottom-spacer"></span>`
        );
      }
      fns.push(b.fn);
      return (
        `<button type="button" class="irbtn${b.on ? ' on' : ''}" ` +
        `data-i="${fns.length - 1}"` +
        (b.on ? ' aria-pressed="true"' : '') +
        `${b.off ? ' disabled' : ''}` +
        (b.title ? ` title="${esc(b.title)}"` : '') +
        `>${esc(b.label)}</button>`
      );
    })
    .join('');
  el.innerHTML = html;
  el.querySelectorAll('[data-i]').forEach((b) => {
    const fn = fns[Number(b.dataset.i)];
    if (fn) b.onclick = () => fn();
    else b.disabled = true;
  });
}

/**
 * The "Ongoing background process" dialog for a read in progress.
 * @param {string} [note] - line under the title
 * @returns {{close: () => void}}
 */
function istaRealProgress(note) {
  if (typeof openModal !== 'function') return { close: () => {} };
  const { close } = openModal(
    `<div class="modal irprog" role="dialog" aria-modal="true">` +
      `<div class="modal-title">Ongoing background process</div>` +
      `<div class="irprog-body">${esc(note || 'It will take a moment...')}` +
      `<div class="irprog-bar"><div class="irprog-fill"></div></div>` +
      `</div></div>`
  );
  return { close };
}

if (typeof window !== 'undefined') {
  window.istaSkinOn = istaSkinOn;
  window.istaRealProgress = istaRealProgress;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ISTA_BOTTOM_ID,
    ISTA_STATUS_ID,
    istaSkinOn,
    istaRealIcon,
    istaRealArrow,
    istaRealClock,
    istaRealVehicleLine,
    istaAscii,
    istaSeries,
    istaGearbox,
    istaMarket,
    istaStripClass,
    istaRealTab,
    istaRealToolbar,
    istaRealHeader,
    istaPaintReal,
    istaRealMeasure,
    istaRealStatus,
    istaRealBottom,
    istaRealProgress,
  };
}
