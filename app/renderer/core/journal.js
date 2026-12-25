// Beta feedback: a session journal and one-keypress bug reports.
//
// - Reports POST to the Settings 'betaEndpoint' and can always be downloaded.
// - VIN serials are masked in every text field; raw wire bytes are not.

/**
 * Wire codes for a module that is not fitted; never auto-reported.
 * @see maybeAutoReport
 */
const BETA_EXPECTED_WIRE = /^IFH-(0009|0018)$/;

/** The default report endpoint. */
const BETA_ENDPOINT_DEFAULT =
  'https://bmweb-beta.danner-baumgartner.workers.dev/report';

/**
 * A route's `~<code>` segment (base64url of a VIN) with the serial masked.
 * @param {string} seg - The segment, tilde included.
 * @param {string} code
 * @returns {string} The segment as it was when it carries no VIN.
 */
function scrubVinCode(seg, code) {
  let vin;
  try {
    const b64 = code.replace(/-/g, '+').replace(/_/g, '/');
    vin =
      typeof atob === 'function'
        ? atob(b64)
        : Buffer.from(b64, 'base64').toString('latin1');
  } catch (e) {
    return seg;
  }
  if (!/^[A-Za-z0-9]{7,17}$/.test(vin)) return seg;
  return `~${vin.slice(0, -7)}XXXXXXX`;
}

/**
 * Mask the serial part of any VIN in a string, also one a route carries encoded.
 * @param {string|null|undefined} text
 * @returns {string}
 */
function scrubVin(text) {
  return String(text == null ? '' : text)
    .replace(/~([A-Za-z0-9_-]{10,23})(?![A-Za-z0-9_-])/g, scrubVinCode)
    .replace(
      /(^|[^A-Z0-9])([A-HJ-NPR-Z0-9]{10})[A-HJ-NPR-Z0-9]{7}(?![A-Z0-9])/gi,
      (m, pre, head) => `${pre}${head}XXXXXXX`
    );
}

/**
 * One journal event.
 * @typedef {Object} JournalEntry
 * @property {number} t - ms since epoch
 * @property {string} k - 'nav', 'job', 'crash', 'wire', 'report' or 'auto'
 * @property {string} s
 */

/**
 * A beta report payload.
 * @typedef {Object} BetaReport
 * @property {number} v - schema version
 * @property {string} app - app version
 * @property {string} ts - ISO timestamp
 * @property {string} tester - anonymous tester id
 * @property {string} desc
 * @property {JournalEntry[]} journal
 * @property {object[]} wire - recent telegrams
 * @property {number} crashes
 */

/** The session journal and bug-report plumbing. */
const Journal = {
  /** @type {JournalEntry[]} */
  rows: [],
  limit: 500,
  crashes: 0,

  /**
   * Append an event and keep the ring bounded.
   * @param {string} kind
   * @param {string} text
   * @returns {void}
   */
  log(kind, text) {
    this.rows.push({ t: Date.now(), k: kind, s: scrubVin(text) });
    if (this.rows.length > this.limit) this.rows.shift();
  },

  /**
   * A stable anonymous tester id.
   * @returns {string}
   */
  testerId() {
    try {
      // also read the old key
      let id =
        localStorage.getItem('bmweb.beta.id') ||
        localStorage.getItem('bmacw.beta.id');
      if (!id) {
        id = Array.from(crypto.getRandomValues(new Uint8Array(4)))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      }
      localStorage.setItem('bmweb.beta.id', id);
      return id;
    } catch (e) {
      return 'anon';
    }
  },

  /**
   * Assemble the report payload.
   * @param {string} [desc] - tester's description
   * @returns {BetaReport}
   */
  buildReport(desc) {
    const bus = typeof busTrace !== 'undefined' ? busTrace : null;
    const cable =
      typeof document !== 'undefined'
        ? document.getElementById('link-text')
        : null;
    return {
      v: 1,
      app: (typeof BMWEB_VERSION !== 'undefined' && BMWEB_VERSION) || 'dev',
      ts: new Date().toISOString(),
      tester: this.testerId(),
      desc: scrubVin(desc || ''),
      route: scrubVin((typeof location !== 'undefined' && location.hash) || ''),
      ua: (typeof navigator !== 'undefined' && navigator.userAgent) || '',
      platform: (typeof navigator !== 'undefined' && navigator.platform) || '',
      screen:
        typeof window !== 'undefined' && window.innerWidth
          ? { w: window.innerWidth, h: window.innerHeight }
          : null,
      settings: {
        theme:
          typeof Settings !== 'undefined'
            ? Settings.get('theme', DEFAULT_THEME)
            : null,
        inpa: typeof inpaMode === 'function' ? inpaMode() : null,
      },
      cable: cable ? cable.textContent : null,
      crashes: this.crashes,
      journal: this.rows.slice(),
      // recent telegrams, plus the verbose capture when busTrace is on
      wire: bus ? bus.recent.slice() : [],
      wireVerbose: bus && bus.on ? bus.rows.slice(-200) : undefined,
    };
  },

  /**
   * Save a report as a local .json download.
   * @param {BetaReport} report
   * @returns {void}
   */
  download(report) {
    const blob = new Blob([JSON.stringify(report, null, 1)], {
      type: 'application/json',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bmweb-report-${report.ts.replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 2000);
  },

  /**
   * The report endpoint, or '' in offline builds.
   * @returns {string}
   */
  endpoint() {
    if (typeof window !== 'undefined' && window.BMWEB_OFFLINE) return '';
    return typeof Settings !== 'undefined'
      ? Settings.get('betaEndpoint', BETA_ENDPOINT_DEFAULT)
      : BETA_ENDPOINT_DEFAULT;
  },

  /** Auto-report state: codes seen, count sent, cap. */
  _auto: { seen: new Set(), sent: 0, max: 5 },
  /**
   * Send one silent report per distinct IFH error code, capped per session.
   * @param {string} msg - error message with an IFH code
   * @param {string} [ctx] - the job that failed
   * @returns {Promise<boolean>} whether a report was sent
   */
  async maybeAutoReport(msg, ctx) {
    const m = /IFH-\d{4}/.exec(String(msg || ''));
    if (!m) return false;
    if (BETA_EXPECTED_WIRE.test(m[0])) return false;
    if (
      typeof Settings !== 'undefined' &&
      Settings.get('betaReports', true) === false
    )
      return false;
    if (!this.endpoint()) return false;
    const code = m[0];
    if (this._auto.seen.has(code) || this._auto.sent >= this._auto.max) {
      return false;
    }
    this._auto.seen.add(code);
    this._auto.sent += 1;
    const report = this.buildReport(
      `[auto] ${code}${ctx ? ` · ${ctx}` : ''} · ${msg}`
    );
    report.auto = 'ifh';
    const r = await this.send(report);
    this.log(
      'auto',
      `${code} auto-report ` + `${r.sent ? 'sent' : `failed (${r.why})`}`
    );
    return r.sent;
  },

  /**
   * POST a report, with an 8 s timeout.
   * @param {BetaReport} report
   * @returns {Promise<{sent: boolean, why?: string}>}
   */
  async send(report) {
    const url = this.endpoint();
    if (!url) return { sent: false, why: 'no endpoint configured' };
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(report),
        signal: ctl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return { sent: false, why: `HTTP ${res.status}` };
      return { sent: true };
    } catch (e) {
      return {
        sent: false,
        why: e.name === 'AbortError' ? 'timeout' : e.message || 'network error',
      };
    }
  },
};

// ---- hooks ----

/**
 * Hook the journal into navigation, jobs, wire errors and crashes, and add the
 * Report button.
 * @returns {void}
 */
function _journalInstall() {
  window.addEventListener('hashchange', () =>
    Journal.log('nav', location.hash)
  );
  Journal.log('nav', `start ${location.hash || '(root)'}`);

  window.addEventListener('error', (e) => {
    Journal.crashes += 1;
    Journal.log(
      'crash',
      `${e.message || 'script error'} ` +
        `(${(e.filename || '').split('/').pop()}:${e.lineno || '?'})`
    );
    _journalBadge();
  });
  window.addEventListener('unhandledrejection', (e) => {
    Journal.crashes += 1;
    Journal.log(
      'crash',
      `unhandled: ` +
        `${(e.reason && e.reason.message) || e.reason || 'rejected'}`
    );
    _journalBadge();
  });

  // wrap api() to log every job's verdict
  if (typeof api === 'function') {
    const inner = window.api;
    window.api = async function journaledApi(path, opts) {
      const run = /\/api\/ecu\/([^/]+)\/run\/([^/?]+)/.exec(path);
      const t0 = Date.now();
      try {
        const d = await inner(path, opts);
        if (run) {
          let status = '';
          try {
            for (const set of d.sets || []) {
              if (set && set.JOB_STATUS != null) {
                status = String(set.JOB_STATUS);
                break;
              }
            }
          } catch (e) {
            /* verdict only */
          }
          Journal.log(
            'job',
            `${run[1]} ${decodeURIComponent(run[2])}` +
              ` · ${status || 'ok'} · ${Date.now() - t0}ms`
          );
        }
        return d;
      } catch (e) {
        if (run) {
          Journal.log(
            'job',
            `${run[1]} ${decodeURIComponent(run[2])}` +
              ` · FAILED ${e.message} · ${Date.now() - t0}ms`
          );
          // skip presence probes: silence there means not fitted
          if (
            !/^(INITIALISIERUNG|IDENTIFIKATION|IDENT)$/i.test(
              decodeURIComponent(run[2])
            )
          ) {
            Journal.maybeAutoReport(
              e.message,
              `${run[1]} ${decodeURIComponent(run[2])}`
            );
          }
        }
        throw e;
      }
    };
  }

  // log wire errors from any path
  if (
    typeof busTrace !== 'undefined' &&
    busTrace &&
    typeof busTrace.add === 'function' &&
    !busTrace._journalTapped
  ) {
    busTrace._journalTapped = true;
    const innerAdd = busTrace.add.bind(busTrace);
    busTrace.add = function journaledAdd(tag, bytes, note) {
      // log only: probe silence is a valid answer
      if (tag === 'err' && note) Journal.log('wire', String(note));
      return innerAdd(tag, bytes, note);
    };
  }

  _journalButton();
}

/**
 * Add the Report button to the top bar unless reports are off.
 * @returns {void}
 */
function _journalButton() {
  if (typeof window !== 'undefined' && window.BMWEB_OFFLINE) return;
  if (
    typeof Settings !== 'undefined' &&
    Settings.get('betaReports', true) === false
  )
    return;
  const anchor = document.getElementById('settings-btn');
  if (!anchor || document.getElementById('beta-btn')) return;
  const b = document.createElement('button');
  b.className = 'icon-btn';
  b.id = 'beta-btn';
  b.innerHTML =
    '<span class="btn-text">Report</span>' +
    '<span class="btn-icon" aria-hidden="true">◉</span>';
  b.onclick = () => showBetaReport();
  anchor.parentNode.insertBefore(b, anchor);
}

/**
 * Flag the Report button after a crash.
 * @returns {void}
 */
function _journalBadge() {
  const b = document.getElementById('beta-btn');
  if (b && !b.classList.contains('beta-attn')) b.classList.add('beta-attn');
}

// ---- report dialog ----

/**
 * Open the report dialog.
 * @returns {void}
 */
function showBetaReport() {
  const hasEndpoint = !!Journal.endpoint();
  const n = Journal.rows.length;
  const w = typeof busTrace !== 'undefined' ? busTrace.recent.length : 0;
  const { overlay, close } = openModal(`
    <div class="modal" role="dialog" aria-modal="true" style="max-width:560px">
      <div class="modal-title">Beta report</div>
      <div class="modal-body">
        <div style="margin-bottom:10px">What happened, and on which car?</div>
        <textarea id="beta-desc" rows="4"
          style="width:100%;resize:vertical;background:transparent;
                 color:inherit;border:1px solid var(--line);padding:8px;
                 font:inherit"
          placeholder="e.g. E46 · pressed F2 on the DME fault screen, nothing appeared"></textarea>
        <div style="margin-top:12px;font-size:12.5px;color:var(--ink-dim)">
          Included: app + browser version · current screen · ${n} session
          events (screens, jobs, errors) · last ${w} wire telegrams ·
          ${Journal.crashes} captured crash${Journal.crashes === 1 ? '' : 'es'}.
          VINs in text are masked; raw telegram bytes are included as
          captured.
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn modal-cancel">Cancel<span class="modal-key">Esc</span></button>
        <button class="btn" id="beta-download">Download</button>
        <button class="btn primary" id="beta-send">
          Send report<span class="modal-key">⏎</span></button>
      </div>
    </div>`);
  const desc = overlay.querySelector('#beta-desc');
  desc.focus();
  overlay.querySelector('#beta-download').onclick = () => {
    Journal.download(Journal.buildReport(desc.value));
    close();
    const b = document.getElementById('beta-btn');
    if (b) b.classList.remove('beta-attn');
    sbLeft.textContent = 'report downloaded';
    Journal.log('report', 'downloaded');
  };
  const finish = async () => {
    const report = Journal.buildReport(desc.value);
    let note;
    if (hasEndpoint) {
      const r = await Journal.send(report);
      if (r.sent) {
        note = 'report sent — thank you';
      } else {
        Journal.download(report);
        note = `upload failed (${r.why}) — report saved as a file instead`;
      }
    } else {
      Journal.download(report);
      note = 'report saved — please send the file along';
    }
    close();
    const b = document.getElementById('beta-btn');
    if (b) b.classList.remove('beta-attn');
    sbLeft.textContent = note;
    Journal.log('report', note);
  };
  overlay.querySelector('.modal-cancel').onclick = () => close();
  overlay.querySelector('#beta-send').onclick = () => finish();
}

if (typeof window !== 'undefined') {
  window.Journal = Journal;
  window.scrubVin = scrubVin;
  window.showBetaReport = showBetaReport;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _journalInstall);
  } else {
    _journalInstall();
  }
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Journal, scrubVin, BETA_ENDPOINT_DEFAULT };
}
