/**
 * @file Scanner's Bluetooth settings windows for the telephone module:
 * friendly name, fixed passkey, Bluetooth mode, pairing. One for the
 * hands-free unit, one for the older telephone units. PA Soft cable only.
 *
 * - Every write asks first and is read back.
 */

/* exported SCANNER_BT_WORD, SCANNER_BT_ITEM, scannerBtSupported, scannerBtName, scannerBtPasskey, scannerBtMode, scannerBtAddress, scannerBtInfo, scannerBtWriteName, scannerBtWritePasskey, scannerBtSetMode, scannerBtReset, scannerBtPair, SCANNER_BT_BASE_WORD, scannerBtBaseInfo, scannerBtBaseWrite, scannerBtBaseCommand, scannerBluetoothWindow */

/** PA Soft command words of the hands-free unit. */
const SCANNER_BT_WORD = {
  readName: 0x3acf,
  writeName: 0x26e3,
  get: 0xa4e3,
  set: 0x9259,
};

/** What `get` and `set` address. */
const SCANNER_BT_ITEM = {
  reset: 0x81,
  pair: 0x84,
  passkey: 0x86,
  mode: 0x88,
  address: 0xb2,
};

/** Shown for a value the unit did not give. */
const SCANNER_BT_NONE = '-';

/** Longest friendly name and passkey the window accepts. */
const SCANNER_BT_NAME_MAX = 19;
const SCANNER_BT_PASSKEY_MAX = 8;

/** Wait after a write before reading back, ms. */
const SCANNER_BT_SETTLE_MS = 200;

/**
 * Whether the telephone module is the hands-free unit this window serves.
 * @param {{id?: ScannerIdent|null}|undefined} r - scan result
 * @returns {boolean}
 */
function scannerBtSupported(r) {
  return !!(r && r.id && parseInt(r.id.di, 16) === 0x15);
}

/**
 * An answer with at least `min` in its length byte, else null.
 * @param {number[]|null} r
 * @param {number} min
 * @returns {number[]|null}
 */
function scannerBtAnswer(r, min) {
  return r && r[2] === 0xa0 && r[1] >= min ? r : null;
}

/**
 * The friendly name.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @returns {Promise<string>} '-' when not given
 */
async function scannerBtName(link, m) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  const r = scannerBtAnswer(
    await word(SCANNER_BT_WORD.readName, m.address, []),
    5
  );
  if (!r) return SCANNER_BT_NONE;
  let name = '';
  for (let i = 4; i < r[1] - 1 && r[i] !== 0; i++)
    name += String.fromCharCode(r[i]);
  return name;
}

/**
 * The fixed passkey, two digits a byte.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @returns {Promise<string>} '-' when not given
 */
async function scannerBtPasskey(link, m) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  const r = scannerBtAnswer(
    await word(SCANNER_BT_WORD.get, m.address, [SCANNER_BT_ITEM.passkey]),
    5
  );
  if (!r) return SCANNER_BT_NONE;
  let digits = '';
  for (let i = 4; i < r[1] - 1; i++) {
    const hi = r[i] >> 4;
    const lo = r[i] & 0x0f;
    if (hi > 9) break;
    digits += hi;
    if (lo > 9) break;
    digits += lo;
  }
  return digits;
}

/**
 * The Bluetooth mode.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @returns {Promise<'ON'|'OFF'|'-'>}
 */
async function scannerBtMode(link, m) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  const r = scannerBtAnswer(
    await word(SCANNER_BT_WORD.get, m.address, [SCANNER_BT_ITEM.mode]),
    6
  );
  if (!r) return SCANNER_BT_NONE;
  return r[4] === 1 ? 'ON' : 'OFF';
}

/**
 * The unit's Bluetooth address, "AA-BB-CC-DD-EE-FF".
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @returns {Promise<string>} '-' when not given
 */
async function scannerBtAddress(link, m) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  const r = await word(SCANNER_BT_WORD.get, m.address, [
    SCANNER_BT_ITEM.address,
  ]);
  if (!r || r[2] !== 0xa0 || r[1] !== 0x0b) return SCANNER_BT_NONE;
  const hex = (b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0');
  // Sent last byte first.
  return [9, 8, 7, 6, 5, 4].map((i) => hex(r[i])).join('-');
}

/**
 * Everything the window shows.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @returns {Promise<{name: string, passkey: string, mode: string,
 *   address: string}>}
 */
async function scannerBtInfo(link, m) {
  const name = await scannerBtName(link, m);
  const passkey = await scannerBtPasskey(link, m);
  const mode = await scannerBtMode(link, m);
  const address = await scannerBtAddress(link, m);
  return { name, passkey, mode, address };
}

/**
 * Write the friendly name.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {string} name - up to 19 characters
 * @returns {Promise<string>} the name read back
 */
async function scannerBtWriteName(link, m, name) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  if (name.length > SCANNER_BT_NAME_MAX)
    throw new Error(
      `The friendly name is at most ${SCANNER_BT_NAME_MAX} characters.`
    );
  const payload = new Array(SCANNER_BT_NAME_MAX + 2).fill(0);
  payload[0] = 3;
  for (let i = 0; i < name.length; i++)
    payload[1 + i] = name.charCodeAt(i) & 0xff;
  await word(SCANNER_BT_WORD.writeName, m.address, payload);
  await link.sleep(SCANNER_BT_SETTLE_MS);
  return scannerBtName(link, m);
}

/**
 * Write the fixed passkey.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {string} passkey - up to 8 digits
 * @returns {Promise<string>} the passkey read back
 */
async function scannerBtWritePasskey(link, m, passkey) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  if (!/^\d*$/.test(passkey)) throw new Error('Passkey contains only digits.');
  if (passkey.length > SCANNER_BT_PASSKEY_MAX)
    throw new Error(`The passkey is at most ${SCANNER_BT_PASSKEY_MAX} digits.`);
  // Two digits a byte; an odd count ends on F, unused bytes are FF.
  const digits = passkey.length % 2 ? passkey + 'F' : passkey;
  const payload = [SCANNER_BT_ITEM.passkey, 0xff, 0xff, 0xff, 0xff];
  for (let i = 0; i < digits.length / 2; i++)
    payload[1 + i] = parseInt(digits.slice(2 * i, 2 * i + 2), 16);
  await word(SCANNER_BT_WORD.set, m.address, payload);
  await link.sleep(SCANNER_BT_SETTLE_MS);
  return scannerBtPasskey(link, m);
}

/**
 * Switch Bluetooth on or off.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {boolean} on
 * @returns {Promise<string>} the mode read back
 */
async function scannerBtSetMode(link, m, on) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  await word(SCANNER_BT_WORD.set, m.address, [
    SCANNER_BT_ITEM.mode,
    on ? 1 : 0,
  ]);
  await link.sleep(SCANNER_BT_SETTLE_MS);
  return scannerBtMode(link, m);
}

/**
 * Reset the passkey and erase the paired devices.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @returns {Promise<string>} the passkey read back
 */
async function scannerBtReset(link, m) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  await word(SCANNER_BT_WORD.set, m.address, [SCANNER_BT_ITEM.reset]);
  await link.sleep(SCANNER_BT_SETTLE_MS);
  return scannerBtPasskey(link, m);
}

/**
 * Make the unit discoverable for pairing.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @returns {Promise<void>}
 */
async function scannerBtPair(link, m) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  await word(SCANNER_BT_WORD.set, m.address, [SCANNER_BT_ITEM.pair]);
  await link.sleep(SCANNER_BT_SETTLE_MS);
}

/** PA Soft command words of the older Bluetooth telephone unit. */
const SCANNER_BT_BASE_WORD = {
  name: 0xc4d3,
  passkey: 0xa269,
  mode: 0x6890,
  pairing: 0x3890,
  devices: 0xe261,
  address: 0xd130,
  imei: 0xd124,
  write: 0x2ee1,
  on: 0xa364,
  off: 0x46d9,
  reset: 0xf120,
  pair: 0xe249,
};

/** What the older unit's `write` sets, by its first payload byte. */
const SCANNER_BT_BASE_ITEM = { passkey: 0x11, name: 0x13 };

/** Longest friendly name and passkey the older unit's window accepts. */
const SCANNER_BT_BASE_NAME_MAX = 18;
const SCANNER_BT_BASE_PASSKEY_MAX = 16;

/** Pairing status texts, by the unit's status byte. */
const SCANNER_BT_PAIRING = ['Success', 'Failure', 'Waiting'];

/**
 * Everything the older unit's window shows.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @returns {Promise<{name: string, passkey: string, mode: string,
 *   pairing: string, devices: string, address: string, imei: string}>} '-'
 *   for a value not given
 */
async function scannerBtBaseInfo(link, m) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  const W = SCANNER_BT_BASE_WORD;
  const ask = async (w) => {
    const r = await word(w, m.address, []);
    return r && r[2] === 0xa0 ? r : null;
  };
  const text = (r, count) =>
    String.fromCharCode(...r.slice(3, 3 + count).map((b) => b & 0xff));
  const hex = (b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0');
  let r = await ask(W.name);
  const name = r && r[1] > 4 ? text(r, r[1] - 4) : SCANNER_BT_NONE;
  r = await ask(W.passkey);
  const passkey = r && r[1] > 4 ? text(r, r[1] - 4) : SCANNER_BT_NONE;
  r = await ask(W.mode);
  const mode = r && r[1] >= 6 ? (r[4] === 1 ? 'ON' : 'OFF') : SCANNER_BT_NONE;
  r = await ask(W.pairing);
  const pairing =
    r && r[1] >= 5 ? SCANNER_BT_PAIRING[r[3]] || 'Unknown' : SCANNER_BT_NONE;
  r = await ask(W.devices);
  // Six bytes a paired device.
  const devices = r ? String(Math.trunc((r[1] - 6) / 6)) : SCANNER_BT_NONE;
  r = await ask(W.address);
  const address =
    r && r[1] === 0x0a
      ? [3, 4, 5, 6, 7, 8].map((i) => hex(r[i])).join('-')
      : SCANNER_BT_NONE;
  r = await ask(W.imei);
  const imei = r && r[1] === 0x13 ? text(r, 15) : SCANNER_BT_NONE;
  return { name, passkey, mode, pairing, devices, address, imei };
}

/**
 * Write the older unit's friendly name or passkey as text.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {'name'|'passkey'} what
 * @param {string} value
 * @returns {Promise<string>} the value read back
 */
async function scannerBtBaseWrite(link, m, what, value) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  const max =
    what === 'name' ? SCANNER_BT_BASE_NAME_MAX : SCANNER_BT_BASE_PASSKEY_MAX;
  if (what === 'passkey' && !/^\d*$/.test(value))
    throw new Error('Passkey contains only digits.');
  if (value.length > max) throw new Error(`At most ${max} characters fit.`);
  await word(SCANNER_BT_BASE_WORD.write, m.address, [
    SCANNER_BT_BASE_ITEM[what],
    ...Array.from(value, (c) => c.charCodeAt(0) & 0xff),
  ]);
  await link.sleep(SCANNER_BT_SETTLE_MS);
  return (await scannerBtBaseInfo(link, m))[what];
}

/**
 * One of the older unit's commands without data, then its values again.
 * @param {ScannerEepromLink} link
 * @param {ScannerModule} m
 * @param {'on'|'off'|'reset'|'pair'} what
 * @returns {Promise<Awaited<ReturnType<typeof scannerBtBaseInfo>>>}
 */
async function scannerBtBaseCommand(link, m, what) {
  const word = scannerWordLink(link, 'Bluetooth settings');
  await word(SCANNER_BT_BASE_WORD[what], m.address, []);
  await link.sleep(SCANNER_BT_SETTLE_MS);
  return scannerBtBaseInfo(link, m);
}

/**
 * The Bluetooth settings window: the hands-free unit's, or the older
 * telephone unit's for every other telephone module.
 * @param {HTMLElement} layer - Unit info window layer
 * @param {ScannerModule} m - the telephone module
 * @param {() => ScannerEepromLink|null} link
 * @param {{id?: ScannerIdent|null}|undefined} r - scan result
 * @returns {Promise<void>}
 */
function scannerBluetoothWindow(layer, m, link, r) {
  const TITLE = 'Bluetooth settings';
  const ulf = scannerBtSupported(r);
  /** Panel name per value. */
  const PANELS = ulf
    ? {
        name: 'P_BT_Name',
        passkey: 'P_BT_Pass',
        mode: 'P_BT_Mode',
        address: 'P_BT_Addr',
      }
    : {
        name: 'P_BT_Name',
        passkey: 'P_BT_Pass',
        mode: 'P_BT_Mode',
        pairing: 'P_BT_PairStat',
        devices: 'P_BT_Devices',
        address: 'P_BT_Addr',
        imei: 'P_IMEI',
      };
  const nameMax = ulf ? SCANNER_BT_NAME_MAX : SCANNER_BT_BASE_NAME_MAX;
  const passMax = ulf ? SCANNER_BT_PASSKEY_MAX : SCANNER_BT_BASE_PASSKEY_MAX;
  const cls = ulf ? 'TForm12BTULF' : 'TForm12BT';
  return scannerOpenForm(layer, cls, (ctl, close, own) => {
    let busy = false;
    const panel = (name) =>
      ctl[name] && ctl[name].querySelector('.vcl-caption');
    const get = (name) => (panel(name) ? panel(name).textContent : '');
    const set = (name, text) => {
      if (panel(name)) panel(name).textContent = text;
    };
    const say = (kind, text, buttons) =>
      wkfpMessage(own, kind, text, buttons || ['OK'], TITLE);
    const show = (info) => {
      for (const [key, name] of Object.entries(PANELS))
        if (info[key] != null) set(name, info[key]);
    };
    /** Run cable work under a "Please wait" window; one job at a time. */
    const work = async (fn) => {
      if (busy) return;
      busy = true;
      const wait = scannerPleaseWait(own, 'Please wait ...', () => {});
      let failure = null;
      let done = null;
      try {
        done = await fn(scannerLitLink(scannerUnitLink(link), wait));
      } catch (e) {
        failure = e;
      } finally {
        wait.close();
        busy = false;
      }
      if (failure) await say('error', String(failure.message || failure));
      else if (done) await done();
    };
    const sure = async (text) =>
      (await say('warn', text, ['Write', 'Cancel'])) === 'Write';
    /** Ask for a new value of a panel. */
    const edit = async (name, title, max, check) => {
      const box = document.createElement('div');
      box.innerHTML = '<input type="text" class="scn-hex-q">';
      const input = box.querySelector('input');
      input.maxLength = max;
      input.value = get(name) === SCANNER_BT_NONE ? '' : get(name);
      const b = await wkfpDialog(own, {
        title,
        body: box,
        buttons: ['OK', 'Cancel'],
      });
      if (b !== 'OK') return;
      const problem = check && check(input.value);
      if (problem) await say('error', problem);
      else set(name, input.value);
    };
    const editName = () =>
      edit(PANELS.name, 'Bluetooth friendly name', nameMax);
    const editPass = () =>
      edit(PANELS.passkey, 'Fixed passkey', passMax, (v) =>
        /^\d*$/.test(v) ? null : 'Passkey contains only digits.'
      );
    const update = () =>
      work(async (l) => {
        show(await (ulf ? scannerBtInfo(l, m) : scannerBtBaseInfo(l, m)));
      });
    const writeName = async () => {
      const name = get(PANELS.name);
      if (name === SCANNER_BT_NONE) return;
      if (!(await sure(`Write the friendly name "${name}" to the unit?`)))
        return;
      work(async (l) => {
        const back = ulf
          ? await scannerBtWriteName(l, m, name)
          : await scannerBtBaseWrite(l, m, 'name', name);
        set(PANELS.name, back);
        return () => say('info', `Friendly name : ${back}`);
      });
    };
    const writePass = async () => {
      const pass = get(PANELS.passkey);
      if (pass === SCANNER_BT_NONE) return;
      if (!(await sure(`Write the passkey "${pass}" to the unit?`))) return;
      work(async (l) => {
        const back = ulf
          ? await scannerBtWritePasskey(l, m, pass)
          : await scannerBtBaseWrite(l, m, 'passkey', pass);
        set(PANELS.passkey, back);
        return () => say('info', `Passkey : ${back}`);
      });
    };
    const reset = async () => {
      const text = ulf
        ? 'Reset the passkey and erase all paired devices?'
        : 'Reset the paired devices?';
      if (!(await sure(text))) return;
      work(async (l) => {
        if (ulf) set(PANELS.passkey, await scannerBtReset(l, m));
        else show(await scannerBtBaseCommand(l, m, 'reset'));
        return () => say('info', 'Reset : Done');
      });
    };
    const mode = (on) => async () => {
      if (!(await sure(`Switch Bluetooth ${on ? 'on' : 'off'}?`))) return;
      work(async (l) => {
        if (ulf) set(PANELS.mode, await scannerBtSetMode(l, m, on));
        else show(await scannerBtBaseCommand(l, m, on ? 'on' : 'off'));
      });
    };
    const pair = async () => {
      if (!(await sure('Start Bluetooth pairing?'))) return;
      work(async (l) => {
        if (ulf) await scannerBtPair(l, m);
        else show(await scannerBtBaseCommand(l, m, 'pair'));
        return () =>
          say(
            'info',
            ulf
              ? `Start handsfree searching on handset, enter passkey "${get(PANELS.passkey)}".`
              : 'Start base searching on handset, enter passkey "1234567890".'
          );
      });
    };
    if (ctl[PANELS.name]) ctl[PANELS.name].onclick = editName;
    if (ctl[PANELS.passkey]) ctl[PANELS.passkey].onclick = editPass;
    scannerWireButtons(ctl, {
      Button1: editName,
      Button2: writeName,
      Button3: editPass,
      Button4: writePass,
      Button5: reset,
      Button8: mode(true),
      Button9: mode(false),
      Button7: pair,
      Button10: update,
      Button6: close,
    });
    for (const name of Object.values(PANELS)) set(name, SCANNER_BT_NONE);
    update();
    return { canClose: () => !busy };
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SCANNER_BT_WORD,
    SCANNER_BT_ITEM,
    scannerBtSupported,
    scannerBtName,
    scannerBtPasskey,
    scannerBtMode,
    scannerBtAddress,
    scannerBtInfo,
    scannerBtWriteName,
    scannerBtWritePasskey,
    scannerBtSetMode,
    scannerBtReset,
    scannerBtPair,
    SCANNER_BT_BASE_WORD,
    scannerBtBaseInfo,
    scannerBtBaseWrite,
    scannerBtBaseCommand,
  };
}
