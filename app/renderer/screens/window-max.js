/* exported winMaximizable */
// Maximise button for classic Windows-style windows: fullscreen, or fill the
// page where fullscreen is unavailable.

/** @type {WeakRef<HTMLElement>[]} windows whose button follows fullscreen */
let winMaxWatched = [];

/**
 * Repaint the buttons of the windows still on the page, and stop listening
 * once none is left.
 * @returns {void}
 */
function winMaxFollow() {
  winMaxWatched = winMaxWatched.filter((ref) => {
    const win = ref.deref();
    if (!win || !win.isConnected) return false;
    win._winMaxPaint();
    return true;
  });
  if (!winMaxWatched.length)
    document.removeEventListener('fullscreenchange', winMaxFollow);
}

/**
 * Add a maximise button; double-clicking the title bar also toggles.
 * @param {HTMLElement} win .t32-win or .wkfp-win
 */
function winMaximizable(win) {
  const btn = document.createElement('button');
  btn.className = 'win-max-btn';
  btn.type = 'button';
  const native = !!(win.requestFullscreen && document.fullscreenEnabled);
  const isMax = () =>
    native
      ? document.fullscreenElement === win
      : win.classList.contains('win-max');
  const paint = () => {
    const max = isMax();
    btn.textContent = max ? '❐' : '□';
    btn.title = max ? 'Restore' : 'Maximize';
    btn.setAttribute('aria-label', btn.title);
  };
  const toggle = () => {
    if (!native) win.classList.toggle('win-max');
    else if (isMax()) document.exitFullscreen().catch(() => {});
    else win.requestFullscreen().catch(() => {});
    paint();
  };
  btn.onclick = toggle;
  const bar = win.querySelector('.t32-titlebar, .wkfp-titlebar');
  if (bar) bar.ondblclick = toggle;
  paint();
  win.appendChild(btn);
  // follow Esc exits; one listener serves every window
  if (native) {
    win._winMaxPaint = paint;
    if (!winMaxWatched.length)
      document.addEventListener('fullscreenchange', winMaxFollow);
    winMaxWatched.push(new WeakRef(win));
  }
}
