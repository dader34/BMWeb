#!/usr/bin/env python3
"""Lay out ISTA's test modules for the mirrors, in the folders the Workshop
page reads them from: testmodule/<group>/<name>.dll.

A mirror folder holds at most 10,000 files, so the modules are spread over
GROUPS folders by FNV-1a of the upper-case name (testModuleGroup in
app/renderer/workshop/main.mjs). Keep the two in step.

    python3 tools/export/workshop_test_modules.py <test module folder> <out folder>
"""
import os
import shutil
import sys

GROUPS = 8


def group(name):
    """The folder number of a test module."""
    h = 0x811C9DC5
    for c in name.upper():
        h = ((h ^ ord(c)) * 0x01000193) & 0xFFFFFFFF
    return h % GROUPS


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    src, out = sys.argv[1], sys.argv[2]
    counts = [0] * GROUPS
    for name in sorted(os.listdir(src)):
        if not name.lower().endswith('.dll'):
            continue
        g = group(name)
        os.makedirs(os.path.join(out, 'testmodule', str(g)), exist_ok=True)
        shutil.copy2(os.path.join(src, name), os.path.join(out, 'testmodule', str(g), name))
        counts[g] += 1
    print('test modules per folder:', counts)


if __name__ == '__main__':
    main()
