/**
 * @file A coding function's values: options, current value, display format,
 * and the value chip renderer shared by desktop and mobile.
 */

/**
 * Per-function edit state, keyed "sgbd:name".
 * @typedef {Object} FunctionState
 * @property {string|null} current - hex the car holds; null when unread
 * @property {string|null} staged - staged hex; null when unchanged
 * @property {boolean} [locked] - not coding data: shown, not changeable
 */

/**
 * One option: `[label, hexValue, final?]`; `final` = label is not translated.
 * @typedef {[string, string] | [string, string, boolean]} TreeOption
 */

/** Longest hex a value may be and still count as a byte-sized number. */
const TREE_BYTE_HEX_MAX = 4;

/**
 * Is a value name a bare number (or wert_NN) rather than a setting name?
 * @param {unknown} n
 * @returns {boolean}
 */
function treeIsNumericName(n) {
  return (
    typeof n === 'number' ||
    /^-?\d+$/.test(String(n)) ||
    /^wert_\d+$/i.test(String(n))
  );
}

/**
 * All-numeric, byte-sized values: a field that takes free entry.
 * @param {Array<[string, string]>} vals
 * @returns {boolean}
 */
function treeNumericField(vals) {
  return (
    vals.length > 0 &&
    vals.every(([n]) => treeIsNumericName(n)) &&
    vals.every(
      ([, v]) => typeof v === 'string' && v.length <= TREE_BYTE_HEX_MAX
    )
  );
}

/**
 * Sort options by their hex value.
 * @param {TreeOption} a
 * @param {TreeOption} b
 * @returns {number}
 */
const treeByValue = (a, b) => parseInt(a[1], 16) - parseInt(b[1], 16);

/**
 * A function's pickable options; empty when there is no real choice.
 * @param {Array<[string, string]>} vals
 * @returns {TreeOption[]}
 */
function treeOptions(vals) {
  if (!vals.length) return [];
  if (
    vals.some(([, v]) => typeof v === 'string' && v.length > TREE_BYTE_HEX_MAX)
  )
    return [];
  const anyNumeric = vals.some(([n]) => treeIsNumericName(n));

  // one option per DATEN row, even when rows share a byte
  const named = vals.filter(([n]) => !treeIsNumericName(n));

  // purely numeric: distinct values only
  if (!named.length) {
    const seen = new Map();
    for (const [, v] of vals) seen.set(String(v).toLowerCase(), true);
    if (seen.size < 2) return [];
    return [...seen.keys()]
      .map(
        (v) => /** @type {TreeOption} */ ([String(parseInt(v, 16)), v, true])
      )
      .sort(treeByValue);
  }

  // mixed: fold bare ids into the named row with the same value
  /** @type {TreeOption[]} */
  const out = [];
  const emitted = new Set();
  for (const [n, v] of vals) {
    const key = String(v).toLowerCase();
    if (treeIsNumericName(n)) {
      // show an id-only value only when no named row shares it
      if (named.some(([, nv]) => String(nv).toLowerCase() === key)) continue;
      if (emitted.has('#' + key)) continue;
      emitted.add('#' + key);
      out.push([String(parseInt(key, 16)), key, true]);
      continue;
    }
    const dedupe = n + '\u0000' + key;
    if (emitted.has(dedupe)) continue;
    emitted.add(dedupe);
    out.push([String(n), key]); // still translated
  }
  if (out.length < 2) return [];
  if (anyNumeric) out.sort(treeByValue);
  return out;
}

/**
 * Format a coded byte in its DATEN unit, raw byte as tooltip.
 * @param {string} hex
 * @param {DatenField|null|undefined} f
 * @returns {{text: string, tip: string}}
 */
function treeFmt(hex, f) {
  const raw = '0x' + hex;
  const u = f && f.unit;
  if (!u || u === 'h' || (f && f.ops && f.ops.length))
    return { text: raw, tip: '' };
  const n = parseInt(hex, 16);
  if (u === 'd') return { text: String(n), tip: raw };
  if (u === 'b')
    return { text: n.toString(2).padStart(hex.length * 4, '0'), tip: raw };
  if (u === 'a' || u === 'A') {
    const ch = n >= 0x20 && n < 0x7f ? String.fromCharCode(n) : '.';
    return { text: `'${ch}'`, tip: raw };
  }
  return { text: raw, tip: '' };
}

/**
 * Read-only rendering of a function that is not a choice.
 * @param {Array<[string, string]>} vals
 * @param {(name: string) => string} label - keyword labeller
 * @param {DatenField|null|undefined} f
 * @returns {string} HTML
 */
function treeStaticValues(vals, label, f) {
  const long = vals.filter(
    ([, v]) => typeof v === 'string' && v.length > TREE_BYTE_HEX_MAX
  );
  if (long.length === vals.length && vals.length > 1) {
    const bytes = String(vals[0][1]).length / 2;
    return (
      `<span class="tree-val" title="${esc(
        vals.map(([n, v]) => `${n}: ${v}`).join('\n')
      )}">` +
      `<span class="tree-val-n">${vals.length} variants</span>` +
      `<span class="tree-val-v mono">${bytes} bytes each</span></span>`
    );
  }
  if (vals.every(([n]) => treeIsNumericName(n))) {
    // numbers in their DATEN unit, decimal by default
    const uniq = [...new Set(vals.map(([, v]) => String(v)))].sort(
      (a, b) => parseInt(a, 16) - parseInt(b, 16)
    );
    const tag =
      f && f.dir ? 'property' : uniq.length === 1 ? 'default' : 'value';
    return (
      `<span class="tree-val"><span class="tree-val-n">${tag}</span>` +
      uniq
        .map((v) => {
          const { text, tip } = treeFmt(v, f);
          return (
            `<span class="tree-val-v mono"${tip ? ` title="${tip}"` : ''}>` +
            `${esc(text)}</span>`
          );
        })
        .join('') +
      `</span>`
    );
  }
  // names that all hold one byte fold into one chip
  const uniqV = [...new Set(vals.map(([, v]) => String(v).toLowerCase()))];
  if (
    uniqV.length === 1 &&
    vals.length > 1 &&
    String(vals[0][1]).length <= TREE_BYTE_HEX_MAX
  ) {
    return (
      `<span class="tree-val">` +
      `<span class="tree-val-n">${esc(vals.map(([n]) => label(n)).join(' / '))}</span>` +
      `<span class="tree-val-v mono">0x${esc(vals[0][1])}</span></span>`
    );
  }
  return vals
    .map(([n, v]) => {
      const big = typeof v === 'string' && v.length > TREE_BYTE_HEX_MAX;
      return (
        `<span class="tree-val"${big ? ` title="${esc(v)}"` : ''}>` +
        `<span class="tree-val-n">${esc(label(n))}</span>` +
        `<span class="tree-val-v mono">` +
        `${big ? `${String(v).length / 2} bytes` : '0x' + esc(v)}</span></span>`
      );
    })
    .join('');
}

/**
 * Render a function's values: pickable chips for a read choice, else read-only.
 * @param {Array<[string, string]>} vals
 * @param {(name: string) => string} label - keyword labeller
 * @param {string} fkey - "sgbd:name"
 * @param {Map<string, FunctionState>|null} state
 * @param {DatenField|null|undefined} f
 * @returns {string} HTML
 */
function treeValues(vals, label, fkey, state, f) {
  if (!vals.length) return '<span class="ink-faint">—</span>';
  let opts = treeOptions(vals);
  const numeric = treeNumericField(vals);
  // a single-value numeric field still takes a typed byte
  if (!opts.length && numeric && state && state.has(fkey)) {
    opts = [...new Set(vals.map(([, v]) => String(v).toLowerCase()))].map(
      (v) => /** @type {TreeOption} */ ([String(parseInt(v, 16)), v, true])
    );
  }
  if (!(opts.length && state && state.has(fkey))) {
    return treeStaticValues(vals, label, f);
  }
  const s = state.get(fkey);
  // unread: options for reference only
  if (s.current == null) {
    return (
      `<div class="tree-unread">not read from the car</div>` +
      treeStaticValues(vals, label, f)
    );
  }
  // not coding data: show the value, never write it
  if (s.locked) {
    const held = vals.find(
      ([, v]) => String(v).toLowerCase() === String(s.current).toLowerCase()
    );
    return (
      `<div class="tree-unread">manufacturer or reserved data, not coding ` +
      `data: the car holds 0x${esc(s.current)}` +
      `${held ? ` (${esc(label(held[0]))})` : ''}</div>` +
      treeStaticValues(vals, label, f)
    );
  }
  const sel = s.staged != null ? s.staged : s.current;
  // add a chip for a typed value
  if (
    numeric &&
    sel &&
    !opts.some(([, v]) => v.toLowerCase() === String(sel).toLowerCase())
  ) {
    opts = [
      ...opts,
      /** @type {TreeOption} */ ([
        String(parseInt(sel, 16)),
        String(sel).toLowerCase(),
        true,
      ]),
    ].sort(treeByValue);
  }
  // no free entry on property fields (VIN, date, keys)
  const edit =
    numeric && f && !f.dir
      ? `<button class="tree-opt tree-opt-editbtn" data-edit="1" type="button"
           data-max="${String(vals[0][1]).length > 2 ? 65535 : (f.mask || 255) >> (f.shift || 0)}"
           data-w="${String(vals[0][1]).length}"
           title="Stage any value (expert)">✎ set…</button>`
      : '';
  // options can share a byte: the first in file order is current
  const lc = (x) => String(x == null ? '' : x).toLowerCase();
  const firstAt = (want) => {
    const w = lc(want);
    if (!w) return -1;
    return opts.findIndex(([, v]) => lc(v) === w);
  };
  const selIdx = firstAt(sel);
  const curIdx = firstAt(s.current);
  // a held value with no listed option
  const unlisted =
    curIdx < 0
      ? `<div class="tree-unread">the car holds 0x${esc(s.current)}, ` +
        `which is none of the listed values</div>`
      : '';

  return (
    unlisted +
    `<div class="tree-opts" data-fkey="${esc(fkey)}">` +
    opts
      .map(([n, v, final], oi) => {
        const on = oi === selIdx;
        const isCur = oi === curIdx;
        const { text, tip } = numeric
          ? treeFmt(v, f)
          : { text: '0x' + v, tip: '' };
        const nm = final ? n : numeric ? text : label(n);
        return (
          `<button class="tree-opt${on ? ' sel' : ''}" ` +
          `data-v="${esc(v)}" type="button">` +
          `<span class="tree-opt-n">${esc(nm)}</span>` +
          `<span class="tree-opt-v mono"${tip ? ` title="${tip}"` : ''}>` +
          `0x${esc(v)}</span>` +
          `${isCur ? '<span class="tree-opt-cur">current</span>' : ''}` +
          `</button>`
        );
      })
      .join('') +
    edit +
    `</div>`
  );
}

/**
 * Seed state for one module's functions from its coding image.
 * @param {Map<string, FunctionState>} state - filled in place
 * @param {string} sgbd
 * @param {DatenField[]} fns
 * @param {CodingImage|null|undefined} image
 * @returns {void}
 */
function seedState(state, sgbd, fns, image) {
  for (const f of fns) {
    const vals = f.values || [];
    // numeric fields too, for typed entry
    if (!treeOptions(vals).length && !treeNumericField(vals)) continue;
    state.set(`${sgbd}:${f.name}`, {
      current: codingImageValue(f, image),
      staged: null,
      locked: !!(fns.codingLocked && fns.codingLocked.has(f.name)),
    });
  }
}

/**
 * Heading note on how many functions were not read, and why.
 * @param {Map<string, FunctionState>} state
 * @param {{sgbd: string, fns: DatenField[], source?: {route: string|null, why?: string}|null}} m
 * @returns {string} '' when all was read
 */
function treeReadNote(state, m) {
  let total = 0;
  let unread = 0;
  for (const f of m.fns) {
    const s = state.get(`${m.sgbd}:${f.name}`);
    if (!s) continue;
    total++;
    if (s.current == null) unread++;
  }
  if (!unread) return '';
  const why =
    m.source && m.source.why
      ? ` (${m.source.why})`
      : m.source && m.source.route === 'blob'
        ? ' (only its first coding block is read)'
        : '';
  return unread === total
    ? ` · not read${esc(why)}`
    : ` · ${unread} of ${total} not read${esc(why)}`;
}

/**
 * Ask for a typed value (decimal or 0x hex), mask it, and stage it.
 * @param {HTMLElement} opt - the ✎ chip
 * @param {FunctionState} s - mutated
 * @param {() => void} draw
 * @returns {void}
 */
function treeEditPrompt(opt, s, draw) {
  const max = parseInt(opt.dataset.max || '255', 10);
  const w = parseInt(opt.dataset.w || '2', 10);
  inputDialog({
    title: 'Set value',
    body:
      `Any value 0–${max} can be staged. Only values BMW shipped are ` +
      `proven on real cars — a hand-typed one is on you.`,
    kind: 'text',
    example: String(max),
    confirmLabel: 'Stage',
  }).then((val) => {
    if (val == null || String(val).trim() === '') return;
    const t = String(val).trim().toLowerCase();
    const n = t.startsWith('0x') ? parseInt(t.slice(2), 16) : parseInt(t, 10);
    if (!Number.isFinite(n) || n < 0 || n > max) return;
    const hex = n.toString(16).padStart(w, '0');
    s.staged = hex === String(s.current).toLowerCase() ? null : hex;
    draw();
  });
}

/**
 * Chip click: stage the option, or open the ✎ prompt.
 * @param {Event} e
 * @param {Map<string, FunctionState>} state
 * @param {() => void} draw
 * @returns {void}
 */
function treeOptionClick(e, state, draw) {
  const opt = /** @type {HTMLElement} */ (e.target).closest('.tree-opt');
  if (!opt) return;
  const wrap = opt.closest('.tree-opts');
  const fkey = wrap && wrap.dataset.fkey;
  const s = fkey && state.get(fkey);
  if (!s) return;
  if (opt.dataset.edit != null) {
    treeEditPrompt(opt, s, draw);
    return;
  }
  const v = opt.dataset.v;
  s.staged =
    String(v).toLowerCase() === String(s.current).toLowerCase() ? null : v;
  draw();
}

/**
 * The staged-dot marker for a function header.
 * @param {Map<string, FunctionState>} state
 * @param {string} fkey - "sgbd:name"
 * @returns {string} HTML, '' when nothing is staged
 */
function treeStagedDot(state, fkey) {
  return state.has(fkey) && state.get(fkey).staged != null
    ? '<span class="tree-staged-dot"></span>'
    : '';
}

/**
 * How many functions have a staged change.
 * @param {Map<string, FunctionState>} state
 * @returns {number}
 */
function treeStagedCount(state) {
  return [...state.values()].filter((s) => s.staged != null).length;
}

// Shared with the other coding screens.
if (typeof window !== 'undefined') {
  window.treeIsNumericName = treeIsNumericName;
  window.treeNumericField = treeNumericField;
  window.treeOptions = treeOptions;
  window.treeFmt = treeFmt;
  window.treeValues = treeValues;
  window.seedState = seedState;
  window.treeReadNote = treeReadNote;
  window.treeEditPrompt = treeEditPrompt;
  window.treeOptionClick = treeOptionClick;
  window.treeStagedDot = treeStagedDot;
  window.treeStagedCount = treeStagedCount;
}
