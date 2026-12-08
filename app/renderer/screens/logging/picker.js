/**
 * @file Data logging: choosing modules, readable jobs and result registers.
 *
 * - Never offer a write job: logging repeats every job (filter: isWriteJob).
 */

/* exported logReadableJobs, logResultKeys, LogSelection */

/**
 * The modules of a chassis, flattened out of its sections.
 * @param {string} chassis - e.g. 'E46'
 * @returns {Promise<Array<{sgbd: string, label: string, code: string, group: string|null, section: string}>>}
 */
async function logModulesFor(chassis) {
  const ch = await api(`/api/chassis/${encodeURIComponent(chassis)}`);
  const out = [];
  for (const sec of (ch && ch.sections) || []) {
    for (const ecu of sec.ecus || []) {
      if (!ecu || !ecu.sgbd) continue;
      // `group` routes a job to the fitted variant
      out.push({
        sgbd: ecu.sgbd,
        label: ecu.label || ecu.code || ecu.sgbd,
        code: ecu.code || '',
        group: ecu.group || null,
        section: sec.name || '',
      });
    }
  }
  return out;
}

/**
 * A module's jobs that are safe to poll (no writes), sorted.
 * @param {string} sgbd
 * @returns {Promise<string[]>}
 */
async function logReadableJobs(sgbd) {
  const names = await jobNamesFor(sgbd);
  return names.filter((n) => !isWriteJob(n)).sort((a, b) => a.localeCompare(b));
}

/**
 * The measurement registers a job declares, with their comments; skips raw
 * '_' registers and JOB_STATUS.
 * @param {string} sgbd
 * @param {string} job
 * @returns {Promise<Array<{name: string, comment: string, unit: string}>>} [] when none
 */
async function logResultKeys(sgbd, job) {
  let raw;
  try {
    raw = await api(
      `/api/ecu/${String(sgbd).toLowerCase()}/results/${encodeURIComponent(job)}`
    );
  } catch (e) {
    return [];
  }
  return (Array.isArray(raw) ? raw : [])
    .map((r) => {
      if (typeof r === 'string') {
        const i = r.indexOf(' : ');
        return i < 0
          ? { name: r.trim(), comment: '', unit: '' }
          : {
              name: r.slice(0, i).trim(),
              comment: r.slice(i + 3).trim(),
              unit: '',
            };
      }
      return {
        name: (r && r.name) || '',
        comment: (r && r.comment) || '',
        unit: (r && r.unit) || '',
      };
    })
    .filter(
      (r) => r.name && !r.name.startsWith('_') && r.name !== 'JOB_STATUS'
    );
}

/** What the user has chosen to log: series id -> module, job and key. */
class LogSelection {
  constructor() {
    /** @type {Map<string, {sgbd: string, label: string, group: string|null, job: string, key: string}>} */
    this.items = new Map();
  }

  /**
   * Whether a key is selected.
   * @param {string} sgbd
   * @param {string} job
   * @param {string} key
   * @returns {boolean}
   */
  has(sgbd, job, key) {
    return this.items.has(logSeriesKey(sgbd, job, key));
  }

  /**
   * Select or deselect one key.
   * @param {{sgbd: string, label: string, group: string|null}} mod
   * @param {string} job
   * @param {string} key
   * @param {boolean} on
   * @returns {void}
   */
  set(mod, job, key, on) {
    const id = logSeriesKey(mod.sgbd, job, key);
    if (!on) {
      this.items.delete(id);
      return;
    }
    // Never log a write job.
    if (job !== LOG_PACKET_JOB && isWriteJob(job)) return;
    this.items.set(id, {
      sgbd: mod.sgbd,
      label: mod.label || mod.sgbd,
      group: mod.group || null,
      job,
      key,
    });
  }

  /**
   * Deselect one series.
   * @param {string} id - logSeriesKey
   * @returns {boolean} whether it was selected
   */
  remove(id) {
    return this.items.delete(id);
  }

  /** @returns {number} */
  get size() {
    return this.items.size;
  }

  /**
   * Forget everything.
   * @returns {void}
   */
  clear() {
    this.items.clear();
  }

  /**
   * The selection grouped by (module, job) for the scheduler.
   * @returns {Array<{sgbd: string, label: string, group: string|null, job: string, keys: string[]}>}
   */
  targets() {
    const byPair = new Map();
    for (const it of this.items.values()) {
      const k = `${String(it.sgbd).toLowerCase()}/${it.job}`;
      if (!byPair.has(k)) {
        byPair.set(k, {
          sgbd: it.sgbd,
          label: it.label,
          group: it.group,
          job: it.job,
          keys: [],
        });
      }
      byPair.get(k).keys.push(it.key);
    }
    return [...byPair.values()];
  }

  /**
   * A plain object for a saved preset.
   * @returns {Array<{sgbd: string, label: string, group: string|null, job: string, key: string}>}
   */
  toJSON() {
    return [...this.items.values()];
  }

  /**
   * Rebuild from a saved preset, dropping write jobs.
   * @param {Array<{sgbd: string, label: string, group: string|null, job: string, key: string}>} rows
   * @returns {LogSelection} this
   */
  fromJSON(rows) {
    this.items.clear();
    for (const r of rows || []) {
      if (!r || !r.sgbd || !r.job || !r.key) continue;
      this.set(
        { sgbd: r.sgbd, label: r.label || r.sgbd, group: r.group || null },
        r.job,
        r.key,
        true
      );
    }
    return this;
  }
}

// for node tests
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    logModulesFor,
    logReadableJobs,
    logResultKeys,
    LogSelection,
  };
}
