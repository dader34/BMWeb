/**
 * @file Open-document tabs above the wiring panes, saved per chassis.
 */

import { esc } from './shell.mjs';
import { WIRING_KIND_LABEL } from './archive.mjs';

/**
 * A tab's document: a wiring leaf, an ISTA document or a glossary leaf.
 * @typedef {Object} WiringTabEntry
 * @property {string} name - title shown on the tab
 * @property {string} kind - leaf kind or ISTA INFOTYPE ('' when unknown)
 * @property {string} [doc] - SP doc id, or "d:<id>" for an ISTA document
 * @property {string | number} [docId] - bare ISTA document id
 * @property {boolean} [isDoc] - true for an ISTA document
 * @property {string[]} [trail] - folder path (present on index entries)
 */

/**
 * One chassis's saved tabs.
 * @typedef {Object} WiringTabsState
 * @property {WiringTabEntry[]} open - the open tabs, left to right
 * @property {string | null} active - key (wiringTabKey) of the active tab
 */

/** localStorage key for the saved tabs, keyed by chassis. */
export const WIRING_TABS_KEY = 'wiring.tabs';

/**
 * Read one chassis's saved workspace.
 * @param {string} chassisId - chassis code, any case
 * @returns {WiringTabsState}
 */
export function wiringTabsLoad(chassisId) {
  try {
    const all = JSON.parse(localStorage.getItem(WIRING_TABS_KEY) || '{}');
    const st = all[chassisId.toUpperCase()];
    if (st && Array.isArray(st.open)) return st;
  } catch {
    /* ignore */
  }
  return { open: [], active: null };
}

/**
 * Save one chassis's workspace.
 * @param {string} chassisId - chassis code, any case
 * @param {WiringTabsState} state
 * @returns {void}
 */
export function wiringTabsSave(chassisId, state) {
  try {
    const all = JSON.parse(localStorage.getItem(WIRING_TABS_KEY) || '{}');
    all[chassisId.toUpperCase()] = {
      open: state.open.map((t) => ({ doc: t.doc, name: t.name, kind: t.kind })),
      active: state.active,
    };
    localStorage.setItem(WIRING_TABS_KEY, JSON.stringify(all));
  } catch {
    /* quota or private mode */
  }
}

/**
 * A tab's key: its doc id, or "glossary:<name>" for a glossary leaf.
 * @param {WiringTabEntry | null | undefined} entry
 * @returns {string | null | undefined}
 */
export function wiringTabKey(entry) {
  return entry && (entry.doc || 'glossary:' + (entry.name || ''));
}

/** The tab strip; the screen draws documents through its hooks. */
export class WiringTabStrip {
  /**
   * @param {HTMLElement} el - the strip container
   * @param {string} chassisId - chassis the tabs are saved under
   * @param {{render: (entry: WiringTabEntry) => void, empty: () => void}} hooks
   *   - draw a document; draw the placeholder
   */
  constructor(el, chassisId, hooks) {
    this.el = el;
    this.chassisId = chassisId;
    this.hooks = hooks;
    /** @type {WiringTabEntry[]} */
    this.open = [];
    /** @type {string | null} */
    this.active = null;
  }

  /**
   * Save the tabs.
   * @returns {void}
   */
  persist() {
    wiringTabsSave(this.chassisId, { open: this.open, active: this.active });
  }

  /**
   * Is a tab for this entry open?
   * @param {WiringTabEntry} entry
   * @returns {boolean}
   */
  has(entry) {
    return this.open.some((t) => wiringTabKey(t) === wiringTabKey(entry));
  }

  /**
   * Is this entry the active tab?
   * @param {WiringTabEntry} entry
   * @returns {boolean}
   */
  isActive(entry) {
    return this.active === wiringTabKey(entry);
  }

  /**
   * The active tab's entry.
   * @returns {WiringTabEntry | null}
   */
  activeEntry() {
    return this.open.find((t) => wiringTabKey(t) === this.active) || null;
  }

  /**
   * Draw the strip; hidden when nothing is open.
   * @returns {void}
   */
  render() {
    const tabsEl = this.el;
    if (!this.open.length) {
      tabsEl.hidden = true;
      tabsEl.innerHTML = '';
      return;
    }
    tabsEl.hidden = false;
    tabsEl.innerHTML = '';
    this.open.forEach((entry) => tabsEl.appendChild(this.tabElement(entry)));
    const act = tabsEl.querySelector('.wiring-tab.active');
    if (act && act.scrollIntoView) {
      act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  /**
   * One tab element; middle-click closes it.
   * @param {WiringTabEntry} entry
   * @returns {HTMLDivElement}
   */
  tabElement(entry) {
    const active = this.isActive(entry);
    const tab = document.createElement('div');
    tab.className = 'wiring-tab' + (active ? ' active' : '');
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
    tab.title = entry.name;
    const kind = WIRING_KIND_LABEL[entry.kind] ? entry.kind : 'document';
    tab.innerHTML =
      `<span class="wiring-tab-dot kind-${esc(kind)}">` +
      `<span class="wiring-dot"></span></span>` +
      `<span class="wiring-tab-name">${esc(entry.name)}</span>` +
      `<button class="wiring-tab-close" aria-label="Close tab"` +
      ` title="Close">×</button>`;
    tab.querySelector('.wiring-tab-name').onclick = () => this.focusTab(entry);
    tab.querySelector('.wiring-tab-dot').onclick = () => this.focusTab(entry);
    tab.querySelector('.wiring-tab-close').onclick = (ev) => {
      ev.stopPropagation();
      this.closeTab(entry);
    };
    tab.onmousedown = (ev) => {
      if (ev.button === 1) {
        ev.preventDefault();
        this.closeTab(entry);
      }
    };
    return tab;
  }

  /**
   * Focus the doc's tab, or open a new one.
   * @param {WiringTabEntry} entry
   * @returns {void}
   */
  openTab(entry) {
    const existing = this.open.find(
      (t) => wiringTabKey(t) === wiringTabKey(entry)
    );
    if (existing) {
      this.focusTab(existing);
      return;
    }
    this.open.push(entry);
    this.active = wiringTabKey(entry);
    this.render();
    this.persist();
    this.hooks.render(entry);
  }

  /**
   * Make an open tab active and draw its document.
   * @param {WiringTabEntry} entry
   * @returns {void}
   */
  focusTab(entry) {
    if (this.isActive(entry)) {
      this.render();
      return;
    }
    this.active = wiringTabKey(entry);
    this.render();
    this.persist();
    this.hooks.render(entry);
  }

  /**
   * Close a tab; closing the active one focuses its left neighbour.
   * @param {WiringTabEntry} entry
   * @returns {void}
   */
  closeTab(entry) {
    const i = this.open.findIndex(
      (t) => wiringTabKey(t) === wiringTabKey(entry)
    );
    if (i < 0) return;
    const wasActive = this.isActive(entry);
    this.open.splice(i, 1);
    if (wasActive) {
      const next = this.open[i - 1] || this.open[i] || this.open[0] || null;
      this.active = next ? wiringTabKey(next) : null;
      this.render();
      this.persist();
      if (next) this.hooks.render(next);
      else this.hooks.empty();
    } else {
      this.render();
      this.persist();
    }
  }

  /**
   * Show another document in the active tab (prev/next).
   * @param {WiringTabEntry} entry
   * @returns {void}
   */
  replaceActive(entry) {
    const i = this.open.indexOf(this.activeEntry());
    this.open[i] = entry;
    this.active = wiringTabKey(entry);
    this.render();
    this.persist();
    this.hooks.render(entry);
  }

  /**
   * Draw the active tab's document, or the placeholder.
   * @returns {void}
   */
  renderActive() {
    const entry = this.activeEntry();
    if (entry) this.hooks.render(entry);
    else this.hooks.empty();
  }

  /**
   * Restore saved tabs; `resolve` returning null drops a tab.
   * @param {WiringTabsState} saved
   * @param {(t: WiringTabEntry) => WiringTabEntry | null} resolve - saved tab to live entry
   * @returns {void}
   */
  restore(saved, resolve) {
    saved.open.forEach((t) => {
      const entry = resolve(t);
      if (entry && !this.has(entry)) this.open.push(entry);
    });
    this.active = this.open.some((t) => wiringTabKey(t) === saved.active)
      ? saved.active
      : this.open[0]
        ? wiringTabKey(this.open[0])
        : null;
    this.render();
  }
}
