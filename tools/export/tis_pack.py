#!/usr/bin/env python3
"""Make the TIS app's data from an installed TIS 3.x and its SQLite database.

Writes into OUT:
  program-<version>.bin.gz  the program, its runtime and install files, and the disc's file list
  db-<n>/                   the database in zstd pieces, read by the app as it needs them:
                            index.json, p00000.zst ..., and startup.bin (the pieces every start reads)
The disc's documents (DOCS/, GRAFIK/) are uploaded as they are, beside these.

  tis_pack.py --install BMW95/tis --runtime DIR --db tis.sqlite --out OUT [--db-number 1]

--runtime holds MFC40.DLL and MSVCRT40.DLL (from the disc's setup archive).
--db is the converted database; it is copied, given the indexes below and compacted.
Startup pieces are found by replaying the start's queries (needs apsw).
"""
import argparse
import gzip
import json
import os
import shutil
import sqlite3
import struct
import subprocess
import tempfile

# install folders copied to C:\TIS, and disc folders listed for D:
PROGRAM_DIRS = ['bin', 'conf', 'files', 'language']
PACKED_DISC_DIRS = ['BOHLP']
LISTED_DISC_DIRS = ['DOCS', 'GRAFIK']
RUNTIME = ['MFC40.DLL', 'MSVCRT40.DLL']
# piece size; a page size of the database divides it
PIECE = 65536
# zstd window the browser's decoder reads safely
ZSTD_WINDOW_LOG = 25
# indexes that let the program's queries read only a few pieces
KNOTEN_COLS = ('ZUWEG_ID, SECURITY, BAUREIHE_ID, MODELL_ID, MOTOR_ID, KAROSSERIE_ID, '
               'KNOTEN_ID, GETRIEBE_ID, PRODDAT_AB, PRODDAT_BIS')
EXTRA_INDEXES = [
    f'CREATE INDEX IF NOT EXISTS X_KNHG000200 ON TKNHG000200 ({KNOTEN_COLS})',
    f'CREATE INDEX IF NOT EXISTS X_KNHG000300 ON TKNHG000300 ({KNOTEN_COLS})',
    f'CREATE INDEX IF NOT EXISTS X_KNHG000400 ON TKNHG000400 ({KNOTEN_COLS})',
    'CREATE INDEX IF NOT EXISTS X_INFOREF ON TINFO_REF (INFOOBJ_ID_V, LAND_OK, INFOOBJ_ID_N, DOKART_ID)',
]
# what every start reads: the program's own start, then the vehicle lists
STARTUP_SQL = [
    'SELECT key, benennung FROM tbenennung',
    'SELECT dokart_id, dokart_kz FROM tdokart WHERE land_ok = 1',
    'SELECT * FROM tdokart',
    'SELECT DISTINCT t.baureihe_lang, t.baureihe_id FROM tfzgmodell t ORDER BY 1',
    'SELECT * FROM tfzgmodell',
]
STARTUP_PER_SERIES = [
    'SELECT DISTINCT t.modell_id, t.motor_id, t.karosserie_id, t.modell_lang '
    'FROM tfzgmodell t WHERE t.baureihe_id = ? ORDER BY 4',
]


def find(folder, name):
    """A file in a folder by name, any letter case."""
    for n in os.listdir(folder):
        if n.upper() == name.upper():
            return os.path.join(folder, n)
    raise SystemExit(f'{name} not found in {folder}')


def walk(root, sub):
    """Files under root/sub as (path relative to root with '/', full path), sorted."""
    out = []
    for d, _, names in os.walk(os.path.join(root, sub)):
        for n in names:
            full = os.path.join(d, n)
            out.append((os.path.relpath(full, root).replace(os.sep, '/'), full))
    return sorted(out)


def program_pack(a):
    """The program pack: the program, its install files and the disc's file list."""
    version = open(os.path.join(a.install, 'bin', 'tis.ver')).read().strip()
    files = [('tis.exe', find(os.path.join(a.install, 'bin'), 'tis.exe'))]
    files += [(n, find(a.runtime, n)) for n in RUNTIME]
    for sub in PROGRAM_DIRS:
        files += [('C:\\TIS\\' + rel.replace('/', '\\'), full) for rel, full in walk(a.install, sub)]
    files.append(('C:\\TIS\\LABEL', find(a.install, 'LABEL')))
    files.append(('D:\\LABEL', find(a.install, 'LABEL')))
    for sub in PACKED_DISC_DIRS:
        files += [('D:\\' + rel.replace('/', '\\'), full) for rel, full in walk(a.install, sub)]
    disc = []
    for sub in LISTED_DISC_DIRS:
        disc += [[rel, os.path.getsize(full)] for rel, full in walk(a.install, sub)]
    blobs = [open(full, 'rb').read() for _, full in files]
    head = json.dumps({
        'version': version,
        'files': [{'name': n, 'size': len(b)} for (n, _), b in zip(files, blobs)],
        'disc': disc,
    }, separators=(',', ':')).encode()
    pack = os.path.join(a.out, f'program-{version}.bin.gz')
    with gzip.open(pack, 'wb', 9) as f:
        f.write(struct.pack('<I', len(head)))
        f.write(head)
        for b in blobs:
            f.write(b)
    print(f'{pack}: {len(files)} files, {len(disc)} disc files listed')


def prepare_db(src, dst):
    """Copy the database with the extra indexes, no planner statistics, compacted."""
    shutil.copyfile(src, dst)
    con = sqlite3.connect(dst)
    for sql in EXTRA_INDEXES:
        con.execute(sql)
    # statistics steer the planner away from starting at the chosen vehicle
    for t in ('sqlite_stat1', 'sqlite_stat4'):
        con.execute(f'DROP TABLE IF EXISTS {t}')
    con.commit()
    con.execute('VACUUM')
    page = con.execute('PRAGMA page_size').fetchone()[0]
    con.close()
    if PIECE % page:
        raise SystemExit(f'page size {page} does not divide the piece size {PIECE}')


def startup_pieces(db):
    """Pieces read by the start's queries, or just the first when apsw is missing."""
    try:
        import apsw
    except ImportError:
        print('apsw missing: the startup bundle holds the first piece only')
        return {0}
    read = set()

    class File(apsw.VFSFile):
        def xRead(self, amount, offset):
            for i in range(offset // PIECE, (offset + amount - 1) // PIECE + 1):
                read.add(i)
            return super().xRead(amount, offset)

    class Vfs(apsw.VFS):
        def __init__(self):
            super().__init__('tispieces', '')

        def xOpen(self, name, flags):
            return File('', name, flags)

    vfs = Vfs()  # noqa: F841 (kept alive while in use)
    con = apsw.Connection(db, flags=apsw.SQLITE_OPEN_READONLY, vfs='tispieces')
    for sql in STARTUP_SQL:
        list(con.execute(sql))
    for (series,) in list(con.execute('SELECT DISTINCT baureihe_id FROM tfzgmodell')):
        for sql in STARTUP_PER_SERIES:
            list(con.execute(sql, (series,)))
    con.close()
    return read | {0}


def zstd(data):
    """Bytes packed with zstd at the window the browser reads."""
    return subprocess.run(['zstd', '-19', '-q', '-c', f'--long={ZSTD_WINDOW_LOG}'],
                          input=data, stdout=subprocess.PIPE, check=True).stdout


def db_pieces(a):
    """The database in pieces, its index and its startup bundle."""
    folder = os.path.join(a.out, f'db-{a.db_number}')
    os.makedirs(folder, exist_ok=True)
    work = tempfile.mkdtemp()
    try:
        write_pieces(a, folder, os.path.join(work, 'tis.sqlite'))
    finally:
        shutil.rmtree(work)


def write_pieces(a, folder, db):
    """Prepare the database at db, then write its pieces, startup bundle and index."""
    prepare_db(a.db, db)
    size = os.path.getsize(db)
    count = (size + PIECE - 1) // PIECE
    packed = []
    with open(db, 'rb') as f:
        for i in range(count):
            z = zstd(f.read(PIECE))
            packed.append(z)
            open(os.path.join(folder, f'p{i:05d}.zst'), 'wb').write(z)
    start = sorted(startup_pieces(db))
    with open(os.path.join(folder, 'startup.bin'), 'wb') as f:
        f.write(struct.pack('<I', len(start)))
        for i in start:
            f.write(struct.pack('<II', i, len(packed[i])))
        for i in start:
            f.write(packed[i])
    json.dump({'size': size, 'piece': PIECE, 'count': count, 'startup': len(start)},
              open(os.path.join(folder, 'index.json'), 'w'))
    print(f'{folder}: {count} pieces of {size} bytes, {sum(map(len, packed))} packed, '
          f'{len(start)} in the startup bundle')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--install', required=True)
    ap.add_argument('--runtime', required=True)
    ap.add_argument('--db', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--db-number', default='1')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    program_pack(a)
    db_pieces(a)


if __name__ == '__main__':
    main()
