#!/usr/bin/env python3
"""Add the job files (.prg) and group files (.grp) ISTA ships to the engine's
data, so it runs ISTA's jobs: the F-, G- and I-series ones INPA's set lacks.

Only files the engine does not have yet are written; INPA's versions of a
job file stay. ISTA's t_grtb tables are merged into data/groups/variants.json,
ISTA's row winning where both have one.

    python3 tools/export/ista_ecus.py <ISTA's EDIABAS Ecu folder>
    python3 tools/export/ista_ecus.py <folder> --only zgw_01,g_zgw

Writes data/ecu-src/<sgbd>.{job-code,meta,tables}.json.gz and
data/groups/<group>.json.gz; a file that will not convert is reported and
makes the exit nonzero, without stopping the sweep.
"""
import gzip
import json
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..")
sys.path.insert(0, os.path.join(HERE, "..", "sgbd"))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import ecu_tree as ET                                          # noqa: E402
import sgbd_survey as S                                        # noqa: E402
import sgbd_code as C                                          # noqa: E402
import orphan_ecus as O                                        # noqa: E402
from sgbd_export import _prg_tables                            # noqa: E402

SRC = os.path.join(ROOT, "data", "ecu-src")
GROUPS = os.path.join(ROOT, "data", "groups")


def use_folder(folder):
    """Point every tool that reads job files at ISTA's folder."""
    S.ECU_DIR = ET.ECU_DIR = folder
    S._PRG_PATHS = S._GRP_PATHS = None
    S._scan_ecu_dir()
    return dict(S._PRG_PATHS), dict(S._GRP_PATHS)


def new_job_files(prg):
    """Job files ISTA has and the engine does not."""
    have = {f[:-len(".job-code.json.gz")] for f in os.listdir(SRC)
            if f.endswith(".job-code.json.gz")}
    return sorted(set(prg) - have)


def new_groups(grp):
    """Group files ISTA has and the engine does not."""
    have = {f[:-len(".json.gz")] for f in os.listdir(GROUPS)
            if f.endswith(".json.gz")}
    return sorted(set(grp) - have)


def export_group(g, path):
    """One group's code and its own tables to data/groups; an error text or None."""
    dest = os.path.join(GROUPS, f"{g}.json.gz")
    try:
        if not C.export(g, all_jobs=True, dest=dest):
            return "no jobs"
        tables = _prg_tables(path)
    except SystemExit as e:
        return f"SystemExit: {e}"
    except (ValueError, struct.error) as e:
        return f"{type(e).__name__}: {e}"
    if tables:
        with gzip.open(dest, "rt", encoding="utf-8") as f:
            out = json.load(f)
        out["tables"] = tables
        with open(dest, "wb") as f:
            f.write(gzip.compress(json.dumps(
                out, ensure_ascii=False, separators=(",", ":")).encode(), 6))
    return None


def merge_variants(grtb_path):
    """Merge ISTA's t_grtb tables into the engine's; ISTA's row wins per key.

    Returns how many rows were added or changed.
    """
    dest = os.path.join(GROUPS, "variants.json")
    with open(dest) as f:
        out = json.load(f)
    tables = out.setdefault("tables", {})
    changed = 0
    for name, rows in _prg_tables(grtb_path).items():
        if not rows:
            continue
        key = next(iter(rows[0]))
        theirs = {r.get(key): r for r in rows}
        ours = tables.get(name, [])
        kept = [r for r in ours if r.get(key) not in theirs]
        before = {json.dumps(r, sort_keys=True) for r in ours}
        changed += sum(json.dumps(r, sort_keys=True) not in before for r in rows)
        tables[name] = kept + rows
    # the two-column rows the engine reads first
    out["rows"] = [{"ADR_VAR_DIAG": r.get("ADR_VAR_DIAG", ""),
                    "SGBD": r.get("SGBD", "")}
                   for r in tables.get("ZUORDNUNGSTABELLE", [])]
    with open(dest, "w") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    return changed


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args or not os.path.isdir(args[0]):
        raise SystemExit(__doc__.strip().splitlines()[-6])
    only = None
    if "--only" in sys.argv:
        only = set(sys.argv[sys.argv.index("--only") + 1].lower().split(","))
    prg, grp = use_folder(os.path.abspath(args[0]))
    O.SRC = SRC
    jobs = [s for s in new_job_files(prg) if not only or s in only]
    groups = [g for g in new_groups(grp) if not only or g in only]
    print(f"{len(jobs)} job files and {len(groups)} group files to add")

    failed = []
    for i, s in enumerate(jobs, 1):
        r = O.derive_one(s)
        if r["errors"]:
            failed.append(f"{s}: {'; '.join(r['errors'])}")
        if i % 50 == 0:
            print(f"  job files {i}/{len(jobs)}")
    for g in groups:
        err = export_group(g, grp[g])
        if err:
            failed.append(f"{g}: {err}")

    # the manifest the engine checks before fetching a group
    index_path = os.path.join(GROUPS, "index.json")
    with open(index_path) as f:
        index = json.load(f)
    made = {f[:-len(".json.gz")] for f in os.listdir(GROUPS)
            if f.endswith(".json.gz")}
    index["groups"] = sorted(set(index["groups"]) | (made & set(grp)))
    with open(index_path, "w") as f:
        json.dump(index, f, separators=(",", ":"))

    added = merge_variants(prg["t_grtb"]) if "t_grtb" in prg and not only else 0
    print(f"added {len(jobs) - sum(1 for x in failed if x.split(':')[0] in jobs)} "
          f"job files, {len(groups)} groups, {added} variant rows added or changed")
    for x in failed:
        print(f"  FAILED {x}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
