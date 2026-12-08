/**
 * @file Wire and job tracing (ifh.trc and api.trc). From the console:
 * busTrace.start(), reproduce, busTrace.dump().
 */
/* exported busTrace, apiTrace */

/** Rows kept while verbose tracing is on. */
const BUS_TRACE_LIMIT = 400;
/** Rows in the always-on recent ring; enough for a whole tune read. */
const BUS_TRACE_RECENT_LIMIT = 2500;
/** Job rows kept by apiTrace. */
const API_TRACE_LIMIT = 500;

/**
 * One wire event.
 * @typedef {object} BusTraceRow
 * @property {number} t - Date.now().
 * @property {string} tag - 'tx', 'rx', 'err' or 'kline'.
 * @property {string} hex
 * @property {number} n - Byte count.
 * @property {string|undefined} note
 */

/** Wire trace, with an always-on ring of recent telegrams for error dumps. */
const busTrace = {
  on: false,
  /** @type {BusTraceRow[]} */
  rows: [],
  limit: BUS_TRACE_LIMIT,
  /** @type {BusTraceRow[]} */
  recent: [],
  recentLimit: BUS_TRACE_RECENT_LIMIT,
  /**
   * Start verbose tracing, clearing old rows.
   * @param {number} [limit] - Row cap.
   * @returns {string}
   */
  start(limit) {
    this.on = true;
    this.rows = [];
    if (limit) this.limit = limit;
    console.log(
      '[bus] tracing ON — reproduce the failure, then busTrace.dump()'
    );
    return 'tracing';
  },
  /**
   * Stop verbose tracing; rows are kept.
   * @returns {string}
   */
  stop() {
    this.on = false;
    return `tracing OFF (${this.rows.length} rows kept)`;
  },
  /**
   * Record one wire event.
   * @param {string} tag - 'tx', 'rx', 'err' or 'kline'.
   * @param {ArrayLike<number>|null} bytes
   * @param {string} [note]
   */
  add(tag, bytes, note) {
    const row = {
      t: Date.now(),
      tag,
      hex: busTrace.hex(bytes),
      n: bytes ? bytes.length : 0,
      note,
    };
    this.recent.push(row);
    if (this.recent.length > this.recentLimit) this.recent.shift();
    if (!this.on) return;
    if (this.rows.length >= this.limit) return;
    this.rows.push(row);
  },
  /**
   * Print the recent ring, e.g. when an IFH error reaches the UI.
   * @param {string} [why] - The error, for the label.
   */
  dumpRecent(why) {
    if (!this.recent.length) return;
    const t0 = this.recent[0].t;
    console.groupCollapsed(
      `[bus] wire trace before ${why || 'error'} ` +
        `(${this.recent.length} rows) — expand for telegrams`
    );
    console.table(busTrace.tableRows(this.recent, t0));
    console.groupEnd();
  },
  /**
   * Bytes as 'AA BB CC'.
   * @param {ArrayLike<number>|null|undefined} b
   * @returns {string}
   */
  hex(b) {
    if (!b) return '';
    return Array.from(b, (x) =>
      (x & 0xff).toString(16).padStart(2, '0').toUpperCase()
    ).join(' ');
  },
  /**
   * Rows for console.table, times relative to t0.
   * @param {BusTraceRow[]} rows
   * @param {number} t0
   * @returns {Array<{ms: number, what: string, len: number, bytes: string, note: string}>}
   */
  tableRows(rows, t0) {
    return rows.map((r) => ({
      ms: r.t - t0,
      what: r.tag,
      len: r.n,
      bytes: r.hex,
      note: r.note || '',
    }));
  },
  /**
   * Print the rows collected since start().
   * @returns {string|undefined}
   */
  dump() {
    if (!this.rows.length) {
      console.log('[bus] nothing traced — busTrace.start() first');
      return;
    }
    const t0 = this.rows[0].t;
    console.table(busTrace.tableRows(this.rows, t0));
    return `${this.rows.length} rows`;
  },
};
if (typeof window !== 'undefined') window.busTrace = busTrace;

/**
 * One job run.
 * @typedef {object} ApiTraceEntry
 * @property {number} t - Date.now() at the end.
 * @property {string} sgbd
 * @property {string} job
 * @property {string|null} arg
 * @property {object[]} [sets]
 * @property {string} [status] - JOB_STATUS of the first set.
 * @property {string} [error]
 */

/** Job trace: one row per job run while `on`. */
const apiTrace = {
  on: false,
  /** @type {ApiTraceEntry[]} */
  rows: [],
  limit: API_TRACE_LIMIT,
  /**
   * @returns {string}
   */
  start() {
    this.on = true;
    return 'api trace ON';
  },
  /**
   * Stop recording; rows are kept.
   * @returns {string}
   */
  stop() {
    this.on = false;
    return 'api trace OFF';
  },
  clear() {
    this.rows = [];
  },
  /**
   * Record one job; the time is added.
   * @param {Omit<ApiTraceEntry, 't'>} entry
   */
  add(entry) {
    if (!this.on) return;
    if (this.rows.length >= this.limit) return;
    this.rows.push({ t: Date.now(), ...entry });
  },
};
if (typeof window !== 'undefined') window.apiTrace = apiTrace;
