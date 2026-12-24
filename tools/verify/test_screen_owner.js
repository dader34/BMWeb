#!/usr/bin/env node
// Checks a loading screen never paints into the screen that replaced it.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const R = (p) => path.join(ROOT, 'app', 'renderer', p);
let passed = 0;
const ok = (m) => {
  passed++;
  if (process.env.V) console.log('  ok', m);
};

// the guard itself, lifted out of ui.js (it leans on no DOM)
const src = fs.readFileSync(R('core/ui.js'), 'utf8');
const gen = src.match(/let _screenGen = 0;/);
const fn = src.match(/function screenOwner\(\)[\s\S]*?\n}/);
assert.ok(gen && fn, 'ui.js defines _screenGen and screenOwner()');
let _screenGen = 0;
eval(fn[0]);
const newScreen = () => (_screenGen += 1); // what setCrumbs() does

{
  newScreen();
  const mine = screenOwner();
  assert.strictEqual(
    mine(),
    true,
    'the screen owns itself while nothing else draws'
  );
  ok('a screen owns the view it just claimed');
}
{
  newScreen();
  const first = screenOwner();
  newScreen(); // someone else drew
  assert.strictEqual(
    first(),
    false,
    'the abandoned screen knows it lost the view'
  );
  const second = screenOwner();
  assert.strictEqual(second(), true, 'the new screen owns it');
  ok('a screen replaced mid-load loses ownership');
}
{
  // the real shape: two loads race, the slower one must not paint
  newScreen();
  const slow = screenOwner();
  newScreen();
  const fast = screenOwner();
  const painted = [];
  const finish = (who, guard) => {
    if (!guard()) return;
    painted.push(who);
  };
  finish('fast', fast);
  finish('slow', slow);
  assert.deepStrictEqual(
    painted,
    ['fast'],
    'only the screen that owns the view paints'
  );
  ok('the loser of a race paints nothing');
}

// every async screen that writes after an await must take an owner
{
  const files = [
    'screens/etk/catalogue.mjs',
    'screens/apps.js',
    'core/nav.js',
    'screens/garage/history.js',
    'screens/logging/screen.js',
  ];
  for (const f of files) {
    const s = fs.readFileSync(R(f), 'utf8');
    assert.ok(
      s.includes('screenOwner()'),
      `${f} claims the screen before it awaits`
    );
    assert.ok(
      s.includes('if (!_mine()) return;'),
      `${f} guards a write that follows an await`
    );
  }
  ok('the screens that load asynchronously carry the guard');
}

// the module list: a chassis that loads after the user left starts nothing
(async () => {
  const vm = require('vm');
  const el = () => ({
    innerHTML: '',
    className: '',
    children: [],
    classList: { toggle() {} },
    appendChild() {},
    querySelector: () => el(),
  });
  let gen = 0;
  let loaded;
  const did = [];
  const ctx = {
    document: { createElement: el },
    view: el(),
    sbLeft: { textContent: '' },
    sbRight: { textContent: '' },
    cancelSweep() {},
    setCrumbs: () => (gen += 1),
    screenOwner: () => {
      const mine = gen;
      return () => mine === gen;
    },
    setStateSgbd: (ch) => ch && did.push('state'),
    autoScan: async () => did.push('scan'),
    setActions: () => did.push('actions'),
    tryApi: () => new Promise((r) => (loaded = r)),
    fetch: async () => ({ ok: false }),
    dispChassis: (id) => id,
    head: () => '',
    skeletonList: () => '',
    stagger() {},
    esc: (t) => String(t),
  };
  vm.runInNewContext(
    fs.readFileSync(R('core/nav.js'), 'utf8') +
      '\nthis.showSections = showSections;',
    ctx
  );
  const config = {
    description: 'E46 modules',
    sections: [{ name: 'Engine', key: 'ROOT_MOTOR', ecus: [] }],
  };

  const left = ctx.showSections('E46');
  ctx.setCrumbs(); // the user opened another screen
  ctx.sbLeft.textContent = 'other screen';
  loaded(config);
  await left;
  assert.deepStrictEqual(did, [], 'a screen that was left started work');
  assert.strictEqual(ctx.sbLeft.textContent, 'other screen');

  const stayed = ctx.showSections('E46');
  loaded(config);
  await stayed;
  assert.deepStrictEqual(did, ['state', 'scan', 'actions']);
  assert.strictEqual(ctx.sbLeft.textContent, 'E46 modules');
  ok('a module list left mid-load scans nothing and leaves the status line');

  console.log(`screen-owner: ${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
