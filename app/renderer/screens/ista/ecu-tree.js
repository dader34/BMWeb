/**
 * @file The control unit tree, ported from ISTA's EcuTree view model over
 * the series' table (tools/ista/ecu_tree_extract.py): units in grid cells,
 * buses as lines. Only ecuTreeDraw touches the DOM.
 */

/* exported ECU_TREE_CELL ECU_TREE_BUS_COLOR ECU_TREE_COLOR ecuTreeCheckRule
   ecuTreeHasBus ecuTreeBuild ecuTreeUnitColor ecuTreeDraw ecuTreeExpected
   ecuTreeHasGearboxEcu ECU_TREE_SERIES_RULES ecuTreeTitle ecuTreeShape
   ecuTreePossible */

/** One grid cell: button size plus margins. */
const ECU_TREE_CELL = { w: 72, h: 31, btnW: 60, btnH: 25, mx: 6, my: 3 };

/** First spare row for units without a cell. */
const ECU_TREE_ROW_UNSET = 14;

/** Spacing between lines to the root on one side. */
const ECU_TREE_STEP = 0.125;

/** Line colour per bus. */
const ECU_TREE_BUS_COLOR = {
  KCAN: '#0000ff',
  KCAN2: '#999999',
  KCAN3: '#990000',
  MOST: '#33cc00',
  FASCAN: '#ff3300',
  BCAN: '#999999',
  BCAN2: '#990000',
  CASCAN: '#00ffff',
  FLEXRAY: '#ff1493',
  SIBUS: '#c39f0d',
  SCAN: '#993300',
  ACAN: '#339900',
  ETHERNET: '#0066ff',
  FACAN: '#ffcc00',
  IBUS: '#489b46',
  DWA: '#ff7f44',
  ZGW: '#d6ff32',
  LOCAN: '#ffa01c',
  BYTEFLIGHT: '#c39f0d',
  HCAN: '#ff2bf0',
  IKCAN: '#9933ff',
  LECAN: '#ceff00',
  LE2CAN: '#ffff00',
  MRCAN: '#000000',
};

/** Unit colours by state. */
const ECU_TREE_COLOR = {
  ok: '#008000',
  faults: '#c39f0d',
  silent: '#a52a2a',
  unread: '#a9a9a9',
  abort: '#4169e1',
};

/**
 * Whether a unit is on a bus, as its own or a sub-bus.
 * @param {string} bus - the bus asked about
 * @param {object} tree - the series' tree
 * @param {object} u - a unit: {bus, subBus, variant}
 * @returns {boolean}
 */
function ecuTreeHasBus(bus, tree, u) {
  if (u.variant && tree && tree.variants) {
    const v = tree.variants.find(
      (x) => x.variant === String(u.variant).toLowerCase()
    );
    if (v) return v.bus === bus || (v.subBus || []).includes(bus);
  }
  return u.bus === bus || (u.subBus || []).includes(bus);
}

/**
 * Whether an address rule holds for this car; no rule holds.
 * Operators: 0 AND fitted, 1 OR, 2 bus unit count in range, 128 not fitted,
 * 129 XOR, 130 count not in range.
 * @param {object[]} units - the car's units
 * @param {number[]|undefined} rules - the packed entries
 * @param {string} bus - the bus the rule is asked for
 * @param {object} tree - the series' tree
 * @returns {boolean}
 */
function ecuTreeCheckRule(units, rules, bus, tree) {
  if (!rules || !rules.length) return true;
  const fitted = (addr, sub) =>
    units.some((u) => u.addr === addr && (sub == null || u.sub === sub));
  const between = (lo, hi) => {
    const n = units.filter((u) => ecuTreeHasBus(bus, tree, u)).length;
    return n >= lo && n <= hi;
  };
  let flag = null;
  for (const r of rules) {
    const low16 = r & 0xffff;
    const a = low16 & 0xff;
    const b = (low16 & 0xff00) >> 8;
    const op = (r & 0xff0000) >> 16;
    const has = fitted(a, null);
    const hasSub = fitted(a, b);
    if (flag === null) flag = !(op === 1 || op === 129 || op === 130);
    if (low16 < 255) {
      if (op === 128) flag = has ? false : flag;
      else if (op === 129) flag = flag !== has;
      else if (op === 130) flag = between(a, b) ? false : flag;
      else if (op === 1) flag = has || flag;
      else if (op === 2) flag = between(a, b) && flag;
      else flag = has && flag;
    } else if (low16 > 255 && low16 < 65535) {
      if (op === 128) flag = has || hasSub ? false : flag;
      else if (op === 129) flag = (flag !== has) !== hasSub;
      else if (op === 130) flag = between(a, b) ? false : flag;
      else if (op === 1) flag = hasSub || has || flag;
      else if (op === 2) flag = between(a, b) && flag;
      else flag = hasSub && has && flag;
    }
  }
  return flag === null ? true : flag;
}

/**
 * The colour a unit is drawn in.
 * @param {object} u - {state: ok|faults|silent|unread, abort}
 * @returns {string} a CSS colour
 */
function ecuTreeUnitColor(u) {
  if (u.abort) return ECU_TREE_COLOR.abort;
  return ECU_TREE_COLOR[u.state] || ECU_TREE_COLOR.unread;
}

/**
 * A unit's button text: the one name its candidates agree on, else name and address.
 * @param {{variants: Object<string, string>, groups: Object<string,
 *   Array<[string, object?]>>}|null} names - from tools/ista/ecu_names_extract.py
 * @param {object} u - {name, addr, variant, groups}
 * @param {(rule: object|undefined) => boolean} [holds] - the car's rule check
 * @param {boolean} [plain] - fallback without the address
 * @returns {string}
 */
function ecuTreeTitle(names, u, holds, plain) {
  const hex = Number(u.addr).toString(16).toUpperCase().padStart(2, '0');
  const fallback = plain && u.name ? u.name : `${u.name || ''}_0x${hex}`;
  if (!names) return u.name || fallback;
  const shorts = new Set();
  const own = u.variant && names.variants[String(u.variant).toLowerCase()];
  if (own) shorts.add(own);
  else
    for (const g of u.groups || [])
      for (const [s, rule] of names.groups[String(g).toLowerCase()] || [])
        if (!holds || holds(rule)) shorts.add(s);
  return shorts.size === 1 ? [...shorts][0] : fallback;
}

/**
 * Drop units a read has ruled out (exclusive sets, unsure units not identified).
 * @param {object} tree - the series' tree ({xor, unsure})
 * @param {object[]} units - the car's units: {addr, identified}
 * @returns {object[]} the units that stay
 */
function ecuTreeShape(tree, units) {
  const gone = new Set();
  const at = (addr) => units.find((u) => u.addr === addr);
  for (const set of (tree && tree.xor) || []) {
    if (!set || set.length < 2) continue;
    let valid = -1;
    for (const a of set) {
      const u = at(a);
      if (u && u.identified) valid = a;
    }
    if (valid < 0) continue;
    for (const a of set) {
      const u = at(a);
      if (a !== valid && u && !u.identified) gone.add(u);
    }
  }
  for (const a of (tree && tree.unsure) || []) {
    const u = at(a);
    if (u && !u.identified) gone.add(u);
  }
  return units.filter((u) => !gone.has(u));
}

/**
 * Build the tree for a car.
 * @param {object} tree - the series' tree (ecu_tree_extract.py)
 * @param {object[]} input - the car's units; col/row -1 when the table has none
 * @returns {{units: object[], lines: object[], housings: object[],
 *   legend: Array<{bus: string, name: string, color: string}>,
 *   cols: number, rows: number}}
 */
function ecuTreeBuild(tree, input) {
  // Units on no bus or a virtual one are not drawn.
  const relevant = (u) =>
    !['VIRTUALBUSCHECK', 'NONE', 'VIRTUAL'].includes(u.bus);

  // ---- positions ----
  let colUnset = 0;
  let rowUnset = ECU_TREE_ROW_UNSET;
  const park = () => {
    // Ten to a spare row.
    let col;
    if (colUnset < 10) {
      col = colUnset;
      colUnset++;
    } else {
      colUnset = 0;
      col = colUnset;
      rowUnset++;
    }
    return [col, rowUnset];
  };
  const taken = new Set();
  const units = (input || []).map((u) => {
    let col = u.col == null ? -1 : u.col;
    let row = u.row == null ? -1 : u.row;
    // Park units with no cell or a taken cell.
    if (col === -1 || row === -1 || taken.has(`${col}:${row}`))
      [col, row] = park();
    taken.add(`${col}:${row}`);
    return { ...u, col, row };
  });

  const root = units.find((u) => u.bus === 'ROOT' || u.bus === 'VIRTUALROOT');
  const rootCol = root ? root.col : 0;
  const rootRow = root ? root.row : 0;
  const onBus = (u, bus) => u.bus === bus || ecuTreeHasBus(bus, tree, u);
  const exists = (bus, row, col) =>
    units.some((u) => onBus(u, bus) && u.row === row && u.col === col);
  const rootAt = (col, row) => !!root && root.col === col && root.row === row;

  /** @type {object[]} */
  const lines = [];
  const add = (x1, y1, x2, y2, bus) => {
    // Drop lines that start off the grid.
    const col = Math.min(Math.trunc(x1), Math.trunc(x2));
    const row = Math.min(Math.trunc(y1), Math.trunc(y2));
    if (Math.min(col, row) < 0) return;
    lines.push({ x1, y1, x2, y2, bus });
  };

  // ---- bus lines ----
  /** @type {Map<string, number>} */
  const toRootLeft = new Map();
  /** @type {Map<string, number>} */
  const toRootRight = new Map();
  for (const e of (tree && tree.buses) || []) {
    if (!ecuTreeCheckRule(units, e.req, e.bus, tree)) continue;
    if (e.bike) {
      // Motorcycles: one rail over every unit of the bus.
      const cols = units.filter((u) => onBus(u, e.bus)).map((u) => u.col);
      const left = cols.length ? Math.min(...cols) : 1000;
      const right = cols.length ? Math.max(...cols) : -1;
      const x = left + 0.5;
      if (units.length > 1) add(x, 1.5, x + right - left, 1.5, e.bus);
      for (const u of units)
        add(x + (u.col - left), 1.5, x + (u.col - left), 2.5, e.bus);
      continue;
    }
    const xo = e.x || 0;
    const yo = e.y || 0;
    // The lowest unit of the bus beside this column.
    let maxRow = -1;
    for (const u of units) {
      const beside =
        u.col === e.col || (!e.connectOnlyRight && u.col === e.col - 1);
      if (!beside || !onBus(u, e.bus)) continue;
      if (u.row > maxRow && u.row < ECU_TREE_ROW_UNSET) {
        if (e.connectOnlyRight && u.col === e.col - 1) continue;
        maxRow = u.row;
      }
    }
    if (e.maxRowLimit !== -1) maxRow = e.maxRowLimit;
    if (maxRow === -1) continue;
    let toRoot = !!e.paintToRoot;
    let top;
    if (e.minRow !== -1 && e.minRow !== rootRow) {
      top = e.minRow + 0.5 + yo;
    } else {
      toRoot = true;
      const side = rootCol <= e.col - 1 ? toRootRight : toRootLeft;
      if (!side.has(e.bus))
        side.set(
          e.bus,
          side === toRootRight
            ? rootRow + 0.7 - side.size * ECU_TREE_STEP
            : rootRow + 0.3 + side.size * ECU_TREE_STEP
        );
      top = side.get(e.bus);
    }
    const flat = Math.abs(top - (maxRow + 0.5 + yo)) < 0.001;
    if (e.vertical && !flat)
      add(e.col + xo, top, e.col + xo, maxRow + 0.5 + yo, e.bus);
    if (toRoot) add(e.col + xo, top, rootCol + 0.5, top, e.bus);
    if (e.horizontal && !flat)
      for (let i = 0; i <= maxRow; i++) {
        if (
          !e.connectOnlyRight &&
          !rootAt(e.col - 1, i) &&
          exists(e.bus, i, e.col - 1)
        )
          add(e.col + xo, i + yo + 0.5, e.col + xo - 0.5, i + yo + 0.5, e.bus);
        if (!rootAt(e.col, i) && exists(e.bus, i, e.col))
          add(e.col + xo, i + yo + 0.5, e.col + xo + 0.5, i + yo + 0.5, e.bus);
      }
  }
  for (const l of (tree && tree.links) || [])
    if (ecuTreeCheckRule(units, l.req, l.bus, tree))
      add(l.x1, l.y1, l.x2, l.y2, l.bus);

  // ---- housings ----
  const housings = ((tree && tree.housings) || [])
    .filter((h) => ecuTreeCheckRule(units, h.req, 'UNKNOWN', tree))
    .map((h) => ({ col: h.col, row: h.row, count: h.count }));

  // ---- legend and grid size ----
  const names = (tree && tree.busNames) || {};
  const legend = [...new Set(lines.map((l) => l.bus))].map((bus) => ({
    bus,
    name: names[bus] || bus,
    color: ECU_TREE_BUS_COLOR[bus] || '#000000',
  }));
  const drawn = units.filter(relevant);
  let cols = 0;
  let rows = 0;
  for (const u of drawn) {
    cols = Math.max(cols, u.col + 1);
    rows = Math.max(rows, u.row + 1);
  }
  for (const h of housings) {
    cols = Math.max(cols, h.col + 1);
    rows = Math.max(rows, h.row + h.count);
  }
  for (const l of lines) {
    cols = Math.max(cols, Math.trunc(Math.max(l.x1, l.x2)) + 1);
    rows = Math.max(rows, Math.trunc(Math.max(l.y1, l.y2)) + 1);
  }
  return { units: drawn, lines, housings, legend, cols, rows };
}

/**
 * Draw a built tree: bus lines, then housings, then units.
 * @param {HTMLElement} host - where to draw
 * @param {object} built - ecuTreeBuild output
 * @param {object} [o] - {selected(unit) -> boolean, pick(unit), tip(unit)}
 * @returns {void}
 */
function ecuTreeDraw(host, built, o) {
  const opt = o || {};
  const C = ECU_TREE_CELL;
  const W = Math.max(1, built.cols) * C.w;
  // Lift parked units to one row below the lowest placed item.
  let low = 0;
  for (const u of built.units)
    if (u.row < ECU_TREE_ROW_UNSET) low = Math.max(low, u.row);
  for (const h of built.housings) low = Math.max(low, h.row + h.count - 1);
  for (const l of built.lines)
    low = Math.max(low, Math.ceil(Math.max(l.y1, l.y2)) - 1);
  const lift = Math.max(0, ECU_TREE_ROW_UNSET - (low + 2));
  const rowOf = (u) => (u.row >= ECU_TREE_ROW_UNSET ? u.row - lift : u.row);
  const parked = built.units.some((u) => u.row >= ECU_TREE_ROW_UNSET);
  const H = Math.max(1, built.rows - (parked ? lift : 0)) * C.h;
  const wrap = document.createElement('div');
  wrap.className = 'ixecutree';
  const grid = document.createElement('div');
  grid.className = 'ixecutree-grid';
  grid.style.width = `${W}px`;
  grid.style.height = `${H}px`;

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('width', String(W));
  svg.setAttribute('height', String(H));
  svg.setAttribute('class', 'ixecutree-lines');
  for (const l of built.lines) {
    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', String(l.x1 * C.w));
    line.setAttribute('y1', String(l.y1 * C.h));
    line.setAttribute('x2', String(l.x2 * C.w));
    line.setAttribute('y2', String(l.y2 * C.h));
    line.setAttribute('stroke', ECU_TREE_BUS_COLOR[l.bus] || '#000000');
    line.setAttribute('stroke-width', '2');
    svg.appendChild(line);
  }
  grid.appendChild(svg);

  for (const h of built.housings) {
    const box = document.createElement('div');
    box.className = 'ixecutree-housing';
    box.style.left = `${h.col * C.w + 3}px`;
    box.style.top = `${h.row * C.h}px`;
    box.style.width = `${C.w - 6}px`;
    box.style.height = `${h.count * C.h}px`;
    grid.appendChild(box);
  }

  for (const u of built.units) {
    const b = document.createElement('button');
    b.type = 'button';
    const on = !!(opt.selected && opt.selected(u));
    b.className = `ixecutree-unit${on ? ' on' : ''}`;
    b.style.left = `${u.col * C.w + C.mx}px`;
    b.style.top = `${rowOf(u) * C.h + C.my}px`;
    b.style.width = `${C.btnW}px`;
    b.style.height = `${C.btnH}px`;
    b.style.setProperty('--ecu', ecuTreeUnitColor(u));
    b.textContent = u.name || '';
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (opt.tip) {
      const tip = opt.tip(u);
      if (tip) b.dataset.tip = '1';
      b.onmouseenter = () => {
        const html = opt.tip(u);
        if (!html) return;
        let pop = wrap.querySelector('.ixecutree-tip');
        if (!pop) {
          pop = document.createElement('div');
          pop.className = 'ixecutree-tip';
          wrap.appendChild(pop);
        }
        pop.innerHTML = html;
        pop.style.left = `${u.col * C.w + C.w}px`;
        pop.style.top = `${rowOf(u) * C.h + C.h}px`;
        pop.hidden = false;
      };
      b.onmouseleave = () => {
        const pop = wrap.querySelector('.ixecutree-tip');
        if (pop) pop.hidden = true;
      };
    }
    b.onclick = () => {
      if (opt.pick) opt.pick(u);
    };
    grid.appendChild(b);
  }
  wrap.appendChild(grid);

  const legend = document.createElement('div');
  legend.className = 'ixecutree-legend';
  for (const l of built.legend) {
    const item = document.createElement('span');
    item.className = 'ixecutree-legend-item';
    const name = document.createElement('span');
    name.textContent = l.name;
    const swatch = document.createElement('i');
    swatch.style.background = l.color;
    item.append(name, swatch);
    legend.appendChild(item);
  }
  wrap.appendChild(legend);
  host.replaceChildren(wrap);
}

/**
 * Whether a car has a gearbox control unit.
 * @param {object} f - {motor, gearbox, sa: Set<string>}
 * @returns {boolean}
 */
function ecuTreeHasGearboxEcu(f) {
  if (String(f.motor || '').toUpperCase() === 'W10') return false;
  if (String(f.gearbox || '').toUpperCase() === 'AUT') return true;
  return ['205', '206', '2TB', '2TC', '2MK'].some((c) => f.sa.has(c));
}

/**
 * Per-series expected-unit rules, returning [add, remove] address lists.
 * @type {Object<string, (f: object) => [number[], number[]]>}
 */
const ECU_TREE_SERIES_RULES = {
  E46: (f) => {
    const add = [];
    const motor = String(f.motor || '').toUpperCase();
    if (motor === 'M73') add.push(16, 20, 34);
    else if (motor === 'M67') add.push(18, 19);
    else add.push(18);
    if (ecuTreeHasGearboxEcu(f)) add.push(50);
    for (const [sa, addr] of [
      ['534', 91],
      ['459', 114],
      ['256', 80],
      ['508', 96],
      ['403', 8],
      ['602', 240],
      ['265', 112],
      ['0549', 40],
      ['0540', 166],
    ])
      if (f.sa.has(sa) || f.sa.has(sa.replace(/^0/, ''))) add.push(addr);
    // Expect DSC unless ABS-only, or an MK60 without SA 210 (then it is the ABS).
    if (f.absOnly === false && !(f.mk60 && !f.sa.has('210'))) add.push(87);
    return [add, motor === 'M54' ? [101] : []];
  },
};

/**
 * The addresses a car is expected to carry before any unit has answered.
 * @param {object} tree - the series' tree
 * @param {object|null} f - {motor, gearbox, typ, sa: Set, prod: yyyymm, absOnly, mk60}
 * @returns {Set<number>|null} null only when there is no tree
 */
function ecuTreeExpected(tree, f) {
  if (!tree || !f) return null;
  if (!f.sa) f = { ...f, sa: new Set() };
  const want = new Set();
  const rule = ECU_TREE_SERIES_RULES[tree.series];
  const [add, remove] = rule ? rule(f) : [[], []];
  for (const a of add) want.add(a);
  for (const line of tree.compat || []) {
    const p = line.split(';');
    const addr = parseInt(p[0], 16);
    if (!Number.isFinite(addr) || want.has(addr)) continue;
    if (!String(p[2] || '').includes(String(f.typ || '\u0000'))) continue;
    if (p.length === 7) {
      const ym = (s) =>
        /^\d{6}$/.test(s || '') ? Number(s.slice(2) + s.slice(0, 2)) : null;
      const from = ym(p[5]);
      const to = ym(p[6]);
      if (f.prod && from && f.prod < from) continue;
      // One month past the window's end is allowed.
      const after = to ? (to % 100 === 12 ? to + 89 : to + 1) : null;
      if (f.prod && after && f.prod > after) continue;
    }
    const fits = String(p[3] || '')
      .split('&')
      .filter(Boolean)
      .every((c) => (c.startsWith('-') ? !f.sa.has(c.slice(1)) : f.sa.has(c)));
    if (fits) want.add(addr);
  }
  for (const a of tree.minimal || []) want.add(a);
  for (const a of tree.excluded || []) want.delete(a);
  for (const a of remove) want.delete(a);
  return want;
}

/**
 * Optional units a K-bus car might carry, never red when silent.
 * @param {object} tree - the series' tree
 * @param {Array<{g: string, r?: object}>|undefined} full - the chassis's group list
 * @param {(rule: object|undefined) => boolean} holds - the car's rule check
 * @returns {Map<number, string[]>} address -> groups
 */
function ecuTreePossible(tree, full, holds) {
  const out = new Map();
  for (const entry of full || []) {
    if (!holds(entry.r)) continue;
    const g = String(entry.g).toLowerCase();
    // Substring match over the joined group names.
    const hit = ((tree && tree.ecus) || []).find((e) =>
      (e.groups || []).join('|').toLowerCase().includes(g)
    );
    if (!hit) continue;
    if (!out.has(hit.addr)) out.set(hit.addr, []);
    out.get(hit.addr).push(g);
  }
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ECU_TREE_CELL,
    ECU_TREE_BUS_COLOR,
    ECU_TREE_COLOR,
    ecuTreeHasBus,
    ecuTreeCheckRule,
    ecuTreeUnitColor,
    ecuTreeBuild,
    ecuTreeDraw,
    ecuTreeHasGearboxEcu,
    ecuTreeExpected,
    ecuTreeTitle,
    ecuTreeShape,
    ecuTreePossible,
    ECU_TREE_SERIES_RULES,
  };
}
