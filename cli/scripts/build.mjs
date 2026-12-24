// Bundle the CLI to dist/bmweb.js and its tests to dist-test/ with esbuild.
//   node scripts/build.mjs
import { build } from 'esbuild';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(CLI, 'package.json'), 'utf8'));

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  define: { __BMWEB_VERSION__: JSON.stringify(pkg.version) },
  // serialport's native binding must load from node_modules
  external: ['serialport'],
  logLevel: 'warning',
};

await build({
  ...common,
  entryPoints: [join(CLI, 'src', 'bmweb.ts')],
  outfile: join(CLI, 'dist', 'bmweb.js'),
  banner: { js: '#!/usr/bin/env node' },
});

const tests = readdirSync(join(CLI, 'test'))
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => join(CLI, 'test', f));
await build({
  ...common,
  // offline.js is loaded before each test file
  entryPoints: [...tests, join(CLI, 'test', 'offline.ts')],
  outdir: join(CLI, 'dist-test'),
});
console.log(
  `build: dist/bmweb.js v${pkg.version}, ${tests.length} test bundles`
);
