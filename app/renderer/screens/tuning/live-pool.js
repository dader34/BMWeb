/**
 * @file Tuning screen, live mode: which single values get RAM of their own
 * when live tune is next installed. An edit to such a value takes effect at
 * once and takes no slot on the ECU; the RAM holds liveTunePatch.POOL_BYTES.
 * The choice is kept in Settings (`liveTunePool`, range starts) and used by
 * Install live tune (Flashing, Custom Options).
 */
/* exported tnLivePoolOpen, tnLivePoolPicked */

/** Settings key for the picked ranges; absent or null means the default. */
const TN_LIVE_POOL_KEY = 'liveTunePool';

/**
 * The ranges picked, or null for the default.
 * @returns {number[]|null}
 */
function tnLivePoolPicked() {
  const v = Settings.get(TN_LIVE_POOL_KEY, null);
  return Array.isArray(v) ? v : null;
}

/**
 * The definition's single values the pool can take: each with the ranges
 * (single-value loads' reads) it needs, their bytes and how often the
 * program reads them. Values something else reads too are left out: they
 * are live only on the breakpoint whatever the pool holds.
 * @returns {Array<{item:XdfItem, starts:number[], bytes:number, rate:number}>}
 */
function tnLivePoolCandidates() {
  const def = tuningState.def;
  if (!def || typeof liveTuneMap === 'undefined') return [];
  const direct = liveTuneMap.direct; // [offset, length, rate], in order
  const out = [];
  for (const item of def.items) {
    if (item.kind !== 'constant' && item.kind !== 'flag') continue;
    let r;
    try {
      r = tnItemByteRange(item);
    } catch (e) {
      r = null;
    }
    if (!r || r.start < TN_CAL_START || r.end > TN_CAL_END) continue;
    const off = r.start - TN_CAL_START;
    const len = r.end - r.start;
    if (tnLiveOverlaps(liveTuneMap.stale, off, len)) continue;
    const hit = direct.filter(([lo, n]) => lo < off + len && off < lo + n);
    if (!hit.length) continue;
    out.push({
      item,
      starts: hit.map(([lo]) => lo),
      bytes: hit.reduce((a, [, n]) => a + n, 0),
      rate: Math.max(...hit.map(([, , rate]) => rate)),
    });
  }
  return out;
}

/**
 * The picker: every candidate with a tick box, the bytes used, and Save,
 * Default and Cancel.
 * @returns {void}
 */
function tnLivePoolOpen() {
  const all = tnLivePoolCandidates();
  if (!all.length) {
    messageDialog({
      title: 'Values with RAM of their own',
      body: '<p>Load the MS45 0044570 definition first.</p>',
    });
    return;
  }
  const size = new Map(liveTuneMap.direct.map(([lo, n]) => [lo, n]));
  const lt = tnLive.lt;
  const onEcu = new Set(lt && lt.singles ? lt.singles.pool.keys() : []);
  const picked = new Set(
    tnLivePoolPicked() ||
      (onEcu.size ? [...onEcu] : liveTunePatch.defaultPool())
  );
  let filter = '';
  const { overlay, close } = openModal(
    `<div class="modal tn-pool-modal" role="dialog" aria-modal="true">
       <div class="modal-title">Values with RAM of their own</div>
       <div class="modal-body">
         <p class="tn-pool-about">An edit to a value picked here takes effect at once, and as many of them as you like can be edited together. The ECU has ${liveTunePatch.POOL_BYTES} bytes for them. The choice takes effect when live tune is next installed (Flashing, Custom Options, Install live tune).</p>
         <div class="tn-pool-bar">
           <input class="tn-pool-find" type="search" placeholder="Find a value" aria-label="Find a value">
           <span class="tn-pool-used"></span>
         </div>
         <div class="tn-pool-list" role="list"></div>
       </div>
       <div class="modal-actions">
         <button class="btn tn-pool-default">Default</button>
         <button class="btn modal-cancel">Cancel</button>
         <button class="btn primary tn-pool-save">Save</button>
       </div>
     </div>`
  );
  const $ = (sel) => overlay.querySelector(sel);
  const used = () => [...picked].reduce((a, lo) => a + (size.get(lo) || 0), 0);
  const paint = () => {
    const bytes = used();
    const over = bytes > liveTunePatch.POOL_BYTES;
    $('.tn-pool-used').textContent =
      `${bytes} of ${liveTunePatch.POOL_BYTES} bytes`;
    $('.tn-pool-used').classList.toggle('over', over);
    $('.tn-pool-save').disabled = over;
    const f = filter.toLowerCase();
    const rows = all
      .filter((c) => !f || (c.item.title || '').toLowerCase().includes(f))
      .sort((a, b) => b.rate - a.rate)
      .slice(0, 400);
    $('.tn-pool-list').innerHTML = rows
      .map((c, i) => {
        const on = c.starts.every((lo) => picked.has(lo));
        const ecu = c.starts.every((lo) => onEcu.has(lo));
        return `<label class="tn-pool-row" role="listitem">
            <input type="checkbox" data-i="${all.indexOf(c)}"${on ? ' checked' : ''}>
            <span class="tn-pool-name">${esc(c.item.title || '(untitled)')}</span>
            <span class="tn-pool-meta">${c.rate ? `${c.rate}/s` : 'rarely read'} · ${c.bytes} B${ecu ? ' · on the ECU now' : ''}</span>
          </label>`;
      })
      .join('');
    for (const box of $('.tn-pool-list').querySelectorAll('input'))
      box.onchange = () => {
        const c = all[+box.dataset.i];
        for (const lo of c.starts)
          if (box.checked) picked.add(lo);
          else picked.delete(lo);
        paint();
      };
  };
  $('.tn-pool-find').oninput = (e) => {
    filter = e.target.value;
    paint();
  };
  $('.tn-pool-default').onclick = () => {
    picked.clear();
    for (const lo of liveTunePatch.defaultPool()) picked.add(lo);
    paint();
  };
  $('.modal-cancel').onclick = () => close();
  $('.tn-pool-save').onclick = () => {
    const def = new Set(liveTunePatch.defaultPool());
    const same =
      def.size === picked.size && [...picked].every((lo) => def.has(lo));
    Settings.set(
      TN_LIVE_POOL_KEY,
      same ? null : [...picked].sort((a, b) => a - b)
    );
    close();
  };
  paint();
}
