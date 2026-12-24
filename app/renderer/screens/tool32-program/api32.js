/**
 * @file The EDIABAS programming interface (`api32.dll`) for a program on the
 * Win32 host. Its jobs run in BMWeb's own EDIABAS.
 */
/* exported win32Api32, API_STATE, API_FORMAT, apiErrorNumber, apiResultFormat */

/** What `apiState` reports. */
const API_STATE = { busy: 0, ready: 1, break: 2, error: 3 };

/** Result formats, as `apiResultFormat` reports them. */
const API_FORMAT = {
  char: 0,
  byte: 1,
  integer: 2,
  word: 3,
  long: 4,
  dword: 5,
  text: 6,
  binary: 7,
  real: 8,
};

/** First error number of each EDIABAS error family. */
const API_ERROR_BASE = { IFH: 10, BIP: 60, SYS: 90, API: 120, NET: 150 };

/**
 * The EDIABAS error number an error message names (`IFH-0009: ...`), or a
 * general one when it names none.
 * @param {string} text
 * @returns {number}
 */
function apiErrorNumber(text) {
  const m = /\b(IFH|BIP|SYS|API|NET)-(\d{4})\b/.exec(String(text));
  if (!m) return 100;
  return API_ERROR_BASE[m[1]] + Number(m[2]);
}

/**
 * The format a result value is reported in.
 * @param {any} v
 * @param {string|number} [declared] - The type the job declares or its format, when known.
 * @returns {number}
 */
function apiResultFormat(v, declared) {
  if (typeof declared === 'number') return declared;
  const d = String(declared || '').toLowerCase();
  if (typeof v === 'string') return API_FORMAT.text;
  if (v && typeof v === 'object') return API_FORMAT.binary;
  if (d in API_FORMAT && d !== 'text' && d !== 'binary') return API_FORMAT[d];
  if (d === 'int') return API_FORMAT.integer;
  if (d === 'unsigned int') return API_FORMAT.word;
  if (d === 'unsigned long') return API_FORMAT.dword;
  if (d === 'unsigned char') return API_FORMAT.byte;
  if (typeof v === 'number' && !Number.isInteger(v)) return API_FORMAT.real;
  if (typeof v === 'boolean') return API_FORMAT.integer;
  return API_FORMAT.long;
}

/**
 * A real number as EDIABAS writes it: `1.234500E+001`.
 * @param {number} v
 * @returns {string}
 */
function apiRealText(v) {
  if (!Number.isFinite(v)) return String(v);
  const [mant, exp] = v.toExponential(6).split('e');
  const n = Number(exp);
  return `${mant}E${n < 0 ? '-' : '+'}${String(Math.abs(n)).padStart(3, '0')}`;
}

/** Integer result types of a text format: [bits, signed]. */
const API_TEXT_INTEGER = {
  C: [8, true],
  B: [8, false],
  I: [16, true],
  W: [16, false],
  L: [32, true],
  D: [32, false],
};

/**
 * A number in an EDIABAS text format, `[-][0][width][.digits]type` with the
 * type one of C B I W L D (integers), R (real), T (text) or X (hex).
 * @param {number} v
 * @param {string} format
 * @returns {string|null} The text, or null when the format is not one.
 */
function apiFormatText(v, format) {
  const f = /^(-)?(0)?(\d+)?(?:\.(\d+))?([CBIWLDRTX])$/i.exec(format.trim());
  if (!f) return null;
  const type = f[5].toUpperCase();
  let t;
  if (type === 'X') {
    t = (v >>> 0).toString(16);
    t = f[5] === 'X' ? t.toUpperCase() : t;
  } else if (type === 'R') {
    t = f[4] === undefined ? apiRealText(v) : v.toFixed(Number(f[4]));
  } else if (type === 'T') {
    t = Number.isInteger(v) ? String(v) : apiRealText(v);
  } else {
    const [bits, signed] = API_TEXT_INTEGER[type];
    const n = Math.trunc(v);
    if (bits === 32) t = String(signed ? n | 0 : n >>> 0);
    else {
      const low = n & ((1 << bits) - 1);
      t = String(signed && low >> (bits - 1) ? low - (1 << bits) : low);
    }
  }
  const width = Number(f[3] || 0);
  if (f[1]) return t.padEnd(width, ' ');
  return t.padStart(width, f[2] ? '0' : ' ');
}

/**
 * A job run for the program.
 * @callback ApiJobFn
 * @param {{ecu: string, job: string, para: string, paraBytes: Uint8Array, results: string}} call
 * @returns {Promise<{sets: object[], system?: object, types?: object}>}
 *   The data sets (the first is set 1) and the system set's values.
 */

/**
 * Install `api32.dll`.
 * @param {Win32Host} host
 * @param {{job: ApiJobFn, config?: object, version?: string}} opts
 * @returns {void}
 */
function win32Api32(host, opts) {
  const m = host.mem;
  const config = new Map(
    Object.entries({
      EdiabasVersion: opts.version || '7.3.0',
      IfhVersion: opts.version || '7.3.0',
      EdiabasIniPath: opts.dir || 'C:\\EDIABAS\\BIN',
      EcuPath: 'C:\\EDIABAS\\ECU',
      SimulationPath: 'C:\\EDIABAS\\SIM',
      TracePath: 'C:\\EDIABAS\\TRACE',
      TraceSize: '1024',
      ApiTrace: '0',
      IfhTrace: '0',
      IfhnTrace: '0',
      SystemTraceSys: '0',
      SystemTraceBip: '0',
      SystemTraceIfh: '0',
      SystemTraceNet: '0',
      BipDebugLevel: '0',
      BipErrorLevel: '0',
      UbattHandling: '0',
      IgnitionHandling: '0',
      TaskPriority: '0',
      SystemResults: '1',
      RetryComm: '1',
      Simulation: '0',
      Interface: 'STD:OBD',
      NetworkProtocol: 'TCP',
      ShowIcon: '0',
      LogLevel: '0',
      Session: '',
      ...(opts.config || {}),
    }).map(([k, v]) => [k.toUpperCase(), String(v)])
  );
  const sessions = new Map();
  let nextHandle = 1;
  const blank = () => ({
    state: API_STATE.ready,
    sets: [{}],
    types: {},
    error: 0,
    errorText: '',
    pending: null,
    info: '',
    /** counts jobs started; a job overtaken by a newer one is dropped */
    run: 0,
    saved: new Map(),
    nextSaved: 1,
    varText: '',
  });
  const at = (h) => {
    if (!sessions.has(h)) sessions.set(h, blank());
    return sessions.get(h);
  };
  const raise = (s, code, text) => {
    s.error = code;
    s.errorText = text;
    return 0;
  };
  const upper = (o) => {
    const out = {};
    for (const [k, v] of Object.entries(o || {})) out[k.toUpperCase()] = v;
    return out;
  };

  const start = (h, call) => {
    const s = at(h);
    const run = ++s.run;
    s.state = API_STATE.busy;
    s.error = 0;
    s.errorText = '';
    s.info = '';
    s.sets = [{}];
    s.pending = Promise.resolve()
      .then(() => opts.job(call))
      .then(
        (r) => {
          if (s.run !== run) return;
          const sets = (r.sets || []).map(upper);
          const system = {
            OBJECT: call.ecu.toLowerCase(),
            VARIANTE: call.ecu.toUpperCase(),
            JOBNAME: call.job.toUpperCase(),
            SAETZE: sets.length,
            JOBSTATUS: '',
            UBATTCURRENT: -1,
            UBATTHISTORY: -1,
            IGNITIONCURRENT: -1,
            IGNITIONHISTORY: -1,
            ...upper(r.system),
          };
          s.sets = [system, ...sets];
          s.types = upper(r.types);
          s.state = API_STATE.ready;
        },
        (e) => {
          if (s.run !== run) return;
          const text = String((e && e.message) || e);
          s.state = API_STATE.error;
          s.error = (e && e.code) || apiErrorNumber(text);
          s.errorText = text;
        }
      )
      .then(() => {
        if (s.run === run) s.pending = null;
      });
  };
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  /** Let a running job finish before its results are read. */
  const settled = function* (h) {
    const s = at(h);
    while (s.pending) yield s.pending;
    return s;
  };
  /** A result's value, or undefined with the error set. */
  const value = (s, name, set) => {
    const n = host.str(name).toUpperCase();
    const row = s.sets[set];
    if (!row || !(n in row)) {
      raise(s, 134, 'API-0014: RESULT NOT FOUND');
      return undefined;
    }
    return row[n];
  };
  const bytesOf = (v) => {
    if (typeof v === 'string')
      return Array.from(v, (c) => {
        const b = charToCp1252(c.charCodeAt(0));
        return b >= 0 ? b : 0x3f;
      });
    if (v && typeof v === 'object') return Array.from(v);
    return [Number(v) & 0xff];
  };
  const numberOf = (v) => {
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string') {
      const t = v.trim();
      const n = /^0x/i.test(t) ? parseInt(t, 16) : parseFloat(t);
      return Number.isFinite(n) ? n : 0;
    }
    return 0;
  };
  const textOf = (v, format) => {
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object')
      return Array.from(v, (b) => String.fromCharCode(b & 0xff)).join('');
    if (typeof v === 'boolean') return v ? '1' : '0';
    const formatted = format ? apiFormatText(v, format) : null;
    if (formatted !== null) return formatted;
    return Number.isInteger(v) ? String(v) : apiRealText(v);
  };
  // text as the program's ANSI bytes (CP1252), so binary text survives
  const put = (buf, s, max = 1024) => {
    const n = Math.min(s.length, max - 1);
    for (let i = 0; i < n; i++) {
      const b = charToCp1252(s.charCodeAt(i));
      m.w8(buf + i, b >= 0 ? b : 0x3f);
    }
    m.w8(buf + n, 0);
  };
  /** A numeric result call writing `size` bytes. */
  const numeric = (size, real) => [
    4,
    function* (h, buf, name, set) {
      const s = yield* settled(h);
      const v = value(s, name, set & 0xffff);
      if (v === undefined) return 0;
      const n = numberOf(v);
      if (real) {
        const b = new Uint8Array(new Float64Array([n]).buffer);
        for (let i = 0; i < 8; i++) m.w8(buf + i, b[i]);
      } else if (size === 1) m.w8(buf, n & 0xff);
      else if (size === 2) m.w16(buf, n & 0xffff);
      else m.w32(buf, n >>> 0);
      return 1;
    },
  ];
  const job = (h, ecu, name, para, paraBytes, results) =>
    start(h, {
      ecu: host.str(ecu),
      job: host.str(name),
      para,
      paraBytes,
      results: results ? host.str(results) : '',
    });
  const bytesAt = (p, n) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = m.r8(p + i);
    return out;
  };
  const asText = (b) => Array.from(b, (c) => String.fromCharCode(c)).join('');

  const init = (ph) => {
    const h = nextHandle++;
    sessions.set(h, blank());
    m.w32(ph, h);
    return 1;
  };

  const calls = {
    __apiInit: [1, init],
    __apiInitExt: [5, init],
    __apiEnd: [
      1,
      (h) => {
        sessions.delete(h);
        return 0;
      },
    ],
    __apiSwitchDevice: [3, () => 1],
    __apiCheckVersion: [
      2,
      (compat, buf) => {
        if (buf) put(buf, opts.version || '7.3.0', 16);
        return 1;
      },
    ],
    __apiJob: [
      5,
      (h, ecu, name, para, results) => {
        const text = host.str(para);
        const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
        job(h, ecu, name, text, bytes, results);
        return 0;
      },
    ],
    __apiJobData: [
      6,
      (h, ecu, name, para, len, results) => {
        const bytes = bytesAt(para, len);
        job(h, ecu, name, asText(bytes), bytes, results);
        return 0;
      },
    ],
    __apiJobExt: [
      9,
      (h, ecu, name, std, stdLen, para, len, results) => {
        const bytes = bytesAt(para, len);
        job(h, ecu, name, asText(bytes), bytes, results);
        return 0;
      },
    ],
    __apiJobInfo: [
      2,
      (h, buf) => {
        const s = at(h);
        if (buf) put(buf, s.info);
        return s.pending ? 0 : 100;
      },
    ],
    __apiState: [
      1,
      function* (h) {
        const s = at(h);
        // a program polling in a loop gives the job a turn here
        if (s.pending) yield Promise.race([s.pending, pause(15)]);
        return s.state;
      },
    ],
    __apiStateExt: [
      2,
      function* (h, timeout) {
        const s = at(h);
        if (s.pending)
          yield Promise.race([s.pending, pause(Math.min(timeout, 5000))]);
        return s.state;
      },
    ],
    __apiBreak: [
      1,
      (h) => {
        const s = at(h);
        if (s.pending) {
          // the job's own end no longer counts
          s.run++;
          s.pending = null;
          s.state = API_STATE.break;
          raise(s, 121, 'API-0001: USER BREAK');
          if (opts.onBreak) opts.onBreak();
        }
        return 0;
      },
    ],
    __apiErrorCode: [1, (h) => at(h).error],
    __apiErrorText: [
      3,
      (h, buf, size) => {
        const s = at(h);
        put(buf, s.error ? s.errorText : 'NO_ERROR', size || 256);
        return 0;
      },
    ],
    __apiSetConfig: [
      3,
      (h, name, text) => {
        config.set(host.str(name).toUpperCase(), host.str(text));
        return 1;
      },
    ],
    __apiGetConfig: [
      3,
      (h, name, buf) => {
        const v = config.get(host.str(name).toUpperCase());
        if (v === undefined)
          return raise(at(h), 126, 'API-0006: ACCESS DENIED');
        put(buf, v, 256);
        return 1;
      },
    ],
    __apiTrace: [2, () => 0],
    __apiResultSets: [
      2,
      function* (h, pn) {
        const s = yield* settled(h);
        if (s.state === API_STATE.error) return 0;
        m.w16(pn, Math.max(0, s.sets.length - 1));
        return 1;
      },
    ],
    __apiResultNumber: [
      3,
      function* (h, pn, set) {
        const s = yield* settled(h);
        const row = s.sets[set & 0xffff];
        if (!row) return raise(s, 134, 'API-0014: RESULT NOT FOUND');
        m.w16(pn, Object.keys(row).length);
        return 1;
      },
    ],
    __apiResultName: [
      4,
      function* (h, buf, index, set) {
        const s = yield* settled(h);
        const row = s.sets[set & 0xffff];
        const names = row ? Object.keys(row) : [];
        const i = (index & 0xffff) - 1;
        if (i < 0 || i >= names.length)
          return raise(s, 134, 'API-0014: RESULT NOT FOUND');
        put(buf, names[i], 64);
        return 1;
      },
    ],
    __apiResultFormat: [
      4,
      function* (h, pf, name, set) {
        const s = yield* settled(h);
        const v = value(s, name, set & 0xffff);
        if (v === undefined) return 0;
        m.w32(pf, apiResultFormat(v, s.types[host.str(name).toUpperCase()]));
        return 1;
      },
    ],
    __apiResultText: [
      5,
      function* (h, buf, name, set, format) {
        const s = yield* settled(h);
        const v = value(s, name, set & 0xffff);
        if (v === undefined) return 0;
        put(buf, textOf(v, format ? host.str(format) : ''));
        return 1;
      },
    ],
    __apiResultChar: numeric(1),
    __apiResultByte: numeric(1),
    __apiResultInt: numeric(2),
    __apiResultWord: numeric(2),
    __apiResultLong: numeric(4),
    __apiResultDWord: numeric(4),
    __apiResultReal: numeric(8, true),
    __apiResultBinary: [
      5,
      function* (h, buf, plen, name, set) {
        const s = yield* settled(h);
        const v = value(s, name, set & 0xffff);
        if (v === undefined) return 0;
        const b = bytesOf(v).slice(0, 1024);
        for (let i = 0; i < b.length; i++) m.w8(buf + i, b[i]);
        m.w16(plen, b.length);
        return 1;
      },
    ],
    __apiResultBinaryExt: [
      6,
      function* (h, buf, plen, max, name, set) {
        const s = yield* settled(h);
        const v = value(s, name, set & 0xffff);
        if (v === undefined) return 0;
        const b = bytesOf(v).slice(0, max);
        for (let i = 0; i < b.length; i++) m.w8(buf + i, b[i]);
        m.w32(plen, b.length);
        return 1;
      },
    ],
    __apiResultVar: [
      2,
      function* (h, buf) {
        const s = yield* settled(h);
        put(buf, String(s.sets[0].VARIANTE || ''), 64);
        return 1;
      },
    ],
    __apiResultsNew: [
      1,
      (h) => {
        const s = at(h);
        const id = s.nextSaved++;
        s.saved.set(id, { sets: s.sets, types: s.types });
        return id;
      },
    ],
    __apiResultsScope: [
      2,
      (h, id) => {
        const s = at(h);
        const keep = s.saved.get(id);
        if (keep) {
          s.sets = keep.sets;
          s.types = keep.types;
        }
        return 0;
      },
    ],
    __apiResultsDelete: [
      2,
      (h, id) => {
        at(h).saved.delete(id);
        return 0;
      },
    ],
    enableServer: [1, () => 1],
    enableMultiThreading: [1, () => 1],
    closeServer: [0, () => 1],
  };
  // the library exports each call plainly and with its stdcall decoration
  const table = {};
  for (const [name, def] of Object.entries(calls)) {
    table[name] = def;
    table[`_${name}@${def[0] * 4}`] = def;
  }
  host.define('api32.dll', table);
  // Tool32 takes the EDIABAS directory from where this library is loaded
  if (host.addModule && !host.modules.get('api32.dll'))
    host.addModule('api32.dll').path =
      `${opts.dir || 'C:\\EDIABAS\\BIN'}\\API32.DLL`;
  host.api32 = { sessions, config };
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    win32Api32,
    API_STATE,
    API_FORMAT,
    apiErrorNumber,
    apiResultFormat,
    apiRealText,
    apiFormatText,
  };
