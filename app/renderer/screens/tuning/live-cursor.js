/**
 * @file Tuning screen, live cursor: lights the table cell the DME is
 * reading now, from its axis variables read off the car.
 *
 * - Refreshes run one at a time and always give way to an edit.
 */
/* exported tnPacketLent, tnLivePlan, tnLiveLineBusy, tnLiveCursorAttach, tnLiveCursorDetach, tnLiveCursorReplan */

const TN_CURSOR_REST_MS = 200;
/** Recheck interval while an edit is on the wire. */
const TN_CURSOR_YIELD_MS = 150;
/** Pause after a failed read or when nothing can be shown. */
const TN_CURSOR_BACKOFF_MS = 1500;
/** How long after an edit the cursor slows down. */
const TN_CURSOR_EDIT_QUIET_MS = 4000;
const TN_CURSOR_EDIT_REST_MS = 800;
/** Age after which a position is greyed. */
const TN_CURSOR_STALE_MS = 1500;

/** The table dialog the cursor follows, and its timer. */
const tnCursor = { m: null, timer: null };

/**
 * Per-axis cache of break point locations and value formatter.
 * @type {WeakMap<XdfAxis, {specs:object[], top:number, show:(raw:number)=>string}|null>}
 */
const tnCursorAxes = new WeakMap();

/**
 * An axis's break points as stored unsigned values (as the DME compares
 * them), read fresh each time.
 * @param {TableModal} m
 * @param {XdfAxis|undefined} axis
 * @param {number} count
 * @returns {{first:number, points:number[], units:string, show:(raw:number)=>string}|null}
 *   null when the axis has no address in the calibration
 */
function tnLiveCursorAxis(m, axis, count) {
  if (!axis || !axis.embed || !axis.embed.address) return null;
  let fixed = tnCursorAxes.get(axis);
  if (fixed === undefined || (fixed && fixed.specs.length !== count)) {
    fixed = null;
    const spec = window.XDF.resolveEmbedded(
      axis.embed,
      m.h.baseOffset,
      m.h.defaults
    );
    if (spec.address >= TN_CAL_START && spec.address < TN_CAL_END) {
      const bytes = Math.max(1, Math.ceil(spec.sizeBits / 8));
      let convert = (v) => v;
      try {
        convert = window.XDF.compileMath(axis.mathEquation);
      } catch (e) {
        /* shown as stored */
      }
      const dp =
        axis.decimalpl != null ? axis.decimalpl : m.h.defaults.sigdigits;
      fixed = {
        specs: Array.from({ length: count }, (_, i) =>
          Object.assign({}, spec, { address: spec.address + i * bytes })
        ),
        top: 2 ** (8 * bytes),
        show: (raw) => fmtNum(convert(raw), dp),
      };
    }
    tnCursorAxes.set(axis, fixed);
  }
  if (!fixed) return null;
  const points = fixed.specs.map((spec) => {
    const raw = window.XDF.readScalar(tuningState.bin, spec);
    return raw == null ? NaN : raw < 0 ? raw + fixed.top : raw;
  });
  return {
    first: fixed.specs[0].address - TN_CAL_START,
    points,
    units: axis.units || '',
    show: fixed.show,
  };
}

/**
 * The variable per axis (x, then y) and how to fetch them; once per dialog.
 * @param {TableModal} m
 * @returns {{inputs:Array<CursorInput|null>, reads:Array<{address:number,length:number}>,
 *   pieces:Array<{address:number,size:number}>, packet:LiveTune|false|undefined}}
 */
function tnLiveCursorPlan(m) {
  if (m.cursorPlan) return m.cursorPlan;
  let inputs = [null, null];
  const range = tnItemByteRange(m.item);
  if (range && typeof MS45_CURSOR_MAP !== 'undefined') {
    const x = tnLiveCursorAxis(m, m.t.x, m.t.cols);
    const y = tnLiveCursorAxis(m, m.t.y, m.t.rows);
    inputs = ltCursorInputs(MS45_CURSOR_MAP, range.start - TN_CAL_START, [
      x && m.t.cols > 1 ? x.first : null,
      y && m.t.rows > 1 ? y.first : null,
    ]);
  }
  // The gauges' variables are fetched alongside.
  const wanted = inputs
    .filter(Boolean)
    .map((v) => ({ address: v.address, size: v.size }));
  if (typeof tnGaugesPieces === 'function') wanted.push(...tnGaugesPieces());
  m.cursorPlan = Object.assign({ inputs }, tnLivePlan(wanted));
  return m.cursorPlan;
}

/**
 * How to fetch variables: as one DME packet led by a canary, or as reads
 * by address.
 * @param {Array<{address:number, size:number}>} wanted
 * @returns {{reads:Array<{address:number,length:number}>,
 *   pieces:Array<{address:number,size:number}>, packet:LiveTune|false|undefined}}
 *   `packet`: the connection it is defined on, false if refused, undefined if not yet defined
 */
function tnLivePlan(wanted) {
  const pieces = wanted.length
    ? [{ address: LT_CURSOR_CANARY.address, size: LT_CURSOR_CANARY.size }]
    : [];
  for (const v of wanted)
    if (!pieces.some((p) => p.address === v.address && p.size === v.size))
      pieces.push(v);
  return { reads: ltCursorReads(wanted), pieces, packet: undefined };
}

/**
 * Whether an edit is being sent or queued; other reads wait.
 * @returns {boolean}
 */
function tnLiveLineBusy() {
  return tnLive.busy || tnLive.pumping || tnLive.pending.size > 0;
}

/**
 * Whether the DME runs the program the variable map is for; once per connection.
 * @param {LiveTune} lt
 * @returns {Promise<boolean>}
 */
async function tnLiveCursorKnows(lt) {
  if (lt.cursorKnown === undefined) {
    const id = await lt.readFlash(
      LT_PROGRAM_AT,
      MS45_CURSOR_MAP.program.length
    );
    lt.cursorKnown = String.fromCharCode(...id) === MS45_CURSOR_MAP.program;
  }
  return lt.cursorKnown;
}

/**
 * Shade the cells the DME is reading between, by interpolation share.
 * @param {TableModal} m
 * @param {{col:{index:number,edge:number}|null, row:{index:number,edge:number}|null,
 *   readouts:Array<{label:string, value:string}>, guessed:boolean,
 *   title:string}|null} at - null lights nothing; a null axis lights its whole line
 * @param {string} [note] - shown when nothing is lit
 * @returns {void}
 */
function tnLiveCursorDraw(m, at, note) {
  const cur = m.cursor;
  for (const el of cur.lit) {
    el.classList.remove('tn-cell-live', 'tn-cell-near', 'tn-cell-deep');
    el.style.removeProperty('--live-w');
  }
  cur.lit = [];
  cur.info.classList.remove('stale');
  cur.shown = !!(at && (at.col || at.row));
  cur.pos = cur.shown ? { col: at.col, row: at.row } : null;
  // Redraw the 3D window only when the point moved.
  const where = cur.pos
    ? [cur.pos.col, cur.pos.row]
        .map((p) => (p ? p.index.toFixed(3) : '-'))
        .join(',')
    : '';
  if (where !== cur.where && typeof tnSurfaceRequest === 'function')
    tnSurfaceRequest(m);
  cur.where = where;
  if (!cur.shown) {
    cur.info.hidden = !note;
    cur.info.innerHTML = note
      ? `<span class="tn-cursor-note">${esc(note)}</span>`
      : '';
    cur.info.title = '';
    return;
  }
  const light = (el, cls) => {
    if (!el) return;
    el.classList.add(cls);
    cur.lit.push(el);
  };
  const all = (n) => Array.from({ length: n }, (_, i) => i);
  const cols = at.col
    ? [Math.round(at.col.index)]
    : m.t.cols > 1
      ? all(m.t.cols)
      : [0];
  const rows = at.row
    ? [Math.round(at.row.index)]
    : m.t.rows > 1
      ? all(m.t.rows)
      : [0];
  // Darker for a larger share.
  const shade = (el, w) => {
    if (!el) return;
    const a = 0.15 + 0.7 * w;
    el.style.setProperty('--live-w', a.toFixed(2));
    light(el, 'tn-cell-near');
    if (a > 0.5) el.classList.add('tn-cell-deep'); // too dark for dark figures
  };
  if (at.col && at.row) {
    const c0 = Math.floor(at.col.index);
    const r0 = Math.floor(at.row.index);
    const fc = at.col.index - c0;
    const fr = at.row.index - r0;
    for (const [r, c, w] of [
      [r0, c0, (1 - fr) * (1 - fc)],
      [r0, c0 + 1, (1 - fr) * fc],
      [r0 + 1, c0, fr * (1 - fc)],
      [r0 + 1, c0 + 1, fr * fc],
    ]) {
      if (w < 0.02) continue;
      const el = cur.cells[r] && cur.cells[r][c] && cur.cells[r][c].firstChild;
      shade(el, w);
      if (el && r === rows[0] && c === cols[0])
        el.classList.add('tn-cell-live');
    }
  } else {
    // One axis unknown: light the whole line.
    for (const r of rows)
      for (const c of cols) {
        shade(cur.cells[r][c].firstChild, 0.5);
        cur.cells[r][c].firstChild.classList.add('tn-cell-live');
      }
  }
  cur.info.hidden = false;
  cur.info.innerHTML =
    `<span class="tn-cursor-tag">${at.guessed ? 'LIVE ≈' : 'LIVE'}</span>` +
    at.readouts
      .map(
        (r) =>
          `<span class="tn-cursor-read"><i>${esc(r.label)}</i><b>${esc(r.value)}</b></span>`
      )
      .join('');
  cur.info.title = at.title;
}

/**
 * Whether data logging holds the DME's one packet; if so, wait.
 * @returns {boolean}
 */
function tnPacketLent() {
  return typeof logPacket !== 'undefined' && !!logPacket.active;
}

/**
 * Fetch the variables via the DME packet (redefined when lost), else by address.
 * @param {ReturnType<typeof tnLiveCursorPlan>} plan
 * @param {LiveTune} lt
 * @returns {Promise<Array<{address:number, bytes:Uint8Array}>>}
 */
async function tnLiveCursorFetch(plan, lt) {
  const total = plan.pieces.reduce((n, p) => n + p.size, 0);
  if (plan.packet !== false && plan.packet !== lt)
    plan.packet = (await lt.definePacket(plan.pieces)) ? lt : false;
  if (plan.packet === lt) {
    const bytes = await lt.readPacket();
    if (
      bytes &&
      bytes.length === total &&
      LT_CURSOR_CANARY.bytes.every((b, i) => bytes[i] === b)
    ) {
      let at = 0;
      return plan.pieces.map((p) => {
        const piece = {
          address: p.address,
          bytes: bytes.slice(at, at + p.size),
        };
        at += p.size;
        return piece;
      });
    }
    plan.packet = undefined; // lost: define again next time
  }
  const blocks = [];
  for (const r of plan.reads)
    blocks.push({
      address: r.address,
      bytes: await lt.readMemory(r.address, r.length),
    });
  return blocks;
}

/**
 * Read the table's variables off the car and light the cell.
 * @param {TableModal} m
 * @param {LiveTune} lt
 * @returns {Promise<boolean>} false when there is nothing to follow
 */
async function tnLiveCursorRefresh(m, lt) {
  if (!(await tnLiveCursorKnows(lt))) {
    tnLiveCursorDraw(
      m,
      null,
      'no live position: this ECU runs a program it is not mapped for'
    );
    return false;
  }
  const plan = tnLiveCursorPlan(m);
  if (!plan.reads.length) {
    tnLiveCursorDraw(m, null, 'no live position for this table');
    return false;
  }
  const blocks = await tnLiveCursorFetch(plan, lt);
  if (tnCursor.m !== m) return false; // closed meanwhile
  if (typeof tnGaugesUpdate === 'function') tnGaugesUpdate(blocks);
  if (!plan.inputs.some(Boolean)) {
    // The gauges still need the reads.
    tnLiveCursorDraw(m, null, 'no live position for this table');
    return true;
  }

  const axes = [
    tnLiveCursorAxis(m, m.t.x, m.t.cols),
    tnLiveCursorAxis(m, m.t.y, m.t.rows),
  ];
  const readouts = [];
  const names = [];
  const pos = plan.inputs.map((input, i) => {
    if (!input || !axes[i]) return null;
    const raw = ltCursorValue(input, blocks);
    if (raw == null) return null;
    // The DME compares unsigned.
    const p = ltAxisPosition(raw < 0 ? raw + 2 ** 32 : raw, axes[i].points);
    if (!p) return null;
    readouts.push({
      label: axes[i].units || (i ? 'row' : 'column'),
      value: axes[i].show(raw),
    });
    names.push(
      `${i ? 'row' : 'column'} axis: ${input.name || 'RAM'} at 0x${input.address.toString(16).toUpperCase()}`
    );
    return p;
  });
  const [col, row] = pos;
  if (typeof tnCorrectSample === 'function')
    tnCorrectSample(m, col, row, blocks);
  const whole = (m.t.cols === 1 || col) && (m.t.rows === 1 || row);
  if (whole) {
    const v = ltCursorCell(m.t.cells, row ? row.index : 0, col ? col.index : 0);
    if (v != null)
      readouts.push({ label: m.t.z.units || 'value', value: fmtNum(v, m.dp) });
  }
  const guessed = plan.inputs.some((v) => v && v.guessed);
  tnLiveCursorDraw(m, {
    col,
    row,
    readouts,
    guessed,
    title:
      names.join('\n') +
      (guessed
        ? '\nThis table was not seen running when the variables were traced; the position is taken from its axes.'
        : ''),
  });
  m.cursor.at = Date.now();
  return true;
}

/**
 * One cursor turn: refresh if the line is free, then reschedule.
 * @returns {Promise<void>}
 */
async function tnLiveCursorTick() {
  const m = tnCursor.m;
  if (!m) return;
  let wait = TN_CURSOR_REST_MS;
  try {
    const lt = tnLive.armed ? tnLive.lt : null;
    if (!lt) {
      tnLiveCursorDraw(m, null);
      wait = TN_CURSOR_BACKOFF_MS;
    } else if (
      (typeof document !== 'undefined' && document.hidden) ||
      tnPacketLent()
    ) {
      wait = TN_CURSOR_BACKOFF_MS;
    } else if (tnLiveLineBusy()) {
      wait = TN_CURSOR_YIELD_MS; // edits go first
    } else if (!(await tnLiveCursorRefresh(m, lt))) {
      wait = TN_CURSOR_BACKOFF_MS;
    } else if (Date.now() - (tnLive.editedAt || 0) < TN_CURSOR_EDIT_QUIET_MS) {
      wait = TN_CURSOR_EDIT_REST_MS;
    }
  } catch (e) {
    // Only the edit path declares the link lost.
    wait = TN_CURSOR_BACKOFF_MS;
  }
  if (tnCursor.m !== m) return;
  const stale = m.cursor.shown && Date.now() - m.cursor.at > TN_CURSOR_STALE_MS;
  m.cursor.info.classList.toggle('stale', stale);
  tnCursor.timer = setTimeout(tnLiveCursorTick, wait);
}

/**
 * Rebuild the fetch plan on the next refresh (the wanted variables changed).
 * @returns {void}
 */
function tnLiveCursorReplan() {
  if (tnCursor.m) tnCursor.m.cursorPlan = null;
}

/**
 * Start following a table dialog.
 * @param {TableModal} m
 * @returns {void}
 */
function tnLiveCursorAttach(m) {
  tnLiveCursorDetach(tnCursor.m);
  // Figures kept but hidden; the shading is the display.
  const info = document.createElement('div');
  info.hidden = true;
  const cells = [];
  for (const inp of m.gridWrap.querySelectorAll('.tn-cell')) {
    const r = +inp.dataset.r;
    (cells[r] = cells[r] || [])[+inp.dataset.c] = inp.parentElement;
  }
  m.cursor = {
    info,
    cells,
    lit: [],
    shown: false,
    pos: null,
    where: '',
    at: 0,
  };
  tnCursor.m = m;
  tnCursor.timer = setTimeout(tnLiveCursorTick, 0);
}

/**
 * Stop following a closing dialog.
 * @param {TableModal|null} m
 * @returns {void}
 */
function tnLiveCursorDetach(m) {
  if (!m || tnCursor.m !== m) return;
  // Clear the packet: other jobs read whatever was defined last.
  const lt = m.cursorPlan && m.cursorPlan.packet;
  if (lt && lt === tnLive.lt) lt.clearPacket().catch(() => {});
  clearTimeout(tnCursor.timer);
  tnCursor.m = null;
  tnCursor.timer = null;
}
