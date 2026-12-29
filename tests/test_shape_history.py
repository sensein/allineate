"""The history of a shape (issue #451): who or what drafted it and each edit since, as records in its ``properties.records``
beside its comments (#462), and the records of shapes that are no longer in a document in its own ``records`` (label
schema 1.5.0; docs/labels/SCHEMA.md, "History of a shape"). allineate.labels keeps them as they are, allineate.merge joins them,
and what a training or a benchmark takes from a document does not change with them: the history says what happened, not
how much a shape counts (docs/labels/QA.md)."""
import copy
import json
import os
from pathlib import Path

import numpy as np
import pytest

from allineate import labels as L
from allineate import merge as M

VOL = L.VolumeRef(shape=(3, 8, 8), voxel_size_um=(4.0, 2.0, 2.0), dandiset="000108",
                  asset="sub-X/ses-1/micr/sub-X_sample-1_stain-YO_SPIM.ome.zarr", level=3)
T0, T1, T2, T3 = (f"2026-12-26T{h:02d}:00:00.000Z" for h in (9, 10, 11, 12))
MODEL = {"source": "pseudo", "tool": "cellpose", "tool_version": "3.0.10", "date": "2026-12-14"}
SQUARE = [[0.5, 0.5], [0.5, 7.5], [7.5, 7.5], [7.5, 0.5]]


def rec(n, shape, by, kind, at, **more):
    """A record in the form of #475: id, shape, by, at, kind, and the fields of its kind."""
    return {"id": f"hist-{n:04d}", "shape": shape, "by": by, "at": at, "kind": kind, **more}


def outline(shape="s1", by="ana", n=1, at=T1):
    return rec(n, shape, by, "shape.outline", at, **{"from": MODEL})


def drafted(history=True, deleted=True):
    """A model's region that two people edited (ana moved its outline, ben renamed it), with a comment; a region of the
    model's own voxels that ben renamed (its outline and class are the model's, #451 b); and the records of a second shape
    that ben deleted."""
    d = L.LabelDocument(VOL, doc_id="history")
    m = d.add_provenance("pseudo", tool="cellpose", tool_version="3.0.10", date="2026-12-14")
    h = d.add_provenance("human", annotator="ana", date=T1, tool="allineate.trace")
    d.add_label_set("regions", "regions", (3, 8, 8))
    d.paint("regions", (slice(1, 2), slice(0, 4), slice(0, 4)), "cortex", h)
    d.paint("regions", (slice(1, 2), slice(4, 8), slice(4, 8)), "white_matter", m)
    corner = [[8.5, 8.5], [8.5, 15.5], [15.5, 15.5], [15.5, 8.5]]
    d.add_annotation("polygon", "white_matter", m, {"plane": {"axis": "z", "position_um": 4.0}, "vertices_um": corner}, ann_id="s4",
                     label_set="regions", properties={"tool": "trace", "kind": "polygon", "mode": "add", "fill": True, "level": 3,
                                                      **({"records": [rec(7, "s4", "ben", "shape.name", T2)]} if history else {})})
    props = {"tool": "trace", "kind": "polygon", "mode": "add", "fill": True, "level": 3}
    if history:
        props["records"] = [outline(), rec(2, "s1", "ben", "shape.name", T2),
                            rec(3, "s1", "ben", "comment.add", T2, text="Is this the edge?")]
    d.add_annotation("polygon", "cortex", h, {"plane": {"axis": "z", "position_um": 4.0}, "vertices_um": SQUARE}, ann_id="s1",
                     label_set="regions", properties=props, author="ana", created=T0)
    if deleted:
        d.records = [outline("s2", "ben", 4, T1),
                     rec(5, "s2", "ben", "shape.delete", T3, of="s2", author="ana", created=T0, **{"from": MODEL})]
    return d


def test_the_history_of_a_shape_and_of_a_deleted_one_is_kept_as_it_is():
    d = drafted()
    out = json.loads(L.canonical_json(d.to_dict()))
    assert out["schema_version"] == L.PLAIN_VERSION == "1.5.0" and L.validate(out) == []
    assert out["records"] == drafted().records and "extra" not in out
    a = next(x for x in out["annotations"] if x["id"] == "s1")
    assert [r["kind"] for r in a["properties"]["records"]] == ["shape.outline", "shape.name", "comment.add"]
    back = L.LabelDocument.from_dict(out)
    assert back.records == d.records and L.canonical_json(back.to_dict()) == L.canonical_json(out)


def test_a_document_without_deleted_shapes_has_no_records_key():
    assert "records" not in drafted(deleted=False).to_dict()
    assert L.LabelDocument.from_dict(drafted(deleted=False).to_dict()).records == []


def test_records_that_an_older_reader_kept_under_extra_come_back():
    """A reader older than 1.5.0 writes the top-level key it does not know back under `extra`: what looks like a record comes
    back from there, and the rest stays as it was."""
    d = drafted().to_dict()
    r0, r1 = d.pop("records")
    d["extra"] = {"records": [r1, r0], "other": {"x": 1}}
    back = L.LabelDocument.from_dict(d)
    assert back.records == [r0, r1] and back.extra == {"other": {"x": 1}}
    d["records"], d["extra"]["records"] = [r1], [r0, r1]                 # both: each record once
    assert L.LabelDocument.from_dict(d).records == [r0, r1]
    d["extra"]["records"] = ["a text", r0, {"note": "no id"}, {"note": "no id either"}]
    back = L.LabelDocument.from_dict(d)
    assert back.records == [r0, r1] and back.extra["records"] == ["a text", {"note": "no id"}, {"note": "no id either"}]


@pytest.mark.parametrize("bad", [
    {"at": "2026-12-26T12:00:00Z"}, {"at": "2026-12-26T12:00:00.000+01:00"}, {"id": "short"}, {"by": ""}, {"by": "b" * 201},
    {"kind": "Shape.delete"}, {"Note": 1}, {"kind": "shape.delete.again"}, {f"f{i}": i for i in range(20)}])
def test_a_record_that_breaks_a_rule_stays_under_extra(bad):
    """A record of a deleted shape that this version does not read (written by another program) is not lost when the file is
    opened and saved: it stays under `extra`, before what is there, and once, also when the file is opened and saved again."""
    d = drafted().to_dict()
    r0, r1 = d["records"]
    wrong = {**r1, **bad}
    assert not L.is_record(wrong)
    d["records"], d["extra"] = [r0, wrong], {"records": ["a text", wrong]}
    assert L.validate(d) == []
    back = L.LabelDocument.from_dict(d)
    assert back.records == [r0] and back.extra["records"] == [wrong, "a text"]
    again = L.LabelDocument.from_dict(json.loads(L.canonical_json(back.to_dict())))
    assert again.records == [r0] and again.extra == back.extra
    d.pop("extra")
    assert L.LabelDocument.from_dict(d).extra == {"records": [wrong]}


def test_a_file_before_1_5_0_with_records_of_another_program_opens_and_keeps_them():
    """Before 1.5.0, a top-level `records` is a key of another program: it is not read as the history, nor refused, and it is
    written back as it was (under `extra`, as every unknown key)."""
    d = drafted(history=False, deleted=False).to_dict()
    d["schema_version"], d["records"] = "1.4.0", ["first run", "second run", {"id": "x"}]
    assert L.validate(d) == []
    back = L.LabelDocument.from_dict(d)
    assert back.records == [] and back.extra["records"] == ["first run", "second run", {"id": "x"}]


@pytest.mark.parametrize("bad", ["records", {"a": 1}, [1], [{"id": "x"}, None]])
def test_records_are_a_list_of_objects(bad):
    d = drafted().to_dict()
    d["records"] = bad
    assert any(e.startswith("records: a list of objects required") for e in L.validate(d))


def test_the_records_of_a_document_have_a_limit():
    d = drafted().to_dict()
    assert L.limit_errors(d, {"records": 1}) == ["records: 2 records (limit 1)"] and L.limit_errors(d) == []


def test_join_records_keeps_each_record_once_in_the_order_of_time_whatever_the_order_of_the_copies():
    a, b, c = outline(n=1, at=T2), outline("s2", n=2, at=T1), rec(1, "s1", "ben", "shape.name", T1)
    changed = {**a, "by": "someone else"}
    assert L.join_records([a, b], [changed, c, "not a record"], None) == [c, b, {**a, "by": "someone else"}]   # the larger name
    assert L.join_records([changed], [a]) == L.join_records([a], [changed])
    assert L.join_records([a, b, c]) == L.join_records([c], [b, a])


@pytest.mark.parametrize("case", json.loads((Path(__file__).parent / "fixtures" / "history" / "join.json").read_text())["cases"],
                         ids=lambda c: c["what"])
def test_join_records_joins_as_the_page_does(case):
    """tests/fixtures/history/join.json: the same cases as records.ts joinRecs (packages/annotate/test/history.test.ts). A name
    goes before "anonymous" in `by`, `author` and `from.annotator`, whatever the order of the copies."""
    assert L.join_records(*case["copies"]) == case["joined"]
    assert L.join_records(*reversed(case["copies"])) == case["joined"]
    assert L.join_records(case["joined"], case["joined"]) == case["joined"]


def test_a_merge_joins_the_records_of_every_input_and_keeps_each_shapes_own():
    one, two = drafted(), drafted(deleted=False)
    two.records = [drafted().records[0], rec(6, "s3", "cy", "shape.delete", T2, of="s3")]   # one record both have
    for order in ((("a1", one), ("b2", two)), (("b2", two), ("a1", one))):
        m = M.merge_documents(dict(order), merged_by="dave", date="2026-12-26", doc_id="m").doc
        assert m.records == L.join_records(one.records, two.records) and len(m.records) == 3
        for author in ("a1", "b2"):
            assert m.annotations[f"{author}/s1"].properties["records"] == one.annotations["s1"].properties["records"]
        back = L.LabelDocument.from_dict(json.loads(L.canonical_json(m.to_dict())))
        assert back.records == m.records and L.validate(m.to_dict()) == []


def test_a_merge_keeps_the_numbers_of_the_shapes_and_of_a_deleted_one():
    """"Cortex 2" (packages/annotate/src/numbers.ts): two files can both have one, and the id says which shape it is."""
    one, two = drafted(), drafted(deleted=False)
    for d in (one, two):
        d.annotations["s1"].properties["number"] = 2
    one.records[1].update(label={"source": "list", "list": "regions", "text": "Cortex", "class": 5}, number=3)
    m = M.merge_documents({"a1": one, "b2": two}, merged_by="dave", date="2026-12-26", doc_id="m").doc
    back = L.LabelDocument.from_dict(json.loads(L.canonical_json(m.to_dict())))
    assert [back.annotations[f"{a}/s1"].properties["number"] for a in ("a1", "b2")] == [2, 2]
    gone = [r for r in back.records if r["kind"] == "shape.delete"]
    assert [(r["number"], r["label"]["text"]) for r in gone] == [(3, "Cortex")] and L.validate(m.to_dict()) == []


def test_a_shape_that_one_input_deleted_and_another_kept_stays_with_the_deletion():
    """As approved: the merge keeps the shape with the deletion, and a person decides. The deleted copy is the same
    shape by the id, the author and the time it was drawn that its shape.delete names (`of`, `author`, `created`). Its edits
    stay in the list: they are of the copy that was deleted, not of the one that stays (review of #573)."""
    kept, cut = drafted(deleted=False), drafted(deleted=False)
    del cut.annotations["s1"]
    took = [rec(8, "s1", "cy", "shape.outline", T2, **{"from": MODEL}),
            rec(9, "s1", "cy", "shape.delete", T3, of="s1", author="ana", created=T0, **{"from": MODEL})]
    other = rec(10, "s9", "cy", "shape.delete", T3, of="s9", author="ana", created=T0)       # a shape nobody kept
    cut.records = [*took, other]
    for order in ((("a1", kept), ("b2", cut)), (("b2", cut), ("a1", kept))):
        m = M.merge_documents(dict(order), merged_by="dave", date="2026-12-26", doc_id="m").doc
        assert m.annotations["a1/s1"].properties["records"] == L.join_records(kept.annotations["s1"].properties["records"], took[1:])
        assert m.records == [took[0], other] and "b2/s1" not in m.annotations
    cut.records = [took[0], {**took[1], "created": T1}, other]                                 # drawn at another time: another shape
    m = M.merge_documents({"a1": kept, "b2": cut}, merged_by="dave", date="2026-12-26", doc_id="m").doc
    assert m.annotations["a1/s1"].properties["records"] == kept.annotations["s1"].properties["records"] and len(m.records) == 3
    cut.records = [took[0], {**took[1], "author": "bob"}, other]                               # another author: another shape
    m = M.merge_documents({"a1": kept, "b2": cut}, merged_by="dave", date="2026-12-26", doc_id="m").doc
    assert m.annotations["a1/s1"].properties["records"] == kept.annotations["s1"].properties["records"] and len(m.records) == 3


@pytest.mark.parametrize("anonymous", ["deleted", "kept"])
def test_a_deletion_saved_without_names_is_shown_on_the_shape_that_stays(anonymous):
    """A copy saved without names says "anonymous" for the author: it matches any author, as long as the id and the time it was
    drawn are the same."""
    kept, cut = drafted(deleted=False), drafted(deleted=False)
    del cut.annotations["s1"]
    took = [rec(9, "s1", "cy", "shape.delete", T3, of="s1", author="ana" if anonymous == "kept" else L.ANONYMOUS, created=T0)]
    cut.records = took
    if anonymous == "kept":
        kept.annotations["s1"].author = L.ANONYMOUS
    for order in ((("a1", kept), ("b2", cut)), (("b2", cut), ("a1", kept))):
        m = M.merge_documents(dict(order), merged_by="dave", date="2026-12-26", doc_id="m").doc
        assert m.annotations["a1/s1"].properties["records"] == L.join_records(kept.annotations["s1"].properties["records"], took)
        assert m.records == []


def test_a_resampled_document_keeps_its_records():
    d = drafted()
    fine = L.VolumeRef((3, 16, 16), (4.0, 1.0, 1.0), dandiset=VOL.dandiset, asset=VOL.asset, level=2)
    assert M.resample_document(d, fine).records == d.records


def test_what_a_training_or_a_benchmark_takes_does_not_change_with_the_history():
    """The page writes no weight and no truth: only what a person did. The same voxels, the same weights, the same truth,
    with and without the history, also after a merge."""
    with_h, without = drafted(), drafted(history=False, deleted=False)
    assert with_h.provenance == without.provenance
    for a, b in ((with_h, without),
                 tuple(M.merge_documents({"a1": x, "b2": copy.deepcopy(x)}, merged_by="dave", date="2026-12-26", doc_id="m").doc
                       for x in (with_h, without))):
        sets = sorted(a.label_sets)
        assert sets == sorted(b.label_sets)
        for s in sets:
            (ca, wa), (cb, wb) = L.training_targets(a, s), L.training_targets(b, s)
            assert np.array_equal(ca, cb) and np.array_equal(wa, wb)
            assert np.array_equal(L.evaluation_labels(a, s), L.evaluation_labels(b, s))
        assert L.PseudoLabelPolicy().prov_weights(a) == L.PseudoLabelPolicy().prov_weights(b)
    # the model's voxels stay the model's when a person renamed its shape (s4): not truth, and with the model's weight
    model = next(pid for pid, p in with_h.provenance.items() if p.source == "pseudo")
    assert with_h.annotations["s4"].properties["records"] and not L.evaluation_labels(with_h, "regions")[1, 4:8, 4:8].any()
    assert L.PseudoLabelPolicy().prov_weights(with_h)[model] == L.PseudoLabelPolicy().prov_weights(without)[model] < 1.0
    for r in [*with_h.records, *with_h.annotations["s1"].properties["records"]]:
        assert not {"weight", "status", "truth", "accepted", "benchmark"} & set(r)


# ---- the merge step of the browser test (tests/browser/shape_history_test.mjs): CI's browser jobs have no Python with allineate, so the
# merge is of the files that test saved once (the draft, and the file of the second person), and the browser test reads it
HISTORY = Path(__file__).parent / "fixtures" / "history"


def test_the_merge_of_the_files_of_the_browser_test_keeps_the_history_of_each_shape():
    draft, edited = (L.LabelDocument.from_dict(json.loads((HISTORY / f).read_text())) for f in ("draft.json", "edited.json"))
    m = M.merge_documents({"a1": edited, "b2": draft}, merged_by="merger", date="2026-12-26", doc_id="merged-history").doc
    text = L.canonical_json(m.to_dict())
    if os.environ.get("UPDATE_HISTORY_FIXTURES"):
        (HISTORY / "merged.json").write_text(text)
    assert text == (HISTORY / "merged.json").read_text()
    said = {sid: a.properties.get("records", []) for sid, a in edited.annotations.items()}
    assert any(said.values()) and edited.records and [r["kind"] for r in edited.records] == ["shape.delete"]
    for sid, records in said.items():
        a, b = m.annotations[f"a1/{sid}"], m.annotations[f"b2/{sid}"]
        assert a.properties["shape"] == b.properties["shape"] == sid                  # every copy has the id it had (#469)
        assert L.shape_key(edited.annotations[sid]) == L.shape_key(draft.annotations[sid]) is not None   # one shape, also the
        assert a.properties.get("records", []) == records                             # model's line: each copy keeps its own
        assert b.properties.get("records", []) == draft.annotations[sid].properties.get("records", [])   # history; no comments
    (gone,) = edited.records                     # the outline the second person deleted is still in the draft: the merge keeps it
    assert m.records == [] and m.annotations[f"b2/{gone['of']}"].properties["records"] == [gone]   # with the deletion
    assert L.validate(json.loads(text)) == []
    assert not any("edited_by" in a.properties for a in m.annotations.values())


def test_a_copy_kept_beside_the_one_deleted_in_a_merged_file_says_nothing_of_the_deletion():
    """The browser test reads this merge too (merged-again.json): Dana opened merged.json, moved the draft's copy (b2) of the
    shape that Ben moved, deleted it and kept Ben's (a1). The next merge, with the draft again, gives her records to the
    draft's own copy alone (review of #558), and of them only her deletion: she moved the copy she deleted (review of #573)."""
    m = L.LabelDocument.from_dict(json.loads((HISTORY / "merged.json").read_text()))
    draft = L.LabelDocument.from_dict(json.loads((HISTORY / "draft.json").read_text()))
    (sid,) = [a.properties["shape"] for a in m.annotations.values() if a.author and a.created and a.id.startswith("a1/")
              and [r["kind"] for r in a.properties.get("records", [])] == ["shape.outline"]]
    gone = m.annotations.pop(f"b2/{sid}")
    frm = {"from": {"source": "human", "annotator": "Ana", "tool": "allineate.trace"}}
    dana = [{"id": "dana-move-000001", "shape": gone.id, "by": "Dana", "at": "2026-12-27T09:00:00.000Z", "kind": "shape.outline", **frm},
            {"id": "dana-delete-0001", "shape": gone.id, "by": "Dana", "at": "2026-12-27T09:01:00.000Z", "kind": "shape.delete",
             "of": gone.id, "author": gone.author, "created": gone.created, **frm}]
    m.records = dana
    line = next(a for a in m.annotations.values() if a.id.startswith("b2/") and not a.author)   # the model's line, renamed
    line.properties["records"] = [{"id": "dana-name-000001", "shape": line.id, "by": "Dana", "at": "2026-12-27T09:02:00.000Z",
                                   "kind": "shape.name"}]                                   # by Dana in the merged file
    a1 = [i for i in M.inputs_of(m) if i.author == "a1"]                  # Ben's labels of the merged file, and the draft (#562)
    res = M.merge_documents([*a1, M.AuthorInput("b2", draft)], merged_by="merger", date="2026-12-27", doc_id="merged-again")
    again = res.doc
    text = L.canonical_json(again.to_dict())
    if os.environ.get("UPDATE_HISTORY_FIXTURES"):
        (HISTORY / "merged-again.json").write_text(text)
    assert text == (HISTORY / "merged-again.json").read_text()
    copies = {i: a.properties.get("records", []) for i, a in again.annotations.items() if a.properties["shape"] == sid}
    assert len(copies) == 2 and copies.pop(f"b2/{sid}") == dana[1:] and again.records == dana[:1]   # her move stays in the list
    (kept,) = copies.values()
    assert [(r["by"], r["kind"]) for r in kept] == [("Ben", "shape.outline")]
    # the draft came in place of its labels in the merged file: what the first merge put on its shapes stays (Ben's deletion)
    s5 = json.loads((HISTORY / "edited.json").read_text())["records"][0]["of"]          # the outline Ben deleted in his file
    assert again.annotations[f"b2/{s5}"].properties["records"] == m.annotations[f"b2/{s5}"].properties["records"] != []
    # ... but not Dana's renaming of the model's line there: the line here is the draft's, and the report names it
    assert again.annotations[line.id].properties.get("records", []) == []
    (ra,) = [r for r in res.report["authors"] if "not_taken" in r]
    assert ra["not_taken"]["edits"] == {"regions__b2": [{"shape": line.id, "by": "Dana", "what": "name", "record": "dana-name-000001"}]}
    assert "records" not in ra["not_taken"]
    assert L.validate(json.loads(text)) == []


def test_no_number_of_a_shape_is_given_twice():
    """The highest number of each label stays with the document, and a merge keeps the higher one (#600)."""
    def doc(name, numbers):
        d = L.LabelDocument(VOL, doc_id=name)
        d.add_label_set("regions", "regions")
        d = d.to_dict()
        return {**d, "numbers": numbers} if numbers is not None else d

    a, b = doc("a", {"0000000a": 5, "0000000b": 1}), doc("b", {"0000000a": 3, "0000000c": 2})
    assert L.LabelDocument.from_dict(a).to_dict() == a
    assert "numbers" not in L.LabelDocument.from_dict(doc("c", None)).to_dict()
    res = M.merge_documents([M.AuthorInput(n, L.LabelDocument.from_dict(d)) for n, d in (("a", a), ("b", b), ("c", doc("c", None)))],
                            merged_by="merger", date="2026-12-27", doc_id="merged")
    assert res.doc.to_dict()["numbers"] == {"0000000a": 5, "0000000b": 1, "0000000c": 2}
    for other in ({"0000000a": "5"}, {"Cortex": 5}, [5], {"0000000a": 0}, {"0000000a": True}):      # of another program: kept, not used
        d = L.LabelDocument.from_dict(doc("x", other))
        assert d.numbers == {} and d.to_dict()["extra"]["numbers"] == other
