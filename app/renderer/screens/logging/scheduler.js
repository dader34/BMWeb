/**
 * @file Data logging's poll loop.
 *
 * Runs all of one module's jobs back to back before the next module, since
 * switching SGBD costs a session restart; samples arrive in bursts.
 */

/* exported LOG_MIN_GAP_MS, LOG_JOB_TIMEOUT_MS, LogScheduler */

/**
 * Pause between jobs, so the cable status poll still gets the bus.
 * @type {number}
 */
const LOG_MIN_GAP_MS = 10;

/** How long one job may take before it counts as hung. */
const LOG_JOB_TIMEOUT_MS = 30000;

/** The round-robin poller; writes samples into a {@link LogStore}. */
class LogScheduler {
  /**
   * @param {object} opts
   * @param {Array<{sgbd: string, label: string, group?: string|null, job: string, keys: string[]}>} opts.targets -
   *   one entry per (module, job)
   * @param {LogStore} opts.store
   * @param {(state: {running: boolean, error?: string}) => void} [opts.onState] - on start, stop or failure
   * @param {() => void} [opts.onSample] - after each answer
   * @param {number} [opts.gapMs=LOG_MIN_GAP_MS]
   */
  constructor(opts) {
    const {
      targets,
      store,
      onState,
      onSample,
      gapMs = LOG_MIN_GAP_MS,
    } = opts || {};
    /** @type {Array<{sgbd: string, label: string, group?: string|null, job: string, keys: string[]}>} */
    this.targets = targets || [];
    /** @type {LogStore} */
    this.store = store;
    /** @type {(state: {running: boolean, error?: string}) => void} */
    this.onState = onState || (() => {});
    /** @type {() => void} */
    this.onSample = onSample || (() => {});
    /** @type {number} */
    this.gapMs = gapMs;
    /** @type {boolean} */
    this.running = false;
    /**
     * Bumped on every stop so late answers are dropped.
     * @type {number}
     */
    this.token = 0;
    /** @type {Promise<void>|null} The running loop. */
    this._loop = null;
    /** @type {Promise<void>} Settles when the last run has left the bus. */
    this.ended = Promise.resolve();
    /** @type {string[]} Jobs that errored and are skipped. */
    this.dead = [];
    /**
     * Each job's last outcome, by "sgbd/JOB".
     * @type {Map<string, {state: 'pending'|'ok'|'empty'|'error', msg: string, at: number}>}
     */
    this.status = new Map();
    /** @type {() => void} Called after every job's status changes. */
    this.onJob = (opts && opts.onJob) || (() => {});
  }

  /**
   * The selection grouped by module, in pick order.
   * @returns {Array<{sgbd: string, label: string, group?: string|null, jobs: Array<{job: string, keys: string[]}>}>}
   */
  plan() {
    const byModule = new Map();
    for (const t of this.targets) {
      const k = String(t.sgbd).toLowerCase();
      if (!byModule.has(k)) {
        byModule.set(k, {
          sgbd: t.sgbd,
          label: t.label || t.sgbd,
          group: t.group || null,
          jobs: [],
        });
      }
      byModule.get(k).jobs.push({ job: t.job, keys: t.keys || [] });
    }
    return [...byModule.values()];
  }

  /**
   * Start polling, if not running and something is selected.
   * @param {Promise<void>} [after] - an earlier run's `ended`, waited for first
   * @returns {void}
   */
  start(after) {
    if (this.running || !this.targets.length) return;
    this.running = true;
    this.dead = [];
    this.status.clear();
    this.onState({ running: true });
    const token = this.token;
    this._loop = Promise.resolve(after)
      .catch(() => {})
      .then(() => this._run(token));
    this.ended = this._loop;
  }

  /**
   * Stop polling and wait for the job in flight, so it does not overlap the next.
   * @returns {Promise<void>}
   */
  async stop() {
    if (!this.running) return this.ended;
    this.running = false;
    this.token++;
    const loop = this._loop;
    this._loop = null;
    this.ended = (async () => {
      if (loop) await loop.catch(() => {});
      if (this.targets.some((t) => t.job === LOG_PACKET_JOB))
        await logPacketRelease();
    })();
    this.onState({ running: false });
    return this.ended;
  }

  /**
   * The loop: each module in turn, its jobs back to back.
   * @param {number} token
   * @returns {Promise<void>}
   */
  async _run(token) {
    while (this.running && token === this.token) {
      // each round follows the targets as they are now
      for (const mod of this.plan()) {
        if (!this.running || token !== this.token) return;
        let ran = 0;
        for (const j of mod.jobs) {
          if (!this.running || token !== this.token) return;
          if (this.dead.includes(`${mod.sgbd}/${j.job}`)) continue;
          const okRun = await this._one(mod, j, token);
          if (okRun) ran++;
          await bmwSleep(this.gapMs);
        }
        if (ran) this.store.countRound(mod.sgbd);
      }
      // every job failed: stop
      if (this.dead.length >= this.targets.length) {
        this.running = false;
        if (this.targets.some((t) => t.job === LOG_PACKET_JOB))
          await logPacketRelease();
        this.onState({
          running: false,
          error: 'No selected job returned data. Logging stopped.',
        });
        return;
      }
    }
  }

  /**
   * Record how a job went and tell the screen.
   * @param {string} key - "sgbd/JOB"
   * @param {'pending'|'ok'|'empty'|'error'} state
   * @param {string} [msg] - the reason, for 'empty' and 'error'
   * @returns {void}
   */
  _note(key, state, msg) {
    this.status.set(key, { state, msg: msg || '', at: Date.now() });
    this.onJob();
  }

  /**
   * Run one job once and feed its answer to the store.
   * @param {{sgbd: string, group?: string|null}} mod
   * @param {{job: string, keys: string[]}} j
   * @param {number} token
   * @returns {Promise<boolean>} whether the job answered
   */
  async _one(mod, j, token) {
    const key = `${mod.sgbd}/${j.job}`;
    this._note(key, 'pending');
    try {
      const q = mod.group ? `?group=${encodeURIComponent(mod.group)}` : '';
      const packet = j.job === LOG_PACKET_JOB;
      const call = packet
        ? logPacketRead(mod.sgbd, j.keys).then((row) => ({ sets: [row] }))
        : api(
            `/api/ecu/${String(mod.sgbd).toLowerCase()}/run/${encodeURIComponent(j.job)}${q}`,
            { method: 'POST' }
          );
      let timer = null;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `no answer in ${Math.round(LOG_JOB_TIMEOUT_MS / 1000)} s`
              )
            ),
          LOG_JOB_TIMEOUT_MS
        );
      });
      let data;
      try {
        data = await Promise.race([call, timeout]);
      } finally {
        clearTimeout(timer);
      }
      if (!this.running || token !== this.token) return false; // stale answer
      // merge all result sets, later ones winning
      const row = {};
      for (const set of dataSets(data && data.sets)) Object.assign(row, set);
      // keep only the readings still selected
      const now = this.targets.find(
        (t) =>
          String(t.sgbd).toLowerCase() === String(mod.sgbd).toLowerCase() &&
          t.job === j.job
      );
      const keys = j.keys.filter((k) => now && (now.keys || []).includes(k));
      if (!keys.length) return true;
      const n = this.store.ingest(mod.sgbd, j.job, row, keys);
      if (n) {
        this.onSample();
        this._note(key, 'ok');
      } else {
        this._note(key, 'empty', logEmptyReason(row, j.keys));
      }
      return true;
    } catch (e) {
      if (!this.running || token !== this.token) return false;
      // drop a failing job and keep logging the others
      this.dead.push(key);
      const msg = String((e && e.message) || e);
      this._note(key, 'error', msg);
      if (typeof console !== 'undefined')
        console.warn(`logging ${key}: ${msg}`);
      return false;
    }
  }
}

/**
 * Why an answer gave no sample: missing or non-numeric keys.
 * @param {Object<string, any>} row - the merged answer
 * @param {string[]} keys
 * @returns {string}
 */
function logEmptyReason(row, keys) {
  const missing = keys.filter((k) => !(k in row));
  const bad = keys.filter((k) => k in row && logParseNumber(row[k]) == null);
  const bits = [];
  if (bad.length)
    bits.push(
      'not a number: ' +
        bad.map((k) => `${k}=${String(row[k]).slice(0, 24)}`).join(', ')
    );
  if (missing.length) {
    const had = Object.keys(row).filter((k) => !/^_|^JOB_STATUS$/.test(k));
    bits.push(
      `not in the answer: ${missing.join(', ')}` +
        (had.length
          ? ` (it had ${had.slice(0, 6).join(', ')})`
          : ' (it was empty)')
    );
  }
  return bits.join('; ') || 'no value';
}

// for node tests
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LOG_MIN_GAP_MS,
    LOG_JOB_TIMEOUT_MS,
    LogScheduler,
    logEmptyReason,
  };
}
