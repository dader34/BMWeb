/**
 * @file On file://, where fetch() is blocked, reads app data through a
 * folder handle the user picks once (File System Access API). The handle is
 * kept in IndexedDB so reloads reconnect. Inactive on http(s).
 */

(function () {
  'use strict';

  const IS_FILE =
    typeof location !== 'undefined' && location.protocol === 'file:';
  const HAS_API =
    typeof window !== 'undefined' &&
    typeof window.showDirectoryPicker === 'function';

  /** @type {FileSystemDirectoryHandle|null} */
  let dirHandle = null;
  /** @type {Promise<boolean>|null} one-shot init */
  let ready = null;

  /**
   * Whether this page uses the picked folder (file:// with the picker API).
   * @returns {boolean}
   */
  function offlineFsActive() {
    return IS_FILE && HAS_API;
  }

  /**
   * Whether a folder handle is in hand.
   * @returns {boolean}
   */
  function offlineFsReady() {
    return !!dirHandle;
  }

  // ---- IndexedDB handle store ----
  const DB = 'bmweb-offline';
  const STORE = 'fs';
  // each copy on disk remembers its own folder: copies hold different data
  const KEY = `root:${typeof location !== 'undefined' ? location.pathname.replace(/[^/]*$/, '') : ''}`;
  const DB_VERSION = 1;

  /**
   * Run one request against the handle store.
   * @param {IDBTransactionMode} mode
   * @param {(store: IDBObjectStore) => IDBRequest} fn
   * @returns {Promise<any>} Result once the transaction commits.
   */
  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      let req;
      try {
        req = indexedDB.open(DB, DB_VERSION);
      } catch (e) {
        reject(e);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('the handle store is in use'));
      req.onsuccess = () => {
        const db = req.result;
        const fail = (e) => {
          db.close();
          reject(e);
        };
        try {
          const tx = db.transaction(STORE, mode);
          const r = fn(tx.objectStore(STORE));
          tx.oncomplete = () => {
            db.close();
            resolve(r && r.result);
          };
          tx.onerror = () => fail(tx.error);
          tx.onabort = () => fail(tx.error);
        } catch (e) {
          fail(e);
        }
      };
    });
  }

  /**
   * Remember a folder handle (best effort).
   * @param {FileSystemDirectoryHandle} h
   * @returns {Promise<void>}
   */
  const saveHandle = (h) =>
    idb('readwrite', (st) => st.put(h, KEY)).catch(() => {});
  /**
   * The remembered folder handle, or null.
   * @returns {Promise<FileSystemDirectoryHandle|null>}
   */
  const loadHandle = () =>
    idb('readonly', (st) => st.get(KEY)).catch(() => null);
  /**
   * Forget the remembered handle (best effort).
   * @returns {Promise<void>}
   */
  const clearHandle = () =>
    idb('readwrite', (st) => st.delete(KEY)).catch(() => {});

  // ---- permission ----

  /**
   * Whether the handle is readable, asking the user when `prompt` is set.
   * @param {FileSystemDirectoryHandle|null} h
   * @param {boolean} prompt - Needs a user gesture.
   * @returns {Promise<boolean>}
   */
  async function hasReadPerm(h, prompt) {
    if (!h || !h.queryPermission) return true; // older browsers: assume usable
    const opts = { mode: 'read' };
    if ((await h.queryPermission(opts)) === 'granted') return true;
    if (!prompt) return false;
    return (await h.requestPermission(opts)) === 'granted';
  }

  // ---- folder check ----

  /**
   * Whether the folder holds api/chassis.json.
   * @param {FileSystemDirectoryHandle} h
   * @returns {Promise<boolean>}
   */
  async function looksLikeAppFolder(h) {
    try {
      const api = await h.getDirectoryHandle('api');
      await api.getFileHandle('chassis.json');
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The app folder for a picked folder: itself, or the files folder a
   * one-app zip keeps beside its index.html.
   * @param {FileSystemDirectoryHandle} h
   * @returns {Promise<FileSystemDirectoryHandle|null>}
   */
  async function appFolderIn(h) {
    if (await looksLikeAppFolder(h)) return h;
    try {
      const inner = await h.getDirectoryHandle('files');
      return (await looksLikeAppFolder(inner)) ? inner : null;
    } catch {
      return null;
    }
  }

  // ---- file reads ----

  /**
   * A 404 Response.
   * @returns {Response}
   */
  function notFound() {
    return new Response(null, { status: 404, statusText: 'Not Found' });
  }

  /**
   * Read one file from the picked folder as a fetch-like Response (404 when missing).
   * @param {string} path - App-relative; query and hash ignored.
   * @returns {Promise<Response>}
   */
  async function offlineReadFile(path) {
    if (!dirHandle) return notFound();
    const clean = String(path)
      .replace(/^\.?\//, '')
      .split('?')[0]
      .split('#')[0];
    if (!clean) return notFound();
    const parts = clean.split('/').filter(Boolean);
    const file = parts.pop();
    let dir = dirHandle;
    try {
      for (const seg of parts) dir = await dir.getDirectoryHandle(seg);
      const fh = await dir.getFileHandle(file);
      const f = await fh.getFile();
      const buf = await f.arrayBuffer();
      // length lets progress readers show a percentage
      return new Response(buf, {
        status: 200,
        statusText: 'OK',
        headers: { 'Content-Length': String(buf.byteLength) },
      });
    } catch {
      return notFound();
    }
  }

  /**
   * A folder under the picked folder, for code that reads many of its files.
   * @param {string} path - App-relative.
   * @returns {Promise<FileSystemDirectoryHandle|null>} null when there is none.
   */
  async function offlineDirectory(path) {
    if (!dirHandle) return null;
    let dir = dirHandle;
    try {
      for (const seg of String(path).split('/').filter(Boolean))
        dir = await dir.getDirectoryHandle(seg);
      return dir;
    } catch {
      return null;
    }
  }

  // ---- pick overlay ----

  /** Inline styles: may run before the app CSS loads. */
  const OVERLAY_STYLE = [
    'position:fixed',
    'inset:0',
    'z-index:99999',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'background:#0b0b0d',
    'color:#f2f2f4',
    'font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
  ].join(';');

  /** App logo, inline. */
  const OVERLAY_LOGO =
    '<svg width="56" height="56" viewBox="0 0 100 100" role="img" aria-label="BMWeb">' +
    '<circle cx="50" cy="50" r="48" fill="#11161c" stroke="#9aa6b2" stroke-width="3"/>' +
    '<clipPath id="ofs-disc"><circle cx="50" cy="50" r="31"/></clipPath>' +
    '<g clip-path="url(#ofs-disc)">' +
    '<rect x="19" y="19" width="31" height="31" fill="#eef2f5"/>' +
    '<rect x="50" y="50" width="31" height="31" fill="#eef2f5"/>' +
    '<rect x="50" y="19" width="31" height="31" fill="#ff9e2c"/>' +
    '<rect x="19" y="50" width="31" height="31" fill="#ff9e2c"/>' +
    '</g>' +
    '<circle cx="50" cy="50" r="31" fill="none" stroke="#0a0d11" stroke-width="2"/>' +
    '</svg>';

  /**
   * The overlay's markup.
   * @param {boolean} restore - Re-grant wording instead of first pick.
   * @returns {string}
   */
  function overlayHtml(restore) {
    return (
      '<div style="max-width:460px;padding:32px;text-align:center">' +
      '<div style="margin-bottom:14px">' +
      OVERLAY_LOGO +
      '</div>' +
      '<div style="font-size:20px;font-weight:600;margin-bottom:8px">' +
      (restore ? 'Restore folder access' : 'BMWeb offline') +
      '</div>' +
      '<div style="opacity:.75;margin-bottom:24px">' +
      (restore
        ? 'Click below and re-select this BMWeb folder so it can load car data.'
        : 'Select this BMWeb folder so the app can load its car data. ' +
          'Choose the folder that contains this page (it has an "api" folder inside).') +
      '</div>' +
      '<button id="offline-fs-pick" style="' +
      'appearance:none;border:0;border-radius:10px;padding:12px 22px;' +
      'font:600 15px/1 inherit;color:#0b0b0d;background:#4da3ff;cursor:pointer">' +
      'Select folder</button>' +
      '<div id="offline-fs-msg" style="min-height:20px;margin-top:16px;' +
      'font-size:13px;color:#ff8080"></div>' +
      '<div style="margin-top:20px;font-size:12px;opacity:.5">' +
      'Chrome or Edge. Or serve this folder over any local web server and ' +
      'open it there instead.</div>' +
      '</div>'
    );
  }

  /**
   * Show the pick overlay until a valid folder is chosen and saved.
   * @param {{restore?: boolean}} [opts]
   * @returns {Promise<boolean>} Resolves true only.
   */
  function showPicker(opts) {
    opts = opts || {};
    return new Promise((resolve) => {
      const prev = document.getElementById('offline-fs-overlay');
      if (prev) prev.remove();
      const ov = document.createElement('div');
      ov.id = 'offline-fs-overlay';
      ov.setAttribute('style', OVERLAY_STYLE);
      ov.innerHTML = overlayHtml(!!opts.restore);
      document.body.appendChild(ov);
      const msg = ov.querySelector('#offline-fs-msg');
      const btn = ov.querySelector('#offline-fs-pick');
      btn.onclick = async () => {
        msg.textContent = '';
        let h;
        try {
          h = await window.showDirectoryPicker({
            id: 'bmweb-root',
            mode: 'read',
          });
        } catch (e) {
          if (e && e.name === 'AbortError') {
            msg.textContent = 'Cancelled. Click Select folder to try again.';
            return;
          }
          msg.textContent =
            e && e.message ? e.message : 'Could not open the folder picker.';
          return;
        }
        if (!(await hasReadPerm(h, true))) {
          msg.textContent = 'Read permission was not granted.';
          return;
        }
        const app = await appFolderIn(h);
        if (!app) {
          msg.textContent =
            'That folder is not a BMWeb copy (no api/chassis.json). ' +
            'Pick the folder that holds index.html.';
          return;
        }
        dirHandle = app;
        await saveHandle(app);
        ov.remove();
        resolve(true);
      };
    });
  }

  // ---- init ----

  /**
   * Restore the remembered folder, or ask for one. One-shot.
   * @returns {Promise<boolean>} false where the offline folder does not apply.
   */
  async function initOfflineFs() {
    if (!offlineFsActive()) return false;
    if (ready) return ready;
    ready = (async () => {
      let saved;
      try {
        saved = await loadHandle();
      } catch {
        saved = null;
      }
      if (saved) {
        const granted = await hasReadPerm(saved, false);
        if (granted && (await looksLikeAppFolder(saved))) {
          dirHandle = saved;
          return true;
        }
        if (!granted) {
          // permission expired: re-grant needs a click
          const okNow = await showPicker({ restore: true });
          if (okNow) return true;
        }
        // stale: forget it and pick anew
        await clearHandle();
      }
      return showPicker({ restore: false });
    })();
    return ready;
  }

  window.offlineFsActive = offlineFsActive;
  window.offlineFsReady = offlineFsReady;
  window.offlineReadFile = offlineReadFile;
  window.offlineDirectory = offlineDirectory;
  window.initOfflineFs = initOfflineFs;
})();
