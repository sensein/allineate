"""The annotation-merge conventions of label schema 1.3.0 (issue #25, review of #63) apply to every document this library
reads: one older than 1.4.0 is refused, not read with the meaning it was written with (docs/labels/SCHEMA.md,
"Compatibility"; #357). So a consensus record is truth only once a reviewer accepted it, ``__`` in a set name marks a merge
set, and a complete background box is a coverage region; and a document marked older cannot make candidates truth."""
import json
from pathlib import Path

import numpy as np
import pytest

from allineate import labels as L
from allineate import merge as M

DATE = "2026-12-22"
VOL = L.VolumeRef(shape=(3, 8, 8), voxel_size_um=(4.0, 2.0, 2.0), dandiset="000108",
                  asset="sub-X/ses-1/micr/sub-X_sample-1_stain-YO_SPIM.ome.zarr", level=3)
C = L.class_id
OLDER = ["1.0.0", "1.1.0", "1.2.0", "1.3.0"]
FIXTURE = Path(__file__).parent / "fixtures" / "merge" / "merged-names.json"


def Z(z):
    return (slice(z, z + 1), slice(0, 4), slice(0, 4))  # 16 voxels on plane z


def as_version(doc: L.LabelDocument, version: str) -> dict:
    j = json.loads(L.canonical_json(doc.to_dict()))
    j["schema_version"] = version
    return j


def written(doc: L.LabelDocument) -> L.LabelDocument:
    """Written by this library and read again."""
    j = json.loads(L.canonical_json(doc.to_dict()))
    assert j["schema_version"] == L.PLAIN_VERSION and L.validate(j) == []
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


def test_the_merge_rules_apply_to_this_version():
    assert L.LabelDocument(VOL).to_dict()["schema_version"] == L.PLAIN_VERSION
    assert json.loads(FIXTURE.read_text())["schema_version"] == L.PLAIN_VERSION


@pytest.mark.parametrize("version", OLDER)
def test_an_older_document_is_refused_with_the_reason(version):
    for d in (consensus_doc("regions__v2"), coverage_doc()):
        j = as_version(d, version)
        with pytest.raises(L.SchemaError, match=rf"earlier version of the label format \({version}\).*The file is unchanged"):
            L.LabelDocument.from_dict(j)


def test_a_consensus_record_is_truth_only_once_accepted():
    doc = written(consensus_doc())
    with pytest.raises(L.SchemaError, match="32 voxels from consensus records no reviewer accepted"):
        L.evaluation_labels(doc, "regions", strict=True)
    ev = L.evaluation_labels(doc, "regions")
    assert (ev[0, :4, :4] == C("white_matter")).all() and not ev[1:3].any()
    _, w = L.training_targets(doc, "regions")
    assert np.all(w[0, :4, :4] == 1.0) and not w[1:3].any()


def test_a_set_name_with_a_double_underscore_is_a_merge_set():
    doc = written(consensus_doc("regions__v2"))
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


def test_a_complete_background_box_is_a_coverage_region():
    doc = written(coverage_doc())
    assert M.is_coverage_annotation(doc.annotations["cov"], doc, "cells")
    assert not M.is_coverage_annotation(doc.annotations["obj"], doc, "cells")  # complete on another class is not
    cov = M.coverage_mask(doc, "cells")
    assert cov[0, :4, :4].all() and int(cov.sum()) == 16


def test_a_merged_document_marked_older_is_refused_so_its_candidates_never_count_as_truth():
    """The schema version is the file's own claim, like its provenance (SCHEMA.md, "Limits on files from others"). Read as
    a 1.2 document, a merged document marked 1.2.0 made every consensus record truth, its candidates too; now it is not
    read at all."""
    j = json.loads(FIXTURE.read_text())
    doc = L.LabelDocument.from_dict(j)
    with pytest.raises(L.SchemaError, match="never evaluation truth"):
        L.evaluation_labels(doc, "regions__candidate", strict=True)
    with pytest.raises(L.SchemaError, match=r"earlier version of the label format \(1\.2\.0\)"):
        L.LabelDocument.from_dict({**j, "schema_version": "1.2.0"})
