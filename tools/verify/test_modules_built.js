// Checks the committed ES module builds match a fresh `npm run build`.
const { spawnSync } = require('child_process');
const path = require('path');

const r = spawnSync(
  process.execPath,
  [
    path.join(__dirname, '..', '..', 'scripts', 'build', 'bundle-modules.mjs'),
    '--check',
  ],
  { encoding: 'utf8' }
);
process.stdout.write(r.stdout);
process.stderr.write(r.stderr);
if (r.status !== 0) {
  console.log('FAILED: a module build is stale');
  process.exit(1);
}
console.log('1 checks passed');
