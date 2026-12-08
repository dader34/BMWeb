/**
 * @file Fault lookup's chassis and module filters, their dropdown, and the
 * INPA-style two-pane module picker.
 */

/* exported lookupDropdown, lookupChassisOptions, lookupModuleOptions, lookupEnsureLabels, lookupOpenInpaModulePicker */

/**
 * One row of a lookup dropdown.
 * @typedef {object} LookupOption
 * @property {string} val - '' = all
 * @property {string} label
 * @property {string} [meta] - secondary text
 * @property {number} [count] - fault count
 */

/**
 * One module in the picker.
 * @typedef {{ label: string, module: string }} LookupPickerModule
 */

/**
 * One section of the picker.
 * @typedef {{ name: string, modules: LookupPickerModule[] }} LookupPickerSection
 */

/**
 * The Lookup screen's dropdown, using the `.lkd` classes.
 * @param {string} placeholder
 * @param {LookupOption[]} options
 * @param {string} current
 * @param {(v: string) => void} onChange
 * @returns {{ el: HTMLElement, value: () => string, set: (v: string) => void, setOptions: (items: LookupOption[], cur?: string) => void, open: () => void, close: () => void }}
 */
function lookupDropdown(placeholder, options, current, onChange) {
  return makeDropdown({
    items: options,
    value: current,
    onChange,
    placeholder,
    classPrefix: 'lkd',
    parts: { cur: 'val', menu: 'pop', opt: 'item' },
    emptyText: 'No matches',
    clampToBar: '#fkeybar',
    flip: true,
    escClose: true,
    closeOn: 'mousedown',
    focusDelay: 10,
    filterItem: (o, q) =>
      o.label.toLowerCase().includes(q) ||
      (o.meta && o.meta.toLowerCase().includes(q)) ||
      String(o.val).toLowerCase().includes(q),
    renderRow: (o) =>
      `<span class="lkd-item-label">${esc(o.label)}</span>` +
      (o.meta ? `<span class="lkd-item-meta">${esc(o.meta)}</span>` : '') +
      (o.count != null
        ? `<span class="lkd-item-count">${esc(String(o.count))}</span>`
        : ''),
  });
}

/**
 * The chassis dropdown's rows, with fault counts.
 * @param {LookupIndexEntry[]} index
 * @returns {LookupOption[]}
 */
function lookupChassisOptions(index) {
  const chassisIds = [...new Set(index.map((e) => e.chassis))].sort();
  const chassisCounts = {};
  index.forEach((e) => {
    chassisCounts[e.chassis] =
      (chassisCounts[e.chassis] || 0) + e.faults.length;
  });
  const grandTotal = index.reduce((n, e) => n + e.faults.length, 0);
  return [{ val: '', label: 'All chassis', count: grandTotal }].concat(
    chassisIds.map((id) => ({
      val: id,
      label: id,
      meta: (typeof CHASSIS_TAG !== 'undefined' && CHASSIS_TAG[id]) || '',
      count: chassisCounts[id],
    }))
  );
}

/**
 * The module dropdown's rows for the chosen chassis.
 * @param {LookupIndexEntry[]} index
 * @returns {LookupOption[]}
 */
function lookupModuleOptions(index) {
  const pool = lookupState.chassis
    ? index.filter((e) => e.chassis === lookupState.chassis)
    : index;
  const byName = new Map(); // module value -> fault count
  const chassisOf = new Map(); // module value -> Set of chassis
  for (const e of pool) {
    // Variants share most faults: show the largest count, not the sum.
    byName.set(e.module, Math.max(byName.get(e.module) || 0, e.faults.length));
    if (!chassisOf.has(e.module)) chassisOf.set(e.module, new Set());
    chassisOf.get(e.module).add(e.chassis);
  }
  const oneChassis = (m) => [...chassisOf.get(m)][0];
  const label = (m) =>
    lookupModuleLabel(lookupState.chassis || oneChassis(m), m);
  return [{ val: '', label: 'All modules' }].concat(
    [...byName.keys()]
      .sort((a, b) => label(a).localeCompare(label(b)))
      .map((n) => ({
        val: n,
        label: label(n),
        count: byName.get(n),
        // With all chassis, list the chassis a module appears on.
        meta: lookupState.chassis
          ? ''
          : [...chassisOf.get(n)].sort().join(' · '),
      }))
  );
}

/**
 * Map lower-cased SGBD name to module, for one chassis's entries.
 * @param {LookupIndexEntry[]} entries
 * @returns {Record<string, string>}
 */
function lookupSgbdToModule(entries) {
  const sgbdToModule = {};
  entries.forEach((e) => {
    if (e.sgbd) sgbdToModule[e.sgbd.toLowerCase()] = e.module;
  });
  return sgbdToModule;
}

/**
 * Fetch each chassis config once for its readable ECU labels.
 * @param {LookupIndexEntry[]} index
 * @param {string[]} chassisIds
 * @returns {Promise<void>}
 */
async function lookupEnsureLabels(index, chassisIds) {
  await Promise.all(
    chassisIds.map(async (id) => {
      if (lookupLabels[id]) return;
      lookupLabels[id] = {}; // Mark as tried.
      try {
        const ch = await api(`/api/chassis/${id}`);
        const sgbdToModule = lookupSgbdToModule(
          index.filter((e) => e.chassis === id)
        );
        (ch.sections || []).forEach((s) =>
          s.ecus.forEach((ecu) => {
            const mod = sgbdToModule[(ecu.sgbd || '').toLowerCase()];
            if (mod && ecu.label && !lookupLabels[id][mod])
              lookupLabels[id][mod] = ecu.label;
          })
        );
      } catch {
        /* offline: keep raw module names */
      }
    })
  );
}

/**
 * The picker's sections for a chassis, from its config or one flat list;
 * unmatched modules go under "Other".
 * @param {LookupIndexEntry[]} chEntries
 * @param {{ sections?: { name: string, ecus: { sgbd?: string, label?: string }[] }[] }|null} ch - null when offline
 * @returns {{ sections: LookupPickerSection[], labelForModule: Record<string, string> }}
 */
function lookupInpaSections(chEntries, ch) {
  const sgbdToModule = lookupSgbdToModule(chEntries);
  const labelForModule = {};
  let sections;
  if (ch && ch.sections) {
    sections = ch.sections
      .map((s) => {
        const seen = new Set();
        const modules = [];
        for (const ecu of s.ecus) {
          const mod = sgbdToModule[(ecu.sgbd || '').toLowerCase()];
          if (!mod || seen.has(mod)) continue;
          seen.add(mod);
          const label = ecu.label || mod;
          labelForModule[mod] = label;
          modules.push({ label, module: mod });
        }
        return { name: s.name, modules };
      })
      .filter((s) => s.modules.length);
  } else {
    sections = [
      {
        name: 'Modules',
        modules: [...new Set(chEntries.map((e) => e.module))]
          .sort()
          .map((m) => ({ label: m, module: m })),
      },
    ];
  }
  const placed = new Set(
    sections.flatMap((s) => s.modules.map((m) => m.module))
  );
  const orphan = [...new Set(chEntries.map((e) => e.module))]
    .filter((m) => !placed.has(m))
    .sort()
    .map((m) => ({ label: m, module: m }));
  if (orphan.length) sections.push({ name: 'Other', modules: orphan });
  return { sections, labelForModule };
}

/**
 * Two-pane module picker (sections, then modules); opens the chassis
 * dropdown when no chassis is chosen.
 * @param {LookupIndexEntry[]} index
 * @param {() => void} openChassisPicker
 * @param {(moduleName: string) => void} onPick - '' = all
 * @returns {Promise<void>}
 */
async function lookupOpenInpaModulePicker(index, openChassisPicker, onPick) {
  if (!lookupState.chassis) {
    openChassisPicker();
    return;
  }
  const chId = lookupState.chassis;
  let ch;
  try {
    ch = await api(`/api/chassis/${chId}`);
  } catch {
    ch = null;
  }
  const chEntries = index.filter((e) => e.chassis === chId);
  const { sections, labelForModule } = lookupInpaSections(chEntries, ch);
  // Results use the config labels too.
  lookupLabels[chId] = labelForModule;

  const modalOpts = {
    onKey: (e, c) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        c();
      }
    },
    backdropValue: null,
  };
  const { overlay, close } = openModal(
    `
      <div class="inpa-scriptsel lookup-modsel" role="dialog" aria-modal="true">
        <div class="inpa-ss-bar">Module — ${esc(chId)}&nbsp;&nbsp;&nbsp;<span class="inpa-ss-hint">(&lt;ESC&gt; to close)</span></div>
        <div class="inpa-ss-panes">
          <div class="inpa-ss-left" id="lms-left">
            <button class="inpa-ss-item inpa-ss-chassis active" data-i="-1">All modules</button>
            ${sections.map((s, i) => `<button class="inpa-ss-item" data-i="${i}">${esc(s.name)}</button>`).join('')}
          </div>
          <div class="inpa-ss-right">
            <div class="inpa-ss-jobs" id="lms-jobs"></div>
          </div>
        </div>
      </div>`,
    modalOpts
  );

  const jobsPane = overlay.querySelector('#lms-jobs');
  const items = overlay.querySelectorAll('.inpa-ss-item');
  const pick = (moduleName) => {
    close();
    onPick(moduleName || '');
  };
  const showAll = () => {
    items.forEach((it) => it.classList.toggle('active', it.dataset.i === '-1'));
    jobsPane.innerHTML = `<button class="inpa-ss-job lms-all">All modules${lookupState.chassis ? ` in ${esc(chId)}` : ''}</button>`;
    jobsPane.querySelector('.lms-all').onclick = () => pick('');
  };
  const showSection = (i) => {
    items.forEach((it) =>
      it.classList.toggle('active', it.dataset.i === String(i))
    );
    const sec = sections[i];
    jobsPane.innerHTML =
      sec.modules
        .map(
          (m) =>
            `<button class="inpa-ss-job${m.module === lookupState.module ? ' active' : ''}" data-m="${esc(m.module)}">${esc(m.label)}</button>`
        )
        .join('') || '<div class="inpa-ss-empty">No modules</div>';
    jobsPane
      .querySelectorAll('.inpa-ss-job')
      .forEach((b) => (b.onclick = () => pick(b.dataset.m)));
  };
  items.forEach((it) => {
    const i = Number(it.dataset.i);
    it.onclick = () => (i === -1 ? showAll() : showSection(i));
  });
  showAll();
}
