#!/usr/bin/env python3
"""Build the WinKFP program pack: the program image mapped from its base,
its import slots, and its layout, as one gzip.

  tools/export/winkfp_program_pack.py WINKFPT.EXE OUT.bin.gz

Layout before gzip: u32 header length, JSON header, image bytes.
"""
import gzip
import json
import os
import struct
import sys

import pefile


def main():
    exe, out = sys.argv[1], sys.argv[2]
    pe = pefile.PE(exe)
    base = pe.OPTIONAL_HEADER.ImageBase
    image = pe.get_memory_mapped_image()
    imports = {}
    for d in getattr(pe, 'DIRECTORY_ENTRY_IMPORT', []):
        dll = d.dll.decode().lower()
        for i in d.imports:
            imports[f'{i.address:x}'] = [dll, i.name.decode() if i.name else f'#{i.ordinal}']
    data = open(exe, 'rb').read()
    head = {
        'base': base,
        'entry': base + pe.OPTIONAL_HEADER.AddressOfEntryPoint,
        'size': pe.OPTIONAL_HEADER.SizeOfImage,
        'resourceRva': pe.OPTIONAL_HEADER.DATA_DIRECTORY[2].VirtualAddress,
        'sections': [
            {'start': base + s.VirtualAddress, 'end': base + s.VirtualAddress + s.Misc_VirtualSize,
             'exec': bool(s.Characteristics & 0x20000000)}
            for s in pe.sections
        ],
        'exe': {'size': len(data), 'tail': data[-16:].hex()},
        'imports': imports,
    }
    h = json.dumps(head).encode()
    with gzip.open(out, 'wb', compresslevel=9) as f:
        f.write(struct.pack('<I', len(h)) + h + image)
    print(f'{out}: {os.path.getsize(out)} bytes')


if __name__ == '__main__':
    main()
