/**
 * @file Static scans over a decoded script, without running it: a menu's
 * keys and prologue, its usual screen, and a screen's declared lines.
 */

/* exported ipoMenuForScreen */

/** F-key numbers above this are the shifted bank (Shift+F1 = 11). */
const IPO_SHIFT_BASE = 10;

/**
 * One key of a menu and where its body lies in the proc.
 * @typedef {object} IpoMenuItem
 * @property {number} nr - F-key number (11..20 = shifted)
 * @property {string} label
 * @property {boolean} shift
 * @property {boolean} hidden - no caption
 * @property {number} start - first token of the body
 * @property {number} end - token after the body
 * @property {string} [legendLabel] - caption from the screen's legend
 */

/**
 * A menu proc's keys, in order.
 * @param {object} exec - the decoded script ({procs, byid})
 * @param {string} menuName - the menu proc
 * @returns {IpoMenuItem[]}
 */
function ipoMenuItems(exec, menuName) {
  const toks = exec && exec.procs && exec.procs[menuName];
  if (!Array.isArray(toks)) return [];
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.op !== 'ITEM') continue;
    let end = toks.length;
    for (let j = i + 1; j < toks.length; j++) {
      if (toks[j].op === 'ITEM' || toks[j].op === 'unk') {
        end = j;
        break;
      }
    }
    out.push({
      nr: t.nr,
      label: t.label || '',
      shift: t.nr > IPO_SHIFT_BASE,
      hidden: !String(t.label || '').trim(),
      start: i + 1,
      end,
    });
  }
  return out;
}

/**
 * Where a menu proc's prologue ends (its first ITEM).
 * @param {object} exec - the decoded script
 * @param {string} menuName - the menu proc
 * @returns {number} token index
 */
function ipoPrologueEnd(exec, menuName) {
  const toks = exec && exec.procs && exec.procs[menuName];
  if (!Array.isArray(toks)) return 0;
  const i = toks.findIndex((t) => t.op === 'ITEM');
  return i < 0 ? toks.length : i;
}

/**
 * The screen and frequent flag passed to a setscreen call.
 * @param {IpoToken[]} toks - the proc's tokens
 * @param {number} j - index of the setscreen call
 * @param {Record<string, string>} byid - the exec's byid table
 * @returns {{screen: string, frequent: boolean}|null}
 */
function ipoSetscreenArgs(toks, j, byid) {
  let ref = null,
    flag = false;
  for (let k = j - 1; k >= 0 && toks[k].op !== 'frame'; k--) {
    if (toks[k].op === 'procref' && toks[k].kind === IPO_REF_SCREEN)
      ref = toks[k];
    if (toks[k].op === 'const' && (toks[k].t === 'b' || toks[k].t === 'i'))
      flag = !!toks[k].v;
  }
  const scr = ref && byid[`screen:${ref.n}`];
  return scr ? { screen: scr, frequent: flag } : null;
}

/**
 * The menu that shows a screen (inverse of ipoScreenForMenu).
 * @param {object} exec - the decoded script
 * @param {string} screen - the screen proc name
 * @returns {string|null}
 */
function ipoMenuForScreen(exec, screen) {
  const byid = (exec && exec.byid) || {};
  for (const [k, name] of Object.entries(byid)) {
    if (!k.startsWith('menu:')) continue;
    const shown = ipoScreenForMenu(exec, name);
    if (shown && shown.screen === screen) return name;
  }
  return null;
}

/**
 * The screen a menu is usually shown with: the setscreen before the key's setmenu.
 * @param {object} exec - the decoded script
 * @param {string} menuName - the menu proc
 * @returns {{screen: string, frequent: boolean}|null}
 */
function ipoScreenForMenu(exec, menuName) {
  const byid = (exec && exec.byid) || {};
  const menuId = Object.entries(byid).find(
    ([k, v]) => k.startsWith('menu:') && v === menuName
  );
  if (!menuId) return null;
  const mid = Number(menuId[0].split(':')[1]);
  for (const toks of Object.values(exec.procs || {})) {
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (!(t.op === 'procref' && t.kind === IPO_REF_MENU && t.n === mid))
        continue;
      const nxt = toks[i + 1];
      if (!(nxt && nxt.op === 'call' && nxt.name === 'setmenu')) continue;
      // Walk back within the same key body for a setscreen.
      for (let j = i - 1; j >= 0 && toks[j].op !== 'ITEM'; j--) {
        const c = toks[j];
        if (c.op === 'call' && c.name === 'setscreen') {
          const found = ipoSetscreenArgs(toks, j, byid);
          if (found) return found;
        }
      }
    }
  }
  return null;
}

/**
 * A screen's LINE declarations with a component key, for the togglelist.
 * @param {object} exec - the decoded script
 * @param {string|null} screen - the screen proc
 * @returns {Array<{label: string, keys: string}>}
 */
function ipoScreenComponents(exec, screen) {
  const toks = exec && exec.procs && screen ? exec.procs[screen] : null;
  if (!toks) return [];
  return toks
    .filter((t) => t.op === 'LINE' && t.keys)
    .map((t) => ({ label: t.label || '', keys: String(t.keys) }));
}

/**
 * A screen's named logical lines, for Select.
 * @param {object} exec - the decoded script
 * @param {string|null} screen - the screen proc
 * @returns {string[]}
 */
function ipoScreenLineNames(exec, screen) {
  const toks = exec && exec.procs && screen ? exec.procs[screen] : null;
  if (!toks) return [];
  const out = [];
  for (const t of toks) {
    if (t.op === 'LINE' && t.label && String(t.label).trim())
      if (!out.includes(t.label)) out.push(t.label);
  }
  return out;
}

/**
 * A menu's keys that lead to a screen with named lines.
 * @param {object} exec - the decoded script
 * @param {string} menuName - the menu proc
 * @param {IpoMenuItem[]} items - the menu's keys
 * @returns {Array<{nr: number, shift: boolean, screen: string, lines: number}>}
 */
function ipoSelectableKeys(exec, menuName, items) {
  const toks = exec && exec.procs && exec.procs[menuName];
  if (!Array.isArray(toks)) return [];
  const byid = exec.byid || {};
  const out = [];
  for (const it of items || []) {
    let screen = null;
    for (let j = it.start; j < it.end; j++) {
      if (toks[j].op === 'call' && toks[j].name === 'setscreen') {
        const a = ipoSetscreenArgs(toks, j, byid);
        if (a) screen = a.screen;
      }
    }
    if (!screen) continue;
    const lines = ipoScreenLineNames(exec, screen).length;
    if (lines) out.push({ nr: it.nr, shift: !!it.shift, screen, lines });
  }
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    IPO_SHIFT_BASE,
    ipoSelectableKeys,
    ipoMenuItems,
    ipoPrologueEnd,
    ipoScreenForMenu,
    ipoScreenComponents,
    ipoScreenLineNames,
  };
}
