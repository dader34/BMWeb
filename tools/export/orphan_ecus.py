#!/usr/bin/env python3
"""Derive the ORPHAN SGBDs -- every .prg BMW ships that no chassis config names.

A group's IDENTIFIKATION can name any shipped variant, so every .prg needs its
data present. Orphans (ecu_tree.all_sgbds() minus ecu_tree.owners()) get
their data written to data/ecu-src/ here, offline from vendor/:

    <sgbd>.job-code.json.gz   the VM's op array   (sgbd_code.export)
    <sgbd>.meta.json.gz       job/result schema   (sgbd_meta.parse)
    <sgbd>.tables.json.gz     SGBD tables         (_prg_tables)

web_export.py packs them into the _SGBD catch-all .chassis.

    python3 tools/export/orphan_ecus.py            # derive every orphan
    python3 tools/export/orphan_ecus.py 02dde701   # a named subset (still
                                                     # only if it is an orphan)
    python3 tools/export/orphan_ecus.py --list      # just print the orphan set

A .prg that will not load is reported and makes the exit nonzero, without
stopping the sweep.
"""
import os
import glob
import sys
import gzip
import json
import struct

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..")
sys.path.insert(0, os.path.join(HERE, "..", "sgbd"))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))                      # tools/, for _cli

from _cli import parse_args                                   # noqa: E402
import ecu_tree as ET                                          # noqa: E402
import sgbd_spec as SP                                         # noqa: E402
import sgbd_code as C                                          # noqa: E402
import sgbd_meta as M                                          # noqa: E402
from sgbd_export import _prg_tables                            # noqa: E402

SRC = os.path.join(ROOT, "data", "ecu-src")


def orphans():
    """Every shipped SGBD no car claims."""
    return sorted(set(ET.all_sgbds()) - set(ET.owners().keys()))


def _write_gz(sgbd, kind, payload):
    """payload -> data/ecu-src/<sgbd>.<kind>.json.gz (bytes or str)."""
    if isinstance(payload, str):
        payload = payload.encode("utf-8")
    dest = os.path.join(SRC, f"{sgbd}.{kind}.json.gz")
    with open(dest, "wb") as f:
        f.write(gzip.compress(payload, 6))
    return len(payload)


def derive_one(sgbd):
    """Write job-code, meta and tables for one SGBD; returns a summary with any errors."""
    r = {"sgbd": sgbd, "code": 0, "meta": 0, "tables": 0, "errors": []}
    # load once, so a broken container fails here
    try:
        data, _jobs = SP.load(sgbd)
    except SystemExit as e:
        r["errors"].append(f"load: {e}")
        return r
    except (ValueError, struct.error) as e:
        r["errors"].append(f"load: {type(e).__name__}: {e}")
        return r

    # -- job-code, to an explicit path
    dest = os.path.join(SRC, f"{sgbd}.job-code.json.gz")
    try:
        res = C.export(sgbd, all_jobs=True, dest=dest)
        if res:
            r["code"] = res[1]        # job count
        else:
            r["errors"].append("code: no jobs")
    except SystemExit as e:
        r["errors"].append(f"code: {e}")
    except (ValueError, struct.error) as e:
        r["errors"].append(f"code: {type(e).__name__}: {e}")

    # -- meta, from the .prg's description block
    try:
        meta = M.parse(data)
        if meta.get("jobs"):
            meta["format"] = 1
            meta["sgbd"] = sgbd
            r["meta"] = _write_gz(sgbd, "meta", json.dumps(
                meta, ensure_ascii=False, separators=(",", ":")))
        else:
            r["errors"].append("meta: no jobs")
    except (ValueError, struct.error) as e:
        r["errors"].append(f"meta: {type(e).__name__}: {e}")

    # -- tables; a .prg with none is normal
    path = SP.S.sgbd_path(sgbd)
    if path and os.path.exists(path):
        try:
            tables = _prg_tables(path)
            if tables:
                r["tables"] = _write_gz(sgbd, "tables", json.dumps(
                    tables, ensure_ascii=False, separators=(",", ":")))
        except (ValueError, struct.error) as e:
            r["errors"].append(f"tables: {type(e).__name__}: {e}")
    return r


def main():
    """CLI entry: list or derive orphans; returns 1 when any target got no job code."""
    ns = parse_args(__doc__,
                    positional=("sgbd", "*", "orphan SGBDs to derive (default: all)"),
                    flags={"--list": "print the orphan SGBDs and exit",
                           "--missing": "derive every SGBD with no job code in ecu-src, owned or not"})
    if ns.list:
        for o in orphans():
            print(o)
        print(f"\n{len(orphans())} orphans", file=sys.stderr)
        return 0
    named = [a.lower() for a in ns.sgbd]
    # --missing also covers owned variants a group identifies but no menu lists
    if ns.missing:
        have = {os.path.basename(f).split(".")[0]
                for f in glob.glob(os.path.join(SRC, "*.job-code.json.gz"))}
        names = sorted(s for s in ET.all_sgbds() if s.lower() not in have)
        print(f"{len(names)} SGBDs without job code in ecu-src", file=sys.stderr)
        results = [derive_one(s) for s in names]
        bad = [r for r in results if not r["code"]]
        for r in results:
            print(f"  {r['sgbd']:12} code {r['code']:3} jobs  meta {r['meta']//1024:4} KB  "
                  f"tables {r['tables']//1024:4} KB" + (f"  {r['errors']}" if r["errors"] else ""))
        print(f"derived {len(results) - len(bad)}/{len(results)}", file=sys.stderr)
        return 1 if bad else 0

    orph = set(orphans())
    if named:
        # owned SGBDs must not be duplicated into the catch-all
        targets = [n for n in named if n in orph]
        skipped = [n for n in named if n not in orph]
        for s in skipped:
            print(f"  {s}: not an orphan (owned by a chassis) -- skipped")
    else:
        targets = sorted(orph)
    os.makedirs(SRC, exist_ok=True)

    tot_code = tot_meta = tot_tab = 0
    n_code = n_meta = n_tab = 0
    failed = []                     # could not load the .prg at all
    partial = []                    # loaded, but job-code missing
    for i, sgbd in enumerate(targets):
        r = derive_one(sgbd)
        if r["code"]:
            n_code += 1
            tot_code += 1
        if r["meta"]:
            n_meta += 1
            tot_meta += r["meta"]
        if r["tables"]:
            n_tab += 1
            tot_tab += r["tables"]
        # print errors and every 50th SGBD
        if r["errors"] or (i % 50 == 0):
            flag = ("  ERR " + "; ".join(r["errors"])) if r["errors"] else ""
            print(f"  [{i+1}/{len(targets)}] {sgbd:14} "
                  f"{r['code']:3} jobs  meta={'y' if r['meta'] else '-'}  "
                  f"tables={'y' if r['tables'] else '-'}{flag}")
        if not r["code"]:
            # without job-code the VM cannot run this SGBD
            (failed if any(e.startswith("load") for e in r["errors"])
             else partial).append((sgbd, "; ".join(r["errors"]) or "no jobs"))

    print(f"\norphans derived: {n_code} with job-code, {n_meta} with meta, "
          f"{n_tab} with tables (of {len(targets)} targeted)")
    print(f"  meta {tot_meta//1024} KB, tables {tot_tab//1024} KB")
    if partial:
        print(f"\n{len(partial)} loaded but produced NO job-code:",
              file=sys.stderr)
        for s, msg in partial[:40]:
            print(f"  {s}: {msg}", file=sys.stderr)
    if failed:
        print(f"\n{len(failed)} could not load at all:", file=sys.stderr)
        for s, msg in failed[:40]:
            print(f"  {s}: {msg}", file=sys.stderr)
    return 1 if (failed or partial) else 0


if __name__ == "__main__":
    sys.exit(main())
