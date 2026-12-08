/**
 * @file VIN decoding: the last 7 characters (production number) map to a
 * chassis and variant through the VIN index.
 */

/* global fflate */
import { etkFetchFirst, readWithProgress } from './data.mjs';

/**
 * @typedef {object} EtkVinIndex
 * @property {[string, string, string, string, string, string][]} variants - [chassis, mospid, model, body, motor, steer]
 * @property {[string, string, number, string][]} ranges - [from, to, variant index, production date], sorted by `from`
 */

/**
 * A decoded VIN or a vehicle picked by attributes.
 * @typedef {object} EtkVinHit
 * @property {string} [pn] - production number
 * @property {string} chassis
 * @property {string} [mospid] - catalogue vehicle id
 * @property {string} [model]
 * @property {string} [body]
 * @property {string} [motor] - VIN only
 * @property {string} [steer] - 'L' or 'R'
 * @property {string} [gear] - attributes only
 * @property {string} [prod] - YYYYMMDD
 * @property {string} [vin] - upper-cased
 */

export const VIN_PROD_LEN = 7;

/** @type {EtkVinIndex|null} */
let etkVinIndex = null;

/**
 * Load and cache the VIN index.
 * @param {EtkProgressFn} [onProgress]
 * @returns {Promise<EtkVinIndex>}
 * @throws {Error} when unreachable
 */
export async function loadVinIndex(onProgress) {
  if (etkVinIndex) return etkVinIndex;
  const hit = await etkFetchFirst('vin-index.json.gz');
  if (!hit) throw new Error('VIN data not available');
  const bytes = await readWithProgress(hit.resp, onProgress);
  const json = fflate.strFromU8(fflate.gunzipSync(bytes));
  etkVinIndex = JSON.parse(json);
  return etkVinIndex;
}

/**
 * Resolve a VIN or 7-character production number to its vehicle.
 * @param {EtkVinIndex} idx
 * @param {string} vinRaw - as typed
 * @returns {EtkVinHit|null}
 */
export function decodeVin(idx, vinRaw) {
  const vin = String(vinRaw || '')
    .trim()
    .toUpperCase()
    .replace(/\s/g, '');
  const pn =
    vin.length >= VIN_PROD_LEN
      ? vin.slice(-VIN_PROD_LEN)
      : vin.padStart(VIN_PROD_LEN, '0');
  const R = idx.ranges;
  let lo = 0,
    hi = R.length - 1,
    hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [von, bis] = R[mid];
    if (pn < von) hi = mid - 1;
    else if (pn > bis) lo = mid + 1;
    else {
      hit = mid;
      break;
    }
  }
  if (hit < 0) return null;
  const [, , vi, prod] = R[hit];
  const v = idx.variants[vi];
  return {
    pn,
    chassis: v[0],
    mospid: v[1],
    model: v[2],
    body: v[3],
    motor: v[4],
    steer: v[5],
    prod,
  };
}
