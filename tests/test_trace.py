"""Freehand tracing (issue #21): the fill, outline and label-schema export / import in demo/py/ng_prelude.py (`ng.trace`,
`ng.util.fill_polygon`). The viewer calls these through Pyodide; here they run in CPython against a stub `js` module."""
import json
import pathlib
import sys
import types

import numpy as np
import pytest

from hwseg import labels as L

ROOT = pathlib.Path(__file__).resolve().parents[1] / "demo" / "py"


@pytest.fixture()
def ng():
    js = types.ModuleType("js"); js.__hwPy = None
    ffi = types.ModuleType("pyodide.ffi"); ffi.to_js = lambda x: x
    pyodide = types.ModuleType("pyodide"); pyodide.ffi = ffi
    saved = {k: sys.modules.get(k) for k in ("js", "pyodide", "pyodide.ffi", "ng")}
    sys.modules.update({"js": js, "pyodide": pyodide, "pyodide.ffi": ffi})
    ns = {}
    exec(compile((ROOT / "ng_prelude.py").read_text(), "ng_prelude.py", "exec"), ns)
    try:
        yield ns["ng"]
    finally:
        for k, v in saved.items():
            if v is None: sys.modules.pop(k, None)
            else: sys.modules[k] = v


def place(r0, c0, m, shape):
    out = np.zeros(shape, np.uint8)
    out[r0:r0 + m.shape[0], c0:c0 + m.shape[1]] = m
    return out


def test_fill_matches_the_label_library_rasterizer(ng):
    rng = np.random.default_rng(3)
    for _ in range(40):
        n = int(rng.integers(3, 30))
        ang = np.sort(rng.uniform(0, 2 * np.pi, n))
        rad = rng.uniform(3, 20, n)
        v = np.stack([25 + rad * np.sin(ang), 30 + rad * np.cos(ang)], 1)
        if rng.random() < 0.3:
            v = np.round(v)                                   # vertices on pixel centres: ties on edges
        r0, c0, m = ng.util.fill_polygon(v, (60, 70))
        assert np.array_equal(place(r0, c0, m, (60, 70)), L.polygon_mask(v, (60, 70)).astype(np.uint8))


def test_fill_square_and_clipping(ng):
    r0, c0, m = ng.util.fill_polygon([[2, 3], [2, 13], [10, 13], [10, 3]])
    assert (r0, c0) == (2, 3) and int(m.sum()) == 8 * 10      # rows 2..9, columns 3..12
    r0, c0, m = ng.util.fill_polygon([[-5, -5], [-5, 4], [4, 4], [4, -5]], (3, 3))
    assert (r0, c0) == (0, 0) and m.shape == (3, 3) and m.all()
    _, _, m = ng.util.fill_polygon([[0, 0], [5, 5]])           # fewer than 3 vertices: nothing
    assert m.size == 0
    # self-intersecting (bow tie): even-odd, both lobes filled, no crash
    _, _, m = ng.util.fill_polygon([[0, 0], [10, 10], [0, 10], [10, 0]])
    assert 30 < int(m.sum()) < 70


def test_anisotropic_voxels_give_the_physical_area(ng):
    # a 40 um radius circle on a plane with 2 um voxels along rows and 1 um along columns
    t = np.linspace(0, 2 * np.pi, 400, endpoint=False)
    r_um = 40.0
    verts = np.stack([60 + r_um * np.sin(t) / 2.0, 60 + r_um * np.cos(t) / 1.0], 1)
    r0, c0, m, poly = ng.trace.fill(verts, (200, 200), spacing=(2.0, 1.0), simplify_um=0.5)
    area_um2 = m.sum() * 2.0 * 1.0
    assert abs(area_um2 - np.pi * r_um ** 2) / (np.pi * r_um ** 2) < 0.03
    assert len(poly) < len(verts) / 3                          # 0.5 um tolerance drops most of the 400 samples
    assert m.shape[0] < m.shape[1]                             # fewer, larger voxels along rows


def test_simplify_and_smooth(ng):
    line = np.stack([np.zeros(50), np.arange(50.0)], 1)
    assert len(ng.util.simplify_path(line, 0.1)) == 2
    sq = np.array([[0, 0], [0, 10], [10, 10], [10, 0]], float)
    sm = ng.util.smooth_path(sq, 2)
    assert len(sm) == 16 and min(np.abs(sm - c).sum(1).min() for c in sq) > 0.5    # no corner survives
    _, _, m_raw, _ = ng.trace.fill(sq, None)
    _, _, m_s, _ = ng.trace.fill(sq, None, smooth=2)
    assert m_s.sum() < m_raw.sum()                             # corners cut


def test_fill_js_interface(ng):
    meta, m = ng.trace.fill_js(json.dumps({"vertices": [[2, 3], [2, 13], [10, 13], [10, 3]], "shape": [20, 20]}))
    meta = json.loads(meta)
    assert (meta["a0"], meta["b0"], meta["h"], meta["w"]) == (2, 3, 9, 11)
    assert m.dtype == np.uint8 and m.size == 9 * 11 and int(m.sum()) == 80
    assert meta["vertices"][0] == [2.0, 3.0]


def test_users_can_replace_the_fill(ng):
    ng.trace.fill = staticmethod(lambda v, shape=None, spacing=(1, 1), simplify_um=0, smooth=0: (0, 0, np.ones((2, 2), np.uint8), np.asarray(v)))
    meta, m = ng.trace.fill_js(json.dumps({"vertices": [[0, 0], [0, 9], [9, 9]]}))
    assert json.loads(meta)["h"] == 2 and int(m.sum()) == 4


VOLUME = {"shape": [10, 40, 50], "voxel_size_um": [6.0, 3.0, 3.0], "origin_um": [3.0, 1.5, 1.5], "level": 1,
          "dandiset": "000108", "asset": "zarr-a+zarr-b"}


def stroke(ng, task, cls, mode, verts, index=4, axis="z"):
    r0, c0, m, poly = ng.trace.fill(np.asarray(verts, float), (40, 50) if axis == "z" else None)
    h, w = m.shape
    box = {"z": [index, r0, c0, 1, h, w], "y": [r0, index, c0, h, 1, w], "x": [r0, c0, index, h, w, 1]}[axis]
    return {"task": task, "box": box, "data": m.reshape(-1), "fill": cls if mode == "add" else 0,
            "stroke": {"cls": cls, "mode": mode, "axis": axis, "index": index, "vertices": poly.tolist()}}


def test_export_follows_the_label_schema(ng):
    sq = [[5, 5], [5, 25], [25, 25], [25, 5]]
    hole = [[10, 10], [10, 15], [15, 15], [15, 10]]
    edits = [stroke(ng, "regions", 5, "add", sq), stroke(ng, "regions", 5, "subtract", hole),
             stroke(ng, "tissue", 4, "add", [[0, 0], [0, 4], [3, 4], [3, 0]], index=2, axis="y")]
    doc = ng.trace.document(VOLUME, edits, annotator="tester")
    d = json.loads(L.canonical_json(doc.to_dict()))
    assert L.validate(d) == []
    back = L.LabelDocument.from_dict(d)                        # includes validate_deep
    (p,) = back.provenance.values()
    assert p.source == "human" and p.tool == "allineate.trace" and p.annotator == "tester"
    cls, prov = back.class_and_prov("regions", (4, slice(None), slice(None)))
    assert int((cls[0] == 5).sum()) == 20 * 20 - 5 * 5 and set(np.unique(prov[0])) == {0, p.id}
    assert back.label_sets["tissue"].labels.counts() == {4: 3 * 4}
    anns = sorted(back.annotations.values(), key=lambda a: a.id)
    assert [a.type for a in anns] == ["polygon"] * 3 and [a.properties["mode"] for a in anns] == ["add", "subtract", "add"]
    # the stored outline rasterizes (hwseg.labels) to exactly the stroke's voxels
    m, region = L.annotation_mask(anns[0], back.volume)
    full = np.zeros(back.volume.shape, bool); full[region] = m[...]
    ref = np.zeros(back.volume.shape, bool); ref[4, 5:26, 5:26] = True; ref[4, 25, :] = False; ref[4, :, 25] = False
    assert np.array_equal(full, ref)
    assert anns[2].geometry["plane"] == {"axis": "y", "position_um": 1.5 + 2 * 3.0}


def test_export_import_round_trip_and_project_file(ng):
    edits = [stroke(ng, "layers", 9, "add", [[3, 3], [3, 30], [20, 30], [20, 3]])]
    text = ng.trace.document_js(json.dumps(VOLUME), json.dumps([{**{k: v for k, v in edits[0].items() if k != "data"},
                                                                 "offset": 0, "length": int(edits[0]["data"].size)}]),
                                edits[0]["data"].tobytes(), "tester")
    d = json.loads(text)
    vol, blocks, outlines = ng.trace.load(d)
    assert vol["level"] == 1 and vol["shape"] == [10, 40, 50]
    got = np.zeros(vol["shape"], np.uint8)
    for b in blocks:
        z0, y0, x0, nz, ny, nx = b["box"]
        sub = got[z0:z0 + nz, y0:y0 + ny, x0:x0 + nx]
        sub[b["data"] > 0] = b["data"][b["data"] > 0]
        assert b["prov"]["source"] == "human" and b["prov"]["tool"] == "allineate.trace"
    assert int((got == 9).sum()) == 17 * 27 and got[4, 3, 3] == 9 and got[5].sum() == 0
    (o,) = outlines
    assert o["axis"] == "z" and o["index"] == 4 and o["cls"] == 9 and np.allclose(o["vertices"][0], [3, 3])
    # re-exporting the loaded blocks keeps their provenance
    again = ng.trace.document(vol, [{"task": "layers", "box": b["box"], "data": b["data"].reshape(-1), "fill": None, "prov": b["prov"]} for b in blocks])
    assert np.array_equal(again.label_sets["layers"].labels.get(), L.LabelDocument.from_dict(d).label_sets["layers"].labels.get())
    # a project file (issue #22) carrying the labels loads the same way
    proj = L.to_project(L.LabelDocument.from_dict(d))
    meta, data = ng.trace.load_js(json.dumps(proj))
    meta = json.loads(meta)
    assert sum(b["length"] for b in meta["blocks"]) == data.size and len(meta["outlines"]) == 1
