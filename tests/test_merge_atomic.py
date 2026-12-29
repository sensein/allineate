"""allineate.merge.accept is atomic (issue #127): a refused acceptance leaves the merged document as it was (same content
hash, no accepted set, no new provenance records or annotations), and a corrected retry succeeds. Both paths: semantic
tasks and object tasks. Each refusal here left a partly accepted set behind before the fix."""
import pytest

from allineate import labels as L
from allineate import merge as M

DATE = "2026-12-19"
VOL = L.VolumeRef(shape=(1, 1, 2), voxel_size_um=(1.0, 1.0, 1.0), dandiset="000108", asset="sub-X/x.ome.zarr")
C = L.class_id


def two_region_layers():
    """The review's case: A painted [cortex, cortex] and B [cortex, white_matter], so voxel 1 is a tie."""
    docs = {}
    for author, classes in (("A", ("cortex", "cortex")), ("B", ("cortex", "white_matter"))):
        d = L.LabelDocument(VOL, doc_id=f"layer-{author}")
        pid = d.add_provenance("human", annotator=author, date=DATE)
        d.add_label_set("regions", "regions", (1, 1, 2))
        for x, c in enumerate(classes):
            d.paint("regions", (slice(0, 1), slice(0, 1), slice(x, x + 1)), c, pid)
        docs[author] = d
    return M.merge_documents(docs, merged_by="m", date=DATE)


def snapshot(doc):
    return doc.content_hash(), sorted(doc.label_sets), sorted(doc.provenance), sorted(doc.annotations)


def assert_unchanged(doc, before, task):
    assert snapshot(doc) == before
    assert task not in doc.label_sets
    with pytest.raises(KeyError):
        L.evaluation_labels(doc, task, strict=True)  # nothing to evaluate: no partly accepted set


TIE = (slice(0, 1), slice(0, 1), slice(1, 2))


def test_semantic_refusal_for_an_undecided_conflict_changes_nothing_and_a_retry_succeeds():
    res = two_region_layers()
    doc, before = res.doc, snapshot(res.doc)
    with pytest.raises(M.MergeError, match="1 conflict voxels of regions are undecided"):
        M.accept(res, "regions", reviewer="r", gold=True, require_decided=True, date=DATE)
    assert_unchanged(doc, before, "regions")
    s = M.accept(res, "regions", reviewer="r", gold=True, require_decided=True, date=DATE,
                 decisions=[M.Decision("author", region=TIE, author="B")])
    assert s["undecided_conflict_voxels"] == 0
    assert L.evaluation_labels(doc, "regions", strict=True).tolist() == [[[C("cortex"), C("white_matter")]]]
    assert L.validate(doc.to_dict()) == [] and L.validate_deep(doc) == []


def test_semantic_refusal_of_a_later_decision_changes_nothing():
    res = two_region_layers()
    doc, before = res.doc, snapshot(res.doc)
    with pytest.raises(M.MergeError, match="not allowed in task regions"):  # the first decision was applied already
        M.accept(res, "regions", reviewer="r", date=DATE, decisions=[
            M.Decision("redraw", region=TIE, labels="cortex"), M.Decision("redraw", region=TIE, labels="layer_2")])
    assert_unchanged(doc, before, "regions")
    M.accept(res, "regions", reviewer="r", date=DATE, decisions=[M.Decision("redraw", region=TIE, labels="cortex")])
    assert L.evaluation_labels(doc, "regions", strict=True).tolist() == [[[C("cortex"), C("cortex")]]]


def test_validation_runs_before_anything_is_published(monkeypatch):
    res = two_region_layers()
    doc, before = res.doc, snapshot(res.doc)
    monkeypatch.setattr(M, "validate_deep", lambda d: ["deep check failed"])
    with pytest.raises(L.SchemaError, match="deep check failed"):
        M.accept(res, "regions", reviewer="r", date=DATE, decisions=[M.Decision("author", region=TIE, author="A")])
    assert_unchanged(doc, before, "regions")
    monkeypatch.undo()
    M.accept(res, "regions", reviewer="r", date=DATE, decisions=[M.Decision("author", region=TIE, author="A")])
    assert "regions" in doc.label_sets


OBJ_VOL = L.VolumeRef(shape=(4, 16, 24), voxel_size_um=(4.0, 2.0, 2.0), dandiset="000108", asset="sub-X/x.ome.zarr")


def point_layers():
    """alice and bob agree on one nucleus (a candidate); alice and carol each have one alone (review items)."""
    docs = {}
    for author, xs in (("alice", [10.0, 30.0]), ("bob", [10.5]), ("carol", [40.0])):
        d = L.LabelDocument(OBJ_VOL, doc_id=author)
        pid = d.add_provenance("human", annotator=author, date=DATE)
        d.add_annotation("box", "background", pid, {"min_um": [0, 0, 0], "max_um": [16, 32, 48]},
                         properties={"complete": True, "task": "cells"})
        for k, x in enumerate(xs):
            d.add_annotation("point", "nucleus_soma", pid, {"position_um": [6.0, 10.0, x]}, ann_id=f"p{k}")
        docs[author] = d
    res = M.merge_documents(docs, merged_by="dave", date=DATE)
    st = {tuple(m.id for m in c.members): c for c in res.clusters["cells"]}
    return res, st[("alice/p1",)], st[("carol/p0",)]


@pytest.mark.parametrize("bad", ["undecided", "no geometry", "no member"])
def test_object_refusal_changes_nothing_and_a_retry_succeeds(bad):
    res, lone_a, lone_c = point_layers()
    doc, before = res.doc, snapshot(res.doc)
    kw, match = {
        "undecided": ({"require_decided": True}, "2 clusters of cells are undecided"),
        # the agreed cluster is accepted first (an annotation and a record are added), then the decision fails
        "no geometry": ({"decisions": [M.Decision("candidate", cluster=lone_a.id)]}, "no consensus geometry"),
        "no member": ({"decisions": [M.Decision("author", cluster=lone_c.id, author="alice")]}, "no member by"),
    }[bad]
    with pytest.raises(M.MergeError, match=match):
        M.accept(res, "cells", reviewer="erin", date=DATE, **kw)
    assert_unchanged(doc, before, "cells")
    s = M.accept(res, "cells", reviewer="erin", date=DATE, require_decided=True, decisions=[
        M.Decision("author", cluster=lone_a.id, author="alice"), M.Decision("reject", cluster=lone_c.id)])
    assert s["objects_by_method"] == {"rule": 1, "chose": 1, "rejected": 1}
    assert sorted(a for a in doc.annotations if a.startswith("accepted/")) == sorted(
        f"accepted/cells/{c.id}" for c in res.clusters["cells"] if c.id != lone_c.id)
    assert L.validate(doc.to_dict()) == [] and L.validate_deep(doc) == []


def test_a_refused_acceptance_of_one_task_keeps_an_earlier_acceptance_of_another():
    res = two_region_layers()
    M.accept(res, "regions", reviewer="r", date=DATE, decisions=[M.Decision("author", region=TIE, author="A")])
    before = snapshot(res.doc)
    assert "tissue" in res.candidate_prov  # derived from regions (3.3)
    with pytest.raises(M.MergeError, match="not allowed in task tissue"):
        M.accept(res, "tissue", reviewer="r", date=DATE, decisions=[M.Decision("redraw", region=TIE, labels="cortex")])
    assert snapshot(res.doc) == before and "tissue" not in res.doc.label_sets
    assert L.evaluation_labels(res.doc, "regions", strict=True).tolist() == [[[C("cortex"), C("cortex")]]]
