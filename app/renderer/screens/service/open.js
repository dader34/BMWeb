/**
 * @file Runs a service function: opens the module's menu and presses the
 * task's key through the normal module view, so write confirmations still
 * apply.
 *
 * - The key is pressed by caption, since the variant's menu may differ;
 *   if the caption is not on the menu, nothing is pressed.
 */

/* exported serviceHitRoute, serviceRunHit */

/**
 * A hit's deep-link route without the '#'.
 * @param {ServiceHit} hit
 * @param {string} chassis
 * @returns {string|null} null when it cannot be opened
 */
function serviceHitRoute(hit, chassis) {
  const cid = String(chassis || '').toUpperCase();
  if (!cid || !hit || !hit.sgbd || !hit.menu) return null;
  const parts = [
    'car',
    cid,
    encodeURIComponent(hit.sgbd),
    encodeURIComponent(hit.menu),
  ];
  if (hit.screen) parts.push(encodeURIComponent(hit.screen));
  return parts.join('/');
}

/**
 * Open the task's menu and press its key.
 * Never via the URL hash, so a shared link cannot press a key.
 * @param {ServiceHit} hit
 * @param {string} chassis
 * @returns {boolean} false when it cannot be opened
 */
function serviceRunHit(hit, chassis) {
  const cid = String(chassis || '').toUpperCase();
  if (!hit || !hit.sgbd || !hit.menu || !cid) return false;
  if (typeof serviceOpenModule !== 'function') return false;
  serviceOpenModule(cid, hit.sgbd, hit.menu, hit.screen || null, hit.label);
  return true;
}

/**
 * Open a module at a menu, optionally pressing a key by caption.
 * @param {string} chassisId - upper-case
 * @param {string} sgbd
 * @param {string|null} menu
 * @param {string|null} screen
 * @param {string|null} pressLabel - caption of the key to press
 * @returns {Promise<void>}
 */
async function serviceOpenModule(chassisId, sgbd, menu, screen, pressLabel) {
  const want = String(sgbd).toLowerCase();
  // Exact caption match only.
  const press = pressLabel
    ? new RegExp(
        `^${String(pressLabel)
          .trim()
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
        'i'
      )
    : null;
  if (want === String(chassisId).toLowerCase()) {
    if (typeof showVehicleScript === 'function')
      return showVehicleScript(chassisId, menu, screen, press);
    return;
  }
  const ch =
    typeof tryApi === 'function'
      ? await tryApi(
          `/api/chassis/${chassisId}`,
          null,
          view,
          `failed to load ${typeof dispChassis === 'function' ? dispChassis(chassisId) : chassisId}`
        )
      : null;
  if (!ch) return;
  for (const sec of ch.sections || []) {
    const ecu = (sec.ecus || []).find(
      (e) => String(e.sgbd).toLowerCase() === want
    );
    if (ecu && typeof showEcu === 'function')
      return showEcu(chassisId, sec.name, ecu, menu, screen, press);
  }
  // Module not in this chassis config: show the module list.
  if (typeof sbLeft !== 'undefined' && sbLeft)
    sbLeft.textContent = `${sgbd} not in ${typeof dispChassis === 'function' ? dispChassis(chassisId) : chassisId}`;
  if (typeof backToModules === 'function') return backToModules(chassisId);
}

if (typeof window !== 'undefined') {
  window.serviceOpenModule = serviceOpenModule;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { serviceHitRoute, serviceRunHit, serviceOpenModule };
}
