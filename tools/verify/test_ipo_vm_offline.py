#!/usr/bin/env python3
"""ipo_vm.py runs the shared offline cases as the JS VM does."""

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "decompile"))
import ipo_vm as V                                              # noqa: E402


def vm_for(case):
    """A VM over a case's procs, without an .IPO file."""
    vm = V.VM.__new__(V.VM)
    vm.procs = case["procs"]
    vm.byid = {(k.split(":")[0], int(k.split(":")[1])): v
               for k, v in case.get("byid", {}).items()}
    vm.host = V.Host()
    vm.budget = 20000
    vm.globals, vm.out, vm.steps = {}, V.Emissions(), 0
    vm.entered, vm.binds, vm.files, vm.fh = set(), {}, {}, None
    vm.strArrays, vm._arrN, vm.frame = {}, 0, None
    vm._ref_params, vm._fwd_args, vm._maxglobal = {}, {}, 0
    return vm


def plain(v):
    """A stored value as the cases spell it."""
    return str(v) if isinstance(v, str) else v


def main():
    cases = json.load(open(os.path.join(HERE, "fixtures", "ipo-vm-offline.json")))
    for case in cases:
        vm = vm_for(case)
        out = vm.run("main")
        for slot, want in case.get("globals", {}).items():
            got = plain(vm.globals.get(int(slot)))
            assert got == want and type(got) is type(want), \
                f"{case['name']}: slot {slot} is {got!r}, not {want!r}"
        if "lines" in case:
            got = [ln["elements"] for ln in out.lines]
            assert got == case["lines"], f"{case['name']}: {got!r}"
    print(f"ipo-vm-offline (python): {len(cases)} cases passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
