/**
 * @file What one run of the .IPO VM produces: lines, menu items, jobs,
 * dialogs and navigation.
 */

/**
 * One drawn cell of a line.
 * @typedef {object} IpoElement
 * @property {'text'|'value'|'lamp'|'gauge'} t
 * @property {string} [s] - text
 * @property {string} [key] - result key
 * @property {string[]} [also] - other keys in a joined value
 * @property {Record<string, string>} [map] - lookup table for the value
 * @property {string} [unit] - unit result key
 * @property {number} [row] - row within its line
 * @property {number} [col]
 * @property {number} [lrow] - the script's own row
 * @property {number} [min]
 * @property {number} [max]
 * @property {number} [warnLo] - valid band low edge
 * @property {number} [warnHi] - valid band high edge
 * @property {string} [fmt] - display format ("6.2")
 * @property {string} [on] - lamp's on text
 * @property {string} [off] - lamp's off text
 * @property {IpoColor} [color]
 */

/**
 * A setcolor pair of palette indices.
 * @typedef {object} IpoColor
 * @property {number} fg
 * @property {number} bk
 */

/**
 * One LINE block's output.
 * @typedef {object} IpoLine
 * @property {string|null} label - the line's name
 * @property {IpoElement[]} elements
 * @property {string} [jobArg] - job argument it was drawn for
 */

/**
 * A menu key and what pressing it does.
 * @typedef {object} IpoItem
 * @property {number} nr - F-key number (11..20 = shifted)
 * @property {string} [label]
 * @property {boolean} [fromSetitem] - declared by setitem()
 * @property {number|null} [on] - 1 shows the key, 0 hides it
 * @property {string} [menu]
 * @property {string} [screen]
 * @property {string} [job]
 * @property {string} [jobArg]
 * @property {boolean} [stateJob] - the job sits in a state machine
 * @property {string} [stateEnter]
 * @property {boolean} [faultRead]
 * @property {string[]} [prompt]
 * @property {string[]} [messages]
 * @property {string} [action] - select | deselect | exit | printscreen
 * @property {boolean} [appTool] - handled by the app
 * @property {[number, IpoValue]} [_sel] - record index it selects
 */

/**
 * A job the run sent.
 * @typedef {object} IpoJobRecord
 * @property {string} job
 * @property {string|null} sgbd
 * @property {string} [arg] - absent when fed by an input dialog
 */

/**
 * A message box the run opened.
 * @typedef {object} IpoMessage
 * @property {string} title
 * @property {string|null} body
 */

/** Everything one run of a proc emitted. */
class Emissions {
  constructor() {
    /** @type {string|null} */
    this.title = null;
    /** @type {IpoItem[]} */
    this.items = [];
    /** @type {IpoLine[]} */
    this.lines = [];
    /** @type {IpoJobRecord[]} */
    this.jobs = [];
    /** @type {string|null} */
    this.menu = null;
    /** @type {string|null} */
    this.screen = null;
    /** @type {IpoMessage[]} */
    this.messages = [];
    /** @type {string[]} every builtin called, in order */
    this.calls = [];
    /** @type {string[]} state labels the run paused at */
    this.states = [];
    /** @type {string[]} result keys read */
    this.reads = [];
    /** @type {Set<string>} result keys a branch decided on */
    this.predicateReads = new Set();
    /** @type {string|null} script a scriptchange() names */
    this.scriptChange = null;
    /**
     * Screen areas blanked, in script coordinates.
     * @type {{row: number, col: number, h: number, w: number}[]}
     */
    this.clears = [];
    /**
     * The file viewopen() shows.
     * @type {{path: string, lines: string[]}|null}
     */
    this.view = null;
    /**
     * viewclose() ran; ignored when a later viewopen left a view.
     * @type {boolean}
     */
    this.viewClose = false;
    /**
     * The current setcolor colour.
     * @type {IpoColor|null}
     */
    this.color = null;
    /**
     * True when the screen re-runs on a timer; null without setscreen.
     * @type {boolean|null}
     */
    this.screenFrequent = null;
    /** @type {boolean} clear the screen before the next cycle */
    this.blank = false;
    /** @type {boolean} the script ended itself */
    this.exit = false;
    /**
     * The state machine setstate() entered.
     * @type {string|null}
     */
    this.stateEnter = null;
    /** @type {boolean} clear the Select line filter */
    this.deselect = false;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Emissions };
}
