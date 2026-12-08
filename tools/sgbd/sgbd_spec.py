#!/usr/bin/env python3
"""Lift a job's BEST2 bytecode into a declarative JSON spec: what the job
sends, how it checks the answer, which response bytes become which results,
and each result's scale and unit, so the job can run without the .prg.

Fields that cannot be read from the bytecode are left out and the spec is
marked partial; nothing is guessed.

    python3 tools/sgbd/sgbd_spec.py ms450ds0 STATUS_UBATT       # one job
    python3 tools/sgbd/sgbd_spec.py ms450ds0 --all              # every job
    python3 tools/sgbd/sgbd_spec.py ms450ds0 --write            # -> data/job-specs/
"""
import os
import re
import sys
import json
from typing import Optional

HERE = os.path.dirname(os.path.abspath(__file__))
import _engine                            # noqa: E402,F401  sys.path setup
from _cli import parse_args                                   # noqa: E402
import sgbd_survey as S                                       # noqa: E402
import best2_abstract as BA                                   # noqa: E402

OUT_DIR = os.path.join(HERE, "..", "..", "data", "job-specs")

SPEC_VERSION = 1

# opcodes that send the request; response offsets exist only after one runs
SEND_OPS = {"xsend", "xsendf", "xsendr", "xsendex", "xrequf", "xraw"}

# opcodes that read a range of response bytes (addressing modes 12-15)
RANGE_READ_OPS = {"move", "scut", "y2bcd", "y2hex", "ergs"}

# result-writing opcodes -> the EDIABAS result type they produce
ERG_TYPE = {"ergb": "byte", "ergw": "word", "ergd": "dword", "ergi": "int",
            "ergl": "long", "ergr": "real", "ergs": "string", "ergy": "binary",
            "ergc": "char"}

# protocol bookkeeping results, not ECU data
INTERNAL = S.INTERNAL


def _num(s):
    """Parse an EDIABAS float string (decimal comma), or None."""
    try:
        return float(s.replace(",", "."))
    except (ValueError, AttributeError):
        return None


def extract(data, addr, sgbd, job):
    """Lift one job's declarative spec from its bytecode.

    Args:
        data: Decoded .prg bytes.
        addr: Job code address.
        sgbd: SGBD name.
        job: Job name.

    Returns:
        The spec dict, with `gaps` naming what could not be lifted.
    """
    ops = list(S.walk(data, addr))
    arch, feats = S.classify(data, addr, ops)
    spec = {"spec": SPEC_VERSION, "sgbd": sgbd, "job": job,
            "archetype": arch, "confidence": "partial"}
    gaps = []

    # ---- request ----
    # Constant stores before `etag "_TEL_AUFTRAG"` give the template; register
    # stores and `spaste` are argument slots.
    req, arg_slots = {}, []
    for start, name, args in ops:
        if name == "etag" and any(a.get("s") == "_TEL_AUFTRAG" for a in args):
            break
        if len(args) != 2:
            continue
        dst, src = args
        if dst.get("m") != 9:            # not reg[#imm]
            continue
        idx = dst.get("i")
        if name == "spaste":
            arg_slots.append(idx)
        elif name == "move":
            if "v" in src:
                req[idx] = src["v"]
            elif "r" in src:
                arg_slots.append(idx)
    if req:
        top = max(req) + 1
        spec["request"] = {
            "bytes": [req.get(i) for i in range(top)],
            "argSlots": sorted(set(arg_slots)),
        }
        if any(b is None for b in spec["request"]["bytes"]):
            gaps.append("request has unresolved byte positions")
    else:
        gaps.append("request template not recovered")

    # ---- validation + status table ----
    checks = []
    for _, name, args in ops:
        if name != "ergs":
            continue
        lit = [a["s"] for a in args if "s" in a]
        if len(lit) >= 2 and lit[0] == "JOB_STATUS" and lit[1].startswith("ERROR_"):
            checks.append(lit[1])
    if checks:
        spec["validate"] = sorted(set(checks))
    tabs = [a["s"] for _, n, args in ops if n in ("tabset", "tabsetex")
            for a in args if "s" in a]
    if tabs:
        spec["statusTable"] = tabs[0]
        if len(set(tabs)) > 1:
            spec["tables"] = sorted(set(tabs))

    # ---- results ----
    # A float constant is the pending scale, fmul/fadd applies it, the next
    # erg* names the result. Units come from `<NAME>_EINH` results.
    try:
        _xform = BA.resolve_transforms(data, addr, ops)
    except Exception:                                       # noqa: BLE001
        _xform = {}

    results, pending_scale, pending_off = [], None, None
    units, reg_str = {}, {}
    pending_index = staged_index = None
    pending_bytes, pending_shift = [], False
    pending_range = False
    pending_conv = None
    pending_int = pending_fdiv = None
    last_float_const = None
    freg_const = {}   # float register -> the constant a2flt put there
    fapplied = {}     # float register -> [scale, offset] applied to it
    reg_num = {}                 # register -> last integer constant moved in
    # registers holding the response (S0 is scratch and never counts)
    resp_reg = set()
    payload_regs = set()   # response regs that are already payload-relative
    seen_send = False
    for _, name, args in ops:
        strs = [a["s"] for a in args if "s" in a]
        # integer divisor for fdiv (`move L0, #$a` / fix2flt / fdiv)

        if name == "move" and len(args) == 2 and "v" in args[1] \
                and args[0].get("r", "").startswith("L"):
            pending_int = args[1]["v"]
        elif name in ("fix2flt", "a2flt") and pending_int is not None:
            pending_fdiv = pending_int
            pending_int = None
        elif name == "fdiv" and pending_fdiv \
                and freg_const.get((args[0] or {}).get("r")) is None:
            # dividing a known constant is arithmetic, not a scale
            pending_scale = 1.0 / pending_fdiv
            pending_off = 0.0
            pending_fdiv = None
        # track response aliases and payload slices
        if name == "move" and len(args) == 2 and "r" in args[0] and seen_send:
            dst_r, src_r = args[0]["r"], args[1].get("r")
            if args[1].get("m") in (1, 2, 3, 4):
                if src_r in resp_reg and dst_r != "S0":
                    resp_reg.add(dst_r)      # plain alias
                elif dst_r in resp_reg and src_r not in resp_reg:
                    resp_reg.discard(dst_r)  # overwritten with something else
            elif args[1].get("m") in (12, 13, 14, 15) and src_r in resp_reg \
                    and dst_r != "S0":
                # payload slice of the telegram
                resp_reg.add(dst_r)
                payload_regs.add(dst_r)
        if name == "move" and len(args) == 2 and "r" in args[0] \
                and args[0].get("m") in (1, 2, 3, 4):
            dst_reg = args[0]["r"]
            # a write clears overlapping register views
            for rr in (BA._overlaps(dst_reg) if dst_reg[0] in "BIL"
                       else {dst_reg}):
                if rr != dst_reg:
                    reg_num.pop(rr, None)
            if "v" in args[1]:
                reg_num[dst_reg] = args[1]["v"]
            elif "r" in args[1] and args[1]["r"] in reg_num:
                reg_num[dst_reg] = reg_num[args[1]["r"]]
            else:
                reg_num.pop(dst_reg, None)
        elif name in ("pop", "atsp", "clear", "adds", "addc", "subb",
                      "subc", "mult", "div", "mod", "asl", "lsl", "lsr",
                      "asr", "and", "or", "xor", "not", "slen", "a2fix",
                      "flt2fix") and args and "r" in args[0] \
                and args[0].get("m") in (1, 2, 3, 4):
            # these overwrite their first operand
            dst_reg = args[0]["r"]
            for rr in (BA._overlaps(dst_reg) if dst_reg[0] in "BIL"
                       else {dst_reg}):
                reg_num.pop(rr, None)
        if name in SEND_OPS:
            seen_send = True
            pending_bytes, pending_shift = [], False
            pending_range = False
            pending_conv = None
            pending_index = staged_index = None
            # reads count only against the receive register
            if args and "r" in args[0]:
                resp_reg = {args[0]["r"]}
        # literal strings held in registers
        if name in ("move", "clear") and len(args) >= 1 and "r" in args[0]:
            dst = args[0]["r"]
            if name == "move" and strs and len(args) == 2 and "s" in args[1]:
                reg_str[dst] = args[1]["s"]
            else:
                reg_str.pop(dst, None)
        # float constants and the scales applied to float registers
        if name == "move" and strs:
            v = _num(strs[-1])
            if v is not None:
                pending_scale = v          # candidate; confirmed by fmul below
                last_float_const = v
        elif name == "a2flt" and len(args) == 2 and "r" in args[0]:
            inline = _num(args[1]["s"]) if "s" in args[1] else None
            if inline is not None:
                freg_const[args[0]["r"]] = inline
            elif last_float_const is not None:
                freg_const[args[0]["r"]] = last_float_const
        elif name == "fmul" and len(args) == 2 \
                and freg_const.get(args[0].get("r")) is None:
            src, dst = args[1].get("r"), args[0].get("r")
            if src in freg_const:
                pending_scale = freg_const[src]
                pending_off = pending_off or 0.0
            elif pending_scale is not None:
                pending_off = pending_off or 0.0
            # remember the scale on the register
            if pending_scale is not None and dst:
                fapplied[dst] = [pending_scale, fapplied.get(dst, [None, None])[1]]
        elif name == "fadd" and len(args) == 2:
            src, dst = args[1].get("r"), args[0].get("r")
            if src in freg_const:
                pending_off = freg_const[src]
            elif pending_scale is not None:
                pending_off = pending_scale
            if pending_off is not None and dst in fapplied:
                fapplied[dst][1] = pending_off
        elif name == "fdiv" and len(args) == 2 \
                and args[1].get("r") in freg_const \
                and freg_const[args[1]["r"]] \
                and freg_const.get(args[0].get("r")) is None:
            # division: scale is the reciprocal
            src, dst = args[1]["r"], args[0].get("r")
            pending_scale = 1.0 / freg_const[src]
            pending_off = pending_off or 0.0
            if dst:
                fapplied[dst] = [pending_scale,
                                 fapplied.get(dst, [None, None])[1]]
        elif name == "move" and len(args) == 2 \
                and (args[0].get("r") or "").startswith("F"):
            # a float copy carries the constant and applied scale
            dst, src = args[0]["r"], args[1].get("r")
            if src in freg_const:
                freg_const[dst] = freg_const[src]
            else:
                freg_const.pop(dst, None)
            if src in fapplied:
                fapplied[dst] = list(fapplied[src])
            else:
                fapplied.pop(dst, None)
        elif name in ("fix2flt", "flt2fix", "a2fix") and args \
                and (args[0].get("r") or "").startswith("F"):
            # fix2flt of a known integer loads a constant
            csrc = args[1].get("r") if len(args) > 1 else None
            if name == "fix2flt" and csrc in reg_num:
                freg_const[args[0]["r"]] = float(reg_num[csrc])
            else:
                freg_const.pop(args[0]["r"], None)
            fapplied.pop(args[0]["r"], None)
        elif name in RANGE_READ_OPS and len(args) == 2 \
                and args[1].get("m") in (12, 13, 14, 15) and seen_send:
            # substring read of the response, e.g. `move S5, S1[L0]#L1`
            src = args[1]
            idx = src.get("i", reg_num.get(src.get("ir")))
            ln = src.get("len", reg_num.get(src.get("lenr")))
            if idx is not None and ln is not None and ln > 0:
                pending_bytes = list(range(idx, idx + ln))
                pending_shift = False
                pending_range = True
                pending_conv = {"y2bcd": "bcd", "y2hex": "hex"}.get(name)
        elif name == "move" and len(args) == 2 and "v" in args[1] \
                and args[0].get("r", "").startswith("L"):
            # possible byte index; counts only if `atsp` uses it
            pending_index = args[1]["v"]
        elif name == "atsp":
            staged_index = pending_index
            pending_index = None
        elif name == "move" and len(args) == 2 and args[1].get("m") == 9 \
                and seen_send and args[1].get("r") in resp_reg:
            # direct byte read, e.g. `move I0, S0[#$6]`
            pending_bytes.append(args[1]["i"])
        elif name == "move" and len(args) == 2 and args[1].get("m") == 10 \
                and staged_index is not None and seen_send:
            # reg[reg] read at the staged index
            pending_bytes.append(staged_index)
            staged_index = None
        elif name == "asl":
            pending_shift = True
        elif name == "etag" and strs:
            # etag: a result computed only on request; also ends the prior bytes
            pending_bytes, pending_shift = [], False
            pending_range = False
            pending_conv = None
            pending_index = staged_index = None
            nm = strs[0]
            if not INTERNAL.match(nm) and nm not in {r["name"]
                                                     for r in results}:
                results.append({"name": nm, "conditional": True})
        elif name in ERG_TYPE:
            if not strs:
                continue
            nm = strs[0]
            if INTERNAL.match(nm):
                continue
            # an erg* store replaces the etag placeholder
            for i, r in enumerate(results):
                if r["name"] == nm and r.get("conditional") and "type" not in r:
                    results.pop(i)
                    break
            if name == "ergs" and nm.endswith("_EINH"):
                val = strs[1] if len(strs) >= 2 else (
                    reg_str.get(args[1]["r"]) if len(args) > 1
                    and "r" in args[1] else None)
                if val:
                    units[nm[:-5]] = val   # STAT_X_EINH "V" -> unit of STAT_X
                # the unit is also a result; merge branches onto one entry
                prior = next((x for x in results if x["name"] == nm), None)
                if prior is not None:
                    if val and val != prior.get("const"):
                        prior.setdefault("altConst", [])
                        if val not in prior["altConst"]:
                            prior["altConst"].append(val)
                else:
                    results.append({"name": nm, "type": "string",
                                    **({"const": val} if val else {})})
                continue
            prev = next((x for x in results if x["name"] == nm), None)
            if prev is not None and name != "ergs":
                # stored from several branches: one result, other scales as alternatives
                if name == "ergr" and pending_scale is not None:
                    if prev.get("scale") is None:
                        # the scaling branch owns the scale
                        prev["scale"] = pending_scale
                        if pending_off:
                            prev["offset"] = pending_off
                    elif pending_scale != prev.get("scale"):
                        prev.setdefault("altScales", [])
                        if pending_scale not in prev["altScales"]:
                            prev["altScales"].append(pending_scale)
                prev["branches"] = prev.get("branches", 1) + 1
                pending_scale = pending_off = None
                continue
            if prev is not None and name == "ergs":
                # string written from several branches: an enumeration
                lit = strs[1] if len(strs) >= 2 else (
                    reg_str.get(args[1]["r"]) if len(args) > 1
                    and "r" in args[1] else None)
                if lit:
                    prev.setdefault("values", [])
                    if lit not in prev["values"]:
                        prev["values"].append(lit)
                pending_scale = pending_off = None
                continue
            r = {"name": nm, "type": ERG_TYPE[name]}
            # source register, for table-lookup attribution
            if len(args) > 1 and "r" in args[1]:
                r["_srcReg"] = args[1]["r"]
            r_mask = _xform.get(nm, {}).get("mask")
            r_add = _xform.get(nm, {}).get("addend")
            r_shift = _xform.get(nm, {}).get("shift")
            r_mult = _xform.get(nm, {}).get("mult")
            if pending_bytes:
                # payload-relative offsets, in read order
                r["bytes"] = list(pending_bytes)
                r["base"] = "payload"
                r["width"] = len(pending_bytes)
                if pending_range:
                    # substring: the bytes are the value
                    r["kind"] = "range"
                    if pending_conv:
                        r["convert"] = pending_conv
                elif len(pending_bytes) > 1 and pending_shift:
                    r["endian"] = "big"
            # integer stores take a scale only right after a float chain
            if name == "ergr" or (name in ("ergi", "ergw", "ergb", "ergl",
                                           "ergd")
                                  and pending_scale is not None
                                  and pending_off is not None):
                sc, off = pending_scale, pending_off
                if sc is None and name == "ergr" and len(args) > 1 \
                        and args[1].get("r") in fapplied:
                    sc, off = fapplied[args[1]["r"]]
                if sc is not None:
                    r["scale"] = sc
                    if off:
                        r["offset"] = off
            if name == "ergs":
                lit = strs[1] if len(strs) >= 2 else (
                    reg_str.get(args[1]["r"]) if len(args) > 1
                    and "r" in args[1] else None)
                if lit:
                    r["values"] = [lit]
            if r_shift:
                r["shift"] = r_shift
            if r_mask is not None:
                r["mask"] = r_mask
            if r_add:
                r["addend"] = r_add
            if r_mult:
                # integer multiply before the addend
                r["mult"] = r_mult
            results.append(r)
            pending_scale = pending_off = None
            pending_index = staged_index = None
    # attach units to their value results (STAT_UBATT_WERT <- STAT_UBATT_EINH)
    for r in results:
        stem = r["name"][:-5] if r["name"].endswith("_WERT") else r["name"]
        for k, u in units.items():
            if k == stem or k == r["name"]:
                r["unit"] = u
                break
    if results:
        spec["results"] = results
    else:
        gaps.append("no ECU results recovered")

    # ---- table-driven results ----
    # Results read from an SGBD table (tabset/tabseek/tabget).
    cur_table = seek_col = None
    tab_reads = {}          # register -> (table, keyCol, valueCol)
    result_lookup = {}      # result name -> that tuple, as of its store
    for _, name, args in ops:
        strs = [a["s"] for a in args if "s" in a]
        if name in ("tabset", "tabsetex") and strs:
            cur_table, seek_col = strs[0], None
        elif name in ("tabseek", "tabseeku") and strs:
            seek_col = strs[0]
        elif name == "tabget" and cur_table:
            dst = args[0].get("r") if args else None
            col = strs[-1] if strs else None
            if dst and col:
                tab_reads[dst] = (cur_table, seek_col, col)
        elif name == "move" and len(args) == 2 and "r" in args[0] \
                and "r" in args[1]:
            # a copied table value keeps its origin
            if args[1]["r"] in tab_reads:
                tab_reads[args[0]["r"]] = tab_reads[args[1]["r"]]
            else:
                tab_reads.pop(args[0]["r"], None)
        elif name in ERG_TYPE and strs:
            src = args[1].get("r") if len(args) > 1 else None
            if src in tab_reads:
                result_lookup.setdefault(strs[0], tab_reads[src])
    for r in results:
        if r.get("const") is not None:
            continue
        hit = result_lookup.get(r["name"])
        if not hit:
            continue
        # the table cell wins over collected bytes
        t, k, c = hit
        r["lookup"] = {"table": t, "valueColumn": c}
        if k:
            r["lookup"]["keyColumn"] = k
        r.pop("bytes", None)
        r.pop("width", None)
        r.pop("kind", None)
        r.pop("convert", None)
        r.pop("ascii", None)

    # ---- table-masked bit flags ----
    # Mask and expected value come from the table active at the MASK/VALUE tabget.
    bit_table = None
    _cur = None
    _seen = set()
    for _, n, args in ops:
        strs = [a["s"] for a in args if "s" in a]
        if n in ("tabset", "tabsetex") and strs:
            _cur = strs[0]
        elif n == "tabget" and strs:
            col = strs[-1].upper()
            if col in ("MASK", "VALUE"):
                _seen.add(col)
                if bit_table is None:
                    bit_table = _cur
    if _seen >= {"MASK", "VALUE"}:
        for r in results:
            if r.get("const") is not None or r.get("bytes") or r.get("lookup"):
                continue
            if r.get("type") in ("int", "byte", "word"):
                r["bitTest"] = {"table": bit_table,
                                "maskColumn": "MASK", "valueColumn": "VALUE"}

    # ---- constant string results ----
    # Non-empty literals only; `move S1, ""` is an initialisation.
    reg_lit = {}
    for _, name, args in ops:
        if name == "move" and len(args) == 2 and "r" in args[0]:
            if "s" in args[1]:
                reg_lit[args[0]["r"]] = args[1]["s"]
            else:
                reg_lit.pop(args[0]["r"], None)
        elif name in ERG_TYPE and args and "s" in args[0]:
            src = args[1].get("r") if len(args) > 1 else None
            lit = reg_lit.get(src)
            if lit:
                for r in results:
                    if r["name"] == args[0]["s"] and r.get("const") is None \
                            and not r.get("bytes") and not r.get("lookup") \
                            and not r.get("bitTest") and "values" not in r:
                        r["const"] = lit

    # ---- cross-check against the interpreter ----
    # Where the abstract interpreter disagrees, it wins.
    try:
        _flow, _consts = BA.resolve_result_bytes(data, addr, want_consts=True,
                                                 ops=ops)
    except Exception:                                       # noqa: BLE001
        _flow, _consts = {}, {}
    for r in results:
        if not r.get("bytes"):
            continue
        alt = _flow.get(r["name"])
        if alt and list(alt) != list(r["bytes"]):
            # a real substring keeps its range
            contiguous = (r.get("kind") == "range"
                          and len(alt) == 1 and r["bytes"][0] == alt[0])
            if contiguous:
                continue
            r["bytes"] = list(alt)
            r["width"] = len(alt)
            r["via"] = "dataflow"
            r.pop("kind", None)
            r.pop("convert", None)

    # ---- dataflow fallback ----
    # Interpreter bytes for results the direct lifter missed.
    missing = [r for r in results
               if r.get("const") is None and not r.get("bytes")]
    if missing:
        flow = _flow
        for r in missing:
            b = flow.get(r["name"])
            if b:
                r["bytes"] = b
                r["base"] = "payload"
                r["width"] = len(b)
                r["via"] = "dataflow"

    # ---- enumeration selectors ----
    # Map each compared constant of a comparison ladder to its string, plus
    # the default. `jz` jumps to the case; with `jnz` the case falls through.
    case_key, default_blocks = {}, set()
    prev_cmp, in_ladder = None, False
    _lm = BA.Machine()
    next_addr = {ops[i][0]: ops[i + 1][0] for i in range(len(ops) - 1)}
    for st, name, a in ops:
        if name == "comp" and len(a) == 2:
            vals = [_lm.get(a[0]), _lm.get(a[1])]
            const = next((v for v in reversed(vals)
                          if isinstance(v, int)), None)
            prev_cmp, in_ladder = const, True
        elif name == "jz" and prev_cmp is not None and a and "v" in a[0]:
            case_key[a[0]["v"]] = prev_cmp
            prev_cmp = None
        elif name == "jnz" and prev_cmp is not None and st in next_addr:
            case_key[next_addr[st]] = prev_cmp
            prev_cmp = None
        elif name == "jump" and in_ladder and a and "v" in a[0]:
            default_blocks.add(a[0]["v"])
            in_ladder = False
        elif name not in ("nop",):
            prev_cmp = None
            if name not in ("jz", "jnz"):
                in_ladder = False
        _lm.step(name, a)
    if case_key:
        enum_map, enum_default = {}, {}
        cur, lit_reg = None, {}
        for st, name, a in ops:
            if st in case_key:
                cur = ("case", case_key[st])
            elif st in default_blocks:
                cur = ("default",)
            if name == "move" and len(a) == 2 and "r" in a[0] and "s" in a[1]:
                lit_reg[a[0]["r"]] = a[1]["s"]
            elif name == "ergs" and a and "s" in a[0] and cur is not None:
                nm = a[0]["s"]
                lit = a[1].get("s") if len(a) > 1 and "s" in a[1] \
                    else lit_reg.get(a[1].get("r")) if len(a) > 1 else None
                if lit is not None:
                    if cur[0] == "case":
                        enum_map.setdefault(nm, {})[str(cur[1])] = lit
                    else:
                        enum_default[nm] = lit
                cur = None
        for r in results:
            m = enum_map.get(r["name"])
            if m and r.get("bytes") and len(m) + (1 if r["name"] in
                                                 enum_default else 0) >= 2:
                r["enumMap"] = m
                if r["name"] in enum_default:
                    r["enumDefault"] = enum_default[r["name"]]

    # ---- drop unattributable offsets ----
    # A repeated offset is leftover from another read; drop it unless the
    # interpreter has an answer.
    for r in results:
        b = r.get("bytes")
        if b and len(set(b)) != len(b) and r["name"] not in _flow:
            del r["bytes"]
            r.pop("width", None)
            r.pop("endian", None)
            gaps.append(f"{r['name']}: accumulated offsets dropped "
                        f"(reads could not be attributed)")

    # read loop: one body per record (STAT_MESSWERT0..F)
    loop = None
    try:
        loop = BA.detect_loop(data, addr, ops)
    except Exception:                                       # noqa: BLE001
        loop = None
    if loop:
        spec["repeat"] = loop
        # iteration i sits at base + i*stride
        idx_re = re.compile(r"^(.*?)([0-9A-F])(_WERT|_TEXT|_EINH|_STRING)$")
        indexed = []
        for r in results:
            m = idx_re.match(r["name"])
            if m and r.get("bytes"):
                indexed.append((int(m.group(2), 16), m.group(1), m.group(3), r))
        if len({stem for _, stem, _, _ in indexed}) == 1 and len(indexed) > 1:
            zero = [r for i, _, _, r in indexed if i == 0]
            if zero and zero[0].get("bytes"):
                width = len(zero[0]["bytes"])
                base = min(zero[0]["bytes"])
                for i, _, suffix, r in indexed:
                    if suffix != "_WERT":
                        continue      # text/unit come from the table, not bytes
                    r["bytes"] = [base + i * width + k for k in range(width)]
                    r["iteration"] = i
                spec["repeat"]["stride"] = width
                spec["repeat"]["base"] = base
                # _WERT's scale is in its _TEXT/_EINH siblings' table
                sib = next((x.get("lookup") for x in results
                            if x.get("lookup")
                            and x["name"].endswith(("_TEXT", "_EINH"))), None)
                if sib:
                    for _, _, suffix, r in indexed:
                        if suffix == "_WERT":
                            r["lookup"] = {"table": sib["table"],
                                           "keyColumn": sib.get("keyColumn"),
                                           "scaleColumn": "MUL_WORD",
                                           "offsetColumn": "ADD"}

    if arch == "computed":
        gaps.append("archetype needs hand-written handler")
    if arch == "looped_read" and "repeat" not in spec:
        gaps.append("loop bounds not lifted")
    if feats["par"]:
        spec["takesArguments"] = feats["par"]

    # Flag an ungated store in a gated job: EDIABAS never returns it.
    gated = {r["name"] for r in results if r.get("conditional")}
    if gated:
        for r in results:
            if r["name"] not in gated and "type" in r \
                    and not r["name"].endswith("_EINH"):
                near = [g for g in gated
                        if sorted(g.split("_")) == sorted(r["name"].split("_"))]
                if near:
                    r["deadStore"] = near[0]
                    gaps.append(f"{r['name']} is stored but gated as {near[0]}"
                                " (SGBD bug: never returned)")

    # Results parsed from ASCII digits (a2fix/a2flt of wire data) are flagged
    # ascii, across every overlapping register view.
    a2fix_dst = set()
    for _, n, args in ops:
        if n in ("a2fix", "a2flt") and args and "r" in args[0] \
                and not (len(args) > 1 and "s" in args[1]):
            a2fix_dst |= BA._overlaps(args[0]["r"])
    if a2fix_dst:
        for _, n, args in ops:
            if n in ERG_TYPE and args and "s" in args[0] and len(args) > 1 \
                    and args[1].get("r") in a2fix_dst:
                for r in results:
                    if r["name"] == args[0]["s"] and r.get("bytes"):
                        r["ascii"] = True

    for r in results:
        r.pop("_srcReg", None)

    if gaps:
        spec["gaps"] = gaps
    return spec


def job_addr(data: bytes, jobs, want: str) -> Optional[int]:
    """The code address of job `want` (case-insensitive), or None."""
    return next((a for n, a in jobs if n.upper() == want.upper()), None)


def load(sgbd: str):
    """Read an SGBD (.prg or .grp) and its job table.

    Returns:
        ``(data, jobs)`` from `sgbd_survey.read_jobs`.

    Raises:
        SystemExit: When no such SGBD exists.
    """
    path = S.sgbd_path(sgbd)
    if not path:
        raise SystemExit(f"no such SGBD: {sgbd}")
    return S.read_jobs(path)


def main():
    """CLI entry: print one job's spec, or summarise every job.

    Returns:
        Exit code 0.
    """
    ns = parse_args(__doc__,
                    positional=("args", "*", "SGBD [JOB]"),
                    flags={"--all": "extract every job and summarise the gaps",
                           "--write": "write data/job-specs/<sgbd>.json (implies --all)"})
    args = ns.args
    if not args:
        print(__doc__)
        return 0
    sgbd = args[0].lower()
    data, jobs = load(sgbd)

    if ns.all or ns.write:
        specs = []
        for n, a in jobs:
            if n.startswith("_"):
                continue
            specs.append(extract(data, a, sgbd, n))
        clean = [s for s in specs if "gaps" not in s]
        print(f"{len(specs)} jobs, {len(clean)} extracted with no gaps")
        by_gap = {}
        for s in specs:
            for g in s.get("gaps", []):
                by_gap[g] = by_gap.get(g, 0) + 1
        for g, c in sorted(by_gap.items(), key=lambda kv: -kv[1]):
            print(f"  {c:4}  {g}")
        if ns.write:
            os.makedirs(OUT_DIR, exist_ok=True)
            out = os.path.join(OUT_DIR, sgbd + ".json")
            with open(out, "w", encoding="utf-8") as f:
                json.dump({"sgbd": sgbd, "spec": SPEC_VERSION, "jobs": specs},
                          f, ensure_ascii=False, indent=1)
            print(f"-> {os.path.relpath(out)}")
        return 0

    want = args[1]
    addr = job_addr(data, jobs, want)
    if addr is None:
        raise SystemExit(f"{sgbd} has no job {want}")
    print(json.dumps(extract(data, addr, sgbd, want.upper()),
                     ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
