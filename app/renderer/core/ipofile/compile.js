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
  inputnum: 0x39,
  inputtext: 0x3a,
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
 * The parameter modes (in/out/inout) of every prototype the includes declare;
 * out and inout are passed by reference.
 * @param {Object<string, string>} files Name -> text.
 * @returns {Object<string, string[]>} Function name -> parameter modes.
 */
function ipofScanPrototypes(files) {
  const out = {};
  for (const name of Object.keys(files || {})) {
    const text = String(files[name])
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    const re = /(?:extern|import32|import)\b[^(;]*?(\w+)\s*\(([^)]*)\)\s*;/g;
    let m = re.exec(text);
    while (m) {
      const modes = [];
      const pre = /\b(in|out|inout)\s*:/g;
      let p = pre.exec(m[2]);
      while (p) {
        modes.push(p[1]);
        p = pre.exec(m[2]);
      }
      if (modes.length && !out[m[1]]) out[m[1]] = modes;
      m = re.exec(text);
    }
  }
  return out;
}

/**
 * The DLL functions the includes import (`import32 ... lib "dll::Entry" Name`),
 * in declaration order; calls use that index.
 * @param {Object<string, string>} files Name -> text.
 * @returns {string[]} Names by index, with an `alias` map from DLL entry name
 *   to script name.
 */
function ipofScanImports(files) {
  const out = [];
  out.alias = {};
  for (const name of Object.keys(files || {})) {
    const text = String(files[name])
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    const re = /import32\b[^\n]*?\blib\s+"([^"]*)"\s+(\w+)/g;
    let m = re.exec(text);
    while (m) {
      // one slot per import; the entry name is an alias, as decompiled source uses it
      const entry = m[1].indexOf('::') >= 0 ? m[1].split('::')[1] : '';
      if (out.indexOf(m[2]) < 0) {
        if (entry && entry !== m[2]) out.alias[entry] = m[2];
        out.push(m[2]);
      }
      m = re.exec(text);
    }
  }
  return out;
}

/**
 * The include names a source asks for, in order.
 * @param {string} src
 * @returns {string[]}
 */
function ipofScanIncludes(src) {
  const out = [];
  const re = /^[ \t]*#\s*include\s*"([^"]+)"/gm;
  let m = re.exec(src);
  while (m) {
    if (out.indexOf(m[1]) < 0) out.push(m[1]);
    m = re.exec(src);
  }
  return out;
}

/**
 * Whether an include is a declarations-only `.h` header.
 * @param {string} name
 * @returns {boolean}
 */
function ipofIsDeclOnly(name) {
  return /\.h$/i.test(name);
}

/**
 * Join a script and its includes into one source, includes first.
 * @param {string} src The main script.
 * @param {Object<string, string>} files Name -> text; names match case-insensitively.
 * @returns {{text: string, used: string[], missing: string[]}}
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
    parts.push(ipofStripPrototypes(text, ipofIsDeclOnly(name)));
  };
  for (const name of ipofScanIncludes(src)) pull(name);
  parts.push(src.replace(/^[ \t]*#\s*include\s*"[^"]+"[ \t]*$/gm, ''));
  return { text: parts.join('\n'), used, missing };
}

/**
 * Blank out prototype declarations and includes, which the parser doesn't take.
 * @param {string} text
 * @param {boolean} declOnly - Unused.
 * @returns {string}
 */
function ipofStripPrototypes(text, declOnly) {
  // keep newlines so error lines stay right
  let out = text.replace(
    /^[ \t]*(?:extern|import32|import)\b[\s\S]*?;/gm,
    (m) => m.replace(/[^\n]/g, ' ')
  );
  out = out.replace(/^[ \t]*#\s*include\s*"[^"]+"[ \t]*$/gm, '');
  void declOnly;
  return out;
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
    errors.push({ line: err.line, message: err.message, text: err.message });
    return {
      ok: false,
      exec: null,
      errors,
      includes: r.used,
      missing: r.missing,
    };
  }
  const c = new IpofCompiler(ast, {
    builtins: ipofBuiltinTable(),
    // the caller's table wins over the includes'
    imports:
      o.imports && o.imports.length
        ? o.imports
        : ipofScanImports(o.files || {}),
    protos: ipofScanPrototypes(o.files || {}),
  });
  c.ecu = o.name || 'script';
  const exec = c.compile();
  if (exec.errors.length) {
    return {
      ok: false,
      exec: null,
      errors: exec.errors,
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
      includes: ast.includes,
      imports: {},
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
    ipofScanPrototypes,
    ipofScanImports,
    IPOF_BUILTIN_NUMS,
    IPOF_ALIAS_NUMS,
  };
}
