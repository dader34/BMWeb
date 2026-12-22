/**
 * @file api32.dll, the EDIABAS interface, over a job runner the page
 * provides (host.ediabas.run). A job runs in the background while the
 * program polls apiState; set 0 is the system set, 1..n the job's sets.
 * - Writes to an ECU go through the page's runner and its checks.
 */

/** apiState answers. */
const EDIABAS_STATE = { busy: 0, ready: 1, break: 2, error: 3 };
/** Result formats (APIFORMAT_*). */
const EDIABAS_FORMAT = {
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
/** First error number of each family, as EDIABAS numbers them. */
const EDIABAS_ERROR_BASE = { IFH: 10, BIP: 60, SYS: 90, API: 120, NET: 150 };
/** The EDIABAS version reported to the program. */
const EDIABAS_VERSION = '7.3.0';

/**
 * Install api32.dll.
 * @param {Win32Host} host
 */
function win32Ediabas(host) {
  const m = host.mem;
  if (!host.modules.has('api32.dll')) host.addModule('api32.dll');
  /** handle -> session */
  const sessions = new Map();
  let nextHandle = 1;
  const S = (h) => sessions.get(h) || null;
  const str = (p) => (p ? host.str(p) : '');
  const bytes = (p, n) => (p && n ? Array.from(m.read(p, n)) : []);

  const newSession = () => {
    const s = {
      state: EDIABAS_STATE.ready,
      sets: [],
      error: { code: 0, text: '' },
      saved: new Map(),
      config: new Map(),
      variant: '',
      run: 0,
    };
    const h = nextHandle++;
    sessions.set(h, s);
    return h;
  };
  /** An error number and text from a runner's error ("IFH-0009: ..."). */
  const errorOf = (e) => {
    let text = String((e && e.message) || e || 'SYS-0000: Internal error');
    // the job runner's own words, as EDIABAS reports them
    if (/^no job code shipped/i.test(text))
      text = 'SYS-0002: Ecu object file not found';
    else if (/^no job /i.test(text)) text = 'SYS-0008: Job not found';
    const k = /\b(IFH|BIP|SYS|API|NET)-(\d{4})\b/.exec(text);
    const code = k ? EDIABAS_ERROR_BASE[k[1]] + Number(k[2]) : 90;
    return { code, text: k ? text.slice(k.index) : `SYS-0000: ${text}` };
  };
  /** Start a job; the program polls for the end. */
  const start = (h, ecu, job, arg) => {
    const s = S(h);
    if (!s) return;
    // EDIABAS takes a description file by name, with or without folder and extension
    const name = str(ecu)
      .replace(/^.*[\\/]/, '')
      .replace(/\.(prg|grp)$/i, '');
    const jobName = str(job);
    const run = ++s.run;
    s.state = EDIABAS_STATE.busy;
    s.sets = [];
    s.error = { code: 0, text: '' };
    s.variant = name.toUpperCase();
    const runner = host.ediabas && host.ediabas.run;
    const p = runner
      ? Promise.resolve().then(() => runner(name, jobName, arg))
      : Promise.reject(new Error('IFH-0027: IFH not found'));
    s.done = p.then(
      (r) => {
        if (s.run !== run || s.state !== EDIABAS_STATE.busy) return;
        const data = (r && r.sets) || [];
        if (r && r.variant) s.variant = String(r.variant).toUpperCase();
        const system = {
          VARIANTE: s.variant,
          OBJECT: s.variant.toLowerCase(),
          JOBNAME: jobName.toUpperCase(),
          SAETZE: data.length,
        };
        Object.defineProperty(system, '$types', {
          value: { VARIANTE: 6, OBJECT: 6, JOBNAME: 6, SAETZE: 3 },
        });
        s.sets = [system, ...data];
        s.state = EDIABAS_STATE.ready;
      },
      (e) => {
        if (s.run !== run || s.state !== EDIABAS_STATE.busy) return;
        s.error = errorOf(e);
        s.state = EDIABAS_STATE.error;
      }
    );
    // the running job, for a poll's sleep to end when it does
    const done = s.done;
    host.ediabasJob = done;
    done.then(() => {
      if (host.ediabasJob === done) host.ediabasJob = null;
    });
  };
  /** Wait for a running job, as EDIABAS's result and error calls do. */
  const settled = (fn) =>
    function* (h, ...rest) {
      const s = S(h);
      while (s && s.state === EDIABAS_STATE.busy && s.done) yield s.done;
      return fn.call(this, h, ...rest);
    };
  /** A result's value and format, or null (and the session's error set). */
  const result = (h, name, set) => {
    const s = S(h);
    if (!s || s.state !== EDIABAS_STATE.ready) return null;
    const row = s.sets[set];
    const key = str(name).toUpperCase();
    if (!row || !(key in row)) {
      s.error = { code: 134, text: 'API-0014: Result not found' };
      return null;
    }
    const v = row[key];
    const known = row.$types && row.$types[key];
    const format =
      known !== undefined
        ? known
        : Array.isArray(v) || v instanceof Uint8Array
          ? EDIABAS_FORMAT.binary
          : typeof v === 'string'
            ? EDIABAS_FORMAT.text
            : Number.isInteger(v)
              ? EDIABAS_FORMAT.long
              : EDIABAS_FORMAT.real;
    return { v, format };
  };
  const num = (r) =>
    typeof r.v === 'number'
      ? r.v
      : typeof r.v === 'string'
        ? Number(r.v) || 0
        : 0;
  const writeDouble = (p, v) => {
    const b = new Uint8Array(new Float64Array([v]).buffer);
    m.write(p, b);
  };
  /** A value as EDIABAS gives it as text, with an optional printf format. */
  const asText = (r, fmt) => {
    const v = r.v;
    if (Array.isArray(v) || v instanceof Uint8Array)
      return Array.from(v, (x) =>
        x.toString(16).padStart(2, '0').toUpperCase()
      ).join(' ');
    const f = /%[-0]?(\d*)(?:\.(\d+))?([dixXfs])/.exec(fmt || '');
    if (f && typeof v === 'number') {
      const prec = f[2] === undefined ? 6 : Number(f[2]);
      let t =
        f[3] === 'f'
          ? v.toFixed(prec)
          : f[3] === 'x'
            ? (v >>> 0).toString(16)
            : f[3] === 'X'
              ? (v >>> 0).toString(16).toUpperCase()
              : String(Math.trunc(v));
      if (f[1]) t = t.padStart(Number(f[1]), fmt.includes('%0') ? '0' : ' ');
      return t;
    }
    if (typeof v === 'number' && r.format === EDIABAS_FORMAT.real)
      return v.toFixed(6);
    return String(v);
  };
  /** A result's bytes: binary as is, text as its CP1252 bytes. */
  const rawBytes = (v) => {
    if (Array.isArray(v) || v instanceof Uint8Array) return Array.from(v);
    if (typeof v !== 'string') return [];
    return Array.from(v, (ch) => {
      const b = charToCp1252(ch.charCodeAt(0));
      return b >= 0 ? b : 0x3f;
    });
  };
  /** Getter of a fixed-size number: write(p, value). */
  const getter = (write) => [
    4,
    (h, p, name, set) => {
      const r = result(h, name, set);
      if (!r) return 0;
      write(p, num(r));
      return 1;
    },
  ];

  const table = {
    ___apiCheckVersion: [
      2,
      (compat, p) => {
        if (p) host.putStr(p, EDIABAS_VERSION, 32);
        return 1;
      },
    ],
    ___apiInit: [
      1,
      (p) => {
        m.w32(p, newSession());
        return 1;
      },
    ],
    ___apiInitExt: [
      5,
      (p) => {
        m.w32(p, newSession());
        return 1;
      },
    ],
    ___apiEnd: [1, (h) => (sessions.delete(h), 0)],
    ___apiSwitchDevice: [3, () => 1],
    ___apiJob: [5, (h, ecu, job, para) => (start(h, ecu, job, str(para)), 0)],
    ___apiJobData: [
      6,
      (h, ecu, job, para, len) => (
        start(h, ecu, job, Uint8Array.from(bytes(para, len))),
        0
      ),
    ],
    ___apiJobExt: [
      9,
      (h, ecu, job, std, stdLen, para, len) => (
        start(h, ecu, job, Uint8Array.from(bytes(para, len))),
        0
      ),
    ],
    ___apiJobInfo: [
      2,
      (h, p) => {
        const s = S(h);
        if (p) host.putStr(p, '', 2);
        return s && s.state === EDIABAS_STATE.busy ? 0 : 100;
      },
    ],
    ___apiState: [1, (h) => (S(h) ? S(h).state : EDIABAS_STATE.error)],
    ___apiStateExt: [2, (h) => (S(h) ? S(h).state : EDIABAS_STATE.error)],
    ___apiBreak: [
      1,
      (h) => {
        const s = S(h);
        if (s && s.state === EDIABAS_STATE.busy) {
          s.state = EDIABAS_STATE.break;
          s.error = { code: 134, text: 'API-0014: Job aborted' };
        }
        return 0;
      },
    ],
    ___apiErrorCode: [1, (h) => (S(h) ? S(h).error.code : 0)],
    ___apiErrorText: [
      3,
      (h, p, n) => {
        const s = S(h);
        host.putStr(p, s ? s.error.text : '', n);
        return 0;
      },
    ],
    ___apiResultChar: getter((p, v) => m.w8(p, v & 0xff)),
    ___apiResultByte: getter((p, v) => m.w8(p, v & 0xff)),
    ___apiResultInt: getter((p, v) => m.w16(p, v & 0xffff)),
    ___apiResultWord: getter((p, v) => m.w16(p, v & 0xffff)),
    ___apiResultLong: getter((p, v) => m.w32(p, v | 0)),
    ___apiResultDWord: getter((p, v) => m.w32(p, v >>> 0)),
    ___apiResultReal: getter(writeDouble),
    ___apiResultText: [
      5,
      (h, p, name, set, fmt) => {
        const r = result(h, name, set);
        if (!r) return 0;
        // back to the ANSI bytes the job produced, so binary text (a packed FA) survives
        const ansi = rawBytes(asText(r, str(fmt)));
        host.putStr(p, String.fromCharCode(...ansi.slice(0, 1023)), 1024);
        return 1;
      },
    ],
    ___apiResultBinary: [
      5,
      (h, p, lenp, name, set) => {
        const r = result(h, name, set);
        if (!r) return 0;
        const b = rawBytes(r.v);
        const n = Math.min(b.length, 1024);
        m.write(p, Uint8Array.from(b.slice(0, n)));
        if (lenp) m.w16(lenp, n);
        return 1;
      },
    ],
    ___apiResultBinaryExt: [
      6,
      (h, p, lenp, size, name, set) => {
        const r = result(h, name, set);
        if (!r) return 0;
        const b = rawBytes(r.v);
        const n = Math.min(b.length, size);
        m.write(p, Uint8Array.from(b.slice(0, n)));
        if (lenp) m.w32(lenp, n);
        return 1;
      },
    ],
    ___apiResultFormat: [
      4,
      (h, p, name, set) => {
        const r = result(h, name, set);
        if (!r) return 0;
        m.w32(p, r.format);
        return 1;
      },
    ],
    ___apiResultNumber: [
      3,
      (h, p, set) => {
        const s = S(h);
        if (!s || s.state !== EDIABAS_STATE.ready || !s.sets[set]) return 0;
        m.w16(p, Object.keys(s.sets[set]).length);
        return 1;
      },
    ],
    ___apiResultName: [
      4,
      (h, p, index, set) => {
        const s = S(h);
        const row = s && s.sets[set];
        const key = row && Object.keys(row)[index - 1];
        if (!key) return 0;
        host.putStr(p, key, 64);
        return 1;
      },
    ],
    ___apiResultSets: [
      2,
      (h, p) => {
        const s = S(h);
        if (!s || s.state !== EDIABAS_STATE.ready) return 0;
        m.w16(p, Math.max(0, s.sets.length - 1));
        return 1;
      },
    ],
    ___apiResultVar: [
      2,
      (h, p) => {
        const s = S(h);
        if (!s) return 0;
        host.putStr(p, s.variant, 64);
        return 1;
      },
    ],
    ___apiResultsNew: [
      1,
      (h) => {
        const s = S(h);
        if (!s) return 0;
        const id = nextHandle++;
        s.saved.set(id, s.sets);
        return id;
      },
    ],
    ___apiResultsScope: [
      2,
      (h, id) => {
        const s = S(h);
        if (!s || !s.saved.has(id)) return 0;
        s.sets = s.saved.get(id);
        s.state = EDIABAS_STATE.ready;
        return 1;
      },
    ],
    ___apiResultsDelete: [2, (h, id) => (S(h) && S(h).saved.delete(id), 0)],
    ___apiGetConfig: [
      3,
      (h, name, p) => {
        const s = S(h);
        const key = str(name).toUpperCase();
        const v =
          s && s.config.has(key)
            ? s.config.get(key)
            : {
                INTERFACE: 'STD:OBD',
                ECUPATH: 'C:\\EDIABAS\\ECU',
                TRACELEVEL: '0',
              }[key];
        if (v === undefined) return 0;
        host.putStr(p, v, 256);
        return 1;
      },
    ],
    ___apiSetConfig: [
      3,
      (h, name, value) => {
        const s = S(h);
        if (s) s.config.set(str(name).toUpperCase(), str(value));
        return 1;
      },
    ],
    ___apiTrace: [2, () => 1],
    // remote EDIABAS server; there is none
    _enableServer: [1, () => 0],
  };
  for (const name of Object.keys(table))
    if (/^___api(Result|Error)/.test(name))
      table[name] = [table[name][0], settled(table[name][1])];
  // the program may ask by the decorated name (___apiJob@20) or the plain one
  const defs = {};
  for (const [name, [n, fn]] of Object.entries(table)) {
    defs[`${name}@${4 * n}`] = [n, fn];
    defs[name] = [n, fn];
    defs[name.replace(/^_+/, '')] = [n, fn];
    defs[name.replace(/^_/, '')] = [n, fn];
  }
  host.define('api32.dll', defs);
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32Ediabas, EDIABAS_STATE, EDIABAS_FORMAT };
