/**
 * @file Engine API client and result-set helpers.
 */

/* exported tryApi, flatResults, flashing */

/**
 * One EDIABAS result set.
 * @typedef {Object<string, any>} ResultSet
 */

/**
 * Call an engine route and return its JSON.
 * @param {string} path - e.g. `/api/ecu/ms450ds0/run/FS_LESEN`
 * @param {RequestInit} [opts]
 * @returns {Promise<any>}
 * @throws {Error} The server's error or the HTTP status text.
 */
async function api(path, opts) {
  const url = `${API}${path}`;
  const res = await fetch(url, opts);
  if (!res.ok)
    throw new Error(
      (await res.json().catch(() => ({}))).error || res.statusText
    );
  const data = await res.json();
  return data;
}

/**
 * {@link api} that shows failures and returns null instead of throwing.
 * @param {string} path
 * @param {RequestInit|null} opts
 * @param {HTMLElement} [container] - Where the error renders.
 * @param {string} [msg='failed'] - Status-line text on failure.
 * @returns {Promise<any|null>}
 */
async function tryApi(path, opts, container, msg = 'failed') {
  const mine = typeof screenOwner === 'function' ? screenOwner() : () => true;
  try {
    return await api(path, opts);
  } catch (e) {
    // A screen that was left shows nothing.
    if (!mine()) return null;
    if (container) container.innerHTML = errorBlock(e.message);
    sbLeft.textContent = msg;
    return null;
  }
}

// The system set may or may not lead the data sets: recognise it by its
// contents, never by its position.

/**
 * True for EDIABAS's system summary set.
 * @param {ResultSet|any} s
 * @returns {boolean}
 */
function isSystemSet(s) {
  return (
    !!s &&
    typeof s === 'object' &&
    ('SAETZE' in s || 'JOBNAME' in s || 'OBJECT' in s)
  );
}

/**
 * A job's data sets, without a leading system set.
 * @param {ResultSet[]|null|undefined} sets
 * @returns {ResultSet[]}
 */
function dataSets(sets) {
  const list = sets || [];
  return list.length && isSystemSet(list[0]) ? list.slice(1) : list;
}

/**
 * Every result of every data set, minus internal keys.
 * @param {ResultSet[]|null|undefined} sets
 * @returns {Array<[string, any]>}
 */
function flatResults(sets) {
  const out = [];
  dataSets(sets).forEach((s) =>
    Object.entries(s).forEach(([k, v]) => {
      if (!k.startsWith('_') && k !== 'JOB_STATUS') out.push([k, v]);
    })
  );
  return out;
}

/**
 * True while a flash or backup holds the bus.
 * @type {boolean}
 */
let flashing = false;

/**
 * An INPA function that asks for a value.
 * @typedef {Object} InputFunction
 * @property {string} job
 * @property {string} [field] - Prompt text.
 * @property {string} [args_template] - Sample arguments.
 * @property {'text'|'number'|'hex'} [kind]
 * @property {string} [example] - Placeholder.
 */
