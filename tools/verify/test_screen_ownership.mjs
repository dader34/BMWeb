#!/usr/bin/env node
// Checks late loads and leftover listeners of the parts, wiring and garage screens leave the open screen alone.
import assert from 'node:assert';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCREENS = path.join(HERE, '..', '..', 'app', 'renderer', 'screens');
const { loadClassic } = createRequire(import.meta.url)('./lib/load_classic.js');

let passed = 0;
const ok = (m) => {
  passed++;
  if (process.env.V) console.log('  ok', m);
};
const settle = () => new Promise((r) => setTimeout(r, 5));

// ---- a small DOM ----
class El {
  constructor() {
    this.kids = [];
    this.parent = null;
    this.html = '';
    this.style = {};
    this.dataset = {};
    this.hidden = false;
    this.found = new Map();
    this.on = {};
    const names = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => names.add(x)),
      remove: (...c) => c.forEach((x) => names.delete(x)),
      contains: (c) => names.has(c),
      toggle: (c, v) => (v ? names.add(c) : names.delete(c)),
    };
  }
  get isConnected() {
    return this === root || (!!this.parent && this.parent.isConnected);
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
    if (!(k instanceof El)) throw new TypeError('not a Node');
    k.parent = this;
    this.kids.push(k);
    return k;
  }
  append(...k) {
    k.forEach((x) => this.appendChild(x));
  }
  insertAdjacentHTML(_, h) {
    this.html += h;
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
  setAttribute() {}
  addEventListener(t, f) {
    this.on[t] = f;
  }
  removeEventListener() {}
  text() {
    return this.html + this.kids.map((k) => k.text()).join('');
  }
}
const root = new El();
const body = new El();
const listeners = new Map();
Object.assign(globalThis, {
  window: globalThis,
  document: { createElement: () => new El(), body },
  addEventListener: (t, f) => {
    if (!listeners.has(t)) listeners.set(t, new Set());
    listeners.get(t).add(f);
  },
  removeEventListener: (t, f) => listeners.has(t) && listeners.get(t).delete(f),
  view: root,
  sbLeft: new El(),
  sbRight: new El(),
  lastScreen: null,
});
const heard = (t) => (listeners.get(t) || new Set()).size;

// ---- the shell ----
let gen = 0;
Object.assign(globalThis, {
  esc: (s) => String(s == null ? '' : s),
  head: (a, b) => `<h1>${a} ${b}</h1>`,
  dispChassis: (id) => id,
  setCrumbs: () => gen++,
  setActions: () => {},
  screenOwner: () => {
    const g = gen;
    return () => g === gen;
  },
  stagger: () => {},
  errorBlock: (m) => `<div class="error">${m}</div>`,
  makeDropdown: () => ({ el: new El() }),
  showApps() {},
  showChassis() {},
});
/** Open some other screen. */
const leave = () => {
  gen++;
  root.innerHTML = 'elsewhere';
};

// ---- parts catalogue ----
{
  const { showEtkChassis, showEtkDeep, ETK_STATE } = await import(
    path.join(SCREENS, 'etk', 'catalogue.mjs')
  );
  const waiting = new Map();
  const tree = (chassis) =>
    new TextEncoder().encode(
      JSON.stringify({
        chassis,
        maingroups: [{ hg: '11', name: 'Engine', groups: [] }],
        variants: [
          { model: '1', body: 'Lim' },
          { model: chassis, body: 'Lim' },
        ],
      })
    );
  globalThis.hfFetchFirst = async () => null;
  globalThis.dataPackedFolder = () => ({
    has: async () => true,
    file: (name, member) =>
      member === 'tree.json'
        ? new Promise((res, rej) =>
            waiting.set(name, {
              load: () => res({ bytes: tree(name.slice(0, 3)) }),
              fail: () => rej(new Error('cut off')),
            })
          )
        : Promise.resolve(null),
  });
  const car = (model) => ({ hit: { model, body: 'Lim' } });

  const slow = showEtkChassis('E46', car('E46'));
  await settle();
  const quick = showEtkChassis('E39', car('1'));
  await settle();
  waiting.get('E39.etk').load();
  assert.strictEqual(await quick, true);
  assert.strictEqual(ETK_STATE.variant, 0);
  waiting.get('E46.etk').load();
  assert.strictEqual(await slow, false);
  assert.strictEqual(ETK_STATE.variant, 0, "the open car's filter stays");
  ok('a slow chassis does not replace the vehicle filter');

  const bad = showEtkChassis('E60');
  await settle();
  waiting.get('E60.etk').fail();
  assert.strictEqual(await bad, false);
  assert.ok(root.text().includes('cut off'));
  ok('a failed chassis says why');

  const late = showEtkChassis('E61');
  await settle();
  leave();
  waiting.get('E61.etk').fail();
  await late;
  assert.strictEqual(root.text(), 'elsewhere');
  const deep = showEtkDeep('E63', '11');
  await settle();
  leave();
  const at = gen;
  waiting.get('E63.etk').load();
  await deep;
  assert.strictEqual(root.text(), 'elsewhere');
  assert.strictEqual(gen, at, 'no screen was opened');
  ok('a load that ends after leaving draws nothing');
}

// ---- callouts ----
{
  const { etkAttachHotspots } = await import(
    path.join(SCREENS, 'etk', 'callouts.mjs')
  );
  const host = new El();
  root.innerHTML = '';
  root.appendChild(host);
  const img = Object.assign(new El(), { complete: false });
  const before = heard('keydown');
  etkAttachHotspots({
    img,
    layerHost: host,
    hotspots: [['01', 0, 0, 10, 10]],
    initialPin: '01',
  });
  const press = () => {
    let eaten = false;
    for (const f of [...listeners.get('keydown')])
      f({
        key: 'Escape',
        stopPropagation: () => (eaten = true),
        preventDefault() {},
      });
    return eaten;
  };
  assert.strictEqual(press(), true, 'on the drawing Escape unpins');
  etkAttachHotspots({
    img,
    layerHost: host,
    hotspots: [['01', 0, 0, 10, 10]],
    initialPin: '01',
  });
  leave();
  assert.strictEqual(press(), false, 'elsewhere Escape is not swallowed');
  assert.strictEqual(heard('keydown'), before);
  assert.strictEqual(heard('resize'), 0);
  ok('a pinned callout lets go when its drawing leaves the page');
}

// ---- wiring ----
{
  const { wiringRenderEntry, wiringRenderPlaceholder } = await import(
    path.join(SCREENS, 'wiring', 'document.mjs')
  );
  const { wiringRenderCurrentTree, wiringStep } = await import(
    path.join(SCREENS, 'wiring', 'screen.mjs')
  );
  const { wiringBindMouse } = await import(
    path.join(SCREENS, 'wiring', 'viewer.mjs')
  );
  globalThis.matchMedia = () => ({ matches: false });
  let load = null;
  const json = (o) => ({ bytes: new TextEncoder().encode(JSON.stringify(o)) });
  globalThis.fflate = { strFromU8: (b) => new TextDecoder().decode(b) };
  globalThis.renderTpChapter = (c) => c.title || '';
  globalThis.dataPackedFolder = () => ({
    has: async () => true,
    file: (_, member) =>
      member === 'tree.json'
        ? new Promise((r) => (load = () => r(json({ children: [] }))))
        : Promise.resolve(json({ chapters: [{ title: member }] })),
  });
  const frame = (chassisId) => {
    root.innerHTML = '';
    const treeEl = root.appendChild(new El());
    const viewEl = root.appendChild(new El());
    treeEl.querySelector = () => null;
    viewEl.querySelector = () => null;
    return {
      chassisId,
      treeEl,
      viewEl,
      searchEl: { dispatchEvent() {} },
      catHost: null,
      index: [{ doc: 'A' }, { doc: 'B' }, { doc: 'C' }],
      data: { tree: { children: [] } },
      docsData: null,
      browseActions: [],
      refreshCount() {},
      setPane() {},
      atIndex: -1,
    };
  };

  const ctx = frame('E46');
  wiringRenderEntry(ctx, { name: 'one', doc: 'd:1' });
  await settle();
  const first = load;
  wiringRenderEntry(ctx, { name: 'two', doc: 'd:2' });
  await settle();
  first();
  await settle();
  load();
  await settle();
  const drawn = ctx.viewEl.kids.map((k) => k.text()).join('|');
  assert.ok(!/one/.test(drawn));
  assert.strictEqual(ctx.viewEl.kids.length, 2, 'one bar and one body');
  ok('only the document opened last is drawn');

  const closed = frame('E39');
  wiringRenderEntry(closed, { name: 'one', doc: 'd:1' });
  await settle();
  wiringRenderPlaceholder(closed);
  load();
  await settle();
  assert.strictEqual(closed.viewEl.kids.length, 0);
  ok('a closed document does not draw over the placeholder');

  const cats = frame('E60');
  cats.cat = 'repair';
  const pending = wiringRenderCurrentTree(cats);
  await settle();
  cats.cat = 'diagrams';
  await wiringRenderCurrentTree(cats);
  sbRight.textContent = '3 diagrams';
  load();
  await pending;
  assert.strictEqual(sbRight.textContent, '3 diagrams');
  assert.ok(cats.docsData, 'the archive is kept for the next click');
  ok('a category left while loading does not draw');

  const opened = [];
  const step = (d) => {
    const c = frame('E46');
    c.tabs = { activeEntry: () => null, openTab: (e) => opened.push(e.doc) };
    wiringStep(c, d);
  };
  step(-1);
  step(1);
  assert.deepStrictEqual(opened, ['C', 'A']);
  ok('stepping with nothing open enters from either end');

  const stage = new El();
  const moves = [];
  const moved = heard('mousemove');
  wiringBindMouse(
    {
      cur: { x: 0, y: 0 },
      metrics: () => ({ k: 1 }),
      panTo: (x) => moves.push(x),
    },
    stage
  );
  assert.strictEqual(heard('mousemove'), moved, 'nothing until a drag');
  stage.on.mousedown({ button: 0, clientX: 5, clientY: 5 });
  for (const f of [...listeners.get('mousemove')])
    f({ clientX: 8, clientY: 5 });
  for (const f of [...listeners.get('mouseup')]) f({});
  assert.deepStrictEqual(moves, [-3]);
  assert.strictEqual(heard('mousemove'), moved);
  assert.strictEqual(heard('mouseup'), 0);
  ok('a drawing listens on the window only while dragged');
}

// ---- garage ----
{
  const store = {};
  globalThis.Settings = {
    get: (k, d) => (k in store ? store[k] : d),
    set: (k, v) => (store[k] = v),
  };
  globalThis.document.getElementById = () => null;
  loadClassic('screens/garage/');
  /* global showGarageSharedReport, showGarageAdd, showGarageCar, garageAddCar */
  await showGarageSharedReport('not-a-payload');
  assert.ok(root.text().includes('does not carry a readable report'));
  ok('a broken shared link says so');

  let opts = null;
  globalThis.etk = {
    showVinDecoder: (o) => (opts = o),
    bodyLabel: () => 'Sedan',
    etkYearMonth: () => '09/2004',
  };
  showGarageAdd();
  assert.ok(opts, 'the VIN decoder opened');
  ok('a vehicle can be added by VIN');

  const car = garageAddCar({ chassis: 'E46', body: 'Lim', prod: '200409' });
  let answer = null;
  globalThis.garageRouteSet = () => {};
  globalThis.showVehicleScript = () => {};
  globalThis.vehicleScriptShipped = () => new Promise((r) => (answer = r));
  const page = showGarageCar(car.id);
  await settle();
  assert.ok(root.text().includes('E46'));
  leave();
  answer(false);
  await page;
  assert.strictEqual(root.kids.length, 0);
  assert.strictEqual(root.text(), 'elsewhere');
  ok("a car's page left while loading draws nothing");
}

console.log(`test_screen_ownership: ${passed} checks passed`);
