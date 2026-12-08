// The Fast flasher page's GS20 relay section: adds the relay payload to the
// DME's program so the DME services the transmission over PT-CAN, then
// reads the verdict over the K-line. Probe mode only stages and reads back.
// The DME keeps the relay program until "Restore stock program".
/* exported fbRelayHtml, fbRelayRefresh */

// {flash, mpc}: the stock pair read during a run, the restore source.
let fbRelaySaved = null;

/** The section's markup. */
function fbRelayHtml() {
  return `
      <div class="fb-section" id="fb-relay-section">
        <div class="fb-code">GS20 RELAY</div>
        <div class="fb-row">
          <button class="btn danger" id="fb-relay-run" disabled
            title="Reads the DME's own program, adds the relay payload and flashes it back. The DME then services the transmission alone over the car's PT-CAN -- no CAN hardware on this side.">Run the ${relayBlob.mode === 'probe' ? 'safe probe' : 'relay test'}</button>
          <button class="btn" id="fb-relay-again" disabled
            title="Reads the verdict block again over the K-line.">Read the verdict</button>
          <button class="btn" id="fb-relay-restore" disabled
            title="Flashes the stock pair (as read during the run) back -- takes the relay payload out of the DME.">Restore stock program</button>
        </div>
        <div class="fb-faint" id="fb-relay-reason"></div>
        <div class="fb-faint" id="fb-relay-result" hidden></div>
      </div>`;
}

/** Wires the buttons once and enables them from the state. */
function fbRelayRefresh() {
  if (!fbEls['relay-section']) return;
  if (!fbEls['relay-run'].dataset.wired) {
    fbEls['relay-run'].dataset.wired = '1';
    fbEls['relay-run'].onclick = () => fbDmeGuard('GS20 relay', fbRelayRun);
    fbEls['relay-again'].dataset.wired = '1';
    fbEls['relay-again'].onclick = () => fbDmeGuard('GS20 relay', fbRelayAgain);
    fbEls['relay-restore'].dataset.wired = '1';
    fbEls['relay-restore'].onclick = () =>
      fbDmeGuard('GS20 relay', fbRelayRestore);
  }
  const d = fbState.dme;
  const why = fbRelayGateWhy();
  fbEls['relay-run'].disabled = !!why || !!fbState.running;
  fbEls['relay-again'].disabled =
    !d || !d.identified || !webBus.port || !!fbState.running;
  fbEls['relay-restore'].disabled = !fbRelaySaved || !!fbState.running;
  fbEls['relay-reason'].textContent =
    why ||
    (relayBlob.mode === 'probe'
      ? 'Ready (SAFE PROBE): same staging, then readbacks only -- no redirect, nothing that can disturb the transmission. Says whether the RAM span held on the real box.'
      : "Ready: reads the DME's own program, adds the payload, flashes back. The DME services the transmission alone (seconds, minutes if it dawdles); the verdict is read over the K-line.");
}

/** Why the relay test cannot run, or null. */
function fbRelayGateWhy() {
  const d = fbState.dme;
  if (!d || !d.identified) return 'Identify the DME first.';
  if (!fbDmeIsMs451())
    return 'The relay payload is built and proven for the MS45.1 only.';
  if (typeof webBus === 'undefined' || !webBus.port)
    return 'Needs a cable (a Web Serial port or a gateway).';
  if (
    typeof relayBlob === 'undefined' ||
    typeof relayPatchPair !== 'function' ||
    typeof relayReadState !== 'function' ||
    typeof oneClick === 'undefined'
  )
    return 'The relay client is not loaded in this build.';
  return null;
}

/** Reads the program, adds the payload, flashes it and reads the verdict. */
async function fbRelayRun() {
  const d = fbState.dme;
  const why = fbRelayGateWhy();
  if (why) {
    await fbMessage(why, 'GS20 relay');
    return;
  }
  const probeMode = relayBlob.mode === 'probe';
  const go = await fbConfirm(
    probeMode
      ? 'Start the SAFE PROBE? Same staging as the relay test, then readbacks only -- NO redirect, so nothing can disturb the transmission (its own firmware runs throughout). The last readback says why the full service died on this car: the staged word intact = the RAM span held (the killer is the redirect step); changed = the span did not hold on the real box.'
      : 'Start the relay test? This will read your program and patch it. If the monitor hears nothing for about a minute it now resets the transmission by itself -- even a healthy run reboots the box shortly after the verdict; that is the deadline doing its job, and any clicking stops on its own.',
    probeMode ? 'GS20 relay safe probe' : 'GS20 relay'
  );
  if (!go) {
    flashLog.note('GS20 relay not confirmed: nothing was sent');
    return;
  }
  fbRelayLastText('');
  let flashed = false;
  // Read the stock pair only once; a rerun would read the half-written one.
  let stock = null;
  await fbDmeFastFlash({
    title: 'GS20 relay',
    operation: 'gs20-relay',
    what: 'program',
    confirmed: true,
    note: `DME ${d.ident.hwRef} / prog ${d.ident.progRef} / GS20 relay ${probeMode ? 'safe probe' : 'service'} (no CAN from this side)`,
    prepare: async () => {
      // A DME already in its fast flasher is entered by HELLO.
      if (fbState.dme.ident && fbState.dme.ident.inFlasher) {
        flashLog.note(
          'GS20 relay: the DME is in its fast flasher; entering it by HELLO, no one-click'
        );
        return {};
      }
      await fbDmeOneClickInto('GS20 relay');
      return {};
    },
    push: async (client, cb) => {
      if (!stock) {
        cb.stage('Reading the external flash');
        const ext = await fastFlashWire.readArea(client, 0, 0x100000, (n) =>
          cb.progress(Math.floor((n * 40) / 0x100000))
        );
        cb.stage('Reading the MPC');
        const internal = await fastFlashWire.readArea(
          client,
          fastFlashWire.MPC_WINDOW,
          MS45_MPC_LENGTH,
          (n) => cb.progress(40 + Math.floor((n * 15) / MS45_MPC_LENGTH))
        );
        stock = { flash: ext, mpc: internal };
        fbRelaySaved = stock;
        fbDmeSaveRead(ext, internal);
      }
      const { flash, mpc } = stock;
      cb.stage('Adding the relay payload');
      const patched = relayPatchPair(flash, mpc);
      const chip = fbDmeChipImage(patched.flash, patched.mpc, true);
      cb.stage('Flashing the relay program');
      const r = await fastFlashWire.pushProgram(
        client,
        chip,
        {
          ...cb,
          progress: (p) => cb.progress(55 + Math.floor((p * 45) / 100)),
        },
        {
          mpc: patched.mpc,
          pagesets: true,
          block0InSets: fbDmeBlock0InSets(),
        }
      );
      flashed = true;
      return {
        ...r,
        summary: 'the relay program is on; the DME reboots into it',
      };
    },
    after: async () => {},
  });
  if (!flashed) return;
  fbRelayRefresh();
  await fbRelayShowVerdict('GS20 relay');
}

/** Reads the verdict again. */
async function fbRelayAgain() {
  const d = fbState.dme;
  if (!d || !d.identified || !webBus.port) return;
  await fbRelayShowVerdict('GS20 relay verdict');
}

/**
 * Polls the verdict block over the K-line and shows it. Do not claim the bus here.
 * @param {string} title
 */
async function fbRelayShowVerdict(title) {
  fbSetStatus('Reading the GS20 relay verdict');
  webDropSession(MS45_SGBD);
  const sender = ms45LiveTuneSender({});
  const { state: s, attempts, lastWhy } = await relayAwaitVerdict(sender);
  if (!s) {
    fbSetStatus('GS20 relay: no verdict read');
    flashLog.note(
      `GS20 relay: no verdict read after ${attempts} attempts -- last: ${lastWhy}`
    );
    fbRelayLastText(
      `No verdict read (${attempts} attempts).\nLast attempt: ${lastWhy}`
    );
    return;
  }
  const text = fbRelayVerdictText(s);
  fbRelayLastText(text);
  flashLog.note(`GS20 relay verdict: ${text.split('\n').join('; ')}`);
  const v = s.magic === relayBlob.magic ? relayVerdict(s).ok : false;
  const probeMode = relayBlob.mode === 'probe';
  await fbMessage(
    text +
      (v
        ? probeMode
          ? '\n\nThe staged payload is RAM-only: ignition off clears it. Restore the DME with the button below when done.'
          : "\n\nThe transmission's monitor is RAM-only: ignition off clears it. Restore the DME with the button below when done."
        : ''),
    title
  );
}

/** The verdict block as text, with pass or fail. */
function fbRelayVerdictText(s) {
  if (s.magic !== relayBlob.magic)
    return (
      `No relay state at 0x${relayBlob.state.toString(16)} ` +
      `(magic 0x${s.magic.toString(16)}): the DME is not running the relay program.`
    );
  const v = relayVerdict(s);
  const phase = s.phase === 2 ? 'done' : s.phase === 1 ? 'waiting' : 'sending';
  const last = s.last.map((x) => x.toString(16).padStart(2, '0')).join(' ');
  return (
    `step ${s.step}/${relayBlob.steps}, ${phase}, ${s.replies} answered, ` +
    `${s.good} acked, digest 0x${s.digest.toString(16)}\n` +
    `last answer: ${last}\n${v.note}\n` +
    (v.ok
      ? 'VERDICT: PASS'
      : `VERDICT: FAIL (${v.checks
          .filter((c) => !c.ok)
          .map((c) => c.what)
          .join(', ')})`)
  );
}

function fbRelayLastText(text) {
  const el = fbEls['relay-result'];
  if (!el) return;
  el.hidden = !text;
  el.textContent = text;
}

/** Flashes back the stock pair read during the run. */
async function fbRelayRestore() {
  const saved = fbRelaySaved;
  if (!saved) return;
  const go = await fbConfirm(
    'Restore stock program\n\n' +
      'Flashes the pair as read during the relay run back into the DME -- ' +
      'the relay payload and its hook word revert, everything else is ' +
      'already what the DME carries. Only the differing blocks are written.\n\n' +
      'Keep the ignition on and the cable plugged in until it has finished.\n\n' +
      'Restore the stock program?',
    'GS20 relay'
  );
  if (!go) {
    flashLog.note('GS20 relay restore not confirmed: nothing was sent');
    return;
  }
  let done = false;
  await fbDmeFastFlash({
    title: 'GS20 relay restore',
    operation: 'gs20-relay-restore',
    what: 'program',
    confirmed: true,
    note: `DME ${fbState.dme.ident.hwRef} / restore the stock program after the relay test`,
    prepare: async () => {
      if (fbState.dme.ident && fbState.dme.ident.inFlasher) {
        flashLog.note(
          'GS20 relay restore: the DME is in its fast flasher; entering it by HELLO, no one-click'
        );
        return {};
      }
      await fbDmeOneClickInto('GS20 relay restore');
      return {};
    },
    push: async (client, cb) => {
      cb.stage('Signing the stock pair');
      const chip = fbDmeChipImage(saved.flash, saved.mpc, true);
      cb.stage('Flashing the stock program');
      const r = await fastFlashWire.pushProgram(
        client,
        chip,
        { ...cb, progress: (p) => cb.progress(p) },
        { mpc: saved.mpc, pagesets: true, block0InSets: fbDmeBlock0InSets() }
      );
      done = true;
      return r;
    },
    after: async () => {},
  });
  if (done) {
    fbRelaySaved = null;
    fbRelayLastText('');
    fbSetStatus('GS20 relay restore: the DME is back on its stock program');
    flashLog.note('GS20 relay restore: the stock program is back');
  }
  fbRelayRefresh();
}
