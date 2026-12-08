#!/usr/bin/env python3
"""Decodes and evaluates ISTA's validity rules (XEP_RULES blobs).

- Compare operators read as <vehicle value> <op> <rule value>.
- A blob that does not decode marks the document `unsure`.
- A leaf the caller has no facts for applies, never narrows.
"""
import struct

# expression types, ISTA's numbering
OP_AND, OP_OR, OP_NOT = 0x01, 0x02, 0x03
OP_DATE, OP_MFD, OP_ISTUFEX = 0x04, 0x13, 0x14
OP_EQ = 0x11

# one int64 payload each: the leaf name the tree carries
OPS_SINGLE = {
    0x06: "istufe",
    0x07: "validfrom",
    0x08: "validto",
    0x09: "country",
    0x0A: "ecugroup",
    0x0B: "ecuvariant",
    0x0C: "ecuclique",
    0x0D: "equipment",
    0x0E: "salapa",
    0x0F: "sifa",
    0x12: "ecurep",
}

# the compare operators, by their byte
CMP_OPS = ("eq", "ne", "gt", "ge", "lt", "le")

# an AND/OR wider than this is a corrupt length
MAX_OPERANDS = 4096

# the leaf kinds a caller may decide with facts (see rule_applies)
FACT_LEAVES = ("salapa", "equipment", "country", "istufe", "istufex",
               "ecugroup", "ecuvariant", "ecuclique", "ecurep", "sifa",
               "validfrom", "validto")


class RuleParseError(Exception):
    """A rule used an opcode, or a length, outside ISTA's grammar."""


def parse_rule(blob, pos=0):
    """Decode a validity blob into (tree, next position); raises RuleParseError.

    @param blob: the RULE column's bytes
    @param pos: where to start reading
    """
    if pos >= len(blob):
        raise RuleParseError("rule ended early")
    op = blob[pos]
    pos += 1
    if op in (OP_AND, OP_OR):
        (count,) = struct.unpack_from("<i", blob, pos)
        pos += 4
        if count < 0 or count > MAX_OPERANDS:
            raise RuleParseError(f"implausible operand count {count}")
        kids = []
        for _ in range(count):
            kid, pos = parse_rule(blob, pos)
            kids.append(kid)
        return {"op": "and" if op == OP_AND else "or", "kids": kids}, pos
    if op == OP_NOT:
        kid, pos = parse_rule(blob, pos)
        return {"op": "not", "kids": [kid]}, pos
    if op == OP_EQ:
        (root, val) = struct.unpack_from("<qq", blob, pos)
        return {"op": "eq", "root": root, "val": val}, pos + 16
    if op in (OP_DATE, OP_MFD):
        cmp_byte = blob[pos]
        if cmp_byte >= len(CMP_OPS):
            raise RuleParseError(f"compare operator {cmp_byte}")
        (value,) = struct.unpack_from("<q", blob, pos + 1)
        if op == OP_MFD:
            return {"op": "mfd", "cmp": CMP_OPS[cmp_byte], "ticks": value}, pos + 9
        return {"op": "date", "cmp": CMP_OPS[cmp_byte], "ym": value}, pos + 9
    if op == OP_ISTUFEX:
        cmp_byte = blob[pos]
        if cmp_byte >= len(CMP_OPS):
            raise RuleParseError(f"compare operator {cmp_byte}")
        flag = blob[pos + 1] > 0
        (val,) = struct.unpack_from("<q", blob, pos + 2)
        return {"op": "istufex", "cmp": CMP_OPS[cmp_byte], "flag": flag, "val": val}, pos + 10
    if op in OPS_SINGLE:
        (val,) = struct.unpack_from("<q", blob, pos)
        leaf = {"op": OPS_SINGLE[op], "val": val}
        if op in (0x07, 0x08):
            # ship the calendar date; 64-bit ticks do not survive JSON
            leaf["iso"] = binary_date(val)
        return leaf, pos + 8
    raise RuleParseError(f"opcode {op:#04x}")


def binary_date(value):
    """The calendar date (YYYY-MM-DD) inside a DateTime.ToBinary() value.

    @param value: the int64 the rule carries
    """
    import datetime

    ticks = value & ((1 << 62) - 1)
    try:
        d = datetime.datetime(1, 1, 1) + datetime.timedelta(microseconds=ticks // 10)
    except OverflowError:
        return None
    return d.strftime("%Y-%m-%d")


def decode_rule(blob):
    """(tree, unsure) for a validity blob; (None, True) when it does not decode.

    @param blob: the RULE column's bytes, or None
    """
    if not blob:
        return None, False
    try:
        tree, pos = parse_rule(blob, 0)
    except (RuleParseError, struct.error, IndexError):
        return None, True
    if pos != len(blob):
        # trailing bytes: treat as undecoded
        return None, True
    return tree, False


def compare(left, cmp, right):
    """<left> <cmp> <right> with ISTA's operator names.

    @param left: the vehicle's value
    @param cmp: a name from CMP_OPS
    @param right: the rule's value
    """
    if cmp == "eq":
        return left == right
    if cmp == "ne":
        return left != right
    if cmp == "gt":
        return left > right
    if cmp == "ge":
        return left >= right
    if cmp == "lt":
        return left < right
    return left <= right


def date_ticks(year, month, day=1):
    """.NET ticks for a calendar date.

    @param year: four-digit year
    @param month: 1-12
    @param day: 1-31
    """
    import datetime

    d = datetime.date(int(year), int(month), int(day))
    days = d.toordinal()  # days since 0001-01-01, that date being 1
    return (days - 1) * 864_000_000_000


def rule_eval(rule, ids, facts=None):
    """Evaluate a rule: True, False, or None when undecidable.

    @param rule: a tree from parse_rule, or None
    @param ids: the car's characteristic value ids
    @param facts: see rule_applies
    """
    if not rule:
        return True
    facts = facts or {}
    op = rule.get("op")
    if "level" in facts and op not in ("eq", "and", "or", "not"):
        return vehicle_leaf(rule, ids, facts)
    if op == "eq":
        # a characteristic root the caller has no facts for is undecided
        roots = facts.get("roots")
        if roots is not None and rule.get("root") not in roots:
            return None
        if rule["val"] in ids:
            return True
        # for a set of builds, a characteristic only some carry is undecided
        may = facts.get("may")
        if may is None:
            may = getattr(ids, "may", None)
        if may is not None and rule["val"] in may:
            return None
        return False
    if op == "and":
        out = True
        for k in rule.get("kids", ()):
            v = rule_eval(k, ids, facts)
            if v is False:
                return False
            if v is None:
                out = None
        return out
    if op == "or":
        out = False
        for k in rule.get("kids", ()):
            v = rule_eval(k, ids, facts)
            if v is True:
                return True
            if v is None:
                out = None
        return out
    if op == "not":
        kids = rule.get("kids") or [None]
        v = rule_eval(kids[0], ids, facts)
        return None if v is None else not v
    if op == "mfd":
        built = facts.get("built")
        if built is None:
            return None
        return compare(built, rule["cmp"], rule["ticks"])
    if op == "date":
        ym = facts.get("ym")
        if ym is None:
            return None
        return compare(ym, rule["cmp"], rule["ym"])
    if op in FACT_LEAVES:
        have = facts.get(op)
        if have is None or op == "istufex":
            return None
        return rule["val"] in have
    return None


# IdentificationLevel.VINVehicleReadout
LEVEL_READOUT = 5


def vehicle_leaf(rule, ids, facts):
    """One leaf for a vehicle, as ISTA answers it: boolean, fixed answer per missing fact.

    @param rule: the leaf
    @param ids: the car's characteristic ids
    @param facts: the vehicle's facts (level, ym, built, prodart, fa, sa,
        ecus, titles, ilevel, ilevel_werk, country, today, aux); any may be absent
    """
    op = rule.get("op")
    aux = facts.get("aux") or {}
    val = rule.get("val")
    key = str(val)
    level = int(facts.get("level") or 0)
    if op == "date":
        # DateExpression: no model year and month -> false
        ym = facts.get("ym")
        return False if ym is None else compare(ym, rule["cmp"], rule["ym"])
    if op == "mfd":
        # ManufactoringDateExpression: no `built` -> false
        built = facts.get("built")
        return False if built is None else compare(built, rule["cmp"], rule["ticks"])
    if op == "salapa":
        # SaLaPaExpression: unknown id or the other product type -> false;
        # no order read, or not yet a vehicle readout -> true; else hasSA
        row = (aux.get("salapas") or {}).get(key)
        if not row:
            return False
        name, ptype = row[0], row[1]
        if ptype != facts.get("prodart", "P"):
            return False
        if not facts.get("fa") or level < LEVEL_READOUT:
            return True
        return str(name).upper() in (facts.get("sa") or set())
    if op == "country":
        # CountryExpression: the WORKSHOP's outlet country, not the car's
        code = (aux.get("countries") or {}).get(key)
        return bool(code) and code == facts.get("country")
    if op == "istufe":
        # IStufeExpression: no I-level, or the "0" wildcard -> true
        have = facts.get("ilevel") or ""
        if not have or have == "0":
            return True
        return (aux.get("istufen") or {}).get(key) == have
    if op == "istufex":
        return istufex_leaf(rule, facts, aux)
    if op == "equipment":
        # EquipmentExpression: unknown -> false; else the detected verdict
        # (unread -> true), else the feature's own rule unless false
        row = (aux.get("equipment") or {}).get(key)
        if not row:
            return False
        ffm = facts.get("ffm") or {}
        name = str(row.get("n") or "")
        if name in ffm:
            return True if ffm[name] is None else bool(ffm[name])
        return rule_eval(row.get("r"), ids, facts) is not False
    if op == "ecuclique":
        return clique_leaf(val, ids, facts, aux)
    if op == "ecurep":
        # EcuRepresentativeExpression: unknown -> false; before a readout
        # -> true; else the control-unit tree carries that abbreviation
        kurz = (aux.get("ecureps") or {}).get(key)
        if not kurz:
            return False
        if level < LEVEL_READOUT or facts.get("titles") is None:
            return True
        return str(kurz).upper() in facts["titles"]
    if op == "sifa":
        # SiFaExpression: a dealer's protection-vehicle service; none here
        return False
    if op in ("validfrom", "validto"):
        # compared with the wall clock, never with the car
        iso = rule.get("iso")
        today = facts.get("today")
        if not iso or not today:
            return True
        return today >= iso if op == "validfrom" else today <= iso
    if op in ("ecuvariant", "ecugroup"):
        # not in this data: group true before a readout, variant false
        return level < LEVEL_READOUT and op == "ecugroup"
    return False


def numeric_ilevel(s):
    """The number in a 14-character I-level ("E89X-21-03-500" -> 2103500), else None."""
    s = str(s or "")
    if len(s) != 14:
        return None
    try:
        return int(s.replace("-", "")[4:])
    except ValueError:
        return None


def istufex_leaf(rule, facts, aux):
    """IStufeXExpression: compare the factory or current I-level with the rule's."""
    literal = (aux.get("istufen") or {}).get(str(rule.get("val")))
    if not literal:
        return False
    have = facts.get("ilevel_werk" if rule.get("flag") else "ilevel") or ""
    if not have or have == "0":
        return True
    parts = str(literal).split("-")
    if len(parts) > 1 and have[: len(parts[0])].upper() != parts[0].upper():
        return False
    a, b = numeric_ilevel(have), numeric_ilevel(literal)
    cmp = rule.get("cmp")
    if cmp == "eq":
        return (a or 0) == (b or 0) and (a is None) == (b is None)
    if cmp == "ne":
        return (a or 0) != (b or 0) or (a is None) != (b is None)
    if a is None or b is None:
        return False
    return compare(a, cmp, b)


def clique_leaf(val, ids, facts, aux):
    """EcuCliqueExpression: whether a variant of the clique is valid or answered."""
    clique = (aux.get("cliques") or {}).get(str(val))
    if not clique:
        return True
    variants = aux.get("variants") or {}
    groups = aux.get("groups") or {}
    names = [str(v) for v in clique.get("v") or []]
    if not names:
        return False
    ecus = facts.get("ecus")
    if int(facts.get("level") or 0) < LEVEL_READOUT or ecus is None:
        for vid in names:
            v = variants.get(vid) or {}
            if rule_eval(v.get("r"), ids, facts) is False:
                continue
            g = groups.get(str(v.get("g"))) if v.get("g") else None
            if g and rule_eval(g.get("r"), ids, facts) is False:
                continue
            return True
        return False
    for vid in names:
        v = variants.get(vid) or {}
        if str(v.get("n") or "").lower() in ecus:
            return True
    return False


def rule_applies(rule, ids, facts=None):
    """Whether a rule holds for a car; undecidable counts as yes.

    Must agree with techDataRuleApplies in the renderer.

    @param rule: a tree from parse_rule, or None
    @param ids: the car's characteristic value ids
    @param facts: optional: "built", "ym", "roots", and a set per FACT_LEAVES name
    """
    return rule_eval(rule, ids, facts) is not False


def compose_rule(own, ancestors):
    """own AND (any path whose rules all hold), as one tree.

    @param own: the document's own tree, or None
    @param ancestors: a list of paths, each a list of trees
    """
    paths = []
    for path in ancestors or ():
        kids = [t for t in path if t]
        if not kids:
            # an ungated path reaches the document unconditionally
            paths = None
            break
        paths.append(kids[0] if len(kids) == 1 else {"op": "and", "kids": kids})
    kids = []
    if own:
        kids.append(own)
    if paths:
        kids.append(paths[0] if len(paths) == 1 else {"op": "or", "kids": paths})
    if not kids:
        return None
    return kids[0] if len(kids) == 1 else {"op": "and", "kids": kids}


# ---- the vehicle characteristic maps ---------------------------------------
# the characteristic root that names a car's chassis (E46, F10 ...)
CHASSIS_ROOT = 53088651


def read_typekeys(con):
    """Type key (VIN chars 4-7) -> {root id: [value ids]}.

    @param con: an open DiagDocDb connection
    """
    out = {}
    for tk, root, cid in con.execute(
        "SELECT tk.NAME, c.PARENTID, c.ID FROM XEP_VEHICLES v "
        "JOIN XEP_CHARACTERISTICS c ON c.ID=v.CHARACTERISTICID "
        "JOIN XEP_CHARACTERISTICS tk ON tk.ID=v.TYPEKEYID "
        "WHERE tk.NAME IS NOT NULL AND tk.NAME<>''"
    ):
        by_root = out.setdefault(tk.upper(), {})
        vals = by_root.setdefault(str(root), [])
        if cid not in vals:
            vals.append(cid)
    return out


def read_rule_facts(con):
    """The rows the vehicle leaves consult, keyed by the ids rules carry.

    @param con: an open DiagDocDb connection
    """
    rules = {}
    for rid, blob in con.execute("SELECT ID, RULE FROM XEP_RULES"):
        tree, unsure = decode_rule(blob)
        if tree is not None:
            rules[rid] = tree
    refs = {}

    def walk(t):
        op = t.get("op")
        if op in ("and", "or", "not"):
            for k in t.get("kids", ()):
                walk(k)
        elif "val" in t and op != "eq":
            refs.setdefault(op, set()).add(t["val"])

    for t in rules.values():
        walk(t)
    out = {}
    want = refs.get("salapa", set())
    out["salapas"] = {
        str(sid): [name, ptype]
        for sid, name, ptype in con.execute(
            "SELECT ID, NAME, PRODUCT_TYPE FROM XEP_SALAPAS WHERE NAME IS NOT NULL"
        )
        if sid in want
    }
    want = refs.get("country", set())
    out["countries"] = {
        str(cid): code
        for cid, code in con.execute("SELECT ID, LAENDERKUERZEL FROM XEP_COUNTRIES")
        if cid in want
    }
    want = refs.get("istufe", set()) | refs.get("istufex", set())
    out["istufen"] = {
        str(iid): name
        for iid, name in con.execute("SELECT ID, NAME FROM XEP_ISTUFEN")
        if iid in want
    }
    want = refs.get("equipment", set())
    # the test module that detects each feature, in DLL spelling
    module_of = {}
    for eid, ident in con.execute(
        "SELECT r.ID, io.IDENTIFIER FROM XEP_REFINFOOBJECTS r "
        "JOIN XEP_INFOOBJECTS io ON io.ID=r.INFOOBJECTID "
        "WHERE r.LINK_TYPE_ID='ServiceProcedureLink'"
    ):
        if eid in want and ident:
            module_of.setdefault(eid, str(ident).replace("-", "_", 2))
    out["equipment"] = {
        str(eid): {"n": name, "r": rules.get(eid), "m": module_of.get(eid)}
        for eid, name in con.execute("SELECT ID, NAME FROM XEP_EQUIPMENT")
        if eid in want
    }
    want = refs.get("ecurep", set())
    out["ecureps"] = {
        str(rid): kurz
        for rid, kurz in con.execute("SELECT ID, STEUERGERAETEKUERZEL FROM XEP_ECUREPS")
        if rid in want
    }
    want = refs.get("ecuclique", set())
    by_clique = {}
    for vid, cid in con.execute("SELECT ID, ECUCLIQUEID FROM XEP_REFECUCLIQUES"):
        if cid in want:
            by_clique.setdefault(cid, []).append(vid)
    out["cliques"] = {
        str(cid): {"k": kurz, "v": [str(v) for v in sorted(by_clique.get(cid, []))]}
        for cid, kurz in con.execute("SELECT ID, CLIQUENKURZBEZEICHNUNG FROM XEP_ECUCLIQUES")
        if cid in want
    }
    variant_ids = {v for vs in by_clique.values() for v in vs}
    out["variants"] = {}
    group_ids = set()
    for vid, name, gid in con.execute("SELECT ID, NAME, ECUGROUPID FROM XEP_ECUVARIANTS"):
        if vid not in variant_ids:
            continue
        out["variants"][str(vid)] = {"n": name, "g": str(gid) if gid else None, "r": rules.get(vid)}
        if gid:
            group_ids.add(gid)
    out["groups"] = {
        str(gid): {"n": name, "r": rules.get(gid)}
        for gid, name in con.execute("SELECT ID, NAME FROM XEP_ECUGROUPS")
        if gid in group_ids
    }
    return out


def read_salapas(con):
    """SA/LA/PA code -> every XEP_SALAPAS id that carries it.

    @param con: an open DiagDocDb connection
    """
    out = {}
    for sid, name in con.execute(
        "SELECT ID, NAME FROM XEP_SALAPAS WHERE NAME IS NOT NULL AND NAME<>''"
    ):
        out.setdefault(str(name).strip().upper(), []).append(sid)
    return out


def read_char_names(con):
    """Characteristic value id -> its name, for showing a car's build.

    @param con: an open DiagDocDb connection
    """
    return {
        str(cid): name
        for cid, name in con.execute(
            "SELECT ID, NAME FROM XEP_CHARACTERISTICS "
            "WHERE NAME IS NOT NULL AND NAME<>''"
        )
    }


def read_roots(con):
    """Characteristic-root id -> its English name.

    @param con: an open DiagDocDb connection
    """
    return {
        str(rid): name
        for rid, name in con.execute(
            "SELECT ID, TITLE_ENGB FROM XEP_CHARACTERISTICROOTS "
            "WHERE TITLE_ENGB IS NOT NULL AND TITLE_ENGB<>''"
        )
    }


class ChassisFold(set):
    """A chassis's characteristic ids: members every build has, `may` any build has."""

    def __init__(self, must=(), may=()):
        super().__init__(must)
        self.may = set(may)


def chassis_char_ids(typekeys, char_names, chassis):
    """The characteristic ids of one chassis, as a ChassisFold.

    @param typekeys: read_typekeys output
    @param char_names: read_char_names output
    @param chassis: the development code, e.g. "E46"
    """
    want = str(chassis).upper()
    wanted_ids = {
        int(cid) for cid, name in char_names.items() if str(name).upper() == want
    }
    if not wanted_ids:
        return ChassisFold()
    root = str(CHASSIS_ROOT)
    builds = []
    for by_root in typekeys.values():
        codes = by_root.get(root) or []
        if not any(int(c) in wanted_ids for c in codes):
            continue
        builds.append({int(v) for vals in by_root.values() for v in vals})
    if not builds:
        return ChassisFold()
    return ChassisFold(set.intersection(*builds), set.union(*builds))
