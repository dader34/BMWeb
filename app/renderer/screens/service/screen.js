/**
 * @file Service functions app: a catalogue of workshop tasks, each linked to
 * the INPA key that performs it on the chosen car. It never talks to the car
 * itself; the module view does.
 */

/* exported showService, serviceState */

/** Row stagger step, ms. */
const SERVICE_STAGGER = 14;

/** Chassis and category choice, kept across visits. */
const serviceState = { chassis: '', category: '' };

/**
 * The Garage car's chassis when exactly one is saved.
 * @param {ServiceIndex} index
 * @returns {string} '' when none
 */
function serviceMyCarChassis(index) {
  if (typeof garageCars !== 'function') return '';
  let cars;
  try {
    cars = garageCars();
  } catch (e) {
    // localStorage blocked
    return '';
  }
  if (!Array.isArray(cars)) return '';
  const known = (index && index.chassis) || {};
  const ids = [
    ...new Set(
      cars
        .map((c) => String(c && c.chassis).toUpperCase())
        .filter((c) => known[c])
    ),
  ];
  return ids.length === 1 ? ids[0] : '';
}

/**
 * The chassis picker.
 * @param {ServiceIndex} index
 * @param {(v: string) => void} onPick
 * @returns {HTMLDivElement}
 */
function serviceControls(index, onPick) {
  const el = document.createElement('div');
  el.className = 'lookup-controls service-controls';
  el.innerHTML = `
    <div class="lookup-filters">
      <label class="lookup-filter">
        <span class="lookup-filter-lbl">Vehicle</span>
        <span class="lookup-filter-slot"></span>
      </label>
    </div>`;
  const slot = el.querySelector('.lookup-filter-slot');
  if (typeof lookupDropdown === 'function') {
    const dd = lookupDropdown(
      'Pick a vehicle',
      serviceChassisOptions(index),
      serviceState.chassis,
      onPick
    );
    slot.appendChild(dd.el);
  }
  return el;
}

/**
 * One task row; greyed when the car lacks it.
 * @param {ServiceTask} task
 * @param {ServiceHit[]} hits
 * @param {string} chassis
 * @returns {HTMLDivElement}
 */
function serviceRow(task, hits, chassis) {
  const row = document.createElement('div');
  const has = hits.length > 0;
  row.className = 'service-row' + (has ? '' : ' service-row-absent');
  row.dataset.task = task.id;

  const best = has ? hits[0] : null;
  // Translated caption where available.
  const caption =
    best && typeof irLabel === 'function'
      ? irLabel(best.label) || best.label
      : best
        ? best.label
        : '';

  const before = (task.before || []).map((b) => `<li>${esc(b)}</li>`).join('');

  row.innerHTML = `
    <div class="service-row-head">
      <span class="service-row-name">${esc(task.name)}</span>
      <span class="search-tag ${task.risk === 'write' ? 'search-tag-write' : 'service-tag-read'}">${
        task.risk === 'write' ? 'writes' : 'reads'
      }</span>
    </div>
    <div class="service-row-what">${esc(task.what)}</div>
    ${before ? `<div class="service-row-before"><span class="service-row-lbl">Before you run it</span><ul>${before}</ul></div>` : ''}
    ${
      task.after
        ? `<div class="service-row-after"><span class="service-row-lbl">Afterwards</span> ${esc(task.after)}</div>`
        : ''
    }
    <div class="service-row-where"></div>`;

  const where = row.querySelector('.service-row-where');
  if (!has) {
    where.innerHTML = `<span class="service-row-none">Not in INPA for ${esc(
      typeof dispChassis === 'function' ? dispChassis(chassis) : chassis
    )}: no script this build ships carries a key for it.</span>`;
    return row;
  }

  where.innerHTML = `
    <div class="service-row-hit">
      <span class="service-row-mod">${esc(best.module)}</span>
      <code class="service-row-sgbd">${esc(best.sgbd)}.prg</code>
      <span class="service-row-key">F${esc(String(best.nr > 10 ? best.nr - 10 : best.nr))}${
        best.nr > 10 ? ' (shifted)' : ''
      }</span>
      <span class="service-row-caption">${esc(caption)}</span>
      ${best.job ? `<code class="service-row-job">${esc(best.job)}</code>` : ''}
    </div>`;

  const run = document.createElement('button');
  run.type = 'button';
  run.className = 'btn service-run';
  run.textContent = 'Open on the car';
  run.title = `Open ${best.module} at ${best.menu} and press ${caption}`;
  run.onclick = () => serviceRunHit(best, chassis);
  where.appendChild(run);

  // Other modules that carry this task.
  if (hits.length > 1) {
    const more = document.createElement('div');
    more.className = 'service-row-alts';
    more.innerHTML = `<span class="service-row-lbl">Also on</span>`;
    hits.slice(1).forEach((h) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'service-alt';
      b.textContent = h.module;
      b.title = `${h.sgbd}.prg · ${h.label}`;
      b.onclick = () => serviceRunHit(h, chassis);
      more.appendChild(b);
    });
    where.appendChild(more);
  }
  return row;
}

/**
 * Draw one chassis's task list.
 * @param {HTMLElement} host
 * @param {ServiceIndex} index
 * @param {string} chassis
 * @returns {{available: number, total: number}}
 */
function serviceRenderList(host, index, chassis) {
  host.innerHTML = '';
  const groups = serviceTasksFor(index, chassis).filter(
    (g) => !serviceState.category || g.category === serviceState.category
  );
  let available = 0;
  let total = 0;
  // Category filter chip with a clear button.
  if (serviceState.category) {
    const chip = document.createElement('div');
    chip.className = 'service-filter-chip';
    chip.innerHTML = `Showing <b>${esc(serviceState.category)}</b> only <button type="button" class="btn btn-small service-filter-clear">Show all</button>`;
    chip.querySelector('.service-filter-clear').onclick = () => {
      serviceState.category = '';
      serviceRenderList(host, index, chassis);
    };
    host.appendChild(chip);
  }
  for (const { category, tasks } of groups) {
    const sec = document.createElement('div');
    sec.className = 'service-group';
    const h = document.createElement('div');
    h.className = 'service-group-head';
    const n = tasks.filter((t) => t.hits.length).length;
    h.innerHTML = `<span class="service-group-name">${esc(category)}</span>
      <span class="service-group-count">${n} of ${tasks.length} on this car</span>`;
    sec.appendChild(h);
    const list = document.createElement('div');
    list.className = 'service-list stagger';
    tasks.forEach(({ task, hits }) => {
      total++;
      if (hits.length) available++;
      list.appendChild(serviceRow(task, hits, chassis));
    });
    sec.appendChild(list);
    host.appendChild(sec);
    if (typeof stagger === 'function') stagger(list, SERVICE_STAGGER);
  }
  return { available, total };
}

/**
 * The no-vehicle prompt.
 * @returns {string} HTML
 */
function serviceEmptyHtml() {
  return `
    <div class="empty">
      <div class="empty-big">Pick a vehicle</div>
      <div>Every service function this build can find in INPA's own scripts,
        by what it does rather than which module hides it. Choose a car and
        the list says which ones it carries, where each one lives, and what
        to check before running it.</div>
    </div>`;
}

/**
 * Show the Service functions screen.
 * @param {string|null} [chassis]
 * @param {string|null} [taskId] - task to scroll to
 * @param {string|null} [category] - '' for all
 * @returns {Promise<void>}
 */
async function showService(chassis, taskId, category) {
  if (typeof cancelSweep === 'function') cancelSweep();
  if (typeof chassis === 'string' && chassis)
    serviceState.chassis = chassis.toUpperCase();
  if (category !== undefined) serviceState.category = category || '';
  lastScreen = () => showService(serviceState.chassis);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Service functions' },
  ]);
  const _mine = screenOwner();
  sbLeft.textContent = 'service functions';

  view.innerHTML = head(
    'Reference',
    'Service functions',
    'Calibrations, adaptation resets and service routines, by what they do. ' +
      'Each one opens the INPA script that performs it, right at the key.'
  );

  const backAction = {
    key: 'Escape',
    keyLabel: 'Esc',
    label: 'Back',
    kind: 'back',
    fn: () => showApps(),
  };

  const body = document.createElement('div');
  body.className = 'service-body';
  view.appendChild(body);

  let index = serviceIndexPeek();
  if (!index) {
    body.innerHTML =
      '<div class="empty"><span class="loader"></span>' +
      '<span>Loading the service function list…</span></div>';
    index = await serviceIndexLoad();
    if (!index) {
      body.innerHTML = errorBlock(
        'No service function mapping in this build. Re-run the export ' +
          '(tools/export/service_functions.py) to add one.'
      );
      setActions([backAction]);
      return;
    }
  }

  if (!serviceState.chassis) serviceState.chassis = serviceMyCarChassis(index);

  body.innerHTML = '';
  const list = document.createElement('div');

  /**
   * Draw the selection and mirror it into the URL.
   * @returns {void}
   */
  function render() {
    const cid = serviceState.chassis;
    if (typeof routeSetService === 'function') routeSetService(cid);
    if (!cid) {
      list.innerHTML = serviceEmptyHtml();
      sbRight.textContent = '';
      return;
    }
    const { available, total } = serviceRenderList(list, index, cid);
    sbRight.textContent = `${available} of ${total} on ${
      typeof dispChassis === 'function' ? dispChassis(cid) : cid
    }`;
    if (taskId) {
      const el = list.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
      if (el) {
        el.classList.add('service-row-target');
        el.scrollIntoView({ block: 'center' });
      }
      taskId = null; // first draw only
    }
  }

  body.appendChild(
    serviceControls(index, (v) => {
      serviceState.chassis = v;
      render();
    })
  );
  body.appendChild(list);
  render();

  if (!_mine()) return;
  setActions([
    backAction,
    {
      key: '1',
      label: 'Vehicle',
      fn: () => {
        const dd = body.querySelector('.lkd-val');
        if (dd) dd.click();
      },
    },
  ]);
}

if (typeof window !== 'undefined') {
  window.showService = showService;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    showService,
    serviceState,
    serviceMyCarChassis,
    serviceRenderList,
  };
}
