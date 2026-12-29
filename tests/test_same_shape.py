"""One shape in several files (issue #469): when two people have the same shape in their files, a merge keeps both outlines,
and both copies hold the same comments, so the shape has one thread; each copy keeps its own history. Two copies are one
shape when they had the same id, author (none for a model's) and time it was drawn (``properties.shape``, ``author``,
``created``). allineate.labels join_same_shapes and packages/annotate/src/same.ts joinSame do this;
tests/fixtures/history/same.json holds the cases for both."""
import copy
import json
from pathlib import Path

import pytest

from allineate import labels as L
from allineate import merge as M

SAME = json.loads((Path(__file__).parent / "fixtures" / "history" / "same.json").read_text())
VOL = L.VolumeRef(shape=(3, 8, 8), voxel_size_um=(4.0, 2.0, 2.0), dandiset="000108",
                  asset="sub-X/ses-1/micr/sub-X_sample-1_stain-YO_SPIM.ome.zarr", level=3)
T0, T1, T2, T3 = (f"2026-12-26T{h:02d}:00:00.000Z" for h in (9, 10, 11, 12))


@pytest.mark.parametrize("case", SAME["cases"], ids=[c["name"] for c in SAME["cases"]])
def test_copies_are_joined_as_the_page_joins_them(case):
    got = copy.deepcopy(case["annotations"])
    L.join_same_shapes(got)
    assert got == case["want"]
    back = copy.deepcopy(case["annotations"])[::-1]
    L.join_same_shapes(back)
    assert sorted(back, key=lambda a: a["id"]) == sorted(case["want"], key=lambda a: a["id"])
    again = copy.deepcopy(case["want"])
    L.join_same_shapes(again)
    assert again == case["want"]


def rec(n, by, kind, at, shape="s1", **more):
    return {"id": f"rec-{n:04d}", "shape": shape, "by": by, "at": at, "kind": kind, **more}


def person_file(who, vertices, records, *, created=T0, also=None):
    """A file of `who` with s1, which ana drew at `created` (each has it, one got it from the other), with `records`, and
    `also`: a shape that only this file has."""
    d = L.LabelDocument(VOL, doc_id=f"of-{who}")
    p = d.add_provenance("human", annotator=who, date=T1, tool="allineate.trace")
    d.add_label_set("regions", "regions", (3, 8, 8))
    d.paint("regions", (slice(1, 2), slice(0, 4), slice(0, 4)), "cortex", p)
    props = {"tool": "trace", "kind": "polygon", "mode": "add", "fill": True, "level": 3, "records": records}
    d.add_annotation("polygon", "cortex", p, {"plane": {"axis": "z", "position_um": 4.0}, "vertices_um": vertices}, ann_id="s1",
                     label_set="regions", properties=props, author="ana", created=created)
    if also:
        d.add_annotation("polygon", "cortex", p, {"plane": {"axis": "z", "position_um": 4.0}, "vertices_um": vertices},
                         ann_id=also[0], label_set="regions", author=who, created=T2,
                         properties={"tool": "trace", "kind": "polygon", "mode": "add", "fill": True, "level": 3, "records": also[1]})
    return d


SQUARE = [[0.5, 0.5], [0.5, 7.5], [7.5, 7.5], [7.5, 0.5]]
SMALLER = [[0.5, 0.5], [0.5, 5.5], [5.5, 5.5], [5.5, 0.5]]
ASK = rec(1, "ana", "comment.add", T1, text="Is this the edge?")
ANSWER = rec(2, "ben", "comment.add", T2, text="Not here.", to="rec-0001")
MOVED = rec(3, "ben", "shape.outline", T2, **{"from": {"source": "human", "annotator": "ana"}})
OWN = [rec(4, "ana", "comment.add", T2, shape="s7", text="Mine alone.")]


def merged(order):
    files = {"ana": person_file("ana", SQUARE, [ASK], also=("s7", OWN)),
             "ben": person_file("ben", SMALLER, [ASK, ANSWER, MOVED])}
    return M.merge_documents({k: files[k] for k in order}, merged_by="dave", date="2026-12-26", doc_id="m").doc, files


def test_a_shape_that_both_files_have_is_one_shape_after_a_merge_with_both_outlines():
    m, files = merged(("ana", "ben"))
    a, b = m.annotations["ana/s1"], m.annotations["ben/s1"]
    assert a.geometry["vertices_um"] == SQUARE and b.geometry["vertices_um"] == SMALLER        # each outline is kept
    assert a.label_set == "regions__ana" and b.label_set == "regions__ben"
    assert a.properties["shape"] == b.properties["shape"] == "s1"                               # both point to the shape
    assert a.properties["records"] == [ASK, ANSWER] and b.properties["records"] == [ASK, ANSWER, MOVED]   # one thread; ben moved his
    alone = m.annotations["ana/s7"]                                                             # only one file has it: its records as
    assert alone.properties["shape"] == "s7" and alone.properties["records"] == OWN            # they were, and the id it had
    assert m.annotations["ben/s1"].properties["shape"] == "s1"
    assert L.validate(m.to_dict()) == [] and L.validate_deep(m) == []


def test_the_order_of_the_files_does_not_matter_and_joining_again_changes_nothing():
    one, _ = merged(("ana", "ben"))
    two, _ = merged(("ben", "ana"))
    for aid in ("ana/s1", "ben/s1", "ana/s7"):
        assert one.annotations[aid].properties == two.annotations[aid].properties
        assert one.annotations[aid].geometry == two.annotations[aid].geometry
    before = L.canonical_json(one.to_dict())
    assert L.join_same_shapes(one.annotations.values()) == {"joined": 1, "apart": 0, "left_out": {}}
    assert L.canonical_json(one.to_dict()) == before
    back = L.LabelDocument.from_dict(json.loads(before))
    assert L.join_same_shapes(back.annotations.values())["joined"] == 1 and L.canonical_json(back.to_dict()) == before


def test_the_same_id_alone_is_not_the_same_shape():
    files = {"ana": person_file("ana", SQUARE, [ASK]), "ben": person_file("ben", SQUARE, [ANSWER], created=T1)}
    m = M.merge_documents(files, merged_by="dave", date="2026-12-26", doc_id="m").doc
    assert m.annotations["ana/s1"].properties["records"] == [ASK] and m.annotations["ben/s1"].properties["records"] == [ANSWER]


def test_a_comment_that_its_writer_deleted_in_one_file_leaves_no_text_in_the_merge():
    gone = [{k: v for k, v in ASK.items() if k != "text"}, rec(5, "ana", "comment.delete", T3, of="rec-0001", own=True)]
    files = {"ana": person_file("ana", SQUARE, [ASK, ANSWER]), "ben": person_file("ben", SQUARE, gone)}
    m = M.merge_documents(files, merged_by="dave", date="2026-12-26", doc_id="m").doc
    text = L.canonical_json(m.to_dict())
    assert "Is this the edge?" not in text and "Not here." in text
    assert m.annotations["ana/s1"].properties["records"] == m.annotations["ben/s1"].properties["records"]


def test_records_are_read_as_the_page_reads_them():
    """read_records keeps what comments.ts readRecords keeps: of an edited comment the last text, of a deleted one no text,
    and records that break a rule, or are about a comment that is not there, are left out."""
    edit = rec(6, "ana", "comment.edit", T2, of="rec-0001", text="Is this the outer edge?")
    late = rec(7, "ana", "comment.edit", T3, of="rec-0001", text="Is this the edge, then?")
    lost = rec(8, "ben", "thread.resolve", T3, of="rec-9999")
    bad = [{"id": "x"}, {**ASK, "id": "rec-0010", "at": "2026-02-30T10:00:00.000Z"}, {**ASK, "id": "rec-0011", "by": "\ud800"},
           {**ASK, "id": "rec-0012", "text": "x" * 4001}, {**ASK, "id": "rec-0013", "deep": [[[["no"]]]]}]
    got, out = L.read_records([ASK, edit, late, lost, *bad])
    assert got == [{k: v for k, v in ASK.items() if k != "text"}, late] and out == 1 + len(bad)
    assert L.read_records(got) == (got, 0)
    assert L.read_records(None) == ([], 0) and L.read_records({"no": 1}) == ([], 1)


def test_a_comment_that_somebody_else_deleted_in_one_file_keeps_its_text_as_an_earlier_one():
    """Ben deleted Ana's comment in his file: no copy loses her text without a word. It stays as `comment.was` in both, as when
    comments are added from a file; so does a text that somebody else replaced."""
    gone = [{k: v for k, v in ASK.items() if k != "text"}, rec(5, "ben", "comment.delete", T3, of="rec-0001")]
    changed = [{k: v for k, v in ASK.items() if k != "text"}, rec(6, "ben", "comment.edit", T3, of="rec-0001", text="Not that.")]
    for theirs, now in ((gone, None), (changed, "Not that.")):
        for order in (("ana", "ben"), ("ben", "ana")):
            files = {"ana": person_file("ana", SQUARE, [ASK]), "ben": person_file("ben", SQUARE, theirs)}
            m = M.merge_documents({k: files[k] for k in order}, merged_by="dave", date="2026-12-26", doc_id="m").doc
            a, b = (m.annotations[f"{k}/s1"].properties["records"] for k in ("ana", "ben"))
            was = [r for r in a if r["kind"] == "comment.was"]
            assert a == b and len(was) == 1 and was[0]["text"] == "Is this the edge?" and was[0]["of"] == "rec-0001"
            assert (was[0]["id"], was[0]["by"], was[0]["at"]) == (ASK["id"], ASK["by"], ASK["at"])
            assert [r.get("text") for r in a if r["kind"] == "comment.edit"] == ([now] if now else [])


def test_nothing_is_dropped_without_a_word():
    """Copies that together have more comments than a shape can have are not joined: each keeps its own, and the report says
    so; a record that breaks a rule stays in its copy; what the join leaves out is counted."""
    many = lambda who, start: [rec(start + i, who, "comment.add", T1, text=f"{who} {i}") for i in range(150)]
    files = {"ana": person_file("ana", SQUARE, many("ana", 0)), "ben": person_file("ben", SQUARE, many("ben", 1000))}
    r = M.merge_documents(files, merged_by="dave", date="2026-12-26", doc_id="m")
    assert r.report["same_shapes"] == {"joined": 0, "apart": 1, "left_out": 0}
    assert r.doc.annotations["ana/s1"].properties["records"] == many("ana", 0) and r.doc.annotations["ben/s1"].properties["shape"] == "s1"
    other = {"id": "made-by-another-program", "kind": "note", "text": "kept"}
    blank = rec(9, "ben", "comment.add", T2)                                                    # a comment without a text
    files = {"ana": person_file("ana", SQUARE, [ASK, other]), "ben": person_file("ben", SQUARE, [ANSWER, blank])}
    r = M.merge_documents(files, merged_by="dave", date="2026-12-26", doc_id="m")
    assert r.report["same_shapes"] == {"joined": 1, "apart": 0, "left_out": 1}
    assert r.doc.annotations["ana/s1"].properties["records"] == [ASK, ANSWER, other]
    assert r.doc.annotations["ben/s1"].properties["records"] == [ASK, ANSWER]


def test_a_merged_file_merged_again_with_one_of_its_files_keeps_one_thread():
    """Every copied shape has the id it had (`properties.shape`): a shape that only one file had is one shape with its copy in a
    merged file too, and a deletion in a merged file is shown on the copies of another file (#451). A merged file is taken
    with the sets of a person, and only that person's shapes come with them (#562)."""
    m, files = merged(("ana", "ben"))
    say = rec(20, "cy", "comment.add", T3, shape="s7", text="Seen.")
    m.annotations["ana/s7"].properties["records"] = [*OWN, say]
    was = M.AuthorInput("was", m, sets={"regions": "regions__ana"})                   # ana's labels in the merged file
    again = M.merge_documents([was, M.AuthorInput("ana", files["ana"])], merged_by="dave", date="2026-12-27", doc_id="m2").doc
    assert again.annotations["was/ana/s7"].properties["shape"] == again.annotations["ana/s7"].properties["shape"] == "s7"
    assert again.annotations["was/ana/s7"].properties["records"] == again.annotations["ana/s7"].properties["records"] == [*OWN, say]
    assert sorted(again.annotations) == ["ana/s1", "ana/s7", "was/ana/s1", "was/ana/s7"]          # not ben's
    cut = copy.deepcopy(m)
    a = cut.annotations.pop("ben/s1")
    cut.records = [rec(21, "cy", "shape.delete", T3, shape="ben/s1", of="ben/s1", author=a.author, created=a.created)]
    q = lambda doc: M.AuthorInput("ana", doc, sets={"regions": "regions__ana"})
    for order in ((q(cut), M.AuthorInput("ben", files["ben"])), (M.AuthorInput("ben", files["ben"]), q(cut))):
        again = M.merge_documents(list(order), merged_by="dave", date="2026-12-27", doc_id="m2").doc
        assert again.records == [] and again.annotations["ben/s1"].properties["records"][-1] == cut.records[0]
        assert cut.records[0] not in again.annotations["ana/s1"].properties["records"]     # kept beside it: not deleted


def test_a_copy_that_a_person_kept_beside_the_one_they_deleted_does_not_say_it_was_deleted():
    """Dana opens a merged file with three copies of one shape, moves ben's and deletes it, and keeps the others. In the next
    merge, the copy in another file gets her deletion, and the copies she kept do not (review of #558). Her move was of the
    copy she deleted: it stays in the list (review of #573)."""
    files = {"ana": person_file("ana", SQUARE, [ASK]), "ben": person_file("ben", SMALLER, [ASK, MOVED]),
             "cy": person_file("cy", SMALLER, [ASK])}
    m = M.merge_documents(files, merged_by="dave", date="2026-12-26", doc_id="m").doc
    gone = m.annotations.pop("ben/s1")
    frm = {"from": {"source": "human", "annotator": "ana"}}
    dana = [rec(30, "Dana", "shape.outline", T3, shape="ben/s1", **frm),
            rec(31, "Dana", "shape.delete", T3, shape="ben/s1", of="ben/s1", author=gone.author, created=gone.created, **frm)]
    m.records = [MOVED | {"shape": "ben/s1"}, *dana]                     # the history of the deleted copy, as the page keeps it
    kept = [i for i in M.inputs_of(m) if i.author != "ben"]                # ana's and cy's labels of the merged file (#562)
    for order in ((*kept, M.AuthorInput("ben", files["ben"])), (M.AuthorInput("ben", files["ben"]), *kept)):
        again = M.merge_documents(list(order), merged_by="dave", date="2026-12-27", doc_id="m2").doc
        copies = {i: a.properties["records"] for i, a in again.annotations.items() if a.properties["shape"] == "s1"}
        assert sorted(copies) == ["ana/s1", "ben/s1", "cy/s1"]
        assert copies.pop("ben/s1")[-1:] == dana[1:]                         # ben's own copy, in another file: deleted there,
        assert again.records == [MOVED | {"shape": "ben/s1"}, dana[0]]       # and the moves were of the copy she deleted
        for i, recs in copies.items():                                     # the ones she kept say nothing of her
            assert [r for r in recs if r["by"] == "Dana" or r["kind"] == "shape.delete"] == [], i
    alone = M.merge_documents(M.inputs_of(m), merged_by="dave", date="2026-12-27", doc_id="m3").doc   # no other file has it: her
    assert alone.records == m.records                                                     # records stay in the file
    assert all(r["by"] != "Dana" for a in alone.annotations.values() for r in a.properties.get("records", []))

