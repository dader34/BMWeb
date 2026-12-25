/**
 * @file Scanner's Errors window: a unit's fault and shadow memory, with
 * texts and present / not present markers.
 */

/* exported SCANNER_FAULT_READ, scannerReadFaultList, scannerFaultText, scannerFaultCode, scannerErrorsWindow */

/**
 * How each unit's fault list is read:
 *   (any unit that identified in KWP2000: 18 02 FF FF)
 *   blocks  DS2 count, then one read per fault
 *   list    DS2 count, then one read with all faults (`size` bytes each)
 *   inline  the count answer carries the faults from this byte
 *   brakes  one read with all faults, 3 or 5 bytes each by the answer's length
 *   lcm     eight blocks, filed as shadow memory
 * `probe` lists the block numbers the count is asked with, null for none;
 * `kwpTexts` marks a text table that covers the KWP2000 unit only.
 * Shadow memory uses service 14 instead of 04.
 * @type {Object<string, object>}
 */
const SCANNER_FAULT_READ = {
  DME: {
    blocks: true,
    shadow: 'blocks',
    probe: [0x00, 0x01, null],
    kwpTexts: true,
  },
  ABS: { brakes: true, probe: [0x01, 0x00, null], kwpTexts: true },
  EGS: { blocks: true },
  EWS: { blocks: true },
  SRS: { blocks: true, shadow: 'blocks', access: true },
  LEW: { list: { size: 3, code: 0, param: 2 } },
  'A/C': { list: { size: 2, code: 0, param: 1 } },
  IKE: { list: { size: 3, code: 0, param: 1 } },
  LCM: { lcm: true },
  ZKE: { inline: 6, shadow: 'inline' },
  AIC: { bare: true, list: { size: 2, code: 0, param: 1 } },
  SHD: { bare: true, list: { size: 2, code: 0, param: 1 } },
  TEL: { list: { size: 2, code: 0, param: 1 }, shadow: 'list' },
  SZM: { list: { size: 2, code: 0, param: 1 }, shadow: 'list' },
  SMF: { list: { size: 2, code: 0, param: 1 } },
};

/** The engine algorithm whose faults come in one block, and its entry size. */
const SCANNER_DME_LIST = {
  alg: 0x1c,
  spec: { size: 11, code: 0, param: 1 },
};

/** The most faults a list holds. */
const SCANNER_FAULT_MAX = 0xf;

/** Marker of a fault whose presence is not known. */
const SCANNER_STATE_UNKNOWN = 3;

/**
 * One fault as read.
 * @typedef {{code: number, param: number}} ScannerFault
 */

/**
 * Read a unit's fault and shadow lists.
 * @param {ScannerLink} link
 * @param {ScannerModule} m
 * @param {{kwp: boolean, raw: number[]|null, addr?: number, alg?: number|null}} found -
 *   how it identified
 * @returns {Promise<{errors: ScannerFault[]|null, shadow: ScannerFault[]|null}>}
 *   null for a list not available
 */
async function scannerReadFaultList(link, m, found) {
  const how = SCANNER_FAULT_READ[m.name] || {
    list: { size: 2, code: 0, param: 1 },
  };
  const ok = (r) => !!r && r[2] === 0xa0;
  const ask = async (payload) => {
    try {
      const r = await link.ds2(m.address, payload);
      return ok(r) ? r : null;
    } catch (e) {
      return null;
    }
  };
  const pairs = (r, from, n, spec) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const at = from + i * spec.size;
      if (at + spec.size > r.length - 1) break;
      out.push({ code: r[at + spec.code], param: r[at + spec.param] });
    }
    return out;
  };

  if (found.kwp) {
    let r;
    try {
      r = await link.kwp(
        found.addr != null ? found.addr : scannerKwpAddress(m),
        [0x18, 0x02, 0xff, 0xff]
      );
    } catch (e) {
      r = null;
    }
    if (!r || r[4] !== 0x58) return { errors: null, shadow: null };
    const out = [];
    for (let i = 0; i < r[5]; i++) {
      const at = 6 + 3 * i;
      if (at + 3 > r.length - 1) break;
      out.push({ code: (r[at] << 8) | r[at + 1], param: r[at + 2] });
    }
    return { errors: out, shadow: null };
  }

  /** The answer that carries a memory's count, null when none came. */
  const readHead = async (svc) => {
    const shadow = svc === 0x14;
    const probe = shadow ? [0x00, 0x01] : how.probe;
    const blocks = how.probe ? probe : [how.bare && !shadow ? null : 0x00];
    for (const block of blocks) {
      const r = await ask(block == null ? [svc] : [svc, block]);
      if (r) return r;
    }
    return null;
  };

  const readList = async (svc, kind) => {
    const head = await readHead(svc);
    // a bare acknowledge carries no count
    if (!head || head[1] <= 4) return null;
    const n = how.probe ? Math.min(head[3], SCANNER_FAULT_MAX) : head[3];
    if (kind === 'inline')
      return pairs(head, svc === 0x04 ? how.inline : 4, n, {
        size: 2,
        code: 0,
        param: 1,
      });
    if (n === 0) return [];
    if (m.name === 'DME' && found.alg === SCANNER_DME_LIST.alg) {
      const r = await ask([svc, 0x01]);
      const { spec } = SCANNER_DME_LIST;
      return r && pairs(r, 4, Math.trunc((r[1] - 5) / spec.size), spec);
    }
    if (kind === 'blocks') {
      const out = [];
      for (let i = 1; i <= n; i++) {
        const r = await ask([svc, i]);
        if (r && r.length > 6) out.push({ code: r[4], param: r[5] });
      }
      return out;
    }
    const spec = how.list || { size: 2, code: 0, param: 1 };
    const r = await ask([svc, 0x01]);
    return r ? pairs(r, 4, n, spec) : null;
  };

  const noShadow = SCANNER_NO_SHADOW[m.name];
  const shadowKept = !(
    noShadow === true ||
    (Array.isArray(noShadow) && noShadow.includes(found.alg))
  );

  if (how.brakes) {
    const head = await readHead(0x04);
    if (!head) return { errors: null, shadow: null };
    // without a count byte the entries are 3 bytes and start one earlier
    const packed = (head[1] - 5) % 5 !== 0;
    const from = packed ? 3 : 4;
    const spec = packed
      ? { size: 3, code: 0, param: 1 }
      : { size: 5, code: 0, param: 2 };
    const list = async (svc, n) => {
      if (!n) return [];
      const r = await ask([svc, 0x01]);
      return r && pairs(r, from, n, spec);
    };
    const errors = packed
      ? await list(0x04, Math.trunc((head[1] - 4) / spec.size))
      : await list(0x04, Math.min(head[3], SCANNER_FAULT_MAX));
    let shadow = null;
    const back = shadowKept ? await readHead(0x14) : null;
    if (back && back[1] > 4)
      shadow = await list(0x14, Math.min(back[3], SCANNER_FAULT_MAX));
    // an empty 3-byte entry is all zero
    return {
      errors: errors && errors.filter((f) => !packed || f.code),
      shadow,
    };
  }

  if (how.lcm) {
    const head = await ask([0x04, 0x00]);
    const shadow = [];
    for (let blk = 1; blk <= 8; blk++) {
      const r = await ask([0x04, blk]);
      if (r && r[3])
        shadow.push(...pairs(r, 4, r[3], { size: 2, code: 0, param: 1 }));
    }
    return { errors: head ? [] : null, shadow: head ? shadow : null };
  }

  const kind = how.blocks ? 'blocks' : how.inline != null ? 'inline' : 'list';
  const errors = await readList(0x04, kind);
  let shadow = null;
  if (how.shadow) {
    if (how.access && found.raw && found.raw.length > 14) {
      await ask([0x90, 0xff, 0xff]);
      await ask([0x95, ...found.raw.slice(11, 15)]);
    }
    shadow = await readList(0x14, how.shadow);
  }
  return { errors, shadow };
}

/**
 * The code column: "32 [ 050 ]", "27C3 [ 10179 ]".
 * @param {number} code
 * @returns {string}
 */
function scannerFaultCode(code) {
  const wide = code >= 0x100;
  const hex = code
    .toString(16)
    .toUpperCase()
    .padStart(wide ? 4 : 2, '0');
  const dec = String(code).padStart(wide ? 5 : 3, '0');
  return `${hex} [ ${dec} ]`;
}

/**
 * A fault's text and marker (2 present, 1 not present, 3 not known).
 * @param {string} unit - short name
 * @param {number} code
 * @param {number} param
 * @param {boolean} [shadow]
 * @param {{kwp?: boolean}} [found] - how the unit identified
 * @returns {{text: string, state: number, known: boolean}}
 */
function scannerFaultText(unit, code, param, shadow = false, found = {}) {
  const all =
    (typeof SCANNER_FAULT_TEXTS !== 'undefined' && SCANNER_FAULT_TEXTS) || {};
  const set = (shadow && all[unit] && all[unit].shadow) || all[unit];
  const hex = code.toString(16).toUpperCase();
  const fallback = `Error number ${hex.padStart(code >= 0x100 ? 4 : 2, '0')}`;
  // the table's codes and markers mean something else on a DS2 unit
  const how = SCANNER_FAULT_READ[unit];
  if (how && how.kwpTexts && found.kwp === false)
    return { text: fallback, state: SCANNER_STATE_UNKNOWN, known: false };
  if (!set) return { text: fallback, state: 1, known: false };
  const p = param & 0xff;
  const base = set.codes[hex];
  if (set.full && set.full[hex]) {
    const row = set.full[hex];
    const outcome = row.outcomes[row.index[p]];
    return {
      text: [base || fallback, ...outcome.slice(1)].join(', '),
      state: outcome[0],
      known: !!base,
    };
  }
  const state = set.state ? SCANNER_FAULT_ALPHABET.indexOf(set.state[p]) : 1;
  const suffix = (set.suffix && set.suffix[p]) || [];
  return {
    text: [base || fallback, ...suffix].join(', '),
    state,
    known: !!base,
  };
}

/**
 * The Errors window for one unit, with Read, Clear (then re-read) and Close.
 * @param {HTMLElement} win - parent window
 * @param {ScannerModule} m
 * @param {{kwp: boolean, raw: number[]|null}} found
 * @param {{read: () => Promise<{errors: ScannerFault[]|null, shadow: ScannerFault[]|null}>,
 *   clear: () => Promise<void>, initial?: object}} ops
 * @returns {Promise<void>}
 */
async function scannerErrorsWindow(win, m, found, ops) {
  const body = document.createElement('div');
  body.className = 'scn-errs';
  body.innerHTML = `
    <div class="scn-errs-list">
      <table class="scn-errs-table">
        <thead><tr><th></th><th>DTC, hex [dec]</th><th>Description</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <div class="scn-errs-legend">
      <div><span class="scn-mark scn-mark-2"></span>Fault currently present</div>
      <div><span class="scn-mark scn-mark-1"></span>Fault currently not present</div>
    </div>`;
  const tbody = body.querySelector('tbody');
  const row = (mark, code, text, cls = '') => {
    const tr = document.createElement('tr');
    if (cls) tr.className = cls;
    tr.innerHTML = `<td>${mark ? `<span class="scn-mark scn-mark-${mark}"></span>` : ''}</td><td>${esc(code)}</td><td>${esc(text)}</td>`;
    tbody.appendChild(tr);
  };
  const paint = (res) => {
    tbody.innerHTML = '';
    const list = (faults, shadow) => {
      if (!faults) {
        row(0, 'unknown', '');
        return;
      }
      if (!faults.length) {
        row(4, 'no errors', '');
        return;
      }
      for (const f of faults) {
        const t = scannerFaultText(m.name, f.code, f.param, shadow, found);
        row(t.state, scannerFaultCode(f.code), t.text);
      }
    };
    list(res.errors, false);
    if (res.shadow) {
      row(0, '', '', 'scn-errs-gap');
      row(0, 'Shadow:', '', 'scn-errs-head');
      list(res.shadow, true);
    }
  };
  let busy = false;
  const run = async (fn) => {
    if (busy) return;
    busy = true;
    body.classList.add('scn-errs-busy');
    try {
      paint(await fn());
    } catch (e) {
      row(0, 'error', String((e && e.message) || e));
    }
    body.classList.remove('scn-errs-busy');
    busy = false;
  };
  const shown = run(() =>
    ops.initial ? Promise.resolve(ops.initial) : ops.read()
  );
  await wkfpDialog(win, {
    title: `Errors details - ${m.name}`,
    body,
    cls: 'scn-errsdlg',
    buttons: ['Read errors', 'Clear errors', 'Close'],
    check: (b) => {
      if (b === 'Read errors') {
        run(ops.read);
        return false;
      }
      if (b === 'Clear errors') {
        run(async () => {
          await ops.clear();
          return ops.read();
        });
        return false;
      }
      return true;
    },
  });
  await shown;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SCANNER_FAULT_READ,
    scannerReadFaultList,
    scannerFaultText,
    scannerFaultCode,
  };
}
