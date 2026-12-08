#!/usr/bin/env python3
"""Harvest job/result metadata from the SGBDs, offline.

The SGBD declares results the .IPO screens never show (MS45's Ident card
fields ID_EWS_SS, ID_SG_ADR, PRUEFCODE, ...). This asks the running engine,
which answers _JOBS/_RESULTS/_ARGUMENTS with no cable attached. Every field
carries source="sgbd", apart from what INPA showed.

    python3 tools/sgbd/sgbd_harvest.py                 # summary (needs the app running)
    python3 tools/sgbd/sgbd_harvest.py ms450ds0        # one SGBD
    python3 tools/sgbd/sgbd_harvest.py --write         # data/inpa-screens/_sgbd.json
"""
import os
import re
import sys
import json
import glob
import time
import urllib.error
import urllib.parse
import urllib.request

import _engine                            # noqa: E402  engine discovery
from _cli import parse_args                                   # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ECU_DIR = os.path.join(HERE, "..", "..", "vendor", "EDIABAS", "Ecu")
OUT = os.path.join(HERE, "..", "..", "data", "inpa-screens")

# read jobs whose result schemas are harvested
READ_JOB = re.compile(r"^(IDENT|INFO|AIF_LESEN|STATUS_LESEN)$"
                      r"|_LESEN$|^STATUS_|^MW_", re.I)

# never harvest a job that writes, not even its schema
WRITE_JOB = re.compile(r"SCHREIBEN|LOESCHEN|_SETZEN|STEUERN|FLASH|PROGRAMMIER"
                       r"|RESET|AUTHENTIS|ABGLEICH|SLEEP", re.I)

# "KEY : description" is how the engine reports a job's result schema
_RESULT = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$")


def _port():
    """Base URL of the running engine, or None."""
    return _engine.find_base()


def _get(base, path, timeout=90):
    """GET a JSON endpoint from the engine at `base`."""
    with urllib.request.urlopen(base + path, timeout=timeout) as r:
        return json.load(r)


def harvest(base, sgbd):
    """One SGBD's read-job result schemas. Returns None if it will not load."""
    try:
        jobs = _get(base, f"/api/ecu/{sgbd}/jobs")
    except Exception:                       # noqa: BLE001 - unloadable SGBD
        return None
    if not isinstance(jobs, list):
        return None

    wanted = [j for j in jobs
              if not j.startswith("_") and READ_JOB.search(j)
              and not WRITE_JOB.search(j)]

    out = {}
    for job in wanted:
        try:
            # job names may not be URL-safe
            rows = _get(base, f"/api/ecu/{sgbd}/results/"
                              f"{urllib.parse.quote(job, safe='')}")
        except Exception:                   # noqa: BLE001 - job has no schema
            continue
        fields = []
        for row in rows:
            m = _RESULT.match(row.strip())
            if not m:
                continue
            key, desc = m.group(1), m.group(2).strip()
            if key.startswith("_") or key == "JOB_STATUS":
                continue
            fields.append({"key": key, "desc": desc, "job": job,
                           "source": "sgbd"})
        if fields:
            out[job] = fields
    return {"sgbd": sgbd, "jobs": len(jobs), "harvested": out}


def main():
    """CLI entry: harvest one SGBD, or the whole corpus.

    Returns:
        Exit code: 2 without an engine, 1 for an unloadable SGBD.
    """
    ns = parse_args(__doc__,
                    positional=("sgbd", "*", "one SGBD to dump; none = the corpus"),
                    flags={"--write": "write data/inpa-screens/_sgbd.json"})
    args, write = ns.sgbd, ns.write

    base = _port()
    if not base:
        print("the app is not running — start it so the EDIABAS engine can\n"
              "answer _JOBS/_RESULTS offline, or set BMWEB_PORT (or BMWEB_API).",
              file=sys.stderr)
        return 2

    if args:
        rec = harvest(base, args[0])
        if rec is None:
            print(f"could not load SGBD: {args[0]}", file=sys.stderr)
            return 1
        print(json.dumps(rec, ensure_ascii=False, indent=1))
        return 0

    # The vendor tree mixes *.prg and *.PRG; match both, dedupe by lowered stem.
    names = sorted({os.path.basename(f)[:-4].lower()
                    for f in glob.glob(os.path.join(ECU_DIR, "*"))
                    if f.lower().endswith(".prg")})
    recs, failed, t0 = {}, 0, time.time()
    for i, sgbd in enumerate(names, 1):
        rec = harvest(base, sgbd)
        if rec is None or not rec["harvested"]:
            failed += 1
            continue
        recs[sgbd] = rec
        if i % 100 == 0:
            print(f"   {i}/{len(names)}…", file=sys.stderr)

    fields = sum(len(f) for r in recs.values() for f in r["harvested"].values())
    print(f"{len(names)} SGBDs, {len(recs)} harvested "
          f"({failed} with no readable schema) in {time.time() - t0:.0f}s\n")
    print(f"   jobs with schemas {sum(len(r['harvested']) for r in recs.values())}")
    print(f"   result fields     {fields}")

    if write:
        os.makedirs(OUT, exist_ok=True)
        dest = os.path.join(OUT, "_sgbd.json")
        with open(dest, "w", encoding="utf-8") as f:
            json.dump(recs, f, ensure_ascii=False)
        print(f"\nwrote {len(recs)} SGBDs -> {os.path.relpath(dest)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
