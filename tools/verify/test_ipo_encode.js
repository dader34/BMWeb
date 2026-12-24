// Checks the .IPO writer re-encodes shipped .IPOs byte for byte and compiled sources parse in the Python reader.
// FULL=1 checks every .IPO instead of a sample; skips without vendor/.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SGDAT = path.join(ROOT, 'vendor', 'EC-APPS', 'INPA', 'SGDAT');

let passed = 0;
const ok = (what) => {
  passed++;
  if (process.env.V) console.log('  ok', what);
};

if (!fs.existsSync(SGDAT)) {
  console.log('test_ipo_encode: no vendor/EC-APPS tree, skipped');
  process.exit(0);
}

global.window = global;
const { loadClassic } = require('./lib/load_classic.js');
const F = loadClassic('core/ipofile/');

// ---- 1. pool literals, both dialects ----
{
  /**
   * One pool entry's bytes, as hex.
   * @param {Array} e [typeLetter, value]
   * @param {number} verHi container major version
   * @returns {string}
   */
  const pool = (e, verHi) => {
    const w = new F.IpofWriter();
    F.ipofWritePoolEntry(w, e, F.ipofVtTable(verHi || 5), 0);
    return Buffer.from(w.bytes()).toString('hex');
  };
  assert.equal(pool(['b', 1]), '0101', 'a v5 bool is 01 then its byte');
  assert.equal(pool(['y', 0xab]), '02ab', 'a v5 byte is 02 then its byte');
  assert.equal(pool(['i', 0x1234]), '033412', 'a v5 int is 03 then a LE u16');
  assert.equal(
    pool(['l', 0x89abcdef]),
    '04efcdab89',
    'a v5 long is 04 then a LE u32'
  );
  assert.equal(
    pool(['d', 1.5]),
    '05000000000000f83f',
    'a v5 real is 05 then a LE float64'
  );
  assert.equal(
    pool(['s', 'AB']),
    '0641420a',
    'a v5 string is 06, its bytes, then the separator'
  );
  // v1.x numbers the types differently
  assert.equal(pool(['s', 'AB'], 1), '0441420a', 'a v1 string is 04');
  assert.equal(pool(['i', 0x1234], 1), '023412', 'a v1 int is 02');
  ok('every literal type encodes to its documented bytes, in both dialects');

  // text is Latin-1; anything else is refused
  assert.equal(
    pool(['s', 'Zurück']),
    '065a7572fc636b0a',
    'a Latin-1 caption keeps its high bytes'
  );
  assert.throws(
    () => pool(['s', '€']),
    /Latin-1/,
    'a character the container cannot store is an error, not a replacement'
  );
  ok('text is Latin-1, and what will not fit is refused');

  // an int past 16 bits widens to a long
  const wide = F.ipofPoolFromTokens({
    procs: { p: [{ op: 'const', n: 0, t: 'i', v: 65536 }] },
  });
  assert.deepStrictEqual(
    wide[0],
    ['l', 65536],
    'an int literal past 16 bits is widened to a long, not wrapped'
  );
  assert.throws(
    () => pool(['i', 65536]),
    /16-bit int/,
    'and encoding one as an int directly is refused'
  );
  ok('an out-of-range int is widened rather than silently truncated');
}

// ---- 2. instruction words and inline headers ----
{
  /**
   * One token's bytes, as hex.
   * @param {Object} t
   * @param {number} [base] block base for jumps
   * @returns {string}
   */
  const tok = (t, base) => {
    const w = new F.IpofWriter();
    F.ipofEncodeToken(w, t, base || 0, 'test');
    return Buffer.from(w.bytes()).toString('hex');
  };
  assert.equal(tok({ op: 'const', n: 5 }), '01010500', 'const is 01 01');
  assert.equal(tok({ op: 'var', n: 5, sc: 2 }), '01020500', 'a local read');
  assert.equal(
    tok({ op: 'var', n: 5, sc: 2, ref: true }),
    '03020500',
    'a read THROUGH a reference param is 03, not 01'
  );
  assert.equal(tok({ op: 'store', n: 5, sc: 0 }), '06000500', 'a global store');
  assert.equal(
    tok({ op: 'store', n: 5, sc: 0, ref: true }),
    '07000500',
    'a store through a reference is 07'
  );
  assert.equal(tok({ op: 'ret' }), '0e000000', 'ret');
  assert.equal(tok({ op: 'endproc' }), '0d000000', 'endproc');
  assert.equal(tok({ op: 'call', n: 0x48 }), '0c814800', 'a builtin call');
  assert.equal(tok({ op: 'calluser', n: 3 }), '0c800300', 'a user call');
  assert.equal(tok({ op: 'dllcall', n: 3 }), '0d010300', 'a dll call');
  // jump targets: byte offset in the exec, dword index from the block in the file
  assert.equal(
    tok({ op: 'jump', to: 12 }, 0),
    '0a000300',
    'a jump to byte 12 of its block is dword 3'
  );
  assert.equal(
    tok({ op: 'jfalse', to: 12 }, 0),
    '0b000300',
    'a conditional jump is 0b'
  );
  assert.throws(
    () => tok({ op: 'jump', to: 13 }, 0),
    /dword offset/,
    'a target that is not a whole dword is an error, not a rounded guess'
  );
  ok('every instruction token encodes to its documented word');

  // a state label is inline: `%NAME \n <u32 index> 0a`
  assert.equal(
    tok({ op: 'state', name: '%A', index: 1 }),
    '25410a010000000a',
    'a state label carries its name and index inline'
  );
  ok('a state label keeps its inline shape');
}

// ---- 3. a proc splits into container blocks ----
// each menu ITEM is its own block in the file
{
  const parts = F.ipofSplitSections([
    { op: 'block', dwords: 1 },
    { op: 'ITEM', nr: 1, label: 'Info', dwords: 2 },
    { op: 'ret' },
    { op: 'ITEM', nr: 2, label: 'Ende', dwords: 1 },
    { op: 'endproc' },
  ]);
  assert.equal(parts.length, 3, 'a proc with two ITEMs is three blocks');
  assert.equal(parts[0].head, null, 'the first piece is the proc itself');
  assert.equal(parts[1].head.label, 'Info', 'each ITEM heads its own block');
  assert.deepStrictEqual(
    parts[2].toks.map((t) => t.op),
    ['endproc'],
    "an ITEM's block holds the tokens that follow it"
  );
  // sub-block types: SCREENFUNC then LINEFUNCs; MENUITEMFUNC; STATEFUNC
  assert.equal(F.ipofSubBlockType(0x01, 0), 0x21, "a screen's first is 21");
  assert.equal(F.ipofSubBlockType(0x01, 1), 0x22, 'its later ones are 22');
  assert.equal(F.ipofSubBlockType(0x02, 0), 0x24, "a menu's are 24");
  assert.equal(F.ipofSubBlockType(0x03, 0), 0x25, "a machine's are 25");
  ok('a proc splits into the blocks the container stores it as');
}

// ---- 4. the corpus, byte for byte ----
{
  const all = fs
    .readdirSync(SGDAT)
    .filter((f) => /\.ipo$/i.test(f))
    .sort();
  assert.ok(all.length > 100, `the vendor tree ships scripts (${all.length})`);
  const full = process.env.FULL === '1';
  // stride so the sample spans the dialects
  const stride = full ? 1 : Math.ceil(all.length / 200);
  const picked = all.filter((_, i) => i % stride === 0);
  let exact = 0;
  const undecodable = [];
  const mismatched = [];
  for (const name of picked) {
    const file = path.join(SGDAT, name);
    const data = new Uint8Array(fs.readFileSync(file));
    let exec;
    try {
      exec = F.ipofDecodeExec(data, name);
    } catch (err) {
      // reader limits; see section 5
      undecodable.push(`${name}: ${err.message}`);
      continue;
    }
    const back = F.ipofEncode(exec);
    if (Buffer.compare(Buffer.from(back), Buffer.from(data)) === 0) exact++;
    else mismatched.push(`${name} (${data.length} in, ${back.length} out)`);
  }
  assert.deepStrictEqual(
    mismatched,
    [],
    'every script the reader accepts must re-encode to its own bytes'
  );
  assert.ok(
    exact > picked.length * 0.99,
    `nearly every sampled script round-trips (${exact}/${picked.length})`
  );
  ok(
    `${exact} of ${picked.length} sampled scripts re-encode byte for byte` +
      (undecodable.length ? `, ${undecodable.length} the reader declines` : '')
  );
  if (process.env.V && undecodable.length)
    for (const u of undecodable) console.log('     declined:', u);
}

// ---- 5. files the reader declines ----
{
  /**
   * Whether the container reader accepts a file and re-writes it exactly.
   * @param {string} name file name in SGDAT
   * @returns {{container: boolean, exact: boolean}}
   */
  const container = (name) => {
    const file = path.join(SGDAT, name);
    if (!fs.existsSync(file)) return null;
    const data = new Uint8Array(fs.readFileSync(file));
    const c = F.ipofReadContainer(data);
    if (!c) return { container: false, exact: false };
    const back = F.ipofEncode({ container: c });
    return {
      container: true,
      exact: Buffer.compare(Buffer.from(back), Buffer.from(data)) === 0,
    };
  };
  // ELV has no constant pool, so the token scan declines it
  const elv = container('ELV.IPO');
  if (elv) {
    assert.ok(elv.container, 'ELV.IPO is a well-formed container');
    assert.ok(elv.exact, 'and it re-writes byte for byte');
    ok('a pool-less library still round-trips through the container path');
  }
  // a byte-shifted (0x20) dialect, out of scope
  for (const name of ['QU_TEST.IPO', 'IDQUICK.IPO', 'FSQUICK.IPO']) {
    const r = container(name);
    if (r)
      assert.ok(
        !r.container,
        `${name} is the byte-shifted dialect, correctly declined`
      );
  }
  ok('the byte-shifted dialect is declined rather than mis-written');
}

// ---- 6. a compiled source decodes here and in the Python reader ----
{
  /**
   * The decompiled source of one .IPO, or null without python3.
   * @param {string} stem
   * @returns {string|null}
   */
  const decompile = (stem) => {
    try {
      return execFileSync(
        'python3',
        [path.join(ROOT, 'tools', 'decompile', 'ipo_source.py'), stem],
        {
          cwd: ROOT,
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'ignore'],
        }
      );
    } catch (err) {
      void err;
      return null;
    }
  };
  const src = decompile('MUST_EXX');
  if (src === null) {
    console.log('  (python3 / ipo_source.py unavailable, sections 6 skipped)');
  } else {
    const files = {};
    for (const f of fs.readdirSync(SGDAT)) {
      if (/\.(h|src)$/i.test(f))
        files[f] = fs.readFileSync(path.join(SGDAT, f), 'latin1');
    }
    const r = F.ipofCompileSource(src, { name: 'MUST_EXX', files });
    assert.ok(
      r.ok,
      `the decompiled source compiles: ${JSON.stringify(r.errors)}`
    );
    const bytes = F.ipofEncode(r.exec);
    assert.ok(bytes.length > 1000, 'the encoded script has real content');

    const again = F.ipofDecodeExec(bytes, 'MUST_EXX');
    const names = Object.keys(r.exec.procs);
    assert.equal(
      Object.keys(again.procs).length,
      names.length,
      'every proc compiled in comes back out'
    );
    for (const n of names)
      assert.ok(again.procs[n], `the proc "${n}" survives the round trip`);
    // constants keep their values (an int may come back as a long)
    // the last proc reads on into the global types, so count only its own tokens
    const consts = (procs) =>
      Object.keys(procs)
        .sort()
        .flatMap((n) =>
          procs[n]
            .slice(0, r.exec.procs[n].length)
            .filter((t) => t.op === 'const')
            .map((t) => String(t.v))
        );
    assert.deepStrictEqual(
      consts(again.procs),
      consts(r.exec.procs),
      'every literal survives the pool round trip, in order and by value'
    );
    ok(`a compiled source encodes to ${bytes.length} bytes and decodes back`);

    // the independent Python reader
    const tmp = path.join(
      fs.mkdtempSync(path.join(require('os').tmpdir(), 'ipoenc-')),
      'OUT.IPO'
    );
    fs.writeFileSync(tmp, Buffer.from(bytes));
    let listing = null;
    try {
      listing = execFileSync(
        'python3',
        [
          path.join(ROOT, 'tools', 'decompile', 'ipo_compile.py'),
          '--disasm',
          tmp,
        ],
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
      );
    } catch (err) {
      assert.fail(`the Python reader cannot parse the encoded file: ${err}`);
    }
    assert.match(listing, /^\.version 5 0$/m, 'it reports the v5.0 header');
    assert.match(listing, /\.magic "TEST-Infotext"/, 'and the magic');
    assert.match(
      listing,
      /\.block function id=\d+ flags=0 marker=0 name="chr"/,
      'and finds the functions by name'
    );
    // the Python codec re-writes it unchanged
    const codec = execFileSync(
      'python3',
      [path.join(ROOT, 'tools', 'decompile', 'ipo_codec.py'), tmp],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    );
    assert.match(
      codec,
      /round-trip=OK/,
      'the Python codec re-writes our file unchanged'
    );
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
    ok(
      'an independent reader parses the encoded file and agrees on its blocks'
    );
  }
}

console.log(`test_ipo_encode: ${passed} checks passed`);
