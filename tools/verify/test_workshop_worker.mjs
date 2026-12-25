// The Workshop's worker side: messages reach the page, answers match their requests, a full disk is no error, and inflate agrees with zlib.
import { readFileSync } from 'node:fs';
import { constants, deflateRawSync } from 'node:zlib';
import { inflate } from '../../app/renderer/workshop/inflate.mjs';

const ok = (c, m) => {
  process.stdout.write(`${c ? 'ok   ' : 'FAIL '}${m}\n`);
  if (!c) process.exitCode = 1;
};

const src = readFileSync(
  new URL(
    process.env.WORKSHOP_MAIN || '../../app/renderer/workshop/main.mjs',
    import.meta.url
  ),
  'utf8'
);
// the script up to where the program starts, as a worker would run it
const body = src
  .slice(0, src.indexOf('try {\n  await started;'))
  .replace(/^import .*$/gm, '')
  .replace(/^export /gm, '')
  .replaceAll('import.meta.url', "'http://localhost/workshop/main.mjs'");
const posted = [];
const pageConsole = { ...console };
const self = {};
const worker = new Function(
  'postMessage',
  'self',
  'navigator',
  `let onmessage; ${body}; return { get onmessage() { return onmessage; }, keepPieces };`
)((m) => posted.push(m), self, {
  storage: { getDirectory: async () => folder },
});
Object.assign(console, pageConsole);

let first = null;
try {
  globalThis.istaShow('[]');
  first = posted[0];
} catch {
  /* reported below */
}
ok(first && first.show === '[]', 'a message from the worker reaches the page');

// the page's answers, as draw.mjs writes them
const answer = new SharedArrayBuffer(4096);
const a32 = new Int32Array(answer);
const write = (json, id) => {
  const bytes = new TextEncoder().encode(json);
  new Uint8Array(answer).set(bytes, 12);
  Atomics.store(a32, 1, bytes.length);
  Atomics.store(a32, 2, id);
  Atomics.add(a32, 0, 1);
};
if (first) {
  worker.onmessage({
    data: { queue: new SharedArrayBuffer(4096), answer, stored: [] },
  });
  const push = posted.push.bind(posted);
  // both the late answer to an earlier job and this job's own arrive
  posted.push = (m) => {
    if (m.job) {
      write('"late"', m.job.id - 1);
      write('"mine"', m.job.id);
    }
    return push(m);
  };
  ok(
    globalThis.istaJob('d_motor', 'IDENT', '') === '"mine"',
    'a job gets its own answer'
  );
  const wait = Atomics.wait;
  let waits = 0;
  // the late answer is there at once, the right one comes during the wait
  posted.push = (m) => {
    if (m.job) {
      write('"late"', m.job.id - 1);
      Atomics.wait = () => {
        waits++;
        write('"mine"', m.job.id);
        return 'ok';
      };
    }
    return push(m);
  };
  const got = globalThis.istaJob('d_motor', 'IDENT', '');
  Atomics.wait = wait;
  ok(
    got === '"mine"' && waits === 1,
    'a late answer to an earlier job is passed over'
  );
}

// storage that is full: the piece is not kept, and nothing fails
const file = (writes) => ({
  createSyncAccessHandle: async () => ({
    getSize: () => 0,
    read: () => 0,
    write: writes,
  }),
});
const folder = {
  getDirectoryHandle: async () => ({
    getFileHandle: async () =>
      file(() => {
        throw new Error('QuotaExceededError');
      }),
  }),
};
const store = await worker.keepPieces('f', 'x');
let threw = false;
try {
  store.put(3, new Uint8Array(4));
} catch {
  threw = true;
}
ok(
  !threw && !store.has(3),
  'a piece that cannot be kept is not an error, nor listed'
);

// inflate against zlib
let wrong = 0,
  cases = 0;
for (const size of [0, 1, 2, 100, 65535, 65536, 262144])
  for (const make of [
    () => 0,
    (i) => (i * i * 7919) % 251,
    (i) => ((i >> 3) * 31) & 63,
  ]) {
    const plain = Uint8Array.from({ length: size }, (_, i) => make(i));
    for (const o of [
      { level: 0 },
      { level: 1 },
      { level: 9 },
      { strategy: constants.Z_FIXED },
      { strategy: constants.Z_HUFFMAN_ONLY },
    ]) {
      cases++;
      const out = inflate(deflateRawSync(plain, o), size);
      if (Buffer.compare(Buffer.from(out), Buffer.from(plain))) wrong++;
    }
  }
ok(!wrong, `inflate gives zlib's bytes (${cases} cases)`);
const refuses = (data, size) => {
  try {
    inflate(data, size);
    return false;
  } catch {
    return true;
  }
};
const noise = Uint8Array.from({ length: 1000 }, (_, i) => (i * i) % 251);
const stored = deflateRawSync(noise, { level: 0 });
ok(refuses(stored.subarray(0, 500), 1000), 'a cut stored block is refused');
ok(
  refuses(deflateRawSync(noise).subarray(0, 200), 1000),
  'cut compressed data is refused'
);
