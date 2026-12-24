#!/usr/bin/env python3
"""Execute an .IPO instead of pattern-matching it.

WHY THIS EXISTS. ipo_ir.py reconstructs what a script WOULD do by reading its
token stream and applying inference rules -- which string is the job name,
which literal is a variant, which caption is chrome. Every rule is a claim we
derived rather than observed, and each wrong claim needs another rule to
correct it. That layer grew to twenty-odd regexes and still shipped 190 ECU
entries pointing at the wrong SGBD, 1,409 job-status constants recorded as
vehicle variants, and 535 menu keys hidden because their caption did not match
a word list.

The program already knows all of it. `setmenutitle("Activate")` IS the title;
ITEM 1 IS an item; the arm of the dispatch that runs IS the one for this car's
VARIANTE. Running the script and recording what it emits replaces inference
with observation.

WHAT IT IS NOT. A single run tells you one path. INPA branches on VARIANTE, so
building a complete IR means exploring every arm -- bind VARIANTE to each
candidate, run, record. That is what explore() does, and it is why the output
still carries per-variant guards: not because a regex guessed them, but
because we executed with that variant bound and this is what happened.

SAFETY. Jobs do not reach a car from here. run() calls the host's job hook,
and the offline host answers from recorded/synthetic data. Driving hardware
stays behind bestvm's write gate in the app, unchanged.
"""

import os
import re
import sys

sys.path[:0] = [os.path.join(os.path.dirname(os.path.abspath(__file__)), d)
                for d in (".",)]
import ipo_disasm as D                                          # noqa: E402


class _Slot:
    """An unset slot that remembers its number; reads as empty text."""

    __slots__ = ("sc", "n")

    def __init__(self, sc, n):
        self.sc = 2 if sc == 2 else 0
        self.n = n

    def __repr__(self):
        return f"<slot {self.sc}:{self.n}>"

    def __str__(self):
        return ""


class _Bound(str):
    """Text that remembers its source slot and the result key read into it."""

    def __new__(cls, slot, text, key=None):
        o = super().__new__(cls, text)
        o.slot = slot
        o.key = key
        o.amap = None            # the string array a lookup came through
        # keys of other reads concatenated into this value
        o.extra = ()
        return o


class Halt(Exception):
    """The script asked to stop (exit, or a step budget ran out)."""


# scope 0 is globals; 2 and 3 are the proc's own frame slots
GLOBAL, LOCAL, LOCAL3 = 0, 2, 3

# most reference hops _ref_target follows
REF_MAX_HOPS = 8

# names for builtins the disassembler leaves numbered
BUILTIN_CANON = {
    "builtin_07": "callstatemachine",
    "builtin_08": "returnstatemachine",
    "builtin_0b": "setjobstatus",
    "builtin_1b": "delay",
    "builtin_4f": "ftextclear",
    "builtin_50": "clearrect",
    "builtin_92": "SPSInit",
    "builtin_94": "SPSLeseVonSPS",
    "builtin_95": "SPSSendeAnSPS",
    "builtin_97": "ApiJobFsLesenFAB",
    "builtin_98": "ApiResultFsLesenFAB",
    "builtin_99": "ELDIOpenStartDialog",
    "builtin_a1": "setitemrepeat",
}

# where each builtin takes a reference to write its answer through
BUILTIN_OUT_ARGS = {
    "INPAapiResultText": (0,),
    "INPAapiResultInt": (0,),
    "INPAapiResultAnalog": (0,),
    "INPAapiResultDigital": (0,),
    "INPAapiResultSets": (0,),
    "INP1apiResultText": (0, 1),
    "INP1apiResultInt": (0, 1),
    "INP1apiResultSets": (0, 1),
    "INP1apiResultBinary": (0,),
    "builtin_74": (0, 1),
    "INP1apiErrorCode": (0,),
    "INP1apiErrorText": (0,),
    "GetBinaryDataString": (0, 1),
    "StrArrayCreate": (0, 1),
    "StrArrayRead": (2,),
    "builtin_90": (1,),
    "strlen": (0,),
    "midstr": (0,),
    "inttostring": (1,),
    "realtostring": (2,),
    "formatnum": (1,),
    "stringtoreal": (1,),
    "builtin_21": (1,),
    "builtin_22": (1, 2, 3, 4),
    "builtin_23": (0,),
    "builtin_26": (1,),
    "bytetoint": (1,),
    "inttolong": (1,),
    "longtoreal": (1,),
    "getdate": (0,),
    "gettime": (0,),
    "getinputstate": (0,),
    "fileread": (0, 1),
    "printfile": (0,),
    "builtin_15": (2,),
    "builtin_16": (2,),
    "builtin_0a": (1,),
}


def _is_ref(x):
    """Is x a procref: ("ref", kind, id, frame)?"""
    return isinstance(x, tuple) and len(x) == 4 and x[0] == "ref"


def builtin_name(t):
    """The builtin name a `call` token dispatches on."""
    raw = t.get("name") or ("builtin_%02x" % t["n"])
    return BUILTIN_CANON.get(raw, raw)


def init_locals(toks):
    """The locals a proc declares with a start value, as (position counted
    from the first local, value): each is a constant left on the stack at
    proc entry, in declaration order with the unset ones."""
    i = 1 if toks and toks[0]["op"] == "block" else 0
    lead = []
    while i < len(toks) and toks[i]["op"] in ("decl", "const"):
        lead.append(toks[i])
        i += 1
    # the first statement takes the constants it needs off the end
    depth = taken = 0
    while i < len(toks):
        t = toks[i]
        op = t["op"]
        if op == "binop":
            pops = 1 if t.get("name") in ("neg", "not") else 2
        elif op in ("store", "jz"):
            pops = 1
        elif op in ("const", "var", "procref"):
            pops = 0
        else:
            break
        if depth < pops:
            taken += pops - depth
            depth = 0
        else:
            depth -= pops
        if op != "binop" and pops:
            break
        depth += 1
        i += 1
    kept = len(lead) - min(taken, len(lead))
    return [(k, lead[k].get("v")) for k in range(kept)
            if lead[k]["op"] == "const"]


def call_arg_tokens(toks, i):
    """The token index of each whole argument of the call at `i` (-1 for an
    expression), or None when the arguments cannot be told apart."""
    j = i - 1
    while j >= 0 and toks[j]["op"] != "frame":
        j -= 1
    if j < 0:
        return None
    args = []
    for k in range(j + 1, i):
        op = toks[k]["op"]
        if op in ("var", "const", "procref"):
            args.append(k)
        elif op == "binop":
            if toks[k].get("name") not in ("neg", "not") and args:
                args.pop()
            if args:
                args.pop()
            args.append(-1)
        else:
            return None
    return args


def _base(key):
    """A result key without its _WERT/_EINH/_TEXT/_EINHEIT suffix."""
    u = key.upper()
    for suf in ("_WERT", "_EINH", "_TEXT", "_EINHEIT"):
        if u.endswith(suf):
            return key[: -len(suf)]
    return key


class Emissions:
    """What one execution produced."""

    def __init__(self):
        self.title = None
        self.items = []          # {nr, label, ...} in emission order
        self.lines = []          # screen text, in emission order
        self.jobs = []           # {job, arg, sgbd} as the script ran them
        self.menu = None         # setmenu target
        self.screen = None       # setscreen target
        self.messages = []       # dialogs the script raised
        self.calls = []          # every builtin called
        self.states = []         # named states the run parked at
        self.reads = []          # every result key read, in read order
        self.predicate_reads = set()   # keys compared in a branch condition

    def as_dict(self):
        return {"title": self.title, "items": self.items, "lines": self.lines,
                "jobs": self.jobs, "menu": self.menu, "screen": self.screen,
                "messages": self.messages, "reads": self.reads}


class VM:
    """Stack machine that executes the procs of one .IPO."""

    def __init__(self, ecu, host=None, budget=200000, coding=False):
        self.ecu = ecu
        self.host = host or Host()
        self.budget = budget
        # Coding dispatchers have their own pool and name calls from ipo_cdh.
        data, ps, pool, decls = D.load(ecu)
        names = None
        if coding or ps is None:
            import ipo_cdh
            import ipo_coding_dispatch as CD
            apool = CD.a_pool(data)
            if apool is not None:
                pool = apool
                names = {op: row[0] for op, row in ipo_cdh.CDH_SLOTS.items()}
                ps = D.code_end(data, ps)          # proc bodies end at the pool
        if ps is None:
            raise ValueError(f"{ecu}: no constant pool")
        self.data, self.ps, self.pool, self.decls = data, ps, pool, decls
        self.procs = {}          # name -> tokens
        self.byid = {}           # (type, id) -> name
        for k, (off, typ, name, pid) in enumerate(decls):
            lo = off + 1 + len(name) + 1 + 4 + 1
            hi = decls[k + 1][0] if k + 1 < len(decls) else ps
            self.procs[name] = D.walk(data, lo, hi, pool, names)[0]
            self.byid[(typ, pid)] = name
        self.globals = {}
        self.out = Emissions()
        self.steps = 0
        self.entered = set()     # state procs already entered (loop guard)
        self.binds = {}          # global slot -> the result key read into it
        self.files = {}          # path -> lines, for scripts that keep lists
        self.fh = None           # the one open file handle
        self.strArrays = {}      # handle -> {index: text}
        self._arrN = 0
        self.frame = None
        self._ref_params = {}    # function name -> by-reference parameters
        self._fwd_args = {}      # id(toks) -> var tokens handed on by reference
        # highest global slot this file touches
        self._maxglobal = 0
        for toks in self.procs.values():
            for t in toks:
                if t["op"] in ("var", "store") and t.get("sc", 0) == 0:
                    if t["n"] > self._maxglobal:
                        self._maxglobal = t["n"]

    # ---------------------------------------------------------------- run --

    def run(self, proc, args=None):
        """Execute one proc to completion. Returns its Emissions."""
        toks = self.procs.get(proc)
        if toks is None:
            raise KeyError(proc)
        frame = dict(enumerate(args or []))
        try:
            self._exec(toks, frame)
        except Halt:
            pass
        return self.out

    def run_item(self, menu_toks, start, end, item, presence=True):
        """Run one menu item's body as if its key were pressed; fills `item`.

        Runs the full menu token list from `start` to `end` so jumps outside
        the item still resolve. `presence` presets every global true.
        """
        if presence:
            for g in range(self._maxglobal + 1):
                self.globals.setdefault(g, True)
        self._item_target = item
        try:
            self._exec(menu_toks, {}, start_at=start, stop_at=end)
        except Halt:
            pass
        finally:
            self._item_target = None
        return item

    def _exec(self, toks, frame, start_at=0, stop_at=None):
        # locals with a start value follow the arguments
        first = len(frame)
        for at, v in init_locals(toks):
            frame[first + at] = v
        # the frame a builtin's destination ref writes into
        prev_frame, self.frame = getattr(self, "frame", None), frame
        try:
            return self._exec_in(toks, frame, start_at, stop_at)
        finally:
            self.frame = prev_frame

    def _exec_in(self, toks, frame, start_at=0, stop_at=None):
        # byte offset -> token index
        index = {t["at"]: i for i, t in enumerate(toks) if "at" in t}
        # the first unknown token ends the code
        end = len(toks) if stop_at is None else stop_at
        for j, t in enumerate(toks):
            if t["op"] == "unk" and j < end:
                end = j
                break
        stack = []               # the current call's pushed values
        i = start_at
        cur_item = getattr(self, "_item_target", None)
        while i < end:
            self.steps += 1
            if self.steps > self.budget:
                raise Halt("step budget")
            t = toks[i]
            op = t["op"]

            if op == "frame":
                stack = []
            elif op == "const":
                stack.append(t.get("v"))
            elif op == "var":
                val = self._read(t, frame)
                # a by-reference parameter handed on stays a reference
                if i in self._forwarded_ref_args(toks):
                    raw = self._raw_slot(t, frame)
                    if _is_ref(raw):
                        val = raw
                # an unset slot still identifies itself to a later draw
                if val is None:
                    val = _Slot(t.get("sc", 0), t["n"])
                stack.append(val)
            elif op == "procref":
                # a local ref keeps the frame it was taken in
                stack.append(("ref", t.get("kind"), t["n"],
                              frame if t.get("kind") == 2 else None))
            elif op == "store":
                val = stack.pop() if stack else None
                # An item's first literal store to a global selects the record
                # a shared screen then reads.
                if (cur_item is not None and t.get("sc", GLOBAL) == GLOBAL
                        and "_sel" not in cur_item
                        and isinstance(val, (int, str))
                        and not isinstance(val, (bool, _Bound))):
                    cur_item["_sel"] = (t["n"], val)
                # Bind a pending binary-result key to the stored display string
                # so each printed slice carries it.
                pend = self.globals.get("__pending_binary__")
                if (pend and isinstance(val, str)
                        and not isinstance(val, _Bound)):
                    sc = t.get("sc", GLOBAL)
                    val = _Bound(_Slot(sc, t["n"]), val, pend)
                    self.binds[(sc, t["n"])] = pend
                    self.globals.pop("__pending_binary__", None)
                self._write(t, frame, val)
            elif op == "binop":
                b = stack.pop() if stack else None
                # neg and not are unary
                a = None if t.get("name") in ("neg", "not") \
                    else (stack.pop() if stack else None)
                # record keys used only in comparisons
                if t.get("name") in ("eq", "ne", "lt", "gt", "le", "ge"):
                    for x in (a, b):
                        if isinstance(x, _Bound) and x.key:
                            self.out.predicate_reads.add(x.key)
                stack.append(_binop(t.get("name"), a, b))
            elif op == "jfalse":
                cond = stack.pop() if stack else False
                if not _truthy(cond):
                    # collect the result keys the skipped arm reads
                    nxt = index.get(t["to"], end)      # past-end target = exit
                    self._harvest_reads(toks, i + 1, nxt)
                    if nxt >= end:
                        return                         # skip-to-end: proc done
                    i = nxt
                    continue
            elif op == "jump":
                nxt = index.get(t["to"], end)          # past-end target = exit
                if nxt >= end:
                    return                             # an unconditional exit
                i = nxt
                continue
            elif op == "ITEM":
                cur_item = {"nr": t.get("nr"), "label": t.get("label")}
                self.out.items.append(cur_item)
                self.input_fed = False
                stack = []
            elif op == "LINE":
                # `keys` names the components this line drives
                ln = {"label": t.get("label"), "elements": []}
                if t.get("keys") is not None:
                    ln["keys"] = t["keys"]
                self.out.lines.append(ln)
                stack = []
            elif op == "call":
                self._builtin(t, stack, cur_item)
                stack = []
            elif op == "calluser":
                # the step budget is shared across calls
                name = self.byid.get(("func", t["n"]))
                if name and name in self.procs:
                    # If the callee leaves an out-ref unbound, carry an input's
                    # key onto it (conversion helpers).
                    outs = [x for x in stack if _is_ref(x)]
                    # an in-out argument's own key counts as carried in
                    held = []
                    for ref in outs:
                        _, n, slots = self._ref_target(ref, frame)
                        held.append(slots.get(n))
                    in_key = next((x.key for x in stack + held
                                   if isinstance(x, _Bound) and x.key), None)
                    self._exec(self.procs[name], dict(enumerate(stack)))
                    if in_key:
                        for ref in outs:
                            dsc, n, slots = self._ref_target(ref, self.frame)
                            cur = slots.get(n)
                            if isinstance(cur, _Bound) and cur.key:
                                continue          # callee bound it itself
                            self.binds[(dsc, n)] = in_key
                            slots[n] = _Bound(_Slot(dsc, n), "0", in_key)
                stack = []
            elif op == "state":
                # a state label is a yield: record it and stop
                self.out.states.append(t.get("name"))
                raise Halt("yield at %s" % t.get("name"))
            elif op == "ret":
                return
            # block/decl/stmt/unk/dllcall carry no runtime effect here
            i += 1

    # ------------------------------------------------------------ storage --

    def _harvest_reads(self, toks, lo, hi, _seen=None):
        """Record the result keys a span reads without running it, following
        user calls into their bodies."""
        if _seen is None:
            _seen = set()
        hi = min(hi, len(toks))
        for k in range(lo, hi):
            t = toks[k]
            op = t.get("op")
            if op == "calluser":
                name = self.byid.get(("func", t["n"]))
                if name and name in self.procs and name not in _seen:
                    _seen.add(name)
                    body = self.procs[name]
                    self._harvest_reads(body, 0, len(body), _seen)
                continue
            if op != "call" or "Result" not in (t.get("name") or ""):
                continue
            # the key is the nearest string constant before the call
            for b in range(k - 1, max(lo, k - 10) - 1, -1):
                v = toks[b].get("v") if toks[b].get("op") == "const" else None
                if isinstance(v, str) and v:
                    if v not in self.out.reads:
                        self.out.reads.append(v)
                    break

    def _raw_slot(self, t, frame):
        """A slot's raw content, a reference included."""
        if t.get("sc", GLOBAL) == GLOBAL:
            return self.globals.get(t["n"])
        return frame.get(t["n"]) if frame is not None else None

    def _read(self, t, frame):
        """A `var` token's value, following a reference."""
        v = self._raw_slot(t, frame)
        if _is_ref(v):
            _, n, slots = self._ref_target(v, frame)
            v = slots.get(n)
        return v

    def _ref_target(self, ref, frame):
        """Where a reference points, following chained references: (scope,
        slot, the dict holding it)."""
        cur, slots, dsc, n = ref, None, GLOBAL, 0
        for _ in range(REF_MAX_HOPS):
            if not _is_ref(cur):
                break
            owner = None
            if cur[1] == 2:
                owner = cur[3] if cur[3] is not None else frame
            if owner is not None:
                dsc, slots = LOCAL, owner
            else:
                dsc, slots = GLOBAL, self.globals
            n = cur[2]
            nxt = slots.get(n)
            if not _is_ref(nxt):
                break
            cur = nxt
        return dsc, n, (slots if slots is not None else self.globals)

    def _ref_params_of(self, fid):
        """The parameters a user function takes by reference: those it reads
        or writes through, or passes on by reference. None when unknown."""
        name = self.byid.get(("func", fid))
        toks = self.procs.get(name) if name else None
        if not toks:
            return None
        if name in self._ref_params:
            return self._ref_params[name]
        params = set()
        for t in toks:
            if t["op"] in ("var", "store") and t.get("ref") \
                    and t.get("sc", GLOBAL) != GLOBAL:
                params.add(t["n"])
        # set before the scan below, which may come back here
        self._ref_params[name] = params
        for i in self._forwarded_ref_args(toks):
            params.add(toks[i]["n"])
        return params

    def _forwarded_ref_args(self, toks):
        """The `var` tokens that hand a by-reference parameter on to a callee
        that writes through it, as token indices."""
        got = self._fwd_args.get(id(toks))
        if got is not None:
            return got
        out = set()
        for i, t in enumerate(toks):
            if t["op"] == "call":
                positions = BUILTIN_OUT_ARGS.get(t.get("name")
                                                 or builtin_name(t))
            elif t["op"] == "calluser":
                positions = self._ref_params_of(t["n"])
            else:
                continue
            if not positions:
                continue
            args = call_arg_tokens(toks, i)
            if not args:
                continue
            for pos in positions:
                if pos < len(args) and args[pos] >= 0:
                    a = toks[args[pos]]
                    if a["op"] == "var" and not a.get("ref") \
                            and a.get("sc", GLOBAL) != GLOBAL:
                        out.add(args[pos])
        self._fwd_args[id(toks)] = out
        return out

    def _write(self, t, frame, val):
        # a store through an out-parameter writes the caller's slot
        if t.get("ref"):
            src = frame.get(t["n"]) if t.get("sc", GLOBAL) != GLOBAL \
                else self.globals.get(t["n"])
            if _is_ref(src):
                dsc, n, slots = self._ref_target(src, frame)
                # take the value's binding, or clear the stale one
                key = val.key if isinstance(val, _Bound) and val.key else None
                if key:
                    self.binds[(dsc, n)] = key
                else:
                    self.binds.pop((dsc, n), None)
                slots[n] = val
                return
        sc = t.get("sc", GLOBAL)
        if sc == GLOBAL:
            self.globals[t["n"]] = val
        else:
            frame[t["n"]] = val

    # ----------------------------------------------------------- builtins --

    def _builtin(self, t, stack, cur_item):
        name = builtin_name(t)
        self.out.calls.append(name)
        fn = _BUILTINS.get(name)
        if fn:
            fn(self, stack, cur_item)

    def target(self, ref, kind_name):
        """Resolve a procref pushed onto the stack to a proc name."""
        if _is_ref(ref):
            return self.byid.get((kind_name, ref[2]))
        return None


# --------------------------------------------------------------- operators --

def _truthy(v):
    if isinstance(v, str):
        return v not in ("", "0")
    return bool(v)


def _num(v):
    if isinstance(v, (int, float)):
        return v
    try:
        return float(str(v))
    except (TypeError, ValueError):
        return 0


def _int32(v):
    """An operand as a signed 32-bit integer."""
    n = int(_num(v)) & 0xFFFFFFFF
    return n - 0x100000000 if n & 0x80000000 else n


def _carry(a, b):
    """The (slot, key) an arithmetic result keeps from its operands, or (None, None)."""
    for x in (a, b):
        if isinstance(x, _Bound) and (x.key or x.slot):
            return x.slot, x.key
        if isinstance(x, _Slot):
            return x, None
    return None, None


def _bound_num(value, a, b):
    """A numeric result, wrapped to keep an operand's slot/key when one had it."""
    slot, key = _carry(a, b)
    if slot is None and key is None:
        return value
    return _Bound(slot, str(value), key)


def _binop(name, a, b):
    if name == "add":
        # + is concatenation or addition; a concatenated slot keeps its identity
        slot = None
        for x in (a, b):
            if isinstance(x, _Slot):
                slot = x
            elif isinstance(x, _Bound):
                slot = x.slot
            if slot is not None:
                break
        if slot is not None:
            _, key = _carry(a, b)
            out = _Bound(slot, f"{'' if a is None else a}"
                               f"{'' if b is None else b}", key)
            # keep the other keys folded into this concatenation
            folded = []
            for x in (a, b):
                if isinstance(x, _Bound):
                    if x.key and x.key != key:
                        folded.append(x.key)
                    folded.extend(k for k in x.extra if k != key)
            if folded:
                out.extra = tuple(dict.fromkeys(folded))
            return out
        if isinstance(a, str) or isinstance(b, str):
            return f"{'' if a is None else a}{'' if b is None else b}"
        return _bound_num(_num(a) + _num(b), a, b)
    if name == "sub":
        return _bound_num(_num(a) - _num(b), a, b)
    if name == "mul":
        return _bound_num(_num(a) * _num(b), a, b)
    if name == "div":
        return _bound_num(_num(a) / _num(b) if _num(b) else 0, a, b)
    if name == "eq":
        return _cmp_eq(a, b)
    if name == "ne":
        return not _cmp_eq(a, b)
    if name == "lt":
        return _num(a) < _num(b)
    if name == "gt":
        return _num(a) > _num(b)
    if name == "le":
        return _num(a) <= _num(b)
    if name == "ge":
        return _num(a) >= _num(b)
    if name == "and":
        return _truthy(a) and _truthy(b)
    if name == "or":
        return _truthy(a) or _truthy(b)
    if name == "not":
        return not _truthy(b)
    if name == "band":
        return _bound_num(_int32(a) & _int32(b), a, b)
    if name == "bor":
        return _bound_num(_int32(a) | _int32(b), a, b)
    if name == "bxor":
        return _bound_num(_int32(a) ^ _int32(b), a, b)
    if name == "xor":
        return _truthy(a) != _truthy(b)
    if name == "neg":
        # unary minus on a number, else boolean not
        x = b if a is None else a
        if isinstance(x, bool):
            return not x
        if isinstance(x, (int, float)):
            return -x
        if isinstance(x, str) and re.fullmatch(r"-?\d+(\.\d+)?", x.strip()):
            return -float(x) if "." in x else -int(x)
        return not _truthy(x)
    return None


def _cmp_eq(a, b):
    if isinstance(a, str) or isinstance(b, str):
        return str('' if a is None else a) == str('' if b is None else b)
    return a == b


# ------------------------------------------------------------------- host --

class Host:
    """Answers the script's job and result calls; offline by default."""

    def job(self, sgbd, job, arg, results):
        return {}

    def result(self, key, index=1, default="", integer=False):
        # JOB_STATUS must agree with status()
        if key == "JOB_STATUS":
            return self.status()
        if integer:
            # 1 so result-driven loops run once
            return 1
        return default

    def status(self):
        return "OKAY"

    def inputstate(self):
        return 0                 # the user accepted the dialog


# --------------------------------------------------------------- emissions --

def _b_setmenutitle(vm, stack, item):
    if stack:
        vm.out.title = stack[0]


def _b_settitle(vm, stack, item):
    if stack:
        vm.out.title = stack[0]


def _b_setitem(vm, stack, item):
    # setitem(nr, caption, enabled)
    nr = next((x for x in stack if isinstance(x, int)), None)
    cap = next((x for x in stack if isinstance(x, str)), None)
    if nr is not None:
        ints = [x for x in stack if isinstance(x, int) and not isinstance(x, bool)]
        on = ints[-1] if len(ints) > 1 else None
        vm.out.items.append({"nr": nr, "label": cap, "on": on, "fromSetitem": True})


def _b_setmenu(vm, stack, item):
    ref = next((x for x in stack if isinstance(x, tuple)), None)
    tgt = vm.target(ref, "menu")
    if tgt:
        vm.out.menu = tgt
        if item is not None:
            item["menu"] = tgt


def _b_setscreen(vm, stack, item):
    ref = next((x for x in stack if isinstance(x, tuple)), None)
    tgt = vm.target(ref, "screen")
    if tgt:
        vm.out.screen = tgt
        if item is not None:
            item["screen"] = tgt


def _b_job(vm, stack, item):
    # INPAapiJob(sgbd, job, argument, result_filter)
    sgbd = stack[0] if len(stack) > 0 else None
    job = stack[1] if len(stack) > 1 else None
    arg = stack[2] if len(stack) > 2 else None
    if not isinstance(job, str):
        return
    rec = {"job": job, "sgbd": sgbd if isinstance(sgbd, str) else None}
    if isinstance(arg, str) and arg and not getattr(vm, "input_fed", False):
        rec["arg"] = arg
    vm.out.jobs.append(rec)
    if item is not None and "job" not in item:
        item["job"] = job
        if rec.get("arg"):
            item["jobArg"] = rec["arg"]
    # The open line remembers its job argument; a new argument after drawn
    # values opens a fresh line (one job per row in a loop).
    if rec.get("arg"):
        last = vm.out.lines[-1] if vm.out.lines else None
        drawn = bool(last and last.get("elements"))
        if drawn and last.get("jobArg") not in (None, rec["arg"]):
            vm.out.lines.append({"label": None, "elements": []})
            last = vm.out.lines[-1]
        if last is not None and "jobArg" not in last:
            last["jobArg"] = rec["arg"]
    vm.globals["__last_job__"] = vm.host.job(sgbd, job, arg, None)


def _b_fsmode(vm, stack, item):
    """INPAapiFsMode: marks the item a fault read; not a job."""
    if item is not None:
        item["faultRead"] = True


def _b_checkstatus(vm, stack, item):
    vm.globals["__status__"] = vm.host.status()


def _b_result(vm, stack, item, integer=False):
    # INPAapiResult*(dest ref, KEY, index, default)
    key = next((x for x in stack if isinstance(x, str)), None)
    val = vm.host.result(key, integer=integer) if key else ""
    refs = [x for x in stack if _is_ref(x)]
    if len(refs) >= 2:
        # two-ref form (->ok, ->value, KEY, ...): first ref is a success flag
        _store_out(vm, [refs[0]], 1)
    dest = refs[-1] if refs else None
    if dest is not None:
        sc, n, slots = vm._ref_target(dest, vm.frame)
        if key:
            # the key travels on the value, since scratch slots are reused
            val = _Bound(_Slot(sc, n), "" if val is None else str(val), key)
            vm.binds[(sc, n)] = key
        slots[n] = val
    if key:
        vm.globals["__lastkey__"] = key
        # record every read, drawn or not
        vm.out.reads.append(key)


def _b_errorcode(vm, stack, item):
    """INP1apiErrorCode(->dest): 0, the last call succeeded."""
    _store_out(vm, stack, 0)


def _b_errortext(vm, stack, item):
    _store_out(vm, stack, "")


def _b_resultsets(vm, stack, item):
    """INP1apiResultSets(->ok, ->count): one result set offline."""
    refs = [x for x in stack if _is_ref(x)]
    if len(refs) >= 2:
        _store_out(vm, [refs[0]], 1)
    _store_out(vm, [refs[-1]] if refs else [], 1)


def _b_strarraycreate(vm, stack, item):
    """StrArrayCreate(->ok, ->handle): a new string array."""
    refs = [x for x in stack if _is_ref(x)]
    vm._arrN += 1
    vm.strArrays[vm._arrN] = {}
    if len(refs) >= 2:
        _store_out(vm, [refs[0]], 1)
    _store_out(vm, [refs[-1]] if refs else [], vm._arrN)


def _b_strarraywrite(vm, stack, item):
    # StrArrayWrite(handle, index, text)
    ints = [int(_num(x)) for x in stack
            if isinstance(x, (int, float, _Bound)) and not isinstance(x, bool)]
    txt = next((x for x in stack if isinstance(x, str)
                and not isinstance(x, _Bound)), None)
    if len(ints) >= 2 and txt is not None and ints[0] in vm.strArrays:
        vm.strArrays[ints[0]][ints[1]] = txt


def _b_strarrayread(vm, stack, item):
    """StrArrayRead(handle, index, ->dest); the word keeps the index's key and
    carries the whole table as `amap`."""
    vals = [x for x in stack if not (_is_ref(x))]
    arr = vm.strArrays.get(int(_num(vals[0])), {}) if vals else {}
    text = arr.get(int(_num(vals[1])), "") if len(vals) > 1 else ""
    out = _Bound(None, text, _keyed(stack))
    out.amap = {str(k): v for k, v in arr.items()} or None
    _store_out(vm, stack, out, out.key)


def _b_result_int(vm, stack, item):
    """Integer result reads (INPAapiResultInt and kin)."""
    _b_result(vm, stack, item, integer=True)


def _b_result_binary(vm, stack, item):
    """INPAapiResultBinary(KEY, index): park the key for GetBinaryDataString."""
    key = next((x for x in stack
                if isinstance(x, str) and not isinstance(x, _Bound)), None)
    if key:
        vm.globals["__pending_binary__"] = key
        vm.out.reads.append(key)


def _b_getbinarydatastring(vm, stack, item):
    """GetBinaryDataString(->dst, ->src): dst gets src's key or the pending one."""
    refs = [x for x in stack if _is_ref(x)]
    if len(refs) < 2:
        return
    dst, src = refs[0], refs[1]
    dsc = LOCAL if dst[1] == 2 and vm.frame is not None else GLOBAL
    ssc = LOCAL if src[1] == 2 and vm.frame is not None else GLOBAL
    key = vm.binds.get((ssc, src[2])) or vm.globals.pop("__pending_binary__",
                                                        None)
    if not key:
        return
    # non-empty so a chunked draw loop runs
    val = _Bound(_Slot(dsc, dst[2]), "0", key)
    vm.binds[(dsc, dst[2])] = key
    if dsc == GLOBAL:
        vm.globals[dst[2]] = val
    elif vm.frame is not None:
        vm.frame[dst[2]] = val


def _b_textout(vm, stack, item):
    """ftextout(text, row, col, ...): a text element, or a value element when
    a bound value is printed (a bound value wins over a literal)."""
    key = None
    also = ()                                # other reads folded into this draw
    for x in stack:
        if isinstance(x, _Bound) and x.key:
            key = x.key
            also = tuple(k for k in getattr(x, "extra", ()) if k != key)
            break
        sl = x.slot if isinstance(x, _Bound) else (
            x if isinstance(x, _Slot) else None)
        if sl is not None:
            key = vm.binds.get((sl.sc, sl.n))
            if key:
                break
    lit = next((x for x in stack
                if isinstance(x, str) and not isinstance(x, _Bound)), None)
    if key is None and lit is None:
        return
    # the first two integers are the cell, used to pair captions by position
    ints = [x for x in stack if isinstance(x, int) and not isinstance(x, bool)]
    if not vm.out.lines:
        vm.out.lines.append({"label": None, "elements": []})
    # a drawn unit folds onto its value element
    if key and key.upper().endswith(("_EINH", "_EINHEIT")):
        host = next((e for e in reversed(vm.out.lines[-1]["elements"])
                     if e.get("key") and _base(e["key"]) == _base(key)
                     and not e["key"].upper().endswith(("_EINH", "_EINHEIT"))),
                    None)
        if host is not None:
            host["unit"] = key
            return
    if key:
        el = {"t": "value", "key": key}
        if also:
            el["also"] = list(also)
        amap = next((getattr(x, "amap", None) for x in stack
                     if getattr(x, "amap", None)), None)
        if amap:
            el["map"] = amap
    else:
        el = {"t": "text", "s": lit}
    if len(ints) >= 2:
        el["row"], el["col"] = ints[0], ints[1]
    vm.out.lines[-1]["elements"].append(el)


def _b_analogout(vm, stack, item):
    """analogout(value, row, col, min, max, wlo, whi, fmt): scale, then green band."""
    el = _field(vm, stack, "analog")
    nums = [x for x in stack[3:] if isinstance(x, (int, float))
            and not isinstance(x, bool)]
    if len(nums) >= 2:
        el["min"], el["max"] = nums[0], nums[1]
    if len(nums) >= 4:
        el["warnLo"], el["warnHi"] = nums[2], nums[3]
    fmt = next((x for x in stack if isinstance(x, str) and x.strip()), None)
    if fmt:
        el["fmt"] = fmt.strip()


def _b_multianalogout(vm, stack, item):
    """multianalogout(...): one gauge per series, split on each format string."""
    group, drawn = [], 0
    for x in stack:
        group.append(x)
        if isinstance(x, str) and x.strip():
            _b_analogout(vm, group, item)
            drawn += 1
            group = []
    if not drawn:
        _b_analogout(vm, stack, item)


def _b_digitalout(vm, stack, item):
    # digitalout(value, row, col, on, off)
    _field(vm, stack, "digital")


def _field(vm, stack, kind):
    """A drawn gauge or lamp, keyed by the value it draws."""
    ints = [x for x in stack if isinstance(x, int) and not isinstance(x, bool)]
    strs = [x for x in stack if isinstance(x, str)]
    el = {"t": "gauge" if kind == "analog" else "lamp"}
    if len(ints) >= 2:
        el["row"], el["col"] = ints[0], ints[1]
    key = _keyed(stack)
    if key is None:
        sl = next((x.slot for x in stack if isinstance(x, _Bound) and x.slot),
                  None) or next((x for x in stack if isinstance(x, _Slot)),
                                None)
        if sl is not None:
            key = vm.binds.get((sl.sc, sl.n))
    if key:
        el["key"] = key
    if kind == "digital" and len(strs) >= 2:
        el["on"], el["off"] = strs[-2].strip(), strs[-1].strip()
    if not vm.out.lines:
        vm.out.lines.append({"label": None, "elements": []})
    vm.out.lines[-1]["elements"].append(el)
    return el


def _b_strlen(vm, stack, item):
    s = next((x for x in stack if isinstance(x, str)), "")
    _store_out(vm, stack, len(s))


def _b_midstr(vm, stack, item):
    # midstr(dest, source, start, count), start 0-based
    strs = [x for x in stack if isinstance(x, str)]
    ints = [x for x in stack if isinstance(x, int)]
    src = strs[-1] if strs else ""
    a = ints[0] if ints else 0
    n = ints[1] if len(ints) > 1 else len(src)
    _store_out(vm, stack, src[max(0, a):max(0, a) + max(0, n)], _keyed(stack))


def _keyed(stack):
    """The result key of the first argument that carries one."""
    return next((x.key for x in stack if isinstance(x, _Bound) and x.key),
                None)


def _out_ref(stack):
    """The out-parameter ref a builtin writes through, or None."""
    return next((x for x in stack if _is_ref(x)), None)


def _store_out(vm, stack, val, key=None):
    """Write a builtin's answer through its out-parameter; returns the slot or None."""
    dest = _out_ref(stack)
    if dest is None:
        return None
    sc, n, slots = vm._ref_target(dest, vm.frame)
    if key is not None:
        amap = getattr(val, "amap", None)
        val = _Bound(_Slot(sc, n), "" if val is None else str(val), key)
        val.amap = amap
        vm.binds[(sc, n)] = key
    if sc == GLOBAL:
        # an empty answer does not overwrite a preset True
        if val not in ("", None) or vm.globals.get(n) is not True:
            vm.globals[n] = val
    else:
        slots[n] = val
    return n


def _b_inttostring(vm, stack, item):
    n = next((x for x in stack if isinstance(x, (int, float))), None)
    if n is None:
        n = next((x for x in stack if isinstance(x, str)), 0)
        try:
            n = float(n)
        except (TypeError, ValueError):
            n = 0
    _store_out(vm, stack, str(int(n)), _keyed(stack))


def _b_intwiden(vm, stack, item):
    # inttolong / bytetoint: a number out, not text
    n = next((x for x in stack if isinstance(x, (int, float))), None)
    if n is None:
        n = next((x for x in stack if isinstance(x, str)), 0)
        try:
            n = float(n)
        except (TypeError, ValueError):
            n = 0
    _store_out(vm, stack, int(n), _keyed(stack))


def _b_fileopen(vm, stack, item):
    """fileopen(path, mode), on in-memory files (vm.files)."""
    # an unset global in the path reads as empty text
    path = "".join(str(x) for x in stack
                   if isinstance(x, (str, _Slot)) and x not in ("r", "w", "a"))
    mode = next((x for x in reversed(stack)
                 if isinstance(x, str) and x in ("r", "w", "a")), "r")
    if mode == "w":
        vm.files[path] = []
    elif mode == "a":
        vm.files.setdefault(path, [])
    vm.fh = {"path": path, "mode": mode, "line": 0}


def _b_fileclose(vm, stack, item):
    vm.fh = None


def _b_filewrite(vm, stack, item):
    if not vm.fh or vm.fh["mode"] == "r":
        return
    txt = next((x for x in stack if isinstance(x, str)), "")
    vm.files.setdefault(vm.fh["path"], []).append(txt)


def _b_fileread(vm, stack, item):
    """fileread(->dest, ...) -- next line, or "" at end of file."""
    line = ""
    if vm.fh and vm.fh["mode"] == "r":
        lines = vm.files.get(vm.fh["path"], [])
        if vm.fh["line"] < len(lines):
            line = lines[vm.fh["line"]]
            vm.fh["line"] += 1
    _store_out(vm, stack, line)


def _b_getinputstate(vm, stack, item):
    """Store the dialog result: 0 accepted, else cancelled."""
    _store_out(vm, stack, vm.host.inputstate())


def _b_input(vm, stack, item):
    """An input dialog: record its prompts on the item and answer "0"."""
    prompts = [x for x in stack if isinstance(x, str) and str(x).strip()
               and not isinstance(x, _Bound)]
    if item is not None and prompts:
        have = item.setdefault("prompt", [])
        have += [p for p in prompts if p not in have]
    for ref in [x for x in stack if _is_ref(x)]:
        _store_out(vm, [ref], "0")
    # later job arguments come from user input, so _b_job records none
    vm.input_fed = True


def _b_stringtoreal(vm, stack, item):
    # stringtoreal(in s, out r)
    src = next((x for x in stack if isinstance(x, str)), "")
    try:
        v = float(str(src).replace(",", "."))
    except (TypeError, ValueError):
        v = 0.0
    _store_out(vm, stack, v, _keyed(stack))


def _b_stringtoint(vm, stack, item):
    # builtin_21 = stringtoint(in s, out i)
    src = next((x for x in stack if isinstance(x, str)), "")
    try:
        v = int(float(str(src).replace(",", ".")))
    except (TypeError, ValueError):
        v = 0
    _store_out(vm, stack, v, _keyed(stack))


def _b_hexconvert(vm, stack, item):
    # builtin_22 = hexconvert(in hexstr, out high, mid, low, seg)
    src = next((x for x in stack if isinstance(x, str)), "")
    try:
        v = int(str(src).strip() or "0", 16)
    except (TypeError, ValueError):
        v = 0
    refs = [x for x in stack if _is_ref(x)]
    parts = [(v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF, (v >> 24) & 0xFF]
    for ref, val in zip(refs, parts):
        _store_out(vm, [ref], val)


def _b_strcat(vm, stack, item):
    # builtin_23 = strcat(out dest, in a, in b)
    ins = [str(x) for x in stack if isinstance(x, str)]
    _store_out(vm, stack, "".join(ins), _keyed(stack))


def _b_numconvert(vm, stack, item):
    # builtin_26 (in var, out ref), inttoreal/realtoint family: passes through
    n = next((x for x in stack if isinstance(x, (int, float))), None)
    if n is None:
        s = next((x for x in stack if isinstance(x, str)), None)
        try:
            n = float(s) if s is not None else 0
        except (TypeError, ValueError):
            n = 0
    _store_out(vm, stack, n, _keyed(stack))


def _b_getdate(vm, stack, item):
    # fixed so output is reproducible
    _store_out(vm, stack, "01.01.2000")


def _b_gettime(vm, stack, item):
    _store_out(vm, stack, "00:00:00")


def _b_getapistring(vm, stack, item):
    # getapistring(flags..., out s): empty offline
    _store_out(vm, stack, "")


def _b_inputdigital(vm, stack, item):
    """The yes/no dialog, answered yes so the key's job path runs."""
    _b_input(vm, stack, item)
    for ref in [x for x in stack if _is_ref(x)]:
        _store_out(vm, [ref], 1)


def _b_noop(vm, stack, item):
    """A known builtin with no effect on the IR."""


def _b_message(vm, stack, item):
    strs = [x for x in stack if isinstance(x, str)]
    if strs:
        vm.out.messages.append({"title": strs[0],
                                "body": strs[1] if len(strs) > 1 else None})
        if item is not None:
            item.setdefault("messages", []).append(strs[0])


def _toggle_job(body):
    """The job a togglelist machine sends with the picked row as its whole
    argument, as {job, argVar}, or None."""
    out_var = None
    for i, t in enumerate(body):
        if t["op"] == "call" and t.get("name") == "builtin_16":
            for b in reversed(body[max(0, i - 4):i]):
                if b["op"] == "procref":
                    out_var = b["n"]
                    break
    for i, t in enumerate(body):
        if out_var is None or t["op"] != "call":
            continue
        if t.get("name") not in ("INPAapiJob", "INPAapiJobData"):
            continue
        win = body[max(0, i - 6):i]
        job = next((b["v"] for b in win
                    if b["op"] == "const" and b.get("t") == "s" and b["v"]),
                   None)
        if not job:
            continue
        after = [b for b in win
                 if b["op"] == "const" and b.get("t") == "s" and b["v"] == job]
        if not after:
            continue
        rest = win[win.index(after[0]) + 1:]
        if any(b["op"] == "binop" for b in rest):
            continue
        if not any(b["op"] == "var" and b["n"] == out_var for b in rest):
            continue
        return {"job": job, "argVar": out_var}
    return None


def _machine_job(vm, name, seen=None):
    """The first literal job a state machine fires, following state
    transitions, or None."""
    if seen is None:
        seen = set()
    if name in seen or name not in vm.procs:
        return None
    seen.add(name)
    toks = vm.procs[name]
    for i, t in enumerate(toks):
        if t["op"] == "call" and t.get("name") in ("INPAapiJob",
                                                    "INP1apiJob",
                                                    "INPAapiJobData"):
            job = D.arg_str(D.arg_positions(D.frame_of(toks, i)),
                            D.JOB_ARG_JOB)
            if job:
                return job
        elif t["op"] == "procref" and t.get("kind") == 66:
            sub = vm.byid.get(("state", t["n"]))
            if sub:
                j = _machine_job(vm, sub, seen)
                if j:
                    return j
    return None


def _b_select(vm, stack, item):
    if item is not None and not item.get("action"):
        item["action"] = "select"


def _b_deselect(vm, stack, item):
    if item is not None and not item.get("action"):
        item["action"] = "deselect"


def _b_setstate(vm, stack, item):
    """setstate(<state proc>): run the machine until its first yield; the job
    it fires is this key's job. Each machine is entered once."""
    ref = next((x for x in stack if _is_ref(x) and x[1] in (66, 67)), None)
    if ref is None:
        return
    name = vm.byid.get(("state", ref[2]))
    if not name or name not in vm.procs:
        return
    # recorded for the form deriver
    if item is not None:
        item["stateEnter"] = name
    if name in vm.entered:
        return
    vm.entered.add(name)
    before = len(vm.out.jobs)
    try:
        vm._exec(vm.procs[name], {})
    except Halt:
        pass
    # the first job the machine actually ran is this key's job
    if item is not None and "job" not in item and len(vm.out.jobs) > before:
        j = vm.out.jobs[before]
        item["job"] = j["job"]
        item["stateJob"] = True
        if j.get("arg"):
            item.setdefault("jobArg", j["arg"])
    # Only a togglelist machine's parked screen is a real picker.
    if item is not None:
        tj = _toggle_job(vm.procs.get(name) or [])
        if tj:
            if vm.out.screen and not item.get("screen"):
                item["stateScreen"] = vm.out.screen
            if not item.get("job"):
                item["job"] = tj["job"]
                item["stateJob"] = True
        elif not item.get("job"):
            # a write/reset sequence fires a fixed job after its yield
            mj = _machine_job(vm, name)
            if mj:
                item["job"] = mj
                item["stateJob"] = True


def _b_start(vm, stack, item):
    """start(): run the selected state machine."""
    _b_setstate(vm, stack, item)


def _b_exit(vm, stack, item):
    if item is not None:
        item["action"] = "exit"


def _b_print(vm, stack, item):
    if item is not None:
        item["action"] = "printscreen"


def _b_scriptchange(vm, stack, item):
    if item is not None:
        item["appTool"] = True


def _b_callwin(vm, stack, item):
    if item is not None:
        item["appTool"] = True


_BUILTINS = {
    "setmenutitle": _b_setmenutitle,
    "settitle": _b_settitle,
    "setitem": _b_setitem,
    "setmenu": _b_setmenu,
    "setscreen": _b_setscreen,
    "INPAapiJob": _b_job,
    "INP1apiJob": _b_job,
    "INPAapiFsMode": _b_fsmode,
    "INPAapiCheckJobStatus": _b_checkstatus,
    "INPAapiResultText": _b_result,
    "INPAapiResultAnalog": _b_result,
    "INPAapiResultDigital": _b_result,
    "INPAapiResultInt": _b_result_int,
    "INP1apiResultText": _b_result,
    "ftextout": _b_textout,
    "textout": _b_textout,
    "text": _b_textout,
    "userboxftextout": _b_textout,
    "messagebox": _b_message,
    "builtin_53": _b_message,
    "exit": _b_exit,
    "printscreen": _b_print,
    "scriptchange": _b_scriptchange,
    "callwin": _b_callwin,
    "analogout": _b_analogout,
    "digitalout": _b_digitalout,
    "multianalogout": _b_multianalogout,
    "strlen": _b_strlen,
    "midstr": _b_midstr,
    "inttostring": _b_inttostring,
    "inttolong": _b_intwiden,
    "bytetoint": _b_intwiden,
    # no IR effect
    "SetStructureMode": _b_noop, "CreateStructure": _b_noop,
    "StructureByte": _b_noop, "StructureString": _b_noop,
    "StructureInt": _b_noop, "StructureLong": _b_noop,
    "userboxopen": _b_noop, "userboxclose": _b_noop,
    "viewopen": _b_noop, "viewclose": _b_noop,
    "setstate": _b_setstate, "start": _b_start,
    "select": _b_select, "deselect": _b_deselect,
    "INPAapiInit": _b_noop, "INPAapiEnd": _b_noop,
    "INPAapiFsLesen": _b_noop, "INP1apiErrorText": _b_errortext,
    "INP1apiErrorCode": _b_errorcode, "INP1apiResultSets": _b_resultsets,
    "getinputstate": _b_getinputstate,
    # input dialogs
    "inputhex": _b_input, "inputdigital": _b_inputdigital,
    "input2hex": _b_input,
    "builtin_47": _b_input,              # input2int
    "builtin_3f": _b_input, "builtin_40": _b_input, "input2text": _b_input,
    "input2hexnum": _b_input, "inputint": _b_input,
    "fileopen": _b_fileopen, "fileclose": _b_fileclose,
    "filewrite": _b_filewrite, "fileread": _b_fileread,
    "hexdump": _b_noop, "printfile": _b_noop,
    "setstatemachine": _b_noop, "StrArrayCreate": _b_noop,
    "StrArrayDestroy": _b_noop, "StrArrayRead": _b_noop,
    "StrArrayCreate": _b_strarraycreate,
    "StrArrayWrite": _b_strarraywrite,
    "StrArrayRead": _b_strarrayread,
    "realtostring": _b_inttostring,
    "INP1apiResultInt": _b_result_int,
    "INPAapiResultBinary": _b_result_binary,
    "GetBinaryDataString": _b_getbinarydatastring,
    "stringtoreal": _b_stringtoreal,
    "builtin_21": _b_stringtoint,        # stringtoint
    "builtin_22": _b_hexconvert,         # hexconvert
    "builtin_23": _b_strcat,             # strcat
    "builtin_26": _b_numconvert,         # inttoreal/realtoint family
    "builtin_2a": _b_numconvert,         # longtoreal
    "longtoreal": _b_numconvert,
    "formatnum": _b_inttostring,
    "getdate": _b_getdate, "gettime": _b_gettime,
    "builtin_15": _b_getapistring,       # getapistring(out s)
    "INPAapiResultSets": _b_resultsets,  # single-ref INPA form
    "INP1apiResultBinary": _b_result_binary,
    "builtin_74": _b_result,             # INP1apiResultReal(rc, val, KEY, set)
    # display chrome
    "builtin_14": _b_noop,               # stop
    "builtin_1a": _b_noop,               # setcolor
    "builtin_51": _b_noop,               # blankscreen
    "builtin_57": _b_noop,               # userboxclear
    "builtin_58": _b_noop,               # userboxsetcolor
    "StrArrayDelete": _b_noop,
    "builtin_12": _b_noop,               # control
    "builtin_16": _b_noop,               # togglelist: pick is runtime-only
}


# ------------------------------------------------------------------- main --

def coverage(ecu):
    """Handled and unhandled builtin call counts across every proc of one ECU."""
    vm = VM(ecu)
    handled, unhandled = {}, {}
    for name in list(vm.procs):
        v = VM(ecu)
        try:
            v.run(name)
        except Exception as e:                                  # noqa: BLE001
            unhandled.setdefault(f"!{type(e).__name__}", 0)
            unhandled[f"!{type(e).__name__}"] += 1
            continue
        for c in v.out.calls:
            d = handled if c in _BUILTINS else unhandled
            d[c] = d.get(c, 0) + 1
    return handled, unhandled


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print(__doc__)
        return 0
    ecu = args[0]
    if "--coverage" in sys.argv:
        h, u = coverage(ecu)
        th, tu = sum(h.values()), sum(u.values())
        print(f"{ecu}: {th} handled calls, {tu} unhandled "
              f"({100 * th / (th + tu or 1):.1f}% covered)")
        print("\nunhandled:")
        for k, v in sorted(u.items(), key=lambda x: -x[1]):
            print(f"  {v:5}  {k}")
        return 0
    proc = args[1] if len(args) > 1 else "m_main"
    vm = VM(ecu)
    out = vm.run(proc)
    print(f"{ecu} {proc}: title={out.title!r} menu={out.menu} "
          f"screen={out.screen}")
    for it in out.items:
        print("  ITEM", it)
    for j in out.jobs:
        print("  JOB ", j)
    for m in out.messages:
        print("  MSG ", m)
    return 0


if __name__ == "__main__":
    sys.exit(main())
