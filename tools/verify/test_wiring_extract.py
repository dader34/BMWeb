#!/usr/bin/env python3
"""Checks the wiring extract indexes documents by their identifier's designator and title, and builds bodies."""
import importlib.util
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
TOOL = os.path.join(ROOT, "tools", "ista", "wiring_extract.py")

spec = importlib.util.spec_from_file_location("wiring_extract", TOOL)
W = importlib.util.module_from_spec(spec)
spec.loader.exec_module(W)


def entry(doc_id, identifier, title, kind):
    """@returns one index entry in the shape write_chassis stores"""
    return {"id": doc_id, "identifier": identifier, "title": title, "type": kind}


def body(*lines, pic=None, caption=""):
    """@returns a document body in the block shape xml_body produces"""
    out = [{"kind": "text", "text": t} for t in lines]
    if pic is not None:
        out.append({"kind": "pic", "id": pic, "caption": caption})
    return out


class TestIdentifierDesignator(unittest.TestCase):
    def test_the_identifier_carries_the_designator(self):
        for ident, want in [
            ("EBO-EBO-E46_EB6217B", "B6217"),
            ("EBO-EBO-E46_EX01054A", "X01054"),
            ("STA-STA-E46_SX782A", "X782"),
            ("PIB-PIB-E46_PR33A", "R33"),
            ("PIB-PIB-E46_PA6000G", "A6000"),
        ]:
            hit = W.DESIGNATOR_IDENT.match(ident)
            self.assertIsNotNone(hit, ident)
            self.assertEqual(hit.group(1), want, ident)

    def test_the_chassis_field_is_positional_not_searched(self):
        # an E53 document with designator E46
        hit = W.DESIGNATOR_IDENT.match("PIB-PIB-E53_PE46B")
        self.assertIsNotNone(hit)
        self.assertEqual(hit.group(1), "E46")

    def test_a_shape_it_does_not_know_is_not_guessed_at(self):
        for ident in ["", "EBO-EBO-E46", "SOMETHING-ELSE", "EBO-EBO-E46_EXX"]:
            self.assertIsNone(W.DESIGNATOR_IDENT.match(ident), ident)


class TestIndex(unittest.TestCase):
    def test_a_location_indexes_every_designator_its_title_lists(self):
        idx = W.designator_index(
            [entry(1, "EBO-EBO-E46_EB6254F", "B6254, X6254", "location")]
        )
        self.assertEqual(sorted(idx), ["B6254", "X6254"])
        self.assertEqual(idx["X6254"][0]["id"], 1)

    def test_several_documents_can_carry_one_designator(self):
        idx = W.designator_index(
            [
                entry(1, "EBO-EBO-E46_EB6254F", "B6254, X6254", "location"),
                entry(2, "STA-STA-E46_SX6254A", "X6254 Component connector", "connector"),
            ]
        )
        self.assertEqual([d["type"] for d in idx["X6254"]], ["location", "connector"])
        self.assertEqual([d["id"] for d in idx["B6254"]], [1])

    def test_one_document_is_listed_once_per_designator(self):
        idx = W.designator_index(
            [entry(1, "EBO-EBO-E46_EB6217B", "B6217, X6217", "location")]
        )
        self.assertEqual(len(idx["B6217"]), 1)

    def test_diagrams_are_not_indexed(self):
        idx = W.designator_index(
            [entry(1, "SP-SP-E46_X6254", "X6254 wiring diagram", "diagram")]
        )
        self.assertEqual(idx, {})

    def test_prose_in_a_title_does_not_invent_a_designator(self):
        idx = W.designator_index(
            [entry(1, "PIB-PIB-E46_PR33A", "R33 Steering angle sensor", "pinout")]
        )
        self.assertEqual(sorted(idx), ["R33"])


class TestRevisionCollapse(unittest.TestCase):
    """Identical revisions of one kind collapse to one."""

    def test_identical_revisions_collapse_to_one(self):
        docs = [
            entry(i, "EBO-EBO-E46_EB6254%s" % r, "B6254, X6254", "location")
            for i, r in enumerate("ABCDEF", start=1)
        ]
        same = body("Installation position", "underside of oil pan")
        idx = W.designator_index(docs, {str(i): same for i in range(1, 7)})
        self.assertEqual(len(idx["X6254"]), 1)
        self.assertEqual(idx["X6254"][0]["identifier"], "EBO-EBO-E46_EB6254A")

    def test_revisions_that_read_differently_are_all_kept(self):
        docs = [
            entry(1, "EBO-EBO-E46_EA6000A", "A6000, X60001", "location"),
            entry(2, "EBO-EBO-E46_EA6000C", "A6000, X60001", "location"),
        ]
        bodies = {
            "1": body("Installation position", "rear LH side of engine compartment"),
            "2": body("Installation position", "in electronics box in water box left"),
        }
        idx = W.designator_index(docs, bodies)
        self.assertEqual(len(idx["A6000"]), 2)

    def test_a_different_kind_is_never_collapsed_into_another(self):
        docs = [
            entry(1, "EBO-EBO-E46_EB6254A", "B6254, X6254", "location"),
            entry(2, "STA-STA-E46_SX6254A", "X6254 Component connector", "connector"),
        ]
        idx = W.designator_index(docs, {"1": body("same"), "2": body("same")})
        self.assertEqual([d["type"] for d in idx["X6254"]], ["location", "connector"])

    def test_no_private_field_reaches_the_shipped_index(self):
        idx = W.designator_index(
            [entry(1, "EBO-EBO-E46_EB6254A", "B6254, X6254", "location")],
            {"1": body("text")},
        )
        for rows in idx.values():
            for doc in rows:
                self.assertNotIn("_body", doc)


INSTALL_XML = """<DIAGNOSISDOCUMENT CHARSET="UTF-8" LANGUAGE="en-GB">
  <INSTALLATIONLOCATION>
    <HEADING>Installation position</HEADING>
    <DOCUMENTTITLE>B6254, X6254</DOCUMENTTITLE>
    <GRAPHIC SRC="G_062063.png" LINKID="G1"/>
    <GRAPHICSUBHEADING>underside of oil pan</GRAPHICSUBHEADING>
    <LEGENDTABLE>
      <LEGENDROW>
        <LEGENDNAME>B6254</LEGENDNAME>
        <LEGENDEXPLANATION>Oil level sensor</LEGENDEXPLANATION>
      </LEGENDROW>
    </LEGENDTABLE>
  </INSTALLATIONLOCATION>
</DIAGNOSISDOCUMENT>"""


class TestDocumentBody(unittest.TestCase):
    """Document bodies keep their picture and legend structure."""

    def setUp(self):
        # graphic ids must be looked up, not derived from the name
        self.segments = {"G_062063": 2000004114757}

    def test_the_graphic_resolves_through_the_segments_table(self):
        blocks = W.xml_body(INSTALL_XML, self.segments)
        pics = [b for b in blocks if b["kind"] == "pic"]
        self.assertEqual(len(pics), 1)
        self.assertEqual(pics[0]["id"], 2000004114757)

    def test_the_subheading_becomes_the_pictures_caption(self):
        blocks = W.xml_body(INSTALL_XML, self.segments)
        pic = next(b for b in blocks if b["kind"] == "pic")
        self.assertEqual(pic["caption"], "underside of oil pan")
        self.assertNotIn(
            "underside of oil pan",
            [b.get("text") for b in blocks if b["kind"] != "pic"],
        )

    def test_the_legend_is_a_table(self):
        blocks = W.xml_body(INSTALL_XML, self.segments)
        tables = [b for b in blocks if b["kind"] == "table"]
        self.assertEqual(len(tables), 1)
        self.assertEqual(tables[0]["rows"], [["B6254", "Oil level sensor"]])
        self.assertEqual(tables[0]["head"], [])

    def test_a_graphic_with_no_segment_is_dropped_not_guessed(self):
        blocks = W.xml_body(INSTALL_XML, {})
        self.assertEqual([b for b in blocks if b["kind"] == "pic"], [])

    def test_the_words_still_come_out_for_the_search_index(self):
        lines = W.xml_text(INSTALL_XML)
        self.assertIn("Installation position", lines)
        self.assertIn("B6254 Oil level sensor", lines)


class TestTabDetail(unittest.TestCase):
    """Documents of one kind are told apart by caption."""

    def test_the_caption_rides_along_as_the_tabs_detail(self):
        docs = [
            entry(1, "EBO-EBO-E46_EA8680D", "A8680, X8680", "location"),
            entry(2, "EBO-EBO-E46_EA8680F", "A8680, X8680", "location"),
        ]
        bodies = {
            "1": body("Installation position", pic=11, caption="in water box left"),
            "2": body("Installation position", pic=22, caption="in electronics box"),
        }
        idx = W.designator_index(docs, bodies)
        self.assertEqual(
            [d.get("detail") for d in idx["X8680"]],
            ["in water box left", "in electronics box"],
        )


class TestAgainstTheRealExtract(unittest.TestCase):
    """The E46 extract, when present."""

    def setUp(self):
        import json

        path = os.path.join(ROOT, "data", "ista", "wiring", "E46", "index.json")
        if not os.path.exists(path):
            self.skipTest("no E46 wiring extract on this machine")
        with open(path, encoding="utf-8") as fh:
            self.index = json.load(fh)
        # shipped bodies, flattened
        self.bodies = {}
        body_dir = os.path.join(os.path.dirname(path), "body")
        for name in sorted(os.listdir(body_dir)):
            with open(os.path.join(body_dir, name), encoding="utf-8") as fh:
                self.bodies.update(json.load(fh))

    def test_the_index_is_rebuilt_from_the_documents_it_ships(self):
        fresh = W.designator_index(self.index["documents"], self.bodies)
        self.assertEqual(fresh, self.index["designators"])

    def test_every_designator_points_at_a_document_that_shipped(self):
        have = {str(d["id"]): d for d in self.index["documents"]}
        for key, rows in self.index["designators"].items():
            for row in rows:
                doc = have.get(str(row["id"]))
                self.assertIsNotNone(doc, f"{key} points at missing {row['id']}")
                self.assertIn(doc["type"], W.DESIGNATOR_TYPES)
                self.assertTrue(doc.get("shard"), f"no shard on {doc['id']}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
