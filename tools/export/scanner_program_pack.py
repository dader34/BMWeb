#!/usr/bin/env python3
"""Build the scanner program pack: the program image, its import table, its
own file's size and last 16 bytes, and the program's registry values, as
one gzip. The values are never printed.

  tools/export/scanner_program_pack.py IMAGE IMPORTS.json EXE.json REG OUT.bin.gz

REG is a registry export (regedit .reg or Wine user.reg) holding
HKEY_CURRENT_USER\\Software\\PASoft\\BMWScannerV14x.

Layout before gzip: u32 header length, JSON header, image bytes.
"""
import gzip
import json
import re
import struct
import sys

ENTRY = 0x6D5E44

KEY = re.compile(r"^\[(HKEY_CURRENT_USER\\+)?Software\\+PASoft\\+BMWScannerV14x\]", re.I)
VALUE = re.compile(r'^"([^"]+)"=(?:hex(?:\(([0-9a-f]+)\))?:([0-9a-f,\s]*)|dword:([0-9a-f]{8})|"(.*)")$', re.I)


def read_settings(path):
    """The program's registry values as {name: {type, hex}}."""
    raw = open(path, "rb").read()
    text = raw[2:].decode("utf-16-le") if raw[:2] == b"\xff\xfe" else raw.decode("latin-1")
    text = re.sub(r"\\\r?\n\s*", "", text)
    out = {}
    inside = False
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("["):
            inside = bool(KEY.match(line))
            continue
        m = VALUE.match(line) if inside else None
        if not m:
            continue
        name, kind, hexes, dword, string = m.groups()
        if hexes is not None:
            out[name] = {"type": int(kind, 16) if kind else 3, "hex": re.sub(r"[^0-9a-f]", "", hexes.lower())}
        elif dword is not None:
            out[name] = {"type": 4, "hex": struct.pack("<I", int(dword, 16)).hex()}
        else:
            s = re.sub(r'\\(["\\])', r"\1", string)
            out[name] = {"type": 1, "hex": (s.encode("latin-1") + b"\0").hex()}
    return out


def main():
    image_path, imports_path, exe_path, reg_path, out_path = sys.argv[1:6]
    settings = read_settings(reg_path)
    if "Status" not in settings:
        sys.exit("no BMW Scanner licence value in the registry export")
    image = open(image_path, "rb").read()
    header = json.dumps(
        {
            "version": "1.4.0.9",
            "entry": ENTRY,
            "imports": json.load(open(imports_path)),
            "exe": json.load(open(exe_path)),
            "settings": settings,
        },
        separators=(",", ":"),
    ).encode()
    with gzip.open(out_path, "wb", compresslevel=9) as f:
        f.write(struct.pack("<I", len(header)) + header + image)
    print(f"{out_path}: {len(image)} image bytes, {len(settings)} registry values")


if __name__ == "__main__":
    main()
