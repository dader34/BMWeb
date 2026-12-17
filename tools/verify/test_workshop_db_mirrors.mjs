// The Workshop database reader moves to the next mirror when its mirror refuses a read.
import { readFileSync } from 'node:fs';
const src = readFileSync(
  new URL('../../app/renderer/workshop/main.mjs', import.meta.url),
  'utf8'
);
const start = src.indexOf('function lazyFile(');
let depth = 0,
  end = src.indexOf('{', start);
for (let i = end; i < src.length; i++) {
  if (src[i] === '{') depth++;
  else if (src[i] === '}' && --depth === 0) {
    end = i + 1;
    break;
  }
}
const body = src.slice(start, end);
const file = new Uint8Array(1 << 20).map((_, i) => i % 251);
let refuse = false,
  asks = [];
class XMLHttpRequest {
  open(m, u) {
    this.u = u;
  }
  setRequestHeader(k, v) {
    this.range = v;
  }
  overrideMimeType() {}
  getResponseHeader() {
    return `bytes 0-0/${file.length}`;
  }
  send() {
    asks.push(this.u);
    if (this.u.startsWith('https://a/') && refuse) {
      this.status = 429;
      this.responseText = '';
      return;
    }
    const [, f, t] = /bytes=(\d+)-(\d+)/.exec(this.range);
    this.status = 206;
    this.responseURL = this.u;
    this.responseText = Array.from(file.slice(+f, +t + 1), (c) =>
      String.fromCharCode(c)
    ).join('');
  }
}
const node = {};
const FS = {
  mkdirTree() {},
  writeFile() {},
  lookupPath: () => ({ node }),
  ErrnoError: Error,
};
const make = new Function(
  'XMLHttpRequest',
  'dbStats',
  'deliver',
  'seeded',
  'kept',
  'tracing',
  'pieceLog',
  'sources',
  'warmFill',
  'prefetched',
  'inflate',
  'innerPages',
  'DB_PIECE',
  'DB_KEPT',
  'DB_RUN',
  body + '; return lazyFile;'
);
const lazyFile = make(
  XMLHttpRequest,
  {},
  () => {},
  new Map(),
  new Map(),
  null,
  [],
  new Map(),
  () => false,
  () => null,
  (x) => x,
  new Map(),
  1 << 18,
  2048,
  64
);
lazyFile(FS, '/c/db/x.sqlite', ['https://a/x.sqlite', 'https://b/x.sqlite']);
const read = (pos, n) => {
  const b = new Uint8Array(n);
  node.stream_ops.read(null, b, 0, n, pos);
  return b;
};
const ok = (c, m) => {
  console.log((c ? 'ok   ' : 'FAIL ') + m);
  if (!c) process.exitCode = 1;
};
ok(
  read(10, 4).join() === file.slice(10, 14).join(),
  'reads from the first mirror'
);
refuse = true;
asks = [];
const b = read(600000, 8);
ok(
  b.join() === file.slice(600000, 600008).join(),
  'a refused read is answered by the next mirror'
);
ok(
  asks.some((u) => u.startsWith('https://b/')),
  'the next mirror was asked'
);
asks = [];
read(900000, 8);
ok(
  asks.every((u) => u.startsWith('https://b/')),
  'later reads stay on the mirror that answered'
);
