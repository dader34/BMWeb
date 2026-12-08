#!/usr/bin/env python3
"""Survey pass for jobs-to-JSON: how much of each SGBD is declarative?

Walks the compiled BEST2 bytecode of every job in a set of .prg files (job
table at *0x88, 0x44-byte entries, stream XOR 0xF7, as in EdiabasNet.cs) and
classifies each job:

    static       no bus traffic at all -- results computed locally
    fixed_read   sends telegrams, takes no arguments, straight-line code
    param_read   same, but job arguments (par*) feed the request
    looped_read  result loop (back-branch around erg* stores) -- FS_LESEN shape
    computed     dense bit/arith work or external procedure calls: real code
                 (seed-key login, checksummed writes, flash primitives)

The first four can become declarative JSON specs; `computed` needs real
code. A second count covers only the jobs the IR references.

    python3 tools/sgbd/sgbd_survey.py                  # E46 set (from CFGDAT config)
    python3 tools/sgbd/sgbd_survey.py ms450ds0 ...     # explicit SGBDs
    python3 tools/sgbd/sgbd_survey.py --all            # every .prg in vendor
    python3 tools/sgbd/sgbd_survey.py --dump ms450ds0 STATUS_LESEN   # disassemble
"""
import os
import re
import sys
import json
import glob
import struct
import collections

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))                    # tools/, for _cli
from _cli import parse_args                                   # noqa: E402
ROOT = os.path.join(HERE, "..", "..")
ECU_DIR = os.path.join(ROOT, "vendor", "EDIABAS", "Ecu")
IR_DIR = os.path.join(ROOT, "data", "inpa-ir")
CFG = os.path.join(ROOT, "vendor", "EC-APPS", "INPA", "CFGDAT", "E46.ENG")

# opcode number -> name
_OPS_PATH = os.path.join(os.path.dirname(HERE), "best2_ops.json")
if not os.path.exists(_OPS_PATH):
    raise SystemExit(f"{_OPS_PATH} missing -- required opcode table "
                     "(best2_ops.json, transcribed from EdiabasNet.cs)")
OPS = json.load(open(_OPS_PATH))

# operand byte counts per addressing mode; mode 8 (string) is handled inline
MODE_LEN = {0: 0, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 2, 7: 4, 8: None,
            9: 3, 10: 2, 11: 4, 12: 5, 13: 4, 14: 4, 15: 3}

SENDS = {"xsend", "xsendf", "xsendr", "xsendex", "xrequf", "xraw"}
RECVS = {"xrecv", "xrecvex"}
PARAMS = {"parb", "parl", "parn", "parr", "pars", "parw", "pary"}
RESULTS = {"ergb", "ergc", "ergd", "ergi", "ergl", "ergr", "ergs",
           "ergw", "ergy", "ergsysi"}
TABLES = {"tabset", "tabsetex", "tabseek", "tabseeku", "tabget", "tabline",
          "tabcols", "tabrows"}
FLOATS = {"fadd", "fsub", "fmul", "fdiv", "fix2flt", "flt2fix", "y42flt",
          "y82flt", "flt2y4", "flt2y8", "flt2a", "a2flt", "setflt"}
INTMATH = {"adds", "subb", "mult", "divs", "addc", "subc"}
BITOPS = {"and", "or", "xor", "not", "asl", "asr", "lsl", "lsr"}
EXTCALL = {"pcall", "plink", "plinkv", "pjtsr"}
JUMPS = {"jump", "ja", "jae", "jbe", "jc", "jg", "jge", "jl", "jle",
         "jmi", "jnt", "jnv", "jnz", "jpl", "jt", "jv", "jz"}

# Protocol bookkeeping results. Bare _AUFTRAG1/_ANTWORT1 are real data in some SGBDs.
INTERNAL = re.compile(r"^(_TEL_|JOB_|SAETZE|VARIANTE$)")


# stem -> path caches for the Ecu dir
_PRG_PATHS = None
_GRP_PATHS = None


def _scan_ecu_dir():
    """Index the Ecu directory once: lowered stem -> path, .prg and .grp."""
    global _PRG_PATHS, _GRP_PATHS
    if _PRG_PATHS is not None:
        return
    _PRG_PATHS, _GRP_PATHS = {}, {}
    for p in glob.glob(os.path.join(ECU_DIR, "*")):
        ext = p[-4:].lower()
        if ext == ".prg":
            _PRG_PATHS.setdefault(os.path.basename(p)[:-4].lower(), p)
        elif ext == ".grp":
            _GRP_PATHS.setdefault(os.path.basename(p)[:-4].lower(), p)


def have_prg(stem):
    """Is there a .prg for this stem, in either extension case?"""
    _scan_ecu_dir()
    return stem.lower() in _PRG_PATHS


def sgbd_path(stem):
    """Path of the .prg (else .grp) for this stem, or None."""
    _scan_ecu_dir()
    s = stem.lower()
    return _PRG_PATHS.get(s) or _GRP_PATHS.get(s)


def read_jobs(path):
    """(data, [(name, address)]) from a .prg; ValueError if truncated."""
    data = open(path, "rb").read()
    if len(data) < 0x8C:
        raise ValueError(f"{path}: truncated .prg "
                         f"({len(data)} bytes; header needs 0x8C)")
    (job_off,) = struct.unpack_from("<i", data, 0x88)
    if job_off < 0 or job_off >= len(data):
        return data, []
    if job_off + 4 > len(data):
        raise ValueError(f"{path}: job table at 0x{job_off:x} runs past "
                         f"EOF ({len(data)} bytes)")
    (n,) = struct.unpack_from("<i", data, job_off)
    jobs, pos = [], job_off + 4
    for _ in range(max(0, n)):
        raw = bytes(b ^ 0xF7 for b in data[pos:pos + 0x44])
        if len(raw) < 0x44:
            break
        name = raw[:0x40].split(b"\0")[0].decode("latin-1", "replace")
        (addr,) = struct.unpack_from("<I", raw, 0x40)
        jobs.append((name, addr))
        pos += 0x44
    return data, jobs


_REGS_PATH = os.path.join(os.path.dirname(HERE), "best2_regs.json")
REGS = json.load(open(_REGS_PATH)) if os.path.exists(_REGS_PATH) else {}


def _reg(b):
    """A register byte's name (`B0`, `S1`...), or `rNN` when unknown."""
    return REGS.get(str(b), f"r{b:02x}")


def walk(data, addr, limit=250_000):
    """Yield (op_addr, opname, args) until two consecutive eoj.

    Operands are dicts: "v" immediate, "r" register, "s" string, plus
    "i"/"ir"/"len"/"lenr" for indexed forms. Jump targets are absolute.
    """
    pos, eoj_run, seen = addr, 0, 0
    while seen < limit and pos + 2 <= len(data):
        start = pos
        op = data[pos] ^ 0xF7
        modes = data[pos + 1] ^ 0xF7
        pos += 2
        name = OPS.get(str(op))
        if name is None:
            return  # decode drifted: stop rather than emit garbage
        args = []
        for mode in ((modes & 0xF0) >> 4, modes & 0x0F):
            if mode == 0:
                continue
            if mode == 8:  # ImmStr: 2-byte length + payload
                if pos + 2 > len(data):
                    return
                (slen,) = struct.unpack("<h", bytes(
                    b ^ 0xF7 for b in data[pos:pos + 2]))
                pos += 2
                raw = bytes(b ^ 0xF7 for b in data[pos:pos + max(0, slen)])
                pos += max(0, slen)
                # "b" keeps raw bytes: telegram templates contain NULs
                args.append({"m": mode,
                             "s": raw.split(b"\0")[0].decode("latin-1",
                                                             "replace"),
                             "b": list(raw)})
                continue
            ln = MODE_LEN.get(mode, 0)
            raw = bytes(b ^ 0xF7 for b in data[pos:pos + ln])
            pos += ln
            if len(raw) < ln:
                return
            if mode in (1, 2, 3, 4):                     # plain register
                args.append({"m": mode, "r": _reg(raw[0])})
            elif mode in (5, 6, 7):                      # immediate
                args.append({"m": mode,
                             "v": int.from_bytes(raw, "little")})
            elif mode == 9:                              # reg[#imm]
                args.append({"m": mode, "r": _reg(raw[0]),
                             "i": int.from_bytes(raw[1:3], "little")})
            elif mode == 10:                             # reg[reg]
                args.append({"m": mode, "r": _reg(raw[0]),
                             "ir": _reg(raw[1])})
            elif mode == 11:                             # reg[idxreg+#imm]
                # register, index register, 16-bit offset
                args.append({"m": mode, "r": _reg(raw[0]),
                             "ir": _reg(raw[1]),
                             "i": int.from_bytes(raw[2:4], "little")})
            elif mode == 12:                             # reg[#idx]#len
                args.append({"m": mode, "r": _reg(raw[0]),
                             "i": int.from_bytes(raw[1:3], "little"),
                             "len": int.from_bytes(raw[3:5], "little")})
            elif mode == 13:                             # reg[#idx]lenreg
                args.append({"m": mode, "r": _reg(raw[0]),
                             "i": int.from_bytes(raw[1:3], "little"),
                             "lenr": _reg(raw[3])})
            elif mode == 14:                             # reg[idxreg]#len
                args.append({"m": mode, "r": _reg(raw[0]),
                             "ir": _reg(raw[1]),
                             "len": int.from_bytes(raw[2:4], "little")})
            else:                                        # 15: reg[idxreg]lenreg
                args.append({"m": mode, "r": _reg(raw[0]),
                             "ir": _reg(raw[1]), "lenr": _reg(raw[2])})
        # jump targets are signed, relative to the next instruction
        if name in JUMPS and args and args[0].get("m") == 7:
            v = args[0]["v"]
            if v >= 0x80000000:
                v -= 0x100000000
            args[0]["v"] = pos + v
        yield start, name, args
        seen += 1
        if name == "eoj":
            eoj_run += 1
            if eoj_run >= 2:
                return
        else:
            eoj_run = 0


def fmt_arg(opname, a):
    """One operand, EdiabasNet GetOpArgText style."""
    m = a.get("m")
    if "s" in a:
        return f'"{a["s"]}"'
    if "v" in a:
        if opname in JUMPS:
            return f'L{a["v"]:06x}'
        return f'#${a["v"]:x}'
    if m == 11:      # reg[idxreg+#imm]
        return f'{a["r"]}[{a["ir"]}+#${a["i"]:x}]'
    idx = (f'#${a["i"]:x}' if "i" in a else a["ir"]) if ("i" in a or "ir" in a) \
        else None
    ln = (f'#${a["len"]:x}' if "len" in a else a.get("lenr"))
    if idx is not None:
        return f'{a["r"]}[{idx}]' + (f'#{ln}' if ln else "")
    return a.get("r", "?")


def classify(data, addr, ops=None):
    """(archetype, features) for one job; `ops` may be pre-decoded."""
    f = collections.Counter()
    back_branch = loop_with_erg = False
    ops_seen = []
    if ops is None:
        ops = list(walk(data, addr))
    # loop bodies: spans of backward branches within the job
    loops = [(a[0]["v"], st) for st, n, a in ops
             if n in JUMPS and a and "v" in a[0] and addr <= a[0]["v"] < st]

    def in_loop(a):
        """Is address `a` inside any detected loop body?"""
        return any(lo <= a <= hi for lo, hi in loops)

    for start, name, args in ops:
        imms = [a["v"] for a in args if "v" in a]
        # register-only math inside a loop
        if name in (BITOPS | INTMATH) and not imms and in_loop(start):
            f["loopmath"] += 1
        ops_seen.append((start, name))
        f["ops"] += 1
        if name in SENDS:
            f["send"] += 1
        elif name in RECVS:
            f["recv"] += 1
        elif name in PARAMS:
            f["par"] += 1
        elif name in RESULTS:
            f["erg"] += 1
        elif name in TABLES:
            f["tab"] += 1
        elif name in FLOATS:
            f["flt"] += 1
        elif name in INTMATH:
            f["math"] += 1
        elif name in BITOPS:
            f["bit"] += 1
        elif name in EXTCALL:
            f["ext"] += 1
        elif name == "jtsr":
            f["sub"] += 1
        if name in JUMPS and imms:
            target = imms[0]
            # below the job's start is a tail jump, not a loop
            if addr <= target < start:
                back_branch = True
                # a result store inside the loop makes it a result loop
                if any(t >= target and n in RESULTS for t, n in ops_seen):
                    loop_with_erg = True
    if f["ops"] == 0:
        return "empty", f
    comm = f["send"] + f["recv"]
    # computed: looped register math, external calls or heavy float work
    if f["ext"] or (f["loopmath"] >= 6 and comm) or f["flt"] > 24:
        return "computed", f
    if comm == 0:
        return "static", f
    if loop_with_erg:
        return "looped_read", f
    if back_branch and comm:
        # loop around the communication itself
        return "looped_read", f
    if f["par"]:
        return "param_read", f
    return "fixed_read", f


def e46_sgbds():
    """E46 SGBD names from the running app, else from E46.ENG."""
    import urllib.request
    port = os.environ.get("BMWEB_PORT") or os.environ.get("BMACW_PORT")
    if port:
        try:
            # the first chassis call can be slow
            c = json.load(urllib.request.urlopen(
                f"http://127.0.0.1:{port}/api/chassis/E46", timeout=60))
            return sorted({e["sgbd"].lower() for s in c["sections"]
                           for e in s["ecus"] if e.get("sgbd")})
        except Exception as ex:
            print(f"WARNING: chassis API failed ({type(ex).__name__}: {ex}); "
                  f"falling back to CFGDAT scan (fewer SGBDs)", file=sys.stderr)
    names = set()
    for m in re.finditer(r"^ENTRY=(\w+)", open(CFG, encoding="latin-1").read(),
                         re.M):
        code = m.group(1).lower()
        for cand in (code, code + "ds0"):
            if have_prg(cand):
                names.add(cand)
    return sorted(names)


def all_shipped_sgbds():
    """Every SGBD any shipped chassis config names."""
    names = set()
    for p in glob.glob(os.path.join(ROOT, "data", "chassis-config", "*.json")):
        if os.path.basename(p) == "index.json":
            continue
        try:
            with open(p) as f:
                d = json.load(f)
        except (OSError, ValueError):
            continue
        for sec in d.get("sections", []):
            for e in sec.get("ecus", []):
                # plus sibling variant builds
                for stem in [e.get("sgbd")] + list(e.get("variants") or []):
                    stem = (stem or "").lower()
                    if stem.endswith(".prg"):
                        stem = stem[:-4]
                    if stem and have_prg(stem):
                        names.add(stem)
    return sorted(names)


def ir_jobs_for(sgbd):
    """Jobs the decompiled INPA screens run for this SGBD."""
    stems = {sgbd}
    for suf in ("ds0", "ds2", "ds1", "_n", "ds"):
        if sgbd.endswith(suf):
            stems.add(sgbd[:-len(suf)])
    jobs = set()
    for f in glob.glob(os.path.join(IR_DIR, "*.json")):
        if os.path.basename(f)[:-5].lower() not in stems:
            continue
        ir = json.load(open(f))
        for scr in ir.get("screens", {}).values():
            for j in scr.get("jobs", []):
                jobs.add(j["name"].upper())
            for d in (scr.get("dispatch") or {}).values():
                if d.get("job"):
                    jobs.add(d["job"].upper())
        for menu in ir.get("menus", {}).values():
            for it in menu.get("items", []):
                if it.get("job"):
                    jobs.add(it["job"].upper())
        if ir.get("variantJob"):
            jobs.add(ir["variantJob"].upper())
    return jobs


def main():
    """CLI entry: classify the jobs of the named SGBDs, or dump one job.

    Returns:
        Exit code: 1 when any .prg failed to parse.
    """
    ns = parse_args(__doc__,
                    positional=("args", "*", "SGBDs, or `SGBD JOB` with --dump"),
                    flags={"--dump": "print one job's bytecode listing",
                           "--all": "every .prg in the Ecu directory"})
    args = ns.args

    if ns.dump:
        sgbd, want = args[0].lower(), args[1].upper()
        path = sgbd_path(sgbd)
        if not path:
            raise SystemExit(f"no such SGBD: {sgbd}")
        data, jobs = read_jobs(path)
        addr = next(a for n, a in jobs if n.upper() == want)
        # label branch targets
        targets = {a[0]["v"] for _, n, a in walk(data, addr)
                   if n in JUMPS and a and "v" in a[0]}
        for start, name, args in walk(data, addr):
            print(("L%06x:" % start if start in targets else " " * 8)
                  + f" {start:06x}  {name:9} " + ", ".join(fmt_arg(name, a)
                                                           for a in args))
        return 0

    if ns.all:
        _scan_ecu_dir()
        targets = sorted(_PRG_PATHS)
    elif args:
        targets = [a.lower() for a in args]
    else:
        targets = e46_sgbds()

    order = ["fixed_read", "param_read", "looped_read", "static",
             "computed", "empty"]
    total = collections.Counter()
    ir_total = collections.Counter()
    per_ecu = []
    examples = collections.defaultdict(list)
    # bad .prg files are reported at the end and make the exit nonzero
    failed = []
    for sgbd in targets:
        path = sgbd_path(sgbd)
        if not path:
            continue
        try:
            data, jobs = read_jobs(path)
        except (ValueError, struct.error) as ex:
            failed.append((sgbd, f"{type(ex).__name__}: {ex}"))
            continue
        counts = collections.Counter()
        ir_ref = ir_jobs_for(sgbd)
        ir_counts = collections.Counter()
        for name, addr in jobs:
            arch, f = classify(data, addr)
            counts[arch] += 1
            total[arch] += 1
            if name.upper() in ir_ref:
                ir_counts[arch] += 1
                ir_total[arch] += 1
                if len(examples[arch]) < 6:
                    examples[arch].append(f"{sgbd}:{name}")
        per_ecu.append((sgbd, len(jobs), counts, len(ir_ref), ir_counts))

    print(f"{'SGBD':14} {'jobs':>5}  "
          + " ".join(f"{k[:6]:>6}" for k in order)
          + "   | IR-used: total  declarative")
    for sgbd, n, c, nir, irc in per_ecu:
        decl = sum(irc[k] for k in ("fixed_read", "param_read",
                                    "looped_read", "static"))
        used = sum(irc.values())
        print(f"{sgbd:14} {n:>5}  "
              + " ".join(f"{c[k]:>6}" for k in order)
              + f"   |           {used:>3}       {decl:>3}")

    n_all = sum(total.values())
    decl_all = sum(total[k] for k in ("fixed_read", "param_read",
                                      "looped_read", "static"))
    n_ir = sum(ir_total.values())
    decl_ir = sum(ir_total[k] for k in ("fixed_read", "param_read",
                                        "looped_read", "static"))
    print(f"\nALL JOBS      {n_all:>6}: "
          + "  ".join(f"{k}={total[k]}" for k in order))
    if n_all:
        print(f"  declarative {decl_all}/{n_all} = {100*decl_all/n_all:.1f}%")
    print(f"IR-REFERENCED {n_ir:>6}: "
          + "  ".join(f"{k}={ir_total[k]}" for k in order))
    if n_ir:
        print(f"  declarative {decl_ir}/{n_ir} = {100*decl_ir/n_ir:.1f}%")
    print("\nIR-referenced examples per archetype:")
    for k in order:
        if examples[k]:
            print(f"  {k:12} {', '.join(examples[k])}")
    if failed:
        print(f"\n{len(failed)} SGBD(s) failed to parse:", file=sys.stderr)
        for s, msg in failed:
            print(f"  {s}: {msg}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
