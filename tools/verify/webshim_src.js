// Reads the transport shim's source (core/webshim/) as text, joined in index.html load order.
const fs = require('fs');
const path = require('path');

const RENDERER = path.join(__dirname, '..', '..', 'app', 'renderer');

// piece paths in load order, from index.html
function webshimPieces() {
  const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
  return [
    ...html.matchAll(/<script src="(core\/webshim\/[^"]+)"><\/script>/g),
  ].map((m) => m[1]);
}

// joined source; with `through`, only up to that file
function readWebshimSource(through) {
  let pieces = webshimPieces();
  if (!pieces.length)
    throw new Error('index.html loads no core/webshim/ piece');
  if (through) {
    const last = pieces.indexOf(`core/webshim/${through}`);
    if (last < 0)
      throw new Error(`index.html loads no core/webshim/${through}`);
    pieces = pieces.slice(0, last + 1);
  }
  return pieces
    .map((rel) => fs.readFileSync(path.join(RENDERER, rel), 'utf8'))
    .join('\n');
}

module.exports = { webshimPieces, readWebshimSource };
