#!/usr/bin/env python3
"""Derive a coding dispatcher (A_<cabd>.IPO) into a JSON program the runtime
can execute.

The A_ dispatcher is the coding logic NCS Expert runs host-side: which SGBD
jobs fire, in what order, with what arguments, and the BinBuf packet the
write is built from. It is walked once here into the call sequence per
jobname, string arguments resolved from the pool; the runtime replays it,
implementing only the CDH callbacks a write drives.

    python3 tools/decompile/ipo_coding_dispatch.py A_KMB46            # human dump
    python3 tools/decompile/ipo_coding_dispatch.py A_KMB46 --json     # the derived program
    python3 tools/decompile/ipo_coding_dispatch.py --corpus           # pool-decode coverage

For each jobname (SG_CODIEREN, ZCS_SCHREIBEN, ...): the ordered CDH calls
reached from its handler, with literal arguments and source pc. Control flow
is recorded as guards for the runtime to evaluate; computed arguments are
marked dynamic.

The A_ pool (no screen-style pool: find_pool returns None) is a typed record
stream after `\x12Constant Data\x0a`: `\x04<str>\x0a` string, `\x02<u16>`
int/ref, `\x01<byte>` byte, a lone `\x0a` separator (not a slot). `const n`
indexes the resulting flat slot list.
"""
import glob
import glob
import os
import sys
import json

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # tools/
from _cli import parse_args                                     # noqa: E402
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # tools/
from _cli import parse_args                                     # noqa: E402
import ipo_cdh                                                    # noqa: E402
import ipo_disasm as D                                            # noqa: E402


# ---- the A_-dialect constant pool ------------------------------------------

def a_pool(data):
    """The A_ dispatcher's const slots as ('s'|'i'|'b', value), or None if not that dialect."""
    j = data.find(b"\x12Constant Data\x0a")
    if j < 0:
        return None
    p = j + len(b"\x12Constant Data\x0a")
    # decl header: 4-byte id, \n, \n, \x00, u16 count
    if p + 9 > len(data):
        return None
    p += 4
    while p < len(data) and data[p] == 0x0a:
        p += 1
    if p < len(data) and data[p] == 0x00:
        p += 1
    p += 2                                    # u16 declared count (not relied on)
    # every record from here is a const slot, include name and imports too
    pool = []
    while p < len(data):
        t = data[p]
        if t == 0x0a:                         # separator, not a slot
            p += 1
            continue
        if t == 0x04:
            e = data.find(b"\x0a", p + 1)
            if e < 0:
                break
            pool.append(("s", data[p + 1:e].decode("latin-1")))
            p = e + 1
        elif t == 0x02:
            pool.append(("i", int.from_bytes(data[p + 1:p + 3], "little")))
            p += 3
        elif t == 0x01:
            pool.append(("b", data[p + 1]))
            p += 2
        else:
            break                             # trailing DLL sig table / EOF junk
    return pool


# ---- walking a proc into a linear call sequence ----------------------------

# callbacks a coding write uses; other calls are recorded but not flagged
_WRITE = ipo_cdh.WRITE_CALLBACKS


def _resolve_args(recent, arity):
    """The last `arity` pushed values, None where computed at runtime."""
    if arity <= 0:
        return []
    take = recent[-arity:] if len(recent) >= arity else ([None] *
                                                         (arity - len(recent)) + recent)
    return take


def walk_proc(data, pool, decls, name, cdh_names):
    """The ordered CDH calls in one proc: [{pc, call, arity, args, write}]."""
    for k, (off, typ, pname, pid) in enumerate(decls):
        if pname != name:
            continue
        ps, _ = D.find_pool(data)
        ce = D.code_end(data, ps)
        lo = D.body_start(data, off, name)
        hi = decls[k + 1][0] if k + 1 < len(decls) else (
            ps if ps is not None else ce)
        toks, unk, ln = D.walk(data, lo, hi, pool, cdh_names)
        calls = []
        # value stack: const/var push, binop pops 2 pushes 1, call pops its arity
        stack = []                            # literal value or None
        for t in toks:
            op = t["op"]
            if op == "const":
                stack.append(t.get("v"))
            elif op == "var":
                stack.append(None)            # computed
            elif op == "binop":
                if len(stack) >= 2:
                    del stack[-2:]
                elif stack:
                    stack.pop()
                stack.append(None)
            elif op == "call":
                cn = t["name"]
                sig = ipo_cdh.cdh_sig(t["n"])
                arity = len(sig) if sig else 0
                args = stack[-arity:] if arity and len(stack) >= arity else \
                    ([None] * max(0, arity - len(stack)) + stack[:])
                if arity:
                    del stack[-arity:]
                # the callback's result
                stack.append(None)
                calls.append({
                    "pc": t.get("at"),
                    "call": cn,
                    "arity": arity,
                    "args": args,
                    "params": [f"{d} {ty} {a}" for d, ty, a in sig] if sig else None,
                    "write": cn in _WRITE,
                })
            elif op == "calluser":
                calls.append({"pc": t.get("at"), "calluser": t["n"], "args": []})
                stack.append(None)
            # other tokens leave the stack alone
        return calls, unk, ln
    return None, 0, 0


# the jobnames cabimain routes
_JOBNAMES = [
    "SG_CODIEREN", "TEILBEREICH_CODIEREN", "FGNR_SCHREIBEN",
    "ZCS_SCHREIBEN", "ZCS_LOESCHEN", "FA_WRITE", "JOB_ERMITTELN",
    "CODIERINDEX_LESEN", "CODIERDATEN_LESEN", "FGNR_LESEN", "ZCS_LESEN",
]


def derive(ecu):
    """The full derived program for one dispatcher."""
    path = D.L1.ipo_path(ecu)
    data = open(path, "rb").read()
    pool = a_pool(data)
    if pool is None:
        raise SystemExit(f"{ecu}: not an A_-dialect dispatcher (no pool)")
    ps, _ = D.find_pool(data)
    ce = D.code_end(data, ps)
    decls = D.find_decls(data, ce)
    cdh_names = {op: row[0] for op, row in ipo_cdh.CDH_SLOTS.items()}
    procnames = [d[2] for d in decls]
    out = {"ecu": ecu, "procs": {}}
    # cabimain routes, Cod writes, *Lesen read
    for want in ("cabimain", "Cod", "CILesen", "Lesen", "NettoDat",
                 "FgnrLesen", "ZcsLesen"):
        if want not in procnames:
            continue
        calls, unk, ln = walk_proc(data, pool, decls, want, cdh_names)
        out["procs"][want] = {
            "calls": calls,
            "coverage": round(100 * (1 - unk / ln), 1) if ln else 100.0,
        }
    return out, pool


def main():
    """Dump one dispatcher, or measure pool-decode coverage with ``--corpus``.

    Returns:
        The process exit code.
    """
    ns = parse_args(__doc__,
                    positional=("dispatcher", "*", "an A_<CABD> dispatcher (.IPO stem)"),
                    flags={"--corpus": "pool-decode coverage over every A_*.IPO",
                           "--json": "print the derived program as JSON"})
    args = ns.dispatcher
    if ns.corpus:
        sgdat = D.L1.SGDAT
        files = sorted(glob.glob(os.path.join(sgdat, "A_*.IPO")) +
                       glob.glob(os.path.join(sgdat, "a_*.ipo")))
        ok = bad = 0
        for p in files:
            data = open(p, "rb").read()
            pool = a_pool(data)
            if pool and any(k == "s" for k, _ in pool):
                ok += 1
            else:
                bad += 1
        print(f"{ok} A_ dispatchers with a decoded pool, {bad} without "
              f"(of {len(files)})")
        return 0
    if not args:
        print(__doc__)
        return 0
    prog, pool = derive(args[0])
    if ns.json:
        print(json.dumps(prog, ensure_ascii=False, indent=1))
        return 0
    print(f"{prog['ecu']}: pool {len(pool)} slots")
    for pname, pd in prog["procs"].items():
        writes = [c for c in pd["calls"] if c.get("write")]
        print(f"\n  {pname}  ({len(pd['calls'])} calls, "
              f"{len(writes)} write-relevant, coverage {pd['coverage']}%)")
        for c in pd["calls"]:
            if "calluser" in c:
                continue
            lit = ", ".join(repr(a) for a in c["args"])
            star = " *" if c.get("write") else ""
            print(f"    {c['call']}({lit}){star}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
