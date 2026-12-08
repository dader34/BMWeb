#!/usr/bin/env node
/**
 * @file Build the single-file release by running the browser exporter in a
 * Node VM with browser APIs stubbed. Run scripts/build/build-web.sh first.
 *
 *   node tools/export/build_single.js <CHASSIS|all> <outdir> [--faults]
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const [, , which = 'E46', outDir = 'dist-single', ...rest] = process.argv;
const withFaults = rest.includes('--faults');
const withWiring = rest.includes('--wiring');
const ROOT = process.env.BMWEB_DIST || 'dist-web';

if (!fs.existsSync(ROOT)) {
  console.error(`no ${ROOT}/ -- run scripts/build/build-web.sh first`);
  process.exit(1);
}

// paths outside ROOT answer 404
const BASE = path.resolve(ROOT);
/**
 * A fetch() stand-in that serves the built site off disk.
 * @param {string} u - the URL the exporter asked for, relative to the page
 * @returns {Promise<{ok: boolean, status: number, arrayBuffer?: Function,
 *   json?: Function, text?: Function}>} a minimal Response look-alike
 */
const get = async (u) => {
  const rel = String(u)
    .replace(/^FILEBASE\//, '')
    .replace(/^\//, '');
  const p = path.resolve(BASE, path.normalize(rel));
  if (p !== BASE && !p.startsWith(BASE + path.sep)) {
    return { ok: false, status: 404 };
  }
  if (!fs.existsSync(p)) return { ok: false, status: 404 };
  const b = fs.readFileSync(p);
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () =>
      b.buffer.slice(b.byteOffset, b.byteOffset + b.length),
    json: async () => JSON.parse(b.toString()),
    text: async () => b.toString(),
  };
};

/**
 * A fresh VM context holding the exporter with browser APIs stubbed.
 * @returns {{ctx: object, saved: () => Uint8Array|null}} the context and a
 *   getter for the bytes the last Blob captured
 */
function makeContext() {
  let saved = null;
  const ctx = {
    console,
    TextDecoder,
    TextEncoder,
    btoa,
    Uint8Array,
    JSON,
    Error,
    Promise,
    String,
    Object,
    Array,
    RegExp,
    Math,
    setTimeout,
  };
  ctx.window = ctx;
  ctx.fetch = get;
  ctx.webRealFetch = get;
  ctx.Blob = class {
    constructor(parts) {
      saved = parts[0];
    }
  };
  ctx.URL = { createObjectURL: () => 'blob:x', revokeObjectURL() {} };
  ctx.document = {
    createElement: () => ({ click() {}, remove() {} }),
    body: { appendChild() {} },
  };
  ctx.location = {
    href: 'http://x/index.html',
    pathname: '/index.html',
    protocol: 'http:',
    search: '',
  };
  vm.createContext(ctx);
  vm.runInContext(
    fs.readFileSync('app/renderer/core/offline-export.js', 'utf8'),
    ctx
  );
  // pin the base so the fetch stub sees a known prefix
  vm.runInContext('offlineBase=()=>"FILEBASE";', ctx);
  return { ctx, saved: () => saved };
}

(async () => {
  // 'all': one file per car; 'all-in-one': every car in one file
  let ids;
  if (which === 'all') {
    ids = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'api', 'chassis.json'), 'utf8')
    );
  } else {
    ids = [which];
  }
  fs.mkdirSync(outDir, { recursive: true });

  let failed = 0;
  for (const id of ids) {
    // a fresh context per car so cached archives don't pile up
    const { ctx, saved } = makeContext();
    const suffix = withWiring ? '-wiring' : '';
    const solo = id === 'all-in-one';
    const out = path.join(
      outDir,
      solo ? 'bmweb-all.html' : `bmweb-${id.toLowerCase()}${suffix}.html`
    );
    try {
      const n = await ctx.offlineSingleFile(
        solo ? '*' : id,
        withFaults,
        () => {},
        withWiring
      );
      fs.writeFileSync(out, Buffer.from(saved()));
      console.log(`${id.padEnd(8)} ${(n / 1048576).toFixed(1)} MB  ${out}`);
    } catch (e) {
      failed++;
      console.error(`${id.padEnd(8)} FAILED: ${e.message}`);
    }
  }
  if (failed) {
    console.error(`\n${failed} of ${ids.length} failed`);
    process.exit(1);
  }
  console.log(`\n${ids.length} file(s) -> ${outDir}`);
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
