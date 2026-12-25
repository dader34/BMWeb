#!/bin/bash
# Fetch the Hugging Face datasets the site streams into dist-web/data, for offline builds.
#
#   scripts/build/ci-fetch-hf-data.sh faults   fault lookup + ISTA + VIN index, ~110 MB
#   scripts/build/ci-fetch-hf-data.sh tuning   the XDF definition library, ~29 MB
#   scripts/build/ci-fetch-hf-data.sh ista     the ISTA app's own data, ~360 MB
#   scripts/build/ci-fetch-hf-data.sh ista-all adds the repair manual, ~1.0 GB
#   scripts/build/ci-fetch-hf-data.sh programs the Scanner, WebKFP and Tool32 program packs, ~20 MB
#   scripts/build/ci-fetch-hf-data.sh tis      TIS: program, database, documents and pictures, ~0.75 GB
#   scripts/build/ci-fetch-hf-data.sh spdaten  WebKFP's SP-Daten, packed, ~0.8 GB
#   scripts/build/ci-fetch-hf-data.sh etk      the ETK parts tree, ~5.8 GB
#   scripts/build/ci-fetch-hf-data.sh wiring   the WDS wiring archives, ~150 MB
#   scripts/build/ci-fetch-hf-data.sh wiring-photos   with their photographs, ~1.0 GB
#
# The layout matches the local paths the renderer probes before Hugging Face.
set -euo pipefail
cd "$(dirname "$0")/../.."
DATASET="${HF_DATA:-CraigFf/bmweb-etk}"
BASE="https://huggingface.co/datasets/${DATASET}/resolve/main"
DIST="${DIST:-dist-web}"
test -d "$DIST" || { echo "error: $DIST missing; build it first" >&2; exit 1; }

get() {  # get <remote path> <local path> <min bytes>
  mkdir -p "$(dirname "$2")"
  curl -fsSL --retry 5 --retry-delay 3 -o "$2" "$BASE/$1"
  size=$(stat -c%s "$2" 2>/dev/null || stat -f%z "$2")
  test "$size" -ge "$3" || { echo "error: $1 is only $size bytes" >&2; exit 1; }
  printf '  %-28s %6d KB\n' "$1" $((size / 1024))
}

case "${1:-}" in
  faults)
    echo "==> fault lookup data -> $DIST/data"
    get faults/faultdb.js      "$DIST/data/faultdb.js"           1000000
    get faults/faultindex.js   "$DIST/data/faultindex.js"         500000
    get faults/faultmeta.js    "$DIST/data/faultmeta.js"        5000000
    get faults/faultinfo.js    "$DIST/data/faultinfo.js"       20000000
    get ista/faulttests.json   "$DIST/data/ista/faulttests.json" 5000000
    # the VIN index, for the wiring picker
    get vin-index.json.gz      "$DIST/data/etk/vin-index.json.gz" 3000000
    ;;
  tuning)
    # from bmw-files, not bmweb-etk
    echo "==> XDF definition library -> $DIST/data/tuning/xdf"
    pip install -q 'huggingface_hub>=0.30'
    python3 scripts/build/fetch_tuning.py "${HF_TUNING:-CraigFf/bmw-files}" "$DIST/data"
    rm -rf "$DIST/data/.cache"
    du -sh "$DIST/data/tuning"
    ;;
  ista|ista-all)
    # bundles rather than loose files, which Hugging Face rate-limits;
    # the repair manual only with ista-all
    echo "==> ISTA data -> $DIST/data/ista"
    pip install -q 'huggingface_hub>=0.30'
    WANT='ista/bundles/* ista/ecu-tree/* ista/ecufn/* ista/techdata/*'
    WANT="$WANT ista/extract-bundles/*"
    if [ "${1}" = "ista-all" ]; then WANT="$WANT ista/repair-bundles/*"; fi
    python3 scripts/build/fetch_ista.py "$DATASET" "$DIST/data" "$WANT"
    rm -rf "$DIST/data/.cache"
    du -sh "$DIST/data/ista"
    ;;
  programs)
    # the names the screens ask for (their *_REL constants)
    echo "==> program packs -> $DIST/data"
    for rel in $(grep -ho "_REL = '[^']*'" \
        app/renderer/screens/scanner/scanner-program.js \
        app/renderer/screens/scanner/scanner-assets.js \
        app/renderer/screens/webkfp/winkfp-program.js \
        app/renderer/screens/tool32-program/tool32-program.js \
        app/renderer/screens/ncs-program/ncs-program.js \
        | sed "s/.*'\(.*\)'/\1/"); do
      get "$rel" "$DIST/data/$rel" 100000
    done
    ;;
  tis)
    # the documents come as one archive: 107,000 loose files are rate-limited
    echo "==> TIS -> $DIST/data/tis"
    pip install -q 'huggingface_hub>=0.30'
    python3 - "$DATASET" "$DIST/data" <<'PY'
import glob, os, sys
from huggingface_hub import snapshot_download
repo, out = sys.argv[1:3]
snapshot_download(repo_id=repo, repo_type="dataset", local_dir=out,
                  allow_patterns=["tis/*/program-*.bin.gz", "tis/*/db-*/*",
                                  "tis/*/documents-*.tar"],
                  token=os.environ.get("HF_TOKEN") or None, max_workers=8)
programs = glob.glob(os.path.join(out, "tis", "*", "program-*.bin.gz"))
pieces = glob.glob(os.path.join(out, "tis", "*", "db-*", "p*.zst"))
indexes = glob.glob(os.path.join(out, "tis", "*", "db-*", "index.json"))
if not programs or not indexes or len(pieces) < 1000:
    raise SystemExit(f"error: TIS came short: {len(programs)} programs, "
                     f"{len(indexes)} indexes, {len(pieces)} database pieces")
print(f"  {len(programs)} program, {len(pieces)} database pieces")
PY
    for tar in "$DIST"/data/tis/*/documents-*.tar; do
      test -f "$tar" || { echo "error: no TIS documents archive" >&2; exit 1; }
      tar -xf "$tar" -C "$(dirname "$tar")"
      rm -f "$tar"
      n=$(find "$(dirname "$tar")/DOCS" "$(dirname "$tar")/GRAFIK" -type f | wc -l)
      echo "  documents and pictures: $n"
      test "$n" -ge 100000 || { echo "error: the TIS documents came short" >&2; exit 1; }
    done
    rm -rf "$DIST/data/.cache"
    du -sh "$DIST/data/tis"
    ;;
  spdaten)
    # SPDATEN_MAX_MODULE_MB caps the size of a module family taken
    echo "==> SP-Daten -> $DIST/data/sp-daten"
    python3 scripts/build/fetch_spdaten.py "${HF_FILES:-CraigFf/bmw-files}" "$DIST/data" \
      --max-module-mb "${SPDATEN_MAX_MODULE_MB:-64}"
    # check every pack with the app's own decoder
    node scripts/build/verify_packs.mjs --spdaten "$DIST/data/sp-daten"
    du -sh "$DIST/data/sp-daten"
    ;;
  etk)
    echo "==> ETK parts tree -> $DIST/data/etk"
    pip install -q 'huggingface_hub>=0.30'
    python3 - "$DATASET" "$DIST/data/etk" <<'PY'
import sys, os
from huggingface_hub import snapshot_download
repo, out = sys.argv[1:3]
snapshot_download(repo_id=repo, repo_type="dataset", local_dir=out,
                  ignore_patterns=["bundles/*", "faults/*", "ista/*", "tis/*", ".gitattributes", "README.md"],
                  max_workers=8)
n = sum(1 for f in os.listdir(out) if f.endswith(".etk"))
print(f"{n} .etk bundles")
assert n >= 200, "expected the full 246-chassis ETK set"
for f in ("index.json", "vehicles.json", "vin-index.json.gz"):
    assert os.path.exists(os.path.join(out, f)), f"missing {f}"
PY
    # drop snapshot_download's bookkeeping
    rm -rf "$DIST/data/etk/.cache"
    du -sh "$DIST/data/etk"
    ;;
  wiring|wiring-photos)
    # "wiring" drops the photos to stay under Pages and release size caps;
    # "wiring-photos" keeps them for the complete build
    echo "==> WDS wiring archives -> $DIST/data/wiring"
    PHOTOS=""; if [ "${1}" = "wiring-photos" ]; then PHOTOS="--photos"; fi
    python3 scripts/build/fetch_wiring.py $PHOTOS "${HF_TUNING:-CraigFf/bmw-files}" "$DIST/data/wiring"
    du -sh "$DIST/data/wiring"
    ;;
  *) echo "usage: $0 faults|tuning|ista|ista-all|programs|tis|spdaten|etk|wiring|wiring-photos" >&2; exit 2 ;;
esac
