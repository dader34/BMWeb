#!/usr/bin/env node
// Checks the Garage's car and scan store, the diff between two reads, and freeze-frame flags.

const assert = require('assert');
const { loadClassic } = require('./lib/load_classic.js');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

// ---- browser globals ----
global.window = global;
// Settings stand-in
const store = {};
global.Settings = {
  get: (k, d) => (k in store ? store[k] : d),
  set: (k, v) => {
    // JSON round-trip, as localStorage does
    store[k] = JSON.parse(JSON.stringify(v));
  },
};
const resetStore = () => {
  for (const k of Object.keys(store)) delete store[k];
};
global.dispChassis = (id) => id;
// hexText as in core/translate.js
global.hexText = (v) => {
  if (v == null || v === '') return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v) || ArrayBuffer.isView(v))
    return Array.from(v, (b) =>
      (b & 0xff).toString(16).toUpperCase().padStart(2, '0')
    ).join('-');
  return String(v);
};
// ident captions, as in protocol.js
global.IPO_IDENT_ROWS = [
  [['VARIANTE'], 'Variant'],
  [['ID_SW_NR'], 'Software number'],
  [['ID_DATUM_KW', 'ID_DATUM_JAHR'], 'Build date (week/year)'],
];

const G = loadClassic('screens/garage/');

// ---- the store ----
{
  resetStore();
  const car = G.garageAddCar({
    vin: 'WBAAV33481FU12345',
    chassis: 'E46',
    label: 'E46 325i',
    model: '325i',
  });
  assert.ok(car.id, 'a saved car gets an id');
  assert.strictEqual(car.vin, 'WBAAV33481FU12345');
  assert.ok(car.added, 'a saved car is stamped');
  ok('a car saves');

  const back = G.garageCars();
  assert.strictEqual(back.length, 1);
  assert.deepStrictEqual(back[0], car, 'the car reads back exactly as stored');
  assert.deepStrictEqual(G.garageCar(car.id), car);
  ok('store round-trip');

  assert.ok(
    Array.isArray(store[G.GARAGE_CARS_KEY]),
    'cars live under their own key'
  );
  ok('cars are keyed under one settings key');

  assert.strictEqual(G.garageFindByVin('WBAAV33481FU12345').id, car.id);
  assert.strictEqual(G.garageFindByVin('FU12345').id, car.id);
  assert.strictEqual(G.garageFindByVin('wbaav33481fu12345').id, car.id);
  assert.strictEqual(G.garageFindByVin('WBAAV33481FU99999'), null);
  ok('a VIN matches on its production number');

  const again = G.garageAddCar({
    vin: 'FU12345',
    chassis: 'E46',
    motor: 'M54',
  });
  assert.strictEqual(again.id, car.id, 'the same VIN keeps the same car');
  assert.strictEqual(again.motor, 'M54', 'what decoded is folded in');
  assert.strictEqual(G.garageCars().length, 1, 'and no duplicate is made');
  ok('re-saving a VIN folds into the existing car');

  G.garageUpdateCar(car.id, { notes: 'needs a coolant flush' });
  assert.strictEqual(G.garageCar(car.id).notes, 'needs a coolant flush');
  assert.strictEqual(G.garageCar(car.id).vin, 'WBAAV33481FU12345');
  ok('a car updates in place');
}

/**
 * A report of one module holding the given faults.
 * @param {string} sgbd
 * @param {object[]} codes
 * @param {object[]} [silent] - modules that did not answer
 * @returns {object} an IpoProtocolReport
 */
function faultReport(sgbd, codes, silent) {
  return {
    kind: 'faults',
    modules: [{ sgbd, via: 'd_motor', label: sgbd.toUpperCase(), codes }],
    silent: silent || [],
    showText: false,
  };
}

// ---- scans: round-trip and cap ----
{
  resetStore();
  const car = G.garageAddCar({ vin: 'FU12345', chassis: 'E46' });
  const scan = G.garageAddScan(
    car.id,
    {
      report: faultReport('ms450ds0', [
        { F_ORT_NR: 31, F_HEX_CODE: '27-C3', F_ORT_TEXT: '27C3 Lambdasonde' },
      ]),
      lines: ['Fg-Nummer   :  WBAAV33481FU12345 aus EWS ausgelesen'],
    },
    { chassis: 'E46' }
  );
  assert.ok(scan && scan.id, 'a scan is kept');
  assert.strictEqual(scan.carId, car.id);
  assert.strictEqual(scan.kind, 'faults');
  assert.deepStrictEqual(scan.summary, {
    modules: 1,
    withFaults: 1,
    faults: 1,
    silent: 0,
  });
  ok('a scan saves with its counts');

  const read = G.garageScan(car.id, scan.id);
  assert.deepStrictEqual(read, scan, 'a scan reads back exactly as stored');
  assert.strictEqual(
    read.report.modules[0].codes[0].F_ORT_TEXT,
    '27C3 Lambdasonde'
  );
  assert.deepStrictEqual(read.lines, [
    'Fg-Nummer   :  WBAAV33481FU12345 aus EWS ausgelesen',
  ]);
  ok('scan round-trip keeps the report and INPA text');

  assert.strictEqual(
    G.garageAddScan(car.id, {
      report: { kind: 'faults', modules: [], silent: [] },
    }),
    null
  );
  ok('an empty report is not kept');

  G.garageRemoveCar(car.id);
  assert.strictEqual(G.garageCars().length, 0);
  assert.strictEqual(G.garageScans(car.id).length, 0);
  ok('dropping a car drops its scans');
}

// byte-array F_HEX_CODE is flattened before saving
{
  resetStore();
  const car = G.garageAddCar({ chassis: 'E46', label: 'E46' });
  const scan = G.garageAddScan(car.id, {
    report: faultReport('ms450ds0', [
      { F_ORT_NR: 31, F_HEX_CODE: new Uint8Array([0x27, 0xc3]) },
    ]),
  });
  const stored = G.garageScan(car.id, scan.id).report.modules[0].codes[0];
  assert.strictEqual(
    stored.F_HEX_CODE,
    '27-C3',
    'a byte-array hex code is flattened before storage'
  );
  assert.strictEqual(global.hexText(stored.F_HEX_CODE), '27-C3');
  ok('F_HEX_CODE survives JSON as the dashed string');
}

// history keeps the newest GARAGE_SCAN_CAP reads
{
  resetStore();
  const car = G.garageAddCar({ chassis: 'E46', label: 'E46' });
  const cap = G.GARAGE_SCAN_CAP;
  for (let i = 0; i < cap + 12; i++) {
    G.garageAddScan(
      car.id,
      {
        report: faultReport('ms450ds0', [{ F_ORT_NR: i, F_HEX_CODE: 'AA-BB' }]),
      },
      { at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() }
    );
  }
  const list = G.garageScans(car.id);
  assert.strictEqual(list.length, cap, `the history stops at ${cap}`);
  assert.strictEqual(
    list[0].report.modules[0].codes[0].F_ORT_NR,
    cap + 11,
    'the newest scan is first'
  );
  assert.strictEqual(
    list[list.length - 1].report.modules[0].codes[0].F_ORT_NR,
    12,
    'the oldest scans were dropped'
  );
  ok(`the scan history is capped at ${cap}, oldest dropped`);

  const before = G.garageScans(car.id).length;
  G.garageRemoveScan(car.id, list[3].id);
  assert.strictEqual(G.garageScans(car.id).length, before - 1);
  assert.strictEqual(G.garageScan(car.id, list[3].id), null);
  ok('one scan deletes');
}

// the cap is per car
{
  resetStore();
  const a = G.garageAddCar({ vin: 'FU00001', chassis: 'E46' });
  const b = G.garageAddCar({ vin: 'FU00002', chassis: 'E39' });
  G.garageAddScan(a.id, { report: faultReport('ms450ds0', []) });
  for (let i = 0; i < G.GARAGE_SCAN_CAP + 5; i++)
    G.garageAddScan(b.id, { report: faultReport('ms430ds0', []) });
  assert.strictEqual(G.garageScans(a.id).length, 1, "one car's flood");
  assert.strictEqual(G.garageScans(b.id).length, G.GARAGE_SCAN_CAP);
  ok('the cap is per car');
}

// ---- the diff ----
{
  // one fault stays, one clears, one is new; Kombi goes quiet, airbag answers
  const from = {
    id: 'a',
    at: '2026-01-01T00:00:00.000Z',
    kind: 'faults',
    report: {
      kind: 'faults',
      modules: [
        {
          sgbd: 'ms450ds0',
          via: 'd_motor',
          label: 'DME',
          codes: [
            { F_ORT_NR: 31, F_HEX_CODE: '27-C3', F_ORT_TEXT: 'stays' },
            { F_ORT_NR: 32, F_HEX_CODE: '28-D4', F_ORT_TEXT: 'goes' },
          ],
        },
      ],
      silent: [{ target: 'mrs4', label: 'Airbag', error: 'ERROR_NO_ANSWER' }],
    },
  };
  const to = {
    id: 'b',
    at: '2026-02-01T00:00:00.000Z',
    kind: 'faults',
    report: {
      kind: 'faults',
      modules: [
        {
          sgbd: 'ms450ds0',
          via: 'd_motor',
          label: 'DME',
          codes: [
            // same fault, now present: unchanged
            {
              F_ORT_NR: 31,
              F_HEX_CODE: '27-C3',
              F_ORT_TEXT: 'stays',
              F_VORHANDEN_TEXT: 'momentan vorhanden',
            },
            { F_ORT_NR: 40, F_HEX_CODE: '30-01', F_ORT_TEXT: 'arrives' },
          ],
        },
      ],
      silent: [{ target: 'kombi46', label: 'Kombi', error: 'ERROR_NO_ANSWER' }],
    },
  };

  const d = G.garageDiffScans(from, to);
  assert.strictEqual(d.kind, 'faults');
  const dme = d.modules.find((m) => m.sgbd === 'ms450ds0');
  assert.strictEqual(dme.added.length, 1, 'one new fault');
  assert.strictEqual(dme.added[0].F_HEX_CODE, '30-01');
  assert.strictEqual(dme.cleared.length, 1, 'one cleared fault');
  assert.strictEqual(dme.cleared[0].F_HEX_CODE, '28-D4');
  assert.strictEqual(dme.same.length, 1, 'one unchanged fault');
  assert.strictEqual(dme.same[0].F_HEX_CODE, '27-C3');
  assert.ok(dme.changed);
  ok('faults split into new / cleared / unchanged');

  assert.strictEqual(
    dme.same[0].F_VORHANDEN_TEXT,
    'momentan vorhanden',
    'the newer copy is the one reported'
  );
  ok('a stored fault turning present is still the same fault');

  const quiet = d.silence.find((s) => s.target === 'kombi46');
  const backAgain = d.silence.find((s) => s.target === 'mrs4');
  assert.strictEqual(quiet.state, 'silent', 'newly silent');
  assert.strictEqual(backAgain.state, 'answering', 'newly answering');
  assert.strictEqual(d.silence.length, 2);
  ok('modules newly silent and newly answering are both reported');

  const counts = G.garageDiffCounts(d);
  assert.deepStrictEqual(counts, {
    added: 1,
    cleared: 1,
    same: 1,
    fields: 0,
    silence: 2,
    modules: 1,
  });
  ok('the diff counts add up');
}

// a fault is matched by its DTC, not its number or text
{
  const mk = (codes) => ({
    report: { kind: 'faults', modules: [{ sgbd: 'x', codes }], silent: [] },
  });
  const d = G.garageDiffScans(
    mk([{ F_ORT_NR: 31, F_HEX_CODE: '27-C3', F_ORT_TEXT: 'Lambdasonde' }]),
    mk([{ F_ORT_NR: 77, F_HEX_CODE: '27-C3', F_ORT_TEXT: 'Oxygen sensor' }])
  );
  assert.strictEqual(d.modules[0].same.length, 1, 'the DTC matched');
  assert.strictEqual(d.modules[0].added.length, 0);
  assert.strictEqual(d.modules[0].cleared.length, 0);
  ok('the hex DTC identifies a fault, not its number or text');

  // without hex, the location number is the identity
  const n = G.garageDiffScans(
    mk([{ F_ORT_NR: 5, F_ORT_TEXT: 'alt' }]),
    mk([{ F_ORT_NR: 5, F_ORT_TEXT: 'alt' }])
  );
  assert.strictEqual(n.modules[0].same.length, 1);
  ok('a fault with no hex falls back to its location number');

  assert.strictEqual(G.garageFaultKey({ F_HEX_CODE: '27-C3' }), 'H:27C3');
  assert.strictEqual(
    G.garageFaultKey({ F_HEX_CODE: '27C3' }),
    G.garageFaultKey({ F_HEX_CODE: '27-C3' }),
    'a flattened byte string and a plain hex string name the same fault'
  );
  assert.strictEqual(G.garageFaultKey({ F_ORT_NR: 31 }), 'N:31');
  assert.strictEqual(
    G.garageFaultKey({}),
    '',
    'an unidentifiable fault has no key'
  );
  ok('the fault key prefers the DTC over the location number');
}

// a module present in only one read
{
  const d = G.garageDiffScans(
    {
      report: {
        kind: 'faults',
        modules: [{ sgbd: 'gone', codes: [{ F_HEX_CODE: 'AA-01' }] }],
        silent: [],
      },
    },
    {
      report: {
        kind: 'faults',
        modules: [{ sgbd: 'fresh', codes: [{ F_HEX_CODE: 'BB-02' }] }],
        silent: [],
      },
    }
  );
  const gone = d.modules.find((m) => m.sgbd === 'gone');
  const fresh = d.modules.find((m) => m.sgbd === 'fresh');
  // missing from the newer read: unread, not cleared
  assert.strictEqual(
    gone.cleared.length,
    0,
    'a module no longer read clears nothing'
  );
  assert.strictEqual(gone.unread, true);
  assert.ok(d.silence.some((s) => s.target === 'gone' && s.state === 'silent'));
  assert.strictEqual(fresh.added.length, 1, 'a module read for the first time');
  assert.ok(
    d.silence.some((s) => s.target === 'fresh' && s.state === 'answering')
  );
  ok('modules only one side saw: unread on one side, first read on the other');
}

// ident reads: changed fields with their captions
{
  const mk = (ident) => ({
    report: {
      kind: 'ident',
      modules: [{ sgbd: 'ms450ds0', label: 'DME', codes: [], ident }],
      silent: [],
    },
  });
  const d = G.garageDiffScans(
    mk({ VARIANTE: 'MS450DS0', ID_SW_NR: '7519308', ID_DATUM_KW: '12' }),
    mk({ VARIANTE: 'MS450DS0', ID_SW_NR: '7548166', ID_DATUM_KW: '12' })
  );
  assert.strictEqual(d.kind, 'ident');
  const m = d.modules[0];
  assert.strictEqual(m.fields.length, 1, 'only the software number moved');
  assert.strictEqual(m.fields[0].key, 'ID_SW_NR');
  assert.strictEqual(m.fields[0].label, 'Software number');
  assert.strictEqual(m.fields[0].from, '7519308');
  assert.strictEqual(m.fields[0].to, '7548166');
  assert.ok(m.changed);
  ok('a changed ident field is reported with its caption');

  const same = G.garageDiffScans(
    mk({ VARIANTE: 'MS450DS0', ID_SW_NR: '7519308' }),
    mk({ VARIANTE: 'MS450DS0', ID_SW_NR: '7519308' })
  );
  assert.strictEqual(same.modules[0].fields.length, 0);
  assert.strictEqual(same.modules[0].changed, false);
  ok('an unchanged ident read reports nothing');

  const extra = G.garageDiffScans(
    mk({ ID_COD_INDEX: '01' }),
    mk({ ID_COD_INDEX: '02' })
  );
  assert.strictEqual(extra.modules[0].fields.length, 1);
  assert.strictEqual(extra.modules[0].fields[0].key, 'ID_COD_INDEX');
  ok('an uncaptioned ident field still counts as a change');

  const appears = G.garageDiffScans(mk({}), mk({ ID_SW_NR: '7548166' }));
  assert.strictEqual(appears.modules[0].fields[0].from, '');
  assert.strictEqual(appears.modules[0].fields[0].to, '7548166');
  ok('a field that appears is a change from empty');
}

// ---- VIN from a finished read ----
{
  assert.strictEqual(
    G.garageVinFromView({
      lines: [
        'Inpa-Script :  E46',
        'Fg-Nummer   :  WBAAV33481FU12345 aus EWS ausgelesen',
      ],
    }),
    'WBAAV33481FU12345'
  );
  ok('the VIN is read out of the protocol header');

  // a failed VIN read on the same line
  assert.strictEqual(
    G.garageVinFromView({ lines: ['Fg-Nummer   :  EWS-Error: no answer'] }),
    ''
  );
  for (const said of [
    'nicht lesbar',
    'keine Antwort vom Steuergeraet',
    'Fehler beim Lesen',
    '-----------------',
    'WBAAV33481FU1234567', // 19 characters
  ])
    assert.strictEqual(
      G.garageVinFromView({ lines: [`Fg-Nummer   :  ${said}`] }),
      '',
      `"${said}" was taken as the car's VIN`
    );
  assert.strictEqual(
    G.garageVinFromView({
      report: { modules: [{ ident: { FG_NR: 'nicht codiert' } }] },
    }),
    ''
  );
  // a 7-character production number counts, any case
  assert.strictEqual(
    G.garageVinFromView({ lines: ['VIN: fu12345 read from EWS'] }),
    'FU12345'
  );
  ok('a failed VIN read is not taken as a VIN');

  // ident reads carry it as FG_NR or AIF_FG_NR
  assert.strictEqual(
    G.garageVinFromView({
      report: {
        kind: 'ident',
        modules: [{ sgbd: 'ews', ident: { FG_NR: 'WBAAV33481FU12345' } }],
      },
    }),
    'WBAAV33481FU12345'
  );
  assert.strictEqual(
    G.garageVinFromView({
      report: {
        kind: 'ident',
        modules: [
          { sgbd: 'kombi46', ident: { AIF_FG_NR: 'WBAAV33481FU12345' } },
        ],
      },
    }),
    'WBAAV33481FU12345'
  );
  ok('the VIN is read out of an ident answer, either spelling');

  assert.strictEqual(G.garageVinFromView({ lines: ['nothing here'] }), '');
  assert.strictEqual(G.garageVinFromView({}), '');
  ok('a read that names no VIN reports none');
}

// ---- freeze frames ----
{
  // two readings and one enumerated state in F_UW<n> fields
  const code = {
    F_ORT_NR: 31,
    F_HEX_CODE: '27-C3',
    F_UW1_TEXT: 'STAT_SPANNUNG_KL30_WERT',
    F_UW1_WERT: '12.4',
    F_UW1_EINH: 'V',
    F_UW2_TEXT: 'Motor Status',
    F_UW2_WERT: '0 ES - Motor steht',
    F_UW2_EINH: '0-n',
    F_UW3_TEXT: 'STAT_MOTORTEMPERATUR_WERT',
    F_UW3_WERT: '91',
    F_UW3_EINH: '°C',
  };
  const fields = G.garageEnvKeys(code);
  assert.strictEqual(fields.length, 3, 'every captured field is read');
  assert.deepStrictEqual(fields[0], {
    i: 1,
    label: 'STAT_SPANNUNG_KL30_WERT',
    value: '12.4',
    unit: 'V',
  });
  ok('a fault’s freeze frame is read out of its F_UW fields');

  assert.strictEqual(
    G.garageEnvKeys({ F_UW1_TEXT: 'x' }).length,
    0,
    'a label with no value is skipped'
  );
  ok('an incomplete freeze-frame field is skipped');

  // a state word is never range-checked
  assert.strictEqual(G.garageEnvValue('0 ES - Motor steht'), null);
  assert.strictEqual(G.garageEnvValue('12.4'), 12.4);
  assert.strictEqual(G.garageEnvValue('-40'), -40);
  assert.strictEqual(G.garageEnvValue(''), null);
  ok('a state word is not read as a number');

  const clean = G.garageEnvChecks(code);
  assert.strictEqual(
    clean.filter((f) => f.warn).length,
    0,
    'healthy values carry no flag'
  );
  ok('values inside every rule are left unmarked');
}

// the script's own band, from the module's decoded screens
{
  // a gauge with its declared okMin/okMax
  const screens = {
    screens: {
      s_klemmen: {
        lines: [
          {
            elements: [
              { t: 'text', s: 'Terminal 30 voltage [volts]', row: 6, col: 40 },
              {
                t: 'gauge',
                row: 7,
                col: 40,
                key: 'STAT_SPANNUNG_KL30_WERT',
                min: 0,
                max: 25,
                okMin: 6,
                okMax: 16,
                fmt: '2.1',
              },
            ],
          },
        ],
      },
    },
  };
  assert.deepStrictEqual(
    G.garageBandFor(screens, 'STAT_SPANNUNG_KL30_WERT'),
    { min: 6, max: 16 },
    "the author's declared band is found"
  );
  assert.strictEqual(
    G.garageBandFor(screens, 'STAT_NOT_DRAWN'),
    null,
    'a key no gauge draws has no band'
  );
  ok('the script’s gauge band is read out of the module IR');

  // okMin === okMax means no band
  const none = {
    elements: [
      {
        t: 'gauge',
        key: 'STAT_DSC_ABS_VL',
        min: 0,
        max: 4095,
        okMin: 0,
        okMax: 0,
      },
    ],
  };
  assert.strictEqual(
    G.garageBandFor(none, 'STAT_DSC_ABS_VL'),
    null,
    'okMin === okMax is no band at all'
  );
  ok('a gauge with no declared band yields no band');

  // outside the script band, inside the physics table: the script rule fires
  const w = G.garageWarnFor(
    { label: 'STAT_SPANNUNG_KL30_WERT', value: '17.2', unit: 'V' },
    { screens }
  );
  assert.ok(w, 'a value outside the declared band is flagged');
  assert.strictEqual(w.source, 'script');
  assert.ok(
    w.text.includes('6 to 16'),
    'the flag quotes the band it was judged against'
  );
  ok('a reading outside the script’s band is flagged, citing the band');

  assert.strictEqual(
    G.garageWarnFor(
      { label: 'STAT_SPANNUNG_KL30_WERT', value: '12.4', unit: 'V' },
      { screens }
    ),
    null
  );
  ok('a reading inside the script’s band is not flagged');
}

// the physics table, where no script band exists
{
  const V = (v) =>
    G.garageWarnFor(
      { label: 'STAT_SPANNUNG_KL30_WERT', value: v, unit: 'V' },
      {}
    );
  assert.strictEqual(V('12.4'), null, 'a healthy battery is not flagged');
  assert.strictEqual(V('13.9'), null, 'a charging system is not flagged');
  const flat = V('9.8');
  assert.ok(flat, 'a flat battery is flagged');
  assert.strictEqual(flat.source, 'physics');
  assert.ok(
    flat.text.includes('11.5') && flat.text.includes('fixed table'),
    'the flag names the bound and its source'
  );
  const over = V('16.2');
  assert.ok(over && over.source === 'physics', 'an overcharge is flagged');
  ok('battery voltage is checked against the fixed table, and cites it');

  const T = (v) =>
    G.garageWarnFor(
      { label: 'STAT_MOTORTEMPERATUR_WERT', value: v, unit: '°C' },
      {}
    );
  assert.strictEqual(T('91'), null, 'a warm engine is not flagged');
  assert.ok(T('124'), 'an overheating engine is flagged');
  assert.ok(T('-45'), 'an impossible cold reading is flagged');
  ok('coolant temperature is checked against the fixed table');

  const R = (v) =>
    G.garageWarnFor(
      { label: 'STAT_MOTORDREHZAHL_WERT', value: v, unit: '/min' },
      {}
    );
  assert.strictEqual(R('750'), null, 'an idle is not flagged');
  assert.ok(R('7400'), 'an over-rev is flagged');
  ok('engine speed is checked against the fixed table');

  assert.strictEqual(
    G.garageWarnFor(
      { label: 'Kilometerstand', value: '184000', unit: 'km' },
      {}
    ),
    null
  );
  ok('a field no rule names is left alone');

  for (const r of G.GARAGE_PHYSICS) {
    assert.ok(r.id && r.keys.length && r.unit, `${r.id} is complete`);
    assert.ok(r.min < r.max, `${r.id} has a real range`);
    assert.ok(r.why && r.why.length > 20, `${r.id} says why`);
  }
  ok('every physics rule carries its bounds and its reasoning');
}

// the history rule needs enough agreeing past reads
{
  const field = { label: 'STAT_SPANNUNG_KL30_WERT', value: '12.1', unit: 'V' };
  assert.strictEqual(
    G.garageWarnFor(field, { history: ['11.2', '10.9'] }),
    null,
    'two agreeing reads are not a trend'
  );
  const t = G.garageWarnFor(field, { history: ['11.2', '10.9', '11.0'] });
  assert.ok(t, 'three agreeing reads are');
  assert.strictEqual(t.source, 'history');
  assert.strictEqual(t.level, 'note');
  assert.ok(t.text.includes('3'), 'the note counts what it saw');
  ok(`a history note needs ${G.GARAGE_TREND_MIN} agreeing reads`);

  assert.strictEqual(
    G.garageWarnFor(field, { history: ['11.2', '12.8', '11.0'] }),
    null,
    'a single healthy read breaks the trend'
  );
  ok('a history note needs every read to agree');
}

// a fault logged again: same code, moved freeze frame
{
  const before = {
    F_HEX_CODE: '27-C3',
    F_HFK: '3',
    F_UW1_TEXT: 'STAT_SPANNUNG_KL30_WERT',
    F_UW1_WERT: '12.4',
  };
  const again = {
    F_HEX_CODE: '27-C3',
    F_HFK: '5',
    F_UW1_TEXT: 'STAT_SPANNUNG_KL30_WERT',
    F_UW1_WERT: '10.1',
  };
  const s = G.garageEnvSummary(before, again);
  assert.strictEqual(s.recurred, true, 'a higher count means it logged again');
  assert.deepStrictEqual(s.changed, ['STAT_SPANNUNG_KL30_WERT']);
  ok('a fault whose freeze frame moved is seen as logged again');

  assert.strictEqual(G.garageEnvSummary(before, before).recurred, false);
  ok('an untouched fault has not recurred');

  // the diff still calls it unchanged
  const mk = (c) => ({
    report: {
      kind: 'faults',
      modules: [{ sgbd: 'x', codes: [c] }],
      silent: [],
    },
  });
  const d = G.garageDiffScans(mk(before), mk(again));
  const m = d.modules[0];
  assert.strictEqual(m.same.length, 1, 'it is still stored');
  assert.strictEqual(m.added.length, 0);
  assert.strictEqual(m.cleared.length, 0);
  assert.ok(!m.changed, 'nothing to show for it');
  ok('a fault in both reads is unchanged whatever its counter did');
}

// ---- a decoded VIN becomes a garage entry ----
{
  const entry = G.garageCarFromHit({
    vin: 'WBAAV33481FU12345',
    chassis: 'E46',
    model: '325i',
    body: 'Lim',
    motor: 'M54',
    prod: '20010312',
  });
  assert.strictEqual(entry.vin, 'WBAAV33481FU12345');
  assert.strictEqual(entry.chassis, 'E46');
  assert.strictEqual(entry.label, 'E46 325i');
  assert.strictEqual(entry.motor, 'M54');
  ok('a decoded VIN becomes a garage entry');
}

// ---- a scan from a car's page files against that car ----
{
  resetStore();
  const byVin = G.garageAddCar({ vin: 'WBAAV33481FU12345', chassis: 'E46' });
  const bare = G.garageAddCar({ chassis: 'E39' });
  assert.strictEqual(G.garageScanTarget('WBAAV33481FU12345'), null);
  ok('no target set: nothing is filed without asking');

  G.garageScanFor(bare.id);
  assert.strictEqual(G.garageScanTarget().id, bare.id);
  assert.strictEqual(G.garageScanTarget('WBAAV33481FU99999').id, bare.id);
  ok('a car saved without a VIN takes the read whatever VIN it found');

  G.garageScanFor(byVin.id);
  assert.strictEqual(G.garageScanTarget().id, byVin.id);
  assert.strictEqual(G.garageScanTarget('wbaav33481fu12345').id, byVin.id);
  assert.strictEqual(G.garageScanTarget('WBAAV33481FU99999'), null);
  ok('a car with a VIN refuses a read that identified as another car');

  G.garageScanTargetClear();
  assert.strictEqual(G.garageScanTarget(), null);
  G.garageScanFor(bare.id);
  G.garageRemoveCar(bare.id);
  assert.strictEqual(G.garageScanTarget(), null);
  ok('the target clears, and a deleted car is no target');
}

// ---- only like kinds are compared ----
{
  const mk = (id, kind) => ({ id, kind, at: id });
  const scans = [
    mk('5', 'ident'),
    mk('4', 'faults'),
    mk('3', 'ident'),
    mk('2', 'faults'),
    mk('1', 'faults'),
  ];
  assert.strictEqual(G.garagePrevSameKind(scans, '5').id, '3');
  assert.strictEqual(G.garagePrevSameKind(scans, '4').id, '2');
  assert.strictEqual(G.garagePrevSameKind(scans, '1'), null);
  const pair = G.garageScanPair(scans);
  assert.deepStrictEqual([pair.from.id, pair.to.id], ['3', '5']);
  assert.deepStrictEqual(
    (() => {
      const p = G.garageScanPair([
        mk('9', 'ident'),
        mk('8', 'faults'),
        mk('7', 'faults'),
      ]);
      return [p.from.id, p.to.id];
    })(),
    ['7', '8'],
    'a lone newest ident falls back to the fault pair'
  );
  assert.strictEqual(
    G.garageScanPair([mk('9', 'ident'), mk('8', 'faults')]),
    null
  );
  ok(
    'compare offers the newest pair of one kind, never a fault list against an ident table'
  );
}

// ---- one fault, different spellings ----
{
  const scan = (codes) => ({
    kind: 'faults',
    report: {
      kind: 'faults',
      modules: [{ sgbd: 'ms450ds0', label: 'MS45', codes }],
      silent: [],
    },
  });
  // read 1: hex, location number and DTC in the text
  const a = scan([
    {
      F_HEX_CODE: '27-C3',
      F_ORT_NR: 10179,
      F_ORT_TEXT: '27C3 DMTL leak detection',
    },
    { F_HEX_CODE: '5E-15', F_ORT_NR: 94, F_ORT_TEXT: '5E15 CAN timeout EGS' },
  ]);
  // read 2: only the location number is shared
  const b = scan([
    { F_ORT_NR: 10179, F_ORT_TEXT: 'DMTL leak detection' },
    { F_ORT_NR: 94, F_ORT_TEXT: 'CAN timeout EGS' },
    { F_HEX_CODE: '30-01', F_ORT_NR: 12289, F_ORT_TEXT: '3001 something new' },
  ]);
  const d = G.garageDiffScans(a, b);
  const m = d.modules[0];
  assert.strictEqual(
    m.cleared.length,
    0,
    'nothing cleared: both faults are still there'
  );
  assert.strictEqual(m.same.length, 2, 'both matched on the location number');
  assert.strictEqual(m.added.length, 1, 'only the genuinely new one is new');
  assert.deepStrictEqual(G.garageFaultKeys(a.report.modules[0].codes[0]), [
    'H:27C3',
    'N:10179',
  ]);
  // hex only in the new read, text code only in the old
  const d2 = G.garageDiffScans(
    scan([{ F_ORT_TEXT: '27C3 DMTL leak detection' }]),
    scan([{ F_HEX_CODE: '27C3', F_ORT_TEXT: 'DMTL leak detection' }])
  );
  assert.strictEqual(d2.modules[0].cleared.length, 0);
  assert.strictEqual(d2.modules[0].added.length, 0);
  ok('a fault matches on any identity it shares with the other read');
}

// ---- status byte changes; an unread module is not cleared ----
{
  const rep = (modules) => ({
    kind: 'faults',
    report: { kind: 'faults', modules, silent: [] },
  });
  const older = rep([
    {
      sgbd: 'ms450ds0',
      via: 'd_0012',
      label: 'MS45',
      codes: [
        {
          F_HEX_CODE: '27-C3-22',
          F_ORT_NR: 10179,
          F_ORT_TEXT: '27C3 DMTL leak detection',
        },
      ],
    },
    {
      sgbd: 'dsc_mk60',
      via: 'd_0044',
      label: 'DSC MK60',
      codes: [
        {
          F_HEX_CODE: '5E-15-20',
          F_ORT_NR: 24085,
          F_ORT_TEXT: 'CAN timeout EGS',
        },
      ],
    },
  ]);
  const newer = rep([
    {
      sgbd: 'ms450ds0',
      via: 'd_0012',
      label: 'MS45',
      codes: [
        {
          F_HEX_CODE: '27-C3-62',
          F_ORT_NR: 10179,
          F_ORT_TEXT: '27C3 DMTL leak detection',
        },
      ],
    },
  ]);
  const d = G.garageDiffScans(older, newer);
  const ms = d.modules.find((m) => m.sgbd === 'ms450ds0');
  assert.strictEqual(
    ms.same.length,
    1,
    'status byte 22 -> 62 is the same fault'
  );
  assert.strictEqual(ms.added.length + ms.cleared.length, 0);
  const dsc = d.modules.find((m) => m.sgbd === 'dsc_mk60');
  assert.strictEqual(
    dsc.cleared.length,
    0,
    'a module the newer read lacks has nothing cleared'
  );
  assert.strictEqual(dsc.unread, true);
  assert.deepStrictEqual(
    d.silence.map((s) => [s.target, s.state]),
    [['d_0044', 'silent']]
  );
  assert.strictEqual(G.garageDiffCounts(d).cleared, 0);
  assert.deepStrictEqual(
    G.garageFaultKeys({
      F_HEX_CODE: '01-42-01-E1-82-C4-FF-FF-FF',
      F_ORT_NR: 1,
    }),
    ['H:0142', 'N:1']
  );
  ok(
    'identity is the code bytes; an unread module is an answering change, not a clearing'
  );
}

// ---- steering and gearbox stay with the car ----
{
  resetStore();
  const hit = {
    vin: 'FU55555',
    chassis: 'E46',
    model: '325i',
    steer: 'R',
    gear: 'A',
  };
  const car = G.garageAddCar(G.garageCarFromHit(hit));
  assert.strictEqual(car.steer, 'R');
  assert.strictEqual(car.gear, 'A');
  const again = G.garageAddCar({ vin: 'FU55555', chassis: 'E46', gear: 'M' });
  assert.strictEqual(again.steer, 'R');
  assert.strictEqual(again.gear, 'M');
  ok('a decoded car keeps its steering and gearbox');
}

// ---- a scan older than the others files in date order ----
{
  resetStore();
  const car = G.garageAddCar({ vin: 'FU12345', chassis: 'E46' });
  const add = (at) =>
    G.garageAddScan(car.id, { report: faultReport('ms450ds0', []) }, { at });
  add('2026-03-01T00:00:00.000Z');
  add('2026-05-01T00:00:00.000Z');
  add('2026-04-01T00:00:00.000Z');
  add('2026-01-01T00:00:00.000Z');
  const months = G.garageScans(car.id).map((s) => s.at.slice(5, 7));
  assert.deepStrictEqual(months, ['05', '04', '03', '01']);
  ok('a saved shared report files by its own date');
}

// ---- two entries of one fault in the older scan ----
{
  const code = { F_ORT_NR: 31, F_HEX_CODE: '27-C3' };
  const d = G.garageDiffScans(
    { report: faultReport('ms450ds0', [code, { ...code }]) },
    { report: faultReport('ms450ds0', [code]) }
  );
  assert.strictEqual(d.modules[0].cleared.length, 0);
  assert.strictEqual(d.modules[0].same.length, 1);
  ok('a fault still stored is not called cleared');
}

// ---- placeholders are not a VIN ----
{
  const from = (...nrs) =>
    G.garageVinFromView({
      report: { modules: nrs.map((n) => ({ ident: { FG_NR: n } })) },
    });
  for (const bad of ['UNBEKANNT', '0000000', 'FFFFFFF', '-------'])
    assert.strictEqual(from(bad), '', bad);
  assert.strictEqual(from('0000000', 'NJ87379'), 'NJ87379');
  assert.strictEqual(from('WBAET37495NJ87379'), 'WBAET37495NJ87379');
  ok('blank chassis numbers are skipped for the next module');
}

console.log(`garage: ${passed} checks passed`);

// ---- a shared link carries the report, no VIN ----
(async () => {
  const car = {
    id: 'c1',
    vin: 'WBAET37495NJ87379',
    chassis: 'E46',
    label: 'E46 325i M54',
  };
  const scan = {
    id: 's1',
    kind: 'faults',
    at: '2026-09-09T03:49:34.020Z',
    chassis: 'E46',
    report: {
      kind: 'faults',
      modules: [
        {
          sgbd: 'ms450ds0',
          via: 'd_motor',
          label: 'MS45',
          codes: [
            {
              F_HEX_CODE: '27-C3-22',
              F_ORT_NR: 10179,
              F_ORT_TEXT: '27C3 DMTL leak detection',
            },
          ],
        },
      ],
      silent: [{ target: 'd_009c', label: 'D_009C', error: 'ERROR_NO_ANSWER' }],
    },
    summary: { modules: 1, withFaults: 1, faults: 1, silent: 1 },
  };
  let n = 0;
  try {
    const payload = await G.garageShareEncode(scan, car);
    assert.ok(/^[A-Za-z0-9_-]+$/.test(payload), 'base64url, nothing to escape');
    assert.ok(!payload.includes('WBAET'), 'the VIN is not in the link');
    const back = await G.garageShareDecode(payload);
    assert.strictEqual(back.v, 1);
    assert.strictEqual(back.label, 'E46 325i M54');
    assert.strictEqual(back.chassis, 'E46');
    assert.deepStrictEqual(back.report, scan.report);
    assert.strictEqual(
      JSON.stringify(back).includes('WBAET37495NJ87379'),
      false
    );
    n++;
    const url = await G.garageShareUrl(scan, car, 'https://bmweb.danner.ink/');
    assert.ok(url.startsWith('https://bmweb.danner.ink/#report/'));
    assert.strictEqual(await G.garageShareDecode('not-a-payload'), null);
    n++;
    const ident = {
      ...scan,
      kind: 'ident',
      report: {
        kind: 'ident',
        modules: [
          {
            sgbd: 'kombi46',
            label: 'KOMBI',
            ident: {
              ID_SW_NR: '12',
              FG_NR: car.vin,
              AIF_FG_NR: 'NJ87379',
              VIN: car.vin,
            },
          },
          { sgbd: 'ms450ds0', label: 'MS45', codes: [] },
        ],
      },
    };
    const named = await G.garageShareDecode(
      await G.garageShareEncode(ident, { ...car, label: car.vin })
    );
    assert.ok(!JSON.stringify(named).includes('NJ87379'), 'no VIN anywhere');
    assert.deepStrictEqual(named.report.modules[0].ident, { ID_SW_NR: '12' });
    assert.strictEqual(ident.report.modules[0].ident.FG_NR, car.vin);
    n++;
    console.log(`garage share: ${n} checks passed`);
  } catch (e) {
    console.error('garage share: FAIL', e);
    process.exitCode = 1;
  }
})();
