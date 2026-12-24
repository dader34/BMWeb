/**
 * @file Desktop expert coding: a searchable tree of Module > Function > Values.
 */

/**
 * A module with its resolved function list.
 * @typedef {CodeableModule & {fns: FunctionList, chassisId?: string}} BuiltModule
 */

/** Most functions drawn per module before "filter to narrow". */
const TREE_MODULE_CAP = 400;

/**
 * Draw the expert tree.
 * @param {string} chassisId
 * @param {CodeableModule[]} mods - modules that answered
 * @param {HTMLElement} cont
 * @param {() => void} back
 * @param {ScanCache|null} scan
 * @param {(() => Promise<void>)|null} reScan - the hub's re-read
 * @returns {Promise<void>}
 */
async function expertTree(chassisId, mods, cont, back, scan, reScan) {
  cont.className = 'coding-panel coding-tree-wrap';
  cont.innerHTML = `
    <div class="tree-bar">
      <input class="wiring-search tree-filter" id="tree-filter" type="search"
             placeholder="Filter modules and functions…" autocomplete="off">
    </div>
    <div class="coding-tree" id="coding-tree"></div>`;
  const treeEl = cont.querySelector('#coding-tree');
  const filterEl = cont.querySelector('#tree-filter');

  // already filtered by the scan
  const shown = mods;

  // Load each module's DATEN functions once; skip modules with none.
  /** @type {BuiltModule[]} */
  const built = [];
  for (const m of shown) {
    const fns = await moduleFunctions(
      chassisId,
      m.sgbd,
      codingIndexFromScan(scan, m.sgbd)
    );
    if (fns.length)
      built.push({
        ...m,
        fns,
        chassisId,
        // a write goes back the way the coding was read, or not at all
        source: (scan && scan.sources && scan.sources.get(m.sgbd)) || null,
      });
  }

  const label = (name) =>
    typeof datLabel === 'function' ? datLabel(name) : name;

  // "sgbd:name" -> {current, staged}, seeded from the scan
  /** @type {Map<string, FunctionState>} */
  const state = new Map();
  const fkeyOf = (sgbd, name) => `${sgbd}:${name}`;
  for (const m of built) {
    seedState(
      state,
      m.sgbd,
      m.fns,
      scan && scan.images && scan.images.get(m.sgbd)
    );
  }

  // which modules/functions are expanded, preserved across redraws
  const openMods = new Set();
  const openFns = new Set();

  /**
   * One module's expandable node.
   * @param {BuiltModule} m
   * @param {DatenField[]} shownFns
   * @param {string} q - filter, lowercased
   * @returns {HTMLElement}
   */
  const moduleNode = (m, shownFns, q) => {
    const node = document.createElement('details');
    node.className = 'tree-mod';
    node.dataset.sgbd = m.sgbd;
    // stay open across redraws; a filter expands matches
    if (q || openMods.has(m.sgbd)) node.open = true;
    node.ontoggle = () =>
      node.open ? openMods.add(m.sgbd) : openMods.delete(m.sgbd);
    node.innerHTML =
      `<summary class="tree-mod-h">` +
      `<span class="tree-name">${esc(m.label)}</span>` +
      `<span class="tree-meta mono">${esc(m.file || `${m.sgbd}.prg`)} · ` +
      `${shownFns.length} function${shownFns.length === 1 ? '' : 's'}` +
      `${treeReadNote(state, m)}</span>` +
      `</summary>`;
    const body = document.createElement('div');
    body.className = 'tree-fns';
    // cap very large modules for performance; a filter reveals the rest
    const cap = q
      ? shownFns.length
      : Math.min(shownFns.length, TREE_MODULE_CAP);
    let lastBlock = null; // emit a group header when the block changes
    for (let i = 0; i < cap; i++) {
      const f = shownFns[i];
      // block name header; fields arrive in address order
      if (f.block !== lastBlock) {
        lastBlock = f.block;
        const bn = blockName(m.sgbd, f.block);
        if (bn) {
          const h = document.createElement('div');
          h.className = 'tree-blk-h';
          h.innerHTML =
            `<span class="tree-blk-key mono">CODING</span>` +
            `<span class="tree-blk-name">${esc(bn.name)}</span>` +
            (bn.en ? `<span class="tree-blk-en">${esc(bn.en)}</span>` : '');
          body.appendChild(h);
        }
      }
      const fkey = fkeyOf(m.sgbd, f.name);
      const valsHtml = treeValues(f.values || [], label, fkey, state, f);
      const fl = document.createElement('details');
      fl.className = 'tree-fn';
      fl.dataset.fkey = fkey;
      if (openFns.has(fkey)) fl.open = true;
      fl.ontoggle = () => (fl.open ? openFns.add(fkey) : openFns.delete(fkey));
      fl.innerHTML =
        `<summary class="tree-fn-h">` +
        `<span class="tree-name">${esc(label(f.name))}` +
        `${treeStagedDot(state, fkey)}</span>` +
        `<span class="tree-key mono">len ${f.byte} · ` +
        `mask 0x${f.mask.toString(16).padStart(2, '0')}</span></summary>` +
        `<div class="tree-vals">${valsHtml}</div>`;
      body.appendChild(fl);
    }
    if (cap < shownFns.length) {
      const more = document.createElement('div');
      more.className = 'tree-more';
      more.textContent = `${shownFns.length - cap} more — filter to narrow`;
      body.appendChild(more);
    }
    node.appendChild(body);
    return node;
  };

  const draw = () => {
    const q = filterEl.value.trim().toLowerCase();
    treeEl.innerHTML = '';
    for (const m of built) {
      const fns = q
        ? m.fns.filter(
            (f) =>
              f.name.toLowerCase().includes(q) ||
              label(f.name).toLowerCase().includes(q)
          )
        : m.fns;
      const moduleMatches =
        !q ||
        m.label.toLowerCase().includes(q) ||
        m.sgbd.toLowerCase().includes(q);
      if (!fns.length && !moduleMatches) continue;
      const shownFns = fns.length ? fns : m.fns;
      treeEl.appendChild(moduleNode(m, shownFns, q));
    }
    if (!treeEl.children.length) {
      treeEl.innerHTML =
        `<div class="empty"><div>Nothing matches ` +
        `“${esc(filterEl.value)}”.</div></div>`;
    }
    updateBar();
  };

  // click a value to stage it
  treeEl.addEventListener('click', (e) => treeOptionClick(e, state, draw));

  filterEl.oninput = () => {
    const at = filterEl.selectionStart;
    draw();
    const again = cont.querySelector('#tree-filter');
    if (again) {
      again.focus();
      again.setSelectionRange(at, at);
    }
  };

  // Review / Discard appear once something is staged
  const updateBar = () => {
    const n = treeStagedCount(state);
    const acts = [];
    if (reScan)
      acts.push({
        key: '1',
        keyLabel: 'F1',
        kind: 'navAction',
        label: 'Re-read',
        fn: reScan,
      });
    if (n) {
      acts.push({
        key: '2',
        keyLabel: 'F2',
        label: `Review (${n})`,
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
      fn: back,
    });
    setActions(acts);
    sbLeft.textContent =
      `${dispChassis(chassisId)} · coding` + `${n ? ` · ${n} staged` : ''}`;
  };

  draw();
}

// Shared with the other coding screens.
if (typeof window !== 'undefined') {
  window.expertTree = expertTree;
}
