/**
 * @file Mobile expert coding: a module list that drills into one module's
 * coding, from the same DATEN function list as the desktop tree.
 */

/**
 * The module list; a tap opens {@link expertModuleScreen}.
 * @param {string} chassisId
 * @param {CodeableModule[]} mods - modules that answered
 * @param {HTMLElement} cont
 * @param {() => void} back
 * @param {ScanCache|null} scan
 * @param {(() => Promise<void>)|null} reScan - the hub's re-read
 * @returns {void}
 */
function expertModuleList(chassisId, mods, cont, back, scan, reScan) {
  cont.className = 'coding-panel';
  cont.innerHTML = `<div class="cur-list" id="exp-list"></div>`;
  const list = cont.querySelector('#exp-list');
  mods.forEach((m) => {
    const row = document.createElement('button');
    row.className = 'cur-row exp-row';
    row.type = 'button';
    row.innerHTML =
      `<span class="cur-label">${esc(m.label)}` +
      `<span class="exp-sgbd mono">${esc(m.file || `${m.sgbd}.prg`)}</span></span>` +
      `<span class="exp-arrow">›</span>`;
    row.onclick = () => expertModuleScreen(chassisId, m, back, scan);
    list.appendChild(row);
  });
  const acts = [];
  if (reScan)
    acts.push({
      key: '1',
      keyLabel: 'F1',
      kind: 'navAction',
      label: 'Re-read',
      fn: reScan,
    });
  acts.push({
    key: 'Escape',
    keyLabel: 'Esc',
    label: 'Back',
    kind: 'back',
    fn: back,
  });
  setActions(acts);
}

/**
 * One module's DATEN functions as selectable value groups.
 * @param {string} chassisId
 * @param {CodeableModule} m
 * @param {() => void} back - chassis-level Back
 * @param {ScanCache|null} scan
 * @returns {Promise<void>}
 */
async function expertModuleScreen(chassisId, m, back, scan) {
  const reopen = () => showCodingHub(chassisId, 'expert');
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: dispChassis(chassisId), fn: back },
    { label: 'Coding', fn: reopen },
    { label: m.label },
  ]);
  lastScreen = () => expertModuleScreen(chassisId, m, back, scan);
  view.innerHTML = head('Coding', m.label, m.file || `${m.sgbd}.prg`);
  const host = document.createElement('div');
  host.className = 'coding-panel coding-tree-wrap';
  view.appendChild(host);
  host.innerHTML = skeletonList ? skeletonList(6) : '';

  const ci = codingIndexFromScan(scan, m.sgbd);
  const fns = await moduleFunctions(chassisId, m.sgbd, ci);
  const label = (name) =>
    typeof datLabel === 'function' ? datLabel(name) : name;
  /** @type {Map<string, FunctionState>} */
  const state = new Map();
  seedState(state, m.sgbd, fns, scan && scan.images && scan.images.get(m.sgbd));

  // only multiple-choice functions are editable
  const rows = fns.filter((f) => (f.values || []).length);
  if (!rows.length) {
    host.innerHTML = errorBlock('No coding functions in this module.');
    return;
  }

  // expanded functions, kept across redraws
  const openFns = new Set();

  const draw = () => {
    host.innerHTML = '<div class="coding-tree" id="m-tree"></div>';
    const tree = host.querySelector('#m-tree');
    for (const f of rows) {
      const fkey = `${m.sgbd}:${f.name}`;
      const valsHtml = treeValues(f.values || [], label, fkey, state, f);
      const fl = document.createElement('details');
      fl.className = 'tree-fn';
      fl.dataset.fkey = fkey;
      fl.open = openFns.has(fkey);
      fl.ontoggle = () => (fl.open ? openFns.add(fkey) : openFns.delete(fkey));
      fl.innerHTML =
        `<summary class="tree-fn-h">` +
        `<span class="tree-name">${esc(label(f.name))}` +
        `${treeStagedDot(state, fkey)}</span>` +
        `<span class="tree-key mono">blk ${f.block} · byte ${f.byte} · ` +
        `mask 0x${f.mask.toString(16).padStart(2, '0')}</span></summary>` +
        `<div class="tree-vals">${valsHtml}</div>`;
      tree.appendChild(fl);
    }
    updateBar();
  };

  host.addEventListener('click', (e) => treeOptionClick(e, state, draw));

  /** @type {BuiltModule[]} */
  // the unfiltered list: the write check needs its resolution
  const built = [
    {
      ...m,
      fns,
      chassisId,
      source: (scan && scan.sources && scan.sources.get(m.sgbd)) || null,
    },
  ];
  // Back top-left; Review top-right once something is staged
  const updateBar = () => {
    const n = treeStagedCount(state);
    const acts = [];
    if (n) {
      acts.push({
        key: '2',
        keyLabel: 'F2',
        kind: 'navAction',
        label: `Apply (${n})`,
        fn: () =>
          treeReview(built, state, label, (results) => {
            treeKeepWritten(scan, results);
            draw();
          }),
      });
      acts.push({
        key: '3',
        keyLabel: 'F3',
        label: 'Discard',
        fn: () => {
          for (const s of state.values()) s.staged = null;
          draw();
        },
      });
    }
    acts.push({
      key: 'Escape',
      keyLabel: 'Esc',
      label: 'Back',
      kind: 'back',
      fn: reopen,
    });
    setActions(acts);
    sbLeft.textContent =
      `${dispChassis(chassisId)} · ${m.label}` + `${n ? ` · ${n} staged` : ''}`;
  };

  draw();
}

// Shared with the other coding screens.
if (typeof window !== 'undefined') {
  window.expertModuleList = expertModuleList;
  window.expertModuleScreen = expertModuleScreen;
}
