/* exported showRemoteBar */

// Remote diagnostics UI and the helper's fetch shim. The engine is remote.js
// (global `Remote`, loaded first), which calls these by name.

// ---- helper fetch shim ----

/** @type {typeof fetch|null} */
let _remoteBaseFetch = null;

/**
 * Send the helper's car routes to the owner; everything else stays local. Idempotent.
 * @returns {void}
 */
function installRemoteHelperShim() {
  if (_remoteBaseFetch) return;
  _remoteBaseFetch = window.fetch;
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const rel = url.replace(/^https?:\/\/[^/]+/, '');
    // never fall through to the local shim for a car route
    if (Remote.role === 'helper' && REMOTE_CAR_ROUTE.test(rel)) {
      return Remote.request(rel, init);
    }
    return _remoteBaseFetch(input, init);
  };
  if (typeof document !== 'undefined') {
    document.body.classList.add('remote-helper');
  }
}
/**
 * Restore the real window.fetch.
 * @returns {void}
 */
function uninstallRemoteHelperShim() {
  if (!_remoteBaseFetch) return;
  window.fetch = _remoteBaseFetch;
  _remoteBaseFetch = null;
}

if (typeof window !== 'undefined') {
  window.installRemoteHelperShim = installRemoteHelperShim;
  window.uninstallRemoteHelperShim = uninstallRemoteHelperShim;
}

// ---- UI ----

/**
 * Open the Remote session dialog: share this car or join one by code.
 * @returns {void}
 */
function showRemoteDialog() {
  if (typeof openModal !== 'function') return;
  const configured = !!Remote.base();
  const { overlay, close } = openModal(`
    <div class="modal" role="dialog" aria-modal="true" style="max-width:540px">
      <div class="modal-title">Remote session</div>
      <div class="modal-body" id="remote-body">
        ${
          configured
            ? `
        <p style="margin:0 0 14px;color:var(--ink-dim);font-size:13px">
          Share your car with someone, or connect to a shared car. The car
          stays on this machine. Only jobs cross the connection, and it
          is direct browser-to-browser once linked.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap" id="rm-choose">
          <button class="btn primary" id="rm-host">Share my car</button>
          <button class="btn" id="rm-join">Connect to a car</button>
        </div>

        <div id="rm-share-opts" style="display:none;margin-top:6px">
          <div style="font-weight:600;margin-bottom:4px">Share my car</div>
          <p style="margin:0 0 12px;color:var(--ink-dim);font-size:13px">
            What should the helper be able to do? These are enforced on this
            machine, the one at the car, not the helper's.</p>

          <div style="font-size:12px;color:var(--ink-dim);margin-bottom:5px">
            Access</div>
          <label class="rm-opt">
            <input type="radio" name="rm-access" value="rw" checked>
            <span><strong>Read + write.</strong> Read faults and live
              values, clear codes, run activations, code modules.</span></label>
          <label class="rm-opt">
            <input type="radio" name="rm-access" value="ro">
            <span><strong>Read only.</strong> Read faults and live
              values only. Writes and activations are refused.</span></label>

          <label class="rm-opt" style="margin-top:10px">
            <input type="checkbox" id="rm-confirm" checked>
            <span><strong>Confirm the helper's actions.</strong> You
              approve each write or activation before it reaches the car.
              Reads never prompt. <span style="color:var(--ink-dim)">Recommended.</span></span></label>

          <div style="display:flex;gap:10px;margin-top:14px">
            <button class="btn primary" id="rm-share-go">Get a code</button>
            <button class="btn" id="rm-share-back">Back</button>
          </div>
        </div>

        <div id="rm-join-row" style="display:none;margin-top:14px">
          <input id="rm-code" placeholder="SESSION CODE" maxlength="12"
            style="text-transform:uppercase;letter-spacing:.15em;
                   font-family:var(--mono);width:100%;padding:9px;
                   background:transparent;color:inherit;
                   border:1px solid var(--line)">
          <button class="btn primary" id="rm-join-go"
            style="margin-top:8px">Connect</button>
        </div>`
            : `
        <p style="color:var(--ink-dim);font-size:13px">Remote sessions need a
          signaling endpoint. Set <code>betaEndpoint</code> in Settings (the
          same worker the beta reports use), then reopen this.</p>`
        }
      </div>
      <div class="modal-actions">
        <button class="btn modal-cancel">Close<span class="modal-key">Esc</span></button>
      </div>
    </div>`);
  overlay.querySelector('.modal-cancel').onclick = () => close();
  if (!configured) return;

  const choose = overlay.querySelector('#rm-choose');
  const shareOpts = overlay.querySelector('#rm-share-opts');
  const joinRow = overlay.querySelector('#rm-join-row');

  overlay.querySelector('#rm-join').onclick = () => {
    shareOpts.style.display = 'none';
    joinRow.style.display = 'block';
    overlay.querySelector('#rm-code').focus();
  };
  // Share: set the limits first, then get a code.
  overlay.querySelector('#rm-host').onclick = () => {
    joinRow.style.display = 'none';
    choose.style.display = 'none';
    shareOpts.style.display = 'block';
  };
  overlay.querySelector('#rm-share-back').onclick = () => {
    shareOpts.style.display = 'none';
    choose.style.display = 'flex';
  };
  overlay.querySelector('#rm-share-go').onclick = async () => {
    const access =
      overlay.querySelector('input[name="rm-access"]:checked')?.value === 'ro'
        ? 'ro'
        : 'rw';
    const confirmActions =
      overlay.querySelector('#rm-confirm')?.checked !== false;
    try {
      const code = await Remote.host({ access, confirmActions });
      close();
      showOwnerConsole(code, { access, confirmActions });
    } catch (e) {
      overlay.querySelector('#remote-body').innerHTML =
        `<div class="modal-body">Could not start: ${esc(e.message)}</div>`;
    }
  };
  const go = async () => {
    const code = overlay.querySelector('#rm-code').value.trim();
    if (!code) return;
    const btn = overlay.querySelector('#rm-join-go');
    btn.disabled = true;
    btn.textContent = 'Connecting…';
    try {
      await Remote.join(code);
      close();
      // connected but not yet admitted
      showHelperWaiting();
      if (typeof sbLeft !== 'undefined') {
        sbLeft.textContent = 'waiting for the owner to let you in…';
      }
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Connect';
      overlay.querySelector('#rm-code').style.borderColor = '#d66';
      if (typeof sbLeft !== 'undefined') sbLeft.textContent = e.message;
    }
  };
  overlay.querySelector('#rm-join-go').onclick = go;
  overlay.querySelector('#rm-code').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') go();
  });
}

// ---- full-screen overlays ----
/**
 * A blocking full-screen overlay (waiting, admitting, approving).
 * @param {Object} opts
 * @param {'wait'|'admit'|'approve'} [opts.kind]
 * @param {string} opts.title
 * @param {string} [opts.body] - Trusted HTML.
 * @param {Array<{label: string, cls?: string, fn?: () => void, keepOpen?: boolean}>} [opts.actions]
 * @returns {{el: HTMLElement, close: () => void}}
 */
function remoteOverlay({ kind, title, body, actions }) {
  document.getElementById('remote-overlay')?.remove();
  const el = document.createElement('div');
  el.id = 'remote-overlay';
  el.className = 'remote-overlay' + (kind ? ' ro-' + kind : '');
  el.innerHTML = `
    <div class="ro-card">
      ${kind === 'wait' ? '<div class="ro-spinner" aria-hidden="true"></div>' : ''}
      <div class="ro-title">${esc(title)}</div>
      <div class="ro-body">${body || ''}</div>
      <div class="ro-actions">${(actions || [])
        .map(
          (a, i) => `<button class="btn ${a.cls || ''}"
          data-i="${i}">${esc(a.label)}</button>`
        )
        .join('')}</div>
    </div>`;
  document.body.appendChild(el);
  const close = () => el.remove();
  (actions || []).forEach((a, i) => {
    const b = el.querySelector(`[data-i="${i}"]`);
    if (b)
      b.onclick = () => {
        if (a.keepOpen) a.fn();
        else {
          close();
          a.fn && a.fn();
        }
      };
  });
  return { el, close };
}

/**
 * Helper: the "waiting to be admitted" screen.
 * @returns {() => void} A closer.
 */
function showHelperWaiting() {
  const { close } = remoteOverlay({
    kind: 'wait',
    title: 'Waiting for the owner to let you in',
    body: `<p>You're connected to the shared car. The owner has to admit you
      before you can run anything.</p>`,
    actions: [
      {
        label: 'Cancel',
        cls: 'danger',
        fn: () => Remote.end('you cancelled the request'),
      },
    ],
  });
  return close;
}

/**
 * Owner: the session console (code, log of helper jobs, end button) and the
 * admit/approve hooks. Collapses to a pill.
 * @param {string} code
 * @param {{access?: 'rw'|'ro', confirmActions?: boolean}} [opts] - Display only.
 * @returns {void}
 */
function showOwnerConsole(code, opts = {}) {
  document.getElementById('owner-console')?.remove();
  const el = document.createElement('div');
  el.id = 'owner-console';
  el.className = 'owner-console';
  el.innerHTML = `
    <div class="oc-head">
      <div>
        <div class="oc-title">Sharing your car</div>
        <div class="oc-sub">Give this code to the person connecting.</div>
      </div>
      <div class="oc-btns">
        <button class="btn" id="oc-min" title="Collapse to a pill">&#8211;</button>
        <button class="btn danger" id="oc-end">End session</button>
      </div>
    </div>
    <div class="oc-code" id="oc-code">${esc(code)}</div>
    <div class="oc-state" id="oc-state">waiting for someone to connect…</div>
    <div class="oc-log mono" id="oc-log"></div>
    <div class="oc-pill" id="oc-pill" title="Expand">
      <span class="rb-dot"></span><span class="mono">${esc(code)}</span>
      <span class="oc-pill-state" id="oc-pill-state">waiting</span>
    </div>`;
  document.body.appendChild(el);

  // Admit prompt; nothing runs until the owner decides.
  Remote.onAccept = (info) =>
    new Promise((resolve) => {
      const when = new Date(info.at || Date.now()).toLocaleTimeString();
      const ua =
        (info.ua || '').replace(/\s+/g, ' ').slice(0, 120) || 'unknown device';
      const ip = info.ip ? ` &middot; ${esc(info.ip)}` : '';
      remoteOverlay({
        kind: 'admit',
        title: 'Someone wants to connect to your car',
        body: `<div class="ro-detail mono">${esc(ua)}<br>connected ${esc(when)}${ip}</div>
        <p>They can read and (if you allow it) command your car. Only admit
        someone you are expecting.</p>`,
        actions: [
          { label: 'Admit', cls: 'primary', fn: () => resolve(true) },
          { label: 'Reject', cls: 'danger', fn: () => resolve(false) },
        ],
      });
    });

  // Progress card for a flash operation the helper runs on this car.
  let opCard = null;
  Remote.onOperation = (ev) => {
    const warning = ev.write
      ? `<p class="ro-warning">Do not switch the ignition off, unplug the cable or close this page until it finishes. While a program is being written the module has no valid one, and a write that is interrupted can leave it needing a bench recovery.</p>`
      : `<p class="ro-warning">Keep the ignition on and the cable in until it finishes.</p>`;
    if (ev.phase === 'start') {
      opCard = remoteOverlay({
        kind: 'run',
        title: `${ev.label} is running on your car`,
        body: `<div class="ro-detail mono">${esc(ev.what || '')}</div>
          <div class="ro-progress"><div class="ro-bar" style="width:0%"></div></div>
          <div class="ro-detail ro-stage">Starting…</div>${warning}`,
        actions: [],
      });
      return;
    }
    if (!opCard) return;
    const stage = opCard.el.querySelector('.ro-stage');
    const bar = opCard.el.querySelector('.ro-bar');
    if (ev.phase === 'stage' && stage) {
      stage.textContent = ev.stage || '';
      if (bar) bar.style.width = '0%';
    } else if (ev.phase === 'progress') {
      if (bar) bar.style.width = `${Math.max(0, Math.min(100, ev.pct || 0))}%`;
      if (stage)
        stage.textContent = `${ev.stage ? `${ev.stage} ` : ''}${ev.pct}%`;
    } else if (ev.phase === 'done') {
      const secs = Math.round((ev.took || 0) / 1000);
      opCard = remoteOverlay({
        kind: ev.ok ? 'run' : 'approve',
        title: ev.ok ? `${ev.label} finished` : `${ev.label} failed`,
        body: `<div class="ro-detail mono">${esc(ev.what || '')}</div>
          <div class="ro-detail">${esc(ev.status || '')}${secs ? ` · ${secs} s` : ''}</div>
          ${ev.ok ? '' : ev.write ? '<p class="ro-warning">Leave the ignition on and tell the helper: the module may be holding an incomplete program, and the helper can write it again.</p>' : ''}`,
        actions: [
          { label: 'Close', cls: 'primary', fn: () => (opCard = null) },
        ],
      });
    }
  };

  // Approve one write or activation (only when confirm is on).
  Remote.onGate = (j) =>
    new Promise((resolve) => {
      const act = j.action || null;
      const jobs = act && act.jobs && act.jobs.length ? act.jobs : [];
      remoteOverlay({
        kind: 'approve',
        title:
          act && act.label
            ? `Helper wants to press "${act.label}"`
            : 'Helper wants to run an action on your car',
        body: `<div class="ro-detail mono">${esc(j.sgbd || '')} &middot; ${esc(j.job || '')}${
          j.arg ? ` (${esc(String(j.arg).slice(0, 60))})` : ''
        }</div>${
          jobs.length
            ? `<div class="ro-detail">This key can send: <span class="mono">${esc(jobs.join(' · '))}</span></div>`
            : ''
        }
        <p>This writes to or activates hardware on the car. Allowing it covers
        everything this one key press sends; the next key asks again.</p>`,
        actions: [
          { label: 'Allow', cls: 'primary', fn: () => resolve(true) },
          { label: 'Deny', cls: 'danger', fn: () => resolve(false) },
        ],
      });
    });
  // Collapse to a pill so it doesn't cover the F-keys.
  const setMin = (min) => {
    el.classList.toggle('oc-min', min);
    try {
      localStorage.setItem('bmweb.oc.min', min ? '1' : '0');
    } catch {}
  };
  el.querySelector('#oc-min').onclick = () => setMin(true);
  el.querySelector('#oc-pill').onclick = () => setMin(false);
  try {
    if (localStorage.getItem('bmweb.oc.min') === '1') setMin(true);
  } catch {}
  const logEl = el.querySelector('#oc-log');
  Remote.onLog = (text) => {
    const d = document.createElement('div');
    d.textContent = text;
    logEl.appendChild(d);
    logEl.scrollTop = logEl.scrollHeight;
  };
  Remote.onState = (s) => {
    const st = el.querySelector('#oc-state');
    if (!st) return;
    st.textContent =
      s === 'live'
        ? '● live: helper is connected'
        : s === 'connecting'
          ? 'waiting for the helper. The code above connects'
          : 'session ended';
    st.className = 'oc-state' + (s === 'live' ? ' oc-live' : '');
    const ps = el.querySelector('#oc-pill-state');
    if (ps) {
      ps.textContent =
        s === 'live' ? 'live' : s === 'connecting' ? 'waiting' : 'ended';
      ps.className = 'oc-pill-state' + (s === 'live' ? ' oc-live' : '');
    }
    if (s === 'closed') setTimeout(() => el.remove(), 1500);
  };
  el.querySelector('#oc-code').onclick = () => {
    navigator.clipboard?.writeText(code).catch(() => {});
    el.querySelector('#oc-code').classList.add('oc-copied');
  };
  el.querySelector('#oc-end').onclick = () => {
    Remote.end('you ended it');
  };
}

/**
 * Helper: the red border and REMOTE badge, the await-approval card and disconnect.
 * @returns {void}
 */
function showRemoteBar() {
  document.body.classList.add('remote-helper');
  if (document.getElementById('remote-badge')) return;
  const b = document.createElement('div');
  b.id = 'remote-badge';
  b.className = 'remote-badge';
  b.innerHTML = `<span class="rb-dot"></span>REMOTE
    <button class="rb-end" id="rb-end">disconnect</button>`;
  document.body.appendChild(b);
  // Shown while a write waits for the owner's answer, which closes it.
  let awaitCard = null;
  Remote.onAwait = (waiting, path) => {
    if (waiting) {
      if (awaitCard) return;
      const op = /\/api\/flash\/([a-z0-9-]+)/.exec(String(path || ''));
      const m = /\/(run|clear|write|flash)\/([^/?]+)/.exec(String(path || ''));
      const what = op
        ? typeof flashOps !== 'undefined'
          ? flashOps.label(op[1])
          : op[1]
        : m
          ? decodeURIComponent(m[2])
          : 'this action';
      awaitCard = remoteOverlay({
        kind: 'wait',
        title: 'Waiting for the host to accept your request',
        body: `<div class="ro-detail mono">${esc(what)}</div>
          <p>This writes to or activates hardware on their car, so the owner
          has to allow it on their screen. Their answer closes this.</p>`,
        actions: [],
      });
      if (typeof sbLeft !== 'undefined')
        sbLeft.textContent = 'waiting for the host to accept your request…';
    } else if (awaitCard) {
      awaitCard.close();
      awaitCard = null;
    }
  };
  b.querySelector('#rb-end').onclick = () => {
    Remote.end('you disconnected');
  };
  Remote.onState = (s) => {
    if (s === 'live' && typeof sbLeft !== 'undefined') {
      sbLeft.textContent = 'connected: driving the shared car';
    }
    if (s === 'closed') {
      document.getElementById('remote-badge')?.remove();
      document.body.classList.remove('remote-helper');
      if (typeof sbLeft !== 'undefined')
        sbLeft.textContent = 'remote session ended';
    }
  };
}

/**
 * Resume the owner's share after a reload, under the same code.
 * @returns {Promise<boolean>} Whether a share was resumed.
 */
async function resumeRemoteShare() {
  const saved = Remote.savedShare && Remote.savedShare();
  if (!saved || !Remote.base()) return false;
  try {
    const code = await Remote.resume(saved);
    if (typeof showOwnerConsole === 'function') {
      showOwnerConsole(code, {
        access: saved.access,
        confirmActions: saved.confirmActions,
      });
      if (Remote.onLog) Remote.onLog('reconnected — the same code still works');
    }
    return true;
  } catch (e) {
    // drop the stored share quietly
    Remote._clearPersist && Remote._clearPersist();
    return false;
  }
}

if (typeof window !== 'undefined') {
  window.showRemoteDialog = showRemoteDialog;
  window.resumeRemoteShare = resumeRemoteShare;
}
