#!/bin/bash
# Build the static browser version into dist-web/.
#
#   scripts/build/build-web.sh
#   BMWEB_PORT=51234 scripts/build/build-web.sh   # freeze against a running engine
set -euo pipefail
# BMACW_PORT: the old name, still accepted
BMWEB_PORT="${BMWEB_PORT:-${BMACW_PORT:-}}"

cd "$(dirname "$0")/../.."
ROOT="$PWD"
OUT="dist-web"

if [ -n "${BMWEB_PORT:-}" ]; then
  export BMWEB_PORT
  echo "==> using the engine on 127.0.0.1:$BMWEB_PORT to resolve chassis config"
else
  echo "==> no BMWEB_PORT: using the fetched chassis-config cache"
fi

rm -rf "$OUT"
mkdir -p "$OUT"

echo "==> freezing the API surface"
python3 tools/export/web_export.py --out "$OUT" "$@"

echo "==> copying the renderer"
cp -R "$ROOT/app/renderer/." "$OUT/"
cp -R "$ROOT/app/site/." "$OUT/"   # the installer, docs and screenshots, beside the app

# Stamp the version and bundle the scripts into bundle.js.
echo "==> stamping and bundling the renderer"
node "$ROOT/scripts/build/stamp-shell.mjs" "$OUT"

# Ship large payloads with .gz siblings; a failed gzip fails the build.
echo "==> pre-compressing the large payloads"
find "$OUT" -name "*.js" -size +1M -print0 \
  | xargs -0 -P 8 -I{} gzip -9 -k -f {}
find "$OUT/api" "$OUT/data" -name "*.json" -size +256k -print0 \
  | xargs -0 -P 8 -I{} gzip -9 -k -f {}

SIZE=$(du -sh "$OUT" | cut -f1)
RAW=$(find "$OUT" -name "*.json" -o -name "*.js" | wc -l | tr -d ' ')
cat > "$OUT/README.txt" <<EOF
BMWeb build
===========

Static: serve this directory over HTTP and open index.html.

  python3 -m http.server -d $OUT 8080

Reading ECU data (screens, jobs, fault text) works with no cable and no
server. Running a job needs a K+DCAN cable and a browser with Web Serial
(Chrome/Edge desktop) -- click the cable control to pick the port.

Safety, in one line: unknown jobs are classified as writes and refused;
actuator tests confirm before firing and release when you leave the screen;
permanent writes always confirm; coding writes back up first and re-read to
prove what landed.

Files: $RAW  Size: $SIZE
EOF

echo
echo "==> web build ready: $OUT ($SIZE, $RAW files)"
echo "    serve it:  python3 -m http.server -d $OUT 8080"
