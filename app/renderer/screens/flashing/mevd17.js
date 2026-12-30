// MEVD17.2.G side of the DME in Flashing: identified over an ENET cable, then
// its calibration read through the DME's own memory read. Read only.
/* exported fbMevd17FreshState, fbMevd17PanelHtml, fbMevd17Wire, fbMevd17Refresh, fbMevd17OnEnet, fbMevd17Identify */

/** @returns {Object} A fresh MEVD17.2.G state. */
function fbMevd17FreshState() {
  return {
    identified: false,
    ident: {
      vin: '',
      hardware: '',
      bootloader: '',
      program: '',
      calibration: '',
    },
  };
}

/** @returns {string} The MEVD17.2.G panel's markup. */
function fbMevd17PanelHtml() {
  return `
    <div class="fb-panel" id="fb-mevd17-panel" hidden>
      <button class="btn fb-wide" id="fb-mevd17-read" disabled>Read Tune</button>
    </div>`;
}

function fbMevd17Wire() {
  fbEls['mevd17-read'].onclick = () => fbMevd17Guard('Read Tune', fbMevd17Read);
}

/** Updates the MEVD17.2.G controls from the state. */
function fbMevd17Refresh() {
  const m = fbState.mevd17;
  if (!m || !fbEls['mevd17-panel']) return;
  fbEls['mevd17-read'].disabled = !m.identified;
}

/** Whether the cable is the car's Ethernet port. */
function fbMevd17OnEnet() {
  return (
    !fbOnSharedCar() &&
    webBus.connected &&
    !!webBus.port &&
    webBus.port.device === 'enet'
  );
}

/**
 * Runs an action with the cable checked and errors shown.
 * @param {string} title
 * @param {() => Promise<void>} fn
 */
async function fbMevd17Guard(title, fn) {
  if (fbState.running) return;
  if (!(await fbEnsureCable())) return;
  fbBusy(true);
  try {
    await fn();
  } catch (e) {
    await fbMessage(fbDescribeError(e), title);
  } finally {
    fbBusy(false);
    fbProgress(0);
    fbRefreshAll();
  }
}

/** Identifies the DME on the ENET cable and opens its tools for a MEVD17.2.G. */
async function fbMevd17Identify() {
  const info = await mevd17.identify({ onTrace: (t) => flashLog.trace(t) });
  if (!info.supported) {
    fbState.mevd17 = fbMevd17FreshState();
    fbSetEcuBox(`DME ${info.bootloader}  ·  ${info.vin || 'no VIN'}`);
    fbSetStatus('This DME is not supported');
    fbRefreshAll();
    return;
  }
  fbState.module = 'mevd17';
  fbState.mevd17 = {
    ...fbMevd17FreshState(),
    identified: true,
    ident: info,
  };
  fbSetEcuBox(`MEVD17.2.G  ·  ${info.vin || 'no VIN'}`);
  fbSetStatus('Identified a MEVD17.2.G');
  fbLog(
    `MEVD17.2.G identified: hardware ${info.hardware}, bootloader ${info.bootloader}`
  );
  fbLog(`Program ${info.program}, calibration ${info.calibration}`);
  fbRefreshAll();
}

/** Reads the calibration and saves it as a 512 KB tune file. */
async function fbMevd17Read() {
  const m = fbState.mevd17;
  await fbSessionStart('read-dme', { vin: m.ident.vin, module: 'MEVD17.2.G' });
  try {
    flashLog.note(
      `DME MEVD17.2.G / bootloader ${m.ident.bootloader} / program ${m.ident.program} / calibration ${m.ident.calibration} / tune`
    );
    fbSetStatus('Reading parameters');
    let shown = -1;
    const data = await mevd17.readCalibration({
      onBytes: (n, of) => {
        const p = Math.floor((n * 100) / of);
        if (p === shown) return;
        shown = p;
        fbProgress(p);
        fbSetStatusInPlace(`${p}%`);
      },
      onTrace: (t) => flashLog.trace(t),
    });
    flashLog.outcome('ok');
    fbSaveBytes(`${m.ident.vin}_MEVD172G.bin`, data);
    fbSetStatus(`Saved the tune (${data.length} bytes)`);
  } catch (e) {
    flashLog.outcome('failed');
    fbSetStatus(`Read failed: ${(e && e.message) || e}`);
    throw e;
  } finally {
    await fbSessionStop();
  }
}
