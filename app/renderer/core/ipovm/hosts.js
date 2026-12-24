/**
 * @file Hosts that answer a script's job results: offline placeholders, or
 * what the car returned.
 */

/**
 * A job's merged results, optionally with the sets (0 = system set) and each
 * set's result types (APIFORMAT_*).
 * @typedef {Map<string, string> & {sets?: Array<Record<string, string>>,
 *   types?: Array<Record<string, number>>}} IpoFeed
 */

/**
 * The host interface the VM calls.
 * @typedef {object} IpoHost
 * @property {(sgbd: string|null, job: string|null, arg: string|null, results: null) => object} job
 * @property {(key: string, opts?: {integer?: boolean, set?: number, default?: *}) => (string|number)} result
 * @property {() => string} status - last JOB_STATUS
 * @property {() => number} inputstate
 * @property {(m: IpoFeed|object) => void} [feed]
 * @property {() => number} [count] - number of result sets
 */

/**
 * The offline host: reads are empty, JOB_STATUS is OKAY, integers are 1.
 * @implements {IpoHost}
 */
class OkHost {
  /**
   * Does nothing offline.
   * @param {string|null} _sgbd
   * @param {string|null} _job
   * @param {string|null} _arg
   * @param {null} _results
   * @returns {object}
   */
  job(_sgbd, _job, _arg, _results) {
    return {};
  }

  /**
   * A placeholder read.
   * @param {string} key
   * @param {{integer?: boolean, set?: number, default?: *}} [opts]
   * @returns {string|number}
   */
  result(key, opts = {}) {
    if (key === 'JOB_STATUS') return this.status();
    if (opts.integer) return 1;
    return opts.default != null ? opts.default : '';
  }

  /**
   * Every job succeeds offline.
   * @returns {string}
   */
  status() {
    return 'OKAY';
  }

  /**
   * Every input is confirmed offline.
   * @returns {number}
   */
  inputstate() {
    return 0;
  }
}

/**
 * The live host: serves reads from the last job's fed results.
 * @implements {IpoHost}
 */
class FeedHost {
  constructor() {
    /** @type {Map<string, string>} all keys of the last job merged */
    this.map = new Map();
    /**
     * Result sets when fed (0 = system set).
     * @type {Array<Record<string, string>>|null}
     */
    this.sets = null;
    /**
     * Each set's result types (APIFORMAT_*) when fed.
     * @type {Array<Record<string, number>>|null}
     */
    this.types = null;
  }

  /**
   * Take a job's results as the current answer.
   * @param {IpoFeed|object} m
   * @returns {void}
   */
  feed(m) {
    this.map = m instanceof Map ? m : new Map(Object.entries(m || {}));
    this.sets = m && Array.isArray(m.sets) ? m.sets : null;
    this.types = m && Array.isArray(m.types) ? m.types : null;
  }

  /**
   * Unused live: the VM pauses and the answer is fed back.
   * @param {string|null} _sgbd
   * @param {string|null} _job
   * @param {string|null} _arg
   * @param {null} _results
   * @returns {object}
   */
  job(_sgbd, _job, _arg, _results) {
    return {};
  }

  /**
   * How many result sets the job produced, without set 0.
   * @returns {number}
   */
  count() {
    return this.sets ? Math.max(0, this.sets.length - 1) : 1;
  }

  /**
   * The numbered set a read names, when the feed carries sets; a number past
   * the last set is an empty set.
   * @param {number|undefined} si
   * @returns {Record<string, string>|null} null: read the merged map
   */
  _set(si) {
    if (!this.sets || si == null) return null;
    return (si >= 0 && si < this.sets.length && this.sets[si]) || {};
  }

  /**
   * A result's EDIABAS type (APIFORMAT_*), when the feed carries types.
   * @param {string} key
   * @param {{set?: number}} [opts]
   * @returns {number|undefined}
   */
  type(key, opts = {}) {
    if (!this.types) return undefined;
    const sets = opts.set != null ? [this.types[opts.set]] : this.types;
    for (const t of sets) {
      if (t && Object.prototype.hasOwnProperty.call(t, key)) return t[key];
    }
    return undefined;
  }

  /**
   * A result's raw value (bytes stay bytes).
   * @param {string} key
   * @param {{set?: number}} [opts]
   * @returns {*}
   */
  raw(key, opts = {}) {
    const s = this._set(opts.set);
    if (s)
      return Object.prototype.hasOwnProperty.call(s, key) ? s[key] : undefined;
    return this.map.get(key);
  }

  /**
   * A result read from the named set, else the merged map.
   * @param {string} key
   * @param {{integer?: boolean, set?: number, default?: *}} [opts]
   * @returns {string|number}
   */
  result(key, opts = {}) {
    let v;
    const s = this._set(opts.set);
    if (s) {
      v = Object.prototype.hasOwnProperty.call(s, key) ? s[key] : undefined;
      if (v == null && key === 'JOB_STATUS') return this.status();
    } else {
      if (key === 'JOB_STATUS') return this.status();
      v = this.map.get(key);
    }
    if (v == null) {
      return opts.integer ? 0 : opts.default != null ? opts.default : '';
    }
    return opts.integer ? parseInt(v, 10) || 0 : String(v);
  }

  /**
   * The fed JOB_STATUS, else OKAY.
   * @returns {string}
   */
  status() {
    const st = this.map.get('JOB_STATUS');
    return st != null ? String(st) : 'OKAY';
  }

  /**
   * getinputstate's placeholder.
   * @returns {number}
   */
  inputstate() {
    return 0;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { OkHost, FeedHost };
}
