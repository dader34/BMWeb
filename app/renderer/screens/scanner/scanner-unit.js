/**
 * @file Scanner's Unit info windows (double-click a unit): identification,
 * errors, EEPROM read/write with the hex editor, and a few unit functions.
 * Unsupported buttons are disabled.
 */

/* exported SCANNER_UNIT_FORM, SCANNER_UNIT_ACTIONS, scannerUnitFormFor, scannerUnitFields, scannerUnitInfo */

/** The form each unit opens; others use TForm3. */
const SCANNER_UNIT_FORM = {
  IKE: 'TForm4',
  EWS: 'TForm5',
  LCM: 'TForm6',
  DME: 'TForm8',
  DME2: 'TForm8',
  EGS: 'TForm8',
  LEW: 'TForm9',
  SRS: 'TForm10',
  ZKE: 'TForm11',
  TEL: 'TForm12',
  VID: 'TForm13',
};

/**
 * @param {ScannerModule} m
 * @returns {string} form class
 */
const scannerUnitFormFor = (m) => SCANNER_UNIT_FORM[m.name] || 'TForm3';

/** "Please wait" texts for EEPROM work, followed by the address. */
const SCANNER_WAIT_TEXT = {
  read: 'Reading EEPROM ...',
  write: 'Writing EEPROM ...',
  verify: 'Verifying EEPROM ...',
};

/** The body module's algorithm name per variant. */
const SCANNER_ZKE_ALGORITHM = [
  '-',
  'BC1',
  'BC1RD',
  'ZKE3 GM1',
  'ZKE3 GM4',
  'ZKE3 GM5',
  'ZKE3 GM6',
  'ZKE4',
  'ZKE5',
  'ZKE5 S12',
];

/**
 * What each form's buttons do, by component name; unlisted buttons are
 * disabled.
 * @type {Object<string, Object<string, 'ok'|'errors'|'readEeprom'|'writeEeprom'|'steeringAngle'|'srsReprogramming'|'bluetooth'|'reprogramming'>>}
 */
const SCANNER_UNIT_ACTIONS = {
  TForm3: {
    Button1: 'ok',
    Button7: 'errors',
    Button9: 'readEeprom',
    Button10: 'writeEeprom',
    Button5: 'reprogramming',
  },
  TForm4: {
    Button1: 'ok',
    Button10: 'errors',
    Button2: 'readEeprom',
    Button3: 'writeEeprom',
  },
  TForm5: { Button1: 'ok', Button7: 'errors' },
  TForm6: {
    Button1: 'ok',
    Button7: 'errors',
    Button2: 'readEeprom',
    Button3: 'writeEeprom',
  },
  TForm8: {
    Button1: 'ok',
    Button7: 'errors',
    Button2: 'readEeprom',
    Button3: 'writeEeprom',
  },
  TForm9: {
    Button1: 'ok',
    Button10: 'errors',
    Button2: 'readEeprom',
    Button3: 'writeEeprom',
    Button6: 'steeringAngle',
  },
  TForm10: {
    Button1: 'ok',
    Button10: 'errors',
    Button2: 'readEeprom',
    Button3: 'writeEeprom',
    Button6: 'srsReprogramming',
  },
  TForm11: {
    Button1: 'ok',
    Button10: 'errors',
    Button2: 'readEeprom',
    Button3: 'writeEeprom',
  },
  TForm12: { Button1: 'ok', Button7: 'errors', Button3: 'bluetooth' },
  TForm13: {
    Button1: 'ok',
    Button7: 'errors',
    Button2: 'readEeprom',
    Button9: 'writeEeprom',
  },
};

/**
 * The identification panels' texts from a scan result.
 * @param {ScannerModule} m
 * @param {{id: ScannerIdent|null, errors: number|null, shadow?: number|null,
 *   after?: number|null}|undefined} r
 * @returns {Object<string, string>} panel name -> caption
 */
function scannerUnitFields(m, r) {
  const count = (n) =>
    n == null
      ? ''
      : n === 0
        ? 'no errors'
        : n === 1
          ? '1 error'
          : `${n} errors`;
  const out = { PanelUnit: m.name };
  if (!r || !r.id) return out;
  const id = r.id;
  Object.assign(out, {
    PanelBMWTNR: id.part || '',
    PanelHW: id.hw || '',
    PanelSW: id.sw || '',
    PanelCI: id.ci || '',
    PanelDI: id.di || '',
    PanelBIVI: id.bi || '',
    PanelDate: id.date || '',
    PanelErrors1: count(r.errors),
    PanelErrors2: r.after !== undefined ? count(r.after) : '',
  });
  // The body module has no VIN; show its algorithm instead.
  if (m.name === 'ZKE') {
    out.PanelFGSTNR = '-';
    out.PanelAlgo = SCANNER_ZKE_ALGORITHM[scannerZkeVariant(r.raw)] || '-';
  }
  return out;
}

/**
 * Open a unit's Unit info window.
 * @param {HTMLElement} win
 * @param {ScannerModule} m
 * @param {object|undefined} r - scan result
 * @param {{errors: (where: HTMLElement) => Promise<void>,
 *   link: () => ScannerEepromLink|null}} ops - opens the Errors window; the
 *   car link, null without a cable
 * @returns {Promise<void>}
 */
function scannerUnitInfo(win, m, r, ops) {
  const cls = scannerUnitFormFor(m);
  return scannerOpenForm(win, cls, (ctl, close, layer) => {
    for (const [name, text] of Object.entries(scannerUnitFields(m, r))) {
      const el = ctl[name] && ctl[name].querySelector('.vcl-caption');
      if (el) el.textContent = text;
    }
    // Logo and editor status panels start empty.
    for (const name of ['PanelLogo', 'Panel7']) {
      const el = ctl[name] && ctl[name].querySelector('.vcl-caption');
      if (el) el.textContent = '';
    }
    const errors = () => {
      if (r && r.id) ops.errors(layer);
    };
    for (const name of ['PanelErrors1', 'PanelErrors2'])
      if (ctl[name]) ctl[name].ondblclick = errors;
    const tools = scannerUnitTools(ctl, m, r, layer, ops);
    const actions = SCANNER_UNIT_ACTIONS[cls] || {};
    for (const [name, el] of Object.entries(ctl)) {
      // Form buttons only; the editor wires its own.
      if (el.tagName !== 'BUTTON' || /^SpeedButton/.test(name)) continue;
      const action = actions[name];
      if (action === 'ok') el.onclick = close;
      else if (action === 'errors') {
        el.disabled = !(r && r.id);
        el.onclick = errors;
      } else if (action === 'readEeprom' || action === 'writeEeprom') {
        const can = scannerEepromCan(m);
        el.disabled = !can || !(r && r.id);
        if (!can) el.title = 'Not in BMWeb yet for this unit';
        el.onclick = action === 'readEeprom' ? tools.read : tools.write;
      } else if (SCANNER_UNIT_WINDOWS[action]) {
        // Opens its own window.
        const can =
          !SCANNER_UNIT_ONLY[action] || SCANNER_UNIT_ONLY[action](m, r);
        el.disabled = !can || !(r && r.id);
        if (!can) el.title = 'Not in BMWeb yet for this unit';
        el.onclick = () => SCANNER_UNIT_WINDOWS[action](layer, m, ops.link, r);
      } else {
        el.disabled = true;
        el.title = 'Not in BMWeb yet';
      }
    }
    return { canClose: tools.canClose, cancel: tools.cancel };
  });
}

/** The title of a Unit info window's message boxes. */
const SCANNER_UNIT_TITLE = 'Unit info';

/**
 * The car link; throws when no cable is connected.
 * @param {() => ScannerEepromLink|null} link
 * @returns {ScannerEepromLink}
 */
function scannerUnitLink(link) {
  const l = link();
  if (!l)
    throw new Error('No cable is connected. Connect it in the top bar first.');
  return l;
}

/**
 * Wire a window's buttons; those not in `built` are disabled.
 * @param {Object<string, HTMLElement>} ctl
 * @param {Object<string, () => void>} built - button name -> handler
 */
function scannerWireButtons(ctl, built) {
  for (const [name, el] of Object.entries(ctl)) {
    if (el.tagName !== 'BUTTON') continue;
    if (built[name]) el.onclick = built[name];
    else {
      el.disabled = true;
      el.title = 'Not in BMWeb yet';
    }
  }
}

/**
 * The steering wheel angle window: reads the four values until closed.
 * @param {HTMLElement} layer - Unit info window layer
 * @param {ScannerModule} m
 * @param {() => ScannerEepromLink|null} link
 * @returns {Promise<void>}
 */
async function scannerSteeringWindow(layer, m, link) {
  /** Pause between readings, so the window stays responsive. */
  const PAUSE_MS = 50;
  let open = true;
  let failure = null;
  await scannerOpenForm(layer, 'TForm92', (ctl, close) => {
    const show = (name, value) => {
      const c = ctl[name] && ctl[name].querySelector('.vcl-caption');
      if (c) c.textContent = String(value);
    };
    scannerWireButtons(ctl, { Button1: close });
    (async () => {
      try {
        while (open) {
          const l = scannerUnitLink(link);
          const v = await scannerSteeringAngle(l, m);
          if (!open) return;
          if (v) {
            show('Panel2', v.relative);
            show('Panel3', v.absolute);
            show('Panel4', v.constant1);
            show('Panel5', v.constant2);
          }
          await l.sleep(PAUSE_MS);
        }
      } catch (e) {
        failure = e;
        close();
      }
    })();
    return {
      cancel: () => {
        open = false;
      },
    };
  });
  open = false;
  if (failure)
    await wkfpMessage(
      layer,
      'error',
      String(failure.message || failure),
      ['OK'],
      SCANNER_UNIT_TITLE
    );
}

/**
 * The airbag module's reprogramming window; only the crash data read works.
 * @param {HTMLElement} layer - Unit info window layer
 * @param {ScannerModule} m
 * @param {() => ScannerEepromLink|null} link
 * @returns {Promise<void>}
 */
function scannerSrsReprogramming(layer, m, link) {
  let busy = false;
  const read = async (where) => {
    if (busy) return;
    busy = true;
    const wait = scannerPleaseWait(where, 'Please wait ...', () => {});
    let text = null;
    let failure = null;
    try {
      text = await scannerCrashData(
        scannerLitLink(scannerUnitLink(link), wait),
        m
      );
    } catch (e) {
      failure = e;
    } finally {
      wait.close();
      busy = false;
    }
    await wkfpMessage(
      where,
      failure ? 'error' : 'info',
      failure ? String(failure.message || failure) : text,
      ['OK'],
      'Crash data'
    );
  };
  const crash = (where) =>
    scannerOpenForm(where, 'TForm10CR', (ctl, close, own) => {
      scannerWireButtons(ctl, { Button0: close, Button1: () => read(own) });
      return { canClose: () => !busy };
    });
  return scannerOpenForm(layer, 'TForm10R', (ctl, close, own) => {
    scannerWireButtons(ctl, { Button0: close, Button3: () => crash(own) });
  });
}

/**
 * Unit functions with their own window, by action.
 * @type {Object<string, (layer: HTMLElement, m: ScannerModule,
 *   link: () => ScannerEepromLink|null, r?: object) => Promise<void>>}
 */
const SCANNER_UNIT_WINDOWS = {
  steeringAngle: scannerSteeringWindow,
  srsReprogramming: scannerSrsReprogramming,
  bluetooth: (layer, m, link, r) => scannerBluetoothWindow(layer, m, link, r),
  reprogramming: (layer, m, link) => scannerReprogrammingWindow(layer, m, link),
};

/**
 * Windows built only for some units, by action.
 * @type {Object<string, (m: ScannerModule, r: object|undefined) => boolean>}
 */
const SCANNER_UNIT_ONLY = {
  reprogramming: (m, r) => scannerTyreSupported(m, r),
};

/** Whether a unit's EEPROM is being written. */
let _scannerWriting = false;

/**
 * Run an EEPROM write with the app held on this screen.
 * @template T
 * @param {() => Promise<T>} write
 * @returns {Promise<T>}
 */
async function scannerHoldScreen(write) {
  _scannerWriting = true;
  navSetLocked(true);
  try {
    return await write();
  } finally {
    _scannerWriting = false;
    navSetLocked(false);
  }
}

if (typeof window !== 'undefined')
  // Ask before a reload or close cuts off a write.
  window.addEventListener('beforeunload', (e) => {
    if (!_scannerWriting) return;
    e.preventDefault();
    e.returnValue = '';
  });

/**
 * EEPROM read/write and the hex editor of a Unit info window. Closing
 * during work stops it first.
 * @param {Object<string, HTMLElement>} ctl
 * @param {ScannerModule} m
 * @param {object|undefined} r - scan result
 * @param {HTMLElement} layer - for message boxes
 * @param {{link: () => ScannerEepromLink|null}} ops
 * @returns {{read: () => void, write: () => void, canClose: () => boolean,
 *   cancel: () => void}}
 */
function scannerUnitTools(ctl, m, r, layer, ops) {
  const status = (t) => {
    const c = ctl.Panel7 && ctl.Panel7.querySelector('.vcl-caption');
    if (c) c.textContent = t;
  };
  status('');
  const say = (kind, text, buttons = ['OK']) =>
    wkfpMessage(layer, kind, text, buttons, 'Unit info');
  const hex = scannerHexEditor(ctl.HexEditor1 || ctl.PanelEditor, status);
  const showEditor = () => {
    if (ctl.PanelEditor) ctl.PanelEditor.hidden = false;
    if (ctl.PanelLogo) ctl.PanelLogo.hidden = true;
    for (const n of ['SpeedButton1', 'SpeedButton2', 'SpeedButton4'])
      if (ctl[n]) ctl[n].disabled = false;
  };
  const at = (plan, offset) =>
    '0x' + (plan.base + offset).toString(16).toUpperCase();

  // One job at a time; `stop` ends it at its next step.
  let busy = null; // 'read' | 'write' | null
  let stop = false;
  let quiet = false; // leaving the screen: no message boxes
  const stopped = () => stop;
  const all = Object.values(ctl).filter((e) => e.tagName === 'BUTTON');
  const run = async (what, fn) => {
    if (busy) return;
    busy = what;
    stop = false;
    const was = all.map((b) => b.disabled);
    all.forEach((b) => (b.disabled = true));
    try {
      await fn();
    } catch (e) {
      if (!quiet) await say('error', String((e && e.message) || e));
    } finally {
      all.forEach((b, i) => (b.disabled = was[i]));
      busy = null;
    }
  };
  const link = () => {
    const l = ops.link();
    if (!l)
      throw new Error(
        'No cable is connected. Connect it in the top bar first.'
      );
    return l;
  };
  let plan = null;
  const thePlan = () => plan || (plan = scannerEepromPlan(m, null, r && r.raw));
  /**
   * Run cable work under a "Please wait" window whose Cancel stops it.
   * @template T
   * @param {string} text
   * @param {(lit: ScannerEepromLink, say: (text: string) => void) => Promise<T>} work
   * @returns {Promise<T>}
   */
  const waited = async (text, work) => {
    const wait = scannerPleaseWait(layer, text, () => {
      stop = true;
    });
    try {
      return await work(scannerLitLink(link(), wait), wait.say);
    } finally {
      wait.close();
    }
  };
  const hex4 = (a) => a.toString(16).toUpperCase().padStart(4, '0');
  /** Ask before discarding unsaved edits. */
  const mayReplace = async () =>
    !hex.dirty() ||
    (await say(
      'question',
      'The editor has changes that are neither written nor saved. Discard them?',
      ['Discard', 'Cancel']
    )) === 'Discard';

  const read = () =>
    run('read', async () => {
      if (!(await mayReplace())) return;
      const p = thePlan();
      const report = {};
      try {
        const data = await waited(SCANNER_WAIT_TEXT.read, (l, tell) =>
          scannerEepromRead(
            l,
            m,
            p,
            (a) => tell(`${SCANNER_WAIT_TEXT.read} ${hex4(a)}`),
            stopped,
            report
          )
        );
        showEditor();
        hex.set(data, p.base, `${m.name}_eep.bin`);
        if (report.incomplete) await say('warn', 'EEPROM was read with errors');
      } catch (e) {
        if (!e || !e.stopped) throw e;
        status('Read stopped');
      }
    });

  const write = () =>
    run('write', async () => {
      const data = hex.get();
      if (!data) {
        await say(
          'info',
          'Read the EEPROM or load a file into the editor first.'
        );
        return;
      }
      link(); // Fail early without a cable.
      const p = thePlan();
      if (p.lcm && p.variant == null) {
        await say('info', 'Read the EEPROM from the unit first.');
        return;
      }
      if (data.length !== p.size) {
        await say(
          'error',
          `The editor holds ${data.length} bytes; the ${m.name} EEPROM is ${p.size} bytes (${at(p, 0)}).`
        );
        return;
      }
      const ok = await say(
        'warn',
        `Write all ${p.size} bytes from the editor into the ${m.name} EEPROM at ${at(p, 0)}?\n\nKeep the ignition on and this window open until it is done.`,
        ['Write', 'Cancel']
      );
      if (ok !== 'Write') return;
      let out;
      try {
        out = await scannerHoldScreen(() =>
          waited(SCANNER_WAIT_TEXT.write, async (lit, tell) => {
            await scannerEepromSameUnit(lit, m, r && r.raw);
            return scannerEepromWrite(
              lit,
              m,
              p,
              data,
              (a, verifying) =>
                tell(
                  `${verifying ? SCANNER_WAIT_TEXT.verify : SCANNER_WAIT_TEXT.write} ${hex4(a)}`
                ),
              stopped
            );
          })
        );
      } catch (e) {
        if (e && e.unread) {
          status('Written, not checked');
          await say(
            'warn',
            `The write went through, but the EEPROM could not be read back to check it: ${e.message}. Read the EEPROM to see what the unit holds now.`
          );
          return;
        }
        if (!e || e.at == null) throw e;
        const where = at(p, e.at);
        status(`Write stopped at ${where}`);
        await say(
          e.broke ? 'error' : 'warn',
          (e.broke
            ? `The write broke off at ${where}: ${e.message}. Everything before it is written; the bytes at ${where} may or may not be, and after them`
            : `The write was stopped at ${where}. Everything before it is written; from there on`) +
            ' the unit still holds its old bytes. Write again to finish, or read the EEPROM to see what it holds now.' +
            (e.refused ? ` The unit refused ${e.refused} write(s).` : '')
        );
        return;
      }
      if (out.identical) {
        await say('info', 'EEPROM and file are identical');
        return;
      }
      hex.set(out.back, p.base, `${m.name}_eep.bin`);
      status('Written');
      await say(
        out.differ.length ? 'warn' : 'info',
        out.differ.length
          ? `Written, but ${out.differ.length} byte(s) read back different (first at ${at(p, out.differ[0])}). The editor now shows what the unit holds.`
          : 'EEPROM written and read back identical.'
      );
    });

  // Editor buttons: find, find next, load, save.
  let last = '';
  const ask = async () => {
    const box = document.createElement('div');
    box.innerHTML =
      '<label>Find (hex bytes or text): <input type="text" class="scn-hex-q"></label>';
    const input = box.querySelector('input');
    input.value = last;
    const b = await wkfpDialog(layer, {
      title: 'Find',
      body: box,
      buttons: ['OK', 'Cancel'],
    });
    return b === 'OK' ? input.value : null;
  };
  const find = async (next) => {
    const q = next && last ? last : await ask();
    if (!q) return;
    last = q;
    if (!hex.find(q, next)) await say('info', `"${q}" not found.`);
  };
  if (ctl.SpeedButton1) ctl.SpeedButton1.onclick = () => find(false);
  if (ctl.SpeedButton2) ctl.SpeedButton2.onclick = () => find(true);
  if (ctl.SpeedButton3)
    ctl.SpeedButton3.onclick = async () => {
      if (busy || !(await mayReplace())) return;
      const f = document.createElement('input');
      f.type = 'file';
      f.onchange = async () => {
        const file = f.files && f.files[0];
        if (!file) return;
        const data = new Uint8Array(await file.arrayBuffer());
        showEditor();
        hex.set(data, plan ? plan.base : 0, file.name);
      };
      f.click();
    };
  if (ctl.SpeedButton4)
    ctl.SpeedButton4.onclick = () => {
      const data = hex.get();
      if (!data) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([data]));
      a.download = hex.name() || `${m.name}_eep.bin`;
      a.click();
      hex.saved();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };

  return {
    read,
    write,
    // Stop running work first; the window stays until it reports.
    canClose: () => {
      if (!busy) return true;
      stop = true;
      status(busy === 'write' ? 'Stopping the write…' : 'Stopping…');
      return false;
    },
    // Leaving the screen: stop silently.
    cancel: () => {
      stop = true;
      quiet = true;
    },
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SCANNER_UNIT_FORM,
    SCANNER_UNIT_ACTIONS,
    scannerUnitFormFor,
    scannerUnitFields,
  };
}
