/**
 * @file Loads the service-function mapping once: curated workshop tasks and
 * the INPA key that performs each, per chassis.
 */

/* exported SERVICE_INDEX_VERSION, serviceIndexLoad, serviceIndexPeek, serviceIndexPresent, serviceTasksFor, serviceTaskById */

/** Mapping format version this code reads. */
const SERVICE_INDEX_VERSION = 1;

/**
 * A curated task.
 * @typedef {object} ServiceTask
 * @property {string} id - also the route's task part
 * @property {string} name - English name
 * @property {string} category
 * @property {string} what - what it does to the car
 * @property {string[]} before - preconditions
 * @property {string} [after] - how to confirm it worked
 * @property {'write'|'read'} risk
 */

/**
 * Where a task lives on one chassis.
 * @typedef {object} ServiceHit
 * @property {string} sgbd - lower-case .prg name
 * @property {string} module - human name
 * @property {string} menu - menu proc
 * @property {number} nr - F-key number
 * @property {string} label - key caption
 * @property {string} job - '' when it runs a script body
 * @property {string|null} screen
 * @property {'job'|'key'|'both'} why - what matched
 * @property {boolean} writes
 */

/**
 * @typedef {object} ServiceIndex
 * @property {number} v - format version
 * @property {ServiceTask[]} tasks
 * @property {string[]} categories - display order
 * @property {Object<string, Object<string, ServiceHit[]>>} chassis - chassis id -> task id -> hits
 */

/** @type {ServiceIndex|null} */
let serviceIndex = null;

/** @type {Promise<ServiceIndex|null>|null} in-flight load */
let serviceIndexPromise = null;

/**
 * Load the mapping once; a failure is remembered as no mapping.
 * @returns {Promise<ServiceIndex|null>}
 */
function serviceIndexLoad() {
  if (serviceIndex) return Promise.resolve(serviceIndex);
  if (serviceIndexPromise) return serviceIndexPromise;
  const base = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window);
  serviceIndexPromise = (async () => {
    try {
      const r = await real(`${base}/data/service-functions.chassis.json`);
      if (!r || !r.ok) return null;
      const doc = await r.json();
      if (!doc || doc.v !== SERVICE_INDEX_VERSION || !Array.isArray(doc.tasks))
        return null;
      serviceIndex = doc;
      return doc;
    } catch {
      return null;
    }
  })();
  return serviceIndexPromise;
}

/**
 * The mapping if already loaded.
 * @returns {ServiceIndex|null}
 */
function serviceIndexPeek() {
  return serviceIndex;
}

/** @type {Promise<boolean>|null} in-flight presence probe */
let serviceIndexPresentPromise = null;

/**
 * Whether this build ships the mapping (HEAD request); true if unsure.
 * @returns {Promise<boolean>}
 */
function serviceIndexPresent() {
  if (serviceIndex) return Promise.resolve(true);
  if (serviceIndexPresentPromise) return serviceIndexPresentPromise;
  const base = typeof WEB_BASE === 'string' ? WEB_BASE : '';
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window);
  serviceIndexPresentPromise = (async () => {
    try {
      const r = await real(`${base}/data/service-functions.chassis.json`, {
        method: 'HEAD',
      });
      return !!(r && r.ok);
    } catch {
      return true;
    }
  })();
  return serviceIndexPresentPromise;
}

/**
 * One task by id.
 * @param {ServiceIndex|null} index
 * @param {string} id
 * @returns {ServiceTask|null}
 */
function serviceTaskById(index, id) {
  if (!index) return null;
  return (index.tasks || []).find((t) => t.id === id) || null;
}

/**
 * Every task by category with its hits on one chassis (empty if absent).
 * @param {ServiceIndex|null} index
 * @param {string} chassis
 * @returns {Array<{category: string, tasks: Array<{task: ServiceTask, hits: ServiceHit[]}>}>}
 */
function serviceTasksFor(index, chassis) {
  if (!index) return [];
  const cid = String(chassis || '').toUpperCase();
  const forCar = (index.chassis && index.chassis[cid]) || {};
  const order = index.categories || [];
  const byCat = new Map(order.map((c) => [c, []]));
  for (const task of index.tasks || []) {
    if (!byCat.has(task.category)) byCat.set(task.category, []);
    byCat.get(task.category).push({ task, hits: forCar[task.id] || [] });
  }
  const out = [];
  for (const [category, tasks] of byCat) {
    if (!tasks.length) continue;
    // Available first, then by name.
    tasks.sort((a, b) => {
      const av = a.hits.length ? 0 : 1;
      const bv = b.hits.length ? 0 : 1;
      return av - bv || a.task.name.localeCompare(b.task.name);
    });
    out.push({ category, tasks });
  }
  return out;
}

/**
 * Chassis picker rows with task counts.
 * @param {ServiceIndex|null} index
 * @returns {Array<{val: string, label: string, meta: string, count: number}>}
 */
function serviceChassisOptions(index) {
  const all = (index && index.chassis) || {};
  return Object.keys(all)
    .sort()
    .map((id) => ({
      val: id,
      label: typeof dispChassis === 'function' ? dispChassis(id) : id,
      meta: (typeof CHASSIS_TAG !== 'undefined' && CHASSIS_TAG[id]) || '',
      count: Object.keys(all[id] || {}).length,
    }));
}

if (typeof window !== 'undefined') {
  window.serviceIndexLoad = serviceIndexLoad;
  window.serviceIndexPresent = serviceIndexPresent;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SERVICE_INDEX_VERSION,
    serviceIndexLoad,
    serviceIndexPeek,
    serviceIndexPresent,
    serviceTaskById,
    serviceTasksFor,
    serviceChassisOptions,
  };
}
