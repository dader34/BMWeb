/** @file ISTA shell: ISTA's wiring documents (index, bodies, designators) for test modules. */

/* exported istaAblDocHtml, istaWiringDocHtml, istaWiringForDesignator, istaOrderWords, istaWiringBindDesignators, istaOpenPlanNote */

/** @type {Map<string, object|null>} chassis -> wiring index */
const istaWiringIndexes = new Map();

/** @type {Map<string, object|null>} chassis + shard -> bodies */
const istaWiringBodies = new Map();

/**
 * Fetch one wiring file: the car's bundle, then local, then the dataset.
 * @param {string} rel - path under data/ista/wiring/
 * @returns {Promise<Response|null>}
 */
async function istaWiringFetch(rel) {
  const cut = String(rel || '').indexOf('/');
  if (cut > 0 && typeof istaBundleFile === 'function') {
    const hit = await istaBundleFile(
      rel.slice(0, cut),
      `wiring/${rel.slice(cut + 1)}`
    );
    if (hit) return hit;
  }
  const base = typeof WEB_BASE === 'string' && WEB_BASE ? WEB_BASE : '.';
  const real =
    typeof webRealFetch === 'function'
      ? webRealFetch
      : window.fetch.bind(window);
  for (const u of [
    `${base}/data/ista/wiring/${rel}`,
    ...hfUrls(`ista/wiring/${rel}`).slice(1),
  ]) {
    try {
      const r = await real(u);
      if (r && r.ok) return r;
    } catch (e) {
      /* try the next source */
    }
  }
  return null;
}

/**
 * A chassis's wiring index, cached for the session.
 * @param {string} chassis - development code
 * @returns {Promise<object|null>}
 */
async function istaWiringIndex(chassis) {
  const code = String(chassis || '').toUpperCase();
  if (!code) return null;
  if (istaWiringIndexes.has(code)) return istaWiringIndexes.get(code);
  const out = await istaProbe(async () => {
    const r = await istaWiringFetch(`${code}/index.json`);
    return r ? r.json() : null;
  });
  istaWiringIndexes.set(code, out || null);
  return out || null;
}

/**
 * Every linked document of the pane's kind, in link order.
 * @param {object[]} documents - the row's linked documents
 * @param {string} label - the pane's label
 * @returns {object[]}
 */
function istaWiringPicks(documents, label) {
  if (documents && !Array.isArray(documents)) return [];
  const want = /Wiring/i.test(label) ? 'diagram' : 'function';
  return (documents || []).filter((d) => d && d.type === want);
}

/**
 * A document pane's HTML from the module's own links, by id, never by title.
 * @param {object} doc - the module's document request
 * @param {string} label - the pane
 * @param {string} chassis - development code
 * @param {object[]} documents - the module's linked documents
 * @returns {Promise<string|null>}
 */
async function istaAblDocHtml(doc, label, chassis, documents) {
  if (!doc) return null;
  // the first link that can be drawn
  for (const hit of istaWiringPicks(documents, label)) {
    const html = await istaWiringDocHtml(chassis, hit.id);
    if (html) return html;
  }
  return null;
}

/**
 * One wiring document's HTML by document id.
 * @param {string} chassis - development code
 * @param {number|string} id
 * @returns {Promise<string|null>}
 */
async function istaWiringDocHtml(chassis, id) {
  const code = String(chassis || '').toUpperCase();
  const index = await istaWiringIndex(code);
  const row = ((index && index.documents) || []).find(
    (d) => String(d.id) === String(id)
  );
  if (!row) return null;
  if (row.type === 'diagram') {
    const svg = await istaProbe(async () => {
      const r = await istaWiringFetch(`${code}/svg/${row.id}.svgz`);
      if (!r || typeof fflate === 'undefined') return null;
      const bytes = new Uint8Array(await r.arrayBuffer());
      return new TextDecoder('utf-8').decode(fflate.gunzipSync(bytes));
    });
    if (!svg) return null;
    return (
      `<div class="irabl-doct">${esc(row.title || row.identifier)}</div>` +
      `<div class="irabl-svg">${svg}</div>`
    );
  }
  const key = `${code}/${row.shard}`;
  if (!istaWiringBodies.has(key)) {
    const body = await istaProbe(async () => {
      const r = await istaWiringFetch(`${code}/body/${row.shard}.json`);
      return r ? r.json() : null;
    });
    istaWiringBodies.set(key, body || null);
  }
  const shard = istaWiringBodies.get(key);
  const blocks = shard && shard[String(row.id)];
  if (!blocks || !blocks.length) return null;
  return (
    `<div class="irabl-doct">${esc(row.title || row.identifier)}</div>` +
    `<div class="irabl-doc">${istaWiringBlocks(blocks)}</div>`
  );
}

/** Length past which a joined paragraph is split at a sentence end. */
const ISTA_DOC_PARA = 400;

/**
 * Join consecutive text blocks into paragraphs.
 * @param {object[]} blocks - the stored body
 * @returns {object[]} with text runs merged
 */
function istaWiringRuns(blocks) {
  const out = [];
  let run = null;
  for (const b of blocks || []) {
    if (!b) continue;
    if (b.kind && b.kind !== 'text') {
      run = null;
      out.push(b);
      continue;
    }
    const t = String(b.text || '').trim();
    if (!t) continue;
    if (!run) {
      run = { kind: 'text', text: t };
      out.push(run);
      continue;
    }
    // No space before closing punctuation or after an opening bracket.
    const tight = /^[.,;:!?)\]]/.test(t) || /[([]$/.test(run.text);
    run.text += (tight ? '' : ' ') + t;
    // Split a long run at its last sentence end.
    if (run.text.length > ISTA_DOC_PARA) {
      const cut = run.text.lastIndexOf('. ');
      if (cut > 40) {
        const rest = run.text.slice(cut + 2).trim();
        run.text = run.text.slice(0, cut + 1);
        run = rest ? { kind: 'text', text: rest } : null;
        if (run) out.push(run);
      }
    }
  }
  return out;
}

/**
 * A document's blocks as HTML; missing pictures are skipped.
 * @param {object[]} blocks - the stored body
 * @returns {string} HTML
 */
function istaWiringBlocks(blocks) {
  const cell = (c) => `<td>${esc(c || '')}</td>`;
  return istaWiringRuns(blocks)
    .map((b) => {
      if (!b) return '';
      if (b.kind === 'heading') return `<h4>${esc(b.text)}</h4>`;
      if (b.kind === 'pic') {
        const src =
          typeof repairPicUrl === 'function' ? repairPicUrl(b.id) : null;
        if (!src) return '';
        return (
          `<figure class="irabl-fig">` +
          `<img src="${esc(src)}" alt="${esc(b.caption || '')}" ` +
          `loading="lazy" onerror="this.closest('figure').remove()">` +
          (b.caption ? `<figcaption>${esc(b.caption)}</figcaption>` : '') +
          `</figure>`
        );
      }
      if (b.kind === 'table') {
        const head = (b.head || []).length
          ? `<thead><tr>${(b.head || [])
              .map((c) => `<th>${esc(c || '')}</th>`)
              .join('')}</tr></thead>`
          : '';
        const body = (b.rows || [])
          .map((r) => `<tr>${(r || []).map(cell).join('')}</tr>`)
          .join('');
        return `<table class="irabl-tbl">${head}<tbody>${body}</tbody></table>`;
      }
      return `<p>${esc(b.text || '')}</p>`;
    })
    .join('');
}

/**
 * The documents a diagram designator opens, from the designator index.
 * @param {string} chassis - development code
 * @param {string} designator - e.g. B6217
 * @returns {Promise<object[]>} installation location first
 */
async function istaWiringForDesignator(chassis, designator) {
  const key = String(designator || '')
    .trim()
    .toUpperCase();
  if (!key) return [];
  const index = await istaWiringIndex(chassis);
  const hits = (index && index.designators && index.designators[key]) || [];
  const order = ['location', 'connector', 'pinout'];
  const kept = await istaWiringValid(chassis, hits);
  return kept
    .slice()
    .sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
}

/**
 * The order's SA codes, E words and HO words, as a rule's SA leaf tests them.
 * @param {object|null} got - readIdentityCodes output
 * @returns {string[]} upper case, unique
 */
function istaOrderWords(got) {
  const fa = (got && got.fa) || null;
  const words = [
    ...((got && got.codes) || []),
    ...((fa && fa.ewort) || []),
    ...((fa && fa.howort) || []),
  ]
    .map((w) =>
      String(w || '')
        .trim()
        .toUpperCase()
    )
    .filter((w, i, a) => w && a.indexOf(w) === i);
  return words;
}

/**
 * The car's facts for the rule evaluator.
 * @param {string} chassis - development code
 * @returns {Promise<object>} facts for techDataRuleApplies
 */
async function istaWiringFacts(chassis) {
  const car = istaState.car || null;
  return typeof techDataVehicleFacts === 'function'
    ? await techDataVehicleFacts(car, chassis)
    : {};
}

/**
 * The document revisions whose validity rule holds for this car.
 * @param {string} chassis - development code
 * @param {object[]} docs - candidates from the designator index
 * @returns {Promise<object[]>} those that apply, else all
 */
async function istaWiringValid(chassis, docs) {
  const list = docs || [];
  if (list.length < 2 || !list.some((d) => d && d.rule)) return list;
  if (
    typeof techDataRuleApplies !== 'function' ||
    typeof techDataCarKeys !== 'function'
  )
    return list;
  const facts = await istaWiringFacts(chassis);
  // Without characteristics every rule is false, so do not filter.
  const keys = await istaProbe(() => techDataCarKeys(istaState.car, chassis));
  const ids = (keys && keys.ids) || null;
  if (!ids || !ids.size) return list;
  const kept = list.filter((d) => techDataRuleApplies(d && d.rule, ids, facts));
  // Never narrow to nothing.
  return kept.length ? kept : list;
}

/**
 * Make a diagram's designator links (href "X6254") open their documents.
 * @param {HTMLElement} box - the pane holding the drawing
 * @param {string} chassis - development code
 * @param {Function} open - (designator) => void, on a click
 * @returns {Promise<number>} anchors bound
 */
async function istaWiringBindDesignators(box, chassis, open) {
  const svg = box && box.querySelector('.irabl-svg svg');
  if (!svg) return 0;
  const index = await istaWiringIndex(chassis);
  const table = (index && index.designators) || {};
  let bound = 0;
  svg.querySelectorAll('a').forEach((a) => {
    const raw =
      a.getAttribute('href') ||
      a.getAttribute('xlink:href') ||
      a.getAttribute('target') ||
      '';
    const key = String(raw).trim().toUpperCase();
    if (!key || !table[key]) return;
    bound += 1;
    a.classList.add('irabl-desig');
    a.dataset.desig = key;
    a.setAttribute('href', '#');
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      open(key);
    });
  });
  return bound;
}

/**
 * Tell the user a plan row's module is not shipped.
 * @param {object} row - the picked plan row
 * @returns {void}
 */
function istaOpenPlanNote(row) {
  if (typeof openModal !== 'function') return;
  const { overlay, close } = openModal(
    `<div class="modal irdoc" role="dialog" aria-modal="true">` +
      `<div class="irdoc-title">${esc(row.title || row.id)}</div>` +
      `<div class="irdoc-body"><p>This test module is not in this build. ` +
      `Its recovered procedure ships under data/ista/abl/ ` +
      `(${esc(row.id || 'no identifier')}).</p></div>` +
      `<div class="modal-actions">` +
      `<button type="button" class="btn irdoc-close">Close</button>` +
      `</div></div>`
  );
  overlay.querySelector('.irdoc-close').onclick = () => close();
}
