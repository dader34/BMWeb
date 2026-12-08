/**
 * @file The assembled `VehicleIdentity` API. Loads last in the browser; under
 * node it requires the other pieces.
 */

(function (root) {
  'use strict';

  const VI = root.VehicleIdentity || (root.VehicleIdentity = {});
  if (typeof require === 'function' && !VI.saCodesFromZcs) {
    for (const piece of [
      './tables.js',
      './zcs.js',
      './fa.js',
      './sa-names.js',
    ]) {
      Object.assign(VI, require(piece));
    }
  }
  root.VehicleIdentity = VI;
  if (typeof module !== 'undefined' && module.exports) module.exports = VI;
})(typeof window !== 'undefined' ? window : this);
