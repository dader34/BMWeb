#!/usr/bin/env python3
"""Fetch the ISTA datasets into an offline build's data/ directory.

Called by ci-fetch-hf-data.sh (kept apart so the shell script holds only one
heredoc).

    python3 scripts/build/fetch_ista.py <dataset> <dist>/data "<glob> <glob> ..."

Each set must arrive with at least a floor of files, and the two indexes
the scan needs must be present by name, so an empty snapshot fails the
build instead of shipping an offline build that needs the internet.
"""
import os
import sys
import shutil
import zipfile

from huggingface_hub import snapshot_download

# set HF_TOKEN to avoid anonymous rate limits

# minimum file counts per set
FLOORS = {"ecu-tree": 40, "bundles": 20, "ecufn": 500}
# sets unpacked from archives, checked only when asked for
EXTRACT_FLOORS = {"xaml": 100, "infotree": 30, "search": 15, "faultcodes": 500,
                  "testplan": 15, "ecu-names": 15}
# without these the scan falls back to the network
NEEDED = ("ecu-tree/index.json", "ecu-tree/scan-extras.json")


def main():
    if len(sys.argv) != 4:
        raise SystemExit(__doc__.strip().splitlines()[-1])
    repo, out, want = sys.argv[1:4]
    snapshot_download(
        repo_id=repo,
        repo_type="dataset",
        local_dir=out,
        allow_patterns=want.split(),
        token=os.environ.get("HF_TOKEN") or None,
        max_workers=8,
    )
    # unpack the repair manual archives into loose files
    bundles = os.path.join(out, "ista", "repair-bundles")
    if os.path.isdir(bundles):
        dest = os.path.join(out, "ista", "repair")
        os.makedirs(dest, exist_ok=True)
        n = 0
        for name in sorted(os.listdir(bundles)):
            if not name.endswith(".zip"):
                continue
            with zipfile.ZipFile(os.path.join(bundles, name)) as zf:
                zf.extractall(dest)
                n += len(zf.namelist())
        print(f"  repair    {n} files unpacked from archives")
        shutil.rmtree(bundles, ignore_errors=True)

    # the screens' extracts, one archive per set
    extracts = os.path.join(out, "ista", "extract-bundles")
    floors = dict(FLOORS)
    if os.path.isdir(extracts):
        n = 0
        for name in sorted(os.listdir(extracts)):
            if not name.endswith(".zip"):
                continue
            with zipfile.ZipFile(os.path.join(extracts, name)) as zf:
                zf.extractall(os.path.join(out, "ista"))
                n += len(zf.namelist())
        print(f"  extracts  {n} files unpacked from archives")
        shutil.rmtree(extracts, ignore_errors=True)
        floors.update(EXTRACT_FLOORS)
    elif "ista/extract-bundles/*" in want.split():
        raise SystemExit("error: ista/extract-bundles matched nothing; without it the ISTA "
                         "pages have no layouts, trees or search in an offline build")

    ista = os.path.join(out, "ista")
    for sub, floor in floors.items():
        d = os.path.join(ista, sub)
        n = len(os.listdir(d)) if os.path.isdir(d) else 0
        if n < floor:
            raise SystemExit(
                f"error: ista/{sub} has {n} files, expected at least {floor} "
                "(the dataset moved, or the pattern matched nothing)"
            )
        print(f"  {sub:10} {n} files")
    for f in NEEDED:
        if not os.path.exists(os.path.join(ista, f)):
            raise SystemExit(f"error: ista/{f} is missing; the tree scan needs it")
    for sub in ("techdata", "repair"):
        d = os.path.join(ista, sub)
        if os.path.isdir(d):
            print(f"  {sub:10} {len(os.listdir(d))} entries")


if __name__ == "__main__":
    main()
