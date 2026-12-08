#!/usr/bin/env python3
"""Recover ISTA test modules for one chassis, several, or the whole corpus.

    python3 tools/ista/abl_batch.py --chassis E46            # every module whose validity rule names E46
    python3 tools/ista/abl_batch.py --chassis E46,E39,E90
    python3 tools/ista/abl_batch.py --all                    # all 20,414 DLLs
    python3 tools/ista/abl_batch.py --chassis E46 --links-only   # refresh the per-chassis link lists only

Per module: DLL out of the installer archive (7zz) -> ilspycmd decompilation
(cached) -> abl_extract.extract_module -> data/ista/abl/<MODULE>.json.gz.
Also writes index.json, <CHASSIS>.json (the chassis's modules with the
diagnosis objects and fault codes linking to them) and failures.json (every
incomplete module with its reason).

Cached decompilations are checked with cs_complete() and redone when
truncated; a module that never decompiles whole is a named failure.

Environment: BMWFILES (root of the BMW file store), ISTA_INSTALLER (the ISTA-D .7z), ILSPYCMD,
DOTNET_ROOT, ISTA_DIAGDOC, ISTA_XMLVAL_EN. Options: --dlls DIR (already extracted DLLs), --cs DIR
(decompilation cache), --out DIR, --jobs N.
"""
import argparse
import gzip
import json
import os
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from multiprocessing import Pool

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import abl_extract as A  # noqa: E402

ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
INSTALLER = os.environ.get("ISTA_INSTALLER", os.path.join(A.BMWFILES, "ista/installers/ISTA-D 4.15.16.7z"))
SEVENZ = os.environ.get("SEVENZ", "7zz")
CHASSIS = ["E31", "E34", "E36", "E38", "E39", "E46", "E52", "E53", "E60", "E65", "E70", "E83", "E85", "E87", "E89",
           "E90", "F01", "F07", "F10", "F25", "F30", "K25", "K40", "R50", "R56", "RR1"]


# ----------------------------------------------------------------------------
# database side: chassis ids, module sets, links
# ----------------------------------------------------------------------------

def abl_shard(name):
    """The shard sub-directory for a module's graph.

    Keep in step with istaAblShard in screens/ista/plan.js.
    """
    h = 0
    for ch in str(name).replace("_", "-"):
        h = (h * 31 + ord(ch)) & 0xFFFFFFFF
    return "%02x" % (h & 0xFF)


def chassis_ids(db):
    rows = db.execute("select NAME, ID from XEP_CHARACTERISTICS where NAME in (%s) and NODECLASS=40128130"
                      % ",".join("?" * len(CHASSIS)), CHASSIS).fetchall()
    ids = {name: cid for name, cid in rows}
    missing = [c for c in CHASSIS if c not in ids]
    if missing:
        raise SystemExit("chassis without a characteristic row: %s" % missing)
    return ids


def le_hex(cid):
    return struct.pack("<q", int(cid)).hex().upper()


def all_modules(db):
    """Every ABL infoobject with the chassis its validity rule names."""
    ids = chassis_ids(db)
    needles = {name: le_hex(cid) for name, cid in ids.items()}
    out = OrderedDict()
    q = ("select i.ID, i.IDENTIFIER, i.TITLE_ENGB, i.CONTROLID, hex(r.RULE) from XEP_INFOOBJECTS i "
         "left join XEP_RULES r on r.ID=i.ID where i.IDENTIFIER like 'ABL-%' order by i.IDENTIFIER")
    for iid, ident, title, control_id, rule in db.execute(q):
        chassis = [name for name, h in needles.items() if rule and h in rule]
        out[ident] = {"id": iid, "identifier": ident, "title": title, "control_id": control_id, "chassis": chassis}
    return out


def dll_name(identifier):
    return identifier.replace("-", "_", 2) + ".dll"


# Document classes a module can ask for, with the pane each fills.
DOC_CLASSES = {
    "Schaltplan": "diagram",
    "SchaltplanLanguage": "diagram",
    "Funktionsbeschreibung": "function",
    "Einbauort": "location",
    "Steckeransicht": "connector",
    "Pinbelegung": "pinout",
    "Fehlerbehebung": "troubleshooting",
    "Reparaturanleitung": "repair",
    "Serviceinformation": "service",
    "Reparaturhinweis": "repairnote",
    "FahrzeugtechnikDiagnose": "diagnosis",
}


def links_for(db, module_rows):
    """diagnosis objects and fault codes linking to the given modules (by infoobject id)."""
    ids = [m["id"] for m in module_rows]
    db.execute("drop table if exists temp.mods")
    db.execute("create temp table mods (ID integer primary key)")
    db.executemany("insert into temp.mods values (?)", [(i,) for i in ids])
    diag = {}
    q = ("select r.INFOOBJECTID, d.ID, d.CONTROLID, d.NAME, d.TITLE_ENGB from XEP_REFINFOOBJECTS r "
         "join temp.mods m on m.ID=r.INFOOBJECTID join XEP_DIAGNOSISOBJECTS d on d.CONTROLID=r.ID "
         "where r.LINK_TYPE_ID='DiagobjServiceprogramLink'")
    for mid, did, dcid, dname, dtitle in db.execute(q):
        diag.setdefault(mid, []).append({"id": did, "control_id": dcid, "name": dname, "title": dtitle})
    faults = {}
    # fault code -> diagnosis object -> module
    q = ("select r.INFOOBJECTID, f.CODE, v.NAME, f.ID from XEP_REFINFOOBJECTS r "
         "join temp.mods m on m.ID=r.INFOOBJECTID "
         "join XEP_REFDIAGOBJECTS rd on rd.DIAGNOSISOBJECTCONTROLID=r.ID "
         "join XEP_FAULTCODES f on f.ID=rd.ID left join XEP_ECUVARIANTS v on v.ID=f.ECUVARIANTID "
         "where r.LINK_TYPE_ID='DiagobjServiceprogramLink'")
    for mid, code, variant, fid in db.execute(q):
        faults.setdefault(mid, {})[(code, variant)] = {"code": code, "ecu_variant": variant, "fault_id": fid, "via": "diagobj"}
    # fault code -> module directly (fault-symptom modules)
    q = ("select r.INFOOBJECTID, f.CODE, v.NAME, f.ID from XEP_REFINFOOBJECTS r "
         "join temp.mods m on m.ID=r.INFOOBJECTID join XEP_FAULTCODES f on f.ID=r.ID "
         "left join XEP_ECUVARIANTS v on v.ID=f.ECUVARIANTID where r.LINK_TYPE_ID='FaultcodeFkbLink'")
    for mid, code, variant, fid in db.execute(q):
        faults.setdefault(mid, {}).setdefault((code, variant), {"code": code, "ecu_variant": variant, "fault_id": fid, "via": "fkb"})
    # second hop: the documents those diagnosis objects link to
    docs = {}
    seen = set()
    q = ("select r.INFOOBJECTID, io.ID, io.IDENTIFIER, io.TITLE_ENGB, n.NAME "
         "from XEP_REFINFOOBJECTS r "
         "join temp.mods m on m.ID=r.INFOOBJECTID "
         "join XEP_REFINFOOBJECTS rd on rd.ID=r.ID "
         "  and rd.LINK_TYPE_ID='DiagobjDocumentLink' "
         "join XEP_INFOOBJECTS io on io.ID=rd.INFOOBJECTID "
         "join XEP_NODECLASSES n on n.ID=io.NODECLASS "
         "where r.LINK_TYPE_ID='DiagobjServiceprogramLink'")
    for mid, did, dident, dtitle, cls in db.execute(q):
        if (mid, did) in seen:
            continue
        seen.add((mid, did))
        docs.setdefault(mid, []).append({
            "id": did,
            "identifier": dident or "",
            "title": (dtitle or "").strip(),
            "type": DOC_CLASSES.get(cls, cls.lower()),
        })
    # sort by identifier for a stable order (PRIORITY is always NULL)
    for row in docs.values():
        row.sort(key=lambda d: (d["type"], d["identifier"], d["id"]))
    return diag, faults, docs


# ----------------------------------------------------------------------------
# file side: extraction, decompilation, workers
# ----------------------------------------------------------------------------

def extract_dlls(names, dll_dir):
    missing = [n for n in names if not os.path.exists(os.path.join(dll_dir, n))]
    if not missing:
        return 0
    os.makedirs(dll_dir, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", suffix=".list", delete=False) as fh:
        for n in missing:
            fh.write("Rheingold/Testmodule/%s\n" % n)
        lst = fh.name
    subprocess.run([SEVENZ, "e", "-y", "-o" + dll_dir, INSTALLER, "@" + lst], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    os.unlink(lst)
    return len(missing)


cs_complete = A.cs_complete


def cs_path(cs_dir, dll, verify=True):
    base = os.path.splitext(dll)[0]
    for cand in (base + ".decompiled.cs", base + ".cs"):
        p = os.path.join(cs_dir, cand)
        if os.path.exists(p) and os.path.getsize(p) > 0 and (not verify or cs_complete(p)):
            return p
    return None


def decompile_all(names, dll_dir, cs_dir, jobs, rounds=3):
    """Decompile what is not cached whole, retrying truncated output.

    Pass ilspycmd one DLL per run; with several it truncates all but the last.
    """
    os.makedirs(cs_dir, exist_ok=True)
    env = dict(os.environ, DOTNET_ROOT=A.DOTNET_ROOT)

    def run(name):
        subprocess.run([A.ILSPY, "-o", cs_dir, os.path.join(dll_dir, name)],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env, check=False)

    done = 0
    for _ in range(rounds):
        todo = [n for n in names
                if cs_path(cs_dir, n) is None and os.path.exists(os.path.join(dll_dir, n))]
        if not todo:
            break
        with ThreadPoolExecutor(max_workers=jobs) as ex:
            list(ex.map(run, todo))
        done += len(todo)
    return done


_TEXTS = None


def _worker(args):
    global _TEXTS
    cs, dll, chassis, out_dir = args
    try:
        if _TEXTS is None:
            _TEXTS = A.Texts()
        result = A.extract_module(cs, _TEXTS, dll=dll, chassis=chassis)
        name = result["module"]
        shard_dir = os.path.join(out_dir, abl_shard(name))
        os.makedirs(shard_dir, exist_ok=True)
        with gzip.open(os.path.join(shard_dir, name + ".json.gz"), "wt", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False)
        io = result.get("infoobject") or {}
        return {"identifier": result["identifier"], "module": name, "title": io.get("title"), "dll": dll,
                "chassis": chassis, "steps": len(result["step_order"]), "complete": result["complete"],
                "findings": result["findings"], "dead_steps": result["dead_steps"],
                "texts_missing": len(result.get("texts_missing", [])), "infoobject": bool(io)}
    except Exception as ex:  # noqa
        return {"identifier": A.identifier_of(os.path.splitext(dll)[0]), "module": os.path.splitext(dll)[0], "dll": dll,
                "chassis": chassis, "steps": 0, "complete": False,
                "findings": [{"step": "*", "reason": "crash", "detail": "%s: %s" % (type(ex).__name__, ex)}], "dead_steps": []}


# ----------------------------------------------------------------------------
# outputs
# ----------------------------------------------------------------------------

def write_index(out_dir, rows):
    path = os.path.join(out_dir, "index.json")
    index = {}
    if os.path.exists(path):
        index = json.load(open(path))
    for r in rows:
        index[r["identifier"]] = {"title": r.get("title"), "dll": r["dll"], "chassis": r["chassis"], "steps": r["steps"],
                                  "complete": r["complete"], "findings": r["findings"], "dead_steps": r["dead_steps"]}
    with open(path, "w") as fh:
        json.dump(OrderedDict(sorted(index.items())), fh, indent=0, ensure_ascii=False)
    return index


def write_failures(out_dir, index):
    fails = OrderedDict((k, v) for k, v in sorted(index.items()) if not v["complete"])
    with open(os.path.join(out_dir, "failures.json"), "w") as fh:
        json.dump(fails, fh, indent=1, ensure_ascii=False)
    return fails


def write_chassis(db, out_dir, chassis, modules, index):
    rows = [m for m in modules.values() if chassis in m["chassis"]]
    diag, faults, docs = links_for(db, rows)
    entries = []
    for m in rows:
        ix = index.get(m["identifier"], {})
        entries.append(OrderedDict([
            ("identifier", m["identifier"]), ("title", m["title"]), ("dll", dll_name(m["identifier"])),
            ("steps", ix.get("steps")), ("complete", ix.get("complete")),
            ("diag_objects", diag.get(m["id"], [])),
            ("documents", docs.get(m["id"], [])),
            ("fault_codes", sorted(faults.get(m["id"], {}).values(), key=lambda f: (f["ecu_variant"] or "", f["code"] or ""))),
        ]))
    # the app's slim file; full records go to <CHASSIS>.full.json
    with gzip.open(os.path.join(out_dir, chassis + ".full.json.gz"),
                   "wt", encoding="utf-8") as fh:
        json.dump({"chassis": chassis, "modules": entries}, fh, ensure_ascii=False)

    app_modules = OrderedDict()
    for e in sorted(entries, key=lambda x: x["identifier"]):
        objs = e["diag_objects"]
        app_modules[e["identifier"]] = OrderedDict([
            ("complete", e["complete"]),
            # the row's component: the module's diagnosis object, in English
            ("component", (objs[0]["title"] if objs else "") or ""),
            ("documents", e["documents"]),
            ("priority", 0),
            ("steps", e["steps"]),
            ("title", e["title"]),
        ])
        if not e["documents"]:
            del app_modules[e["identifier"]]["documents"]

    # fault code -> modules that test it, keyed by hex (the database stores
    # decimal), both variant-qualified and bare
    by_fault = {}
    for e in entries:
        for f in e["fault_codes"]:
            if f["code"] is None:
                continue
            try:
                code = format(int(str(f["code"])), "X")
            except ValueError:
                code = str(f["code"]).upper()
            by_fault.setdefault(code, set()).add(e["identifier"])
            variant = f["ecu_variant"]
            if variant:
                key = "%s:%s" % (variant, code)
                by_fault.setdefault(key, set()).add(e["identifier"])
    faults = OrderedDict((k, sorted(v)) for k, v in sorted(by_fault.items()))

    # gzipped like the module files beside it
    with gzip.open(os.path.join(out_dir, chassis + ".json.gz"),
                   "wt", encoding="utf-8") as fh:
        json.dump(
            {"chassis": chassis, "faults": faults, "modules": app_modules},
            fh, ensure_ascii=False,
        )
    return entries



def write_vehicle_states(db, out_dir):
    """Write the part and state names vehicle_state steps refer to, by id."""
    out = {
        "parts": {str(i): (t or "").strip() for i, t in db.execute(
            "SELECT ID, TITLE_ENGB FROM XEP_VEHICLEPART ORDER BY ID")},
        "states": {str(i): (t or "").strip() for i, t in db.execute(
            "SELECT ID, TITLE_ENGB FROM XEP_VEHICLESTATE ORDER BY ID")},
    }
    with open(os.path.join(out_dir, "vehicle-states.json"), "w") as fh:
        json.dump(out, fh, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--chassis", help="comma separated chassis names (see CHASSIS)")
    ap.add_argument("--all", action="store_true", help="the whole corpus")
    ap.add_argument("--dlls", default=os.path.join(ROOT, "data/ista/abl-work/dlls"))
    ap.add_argument("--cs", default=os.path.join(ROOT, "data/ista/abl-work/cs"))
    ap.add_argument("--out", default=os.path.join(ROOT, "data/ista/abl"))
    ap.add_argument("--jobs", type=int, default=max(2, (os.cpu_count() or 4) - 2))
    ap.add_argument("--links-only", action="store_true")
    ap.add_argument("--limit", type=int, default=0, help="first N modules only (smoke test)")
    args = ap.parse_args(argv)
    if not args.chassis and not args.all:
        ap.error("--chassis or --all")
    t0 = time.time()
    db = sqlite3.connect(A.DIAGDOC)
    modules = all_modules(db)
    wanted = list(CHASSIS) if args.all else [c.strip().upper() for c in args.chassis.split(",")]
    for c in wanted:
        if c not in CHASSIS:
            ap.error("unknown chassis %s" % c)
    if args.all:
        selected = list(modules.values())
    else:
        selected = [m for m in modules.values() if any(c in m["chassis"] for c in wanted)]
    if args.limit:
        selected = selected[: args.limit]
    os.makedirs(args.out, exist_ok=True)
    print("modules: %d selected of %d in the database (%s)" % (len(selected), len(modules), "all" if args.all else ",".join(wanted)))
    if not args.links_only:
        names = [dll_name(m["identifier"]) for m in selected]
        t = time.time()
        n = extract_dlls(names, args.dlls)
        have = [nm for nm in names if os.path.exists(os.path.join(args.dlls, nm))]
        print("dlls: %d extracted now, %d present, %d missing from the archive (%.0fs)" % (n, len(have), len(names) - len(have), time.time() - t))
        t = time.time()
        n = decompile_all(names, args.dlls, args.cs, args.jobs)
        print("decompiled: %d now (%.0fs)" % (n, time.time() - t))
        work, undecompiled = [], []
        for m in selected:
            dll = dll_name(m["identifier"])
            cs = cs_path(args.cs, dll)
            if cs:
                work.append((cs, dll, m["chassis"], args.out))
            else:
                # no whole decompilation: record it as a failure
                reason = ("dll-missing" if not os.path.exists(os.path.join(args.dlls, dll))
                          else "decompile-incomplete")
                undecompiled.append({"identifier": m["identifier"], "module": os.path.splitext(dll)[0],
                                     "title": m["title"], "dll": dll, "chassis": m["chassis"], "steps": 0,
                                     "complete": False, "dead_steps": [], "texts_missing": 0, "infoobject": True,
                                     "findings": [{"step": "*", "reason": reason, "detail": dll}]})
        if undecompiled:
            print("no decompilation: %d modules (%s)" % (len(undecompiled),
                  ", ".join(sorted({u["findings"][0]["reason"] for u in undecompiled}))))
        t = time.time()
        with Pool(args.jobs) as pool:
            rows = pool.map(_worker, work, chunksize=8)
        print("recovered: %d modules (%.0fs), complete %d, not complete %d" % (len(rows), time.time() - t,
              sum(1 for r in rows if r["complete"]), sum(1 for r in rows if not r["complete"])))
        index = write_index(args.out, rows + undecompiled)
    else:
        index = json.load(open(os.path.join(args.out, "index.json"))) if os.path.exists(os.path.join(args.out, "index.json")) else {}
    write_vehicle_states(db, args.out)
    fails = write_failures(args.out, index)
    for c in wanted:
        entries = write_chassis(db, args.out, c, modules, index)
        done = sum(1 for e in entries if e["complete"] is not None)
        comp = sum(1 for e in entries if e["complete"])
        print("%s: %d modules, %d recovered, %d complete, %d with fault links" % (c, len(entries), done, comp, sum(1 for e in entries if e["fault_codes"])))
    size = sum(os.path.getsize(os.path.join(args.out, f)) for f in os.listdir(args.out))
    print("failures: %d | data/ista/abl: %.1f MB | total %.0fs" % (len(fails), size / 1e6, time.time() - t0))
    for k, v in list(fails.items())[:60]:
        gaps = [f for f in v["findings"] if f["reason"] not in A.DEAD_REASONS]
        print("  %s: %s" % (k, "; ".join("%s %s: %s" % (f["reason"], f["step"], f["detail"][:80]) for f in gaps)[:300]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
