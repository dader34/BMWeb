// The Workshop database reader moves to the next mirror when its mirror refuses a read.
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { inflate } from '../../app/renderer/workshop/inflate.mjs';
const src = readFileSync(
  new URL(
    process.env.WORKSHOP_MAIN || '../../app/renderer/workshop/main.mjs',
    import.meta.url
  ),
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
let node = {};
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

// a packed file behind short-lived addresses, on a mirror that can lose its connection
const PIECE = 1 << 18;
const plain = new Uint8Array(3 * PIECE + 100).map((_, i) => (i >> 10) % 7);
const packed = [0, 1, 2, 3].map((i) =>
  deflateRawSync(plain.subarray(i * PIECE, (i + 1) * PIECE))
);
const head = Buffer.alloc(20 + 8 * 5);
head.writeBigUInt64LE(BigInt(plain.length), 8);
head.writeUInt32LE(4, 16);
let at = head.length;
packed.forEach((p, i) => {
  head.writeBigUInt64LE(BigInt(at), 20 + 8 * i);
  at += p.length;
});
head.writeBigUInt64LE(BigInt(at), 20 + 8 * 4);
const pgz = Buffer.concat([head, ...packed]);
let lease = 1,
  offline = false;
class PackedRequest extends XMLHttpRequest {
  getResponseHeader() {
    return `bytes 0-0/${pgz.length}`;
  }
  send() {
    if (offline && this.u.startsWith('https://a/'))
      throw new Error('NetworkError');
    const old = /lease=(\d+)/.exec(this.u);
    if (old && Number(old[1]) !== lease) {
      this.status = 403;
      return;
    }
    const [, f, t] = /bytes=(\d+)-(\d+)/.exec(this.range);
    this.status = 206;
    this.responseURL = `${this.u.split('?')[0]}?lease=${lease}`;
    this.responseText = pgz.subarray(+f, +t + 1).toString('latin1');
  }
}
const openPacked = () => {
  node = {};
  make(
    PackedRequest,
    {},
    () => {},
    new Map(),
    new Map(),
    null,
    [],
    new Map(),
    () => false,
    () => null,
    inflate,
    new Map(),
    PIECE,
    2048,
    64
  )(FS, '/c/db/y.sqlite', ['https://a/y.pgz', 'https://b/y.pgz']);
};
const last = 3 * PIECE + 50;
const same = (b, pos) =>
  b.join() === plain.slice(pos, pos + b.length).join() && b.length > 0;
openPacked();
read(0, 8);
lease++;
read(PIECE, 8);
ok(
  same(read(last, 8), last),
  'the end of a packed file still reads after its address has run out'
);
openPacked();
read(0, 8);
offline = true;
let far = null;
try {
  far = read(2 * PIECE, 8);
} catch {
  /* reported below */
}
ok(
  far && same(far, 2 * PIECE),
  'a mirror that lost its connection gives way to the next'
);
