"""Menus and their items, derived by executing the .IPO.

Each menu is run once per candidate VARIANTE and the arms are unioned; other
runtime-gated targets are left for the app to resolve at keypress.
"""

import ipo_disasm as D

from . import jobclass, stateforms, vmpool
from .hosts import OkHost

# Builtin opcodes that make a key a PC action rather than an ECU one:
_FILEOPEN = 0x79       # fileopen(path, mode); writes only in "w"/"a"
_FILEWRITE = 0x7b
_PRINTFILE = 0x18
_VIEWOPEN = 0x5c       # viewopen(file, title): displays a file
_SCRIPTCHANGE = 0x0f   # loads a different .IPO
_CALLWIN = 0x5b        # launches an external program
_SHOWS = "userboxftextout"                    # draws what a job returned
_JOB_OPS = (0x62, 0x6f)                       # INPAapiJob / INP1apiJob
_FSREAD = ("INPAapiFsLesen",)                 # fault-memory reader
_INPUT_DIALOGS = (0x3f, 0x43, 0x44, 0x46)

# item fields the app reads; empties are dropped
_ITEM_FIELDS = ("label", "screen", "menu", "action", "job", "jobArg", "shift",
                "stateScreen", "stateJob", "stateEnter", "writeJob",
                "stateForm", "stateEdit", "stateCopy", "localSet",
                "appTool", "fileAction", "_sel", "prompt")


def _clean_item(it):
    """One menu item, only the fields the app reads."""
    out = {"nr": it["nr"]}
    for k in _ITEM_FIELDS:
        if it.get(k):
            out[k] = it[k]
    return out


def _variant_slots(vm):
    """{global slot -> [strings]} for slots menus compare against two or more
    string literals (variant switches), in source order."""
    slots = {}
    for (_off, typ, name, _pid) in vm.decls:
        if typ != "menu":
            continue
        toks = vm.procs.get(name) or []
        for j in range(len(toks) - 2):
            a, b, c = toks[j], toks[j + 1], toks[j + 2]
            if (a["op"] == "var" and b["op"] == "const"
                    and isinstance(b.get("v"), str) and b["v"]
                    and c["op"] == "binop" and c.get("name") == "eq"):
                seen = slots.setdefault(a["n"], [])
                if b["v"] not in seen:
                    seen.append(b["v"])
    return {slot: vals for slot, vals in slots.items() if len(vals) >= 2}


def _eq_operands(toks, i):
    """The ((scope, slot), string literal) the `eq` at index i compares."""
    if i < 2:
        return None, None
    slot = lit = None
    for x in (toks[i - 2], toks[i - 1]):
        if x.get("op") == "var":
            slot = (x.get("sc", 0), x["n"])
        elif x.get("op") == "const" and isinstance(x.get("v"), str):
            lit = x["v"]
    return slot, lit


def _variant_guard(toks, at, vslots):
    """The variant names guarding the arm that contains the setnav at `at`.

    Reads the condition before the innermost jfalse; only `eq` against a
    variant slot counts. An else (fallthrough) arm returns [].
    """
    names, seen_jfalse = [], False
    lo = max(0, at - 60)
    window = toks[lo:at]
    for j in range(len(window) - 1, -1, -1):
        op = window[j].get("op")
        if op == "jump" and not seen_jfalse:
            return []
        if op == "jfalse" and not seen_jfalse:
            seen_jfalse = True
            continue
        if not seen_jfalse:
            continue
        if op in ("jump", "jfalse", "ITEM"):
            break
        if op == "call":
            break
        if op == "binop" and window[j].get("name") == "eq":
            slot, lit = _eq_operands(window, j)
            if lit and slot and slot[0] == 0 and slot[1] in vslots \
                    and lit not in names:
                names.append(lit)
    return list(reversed(names))


def _nav_targets(proto, toks, start, end, vslots):
    """[(kind, target, guard)] for each setscreen/setmenu in [start, end).

    kind is 'screen' or 'menu'; guard is the arm's variant names, [] if ungated.
    """
    out = []
    for i in range(start, end):
        t = toks[i]
        if t.get("op") != "call":
            continue
        nm = t.get("name")
        if nm not in ("setscreen", "setmenu"):
            continue
        ref = ref_at = None
        for b in range(i - 1, max(start, i - 8) - 1, -1):
            if toks[b].get("op") == "procref":
                ref, ref_at = toks[b]["n"], b
                break
            if toks[b].get("op") == "call":
                break
        if ref is None:
            continue
        kind = "screen" if nm == "setscreen" else "menu"
        tgt = proto.byid.get((kind, ref))
        if tgt:
            # anchor the guard on the procref, not the later call
            out.append((kind, tgt, _variant_guard(toks, ref_at, vslots)))
    return out


def _attach_variant_nav(proto, name, merged, vslots):
    """Fill each item's screen/menu targets and per-variant maps.

    Sets `screen`/`menu` (first target), `screenAlts`/`menuAlts` (the others)
    and `screenFor`/`menuFor` ({target: [variant, ...]}).
    """
    toks = proto.procs.get(name) or []
    marks = [(k, t.get("nr")) for k, t in enumerate(toks)
             if t["op"] == "ITEM" and t.get("nr") is not None]
    for idx, (k, nr) in enumerate(marks):
        if nr not in merged:
            continue
        end = marks[idx + 1][0] if idx + 1 < len(marks) else len(toks)
        navs = _nav_targets(proto, toks, k + 1, end, vslots)
        it = merged[nr]
        for slot in ("screen", "menu"):
            arms = [(tgt, guard) for s, tgt, guard in navs if s == slot]
            if not arms:
                continue
            order = []
            formap = {}
            for tgt, guard in arms:
                if tgt not in order:
                    order.append(tgt)
                for v in guard:
                    bucket = formap.setdefault(tgt, [])
                    if v not in bucket:
                        bucket.append(v)
            it[slot] = order[0]
            alts = [t for t in order[1:] if t != order[0]]
            if alts:
                it[slot + "Alts"] = alts
            else:
                it.pop(slot + "Alts", None)
            formap = {t: vs for t, vs in formap.items() if vs}
            if formap:
                it[slot + "For"] = formap
            else:
                it.pop(slot + "For", None)


def _merge_item(merged, item):
    """Fold a run's item into the accumulator; later runs only fill blanks."""
    nr = item.get("nr")
    if nr is None:
        return
    clean = _clean_item(item)
    if nr not in merged:
        merged[nr] = clean
    else:
        for k, v in clean.items():
            if v and not merged[nr].get(k):
                merged[nr][k] = v


def _explore_menu(proto, name, variant_slots, budget, base=None):
    """One menu's items, unioned across the default run and every variant."""
    merged = {}
    bindings = [None] + [(slot, val)
                         for slot, vals in variant_slots.items()
                         for val in vals]
    for binding in bindings:
        vm = vmpool.fresh(proto, OkHost(), base, budget)
        if binding is not None:
            vm.globals[binding[0]] = binding[1]
        try:
            em = vm.run(name)
        except Exception:                                      # noqa: BLE001
            continue
        for it in em.items:
            _merge_item(merged, it)
    return merged


# input dialogs (plus builtin_3f, by opcode); a prompt marks a picker
_INPUT_CALLS = {"input2text", "input2hexnum", "inputint"}


def _is_file_action(toks, lo, hi):
    """True when this item's body is a PC file operation, not an ECU function.

    Any job or fault-library call makes it an ECU key. Opening or writing a
    file makes it a file action; a view-only key is one only when it neither
    prompts nor draws.
    """
    has_mutate = has_view = has_ecu = has_input = has_draw = False
    for t in toks[lo:hi]:
        if t.get("op") != "call":
            continue
        nm = t.get("name")
        if nm in ("filewrite", "fileopen"):
            has_mutate = True
        elif nm == "viewopen":
            has_view = True
        elif nm in ("INPAapiJob", "INP1apiJob", "INPAapiJobData",
                    "INPAapiFsLesen", "INPAapiFsMode"):
            has_ecu = True
        elif nm in _INPUT_CALLS or t.get("n") == 0x3f:
            has_input = True
        elif nm in ("userboxftextout", "ftextout", "textout", "text",
                    "setitem", "analogout", "digitalout"):
            has_draw = True
    if has_ecu:
        return False
    if has_mutate:
        return True
    # a bare viewer; a draw makes it a status readout
    return has_view and not has_input and not has_draw


def _resolve_bodies(proto, name, merged, budget, base=None):
    """Run each item body as if its key were pressed, to fill its action."""
    toks = proto.procs.get(name) or []
    marks = [(k, t.get("nr"), t.get("label")) for k, t in enumerate(toks)
             if t["op"] == "ITEM" and t.get("nr") is not None]
    for idx, (k, nr, label) in enumerate(marks):
        # add items the straight run never reached
        if nr not in merged:
            merged[nr] = {"nr": nr}
            if label:
                merged[nr]["label"] = label
        end = marks[idx + 1][0] if idx + 1 < len(marks) else len(toks)
        cur = dict(merged[nr])
        try:
            vmpool.fresh(proto, OkHost(), base, budget) \
                .run_item(toks, k + 1, end, cur)
        except Exception:                                     # noqa: BLE001
            continue
        _merge_item(merged, cur)
        # a pure file operation is flagged and loses its job
        if _is_file_action(toks, k + 1, end):
            merged[nr]["fileAction"] = True
            merged[nr].pop("job", None)
            merged[nr].pop("jobArg", None)


def _frame_args(toks, k):
    """The constant args of the call at k, in push order (from its FRAME on)."""
    start = k
    for b in range(k - 1, max(0, k - 16) - 1, -1):
        if toks[b].get("op") == "frame":
            start = b
            break
    return [toks[j].get("v") for j in range(start + 1, k)
            if toks[j].get("op") == "const"]


def _setitem_labels(toks):
    """{nr: caption} from every setitem(nr, caption, enabled) call; first wins."""
    out = {}
    for k, t in enumerate(toks):
        if t.get("op") != "call" or t.get("name") != "setitem":
            continue
        args = _frame_args(toks, k)
        nr = next((x for x in args if isinstance(x, int)
                   and not isinstance(x, bool)), None)
        cap = next((x for x in args if isinstance(x, str) and x.strip()), None)
        if nr is not None and cap:
            out.setdefault(nr, cap)
    return out


def _menu_after(proto, toks, k):
    """The menu a setmenu within the next few tokens installs, or None."""
    for j in range(k, min(k + 12, len(toks))):
        if toks[j].get("op") == "call" and toks[j].get("name") == "setmenu":
            for b in range(j - 1, max(k, j - 6) - 1, -1):
                if toks[b].get("op") == "procref":
                    return proto.byid.get(("menu", toks[b]["n"]))
    return None


def _variant_probe(toks):
    """(job, key): the first job and result key inpainit reads, used to learn
    the variant."""
    job = key = None
    for i, t in enumerate(toks):
        if t.get("op") != "call":
            continue
        nm = t.get("name") or ""
        first_str = None
        for b in range(i - 1, max(0, i - 10) - 1, -1):
            v = toks[b].get("v") if toks[b].get("op") == "const" else None
            if isinstance(v, str) and v:
                first_str = v
                break
        if "Job" in nm and job is None:
            job = first_str
        elif "Result" in nm and key is None:
            key = first_str
    return job, key


def _root_variants(proto):
    """(roots, job, key): {root menu: [variants]} read statically from
    inpainit's `var == CONST` setmenu arms, plus the variant probe."""
    toks = proto.procs.get("inpainit") or []
    roots = {}
    for k in range(len(toks) - 2):
        a, b, c = toks[k], toks[k + 1], toks[k + 2]
        if (a.get("op") == "var" and b.get("op") == "const"
                and isinstance(b.get("v"), str) and b["v"]
                and c.get("op") == "binop" and c.get("name") == "eq"):
            menu = _menu_after(proto, toks, k)
            if menu:
                roots.setdefault(menu, [])
                if b["v"] not in roots[menu]:
                    roots[menu].append(b["v"])
    job, key = _variant_probe(toks) if roots else (None, None)
    return roots, job, key


def _entry(proto, budget):
    """(entry, root_variants, probe): the screen and root menu inpainit opens."""
    entry = {}
    root_variants, job, key = _root_variants(proto)
    if "inpainit" in proto.procs:
        try:
            em = vmpool.fresh(proto, OkHost(), budget=budget).run("inpainit")
            if em.screen:
                entry["screen"] = em.screen
            if em.menu:
                entry["menu"] = em.menu
        except Exception:                                     # noqa: BLE001
            pass
    # fully gated: take the root serving the most variants
    if "menu" not in entry and root_variants:
        entry["menu"] = max(root_variants, key=lambda m: len(root_variants[m]))
    # the run never reached setmenu: find it statically
    if "menu" not in entry:
        toks = proto.procs.get("inpainit") or []
        for k, t in enumerate(toks):
            if t.get("op") == "call" and t.get("name") == "setmenu":
                m = _menu_after(proto, toks, max(0, k - 6))
                if m:
                    entry["menu"] = m
                    break
    # no entry screen from the run: use the screen the root menu is drawn on
    if "screen" not in entry and entry.get("menu"):
        drawn = _menu_screens(proto).get(entry["menu"])
        if drawn:
            entry["screen"] = drawn
    probe = {"job": job, "key": key} if len(root_variants) > 1 else {}
    return entry, root_variants, probe


def _attach_state_forms(proto, menus):
    """Decode each state-entering item's machine into stateForm (write key),
    stateEdit (Change key) or stateCopy (Set-default key).

    Flags every persistent-write job writeJob so a keypress cannot fire it.
    """
    slot_field = stateforms.slot_captions(proto.procs)
    for name, menu in menus.items():
        copies = stateforms.item_copies(proto.procs.get(name) or [])
        for it in menu["items"]:
            if it.get("job") and jobclass.is_write(it["job"]):
                it["writeJob"] = True
            cp = copies.get(it.get("nr"))
            if cp and not it.get("job"):
                it["stateCopy"] = cp
            st = it.get("stateEnter")
            form = stateforms.state_proc(proto.procs[st]) if st in proto.procs \
                else None
            if not form:
                continue
            # the write key's argument slots, in send order
            if form.get("argOrder"):
                fields = [dict(slot_field.get(s, {"slot": s}), slot=s)
                          for s in form["argOrder"]]
                it["stateForm"] = {"fields": fields, "sep": form.get("sep", ";")}
            # a Change key only stages the buffer
            if not it.get("job") and form.get("fields"):
                it["stateEdit"] = {"fields": form["fields"]}


def _menu_screens(proto):
    """{menu name -> the screen its items are drawn on}.

    Pairs each setmenu with the setscreen just before it; a menu's own
    setscreen is only a fallback.
    """
    out = {}
    for (_off, typ, name, _pid) in proto.decls:
        if typ not in ("menu", "screen", "state"):
            continue
        toks = proto.procs.get(name) or []
        last_screen = None
        for i, t in enumerate(toks):
            if t.get("op") != "call":
                continue
            nm = t.get("name")
            if nm not in ("setscreen", "setmenu"):
                continue
            ref = None
            for b in range(i - 1, max(0, i - 8) - 1, -1):
                if toks[b].get("op") == "procref":
                    ref = toks[b]["n"]
                    break
                if toks[b].get("op") == "call":
                    break
            if ref is None:
                continue
            if nm == "setscreen":
                last_screen = proto.byid.get(("screen", ref))
            elif last_screen is not None:
                mn = proto.byid.get(("menu", ref))
                if mn:
                    out.setdefault(mn, last_screen)
    # fallback: a menu that draws its own screen
    for (_off, typ, name, _pid) in proto.decls:
        if typ != "menu" or name in out:
            continue
        toks = proto.procs.get(name) or []
        for i, t in enumerate(toks):
            if t.get("op") == "call" and t.get("name") == "setscreen":
                ref = next((toks[b]["n"] for b in range(i - 1, max(0, i - 8) - 1,
                            -1) if toks[b].get("op") == "procref"), None)
                sc = proto.byid.get(("screen", ref)) if ref is not None else None
                if sc:
                    out[name] = sc
                    break
    return out


def attach_softkey_labels(ir, proto):
    """Label menu items from the drawing screen's softkey captions.

    A shifted key's caption always wins; a plain key's only when longer.
    The replaced label is kept as `short`.
    """
    m2s = _menu_screens(proto)
    entry_screen = (ir.get("entry") or {}).get("screen")
    root = (ir.get("entry") or {}).get("menu")
    screens = ir.get("screens") or {}
    for mname, menu in (ir.get("menus") or {}).items():
        target = m2s.get(mname)
        if mname == root and entry_screen:
            target = entry_screen
        if not target or target not in screens:
            continue
        sk = screens[target].get("softkeys") or {}
        for it in menu["items"]:
            hit = sk.get(str(it.get("nr")))
            if not hit:
                continue
            cap, shifted = hit
            short = (it.get("label") or "").strip()
            if shifted or len(cap) > len(short):
                if short and short != cap and len(short) < len(cap):
                    it["short"] = short
                it["label"] = cap
            if shifted:
                it["shift"] = True


def attach_shift_pairs(ir):
    """Mark items 11..19 as shifted when their partner n-10 exists in the menu."""
    for menu in (ir.get("menus") or {}).values():
        nrs = {it.get("nr") for it in menu["items"]}
        for it in menu["items"]:
            n = it.get("nr")
            if it.get("shift") or not isinstance(n, int) or isinstance(n, bool):
                continue
            if 11 <= n <= 19 and (n - 10) in nrs:
                it["shift"] = True


def _item_slices(toks):
    """[(nr, start, end)]: each ITEM's body, bounded by the next ITEM."""
    marks = [(k, t.get("nr")) for k, t in enumerate(toks)
             if t["op"] == "ITEM" and t.get("nr") is not None]
    out = []
    for i, (k, nr) in enumerate(marks):
        end = marks[i + 1][0] if i + 1 < len(marks) else len(toks)
        out.append((nr, k, end))
    return out


def _fileopen_writes(toks, k):
    """True if the fileopen at k opens with mode 'w' or 'a'."""
    mode = D.arg_str(D.arg_positions(D.frame_of(toks, k)), 1)
    return bool(mode) and mode.strip().lower()[:1] in ("w", "a")


def _slice_prompts(toks, lo, hi):
    """The prompt strings of the input dialogs in [lo,hi), in call order."""
    out = []
    for j in range(lo, hi):
        t = toks[j]
        if t["op"] != "call" or t["n"] not in _INPUT_DIALOGS:
            continue
        seg = D.frame_of(toks, j)
        for x in seg:
            if x["op"] == "const" and x.get("t") == "s" \
                    and str(x.get("v", "")).strip() and x["v"] not in out:
                out.append(x["v"])
    return out


def _helper_writes_file(proto, toks, lo, hi, _depth=0, _seen=None):
    """True when a user func the body calls (up to 3 deep) writes/prints a file."""
    if proto is None or _depth > 3:
        return False
    if _seen is None:
        _seen = set()
    for j in range(lo, hi):
        t = toks[j]
        if t.get("op") != "calluser":
            continue
        fn = proto.byid.get(("func", t["n"]))
        if not fn or fn in _seen or fn not in proto.procs:
            continue
        _seen.add(fn)
        body = proto.procs[fn]
        for tt in body:
            if tt.get("op") == "call" and tt["n"] in (_FILEWRITE, _PRINTFILE):
                return True
        if _helper_writes_file(proto, body, 0, len(body), _depth + 1, _seen):
            return True
    return False


def _reaches_fault_lib(proto, toks, lo, hi, _depth=0, _seen=None):
    """True when the body, or a helper it calls, reaches the fault library
    (its file write is then only a log)."""
    if proto is None or _depth > 3:
        return False
    if _seen is None:
        _seen = set()
    for j in range(lo, hi):
        t = toks[j]
        if t.get("op") == "call" and "Fs" in (t.get("name") or "") \
                and ("Lesen" in t["name"] or "Mode" in t["name"]):
            return True
        if t.get("op") == "calluser":
            fn = proto.byid.get(("func", t["n"]))
            if not fn or fn in _seen or fn not in proto.procs:
                continue
            _seen.add(fn)
            if "Fs" in fn and ("Lesen" in fn or "Mode" in fn):
                return True
            body = proto.procs[fn]
            if _reaches_fault_lib(proto, body, 0, len(body), _depth + 1, _seen):
                return True
    return False


def _slice_pc_flags(toks, lo, hi, proto=None):
    """(fileAction, appTool, prompts) for one item body [lo,hi), from opcodes.

    A file action writes/prints/views a file without asking the ECU, or
    hands off to a file-writing helper. A prompt-and-view key is a picker.
    """
    calls = {toks[j]["n"] for j in range(lo, hi) if toks[j]["op"] == "call"}
    named = {toks[j].get("name") for j in range(lo, hi)
             if toks[j]["op"] == "call"}
    app_tool = bool(calls & {_SCRIPTCHANGE, _CALLWIN})
    prompts = _slice_prompts(toks, lo, hi)

    asks_ecu = bool(calls & set(_JOB_OPS)) or bool(named & set(_FSREAD))
    wrote = bool(calls & {_FILEWRITE, _PRINTFILE}) \
        or any(toks[j]["op"] == "call" and toks[j]["n"] == _FILEOPEN
               and _fileopen_writes(toks, j) for j in range(lo, hi))
    views = _VIEWOPEN in calls
    # a helper's write is an export unless it is a fault-read log
    helper_wrote = _helper_writes_file(proto, toks, lo, hi) \
        and not _reaches_fault_lib(proto, toks, lo, hi)
    if helper_wrote:
        return True, app_tool, prompts
    file_action = (wrote or views) and not asks_ecu \
        and not _reaches_fault_lib(proto, toks, lo, hi)
    # prompt-and-view is a picker
    if file_action and prompts and not wrote:
        file_action = False
    return file_action, app_tool, prompts


def _machine_file_action(proto, name):
    """True if state machine `name` writes a PC file and never shows a job result."""
    toks = proto.procs.get(name) or []
    calls = {t["n"] for t in toks if t["op"] == "call"}
    named = {t.get("name") for t in toks if t["op"] == "call"}
    writes = bool(calls & {_FILEOPEN, _FILEWRITE, _PRINTFILE})
    if not writes:
        return False
    # an ECU read counts only if its answer is shown
    shows = _SHOWS in named
    asks = shows and (bool(calls & set(_JOB_OPS)) or bool(named & set(_FSREAD)))
    return not asks


def _attach_pc_flags(proto, menus):
    """Flag items that drive INPA (appTool) or a PC file (fileAction), from the
    item body and any state machine it enters."""
    for name, menu in menus.items():
        toks = proto.procs.get(name) or []
        slices = {nr: (lo, hi) for nr, lo, hi in _item_slices(toks)}
        for it in menu["items"]:
            nr = it.get("nr")
            # a key that enters an export machine is a file action
            st = it.get("stateEnter")
            if st and _machine_file_action(proto, st):
                it["fileAction"] = True
            bounds = slices.get(nr)
            if bounds:
                fa, app, prompts = _slice_pc_flags(toks, bounds[0], bounds[1],
                                                   proto)
                if app:
                    it["appTool"] = True
                if prompts and "prompt" not in it:
                    it["prompt"] = prompts
                # flag only job-less items, unless a helper writes the file
                # (then drop the job)
                if fa:
                    hw = _helper_writes_file(proto, toks, bounds[0], bounds[1]) \
                        and not _reaches_fault_lib(proto, toks, bounds[0],
                                                   bounds[1])
                    if hw or not it.get("job"):
                        it["fileAction"] = True
                    if hw:
                        it.pop("job", None)
                        it.pop("jobArg", None)


def build(proto, budget=20000):
    """{entry, menus} for one ECU, or None if it has no menus."""
    variant_slots = _variant_slots(proto)
    base = vmpool.init_state(proto, OkHost(), budget)
    menus = {}
    for (_off, typ, name, _pid) in proto.decls:
        if typ != "menu":
            continue
        merged = _explore_menu(proto, name, variant_slots, budget, base)
        _resolve_bodies(proto, name, merged, budget, base)
        _attach_variant_nav(proto, name, merged, set(variant_slots))
        # setitem captions fill empty labels
        setlabels = _setitem_labels(proto.procs.get(name) or [])
        for nr, cap in setlabels.items():
            if nr in merged and not (merged[nr].get("label") or "").strip():
                merged[nr]["label"] = cap
        for it in merged.values():
            if it.get("stateScreen") == it.get("screen"):
                it.pop("stateScreen", None)
            # a prompted key's argument ends at its open slot ("TACHO;0" ->
            # "TACHO;"); the user's value is appended at runtime
            if it.get("prompt") and it.get("job"):
                ja = it.get("jobArg")
                if isinstance(ja, str) and ";" in ja and not ja.endswith(";"):
                    it["jobArg"] = ja[: ja.rindex(";") + 1]
        items = [merged[nr] for nr in sorted(merged)]
        if items:
            menus[name] = {"items": items}
    if not menus:
        return None
    _attach_state_forms(proto, menus)
    _attach_pc_flags(proto, menus)
    entry, root_variants, probe = _entry(proto, budget)
    out = {"entry": entry, "menus": menus}
    if root_variants:
        out["rootVariants"] = root_variants
    if probe.get("job"):
        out["variantJob"] = probe["job"]
    if probe.get("key"):
        out["variantKey"] = probe["key"]
    return out
