// The build and setup scripts: downloads resume and fall back to the next source, --all fetches everything, a failed font fetch keeps the fonts, a missing pack is found.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'bmweb-build-scripts-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const ok = (c, m) => {
  console.log((c ? 'ok   ' : 'FAIL ') + m);
  if (!c) process.exitCode = 1;
};

// fetch.sh in a folder of its own, with stand-ins for curl and 7z: no network
const bin = join(dir, 'bin');
mkdirSync(bin);
mkdirSync(join(dir, 'scripts'));
cpSync(join(ROOT, 'scripts', 'setup'), join(dir, 'scripts', 'setup'), {
  recursive: true,
});
const tool = (name, body) => {
  writeFileSync(join(bin, name), `#!/bin/bash\n${body}`);
  chmodSync(join(bin, name), 0o755);
};
tool(
  'curl',
  'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; esac; shift; done\n' +
    // without -o it is the file listing that is asked for
    'if [ -z "$out" ]; then echo \'[{"type":"file","path":"wiring/E46.wiring","size":1}]\'; exit 0; fi\n' +
    'printf part >> "$out"; exit ${CURL_CODE:-0}\n'
);
tool('tar', 'exit 0\n');
tool(
  '7z',
  'for a in "$@"; do case "$a" in -o*) d="${a#-o}";; esac; done\n' +
    'mkdir -p "$d/EDIABAS/Ecu" "$d/EC-APPS/INPA"\n'
);
const bash = (args, { code = 0, input = '', cwd = dir } = {}) =>
  spawnSync('bash', args, {
    cwd,
    input,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CURL_CODE: code,
    },
  });
const FETCH = 'scripts/setup/fetch.sh';
const iso = join(dir, 'vendor', 'WDS', 'BMW_WDS_v15_English.iso');

let r = bash([FETCH, '--wds'], { code: 18 });
ok(
  r.status !== 0 && existsSync(`${iso}.part`) && !existsSync(iso),
  'a dropped download fails and keeps what arrived'
);
r = bash([FETCH, '--wds']);
ok(
  r.status === 0 && readFileSync(iso, 'utf8') === 'partpart',
  'the next run goes on from there'
);
rmSync(iso);
bash([FETCH, '--wds'], { code: 22 });
ok(!existsSync(`${iso}.part`), 'a refused request leaves nothing to resume');
r = bash([FETCH], { input: '2\n' });
ok(
  r.status === 0 && existsSync(join(dir, 'vendor', 'EDIABAS', 'Ecu')),
  'the vendor choice of the menu ends without an error'
);
for (const [what, args, input] of [
  ['--all', [FETCH, '--all'], ''],
  ["the menu's Everything", [FETCH], '5\n'],
]) {
  rmSync(iso, { force: true });
  r = bash(args, { input });
  ok(
    r.status === 0 &&
      existsSync(iso) &&
      existsSync(join(dir, 'app', 'renderer', 'data', 'wiring', 'E46.wiring')),
    `${what} fetches the WDS ISO too`
  );
}
r = bash(['./fetch.sh', '--help'], { cwd: join(dir, 'scripts', 'setup') });
ok(
  r.status === 0 && /--wiring/.test(r.stdout) && !/^set /m.test(r.stdout),
  '--help works from the script folder'
);

// vendor-fonts.mjs with a stand-in for fetch whose second font fails
const fonts = join(dir, 'app', 'renderer', 'fonts');
mkdirSync(fonts, { recursive: true });
writeFileSync(join(fonts, 'fonts.css'), 'kept');
const stub = join(dir, 'fetch-stub.mjs');
writeFileSync(
  stub,
  `let n = 0;
const face = (name) => "/* latin */\\n@font-face {\\n font-family: '" + name + "';\\n src: url(https://fonts.invalid/" + name + ")\\n}\\n";
globalThis.fetch = async (u) =>
  String(u).includes('css2')
    ? new Response(face('one') + face('two'))
    : ++n === 2 ? new Response('busy', { status: 503 }) : new Response('font');
`
);
r = spawnSync(
  process.execPath,
  [
    '--import',
    pathToFileURL(stub).href,
    join(ROOT, 'scripts', 'build', 'vendor-fonts.mjs'),
  ],
  { cwd: dir, encoding: 'utf8' }
);
ok(
  r.status !== 0 &&
    readdirSync(fonts).join() === 'fonts.css' &&
    readFileSync(join(fonts, 'fonts.css'), 'utf8') === 'kept',
  'a font that cannot be fetched leaves the old fonts in place'
);

// an index naming a pack that is not there
const packs = join(dir, 'site', 'api', 'ecu-packs');
mkdirSync(packs, { recursive: true });
writeFileSync(
  join(packs, 'index.json'),
  JSON.stringify({
    packs: [],
    raw: [],
    ecus: [[0, 0, 4, 0]],
    chassis: { E46: { config: [0, 0, 4, 0], ecus: { probe: 0 } } },
  })
);
const build = (script, ...args) =>
  spawnSync(
    process.execPath,
    [join(ROOT, 'scripts', 'build', script), ...args],
    {
      cwd: ROOT,
      encoding: 'utf8',
    }
  );
ok(
  build('verify_packs.mjs', '--site', join(dir, 'site')).status === 1,
  'an ECU in a pack that is not there does not pass'
);

// a misspelt variant
writeFileSync(join(dir, 'site', 'index.html'), '');
r = build(
  'offline-build.mjs',
  '--dist',
  join(dir, 'site'),
  '--out',
  join(dir, 'out'),
  '--variant',
  'compleet'
);
ok(
  r.status === 1 && /no variant compleet/.test(r.stderr),
  'an unknown variant is refused'
);

// fetch_repo_data.py: a source with another archive gives way to the next
{
  const good = join(dir, 'good.tar');
  const stale = join(dir, 'stale.tar');
  writeFileSync(good, 'the pinned archive');
  writeFileSync(stale, 'an older archive');
  const py = `
import hashlib, sys
sys.path.insert(0, ${JSON.stringify(join(ROOT, 'scripts', 'setup'))})
import fetch_repo_data as f
want = hashlib.sha256(open(sys.argv[1], 'rb').read()).hexdigest()
urls = ['file://' + p for p in sys.argv[2:]]
print(f.fetch_pinned(urls, sys.argv[1] + '.part', want, tries=1, wait=0))
`;
  const fetch = (...sources) =>
    spawnSync('python3', ['-B', '-c', py, good, ...sources], {
      encoding: 'utf8',
    });
  r = fetch(join(dir, 'gone.tar'), stale, good);
  ok(
    r.status === 0 &&
      r.stdout.trim() === `file://${good}` &&
      readFileSync(`${good}.part`, 'utf8') === 'the pinned archive',
    'a missing or stale mirror gives way to the next one'
  );
  r = fetch(join(dir, 'gone.tar'), stale);
  ok(
    r.status !== 0 && /stale\.tar/.test(r.stderr) && /pinned/.test(r.stderr),
    'with no good source it stops and says what each one gave'
  );
}
