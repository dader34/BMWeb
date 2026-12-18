/* exported stopLive */

// The live-data polling loop's timer.

/** @type {ReturnType<typeof setTimeout>|null} */
let liveTimer = null;
/** Bumped on every stop so an in-flight poll knows it is stale. */
let _liveToken = 0;

/**
 * Stop any polling loop; called on every screen change.
 * @returns {void}
 */
function stopLive() {
  _liveToken++;
  if (liveTimer) {
    clearTimeout(liveTimer);
    liveTimer = null;
  }
}
