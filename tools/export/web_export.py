#!/usr/bin/env python3
"""Freeze the app's API surface into static .chassis and .ecu ZIP archives.

Packs each ECU's assets (jobs, results, arguments, tables, IR, VM bytecode,
SGBD tables) into a .ecu zip, and each chassis's ECUs and configuration into
api/chassis/<chassisId>.chassis.
"""
import os
import sys
import json
import glob
import shutil
import urllib.request
import zipfile
import io
import gzip

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..")
CACHE = os.path.join(ROOT, "data", "chassis-config")
ECU_SRC = os.path.join(ROOT, "data", "ecu-src")

# Catch-all chassis for the SGBDs no chassis config names: _SGBD, _SGBD2, ...
SGBD_CATCHALL = "_SGBD"
# The most bytes in one catch-all archive: opening one of its SGBDs downloads all of it.
CATCHALL_BYTES = 32 * 1024 * 1024

# requests that fell back to the committed cache while the app was running
FALLBACKS = []

sys.path.insert(0, os.path.join(HERE, "..", "sgbd"))
sys.path.insert(0, os.path.dirname(HERE))                    # tools/, for _cli
import ecu_tree as T                                          # noqa: E402
from _cli import parse_args                                   # noqa: E402
from search_index import build_index                          # noqa: E402
from service_functions import build as build_service_functions  # noqa: E402


def coding_sgbds_by_chassis():
    """chassis -> the coding SGBDs its SGFAM table names, lower-case."""
    path = os.path.join(ROOT, "app", "renderer", "data", "tables.js")
    if not os.path.isfile(path):
        return {}
    with open(path, encoding="utf-8") as f:
        text = f.read()
    at = text.find("BMW_TABLES")
    start = text.find("{", at)
    end = text.rfind("}")
    if at < 0 or start < 0 or end < start:
        return {}
    try:
        tables = json.loads(text[start:end + 1])
    except ValueError:
        return {}
    out = {}
    for cid, tbl in tables.items():
        names = set()
        for row in ((tbl or {}).get("sgfam") or {}).values():
            cabd = (row or {}).get("cabd")
            if cabd:
                names.add(str(cabd).lower())
        if names:
            out[str(cid).upper()] = names
    # ...plus the coding SGBDs the selection table (SGET) routes them to
    sget = os.path.join(ROOT, "app", "renderer", "data", "sget.js")
    if os.path.isfile(sget):
        with open(sget, encoding="utf-8") as f:
            text = f.read()
        at = text.find("BMW_SGET")
        start = text.find("{", at)
        end = text.rfind("}")
        try:
            all_sget = json.loads(text[start:end + 1]) if at >= 0 else {}
        except ValueError:
            all_sget = {}
        for cid, tbl in all_sget.items():
            rows = tbl.get("rows", tbl) if isinstance(tbl, dict) else tbl
            for row in rows or []:
                sgbd = (row or {}).get("SGBD")
                if sgbd:
                    out.setdefault(str(cid).upper(), set()).add(
                        str(sgbd).lower())
    return out


def _ecu_src_sgbds():
    """Every SGBD with a job-code file in data/ecu-src."""
    out = set()
    for p in glob.glob(os.path.join(ECU_SRC, "*.job-code.json.gz")):
        out.add(os.path.basename(p)[:-len(".job-code.json.gz")].lower())
    return out


def _orphan_sgbds():
    """Every shipped SGBD that no chassis config names."""
    corpus = set(T.all_sgbds()) | _ecu_src_sgbds()
    return sorted(corpus - set(T.owners().keys()))


def _ecu_src_read(sgbd, tree_name):
    """One file of an orphan SGBD from data/ecu-src, decompressed."""
    kind = {
        "meta.json": "meta",
        "tables.json": "tables",
        "job-code.json.gz": "job-code",
        "screens.json": None,          # orphans carry no decompiled IR
        "ipoexec.json.gz": None,       # ... and no runnable twin of it either
    }.get(tree_name, None)
    if kind is None:
        return None
    p = os.path.join(ECU_SRC, f"{sgbd}.{kind}.json.gz")
    if not os.path.exists(p):
        return None
    with gzip.open(p, "rb") as f:
        return f.read()


def exec_ecu_name(folder):
    """The upper-case script name in a folder's ipoexec.json.gz, or None."""
    q = os.path.join(folder, "ipoexec.json.gz")
    if not os.path.exists(q):
        return None
    try:
        with gzip.open(q, "rb") as f:
            return str(json.load(f).get("ecu") or "").upper() or None
    except (OSError, ValueError):
        return None


def row_dir(cid, code):
    """A row's folder in the per-car tree, whatever the case of its name (Linux matches case)."""
    for car in (cid, cid.lower(), cid.upper()):
        base = os.path.join(T.TREE, car)
        if not os.path.isdir(base):
            continue
        for name in os.listdir(base):
            if name.lower() == code.lower():
                return os.path.join(base, name)
    return os.path.join(T.TREE, cid, code)


def row_script_stems(chassis_configs, packed_sgbds):
    """Menu rows whose script differs from their SGBD's: [(chassis, code, sgbd)]."""
    out = []
    for cid in sorted(chassis_configs):
        cfg = chassis_configs[cid]
        for sec in cfg.get("sections", []):
            for e in sec.get("ecus", []):
                code = str(e.get("code") or "").lower()
                sgbd = str(e.get("sgbd") or "").lower()
                if not code or not sgbd or code == sgbd:
                    continue
                if code in packed_sgbds:
                    continue
                own = exec_ecu_name(row_dir(cid, code))
                if not own:
                    continue
                shipped = None
                for d in T.ecu_dirs(sgbd):
                    shipped = exec_ecu_name(d)
                    if shipped:
                        break
                if shipped == own:
                    continue
                out.append((cid, code, sgbd))
    return out


def build_ecu_contents(sgbd, read):
    """One ECU's .ecu file map from `read(name) -> bytes|None`; returns (contents, counts)."""
    ecu_contents = {}
    counts = {"jobs": 0, "results": 0, "tables": 0, "ir": 0}

    # the variant's own config record (orphans have none)
    eb = read("ecu.json")
    if eb:
        ecu_contents["ecu.json"] = eb

    mb = read("meta.json")
    if mb:
        meta = json.loads(mb)
        jobs = meta.get("jobs", {})
        ecu_contents["jobs.json"] = json.dumps(
            sorted(jobs.keys()), separators=(",", ":"))
        counts["jobs"] = 1

        slim = {}
        for jname, j in jobs.items():
            rs = [{"name": r["name"], "comment": r.get("comment", "")}
                  for r in j.get("results", []) if r.get("name")]
            if rs:
                slim[jname.upper()] = {"results": rs}
        if slim:
            ecu_contents["meta.json"] = json.dumps(
                {"sgbd": sgbd, "jobs": slim}, separators=(",", ":"))

        for jname, j in jobs.items():
            lines = [f"{r['name']} : {r.get('comment', '')}"
                     for r in j.get("results", [])]
            if lines:
                ecu_contents[f"results/{jname.upper()}.json"] = json.dumps(
                    lines, separators=(",", ":"))
                counts["results"] += 1
            args = j.get("arguments") or []
            if args:
                rows = []
                for a in args:
                    row = {"ARG": a["name"], "ARGTYPE": a.get("type", "")}
                    for i, c in enumerate(a.get("comments", [])):
                        row[f"ARGCOMMENT{i}"] = c
                    rows.append(row)
                ecu_contents[f"arguments/{jname.upper()}.json"] = json.dumps(
                    {"job": jname, "arguments": rows}, separators=(",", ":"))

    tb = read("tables.json")
    if tb:
        tabs = json.loads(tb)
        ecu_contents["tables.json"] = json.dumps(
            sorted(tabs.keys()), separators=(",", ":"))
        for name, rows in tabs.items():
            ecu_contents[f"table/{name.upper()}.json"] = json.dumps(
                rows, separators=(",", ":"))
        # VM SGBD tables: the raw table map the walker reads at runtime
        ecu_contents["sgbd-tables.json"] = tb
        counts["tables"] = 1

    irb = read("screens.json")
    if irb:
        ecu_contents["ir.json"] = irb
        counts["ir"] = 1

    # the runnable script dump, stored decompressed (the zip deflates it)
    xb = read("ipoexec.json.gz")
    if xb:
        ecu_contents["ipoexec.json"] = xb

    jcb = read("job-code.json.gz")
    if jcb:
        ecu_contents["job-code.json"] = jcb

    return ecu_contents, counts


def get(port, path):
    """Get the chassis config, from the running app or the committed cache."""
    if port:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}",
                                         timeout=120) as r:
                return json.load(r)
        except Exception as e:
            # do not mix fresh and cached configs
            print(f"  WARNING: {path} failed ({type(e).__name__}: {e}); "
                  f"using the committed cache")
            FALLBACKS.append(path)
    name = "index" if path == "/api/chassis" else path.rsplit("/", 1)[-1]
    p = os.path.join(CACHE, f"{name}.json")
    if not os.path.exists(p):
        raise SystemExit(
            f"no app on 127.0.0.1:{port or '-'} and no cached {name}.json.\n"
            f"Start the app and re-run to populate {CACHE}.")
    with open(p) as f:
        return json.load(f)


def refresh_cache(port, ids):
    """Keep the committed cache in step whenever the app is running."""
    if not port:
        return
    os.makedirs(CACHE, exist_ok=True)
    try:
        with open(os.path.join(CACHE, "index.json"), "w") as f:
            json.dump(ids, f, ensure_ascii=False, separators=(",", ":"))
        for cid in ids:
            cfg = get(port, f"/api/chassis/{cid}")
            with open(os.path.join(CACHE, f"{cid}.json"), "w") as f:
                json.dump(cfg, f, ensure_ascii=False, separators=(",", ":"))
    except Exception as e:
        print(f"  WARNING: cache refresh failed ({type(e).__name__}: {e}); "
              f"the committed chassis-config cache may be stale")
        FALLBACKS.append("cache-refresh")


def make_zip(contents_dict, compress=True):
    """Build a zip archive in memory from a dict of {rel_path: string/bytes}."""
    zip_buffer = io.BytesIO()
    compress_type = zipfile.ZIP_DEFLATED if compress else zipfile.ZIP_STORED
    with zipfile.ZipFile(zip_buffer, "w", compress_type) as zf:
        for rel_path, content in contents_dict.items():
            if isinstance(content, str):
                content = content.encode("utf-8")
            zf.writestr(rel_path, content)
    return zip_buffer.getvalue()


def main():
    """CLI entry: write `<out>/api` and the data trees; exits 1 on an incomplete export."""
    ns = parse_args(__doc__,
                    flags={"--allow-partial": "ship without group resolution when data/groups is incomplete",
                           "--allow-stale": "accept a tree mixing fresh and cached chassis configs"},
                    options={"--out": ("DIR", "the output directory (default: dist-web)")})
    port = os.environ.get("BMWEB_PORT") or os.environ.get("BMACW_PORT")
    if not port:
        print("  (no BMWEB_PORT: using cached chassis config)")
    out = ns.out or os.path.join(ROOT, "dist-web")
    api = os.path.join(out, "api")
    os.makedirs(api, exist_ok=True)

    ids = get(port, "/api/chassis")
    refresh_cache(port, ids)

    # 1. the chassis listing
    with open(os.path.join(api, "chassis.json"), "w") as f:
        json.dump(ids, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  chassis.json written")

    # 1b. every chassis config in one small file
    configs = {cid: get(port, f"/api/chassis/{cid}") for cid in ids}
    with open(os.path.join(api, "chassis-configs.json"), "w") as f:
        json.dump(configs, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  chassis-configs.json written ({len(configs)} configs)")

    # SGBDs the chassis configs name
    sgbds = set()
    chassis_configs = {}
    for cid in ids:
        cfg = get(port, f"/api/chassis/{cid}")
        chassis_configs[cid] = cfg
        for sec in cfg.get("sections", []):
            for e in sec.get("ecus", []):
                sgbd = (e.get("sgbd") or "").lower()
                if sgbd:
                    sgbds.add(sgbd)

    # plus every SGBD ecu_tree assigns to a car
    for sgbd, places in T.owners().items():
        if places:
            sgbds.add(sgbd.lower())

    # 2. package each ECU into a .ecu archive
    ecu_zips = {}
    njobs = nres = ntab = nir = 0
    os.makedirs(os.path.join(api, "ecu"), exist_ok=True)

    for sgbd in sorted(sgbds):
        def tree_read(name, _sgbd=sgbd):
            """`name` from whichever car folder holds this SGBD, decompressed."""
            for d in T.ecu_dirs(_sgbd):
                q = os.path.join(d, name)
                if os.path.exists(q):
                    if q.endswith(".gz"):
                        with gzip.open(q, "rb") as f:
                            return f.read()
                    with open(q, "rb") as f:
                        return f.read()
            return None

        ecu_contents, counts = build_ecu_contents(sgbd, tree_read)
        njobs += counts["jobs"]
        nres += counts["results"]
        ntab += counts["tables"]
        nir += counts["ir"]

        # kept in memory for the chassis archives
        if ecu_contents:
            ecu_zips[sgbd] = make_zip(ecu_contents, compress=True)

    # 2b. orphans (SGBDs no chassis config names), from data/ecu-src
    orphan_zips = {}
    n_orphan = 0
    for sgbd in _orphan_sgbds():
        def src_read(name, _sgbd=sgbd):
            """`name` from this orphan's committed source in data/ecu-src."""
            return _ecu_src_read(_sgbd, name)
        ecu_contents, counts = build_ecu_contents(sgbd, src_read)
        # skip orphans without job code
        if "job-code.json" not in ecu_contents:
            continue
        njobs += counts["jobs"]
        nres += counts["results"]
        ntab += counts["tables"]
        orphan_zips[sgbd] = make_zip(ecu_contents, compress=True)
        n_orphan += 1

    # 2c. scripts with no SGBD of their name, and whole-vehicle scripts, which
    # ship beside the job code of an SGBD that shares their name
    n_script = 0
    for d in sorted(glob.glob(os.path.join(T.TREE, "other", "*"))
                    + glob.glob(os.path.join(T.TREE, "vehicle", "*"))):
        try:
            with open(os.path.join(d, "ecu.json")) as f:
                stem = (json.load(f).get("sgbd") or "").lower()
        except (OSError, ValueError):
            continue
        vehicle = os.path.basename(os.path.dirname(d)) == "vehicle"
        if not stem or stem in ecu_zips:
            continue
        if stem in orphan_zips and not vehicle:
            continue
        if not os.path.exists(os.path.join(d, "ipoexec.json.gz")):
            continue
        if os.path.exists(os.path.join(d, "job-code.json.gz")) and not vehicle:
            continue  # a real SGBD: handled in step 2b

        def dir_read(name, _d=d, _stem=stem):
            """`name` from data/ecu-src, else this script's folder, decompressed."""
            src = _ecu_src_read(_stem, name)
            if src is not None:
                return src
            q = os.path.join(_d, name)
            if not os.path.exists(q):
                return None
            op = gzip.open if q.endswith(".gz") else open
            with op(q, "rb") as f:
                return f.read()
        ecu_contents, _counts = build_ecu_contents(stem, dir_read)
        if "ipoexec.json" not in ecu_contents:
            continue
        if stem not in orphan_zips:
            n_script += 1
        orphan_zips[stem] = make_zip(ecu_contents, compress=True)
    ecu_zips.update(orphan_zips)

    # 2d. a row's own script under the row's code (see row_script_stems)
    code_zips = {}
    for cid, code, sgbd in row_script_stems(chassis_configs, set(ecu_zips)):
        d = row_dir(cid, code)

        def code_read(name, _d=d):
            """`name` from the row's own tree folder, decompressed."""
            q = os.path.join(_d, name)
            if not os.path.exists(q):
                return None
            op = gzip.open if q.endswith(".gz") else open
            with op(q, "rb") as f:
                return f.read()
        contents, _counts = build_ecu_contents(code, code_read)
        if "ipoexec.json" not in contents:
            continue
        for k in list(contents):
            if k.startswith("job-code") or k.startswith("sgbd-tables"):
                del contents[k]
        code_zips[(cid, code)] = make_zip(contents, compress=True)
    print(f"  packaged {len(code_zips)} row scripts under their own code "
          f"(a menu row whose .IPO is not its SGBD's)")

    print(f"  packaged {len(ecu_zips)} .ecu archives "
          f"({n_orphan} orphans, {n_script} script-only stems; {njobs} jobs, "
          f"{nres} result schemas, {ntab} tables, {nir} IRs)")

    # 3. package each chassis configuration and its ECUs into a .chassis archive
    os.makedirs(os.path.join(api, "chassis"), exist_ok=True)
    # what each chassis actually ships, for the index below
    chassis_ecus = {}
    # every SGBD ecu_tree assigns to a car, including group variants
    tree_owner = {}
    for sgbd, places in T.owners().items():
        for c, _code in places:
            tree_owner.setdefault(c.upper(), set()).add(sgbd.lower())
    # the coding twins the chassis's SGFAM table names (see coding_sgbds_by_chassis)
    coding_owner = coding_sgbds_by_chassis()

    for cid in ids:
        cfg = chassis_configs[cid]
        # this car's labels for every variant it can identify
        menu = set()
        for sec in cfg.get("sections", []):
            for e in sec.get("ecus", []):
                if e.get("sgbd"):
                    menu.add(str(e["sgbd"]).lower())
        variants = []
        tree_dir = os.path.join(ROOT, "data", "chassis", cid)
        if os.path.isdir(tree_dir):
            for name in sorted(os.listdir(tree_dir)):
                rec_path = os.path.join(tree_dir, name, "ecu.json")
                if not os.path.isfile(rec_path):
                    continue
                with open(rec_path, encoding="utf-8") as f:
                    rec = json.load(f)
                sg = str(rec.get("sgbd") or "").lower()
                if not sg or sg in menu or not rec.get("label"):
                    continue
                variants.append({k: rec[k] for k in ("sgbd", "label", "section", "group")
                                 if rec.get(k) is not None})
        cfg = dict(cfg, variants=variants)
        chassis_contents = {
            "config.json": json.dumps(cfg, separators=(",", ":"))
        }

        # pack the referenced .ecu files
        want = set()
        for sec in cfg.get("sections", []):
            for e in sec.get("ecus", []):
                sgbd = (e.get("sgbd") or "").lower()
                if sgbd:
                    want.add(sgbd)
        want |= tree_owner.get(cid.upper(), set())
        want |= coding_owner.get(cid.upper(), set())
        packed = set()
        for sgbd in sorted(want):
            if sgbd in ecu_zips:
                chassis_contents[f"ecu/{sgbd}.ecu"] = ecu_zips[sgbd]
                packed.add(sgbd)
        for (c, code), z in sorted(code_zips.items()):
            if c == cid:
                chassis_contents[f"ecu/{code}.ecu"] = z
                packed.add(code)
        chassis_ecus[cid] = packed

        # STORED: the .ecu files inside are already compressed
        chassis_zip_bytes = make_zip(chassis_contents, compress=False)
        with open(os.path.join(api, "chassis", f"{cid}.chassis"), "wb") as f:
            f.write(chassis_zip_bytes)

    # 3b. the orphan catch-all chassis, split so none is larger than CATCHALL_BYTES
    orphan_packed = {}
    buckets = []
    for sgbd in sorted(orphan_zips):
        size = len(orphan_zips[sgbd])
        if not buckets or (buckets[-1][1] and buckets[-1][1] + size > CATCHALL_BYTES):
            buckets.append([[], 0])
        buckets[-1][0].append(sgbd)
        buckets[-1][1] += size
    for n, (names, _) in enumerate(buckets):
        cid = SGBD_CATCHALL if n == 0 else f"{SGBD_CATCHALL}{n + 1}"
        contents = {"config.json": json.dumps(
            {"chassis": cid, "sections": [],
             "note": "synthetic catch-all: .prg files no chassis config names, "
                     "so the live IDENTIFIKATION always lands on shipped data"},
            separators=(",", ":"))}
        for sgbd in names:
            contents[f"ecu/{sgbd}.ecu"] = orphan_zips[sgbd]
            orphan_packed[sgbd] = cid
        data = make_zip(contents, compress=False)
        with open(os.path.join(api, "chassis", f"{cid}.chassis"), "wb") as f:
            f.write(data)
        print(f"  packaged {cid}.chassis ({len(names)} orphan ECUs, "
              f"{len(data)//(1024*1024)} MB)")

    print(f"  packaged {len(ids)} .chassis archives"
          + (f" + {len(buckets)} catch-all" if orphan_packed else ""))

    # which chassis archive holds each SGBD
    owner = {}
    for cid in ids:
        for sgbd in sorted(chassis_ecus.get(cid, ())):
            if sgbd not in owner:
                owner[sgbd] = cid
    # orphans point at the catch-all; a real chassis owner always wins
    for sgbd in sorted(orphan_packed):
        owner.setdefault(sgbd, orphan_packed[sgbd])
    with open(os.path.join(api, "ecu-index.json"), "w") as f:
        json.dump(owner, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  ecu-index.json: {len(owner)} sgbds "
          f"({len(orphan_packed)} via the catch-all)")

    # 4. the global job-code index
    src_idx = os.path.join(ROOT, "data", "job-code", "index.json")
    if os.path.exists(src_idx):
        dst_dir = os.path.join(out, "data", "job-code")
        os.makedirs(dst_dir, exist_ok=True)
        shutil.copyfile(src_idx, os.path.join(dst_dir, "index.json"))
        print("  copied data/job-code/index.json")

    # 5. the group SGBDs, copied as-is (sgbd_export.py --groups)
    problems = []
    groups_src = os.path.join(ROOT, "data", "groups")
    gfiles = sorted(glob.glob(os.path.join(groups_src, "*.json.gz")))
    # variants-by-group.json is required
    want_extras = ("variants.json", "index.json", "variants-by-group.json")
    extras = [os.path.join(groups_src, n) for n in want_extras
              if os.path.exists(os.path.join(groups_src, n))]
    if gfiles and len(extras) == len(want_extras):
        gdst = os.path.join(out, "data", "groups")
        os.makedirs(gdst, exist_ok=True)
        for p in gfiles + extras:
            shutil.copyfile(p, os.path.join(gdst, os.path.basename(p)))
        print(f"  copied {len(gfiles)} group SGBDs + {len(extras)} group tables")
        # the shared table files SGBDs open with `tabsetex`: {file: {TABLE: rows}}
        shared = {}
        for tp in sorted(glob.glob(os.path.join(ECU_SRC, "t_*.tables.json.gz"))):
            name = os.path.basename(tp).split(".")[0]
            with gzip.open(tp, "rt", encoding="utf-8") as fh:
                shared[name] = json.load(fh)
        if shared:
            with gzip.open(os.path.join(gdst, "shared-tables.json.gz"), "wt",
                           encoding="utf-8") as fh:
                json.dump(shared, fh, ensure_ascii=False, separators=(",", ":"))
            print(f"  shared tables: {', '.join(sorted(shared))}")
    else:
        # fail without data/groups
        problems.append(
            f"data/groups incomplete ({len(gfiles)} .json.gz, "
            f"{len(extras)}/2 of variants.json+index.json): run "
            "sgbd_export.py --groups, and commit the outputs once "
            ".gitignore carves data/groups out of data/*")

    # 6. the coding dispatchers (optional; coding_dispatch_export.py)
    cd_src = os.path.join(ROOT, "data", "coding-dispatch")
    cd_files = sorted(glob.glob(os.path.join(cd_src, "*.json")))
    if cd_files:
        cd_dst = os.path.join(out, "data", "coding-dispatch")
        os.makedirs(cd_dst, exist_ok=True)
        for p in cd_files:
            shutil.copyfile(p, os.path.join(cd_dst, os.path.basename(p)))
        print(f"  copied {len(cd_files)} coding dispatchers")
    else:
        print("  no coding dispatchers (data/coding-dispatch empty); "
              "coding writes use the strategy fallback")

    # 7. the job search index; fatal if empty
    n_search, _search_bytes = build_index(out)
    if not n_search:
        problems.append(
            "search-index.json.gz is empty: data/chassis holds no readable "
            "screens.json (run tools/export/build_ecu_tree.py first)")

    # 8. the service-function mapping; fatal if empty
    n_service, _pairs = build_service_functions(out)
    if not n_service:
        problems.append(
            "service-functions.chassis.json resolved no chassis: data/chassis "
            "holds no readable screens.json (run build_ecu_tree.py first)")

    total_size = sum(
        os.path.getsize(os.path.join(dirpath, filename))
        for dirpath, _, filenames in os.walk(api)
        for filename in filenames
    )
    print(f"api tree: {total_size // (1024 * 1024)} MB -> {out}")
    if problems:
        print("EXPORT INCOMPLETE:")
        for p in problems:
            print(f"  - {p}")
        if not ns.allow_partial:
            print("  exiting 1; pass --allow-partial to ship without "
                  "group resolution")
            return 1
        print("  continuing anyway (--allow-partial)")
    if FALLBACKS:
        print(f"  WARNING: {len(FALLBACKS)} request(s) fell back to the "
              f"committed cache: {', '.join(FALLBACKS[:8])}"
              + (" ..." if len(FALLBACKS) > 8 else ""))
        # some requests came from the cache: fail unless --allow-stale
        if not ns.allow_stale:
            print("  exiting 1; pass --allow-stale to accept the mixed tree")
            return 1
        print("  continuing anyway (--allow-stale)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
