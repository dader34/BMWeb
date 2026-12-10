/**
 * @file The INPA function-key bar: ten slots F1..F10; Shift swaps to a
 * screen's second row while held. Screens call the global setActions().
 */

/* exported setActions */

/**
 * One F-key action.
 * @typedef {Object} BarAction
 * @property {string} label
 * @property {() => void} fn
 * @property {string} [key] - Keyboard binding; digits map to F1..F10.
 * @property {string} [keyLabel] - Caption only (e.g. 'Esc').
 * @property {'back'|'primary'|'navAction'|'print'|string} [kind] - `back`
 *   takes F10 and the mobile back arrow, `navAction` the mobile top-right
 *   button, `print` is used by Cmd/Ctrl+P.
 * @property {HTMLElement} [_el] - The drawn key.
 */

const INPA_SLOTS = 10;

/** The F-key bar. */
class ActionBar {
  constructor() {
    /** @type {BarAction[]} */
    this.current = [];
    /** @type {BarAction[]} */
    this.base = [];
    /** Shift row. @type {BarAction[]|null} */
    this.shift = null;
    /** @type {boolean} */
    this.shiftHeld = false;
    /** Screen repaint when the row swaps. @type {(() => void)|null} */
    this.shiftRepaint = null;
    this._wireKeys();
  }

  /**
   * Fixed slot for an action ('1'..'9' = F1..F9, '0' and back = F10).
   * @param {BarAction} a
   * @returns {number|null} null when it has no fixed slot.
   */
  _slot(a) {
    if (a.kind === 'back') return INPA_SLOTS - 1;
    // the binding decides the slot, not the caption
    const m = /^F?(\d+)$/.exec(String(a.key || a.keyLabel || '').toUpperCase());
    if (!m) return null;
    const n = Number(m[1]);
    if (n === 0) return INPA_SLOTS - 1;
    return n >= 1 && n <= INPA_SLOTS ? n - 1 : null;
  }

  /**
   * Draw the ten slots for a row.
   * @param {BarAction[]} actions
   * @returns {void}
   */
  _paintInpa(actions) {
    const slots = new Array(INPA_SLOTS).fill(null);
    const spill = [];
    // back claims F10 first
    const ordered = [...actions].sort(
      (x, y) => (y.kind === 'back') - (x.kind === 'back')
    );
    ordered.forEach((a) => {
      const i = this._slot(a);
      if (i !== null && !slots[i]) slots[i] = a;
      else spill.push(a);
    });
    // letter-keyed actions and collisions fill the first empty slot
    spill.forEach((a) => {
      const i = slots.indexOf(null);
      if (i >= 0) slots[i] = a;
    });

    fkeysEl.innerHTML = '';
    const keys = document.createElement('div');
    keys.className = 'fkey-nums';
    const btns = document.createElement('div');
    btns.className = 'fkey-btns';
    slots.forEach((a, i) => {
      const num = document.createElement('span');
      num.className = 'fkey-num';
      num.textContent = `F${i + 1}`;
      keys.appendChild(num);

      const el = document.createElement('div');
      el.className =
        'fkey' + (a && a.kind ? ' ' + a.kind : '') + (a ? '' : ' empty');
      if (a) {
        el.innerHTML = `<span class="fkey-label">${esc(a.label)}</span>`;
        el.onclick = () => this.fire(a);
        a._el = el;
      }
      btns.appendChild(el);
    });
    fkeysEl.appendChild(keys);
    fkeysEl.appendChild(btns);
  }

  /**
   * Paint a row and mirror it into the mobile nav bar.
   * @param {BarAction[]} actions
   * @returns {void}
   */
  paint(actions) {
    fkeysEl.classList.add('inpa-bar');
    this._paintInpa(actions);
    fkeysEl.classList.toggle('shifted', actions === this.shift);
    this._syncNavBack(actions);
    this._syncNavAction(actions);
    this._syncNavFn();
  }

  /**
   * Mobile ƒ button: lists both rows' actions in a sheet.
   * @returns {void}
   */
  _syncNavFn() {
    const el = document.getElementById('nav-fn');
    if (!el) return;
    const list = [...(this.base || []), ...(this.shift || [])].filter(
      (a) => a && a.fn && a.kind !== 'back' && a.kind !== 'navAction'
    );
    el.hidden = !list.length;
    el.onclick = list.length ? () => this._openFnSheet(list) : null;
  }

  /**
   * Open the mobile function sheet.
   * @param {BarAction[]} list
   * @returns {void}
   */
  _openFnSheet(list) {
    const rows = list
      .map(
        (a, i) =>
          `<button class="btn fn-sheet-row" data-i="${i}">
         <span class="fn-sheet-label">${esc(a.label || '')}</span>
         ${a.keyLabel ? `<span class="fn-sheet-key">${esc(a.keyLabel)}</span>` : ''}
       </button>`
      )
      .join('');
    const { overlay, close } = openModal(`
      <div class="modal fn-sheet" role="dialog" aria-modal="true">
        <div class="modal-title">Functions</div>
        <div class="fn-sheet-rows">${rows}</div>
        <div class="modal-actions">
          <button class="btn modal-cancel">Close<span class="modal-key">Esc</span></button>
        </div>
      </div>`);
    overlay.querySelectorAll('.fn-sheet-row').forEach((b) => {
      b.onclick = () => {
        const a = list[+b.dataset.i];
        close();
        this.fire(a);
      };
    });
    overlay.querySelector('.modal-cancel').onclick = () => close();
  }

  /**
   * Bind the mobile back arrow to the row's `back` action.
   * @param {BarAction[]} actions
   * @returns {void}
   */
  _syncNavBack(actions) {
    const el = document.getElementById('nav-back');
    if (!el) return;
    const back = (actions || []).find((a) => a.kind === 'back');
    el.hidden = !back;
    el.onclick = back ? () => this.fire(back) : null;
  }

  /**
   * Bind the mobile top-right button to the row's `navAction`.
   * @param {BarAction[]} actions
   * @returns {void}
   */
  _syncNavAction(actions) {
    const el = document.getElementById('nav-action');
    if (!el) return;
    const act = (actions || []).find((a) => a.kind === 'navAction');
    el.hidden = !act;
    if (act) {
      el.textContent = act.label || '';
      el.onclick = () => this.fire(act);
    } else {
      el.onclick = null;
    }
  }

  /**
   * Swap to the shift row or back.
   * @param {boolean} on
   * @returns {void}
   */
  applyShift(on) {
    if (!this.shift || on === this.shiftHeld) return;
    this.shiftHeld = on;
    this.current = on ? this.shift : this.base;
    this.paint(this.current);
    if (this.shiftRepaint) this.shiftRepaint();
  }

  /**
   * Screen change: stop live reads and logging, release the leaving menu's
   * activations, and show the new rows.
   * @param {BarAction[]} actions
   * @param {BarAction[]} [shifted]
   * @returns {void}
   */
  set(actions, shifted) {
    stopLive();
    if (typeof stopDataLogging === 'function') stopDataLogging();
    if (typeof dismissAttention === 'function') dismissAttention();
    // Release what the leaving menu drove, unless this is a same-menu repaint.
    if (!activationsHeld() && typeof runMenuLeave === 'function') {
      runMenuLeave();
    }
    if (!activationsHeld() && typeof endActivationSession === 'function')
      endActivationSession();
    if (typeof document !== 'undefined')
      document.documentElement.style.removeProperty('--fkeys-caption');
    this.base = actions;
    this.shift = shifted && shifted.length ? shifted : null;
    this.shiftHeld = false;
    this.shiftRepaint = null;
    this.current = actions;
    this.paint(actions);
  }

  /**
   * Run an action, flashing its key.
   * @param {BarAction|undefined} a
   * @returns {void}
   */
  fire(a) {
    if (!a || !a.fn) return;
    // no leaving the screen during an ECU flash
    if (a.kind === 'back' && typeof navRefuse === 'function' && navRefuse())
      return;
    if (a._el) {
      a._el.classList.remove('flash');
      void a._el.offsetWidth;
      a._el.classList.add('flash');
    }
    a.fn();
  }

  /**
   * Wire the keyboard: Shift shows the second row; digits, Esc and Backspace
   * fire actions.
   * @returns {void}
   */
  _wireKeys() {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Shift') this.applyShift(true);
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Shift') this.applyShift(false);
    });
    window.addEventListener('blur', () => this.applyShift(false));

    window.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // an open modal owns the keyboard
      if (document.querySelector('.modal-overlay, .vcl-layer')) return;
      const t = e.target;
      if (
        t &&
        (t.tagName === 'INPUT' ||
          t.tagName === 'TEXTAREA' ||
          t.tagName === 'SELECT')
      )
        return;
      const key = e.key;
      if (key === 'Escape' || key === 'Backspace') {
        const back = this.current.find((a) => a.kind === 'back');
        if (back) {
          e.preventDefault();
          this.fire(back);
        }
        return;
      }
      // match the physical digit so Shift+1 still fires; "=" and "_" alias + and -
      const digit = /^Digit(\d)$/.exec(e.code || '');
      const alias = { '=': '+', _: '-' }[key];
      // the keyboard's own F1 to F10 press the same keys as the digits
      const fkey = /^F(\d{1,2})$/.exec(key);
      const fdigit =
        fkey && +fkey[1] >= 1 && +fkey[1] <= 10 ? String(+fkey[1] % 10) : null;
      const match =
        (fdigit && this.current.find((a) => a.key === fdigit)) ||
        this.current.find((a) => a.key === key) ||
        (alias && this.current.find((a) => a.key === alias)) ||
        (digit && this.current.find((a) => a.key === digit[1]));
      if (match) {
        e.preventDefault();
        this.fire(match);
      }
    });
  }
}

const actionBar = new ActionBar();

/**
 * Global delegator for the screens: replace the F-key rows.
 * @param {BarAction[]} actions
 * @param {BarAction[]} [shifted]
 * @returns {void}
 */
function setActions(actions, shifted) {
  actionBar.set(actions, shifted);
}

// global for activations.js
Object.defineProperty(this, 'currentActions', { get: () => actionBar.current });
