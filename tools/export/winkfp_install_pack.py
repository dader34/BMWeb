#!/usr/bin/env python3
"""Pack the WinKFP install for the browser into one zip.

  tools/export/winkfp_install_pack.py MANIFEST.json NFS_DIR SP_DATEN_DIR OUT.zip

MANIFEST.json is winkfp_install_manifest.py's output; develop.json beside it
goes in too. The zip holds:

  nfs-manifest.json, develop.json
  nfs/<path>          the install's own files (not the manuals in DOKU)
  sp-daten/<path>     each family's small files (tables, history, hardware
                      list); its program and data files (.0PA, .0DA, ...) stay
                      out and are fetched when a flash needs one

One download instead of hundreds of small ones, which Hugging Face rate
limits. Every file is checked against the size the manifest gives.
"""
import json
import os
import re
import sys
import zipfile

# program and data files: extension 0 + two letters (.0PA, .0DA, .0BA, ...)
FLASH = re.compile(r'\.0[a-z]{2}$', re.I)


def main():
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    manifest_path, nfs, spd, out = sys.argv[1:]
    manifest = json.load(open(manifest_path))
    develop_path = os.path.join(os.path.dirname(manifest_path), 'develop.json')
    files = 0
    raw = 0
    tmp = out + '.part'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        z.write(manifest_path, 'nfs-manifest.json')
        if os.path.exists(develop_path):
            z.write(develop_path, 'develop.json')
        for entry in manifest:
            rel, size = entry[0], entry[1]
            family = entry[2] if len(entry) > 2 else None
            if size < 0 or rel.startswith('@'):
                continue
            if family:
                if FLASH.search(family):
                    continue
                src, name = os.path.join(spd, family), f'sp-daten/{family}'
            else:
                if rel.upper().startswith('DOKU/'):
                    continue
                src, name = os.path.join(nfs, rel), f'nfs/{rel}'
            data = open(src, 'rb').read()
            if len(data) != size:
                sys.exit(f'error: {src} is {len(data)} bytes, the manifest says {size}')
            z.writestr(name, data)
            files += 1
            raw += size
    os.replace(tmp, out)
    print(f'{files} files, {raw / 1e6:.1f} MB -> {out} ({os.path.getsize(out) / 1e6:.1f} MB)')


if __name__ == '__main__':
    main()
