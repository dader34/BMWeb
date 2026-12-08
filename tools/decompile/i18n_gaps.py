#!/usr/bin/env python3
"""Hand out the untranslated captions, most-shown first, in slices for translators.

    python3 tools/decompile/i18n_gaps.py --slice 3/8 -o /tmp/slice3.json
    python3 tools/decompile/i18n_gaps.py --stats
    python3 tools/decompile/i18n_gaps.py --merge

Translations go to data/inpa-i18n/_corpus.part<k>.json; --merge folds them
into _corpus.json and removes the parts.
"""
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OVR = os.path.join(ROOT, "data", "inpa-i18n")
IDENT = re.compile(r"^[A-Z0-9_./\-:%, ]+$")


def gaps():
    """caption -> set of ECUs, from `ipo_i18n.js --gaps`."""
    txt = subprocess.run(
        ["node", os.path.join(ROOT, "tools", "decompile", "ipo_i18n.js"), "--gaps"],
        capture_output=True, text=True, encoding="utf-8", errors="replace").stdout
    out = {}
    cur = None
    for line in txt.split("\n"):
        m = re.match(r"^([A-Za-z0-9_]+): \d+ captions", line)
        if m:
            cur = m.group(1)
            continue
        m = re.match(r'^  "(.*)"$', line)
        if m and cur:
            out.setdefault(m.group(1), set()).add(cur)
    return out


def worth(s):
    """Whether the caption has words, not just an identifier or number."""
    return bool(re.search(r"[A-Za-zÄÖÜäöüß]{3,}", s)) \
        and not IDENT.match(s)


def main():
    argv = sys.argv[1:]
    if "--merge" in argv:
        # keep empty or unchanged entries out
        merged = {}
        kept = dropped = 0
        parts = []
        for f in sorted(os.listdir(OVR)):
            if not re.match(r"^_corpus\.part.*\.json$", f):
                continue
            parts.append(os.path.join(OVR, f))
            part = json.load(open(parts[-1], encoding="utf-8"))
            for k, v in part.items():
                if not isinstance(v, str) or not v.strip() or v == k:
                    dropped += 1
                    continue
                merged[k] = v
                kept += 1
        target = os.path.join(OVR, "_corpus.json")
        if os.path.exists(target):
            old = json.load(open(target, encoding="utf-8"))
            old.update(merged)
            merged = old
        with open(target, "w", encoding="utf-8") as fh:
            json.dump(dict(sorted(merged.items())), fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        for f in parts:
            os.remove(f)
        print(f"_corpus.json: {len(merged)} entries ({kept} taken from parts, "
              f"{dropped} dropped, {len(parts)} part files folded in)")
        return
    g = gaps()
    items = sorted(((s, e) for s, e in g.items() if worth(s)),
                   key=lambda x: (-len(x[1]), x[0]))
    if "--stats" in argv:
        print(f"distinct untranslated: {len(g)}; with words: {len(items)}; "
              f"occurrences: {sum(len(e) for e in g.values())}")
        return
    k, n = 1, 1
    if "--slice" in argv:
        k, n = map(int, argv[argv.index("--slice") + 1].split("/"))
    out = argv[argv.index("-o") + 1] if "-o" in argv else None
    # round-robin, so each slice mixes common and rare
    mine = [{"s": s, "n": len(e), "ecus": sorted(e)[:3]}
            for i, (s, e) in enumerate(items) if i % n == k - 1]
    text = json.dumps(mine, ensure_ascii=False, indent=0)
    if out:
        with open(out, "w", encoding="utf-8") as fh:
            fh.write(text)
        print(f"slice {k}/{n}: {len(mine)} captions -> {out}")
    else:
        sys.stdout.write(text)


if __name__ == "__main__":
    main()
