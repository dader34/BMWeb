/**
 * @file A styled dropdown with a <select>-like interface, for the attribute
 * selector.
 */

/**
 * `value` is the item index as a string ('' = none); `selectedIndex` 0 is
 * the placeholder, 1..N the items.
 * @typedef {HTMLDivElement & {
 *   value: string,
 *   disabled: boolean,
 *   selectedIndex: number,
 *   options: { textContent: string }[],
 *   setOptions: (items: string[], placeholder?: string|null) => void,
 *   setDisabledEmpty: () => void,
 *   openMenu: () => void,
 *   onchange: ((ev: Event) => void)|null,
 *   _vals?: string[],
 *   _vs?: EtkVehicleRow[],
 *   _byYear?: Record<string, string>|null,
 * }} EtkSelect
 */

const ETK_SELECT_PLACEHOLDER = 'Select…';

/**
 * Build the dropdown.
 * @param {string} [placeholder]
 * @returns {EtkSelect}
 */
export function makeSelect(placeholder) {
  const root = /** @type {EtkSelect} */ (document.createElement('div'));
  root.className = 'etk-sel';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'etk-sel-btn';
  btn.innerHTML = `<span class="etk-sel-cur"></span><span class="etk-sel-caret">▾</span>`;
  const menu = document.createElement('div');
  menu.className = 'etk-sel-menu';
  menu.hidden = true;
  root.appendChild(btn);
  root.appendChild(menu);
  const cur = btn.querySelector('.etk-sel-cur');

  let items = [];
  let value = '';
  let ph = placeholder || ETK_SELECT_PLACEHOLDER;
  let disabled = false;
  let outside = null;

  /** @returns {string} */
  function label() {
    return value === '' ? ph : items[+value];
  }
  function paint() {
    cur.textContent = label();
    cur.classList.toggle('etk-sel-ph', value === '');
  }
  function renderMenu() {
    menu.innerHTML = '';
    items.forEach((t, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'etk-sel-opt' + (value === String(i) ? ' active' : '');
      b.textContent = t;
      b.onclick = (e) => {
        e.stopPropagation();
        value = String(i);
        paint();
        close();
        fire();
      };
      menu.appendChild(b);
    });
  }
  /** Open the menu; an outside click closes it. */
  function open() {
    if (disabled || !items.length) return;
    renderMenu();
    menu.hidden = false;
    root.classList.add('etk-sel-open');
    setTimeout(() => {
      outside = (e) => {
        if (!root.contains(e.target)) close();
      };
      document.addEventListener('click', outside);
    }, 0);
  }
  function close() {
    menu.hidden = true;
    root.classList.remove('etk-sel-open');
    if (outside) {
      document.removeEventListener('click', outside);
      outside = null;
    }
  }
  /** Fire the change event and call .onchange (a div does not do it). */
  function fire() {
    root.dispatchEvent(new Event('change'));
    if (typeof root.onchange === 'function') root.onchange(new Event('change'));
  }

  btn.onclick = (e) => {
    e.stopPropagation();
    menu.hidden ? open() : close();
  };

  Object.defineProperties(root, {
    value: {
      get: () => value,
      set: (v) => {
        value = v === '' ? '' : String(v);
        paint();
      },
    },
    disabled: {
      get: () => disabled,
      set: (d) => {
        disabled = !!d;
        root.classList.toggle('etk-sel-disabled', disabled);
        if (d) close();
      },
    },
    selectedIndex: {
      get: () => (value === '' ? 0 : +value + 1),
      set: (i) => {
        value = i && i >= 1 ? String(i - 1) : '';
        paint();
      },
    },
    options: {
      get: () => [
        { textContent: ph },
        ...items.map((t) => ({ textContent: t })),
      ],
    },
  });
  root.setOptions = (arr, placeholderText) => {
    if (placeholderText != null) ph = placeholderText;
    items = arr.slice();
    value = '';
    paint();
    close();
  };
  root.setDisabledEmpty = () => {
    items = [];
    value = '';
    paint();
  };
  root.openMenu = () => open();
  paint();
  return root;
}
