/**
 * @file Saves a module's coding data before each write, newest first,
 * capped. Published as the `CodingBackup` global.
 */

/**
 * One stored backup.
 * @typedef {Object} BackupRecord
 * @property {string} sgbd
 * @property {string} netto - Uppercase hex.
 * @property {string} at - ISO timestamp.
 * @property {string|null} chassis
 * @property {number|null} ci - Coding index.
 * @property {string|null} note
 */

(function (root) {
  'use strict';

  const BACKUP_KEY = 'bmweb.coding.backups';
  const BACKUP_MAX = 50;

  /**
   * localStorage, or null when unavailable.
   * @returns {Storage|null}
   */
  function backupStore() {
    try {
      if (typeof localStorage !== 'undefined') return localStorage;
    } catch (e) {
      /* unavailable */
    }
    return null;
  }

  /**
   * Save a module's coding data before a write. Never throws; returns null
   * so the caller can warn that the write is unbacked.
   * @param {string} sgbd
   * @param {string} nettoHex - Separators ignored.
   * @param {{now?: Date, chassis?: string|null, ci?: number|null, note?: string|null}} [meta]
   * @returns {BackupRecord|null}
   */
  function saveCodingBackup(sgbd, nettoHex, meta = {}) {
    const store = backupStore();
    if (!store) return null;
    /** @type {BackupRecord} */
    const rec = {
      sgbd: String(sgbd),
      netto: String(nettoHex || '')
        .replace(/[^0-9a-fA-F]/g, '')
        .toUpperCase(),
      at: (meta.now instanceof Date ? meta.now : new Date()).toISOString(),
      chassis: meta.chassis || null,
      ci: meta.ci == null ? null : meta.ci,
      note: meta.note || null,
    };
    if (!rec.netto) return null;
    try {
      const prev = JSON.parse(store.getItem(BACKUP_KEY) || '[]');
      const list = Array.isArray(prev) ? prev : [];
      list.unshift(rec);
      store.setItem(BACKUP_KEY, JSON.stringify(list.slice(0, BACKUP_MAX)));
      return rec;
    } catch (e) {
      return null; // never block the write
    }
  }

  /**
   * Stored backups, newest first.
   * @param {string} [sgbd] - Filter to one module.
   * @returns {BackupRecord[]}
   */
  function listCodingBackups(sgbd) {
    const store = backupStore();
    if (!store) return [];
    try {
      const list = JSON.parse(store.getItem(BACKUP_KEY) || '[]');
      if (!Array.isArray(list)) return [];
      return sgbd
        ? list.filter((r) => r && String(r.sgbd) === String(sgbd))
        : list;
    } catch (e) {
      return [];
    }
  }

  const api = { saveCodingBackup, listCodingBackups };
  if (typeof root !== 'undefined') {
    root.saveCodingBackup = saveCodingBackup;
    root.listCodingBackups = listCodingBackups;
    root.CodingBackup = api;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
