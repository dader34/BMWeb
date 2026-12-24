#!/usr/bin/env node
/**
 * @file Package a built dist-web into offline .zip builds: the default,
 * -no-wiring, -complete (with parts catalogue) and an -spdaten add-on for
 * the builds without SP-Daten (the default and complete builds hold them).
 *
 * - Refuses without the fault lookup data in dist-web/data.
 * - Repacks data with pack_offline.py unless --no-pack.
 *
 *   node scripts/build/offline-build.mjs --dist dist-web --out release-builds [--variant complete]
 */

import { execFileSync } from 'node:child_process';
import {
  cpSync,
  rmSync,
  mkdirSync,
  existsSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  lstatSync,
  statSync,
} from 'node:fs';
import { join, basename } from 'node:path';

/**
 * The value of `--<name>`, or a default.
 * @param {string} name
 * @param {string} def
 * @returns {string}
 */
function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const DIST = arg('dist', 'dist-web');
const OUT = arg('out', 'release-builds');
if (!existsSync(join(DIST, 'index.html'))) {
  console.error(
    `error: ${DIST}/index.html not found -- build dist-web first ` +
      `(scripts/build/build-web.sh)`
  );
  process.exit(1);
}

/**
 * The version stamped into version.js.
 * @returns {string} the version, or '0.0.0'
 */
function readVersion() {
  try {
    const v = readFileSync(join(DIST, 'version.js'), 'utf8');
    const m = v.match(/BMWEB_VERSION\s*=\s*"([^"]+)"/);
    if (m && m[1] && m[1] !== 'web') return m[1];
  } catch {
    /* fall through */
  }
  return '0.0.0';
}
const VER = readVersion();

// variant name -> which data trees to drop, and whether it holds SP-Daten
const ALL_VARIANTS = [
  { name: '', dropWiring: false, dropParts: true, spdaten: true },
  { name: '-no-wiring', dropWiring: true, dropParts: true, spdaten: false },
  { name: '-complete', dropWiring: false, dropParts: false, spdaten: true },
];
const WANT = arg('variant', 'github'); // github = the two release-asset zips
if (!['github', 'complete', 'all'].includes(WANT)) {
  console.error(`error: no variant ${WANT}; choose from github, complete, all`);
  process.exit(1);
}
const VARIANTS =
  WANT === 'complete'
    ? ALL_VARIANTS.filter((v) => !v.dropParts)
    : WANT === 'all'
      ? ALL_VARIANTS
      : ALL_VARIANTS.filter((v) => v.dropParts);

// refuse without the fault lookup data
const REQUIRED = [
  'data/faultdb.js',
  'data/faultindex.js',
  'data/faultmeta.js',
  'data/faultinfo.js',
  'data/ista/faulttests.json',
];
const missing = REQUIRED.filter((f) => !existsSync(join(DIST, f)));
if (missing.length) {
  console.error(
    `error: ${DIST} is missing the fault-lookup data, so the build would ` +
      `not be offline:\n  ${missing.join('\n  ')}\n` +
      `Fetch faults/*.js and ista/faulttests.json from the CraigFf/bmweb-etk dataset ` +
      `into ${DIST}/data first (release-web.yml shows how).`
  );
  process.exit(1);
}
// refuse without the program packs the x86 screens run (their *_REL names)
const PROGRAM_SCREENS = [
  'scanner/scanner-program.js',
  'scanner/scanner-assets.js',
  'webkfp/winkfp-program.js',
  'tool32-program/tool32-program.js',
  'ncs-program/ncs-program.js',
];
const programs = PROGRAM_SCREENS.flatMap((f) =>
  [
    ...readFileSync(join('app', 'renderer', 'screens', f), 'utf8').matchAll(
      /_REL = '([^']+)'/g
    ),
  ].map((m) => m[1])
);
const noPrograms = programs.filter((r) => !existsSync(join(DIST, 'data', r)));
if (noPrograms.length) {
  console.error(
    `error: ${DIST}/data is missing program packs, so Scanner, WebKFP, ` +
      `Tool32 or NCS Expert would not work offline:\n  ${noPrograms.join('\n  ')}\n` +
      `Fetch them with scripts/build/ci-fetch-hf-data.sh programs.`
  );
  process.exit(1);
}
if (VARIANTS.some((v) => !v.dropParts)) {
  const n = existsSync(join(DIST, 'data', 'etk'))
    ? readdirSync(join(DIST, 'data', 'etk')).filter((f) => f.endsWith('.etk'))
        .length
    : 0;
  if (n < 200 || !existsSync(join(DIST, 'data', 'etk', 'index.json'))) {
    console.error(
      `error: the complete variant needs the ETK tree in ${DIST}/data/etk ` +
        `(found ${n} .etk bundles, want 246 plus index.json).`
    );
    process.exit(1);
  }
}

// flag file that hides the parts catalogue
const PARTS_OFF_JS = 'window.BMWEB_NO_PARTS=true;\n';
const OFFLINE_JS = 'window.BMWEB_OFFLINE=true;\n';
// already compressed: zip stores these as-is
const STORED_SUFFIXES =
  '.ista:.wiring:.gz:.zip:.jpg:.jpeg:.png:.gif:.webp:.woff2:.spk:.zst';
const GITHUB_ASSET_MAX = 2 * 1024 * 1024 * 1024;

/**
 * What the SP-Daten in dist-web cover.
 * @returns {{families: number, chassis: string[], leftOut: string[]}|null}
 */
function readSpdaten() {
  const p = join(DIST, 'data', 'sp-daten', 'index.json');
  if (!existsSync(p)) return null;
  const idx = JSON.parse(readFileSync(p, 'utf8'));
  const chassis = new Set();
  for (const by of Object.values(idx.modules || {}))
    for (const c of Object.keys(by)) chassis.add(c);
  return {
    families: Object.keys(idx.modules || {}).length,
    chassis: [...chassis].sort(),
    leftOut: idx.leftOut || [],
  };
}
const SPDATEN = readSpdaten();
/**
 * The readme lines about the SP-Daten.
 * @param {boolean} inside - this build has data/sp-daten
 * @returns {string}
 */
function spdatenLines(inside) {
  if (!SPDATEN)
    return (
      `  - NO SP-Daten (BMW's program and data files). WebKFP fetches the\n` +
      `    files it flashes when there is internet.\n`
    );
  const what =
    `${SPDATEN.families} module families for ${SPDATEN.chassis.join(', ')}` +
    (SPDATEN.leftOut.length
      ? `;\n    not the head-unit, navigation and telephone images, which do not\n` +
        `    pack (${SPDATEN.leftOut.join(', ')})`
      : '');
  return inside
    ? `  - WebKFP's SP-Daten: ${what}\n`
    : `  - NO SP-Daten in this zip: they are the separate download\n` +
        `    bmweb-${VER}-offline-spdaten.zip, to unzip INTO this folder\n` +
        `    (${what}).\n` +
        `    Without it WebKFP fetches the files it flashes when there is\n` +
        `    internet.\n`;
}

/**
 * Replace a staged file; never write through its hard link into dist-web.
 * @param {string} path
 * @param {string} text
 */
function writeFresh(path, text) {
  rmSync(path, { force: true });
  writeFileSync(path, text);
}

/**
 * A byte count as "1.5 MB".
 * @param {number} bytes
 * @returns {string}
 */
function humanSize(bytes) {
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0,
    n = bytes;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n.toFixed(n < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}
/**
 * Total size of a directory, recursively.
 * @param {string} dir
 * @returns {number} bytes
 */
function dirSize(dir) {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else
      try {
        total += statSync(p).size;
      } catch {
        /* skip */
      }
  }
  return total;
}

mkdirSync(OUT, { recursive: true });
const results = [];

// Pack once, then verify every pack with the app's own decoder.
const PACKED = process.argv.includes('--no-pack') ? null : join(OUT, 'packed');
/** @type {string[]} */
let REPLACED = [];
if (PACKED) {
  console.log('\n==> packing the data (scripts/build/pack_offline.py)');
  rmSync(PACKED, { recursive: true, force: true });
  execFileSync('python3', ['scripts/build/pack_offline.py', DIST, PACKED], {
    stdio: 'inherit',
  });
  execFileSync('node', ['scripts/build/verify_packs.mjs', '--site', PACKED], {
    stdio: 'inherit',
  });
  REPLACED = JSON.parse(readFileSync(join(PACKED, 'replaced.json'), 'utf8'));
}
/** Packed overlay files, by site path. @type {string[]} */
const PACKED_FILES = [];
if (PACKED) {
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), `${rel}${e.name}/`);
      else if (rel) PACKED_FILES.push(rel + e.name);
    }
  };
  walk(PACKED, '');
}

/**
 * The first symlinked folder on a path inside the stage.
 * @param {string} stage
 * @param {string} rel
 * @returns {string|null} the linked folder, or null
 */
function linkOnTheWay(stage, rel) {
  let at = stage;
  for (const part of rel.split('/').slice(0, -1)) {
    at = join(at, part);
    try {
      if (lstatSync(at).isSymbolicLink()) return at;
    } catch {
      return null; // not made yet
    }
  }
  return null;
}

for (const v of VARIANTS) {
  const stageName = `bmweb-${VER}-offline${v.name}`;
  const stage = join(OUT, stageName);
  console.log(`\n==> building ${stageName}`);
  rmSync(stage, { recursive: true, force: true });
  // stage as hard links to dist-web; replace files, never write in place
  try {
    execFileSync('cp', ['-al', DIST, stage], { stdio: 'pipe' });
  } catch {
    cpSync(DIST, stage, { recursive: true });
  }

  if (PACKED) {
    // never act through a symlinked folder: it would change the real data
    const linked = [
      ...new Set(
        [...REPLACED, ...PACKED_FILES]
          .map((rel) => linkOnTheWay(stage, rel))
          .filter(Boolean)
      ),
    ];
    if (linked.length) {
      console.error(
        `error: ${DIST} is a development copy: these folders are links to ` +
          `the real data, and packing would change what they point at:\n  ` +
          linked.map((p) => p.slice(stage.length + 1)).join('\n  ') +
          `\nBuild dist-web first (scripts/build/build-web.sh), or pass --no-pack.`
      );
      rmSync(stage, { recursive: true, force: true });
      process.exit(1);
    }
    // swap in the packed files
    for (const rel of REPLACED) rmSync(join(stage, rel), { force: true });
    for (const top of readdirSync(PACKED, { withFileTypes: true })) {
      if (!top.isDirectory()) continue;
      const from = join(PACKED, top.name);
      const to = join(stage, top.name);
      mkdirSync(to, { recursive: true });
      try {
        execFileSync('cp', ['-al', `${from}/.`, to], { stdio: 'pipe' });
      } catch {
        cpSync(from, to, { recursive: true });
      }
    }
    console.log(`    packed data in, ${REPLACED.length} archives out`);
  }

  if (v.dropWiring) {
    const w = join(stage, 'data', 'wiring');
    if (existsSync(w)) {
      rmSync(w, { recursive: true, force: true });
      console.log('    dropped data/wiring (WDS diagrams)');
    }
    // and any inline bundle
    const wj = join(stage, 'data', 'wiring.js');
    if (existsSync(wj)) rmSync(wj, { force: true });
  }
  // the offline flag, loaded first in <head>
  writeFresh(join(stage, 'offline.js'), OFFLINE_JS);
  if (!readFileSync(join(stage, 'index.html'), 'utf8').includes('offline.js')) {
    const html = readFileSync(join(stage, 'index.html'), 'utf8').replace(
      '<head>',
      '<head>\n  <script src="offline.js"></script>'
    );
    writeFresh(join(stage, 'index.html'), html);
  }

  // the small variant leaves SP-Daten to their own zip
  const spdInside = !!SPDATEN && v.spdaten;
  if (SPDATEN && !spdInside)
    rmSync(join(stage, 'data', 'sp-daten'), { recursive: true, force: true });

  if (v.dropParts) {
    // hide the Parts entry
    writeFresh(join(stage, 'no-parts.js'), PARTS_OFF_JS);
    if (
      !readFileSync(join(stage, 'index.html'), 'utf8').includes('no-parts.js')
    ) {
      const html = readFileSync(join(stage, 'index.html'), 'utf8').replace(
        '<head>',
        '<head>\n  <script src="no-parts.js"></script>'
      );
      writeFresh(join(stage, 'index.html'), html);
    }
    const etk = join(stage, 'data', 'etk');
    if (existsSync(etk)) {
      rmSync(etk, { recursive: true, force: true });
      console.log('    dropped data/etk (parts catalogue)');
    }
    console.log('    parts catalogue hidden (see the complete build)');
  }

  writeFresh(
    join(stage, 'OFFLINE-README.txt'),
    `BMWeb ${VER} -- offline web build (offline${v.name})\n` +
      `${'='.repeat(48)}\n\n` +
      `HOW TO RUN\n` +
      `  Easiest: unzip, then open index.html in Chrome or Edge. The first time,\n` +
      `  click "Select folder" and choose THIS folder (the one holding\n` +
      `  index.html). The app then loads its car data straight from the folder --\n` +
      `  no internet, no server. It remembers the folder for next time.\n\n` +
      `  Alternative: serve this folder over any static HTTP server (e.g.\n` +
      `  "python3 -m http.server" in this folder, then open the shown URL). Then\n` +
      `  no folder pick is needed.\n\n` +
      `  Why the folder pick: a browser opening index.html directly (file://)\n` +
      `  blocks a page from reading its own data files unless you grant access to\n` +
      `  the folder. Chrome and Edge support this; Safari and Firefox do not, so\n` +
      `  on those use the HTTP-server option above.\n\n` +
      `Diagnostics, coding, fault lookup and everything listed below work with no\n` +
      `internet. When one is there, the ISTA repair manual and the wiring\n` +
      `photographs are fetched as you open them. A K+DCAN cable talks to the car\n` +
      `through the browser (Web Serial, Chrome or Edge).\n\n` +
      `This build includes:\n` +
      `  - full diagnostics (every shipped SGBD), coding, fault memory\n` +
      `  - fault code lookup with English descriptions and ISTA test plans\n` +
      (v.dropWiring
        ? `  - NO wiring diagrams (WDS) -- excluded to keep this build small\n`
        : `  - WDS wiring diagrams (where covered)\n`) +
      (v.dropParts
        ? `  - NO parts catalogue (ETK). It is 5.8 GB, more than a GitHub release\n` +
          `    asset may hold, so the build that has it lives on Hugging Face:\n` +
          `    the "offline-complete" zip linked from the release notes.\n`
        : `  - the ETK parts catalogue, every chassis\n`) +
      spdatenLines(spdInside) +
      `\nVersion ${VER}.\n`
  );

  const size = dirSize(stage);
  const zipPath = join(OUT, `${stageName}.zip`);
  rmSync(zipPath, { force: true });
  console.log(`    staged ${humanSize(size)}, zipping…`);
  // zip from OUT so paths start at "<stageName>/"
  execFileSync(
    'zip',
    ['-r', '-q', '-1', '-n', STORED_SUFFIXES, basename(zipPath), stageName],
    { cwd: OUT, stdio: 'inherit' }
  );
  rmSync(stage, { recursive: true, force: true });
  const zsize = statSync(zipPath).size;
  console.log(`    -> ${basename(zipPath)} (${humanSize(zsize)})`);
  if (v.dropParts && zsize > GITHUB_ASSET_MAX) {
    console.error(
      `error: ${basename(zipPath)} is ${humanSize(zsize)}, over the 2 GB a ` +
        `GitHub release asset may hold.`
    );
    process.exit(1);
  }
  results.push({ name: v.name, zip: basename(zipPath), size: zsize });
}

// the SP-Daten add-on, rooted to unzip into a build without them
if (SPDATEN && VARIANTS.some((v) => v.dropParts)) {
  const stageName = `bmweb-${VER}-offline-spdaten`;
  const stage = join(OUT, stageName);
  console.log(`\n==> building ${stageName}`);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(join(stage, 'data'), { recursive: true });
  try {
    execFileSync(
      'cp',
      ['-al', join(DIST, 'data', 'sp-daten'), join(stage, 'data', 'sp-daten')],
      { stdio: 'pipe' }
    );
  } catch {
    cpSync(join(DIST, 'data', 'sp-daten'), join(stage, 'data', 'sp-daten'), {
      recursive: true,
    });
  }
  writeFileSync(
    join(stage, 'SP-DATEN-README.txt'),
    `BMWeb ${VER} -- SP-Daten for the offline web build\n` +
      `${'='.repeat(48)}\n\n` +
      `BMW's program and data files, which WebKFP flashes a module from:\n` +
      `${SPDATEN.families} module families for ${SPDATEN.chassis.join(', ')}.\n\n` +
      `HOW TO ADD IT\n` +
      `  Unzip this INTO the folder of an offline build that has none (the\n` +
      `  folder holding index.html), so that its data folder gains\n` +
      `  data/sp-daten: the no-wiring build, or the files folder of the\n` +
      `  WebKFP build. WebKFP then flashes with no internet. The\n` +
      `  bmweb-${VER}-offline build already holds them.\n\n` +
      `The files are packed (data/sp-daten/packs/*.spk): 40 GB of BMW's\n` +
      `files in a fraction of that. WebKFP unpacks the one it needs and checks\n` +
      `it against the original's length and checksum before using it.\n` +
      (SPDATEN.leftOut.length
        ? `\nNOT INCLUDED: ${SPDATEN.leftOut.join(', ')}. These are head-unit,\n` +
          `navigation and telephone images, already compressed, several GB\n` +
          `between them. WebKFP fetches them when there is internet.\n`
        : '')
  );
  const zipPath = join(OUT, `${stageName}.zip`);
  rmSync(zipPath, { force: true });
  execFileSync(
    'zip',
    [
      '-r',
      '-q',
      '-1',
      '-n',
      STORED_SUFFIXES,
      join('..', basename(zipPath)),
      '.',
    ],
    { cwd: stage, stdio: 'inherit' }
  );
  rmSync(stage, { recursive: true, force: true });
  const zsize = statSync(zipPath).size;
  console.log(`    -> ${basename(zipPath)} (${humanSize(zsize)})`);
  if (zsize > GITHUB_ASSET_MAX) {
    console.error(
      `error: ${basename(zipPath)} is ${humanSize(zsize)}, over the 2 GB a ` +
        `GitHub release asset may hold. Fetch fewer SP-Daten ` +
        `(fetch_spdaten.py --max-module-mb).`
    );
    process.exit(1);
  }
  results.push({ name: '-spdaten', zip: basename(zipPath), size: zsize });
}

if (PACKED) rmSync(PACKED, { recursive: true, force: true });

console.log(`\n==> ${results.length} offline builds in ${OUT}:`);
for (const r of results) {
  console.log(`    ${r.zip.padEnd(40)} ${humanSize(r.size)}`);
}
// manifest for the release step
writeFileSync(
  join(OUT, 'manifest.json'),
  JSON.stringify({ version: VER, builds: results }, null, 2)
);
