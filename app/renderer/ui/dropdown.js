// Shared searchable dropdown; `classPrefix` picks the skin's CSS class family.
/**
 * Options for {@link makeDropdown}.
 * @typedef {Object} DropdownOpts
 * @property {any[]} [items]
 * @property {any} [value] - initial selection
 * @property {(v: any, item: any|null) => void} [onChange]
 * @property {string} [placeholder]
 * @property {string} [classPrefix='lkd'] - class name prefix
 * @property {{cur?: string, menu?: string, opt?: string}} [parts] - class suffix overrides
 * @property {boolean} [searchable=true]
 * @property {string} [searchPlaceholder]
 * @property {string} [searchType]
 * @property {(item: any, i: number) => any} [itemValue] - default item.val
 * @property {(item: any) => string} [itemLabel] - default item.label
 * @property {(item: any, active: boolean) => string} [renderRow] - row innerHTML
 * @property {(item: any, q: string) => boolean} [filterItem]
 * @property {string} [emptyText] - "no matches" row text
 * @property {number} [rowCap=Infinity] - max rows shown
 * @property {{value: any, label: string}} [synthetic] - fixed first row, hidden while searching
 * @property {boolean} [flip=true] - open upward when no room below
 * @property {string|null} [clampToBar] - cap list height to this element's top
 * @property {boolean} [escClose=true]
 * @property {'mousedown'|'click'} [closeOn='mousedown'] - outside event that closes
 * @property {number|null} [focusDelay=10] - ms before focusing search (null = at once)
 * @property {string} [activeClass] - class while a non-default value is set
 */

/**
 * The handle {@link makeDropdown} returns.
 * @typedef {Object} DropdownHandle
 * @property {HTMLElement} el
 * @property {() => any} value
 * @property {(v: any) => void} set - select without firing onChange
 * @property {(items: any[], cur?: any) => void} setOptions
 * @property {() => void} open
 * @property {() => void} close
 */

/**
 * Build a searchable dropdown.
 * @param {DropdownOpts} [opts]
 * @returns {DropdownHandle}
 */
function makeDropdown(opts) {
  const o = opts || {};
  const P = o.classPrefix || 'lkd';
  const searchable = o.searchable !== false;
  const flip = o.flip !== false;
  const escClose = o.escClose !== false;
  const closeEvent = o.closeOn === 'click' ? 'click' : 'mousedown';
  const capture = closeEvent === 'mousedown';
  const rowCap = o.rowCap || Infinity;
  const itemValue = o.itemValue || ((it) => it.val);
  const itemLabel = o.itemLabel || ((it) => it.label);
  const filterItem =
    o.filterItem ||
    ((it, q) =>
      itemLabel(it).toLowerCase().includes(q) ||
      String(itemValue(it)).toLowerCase().includes(q));

  let items = (o.items || []).slice();
  let sel = o.value;

  const sfx = o.parts || {};
  const cCur = `${P}-${sfx.cur || 'cur'}`;
  const cMenu = `${P}-${sfx.menu || 'menu'}`;
  const cOpt = `${P}-${sfx.opt || 'opt'}`;

  const root = document.createElement('div');
  root.className = P;
  root.innerHTML =
    `<button class="${P}-btn" type="button">` +
    `<span class="${cCur}"></span>` +
    `<span class="${P}-caret">▾</span></button>` +
    `<div class="${cMenu}" hidden>` +
    (searchable
      ? `<input class="${P}-search" type="${o.searchType || 'text'}" ` +
        `placeholder="${esc(o.searchPlaceholder || 'Search…')}" ` +
        `spellcheck="false" autocomplete="off" />`
      : '') +
    `<div class="${P}-list"></div></div>`;

  const btn = root.querySelector(`.${P}-btn`);
  const curEl = root.querySelector(`.${cCur}`);
  const menu = root.querySelector(`.${cMenu}`);
  const search = root.querySelector(`.${P}-search`);
  const list = root.querySelector(`.${P}-list`);

  const itemFor = (v) => items.find((it, i) => itemValue(it, i) === v);
  const isDefault = (v) =>
    v === undefined ||
    v === null ||
    v === '' ||
    (o.synthetic && v === o.synthetic.value);

  function renderCur() {
    const it = itemFor(sel);
    const label = it ? itemLabel(it) : o.synthetic ? o.synthetic.label : '';
    curEl.textContent = label || o.placeholder || '';
    // Grey when nothing real is chosen.
    const blank = !it ? !o.synthetic : itemValue(it) === '';
    curEl.classList.toggle(`${P}-placeholder`, blank);
    if (o.activeClass) curEl.classList.toggle(o.activeClass, !isDefault(sel));
  }

  function renderList(q) {
    const f = (q || '').trim().toLowerCase();
    list.innerHTML = '';
    if (o.synthetic && !f) {
      const a = document.createElement('button');
      a.type = 'button';
      a.className = `${cOpt}${sel === o.synthetic.value ? ' active' : ''}`;
      a.textContent = o.synthetic.label;
      a.onclick = (e) => pick(o.synthetic.value, null, e);
      list.appendChild(a);
    }
    let shown = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (f && !filterItem(it, f)) continue;
      if (++shown > rowCap) break;
      const v = itemValue(it, i);
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `${cOpt}${v === sel ? ' active' : ''}`;
      if (o.renderRow) el.innerHTML = o.renderRow(it, v === sel);
      else el.textContent = itemLabel(it);
      el.onclick = (e) => pick(v, it, e);
      list.appendChild(el);
    }
    if (!list.children.length && o.emptyText) {
      list.innerHTML = `<div class="${P}-empty">${esc(o.emptyText)}</div>`;
    }
  }

  function pick(v, it, ev) {
    if (ev) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    sel = v;
    renderCur();
    if (o.onChange) o.onChange(v, it);
    close();
  }

  let outside = null;
  /** Stop listening for outside clicks and Esc. */
  function disarm() {
    if (outside) document.removeEventListener(closeEvent, outside, capture);
    outside = null;
    if (escClose) window.removeEventListener('keydown', onEsc, true);
  }
  function open() {
    disarm();
    menu.hidden = false;
    root.classList.add('open');
    if (search) search.value = '';
    renderList('');
    if (search) {
      if (o.focusDelay === null) search.focus();
      else setTimeout(() => search.focus(), o.focusDelay ?? 10);
    }
    if (flip || o.clampToBar) {
      requestAnimationFrame(() => {
        const r = btn.getBoundingClientRect();
        let up = false;
        if (flip) {
          const need = menu.offsetHeight + 8;
          const below = window.innerHeight - r.bottom;
          up = below < need && r.top > below;
          root.classList.toggle('drop-up', up);
        }
        // Anchor right only when the popup would overflow the viewport on the left anchor.
        const popW = menu.offsetWidth;
        const MARGIN = 8;
        const overflowsRight = r.left + popW > window.innerWidth - MARGIN;
        const fitsLeftAnchored = r.right - popW >= MARGIN;
        root.classList.toggle('drop-right', overflowsRight && fitsLeftAnchored);
        if (o.clampToBar) {
          const bar = document.querySelector(o.clampToBar);
          const floor = bar
            ? bar.getBoundingClientRect().top
            : window.innerHeight;
          const MARGIN = 12;
          const avail = up ? r.top - MARGIN : floor - r.bottom - MARGIN;
          const searchH = search ? search.offsetHeight || 42 : 0;
          list.style.maxHeight = Math.max(120, avail - searchH) + 'px';
        }
      });
    }
    // For 'click', arm on the next tick so the opening click does not close it.
    const arm = () => {
      // closed or opened again meanwhile
      if (menu.hidden || outside) return;
      outside = (e) => {
        if (!root.contains(e.target)) close();
      };
      document.addEventListener(closeEvent, outside, capture);
    };
    if (capture) arm();
    else setTimeout(arm, 0);
    if (escClose) window.addEventListener('keydown', onEsc, true);
  }

  function close() {
    menu.hidden = true;
    root.classList.remove('open', 'drop-up', 'drop-right');
    disarm();
  }

  function onEsc(e) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  }

  btn.onclick = (e) => {
    e.stopPropagation();
    menu.hidden ? open() : close();
  };
  if (search) {
    search.oninput = () => renderList(search.value);
    search.onclick = (e) => e.stopPropagation();
  }

  renderCur();
  return {
    el: root,
    value: () => sel,
    set(v) {
      sel = v;
      renderCur();
    },
    setOptions(newItems, cur) {
      items = (newItems || []).slice();
      if (cur !== undefined) sel = cur;
      renderCur();
    },
    open,
    close,
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { makeDropdown };
}
