#!/bin/bash
# Assemble dist-web as CI does, with no running app (release-web.yml).
set -euo pipefail
cd "$(dirname "$0")/../.."

# data/ comes from a pinned archive, not the repo
python3 scripts/setup/fetch_repo_data.py

find data/inpa-ir -name '*.json.gz' -print0 | xargs -0 -r -P 4 -I{} gzip -dkf {}
echo "expanded: $(find data/inpa-ir -name '*.json' | wc -l) IR files"

# EXPORT_DIR: CI's cache of the exported API tree, hard-linked into dist-web.
EXPORT_DIR="${EXPORT_DIR:-}"
rm -rf dist-web && mkdir -p dist-web
if [ -n "$EXPORT_DIR" ] && [ -d "$EXPORT_DIR/api/chassis" ]; then
  echo "exported tree: $(du -sh "$EXPORT_DIR" | cut -f1), restored from the cache"
else
  python3 tools/export/build_ecu_tree.py
  test -d data/chassis/E46
  if [ -n "$EXPORT_DIR" ]; then
    mkdir -p "$EXPORT_DIR"
    python3 tools/export/web_export.py --out "$EXPORT_DIR"
    echo "exported tree: $(du -sh "$EXPORT_DIR" | cut -f1), built"
  else
    python3 tools/export/web_export.py --out dist-web
  fi
fi
if [ -n "$EXPORT_DIR" ]; then cp -al "$EXPORT_DIR/." dist-web/; fi
# Do not set EXPORT_DIR in a dev tree with app/renderer/data filled: cp writes through the links.
cp -R app/renderer/. dist-web/
cp -R app/site/. dist-web/   # the installer, docs and screenshots, beside the app

# Wiring VIN-applicability index; the archives come later.
if [ -f data/wiring-applicability.json.gz ]; then
  mkdir -p dist-web/data/wiring
  cp data/wiring-applicability.json.gz dist-web/data/wiring/applicability.json.gz
fi

# ISTA reference-document bundles, one per chassis.
if ls data/docs/*.docs >/dev/null 2>&1; then
  mkdir -p dist-web/data/docs
  cp data/docs/*.docs dist-web/data/docs/
fi
rm -f dist-web/core/offline-export.js

# Stamp and bundle; sources stay for offline zips.
node scripts/build/stamp-shell.mjs dist-web
VERSION=$(node -p "require('./package.json').version")
echo "dist-web ${VERSION}: $(du -sh dist-web | cut -f1)"
