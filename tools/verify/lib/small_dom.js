// A small DOM for tests that run a screen: querySelector makes an element for
// every selector asked for and keeps it until innerHTML is set again.

/** A stand-in element. */
class El {
  /** @param {string} [tag] */
  constructor(tag = 'div') {
    this.tag = tag;
    this.kids = [];
    this.parent = null;
    this.root = false;
    this.html = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.textContent = '';
    this.className = '';
    this.clientWidth = 0;
    this.clientHeight = 0;
    this.style = { setProperty() {}, removeProperty() {} };
    this.dataset = {};
    this.found = new Map();
    this.on = {};
    const names = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => names.add(x)),
      remove: (...c) => c.forEach((x) => names.delete(x)),
      contains: (c) => names.has(c),
      toggle: (c, v = !names.has(c)) => (v ? names.add(c) : names.delete(c)),
    };
  }
  get isConnected() {
    return this.root || (!!this.parent && this.parent.isConnected);
  }
  get children() {
    return this.kids;
  }
  get innerHTML() {
    return this.html;
  }
  set innerHTML(v) {
    this.html = String(v);
    this.kids.forEach((k) => (k.parent = null));
    this.kids = [];
    this.found.forEach((k) => (k.parent = null));
    this.found.clear();
  }
  appendChild(k) {
    k.parent = this;
    this.kids.push(k);
    return k;
  }
  append(...k) {
    k.forEach((x) => this.appendChild(x));
  }
  replaceWith(k) {
    k.parent = this.parent;
    this.parent = null;
  }
  remove() {
    if (this.parent)
      this.parent.kids = this.parent.kids.filter((k) => k !== this);
    this.parent = null;
  }
  querySelector(sel) {
    if (!this.found.has(sel)) {
      const e = new El();
      e.parent = this;
      this.found.set(sel, e);
    }
    return this.found.get(sel);
  }
  querySelectorAll() {
    return [];
  }
  closest() {
    return null;
  }
  addEventListener(t, f) {
    this.on[t] = f;
  }
  removeEventListener() {}
  setAttribute() {}
  focus() {}
  scrollIntoView() {}
  getContext() {
    return null;
  }
  click() {
    if (this.onclick) this.onclick({ target: this });
  }
}

/**
 * Put a page, its window events and the shell's screen helpers on the global.
 * @returns {{view: El, made: El[], heard: (type: string) => number,
 *   fire: (type: string, ev?: object) => void, leave: () => void}} `made`:
 *   every created element; `heard`: listeners on the window; `leave` opens
 *   another screen
 */
function installDom() {
  const view = new El();
  view.root = true;
  const made = [];
  const listeners = new Map();
  let gen = 0;
  const on = (t) => {
    if (!listeners.has(t)) listeners.set(t, new Set());
    return listeners.get(t);
  };
  Object.assign(global, {
    window: global,
    document: {
      createElement: (tag) => {
        const e = new El(tag);
        made.push(e);
        return e;
      },
      getElementById: () => null,
      body: new El(),
      addEventListener() {},
      removeEventListener() {},
    },
    addEventListener: (t, f) => on(t).add(f),
    removeEventListener: (t, f) => on(t).delete(f),
    view,
    sbLeft: new El(),
    sbRight: new El(),
    lastScreen: null,
    esc: (s) => String(s == null ? '' : s),
    head: () => '',
    errorBlock: (m) => String(m),
    inpaMode: () => false,
    dispChassis: (id) => String(id),
    stagger() {},
    cancelSweep() {},
    showApps() {},
    showChassis() {},
    setActions() {},
    setCrumbs: () => gen++,
    screenOwner: () => {
      const g = gen;
      return () => g === gen;
    },
  });
  return {
    view,
    made,
    heard: (t) => on(t).size,
    fire: (t, ev) => [...on(t)].forEach((f) => f(ev || {})),
    leave: () => {
      gen++;
      view.innerHTML = 'another screen';
    },
  };
}

module.exports = { El, installDom };
