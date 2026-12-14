// The Scanner program's session files are kept in the browser and put back; the oldest session goes first.
const assert = require('assert');

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
};
const {
  Win32Files,
} = require('../../app/renderer/screens/scanner/win32/files.js');
const {
  scannerProgramKeepFiles,
} = require('../../app/renderer/screens/scanner/scanner-program.js');

const ok = (what) => console.log(`  ok    ${what}`);
const KEY = 'bmweb-scanner-program-files-v1';
const disk = () => {
  const f = new Win32Files();
  f.mkdir('C:\\BMWScan140');
  return f;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const put = (f, keep, path, data) => {
  f.mkdir(path.slice(0, path.lastIndexOf('\\')));
  f.writeFile(path, data);
  keep(path);
};

(async () => {
  let f = disk();
  let keep = scannerProgramKeepFiles(f);
  const dump = Uint8Array.from({ length: 1024 }, (_, i) => i & 0xff);
  put(f, keep, 'C:\\BMWScan140\\12-14-2026_1\\IKE_eep.bin', dump);
  put(f, keep, 'C:\\BMWScan140\\bmwscan.ini', new Uint8Array(4));
  put(f, keep, 'C:\\TEMP\\x.bin', new Uint8Array(4));
  await wait(400);
  assert.deepStrictEqual(Object.keys(JSON.parse(store.get(KEY))), [
    'C:\\BMWScan140\\12-14-2026_1\\IKE_eep.bin',
  ]);
  ok('only files in a session folder are kept');

  f = disk();
  scannerProgramKeepFiles(f);
  assert.deepStrictEqual(
    Array.from(f.readFile('C:\\BMWScan140\\12-14-2026_1\\IKE_eep.bin')),
    Array.from(dump)
  );
  ok('a new start finds the kept file, byte for byte');

  f = disk();
  keep = scannerProgramKeepFiles(f);
  const big = new Uint8Array(190000).fill(0x41);
  for (let n = 2; n <= 10; n++)
    put(f, keep, `C:\\BMWScan140\\session_${n}\\LCM_eep.bin`, big);
  await wait(400);
  const kept = Object.keys(JSON.parse(store.get(KEY)));
  assert.ok(!kept.some((p) => p.includes('12-14-2026_1')));
  assert.ok(kept.some((p) => p.includes('session_10')));
  assert.ok(kept.length < 9);
  ok('the oldest sessions go when the room runs out');

  put(f, keep, 'C:\\BMWScan140\\session_10\\huge.bin', new Uint8Array(300000));
  await wait(400);
  assert.ok(
    !Object.keys(JSON.parse(store.get(KEY))).some((p) => p.endsWith('huge.bin'))
  );
  ok('a file over the limit is not kept');
  console.log('4 passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
