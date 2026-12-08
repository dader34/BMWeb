#!/usr/bin/env python3
"""Generic .IPO screen extractor, with no per-ECU code.

Decodes four structures INPA's bytecode uses across the corpus:

  fields    a labelled result on a screen row: caption, ':' and result key
            as three strings sharing a row
  captions  the other dialect, key first, label second (Ident cards)
  softkeys  '< F1 >  Memory lin. reading', INPA's own menu captions
  tables    label / slot / job / argument quadruples (selective adaptation
            clearing, the argument a bitmask)

Read-only extraction. A job argument decoded here is unverified until a car
confirms it.

    python3 tools/decompile/ipo_screens.py                 # corpus summary
    python3 tools/decompile/ipo_screens.py MS450           # one ECU, as JSON
    python3 tools/decompile/ipo_screens.py --write         # data/inpa-screens/*.json
"""
import os
import re
import sys
import json
import glob
from typing import Iterable, Iterator, List, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))          # tools/, for _cli
from _cli import parse_args                                     # noqa: E402
SGDAT = os.path.join(HERE, "..", "..", "vendor", "EC-APPS", "INPA", "SGDAT")
OUT = os.path.join(HERE, "..", "..", "data", "inpa-screens")

# push-int operand: 03 <n> 00. Keep DOTALL: 10 encodes as \x0a.
_P = rb"\x03(.)\x00"
# a printable INPA string: 06 <text> 0a
_S = rb"\x06([\x20-\x7e\xa0-\xff]{%d,%d})\x0a"

# caption + 4 ints (row,col,attr,attr), ':' + 4 ints, then the result key
_FIELD = re.compile((_S % (3, 50)) + _P * 4 + rb"\x06:\x0a" + _P * 4
                    + rb"\x06([A-Z][A-Z0-9_]{2,})\x0a", re.DOTALL)
# KEY first, then its colon-terminated caption, optionally an int between
_CAPTION = re.compile(rb"\x06([A-Z][A-Z0-9_]{2,})\x0a(?:" + _P + rb")?"
                      + (_S % (4, 40)), re.DOTALL)
# caption first, then KEY
_CAPTION_R = re.compile((_S % (4, 40)) + rb"\x06([A-Z][A-Z0-9_]{2,})\x0a",
                        re.DOTALL)
# softkey captions such as '< Shift > + < F10>  INPA beenden'
_SOFTKEY = re.compile(rb"\x06(?:<\s*(Shift)\s*>\s*\+\s*)?<\s*F(\d+)\s*>\s+"
                      rb"([\x20-\x7e\xa0-\xff]{2,40})\x0a")
# label / slot / job / argument
_TABLE = re.compile((_S % (3, 44)) + _P + rb"\x06([A-Z][A-Z0-9_]{5,})\x0a"
                    + (_S % (1, 16)), re.DOTALL)

# not a caption: punctuation only, format strings, hex, lists
_JUNK = re.compile(r"^[\s\-_=.:*#]*$|^%|^0x|;")
# slots this ECU does not use
_UNUSED = re.compile(r"unused|nicht (belegt|verwendet)|not used", re.I)


def _txt(b: bytes) -> str:
    """Latin-1 bytes as stripped text."""
    return b.decode("latin-1").strip()


def _clean(label):
    """True if this looks like a human caption rather than bytecode noise."""
    return bool(label) and not _JUNK.match(label) and len(label) >= 2


def fields(data):
    """Labelled result rows, de-duplicated, in screen-row order."""
    out, seen = [], set()
    for m in _FIELD.finditer(data):
        key, label, row = _txt(m.group(10)), _txt(m.group(1)), m.group(2)[0]
        if key in seen or not _clean(label):
            continue
        seen.add(key)
        out.append({"key": key, "label": label.rstrip(": "), "row": row,
                    "source": "ipo"})
    out.sort(key=lambda f: f["row"])
    return out


def captions(data):
    """The caption dialect (Ident cards), both orders, in emission order."""
    out, seen = [], set()
    hits = [(m.start(), _txt(m.group(1)), _txt(m.group(3) or b""))
            for m in _CAPTION.finditer(data)]
    hits += [(m.start(), _txt(m.group(2)), _txt(m.group(1)))
             for m in _CAPTION_R.finditer(data)]
    for _, key, label in sorted(hits):
        if key in seen or ":" not in label or not _clean(label):
            continue
        seen.add(key)
        out.append({"key": key, "label": label.rstrip(": "), "source": "ipo"})
    return out


def softkeys(data):
    """INPA's own F-key captions, de-duplicated by (shift, number, label)."""
    out, seen = [], set()
    for m in _SOFTKEY.finditer(data):
        shift, n, label = bool(m.group(1)), int(m.group(2)), _txt(m.group(3))
        sig = (shift, n, label)
        if sig in seen or not _clean(label):
            continue
        seen.add(sig)
        out.append({"fkey": n, "shift": shift, "label": label, "source": "ipo"})
    return out


def tables(data):
    """label/slot/job/arg tables, grouped by job. Arguments are unverified."""
    by_job = {}
    for m in _TABLE.finditer(data):
        label, slot = _txt(m.group(1)), m.group(2)[0]
        job, arg = _txt(m.group(3)), _txt(m.group(4))
        if not _clean(label) or not arg:
            continue
        e = by_job.setdefault(job, {"job": job, "entries": [], "source": "ipo"})
        if any(x["arg"] == arg for x in e["entries"]):
            continue
        e["entries"].append({"label": label, "slot": slot, "arg": arg,
                             "unused": bool(_UNUSED.search(label))})
    # a real table has at least three entries
    out = []
    for t in by_job.values():
        if len(t["entries"]) < 3:
            continue
        t["entries"].sort(key=lambda x: x["slot"])
        t["supported"] = sum(1 for x in t["entries"] if not x["unused"])
        out.append(t)
    return out


def extract(path: str) -> dict:
    """Fields, captions, softkeys and tables of one .IPO."""
    with open(path, "rb") as f:
        data = f.read()
    name = os.path.basename(path)[:-4]
    return {"ecu": name, "file": os.path.basename(path),
            "fields": fields(data), "captions": captions(data),
            "softkeys": softkeys(data), "tables": tables(data)}


def decodable(rec: dict) -> bool:
    """True if the record has any screen data."""
    return bool(rec["fields"] or rec["captions"] or rec["softkeys"])


def ipo_paths() -> List[str]:
    """Every .IPO in SGDAT, either extension case, one per stem."""
    seen, out = set(), []
    for p in sorted(glob.glob(os.path.join(SGDAT, "*"))):
        if not p.lower().endswith(".ipo"):
            continue
        stem = os.path.basename(p)[:-4]
        if stem.lower() in seen:
            continue
        seen.add(stem.lower())
        out.append(p)
    return out


def ipo_path(ecu: str) -> str:
    """One ECU's .IPO path, either extension case."""
    for ext in (".IPO", ".ipo"):
        p = os.path.join(SGDAT, ecu + ext)
        if os.path.exists(p):
            return p
    return os.path.join(SGDAT, ecu + ".IPO")


def corpus(paths: Optional[Iterable[str]] = None) -> Iterator[dict]:
    """Yield `extract` records for every .IPO (or the given paths)."""
    for p in (paths or ipo_paths()):
        yield extract(p)


def main():
    """CLI entry: dump one ECU or summarise the corpus; returns the exit code."""
    ns = parse_args(__doc__,
                    positional=("ecu", "*", "an ECU (.IPO stem); none = the corpus"),
                    flags={"--write": "write the corpus result to data/inpa-screens/"})
    args, write = ns.ecu, ns.write

    if args:
        path = ipo_path(args[0])
        if not os.path.exists(path):
            print(f"no such .IPO: {args[0]}", file=sys.stderr)
            return 1
        print(json.dumps(extract(path), ensure_ascii=False, indent=1))
        return 0

    recs = list(corpus())
    ok = [r for r in recs if decodable(r)]
    tot = {k: sum(len(r[k]) for r in ok)
           for k in ("fields", "captions", "softkeys", "tables")}
    print(f"{len(recs)} .IPO files, {len(ok)} decodable "
          f"({len(recs) - len(ok)} with no readable screen data)\n")
    for k, v in tot.items():
        print(f"   {k:9} {v}")

    if write:
        os.makedirs(OUT, exist_ok=True)
        for r in ok:
            with open(os.path.join(OUT, r["ecu"] + ".json"), "w",
                      encoding="utf-8") as f:
                json.dump(r, f, ensure_ascii=False, indent=1)
        index = {r["ecu"]: {k: len(r[k]) for k in
                            ("fields", "captions", "softkeys", "tables")}
                 for r in ok}
        with open(os.path.join(OUT, "_index.json"), "w", encoding="utf-8") as f:
            json.dump(index, f, ensure_ascii=False, indent=1)
        print(f"\nwrote {len(ok)} files -> {os.path.relpath(OUT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
