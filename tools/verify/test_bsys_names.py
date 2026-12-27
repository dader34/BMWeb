#!/usr/bin/env python3
"""B-Sys shows the right coding name for a CAFD version, marked when it is not proven for it."""
import gzip
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
CAFD = '0000ABCD'
FIELDS = ['0|0|00000001b', '1|1|11111111b']

PROBE = '''
package bmweb.esys;
import java.util.*;
public class Probe {
    public static void main(String[] a) {
        String[] fields = a[2].split(",");
        String layout = NameBook.layout(fields);
        if (a[1].isEmpty()) { System.out.println(layout); return; }
        NameBook book = NameBook.of("0000ABCD", a[0]);
        NameBook.Found group = book.group(a[1], layout);
        StringBuilder out = new StringBuilder(group == null ? "-" : group.marked());
        for (String f : fields) {
            Set<String> codes = new TreeSet<>(List.of(a[3].split(",")));
            NameBook.Setting s = book.setting(a[1], layout, f, fields.length == 1, codes, "00", null);
            out.append("|").append(s.name == null ? "-" : s.name.marked());
            for (String c : codes) out.append(",").append(s.values.containsKey(c) ? s.values.get(c).marked() : "-");
        }
        System.out.println(out);
    }
}
'''


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with (gzip.open if path.endswith('.gz') else open)(path, 'wt', encoding='utf-8') as f:
        f.write(text)


def rows(*lines):
    return ''.join('\t'.join(line) + '\n' for line in lines)


def main():
    if not shutil.which('javac') or subprocess.run(['javac', '-version'], capture_output=True).returncode:
        print('skipped: no Java compiler')
        return 0
    with tempfile.TemporaryDirectory() as work:
        classes, names, jar = (os.path.join(work, n) for n in ('classes', 'names', 'names.jar'))
        write(os.path.join(work, 'Probe.java'), PROBE)
        book = os.path.join(ROOT, 'tools/bsys/src/bmweb/esys/NameBook.java')
        subprocess.run(['javac', '--release', '11', '-d', classes, book, os.path.join(work, 'Probe.java')], check=True)

        def ask(version, address, fields=FIELDS, codes='00,01'):
            r = subprocess.run(['java', '-cp', classes + os.pathsep + jar, 'bmweb.esys.Probe', version, address,
                                ','.join(fields), codes], capture_output=True, text=True, check=True)
            return r.stdout.strip()

        layout = ask('001_000_000', '')
        a, b = (f.split('|') for f in FIELDS)
        write(f'{names}/names/versioned/X.tsv', rows(
            (CAFD, '3000', *a, '', 'Scoped', '', '002-003_010'), (CAFD, '3000', *a, '01', 'wert_02 on', '', '002-003_010')))
        write(f'{names}/names/X.tsv', rows((CAFD, '3000', '', '', '', '', 'Group', ''), (CAFD, '3000', *a, '', 'Plain', '')))
        write(f'{names}/definitions/sheet.xml',
              f'<FDL><cafd id="{CAFD}"><code description="d"><group id="3000"><function start="1" end="1" '
              'mask="11111111b" comment="SHEET_NAME (default: aus)">ein</function></group></code></cafd></FDL>')
        write(f'{names}/definitions/untrimmed/bmw/{CAFD}.tsv.gz', rows(
            ('G', '3001', layout, '', '', '', '', 'Own'), ('F', '3001', layout, *a, '', 'OwnA'),
            ('V', '3001', layout, *a, '00', 'off'), ('V', '3001', layout, *a, '01', 'on'),
            ('F', '3001', layout, *b, '', 'New'),
            ('W', '3001', layout, *b, '', 'Old', '001_000_000'), ('W', '3001', layout, *b, '', 'New', '005_000_000'),
            ('V', '3001', layout, *b, '01', 'only')))
        write(f'{names}/definitions/untrimmed/transferred/{CAFD}.tsv.gz', rows(
            ('F', '3002', layout, *a, '', 'Other'), ('V', '3002', layout, *a, '00', 'x'), ('V', '3002', layout, *a, '01', 'y')))
        subprocess.run([sys.executable, os.path.join(ROOT, 'tools/export/bsys_coding_names.py'), names, jar],
                       check=True, capture_output=True)

        checks = [
            ('a name for this version is proven', ask('003_010_999', '3000'),
             'Group (?)|Scoped,-,on|SHEET_NAME (?),aus (?),ein (?)'),
            ('past its versions the plain name shows, marked', ask('003_011_000', '3000'),
             'Group (?)|Plain (?),-,-|SHEET_NAME (?),aus (?),ein (?)'),
            ("the maker's names hold for the same layout; a value they lack marks the setting",
             ask('005_000_000', '3001'), 'Own|OwnA,off,on|New (?),-,only'),
            ("the nearest version's name is marked", ask('002_000_000', '3001', codes='01'), 'Own|OwnA,on|Old (?),only'),
            ('another layout borrows by field, marked', ask('005_000_000', '3001', FIELDS[:1]), '-|OwnA (?),off (?),on (?)'),
            ("another tool's names are marked", ask('001_000_000', '3002'), '-|Other (?),x (?),y (?)|-,-,-'),
            ("another tool's on/off setting is not borrowed by another layout", ask('001_000_000', '3002', FIELDS[:1]), '-|-,-,-'),
            ('an unknown group has no name', ask('001_000_000', '3FFF'), '-|-,-,-|-,-,-'),
        ]
        bad = 0
        for what, got, want in checks:
            ok = got == want
            bad += not ok
            print(('ok   ' if ok else 'FAIL ') + what + ('' if ok else f'\n     got  {got}\n     want {want}'))
        return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
