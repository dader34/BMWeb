#!/usr/bin/env python3
"""Checks every SGBD is exported and resolvable live through its group's IDENTIFIKATION."""
import glob
import gzip
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..")
sys.path.insert(0, os.path.join(ROOT, "tools", "sgbd"))

import ecu_tree as T                                          # noqa: E402

passed = 0


def ok(what):
    """Count one passed check."""
    global passed
    passed += 1
    if os.environ.get("V"):
        print("  ok", what)


def fail(what):
    """Print a failure and exit 1."""
    print(f"  FAIL  {what}")
    sys.exit(1)


# Variants an E46 reports, with the group each answers on.
CAR = {
    "gs20": "d_0032",
    "mrs4": "d_00a4",
    "ews3": "d_0044",
    "ihka46_3": "d_005b",
    "kombi46r": "d_0080",
    "lws5_1b": "d_0057",
}


# ---- 1. the whole corpus ships ----
ship = set(T.all_sgbds())
if not ship:
    fail("all_sgbds() is empty -- is vendor/EDIABAS/Ecu present?")
prgs = T._prg_names()
missing = sorted(prgs - ship)
if missing:
    fail(f"{len(missing)} shipped .prg not in all_sgbds(): {missing[:8]}")
ok(f"all_sgbds() ships the whole corpus ({len(ship)} SGBDs)")


# ---- 2. every reported module ships ----
for sgbd in CAR:
    if sgbd not in ship:
        fail(f"{sgbd} is not shipped -- a present module will read as absent")
    if sgbd not in prgs:
        fail(f"{sgbd} names no real .prg under vendor/EDIABAS/Ecu")
ok(f"all {len(CAR)} modules read off the car are shipped")


# ---- 3. each group carries IDENTIFIKATION ----
GROUPS = os.path.join(ROOT, "data", "groups")
for sgbd, group in CAR.items():
    path = os.path.join(GROUPS, f"{group}.json.gz")
    if not os.path.exists(path):
        fail(f"{sgbd}: group {group} not shipped -- nothing to run to resolve it")
    try:
        with gzip.open(path) as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        fail(f"{sgbd}: group {group} unreadable ({e})")
    jobs = data.get("jobs") or {}
    if "IDENTIFIKATION" not in jobs:
        fail(f"{sgbd}: group {group} has no IDENTIFIKATION -- cannot resolve live")
ok(f"each of the {len(CAR)} modules resolves live from its group's "
   "IDENTIFIKATION")


# ---- 4. group_variants() names only real SGBDs ----
gv = T.group_variants()
named = {n for names in gv.values() for n in names}
bogus = sorted(named - prgs)
if bogus:
    fail(f"group_variants() named non-SGBDs (pool leak?): {bogus[:8]}")
reserved = sorted(named & T.RESERVED_NAMES)
if reserved:
    fail(f"EDIABAS literals leaked into group_variants(): {reserved}")
ok(f"group_variants() names only real SGBDs from tables ({len(named)} across "
   f"{len(gv)} groups)")


print(f"\nexport gate: {passed} checks passed")


# ---- a menu row's own script ships under its code ----
sys.path.insert(0, os.path.join(ROOT, "tools", "export"))
import web_export as W                                        # noqa: E402
configs = {}
for p in sorted(glob.glob(os.path.join(ROOT, "data", "chassis-config", "*.json"))):
    try:
        with open(p) as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        continue
    if isinstance(cfg, dict):
        configs[os.path.basename(p)[:-5]] = cfg
rows = W.row_script_stems(configs, set(T.all_sgbds()))
codes = {(c, code) for c, code, _ in rows}
assert ("E46", "ascdsc46") in codes, rows
assert all(code not in set(T.all_sgbds()) for _, code, _ in rows), \
    "a code that is itself an SGBD ships its own script already"
assert all(c and code and s and code != s for c, code, s in rows)
ok(f"row scripts under their own code ({len(rows)} rows, E46 ascdsc46 among them)")
