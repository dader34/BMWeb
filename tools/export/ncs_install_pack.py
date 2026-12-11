#!/usr/bin/env python3
"""Build the NCS Expert install pack: the install's folders as one zip, each
file at its path under the install (CFGDAT/COAPI.INI, DATEN/E46/...).

  tools/export/ncs_install_pack.py NCSEXPER-DIR OUT.zip

Left out: the program and its DLLs (the program pack holds the program), the
help file and logs.
"""
import os
import sys
import zipfile

SKIP_EXT = {'.exe', '.dll', '.chm', '.log', '.ico'}


def main():
    root, out = sys.argv[1], sys.argv[2]
    names = []
    for base, dirs, files in os.walk(root):
        dirs.sort()
        rel = os.path.relpath(base, root).replace(os.sep, '/')
        if rel != '.':
            names.append((rel + '/', None))
        for f in sorted(files):
            if os.path.splitext(f)[1].lower() in SKIP_EXT:
                continue
            names.append((f if rel == '.' else f'{rel}/{f}', os.path.join(base, f)))
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name, path in names:
            # a fixed date, so the same install gives the same zip
            info = zipfile.ZipInfo(name, (2012, 8, 6, 0, 0, 0))
            if path is None:
                z.writestr(info, b'')
                continue
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, open(path, 'rb').read())
    print(f'{out}: {len(names)} entries, {os.path.getsize(out)} bytes')


if __name__ == '__main__':
    main()
