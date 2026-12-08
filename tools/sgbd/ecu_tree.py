#!/usr/bin/env python3
"""Where a generator's output goes: data/chassis/<CHASSIS>/<ECU>/<file>.

A shared SGBD is stored once per car; always write through write_ecu() so the
copies stay identical.
"""
import os
import sys
import json
import glob
import gzip

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..")
TREE = os.path.join(ROOT, "data", "chassis")
CONFIG = os.path.join(ROOT, "data", "chassis-config")
GROUPS = os.path.join(ROOT, "data", "groups")
ECU_DIR = os.path.join(ROOT, "vendor", "EDIABAS", "Ecu")

_OWNERS = None
_PRGS = None

# names in a group's string pool that are not SGBDs
RESERVED_NAMES = {
    "done", "variante", "sgbd", "xyz", "ja", "nein", "error", "okay",
}


def _prg_names():
    """Every SGBD with data in data/ecu-src or the vendor .prg folder, lower-case."""
    global _PRGS
    if _PRGS is None:
        out = set()
        suf = ".job-code.json.gz"
        for p in glob.glob(os.path.join(ROOT, "data", "ecu-src", "*" + suf)):
            out.add(os.path.basename(p)[:-len(suf)].lower())
        for pat in ("*.prg", "*.PRG"):
            for p in glob.glob(os.path.join(ECU_DIR, pat)):
                out.add(os.path.basename(p)[:-4].lower())
        _PRGS = out
    return _PRGS


def group_variants():
    """{group: {sgbd, ...}}: the variants each group can identify.

    Read from the group's own tables, else from its IDENTIFIKATION bytecode;
    each name must have a real .prg.
    """
    out = {}
    for path in sorted(glob.glob(os.path.join(GROUPS, "*.json.gz"))):
        g = os.path.basename(path)[:-8].lower()
        try:
            with gzip.open(path) as f:
                data = json.load(f)
        except (OSError, ValueError):
            continue
        found = set()
        for rows in (data.get("tables") or {}).values():
            for r in rows:
                if not isinstance(r, dict):
                    continue
                gr = str(r.get("GRUPPE") or "").strip().lower()
                if gr and gr != g:
                    continue          # a master-table copy, not this group's
                for col in ("SGBD_NAME", "VARIANTE", "SGBD"):
                    n = str(r.get(col) or "").strip().lower()
                    if n and n not in RESERVED_NAMES and n in _prg_names():
                        found.add(n)
        for n in _variants_in_bytecode(data):
            if n not in RESERVED_NAMES and n in _prg_names():
                found.add(n)
        if found:
            out[g] = found
    return out


def _variants_in_bytecode(data):
    """Variant names the IDENTIFIKATION bytecode moves into its VARIANTE result."""
    st = data.get("strings") or []
    ops = data.get("ops") or []

    def lit(a):
        """The pool string a `[8, idx]` operand names, or None."""
        # pool strings may be str or raw bytes
        if (isinstance(a, list) and len(a) >= 2 and a[0] == 8
                and isinstance(a[1], int) and 0 <= a[1] < len(st)):
            v = st[a[1]]
            if isinstance(v, str):
                return v.rstrip("\x00")
            if isinstance(v, list):
                try:
                    return bytes(v).decode("latin1").rstrip("\x00")
                except (ValueError, TypeError):
                    return None
        return None

    var_regs = set()
    for op in ops:
        if op[0] == "ergs" and len(op[1]) >= 2:
            name = lit(op[1][0]); src = op[1][1]
            if name and name.upper() == "VARIANTE" and isinstance(src, list):
                var_regs.add(tuple(src))
    names = set()
    if not var_regs:
        return names
    for op in ops:
        if op[0] == "move" and len(op[1]) >= 2:
            dst = op[1][0]; val = lit(op[1][1])
            if isinstance(dst, list) and tuple(dst) in var_regs and val:
                v = val.strip().lower()
                if v:
                    names.add(v)
    return names


def owners():
    """{sgbd: [(chassis, ecu_code)]}: every car each SGBD serves, from data/chassis-config."""
    global _OWNERS
    if _OWNERS is not None:
        return _OWNERS
    out = {}
    gvars = group_variants()
    for p in sorted(glob.glob(os.path.join(CONFIG, "*.json"))):
        cid = os.path.basename(p)[:-5]
        if cid == "index":
            continue
        try:
            with open(p) as f:
                cfg = json.load(f)
        except (OSError, ValueError):
            continue
        for sec in cfg.get("sections", []):
            for e in sec.get("ecus", []):
                # an entry without a code has no folder: skip it, loudly
                code = e.get("code")
                if not code:
                    print(f"  ecu_tree: SKIPPED {cid} entry without a code "
                          f"(sgbd={e.get('sgbd')!r})", file=sys.stderr)
                    continue
                # the entry's own SGBD and its sibling dsN builds
                for sgbd in [e.get("sgbd")] + list(e.get("variants") or []):
                    sgbd = (sgbd or "").lower()
                    if sgbd:
                        out.setdefault(sgbd, []).append((cid, code))
                # plus every variant the group can identify, in its own folder
                grp = (e.get("group") or "").lower()
                own = (e.get("sgbd") or "").lower()
                for sgbd in gvars.get(grp, ()):
                    if sgbd == own:
                        continue      # already placed in its menu folder
                    out.setdefault(sgbd, []).append((cid, sgbd))
    # first owner wins
    for sgbd, places in out.items():
        seen = set()
        out[sgbd] = [p for p in places
                     if not (p in seen or seen.add(p))]
    _OWNERS = out
    return out


def ecu_dirs(sgbd):
    """Every folder this SGBD's output belongs in. Empty if no car uses it."""
    return [os.path.join(TREE, cid, code)
            for cid, code in owners().get(str(sgbd).lower(), [])]


def _folder_sgbd(d):
    """The SGBD a folder's ecu.json declares as its own, or None."""
    try:
        with open(os.path.join(d, "ecu.json")) as f:
            return (json.load(f).get("sgbd") or "").lower() or None
    except (OSError, ValueError):
        return None


def write_ecu(sgbd, name, obj, raw=None):
    """Write one file into every car folder whose ecu.json names this SGBD.

    `obj` is JSON-serialised unless `raw` (bytes/str) is given. Returns the
    number of copies written.
    """
    dirs = []
    skipped = []
    for d in ecu_dirs(sgbd):
        own = _folder_sgbd(d)
        if own is None or own == str(sgbd).lower():
            dirs.append(d)
        else:
            skipped.append((d, own))
    if skipped and not dirs:
        where = ", ".join(f"{os.path.relpath(d, TREE)} (owned by {o})"
                          for d, o in skipped[:4])
        print(f"  ecu_tree: DROPPED {name} for {sgbd}: its folders belong "
              f"to a sibling variant -- {where}", file=sys.stderr)
    elif not dirs:
        print(f"  ecu_tree: DROPPED {name} for {sgbd}: "
              f"no chassis-config entry names this SGBD", file=sys.stderr)
    payload = raw if raw is not None else json.dumps(
        obj, ensure_ascii=False, separators=(",", ":"))
    if isinstance(payload, str):
        payload = payload.encode("utf-8")
    for d in dirs:
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, name), "wb") as f:
            f.write(payload)
    return len(dirs)


def read_ecu(sgbd, name):
    """Read one file back. Any copy will do; they are written together."""
    for d in ecu_dirs(sgbd):
        p = os.path.join(d, name)
        if os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                return json.load(f)
    return None


def all_sgbds():
    """Every SGBD with a .prg."""
    return sorted(_prg_names())
