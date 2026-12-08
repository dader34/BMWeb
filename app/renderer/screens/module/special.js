/**
 * @file Types for the read-only memory dump screen (SPEICHER_LESEN_ASCII).
 */

/**
 * One memory region.
 * @typedef {object} MemRegion
 * @property {string} token - sent in the job argument
 * @property {string} label
 * @property {string} start - hex
 * @property {string} low - hex
 * @property {string} high - hex
 * @property {string} [key] - short key caption
 * @property {string} [fkey] - INPA's caption
 */

/**
 * The memory dump layout from the INPA script.
 * @typedef {object} MemLayout
 * @property {string} title
 * @property {string} job
 * @property {number} maxBytes - per read
 * @property {MemRegion[]} regions
 * @property {{ delta: number, key?: string, label: string }[]} steps
 *   - address steps
 */
