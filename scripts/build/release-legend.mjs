#!/usr/bin/env node
/**
 * @file Put a "Files" section into a release's notes: one row per asset
 * saying what it is. Replaces the section when it is already there and
 * keeps it above the complete build's link.
 *
 *   gh release view TAG --json assets -q .assets > assets.json
 *   node scripts/build/release-legend.mjs notes.md assets.json [--spdaten-inside] > new.md
 *
 * --spdaten-inside: the offline build holds WebKFP's flash files.
 */

import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const INSIDE = args.includes('--spdaten-inside');
const [notesPath, assetsPath] = args.filter((a) => !a.startsWith('--'));
if (!notesPath || !assetsPath) {
  console.error(
    'usage: release-legend.mjs <notes.md> <assets.json> [--spdaten-inside]'
  );
  process.exit(2);
}

const HEADING = '## Files';
/** The section the complete build's link is in; the legend stays above it. */
const COMPLETE_HEADING = '## Complete offline build';
const ADD_ON_HOME = INSIDE
  ? 'the no-wiring build'
  : 'an offline build (the one holding `index.html`)';

/** What each asset is, by the end of its name, in the order shown. */
const KINDS = [
  [
    '-offline.zip',
    'The whole app, offline: unzip and open `index.html`. With the wiring diagrams' +
      (INSIDE ? " and WebKFP's flash files" : '') +
      '; no parts catalogue' +
      (INSIDE ? '.' : ' and no flash files for WebKFP (see the add-on).'),
  ],
  [
    '-offline-no-wiring.zip',
    'The same without the wiring diagrams' +
      (INSIDE ? " and without WebKFP's flash files." : '.'),
  ],
  [
    '-offline-spdaten.zip',
    "Add-on, not an app: BMW's flash files (SP-Daten) that WebKFP programs " +
      `modules from. Unzip it into the folder of ${ADD_ON_HOME}, or into the ` +
      '`files` folder of the WebKFP build. Without it WebKFP downloads each ' +
      'file when a flash needs it.',
  ],
  ['-scanner.zip', 'BMWeb Scanner on its own, offline.'],
  ['-tool32.zip', 'Web32 (Tool32) on its own, offline.'],
  ['-webkfp.zip', 'WebKFP on its own, offline.'],
  [
    '-tis.zip',
    "TIS (BMW's workshop manuals, 12/2007) on its own: the program and its " +
      'database. Serve the unzipped folder over a local web server; each ' +
      'document is fetched from the internet when it is opened.',
  ],
];

/**
 * A byte count as "1.5 GB".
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
 * The notes without a section, from its heading to the next one.
 * @param {string} notes
 * @param {string} heading
 * @returns {string}
 */
function without(notes, heading) {
  const lines = notes.split('\n');
  const from = lines.findIndex((l) => l.trim() === heading);
  if (from < 0) return notes;
  let to = lines.findIndex((l, i) => i > from && l.startsWith('## '));
  if (to < 0) to = lines.length;
  lines.splice(from, to - from);
  return lines.join('\n');
}

/** @type {{name: string, size: number}[]} */
const assets = JSON.parse(readFileSync(assetsPath, 'utf8'));
const rows = [];
for (const [end, what] of KINDS) {
  const asset = assets.find((a) => a.name.endsWith(end));
  if (asset)
    rows.push(`| \`${asset.name}\` | ${humanSize(asset.size)} | ${what} |`);
}
const legend =
  `${HEADING}\n\n` +
  'The apps run in Chrome or Edge with no internet and no install.\n\n' +
  '| File | Size | What it is |\n|---|---|---|\n' +
  `${rows.join('\n')}\n`;

const notes = without(readFileSync(notesPath, 'utf8'), HEADING);
const at = notes.indexOf(COMPLETE_HEADING);
const before = (at < 0 ? notes : notes.slice(0, at)).trimEnd();
const after = at < 0 ? '' : `\n${notes.slice(at).trimEnd()}\n`;
process.stdout.write(`${before}\n\n${legend}${after}`);
