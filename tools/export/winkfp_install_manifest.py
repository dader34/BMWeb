#!/usr/bin/env python3
"""List the WinKFP install for the browser: the install's own files, and a
DATA folder per ECU family taken from the SP-Daten index.

  tools/export/winkfp_install_manifest.py NFS_DIR SP_DATEN_INDEX.json OUT.json
      [--sgdat DIR] [--psgbd DIR]

Each entry is [path under NFS, size] or, for family files,
[path under NFS, size, path under sp-daten/]. A family found in several
chassis gets the union of its files; on a clash the chassis with the most
files for that family wins.

--sgdat DIR: a folder of unpacked chassis archives; their sgdat PABDs are
copied into NFS_DIR/SGDAT as an SP-Daten install does (newest copy of each,
the install's own kept).
--gdaten DIR: a folder of unpacked chassis archives; the newest family table
(KFCONF10.DA2) becomes the install's, with the families it lacks taken from
the older ones, so every family the SP-Daten carry is known.
--psgbd DIR: the app's data/kfp; every P-SGBD with job code is listed as
@ECU/<NAME>.PRG, an empty file in EDIABAS's ECU folder. Its families.json
and the install's KFCONF10.DA2 also give develop.json beside OUT: for each
PABD, the families that use it (their files fill DATA\develop in expert mode).

winkfp_install_pack.py then packs the install for the browser.
"""
import argparse
import glob
import json
import os
import re
import shutil

KEEP_DATA = {'GDATEN', 'KONV', 'KONV.TMP', 'DEVELOP'}


def add_pabds(nfs, root):
    """Copy the newest copy of each chassis PABD the install lacks into SGDAT."""
    sgdat = os.path.join(nfs, 'SGDAT')
    have = {f.lower() for f in os.listdir(sgdat)}
    newest = {}
    for d, _, files in os.walk(root):
        if os.path.basename(d).lower() != 'sgdat':
            continue
        for f in files:
            if not f.lower().endswith('.ipo') or f.lower() in have:
                continue
            p = os.path.join(d, f)
            k = f.lower()
            if k not in newest or os.path.getmtime(p) > os.path.getmtime(newest[k]):
                newest[k] = p
    for p in newest.values():
        shutil.copy2(p, os.path.join(sgdat, os.path.basename(p)))
    print(f'{len(newest)} PABDs added to SGDAT')


def merge_kfconf(nfs, root):
    """Write the newest KFCONF10.DA2 plus the families only older ones list."""
    tables = []
    for f in glob.glob(os.path.join(root, '**', '*'), recursive=True):
        if not re.match(r'kfconf10\.da2$', os.path.basename(f), re.I):
            continue
        text = open(f, encoding='latin-1').read()
        m = re.search(r'NPS vom (\d\d)\.(\d\d)\.(\d{4}) (\d\d):(\d\d)', text)
        stamp = (m.group(3), m.group(2), m.group(1), m.group(4), m.group(5)) if m else ('0',)
        tables.append((stamp, text))
    if not tables:
        return
    tables.sort(key=lambda t: t[0], reverse=True)
    newest = tables[0][1].splitlines()
    head = [l for l in newest if not l.startswith('ME')]
    rows = [l for l in newest if l.startswith('ME')]
    family = lambda l: l.split()[4].upper() if len(l.split()) > 4 else ''
    known = {family(l) for l in rows}
    for _, text in tables[1:]:
        extra = [l for l in text.splitlines() if l.startswith('ME') and family(l) not in known]
        known |= {family(l) for l in extra}
        rows += extra
    rows.sort(key=family)
    out = os.path.join(nfs, 'DATA', 'GDATEN', 'KFCONF10.DA2')
    with open(out, 'w', encoding='latin-1', newline='') as f:
        f.write('\r\n'.join(head + rows) + '\r\n')
    print(f'KFCONF10.DA2: {len(rows)} rows, {len(known)} families')


def develop_map(nfs, kfp, gdaten=None):
    """{pabd: [family folder, ...]} from every KFCONF and BMWeb's family list."""
    out = {}

    def add(pabd, folder):
        fams = out.setdefault(pabd.lower(), [])
        if folder.upper() not in fams:
            fams.append(folder.upper())

    confs = [os.path.join(nfs, 'DATA', 'GDATEN', 'KFCONF10.DA2')]
    if gdaten:
        confs += [f for f in glob.glob(os.path.join(gdaten, '**', '*'), recursive=True)
                  if re.match(r'kfconf10\.da2$', os.path.basename(f), re.I)]
    for conf in confs:
        if not os.path.isfile(conf):
            continue
        with open(conf, encoding='latin-1') as f:
            for line in f:
                c = line.split()
                # ME <id> <address> 01 <family> <pabd>.IPO <sgbd>.PRG ...
                if len(c) >= 7 and c[0] == 'ME':
                    add(c[5].rsplit('.', 1)[0], c[4])
    fams = os.path.join(kfp, 'families.json')
    if os.path.isfile(fams):
        for f in json.load(open(fams)):
            add(f['pabd'], f['folder'])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('nfs')
    ap.add_argument('index')
    ap.add_argument('out')
    ap.add_argument('--sgdat')
    ap.add_argument('--psgbd')
    ap.add_argument('--gdaten')
    a = ap.parse_args()
    nfs, index, out = a.nfs, a.index, a.out
    if a.sgdat:
        add_pabds(nfs, a.sgdat)
    if a.gdaten:
        merge_kfconf(nfs, a.gdaten)
    entries = []
    for d, dirs, files in os.walk(nfs, followlinks=True):
        rel = os.path.relpath(d, nfs).replace(os.sep, '/')
        parts = rel.split('/')
        # family folders come from the index instead
        if len(parts) >= 2 and parts[0].upper() == 'DATA' and parts[1].upper() not in KEEP_DATA:
            dirs[:] = []
            continue
        if rel != '.':
            entries.append([rel, -1])
        for f in files:
            p = os.path.join(d, f)
            entries.append([os.path.relpath(p, nfs).replace(os.sep, '/'), os.path.getsize(p)])
    modules = json.load(open(index))['modules']
    for fam, chassis in sorted(modules.items()):
        entries.append([f'DATA/{fam}', -1])
        picked = {}
        for ch, m in sorted(chassis.items(), key=lambda kv: -len(kv[1]['files'])):
            for name, size in m['files'].items():
                if name.upper() not in picked:
                    picked[name.upper()] = [f'DATA/{fam}/{name}', size, m['path'] + name]
        entries.extend(picked.values())
    if a.psgbd:
        suffix = '.job-code.json.gz'
        for f in sorted(os.listdir(a.psgbd)):
            if f.endswith(suffix):
                entries.append([f'@ECU/{f[:-len(suffix)].upper()}.PRG', 0])
    json.dump(entries, open(out, 'w'))
    if a.psgbd:
        dev = develop_map(nfs, a.psgbd, a.gdaten)
        json.dump(dev, open(os.path.join(os.path.dirname(out), 'develop.json'), 'w'))
        print(f'develop.json: {len(dev)} PABDs')
    print(f'{out}: {len(entries)} entries, {len(modules)} families')


if __name__ == '__main__':
    main()
