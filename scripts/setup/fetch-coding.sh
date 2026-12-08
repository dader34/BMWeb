#!/bin/bash
# Kept for old instructions: runs scripts/setup/fetch.sh, which fetches
# everything from Hugging Face.
set -euo pipefail
cd "$(dirname "$0")"
echo "note: fetch-coding.sh is now fetch.sh coding -- running that" >&2
exec ./fetch.sh --coding "$@"
