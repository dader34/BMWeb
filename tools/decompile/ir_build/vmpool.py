"""Decode an .IPO once and clone a fresh VM per run."""

import ipo_vm as V

_PROTO = {}          # ecu -> a decoded prototype VM


def prototype(ecu, budget=20000):
    """The cached decoded VM for `ecu`."""
    vm = _PROTO.get(ecu)
    if vm is None:
        vm = V.VM(ecu, budget=budget)
        _PROTO[ecu] = vm
    return vm


def fresh(proto, host=None, base=None, budget=20000):
    """A VM sharing proto's decode with clean per-run state.

    `base` is the state from init_state().
    """
    vm = V.VM.__new__(V.VM)
    vm.__dict__.update(proto.__dict__)
    vm.globals = dict(base["globals"]) if base else {}
    vm.out = V.Emissions()
    vm.entered = set()
    vm.binds = {}
    vm.files = {k: list(v) for k, v in base["files"].items()} if base else {}
    vm.fh = None
    vm.strArrays = {k: dict(v) for k, v in base["arrays"].items()} if base \
        else {}
    vm._arrN = base["arrN"] if base else 0
    vm.steps = 0
    vm.budget = budget
    vm.host = host or V.Host()
    return vm


def init_state(proto, host, budget=20000):
    """The state __inpa_startup__ and inpainit leave behind, as INPA runs them
    before any screen."""
    vm = fresh(proto, host, budget=budget)
    for boot in ("__inpa_startup__", "inpainit"):
        if boot in vm.procs:
            try:
                vm.out = V.Emissions()      # keep state, drop emissions
                vm.run(boot)
            except Exception:                                  # noqa: BLE001
                pass
    return {
        "globals": dict(vm.globals),
        "files": {k: list(v) for k, v in vm.files.items()},
        "arrays": {k: dict(v) for k, v in vm.strArrays.items()},
        "arrN": vm._arrN,
    }
