/**
 * @file Tuning screen: byte-level undo and redo for the table editor. One
 * history per image, kept on tuningState and saved with the session.
 */

/* exported tnCreateEditHistory */

/**
 * @typedef {Object} EditHistoryHooks
 * @property {() => void} onReplay - repaint after undo/redo
 * @property {() => void} onStateChange - undo/redo availability may have changed
 * @property {(msg: string) => void} onInfo
 */

/**
 * @typedef {Object} EditHistory
 * @property {() => void} begin - start one operation
 * @property {(label: string) => void} end - close it as one undo step
 * @property {(address: number, bytes: Uint8Array) => boolean} write - Route
 *   every image change in a dialog through here so undo sees it.
 * @property {() => boolean} undo
 * @property {() => boolean} redo
 */

/**
 * Build the history controller for one dialog.
 * @param {TuningEditor} ed
 * @param {EditHistoryHooks} hooks
 * @returns {EditHistory}
 */
function tnCreateEditHistory(ed, hooks) {
  let batch = null; // writes of the running operation

  function begin() {
    batch = [];
  }

  function end(label) {
    if (batch && batch.length) {
      tuningState.history.push({ label, writes: batch });
      if (tuningState.history.length > TN_HISTORY_MAX)
        tuningState.history.splice(
          0,
          tuningState.history.length - TN_HISTORY_MAX
        );
      tuningState.redo.length = 0;
      tnSaveSoon();
    }
    batch = null;
    hooks.onStateChange();
  }

  function write(address, bytes) {
    const before = tuningState.bin.slice(address, address + bytes.length);
    const ok = tnWriteBytes(ed, address, bytes);
    if (ok && batch)
      batch.push({ address, before, after: Uint8Array.from(bytes) });
    return ok;
  }

  function undo() {
    const entry = tuningState.history.pop();
    if (!entry) return false;
    // Backwards, as writes may overlap.
    for (let i = entry.writes.length - 1; i >= 0; i--) {
      const w = entry.writes[i];
      tnWriteBytes(ed, w.address, w.before);
    }
    tuningState.redo.push(entry);
    tnSaveSoon();
    hooks.onReplay();
    hooks.onStateChange();
    hooks.onInfo(`undid ${entry.label}`);
    return true;
  }

  function redo() {
    const entry = tuningState.redo.pop();
    if (!entry) return false;
    for (const w of entry.writes) {
      if (w.after) tnWriteBytes(ed, w.address, w.after);
    }
    tuningState.history.push(entry);
    tnSaveSoon();
    hooks.onReplay();
    hooks.onStateChange();
    hooks.onInfo(`redid ${entry.label}`);
    return true;
  }

  return { begin, end, write, undo, redo };
}
