"""Label schema 1.3.0: the annotation-merge conventions apply to documents marked 1.3.0 or later (issue #25, review of
#63). A 1.0, 1.1 or 1.2 document keeps the meaning it was written with, also once it is written back as 1.3.0
(docs/labels/SCHEMA.md, "Compatibility"): every consensus record in it is truth (evaluation, strict evaluation,
training), ``__`` in a set name means nothing, and ``properties.complete`` is free-form.

Before this change the conventions were labeled 1.1.0, which main had given to vector shapes (#145), and every document
fell under them: the tests on older documents below fail there."""
import json
from pathlib import Path

import numpy as np
import pytest

from hwseg import labels as L
from hwseg import merge as M

DATE = "2026-12-22"
VOL = L.VolumeRef(shape=(3, 8, 8), voxel_size_um=(4.0, 2.0, 2.0), dandiset="000108",
                  asset="sub-X/ses-1/micr/sub-X_sample-1_stain-YO_SPIM.ome.zarr", level=3)
C = L.class_id
OLDER = ["1.0.0", "1.1.0", "1.2.0"]
FIXTURE = Path(__file__).parent / "fixtures" / "merge" / "merged-names.json"


def Z(z):
    return (slice(z, z + 1), slice(0, 4), slice(0, 4))  # 16 voxels on plane z


def as_version(doc: L.LabelDocument, version: str) -> dict:
    j = json.loads(L.canonical_json(doc.to_dict()))
    j["schema_version"] = version
    return j


def rewritten(doc: L.LabelDocument) -> L.LabelDocument:
    """Written by this library (as 1.3.0) and read again."""
    j = json.loads(L.canonical_json(doc.to_dict()))
    assert j["schema_version"] == L.SCHEMA_VERSION and L.validate(j) == []
    return L.LabelDocument.from_dict(j)


def consensus_doc(set_name="regions") -> L.LabelDocument:
    """Human white matter on plane 0; cortex from a consensus record without params.status on plane 1, and from one whose
    status is "candidate" on plane 2; a consensus record already "accepted" and a pseudo record, both without voxels."""
    d = L.LabelDocument(VOL, doc_id="consensus")
    h = d.add_provenance("human", annotator="a1", date=DATE)
    c0 = d.add_provenance("consensus", annotator="adj", date=DATE, derived_from=[h])
    c1 = d.add_provenance("consensus", annotator="adj", date=DATE, derived_from=[h],
                          params={"status": "candidate", "rule": "vote"})
    d.add_provenance("consensus", annotator="rev", date=DATE, params={"status": "accepted", "self_review": False})
    d.add_provenance("pseudo", tool="cellpose", date=DATE, params={"status": "candidate"})
    d.add_label_set(set_name, "regions", (3, 8, 8))
    d.paint(set_name, Z(0), "white_matter", h)
    d.paint(set_name, Z(1), "cortex", c0)
    d.paint(set_name, Z(2), "cortex", c1)
    return d


def assert_consensus_is_truth(doc, set_name="regions"):
    ev = L.evaluation_labels(doc, set_name, strict=True)
    assert (ev[0, :4, :4] == C("white_matter")).all() and (ev[1:3, :4, :4] == C("cortex")).all()
    assert np.array_equal(L.evaluation_labels(doc, set_name), ev)
    _, w = L.training_targets(doc, set_name)
    assert np.all(w[0:3, :4, :4] == 1.0)


def test_the_library_writes_1_3_0_and_keys_the_merge_rules_to_it():
    assert L.SCHEMA_VERSION == "1.3.0" and L.MERGE_RULES == (1, 3, 0)
    assert L.LabelDocument(VOL).to_dict()["schema_version"] == "1.3.0"
    assert json.loads(FIXTURE.read_text())["schema_version"] == "1.3.0"


@pytest.mark.parametrize("version", OLDER)
def test_consensus_in_an_older_document_is_truth_as_it_was(version):
    src = consensus_doc()
    doc = L.LabelDocument.from_dict(as_version(src, version))
    assert_consensus_is_truth(doc)
    # each consensus record gets the status that keeps it truth in 1.3.0; legacy_1_2 holds the status it had
    params = {p.id: p.params for p in doc.provenance.values()}
    assert params[2] == {"status": "accepted", "legacy_1_2": {}}
    assert params[3] == {"status": "accepted", "rule": "vote", "legacy_1_2": {"status": "candidate"}}
    # an accepted consensus record, and the records of other sources, are read as they were
    assert params[4] == src.provenance[4].params and params[5] == src.provenance[5].params
    assert params[1] == {}
    # written back as 1.3.0, the document still means the same, and says what was moved
    back = rewritten(doc)
    assert_consensus_is_truth(back)
    assert {p.id: p.params for p in back.provenance.values()} == params


def test_the_same_document_marked_1_3_0_follows_the_merge_rules():
    doc = L.LabelDocument.from_dict(as_version(consensus_doc(), "1.3.0"))
    with pytest.raises(L.SchemaError, match="32 voxels from consensus records no reviewer accepted"):
        L.evaluation_labels(doc, "regions", strict=True)
    ev = L.evaluation_labels(doc, "regions")
    assert (ev[0, :4, :4] == C("white_matter")).all() and not ev[1:3].any()
    _, w = L.training_targets(doc, "regions")
    assert np.all(w[0, :4, :4] == 1.0) and not w[1:3].any()
    assert all(L.LEGACY_1_2 not in p.params for p in doc.provenance.values())  # nothing to move in a 1.3.0 document


@pytest.mark.parametrize("version", OLDER)
def test_a_set_name_with_a_double_underscore_in_an_older_document_is_a_plain_set(version):
    doc = L.LabelDocument.from_dict(as_version(consensus_doc("regions__v2"), version))
    assert doc.extra == {"legacy_1_2": {"set_names": ["regions__v2"]}}
    assert not L.is_merge_set_name(doc, "regions__v2")
    assert_consensus_is_truth(doc, "regions__v2")
    back = rewritten(doc)
    assert back.extra == doc.extra and not L.is_merge_set_name(back, "regions__v2")
    assert_consensus_is_truth(back, "regions__v2")
    # a set added since is named under 1.3.0's rules
    back.add_label_set("regions__alice", "regions")
    assert L.is_merge_set_name(back, "regions__alice")
    with pytest.raises(L.SchemaError, match="never evaluation truth"):
        L.evaluation_labels(back, "regions__alice", strict=True)


def test_a_set_name_with_a_double_underscore_in_a_1_3_0_document_is_a_merge_set():
    doc = L.LabelDocument.from_dict(as_version(consensus_doc("regions__v2"), "1.3.0"))
    assert doc.extra == {} and L.is_merge_set_name(doc, "regions__v2") and not L.is_merge_set_name(doc, "regions")
    with pytest.raises(L.SchemaError, match="never evaluation truth"):
        L.evaluation_labels(doc, "regions__v2", strict=True)


def coverage_doc() -> L.LabelDocument:
    d = L.LabelDocument(VOL, doc_id="coverage")
    h = d.add_provenance("human", annotator="a1", date=DATE)
    box = {"min_um": [0.0, 0.0, 0.0], "max_um": [4.0, 8.0, 8.0]}  # plane 0, rows and columns 0-3
    d.add_annotation("box", "background", h, box, ann_id="cov", properties={"complete": True, "task": "cells"})
    d.add_annotation("box", "nucleus_soma", h, box, ann_id="obj", properties={"complete": True, "task": "cells"})
    return d


@pytest.mark.parametrize("version", OLDER)
def test_a_complete_background_box_in_an_older_document_is_not_a_coverage_region(version):
    doc = L.LabelDocument.from_dict(as_version(coverage_doc(), version))
    for d in (doc, rewritten(doc)):
        cov = d.annotations["cov"]
        assert cov.properties == {"task": "cells"} and cov.extra == {"legacy_1_2": {"properties": {"complete": True}}}
        assert not M.is_coverage_annotation(cov, d, "cells") and not M.coverage_mask(d, "cells").any()
        obj = d.annotations["obj"]  # complete on anything but a background box or polygon never made coverage
        assert obj.properties == {"complete": True, "task": "cells"} and obj.extra == {}


def test_a_complete_background_box_in_a_1_3_0_document_is_a_coverage_region():
    doc = L.LabelDocument.from_dict(as_version(coverage_doc(), "1.3.0"))
    assert M.is_coverage_annotation(doc.annotations["cov"], doc, "cells")
    cov = M.coverage_mask(doc, "cells")
    assert cov[0, :4, :4].all() and int(cov.sum()) == 16


def test_merging_older_author_documents_gives_a_1_3_0_document_under_the_rules():
    layers = M.replay_strokes([M.Stroke(a, 1, "regions", "cortex", (0, 0, 0), np.ones((1, 4, 4), bool))
                               for a in ("a1", "b2")], VOL, date=DATE)
    old = {a: L.LabelDocument.from_dict(as_version(d, "1.2.0")) for a, d in layers.items()}
    res = M.merge_documents(old, merged_by="m", date=DATE, doc_id="merged-from-1-2")
    j = json.loads(L.canonical_json(res.doc.to_dict()))
    assert j["schema_version"] == "1.3.0" and L.validate(j) == []
    doc = L.LabelDocument.from_dict(j)
    for name in ("regions__a1", "regions__candidate"):
        with pytest.raises(L.SchemaError, match="never evaluation truth"):
            L.evaluation_labels(doc, name, strict=True)
    assert not L.evaluation_labels(doc, "regions__candidate").any()


def test_a_merged_document_marked_older_is_read_as_written_and_the_gold_gate_still_refuses_it():
    """The schema version is the file's own claim, like its provenance (SCHEMA.md, "Limits on files from others"): a
    merged document marked 1.2.0 is read as a 1.2 document, where every consensus record is truth. Its candidates then
    count as truth for local review and training, but the gold gate checks a manifest entry and a signed acceptance."""
    j = json.loads(FIXTURE.read_text())
    doc = L.LabelDocument.from_dict(j)
    with pytest.raises(L.SchemaError, match="never evaluation truth"):
        L.evaluation_labels(doc, "regions__candidate", strict=True)
    old = L.LabelDocument.from_dict({**j, "schema_version": "1.2.0"})
    assert (L.evaluation_labels(old, "regions__candidate", strict=True) > 0).any()
    assert old.extra["legacy_1_2"]["set_names"] == sorted(n for n in old.label_sets if "__" in n)
    problems = M.gold_problems(old, "regions", manifest={"entries": [], "reviewers": []})
    assert any("manifest has 0 entries" in p for p in problems) and any("unsigned acceptance" in p for p in problems)
