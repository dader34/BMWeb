#!/usr/bin/env python3
"""Abstract interpreter for BEST2 dataflow: which response bytes feed a result?

Follows values the direct lifter (sgbd_spec.py) cannot, where a result is
computed through the operand stack, registers and S0 scratch slots. Values
are abstract: an int, a Byte(offset) or Slot symbol, a Sum of those, or
UNKNOWN. Also detects per-record read loops and their stride.

    python3 tools/sgbd/best2_abstract.py ms450ds0 STATUS_MESSWERTBLOCK_0
"""
import sys

import _engine                            # noqa: E402,F401  sys.path setup
from _cli import parse_args                                   # noqa: E402
import sgbd_survey as S                                       # noqa: E402


class Unknown:
    """A value the interpreter cannot pin down. Poisons anything it touches."""
    _inst = None

    def __new__(cls):
        """One shared instance, so `is UNKNOWN` works everywhere."""
        if cls._inst is None:
            cls._inst = super().__new__(cls)
        return cls._inst

    def __repr__(self):
        """Render as `?`."""
        return "?"


UNKNOWN = Unknown()

# Conditional jumps (`jump` is always taken).
_COND_JUMPS = {"ja", "jae", "jbe", "jc", "jg", "jge", "jl", "jle", "jmi",
               "jnt", "jnv", "jnz", "jpl", "jt", "jv", "jz"}


class Byte:
    """One response byte, by offset, with an applied multiplier `scale`."""

    __slots__ = ("offset", "scale")

    def __init__(self, offset, scale=1):
        """Response byte at `offset`, multiplied by `scale`."""
        self.offset = offset
        self.scale = scale

    def __repr__(self):
        """Render as `resp[n]` with a `*scale` suffix when scaled."""
        return f"resp[{self.offset}]" + (f"*{self.scale}" if self.scale != 1
                                         else "")

    def __eq__(self, o):
        """Equal when offset and scale match."""
        return (isinstance(o, Byte) and o.offset == self.offset
                and o.scale == self.scale)

    def __hash__(self):
        """Hash by (offset, scale)."""
        return hash((self.offset, self.scale))


class Slot:
    """The unresolved content of an S0 scratch slot, as a symbol."""

    __slots__ = ("idx",)

    def __init__(self, idx):
        """The S0 scratch slot at index `idx`."""
        self.idx = idx

    def __repr__(self):
        """Render as `S0[n]`."""
        return f"S0[{self.idx}]"

    def __eq__(self, o):
        """Equal when the slot index matches."""
        return isinstance(o, Slot) and o.idx == self.idx

    def __hash__(self):
        """Hash by slot index."""
        return hash(("slot", self.idx))


class Sum:
    """A sum of symbolic terms (Byte, Slot) plus an integer constant."""

    __slots__ = ("terms", "const")

    def __init__(self, terms, const=0):
        """A sum of abstract terms plus an integer constant."""
        self.terms = list(terms)
        self.const = const

    def __repr__(self):
        """Render as `a + b + const`, or `0` when empty."""
        parts = [repr(t) for t in self.terms]
        if self.const:
            parts.append(str(self.const))
        return " + ".join(parts) or "0"

    def bytes_used(self):
        """Response-byte offsets, or [] unless every term is a response byte."""
        if not all(isinstance(t, Byte) for t in self.terms):
            return []
        return sorted({t.offset for t in self.terms})


def _add(a, b):
    """Abstract addition, keeping Byte symbols intact."""
    if a is UNKNOWN or b is UNKNOWN:
        return UNKNOWN
    if isinstance(a, int) and isinstance(b, int):
        return a + b
    ta, ca = ([], a) if isinstance(a, int) else (
        (a.terms, a.const) if isinstance(a, Sum) else ([a], 0))
    tb, cb = ([], b) if isinstance(b, int) else (
        (b.terms, b.const) if isinstance(b, Sum) else ([b], 0))
    return Sum(ta + tb, ca + cb)


def _mul(a, b):
    """Abstract multiply: scales a response byte, folds two ints, else UNKNOWN."""
    if a is UNKNOWN or b is UNKNOWN:
        return UNKNOWN
    if isinstance(a, int) and isinstance(b, int):
        return a * b
    if isinstance(a, Byte) and isinstance(b, int):
        return Byte(a.offset, a.scale * b)
    if isinstance(b, Byte) and isinstance(a, int):
        return Byte(b.offset, b.scale * a)
    return UNKNOWN


def _shl(a, b):
    """Abstract shift-left as a multiply by 2**b (b < 32), else UNKNOWN."""
    return _mul(a, 1 << b) if isinstance(b, int) and b < 32 else UNKNOWN


# B/I/L registers are overlapping views of one byte array.
def _overlaps(reg):
    """Registers whose storage a write to `reg` also changes."""
    kind, idx = reg[0], int(reg[1:], 16)
    if kind == "B":
        base = idx
    elif kind == "I":
        base = idx * 2
    elif kind == "L":
        base = idx * 4
    else:
        return {reg}
    width = {"B": 1, "I": 2, "L": 4}[kind]
    hit = set()
    for k, w in (("B", 1), ("I", 2), ("L", 4)):
        for i in range(16):
            lo = i * w
            if lo < base + width and base < lo + w:
                hit.add(f"{k}{i:X}")
    return hit


def _narrower(reg):
    """Views strictly narrower than `reg` that start at the same byte."""
    kind, idx = reg[0], int(reg[1:], 16)
    base = {"B": idx, "I": idx * 2, "L": idx * 4}.get(kind)
    if base is None:
        return set()
    out = set()
    for k, w in (("B", 1), ("I", 2)):
        if w < {"B": 1, "I": 2, "L": 4}[kind] and base % w == 0:
            out.add(f"{k}{base // w:X}")
    return out


class Machine:
    """Abstract machine state for one linear pass over a job's bytecode."""

    def __init__(self):
        """Empty machine: no stack, registers or scratch, nothing sent yet."""
        self.stack = []
        self.regs = {}
        self.slots = {}          # S0[n] scratch
        self.resp_regs = set()   # registers holding the response telegram
        self.seen_send = False

    def setreg(self, reg, val):
        """Write a register and update the views sharing its storage."""
        if reg and reg[0] in "BIL":
            for other in _overlaps(reg):
                if other == reg:
                    continue
                if self.regs.get(other) in (0, None) or other in _narrower(reg):
                    self.regs[other] = val
                else:
                    self.regs.pop(other, None)
        self.regs[reg] = val

    def get(self, arg):
        """The abstract value an operand denotes."""
        if arg is None:
            return UNKNOWN
        if "v" in arg:
            return arg["v"]
        if "s" in arg:
            return UNKNOWN
        r = arg.get("r")
        if arg.get("m") == 9 and r == "S0":
            # an absent slot reads as its symbol
            i = arg.get("i")
            v = self.slots.get(i, Slot(i))
            return Slot(i) if v is UNKNOWN else v
        if arg.get("m") == 9 and r in self.resp_regs:
            # a direct response-byte read
            return Byte(arg.get("i"))
        if arg.get("m") == 10 and r in self.resp_regs:
            idx = self.regs.get(arg.get("ir"), UNKNOWN)
            return Byte(idx) if isinstance(idx, int) else UNKNOWN
        if arg.get("m") in (12, 13, 14, 15) and r in self.resp_regs:
            # ranged read `S1[L0]#L1`: a substring of the response
            idx = arg.get("i")
            if idx is None:
                idx = self.regs.get(arg.get("ir"), UNKNOWN)
            ln = arg.get("len")
            if ln is None and arg.get("lenr"):
                ln = self.regs.get(arg["lenr"], UNKNOWN)
            if isinstance(idx, int) and isinstance(ln, int) and 0 < ln <= 64:
                return Sum([Byte(idx + k) for k in range(ln)])
            return UNKNOWN
        return self.regs.get(r, UNKNOWN)

    def step(self, name, args):
        """Execute one opcode abstractly, updating stack, registers and slots."""
        a0 = args[0] if args else None
        a1 = args[1] if len(args) > 1 else None

        if name in ("xsend", "xsendf", "xsendr", "xsendex", "xrequf", "xraw"):
            # clear request scratch on the first send only
            if not self.seen_send:
                self.slots.clear()
            self.seen_send = True
            if a0 and "r" in a0:
                self.resp_regs = {a0["r"]}
            # a send does not touch the operand stack
            return

        if name == "push":
            # pushes are 4 bytes; others push UNKNOWN to keep the count
            four = a0 is not None and (a0.get("m") == 7
                                       or (a0.get("r") or " ")[0] == "L")
            self.stack.append(self.get(a0) if four else UNKNOWN)
        elif name == "pop":
            v = self.stack.pop() if self.stack else UNKNOWN
            if a0 and "r" in a0 and a0.get("m") in (1, 2, 3, 4):
                self.setreg(a0["r"], v)
        elif name == "atsp":
            # `atsp reg, #pos` reads pos bytes down from the top
            pos = a1["v"] if a1 and "v" in a1 else 4
            depth = pos // 4
            v = self.stack[-depth] if 1 <= depth <= len(self.stack) \
                else UNKNOWN
            if a0 and "r" in a0:
                self.setreg(a0["r"], v)
        elif name == "clear":
            if a0 and "r" in a0:
                if a0.get("m") == 9 and a0["r"] == "S0":
                    self.slots[a0.get("i")] = 0
                else:
                    self.setreg(a0["r"], 0)
                    self.resp_regs.discard(a0["r"])
        elif name == "move" and a0 is not None and a1 is not None:
            val = self.get(a1)
            # not modelled: a string buffer filled in a loop
            if a0.get("m") == 9 and a0.get("r") == "S0":
                self.slots[a0.get("i")] = val
            elif "r" in a0:
                self.setreg(a0["r"], val)
                # follow copies of the response telegram
                if a1.get("r") in self.resp_regs and a0["r"] != "S0":
                    self.resp_regs.add(a0["r"])
                elif a0["r"] in self.resp_regs and a1.get("r") not in self.resp_regs:
                    self.resp_regs.discard(a0["r"])
        elif name in ("adds", "addc") and a0 is not None:
            self.setreg(a0.get("r"), _add(self.get(a0), self.get(a1)))
        elif name in ("subb", "subc") and a0 is not None:
            x, y = self.get(a0), self.get(a1)
            self.setreg(a0.get("r"), x - y if isinstance(x, int)
                        and isinstance(y, int) else UNKNOWN)
        elif name == "mult" and a0 is not None:
            self.setreg(a0.get("r"), _mul(self.get(a0), self.get(a1)))
        elif name in ("and", "or", "xor") and a0 is not None and "r" in a0:
            # bitwise ops keep the source bytes
            x = self.get(a0)
            self.setreg(a0["r"], x if isinstance(x, (Byte, Sum)) else UNKNOWN)
        elif name in ("div", "divs") and a0 is not None:
            # a quotient keeps the dividend's bytes
            x, y = self.get(a0), self.get(a1)
            if isinstance(x, int) and isinstance(y, int) and y:
                self.setreg(a0.get("r"), x // y)
            elif isinstance(x, Byte) and isinstance(y, int) and y:
                self.setreg(a0.get("r"), Byte(x.offset, x.scale / y))
            else:
                self.setreg(a0.get("r"), UNKNOWN)
        elif name in ("asl", "lsl") and a0 is not None:
            self.setreg(a0.get("r"), _shl(self.get(a0), self.get(a1)))
        elif name == "not" and a0 is not None and "r" in a0:
            # complement keeps the source bytes
            x = self.get(a0)
            self.setreg(a0["r"], x if isinstance(x, (Byte, Sum)) else (
                ~x if isinstance(x, int) else UNKNOWN))
        elif name in ("lsr", "asr") and a0 is not None:
            # a right shift keeps the source bytes
            x, y = self.get(a0), self.get(a1)
            if isinstance(x, int) and isinstance(y, int):
                self.setreg(a0.get("r"), x >> y)
            elif isinstance(x, (Byte, Sum)):
                self.setreg(a0.get("r"), x)
            else:
                self.setreg(a0.get("r"), UNKNOWN)
        elif name in ("fix2flt", "flt2fix", "a2fix", "fix2dez", "ufix2dez"):
            # numeric conversions preserve which bytes the value came from
            if a0 is not None and a1 is not None and "r" in a0:
                self.setreg(a0["r"], self.get(a1))
        elif name in ("fmul", "fadd", "fsub", "fdiv"):
            # float scaling changes the number, not the bytes it came from
            if a0 is not None and "r" in a0:
                x, y = self.get(a0), self.get(a1) if a1 else UNKNOWN
                keep = x if isinstance(x, (Byte, Sum)) else (
                    y if isinstance(y, (Byte, Sum)) else UNKNOWN)
                self.setreg(a0["r"], keep)
        elif name.startswith("erg") or name in ("etag",):
            pass
        elif a0 is not None and "r" in a0 and a0.get("m") in (1, 2, 3, 4):
            # any other opcode writing a register makes it unknown
            self.setreg(a0["r"], UNKNOWN)


def _linear_scan(data, addr, ops=None):
    """Yield a job's instructions in layout order, taking short forward branches.

    `ops` may carry a pre-decoded list(S.walk(data, addr)).
    """
    skip_until = None
    for start, name, args in (ops if ops is not None
                              else S.walk(data, addr)):
        # resume at the branch target: the join point belongs to both paths
        if skip_until is not None and start >= skip_until:
            skip_until = None
        if name in _COND_JUMPS and args and "v" in args[0]:
            target = args[0]["v"]
            if start < target <= start + 32:
                skip_until = max(skip_until or 0, target)
            continue
        if skip_until is not None and start < skip_until:
            continue
        yield start, name, args


def resolve_result_bytes(data, addr, want_consts=False, ops=None):
    """{result_name: [byte offsets]} for results the direct lifter misses."""
    m = Machine()
    out = {}
    consts = {}
    for start, name, args in _linear_scan(data, addr, ops):
        if name.startswith("erg") and args and "s" in args[0]:
            nm = args[0]["s"]
            src = args[1] if len(args) > 1 else None
            val = m.get(src) if src else UNKNOWN
            # the last resolvable store wins
            if isinstance(val, Byte):
                out[nm] = [val.offset]
            elif isinstance(val, Sum):
                b = val.bytes_used()
                if b:
                    out[nm] = b
            elif isinstance(val, int) and name != "ergs":
                # a constant result; never for string results
                consts[nm] = val
        m.step(name, args)
    return (out, consts) if want_consts else out


def resolve_transforms(data, addr, ops=None):
    """{result: {mask, addend}} applied before the store; `ops` as in _linear_scan."""
    m = Machine()
    out = {}
    mask = add = shift = None
    for start, name, args in _linear_scan(data, addr, ops):
        if name in ("lsr", "asr") and len(args) == 2 and m.seen_send:
            operand = m.get(args[1])
            target = m.get(args[0])
            # only a right shift of response data is a bit field
            if isinstance(operand, int) and isinstance(target, (Byte, Sum)):
                shift = operand
        elif name in ("and", "adds", "addc") and len(args) == 2 \
                and m.seen_send:
            operand = m.get(args[1])
            target = m.get(args[0])
            # only values derived from the response
            derived = isinstance(target, Byte) or (
                isinstance(target, Sum)
                and any(isinstance(t, Byte) for t in target.terms))
            if isinstance(operand, int) and derived:
                if name == "and":
                    # only a narrower-than-full mask selects a field
                    if operand not in (0xFF, 0xFFFF, 0xFFFFFFFF):
                        mask = operand
                elif operand:
                    add = operand
        elif name.startswith("erg") and args and "s" in args[0]:
            nm = args[0]["s"]
            # a multiplier on a single byte; a Sum is word assembly
            mult = None
            src = args[1] if len(args) > 1 else None
            val = m.get(src) if src else UNKNOWN
            if isinstance(val, Byte) and val.scale not in (0, 1):
                mult = val.scale
            elif isinstance(val, Sum) and val.const \
                    and len(val.terms) == 1 \
                    and isinstance(val.terms[0], Byte) \
                    and val.terms[0].scale not in (0, 1):
                # one scaled byte plus a constant
                mult = val.terms[0].scale
            if mask is not None or add is not None or shift is not None \
                    or mult is not None:
                entry = {}
                if shift is not None:
                    entry["shift"] = shift
                if mask is not None:
                    entry["mask"] = mask
                if add is not None:
                    entry["addend"] = add
                if mult is not None:
                    entry["mult"] = mult
                out.setdefault(nm, entry)
            mask = add = shift = None
        m.step(name, args)
    return out


def detect_loop(data, addr, ops=None):
    """Describe a per-record read loop (cursor, stride, counter), or None.

    `ops` as in _linear_scan.
    """
    # a loop needs a backward branch; refilling the same slot is not enough
    if ops is None:
        ops = list(S.walk(data, addr))
    has_back_branch = any(
        n in S.JUMPS and a and "v" in a[0] and addr <= a[0]["v"] < st
        for st, n, a in ops)
    if not has_back_branch:
        return None

    # the cursor: a slot rewritten as itself plus a stride
    m = Machine()
    cursor = counter = stride_slot = stride_const = None
    for start, name, args in _linear_scan(data, addr, ops):
        if name == "move" and len(args) == 2 and args[0].get("m") == 9 \
                and args[0].get("r") == "S0":
            dst = args[0].get("i")
            old = m.slots.get(dst)
            val = m.get(args[1])
            if isinstance(val, Sum) and isinstance(old, int) \
                    and val.const == old:
                # stride held in a slot
                for t in val.terms:
                    if isinstance(t, Slot) and t.idx != dst:
                        cursor, stride_slot = dst, t.idx
                        break
            elif isinstance(val, int) and isinstance(old, int) \
                    and val == old + 1:
                counter = dst
            elif isinstance(val, int) and isinstance(old, int) \
                    and val > old + 1 and cursor is None:
                # constant stride, only when no slot stride was found
                cursor, stride_const = dst, val - old
        m.step(name, args)
    if cursor is None:
        return None
    out = {"cursorSlot": cursor, "strideSlot": stride_slot,
           "counterSlot": counter}
    if stride_slot is None and stride_const is not None:
        # the record width is hardcoded, so the spec states it
        out["stride"] = stride_const
    return out


def main():
    """CLI entry: list one job's result bytes; returns 0."""
    ns = parse_args(__doc__, positional=("args", "*", "SGBD JOB"))
    args = ns.args
    if len(args) < 2:
        print(__doc__)
        return 0
    import sgbd_spec as SP
    sgbd, job = args[0].lower(), args[1].upper()
    data, jobs = SP.load(sgbd)
    addr = SP.job_addr(data, jobs, job)
    if addr is None:
        raise SystemExit(f"{sgbd} has no job {job}")
    res = resolve_result_bytes(data, addr)
    print(f"{sgbd}:{job} -- {len(res)} results resolved by dataflow")
    for k, v in list(res.items())[:24]:
        print(f"  {k:34} bytes={v}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
