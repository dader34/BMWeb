#!/usr/bin/env python3
"""Pack the built Workshop program for the browser into one zip.

  tools/export/workshop_program_pack.py BUILD_DIR OUT.zip

BUILD_DIR is a built Workshop folder; its _framework (the program) and img
(its icons) folders go in under those names. The page fetches the zip from
the mirrors as ista/workshop/<version>/program-<n>.zip and keeps its files in
the browser. A changed program needs a new <n>, here and in the page
(PROGRAM_PACK in app/renderer/workshop/draw.mjs).
"""
import os
import sys
import zipfile

FOLDERS = ('_framework', 'img')


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    build, out = sys.argv[1], sys.argv[2]
    if not os.path.isfile(os.path.join(build, '_framework', 'dotnet.js')):
        sys.exit(f'no built program in {build}')
    count = size = 0
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for folder in FOLDERS:
            for root, _, names in os.walk(os.path.join(build, folder)):
                for name in sorted(names):
                    path = os.path.join(root, name)
                    z.write(path, os.path.relpath(path, build).replace(os.sep, '/'))
                    count += 1
                    size += os.path.getsize(path)
    print(f'{out}: {count} files, {size >> 20} MB unpacked, {os.path.getsize(out) >> 20} MB packed')


if __name__ == '__main__':
    main()
