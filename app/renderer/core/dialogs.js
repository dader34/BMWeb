/**
 * @file Modal dialogs: confirm, progress, message box and value input, on a
 * shared overlay.
 */

/* exported confirmDialog, progressDialog, messageDialog, inputDialog */

const MODAL_FADE_MS = 160;
const INPUT_SHAKE_MS = 350;

/** Open modals, oldest first; only the last one gets the keys. */
const modalStack = [];

/**
 * @typedef {Object} ModalHandle
 * @property {HTMLElement} overlay
 * @property {(val?: any) => void} close - forwards `val` to onClose.
 */

/**
 * Open a modal: overlay, captured keys, backdrop click, fade-out.
 * @param {string} html
 * @param {Object} [opts]
 * @param {(e: KeyboardEvent, close: (val?: any) => void) => void} [opts.onKey] - Overrides Esc-to-close.
 * @param {(val: any) => void} [opts.onClose]
 * @param {any} [opts.backdropValue] - What a backdrop click closes with.
 * @returns {ModalHandle}
 */
function openModal(html, { onKey, onClose, backdropValue } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = html;
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('show'));
  const close = (val) => {
    overlay.classList.remove('show');
    window.removeEventListener('keydown', handler, true);
    const at = modalStack.indexOf(overlay);
    if (at >= 0) modalStack.splice(at, 1);
    setTimeout(() => overlay.remove(), MODAL_FADE_MS);
    if (onClose) onClose(val);
  };
  const handler = (e) => {
    // Forget modals taken off the page without closing.
    while (modalStack.length && !modalStack[modalStack.length - 1].isConnected)
      modalStack.pop();
    if (modalStack[modalStack.length - 1] !== overlay) return;
    if (onKey) return onKey(e, close);
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  modalStack.push(overlay);
  window.addEventListener('keydown', handler, true);
  overlay.onclick = (e) => {
    if (e.target === overlay) close(backdropValue);
  };
  return { overlay, close };
}

/**
 * Whether the keyboard focus is on a modal's Cancel button.
 * @param {HTMLElement} overlay
 * @returns {boolean}
 */
function onCancelButton(overlay) {
  const cancel = overlay.querySelector('.modal-cancel');
  return !!cancel && document.activeElement === cancel;
}

/**
 * Confirm modal; Enter confirms, Esc dismisses.
 * @param {Object} opts
 * @param {string} opts.title - trusted HTML.
 * @param {string} opts.body - trusted HTML.
 * @param {string} [opts.confirmLabel='Confirm']
 * @param {string} [opts.cancelLabel='Cancel']
 * @param {boolean} [opts.danger=false]
 * @param {any} [opts.dismissValue=false] - what Esc or the backdrop resolve with.
 * @returns {Promise<boolean|any>}
 */
function confirmDialog({
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  dismissValue = false,
}) {
  return new Promise((resolve) => {
    const { overlay, close } = openModal(
      `
      <div class="modal ${danger ? 'danger' : ''}" role="dialog" aria-modal="true">
        <div class="modal-title">${title}</div>
        <div class="modal-body">${body}</div>
        <div class="modal-actions">
          <button class="btn modal-cancel">${cancelLabel}<span class="modal-key">Esc</span></button>
          <button class="btn ${danger ? 'danger' : 'primary'} modal-confirm">${confirmLabel}<span class="modal-key">⏎</span></button>
        </div>
      </div>`,
      {
        onClose: resolve,
        backdropValue: dismissValue,
        onKey: (e, close) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close(dismissValue);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            // Enter on the focused Cancel button cancels.
            close(!onCancelButton(overlay));
          }
        },
      }
    );
    overlay.querySelector('.modal-cancel').onclick = () => close(false);
    overlay.querySelector('.modal-confirm').onclick = () => close(true);
    overlay.querySelector('.modal-confirm').focus();
  });
}

/**
 * Progress popup with an updatable status line; Esc or Cancel cancels, the
 * backdrop does not.
 * @param {{title: string, text?: string, cancelLabel?: string, onCancel?: () => void}} opts
 * @returns {{update: (text: string) => void, close: () => void}}
 */
function progressDialog({
  title,
  text = '',
  cancelLabel = 'Cancel',
  onCancel,
}) {
  let open = true;
  const { overlay, close } = openModal(
    `
    <div class="modal modal-progress" role="dialog" aria-modal="true" aria-live="polite">
      <div class="modal-title">${title}</div>
      <div class="modal-body"><span class="modal-spinner" aria-hidden="true"></span><span class="modal-progress-text">${esc(text)}</span></div>
      <div class="modal-actions">
        <button class="btn modal-cancel">${cancelLabel}<span class="modal-key">Esc</span></button>
      </div>
    </div>`,
    {
      onClose: (val) => {
        open = false;
        if (val === true && onCancel) onCancel();
      },
      onKey: (e, c) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          c(true);
        }
      },
    }
  );
  overlay.onclick = null;
  const line = overlay.querySelector('.modal-progress-text');
  overlay.querySelector('.modal-cancel').onclick = () => close(true);
  return {
    update: (t) => {
      if (line) line.textContent = t == null ? '' : String(t);
    },
    close: () => {
      if (open) close(false);
    },
  };
}

/**
 * Message box with one OK button.
 * @param {Object} opts
 * @param {string} opts.title - trusted HTML.
 * @param {string} opts.body - trusted HTML.
 * @param {boolean} [opts.danger=false]
 * @returns {Promise<true>}
 */
function messageDialog({ title, body, danger = false }) {
  return new Promise((resolve) => {
    const { overlay, close } = openModal(
      `
      <div class="modal ${danger ? 'danger' : ''}" role="dialog" aria-modal="true">
        <div class="modal-title">${title}</div>
        <div class="modal-body">${body}</div>
        <div class="modal-actions">
          <button class="btn primary modal-confirm">OK<span class="modal-key">⏎</span></button>
        </div>
      </div>`,
      {
        onClose: resolve,
        backdropValue: true,
        onKey: (e, close) => {
          if (e.key === 'Escape' || e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            close(true);
          }
        },
      }
    );
    overlay.querySelector('.modal-confirm').onclick = () => close(true);
    overlay.querySelector('.modal-confirm').focus();
  });
}

/**
 * Value-input modal; an empty value shakes instead of submitting.
 * @param {Object} opts
 * @param {string} opts.title - trusted HTML.
 * @param {string} [opts.body] - trusted HTML.
 * @param {'text'|'number'|'hex'} [opts.kind='text']
 * @param {string} [opts.example=''] - placeholder.
 * @param {string} [opts.confirmLabel='Run']
 * @param {boolean} [opts.danger=false]
 * @returns {Promise<string|null>} trimmed value, null when cancelled.
 */
function inputDialog({
  title,
  body,
  kind = 'text',
  example = '',
  confirmLabel = 'Run',
  danger = false,
}) {
  return new Promise((resolve) => {
    const htmlType = kind === 'number' ? 'number' : 'text';
    const ph = example ? `e.g. ${example}` : '';
    const { overlay, close } = openModal(
      `
      <div class="modal ${danger ? 'danger' : ''}" role="dialog" aria-modal="true">
        <div class="modal-title">${title}</div>
        <div class="modal-body">${body || ''}</div>
        <div class="modal-input-wrap">
          <input class="modal-input" type="${htmlType}" placeholder="${ph}"
                 ${kind === 'hex' ? 'spellcheck="false" autocapitalize="off"' : ''} />
          ${kind === 'hex' ? '<span class="modal-input-hint">hex / KWP bytes, e.g. 22,40,0A</span>' : ''}
          ${kind === 'number' ? '<span class="modal-input-hint">numeric value</span>' : ''}
        </div>
        <div class="modal-actions">
          <button class="btn modal-cancel">Cancel<span class="modal-key">Esc</span></button>
          <button class="btn ${danger ? 'danger' : 'primary'} modal-confirm">${confirmLabel}<span class="modal-key">⏎</span></button>
        </div>
      </div>`,
      {
        onClose: resolve,
        backdropValue: null,
        onKey: (e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close(null);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            if (onCancelButton(overlay)) close(null);
            else submit();
          }
        },
      }
    );
    const field = overlay.querySelector('.modal-input');
    const submit = () => {
      const v = field.value.trim();
      if (v === '') {
        field.focus();
        field.classList.add('shake');
        setTimeout(() => field.classList.remove('shake'), INPUT_SHAKE_MS);
        return;
      }
      close(v);
    };
    overlay.querySelector('.modal-cancel').onclick = () => close(null);
    overlay.querySelector('.modal-confirm').onclick = submit;
    field.focus();
  });
}
