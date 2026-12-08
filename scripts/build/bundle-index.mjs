#!/usr/bin/env node
/**
 * @file Replace a built index.html's local script tags with one bundle.js
 * tag where the last one was. version.js and remote scripts stay.
 */
//   node scripts/build/bundle-index.mjs <index.html>
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('usage: bundle-index.mjs <index.html>');
  process.exit(1);
}
let html = readFileSync(file, 'utf8');

// local script tags except version.js
const tag =
  /[ \t]*<script src="(?!https?:)(?!version\.js")[^"]+"><\/script>\n?/g;
const matches = [...html.matchAll(tag)];
if (!matches.length) {
  console.error('bundle-index: no renderer <script src> tags found');
  process.exit(1);
}
// the bundle goes where the last tag (app.js) was
const last = matches[matches.length - 1];
const anchor = last.index + last[0].length;
const head = html.slice(0, anchor).replace(tag, '');
const tail = html.slice(anchor);
html = head + '  <script src="bundle.js"></script>\n' + tail;

writeFileSync(file, html);
const n = (html.match(/<script/g) || []).length;
console.log(`bundle-index: ${file} now has ${n} <script> tags`);
