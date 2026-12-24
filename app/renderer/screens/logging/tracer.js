/**
 * @file Replay's Map view: a tune table from Tuning, with the run's time (or
 * another reading's mean) per cell and its path across the table.
 */
/* exported logTracerReady, logTracerRestore, logTracerRemembered, logTracerRemember, logTracerTables, logTracerDecode, logTracerMatch, logTracerBins, logTracerRender, LOG_TRACER_STEP_MAX_MS */

/** Longest sample gap counted as time in a cell. */
const LOG_TRACER_STEP_MAX_MS = 2000;

/**
 * The Tuning screen's loaded definition and image, or null.
 * @returns {{def: Object, bin: Uint8Array, header: Object}|null}
 */
function logTracerReady() {
  if (typeof tuningState === 'undefined') return null;
  const { def, bin } = tuningState;
  if (!def || !def.items || !def.header || !bin || !bin.length) return null;
  return { def, bin, header: def.header };
}

/**
 * Restore Tuning's saved session when that screen has not been opened.
 * @returns {Promise<boolean>} whether a tune is now loaded
 */
async function logTracerRestore() {
  if (logTracerReady()) return true;
  if (
    typeof tuningState === 'undefined' ||
    typeof TuningStore === 'undefined' ||
    typeof window.XDF === 'undefined' ||
    tuningState.bin ||
    tuningState.def
  )
    return false;
  let rec;
  try {
    rec = await TuningStore.loadSession();
  } catch (e) {
    return false;
  }
  if (!rec || !rec.bin || !rec.defText) return false;
  try {
    tuningState.def = window.XDF.parseXdf(rec.defText);
  } catch (e) {
    return false;
  }
  // the same fields Tuning restores
  tuningState.bin = rec.bin;
  tuningState.orig = rec.orig || rec.bin.slice();
  tuningState.fileName = rec.fileName || 'firmware.bin';
  tuningState.defText = rec.defText;
  tuningState.defName = rec.defName || 'definition.xdf';
  tuningState.filter = rec.filter || '';
  tuningState.coverOn = rec.coverOn !== false;
  tuningState.kinds = rec.kinds && rec.kinds.length ? new Set(rec.kinds) : null;
  tuningState.openCats = rec.openCats ? new Set(rec.openCats) : null;
  tuningState.history = Array.isArray(rec.history) ? rec.history : [];
  tuningState.redo = Array.isArray(rec.redo) ? rec.redo : [];
  return !!logTracerReady();
}

/** Storage key for the readings picked for each table's axes. */
const LOG_TRACER_PICKS_KEY = 'bmweb.logging.map.axes';

/**
 * The series keys last picked for a table's axes.
 * @param {number|null} offset - the table's calibration offset
 * @returns {{x?: string, y?: string}}
 */
function logTracerRemembered(offset) {
  if (offset == null) return {};
  try {
    const all = JSON.parse(localStorage.getItem(LOG_TRACER_PICKS_KEY) || '{}');
    return all[offset.toString(16)] || {};
  } catch (e) {
    return {};
  }
}

/**
 * Remember a pick for a table's axis.
 * @param {number|null} offset
 * @param {'x'|'y'} which
 * @param {string|null} key - null to forget
 * @returns {void}
 */
function logTracerRemember(offset, which, key) {
  if (offset == null) return;
  try {
    const all = JSON.parse(localStorage.getItem(LOG_TRACER_PICKS_KEY) || '{}');
    const id = offset.toString(16);
    all[id] = all[id] || {};
    if (key) all[id][which] = key;
    else delete all[id][which];
    localStorage.setItem(LOG_TRACER_PICKS_KEY, JSON.stringify(all));
  } catch (e) {
    /* no storage: not remembered */
  }
}

/**
 * The tables with an axis read from the image, under Comfort names where known.
 * @param {Object} def - the loaded definition
 * @returns {Array<{item: Object, label: string}>}
 */
function logTracerTables(def) {
  const labels = new Map();
  const comfort =
    typeof tnComfortFor === 'function' ? tnComfortFor(def) : def.comfortList;
  if (comfort)
    for (const g of comfort)
      for (const s of g.subjects)
        for (const r of s.rows) labels.set(r.item, r.label);
  const out = [];
  for (const it of def.items) {
    if (it.kind !== 'table' || !it.axes) continue;
    const sized = it.axes.some(
      (a) => (a.id === 'x' || a.id === 'y') && a.embed && a.embed.address
    );
    if (!sized) continue;
    out.push({ item: it, label: labels.get(it) || it.title || '' });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * One axis: numeric break points, calibration offset of the first, units, name.
 * @param {Object|undefined} axis
 * @param {number} count
 * @param {Object} header
 * @returns {{points: number[], first: number|null, units: string, title: string}|null}
 */
function logTracerAxis(axis, count, header) {
  if (!axis || count <= 1) return null;
  const labels =
    typeof tnAxisLabels === 'function'
      ? tnAxisLabels(axis, count, header)
      : new Array(count).fill(null);
  const points = labels.map((l) => {
    const n = parseFloat(String(l == null ? '' : l).replace(',', '.'));
    return Number.isFinite(n) ? n : NaN;
  });
  let first = null;
  if (axis.embed && axis.embed.address && typeof TN_CAL_START !== 'undefined') {
    const spec = window.XDF.resolveEmbedded(
      axis.embed,
      header.baseOffset,
      header.defaults
    );
    first = spec.address - TN_CAL_START;
  }
  return {
    points,
    first,
    units: axis.units || '',
    title: axis.title || axis.id || '',
  };
}

/**
 * A table decoded for tracing.
 * @param {Object} item - the table
 * @returns {{rows: number, cols: number, cells: Array<Array<number|null>>,
 *   offset: number|null, dp: number, units: string, x: Object|null, y: Object|null}|null}
 */
function logTracerDecode(item) {
  const ready = logTracerReady();
  if (!ready) return null;
  const t = window.XDF.decodeTable(item, ready.bin, ready.header);
  if (!t) return null;
  const range =
    typeof tnItemByteRange === 'function' ? tnItemByteRange(item) : null;
  return {
    rows: t.rows,
    cols: t.cols,
    cells: t.cells,
    offset:
      range && typeof TN_CAL_START !== 'undefined'
        ? range.start - TN_CAL_START
        : null,
    dp: t.z && t.z.decimalpl != null ? t.z.decimalpl : 2,
    units: (t.z && t.z.units) || '',
    x: logTracerAxis(t.x, t.cols, ready.header),
    y: logTracerAxis(t.y, t.rows, ready.header),
  };
}

/** Fallback axis matches: [axis units, axis name, reading label]. */
const LOG_TRACER_GUESSES = [
  [/rpm|1\/min|min-1/i, /./, /engine speed|drehzahl/i],
  [/%/, /load|last|\brl\b|fuel/i, /engine load/i],
  [/%/, /pedal|pwg|accel/i, /accelerator pedal/i],
  [/°|deg/i, /throttle|dk\b|drossel/i, /throttle position/i],
  [/°c|grad/i, /cool|tmot|water|motor/i, /^coolant/i],
  [/°c|grad/i, /oil|toel/i, /^oil/i],
  [/°c|grad/i, /air|tans|intake|ansaug/i, /intake air/i],
  [/km\/h|kmh/i, /./, /vehicle speed/i],
  [/mg|kg\/h/i, /air|luft|rl\b/i, /air per stroke|air mass/i],
  [/hpa|mbar|kpa/i, /./, /manifold pressure|ambient pressure/i],
  [/\bv\b/i, /batt|ubat|volt/i, /battery voltage/i],
  [/ms/i, /inj|ti\b|einspritz/i, /injection time/i],
];

/**
 * Match each axis to a run reading, by the DME's cursor map or else by units and name.
 * @param {ReturnType<typeof logTracerDecode>} d
 * @param {{series: Array<{label: string, key: string, unit: string}>}} log
 * @returns {{x: number, y: number}} series indexes, -1 when unmatched
 */
function logTracerMatch(d, log) {
  const byKey = new Map(log.series.map((s, i) => [s.key, i]));
  const traced = [-1, -1];
  if (
    d.offset != null &&
    typeof MS45_CURSOR_MAP !== 'undefined' &&
    typeof MS45_VALUE_MAP !== 'undefined' &&
    typeof ltCursorInputs === 'function'
  ) {
    const inputs = ltCursorInputs(MS45_CURSOR_MAP, d.offset, [
      d.x ? d.x.first : null,
      d.y ? d.y.first : null,
    ]);
    inputs.forEach((v, k) => {
      if (!v) return;
      for (const [id, spec] of Object.entries(MS45_VALUE_MAP.values)) {
        if (spec[0] !== v.address) continue;
        const key = `MW${Number(id).toString(16).toUpperCase().padStart(4, '0')}_WERT`;
        if (byKey.has(key)) {
          traced[k] = byKey.get(key);
          return;
        }
      }
    });
  }
  const guess = (axis) => {
    if (!axis) return -1;
    for (const [units, title, label] of LOG_TRACER_GUESSES) {
      if (!units.test(axis.units) || !title.test(axis.title)) continue;
      const i = log.series.findIndex((s) => label.test(s.label));
      if (i >= 0) return i;
    }
    return -1;
  };
  return {
    x: traced[0] >= 0 ? traced[0] : guess(d.x),
    y: traced[1] >= 0 ? traced[1] : guess(d.y),
  };
}

/**
 * Reads a series along rising times.
 * @param {{t: number[], v: number[]}} s
 * @returns {(t: number, prev: number) => number|null} the latest value at `t`;
 *   null when not sampled yet, or neither lately nor since `prev`
 */
function logTracerReader(s) {
  let k = -1;
  return (t, prev) => {
    while (k + 1 < s.t.length && s.t[k + 1] <= t) k++;
    if (k < 0) return null;
    const held = t - s.t[k] <= LOG_TRACER_STEP_MAX_MS || s.t[k] > prev;
    return held ? s.v[k] : null;
  };
}

/**
 * The run binned over the table: time per cell, a reading's mean, and the path.
 * @param {{series: Array<{t: number[], v: number[]}>}} log
 * @param {{rows: number, cols: number, x: {points: number[]}|null, y: {points: number[]}|null}} d
 * @param {number} xi - column series, -1 for none
 * @param {number} yi - row series, -1 for none
 * @param {number} zi - series to average, -1 for dwell only
 * @param {number} from
 * @param {number} to
 * @returns {{dwell: Float64Array, mean: Float64Array|null, total: number,
 *   path: Array<{col: number, row: number, t: number}>}|null}
 *   row-major arrays; null when neither axis has a reading
 */
function logTracerBins(log, d, xi, yi, zi, from, to) {
  const xs = xi >= 0 ? log.series[xi] : null;
  const ys = yi >= 0 ? log.series[yi] : null;
  const lead = xs || ys;
  if (!lead) return null;
  const n = d.rows * d.cols;
  const dwell = new Float64Array(n);
  const sum = zi >= 0 ? new Float64Array(n) : null;
  const weight = zi >= 0 ? new Float64Array(n) : null;
  const zs = zi >= 0 ? log.series[zi] : null;
  const path = [];
  let total = 0;
  const readX = xs && logTracerReader(xs);
  const readY = ys && logTracerReader(ys);
  const readZ = zs && logTracerReader(zs);
  const place = (axis, v, count) => {
    if (count <= 1 || !axis) return 0;
    const p = ltAxisPosition(v, axis.points);
    return p ? Math.min(count - 1, Math.max(0, p.index)) : null;
  };
  for (let k = 0; k < lead.t.length; k++) {
    const t = lead.t[k];
    if (t < from || t > to) continue;
    const next = k + 1 < lead.t.length ? lead.t[k + 1] : t;
    const dt = Math.min(LOG_TRACER_STEP_MAX_MS, Math.max(0, next - t)) / 1000;
    const prev = k ? lead.t[k - 1] : -Infinity;
    const col = xs ? place(d.x, readX(t, prev), d.cols) : 0;
    const row = ys ? place(d.y, readY(t, prev), d.rows) : 0;
    if (col == null || row == null) continue;
    path.push({ col, row, t });
    const cell = Math.round(row) * d.cols + Math.round(col);
    dwell[cell] += dt;
    total += dt;
    if (zs) {
      const z = readZ(t, prev);
      if (z != null && Number.isFinite(z)) {
        sum[cell] += z * dt;
        weight[cell] += dt;
      }
    }
  }
  let mean = null;
  if (sum) {
    mean = new Float64Array(n);
    for (let i = 0; i < n; i++)
      mean[i] = weight[i] > 0 ? sum[i] / weight[i] : NaN;
  }
  return { dwell, mean, total, path };
}

/**
 * Draw the table with per-cell badges and the run's path on an overlay; the
 * grid is built once per table.
 * @param {HTMLElement} host - the map pane
 * @param {ReturnType<typeof logTracerDecode>} d
 * @param {ReturnType<typeof logTracerBins>} bins
 * @param {{viewFrom: number, viewTo: number, cursor: number, mean: boolean,
 *   fmt: (v: number) => string, onCell?: (row: number, col: number) => void}} o
 * @returns {void}
 */
function logTracerRender(host, d, bins, o) {
  let table = host.querySelector('table');
  let overlay = host.querySelector('canvas');
  if (!table || host.dataset.for !== String(d.offset)) {
    host.innerHTML = '';
    table = document.createElement('table');
    table.className = 'tn-table log-tracer-table';
    const heat = { lo: Infinity, hi: -Infinity };
    for (const row of d.cells)
      for (const v of row)
        if (v != null && Number.isFinite(v)) {
          if (v < heat.lo) heat.lo = v;
          if (v > heat.hi) heat.hi = v;
        }
    const span = heat.hi - heat.lo;
    let html = '<thead><tr><th class="tn-corner">';
    html +=
      (d.y
        ? `<span class="tn-corner-y">${esc(d.y.units || 'y')} ↓</span>`
        : '') +
      (d.x
        ? `<span class="tn-corner-x">${esc(d.x.units || 'x')} →</span>`
        : '');
    html += '</th>';
    for (let c = 0; c < d.cols; c++) {
      const p = d.x ? d.x.points[c] : NaN;
      html += `<th>${Number.isFinite(p) ? esc(o.fmt(p)) : ''}</th>`;
    }
    html += '</tr></thead><tbody>';
    for (let r = 0; r < d.rows; r++) {
      const p = d.y ? d.y.points[r] : NaN;
      html += `<tr><th class="tn-rowhead">${Number.isFinite(p) ? esc(o.fmt(p)) : ''}</th>`;
      for (let c = 0; c < d.cols; c++) {
        const v = d.cells[r] ? d.cells[r][c] : null;
        const ok = v != null && Number.isFinite(v);
        const hc = ok
          ? heatColor(span > 0 ? (v - heat.lo) / span : 0)
          : { bg: '', ink: '' };
        html += `<td data-r="${r}" data-c="${c}"><div class="log-tracer-cell" style="background:${hc.bg};color:${hc.ink}"><span class="log-tracer-v">${ok ? esc(fmtNum(v, d.dp)) : ''}</span><span class="log-tracer-b"></span></div></td>`;
      }
      html += '</tr>';
    }
    html += '</tbody>';
    table.innerHTML = html;
    host.appendChild(table);
    overlay = document.createElement('canvas');
    overlay.className = 'log-tracer-path';
    host.appendChild(overlay);
    host.dataset.for = String(d.offset);
    table.onclick = (e) => {
      const td = e.target.closest('td');
      if (td && o.onCell) o.onCell(Number(td.dataset.r), Number(td.dataset.c));
    };
  }
  let peak = 0;
  let spread = 0;
  if (bins) {
    for (const v of bins.dwell) if (v > peak) peak = v;
    if (bins.mean)
      for (const v of bins.mean)
        if (Number.isFinite(v) && Math.abs(v) > spread) spread = Math.abs(v);
  }
  const cursorCell = (() => {
    if (!bins) return null;
    let last = null;
    for (const p of bins.path) {
      if (p.t > o.cursor) break;
      last = p;
    }
    return last ? { r: Math.round(last.row), c: Math.round(last.col) } : null;
  })();
  for (const td of table.tBodies[0].querySelectorAll('td')) {
    const r = Number(td.dataset.r);
    const c = Number(td.dataset.c);
    const i = r * d.cols + c;
    const cell = td.firstChild;
    const badge = cell.lastChild;
    let text = '';
    let tint = '';
    if (bins && bins.mean) {
      const m = bins.mean[i];
      if (Number.isFinite(m)) {
        const f = spread > 0 ? Math.min(1, Math.abs(m) / spread) : 0;
        tint =
          m >= 0
            ? `rgba(255, 96, 64, ${0.2 + 0.6 * f})`
            : `rgba(80, 150, 255, ${0.2 + 0.6 * f})`;
        text = o.fmt(m);
      }
    } else if (bins && bins.dwell[i] > 0) {
      const f = peak > 0 ? Math.sqrt(bins.dwell[i] / peak) : 0;
      tint = `rgba(255, 255, 255, ${0.15 + 0.45 * f})`;
      text = `${bins.dwell[i].toFixed(bins.dwell[i] < 10 ? 1 : 0)}s`;
    }
    if (badge.textContent !== text) badge.textContent = text;
    cell.style.boxShadow = tint ? `inset 0 0 0 2px ${tint}` : '';
    cell.classList.toggle('log-tracer-off', !!bins && !text);
    td.classList.toggle(
      'log-tracer-here',
      !!cursorCell && cursorCell.r === r && cursorCell.c === c
    );
    td.title = text
      ? bins.mean
        ? `mean ${text} here`
        : `${text} spent here`
      : bins
        ? 'the run was never here'
        : '';
  }
  let legend = host.querySelector('.log-tracer-legend');
  if (!legend) {
    legend = document.createElement('div');
    legend.className = 'log-tracer-legend';
    host.appendChild(legend);
  }
  const text = !bins
    ? 'pick the readings that drive the axes'
    : o.mean
      ? 'cells outlined by the mean of the reading there: red above zero, blue below, stronger with size · click a cell to go to it'
      : 'cells badged with the time spent there, outlined brighter the longer · click a cell to go to it';
  if (legend.textContent !== text) legend.textContent = text;
  // path overlay
  const w = table.offsetWidth;
  const h = table.offsetHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  overlay.style.width = `${w}px`;
  overlay.style.height = `${h}px`;
  if (overlay.width !== Math.round(w * dpr))
    overlay.width = Math.round(w * dpr);
  if (overlay.height !== Math.round(h * dpr))
    overlay.height = Math.round(h * dpr);
  const g = overlay.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!bins || !bins.path.length) return;
  const first = table.tBodies[0].rows[0];
  if (!first || first.cells.length < 2) return;
  const cell0 = first.cells[1];
  const cw = cell0.offsetWidth;
  const ch = cell0.offsetHeight;
  const ox = cell0.offsetLeft;
  const oy = cell0.offsetTop;
  const at = (p) => [ox + (p.col + 0.5) * cw, oy + (p.row + 0.5) * ch];
  g.strokeStyle = 'rgba(255, 255, 255, 0.45)';
  g.lineWidth = 1.25;
  g.lineJoin = 'round';
  g.beginPath();
  let drawn = false;
  let last = null;
  for (const p of bins.path) {
    if (p.t < o.viewFrom || p.t > o.viewTo) continue;
    const [x, y] = at(p);
    if (!drawn) g.moveTo(x, y);
    else g.lineTo(x, y);
    drawn = true;
    if (p.t <= o.cursor) last = p;
  }
  g.stroke();
  if (last) {
    const [x, y] = at(last);
    g.fillStyle = '#ff6040';
    g.beginPath();
    g.arc(x, y, 5, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#fff';
    g.lineWidth = 1.5;
    g.stroke();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LOG_TRACER_STEP_MAX_MS,
    logTracerTables,
    logTracerMatch,
    logTracerBins,
  };
}
