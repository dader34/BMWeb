#!/usr/bin/env python3
"""Build the corpus-wide job search index: every INPA key and screen, by what it does.

Scanned once here so the app fetches one file instead of every .chassis
archive. Entries are keys ("k": a menu ITEM's label and the jobs it sends,
including its screen's) and screens ("s": title, LINE jobs, result keys).

- Keyed by SGBD; each module lists the chassis that carry it.
- German captions are indexed as written and in English, through the same
  dictionaries the renderer uses (irI18nKey in screens/module/ir.js).
- Write keys are kept and flagged (`writeJob`); the app never presses them for
  the user.

    python3 tools/export/search_index.py --out dist-web    # standalone
"""
import gzip
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..")
TREE = os.path.join(ROOT, "data", "chassis")
SHARED_I18N = os.path.join(ROOT, "data", "inpa-i18n", "_shared.json")

# the index format version; the app refuses a version it does not know
INDEX_VERSION = 1

# a job name as the .IPO writes it; anything else in `job` is noise
JOB_NAME_RE = re.compile(r"^[A-Z][A-Z0-9_]{2,}$")

# result keys kept per screen entry
MAX_KEYS_PER_ENTRY = 24

# jobs kept per entry, first sent first
MAX_JOBS_PER_ENTRY = 8

# INPA's own menu chrome: the key is dropped, its screen still indexed
CHROME_ACTIONS = frozenset(("exit", "printscreen", "select", "deselect"))


def i18n_key(s):
    """A caption with padding and a trailing ':' or '=' removed.

    Must match irI18nKey in app/renderer/screens/module/ir.js.
    """
    return re.sub(r"\s*[:=]\s*$", "", re.sub(r"\s+", " ", str(s)).strip())


def norm_map(mapping):
    """Re-key a caption dictionary by `i18n_key`, first entry winning."""
    out = {}
    for k, v in mapping.items():
        nk = i18n_key(k)
        if nk and nk not in out:
            out[nk] = v
    return out


def load_shared():
    """The shared caption dictionary, re-keyed; empty when the file is absent."""
    if not os.path.exists(SHARED_I18N):
        return {}
    with open(SHARED_I18N, encoding="utf-8") as f:
        return norm_map(json.load(f))


class Translator:
    """Caption translation for one module: its own map first, then the shared one."""

    def __init__(self, own, shared):
        """
        Args:
            own: the module's caption map (ir.i18n), or None.
            shared: from `load_shared`.
        """
        self.own = own or {}
        self.own_norm = norm_map(self.own)
        self.shared = shared

    def en(self, s):
        """The English of a caption, or None when no dictionary has it."""
        if not s:
            return None
        if s in self.own:
            return self.own[s]
        nk = i18n_key(s)
        hit = self.own_norm.get(nk)
        if hit is None:
            hit = self.shared.get(nk)
        if hit is None or i18n_key(hit) == nk:
            return None
        return hit


def module_dirs():
    """One module folder per SGBD, plus the chassis that use it.

    Returns:
        ({sgbd: folder}, {sgbd: sorted chassis ids}).
    """
    chosen, owners = {}, {}
    if not os.path.isdir(TREE):
        return chosen, owners
    for cid in sorted(os.listdir(TREE)):
        cdir = os.path.join(TREE, cid)
        if not os.path.isdir(cdir):
            continue
        for name in sorted(os.listdir(cdir)):
            d = os.path.join(cdir, name)
            rec_path = os.path.join(d, "ecu.json")
            if not os.path.isfile(rec_path):
                continue
            if not os.path.isfile(os.path.join(d, "screens.json")):
                continue
            try:
                with open(rec_path, encoding="utf-8") as f:
                    rec = json.load(f)
            except (OSError, ValueError):
                continue
            sgbd = str(rec.get("sgbd") or "").lower()
            if not sgbd:
                continue
            # a whole-vehicle script belongs to the chassis its stem names
            owner = cid if cid not in ("vehicle", "other") else (
                sgbd.upper() if cid == "vehicle" else None)
            if owner:
                owners.setdefault(sgbd, set()).add(owner.upper())
            if sgbd not in chosen:
                chosen[sgbd] = (d, rec)
    return chosen, {k: sorted(v) for k, v in owners.items()}


def screen_jobs(screen):
    """The job names a screen sends, in order, de-duplicated."""
    out = []
    for j in screen.get("jobs") or ():
        n = j.get("name") if isinstance(j, dict) else None
        if n and JOB_NAME_RE.match(n) and n not in out:
            out.append(n)
    return out[:MAX_JOBS_PER_ENTRY]


def screen_keys(screen):
    """The result keys a screen shows, in order, de-duplicated and capped."""
    out = []

    def add(k):
        if k and k not in out:
            out.append(k)

    for group in ("lines", "errorLines"):
        for line in screen.get(group) or ():
            if not isinstance(line, dict):
                continue
            for el in line.get("elements") or ():
                if isinstance(el, dict) and el.get("key"):
                    add(str(el["key"]))
            # a LINE's `keys` is one ';'-joined string per declaration
            for spec in line.get("keys") or ():
                for k in str(spec).split(";"):
                    add(k.strip())
            if len(out) > MAX_KEYS_PER_ENTRY * 2:
                break
    return out[:MAX_KEYS_PER_ENTRY]


def screen_text(screen):
    """A screen's fixed captions, de-duplicated."""
    out = []
    for line in screen.get("lines") or ():
        if not isinstance(line, dict):
            continue
        cap = line.get("caption")
        if cap and str(cap).strip():
            s = str(cap).strip()
            if s not in out:
                out.append(s)
        for el in line.get("elements") or ():
            if not isinstance(el, dict) or el.get("t") != "text":
                continue
            s = str(el.get("s") or "").strip()
            # a divider rule carries no words
            if len(s) > 2 and re.search(r"[A-Za-zÄÖÜäöüß]", s) and s not in out:
                out.append(s)
    return out


def build_module(sgbd, folder, rec, shared):
    """Scan one module's IR into index entries.

    Args:
        sgbd: lower-case.
        folder: its folder in data/chassis.
        rec: its ecu.json record.
        shared: from `load_shared`.

    Returns:
        (module, entries), or (None, []) if the IR will not parse.
    """
    try:
        with open(os.path.join(folder, "screens.json"), encoding="utf-8") as f:
            ir = json.load(f)
    except (OSError, ValueError):
        return None, []
    tr = Translator(ir.get("i18n"), shared)
    screens = ir.get("screens") or {}
    menus = ir.get("menus") or {}
    entries = []

    # keys: indexed even when they only open a submenu
    for menu_name, menu in menus.items():
        if not isinstance(menu, dict):
            continue
        for item in menu.get("items") or ():
            if not isinstance(item, dict):
                continue
            label = str(item.get("label") or "").strip()
            scr = item.get("screen")
            sd = screens.get(scr) if isinstance(scr, str) else None
            jobs = []
            own_job = item.get("job")
            if own_job and JOB_NAME_RE.match(str(own_job)):
                jobs.append(str(own_job))
            if isinstance(sd, dict):
                for j in screen_jobs(sd):
                    if j not in jobs:
                        jobs.append(j)
            title = str(sd.get("title") or "").strip() if isinstance(sd, dict) else ""
            # a key with no label, jobs or screen is an empty bar slot
            if not label and not jobs and not scr:
                continue
            action = str(item.get("action") or "")
            if action in CHROME_ACTIONS:
                continue
            e = {"t": "k", "m": menu_name, "n": item.get("nr")}
            if label:
                e["l"] = label
                en = tr.en(label)
                if en:
                    e["e"] = en
            if scr:
                e["s"] = scr
            if title:
                e["ti"] = title
                ten = tr.en(title)
                if ten:
                    e["tie"] = ten
            if jobs:
                e["j"] = jobs[:MAX_JOBS_PER_ENTRY]
            if item.get("writeJob"):
                e["w"] = 1
            if action:
                e["a"] = action
            entries.append(e)

    # screens: their own keys and captions
    for scr_name, sd in screens.items():
        if not isinstance(sd, dict):
            continue
        keys = screen_keys(sd)
        jobs = screen_jobs(sd)
        title = str(sd.get("title") or "").strip()
        text = screen_text(sd)
        if not (keys or jobs or title or text):
            continue
        e = {"t": "s", "s": scr_name}
        if title:
            e["ti"] = title
            ten = tr.en(title)
            if ten:
                e["tie"] = ten
        if jobs:
            e["j"] = jobs
        if keys:
            e["k"] = keys
        if text:
            # captions as one searchable string
            joined = " ".join(text)[:400]
            e["c"] = joined
            en_parts = [tr.en(t) for t in text]
            en_join = " ".join(p for p in en_parts if p)[:400]
            if en_join:
                e["ce"] = en_join
        entries.append(e)

    module = {
        "sgbd": sgbd,
        "label": str(rec.get("label") or rec.get("code") or sgbd),
        "code": str(rec.get("code") or ""),
    }
    if rec.get("kind") == "vehicle":
        module["vehicle"] = 1
    return module, entries


def build_index(out_dir, verbose=True):
    """Build the index into `out_dir`/api.

    Returns:
        (entry count, written bytes).
    """
    shared = load_shared()
    chosen, owners = module_dirs()
    modules, entries = [], []
    for sgbd in sorted(chosen):
        folder, rec = chosen[sgbd]
        module, ents = build_module(sgbd, folder, rec, shared)
        if not module or not ents:
            continue
        module["chassis"] = owners.get(sgbd, [])
        # modules no car owns are indexed too
        idx = len(modules)
        modules.append(module)
        for e in ents:
            e["i"] = idx
            entries.append(e)
    doc = {"v": INDEX_VERSION, "modules": modules, "entries": entries}
    api = os.path.join(out_dir, "api")
    os.makedirs(api, exist_ok=True)
    path = os.path.join(api, "search-index.json.gz")
    blob = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with gzip.GzipFile(path, "wb", compresslevel=9, mtime=0) as f:
        f.write(blob)
    size = os.path.getsize(path)
    if verbose:
        print(f"  search-index.json.gz: {len(entries)} entries over "
              f"{len(modules)} modules ({size // 1024} KB gz, "
              f"{len(blob) // 1024} KB raw)")
    return len(entries), size


def main():
    """CLI entry; returns the exit code."""
    out = os.path.join(ROOT, "dist-web")
    argv = sys.argv[1:]
    if "--out" in argv:
        out = argv[argv.index("--out") + 1]
    if "-h" in argv or "--help" in argv:
        print(__doc__)
        return 0
    n, _size = build_index(out)
    return 0 if n else 1


if __name__ == "__main__":
    sys.exit(main())
