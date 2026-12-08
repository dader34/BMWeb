#!/usr/bin/env python3
"""Derive the scan target list per chassis: ISTA's tree, plus what only INPA reaches.

ISTA's tree draws one box where INPA's whole-car script can address two
groups (E46 mirror memory: D_SPMFT/D_SPMBT; xenon: D_XEN_L/D_XEN_R), so the
scan list is every tree group plus every group a shipped whole-car script
addresses that no tree entry carries. This writes those extras, read from
the decompiled scripts (.SRC from ipo_source.py: fs_is_lesen("D_XXXX", ...)
and read_identification(...)). Scripts that address modules by SGBD add
nothing.

    python3 tools/ista/scan_union.py --src /tmp/e46.src /tmp/E53.src ...

Writes data/ista/ecu-tree/scan-extras.json: {chassis: [{group, label}]}.
"""
import argparse
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..")

# Sweep calls that name a group first and its label in the last string argument.
SWEEP = re.compile(r'(?:fs_is_lesen|read_identification)\(\s*"(D_[^"]+)"(.*?)\)',
                   re.S)
LABEL = re.compile(r'"([^"]*)"\s*$')


def groups_in(src_text):
    """{group: label} for every group the script addresses by literal name."""
    found = {}
    for m in SWEEP.finditer(src_text):
        g = m.group(1).lower()
        lab = LABEL.search(m.group(2).strip())
        # first mention wins
        found.setdefault(g, lab.group(1) if lab else "")
    return found


def tree_groups(tree):
    """Every group any entry in a parsed tree carries."""
    out = set()
    for e in tree.get("ecus", []):
        for g in e.get("groups", []):
            out.add(str(g).lower())
    return out


def chassis_of(path):
    """The chassis id a .SRC belongs to: its filename stem, upper-cased."""
    return os.path.splitext(os.path.basename(path))[0].upper()


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--src", nargs="+", required=True,
                    help="decompiled whole-car .SRC files (ipo_source.py)")
    ap.add_argument("--trees", default=os.path.join(ROOT, "data", "ista", "ecu-tree"))
    ns = ap.parse_args()

    index_path = os.path.join(ns.trees, "index.json")
    if not os.path.exists(index_path):
        raise SystemExit(f"no tree index at {index_path} (run ecu_tree_extract.py first)")
    index = json.load(open(index_path, encoding="utf-8"))
    chassis_tree = index.get("chassis", {})

    extras = {}
    for path in ns.src:
        if not os.path.exists(path):
            raise SystemExit(f"no such script: {path}")
        ch = chassis_of(path)
        series = chassis_tree.get(ch)
        if not series:
            print(f"  {ch:5} no tree maps this chassis -- skipped")
            continue
        tpath = os.path.join(ns.trees, f"{series}.json")
        if not os.path.exists(tpath):
            raise SystemExit(f"index names tree {series} but {tpath} is missing")
        have = tree_groups(json.load(open(tpath, encoding="utf-8")))
        want = groups_in(open(path, encoding="utf-8", errors="replace").read())
        if not want:
            # an SGBD-addressed script (R50/E87/E90) names no groups at all
            print(f"  {ch:5} addresses no groups by name -- tree alone")
            continue
        gap = {g: lab for g, lab in want.items() if g not in have}
        print(f"  {ch:5} script {len(want):3} groups | tree({series}) {len(have):3} "
              f"| only in script: {len(gap)}")
        if gap:
            extras[ch] = [{"group": g, "label": gap[g]} for g in sorted(gap)]

    out = os.path.join(ns.trees, "scan-extras.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "extras": extras}, f,
                  ensure_ascii=False, separators=(",", ":"))
    total = sum(len(v) for v in extras.values())
    print(f"{total} extra groups across {len(extras)} chassis -> {out}")


if __name__ == "__main__":
    main()
