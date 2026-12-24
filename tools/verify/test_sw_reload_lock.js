#!/usr/bin/env node
// Checks a service worker update never reloads the page while a write holds the navigation lock.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const html = fs.readFileSync(
  path.join(ROOT, 'app/renderer/index.html'),
  'utf8'
);
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((m) => m[1])
  .filter((s) => s.includes('controllerchange'));
assert.strictEqual(inline.length, 1, 'one inline script drives the update');

const nav = require(path.join(ROOT, 'app/renderer/core/nav-lock.js'));

/** Runs the page's update script against a fake browser. */
function page() {
  const p = { reloads: 0, timers: [], listeners: {} };
  const ctx = {
    navigator: {
      serviceWorker: {
        addEventListener: (ev, fn) => (p.listeners[ev] = fn),
        register: () => new Promise(() => {}),
      },
    },
    window: { addEventListener: () => {} },
    location: { reload: () => p.reloads++ },
    setTimeout: (fn) => p.timers.push(fn),
    navReloadBlocked: nav.navReloadBlocked,
  };
  vm.runInNewContext(inline[0], ctx);
  p.update = () => p.listeners.controllerchange();
  p.tick = () => {
    const due = p.timers.splice(0);
    for (const fn of due) fn();
  };
  return p;
}

let passed = 0;
const ok = (what) => {
  passed++;
  console.log(`  ok    ${what}`);
};

{
  nav.navSetLocked(false);
  const p = page();
  p.update();
  assert.strictEqual(p.reloads, 1, 'an update reloads an idle page');
  p.update();
  assert.strictEqual(p.reloads, 1, '...once');
  ok('idle: the update reloads the page once');
}

{
  nav.navSetLocked(true);
  const p = page();
  p.update();
  assert.strictEqual(p.reloads, 0, 'no reload while the lock is held');
  for (let i = 0; i < 5; i++) p.tick();
  assert.strictEqual(p.reloads, 0, 'still none while it stays held');
  nav.navSetLocked(false);
  p.tick();
  assert.strictEqual(p.reloads, 1, 'the reload follows the release');
  p.tick();
  p.update();
  assert.strictEqual(p.reloads, 1, '...once');
  ok('locked: the reload waits for the lock to be released');
}

{
  nav.navSetLocked(false);
  const release = nav.navHoldReload();
  const p = page();
  p.update();
  p.tick();
  assert.strictEqual(p.reloads, 0, 'no reload while a write holds it off');
  release();
  release();
  p.tick();
  assert.strictEqual(p.reloads, 1, 'the reload follows the end of the write');
  ok('a running write holds the reload off without locking navigation');
  assert.strictEqual(nav.navLocked(), false);
}

console.log(`\nsw reload lock: ${passed} checks passed`);
