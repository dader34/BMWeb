#!/usr/bin/env python3
"""Make B-Sys's coding names jar (helper/names.jar in the program pack).

  tools/export/bsys_coding_names.py NAMES_CHECKOUT OUT.jar

NAMES_CHECKOUT is a copy of the community coding names project (its names/ and
definitions/ folders). The jar has names/<CAFD id>.tsv, read by
tools/bsys/src/bmweb/esys/Names.java, and the licences of the data. Lines
are sorted by group and start with its address, then:

  tier start end mask value name versions             one name (tiers below)
  6D   start end mask default other                   a two-value setting's value names
  B/T  kind layout start end mask value name versions names by a group's layout, the
                                                      maker's own or another tool's

An empty start means a group's name, an empty value a setting's name.
"""
import collections
import glob
import gzip
import os
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

# the tiers, the best first; only a scoped name is proven for its versions
SCOPED, COMMUNITY, SHEET_NAMES, SHEETS, LEGACY = '1', '3', '5', '6', '7'
# rows by layout Names.java reads; the others only serve to make the data
LAYOUT_KINDS = {'G', 'F', 'V', 'W', 'X'}
HEX = re.compile(r'(?:[0-9A-Fa-f]{2})+')
VERSIONS = re.compile(r'-?\d{3}(_\d{3}){0,2}(-(\d{3}(_\d{3}){0,2})?)?')
# a name at the start of a sheet's comment: CAPITALS, or CamelCase standing alone
CAPITALS = re.compile(r'\s*([A-Z][A-Z0-9_]{2,})\b')
CAMEL = re.compile(r'\s*([A-Za-z]+[a-z][A-Z][A-Za-z0-9_]*)\s*(?:$|\(|-\s)')
NOT_NAMES = {'default', 'value', 'this', 'level', 'left', 'right', 'note', 'only', 'enable', 'disable'}
VALUE = re.compile(r'\((?:value|wert)\s*:\s*([^)]+)\)', re.I)
DEFAULT = re.compile(r'\(default\s*:\s*([^)]+)\)', re.I)
# a value's own number, which E-Sys shows already
VALUE_NUMBER = re.compile(r'^wert_\d+\s+')


def mask_bits(mask):
    """A mask as E-Sys writes it: eight bits and a b."""
    mask = (mask or '').strip()
    if re.fullmatch(r'[01]+b', mask, re.I):
        return mask.lower()
    if re.fullmatch(r'[0-9A-Fa-f]{1,2}', mask):
        return format(int(mask, 16), '08b') + 'b'
    return mask.lower()


def name_rows(path, tier):
    """(CAFD id, line) for each name in a names file."""
    for line in open(path, encoding='utf-8-sig'):
        if line.startswith('#') or not line.strip():
            continue
        cells = (line.rstrip('\r\n').split('\t') + [''] * 9)[:9]
        cafd, address, start, end, mask, value, name, _, versions = (c.strip() for c in cells)
        if cafd == 'cafd_id' or not name:
            continue
        spans = [v.strip() for v in versions.split(',') if v.strip()]
        if not all(VERSIONS.fullmatch(v) for v in spans):
            raise ValueError(f'{path}: versions {versions!r}')
        if value:
            name = VALUE_NUMBER.sub('', name)
        yield cafd.upper().zfill(8), (address.upper(), SCOPED if spans else tier, start, end,
                                      mask_bits(mask) if start else '', value.upper(), name, ','.join(spans))


def sheet_rows(path):
    """(CAFD id, line) for each name in a cheat sheet's comments."""
    for cafd in ET.parse(path).getroot().iter('cafd'):
        cid = (cafd.get('id') or '').upper().zfill(8)
        for group in cafd.iter('group'):
            for f in group.iter('function'):
                start, end = (f.get('start') or '').strip(), (f.get('end') or '').strip()
                if not start.isdigit() or not end.isdigit():
                    continue
                address = (group.get('id') or '').upper()
                field = (str(int(start)), str(int(end)), mask_bits(f.get('mask')))
                comment, value = (f.get('comment') or '').strip(), (f.text or '').strip()
                found = CAPITALS.match(comment) or CAMEL.match(comment)
                if found and found.group(1).lower() not in NOT_NAMES:
                    yield cid, (address, SHEETS, *field, '', found.group(1), '')
                named, default = VALUE.search(comment), DEFAULT.search(comment)
                if HEX.fullmatch(value):
                    if named:
                        yield cid, (address, SHEETS, *field, value.upper(), named.group(1).strip(), '')
                elif value and default and default.group(1).strip() != value:
                    yield cid, (address, SHEETS + 'D', *field, default.group(1).strip(), value)


def layout_rows(path, source):
    """The lines of a names-by-layout file."""
    with gzip.open(path, 'rt', encoding='utf-8') as f:
        for line in f:
            cells = line.rstrip('\r\n').split('\t')
            if cells[0] in LAYOUT_KINDS:
                kind, address, *rest = cells
                yield (address, source, kind, *rest)


def collect(checkout):
    """Every CAFD id's lines, the best source first."""
    names, definitions = os.path.join(checkout, 'names'), os.path.join(checkout, 'definitions')
    lines = collections.defaultdict(list)
    sources = [name_rows(p, COMMUNITY) for p in sorted(glob.glob(os.path.join(names, 'versioned', '*.tsv')))]
    plain = sorted(glob.glob(os.path.join(names, '*.tsv')))
    sources += [name_rows(p, LEGACY if os.path.basename(p).startswith('legacy_') else COMMUNITY) for p in plain]
    sources += [name_rows(p, SHEET_NAMES) for p in sorted(glob.glob(os.path.join(names, 'cheatsheet', '*.tsv')))]
    sources += [sheet_rows(p) for p in sorted(glob.glob(os.path.join(definitions, '**', '*.xml'), recursive=True))]
    for rows in sources:
        for cid, line in rows:
            lines[cid].append(line)
    for source, folder in (('B', 'bmw'), ('T', 'transferred')):
        for path in sorted(glob.glob(os.path.join(definitions, 'untrimmed', folder, '*.tsv.gz'))):
            lines[os.path.basename(path)[:8].upper()] += layout_rows(path, source)
    return lines


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    checkout, out = sys.argv[1:]
    lines = collect(checkout)
    if not lines:
        sys.exit(f'no names in {checkout}')
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for cid in sorted(lines):
            by_group = sorted(lines[cid], key=lambda line: line[0])
            unique = dict.fromkeys('\t'.join(line) for line in by_group)
            z.writestr(zipfile.ZipInfo(f'names/{cid}.tsv'), '\n'.join(unique) + '\n', zipfile.ZIP_DEFLATED, 9)
        for path in sorted(glob.glob(os.path.join(checkout, '**', '*'), recursive=True)):
            if os.path.basename(path) in ('LICENSE', 'README.md') and '/lib/' not in path:
                z.write(path, 'names/licences/' + os.path.relpath(path, checkout).replace(os.sep, '/'))
    print(f'{out}: {len(lines)} CAFD ids, {sum(map(len, lines.values()))} lines, {os.path.getsize(out) >> 10} KB')


if __name__ == '__main__':
    main()
