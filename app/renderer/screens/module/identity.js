/**
 * @file Types for the module's ID-data card, read once, fields in INPA's order.
 */

/**
 * One field of the ID card.
 * @typedef {object} IdentField
 * @property {string} key - result name, or "RESULT arg"
 * @property {string} label
 * @property {string} [job] - for a per-argument field
 * @property {string|number} [arg]
 * @property {boolean} [extra] - from the SGBD, not INPA's screen
 */

/**
 * The ID-card layout from the INPA script.
 * @typedef {object} IdentLayout
 * @property {string} title
 * @property {string} subtitle
 * @property {string[]} jobs - read once, no arguments
 * @property {IdentField[]} fields
 */
