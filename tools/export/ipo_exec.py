#!/usr/bin/env python3
"""Dump the DERIVED executable form of an .IPO for the JS interpreter.

The decoded token stream ipo_vm.py builds, serialized to JSON for ipovm.js,
which runs it with the same semantics (the .IPO counterpart of
sgbd_code.py's job-code.json).

    python3 tools/export/ipo_exec.py lsz            -> lsz.ipoexec.json
    python3 tools/export/ipo_exec.py MS450 out.json -> out.json

What ships, {ecu, procs, byid}:
  procs  {name: [token,...]}  the jump-resolved instruction tape, constants
         inlined (t.v) and jumps resolved to byte offsets (t.to), so no
         constant pool is needed (and none ships).
  byid   {"type:id": name}    procref resolution (menu/screen/state/func ids).

Read-only: builds a VM (offline host) and serializes its decoded procs. No
car is touched.
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                "..", "decompile"))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # tools/
import ipo_vm as V                                              # noqa: E402
from _cli import parse_args                                   # noqa: E402


def export(ecu, budget=50000, vm=None, coding=False, cabd_path=None):
    """The runnable dump for one ECU.

    vm: an already-built VM to reuse.
    coding: export an NCS coding dispatcher (A_<cabd>).
    cabd_path: the CABD's .C0x file, for its memory organisation.
    """
    if vm is None:
        vm = V.VM(ecu, budget=budget, coding=coding)
    out = {
        "ecu": ecu,
        "procs": vm.procs,
        "byid": {f"{k[0]}:{k[1]}": v for k, v in vm.byid.items()},
        "coding": bool(coding),
    }
    # word-mode modules reject a write framed in byte mode; without it the runtime uses byte mode
    if coding and cabd_path:
        sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                        "..", "decompile"))
        import ncs_daten as _N
        try:
            out["dataOrg"] = _N.speicherorg(open(cabd_path, "rb").read())
        except OSError:
            pass
    return out


def main(argv):
    """Write one ECU's runnable dump; returns 0.

    argv: `ECU [OUT] [--coding] [--cabd=PATH]`.
    """
    if not argv:
        print(__doc__)
        return 0
    ns = parse_args(__doc__, argv=argv,
                    positional=("args", "+", "ECU [OUT]: the .IPO stem and the output path"),
                    flags={"--coding": "the .IPO is a coding dispatcher (A_<CABD>)"},
                    options={"--cabd": ("PATH", "the CABD's .C0x descriptor, for its data organisation")})
    coding = ns.coding
    cabd_path = ns.cabd
    ecu = ns.args[0]
    out = ns.args[1] if len(ns.args) > 1 else f"{ecu}.ipoexec.json"
    data = export(ecu, coding=coding, cabd_path=cabd_path)
    with open(out, "w") as f:
        json.dump(data, f)
    raw = os.path.getsize(out)
    print(f"{ecu}: {len(data['procs'])} procs, "
          f"{len(data['byid'])} ids -> {out} ({raw} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
