#!/usr/bin/env node
/**
 * @file Package one x86 app (BMWeb Scanner, Tool32, WebKFP, TIS) from a built
 * dist-web into its own offline zip: an index.html that opens the app, and
 * a files folder with the app code and only the data that app reads.
 *
 * - Refuses when the app's program packs or data are missing.
 * - Never writes into dist-web: the stage is hard links, replaced, not edited.
 *
 *   node scripts/build/offline-app-build.mjs --dist dist-web --out release-builds [--app scanner,tool32,webkfp,tis]
 */

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, basename, dirname } from 'node:path';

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

/**
 * @typedef {object} OfflineApp
 * @property {string} title
 * @property {string} route - the hash route that opens it
 * @property {string} screen - the file holding its pack names (*_REL)
 * @property {string[]} [more] - other files holding pack names
 * @property {Array<string|RegExp>} data - kept paths under the site, or
 *   patterns a kept file's site path matches
 * @property {string} pack - what of its data to pack as the full offline
 *   build does (pack_offline.py --only), or '' for nothing
 * @property {boolean} [served] - runs only from a web server, not from a
 *   double-clicked index.html
 * @property {string} about - the readme's lines on what it does offline
 */

/** @type {Record<string, OfflineApp>} */
const APPS = {
  scanner: {
    title: 'BMWeb Scanner',
    route: 'apps/scanner',
    screen: 'scanner/scanner-program.js',
    more: ['scanner/scanner-assets.js'],
    data: [],
    pack: '',
    about:
      `  Reads and clears fault memory, shows live data and runs the\n` +
      `  service functions over a K+DCAN cable.\n`,
  },
  tool32: {
    title: 'Tool32',
    route: 'apps/tool32',
    screen: 'tool32-program/tool32-program.js',
    data: [
      'api/chassis',
      'data/job-code',
      'data/groups',
      'data/tables.js',
      'data/sget.js',
      'data/pcodes.js',
    ],
    pack: 'ecus,files',
    about:
      `  Runs any job of every ECU description file BMWeb ships, over a\n` +
      `  K+DCAN cable.\n`,
  },
  webkfp: {
    title: 'WebKFP',
    route: 'apps/webkfp',
    screen: 'webkfp/winkfp-program.js',
    data: [
      /^data\/kfp\/[^/]+\.(job-code|tables)\.json\.gz$/,
      'data/groups',
      'data/job-code',
    ],
    pack: 'files',
    about:
      `  Flashes modules over a K+DCAN cable. The flash files are BMW's\n` +
      `  SP-Daten: with the separate bmweb-<version>-offline-spdaten.zip\n` +
      `  unzipped INTO the files folder (it gains data/sp-daten) they need no\n` +
      `  internet; without it each file is fetched when a flash needs it.\n`,
  },
  tis: {
    title: 'TIS',
    route: 'apps/tis',
    screen: 'tis-program/tis-program.js',
    // the program and its database; documents and pictures are not inside
    data: [
      /^data\/tis\/[^/]+\/program-[^/]+\.bin\.gz$/,
      /^data\/tis\/[^/]+\/db-\d+\//,
    ],
    pack: '',
    served: true,
    about:
      `  BMW's workshop manuals (TIS 12/2007): repair instructions, technical\n` +
      `  data and service information. The program and its database are\n` +
      `  inside; each document and picture is fetched from the internet when\n` +
      `  it is opened.\n`,
  },
};

// every build: the code, the folder check's api/chassis.json, the boot data
const COMMON_DATA = [
  /^api\/[^/]+\.json$/,
  'data/envmap.js',
  'data/i18n-shared.js',
];
// the folder beside the launcher; core/offline-fs.js looks in it too
const APP_FOLDER = 'files';
// the website's own pages, which an app build leaves out
const SITE_ONLY = [
  'CNAME',
  'README.txt',
  'demo.html',
  'docs.html',
  'install.html',
  'site.css',
  'wiki',
  'img/demo',
  'img/landing',
];
// the offline flag, loaded first in <head>
const OFFLINE_JS = 'window.BMWEB_OFFLINE=true;\n';
// already compressed: zip stores these as-is
const STORED_SUFFIXES =
  '.ista:.wiring:.gz:.zip:.jpg:.jpeg:.png:.gif:.webp:.woff2:.spk:.zst';
const GITHUB_ASSET_MAX = 2 * 1024 * 1024 * 1024;

if (!existsSync(join(DIST, 'index.html'))) {
  console.error(
    `error: ${DIST}/index.html not found -- build dist-web first ` +
      `(scripts/build/build-web.sh)`
  );
  process.exit(1);
}
const WANT = arg('app', Object.keys(APPS).join(',')).split(',');
const unknown = WANT.filter((a) => !APPS[a]);
if (unknown.length) {
  console.error(
    `error: no app ${unknown.join(', ')}; ` +
      `choose from ${Object.keys(APPS).join(', ')}`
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

/** Links met in the site, left out: a built site has none. @type {string[]} */
const LINKS = [];

/**
 * Every file under a folder, as paths relative to it; links are left out.
 * @param {string} root
 * @param {string} [rel]
 * @returns {string[]}
 */
function filesUnder(root, rel = '') {
  const out = [];
  for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...filesUnder(root, p));
    else if (e.isSymbolicLink()) LINKS.push(p);
    else out.push(p);
  }
  return out;
}

/**
 * Put a file into the stage as a hard link (a copy across disks).
 * @param {string} from
 * @param {string} to
 */
function place(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  rmSync(to, { force: true });
  try {
    linkSync(from, to);
  } catch {
    copyFileSync(from, to);
  }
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
 * The pack names an app's screens fetch (their *_REL constants).
 * @param {OfflineApp} app
 * @returns {string[]}
 */
function packsOf(app) {
  return [app.screen, ...(app.more || [])].flatMap((f) =>
    [
      ...readFileSync(join('app', 'renderer', 'screens', f), 'utf8').matchAll(
        /_REL = '([^']+)'/g
      ),
    ].map((m) => `data/${m[1]}`)
  );
}

/**
 * Whether a site file belongs in an app's build.
 * @param {string} rel - path under the site
 * @param {Array<string|RegExp>} keep
 * @returns {boolean}
 */
function kept(rel, keep) {
  return keep.some((k) =>
    typeof k === 'string' ? rel === k || rel.startsWith(`${k}/`) : k.test(rel)
  );
}

mkdirSync(OUT, { recursive: true });
const ALL = filesUnder(DIST);
if (LINKS.length)
  console.warn(
    `warning: left out ${LINKS.length} links: ${LINKS.slice(0, 5).join(', ')}`
  );
const results = [];

for (const id of WANT) {
  const app = APPS[id];
  const stageName = `bmweb-${VER}-${id}`;
  const root = join(OUT, stageName);
  const stage = join(root, APP_FOLDER);
  console.log(`\n==> building ${stageName} (${app.title})`);

  const packs = packsOf(app);
  const keep = [...COMMON_DATA, ...packs, ...app.data];
  const files = ALL.filter(
    (rel) =>
      !kept(rel, SITE_ONLY) && (!/^(data|api)\//.test(rel) || kept(rel, keep))
  );
  const missing = packs.filter((p) => !files.includes(p));
  const noData = app.data.filter((k) => !files.some((rel) => kept(rel, [k])));
  if (missing.length || noData.length) {
    console.error(
      `error: ${DIST} lacks what ${app.title} needs offline:\n  ` +
        [...missing, ...noData.map(String)].join('\n  ') +
        (missing.length
          ? `\nFetch the program packs with scripts/build/ci-fetch-hf-data.sh programs.`
          : '')
    );
    process.exit(1);
  }

  rmSync(root, { recursive: true, force: true });
  for (const rel of files) place(join(DIST, rel), join(stage, rel));

  if (app.pack) {
    // the same packs the full offline build carries, made from this app's data only
    const packed = join(OUT, `${stageName}-packed`);
    rmSync(packed, { recursive: true, force: true });
    execFileSync(
      'python3',
      ['scripts/build/pack_offline.py', stage, packed, '--only', app.pack],
      { stdio: 'inherit' }
    );
    execFileSync('node', ['scripts/build/verify_packs.mjs', '--site', packed], {
      stdio: 'inherit',
    });
    const replaced = JSON.parse(
      readFileSync(join(packed, 'replaced.json'), 'utf8')
    );
    for (const rel of replaced) rmSync(join(stage, rel), { force: true });
    for (const rel of filesUnder(packed))
      if (rel !== 'replaced.json') place(join(packed, rel), join(stage, rel));
    rmSync(packed, { recursive: true, force: true });
    console.log(`    packed data in, ${replaced.length} files out`);
  }

  // load the offline flag and the start route first
  writeFresh(join(stage, 'offline.js'), OFFLINE_JS);
  writeFresh(
    join(stage, 'start.js'),
    `window.BMWEB_START_ROUTE=${JSON.stringify(app.route)};\n` +
      `document.documentElement.classList.add('app-only');\n`
  );
  const html = readFileSync(join(stage, 'index.html'), 'utf8')
    .replace(/\s*<script src="offline\.js"><\/script>/, '')
    .replace(
      '<head>',
      '<head>\n  <script src="offline.js"></script>\n  <script src="start.js"></script>'
    );
  writeFresh(join(stage, 'index.html'), html);

  writeFresh(
    join(stage, 'OFFLINE-README.txt'),
    `BMWeb ${VER} -- ${app.title}, offline\n` +
      `${'='.repeat(48)}\n\n` +
      `${app.title} on its own${app.served ? '' : ', with no internet'}:\n` +
      app.about +
      `\nHOW TO RUN\n` +
      (app.served
        ? `  Unzip, then serve the unzipped folder over any static HTTP server\n` +
          `  (e.g. "python3 -m http.server" in it) and open the shown URL in\n` +
          `  Chrome or Edge. It does not run from a double-clicked index.html:\n` +
          `  the browser gives such a page no database.\n`
        : `  Unzip, then open the index.html beside the ${APP_FOLDER} folder in\n` +
          `  Chrome or Edge. The first time, click "Select folder" and choose the\n` +
          `  unzipped folder. It remembers the folder for next time.\n\n` +
          `  Or serve the unzipped folder over any static HTTP server (e.g.\n` +
          `  "python3 -m http.server" in it) and open the shown URL.\n\n` +
          `  The cable needs Chrome or Edge (Web Serial).\n`) +
      `\nVersion ${VER}.\n`
  );

  // the one file to open: it goes on to the app in the files folder
  writeFresh(
    join(root, 'index.html'),
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n` +
      `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
      `<title>${app.title}</title>\n` +
      `<script>location.replace('${APP_FOLDER}/index.html' + location.search + location.hash);</script>\n` +
      `</head>\n<body>\n<p><a href="${APP_FOLDER}/index.html">Open ${app.title}</a></p>\n` +
      `</body>\n</html>\n`
  );

  const zipPath = join(OUT, `${stageName}.zip`);
  rmSync(zipPath, { force: true });
  execFileSync(
    'zip',
    ['-r', '-q', '-1', '-n', STORED_SUFFIXES, basename(zipPath), stageName],
    { cwd: OUT, stdio: 'inherit' }
  );
  rmSync(root, { recursive: true, force: true });
  const zsize = statSync(zipPath).size;
  console.log(`    -> ${basename(zipPath)} (${humanSize(zsize)})`);
  if (zsize > GITHUB_ASSET_MAX) {
    console.error(
      `error: ${basename(zipPath)} is ${humanSize(zsize)}, over the 2 GB a ` +
        `GitHub release asset may hold.`
    );
    process.exit(1);
  }
  results.push({ app: id, zip: basename(zipPath), size: zsize });
}

console.log('\n==> one-app builds');
for (const r of results)
  console.log(`  ${r.zip.padEnd(36)} ${humanSize(r.size)}`);
