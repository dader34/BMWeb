// Load a folder of the renderer's classic scripts into the global scope in
// index.html order, as the page does, and return the union of their exports.
//
//   const { IpoVm, FeedHost } = loadClassic('core/ipovm/');
//
// Set the browser globals the scripts need first. Load each prefix once per
// process.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RENDERER = path.join(__dirname, '..', '..', '..', 'app', 'renderer');

/**
 * The renderer scripts index.html loads under a path prefix, in load order.
 * @param {string} prefix - e.g. 'core/ipovm/'
 * @returns {string[]} paths relative to app/renderer
 */
function rendererScripts(prefix) {
  const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
  return [...html.matchAll(/<script src="([^"]+)"><\/script>/g)]
    .map((m) => m[1])
    .filter((s) => s.startsWith(prefix));
}

/**
 * Evaluate the pieces under a prefix in the global scope.
 * @param {string} prefix - e.g. 'core/ipovm/'
 * @returns {Record<string, *>} the union of the pieces' module.exports
 */
function loadClassic(prefix) {
  const srcs = rendererScripts(prefix);
  if (!srcs.length)
    throw new Error(`no <script> under ${prefix} in index.html`);
  const body = srcs
    .map(
      (rel) =>
        `\n;/* ==== ${rel} ==== */\n` +
        fs.readFileSync(path.join(RENDERER, rel), 'utf8') +
        '\n'
    )
    .join('');
  // a global `module` merges every piece's module.exports
  const collected = {};
  const collector = {
    get exports() {
      return collected;
    },
    set exports(v) {
      Object.assign(collected, v);
    },
  };
  const had = Object.prototype.hasOwnProperty.call(global, 'module');
  const prev = global.module;
  global.module = collector;
  try {
    vm.runInThisContext(body, { filename: `${prefix}*` });
  } finally {
    if (had) global.module = prev;
    else delete global.module;
  }
  return collected;
}

module.exports = { rendererScripts, loadClassic };
