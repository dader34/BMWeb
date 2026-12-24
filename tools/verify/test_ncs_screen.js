#!/usr/bin/env node
// Checks the coding screens refuse to write without a backup, take only whole keys and real VINs, drop one car's data for another's, and show what was written.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const R = (...p) => path.join(ROOT, 'app/renderer', ...p);

let n = 0;
const ok = (m) => {
  n++;
  console.log(`  ok    ${m}`);
};

const store = {
  held: new Map(),
  full: false,
  getItem(k) {
    return this.held.has(k) ? this.held.get(k) : null;
  },
  setItem(k, v) {
    if (this.full) throw new Error('QuotaExceededError');
    this.held.set(k, String(v));
  },
};

/** A stand-in element that takes any markup and child. */
function element() {
  const el = {
    children: [],
    dataset: {},
    style: {},
    value: '',
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild(c) {
      el.children.push(c);
      return c;
    },
    addEventListener() {},
    querySelector: () => element(),
    querySelectorAll: () => [],
    set innerHTML(v) {
      el.children = [];
      el.html = v;
    },
    get innerHTML() {
      return el.html || '';
    },
  };
  return el;
}

/** A page with the coding screens loaded and the car stubbed out. */
function page() {
  const p = {
    console,
    setTimeout,
    localStorage: store,
    esc: (s) => String(s),
    document: { createElement: element, body: element() },
    sbLeft: element(),
    setActions(a) {
      p.actions = a;
    },
    dispChassis: (c) => c,
    shown: [],
    answers: [],
    // every dialog: record it, answer from the queue or with its first button
    wkfpDialog: async (win, o) => {
      p.shown.push({ title: o.title, body: o.body });
      if (typeof p.fill === 'function') p.fill(o);
      return p.answers.length ? p.answers.shift() : o.buttons[0];
    },
    wkfpMessage: async (win, kind, text) => {
      p.shown.push({ title: kind, text });
      return 'OK';
    },
    messageDialog: async (o) => {
      p.shown.push(o);
    },
    confirmDialog: async () => true,
  };
  p.window = p;
  vm.createContext(p);
  const load = (rel) =>
    vm.runInContext(fs.readFileSync(R(rel), 'utf8'), p, { filename: rel });
  p.CodingEncode = require(R('core/coding/encode.js'));
  vm.runInContext('var module = undefined;', p);
  load('core/coding/backup.js');
  for (const f of [
    'daten-read',
    'functions',
    'values',
    'review',
    'scan',
    'write-review',
    'ncs-files',
    'ncs-key',
    'ncs-actions',
    'ncs-code',
    'expert-tree',
  ])
    load(`screens/coding/${f}.js`);
  return p;
}

/** One function with three options, resolved for a write. */
function functions() {
  const f = {
    name: 'F',
    block: 0,
    word: 0,
    byte: 1,
    mask: 255,
    shift: 0,
    values: [
      ['a', '01'],
      ['b', '02'],
      ['c', '03'],
    ],
  };
  const fns = [f];
  Object.defineProperty(fns, 'codingIsResolved', { value: true });
  Object.defineProperty(fns, 'codingIndex', { value: 1 });
  return fns;
}

/** A module behind the read and write calls; counts what is sent. */
function car(p, mem) {
  const sent = [];
  p.webReadCoding = async () => ({ netto: mem.slice(), read: [0] });
  p.webWriteCoding = async (sgbd, hex) => {
    sent.push(hex);
    for (let i = 0; i < mem.length; i++)
      mem[i] = parseInt(hex.substr(i * 2, 2), 16);
  };
  return sent;
}

/** The screen's actions over a state. */
function bind(p, state) {
  const said = [];
  const ctx = {
    state,
    profile: {},
    win: {},
    paint() {},
    setStatus() {},
    say: (...lines) => said.push(...lines),
    setMode() {},
    log() {},
    $: () => element(),
  };
  return { actions: p.ncsBindActions(ctx), said };
}

const SOURCE = {
  route: 'script',
  sgbd: 'c_x',
  script: 'A_X',
  decided: true,
  dispatchKey: 'x',
  cabd: { fields: [], groups: [{ name: 'ZCS', start: 0, length: 20 }] },
};

const CE = require(R('core/coding/encode.js'));
const KEY = {
  gm: CE.formatGm('0B2400A0'),
  sa: CE.formatSa('28A2D1DC08010000'),
  vn: CE.formatVn('0000000000'),
};

(async () => {
  // SG_CODIEREN with no room for the backup sends nothing and says why.
  {
    const p = page();
    const mem = [1];
    const sent = car(p, mem);
    const fns = functions();
    const state = {
      chassis: 'E46',
      mod: { sgbd: 'x', umrsg: 'X' },
      job: 'SG_CODIEREN',
      read: {
        fns,
        image: { bytes: Uint8Array.from(mem), known: null, block: 0 },
        source: SOURCE,
      },
    };
    const files = p.ncsFiles();
    files.man = 'F\r\n\tb\r\n';
    p.ncsSaveFiles(files);
    p.ncsReadSlot = async () => ({
      fns,
      image: state.read.image,
      source: SOURCE,
      ci: 1,
    });
    const { actions } = bind(p, state);
    store.full = true;
    p.answers = ['Code'];
    await actions.codeEcu();
    assert.deepStrictEqual(sent, []);
    assert.deepStrictEqual(mem, [1]);
    assert(p.shown.some((d) => /could not be saved/.test(d.text || '')));
    ok('coding without room for the backup sends nothing and says so');
    store.full = false;
    p.shown.length = 0;
    p.answers = ['Code'];
    await actions.codeEcu();
    assert.deepStrictEqual(sent, ['02']);
    assert.strictEqual(p.listCodingBackups('x').length, 1);
    ok('with the backup saved the change is written');
  }

  // ZCS_SCHREIBEN likewise.
  {
    const p = page();
    const mem = new Array(20).fill(0);
    const sent = car(p, mem);
    const state = {
      chassis: 'E46',
      mod: { sgbd: 'x', umrsg: 'X' },
      job: 'ZCS_SCHREIBEN',
      zcs: { gm: KEY.gm, sa: KEY.sa, vn: KEY.vn },
      read: {
        fns: functions(),
        image: { bytes: Uint8Array.from(mem), known: null, block: 0 },
        source: SOURCE,
      },
    };
    p.ncsReadSlot = async () => ({
      fns: state.read.fns,
      image: state.read.image,
      source: SOURCE,
      ci: 1,
    });
    const { actions } = bind(p, state);
    store.full = true;
    p.answers = ['Write'];
    await actions.executeJob();
    assert.deepStrictEqual(sent, []);
    assert(p.shown.some((d) => /could not be saved/.test(d.text || '')));
    ok('the coding key is not written without room for the backup');
    store.full = false;

    // one digit short, where the check character reads as a hex digit
    const E = p.CodingEncode;
    let short = null;
    for (let i = 0; i < 4096 && !short; i++) {
      const body = (0x1000000 + i * 7919)
        .toString(16)
        .toUpperCase()
        .slice(0, 7);
      if (/[0-9A-F]/.test(E.mod36('C1', body)))
        short = body + E.mod36('C1', body);
    }
    assert.match(short, /^[0-9A-F]{8}$/);
    assert.match(p.ncsKeyProblem('GM', short), /7 digits/);
    assert.strictEqual(p.ncsKeyProblem('GM', KEY.gm), null);
    assert.strictEqual(p.ncsKeyProblem('GM', '0B2400A0'), null);
    assert.match(
      p.ncsKeyProblem('GM', '0B2400A0X'),
      /check character is wrong/
    );
    assert.match(p.ncsKeyProblem('SA', '28A2D1DC0801000'), /16 hex digits/);
    state.zcs = { ...state.zcs, gm: short };
    p.shown.length = 0;
    p.answers = ['Write'];
    await actions.executeJob();
    assert.deepStrictEqual(sent, []);
    assert(p.shown.some((d) => /not written/.test(d.text || '')));
    ok('a key one digit short is not written, even when it looks whole');
  }

  // Entering a key: a short part changes nothing; another car's key drops the order.
  {
    const p = page();
    const state = {
      chassis: 'E46',
      fg: 'WBAPA00000AA00001',
      fa: 'E46_#0302*PA00%475&N6SW',
      zcs: null,
      msg: [],
    };
    const { actions } = bind(p, state);
    const typed = {
      '.ncs-fg': 'WBAPA00000AA00001',
      '.ncs-gm': '0B2400A',
      '.ncs-sa': '',
      '.ncs-vn': '',
    };
    p.document.createElement = () => {
      const el = element();
      el.querySelector = (s) =>
        s === '.ncs-cks' ? { checked: false } : { value: typed[s] || '' };
      return el;
    };
    await actions.enterZcs();
    assert.strictEqual(state.zcs, null);
    assert.strictEqual(state.fa, 'E46_#0302*PA00%475&N6SW');
    assert(p.shown.some((d) => /8 hex digits/.test(d.text || '')));
    ok('a key part typed short is refused and nothing is taken from the entry');

    typed['.ncs-fg'] = 'WBAPB00000AA00002';
    typed['.ncs-gm'] = KEY.gm;
    await actions.enterZcs();
    assert.strictEqual(state.fg, 'WBAPB00000AA00002');
    assert.strictEqual(state.fa, '');
    assert.strictEqual(state.zcs.gm, KEY.gm);
    ok("entering another car's VIN and key drops the order held for the first");
  }

  // What an uncoded module holds is not the car's VIN.
  {
    const p = page();
    for (const v of [
      '00000000000000000',
      'FFFFFFFFFFFFFFFFF',
      '0000000000ZZ00000',
    ])
      assert.strictEqual(p.ncsVinIsReal(v), false, v);
    assert.strictEqual(p.ncsVinIsReal('WBAPA00000AA00001'), true);
    p.BMW_TABLES = {
      E46: {
        sgfam: {
          EWS: { zcs: true, cabd: 'c_ews', asw: 'A_EWS' },
          KMB: { zcs: true, cabd: 'c_kmb', asw: 'A_KMB' },
        },
      },
    };
    p.loadTables = async () => {};
    p.codingScriptIndex = async () => ({ A_EWS: 'ews', A_KMB: 'kmb' });
    p.webCodingScript = async () => ({
      procs: { x: [{ op: 'const', v: 'FGNR_LESEN' }] },
    });
    p.webCodingReadJob = async (sgbd) => ({
      ok: true,
      pars: {
        FAHRGESTELL_NR:
          sgbd === 'c_ews' ? '00000000000000000' : 'WBAPA00000AA00001L',
      },
    });
    const got = await p.ncsReadKeyFromCar('E46');
    assert.strictEqual(got.vin, 'WBAPA00000AA00001');
    assert.strictEqual(got.vinPart, '00000000000000000');
    ok('a blank VIN is passed over for the next module that holds one');
  }

  // A file the browser will not store is not called saved.
  {
    const p = page();
    const { actions, said } = bind(p, { chassis: 'E46' });
    p.fill = (o) => {
      if (o.title === 'FSW_PSW.MAN')
        o.body.querySelector = () => ({ value: 'F\r\n\tc\r\n' });
    };
    p.document.createElement = () => {
      const el = element();
      const ta = { value: '' };
      el.querySelector = () => ta;
      return el;
    };
    store.full = true;
    p.answers = ['Save'];
    await actions.editMan();
    store.full = false;
    assert(!said.some((l) => /^FSW_PSW\.MAN saved/.test(l)), said.join(' | '));
    assert(said.some((l) => /not saved/.test(l)));
    ok('FSW_PSW.MAN is not reported saved when the browser refused it');
  }

  // A Read ECU that fails leaves nothing to code from.
  {
    const p = page();
    const state = {
      chassis: 'E46',
      mod: { sgbd: 'x', umrsg: 'X' },
      read: { fns: functions(), image: null, source: SOURCE },
    };
    p.ncsReadSlot = async () => {
      throw new Error('no answer');
    };
    const { actions } = bind(p, state);
    await actions.readEcu(false);
    assert.strictEqual(state.read, null);
    ok('a failed Read ECU clears the read before it');
  }

  // The expert tree opens, and shows what a write left in the module.
  {
    const p = page();
    const mem = [1];
    car(p, mem);
    const fns = functions();
    p.moduleFunctions = async () => fns;
    const image = { bytes: Uint8Array.from(mem), known: null, block: 0 };
    const scan = new Map();
    scan.images = new Map([['x', image]]);
    scan.sources = new Map([['x', SOURCE]]);
    const cont = element();
    const tree = element();
    cont.querySelector = (s) => (s === '#coding-tree' ? tree : element());
    await p.expertTree(
      'E46',
      [{ sgbd: 'x', label: 'X' }],
      cont,
      () => {},
      scan,
      null
    );
    assert.strictEqual(tree.children.length, 1);
    ok('the desktop Expert tab draws its modules');

    const built = [
      { sgbd: 'x', label: 'X', fns, chassisId: 'E46', source: SOURCE },
    ];
    const state = new Map([['x:F', { current: '01', staged: '02' }]]);
    let drawn = null;
    await p.treeReview(
      built,
      state,
      (s) => s,
      (results) => {
        p.treeKeepWritten(scan, results);
        drawn = JSON.stringify(state.get('x:F'));
      }
    );
    assert.deepStrictEqual(mem, [2]);
    assert.strictEqual(drawn, '{"current":"02","staged":null}');
    assert.strictEqual(p.codingImageValue(fns[0], scan.images.get('x')), '02');
    ok('after a write the screen is redrawn from what the module now holds');
  }

  // The cluster's two temperature tables share twelve bytes; coding one keeps the other.
  const e46 = R('data/daten/E46.json');
  if (!fs.existsSync(e46)) {
    console.log('  skip  coding data not on disk');
  } else {
    const p = page();
    const entry = JSON.parse(fs.readFileSync(e46, 'utf8')).modules.KMB_E46;
    const fns = await p.moduleFunctions('E46', 'kmb', 3, null, entry);
    const gauge = fns.find((f) => f.name === 'KUEHLMITTELTEMP_ANZEIGEWI');
    const table = fns.find((f) => f.name === 'KUEHLMITTELTEMP_WERT');
    assert(gauge && table && gauge.word === table.word);
    const mem = new Array(1024).fill(0);
    for (let i = 0; i < table.byte; i++) mem[table.word + i] = 0x40 + i;
    const before = mem.slice();
    const sent = car(p, mem);
    const image = { bytes: Uint8Array.from(mem), known: null, block: 0 };
    const pick = gauge.values[0];
    const man = `${gauge.name}\r\n\t${pick[0]}\r\n`;
    const { edits, unknown } = p.ncsManEdits(fns, image, man);
    const mod = { sgbd: 'kmb', label: 'KMB', fns, source: SOURCE };
    const res = await p.treeWriteModule(
      mod,
      edits.length ? edits : [{ rule: gauge, hex: pick[1] }],
      new Map()
    );
    for (let i = 0; i < table.byte; i += 2)
      assert.strictEqual(mem[table.word + i], before[table.word + i]);
    if (p.CodingEncode.fieldProblem(gauge)) {
      assert.strictEqual(edits.length, 0);
      assert.match(unknown.join(), /padded/);
      assert.strictEqual(res.ok, false);
      assert.deepStrictEqual(sent, []);
      ok(
        'the gauge table is refused while its mask list is padded, and nothing is sent'
      );
    } else {
      assert.strictEqual(res.ok, true);
      assert.strictEqual(p.CodingEncode.fieldHex(gauge, mem), pick[1]);
      ok('coding the gauge table changes only its own bytes');
    }
  }

  console.log(`\nOK: ${n} checks`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
