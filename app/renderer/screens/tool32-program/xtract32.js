/**
 * @file The description part of an ECU description file, both ways.
 *
 * Tool32 shows a job's comment, arguments and results, and the tables of a
 * file, by reading the file itself: a helper library (XTRACT32) tells it
 * where the description text and the tables are, then it reads those bytes.
 * BMWeb has the same information as exported data but not the files, so:
 *
 * - `tool32PrgFile` writes a file in the same layout that holds only the
 *   description text and the tables.
 * - `win32Xtract32` is that helper library: it answers from any file in
 *   the layout, a written one or an original.
 *
 * Layout (little-endian): the name `@EDIABAS OBJECT` at 0; at 0x84 the
 * offset of the table list, at 0x90 that of the description. The table
 * list is a count and 0x50 bytes per table: name (0x40), offset of its
 * cells, 0, columns, rows below the heading. Cells are zero-ended strings,
 * heading row first. The description is its length and then text lines
 * (`JOBNAME:`, `RESULT:`...) ended by a line feed. Everything from 0xa0 on
 * except the description's length is stored XOR 0xf7.
 */
/* exported tool32PrgFile, tool32Describe, win32Xtract32 */

/** The mask the file's body is stored under. */
const PRG_MASK = 0xf7;
/** Offsets in the file's heading. */
const PRG_HEAD = { size: 0xa0, tables: 0x84, description: 0x90 };
/** Bytes of one entry in the table list, and of the name in it. */
const PRG_TABLE_ENTRY = { size: 0x50, name: 0x40 };
/** What the helper library answers: fine, not such a file, cannot open it, no such table. */
const XTRACT_RESULT = { ok: 0, notObject: 0x66, noFile: 0x67, noTable: 400 };

/**
 * What a description file says about itself.
 * @typedef {object} Tool32Description
 * @property {{ecu?: string, origin?: string, revision?: string, author?: string, comment?: string}} [info]
 * @property {{name: string, comments?: string[],
 *   args?: {name: string, type?: string, comments?: string[]}[],
 *   results?: {name: string, type?: string, comment?: string|string[]}[]}[]} jobs
 * @property {{name: string, rows: string[][]}[]} [tables] - Heading row first.
 */

/**
 * Text as the file's single-byte characters.
 * @param {string} s
 * @returns {number[]}
 */
function prgChars(s) {
  const out = [];
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    out.push(c < 0x100 ? c : 0x3f);
  }
  return out;
}

/**
 * The description text of a file: one `KEY:value` line each.
 * @param {Tool32Description} d
 * @returns {string}
 */
function prgDescriptionText(d) {
  const lines = [];
  const add = (key, value) => {
    lines.push(`${key}:${String(value ?? '').replace(/[\r\n]+/g, ' ')}`);
  };
  const each = (key, list) => {
    const all = Array.isArray(list) ? list : String(list ?? '').split(/\r?\n/);
    for (const line of all.length ? all : ['']) add(key, line);
  };
  const info = d.info || {};
  add('ECU', info.ecu);
  add('ORIGIN', info.origin);
  add('REVISION', info.revision);
  add('AUTHOR', info.author);
  each('ECUCOMMENT', info.comment);
  for (const job of d.jobs) {
    add('JOBNAME', job.name);
    each('JOBCOMMENT', job.comments);
    for (const a of job.args || []) {
      add('ARG', a.name);
      add('ARGTYPE', a.type || 'string');
      each('ARGCOMMENT', a.comments);
    }
    for (const r of job.results || []) {
      add('RESULT', r.name);
      add('RESULTTYPE', r.type || 'string');
      each('RESULTCOMMENT', r.comment);
    }
  }
  return lines.map((l) => `${l}\n`).join('');
}

/**
 * A description file holding what BMWeb knows of an ECU file; it has no
 * job code, so it is only good for reading the description from.
 * @param {Tool32Description} d
 * @returns {Uint8Array}
 */
function tool32PrgFile(d) {
  const tables = (d.tables || []).map((t) => {
    const rows = t.rows || [];
    const columns = rows.length ? rows[0].length : 0;
    const cells = [];
    for (const row of rows)
      for (let c = 0; c < columns; c++) cells.push(...prgChars(row[c]), 0);
    return { name: t.name, columns, rows: Math.max(0, rows.length - 1), cells };
  });
  const text = prgChars(prgDescriptionText(d));
  let at = PRG_HEAD.size;
  for (const t of tables) {
    t.at = at;
    at += t.cells.length;
  }
  // four spare bytes: the list's count sits where the last table ends
  const listAt = at;
  at += 4 + tables.length * PRG_TABLE_ENTRY.size;
  const textAt = at;
  const out = new Uint8Array(textAt + 4 + text.length);
  const view = new DataView(out.buffer);
  out.set(prgChars('@EDIABAS OBJECT'), 0);
  view.setUint32(0x10, 1, true);
  view.setUint32(0x14, 0xffffffff, true);
  view.setUint32(PRG_HEAD.tables, listAt, true);
  view.setUint32(PRG_HEAD.description, textAt, true);
  for (const t of tables) out.set(t.cells, t.at);
  view.setUint32(listAt, tables.length, true);
  tables.forEach((t, i) => {
    const e = listAt + 4 + i * PRG_TABLE_ENTRY.size;
    out.set(prgChars(t.name).slice(0, PRG_TABLE_ENTRY.name - 1), e);
    view.setUint32(e + PRG_TABLE_ENTRY.name, t.at, true);
    view.setUint32(e + PRG_TABLE_ENTRY.name + 8, t.columns, true);
    view.setUint32(e + PRG_TABLE_ENTRY.name + 12, t.rows, true);
  });
  out.set(text, textAt + 4);
  for (let i = PRG_HEAD.size; i < out.length; i++) out[i] ^= PRG_MASK;
  view.setUint32(textAt, text.length, true);
  return out;
}

/**
 * Everything a description file would say about an ECU file, asked from
 * the job bridge's backend. Null when BMWeb does not have the file.
 * @param {Tool32Backend} backend
 * @param {string} sgbd
 * @returns {Promise<Tool32Description|null>}
 */
async function tool32Describe(backend, sgbd) {
  const names = await backend.jobs(sgbd);
  if (!names) return null;
  const quiet = (p, fallback) => Promise.resolve(p).catch(() => fallback);
  const jobs = [];
  // a few at a time: one file has hundreds of jobs
  const step = 16;
  for (let i = 0; i < names.length; i += step) {
    const part = names.slice(i, i + step).map(async (name) => ({
      name,
      comments: backend.comments
        ? await quiet(backend.comments(sgbd, name), [])
        : [],
      args: await quiet(backend.args(sgbd, name), []),
      results: await quiet(backend.results(sgbd, name), []),
    }));
    jobs.push(...(await Promise.all(part)));
  }
  const tables = [];
  for (const name of await quiet(backend.tables(sgbd), [])) {
    const got = (await quiet(backend.table(sgbd, name), null)) || [];
    if (!got.length) continue;
    const head = Array.isArray(got[0]) ? got[0] : Object.keys(got[0]);
    const body = Array.isArray(got[0])
      ? got.slice(1)
      : got.map((r) => head.map((h) => r[h]));
    tables.push({
      name,
      rows: [head, ...body].map((r) => head.map((_, c) => String(r[c] ?? ''))),
    });
  }
  const info = (backend.info && (await quiet(backend.info(sgbd), null))) || {};
  return {
    info: {
      ecu: info.ecu,
      origin: info.origin,
      revision: info.revision,
      author: info.author,
      comment: info.comment,
    },
    jobs,
    tables,
  };
}

/**
 * The helper library Tool32 finds the description of a file with.
 * @param {Win32Host} host
 */
function win32Xtract32(host) {
  const m = host.mem;
  /** A file's bytes and the two offsets in its heading; a result code when it is not such a file. */
  const open = (name) => {
    const bytes = host.files.readFile(host.str(name));
    if (!bytes) return XTRACT_RESULT.noFile;
    if (
      bytes.length < PRG_HEAD.size ||
      String.fromCharCode(...bytes.subarray(0, 15)) !== '@EDIABAS OBJECT'
    )
      return XTRACT_RESULT.notObject;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const offset = (at) => {
      const v = view.getUint32(at, true);
      return v && v !== 0xffffffff && v + 4 <= bytes.length ? v : 0;
    };
    const masked = (at) => (view.getUint32(at, true) ^ 0xf7f7f7f7) >>> 0;
    const listAt = offset(PRG_HEAD.tables);
    return {
      bytes,
      view,
      listAt,
      tables: listAt ? masked(listAt) : 0,
      textAt: offset(PRG_HEAD.description),
    };
  };
  /** The description text of a file, lines ended as Windows text. */
  const text = (f) => {
    if (!f.textAt) return '';
    const n = Math.min(
      f.view.getUint32(f.textAt, true),
      f.bytes.length - f.textAt - 4
    );
    let s = '';
    for (let i = 0; i < n; i++)
      s += String.fromCharCode(f.bytes[f.textAt + 4 + i] ^ PRG_MASK);
    return s.replace(/\n/g, '\r\n');
  };
  host.define('xtract32.dll', {
    // where the description text is and how long, where the tables end
    // and how many there are
    XTRACT_INFO: [
      5,
      (name, textAt, textSize, tablesEnd, tables) => {
        for (const p of [textAt, textSize, tablesEnd, tables]) m.w32(p, 0);
        const f = open(name);
        if (typeof f === 'number') return f;
        if (f.textAt) {
          m.w32(textAt, f.textAt + 4);
          m.w32(textSize, f.view.getUint32(f.textAt, true));
        }
        m.w32(tables, f.tables);
        if (f.tables) m.w32(tablesEnd, f.listAt + 4);
        return XTRACT_RESULT.ok;
      },
    ],
    // one entry of the table list, as it is in the file
    XTRACT_TABLE: [
      3,
      (name, entry, index) => {
        const f = open(name);
        if (typeof f === 'number') return f;
        const at = f.listAt + 4 + (index >>> 0) * PRG_TABLE_ENTRY.size;
        if (
          index >>> 0 >= f.tables ||
          at + PRG_TABLE_ENTRY.size > f.bytes.length
        )
          return XTRACT_RESULT.noTable;
        for (let i = 0; i < PRG_TABLE_ENTRY.size; i++)
          m.w8(entry + i, f.bytes[at + i] ^ PRG_MASK);
        return XTRACT_RESULT.ok;
      },
    ],
    // the description text itself
    XTRACT: [
      4,
      (name, what, buf, size) => {
        if ((size | 0) <= 0) return XTRACT_RESULT.ok;
        m.w8(buf, 0);
        const f = open(name);
        if (typeof f === 'number') return f;
        host.putStr(buf, text(f), size);
        return XTRACT_RESULT.ok;
      },
    ],
  });
  if (host.addModule && !host.modules.get('xtract32.dll'))
    host.addModule('xtract32.dll').path = 'C:\\EDIABAS\\BIN\\XTRACT32.DLL';
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { tool32PrgFile, tool32Describe, win32Xtract32 };
