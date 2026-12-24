#!/usr/bin/env node
// Modal dialogs: Enter on Cancel cancels, and one key reaches only the top modal.

const assert = require('assert');
const { loadClassic } = require('./lib/load_classic.js');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

/** @type {Function[]} the window's keydown listeners, in the order added */
let keys = [];

/**
 * A stand-in element that keeps one child per selector.
 * @returns {object}
 */
function el() {
  const kids = new Map();
  const me = {
    innerHTML: '',
    value: '',
    isConnected: false,
    classList: { add() {}, remove() {} },
    appendChild(child) {
      child.isConnected = true;
    },
    remove() {
      me.isConnected = false;
    },
    focus() {
      global.document.activeElement = me;
    },
    querySelector(sel) {
      if (!kids.has(sel)) kids.set(sel, el());
      return kids.get(sel);
    },
  };
  return me;
}

global.window = {
  addEventListener: (type, fn) => keys.push(fn),
  removeEventListener: (type, fn) => (keys = keys.filter((k) => k !== fn)),
};
global.requestAnimationFrame = () => {};
global.esc = String;
global.document = { createElement: el, body: el(), activeElement: null };
loadClassic('core/dialogs.js');

/** @type {object[]} overlays in the order opened */
const opened = [];
const append = global.document.body.appendChild;
global.document.body.appendChild = (child) => {
  append(child);
  opened.push(child);
};

/**
 * Press a key the way the page does: every listener there was gets it.
 * @param {string} key
 * @returns {void}
 */
function press(key) {
  const e = { key, preventDefault() {}, stopPropagation() {} };
  for (const fn of keys.slice()) fn(e);
}

/**
 * Open a dialog, focus one of its buttons and press Enter.
 * @param {Function} open - opens the dialog, returns its promise
 * @param {string} button - selector of the focused button
 * @returns {Promise<*>} what the dialog answered
 */
async function enterOn(open, button) {
  const answer = open();
  opened.at(-1).querySelector(button).focus();
  press('Enter');
  return answer;
}

async function main() {
  // ---- Enter on Cancel ----
  for (const danger of [false, true]) {
    const ask = () => confirmDialog({ title: 't', body: 'b', danger });
    assert.strictEqual(await enterOn(ask, '.modal-cancel'), false);
    assert.strictEqual(await enterOn(ask, '.modal-confirm'), true);
  }
  ok('Enter on a confirm answers with the focused button, danger or not');

  {
    const ask = () => inputDialog({ title: 't', danger: true });
    const cancelled = await enterOn(ask, '.modal-cancel');
    assert.strictEqual(cancelled, null);
    const typed = ask();
    opened.at(-1).querySelector('.modal-input').value = ' 5 ';
    press('Enter');
    assert.strictEqual(await typed, '5');
    ok('Enter on an input dialog cancels from Cancel and submits otherwise');
  }
  assert.strictEqual(keys.length, 0, 'a closed dialog kept its key listener');

  // ---- stacked modals ----
  {
    let cancelled = 0;
    const progress = progressDialog({
      title: 'p',
      onCancel: () => cancelled++,
    });
    const asked = confirmDialog({ title: 't', body: 'b', danger: true });
    press('Escape');
    assert.strictEqual(await asked, false);
    assert.strictEqual(cancelled, 0, 'one Esc closed both dialogs');
    press('Escape');
    assert.strictEqual(cancelled, 1);
    progress.close();
    ok('Esc closes only the top modal');

    // two confirms open at once
    const first = confirmDialog({ title: '1', body: '' });
    const second = confirmDialog({ title: '2', body: '' });
    press('Enter');
    assert.strictEqual(await second, true);
    let settled = false;
    first.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(settled, false, 'one Enter confirmed two dialogs');
    press('Escape');
    assert.strictEqual(await first, false);
    ok('Enter confirms only the top modal');

    // a modal taken off the page does not keep the keys
    const gone = opened.length;
    progressDialog({ title: 'p' });
    opened[gone].remove();
    const next = confirmDialog({ title: 't', body: 'b' });
    const lost = opened.length;
    progressDialog({ title: 'p' });
    opened[lost].remove();
    press('Escape');
    assert.strictEqual(await next, false);
    ok('a modal removed without closing does not block the one below');
  }
}

main().then(
  () => {
    console.log(`test_dialogs: ${passed} checks passed`);
    process.exit(0);
  },
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
