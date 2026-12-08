// Shared single-select list box.
/**
 * One list-box row.
 * @typedef {Object} ListBoxItem
 * @property {string} key - passed to onpick
 * @property {string} label
 * @property {boolean} [write] - a write job (with `writeTag`)
 */

/**
 * Options for {@link makeListBox}.
 * @typedef {Object} ListBoxOpts
 * @property {string} [extraClass] - extra class on the root
 * @property {boolean} [focusable] - keyboard focusable
 * @property {boolean} [writeTag] - badge `write:true` items with "W"
 * @property {string} [emptyText='—']
 */

/**
 * The list box element with its API.
 * @typedef {HTMLDivElement & {
 *   setItems: (arr: ListBoxItem[]) => void,
 *   setLoading: (msg: string) => void,
 *   clear: () => void,
 *   selected: () => ListBoxItem|null,
 *   select: (key: string) => boolean,
 *   onpick: ((key: string, label: string) => void)|null
 * }} ListBoxElement
 */

/**
 * Build a single-select list box; the caller assigns `.onpick(key, label)`.
 * @param {ListBoxOpts} [opts]
 * @returns {ListBoxElement}
 */
function makeListBox(opts) {
  const o = opts || {};
  const box = document.createElement('div');
  box.className = 'etk-lb' + (o.extraClass ? ' ' + o.extraClass : '');
  if (o.focusable) box.tabIndex = 0;
  let items = [];
  let value = -1;
  let msg = null;
  box.onpick = null;

  function render() {
    box.innerHTML = '';
    if (!items.length) {
      const e = document.createElement('div');
      e.className = 'etk-lb-empty';
      e.textContent = msg || o.emptyText || '—';
      box.appendChild(e);
      return;
    }
    items.forEach((it, i) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className =
        'etk-lb-row' +
        (i === value ? ' active' : '') +
        (o.writeTag && it.write ? ' t32-row-write' : '');
      row.textContent = it.label;
      if (o.writeTag && it.write) {
        const tag = document.createElement('span');
        tag.className = 't32-rowtag';
        tag.textContent = 'W';
        row.appendChild(tag);
      }
      row.onclick = () => {
        value = i;
        render();
        row.scrollIntoView({ block: 'nearest' });
        if (box.onpick) box.onpick(items[i].key, items[i].label);
      };
      box.appendChild(row);
    });
  }

  box.setItems = (arr) => {
    items = arr || [];
    value = -1;
    msg = null;
    render();
  };
  box.setLoading = (m) => {
    items = [];
    value = -1;
    msg = m;
    render();
  };
  box.clear = () => {
    items = [];
    value = -1;
    msg = null;
    render();
  };
  box.selected = () => (value >= 0 ? items[value] : null);
  // Select a row by key as if clicked; false when no row has that key.
  box.select = (key) => {
    const i = items.findIndex((it) => it.key === key);
    if (i < 0) return false;
    value = i;
    render();
    const row = box.children[i];
    if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    if (box.onpick) box.onpick(items[i].key, items[i].label);
    return true;
  };

  render();
  return box;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { makeListBox };
}
