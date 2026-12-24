/**
 * @file Turns dropped INPA files (.IPO, or .IPS / .SRC source) into a
 * runnable script and picks the module it drives.
 */

/**
 * Pick the script among dropped files, whatever their order: a compiled file,
 * else an .IPS, else a .SRC no other source includes; the first by name.
 * @param {Array<{name: string, bytes: Uint8Array}>} files
 * @returns {{name: string, bytes: Uint8Array}|null}
 */
function scriptRunnerPick(files) {
  const byName = files
    .map((f) => ({ f, key: f.name.toLowerCase() }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const compiled = byName.find((x) => ipofIsCompiled(x.key));
  if (compiled) return compiled.f;
  const sources = byName.filter((x) => ipofIsSource(x.key));
  const included = new Set();
  for (const x of sources)
    for (const name of ipofScanIncludes(scriptRunnerText(x.f.bytes))) {
      const key = name.toLowerCase().split(/[\\/]/).pop();
      if (key !== x.key) included.add(key);
    }
  const pick =
    sources.find((x) => /\.ips$/.test(x.key) && !included.has(x.key)) ||
    sources.find((x) => !included.has(x.key)) ||
    sources[0];
  return pick ? pick.f : null;
}

/**
 * Sort dropped files into the script, its includes and the unusable rest.
 * @param {File[]} files
 * @returns {Promise<{script: {name: string, bytes: Uint8Array}|null,
 *   includes: Object<string, string>, ignored: string[]}>} Includes are texts
 *   by file name.
 */
async function scriptRunnerRead(files) {
  const includes = {};
  const ignored = [];
  const usable = [];
  for (const f of Array.from(files || []))
    if (ipofIsCompiled(f.name) || ipofIsSource(f.name) || ipofIsInclude(f.name))
      usable.push({ name: f.name, bytes: await ipofReadBytes(f) });
    else ignored.push(f.name);
  const script = scriptRunnerPick(usable);
  for (const f of usable) {
    if (f === script) continue;
    if (ipofIsInclude(f.name)) includes[f.name] = scriptRunnerText(f.bytes);
    else ignored.push(f.name);
  }
  return { script, includes, ignored };
}

/**
 * Decode bytes as latin-1 so German string literals stay intact.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function scriptRunnerText(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
  return s;
}

/**
 * Decode or compile the script into a runnable exec.
 * @param {{name: string, bytes: Uint8Array}} script
 * @param {Object<string, string>} includes - Include texts by name.
 * @returns {{ok: boolean, exec: Object|null, kind: string, errors: Object[],
 *   missing: string[], includes: string[]}} `kind` is 'compiled' or 'source'.
 */
function scriptRunnerBuild(script, includes) {
  const stem = ipofStem(script.name);
  if (ipofIsCompiled(script.name)) {
    try {
      const exec = ipofDecodeExec(script.bytes, stem);
      return {
        ok: true,
        exec,
        kind: 'compiled',
        errors: [],
        missing: [],
        includes: exec.includes || [],
      };
    } catch (e) {
      return {
        ok: false,
        exec: null,
        kind: 'compiled',
        errors: [{ line: 0, text: String((e && e.message) || e) }],
        missing: [],
        includes: [],
      };
    }
  }
  const r = ipofCompileSource(scriptRunnerText(script.bytes), {
    name: stem,
    files: includes,
  });
  return {
    ok: r.ok,
    exec: r.exec,
    kind: 'source',
    errors: r.errors,
    missing: r.missing,
    includes: r.includes,
  };
}

/**
 * Pick the SGBD a script drives: the car's group answer, else the first
 * shipped module the script names, else the file's stem.
 * @param {Object} exec
 * @param {string} stem - File name without extension.
 * @returns {Promise<{sgbd: string, how: string, choices: string[]}>}
 */
async function scriptRunnerSgbd(exec, stem) {
  let known;
  try {
    const idx = await fetch('api/ecu-index.json').then((r) =>
      r.ok ? r.json() : null
    );
    known = new Set(Object.keys(idx || {}).map((k) => k.toLowerCase()));
  } catch (e) {
    known = new Set();
  }
  const wants =
    typeof ipoScriptVariants === 'function'
      ? ipoScriptVariants(exec, known)
      : [];
  if (
    wants.length &&
    typeof ipoVariantsByGroup === 'function' &&
    typeof webResolveVariant === 'function'
  ) {
    let group = null;
    let best = 0;
    try {
      const byGroup = (await ipoVariantsByGroup()) || {};
      for (const g of Object.keys(byGroup)) {
        const hits = (byGroup[g] || []).filter((v) =>
          wants.includes(String(v).toLowerCase())
        ).length;
        if (hits > best) {
          best = hits;
          group = g;
        }
      }
    } catch (e) {
      group = null;
    }
    if (group) {
      try {
        const answered = await webResolveVariant(group);
        if (answered) {
          return {
            sgbd: String(answered).toLowerCase(),
            how: `the car answered ${group.toUpperCase()}`,
            choices: wants,
          };
        }
      } catch (e) {
        /* no answer: fall through to the list */
      }
    }
  }
  if (wants.length) {
    return {
      sgbd: wants[0],
      how: 'the first module the script names that this build ships',
      choices: wants,
    };
  }
  const own = String(stem).toLowerCase();
  return {
    sgbd: own,
    how: known.has(own)
      ? "the script's own name"
      : "the script's own name, which this build does not ship",
    choices: [],
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    scriptRunnerPick,
    scriptRunnerRead,
    scriptRunnerBuild,
    scriptRunnerSgbd,
    scriptRunnerText,
  };
}
