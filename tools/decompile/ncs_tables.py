#!/usr/bin/env python3
"""BMW's three plain-text chassis tables: SGFAM, AT and ZST.

These ship as latin-1 text with CRLF endings and `;` or `//` comments
(unlike SGET and the .C0x files, which are binary).

    python3 tools/decompile/ncs_tables.py            # summarise the corpus
    python3 tools/decompile/ncs_tables.py --write    # -> data/ncs-tables.json
    python3 tools/decompile/ncs_tables.py --check    # invariants, exit 1 on fail

- SGFAM.DAT: the ECU family map, one `S` row per control unit, with flags
  for which modules hold the central coding key (ZCS) and the vehicle order
  (FA).
- AT.000: `W` rows map an SA catalogue number to the equipment keywords it
  implies; `Z`/`A` rows are the time criteria (#MMYY).
- ZST.000: `H` rows carry three hex masks (GM 8, SA 16, VN 10) over the car's
  ZCS keys and the keywords that hold when they match.
- ZST.K00: the SA-number -> ZCS-bit encoding table, in the framed .C0x
  container (MONTAGEAUFTRAG section). It still has rows ZST.000 retired.
- SWTASW: keyword ids, the namespace SGET predicates test.

Keywords link them: ZCS keys -> ZST -> keywords, order SA numbers -> AT ->
keywords, and SWTASW gives each keyword the id an SGET predicate tests.
"""

import glob
import gzip
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # tools/
from _cli import parse_args                                     # noqa: E402

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
DATEN = os.path.join(ROOT, 'vendor', 'EC-APPS', 'NCSEXPER', 'DATEN')
OUT = os.path.join(ROOT, 'data', 'ncs-tables.json')
# a JS file assigning a global, loaded lazily by the renderer
OUT_JS = os.path.join(ROOT, 'app', 'renderer', 'data', 'tables.js')

# a keyword is an uppercase identifier
KEYWORD = re.compile(r'^[A-Z][A-Z0-9_]*$')
# a coding-index stamp (KMBI_CI_04), not an equipment option
CI_STAMP = re.compile(r'^(?P<sg>[A-Z0-9]+)_CI_(?P<idx>\d+)$')


def lines(path):
    """Decoded, comment-stripped, non-empty lines."""
    with open(path, encoding='latin-1') as fh:
        raw = fh.read()
    out = []
    for ln in raw.replace('\r\n', '\n').replace('\r', '\n').split('\n'):
        # strip trailing `//` and `;` comments
        for mark in ('//', ';'):
            i = ln.find(mark)
            if i >= 0:
                ln = ln[:i]
        ln = ln.rstrip()
        if ln.strip():
            out.append(ln)
    return out


def keywords_from(parts):
    """The identifier tokens in a row's tail."""
    return [p for p in parts if KEYWORD.match(p)]


# ---- SGFAM: the ECU family map --------------------------------------------

def parse_sgfam(path):
    """-> {SG: {asw, cabd, fa, zcs}} from `S <SG> <CABD> <C_SGBD> <ZCS> <FA>` rows.

    `asw` is the CABD column, `cabd` the C_SGBD column.
    """
    out = {}
    for ln in lines(path):
        p = ln.split()
        if len(p) < 4 or p[0] != 'S':
            continue
        sg, asw, cabd = p[1], p[2], p[3]
        # absent flags mean not a master
        zcs = len(p) > 4 and p[4] == '1'
        fa = len(p) > 5 and p[5] == '1'
        out[sg] = {'asw': asw, 'cabd': cabd, 'fa': fa, 'zcs': zcs}
    return out


# ---- AT: SA catalog number -> equipment keywords ---------------------------

def parse_at(path):
    """-> {'sa': {num: [keyword...]}, 'kw': {keyword: [num...]},
    'time': {mmyy: [keyword...]}}.

    `>>>` lines continue the row above. Conditional `W` rows are left out of
    `sa`/`kw`.
    """
    sa, kw, time = {}, {}, {}
    rows = []
    into = None            # the keyword list a `>>>` line continues
    for ln in lines(path):
        p = ln.split()
        if p and p[0] == '>>>':
            if rows and rows[-1] is not None:
                for n in keywords_from(p[1:]):
                    if n not in rows[-1]['kw']:
                        rows[-1]['kw'].append(n)
            if into is not None:
                owner, key = into
                for n in keywords_from(p[1:]):
                    if n not in owner[key]:
                        owner[key].append(n)
                    if owner is sa:
                        kw.setdefault(n, [])
                        if key not in kw[n]:
                            kw[n].append(key)
            continue
        into = None
        rows.append(_at_row(p))
        if len(p) >= 2 and p[0] in ('Z', 'A') and \
                re.fullmatch(r'#\d{4}', p[1]):
            code = p[1][1:]
            time.setdefault(code, [])
            for n in keywords_from(p[2:]):
                if n not in time[code]:
                    time[code].append(n)
            into = (time, code)
            continue
        if len(p) < 2 or p[0] != 'W':
            continue
        num = p[1]
        if not num.isdigit():
            continue
        tail = p[2:]
        # skip conditional rows
        if tail and tail[0].startswith('='):
            continue
        names = keywords_from(tail)
        if not names:
            continue
        # strip zero padding (0261 -> 261)
        num = str(int(num))
        sa.setdefault(num, [])
        for n in names:
            if n not in sa[num]:
                sa[num].append(n)
            kw.setdefault(n, [])
            if num not in kw[n]:
                kw[n].append(num)
        into = (sa, num)
    return {'sa': sa, 'kw': kw, 'time': time,
            'rows': [r for r in rows if r is not None]}


def _at_row(p):
    """One AT row as {k, code, date, cond, kw}, or None.

    Dates are `V0302` (before) or `N0302` (from); `=185` is an order-code
    condition.
    """
    if len(p) < 2 or p[0] not in ('W', 'E', 'H', 'K', 'Z', 'A'):
        return None
    kind, code, rest = p[0], p[1], p[2:]
    if kind in ('Z', 'A'):
        if not re.fullmatch(r'#\d{4}', code):
            return None
        return {'k': kind, 'code': code[1:], 'date': None, 'cond': None,
                'kw': keywords_from(rest)}
    date = cond = None
    if rest and re.fullmatch(r'[VN]\d{4}', rest[0]):
        date, rest = rest[0], rest[1:]
    if rest and rest[0].startswith('='):
        cond, rest = rest[0][1:], rest[1:]
    return {'k': kind, 'code': code.upper(), 'date': date, 'cond': cond,
            'kw': keywords_from(rest)}


# ---- ZST: ZCS key bits -> equipment keywords -------------------------------

def parse_zst(path):
    """-> [{key, date, gm, sa, vn, keywords, names, ci, empty}].

    Rows are `H <key> <date> <GM:8> <SA:16> <VN:10> <flag> <keywords...>`;
    all-zero (retired) rows are marked empty.
    """
    rows = []
    for ln in lines(path):
        p = ln.split()
        if len(p) < 6 or p[0] != 'H':
            continue
        key, date, gm, sa, vn = p[1], p[2], p[3], p[4], p[5]
        if not (re.fullmatch(r'[0-9A-Fa-f]{8}', gm)
                and re.fullmatch(r'[0-9A-Fa-f]{16}', sa)
                and re.fullmatch(r'[0-9A-Fa-f]{10}', vn)):
            continue
        names = keywords_from(p[7:] if len(p) > 7 else [])
        ci = {}
        opts = []
        for n in names:
            m = CI_STAMP.match(n)
            if m:
                ci[m.group('sg')] = int(m.group('idx'))
            else:
                opts.append(n)
        rows.append({
            'key': key, 'date': date,
            'gm': gm.upper(), 'sa': sa.upper(), 'vn': vn.upper(),
            'keywords': opts,
            'names': names,
            'ci': ci,
            'empty': not (int(gm, 16) or int(sa, 16) or int(vn, 16)),
        })
    return rows


# ---- ZST.K00: SA catalog number -> the ZCS bits that option sets -----------

def _k00_fields(sig, payload):
    """Decode one K00 record by its signature; `A` is a length-prefixed mask (hex)."""
    import struct
    from ncs_daten import parse_signature
    out = []
    i = 0
    for f in parse_signature(sig):
        c = f['code']
        if f['repeating']:
            n = struct.unpack_from('<H', payload, i)[0]
            i += 2
            fmt, size = {'W': ('<H', 2), 'B': ('<B', 1), 'L': ('<I', 4)}[c]
            out.append([struct.unpack_from(fmt, payload, i + k * size)[0]
                        for k in range(n)])
            i += n * size
        elif c == 'S':
            j = payload.index(b'\0', i)
            out.append(payload[i:j].decode('latin-1'))
            i = j + 1
        elif c == 'A':
            n = payload[i]
            out.append(payload[i + 1:i + 1 + n].hex().upper())
            i += 1 + n
        elif c in ('B', 'W', 'L'):
            fmt, size = {'W': ('<H', 2), 'B': ('<B', 1), 'L': ('<I', 4)}[c]
            out.append(struct.unpack_from(fmt, payload, i)[0])
            i += size
        else:
            raise ValueError(f'K00 signature code {c!r}')
    if i != len(payload):
        raise ValueError(f'K00 record not fully consumed ({i}/{len(payload)})')
    return out


def parse_sabits(path):
    """-> [{key, gm, sa, vn}]: each SA number's masks, from MONTAGEAUFTRAG.

    Skip records that fail to decode; never guess a mask.
    """
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from ncs_daten import records, schema
    with open(path, 'rb') as fh:
        data = fh.read()
    secs = {v['seq']: v for v in schema(data).values()}
    rows = []
    for seq, payload, _off in records(data):
        sec = secs.get(seq)
        if not sec or sec['name'] != 'MONTAGEAUFTRAG':
            continue
        try:
            vals = dict(zip(sec['fields'], _k00_fields(sec['sig'], payload)))
        except Exception:
            continue
        key, gm, sa, vn = (vals.get('SALA'), vals.get('GMS', ''),
                           vals.get('SAS', ''), vals.get('VNS', ''))
        if not key or not key.isdigit():
            continue
        if not (len(gm) == 8 and len(sa) == 16 and len(vn) == 10):
            continue
        # all-zero rows are retired; never match them
        if not (int(gm, 16) or int(sa, 16) or int(vn, 16)):
            continue
        rows.append({'key': key, 'gm': gm, 'sa': sa, 'vn': vn})
    return rows


# ---- identity jobs ----
# Jobs declaring the three coding-key results or a vehicle-order result.

ECU_SRC = os.path.join(ROOT, 'data', 'ecu-src')

# the three coding keys, by role; the third is spelled VM or VN
KEY_ROLES = (re.compile(r'^GM$', re.I),
             re.compile(r'^SA$', re.I),
             re.compile(r'^V[NM]$', re.I))
FA_RESULT = re.compile(r'FAHRZEUGAUFTRAG|STANDARD_FA', re.I)
# a write is never an identity read
WRITE_NAME = re.compile(r'SCHREIBEN|STEUERN|AUFTRAG_|_LOESCHEN|RESET', re.I)


def identity_jobs():
    """-> {sgbd: {'zcs': [{job, keys}], 'fa': [{job, result}]}}"""
    out = {}
    for path in sorted(glob.glob(os.path.join(ECU_SRC, '*.meta.json.gz'))):
        sgbd = os.path.basename(path).split('.')[0]
        try:
            with gzip.open(path) as fh:
                meta = json.load(fh)
        except Exception:
            continue
        for job, spec in (meta.get('jobs') or {}).items():
            if WRITE_NAME.search(job):
                continue
            names = [r.get('name') for r in (spec.get('results') or [])
                     if isinstance(r, dict) and r.get('name')]
            keys = [next((n for n in names if role.match(n)), None)
                    for role in KEY_ROLES]
            if all(keys):
                out.setdefault(sgbd, {}).setdefault('zcs', []).append(
                    {'job': job,
                     'keys': {'gm': keys[0], 'sa': keys[1], 'vn': keys[2]}})
                continue
            fa = next((n for n in names if FA_RESULT.search(n)), None)
            if fa:
                out.setdefault(sgbd, {}).setdefault('fa', []).append(
                    {'job': job, 'result': fa})
    return out


# ---- corpus ----------------------------------------------------------------

def corpus():
    """-> {CHASSIS: {kind: path}}, the chassis taken from the file name."""
    found = {}
    pats = [
        (re.compile(r'^([A-Z0-9]+)SGFAM\.DAT$'), 'sgfam'),
        (re.compile(r'^([A-Z0-9]+)AT\.000$'), 'at'),
        (re.compile(r'^([A-Z0-9]+)ZST\.000$'), 'zst'),
        (re.compile(r'^([A-Z0-9]+)ZST\.K00$'), 'sabits'),
        (re.compile(r'^([A-Z0-9]+)SGVT\.000$'), 'sgvt'),
    ]
    for dirpath, _, names in os.walk(DATEN):
        # the chassis's own directory wins over a sibling's copy
        own = os.path.basename(dirpath).upper()
        for n in sorted(names):
            for pat, kind in pats:
                m = pat.match(n.upper())
                if not m:
                    continue
                ch = m.group(1)
                path = os.path.join(dirpath, n)
                if kind in found.get(ch, {}) and ch != own:
                    continue
                found.setdefault(ch, {})[kind] = path
    return found


def parse_asw(chassis):
    """-> {KEYWORD: id} from the chassis's SWTASW table (the ids SGET tests), or {}."""
    import glob as _glob
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import ncs_daten as N
    out = {}
    for path in sorted(_glob.glob(os.path.join(DATEN, chassis, '*'))):
        if not re.fullmatch(r'SWTASW\d+\.dat', os.path.basename(path), re.I):
            continue
        data = open(path, 'rb').read()
        sec = N.schema(data).get('SWT_EINTRAG')
        if not sec:
            continue
        for seq, payload, _at in N.records(data):
            if seq != sec['seq']:
                continue
            try:
                keyid, keyword = N.parse_payload(sec['sig'] or 'WS', payload)
            except (ValueError, IndexError):
                continue
            out[str(keyword).upper()] = keyid
        break
    return out


# ---- SGVT: module version -> keywords, and the order check ----------------

def parse_sgvt(path):
    """-> [{fam, cbd, exprHex, asw: [id...]}], in file order.

    VERSIONS_ASW records add keyword ids to the row before them;
    AUFTRAGSAUSDRUCK2 continues its predicate.
    """
    import struct
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import ncs_daten as N
    data = open(path, 'rb').read()
    secs = N.schema(data)
    head = secs.get('AUFTRAGSAUSDRUCK')
    cont = secs.get('AUFTRAGSAUSDRUCK2')
    vers = secs.get('VERSIONS_ASW')
    if not head:
        return []
    rows = []

    def expr_of(b, i):
        n = b[i]
        return b[i + 1:i + 1 + n]

    for seq, payload, _at in N.records(data):
        b = bytes(payload)
        if seq == head['seq']:
            j = b.index(b'\0')
            fam = b[:j].decode('latin-1')
            k = b.index(b'\0', j + 1)
            cbd = b[j + 1:k].decode('latin-1')
            rows.append({'fam': fam.upper(), 'cbd': cbd.upper(),
                         'expr': expr_of(b, k + 1), 'asw': []})
        elif cont and seq == cont['seq'] and rows:
            rows[-1]['expr'] += expr_of(b, 0)
        elif vers and seq == vers['seq'] and rows:
            n = struct.unpack_from('<H', b, 0)[0]
            rows[-1]['asw'] += list(struct.unpack_from('<%dH' % n, b, 2))
    for r in rows:
        r['exprHex'] = r.pop('expr').hex().upper()
    return rows


def build():
    """{chassis: {asw, sgfam, at, zst, sabits, sgvt}}, keys present per file found."""
    out = {}
    for ch, paths in sorted(corpus().items()):
        entry = {}
        asw = parse_asw(ch)
        if asw:
            entry['asw'] = asw
        if 'sgfam' in paths:
            entry['sgfam'] = parse_sgfam(paths['sgfam'])
        if 'at' in paths:
            entry['at'] = parse_at(paths['at'])
        if 'zst' in paths:
            entry['zst'] = parse_zst(paths['zst'])
        if 'sabits' in paths:
            entry['sabits'] = parse_sabits(paths['sabits'])
        if 'sgvt' in paths:
            entry['sgvt'] = parse_sgvt(paths['sgvt'])
        if entry:
            out[ch] = entry
    return out


def main():
    """CLI entry: summarise, --check or --write the tables."""
    ns = parse_args(__doc__,
                    flags={'--write': 'write data/ncs-tables.json and the renderer JS',
                           '--check': 'verify the invariants; exit 1 on failure'})
    data = build()
    idents = identity_jobs()
    if not data:
        sys.exit(f'no SGFAM/AT/ZST files under {DATEN} '
                 '(run scripts/setup/fetch.sh)')

    write = ns.write
    check = ns.check

    masters = 0
    for ch, e in sorted(data.items()):
        sgfam = e.get('sgfam') or {}
        fa = [k for k, v in sgfam.items() if v['fa']]
        zcs = [k for k, v in sgfam.items() if v['zcs']]
        masters += len(set(fa) | set(zcs))
        if not check:
            print(f"  {ch:6s} "
                  f"{len(sgfam):3d} SG  "
                  f"{len(e.get('at', {}).get('sa', {})):4d} SA  "
                  f"{len(e.get('zst', [])):4d} ZST  "
                  f"{len(e.get('sabits', [])):4d} SAbits"
                  + (f"  FA:{','.join(sorted(fa))}" if fa else '')
                  + (f"  ZCS:{','.join(sorted(zcs))}" if zcs else ''))

    n_jobs = sum(len(v.get('zcs', [])) + len(v.get('fa', []))
                 for v in idents.values())
    print(f'{len(data)} chassis, {masters} identity-master ECUs; '
          f'{n_jobs} identity jobs on {len(idents)} SGBDs')

    if check:
        bad = 0
        # ZST keywords must reach AT numbers, or the tables are misread
        crossed = 0
        for ch, e in data.items():
            at_kw = set((e.get('at') or {}).get('kw') or {})
            zst_kw = {k for r in e.get('zst') or [] for k in r['keywords']}
            crossed += len(at_kw & zst_kw)
        # most ZST keywords have no SA number; the link must just work
        if crossed < 12:
            print(f'FAIL: only {crossed} ZST keywords resolve to an SA '
                  'number (expected at least 12)')
            bad += 1
        # known E39 key must decode to these SA numbers
        e39 = data.get('E39', {})
        held = set()
        for r in e39.get('sabits') or []:
            ok = None
            for field, key in (('gm', '54930000'),
                               ('sa', '55A0001A914D9167'),
                               ('vn', '4B10100009')):
                m = r[field]
                if not int(m, 16):
                    continue
                if any((int(k, 16) & int(c, 16)) != int(c, 16)
                       for k, c in zip(key, m)):
                    ok = False
                    break
                ok = True
            if ok:
                held.add(str(int(r['key'])))
        want = {'194', '223', '316', '364', '403', '645', '677'}
        if not want <= held:
            print(f'FAIL: E39 K00 inversion missing {sorted(want - held)}')
            bad += 1
        # no identity master would disable the identity screen
        if not masters:
            print('FAIL: no FA/ZCS master ECU in any SGFAM')
            bad += 1
        for ch, e in data.items():
            for r in e.get('zst') or []:
                for f, w in (('gm', 8), ('sa', 16), ('vn', 10)):
                    if len(r[f]) != w:
                        print(f'FAIL: {ch} ZST {r["key"]} {f} width {len(r[f])}')
                        bad += 1
                        break
        # an empty identity index means every identity read finds nothing
        if not idents:
            print('FAIL: no SGBD declares an identity job')
            bad += 1
        for sgbd, v in idents.items():
            for row in v.get('zcs', []):
                if set(row['keys']) != {'gm', 'sa', 'vn'}:
                    print(f'FAIL: {sgbd} {row["job"]} bad key roles')
                    bad += 1
        if bad:
            sys.exit(1)
        print(f'table invariants OK ({crossed} keywords bridge ZST -> AT, '
              f'{n_jobs} identity jobs)')

    if write:
        os.makedirs(os.path.dirname(OUT), exist_ok=True)
        payload = dict(data)
        payload['_identity'] = idents
        with open(OUT, 'w') as fh:
            json.dump(payload, fh, separators=(',', ':'), sort_keys=True)
        print(f'wrote {OUT} ({os.path.getsize(OUT)} bytes)')

        os.makedirs(os.path.dirname(OUT_JS), exist_ok=True)
        with open(OUT_JS, 'w') as fh:
            fh.write('// BMW chassis tables: SGFAM (ECU family + identity '
                     'masters), AT (SA number -> keywords),\n')
            fh.write('// ZST (ZCS key bits -> keywords), SABITS (SA number '
                     '-> ZCS key bits, from ZST.K00).\n')
            fh.write('// Generated by tools/decompile/ncs_tables.py '
                     '-- do not edit by hand.\n')
            fh.write('window.BMW_TABLES=')
            json.dump(payload, fh, separators=(',', ':'), sort_keys=True)
            fh.write(';\n')
        print(f'wrote {OUT_JS} ({os.path.getsize(OUT_JS)} bytes)')


if __name__ == '__main__':
    main()
