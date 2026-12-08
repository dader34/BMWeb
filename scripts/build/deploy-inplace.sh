#!/bin/bash
# Refresh only the bundle, index.html and stylesheets of a served dist-web,
# keeping its fetched data (build-web.sh would delete it).
#
#   scripts/build/deploy-inplace.sh            -> dist-web/
#   scripts/build/deploy-inplace.sh other-dir  -> that dist tree
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT="${1:-dist-web}"
test -f "$OUT/index.html" || { echo "no served tree at $OUT (run build-web.sh once first)"; exit 1; }

node scripts/build/bundle-modules.mjs
mkdir -p "$OUT/css"
rm -f "$OUT"/css/*.gz   # stale pre-compressed twins would shadow the new sheets
cp app/renderer/css/*.css "$OUT/css/"
# rebuild index.html and the bundle from the working tree
cp app/renderer/index.html "$OUT/index.html"
node scripts/build/stamp-shell.mjs "$OUT" --src app/renderer
gzip -9 -k -f "$OUT/bundle.js"
echo "deployed in place to $OUT: bundle.js ($(du -h "$OUT/bundle.js" | cut -f1)), bundle.js.gz, css/, index.html"
