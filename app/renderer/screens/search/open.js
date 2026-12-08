/**
 * @file Opens a search result via its deep link
 * (#car/<CHASSIS>/<SGBD>/<MENU>/<SCREEN>). A link only lands on the screen;
 * it never presses a key.
 */

/* exported searchHitRoute, searchOpenHit */

/**
 * A hit's deep-link route without the '#'.
 * @param {SearchHit} hit
 * @param {string} chassis - the group the row is under
 * @returns {string|null} null when no chassis
 */
function searchHitRoute(hit, chassis) {
  const cid = String(chassis || '').toUpperCase();
  if (!cid || !hit || !hit.module || !hit.module.sgbd) return null;
  const parts = ['car', cid, encodeURIComponent(hit.module.sgbd)];
  const e = hit.entry;
  const menu = e.t === 'k' ? e.m : null;
  const screen = e.s || null;
  if (menu) {
    parts.push(encodeURIComponent(menu));
    if (screen) parts.push(encodeURIComponent(screen));
  } else if (screen) {
    // Empty menu slot keeps the entry menu.
    parts.push('', encodeURIComponent(screen));
  }
  return parts.join('/');
}

/**
 * Open a result by setting the hash.
 * @param {SearchHit} hit
 * @param {string} chassis
 * @returns {boolean} false when the hit has no route
 */
function searchOpenHit(hit, chassis) {
  const route = searchHitRoute(hit, chassis);
  if (!route) return false;
  location.hash = '#' + route;
  return true;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { searchHitRoute, searchOpenHit };
}
