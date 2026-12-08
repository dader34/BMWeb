/* exported winMaximizable */
// Maximise button for classic Windows-style windows: fullscreen, or fill the
// page where fullscreen is unavailable.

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
  // follow Esc exits
  if (native) {
    const onChange = () => {
      if (!win.isConnected)
        document.removeEventListener('fullscreenchange', onChange);
      else paint();
    };
    document.addEventListener('fullscreenchange', onChange);
  }
  paint();
  win.appendChild(btn);
}
