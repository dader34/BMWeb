/**
 * @file Parts line validity: date window, steering side, gearbox and
 * condition. A part may have several lines; it fits when any line does.
 */

/**
 * One parts line's validity.
 * @typedef {object} EtkLine
 * @property {number} [f] - valid from, YYYYMM
 * @property {number} [t] - valid up to, YYYYMM, inclusive
 * @property {string} [s] - steering side, L or R
 * @property {string} [a] - gearbox, A or M
 * @property {string} [k] - Kat mark, + or -
 * @property {string} [c] - condition letter
 * @property {string} [n] - note
 * @property {string} [q] - quantity when not 1
 */

/**
 * Part information beyond the name.
 * @typedef {object} EtkPartInfo
 * @property {number} [w] - weight, kg
 * @property {string} [c] - comment ("black")
 * @property {number} [h] - 1 when hazardous goods
 * @property {string} [dn] - DIN / norm number
 * @property {number} [e] - discontinued, YYYYMM
 * @property {string} [x] - exchange part number
 * @property {Array<[string, string]>} [rep] - superseded by: [number, name]
 * @property {Array<[string, string]>} [for] - replaces: [number, name]
 * @property {Array<[string, string, string, number]>} [kit] - set contents:
 *   [number, name, qty, 1 when sold alone]
 * @property {Array<[string, string, number|null, string]>} [reach] - REACH
 *   substances: [CAS, substance, weight %, subcomponent]
 */

/**
 * What is known about the car.
 * @typedef {object} EtkCarFacts
 * @property {number|null} [prod] - build month, YYYYMM
 * @property {string|null} [steer] - L or R
 * @property {string|null} [auto] - A or M
 */

/**
 * Line lookup key: callout and part number.
 * @param {{pos?: string, sachnr?: string}} p
 * @returns {string}
 */
export function etkLineKey(p) {
  return `${p && p.pos != null ? p.pos : ''}|${(p && p.sachnr) || ''}`;
}

/**
 * Whether one line holds for the car; unknown facts pass.
 * @param {EtkLine} ln
 * @param {EtkCarFacts} car
 * @returns {boolean}
 */
function etkOneLineFits(ln, car) {
  if (!ln) return true;
  const prod = car && car.prod != null ? Number(car.prod) : null;
  if (prod) {
    if (ln.f && prod < ln.f) return false;
    if (ln.t && prod > ln.t) return false;
  }
  if (car && car.steer && ln.s && ln.s !== car.steer) return false;
  if (car && car.auto && ln.a && ln.a !== car.auto) return false;
  return true;
}

/**
 * Whether any of a part's lines fits the car; no lines always fits.
 * @param {{ln?: EtkLine[]}} p
 * @param {EtkCarFacts} car
 * @returns {boolean}
 */
export function etkLineFits(p, car) {
  const lines = p && Array.isArray(p.ln) ? p.ln : null;
  if (!lines || !lines.length) return true;
  return lines.some((ln) => etkOneLineFits(ln, car));
}

/**
 * YYYYMM as MM/YYYY.
 * @param {number|undefined} ym
 * @returns {string} '' when none
 */
export function etkMonth(ym) {
  const s = String(ym || '');
  return s.length >= 6 ? `${s.slice(4, 6)}/${s.slice(0, 4)}` : '';
}

/**
 * The line a part row shows: the first that fits the car, else the first.
 * @param {{ln?: EtkLine[]}} p
 * @param {EtkCarFacts|null} car
 * @returns {EtkLine|null}
 */
export function etkDisplayLine(p, car) {
  const lines = p && Array.isArray(p.ln) ? p.ln : null;
  if (!lines || !lines.length) return null;
  if (car && (car.prod || car.steer || car.auto))
    return lines.find((ln) => etkOneLineFits(ln, car)) || lines[0];
  return lines[0];
}

/**
 * Parts table rows: one per callout and part number, grouped by callout.
 * @param {EtkPart[]} parts - already filtered
 * @param {EtkCarFacts|null} car
 * @returns {Array<{pos: string, name: string, items: Array<{part: EtkPart, line: EtkLine|null}>}>}
 */
export function etkRows(parts, car) {
  /** @type {Map<string, {part: EtkPart, lines: EtkLine[]}>} */
  const byKey = new Map();
  const order = [];
  for (const p of parts || []) {
    const key = etkLineKey(p);
    let e = byKey.get(key);
    if (!e) {
      e = { part: { ...p }, lines: [] };
      byKey.set(key, e);
      order.push(key);
    }
    for (const ln of (Array.isArray(p.ln) && p.ln) || [])
      if (!e.lines.some((x) => JSON.stringify(x) === JSON.stringify(ln)))
        e.lines.push(ln);
    if (!e.part.sup && p.sup) e.part.sup = p.sup;
  }
  /** @type {Map<string, {pos: string, name: string, items: object[]}>} */
  const groups = new Map();
  const out = [];
  for (const key of order) {
    const e = byKey.get(key);
    const part = e.lines.length ? { ...e.part, ln: e.lines } : e.part;
    const pos = String(part.pos == null ? '' : part.pos);
    let g = groups.get(pos);
    if (!g) {
      g = { pos, name: String(part.name || ''), items: [] };
      groups.set(pos, g);
      out.push(g);
    }
    g.items.push({ part, line: etkDisplayLine(part, car) });
  }
  for (const g of out)
    if (!g.items.every((it) => String(it.part.name || '') === g.name))
      g.name = String(g.items[0].part.name || '');
  return out;
}

/**
 * Content of the Part information dialog: head, facts, note and tables.
 * @param {{sachnr?: string, pre?: string, name?: string, sup?: string}} part
 * @param {EtkLine|null} line
 * @param {EtkPartInfo|null} info
 * @param {(sachnr: string, pre?: string) => string} [fmt] - part number formatter
 * @returns {{head: {sachnr: string, name: string}, facts: Array<[string, string]>,
 *   note: string, tables: Array<{title: string, cols: string[], rows: string[][]}>}}
 */
export function etkPartInfoSections(part, line, info, fmt = (s) => s) {
  const p = part || {};
  const i = info || {};
  const ln = line || {};
  const num = (s) => fmt(String(s || ''), p.pre);
  const facts = [];
  if (i.c) facts.push(['Comment', i.c]);
  if (p.sup) facts.push(['Supplement', p.sup]);
  if (ln.q) facts.push(['Quantity', ln.q]);
  if (i.w != null) facts.push(['Weight', `${i.w} kg`]);
  if (i.dn) facts.push(['Standard', i.dn]);
  if (i.h) facts.push(['Hazardous goods', 'yes']);
  if (i.e) facts.push(['Discontinued', etkMonth(i.e)]);
  if (i.x) facts.push(['Exchange part', num(i.x)]);
  const tables = [];
  const related = (title, list) =>
    tables.push({
      title,
      cols: ['Part number', 'Description'],
      rows: list.map(([s, name]) => [num(s), name || '']),
    });
  if (i.rep && i.rep.length) related('Superseded by', i.rep);
  if (i.for && i.for.length) related('Replaces', i.for);
  if (i.kit && i.kit.length)
    tables.push({
      title: 'Set contents',
      cols: ['Qty', 'Part number', 'Description', ''],
      rows: i.kit.map(([s, name, q, sold]) => [
        q || '1',
        num(s),
        name || '',
        sold ? '' : 'not sold separately',
      ]),
    });
  if (i.reach && i.reach.length)
    tables.push({
      title: 'REACH substances',
      cols: ['Substance', 'CAS number', 'Weight %', 'In'],
      rows: i.reach.map(([cas, name, pct, sub]) => [
        name || '',
        cas || '',
        pct != null ? String(pct) : '',
        sub || '',
      ]),
    });
  return {
    head: { sachnr: num(p.sachnr), name: String(p.name || '') },
    facts,
    note: ln.n || '',
    tables,
  };
}

/**
 * Merge a lines file's records and supplements onto the tree's parts; inline
 * records win.
 * @param {{maingroups?: object[], groups?: object[]}} tree
 * @param {{v?: number, ln?: Object<string, Object<string, EtkLine[]>>}|null} sidecar
 * @returns {number} parts updated
 */
export function etkMergeLines(tree, sidecar) {
  const ln = sidecar && sidecar.ln;
  if (!ln || !tree) return 0;
  const sup = (sidecar && sidecar.sup) || {};
  if (sidecar.pt && !tree.pt) tree.pt = sidecar.pt;
  let n = 0;
  const groups = tree.maingroups
    ? tree.maingroups.flatMap((mg) => mg.groups || [])
    : tree.groups || [];
  for (const g of groups)
    for (const d of g.diagrams || []) {
      const byKey = ln[d.btnr] || {};
      for (const p of d.parts || []) {
        if (!p.sup && sup[p.sachnr]) p.sup = sup[p.sachnr];
        if (Array.isArray(p.ln) && p.ln.length) continue;
        const recs = byKey[etkLineKey(p)];
        if (recs && recs.length) {
          p.ln = recs;
          n += 1;
        }
      }
    }
  return n;
}
