/**
 * @file Data logging's sample store: polled job answers as numbers on a time
 * axis. Non-numeric values are skipped, never logged as 0.
 */

/* exported LOG_CAP_MS, logSeriesKey, logParseNumber, logUnitFor, LogRing,
   LogStore, logCsvHeads, logCsv */

/**
 * History kept per series, by time.
 * @type {number}
 */
const LOG_CAP_MS = 20 * 60 * 1000;

/**
 * The stable id of one logged series.
 * @param {string} sgbd
 * @param {string} job
 * @param {string} key - the result register
 * @returns {string} e.g. "ms450ds0/STATUS_MOTORTEMPERATUR/STAT_MOTORTEMPERATUR_WERT"
 */
function logSeriesKey(sgbd, job, key) {
  return `${String(sgbd).toLowerCase()}/${job}/${key}`;
}

/**
 * Read a leading number out of an EDIABAS result value; a comma is a decimal comma.
 * @param {*} v
 * @returns {number|null} null when not numeric
 */
function logParseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  // bytes and other non-text are payload
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s) return null;
  // hex is payload, not a measurement
  if (/^0x/i.test(s)) return null;
  const m = /^[+-]?(\d+([.,]\d+)?|[.,]\d+)([eE][+-]?\d+)?/.exec(s);
  if (!m) return null;
  // a date, a time, a fraction or a row of hex bytes is not a number
  const rest = s.slice(m[0].length);
  if (/^([.,:]\d|\/)/.test(rest) || /^\s+[0-9A-Fa-f]{2}(\s|$)/.test(rest))
    return null;
  const n = Number(m[0].replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/**
 * A result key's unit: its paired _EINH register, else the text after the number.
 * @param {string} key - the value register
 * @param {Object<string, *>} row - the flattened answer
 * @returns {string} '' when none
 */
function logUnitFor(key, row) {
  const tidy = (u) =>
    typeof normUnit === 'function'
      ? String(normUnit(u) || '').trim()
      : String(u).trim();
  const paired = String(key).replace(/_WERT$/, '_EINH');
  if (paired !== key && row && row[paired] != null) {
    const u = tidy(String(row[paired]).trim());
    // skip placeholder units
    if (u && !/^(kein|none|-|--|0-n)$/i.test(u)) return u;
  }
  const raw = row && row[key] != null ? String(row[key]).trim() : '';
  // the unit must not start with a digit
  const tail = /^[+-]?[\d.,]+(?:[eE][+-]?\d+)?\s*([^\d.,\s].*)$/.exec(raw);
  if (tail) {
    const u = tail[1].trim();
    // a short single word only
    if (u && u.length <= 8 && !/\s/.test(u)) return u;
  }
  return '';
}

/**
 * One series' rolling history in parallel time and value arrays.
 */
class LogRing {
  /**
   * @param {number} [capMs=LOG_CAP_MS] - history to keep, ms
   */
  constructor(capMs = LOG_CAP_MS) {
    /** @type {number[]} Sample times in ms, ascending. */
    this.t = [];
    /** @type {number[]} Sample values. */
    this.v = [];
    /** @type {number} */
    this.capMs = capMs;
    /** @type {string} The unit last seen. */
    this.unit = '';
  }

  /**
   * Append one sample and trim the window.
   * @param {number} t - ms
   * @param {number} v
   * @returns {void}
   */
  push(t, v) {
    this.t.push(t);
    this.v.push(v);
    this.trim(t);
  }

  /**
   * Drop samples older than the cap.
   * @param {number} now - ms
   * @returns {void}
   */
  trim(now) {
    const floor = now - this.capMs;
    let drop = 0;
    while (drop < this.t.length && this.t[drop] < floor) drop++;
    if (drop) {
      this.t.splice(0, drop);
      this.v.splice(0, drop);
    }
  }

  /** @returns {number} */
  get length() {
    return this.t.length;
  }

  /** @returns {number|null} The newest value. */
  last() {
    return this.t.length ? this.v[this.v.length - 1] : null;
  }

  /**
   * The min, max and newest value within a time window.
   * @param {number} from - ms
   * @param {number} to - ms
   * @returns {{min: number, max: number, last: number, n: number}|null} null when empty
   */
  stats(from, to) {
    let min = Infinity;
    let max = -Infinity;
    let last = 0;
    let n = 0;
    for (let i = 0; i < this.t.length; i++) {
      const ts = this.t[i];
      if (ts < from || ts > to) continue;
      const val = this.v[i];
      if (val < min) min = val;
      if (val > max) max = val;
      last = val;
      n++;
    }
    return n ? { min, max, last, n } : null;
  }

  /**
   * The value at or last before an instant.
   * @param {number} t - ms
   * @param {number} [tolMs=2000] - how old a sample may be
   * @returns {number|null} null when nothing is near enough
   */
  at(t, tolMs = 2000) {
    for (let i = this.t.length - 1; i >= 0; i--) {
      if (this.t[i] <= t) return t - this.t[i] <= tolMs ? this.v[i] : null;
    }
    return null;
  }

  /**
   * Forget every sample, keeping the unit.
   * @returns {void}
   */
  clear() {
    this.t.length = 0;
    this.v.length = 0;
  }
}

/** Every series being logged, plus the per-module round tally. */
class LogStore {
  /**
   * @param {number} [capMs=LOG_CAP_MS]
   */
  constructor(capMs = LOG_CAP_MS) {
    /** @type {Map<string, LogRing>} Series id -> history. */
    this.series = new Map();
    /** @type {Map<string, {sgbd: string, job: string, key: string, label: string}>} Series id -> description. */
    this.meta = new Map();
    /** @type {Map<string, {n: number, first: number, last: number}>} SGBD -> round tally. */
    this.rounds = new Map();
    /** @type {number} */
    this.capMs = capMs;
    /** @type {number} Bumped on every accepted sample. */
    this.revision = 0;
  }

  /**
   * Declare a series, so its chart exists before any sample.
   * @param {string} sgbd
   * @param {string} job
   * @param {string} key
   * @param {string} [label] - defaults to the key
   * @returns {string} the series id
   */
  declare(sgbd, job, key, label) {
    const id = logSeriesKey(sgbd, job, key);
    if (!this.series.has(id)) this.series.set(id, new LogRing(this.capMs));
    // keep an earlier label when none is given
    const had = this.meta.get(id);
    this.meta.set(id, {
      sgbd: String(sgbd).toLowerCase(),
      job,
      key,
      label: label || (had && had.label) || key,
    });
    return id;
  }

  /**
   * Record the numeric selected keys of one job answer, with their units.
   * @param {string} sgbd
   * @param {string} job
   * @param {Object<string, *>} row - the flattened answer
   * @param {string[]} keys - the selected registers
   * @param {number} [now=Date.now()]
   * @returns {number} samples accepted
   */
  ingest(sgbd, job, row, keys, now = Date.now()) {
    let taken = 0;
    for (const key of keys) {
      const n = logParseNumber(row ? row[key] : null);
      if (n == null) continue;
      const id = this.declare(sgbd, job, key);
      const ring = this.series.get(id);
      const unit = logUnitFor(key, row);
      if (unit) ring.unit = unit;
      ring.push(now, n);
      taken++;
    }
    if (taken) this.revision++;
    return taken;
  }

  /**
   * Count one completed pass over a module's jobs.
   * @param {string} sgbd
   * @param {number} [now=Date.now()]
   * @returns {void}
   */
  countRound(sgbd, now = Date.now()) {
    const k = String(sgbd).toLowerCase();
    const r = this.rounds.get(k);
    if (!r) this.rounds.set(k, { n: 1, first: now, last: now });
    else {
      r.n++;
      r.last = now;
    }
  }

  /**
   * A module's achieved rounds per second.
   * @param {string} sgbd
   * @returns {number|null} null until two rounds
   */
  rateFor(sgbd) {
    const r = this.rounds.get(String(sgbd).toLowerCase());
    if (!r || r.n < 2) return null;
    const span = r.last - r.first;
    return span > 0 ? (r.n - 1) / (span / 1000) : null;
  }

  /**
   * The series that hold at least one sample, in declaration order.
   * @returns {Array<{id: string, ring: LogRing, meta: {sgbd: string, job: string, key: string, label: string}}>}
   */
  active() {
    const out = [];
    for (const [id, ring] of this.series) {
      if (ring.length) out.push({ id, ring, meta: this.meta.get(id) });
    }
    return out;
  }

  /**
   * The span all series cover together.
   * @returns {{from: number, to: number}|null}
   */
  span() {
    let from = Infinity;
    let to = -Infinity;
    for (const ring of this.series.values()) {
      if (!ring.length) continue;
      if (ring.t[0] < from) from = ring.t[0];
      if (ring.t[ring.t.length - 1] > to) to = ring.t[ring.t.length - 1];
    }
    return to >= from ? { from, to } : null;
  }

  /**
   * Drop every sample and every rate tally, keeping the selection.
   * @returns {void}
   */
  clear() {
    for (const ring of this.series.values()) ring.clear();
    this.rounds.clear();
    this.revision++;
  }
}

/**
 * CSV column names; readings that share a name get their module, then their
 * job, in front.
 * @param {Array<{name: string, unit: string, sgbd: string, job: string}>} cols
 * @returns {string[]} one per column
 */
function logCsvHeads(cols) {
  const text = (c, lead) => lead + c.name + (c.unit ? ` [${c.unit}]` : '');
  const leads = [(c) => `${c.sgbd} `, (c) => `${c.sgbd} ${c.job} `];
  let heads = cols.map((c) => text(c, ''));
  for (const lead of leads) {
    const seen = new Map();
    for (const h of heads) seen.set(h, (seen.get(h) || 0) + 1);
    heads = heads.map((h, i) =>
      seen.get(h) > 1 ? text(cols[i], lead(cols[i])) : h
    );
  }
  return heads;
}

/**
 * The buffer as CSV: a row per sample time, a column per series; cells
 * without a sample at that exact time stay blank.
 * @param {LogStore} store
 * @returns {string} CRLF text, or '' when nothing is logged
 */
function logCsv(store) {
  const cols = store.active();
  if (!cols.length) return '';
  const times = new Set();
  cols.forEach((c) => c.ring.t.forEach((t) => times.add(t)));
  const rows = [...times].sort((a, b) => a - b);
  const t0 = rows[0];
  const byTime = cols.map((c) => {
    const m = new Map();
    for (let i = 0; i < c.ring.t.length; i++) m.set(c.ring.t[i], c.ring.v[i]);
    return m;
  });
  const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
  const head = ['time', 'seconds'].concat(
    logCsvHeads(
      cols.map((c) => ({
        name:
          c.meta.label && c.meta.label !== c.meta.key
            ? c.meta.label
            : `${c.meta.sgbd} ${c.meta.key}`,
        unit: c.ring.unit,
        sgbd: c.meta.sgbd,
        job: c.meta.job,
      }))
    ).map(q)
  );
  const lines = [head.join(',')];
  for (const t of rows) {
    const cells = [
      new Date(t).toISOString(),
      ((t - t0) / 1000).toFixed(3),
    ].concat(byTime.map((m) => (m.has(t) ? String(m.get(t)) : '')));
    lines.push(cells.join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

// for node tests
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LOG_CAP_MS,
    logSeriesKey,
    logParseNumber,
    logUnitFor,
    LogRing,
    LogStore,
    logCsvHeads,
    logCsv,
  };
}
