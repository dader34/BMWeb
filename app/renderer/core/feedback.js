/**
 * @file Feedback prompt shown in the Flashing/Tuning app; answers go to the
 * beta collector as a 'feedback' report.
 *
 * - Send only the answers and build facts, never the journal, wire trace or car data.
 * - Ask at most twice, never after an answer, offline, during a flash or over another dialog.
 * - `?feedback` (or `=form`, `=thanks`) forces it; what it sends is real.
 */

/* exported feedbackMaybeAsk */

/** Settings key for the prompt's history. */
const FEEDBACK_KEY = 'feedback';
/** Settings key for an answer not yet sent. */
const FEEDBACK_PENDING_KEY = 'feedbackPending';
const FEEDBACK_ASK_LIMIT = 2;
/** Wait after a declined prompt. */
const FEEDBACK_RETRY_MS = 14 * 24 * 60 * 60 * 1000;
/** Delay before the prompt appears. */
const FEEDBACK_DELAY_MS = 1500;
const FEEDBACK_TEXT_MAX = 2000;
/** How long the thank-you stays up. */
const FEEDBACK_THANKS_MS = 2600;

/**
 * Answers to "have you used BMWeb before?".
 * @type {Array<{id: string, label: string}>}
 */
const FEEDBACK_USED = [
  { id: 'first', label: 'First time' },
  { id: 'some', label: 'A few times' },
  { id: 'regular', label: 'Regularly' },
];

/**
 * The prompt's history on this browser.
 * @typedef {Object} FeedbackState
 * @property {number} asks - Times shown.
 * @property {number} last - Last shown (ms), 0 if never.
 * @property {boolean} done - Answered.
 */

/**
 * What the user answered.
 * @typedef {Object} FeedbackAnswers
 * @property {string|null} used - A FEEDBACK_USED id.
 * @property {number|null} rating - 1 to 5.
 * @property {string} wants - What to add or change.
 */

/**
 * Normalise a stored history; anything malformed reads as never asked.
 * @param {any} raw
 * @returns {FeedbackState}
 */
function feedbackState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    asks: Number.isFinite(s.asks) && s.asks > 0 ? Math.floor(s.asks) : 0,
    last: Number.isFinite(s.last) && s.last > 0 ? s.last : 0,
    done: s.done === true,
  };
}

/**
 * Whether the prompt may come up now.
 * @param {FeedbackState} state
 * @param {number} now - ms since epoch.
 * @param {{offline: boolean, reports: boolean, endpoint: boolean, busy: boolean}} env -
 *   busy: a flash holds the bus.
 * @returns {boolean}
 */
function feedbackDue(state, now, env) {
  if (env.offline || !env.reports || !env.endpoint || env.busy) return false;
  if (state.done || state.asks >= FEEDBACK_ASK_LIMIT) return false;
  return state.asks === 0 || now - state.last >= FEEDBACK_RETRY_MS;
}

/**
 * Clean the form's answers: drop invalid choices, trim, mask VINs, cap length.
 * @param {Partial<FeedbackAnswers>} a
 * @returns {FeedbackAnswers}
 */
function feedbackAnswers(a) {
  const used = FEEDBACK_USED.some((u) => u.id === a.used) ? a.used : null;
  const n = Number(a.rating);
  const rating = Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
  const text = String(a.wants == null ? '' : a.wants).trim();
  const wants = (typeof scrubVin === 'function' ? scrubVin(text) : text).slice(
    0,
    FEEDBACK_TEXT_MAX
  );
  return { used, rating, wants };
}

/**
 * Whether at least one question is answered.
 * @param {FeedbackAnswers} a
 * @returns {boolean}
 */
function feedbackHasAnswer(a) {
  return a.used != null || a.rating != null || a.wants !== '';
}

/**
 * Build the report sent to the collector.
 * @param {Partial<FeedbackAnswers>} given
 * @param {string} where - Page asked on ('flashing', 'tuning', ...).
 * @returns {object}
 */
function feedbackReport(given, where) {
  const a = feedbackAnswers(given);
  const used = FEEDBACK_USED.find((u) => u.id === a.used);
  const has = (name) => typeof globalThis[name] !== 'undefined';
  const scrub = (text) =>
    typeof scrubVin === 'function' ? scrubVin(text) : text;
  return {
    v: 1,
    kind: 'feedback',
    app: (has('BMWEB_VERSION') && globalThis.BMWEB_VERSION) || 'dev',
    ts: new Date().toISOString(),
    tester: typeof Journal !== 'undefined' ? Journal.testerId() : 'anon',
    where,
    desc:
      `[feedback] ${a.rating ? `${a.rating}/5` : 'no rating'}` +
      ` · ${used ? used.label.toLowerCase() : 'not said'}` +
      (a.wants ? ` · ${a.wants}` : ''),
    feedback: a,
    route: scrub((typeof location !== 'undefined' && location.hash) || ''),
    ua: (typeof navigator !== 'undefined' && navigator.userAgent) || '',
    platform: (typeof navigator !== 'undefined' && navigator.platform) || '',
    screen:
      typeof window !== 'undefined' && window.innerWidth
        ? { w: window.innerWidth, h: window.innerHeight }
        : null,
    settings: {
      theme:
        typeof Settings !== 'undefined' && typeof DEFAULT_THEME !== 'undefined'
          ? Settings.get('theme', DEFAULT_THEME)
          : null,
      inpa: typeof inpaMode === 'function' ? inpaMode() : null,
    },
  };
}

let _feedbackTimer = null;
let _feedbackOpen = false;

/**
 * The step forced by `?feedback`: 'ask', 'form', 'thanks' or null.
 * @returns {string|null}
 */
function feedbackForced() {
  if (typeof location === 'undefined') return null;
  const q = new URLSearchParams(location.search);
  if (!q.has('feedback')) return null;
  const v = q.get('feedback');
  return v === 'form' || v === 'thanks' ? v : 'ask';
}

/**
 * Send an answer left over from an earlier visit.
 * @returns {Promise<void>}
 */
async function feedbackFlushPending() {
  const waiting = Settings.get(FEEDBACK_PENDING_KEY, null);
  if (!waiting || typeof waiting !== 'object') return;
  const r = await Journal.send(waiting);
  if (r.sent) {
    Settings.set(FEEDBACK_PENDING_KEY, null);
    Journal.log('feedback', 'sent (kept from an earlier visit)');
  }
}

/**
 * Show the prompt after a short delay if it is due.
 * @param {string} where - Page ('flashing', 'tuning', ...).
 * @param {() => boolean} [stillThere] - Whether the user is still on the page.
 * @returns {void}
 */
function feedbackMaybeAsk(where, stillThere) {
  if (_feedbackOpen || _feedbackTimer) return;
  if (typeof Settings === 'undefined' || typeof Journal === 'undefined') return;
  const env = () => ({
    offline: typeof window !== 'undefined' && !!window.BMWEB_OFFLINE,
    reports: Settings.get('betaReports', true) !== false,
    endpoint: !!Journal.endpoint(),
    busy: typeof flashing !== 'undefined' && !!flashing,
  });
  if (env().endpoint && env().reports) feedbackFlushPending().catch(() => {});
  const forced = feedbackForced();
  const due = () =>
    forced
      ? !env().offline && env().endpoint
      : feedbackDue(
          feedbackState(Settings.get(FEEDBACK_KEY, null)),
          Date.now(),
          env()
        );
  if (!due()) return;
  _feedbackTimer = setTimeout(() => {
    _feedbackTimer = null;
    // Recheck: a flash, navigation or another dialog may have started.
    if (!due() || (stillThere && !stillThere())) return;
    if (document.querySelector('.modal-overlay')) return;
    feedbackOpen(where, forced || 'ask');
  }, FEEDBACK_DELAY_MS);
}

/**
 * Open the feedback dialog.
 * @param {string} where - Page asked on.
 * @param {string} step - 'ask', 'form' or 'thanks'.
 * @returns {void}
 */
function feedbackOpen(where, step) {
  _feedbackOpen = true;
  const shown = feedbackState(Settings.get(FEEDBACK_KEY, null));
  Settings.set(FEEDBACK_KEY, {
    ...shown,
    asks: shown.asks + 1,
    last: Date.now(),
  });
  Journal.log('feedback', `asked on ${where}`);

  /** @type {Partial<FeedbackAnswers>} */
  const answers = { used: null, rating: null, wants: '' };
  let closeTimer = null;
  const { overlay, close } = openModal(
    '<div class="modal fbk" role="dialog" aria-modal="true" aria-labelledby="fbk-title"></div>',
    {
      onClose: () => {
        _feedbackOpen = false;
        clearTimeout(closeTimer);
      },
    }
  );
  const box = overlay.querySelector('.fbk');

  const ask = () => {
    box.innerHTML = `
      <div class="modal-title" id="fbk-title">Got a second?</div>
      <div class="modal-body">
        Three quick questions about ${esc(APP_NAME)}: whether you have used it
        before, how you would rate it, and what you would like added or
        changed. It takes about half a minute, and it shapes what gets built
        next.
      </div>
      <div class="modal-actions">
        <button class="btn modal-cancel">Not now<span class="modal-key">Esc</span></button>
        <button class="btn primary" id="fbk-go">Share feedback</button>
      </div>`;
    box.querySelector('.modal-cancel').onclick = () => {
      Journal.log('feedback', 'not now');
      close();
    };
    const go = box.querySelector('#fbk-go');
    go.onclick = form;
    go.focus();
  };

  const form = () => {
    box.innerHTML = `
      <div class="modal-title" id="fbk-title">Your feedback</div>
      <div class="fbk-q">
        <div class="fbk-label" id="fbk-used-l">Have you used ${esc(APP_NAME)} before?</div>
        <div class="seg fbk-seg" role="radiogroup" aria-labelledby="fbk-used-l">
          ${FEEDBACK_USED.map(
            (u) =>
              `<button type="button" class="seg-btn" role="radio" aria-checked="false" data-used="${u.id}">${esc(u.label)}</button>`
          ).join('')}
        </div>
      </div>
      <div class="fbk-q">
        <div class="fbk-label" id="fbk-rate-l">How would you rate it?</div>
        <div class="fbk-stars" role="radiogroup" aria-labelledby="fbk-rate-l">
          ${[1, 2, 3, 4, 5]
            .map(
              (n) =>
                `<button type="button" class="fbk-star" role="radio" aria-checked="false" data-rate="${n}" aria-label="${n} of 5">★</button>`
            )
            .join('')}
          <span class="fbk-rate-word" aria-hidden="true"></span>
        </div>
      </div>
      <div class="fbk-q">
        <label class="fbk-label" for="fbk-wants">What would you like added or changed?</label>
        <textarea class="fbk-text" id="fbk-wants" rows="4" maxlength="${FEEDBACK_TEXT_MAX}"
          placeholder="Something you miss, something that got in your way, a car or a module that is not covered…"></textarea>
      </div>
      <div class="fbk-note">
        Sent with the app version, your browser and an anonymous id. Nothing
        about your car.
      </div>
      <div class="modal-actions">
        <button class="btn modal-cancel">Cancel<span class="modal-key">Esc</span></button>
        <button class="btn primary" id="fbk-send" disabled>Send feedback</button>
      </div>`;
    const send = box.querySelector('#fbk-send');
    const wants = box.querySelector('#fbk-wants');
    const word = box.querySelector('.fbk-rate-word');
    const WORDS = ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];
    const paint = (hover) => {
      box.querySelectorAll('[data-used]').forEach((b) => {
        const on = b.dataset.used === answers.used;
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', String(on));
      });
      const lit = hover || answers.rating || 0;
      box.querySelectorAll('[data-rate]').forEach((b) => {
        const n = Number(b.dataset.rate);
        b.classList.toggle('on', n <= lit);
        b.setAttribute('aria-checked', String(n === answers.rating));
      });
      word.textContent = WORDS[lit] || '';
      send.disabled = !feedbackHasAnswer(feedbackAnswers(answers));
    };
    box.querySelectorAll('[data-used]').forEach((b) => {
      b.onclick = () => {
        // Clicking the chosen one clears it.
        answers.used = answers.used === b.dataset.used ? null : b.dataset.used;
        paint();
      };
    });
    box.querySelectorAll('[data-rate]').forEach((b) => {
      const n = Number(b.dataset.rate);
      b.onclick = () => {
        answers.rating = answers.rating === n ? null : n;
        paint();
      };
      b.onmouseenter = () => paint(n);
      b.onmouseleave = () => paint();
    });
    wants.oninput = () => {
      answers.wants = wants.value;
      paint();
    };
    box.querySelector('.modal-cancel').onclick = () => {
      Journal.log('feedback', 'cancelled');
      close();
    };
    send.onclick = async () => {
      send.disabled = true;
      send.textContent = 'Sending…';
      const report = feedbackReport(answers, where);
      const r = await Journal.send(report);
      // Mark answered either way; an unsent report is retried next visit.
      Settings.set(FEEDBACK_KEY, {
        ...feedbackState(Settings.get(FEEDBACK_KEY, null)),
        done: true,
      });
      if (!r.sent) Settings.set(FEEDBACK_PENDING_KEY, report);
      Journal.log('feedback', r.sent ? 'sent' : `kept (${r.why})`);
      thanks(r.sent);
    };
    paint();
  };

  const thanks = (sent) => {
    box.innerHTML = `
      <div class="modal-title" id="fbk-title">Thank you</div>
      <div class="modal-body">
        ${
          sent
            ? 'That goes straight into what gets built next.'
            : 'It could not be sent just now, so it is kept and goes out the next time you open this page.'
        }
      </div>
      <div class="modal-actions">
        <button class="btn primary modal-cancel">Close</button>
      </div>`;
    const done = box.querySelector('.modal-cancel');
    done.onclick = () => close();
    done.focus();
    closeTimer = setTimeout(close, FEEDBACK_THANKS_MS);
  };

  if (step === 'form') form();
  else if (step === 'thanks') thanks(true);
  else ask();
}

if (typeof window !== 'undefined') window.feedbackMaybeAsk = feedbackMaybeAsk;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    feedbackState,
    feedbackDue,
    feedbackAnswers,
    feedbackHasAnswer,
    feedbackReport,
    feedbackMaybeAsk,
    FEEDBACK_ASK_LIMIT,
    FEEDBACK_RETRY_MS,
    FEEDBACK_TEXT_MAX,
    FEEDBACK_USED,
  };
}
