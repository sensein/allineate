"""Freehand tracing (issue #21): the fill, outline and label-schema export / import in packages/app/site/py/ng_prelude.py (`ng.trace`,
`ng.util.fill_polygon`). The viewer calls these through Pyodide; here they run in CPython against a stub `js` module."""
import base64
import hashlib
import json
import pathlib
import re
import sys
import tracemalloc
import types
import zlib

import numpy as np
import pytest

from allineate import labels as L

ROOT = pathlib.Path(__file__).resolve().parents[1] / "packages" / "app" / "site" / "py"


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


def composed(vol, blocks, outlines, task):
    """What the page shows of label set `task` after a load: the blocks, then each shape's own voxels in order (#254)."""
    got = np.zeros(vol["shape"], np.uint8)
    for b in blocks:
        if b["task"] == task:
            z0, y0, x0, nz, ny, nx = b["box"]
            sub = got[z0:z0 + nz, y0:y0 + ny, x0:x0 + nx]
            sub[b["data"] > 0] = b["data"][b["data"] > 0]
    for o in outlines:
        if o["task"] == task and "mask" in o:
            z0, y0, x0, nz, ny, nx = o["mask"]["box"]
            got[z0:z0 + nz, y0:y0 + ny, x0:x0 + nx][o["mask"]["data"].reshape(nz, ny, nx) > 0] = o["cls"] if o["mode"] == "add" else 0
    return got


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
    # the stored outline rasterizes (allineate.labels) to exactly the stroke's voxels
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
    got = composed(vol, blocks, outlines, "layers")
    assert int((got == 9).sum()) == 17 * 27 and got[4, 3, 3] == 9 and got[5].sum() == 0
    (o,) = outlines
    assert o["axis"] == "z" and o["index"] == 4 and o["cls"] == 9 and np.allclose(o["vertices"][0], [3, 3])
    assert not blocks and o["mask"]["box"][0] == 4 and "fixed" not in o   # the stroke's voxels are its own (#254)
    assert o["prov"]["source"] == "human" and o["prov"]["tool"] == "allineate.trace"
    # re-exporting what was loaded (the shape's voxels with its provenance) gives the same labels
    again = ng.trace.document(vol, [{"task": "layers", "box": o["mask"]["box"], "data": o["mask"]["data"].reshape(-1), "fill": o["cls"], "prov": o["prov"]}])
    assert np.array_equal(again.label_sets["layers"].labels.get(), L.LabelDocument.from_dict(d).label_sets["layers"].labels.get())
    # a project file (issue #22) carrying the labels loads the same way
    proj = L.to_project(L.LabelDocument.from_dict(d))
    meta, data = ng.trace.load_js(json.dumps(proj))
    meta = json.loads(meta)
    assert sum(b["length"] for b in meta["blocks"]) + sum(o["mask"]["length"] for o in meta["outlines"]) == data.size
    assert len(meta["outlines"]) == 1 and meta["outlines"][0]["mask"]["offset"] == sum(b["length"] for b in meta["blocks"])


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
    # review of #89: the page's cap on decoded label bytes is 256 MiB (allineate allows 2 GiB offline); a large file within it
    # still loads: 48 x 1024 x 1024 voxels, 144 MiB decoded, from a file of a few hundred KB
    d = dense_doc((48, 1024, 1024))
    n = 48 * 1024 * 1024
    assert len(json.dumps(d)) < 1 << 20 and L.limit_errors(d, {"label_bytes": ng.trace.PAGE_LABEL_BYTES}) == []
    _, blocks, outlines = ng.trace.load(d)
    assert len(blocks) == 48 and sum(b["data"].size for b in blocks) == n and not outlines
    assert all(int(b["data"].min()) == L.class_id("cortex") for b in blocks)


def test_the_page_refuses_a_label_file_over_its_cap_before_decoding(ng):
    # 96 x 1024 x 1024 voxels decode to 288 MiB: within allineate's offline cap (2 GiB), over the page's (256 MiB)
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


def test_a_shape_on_a_tilted_plane_is_kept_with_its_voxels_and_not_shown(ng):
    # label schema 1.6.0 (#461): the page cannot show such a shape yet. A file with one opens, and saving keeps it
    src = L.LabelDocument(L.VolumeRef.from_dict(VOLUME), doc_id="tilted")
    p = src.add_provenance("human", annotator="a1")
    src.add_label_set("regions", "regions")
    c, s = np.cos(0.3), np.sin(0.3)
    tilted = {"plane": {"point_um": [30.0, 60.0, 75.0], "a": [s, c, 0.0], "b": [0.0, 0.0, 1.0]},
              "vertices_um": [[-30, -40], [-30, 40], [30, 40], [30, -40]]}
    src.add_annotation("polygon", "cortex", p, tilted, ann_id="lean", label_set="regions", created="2026-12-28T00:00:00Z")
    src.add_annotation("polygon", "white_matter", p, {"plane": {"axis": "z", "position_um": 57.0}, "vertices_um": [[3, 3], [3, 30], [30, 30]]},
                       ann_id="flat", label_set="regions", created="2026-12-28T00:00:01Z")
    for a in ("lean", "flat"):
        src.rasterize_annotation(a, "regions")
    before = json.loads(L.canonical_json(src.to_dict()))
    vol, blocks, outlines = ng.trace.load(before)
    assert [o["id"] for o in outlines] == ["flat"] and any((b["data"] == L.class_id("cortex")).any() for b in blocks)
    new = stroke(ng, "regions", 5, "add", [[20, 20], [20, 30], [30, 30], [30, 20]], index=1)
    out = json.loads(ng.trace.document_js(json.dumps(vol), json.dumps([{**{k: v for k, v in new.items() if k != "data"}, "offset": 0,
                                                                          "length": int(new["data"].size)}]), new["data"].tobytes(), "tracer", "ignored", json.dumps(before)))
    assert out["schema_version"] == "1.6.0" and L.validate(out) == [] and len(out["annotations"]) == 3
    assert next(a for a in out["annotations"] if a["id"] == "lean") == next(a for a in before["annotations"] if a["id"] == "lean")
    was, now = (L.LabelDocument.from_dict(d).label_sets["regions"].labels.get() for d in (before, out))
    was[1, 20:30, 20:30] = now[1, 20:30, 20:30]
    assert np.array_equal(was, now)


def test_shapes_on_a_picture_that_is_cut_at_an_angle_are_filled_saved_opened_and_changed(ng):
    # the MRI beside the stains (#461): its document has tilted planes, and `tilted` says that its shapes are shown
    vol = {"shape": [40, 50, 60], "voxel_size_um": [120.0, 120.0, 120.0], "origin_um": [-1000.0, 500.0, -200.0], "level": 0, "asset": "mri"}
    c, s = np.cos(0.4), np.sin(0.4)
    plane = {"point_um": [900.0, 3000.0, 3000.0], "a": [s, c, 0.0], "b": [0.0, 0.0, 1.0]}

    def shape(sid, vertices, cls=5, kind="polygon", created="2026-12-28T00:00:00Z"):
        st = {"id": sid, "kind": kind, "closed": kind != "line", "fill": kind != "line", "mode": "add", "cls": cls, "axis": "z", "index": 0,
              "level": 0, "vertices": vertices, "plane": plane, "author": "a1", "created": created, "label": {"text": "cortex", "source": "text", "class": cls}}
        if kind == "line":
            return {"task": "regions", "box": [0] * 6, "fill": None, "offset": 0, "length": 0, "shape": st}, b""
        meta, m = ng.trace.fill_tilted_js(json.dumps({"vertices": vertices, "plane": plane, "volume": vol}))
        meta = json.loads(meta)
        st["vertices"] = meta["vertices"]
        return {"task": "regions", "box": meta["box"], "fill": cls, "length": int(m.size), "shape": st}, m.tobytes()

    def save(items, base=None, **extra):
        data, edits = b"", []
        for (e, m) in items:
            edits.append({**e, "offset": len(data)}); data += m
        return ng.trace.document_js(json.dumps(vol), json.dumps(edits), data, "a1", "d", base, tilted=True)
    one, two = shape("one", [[-600, -700], [-600, 700], [600, 700], [600, -700]]), shape("two", [[300, 100], [300, 1500], [1200, 1500], [1200, 100]], 6, created="2026-12-28T00:00:01Z")
    text = save([one, two, shape("line", [[-900.0, -900.0], [100.0, 900.0]], kind="line", created="2026-12-28T00:00:02Z")])
    d = json.loads(text)
    assert d["schema_version"] == "1.6.0" and L.validate(d) == []
    doc = L.LabelDocument.from_dict(d)
    want = np.zeros(vol["shape"], np.uint8)
    for sid in ("one", "two"):
        m, region = L.annotation_mask(doc.annotations[sid], doc.volume)
        want[region][m] = doc.annotations[sid].cls
    assert np.array_equal(doc.label_sets["regions"].labels.get(), want) and len(np.unique(np.argwhere(want == 5)[:, 0])) > 3
    meta, raw = ng.trace.load_js(text, True)
    got = {o["id"]: o for o in json.loads(meta)["outlines"]}
    assert set(got) == {"one", "two", "line"} and all(o["plane"] == plane and "fixed" not in o for o in got.values())
    assert got["one"]["vertices"] == one[0]["shape"]["vertices"] and np.allclose(got["line"]["vertices"], [[-900, -900], [100, 900]], atol=1e-3)
    assert got["one"]["mask"]["box"] == one[0]["box"] and raw[got["one"]["mask"]["offset"]:][:one[0]["length"]].tobytes() == one[1]
    # the first one gets smaller: its voxels go, and the other one stays as it was
    e, m = shape("one", [[-600, -700], [-600, 0], [0, 0], [0, -700]])
    e.update(base_shape="one", edited=True)
    e["shape"]["label"] = got["one"]["label"]
    again = L.LabelDocument.from_dict(json.loads(save([(e, m)], text)))
    now = np.zeros(vol["shape"], np.uint8)
    for sid in ("one", "two"):
        k, region = L.annotation_mask(again.annotations[sid], again.volume)
        now[region][k] = again.annotations[sid].cls
    assert np.array_equal(again.label_sets["regions"].labels.get(), now) and (now == 5).sum() < (want == 5).sum()
    # another image does not show them
    assert json.loads(ng.trace.load_js(text)[0])["outlines"] == []


def test_large_shapes_at_an_angle_stay_editable_and_a_file_with_too_many_still_opens(ng, monkeypatch):
    # the box around a tilted shape is mostly empty (#461): the work is what the fill looks at, and the boxes have a limit of their own
    vol = {"shape": [320, 320, 320], "voxel_size_um": [100.0] * 3, "origin_um": [0.0] * 3, "level": 0, "asset": "mri"}
    r, data, edits, boxes = 0.5 ** 0.5, b"", [], 0
    for i in range(3):
        plane = {"point_um": [16000.0 + 500 * i, 16000.0, 16000.0], "a": [r, r, 0.0], "b": [0.0, 0.0, 1.0]}
        meta, m = ng.trace.fill_tilted_js(json.dumps({"vertices": [[-20000, -14500], [-20000, 14500], [20000, 14500], [20000, -14500]], "plane": plane, "volume": vol}))
        meta = json.loads(meta)
        st = {"id": f"s{i}", "kind": "polygon", "closed": True, "fill": True, "mode": "add", "cls": 5, "axis": "z", "index": 0, "level": 0, "vertices": meta["vertices"],
              "plane": plane, "author": "a1", "created": f"2026-12-28T00:00:0{i}Z", "label": {"text": "cortex", "source": "text", "class": 5}}
        edits.append({"task": "regions", "box": meta["box"], "fill": 5, "offset": len(data), "length": int(m.size), "shape": st}); data += m.tobytes(); boxes += m.size
    assert boxes > ng.trace.SPLIT_VOXELS
    text = ng.trace.document_js(json.dumps(vol), json.dumps(edits), data, "a1", "d", None, tilted=True)

    def outlines():
        return json.loads(ng.trace.load_js(text, True)[0])["outlines"]
    assert [("mask" in o, "fixed" in o) for o in outlines()] == [(True, False)] * 3
    for name, low in (("PAGE_LABEL_BYTES", boxes + 1000), ("SPLIT_BOXES", boxes - 1)):      # too much to show, or too many boxes: it opens, and says why the shapes stay
        with monkeypatch.context() as k:
            k.setattr(ng.trace, name, low)
            assert ["too large" in o.get("fixed", "") for o in outlines()] == [True] * 3


def test_a_label_file_older_than_1_4_0_is_refused_before_anything_is_shown(ng):
    # the page does not open label files made before label schema 1.4.0 (#357): Load labels and a project file get the
    # reason, from allineate.labels, and nothing is loaded or written
    src = L.LabelDocument(L.VolumeRef.from_dict(VOLUME), doc_id="doc-1-2")
    p1 = src.add_provenance("human", annotator="a1")
    pc = src.add_provenance("consensus", annotator="adj", derived_from=[p1])
    src.add_label_set("regions", "regions")
    src.paint("regions", (slice(6, 7), slice(0, 10), slice(0, 10)), "white_matter", pc)
    now = json.loads(L.canonical_json(src.to_dict()))
    fixtures = pathlib.Path(__file__).resolve().parent / "fixtures" / "labels"
    older = [{**now, "schema_version": "1.3.0"}] + [json.loads((fixtures / f"legacy-{v}.json").read_text()) for v in ("1.0", "1.1", "1.2", "1.3")]
    for d in older:
        why = rf"earlier version of the label format \({re.escape(d['schema_version'])}\).*The file is unchanged"
        with pytest.raises(L.SchemaError, match=why):
            ng.trace.load(d)
        with pytest.raises(L.SchemaError, match=why):
            ng.trace.load_js(json.dumps(d))
        with pytest.raises(L.SchemaError, match=why):
            ng.trace.load(L.to_project(L.LabelDocument.from_dict(now)) | {"labels": d})
        with pytest.raises(L.SchemaError, match=why):                # an export never starts from one
            ng.trace.document_js(json.dumps(VOLUME), "[]", b"", "tracer", None, json.dumps(d))
    assert ng.trace.load(now)[0]["shape"] == list(src.volume.shape)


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
    assert d["schema_version"] == L.PLAIN_VERSION and L.validate(d) == []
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
    # allineate reads the exported polygon the same way: no voxels, no object, no coverage
    from allineate import merge as M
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
    # fill false means an outline alone for any polygon in allineate.labels; the page shows it that way too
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


def test_strokes_and_shapes_without_kind_label_or_author_still_load(ng):
    # an edit with the first slice's `stroke` exports as a filled freehand polygon; a polygon without kind, label, author
    # or created (of another tool) loads with defaults (filled freehand region, label from the class and the label set's list)
    edits = [stroke(ng, "regions", 5, "add", [[5, 5], [5, 25], [25, 25], [25, 5]])]
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, edits, annotator="old").to_dict()))
    (ann,) = d["annotations"]
    assert ann["type"] == "polygon" and ann["properties"]["kind"] == "freehand" and ann["properties"]["fill"] is True
    for k in ("label", "author", "created"):
        ann.pop(k, None)
    ann["properties"] = {"mode": "add", "tool": "trace", "level": 1}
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


def test_fields_that_1_0_left_free_are_held_to_the_rules(ng):
    # in 1.0 properties were free-form and unknown annotation keys were ignored; a document of this version is held to the
    # rules of 1.1.0 and later (a document older than 1.4.0 is not read at all)
    edits = [shape(ng, "regions", 5, "line", [[2, 3], [8, 9]]), shape(ng, "regions", 6, "polygon", [[1, 10], [1, 20], [8, 15]])]
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, edits).to_dict()))
    line, poly = d["annotations"]
    vessel = {"id": "v1", "type": "polyline", "class": line["class"], "prov": line["prov"], "label_set": "regions",
              "geometry": {"points_um": [[1.0, 2.0, 3.0], [27.0, 2.0, 3.0]], "plane": {"axis": "z", "position_um": "mid"}},
              "properties": {"kind": "vessel", "fill": "yes", "tool": "vesselseg"}, "author": 7, "label": "artery"}
    odd_trace = {**poly, "id": "t1", "properties": {**poly["properties"], "kind": "vessel", "fill": 1},
                 "label": {"source": "list", "text": "x"}, "created": ""}
    off_plane = {**line, "id": "t2", "geometry": {**line["geometry"], "points_um": [[1.0, 2.0, 3.0], [27.0, 2.0, 3.0]]}}
    for a, why in [(vessel, "author"), (vessel, "geometry.plane"), (odd_trace, "properties.kind"), (odd_trace, "properties.fill"),
                   (odd_trace, "label.list"), (odd_trace, "created"), (off_plane, "every point must lie on the plane")]:
        assert any(why in x for x in L.validate({**d, "annotations": [a, line, poly]})), (a["id"], why)
    assert L.validate({**d, "annotations": [line, poly]}) == []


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
    # IRI, validates, and loads back with the labels unchanged
    edits = [shape(ng, "regions", 5, "polygon", [[1, 10], [1, 20], [8, 15]], sid="slist"),
             shape(ng, "regions", 5, "polygon", [[11, 10], [11, 20], [18, 15]], sid="sonto"),
             shape(ng, "regions", 6, "line", [[2, 3], [8, 9]], sid="stext")]
    edits[1]["shape"]["label"] = ONTO
    edits[2]["shape"]["label"] = {"source": "text", "text": "odd streak", "class": 6}
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, edits).to_dict()))
    assert d["schema_version"] == L.PLAIN_VERSION and L.validate(d) == []
    labels = [a["label"] for a in d["annotations"]]
    assert [x["source"] for x in labels] == ["list", "ontology", "text"]
    assert labels[1] == ONTO and "UBERON:0000956" in L.canonical_json(d)
    _, _, outlines = ng.trace.load(d)
    assert [o["label"] for o in outlines] == labels
    assert [L.label_key(x) for x in labels] == ["list:regions:cortex", "term:UBERON:0000956", "text:odd streak"]
    assert L.label_key(None) is None and L.label_key({"source": "text"}) is None


def test_label_records_follow_the_1_2_rules(ng):
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, [shape(ng, "regions", 5, "line", [[2, 3], [8, 9]])]).to_dict()))
    (good,) = d["annotations"]
    bad = [({**ONTO, "term": "UBERON 0000956"}, "CURIE"), ({**ONTO, "iri": "javascript:alert(1)"}, "http(s) IRI"),
           ({k: v for k, v in ONTO.items() if k != "iri"}, "label.iri"), ({k: v for k, v in ONTO.items() if k != "ontology"}, "label.ontology"),
           ({**ONTO, "text": "x" * 257}, "at most 256"), ({"source": "text", "text": "x", "term": "no curie"}, "CURIE"),
           ({**ONTO, "term": ONTO["term"] + "\n"}, "CURIE"), ({**ONTO, "iri": ONTO["iri"] + "\n"}, "http(s) IRI")]   # "$" alone would let a trailing newline through
    for lab, msg in bad:
        e = L.validate({**d, "annotations": [{**good, "label": lab}]})
        assert any(msg in x for x in e), (lab, e)


def test_the_page_reads_holes_and_pieces(ng):
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    p = doc.add_provenance("human", annotator="a", date="2026-12-24T10:00:00Z", tool="x")
    vs, org = np.asarray(doc.volume.voxel_size_um), np.asarray(doc.volume.origin_um)
    um = lambda ring: (np.asarray(ring, float) * vs[1:] + org[1:]).tolist()                       # noqa: E731
    rings = [[[1, 1], [1, 9], [9, 9], [9, 1]], [[3, 3], [3, 5], [5, 5], [5, 3]], [[1, 12], [1, 14], [4, 14]]]
    doc.add_annotation("polygon", "cortex", p, {"plane": {"axis": "z", "position_um": float(org[0])}, "vertices_um": um(rings[0]), "rings_um": [um(r) for r in rings[1:]]}, ann_id="r")
    _, _, outlines = ng.trace.load(doc.to_dict())
    assert np.allclose(outlines[0]["vertices"], rings[0], atol=1e-3) and all(np.allclose(a, b, atol=1e-3) for a, b in zip(outlines[0]["rings"], rings[1:], strict=True))


def test_outline_names_and_colors_round_trip(ng):
    # the regions list (#149) recolors outlines: the color travels as properties.color of a traced shape and loads back;
    # anything but #rrggbb is not written
    a = shape(ng, "regions", 5, "polygon", [[1, 10], [1, 20], [8, 15]], sid="sred")
    a["shape"]["color"] = "#FF0000"
    a["shape"]["name"] = " my shape "
    b = shape(ng, "regions", 5, "line", [[2, 3], [8, 9]], sid="sbad")
    b["shape"]["color"] = "red; x"
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, [a, b]).to_dict()))
    assert L.validate(d) == []
    props = {x["id"]: x["properties"] for x in d["annotations"]}
    assert props["sred"]["color"] == "#ff0000" and "color" not in props["sbad"]
    assert props["sred"]["name"] == "my shape" and "name" not in props["sbad"]
    _, _, outlines = ng.trace.load(d)
    got = {o["id"]: o for o in outlines}
    assert got["sred"]["color"] == "#ff0000" and "color" not in got["sbad"]
    assert got["sred"]["name"] == "my shape" and "name" not in got["sbad"]


def test_comments_on_shapes_round_trip_and_change_on_a_loaded_shape(ng):
    # the comments of a shape (#462) travel as properties.records; those of a shape of a loaded file can change, and nothing else of it does
    said = [{"id": "k3J9xQ_w0bTz5LrA", "shape": "s1", "by": "Ana", "at": "2026-12-25T21:18:13.123Z", "kind": "comment.add", "text": "<b>x</b>"}]
    a = shape(ng, "regions", 5, "polygon", [[1, 10], [1, 20], [8, 15]], sid="s1")
    a["shape"]["records"] = said
    b = shape(ng, "regions", 5, "line", [[2, 3], [8, 9]], sid="s2")
    d = json.loads(L.canonical_json(ng.trace.document(VOLUME, [a, b]).to_dict()))
    assert L.validate(d) == []
    vol, _, outlines = ng.trace.load(d)
    assert {o["id"]: o.get("records") for o in outlines} == {"s1": said, "s2": None}

    def again(records):
        return json.loads(ng.trace.document_js(json.dumps(vol), "[]", b"", "Ben", "ignored", json.dumps(d), json.dumps(records)))
    assert again({}) == d
    more = [*said, {**said[0], "id": "another_record_1", "by": "Ben", "to": said[0]["id"]}]
    out = again({"s1": [], "s2": more, "gone": more})
    props = {x["id"]: x["properties"] for x in out["annotations"]}
    assert L.validate(out) == [] and "records" not in props["s1"] and props["s2"]["records"] == more
    for x in [*out["annotations"], *d["annotations"]]:
        x["properties"].pop("records", None)
    assert out["annotations"] == d["annotations"] and out["label_sets"] == d["label_sets"]


def test_a_label_file_with_half_a_character_in_a_text_loads_and_exports(ng):
    """Half a character (a lone surrogate, "\\ud83d" in JSON) in a text of a label file: the page loads the file, its
    version holds, and the export writes the text back as that escape (allineate.labels.json_text, issue #261)."""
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


# ---- shapes loaded from a document can be edited (issue #254): a label set splits into its shapes' own voxels and the rest
T = "2026-12-20T12:00:0{}.000Z"
PLANE = {"z": (40, 50), "y": (10, 50), "x": (10, 40)}


def saved_session(ng, talk=None):
    """A document an earlier session saved: overlapping shapes drawn one after another (a region, an erase inside it, a
    region over its corner), a line, an unfilled polygon, a shape of another label set, and a model's voxels where no shape is.
    talk: {shape id: its comments} (#462)."""
    big = shape(ng, "regions", 5, "freehand", [[5, 5], [5, 25], [25, 25], [25, 5]], sid="sbig")
    hole = shape(ng, "regions", 5, "polygon", [[10, 10], [10, 15], [15, 15]], mode="subtract", sid="shole")
    over = shape(ng, "regions", 6, "polygon", [[20, 20], [20, 35], [30, 35], [30, 20]], sid="sover")
    line = shape(ng, "regions", 5, "line", [[2, 3], [8.5, 9.1], [12, 4]], sid="sline")
    unfilled = shape(ng, "regions", 6, "polygon", [[30, 1], [30, 6], [35, 6]], fill=False, sid="sopen")
    other = shape(ng, "tissue", 4, "polygon", [[1, 1], [1, 8], [8, 8]], index=2, sid="stissue")
    for i, e in enumerate([big, hole, over, line, unfilled, other]):
        e["shape"]["created"] = T.format(i)
        if (talk or {}).get(e["shape"]["id"]):
            e["shape"]["records"] = talk[e["shape"]["id"]]
    model = {"task": "regions", "box": [6, 0, 0, 1, 4, 4], "data": np.full(16, 6, np.uint8), "fill": None,
             "prov": {"id": 9, "source": "pseudo", "date": "2026-12-01", "tool": "unet3d"}}
    with pytest.MonkeyPatch.context() as m:                              # saved at one fixed time, so that two such files can be compared
        m.setattr(L, "_now", lambda: "2026-12-20T12:01:00Z")
        doc = ng.trace.document(VOLUME, [model, big, hole, over, line, unfilled, other], annotator="tester")
    return L.canonical_json(doc.to_dict())


def edit_record(o, by="editor-b", at="2026-12-22T09:00:00.000Z", kind="shape.outline"):
    """The record that the page adds to the records of a loaded shape (an outline of trace.load) when a person edits it
    (#451): who, when, the kind of edit, and for its outline or class what made the voxels the edit replaces (`from`)."""
    r = {"id": "h" + hashlib.sha256(f"{o['id']} {by} {kind}".encode()).hexdigest()[:15], "shape": o["id"], "by": by, "at": at, "kind": kind}
    p = o.get("prov")
    if kind in ("shape.outline", "shape.class") and isinstance(p, dict) and p.get("source"):
        r["from"] = {k: p[k] for k in ("source", "annotator", "tool", "tool_version", "date") if p.get(k)}
    return r


def page_edit(ng, o, vertices=None, by="editor-b", at="2026-12-22T09:00:00.000Z", kind="shape.outline"):
    """A loaded shape (an outline of trace.load) as the page sends it after an edit: the shape with its new vertices and its
    voxels filled again from them (the page's own fill, without simplification), and its records with the record of the
    edit (`records`, which page_export sends as the page does). The page writes no edited_by / edited any more (#451)."""
    sh = {k: o[k] for k in ("id", "kind", "mode", "cls", "label", "axis", "index", "author", "created", "fill")}
    sh.update(closed=o["kind"] != "line", level=1, vertices=vertices or o["vertices"])
    if o.get("params"):
        sh["params"] = o["params"]
    e = {"task": o["task"], "base_shape": o["id"], "shape": sh, "edited": True, "box": [0] * 6, "data": np.zeros(0, np.uint8), "fill": None,
         "records": [*(o.get("records") or []), edit_record(o, by, at, kind)]}
    if sh["closed"] and sh["fill"]:
        r0, c0, m, poly = ng.trace.fill(np.asarray(sh["vertices"], float), PLANE[sh["axis"]])
        sh["vertices"] = [[round(float(a), 4), round(float(b), 4)] for a, b in poly]
        h, w, i = int(m.shape[0]), int(m.shape[1]), sh["index"]
        e["box"] = {"z": [i, r0, c0, 1, h, w], "y": [r0, i, c0, h, 1, w], "x": [r0, c0, i, h, w, 1]}[sh["axis"]]
        e["box"] = [int(v) for v in e["box"]]
        e["data"], e["fill"] = m.reshape(-1), sh["cls"] if sh["mode"] == "add" else 0
    return e


def page_export(ng, vol, edits, base_text, annotator="editor-b", omit=None, records=None, gone=None):
    """The page's export (document_js): the edits as JSON with offsets into one byte string; `omit`: the current name, with
    "Omit my current name"; `records`: {shape id: its records}, for loaded shapes whose comments changed here (#462), over
    those of the edits (page_edit, #451); `gone`: the records of shapes that are no longer in the document (#451)."""
    meta, parts, off = [], [], 0
    records = {**{e["base_shape"]: e["records"] for e in edits if "records" in e and "base_shape" in e}, **(records or {})}
    for e in edits:
        d = np.asarray(e.get("data", np.zeros(0, np.uint8)), np.uint8).reshape(-1)
        meta.append({**{k: v for k, v in e.items() if k not in ("data", "records")}, "offset": off, "length": int(d.size)})
        off += d.size
        parts.append(d)
    return json.loads(ng.trace.document_js(json.dumps(vol), json.dumps(meta), np.concatenate(parts).tobytes() if parts else b"",
                                           annotator, "ignored", base_text, json.dumps(records or {}), omit,
                                           json.dumps(gone or [])))


def put(arr, e, value):
    z0, y0, x0, nz, ny, nx = e["box"]
    arr[z0:z0 + nz, y0:y0 + ny, x0:x0 + nx][np.asarray(e["data"]).reshape(nz, ny, nx) > 0] = value


def test_loaded_shapes_come_with_their_own_voxels(ng):
    text = saved_session(ng)
    d = json.loads(text)
    doc = L.LabelDocument.from_dict(d)
    vol, blocks, outlines = ng.trace.load(d)
    # in the order they were drawn, each filled shape with its own voxels; nothing is fixed
    assert [o["id"] for o in outlines] == ["sbig", "shole", "sover", "sline", "sopen", "stissue"]
    assert [o["id"] for o in outlines if "mask" in o] == ["sbig", "shole", "sover", "stissue"] and not any("fixed" in o for o in outlines)
    # the blocks hold what no shape covers (the model's voxels); the shapes' voxels painted in order over them give the sets back
    assert [(b["task"], b["prov"]["source"], int((b["data"] > 0).sum())) for b in blocks] == [("regions", "pseudo", 16)]
    for task in ("regions", "tissue"):
        assert np.array_equal(composed(vol, blocks, outlines, task), doc.label_sets[task].labels.get())
    meta, data = ng.trace.load_js(text)
    meta = json.loads(meta)
    assert sum(b["length"] for b in meta["blocks"]) + sum(o["mask"]["length"] for o in meta["outlines"] if "mask" in o) == data.size


def test_edited_loaded_shapes_keep_their_author_and_record_the_edit(ng):
    text = saved_session(ng)
    before = json.loads(text)
    vol, _blocks, outlines = ng.trace.load(before)
    o = {x["id"]: x for x in outlines}
    big = page_edit(ng, o["sbig"], [[7, 6], [7, 26], [27, 26], [27, 6]])            # moved by (2, 1)
    line = page_edit(ng, o["sline"], [[2, 3], [9, 12], [12, 4]])                     # a vertex moved
    gone = {"task": "regions", "base_shape": "sover", "removed": True, "box": [0] * 6, "fill": None}
    out = page_export(ng, vol, [big, line, gone], text)
    assert L.validate(out) == [] and out["doc_id"] == before["doc_id"]
    old, new = ({a["id"]: a for a in x["annotations"]} for x in (before, out))
    # untouched shapes are written byte for byte as they were; the removed one is gone
    for sid in ("shole", "sopen", "stissue"):
        assert L.canonical_json(new[sid]) == L.canonical_json(old[sid])
    assert "sover" not in new and set(new) == set(old) - {"sover"}
    assert out["provenance"][:len(before["provenance"])] == before["provenance"]
    (rec,) = out["provenance"][len(before["provenance"]):]
    assert rec["source"] == "human" and rec["annotator"] == "editor-b" and rec["tool"] == "allineate.trace"
    # an edited shape keeps its id, author, created time and label; who edited it, when and how are in its records (#451)
    for sid, e in (("sbig", big), ("sline", line)):
        a, b = old[sid], new[sid]
        assert (b["author"], b["created"], b["label"], b["label_set"], b["class"]) == (a["author"], a["created"], a["label"], a["label_set"], a["class"])
        assert b["properties"] == {**a["properties"], "records": e["records"]} and "edited_by" not in b["properties"]
        (h,) = e["records"]
        assert (h["by"], h["at"], h["kind"], h["from"]["source"]) == ("editor-b", "2026-12-22T09:00:00.000Z", "shape.outline", "human")
        assert b["prov"] == rec["id"] != a["prov"] and b["geometry"] != a["geometry"]
    assert new["sbig"]["geometry"]["vertices_um"][0] == [7 * 3.0 + 1.5, 6 * 3.0 + 1.5]
    # its voxels: what no shape covers, then the shapes in order, the moved region with the editor's record, the corner gone
    back = L.LabelDocument.from_dict(out)
    want = np.zeros(VOLUME["shape"], np.uint8)
    want[6, :4, :4] = 6
    put(want, big, 5)
    put(want, shape(ng, "regions", 5, "polygon", [[10, 10], [10, 15], [15, 15]]), 0)
    lab, prov = back.class_and_prov("regions")
    assert np.array_equal(lab, want)
    assert set(np.unique(prov[lab == 5]).tolist()) == {rec["id"]} and set(np.unique(prov[6, :4, :4]).tolist()) == {before["provenance"][0]["id"]}
    assert out["label_sets"]["tissue"] == before["label_sets"]["tissue"]
    # loaded again: it still splits into its shapes, the edit shows, and an export without edits changes nothing
    vol2, blocks2, outlines2 = ng.trace.load(out)
    o2 = {x["id"]: x for x in outlines2}
    assert not any("fixed" in x for x in outlines2) and o2["sbig"]["records"] == big["records"] and "records" not in o2["shole"]
    assert not any("edited_by" in x for x in outlines2)
    assert np.array_equal(composed(vol2, blocks2, outlines2, "regions"), lab)
    again = L.LabelDocument.from_dict(page_export(ng, vol2, [], L.canonical_json(out)))
    assert again.content_hash() == back.content_hash()


def test_an_edit_of_a_page_before_the_history_unsaved_through_the_update_keeps_its_name(ng):
    """Unsaved work of a page before #451: a loaded shape it edited says who in the shape (`edited_by`, `edited`) and has no
    record of the edit. Saved after the update, the file says it as an older file does; one of this page writes no edited_by."""
    text = saved_session(ng)
    vol, _blocks, outlines = ng.trace.load(json.loads(text))
    o = {x["id"]: x for x in outlines}
    e = page_edit(ng, o["sline"], [[2, 3], [9, 12], [12, 4]])
    e.pop("records")
    e["shape"].update(edited_by="editor-b", edited="2026-12-22T09:00:00.000Z")
    a = by_id(page_export(ng, vol, [e], text))["sline"]
    assert (a["properties"]["edited_by"], a["properties"]["edited"]) == ("editor-b", "2026-12-22T09:00:00.000Z")
    assert "records" not in a["properties"]
    assert by_id(page_export(ng, vol, [e], text, annotator="anonymous", omit="editor-b"))["sline"]["properties"]["edited_by"] == "anonymous"
    new = page_edit(ng, o["sline"], [[2, 3], [9, 12], [12, 4]])
    assert "edited_by" not in by_id(page_export(ng, vol, [new], text))["sline"]["properties"]


def test_a_set_painted_over_by_another_tool_keeps_its_filled_shapes_fixed(ng):
    d = json.loads(saved_session(ng))
    doc = L.LabelDocument.from_dict(d)
    p = doc.add_provenance("pseudo", tool="unet3d")
    doc.paint("regions", (slice(4, 5), slice(8, 12), slice(8, 12)), "white_matter", p)   # over the region and its erase
    text = L.canonical_json(doc.to_dict())
    vol, blocks, outlines = ng.trace.load(json.loads(text))
    o = {x["id"]: x for x in outlines}
    assert all("fixed" in o[s] and "mask" not in o[s] for s in ("sbig", "shole", "sover", "sline", "sopen"))
    assert "other labels were painted over the shapes" in o["sbig"]["fixed"] and "mask" in o["stissue"] and "fixed" not in o["stissue"]
    assert np.array_equal(composed(vol, blocks, outlines, "regions"), doc.label_sets["regions"].labels.get())   # the blocks hold it all
    with pytest.raises(L.SchemaError, match="cannot be changed here"):
        page_export(ng, vol, [page_edit(ng, o["sbig"], [[7, 6], [7, 26], [27, 26], [27, 6]])], text)
    # a line has no voxels: it can still be edited, and the set's voxels stay as they were
    out = page_export(ng, vol, [page_edit(ng, o["sline"], [[2, 3], [9, 12], [12, 4]])], text)
    assert out["label_sets"]["regions"] == json.loads(text)["label_sets"]["regions"]
    assert {a["id"]: a for a in out["annotations"]}["sline"]["properties"]["records"][-1]["by"] == "editor-b"


# ---- holes and pieces (label schema 1.4.0): a polygon's voxels are what an odd number of its rings go around, an edit keeps its
# rings, and a polygon with fill false marks nothing, whichever tool made it
HOLE = [[10, 10], [10, 20], [20, 20], [20, 10]]
PIECE = [[33, 5], [33, 12], [38, 12], [38, 5]]


def ringed_session(ng):
    """A document with a region that has a hole and a second piece (`rings_um`), painted as its rings say, a polygon beside
    it, and an outline of another tool with fill false."""
    ring = shape(ng, "regions", 5, "polygon", [[5, 5], [5, 30], [30, 30], [30, 5]], sid="sring")
    beside = shape(ng, "regions", 6, "polygon", [[2, 35], [2, 45], [12, 45]], sid="sbeside")
    for i, e in enumerate([ring, beside]):
        e["shape"]["created"] = T.format(i)
    doc = ng.trace.document(VOLUME, [ring, beside], annotator="tester")
    a = doc.annotations["sring"]
    a.geometry["rings_um"] = [[[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in x] for x in (HOLE, PIECE)]
    for x, paint in ((HOLE, False), (PIECE, True)):
        r0, c0, m, _ = ng.trace.fill(np.asarray(x, float), (40, 50))
        region, mask = (slice(4, 5), slice(r0, r0 + m.shape[0]), slice(c0, c0 + m.shape[1])), m[None] > 0
        if paint:
            doc.paint("regions", region, 5, a.prov, mask=mask)
        else:
            doc.erase("regions", region, mask=mask)
    other = doc.add_provenance("human", annotator="someone else", tool="another tool")
    doc.add_annotation("polygon", 6, other, {"plane": {"axis": "z", "position_um": 4 * 6.0 + 3.0},
                                             "vertices_um": [[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in [[22, 35], [22, 45], [30, 45]]]},
                       ann_id="sbare", label_set="regions", properties={"fill": False})
    return L.canonical_json(doc.to_dict())


def test_a_shape_with_holes_and_pieces_has_its_own_voxels_and_an_outline_without_fill_none(ng):
    text = ringed_session(ng)
    doc = L.LabelDocument.from_dict(json.loads(text))
    vol, blocks, outlines = ng.trace.load(json.loads(text))
    o = {x["id"]: x for x in outlines}
    assert not any("fixed" in x for x in outlines) and not blocks
    assert len(o["sring"]["rings"]) == 2 and "mask" in o["sring"] and "mask" in o["sbeside"]
    assert o["sbare"]["fill"] is False and "mask" not in o["sbare"]                # fill false marks nothing, of any tool
    z0, y0, x0, nz, ny, nx = o["sring"]["mask"]["box"]
    m = np.zeros(vol["shape"], bool)
    m[z0:z0 + nz, y0:y0 + ny, x0:x0 + nx] = o["sring"]["mask"]["data"].reshape(nz, ny, nx) > 0
    assert not m[4, 15, 15] and m[4, 7, 7] and m[4, 35, 8]                          # the hole is out, the piece in
    assert np.array_equal(composed(vol, blocks, outlines, "regions"), doc.label_sets["regions"].labels.get())


def test_an_edit_of_a_shape_with_holes_keeps_its_rings_and_its_outline_cannot_change(ng):
    text = ringed_session(ng)
    before = json.loads(text)
    vol, _blocks, outlines = ng.trace.load(before)
    o = {x["id"]: x for x in outlines}
    r = o["sring"]
    # relabeled on the page: the same outline, its own voxels with the new class
    sh = {k: r[k] for k in ("id", "kind", "mode", "axis", "index", "author", "created", "fill", "vertices")}
    sh.update(cls=6, label={"source": "list", "list": "regions", "text": L.CLASS_BY_ID[6].name, "class": 6}, closed=True, level=1)
    relabel = {"task": "regions", "base_shape": "sring", "shape": sh, "edited": True, "box": r["mask"]["box"], "data": r["mask"]["data"], "fill": 6,
               "records": [edit_record(r, kind="shape.class")]}
    out = page_export(ng, vol, [relabel], text)
    assert L.validate(out) == []
    old, new = ({a["id"]: a for a in x["annotations"]} for x in (before, out))
    assert new["sring"]["geometry"] == old["sring"]["geometry"] and len(new["sring"]["geometry"]["rings_um"]) == 2
    assert new["sring"]["class"] == old["sbeside"]["class"] != old["sring"]["class"] and new["sring"]["properties"]["records"] == relabel["records"]
    assert all(L.canonical_json(new[s]) == L.canonical_json(old[s]) for s in ("sbeside", "sbare"))
    lab, _ = L.LabelDocument.from_dict(out).class_and_prov("regions")
    assert (lab[4, 7, 7], lab[4, 35, 8], lab[4, 15, 15]) == (6, 6, 0)              # the piece too, and the hole stays empty
    # a moved outline would lose the holes and the piece: refused
    moved = {**relabel, "shape": {**sh, "vertices": [[v[0] + 1, v[1]] for v in sh["vertices"]]}}
    with pytest.raises(L.SchemaError, match="holes or more than one piece"):
        page_export(ng, vol, [moved], text)
    # deleted: its voxels go with it, the hole and the piece too
    gone = page_export(ng, vol, [{"task": "regions", "base_shape": "sring", "removed": True, "box": [0] * 6, "fill": None}], text)
    lab, _ = L.LabelDocument.from_dict(gone).class_and_prov("regions")
    assert "sring" not in {a["id"] for a in gone["annotations"]} and not (lab == 5).any() and lab[4, 5, 40] == 6


# ---- what an edit of a loaded shape keeps (issue #254): a name or a color keeps its record and its voxels, the author comes
# from the record when the file has none, shapes that are not a person's keep their outline and class, the split has limits
def square(r, c, n):
    return [[r, c], [r, c + n], [r + n, c + n], [r + n, c]]


def drawn(ng, doc, sid, cls, prov, verts, index=4, plane=(40, 50), **kw):
    """A polygon on plane z = `index` of label set regions, painted as the page fills it."""
    doc.add_annotation("polygon", cls, prov, {"plane": {"axis": "z", "position_um": index * 6.0 + 3.0},
                                              "vertices_um": [[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in verts]},
                       ann_id=sid, label_set="regions", **kw)
    r0, c0, m, _ = ng.trace.fill(np.asarray(verts, float), plane)
    doc.paint("regions", (slice(index, index + 1), slice(r0, r0 + m.shape[0]), slice(c0, c0 + m.shape[1])), cls, prov, mask=m[None] > 0)
    return m


def mixed_session(ng, person_first=True, authors=True, volume=VOLUME):
    """A person's traced region and a model's region over it (or under it), a polygon of another tool with properties of its
    own, and a consensus region a reviewer accepted."""
    doc = L.LabelDocument(L.VolumeRef.from_dict(volume))
    doc.add_label_set("regions", "regions")
    me = doc.add_provenance("human", annotator="tester", tool="allineate.trace")
    model = doc.add_provenance("pseudo", tool="unet3d")
    other = doc.add_provenance("human", annotator="someone else", tool="another tool")
    agreed = doc.add_provenance("consensus", annotator="reviewer", params={"status": "accepted"})
    pair = [("sme", 5, me, square(5, 5, 15), {"tool": "trace", "kind": "polygon", "mode": "add", "level": 1, "fill": True}),
            ("smodel", 6, model, square(12, 12, 15), {})]
    for i, (sid, cls, p, v, props) in enumerate(pair if person_first else pair[::-1]):
        drawn(ng, doc, sid, cls, p, v, properties=props, created=T.format(i), author="tester" if p == me and authors else None)
    drawn(ng, doc, "sother", 6, other, square(30, 30, 6), created=T.format(3),
          properties={"tool": "drawit", "level": 0, "kind": "blob", "color": "red", "name": 7, "stroke": 2})
    drawn(ng, doc, "sagreed", 5, agreed, square(30, 5, 6), created=T.format(4))
    return L.canonical_json(doc.to_dict())


def loaded(ng, text):
    vol, blocks, outlines = ng.trace.load(json.loads(text))
    return vol, blocks, {o["id"]: o for o in outlines}


def removal(sid):
    return {"task": "regions", "base_shape": sid, "removed": True, "box": [0] * 6, "fill": None}


def by_id(d):
    return {a["id"]: a for a in d["annotations"]}


def test_a_new_name_or_color_keeps_the_record_and_the_voxels(ng):
    text = saved_session(ng)
    before = json.loads(text)
    vol, _blocks, o = loaded(ng, text)
    named = page_edit(ng, o["sbig"], kind="shape.name")
    named["shape"].update(name="cortex left", color="#12ab34")
    # a shape that only took the new color of its label: not edited, so nobody is recorded as its editor
    touched = page_edit(ng, o["sover"])
    touched.pop("edited"); touched.pop("records")
    touched["shape"].update(color="#12ab34")
    out = page_export(ng, vol, [named, touched], text)
    assert L.validate(out) == []
    assert out["label_sets"] == before["label_sets"] and out["provenance"] == before["provenance"]   # no new record, no repaint
    old, new = by_id(before), by_id(out)
    assert new["sbig"]["prov"] == old["sbig"]["prov"] and new["sover"]["prov"] == old["sover"]["prov"]
    assert new["sbig"]["properties"] == {**old["sbig"]["properties"], "name": "cortex left", "color": "#12ab34", "records": named["records"]}
    assert new["sover"]["properties"] == {**old["sover"]["properties"], "color": "#12ab34"}
    assert [a["id"] for a in out["annotations"]] == [a["id"] for a in before["annotations"]]


def test_an_edit_writes_the_author_from_the_record_when_the_file_has_none(ng):
    # a traced shape without its author, another tool's polygon, a model's region and a consensus label: only a person's
    # record names who drew it (a consensus record names who merged or accepted it)
    text = mixed_session(ng, authors=False)
    before = json.loads(text)
    vol, _blocks, o = loaded(ng, text)
    shown = {s: x["author"] for s, x in o.items()}
    assert shown == {"sme": "tester", "smodel": "", "sother": "someone else", "sagreed": ""}
    edits = [page_edit(ng, o["sme"], square(6, 6, 15)), page_edit(ng, o["sother"], square(31, 31, 6))]
    for sid in ("smodel", "sagreed"):
        e = page_edit(ng, o[sid])
        e["shape"]["name"] = "checked"
        edits.append(e)
    out = page_export(ng, vol, edits, text)
    assert L.validate(out) == []
    old, new = by_id(before), by_id(out)
    assert (new["sme"]["author"], new["sother"]["author"]) == ("tester", "someone else")
    assert new["sme"]["prov"] != old["sme"]["prov"] and new["sother"]["prov"] != old["sother"]["prov"]   # moved: this session's record
    assert all("author" not in new[s] and new[s]["prov"] == old[s]["prov"] for s in ("smodel", "sagreed"))   # their records stay
    _vol, _blocks, o2 = loaded(ng, L.canonical_json(out))
    assert {s: x["author"] for s, x in o2.items()} == shown


def test_an_edit_of_another_tools_polygon_keeps_its_own_properties(ng):
    text = mixed_session(ng)
    before = json.loads(text)
    vol, _blocks, o = loaded(ng, text)
    e = page_edit(ng, o["sother"], square(31, 31, 6))
    out = page_export(ng, vol, [e], text)
    old, new = by_id(before), by_id(out)
    assert new["sother"]["properties"] == {**old["sother"]["properties"], "records": e["records"]}
    assert all(L.canonical_json(new[s]) == L.canonical_json(old[s]) for s in ("sme", "smodel", "sagreed"))


def test_shapes_that_are_not_a_persons_keep_their_outline_and_class_and_can_be_deleted(ng):
    text = mixed_session(ng)
    before = json.loads(text)
    vol, _blocks, o = loaded(ng, text)
    assert not any("fixed" in x for x in o.values())
    assert (o["smodel"]["made"], o["sagreed"]["made"]) == ("it was made by a model", "it is a consensus label")
    assert "made" not in o["sme"] and "made" not in o["sother"]
    with pytest.raises(L.SchemaError, match="made by a model, so its outline and class cannot be changed here"):
        page_export(ng, vol, [page_edit(ng, o["smodel"], square(13, 13, 15))], text)
    relabel = page_edit(ng, o["sagreed"])
    relabel["shape"]["cls"] = relabel["fill"] = 6
    with pytest.raises(L.SchemaError, match="consensus label, so its outline and class cannot be changed here"):
        page_export(ng, vol, [relabel], text)
    # deleted: its voxels go and the person's region under it shows whole again; every record and every other shape stays
    out = page_export(ng, vol, [removal("smodel")], text)
    assert L.validate(out) == [] and out["provenance"] == before["provenance"]
    old, new = by_id(before), by_id(out)
    assert set(new) == set(old) - {"smodel"} and all(L.canonical_json(new[s]) == L.canonical_json(old[s]) for s in new)
    lab, prov = L.LabelDocument.from_dict(out).class_and_prov("regions")
    want = L.LabelDocument.from_dict(before)
    want.label_sets["regions"].labels.data.clear(); want.label_sets["regions"].prov.data.clear()
    for sid in ("sme", "sother", "sagreed"):
        want.rasterize_annotation(sid, "regions")
    assert np.array_equal(lab, want.class_and_prov("regions")[0]) and np.array_equal(prov, want.class_and_prov("regions")[1])
    # undone on the page, nothing is left to export: the file comes back as it was
    assert L.canonical_json(page_export(ng, vol, [], text)) == L.canonical_json(before)


def kept_session(ng, tool="allineate.run", params=True):
    """The mixed session, with the model's shape found by the Run tab and kept by a person (issue #450)."""
    d = json.loads(mixed_session(ng))
    a = by_id(d)["smodel"]
    rec = next(p for p in d["provenance"] if p["id"] == a["prov"])
    rec["tool"], rec["tool_version"] = tool, "tiny@a889f501bed9"
    if params:
        a.setdefault("properties", {})["params"] = {"run": {"model": "tiny", "settings": {"threshold": 0.5}}}
    return json.dumps(d)


def test_a_shape_that_a_model_found_and_a_person_kept_can_be_corrected_and_stays_the_models(ng):
    text = kept_session(ng)
    before = json.loads(text)
    vol, _blocks, o = loaded(ng, text)
    assert "made" not in o["smodel"] and o["sagreed"]["made"] == "it is a consensus label"
    out = page_export(ng, vol, [page_edit(ng, o["smodel"], square(13, 13, 15))], text)
    assert L.validate(out) == []
    old, new = by_id(before), by_id(out)
    assert new["smodel"]["geometry"] != old["smodel"]["geometry"]
    assert new["smodel"]["prov"] == old["smodel"]["prov"] and out["provenance"] == before["provenance"]   # no person's record comes in
    assert new["smodel"]["properties"]["params"] == old["smodel"]["properties"]["params"] and new["smodel"]["properties"]["records"]
    lab, prov = L.LabelDocument.from_dict(out).class_and_prov("regions")
    assert lab[4, 27, 27] == 6 and prov[4, 27, 27] == old["smodel"]["prov"]                                # its new voxels neither
    _vol, _blocks, again = loaded(ng, L.canonical_json(out))
    assert "made" not in again["smodel"]                                                                   # and it can be corrected again


@pytest.mark.parametrize("how", [{"tool": "cellpose"}, {"params": False}])
def test_other_shapes_of_a_model_stay_locked(ng, how):
    text = kept_session(ng, **how)
    vol, _blocks, o = loaded(ng, text)
    assert o["smodel"]["made"] == "it was made by a model"
    with pytest.raises(L.SchemaError, match="made by a model, so its outline and class cannot be changed here"):
        page_export(ng, vol, [page_edit(ng, o["smodel"], square(13, 13, 15))], text)


@pytest.mark.parametrize("person_first", [True, False])
def test_an_edit_of_a_persons_shape_leaves_the_voxels_of_a_model_alone(ng, person_first):
    text = mixed_session(ng, person_first)
    before = json.loads(text)
    vol, _blocks, o = loaded(ng, text)
    doc = L.LabelDocument.from_dict(before)
    model = doc.annotations["smodel"].prov
    out = page_export(ng, vol, [page_edit(ng, o["sme"], square(2, 2, 15))], text)
    assert L.validate(out) == []
    lab, prov = L.LabelDocument.from_dict(out).class_and_prov("regions")
    mine, theirs = np.zeros(vol["shape"], bool), np.zeros(vol["shape"], bool)
    for m, v in ((mine, square(2, 2, 15)), (theirs, square(12, 12, 15))):
        r0, c0, q, _ = ng.trace.fill(np.asarray(v, float), (40, 50))
        m[4, r0:r0 + q.shape[0], c0:c0 + q.shape[1]] = q > 0
    # the model's region keeps its class and record wherever no person's shape is painted over it now; where the person's
    # region lay under it or over it before, the model's voxels are as its outline says
    shown = theirs & ~mine if not person_first else theirs
    assert (lab[shown] == 6).all() and (prov[shown] == model).all() and shown[4, 20, 20]
    assert by_id(out)["smodel"] == by_id(before)["smodel"]


def test_a_coverage_region_another_tool_did_not_paint_stands_beside_editable_shapes(ng):
    doc = L.LabelDocument.from_dict(json.loads(saved_session(ng)))
    p = doc.add_provenance("human", annotator="someone else", tool="another tool")
    doc.add_annotation("polygon", 1, p, {"plane": {"axis": "z", "position_um": 4 * 6.0 + 3.0},
                                         "vertices_um": [[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in square(0, 0, 38)]},
                       ann_id="scover", label_set="regions", properties={"complete": True})
    text = L.canonical_json(doc.to_dict())
    vol, blocks, o = loaded(ng, text)
    assert "coverage region" in o["scover"]["fixed"] and "mask" not in o["scover"]
    assert all("mask" in o[s] and "fixed" not in o[s] for s in ("sbig", "shole", "sover"))
    assert np.array_equal(composed(vol, blocks, list(o.values()), "regions"), doc.label_sets["regions"].labels.get())
    out = page_export(ng, vol, [page_edit(ng, o["sbig"], [[7, 6], [7, 26], [27, 26], [27, 6]])], text)
    assert by_id(out)["scover"] == by_id(json.loads(text))["scover"]
    with pytest.raises(L.SchemaError, match="coverage region"):
        page_export(ng, vol, [removal("scover")], text)


def test_shapes_without_a_created_time_keep_their_order_after_an_edit(ng):
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    doc.add_label_set("regions", "regions")
    p = doc.add_provenance("human", annotator="someone else", tool="another tool")
    for sid, cls, v in (("s3", 5, square(5, 5, 12)), ("s1", 6, square(10, 10, 12)), ("s2", 5, square(15, 15, 12))):
        drawn(ng, doc, sid, cls, p, v)                                  # each over the one before
    d = doc.to_dict()
    d["annotations"] = [{a["id"]: a for a in d["annotations"]}[s] for s in ("s3", "s1", "s2")]   # another tool's file: not in the order of their ids
    text = L.canonical_json(d)
    vol, _blocks, o = loaded(ng, text)
    assert not any("fixed" in x for x in o.values())
    out = page_export(ng, vol, [page_edit(ng, o["s1"], square(9, 9, 12))], text)
    assert [a["id"] for a in out["annotations"]] == ["s3", "s1", "s2"] and L.validate(out) == []
    _vol, _blocks, o2 = loaded(ng, L.canonical_json(out))
    assert not any("fixed" in x for x in o2.values())


def test_a_fixed_filled_shape_cannot_be_deleted_or_relabeled(ng):
    d = json.loads(saved_session(ng))
    doc = L.LabelDocument.from_dict(d)
    doc.paint("regions", (slice(4, 5), slice(8, 12), slice(8, 12)), "white_matter", doc.add_provenance("pseudo", tool="unet3d"))
    text = L.canonical_json(doc.to_dict())
    vol, _blocks, o = loaded(ng, text)
    relabel = page_edit(ng, o["sbig"])
    relabel["shape"]["cls"] = relabel["fill"] = 6
    for e in (removal("sbig"), relabel):
        with pytest.raises(L.SchemaError, match="cannot be changed here: other labels were painted over"):
            page_export(ng, vol, [e], text)
    named = page_edit(ng, o["sbig"])
    named["data"], named["box"] = np.zeros(0, np.uint8), [0] * 6               # a fixed shape has no voxels of its own on the page
    named["shape"]["name"] = "cortex left"
    out = page_export(ng, vol, [named], text)
    assert out["label_sets"] == json.loads(text)["label_sets"] and by_id(out)["sbig"]["properties"]["name"] == "cortex left"


def test_the_reason_a_set_does_not_split_is_true(ng):
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    doc.add_label_set("regions", "regions")
    p = doc.add_provenance("human", annotator="someone else", tool="another tool")
    drawn(ng, doc, "s1", 5, p, square(5, 5, 10))
    doc.erase("regions", (slice(4, 5), slice(5, 6), slice(0, 50)))           # filled without its first row (as another fill might)
    _vol, _blocks, o = loaded(ng, L.canonical_json(doc.to_dict()))
    assert "filled another way than this page fills them" in o["s1"]["fixed"]
    doc.annotations["s1"].properties["params"] = {"custom_fill": True}
    _vol, _blocks, o = loaded(ng, L.canonical_json(doc.to_dict()))
    assert "filled with a custom fill" in o["s1"]["fixed"]
    del doc.annotations["s1"].properties["params"]
    doc.label_sets["regions"].labels.data.clear(); doc.label_sets["regions"].prov.data.clear()   # its voxels were never painted
    _vol, _blocks, o = loaded(ng, L.canonical_json(doc.to_dict()))
    assert "have no voxels: they were never painted" in o["s1"]["fixed"]
    # filled by the label library, which takes a column more than the page's fill does: an edit would leave that column behind
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    doc.add_label_set("regions", "regions")
    p = doc.add_provenance("human", annotator="someone else", tool="another tool")
    doc.add_annotation("polygon", 5, p, {"plane": {"axis": "z", "position_um": 4 * 6.0 + 3.0},
                       "vertices_um": [[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in [[5, 5], [5, 15.04], [15, 15.04], [15, 5]]]},
                       ann_id="s1", label_set="regions")
    doc.rasterize_annotation("s1", "regions")
    assert doc.label_sets["regions"].labels.get()[4, 10, 15] == 5
    _vol, _blocks, o = loaded(ng, L.canonical_json(doc.to_dict()))
    assert "filled another way than this page fills them" in o["s1"]["fixed"]


def test_an_outline_that_changes_without_its_voxels_takes_the_new_record_with_them(ng):
    # the page writes vertices on its own grid: the outline changes, its voxels do not
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    doc.add_label_set("regions", "regions")
    p = doc.add_provenance("human", annotator="someone else", tool="another tool")
    drawn(ng, doc, "s1", 5, p, [[5, 5], [5, 14.96], [15, 14.96], [15, 5]])
    text = L.canonical_json(doc.to_dict())
    vol, _blocks, o = loaded(ng, text)
    e = page_edit(ng, o["s1"])
    assert e["shape"]["vertices"] != o["s1"]["vertices"]
    out = page_export(ng, vol, [e], text)
    back = L.LabelDocument.from_dict(out)
    lab, prov = back.class_and_prov("regions")
    assert np.array_equal(lab, doc.class_and_prov("regions")[0]) and set(np.unique(prov[lab > 0]).tolist()) == {back.annotations["s1"].prov} != {p}
    _vol, _blocks, o2 = loaded(ng, L.canonical_json(out))
    assert "fixed" not in o2["s1"]


def test_a_file_beyond_the_limits_of_the_split_stays_fixed_and_nothing_is_filled(ng, monkeypatch):
    # the limits count for the file, its label sets together: each set of this one is within them, the two sets are not
    text = saved_session(ng)
    doc = L.LabelDocument.from_dict(json.loads(text))
    cost = {s: np.sum([ng.trace._fill_cost(doc, a)[:2] for a in doc.annotations.values() if a.label_set == s and ng.trace._filled(a)], 0)
            for s in ("regions", "tissue")}
    fill = ng.trace._mask
    with monkeypatch.context() as m:
        m.setattr(ng.trace, "_mask", staticmethod(lambda doc, a: pytest.fail("filled")))
        for limit, value, why in (("SPLIT_SHAPES", 3, "more than 3 filled shapes"), ("SPLIT_RINGS", 3, "more than 3 outlines, holes and pieces"),
                                  ("SPLIT_VOXELS", int(max(c[0] for c in cost.values())), "too large or too detailed"),
                                  ("SPLIT_CROSSINGS", int(max(c[1] for c in cost.values())), "too large or too detailed")):
            with monkeypatch.context() as m2:
                m2.setattr(ng.trace, limit, value)
                vol, blocks, o = loaded(ng, text)
                assert all(why in x["fixed"] for x in o.values()), (limit, {x["fixed"] for x in o.values()})
                for task in ("regions", "tissue"):                     # shown as without the split: the blocks hold every voxel
                    assert np.array_equal(composed(vol, blocks, list(o.values()), task), doc.label_sets[task].labels.get())
    for error in (MemoryError, ValueError):                              # a fill that fails within the limits
        def fails(doc, a, error=error):
            raise error("no room")
        with monkeypatch.context() as m:
            m.setattr(ng.trace, "_mask", staticmethod(lambda doc, a, fails=fails: fails(doc, a) if a.label_set == "regions" else fill(doc, a)))
            _vol, _blocks, o = loaded(ng, text)
            assert all("too large or too detailed" in o[s]["fixed"] for s in ("sbig", "shole", "sover")) and "mask" in o["stissue"]
    # at the limits as they are: shapes of many thousand vertices that zigzag over the plane, and one over a whole large plane
    doc = L.LabelDocument.from_dict(json.loads(text))
    zig = [[0.5 + 38 * (i % 2), 1 + i * 47 / 9990] for i in range(9990)] + [[39, 49], [39, 0.5]]
    for i in range(6):
        doc.add_annotation("polygon", 5, doc.annotations["sbig"].prov, {"plane": {"axis": "z", "position_um": i * 6.0 + 3.0},
                           "vertices_um": [[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in zig]}, ann_id=f"szig{i}", label_set="regions")
    _vol, _blocks, o = loaded(ng, L.canonical_json(doc.to_dict()))
    assert all("too large or too detailed" in x["fixed"] for x in o.values())             # the file's shapes, of both sets
    doc = L.LabelDocument(L.VolumeRef.from_dict({**VOLUME, "shape": [1, 8200, 8200]}))
    doc.add_label_set("regions", "regions")
    doc.add_annotation("polygon", 5, doc.add_provenance("human", annotator="tester"), {"plane": {"axis": "z", "position_um": 3.0},
                       "vertices_um": [[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in square(0, 0, 8199)]}, ann_id="swhole", label_set="regions")
    _vol, _blocks, o = loaded(ng, L.canonical_json(doc.to_dict()))
    assert "too large or too detailed" in o["swhole"]["fixed"]


def test_the_limits_of_the_split_count_what_a_fill_takes_and_are_never_a_reason_to_refuse_a_file(ng, monkeypatch):
    """Files that once passed the limits of the split and then took long or were refused (#262, second review): pieces of
    one shape far apart, many sets each within the limits, and many rings. They open as without the split, with the reason."""
    monkeypatch.setattr(ng.trace, "_mask", staticmethod(lambda doc, a: pytest.fail("filled")))
    big = {**VOLUME, "shape": [1, 8200, 8200]}

    def opened(doc):
        vol, blocks, o = loaded(ng, L.canonical_json(doc.to_dict()))
        for task in doc.label_sets:
            assert np.array_equal(composed(vol, blocks, list(o.values()), task), doc.label_sets[task].labels.get())
        return {x["fixed"] for x in o.values()}

    # two small pieces at opposite corners of a large plane: each ring's box is small, the mask around both is not
    doc = L.LabelDocument(L.VolumeRef.from_dict(big))
    doc.add_label_set("regions", "regions")
    p = doc.add_provenance("human", annotator="tester")
    doc.add_annotation("polygon", 5, p, {"plane": {"axis": "z", "position_um": 3.0}, "vertices_um": [[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in square(1, 1, 2)],
                       "rings_um": [[[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in square(8195, 8195, 2)]]}, ann_id="sfar", label_set="regions")
    for r in (1, 8195):
        doc.paint("regions", (slice(0, 1), slice(r + 1, r + 3), slice(r + 1, r + 3)), 5, p)
    assert opened(doc) == {"the filled shapes of the file are too large or too detailed to split the file into its shapes here"}
    # more than 1000 filled shapes in two sets, each with fewer
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    for s in ("regions", "tissue"):
        doc.add_label_set(s, s)
    p = doc.add_provenance("human", annotator="tester")
    for i in range(1001):
        doc.add_annotation("polygon", 5, p, {"plane": {"axis": "z", "position_um": (i % 10) * 6.0 + 3.0}, "vertices_um": [[4.5, 4.5], [4.5, 10.5], [10.5, 10.5]]},
                           ann_id=f"s{i:04d}", label_set=("regions", "tissue")[i % 2])
    assert opened(doc) == {"the file has more than 1000 filled shapes, too many to split it into its shapes here"}
    # many sets, each within the limits: they count together
    doc = L.LabelDocument(L.VolumeRef.from_dict({**VOLUME, "shape": [10, 2000, 2000]}))
    p = doc.add_provenance("human", annotator="tester")
    for s in range(20):
        doc.add_label_set(f"regions__{s}", "regions")
        doc.add_annotation("polygon", 5, p, {"plane": {"axis": "z", "position_um": 3.0}, "vertices_um": [[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in square(0, 0, 1999)]},
                           ann_id=f"s{s:02d}", label_set=f"regions__{s}")
    assert all(ng.trace._fill_cost(doc, a)[0] < ng.trace.SPLIT_VOXELS for a in doc.annotations.values())
    assert opened(doc) == {"the filled shapes of the file are too large or too detailed to split the file into its shapes here"}
    # one shape of 3001 small rings, each filled on its own
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    doc.add_label_set("regions", "regions")
    tri = [[[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in ((i + h, j + h), (i + h, j + h + 0.4), (i + h + 0.4, j + h))]
           for i in range(39) for j in range(49) for h in (0, 0.5)][:3001]
    doc.add_annotation("polygon", 5, doc.add_provenance("human", annotator="tester"), {"plane": {"axis": "z", "position_um": 3.0},
                       "vertices_um": tri[0], "rings_um": tri[1:]}, ann_id="srings", label_set="regions")
    assert opened(doc) == {"the filled shapes of the file have more than 3000 outlines, holes and pieces, too many to split it into its shapes here"}



def test_outlines_around_the_tissue_on_every_plane_of_level_5_fit_the_limits_of_the_split(ng):
    """70 outlines around a tissue section, one on each plane of a level-5 grid (72 x 697 x 1588 voxels), can be edited:
    their boxes take more than 16 million voxels together, and fit the limit of the file (second review of #262)."""
    doc = L.LabelDocument(L.VolumeRef.from_dict({**VOLUME, "shape": [72, 697, 1588]}))
    doc.add_label_set("regions", "regions")
    p = doc.add_provenance("human", annotator="tester")
    t = np.linspace(0, 2 * np.pi, 400, endpoint=False)
    ring = [[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in np.round(np.stack([348 + 300 * np.sin(t), 794 + 700 * np.cos(t)], 1), 1)]
    for i in range(70):
        doc.add_annotation("polygon", 5, p, {"plane": {"axis": "z", "position_um": i * 6.0 + 3.0}, "vertices_um": ring},
                           ann_id=f"s{i:02d}", label_set="regions")
    costs = ng.trace._costs(doc)
    assert "why" not in costs and len(costs["boxes"]) == 70
    assert sum(ng.trace._fill_cost(doc, a)[0] for a in doc.annotations.values()) > 16_000_000


def test_the_check_against_the_library_fill_works_row_by_row(ng):
    """`_library_fills` gives what allineate.labels fills, for an outline of almost as many points as a polygon may have, and
    without testing every point against every edge: for one row of points it needs a fill's memory, not points x edges."""
    import tracemalloc
    doc = L.LabelDocument(L.VolumeRef.from_dict({**VOLUME, "shape": [2, 40, 5010]}))
    doc.add_label_set("regions", "regions")
    teeth = [[[31.5, 0.5 + 2 * k], [31.5, 1.5 + 2 * k], [3.5, 1.5 + 2 * k], [3.5, 2.5 + 2 * k]] for k in range(2496)]
    comb = [[0.5, 0.5], *(v for t in teeth for v in t), [0.5, 4992.5]]                # 9,986 points
    doc.add_annotation("polygon", 5, doc.add_provenance("human", annotator="tester"), {"plane": {"axis": "z", "position_um": 3.0},
                       "vertices_um": [[r * 3.0 + 1.5, c * 3.0 + 1.5] for r, c in comb]}, ann_id="scomb", label_set="regions")
    a = doc.annotations["scomb"]
    m, region = L.annotation_mask(a, doc.volume)
    want = np.zeros(doc.volume.shape, bool)
    want[region] = m
    every = np.argwhere(np.ones((40, 5010), bool))
    assert np.array_equal(ng.trace._library_fills(doc, a, every), want[0][tuple(every.T)]) and want.any()
    row = np.argwhere(np.ones((1, 5010), bool)) + [20, 0]
    tracemalloc.start()
    try:
        got = ng.trace._library_fills(doc, a, row)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert np.array_equal(got, want[0][20]) and peak < 8e6, peak                     # points x edges x 8 bytes: 400 MB


def test_many_small_shapes_over_many_chunks_split_chunk_by_chunk(ng, monkeypatch):
    """Small shapes in many chunks of a section at a fine level stay editable: the split compares only what the shapes
    cover, chunk by chunk, and an edit rewrites only the chunks where the shape was and is."""
    vol = {**VOLUME, "shape": [32, 1024, 768]}
    doc = L.LabelDocument(L.VolumeRef.from_dict(vol))
    doc.add_label_set("regions", "regions")
    p = doc.add_provenance("human", annotator="tester", tool="allineate.trace")
    for i in range(48):                                                  # one in each chunk of plane 4, and one over four chunks
        drawn(ng, doc, f"s{i:02d}", 5 + i % 2, p, square(128 * (i // 6) + 20, 128 * (i % 6) + 20, 12), plane=(1024, 768),
              created=f"2026-12-20T12:00:{i:02d}.000Z")
    drawn(ng, doc, "scross", 6, p, square(120, 120, 16), plane=(1024, 768), created="2026-12-20T12:01:00.000Z")
    text = L.canonical_json(doc.to_dict())
    v, blocks, o = loaded(ng, text)
    assert not any("fixed" in x for x in o.values()) and not blocks
    assert np.array_equal(composed(v, blocks, list(o.values()), "regions"), doc.label_sets["regions"].labels.get())
    e = page_edit(ng, o["s07"], square(128 + 30, 128 + 30, 12))
    r0, c0, m, _poly = ng.trace.fill(np.asarray(e["shape"]["vertices"], float), (1024, 768))
    e["box"], e["data"] = [4, r0, c0, 1, *m.shape], m.reshape(-1)
    out = page_export(ng, v, [e], text)
    back = L.LabelDocument.from_dict(out)
    before = doc.label_sets["regions"]
    after = back.label_sets["regions"]
    changed = {k for k in {*before.labels.data, *after.labels.data}
               if not np.array_equal(before.labels.data.get(k, 0), after.labels.data.get(k, 0))
               or not np.array_equal(before.prov.data.get(k, 0), after.prov.data.get(k, 0))}
    assert changed == {(0, 1, 1)}
    _v, _blocks, o2 = loaded(ng, L.canonical_json(out))
    assert not any("fixed" in x for x in o2.values())
    # a set whose voxels do not match stops at its first chunk that does not: the shapes of the later chunks are not filled
    doc.label_sets["regions"].labels.data.clear(); doc.label_sets["regions"].prov.data.clear()
    calls, mask = [], ng.trace._mask
    monkeypatch.setattr(ng.trace, "_mask", staticmethod(lambda d, a: calls.append(a.id) or mask(d, a)))
    _v, _blocks, o3 = loaded(ng, L.canonical_json(doc.to_dict()))
    assert all("never painted" in x["fixed"] for x in o3.values())
    assert 0 < len(calls) <= 2, calls


def test_omit_my_current_name_covers_who_edited_a_shape_in_an_earlier_session(ng):
    text = saved_session(ng)
    vol, _blocks, o = loaded(ng, text)
    first = L.canonical_json(page_export(ng, vol, [page_edit(ng, o["sbig"], [[7, 6], [7, 26], [27, 26], [27, 6]])], text))
    vol, _blocks, o = loaded(ng, first)
    later = page_edit(ng, o["sover"], square(21, 21, 10), by="anonymous")  # a later session, saved with "Omit my current name"
    out = page_export(ng, vol, [later], first, annotator="anonymous", omit="editor-b")
    new = by_id(out)
    assert [r["by"] for r in new["sbig"]["properties"]["records"]] == [r["by"] for r in new["sover"]["properties"]["records"]] == ["anonymous"]
    assert [r["by"] for r in by_id(page_export(ng, vol, [later], first, annotator="anonymous"))["sbig"]["properties"]["records"]] == ["editor-b"]
    # an older file's edited_by (#254), which is read and no longer written: the same
    old = json.loads(first)
    for a in old["annotations"]:
        if a["id"] == "sbig":
            a["properties"] = {**{k: v for k, v in a["properties"].items() if k != "records"}, "edited_by": "editor-b", "edited": "2026-12-22T09:00:00.000Z"}
    if isinstance(old.get("version"), dict):
        old["version"]["content_hash"] = L.stored_hash(old)             # as that page committed it
    vol, _blocks, o = loaded(ng, L.canonical_json(old))
    assert o["sbig"]["edited_by"] == "editor-b"
    out = by_id(page_export(ng, vol, [page_edit(ng, o["sover"], square(21, 21, 10), by="anonymous")], L.canonical_json(old), annotator="anonymous", omit="editor-b"))
    assert out["sbig"]["properties"]["edited_by"] == "anonymous" and "records" not in out["sbig"]["properties"]


# ---- who made the first draft survives every step (issue #254; satra on #451): save, open, an edit by a second person, save,
# and a merge of the result
def first_draft(ng, traced):
    """A document of alice: two filled shapes of one label (traced by this page, or another tool's polygons without author)."""
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    doc.add_label_set("regions", "regions")
    p = doc.add_provenance("human", annotator="alice", tool="allineate.trace" if traced else "another tool")
    props = {"tool": "trace", "kind": "polygon", "mode": "add", "level": 1, "fill": True} if traced else {}
    for i, (sid, v) in enumerate((("s1", square(5, 5, 12)), ("s2", square(22, 30, 8)))):
        drawn(ng, doc, sid, 5, p, v, properties=props, created=T.format(i), author="alice" if traced else None)
    return L.canonical_json(doc.to_dict())


def someone_else(ng):
    """bob's document of the same volume, to merge with."""
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    doc.add_label_set("regions", "regions")
    drawn(ng, doc, "s1", 5, doc.add_provenance("human", annotator="bob"), square(6, 6, 12), created=T.format(0), author="bob")
    return doc


def test_the_records_of_deleted_shapes_stay_in_the_file_with_those_deleted_here(ng):
    """The records of shapes that are no longer in the file (label schema 1.5.0, #451) stay in it: the export writes them with
    those of the shapes deleted here, each once; Omit my current name covers who deleted a shape. More than a file can hold
    are not saved."""
    d = json.loads(saved_session(ng))
    old = [{"id": "hist-0001", "shape": "sgone", "by": "ana", "at": "2026-12-20T09:00:00.000Z", "kind": "shape.delete", "of": "sgone"}]
    d["records"] = old
    if isinstance(d.get("version"), dict):
        d["version"]["content_hash"] = L.stored_hash(d)
    text = L.canonical_json(d)
    vol, _blocks, o = loaded(ng, text)
    new = [{"id": "hist-0002", "shape": "sover", "by": "editor-b", "at": "2026-12-22T09:00:00.000Z", "kind": "shape.delete", "of": "sover",
            "author": o["sover"]["author"]}]
    out = page_export(ng, vol, [removal("sover")], text, gone=new)
    assert out["records"] == [*old, *new] and "sover" not in by_id(out) and L.validate(out) == []
    out = page_export(ng, vol, [removal("sover")], text, annotator="anonymous", omit="editor-b", gone=new)
    assert [r["by"] for r in out["records"]] == ["ana", "anonymous"]
    assert page_export(ng, vol, [], text)["records"] == old                # nothing deleted here: the file's stay
    many = [{**new[0], "id": f"hist-{i:06d}", "shape": f"s{i}", "of": f"s{i}"} for i in range(L.LIMITS["records"])]
    with pytest.raises(L.SchemaError, match="more than a label file can hold"):
        page_export(ng, vol, [removal("sover")], text, gone=many)


def test_a_record_of_a_deleted_shape_that_breaks_a_rule_is_not_lost_when_the_page_saves(ng):
    """One that another program wrote (here its time has no milliseconds): this version does not read it, and it stays under
    `extra` when the page opens and saves the file, once, also when that file is opened and saved again."""
    d = json.loads(saved_session(ng))
    good = {"id": "hist-0001", "shape": "sgone", "by": "ana", "at": "2026-12-20T09:00:00.000Z", "kind": "shape.delete", "of": "sgone"}
    wrong = {**good, "id": "hist-0002", "shape": "sold", "of": "sold", "at": "2026-12-20T09:00:00Z"}
    d["records"] = [good, wrong]
    if isinstance(d.get("version"), dict):
        d["version"]["content_hash"] = L.stored_hash(d)
    text = L.canonical_json(d)
    vol, _blocks, _o = loaded(ng, text)
    for edits in ([], [removal("sover")]):
        out = page_export(ng, vol, edits, text)
        assert out["records"] == [good] and out["extra"]["records"] == [wrong] and L.validate(out) == []
        saved = L.canonical_json(out)
        again = page_export(ng, loaded(ng, saved)[0], [], saved)
        assert again["records"] == [good] and again["extra"] == out["extra"]


def merged(ng, text):
    from allineate import merge as M
    m = M.merge_documents({"lab1": L.LabelDocument.from_dict(json.loads(text)), "lab2": someone_else(ng)},
                          merged_by="dave", date="2026-12-24", doc_id="m1").doc
    return L.canonical_json(m.to_dict())


def test_a_merged_file_keeps_the_list_of_each_label_and_saves_as_it_was(ng):
    # a set of a merged file is named after its person (regions__lab1); the list of its labels is its task's (issue #453)
    m = merged(ng, first_draft(ng, traced=False))
    assert set(json.loads(m)["label_sets"]) == {"regions__lab1", "regions__lab2", "regions__candidate", "tissue__candidate"}
    vol, blocks, o = loaded(ng, m)
    assert {s: (x["task"], x["label"], x["author"], "fixed" in x) for s, x in o.items()} == {
        s: (f"regions__{who}", {"source": "list", "list": "regions", "text": "cortex", "class": 5}, name, False)
        for s, who, name in (("lab1/s1", "lab1", "alice"), ("lab1/s2", "lab1", "alice"), ("lab2/s1", "lab2", "bob"))}
    assert {b["task"] for b in blocks} == {"regions__candidate", "tissue__candidate"}   # the shapes bring the voxels of the persons' sets
    assert L.canonical_json(page_export(ng, vol, [], m)) == m
    # an edit in one person's set: the others and the computed ones stay, and a label that no file may hold becomes the list's own
    e = page_edit(ng, o["lab1/s1"], square(8, 8, 12))
    e["shape"]["label"] = {"source": "ontology", "text": "cortex"}
    out, was = page_export(ng, vol, [e], m), json.loads(m)
    assert L.validate(out) == [] and by_id(out)["lab1/s1"]["label"] == {"source": "list", "list": "regions", "text": "cortex", "class": 5}
    assert [n for n, s in was["label_sets"].items() if out["label_sets"][n] != s] == ["regions__lab1"]
    assert {i for i, a in by_id(was).items() if by_id(out)[i] != a} == {"lab1/s1"}


def test_a_merge_of_two_zoom_levels_opens_on_the_finer_one_and_says_why_the_coarser_shapes_stay(ng):
    # each file as the page writes it, bob's at the next coarser level: the grid is the finer file's own (issue #453)
    from allineate import merge as M
    bob = L.LabelDocument(L.VolumeRef.from_dict({**VOLUME, "shape": [5, 20, 25], "voxel_size_um": [12.0, 6.0, 6.0],
                                                 "origin_um": [6.0, 3.0, 3.0], "level": 2}))
    bob.add_label_set("regions", "regions")
    prov = bob.add_provenance("human", annotator="bob", tool="allineate.trace")
    verts = [[2, 2], [2, 9], [9, 9], [9, 2]]
    bob.add_annotation("polygon", 5, prov, {"plane": {"axis": "z", "position_um": 2 * 12.0 + 6.0},
                                            "vertices_um": [[r * 6.0 + 3.0, c * 6.0 + 3.0] for r, c in verts]}, ann_id="b1", label_set="regions",
                       properties={"tool": "trace", "kind": "polygon", "mode": "add", "level": 2, "fill": True}, created=T.format(1), author="bob")
    r0, c0, m, _ = ng.trace.fill(np.asarray(verts, float), (20, 25))
    bob.paint("regions", (slice(2, 3), slice(r0, r0 + m.shape[0]), slice(c0, c0 + m.shape[1])), 5, prov, mask=m[None] > 0)
    alice = L.LabelDocument(L.VolumeRef.from_dict({**VOLUME, "shape": [9, 39, 49]}))
    alice.add_label_set("regions", "regions")
    drawn(ng, alice, "a1", 5, alice.add_provenance("human", annotator="alice", tool="allineate.trace"), square(5, 5, 12), plane=(39, 49),
          author="alice", created=T.format(0), properties={"tool": "trace", "kind": "polygon", "mode": "add", "level": 1, "fill": True})
    text = L.canonical_json(M.merge_documents({"alice": alice, "bob": bob}, merged_by="dave", date="2026-12-24").doc.to_dict())
    got, blocks, o = loaded(ng, text)
    assert got == alice.volume.to_dict()
    assert "fixed" not in o["alice/a1"] and "mask" in o["alice/a1"]                          # alice's can be edited as before
    assert o["bob/b1"]["fixed"] == "shapes of label set regions__bob were drawn at level 2 of the image, and this file has level 1"
    # bob's outline lies on his voxels, and his voxels where he drew them
    assert o["bob/b1"]["index"] in (4, 5) and o["bob/b1"]["vertices"][0] == [4.5, 4.5]
    his = np.argwhere(composed(got, blocks, list(o.values()), "regions__bob"))
    assert his.min(0).tolist() == [4, 2 * r0, 2 * c0] and len(his) == 8 * (m > 0).sum()


def test_a_new_shape_in_a_merged_file_goes_into_the_set_of_its_person_and_accepts_nothing(ng):
    # the page names the set (packages/annotate/src/trace.ts, personSet); a set `regions` would mean that a reviewer accepted it (issue #453)
    from allineate import merge as M
    result = M.merge_documents({"lab1": L.LabelDocument.from_dict(json.loads(first_draft(ng, traced=True))), "lab2": someone_else(ng)},
                               merged_by="dave", date="2026-12-24", doc_id="m1")
    m = L.canonical_json(result.doc.to_dict())
    new = {**stroke(ng, "regions__ana-m", 5, "add", square(25, 5, 8)), "shape": {
        "id": "s9", "kind": "polygon", "closed": True, "fill": True, "mode": "add", "cls": 5, "axis": "z", "index": 4, "vertices": square(25, 5, 8),
        "label": {"source": "list", "list": "regions", "class": 5, "text": "cortex"}, "author": "Ana M.", "created": T.format(9)}}
    vol, _blocks, _o = loaded(ng, m)
    out, was = page_export(ng, vol, [new], m, annotator="Ana M."), json.loads(m)
    assert L.validate(out) == [] and by_id(out)["s9"]["label"]["class"] == 5
    assert set(out["label_sets"]) - set(was["label_sets"]) == {"regions__ana-m"} and out["label_sets"]["regions__ana-m"]["task"] == "regions"
    assert all(out["label_sets"][n] == s for n, s in was["label_sets"].items())
    doc = L.LabelDocument.from_dict(out)
    with pytest.raises(L.SchemaError):                                     # not truth, by its name
        L.evaluation_labels(doc, "regions__ana-m", strict=True)
    result.doc = doc
    M.accept(result, "regions", reviewer="carol", date="2026-12-24")       # and the computed set can still be accepted
    assert "regions" in doc.label_sets
    # opened again, it is a shape like any other, also when it went into the set that the person has
    own = page_export(ng, vol, [{**new, "task": "regions__lab2"}], m, annotator="bob")
    for d, name in ((out, "regions__ana-m"), (own, "regions__lab2")):
        _vol, _blocks, o = loaded(ng, L.canonical_json(d))
        assert o["s9"]["task"] == name and "fixed" not in o["s9"] and "fixed" not in o["lab2/s1"]


def test_the_first_author_stays_through_edits_saves_and_a_merge_when_the_file_has_no_author_key(ng):
    text = first_draft(ng, traced=False)
    vol, _blocks, o = loaded(ng, text)
    assert o["s1"]["author"] == "alice"
    one = L.canonical_json(page_export(ng, vol, [page_edit(ng, o["s1"], square(6, 6, 12))], text))       # editor-b moves it
    vol, _blocks, o = loaded(ng, one)
    assert o["s1"]["author"] == "alice" and [r["by"] for r in o["s1"]["records"]] == ["editor-b"] and o["s1"]["prov"]["annotator"] == "editor-b"
    e = page_edit(ng, o["s1"], square(7, 6, 12), by="editor-c")                                           # a second person
    two = page_export(ng, vol, [e], one, annotator="editor-c")
    a = by_id(two)["s1"]
    assert a["author"] == "alice" and [r["by"] for r in a["properties"]["records"]] == ["editor-b", "editor-c"] and "edited_by" not in a["properties"]
    assert a["properties"]["records"][1]["from"]["annotator"] == "editor-b"                              # what editor-c's edit replaced
    assert "author" not in by_id(two)["s2"]                                                               # nobody edited it
    vol, _blocks, o = loaded(ng, L.canonical_json(two))
    assert (o["s1"]["author"], o["s2"]["author"]) == ("alice", "alice")
    # merged with bob's labels: still alice's, also edited in the merged file
    m = merged(ng, L.canonical_json(two))
    vol, _blocks, o = loaded(ng, m)
    assert (o["lab1/s1"]["author"], [r["by"] for r in o["lab1/s1"]["records"]], o["lab2/s1"]["author"]) == ("alice", ["editor-b", "editor-c"], "bob")
    # a shape nobody edited has no author key: its record's annotator is now the merge's key, and alice is in params.identity
    rec = {p["id"]: p for p in json.loads(m)["provenance"]}[by_id(json.loads(m))["lab1/s2"]["prov"]]
    assert (rec["annotator"], rec["params"]["identity"]["annotator"], o["lab1/s2"]["author"]) == ("lab1", "alice", "alice")
    later = page_export(ng, vol, [page_edit(ng, o["lab1/s2"], square(23, 30, 8), by="dave")], m, annotator="dave")
    assert by_id(later)["lab1/s2"]["author"] == "alice"
    unnamed = json.loads(m)                                              # saved without names: the identity goes, as do the names
    for p in unnamed["provenance"]:
        p.get("params", {}).pop("identity", None)
        p["annotator"] = "anonymous" if p.get("annotator") else p.get("annotator")
    _vol, _blocks, o2 = loaded(ng, L.canonical_json(unnamed))
    assert o2["lab1/s2"]["author"] == "anonymous"
    out = page_export(ng, vol, [page_edit(ng, o["lab1/s1"], square(8, 6, 12), by="dave")], m, annotator="dave")
    assert by_id(out)["lab1/s1"]["author"] == "alice"
    _vol, _blocks, o = loaded(ng, L.canonical_json(out))
    assert o["lab1/s1"]["author"] == "alice" and [r["by"] for r in o["lab1/s1"]["records"]][-1] == "dave"


def test_a_new_name_or_color_never_takes_the_record_through_saves_and_a_merge(ng):
    text = first_draft(ng, traced=True)
    first = json.loads(text)
    alice = by_id(first)["s1"]["prov"]
    vol, _blocks, o = loaded(ng, text)
    named = page_edit(ng, o["s1"], kind="shape.name")
    named["shape"].update(name="left", color="#12ab34")
    took = page_edit(ng, o["s2"])                                        # the same label: it takes the new color, nothing else
    took.pop("edited"); took.pop("records")
    took["shape"].update(color="#12ab34")
    one = L.canonical_json(page_export(ng, vol, [named, took], text))
    vol, _blocks, o = loaded(ng, one)
    e = page_edit(ng, o["s1"], by="editor-c", kind="shape.name")         # a second person: a new name and color again
    e["shape"].update(name="left part", color="#3456cd")
    two = page_export(ng, vol, [e], one, annotator="editor-c")
    a = by_id(two)["s1"]
    assert (a["prov"], a["author"], [r["by"] for r in a["properties"]["records"]], a["properties"]["name"]) == (alice, "alice", ["editor-b", "editor-c"], "left part")
    assert by_id(two)["s2"]["prov"] == alice and "records" not in by_id(two)["s2"]["properties"]
    assert two["label_sets"] == first["label_sets"] and two["provenance"] == first["provenance"]          # no repaint, no new record
    # merged with bob's labels: alice's record (her name kept in it) still holds the shape and its voxels; a new name in the
    # merged file keeps it too
    m = merged(ng, L.canonical_json(two))
    md = json.loads(m)
    rec = {p["id"]: p for p in md["provenance"]}[by_id(md)["lab1/s1"]["prov"]]
    assert rec["source"] == "human" and rec["params"]["identity"]["annotator"] == "alice"
    doc = L.LabelDocument.from_dict(md)
    lab, prov = doc.class_and_prov("regions__lab1")
    assert set(np.unique(prov[lab > 0]).tolist()) == {rec["id"]}
    vol, _blocks, o = loaded(ng, m)
    e = page_edit(ng, o["lab1/s1"], by="dave")
    e["shape"]["name"] = "left, merged"
    out = page_export(ng, vol, [e], m, annotator="dave")
    assert by_id(out)["lab1/s1"]["prov"] == rec["id"] and out["label_sets"] == md["label_sets"] and out["provenance"] == md["provenance"]


def said(sid, n, by="Ana", start=0):
    """`n` comments on shape `sid`, as #462 writes them (docs/labels/SCHEMA.md, "Comments")."""
    return [{"id": f"note_{sid}_{i:03d}", "shape": sid, "by": by, "at": f"2026-12-25T21:18:{i:02d}.000Z", "kind": "comment.add",
             "text": f"note {i} on {sid}"} for i in range(start, start + n)]


def test_comments_stay_with_a_loaded_shape_through_the_split_edits_a_delete_saves_and_a_merge(ng):
    # what people said about a shape (#462: properties.records) stays with it, and a shape with comments is as free as one without
    talk = {sid: said(sid, 2) for sid in ("sbig", "sover", "sline", "stissue")}
    text = saved_session(ng, talk)
    before = json.loads(text)
    assert L.validate(before) == [] and {s: a["properties"].get("records") for s, a in by_id(before).items() if s in talk} == talk
    vol0, blocks0, o0 = loaded(ng, saved_session(ng))
    vol, blocks, o = loaded(ng, text)
    # the split: each shape comes with its comments, and otherwise as it comes without them (its own voxels, nothing fixed)
    assert {s: x.get("records") for s, x in o.items()} == {s: talk.get(s) for s in o0} and not any("fixed" in x for x in o.values())
    for s in o0:
        assert {k: v for k, v in o[s].items() if k not in ("records", "mask")} == {k: v for k, v in o0[s].items() if k != "mask"}
        assert ("mask" in o[s]) == ("mask" in o0[s])
    for task in ("regions", "tissue"):
        assert np.array_equal(composed(vol, blocks, list(o.values()), task), composed(vol0, blocks0, list(o0.values()), task))
    # edits: a moved shape that was also commented on here, a renamed line, a deleted shape, a comment on an untouched shape
    big_said, tissue_said = [*talk["sbig"], *said("sbig", 1, by="editor-b", start=2)], [*talk["stissue"], *said("stissue", 1, by="editor-b", start=2)]
    big = page_edit(ng, o["sbig"], [[7, 6], [7, 26], [27, 26], [27, 6]])
    big["shape"]["records"] = big_said                                   # the page sends a shape with its comments
    line = page_edit(ng, o["sline"])
    line["shape"].update(name="edge", records=o["sline"]["records"])
    out = page_export(ng, vol, [big, line, removal("sover")], text, records={"sbig": big_said, "stissue": tissue_said})
    assert L.validate(out) == []
    old, new = by_id(before), by_id(out)
    assert new["sbig"]["properties"]["records"] == big_said and "edited_by" not in new["sbig"]["properties"]
    assert new["sbig"]["geometry"] != old["sbig"]["geometry"]
    assert new["sline"]["properties"]["records"] == line["records"] and line["records"][:-1] == talk["sline"] and new["sline"]["properties"]["name"] == "edge"
    # the deleted shape takes its comments with it; the shape that was only commented on changes in its comments alone
    assert "sover" not in new and not any(r["shape"] == "sover" for a in out["annotations"] for r in a["properties"].get("records", []))
    assert new["stissue"]["properties"] == {**old["stissue"]["properties"], "records": tissue_said}
    assert {k: v for k, v in new["stissue"].items() if k != "properties"} == {k: v for k, v in old["stissue"].items() if k != "properties"}
    assert out["label_sets"]["tissue"] == before["label_sets"]["tissue"]
    for sid in ("shole", "sopen"):
        assert L.canonical_json(new[sid]) == L.canonical_json(old[sid])
    # opened again: the comments are there, the shapes still split, and a save without edits changes nothing
    one = L.canonical_json(out)
    vol, _blocks, o = loaded(ng, one)
    assert {s: x.get("records") for s, x in o.items()} == {"sbig": big_said, "shole": None, "sline": line["records"], "sopen": None, "stissue": tissue_said}
    assert not any("fixed" in x for x in o.values()) and [s for s in o if "mask" in o[s]] == ["sbig", "shole", "stissue"]
    assert L.LabelDocument.from_dict(page_export(ng, vol, [], one)).content_hash() == L.LabelDocument.from_dict(out).content_hash()
    e = page_edit(ng, o["sbig"], [[5, 5], [5, 25], [25, 25], [25, 5]], by="editor-c")               # moved back by another person
    e["shape"]["records"] = o["sbig"]["records"]
    two = L.canonical_json(page_export(ng, vol, [e], one, annotator="editor-c"))
    big_now = e["records"]                                               # the comments, and who moved it back (#451)
    assert by_id(json.loads(two))["sbig"]["properties"]["records"] == big_now and big_now[:-1] == big_said
    # merged with bob's labels: each shape keeps its comments (with the id it had, #469), and can still be edited
    m = merged(ng, two)
    md = by_id(json.loads(m))
    assert md["lab1/sbig"]["properties"]["records"] == big_now and md["lab1/stissue"]["properties"]["records"] == tissue_said
    vol, _blocks, o = loaded(ng, m)
    assert o["lab1/sbig"]["records"] == big_now and "fixed" not in o["lab1/sbig"] and "mask" in o["lab1/sbig"]
    e = page_edit(ng, o["lab1/sbig"], [[6, 5], [6, 25], [26, 25], [26, 5]], by="dave")
    e["shape"]["records"] = o["lab1/sbig"]["records"]
    out = page_export(ng, vol, [e], m, annotator="dave")
    assert L.validate(out) == [] and by_id(out)["lab1/sbig"]["properties"]["records"] == e["records"] and e["records"][:-1] == big_now


@pytest.mark.parametrize("how", ["mode", "fill"])
def test_a_models_shape_keeps_its_voxels_and_record_when_its_mode_or_fill_changes(ng, how):
    # a shape that is not a person's (`_not_a_person`) keeps its voxels: a change that would erase or unfill them is refused
    doc = L.LabelDocument(L.VolumeRef.from_dict(VOLUME))
    doc.add_label_set("regions", "regions")
    p = doc.add_provenance("pseudo", tool="a model")
    drawn(ng, doc, "s1", 5, p, square(5, 5, 12), properties={"tool": "trace", "kind": "polygon", "mode": "add", "level": 1, "fill": True},
          created=T.format(0))
    text = L.canonical_json(doc.to_dict())
    vol, _blocks, o = loaded(ng, text)
    assert "made by a model" in o["s1"]["made"]
    e = page_edit(ng, o["s1"])
    if how == "mode":
        e["shape"]["mode"], e["fill"] = "subtract", 0
    else:
        e["shape"]["fill"], e["data"], e["box"], e["fill"] = False, np.zeros(0, np.uint8), [0] * 6, None
    with pytest.raises(L.SchemaError, match="so its voxels cannot be changed here"):
        page_export(ng, vol, [e], text)


def test_copies_of_one_shape_in_a_merged_file_open_and_save_with_one_thread(ng):
    """A merged file with a shape from two files (#469): the page gets both outlines, each with the id it had (`same`) and
    the comments of both, and when one copy is edited, the saved file has the edit in the history of that copy alone."""
    from allineate import merge as M
    files = {k: L.LabelDocument.from_dict(json.loads(saved_session(ng, {"sbig": said("sbig", 1, by=who, start=i)})))
             for i, (k, who) in enumerate((("lab1", "Ana"), ("lab2", "Ben")))}
    text = L.canonical_json(M.merge_documents(files, merged_by="dave", date="2026-12-24", doc_id="m1").doc.to_dict())
    vol, _blocks, o = loaded(ng, text)
    both = [*said("sbig", 1), *said("sbig", 1, by="Ben", start=1)]
    assert o["lab1/sbig"]["same"] == o["lab2/sbig"]["same"] == "sbig" and o["lab1/sbig"]["records"] == o["lab2/sbig"]["records"] == both
    assert o["lab1/sline"]["same"] == "sline" and "records" not in o["lab1/sline"] and not any("left_out" in x for x in o.values())
    e = page_edit(ng, o["lab1/sbig"], [[7, 6], [7, 26], [27, 26], [27, 6]])
    out = page_export(ng, vol, [e], text)
    assert L.validate(out) == []
    new = by_id(out)
    in_time = sorted(e["records"], key=lambda r: (r["at"], r["id"], r["kind"]))                   # as the page reads them
    assert new["lab1/sbig"]["properties"]["records"] == in_time and e["records"][:-1] == both
    assert new["lab2/sbig"]["properties"]["records"] == both                                    # the other copy: not edited
    assert new["lab1/sbig"]["geometry"] != new["lab2/sbig"]["geometry"]                        # each copy keeps its own outline


# ---- groups of many small objects (issue #681)
RUN_RECORD = {"source": "pseudo", "tool": "allineate.run", "tool_version": "det@abababababab", "date": "2026-01-02T03:04:05.678Z",
              "params": {"model": "det", "weights_sha256": "ab" * 32, "objects": 3, "covered_mm2": 0.42, "kept": "all at once"},
              "notes": "A model found these objects, and a person kept them."}
CELL_VOLUME = {"shape": [10, 300, 290], "voxel_size_um": [2.0, 1.0, 1.0], "origin_um": [0, 0, 0], "level": 1}


def group(runs, first=1, prov=RUN_RECORD, task="cells", cls=2):
    data = np.asarray(runs, "<u4").tobytes()
    return {"task": task, "cells": {"cls": cls, "first": first}, "box": [0] * 6, "fill": None, "prov": prov, "data": np.frombuffer(data, np.uint8)}


def by_js(ng, edits, base=None, volume=CELL_VOLUME):
    parts, meta, off = [], [], 0
    for e in edits:
        d = np.asarray(e.get("data", ()), np.uint8)
        meta.append({**{k: v for k, v in e.items() if k != "data"}, "offset": off, "length": int(d.size)})
        parts.append(d); off += d.size
    return ng.trace.document_js(json.dumps(volume), json.dumps(meta), (np.concatenate(parts) if parts else np.zeros(0, np.uint8)).tobytes(), "tester", "doc1", base)


def shown(ng, text):
    meta, data = ng.trace.load_js(text)
    out = []
    for c in json.loads(meta)["cells"]:
        if "length" in c:
            c["runs"] = data[c["offset"]:c["offset"] + c["length"]].tobytes()
            c["runs"] = np.frombuffer(c["runs"], "<u4").reshape(-1, 5)
        out.append(c)
    return out


def dense(runs, shape=(10, 300, 290)):
    out = np.zeros(shape, np.uint32)
    for z, y, x, n, i in np.asarray(runs).tolist():
        out[z, y, x:x + n] = i
    return out


RUNS = [[0, 5, 3, 4, 1], [1, 5, 3, 2, 1], [3, 127, 100, 60, 2], [4, 128, 100, 190, 2], [9, 299, 289, 1, 3]]   # over the sides of chunks, to the last voxel


def test_a_group_of_nuclei_is_an_instance_set_with_the_record_of_the_model(ng):
    text = by_js(ng, [group(RUNS), stroke(ng, "regions", 5, "add", [[3, 3], [3, 30], [20, 30], [20, 3]])])
    d = json.loads(text)
    doc = L.LabelDocument.from_dict(d)
    assert not L.validate_deep(doc)
    ls = doc.label_sets["cells"]
    assert (ls.kind, ls.task, ls.labels.chunks) == ("instance", "cells", (4, 128, 128))
    assert np.array_equal(ls.labels.get(), dense(RUNS))
    pids = {r["prov"] for r in ls.instances.values()}
    assert len(ls.instances) == 3 and len(pids) == 1 and {r["class"] for r in ls.instances.values()} == {2}
    p = doc.provenance[pids.pop()].to_dict()
    assert {k: p[k] for k in RUN_RECORD} == RUN_RECORD
    assert d["label_sets"]["cells"]["instances"]["2"]["class"] == "nucleus_soma"
    assert {x["source"] for x in d["provenance"]} == {"pseudo", "human"}   # the shape of the person keeps its own


def test_a_group_opens_as_one_entry_and_is_saved_again_as_it_was(ng):
    text = by_js(ng, [group(RUNS)])
    (g,) = shown(ng, text)
    assert (g["task"], g["cls"], g["n"], g["first"], g["last"], g["top"], g["chunks"]) == ("cells", 2, 3, 1, 3, 3, [4, 128, 128])
    assert g["prov"]["params"]["covered_mm2"] == 0.42 and np.array_equal(dense(g["runs"]), dense(RUNS))
    assert len(ng.trace.load(json.loads(text))) == 3
    again = json.loads(by_js(ng, [], text))
    assert again["label_sets"] == json.loads(text)["label_sets"] and again["provenance"] == json.loads(text)["provenance"]


def test_a_second_group_joins_the_set_of_the_file_and_each_can_be_taken_out(ng):
    text = by_js(ng, [group(RUNS)])
    other = {**RUN_RECORD, "date": "2026-01-03T00:00:00Z"}
    # the page numbers on (4); a number that is there already moves the whole group up
    for first in (4, 1):
        two = by_js(ng, [group([[0, 50, 50, 3, first], [0, 60, 50, 3, first + 1]], first, other)], text)
        a, b = shown(ng, two)
        assert [(x["n"], x["first"], x["last"]) for x in (a, b)] == [(3, 1, 3), (2, 4, 5)] and a["top"] == b["top"] == 5
    left = by_js(ng, [{"task": "cells", "drop_cells": {"prov": a["prov_id"], "cls": 2}, "box": [0] * 6, "fill": None}], two)
    (g,) = shown(ng, left)
    assert (g["first"], g["last"]) == (4, 5) and int((L.LabelDocument.from_dict(json.loads(left)).label_sets["cells"].labels.get() > 0).sum()) == 6
    assert not L.validate_deep(L.LabelDocument.from_dict(json.loads(left)))
    # taken out, and another one on the same voxels in the same save
    swapped = by_js(ng, [{"task": "cells", "drop_cells": {"prov": a["prov_id"], "cls": 2}, "box": [0] * 6, "fill": None}, group([[0, 5, 3, 4, 6]], 6)], two)
    assert [x["n"] for x in shown(ng, swapped)] == [2, 1]


@pytest.mark.parametrize("edit, why", [
    (group([[0, 5, 5, 3, 9]], 9), "same voxels"), (group([[10, 5, 5, 3, 9]], 9), "outside"), (group([[0, 5, 288, 3, 9]], 9), "outside"),
    (group([[0, 5, 5, 3, 0]], 0), "outside"), (group([], 9), "without voxels"), (group([[0, 50, 5, 3, 9]], 9, cls=5), "cannot hold"),
    ({"task": "cells", "drop_cells": {"prov": 7, "cls": 2}, "box": [0] * 6, "fill": None}, "no such group"),
])
def test_a_group_that_would_damage_the_file_is_refused(ng, edit, why):
    with pytest.raises(L.SchemaError, match=why):
        by_js(ng, [edit], by_js(ng, [group(RUNS)]))


def test_groups_go_by_record_and_class_and_too_many_are_said_and_kept(ng, monkeypatch):
    doc = L.LabelDocument(L.VolumeRef.from_dict(CELL_VOLUME), doc_id="lib")
    doc.add_label_set("cells", "cells"); doc.add_label_set("vessels", "vessels")
    me, soft = doc.add_provenance("human", annotator="AB"), doc.add_provenance("program", tool="other")
    at = lambda y: (slice(0, 2), slice(y, y + 3), slice(4, 9))
    for y, cls, p in ((0, "nucleus_soma", me), (10, "nucleus_soma", soft), (20, "unknown", me), (30, "nucleus_soma", me)):
        doc.add_instance("cells", at(y), cls, p)
    doc.add_instance("vessels", at(40), "vessel_segment", me)
    text = L.canonical_json(doc.to_dict())
    got = shown(ng, text)
    assert [(g["n"], g["cls"], g["prov"]["source"]) for g in got] == [(2, 2, "human"), (1, 2, "program"), (1, 254, "human")]
    assert np.array_equal(sum(dense(g["runs"]) for g in got), doc.label_sets["cells"].labels.get())
    monkeypatch.setattr(ng.trace, "CELL_GROUPS", 2)
    assert shown(ng, text) == [{"task": "cells", "unshown": 4}]
    monkeypatch.setattr(ng.trace, "CELL_GROUPS", 50); monkeypatch.setattr(ng.trace, "CELL_RUNS", 23)
    assert shown(ng, text) == [{"task": "cells", "unshown": 4}]
    assert json.loads(by_js(ng, [], text))["label_sets"] == json.loads(text)["label_sets"]
    # a set for each person in a merged file
    who = by_js(ng, [group([[0, 0, 0, 2, 1]], task="cells__ana")])
    assert shown(ng, who)[0]["task"] == "cells__ana" and L.LabelDocument.from_dict(json.loads(who)).label_sets["cells__ana"].task == "cells"


def test_keep_and_the_reader_of_the_page_have_the_same_limits(ng):
    """What Keep takes (packages/annotate/src/cells.ts) must be shown again: both sides count groups and runs of a set, cut at the sides of its chunks."""
    ts = (pathlib.Path(__file__).resolve().parents[1] / "packages/annotate/src/cells.ts").read_text()
    at = lambda name: int(re.search(rf"export const {name} = ([\d_]+);", ts)[1])
    assert (at("MAX_GROUPS"), at("MAX_RUNS")) == (ng.trace.CELL_GROUPS, ng.trace.CELL_RUNS)
    (g,) = shown(ng, by_js(ng, [group([[0, 5, 120, 20, 1], [0, 6, 0, 290, 2]])]))
    assert len(g["runs"]) == 5   # storedRuns of cells.ts counts them the same: 2 and 3
