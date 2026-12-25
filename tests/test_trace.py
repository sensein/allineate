"""Freehand tracing (issue #21): the fill, outline and label-schema export / import in demo/py/ng_prelude.py (`ng.trace`,
`ng.util.fill_polygon`). The viewer calls these through Pyodide; here they run in CPython against a stub `js` module."""
import base64
import hashlib
import json
import pathlib
import sys
import tracemalloc
import types
import zlib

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
    assert meta["vertices"][0] == [2.0, 3.0] and meta["custom_fill"] is False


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


def test_load_refuses_labels_that_need_too_much_memory_to_display(ng, monkeypatch):
    # one chunk-sized display block per (chunk, provenance record): a file with many records per chunk is refused (#77)
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME), doc_id="many-prov")
    doc.add_label_set("regions", "regions", chunks=(1, 8, 8))
    for i in range(4):
        doc.paint("regions", (slice(0, 1), slice(0, 1), slice(i, i + 1)), "cortex", doc.add_provenance("human", annotator=f"a{i}"))
    d = json.loads(L.canonical_json(doc.to_dict()))
    assert len(ng.trace.load(d)[1]) == 4
    monkeypatch.setitem(L.LIMITS, "label_bytes", 3 * 64)                    # the decoded chunks (uint8 + uint16) fit exactly
    assert L.validate(d) == []
    with pytest.raises(L.SchemaError, match="to display"):
        ng.trace.load(d)


def dense_doc(shape, chunks=(16, 256, 256)):
    """A label document whose every chunk is full of cortex from one human record: a small file (a constant chunk
    compresses about 1000 to 1) that decodes to 3 bytes per voxel (uint8 labels, uint16 provenance)."""
    doc = L.LabelDocument(L.VolumeRef.from_dict({**VOLUME, "shape": list(shape)}), doc_id="dense")
    pid = doc.add_provenance("human", annotator="a")
    doc.add_label_set("regions", "regions", chunks=chunks)
    d = json.loads(L.canonical_json(doc.to_dict()))
    keys = [f"{i}.{j}.{k}" for i in range(shape[0] // chunks[0]) for j in range(shape[1] // chunks[1])
            for k in range(shape[2] // chunks[2])]
    for an, val, dt in (("labels", L.class_id("cortex"), "<u1"), ("prov", pid, "<u2")):
        raw = np.full(chunks, val, dt).tobytes()
        rec = {"data": base64.b64encode(zlib.compress(raw, 9)).decode(), "sha256": hashlib.sha256(raw).hexdigest()}
        d["label_sets"]["regions"][an]["data"] = {k: dict(rec) for k in keys}
    return json.loads(json.dumps(d))


def test_the_page_loads_a_large_label_file_within_its_cap(ng):
    # review of #89: the page's cap on decoded label bytes is 256 MiB (hwseg allows 2 GiB offline); a large file within it
    # still loads: 48 x 1024 x 1024 voxels, 144 MiB decoded, from a file of a few hundred KB
    d = dense_doc((48, 1024, 1024))
    n = 48 * 1024 * 1024
    assert len(json.dumps(d)) < 1 << 20 and L.limit_errors(d, {"label_bytes": ng.trace.PAGE_LABEL_BYTES}) == []
    _, blocks, outlines = ng.trace.load(d)
    assert len(blocks) == 48 and sum(b["data"].size for b in blocks) == n and not outlines
    assert all(int(b["data"].min()) == L.class_id("cortex") for b in blocks)


def test_the_page_refuses_a_label_file_over_its_cap_before_decoding(ng):
    # 96 x 1024 x 1024 voxels decode to 288 MiB: within hwseg's offline cap (2 GiB), over the page's (256 MiB)
    d = dense_doc((96, 1024, 1024))
    assert ng.trace.PAGE_LABEL_BYTES == 256 << 20 and L.limit_errors(d) == []
    tracemalloc.start()
    try:
        with pytest.raises(L.SchemaError, match=r"the chunks decode to 301989888 bytes \(limit 268435456\)"):
            ng.trace.load(d)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak < 16 << 20, peak                                         # refused from the declared shapes: nothing decoded
    with pytest.raises(L.SchemaError, match="268435456"):               # a 0.x JSON project holding it: the same cap
        ng.trace.load({"schema": L.PROJECT_SCHEMA, "schema_version": "0.1.0", "labels": d})


def test_self_intersecting_outlines_match_the_label_library(ng):
    rng = np.random.default_rng(11)
    for _ in range(40):
        v = rng.uniform(2, 45, (int(rng.integers(4, 40)), 2))       # random order: a scribble crossing itself many times
        if rng.random() < 0.3:
            v = np.round(v)
        r0, c0, m = ng.util.fill_polygon(v, (50, 50))
        assert np.array_equal(place(r0, c0, m, (50, 50)), L.polygon_mask(v, (50, 50)).astype(np.uint8))


def test_fill_memory_is_bounded(ng):
    t = np.linspace(0, 2 * np.pi, 300, endpoint=False)
    v = np.stack([200 + 150 * np.sin(t), 220 + 180 * np.cos(3 * t) * np.cos(t)], 1)
    ref = ng.util.fill_polygon(v)
    banded = ng.util.fill_polygon(v, band=997)                       # a few rows per band
    assert ref[:2] == banded[:2] and np.array_equal(ref[2], banded[2])
    with pytest.raises(ValueError, match="too complex"):
        ng.util.fill_polygon(v, max_crossings=100)


def test_outline_is_rounded_and_custom_fills_are_flagged(ng):
    meta, _ = ng.trace.fill_js(json.dumps({"vertices": [[2.04, 3.06], [2.01, 13.33], [10.47, 13.0], [10, 3]]}))
    meta = json.loads(meta)
    assert all(abs(c * 10 - round(c * 10)) < 1e-6 for v in meta["vertices"] for c in v)
    assert meta["custom_fill"] is False
    # filling the stored (rounded) outline again gives the same voxels: what a shared link does
    v = np.asarray(meta["vertices"])
    a = ng.trace.fill([[2.04, 3.06], [2.01, 13.33], [10.47, 13.0], [10, 3]])
    b = ng.trace.fill(v)
    assert a[:2] == b[:2] and np.array_equal(a[2], b[2])
    default = ng.trace.fill
    ng.trace.fill = lambda v, shape=None, spacing=(1, 1), simplify_um=0, smooth=0: default(v, shape, spacing, simplify_um, smooth)
    assert json.loads(ng.trace.fill_js(json.dumps({"vertices": [[0, 0], [0, 9], [9, 9]]}))[0])["custom_fill"] is True


def test_erase_outlines_are_not_burned_as_their_class(ng):
    sq = [[5, 5], [5, 25], [25, 25], [25, 5]]
    doc = ng.trace.document(VOLUME, [stroke(ng, "regions", 5, "add", sq), stroke(ng, "regions", 5, "subtract", [[10, 10], [10, 15], [15, 15], [15, 10]])])
    painted = doc.label_sets["regions"].labels.get().copy()
    ids = sorted(doc.annotations)
    assert doc.annotations[ids[1]].properties["mode"] == "subtract"
    # re-burning every outline in order with the label library reproduces the painted voxels (the erase erases)
    doc.erase("regions", None)
    for a in ids:
        doc.rasterize_annotation(a, "regions")
    assert np.array_equal(doc.label_sets["regions"].labels.get(), painted) and int((painted[4] == 5).sum()) == 400 - 25
    bad = json.loads(L.canonical_json(doc.to_dict()))
    bad["annotations"][0]["properties"]["mode"] = "paint"
    assert any("properties.mode" in e for e in L.validate(bad))


def test_reexport_of_a_loaded_document_keeps_it_untouched(ng):
    # a document from elsewhere: consensus provenance with derived_from, a cells instance set, a point, a box, a polyline,
    # and a polygon (ignore class) with its own id
    src = L.LabelDocument(L.VolumeRef.from_dict(VOLUME), doc_id="orig-doc")
    p1 = src.add_provenance("human", annotator="a1")
    p2 = src.add_provenance("human", annotator="a2")
    pc = src.add_provenance("consensus", annotator="adj", derived_from=[p1, p2], confidence=0.8)
    src.add_label_set("cells", "cells")
    m = np.zeros((1, 6, 6), bool); m[0, 1:4, 1:4] = True
    src.add_instance("cells", (slice(2, 3), slice(10, 16), slice(10, 16)), "nucleus_soma", pc, mask=m)
    src.add_label_set("regions", "regions")
    src.paint("regions", (slice(6, 7), slice(0, 10), slice(0, 10)), "white_matter", p1)
    src.add_annotation("point", "nucleus_soma", pc, {"position_um": [15.0, 40.0, 40.0]}, ann_id="pt-7")
    src.add_annotation("box", "ignore", p2, {"min_um": [3, 3, 3], "max_um": [9, 30, 30]}, ann_id="bx-1")
    src.add_annotation("polyline", "vessel_segment", p1, {"points_um": [[3, 3, 3], [3, 9, 9]], "radius_um": 2}, ann_id="pl-2")
    src.add_annotation("polygon", "ignore", p2, {"plane": {"axis": "z", "position_um": 27.0}, "vertices_um": [[10, 10], [10, 40], [40, 40]]}, ann_id="pg-9", label_set="regions")
    text = L.canonical_json(src.to_dict())
    before = json.loads(text)
    # the viewer loads it (display only) and adds one traced stroke, then exports
    vol, blocks, outlines = ng.trace.load(before)
    assert [o["id"] for o in outlines] == ["pg-9"] and outlines[0]["prov"]["annotator"] == "a2"
    new = stroke(ng, "regions", 5, "add", [[20, 20], [20, 30], [30, 30], [30, 20]], index=4)
    out = json.loads(ng.trace.document_js(json.dumps(vol), json.dumps([{**{k: v for k, v in new.items() if k != "data"}, "offset": 0,
                                                                          "length": int(new["data"].size)}]), new["data"].tobytes(), "tracer", "ignored", text))
    assert L.validate(out) == [] and out["doc_id"] == "orig-doc"
    # every original provenance record, annotation (id, class, prov, geometry) and the instance set pass through unchanged
    assert out["provenance"][:3] == before["provenance"] and out["provenance"][2]["derived_from"] == [p1, p2]
    assert out["provenance"][3]["source"] == "human" and out["provenance"][3]["tool"] == "allineate.trace"
    old_anns = {a["id"]: a for a in before["annotations"]}
    assert all(old_anns[k] == a for a in out["annotations"] if (k := a["id"]) in old_anns) and len(out["annotations"]) == len(old_anns) + 1
    assert out["label_sets"]["cells"] == before["label_sets"]["cells"]
    back = L.LabelDocument.from_dict(out)
    assert back.label_sets["regions"].labels.counts() == {5: 100, 6: 100}
    assert int(back.label_sets["regions"].prov.get()[6].max()) == p1          # the loaded voxels keep their provenance


def test_reexport_of_a_1_2_document_keeps_its_consensus_as_truth(ng):
    # label schema 1.3.0 (#25): a consensus record is truth only when its params.status is "accepted". A 1.2 document
    # from elsewhere, loaded and re-exported by the viewer, is written as 1.3.0, and its consensus voxels stay truth
    src = L.LabelDocument(L.VolumeRef.from_dict(VOLUME), doc_id="doc-1-2")
    p1 = src.add_provenance("human", annotator="a1")
    pc = src.add_provenance("consensus", annotator="adj", derived_from=[p1])
    src.add_label_set("regions", "regions")
    src.paint("regions", (slice(6, 7), slice(0, 10), slice(0, 10)), "white_matter", pc)
    before = {**json.loads(L.canonical_json(src.to_dict())), "schema_version": "1.2.0"}
    vol, _, _ = ng.trace.load(before)
    new = stroke(ng, "regions", 5, "add", [[20, 20], [20, 30], [30, 30], [30, 20]], index=4)
    out = json.loads(ng.trace.document_js(json.dumps(vol), json.dumps([{**{k: v for k, v in new.items() if k != "data"}, "offset": 0,
                                                                          "length": int(new["data"].size)}]), new["data"].tobytes(), "tracer", "ignored",
                                          json.dumps(before)))
    assert out["schema_version"] == L.SCHEMA_VERSION and L.validate(out) == []
    assert out["provenance"][pc - 1]["params"] == {"status": "accepted", "legacy_1_2": {}}
    ev = L.evaluation_labels(L.LabelDocument.from_dict(out), "regions", strict=True)
    assert int((ev[6] == L.class_id("white_matter")).sum()) == 100 and int((ev[4] == L.class_id("cortex")).sum()) == 100


# ---- vector shapes bound to a plane (issue #145): open lines, click-placed polygons, freehand regions
def shape(ng, task, cls, kind, verts, index=4, axis="z", fill=True, mode="add", sid=None):
    closed = kind != "line"
    sh = {"id": sid or f"s{kind}{axis}{index}", "kind": kind, "closed": closed, "fill": closed and fill, "mode": mode, "cls": cls,
          "label": {"source": "list", "list": task, "text": L.CLASS_BY_ID[cls].name, "class": cls}, "axis": axis, "index": index,
          "level": 1, "vertices": [list(map(float, v)) for v in verts], "author": "tester", "created": "2026-12-20T12:00:00.000Z"}
    if closed and fill:
        r0, c0, m, poly = ng.trace.fill(np.asarray(verts, float), None)
        h, w = m.shape
        box = {"z": [index, r0, c0, 1, h, w], "y": [r0, index, c0, h, 1, w], "x": [r0, c0, index, h, w, 1]}[axis]
        return {"task": task, "box": box, "data": m.reshape(-1), "fill": cls if mode == "add" else 0, "shape": sh}
    return {"task": task, "box": [0, 0, 0, 0, 0, 0], "data": np.zeros(0, np.uint8), "fill": None, "shape": sh}


def test_shapes_export_and_load_identically(ng):
    edits = [shape(ng, "regions", 5, "line", [[2, 3], [8.5, 9.1], [12, 4]]),
             shape(ng, "regions", 6, "polygon", [[1, 10], [1, 20], [8, 15]], index=3, axis="y"),
             shape(ng, "regions", 5, "freehand", [[2, 20], [2, 30], [8, 30], [8, 20]], index=5, axis="x"),
             shape(ng, "regions", 6, "polygon", [[1, 1], [1, 6], [6, 6]], index=6, fill=False)]
    doc = ng.trace.document(VOLUME, edits, annotator="tester")
    d = json.loads(L.canonical_json(doc.to_dict()))
    assert d["schema_version"] == L.SCHEMA_VERSION and L.validate(d) == []
    back = L.LabelDocument.from_dict(d)
    a = {x.id: x for x in back.annotations.values()}
    assert sorted(a) == sorted(e["shape"]["id"] for e in edits)               # the shape ids are the annotation ids
    line = a["slinez4"]
    assert line.type == "polyline" and line.geometry["plane"] == {"axis": "z", "position_um": 3.0 + 4 * 6.0}
    assert all(p[0] == 27.0 for p in line.geometry["points_um"]) and line.properties["kind"] == "line" and line.properties["fill"] is False
    assert line.label == {"source": "list", "list": "regions", "text": "cortex", "class": 5} and line.author == "tester"
    assert a["spolygonz6"].properties["fill"] is False and a["spolygony3"].properties["fill"] is True
    # only the filled shapes wrote voxels, each on its own plane
    lab = back.label_sets["regions"].labels.get()
    assert set(np.nonzero(lab == 6)[1].tolist()) == {3} and set(np.nonzero(lab == 5)[2].tolist()) == {5}
    rest = lab.copy(); rest[:, 3, :] = 0; rest[:, :, 5] = 0
    assert not rest.any() and int((lab > 0).sum()) == edits[1]["data"].sum() + edits[2]["data"].sum()   # line, unfilled polygon: none
    vol, blocks, outlines = ng.trace.load(d)
    got = {o["id"]: o for o in outlines}
    for e in edits:
        s, o = e["shape"], got[e["shape"]["id"]]
        assert (o["kind"], o["axis"], o["index"], o["cls"], o["mode"], o["fill"], o["author"], o["created"], o["label"]) == \
            (s["kind"], s["axis"], s["index"], s["cls"], s["mode"], s["fill"], s["author"], s["created"], s["label"])
        assert o["vertices"] == s["vertices"] if s["kind"] != "freehand" else np.allclose(o["vertices"], s["vertices"])


def test_an_outline_without_a_fill_marks_nothing_in_python_either(ng):
    # the page writes no voxels for a closed shape with fill off; burned into labels again, in a merge or as coverage,
    # hwseg reads the exported polygon the same way: no voxels, no object, no coverage
    from hwseg import merge as M
    edits = [shape(ng, "regions", 6, "polygon", [[1, 1], [1, 6], [6, 6], [6, 1]], index=6, fill=False, sid="outline"),
             shape(ng, "regions", 6, "polygon", [[10, 10], [10, 16], [16, 16]], index=6, sid="filled")]
    doc = L.LabelDocument.from_dict(json.loads(L.canonical_json(ng.trace.document(VOLUME, edits, annotator="t").to_dict())))
    page = doc.label_sets["regions"].labels.get()
    assert int((page > 0).sum()) == int(edits[1]["data"].sum()) > 0                 # the page: the filled shape alone
    doc.erase("regions", (slice(None),) * 3)
    assert doc.rasterize_annotation("outline", "regions") == 0
    assert doc.rasterize_annotation("filled", "regions") > 0
    objs = M.objects_from_document(doc, "regions", "t")
    assert all(o.id != "outline" for o in objs) and any(o.id == "filled" for o in objs)
    doc.annotations["outline"].properties.update(complete=True)
    doc.annotations["outline"].cls = L.class_id("background")
    assert not M.is_coverage_annotation(doc.annotations["outline"], doc)


def test_an_outline_from_another_tool_loads_as_an_outline(ng):
    # fill false means an outline alone for any polygon in hwseg.labels; the page shows it that way too
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    p = doc.add_provenance("human", annotator="a", date="2026-12-24T10:00:00Z", tool="x")
    org = float(VOLUME["origin_um"][0])
    for aid, props in (("plain", {"fill": False}), ("other", {"fill": "no"}), ("none", {})):
        doc.add_annotation("polygon", "cortex", p, {"plane": {"axis": "z", "position_um": org},
                                                    "vertices_um": [[3.0, 3.0], [3.0, 30.0], [30.0, 30.0]]}, ann_id=aid, properties=props)
    _, _, outlines = ng.trace.load(doc.to_dict())
    assert {o["id"]: o["fill"] for o in outlines} == {"plain": False, "other": True, "none": True}


@pytest.mark.parametrize("dz", [0.0043, 0.0002, 1.0])
def test_a_line_lies_on_its_plane_however_thin(ng, dz):
    vol = {**VOLUME, "voxel_size_um": [dz, 0.0043, 0.0043], "origin_um": [dz / 2, 0.00215, 0.00215]}
    for axis in ("z", "x"):
        doc = ng.trace.document(vol, [shape(ng, "regions", 5, "line", [[2, 3], [4, 9]], index=3, axis=axis)], annotator="t")
        d = json.loads(L.canonical_json(doc.to_dict()))
        assert L.validate(d) == []
        _, _, (o,) = ng.trace.load(d)
        assert o["index"] == 3 and np.allclose(o["vertices"], [[2, 3], [4, 9]], atol=0.05 if dz > 0.004 else 0.5)


def test_older_documents_and_strokes_still_load(ng):
    # an edit with the first slice's `stroke` exports as a filled freehand polygon; a 1.0.0 document without kind, label,
    # author or created loads with defaults (filled freehand region, label from the class and the label set's list)
    edits = [stroke(ng, "regions", 5, "add", [[5, 5], [5, 25], [25, 25], [25, 5]])]
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, edits, annotator="old").to_dict()))
    (ann,) = d["annotations"]
    assert ann["type"] == "polygon" and ann["properties"]["kind"] == "freehand" and ann["properties"]["fill"] is True
    for k in ("label", "author", "created"):
        ann.pop(k, None)
    ann["properties"] = {"mode": "add", "tool": "trace", "level": 1}
    d["schema_version"] = "1.0.0"
    assert L.validate(d) == []
    _, _, (o,) = ng.trace.load(d)
    assert o["kind"] == "freehand" and o["fill"] is True and o["author"] == "old" and o["created"] == ""
    assert o["label"] == {"source": "list", "list": "regions", "text": "cortex", "class": 5}


def test_shape_annotations_are_validated(ng):
    doc = ng.trace.document(VOLUME, [shape(ng, "regions", 5, "line", [[2, 3], [8, 9]])])
    d = json.loads(L.canonical_json(doc.to_dict()))
    good = d["annotations"][0]
    bad = [({"label": {"source": "guess", "text": "x"}}, "label.source"), ({"label": {"source": "list", "text": "x"}}, "label.list"),
           ({"label": {"source": "ontology", "text": "cortex"}}, "label.term"), ({"label": {"source": "text", "text": ""}}, "label.text"),
           ({"label": {"source": "text", "text": "x", "class": 3.5}}, "label.class"), ({"author": ""}, ".author"),
           ({"properties": {**good["properties"], "kind": "polygon"}}, "properties.kind"),
           ({"properties": {**good["properties"], "fill": 1}}, "properties.fill"),
           ({"geometry": {**good["geometry"], "points_um": [[1.0, 2.0, 3.0], [27.0, 2.0, 3.0]]}}, "lie on the plane")]
    for change, msg in bad:
        e = L.validate({**d, "annotations": [{**good, **change}]})
        assert any(msg in x for x in e), (change, e)
    # an ontology label (#148) and a free-text one are valid; unknown annotation keys of a newer minor version survive
    ok = {**good, "label": {"source": "ontology", "text": "cortex", "term": "UBERON:0001851", "ontology": "uberon", "version": "2026-01-01",
                            "iri": "http://purl.obolibrary.org/obo/UBERON_0001851"},
          "future_key": {"a": 1}}
    d2 = {**d, "annotations": [ok]}
    assert L.validate(d2) == []
    assert L.LabelDocument.from_dict(d2).to_dict()["annotations"][0]["future_key"] == {"a": 1}


def test_valid_1_0_documents_stay_valid(ng):
    # in 1.0 properties were free-form and unknown annotation keys were ignored: a 1.0 document with a non-trace
    # kind, a non-boolean fill, stray author / label keys or a polyline plane is valid, loads, and re-exports as the current version
    edits = [shape(ng, "regions", 5, "line", [[2, 3], [8, 9]]), shape(ng, "regions", 6, "polygon", [[1, 10], [1, 20], [8, 15]])]
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, edits).to_dict()))
    line, poly = d["annotations"]
    d["schema_version"] = "1.0.0"
    vessel = {"id": "v1", "type": "polyline", "class": line["class"], "prov": line["prov"], "label_set": "regions",
              "geometry": {"points_um": [[1.0, 2.0, 3.0], [27.0, 2.0, 3.0]], "plane": {"axis": "z", "position_um": "mid"}},
              "properties": {"kind": "vessel", "fill": "yes", "tool": "vesselseg"}, "author": 7, "label": "artery"}
    odd_trace = {**poly, "id": "t1", "properties": {**poly["properties"], "kind": "vessel", "fill": 1},
                 "label": {"source": "list", "text": "x"}, "created": ""}
    off_plane = {**line, "id": "t2", "geometry": {**line["geometry"], "points_um": [[1.0, 2.0, 3.0], [27.0, 2.0, 3.0]]}}
    d["annotations"] = [vessel, odd_trace, off_plane, line, poly]
    assert L.validate(d) == []
    doc = L.LabelDocument.from_dict(d)
    out = json.loads(L.canonical_json(doc.to_dict()))
    assert out["schema_version"] == L.SCHEMA_VERSION and L.validate(out) == []
    a = {x["id"]: x for x in out["annotations"]}
    # the fields 1.1.0 gives a meaning to and that break its rules are kept, unchanged, under legacy_1_0
    assert a["v1"]["legacy_1_0"] == {"author": 7, "label": "artery", "geometry": {"plane": {"axis": "z", "position_um": "mid"}}}
    assert a["v1"]["properties"] == {"kind": "vessel", "fill": "yes", "tool": "vesselseg"}   # not a traced shape: untouched
    assert a["t1"]["legacy_1_0"] == {"label": {"source": "list", "text": "x"}, "created": "", "properties": {"kind": "vessel", "fill": 1}}
    assert "kind" not in a["t1"]["properties"] and "plane" not in a["t2"]["geometry"]
    assert a[line["id"]] == line and a[poly["id"]] == poly                   # valid 1.1 fields pass through
    # the browser load copes with all of them: only traced lines are outlines, bad labels fall back to valid ones
    _, _, outlines = ng.trace.load(d)
    got = {o["id"]: o for o in outlines}
    assert "v1" not in got and got["t1"]["kind"] == "freehand" and got["t1"]["fill"] is True
    assert got["t1"]["label"] == {"source": "list", "list": "regions", "text": L.CLASS_BY_ID[6].name, "class": 6}
    # a 1.1.0 document is held to the new rules
    d["schema_version"] = "1.1.0"
    assert any("label" in x for x in L.validate(d))


def test_plane_tolerance_follows_the_voxel_size(ng):
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, [shape(ng, "regions", 5, "line", [[2, 3], [8, 9]])]).to_dict()))
    (line,) = d["annotations"]
    z = line["geometry"]["plane"]["position_um"]
    for dz, ok in ((0.05, True), (0.5, False)):                              # voxel 6 um along z: tolerance 0.06 um
        pts = [[z + dz, *p[1:]] if i == 0 else p for i, p in enumerate(line["geometry"]["points_um"])]
        e = L.validate({**d, "annotations": [{**line, "geometry": {**line["geometry"], "points_um": pts}}]})
        assert (e == []) == ok, (dz, e)


def test_labels_that_would_break_export_fall_back(ng):
    # a label from a link that the schema cannot hold does not fail the export; a polygon with no label set loads
    # with a label that re-exports
    bad = shape(ng, "regions", 5, "polygon", [[1, 10], [1, 20], [8, 15]])
    bad["shape"]["label"] = {"source": "guess", "text": "cortex", "class": "five"}
    nolist = shape(ng, "regions", 6, "line", [[2, 3], [8, 9]])
    nolist["shape"].update(author=3, created=None)
    doc = ng.trace.document(VOLUME, [bad, nolist])
    d = json.loads(L.canonical_json(doc.to_dict()))
    assert L.validate(d) == []
    a = {x["id"]: x for x in d["annotations"]}
    assert a[bad["shape"]["id"]]["label"] == {"source": "list", "list": "regions", "text": "cortex", "class": 5}
    assert "author" not in a[nolist["shape"]["id"]]
    for x in d["annotations"]:
        x.pop("label_set", None); x.pop("label", None)
    _, _, outlines = ng.trace.load(d)
    assert {o["label"]["source"] for o in outlines} == {"text"}
    again = ng.trace.document(VOLUME, [{"task": "regions", "box": [0] * 6, "data": np.zeros(0, np.uint8), "fill": None,
                                        "shape": {**o, "closed": o["kind"] != "line", "fill": False, "level": 1}} for o in outlines])
    assert L.validate(json.loads(L.canonical_json(again.to_dict()))) == []


ONTO = {"source": "ontology", "text": "cerebral cortex", "term": "UBERON:0000956", "iri": "http://purl.obolibrary.org/obo/UBERON_0000956",
        "ontology": "uberon", "version": "2026-11-05", "class": 5}


def test_label_sources_export_with_curies(ng):
    # one shape per label source (#148): a list label, an ontology term and free text; the export carries the CURIE and
    # IRI, validates as 1.2.0 (and as the current 1.3.0), and loads back with the labels unchanged
    edits = [shape(ng, "regions", 5, "polygon", [[1, 10], [1, 20], [8, 15]], sid="slist"),
             shape(ng, "regions", 5, "polygon", [[11, 10], [11, 20], [18, 15]], sid="sonto"),
             shape(ng, "regions", 6, "line", [[2, 3], [8, 9]], sid="stext")]
    edits[1]["shape"]["label"] = ONTO
    edits[2]["shape"]["label"] = {"source": "text", "text": "odd streak", "class": 6}
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, edits).to_dict()))
    assert d["schema_version"] == L.SCHEMA_VERSION and L.validate(d) == [] and L.validate({**d, "schema_version": "1.2.0"}) == []
    labels = [a["label"] for a in d["annotations"]]
    assert [x["source"] for x in labels] == ["list", "ontology", "text"]
    assert labels[1] == ONTO and "UBERON:0000956" in L.canonical_json(d)
    _, _, outlines = ng.trace.load(d)
    assert [o["label"] for o in outlines] == labels
    assert [L.label_key(x) for x in labels] == ["list:regions:cortex", "term:UBERON:0000956", "text:odd streak"]
    assert L.label_key(None) is None and L.label_key({"source": "text"}) is None


def test_label_records_1_2_rules_and_1_1_documents(ng):
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, [shape(ng, "regions", 5, "line", [[2, 3], [8, 9]])]).to_dict()))
    (good,) = d["annotations"]
    bad = [({**ONTO, "term": "UBERON 0000956"}, "CURIE"), ({**ONTO, "iri": "javascript:alert(1)"}, "http(s) IRI"),
           ({k: v for k, v in ONTO.items() if k != "iri"}, "label.iri"), ({k: v for k, v in ONTO.items() if k != "ontology"}, "label.ontology"),
           ({**ONTO, "text": "x" * 257}, "at most 256"), ({"source": "text", "text": "x", "term": "no curie"}, "CURIE"),
           ({**ONTO, "term": ONTO["term"] + "\n"}, "CURIE"), ({**ONTO, "iri": ONTO["iri"] + "\n"}, "http(s) IRI")]   # "$" alone would let a trailing newline through
    for lab, msg in bad:
        e = L.validate({**d, "annotations": [{**good, "label": lab}]})
        assert any(msg in x for x in e), (lab, e)
    # a 1.1.0 document is read as 1.1 was written: an ontology label without IRI or ontology, a term that is not a CURIE
    old = {**d, "schema_version": "1.1.0", "annotations": [{**good, "label": {"source": "ontology", "text": "cortex", "term": "cortex-term"}},
                                                           {**good, "id": "ok", "label": ONTO}]}
    assert L.validate(old) == []
    out = json.loads(L.canonical_json(L.LabelDocument.from_dict(old).to_dict()))
    assert out["schema_version"] == L.SCHEMA_VERSION and L.validate(out) == []
    a = {x["id"]: x for x in out["annotations"]}
    # the label 1.2.0 refuses is kept, unchanged, under legacy_1_1; a valid one passes through
    assert a[good["id"]]["legacy_1_1"] == {"label": {"source": "ontology", "text": "cortex", "term": "cortex-term"}} and "label" not in a[good["id"]]
    assert a["ok"]["label"] == ONTO and "legacy_1_1" not in a["ok"]
    # the browser load falls back to the class's list label for the refused one
    _, _, outlines = ng.trace.load(old)
    assert {o["id"]: o["label"]["source"] for o in outlines} == {good["id"]: "list", "ok": "ontology"}
    # the same document marked 1.2.0 is held to the new rules
    assert any("label.iri" in x for x in L.validate({**old, "schema_version": "1.2.0"}))


def test_the_page_reads_holes_and_pieces(ng):
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    p = doc.add_provenance("human", annotator="a", date="2026-12-24T10:00:00Z", tool="x")
    vs, org = np.asarray(doc.volume.voxel_size_um), np.asarray(doc.volume.origin_um)
    um = lambda ring: (np.asarray(ring, float) * vs[1:] + org[1:]).tolist()                       # noqa: E731
    rings = [[[1, 1], [1, 9], [9, 9], [9, 1]], [[3, 3], [3, 5], [5, 5], [5, 3]], [[1, 12], [1, 14], [4, 14]]]
    doc.add_annotation("polygon", "cortex", p, {"plane": {"axis": "z", "position_um": float(org[0])}, "vertices_um": um(rings[0]), "rings_um": [um(r) for r in rings[1:]]}, ann_id="r")
    _, _, outlines = ng.trace.load(doc.to_dict())
    assert np.allclose(outlines[0]["vertices"], rings[0], atol=1e-3) and all(np.allclose(a, b, atol=1e-3) for a, b in zip(outlines[0]["rings"], rings[1:], strict=True))


def test_outline_colors_round_trip(ng):
    # the regions list (#149) recolors outlines: the color travels as properties.color of a traced shape and loads back;
    # anything but #rrggbb is not written
    a = shape(ng, "regions", 5, "polygon", [[1, 10], [1, 20], [8, 15]], sid="sred")
    a["shape"]["color"] = "#FF0000"
    b = shape(ng, "regions", 5, "line", [[2, 3], [8, 9]], sid="sbad")
    b["shape"]["color"] = "red; x"
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, [a, b]).to_dict()))
    assert L.validate(d) == []
    props = {x["id"]: x["properties"] for x in d["annotations"]}
    assert props["sred"]["color"] == "#ff0000" and "color" not in props["sbad"]
    _, _, outlines = ng.trace.load(d)
    got = {o["id"]: o for o in outlines}
    assert got["sred"]["color"] == "#ff0000" and "color" not in got["sbad"]


def test_a_label_file_with_half_a_character_in_a_text_loads_and_exports(ng):
    """Half a character (a lone surrogate, "\\ud83d" in JSON) in a text of a label file: the page loads the file, its
    version holds, and the export writes the text back as that escape (hwseg.labels.json_text, issue #261)."""
    d = json.loads((pathlib.Path(__file__).resolve().parent / "fixtures" / "project" / "labels-small.json").read_text())
    d["provenance"][0]["notes"] = "half \ud83d of an emoji"
    d["version"]["content_hash"] = L.stored_hash(d)
    text = json.dumps(d)
    vol, blocks, outlines = ng.trace.load(json.loads(text))
    assert blocks and outlines
    out = ng.trace.document_js(json.dumps(vol), "[]", b"", "tracer", None, text)
    assert '"notes": "half \\ud83d of an emoji"' in out and out.encode()
    back = L.LabelDocument.from_dict(json.loads(out))
    assert back.to_dict()["provenance"][0]["notes"] == "half \ud83d of an emoji" and back.version == d["version"]
