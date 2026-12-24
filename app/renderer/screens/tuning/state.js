/**
 * @file Tuning screen: shared state, constants and types. The screen is an
 * in-browser firmware editor: hex view plus named parameters from an .xdf
 * definition (parsed by window.XDF). Nothing is uploaded.
 *
 * - Loads first; reads no other piece at load time.
 */

/* exported tuningState, XDF_MIRRORS, TUNE_HEX, TN_COVER_SLOTS, TN_HISTORY_MAX, TN_KIND_LABEL, tnAdoptImage, tnAdoptDefinition, tnResetState */

/**
 * @typedef {Object} ByteRange
 * Half-open span [start, end).
 * @property {number} start
 * @property {number} end
 */

/**
 * @typedef {Object} OwnerRecord
 * The definition item that describes a run of bytes.
 * @property {XdfItem} item
 * @property {number} start
 * @property {number} end - exclusive
 */

/**
 * @typedef {Object} CoverInfo
 * @property {number} described - bytes described
 * @property {number} total - bytes in the image
 * @property {number} items - items inside the image
 */

/**
 * @typedef {Object} ByteWrite
 * One write of an edit, for undo and redo.
 * @property {number} address
 * @property {Uint8Array} before
 * @property {Uint8Array|null} after
 */

/**
 * @typedef {Object} HistoryEntry
 * @property {string} label
 * @property {ByteWrite[]} writes
 */

/**
 * @typedef {Object} TuningState
 * @property {Uint8Array|null} bin - working image
 * @property {Uint8Array|null} orig - snapshot at load
 * @property {string} fileName
 * @property {XdfFile|null} def
 * @property {string} defName
 * @property {string|null} defText - .xdf source, re-parsed after a reload
 * @property {string|null} selectedId - key of the open item
 * @property {string|null} openTable - key of the table whose dialog is open
 * @property {HistoryEntry[]} history - shared by every table dialog
 * @property {HistoryEntry[]} redo
 * @property {number} changed - bytes differing from orig
 * @property {ByteRange|null} highlight
 * @property {string} filter - tree search text
 * @property {Set<string>|null} openCats - expanded categories
 * @property {Set<string>|null} shutCats - sections collapsed while filtering
 * @property {Uint8Array|null} cover - byte -> colour slot, 0 = not described
 * @property {Int32Array|null} owner - byte -> 1-based index into `owners`
 * @property {OwnerRecord[]|null} owners
 * @property {boolean} coverOn
 * @property {CoverInfo|null} coverInfo
 * @property {Set<string>|null} kinds - kinds listed, null for all
 */

/**
 * @typedef {Object} TuningEls
 * The screen's DOM handles.
 * @property {HTMLButtonElement} loadBin
 * @property {HTMLButtonElement|null} readEcu - local builds only
 * @property {HTMLButtonElement} loadXdf
 * @property {HTMLButtonElement} browseXdf
 * @property {HTMLButtonElement} clear
 * @property {HTMLButtonElement} save
 * @property {HTMLElement} file
 * @property {HTMLElement} status
 * @property {HTMLInputElement} binInput
 * @property {HTMLInputElement} xdfInput
 * @property {HTMLElement} defs
 * @property {HTMLElement} hexPane
 * @property {HTMLElement} hexScroll
 * @property {HTMLElement} hexSpacer
 * @property {HTMLElement} hexWindow
 * @property {HTMLElement} hexEmpty
 * @property {HTMLElement} hexMeta
 * @property {HTMLButtonElement} mapToggle
 * @property {HTMLInputElement} goto
 * @property {HTMLSelectElement} cols
 * @property {HTMLElement} insp
 * @property {HTMLElement} inspRows
 * @property {HTMLInputElement} findQ
 * @property {HTMLElement} findModes
 * @property {HTMLButtonElement} findPrev
 * @property {HTMLButtonElement} findNext
 * @property {HTMLElement} findCount
 * @property {HTMLElement} hsCur
 * @property {HTMLElement} hsSel
 */

/**
 * @typedef {Object} HexView
 * What createHexView returns.
 * @property {() => void} refresh - repaint and re-run find
 * @property {(range: ByteRange, opts?: { scroll?: boolean, label?: string }) => void} selectRegion
 * @property {(off: number) => void} scrollTo
 * @property {(raw: string) => boolean} gotoExpr
 */

/**
 * @typedef {Object} TuningEditor
 * Per-visit context passed to every screen piece.
 * @property {TuningEls} els
 * @property {HexView} hex
 * @property {boolean} suppressSpotlightScroll - set while a hex click opens an item
 */

/**
 * Screen state, kept across re-renders and (via the session store) reloads.
 * @type {TuningState}
 */
const tuningState = {
  bin: null,
  orig: null,
  fileName: '',
  def: null,
  defName: '',
  defText: null,
  selectedId: null,
  openTable: null,
  history: [],
  redo: [],
  changed: 0,
  highlight: null,
  filter: '',
  /** Live mode: list only what is open on the DME. */
  liveOnly: false,
  openCats: null,
  shutCats: null,
  cover: null,
  owner: null,
  owners: null,
  coverOn: true,
  coverInfo: null,
  kinds: null,
};

/**
 * Mirrors of the shared definition library, tried in turn.
 * @type {string[]}
 */
const XDF_MIRRORS = hfFolderMirrors(HF_FILES_MIRRORS, 'tuning/xdf/');

/**
 * Hex grid geometry; BYTES_PER_ROW follows the user's column choice.
 */
const TUNE_HEX = {
  BYTES_PER_ROW: 16,
  DEFAULT_COLS: 16,
  ROW_H: 20,
  OVERSCAN: 8,
};

/** Colour slots the coverage map rotates through. */
const TN_COVER_SLOTS = 8;

/** Undo entries kept per image. */
const TN_HISTORY_MAX = 500;

/**
 * Badge text per item kind.
 * @type {Object<string, string>}
 */
const TN_KIND_LABEL = {
  constant: 'VAL',
  flag: 'FLG',
  table: 'TBL',
  patch: 'PATCH',
};

/**
 * Make `bytes` the working image with a fresh baseline and empty history.
 * @param {Uint8Array} bytes
 * @param {string} fileName
 * @returns {void}
 */
function tnAdoptImage(bytes, fileName) {
  // An open table and live-mode's read marks belong to the image being replaced.
  if (typeof tnTableCloseOpen === 'function') tnTableCloseOpen();
  if (typeof tnLiveImageReplaced === 'function') tnLiveImageReplaced();
  tuningState.bin = bytes;
  tuningState.history = [];
  tuningState.redo = [];
  tuningState.orig = bytes.slice();
  tuningState.fileName = fileName;
  tuningState.changed = 0;
  tuningState.highlight = null;
}

/**
 * Make `def` the open definition and reset the tree's view state.
 * @param {XdfFile} def
 * @param {string} text - source, for the session store
 * @param {string} name
 * @returns {void}
 */
function tnAdoptDefinition(def, text, name) {
  if (typeof tnTableCloseOpen === 'function') tnTableCloseOpen();
  tuningState.def = def;
  tuningState.defText = text;
  tuningState.defName = name;
  tuningState.selectedId = null;
  tuningState.kinds = null;
  tuningState.openCats = null;
  tuningState.shutCats = null;
}

/**
 * Drop everything held in memory.
 * @returns {void}
 */
function tnResetState() {
  if (typeof tnTableCloseOpen === 'function') tnTableCloseOpen();
  if (typeof tnLiveImageReplaced === 'function') tnLiveImageReplaced();
  tuningState.bin = null;
  tuningState.orig = null;
  tuningState.fileName = '';
  tuningState.def = null;
  tuningState.defText = null;
  tuningState.defName = '';
  tuningState.selectedId = null;
  tuningState.openTable = null;
  tuningState.history = [];
  tuningState.redo = [];
  tuningState.highlight = null;
  tuningState.changed = 0;
  tuningState.filter = '';
  tuningState.kinds = null;
  tuningState.openCats = null;
  tuningState.shutCats = null;
  tuningState.cover = null;
  tuningState.owner = null;
  tuningState.owners = null;
  tuningState.coverInfo = null;
}
