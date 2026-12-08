"""Screens, derived by executing each one: what it drew, and its dialogs.

Each screen runs from a copy of inpainit's state, once against a healthy host
and once against a failing host for its error arm.
"""

import re

import ipo_disasm as D
import ipo_vm as V

from . import vmpool
from .hosts import OkHost, FailHost
from .jobclass import is_write
from .menus import _variant_slots

# the VM's gauge-band names -> the renderer's (the green band)
_RENAME = {"warnLo": "okMin", "warnHi": "okMax"}

# softkey help printed as screen text: "< F4 >  Error memory"
_SOFTKEY = re.compile(r"^<\s*(?:(Shift)\s*>\s*\+\s*<\s*)?F(\d+)\s*>\s+(.{2,44})$")

# INPA's standard softkey captions, never a menu key's own
_SK_CHROME = re.compile(r"^(Print(\s*screen)?|Back|Exit|End|Ende|Zur(ü|ue)ck|"
                        r"Select|Deselect|Auswahl|Abwahl|Druck(en)?|"
                        r"Bildschirmdruck|Change\s+Editor|Gesamt)$", re.I)

# text starting with a softkey marker is key help, dropped from the lines
_SK_LEGEND = re.compile(r"^<\s*(?:Shift\s*>\s*\+\s*<\s*)?F\s*\d+\s*>")


def _lines(raw):
    """The VM's lines in the renderer's vocabulary (caption, not label)."""
    out = []
    for ln in raw:
        els = [{_RENAME.get(k, k): v for k, v in e.items() if v is not None}
               for e in (ln.get("elements") or [])
               # drop softkey help and empty text
               if not (e.get("t") == "text"
                       and _SK_LEGEND.match(str(e.get("s") or "")))
               and not (e.get("t") == "text" and not str(e.get("s") or "").strip()
                        and e.get("key") is None)]
        if not els and not ln.get("label"):
            continue
        d = {"elements": els}
        if ln.get("label"):
            d["caption"] = ln["label"]
        # the component key an actuator line drives, as a list
        if ln.get("keys"):
            k = ln["keys"]
            d["keys"] = k if isinstance(k, list) else [str(k)]
        # the job argument that filled this line
        if ln.get("jobArg") is not None:
            d["jobArg"] = ln["jobArg"]
        out.append(d)
    return out


def _base(key):
    """A result key without its _WERT/_EINH/_TEXT/_EINHEIT suffix."""
    u = key.upper()
    for suf in ("_WERT", "_EINH", "_TEXT", "_EINHEIT"):
        if u.endswith(suf):
            return key[: -len(suf)]
    return key


def _is_unit(key):
    return bool(key) and key.upper().endswith(("_EINH", "_EINHEIT"))


def _fold_drawn_units(lines):
    """Move a unit drawn on another line (a column header) onto its readings."""
    # base -> [(line index, reading element)]
    hosts = {}
    for li, ln in enumerate(lines):
        for el in ln.get("elements", []):
            k = el.get("key")
            if k and not _is_unit(k):
                hosts.setdefault(_base(k), []).append((li, el))
    for li, ln in enumerate(lines):
        keep = []
        for el in ln.get("elements", []):
            k = el.get("key")
            cross = [e for (hl, e) in hosts.get(_base(k), []) if hl != li] \
                if _is_unit(k) else []
            if cross:
                for h in cross:
                    h.setdefault("unit", k)
                continue
            keep.append(el)
        ln["elements"] = keep
    return lines


def _pair_units(lines, reads, predicate_reads=None, fault=False):
    """Fold read-but-undrawn keys back in: units onto their value, other reads
    as extra value rows (skipping comparison-only reads, grids and fault lists)."""
    predicate_reads = predicate_reads or set()
    drawn = {}                       # base name -> the value element drawing it
    have = set()                     # every key already on a line
    for ln in lines:
        for el in ln.get("elements", []):
            for k in el.get("also") or ():
                have.add(k)
            k = el.get("key")
            if not k:
                continue
            have.add(k)
            drawn.setdefault(_base(k), el)

    # a grid (lines with differing jobArgs) already draws every column
    grid = len({ln.get("jobArg") for ln in lines
                if ln.get("jobArg") is not None}) > 1

    extra = []
    for k in reads:
        if k in have:
            continue
        have.add(k)
        if k.upper().endswith(("_EINH", "_EINHEIT")):
            host = drawn.get(_base(k))
            if host is not None:
                host["unit"] = k
                continue
        if grid:
            continue
        if k in predicate_reads:
            continue
        if fault:
            continue
        extra.append({"key": k})
    if extra:
        lines.append({"elements": extra})
    # `also` is internal; do not ship it
    for ln in lines:
        for el in ln.get("elements", []):
            el.pop("also", None)
    return lines


def _global_behind(toks, at, local):
    """The global slot a local was last converted from, before toks[at]."""
    for j in range(at - 1, -1, -1):
        t = toks[j]
        if t["op"] == "ITEM":
            break
        if t["op"] == "var" and t.get("sc", 0) == 0:
            nxt = toks[j + 1] if j + 1 < len(toks) else None
            if nxt and nxt["op"] == "procref":
                return t["n"]
    return None


def _arg_slots(toks):
    """{(job, "") -> global slot} for jobs whose argument is a variable a menu
    key set, directly or through a converted local."""
    out = {}
    for i, t in enumerate(toks):
        if t.get("op") != "call" or t.get("name") not in D.JOB_CALLS:
            continue
        pos = D.arg_positions(D.frame_of(toks, i))
        jname = D.arg_str(pos, D.JOB_ARG_JOB)
        if not jname:
            continue
        arg = D.arg_str(pos, D.JOB_ARG_ARG)
        if arg is not None and not arg.strip():
            arg = None
        if arg is not None or D.JOB_ARG_ARG >= len(pos):
            continue                       # literal argument, or none
        arg_expr = pos[D.JOB_ARG_ARG]
        if not any(x["op"] == "var" for x in arg_expr):
            continue
        slot = next((x["n"] for x in arg_expr
                     if x["op"] == "var" and x.get("sc", 0) == 0), None)
        if slot is None:
            loc = next((x["n"] for x in arg_expr
                        if x["op"] == "var" and x.get("sc", 0) != 0), None)
            if loc is not None:
                slot = _global_behind(toks, i, loc)
        out.setdefault((jname, ""), slot)
    return out


def _jobs(emissions, toks=None):
    """The jobs a screen ran, deduped, with write and argFromMenu/argSlot flags."""
    arg_slots = _arg_slots(toks or [])
    seen, out = set(), []
    for j in emissions.jobs:
        name = j.get("job")
        if not name:
            continue
        key = (name, j.get("arg") or "")
        if key in seen:
            continue
        seen.add(key)
        d = {"name": name}
        # a menu-fed argument replaces the offline value
        from_menu = (name, "") in arg_slots
        if j.get("arg") and not from_menu:
            d["arg"] = j["arg"]
        if is_write(name):
            d["write"] = True
        if from_menu:
            d["argFromMenu"] = True
            if arg_slots[(name, "")] is not None:
                d["argSlot"] = arg_slots[(name, "")]
        out.append(d)
    return out


def _dialogs(emissions):
    """Message boxes with a title."""
    return [m for m in emissions.messages if m.get("title")]


def _softkeys(toks):
    """{nr: [caption, shifted]} from every softkey-help string in the proc.

    A shifted key maps to nr+10; first wins.
    """
    out = {}
    for t in toks:
        if t.get("op") != "const" or t.get("t") != "s":
            continue
        s = str(t.get("v", "")).strip()
        if not _SOFTKEY.match(s):
            continue
        # one line may hold several keys; split on each marker
        parts = re.split(r"<\s*((?:Shift\s*>\s*\+\s*<\s*)?)F\s*(\d+)\s*>", s)
        for i in range(1, len(parts) - 2, 3):
            shifted = bool(parts[i])
            cap = parts[i + 2].strip()
            if len(cap) < 2 or _SK_CHROME.match(cap):
                continue
            nr = int(parts[i + 1]) + (10 if shifted else 0)
            out.setdefault(str(nr), [cap, shifted])
    return out


def _lift_title(lines):
    """Remove and return the first row-1 literal as the title, if the first
    row-1 draw is text."""
    for li, ln in enumerate(lines):
        for i, el in enumerate(ln.get("elements", [])):
            if el.get("row") != 1:
                continue
            if el.get("t") == "text" and str(el.get("s") or "").strip():
                title = str(el["s"]).strip()
                del ln["elements"][i]
                if not ln["elements"] and not ln.get("caption"):
                    del lines[li]
                return title
            return None
    return None


def _screen_variant_bindings(proto, name, variant_slots):
    """[None, (slot, value), ...]: the default run plus each variant value and
    coding-present flag the screen gates on."""
    toks = proto.procs.get(name) or []
    idx = {t["at"]: i for i, t in enumerate(toks) if "at" in t}
    seen, out = set(), [None]
    for j in range(len(toks) - 2):
        a, b, c = toks[j], toks[j + 1], toks[j + 2]
        if a["op"] != "var" or c.get("op") != "binop" or c.get("name") != "eq":
            continue
        # a variant switch
        if (a["n"] in variant_slots and b["op"] == "const"
                and isinstance(b.get("v"), str) and b["v"]):
            key = (a["n"], b["v"])
            if key not in seen:
                seen.add(key)
                out.append(key)
        # a coding-present gate: `flag == 1` guarding an INPAapiResultBinary
        elif (b["op"] == "const" and b.get("v") == 1):
            jf = next((toks[k] for k in range(j + 2, min(j + 6, len(toks)))
                       if toks[k].get("op") == "jfalse"), None)
            end = idx.get(jf["to"]) if jf else None
            if end and any(toks[k].get("op") == "call"
                           and toks[k].get("name") == "INPAapiResultBinary"
                           for k in range(j, min(end, len(toks)))):
                key = (a["n"], 1)
                if key not in seen:
                    seen.add(key)
                    out.append(key)
    return out


def _ndrawn(em):
    """How many keyed readings a run drew."""
    return sum(1 for ln in em.lines for e in (ln.get("elements") or [])
               if e.get("t") in ("value", "gauge", "lamp") and e.get("key"))


def _union_jobs(runs, toks=None):
    """The jobs across every variant arm, deduped by (name, arg), order kept."""
    merged = V.Emissions()
    seen = set()
    for em in runs:
        for j in em.jobs:
            k = (j.get("job"), j.get("arg") or "")
            if k in seen:
                continue
            seen.add(k)
            merged.jobs.append(j)
    return _jobs(merged, toks)


def _union_lines(runs, base):
    """The base arm's lines plus, on one extra line, readings only other arms drew."""
    lines = _lines(base.lines)
    have = {e.get("key") for ln in lines for e in ln["elements"]
            if e.get("key")}
    extra = []
    for em in runs:
        if em is base:
            continue
        for ln in em.lines:
            for e in ln.get("elements") or []:
                k = e.get("key")
                if not k or k in have or e.get("t") not in (
                        "value", "gauge", "lamp"):
                    continue
                have.add(k)
                extra.append({_RENAME.get(kk, kk): vv
                              for kk, vv in e.items() if vv is not None})
    if extra:
        lines.append({"elements": extra})
    return lines


def _one_screen(proto, name, base_ok, base_fail, budget, variant_slots=None):
    """Derive a single screen, or None if it draws and says nothing."""
    bindings = _screen_variant_bindings(proto, name, variant_slots or {})
    # presence gates apply alongside every variant arm
    gates = [bd for bd in bindings if bd is not None and bd[1] == 1]
    arms = [bd for bd in bindings if bd not in gates]
    try:
        runs = []
        for bd in arms:
            vm = vmpool.fresh(proto, OkHost(), base_ok, budget)
            if bd is not None:
                vm.globals[bd[0]] = bd[1]
            for g in gates:
                vm.globals[g[0]] = g[1]
            runs.append(vm.run(name))
        fail = vmpool.fresh(proto, FailHost(), base_fail, budget).run(name)
    except Exception:                                          # noqa: BLE001
        return None

    # the arm that drew the most sets the layout
    ok = max(runs, key=_ndrawn)
    # a fault-list screen's read fields are not value rows
    fault = any((j.get("job") or "").upper().startswith(("FS_", "IS_", "HS_"))
                and (j.get("job") or "").upper().endswith("LESEN")
                for j in ok.jobs)
    lines = _pair_units(_fold_drawn_units(_union_lines(runs, ok)),
                        ok.reads, ok.predicate_reads, fault)
    # no job and no read: drawn values are script variables, keep captions only
    if not ok.reads and not ok.jobs:
        for ln in lines:
            ln["elements"] = [el for el in ln.get("elements", [])
                              if el.get("t") != "value"]
    title = ok.title or _lift_title(lines)
    ok_msgs = _dialogs(ok)
    seen = {(m.get("title"), m.get("body")) for m in ok_msgs}
    err_msgs = [m for m in _dialogs(fail)
                if (m.get("title"), m.get("body")) not in seen]
    # ship the fail-arm lines when they differ
    err_lines = _lines(fail.lines)
    if err_lines == lines:
        err_lines = None

    # keep a screen that drew only its softkey legend
    drew_legend = any(e.get("t") == "text"
                      and _SK_LEGEND.match(str(e.get("s") or ""))
                      for ln in ok.lines for e in (ln.get("elements") or []))
    if not lines and not ok_msgs and not err_msgs and not drew_legend:
        return None

    scr = {"lines": lines, "jobs": _union_jobs(runs, proto.procs.get(name))}
    if title:
        scr["title"] = title
    if ok_msgs:
        scr["messages"] = ok_msgs
    if err_msgs:
        scr["errorMessages"] = err_msgs
    if err_lines:
        scr["errorLines"] = err_lines
    return scr


def state_entry_screens(proto, budget=20000):
    """{state proc -> the screen it opens when run}."""
    out = {}
    for (_off, typ, name, _pid) in proto.decls:
        if typ != "state":
            continue
        try:
            em = vmpool.fresh(proto, OkHost(), budget=budget).run(name)
        except Exception:                                     # noqa: BLE001
            continue
        if em.screen:
            out[name] = em.screen
    return out


def _picker_jobs(proto, budget):
    """{screen -> togglelist job} for screens a picker machine parks on."""
    out = {}
    for (_off, typ, name, _pid) in proto.decls:
        if typ != "state":
            continue
        tj = V._toggle_job(proto.procs.get(name) or [])
        if not tj:
            continue
        try:
            em = vmpool.fresh(proto, OkHost(), budget=budget).run(name)
        except Exception:                                     # noqa: BLE001
            continue
        if em.screen:
            out[em.screen] = tj["job"]
    return out


def build(proto, budget=20000):
    """{screen name -> screen} for one ECU."""
    base_ok = vmpool.init_state(proto, OkHost(), budget)
    base_fail = vmpool.init_state(proto, FailHost(), budget)
    pickers = _picker_jobs(proto, budget)
    variant_slots = _variant_slots(proto)
    out = {}
    for (_off, typ, name, _pid) in proto.decls:
        if typ != "screen":
            continue
        scr = _one_screen(proto, name, base_ok, base_fail, budget,
                          variant_slots)
        if scr is None and name in pickers:
            scr = {"lines": [], "jobs": []}   # a picker draws via its rows
        if scr is None:
            continue
        if name in pickers and not scr.get("jobs"):
            scr["pickJob"] = pickers[name]
        sk = _softkeys(proto.procs.get(name) or [])
        if sk:
            scr["softkeys"] = sk
        out[name] = scr
    return out
