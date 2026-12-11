#!/usr/bin/env python3
"""Pack the built Workshop program for the browser into one zip.

  tools/export/workshop_program_pack.py BUILD_DIR OUT.zip

BUILD_DIR is a built Workshop folder; its _framework (the program) and img
(its icons) folders go in under those names. The page fetches the zip from
the mirrors as ista/workshop/<version>/program-<n>.zip and keeps its files in
the browser. A changed program needs a new <n>, here and in the page
(PROGRAM_PACK in app/renderer/workshop/draw.mjs).

The program's loader (_framework/dotnet.js) lists a checksum for each file
and refuses one that differs. The packed loader gets the checksums of the
files as they are packed, so assemblies replaced after the build still load.
"""
import base64
import hashlib
import os
import re
import sys
import zipfile

FOLDERS = ('_framework', 'img')
LOADER = '_framework/dotnet.js'
# one listed file in the loader: its name, then its checksum
LISTED = re.compile(r'("name":\s*"([^"]+)",\s*"hash":\s*")(sha256-[A-Za-z0-9+/=]+)(")')


def checksum(path):
    with open(path, 'rb') as f:
        return 'sha256-' + base64.b64encode(hashlib.sha256(f.read()).digest()).decode()


def loader_for(build):
    """The loader's text with each listed file's checksum taken from the file."""
    renewed = []

    def entry(m):
        path = os.path.join(build, '_framework', m.group(2))
        if not os.path.isfile(path):
            sys.exit(f'the loader lists {m.group(2)}, which is not in the build')
        now = checksum(path)
        if now != m.group(3):
            renewed.append(m.group(2))
        return m.group(1) + now + m.group(4)

    with open(os.path.join(build, LOADER), encoding='utf-8') as f:
        text, listed = LISTED.subn(entry, f.read())
    if not listed:
        sys.exit('the loader lists no files: its format changed')
    return text, listed, renewed


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    build, out = sys.argv[1], sys.argv[2]
    if not os.path.isfile(os.path.join(build, '_framework', 'dotnet.js')):
        sys.exit(f'no built program in {build}')
    loader, listed, renewed = loader_for(build)
    count = size = 0
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for folder in FOLDERS:
            for root, _, names in os.walk(os.path.join(build, folder)):
                for name in sorted(names):
                    path = os.path.join(root, name)
                    inside = os.path.relpath(path, build).replace(os.sep, '/')
                    if inside == LOADER:
                        z.writestr(inside, loader)
                    else:
                        z.write(path, inside)
                    count += 1
                    size += os.path.getsize(path)
    print(f'checksums: {listed} listed, {len(renewed)} renewed {renewed}')
    print(f'{out}: {count} files, {size >> 20} MB unpacked, {os.path.getsize(out) >> 20} MB packed')


if __name__ == '__main__':
    main()
