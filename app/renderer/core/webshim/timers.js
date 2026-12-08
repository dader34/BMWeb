/**
 * @file A sleep that keeps time in a background tab. First file of
 * core/webshim/, which answers /api/* in the browser and drives the cable.
 */
/* exported bmwSleep */

/**
 * Sleep on a worker timer, which hidden tabs do not throttle; falls back to
 * setTimeout.
 * @type {(ms: number) => Promise<void>}
 */
const bmwSleep = (() => {
  let worker = null;
  let seq = 0;
  const waits = new Map();
  try {
    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined') {
      const src =
        'onmessage=(e)=>{const{id,ms}=e.data;setTimeout(()=>postMessage(id),ms)}';
      worker = new Worker(
        URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))
      );
      worker.onmessage = (e) => {
        const r = waits.get(e.data);
        if (r) {
          waits.delete(e.data);
          r();
        }
      };
      worker.onerror = () => {
        worker = null;
        for (const r of waits.values()) r();
        waits.clear();
      };
    }
  } catch {
    worker = null;
  }
  return (ms) =>
    new Promise((r) => {
      const t = Math.max(0, Number(ms) || 0);
      if (!worker) return setTimeout(r, t);
      const id = ++seq;
      waits.set(id, r);
      worker.postMessage({ id, ms: t });
    });
})();
