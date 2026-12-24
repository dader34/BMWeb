/**
 * @file The Fast flasher rail page: the "Use the fast flasher" setting,
 * full backup and Restore stock bootloader.
 */
/* exported fbFastPageHtml, fbFastWire, fbFastAvailable, fbFastShow, fbFastPaint, fbLocalhost */

function fbFastPageHtml() {
  return `
      <div class="fb-page" id="fb-page-fast" hidden>
        <div class="fb-section">
          <div class="fb-code">FAST FLASHER</div>
          <label class="fb-check"><input type="checkbox" id="fb-set-fast"> Use the fast flasher</label>
        </div>
        ${fbBackupHtml()}
        ${fbOneClickToolsHtml()}
      </div>`;
}

/**
 * Whether the page is served from this machine.
 * @returns {boolean}
 */
function fbLocalhost() {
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

/** Whether the rail offers the page: an identified MS45, MS43 or MS42, or the dev UI. */
function fbFastAvailable() {
  if (fbState.module === 'ms42')
    return (
      !fbMs42Held() &&
      !!(fbState.ms42 && fbState.ms42.identified && fbState.ms42.unlocked)
    );
  if (fbState.module === 'ms43')
    return !!(fbState.ms43 && fbState.ms43.identified && fbState.ms43.unlocked);
  if (fbDevUi()) return true;
  const d = fbState.dme;
  if (!(d && d.identified)) return false;
  // A DME in its flasher stays reachable even when its hardware number could not be read.
  return !!d.ident.inFlasher || fbDmeIsMs45();
}

function fbFastShow() {
  fbFastPaint();
}

/** Repaints the page from the state. */
function fbFastPaint() {
  if (!fbEls['set-fast']) return;
  fbEls['set-fast'].checked = fbFastFlasherWanted();
  fbEls['backup-section'].hidden =
    fbState.module === 'ms43' || fbState.module === 'ms42';
  fbBackupRefresh();
  fbOneClickToolsRefresh();
}
