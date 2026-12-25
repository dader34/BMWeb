#!/usr/bin/env node
/**
 * @file Fetches the app's web fonts from Google Fonts into app/renderer/fonts,
 * with a fonts.css the stylesheets import, so the site and offline builds need
 * no font server. Latin and Latin Extended only.
 *
 *   node scripts/build/vendor-fonts.mjs
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const OUT = 'app/renderer/fonts';
const FAMILIES = [
  'Archivo:wght@500;600;700;800;900',
  'JetBrains+Mono:wght@400;500;700',
  'Orbitron:wght@600;800',
  'VT323',
  'Press+Start+2P',
  'Audiowide',
  'Michroma',
  'IBM+Plex+Sans:wght@400;500;600',
  'IBM+Plex+Mono:wght@400;500',
  'Inter:wght@400;500;600;700',
];
const SUBSETS = new Set(['latin', 'latin-ext']);
// Google picks the font format from the browser; this asks for woff2
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const url =
  'https://fonts.googleapis.com/css2?' +
  FAMILIES.map((f) => `family=${f}`).join('&') +
  '&display=swap';
const res = await fetch(url, { headers: { 'User-Agent': UA } });
if (!res.ok) throw new Error(`Google Fonts answered ${res.status}`);
const css = await res.text();

const files = new Map(); // remote url -> local file name
const bodies = new Map(); // local file name -> font
const out = [];
for (const m of css.matchAll(/\/\* ([\w-]+) \*\/\s*(@font-face \{[^}]+\})/g)) {
  const [, subset, block] = m;
  if (!SUBSETS.has(subset)) continue;
  const remote = block.match(/url\((https:[^)]+)\)/)[1];
  if (!files.has(remote)) {
    const family = block.match(/font-family: '([^']+)'/)[1];
    const font = await fetch(remote);
    if (!font.ok) throw new Error(`${remote} answered ${font.status}`);
    const body = Buffer.from(await font.arrayBuffer());
    const tag = createHash('sha1').update(body).digest('hex').slice(0, 8);
    const name = `${family.toLowerCase().replace(/ /g, '-')}-${subset}-${tag}.woff2`;
    bodies.set(name, body);
    files.set(remote, name);
  }
  out.push(`/* ${subset} */\n${block.replace(remote, files.get(remote))}`);
}

if (!files.size) throw new Error('Google Fonts listed no fonts');

// replace the folder only once every font is here
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const [name, body] of bodies) writeFileSync(join(OUT, name), body);
writeFileSync(
  join(OUT, 'fonts.css'),
  "/* The app's web fonts (SIL Open Font License 1.1), fetched by\n" +
    '   scripts/build/vendor-fonts.mjs. Generated; do not edit by hand. */\n' +
    out.join('\n') +
    '\n'
);
console.log(`${files.size} font files, ${out.length} faces -> ${OUT}`);
