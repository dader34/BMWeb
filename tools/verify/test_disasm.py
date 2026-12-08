#!/usr/bin/env python3
"""The .IPO decompiler must match known keys, BMW's own source and corpus floors."""
import os
import sys
import json
import glob

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(os.path.dirname(HERE), d)
                for d in ("decompile", "sgbd", "export", "verify")]
import ipo_disasm as D                                          # noqa: E402
import ipo_screens as L1                                        # noqa: E402

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")


def main():
    """Run every decoder check.

    Returns:
        Exit code: 1 on any failure.
    """
    failures = []

    # -- MUST_EXX pool anchor --
    data = open(os.path.join(L1.SGDAT, "MUST_EXX.IPO"), "rb").read()
    ps, pool = D.find_pool(data)
    a = pool[0x0c3d] if len(pool) > 0x0c47 else None
    if a != ("s", "Read analog status"):
        failures.append(f"MUST_EXX pool anchor broken: pool[0x0c3d]={a}")
    print(f"  pool       MUST_EXX anchored at {ps}, "
          f"pool[0x0c3d]={a and a[1]!r}")


    # -- GSDS2 knowns --
    g = D.decompile("GSDS2")
    ana = {f["key"] for f in g["screens"]["s_ana2_834"]["fields"]}
    want = {"STAT_RADDREHZAHL_VL_WERT", "STAT_RADDREHZAHL_VR_WERT",
            "STAT_RADDREHZAHL_HL_WERT", "STAT_RADDREHZAHL_HR_WERT",
            "STAT_EDS1_WERT", "STAT_EDS5_WERT", "STAT_UBAT_WERT"}
    if ana != want:
        failures.append(f"GSDS2 s_ana2_834 keys drifted: {sorted(ana)}")
    if "s_code" not in g["screens"]:
        failures.append("GSDS2 s_code vanished -- decl parser regressed")
    ck = {f["key"] for f in g["screens"].get("s_code", {}).get("fields", [])}
    print(f"  gsds2      s_ana2_834 {len(ana)}/7 exact, "
          f"s_code {'present' if 's_code' in g['screens'] else 'MISSING'} "
          f"({len(ck)} fields)")

    # long proc names (AFS_60 declares two longer than 30 characters)
    a = D.decompile("AFS_60")
    for want in ("s_afs_fahrgestellnummern_vergleich",
                 "s_afs_motorlagewinkeloffset_lesen"):
        if want not in a["screens"]:
            failures.append(f"long proc name lost: {want}")
    print(f"  longnames  AFS_60 {len(a['screens'])} screens, "
          f"34-char declarations decoded")

    # -- control flow, against MUST_EXX's shipped source --
    data = open(os.path.join(L1.SGDAT, "MUST_EXX.IPO"), "rb").read()
    ps, pool = D.find_pool(data)
    decls = D.find_decls(data, ps)
    k, (off, typ, name, pid) = next(
        (k, d) for k, d in enumerate(decls) if d[2] == "instr")
    lo = off + 1 + len(name) + 1 + 4 + 1
    toks, unk, ln = D.walk(data, lo, decls[k + 1][0], pool)
    if unk:
        failures.append(f"MUST_EXX instr has {unk} unknown bytes")
    dtypes = [t["type"] for t in toks if t["op"] == "decl"]
    if dtypes != ["string", "int", "int", "int", "bool"]:
        failures.append(f"instr locals drifted: {dtypes}")
    ops = [t.get("name") for t in toks if t["op"] == "binop"]
    if ops != ["neg", "gt", "gt", "sub", "ge", "sub", "eq", "sub", "lt",
               "and", "add", "eq"]:
        failures.append(f"instr binop chain drifted: {ops}")
    calls = [t["name"] for t in toks if t["op"] == "call"]
    if calls != ["strlen", "strlen", "midstr"]:
        failures.append(f"instr calls drifted: {calls}")
    # the while's exit and back edge, resolved to byte offsets
    jf = [t["to"] for t in toks if t["op"] == "jfalse"]
    bk = [t["to"] for t in toks if t["op"] == "jump"]
    end = next(t["at"] for t in toks if t["op"] == "ret")
    if not jf or jf[0] != end or not bk or bk[0] >= end:
        failures.append(f"instr jumps drifted: jfalse {jf} jump {bk} end {end}")
    mu = D.decompile("MUST_EXX")
    if mu["coverage"] < 99.5:
        failures.append(f"MUST_EXX coverage regressed: {mu['coverage']}%")
    print(f"  flow       MUST_EXX instr byte-exact ({len(ops)} binops, "
          f"{len(dtypes)} decls), file {mu['coverage']}% covered")

    # -- inline STATE labels --
    # builtin 06 is followed by an inline state name and a 5-byte tail
    lw = D.decompile("LWS5")
    if lw.get("coverage", 0) < 95:
        failures.append(f"LWS5 coverage regressed: {lw.get('coverage')}%")
    print(f"  states     LWS5 {lw.get('coverage')}% coverage "
          f"(inline %STATE labels consumed)")


    # -- corpus floor --
    # floors sit about 10% under the current corpus
    n_ecus = fields = 0
    for p in glob.glob(os.path.join(ROOT, "data/inpa-ir/*.json")):
        ir = json.load(open(p, encoding="utf-8"))
        scrs = ir.get("screens") or {}
        if not scrs:
            continue
        n_ecus += 1
        fields += sum(1 for s in scrs.values()
                      for ln in s.get("lines") or [] if ln
                      for e in ln.get("elements") or [] if e.get("key"))
    if n_ecus < 1000:
        failures.append(f"IR corpus shrank: {n_ecus} ECUs (< 1000)")
    if fields < 90000:
        failures.append(f"IR keyed elements shrank: {fields} (< 90000)")
    print(f"  corpus     {n_ecus} IR ECUs, {fields} keyed elements "
          f"(floors 1000 / 90000)")

    if failures:
        print("\nFAIL")
        for f in failures:
            print("   -", f)
        return 1
    print("\nOK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
