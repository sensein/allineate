"""allineate.merge: regressions found in review (coverage conventions, weak-only authors, gold check per view, strokes at
the grid edge, float tolerance at thresholds, resampling at voxel boundaries, points without a radius, reproducible
document ids). Each test failed before its fix."""
import numpy as np
import pytest

from allineate import labels as L
from allineate import merge as M

DATE = "2026-12-17"
VOL = L.VolumeRef(shape=(4, 20, 40), voxel_size_um=(1.0, 1.0, 1.0), dandiset="000108", asset="sub-X/x.ome.zarr")


def point(author, oid, x, y=5.5, z=1.5):
    return M.MergeObject(author, oid, "point", L.class_id("nucleus_soma"), point_um=np.array([z, y, x], float))


def coverage_doc(author, *, polygon_z=None, box=None, points=(), prov_source="human"):
    d = L.LabelDocument(VOL, doc_id=f"d-{author}")
    pid = (d.add_provenance("human", annotator=author, date=DATE) if prov_source == "human"
           else d.add_provenance("pseudo", tool="cellpose", date=DATE))
    props = {"complete": True, "task": "cells"}
    if polygon_z is not None:
        d.add_annotation("polygon", "background", pid, {"plane": {"axis": "z", "position_um": polygon_z},
                                                        "vertices_um": [[0, 0], [0, 40], [20, 40], [20, 0]]},
                         properties=props)
    if box is not None:
        d.add_annotation("box", "background", pid, {"min_um": box[0], "max_um": box[1]}, properties=props)
    for k, x in enumerate(points):
        d.add_annotation("point", "nucleus_soma", pid, {"position_um": [1.5, 10.0, x]}, ann_id=f"p{k}")
    return d


def test_a_point_on_a_coverage_polygons_plane_is_covered():
    """labels.annotation_mask puts a polygon on round((z - origin) / size); a point maps to floor(...). On z = 1.5 the
    two disagree (slab 2 against voxel 1), so the micrometer test of the region decides."""
    d = coverage_doc("A", polygon_z=1.5)
    cov = M.author_coverage(d, "cells")
    p = point("B", "b", 10.0, y=10.0, z=1.5)
    assert M.object_coverage(p, cov.mask, VOL) == 0.0  # the voxel mask alone misses it
    assert M.object_coverage(p, cov, VOL) == 1.0
    assert M.object_coverage(point("B", "far", 10.0, y=10.0, z=3.5), cov, VOL) == 0.0


def test_a_point_in_a_coverage_box_thinner_than_a_voxel_is_covered():
    d = coverage_doc("A", box=([1.2, 0, 0], [1.4, 20, 40]))
    cov = M.author_coverage(d, "cells")
    assert not cov.mask.any()  # no voxel center inside
    assert M.object_coverage(point("B", "b", 10.0, z=1.3), cov, VOL) == 1.0


def test_a_miss_on_a_coverage_polygon_plane_goes_to_review():
    docs = {"A": coverage_doc("A", polygon_z=1.5), "B": coverage_doc("B", box=([0, 0, 0], [4, 20, 40]), points=[10.0])}
    res = M.merge_documents(docs, merged_by="dave", date=DATE)
    (c,) = res.clusters["cells"]
    assert c.status == M.REVIEW_QUORUM and c.covering == ["A", "B"]  # A looked there and drew nothing


def test_authors_with_only_weak_material_do_not_take_part_in_matching():
    """C's only material is a pseudo coverage box: matching stays the optimal two-author one."""
    docs = {"A": coverage_doc("A", box=([0, 0, 0], [4, 20, 40]), points=[10.0, 16.0]),
            "B": coverage_doc("B", box=([0, 0, 0], [4, 20, 40]), points=[12.0, 7.0]),
            "C": coverage_doc("C", box=([0, 0, 0], [4, 20, 40]), prov_source="pseudo")}
    res = M.merge_documents(docs, merged_by="dave", date=DATE, params=M.MergeParams(point_radius_um=4.5))
    assert res.report["tasks"]["cells"]["authors"] == ["A", "B"]
    assert res.report["tasks"]["cells"]["stats"]["point"]["method"] == "hungarian"
    assert [c.status for c in res.clusters["cells"]] == [M.CANDIDATE_STATUS] * 2
    assert not M.author_coverage(docs["C"], "cells").any()  # a pseudo coverage box is not coverage


def test_gold_acceptance_refuses_an_author_of_any_task_of_the_view():
    def stroke(author, task, cls):
        return M.Stroke(author, 1, task, cls, (0, 0, 0), np.ones((1, 4, 4), bool))

    layers = M.replay_strokes([stroke("r", "layers", "layer_2"), stroke("a", "regions", "cortex"),
                               stroke("b", "regions", "cortex")], VOL, date=DATE)
    res = M.merge_documents(layers, merged_by="dave", date=DATE)
    with pytest.raises(M.MergeError, match="author layer"):
        M.accept(res, "regions", reviewer="r", gold=True)
    assert M.accept(res, "regions", reviewer="r", date=DATE)["self_review"] is True


def test_strokes_at_the_grid_edge_are_clipped():
    vol = L.VolumeRef(shape=(1, 8, 8), voxel_size_um=(1.0, 1.0, 1.0))
    m = np.ones((1, 4, 4), bool)
    docs = M.replay_strokes([M.Stroke("a", 1, "regions", "cortex", (0, 6, 6), m),
                             M.Stroke("a", 2, "regions", "white_matter", (0, -2, 0), m),
                             M.Stroke("a", 3, "regions", "cortex", (0, 9, 9), m)], vol, date=DATE)
    lab = docs["a"].label_sets["regions"].labels.get()
    assert (lab[0, 6:8, 6:8] == L.class_id("cortex")).all()
    assert (lab[0, 0:2, 0:4] == L.class_id("white_matter")).all()
    assert int((lab > 0).sum()) == 4 + 8


def test_box_iou_exactly_at_the_threshold_despite_rounding():
    a = M.MergeObject("A", "a", "box", 2, box_um=np.array([[0, 0, 0], [0.3, 0.3, 0.3]]))
    b = M.MergeObject("B", "b", "box", 2, box_um=np.array([[0, 0, 0], [0.3, 0.3, 0.6]]))
    s, _, ok = M.similarity(a, b, M.MergeParams(), VOL)
    assert s == pytest.approx(0.5) and ok


def test_two_to_one_downsampling_picks_the_same_side_of_every_boundary():
    fine = L.VolumeRef((1, 1, 400), (1.0, 1.0, 0.3), (0.1, 0.1, 0.1))
    coarse = L.VolumeRef((1, 1, 200), (1.0, 1.0, 0.6), (0.1, 0.1, 0.1))
    arr = L.SparseLabelArray(fine.shape, (1, 1, 400), "uint16")
    arr.set(None, (np.arange(400) % 2 + 1).astype(np.uint16).reshape(1, 1, 400))  # 1 on even voxels, 2 on odd
    out = M.resample_array(arr, fine, coarse).get()
    assert (out == 2).all()  # every coarse center sits on a fine boundary: always the upper voxel


def test_points_of_a_class_without_a_radius_do_not_abort_the_merge():
    docs = {}
    for author in ("A", "B"):
        d = L.LabelDocument(VOL, doc_id=author)
        pid = d.add_provenance("human", annotator=author, date=DATE)
        d.add_label_set("regions", "regions", (4, 20, 40))
        d.paint("regions", (slice(0, 1), slice(0, 4), slice(0, 4)), "cortex", pid)
        d.add_annotation("point", "vessel_segment", pid, {"position_um": [1.5, 10.0, 10.0]})
        docs[author] = d
    res = M.merge_documents(docs, merged_by="dave", date=DATE)
    assert "point_radius_um" in res.report["tasks"]["vessels"]["stats"]["point"]["skipped"]
    assert res.clusters["vessels"] == []
    assert res.doc.label_sets["regions__candidate"].labels.get()[0, 0, 0] == L.class_id("cortex")


def test_default_document_id_is_reproducible():
    def layers():
        return M.replay_strokes([M.Stroke(a, 1, "regions", "cortex", (0, 0, 0), np.ones((1, 2, 2), bool))
                                 for a in ("a", "b")], VOL, date=DATE)

    one = M.merge_documents(layers(), merged_by="dave", date=DATE)
    two = M.merge_documents(layers(), merged_by="dave", date=DATE)
    assert one.doc.doc_id.startswith("merge-") and one.doc.doc_id == two.doc.doc_id
    assert one.doc.content_hash() == two.doc.content_hash()
    other = M.merge_documents(layers(), merged_by="erin", date=DATE)
    assert other.doc.doc_id != one.doc.doc_id
