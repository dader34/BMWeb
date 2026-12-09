#!/usr/bin/env python3
"""Build the Tool32 program pack: the original program, the EDIABAS wrapper
library and the two controls it uses, and Microsoft's Visual Basic runtime
files, as one gzip. None of these files is in the repository.

  tools/export/tool32_program_pack.py DIR [DIR...] OUT.bin.gz

Each DIR is searched for the files by name, any letter case:

  from an EDIABAS installation (EDIABAS\\Bin):
    Tool32.exe apivb32.dll MSFLXGRD.OCX RICHTX32.OCX
    TOOL32.INI (optional: the settings Tool32 starts with)
  from the Visual Basic 6 SP6 runtime:
    msvbvm60.dll oleaut32.dll olepro32.dll asycfilt.dll stdole2.tlb

Layout before gzip: u32 header length, JSON header, the files' bytes one
after another in the header's order. The header is
{"version": ..., "files": [{"name", "size"}, ...]}.
"""
import gzip
import json
import os
import struct
import sys

NEED = [
    "Tool32.exe",
    "apivb32.dll",
    "MSFLXGRD.OCX",
    "RICHTX32.OCX",
    "msvbvm60.dll",
    "oleaut32.dll",
    "olepro32.dll",
    "asycfilt.dll",
    "stdole2.tlb",
]
OPTIONAL = ["TOOL32.INI"]


def find(dirs, name):
    """Path of a file by name in the first folder that has it, else None."""
    for d in dirs:
        for entry in sorted(os.listdir(d)):
            if entry.lower() == name.lower():
                return os.path.join(d, entry)
    return None


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    dirs, out_path = sys.argv[1:-1], sys.argv[-1]
    files = []
    for name in NEED + OPTIONAL:
        path = find(dirs, name)
        if not path:
            if name in OPTIONAL:
                continue
            sys.exit(f"{name} is in none of the folders given")
        files.append((name, open(path, "rb").read()))
    header = json.dumps(
        {
            "version": 1,
            "files": [{"name": n, "size": len(b)} for n, b in files],
        },
        separators=(",", ":"),
    ).encode()
    with gzip.open(out_path, "wb", compresslevel=9) as f:
        f.write(struct.pack("<I", len(header)) + header + b"".join(b for _, b in files))
    total = sum(len(b) for _, b in files)
    print(f"{out_path}: {len(files)} files, {total} bytes, {os.path.getsize(out_path)} packed")


if __name__ == "__main__":
    main()
