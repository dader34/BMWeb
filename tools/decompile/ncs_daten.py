#!/usr/bin/env python3
"""BMW's coding description files (.C0x), decoded.

    tools/decompile/ncs_daten.py LSZ.C26          # one file, full listing
    tools/decompile/ncs_daten.py --corpus         # coverage over all of them
    tools/decompile/ncs_daten.py --validate       # names vs the SGBDs' own

Decodes NCS coding description files: which bit at which address carries
which coding function, and the values each function can take.

- After the schema the file is one stream of framed records:
  <u8 len> <u8 seq> <u8 00> <payload> <u8 xor>, where seq indexes the
  schema's section list and xor covers everything before it.
- Payload fields follow the section's signature: {X} optional (flag byte),
  (X) repeating (u16 LE count), L/W/B u32/u16/u8 LE, S a NUL-terminated string.
- PARZUWEISUNG_PSW1 records after an FSW record are its value list.
- Use the chassis's own keyword tables (SWTFSW/SWTPSW in its directory). A
  wrong table still resolves every id, to plausible but wrong names.
- E39's ACC files decode to names of another module; the source is wrong,
  not the reader.
Read-only: decodes files on disk, never talks to a car.
"""

import argparse
import glob
import json
import os
import re
import sys
from typing import Set

DATEN = 'vendor/EC-APPS/NCSEXPER/DATEN'

KIND_NAME = 3
KIND_SIG = 4
KIND_FIELDS = 5


def strings(data):
    """Every NUL-terminated printable run, with the header bytes before it."""
    out = []
    for m in re.finditer(rb'[\x20-\x7e]{1,120}\x00', data):
        s = m.group()[:-1].decode('latin1')
        i = m.start()
        if i < 5:
            continue
        ln, _, kind, seq, _ = data[i - 5:i]
        out.append({'at': i, 'kind': kind, 'seq': seq, 'text': s,
                    'named': kind == KIND_NAME and ln == len(s) + 3})
    return out


def parse_signature(sig):
    """A type signature into a list of {code, optional, repeating}."""
    out = []
    i = 0
    while i < len(sig):
        c = sig[i]
        if c == '{':
            j = sig.index('}', i)
            for k in sig[i + 1:j]:
                out.append({'code': k, 'optional': True, 'repeating': False})
            i = j + 1
        elif c == '(':
            j = sig.index(')', i)
            for k in sig[i + 1:j]:
                out.append({'code': k, 'optional': False, 'repeating': True})
            i = j + 1
        else:
            out.append({'code': c, 'optional': False, 'repeating': False})
            i += 1
    return out


def schema(data):
    """The file's declared sections: name -> {name, seq, sig, fields}."""
    secs = {}
    cur = None
    for s in strings(data):
        if s['named']:
            cur = {'name': s['text'], 'seq': s['seq'], 'sig': '', 'fields': []}
            secs[s['text']] = cur
        elif cur is not None and not cur['sig'] \
                and re.fullmatch(r'[LWBSA(){}]+', s['text']):
            cur['sig'] = s['text']
        elif cur is not None and not cur['fields'] and ',' in s['text'] \
                and re.fullmatch(r'[A-Z0-9_,]+', s['text']):
            cur['fields'] = [f.strip() for f in s['text'].split(',')]
        elif cur is not None and not cur['fields'] and not cur['sig'] \
                and re.fullmatch(r'[A-Z0-9_]+', s['text']):
            cur['fields'] = [s['text']]     # a lone field, e.g. WERT
    return secs


def records(data):
    """Every framed record: (seq, payload, offset), resyncing byte by byte."""
    out = []
    i = 0
    n = len(data)
    while i + 4 <= n:
        ln, seq, z = data[i], data[i + 1], data[i + 2]
        if z == 0 and seq <= 31 and i + 4 + ln <= n:
            x = 0
            for b in data[i:i + 3 + ln]:
                x ^= b
            if x == data[i + 3 + ln]:
                out.append((seq, data[i + 3:i + 3 + ln], i))
                i += 4 + ln
                continue
        i += 1
    return out


def _take(code, p, i):
    """Read one field of type `code` at `i`; returns (value, next offset).

    Raises ValueError on a short field or unknown code.
    """
    if code == 'L':
        if i + 4 > len(p):
            raise ValueError('short L')
        return int.from_bytes(p[i:i + 4], 'little'), i + 4
    if code == 'W':
        if i + 2 > len(p):
            raise ValueError('short W')
        return int.from_bytes(p[i:i + 2], 'little'), i + 2
    if code == 'B':
        if i >= len(p):
            raise ValueError('short B')
        return p[i], i + 1
    if code == 'S':
        j = p.index(0, i)
        return p[i:j].decode('latin1'), j + 1
    if code == 'A':
        # u8 length, then 5-byte ops (op char + u32 LE operand)
        if i >= len(p):
            raise ValueError('short A')
        ln = p[i]
        i += 1
        if i + ln > len(p):
            raise ValueError('bad A length')
        content = p[i:i + ln]
        ops = []
        for j in range(0, len(content) - (len(content) % 5), 5):
            op = chr(content[j])
            operand = int.from_bytes(content[j + 1:j + 5], 'little')
            ops.append((op, operand))
        return ops, i + ln
    raise ValueError(f'unsupported code {code}')


def _apply_ops(value, ops):
    """Apply a CABD OPERATION list to a 32-bit value, in order."""
    for op, n in ops:
        if op == '!':
            value ^= 0xFFFFFFFF
        elif op == '&':
            value &= n
        elif op == '*':
            value *= n
        elif op == '+':
            value += n
        elif op == '-':
            value -= n
        elif op == '/':
            value = value // n if n else value
        elif op == '>':
            value = (value >> n) & ((1 << (32 - n)) - 1) if 0 <= n < 32 else value
        elif op == '^':
            value ^= n
        elif op == '|':
            value |= n
    return value & 0xFFFFFFFF


# EINHEIT byte -> format: hex, decimal, ASCII, binary
_EINHEIT = {0x68: 'h', 0x64: 'd', 0x61: 'a', 0x41: 'A', 0x62: 'b'}


def _unit(ein):
    """One EINHEIT byte to its format char, defaulting to hex."""
    if ein is None:
        return 'h'
    return _EINHEIT.get(ein, chr(ein) if 0x20 <= ein < 0x7f else 'h')


def parse_payload(sig, p):
    """Parse a payload under its signature; it must match exactly."""
    vals = []
    i = 0
    for f in parse_signature(sig):
        if f['optional']:
            if i >= len(p) or p[i] not in (0, 1):
                raise ValueError('bad flag')
            present = p[i] == 1
            i += 1
            if not present:
                vals.append(None)
                continue
            v, i = _take(f['code'], p, i)
            vals.append(v)
        elif f['repeating']:
            if i + 2 > len(p):
                raise ValueError('short count')
            cnt = int.from_bytes(p[i:i + 2], 'little')
            i += 2
            seq = []
            for _ in range(cnt):
                v, i = _take(f['code'], p, i)
                seq.append(v)
            vals.append(seq)
        else:
            v, i = _take(f['code'], p, i)
            vals.append(v)
    if i != len(p):
        raise ValueError('length mismatch')
    return vals


def _load_swt(path):
    """One SWT keyword table: id -> name (a u16 id directly before each name)."""
    if not os.path.exists(path):
        return {}
    data = open(path, 'rb').read()
    out = {}
    head = data.find(b'KEYID,KEYWORD\x00')
    start = head + 14 if head >= 0 else 0
    # a keyword may start with a digit ("4_zylinder_benziner")
    for m in re.finditer(rb'([A-Za-z0-9][A-Za-z0-9_/]{1,60})\x00', data[start:]):
        i = m.start() + start
        if i < 2:
            continue
        out[int.from_bytes(data[i - 2:i], 'little')] = m.group(1).decode()
    return out


_TABLES = {}


def _tables(kind, chassis=None):
    """Keyword tables by suffix ('01', '06', ...), the chassis's own first."""
    key = (kind, chassis)
    if key not in _TABLES:
        found = {}
        roots = [f'{DATEN}/{chassis}'] if chassis else []
        roots += [DATEN] + sorted(glob.glob(f'{DATEN}/*'))
        for root in roots:
            if not os.path.isdir(root):
                continue
            # name case varies between releases, so match the name, not a glob
            for p in sorted(glob.glob(f'{root}/*')):
                m = re.fullmatch(rf'SWT{kind}(\d+)\.dat', os.path.basename(p),
                                 re.I)
                if m and m.group(1) not in found:
                    found[m.group(1)] = _load_swt(p)
            if chassis and root.endswith(f'/{chassis}') and found:
                break
        _TABLES[key] = found
    return _TABLES[key]


def fsw_tables(chassis=None):
    """Function-keyword tables."""
    return _tables('FSW', chassis)


def psw_tables(chassis=None):
    """Parameter-keyword tables."""
    return _tables('PSW', chassis)


def keywords():
    """The SWTFSW01 table."""
    return fsw_tables().get('01', {})


def chassis_of(path):
    """The chassis directory a file sits in, which names its keyword table."""
    d = os.path.basename(os.path.dirname(os.path.abspath(path)))
    return d if re.fullmatch(r'[A-Z0-9]{3}', d) else None


def block_names(data):
    """BLOCKNR -> its name, from the coding, manufacturer and reserved block
    sections."""
    secs = schema(data)
    out = {}
    for name in ('CODIERDATENBLOCK', 'HERSTELLERDATENBLOCK',
                 'RESERVIERTDATENBLOCK'):
        sec = secs.get(name)
        if not sec:
            continue
        sig = sec['sig'] or '{L}LWS'
        for seq, pay, _off in records(data):
            if seq != sec['seq']:
                continue
            try:
                v = parse_payload(sig, pay)
            except ValueError:
                continue
            if len(v) < 4:
                continue
            blk, bez = v[0], v[3]
            if blk is None or not bez:
                continue
            out.setdefault(int(blk), str(bez))
    return out


def speicherorg(data):
    """The memory organisation -> {wortBreite, byteFolge}; byte mode when absent.

    Write packets are framed to this. byteFolge 1 means high byte first.
    """
    so = data.find(b"SPEICHERORG")
    if so < 0:
        return {"wortBreite": 1, "byteFolge": 0}
    # first NUL-delimited STRUKTUR token after the header
    win = data[so:so + 4096]
    pos = {}
    for tok in (b"WORDMSB", b"WORDLSB", b"BYTE"):
        framed = win.find(b"\x00" + tok + b"\x00")
        if framed >= 0:
            pos[tok] = framed
    if not pos:
        return {"wortBreite": 1, "byteFolge": 0}
    first = min(pos, key=pos.get)
    if first == b"WORDMSB":
        return {"wortBreite": 2, "byteFolge": 1}
    if first == b"WORDLSB":
        return {"wortBreite": 2, "byteFolge": 0}
    return {"wortBreite": 1, "byteFolge": 0}


def _masks(masks, width):
    """A row's MASKE list -> (first-byte mask, per-byte list or None if all 0xFF).

    Never OR the per-byte masks into one: a write would overwrite neighbouring bits.
    """
    masks = list(masks or [])
    if not masks:
        return 0, None
    if len(masks) > 1 and any(m != 0xFF for m in masks):
        per = (masks + [0xFF] * width)[:max(width, len(masks))]
        return masks[0], per
    return masks[0], None


def layout(data):
    """The file's layout besides its rows.

    Returns {'typ', 'wortBreite', 'byteFolge', 'index', 'groups', 'fill', 'own'}:

    typ      'FREI' (one address space) or 'BLOCK' (blocks addressed from 0).
    index    the coding indexes the file serves.
    groups   named blocks as [name, start, length, blocknr, kind].
    fill     unused bits as [blocknr, start, length, masks, values].
    own      every function row's bits as [blocknr, start, length, masks].
    """
    secs = schema(data)
    recs = records(data)
    out = dict(speicherorg(data), typ='FREI', index=[], groups=[], fill=[],
               own=[])
    for r in rows(data):
        out['own'].append([r['block'] or 0, r['word'], max(1, r['byte'] or 1),
                           list(r['masks'] or [r['mask'] if r['mask'] is not None
                                               else 0xFF])])
    u1 = secs.get('UNBELEGT1')
    u2 = secs.get('UNBELEGT2')
    if u1:
        for seq, pay, _ in recs:
            if seq == u1['seq']:
                try:
                    blk, wort, n, _idx, masks = parse_payload(
                        u1['sig'] or '{L}LW{B}(B)', pay)
                except (ValueError, IndexError):
                    continue
                out['fill'].append([blk or 0, wort, n, list(masks or []), []])
            elif u2 and seq == u2['seq'] and out['fill']:
                try:
                    (vals,) = parse_payload(u2['sig'] or '(B)', pay)
                except (ValueError, IndexError):
                    continue
                out['fill'][-1][4] = list(vals or [])
    sec = secs.get('SPEICHERORG')
    if sec:
        for seq, pay, _ in recs:
            if seq != sec['seq']:
                continue
            try:
                struktur, typ = parse_payload(sec['sig'] or 'SS', pay)
            except (ValueError, IndexError):
                continue
            out['typ'] = str(typ).upper() or 'FREI'
            break
    sec = secs.get('SGID_CODIERINDEX')
    if sec:
        for seq, pay, _ in recs:
            if seq != sec['seq'] or not pay:
                continue
            try:
                wert, more = parse_payload(sec['sig'] or 'B(B)', pay)
            except (ValueError, IndexError):
                continue
            for v in [wert] + list(more or []):
                if v not in out['index']:
                    out['index'].append(v)
    for name in ('CODIERDATENBLOCK', 'HERSTELLERDATENBLOCK',
                 'RESERVIERTDATENBLOCK'):
        sec = secs.get(name)
        if not sec:
            continue
        for seq, pay, _ in recs:
            if seq != sec['seq']:
                continue
            try:
                blk, wort, length, bez = parse_payload(sec['sig'] or '{L}LWS',
                                                        pay)
            except (ValueError, IndexError):
                continue
            if bez:
                kind = {'C': 'coding', 'H': 'manufacturer',
                        'R': 'reserved'}[name[0]]
                out['groups'].append([str(bez), wort, length, blk or 0, kind])
    return out


def rows(data, kw=None, chassis=None):
    """The module's coding rows with their value lists as (name, hex) pairs.

    `chassis` picks the keyword tables (else the best-resolving one); `kw`
    overrides both.
    """
    secs = schema(data)
    fsw_sec = secs.get('PARZUWEISUNG_FSW')
    if not fsw_sec:
        return []
    fsw_seq = fsw_sec['seq']
    fsw_sig = fsw_sec['sig'] or '{L}LWW{B}(B){B}{B}'
    psw_sec = secs.get('PARZUWEISUNG_PSW1')
    psw_seq = psw_sec['seq'] if psw_sec else None
    psw_sig = (psw_sec['sig'] or 'W(B)') if psw_sec else 'W(B)'
    psw2_sec = secs.get('PARZUWEISUNG_PSW2')
    psw2_seq = psw2_sec['seq'] if psw2_sec else None
    psw2_sig = (psw2_sec['sig'] or '(B)') if psw2_sec else '(B)'
    # directly addressed values (VIN, stamps), read-only rows marked dir:True
    dir_sec = secs.get('PARZUWEISUNG_DIR')
    dir_seq = dir_sec['seq'] if dir_sec else None
    dir_sig = (dir_sec['sig'] or '{L}LWW{B}(B)(A)B') if dir_sec else None

    out = []
    dir_out = []
    cur = None
    last_psw = None
    for seq, payload, at in records(data):
        if seq == fsw_seq:
            try:
                blk, wort, byte, fsw, idx, masks, ein, _ind = \
                    parse_payload(fsw_sig, payload)
            except (ValueError, IndexError):
                continue
            mask, per_byte = _masks(masks, byte)
            cur = {'block': blk or 0, 'word': wort, 'byte': byte,
                   'mask': mask, 'masks': per_byte, 'fsw': fsw, 'index': idx,
                   'unit': _unit(ein), 'ops': [], 'name': None, 'psw': [],
                   'at': at}
            out.append(cur)
            last_psw = None
        elif dir_seq is not None and seq == dir_seq:
            try:
                blk, wort, byte, fsw, idx, masks, oplists, ein = \
                    parse_payload(dir_sig, payload)
            except (ValueError, IndexError):
                continue
            mask, per_byte = _masks(masks, byte)
            ops = oplists[0] if oplists else []
            dir_out.append({'block': blk or 0, 'word': wort, 'byte': byte,
                            'mask': mask, 'masks': per_byte, 'fsw': fsw,
                            'index': idx,
                            'unit': _unit(ein), 'ops': ops, 'dir': True,
                            'name': None, 'psw': [], 'at': at})
        elif psw_seq is not None and seq == psw_seq and cur is not None:
            try:
                psw, datum = parse_payload(psw_sig, payload)
            except (ValueError, IndexError):
                last_psw = None
                continue
            last_psw = [psw, bytearray(datum or [])]
            cur['psw'].append(last_psw)
        elif psw2_seq is not None and seq == psw2_seq:
            # PSW2 continues the previous value; join it or a write zeroes the rest
            if last_psw is None:
                continue
            try:
                (more,) = parse_payload(psw2_sig, payload)
            except (ValueError, IndexError):
                last_psw = None
                continue
            last_psw[1] += bytes(more or [])

    if kw is not None:
        pick, table = kw, '01'
    else:
        tabs = fsw_tables(chassis)
        if not any(tabs.values()):
            return out
        table = next(iter(tabs)) if len(tabs) == 1 else max(
            tabs, key=lambda s: sum(1 for r in out if r['fsw'] in tabs[s]))
        pick = tabs[table]
    ptabs = psw_tables(chassis)
    pids = [p for r in out for p, _ in r['psw']]
    if len(ptabs) == 1:
        ptable = next(iter(ptabs))
    elif pids and any(ptabs.values()):
        ptable = max(ptabs, key=lambda s: sum(1 for p in pids if p in ptabs[s]))
    else:
        ptable = table
    ptab = ptabs.get(ptable, {})
    for r in out:
        r['table'] = table
        r['psw_table'] = ptable
        r['name'] = pick.get(r['fsw'])
        r['psw'] = [(ptab.get(p, p), bytes(d).hex()) for p, d in r['psw']]
    # emit only DIR rows whose id resolves
    for r in dir_out:
        nm = pick.get(r['fsw'])
        if not nm:
            continue
        r['table'] = table
        r['psw_table'] = ptable
        r['name'] = nm
        out.append(r)
    return out


def summarise(path, verbose=False):
    """Print one file's section and coding-row summary; returns its schema."""
    data = open(path, 'rb').read()
    secs = schema(data)
    name = os.path.basename(path)
    fsw = secs.get('PARZUWEISUNG_FSW') or {}
    rr = rows(data, chassis=chassis_of(path))
    named = sum(1 for r in rr if r['name'])
    table = rr[0].get('table', '?') if rr else '-'
    print(f'{name}  {len(data)} bytes  {len(secs)} sections  '
          f'{len(rr)} coding rows  table SWTFSW{table}  '
          f'{named}/{len(rr)} named')
    if verbose:
        for s in secs.values():
            print(f"   {s['name']:26} {s['sig']:22} {','.join(s['fields'])}")
        print()
        for r in rr[:24]:
            ps = '/'.join(str(n) for n, _ in r['psw'][:3])
            print(f"   block {r['block']:3}  word {r['word']:4}  "
                  f"mask 0x{r['mask']:02x}  "
                  f"{r['name'] or '?' + str(r['fsw']):40} [{ps}]")
        if len(rr) > 24:
            print(f"   ... {len(rr) - 24} more")
    elif fsw:
        print(f"   PARZUWEISUNG_FSW  {fsw['sig']}  {','.join(fsw['fields'])}")
    return secs


def corpus():
    """Report decode coverage over every .C0x file."""
    files = sorted(glob.glob(f'{DATEN}/*.C[0-9][0-9]')
                   + glob.glob(f'{DATEN}/*/*.C[0-9][0-9]'))
    if not files:
        sys.exit(f'no .C0x files in {DATEN} '
                 '(run scripts/setup/fetch-vendor.sh)')
    n_rows = named = empty = collisions = 0
    tables = {}
    fsws = set()
    with_fsw = 0
    for p in files:
        rr = rows(open(p, 'rb').read(), chassis=chassis_of(p))
        if rr:
            with_fsw += 1
            tables[rr[0]['table']] = tables.get(rr[0]['table'], 0) + 1
        else:
            empty += 1
        n_rows += len(rr)
        named += sum(1 for r in rr if r['name'])
        fsws |= {r['fsw'] for r in rr}
        # two rows claiming the same bit mean a misread
        seen = {}
        for r in rr:
            key = (r['block'], r['word'], r['byte'])
            if seen.get(key, 0) & r['mask']:
                collisions += 1
            seen[key] = seen.get(key, 0) | r['mask']
    print(f'{len(files)} files, {with_fsw} with coding rows'
          + (f', {empty} without' if empty else ''))
    print(f'{n_rows} rows, {named} named ({100 * named // max(1, n_rows)}%), '
          f'{len(fsws)} distinct function keywords')
    print('table used: ' + ', '.join(
        f'SWTFSW{t} x {n}' for t, n in sorted(tables.items())))
    print(f'bit collisions within a (block, word): {collisions}')


def stem_tokens(name: str) -> Set[str]:
    """A keyword's `_` tokens longer than two chars, without COD_/STAT_ prefixes."""
    s = re.sub(r'^(COD|STAT|STATUS|CODIER)_', '', name.upper())
    return set(t for t in s.split('_') if len(t) > 2)


def validate():
    """Rank each file's decoded names against every SGBD coding map, with a
    random-keyword baseline."""
    import random

    stem = stem_tokens

    def covered(toks, want):
        """Fraction of `want` matched by a token in `toks`, by prefix."""
        hits = sum(1 for w in want
                   if any(t.startswith(w) or w.startswith(t) for t in toks))
        return hits / max(1, len(want))

    try:
        cm = json.load(open('data/inpa-screens/_codingmap.json'))
    except OSError:
        sys.exit('run tools/decompile/coding_map.py first')

    sgbd = {}
    for name, v in cm.items():
        toks = set()
        # named values only: an opaque CODIER_DATA blob adds noise
        for f in v['fields']:
            if f.get('type') != 'binary':
                toks |= stem(f['name'])
        if len(toks) >= 4:
            sgbd[name.upper()] = toks

    FAMILY = {'LSZ': {'LSZ', 'LCM'}, 'LCM': {'LSZ', 'LCM'},
              'ZKE4': {'ZKE4', 'ZKE5'}, 'ZKE5': {'ZKE4', 'ZKE5'}}

    kw_names = list(keywords().values())
    random.seed(7)
    real, null = [], []
    for p in sorted(glob.glob(f'{DATEN}/*/*.C[0-9]*')):
        mod = os.path.basename(p).split('.')[0].upper()
        if mod not in sgbd:
            continue
        rr = rows(open(p, 'rb').read(), chassis=chassis_of(p))
        if len(rr) < 20:
            continue

        def rank(names, want):
            """Rank (1 = best) of `want`'s family for `names`, or None."""
            toks = set()
            for n in names:
                toks |= stem(n)
            if not toks:
                return None
            order = [m for _, m in sorted(
                ((covered(toks, s), m) for m, s in sgbd.items()),
                reverse=True)]
            fam = FAMILY.get(want, {want})
            got = [order.index(f) for f in fam if f in order]
            return min(got) + 1 if got else None

        r = rank([x['name'] for x in rr if x['name']], mod)
        if r:
            real.append((r, os.path.relpath(p, DATEN)))
        n = rank(random.sample(kw_names, min(len(rr), len(kw_names))), mod)
        if n:
            null.append(n)

    if not real:
        print('nothing to check')
        return 0
    top1 = sum(1 for r, _ in real if r == 1)
    top3 = sum(1 for r, _ in real if r <= 3)
    print(f'{len(real)} DATEN files have an SGBD coding map to check against')
    print(f'  own module ranked #1    {top1:3d}  ({100 * top1 // len(real)}%)')
    print(f'  own module in the top 3 {top3:3d}  ({100 * top3 // len(real)}%)')
    print(f'  chance, 1 of {len(sgbd)}          ~{100 // len(sgbd)}%')
    if null:
        n1 = sum(1 for r in null if r == 1)
        print(f'  NULL (random keywords)  {n1:3d}  ({100 * n1 // len(null)}%)')
    worst = sorted(real, reverse=True)[:5]
    if worst and worst[0][0] > 3:
        print('\n  worst:')
        for r, f in worst:
            if r > 3:
                print(f'    rank {r:3d}  {f}')
    return 0


def main():
    """CLI entry: summarise one file, --corpus, or --validate."""
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('file', nargs='?', help='a .C0x file (name or path)')
    ap.add_argument('--corpus', action='store_true',
                    help='read every .C0x and report what is understood')
    ap.add_argument('--validate', action='store_true',
                    help="check decoded names against the SGBDs' own coding maps")
    ap.add_argument('-v', '--verbose', action='store_true',
                    help='list every section, not just the coding one')
    args = ap.parse_args()

    if args.corpus:
        return corpus()
    if args.validate:
        return validate()
    if not args.file:
        ap.print_help()
        return 1
    p = args.file
    if not os.path.exists(p):
        # look under the per-chassis directories too
        hit = glob.glob(f'{DATEN}/{args.file}') + glob.glob(f'{DATEN}/*/{args.file}')
        p = hit[0] if hit else ''
    if not p or not os.path.exists(p):
        sys.exit(f'not found: {args.file}')
    summarise(p, args.verbose)


if __name__ == '__main__':
    sys.exit(main())
