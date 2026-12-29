"""allineate.merge: coverage (design 4.1), object similarity, matching and clusters (4.2); design section 10, "Matching"."""
import itertools
import json
from pathlib import Path

import numpy as np
import pytest

from allineate import labels as L
from allineate import merge as M

NUC = L.class_id("nucleus_soma")
VES = L.class_id("vessel_segment")
LINE = L.VolumeRef(shape=(1, 1, 64), voxel_size_um=(1.0, 1.0, 1.0))  # masks on a line of voxels
VOL = L.VolumeRef(shape=(4, 20, 40), voxel_size_um=(1.0, 1.0, 1.0), dandiset="000108", asset="sub-X/x.ome.zarr")
DATE = "2026-12-17"


def mask(author, oid, lo, hi, cls=NUC):
    return M.MergeObject(author, oid, "mask", cls, voxels=np.arange(lo, hi, dtype=np.int64))


def point(author, oid, x, y=5.5, z=1.5, cls=NUC):
    return M.MergeObject(author, oid, "point", cls, point_um=np.array([z, y, x], float))


def boxobj(author, oid, x0, x1, cls=NUC):
    return M.MergeObject(author, oid, "box", cls, box_um=np.array([[0, 0, x0], [10, 10, x1]], float))


def statuses(clusters):
    return sorted((tuple(m.id for m in c.members), c.status) for c in clusters)


def pair_matrix(objs_a, objs_b, params, vol=LINE):
    score = np.zeros((len(objs_a), len(objs_b)))
    adm = np.zeros_like(score, bool)
    for i, a in enumerate(objs_a):
        for j, b in enumerate(objs_b):
            score[i, j], _, adm[i, j] = M.similarity(a, b, params, vol)
    return score, adm


# ------------------------------------------------------------------ similarity measures


def test_similarity_measures():
    assert M.mask_iou(np.arange(0, 10), np.arange(5, 15)) == pytest.approx(5 / 15)
    assert M.mask_iou(np.arange(0, 4), np.arange(4, 8)) == 0.0
    assert M.box_iou([[0, 0, 0], [2, 2, 2]], [[1, 0, 0], [3, 2, 2]]) == pytest.approx(1 / 3)
    assert M.box_iou([[0, 0, 0], [1, 1, 1]], [[2, 2, 2], [3, 3, 3]]) == 0.0
    a = np.array([[0, 0, 0], [0, 0, 10.0]])
    assert M.polyline_coverage(a, a, 1.0) == 1.0
    assert M.polyline_coverage(a, a + [0, 0.8, 0], 1.0) == 1.0  # parallel, within the distance
    assert M.polyline_coverage(a, a + [0, 3.0, 0], 1.0) == 0.0
    half = np.array([[0, 0, 0], [0, 0, 5.0]])
    assert M.polyline_coverage(a, half, 0.5) == pytest.approx(0.75, abs=0.03)  # half of one line, all of the other


def test_default_point_radius_is_half_the_nucleus_diameter():
    p = M.MergeParams()
    assert M.point_radius(NUC, p) == 5.0
    assert M.point_radius(NUC, M.MergeParams(point_radius_um=2.0)) == 2.0
    with pytest.raises(M.MergeError, match="point_radius_um"):
        M.point_radius(VES, p)  # no typical diameter recorded: the radius must be given


# ------------------------------------------------------------------ two authors: optimal (Hungarian) vs greedy


def test_points_where_greedy_and_optimal_differ():
    """b1 is closest to a1, so greedy takes (a1, b1) and strands a2 and b2. The optimum matches both pairs."""
    p = M.MergeParams(point_radius_um=3.0)
    a = [point("A", "a1", 10.0), point("A", "a2", 13.5)]
    b = [point("B", "b1", 11.0), point("B", "b2", 7.5)]
    score, adm = pair_matrix(a, b, p)
    assert M.match_greedy(score, adm) == [(0, 0)]
    assert M.match_two(score, adm) == [(0, 1), (1, 0)]
    clusters, stats = M.cluster_objects(a + b, ["A", "B"], volume=VOL, params=p)
    assert stats["method"] == "hungarian"
    assert statuses(clusters) == [(("a1", "b2"), M.CANDIDATE_STATUS), (("a2", "b1"), M.CANDIDATE_STATUS)]


def test_masks_where_greedy_and_optimal_differ():
    """Disjoint masks per author. At IoU >= 0.5 such masks match at most one partner each, so greedy and optimal can
    only differ below 0.5 (the threshold is a parameter): IoU(a1, b1) = 0.5 is the best pair, the others are 1/3."""
    p = M.MergeParams(iou_threshold=0.3)
    a = [mask("A", "a1", 0, 30), mask("A", "a2", 30, 40)]
    b = [mask("B", "b1", 10, 40), mask("B", "b2", 0, 10)]
    score, adm = pair_matrix(a, b, p)
    assert score[0, 0] == pytest.approx(0.5) and score[0, 1] == pytest.approx(1 / 3)
    assert M.match_greedy(score, adm) == [(0, 0)]
    assert M.match_two(score, adm) == [(0, 1), (1, 0)]
    clusters, _ = M.cluster_objects(a + b, ["A", "B"], volume=LINE, params=p)
    assert statuses(clusters) == [(("a1", "b2"), M.CANDIDATE_STATUS), (("a2", "b1"), M.CANDIDATE_STATUS)]
    # at the default IoU 0.5 only (a1, b1) is admissible: one candidate, two possible misses for review
    clusters, _ = M.cluster_objects(a + b, ["A", "B"], volume=LINE)
    assert statuses(clusters) == [(("a1", "b1"), M.CANDIDATE_STATUS), (("a2",), M.REVIEW_QUORUM),
                                  (("b2",), M.REVIEW_QUORUM)]


def test_overlapping_boxes_where_greedy_and_optimal_differ():
    """One author's boxes may overlap. IoU: a1-b1 1.0, a1-b2 0.67, a2-b1 0.5, a2-b2 0.33 (default threshold 0.5)."""
    p = M.MergeParams()
    a = [boxobj("A", "a1", 0, 20), boxobj("A", "a2", 0, 10)]
    b = [boxobj("B", "b1", 0, 20), boxobj("B", "b2", 0, 30)]
    score, adm = pair_matrix(a, b, p)
    assert M.match_greedy(score, adm) == [(0, 0)]
    assert M.match_two(score, adm) == [(0, 1), (1, 0)]


def brute_force(score, adm):
    """Best (number of pairs, total score) over every one-to-one matching of admissible pairs."""
    n, m = score.shape
    best = (0, 0.0)
    for k in range(min(n, m) + 1):
        for rows in itertools.combinations(range(n), k):
            for cols in itertools.permutations(range(m), k):
                if all(adm[r, c] for r, c in zip(rows, cols)):
                    best = max(best, (k, float(sum(score[r, c] for r, c in zip(rows, cols)))))
    return best


@pytest.mark.parametrize("seed", range(40))
def test_match_two_is_optimal_against_brute_force(seed):
    rng = np.random.default_rng(seed)
    n, m = int(rng.integers(1, 6)), int(rng.integers(1, 6))
    score = np.round(rng.random((n, m)), 2)  # rounding makes ties common
    adm = rng.random((n, m)) < 0.5
    pairs = M.match_two(score, adm)
    assert len({r for r, _ in pairs}) == len(pairs) == len({c for _, c in pairs})
    assert all(adm[r, c] for r, c in pairs)
    k, total = brute_force(score, adm)
    assert len(pairs) == k
    assert sum(score[r, c] for r, c in pairs) == pytest.approx(total)
    assert len(M.match_greedy(score, adm)) <= k


def test_match_two_handles_empty_inputs():
    assert M.match_two(np.zeros((0, 3)), np.zeros((0, 3), bool)) == []
    assert M.match_two(np.ones((2, 2)), np.zeros((2, 2), bool)) == []


# ------------------------------------------------------------------ points at the distance threshold


@pytest.mark.parametrize(("dx", "matched"), [(5.0, True), (4.999, True), (5.001, False), (0.0, True)])
def test_points_at_the_distance_threshold(dx, matched):
    objs = [point("A", "a", 10.0), point("B", "b", 10.0 + dx)]
    clusters, _ = M.cluster_objects(objs, ["A", "B"], volume=VOL)
    if matched:
        assert statuses(clusters) == [(("a", "b"), M.CANDIDATE_STATUS)]
        assert clusters[0].geometry["position_um"] == pytest.approx([1.5, 5.5, 10.0 + dx / 2])
    else:
        assert statuses(clusters) == [(("a",), M.REVIEW_QUORUM), (("b",), M.REVIEW_QUORUM)]


def test_points_at_the_threshold_along_a_diagonal():
    objs = [point("A", "a", 10.0, y=5.0), point("B", "b", 13.0, y=9.0)]  # 3-4-5 triangle
    clusters, _ = M.cluster_objects(objs, ["A", "B"], volume=VOL)
    assert len(clusters) == 1 and clusters[0].similarities == [(0, 1, 5.0)]


# ------------------------------------------------------------------ N authors: clusters


def test_a_cluster_never_takes_two_objects_from_one_author():
    """b1-c1 join first, then a1; a2 is as close to c1 as a1 but would make two objects of A in one cluster."""
    p = M.MergeParams(point_radius_um=2.0)
    objs = [point("A", "a1", 10.0), point("A", "a2", 12.2), point("B", "b1", 11.0), point("C", "c1", 11.1)]
    clusters, stats = M.cluster_objects(objs, ["A", "B", "C"], volume=VOL, params=p)
    assert stats["method"] == "clusters"
    assert stats["joins_refused_same_author"] == 2
    assert statuses(clusters) == [(("a1", "b1", "c1"), M.CANDIDATE_STATUS), (("a2",), M.REVIEW_QUORUM)]
    for c in clusters:
        assert len(set(c.authors)) == len(c.authors)


@pytest.mark.parametrize("seed", range(8))
def test_clusters_hold_one_object_per_author_on_random_points(seed):
    rng = np.random.default_rng(seed)
    objs = [point(a, f"{a}{k}", float(rng.uniform(0, 40)), y=float(rng.uniform(0, 20)))
            for a in ("A", "B", "C", "D") for k in range(int(rng.integers(3, 12)))]
    clusters, _ = M.cluster_objects(objs, "ABCD", volume=VOL)
    assert sorted(m.key for c in clusters for m in c.members) == sorted(o.key for o in objs)
    for c in clusters:
        assert len(set(c.authors)) == len(c.authors)
        q = max(2, len(c.covering) // 2 + 1)
        assert (c.status == M.CANDIDATE_STATUS) == (len(c.members) >= q)


@pytest.mark.parametrize("seed", range(6))
def test_clusters_do_not_depend_on_input_order(seed):
    rng = np.random.default_rng(seed)
    authors = ["A", "B"] if seed % 2 else ["A", "B", "C"]
    objs = []
    for a in authors:
        for k in range(6):
            lo = int(rng.integers(0, 56))
            objs.append(mask(a, f"m{k}", lo, lo + int(rng.integers(2, 8))))
    ref, _ = M.cluster_objects(objs, authors, volume=LINE)
    for _ in range(4):
        shuffled = [objs[i] for i in rng.permutation(len(objs))]
        got, _ = M.cluster_objects(shuffled, list(rng.permutation(authors)), volume=LINE)
        assert [c.summary() for c in got] == [c.summary() for c in ref]


def test_three_author_majority_mask_box_and_point_geometry():
    objs = [mask("A", "a", 0, 10), mask("B", "b", 2, 12), mask("C", "c", 1, 9)]
    (c,), _ = M.cluster_objects(objs, "ABC", volume=LINE)
    assert c.status == M.CANDIDATE_STATUS
    assert c.geometry["voxels"].tolist() == list(range(1, 10))  # inside at least two of the three masks
    boxes = [boxobj("A", "a", 0, 10), boxobj("B", "b", 1, 12), boxobj("C", "c", 2, 11)]
    (c,), _ = M.cluster_objects(boxes, "ABC", volume=VOL)
    assert c.geometry == {"min_um": [0.0, 0.0, 1.0], "max_um": [10.0, 10.0, 11.0]}  # median of each coordinate
    pts = [point("A", "a", 10.0), point("B", "b", 11.0), point("C", "c", 12.0)]
    (c,), _ = M.cluster_objects(pts, "ABC", volume=VOL)
    assert c.geometry["position_um"] == pytest.approx([1.5, 5.5, 11.0])


def test_object_quorum_and_class_tie():
    objs = [point("A", "a", 10.0), point("B", "b", 10.5)]
    clusters, _ = M.cluster_objects(objs, "ABC", volume=VOL)  # C looked everywhere and saw nothing: 2 of 3
    assert statuses(clusters) == [(("a", "b"), M.CANDIDATE_STATUS)]
    clusters, _ = M.cluster_objects(objs, "ABC", volume=VOL, params=M.MergeParams(object_min_votes=3))
    assert statuses(clusters) == [(("a", "b"), M.REVIEW_QUORUM)]
    clusters, _ = M.cluster_objects(objs, "ABCD", volume=VOL)  # 2 of 4 is not a strict majority
    assert statuses(clusters) == [(("a", "b"), M.REVIEW_QUORUM)]
    p = M.MergeParams(point_radius_um=5.0)
    tie = [point("A", "a", 10.0), point("B", "b", 10.5, cls=VES)]
    clusters, _ = M.cluster_objects(tie, "AB", volume=VOL, params=p)
    assert statuses(clusters) == [(("a", "b"), M.REVIEW_CLASS)] and clusters[0].cls is None
    two_to_one = [*tie, point("C", "c", 10.2)]
    (c,), _ = M.cluster_objects(two_to_one, "ABC", volume=VOL, params=p)
    assert c.status == M.CANDIDATE_STATUS and c.cls == NUC


def test_polylines_match_by_coverage_and_go_to_review_for_geometry():
    a = M.MergeObject("A", "a", "polyline", VES, points_um=np.array([[1, 5, 2], [1, 5, 30.0]]), radius_um=1.0)
    b = M.MergeObject("B", "b", "polyline", VES, points_um=np.array([[1, 6, 2], [1, 6, 30.0]]))
    far = M.MergeObject("B", "far", "polyline", VES, points_um=np.array([[1, 15, 2], [1, 15, 30.0]]))
    clusters, _ = M.cluster_objects([a, b, far], "AB", volume=VOL)
    assert statuses(clusters) == [(("a", "b"), M.REVIEW_GEOMETRY), (("far",), M.REVIEW_QUORUM)]
    assert clusters[0].geometry is None and clusters[0].cls == VES


def test_cluster_objects_refuses_mixed_kinds_and_missing_coverage():
    with pytest.raises(M.MergeError, match="one kind"):
        M.cluster_objects([point("A", "a", 1.0), mask("B", "b", 0, 3)], "AB", volume=VOL)
    with pytest.raises(M.MergeError, match="coverage"):
        M.cluster_objects([point("A", "a", 1.0)], "AB", volume=VOL, coverage={"A": None})
    with pytest.raises(M.MergeError, match="duplicate"):
        M.cluster_objects([point("A", "a", 1.0), point("A", "a", 2.0)], "AB", volume=VOL)


# ------------------------------------------------------------------ coverage (4.1)


def cov_box(x0, x1, z1=4):
    m = np.zeros(VOL.shape, bool)
    m[:z1, :, x0:x1] = True
    return m


def test_objects_outside_shared_coverage_are_never_misses():
    """A looked at x in [0, 20), B at [10, 40). Unmatched objects are misses only inside [10, 20)."""
    cov = {"A": cov_box(0, 20), "B": cov_box(10, 40)}
    objs = [point("A", "a_only_A", 5.0), point("A", "a_shared", 15.0), point("B", "b_only_B", 30.0),
            point("A", "a_match", 18.0), point("B", "b_match", 19.0)]
    clusters, _ = M.cluster_objects(objs, "AB", volume=VOL, coverage=cov)
    assert statuses(clusters) == [(("a_match", "b_match"), M.CANDIDATE_STATUS), (("a_only_A",), M.SINGLE),
                                  (("a_shared",), M.REVIEW_QUORUM), (("b_only_B",), M.SINGLE)]
    by_id = {c.members[0].id: c for c in clusters}
    assert by_id["a_only_A"].covering == ["A"] and by_id["a_shared"].covering == ["A", "B"]


def test_a_pair_across_the_coverage_edge_is_not_matched():
    """a sits in B's coverage, but b is outside A's: comparing them would judge A where A never looked."""
    cov = {"A": cov_box(0, 20), "B": cov_box(10, 40)}
    objs = [point("A", "a", 19.0), point("B", "b", 21.0)]
    clusters, stats = M.cluster_objects(objs, "AB", volume=VOL, coverage=cov)
    assert stats["admissible_pairs"] == 0
    assert statuses(clusters) == [(("a",), M.REVIEW_QUORUM), (("b",), M.SINGLE)]


def test_masks_outside_shared_coverage_in_three_author_clusters():
    vol = L.VolumeRef(shape=(1, 1, 64), voxel_size_um=(1.0, 1.0, 1.0))
    full = np.ones(vol.shape, bool)
    half = np.zeros(vol.shape, bool)
    half[..., :32] = True
    objs = [mask("A", "a", 40, 50), mask("B", "b", 41, 50), mask("C", "c", 10, 20)]
    clusters, _ = M.cluster_objects(objs, "ABC", volume=vol, coverage={"A": full, "B": full, "C": half})
    st = dict(statuses(clusters))
    assert st[("a", "b")] == M.CANDIDATE_STATUS  # C never looked at x >= 32: 2 of the 2 covering authors
    assert st[("c",)] == M.REVIEW_QUORUM  # A and B looked at x < 32 and drew nothing: possible false positive


def doc_with(author, coverage_boxes=(), points=(), task_via="properties"):
    d = L.LabelDocument(VOL, doc_id=f"d-{author}")
    pid = d.add_provenance("human", annotator=author, date=DATE)
    if task_via == "label_set":
        d.add_label_set("cells", "cells", (4, 20, 40))
    for x0, x1 in coverage_boxes:
        props = {"complete": True} | ({"task": "cells"} if task_via == "properties" else {})
        d.add_annotation("box", "background", pid, {"min_um": [0, 0, x0], "max_um": [4, 20, x1]}, properties=props,
                         label_set="cells" if task_via == "label_set" else None)
    for x in points:
        d.add_annotation("point", "nucleus_soma", pid, {"position_um": [1.5, 5.5, x]})
    return d


@pytest.mark.parametrize("task_via", ["properties", "label_set"])
def test_coverage_mask_from_complete_background_boxes(task_via):
    d = doc_with("A", coverage_boxes=[(0, 20)], task_via=task_via)
    cov = M.coverage_mask(d, "cells")
    assert cov[:, :, :20].all() and not cov[:, :, 20:].any()
    assert not M.coverage_mask(d, "vessels").any()


def test_coverage_needs_complete_true_a_task_and_add_mode():
    d = L.LabelDocument(VOL, doc_id="d")
    pid = d.add_provenance("human", annotator="A", date=DATE)
    g = {"min_um": [0, 0, 0], "max_um": [4, 20, 10]}
    d.add_annotation("box", "background", pid, g, properties={"task": "cells"})  # no complete
    d.add_annotation("box", "background", pid, g, properties={"complete": True})  # no task
    d.add_annotation("box", "background", pid, g, properties={"complete": True, "task": "cells", "mode": "subtract"})
    d.add_annotation("box", "nucleus_soma", pid, g, properties={"complete": True, "task": "cells"})  # not background
    assert not M.coverage_mask(d, "cells").any()


def test_coverage_from_labeled_voxels_excludes_weak_sources():
    d = L.LabelDocument(VOL, doc_id="d")
    h = d.add_provenance("human", annotator="A", date=DATE)
    w = d.add_provenance("pseudo", tool="cellpose", date=DATE)
    d.add_label_set("cells", "cells", (4, 20, 40))
    d.add_instance("cells", (slice(0, 4), slice(0, 20), slice(0, 10)), "background", h)
    d.add_instance("cells", (slice(0, 4), slice(0, 20), slice(10, 12)), "nucleus_soma", w)
    d.add_label_set("regions", "regions", (4, 20, 40))
    d.paint("regions", (slice(0, 1), slice(0, 20), slice(30, 40)), "unknown", h)
    d.paint("regions", (slice(1, 2), slice(0, 20), slice(30, 40)), "cortex", w)
    cov = M.coverage_mask(d, "cells")
    assert cov[:, :, :10].all() and not cov[:, :, 10:].any()
    reg = M.coverage_mask(d, "regions")
    assert reg[0, :, 30:].all() and not reg[1:].any()  # unknown counts as looked at; pseudo voxels do not
    objs = M.objects_from_document(d, "cells", "A")
    assert objs == []  # the pseudo cell is not an object of the author
    assert len(M.objects_from_document(d, "cells", "A", include_weak=True)) == 1


def test_objects_from_document_kinds_and_skips():
    d = L.LabelDocument(VOL, doc_id="d")
    h = d.add_provenance("human", annotator="A", date=DATE)
    d.add_label_set("cells", "cells", (4, 20, 40))
    m = np.zeros((1, 3, 3), bool)
    m[0, 1, :] = True
    iid = d.add_instance("cells", (slice(1, 2), slice(2, 5), slice(2, 5)), "nucleus_soma", h, m)
    d.add_instance("cells", (slice(0, 4), slice(10, 20), slice(0, 40)), "background", h)
    poly = {"plane": {"axis": "z", "position_um": 2.0}, "vertices_um": [[2, 2], [2, 6], [6, 6], [6, 2]]}
    d.add_annotation("polygon", "nucleus_soma", h, poly, label_set="cells", instance=iid)  # carried by the instance
    d.add_annotation("polygon", "nucleus_soma", h, poly, ann_id="free")
    d.add_annotation("polygon", "nucleus_soma", h, poly, ann_id="erase", properties={"mode": "subtract"})
    d.add_annotation("polygon", "nucleus_soma", h, poly, ann_id="outline", properties={"fill": False})  # has no area
    d.add_annotation("box", "nucleus_soma", h, {"min_um": [0, 0, 0], "max_um": [1, 2, 3]}, ann_id="bx")
    d.add_annotation("point", "nucleus_soma", h, {"position_um": [1, 1, 1]}, ann_id="pt")
    d.add_annotation("polyline", "vessel_segment", h, {"points_um": [[0, 0, 0], [1, 1, 1]]}, ann_id="vs")
    d.add_annotation("polygon", "cortex", h, poly, ann_id="semantic")
    objs = {o.id: o for o in M.objects_from_document(d, "cells", "A")}
    assert sorted(objs) == ["bx", "cells#1", "free", "pt"]
    assert objs["cells#1"].kind == "mask" and objs["cells#1"].voxels.size == 3
    assert objs["free"].kind == "mask" and objs["bx"].kind == "box" and objs["pt"].kind == "point"
    assert [o.id for o in M.objects_from_document(d, "vessels", "A")] == ["vs"]


def test_the_schema_example_of_a_coverage_region_validates_and_counts():
    """docs/labels/SCHEMA.md (1.3.0 conventions) and the code agree on the coverage convention."""
    text = (Path(__file__).resolve().parents[1] / "docs" / "labels" / "SCHEMA.md").read_text()
    section = text.split("### Coverage regions", 1)[1]
    example = json.loads(section.split("```json", 1)[1].split("```", 1)[0])
    vol = L.VolumeRef(shape=(12, 80, 80), voxel_size_um=(4.0, 4.0, 4.0))
    d = L.LabelDocument(vol, doc_id="schema-example")
    for _ in range(3):
        d.add_provenance("human", annotator="A", date=DATE)
    d.annotations[example["id"]] = L.Annotation.from_dict(example)
    assert L.validate(d.to_dict()) == []
    cov = M.coverage_mask(d, "cells")
    assert cov[:10, 25:75, 25:75].all() and int(cov.sum()) == 10 * 50 * 50
    assert M.is_coverage_annotation(d.annotations[example["id"]], d, "cells")
    assert not M.coverage_mask(d, "vessels").any()


def test_pixels_need_an_explicit_point_radius():
    """A typical diameter in um says nothing where an axis counts pixels (volume.pixel_axes, issue #269)."""
    vol = L.VolumeRef(shape=(1, 40, 40), voxel_size_um=(1, 1, 1), pixel_axes=("z", "y", "x"))
    with pytest.raises(M.MergeError, match="point_radius_um"):
        M.point_radius(NUC, M.MergeParams(), vol)
    assert M.point_radius(NUC, M.MergeParams(point_radius_um=2.0), vol) == 2.0
    docs = {}
    for author in ("A", "B"):
        d = L.LabelDocument(vol, doc_id=author)
        pid = d.add_provenance("human", annotator=author, date="2026-01-02")
        d.add_annotation("point", "nucleus_soma", pid, {"position_um": [0.5, 10.0, 10.0]})
        docs[author] = d

    def points(params):
        tasks = M.merge_documents(docs, merged_by="C", date="2026-01-02", params=params).report["tasks"]
        return next(t["stats"]["point"] for t in tasks.values() if "point" in t.get("stats", {}))
    assert "point_radius_um" in points(M.MergeParams())["skipped"]
    assert "skipped" not in points(M.MergeParams(point_radius_um=2.0))
