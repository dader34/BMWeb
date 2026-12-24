#!/usr/bin/env python3
"""Checks the web export ships whole-vehicle scripts, with the job code of an SGBD of the same name."""
import gzip
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")

passed = 0


def check(cond, what):
    """Count a passed check, or print the failure and exit 1."""
    global passed
    if not cond:
        print(f"  FAIL  {what}")
        sys.exit(1)
    passed += 1


def write(path, obj):
    """Write JSON, gzipped when the name ends in .gz."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    op = gzip.open if path.endswith(".gz") else open
    with op(path, "wt", encoding="utf-8") as f:
        json.dump(obj, f)


def script(name):
    """A runnable script dump."""
    return {"ecu": name, "procs": {"inpainit": []}, "byid": {"func:0": "inpainit"}}


def add_folder(root, kind, name, job_code):
    """A script's tree folder; with job_code it also holds an SGBD's files."""
    d = os.path.join(root, "data", "chassis", kind, name)
    write(os.path.join(d, "ecu.json"), {"sgbd": name.lower(), "code": name})
    write(os.path.join(d, "screens.json"), {"ecu": name, "screens": {}})
    write(os.path.join(d, "ipoexec.json.gz"), script(name))
    if job_code:
        write(os.path.join(d, "job-code.json.gz"), {"from": "folder"})


def add_sgbd(root, sgbd):
    """An SGBD no car names, in data/ecu-src."""
    base = os.path.join(root, "data", "ecu-src", sgbd)
    write(base + ".job-code.json.gz", {"from": "ecu-src"})
    write(base + ".meta.json.gz", {"jobs": {"INFO": {"results": []}}})
    write(base + ".tables.json.gz", {"T": [["A"]]})


def build_root(root):
    """A small repository: the export scripts and the data they read."""
    for sub in ("export", "sgbd"):
        shutil.copytree(os.path.join(ROOT, "tools", sub),
                        os.path.join(root, "tools", sub),
                        ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copy(os.path.join(ROOT, "tools", "_cli.py"),
                os.path.join(root, "tools", "_cli.py"))
    cfg = os.path.join(root, "data", "chassis-config")
    write(os.path.join(cfg, "index.json"), ["X1"])
    write(os.path.join(cfg, "X1.json"), {"chassis": "X1", "sections": []})
    write(os.path.join(root, "data", "service-functions.json"),
          {"categories": [], "tasks": []})
    add_sgbd(root, "veh1")
    add_sgbd(root, "lib1")
    add_folder(root, "vehicle", "VEH1", True)       # script and SGBD
    add_folder(root, "vehicle", "VEH2", False)      # script only
    add_folder(root, "vehicle", "VEH3", True)       # job code in the folder only
    add_folder(root, "other", "LIB1", True)         # an SGBD: job code only
    add_folder(root, "other", "LIB2", False)        # script only


def packed(out, sgbd):
    """The files the exported index and archives hold for one SGBD."""
    with open(os.path.join(out, "api", "ecu-index.json"), encoding="utf-8") as f:
        cid = json.load(f).get(sgbd)
    if not cid:
        return {}
    with zipfile.ZipFile(os.path.join(out, "api", "chassis", f"{cid}.chassis")) as z:
        with zipfile.ZipFile(io.BytesIO(z.read(f"ecu/{sgbd}.ecu"))) as e:
            return {n: e.read(n) for n in e.namelist()}


with tempfile.TemporaryDirectory() as tmp:
    build_root(tmp)
    out_dir = os.path.join(tmp, "out")
    env = {k: v for k, v in os.environ.items()
           if k not in ("BMWEB_PORT", "BMACW_PORT")}
    run = subprocess.run(
        [sys.executable, os.path.join(tmp, "tools", "export", "web_export.py"),
         "--out", out_dir, "--allow-partial"],
        env=env, capture_output=True, text=True, check=False)
    check(run.returncode == 0, f"the export runs: {run.stdout}{run.stderr}")

    both = packed(out_dir, "veh1")
    check("ipoexec.json" in both, "a vehicle script ships beside its SGBD's job code")
    check(json.loads(both["ipoexec.json"])["ecu"] == "VEH1", "it is that vehicle's script")
    check("ir.json" in both and "ecu.json" in both, "with its screens and record")
    check(json.loads(both["job-code.json"]) == {"from": "ecu-src"},
          "the SGBD's own job code still ships")
    check("jobs.json" in both and "sgbd-tables.json" in both, "with its jobs and tables")

    check("ipoexec.json" in packed(out_dir, "veh2"), "a script-only vehicle ships")
    veh3 = packed(out_dir, "veh3")
    check("ipoexec.json" in veh3 and "job-code.json" in veh3,
          "a vehicle folder with its own job code ships both")
    lib1 = packed(out_dir, "lib1")
    check("job-code.json" in lib1 and "ipoexec.json" not in lib1,
          "a non-vehicle SGBD ships its job code alone")
    check("ipoexec.json" in packed(out_dir, "lib2"), "a script-only library ships")

print(f"test_export_vehicle_scripts: {passed} checks passed")
