/**
 * @file Coding write job sequence per module family, chosen by which jobs
 * the SGBD has; used by write.js when no coding script ships. Published as
 * `CodingWriteStrategy`.
 *
 * - codierdaten: authenticate, pause normal traffic, CODIERDATEN_SCHREIBEN,
 *   resume, reset.
 * - codierung: CODIERUNG_SCHREIBEN alone.
 * - cfg-chunked: only the coding script can build its requests.
 */

/**
 * @typedef {'codierdaten' | 'codierung' | 'cfg-chunked'} WriteStrategy
 */

/**
 * One step of a write plan.
 * @typedef {Object} WritePlanStep
 * @property {string} job
 * @property {string | {bin: number[]}} arg
 * @property {boolean} [required] - runs even if the job list lacks it.
 */

/**
 * A job list as names, a name-keyed object, or a Set.
 * @typedef {string[] | Set<string> | Record<string, unknown> | null | undefined} JobList
 */

(function (root) {
  'use strict';

  /**
   * A job list as an uppercase Set.
   * @param {JobList} jobs
   * @returns {Set<string>}
   */
  function jobSet(jobs) {
    const s = new Set();
    if (!jobs) return s;
    const add = (n) => {
      if (n) s.add(String(n).toUpperCase());
    };
    if (jobs instanceof Set || Array.isArray(jobs)) {
      for (const n of jobs) add(n);
    } else if (typeof jobs === 'object') {
      for (const n of Object.keys(jobs)) add(n);
    }
    return s;
  }

  /**
   * Bytes to uppercase hex.
   * @param {ArrayLike<number>} bytes
   * @returns {string}
   */
  function toHex(bytes) {
    return Array.from(bytes, (b) => (b & 0xff).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
  }

  /**
   * Pick the write strategy from the SGBD's jobs; cfg-chunked wins.
   * @param {string} sgbd - unused.
   * @param {JobList} jobs
   * @returns {WriteStrategy|null} null when no known write path.
   */
  function codingWriteStrategy(sgbd, jobs) {
    const j = jobSet(jobs);
    if (j.has('C_S_AUFTRAG')) return 'cfg-chunked';
    if (j.has('CODIERDATEN_SCHREIBEN')) return 'codierdaten';
    if (j.has('CODIERUNG_SCHREIBEN')) return 'codierung';
    return null;
  }

  /**
   * The job that reads the coding back for a strategy.
   * @param {WriteStrategy} strategy
   * @param {JobList} jobs
   * @returns {string|null} null when there is none.
   */
  function readJobFor(strategy, jobs) {
    const j = jobSet(jobs);
    if (strategy === 'codierung') {
      return j.has('CODIERUNG_LESEN') ? 'CODIERUNG_LESEN' : null;
    }
    return j.has('CODIERDATEN_LESEN')
      ? 'CODIERDATEN_LESEN'
      : j.has('CODIERUNG_LESEN')
        ? 'CODIERUNG_LESEN'
        : null;
  }

  /**
   * The ordered write steps for a strategy; optional steps the SGBD lacks are dropped.
   * @param {WriteStrategy} strategy
   * @param {number[]} nettoBytes - the full image.
   * @param {JobList} jobs
   * @returns {WritePlanStep[]|null} null for cfg-chunked or unknown.
   */
  function writeSteps(strategy, nettoBytes, jobs) {
    const j = jobSet(jobs);
    const hex = toHex(nettoBytes);
    /** @type {WritePlanStep[]} */
    let steps;
    if (strategy === 'codierdaten') {
      steps = [
        { job: 'AUTHENTISIERUNG', arg: '' },
        { job: 'NORMALER_DATENVERKEHR', arg: 'NEIN' },
        { job: 'CODIERDATEN_SCHREIBEN', arg: hex, required: true },
        { job: 'NORMALER_DATENVERKEHR', arg: 'JA' },
        { job: 'SG_RESET', arg: '' },
      ];
    } else if (strategy === 'codierung') {
      steps = [{ job: 'CODIERUNG_SCHREIBEN', arg: hex, required: true }];
    } else if (strategy === 'cfg-chunked') {
      // Never hand-build these requests; only the coding script does.
      return null;
    } else {
      return null;
    }
    return steps.filter(
      (s) => s.required || j.has(String(s.job).toUpperCase())
    );
  }

  const api = { jobSet, toHex, codingWriteStrategy, readJobFor, writeSteps };
  if (typeof root !== 'undefined') root.CodingWriteStrategy = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
