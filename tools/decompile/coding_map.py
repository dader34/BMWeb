#!/usr/bin/env python3
"""Map the coding values ECUs name in their own SGBDs, and pair each read with its write.

    tools/decompile/coding_map.py            -> data/inpa-screens/_codingmap.json

Writes taking a binary buffer or file name are marked unsupported.
Reads generated metadata only; never talks to a car.
"""

import glob
import gzip
import json
import os
import re
import sys

SRC = 'data/ecu-src'
OUT = 'data/inpa-screens/_codingmap.json'
# the renderer's copy: only ECUs with named values
OUT_JS = 'app/renderer/data/codingmap.js'

READ_JOBS = ('CODIERUNG_LESEN', 'CODIERDATEN_LESEN', 'COD_LESEN')

# results that are not coding values
NOISE = re.compile(r'^(JOB_STATUS|_TEL|_SG|SG_)', re.I)

EDITABLE = ('int', 'real', 'string')


def strip_prefix(name: str) -> str:
    """The field name without STAT_/COD_ prefixes, for pairing a read with a write."""
    n = name.upper()
    for p in ('STAT_', 'STATUS_', 'COD_', 'CODIER_'):
        if n.startswith(p):
            n = n[len(p):]
    return n.rstrip('_')


def clean_comment(c: str) -> str:
    """The description without a leading "0 oder 1" / "0/1"."""
    c = (c or '').strip()
    c = re.sub(r'^\s*0\s*(oder|/|-|,)\s*1\s*[:,-]?\s*', '', c, flags=re.I)
    c = re.sub(r'^\s*\(?\s*0\s*=\s*\w+\s*,?\s*1\s*=\s*\w+\s*\)?\s*[:,-]?\s*',
               '', c, flags=re.I)
    return c.strip()


def is_switch(result: dict, comment: str) -> bool:
    """Whether the field holds only 0 or 1, judged from its comment."""
    if result.get('type') != 'int':
        return False
    return bool(re.match(r'^\s*0\s*(oder|/|-|,)\s*1\b', comment or '', re.I))


def mine(path):
    """Read one SGBD's named coding fields and paired write job.

    Args:
        path: The `data/ecu-src/<sgbd>.meta.json.gz` file.

    Returns:
        ``(sgbd, entry)``, or None when there is no named coding read.
    """
    sgbd = os.path.basename(path).split('.')[0]
    try:
        meta = json.loads(gzip.open(path).read())
    except Exception as e:
        print(f'WARNING: unreadable {path} ({type(e).__name__}: {e})',
              file=sys.stderr)
        return None
    jobs = meta.get('jobs') or {}

    reads = [n for n in jobs if n.upper() in READ_JOBS]
    if not reads:
        return None

    # use the read job naming the most values
    best, fields = None, []
    for r in reads:
        got = []
        for res in (jobs[r].get('results') or []):
            name = res.get('name') or ''
            if NOISE.match(name):
                continue
            comment = res.get('comment') or (res.get('comments') or [''])[0]
            got.append({
                'name': name,
                'stem': strip_prefix(name),
                'type': res.get('type'),
                'label': clean_comment(comment),
                'switch': is_switch(res, comment),
            })
        if len(got) > len(fields):
            best, fields = r, got
    if not fields:
        return None                      # a blob

    # the write, if one can be assembled
    write = None
    for n in sorted(jobs):
        u = n.upper()
        if 'SCHREIB' not in u or 'COD' not in u:
            continue
        args = jobs[n].get('arguments') or []
        if not args:
            continue
        kinds = {a.get('type') for a in args}
        supported = kinds.issubset(set(EDITABLE)) and 'binary' not in kinds
        # a lone file-name argument is a .COD path
        if len(args) == 1 and re.search(r'DATEI|FILE', args[0].get('name') or '', re.I):
            supported = False
        entry = {
            'job': n,
            'supported': supported,
            'args': [{
                'name': a.get('name'),
                'stem': strip_prefix(a.get('name') or ''),
                'type': a.get('type'),
                'label': clean_comment(a.get('comment')
                                       or (a.get('comments') or [''])[0]),
            } for a in args],
        }
        if not supported and write and write.get('supported'):
            continue                     # keep the better one
        write = entry
        if supported:
            break

    # pair each read value with the write argument it feeds
    if write:
        by_stem = {f['stem']: f['name'] for f in fields}
        for a in write['args']:
            a['from'] = by_stem.get(a['stem'])

    return sgbd, {
        'sgbd': sgbd,
        'read': best,
        'fields': fields,
        'write': write,
    }


def presentable(entry):
    """The entry's non-binary fields."""
    return [f for f in entry['fields'] if f['type'] != 'binary']


def main():
    """Write the map and the renderer's copy; run from the repository root."""
    out = {}
    for p in sorted(glob.glob(f'{SRC}/*.meta.json.gz')):
        got = mine(p)
        if got:
            out[got[0]] = got[1]

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w') as fh:
        json.dump(out, fh, separators=(',', ':'), sort_keys=True)

    # renderer's copy: named values only
    ship = {}
    for k, v in out.items():
        fields = presentable(v)
        if not fields:
            continue
        ship[k] = {'sgbd': v['sgbd'], 'read': v['read'], 'fields': fields,
                   'write': v.get('write')}
    os.makedirs(os.path.dirname(OUT_JS), exist_ok=True)
    with open(OUT_JS, 'w') as fh:
        fh.write('// GENERATED by tools/decompile/coding_map.py -- what each '
                 "ECU's coding MEANS,\n// mined from the SGBD's own result "
                 'names. Lazy-loaded by loadCodingMap().\n'
                 'window.BMW_CODING_MAP=')
        json.dump(ship, fh, separators=(',', ':'), sort_keys=True)
        fh.write(';\n')

    n_fields = sum(len(v['fields']) for v in out.values())
    n_write = sum(1 for v in out.values() if v.get('write'))
    n_ok = sum(1 for v in out.values()
               if (v.get('write') or {}).get('supported'))
    n_sw = sum(1 for v in out.values() for f in v['fields'] if f['switch'])
    print(f'{len(out)} ECUs describe their own coding')
    print(f'  {n_fields} named values ({n_sw} of them switches)')
    print(f'  {n_write} expose a coding write, {n_ok} of those assemblable '
          f'from named values')
    print(f'-> {OUT}')
    ship_fields = sum(len(v['fields']) for v in ship.values())
    print(f'{len(ship)} ECUs ship a readable coding page ({ship_fields} values); '
          f'{len(out) - len(ship)} return only an opaque blob')
    print(f'-> {OUT_JS}')


if __name__ == '__main__':
    sys.exit(main())
