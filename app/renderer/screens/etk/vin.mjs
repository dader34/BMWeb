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
 * @property {string} [intro] - variant's introduction, YYYYMMDD; attributes only
 * @property {string} [prod] - build date, YYYYMMDD, or just YYYY
 * @property {string} [vin] - upper-cased
 * @property {EtkVinHit[]} [others] - other chassis that use the same
 *   production number, when nothing told them apart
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
 * The highest `to` seen up to each range, per index.
 * @type {WeakMap<EtkVinIndex, string[]>}
 */
const etkVinReach = new WeakMap();

/**
 * Where a production number has letters and where digits.
 * @param {string} pn
 * @returns {string}
 */
const etkVinShape = (pn) => pn.replace(/[A-Z]/g, 'A').replace(/\d/g, '9');

/**
 * Every range that holds a production number. Letters and digits must sit
 * where the range has them: a range counts numbers, not text.
 * @param {EtkVinIndex} idx
 * @param {string} pn
 * @returns {number[]} range indexes, the latest start first
 */
function etkRangesHolding(idx, pn) {
  const R = idx.ranges;
  let reach = etkVinReach.get(idx);
  if (!reach) {
    let top = '';
    reach = R.map((r) => (top = r[1] > top ? r[1] : top));
    etkVinReach.set(idx, reach);
  }
  // the last range that starts at or before the number
  let lo = 0,
    hi = R.length - 1,
    last = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (R[mid][0] <= pn) {
      last = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const shape = etkVinShape(pn);
  const out = [];
  for (let i = last; i >= 0 && reach[i] >= pn; i--)
    if (R[i][1] >= pn && etkVinShape(R[i][0]) === shape) out.push(i);
  return out;
}

/**
 * Resolve a VIN or 7-character production number to its vehicle. A number
 * used by more than one chassis gives the one named, else the narrowest range
 * with the rest in `others`.
 * @param {EtkVinIndex} idx
 * @param {string} vinRaw - as typed
 * @param {string} [chassis] - the chassis the car is known to be, any case
 * @returns {EtkVinHit|null}
 */
export function decodeVin(idx, vinRaw, chassis) {
  const vin = String(vinRaw || '')
    .trim()
    .toUpperCase()
    .replace(/\s/g, '');
  const pn =
    vin.length >= VIN_PROD_LEN
      ? vin.slice(-VIN_PROD_LEN)
      : vin.padStart(VIN_PROD_LEN, '0');
  const hits = etkRangesHolding(idx, pn).map((i) => {
    const [, , vi, prod] = idx.ranges[i];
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
  });
  if (!hits.length) return null;
  const want = String(chassis || '').toUpperCase();
  const known = want && hits.find((h) => h.chassis.toUpperCase() === want);
  if (known) return known;
  const hit = hits[0];
  const others = [];
  for (const h of hits)
    if (
      h.chassis !== hit.chassis &&
      !others.some((o) => o.chassis === h.chassis && o.mospid === h.mospid)
    )
      others.push(h);
  if (others.length) hit.others = others;
  return hit;
}
