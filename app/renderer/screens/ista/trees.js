/**
 * @file ISTA tree-and-list pages: Service functions and the diagnosis
 * structures, as sources for screens/repair/browser.js.
 */

/* exported istaServiceSource istaDiagSource istaDiagBodyHtml istaDiagGate */

/**
 * Prune a diagnosis structure to the car; only a rule that is decided false
 * drops a node or document. Recounts `n`.
 * @param {object|null} node - {id, label, kids, n, docs}
 * @param {Set<number>|null} ids - the car's characteristic ids, null for all
 * @param {object} [facts] - see techDataRuleEval
 * @returns {object|null} null when the car excludes it
 */
function istaDiagGate(node, ids, facts) {
  if (!node) return null;
  if (!ids || !ids.size || typeof techDataRuleApplies !== 'function')
    return node;
  if (!techDataRuleApplies(node.rule, ids, facts)) return null;
  const docs = (node.docs || []).filter((d) =>
    techDataRuleApplies(d.rule, ids, facts)
  );
  const kids = [];
  for (const k of node.kids || []) {
    const kept = istaDiagGate(k, ids, facts);
    if (kept) kids.push(kept);
  }
  const out = { ...node, kids, n: docs.length };
  for (const k of kids) out.n += k.n;
  if (docs.length) out.docs = docs;
  else delete out.docs;
  return out;
}

/**
 * A diagnosis document's body as HTML, in the repair manual's styles.
 * @param {object|null} body - {title, kind, sections}
 * @returns {string} HTML
 */
function istaDiagBodyHtml(body) {
  if (!body || !(body.sections || []).length)
    return `<div class="rp-none">This document's body is not in this build.</div>`;

  /**
   * One content block.
   * @param {object} b - {t, s} or {t:'table', rows}
   * @returns {string} HTML
   */
  const block = (b) => {
    if (!b) return '';
    if (b.t === 'p') return `<p class="rp-step-p">${esc(b.s || '')}</p>`;
    if (b.t === 'bullet') return `<li>${esc(b.s || '')}</li>`;
    if (b.t === 'pic') {
      // Skip unresolved figures.
      const url =
        typeof repairPicUrl === 'function' && typeof b.s === 'number'
          ? repairPicUrl(b.s)
          : '';
      return url
        ? `<div class="rp-pics"><img class="rp-pic" loading="lazy" ` +
            `alt="Illustration" src="${esc(url)}"></div>`
        : '';
    }
    if (b.t === 'table') {
      const rows = b.rows || [];
      if (!rows.length) return '';
      // Pad rows to the widest.
      const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
      const cells = (r, tag) => {
        let out = '';
        for (let i = 0; i < width; i++)
          out += `<${tag}>${esc(r[i] || '')}</${tag}>`;
        return out;
      };
      // `head: 0`: the first row is data.
      const headed = b.head !== 0;
      const head = headed ? `<tr>${cells(rows[0], 'th')}</tr>` : '';
      const bodyRows = (headed ? rows.slice(1) : rows)
        .map((r) => `<tr>${cells(r, 'td')}</tr>`)
        .join('');
      // rp-tq is the repair manual's generic table style.
      return (
        `<div class="rp-tq"><table class="rp-tq-table">` +
        head +
        `<tbody>${bodyRows}</tbody></table></div>`
      );
    }
    return '';
  };

  const parts = [
    `<h2 class="rp-doc-h">${esc(body.title || '(untitled)')}</h2>`,
  ];
  for (const sec of body.sections || []) {
    // Consecutive bullets form one list.
    let drawn = '';
    let bullets = '';
    for (const b of sec.blocks || []) {
      const html = block(b);
      if (!html) continue;
      if (b.t === 'bullet') {
        bullets += html;
        continue;
      }
      if (bullets) {
        drawn += `<ul class="rp-dg">${bullets}</ul>`;
        bullets = '';
      }
      drawn += html;
    }
    if (bullets) drawn += `<ul class="rp-dg">${bullets}</ul>`;
    if (!drawn) continue;
    parts.push(
      `<section class="rp-sec">` +
        (sec.heading ? `<div class="rp-sec-h">${esc(sec.heading)}</div>` : '') +
        `<div class="rp-step-body">${drawn}</div></section>`
    );
  }
  return parts.length > 1
    ? parts.join('')
    : parts[0] + `<div class="rp-none">This document has no content.</div>`;
}

/**
 * The Service functions source: the car's modules and their routines.
 * @param {object|null} config - the chassis config
 * @param {object|null} index - the service index
 * @param {string} chassis
 * @param {(hit: object) => void} run - open a routine on the car
 * @returns {object} a BrowserSource
 */
function istaServiceSource(config, index, chassis, run) {
  const groups =
    typeof istaModuleGroups === 'function' ? istaModuleGroups(config) : [];

  // Routines by module.
  /** @type {Map<string, object[]>} */
  const bySgbd = new Map();
  const cats =
    typeof serviceTasksFor === 'function'
      ? serviceTasksFor(index, String(chassis || '').toUpperCase())
      : [];
  for (const cat of cats)
    for (const t of cat.tasks || [])
      for (const hit of t.hits || []) {
        const key = String(hit.sgbd || '').toLowerCase();
        if (!bySgbd.has(key)) bySgbd.set(key, []);
        bySgbd.get(key).push({
          id: `${hit.sgbd}:${hit.menu}:${hit.nr}`,
          title: (t.task && t.task.name) || hit.label || '',
          label: hit.label || '',
          hit,
          writes: !!hit.writes,
        });
      }

  const tree = groups.map((g) => ({
    id: g.name,
    label: g.name,
    n: g.ecus.reduce(
      (a, e) =>
        a + (bySgbd.get(String(e.sgbd || '').toLowerCase()) || []).length,
      0
    ),
    kids: g.ecus.map((e) => {
      const rows = bySgbd.get(String(e.sgbd || '').toLowerCase()) || [];
      return {
        id: String(e.sgbd || e.code || e.label),
        label: e.label || e.sgbd || '',
        n: rows.length,
        _rows: rows,
      };
    }),
  }));
  // Each group ends with a job search leaf.
  for (const g of tree)
    g.kids.push({
      id: `${g.id}::search`,
      label: '- Service functions search',
      n: 0,
      _search: true,
    });

  return {
    tree,
    list: (path) => {
      const node =
        typeof browserNodeAt === 'function' ? browserNodeAt(tree, path) : null;
      if (!node) return [];
      if (node._search) {
        if (typeof showJobSearch === 'function') showJobSearch();
        return [];
      }
      if (node._rows) return node._rows;
      // A group lists every routine under it.
      const out = [];
      for (const k of node.kids || []) out.push(...(k._rows || []));
      return out;
    },
    rowType: () => 'ABL',
    rowTitle: (d) => d.title || d.label || '',
    docTitle: (d) => d.title || d.label || '',
    docId: (d) => d.id,
    // Opening a routine runs it on the car; there is no document.
    docHtml: async (d) => {
      if (typeof run === 'function') run(d.hit);
      return '';
    },
  };
}

/**
 * A diagnosis structure source: objects and their linked documents.
 * @param {object|null} data - the extracted structure {tree}
 * @param {(doc: object) => Promise<string>} bodyOf - render a document
 * @returns {object} a BrowserSource
 */
function istaDiagSource(data, bodyOf) {
  // Accepts a list, {tree} or a root with kids.
  const tree = !data
    ? []
    : Array.isArray(data)
      ? data
      : Array.isArray(data.tree)
        ? data.tree
        : Array.isArray(data.kids)
          ? data.kids
          : [];

  /**
   * Every document under a node, its own included.
   * @param {object} node
   * @returns {object[]}
   */
  const under = (node) => {
    const out = [];
    const walk = (n) => {
      for (const d of n.docs || []) out.push(d);
      for (const k of n.kids || []) walk(k);
    };
    if (node) walk(node);
    return out;
  };

  return {
    tree,
    list: (path) => {
      const node =
        typeof browserNodeAt === 'function' ? browserNodeAt(tree, path) : null;
      return node ? under(node) : [];
    },
    rowType: (d) => d.type || '-',
    rowTitle: (d) => d.title || '',
    docTitle: (d) => `${d.type || ''} ${d.title || ''}`.trim(),
    docId: (d) => String(d.id),
    // SSP rows are wiring diagrams, not in this extract.
    docHtml: (d) =>
      d && d.type === 'SSP'
        ? `<div class="rp-none">This is a wiring diagram. Diagrams are ` +
          `not in this build.</div>`
        : bodyOf(d),
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    istaServiceSource,
    istaDiagSource,
    istaDiagSearch,
    istaDiagBodyHtml,
    istaDiagGate,
  };
}

/**
 * Troubleshooting / Text Search over the diagnosis structures' node paths
 * and document titles.
 * @param {HTMLElement} host
 * @param {object} ctx - {data: {tree} per structure, onOpen, onCount}
 * @returns {void}
 */
function istaDiagSearch(host, ctx) {
  let query = '';
  /** @type {object[]} */
  let hits = [];
  const scopes = {
    structures: true,
    title: true,
    document: false,
    number: false,
  };
  // Body texts, loaded on first use.
  /** @type {Map<string, string>|null} */
  let bodies = null;

  /** Every document in every loaded structure, with its path. */
  const all = () => {
    const out = [];
    for (const [where, data] of Object.entries(ctx.data || {})) {
      const roots = !data
        ? []
        : Array.isArray(data)
          ? data
          : Array.isArray(data.tree)
            ? data.tree
            : Array.isArray(data.kids)
              ? data.kids
              : [];
      const walk = (n, trail) => {
        const here = trail.concat([n.label || '']);
        for (const d of n.docs || [])
          out.push({ doc: d, where, path: here.join(' > ') });
        for (const k of n.kids || []) walk(k, here);
      };
      for (const r of roots) walk(r, []);
    }
    return out;
  };

  /** Run the search and redraw the rows. */
  const run = () => {
    const q = query.trim().toLowerCase();
    hits = [];
    if (q.length >= 2) {
      const seen = new Set();
      for (const row of all()) {
        const inTitle =
          scopes.title &&
          String(row.doc.title || '')
            .toLowerCase()
            .includes(q);
        const inPath = scopes.structures && row.path.toLowerCase().includes(q);
        if (!inTitle && !inPath) continue;
        const key = `${row.where}:${row.doc.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push(row);
        if (hits.length >= 500) break;
      }
    }
    paint();
    if (ctx.onCount) ctx.onCount(hits.length);
  };

  /** Draw the form and the last results. */
  function paint() {
    const box = (id, label, note) =>
      `<label class="rp-check${note ? ' rp-check-off' : ''}">` +
      `<input type="checkbox" data-scope="${esc(id)}"` +
      `${scopes[id] ? ' checked' : ''}${note ? ' disabled' : ''}> ` +
      `<span>${esc(label)}</span>` +
      (note ? `<span class="rp-check-note">${esc(note)}</span>` : '') +
      `</label>`;
    host.innerHTML =
      `<div class="ista-repair"><div class="rp-search">` +
      `<div class="rp-search-form">` +
      `<label class="rp-search-label" for="ista-dq">Search string:</label>` +
      `<input type="search" id="ista-dq" class="rp-search-input" ` +
      `value="${esc(query)}">` +
      box('structures', 'Search in structures') +
      box('title', 'Search in document title') +
      // disabled until the body index loads
      box(
        'document',
        'Search in document',
        bodies ? '' : 'no text index in this build'
      ) +
      box('number', 'Search for the document number') +
      `</div>` +
      (hits.length
        ? `<table class="irtable"><thead><tr><th>Type</th><th>Title</th>` +
          `</tr></thead><tbody>` +
          hits
            .map(
              (h, i) =>
                `<tr data-h="${i}"><td>${esc(h.doc.type || '-')}</td>` +
                `<td>${esc(h.doc.title || '')}</td></tr>`
            )
            .join('') +
          `</tbody></table>`
        : query.trim().length >= 2
          ? `<div class="irvin-empty">Nothing matched.</div>`
          : '') +
      `</div></div>`;

    const q = host.querySelector('#ista-dq');
    q.oninput = () => {
      query = q.value;
    };
    q.onkeydown = (e) => {
      if (e.key === 'Enter') run();
    };
    host.querySelectorAll('[data-scope]').forEach((el) => {
      el.onchange = () => {
        scopes[el.dataset.scope] = el.checked;
        // Load the body index when the body scope is ticked.
        if (
          el.dataset.scope === 'document' &&
          el.checked &&
          !bodies &&
          ctx.loadBodies
        )
          Promise.resolve(ctx.loadBodies())
            .then((m) => {
              bodies = m || new Map();
              paint();
            })
            .catch(() => {
              /* the index is optional */
            });
      };
    });
    host.querySelectorAll('tbody tr[data-h]').forEach((tr) => {
      tr.onclick = () => {
        host.querySelectorAll('tbody tr.sel').forEach((x) => {
          x.classList.remove('sel');
        });
        tr.classList.add('sel');
      };
      tr.ondblclick = () => {
        if (ctx.onOpen) ctx.onOpen(hits[Number(tr.dataset.h)]);
      };
    });
    host._istaSearch = { run, pick: () => hits };
  }
  paint();
}
