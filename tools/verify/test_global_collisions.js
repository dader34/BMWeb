#!/usr/bin/env node
// Checks no top-level name is declared in more than one renderer script (they share one global scope).
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const RENDERER = path.join(ROOT, 'app', 'renderer');

const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)]
  .map((m) => m[1])
  .filter((s) => !/^https?:\/\//.test(s) && s !== 'version.js');

// top-level declarations: a keyword at column 0
const declRe =
  /^(?:async function|function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm;

const owner = new Map(); // name -> first declaring file
const collisions = [];
for (const rel of srcs) {
  let code;
  try {
    code = fs.readFileSync(path.join(RENDERER, rel), 'utf8');
  } catch (e) {
    continue; // listed but not present locally
  }
  const names = new Set();
  let m;
  while ((m = declRe.exec(code))) names.add(m[1]);
  for (const n of names) {
    if (owner.has(n)) {
      collisions.push({ name: n, first: owner.get(n), second: rel });
    } else {
      owner.set(n, rel);
    }
  }
}

if (collisions.length) {
  console.error(
    `global-collisions: FAILED -- ${collisions.length} cross-file top-level ` +
      `name collision(s). In the shared global scope the later file wins; ` +
      `rename one (see the Stage 1 endSession/variantLabel fix):`
  );
  for (const c of collisions) {
    console.error(`  ${c.name}: ${c.first}  vs  ${c.second}`);
  }
  process.exit(1);
}

console.log(
  `global-collisions: ok -- ${owner.size} top-level names across ` +
    `${srcs.length} files, no collisions`
);
