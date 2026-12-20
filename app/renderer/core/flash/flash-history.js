/**
 * @file Flashing session log and history in IndexedDB. Best effort: without
 * storage the app still flashes, without history.
 */
/* exported flashLog, flashHistory */

const FLASH_DB_NAME = 'bmweb-flashing';
const FLASH_DB_VERSION = 1;
const FLASH_STORE = 'sessions';

/**
 * Open the history database.
 * @returns {Promise<IDBDatabase|null>}
 */
function _flashDb() {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(FLASH_DB_NAME, FLASH_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(FLASH_STORE)) {
          db.createObjectStore(FLASH_STORE, {
            keyPath: 'id',
            autoIncrement: true,
          });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
  });
}

function _flashStamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}  `;
}

function _flashHex(bytes, max = 64) {
  const n = Math.min(bytes.length, max);
  let s = Array.from(
    bytes.subarray ? bytes.subarray(0, n) : bytes.slice(0, n),
    (b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0')
  ).join(' ');
  if (bytes.length > max) s += ` ... (${bytes.length} bytes)`;
  return s;
}

let _flashSession = null;

/** The session log every flash path writes to. */
const flashLog = {
  /** @returns {boolean} */
  get isActive() {
    return !!_flashSession;
  },
  /**
   * Begin a session, ending any running one.
   * @param {string} operation - e.g. flash-program, tcu-cal-write.
   * @param {{vin?: string, module?: string}} [car]
   * @returns {Promise<void>}
   */
  async start(operation, car = {}) {
    if (_flashSession) await flashLog.stop();
    _flashSession = {
      started: new Date(),
      operation,
      vin: car.vin || '',
      module: car.module || '',
      firstNote: null,
      lastStatus: null,
      result: 'ended',
      lines: [
        '# BMWeb Flashing/Backups log',
        `# operation: ${operation}`,
        `# started:   ${new Date().toISOString()}`,
        '',
      ],
      files: [],
    };
  },
  /**
   * Add a free-text note.
   * @param {string} text
   */
  note(text) {
    if (!_flashSession || !text) return;
    if (_flashSession.firstNote == null) _flashSession.firstNote = text;
    _flashSession.lines.push(_flashStamp() + text);
  },
  /**
   * Record the shown status line; the last one is kept.
   * @param {string} text
   */
  status(text) {
    if (!_flashSession || !text || text.startsWith('Logging to ')) return;
    _flashSession.lastStatus = text;
  },
  /**
   * Set the session's outcome (default 'ended').
   * @param {'ok'|'failed'|'cancelled'} result
   */
  outcome(result) {
    if (_flashSession) _flashSession.result = result;
  },
  /**
   * Log a job with its telegrams.
   * @param {string} name
   * @param {string} argSummary
   * @param {string} status - JOB_STATUS.
   * @param {Uint8Array|null} request - _TEL_AUFTRAG.
   * @param {Uint8Array|null} response - _TEL_ANTWORT.
   */
  job(name, argSummary, status, request, response) {
    if (!_flashSession) return;
    _flashSession.lines.push(
      `${_flashStamp()}${name}${argSummary ? ` [${argSummary}]` : ''} -> ${status || '(no status)'}`
    );
    if (request && request.length)
      _flashSession.lines.push(`    tx: ${_flashHex(request)}`);
    if (response && response.length)
      _flashSession.lines.push(`    rx: ${_flashHex(response)}`);
  },
  /**
   * Log a raw wire trace line.
   * @param {string} text
   */
  trace(text) {
    if (!_flashSession || !text) return;
    _flashSession.lines.push(_flashStamp() + text);
  },
  /**
   * Keep a copy of an image to be written, if the setting is on.
   * @param {string} name - File name.
   * @param {Uint8Array} bytes
   */
  attach(name, bytes) {
    if (!_flashSession || !bytes) return;
    if (!Settings.get('flashKeepFiles', false)) return;
    _flashSession.files.push({ name, bytes: Uint8Array.from(bytes) });
    _flashSession.lines.push(
      `${_flashStamp()}copy of the image written kept: ${name} (${bytes.length} bytes)`
    );
  },
  /**
   * End the session and record it.
   * @returns {Promise<Object|null>} The entry, or null when none ran.
   */
  async stop() {
    const s = _flashSession;
    if (!s) return null;
    _flashSession = null;
    s.lines.push('', `# ended: ${new Date().toISOString()}`);
    const entry = {
      started: s.started.getTime(),
      seconds: Math.round((Date.now() - s.started.getTime()) / 100) / 10,
      operation: s.operation,
      vin: s.vin,
      module: s.module,
      details: s.firstNote || '',
      status: s.lastStatus || '',
      result: s.result,
      log: s.lines.join('\n'),
      files: s.files,
    };
    await flashHistory._append(entry);
    return entry;
  },
};

/** Recorded sessions, newest first. */
const flashHistory = {
  /** @type {(() => void)[]} */
  _listeners: [],
  /**
   * @param {() => void} fn - Called on every change.
   */
  onChange(fn) {
    flashHistory._listeners.push(fn);
  },
  _notify() {
    for (const fn of flashHistory._listeners) {
      try {
        fn();
      } catch (e) {
        /* ignore listener errors */
      }
    }
  },
  async _append(entry) {
    const db = await _flashDb();
    if (db) {
      await new Promise((resolve) => {
        try {
          const tx = db.transaction(FLASH_STORE, 'readwrite');
          tx.objectStore(FLASH_STORE).add(entry);
          tx.oncomplete = resolve;
          tx.onerror = resolve;
          tx.onabort = resolve;
        } catch (e) {
          resolve();
        }
      });
      db.close();
    }
    flashHistory._notify();
  },
  /**
   * List entries newest first, without logs and files.
   * @returns {Promise<Object[]>}
   */
  async load() {
    const db = await _flashDb();
    if (!db) return [];
    const rows = await new Promise((resolve) => {
      try {
        const out = [];
        const req = db
          .transaction(FLASH_STORE, 'readonly')
          .objectStore(FLASH_STORE)
          .openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return resolve(out);
          const v = c.value;
          out.push({
            id: v.id,
            started: v.started,
            seconds: v.seconds,
            operation: v.operation,
            vin: v.vin,
            module: v.module,
            details: v.details,
            status: v.status,
            result: v.result,
            hasLog: !!v.log,
            // A saved logging run (screens/logging/replay.js).
            hasData: !!v.dataLog,
            fileCount: (v.files || []).length,
          });
          c.continue();
        };
        req.onerror = () => resolve(out);
      } catch (e) {
        resolve([]);
      }
    });
    db.close();
    rows.sort((a, b) => b.started - a.started);
    return rows;
  },
  /**
   * One entry in full.
   * @param {number} id
   * @returns {Promise<Object|null>}
   */
  async get(id) {
    const db = await _flashDb();
    if (!db) return null;
    const row = await new Promise((resolve) => {
      try {
        const req = db
          .transaction(FLASH_STORE, 'readonly')
          .objectStore(FLASH_STORE)
          .get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
    db.close();
    return row;
  },
  /**
   * Delete one session.
   * @param {number} id
   * @returns {Promise<void>}
   */
  async remove(id) {
    const db = await _flashDb();
    if (db) {
      await new Promise((resolve) => {
        try {
          const tx = db.transaction(FLASH_STORE, 'readwrite');
          tx.objectStore(FLASH_STORE).delete(id);
          tx.oncomplete = resolve;
          tx.onerror = resolve;
          tx.onabort = resolve;
        } catch (e) {
          resolve();
        }
      });
      db.close();
    }
    flashHistory._notify();
  },
  /** Delete every session. @returns {Promise<void>} */
  async clear() {
    const db = await _flashDb();
    if (db) {
      await new Promise((resolve) => {
        try {
          const tx = db.transaction(FLASH_STORE, 'readwrite');
          tx.objectStore(FLASH_STORE).clear();
          tx.oncomplete = resolve;
          tx.onerror = resolve;
          tx.onabort = resolve;
        } catch (e) {
          resolve();
        }
      });
      db.close();
    }
    flashHistory._notify();
  },
  /**
   * Display name for an operation.
   * @param {string} operation
   * @returns {string}
   */
  describe(operation) {
    switch (operation) {
      case 'data-log':
        return 'Data log';
      case 'flash-tune':
        return 'Flash tune';
      case 'flash-program':
        return 'Flash program';
      case 'quick-flash':
        return 'Quick flash';
      case 'verify-program':
        return 'Finish programming';
      case 'read-dme':
        return 'Read DME';
      case 'read-maps':
        return 'Read installed maps';
      case 'tcu-cal-write':
        return 'Write TCU calibration';
      case 'tcu-program-write':
        return 'Write TCU program';
      case 'tcu-cal-read':
        return 'Read TCU calibration';
      case 'tcu-full-read':
        return 'Read TCU';
      case 'tcu-log-clear':
        return 'Clear TCU programming log';
      default:
        return operation || '';
    }
  },
};

if (typeof window !== 'undefined') {
  window.flashLog = flashLog;
  window.flashHistory = flashHistory;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { flashLog, flashHistory };
}
