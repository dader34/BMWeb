// WebKFP's MS45 takeover: keeps WinKFP's jobs, builds the images, pushes once, else sends the kept jobs.
const assert = require('assert');

let n = 0;
const ok = (what) => {
  n++;
  console.log(`  ok    ${what}`);
};

// what WebKFP and the flasher modules provide in the page
Object.assign(globalThis, {
  WINKFP_BLOCK_COUNT: 13,
  WINKFP_BLOCK_ADDR: 17,
  WINKFP_BLOCK_DATA: 21,
  winkfpLe32: (b, at) =>
    (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0,
  winkfpFastWanted: () => true,
  winkfpFastNote: () => {},
  winkfpStatusText: () => {},
  webBus: { port: { device: 'ms45-emu' } },
  ms45Checksums: {
    programProblem: () => null,
    parameterProblem: () => null,
    correctProgramChecksums: (ext) => Uint8Array.from(ext),
    correctParameterChecksums: (cal) => Uint8Array.from(cal),
    signProgram: (ext) => ext,
    signParameters: (cal) => cal,
  },
  oneClick: {},
  triggerWire: { triggerBodyFromBlob: () => new Uint8Array(4) },
  fastFlasherBlob: {},
  fastFlashWire: {},
  fastFlasher: { VERSION: 26 },
  ms45LiveTuneSender: () => () => null,
  ms45Login: async () => true,
  MS45_SGBD: 'ms45',
  webDropSession: () => {},
  webClaimBus: async () => ({ release() {} }),
});
const {
  WinkfpMs45Fast,
} = require('../../app/renderer/screens/webkfp/winkfp-ms45.js');

/** A WinKFP block buffer for `data` at `addr`. */
function block(addr, data) {
  const b = new Uint8Array(21 + data.length);
  b[0] = 1;
  b[13] = data.length & 0xff;
  b[14] = data.length >> 8;
  for (let i = 0; i < 4; i++) b[17 + i] = (addr >>> (8 * i)) & 0xff;
  b.set(data, 21);
  return b;
}

/** A WebKFP stand-in that logs the jobs it sends to the DME. */
function kfp(hw = '0044570') {
  const k = {
    sent: [],
    ms45: null,
    async sendJob(ecu, job, arg) {
      k.sent.push(job);
      if (job === 'HARDWARE_REFERENZ_LESEN')
        return { sets: [{}, { HARDWARE_REFERENZ: hw }] };
      return { sets: [{ JOB_STATUS: 'OKAY' }] };
    },
    async hold() {},
    release() {},
    main: () => null,
  };
  return k;
}

/** Runs WinKFP's job order through the takeover until it hands a job on. */
async function run(k, jobs) {
  const out = [];
  for (const [job, arg] of jobs) {
    if (!k.ms45 && WinkfpMs45Fast.starts('10mds45', job, String(arg)))
      k.ms45 = new WinkfpMs45Fast(k);
    out.push(k.ms45 ? await k.ms45.job('10mds45', job, arg) : null);
  }
  return out;
}

const mpcData = Uint8Array.from([0x11, 0x22, 0x33, 0x44]);
const extData = Uint8Array.from([0xaa, 0xbb]);
const program = [
  ['DIAGNOSE_MODE', 'ECUPM;PC115200'],
  ['SET_PARAMETER', ';115200'],
  ['FLASH_LOESCHEN', block(0, [])],
  ['FLASH_SCHREIBEN_ADRESSE', block(0, [])],
  ['FLASH_SCHREIBEN', block(0x100, mpcData)],
  ['FLASH_SCHREIBEN', block(0x02060100, extData)],
  ['FLASH_SCHREIBEN_ENDE', block(0, [])],
  ['DIAGNOSE_MODE', 'ECUPM;PC9600'],
];

(async () => {
  assert.strictEqual(
    WinkfpMs45Fast.starts('10mds45', 'DIAGNOSE_MODE', 'DEFAULT'),
    false
  );
  assert.strictEqual(
    WinkfpMs45Fast.starts('11mds43', 'DIAGNOSE_MODE', 'ECUPM'),
    false
  );
  ok('only an ECUPM mode job to 10mds45 starts a takeover');

  // the push fails to start: every kept job goes to the DME in WinKFP's order
  let k = kfp();
  oneClick.grantAndFire = async () => {
    throw new Error('no answer');
  };
  let pushedImages = null;
  const images = WinkfpMs45Fast.prototype.images;
  WinkfpMs45Fast.prototype.images = function (src) {
    pushedImages = { ext: src.ext, mpc: src.mpc, area: this.area };
    return images.call(this, src);
  };
  let out = await run(k, program);
  assert.ok(out.slice(0, 7).every((r) => r && r[0] !== null));
  assert.strictEqual(out[7], null);
  assert.deepStrictEqual(k.sent, [
    'HARDWARE_REFERENZ_LESEN',
    'DIAGNOSE_MODE',
    'SET_PARAMETER',
    'FLASH_LOESCHEN',
    'FLASH_SCHREIBEN_ADRESSE',
    'FLASH_SCHREIBEN',
    'FLASH_SCHREIBEN',
    'FLASH_SCHREIBEN_ENDE',
  ]);
  assert.strictEqual(k.ms45, null);
  ok('when the flasher does not start, the kept jobs go to the DME in order');

  assert.strictEqual(pushedImages.area, 'program');
  assert.deepStrictEqual(
    Array.from(pushedImages.mpc.subarray(0x100, 0x104)),
    [0x11, 0x22, 0x33, 0x44]
  );
  assert.deepStrictEqual(
    Array.from(pushedImages.ext.subarray(0x60100, 0x60102)),
    [0xaa, 0xbb]
  );
  assert.strictEqual(pushedImages.ext[0], 0xff);
  ok(
    'blocks at 0x00xxxxxx land in the MPC image, 0x02xxxxxx in the external image'
  );

  // block counts answer as the DME numbers them
  k = kfp();
  out = await run(k, program.slice(0, 6));
  assert.strictEqual(out[4].sets[0].FLASH_SCHREIBEN_ANZAHL, 1);
  assert.strictEqual(out[5].sets[0].FLASH_SCHREIBEN_ANZAHL, 2);
  ok('each block answers with its count since the last address job');

  // WinKFP stops before the end: nothing is pushed
  await assert.rejects(
    k.ms45.job('10mds45', 'DIAGNOSE_MODE', 'DEFAULT'),
    /stopped before the end/
  );
  ok('jobs that stop before the end mark push nothing');

  // other hardware: the stock write takes the kept jobs
  k = kfp('0044450');
  out = await run(k, program.slice(0, 3));
  assert.strictEqual(out[2], null);
  assert.deepStrictEqual(k.sent, [
    'HARDWARE_REFERENZ_LESEN',
    'DIAGNOSE_MODE',
    'SET_PARAMETER',
  ]);
  ok('a DME without MS45 hardware gets the stock write');

  // off the emulator: no takeover
  webBus.port.device = 'kline';
  assert.strictEqual(
    WinkfpMs45Fast.starts('10mds45', 'DIAGNOSE_MODE', 'ECUPM'),
    false
  );
  ok('runs on the MS45 emulator only');

  // the write runs ahead from WinKFP's flash file; the marks wait for its blocks
  webBus.port.device = 'ms45-emu';
  globalThis.kfpDaten = require('../../app/renderer/core/kfp/daten.js');
  const hexLine = (bytes) => {
    const sum = bytes.reduce((a, b) => a + b, 0);
    return `:${[...bytes, -sum & 0xff].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  };
  const calData = [1, 2, 3, 4];
  const hexFile = [
    hexLine([2, 0, 0, 4, 0x02, 0x04]),
    hexLine([4, 0, 0, 0, ...calData]),
    hexLine([0, 0, 0, 1]),
  ].join('\r\n');
  const calJobs = (data) => [
    ['DIAGNOSE_MODE', 'ECUPM;PC115200'],
    ['FLASH_LOESCHEN', block(0x02040000, [])],
    ['FLASH_SCHREIBEN_ADRESSE', block(0x02040000, [])],
    ['FLASH_SCHREIBEN', block(0x02040000, Uint8Array.from(data))],
    ['FLASH_SCHREIBEN_ENDE', block(0x02040000, [])],
    ['DIAGNOSE_MODE', 'ECUPM;PC9600'],
  ];
  const ahead = () => {
    const a = kfp();
    a.flashFiles = ['C:\\DATA\\X.0DA'];
    a.host = { files: { readFile: () => new TextEncoder().encode(hexFile) } };
    return a;
  };
  let marked = [];
  const write = WinkfpMs45Fast.prototype.write;
  const handBack = WinkfpMs45Fast.prototype.handBack;
  WinkfpMs45Fast.prototype.write = async function (src) {
    marked.push([
      'started',
      this.blocks,
      Array.from(src.ext.subarray(0x40000, 0x40004)),
    ]);
    await this.checked;
    marked.push(['marked', this.blocks]);
    return 'written';
  };
  WinkfpMs45Fast.prototype.handBack = async () => marked.push(['back']);

  k = ahead();
  out = await run(k, calJobs(calData));
  assert.deepStrictEqual(marked, [
    ['started', 0, calData],
    ['marked', 1],
    ['back'],
  ]);
  assert.strictEqual(out[5], null);
  ok(
    'the write starts at the erase and is marked valid after the blocks match'
  );

  marked = [];
  k = ahead();
  await assert.rejects(
    run(k, calJobs([1, 2, 3, 5])),
    /differ from its flash file/
  );
  assert.deepStrictEqual(marked, [['started', 0, calData]]);
  ok('blocks that differ from the file leave the DME unmarked');

  marked = [];
  k = ahead();
  await assert.rejects(
    run(k, [...calJobs(calData).slice(0, 4), ['DIAGNOSE_MODE', 'DEFAULT']]),
    /stopped before the end/
  );
  assert.deepStrictEqual(marked, [['started', 0, calData]]);
  ok('an early stop leaves the DME unmarked');
  WinkfpMs45Fast.prototype.write = write;
  WinkfpMs45Fast.prototype.handBack = handBack;

  console.log(`${n} passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
