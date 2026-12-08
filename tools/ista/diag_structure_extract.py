#!/usr/bin/env python3
"""Extract ISTA's three diagnosis trees for one chassis.

    fault-pattern        the customer-complaint (symptom) tree
    function-structure   the car sorted by function
    component-structure  the car sorted by physical part

- A node's children are the XEP_REFDIAGNOSISTREE rows whose ID is the
  parent's CONTROLID, not its ID. The two roots have CONTROLID 0.
- Nodes are shared between parents; a node already on the path is not
  expanded again.
- The platform branch a chassis gets is decided by the branch node's
  validity rule, never by its title.
- Validity gate, for nodes and documents: no rule or an undecided rule keeps,
  only a false rule drops. A dropped node drops its subtree. The app narrows
  further to one car (istaDiagGate in trees.js).
- Output under data/ista/diag/<CHASSIS>/ is deterministic gzipped JSON, plus
  an index.json with per-class counts.

Usage:
    tools/ista/diag_structure_extract.py \\
        --diagdoc ~/.../DiagDocDb.decrypted.sqlite \\
        --content ~/.../xmlvalueprimitive_ENGB.sqlite \\
        --chassis E46 --out data/ista/diag
"""
import argparse
import gzip
import json
import os
import re
import sqlite3
import sys
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from validity_rules import (  # noqa: E402
    chassis_char_ids,
    decode_rule,
    read_char_names,
    read_typekeys,
    rule_eval,
)

# Shared with the repair extract so both agree.
from repair_extract import (  # noqa: E402
    parse_body,
    pic_name,
    read_segments,
    resolve_pic,
    write_pictures,
)

# ---- the trees --------------------------------------------------------------
# The two structure roots; their first level is reached by ID.
FUNCTION_ROOT = 7863179
COMPONENT_ROOT = 7863691

# Virtual parent (not a row) of the four symptom vocabularies.
SYMPTOM_VIRTUAL_PARENT = 7866251

# VFC_TYP of the fault-pattern root.
SYMPTOM_ROOT_TYPE = "RootOld"

# Car fault-pattern groups are titled with two digits, motorcycle ones with three.
CAR_GROUP_DIGITS = 2

# ---- the document classes ---------------------------------------------------
# NODECLASS -> (short code, class name); others are emitted as "C<class>".
DOC_CLASSES = {
    5083266: ("ABL", "Flow"),
    41153666: ("ABL", "IDESProgramm"),
    46445826: ("REP", "Reparaturanleitung"),
    46451074: ("SWZ", "Spezialwerkzeug"),
    46453506: ("AZD", "Anziehdrehmoment"),
    46455938: ("FUB", "Funktionsbeschreibung"),
    46460546: ("SWS", "SISpezialwerkzeuge"),
    46463234: ("SBS", "Betriebsstoffe"),
    46465666: ("NEU", "Neuigkeiten"),
    46467586: ("FTD", "FahrzeugtechnikDiagnose"),
    46470274: ("SIT", "Serviceinformation"),
    46474754: ("FEB", "Fehlerbehebung"),
    46478722: ("TED", "TechnischeDaten"),
    46483714: ("EBO", "Einbauort"),
    46484994: ("PIB", "Pinbelegung"),
    46492802: ("SSP", "Schaltplan"),
    46493442: ("SSP", "SchaltplanLanguage"),
    46494082: ("BNT", "Bordnetztopologie"),
    46496258: ("FKB", "Fehlerkodebeschreibung"),
    48160002: ("GPI", "ProgrammierungAllgemein"),
    40039961218: ("ANL", "Anlage"),
    40039963394: ("MSM", "MobilesServiceModul"),
    42874990082: ("STA", "Steckeransicht"),
    60605392130: ("STG", "Stoergeraeusch"),
    62193066626: ("VUL", "VorschriftenLeitfaeden"),
    99999999995: ("COM", "Zusammenstellung"),
    99999999996: ("REH", "Reparaturhinweis"),
}

# Classes that hold no text, with the reason shown to the reader.
NO_BODY_CLASSES = {
    5083266: "compiled test module",
    41153666: "compiled test module",
    46492802: "wiring diagram",
    46493442: "wiring diagram",
}

# Document roots read by parse_document and by parse_repair_body.
TEXT_ROOTS = ("DIAGNOSISDOCUMENT", "SERVICEDOCUMENT")
REPAIR_ROOTS = ("REPAIRMANUALDOCUMENT", "REPAIRMANUALDOCUMENT_MOD")

# Section element -> its block collector; default "flat".
SECTION_KINDS = {
    "FUNCTIONALDESCRIPTION": "chapters",
    "FUNCTIONTESTINSTRUCTIONS": "chapters",
    "DESIREDVALUES": "chapters",
    "HELPINFORMATION": "flat",
    "INSTALLATIONLOCATION": "location",
    "PLUGIMAGE": "flat",
    "PINASSIGNMENTS": "pins",
}

# block container tags walked through rather than emitted
_PASS_THROUGH = ("LIST", "GENERALLIST", "SUBSECTION2", "SUBSECTION3", "SECTION")


def _group_digits(title):
    """How many digits a fault-pattern group's title leads with, else 0.

    @param title: TITLE_ENGB, or None
    @returns: digit count
    """
    text = str(title or "")
    n = 0
    while n < len(text) and text[n].isdigit():
        n += 1
    return n if n and text[n : n + 1] == " " else 0


def _flat(el):
    """Full text of one element, space-normalised.

    @param el: or None
    @returns: the text, or ""
    """
    if el is None:
        return ""
    return re.sub(r"\s+", " ", "".join(el.itertext())).strip()


def _table_rows(tbl):
    """A <TABLE> as rows of cell strings.

    @param tbl: a TABLE element
    @returns: (rows, has a head row)
    """
    rows = []
    headed = False
    for grp in tbl.iter("TGROUP"):
        for section in grp:
            if section.tag not in ("THEAD", "TBODY"):
                continue
            for row in section.findall("ROW"):
                cells = [_flat(e) for e in row.findall("ENTRY")]
                if not any(cells):
                    continue
                if section.tag == "THEAD" and not rows:
                    headed = True
                rows.append(cells)
    return rows, headed


def _blocks(el, skip=()):
    """A subtree as content blocks: {t:"p"|"bullet"|"pic", s} or {t:"table", rows}.

    @param el: the element to walk
    @param skip: tag names to skip
    @returns: a list of blocks
    """
    out = []

    def walk(node):
        """Emit this node's blocks, descending through structural wrappers."""
        for child in node:
            tag = child.tag
            if tag in skip or tag in ("HEADING", "DOCUMENTTITLE"):
                continue
            if tag == "PARAGRAPH":
                text = _flat(child)
                if text:
                    out.append({"s": text, "t": "p"})
            elif tag in ("LISTENTRY", "LISTELEMENT"):
                text = _flat(child)
                if text:
                    out.append({"s": text, "t": "bullet"})
            elif tag == "GRAPHIC":
                src = (child.get("SRC") or "").strip()
                if src:
                    out.append({"s": src, "t": "pic"})
            elif tag == "TABLE":
                rows, headed = _table_rows(child)
                if not rows:
                    continue
                if max(len(r) for r in rows) == 1:
                    for row in rows:
                        if row[0]:
                            out.append({"s": row[0], "t": "bullet"})
                else:
                    block = {"rows": rows, "t": "table"}
                    if not headed:
                        block["head"] = 0
                    out.append(block)
            elif tag in _PASS_THROUGH:
                walk(child)
            else:
                walk(child)

    walk(el)
    return out


def _sections_chapters(sec):
    """FUNCDESCINTRODUCTORY + CHAPTER/SUBSECTION2 into headed sections.

    @param sec: the section element
    @returns: a list of {heading, blocks}
    """
    out = []
    intro = sec.find("FUNCDESCINTRODUCTORY")
    if intro is not None:
        blocks = _blocks(intro)
        if blocks:
            out.append({"blocks": blocks, "heading": ""})
    for chap in sec.findall("CHAPTER"):
        heading = _flat(chap.find("HEADING"))
        subs = chap.findall("SUBSECTION2")
        direct = _blocks(chap, skip=("SUBSECTION2",))
        if direct:
            out.append({"blocks": direct, "heading": heading})
        for sub in subs:
            blocks = _blocks(sub)
            if blocks:
                out.append(
                    {"blocks": blocks, "heading": _flat(sub.find("HEADING")) or heading}
                )
    return out


def _sections_flat(sec):
    """A run of headed SUBSECTION1s, or one unheaded section of blocks.

    @param sec: the section element
    @returns: a list of {heading, blocks}
    """
    out = []
    subs = sec.findall("SUBSECTION1")
    direct = _blocks(sec, skip=("SUBSECTION1",))
    if direct:
        out.append({"blocks": direct, "heading": ""})
    for sub in subs:
        blocks = _blocks(sub)
        if blocks:
            out.append({"blocks": blocks, "heading": _flat(sub.find("HEADING"))})
    return out


def _sections_location(sec):
    """INSTALLATIONLOCATION: the figure, then the legend as a two-column table.

    @param sec: the INSTALLATIONLOCATION element
    @returns: a list of {heading, blocks}
    """
    blocks = _blocks(sec, skip=("LEGENDTABLE",))
    sub = _flat(sec.find("GRAPHICSUBHEADING"))
    if sub:
        blocks.append({"s": sub, "t": "p"})
    rows = []
    for legend in sec.iter("LEGENDROW"):
        name = _flat(legend.find("LEGENDNAME"))
        why = _flat(legend.find("LEGENDEXPLANATION"))
        if name or why:
            rows.append([name, why])
    if rows:
        # a LEGENDTABLE has no head row: every row is a name/explanation pair
        blocks.append({"head": 0, "rows": rows, "t": "table"})
    return [{"blocks": blocks, "heading": ""}] if blocks else []


# the pin table's columns, in the order the source's head row names them
_PIN_COLS = (
    "PINPIN",
    "PINTYPE",
    "PINDESCRIPTION",
    "PINTESTERDISPLAY",
    "PINPORT",
    "PINMEASURINGHINTS",
)
_PLUG_COLS = ("PLUGNUMBER", "PLUGTYPE", "PLUGDESCRIPTION")


def _fixed_table(parent, head_tag, row_tags, cols):
    """A named-column *TABLE element as rows of cell strings.

    @param parent: the element holding the table
    @param head_tag: the head row's tag
    @param row_tags: body row tags, continuation tags after the first
    @param cols: column element names, in order
    @returns: a list of rows, head row first when present
    """
    rows = []
    for node in parent.iter():
        if node.tag == head_tag or node.tag in row_tags:
            cells = [_flat(node.find(c)) for c in cols]
            if node.tag == row_tags[0] or node.tag == head_tag or not rows:
                rows.append(cells)
            else:
                # a continuation: fill the columns the opening row left blank
                for i, val in enumerate(cells):
                    if val and not rows[-1][i]:
                        rows[-1][i] = val
    return [r for r in rows if any(r)]


def _sections_pins(sec):
    """PINASSIGNMENTS: the plug overview table, then the pin table.

    @param sec: the PINASSIGNMENTS element
    @returns: a list of {heading, blocks}
    """
    out = []
    for holder, head, body_tags, cols in (
        (sec.find("PLUG"), "PLUGHEADROW", ("PLUGROW",), _PLUG_COLS),
        (sec.find("PINS"), "PINHEADROW", ("PINROW1", "PINROW2"), _PIN_COLS),
    ):
        if holder is None:
            continue
        rows = _fixed_table(holder, head, body_tags, cols)
        if rows:
            out.append(
                {
                    "blocks": [{"rows": rows, "t": "table"}],
                    "heading": _flat(holder.find("HEADING")),
                }
            )
    return out


def resolve_pics(sections, segments, stats, wanted):
    """Replace each picture's file name with its stream id; drop unresolved ones.

    @param sections: modified in place
    @param segments: repair_extract.read_segments output
    @param stats: gets resolved and dropped counts
    @param wanted: collects every resolved stream id
    """
    for sec in sections:
        keep = []
        for block in sec.get("blocks", ()):
            if block.get("t") != "pic":
                keep.append(block)
                continue
            cid = resolve_pic(pic_name(block.get("s")), segments)
            if cid is None:
                # no stream id: drop the block rather than draw a broken image
                stats["picdrop"] = stats.get("picdrop", 0) + 1
                continue
            block["s"] = cid
            stats["pics"] = stats.get("pics", 0) + 1
            wanted.add(cid)
            keep.append(block)
        sec["blocks"] = keep


def _local(tag):
    """An element's tag without its namespace.

    @param tag: Element.tag
    """
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _steps_to_blocks(section):
    """One repair section's steps as blocks.

    @param section: a parse_body section
    @returns: a list of blocks
    """
    out = []
    for step in section.get("steps") or ():
        for names in step.get("pics") or ():
            # the first candidate name is the one resolve_pics resolves
            if names:
                out.append({"s": names[0], "t": "pic"})
        for line in step.get("text") or ():
            out.append({"s": line, "t": "p"})
        for hint in step.get("hints") or ():
            label = str(hint.get("title") or hint.get("kind") or "").strip()
            for line in hint.get("text") or ():
                out.append({"s": f"{label}: {line}" if label else line, "t": "p"})
            if not hint.get("text") and label:
                out.append({"s": label, "t": "p"})
        for torque in step.get("torques") or ():
            rows = []
            for screw in torque.get("screws") or ():
                for val in screw.get("values") or ():
                    rows.append(
                        [
                            screw.get("thread") or "",
                            val.get("kind") or "",
                            f"{val.get('value', '')} {val.get('unit', '')}".strip(),
                        ]
                    )
            if rows:
                conn = torque.get("connection")
                if conn:
                    out.append({"s": conn, "t": "p"})
                # a torque table has no head row: every row is a fastener
                out.append({"head": 0, "rows": rows, "t": "table"})
    return out


def parse_repair_body(xml, root):
    """A REPAIRMANUALDOCUMENT into {title, kind, sections}.

    @param xml: the content store's text
    @param root: the parsed root element
    @returns: the parsed body, or None when it holds no text
    """
    title = _flat(_find_local(root, "PROCESSDESC")) or _flat(
        _find_local(root, "TITLE")
    )
    blocks = _blocks(root, skip=("PROCESSTITLE", "DOCINFO", "HINTS"))
    if blocks:
        sections = [{"blocks": blocks, "heading": ""}]
    else:
        # the namespaced generation: the repair extract's parser reads it
        repair = parse_body(xml)
        if not repair:
            return None
        title = title or repair.get("title") or ""
        sections = []
        for sec in repair.get("sections") or ():
            folded = _steps_to_blocks(sec)
            if not folded:
                continue
            heading = sec.get("title") or ""
            phase = sec.get("phase")
            sections.append(
                {
                    "blocks": folded,
                    "heading": f"{phase}: {heading}" if phase and heading
                    else (phase or heading),
                }
            )
        if not sections:
            return None
    return {"kind": _local(root.tag), "sections": sections, "title": title}


def _find_local(root, name):
    """The first descendant with this local name, namespaces ignored.

    @param root: where to search
    @param name: the local tag name
    @returns: the Element, or None
    """
    for node in root.iter():
        if _local(node.tag) == name:
            return node
    return None


def parse_document(xml):
    """One document body into {title, kind, sections}, or None if it has no text.

    @param xml: or None
    """
    if not xml:
        return None
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return None
    tag = _local(root.tag)
    if tag in REPAIR_ROOTS:
        return parse_repair_body(xml, root)
    if tag not in TEXT_ROOTS:
        return None
    if root.tag == "SERVICEDOCUMENT":
        blocks = _blocks(root, skip=("DOCINFO",))
        if not blocks:
            return None
        # SIT: HEADLINE is empty; use the bulletin's subject and its number
        title = _flat(root.find(".//TOPIC/SUBJECT")) or _flat(
            root.find(".//HEADLINE")
        )
        return {
            "kind": "SERVICEDOCUMENT",
            "sections": [{"blocks": blocks, "heading": ""}],
            "title": title,
        }
    sec = next((child for child in root), None)
    if sec is None:
        return None
    kind = SECTION_KINDS.get(sec.tag, "flat")
    if kind == "chapters":
        sections = _sections_chapters(sec)
    elif kind == "location":
        sections = _sections_location(sec)
    elif kind == "pins":
        sections = _sections_pins(sec)
    else:
        sections = _sections_flat(sec)
    if not sections:
        return None
    return {
        "kind": sec.tag,
        "sections": sections,
        "title": _flat(sec.find("DOCUMENTTITLE")),
    }


# ---- the database side ------------------------------------------------------
class Diag:
    """Read-only DiagDocDb queries for the trees, the hot ones memoised."""

    def __init__(self, path):
        """Open DiagDocDb read-only.

        @param path: DiagDocDb.decrypted.sqlite
        """
        self.con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        self.con.execute("PRAGMA query_only=1")
        self._kids = {}
        self._docs = {}
        self._content = {}

    def children(self, key):
        """Child nodes of one tree key, ordered.

        @param key: the parent's CONTROLID, or a root's ID
        @returns: a list of (id, controlid, nodeclass, title)
        """
        if key in self._kids:
            return self._kids[key]
        rows = list(
            self.con.execute(
                "SELECT o.ID, o.CONTROLID, o.NODECLASS, o.TITLE_ENGB, o.SORT_ORDER "
                "FROM XEP_REFDIAGNOSISTREE t "
                "JOIN XEP_DIAGNOSISOBJECTS o "
                "  ON o.CONTROLID = t.DIAGNOSISOBJECTCONTROLID "
                "WHERE t.ID = ?",
                (key,),
            )
        )
        # ISTA's own order, then title and id for a stable result
        rows.sort(key=lambda r: (r[4] if r[4] is not None else 0, r[3] or "", r[0]))
        out = [(r[0], r[1], r[2], r[3]) for r in rows]
        self._kids[key] = out
        return out

    def documents(self, control_id):
        """Documents linked to one node, ordered by id.

        @param control_id: the node's CONTROLID
        @returns: a list of (id, nodeclass, title)
        """
        if control_id in self._docs:
            return self._docs[control_id]
        rows = sorted(
            self.con.execute(
                "SELECT i.ID, i.NODECLASS, i.TITLE_ENGB "
                "FROM XEP_REFINFOOBJECTS r "
                "JOIN XEP_INFOOBJECTS i ON i.ID = r.INFOOBJECTID "
                "WHERE r.ID = ? AND r.LINK_TYPE_ID = 'DiagobjDocumentLink'",
                (control_id,),
            )
        )
        # the same document can be linked twice; keep one row per id
        seen = set()
        out = []
        for doc_id, node_class, title in rows:
            if doc_id in seen:
                continue
            seen.add(doc_id)
            out.append((doc_id, node_class, title))
        self._docs[control_id] = out
        return out

    def content_id(self, doc_id):
        """The English content id for one document, or None.

        @param doc_id: XEP_INFOOBJECTS.ID
        """
        if doc_id in self._content:
            return self._content[doc_id]
        row = self.con.execute(
            "SELECT io.CONTENT_ENGB FROM XEP_INFOOBJECTS i "
            "JOIN XEP_REFCONTENTS rc ON rc.ID = i.CONTROLID "
            "JOIN XEP_IOCONTENTS io ON io.CONTROLID = rc.CONTENTCONTROLID "
            "WHERE i.ID = ? AND io.CONTENT_ENGB > 0",
            (doc_id,),
        ).fetchone()
        out = row[0] if row else None
        self._content[doc_id] = out
        return out

    def symptoms(self):
        """The whole perceived-symptom table, id -> row.

        @returns: {id: (parent id, title, selectable, vfc type)}
        """
        return {
            r[0]: (r[1], r[2], r[3], r[4])
            for r in self.con.execute(
                "SELECT ID, PARENTID, TITLE_ENGB, SELECTABLE, VFC_TYP "
                "FROM XEP_PERCEIVEDSYMPTOMS"
            )
        }

    def symptom_objects(self):
        """Symptom id -> the diagnosis objects it points at, ordered.

        @returns: {symptom id: [(object id, nodeclass, controlid, title)]}
        """
        out = {}
        for sid, oid, node_class, control_id, title in self.con.execute(
            "SELECT r.ID, o.ID, o.NODECLASS, o.CONTROLID, o.TITLE_ENGB "
            "FROM XEP_REFDIAGOBJECTS r "
            "JOIN XEP_DIAGNOSISOBJECTS o "
            "  ON o.CONTROLID = r.DIAGNOSISOBJECTCONTROLID"
        ):
            out.setdefault(sid, []).append((oid, node_class, control_id, title))
        for rows in out.values():
            rows.sort()
        return out

    def rules(self):
        """Object id -> its raw validity blob.

        @returns: {id: bytes}
        """
        return dict(self.con.execute("SELECT ID, RULE FROM XEP_RULES"))

    def numbers(self):
        """Document id -> its DOCNUMBER (and IDENTIFIER where that differs).

        @returns: {id: number}
        """
        out = {}
        for doc_id, number, ident in self.con.execute(
            "SELECT ID, DOCNUMBER, IDENTIFIER FROM XEP_INFOOBJECTS"
        ):
            parts = []
            for value in (number, ident):
                text = str(value or "").strip()
                if text and text not in parts:
                    parts.append(text)
            if parts:
                out[doc_id] = " ".join(parts)
        return out


class Content:
    """xmlvalueprimitive lookup: content id -> the stored document text."""

    def __init__(self, path):
        """Open the content store read-only.

        @param path: xmlvalueprimitive_ENGB.sqlite
        """
        self.con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        self.con.execute("PRAGMA query_only=1")

    def get(self, content_id):
        """The newest live content for one id as text, or None.

        @param content_id: a content id from XEP_IOCONTENTS.CONTENT_ENGB
        """
        if not content_id:
            return None
        row = self.con.execute(
            "SELECT data FROM xmlvalueprimitive WHERE id = ? AND deleted = 0 "
            "ORDER BY modified DESC LIMIT 1",
            (content_id,),
        ).fetchone()
        if row is None:
            return None
        data = row[0]
        if isinstance(data, bytes):
            data = data.decode("utf-8", "replace")
        return data


def doc_type(node_class):
    """The short code for one document class.

    @param node_class: XEP_INFOOBJECTS.NODECLASS
    @returns: the code, or "C<class>"
    """
    known = DOC_CLASSES.get(node_class)
    return known[0] if known else f"C{node_class}"


# ---- the branch decision ----------------------------------------------------
def resolve_branches(diag, chassis, rules, ids):
    """Which platform branches under each root apply to one chassis, by validity rule.

    @param diag: a Diag
    @param chassis: e.g. "E46"
    @param rules: diag.rules() output
    @param ids: the chassis's characteristic value ids
    @returns: {"function": [branch], "component": [branch]}
    """
    out = {}
    for name, root in (("function", FUNCTION_ROOT), ("component", COMPONENT_ROOT)):
        picked = []
        for node_id, control_id, _cls, title in diag.children(root):
            tree, unsure = decode_rule(rules.get(node_id))
            # only a decided False excludes a branch
            if rule_eval(tree, ids) is False:
                continue
            picked.append(
                {
                    "controlId": control_id,
                    "id": node_id,
                    "label": title or "",
                    "rule": "decoded" if tree is not None else "none",
                    "unsure": bool(unsure),
                }
            )
        # branches whose rule decoded to yes win over unsure ones
        decided = [b for b in picked if not b["unsure"]]
        out[name] = sorted(decided or picked, key=lambda b: (b["label"], b["id"]))
    return out


# ---- the tree walks ---------------------------------------------------------
def gate(rules, key, ids, stats, what):
    """The validity gate for one document or node; only a false rule drops.

    @param rules: diag.rules() output
    @param key: the document's or node's id
    @param ids: the characteristic value ids
    @param stats: counter dict
    @param what: "doc" or "node"
    @returns: (keep, decoded rule, decode failed)
    """
    blob = rules.get(key)
    tree, unsure = decode_rule(blob)
    if unsure:
        verdict, bucket = True, "Unsure"
    elif tree is None:
        verdict, bucket = True, "NoRule"
    else:
        answer = rule_eval(tree, ids)
        verdict = answer is not False
        bucket = {True: "Yes", False: "Dropped", None: "Undecided"}[answer]
    stats[what + bucket] = stats.get(what + bucket, 0) + 1
    return verdict, tree, unsure


def walk_structure(diag, node, path, wanted, rules, ids, stats, numbers):
    """One structure node and its subtree, gated.

    @param diag: a Diag
    @param node: (id, controlid, nodeclass, title)
    @param path: node ids on the way here, to stop cycles
    @param wanted: collects every document id seen
    @param rules: diag.rules() output
    @param ids: the chassis's characteristic value ids
    @param stats: the gate's counters
    @param numbers: diag.numbers() output
    @returns: {id, label, kids, n}, or None when gated out
    """
    node_id, control_id, _cls, title = node
    keep, _tree, _unsure = gate(rules, node_id, ids, stats, "node")
    if not keep:
        return None
    docs = []
    for doc_id, doc_class, doc_title in diag.documents(control_id):
        ok, rule, unsure = gate(rules, doc_id, ids, stats, "doc")
        if not ok:
            continue
        wanted.add((doc_id, doc_class))
        row = {"id": doc_id, "title": doc_title or "", "type": doc_type(doc_class)}
        number = numbers.get(doc_id)
        if number:
            row["num"] = number
        # the decoded rule, for the app to narrow to one car
        if rule is not None:
            row["rule"] = rule
        if unsure:
            row["unsure"] = 1
        docs.append(row)
    kids = []
    if node_id not in path:
        sub = path | {node_id}
        for child in diag.children(control_id):
            built = walk_structure(
                diag, child, sub, wanted, rules, ids, stats, numbers
            )
            if built is not None:
                kids.append(built)
    out = {
        "id": node_id,
        "kids": kids,
        "label": title or "",
        "n": len(docs) + sum(k["n"] for k in kids),
    }
    if docs:
        out["docs"] = docs
    return out


def build_structure(diag, branches, wanted, rules, ids, stats, numbers):
    """A whole structure tree for one chassis.

    @param diag: a Diag
    @param branches: resolve_branches output for one root
    @param wanted: collects every document id seen
    @param rules: diag.rules() output
    @param ids: the chassis's characteristic value ids
    @param stats: the gate's counters
    @param numbers: diag.numbers() output
    @returns: the root node, or None when no branch applies
    """
    trees = []
    for b in branches:
        built = walk_structure(
            diag,
            (b["id"], b["controlId"], None, b["label"]),
            frozenset(),
            wanted,
            rules,
            ids,
            stats,
            numbers,
        )
        if built is not None:
            trees.append(built)
    if not trees:
        return None
    if len(trees) == 1:
        return trees[0]
    return {
        "id": 0,
        "kids": trees,
        "label": "Platforms",
        "n": sum(t["n"] for t in trees),
    }


def build_symptoms(diag, rules, ids, wanted, stats, numbers):
    """The fault-pattern tree; a symptom with no rule inherits its parent's.

    @param diag: a Diag
    @param rules: diag.rules() output
    @param ids: the chassis's characteristic value ids
    @param wanted: collects every document id seen
    @param stats: the gate's counters
    @param numbers: diag.numbers() output
    @returns: the root node, or None when the root row is missing
    """
    rows = diag.symptoms()
    links = diag.symptom_objects()
    kids_of = {}
    for sid, (parent, _title, _sel, _vfc) in sorted(rows.items()):
        if parent != sid:
            kids_of.setdefault(parent, []).append(sid)

    # the root: the row under the virtual parent whose VFC_TYP marks this tree
    root_id = next(
        (
            sid
            for sid in sorted(kids_of.get(SYMPTOM_VIRTUAL_PARENT, ()))
            if rows[sid][3] == SYMPTOM_ROOT_TYPE
        ),
        None,
    )
    if root_id is None:
        return None

    groups = [
        k
        for k in kids_of.get(root_id, ())
        if _group_digits(rows[k][1]) == CAR_GROUP_DIGITS
    ]
    stats["groups"] = len(groups)
    stats["seen"] = 0
    stats["kept"] = 0
    stats["norule"] = 0

    def build(sid, inherited, path):
        """One symptom and its subtree, or None when gated out.

        @param sid: the symptom's id
        @param inherited: nearest ancestor's decoded rule, or None
        @param path: ids on the way here, to stop cycles
        """
        _parent, title, selectable, _vfc = rows[sid]
        stats["seen"] += 1
        blob = rules.get(sid)
        if blob is None:
            # no rule of its own: the parent's still applies to it
            stats["norule"] += 1
            rule, unsure = inherited, False
        else:
            rule, unsure = decode_rule(blob)
        if rule_eval(rule, ids) is False:
            return None
        stats["kept"] += 1

        docs = []
        seen = set()
        for obj_id, _cls, control_id, _obj_title in links.get(sid, ()):
            del obj_id
            for doc_id, doc_class, doc_title in diag.documents(control_id):
                if doc_id in seen:
                    continue
                seen.add(doc_id)
                # gate on the document's own rule, not the symptom's
                ok, doc_rule, doc_unsure = gate(rules, doc_id, ids, stats, "doc")
                if not ok:
                    continue
                wanted.add((doc_id, doc_class))
                row = {
                    "id": doc_id,
                    "title": doc_title or "",
                    "type": doc_type(doc_class),
                }
                number = numbers.get(doc_id)
                if number:
                    row["num"] = number
                if doc_rule is not None:
                    row["rule"] = doc_rule
                if doc_unsure:
                    row["unsure"] = 1
                docs.append(row)
        docs.sort(key=lambda d: (d["type"], d["title"], d["id"]))

        kids = []
        if sid not in path:
            sub = path | {sid}
            for kid in sorted(
                kids_of.get(sid, ()), key=lambda k: (rows[k][1] or "", k)
            ):
                built = build(kid, rule, sub)
                if built is not None:
                    kids.append(built)
        out = {
            "id": sid,
            "kids": kids,
            "label": title or "",
            "n": len(docs) + sum(k["n"] for k in kids),
        }
        if docs:
            out["docs"] = docs
        # grouping rows: kept for their children, marked so the app greys them
        if not selectable:
            out["sel"] = 0
        # a rule that did not decode: shown and marked
        if unsure:
            out["unsure"] = 1
        return out

    root_rule, _unsure = decode_rule(rules.get(root_id))
    kids = []
    for gid in sorted(groups, key=lambda k: (rows[k][1] or "", k)):
        built = build(gid, root_rule, frozenset({root_id}))
        if built is not None:
            kids.append(built)
    return {
        "id": root_id,
        "kids": kids,
        "label": rows[root_id][1] or "Fault patterns",
        "n": sum(k["n"] for k in kids),
    }


# ---- writing ----------------------------------------------------------------
def write_json_gz(path, obj):
    """Write one gzipped JSON file deterministically.

    @param path
    @param obj
    @returns: size in bytes
    """
    os.makedirs(os.path.dirname(path), exist_ok=True)
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    with open(path, "wb") as fh:
        with gzip.GzipFile(fileobj=fh, mode="wb", mtime=0) as gz:
            gz.write(raw.encode("utf-8"))
    return os.path.getsize(path)


def write_json(path, obj):
    """Write one plain JSON file deterministically.

    @param path
    @param obj
    @returns: size in bytes
    """
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, sort_keys=True, indent=1)
        fh.write("\n")
    return os.path.getsize(path)


def search_text(body):
    """One parsed body as lower-case search text.

    @param body: {title, sections}
    @returns: the text
    """
    parts = [str(body.get("title") or "")]
    for sec in body.get("sections") or ():
        parts.append(str(sec.get("heading") or ""))
        for block in sec.get("blocks") or ():
            if block.get("t") == "table":
                for row in block.get("rows") or ():
                    parts.extend(str(c or "") for c in row)
            elif block.get("t") != "pic":
                # a pic block's `s` is a stream id, not words
                parts.append(str(block.get("s") or ""))
    return re.sub(r"\s+", " ", " ".join(parts)).strip().lower()


def write_bodies(diag, content, segments, wanted, out_dir, verbose=False):
    """Parse and write every document body the trees reference.

    @param diag: a Diag
    @param content: a Content
    @param segments: repair_extract.read_segments output
    @param wanted: {(doc id, node class)}
    @param out_dir: the chassis folder
    @param verbose: print progress
    @returns: (stats, per-type counts, picture ids, search index)
    """
    stats = {"bodies": 0, "bytes": 0, "nocontent": 0, "notext": 0, "unparsed": 0}
    by_type = {}
    pics = set()
    index = {}
    ordered = sorted(wanted)
    for n, (doc_id, node_class) in enumerate(ordered):
        code = doc_type(node_class)
        slot = by_type.setdefault(code, {"body": 0, "docs": 0, "nobody": 0})
        slot["docs"] += 1
        if node_class in NO_BODY_CLASSES:
            # the reason travels with the count
            slot["why"] = NO_BODY_CLASSES[node_class]
            stats["notext"] += 1
            slot["nobody"] += 1
            continue
        cid = diag.content_id(doc_id)
        xml = content.get(cid) if cid else None
        if not xml:
            # no English content: shipped without a body
            stats["nocontent"] += 1
            slot["nobody"] += 1
            continue
        body = parse_document(xml)
        if body is None:
            stats["unparsed"] += 1
            slot["nobody"] += 1
            continue
        resolve_pics(body["sections"], segments, stats, pics)
        body["id"] = doc_id
        body["type"] = code
        stats["bytes"] += write_json_gz(
            os.path.join(out_dir, "docs", f"{doc_id}.json.gz"), body
        )
        text = search_text(body)
        if text:
            index[str(doc_id)] = text
        stats["bodies"] += 1
        slot["body"] += 1
        if verbose and n and n % 2000 == 0:
            print(f"  {n} of {len(ordered)} documents...", file=sys.stderr)
    return stats, by_type, pics, index


def count_nodes(node):
    """Node count of one emitted tree, root included.

    @param node: or None
    """
    if not node:
        return 0
    return 1 + sum(count_nodes(k) for k in node.get("kids", ()))


def main():
    """Run the extraction and write one chassis's diagnosis structures."""
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--diagdoc", required=True, help="DiagDocDb.decrypted.sqlite")
    ap.add_argument(
        "--content", required=True, help="xmlvalueprimitive_ENGB.sqlite"
    )
    ap.add_argument("--chassis", default="E46", help="development code, e.g. E46")
    ap.add_argument("--out", default="data/ista/diag", help="output folder")
    ap.add_argument(
        "--branch",
        help="platform branch title to force (e.g. BMW01), overriding the rule",
    )
    ap.add_argument(
        "--no-bodies", action="store_true", help="trees only, skip document bodies"
    )
    ap.add_argument(
        "--pics",
        help="streamdataprimitive_OTHER.sqlite, to add this extract's own "
        "figures to the shared picture pool",
    )
    ap.add_argument(
        "--pic-out",
        action="append",
        help="a pool folder to write pictures into; repeatable, so the "
        "repair extract's pool and the app's data folder stay in step",
    )
    ap.add_argument("-v", "--verbose", action="store_true", help="print progress")
    args = ap.parse_args()

    chassis = args.chassis.upper()
    diag = Diag(args.diagdoc)
    content = Content(args.content)

    typekeys = read_typekeys(diag.con)
    char_names = read_char_names(diag.con)
    ids = chassis_char_ids(typekeys, char_names, chassis)
    if not ids:
        print(
            f"{chassis}: no characteristic ids; the chassis is not in this database",
            file=sys.stderr,
        )
        return 2
    rules = diag.rules()
    branches = resolve_branches(diag, chassis, rules, ids)
    if args.branch:
        want = args.branch.upper()
        for name in branches:
            branches[name] = [
                b for b in branches[name] if (b["label"] or "").upper() == want
            ]

    for name in ("function", "component"):
        picked = ", ".join(
            f"{b['label']}({b['rule']}{'/unsure' if b['unsure'] else ''})"
            for b in branches[name]
        )
        print(f"{chassis} {name} branch: {picked or '(none)'}", file=sys.stderr)

    out_dir = os.path.join(args.out, chassis)
    wanted = set()
    symptom_stats = {}
    gate_stats = {}
    numbers = diag.numbers()
    trees = {
        "component-structure": build_structure(
            diag, branches["component"], wanted, rules, ids, gate_stats, numbers
        ),
        "function-structure": build_structure(
            diag, branches["function"], wanted, rules, ids, gate_stats, numbers
        ),
        "fault-pattern": build_symptoms(
            diag, rules, ids, wanted, symptom_stats, numbers
        ),
    }
    if args.verbose and symptom_stats:
        print(
            f"  fault patterns: {symptom_stats['groups']} groups, "
            f"{symptom_stats['kept']} of {symptom_stats['seen']} symptoms kept, "
            f"{symptom_stats['norule']} inherited a parent's rule",
            file=sys.stderr,
        )
    if args.verbose:
        # what the gate dropped, and what it kept only because a rule was undecided
        print(
            "  validity gate: "
            f"{gate_stats.get('docDropped', 0)} document links and "
            f"{gate_stats.get('nodeDropped', 0)} nodes dropped; kept "
            f"{gate_stats.get('docYes', 0)} decided, "
            f"{gate_stats.get('docUndecided', 0)} undecided, "
            f"{gate_stats.get('docNoRule', 0)} with no rule, "
            f"{gate_stats.get('docUnsure', 0)} whose rule did not decode",
            file=sys.stderr,
        )

    files = {}
    for name in sorted(trees):
        tree = trees[name]
        if tree is None:
            continue
        path = os.path.join(out_dir, f"{name}.json.gz")
        files[name] = {
            "bytes": write_json_gz(path, tree),
            "docs": tree["n"],
            "file": f"{name}.json.gz",
            "nodes": count_nodes(tree),
        }
        if args.verbose:
            print(
                f"  {name}: {files[name]['nodes']} nodes, {tree['n']} doc links",
                file=sys.stderr,
            )

    if args.no_bodies:
        body_stats, by_type, pool, search = {"skipped": True}, {}, set(), {}
    else:
        body_stats, by_type, pool, search = write_bodies(
            diag, content, read_segments(diag.con), wanted, out_dir, args.verbose
        )

    if search:
        files["search-index"] = {
            "bytes": write_json_gz(
                os.path.join(out_dir, "search-index.json.gz"), search
            ),
            "docs": len(search),
            "file": "search-index.json.gz",
        }
        if args.verbose:
            print(
                f"  search index: {len(search)} documents, "
                f"{files['search-index']['bytes'] / 1e6:.2f} MB gzipped",
                file=sys.stderr,
            )

    if args.verbose and by_type:
        # per-class coverage: a class that loses its bodies shows as a zero
        print("  bodies by document class:", file=sys.stderr)
        for code in sorted(by_type):
            row = by_type[code]
            why = f"  ({row['why']})" if row.get("why") else ""
            print(
                f"    {code}  {row['body']:>6} of {row['docs']:>6} linked{why}",
                file=sys.stderr,
            )

    pics_written = pics_missing = 0
    if args.pics and pool:
        streams = sqlite3.connect(f"file:{args.pics}?mode=ro", uri=True)
        streams.execute("PRAGMA query_only=1")
        for dest in [d for d in (args.pic_out or []) if d]:
            # the pool is shared with the repair extract: write to every pool named
            wrote, gone, _bytes = write_pictures(streams, pool, dest, args.verbose)
            pics_written, pics_missing = wrote, gone
            if args.verbose:
                print(
                    f"  pictures: {wrote} in {dest}, "
                    f"{gone} not in the stream store",
                    file=sys.stderr,
                )
        streams.close()

    index = {
        "branches": branches,
        "bodies": body_stats,
        "chassis": chassis,
        "docTypes": {
            code: dict(counts) for code, counts in sorted(by_type.items())
        },
        "documents": len(wanted),
        "files": files,
        "gate": dict(sorted(gate_stats.items())),
        "pictures": {
            "dropped": body_stats.get("picdrop", 0),
            "missing": pics_missing,
            "resolved": len(pool),
            "written": pics_written,
        },
        "symptoms": symptom_stats,
        "version": 1,
    }
    write_json(os.path.join(out_dir, "index.json"), index)
    print(json.dumps(index, indent=1, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
