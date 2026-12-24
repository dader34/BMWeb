// Remote diagnostics: an owner with the cable shares a session, and a helper
// with the code drives the app against the owner's car. Only car routes
// cross, over a WebRTC DataChannel; the owner runs each through its own shim.
// Signaling goes through the beta worker (tools/beta/worker.js).
//
// - The helper is untrusted: every safety check happens on the owner (_ownerHandle).

/**
 * Car routes forwarded to the owner; everything else is answered locally.
 * Matched from the start of the path, so no other address can pass as one.
 * @type {RegExp}
 */
const REMOTE_CAR_ROUTE =
  /^\/api\/(ecu\/[^/]+\/(run|clear|write|flash)\/|port\b|state\b|flash\/)/;
/**
 * A whole flashing operation run by the owner (window.flashOperations).
 * Always asks the owner.
 * @type {RegExp}
 */
const REMOTE_OPERATION_ROUTE = /^\/api\/flash\/([a-z0-9-]+)/;
/** Owner silence during an operation before the helper gives up. */
const REMOTE_OPERATION_IDLE_MS = 10 * 60 * 1000;
/** Larger channel messages are split into ordered parts. */
const REMOTE_PART_SIZE = 48 * 1024;
const REMOTE_PART_MAX = 256;
const REMOTE_PART_TOTAL_MAX = 6 * 1024 * 1024;
/**
 * Session-keeping jobs that never prompt the owner.
 * @type {RegExp}
 */
const REMOTE_PLUMBING =
  /^(INITIALISIERUNG|IDENT|IDENT_\w+|INFO|DIAGNOSE_(AUFRECHT|ENDE|MODE)|ENDE)$/i;
/** How long an owner's approval of an action lasts, ms. */
const REMOTE_APPROVAL_MS = 15 * 60 * 1000;

/**
 * The app version both ends must share, or 'dev'.
 * @returns {string}
 */
function remoteVersion() {
  if (typeof window === 'undefined') return 'dev';
  if (window.BMWEB_VERSION) return String(window.BMWEB_VERSION);
  return 'dev';
}

/**
 * The user action a helper tags a job with, shown to the owner in the prompt.
 * Helper-supplied: it may only reuse consent already given for the same
 * request, never grant it.
 * @typedef {Object} RemoteAction
 * @property {string} id - Up to 64 chars.
 * @property {string} label - Up to 80 chars.
 * @property {string[]} jobs - Up to 30, each up to 40 chars.
 */

/**
 * A data channel message.
 * @typedef {Object} RemoteMessage
 * @property {'hello'|'admit'|'req'|'res'|'prog'|'part'} t - prog: operation progress; part: piece of a large message.
 * @property {string} [id] - req, res.
 * @property {string} [path] - req.
 * @property {{method?: string, body?: string, action?: RemoteAction}} [init] - req.
 * @property {number} [status] - res.
 * @property {any} [body] - res.
 * @property {number} [took] - ms on the owner's cable (res).
 * @property {boolean} [ok] - admit.
 * @property {'version'} [reason] - admit.
 * @property {string} [ua] - hello.
 * @property {string} [v] - hello.
 * @property {'rw'|'ro'} [access] - admit.
 */

/**
 * The remote-diagnostics engine: signaling, WebRTC, session state and the
 * owner-side security gate. remote-ui.js drives it through hooks.
 */
const Remote = {
  role: null, // 'owner' | 'helper' | null
  code: null,
  pc: null, // RTCPeerConnection
  chan: null, // RTCDataChannel
  poll: null, // signaling poll timer
  pending: new Map(), // helper: reqId -> {resolve, reject, timer}
  partSeq: 0, // outbound multi-part messages
  parts: new Map(), // inbound: partId -> {n, pieces, size}
  seq: 0,
  onLog: null, // owner console hook
  onState: null, // UI hook: 'connecting'|'live'|'closed'
  jobs: 0,
  ending: false, // set during end(), so onclose does not re-host
  waiters: [], // helper: resolvers parked until the channel opens

  // ---- owner-side access policy, enforced in _ownerHandle ----
  // Keep confirm on and the helper unaccepted until the owner clicks accept.
  access: 'rw', // 'ro' refuses every write and actuator
  confirmActions: true, // writes and actuators wait for owner approval
  accepted: false,
  onGate: null, // owner approves a write: (req) -> Promise<bool>
  onAwait: null, // helper: (waiting, path), a request awaits the owner
  onOperation: null, // owner: progress of a helper's flashing operation
  awaiting: 0, // helper: outstanding awaited requests
  onAccept: null, // owner admits a helper: (info) -> Promise<bool>
  peerInfo: null, // {ip, ua, at} for the admit prompt
  approved: new Map(), // action id + request -> {label, at}

  /**
   * The signaling base URL, from the beta report endpoint; '' when unset.
   * @returns {string}
   */
  base() {
    const dflt =
      typeof BETA_ENDPOINT_DEFAULT === 'string' ? BETA_ENDPOINT_DEFAULT : '';
    const ep =
      typeof Settings !== 'undefined'
        ? Settings.get('betaEndpoint', dflt)
        : dflt;
    // ".../report" -> ".../rtc"
    return ep ? ep.replace(/\/report$/, '') : '';
  },

  /**
   * ICE servers: public STUN, plus TURN from Settings 'turn' when set.
   * @returns {{iceServers: object[]}}
   */
  ICE() {
    const servers = [{ urls: 'stun:stun.l.google.com:19302' }];
    const turn =
      typeof Settings !== 'undefined' ? Settings.get('turn', null) : null;
    if (turn && turn.urls) servers.push(turn);
    return { iceServers: servers };
  },

  /**
   * A fresh session code: 8 unambiguous characters.
   * @returns {string}
   */
  newCode() {
    const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const a = crypto.getRandomValues(new Uint8Array(8));
    return Array.from(a, (b) => abc[b % abc.length]).join('');
  },

  /**
   * POST to a signaling route with the session code.
   * @param {string} action - Route under `/rtc/`.
   * @param {object} body
   * @returns {Promise<any>}
   * @throws {Error} When no endpoint is configured or the request fails.
   */
  async sig(action, body) {
    const base = this.base();
    if (!base) throw new Error('no signaling endpoint configured');
    const res = await fetch(`${base}/rtc/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: this.code, ...body }),
    });
    if (!res.ok) {
      throw new Error(
        (await res.json().catch(() => ({}))).error || `signaling ${res.status}`
      );
    }
    return res.json();
  },

  /**
   * Log a session line (owner console; helper browser console and status bar).
   * @param {string} text
   * @returns {void}
   */
  log(text) {
    this.jobs += /job/.test(text) ? 1 : 0;
    // prefix the idle gap since the previous line
    const now = Date.now();
    const gap = this._lastLogAt ? now - this._lastLogAt : 0;
    this._lastLogAt = now;
    if (gap >= 700 && /running/.test(text)) text = `+${gap} ms · ${text}`;
    if (this.onLog) this.onLog(text);
    if (this.role === 'helper') {
      if (typeof console !== 'undefined') console.log('[remote] ' + text);
      if (/^(slow|helper idle)/.test(text) && typeof sbLeft !== 'undefined')
        sbLeft.textContent = text;
    }
  },

  // ---- owner: run forwarded requests ----

  /**
   * Owner: run a helper's request after the route allowlist, access level and
   * approval checks. The single security boundary.
   * @param {RemoteMessage} msg - The helper's `req`.
   * @returns {Promise<void>}
   */
  async _ownerHandle(msg) {
    if (msg.t !== 'req') return;
    const reply = (status, body, took) =>
      this._send({ t: 'res', id: msg.id, status, body, took });

    // (1) Route allowlist: refuse anything else, never fetch it.
    const rel = String(msg.path || '');
    if (!REMOTE_CAR_ROUTE.test(rel)) {
      this.log(`refused (not a car route): ${rel.slice(0, 80)}`);
      return reply(403, { error: 'remote: route not permitted' });
    }

    const opM = REMOTE_OPERATION_ROUTE.exec(rel);
    if (opM) return this._ownerOperation(msg, opM[1], reply);

    const runM = /^\/api\/ecu\/([^/]+)\/(run|clear|write|flash)\/([^/?]+)/.exec(
      rel
    );
    const sgbd = runM ? runM[1] : '';
    const verb = runM ? runM[2] : /\/(port|state)\b/.test(rel) ? 'read' : '';
    let job;
    try {
      job = runM ? decodeURIComponent(runM[3]) : '';
    } catch {
      this.log(`refused (bad job name): ${rel.slice(0, 80)}`);
      return reply(400, { error: 'remote: bad job name' });
    }
    // Writes: clear/write/flash routes, write jobs and actuators. Never pass an
    // empty job name to isWriteJob (it denies by default).
    const isRunFamily = !!runM;
    const isW =
      isRunFamily && typeof isWriteJob === 'function' && isWriteJob(job);
    const isActuator = isRunFamily && /^(STEUERN|STELL|START)/i.test(job);
    const dangerous =
      verb === 'clear' ||
      verb === 'write' ||
      verb === 'flash' ||
      isW ||
      isActuator;

    // (2) Read-only refuses every write and actuator.
    if (this.access === 'ro' && dangerous) {
      this.log(`blocked (read-only session): ${sgbd} ${job || verb}`);
      return reply(403, { error: 'remote: this session is read-only' });
    }

    // (3) Writes wait for the owner's approval. An approval covers only the
    // request the owner saw, repeated under the same action, until it expires.
    const act = this._actionOf(msg);
    const approvalKey = act ? this._approvalKey(act, msg) : '';
    const plumbing = isRunFamily && REMOTE_PLUMBING.test(job);
    if (
      dangerous &&
      !plumbing &&
      this.confirmActions &&
      typeof this.onGate === 'function'
    ) {
      const under = act && this._approvedAction(approvalKey);
      if (under) {
        this.log(`under your approval "${under.label}": ${sgbd} ${job}`);
      } else {
        this.log(`awaiting your approval: ${sgbd} ${job || verb}`);
        let ok;
        try {
          ok = await this.onGate({
            sgbd,
            job: job || verb,
            arg: this._argOf(msg),
            action: act,
          });
        } catch {
          ok = false;
        }
        if (!ok) {
          this.log(`you declined: ${sgbd} ${job || verb}`);
          return reply(403, {
            error: 'remote: the car owner declined this action',
          });
        }
        if (act) this._approveAction(approvalKey, act);
      }
    }

    this.log(`job ${sgbd || ''} ${job || verb} · running…`);
    const t0 = Date.now();
    let status, body;
    // Only the method and a text body go to the owner's own fetch.
    const sent = msg.init && typeof msg.init === 'object' ? msg.init : null;
    const init = sent
      ? {
          method: String(sent.method || 'GET'),
          body: typeof sent.body === 'string' ? sent.body : undefined,
        }
      : undefined;
    try {
      const res = await window.fetch(rel, init);
      status = res.status;
      body = await res.json().catch(() => ({}));
      if (runM || verb === 'read') {
        this.log(
          `job ${sgbd || ''} ${job || verb} · ${status === 200 ? 'ok' : status} · ${Date.now() - t0} ms on the cable`
        );
      }
    } catch (e) {
      status = 500;
      body = { error: e.message };
    }
    reply(status, body, Date.now() - t0);
  },

  /**
   * Owner: run a whole flashing operation for the helper, reporting progress.
   * @param {RemoteMessage} msg
   * @param {string} op - Operation name.
   * @param {(status: number, body: object, took?: number) => void} reply
   * @returns {Promise<void>}
   */
  async _ownerOperation(msg, op, reply) {
    // the flashing code may not be loaded yet
    if (typeof flashOperationsLoad === 'function') {
      try {
        await flashOperationsLoad();
      } catch (e) {
        this.log(`refused (flashing did not load): ${op}`);
        return reply(503, { error: `remote: ${e.message}` });
      }
    }
    const ops = typeof window !== 'undefined' && window.flashOperations;
    const handler =
      ops && Object.prototype.hasOwnProperty.call(ops, op) ? ops[op] : null;
    if (!handler) {
      this.log(`refused (unknown operation): ${op}`);
      return reply(404, { error: `remote: unknown operation ${op}` });
    }
    if (this.access === 'ro' && handler.write) {
      this.log(`blocked (read-only session): ${handler.label}`);
      return reply(403, { error: 'remote: this session is read-only' });
    }
    const text =
      msg.init && typeof msg.init.body === 'string' ? msg.init.body : '';
    let what;
    try {
      what = handler.describe(text);
    } catch (e) {
      this.log(`refused (bad payload): ${handler.label}: ${e.message}`);
      return reply(400, { error: `remote: ${e.message}` });
    }
    // Always ask before a write, whatever the confirm setting.
    if (handler.write) {
      if (typeof this.onGate !== 'function')
        return reply(403, {
          error: 'remote: this owner cannot approve a flash',
        });
      this.log(`awaiting your approval: ${handler.label} — ${what}`);
      let ok;
      try {
        ok = await this.onGate({
          sgbd: handler.module,
          job: handler.label,
          arg: what,
          action: this._actionOf(msg),
          operation: true,
        });
      } catch {
        ok = false;
      }
      if (!ok) {
        this.log(`you declined: ${handler.label}`);
        return reply(403, {
          error: 'remote: the car owner declined the flash',
        });
      }
    }
    this.log(`${handler.label} · running on this cable…`);
    const show = (ev) => {
      if (typeof this.onOperation !== 'function') return;
      try {
        this.onOperation({
          label: handler.label,
          what,
          write: !!handler.write,
          ...ev,
        });
      } catch {
        /* a UI error must not stop the operation */
      }
    };
    show({ phase: 'start' });
    const t0 = Date.now();
    let last = -1;
    const cb = {
      stage: (stage) => {
        this.log(`${handler.label} · ${stage}`);
        this._send({ t: 'prog', id: msg.id, stage });
        show({ phase: 'stage', stage });
      },
      progress: (pct, what2) => {
        if (pct === last) return;
        last = pct;
        this._send({ t: 'prog', id: msg.id, pct, what: what2 });
        show({ phase: 'progress', pct, stage: what2 });
      },
      note: (note) => this._send({ t: 'prog', id: msg.id, note }),
    };
    try {
      const r = await handler.run(text, cb);
      this.log(
        `${handler.label} · ${r.status} · ${Math.round((Date.now() - t0) / 1000)} s`
      );
      show({
        phase: 'done',
        ok: !!r.ok,
        status: r.status,
        took: Date.now() - t0,
      });
      reply(200, r, Date.now() - t0);
    } catch (e) {
      this.log(`${handler.label} · failed: ${e.message}`);
      show({
        phase: 'done',
        ok: false,
        status: e.message,
        took: Date.now() - t0,
      });
      reply(500, { ok: false, status: e.message }, Date.now() - t0);
    }
  },

  /**
   * The request's action tag, validated.
   * @param {RemoteMessage} msg
   * @returns {RemoteAction|null}
   */
  _actionOf(msg) {
    const a = msg && msg.init && msg.init.action;
    if (!a || typeof a !== 'object') return null;
    const id = String(a.id || '').slice(0, 64);
    if (!id) return null;
    return {
      id,
      label: String(a.label || '').slice(0, 80),
      jobs: Array.isArray(a.jobs)
        ? a.jobs.slice(0, 30).map((j) => String(j).slice(0, 40))
        : [],
    };
  },

  /**
   * What an approval is bound to: the action and the exact request (module,
   * job, arguments, method and body).
   * @param {RemoteAction} act
   * @param {RemoteMessage} msg
   * @returns {string}
   */
  _approvalKey(act, msg) {
    const init = msg.init && typeof msg.init === 'object' ? msg.init : {};
    return JSON.stringify([
      act.id,
      String(msg.path || ''),
      String(init.method || 'GET').toUpperCase(),
      typeof init.body === 'string' ? init.body : '',
    ]);
  },

  /**
   * The owner's unexpired approval of a request, or null.
   * @param {string} key - from _approvalKey
   * @returns {{label: string, at: number}|null}
   */
  _approvedAction(key) {
    const a = this.approved.get(key);
    if (!a) return null;
    if (Date.now() - a.at > REMOTE_APPROVAL_MS) {
      this.approved.delete(key);
      return null;
    }
    return a;
  },
  /**
   * Record the owner's approval of a request.
   * @param {string} key - from _approvalKey
   * @param {RemoteAction} act
   * @returns {void}
   */
  _approveAction(key, act) {
    this.approved.set(key, { label: act.label, at: Date.now() });
  },

  /**
   * A request's job argument, best effort, to show the owner.
   * @param {RemoteMessage} msg
   * @returns {string}
   */
  _argOf(msg) {
    try {
      const q = String(msg.path || '').split('?')[1] || '';
      const p = new URLSearchParams(q);
      return p.get('arg') || p.get('args') || (msg.init && msg.init.body) || '';
    } catch {
      return '';
    }
  },

  /**
   * Helper: resolve once the channel is open; never fall through to the local shim.
   * @param {number} [ms=20000]
   * @returns {Promise<void>}
   */
  _ready(ms = 20000) {
    if (this.chan && this.chan.readyState === 'open') return Promise.resolve();
    if (this.role !== 'helper') {
      return Promise.reject(new Error('not in a remote session'));
    }
    return new Promise((resolve, reject) => {
      const w = { resolve, reject, timer: null };
      w.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((x) => x !== w);
        reject(new Error('remote: the shared car did not connect'));
      }, ms);
      this.waiters.push(w);
    });
  },
  /**
   * Settle every parked `_ready` waiter.
   * @param {Error} [err] - Reject with this; else resolve.
   * @returns {void}
   */
  _wake(err) {
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) {
      clearTimeout(w.timer);
      err ? w.reject(err) : w.resolve();
    }
  },

  /**
   * Whether a route needs the owner's approval; only for the helper's wait UI.
   * @param {string} path
   * @returns {boolean}
   */
  _needsApproval(path) {
    if (REMOTE_OPERATION_ROUTE.test(String(path || ''))) return true;
    const m = /\/api\/ecu\/([^/]+)\/(run|clear|write|flash)\/([^/?]+)/.exec(
      String(path || '')
    );
    if (!m) return false;
    if (m[2] !== 'run') return true;
    const job = decodeURIComponent(m[3]);
    if (/^(STEUERN|STELL|START)/i.test(job)) return true;
    return typeof isWriteJob === 'function' && isWriteJob(job);
  },

  /**
   * Helper: send a car fetch to the owner and resolve with a Response.
   * @param {string} path
   * @param {RequestInit & {action?: RemoteAction}} [init]
   * @returns {Promise<Response>}
   * @throws {Error} On timeout or a dropped session.
   */
  async request(path, init) {
    await this._ready();
    // log the helper's own idle time (e.g. a throttled background tab)
    if (this._lastRes) {
      const idle = Date.now() - this._lastRes;
      if (idle > 800) {
        const m = /\/run\/([^/?]+)/.exec(String(path || ''));
        const hidden =
          typeof document !== 'undefined' && document.hidden ? 'yes' : 'no';
        this.log(
          `helper idle ${idle} ms before ${m ? decodeURIComponent(m[1]) : path} (tab hidden: ${hidden})`
        );
      }
    }
    // tell the helper it waits on a person
    const gated = this._needsApproval(path) && this.access !== 'ro';
    if (gated) {
      this.awaiting = (this.awaiting || 0) + 1;
      if (this.onAwait) this.onAwait(true, path);
    }
    const settle = () => {
      if (!gated) return;
      this.awaiting = Math.max(0, (this.awaiting || 0) - 1);
      if (this.onAwait) this.onAwait(this.awaiting > 0, path);
    };
    return new Promise((resolve, reject) => {
      const id = `${++this.seq}`;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        settle();
        reject(new Error('remote timeout: the owner did not answer'));
      }, 60000);
      this.pending.set(id, {
        resolve: (v) => {
          settle();
          resolve(v);
        },
        reject: (e) => {
          settle();
          reject(e);
        },
        timer,
        at: Date.now(),
        path,
      });
      // method, body and the action tag only
      const act =
        init && init.action && typeof init.action === 'object'
          ? {
              id: String(init.action.id || '').slice(0, 64),
              label: String(init.action.label || '').slice(0, 80),
              jobs: Array.isArray(init.action.jobs)
                ? init.action.jobs
                    .slice(0, 30)
                    .map((j) => String(j).slice(0, 40))
                : [],
            }
          : undefined;
      const safeInit = init
        ? {
            method: init.method || 'GET',
            body: typeof init.body === 'string' ? init.body : undefined,
            action: act && act.id ? act : undefined,
          }
        : undefined;
      this._send({ t: 'req', id, path, init: safeInit });
    });
  },

  /**
   * Helper: ask the owner to run a whole flashing operation.
   * @param {string} path - /api/flash/<op>.
   * @param {string} text - Payload from flash-ops.js.
   * @param {{action?: RemoteAction, onProgress?: (m: {stage?: string, pct?: number, what?: string, note?: string}) => void}} [opts]
   * @returns {Promise<Response>}
   */
  async requestOperation(path, text, opts = {}) {
    await this._ready();
    // awaiting ends at the first progress report or the response
    this.awaiting = (this.awaiting || 0) + 1;
    if (this.onAwait) this.onAwait(true, path);
    let waiting = true;
    const settle = () => {
      if (!waiting) return;
      waiting = false;
      this.awaiting = Math.max(0, (this.awaiting || 0) - 1);
      if (this.onAwait) this.onAwait(this.awaiting > 0, path);
    };
    return new Promise((resolve, reject) => {
      const id = `${++this.seq}`;
      const entry = {
        resolve: (v) => {
          settle();
          resolve(v);
        },
        reject: (e) => {
          settle();
          reject(e);
        },
        accepted: settle,
        timer: null,
        at: Date.now(),
        path,
        onProgress: opts.onProgress || null,
        touch: null,
      };
      entry.touch = () => {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          entry.reject(
            new Error(
              'remote timeout: the owner stopped answering during the operation'
            )
          );
        }, REMOTE_OPERATION_IDLE_MS);
      };
      entry.touch();
      this.pending.set(id, entry);
      const a =
        opts.action && typeof opts.action === 'object' ? opts.action : null;
      const act =
        a && a.id
          ? {
              id: String(a.id).slice(0, 64),
              label: String(a.label || '').slice(0, 80),
              jobs: [],
            }
          : undefined;
      this._send({
        t: 'req',
        id,
        path,
        init: { method: 'POST', body: String(text), action: act },
      });
    });
  },

  /**
   * Helper: pass operation progress on and keep the request alive.
   * @param {RemoteMessage} msg
   * @returns {void}
   */
  _helperProgress(msg) {
    const p = this.pending.get(msg.id);
    if (!p) return;
    if (p.touch) p.touch();
    if (p.accepted) p.accepted();
    if (p.onProgress) {
      try {
        p.onProgress({
          stage: msg.stage != null ? String(msg.stage) : undefined,
          pct: typeof msg.pct === 'number' ? msg.pct : undefined,
          what: msg.what != null ? String(msg.what) : undefined,
          note: msg.note != null ? String(msg.note) : undefined,
        });
      } catch {
        /* a listener error must not break the request */
      }
    }
  },

  /**
   * Helper: settle the request a `res` answers.
   * @param {RemoteMessage} msg
   * @returns {void}
   */
  _helperResponse(msg) {
    const p = this.pending.get(msg.id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(msg.id);
    const total = Date.now() - (p.at || Date.now());
    this._lastRes = Date.now();
    if (total > 1500) {
      const m = /\/run\/([^/?]+)/.exec(String(p.path || ''));
      this.log(
        `slow: ${m ? decodeURIComponent(m[1]) : p.path} took ${total} ms` +
          (msg.took != null
            ? ` (${msg.took} ms of it on the owner's cable)`
            : '')
      );
    }
    p.resolve(
      new Response(JSON.stringify(msg.body), {
        status: msg.status || 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  },

  /**
   * Send a message if the channel is open.
   * @param {RemoteMessage} obj
   * @returns {void}
   */
  _send(obj) {
    if (!(this.chan && this.chan.readyState === 'open')) return;
    const text = JSON.stringify(obj);
    if (text.length <= REMOTE_PART_SIZE) {
      this.chan.send(text);
      return;
    }
    // too big: send ordered parts
    const id = `${++this.partSeq}`;
    const n = Math.ceil(text.length / REMOTE_PART_SIZE);
    for (let i = 0; i < n; i++) {
      this.chan.send(
        JSON.stringify({
          t: 'part',
          id,
          i,
          n,
          s: text.slice(i * REMOTE_PART_SIZE, (i + 1) * REMOTE_PART_SIZE),
        })
      );
    }
  },

  /**
   * Collect one part; the whole message once complete, else null. Oversize messages are dropped.
   * @param {{id?: string, i?: number, n?: number, s?: string}} part
   * @returns {RemoteMessage|null}
   */
  _joinPart(part) {
    const id = String(part.id || '');
    const n = Number(part.n) || 0;
    const i = Number(part.i);
    if (!id || n < 1 || n > REMOTE_PART_MAX || !(i >= 0 && i < n)) return null;
    let buf = this.parts.get(id);
    if (!buf) {
      buf = { n, pieces: new Array(n).fill(null), size: 0 };
      this.parts.set(id, buf);
    }
    const piece = String(part.s || '');
    buf.size += piece.length;
    if (buf.n !== n || buf.size > REMOTE_PART_TOTAL_MAX) {
      this.parts.delete(id);
      return null;
    }
    buf.pieces[i] = piece;
    if (buf.pieces.some((x) => x == null)) return null;
    this.parts.delete(id);
    try {
      return JSON.parse(buf.pieces.join(''));
    } catch {
      return null;
    }
  },

  /**
   * Route an inbound channel message by role.
   * @param {MessageEvent} ev
   * @returns {void}
   */
  _onMessage(ev) {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg && msg.t === 'part') msg = this._joinPart(msg);
    if (!msg || typeof msg !== 'object') return;
    if (this.role === 'owner') {
      // Refuse every request until the owner admits the helper.
      if (msg.t === 'hello') {
        this._ownerAccept(msg);
        return;
      }
      if (!this.accepted) {
        if (msg.t === 'req')
          this._send({
            t: 'res',
            id: msg.id,
            status: 403,
            body: {
              error: 'remote: the owner has not admitted this helper yet',
            },
          });
        return;
      }
      this._ownerHandle(msg);
    } else {
      if (msg.t === 'admit') this._helperAdmitted(msg);
      else if (msg.t === 'res') this._helperResponse(msg);
      else if (msg.t === 'prog') this._helperProgress(msg);
    }
  },

  /**
   * Owner: refuse a version mismatch, else ask the owner to admit the helper.
   * @param {RemoteMessage} hello
   * @returns {Promise<void>}
   */
  async _ownerAccept(hello) {
    // refuse a version mismatch; the code stays live
    const mine = remoteVersion();
    const theirs = String((hello && hello.v) || '').slice(0, 40) || 'unknown';
    if (theirs !== mine) {
      this.log(`refused: helper runs ${theirs}, you run ${mine}`);
      this._send({
        t: 'admit',
        ok: false,
        reason: 'version',
        owner: mine,
        helper: theirs,
      });
      this._rehost().catch((e) => this.end(e.message));
      return;
    }
    this.peerInfo = {
      ua: String((hello && hello.ua) || '').slice(0, 200),
      at: Date.now(),
      ip: (hello && hello.ip) || this._peerIp || null,
    };
    let ok;
    if (typeof this.onAccept === 'function') {
      try {
        ok = await this.onAccept(this.peerInfo);
      } catch {
        ok = false;
      }
    } else {
      ok = true;
    } // no UI hook (headless): admit
    if (this.ending || this.role !== 'owner') return;
    if (!ok) {
      this.log('you declined the helper');
      this._send({ t: 'admit', ok: false });
      // keep the code alive for another try
      this._rehost().catch((e) => this.end(e.message));
      return;
    }
    this.accepted = true;
    // established: no expiry, and a reload resumes it
    if (this._expiry) {
      clearTimeout(this._expiry);
      this._expiry = null;
    }
    try {
      const s = JSON.parse(localStorage.getItem(this.SHARE_KEY) || 'null');
      if (s) {
        s.everJoined = true;
        localStorage.setItem(this.SHARE_KEY, JSON.stringify(s));
      }
    } catch {}
    this.log('you admitted the helper');
    // one driver on the cable: pause the owner's live module
    if (typeof ipoPauseForRemote === 'function') ipoPauseForRemote();
    if (this.onState) this.onState('live');
    this._send({ t: 'admit', ok: true, access: this.access });
  },

  /**
   * Helper: the owner admitted or refused.
   * @param {RemoteMessage} msg
   * @returns {void}
   */
  _helperAdmitted(msg) {
    if (msg.ok) {
      this.access = msg.access || 'rw';
      if (typeof document !== 'undefined') {
        document.getElementById('remote-overlay')?.remove();
        if (typeof showRemoteBar === 'function') showRemoteBar();
      }
      this._wake();
      if (this.onState) this.onState('live');
      this.log('the owner admitted you. Connected to the car');
    } else if (msg.reason === 'version') {
      this.end(
        `versions differ: you run ${msg.helper || remoteVersion()}, the owner runs ${msg.owner || '?'}. ` +
          'Both must be on the same BMWeb version to share a car'
      );
    } else {
      this.end('the owner declined the connection');
    }
  },

  // ---- connection lifecycle ----

  /**
   * Wire a data channel's handlers for the current role.
   * @param {RTCDataChannel} chan
   * @returns {void}
   */
  _wire(chan) {
    this.chan = chan;
    chan.onopen = () => {
      // Linked: signaling has nothing more to deliver.
      if (this.poll) {
        clearInterval(this.poll);
        this.poll = null;
      }
      if (this.role === 'owner') {
        // not live until the owner admits the helper
        this.accepted = false;
        this.log('someone is connecting. Waiting to admit them…');
        if (this.onState) this.onState('connecting');
      } else {
        this.log('connected. Waiting for the owner to admit you…');
        this._send({
          t: 'hello',
          ua: (typeof navigator !== 'undefined' && navigator.userAgent) || '',
          v: remoteVersion(),
        });
        // Don't _wake here; _helperAdmitted does.
      }
    };
    chan.onclose = () => {
      if (this.ending) return;
      // a lost helper doesn't end the share: re-offer under the same code
      if (this.role === 'owner')
        this._rehost().catch((e) => this.end(e.message));
      else this.end('the owner disconnected');
    };
    chan.onmessage = (ev) => this._onMessage(ev);
  },

  /**
   * Catch connection losses the channel's onclose misses; 'disconnected' gets a grace period.
   * @param {RTCPeerConnection} pc
   * @returns {void}
   */
  _watch(pc) {
    let grace = null;
    // route losses through onclose, which decides re-host or end
    const lost = (why) => {
      if (this.ending || pc !== this.pc) return;
      if (this.chan && this.chan.onclose) this.chan.onclose();
      else if (this.role === 'owner')
        this._rehost().catch((e) => this.end(e.message));
      else this.end(why);
    };
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc) return; // stale
      const st = pc.connectionState;
      if (st === 'connected' && grace) {
        clearTimeout(grace);
        grace = null;
      }
      if (st === 'disconnected' && !grace) {
        grace = setTimeout(() => {
          if (pc === this.pc && pc.connectionState !== 'connected') {
            lost('the connection dropped');
          }
        }, 8000);
      }
      if (st === 'failed' || st === 'closed') lost('could not reach the owner');
    };
  },

  /**
   * Drop the current session silently; end() is the loud version.
   * @returns {void}
   */
  _teardown() {
    // Consent never carries across peers or re-hosts.
    this.accepted = false;
    this.peerInfo = null;
    this.approved.clear();
    if (this.poll) {
      clearInterval(this.poll);
      this.poll = null;
    }
    this.parts.clear();
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('remote session ended'));
    }
    this.pending.clear();
    this._wake(new Error('remote session ended'));
    const chan = this.chan,
      pc = this.pc;
    this.chan = this.pc = null;
    if (chan) {
      chan.onclose = null;
      try {
        chan.close();
      } catch {}
    }
    if (pc) {
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {}
    }
  },

  /**
   * Owner: re-offer under the same code after the helper left.
   * @returns {Promise<void>}
   */
  async _rehost() {
    const code = this.code;
    this._teardown();
    this.role = 'owner';
    this.code = code;
    this.log('helper disconnected. The same code reconnects');
    if (this.onState) this.onState('connecting');
    await this._offer();
  },

  /**
   * Owner: post an offer and poll for the helper's answer.
   * @returns {Promise<void>}
   */
  async _offer() {
    this.pc = new RTCPeerConnection(this.ICE());
    this._watch(this.pc);
    this._wire(this.pc.createDataChannel('diag', { ordered: true }));
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    await this._gathered(this.pc);
    // one write with every candidate
    await this.sig('offer', { offer: this.pc.localDescription });
    let answered = false;
    const pc = this.pc;
    this.poll = setInterval(async () => {
      if (pc !== this.pc) return;
      const r = await this.sig('poll', { want: 'answer' }).catch(() => null);
      if (pc !== this.pc) return; // ended while the poll was out
      if (r && r.answer && !answered) {
        answered = true;
        await pc.setRemoteDescription(r.answer);
        this.log('helper joined. Negotiating');
        // older clients trickle
        await this._drainIce('helperIce');
      }
    }, 1500);
  },

  /**
   * Resolve once ICE gathering completes (capped), so one description carries
   * every candidate. Don't trickle: the signaling store is eventually consistent.
   * @param {RTCPeerConnection} pc
   * @param {number} [ms=3000]
   * @returns {Promise<void>}
   */
  _gathered(pc, ms = 3000) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(done, ms);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') done();
      };
    });
  },

  /**
   * Apply trickled ICE candidates an older client posted.
   * @param {string} fromKey - helperIce or ownerIce.
   * @returns {Promise<any>} Poll response, or null.
   */
  async _drainIce(fromKey) {
    const r = await this.sig('poll', { want: fromKey }).catch(() => null);
    if (r && r.ice) {
      for (const c of r.ice) {
        try {
          await this.pc.addIceCandidate(c);
        } catch {
          /* stale */
        }
      }
    }
    return r;
  },

  /**
   * Owner: start a session under a fresh code.
   * @param {Object} [opts]
   * @param {'rw'|'ro'} [opts.access='rw']
   * @param {boolean} [opts.confirmActions=true] - Ask before each write.
   * @returns {Promise<string>} The session code.
   */
  async host(opts = {}) {
    return this._share(this.newCode(), {
      access: opts.access === 'ro' ? 'ro' : 'rw',
      confirmActions: opts.confirmActions !== false,
      startedAt: Date.now(),
    });
  },

  /**
   * Owner: re-host a saved share under the same code and policy.
   * @param {{code: string, access?: string, confirmActions?: boolean, startedAt?: number}} saved
   * @returns {Promise<string>} The session code.
   * @throws {Error} When there is no session to resume.
   */
  async resume(saved) {
    if (!saved || !saved.code) throw new Error('no session to resume');
    return this._share(saved.code, {
      access: saved.access === 'ro' ? 'ro' : 'rw',
      confirmActions: saved.confirmActions !== false,
      startedAt: saved.startedAt || Date.now(),
    });
  },

  /**
   * Set and persist the owner policy, arm the expiry, then offer.
   * @param {string} code
   * @param {{access: 'rw'|'ro', confirmActions: boolean, startedAt: number}} policy
   * @returns {Promise<string>} The session code.
   * @throws {Error} When no signaling endpoint is configured.
   */
  async _share(code, policy) {
    if (!this.base())
      throw new Error('no signaling endpoint — set one in Settings');
    this._teardown();
    if (
      this.role === 'helper' &&
      typeof uninstallRemoteHelperShim === 'function'
    )
      uninstallRemoteHelperShim();
    this.role = 'owner';
    this.access = policy.access;
    this.confirmActions = policy.confirmActions;
    this.startedAt = policy.startedAt;
    this.accepted = false;
    this.code = code;
    this._persist();
    this._armExpiry();
    if (this.onState) this.onState('connecting');
    await this._offer();
    return this.code;
  },

  // ---- share persistence ----
  // A share nobody was admitted to ends after EXPIRE_MS.
  SHARE_KEY: 'bmweb.remote.share',
  EXPIRE_MS: 5 * 60 * 1000,

  /**
   * Save the owner's share so a reload can re-host it.
   * @returns {void}
   */
  _persist() {
    try {
      localStorage.setItem(
        this.SHARE_KEY,
        JSON.stringify({
          code: this.code,
          access: this.access,
          confirmActions: this.confirmActions,
          startedAt: this.startedAt,
        })
      );
    } catch {}
  },
  /**
   * Forget the persisted share.
   * @returns {void}
   */
  _clearPersist() {
    try {
      localStorage.removeItem(this.SHARE_KEY);
    } catch {}
  },
  /**
   * The resumable saved share, or null; clears an expired one.
   * @returns {{code: string, access?: string, confirmActions?: boolean, startedAt?: number, everJoined?: boolean}|null}
   */
  savedShare() {
    try {
      const s = JSON.parse(localStorage.getItem(this.SHARE_KEY) || 'null');
      if (!s || !s.code) return null;
      if (!s.everJoined && Date.now() - (s.startedAt || 0) > this.EXPIRE_MS) {
        this._clearPersist();
        return null;
      }
      return s;
    } catch {
      return null;
    }
  },
  /**
   * Arm the expiry timer; admitting a helper cancels it.
   * @returns {void}
   */
  _armExpiry() {
    if (this._expiry) clearTimeout(this._expiry);
    const left = this.EXPIRE_MS - (Date.now() - (this.startedAt || Date.now()));
    this._expiry = setTimeout(
      () => {
        if (this.role === 'owner' && !this.accepted) {
          this.end('no one connected within 5 minutes');
        }
      },
      Math.max(1000, left)
    );
  },

  /**
   * Helper: join by code, answer the offer and install the car-fetch shim.
   * @param {string} code
   * @returns {Promise<boolean>} true once the answer is posted.
   * @throws {Error} On a missing/expired session or a taken slot.
   */
  async join(code) {
    if (!this.base())
      throw new Error('no signaling endpoint. Set one in Settings');
    this._teardown();
    this.role = 'helper';
    this.code = String(code || '')
      .trim()
      .toUpperCase();
    try {
      this.pc = new RTCPeerConnection(this.ICE());
      this._watch(this.pc);
      this.pc.ondatachannel = (e) => this._wire(e.channel);
      const r = await this.sig('poll', { want: 'offer' });
      if (!r || !r.offer) throw new Error('no such session, or it expired');
      await this.pc.setRemoteDescription(r.offer);
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      await this._gathered(this.pc);
      await this.sig('answer', { answer: this.pc.localDescription }).catch(
        (e) => {
          throw new Error(
            /taken/.test(e.message)
              ? 'that session already has a helper. Ask the owner to end it and share again'
              : e.message
          );
        }
      );
    } catch (e) {
      // never leave a half-joined helper
      this._teardown();
      this.role = this.code = null;
      throw e;
    }
    if (this.onState) this.onState('connecting');
    if (typeof installRemoteHelperShim === 'function')
      installRemoteHelperShim();
    this.poll = setInterval(() => this._drainIce('ownerIce'), 1500);
    return true;
  },

  /**
   * End the session: forget the share, tear down, remove shim and overlays, notify.
   * @param {string} [why] - Logged for the user.
   * @returns {void}
   */
  end(why) {
    if (this.ending) return;
    this.ending = true;
    if (this._expiry) {
      clearTimeout(this._expiry);
      this._expiry = null;
    }
    this._clearPersist();
    this._teardown();
    const wasHelper = this.role === 'helper';
    this.role = this.code = null;
    this.startedAt = null;
    this.ending = false;
    if (wasHelper && typeof uninstallRemoteHelperShim === 'function')
      uninstallRemoteHelperShim();
    if (this.onState) this.onState('closed');
    if (typeof document !== 'undefined') {
      document.body.classList.remove('remote-helper');
      document.getElementById('remote-overlay')?.remove();
    }
    if (why && this.onLog) this.onLog(`session ended: ${why}`);
  },
};

if (typeof window !== 'undefined') {
  window.Remote = Remote;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Remote, REMOTE_CAR_ROUTE };
}
