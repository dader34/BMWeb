/**
 * @file What an SA option number is called: the order dictionary keyword and
 * the parts catalogue's dated English name.
 */

/**
 * One dated name row: [art, from, to, name].
 * @typedef {[string, number, number, string]} SaNameRow
 */

(function (root) {
  'use strict';

  const VI = root.VehicleIdentity || (root.VehicleIdentity = {});
  const Tables = VI.tablesFor ? VI : require('./tables.js');
  const Fa = VI.saCode ? VI : require('./fa.js');

  /** Which row wins when several share a number, by kind letter; options ('S') first. */
  const SA_ART_RANK = { S: 0, L: 1, Q: 2, N: 3, Y: 4, X: 5, V: 6 };
  /** Rank for an unlisted kind letter. */
  const SA_ART_UNRANKED = 9;

  /**
   * An SA number's keywords from the chassis order dictionary; numeric codes only.
   * @param {string|null|undefined} chassis
   * @param {unknown} code
   * @returns {string|null} comma-joined keywords
   */
  function saLabel(chassis, code) {
    const t = Tables.tablesFor(chassis);
    const at = t && t.at;
    const key = Fa.saCode(code);
    if (!at || !at.sa || !key || !/^\d+$/.test(key)) return null;
    const names = at.sa[key];
    return names && names.length ? names.join(', ') : null;
  }

  /**
   * An SA number's English name from the parts catalogue, chosen by build
   * date since numbers were reused.
   * @param {unknown} code
   * @param {number|string|null|undefined} date - YYYYMMDD; empty for the earliest
   * @returns {string|null} null when unknown or not loaded
   */
  function saName(code, date) {
    const db = (typeof window !== 'undefined' && window.BMW_SA_NAMES) || null;
    const key = Fa.saCode(code);
    if (!db || !key || !/^\d+$/.test(key)) return null;
    /** @type {SaNameRow[]|undefined} */
    const rows = db[key];
    if (!rows || !rows.length) return null;
    const d = Number(date) || 0;
    const rank = (r) =>
      r[0] in SA_ART_RANK ? SA_ART_RANK[r[0]] : SA_ART_UNRANKED;
    const inWindow = (r) => d >= r[1] && (!r[2] || d < r[2]);
    const pool = d ? rows.filter(inWindow) : rows;
    if (!pool.length) return null;
    const best = pool
      .slice()
      .sort((a, b) => rank(a) - rank(b) || a[1] - b[1])[0];
    return best[3] || null;
  }

  const api = { saLabel, saName };
  Object.assign(VI, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
