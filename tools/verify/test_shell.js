#!/usr/bin/env node
// The app shell: the service worker, settings, printing, the offline folder, small widgets and navigation guards.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const R = path.join(__dirname, '..', '..', 'app', 'renderer');
let passed = 0;
const ok = (m) => {
  passed++;
  if (process.env.V) console.log('  ok', m);
};

(async () => {
  // ---- service worker: a release drops only its own old caches ----
  {
    const handlers = {};
    const deleted = [];
    const names = [
      'bmweb-shell-dev',
      'bmweb-shell-0a1b2c3d',
      'bmweb-v121',
      'bmweb-data-v1',
      'bmweb-data-v2',
      'bmweb-program-packs-v1',
      'bmweb-workshop-program-v1',
      'bmweb-bsys-program-v1',
      'bmweb-bsys-data-v1',
      'bmweb-webkfp-spdaten-v1',
      'bmweb-wiring-images-v4',
    ];
    const self = {
      location: { origin: 'https://example.test' },
      addEventListener: (type, fn) => (handlers[type] = fn),
      skipWaiting: () => {},
      clients: { claim: async () => {} },
    };
    const caches = {
      keys: async () => names,
      delete: async (k) => deleted.push(k),
      open: async () => ({ match: async () => null, put: async () => {} }),
      match: async () => null,
    };
    vm.runInNewContext(fs.readFileSync(path.join(R, 'sw.js'), 'utf8'), {
      self,
      caches,
      URL,
      Headers,
      Response,
      fetch: async () => {
        throw new Error('offline');
      },
    });
    let done;
    handlers.activate({ waitUntil: (p) => (done = p) });
    await done;
    assert.deepStrictEqual(deleted.sort(), [
      'bmweb-data-v1',
      'bmweb-shell-0a1b2c3d',
      'bmweb-v121',
    ]);
    ok('a new service worker keeps the caches the pages fill themselves');
  }

  // ---- flash lock: the phone tab bar is blocked like the top bar ----
  {
    let click = null;
    const notice = { hidden: true, setAttribute() {} };
    global.document = {
      addEventListener: (type, fn) => (click = fn),
      getElementById: () => notice,
    };
    const lock = require(path.join(R, 'core', 'nav-lock.js'));
    const press = (inside) => {
      let stopped = false;
      click({
        target: {
          closest: (sel) => sel.split(', ').some((s) => inside.includes(s)),
        },
        preventDefault() {},
        stopImmediatePropagation: () => (stopped = true),
      });
      return stopped;
    };
    assert.strictEqual(press(['.mobile-tabbar']), false, 'no flash: free');
    lock.navSetLocked(true);
    assert.strictEqual(press(['.topbar']), true);
    assert.strictEqual(press(['.mobile-tabbar']), true, 'tab bar left open');
    assert.strictEqual(press(['.mobile-tabbar', '#link-status']), false);
    assert.strictEqual(press(['.view']), false);
    lock.navSetLocked(false);
    assert.strictEqual(press(['.mobile-tabbar']), false);
    delete global.document;
    ok('a running flash blocks the phone tab bar, except the cable chip');
  }

  // ---- packs: an index that could not be read is asked for again ----
  {
    globalThis.BMWEB_PACKS = true;
    const packs = require(path.join(R, 'core', 'packs.js'));
    let calls = 0;
    const a = packs.archives({
      dir: 'x',
      decompress: (z) => z,
      fetch: async () => {
        calls++;
        if (calls === 1) throw new Error('network');
        return {
          ok: true,
          json: async () => ({
            packs: [],
            raw: [],
            archives: { 'E46.ista': [] },
          }),
        };
      },
    });
    assert.strictEqual(await a.has('E46.ista'), false);
    assert.strictEqual(await a.has('E46.ista'), true, 'never asked again');
    assert.strictEqual(await a.has('E46.ista'), true);
    assert.strictEqual(calls, 2, 'a read index is kept');
    delete globalThis.BMWEB_PACKS;
    ok('a failed read of the pack index is retried');
  }

  // ---- translate: ECU text is looked up as its own key only ----
  {
    const ctx = {
      window: { BMW_FAULT_PHRASES: { Unterbrechung: 'Break' } },
      lang: () => 'en',
    };
    vm.runInNewContext(
      fs.readFileSync(path.join(R, 'core', 'translate.js'), 'utf8') +
        '\nthis.phraseText = phraseText;',
      ctx
    );
    assert.strictEqual(ctx.phraseText('Unterbrechung'), 'Break');
    assert.strictEqual(ctx.phraseText('constructor'), 'constructor');
    assert.strictEqual(ctx.phraseText('toString'), 'toString');
    assert.strictEqual(
      ctx.phraseText('Unterbrechung im Kabel'),
      'Unterbrechung im Kabel'
    );
    ok('a phrase is translated only on an exact match of its own text');
  }

  // ---- service worker: a Range request gets its slice of a kept file ----
  {
    const handlers = {};
    const bytes = Uint8Array.from([10, 11, 12, 13, 14, 15, 16, 17]);
    const kept = () =>
      new Response(bytes, {
        status: 200,
        headers: { 'Content-Type': 'application/x-test', ETag: '"a"' },
      });
    vm.runInNewContext(fs.readFileSync(path.join(R, 'sw.js'), 'utf8'), {
      self: {
        location: { origin: 'https://example.test' },
        addEventListener: (type, fn) => (handlers[type] = fn),
      },
      caches: {
        match: async () => kept(),
        open: async () => ({ put: async () => {} }),
      },
      URL,
      Headers,
      Response,
      fetch: async () => {
        throw new Error('offline');
      },
    });
    const ask = async (file, range) => {
      let answer;
      handlers.fetch({
        request: {
          url: `https://example.test/${file}`,
          method: 'GET',
          mode: 'cors',
          headers: new Headers(range ? { Range: range } : {}),
        },
        respondWith: (p) => (answer = p),
      });
      const res = await answer;
      return {
        status: res.status,
        range: res.headers.get('content-range'),
        length: res.headers.get('content-length'),
        type: res.headers.get('content-type'),
        body: [...new Uint8Array(await res.arrayBuffer())],
      };
    };
    for (const file of ['data/x.json', 'workshop/db.pgz', 'app.js']) {
      const part = await ask(file, 'bytes=2-5');
      assert.strictEqual(part.status, 206, `${file}: whole file for a range`);
      assert.deepStrictEqual(part.body, [12, 13, 14, 15]);
      assert.strictEqual(part.range, 'bytes 2-5/8');
      assert.strictEqual(part.length, '4');
      assert.strictEqual(part.type, 'application/x-test');
    }
    assert.deepStrictEqual(
      (await ask('data/x.json', 'bytes=6-')).body,
      [16, 17]
    );
    const tail = await ask('data/x.json', 'bytes=-3');
    assert.deepStrictEqual(tail.body, [15, 16, 17]);
    assert.strictEqual(tail.range, 'bytes 5-7/8');
    assert.deepStrictEqual(
      (await ask('data/x.json', 'bytes=4-99')).body,
      [14, 15, 16, 17]
    );
    const past = await ask('data/x.json', 'bytes=8-9');
    assert.strictEqual(past.status, 416);
    assert.strictEqual(past.range, 'bytes */8');
    const whole = await ask('data/x.json', null);
    assert.strictEqual(whole.status, 200);
    assert.strictEqual(whole.body.length, 8);
    ok('a Range request for a file kept whole is answered with its slice');
  }

  // ---- settings: unreadable storage and a refused write ----
  {
    const boot = (stored) => {
      const store = { ...stored };
      const ctx = {
        full: false,
        location: { search: '', hostname: 'example.test' },
        localStorage: {
          getItem: (k) => (k in store ? store[k] : null),
          setItem: (k, v) => {
            if (ctx.full) throw new Error('QuotaExceededError');
            store[k] = v;
          },
        },
        document: {
          documentElement: {
            setAttribute() {},
            removeAttribute() {},
            style: { setProperty() {} },
          },
        },
        setTimeout() {},
        URLSearchParams,
      };
      vm.runInNewContext(
        fs.readFileSync(path.join(R, 'core', 'settings.js'), 'utf8'),
        ctx
      );
      return { ctx, store, Settings: ctx.Settings };
    };
    assert.strictEqual(
      boot({ 'bmweb.settings': '{"theme":"inpa"' }).Settings.get('theme', 'd'),
      'd',
      'cut-off settings must not stop the app'
    );
    for (const junk of ['null', '5', '[1]', '"x"'])
      assert.strictEqual(
        boot({ 'bmweb.settings': junk }).Settings.get('theme', 'd'),
        'd'
      );
    assert.strictEqual(
      boot({
        'bmweb.settings': '{broken',
        'bmacw.settings': '{"theme":"gt1"}',
      }).Settings.get('theme'),
      'gt1'
    );
    const b = boot({ 'bmweb.settings': '{"lang":"en"}' });
    b.Settings.set('lang', 'orig');
    assert.strictEqual(JSON.parse(b.store['bmweb.settings']).lang, 'orig');
    b.ctx.full = true;
    assert.throws(() => b.Settings.set('lang', 'en'));
    assert.throws(() => b.Settings.set('extra', 1));
    assert.strictEqual(b.Settings.get('lang'), 'orig', 'memory ran ahead');
    assert.strictEqual(b.Settings.get('extra', 'none'), 'none');
    ok(
      'settings survive unreadable storage, and a refused write changes nothing'
    );
  }

  // ---- offline folder: a failing handle store still lets the app ask ----
  {
    let asked = 0;
    const node = () => ({
      setAttribute() {},
      remove() {},
      querySelector: () => ({}),
    });
    const ctx = {
      location: { protocol: 'file:', pathname: '/x/index.html' },
      document: {
        getElementById: () => null,
        createElement: node,
        body: { appendChild: () => asked++ },
      },
      indexedDB: {
        open: () => {
          const req = {
            result: {
              close() {},
              transaction: () => {
                throw new Error('NotFoundError');
              },
            },
          };
          // a browser reports what a handler throws; it does not pass it on
          setTimeout(() => {
            try {
              req.onsuccess();
            } catch {
              /* reported */
            }
          }, 0);
          return req;
        },
      },
    };
    ctx.window = ctx;
    ctx.showDirectoryPicker = () => {};
    vm.runInNewContext(
      fs.readFileSync(path.join(R, 'core', 'offline-fs.js'), 'utf8'),
      ctx
    );
    ctx.initOfflineFs();
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(asked, 1, 'the folder was never asked for');
    ok('a handle store that throws does not hang the offline start');
  }

  // ---- print: the document stays until the dialog closes ----
  {
    const boot = (hasEvent) => {
      const on = {};
      const timers = [];
      const kids = new Set();
      const node = () => {
        const me = {
          querySelectorAll: () => [],
          remove: () => kids.delete(me),
        };
        return me;
      };
      const window = {
        addEventListener: (t, fn) => (on[t] = fn),
        removeEventListener: (t) => delete on[t],
        print() {},
      };
      if (hasEvent) window.onafterprint = null;
      const ctx = {
        window,
        document: {
          getElementById: (id) =>
            id === 'pr-css' ? {} : [...kids].find((k) => k.id === id) || null,
          createElement: node,
          body: {
            appendChild: (k) => kids.add(k),
            classList: { add() {}, remove() {} },
          },
          head: { appendChild: (k) => kids.add(k) },
        },
        esc: String,
        setTimeout: (fn) => timers.push(fn),
        clearTimeout() {},
      };
      vm.runInNewContext(
        fs.readFileSync(path.join(R, 'core', 'print.js'), 'utf8'),
        ctx
      );
      return { on, timers, kids, printDoc: window.printDoc };
    };
    const a = boot(true);
    await a.printDoc({ title: 't' });
    assert.strictEqual(a.kids.size, 2, 'removed before the dialog closed');
    assert.strictEqual(a.timers.length, 0);
    await a.printDoc({ title: 'again' });
    assert.strictEqual(a.kids.size, 2, 'an earlier document stayed up');
    a.on.afterprint();
    assert.strictEqual(a.kids.size, 0);
    assert.ok(!a.on.afterprint, 'the afterprint listener stayed');

    const b = boot(false);
    await b.printDoc({ title: 't' });
    assert.strictEqual(b.kids.size, 2);
    b.timers[0]();
    assert.strictEqual(b.kids.size, 0);
    ok('the print document is removed on afterprint, or by a timer without it');
  }

  // ---- maximise button: removed windows are not listened for ----
  {
    let listeners = 0;
    const ctx = {
      WeakRef,
      document: {
        fullscreenEnabled: true,
        fullscreenElement: null,
        createElement: () => ({ setAttribute() {} }),
        addEventListener: () => listeners++,
        removeEventListener: () => listeners--,
      },
    };
    vm.runInNewContext(
      fs.readFileSync(path.join(R, 'screens', 'window-max.js'), 'utf8') +
        '\nthis.winMaximizable = winMaximizable; this.follow = winMaxFollow;',
      ctx
    );
    const win = () => {
      const me = {
        isConnected: true,
        btn: null,
        requestFullscreen: async () => {},
        querySelector: () => null,
        appendChild: (b) => (me.btn = b),
      };
      return me;
    };
    const one = win();
    const two = win();
    ctx.winMaximizable(one);
    ctx.winMaximizable(two);
    assert.strictEqual(listeners, 1, 'one listener per window');
    one.isConnected = false;
    ctx.document.fullscreenElement = two;
    one.btn.title = two.btn.title = '';
    ctx.follow();
    assert.strictEqual(two.btn.title, 'Restore');
    assert.strictEqual(one.btn.title, '', 'a removed window was repainted');
    assert.strictEqual(listeners, 1);
    two.isConnected = false;
    ctx.follow();
    assert.strictEqual(listeners, 0, 'listening with no window left');
    ctx.winMaximizable(win());
    assert.strictEqual(listeners, 1);
    ok('windows share one fullscreen listener, dropped with the last window');
  }

  // ---- dropdown: opening twice leaves no listener behind ----
  {
    const live = new Set();
    const target = {
      addEventListener: (t, fn) => live.add(fn),
      removeEventListener: (t, fn) => live.delete(fn),
    };
    const node = () => {
      const kids = new Map();
      return {
        hidden: false,
        children: [],
        classList: { add() {}, remove() {}, toggle() {} },
        appendChild() {},
        focus() {},
        contains: () => false,
        querySelector(sel) {
          if (!kids.has(sel)) kids.set(sel, node());
          return kids.get(sel);
        },
      };
    };
    global.document = { createElement: node, ...target };
    global.window = target;
    global.esc = String;
    const { makeDropdown } = require(path.join(R, 'ui', 'dropdown.js'));
    const tick = () => new Promise((r) => setTimeout(r, 5));
    for (const closeOn of ['mousedown', 'click']) {
      const d = makeDropdown({ searchable: false, flip: false, closeOn });
      d.open();
      d.open();
      await tick();
      d.open();
      await tick();
      assert.strictEqual(live.size, 2, `${closeOn}: listeners piled up`);
      d.close();
      assert.strictEqual(live.size, 0, `${closeOn}: a listener was left`);
      d.open();
      d.close();
      await tick();
      assert.strictEqual(live.size, 0, `${closeOn}: armed after closing`);
    }
    delete global.document;
    delete global.window;
    ok('a dropdown opened twice, or closed at once, leaves no listener');
  }

  // ---- vehicle picker: a late answer does not draw over another screen ----
  {
    let owner = true;
    let answer = null;
    let actions = 0;
    const ctx = {
      view: { innerHTML: 'other screen', appendChild() {} },
      sbLeft: {},
      sbRight: {},
      cancelSweep() {},
      setCrumbs() {},
      screenOwner: () => () => owner,
      tryApi: () => new Promise((r) => (answer = r)),
      inpaMode: () => true,
      setActions: () => actions++,
    };
    vm.runInNewContext(
      fs.readFileSync(path.join(R, 'core', 'nav.js'), 'utf8') +
        '\nthis.showChassis = showChassis;',
      ctx
    );
    const shown = ctx.showChassis();
    owner = false;
    answer(['E46']);
    await shown;
    assert.strictEqual(ctx.view.innerHTML, 'other screen');
    assert.strictEqual(actions, 0);
    ok('the vehicle picker does not draw once another screen is open');
  }

  console.log(`test_shell: ${passed} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
