/**
 * @file Per-chassis coding tables, and the family map saying which control
 * unit holds the car's identity (the central coding key on older cars, the
 * vehicle order on newer ones).
 */

/**
 * One ZST row: the keywords that hold when the given key bits are set.
 * @typedef {object} ZstRow
 * @property {string} key - Type key (DE93), option number (0214) or word (GVN).
 * @property {string} gm - Hex mask over the GM key; all-zero when unconstrained.
 * @property {string} sa - Hex mask over the SA key.
 * @property {string} vn - Hex mask over the VN key.
 * @property {string[]} keywords
 * @property {Object<string, number>} [ci] - Coding-index stamps by module short name.
 * @property {boolean} [empty] - A retired row.
 */

/**
 * One SABITS row (ZST.K00): the bits an option sets when encoded.
 * @typedef {object} SabitsRow
 * @property {string} key - SA number as spelled (0194).
 * @property {string} gm - Hex mask over the GM key.
 * @property {string} sa - Hex mask over the SA key.
 * @property {string} vn - Hex mask over the VN key.
 */

/**
 * One SGFAM row: a logical control unit and what it holds.
 * @typedef {object} SgfamRow
 * @property {string} cabd - Coding SGBD (C_KMB46).
 * @property {string} [asw] - Application SGBD.
 * @property {boolean|number} [fa] - Holds the vehicle order.
 * @property {boolean|number} [zcs] - Holds the coding key.
 */

/**
 * The tables one chassis ships.
 * @typedef {object} ChassisTables
 * @property {Object<string, SgfamRow>} [sgfam] - Family map by short name.
 * @property {ZstRow[]} [zst] - The decoding table.
 * @property {SabitsRow[]} [sabits] - The encoding table (ZST.K00).
 * @property {{ kw?: Object<string, string[]>, sa?: Object<string, string[]> }} [at]
 *   - Keyword to SA numbers and back.
 */

/**
 * One ECU able to answer an identity read.
 * @typedef {object} IdentityMaster
 * @property {string} sg - Short name (KMB, EWS, ALSZ).
 * @property {string} cabd - Coding SGBD.
 * @property {string|undefined} asw - Application SGBD.
 * @property {boolean} fa - Holds the vehicle order.
 * @property {boolean} zcs - Holds the coding key.
 */

(function (root) {
  'use strict';

  const VI = root.VehicleIdentity || (root.VehicleIdentity = {});

  /**
   * Every chassis's tables, by chassis id.
   * @returns {Object<string, ChassisTables>|null} null before the data loads
   */
  function tables() {
    return (typeof window !== 'undefined' && window.BMW_TABLES) || null;
  }

  /**
   * A chassis's tables.
   * @param {string|null|undefined} chassis - any case
   * @returns {ChassisTables|null}
   */
  function tablesFor(chassis) {
    const t = tables();
    if (!t) return null;
    const id = String(chassis || '').toUpperCase();
    return t[id] || null;
  }

  /**
   * The ECUs that can answer an identity read, from the family map's flags.
   * @param {string|null|undefined} chassis
   * @returns {IdentityMaster[]} sorted by short name
   */
  function identityMasters(chassis) {
    const t = tablesFor(chassis);
    const sgfam = t && t.sgfam;
    if (!sgfam) return [];
    return Object.keys(sgfam)
      .filter((sg) => sgfam[sg].fa || sgfam[sg].zcs)
      .sort()
      .map((sg) => ({
        sg,
        cabd: sgfam[sg].cabd,
        asw: sgfam[sg].asw,
        fa: !!sgfam[sg].fa,
        zcs: !!sgfam[sg].zcs,
      }));
  }

  /**
   * The whole family map.
   * @param {string|null|undefined} chassis
   * @returns {Object<string, SgfamRow>|null} rows by short name
   */
  function familyMap(chassis) {
    const t = tablesFor(chassis);
    return (t && t.sgfam) || null;
  }

  const api = { tables, tablesFor, identityMasters, familyMap };
  Object.assign(VI, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
