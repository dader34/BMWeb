/**
 * @file Data logging's chart grid: one canvas per series on a shared time
 * axis and cursor. Colours come from the theme's CSS variables.
 */

/* exported LOG_WINDOWS, logChartColors, logNiceScale, LogChartGrid */

/**
 * The selectable time windows.
 * @type {Array<{ms: number, label: string}>}
 */
const LOG_WINDOWS = [
  { ms: 30 * 1000, label: '30 s' },
  { ms: 2 * 60 * 1000, label: '2 min' },
  { ms: 10 * 60 * 1000, label: '10 min' },
];

/**
 * The theme's colours, resolved now for canvas use.
 * @param {HTMLElement} [el] - defaults to <html>
 * @returns {{ink: string, dim: string, faint: string, line: string, accent: string, panel: string}}
 */
function logChartColors(el) {
  const target =
    el || (typeof document !== 'undefined' ? document.documentElement : null);
  const cs =
    target && typeof getComputedStyle === 'function'
      ? getComputedStyle(target)
      : null;
  /**
   * One CSS variable, or the fallback.
   * @param {string} name
   * @param {string} fallback
   * @returns {string}
   */
  const tok = (name, fallback) => {
    const v = cs ? cs.getPropertyValue(name).trim() : '';
    return v || fallback;
  };
  return {
    ink: tok('--ink', '#ffffff'),
    dim: tok('--ink-dim', '#d6ecff'),
    faint: tok('--ink-faint', '#a9cdef'),
    line: tok('--line', 'rgba(255,255,255,0.35)'),
    accent: tok('--amber', '#aaff00'),
    panel: tok('--panel', 'rgba(255,255,255,0.14)'),
  };
}

/**
 * An axis range: the data's span, padded, never zero-height.
 * @param {number} min
 * @param {number} max
 * @returns {{lo: number, hi: number}}
 */
function logNiceScale(min, max) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 1 };
  if (max === min) {
    const pad = Math.abs(min) > 1 ? Math.abs(min) * 0.05 : 0.5;
    return { lo: min - pad, hi: max + pad };
  }
  const pad = (max - min) * 0.1;
  return { lo: min - pad, hi: max + pad };
}

/** The grid of charts and their shared cursor. */
class LogChartGrid {
  /**
   * @param {HTMLElement} host
   * @param {LogStore} store - the samples to draw
   */
  constructor(host, store) {
    /** @type {HTMLElement} */
    this.host = host;
    /** @type {LogStore} */
    this.store = store;
    /** @type {number} The visible window in ms. */
    this.windowMs = LOG_WINDOWS[0].ms;
    /** @type {Map<string, {wrap: HTMLElement, canvas: HTMLCanvasElement, head: HTMLElement, read: HTMLElement}>} */
    this.cards = new Map();
    /** @type {number|null} The cursor's instant in ms; null when not hovering. */
    this.cursorT = null;
    this.cursorFrac = null;
    /** @type {number} The store revision last drawn. */
    this._drawn = -1;
    /** @type {number|null} */
    this._raf = null;
    /** @type {boolean} Whether the run is live. */
    this.live = false;
    /**
     * Called with a series id when its remove button is pressed.
     * @type {((id: string) => void)|null}
     */
    this.onRemove = null;
    /** @type {{ink: string, dim: string, faint: string, line: string, accent: string, panel: string}} */
    this.colors = logChartColors();
    /**
     * Reduced motion: slower updates.
     * @type {boolean}
     */
    this.reduceMotion =
      typeof matchMedia === 'function' &&
      matchMedia('(prefers-reduced-motion: reduce)').matches;
    /** @type {number} Last draw time, for the reduced-motion throttle. */
    this._lastDraw = 0;
    this._onResize = () => {
      this._drawn = -1;
      this.draw();
    };
    if (typeof window !== 'undefined')
      window.addEventListener('resize', this._onResize);
  }

  /**
   * Build one card per series.
   * @returns {void}
   */
  build() {
    this.host.innerHTML = '';
    this.cards.clear();
    const ids = [...this.store.meta.keys()];
    if (!ids.length) {
      this.host.innerHTML =
        '<div class="empty"><div>No keys selected yet.</div></div>';
      return;
    }
    for (const id of ids) {
      const meta = this.store.meta.get(id);
      const wrap = document.createElement('div');
      wrap.className = 'log-chart';
      wrap.innerHTML = `
        <div class="log-chart-head">
          <span class="log-chart-title">${esc(meta.label)}</span>
          <span class="log-chart-sub">${esc(meta.sgbd)} · ${esc(meta.job)}</span>
        </div>
        <button type="button" class="log-chart-del" title="Stop logging this reading" aria-label="Remove">×</button>
        <div class="log-chart-read"><span class="log-now">—</span></div>
        <canvas class="log-canvas"></canvas>`;
      wrap.querySelector('.log-chart-del').onclick = () => {
        if (this.onRemove) this.onRemove(id);
      };
      this.host.appendChild(wrap);
      this.cards.set(id, {
        wrap,
        canvas: wrap.querySelector('canvas'),
        head: wrap.querySelector('.log-chart-head'),
        read: wrap.querySelector('.log-chart-read'),
      });
      this._wireCursor(wrap.querySelector('canvas'));
    }
    this._drawn = -1;
  }

  /**
   * Let a pointer over this chart set the shared cursor.
   * @param {HTMLCanvasElement} canvas
   * @returns {void}
   */
  _wireCursor(canvas) {
    // store a fraction, not a time: the window slides while logging
    const toFrac = (ev) => {
      const r = canvas.getBoundingClientRect();
      return Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    };
    canvas.addEventListener('pointermove', (ev) => {
      this.cursorFrac = toFrac(ev);
      this._drawn = -1;
      this.draw();
    });
    canvas.addEventListener('pointerleave', () => {
      this.cursorFrac = null;
      this.cursorT = null;
      this._drawn = -1;
      this.draw();
    });
  }

  /**
   * The visible time span, ending now while live, else at the last sample.
   * @returns {{from: number, to: number}}
   */
  range() {
    const span = this.store.span();
    const to = this.live ? Date.now() : span ? span.to : Date.now();
    return { from: to - this.windowMs, to };
  }

  /**
   * Redraw on the next frame.
   * @returns {void}
   */
  schedule() {
    if (this._raf != null) return;
    const run = () => {
      this._raf = null;
      this.draw();
    };
    this._raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(run)
        : setTimeout(run, 16);
  }

  /**
   * Draw every chart, unless nothing has changed since the last frame.
   * @returns {void}
   */
  draw() {
    // a live window slides, so it always redraws
    if (!this.live && this._drawn === this.store.revision) return;
    if (this.reduceMotion && this.live) {
      const now = Date.now();
      if (now - this._lastDraw < 500) return;
      this._lastDraw = now;
    }
    this._drawn = this.store.revision;
    const { from, to } = this.range();
    this.cursorT =
      this.cursorFrac == null ? null : from + this.cursorFrac * (to - from);
    for (const [id, card] of this.cards) {
      const ring = this.store.series.get(id);
      if (ring) this._drawOne(card, ring, from, to);
    }
  }

  /**
   * Draw one chart and update its readout.
   * @param {{canvas: HTMLCanvasElement, read: HTMLElement}} card
   * @param {LogRing} ring - its samples
   * @param {number} from - window start
   * @param {number} to - window end
   * @returns {void}
   */
  _drawOne(card, ring, from, to) {
    const canvas = card.canvas;
    const cssW = canvas.clientWidth || 240;
    const cssH = canvas.clientHeight || 120;
    const dpr =
      typeof devicePixelRatio === 'number' && devicePixelRatio > 0
        ? Math.min(devicePixelRatio, 2)
        : 1;
    if (canvas.width !== Math.round(cssW * dpr))
      canvas.width = Math.round(cssW * dpr);
    if (canvas.height !== Math.round(cssH * dpr))
      canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const c = this.colors;
    const stats = ring.stats(from, to);
    const unit = ring.unit ? ` ${ring.unit}` : '';

    // frame, even when empty
    ctx.strokeStyle = c.line;
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, cssW - 1, cssH - 1);
    if (!stats) {
      ctx.fillStyle = c.faint;
      ctx.font = '11px ui-monospace, monospace';
      ctx.fillText('waiting…', 8, cssH / 2);
      card.read.innerHTML = '<span class="log-now">—</span>';
      return;
    }

    const { lo, hi } = logNiceScale(stats.min, stats.max);
    const x = (t) => ((t - from) / (to - from)) * cssW;
    const y = (v) => cssH - ((v - lo) / (hi - lo)) * cssH;

    // min/max guides
    ctx.strokeStyle = c.line;
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.moveTo(0, y(stats.max));
    ctx.lineTo(cssW, y(stats.max));
    ctx.moveTo(0, y(stats.min));
    ctx.lineTo(cssW, y(stats.min));
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < ring.t.length; i++) {
      const t = ring.t[i];
      if (t < from || t > to) continue;
      const px = x(t);
      const py = y(ring.v[i]);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // axis extremes, inside the frame
    ctx.fillStyle = c.faint;
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText(this._fmt(hi), 4, 11);
    ctx.fillText(this._fmt(lo), 4, cssH - 4);

    let cursorVal = null;
    if (this.cursorT != null && this.cursorT >= from && this.cursorT <= to) {
      const cx = x(this.cursorT);
      ctx.strokeStyle = c.ink;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, cssH);
      ctx.stroke();
      ctx.globalAlpha = 1;
      cursorVal = ring.at(this.cursorT, Math.max(2000, this.windowMs / 50));
      if (cursorVal != null) {
        ctx.fillStyle = c.ink;
        ctx.beginPath();
        ctx.arc(cx, y(cursorVal), 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const shown = cursorVal != null ? cursorVal : stats.last;
    const html =
      `<span class="log-now">${esc(this._fmt(shown))}${esc(unit)}</span>` +
      `<span class="log-range">min ${esc(this._fmt(stats.min))} · ` +
      `max ${esc(this._fmt(stats.max))}</span>`;
    if (card.readHtml !== html) {
      card.readHtml = html;
      card.read.innerHTML = html;
    }
  }

  /**
   * Format a value for a readout, precision by magnitude.
   * @param {number} v
   * @returns {string}
   */
  _fmt(v) {
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1000) return v.toFixed(0);
    if (a >= 10) return v.toFixed(1);
    if (a >= 1) return v.toFixed(2);
    return v.toFixed(3);
  }

  /**
   * Change the visible window.
   * @param {number} ms
   * @returns {void}
   */
  setWindow(ms) {
    this.windowMs = ms;
    this._drawn = -1;
    this.draw();
  }

  /**
   * Re-read the theme's colours and redraw.
   * @returns {void}
   */
  refreshTheme() {
    this.colors = logChartColors();
    this._drawn = -1;
    this.draw();
  }

  /**
   * Drop the resize listener and any pending frame.
   * @returns {void}
   */
  destroy() {
    if (typeof window !== 'undefined')
      window.removeEventListener('resize', this._onResize);
    if (this._raf != null) {
      if (typeof cancelAnimationFrame === 'function')
        cancelAnimationFrame(this._raf);
      else clearTimeout(this._raf);
      this._raf = null;
    }
  }
}

// for node tests
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { LOG_WINDOWS, logChartColors, logNiceScale, LogChartGrid };
}
