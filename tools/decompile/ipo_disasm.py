#!/usr/bin/env python3
"""Universal .IPO decompiler -- the real format, not string-adjacency regexes.

Cracked against MUST_EXX.SRC / MUST_EXX.IPO, the template source and its
compiled artifact that BMW ships side by side in SGDAT. With both in hand the
format falls out by correlation:

FILE LAYOUT
    header, then procedure declarations each followed by their code, then a
    CONSTANT POOL running to EOF.

DECLARATION        <type u8> <name> 0a <u32 id>
    type 01=SCREEN 02=MENU 05=function (03/04 seen for STATE machinery).
    The id is the number `02 <kind> <u16 id>` pushes refer to. The earlier
    miners matched "0c 81 <u16> <type> <name>" as one declaration unit; the
    0c 81 is really the PREVIOUS proc's last builtin call.

CONSTANT POOL      typed literal stream, one entry per source literal, in
    emission order, @...@ text already translated:
        06 <str> 0a | 03 <u16 int> | 05 <f64> | 01 <u8 bool> | 02 <u8 byte>
                    | 04 <u32 long>
    Verified: MUST code refs 0x0c3d..0x0c46 == pool entries
    ['Read analog status',1,0,1,0 , '',3,0,0,0] == the two ftextout calls
    the source makes at the top of SCREEN s_status_analog().

CODE               self-delimiting tokens, ALL 4 bytes except the inline
    headers. Cracked line-by-line against BMW_STD.H's own function bodies
    (instr, trimstr, space, ExtraScript ... BMW ships source AND compiled
    artifact side by side), so each of these is correlation-proven:

    01 00 <u16>       push GLOBAL slot n
    01 01 <u16>       push CONSTANT pool[n]        <- the missing linkage
    01 02 <u16>       push param/local slot n (params first, then locals)
    03 02 <u16>       push THROUGH a reference param (deref read: reading an
                      out/inout param's value -- trimstr's `Temp=Text`).
                      Earlier read as a 3-byte int immediate, which desynced
                      every proc that touches an inout param.
    06 <sc> <u16>     store into slot n
    07 02 <u16>       store THROUGH a reference param (instr's `pos=i`)
    08 <5x> 00 00     local DECLARATION, one per uninitialised local, in
                      source order: 50=bool 51=int 53=long 55=string proven
                      (instr: string,int,int,int,bool = 55,51,51,51,50);
                      52=byte 54=real inferred from the two remaining INPA
                      types. An initialised local declares as a bare const
                      push instead (space: s100/s10/s1 then 08 51 for i).
    02 <k> <u16>      push proc reference (k: 40=screen 41=menu, 3e/3f seen)
    09 <u16> 00       binary operator, see BINOPS
    0a 00 <u16>       FIRST token: block header, u16 = dword index where the
                      proc's prologue/INIT ends. Anywhere else: unconditional
                      JUMP to dword index u16 (while-loop back edges, else
                      skips). Targets are relative to the enclosing block:
                      the proc body after this header, or the bytes after the
                      nearest ITEM/LINE header (verified: MUST s_main's
                      if(ds2_flag) inside LINE 2, MS450 m_speicher ITEM 5).
    0b 00 <u16>       JUMP-IF-FALSE to dword index u16, same coordinates.
                      Every if and while compiles to cond / 05-stmt / 0b.
    05 00 01 00       statement separator
    0c 80 <u16>       call user proc #n
    0c 81 <u16>       call builtin #n
    0d 00 00 00       end-of-proc marker (sits right before the next decl)
    0d 01 <u16>       call DLL import #n (import32 table; per-file numbering,
                      BMW_STD.H's GetPrivateProfileString lands on 8)
    0e 00 00 00       return / end of the enclosing block
    0f 00 00 00       OPEN CALL FRAME -- args pushed after this belong to the
                      next call, so no arity table is needed
    21/22/24 <u16> <u16> <label> 0a
                      LINE(21/22) and ITEM(24) headers, label inline; the
                      trailing u16 is the block's END as a dword index, the
                      same coordinate system the jumps use
    everything else   treated as 4-byte unknown, counted against coverage

BINOPS (proven against BMW_STD.H/.SRC statements; MUST compiles them all)
    60 +   61 -   62 *   64 <   65 >   66 <=   67 >=   68 ==   69 !=
    6a &&  6b ||  6d unary minus  6e !
    inferred only (slot layout + the INPA manual's operator inventory +
    usage shape like `(x & 2) == 2`, no compiled source proof):
    63 /   6c ^^   6f &   70 |   71 ^

BUILTINS: named by aligning every call site in MUST_EXX.SRC + BMW_STD.SRC +
    BMW_STD.H + the seven includes against the compiled stream, proc by proc
    (45 of 47 procs align call-for-call; every previously known number was
    confirmed). Unknowns stay numeric.

Read-only: decodes .IPOs, never talks to a car.

    python3 tools/ipo_disasm.py GSDS2                # decompile, summary
    python3 tools/ipo_disasm.py GSDS2 s_ana2_834     # one proc, full listing
    python3 tools/ipo_disasm.py --corpus             # coverage stats
"""
import os
import re
import sys
import json
import struct

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(os.path.dirname(HERE), d)
                for d in ("decompile", "sgbd", "export", "verify")]
import ipo_screens as L1                                        # noqa: E402

OUT = L1.OUT

# ---------------------------------------------------------------- pool ------

_PRINTABLE = set(range(0x09, 0x100)) - {0x0a}


def _tok_pool(data, start, end):
    """Tokenize data[start:end] as a pure literal stream, or None."""
    entries, i = [], start
    while i < end:
        t = data[i]
        if t == 0x06:
            # No length cap; the declared entry count validates the walk.
            j = data.find(b"\n", i + 1)
            if j < 0:
                return None
            s = data[i + 1:j]
            if any(c not in _PRINTABLE for c in s):
                return None
            entries.append(("s", s.decode("latin-1")))
            i = j + 1
        elif t == 0x03:
            if i + 3 > end:
                return None
            entries.append(("i", int.from_bytes(data[i + 1:i + 3], "little")))
            i += 3
        elif t == 0x05:
            if i + 9 > end:
                return None
            entries.append(("d", struct.unpack_from("<d", data, i + 1)[0]))
            i += 9
        elif t == 0x01:
            if i + 2 > end:
                return None
            entries.append(("b", data[i + 1]))
            i += 2
        elif t == 0x02:
            if i + 2 > end:
                return None
            entries.append(("y", data[i + 1]))
            i += 2
        elif t == 0x04:
            if i + 5 > end:
                return None
            entries.append(("l", int.from_bytes(data[i + 1:i + 5], "little")))
            i += 5
        else:
            return None
    return entries


# The pool is the body of the "Constant Data" declaration; its u16 field is
# the entry count.
_POOL_DECL = re.compile(rb".Constant Data\x0a(....)\x0a[ -~]{0,32}\x0a\x00(..)",
                        re.DOTALL)


def find_pool(data):
    """(pool_start, entries) of the "Constant Data" declaration.

    Falls back to a suffix search when the declared count does not match.
    """
    m = None
    for m in _POOL_DECL.finditer(data):
        pass                                  # the last declaration wins
    if m is not None:
        start = m.end()
        declared = int.from_bytes(m.group(2), "little")
        entries = _tok_pool(data, start, len(data))
        if entries is not None and (len(entries) & 0xffff) == declared:
            return start, entries
    return _find_pool_suffix(data)


def _find_pool_suffix(data):
    """Fallback: the EOF suffix that tokenizes as literals and best matches
    the (int, int, str) arguments of the code's text() calls.
    """
    n = len(data)
    # ok[i]: data[i:] tokenizes cleanly to EOF. Computed descending, O(n).
    ok = bytearray(n + 1)
    ok[n] = 1
    for i in range(n - 1, -1, -1):
        t = data[i]
        if t == 0x06:
            j = data.find(b"\n", i + 1, i + 221)
            if j >= 0 and all(c in _PRINTABLE for c in data[i + 1:j]):
                ok[i] = ok[j + 1]
        elif t == 0x03 and i + 3 <= n:
            ok[i] = ok[i + 3]
        elif t == 0x05 and i + 9 <= n:
            ok[i] = ok[i + 9]
        elif t in (0x01, 0x02) and i + 2 <= n:
            ok[i] = ok[i + 2]
        elif t == 0x04 and i + 5 <= n:
            ok[i] = ok[i + 5]
    good = None
    run = 0
    for i in range(n - 1, -1, -1):
        if ok[i]:
            good = i
            run = 0
        else:
            run += 1
            if good is not None and run > 6000:
                break
    if good is None:
        return None, []
    # entry-aligned candidate starts from `good`
    offs = []
    i = good
    while i < n:
        offs.append(i)
        t = data[i]
        if t == 0x06:
            i = data.find(b"\n", i + 1) + 1
        elif t == 0x03:
            i += 3
        elif t == 0x05:
            i += 9
        elif t in (0x01, 0x02):
            i += 2
        elif t == 0x04:
            i += 5
        else:
            break
    # text-call anchors in the code
    code = data[:good]
    anchors = []
    for m in re.finditer(rb"\x01\x01(..)\x01\x01(..)\x01\x01(..)\x0c\x81\x48\x00",
                         code, re.DOTALL):
        r0 = int.from_bytes(m.group(1), "little")
        r1 = int.from_bytes(m.group(2), "little")
        r2 = int.from_bytes(m.group(3), "little")
        if r1 == r0 + 1 and r2 == r0 + 2:
            anchors.append(r0)
    # tokenize once; a candidate start at entry k is entries[k:]
    entries = _tok_pool(data, good, n)
    if entries is None:
        return None, []
    best = None
    for k in range(len(entries)):
        score = 0
        for r in anchors[:40]:
            j = k + r
            if j + 2 < len(entries) \
                    and entries[j][0] == "i" and entries[j + 1][0] == "i" \
                    and entries[j + 2][0] == "s":
                score += 1
        if best is None or score > best[0]:
            best = (score, k)
        if best[0] == min(len(anchors), 40) and best[0] > 0:
            break                       # perfect score, take earliest
    k = best[1]
    return offs[k] if k < len(offs) else good, entries[k:]


# ---------------------------------------------------------------- decls -----

# A procedure declaration, matched by its full shape:
#     <type> <name> \n <u32 id> \n [version] \n \x00 <u16 dwords> ...
# Names may be 1-61 chars and may not start with a space.
_DECL = re.compile(
    rb"([\x01-\x05])([A-Za-z_][A-Za-z0-9_]{0,60})\x0a(....)\x0a[ -~]{0,32}\x0a\x00",
    re.DOTALL)
_TYPES = {1: "screen", 2: "menu", 3: "state", 4: "statemachine", 5: "func"}


# EHC_2's `handst` opens with three unknown tokens (10/11 xx); left undecoded.


def body_start(data, off, name):
    """Where a declaration's code begins, after its optional version string."""
    # Skip the version text but not its trailing newline.
    i = off + 1 + len(name) + 1 + 4
    if data[i:i + 1] == b"\n":
        j = data.find(b"\n", i + 1, i + 64)
        if j > i + 1:                      # a non-empty version string
            return j
    return i + 1


def find_decls(data, pool_start):
    """Procedure declarations in the code region: (offset, type, name, id)."""
    out = []
    for m in _DECL.finditer(data, 0, pool_start):
        pid = int.from_bytes(m.group(3), "little")
        if pid > 2000:
            continue
        out.append((m.start(), _TYPES[m.group(1)[0]],
                    m.group(2).decode("latin-1"), pid))
    return out


# ---------------------------------------------------------------- walker ----

BUILTINS = {
    # UI/navigation
    0x00: "setmenutitle", 0x01: "setmenu",
    0x02: "setitem",         # setitem(nr, caption, enabled)
    0x03: "settitle",
    0x04: "setscreen", 0x0c: "exit",
    # state-machine control: 0x05 takes a state, 0x06 a state machine
    0x05: "setstate", 0x06: "setstatemachine",
    0x0f: "scriptchange",    # loads another .IPO
    0x10: "select", 0x11: "deselect", 0x13: "start", 0x17: "printscreen",
    0x18: "printfile",
    # conversions and string helpers
    0x1c: "getdate", 0x1d: "gettime",
    0x1e: "realtostring", 0x1f: "stringtoreal", 0x20: "inttostring",
    0x24: "strlen",
    0x25: "midstr",          # midstr(dst, src, start, len)
    # (src, dst): number to display string; name is ours
    0x27: "formatnum",
    0x28: "bytetoint", 0x29: "inttolong",
    0x2a: "longtoreal",
    # input dialogs; getinputstate reports how the last dialog closed
    0x3e: "getinputstate",
    0x41: "inputhex",        # (ref hexstr, title, caption, minhex, maxhex)
    0x42: "inputdigital",    # (ref bool, title, caption, falseStr, trueStr)
    0x43: "input2text",      # (ref a, ref b, title, help, cap1, cap2)
    0x44: "input2hexnum",    # (ref hexstr, ref int, title, help, ...)
    0x45: "input2hex",       # (ref a, ref b, title, cap, c1, c2, mn1, mx1, mn2, mx2)
    0x46: "inputint",        # (ref n, title, range, min, max)
    # display statements
    0x48: "text",            # text(row, col, str)
    0x49: "textout",         # textout(str, row, col)
    0x4a: "ftextout",        # ftextout(str, row, col, flagA, flagB)
    0x4b: "digitalout",      # digitalout(val, row, col, onText, offText)
    0x4c: "analogout",       # analogout(val, row, col, min, max, wlo, whi, fmt)
    0x4d: "multianalogout",  # analogout's range tail, repeated per series
    0x4e: "hexdump",         # hexdump(adrstr, count, row, col)
    # boxes, views, PC-side files
    0x52: "messagebox",
    0x54: "userboxopen", 0x55: "userboxclose", 0x56: "userboxftextout",
    0x5b: "callwin",
    0x5c: "viewopen", 0x5d: "viewclose",
    0x79: "fileopen", 0x7a: "fileclose",
    0x7b: "filewrite", 0x7c: "fileread",
    # EDIABAS bridge
    0x60: "INPAapiInit", 0x61: "INPAapiEnd",
    0x62: "INPAapiJob",             # (sgbd, job, arg, resultfilter)
    0x63: "INPAapiResultText",      # (ref, key, set, fmt)
    0x64: "INPAapiResultInt",       # (ref, key, set)
    0x65: "INPAapiResultSets",      # (ref)
    0x66: "INPAapiResultDigital",   # (ref, key, set)
    0x67: "INPAapiResultAnalog",    # (ref, key, set)
    # (key, set) into an internal buffer that GetBinaryDataString copies out
    0x68: "INPAapiResultBinary",
    0x69: "INPAapiCheckJobStatus",  # (status)
    0x6b: "INPAapiFsLesen", 0x6c: "INPAapiFsMode",
    # second-connection API (group SGBD), same shapes as INPAapi*
    0x6f: "INP1apiJob",             # (sgbd, job, arg, resultfilter)
    0x71: "INP1apiResultText", 0x72: "INP1apiResultInt",
    0x73: "INP1apiResultSets", 0x75: "INP1apiResultBinary",
    0x76: "INP1apiErrorCode", 0x77: "INP1apiErrorText",
    0x78: "GetBinaryDataString",    # (dst, src)
    # string arrays and structure buffers (BMW_STD.H helpers)
    0x8c: "StrArrayCreate", 0x8d: "StrArrayDestroy", 0x8e: "StrArrayWrite",
    0x8f: "StrArrayRead", 0x91: "StrArrayDelete",
    0x9a: "CreateStructure", 0x9b: "SetStructureMode",
    0x9c: "StructureByte", 0x9d: "StructureInt", 0x9e: "StructureLong",
    0x9f: "StructureString",
}

# Job-call builtins, one per API connection.
JOB_CALLS = {"INPAapiJob", "INP1apiJob"}


# binary operators (opcode 09)
BINOPS = {
    0x60: "add", 0x61: "sub", 0x62: "mul", 0x63: "div",
    0x64: "lt", 0x65: "gt", 0x66: "le", 0x67: "ge",
    0x68: "eq", 0x69: "ne",
    0x6a: "and", 0x6b: "or", 0x6c: "xor",
    0x6d: "neg", 0x6e: "not",
    0x6f: "band", 0x70: "bor", 0x71: "bxor",
}
_CMP = {"lt": "<", "gt": ">", "le": "<=", "ge": ">=", "eq": "==", "ne": "!="}

# local declarations (opcode 08)
_DECL_TYPES = {0x50: "bool", 0x51: "int", 0x52: "byte", 0x53: "long",
               0x54: "real", 0x55: "string"}

_INLINE_OPS = {0x21, 0x22, 0x24}      # LINE/ITEM: label inline until \n
_NEG = 0x6d                           # unary minus


def walk(data, lo, hi, pool, names=None):
    """Tokens of one proc body, with the unknown byte count.

    Each token has "at" (byte offset); jumps have "to" as a byte offset.
    `names` overrides the builtin names (coding dispatchers use the CDH table).
    """
    call_names = names if names is not None else BUILTINS
    toks, unknown = [], 0
    i = lo
    base = lo + 4               # dword 0 of the proc's own block
    while i < hi:
        start = i
        mark = len(toks)
        op = data[i]
        # State label token: %NAME \n <u32 state index> 0a
        if data[i:i + 1] == b"%":
            j = data.find(b"\n", i + 1, min(hi, i + 72))
            lbl = data[i:j] if j >= 0 else b""
            if (j >= 0 and lbl
                    and all(0x20 <= c < 0x7f for c in lbl)
                    and j + 5 < hi and data[j + 5] == 0x0a):
                toks.append({"op": "state", "name": lbl.decode("latin-1"),
                             "index": int.from_bytes(data[j + 1:j + 5],
                                                     "little"),
                             "at": i})
                i = j + 6
                continue
        if op in _INLINE_OPS and i + 6 <= hi:
            # op, u16, pad, u16 nr, caption \n, second \n, pad, u16 end-dword.
            # LINE's second string is its result-key list ("K1;K2").
            b =int.from_bytes(data[i + 4:i + 6], "little")
            j = data.find(b"\n", i + 6, min(hi, i + 220))
            if j >= 0:
                label = data[i + 6:j].decode("latin-1")
                j2 = data.find(b"\n", j + 1, min(hi, j + 260))
                second = data[j + 1:j2].decode("latin-1") if j2 >= 0 else ""
                if j2 >= 0 and j2 + 4 <= hi:
                    dwords = int.from_bytes(data[j2 + 2:j2 + 4], "little")
                    t = {"op": "ITEM" if op == 0x24 else "LINE",
                         "nr": b, "label": label, "dwords": dwords,
                         "at": start}
                    if second:
                        t["keys"] = second
                    toks.append(t)
                    i = j2 + 4
                    base = i    # jumps inside this body count from here
                    continue
        if i + 4 > hi:
            unknown += hi - i
            break
        b0, b1 = data[i], data[i + 1]
        u16 = int.from_bytes(data[i + 2:i + 4], "little")
        mid = int.from_bytes(data[i + 1:i + 3], "little")
        if b0 == 0x01 and b1 == 0x01:
            v = pool[u16] if u16 < len(pool) else ("?", u16)
            toks.append({"op": "const", "n": u16, "t": v[0], "v": v[1]})
        elif b0 == 0x01 and b1 in (0x00, 0x02, 0x03):
            # variable push: scope 0 global, 2/3 locals/params
            toks.append({"op": "var", "n": u16, "sc": b1})
        elif b0 == 0x03 and b1 in (0x00, 0x02, 0x03):
            # push through a reference param
            toks.append({"op": "var", "n": u16, "sc": b1, "ref": True})
        elif b0 == 0x06 and b1 in (0x00, 0x01, 0x02, 0x03):
            toks.append({"op": "store", "n": u16, "sc": b1})
        elif b0 == 0x07 and b1 in (0x00, 0x02, 0x03):
            # store through a reference param
            toks.append({"op": "store", "n": u16, "sc": b1, "ref": True})
        elif b0 == 0x08 and b1 in _DECL_TYPES and u16 == 0:
            # one per uninitialised local, at proc entry
            toks.append({"op": "decl", "type": _DECL_TYPES[b1]})
        elif b0 == 0x02:
            toks.append({"op": "procref", "kind": b1, "n": u16})
        elif b0 == 0x09:
            toks.append({"op": "binop", "n": mid, "name": BINOPS.get(mid)})
        elif b0 == 0x0a and b1 == 0x00:
            if not toks:
                # proc header: where the prologue/INIT block ends
                toks.append({"op": "block", "dwords": u16})
            else:
                # unconditional jump: while back edges, else skips
                toks.append({"op": "jump", "to": base + 4 * u16})
        elif b0 == 0x0b and b1 == 0x00:
            toks.append({"op": "jfalse", "to": base + 4 * u16})
        elif b0 == 0x0e and b1 == 0x00 and u16 == 0:
            toks.append({"op": "ret"})
        elif b0 == 0x0d and b1 == 0x00 and u16 == 0:
            toks.append({"op": "endproc"})
        elif b0 == 0x0d and b1 == 0x01:
            # import32 DLL call; the import table is per-file, so no names
            toks.append({"op": "dllcall", "n": u16})
        elif b0 == 0x05 and b1 == 0x00:
            toks.append({"op": "stmt", "n": u16})
        elif b0 == 0x0c and b1 == 0x80:
            toks.append({"op": "calluser", "n": u16})
        elif b0 == 0x0c and b1 == 0x81:
            toks.append({"op": "call", "n": u16,
                         "name": call_names.get(u16, f"builtin_{u16:02x}")})
        elif b0 == 0x0f:
            toks.append({"op": "frame"})
        else:
            toks.append({"op": "unk", "bytes": data[i:i + 4].hex()})
            unknown += 4
        for t in toks[mark:]:
            t.setdefault("at", start)
        i += 4
    return toks, unknown, hi - lo


# ---------------------------------------------------------------- calls -----

def calls_of(toks):
    """Group tokens into calls: frame opens an arg list, call closes it."""
    out, args, items = [], [], []
    current_item = None
    for t in toks:
        if t["op"] in ("ITEM", "LINE"):
            current_item = t
            items.append(t)
            args = []
        elif t["op"] == "frame":
            args = []
        elif t["op"] in ("const", "var", "procref"):
            args.append(t)
        elif t["op"] == "binop":
            # Apply unary minus to the constant just pushed (negative gauge
            # bounds); other binops are not evaluated.
            if t["n"] == _NEG and args and args[-1]["op"] == "const" \
                    and isinstance(args[-1].get("v"), (int, float)) \
                    and not isinstance(args[-1].get("v"), bool):
                args[-1] = dict(args[-1], v=-args[-1]["v"])
        elif t["op"] in ("call", "calluser"):
            out.append({"call": t.get("name", f"user_{t['n']}"),
                        "n": t["n"], "args": list(args),
                        "item": (current_item or {}).get("label")})
            args = []
    return out, items


# ------------------------------------------------------------ call args ----


def frame_of(toks, ci):
    """The tokens of the call at index ci, back to its frame."""
    lo = ci
    while lo > 0 and toks[lo - 1]["op"] != "frame":
        lo -= 1
    return toks[lo:ci]


def arg_positions(seg):
    """Split a call frame into positional arguments by simulating the stack."""
    st = []
    for t in seg:
        op = t["op"]
        if op in ("const", "var", "procref"):
            st.append([t])
        elif op == "binop":
            b = st.pop() if st else []
            a = st.pop() if st else []
            st.append(a + b + [t])
    return st


def arg_str(pos, k):
    """The literal string at positional argument k, or None if not a literal."""
    if k >= len(pos):
        return None
    for x in pos[k]:
        if x["op"] == "const" and x.get("t") == "s":
            return x["v"]
    return None


# INPAapiJob(sgbd, job, argument, result_filter)
JOB_ARG_JOB = 1
JOB_ARG_ARG = 2

# INPAapiFsMode(sgbd, mode, ?, ?, job): fault-memory reader; an empty job
# means FS_LESEN.
FSMODE_CALLS = {"INPAapiFsMode"}
FSMODE_ARG_JOB = 4
FSMODE_DEFAULT_JOB = "FS_LESEN"


# ---------------------------------------------------------------- fields ----


def screen_fields(toks, id2name=None):
    """One screen's title, jobs, lines and fields, read from its draw calls.

    Captions come from the nearest preceding text in the same LINE; units
    from a '[...]' caption or an _EINH-bound textout.
    """
    title = None
    jobs = []
    lines, cur_line = [], None
    fields = []
    bind = {}                 # var slot -> result key
    lastconst = {}            # var slot -> last stored literal
    last_caption = None       # (row, col, str)
    last_unit = None
    args = []
    pend_item = None

    def val(a):
        return a.get("v") if a["op"] in ("const",) else a

    def resolve_num(a):
        if a["op"] == "const" and a["t"] in ("i", "d"):
            return a["v"]
        if a["op"] == "var":
            lc = lastconst.get(a["n"])
            if lc is not None and isinstance(lc, (int, float)):
                return lc
        return None

    def expr_slot(seq):
        """The (scope, slot) a drawing call reads from (0 scratch, 2 global)."""
        for a in seq:
            if a["op"] == "var":
                return (2 if a.get("sc") == 2 else 0, a["n"])
        return None

    for t in toks:
        op = t["op"]
        if op == "LINE":
            cur_line = t["label"].strip() or None
            if cur_line:
                lines.append(cur_line)
            last_caption = last_unit = None
            args = []
        elif op == "frame":
            args = []
        elif op in ("const", "var", "procref"):
            args.append(t)
        elif op == "store":
            if args and args[-1]["op"] == "const" \
                    and t["n"] not in lastconst:
                lastconst[t["n"]] = args[-1]["v"]
        elif op in ("call", "calluser"):
            name = t.get("name", "")
            strs = [a["v"] for a in args if a["op"] == "const" and a["t"] == "s"]
            ints = [a["v"] for a in args if a["op"] == "const" and a["t"] == "i"]
            if name == "ftextout" and strs:
                # first row-1 ftextout is the title; later ones are captions
                if title is None and 1 in ints:
                    title = strs[0] or None
                elif strs[0].strip().rstrip(":").strip():
                    last_caption = strs[0].strip().rstrip(":").strip()
            if name in ("ftextout", "textout"):
                # a result var printed as text is a field
                slot = expr_slot(args)
                key = bind.get(slot)
                if key and not key.endswith("_EINH"):
                    f = {"kind": "text", "key": key,
                         "label": last_caption, "line": cur_line}
                    ir = [a["v"] for a in args
                          if a["op"] == "const" and a["t"] == "i"]
                    if len(ir) >= 2:
                        f["row"], f["col"] = ir[0], ir[1]
                    if not any(x.get("key") == key and x.get("kind") == "text"
                               for x in fields):
                        fields.append(f)
            elif name == "text":
                s =strs[0] if strs else ""
                if s.startswith("[") or (args and args[0]["op"] == "const"
                                         and args[0]["t"] == "s"
                                         and s.startswith("[")):
                    last_unit = s.strip("[]").strip()
                elif "[" in s and s.endswith("]"):
                    last_unit = s[s.index("[") + 1:-1].strip()
                elif s.strip():
                    last_caption = s.strip()
                # unit read live from an _EINH-bound variable
                slot = expr_slot(args)
                if slot is not None and bind.get(slot, "").endswith("_EINH"):
                    last_unit = {"fromKey": bind[slot]}
            elif name in JOB_CALLS:
                if strs:
                    jobs.append(strs[0])
            elif name in ("INPAapiResultText", "INPAapiResultAnalog",
                          "INPAapiResultDigital"):
                # the ref's kind is the destination scope: 0 scratch, 2 global
                ref = next((a for a in args if a["op"] == "procref"
                            and a["kind"] in (0, 2)), None)
                # INPAapiResult*(ref, KEY, index, default)
                key = arg_str(arg_positions(args), 1)
                if ref is not None and key:
                    bind[(2 if ref["kind"] == 2 else 0, ref["n"])] = key
            elif name == "analogout":
                slot = expr_slot(args)
                key = bind.get(slot)
                f ={"kind": "analog", "key": key,
                     "label": last_caption, "line": cur_line}
                ir = [a for a in args if a["op"] == "const" and a["t"] == "i"]
                if len(ir) >= 2:
                    f["row"], f["col"] = ir[0]["v"], ir[1]["v"]
                # numbers after row/col; a var resolves to its first stored constant
                seen_ints = 0
                rng = []
                for a in args:
                    if a["op"] == "const" and a["t"] == "i":
                        seen_ints += 1
                        continue
                    if seen_ints < 2:
                        continue
                    v = resolve_num(a)
                    if v is not None:
                        rng.append(v)
                if len(rng) >= 2:
                    f["min"], f["max"] = rng[0], rng[1]
                if strs:
                    f["fmt"] = strs[-1]
                if isinstance(last_unit, dict):
                    f["unitKey"] = last_unit["fromKey"]
                elif last_unit:
                    f["unit"] = last_unit
                if key:
                    fields.append(f)
            elif name == "digitalout":
                slot = expr_slot(args)
                key = bind.get(slot)
                ir = [a["v"] for a in args if a["op"] == "const" and a["t"] == "i"]
                f = {"kind": "digital", "key": key,
                     "label": last_caption, "line": cur_line}
                if len(ir) >= 2:
                    f["row"], f["col"] = ir[0], ir[1]
                if len(strs) >= 2:
                    f["on"], f["off"] = strs[-2].strip(), strs[-1].strip()
                if key:
                    fields.append(f)
            elif op == "calluser":
                # per-ECU helper shaped (KEY, row, col, [on, off])
                key = arg_str(arg_positions(args), 0)
                if key and len(ints) >= 2:
                    f = {"kind": "digital" if len(strs) >= 3 else "analog",
                         "key": key, "label": last_caption, "line": cur_line,
                         "row": ints[0], "col": ints[1], "helper": t["n"]}
                    on_off = [s for s in strs if s != key]
                    if len(on_off) >= 2:
                        f["on"], f["off"] = on_off[0].strip(), on_off[1].strip()
                    if isinstance(last_unit, dict):
                        f["unitKey"] = last_unit["fromKey"]
                    elif last_unit:
                        f["unit"] = last_unit
                    fields.append(f)
            if name in ("analogout", "digitalout") or op == "calluser":
                lastconst.clear()
            args = []
    # A LINE's key list pairs with its comma-split caption; build fields from
    # that, then merge in what the calls found, by key.
    bykey = {f["key"]: f for f in fields if f.get("key")}
    line_fields = []
    for t in toks:
        if t.get("op") != "LINE" or not t.get("keys"):
            continue
        caps = [c.strip() for c in (t.get("label") or "").split(",")]
        keys = [k.strip() for k in re.split(r"[;,]", t["keys"]) if k.strip()]
        for idx, k in enumerate(keys):
            f = dict(bykey.get(k) or {"kind": "analog", "key": k})
            if not f.get("label"):
                f["label"] = caps[idx] if idx < len(caps) and caps[idx]                     else (caps[0] if caps and caps[0] else None)
            f["line"] = (t.get("label") or "").strip() or None
            line_fields.append(f)
    if line_fields:
        seen = {f["key"] for f in line_fields}
        line_fields += [f for f in fields
                        if f.get("key") and f["key"] not in seen]
        fields = line_fields
    # drop labels shared by several text fields (loop-generated captions)
    from collections import Counter
    lab_n = Counter(f.get("label") for f in fields
                    if f.get("kind") == "text" and f.get("label"))
    for f in fields:
        if f.get("kind") == "text" and lab_n.get(f.get("label"), 0) > 1:
            f["label"] = None
    return {"title": title, "jobs": jobs, "lines": lines, "fields": fields}


def decompile(ecu):
    """Every screen and menu of one ECU, fully decoded."""
    data, ps, pool, decls = load(ecu)
    # Files with inline strings have no pool but still decode.
    if not decls:
        return None
    id2name = {}
    for off, typ, name, pid in decls:
        id2name[(typ, pid)] = name
    screens, menus = {}, {}
    cov_unk = cov_len = 0
    for k, (off, typ, name, pid) in enumerate(decls):
        lo = body_start(data, off, name)
        # the last proc runs to the pool, or to end of code without one
        hi = decls[k + 1][0] if k + 1 < len(decls) else (
            ps if ps is not None else code_end(data, None))
        toks, unk, ln = walk(data, lo, hi, pool)
        cov_unk += unk
        cov_len += ln
        if typ == "screen":
            scr = screen_fields(toks)
            scr["id"] = pid
            scr["coverage"] = round(100 * (1 - unk / ln), 1) if ln else 100.0
            screens[name] = scr
        elif typ == "menu":
            cs, items = calls_of(toks)
            ent = []
            for c in cs:
                if c["call"] not in ("setscreen", "setmenu"):
                    continue
                ref = next((a for a in c["args"] if a["op"] == "procref"), None)
                if ref is None:
                    continue
                tgt = id2name.get(("screen" if ref["kind"] == 0x40 else "menu",
                                   ref["n"]))
                if c["item"] is None or not tgt:
                    continue
                if c["call"] == "setscreen":
                    ent.append({"label": c["item"].strip(), "target": tgt})
                else:
                    # the item also switches the softkey menu
                    for e in reversed(ent):
                        if e["label"] == c["item"].strip():
                            e["menu"] = tgt
                            break
                    else:
                        ent.append({"label": c["item"].strip(), "menu": tgt})
            menus[name] = ent
    return {"ecu": ecu, "screens": screens, "menus": menus,
            "coverage": round(100 * (1 - cov_unk / cov_len), 1)
            if cov_len else 0.0}


# ---------------------------------------------------------------- main ------

def code_end(data, ps):
    """Where proc code ends: at the "Global Data" metadata, before the pool."""
    end = ps if ps else len(data)
    m = data.find(b"\x11Global Data\x0a", 0, end)
    return m if m >= 0 else end


def load(ecu):
    path = L1.ipo_path(ecu)
    data = open(path, "rb").read()
    ps, pool = find_pool(data)
    ce = code_end(data, ps)
    decls = find_decls(data, ce)
    return data, ps, pool, decls


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if "--corpus" in sys.argv:
        files = L1.ipo_paths()
        ok = bad = 0
        tot_unk = tot_len = 0
        for p in files:
            data = open(p, "rb").read()
            ps, pool = find_pool(data)
            # a file without a pool still decodes
            end = ps if ps is not None else code_end(data, None)
            decls = find_decls(data, end)
            if len(decls) < 3:
                bad += 1
                continue
            ok += 1
            for k, (off, typ, name, pid) in enumerate(decls):
                lo = body_start(data, off, name)
                hi = decls[k + 1][0] if k + 1 < len(decls) else end
                _, unk, ln = walk(data, lo, hi, pool)
                tot_unk += unk
                tot_len += ln
        print(f"{ok} files decompiled, {bad} failed")
        if tot_len:
            print(f"code coverage: {100*(1-tot_unk/tot_len):.1f}% "
                  f"({tot_unk} unknown of {tot_len} bytes)")
        return 0

    if not args:
        print(__doc__)
        return 0
    # --cdh names calls from the coding host table (ipo_cdh.CDH_SLOTS)
    cdh_names = None
    if "--cdh" in sys.argv:
        import ipo_cdh
        cdh_names = {op: row[0] for op, row in ipo_cdh.CDH_SLOTS.items()}

    ecu = args[0]
    data, ps, pool, decls = load(ecu)
    print(f"{ecu}: pool at {ps} ({len(pool)} entries), {len(decls)} procs")
    if len(args) > 1:
        want = args[1]
        for k, (off, typ, name, pid) in enumerate(decls):
            if name != want:
                continue
            lo = body_start(data, off, name)
            hi = decls[k + 1][0] if k + 1 < len(decls) else (
                ps if ps is not None else code_end(data, None))
            toks, unk, ln = walk(data, lo, hi, pool, cdh_names)
            print(f"\n{typ} {name} (id {pid}) {off}..{hi} "
                  f"unknown {unk}/{ln} bytes")
            for t in toks:
                print("  ", t)
            break
        return 0
    for k, (off, typ, name, pid) in enumerate(decls):
        lo = body_start(data, off, name)
        hi = decls[k + 1][0] if k + 1 < len(decls) else (
            ps if ps is not None else code_end(data, None))
        toks, unk, ln = walk(data, lo, hi, pool)
        cs, items = calls_of(toks)
        print(f"  {typ:6} {name:26} id {pid:3}  {len(cs):3} calls  "
              f"{len(items):2} items/lines  unk {unk}/{ln}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
