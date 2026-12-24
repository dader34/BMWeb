/**
 * @file Tuning screen: byte-level undo and redo for the table editor. One
 * history per image, kept on tuningState and saved with the session.
 */

/* exported tnCreateEditHistory, tnRecordEdit */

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
 * Whether the image still holds what one side of an undo step wrote.
 * @param {HistoryEntry} entry
 * @param {'before'|'after'} side
 * @returns {boolean}
 */
function tnEntryStands(entry, side) {
  const want = new Map();
  for (const w of entry.writes) {
    if (!w[side]) continue;
    for (let i = 0; i < w[side].length; i++) {
      const at = w.address + i;
      // Writes may overlap: the first "before" and the last "after" count.
      if (side === 'after' || !want.has(at)) want.set(at, w[side][i]);
    }
  }
  for (const [at, v] of want) if (tuningState.bin[at] !== v) return false;
  return true;
}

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
    if (
      before.length === bytes.length &&
      before.every((v, i) => v === bytes[i])
    )
      return true; // nothing to change
    const ok = tnWriteBytes(ed, address, bytes);
    if (ok && batch)
      batch.push({ address, before, after: Uint8Array.from(bytes) });
    return ok;
  }

  /**
   * Take the next step off a stack; null when it cannot be replayed, said why.
   * @param {HistoryEntry[]} stack
   * @param {'before'|'after'} side - what the image must hold now
   * @returns {HistoryEntry|null}
   */
  function take(stack, side) {
    const entry = stack[stack.length - 1];
    if (typeof tnLiveUnread === 'function') {
      const unread = entry.writes.filter((w) =>
        tnLiveUnread(w.address, w.before.length)
      );
      for (const w of unread) tnLiveReadFirst(w.address, w.before.length);
      if (unread.length) {
        hooks.onInfo(TN_LIVE_UNREAD);
        return null;
      }
    }
    stack.pop();
    if (tnEntryStands(entry, side)) return entry;
    tnSaveSoon();
    hooks.onStateChange();
    hooks.onInfo(`${entry.label} skipped: its values have changed since`);
    return null;
  }

  function undo() {
    if (!tuningState.history.length) return false;
    const entry = take(tuningState.history, 'after');
    if (!entry) return true;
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
    if (!tuningState.redo.length) return false;
    const entry = take(tuningState.redo, 'before');
    if (!entry) return true;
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

/**
 * Make one edit outside the table dialog as an undo step.
 * @param {TuningEditor} ed
 * @param {string} label
 * @param {number} address
 * @param {Uint8Array} bytes
 * @returns {boolean} false when it was refused
 */
function tnRecordEdit(ed, label, address, bytes) {
  const history = tnCreateEditHistory(ed, {
    onReplay() {},
    onStateChange: () => {
      if (!tnOpenTable) return;
      tnTableRefresh(tnOpenTable);
      tnTableUpdateOpState(tnOpenTable);
      if (tnOpenTable.labelDone) tnOpenTable.labelDone();
    },
    onInfo() {},
  });
  history.begin();
  const ok = history.write(address, bytes);
  history.end(label);
  return ok;
}
