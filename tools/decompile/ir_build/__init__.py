"""Build an ECU's IR by executing its .IPO.

    from ir_build import build_ir
    ir = build_ir("zke5")     # {"ir": 1, "ecu": ..., "entry", "menus", "screens"}

Conditional targets are resolved at keypress by the app, not stored here.
"""

from . import menus, screens, vmpool

IR_VERSION = 1


def _link_pickers(ir, entries):
    """Point a state-entering menu item at the picker screen its machine opens."""
    scrs = ir.get("screens") or {}
    for menu in (ir.get("menus") or {}).values():
        for it in menu.get("items", []):
            tgt = entries.get(it.get("stateEnter"))
            if tgt and not it.get("screen") and scrs.get(tgt, {}).get("pickJob"):
                it["stateScreen"] = tgt


def _prune_sel(ir):
    """Drop an item's record index (_sel) unless its screen's job reads that
    slot or two keys in the menu share the slot (a mode toggle)."""
    scrs = ir.get("screens") or {}
    for menu in (ir.get("menus") or {}).values():
        items = menu.get("items", [])
        slot_count = {}
        for it in items:
            sel = it.get("_sel")
            slot = sel[0] if isinstance(sel, (tuple, list)) else None
            if slot is not None:
                slot_count[slot] = slot_count.get(slot, 0) + 1
        for it in items:
            sel = it.get("_sel")
            if not sel:
                continue
            slot = sel[0] if isinstance(sel, (tuple, list)) else None
            if slot is not None and slot_count.get(slot, 0) >= 2:
                continue                          # mode toggle
            scr = scrs.get(it.get("screen")) if slot is not None else None
            if not (scr and any(j.get("argSlot") == slot
                                for j in scr.get("jobs", []))):
                it.pop("_sel", None)


def build_ir(ecu, budget=20000):
    """The complete execution-derived IR for one ECU, or None if it won't run."""
    try:
        proto = vmpool.prototype(ecu, budget=budget)
    except Exception:                                          # noqa: BLE001
        return None
    tree = menus.build(proto, budget)
    if tree is None:
        return None
    ir = {"ir": IR_VERSION, "ecu": ecu, **tree}
    ir["screens"] = screens.build(proto, budget)
    _link_pickers(ir, screens.state_entry_screens(proto, budget))
    _prune_sel(ir)
    # fill empty item labels from the screens' softkey captions
    menus.attach_softkey_labels(ir, proto)
    # pair uncaptioned shifted keys (ITEM n+10)
    menus.attach_shift_pairs(ir)
    return ir
