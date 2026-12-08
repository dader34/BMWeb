#!/usr/bin/env python3
"""The workshop tool's own wiring documents, per chassis.

Test modules request documents by class (e.g. "Schaltplan"), and the tool
resolves them against the documents valid for the car. This extracts the six
classes, under ISTA's own identifiers (SSP-BTS-SP0000011109) and gated by the
same validity rules:

    Schaltplan / SchaltplanLanguage   circuit diagrams, SVG
    Funktionsbeschreibung             function descriptions, XML
    Einbauort                         installation locations, XML
    Steckeransicht                    connector views, XML
    Pinbelegung                       pin assignments, XML

Output: data/ista/wiring/<CHASSIS>/index.json, svg/<id>.svgz and
body/<nn>.json (sharded XML documents).

    python3 tools/ista/wiring_extract.py \
        --diagdoc ~/.../DiagDocDb.decrypted.sqlite \
        --content ~/.../xmlvalueprimitive_ENGB.sqlite \
        --chassis E46 --out data/ista/wiring
"""
import argparse
import gzip
import json
import os
import re
import sqlite3
import sys
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from validity_rules import (  # noqa: E402
    chassis_char_ids,
    decode_rule,
    read_char_names,
    read_typekeys,
    rule_applies,
)

# the six classes a module's document request can name, and their short type
CLASSES = {
    "Schaltplan": "diagram",
    "SchaltplanLanguage": "diagram",
    "Funktionsbeschreibung": "function",
    "Einbauort": "location",
    "Steckeransicht": "connector",
    "Pinbelegung": "pinout",
}

# how many body shards the XML documents are split across
SHARDS = 64


def node_class_ids(con):
    """Class name -> node class id, for the six classes.

    @param con: an open DiagDocDb connection
    """
    q = ",".join("?" * len(CLASSES))
    rows = con.execute(
        f"SELECT ID, NAME FROM XEP_NODECLASSES WHERE NAME IN ({q})",
        tuple(CLASSES),
    )
    return {r[0]: r[1] for r in rows}


def strip_ns(tag):
    """An XML tag without its namespace.

    @param tag: the raw tag
    """
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _local(tag):
    """@param tag: an element tag @returns it without its namespace"""
    return str(tag).rsplit("}", 1)[-1]


def _clean(part):
    """@param part: element text @returns it on one line, or ''"""
    return re.sub(r"\s+", " ", (part or "").strip())


# Resolve a picture's stream id through XEP_INFOSEGMENTS, never from its digits.
def read_segments(diag):
    """Picture name -> its stream id, for every PNG segment.

    @param diag: an open DiagDocDb connection
    """
    out = {}
    for name, cid in diag.execute(
        "SELECT GRAFIKNUMMER, CONTENTID FROM XEP_INFOSEGMENTS "
        "WHERE GRAFIKNUMMER IS NOT NULL AND CONTENTID IS NOT NULL "
        "AND INFORMATIONSFORMAT LIKE '%PNG%'"
    ):
        out.setdefault(str(name).upper(), cid)
    return out


def xml_body(raw, segments=None):
    """An XML document as heading, text, picture and table blocks.

    @param raw: the stored document text
    @param segments: read_segments output
    @returns a list of blocks, or None
    """
    if not raw:
        return None
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        return None
    seg = segments or {}
    out = []

    def add_text(kind, value):
        if value:
            out.append({"kind": kind, "text": value})

    def walk(el):
        name = _local(el.tag)
        if name == "GRAPHIC":
            src = re.sub(r"\.png$", "", str(el.get("SRC") or ""), flags=re.I)
            cid = seg.get(src.upper())
            if cid is not None:
                out.append({"kind": "pic", "id": cid, "caption": ""})
            return
        if name.endswith("TABLE"):
            head, rows = [], []
            for row in el:
                cells = [_clean(c.text) for c in row]
                if not any(cells):
                    continue
                if _local(row.tag).endswith("HEADROW") and not head:
                    head = cells
                else:
                    rows.append(cells)
            if rows:
                out.append({"kind": "table", "head": head, "rows": rows})
            return
        if name in ("HEADING", "DOCUMENTTITLE"):
            add_text("heading", _clean(el.text))
            return
        add_text("text", _clean(el.text))
        for kid in el:
            walk(kid)
        add_text("text", _clean(el.tail))

    for el in root:
        walk(el)
    # a caption belongs to the picture above it
    for i, block in enumerate(out):
        if block["kind"] == "pic" and i + 1 < len(out):
            nxt = out[i + 1]
            if nxt["kind"] == "text":
                block["caption"] = nxt["text"]
                nxt["_drop"] = True
    out = [b for b in out if not b.pop("_drop", False)]
    return out or None


def xml_text(raw):
    """An XML document reduced to its readable lines.

    @param raw: the stored document text
    """
    blocks = xml_body(raw)
    if not blocks:
        return None
    lines = []
    for b in blocks:
        if b["kind"] == "table":
            for row in [b["head"]] + b["rows"] if b["head"] else b["rows"]:
                line = " ".join(c for c in row if c)
                if line:
                    lines.append(line)
        elif b["kind"] == "pic":
            if b["caption"]:
                lines.append(b["caption"])
        else:
            lines.append(b["text"])
    return lines or None


def svg_bytes(raw):
    """The SVG of a diagram document, or None when it is not one.

    @param raw: the stored document text
    """
    if not raw:
        return None
    s = raw.lstrip()
    i = s.find("<svg")
    return s[i:] if i >= 0 else None


def read_rows(diag, classes):
    """Every document of the six classes with its content id.

    @param diag: an open DiagDocDb connection
    @param classes: node class id -> class name
    """
    ids = tuple(classes)
    return list(
        diag.execute(
            "SELECT i.ID, i.NODECLASS, i.IDENTIFIER, i.TITLE_ENGB, io.CONTENT_ENGB "
            "FROM XEP_INFOOBJECTS i "
            "JOIN XEP_REFCONTENTS rc ON rc.ID=i.CONTROLID "
            "JOIN XEP_IOCONTENTS io ON io.CONTROLID=rc.CONTENTCONTROLID "
            f"WHERE i.NODECLASS IN {ids} AND io.CONTENT_ENGB>0"
        )
    )


# A component's designator, from the identifier or the title.
DESIGNATOR_IDENT = re.compile(
    r"^(?:EBO|STA|PIB)-(?:EBO|STA|PIB)-[A-Z0-9_]+_[ESP]([A-Z]{1,2}\d{1,6})[A-Z]?$"
)
DESIGNATOR_TITLE = re.compile(r"\b([A-Z]{1,2}\d{2,6})\b")
DESIGNATOR_TYPES = ("location", "connector", "pinout")


def designator_index(index, bodies=None):
    """Map each component designator to its documents, dropping identical revisions.

    @param index: the chassis index entries
    @param bodies: doc id (str) -> its rendered lines, if available
    @returns designator -> list of {id, type, title, identifier}
    """
    text = bodies or {}
    out = {}
    for entry in index:
        if entry["type"] not in DESIGNATOR_TYPES:
            continue
        keys = []
        hit = DESIGNATOR_IDENT.match(entry["identifier"])
        if hit:
            keys.append(hit.group(1))
        keys.extend(DESIGNATOR_TITLE.findall(entry["title"]))
        seen = set()
        # blocks hold dicts, so compare bodies as JSON
        body = json.dumps(text.get(str(entry["id"])) or [], sort_keys=True)
        for key in keys:
            if key in seen:
                continue
            seen.add(key)
            row = out.setdefault(key, [])
            if any(d["id"] == entry["id"] for d in row):
                continue
            # an identical revision
            if body not in ("", "[]") and any(
                d["_body"] == body and d["type"] == entry["type"] for d in row
            ):
                continue
            doc = {
                "id": entry["id"],
                "type": entry["type"],
                "title": entry["title"],
                "identifier": entry["identifier"],
                "_body": body,
            }
            # the validity rule, for the app to narrow revisions to the car
            if entry.get("rule"):
                doc["rule"] = entry["rule"]
            # the picture's subheading tells one component's tabs apart
            for block in text.get(str(entry["id"])) or []:
                if block.get("kind") == "pic" and block.get("caption"):
                    doc["detail"] = block["caption"]
                    break
            row.append(doc)
    for row in out.values():
        for doc in row:
            del doc["_body"]
    return out


def write_cliques(diag, folder):
    """Write the ECU clique name -> id map shared by every chassis.

    @param diag: the DiagDocDb connection
    @param folder: data/ista/wiring
    """
    out = {}
    for cid, short in diag.execute(
        "SELECT ID, CLIQUENKURZBEZEICHNUNG FROM XEP_ECUCLIQUES"
    ):
        name = (short or "").strip().lower()
        if name:
            out[name] = cid
    path = os.path.join(folder, "cliques.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return len(out)


def write_chassis(rows, rules, classes, ids, content, folder, segments=None, verbose=False):
    """Write one chassis's documents; return its counts.

    @param rows: read_rows output
    @param rules: doc id -> validity blob
    @param classes: node class id -> class name
    @param ids: the chassis's characteristic value ids
    @param content: a Content reader
    @param folder: data/ista/wiring/<CHASSIS>
    @param verbose: print progress
    """
    os.makedirs(os.path.join(folder, "svg"), exist_ok=True)
    os.makedirs(os.path.join(folder, "body"), exist_ok=True)
    index = []
    shards = {}
    stats = {"kept": 0, "diagrams": 0, "documents": 0, "nobody": 0, "unsure": 0}
    for n, (doc_id, node_class, identifier, title, content_id) in enumerate(rows):
        tree, unsure = decode_rule(rules.get(doc_id))
        if not unsure and not rule_applies(tree, ids):
            continue
        kind = CLASSES[classes[node_class]]
        raw = content.get(content_id)
        entry = {
            "id": doc_id,
            "identifier": identifier or "",
            "title": (title or "").strip(),
            "type": kind,
        }
        if unsure:
            entry["unsure"] = True
            stats["unsure"] += 1
        # the app decides per car with the decoded rule
        if tree:
            entry["rule"] = tree
        if kind == "diagram":
            svg = svg_bytes(raw)
            if svg is None:
                stats["nobody"] += 1
                continue
            with gzip.GzipFile(
                os.path.join(folder, "svg", f"{doc_id}.svgz"), "wb", mtime=0
            ) as fh:
                fh.write(svg.encode("utf-8"))
            stats["diagrams"] += 1
        else:
            lines = xml_body(raw, segments)
            if lines is None:
                stats["nobody"] += 1
                continue
            shard = f"{doc_id % SHARDS:02d}"
            shards.setdefault(shard, {})[str(doc_id)] = lines
            entry["shard"] = shard
            stats["documents"] += 1
        index.append(entry)
        stats["kept"] += 1
        if verbose and n and n % 20000 == 0:
            print(f"  {n} of {len(rows)} rows...", file=sys.stderr)
    for shard, docs in shards.items():
        raw = json.dumps(docs, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        with open(os.path.join(folder, "body", f"{shard}.json"), "w", encoding="utf-8") as fh:
            fh.write(raw)
    index.sort(key=lambda e: (e["type"], e["identifier"]))
    # every rendered body, to spot identical revisions
    bodies = {}
    for docs in shards.values():
        bodies.update(docs)
    with open(os.path.join(folder, "index.json"), "w", encoding="utf-8") as fh:
        json.dump(
            {
                "chassis": os.path.basename(folder),
                "documents": index,
                "designators": designator_index(index, bodies),
            },
            fh,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
    return stats


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--diagdoc", required=True, help="DiagDocDb.decrypted.sqlite")
    ap.add_argument("--content", required=True, help="xmlvalueprimitive_ENGB.sqlite")
    ap.add_argument("--chassis", default="E46", help="development codes, comma separated")
    ap.add_argument("--out", default="data/ista/wiring", help="output folder")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args()

    diag = sqlite3.connect(f"file:{args.diagdoc}?mode=ro", uri=True)
    diag.execute("PRAGMA query_only=1")
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from diag_structure_extract import Content  # noqa: E402

    content = Content(args.content)
    classes = node_class_ids(diag)
    rows = read_rows(diag, classes)
    rules = {r[0]: r[1] for r in diag.execute("SELECT ID, RULE FROM XEP_RULES")}
    typekeys = read_typekeys(diag)
    segments = read_segments(diag)
    char_names = read_char_names(diag)
    if args.verbose:
        print(f"{len(rows)} documents across {len(classes)} classes", file=sys.stderr)

    os.makedirs(args.out, exist_ok=True)
    n_cliques = write_cliques(diag, args.out)
    if args.verbose:
        print(f"{n_cliques} ECU cliques -> cliques.json", file=sys.stderr)

    out = {}
    for chassis in [c.strip().upper() for c in args.chassis.split(",") if c.strip()]:
        ids = chassis_char_ids(typekeys, char_names, chassis)
        folder = os.path.join(args.out, chassis)
        stats = write_chassis(
            rows, rules, classes, ids, content, folder, segments, args.verbose
        )
        size = sum(
            os.path.getsize(os.path.join(dp, f))
            for dp, _dn, fn in os.walk(folder)
            for f in fn
        )
        stats["mb"] = round(size / 1e6, 1)
        out[chassis] = stats
    print(json.dumps(out, indent=1, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
