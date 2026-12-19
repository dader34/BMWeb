#!/usr/bin/env node
/**
 * @file Turn a copied renderer into the shipped shell: stamp the version from
 * package.json into version.js, bundle the scripts, and point index.html at
 * the bundle. Used by every build.
 */
//   node scripts/build/stamp-shell.mjs <dist> [--src <dir>] [--minify] [--split]
//                                             [--sw-cache <name>]
//
//   --src <dir>         read the scripts here instead of <dist>
//   --minify, --split   passed to bundle-renderer.mjs
//   --sw-cache <name>   rename the service worker's shell cache, and list in it
//                       the files to keep for use with no network
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const args = process.argv.slice(2);
/** Take a flag and its value out of the arguments. */
const option = (flag) => {
  const at = args.indexOf(flag);
  if (at < 0) return null;
  const value = args[at + 1];
  if (!value || value.startsWith('--')) {
    console.error(`stamp-shell: ${flag} needs a value`);
    process.exit(1);
  }
  args.splice(at, 2);
  return value;
};
const src = option('--src');
const swCache = option('--sw-cache');
const flags = args.filter((a) => a.startsWith('--'));
const [dist] = args.filter((a) => !a.startsWith('--'));
const unknown = flags.filter((f) => f !== '--minify' && f !== '--split');
if (!dist || unknown.length) {
  console.error(
    unknown.length
      ? `stamp-shell: unknown option ${unknown.join(' ')}`
      : 'usage: stamp-shell.mjs <dist> [--src <dir>] [--minify] [--split] [--sw-cache <name>]'
  );
  process.exit(1);
}

const { version } = JSON.parse(
  readFileSync(join(ROOT, 'package.json'), 'utf8')
);
if (!version) {
  console.error('stamp-shell: package.json has no version');
  process.exit(1);
}
writeFileSync(
  join(dist, 'version.js'),
  `window.BMWEB_VERSION=${JSON.stringify(version)};\n`
);

// version.js goes first in <head>, before anything reads it
const page = join(dist, 'index.html');
let html = readFileSync(page, 'utf8');
if (!html.includes('version.js')) {
  if (!html.includes('<head>')) {
    console.error(`stamp-shell: ${page} has no <head> to put version.js in`);
    process.exit(1);
  }
  html = html.replace('<head>', '<head>\n  <script src="version.js"></script>');
  writeFileSync(page, html);
}

const node = (script, ...rest) =>
  execFileSync(process.execPath, [join(HERE, script), ...rest], {
    stdio: 'inherit',
  });
node('bundle-renderer.mjs', src || dist, join(dist, 'bundle.js'), ...flags);
node('bundle-index.mjs', page);
if (!readFileSync(page, 'utf8').includes('bundle.js')) {
  console.error(`stamp-shell: ${page} does not load bundle.js`);
  process.exit(1);
}

if (swCache) {
  const sw = join(dist, 'sw.js');
  const was = readFileSync(sw, 'utf8');
  const now = was.replace(
    /const SHELL_CACHE = '[^']*'/,
    `const SHELL_CACHE = '${swCache}'`
  );
  if (!now.includes(`'${swCache}'`)) {
    console.error(`stamp-shell: ${sw} declares no SHELL_CACHE to name`);
    process.exit(1);
  }
  // the built page's own scripts and styles, then every part loaded later
  const built = readFileSync(page, 'utf8');
  const local = [...built.matchAll(/(?:src|href)="([^":]+\.(?:js|css))"/g)].map(
    (m) => m[1]
  );
  const parts = readdirSync(dist).filter((f) => /^bundle-.+\.js$/.test(f));
  const keep = [...new Set([...local, ...parts])].map((f) => `./${f}`);
  const listed = now.replace(
    'const PRECACHE = [];',
    `const PRECACHE = ${JSON.stringify(keep)};`
  );
  if (listed === now) {
    console.error(`stamp-shell: ${sw} declares no PRECACHE to fill`);
    process.exit(1);
  }
  writeFileSync(sw, listed);
}
console.log(`stamp-shell: ${dist} is ${version}`);
