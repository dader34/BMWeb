/**
 * @file Works out the value each coding function takes for one car from
 * BMW's CVT table and the car's equipment. Published as the `CodingCvt`
 * global.
 *
 * - Exactly one rule per GRUPPE group must hold, else coding is refused.
 * - Later entries and groups overwrite earlier ones.
 * - INDIVID (driver-personalised) functions are reported, never given a
 *   value.
 */
(function (root) {
  /**
   * @typedef {Object} CvtTarget
   * @property {string|null} psw - null when named without a value.
   * @property {string} group
   * @property {string} expr - The rule that held.
   */

  /**
   * @typedef {Object} CvtTargets
   * @property {Map<string, CvtTarget>} values - Upper-case FSW to value.
   * @property {Set<string>} personal - Driver-personalised FSWs.
   * @property {string[]} undecided - Groups with no holding rule.
   * @property {string[]} unnamed - Entries naming unknown keywords.
   * @property {string[]} ambiguous - Groups with several holding rules.
   * @property {string[]} errors - Why coding would be refused.
   */

  /**
   * Evaluate the chassis's CVT for a car.
   * @param {string} chassisId
   * @param {number[]} equipment - Keyword ids (CodingSelect.aswIds).
   * @param {object} [cvt] - Default BMW_CVT.
   * @param {object} [tables] - Default BMW_TABLES.
   * @returns {CvtTargets|null} null when the chassis has no CVT.
   */
  function targets(chassisId, equipment, cvt, tables) {
    const ch = String(chassisId || '').toUpperCase();
    const data = (cvt || root.BMW_CVT || {})[ch];
    if (!data) return null;
    const ids = new Set(equipment || []);
    const asw = ((tables || root.BMW_TABLES || {})[ch] || {}).asw || {};
    if (asw[ch] != null) ids.add(asw[ch]);
    const A = root.CodingAuftrag;
    const has = (id) => ids.has(id);
    const holds = (rule) => {
      if (!rule.exprHex) return true;
      const bytes = rule.exprHex.match(/../g).map((h) => parseInt(h, 16));
      return A.evalTree(A.compile(bytes).tree, has);
    };

    /** @type {CvtTargets} */
    const out = {
      values: new Map(),
      personal: new Set(),
      undecided: [],
      unnamed: [],
      ambiguous: [],
      errors: [],
    };
    const put = (fsw, psw, g, rule) => {
      if (fsw.startsWith('#') || (psw && psw.startsWith('#'))) {
        out.unnamed.push(`${g.name}: ${fsw} = ${psw}`);
        return;
      }
      out.values.set(fsw.toUpperCase(), {
        psw,
        group: g.name,
        expr: rule.expr,
      });
    };
    for (const g of data.groups || []) {
      if (g.kind === 'INDIVID') {
        for (const rule of g.rules)
          if (holds(rule))
            for (const f of rule.fsw) out.personal.add(f.toUpperCase());
        continue;
      }
      const held = g.rules.filter(holds);
      if (!held.length) {
        out.undecided.push(g.name);
        out.errors.push(`no rule of group ${g.name} holds for the car`);
        continue;
      }
      if (held.length > 1) {
        out.ambiguous.push(g.name);
        out.errors.push(
          `${held.length} rules of group ${g.name} hold for the car (${held
            .map((r) => r.expr || 'always')
            .join(' | ')})`
        );
      }
      for (const rule of held) {
        for (const [fsw, psw] of rule.set) put(fsw, psw, g, rule);
        for (const fsw of rule.fsw || []) put(fsw, null, g, rule);
      }
    }
    return out;
  }

  /**
   * Build the FSW_PSW.MAN text that codes a module to the car's values.
   * Personal functions are skipped; an undecided function takes its only
   * value, or is refused if it has several.
   * @param {Array<{name: string, values?: Array<[string, string]>}> &
   *   {codingLocked?: Set<string>}} fns - The module's functions.
   * @param {CvtTargets} t
   * @returns {{text: string, count: number, personal: string[],
   *   unknown: string[], single: string[], refused: string[]}}
   */
  function man(fns, t) {
    const lines = [];
    const personal = [];
    const unknown = [];
    const single = [];
    const refused = [];
    for (const f of fns || []) {
      if (fns.codingLocked && fns.codingLocked.has(f.name)) continue;
      const key = String(f.name).toUpperCase();
      if (t.personal.has(key)) {
        personal.push(f.name);
        continue;
      }
      const v = t.values.get(key);
      if (v && v.psw == null) {
        refused.push(`${f.name}: the order names it without a value`);
        continue;
      }
      if (v) {
        lines.push(f.name, `\t${v.psw}`);
        continue;
      }
      unknown.push(f.name);
      const opts = (f.values || []).map(([name]) => name);
      if (opts.length === 1) {
        single.push(f.name);
        lines.push(f.name, `\t${opts[0]}`);
      } else
        refused.push(
          `${f.name}: the order decides nothing for it and it has ${opts.length} values`
        );
    }
    return {
      text: lines.join('\r\n') + (lines.length ? '\r\n' : ''),
      count: lines.length / 2,
      personal,
      unknown,
      single,
      refused,
    };
  }

  const api = { targets, man };
  root.CodingCvt = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
