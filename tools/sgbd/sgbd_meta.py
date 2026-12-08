#!/usr/bin/env python3
"""Export an SGBD's DESCRIPTION block -- job list, arguments, results, texts.

Job lists, arguments and results are read from each .prg's description
block, as EdiabasNet.ReadDescriptions does, so no engine is needed:

    offset 0x90 -> Int32 pointer to the block
    block       -> Int32 byte count, then that many XOR-0xF7 bytes
    contents    -> newline-separated "KEY:value" lines; "JOBNAME:X" starts
                   job X's section, and lines before the first JOBNAME are
                   the ECU's own (ECU, ORIGIN, REVISION, AUTHOR, ECUCOMMENT)

Within a job, a RESULT (or ARG) line opens an item and the lines after it
belong to it until the next one.

    python3 tools/sgbd/sgbd_meta.py ms450ds0        # summarise one
    python3 tools/sgbd/sgbd_meta.py --all           # -> data/chassis/*/*/meta.json

    python3 tools/sgbd_meta.py ms450ds0        # summarise one
    python3 tools/sgbd_meta.py --all           # -> data/chassis/*/*/meta.json
"""
import os
import sys
import json
import struct

HERE = os.path.dirname(os.path.abspath(__file__))
import _engine                            # noqa: E402,F401  sys.path setup
from _cli import parse_args                                   # noqa: E402
import sgbd_survey as S                                       # noqa: E402
import sgbd_spec as SP                                        # noqa: E402

ROOT = os.path.join(HERE, "..", "..")
import ecu_tree as ET                                        # noqa: E402

# keys that open a new item within a job section
OPEN_RESULT = "RESULT"
OPEN_ARG = "ARG"


def read_descriptions(data):
    """[(key, value)] for the whole description block, in file order."""
    if len(data) < 0x94:
        return []
    (off,) = struct.unpack_from("<i", data, 0x90)
    if off <= 0 or off + 4 > len(data):
        return []
    (n,) = struct.unpack_from("<i", data, off)
    if n <= 0 or off + 4 + n > len(data):
        return []
    body = bytes(b ^ 0xF7 for b in data[off + 4:off + 4 + n])
    out = []
    for raw in body.split(b"\n"):
        if not raw:
            continue
        text = raw.decode("cp1252", "replace")
        k, sep, v = text.partition(":")
        if not sep:
            continue
        out.append((k.strip().upper(), v))
    return out


def parse(data):
    """{ecu: {...}, jobs: {NAME: {comments, arguments, results}}}."""
    lines = read_descriptions(data)
    ecu = {}
    jobs = {}
    cur = None                       # current job dict
    item = None                      # current result/argument dict
    kind = None                      # 'results' | 'arguments'
    for key, val in lines:
        if key == "JOBNAME":
            name = val.strip()
            cur = jobs.setdefault(name.upper(), {
                "name": name, "comments": [], "arguments": [], "results": []})
            item, kind = None, None
            continue
        if cur is None:
            # ECU header
            ecu.setdefault(key, val)
            continue
        if key == "JOBCOMMENT":
            cur["comments"].append(val)
        elif key == OPEN_RESULT:
            item = {"name": val.strip()}
            kind = "results"
            cur["results"].append(item)
        elif key == OPEN_ARG:
            item = {"name": val.strip()}
            kind = "arguments"
            cur["arguments"].append(item)
        elif item is not None and key.startswith(("RESULT", "ARG")):
            # Comment lines stay a list: the renderer reads them by index.
            field = key.replace(OPEN_RESULT, "", 1).replace(OPEN_ARG, "", 1)
            field = (field or "comment").lower()
            if field == "comment":
                item.setdefault("comments", []).append(val)
                # first line is the summary
                item.setdefault("comment", val)
            else:
                item[field] = val
        elif kind is None:
            cur["comments"].append(f"{key}:{val}")
    return {"ecu": ecu, "jobs": jobs}


def export(sgbd, write=True):
    """Parse one SGBD's description block; optionally write meta.json per car.

    Returns:
        ``(sgbd, n_jobs, n_results, n_arguments, bytes_written)``, or None
        when there are no jobs.
    """
    data, _ = SP.load(sgbd)
    meta = parse(data)
    meta["format"] = 1
    meta["sgbd"] = sgbd
    if not meta["jobs"]:
        return None
    nres = sum(len(j["results"]) for j in meta["jobs"].values())
    nargs = sum(len(j["arguments"]) for j in meta["jobs"].values())
    if write:
        # one copy per car folder that uses this SGBD
        blob = json.dumps(meta, ensure_ascii=False, separators=(",", ":"))
        n = ET.write_ecu(sgbd, "meta.json", None, raw=blob)
        return (sgbd, len(meta["jobs"]), nres, nargs, len(blob) if n else 0)
    return (sgbd, len(meta["jobs"]), nres, nargs, 0)


def main():
    """CLI entry: export metadata for the named SGBDs.

    Returns:
        Exit code: 1 when any .prg failed to parse.
    """
    ns = parse_args(__doc__,
                    positional=("sgbd", "*", "SGBDs to export (default: E46's)"),
                    flags={"--all-chassis": "every SGBD any shipped ECU names"})
    args = [a.lower() for a in ns.sgbd]
    if ns.all_chassis:
        targets = args or S.all_shipped_sgbds()
    else:
        targets = args or S.e46_sgbds()
    tot_j = tot_r = tot_b = 0
    # A bad .prg is reported and makes the exit nonzero, but the sweep goes on.
    failed = []
    for sgbd in targets:
        try:
            r = export(sgbd)
        except SystemExit:
            continue
        except (ValueError, struct.error) as ex:
            failed.append((sgbd, f"{type(ex).__name__}: {ex}"))
            continue
        if not r:
            continue
        name, nj, nr, na, size = r
        tot_j += nj
        tot_r += nr
        tot_b += size
        print(f"  {name:12} {nj:4} jobs {nr:5} results {na:4} args "
              f"{size // 1024:5} KB")
    print(f"meta: {tot_j} jobs, {tot_r} results, {tot_b // 1024} KB")
    if failed:
        print(f"\n{len(failed)} SGBD(s) failed to parse:", file=sys.stderr)
        for s, msg in failed:
            print(f"  {s}: {msg}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
