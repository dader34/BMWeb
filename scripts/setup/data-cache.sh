#!/bin/bash
# Expand or drop the working copies of the generated ECU data.
#
#   scripts/setup/data-cache.sh expand   # .json.gz -> .json   (before tools/check.sh)
#   scripts/setup/data-cache.sh clean    # delete the .json, keep the .gz
#   scripts/setup/data-cache.sh status
#
# The tools read .json; the fetched data is .json.gz.
set -euo pipefail
cd "$(dirname "$0")/../.."

DIRS="job-code job-meta sgbd-tables inpa-ir groups"

case "${1:-status}" in
  expand)
    for d in $DIRS; do
      [ -d "data/$d" ] || continue
      find "data/$d" -name '*.json.gz' -print0 \
        | xargs -0 -r -P 8 -I{} gzip -dkf {}
    done
    echo "expanded: $(find $(printf 'data/%s ' $DIRS) -name '*.json' 2>/dev/null | wc -l | tr -d ' ') files"
    ;;
  clean)
    # remove only a .json with a .gz twin; an unpaired one is fresh generator output
    n=0
    for d in $DIRS; do
      [ -d "data/$d" ] || continue
      for f in data/$d/*.json; do
        [ -e "$f" ] || continue
        case "$f" in */index.json) continue;; esac
        if [ -e "$f.gz" ]; then rm -f "$f"; n=$((n+1)); fi
      done
    done
    echo "removed $n working copies; $(du -sh data | cut -f1) left in data/"
    ;;
  status)
    printf '%-16s %8s %8s\n' dir raw gz
    for d in $DIRS; do
      [ -d "data/$d" ] || continue
      printf '%-16s %8s %8s\n' "$d" \
        "$(ls data/$d/*.json 2>/dev/null | wc -l | tr -d ' ')" \
        "$(ls data/$d/*.gz 2>/dev/null | wc -l | tr -d ' ')"
    done
    echo "data/ total: $(du -sh data | cut -f1)"
    ;;
  *)
    echo "usage: $0 {expand|clean|status}" >&2; exit 2;;
esac
