#!/usr/bin/env node
// Checks the flashing screens' write flows ask first, stop on bad files, and follow up only after a good write.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passed = 0;
const ok = (m) => {
  passed++;
  console.log(`  ok    ${m}`);
};
const screen = (name) =>
  fs.readFileSync(
    path.join(__dirname, '../../app/renderer/screens/flashing', name),
    'utf8'
  );

/** A scope with stubbed screen globals; `calls` records what ran. */
function scope(extra = {}) {
  const calls = [];
  const rec =
    (name, ret) =>
    async (...a) => {
      calls.push([name, ...a]);
      return typeof ret === 'function' ? ret(...a) : ret;
    };
  const ctx = {
    console,
    calls,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Uint8Array,
    MS45_CAL_LENGTH: 0x1d000,
    MS45_CAL_START: 0x40000,
    MS45_FULL_FLASH_LENGTH: 0x100000,
    FB_FLASH_CANCELLED: 'Cancelled: nothing was written',
    fbState: {
      running: false,
      dme: {
        identified: true,
        flash: new Uint8Array(0x1d000),
        mpc: new Uint8Array(0x70000),
        flashName: 'tune.bin',
        fullBin: false,
        carMapLayout: null,
        carMapCount: null,
        ident: {
          vin: 'WBATEST',
          hwRef: '0044570',
          progRef: 'OTHER',
          diagProtocol: 'KWP2000*',
        },
        bootLoader: null,
        fastFlasher: null,
      },
    },
    statuses: [],
    fbSetStatus: (t) => ctx.statuses.push(t),
    fbSetStatusInPlace: () => {},
    fbFlashingBar: () => {},
    fbProgress: () => {},
    fbLog: () => {},
    fbDescribeError: (e) => (e && e.message) || String(e),
    flashLog: {
      note: () => {},
      attach: () => {},
      trace: () => {},
      outcome: (r) => ctx.calls.push(['outcome', r]),
    },
    fbSessionStart: rec('session-start'),
    fbSessionStop: rec('session-stop'),
    fbConfirm: rec('confirm', true),
    fbMessage: rec('message'),
    fbDmeIdentify: rec('identify'),
    fbFaultsClearAfterFlash: rec('clear-faults'),
    fbFlashRun: rec('flash-run', { ok: true, status: 'Flash successful' }),
    fbDmeIsMs451: () => true,
    fbDmeIsMs45: () => true,
    ewsDelete: {
      SUPPORTED_PROGRAM_VERSION: '0044570LO02S',
      PROGRAM_STATE_OFFSET: 0xdb1c7,
      PROGRAM_MASK_OFFSET: 0xdb1d3,
      programBytesAreDeleted: () => false,
      calibrationHasStockImmobilizer: () => false,
    },
    mapSwitch: { readDataVersion: () => 'V1' },
    ms45ReadCarBytes: rec('read-car', null),
    ms45Checksums: {
      parameterProblem: () => ctx.badCal || null,
      programProblem: () => null,
      correctParameterChecksums: (c) => c,
      signParameters: (c) => c,
      correctProgramChecksums: (f) => f,
      signProgram: (f) => f,
    },
    badCal: null,
    ...extra,
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  return ctx;
}

(async () => {
  // ---- 1. Flash Tune's after-steps ----
  console.log('\nFlash Tune');
  {
    const c = scope();
    vm.runInContext(screen('dme-flash.js'), c);
    await vm.runInContext('fbDmeFlashTune()', c);
    const names = c.calls.map((x) => x[0]);
    assert.deepStrictEqual(
      names.filter((n) => /identify|clear-faults|session/.test(n)),
      ['session-start', 'identify', 'clear-faults', 'session-stop'],
      'a write that went through: identified again, faults cleared, session closed'
    );
    ok('a finished write is followed by the re-identify and the fault clear');
  }
  for (const layout of ['blocks', 'chunks']) {
    // map switch warning declined
    const c = scope();
    c.fbState.dme.carMapLayout = layout;
    c.fbState.dme.carMapCount = 3;
    c.fbConfirm = async (...a) => {
      c.calls.push(['confirm', ...a]);
      return false;
    };
    vm.runInContext(screen('dme-flash.js'), c);
    await vm.runInContext('fbDmeFlashTune()', c);
    const names = c.calls.map((x) => x[0]);
    assert.ok(!names.includes('flash-run'), 'nothing was sent');
    assert.ok(
      !names.includes('identify') && !names.includes('clear-faults'),
      'a declined write is not followed by an identify or a fault clear'
    );
    assert.ok(names.includes('session-stop'), 'the session is closed');
    assert.deepStrictEqual(c.statuses, ['Cancelled: nothing was written']);
    assert.deepStrictEqual(
      c.calls.filter((x) => x[0] === 'outcome'),
      [['outcome', 'cancelled']],
      'and History is told it was cancelled, not left to read the words'
    );
    ok(
      `a write declined at the map switch warning (${layout}): no identify, no fault clear, the words of a cancelled write`
    );
  }
  {
    // the flash throws
    const c = scope();
    c.fbFlashRun = async () => {
      c.calls.push(['flash-run']);
      throw new Error('the cable went away');
    };
    vm.runInContext(screen('dme-flash.js'), c);
    await assert.rejects(
      vm.runInContext('fbDmeFlashTune()', c),
      /the cable went away/
    );
    assert.deepStrictEqual(
      c.calls.filter((x) => x[0] === 'outcome'),
      [['outcome', 'failed']],
      'a flash that threw is recorded as failed'
    );
    const names = c.calls.map((x) => x[0]);
    assert.ok(
      !names.includes('identify') && !names.includes('clear-faults'),
      'a write that threw is not followed by an identify or a fault clear'
    );
    assert.ok(names.includes('session-stop'));
    ok('a write that threw: no identify, no fault clear, the session closed');
  }
  {
    // the identify after a good write throws
    const c = scope();
    c.fbDmeIdentify = async () => {
      c.calls.push(['identify']);
      throw new Error('identify slipped');
    };
    vm.runInContext(screen('dme-flash.js'), c);
    await assert.rejects(
      vm.runInContext('fbDmeFlashTune()', c),
      /identify slipped/
    );
    assert.ok(c.calls.map((x) => x[0]).includes('session-stop'));
    ok('a slip in the steps after the write still closes the session');
  }

  // ---- 2. not a calibration ----
  console.log('\nthe calibration check');
  {
    const c = scope();
    c.badCal = 'its header does not name one checksum segment';
    vm.runInContext(screen('dme-flash.js'), c);
    await assert.rejects(
      vm.runInContext('fbDmeFlashTune()', c),
      /tune\.bin is not a calibration the DME would accept.*Nothing was sent/
    );
    assert.ok(!c.calls.map((x) => x[0]).includes('flash-run'));
    assert.throws(
      () =>
        vm.runInContext(
          'fbDmeChipImage(new Uint8Array(0x100000), new Uint8Array(0x70000), true)',
          c
        ),
      /not a program the DME would accept/
    );
    ok(
      'a file that is not a calibration stops at the prepare, for the tune and for a program pair that carries one'
    );
  }
  {
    // the one-click's plain read skips security access
    const c = scope();
    c.fbState.dme.ident.progRef = '0044570LO02S';
    vm.runInContext(screen('dme-flash.js'), c);
    await vm.runInContext('fbDmePrepareTuneCal({ plainRead: true })', c);
    await vm.runInContext('fbDmePrepareTuneCal()', c);
    const reads = c.calls.filter((x) => x[0] === 'read-car');
    assert.strictEqual(reads[0][4], 'BMW-FAST');
    assert.strictEqual(reads[1][4], 'KWP2000*');
    ok(
      'plainRead reads as the protocol that never unlocks; the stock path as the DME reported'
    );
  }

  // ---- 3. one-click order ----
  console.log('\none-click');
  {
    const fired = [];
    const c = scope({
      fbFastFlasherWanted: () => true,
      webBus: { port: { setSignals: async () => {} } },
      fastFlasherBlob: {},
      triggerWire: { triggerBodyFromBlob: () => new Uint8Array(8) },
      oneClick: {
        grantAndFire: async () => {
          fired.push('fire');
        },
      },
      ms45LiveTuneSender: () => async () => null,
      fbDmeProgramTuneNote: () => '',
      fbDmeProgramLead: () => '',
      fbDmeProgramHasNoTune: () => false,
      fastFlashWire: {},
    });
    let spec = null;
    c.fbDmeFastFlash = async (s) => {
      spec = s;
    };
    let prepOpts = null;
    c.fbDmePrepareTuneCal = async (o) => {
      prepOpts = o;
      throw new Error('not a calibration');
    };
    let program = null;
    c.fbDmeFastFlashProgram = async (o) => {
      program = o;
    };
    vm.runInContext(screen('dme-flash.js'), c);
    c.fbDmePrepareTuneCal = async (o) => {
      prepOpts = o;
      throw new Error('not a calibration');
    };
    vm.runInContext(screen('dme-oneclick.js'), c);
    await vm.runInContext('fbDmeOneClickFlashTune()', c);
    assert.ok(spec && spec.confirmed === true && spec.what === 'calibration');
    await assert.rejects(spec.prepare(), /not a calibration/);
    // other realm: compare the field
    assert.strictEqual(prepOpts && prepOpts.plainRead, true);
    assert.deepStrictEqual(
      fired,
      [],
      'the DME was not fired into the flasher before the tune was prepared'
    );
    ok(
      'Flash Tune: the tune is prepared, by a plain read, before the entry -- a bad file never fires the DME'
    );

    // a car with the map switch: the fast tune writes ask what Flash Tune asks
    for (const layout of ['blocks', 'chunks']) {
      c.fbState.dme.carMapLayout = layout;
      c.fbState.dme.carMapCount = 2;
      const asked = [];
      const confirmWas = c.fbConfirm;
      c.fbConfirm = async (text) => {
        asked.push(text);
        return false;
      };
      spec = null;
      await vm.runInContext('fbDmeOneClickFlashTune()', c);
      assert.ok(
        asked.length === 1 && /changes maps 2 and up/.test(asked[0]),
        'one-click Flash Tune asks about the other maps first'
      );
      assert.strictEqual(spec, null, 'a no starts nothing');
      c.fbConfirm = confirmWas;

      const f = scope({ fastFlashWire: {}, fastFlasher: {} });
      f.fbState.dme.carMapLayout = layout;
      f.fbState.dme.carMapCount = 2;
      vm.runInContext(screen('dme-flash.js'), f);
      vm.runInContext(screen('dme-fast.js'), f);
      const started = [];
      f.fbDmeFastFlasherAvailable = async () => true;
      f.fbDmeFastFlash = async (x) => {
        started.push(x);
      };
      const askedFast = [];
      let answer = false;
      f.fbConfirm = async (text) => {
        askedFast.push(text);
        return answer;
      };
      await vm.runInContext('fbDmeFastFlashTune()', f);
      assert.ok(
        askedFast.length === 1 && /changes maps 2 and up/.test(askedFast[0]),
        'Fast Flash Tune asks about the other maps first'
      );
      assert.strictEqual(started.length, 0, 'a no starts nothing');
      answer = true;
      await vm.runInContext('fbDmeFastFlashTune()', f);
      assert.strictEqual(started.length, 1, 'a yes goes on');
    }
    c.fbState.dme.carMapLayout = null;
    c.fbState.dme.carMapCount = 0;
    ok(
      'the fast tune writes ask about maps 2 and up on a car with the map switch'
    );

    await vm.runInContext('fbDmeOneClickFlashProgram()', c);
    assert.ok(program && program.confirmed === true);
    assert.strictEqual(typeof program.enter, 'function');
    assert.deepStrictEqual(
      fired,
      [],
      'Flash Program does not enter the flasher itself'
    );
    ok(
      'Flash Program: asked first, and the entry handed to the flash to run once the images are built'
    );
  }

  // ---- 4. every write asks first ----
  console.log('\nfast-flasher session');
  {
    const c = scope({
      fastFlashWire: {},
      fastFlasher: { describe: () => 'Fast flasher present' },
    });
    c.fbConfirm = async (...a) => {
      c.calls.push(['confirm', ...a]);
      return false;
    };
    vm.runInContext(screen('dme-fast.js'), c);
    // a one-click started the body
    c.fbState.dme.bootLoader = { version: 28, flags: 0x12, triggered: true };
    const run = (what, confirmed) =>
      vm.runInContext(
        `fbDmeFastFlash({ title: 'T', operation: 'o', what: ${JSON.stringify(what)}, confirm: 'Sure?', confirmed: ${confirmed}, note: '', push: async () => ({}) })`,
        c
      );
    for (const what of ['aif', 'boot loader', 'calibration', 'program']) {
      c.calls.length = 0;
      await run(what, false);
      assert.deepStrictEqual(
        c.calls.map((x) => x[0]),
        ['confirm'],
        `${what}: asked, and nothing started on a no`
      );
    }
    ok(
      'every write asks on a one-click-started body: the log, the boot sector, the tune, the program'
    );
    c.calls.length = 0;
    c.fbSessionStart = async () => {
      c.calls.push(['session-start']);
      throw new Error('stop here');
    };
    await assert.rejects(run('read', false), /stop here/);
    assert.deepStrictEqual(
      c.calls.map((x) => x[0]),
      ['session-start'],
      'a read on a one-click-started body goes without a second question'
    );
    c.fbState.dme.bootLoader = { version: 15, flags: 0x12 };
    c.calls.length = 0;
    c.fbSessionStart = async () => {
      c.calls.push(['session-start']);
    };
    await run('read', false);
    assert.deepStrictEqual(
      c.calls.map((x) => x[0]),
      ['confirm'],
      'a read reached by a reset (a ring) still asks'
    );
    ok('a read is only unasked when a one-click just started the body');

    // no bootloader record
    c.fbState.dme.bootLoader = null;
    assert.strictEqual(
      vm.runInContext('fbDmeFlasherNote()', c),
      'Fast flasher present'
    );
    c.fbState.dme.bootLoader = { version: 15 };
    assert.strictEqual(vm.runInContext('fbDmeFlasherNote()', c), 'BL15');
    ok('the session note does not need a bootloader record');
  }

  // ---- 5. fault page live scan ----
  console.log('\nfault page');
  {
    let ensured = 0;
    let confirmUp = null;
    global.fbEls = {};
    global.fbState = {
      module: 'dme',
      running: false,
      page: 'faults',
      tcu: {},
    };
    global.Settings = { get: (k, d) => d, set: () => {} };
    global.esc = (s) => String(s);
    global.webBus = { connected: false };
    global.fbOnSharedCar = () => false;
    global.fbEnsureCable = async () => {
      ensured++;
      return false;
    };
    global.fbConfirm = () =>
      new Promise((resolve) => {
        confirmUp = resolve;
      });
    global.fbSetStatus = () => {};
    const F = require('../../app/renderer/screens/flashing/faults-page.js');
    await F.fbFaultsRead(true);
    assert.strictEqual(
      ensured,
      0,
      'a scan read with the cable out does not ask for the cable'
    );
    await F.fbFaultsRead(false);
    assert.strictEqual(ensured, 1, 'a click still does');
    ok(
      'live scan with the cable out: rests, no port request from a timer; a click still asks'
    );

    F.fbFaults.scan = true;
    F.fbFaultsSchedule();
    assert.ok(F.fbFaults.timer, 'the scan is scheduled');
    const clearing = F.fbFaultsClear();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(confirmUp, 'the question is up');
    assert.strictEqual(
      F.fbFaults.timer,
      null,
      'no scan read can start while the question is up'
    );
    confirmUp(false);
    await clearing;
    assert.ok(F.fbFaults.timer, 'declined: the scan goes on');
    clearTimeout(F.fbFaults.timer);
    F.fbFaults.scan = false;
    ok(
      'Clear Faults: the live scan rests while the question is up and resumes after'
    );
  }

  // ---- identify another DME ----
  console.log('\nidentify');
  {
    const c = scope();
    vm.runInContext(screen('dme.js'), c);
    const d = c.fbState.dme;
    d.ews = true;
    d.protect = null;
    const before = { vin: 'WBATEST', hwRef: '0044570' };
    vm.runInContext('fbDmeDropFilesOfAnotherDme', c)(before, {
      vin: 'WBATEST',
      hwRef: '0044570',
    });
    assert.ok(d.flash && d.mpc && d.ews, 'the same DME keeps its files');
    vm.runInContext('fbDmeDropFilesOfAnotherDme', c)(before, {
      vin: '',
      hwRef: '0044570',
    });
    assert.ok(d.flash && d.ews, 'an unread VIN is not another DME');
    vm.runInContext('fbDmeDropFilesOfAnotherDme', c)(before, {
      vin: 'WBAOTHER',
      hwRef: '0044570',
    });
    assert.strictEqual(d.flash, null);
    assert.strictEqual(d.mpc, null);
    assert.strictEqual(d.ews, false);
    assert.strictEqual(d.protect, undefined);
    ok('files and options loaded for one DME are not kept for another');
  }

  // ---- a DME answering from a flasher ----
  {
    // the boot sector tail a flasher READ returns: hardware number, then the log
    const HW_AT = 0x1f9f4;
    const tailOf = (hw, vin) => {
      const t = new Uint8Array(0x20000 - HW_AT).fill(0xff);
      for (let i = 0; i < hw.length; i++) t[i] = hw.charCodeAt(i);
      const slot = 0x1fb34 - HW_AT;
      t[slot] = 0x01;
      for (let i = 0; i < 7; i++) t[slot + 1 + i] = vin.charCodeAt(10 + i);
      for (let i = 0; i < 10; i++) t[slot + 0x33 + i] = vin.charCodeAt(i);
      return t;
    };
    const run = async ({ stamp, tail, before, readFails }) => {
      const reads = [];
      const c = scope({
        webBus: {},
        webClaimBus: async () => ({ release() {} }),
        fastFlasher: {
          VERSION: 30,
          parseDetection: () => ({ version: 30, flags: 0, ready: true }),
        },
        fastFlashWire: {
          webLink: () => ({
            resume: async () => stamp,
            leave: async () => {},
          }),
          Client: class {
            async read(off, len) {
              reads.push([off, len]);
              if (readFails) throw new Error('no reply');
              return tail;
            }
          },
        },
        bl: { MAGIC: 'MS45BL', HW_AT, isLateInstaller: () => false },
        fbDmeSetFastLive: () => {},
        fbSetEcuBox: (t) => (c.ecuBox = t),
        fbRefreshAll: () => {},
        fbLocalhost: () => false,
      });
      vm.runInContext(`${screen('aif-editor.js')}\n;${screen('dme.js')}`, c);
      const d = c.fbState.dme;
      Object.assign(d, vm.runInContext('fbDmeFreshState()', c), {
        flash: new Uint8Array(4),
        mpc: new Uint8Array(4),
        ews: true,
        carMapSwitch: 'current',
      });
      Object.assign(d.ident, before);
      const answered = await vm.runInContext(
        'fbDmeIdentifyThroughFlasher()',
        c
      );
      return { c, d, answered, reads };
    };
    const stampOf = (magic) =>
      Uint8Array.from([...Buffer.from(magic), 15, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const car = { vin: 'WBAEV31010KL12345', hwRef: '0044570', progRef: 'P1' };

    let r = await run({
      stamp: stampOf('MS45BL'),
      tail: tailOf('0044570', 'WBAEV31010KL12345'),
      before: car,
    });
    assert.strictEqual(
      r.answered,
      true,
      'the bootloader is taken as a flasher'
    );
    assert.ok(r.d.identified && r.d.ident.inFlasher);
    assert.strictEqual(r.d.bootLoader.version, 15);
    assert.ok(r.d.fastFlasher.ready && r.d.fastFlasher.bootLoader === 15);
    assert.deepStrictEqual(r.reads, [[HW_AT, 0x20000 - HW_AT]]);
    assert.ok(r.d.flash && r.d.ews, 'the same DME keeps its files');
    assert.strictEqual(r.d.ident.progRef, 'P1');
    ok('a DME in its installed bootloader is identified, files kept to resume');

    r = await run({
      stamp: stampOf('MS45QF'),
      tail: tailOf('0044560', 'WBAOTHER01KL99999'),
      before: car,
    });
    assert.strictEqual(r.d.ident.hwRef, '0044560');
    assert.strictEqual(r.d.ident.type, 'MS45.0');
    assert.strictEqual(r.d.ident.vin, 'WBAOTHER01KL99999');
    assert.strictEqual(r.d.ident.progRef, '');
    assert.strictEqual(r.d.flash, null, "the other DME's files are unloaded");
    assert.strictEqual(r.d.ews, false);
    assert.strictEqual(r.d.carMapSwitch, null);

    r = await run({
      stamp: stampOf('MS45QF'),
      tail: tailOf('0044570', 'WBAEV31010KL12345'),
      before: {},
    });
    assert.strictEqual(r.d.ident.hwRef, '0044570');
    assert.strictEqual(r.d.ident.type, 'MS45.1');
    assert.ok(r.d.flash, 'nothing identified before: the files stay');

    r = await run({ stamp: stampOf('MS45QF'), readFails: true, before: car });
    assert.strictEqual(r.d.ident.hwRef, '', 'no hardware number is made up');
    assert.strictEqual(r.d.ident.vin, '');
    assert.strictEqual(r.d.flash, null, 'an unconfirmed DME keeps no files');
    assert.ok(r.d.identified && r.d.ident.inFlasher, 'still reachable');
    ok(
      "a DME found in a flasher is named from its own boot sector; another DME's identity and files are not kept"
    );

    const c = scope({ fbDevUi: () => false, fbMs43Held: () => false });
    vm.runInContext(screen('fast-page.js'), c);
    c.fbState.module = 'dme';
    c.fbDmeIsMs45 = () => false;
    c.fbState.dme.ident = { hwRef: '', inFlasher: true };
    assert.strictEqual(vm.runInContext('fbFastAvailable()', c), true);
    c.fbState.dme.ident = { hwRef: '1234567' };
    assert.strictEqual(vm.runInContext('fbFastAvailable()', c), false);
    ok('the fast flasher page stays open for a DME in its flasher');
  }

  // ---- 6. transmission page ----
  console.log('\ntransmission');
  {
    const core = (name) =>
      fs.readFileSync(
        path.join(__dirname, '../../app/renderer/core/flash', name),
        'utf8'
      );
    const gs = vm.createContext({ console, setTimeout, Uint8Array });
    vm.runInContext(
      `${core('gs20.js')}\n;${core('gs20-program.js')}\n;globalThis.O = { gs20Checksum, gs20ProgramRelease, gs20ProgramChecksum, gs20ProgramHasReadPatch, gs20NoUpshift };`,
      gs
    );
    const tcuScope = (extra = {}) => {
      const calls = [];
      const el = () => ({ classList: { add() {}, remove() {} } });
      const c = vm.createContext({
        console,
        calls,
        setTimeout: (f) => setImmediate(f),
        Uint8Array,
        ...gs.O,
        GS20_CAL_ADDRESS: 0x90000,
        FB_AIF_SLOTS: 14,
        fbEls: new Proxy({}, { get: (t, k) => t[k] || (t[k] = el()) }),
        fbState: { running: false },
        fbDevUi: () => false,
        testerOn: () => false,
        fbSetStatus: () => {},
        fbLog: () => {},
        fbSetEcuBox: () => {},
        fbProgress: () => {},
        fbFlashingBar: () => {},
        fbSetStatusInPlace: () => {},
        fbSetStage: () => {},
        fbOptionsRefreshSummary: () => {},
        fbRefreshAll: () => {},
        fbDescribeError: (e) => e.message,
        fbConfirm: async () => (calls.push('confirm'), true),
        fbConfirmAck: async () => (calls.push('ack'), false),
        fbMessage: async () => calls.push('message'),
        fbFlashRun: async () => (
          calls.push('flash'),
          extra.res || { ok: true }
        ),
        fbSessionStart: async () => {},
        fbSessionStop: async () => {},
        fbFaultsClearAfterFlash: async () => {},
        flashLog: { note() {}, attach() {} },
        webDropSession: () => {},
        ...extra,
      });
      vm.runInContext(
        `${screen('tcu.js').replace(/if \(typeof module[\s\S]*$/, '')}\n;globalThis.T = { fbTcuFreshState, fbTcuWriteProgram, fbTcuWriteCal, fbTcuIdentify, fbTcuRefresh };`,
        c
      );
      return c;
    };
    // an image whose tail names its release
    const image = (length, text) => {
      const b = new Uint8Array(length);
      const at = length - (length === 0x10000 ? 0x14 : 0x80);
      for (let i = 0; i < text.length; i++) b[at + i] = text.charCodeAt(i);
      return b;
    };
    const cal = (release) => image(0x10000, `G2210_00${release}C0ER10`);
    const program = (release) => image(0x40000, `G2210_00${release}C0`);

    let c = tcuScope();
    c.fbState.tcu = {
      ...c.T.fbTcuFreshState(),
      sgbd: 'gs20',
      identSw: '90',
      cal: cal('57'),
      program: program('90'),
    };
    await c.T.fbTcuWriteProgram();
    assert.ok(
      !c.calls.includes('flash') && !c.calls.includes('confirm'),
      'a calibration of another release does not follow the program'
    );
    c.calls.length = 0;
    c.fbState.tcu.cal = cal('90');
    await c.T.fbTcuWriteProgram();
    assert.deepStrictEqual(c.calls.slice(0, 2), ['confirm', 'flash']);
    ok('Write Program: refuses a following calibration of another release');

    c = tcuScope({
      res: { ok: false, programWritten: true, calibrationEraseStarted: true },
    });
    c.fbState.tcu = {
      ...c.T.fbTcuFreshState(),
      sgbd: 'gs20',
      identSw: '57',
      cal: cal('90'),
      program: program('90'),
    };
    await c.T.fbTcuWriteProgram();
    assert.strictEqual(c.fbState.tcu.identSw, '90');
    c.calls.length = 0;
    c.fbState.tcu.cal = cal('57');
    await c.T.fbTcuWriteCal();
    assert.deepStrictEqual(c.calls, ['ack'], 'the old release now warns');
    ok('program on, calibration failed: later checks use the new release');

    c = tcuScope({
      webRunJob: async () => {
        throw new Error('no answer');
      },
    });
    c.fbState.tcu = {
      ...c.T.fbTcuFreshState(),
      sgbd: 'gs20',
      identSw: '90',
      identBmw: '7552700',
      hasReadPatch: true,
      cal: cal('90'),
    };
    await c.T.fbTcuIdentify();
    c.T.fbTcuRefresh();
    assert.strictEqual(c.fbState.tcu.sgbd, 'gs20', 'the page stays usable');
    assert.strictEqual(c.fbState.tcu.identSw, '');
    assert.strictEqual(c.fbState.tcu.identBmw, '');
    assert.strictEqual(c.fbState.tcu.hasReadPatch, false);
    assert.strictEqual(c.fbEls['tcu-read-full'].disabled, true);
    // the release-90 calibration no longer counts as this transmission's
    c.calls.length = 0;
    await c.T.fbTcuWriteCal();
    assert.deepStrictEqual(
      c.calls.filter((x) => x === 'ack' || x === 'flash'),
      ['ack'],
      'the write asks for the mismatch acknowledgement and stops without it'
    );
    ok(
      'a failed Identify forgets what the transmission reported; a write then needs the unknown-transmission acknowledgement'
    );
  }

  console.log(`\nflash-screens: ${passed} checks passed`);
})().catch((e) => {
  console.error('\nFAILED:', e);
  process.exit(1);
});
