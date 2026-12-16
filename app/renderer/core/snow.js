/**
 * @file Falling snow behind the page under the Christmas skin. Starts and
 * stops with the skin; still flakes when the system asks for less motion.
 */

(() => {
  /** Skin the snow belongs to. */
  const SKIN = 'christmas';
  /** Screen area per flake, CSS px². */
  const AREA_PER_FLAKE = 9000;
  /** Most flakes at once. */
  const MAX_FLAKES = 260;
  /** Flake radius range, CSS px. */
  const MIN_R = 0.8;
  const MAX_R = 3;

  /** @type {HTMLCanvasElement|null} */
  let canvas = null;
  /** @type {CanvasRenderingContext2D|null} */
  let ctx = null;
  /** @type {Array<{x: number, y: number, r: number, vy: number, sway: number, phase: number, a: number}>} */
  let flakes = [];
  let frame = 0;
  let last = 0;
  let wide = 0;
  let high = 0;
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  /**
   * A new flake somewhere across the width.
   * @param {boolean} anywhere - Start at any height, not just above the top.
   * @returns {{x: number, y: number, r: number, vy: number, sway: number, phase: number, a: number}}
   */
  function flake(anywhere) {
    const r = MIN_R + Math.random() ** 2 * (MAX_R - MIN_R);
    return {
      x: Math.random() * wide,
      y: anywhere ? Math.random() * high : -r * 2,
      r,
      // bigger flakes are nearer, so they fall faster
      vy: 18 + r * 14 + Math.random() * 10,
      sway: 8 + Math.random() * 18,
      phase: Math.random() * Math.PI * 2,
      a: 0.35 + (r / MAX_R) * 0.55,
    };
  }

  /** Match the canvas to the window and keep a flake count to suit it. */
  function fit() {
    const dpr = window.devicePixelRatio || 1;
    wide = window.innerWidth;
    high = window.innerHeight;
    canvas.width = Math.round(wide * dpr);
    canvas.height = Math.round(high * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const want = Math.min(
      MAX_FLAKES,
      Math.round((wide * high) / AREA_PER_FLAKE)
    );
    while (flakes.length < want) flakes.push(flake(true));
    flakes.length = want;
    if (still.matches) draw();
  }

  /** Paint every flake where it is. */
  function draw() {
    ctx.clearRect(0, 0, wide, high);
    ctx.fillStyle = '#fff';
    for (const f of flakes) {
      ctx.globalAlpha = f.a;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /**
   * Move the flakes on and paint them.
   * @param {number} now - Frame time, ms.
   */
  function step(now) {
    // a long gap (hidden tab) moves nothing rather than jumping
    const dt = Math.min(0.05, (now - (last || now)) / 1000);
    last = now;
    const t = now / 1000;
    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i];
      f.y += f.vy * dt;
      f.x += Math.cos(t * 0.8 + f.phase) * f.sway * dt;
      if (f.y - f.r > high) flakes[i] = flake(false);
      else if (f.x < -10) f.x = wide + 10;
      else if (f.x > wide + 10) f.x = -10;
    }
    draw();
    frame = requestAnimationFrame(step);
  }

  /** Put the snow layer in and set it going. */
  function start() {
    if (canvas) return;
    canvas = document.createElement('canvas');
    canvas.id = 'snow';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.prepend(canvas);
    ctx = canvas.getContext('2d');
    flakes = [];
    fit();
    window.addEventListener('resize', fit);
    if (!still.matches) frame = requestAnimationFrame(step);
  }

  /** Take the snow layer out. */
  function stop() {
    if (!canvas) return;
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', fit);
    canvas.remove();
    canvas = null;
    ctx = null;
    flakes = [];
    last = 0;
  }

  /** Snow on exactly when the Christmas skin is. */
  function sync() {
    if (!document.body) return;
    if (document.documentElement.getAttribute('data-theme') === SKIN) start();
    else stop();
  }

  new MutationObserver(sync).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  still.addEventListener('change', () => {
    if (!canvas) return;
    stop();
    sync();
  });
  if (document.body) sync();
  else document.addEventListener('DOMContentLoaded', sync);
})();
