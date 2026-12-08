#!/usr/bin/env node
// The test-module player runs B1362 (boost pressure sensor) with a scripted
// user and fake car: step order, texts, values, verdicts and halts.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const FIX = path.join(__dirname, 'fixtures', 'abl');
let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

const E = require(
  path.join(ROOT, 'app', 'renderer', 'core', 'abl', 'engine.js')
);
const { AblEngine, AblHalt, ablText, ablEval, ablJobResult, ablJobSpec } = E;

/** @param {string} name @returns {object} the fixture graph */
const load = (name) =>
  JSON.parse(fs.readFileSync(path.join(FIX, `${name}.json`), 'utf8'));

const B1362 = load('B1362');
const FSLISTE1 = load('FSLISTE1');

async function main() {
  // ---- the pieces the walker leans on ----
  {
    // an EDIABAS answer, in the shape the app's job runner returns
    const answer = {
      sets: [
        { OBJECT: 'd63mm670', SAETZE: 1, VARIANTE: 'D63MM670' },
        { STAT_LADEDRUCK_WERT: 1034, STAT_UMGEBUNGSDRUCK_WERT: 1002 },
      ],
    };
    assert.strictEqual(ablJobResult(answer, '/Result/Rows/$Count'), 1);
    assert.strictEqual(
      ablJobResult(answer, '/Result/Status/VARIANTE'),
      'D63MM670'
    );
    assert.strictEqual(
      ablJobResult(answer, '/Result/Rows/Row[0]/STAT_LADEDRUCK_WERT'),
      1034
    );
    assert.strictEqual(
      ablJobResult(answer, '/Result/Rows/Row[1]/STAT_LADEDRUCK_WERT'),
      null
    );
    ok('result paths map onto EDIABAS sets');

    // the browser VM carries the system record beside the sets, not ahead
    const web = {
      sets: [{ STAT_LADEDRUCK_WERT: 7 }],
      system: { VARIANTE: 'ms450ds0', SAETZE: 1 },
    };
    assert.strictEqual(ablJobResult(web, '/Result/Rows/$Count'), 1);
    assert.strictEqual(
      ablJobResult(web, '/Result/Status/VARIANTE'),
      'ms450ds0'
    );
    ok('the browser VM answer shape reads the same');
  }

  {
    // an unset register is 0
    const ctx = { vars: {}, out: {}, answer: null };
    assert.strictEqual(ablEval('num3 != 0', ctx), false);
    assert.strictEqual(ablEval('(num) != 0', ctx), false);
    assert.strictEqual(ablEval('num3 != 1', ctx), true);
    ok('an unset exit register reads as zero');

    const vars = { SgbdM_v: 'd63mm670', Patm_v: 1002, Plad_v: 1034, SELEKT: 2 };
    const c2 = { vars, out: { Result: 2 }, answer: null };
    assert.strictEqual(ablEval('SgbdM_v == "d63mm670"', c2), true);
    assert.strictEqual(ablEval('SgbdM_v == "D63MM670"', c2), false);
    assert.strictEqual(
      ablEval('__convertToDouble((Patm_v - Plad_v))', c2),
      -32
    );
    assert.strictEqual(ablEval('out.Result', c2), 2);
    assert.strictEqual(ablEval('SELEKT == 1', c2), false);
    ok('the expression dialect evaluates');
  }

  {
    // an override naming a variable is the variant IDENT resolved
    const start = B1362.steps.Start.nodes.find((n) => n.type === 'ecu_job');
    const s1 = ablJobSpec(start, {});
    assert.strictEqual(s1.job, 'IDENT');
    assert.strictEqual(s1.group, 'D_MOTOR');
    assert.strictEqual(s1.sgbd, '', 'the literal override is the group itself');

    const live = B1362.steps.Status_Fuehler_05_s.nodes.find(
      (n) => n.type === 'ecu_job'
    );
    const s2 = ablJobSpec(live, { Sgbd_v: 'd63mm670' });
    assert.strictEqual(s2.job, 'STATUS_MESSWERTBLOCK_LESEN');
    assert.strictEqual(s2.sgbd, 'd63mm670', 'the override names the variant');
    assert.strictEqual(s2.argText, '1;IPUMG;IPLAD');
    ok('a job node flattens to job, address and argument text');
  }

  {
    // placeholders name module variables
    const live = B1362.steps.Status_Fuehler_05_s.nodes.find(
      (n) =>
        n.type === 'message' &&
        n.params &&
        n.params.txtParam &&
        n.params.txtParam.params
    );
    const t = ablText(live.params.txtParam, {
      Plad_v: 1034,
      Patm_v: 1002,
      Pdiff_v: -32,
    });
    assert.ok(t.includes('Boost pressure: 1034 mbar'), t);
    assert.ok(t.includes('Difference: -32 mbar'), t);
    ok('a text substitutes its variables');

    // a composite text is lines: an empty _NEWLINE part is a line break
    const meas = B1362.steps.Pruefung_Sensor_08_s.nodes.find(
      (n) => n.type === 'measurement'
    );
    assert.strictEqual(
      ablText(meas.params.AdaptionsText, {}),
      'Voltage measurement\n\n' +
        'Test probe 1 (+): A_LDF\n' +
        'Test probe 1 (-): M_LDF\n' +
        'Measure voltage with engine stationary.'
    );
    ok('a composite text lays out as the lines the frames show');
  }

  // ---- a scripted run of the whole module ----

  /**
   * Run B1362 with a scripted user and a fake car.
   * @param {object} script - {selections, value, reached, quits}
   * @returns {Promise<object>} {verdict, engine, shown}
   */
  async function runB1362(script) {
    const picks = (script.selections || []).slice();
    /** @type {object[]} what the screen was asked to show, in order */
    const shown = [];
    /** @type {string[]} the steps the module entered, in order */
    const steps = [];
    let liveQuit = script.liveQuit == null ? 1 : script.liveQuit;
    const engine = new AblEngine(B1362, {
      onStep: (s) => {
        if (steps.at(-1) !== s) steps.push(s);
      },
      ui: {
        message: async (m) => {
          shown.push(m);
          // the live frame stays open until the scripted Continue
          if (m.live) return { quit: --liveQuit <= 0 };
          return { quit: true };
        },
        selection: async (s) => {
          shown.push(s);
          const p = picks.shift();
          assert.ok(p != null, 'the script ran out of selections');
          return p;
        },
        value: async (v) => {
          shown.push(v);
          return { value: script.value, reached: script.reached };
        },
        hide: async () => {
          shown.push({ kind: 'hide' });
        },
      },
      job: async (spec) => {
        shown.push({ kind: 'job', job: spec.job, sgbd: spec.sgbd });
        if (spec.job === 'IDENT')
          return { sets: [{ SAETZE: 0, VARIANTE: 'd63mm670' }] };
        if (spec.job === 'STATUS_MESSWERTBLOCK_LESEN')
          return {
            sets: [
              { SAETZE: 1, VARIANTE: 'd63mm670' },
              { STAT_LADEDRUCK_WERT: 1034, STAT_UMGEBUNGSDRUCK_WERT: 1002 },
            ],
          };
        return { sets: [] };
      },
      native: {
        // the fault-memory library stands in with the count and resolved SGBD
        submodule: async ({ identifier, seed }) => {
          assert.strictEqual(identifier, 'ABL-GEN-GISTA_FSLISTE1');
          // values travel as one-element string arrays
          assert.deepStrictEqual(
            seed.SG_gruppe_v,
            ['D_MOTOR'],
            'the caller hands the group down'
          );
          return {
            Status_Fehlerspeicher_v: script.faults == null ? 1 : script.faults,
            Sgbd_v: ['d63mm670'],
            Status_Ident_v: ['OKAY'],
          };
        },
      },
      module: async () => FSLISTE1,
    });
    const verdict = await engine.run();
    return { verdict, engine, shown, steps };
  }

  {
    // stored fault, live comparison, sensor check, 1.3 V, Yes
    const { verdict, engine, shown, steps } = await runB1362({
      faults: 1,
      selections: [2, 3, 4],
      value: 1.3,
      reached: true,
    });

    // the step order the recovery names
    assert.deepStrictEqual(
      steps,
      [
        'Start',
        'Initialisierung_01_s',
        'G9999_FSLESEN30',
        'Fehlerstatus_04_s',
        'Status_Fuehler_05_s',
        'Auswahl_06_s',
        'Pruefung_Sensor_08_s',
        'Auswahl_06_s',
        'Massnahme_33_s',
      ],
      'the module walks its own step order'
    );
    ok('B1362 walks its steps');

    // what the left pane said, in order
    const texts = shown.filter((s) => s.kind === 'message').map((s) => s.text);
    assert.ok(
      texts[0].startsWith(
        'In the next test step, the boost pressure is measured'
      ),
      texts[0]
    );
    assert.ok(
      texts.some((t) => t.startsWith('Compare setpoints and actual values')),
      'the comparison frame was drawn'
    );
    assert.ok(
      texts.some((t) => t.startsWith('Possible causes of fault')),
      'the causes screen followed the comparison'
    );
    assert.ok(
      texts.some((t) => t === 'Go to Selection'),
      'the sensor test returns to the selection'
    );
    assert.strictEqual(
      texts.at(-1),
      'End of test module. Continue in testing schedule.',
      'the module signs off the way the tool does'
    );
    ok('the texts are the ones the frames show');

    // the computed number: the frames read 1034 / 1002 / -32
    const cmp = texts.find((t) => t.startsWith('Compare setpoints'));
    assert.ok(cmp.includes('Boost pressure: 1034 mbar'), cmp);
    assert.ok(cmp.includes('Ambient pressure: 1002 mbar'), cmp);
    assert.ok(cmp.includes('Difference: -32 mbar'), cmp);
    assert.strictEqual(engine.vars.Pdiff_v, -32);
    ok('the computed difference is -32');

    // the selection the user answered, with the choices the frames list
    const sel = shown.find((s) => s.kind === 'selection');
    assert.deepStrictEqual(
      sel.choices.map((c) => c.text),
      [
        'Check lines and plug connections',
        'Check boost pressure sensor',
        'End test module with feedback',
      ]
    );
    ok('the selection offers the frames three choices');

    // the measurement step, and the verdict a Yes leaves behind
    const val = shown.find((s) => s.kind === 'value');
    assert.ok(val.instruction.includes('Voltage measurement'), val.instruction);
    assert.ok(val.instruction.includes('A_LDF'), val.instruction);
    assert.ok(val.question.includes('Setpoint: 1.1-1.5 V'), val.question);
    assert.strictEqual(val.unit, 'V');
    assert.strictEqual(val.manual, true, 'no meter: the number is typed in');
    assert.strictEqual(engine.vars.MessWert_v, 1.3);
    assert.strictEqual(verdict, 'Ok');
    ok('a reached setpoint ends the module Ok');

    // the job went to the variant the fault read resolved, not to the group
    const jobs = shown.filter((s) => s.kind === 'job');
    assert.deepStrictEqual(
      jobs.map((j) => j.job),
      ['IDENT', 'STATUS_MESSWERTBLOCK_LESEN'],
      'the identification, then the one live read'
    );
    assert.strictEqual(jobs[1].sgbd, 'd63mm670');
    ok('the measurement job addresses the resolved variant');

    // the documents the module opened, one per right-hand tab
    assert.deepStrictEqual(
      engine.documents.map((d) => [d.name, d.info, d.slot]),
      [
        ['Ladedruckregelung_DDE', 'Schaltplan', 0],
        ['', 'Funktionsbeschreibung', 1],
      ]
    );
    ok('the module asks for its two documents');
  }

  {
    // answering No sets NotOk, and the causes-of-fault screen shows
    const { shown } = await runB1362({
      faults: 1,
      selections: [2, 3, 4],
      value: 0.2,
      reached: false,
    });
    const after = shown
      .filter((s) => s.step === 'Pruefung_Sensor_08_s' && s.kind === 'message')
      .map((s) => s.text);
    assert.ok(
      after[0].startsWith('Possible causes of fault'),
      'No takes the causes arm: ' + after[0]
    );
    ok('a missed setpoint takes the causes-of-fault arm');
  }

  {
    // a clean fault memory takes the "no fault code is stored" arm
    const { shown, verdict } = await runB1362({
      faults: 0,
      selections: [2, 3, 4],
      value: 1.3,
      reached: true,
    });
    const sel = shown.find((s) => s.kind === 'selection');
    assert.ok(
      sel.prior.startsWith('No fault code is stored'),
      'the clean-memory selection came up: ' + sel.prior
    );
    assert.deepStrictEqual(
      sel.choices.map((c) => c.text),
      ['Continue test module', 'End test module with feedback']
    );
    const msgs = shown.filter((s) => s.kind === 'message').map((s) => s.text);
    assert.ok(
      msgs.some((t) => t.startsWith('No fault found')),
      msgs.join(' | ')
    );
    assert.strictEqual(verdict, 'Ok');
    ok('a clean fault memory offers its own selection');
  }

  // ---- the library module, run for real ----
  {
    // no native stand-in: the library graph runs, sub-module variables return by name
    let ran = 0;
    // the selections that walk the module to its end
    const picks = [2, 3, 4];
    const engine = new AblEngine(B1362, {
      ui: {
        message: async () => ({ quit: true }),
        selection: async () => picks.shift() || 3,
        value: async () => ({ value: 1.3, reached: true }),
        hide: async () => {},
      },
      job: async (spec) =>
        spec.job === 'IDENT'
          ? { sets: [{ SAETZE: 0, VARIANTE: 'd63mm670', JOB_STATUS: 'OKAY' }] }
          : { sets: [{ SAETZE: 1 }, { STAT_LADEDRUCK_WERT: 1034 }] },
      module: async ({ identifier }) => {
        ran++;
        assert.strictEqual(identifier, 'ABL-GEN-GISTA_FSLISTE1');
        return FSLISTE1;
      },
      native: {
        // the fault-memory service the library calls
        faultList: async () => ({
          Anzahl_Fehlerspeicher_v: 2,
          gSgbd_v: 'd63mm670',
          gJobstat1_v: 'OKAY',
        }),
      },
    });
    await engine.run();
    assert.strictEqual(ran, 1, 'the library module was loaded and run');
    const sub = engine.trace.find((t) => t.kind === 'submodule');
    assert.strictEqual(sub.identifier, 'ABL-GEN-GISTA_FSLISTE1');
    assert.strictEqual(sub.title, 'Read fault memory list');
    assert.ok(
      engine.trace.some(
        (t) => t.kind === 'native' && t.service === 'faultList'
      ),
      'the library reached the fault-list service'
    );
    ok('the library module runs as a real sub-module');
  }

  // ---- what it refuses ----
  {
    // an unknown node kind halts, naming itself
    const graph = {
      entry: 'Start',
      steps: {
        Start: {
          entry: 1,
          nodes: [
            { type: 'startstep', id: 1, next: 2 },
            { type: 'teleport', id: 2, next: 3 },
            { type: 'end', id: 3 },
          ],
        },
      },
    };
    const eng = new AblEngine(graph, { ui: {} });
    await assert.rejects(
      () => eng.run(),
      (e) => {
        assert.ok(
          e instanceof AblHalt,
          'it halts rather than throwing anything'
        );
        assert.ok(/teleport/.test(e.message), e.message);
        assert.ok(/Start/.test(e.message), e.message);
        assert.strictEqual(e.where.kind, 'teleport');
        return true;
      }
    );
    ok('an unknown node kind halts, naming the kind and the step');
  }

  {
    // a step the recovery did not reach is named too
    const graph = {
      entry: 'Start',
      steps: {
        Start: {
          entry: 1,
          nodes: [{ type: 'goto_step', step: 'Missing_09_s', id: 1 }],
        },
      },
    };
    await assert.rejects(
      () => new AblEngine(graph, { ui: {} }).run(),
      (e) => {
        assert.ok(/Missing_09_s/.test(e.message), e.message);
        return e instanceof AblHalt;
      }
    );
    ok('a step the recovery did not carry halts by name');
  }

  {
    // a service with no handler halts by the service's name
    const graph = {
      entry: 'Start',
      steps: {
        Start: {
          entry: 1,
          nodes: [
            { type: 'dialog', dialog_ref: '51872651', id: 1, next: 2 },
            { type: 'end', id: 2 },
          ],
        },
      },
    };
    await assert.rejects(
      () => new AblEngine(graph, { ui: {}, native: {} }).run(),
      (e) => {
        assert.ok(/vehicleState/.test(e.message), e.message);
        return e instanceof AblHalt;
      }
    );
    ok('a service this build lacks halts by name');
  }

  // ---- vehicle_state step ----
  // Ids resolve through the shipped table; the user confirms unless the host can read the state.
  {
    const vs = (id, next) => ({
      type: 'vehicle_state',
      dialog_ref: '51872651',
      id,
      next,
      params: {
        Display: true,
        '/WurzelIn/Vehicle/VehicleParts[0]/VehiclePart': {
          expr: '__Part("49624331")',
        },
        '/WurzelIn/Vehicle/VehicleParts[0]/VehicleState': {
          expr: '__State("49631243")',
        },
        '/WurzelIn/Vehicle/VehicleParts[0]/VerificationMethod': '',
      },
    });
    const graph = {
      identifier: 'T',
      entry: 'S',
      steps: {
        S: {
          nodes: [
            { type: 'startstep', id: 1, next: 2 },
            vs(2, 3),
            { type: 'end', id: 3 },
          ],
        },
      },
    };
    const table = {
      parts: { 49624331: 'Ignition' },
      states: { 49631243: 'Switch on terminal R.' },
    };

    // asked of the technician, in the tool's own words
    const seen = [];
    const eng = new AblEngine(graph, {
      native: {},
      vehicleText: table,
      ui: { message: async (m) => (seen.push(m), { quit: true }) },
    });
    await eng.run();
    assert.strictEqual(
      seen.length,
      1,
      'the instruction was not put to the technician'
    );
    assert.ok(
      /Ignition/.test(seen[0].text) &&
        /Switch on terminal R\./.test(seen[0].text),
      seen[0].text
    );
    assert.strictEqual(
      seen[0].wait,
      true,
      'a state confirmation must wait for Continue'
    );
    const t = eng.trace.find((x) => x.kind === 'vehicle_state');
    assert.ok(
      t && t.verified === 'asked' && t.partId === '49624331',
      JSON.stringify(t)
    );
    ok("a vehicle_state step asks the technician in the tool's words");

    // a host that can read the state answers it and asks nothing
    const eng2 = new AblEngine(graph, {
      vehicleText: table,
      native: { vehicleState: async () => ({ confirmed: true }) },
      ui: { message: async () => assert.fail('asked despite a read') },
    });
    await eng2.run();
    assert.strictEqual(
      eng2.trace.find((x) => x.kind === 'vehicle_state').verified,
      'read'
    );
    ok('a host that reads the state confirms it without asking');

    // a host with neither halts by name
    await assert.rejects(
      () => new AblEngine(graph, { ui: {}, native: {} }).run(),
      (e) => e instanceof AblHalt && /vehicleState/.test(e.message)
    );
    ok('a host with no way to ask or read halts by name');
  }

  // ---- oscilloscope, input and feedback steps ----
  {
    const wrap = (nodes) => ({
      identifier: 'T',
      entry: 'S',
      steps: {
        S: { nodes: [{ type: 'startstep', id: 1, next: 2 }, ...nodes] },
      },
    });
    // oscilloscope: the real node's shape (ABL-DIT-B1214_NGTOENS, Satus_Geber_01_s)
    const osc = {
      type: 'oscilloscope',
      dialog_ref: '51884811',
      id: 2,
      next: 3,
      reads: ['ERROR', 'TimeStamp', 'CH1Values'],
      params: {
        DSCConfig: {
          adapter: 'BMW IMIB',
          device: 'DSO',
          measure: {
            function: 'Voltage',
            range: '500V',
            mode: 'Auto',
            coupling: 'DC',
          },
        },
        txtParam: {
          text_concat: [
            { text: '1', en: 'Oscilloscope measurement' },
            { text: '2', en: '' },
            { text: '3', en: 'Test probe 1 (+):' },
            ' ',
            { text: '4', en: 'F_OLN Signal, oil level sensor' },
            { text: '5', en: 'Test probe 1 (-):' },
            ' ',
            { text: '6', en: 'Ground (body)' },
            {
              text: '7',
              en: 'Run engine at idle speed.\nA square-wave signal must appear.',
            },
          ],
        },
      },
    };
    const q = {
      type: 'question',
      dialog_ref: '51878795',
      id: 3,
      next: 4,
      params: { txtParam: { text: '8', en: 'Was the setpoint reached?' } },
      reads: ['Result'],
    };
    const seen = [];
    const e1 = new AblEngine(wrap([osc, q, { type: 'end', id: 4 }]), {
      native: {},
      ui: {
        message: async (m) => (seen.push(m), { quit: true }),
        question: async (x) => (seen.push(x), 1),
      },
    });
    await e1.run();
    assert.strictEqual(
      seen.length,
      2,
      'the scope instruction and the question must both be asked'
    );
    assert.ok(
      /Test probe 1 \(\+\)/.test(seen[0].text) &&
        /oil level sensor/.test(seen[0].text),
      seen[0].text
    );
    assert.ok(
      /square-wave/.test(seen[0].text),
      'the expected signal is what the technician judges'
    );
    assert.ok(/DSO: Voltage, 500V, DC, Auto/.test(seen[0].text), seen[0].text);
    assert.strictEqual(seen[0].wait, true);
    const t1 = e1.trace.find((x) => x.kind === 'oscilloscope');
    assert.ok(
      t1 && t1.verified === 'asked' && t1.measure.range === '500V',
      JSON.stringify(t1)
    );
    assert.ok(
      seen[1].kind === 'question',
      'the flow goes on to its own setpoint question'
    );
    ok(
      'an oscilloscope step shows the probes and the expected trace, then the flow asks'
    );

    // input: "Enter the DOT number", and the flow converts the text itself
    const inp = {
      type: 'input',
      dialog_ref: '51888523',
      id: 2,
      next: 3,
      reads: ['Result'],
      params: {
        txtParam: {
          text: '9',
          en: 'Enter the DOT number.\n\n- Front right tyre',
        },
        Datentyp: 2,
        MaxTextLength: 10,
        Display: true,
      },
    };
    const e2 = new AblEngine(
      wrap([
        inp,
        { type: 'assign', id: 3, next: 4, lhs: 'TmpVar', rhs: 'out.Result' },
        {
          type: 'assign',
          id: 4,
          next: 5,
          lhs: 'a_v',
          rhs: '__convertToInt32(TmpVar)',
        },
        { type: 'end', id: 5 },
      ]),
      {
        native: {},
        ui: {
          input: async (i) => {
            assert.ok(/DOT number/.test(i.text));
            assert.strictEqual(i.max, 10);
            return { text: '0304' };
          },
        },
      }
    );
    await e2.run();
    assert.strictEqual(
      e2.vars.TmpVar,
      '0304',
      'Result must be the text as typed (a DOT number keeps its zero)'
    );
    assert.strictEqual(e2.vars.a_v, 304, 'the flow converts it itself');
    ok('a text entry hands back what was typed, and the flow converts it');

    // input honours MaxTextLength
    const e2b = new AblEngine(wrap([inp, { type: 'end', id: 3 }]), {
      native: {},
      ui: { input: async () => '123456789012345' },
    });
    await e2b.run();
    assert.strictEqual(
      e2b.trace.find((x) => x.kind === 'input').entered,
      '1234567890'
    );
    ok('a text entry is bounded by MaxTextLength');

    // feedback: the real node (ABL-MDT-AM1104_00071): one option, no button text, a diagnosis code
    const fb = {
      type: 'feedback',
      dialog_ref: '51937067403',
      method: 'Maximal_6_Diagnosekodes',
      id: 2,
      next: 3,
      reads: [],
      params: {
        Display: true,
        __Anfang: {
          text: '10',
          en: 'Fault pattern was not covered by test module.',
        },
        _1er_Button: { expr: '__Text()' },
        _1er_Diagnosekode: {
          text: '11',
          en: 'DIAGCODE: D1110_MX000000_99_901',
        },
      },
    };
    const asked = [];
    const e3 = new AblEngine(wrap([fb, { type: 'end', id: 3 }]), {
      native: {},
      ui: { selection: async (s) => (asked.push(s), 1) },
    });
    await e3.run();
    assert.strictEqual(asked.length, 1);
    assert.ok(/not covered/.test(asked[0].prior), asked[0].prior);
    assert.ok(
      /DIAGCODE: D1110/.test(asked[0].choices[0].text),
      'a button with no text shows its code'
    );
    assert.deepStrictEqual(e3.feedbacks, [
      { step: 'S', code: 'DIAGCODE: D1110_MX000000_99_901' },
    ]);
    assert.strictEqual(
      e3.trace.find((x) => x.kind === 'feedback').chosen.code,
      'DIAGCODE: D1110_MX000000_99_901'
    );
    ok('a feedback dialog journals the chosen diagnosis code');

    // a host that can show none of them halts by name
    await assert.rejects(
      () =>
        new AblEngine(wrap([osc, { type: 'end', id: 3 }]), {
          ui: {},
          native: {},
        }).run(),
      (e) => e instanceof AblHalt && /oscilloscope/.test(e.message)
    );
    await assert.rejects(
      () =>
        new AblEngine(wrap([inp, { type: 'end', id: 3 }]), {
          ui: {},
          native: {},
        }).run(),
      (e) => e instanceof AblHalt && /text entry/.test(e.message)
    );
    ok('a host with no way to ask halts by name');
  }

  // ---- failed jobs and activations ----
  {
    const job = (id, name, next) => ({
      type: 'ecu_job',
      id,
      next,
      job: name,
      args: {},
      group_path: ['Group', 'D_0080'],
      results: ['JOB_STATUS'],
    });
    const graph = {
      identifier: 'T',
      entry: 'S',
      steps: {
        S: {
          nodes: [
            { type: 'startstep', id: 1, next: 2 },
            job(2, 'STEUERN_SELBSTTEST', 3),
            { type: 'end', id: 3 },
          ],
        },
      },
    };
    // an activation that failed: the reason is shown, the module goes on
    const seen = [];
    const e1 = new AblEngine(graph, {
      native: {},
      job: async () => ({
        error: 'kombi46r: no module answered on the wire',
        notify: true,
        sgbd: 'kombi46r',
      }),
      ui: { message: async (m) => (seen.push(m), { quit: true }) },
    });
    const v1 = await e1.run();
    assert.strictEqual(seen.length, 1, 'the failed activation was not shown');
    assert.ok(
      /STEUERN_SELBSTTEST could not be executed on kombi46r/.test(seen[0].text),
      seen[0].text
    );
    assert.ok(/no module answered/.test(seen[0].text));
    const t1 = e1.trace.find((x) => x.kind === 'job');
    assert.ok(
      t1 && /no module answered/.test(t1.error) && t1.answered === false,
      JSON.stringify(t1)
    );
    assert.ok(typeof v1 === 'string', 'the module must still end');
    ok('a failed activation is shown to the technician with the reason');

    // a failed READ is the flow's own no-communication path: recorded, not shown
    const e2 = new AblEngine(graph, {
      native: {},
      job: async () => ({ error: 'IFH-0009', sgbd: 'kombi46r' }),
      ui: {
        message: async () => assert.fail('a read failure must not interrupt'),
      },
    });
    await e2.run();
    assert.ok(/IFH-0009/.test(e2.trace.find((x) => x.kind === 'job').error));
    ok('a failed read is recorded and the flow takes its own path');

    // an activation the technician declined at the confirm
    const e3 = new AblEngine(graph, {
      native: {},
      job: async () => ({ refused: true, sgbd: 'kombi46r' }),
      ui: {
        message: async () => assert.fail('a decline is not an error to show'),
      },
    });
    await e3.run();
    const t3 = e3.trace.find((x) => x.kind === 'job');
    assert.ok(t3.refused && t3.error === 'declined', JSON.stringify(t3));
    ok('a declined activation is recorded as such');
  }

  // ---- a job that never settles times out ----
  {
    const graph = {
      identifier: 'T',
      entry: 'S',
      steps: {
        S: {
          nodes: [
            { type: 'startstep', id: 1, next: 2 },
            {
              type: 'ecu_job',
              id: 2,
              job: 'IDENT',
              args: {},
              group_path: ['Group', 'D_0000'],
              results: ['JOB_STATUS'],
              next: 3,
            },
            { type: 'end', id: 3 },
          ],
        },
      },
    };
    const eng = new AblEngine(graph, {
      ui: {},
      native: {},
      jobTimeoutMs: 300,
      job: () => new Promise(() => {}), // never settles
    });
    const t0 = Date.now();
    const v = await Promise.race([
      eng.run(),
      new Promise((r) => setTimeout(() => r('__stuck__'), 5000)),
    ]);
    assert.notStrictEqual(
      v,
      '__stuck__',
      'a never-settling job hangs the module'
    );
    assert.ok(Date.now() - t0 < 4000, 'the timeout fired far too late');
    const job = eng.trace.find((t) => t.kind === 'job');
    assert.ok(job && job.timedOut, 'the trace does not record the timeout');
    ok('a job that never settles times out and the module goes on');
  }

  // ---- plan row state of a finished run ----
  {
    const PLAN = require(
      path.join(ROOT, 'app', 'renderer', 'screens', 'ista', 'plan.js')
    );
    const want = {
      Ok: 'performed',
      Verified: 'performed',
      Repaired: 'performed',
      NotOk: 'suspected',
      Unknown: 'minimized',
      None: 'minimized',
    };
    for (const [result, state] of Object.entries(want))
      assert.strictEqual(PLAN.istaPlanStateFor(result), state, result);
    ok('every result maps to its plan state');

    // every engine result is mapped
    for (const r of E.ABL_RESULTS)
      assert.ok(want[r], `ABL_RESULTS has ${r} but the plan does not map it`);
    ok('the plan maps every result the engine can return');

    // closed window or unrunnable step: canceled
    assert.strictEqual(PLAN.istaPlanStateFor('canceled'), 'canceled');
    assert.strictEqual(PLAN.istaPlanStateFor(''), 'canceled');
    ok('an abandoned run is canceled, not performed');

    // and each of those states must be one the State column can draw
    const css = fs.readFileSync(
      path.join(ROOT, 'app', 'renderer', 'css', 'ista-real.css'),
      'utf8'
    );
    for (const state of new Set(Object.values(want)))
      assert.ok(
        css.includes(`.irplan-st-${state}`),
        `no colour for state ${state}`
      );
    ok('every plan state has its legend colour');
  }

  // ---- a switch on a string, and a word against a number ----
  {
    // a string switch matches its quoted labels as strings
    const said = [];
    const graph = (value) => ({
      entry: 'Start',
      steps: {
        Start: {
          entry: 1,
          nodes: [
            { type: 'startstep', id: 1, next: 2 },
            {
              type: 'assign',
              id: 2,
              lhs: 'f_SELEKT_ORT_NR_HEX',
              rhs: `"${value}"`,
              next: 3,
            },
            {
              type: 'switch',
              id: 3,
              expr: 'f_SELEKT_ORT_NR_HEX',
              cases: { '"4550"': 4, '"30D8F"': 5, default: 6 },
            },
            {
              type: 'message',
              id: 4,
              params: {
                txtParam: { en: 'arm 4550' },
                Quittierung: true,
                TIMEOUT: 0,
              },
              next: 7,
            },
            {
              type: 'message',
              id: 5,
              params: {
                txtParam: { en: 'arm 30D8F' },
                Quittierung: true,
                TIMEOUT: 0,
              },
              next: 7,
            },
            {
              type: 'message',
              id: 6,
              params: {
                txtParam: { en: 'default' },
                Quittierung: true,
                TIMEOUT: 0,
              },
              next: 7,
            },
            { type: 'end', id: 7 },
          ],
        },
      },
    });
    const ui = {
      message: async (m) => {
        said.push(m.text);
        return { quit: true };
      },
      hide: async () => {},
    };
    for (const [value, arm] of [
      ['4550', 'arm 4550'],
      ['30D8F', 'arm 30D8F'],
      ['3F00', 'default'],
    ]) {
      said.length = 0;
      await new AblEngine(graph(value), { ui }).run();
      assert.deepStrictEqual(said, [arm], `switch on "${value}"`);
    }
    ok('a switch on a string reaches its quoted arm');

    // a numeric switch and the result register still match bare labels
    const num = {
      entry: 'Start',
      steps: {
        Start: {
          entry: 1,
          nodes: [
            { type: 'startstep', id: 1, next: 2 },
            { type: 'assign', id: 2, lhs: 'SELEKT', rhs: '2', next: 3 },
            {
              type: 'switch',
              id: 3,
              expr: 'SELEKT',
              cases: { 1: 4, 2: 5, default: 6 },
            },
            {
              type: 'message',
              id: 4,
              params: {
                txtParam: { en: 'one' },
                Quittierung: true,
                TIMEOUT: 0,
              },
              next: 7,
            },
            {
              type: 'message',
              id: 5,
              params: {
                txtParam: { en: 'two' },
                Quittierung: true,
                TIMEOUT: 0,
              },
              next: 7,
            },
            {
              type: 'message',
              id: 6,
              params: {
                txtParam: { en: 'default' },
                Quittierung: true,
                TIMEOUT: 0,
              },
              next: 7,
            },
            { type: 'end', id: 7 },
          ],
        },
      },
    };
    said.length = 0;
    await new AblEngine(num, { ui }).run();
    assert.deepStrictEqual(said, ['two']);
    ok('a numeric switch still matches its bare label');

    // a string with no number in it equals no number
    const ctx = {
      vars: { st: 'OKAY', n: 0, hex: '3F00' },
      out: {},
      answer: null,
    };
    assert.strictEqual(ablEval('st == 0', ctx), false);
    assert.strictEqual(ablEval('st != 0', ctx), true);
    assert.strictEqual(ablEval('st == "OKAY"', ctx), true);
    assert.strictEqual(ablEval('n == 0', ctx), true);
    assert.strictEqual(
      ablEval('unset == 0', ctx),
      true,
      'an unset register is still 0'
    );
    assert.strictEqual(ablEval('hex == "3F00"', ctx), true);
    assert.strictEqual(ablEval('hex == "3F01"', ctx), false);
    ok('a status word is not equal to zero');
  }
}

main().then(
  () => console.log(`test_abl_engine: ${passed} checks passed`),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
