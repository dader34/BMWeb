#!/usr/bin/env node
// bmweb-cli builds and passes its tests (it runs copies of renderer scripts).
// Skips without npm.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const CLI = path.join(ROOT, 'cli');

/**
 * Run npm inside cli/; exit on failure.
 * @param {string[]} args
 * @returns {void}
 */
function npm(args) {
  const r = spawnSync('npm', args, { cwd: CLI, stdio: 'inherit' });
  if (r.error && r.error.code === 'ENOENT') {
    console.log('  skip  npm is not on PATH');
    process.exit(0);
  }
  if (r.status !== 0) {
    console.log(`  cli  FAIL: npm ${args.join(' ')} exited ${r.status}`);
    process.exit(1);
  }
}

if (!fs.existsSync(path.join(CLI, 'node_modules', '@types', 'node'))) {
  // fresh clone: install the package's own dev tooling
  npm(['ci', '--no-audit', '--no-fund', '--silent']);
}
npm(['run', 'build', '--silent']);
npm(['test', '--silent']);

// The tarball carries only the project's own files. --ignore-scripts keeps
// prepack output out of the JSON.
const pack = spawnSync(
  'npm',
  ['pack', '--dry-run', '--json', '--ignore-scripts'],
  { cwd: CLI, encoding: 'utf8' }
);
if (pack.status !== 0) {
  console.log('  cli  FAIL: npm pack --dry-run failed');
  process.exit(1);
}
const json = pack.stdout.slice(pack.stdout.indexOf('['));
const files = JSON.parse(json)[0].files.map((f) => f.path);
const allowed = /^(dist\/|runtime\/|README\.md$|LICENSE$|package\.json$)/;
const stray = files.filter((f) => !allowed.test(f));
if (stray.length) {
  console.log(`  cli  FAIL: tarball carries ${stray.join(', ')}`);
  process.exit(1);
}
// no vendor scripts, except the project's own home script
const vendorish = files.filter(
  (f) => /\.(prg|ipo|ips|src|h)$/i.test(f) && !/^runtime\/home\//.test(f)
);
if (vendorish.length) {
  console.log(
    `  cli  FAIL: BMW-format files in the tarball: ${vendorish.join(', ')}`
  );
  process.exit(1);
}
console.log(`  cli  ok (${files.length} files in the tarball)`);
