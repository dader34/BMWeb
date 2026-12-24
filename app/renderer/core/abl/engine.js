// Runs an ISTA test module: walks its step graph, with the UI and the car
// passed in as functions (ui, job, module, native).
//
// - An unset register reads as zero (see ablCompare).
// - An unknown node kind halts the run.

/** Longest one job may take before it counts as no communication. */
const ABL_JOB_TIMEOUT_MS = 60000;

/**
 * Reject a promise that takes too long.
 * @param {Promise<*>} p
 * @param {number} ms
 * @param {string} what - for the message
 * @param {() => boolean} [held] - true while the clock must not run out
 * @returns {Promise<*>}
 */
function ablWithTimeout(p, ms, what, held) {
  let timer = null;
  return Promise.race([
    Promise.resolve(p).finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise((_, rej) => {
      const expire = () => {
        if (held && held()) {
          timer = setTimeout(expire, ms);
          return;
        }
        rej(new Error(`${what} timed out after ${Math.round(ms / 1000)}s`));
      };
      timer = setTimeout(expire, ms);
    }),
  ]);
}

/** Verdict values, in ISTA's order (Ok = 0). */
const ABL_RESULTS = ['Ok', 'Verified', 'NotOk', 'Unknown', 'Repaired', 'None'];

/** The engine met something it does not model. */
class AblHalt extends Error {
  /**
   * @param {string} message
   * @param {object} [where] - {step, node, kind}
   */
  constructor(message, where) {
    super(message);
    this.name = 'AblHalt';
    /** @type {object} */
    this.where = where || {};
  }
}

/**
 * Render a text object to a string, filling `{name}` placeholders from vars.
 * @param {*} t - text object, string, or null
 * @param {Object<string, *>} [vars] - module variables
 * @returns {string}
 */
function ablText(t, vars) {
  if (t == null) return '';
  if (typeof t === 'string') return t;
  if (Array.isArray(t)) return t.map((x) => ablText(x, vars)).join('');
  if (Array.isArray(t.text_concat)) return ablConcat(t.text_concat, vars);
  let s = typeof t.en === 'string' ? t.en : '';
  // Only the named placeholders, so literal braces stay.
  const names = t.params && typeof t.params === 'object' ? t.params : null;
  if (names) {
    for (const k of Object.keys(names)) {
      const v = ablValueText(vars ? vars[k] : undefined);
      s = s.split(`{${k}}`).join(v);
    }
  }
  return s;
}

/**
 * Join a composite text: each part starts a line; a bare string joins its
 * neighbours.
 * @param {Array<*>} parts
 * @param {Object<string, *>} [vars]
 * @returns {string}
 */
function ablConcat(parts, vars) {
  /** @type {string[]} */
  const lines = [];
  let glue = false;
  for (const part of parts) {
    if (typeof part === 'string') {
      if (lines.length) lines[lines.length - 1] += part;
      else lines.push(part);
      glue = true;
      continue;
    }
    const s = ablText(part, vars);
    const name = String((part && part.name) || '');
    if (!s) {
      // empty *NEWLINE part: a line break
      if (/NEWLINE/i.test(name)) lines.push('');
      glue = false;
      continue;
    }
    if (glue && lines.length) lines[lines.length - 1] += s;
    else lines.push(s);
    glue = false;
  }
  return lines.join('\n');
}

/**
 * A variable as text, without float noise.
 * @param {*} v
 * @returns {string}
 */
function ablValueText(v) {
  if (v == null) return '';
  if (typeof v === 'number') {
    if (!isFinite(v)) return '';
    const r = Math.round(v * 1000) / 1000;
    return String(Number.isInteger(r) ? r : r);
  }
  if (Array.isArray(v)) return v.length ? String(v[0]) : '';
  return String(v);
}

/**
 * The buttons of a selection node, in order.
 * @param {object} node
 * @param {Object<string, *>} vars
 * @returns {Array<{label: string, text: string}>}
 */
function ablChoices(node, vars) {
  const p = node.params || {};
  const n = Number(p.ButtonCount) || 0;
  const out = [];
  for (let i = 1; i <= Math.max(n, 0) && i <= 6; i++) {
    const text = ablText(p[`ButtonText${i}`], vars);
    const label = ablText(p[`ButtonLabel${i}`], vars) || String(i);
    out.push({ label, text });
  }
  // no button count: take whatever texts exist
  if (!out.length) {
    for (let i = 1; i <= 6; i++) {
      if (p[`ButtonText${i}`] == null) continue;
      out.push({
        label: ablText(p[`ButtonLabel${i}`], vars) || String(i),
        text: ablText(p[`ButtonText${i}`], vars),
      });
    }
  }
  return out;
}

/**
 * A number from any value; verdict names map to their enum index.
 * @param {*} v
 * @returns {number|null} null when not a number
 */
function ablNum(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (typeof v === 'string' && ABL_RESULTS.includes(v))
    return ABL_RESULTS.indexOf(v);
  // EDIABAS strings may carry a unit
  const m = String(v)
    .replace(',', '.')
    .match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/**
 * Read one ISTA result path (`/Result/Status/X`, `/Result/Rows/Row[i]/X`,
 * `/Result/Rows/$Count`) from a job's answer.
 * @param {object|null} answer - {sets}
 * @param {string} path
 * @returns {*} null when the path names nothing
 */
function ablJobResult(answer, path) {
  if (!answer || !path) return null;
  const sets = Array.isArray(answer.sets) ? answer.sets : [];
  // The system record is either `answer.system` or the first set.
  const isSystem = (s) =>
    !!s && typeof s === 'object' && ('SAETZE' in s || 'JOBNAME' in s);
  const system =
    answer.system && typeof answer.system === 'object'
      ? answer.system
      : sets.length && isSystem(sets[0])
        ? sets[0]
        : null;
  const rows = sets.length && isSystem(sets[0]) ? sets.slice(1) : sets;
  if (path === '/Result/Rows/$Count') return rows.length;
  let m = path.match(/^\/Result\/Status\/(.+)$/);
  if (m) {
    if (!system) return null;
    return m[1] in system ? system[m[1]] : null;
  }
  m = path.match(/^\/Result\/Rows\/Row\[(\d+)\]\/(.+)$/);
  if (m) {
    const row = rows[Number(m[1])];
    if (!row) return null;
    return m[2] in row ? row[m[2]] : null;
  }
  return null;
}

/**
 * Flatten an ecu_job node into a job spec for the runner.
 * @param {object} node
 * @param {Object<string, *>} vars
 * @returns {{job: string, args: object, argText: string, group: string,
 *            sgbd: string, results: string[]}}
 */
function ablJobSpec(node, vars) {
  const args = {};
  for (const [k, v] of Object.entries(node.args || {})) args[k] = v;
  let group = '';
  const gp = Array.isArray(node.group_path) ? node.group_path : [];
  const gi = gp.indexOf('Group');
  if (gi >= 0 && gp[gi + 1]) group = String(gp[gi + 1]);
  let sgbd = '';
  for (const [path, val] of Object.entries(node.overrides || {})) {
    if (!/\/Argument\/ECUGroupOrVariant$/.test(path)) continue;
    // An {expr} override names a variable holding the resolved variant.
    const resolved =
      val && typeof val === 'object' && 'expr' in val
        ? ablValueText(vars[String(val.expr)])
        : String(val == null ? '' : val);
    if (!resolved) continue;
    if (group && resolved.toUpperCase() === group.toUpperCase()) continue;
    sgbd = resolved;
  }
  const argText = Object.entries(args)
    .filter(([k]) => k !== 'ECUGroupOrVariant')
    .map(([, v]) => String(v == null ? '' : v))
    .join(';');
  return {
    job: String(node.job || ''),
    args,
    argText,
    group,
    sgbd,
    results: Array.isArray(node.results) ? node.results.slice() : [],
  };
}

/**
 * Evaluate a decompiled expression; anything unmodelled gives undefined.
 * @param {string} expr
 * @param {object} ctx - {vars, answer}
 * @returns {*}
 */
function ablEval(expr, ctx) {
  const src = String(expr == null ? '' : expr).trim();
  if (!src) return undefined;
  const toks = ablTokens(src);
  if (!toks) return undefined;
  const p = { toks, i: 0 };
  let v;
  try {
    v = ablParseOr(p, ctx);
  } catch (e) {
    return undefined;
  }
  return p.i === p.toks.length ? v : undefined;
}

/**
 * Split an expression into tokens, or null if it holds something unmodelled.
 * @param {string} s
 * @returns {string[]|null}
 */
function ablTokens(s) {
  const out = [];
  // Drop casts so they don't make the expression unknown.
  s = String(s).replace(
    /\((?:float|double|int|long|short|byte|bool|string|object|decimal)\)\s*/g,
    ''
  );
  let i = 0;
  const ops = [
    '!=',
    '==',
    '<=',
    '>=',
    '&&',
    '||',
    '+',
    '-',
    '*',
    '/',
    '<',
    '>',
    '(',
    ')',
    '[',
    ']',
    ',',
    '!',
  ];
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\n') {
      i++;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let lit = '';
      while (j < s.length && s[j] !== '"') {
        if (s[j] === '\\' && j + 1 < s.length) {
          const n = s[j + 1];
          lit += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          j += 2;
          continue;
        }
        lit += s[j];
        j++;
      }
      if (j >= s.length) return null;
      out.push('"' + lit);
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(s[i + 1] || ''))) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      out.push(s.slice(i, j));
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < s.length && /[A-Za-z0-9_$.]/.test(s[j])) j++;
      out.push(s.slice(i, j));
      i = j;
      continue;
    }
    const op = ops.find((o) => s.startsWith(o, i));
    if (!op) return null;
    out.push(op);
    i += op.length;
  }
  return out;
}

/** @param {object} p - token cursor @returns {string|undefined} */
const ablPeek = (p) => p.toks[p.i];
/** @param {object} p @param {string} t - expected @returns {void} */
function ablTake(p, t) {
  if (p.toks[p.i] !== t) throw new Error(`expected ${t}`);
  p.i++;
}

/** @param {object} p @param {object} ctx @returns {*} */
function ablParseOr(p, ctx) {
  let v = ablParseAnd(p, ctx);
  while (ablPeek(p) === '||') {
    p.i++;
    const r = ablParseAnd(p, ctx);
    v = ablTruthy(v) || ablTruthy(r);
  }
  return v;
}

/** @param {object} p @param {object} ctx @returns {*} */
function ablParseAnd(p, ctx) {
  let v = ablParseCmp(p, ctx);
  while (ablPeek(p) === '&&') {
    p.i++;
    const r = ablParseCmp(p, ctx);
    v = ablTruthy(v) && ablTruthy(r);
  }
  return v;
}

/** @param {object} p @param {object} ctx @returns {*} */
function ablParseCmp(p, ctx) {
  let v = ablParseAdd(p, ctx);
  for (;;) {
    const op = ablPeek(p);
    if (!['==', '!=', '<', '<=', '>', '>='].includes(op)) return v;
    p.i++;
    const r = ablParseAdd(p, ctx);
    v = ablCompare(op, v, r);
  }
}

/** @param {object} p @param {object} ctx @returns {*} */
function ablParseAdd(p, ctx) {
  let v = ablParseMul(p, ctx);
  for (;;) {
    const op = ablPeek(p);
    if (op !== '+' && op !== '-') return v;
    p.i++;
    const r = ablParseMul(p, ctx);
    // `+` concatenates when either side is a string.
    if (op === '+' && (typeof v === 'string' || typeof r === 'string'))
      v = ablValueText(v) + ablValueText(r);
    else v = (ablNum(v) || 0) + (op === '-' ? -1 : 1) * (ablNum(r) || 0);
  }
}

/** @param {object} p @param {object} ctx @returns {*} */
function ablParseMul(p, ctx) {
  let v = ablParseUnary(p, ctx);
  for (;;) {
    const op = ablPeek(p);
    if (op !== '*' && op !== '/') return v;
    p.i++;
    const r = ablParseUnary(p, ctx);
    const a = ablNum(v) || 0;
    const b = ablNum(r) || 0;
    v = op === '*' ? a * b : b === 0 ? 0 : a / b;
  }
}

/** @param {object} p @param {object} ctx @returns {*} */
function ablParseUnary(p, ctx) {
  if (ablPeek(p) === '!') {
    p.i++;
    return !ablTruthy(ablParseUnary(p, ctx));
  }
  if (ablPeek(p) === '-') {
    p.i++;
    return -(ablNum(ablParseUnary(p, ctx)) || 0);
  }
  return ablParsePrimary(p, ctx);
}

/** @param {object} p @param {object} ctx @returns {*} */
function ablParsePrimary(p, ctx) {
  const t = ablPeek(p);
  if (t === undefined) throw new Error('expression ended');
  if (t === '(') {
    p.i++;
    const v = ablParseOr(p, ctx);
    ablTake(p, ')');
    return v;
  }
  p.i++;
  if (t[0] === '"') return t.slice(1);
  if (/^[0-9.]+$/.test(t)) return Number(t);
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t === 'null') return null;
  // Calls: only job_result and the casts are known.
  if (ablPeek(p) === '(') {
    const args = [];
    p.i++;
    if (ablPeek(p) !== ')') {
      args.push(ablParseOr(p, ctx));
      while (ablPeek(p) === ',') {
        p.i++;
        // skip a type-name argument
        if (/^(int|double|string|bool|typeof)$/.test(ablPeek(p) || '')) p.i++;
        else args.push(ablParseOr(p, ctx));
      }
    }
    ablTake(p, ')');
    if (t === 'job_result') return ablJobResult(ctx.answer, String(args[0]));
    if (t === '__convertToInt32') {
      const n = ablNum(args[0]);
      return n == null ? null : Math.trunc(n);
    }
    if (t === '__convertToDouble') return ablNum(args[0]);
    if (t === '__convertToString') return ablValueText(args[0]);
    if (t === '__Part' || t === '__State') return ablValueText(args[0]);
    return undefined;
  }
  // array index reads
  let v = ablLookup(t, ctx);
  while (ablPeek(p) === '[') {
    p.i++;
    const idx = ablParseOr(p, ctx);
    ablTake(p, ']');
    const i = ablNum(idx);
    v = Array.isArray(v) && i != null ? v[Math.trunc(i)] : undefined;
  }
  return v;
}

/**
 * Read a name: a module variable, the verdict, or the last dialog's output.
 * @param {string} name - possibly dotted
 * @param {object} ctx - {vars, out, answer}
 * @returns {*}
 */
function ablLookup(name, ctx) {
  if (name === 'CollectiveResult' || name === 'ResultSet.CollectiveResult')
    return ctx.vars.CollectiveResult;
  // Dotted names: only the field after the dot counts.
  const dot = name.indexOf('.');
  if (dot > 0) {
    const field = name.slice(dot + 1);
    if (ctx.out && field in ctx.out) return ctx.out[field];
    if (field in ctx.vars) return ctx.vars[field];
    return undefined;
  }
  return name in ctx.vars ? ctx.vars[name] : undefined;
}

/**
 * Whether a value is true; unset reads as false.
 * @param {*} v
 * @returns {boolean}
 */
function ablTruthy(v) {
  if (v == null || v === false || v === '') return false;
  if (typeof v === 'number') return v !== 0;
  return true;
}

/**
 * Compare two values. Against null it tests existence; otherwise unset
 * reads as zero.
 * @param {string} op
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
function ablCompare(op, a, b) {
  if ((op === '==' || op === '!=') && (a === null || b === null)) {
    const other = a === null ? b : a;
    const missing = other === null || other === undefined;
    return op === '==' ? missing : !missing;
  }
  const bothStrings =
    (typeof a === 'string' || a == null) &&
    (typeof b === 'string' || b == null) &&
    (typeof a === 'string' || typeof b === 'string');
  if (bothStrings) {
    const x = a == null ? '' : String(a);
    const y = b == null ? '' : String(b);
    if (op === '==') return x === y;
    if (op === '!=') return x !== y;
    return op === '<'
      ? x < y
      : op === '<='
        ? x <= y
        : op === '>'
          ? x > y
          : x >= y;
  }
  if (op === '==' || op === '!=') {
    // A word never equals a number.
    const wordy = (x) => typeof x === 'string' && ablNum(x) == null;
    const eq =
      typeof a === 'boolean' || typeof b === 'boolean'
        ? ablTruthy(a) === ablTruthy(b)
        : wordy(a) || wordy(b)
          ? String(a) === String(b)
          : (ablNum(a) || 0) === (ablNum(b) || 0);
    return op === '==' ? eq : !eq;
  }
  const x = ablNum(a) || 0;
  const y = ablNum(b) || 0;
  return op === '<'
    ? x < y
    : op === '<='
      ? x <= y
      : op === '>'
        ? x > y
        : x >= y;
}

/** The step player. */
class AblEngine {
  /**
   * @param {object} graph - module graph
   * @param {object} [host] - ui, job, module, native, onStep, limits
   */
  constructor(graph, host) {
    /** @type {object} */
    this.graph = graph || {};
    /** @type {object} */
    this.host = host || {};
    /** @type {Object<string, *>} module variables */
    this.vars = { CollectiveResult: 'Ok' };
    /** @type {Object<string, *>} last dialog's or sub-module's outputs */
    this.out = {};
    /** @type {object|null} last job's answer */
    this.answer = null;
    /** @type {object[]} what the user was shown */
    this.trace = [];
    /** @type {string} */
    this.step = '';
    /** @type {object[]} */
    this.documents = [];
    /** @type {string[]} diagnosis objects marked suspicious */
    this.suspicions = [];
    /** @type {Array<{step: string, code: string}>} */
    this.feedbacks = [];
    /** @type {boolean} */
    this.done = false;
    /** @type {object[]} assignments recovered by rebind */
    this.rebound = [];
    /** @type {number} runaway guard */
    this.budget = Number(this.host.budget) || 200000;
  }

  /** @returns {string} */
  get identifier() {
    return String(this.graph.identifier || this.graph.module || '');
  }

  /** @returns {string} */
  get title() {
    const io = this.graph.infoobject || {};
    return String(io.title || '');
  }

  /** @returns {string} "V.n" */
  get version() {
    const io = this.graph.infoobject || {};
    return io.version == null ? '' : `V.${io.version}`;
  }

  /**
   * Seed variables from a caller.
   * @param {Object<string, *>} vars
   * @returns {void}
   */
  seed(vars) {
    for (const [k, v] of Object.entries(vars || {})) this.vars[k] = v;
  }

  /**
   * Run the module to its end.
   * @returns {Promise<string>} the final CollectiveResult
   * @throws {AblHalt} on a node kind not modelled
   */
  async run() {
    const entry = String(this.graph.entry || 'Start');
    let step = entry;
    let guard = 0;
    while (step && !this.done) {
      if (++guard > 5000)
        throw new AblHalt(
          'the module kept calling steps without ending; it is not runnable ' +
            'in this build',
          { step }
        );
      step = await this.runStep(step);
    }
    this.done = true;
    await this.reset();
    return String(this.vars.CollectiveResult || 'Unknown');
  }

  /**
   * Show the Reset step's closing message, if any.
   * @returns {Promise<void>}
   */
  async reset() {
    const reset = (this.graph.steps || {}).Reset;
    if (!reset || !Array.isArray(reset.nodes)) return;
    const msg = reset.nodes.find((n) => n && n.type === 'message');
    if (!msg) return;
    await this.showMessage(msg, 'Reset');
  }

  /**
   * Run one step; return the next step's name, or '' at the end.
   * @param {string} name
   * @returns {Promise<string>}
   */
  async runStep(name) {
    const step = (this.graph.steps || {})[name];
    if (!step || !Array.isArray(step.nodes))
      throw new AblHalt(
        `the module calls a step this build did not recover: ${name}`,
        { step: name }
      );
    this.step = name;
    if (typeof this.host.onStep === 'function') this.host.onStep(name);
    const by = new Map();
    for (const n of step.nodes) if (n && n.id != null) by.set(n.id, n);
    let id =
      step.entry != null ? step.entry : step.nodes[0] && step.nodes[0].id;
    let next = '';
    for (;;) {
      if (--this.budget < 0)
        throw new AblHalt(
          'the module ran past its step budget without ending',
          { step: name }
        );
      const node = by.get(id);
      if (!node)
        throw new AblHalt(
          `the module jumps to a node the recovery does not carry (${id})`,
          { step: name, node: id }
        );
      const r = await this.runNode(node, name, by);
      // `end` after `goto_step` returns from the step, not the module.
      if (r && r.end) return next;
      if (r && r.goto) {
        next = r.goto;
        id = node.next;
        if (id == null) return next;
        continue;
      }
      if (r && r.jump != null) {
        id = r.jump;
        continue;
      }
      if (node.next == null) return next;
      id = node.next;
    }
  }

  /**
   * Run one node.
   * @param {object} node
   * @param {string} stepName
   * @param {Map<number, object>} [by] - step's nodes by id
   * @returns {Promise<object|undefined>} {end}|{goto}|{jump}|undefined
   */
  async runNode(node, stepName, by) {
    const ctx = { vars: this.vars, out: this.out, answer: this.answer };
    switch (node.type) {
      // no effect on the flow
      case 'startstep':
      case 'finishstep':
      case 'misc':
        return undefined;

      case 'end':
        return { end: true };

      case 'goto_step':
        return { goto: String(node.step || '') };

      case 'result':
        this.vars.CollectiveResult = String(node.value || 'Ok');
        return undefined;

      case 'assign': {
        const v = ablEval(node.rhs, ctx);
        this.assign(String(node.lhs || ''), v);
        return undefined;
      }

      case 'branch': {
        const cases = node.cases || {};
        const truth = ablTruthy(ablEval(node.cond, ctx));
        const to = truth ? cases.true : cases.false;
        if (to == null)
          throw new AblHalt(`a branch in ${stepName} has no arm for ${truth}`, {
            step: stepName,
            node: node.id,
          });
        // Both arms the same: the decompiler dropped an assignment; recover it.
        if (cases.true === cases.false) this.rebind(node, by, ctx, stepName);
        return { jump: to };
      }

      case 'switch': {
        const cases = node.cases || {};
        const v = ablEval(node.expr, ctx);
        const keys = ablSwitchKeys(v);
        const key = keys.find((k) => k in cases);
        const to = key != null ? cases[key] : cases.default;
        if (to == null)
          throw new AblHalt(
            `a switch in ${stepName} has no arm for ${String(key)}`,
            { step: stepName, node: node.id }
          );
        return { jump: to };
      }

      case 'sleep':
        // the host decides whether to wait
        if (typeof this.host.sleep === 'function')
          await this.host.sleep(ablNum(ablEval(node.ms, ctx)) || 0);
        return undefined;

      case 'document':
        this.documents.push(ablDocument(node));
        return undefined;

      case 'suspicion':
        this.suspicions.push(String(node.arg || ''));
        return undefined;

      case 'hide_message':
        if (this.host.ui && typeof this.host.ui.hide === 'function')
          await this.host.ui.hide();
        return undefined;

      case 'message':
        await this.showMessage(node, stepName);
        return undefined;

      case 'selection':
        await this.showSelection(node, stepName);
        return undefined;

      case 'question':
        await this.showQuestion(node, stepName);
        return undefined;

      case 'measurement':
        await this.showMeasurement(node, stepName);
        return undefined;

      case 'ecu_job':
        await this.runJob(node, stepName);
        return undefined;

      case 'submodule':
        await this.runSubmodule(node, stepName);
        return undefined;

      case 'oscilloscope':
        await this.showOscilloscope(node, stepName);
        return undefined;

      case 'input':
        await this.showInput(node, stepName);
        return undefined;

      case 'feedback':
        await this.showFeedback(node, stepName);
        return undefined;

      case 'vehicle_state':
        await this.runVehicleState(node, stepName);
        return undefined;

      case 'dialog':
        await this.runNative(node, stepName);
        return undefined;

      default:
        throw new AblHalt(
          `this build does not run a "${node.type}" step, which ` +
            `${stepName} needs`,
          { step: stepName, node: node.id, kind: node.type }
        );
    }
  }

  /**
   * Recover the register assignment a collapsed branch lost, when the step
   * writes that register only as 0.
   * @param {object} node - the collapsed branch
   * @param {Map<number, object>} by - step's nodes by id
   * @param {object} ctx
   * @param {string} stepName
   * @returns {void}
   */
  rebind(node, by, ctx, stepName) {
    if (!by) return;
    // condition must be `<expr> != null` or `<expr> == null`
    const m = String(node.cond || '').match(/^\(?(.+?)\)?\s*[!=]=\s*null$/);
    if (!m) return;
    const value = ablEval(m[1], ctx);
    if (value === undefined || value === null) return;
    const target = by.get(node.cases.true);
    if (!target || target.type !== 'branch') return;
    // the target compares a bare register against a literal
    const t = String(target.cond || '').match(
      /^\(?([A-Za-z_$][\w$]*)\)?\s*(?:[<>]=?|[!=]=)\s*-?[\w."']+$/
    );
    if (!t) return;
    const reg = t[1];
    // a real (non-zero) write by the module wins
    const own = [...by.values()].some(
      (n) =>
        n.type === 'assign' &&
        n.lhs === reg &&
        String(n.rhs).trim() !== '0' &&
        String(n.rhs).trim() !== '0.0'
    );
    if (own) return;
    this.vars[reg] = value;
    this.rebound.push({ step: stepName, node: node.id, name: reg, value });
  }

  /**
   * Write a variable, possibly indexed (`name[3]`).
   * @param {string} lhs
   * @param {*} v
   * @returns {void}
   */
  assign(lhs, v) {
    const m = lhs.match(/^([A-Za-z_$][\w$]*)\s*\[(\d+)\]$/);
    if (m) {
      const name = m[1];
      if (!Array.isArray(this.vars[name])) this.vars[name] = [];
      this.vars[name][Number(m[2])] = v;
      return;
    }
    if (/^[A-Za-z_$][\w$.]*$/.test(lhs)) {
      // dotted target: store under the field name
      const dot = lhs.indexOf('.');
      this.vars[dot > 0 ? lhs.slice(dot + 1) : lhs] = v;
    }
  }

  /**
   * Show a message, waiting as its parameters say.
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async showMessage(node, stepName) {
    const p = node.params || {};
    const text = ablText(p.txtParam, this.vars);
    const value = ablText(p.WertFeld, this.vars);
    const wait = p.Quittierung === true;
    const timeout = ablNum(p.TIMEOUT) || 0;
    const shown = {
      kind: 'message',
      step: stepName,
      text,
      value,
      wait,
      timeout,
      // neither waits nor times out: a live frame redrawn each loop pass
      live: !wait && timeout === 0,
    };
    this.trace.push(shown);
    const r =
      this.host.ui && typeof this.host.ui.message === 'function'
        ? await this.host.ui.message(shown)
        : null;
    this.out = { Quit: !!(r && r.quit) || (wait && r !== false) };
  }

  /**
   * An oscilloscope step: use native.oscilloscope if the host has one, else
   * show the probe instructions and settings.
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async showOscilloscope(node, stepName) {
    const p = node.params || {};
    const cfg = p.DSCConfig || {};
    const m = cfg.measure || {};
    const settings = [m.function, m.range, m.coupling, m.mode]
      .filter(Boolean)
      .join(', ');
    const text = ablText(p.txtParam, this.vars);
    const shown = {
      kind: 'oscilloscope',
      step: stepName,
      text,
      device: String(cfg.device || 'DSO'),
      adapter: String(cfg.adapter || ''),
      measure: m,
    };
    this.trace.push(shown);
    const native = this.host.native || {};
    if (typeof native.oscilloscope === 'function') {
      const r = await native.oscilloscope({ ...shown, vars: this.vars, node });
      if (r && typeof r === 'object') {
        shown.verified = 'read';
        this.out = r;
        return;
      }
    }
    if (!this.host.ui || typeof this.host.ui.message !== 'function')
      throw new AblHalt(
        `this build does not provide the oscilloscope service that ` +
          `${stepName} needs`,
        { step: stepName, node: node.id, kind: 'dialog 51884811' }
      );
    shown.verified = 'asked';
    await this.host.ui.message({
      kind: 'message',
      step: stepName,
      text:
        text +
        (settings
          ? `\n\n${shown.adapter || 'Oscilloscope'} ${shown.device}: ${settings}`
          : ''),
      value: '',
      wait: true,
      timeout: 0,
      live: false,
    });
    // ISTA's output shape, with no samples
    this.out = {
      ERROR: false,
      TimeStamp: Date.now(),
      CH1Values: [],
      CH1PhysicalValues: [],
      CH2Values: [],
      CH2PhysicalValues: [],
    };
  }

  /**
   * A text entry; Result is the text as typed.
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async showInput(node, stepName) {
    const p = node.params || {};
    const max = ablNum(p.MaxTextLength) || 0;
    const shown = {
      kind: 'input',
      step: stepName,
      text: ablText(p.txtParam || p.AnzeigeText, this.vars),
      max,
      datatype: p.Datentyp == null ? null : Number(p.Datentyp),
    };
    this.trace.push(shown);
    if (!this.host.ui || typeof this.host.ui.input !== 'function')
      throw new AblHalt('this build cannot ask for a text entry', {
        step: stepName,
        node: node.id,
      });
    const a = await this.host.ui.input(shown);
    let text = a && typeof a === 'object' ? a.text : a;
    text = text == null ? '' : String(text);
    if (max > 0) text = text.slice(0, max);
    shown.entered = text;
    this.out = { Result: text, MaxTextLengthUsed: max };
  }

  /**
   * The feedback dialog: up to six buttons, each with a diagnosis code.
   * Result is the 1-based index.
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async showFeedback(node, stepName) {
    const p = node.params || {};
    const heading = ablText(p.__Anfang || p._Anfang, this.vars);
    const footer = ablText(p._Ende, this.vars);
    const choices = [];
    const buttons = Array.isArray(p._Buttons) ? p._Buttons : [];
    const codes = Array.isArray(p._Diagnosekodes) ? p._Diagnosekodes : [];
    for (let i = 1; i <= 6; i++) {
      const b =
        p[`_${i}er_Button`] != null ? p[`_${i}er_Button`] : buttons[i - 1];
      const c =
        p[`_${i}er_Diagnosekode`] != null
          ? p[`_${i}er_Diagnosekode`]
          : codes[i - 1];
      if (b == null && c == null) continue;
      const code = ablText(c, this.vars);
      choices.push({
        label: String(i),
        text: ablText(b, this.vars) || code || `Option ${i}`,
        code,
      });
    }
    const shown = {
      kind: 'feedback',
      step: stepName,
      heading,
      footer,
      choices,
    };
    this.trace.push(shown);
    if (!choices.length) {
      this.out = { Result: 0 };
      return;
    }
    if (!this.host.ui || typeof this.host.ui.selection !== 'function')
      throw new AblHalt('this build cannot ask for feedback', {
        step: stepName,
        node: node.id,
      });
    const pick = await this.host.ui.selection({
      kind: 'selection',
      step: stepName,
      prior: heading,
      past: footer,
      choices: choices.map(({ label, text }) => ({ label, text })),
    });
    let n = ablNum(pick && typeof pick === 'object' ? pick.result : pick);
    if (n == null || n < 1 || n > choices.length) n = 1;
    shown.chosen = choices[n - 1];
    this.feedbacks.push({ step: stepName, code: choices[n - 1].code });
    this.out = { Result: n };
  }

  /**
   * Ask for a vehicle state (e.g. ignition on): native.vehicleState if the
   * host has one, else the user confirms.
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async runVehicleState(node, stepName) {
    const p = node.params || {};
    const ctx = { vars: this.vars, out: this.out, answer: this.answer };
    const read = (key) => {
      const v = p[key];
      return v && typeof v === 'object' && 'expr' in v
        ? ablValueText(ablEval(v.expr, ctx))
        : ablValueText(v);
    };
    const partId = read('/WurzelIn/Vehicle/VehicleParts[0]/VehiclePart');
    const stateId = read('/WurzelIn/Vehicle/VehicleParts[0]/VehicleState');
    const verify = read('/WurzelIn/Vehicle/VehicleParts[0]/VerificationMethod');
    // ids to text, if the host has the table
    const table = this.host.vehicleText || {};
    const part = (table.parts && table.parts[partId]) || partId || '';
    const state = (table.states && table.states[stateId]) || stateId || '';
    const shown = {
      kind: 'vehicle_state',
      step: stepName,
      part,
      state,
      partId,
      stateId,
      verify,
    };
    this.trace.push(shown);
    const native = this.host.native || {};
    if (typeof native.vehicleState === 'function') {
      const r = await native.vehicleState({ ...shown, vars: this.vars, node });
      if (r && r.confirmed) {
        shown.verified = 'read';
        this.out = {};
        return;
      }
    }
    if (!this.host.ui || typeof this.host.ui.message !== 'function')
      throw new AblHalt(
        `this build does not provide the vehicleState service that ` +
          `${stepName} needs`,
        { step: stepName, node: node.id, kind: 'dialog 51872651' }
      );
    shown.verified = 'asked';
    await this.host.ui.message({
      kind: 'message',
      step: stepName,
      text: part && state ? `${part}\n${state}` : state || part,
      value: '',
      wait: true,
      timeout: 0,
      live: false,
    });
    this.out = {};
  }

  /**
   * Show a numbered selection and take the 1-based answer.
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async showSelection(node, stepName) {
    const p = node.params || {};
    const shown = {
      kind: 'selection',
      step: stepName,
      prior: ablText(p.priorText, this.vars),
      past: ablText(p.pastText, this.vars),
      choices: ablChoices(node, this.vars),
    };
    this.trace.push(shown);
    if (!this.host.ui || typeof this.host.ui.selection !== 'function')
      throw new AblHalt('this build cannot ask a selection', {
        step: stepName,
        node: node.id,
      });
    const pick = await this.host.ui.selection(shown);
    const n = ablNum(pick && typeof pick === 'object' ? pick.result : pick);
    if (n == null || n < 1)
      throw new AblHalt('the selection was left unanswered', {
        step: stepName,
        node: node.id,
      });
    this.out = { Result: Math.trunc(n), SelektionAuswahl: Math.trunc(n) };
  }

  /**
   * Show a yes/no question (Yes = 1, No = 2).
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async showQuestion(node, stepName) {
    const p = node.params || {};
    const shown = {
      kind: 'question',
      step: stepName,
      text: ablText(p.txtParam, this.vars),
    };
    this.trace.push(shown);
    if (!this.host.ui || typeof this.host.ui.question !== 'function')
      throw new AblHalt('this build cannot ask a question', {
        step: stepName,
        node: node.id,
      });
    const a = await this.host.ui.question(shown);
    const yes = a === true || a === 1 || (a && a.yes === true) || a === 'yes';
    this.out = { Result: yes ? 1 : 2 };
  }

  /**
   * Run a measurement step by hand; answering No sets the verdict to NotOk.
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async showMeasurement(node, stepName) {
    const p = node.params || {};
    const cfg = p.DSCConfig1 || {};
    const shown = {
      kind: 'value',
      step: stepName,
      instruction: ablText(p.AdaptionsText, this.vars),
      question: ablText(p.ToleranzFeldFrageText, this.vars),
      unit: String(p.Unit1 || node.unit || cfg.unit || ''),
      device: String(cfg.device || ''),
      manual: String(cfg.no_device || '') === 'SubstitutionValueInput',
    };
    this.trace.push(shown);
    if (!this.host.ui || typeof this.host.ui.value !== 'function')
      throw new AblHalt('this build cannot run a measurement step', {
        step: stepName,
        node: node.id,
      });
    const a = await this.host.ui.value(shown);
    const v = ablNum(a && typeof a === 'object' ? a.value : a);
    const reached =
      a && typeof a === 'object' ? a.reached === true : a !== false;
    if (v != null) this.vars.MessWert_v = v;
    this.out = {
      Value1: v,
      Value2: null,
      ERROR: null,
      Result: reached ? 1 : 2,
    };
    if (!reached) this.vars.CollectiveResult = 'NotOk';
  }

  /**
   * Run one job on the car.
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async runJob(node, stepName) {
    const spec = ablJobSpec(node, this.vars);
    const shown = {
      kind: 'job',
      step: stepName,
      job: spec.job,
      group: spec.group,
      sgbd: spec.sgbd,
      argText: spec.argText,
    };
    this.trace.push(shown);
    if (typeof this.host.job !== 'function')
      throw new AblHalt(
        `this build has no way to run ${spec.job || 'a job'} on the car`,
        { step: stepName, node: node.id }
      );
    // A failed or timed-out job counts as no answer. The host sets `asking`
    // while a confirm is open, and must not send once `expired` is set.
    let answer;
    try {
      answer = await ablWithTimeout(
        this.host.job(spec),
        Number(this.host.jobTimeoutMs) || ABL_JOB_TIMEOUT_MS,
        `${spec.job || 'a job'} on ${spec.sgbd || spec.group || 'the car'}`,
        () => !!spec.asking
      );
    } catch (e) {
      if (e instanceof AblHalt) throw e;
      answer = null;
      shown.timedOut = /timed out/.test(String((e && e.message) || ''));
      spec.expired = shown.timedOut;
      if (shown.timedOut) console.warn(`[abl] ${e.message}`);
    }
    // {error} or {refused} counts as no answer; `notify` errors are shown.
    if (
      answer &&
      typeof answer === 'object' &&
      (answer.error || answer.refused)
    ) {
      shown.error = answer.error ? String(answer.error) : 'declined';
      shown.refused = !!answer.refused;
      console.warn(
        `[abl] ${spec.job || 'job'} on ${answer.sgbd || spec.sgbd || spec.group}: ${shown.error}`
      );
      if (
        answer.notify &&
        answer.error &&
        this.host.ui &&
        typeof this.host.ui.message === 'function'
      )
        await this.host.ui.message({
          kind: 'message',
          step: stepName,
          text:
            `${spec.job} could not be executed on ` +
            `${answer.sgbd || spec.sgbd || spec.group}:\n${shown.error}`,
          value: '',
          wait: true,
          timeout: 0,
          live: false,
        });
      answer = null;
    }
    this.answer = answer || null;
    answer = this.answer;
    shown.answered = !!(answer && Array.isArray(answer.sets));
    this.out = {};
    const variante = ablJobResult(answer, '/Result/Status/VARIANTE');
    if (variante != null) this.out.VARIANTE = variante;
  }

  /**
   * Run a sub-module, or a native service standing in for it.
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async runSubmodule(node, stepName) {
    const ref = String(node.ref || '');
    const ident = String((node.module || {}).identifier || '');
    // in/out variables are passed by name
    const seed = {};
    for (const [name, expr] of Object.entries(node.inout_params || {})) {
      const v =
        expr && typeof expr === 'object' && 'expr' in expr
          ? ablEval(expr.expr, {
              vars: this.vars,
              out: this.out,
              answer: this.answer,
            })
          : expr;
      seed[name] = v === undefined ? this.vars[name] : v;
    }
    this.trace.push({
      kind: 'submodule',
      step: stepName,
      ref,
      identifier: ident,
      title: String((node.module || {}).title || ''),
    });
    // try a native stand-in first
    const native = this.host.native || {};
    if (typeof native.submodule === 'function') {
      const r = await native.submodule({ ref, identifier: ident, seed });
      if (r && typeof r === 'object') {
        this.out = r;
        for (const k of Object.keys(node.inout_params || {}))
          if (k in r) this.vars[k] = r[k];
        for (const [k, v] of Object.entries(r)) this.vars[k] = v;
        return;
      }
    }
    if (typeof this.host.module !== 'function')
      throw new AblHalt(
        `this build cannot run the library module ${ident || ref} that ` +
          `${stepName} calls`,
        { step: stepName, node: node.id }
      );
    const sub = await this.host.module({ ref, identifier: ident });
    if (!sub)
      throw new AblHalt(
        `the library module ${ident || ref} does not ship in this build`,
        { step: stepName, node: node.id }
      );
    const child = new AblEngine(sub, this.host);
    child.budget = this.budget;
    child.seed(seed);
    await child.run();
    this.budget = child.budget;
    for (const t of child.trace) this.trace.push(t);
    for (const d of child.documents) this.documents.push(d);
    const back = {};
    for (const k of Object.keys(node.inout_params || {}))
      if (k in child.vars) back[k] = child.vars[k];
    for (const [k, v] of Object.entries(back)) this.vars[k] = v;
    this.out = Object.assign({}, child.vars);
  }

  /**
   * Run a service that has no screen of its own.
   * @param {object} node
   * @param {string} stepName
   * @returns {Promise<void>}
   */
  async runNative(node, stepName) {
    const ref = String(node.dialog_ref || '');
    const native = this.host.native || {};
    const name = ABL_NATIVE[ref];
    const fn = name && typeof native[name] === 'function' ? native[name] : null;
    if (!fn)
      throw new AblHalt(
        `this build does not provide the ${name || ref} service that ` +
          `${stepName} needs`,
        { step: stepName, node: node.id, kind: `dialog ${ref}` }
      );
    this.trace.push({ kind: 'native', step: stepName, service: name, ref });
    const r = await fn({ vars: this.vars, node });
    this.out = r && typeof r === 'object' ? r : {};
    for (const [k, v] of Object.entries(this.out)) this.vars[k] = v;
  }
}

/**
 * Screenless services by dialog id.
 * @type {Object<string, string>}
 */
const ABL_NATIVE = {
  52637835: 'faultList',
  70271166731: 'context',
  69973561867: 'context',
  68072409611: 'context',
  67207569803: 'context',
  69913852939: 'context',
  52672267: 'systemVars',
  52677899: 'characteristics',
  51872651: 'vehicleState',
  61002193291: 'ignitionState',
};

/**
 * A switch arm key: verdict names as-is, else a number.
 * @param {*} v
 * @returns {string|null}
 */
function ablSwitchKey(v) {
  if (v == null) return null;
  if (typeof v === 'string' && ABL_RESULTS.includes(v)) return v;
  const n = ablNum(v);
  if (n != null) return String(Math.trunc(n));
  return String(v);
}

/**
 * Labels a switch value can match: quoted, bare, then as a number.
 * @param {*} v
 * @returns {string[]}
 */
function ablSwitchKeys(v) {
  if (v == null) return [];
  const out = [];
  if (typeof v === 'string') {
    const s = v.trim();
    if (s) {
      out.push(`"${s}"`);
      out.push(s);
    }
  }
  const k = ablSwitchKey(v);
  if (k != null && !out.includes(k)) out.push(k);
  return out;
}

/**
 * Parse the document a `document` node asks for.
 * @param {object} node
 * @returns {{action: string, name: string, info: string, formats: string[],
 *            slot: number}}
 */
function ablDocument(node) {
  const raw = String(node.arg || '');
  const strs = [...raw.matchAll(/"([^"]*)"|(\bnull\b)/g)].map((m) =>
    m[2] ? '' : m[1]
  );
  const slotM = raw.match(/,\s*(\d+)\s*$/);
  return {
    action: String(node.action || 'Add'),
    name: strs[0] || '',
    info: strs[1] || '',
    formats: (strs[2] || '').split('|').filter(Boolean),
    slot: slotM ? Number(slotM[1]) : 0,
  };
}

if (typeof module !== 'undefined')
  module.exports = {
    AblEngine,
    AblHalt,
    ABL_RESULTS,
    ABL_NATIVE,
    ablText,
    ablConcat,
    ablValueText,
    ablChoices,
    ablEval,
    ablJobResult,
    ablJobSpec,
    ablNum,
    ablTruthy,
    ablCompare,
    ablDocument,
    ablSwitchKey,
  };
