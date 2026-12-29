"""Shapes on a tilted plane (label schema 1.6.0, issue #461): what they mark, the version of the file, and merges."""
import copy
import json

import numpy as np
import pytest

from allineate import labels as L
from allineate import merge as M

DATE = "2026-12-28"
VOL = L.VolumeRef(shape=(40, 50, 60), voxel_size_um=(3.0, 2.0, 2.5), origin_um=(10.0, -20.0, 5.0), asset="image-a")
SQUARE = [[-30.0, -40.0], [-30.0, 40.0], [30.0, 40.0], [30.0, -40.0]]
HOLE = [[-10.0, -10.0], [-10.0, 10.0], [10.0, 10.0], [10.0, -10.0]]


def plane(degrees=(20.0, 7.0), point=(70.0, 30.0, 80.0)) -> dict:
    """A plane across z, turned about x and then about y."""
    p, q = np.radians(degrees)
    a = np.array([np.sin(p), np.cos(p), 0.0])
    n = np.array([np.cos(p) * np.cos(q), -np.sin(p) * np.cos(q), np.sin(q)])
    return {"point_um": list(point), "a": a.tolist(), "b": np.cross(n, a).tolist()}


def doc(geometry=None, author="ana", cls="cortex", task="regions", **kw) -> L.LabelDocument:
    d = L.LabelDocument(VOL, doc_id=f"doc-{author}")
    p = d.add_provenance("human", annotator=author, date=DATE)
    d.add_label_set(task, task)
    if geometry:
        d.add_annotation("polygon", cls, p, geometry, ann_id="t1", label_set=task, **kw)
    return d


def centers(mask, region) -> np.ndarray:
    i = np.argwhere(mask) + [r.start for r in region]
    return np.asarray(VOL.origin_um) + i * np.asarray(VOL.voxel_size_um)


@pytest.mark.parametrize("axis", "zyx")
def test_a_plane_across_an_axis_marks_the_same_voxels_in_both_ways(axis):
    ax = "zyx".index(axis)
    pos = VOL.origin_um[ax] + 17 * VOL.voxel_size_um[ax] + 0.3
    corners = np.array([[20.3, 12.1], [22.2, 61.7], [48.9, 55.0], [60.4, 14.8]])
    straight = doc({"plane": {"axis": axis, "position_um": pos}, "vertices_um": corners.tolist(), "rings_um": [(corners * 0.2 + 28).tolist()]})
    unit = np.eye(3)
    a, b = (unit[i] for i in range(3) if i != ax)
    tilted = doc({"plane": {"point_um": (unit[ax] * pos).tolist(), "a": a.tolist(), "b": b.tolist()},
                  "vertices_um": corners.tolist(), "rings_um": [(corners * 0.2 + 28).tolist()]})
    n = [d.rasterize_annotation("t1", "regions") for d in (straight, tilted)]
    assert n[0] == n[1] > 50
    assert np.array_equal(straight.label_sets["regions"].labels.get(), tilted.label_sets["regions"].labels.get())


@pytest.mark.parametrize("degrees", [(20.0, 7.0), (-18.0, 0.0), (45.0, 35.0), (80.0, -20.0)])
def test_the_fill_has_no_holes_and_marks_only_voxels_that_the_plane_passes_through(degrees):
    g = {"plane": plane(degrees), "vertices_um": SQUARE, "rings_um": [HOLE]}
    d = doc(g)
    mask, region = L.annotation_mask(d.annotations["t1"], VOL)
    p0, a, b, n = L.plane_frame(g["plane"])
    vs, org = np.asarray(VOL.voxel_size_um), np.asarray(VOL.origin_um)
    # each place on the plane that is well inside the outline is in a marked voxel
    rng = np.random.default_rng(0)
    s, t = rng.uniform(-25, 25, 20000), rng.uniform(-35, 35, 20000)
    far = np.maximum(np.abs(s), np.abs(t)) > 15
    p = p0 + s[far, None] * a + t[far, None] * b
    i = np.rint((p - org) / vs).astype(int)
    i = i[np.all((i >= 0) & (i < VOL.shape), axis=1)]
    full = np.zeros(VOL.shape, bool)
    full[region] = mask
    assert len(i) > 5000 and full[tuple(i.T)].all()
    # each marked voxel is cut by the plane, and its center is inside the outline and not in the hole
    off = centers(mask, region) - p0
    assert np.abs(off @ n).max() <= np.abs(n) @ vs / 2 + 1e-6
    u = np.maximum(np.abs(off @ a) / 30, np.abs(off @ b) / 40)
    assert u.max() <= 1 + 1e-9 and np.maximum(np.abs(off @ a), np.abs(off @ b)).min() >= 10 - 1e-9


def test_a_shape_off_the_image_marks_nothing_and_a_huge_box_is_refused(monkeypatch):
    d = doc({"plane": plane(point=(5000.0, 0.0, 0.0)), "vertices_um": SQUARE})
    assert d.rasterize_annotation("t1", "regions") == 0
    d = doc({"plane": plane(), "vertices_um": SQUARE})
    monkeypatch.setattr(L, "TILTED_BOX_VOXELS", 1000)
    with pytest.raises(L.SchemaError, match="use a coarser level"):
        d.rasterize_annotation("t1", "regions")


def test_only_a_document_with_a_tilted_plane_has_the_new_version():
    assert doc().to_dict()["schema_version"] == "1.5.0"
    d = doc({"plane": plane(), "vertices_um": SQUARE})
    d.rasterize_annotation("t1", "regions")
    L.commit(d, "ana", "drawn", date=DATE)
    j = json.loads(L.canonical_json(d.to_dict()))
    assert j["schema_version"] == "1.6.0" and L.validate(j) == []
    back = L.LabelDocument.from_dict(j)
    assert back.to_dict() == j and L.verify_version(back)
    old = {**copy.deepcopy(j), "schema_version": "1.5.0"}
    assert L.validate(old) == ["annotations[0].geometry.plane: a tilted plane requires schema_version 1.6.0"]
    del back.annotations["t1"]
    assert back.to_dict()["schema_version"] == "1.5.0"


def test_bad_planes_are_refused():
    good = plane()
    for bad, say in [({**good, "a": [0, 2, 0]}, "length 1"), ({**good, "b": good["a"]}, "right angles"),
                     ({"point_um": [0, 0, 0]}, "point_um, a, b"), ({**good, "axis": "z"}, "axis: z"), ({}, "axis: z")]:
        with pytest.raises(L.SchemaError, match=say):
            doc({"plane": bad, "vertices_um": SQUARE})
    d = doc()
    p0, a, b, n = L.plane_frame(good)
    pts = [(p0 + 5 * a).tolist(), (p0 + 9 * b).tolist()]
    d.add_annotation("polyline", "cortex", 1, {"plane": good, "points_um": pts})
    with pytest.raises(L.SchemaError, match="every point must lie on the plane"):
        d.add_annotation("polyline", "cortex", 1, {"plane": good, "points_um": [pts[0], (p0 + n).tolist()]})


def test_merges_read_shapes_and_coverage_on_tilted_planes():
    g = {"plane": plane(), "vertices_um": SQUARE}
    near = {"plane": plane(point=(70.5, 30.0, 80.0)), "vertices_um": SQUARE}
    whole = {"plane": plane(), "vertices_um": [[-60, -70], [-60, 70], [60, 70], [60, -70]]}
    docs = {}
    for who, geo in (("ana", g), ("ben", near)):
        docs[who] = doc(geo, author=who, cls="nucleus_soma", task="cells")
        docs[who].add_annotation("polygon", "background", 1, whole, label_set="cells", properties={"complete": True})
    res = M.merge_documents(docs, merged_by="dave", date=DATE)
    (c,) = res.clusters["cells"]
    assert sorted(m.author for m in c.members) == ["ana", "ben"] and res.doc.to_dict()["schema_version"] == "1.6.0"
    p0, a, _, n = L.plane_frame(g["plane"])
    reach = L.tilted_reach(g["plane"], VOL.voxel_size_um)
    on = M._in_region_um(np.array([p0, p0 + 0.9 * reach * n, p0 + 1.1 * reach * n, p0 + 35 * a]), docs["ana"].annotations["t1"], VOL)
    assert on.tolist() == [True, True, False, False]
