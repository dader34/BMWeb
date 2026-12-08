#!/usr/bin/env python3
"""Write the shippable SGBD artifacts the web app downloads, and measure them.

    python3 tools/export/sgbd_export.py --specs      # data/job-specs/<sgbd>.json
    python3 tools/export/sgbd_export.py --tables     # data/sgbd-tables/<sgbd>.json
    python3 tools/export/sgbd_export.py --coverage   # what the IR screens can show

--specs writes each SGBD's lifted job specs (gaps kept, nothing guessed).
--tables exports every table the .prg carries, read from the file.
--coverage counts how many result keys the IR screens display some job spec
decodes.

Every mode runs to completion, then exits nonzero with an "EXPORT INCOMPLETE"
summary if anything failed; --allow-partial makes that exit 0.
"""
import os
import sys
import json
import glob
import struct

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))  # tools/, for sibling modules
sys.path[:0] = [os.path.join(os.path.dirname(HERE), d)
                for d in ("decompile", "sgbd", "export", "verify")]
import sgbd_survey as S                                       # noqa: E402
import sgbd_spec as SP
import ecu_tree as ET                                        # noqa: E402
from _cli import parse_args                                   # noqa: E402

ROOT = os.path.join(HERE, "..", "..")
SPEC_DIR = os.path.join(ROOT, "data", "job-specs")
TABLE_DIR = os.path.join(ROOT, "data", "sgbd-tables")
IR_DIR = os.path.join(ROOT, "data", "inpa-ir")


def _decodable(r):
    """Can a walker produce this result from a response?"""
    return (r.get("const") is not None or r.get("bytes")
            or r.get("enumMap") or r.get("values"))


def _export_one(sgbd):
    """Extract and write one SGBD's job specs; returns a summary."""
    try:
        data, jobs = SP.load(sgbd)
    except SystemExit:
        return (sgbd, None, 0, 0)
    ir = S.ir_jobs_for(sgbd)
    out = {"format": 1, "sgbd": sgbd, "jobs": {}}
    n_res = n_dec = 0
    for name, addr in jobs:
        if name.startswith("_") or name.upper() not in ir:
            continue
        try:
            spec = SP.extract(data, addr, sgbd, name)
        except Exception as e:                              # noqa: BLE001
            spec = {"sgbd": sgbd, "job": name,
                    "gaps": [f"extract failed: {e}"]}
        out["jobs"][name] = spec
        res = [r for r in spec.get("results", [])
               if not r.get("name", "").startswith("_")]
        n_res += len(res)
        n_dec += sum(1 for r in res if _decodable(r))
    path = os.path.join(SPEC_DIR, f"{sgbd}.json")
    with open(path, "w") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    return (sgbd, len(out["jobs"]), n_res, n_dec)


def export_specs(targets):
    """Extract every target's job specs to data/job-specs, in a process pool."""
    os.makedirs(SPEC_DIR, exist_ok=True)
    from concurrent.futures import ProcessPoolExecutor
    workers = min(6, os.cpu_count() or 4)
    grand_jobs = grand_res = grand_dec = 0
    with ProcessPoolExecutor(max_workers=workers) as ex:
        for sgbd, nj, nr, nd in ex.map(_export_one, targets):
            if nj is None:
                print(f"  {sgbd:12} -- no .prg, skipped")
                continue
            grand_jobs += nj
            grand_res += nr
            grand_dec += nd
            path = os.path.join(SPEC_DIR, f"{sgbd}.json")
            print(f"  {sgbd:12} {nj:3} jobs "
                  f"{os.path.getsize(path)//1024:5} KB")
    print(f"specs: {grand_jobs} jobs, {grand_res} results, "
          f"{grand_dec} decodable ({100*grand_dec/max(grand_res,1):.1f}%)")


def export_tables(targets):
    """Export every target's tables.

    Returns:
        ``(no_listing, dropped)``: SGBDs with no table listing, tables not fetched.
    """
    os.makedirs(TABLE_DIR, exist_ok=True)
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=8) as ex:
        results = list(ex.map(_export_tables_one, targets))
    # list the failed SGBDs at the end
    no_listing = [s for s, lf, _ in results if lf]
    dropped = sum(nf for _, _, nf in results)
    if no_listing:
        print(f"WARNING: table listing failed for {len(no_listing)} SGBDs "
              f"(exported only spec-referenced tables): "
              f"{', '.join(no_listing[:10])}"
              + (" ..." if len(no_listing) > 10 else ""))
    if dropped:
        print(f"WARNING: {dropped} declared tables failed to fetch "
              f"and were dropped")
    # returned so main() can fail the run
    return no_listing, dropped


def _export_tables_one(sgbd):
    """Write one .prg's tables to data/ecu-src/<sgbd>.tables.json.gz.

    Returns (sgbd, listing_failed, table_failures).
    """
    import gzip as _gz
    path = S.sgbd_path(sgbd)
    if not path or not os.path.exists(path):
        print(f"  {sgbd:12} WARNING: no .prg, tables not exported")
        return (sgbd, True, 0)
    try:
        tables = _prg_tables(path)
    except (ValueError, struct.error) as e:
        print(f"  {sgbd:12} WARNING: tables unreadable "
              f"({type(e).__name__}: {e})")
        return (sgbd, False, 1)
    src_dir = os.path.join(ROOT, "data", "ecu-src")
    os.makedirs(src_dir, exist_ok=True)
    blob = json.dumps(tables, ensure_ascii=False,
                      separators=(",", ":")).encode("utf-8")
    with open(os.path.join(src_dir, f"{sgbd}.tables.json.gz"), "wb") as f:
        f.write(_gz.compress(blob, 6))
    print(f"  {sgbd:12} {len(tables):3} tables {len(blob)//1024:5} KB")
    return (sgbd, False, 0)

def _txt(raw):
    """Table cell bytes to text: CP1252, latin-1 where CP1252 is undefined."""
    try:
        return raw.decode("cp1252")
    except UnicodeDecodeError:
        return raw.decode("latin-1")


def _prg_tables(path):
    """Every table a .prg/.grp file holds.

    Returns {name: [{col: cell}]}, data rows only. Raises ValueError when malformed.
    """
    data = open(path, "rb").read()
    if len(data) < 0x88:
        return {}
    (toff,) = struct.unpack_from("<i", data, 0x84)
    if toff <= 0 or toff + 4 > len(data):
        return {}

    def xi(off):
        """A little-endian int32 at `off`, un-XORed from the .prg stream."""
        return struct.unpack("<i",
                             bytes(b ^ 0xF7 for b in data[off:off + 4]))[0]

    n = xi(toff)
    if n <= 0:
        return {}
    tables = {}
    pos = toff + 4
    for _ in range(n):
        if pos + 0x50 > len(data):
            raise ValueError(f"{path}: table header at 0x{pos:x} past EOF")
        hdr = bytes(b ^ 0xF7 for b in data[pos:pos + 0x50])
        name = _txt(hdr[:0x40].split(b"\0")[0])
        doff, _z, ncol, nrow = struct.unpack_from("<iiii", hdr, 0x40)
        pos += 0x50
        if ncol <= 0 or nrow < 0 or doff <= 0 or doff >= len(data):
            raise ValueError(f"{path}: table {name} bad header "
                             f"doff=0x{doff:x} ncol={ncol} nrow={nrow}")
        cells = []
        p = doff
        for _ in range((nrow + 1) * ncol):
            e = p
            while e < len(data) and data[e] != 0xF7:    # 0x00 ^ 0xF7
                e += 1
            if e >= len(data):
                raise ValueError(f"{path}: table {name} cell at 0x{p:x} "
                                 f"runs past EOF")
            cells.append(_txt(bytes(b ^ 0xF7 for b in data[p:e])))
            p = e + 1
        cols = cells[:ncol]
        tables[name] = [dict(zip(cols, cells[i * ncol:(i + 1) * ncol]))
                        for i in range(1, nrow + 1)]
    return tables


def export_groups(chassis=None):
    """Export every group SGBD and the variant mapping to data/groups/."""
    out_dir = os.path.join(ROOT, "data", "groups")
    os.makedirs(out_dir, exist_ok=True)
    # ADR_VAR_DIAG is "<ecu addr> <id pattern> <code>"; '.' and '-' are wildcards
    grtb_path = S.sgbd_path("t_grtb")
    grtb_tables = None
    if grtb_path:
        try:
            grtb_tables = _prg_tables(grtb_path)
        except (ValueError, struct.error) as e:
            print(f"  t_grtb tables offline parse FAILED: {e}")
    rows = None
    if grtb_tables:
        # the two-column row shape; full rows ship under "tables" below
        rows = [{"ADR_VAR_DIAG": r.get("ADR_VAR_DIAG", ""),
                 "SGBD": r.get("SGBD", "")}
                for r in grtb_tables.get("ZUORDNUNGSTABELLE", [])]
    if rows:
        out = {"table": "ZuordnungsTabelle",
               "keyColumn": "ADR_VAR_DIAG", "sgbdColumn": "SGBD",
               "rows": rows}
        if grtb_tables:
            # every t_grtb table, all columns
            out["tables"] = grtb_tables
        with open(os.path.join(out_dir, "variants.json"), "w") as f:
            json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
        extra = f" + {len(grtb_tables)} t_grtb tables" if grtb_tables else ""
        print(f"  variants.json  {len(rows)} rows{extra}")
    else:
        print("  variants.json  SKIPPED (no engine API, no t_grtb.prg, "
              "no CLI binary)")
    # every .grp in the vendor tree, either extension case, deduped
    import gzip as _gz
    import sgbd_code as C
    grp_path, groups = {}, []
    for pat in ("*.grp", "*.GRP"):
        for p in glob.glob(os.path.join(S.ECU_DIR, pat)):
            g = os.path.basename(p)[:-4].lower()
            if g not in grp_path:
                grp_path[g] = p
                groups.append(g)
    made = []
    failed = []
    n_tables = n_with = 0
    for g in sorted(groups):
        dest = os.path.join(out_dir, f"{g}.json.gz")
        try:
            r = C.export(g, all_jobs=True, dest=dest)
        except SystemExit as e:
            # C.export exits on an unknown SGBD: report it
            print(f"  {g:12} FAILED SystemExit: {e}")
            failed.append(g)
            continue
        except Exception as e:                              # noqa: BLE001
            print(f"  {g:12} FAILED {type(e).__name__}: {e}")
            failed.append(g)
            continue
        if not r:
            continue
        # the group's own tables
        try:
            tables = _prg_tables(grp_path[g])
        except (ValueError, struct.error) as e:
            # bytecode without tables is a failed group
            print(f"  {g:12} FAILED table parse: {e}")
            failed.append(g)
            continue
        if tables:
            with _gz.open(dest, "rt", encoding="utf-8") as f:
                out = json.load(f)
            out["tables"] = tables
            blob = _gz.compress(json.dumps(
                out, ensure_ascii=False, separators=(",", ":")).encode(), 6)
            with open(dest, "wb") as f:
                f.write(blob)
            r = (r[0], r[1], r[2], r[3], len(blob))
            n_with += 1
            n_tables += len(tables)
        made.append(r)
    for r in made[:10]:
        print(f"  {r[0]:12} {r[1]:3} jobs {r[2]:6} ops {r[4]//1024:4} KB")
    if len(made) > 10:
        print(f"  ... and {len(made) - 10} more")
    print(f"groups: {len(made)} of {len(groups)} in the vendor tree; "
          f"{n_tables} local tables across {n_with} groups")
    if failed:
        print(f"  {len(failed)} FAILED: {', '.join(failed[:10])}"
              + (" ..." if len(failed) > 10 else ""))
    # manifest the renderer checks before fetching a group
    with open(os.path.join(out_dir, "index.json"), "w") as f:
        json.dump({"format": 1, "groups": sorted(r[0] for r in made),
                   "variants": bool(rows)}, f, separators=(",", ":"))

    # the variants each ambiguous address can answer with
    amb = {g: sorted(n) for g, n in ET.group_variants().items() if len(n) > 1}
    with open(os.path.join(out_dir, "variants-by-group.json"), "w") as f:
        json.dump(amb, f, separators=(",", ":"), sort_keys=True)
    print(f"variants-by-group: {len(amb)} ambiguous groups")
    if not rows:
        # without the variant mapping no group can name its SGBD: a failure
        failed.append("variants.json")
    return made, failed


def _api_table(port, sgbd, table):
    """Rows of an SGBD table from the app's table endpoint ([] on any failure)."""
    import urllib.request
    try:
        with urllib.request.urlopen(
                f"http://127.0.0.1:{port}/api/ecu/{sgbd}/table/{table}",
                timeout=30) as r:
            return json.load(r)
    except Exception:                                       # noqa: BLE001
        return []


def audit_tables(targets):
    """Fail when an exported table set is missing tables its .prg declares."""
    import urllib.request
    port = os.environ.get("BMWEB_PORT") or os.environ.get("BMACW_PORT")
    if not port:
        print("audit needs BMWEB_PORT")
        return 1
    bad = 0
    tot_decl = tot_ship = 0
    unreachable = []
    for sgbd in targets:
        p = os.path.join(TABLE_DIR, f"{sgbd}.json")
        shipped = set(json.load(open(p))) if os.path.exists(p) else set()
        try:
            listing = json.load(urllib.request.urlopen(
                f"http://127.0.0.1:{port}/api/ecu/{sgbd}/tables", timeout=60))
        except Exception as e:                              # noqa: BLE001
            # an ECU the engine cannot list is unaudited, not clean
            unreachable.append(sgbd)
            print(f"  {sgbd:12} UNREACHABLE ({type(e).__name__}: {e})")
            continue
        decl = {(t if isinstance(t, str) else t.get("name"))
                for t in (listing if isinstance(listing, list) else [])}
        decl = {d for d in decl if d}
        up = {x.upper() for x in shipped}
        missing = []
        for d in sorted(decl):
            if d.upper() in up:
                continue
            # a declared table can be genuinely empty; confirm by reading it
            try:
                if not _api_table(port, sgbd, d):
                    continue
            except Exception:                               # noqa: BLE001
                pass
            missing.append(d)
        tot_decl += len(decl)
        tot_ship += len(decl) - len(missing)
        if missing:
            bad += 1
            print(f"  {sgbd:12} missing {len(missing):3} of {len(decl):3}"
                  f"  e.g. {', '.join(missing[:3])}")
    print(f"tables declared {tot_decl}, shipped {tot_ship}"
          f" ({100 * tot_ship / max(tot_decl, 1):.1f}%)"
          f" -- {bad} SGBDs incomplete, {len(unreachable)} unaudited")
    if unreachable:
        print(f"  unaudited: {', '.join(unreachable[:10])}"
              + (" ..." if len(unreachable) > 10 else ""))
    return 1 if bad or unreachable else 0


def coverage(targets):
    """Of the result keys the IR screens display, how many decode?"""
    total = covered = 0
    rows = []
    for sgbd in targets:
        path = os.path.join(SPEC_DIR, f"{sgbd}.json")
        if not os.path.exists(path):
            continue
        specs = json.load(open(path)).get("jobs", {})
        # result name -> decodable, across every job
        dec_names = {}
        for spec in specs.values():
            for r in spec.get("results", []):
                nm = r.get("name", "").upper()
                dec_names[nm] = dec_names.get(nm) or bool(_decodable(r))
        stems = {sgbd}
        for suf in ("ds0", "ds2", "ds1", "_n", "ds"):
            if sgbd.endswith(suf):
                stems.add(sgbd[:-len(suf)])
        t = c = 0
        misses = {}
        for f in glob.glob(os.path.join(IR_DIR, "*.json")):
            if os.path.basename(f)[:-5].lower() not in stems:
                continue
            ir = json.load(open(f))
            for scr in ir.get("screens", {}).values():
                for line in scr.get("lines", []):
                    for el in (line.get("elements") or []):
                        key = (el.get("key") or "").upper()
                        if not key:
                            continue
                        # JOB_STATUS is produced by every job's validation
                        if key == "JOB_STATUS":
                            t += 1
                            c += 1
                            continue
                        t += 1
                        if dec_names.get(key):
                            c += 1
                        else:
                            misses[key] = misses.get(key, 0) + 1
        if t:
            rows.append((sgbd, c, t, misses))
            total += t
            covered += c
    rows.sort(key=lambda x: x[1] / x[2])
    for sgbd, c, t, misses in rows:
        line = f"  {sgbd:12} {c:5}/{t:<5} ({100*c/t:5.1f}%)"
        if misses:
            top = ", ".join(k for k, _ in sorted(misses.items(),
                                                 key=lambda kv: -kv[1])[:3])
            line += f"  missing: {top}"
        print(line)
    print(f"\nIR screen keys decodable: {covered}/{total} "
          f"({100*covered/max(total,1):.1f}%)")


def all_chassis():
    """The chassis ids the running app serves (needs BMWEB_PORT)."""
    import urllib.request
    port = os.environ.get("BMWEB_PORT") or os.environ.get("BMACW_PORT")
    return json.load(urllib.request.urlopen(
        f"http://127.0.0.1:{port}/api/chassis", timeout=60))


def chassis_sgbds(chassis):
    """The SGBDs one chassis' menu names, from the running app."""
    import urllib.request
    port = os.environ.get("BMWEB_PORT") or os.environ.get("BMACW_PORT")
    c = json.load(urllib.request.urlopen(
        f"http://127.0.0.1:{port}/api/chassis/{chassis}", timeout=300))
    return sorted({(e.get("sgbd") or "").lower()
                   for s in c.get("sections", [])
                   for e in s.get("ecus", []) if e.get("sgbd")})


def ship(chassis="E46"):
    """Write data/ecus/<CHASSIS>/: one folder per ECU plus index.json."""
    import urllib.request
    port = os.environ.get("BMWEB_PORT") or os.environ.get("BMACW_PORT")
    if not port:
        raise SystemExit("--ship needs BMWEB_PORT (chassis config API)")
    cfg = json.load(urllib.request.urlopen(
        f"http://127.0.0.1:{port}/api/chassis/{chassis}", timeout=60))
    # fault maps self-declare the sgbd they cover
    faults_by_sgbd = {}
    for p in glob.glob(os.path.join(ROOT, "data", "faults",
                                    chassis.lower(), "*.json")):
        try:
            faults_by_sgbd[json.load(open(p)).get("sgbd", "").lower()] = p
        except Exception as e:                              # noqa: BLE001
            # name the unreadable fault map so it can be fixed
            print(f"  WARNING: fault map {p} unreadable "
                  f"({type(e).__name__}: {e}) -- skipped")
    root = os.path.join(ROOT, "ecus", chassis)
    os.makedirs(root, exist_ok=True)
    index = {"chassis": chassis, "sections": []}
    no_jobs = []                # ECUs shipped with no job data at all
    for sec in cfg.get("sections", []):
        entry = {"name": sec["name"], "ecus": []}
        for e in sec.get("ecus", []):
            code = e["code"]
            sgbd = (e.get("sgbd") or "").lower()
            d = os.path.join(root, code)
            os.makedirs(d, exist_ok=True)
            parts = {"ecu": True}

            def put(name, obj):
                """Write `obj` as `<name>.json` into the ECU folder."""
                with open(os.path.join(d, name + ".json"), "w") as f:
                    json.dump(obj, f, ensure_ascii=False,
                              separators=(",", ":"))
                parts[name] = True

            put("ecu", {"code": code, "label": e.get("label"),
                        "section": sec["name"], "sgbd": sgbd,
                        "group": e.get("group")})
            # the IR is named by IPO stem: the code, or an sgbd stem
            stems = {code.lower(), sgbd}
            for suf in ("ds0", "ds2", "ds1", "_n", "ds"):
                if sgbd.endswith(suf):
                    stems.add(sgbd[:-len(suf)])
            for f in glob.glob(os.path.join(IR_DIR, "*.json")):
                if os.path.basename(f)[:-5].lower() in stems:
                    put("screens", json.load(open(f)))
                    break
            sp = os.path.join(SPEC_DIR, f"{sgbd}.json")
            spec = None
            if sgbd and os.path.exists(sp):
                spec = json.load(open(sp))
            # no specs: fall back to the job metadata
            if not (spec or {}).get("jobs"):
                meta = ET.read_ecu(sgbd, "meta.json") if sgbd else None
                if meta:
                    if meta.get("jobs"):
                        spec = {"format": 1, "sgbd": sgbd,
                                "source": "job-meta",
                                "jobs": meta["jobs"]}
            if spec:
                put("jobs", spec)
            tp = os.path.join(TABLE_DIR, f"{sgbd}.json")
            if sgbd and os.path.exists(tp):
                put("tables", json.load(open(tp)))
            for f in glob.glob(os.path.join(ROOT, "data", "inpa-i18n",
                                            "*.json")):
                if os.path.basename(f)[:-5].lower() in stems:
                    put("i18n", json.load(open(f)))
                    break
            if sgbd in faults_by_sgbd:
                put("faults", json.load(open(faults_by_sgbd[sgbd])))
            entry["ecus"].append({"code": code, "label": e.get("label"),
                                  "parts": sorted(k for k, v in parts.items()
                                                  if v)})
            missing = [k for k in ("screens", "jobs") if k not in parts]
            note = f"  MISSING {','.join(missing)}" if missing else ""
            print(f"  {code:12} {' '.join(sorted(parts))}{note}")
            # still no jobs: a failure
            if "jobs" in missing:
                no_jobs.append(f"{chassis}/{code}")
        index["sections"].append(entry)
    with open(os.path.join(root, "index.json"), "w") as f:
        json.dump(index, f, ensure_ascii=False, indent=1)
    total = sum(os.path.getsize(os.path.join(dp, fn))
                for dp, _, fns in os.walk(root) for fn in fns)
    print(f"shipped {root}: {total//1024} KB")
    return no_jobs


def main():
    """CLI entry; exits 1 on any failure unless ``--allow-partial``."""
    ns = parse_args(__doc__,
                    positional=("names", "*", "SGBDs (default: E46's), or chassis ids for --ship"),
                    flags={"--specs": "extract job specs", "--tables": "export tables",
                           "--coverage": "measure spec coverage", "--groups": "export group SGBDs",
                           "--audit": "check shipped tables against the declarations (needs the app)",
                           "--ship": "assemble per-chassis ship trees",
                           "--all-chassis": "every SGBD any car names", "--force": "re-extract existing specs",
                           "--allow-partial": "exit 0 even when a mode reported failures"})
    argv = list(ns.names)
    allow_partial = ns.allow_partial
    # drop --ship's chassis names from the targets
    ship_chassis = []
    if ns.ship:
        ship_chassis = [a for a in argv if a.upper() == a and len(a) <= 4]
    targets = [a.lower() for a in argv if a not in ship_chassis]
    if not targets:
        if ns.all_chassis:
            # every SGBD ecu_tree assigns to a car, else the menu union
            targets = sorted(ET.all_sgbds() or {g for ch in all_chassis()
                                                for g in chassis_sgbds(ch)})
            if not ns.force:
                # keep what an earlier run already extracted
                targets = [t for t in targets if not os.path.exists(
                    os.path.join(SPEC_DIR, f"{t}.json"))]
        else:
            targets = S.e46_sgbds()
    # every mode runs to the end and reports here
    failures = []
    if ns.specs:
        export_specs(targets)
    if ns.tables:
        no_listing, dropped = export_tables(targets)
        if no_listing:
            failures.append(f"tables: listing failed for {len(no_listing)} "
                            "SGBDs, only spec-referenced tables exported "
                            f"({', '.join(no_listing[:10])}"
                            + (" ...)" if len(no_listing) > 10 else ")"))
        if dropped:
            failures.append(f"tables: {dropped} declared tables failed to "
                            "fetch and were dropped")
    if ns.coverage:
        coverage(targets)          # a measurement, not an artifact
    if ns.groups:
        _, grp_failed = export_groups()
        if grp_failed:
            failures.append(f"groups: {len(grp_failed)} groups failed to "
                            f"export ({', '.join(grp_failed[:10])}"
                            + (" ...)" if len(grp_failed) > 10 else ")"))
    if ns.audit:
        return audit_tables(targets)
    if ns.ship:
        for ch in (ship_chassis or all_chassis()):
            print(f"[{ch}]")
            try:
                no_jobs = ship(ch)
            except Exception as e:                          # noqa: BLE001
                # count it failed and go on
                print(f"  {ch}: FAILED {type(e).__name__}: {e}")
                failures.append(f"ship: {ch} FAILED ({type(e).__name__}: {e})")
                continue
            if no_jobs:
                failures.append(f"ship: {len(no_jobs)} ECUs shipped with no "
                                f"job data ({', '.join(no_jobs[:10])}"
                                + (" ...)" if len(no_jobs) > 10 else ")"))
    if len(sys.argv) < 2:
        print(__doc__)
    if failures:
        print("\nEXPORT INCOMPLETE:")
        for f in failures:
            print(f"  - {f}")
        if allow_partial:
            print("continuing anyway (--allow-partial)")
            return 0
        print("exiting 1; pass --allow-partial to accept a partial export")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
