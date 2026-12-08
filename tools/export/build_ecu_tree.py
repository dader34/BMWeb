#!/usr/bin/env python3
"""Lay the generated data out by car: data/chassis/<CHASSIS>/<ECU>/.

The generators write one file per SGBD per kind (data/job-code/msd80.json,
data/job-meta/msd80.json, ...). This gathers them into one folder per ECU per
chassis, so everything about MSD80 in an E90 is in one place.

    python3 tools/export/build_ecu_tree.py            # all chassis
    python3 tools/export/build_ecu_tree.py E46 E90    # just these

Reads the .json working copies, so run scripts/setup/data-cache.sh expand
first if you have cleaned them.

An SGBD used by several cars is written into each of them.
"""
import os
import re
import sys
import json
import gzip
import glob

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "sgbd"))
sys.path.insert(0, os.path.dirname(HERE))                    # tools/, for _cli
ROOT = os.path.join(HERE, "..", "..")
import ecu_tree as T                                          # noqa: E402
from _cli import parse_args                                   # noqa: E402

# what lands in an ECU folder, and where it comes from
SOURCES = [
    ("job-code.json",  "job-code"),
    ("meta.json",      "job-meta"),
    ("tables.json",    "sgbd-tables"),
    ("specs.json",     "job-specs"),
]


# per-SGBD sources the tree is built from
SRC = os.path.join(ROOT, "data", "ecu-src")

# tree filename -> its name in ecu-src
SRC_NAME = {
    "job-code": "job-code.json.gz",
    "job-meta": "meta.json.gz",
    "sgbd-tables": "tables.json.gz",
    "job-specs": "specs.json.gz",
}


def load(kind, sgbd):
    """A generator's output for one SGBD, decompressed."""
    name = SRC_NAME.get(kind)
    if name:
        p = os.path.join(SRC, f"{sgbd}.{name}")
        if os.path.exists(p):
            with gzip.open(p, "rb") as f:
                return f.read()
    # old flat folders, if present
    base = os.path.join(ROOT, "data", kind, f"{sgbd}.json")
    for q in (base, base + ".gz"):
        if os.path.exists(q):
            op = gzip.open if q.endswith(".gz") else open
            with op(q, "rb") as f:
                return f.read()
    return None


def ir_for(code, sgbd, stems):
    """The IR is named by IPO stem, which is the ECU code or an SGBD stem."""
    cand = [code.lower(), sgbd]
    for suf in ("ds0", "ds2", "ds1", "_n", "ds"):
        if sgbd.endswith(suf):
            cand.append(sgbd[:-len(suf)])
    for c in cand:
        if c in stems:
            return stems[c]
    return None


def main():
    """CLI entry: build the tree; returns 1 when a source kind or an ECU folder is empty."""
    ns = parse_args(__doc__, positional=("chassis", "*", "chassis ids to build (default: all)"))
    want = {a.upper() for a in ns.chassis}

    ir_dir = os.path.join(ROOT, "data", "inpa-ir")
    stems = {}
    # runnable dumps (<stem>.ipoexec.json.gz), keyed like the IRs
    xstems = {}
    if os.path.isdir(ir_dir):
        for f in os.listdir(ir_dir):
            if f.endswith(".ipoexec.json.gz"):
                xstems.setdefault(f[:-len(".ipoexec.json.gz")].lower(),
                                  os.path.join(ir_dir, f))
            # only the .gz form is read
            elif f.endswith(".ipoexec.json"):
                continue
            elif f.endswith(".json"):
                stems[f[:-5].lower()] = os.path.join(ir_dir, f)
            elif f.endswith(".json.gz"):
                stems.setdefault(f[:-8].lower(), os.path.join(ir_dir, f))

    i18n_dir = os.path.join(ROOT, "data", "inpa-i18n")
    i18n = {f[:-5].lower(): os.path.join(i18n_dir, f)
            for f in os.listdir(i18n_dir)} if os.path.isdir(i18n_dir) else {}

    # fault maps declare the sgbd they cover
    faults = {}
    for p in [q for d in os.walk(os.path.join(ROOT, "data", "faults"))
              for q in (os.path.join(d[0], f) for f in d[2])
              if q.endswith(".json")]:
        try:
            with open(p) as f:
                faults[(json.load(f).get("sgbd") or "").lower()] = p
        except (OSError, ValueError) as e:
            print(f"  WARNING: fault map {p} unreadable "
                  f"({type(e).__name__}: {e}) -- skipped")

    # a kind that loads for nobody means its source folder is gone
    kind_hit = {kind: 0 for _, kind in SOURCES}
    kind_miss = {kind: 0 for _, kind in SOURCES}
    empty_dirs = []

    n_ecu = n_file = 0
    for cid, ecus in sorted(_by_chassis().items()):
        if want and cid.upper() not in want:
            continue
        for code, sgbd, meta in ecus:
            d = os.path.join(T.TREE, cid, code)
            os.makedirs(d, exist_ok=True)
            put = lambda name, payload: _write(d, name, payload)   # noqa: E731

            put("ecu.json", json.dumps(meta, ensure_ascii=False,
                                       separators=(",", ":")).encode())
            n_file += 1
            n_content = 0        # files besides ecu.json
            for name, kind in SOURCES:
                b = load(kind, sgbd)
                if not b:
                    kind_miss[kind] += 1
                    continue
                kind_hit[kind] += 1
                n_content += 1
                # only job-code is gzipped
                if name == "job-code.json":
                    put(name + ".gz", gzip.compress(b, 6))
                else:
                    put(name, b)
                n_file += 1
            p = ir_for(code, sgbd, stems)
            if p:
                b = (gzip.open(p, "rb") if p.endswith(".gz")
                     else open(p, "rb")).read()
                put("screens.json", b)
                n_file += 1
                n_content += 1
            xp = ir_for(code, sgbd, xstems)
            if xp:
                with open(xp, "rb") as f:
                    put("ipoexec.json.gz", f.read())
                n_file += 1
                n_content += 1
            for src, name in ((i18n, "i18n.json"), (faults, "faults.json")):
                q = src.get(code.lower()) or src.get(sgbd)
                if q:
                    with open(q, "rb") as f:
                        put(name, f.read())
                    n_file += 1
                    n_content += 1
            if not n_content:
                empty_dirs.append(f"{cid}/{code}")
            n_ecu += 1
        print(f"  {cid:6} {len(ecus):3} ecus")

    # -- ECUs no chassis claims --
    # unclaimed ECUs go under other/, per-car screens under vehicle/
    if not want:
        claimed = set()
        for cid, ecus in _by_chassis().items():
            for code, sgbd, _ in ecus:
                claimed.add(code.lower())
                claimed.add(sgbd)
        chassis_ids = {os.path.basename(q)[:-5].upper()
                       for q in glob.glob(os.path.join(T.CONFIG, "*.json"))} - {"INDEX"}

        def bucket(stem_name):
            """"vehicle" for a per-car stem, else "other"."""
            u = stem_name.upper()
            if u in chassis_ids or any(u.startswith(c + "_") for c in chassis_ids):
                return "vehicle"
            return "other"

        n_other = 0
        counts = {}
        for stem, p in sorted(stems.items()):
            if stem in claimed:
                continue
            name0 = os.path.basename(p).split(".")[0]
            d = os.path.join(T.TREE, bucket(name0), name0)
            os.makedirs(d, exist_ok=True)
            b = (gzip.open(p, "rb") if p.endswith(".gz") else open(p, "rb")).read()
            _write(d, "screens.json", b)
            xp = xstems.get(stem)
            if xp:
                with open(xp, "rb") as f:
                    _write(d, "ipoexec.json.gz", f.read())
                n_file += 1
            kind0 = bucket(name0)
            _write(d, "ecu.json", json.dumps(
                {"code": name0, "sgbd": stem, "chassis": None,
                 "kind": kind0,
                 "note": ("INPA's whole-vehicle screens for this car, not an "
                          "ECU") if kind0 == "vehicle" else
                         "decompiled, but no chassis config references it"},
                ensure_ascii=False, separators=(",", ":")).encode())
            n_file += 2
            for name, kind in SOURCES:
                raw = load(kind, stem)
                if not raw:
                    continue
                kind_hit[kind] += 1
                if name == "job-code.json":
                    _write(d, name + ".gz", gzip.compress(raw, 6))
                else:
                    _write(d, name, raw)
                n_file += 1
            counts[kind0] = counts.get(kind0, 0) + 1
            n_other += 1
        for b in ("other", "vehicle"):
            if counts.get(b):
                what = ("no chassis references them" if b == "other"
                        else "whole-vehicle INPA screens, not ECUs")
                print(f"  {b:7} {counts[b]:3} ({what})")
        if n_other:
            n_ecu += n_other

    print(f"\n{n_ecu} ecu folders, {n_file} files -> data/chassis/")

    # -- check --
    # fail when a source kind loaded for no ECU or a folder holds only ecu.json
    bad = False
    for _, kind in SOURCES:
        h, m = kind_hit[kind], kind_miss[kind]
        tag = ""
        if h == 0:
            tag = "  MISSING ENTIRELY (is data/ecu-src populated?)"
            bad = True
        print(f"  {kind:12} {h:4} loaded, {m:4} absent{tag}")
    if empty_dirs:
        bad = True
        print(f"  {len(empty_dirs)} ECU folders got NO data at all: "
              f"{', '.join(empty_dirs[:10])}"
              + (" ..." if len(empty_dirs) > 10 else ""))
    if bad:
        print("TREE INCOMPLETE: exiting 1")
        return 1
    return 0


def _write(d, name, payload):
    """Write `payload` bytes as `<d>/<name>`."""
    with open(os.path.join(d, name), "wb") as f:
        f.write(payload)


_ECU_NAME_CACHE = {}


def _own_name(sgbd):
    """The SGBD's own model name without its " fuer ..." tail, or None."""
    key = sgbd.lower()
    if key in _ECU_NAME_CACHE:
        return _ECU_NAME_CACHE[key]
    name = None
    path = os.path.join(ROOT, "data", "ecu-src", key + ".meta.json.gz")
    if os.path.exists(path):
        try:
            with gzip.open(path, "rt", encoding="utf-8") as f:
                ecu = (json.load(f).get("ecu") or {})
            raw = ecu.get("ECU") if isinstance(ecu, dict) else None
            if raw:
                name = re.split(r"\s+(?:fuer|für|mit)\s+", raw.strip(), 1)[0].strip()
        except (OSError, ValueError):
            name = None
    _ECU_NAME_CACHE[key] = name
    return name


def _by_chassis():
    """{chassis: [(code, sgbd, ecu_meta), ...]} from the resolved config."""
    import glob
    out = {}
    gvars = T.group_variants()
    for p in sorted(glob.glob(os.path.join(T.CONFIG, "*.json"))):
        cid = os.path.basename(p)[:-5]
        if cid == "index":
            continue
        with open(p) as f:
            cfg = json.load(f)
        # variants the menu lists already have their own folder
        menu_sgbds = {(e.get("sgbd") or "").lower()
                      for sec in cfg.get("sections", [])
                      for e in sec.get("ecus", []) if e.get("sgbd")}

        def _family_label(grp):
            """The one label every menu entry of group `grp` shares, or None."""
            labels = set()
            for sec in cfg.get("sections", []):
                for e in sec.get("ecus", []):
                    if (e.get("group") or "").upper() == grp.upper() and e.get("label"):
                        labels.add(re.sub(r"\s*\([^)]*\)\s*$", "", e["label"]).strip())
            return next(iter(labels)) if len(labels) == 1 else None

        rows = []
        seen = set()
        for sec in cfg.get("sections", []):
            for e in sec.get("ecus", []):
                sgbd = (e.get("sgbd") or "").lower()
                if not sgbd or sgbd in seen:
                    continue
                seen.add(sgbd)
                rows.append((e["code"], sgbd, {
                    "code": e["code"], "label": e.get("label"),
                    "section": sec.get("name"), "sgbd": sgbd,
                    "group": e.get("group"), "chassis": cid}))
                # a folder per variant the group can identify without a menu row
                grp = (e.get("group") or "")
                fam = _family_label(grp) if grp else None
                for v in sorted(gvars.get(grp.lower(), ())):
                    if v in menu_sgbds or v in seen:
                        continue
                    seen.add(v)
                    label = ("%s (%s)" % (fam, v)) if fam else (_own_name(v) or v.upper())
                    rows.append((v, v, {
                        "code": v, "label": label,
                        "section": sec.get("name"), "sgbd": v,
                        "group": grp, "chassis": cid,
                        "identifiedVariantOf": e["code"]}))
        out[cid] = rows
    return out


if __name__ == "__main__":
    sys.exit(main())
