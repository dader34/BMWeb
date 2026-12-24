/**
 * @file EDIABAS sessions and the job runner: runs a job in the VM over the
 * live bus.
 */
/* exported sessionFor, switchSession, forgetSessions, newTally, driveJobOverBus, webRunJob, webRunJobAnywhere, webSetRemoteAction, webDropSession, webProvideJobCode */

/** Most telegram exchanges one job may take: a request to every unit of a car takes over a hundred. */
const MAX_JOB_PASSES = 256;

/**
 * The VM's synchronous send: returns a remembered answer or throws to unwind.
 * @callback SendFn
 * @param {ArrayLike<number>} out - Request without checksum.
 * @param {CommParams} comm
 * @returns {number[]}
 * @throws {Error} The telegram's interface error, or the unwind.
 */

/**
 * One request/answer on the wire.
 * @callback ExchangeFn
 * @param {number[]} out - Request without checksum.
 * @param {CommParams} comm
 * @returns {Promise<number[]>}
 */

/**
 * One SGBD's session state.
 * @typedef {object} Session
 * @property {Map<string, any>} shared - Data shared across jobs.
 * @property {boolean} inited - INITIALISIERUNG has run.
 * @property {CommParams|null} comm
 */

/**
 * @typedef {object} DriveResult
 * @property {object[]} sets
 * @property {Best2Vm} vm
 */

/**
 * Counts of answered and unanswered telegrams.
 * @typedef {object} AnswerTally
 * @property {number} empty
 * @property {number} real
 */

/**
 * @returns {AnswerTally}
 */
function newTally() {
  return { empty: 0, real: 0 };
}

/**
 * Sessions by SGBD: init runs once, shared data and wire settings persist
 * across that SGBD's jobs.
 * @type {Map<string, Session>}
 */
const sessions = new Map();

/**
 * The session for an SGBD, created on first use.
 * @param {string} sgbd
 * @returns {Session}
 */
function sessionFor(sgbd) {
  const key = String(sgbd).toLowerCase();
  let s = sessions.get(key);
  if (!s) {
    s = { shared: new Map(), inited: false, comm: null };
    sessions.set(key, s);
  }
  return s;
}

/**
 * End a session, running its ENDE job; the answer is ignored.
 * @param {string} sgbd
 * @param {ExchangeFn} [exchange] - Wire for ENDE.
 */
async function endSession(sgbd, exchange) {
  const key = String(sgbd).toLowerCase();
  const s = sessions.get(key);
  if (!s || !s.inited) {
    sessions.delete(key);
    return;
  }
  sessions.delete(key);
  try {
    const { code } = await jobCodeFor(key);
    if (code && code.jobs && code.jobs.ENDE !== undefined) {
      await webRunJob(sgbd, 'ENDE', null, {
        noInit: true,
        shared: s.shared,
        comm: s.comm,
        exchange,
      });
    }
  } catch {
    /* the session is over either way */
  }
}

/**
 * The loaded SGBD, lowercased; one at a time.
 * @type {string|null}
 */
let loadedSgbd = null;

/**
 * Forget a reset module's session so the next job inits again; no ENDE.
 * @param {string} sgbd
 */
function webDropSession(sgbd) {
  const key = String(sgbd).toLowerCase();
  sessions.delete(key);
  if (loadedSgbd === key) loadedSgbd = null;
  webBus.sessionConcept = null;
  webBus.inited = null;
}

/**
 * Make `sgbd` the loaded SGBD, ending the previous session first.
 * @param {string} sgbd
 * @param {ExchangeFn} [exchange] - Wire for the old ENDE; raw when the lock is held.
 */
async function switchSession(sgbd, exchange) {
  const key = String(sgbd).toLowerCase();
  if (loadedSgbd === key) return;
  const prev = loadedSgbd;
  loadedSgbd = key;
  // A different ECU may be on a different wire.
  if (prev) {
    await endSession(prev, exchange);
    webBus.sessionConcept = null;
    webBus.inited = null;
  }
}

/** Forget every session without ENDE, once the cable is gone. */
function forgetSessions() {
  sessions.clear();
  loadedSgbd = null;
}

/**
 * The error send() throws to unwind a pass whose answer is not known yet.
 * @returns {Error & {needAnswer: true}}
 */
function needAnswerError() {
  const need = new Error('__need_answer__');
  need.needAnswer = true;
  return need;
}

/**
 * Silence or a bad echo, which is handed to the job as its interface error;
 * damaged frames end the job at once.
 * @param {any} err
 * @returns {boolean} True for IFH-0009 / IFH-0003.
 */
function isNoUsableAnswer(err) {
  return !!(err && (err.ifh === 'IFH-0009' || err.ifh === 'IFH-0003'));
}

/**
 * Run a VM job over the async bus by replaying it, one new answer per pass.
 * An unanswered telegram reaches the job as its interface error: a job that
 * masked it goes on, any other job ends with that error.
 * @param {(send: SendFn, now: Date) => Best2Vm} buildVm - Fresh VM per pass.
 * @param {string} job
 * @param {string} arg
 * @param {AnswerTally} tally - Updated in place.
 * @param {ExchangeFn} [exchange] - Defaults to webBus.exchange.
 * @param {number} [maxPasses]
 * @returns {Promise<DriveResult>}
 * @throws {Error} A VM error, a wire error other than silence, or no settle.
 */
async function driveJobOverBus(
  buildVm,
  job,
  arg,
  tally,
  exchange,
  maxPasses = MAX_JOB_PASSES
) {
  const wire = exchange || ((out, comm) => webBus.exchange(out, comm));
  // What each telegram came to: its answer or its interface error.
  const outcomes = new Map();
  const jobNow = new Date();
  for (let attempt = 0; attempt < maxPasses; attempt++) {
    let missing = null;
    let sendSeq = 0;
    const send = (out, comm) => {
      const key = `${sendSeq++}:${Array.from(out)}`;
      const known = outcomes.get(key);
      if (!known) {
        missing = { key, out: Array.from(out), comm };
        throw needAnswerError();
      }
      if (known.error) throw known.error;
      return known.answer;
    };
    const vm = buildVm(send, jobNow);
    try {
      const sets = vm.run(job, arg);
      return { sets, vm };
    } catch (e) {
      if (!missing || !e.needAnswer) throw e;
      const outcome = {};
      try {
        outcome.answer = Array.from(
          (await wire(missing.out, missing.comm)) || []
        );
      } catch (err) {
        if (!isNoUsableAnswer(err)) throw err;
        outcome.error = err;
        tally.empty++;
      }
      if (outcome.answer && outcome.answer.length) tally.real++;
      // When it came in, so every replay reads the same clock.
      (outcome.answer || outcome.error).elapsedMs = Date.now() - jobNow;
      outcomes.set(missing.key, outcome);
    }
  }
  throw new Error(`job did not settle after ${maxPasses} telegram exchanges`);
}

/**
 * Parsed job code and tables per SGBD, loaded once per page.
 * @type {Map<string, Promise<{code: ?object, tables: object}>>}
 */
const jobCodeCache = new Map();

/** Each SGBD's own array size, where its file declares one. */
let arraySizes = null;

/**
 * The array size an SGBD's jobs run with, or undefined for the default.
 * @param {string} sgbd
 * @returns {Promise<number|undefined>}
 */
async function arraySizeFor(sgbd) {
  if (!arraySizes) {
    arraySizes = webFetchJson('data/job-array-sizes.json').then((t) => t || {});
    // Retry a failed fetch next time.
    arraySizes.catch(() => (arraySizes = null));
  }
  return (await arraySizes)[String(sgbd).toLowerCase()];
}

/**
 * An SGBD's job code and tables, cached.
 * @param {string} sgbd
 * @returns {Promise<{code: ?object, tables: object}>}
 */
function jobCodeFor(sgbd) {
  const key = String(sgbd).toLowerCase();
  let p = jobCodeCache.get(key);
  if (!p) {
    p = (async () => {
      const code = await webFetchJson(`data/job-code/${key}.json`);
      const tables = code
        ? (await webFetchJson(`data/sgbd-tables/${key}.json`)) || {}
        : {};
      return { code, tables };
    })();
    jobCodeCache.set(key, p);
    // Retry a failed fetch next time.
    const forget = () => {
      if (jobCodeCache.get(key) === p) jobCodeCache.delete(key);
    };
    p.then((r) => r.code || forget(), forget);
  }
  return p;
}

/**
 * Register job code no chassis archive carries (WebKFP's programming SGBDs).
 * @param {string} sgbd
 * @param {object} code
 * @param {object} [tables]
 * @returns {void}
 */
function webProvideJobCode(sgbd, code, tables) {
  jobCodeCache.set(
    String(sgbd).toLowerCase(),
    Promise.resolve({ code, tables: tables || {} })
  );
}

/**
 * Run a job over the live bus inside its SGBD's session.
 * @param {string} sgbd
 * @param {string} job
 * @param {string|null} arg
 * @param {{shared?: Map<string, any>, comm?: CommParams|null, noInit?: boolean, exchange?: ExchangeFn, interfaceType?: string, maxPasses?: number}} [opts] -
 *   A detached session, and the raw exchange when the bus lock is held.
 * @returns {Promise<{sets: object[]}>}
 * @throws {Error} No job code, no answer at all (IFH-0009), or a job/wire error.
 */
async function webRunJob(sgbd, job, arg, opts = {}) {
  const { code, tables } = await jobCodeFor(sgbd);
  if (!code) throw new Error(`no job code shipped for ${sgbd}`);
  const sharedTables = await loadSharedTables();
  const arraySize = await arraySizeFor(sgbd);
  const session = opts.shared
    ? { shared: opts.shared, inited: true, comm: opts.comm || null }
    : sessionFor(sgbd);
  const argText = arg == null ? '' : String(arg);
  const tally = newTally();
  // Each replay starts from the session's shared data; the last one is kept.
  let passShared = session.shared;

  const { sets, vm } = await driveJobOverBus(
    (send, now) => {
      passShared = new Map(session.shared);
      return new Best2Vm(code, {
        tables,
        extTables: sharedTables,
        arraySize,
        args: argText,
        allowWrites: true,
        shared: passShared,
        inited: session.inited,
        comm: session.comm,
        interfaceType: opts.interfaceType,
        now,
        send,
      });
    },
    job,
    argText,
    tally,
    opts.exchange,
    opts.maxPasses
  );
  for (const [key, value] of passShared) session.shared.set(key, value);
  session.inited = true;
  session.comm = vm.comm || session.comm;
  // No answer at all is an error, not an empty result.
  if (tally.empty && !tally.real) {
    throw ifhError(
      'IFH-0009',
      'the ECU did not answer any telegram in this job'
    );
  }
  return { sets };
}

// ---- jobs on a shared car ----

/**
 * The user action the next jobs serve, so a shared car's owner approves it once.
 * @type {{id: string, label: string, jobs: string[]}|null}
 */
let webRemoteAction = null;

/**
 * @param {{id: string, label: string, jobs: string[]}|null} action
 * @returns {void}
 */
function webSetRemoteAction(action) {
  webRemoteAction = action;
}

/** This browser is a remote helper with no cable of its own. */
function webOnSharedCar() {
  return (
    typeof window !== 'undefined' &&
    !!window.Remote &&
    window.Remote.role === 'helper'
  );
}

/**
 * Run a job on this cable, or on a shared car's owner through /api.
 * @param {string} sgbd
 * @param {string} job
 * @param {string|null} [arg]
 * @returns {Promise<{sets: object[]}>}
 */
async function webRunJobAnywhere(sgbd, job, arg) {
  const text = arg == null ? '' : String(arg);
  if (!webOnSharedCar()) return webRunJob(sgbd, job, text);
  const q = text ? `?arg=${encodeURIComponent(text)}` : '';
  const d = await api(
    `/api/ecu/${encodeURIComponent(sgbd)}/run/${encodeURIComponent(job)}${q}`,
    { method: 'POST', action: webRemoteAction || undefined }
  );
  return { sets: (d && d.sets) || [] };
}
