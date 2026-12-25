/**
 * @file TIS's database driver (odbc32.dll) over SQLite, and the few Windows
 * calls TIS makes that the Windows layer lacks. The program's Oracle SQL is
 * turned into SQLite's on the way.
 */
/* exported win32Odbc */

/**
 * An encoder for a one-byte code page: text to bytes, '?' for what it lacks.
 * @param {string} label - a TextDecoder label
 * @returns {(s: string) => Uint8Array}
 */
function odbcEncoder(label) {
  const back = new Map();
  const all = new TextDecoder(label).decode(
    Uint8Array.from({ length: 256 }, (_, i) => i)
  );
  for (let i = all.length - 1; i >= 0; i--) back.set(all.charCodeAt(i), i);
  return (s) =>
    Uint8Array.from(s, (c) => {
      const b = back.get(c.charCodeAt(0));
      return b === undefined ? 0x3f : b;
    });
}

/** ODBC return codes. */
const ODBC = {
  ok: 0,
  info: 1,
  noData: 100,
  error: -1,
  invalid: -2,
  nts: -3,
  nullData: -1,
};
/** SQLSTATE of a text cut to its buffer, and the message with it. */
const ODBC_CUT = {
  state: '01004',
  text: '[BMWeb][SQLite] String data, right truncated',
};
/** A quoted text or name in SQL; a doubled quote stays inside. */
const ODBC_QUOTED = /('(?:[^']|'')*'|"(?:[^"]|"")*")/;

/**
 * Install odbc32.dll and odbccp32.dll.
 * @param {Win32Host} host
 * @param {{query: (sql: string, params: any[]) => object|Promise<object>,
 *   log?: (s: string) => void, encoding?: string}} opts - `query` answers
 *   {rows: any[][]} for a SELECT, {changes} otherwise, or {error};
 *   `encoding` is the code page the program reads text in.
 */
function win32Odbc(host, opts) {
  const m = host.mem;
  const log = opts.log || (() => {});
  const encode = odbcEncoder(opts.encoding || 'windows-1252');
  const decoder = new TextDecoder(opts.encoding || 'windows-1252');
  if (!host.modules.has('odbc32.dll')) host.addModule('odbc32.dll');
  if (!host.modules.has('odbccp32.dll')) host.addModule('odbccp32.dll');
  const handles = new Map();
  let next = 0x5100;
  const make = (o) => {
    const h = (next += 4);
    handles.set(h, o);
    return h;
  };
  const sqlStr = (p, n) => {
    n |= 0;
    if (!p) return '';
    if (n === ODBC.nts || n < 0) return host.str(p);
    return decoder.decode(m.read(p, n));
  };
  /** The object behind a handle; a new call on it drops its last error. */
  const use = (h) => {
    const o = handles.get(h);
    if (o) o.err = null;
    return o;
  };
  /** A size argument's 16 bits, signed. */
  const s16 = (v) => (v << 16) >> 16;
  const seqs = new Map();
  /** Change the SQL outside its quoted parts. */
  const outsideQuotes = (sql, change) =>
    sql
      .split(ODBC_QUOTED)
      .map((part, i) => (i % 2 ? part : change(part)))
      .join('');
  /** Oracle SQL to SQLite. */
  const translate = (sql) => {
    let s = outsideQuotes(sql, (p) => p.replace(/\s+/g, ' ')).trim();
    const seq = /^SELECT (\w+)\.NEXTVAL FROM DUAL$/i.exec(s);
    if (seq) return { seq: seq[1].toUpperCase() };
    s = outsideQuotes(s, (p) => p.replace(/\bFROM DUAL\b/gi, ''));
    // the program's work tables live for the session only
    const made = /^CREATE TABLE (\w+)/i.exec(s);
    if (made)
      return {
        pre: `DROP TABLE IF EXISTS temp.${made[1]}`,
        sql: s.replace(/^CREATE TABLE/i, 'CREATE TEMP TABLE'),
      };
    return { sql: s };
  };
  const setError = (o, state, text) => {
    o.err = { state, text };
    log('ODBC error ' + state + ' ' + text);
    return ODBC.error;
  };

  /**
   * Write one value into a bound column buffer.
   * @returns {boolean|undefined} true when a text was cut to its buffer
   */
  const putValue = (b, v) => {
    if (v === null || v === undefined) {
      if (b.len) m.w32(b.len, ODBC.nullData);
      return;
    }
    switch (b.type) {
      case 1: // SQL_C_CHAR
      case 99: {
        const bytes = encode(String(v));
        const k = Math.max(0, Math.min(bytes.length, b.max - 1));
        if (b.ptr && b.max > 0) {
          m.write(b.ptr, bytes.subarray(0, k));
          m.w8(b.ptr + k, 0);
        }
        if (b.len) m.w32(b.len, bytes.length);
        return bytes.length >= b.max;
      }
      case 4: // SQL_C_LONG
      case -16:
      case -18:
        m.w32(b.ptr, Number(v) | 0);
        if (b.len) m.w32(b.len, 4);
        return;
      case 5: // SQL_C_SHORT
      case -15:
      case -17:
        m.w16(b.ptr, Number(v) & 0xffff);
        if (b.len) m.w32(b.len, 2);
        return;
      case -6:
      case -26:
      case -28:
        m.w8(b.ptr, Number(v) & 0xff);
        if (b.len) m.w32(b.len, 1);
        return;
      case 8: {
        // SQL_C_DOUBLE
        const dv = new DataView(new ArrayBuffer(8));
        dv.setFloat64(0, Number(v), true);
        m.write(b.ptr, new Uint8Array(dv.buffer));
        if (b.len) m.w32(b.len, 8);
        return;
      }
      case 7: {
        const dv = new DataView(new ArrayBuffer(4));
        dv.setFloat32(0, Number(v), true);
        m.write(b.ptr, new Uint8Array(dv.buffer));
        if (b.len) m.w32(b.len, 4);
        return;
      }
      case 9:
      case 11: {
        // DATE / TIMESTAMP
        const t =
          /^(\d+)-(\d+)-(\d+)(?: (\d+):(\d+):(\d+))?/.exec(String(v)) || [];
        const f = t.slice(1).map((x) => Number(x || 0));
        m.w16(b.ptr, f[0]);
        m.w16(b.ptr + 2, f[1]);
        m.w16(b.ptr + 4, f[2]);
        if (b.type === 11) {
          m.w16(b.ptr + 6, f[3]);
          m.w16(b.ptr + 8, f[4]);
          m.w16(b.ptr + 10, f[5]);
          m.w32(b.ptr + 12, 0);
        }
        if (b.len) m.w32(b.len, b.type === 11 ? 16 : 6);
        return;
      }
      default:
        log('ODBC: column type ' + b.type + ' not handled');
    }
  };

  /** Read a bound parameter's value at execute time. */
  const paramValue = (p) => {
    const n = p.len ? m.r32(p.len) | 0 : ODBC.nts;
    if (n === ODBC.nullData) return null;
    switch (p.ctype) {
      case 1:
      case 99:
        return sqlStr(p.ptr, n === ODBC.nts ? -3 : n);
      case 4:
      case -16:
        return m.r32(p.ptr) | 0;
      case -18:
        return m.r32(p.ptr) >>> 0;
      case 5:
      case -15:
        return (m.r16(p.ptr) << 16) >> 16;
      case -17:
        return m.r16(p.ptr);
      case 8:
        return new DataView(m.read(p.ptr, 8).slice().buffer).getFloat64(
          0,
          true
        );
      default:
        log('ODBC: parameter type ' + p.ctype + ' not handled');
        return null;
    }
  };

  /** Run the statement; a generator, as the database answers later. */
  const execute = function* (o) {
    o.rows = null;
    o.at = 0;
    const t = translate(o.sql);
    const params = [];
    for (const [i, p] of [...o.params].sort((a, b) => a[0] - b[0]))
      params[i - 1] = paramValue(p);
    try {
      if (t.seq) {
        const v = (seqs.get(t.seq) || 0) + 1;
        seqs.set(t.seq, v);
        o.rows = [[v]];
      } else {
        if (t.pre) {
          const p = opts.query(t.pre, []);
          if (p && typeof p.then === 'function') yield p;
        }
        let r = opts.query(t.sql, params);
        if (r && typeof r.then === 'function') r = yield r;
        if (r.error) throw new Error(r.error);
        if (r.rows) o.rows = r.rows;
        else o.count = r.changes;
      }
      log(
        'SQL ' +
          t.sql +
          (params.length ? ' ' + JSON.stringify(params) : '') +
          (o.rows ? ' -> ' + o.rows.length + ' rows' : '')
      );
      return ODBC.ok;
    } catch (e) {
      log(
        'SQL FAILED ' +
          (t.sql || t.seq) +
          ' ' +
          JSON.stringify(params) +
          ': ' +
          e.message
      );
      return setError(o, '37000', '[BMWeb][SQLite] ' + e.message);
    }
  };

  const fetch = (o) => {
    if (!o.rows || o.at >= o.rows.length) return ODBC.noData;
    const row = o.rows[o.at++];
    let cut = false;
    for (const [col, b] of o.binds) if (putValue(b, row[col - 1])) cut = true;
    if (!cut) return ODBC.ok;
    o.err = ODBC_CUT;
    return ODBC.info;
  };

  host.define('odbc32.dll', {
    // SQLAllocConnect
    '#1': [2, (env, ph) => (m.w32(ph, make({ kind: 'dbc' })), ODBC.ok)],
    // SQLAllocEnv
    '#2': [1, (ph) => (m.w32(ph, make({ kind: 'env' })), ODBC.ok)],
    // SQLAllocStmt
    '#3': [
      2,
      (dbc, ph) => (
        m.w32(
          ph,
          make({ kind: 'stmt', binds: new Map(), params: new Map(), sql: '' })
        ),
        ODBC.ok
      ),
    ],
    // SQLBindCol
    '#4': [
      6,
      (h, col, type, ptr, max, len) => {
        const o = use(h);
        if (!o) return ODBC.invalid;
        if (ptr) o.binds.set(col, { type: (type << 16) >> 16, ptr, max, len });
        else o.binds.delete(col);
        return ODBC.ok;
      },
    ],
    // SQLConnect
    '#7': [
      7,
      function (h, dsn, n1, uid, n2) {
        log(
          'ODBC connect ' +
            sqlStr(dsn, (n1 << 16) >> 16) +
            ' as ' +
            sqlStr(uid, (n2 << 16) >> 16)
        );
        return opts.query
          ? ODBC.ok
          : setError(handles.get(h), '08001', 'no database');
      },
    ],
    // SQLDisconnect
    '#9': [1, () => ODBC.ok],
    // SQLError
    '#10': [
      8,
      (env, dbc, stmt, state, native, msg, max, plen) => {
        const o = handles.get(stmt) || handles.get(dbc) || handles.get(env);
        if (!o || !o.err) return ODBC.noData;
        const size = s16(max);
        if (size < 0) return ODBC.error;
        const { text } = o.err;
        host.putStr(state, o.err.state, 6);
        if (native) m.w32(native, 1);
        if (msg) host.putStr(msg, text, size);
        if (plen) m.w16(plen, text.length);
        o.err = null;
        return msg && text.length >= size ? ODBC.info : ODBC.ok;
      },
    ],
    // SQLExecDirect
    '#11': [
      3,
      function* (h, sql, n) {
        const o = use(h);
        if (!o) return ODBC.invalid;
        o.sql = sqlStr(sql, n);
        return yield* execute(o);
      },
    ],
    // SQLExecute
    '#12': [
      1,
      function* (h) {
        const o = use(h);
        return o ? yield* execute(o) : ODBC.invalid;
      },
    ],
    // SQLFetch
    '#13': [
      1,
      (h) => {
        const o = use(h);
        return o ? fetch(o) : ODBC.invalid;
      },
    ],
    // SQLFreeConnect
    '#14': [1, (h) => (handles.delete(h), ODBC.ok)],
    // SQLFreeEnv
    '#15': [1, (h) => (handles.delete(h), ODBC.ok)],
    // SQLFreeStmt
    '#16': [
      2,
      (h, opt) => {
        const o = use(h);
        if (!o) return ODBC.invalid;
        // close, drop, unbind, reset parameters
        if (opt === 0) o.rows = null;
        else if (opt === 1) handles.delete(h);
        else if (opt === 2) o.binds.clear();
        else if (opt === 3) o.params.clear();
        return ODBC.ok;
      },
    ],
    // SQLPrepare
    '#19': [
      3,
      (h, sql, n) => {
        const o = use(h);
        if (!o) return ODBC.invalid;
        o.sql = sqlStr(sql, n);
        o.rows = null;
        return ODBC.ok;
      },
    ],
    // SQLGetInfo
    '#45': [
      5,
      (h, type, ptr, max, plen) => {
        log('ODBC GetInfo ' + type);
        const o = use(h);
        const text = {
          6: 'BMWEB.DLL',
          7: '02.50.0000',
          17: 'Oracle',
          18: '07.03.0000',
          10: '02.50',
        }[type];
        if (text !== undefined) {
          const size = s16(max);
          if (ptr) host.putStr(ptr, text, size);
          if (plen) m.w16(plen, text.length);
          if (ptr && text.length >= size) {
            if (o) o.err = ODBC_CUT;
            return ODBC.info;
          }
        } else {
          if (ptr && max >= 4) m.w32(ptr, 0);
          else if (ptr) m.w16(ptr, 0);
          if (plen) m.w16(plen, 4);
        }
        return ODBC.ok;
      },
    ],
    // SQLSetConnectOption
    '#50': [
      3,
      (h, opt, v) => (log('ODBC SetConnectOption ' + opt + '=' + v), ODBC.ok),
    ],
    // SQLExtendedFetch
    '#59': [
      5,
      (h, kind, irow, pcrow, status) => {
        const o = use(h);
        if (!o) return ODBC.invalid;
        const r = fetch(o);
        const got = r === ODBC.ok || r === ODBC.info;
        if (pcrow) m.w32(pcrow, got ? 1 : 0);
        // a cut text is no change to the row's status here
        if (status && got) m.w16(status, 0);
        return r;
      },
    ],
    // SQLBindParameter
    '#72': [
      10,
      (h, i, io, ctype, stype, size, scale, ptr, max, len) => {
        const o = use(h);
        if (!o) return ODBC.invalid;
        o.params.set(i, { ctype: (ctype << 16) >> 16, ptr, max, len });
        return ODBC.ok;
      },
    ],
  });
  host.define('odbccp32.dll', {
    '#6': [
      3,
      function (a, b, c) {
        log('odbccp32 #6 ' + [a, b, c].map((x) => x.toString(16)).join(','));
        return 1;
      },
    ],
    '#8': [
      4,
      function (a, b, c, d) {
        log('odbccp32 #8 ' + [a, b, c, d].map((x) => x.toString(16)).join(','));
        return 1;
      },
    ],
  });

  // Windows calls the layer lacks
  host.define('user32.dll', {
    SetMessageQueue: [1, () => 1],
    InSendMessage: [0, () => 0],
    EnumChildWindows: [
      3,
      function* (parent, proc, lp) {
        const w = host.wm.win(parent);
        const list = w ? [...host.wm.descendants(w)] : [];
        for (const c of list) {
          if (c.destroyed) continue;
          if (!(yield host.callback(proc, [c.hwnd, lp]))) break;
        }
        return 1;
      },
    ],
  });
  host.define('gdi32.dll', {
    SetMapperFlags: [2, () => 0],
  });
  const k = host.apis;
  const call = (name, ...a) => k.get('kernel32.dll!' + name).fn.apply(host, a);
  host.define('kernel32.dll', {
    GetProcessVersion: [1, () => 0x40000],
    OutputDebugStringA: [1, (p) => (log('debug: ' + host.str(p)), 0)],
    OpenEventA: [3, () => 0],
    _hread: [3, (h, b, n) => call('_lread', h, b, n)],
    _hwrite: [3, (h, b, n) => call('_lwrite', h, b, n)],
    OpenFile: [
      3,
      function (name, of, style) {
        const path = host.str(name);
        const full = host.files.full(path);
        if (of) {
          m.w8(of, 136);
          host.putStr(of + 8, full, 128);
        }
        const exists = !!host.files.readFile(full);
        log(
          'OpenFile ' +
            path +
            ' style ' +
            style.toString(16) +
            (exists ? '' : ' (missing)')
        );
        if (style & 0x4000) return exists ? 1 : -1; // OF_EXIST
        if (!exists && !(style & 0x1000)) return -1;
        return style & 0x1000
          ? call('_lcreat', name, 0)
          : call('_lopen', name, style & 3);
      },
    ],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32Odbc, odbcEncoder };
