#!/usr/bin/env node
// Checks group SGBDs resolve variants through IDENTIFIKATION in the VM as EDIABAS does; silence yields no variant.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..', '..');

let failures = 0;
function check(what, ok) {
  if (!ok) {
    failures++;
    console.log(`  FAIL  ${what}`);
  } else console.log(`  ok    ${what}`);
}

// generated group data must exist
const GROUPS = path.join(ROOT, 'data', 'groups');
const needed = ['d_00a4.json.gz', 'd_0032.json.gz', 'variants.json'];
const absent = needed.filter((f) => !fs.existsSync(path.join(GROUPS, f)));
if (absent.length) {
  check(
    `data/groups present (missing: ${absent.join(', ')}` +
      ' -- regenerate with tools/export/sgbd_export.py --groups)',
    false
  );
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
}

function loadGroup(name) {
  const gz = fs.readFileSync(path.join(GROUPS, `${name}.json.gz`));
  return JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
}
const variants = JSON.parse(
  fs.readFileSync(path.join(GROUPS, 'variants.json'), 'utf8')
);
check(
  'variants.json carries the ZuordnungsTabelle rows',
  variants.table === 'ZuordnungsTabelle' &&
    Array.isArray(variants.rows) &&
    variants.rows.length > 500
);

// ---- load the VM ----
const { loadBestvm } = require('./load_bestvm.js');
const ctx = { module: { exports: {} }, console };
vm.createContext(ctx);
const { Best2Vm, isWriteJob } = loadBestvm(ctx);

check(
  'isWriteJob classifies IDENTIFIKATION as a read',
  isWriteJob('IDENTIFIKATION') === false
);

// run a group's IDENTIFIKATION against a stub sink, without allowWrites
function runGroup(name, answerFn, opts = {}) {
  const code = loadGroup(name);
  const sends = [];
  const tables = Object.assign({}, code.tables || {});
  if (
    !Object.keys(tables).some(
      (k) => k.toUpperCase() === variants.table.toUpperCase()
    )
  ) {
    tables[variants.table] = variants.rows;
  }
  const machine = new Best2Vm(
    code,
    Object.assign(
      {
        tables,
        extTables: { t_grtb: { [variants.table]: variants.rows } },
        send: (req) => {
          const ans = answerFn(Array.from(req)) || [];
          sends.push(Array.from(req));
          return ans;
        },
      },
      opts
    )
  );
  return { sets: machine.run('IDENTIFIKATION', ''), sends };
}

function varianteOf(sets) {
  for (const s of sets || []) {
    if (typeof s.VARIANTE === 'string' && s.VARIANTE) return s.VARIANTE;
  }
  return null;
}

const A4_IDENT = String([0xa4, 4, 0]);

// ---- d_00a4: MRS4 via byte[9] low nibble 9 ----
// request without checksum; response a full DS2 frame
{
  const ans = [0xa4, 0x0c, 0xa0, 0, 0, 0, 0, 0, 0x00, 0x09, 0, 0x01];
  const r = runGroup('d_00a4', (req) => (String(req) === A4_IDENT ? ans : []));
  check(
    'd_00a4: byte[9] low nibble 9 resolves to MRS4',
    varianteOf(r.sets) === 'MRS4'
  );
  check(
    'd_00a4: one exchange settles the direct-ident path',
    r.sends.length === 1
  );
}

// ---- d_00a4: byte[8] nibble 1 -> ZAE ----
{
  const ans = [0xa4, 0x0c, 0xa0, 0, 0, 0, 0, 0, 0x01, 0x00, 0, 0x01];
  const r = runGroup('d_00a4', (req) => (String(req) === A4_IDENT ? ans : []));
  check(
    'd_00a4: byte[8] low nibble 1 resolves to ZAE',
    varianteOf(r.sets) === 'ZAE'
  );
}

// ---- d_00a4: busy ECU (0xA2 ack, then 0x90 read) ----
{
  const readIdent = String([0xa4, 6, 0x90, 0xff, 0xff]);
  let phase = 0;
  const r = runGroup('d_00a4', (req) => {
    if (String(req) === A4_IDENT) {
      return phase === 0
        ? [0xa4, 0x04, 0xa2, 0x02]
        : [0xa4, 0x0c, 0xa0, 0, 0, 0, 0, 0, 0x00, 0x09, 0, 0x01];
    }
    if (String(req) === readIdent) {
      phase = 1;
      return [0xa4, 0x04, 0xa0, 0x00];
    }
    return [];
  });
  check(
    'd_00a4: the 0xA2-ack + 0x90-read path also lands on MRS4',
    varianteOf(r.sets) === 'MRS4'
  );
}

// ---- d_00a4: 0xA1 busy, at most 5 retries ----
{
  const r = runGroup('d_00a4', (req) =>
    String(req) === A4_IDENT ? [0xa4, 0x04, 0xa1, 0x01] : []
  );
  const identSends = r.sends.filter((s) => String(s) === A4_IDENT).length;
  check(
    'd_00a4: a stuck-busy ECU is retried 5 times then given up on',
    identSends === 6 && varianteOf(r.sets) === null
  );
}

// ---- d_00a4: silence yields no variant ----
{
  const r = runGroup('d_00a4', () => []);
  check(
    'd_00a4: no answer -> no VARIANTE result (not a fake variant)',
    varianteOf(r.sets) === null
  );
}

// ---- d_0032: ZuordnungsTabelle lookup ("32 .2M. 0550" -> GS30) ----
{
  const row = variants.rows.find((x) => x.ADR_VAR_DIAG === '32 .2M. 0550');
  check(
    'variants.json still carries the "32 .2M. 0550" -> GS30 row',
    !!row && row.SGBD === 'GS30'
  );
  const ans = new Array(36).fill(0);
  ans[0] = 0xb8;
  ans[1] = 0xf1;
  ans[2] = 0x32;
  ans[3] = 0x1f;
  ans[4] = 0x5a;
  ans[5] = 0x80;
  ans[14] = 0x05;
  ans[15] = 0x50; // -> "0550"
  ans[16] = 0x32;
  ans[17] = 0x4d; // '2','M' -> ".2M."
  const r = runGroup('d_0032', (req) =>
    String(req) === String([0xb8, 0x32, 0xf1, 2, 0x1a, 0x80]) ? ans : []
  );
  check(
    'd_0032: crafted gearbox ident resolves through ZuordnungsTabelle ' +
      'to GS30',
    varianteOf(r.sets) === 'GS30'
  );
}

// ---- d_0032: an unmatched ident yields XYZ or nothing ----
{
  const ans = new Array(36).fill(0);
  ans[0] = 0xb8;
  ans[1] = 0xf1;
  ans[2] = 0x32;
  ans[3] = 0x1f;
  ans[4] = 0x5a;
  ans[5] = 0x80;
  ans[14] = 0xee;
  ans[15] = 0xee; // key "32 0000 EEEE": no row
  const r = runGroup('d_0032', (req) =>
    String(req) === String([0xb8, 0x32, 0xf1, 2, 0x1a, 0x80]) ? ans : []
  );
  const v = varianteOf(r.sets);
  check(
    'd_0032: an unmatched ident yields the XYZ sentinel or nothing, ' +
      'never a real variant',
    v === null || v === 'XYZ'
  );
}

// ---- tabsetex looks only in the named file ----
{
  const syn = {
    format: 1,
    sgbd: 'syn',
    jobs: { IDENT_TABSETEX: 0 },
    ops: [
      [
        'tabsetex',
        [
          [8, 0],
          [8, 1],
        ],
      ],
      [
        'tabseek',
        [
          [8, 2],
          [8, 3],
        ],
      ],
      [
        'tabget',
        [
          [1, 'S1'],
          [8, 4],
        ],
      ],
      [
        'ergs',
        [
          [8, 5],
          [1, 'S1'],
        ],
      ],
      ['eoj', []],
    ],
    strings: [
      'ZuordnungsTabelle',
      't_grtb',
      'ADR_VAR_DIAG',
      '32 .2M. 0550',
      'SGBD',
      'VARIANTE',
    ],
  };
  const mk = (opts) =>
    new Best2Vm(syn, Object.assign({ send: () => [] }, opts));
  const viaExt = mk({
    extTables: { t_grtb: { ZuordnungsTabelle: variants.rows } },
  }).run('IDENT_TABSETEX', '');
  check(
    'tabsetex reaches ZuordnungsTabelle in the injected t_grtb',
    varianteOf(viaExt) === 'GS30'
  );
  const localOnly = mk({
    tables: { ZuordnungsTabelle: variants.rows }, // present, but LOCAL
  }).run('IDENT_TABSETEX', '');
  check(
    'tabsetex does NOT fall back to local tables (OpTabsetex has none)',
    varianteOf(localOnly) !== 'GS30'
  );
}

// ---- webshim resolver end to end over a stubbed bus ----
{
  const wctx = {
    module: { exports: {} },
    console,
    Date,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Error,
    URLSearchParams,
    TextDecoder,
    Promise,
    JSON,
    Response: class {
      /* unused */
    },
  };
  wctx.window = wctx;
  wctx.self = wctx;
  // serve data/groups/* from disk
  wctx.fflate = {
    gunzipSync: (b) => zlib.gunzipSync(Buffer.from(b)),
    unzipSync: () => {
      throw new Error('not used here');
    },
  };
  wctx.fetch = async (p) => {
    const file = path.join(ROOT, String(p).replace(/^\//, ''));
    if (!fs.existsSync(file)) return { ok: false };
    const bytes = fs.readFileSync(file);
    return {
      ok: true,
      arrayBuffer: async () =>
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ),
      json: async () => JSON.parse(bytes.toString('utf8')),
    };
  };
  vm.createContext(wctx);
  loadBestvm(wctx);
  vm.runInContext(require('./webshim_src').readWebshimSource(), wctx);
  check(
    'webshim exports webResolveVariant on window',
    typeof wctx.window.webResolveVariant === 'function'
  );

  // stub the wire after load: the request arrives with its checksum
  const stubWire = (fn) => {
    wctx.window.webBus.ensureConfig = async () => {};
    wctx.window.webBus.exchangeRaw = async (framed) => fn(framed.slice(0, -1));
  };
  let answer = null;
  let exchanges = 0;
  stubWire(async (out) => {
    exchanges++;
    if (String(out) === String([0xa4, 4, 0]) && answer) return answer;
    const e = new Error('IFH-0009: no answer from ECU (timeout)');
    throw e;
  });

  (async () => {
    answer = [0xa4, 0x0c, 0xa0, 0, 0, 0, 0, 0, 0x00, 0x09, 0, 0x01];
    const v1 = await wctx.window.webResolveVariant('d_00a4');
    check(
      'webResolveVariant resolves d_00a4 -> "mrs4" (lowercased)',
      v1 === 'mrs4'
    );
    const before = exchanges;
    const v2 = await wctx.window.webResolveVariant('d_00a4');
    check(
      'a second resolve is served from the session cache (no exchange)',
      v2 === 'mrs4' && exchanges === before
    );
    answer = null;
    const v3 = await wctx.window.webResolveVariant('d_0032');
    check('webResolveVariant returns null when nothing answers', v3 === null);
    const quiet = exchanges;
    const v3b = await wctx.window.webResolveVariant('d_0032');
    check(
      'a silent group is not probed again within the miss window',
      v3b === null && exchanges === quiet
    );
    const v4 = await wctx.window.webResolveVariant('no_such_group');
    check('webResolveVariant returns null for an unshipped group', v4 === null);

    // ---- a silent probe does not end the resolve: d_0012 tries further telegrams ----
    const tried = [];
    const MS45 = [
      0xb8, 0xf1, 0x12, 0x1f, 0x5a, 0x80, 0x00, 0x00, 0x07, 0x56, 0x13, 0x82,
      0x00, 0x00, 0x00, 0x11, 0x31, 0x43, 0x20, 0x03, 0x09, 0x03, 0x04, 0x00,
      0x0d, 0x91, 0xff, 0xff, 0xff, 0x02, 0x03, 0x01, 0xff, 0xff, 0xff, 0x8c,
    ];
    stubWire(async (out) => {
      const a = Array.from(out);
      tried.push(a.map((b) => b.toString(16).padStart(2, '0')).join(' '));
      // answer only the KWP2000* ident
      if (a[0] === 0xb8 && a[1] === 0x12 && a[3] === 0x02 && a[4] === 0x1a) {
        return MS45;
      }
      const e = new Error('no answer from ECU (timeout)');
      e.ifh = 'IFH-0009';
      throw e;
    });
    const resolving = wctx.window.webResolveVariant('d_0012');
    // queued while the probe runs: it must wait for the whole probe
    await new Promise((r) => setTimeout(r, 0));
    const other = wctx.withBusLock(() => tried.push('another job'));
    const v5 = await resolving;
    await other;
    check(
      'd_0012 walks past its silent DS2 probe and resolves the MS45' +
        ` (tried ${tried.length} telegrams)`,
      v5 === 'ms450ds0'
    );
    check(
      'and it really did have to skip a silent probe first',
      tried.length >= 2 && /^12 04 00/.test(tried[0])
    );
    check(
      "another job's telegrams wait until the probe has finished",
      tried.indexOf('another job') === tried.length - 1
    );

    stubWire(async () => {
      const e = new Error('no answer from ECU (timeout)');
      e.ifh = 'IFH-0009';
      throw e;
    });
    const v6 = await wctx.window.webResolveVariant('d_0070');
    check('an address that answers NOTHING is still absent', v6 === null);

    console.log(
      failures ? `\n${failures} FAILURES` : '\ngroup variant resolution holds'
    );
    process.exit(failures ? 1 : 0);
  })().catch((e) => {
    check(`webshim resolver ran (${e.message})`, false);
    console.log(`\n${failures} FAILURES`);
    process.exit(1);
  });
}
