#!/usr/bin/env node
// Checks tryApi shows its error only while the screen that asked is still up.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const read = (p) =>
  fs.readFileSync(path.join(ROOT, 'app', 'renderer', p), 'utf8');

const ui = read('core/ui.js');
const owner = ui.match(/function screenOwner\(\)[\s\S]*?\n}/);
assert.ok(owner, 'ui.js defines screenOwner()');

let release;
const ctx = {
  API: '',
  sbLeft: { textContent: 'ready' },
  errorBlock: (m) => `<err>${m}</err>`,
  fetch: () =>
    new Promise((resolve) => {
      release = () =>
        resolve({
          ok: false,
          statusText: 'x',
          json: async () => ({ error: 'no answer' }),
        });
    }),
};
vm.createContext(ctx);
vm.runInContext(
  `let _screenGen = 0;\n${owner[0]}\n${read('core/api.js')}\n` +
    'this.tryApi = tryApi; this.leave = () => (_screenGen += 1);',
  ctx
);

(async () => {
  const stay = { innerHTML: '' };
  let p = ctx.tryApi('/api/x', null, stay, 'read failed');
  release();
  assert.strictEqual(await p, null);
  assert.strictEqual(stay.innerHTML, '<err>no answer</err>');
  assert.strictEqual(ctx.sbLeft.textContent, 'read failed');
  console.log('  ok    the error shows on the screen that asked');

  ctx.sbLeft.textContent = 'next screen';
  const left = { innerHTML: 'next screen' };
  p = ctx.tryApi('/api/x', null, left, 'read failed');
  ctx.leave();
  release();
  assert.strictEqual(await p, null);
  assert.strictEqual(left.innerHTML, 'next screen');
  assert.strictEqual(ctx.sbLeft.textContent, 'next screen');
  console.log('  ok    a screen that was left is not written to');
  console.log('\n2 passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
