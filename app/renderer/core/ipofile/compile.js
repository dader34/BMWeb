/**
 * @file Compiles an INPA source script (.IPS / .SRC) to a runnable exec.
 *
 * Includes come from the files the user drops with the script; they are not
 * shipped here. A missing include is an error.
 */

/** Builtin name -> number. */
const IPOF_BUILTIN_NUMS = (() => {
  const out = {};
  for (const k of Object.keys(IPOF_BUILTINS)) out[IPOF_BUILTINS[k]] = Number(k);
  return out;
})();

/**
 * Names the decompiler prints for otherwise numbered builtins.
 * @type {Object<string, number>}
 */
const IPOF_ALIAS_NUMS = {
  settimer: 0x09,
  testtimer: 0x0a,
  control: 0x12,
  stop: 0x14,
  getapistring: 0x15,
  togglelist: 0x16,
  setcolor: 0x1a,
  stringtoint: 0x21,
  hexconvert: 0x22,
  strcat: 0x23,
  input2int: 0x47,
  blankscreen: 0x51,
  userboxclear: 0x57,
  userboxsetcolor: 0x58,
  INP1apiResultReal: 0x74,
  callstatemachine: 0x07,
  returnstatemachine: 0x08,
  setjobstatus: 0x0b,
  delay: 0x1b,
  scriptselect: 0x0e,
  realtoint: 0x26,
  inttoreal: 0x27,
  PEMProtokollZeile: 0x2d,
  inputtext: 0x3f,
  inputnum: 0x40,
  infobox: 0x53,
  INP1apiState: 0x70,
  DTMGetVarWert: 0x80,
  StrArrayGetElementCount: 0x90,
  ftextclear: 0x4f,
  clearrect: 0x50,
  SPSInit: 0x92,
  SPSLeseVonSPS: 0x94,
  SPSSendeAnSPS: 0x95,
  ApiJobFsLesenFAB: 0x97,
  ApiResultFsLesenFAB: 0x98,
  ELDIOpenStartDialog: 0x99,
  setitemrepeat: 0xa1,
};

/**
 * Every builtin name the compiler knows, name -> number.
 * @returns {Object<string, number>}
 */
function ipofBuiltinTable() {
  const out = Object.assign({}, IPOF_BUILTIN_NUMS, IPOF_ALIAS_NUMS);
  // `builtin_2a` style names too
  for (let n = 0; n < 256; n += 1) out[ipofBuiltinName(n)] = n;
  return out;
}

/**
 * Index prototypes by script name and, for imports, by DLL entry name; the
 * first of a name wins.
 * @param {Object[]} protos From the parser.
 * @returns {{byName: Object<string, Object>, imports: string[]}} `imports`
 *   lists the DLL functions in declaration order, with an `alias` map from
 *   entry name to script name.
 */
function ipofIndexProtos(protos) {
  const byName = {};
  const imports = [];
  imports.alias = {};
  for (const p of protos) {
    if (byName[p.name]) continue;
    byName[p.name] = p;
    if (p.lib === null) continue;
    imports.push(p.name);
    const entry = p.lib.split('::')[1];
    if (entry && entry !== p.name) {
      imports.alias[entry] = p.name;
      if (!byName[entry]) byName[entry] = p;
    }
  }
  return { byName, imports };
}

/**
 * The include names a source asks for, in order.
 * @param {string} src
 * @returns {string[]}
 */
function ipofScanIncludes(src) {
  const out = [];
  const re = /^[ \t]*#\s*include\s*"([^"]+)"/gm;
  const code = ipofBlankComments(src);
  let m = re.exec(code);
  while (m) {
    if (out.indexOf(m[1]) < 0) out.push(m[1]);
    m = re.exec(code);
  }
  return out;
}

/**
 * Join a script and its includes into one source, includes first.
 * @param {string} src The main script.
 * @param {Object<string, string>} files Name -> text; names match case-insensitively.
 * @returns {{text: string, used: string[], missing: string[], origins:
 *   Array<{name: string|null, start: number}>}} `origins` lists each file's
 *   first line in `text`; the script's own name is null.
 */
function ipofResolveIncludes(src, files) {
  const lower = {};
  for (const k of Object.keys(files || {})) lower[k.toLowerCase()] = files[k];
  /**
   * An include's text, matched by full name or base name.
   * @param {string} name
   * @returns {string|undefined}
   */
  const find = (name) => {
    const key = name.toLowerCase();
    if (lower[key] !== undefined) return lower[key];
    const base = key.split(/[\\/]/).pop();
    return lower[base];
  };
  const used = [];
  const missing = [];
  const seen = {};
  const parts = [];
  const origins = [];
  let line = 1;
  /**
   * Append one file's text without its include lines.
   * @param {string|null} name
   * @param {string} text
   * @returns {void}
   */
  const add = (name, text) => {
    origins.push({ name, start: line });
    parts.push(text.replace(/^[ \t]*#\s*include\s*"[^"]+"/gm, ''));
    line += text.split('\n').length;
  };
  /**
   * Pull one include in, nested includes first.
   * @param {string} name
   * @returns {void}
   */
  const pull = (name) => {
    const key = name.toLowerCase().split(/[\\/]/).pop();
    if (seen[key]) return;
    seen[key] = true;
    const text = find(name);
    if (text === undefined) {
      missing.push(name);
      return;
    }
    used.push(name);
    for (const nested of ipofScanIncludes(text)) pull(nested);
    add(name, text);
  };
  for (const name of ipofScanIncludes(src)) pull(name);
  add(null, src);
  return { text: parts.join('\n'), used, missing, origins };
}

/**
 * An error as the caller sees it, with the line counted in its own file.
 * @param {{line: number, message: string}} err The line is in the joined text.
 * @param {Array<{name: string|null, start: number}>} origins
 * @returns {{line: number, message: string, text: string}}
 */
function ipofLocateError(err, origins) {
  const from = origins.filter((o) => o.start <= err.line).pop();
  if (!from) return { line: 0, message: err.message, text: err.message };
  const line = err.line - from.start + 1;
  const where = from.name ? `${from.name} line ${line}` : `line ${line}`;
  return { line, message: err.message, text: `${where}: ${err.message}` };
}

/**
 * Compile an INPA source script into a runnable exec.
 * @param {string} src
 * @param {Object} [opts]
 * @param {string} [opts.name] The exec's ecu name.
 * @param {Object<string, string>} [opts.files] Includes, name -> text.
 * @param {string[]} [opts.imports] DLL import names by index, when known.
 * @returns {{ok: boolean, exec: Object|null, errors: Object[], includes:
 *   string[], missing: string[]}} Each error has a `line` and display `text`.
 */
function ipofCompileSource(src, opts) {
  const o = opts || {};
  const r = ipofResolveIncludes(src, o.files || {});
  const errors = [];
  for (const m of r.missing) {
    errors.push({
      line: 0,
      message: `missing include "${m}" -- drop it alongside the script`,
      text: `missing include "${m}" -- drop it alongside the script`,
    });
  }
  if (errors.length) {
    return {
      ok: false,
      exec: null,
      errors,
      includes: r.used,
      missing: r.missing,
    };
  }
  let ast;
  try {
    ast = ipofParse(r.text);
  } catch (err) {
    if (!(err instanceof IpofSyntaxError)) throw err;
    errors.push(
      ipofLocateError(
        { line: err.line, message: err.message.replace(/^line \d+: /, '') },
        r.origins
      )
    );
    return {
      ok: false,
      exec: null,
      errors,
      includes: r.used,
      missing: r.missing,
    };
  }
  const protos = ast.protos.slice();
  for (const name of Object.keys(o.files || {}))
    protos.push(...ipofParseProtos(String(o.files[name])));
  const index = ipofIndexProtos(protos);
  const includes = ipofScanIncludes(src);
  const c = new IpofCompiler(ast, {
    includes,
    builtins: ipofBuiltinTable(),
    // the caller's table wins over the declared one
    imports: o.imports && o.imports.length ? o.imports : index.imports,
    protos: index.byName,
  });
  c.ecu = o.name || 'script';
  const exec = c.compile();
  if (exec.errors.length) {
    return {
      ok: false,
      exec: null,
      errors: exec.errors.map((e) => ipofLocateError(e, r.origins)),
      includes: r.used,
      missing: r.missing,
    };
  }
  return {
    ok: true,
    exec: {
      ecu: exec.ecu,
      procs: exec.procs,
      byid: exec.byid,
      coding: false,
      includes,
      imports: {},
      globals: exec.globals,
    },
    errors: [],
    includes: r.used,
    missing: [],
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ipofCompileSource,
    ipofResolveIncludes,
    ipofScanIncludes,
    ipofBuiltinTable,
    ipofIndexProtos,
    IPOF_BUILTIN_NUMS,
    IPOF_ALIAS_NUMS,
  };
}
