#!/usr/bin/env python3
"""Fetch the XDF definition library into an offline build's data/ directory.

    python3 scripts/build/fetch_tuning.py <dataset> <dist>/data

From the bmw-files dataset (not bmweb-etk), hence its own step. Ships with
every variant.

FLOOR fails the fetch when too few files arrive: snapshot_download exits 0
when its patterns match nothing.
"""
import os
import sys

from huggingface_hub import snapshot_download

# Anonymous downloads are rate limited; HF_TOKEN, when set, is passed for full
# speed. It stays optional so a fork without the secret still builds.

FLOOR = 20  # a floor below the library's size, so regenerating it does not fail CI


def main():
    if len(sys.argv) != 3:
        raise SystemExit("usage: fetch_tuning.py <dataset> <dist>/data")
    repo, out = sys.argv[1:3]
    snapshot_download(
        repo_id=repo,
        repo_type="dataset",
        local_dir=out,
        allow_patterns=["tuning/xdf/*"],
        token=os.environ.get("HF_TOKEN") or None,
        max_workers=8,
    )
    d = os.path.join(out, "tuning", "xdf")
    names = os.listdir(d) if os.path.isdir(d) else []
    xdf = [n for n in names if n.lower().endswith(".xdf")]
    if len(xdf) < FLOOR:
        raise SystemExit(
            f"error: tuning/xdf has {len(xdf)} definitions, expected at least "
            f"{FLOOR} (the dataset moved, or the pattern matched nothing)"
        )
    if not os.path.exists(os.path.join(d, "index.json")):
        raise SystemExit("error: tuning/xdf/index.json is missing; the library needs it")
    print(f"  tuning/xdf {len(xdf)} definitions")


if __name__ == "__main__":
    main()
