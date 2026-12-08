/**
 * @file Dialogs standing in for INPA's: the component picker (togglelist),
 * the Select line picker, the state machine's Continue/Stop control, and save-as.
 */

/* exported ipoSaveFilePick, ipoSaveFileWrite */

/** A picker with more rows than this scrolls and says so. */
const IPO_PICK_LONG = 12;

/**
 * INPA's togglelist: pick from the screen's lines; multiple picks are ";"-joined.
 * @param {IpoProgram} p
 * @param {IpoStep} step - The toggle suspension.
 * @returns {Promise<IpoPick|null>} {ort, ein}, or null when cancelled.
 */
async function ipoPickComponent(p, step) {
  const multiple = !!(step && step.multiple);
  const argnum = !!(step && step.argnum);
  const rows = ipoScreenComponents(p.exec, p.screen).map((l, i) => ({
    key: argnum ? String(i + 1) : String(l.keys).split(';')[0],
    caption: ipoText(l.label || String(l.keys).split(';')[0]),
  }));
  if (!rows.length) {
    await messageDialog({
      title: 'No components to pick',
      body: 'This screen lists no components for the picker.',
    });
    return null;
  }
  return new Promise((resolveRaw) => {
    // Resolve once only.
    let settled = false;
    const resolve = (v) => {
      if (settled) return;
      settled = true;
      resolveRaw(v);
    };
    const type = multiple ? 'checkbox' : 'radio';
    const actions = multiple
      ? `<button class="btn" data-x="cancel">Cancel</button>
             <button class="btn primary" data-x="ok">Select</button>`
      : `<button class="btn" data-x="cancel">Cancel</button>
             <button class="btn" data-x="off">Off</button>
             <button class="btn primary" data-x="on">On</button>`;
    const long = rows.length > IPO_PICK_LONG;
    const { overlay, close } = openModal(
      `<div class="modal" role="dialog" aria-modal="true">
            <div class="modal-title">${multiple ? 'Select components' : 'Select component'}</div>
            <div class="modal-body ipo-pick${long ? ' ipo-pick-long' : ''}">${rows
              .map(
                (r, i) =>
                  `<label class="ipo-pick-row"><input type="${type}" name="ipo-pick" value="${i}"${!multiple && i === 0 ? ' checked' : ''}/> ` +
                  `<span>${esc(r.caption)}</span> <span class="mono ipo-pick-key">${esc(r.key)}</span></label>`
              )
              .join('')}</div>
            ${
              long
                ? `<div class="ipo-pick-hint">${rows.length} components · scroll the list for more</div>`
                : ''
            }
            <div class="modal-actions">${actions}</div></div>`,
      { onClose: () => resolve(null) }
    );
    overlay.querySelectorAll('[data-x]').forEach((b) => {
      b.onclick = () => {
        const x = b.dataset.x;
        const picked = [
          ...overlay.querySelectorAll('input[name="ipo-pick"]:checked'),
        ].map((el) => rows[Number(el.value)]);
        if (x === 'cancel' || !picked.length) resolve(null);
        else if (multiple)
          resolve({ ort: picked.map((r) => r.key).join(';'), ein: 0 });
        else resolve({ ort: picked[0].key, ein: x === 'on' ? 0 : 1 });
        close();
      };
    });
  });
}

/**
 * INPA's Select: tick the lines to keep on screen.
 * @param {string[]} names
 * @param {boolean} multiple
 * @param {Set<string>|null} current - Lines currently kept.
 * @returns {Promise<string[]|null>} [] shows all; null when cancelled.
 */
function ipoPickLines(names, multiple, current, hints) {
  const where = (hints || []).length
    ? `<div class="ipo-pick-hint">On this menu, Select works after one of these keys:</div>` +
      `<div class="ipo-pick-keys">${(hints || [])
        .map(
          (h) =>
            `<span class="ipo-pick-key"><b>${esc(h.key)}</b> ${esc(h.label)} <span class="ipo-pick-n">${h.lines} lines</span></span>`
        )
        .join('')}</div>`
    : '';
  return new Promise((resolve) => {
    const { overlay, close } = openModal(
      `<div class="modal" role="dialog" aria-modal="true">
            <div class="modal-title">Select lines</div>
            <div class="modal-body ipo-pick">${
              names.length
                ? names
                    .map(
                      (n, i) =>
                        `<label class="ipo-pick-row"><input type="${multiple ? 'checkbox' : 'radio'}" name="ipo-lines" value="${i}"${
                          current ? (current.has(n) ? ' checked' : '') : ''
                        }/> <span>${esc(ipoText(n))}</span></label>`
                    )
                    .join('')
                : `<div class="ipo-pick-hint">This screen has no lines to choose from. Select keeps only the entries you pick on a screen that lists several; Deselect shows them all again.</div>${where}`
            }</div>
            <div class="modal-actions">${
              names.length
                ? `<button class="btn" data-x="cancel">Cancel</button>
              <button class="btn" data-x="all">Show all</button>
              <button class="btn primary" data-x="ok">Show selected</button>`
                : `<button class="btn primary" data-x="cancel">Close</button>`
            }</div></div>`,
      { onClose: () => resolve(null) }
    );
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
      close();
    };
    overlay.querySelectorAll('[data-x]').forEach((b) => {
      b.onclick = () => {
        const x = b.dataset.x;
        if (x === 'cancel') return done(null);
        if (x === 'all') return done([]);
        const picked = [
          ...overlay.querySelectorAll('input[name="ipo-lines"]:checked'),
        ].map((el) => names[Number(el.value)]);
        done(picked);
      };
    });
  });
}

/**
 * Shows a waiting state with Continue and Stop, and ticks on after IPO_TICK_MS.
 * @param {HTMLElement|null} machineEl - None: tick at once.
 * @param {IpoStep} step - The yield suspension.
 * @param {Set<number>} guards - Keypress flags the state tests; shows Continue.
 * @returns {Promise<'tick'|'press'|'stop'>}
 */
function ipoMachineTick(machineEl, step, guards) {
  return new Promise((resolve) => {
    if (!machineEl) return resolve('tick');
    machineEl.hidden = false;
    const name = String(step.name || '').replace(/^%/, '');
    machineEl.innerHTML =
      `<span class="ipo-machine-state">${esc(name)}</span>` +
      (guards && guards.size
        ? ` <button class="btn primary ipo-continue">Continue</button>`
        : '') +
      ` <button class="btn ipo-stop">Stop</button>`;
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      machineEl.hidden = true;
      resolve(v);
    };
    const t = setTimeout(() => done('tick'), IPO_TICK_MS);
    // Hidden tabs throttle setTimeout; the worker clock keeps time.
    if (typeof bmwSleep === 'function')
      bmwSleep(IPO_TICK_MS).then(() => done('tick'));
    const c = machineEl.querySelector('.ipo-continue');
    if (c) c.onclick = () => done('press');
    machineEl.querySelector('.ipo-stop').onclick = () => {
      machineEl.hidden = true;
      done('stop');
    };
  });
}

/** Suggested save-as file name. */
const IPO_SAVE_SUGGESTED = 'fault-memory.txt';

/**
 * INPA's save-as: the system file picker where available, else a name for a download.
 * @param {object} p
 * @param {{filter: string}} step - The 'file' suspension.
 * @returns {Promise<{name: string, handle?: object}|null>} null when cancelled.
 */
async function ipoSaveFilePick(p, step) {
  const suggested = IPO_SAVE_SUGGESTED;
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: suggested,
        types: [{ description: 'Text', accept: { 'text/plain': ['.txt'] } }],
      });
      return { name: handle.name, handle };
    } catch (e) {
      return null; // Cancelled.
    }
  }
  const name = await inputDialog({
    title: 'Save as',
    body: 'File name for the download.',
    kind: 'text',
    example: suggested,
    confirmLabel: 'Save',
  });
  if (name == null || !String(name).trim()) return null;
  return { name: String(name).trim() };
}

/**
 * Writes the script's lines to the chosen file or a download.
 * @param {{name: string, handle?: object}} picked
 * @param {string[]} lines
 * @returns {Promise<void>}
 */
async function ipoSaveFileWrite(picked, lines) {
  const text = lines.join('\r\n') + '\r\n';
  if (picked.handle && typeof picked.handle.createWritable === 'function') {
    const w = await picked.handle.createWritable();
    await w.write(text);
    await w.close();
    return;
  }
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = picked.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ipoPickComponent, ipoPickLines, ipoMachineTick };
}
