// Programming log (AIF) editor page for an identified MS42, MS43 or MS45,
// via the fast flasher.
//
// - Readers stop at the first slot starting 0xFF.
// - Edits that only clear bits are written over the slot; others rewrite
//   the whole boot area.
/* exported fbAifEdLogNewest, fbAifEdShow, fbAifEdPageHtml, fbAifEdReadLoader, fbAifEdAvailable */

/** The MS45's log location on the external chip. */
const FB_AIF_ED_START = 0x1fb34;
const FB_AIF_ED_END = 0x20000;
const FB_AIF_ED_LEN = FB_AIF_ED_END - FB_AIF_ED_START;
const FB_AIF_ED_SLOT = 64;
/** Slots the DME reads. */
const FB_AIF_ED_SLOTS = 14;
const FB_AIF_ED_BOOT = 0x8000;

/** An MS45 slot's fields, as the ECU description file reads them. */
const FB_AIF_ED_FIELDS = [
  { key: 'vin', label: 'Vehicle identification no.', kind: 'vin' },
  { key: 'date', label: 'Programming date', kind: 'date', at: 9, len: 3 },
  {
    key: 'zb',
    label: 'Assembly no.',
    kind: 'bcd',
    at: 0x0c,
    len: 6,
    digits: 7,
  },
  {
    key: 'sw',
    label: 'Calibration dataset no.',
    kind: 'bcd',
    at: 0x12,
    len: 6,
    digits: 7,
  },
  {
    key: 'office',
    label: 'Office no.',
    kind: 'bcd',
    at: 0x18,
    len: 6,
    digits: 7,
  },
  {
    key: 'dealer',
    label: 'Dealer no.',
    kind: 'bcd',
    at: 0x1e,
    len: 3,
    digits: 6,
  },
  {
    key: 'tester',
    label: 'Tester no.',
    kind: 'text',
    at: 0x21,
    len: 5,
    pad: 0x20,
  },
  { key: 'km', label: 'Mileage (km)', kind: 'km', at: 0x26 },
  {
    key: 'prog',
    label: 'Program reference',
    kind: 'text',
    at: 0x27,
    len: 12,
    pad: 0x00,
  },
];
/** VIN's last 7 and first 10 characters. */
const FB_AIF_ED_VIN_SHORT = 1;
const FB_AIF_ED_VIN_HEAD = 0x33;
const FB_AIF_ED_KM_STEP = 600;

/** An MS42 or MS43 slot's fields, packed as in the GS20's log. */
const FB_AIF_ED_PACKED_FIELDS = [
  {
    key: 'vin',
    label: 'Vehicle identification no.',
    kind: 'vin6',
    at: 0,
    len: 13,
  },
  { key: 'date', label: 'Programming date', kind: 'date16', at: 0x0e, len: 2 },
  { key: 'zb', label: 'Assembly no.', kind: 'number', at: 0x1b, len: 3 },
  {
    key: 'sw',
    label: 'Calibration dataset no.',
    kind: 'number',
    at: 0x11,
    len: 3,
  },
  { key: 'index', label: 'Change index', kind: 'index', at: 0x14, len: 2 },
  { key: 'office', label: 'Office no.', kind: 'number', at: 0x17, len: 3 },
  { key: 'dealer', label: 'Dealer no.', kind: 'number', at: 0x25, len: 2 },
  {
    key: 'tester',
    label: 'Tester no.',
    kind: 'text',
    at: 0x1f,
    len: 5,
    pad: 0x20,
  },
  { key: 'km', label: 'Mileage (km)', kind: 'km', at: 0x28 },
  {
    key: 'prog',
    label: 'Program reference',
    kind: 'hex',
    at: 0x2a,
    len: 3,
  },
];

const FB_AIF_ED_MS45 = {
  key: 'ms45',
  start: FB_AIF_ED_START,
  len: FB_AIF_ED_LEN,
  slot: FB_AIF_ED_SLOT,
  slots: FB_AIF_ED_SLOTS,
  fields: FB_AIF_ED_FIELDS,
  chip: 'ext ',
};

/** The MS42's or MS43's log, in the boot block's first sector. */
const fbAifEdPacked = (key, start) => ({
  key,
  start,
  len: 14 * 46,
  slot: 46,
  slots: 14,
  fields: FB_AIF_ED_PACKED_FIELDS,
  chip: '',
  packed: true,
});
const FB_AIF_ED_MS42 = fbAifEdPacked('ms42', 0x3c4a);
const FB_AIF_ED_MS43 = fbAifEdPacked('ms43', 0x3c40);

/** The open module's log layout. */
function fbAifEdLayout() {
  if (fbState.module === 'ms42') return FB_AIF_ED_MS42;
  if (fbState.module === 'ms43') return FB_AIF_ED_MS43;
  return FB_AIF_ED_MS45;
}

/** The open module's identity, for file names and log lines. */
function fbAifEdIdent() {
  const l = fbAifEdLayout();
  return (l.packed ? fbState[l.key] : fbState.dme).ident;
}

/** Bytes a field covers, as [offset, length] runs. */
function fbAifEdRuns(f) {
  if (f.kind === 'vin')
    return [
      [FB_AIF_ED_VIN_SHORT, 7],
      [FB_AIF_ED_VIN_HEAD, 10],
    ];
  if (f.kind === 'km') return [[f.at, 1]];
  return [[f.at, f.len]];
}

/** How a field changed: '' none, 'direct' clears bits only, 'rewrite' sets a bit. */
function fbAifEdFieldClass(slot, old, f) {
  let c = '';
  for (const [at, len] of fbAifEdRuns(f))
    for (let k = at; k < at + len; k++) {
      if (slot[k] === old[k]) continue;
      if ((slot[k] & old[k]) !== slot[k]) return 'rewrite';
      c = 'direct';
    }
  return c;
}

/** @param {string} key @returns {object} */
function fbAifEdFieldDef(key) {
  return fbAifEdLayout().fields.find((f) => f.key === key);
}

/** Write kinds, worst first. */
const FB_AIF_ED_CLASS = {
  rewrite: {
    label: 'rewrite',
    title: 'Sets bits: needs the boot sector erased and rewritten',
  },
  direct: {
    label: 'direct',
    title: 'Only clears bits: programmed over the slot, no erase',
  },
  same: { label: '', title: 'Unchanged' },
};

/** Editor state of the open module, kept across visits. */
function fbAifEd() {
  const { key } = fbAifEdLayout();
  if (!fbState.aifEd) fbState.aifEd = {};
  if (!fbState.aifEd[key])
    fbState.aifEd[key] = {
      /** Log as read, or null. */
      base: null,
      /** Staged log. */
      edit: null,
      /** 'dme' | 'file'. */
      source: null,
      sourceNote: '',
      sel: 0,
    };
  return fbState.aifEd[key];
}

// ---- model ----
/**
 * @param {Uint8Array} log
 * @param {number} i
 * @param {object} [layout]
 * @returns {Uint8Array}
 */
function fbAifEdSlot(log, i, layout = fbAifEdLayout()) {
  return log.subarray(i * layout.slot, (i + 1) * layout.slot);
}

/** @param {Uint8Array} b @returns {boolean} */
function fbAifEdBlank(b) {
  return b.every((x) => x === 0xff);
}

/** @param {Uint8Array} a @param {Uint8Array} b @returns {boolean} */
function fbAifEdSame(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * Number of slots before the first that starts 0xFF.
 * @param {Uint8Array} log
 * @param {object} [layout]
 * @returns {number}
 */
function fbAifEdUsed(log, layout = fbAifEdLayout()) {
  let n = 0;
  while (n < layout.slots && fbAifEdSlot(log, n, layout)[0] !== 0xff) n++;
  return n;
}

/** ASCII up to the first NUL or 0xFF. */
function fbAifEdAscii(b) {
  let out = '';
  for (const x of b) {
    if (x === 0x00 || x === 0xff) break;
    out += x >= 0x20 && x < 0x7f ? String.fromCharCode(x) : '\u00b7';
  }
  return out;
}

/** @param {Uint8Array} b @param {string} text @param {number} pad */
function fbAifEdPutAscii(b, text, pad) {
  for (let i = 0; i < b.length; i++)
    b[i] = i < text.length ? text.charCodeAt(i) : pad;
}

/** A BCD byte's two digits, or null. */
function fbAifEdBcd(x) {
  return x >> 4 < 10 && (x & 15) < 10 ? x.toString(16).padStart(2, '0') : null;
}

/** Bytes as spaced hex. */
function fbAifEdHex(b) {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0'))
    .join(' ')
    .toUpperCase();
}

/** A six-bit letter or digit, or null. */
function fbAifEdSix(v) {
  if (v < 10) return String(v);
  return v < 36 ? String.fromCharCode(55 + v) : null;
}

/** A packed VIN: two zero bits, then 17 six-bit characters; null when it is not one. */
function fbAifEdVin6(b) {
  if (b[0] >> 6) return null;
  let out = '';
  for (let i = 0; i < 17; i++) {
    const bit = 2 + 6 * i;
    const pair = (b[bit >> 3] << 8) | (b[(bit >> 3) + 1] || 0);
    const c = fbAifEdSix((pair >> (10 - (bit & 7))) & 63);
    if (c === null) return null;
    out += c;
  }
  return out;
}

/** A packed field's text; raw hex when it does not decode. */
function fbAifEdPackedField(b, kind) {
  if (b.every((x) => x === 0xff)) return '';
  const v = b.reduce((a, x) => a * 256 + x, 0);
  if (kind === 'number') return String(v);
  if (kind === 'vin6') return fbAifEdVin6(b) || fbAifEdHex(b);
  if (kind === 'date16') {
    const [dd, mm, yy] = [v >> 11, (v >> 7) & 15, v & 127];
    if (!dd || !mm || mm > 12 || yy > 99) return fbAifEdHex(b);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(dd)}.${p(mm)}.${yy >= 90 ? '19' : '20'}${p(yy)}`;
  }
  if (kind === 'index') {
    // Letters are 10 to 35, digits their character code.
    const c = [v >> 6, v & 63].map((x) =>
      x >= 10 && x < 36
        ? fbAifEdSix(x)
        : x >= 0x30 && x < 0x3a
          ? String.fromCharCode(x)
          : null
    );
    return c.includes(null) ? fbAifEdHex(b) : c.join('');
  }
  return fbAifEdHex(b);
}

/**
 * Encodes a packed field.
 * @returns {string|null} error, or null
 */
function fbAifEdSetPacked(b, kind, t) {
  const put = (v) => {
    for (let i = b.length - 1; i >= 0; i--, v = Math.floor(v / 256))
      b[i] = v & 255;
    return null;
  };
  if (kind === 'number') {
    const max = 256 ** b.length - 1;
    if (!/^\d+$/.test(t)) return 'digits only';
    return Number(t) > max ? `at most ${max}` : put(Number(t));
  }
  if (kind === 'date16') {
    const d = fbAifEdDate(t);
    if (typeof d === 'string') return d;
    return put((d.dd << 11) | (d.mm << 7) | (d.yyyy % 100));
  }
  if (kind === 'index') {
    const v = t.toUpperCase();
    if (!/^[A-Z0-9]{2}$/.test(v)) return 'two letters or digits';
    const [hi, lo] = Array.from(v, (c) =>
      c >= 'A' ? c.charCodeAt(0) - 55 : c.charCodeAt(0)
    );
    return put((hi << 6) | lo);
  }
  if (kind === 'vin6') {
    const v = t.toUpperCase();
    if (!/^[A-Z0-9]{17}$/.test(v)) return '17 letters and digits';
    let bits = '00';
    for (const c of v) bits += parseInt(c, 36).toString(2).padStart(6, '0');
    b.set(bits.match(/.{8}/g).map((x) => parseInt(x, 2)));
    return null;
  }
  const hex = t.replace(/\s+/g, '');
  if (!/^[0-9a-f]*$/i.test(hex) || hex.length !== 2 * b.length)
    return `${b.length} hex bytes`;
  return put(parseInt(hex, 16));
}

/** Reads DD.MM.YYYY. @returns {{dd: number, mm: number, yyyy: number}|string} the date, or an error */
function fbAifEdDate(t) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t);
  if (!m) return 'DD.MM.YYYY';
  const [dd, mm, yyyy] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12 || yyyy < 1990 || yyyy > 2089)
    return 'not a date (1990-2089)';
  return { dd, mm, yyyy };
}

const FB_AIF_ED_PACKED_KINDS = ['number', 'vin6', 'date16', 'index', 'hex'];

/** @param {Uint8Array} slot @param {object} f @returns {string} */
function fbAifEdField(slot, f) {
  if (FB_AIF_ED_PACKED_KINDS.includes(f.kind))
    return fbAifEdPackedField(slot.subarray(f.at, f.at + f.len), f.kind);
  if (f.kind === 'vin') {
    const head = fbAifEdAscii(
      slot.subarray(FB_AIF_ED_VIN_HEAD, FB_AIF_ED_VIN_HEAD + 10)
    );
    const tail = fbAifEdAscii(
      slot.subarray(FB_AIF_ED_VIN_SHORT, FB_AIF_ED_VIN_SHORT + 7)
    );
    return head + tail;
  }
  if (f.kind === 'text') return fbAifEdAscii(slot.subarray(f.at, f.at + f.len));
  if (f.kind === 'km')
    return slot[f.at] === 0xff ? '' : String(slot[f.at] * FB_AIF_ED_KM_STEP);
  const b = Array.from(slot.subarray(f.at, f.at + f.len));
  if (b.every((x) => x === 0xff)) return '';
  const digits = b.map(fbAifEdBcd);
  // Not BCD: show raw bytes.
  if (digits.includes(null)) return fbAifEdHex(b);
  if (f.kind === 'date') {
    const [yy, mm, dd] = digits;
    return `${dd}.${mm}.${Number(yy) >= 90 ? '19' : '20'}${yy}`;
  }
  const all = digits.join('');
  // Show the last `digits`, unless the leading ones are not zeros.
  const cut = all.length - f.digits;
  return /^0*$/.test(all.slice(0, cut)) ? all.slice(cut) : all;
}

/**
 * Encode a field's text into a slot.
 * @returns {string|null} error, or null
 */
function fbAifEdSetField(slot, f, text) {
  const t = text.trim();
  if (FB_AIF_ED_PACKED_KINDS.includes(f.kind))
    return fbAifEdSetPacked(slot.subarray(f.at, f.at + f.len), f.kind, t);
  if (f.kind === 'vin') {
    const v = t.toUpperCase();
    if (!/^[A-Z0-9]{7}$|^[A-Z0-9]{17}$/.test(v))
      return '17 characters (or the last 7), letters and digits';
    fbAifEdPutAscii(
      slot.subarray(FB_AIF_ED_VIN_SHORT, FB_AIF_ED_VIN_SHORT + 7),
      v.slice(-7),
      0x30
    );
    if (v.length === 17)
      fbAifEdPutAscii(
        slot.subarray(FB_AIF_ED_VIN_HEAD, FB_AIF_ED_VIN_HEAD + 10),
        v.slice(0, 10),
        0x30
      );
    return null;
  }
  if (f.kind === 'text') {
    if (!/^[\x20-\x7e]*$/.test(t)) return 'printable characters only';
    if (t.length > f.len) return `at most ${f.len} characters`;
    fbAifEdPutAscii(slot.subarray(f.at, f.at + f.len), t, f.pad);
    return null;
  }
  if (f.kind === 'km') {
    if (!/^\d+$/.test(t)) return 'a whole number of km';
    const step = Math.round(Number(t) / FB_AIF_ED_KM_STEP);
    if (step > 0xfe) return `at most ${0xfe * FB_AIF_ED_KM_STEP} km`;
    slot[f.at] = step;
    return null;
  }
  if (f.kind === 'date') {
    const d = fbAifEdDate(t);
    if (typeof d === 'string') return d;
    const bcd = (n) => parseInt(String(n % 100).padStart(2, '0'), 16);
    slot.set([bcd(d.yyyy), bcd(d.mm), bcd(d.dd)], f.at);
    return null;
  }
  if (!/^\d+$/.test(t)) return 'digits only';
  if (t.length > f.len * 2) return `at most ${f.len * 2} digits`;
  const all = t.padStart(f.len * 2, '0');
  for (let i = 0; i < f.len; i++)
    slot[f.at + i] = parseInt(all.slice(i * 2, i * 2 + 2), 16);
  return null;
}

/** Whether `next` can be programmed over `old` without an erase. */
function fbAifEdBitClear(next, old) {
  return next.every((n, i) => (n & old[i]) === n);
}

/** @param {number} i @returns {'same'|'direct'|'rewrite'} */
function fbAifEdClassOf(i) {
  const s = fbAifEd();
  const old = fbAifEdSlot(s.base, i);
  const next = fbAifEdSlot(s.edit, i);
  if (fbAifEdSame(old, next)) return 'same';
  return fbAifEdBitClear(next, old) ? 'direct' : 'rewrite';
}

/**
 * The write the staged log needs.
 * @returns {{path: 'none'|'direct'|'rewrite', slots: number[]}}
 */
function fbAifEdPlan() {
  const s = fbAifEd();
  if (!s.base) return { path: 'none', slots: [] };
  const l = fbAifEdLayout();
  const slots = [];
  let rewrite = false;
  for (let i = 0; i < l.slots; i++) {
    const c = fbAifEdClassOf(i);
    if (c === 'same') continue;
    slots.push(i);
    if (c === 'rewrite') rewrite = true;
  }
  // An import can change the area past the slots.
  const tail = l.slots * l.slot;
  if (!fbAifEdSame(s.base.subarray(tail), s.edit.subarray(tail)))
    rewrite = true;
  return {
    path: !slots.length && !rewrite ? 'none' : rewrite ? 'rewrite' : 'direct',
    slots,
  };
}

/**
 * A new entry: a copy of the newest, dated today with this app's tester number.
 * @returns {Uint8Array}
 */
function fbAifEdTemplate(log) {
  const used = fbAifEdUsed(log);
  const l = fbAifEdLayout();
  const b = new Uint8Array(l.slot).fill(0xff);
  if (used) b.set(fbAifEdSlot(log, used - 1));
  else if (l.packed) b.fill(0x00);
  else {
    b[0] = 0x40; // '@'
    b[8] = 0x20;
    for (const f of FB_AIF_ED_FIELDS)
      if (f.kind === 'bcd') fbAifEdSetField(b, f, '0');
    fbAifEdSetField(b, fbAifEdFieldDef('vin'), '0'.repeat(17));
    fbAifEdSetField(b, fbAifEdFieldDef('km'), '0');
  }
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  fbAifEdSetField(
    b,
    fbAifEdFieldDef('date'),
    `${p(now.getDate())}.${p(now.getMonth() + 1)}.${now.getFullYear()}`
  );
  fbAifEdSetField(b, fbAifEdFieldDef('tester'), fbTesterSerial);
  return b;
}

// ---- page ----
function fbAifEdPageHtml() {
  return `
    <div class="fb-page fb-aif" id="fb-page-aif" hidden>
      <div class="fb-row">
        <button class="btn" id="fb-aif-read" title="Reads the log through the fast flasher and restarts the DME. Writes nothing.">Read from DME</button>
        <button class="btn" id="fb-aif-import">Import…</button>
        <button class="btn" id="fb-aif-export" disabled>Export</button>
        <span class="fb-aif-gap"></span>
        <button class="btn" id="fb-aif-revert" disabled>Revert all</button>
        <button class="btn" id="fb-aif-clear" disabled title="Stages every slot blank. Needs the boot sector rewritten.">Clear all</button>
        <button class="btn danger" id="fb-aif-write" disabled>Write</button>
      </div>
      <div class="fb-mono fb-dim" id="fb-aif-head">Read the log from the DME, or import one from a file.</div>
      <div class="fb-aif-body">
        <div class="fb-table-wrap fb-aif-slots">
          <table class="fb-table" id="fb-aif-table">
            <thead><tr><th>#</th><th>VIN</th><th>Date</th><th>Assembly</th><th>Calibration</th><th>Tester</th><th>km</th><th></th></tr></thead>
            <tbody></tbody>
          </table>
        </div>
        <div class="fb-section fb-aif-detail" id="fb-aif-detail" hidden></div>
      </div>
      <div class="fb-faint" id="fb-aif-plan"></div>
    </div>`;
}

/** Runs a DME action through the open module's own guard. */
function fbAifEdGuard(title, fn) {
  return fbAifEdLayout().packed
    ? fbAifEdPackedKit().guard(title, fn)
    : fbDmeGuard(title, fn, { autoEnter: true });
}

/** Wire the buttons once and paint the page. */
function fbAifEdShow() {
  const page = fbEls['page-aif'];
  if (!page) return;
  if (!fbAifEdAvailable()) {
    fbShowPage('flashing');
    return;
  }
  if (!page.dataset.wired) {
    page.dataset.wired = '1';
    fbEls['aif-read'].onclick = () =>
      fbAifEdGuard('Read AIF', () => fbAifEdRead());
    fbEls['aif-import'].onclick = () => fbAifEdImport();
    fbEls['aif-export'].onclick = () => fbAifEdExport();
    fbEls['aif-revert'].onclick = () => {
      const s = fbAifEd();
      s.edit = s.base.slice();
      fbAifEdPaint();
    };
    fbEls['aif-clear'].onclick = () => {
      fbAifEd().edit.fill(0xff);
      fbAifEdPaint();
    };
    // Confirm before the guard starts the flasher.
    fbEls['aif-write'].onclick = async () => {
      if (fbState.running || !(await fbAifEdConfirmWrite())) return;
      await fbAifEdGuard('Write AIF', () => fbAifEdWrite(true));
    };
  }
  fbAifEdPaint();
}

// ---- fast flash bootloader ----
/** Bootloader stamp addresses, newest layout first; magic and flag bits. */
const FB_AIF_ED_LOADER_AT = [0x17140, 0x17080];
const FB_AIF_ED_LOADER_MAGIC = 'MS45BL';
const FB_AIF_ED_LOADER_BOOT_WINDOW = 0x02;

/**
 * Read the bootloader stamp during identify and remember it.
 * @returns {Promise<void>}
 */
async function fbAifEdReadLoader() {
  const d = fbState.dme;
  d.bootLoader = null;
  let answered = false;
  if (fbDmeIsMs45())
    for (const at of FB_AIF_ED_LOADER_AT) {
      try {
        const st = await ms45ReadCarBytes(
          at,
          at + 15,
          'ROMX',
          fbDmeReadProtocol()
        );
        if (!st || st.length < 8) continue;
        answered = true;
        if (
          String.fromCharCode(...st.subarray(0, 6)) !== FB_AIF_ED_LOADER_MAGIC
        )
          continue;
        d.bootLoader = { version: st[6], flags: st[7], stampAt: at };
        fbAifEdRemember(d.bootLoader);
        fbAifEdAdopt(d.bootLoader);
        return;
      } catch (e) {
        /* try the next address */
      }
    }
  const status = d.ident.programmingStatus;
  const stopped = !!status && status !== 'Normalbetrieb';
  // A running DME that answered without the stamp has no bootloader.
  if (!stopped) {
    if (answered) fbAifEdForget();
    return;
  }
  // A stopped DME may not answer: use the remembered bootloader.
  const r = fbAifEdRemembered();
  if (!r || r.version < 15) return;
  // Only for the same DME (hardware number and VIN).
  if (
    [
      [d.ident.hwRef, r.hwRef],
      [d.ident.vin, r.vin],
    ].some(([now, then]) => now && then && now !== then)
  )
    return;
  d.bootLoader = {
    version: r.version,
    flags: r.flags,
    stampAt: r.stampAt,
    remembered: true,
  };
  fbLog(
    `The DME is stopped in its loader (${fbDmeProgrammingStatus(status)}): using the fast flasher last identified on ${[r.hwRef, r.vin].filter(Boolean).join(' ') || 'this browser'}`
  );
  if (!d.identified) {
    d.identified = true;
    if (!d.ident.hwRef) d.ident.hwRef = r.hwRef || '';
  }
  fbAifEdAdopt(d.bootLoader);
}

/** Storage key of the last identified bootloader. */
const FB_AIF_ED_LOADER_KEY = 'bmweb-fast-bootloader';

/** @param {{version: number, flags: number, stampAt: number}} have */
function fbAifEdRemember(have) {
  const id = fbState.dme.ident;
  try {
    localStorage.setItem(
      FB_AIF_ED_LOADER_KEY,
      JSON.stringify({ ...have, hwRef: id.hwRef || '', vin: id.vin || '' })
    );
  } catch (e) {
    /* storage unavailable */
  }
}

function fbAifEdForget() {
  try {
    localStorage.removeItem(FB_AIF_ED_LOADER_KEY);
  } catch (e) {
    /* nothing kept */
  }
}

/** @returns {?{version: number, flags: number, stampAt: number, hwRef: string, vin: string}} */
function fbAifEdRemembered() {
  try {
    return JSON.parse(localStorage.getItem(FB_AIF_ED_LOADER_KEY) || 'null');
  } catch (e) {
    return null;
  }
}

/**
 * Use the bootloader as the fast flasher.
 * @param {{version: number, flags: number}} have
 */
function fbAifEdAdopt(have) {
  const d = fbState.dme;
  const status = d.ident.programmingStatus;
  const stopped = !!status && status !== 'Normalbetrieb';
  if (stopped && have.version < 15) return;
  // The bootloader runs first; note any older installed flasher.
  const resident =
    d.fastFlasher && !d.fastFlasher.bootLoader && d.fastFlasher.hooked
      ? d.fastFlasher.version
      : 0;
  d.fastFlasher = fbAifEdLoaderAsFlasher(have);
  if (resident) d.fastFlasher.resident = resident;
}

/**
 * The bootloader as a fast flasher detection record.
 * @param {{version: number, flags: number}} have
 * @returns {object}
 */
function fbAifEdLoaderAsFlasher(have) {
  return {
    version: have.version,
    flags: have.flags,
    bootLoader: have.version,
    hooked: true,
    ours: true,
    supported: true,
    mpc: true,
    reads: true,
    aifWipe: !!(have.flags & FB_AIF_ED_LOADER_BOOT_WINDOW),
    ready: true,
  };
}

/** Whether the editor is offered: an identified MS42, MS43 or MS45, or the dev UI. */
function fbAifEdAvailable() {
  const l = fbAifEdLayout();
  if (l.packed) return !!fbState[l.key].identified;
  if (fbDevUi()) return true;
  const d = fbState.dme;
  return !!(fbState.module === 'dme' && d && d.identified && fbDmeIsMs45());
}

/** Why the DME cannot be read or written here, or null. */
function fbAifEdWhyNot(write) {
  const l = fbAifEdLayout();
  if (l.packed)
    return fbState[l.key].identified
      ? null
      : 'Identify the DME on the Flashing tab first.';
  const d = fbState.dme;
  if (fbState.module !== 'dme' || !d || !d.identified)
    return 'Identify the DME on the Flashing tab first.';
  if (!fbDmeIsMs45()) return 'The AIF editor is for the MS42, MS43 and MS45.';
  if (typeof webBus === 'undefined' || !webBus.port || !webBus.port.setSignals)
    return 'Needs a cable that can hold the break line (Web Serial or a gateway).';
  if (write && typeof aifLog === 'undefined')
    return 'The AIF protocol client (core/flash/aif.js) is not loaded in this build.';
  return null;
}

/** What the staged log's write does, in one line. */
function fbAifEdPlanText(plan) {
  if (plan.path === 'none') return 'No changes staged.';
  const many = plan.slots.length > 1 ? 's' : '';
  if (fbAifEdLayout().packed)
    return plan.path === 'direct'
      ? `Writes slot${many} ${plan.slots.join(', ')}. Nothing is erased.`
      : 'Erases and rewrites the boot sector.';
  return plan.path === 'direct'
    ? `Write: direct over slot${many} ${plan.slots.join(', ')} -- only clears bits, no erase, the boot sector stays as it is.`
    : `Write: erases and rewrites the boot sector (${plan.slots.length} slot${plan.slots.length === 1 ? '' : 's'} changed, some bits set). Losing power or the cable leaves a DME only a BDM rig can recover.`;
}

function fbAifEdPaint() {
  const s = fbAifEd();
  const { slots } = fbAifEdLayout();
  const loaded = !!s.base;
  const plan = fbAifEdPlan();
  const whyRead = fbAifEdWhyNot(false);
  const whyWrite = fbAifEdWhyNot(true);
  fbEls['aif-read'].disabled = !!whyRead || fbState.running;
  fbEls['aif-read'].title =
    whyRead ||
    'Reads the log through the fast flasher and restarts the DME. Writes nothing.';
  fbEls['aif-export'].disabled = !loaded;
  fbEls['aif-revert'].disabled = !loaded || plan.path === 'none';
  fbEls['aif-clear'].disabled = !loaded || fbAifEdBlank(s.edit);
  // Only a log read from the DME can be written back.
  fbEls['aif-write'].disabled =
    !loaded ||
    s.source !== 'dme' ||
    plan.path === 'none' ||
    !!whyWrite ||
    fbState.running;
  fbEls['aif-write'].title =
    s.source === 'file'
      ? 'Read the log from the DME to write it back.'
      : whyWrite || '';

  if (!loaded) {
    fbEls['aif-head'].textContent = whyRead
      ? `Read the log from the DME (${whyRead.replace(/\.$/, '')}), or import one from a file.`
      : 'Read the log from the DME, or import one from a file.';
    fbEls['aif-table'].querySelector('tbody').innerHTML = '';
    fbEls['aif-detail'].hidden = true;
    fbEls['aif-plan'].textContent = '';
    return;
  }
  const used = fbAifEdUsed(s.edit);
  fbEls['aif-head'].textContent =
    `${s.sourceNote} · ${used} of ${slots} slots used` +
    (used === slots ? ' (full)' : ` · ${slots - used} free`);

  const tbody = fbEls['aif-table'].querySelector('tbody');
  tbody.innerHTML = '';
  for (let i = 0; i < slots; i++) {
    const slot = fbAifEdSlot(s.edit, i);
    const blank = fbAifEdBlank(slot);
    const hidden = !blank && i > used; // no reader sees it
    const c = fbAifEdClassOf(i);
    const f = (k) => esc(fbAifEdField(slot, fbAifEdFieldDef(k)));
    const tr = document.createElement('tr');
    tr.className = [
      i === s.sel ? 'active' : '',
      blank ? 'fb-aif-blank' : '',
      hidden ? 'fb-aif-unseen' : '',
    ].join(' ');
    tr.innerHTML = blank
      ? `<td class="fb-mono">${i}</td><td colspan="6" class="fb-faint">${c === 'same' ? 'free' : 'blank (staged)'}</td>`
      : `<td class="fb-mono">${i}</td><td class="fb-mono">${f('vin')}</td><td class="fb-mono">${f('date')}</td>` +
        `<td class="fb-mono">${f('zb')}</td><td class="fb-mono">${f('sw')}</td><td class="fb-mono">${f('tester')}</td><td class="fb-mono">${f('km')}</td>`;
    tr.innerHTML += `<td>${c === 'same' ? '' : `<span class="fb-aif-badge fb-aif-${c}" title="${esc(FB_AIF_ED_CLASS[c].title)}">${FB_AIF_ED_CLASS[c].label}</span>`}${hidden ? ' <span class="fb-aif-badge fb-aif-warn" title="A blank slot comes before it: every reader stops there">unseen</span>' : ''}</td>`;
    tr.onclick = () => {
      s.sel = i;
      fbAifEdPaint();
    };
    tbody.appendChild(tr);
  }
  fbAifEdPaintDetail();

  fbEls['aif-plan'].textContent = fbAifEdPlanText(plan);
}

function fbAifEdPaintDetail() {
  const s = fbAifEd();
  const l = fbAifEdLayout();
  const box = fbEls['aif-detail'];
  const i = s.sel;
  const slot = fbAifEdSlot(s.edit, i);
  const old = fbAifEdSlot(s.base, i);
  const blank = fbAifEdBlank(slot);
  const used = fbAifEdUsed(s.edit);
  box.hidden = false;
  const at = (l.start + i * l.slot).toString(16).toUpperCase();
  let html = `<div class="fb-row"><span class="fb-code">Slot ${i}</span><span class="fb-mono fb-faint">${l.chip}0x${at}</span><span class="fb-aif-gap"></span>`;
  if (blank) {
    html +=
      i === used
        ? '<button class="btn" id="fb-aif-new">New entry</button>'
        : '<span class="fb-faint">Entries go in the first free slot.</span>';
  } else {
    html +=
      '<button class="btn" id="fb-aif-zero" title="Every byte to 0x00: a clear, written directly. Readers still count the slot as used.">Zero</button>' +
      '<button class="btn" id="fb-aif-blank" title="Back to 0xFF: needs the rewrite, and every entry after it drops out of the walk.">Blank</button>';
  }
  if (!fbAifEdSame(slot, old))
    html += '<button class="btn" id="fb-aif-undo">Revert slot</button>';
  html += '</div>';

  if (!blank) {
    html += '<div class="fb-grid2 fb-aif-fields">';
    for (const f of l.fields) {
      // Amber: written directly; red: needs the rewrite.
      const c = fbAifEdFieldClass(slot, old, f);
      const cls = c === 'rewrite' ? ' fb-aif-sets' : c ? ' fb-aif-changed' : '';
      const was = c ? ` title="was ${esc(fbAifEdField(old, f))}"` : '';
      html +=
        `<label class="fb-dim" for="fb-aif-f-${f.key}">${f.label}</label>` +
        `<input class="modal-input fb-mono fb-aif-input${cls}" id="fb-aif-f-${f.key}" data-key="${f.key}"${was} ` +
        `spellcheck="false" autocomplete="off" value="${esc(fbAifEdField(slot, f))}">`;
    }
    html += '</div><div class="fb-faint" id="fb-aif-field-why"></div>';
  }

  // Hex view, colored as the fields.
  html += `<details class="fb-aif-raw" id="fb-aif-raw"${s.rawOpen ? ' open' : ''}><summary class="fb-faint">Raw bytes</summary><div class="fb-aif-hex">`;
  for (let r = 0; r < l.slot; r += 16) {
    html += `<span class="fb-aif-off">${r.toString(16).padStart(2, '0').toUpperCase()}</span>`;
    let ascii = '';
    for (let c = r; c < r + 16; c++) {
      if (c >= l.slot) {
        html += '<span></span>';
        continue;
      }
      const v = slot[c];
      const cls =
        v === old[c]
          ? ''
          : (v & old[c]) === v
            ? ' fb-aif-changed'
            : ' fb-aif-sets';
      html += `<input class="fb-aif-byte${cls}" data-at="${c}" maxlength="2" spellcheck="false" autocomplete="off" value="${v.toString(16).padStart(2, '0').toUpperCase()}">`;
      ascii += v >= 0x20 && v < 0x7f ? String.fromCharCode(v) : '.';
    }
    html += `<span class="fb-aif-ascii">${esc(ascii)}</span>`;
  }
  html += '</div></details>';
  box.innerHTML = html;

  const q = (id) => box.querySelector(id);
  q('#fb-aif-raw').ontoggle = () => {
    s.rawOpen = q('#fb-aif-raw').open;
  };
  if (q('#fb-aif-new'))
    q('#fb-aif-new').onclick = () => {
      slot.set(fbAifEdTemplate(s.edit));
      fbAifEdPaint();
    };
  if (q('#fb-aif-zero'))
    q('#fb-aif-zero').onclick = () => {
      slot.fill(0x00);
      fbAifEdPaint();
    };
  if (q('#fb-aif-blank'))
    q('#fb-aif-blank').onclick = () => {
      slot.fill(0xff);
      fbAifEdPaint();
    };
  if (q('#fb-aif-undo'))
    q('#fb-aif-undo').onclick = () => {
      slot.set(old);
      fbAifEdPaint();
    };
  // Apply on change, not per keystroke, so the caret stays put.
  box.querySelectorAll('.fb-aif-input').forEach((el) => {
    const f = fbAifEdFieldDef(el.dataset.key);
    el.onchange = () => {
      const why = fbAifEdSetField(slot, f, el.value);
      if (why) {
        q('#fb-aif-field-why').textContent = `${f.label}: ${why}.`;
        el.value = fbAifEdField(slot, f);
        return;
      }
      fbAifEdPaint();
    };
  });
  box.querySelectorAll('.fb-aif-byte').forEach((el) => {
    el.onfocus = () => el.select();
    el.onchange = () => {
      const v = el.value.trim();
      if (/^[0-9a-fA-F]{1,2}$/.test(v))
        slot[Number(el.dataset.at)] = parseInt(v, 16);
      fbAifEdPaint();
    };
  });
  box.querySelectorAll('input').forEach((el) => {
    el.onkeydown = (e) => {
      if (e.key === 'Enter') el.blur();
    };
  });
}

// ---- loading and saving ----
/** Load a log as both base and staged copy. */
function fbAifEdLoad(log, source, note) {
  const s = fbAifEd();
  s.base = log.slice();
  s.edit = log.slice();
  s.source = source;
  s.sourceNote = note;
  s.sel = Math.min(fbAifEdUsed(log), fbAifEdLayout().slots - 1);
  fbAifEdPaint();
}

/** Whether every used MS42/MS43 slot starts with a VIN. */
function fbAifEdLooksRight(log) {
  for (let i = 0; i < fbAifEdLayout().slots; i++) {
    const slot = fbAifEdSlot(log, i);
    if (slot[0] !== 0xff && fbAifEdVin6(slot) === null) return false;
  }
  return true;
}

/** Import a log or a full flash image; staged over a DME log if one was read. */
async function fbAifEdImport() {
  const file = await fbPickFile('.bin,application/octet-stream');
  if (!file) return;
  const bytes = await fbReadBytes(file);
  let log = null;
  const l = fbAifEdLayout();
  const end = l.start + l.len;
  if (bytes.length === l.len) log = bytes;
  else if (l.packed ? bytes.length === 0x80000 : bytes.length >= end)
    log = bytes.slice(l.start, end);
  if (l.packed && !(log && fbAifEdLooksRight(log))) {
    await fbMessage(
      `${file.name} has no ${l.key.toUpperCase()} log in it. Pick an exported log or a full read.`,
      'AIF editor'
    );
    return;
  }
  if (!log) {
    await fbMessage(
      `${file.name} is ${bytes.length} bytes: the editor takes a log (${FB_AIF_ED_LEN} bytes, from Export) or a whole external flash image.`,
      'AIF editor'
    );
    return;
  }
  const s = fbAifEd();
  if (s.base && s.source === 'dme') {
    s.edit = log.slice();
    fbSetStatus(
      `AIF editor: ${file.name} staged over the DME's log; Write to put it on the DME`
    );
    fbAifEdPaint();
  } else fbAifEdLoad(log, 'file', `From ${file.name}`);
}

function fbAifEdExport() {
  const s = fbAifEd();
  if (!s.edit) return;
  const { vin, hwRef } = fbAifEdIdent();
  const who = [vin, hwRef].filter(Boolean).join('_') || 'dme';
  const at = fbAifEdLayout().start.toString(16).toUpperCase();
  fbSaveBytes(`${who}_AIF_0x${at}.bin`, s.edit);
}

// ---- DME ----
/** Read the log through the flasher and restart the DME. */
async function fbAifEdRead() {
  const why = fbAifEdWhyNot(false);
  if (why) {
    await fbMessage(why, 'Read AIF');
    return;
  }
  if (fbAifEdLayout().packed) return fbAifEdPackedRead();
  const d = fbState.dme;
  let log = null;
  await fbDmeFastFlash({
    title: 'Read AIF',
    operation: 'aif-read',
    what: 'read',
    noFasterLine: true,
    confirm: 'Read the programming log? Engine off.',
    note: `DME ${d.ident.hwRef} / ${fbDmeFlasherNote()} / AIF read`,
    push: async (client, cb) => {
      cb.stage('Reading the programming log');
      log = await fastFlashWire.readArea(
        client,
        FB_AIF_ED_START,
        FB_AIF_ED_LEN,
        (n) => cb.progress(Math.floor((n * 90) / FB_AIF_ED_LEN))
      );
      cb.stage('Restarting the DME');
      await client.reset();
      return { skipped: false, summary: `read ${fbAifEdUsed(log)} entries` };
    },
    after: async () => {},
  });
  if (log) fbAifEdLoadRead(log);
}

/** Loads a log just read from the DME. */
function fbAifEdLoadRead(log) {
  const t = new Date();
  const p = (n) => String(n).padStart(2, '0');
  fbAifEdLoad(
    log,
    'dme',
    `Read from ${fbAifEdIdent().hwRef || 'the DME'} at ${p(t.getHours())}:${p(t.getMinutes())}`
  );
}

/** Where the info block (request 0x0D) gives the log's address. */
const FB_AIF_ED_INFO = 0x0d;
const FB_AIF_ED_INFO_AT = 60;

/**
 * Logs the newest entry of the open MS42's or MS43's log. Read only.
 * @param {object} stock - ms42Stock or ms43Stock
 */
async function fbAifEdLogNewest(stock) {
  const l = fbAifEdLayout();
  const log = await stock.session(
    async (io) => {
      const at = (await io.ask([FB_AIF_ED_INFO]))?.slice(
        FB_AIF_ED_INFO_AT,
        FB_AIF_ED_INFO_AT + 3
      );
      if (!at || at.length < 3) throw new Error('not answered');
      return io.read((at[0] << 16) | (at[1] << 8) | at[2], l.len);
    },
    { onTrace: (t) => flashLog.trace(t) }
  );
  if (!fbAifEdLooksRight(log)) throw new Error('the log was not found');
  const used = fbAifEdUsed(log);
  if (!used) {
    fbLog('Coding data: the log is empty');
    return;
  }
  const slot = fbAifEdSlot(log, used - 1);
  const f = (key) => fbAifEdField(slot, fbAifEdFieldDef(key)) || '-';
  fbLog(
    `Coding data: VIN ${f('vin')} · date ${f('date')} · index ${f('index')}`
  );
  fbLog(
    `    software ${f('sw')} · assembly ${f('zb')} · official ${f('office')}`
  );
  const km = f('km') === '-' ? '' : ` · ${f('km')} km`;
  fbLog(`    tester ${f('tester')} · dealer ${f('dealer')}${km}`);
  fbLog(`    programmed ${used} ${used === 1 ? 'time' : 'times'}`);
}

/** The open MS42's or MS43's fast flasher and page helpers. */
function fbAifEdPackedKit() {
  return fbState.module === 'ms42'
    ? { fast: ms42Fast, session: fbMs42FastSession, guard: fbMs42Guard }
    : { fast: ms43Fast, session: fbMs43FastSession, guard: fbMs43Guard };
}

/** Reads the MS42's or MS43's log through the fast flasher. Read only. */
async function fbAifEdPackedRead() {
  const l = fbAifEdLayout();
  let log = null;
  await fbAifEdPackedKit().session(
    'Read AIF',
    'aif-read',
    async (link, ui) => {
      ui.stage('Reading the programming log');
      const got = await link.read(l.start, l.len, (n) =>
        ui.push(Math.floor((100 * n) / l.len))
      );
      if (!fbAifEdLooksRight(got))
        throw new Error('This DME keeps its log somewhere else.');
      log = got;
      return '';
    },
    false
  );
  if (log) fbAifEdLoadRead(log);
}

/**
 * Writes the staged log into the MS42's or MS43's boot sector and verifies it.
 * Refuses unless the DME's log still matches the one the edits were made on.
 */
async function fbAifEdPackedWrite() {
  const l = fbAifEdLayout();
  const s = fbAifEd();
  const base = s.base.slice();
  const staged = s.edit.slice();
  const { fast, session } = fbAifEdPackedKit();
  const area = fast.AIF_AREA;
  let wrote = false;
  await session(
    'Write AIF',
    'aif-write',
    async (link, ui) => {
      ui.stage('Reading the boot sector');
      const cur = await link.read(0, fast.ISN_SECTOR_LEN);
      const again = await link.read(0, fast.ISN_SECTOR_LEN);
      if (!fbAifEdSame(cur, again))
        throw new Error('The boot sector read back differently twice.');
      flashLog.attach('boot_sector_before.bin', cur);
      const now = cur.slice(...area);
      if (!fbAifEdSame(now, staged)) {
        if (!fbAifEdSame(now, base))
          throw new Error('The log on the DME has changed. Read it again.');
        const next = cur.slice();
        next.set(staged, l.start);
        ui.stage('Writing the programming log');
        const erased = await link.writeIsnSector(
          cur,
          next,
          (n, total) => ui.push(Math.floor((100 * n) / total)),
          area
        );
        flashLog.note(
          erased
            ? 'Erased and rewrote the 16 KB boot sector'
            : 'Wrote the log without an erase'
        );
      }
      wrote = true;
      ui.push(100);
      return '';
    },
    true
  );
  if (wrote) s.base = staged;
  fbAifEdPaint();
}

/**
 * Confirmation text for the write.
 * @param {{path: string, slots: number[]}} plan
 * @returns {string}
 */
function fbAifEdWriteQuestion(plan) {
  if (fbAifEdLayout().packed && plan.path === 'rewrite')
    return (
      'Erases the boot sector and writes it back with the edited log.\n\n' +
      "Keep the ignition on, a charger on the battery and the cable plugged in. If it's cut off, the DME may need Boot Mode to recover.\n\nWrite the log?"
    );
  return plan.path === 'rewrite'
    ? `Erases the boot sector and writes it back with the edited log (${plan.slots.length} slot${plan.slots.length === 1 ? '' : 's'} changed).\n\n` +
        'Losing power or the cable leaves a DME only a BDM rig can recover. Keep a charger on the battery.\n\nWrite the log?'
    : `Writes slot${plan.slots.length > 1 ? 's' : ''} ${plan.slots.join(', ')}. Nothing is erased.\n\nWrite the log?`;
}

/**
 * Check and confirm the write before touching the DME.
 * @returns {Promise<boolean>}
 */
async function fbAifEdConfirmWrite() {
  const why = fbAifEdWhyNot(true);
  if (why) {
    await fbMessage(why, 'Write AIF');
    return false;
  }
  const plan = fbAifEdPlan();
  if (plan.path === 'none' || fbAifEd().source !== 'dme') return false;
  if (await fbConfirm(fbAifEdWriteQuestion(plan), 'Write AIF')) return true;
  flashLog.note('Write AIF not confirmed: nothing was sent to the car');
  return false;
}

/**
 * Write the staged log and verify it.
 *
 * - Refuse unless the DME's log still matches the base the edits were made on.
 * @param {boolean} [confirmed] - already confirmed
 */
async function fbAifEdWrite(confirmed = false) {
  const why = fbAifEdWhyNot(true);
  if (why) {
    await fbMessage(why, 'Write AIF');
    return;
  }
  const s = fbAifEd();
  const d = fbState.dme;
  const plan = fbAifEdPlan();
  if (plan.path === 'none' || s.source !== 'dme') return;
  if (fbAifEdLayout().packed) return fbAifEdPackedWrite();
  const base = s.base.slice();
  const next = s.edit.slice();
  const rewrite = plan.path === 'rewrite';
  // A loaded full image can spare the rewrite a boot area read.
  const sector =
    d.flash && d.flash.length >= FB_AIF_ED_END
      ? d.flash.slice(FB_AIF_ED_BOOT, FB_AIF_ED_END)
      : null;
  let wrote = false;
  await fbDmeFastFlash({
    title: 'Write AIF',
    operation: 'aif-write',
    what: 'aif',
    noFasterLine: true,
    confirmed,
    confirm: fbAifEdWriteQuestion(plan),
    note: `DME ${d.ident.hwRef} / ${fbDmeFlasherNote()} / AIF ${plan.path} write, slots ${plan.slots.join(',') || 'tail'}`,
    prepare: async () => ({ attach: ['aif_staged_0x1FB34.bin', next] }),
    push: async (client, cb) => {
      // Finish any interrupted rewrite first.
      const finished = await aifLog.finishInterrupted(client, cb);
      cb.stage('Reading the programming log');
      const now = await fastFlashWire.readArea(
        client,
        FB_AIF_ED_START,
        FB_AIF_ED_LEN
      );
      if (finished && fbAifEdSame(now, next)) {
        cb.note('the interrupted rewrite was this write: nothing more to send');
      } else {
        if (!fbAifEdSame(now, base)) {
          if (!finished)
            throw new Error(
              'The log on the DME is not the one the edits were made against (read it again). Nothing was written.'
            );
          s.base = now.slice();
          throw new Error(
            'An interrupted write was finished first, and the log on the DME is not the one you edited. Check the edits and write again.'
          );
        }
        if (rewrite) {
          await aifLog.rewrite(client, next, cb, { sector });
        } else {
          const edits = plan.slots.map((i) => ({
            at: FB_AIF_ED_START + i * FB_AIF_ED_SLOT,
            bytes: fbAifEdSlot(next, i).slice(),
          }));
          await aifLog.writeDirect(client, edits, cb);
        }
      }
      cb.stage('Verifying the programming log');
      const back = await fastFlashWire.readArea(
        client,
        FB_AIF_ED_START,
        FB_AIF_ED_LEN
      );
      if (!fbAifEdSame(back, next)) {
        s.base = back.slice();
        throw new Error('The log read back differs from what was written.');
      }
      wrote = true;
      cb.stage('Restarting the DME');
      await client.reset();
      return { skipped: false, summary: `${plan.path} write verified` };
    },
    // Re-identify after the reset.
    after: () => fbDmeIdentify(true),
  });
  if (wrote) s.base = next.slice();
  fbAifEdPaint();
}
