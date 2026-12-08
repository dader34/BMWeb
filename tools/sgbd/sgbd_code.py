#!/usr/bin/env python3
"""Export each job's BEST2 instruction stream as executable JSON.

Declarative specs (sgbd_spec.py) cannot express every job, so the VM runs the
job program itself, as EDIABAS does. This is the VM's input format, per SGBD:

    {
      "format": 1, "sgbd": "ms450ds0",
      "ops": [[opcode, [operand, ...]], ...],     // whole file, one array
      "jobs": {"STATUS_UBATT": 1423, ...},        // name -> index into ops
      "strings": ["...", ...]                     // dedup pool, see below
    }

Operands are compact arrays rather than objects, to keep the download small:

    [MODE, ...payload]   payload by mode:
      imm      [v]                    5,6,7
      reg      [regName]              1,2,3,4
      str      [poolIndex]            8
      reg[imm] [regName, idx]         9
      reg[reg] [regName, idxReg]      10
      ranged   [regName, idx|idxReg, len|lenReg]   12,13,14,15
               (a null idx means "use the register named next"; the mode
                tells them apart)

Jump targets are rewritten from PC-relative byte offsets to ops indices. A
target that does not land on an instruction is reported, never clamped.

    python3 tools/sgbd/sgbd_code.py ms450ds0            # one, to stdout stats
    python3 tools/sgbd/sgbd_code.py --all-chassis  # -> data/chassis/*/*/
"""
import os
import sys
import json
import struct

HERE = os.path.dirname(os.path.abspath(__file__))
import _engine                            # noqa: E402,F401  sys.path setup
from _cli import parse_args                                   # noqa: E402
import sgbd_survey as S                                       # noqa: E402
import sgbd_spec as SP                                        # noqa: E402

ROOT = os.path.join(HERE, "..", "..")
import ecu_tree as ET                                        # noqa: E402

# jump targets are recognised by the survey's JUMPS set; every other mode-7
# immediate stays a number


def encode(data, addr_list):
    """Decode a .prg region into one shared ops list and an addr->index map."""
    ops = []
    index = {}          # byte address -> ops index
    strings = []
    spool = {}

    def sref(s):
        """Index of string literal `s` in the pool, interning it on first use."""
        # keyed by the exact bytes, so literals differing past a NUL stay apart
        if s not in spool:
            spool[s] = len(strings)
            strings.append(s)
        return spool[s]

    def bref(raw):
        """Index of raw byte literal `raw` in the pool, interned as a byte list."""
        # stored as a byte list, not a string, so no encoding can mangle it
        key = ("b",) + tuple(raw)
        if key not in spool:
            spool[key] = len(strings)
            strings.append(list(raw))
        return spool[key]

    def enc_arg(name, a):
        """One decoded operand as the compact list the VM evaluates."""
        m = a.get("m")
        if "s" in a:
            # raw bytes: telegram templates contain NULs
            raw = a.get("b")
            if raw is not None:
                return [m, bref(raw)]
            return [m, sref(a["s"])]
        if "v" in a:
            return [m, a["v"]]
        r = a.get("r")
        if m == 9:
            return [m, r, a.get("i")]
        if m == 10:
            return [m, r, a.get("ir")]
        if m == 11:
            # reg[idxreg+#imm]: [11, reg, idxReg, imm]
            return [m, r, a.get("ir"), a.get("i")]
        if m in (12, 13, 14, 15):
            return [m, r,
                    a.get("i") if a.get("i") is not None else a.get("ir"),
                    a.get("len") if a.get("len") is not None
                    else a.get("lenr")]
        return [m, r]

    pending = list(addr_list)
    seen = set()
    while pending:
        start = pending.pop(0)
        if start in seen:
            continue
        for st, name, args in S.walk(data, start):
            if st in index:
                break               # already encoded from another entry
            index[st] = len(ops)
            seen.add(st)
            ops.append([name, [enc_arg(name, a) for a in args]])
            # jump targets are entry points too (they can land past eoj)
            if name in S.JUMPS and args and args[0].get("m") == 7:
                tgt = args[0].get("v")
                if isinstance(tgt, int) and 0 <= tgt < len(data)                         and tgt not in seen:
                    pending.append(tgt)
    return ops, index, strings


def relocate(ops, index):
    """Rewrite jump operands from byte offsets to ops indices."""
    unresolved = 0
    for i, (name, args) in enumerate(ops):
        if name in S.JUMPS and args and args[0][0] == 7:
            tgt = args[0][1]
            if tgt in index:
                args[0] = [7, index[tgt]]
            else:
                # unreached target: keep the raw offset and flag it
                args[0] = [7, None]
                unresolved += 1
    return unresolved


def export(sgbd, write=True, all_jobs=False, dest=None):
    """Encode one SGBD's job code for the VM.

    Args:
        sgbd: The SGBD name.
        write: Store the gzipped JSON.
        all_jobs: Every declared job, not just those the screens use.
        dest: Output path instead of the chassis tree.

    Returns:
        ``(sgbd, n_jobs, n_ops, n_unresolved_jumps, bytes_written)``, or None.
    """
    data, jobs = SP.load(sgbd)
    ir = S.ir_jobs_for(sgbd)
    # INITIALISIERUNG and the exit job always ship
    always = {"INITIALISIERUNG", "IDENTIFIKATION", "ENDE"}
    # all_jobs: every declared job, not only those the screens name
    wanted = [(n, a) for n, a in jobs
              if not n.startswith("_")
              and (all_jobs or n.upper() in ir or n.upper() in always)]
    if not wanted:
        return None
    ops, index, strings = encode(data, [a for _, a in wanted])
    unresolved = relocate(ops, index)
    out = {"format": 1, "sgbd": sgbd,
           "jobs": {n: index[a] for n, a in wanted if a in index},
           "ops": ops, "strings": strings}
    if unresolved:
        out["unresolvedJumps"] = unresolved
    if write:
        # job-code is stored gzipped: by far the largest data, read only by the VM
        import gzip as _gz
        blob = _gz.compress(json.dumps(
            out, ensure_ascii=False, separators=(",", ":")).encode(), 6)
        if dest:
            # an explicit destination bypasses the chassis tree
            with open(dest, "wb") as f:
                f.write(blob)
            return (sgbd, len(out["jobs"]), len(ops), unresolved, len(blob))
        n = ET.write_ecu(sgbd, "job-code.json.gz", None, raw=blob)
        return (sgbd, len(out["jobs"]), len(ops), unresolved,
                len(blob) if n else 0)
    return (sgbd, len(out["jobs"]), len(ops), unresolved, 0)


def main():
    """CLI entry: export job code for the named SGBDs, then rewrite the index.

    Returns:
        1 when any .prg failed to parse, else 0.
    """
    ns = parse_args(__doc__,
                    positional=("sgbd", "*", "SGBDs to export (default: E46's)"),
                    flags={"--all-jobs": "every declared job, not just the IR-referenced ones",
                           "--all-chassis": "every SGBD any shipped ECU names (implies --all-jobs)"})
    args = [a.lower() for a in ns.sgbd]
    all_jobs = ns.all_jobs
    # --all-chassis: every SGBD any shipped ECU names; implies --all-jobs
    if ns.all_chassis:
        targets = args or S.all_shipped_sgbds()
        all_jobs = True
    else:
        targets = args or S.e46_sgbds()
    tot_ops = tot_bytes = tot_unres = 0
    # collect .prg failures, report them at the end, exit nonzero
    failed = []
    for sgbd in targets:
        try:
            r = export(sgbd, all_jobs=all_jobs)
        except SystemExit:
            continue
        except (ValueError, struct.error) as ex:
            failed.append((sgbd, f"{type(ex).__name__}: {ex}"))
            continue
        if not r:
            continue
        name, njobs, nops, unres, size = r
        tot_ops += nops
        tot_bytes += size
        tot_unres += unres
        flag = f"  UNRESOLVED {unres}" if unres else ""
        print(f"  {name:12} {njobs:3} jobs {nops:6} ops "
              f"{size//1024:5} KB{flag}")
    print(f"code: {tot_ops} ops, {tot_bytes//1024} KB, "
          f"{tot_unres} unresolved jumps")
    write_index()
    if failed:
        print(f"\n{len(failed)} SGBD(s) failed to parse:", file=sys.stderr)
        for s, msg in failed:
            print(f"  {s}: {msg}", file=sys.stderr)
        return 1
    return 0


def write_index():
    """Write the manifest of SGBDs with shipped code, from the whole tree."""
    # walk the per-car tree and collect distinct SGBDs from their ecu.json
    if not os.path.isdir(ET.TREE):
        return
    names = set()
    for cid in os.listdir(ET.TREE):
        cd = os.path.join(ET.TREE, cid)
        if not os.path.isdir(cd):
            continue
        for code in os.listdir(cd):
            if not os.path.exists(os.path.join(cd, code, "job-code.json.gz")):
                continue
            ep = os.path.join(cd, code, "ecu.json")
            try:
                with open(ep) as f:
                    names.add(json.load(f).get("sgbd") or code.lower())
            except (OSError, ValueError):
                names.add(code.lower())
    names = sorted(names)
    out_dir = os.path.join(ROOT, "data", "job-code")
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "index.json"), "w") as f:
        json.dump({"format": 1, "sgbds": names}, f, separators=(",", ":"))
    print(f"index: {len(names)} sgbds with code")


if __name__ == "__main__":
    sys.exit(main())
