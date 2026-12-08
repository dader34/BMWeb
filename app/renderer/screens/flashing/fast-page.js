/**
 * @file The Fast flasher rail page: the "Use the fast flasher" setting,
 * full backup, Restore stock bootloader and, on localhost, the GS20 relay test.
 */
/* exported fbFastPageHtml, fbFastWire, fbFastAvailable, fbFastShow, fbFastPaint */

function fbFastPageHtml() {
  return `
      <div class="fb-page" id="fb-page-fast" hidden>
        <div class="fb-section">
          <div class="fb-code">FAST FLASHER</div>
          <label class="fb-check"><input type="checkbox" id="fb-set-fast"> Use the fast flasher</label>
          <div class="fb-faint" id="fb-fast-route"></div>
        </div>
        ${fbBackupHtml()}
        ${fbOneClickToolsHtml()}
        ${fbRelayAllowed() ? `${fbRelayHtml()}` : ''}
      </div>`;
}

/**
 * Whether to show the GS20 relay test (localhost only).
 * @returns {boolean}
 */
function fbRelayAllowed() {
  if (typeof location === 'undefined') return false;
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname);
}

function fbFastWire() {
  fbEls['set-fast'].checked = fbFastFlasherWanted();
  fbEls['set-fast'].onchange = () => {
    Settings.set('flashUseFastFlasher', fbEls['set-fast'].checked);
    fbRefreshAll();
  };
}

/** Whether the rail offers the page: an identified MS45, or the dev UI. */
function fbFastAvailable() {
  if (fbDevUi()) return true;
  const d = fbState.dme;
  if (!(d && d.identified && fbDmeIsMs45())) return false;
  if (d.ident.inFlasher) return true;
  return true;
}

function fbFastShow() {
  fbFastPaint();
}

/** Repaints the page from the state. */
function fbFastPaint() {
  if (!fbEls['set-fast']) return;
  fbEls['set-fast'].checked = fbFastFlasherWanted();
  const d = fbState.dme;
  fbEls['fast-route'].textContent =
    d && d.identified && fbDmeUseFastFlasher()
      ? 'Now: Read DME, Flash Tune and Flash Program use the fast flasher.'
      : '';
  fbBackupRefresh();
  fbOneClickToolsRefresh();
  if (fbRelayAllowed()) fbRelayRefresh();
}
