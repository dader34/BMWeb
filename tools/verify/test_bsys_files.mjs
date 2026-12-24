// B-Sys's files: a series file is read when the browser's storage is full, and a chosen file that cannot be read counts as none chosen.
import assert from 'node:assert';

/** The mirrors, the browser's storage and the runtime's folder interface. */
const web = { full: true, kept: new Map(), fetches: 0, online: true };
const FILE = Uint8Array.from([1, 2, 250, 4]);
Object.assign(globalThis, {
  location: { href: 'http://localhost/bsys/' },
  localStorage: { getItem: () => null, setItem: () => {} },
  fzstd: { decompress: (b) => b },
  caches: {
    open: async () => ({
      match: async (key) => web.kept.get(key)?.clone(),
      put: async (key, response) => {
        if (web.full)
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        web.kept.set(key, response);
      },
    }),
  },
  fetch: async () => {
    web.fetches++;
    if (!web.online) throw new TypeError('offline');
    return new Response(FILE, { status: 206 });
  },
  CheerpJFolder: class {},
  CheerpJFileData: class {
    static S_IFREG = 0x8000;
    static S_IFDIR = 0x4000;
  },
  cheerpjFSMounts: [],
});
// the runtime calls its folder class as a function
globalThis.CheerpJFolder = function () {};

const { mountSeriesData } =
  await import('../../app/renderer/bsys/datafolder.mjs');
const { bridgeNatives } = await import('../../app/renderer/bsys/bridge.mjs');

let state = null;
mountSeriesData(
  '/files/data/psdzdata/',
  { packs: ['p'], tree: { swe: { 'a.xml': [4, 0, 0, 4] } } },
  new Map(),
  (s) => (state = s)
);
const [folder] = globalThis.cheerpjFSMounts;
const read = async () => {
  const f = await new Promise((done) =>
    folder.mountOps.makeFileData(
      { inodeOps: folder.inodeOps },
      '/swe/a.xml',
      'r',
      0,
      0,
      done
    )
  );
  return f && Array.from(f.data);
};

// full storage: the bytes arrive, nothing is kept, the next read fetches again
assert.deepStrictEqual(await read(), Array.from(FILE));
assert.strictEqual(web.kept.size, 0);
assert.deepStrictEqual([state.waiting, state.done, state.total], [0, 1, 1]);
assert.deepStrictEqual(await read(), Array.from(FILE));
assert.strictEqual(web.fetches, 2);
// with room the file is kept and read without the mirrors
web.full = false;
assert.deepStrictEqual(await read(), Array.from(FILE));
assert.strictEqual(web.kept.size, 1);
web.online = false;
assert.deepStrictEqual(await read(), Array.from(FILE));
assert.strictEqual(web.fetches, 3);
// a file no mirror gives is still an error, not an empty file
web.kept.clear();
const { error } = console;
console.error = () => {};
assert.strictEqual(await read(), null);
console.error = error;

// a chosen file's bytes, as Java's signed ones
let input = null;
globalThis.document = { createElement: () => (input = { click() {} }) };
const natives = bridgeNatives;
const pick = async (file) => {
  const name = natives.Java_bmweb_esys_Page_pickFile();
  input.files = file ? [file] : [];
  // a rejection here would leave the program waiting for ever
  await input.onchange();
  return Promise.race([
    name,
    new Promise((r) => setTimeout(r, 100, 'no answer')),
  ]);
};
const chosen = () => {
  const data = new Array(natives.Java_bmweb_esys_Page_pickedSize());
  natives.Java_bmweb_esys_Page_pickedRead(null, data);
  return data;
};
assert.strictEqual(await pick(new File([FILE], 'x.fa')), 'x.fa');
assert.deepStrictEqual(chosen(), [1, 2, -6, 4]);
const unreadable = {
  name: 'gone.fa',
  arrayBuffer: async () => {
    throw new DOMException('', 'NotReadableError');
  },
};
assert.strictEqual(await pick(unreadable), null);
assert.deepStrictEqual(chosen(), []);
assert.strictEqual(await pick(null), null);
assert.strictEqual(await pick(new File([FILE], 'y.fa')), 'y.fa');
assert.deepStrictEqual(chosen(), [1, 2, -6, 4]);

console.log('B-Sys files: all checks passed');
process.exit(0);
