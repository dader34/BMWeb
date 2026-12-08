/**
 * @file Locks navigation while a control unit is being written, so the user
 * stays on the screen showing the write. The Flashing app sets the lock.
 */

/* exported navLocked, navSetLocked, navRefuse */

const NAV_LOCK_NOTICE_MS = 4000;

const NAV_LOCK_TEXT =
  'A flash is running. Stay on this page until it has finished.';

let _navLocked = false;

/**
 * Whether the app must stay on the current screen.
 * @returns {boolean}
 */
function navLocked() {
  return _navLocked;
}

/**
 * Lock or release navigation.
 * @param {boolean} locked
 */
function navSetLocked(locked) {
  _navLocked = !!locked;
}

/** @type {number|null} */
let _navLockTimer = null;

/** Show the notice, or extend it. */
function navLockNotice() {
  if (typeof document === 'undefined') return;
  let el = document.getElementById('nav-lock-notice');
  if (!el) {
    el = document.createElement('div');
    el.id = 'nav-lock-notice';
    el.className = 'nav-lock-notice';
    el.setAttribute('role', 'alert');
    el.textContent = NAV_LOCK_TEXT;
    document.body.appendChild(el);
  }
  el.hidden = false;
  if (_navLockTimer) clearTimeout(_navLockTimer);
  _navLockTimer = setTimeout(() => {
    el.hidden = true;
    _navLockTimer = null;
  }, NAV_LOCK_NOTICE_MS);
}

/**
 * Whether navigation must be refused; shows the notice when it is.
 * @returns {boolean}
 */
function navRefuse() {
  if (!navLocked()) return false;
  navLockNotice();
  return true;
}

if (typeof document !== 'undefined')
  // Block top bar clicks, except the cable chip.
  document.addEventListener(
    'click',
    (e) => {
      if (!navLocked()) return;
      const t = e.target;
      if (!t || typeof t.closest !== 'function') return;
      if (!t.closest('.topbar') || t.closest('#link-status')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      navLockNotice();
    },
    true
  );

if (typeof module !== 'undefined' && module.exports)
  module.exports = { navLocked, navSetLocked, navRefuse };
