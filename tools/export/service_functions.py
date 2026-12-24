#!/usr/bin/env python3
"""Resolve the curated service tasks against every chassis, once, at build time.

data/service-functions.json says what each task is; this walks the decoded
IR once and writes where each task's INPA key lives on every chassis.

An item is a candidate when its module is one the task names (`modules`,
by SGBD or label), its job is in `jobs` or its label in `keys`, and no
`deny` word is in its label.

- A write task never resolves onto a read key (checked with job_writes, the
  runtime's own read/write classifier).
- The IR's `writeJob` flag is incomplete, so it only raises the score.
- A job hit outranks a label hit; ties go to the shorter label.

    python3 tools/export/service_functions.py                 # standalone
    python3 tools/export/service_functions.py --out dist-web
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..")
TREE = os.path.join(ROOT, "data", "chassis")
CATALOGUE = os.path.join(ROOT, "data", "service-functions.json")

# the resolved format's version; the app refuses a version it does not know
RESOLVED_VERSION = 1

# most modules kept per task per chassis
MAX_HITS_PER_TASK = 6

# INPA's own menu chrome, never a service task
CHROME_ACTIONS = frozenset(("exit", "printscreen", "select", "deselect"))

# Jobs shared by many tasks: for these the label must match too.
SHARED_JOBS = frozenset(
    (
        "ADAP_SELEKTIV_LOESCHEN",
        "START_ADAP_SELEKTIV_LOESCHEN",
        "SIA_RESET",
        "STEUERN_SIA_RESET",
    )
)

# 'vehicle' holds whole-car scripts (folded into their chassis); 'other' is skipped.
VEHICLE_DIR = "vehicle"
OTHER_DIR = "other"


# Read/write classifier; keep in step with app/renderer/core/bestvm/write-guard.js.
_WRITE_VERB = re.compile(
    r"(SCHREIB|STEUERN|SETZEN|LOESCH|WRITE|CLEAR|TEACH|ANLERN|VORGEB"
    r"|^_?(?:SET|START|STOP)(?:_|$))",
    re.I,
)
_WRITE_NAME = re.compile(
    r"^(CBS_ZUSTAND_NEUFAHRZEUG|STATUS_AUTOINIT|STATUS_ECU_CONNECTIONS"
    r"|STATUS_IDR_L_SUPPL_EXP_NO_01|STATUS_LVDS_CID_FRONT_(?:KWP|UDS)"
    r"|STATUS_VERDAMPF_MIN_ANHEBUNG)$",
    re.I,
)
_READ_TOKEN = re.compile(
    r"(LESEN|_LES\b|\bLES_|READ|STATUS|IDENT|ANZEIGE|ABFRAG|ANZAHL|ZUSTAND|GET_)",
    re.I,
)
_CONFIG_READ_TOKEN = re.compile(r"(?:\b|_)CONFIG(?:_BLOCK\d+)?$", re.I)
_WRITE_TOKEN = re.compile(
    r"(SCHREIB|STEUERN|_SETZEN|SETZEN|LOESCH|FLASH|PROGRAMMIER|(?:\b|_)START"
    r"|(?:\b|_)STOP|RESET|CODIER|WRITE|\bSET\b|DOWNLOAD|UPLOAD|ABGLEICH"
    r"|ADAPTION|SLEEP|WAKEUP|POWER_?DOWN|AUTHENTIS|INITIALISIER|EINSTELL"
    r"|AKTIVIER|DEAKTIVIER|TILGUNG|ANLERN|TEACH|CLEAR)",
    re.I,
)
_INFO_READ_TOKEN = re.compile(r"(?:\b|_)INFO(?:RMATION)?(?:\b|_)", re.I)


def job_writes(name):
    """Whether a job must be treated as a write; unknown names count as writes."""
    n = str(name or "")
    if _WRITE_VERB.search(n) or _WRITE_NAME.search(n):
        return True
    if _READ_TOKEN.search(n):
        return False
    if _CONFIG_READ_TOKEN.search(n) and not _WRITE_TOKEN.search(n):
        return False
    if _WRITE_TOKEN.search(n):
        return True
    if _INFO_READ_TOKEN.search(n):
        return False
    return True


def norm(s):
    """A label lower-cased, whitespace squeezed, trailing ':' or '=' dropped."""
    return re.sub(r"\s*[:=]\s*$", "", re.sub(r"\s+", " ", str(s or "")).strip()).lower()


def load_catalogue():
    """The task catalogue; exits when it is missing or will not parse."""
    try:
        with open(CATALOGUE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        sys.exit(f"cannot read {CATALOGUE}: {e}")


def module_dirs():
    """Every module folder, grouped by chassis.

    Returns:
        {CHASSIS: [(sgbd, folder, ecu record)]}.
    """
    out = {}
    if not os.path.isdir(TREE):
        return out
    for cid in sorted(os.listdir(TREE)):
        cdir = os.path.join(TREE, cid)
        if not os.path.isdir(cdir) or cid == OTHER_DIR:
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
            # a whole-car script's stem names its car (vehicle/e46 -> E46)
            owner = sgbd.upper() if cid == VEHICLE_DIR else cid.upper()
            out.setdefault(owner, []).append((sgbd, d, rec))
    return out


def module_matches(spec_modules, sgbd, rec):
    """Whether a task could live in this module; empty `spec_modules` means any."""
    if not spec_modules:
        return True
    hay = " ".join(
        (sgbd, str(rec.get("label") or ""), str(rec.get("code") or ""))
    ).lower()
    return any(m.lower() in hay for m in spec_modules)


def item_score(item, spec):
    """How well one menu item matches a task's `match` block.

    Returns:
        (score, why): 0 means no match; `why` is 'job', 'key' or 'both'.
    """
    label = norm(item.get("label"))
    job = str(item.get("job") or "")
    # a deny word in the label rejects the item
    for bad in spec.get("deny") or ():
        if bad.lower() in label:
            return 0, ""
    job_hit = any(job.upper() == j.upper() for j in spec.get("jobs") or () if job)
    key_hit = any(norm(k) == label for k in spec.get("keys") or () if label)
    if job_hit and key_hit:
        return 3, "both"
    # a shared job needs the label to agree
    if job_hit and job.upper() not in SHARED_JOBS:
        return 2, "job"
    if key_hit:
        return 1, "key"
    return 0, ""


def scan_module(sgbd, folder, rec, tasks):
    """Every task hit in one module script.

    Returns:
        {task id: [hit]}, each hit naming menu, F-key, label and reason.
    """
    try:
        with open(os.path.join(folder, "screens.json"), encoding="utf-8") as f:
            ir = json.load(f)
    except (OSError, ValueError):
        return {}
    out = {}
    for task in tasks:
        spec = task.get("match") or {}
        if not module_matches(spec.get("modules"), sgbd, rec):
            continue
        wants_write = task.get("risk") == "write"
        for menu_name, menu in (ir.get("menus") or {}).items():
            if not isinstance(menu, dict):
                continue
            for item in menu.get("items") or ():
                if not isinstance(item, dict):
                    continue
                if str(item.get("action") or "") in CHROME_ACTIONS:
                    continue
                if not item.get("label"):
                    continue
                job = str(item.get("job") or "")
                flagged = bool(item.get("writeJob"))
                # a write task never resolves onto a read key
                if job:
                    if job_writes(job) != wants_write:
                        continue
                elif flagged and not wants_write:
                    continue
                score, why = item_score(item, spec)
                if not score:
                    continue
                # the IR's write flag breaks ties; it is not a gate
                if flagged == wants_write:
                    score += 1
                out.setdefault(task["id"], []).append(
                    {
                        "sgbd": sgbd,
                        "module": str(rec.get("label") or rec.get("code") or sgbd),
                        "menu": menu_name,
                        "nr": item.get("nr"),
                        "label": str(item.get("label")),
                        "job": job,
                        "screen": str(item.get("screen") or "") or None,
                        "why": why,
                        # how the runtime's guard will classify the key
                        "writes": job_writes(job) if job else flagged,
                        "_score": score,
                    }
                )
    return out


def rank(hits):
    """A task's hits best first, one per module, capped, score dropped."""
    hits.sort(key=lambda h: (-h["_score"], len(h["label"]), h["sgbd"], h["menu"]))
    out = []
    seen = set()
    # one row per module and per display label
    for h in hits:
        sig = (h["sgbd"], norm(h["module"]))
        if h["sgbd"] in seen or sig[1] in seen:
            continue
        seen.add(h["sgbd"])
        seen.add(sig[1])
        out.append({k: v for k, v in h.items() if k != "_score"})
        if len(out) >= MAX_HITS_PER_TASK:
            break
    return out


def build(out_dir=None, verbose=True):
    """Resolve every task on every chassis and write the mapping to data/.

    Args:
        out_dir: also write into this export root's api/.
        verbose: print a per-chassis summary.

    Returns:
        (chassis count, resolved (chassis, task) count).
    """
    cat = load_catalogue()
    tasks = cat.get("tasks") or []
    by_chassis = {}
    for chassis, mods in sorted(module_dirs().items()):
        found = {}
        for sgbd, folder, rec in mods:
            for tid, hits in scan_module(sgbd, folder, rec, tasks).items():
                found.setdefault(tid, []).extend(hits)
        if found:
            by_chassis[chassis] = {tid: rank(h) for tid, h in sorted(found.items())}

    doc = {
        "v": RESOLVED_VERSION,
        "tasks": [
            {
                k: t[k]
                for k in ("id", "name", "category", "what", "before", "after", "risk")
                if k in t
            }
            for t in tasks
        ],
        "categories": cat.get("categories") or [],
        "chassis": by_chassis,
    }
    blob = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    targets = [os.path.join(ROOT, "data", "service-functions.chassis.json")]
    if out_dir:
        targets.append(os.path.join(out_dir, "data", "service-functions.chassis.json"))
    for path in targets:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(blob)

    pairs = sum(len(v) for v in by_chassis.values())
    if verbose:
        print(
            f"  service-functions.chassis.json: {len(tasks)} tasks resolved to "
            f"{pairs} (chassis, task) pairs over {len(by_chassis)} chassis "
            f"({len(blob) // 1024} KB)"
        )
        for chassis in sorted(by_chassis):
            got = len(by_chassis[chassis])
            print(f"    {chassis}: {got}/{len(tasks)}")
    return len(by_chassis), pairs


def main():
    """CLI entry; non-zero exit when nothing resolved."""
    argv = sys.argv[1:]
    if "-h" in argv or "--help" in argv:
        print(__doc__)
        return 0
    out = argv[argv.index("--out") + 1] if "--out" in argv else None
    n_chassis, pairs = build(out)
    return 0 if n_chassis and pairs else 1


if __name__ == "__main__":
    sys.exit(main())
