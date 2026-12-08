/**
 * @file Keeps the Tuning screen's files and view state across a reload, in
 * IndexedDB. Best effort: every call resolves.
 */

(function (root) {
  'use strict';

  const DB_NAME = 'bmweb-tuning';
  const DB_VERSION = 1;
  const STORE = 'session';
  const KEY = 'current';
  /** Records with another version are ignored. */
  const RECORD_VERSION = 1;

  const SAVE_DEBOUNCE_MS = 700;

  /**
   * @typedef {Object} TuningSessionState
   * @property {string} [fileName]
   * @property {string} [defName]
   * @property {Uint8Array|null} [bin]
   * @property {Uint8Array|null} [orig]
   * @property {string|null} [defText]
   * @property {string} [filter]
   * @property {boolean} [coverOn]
   * @property {Set<string>|null} [kinds]
   * @property {Set<string>|null} [openCats]
   * @property {string|null} [openTable]
   * @property {HistoryEntry[]} [history]
   * @property {HistoryEntry[]} [redo]
   */

  /**
   * @typedef {Object} TuningSessionRecord
   * Sets come back as arrays.
   * @property {number} v
   * @property {number} savedAt - Epoch ms.
   * @property {string} fileName
   * @property {string} defName
   * @property {Uint8Array|null} bin
   * @property {Uint8Array|null} orig
   * @property {string|null} defText
   * @property {string} filter
   * @property {boolean} coverOn
   * @property {string[]|null} kinds
   * @property {string[]|null} openCats
   * @property {string|null} openTable
   * @property {HistoryEntry[]} history
   * @property {HistoryEntry[]} redo
   */

  /**
   * Open the database, or resolve null when storage is unavailable.
   * @returns {Promise<IDBDatabase|null>}
   */
  function open() {
    return new Promise((resolve) => {
      let req;
      try {
        if (typeof indexedDB === 'undefined' || !indexedDB)
          return resolve(null);
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (e) {
        return resolve(null); // policy-blocked storage
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }

  /**
   * Run one request inside a transaction on the session store.
   * @param {IDBDatabase} db
   * @param {IDBTransactionMode} mode
   * @param {(store: IDBObjectStore) => IDBRequest|null} fn
   * @returns {Promise<*>} The request's result, or null on any failure.
   */
  function tx(db, mode, fn) {
    return new Promise((resolve) => {
      let t;
      try {
        t = db.transaction(STORE, mode);
      } catch (e) {
        return resolve(null);
      }
      const store = t.objectStore(STORE);
      let out = null;
      try {
        out = fn(store);
      } catch (e) {
        /* fall through to oncomplete */
      }
      t.oncomplete = () =>
        resolve(out && out.result !== undefined ? out.result : out);
      t.onerror = () => resolve(null);
      t.onabort = () => resolve(null);
    });
  }

  /**
   * @param {IDBDatabase} db
   * @returns {void}
   */
  function closeQuietly(db) {
    try {
      db.close();
    } catch (e) {
      /* already closing */
    }
  }

  /**
   * Copy the edit history so later edits can't alias the stored bytes.
   * @param {HistoryEntry[]|undefined} list
   * @returns {HistoryEntry[]}
   */
  function packHistory(list) {
    if (!Array.isArray(list)) return [];
    return list.map((e) => ({
      label: e.label || '',
      writes: (e.writes || []).map((w) => ({
        address: w.address,
        before: w.before ? Uint8Array.from(w.before) : null,
        after: w.after ? Uint8Array.from(w.after) : null,
      })),
    }));
  }

  /**
   * The stored history, dropping entries with no writes.
   * @param {HistoryEntry[]|undefined} list
   * @returns {HistoryEntry[]}
   */
  function unpackHistory(list) {
    return packHistory(list).filter((e) => e.writes.length);
  }

  /**
   * Save the session, copying each buffer first.
   * @param {TuningSessionState} state
   * @returns {Promise<boolean>} Whether the write landed.
   */
  async function saveSession(state) {
    const db = await open();
    if (!db) return false;
    const rec = {
      v: RECORD_VERSION,
      savedAt: Date.now(),
      fileName: state.fileName || '',
      defName: state.defName || '',
      bin: state.bin ? state.bin.slice() : null,
      orig: state.orig ? state.orig.slice() : null,
      defText: state.defText || null,
      // view state; not the selection, which would re-highlight on load
      filter: state.filter || '',
      coverOn: state.coverOn !== false,
      kinds: state.kinds ? [...state.kinds] : null,
      openCats: state.openCats ? [...state.openCats] : null,
      openTable: state.openTable || null,
      history: packHistory(state.history),
      redo: packHistory(state.redo),
    };
    const ok = await tx(db, 'readwrite', (s) => s.put(rec, KEY));
    closeQuietly(db);
    return ok !== null;
  }

  /**
   * Load the stored session, if any.
   * @returns {Promise<TuningSessionRecord|null>}
   */
  async function loadSession() {
    const db = await open();
    if (!db) return null;
    const rec = await new Promise((resolve) => {
      let t;
      try {
        t = db.transaction(STORE, 'readonly');
      } catch (e) {
        return resolve(null);
      }
      const req = t.objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
    closeQuietly(db);
    if (!rec || rec.v !== RECORD_VERSION) return null;
    // a stored ArrayBuffer needs wrapping
    if (rec.bin && !(rec.bin instanceof Uint8Array))
      rec.bin = new Uint8Array(rec.bin);
    if (rec.orig && !(rec.orig instanceof Uint8Array))
      rec.orig = new Uint8Array(rec.orig);
    rec.history = unpackHistory(rec.history);
    rec.redo = unpackHistory(rec.redo);
    return rec;
  }

  /**
   * Delete the stored session.
   * @returns {Promise<boolean>} Whether the delete landed.
   */
  async function clearSession() {
    const db = await open();
    if (!db) return false;
    const ok = await tx(db, 'readwrite', (s) => s.delete(KEY));
    closeQuietly(db);
    return ok !== null;
  }

  let timer = null;
  let pending = null;

  /**
   * Save soon, coalescing a burst of edits into one write.
   * @param {() => TuningSessionState} getState - Called when the write runs.
   * @returns {void}
   */
  function scheduleSave(getState) {
    pending = getState;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const fn = pending;
      pending = null;
      if (typeof fn === 'function') {
        try {
          saveSession(fn());
        } catch (e) {
          /* best-effort */
        }
      }
    }, SAVE_DEBOUNCE_MS);
  }

  /**
   * Write any pending save now, e.g. on pagehide.
   * @param {() => TuningSessionState} getState - Used when nothing is pending.
   * @returns {Promise<boolean>}
   */
  function flushSave(getState) {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const fn = pending || getState;
    pending = null;
    if (typeof fn !== 'function') return Promise.resolve(false);
    try {
      return saveSession(fn());
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  const api = {
    saveSession,
    loadSession,
    clearSession,
    scheduleSave,
    flushSave,
  };
  root.TuningStore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
