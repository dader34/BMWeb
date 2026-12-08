#!/usr/bin/env python3
"""Write English labels for every keyword in BMW's coding (DATEN) files.

    tools/decompile/daten_map.py        -> app/renderer/data/datenmap.js

Values are mask-normalised: writing is (byte & ~mask) | (value << shift).
Keep this exact; the renderer does the arithmetic. Never talks to a car.
"""

import csv
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ncs_daten as N                                    # noqa: E402

OUT = 'app/renderer/data/datenmap.js'

# NCS Dummy's community keyword translations (revtor, IcemanBHE, joako et
# al.)
TRANSLATIONS = 'vendor/NCSDummy/Translations.csv'

# every chassis with coding data
CHASSIS = ('E36', 'E38', 'E39', 'E46', 'E52', 'E53', 'E60', 'E65',
           'E70', 'E83', 'E85', 'E89', 'K1X', 'K24', 'KH2', 'R50',
           'R56', 'RR1')


def load_translations():
    """Lowercased keyword -> English, without bracketed notes or identity rows."""
    out = {}
    # UTF-8, else CP1252
    try:
        enc = 'utf-8'
        with open(TRANSLATIONS, 'rb') as probe:
            try:
                probe.read().decode('utf-8')
            except UnicodeDecodeError:
                enc = 'cp1252'
        fh = open(TRANSLATIONS, newline='', encoding=enc)
    except OSError:
        print(f'WARNING: no {TRANSLATIONS} -- English labels will be '
              'absent; scripts/setup/fetch.sh --coding installs it',
              file=sys.stderr)
        return out
    with fh:
        for row in csv.reader(fh):
            if len(row) < 2 or row[0] in ('CONTRIBUTORS', 'LASTMODIFIED'):
                continue
            k = row[0].strip().lower()
            v = re.sub(r'\s*\[[^\]]*\]', '', row[1]).strip()
            if k and v and v.lower() != k:
                out[k] = v
    return out


def shift_of(mask: int) -> int:
    """The mask's trailing-zero count."""
    if not mask:
        return 0
    s = 0
    while not (mask >> s) & 1:
        s += 1
    return s


def read_module(paths):
    """Read every coding variant of one module; returns (variants, blocks, layouts)."""
    out = {}
    layouts = {}
    # BLOCKNR -> region name, shared by the variants
    blocks = {}
    for p in sorted(paths):
        raw = open(p, "rb").read()
        for bnr, bez in N.block_names(raw).items():
            blocks.setdefault(bnr, bez)
        rr = N.rows(raw, chassis=N.chassis_of(p))
        if not rr:
            continue
        fields = []
        for r in rr:
            if not r['name']:
                continue                       # unresolved id
            field = {
                'name': r['name'],
                'block': r['block'],
                'word': r['word'],
                'byte': r['byte'],
                'mask': r['mask'],
                'shift': shift_of(r['mask']),
                # (label, value): a mask-normalised number, or hex for a buffer
                'values': [[n, v] for n, v in r['psw']],
            }
            # per-byte masks, when not all 0xFF; 'mask' is then the first byte's
            if r.get('masks'):
                field['masks'] = r['masks']
            # 'd' decimal, 'a'/'A' ASCII, 'b' binary; hex is the default
            if r.get('unit') and r['unit'] != 'h':
                field['unit'] = r['unit']
            # value transforms on the assembled bytes, e.g. [["-",48]]
            if r.get('ops'):
                field['ops'] = [[op, n] for op, n in r['ops']]
            # a computed property (VIN, date, key): read-only
            if r.get('dir'):
                field['dir'] = True
            fields.append(field)
        if fields:
            out[os.path.basename(p).split('.')[-1]] = fields
            layouts[os.path.basename(p).split('.')[-1]] = N.layout(raw)

    # fold identical variants into one entry with all their coding indexes
    folded = {}
    for var, fields in out.items():
        lay = dict(layouts[var], index=None)
        key = json.dumps([fields, lay], sort_keys=True)
        folded.setdefault(key, []).append(var)
    variants = {}
    lay_out = {}
    for k, v in folded.items():
        name = '+'.join(sorted(v))
        variants[name] = json.loads(k)[0]
        lay = dict(layouts[v[0]])
        lay['index'] = sorted({i for var in v for i in layouts[var]['index']})
        lay_out[name] = lay
    return variants, blocks, lay_out


def main():
    """Write datenmap.js; run from the repository root."""
    trans = load_translations()
    words = set()
    for ch in CHASSIS:
        d = f'{N.DATEN}/{ch}'
        if not os.path.isdir(d):
            continue
        by_mod = {}
        for fn in sorted(os.listdir(d)):
            if '.C' in fn.upper():
                by_mod.setdefault(fn.split('.')[0].upper(), []).append(
                    f'{d}/{fn}')
        for paths in by_mod.values():
            variants, blocks, _ = read_module(paths)
            words.update(str(b).lower() for b in (blocks or {}).values())
            for fields in variants.values():
                for r in fields:
                    words.add(r['name'].lower())
                    words.update(str(n).lower() for n, _ in r['values'])
    i18n = {k: trans[k] for k in sorted(words) if k in trans}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w') as fh:
        fh.write('// GENERATED by tools/decompile/daten_map.py.\n'
                 '// BMW_DATEN_I18N: keyword -> English, from NCS Dummy\'s '
                 'Translations.csv, for every\n// keyword the coding files '
                 '(data/daten/<CHASSIS>.json) use. BMW_DATEN_MAP is empty:\n'
                 '// coding files are reached by NCS\'s own tables, never by '
                 'an SGBD\'s name.\n'
                 'window.BMW_DATEN_MAP={};\nwindow.BMW_DATEN_I18N=')
        json.dump(i18n, fh, separators=(',', ':'), sort_keys=True,
                  ensure_ascii=False)
        fh.write(';\n')
    print(f'{len(i18n)} English labels for {len(words)} keywords '
          f'-> {OUT} ({os.path.getsize(OUT) // 1024} KB)')


if __name__ == '__main__':
    sys.exit(main())
