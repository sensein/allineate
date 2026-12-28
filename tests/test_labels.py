"""Tests for hwseg.labels: sparse arrays, schema validation, round trips (dict, project file, directory store),
versions and diffs, pseudo-label policy and agreement metrics."""
import base64
import copy
import json
import os
import tracemalloc
import zlib
from pathlib import Path

import numpy as np
import pytest

from hwseg import labels as L


def make_doc(shape=(10, 40, 50), chunks=(4, 16, 16)):
    vol = L.VolumeRef(shape=shape, voxel_size_um=(4.0, 2.0, 2.0), origin_um=(0.0, 0.0, 0.0), dandiset="000108",
                      asset="sub-X/ses-1/micr/sub-X_sample-1_stain-YO_SPIM.ome.zarr", level=3,
                      snapshot_id="bank-v1/000123")
    doc = L.LabelDocument(vol, doc_id="test-doc")
    h = doc.add_provenance("human", annotator="annotator-a", date="2026-12-15", confidence=0.9)
    cp = doc.add_provenance("pseudo", tool="cellpose", tool_version="3.0.10", date="2026-12-14T10:00:00Z",
                            confidence=0.6, params={"diameter": 12})
    pr = doc.add_provenance("program", tool="hwseg.train.targets.nuclei_target", date="2026-12-14")
    doc.add_label_set("regions", "regions", chunks)
    doc.add_label_set("cells", "cells", chunks)
    doc.paint("regions", (slice(0, 10), slice(0, 20), slice(0, 50)), "cortex", h)
    doc.paint("regions", (slice(0, 10), slice(20, 40), slice(0, 50)), "white_matter", cp)
    doc.paint("regions", (slice(2, 4), slice(18, 22), slice(10, 20)), "ignore", h)
    m = np.zeros((3, 5, 5), bool)
    m[1, 1:4, 1:4] = True
    i1 = doc.add_instance("cells", (slice(3, 6), slice(5, 10), slice(5, 10)), "nucleus_soma", h, m)
    i2 = doc.add_instance("cells", (slice(5, 8), slice(30, 34), slice(30, 34)), "nucleus_soma", cp)
    doc.add_instance("cells", (slice(0, 2), slice(0, 4), slice(40, 50)), "background", pr)
    doc.add_annotation("point", "nucleus_soma", h, {"position_um": [16.0, 14.0, 14.0]}, label_set="cells",
                       instance=i1)
    doc.add_annotation("polyline", "vessel_segment", h,
                       {"points_um": [[0, 0, 0], [4, 10, 10], [8, 20, 30]], "radius_um": 3.0})
    doc.add_annotation("polygon", "cortex", h, {"plane": {"axis": "z", "position_um": 20.0},
                                                "vertices_um": [[2, 2], [2, 30], [30, 30], [30, 2]]})
    doc.add_annotation("box", "ignore", h, {"min_um": [0, 60, 60], "max_um": [8, 70, 70]})
    assert i2 == i1 + 1
    return doc


# ------------------------------------------------------------------ sparse array


def test_sparse_array_matches_dense_reference():
    rng = np.random.default_rng(0)
    shape, chunks = (9, 23, 17), (4, 8, 5)
    a = L.SparseLabelArray(shape, chunks, "uint16")
    ref = np.zeros(shape, np.uint16)
    for _ in range(40):
        lo = [rng.integers(0, s) for s in shape]
        hi = [rng.integers(l + 1, s + 1) for l, s in zip(lo, shape)]
        reg = tuple(slice(l, h) for l, h in zip(lo, hi))
        val = rng.integers(0, 4, size=[h - l for l, h in zip(lo, hi)]).astype(np.uint16)
        mask = rng.random(val.shape) < 0.7 if rng.random() < 0.5 else None
        a.set(reg, val, mask)
        if mask is None:
            ref[reg] = val
        else:
            sub = ref[reg]
            sub[mask] = val[mask]
    assert np.array_equal(a.get(), ref)
    assert np.array_equal(a.get((slice(2, 7), slice(3, 20), 4)), ref[2:7, 3:20, 4:5])
    assert a.counts() == {int(k): int(v) for k, v in zip(*np.unique(ref[ref > 0], return_counts=True))}
    # no empty chunks are kept
    assert all(ch.any() for ch in a.data.values())


def test_sparse_array_is_sparse_and_clears():
    a = L.SparseLabelArray((100, 1000, 1000), (32, 128, 128), "uint8")
    a.set((slice(10, 12), slice(500, 510), slice(500, 510)), 5)
    assert len(a.data) == 1
    a.clear((slice(0, 100), slice(0, 1000), slice(0, 1000)))
    assert a.data == {}


def test_sparse_array_rejects_out_of_range():
    a = L.SparseLabelArray((4, 4, 4), (2, 2, 2), "uint8")
    with pytest.raises(ValueError):
        a.set(None, 300)
    with pytest.raises(ValueError):
        L.SparseLabelArray((4, 4, 4), (2, 2, 2), "float32")


def test_sparse_array_dict_roundtrip_and_corruption():
    a = L.SparseLabelArray((5, 7, 9), (2, 3, 4), "uint32")
    a.set((slice(0, 5), slice(1, 6), slice(2, 9)), 70000)
    d = json.loads(json.dumps(a.to_dict()))
    b = L.SparseLabelArray.from_dict(d)
    assert a.equals(b)
    k = next(iter(d["data"]))
    d["data"][k]["sha256"] = "0" * 64
    with pytest.raises(L.SchemaError, match="sha256"):
        L.SparseLabelArray.from_dict(d)


# ------------------------------------------------------------------ classes and provenance


def test_class_table_and_hierarchy():
    names = {c.name for c in L.CLASSES}
    for n in ["nucleus_soma", "vessel_segment", "tissue", "cortex", "white_matter", "background", "unknown",
              "ignore"] + [f"layer_{i}" for i in range(1, 7)]:
        assert n in names
    assert len({c.id for c in L.CLASSES}) == len(L.CLASSES)
    assert L.UNLABELED not in L.CLASS_BY_ID
    assert L.ancestors("layer_3") == ["cortex", "tissue"]
    assert L.ancestors("white_matter") == ["tissue"]
    with pytest.raises(L.SchemaError):
        L.class_id("neuropil")


@pytest.mark.parametrize("kw,msg", [
    (dict(source="human"), "annotator"),
    (dict(source="pseudo"), "tool"),
    (dict(source="oracle", annotator="x"), "source"),
    (dict(source="human", annotator="x", confidence=1.5), "confidence"),
    (dict(source="human", annotator="x", date="yesterday"), "date"),
])
def test_provenance_validation(kw, msg):
    doc = make_doc()
    with pytest.raises(L.SchemaError, match=msg):
        doc.add_provenance(**kw)


def test_task_class_restrictions():
    doc = make_doc()
    h = 1
    with pytest.raises(L.SchemaError, match="not allowed"):
        doc.paint("regions", (slice(0, 1),) * 3, "layer_2", h)
    with pytest.raises(L.SchemaError, match="instance set"):
        doc.paint("cells", (slice(0, 1),) * 3, "nucleus_soma", h)
    with pytest.raises(L.SchemaError, match="semantic set"):
        doc.add_instance("regions", (slice(0, 1),) * 3, "cortex", h)
    with pytest.raises(L.SchemaError, match="provenance id"):
        doc.paint("regions", (slice(0, 1),) * 3, "cortex", 99)
    doc.add_label_set("layers", "layers")
    doc.paint("layers", (slice(0, 1),) * 3, "layer_6", h)


# ------------------------------------------------------------------ validation


def test_valid_document_has_no_errors():
    doc = make_doc()
    d = json.loads(json.dumps(doc.to_dict()))
    assert L.validate(d) == []
    assert L.validate_deep(doc) == []


@pytest.mark.parametrize("mutate,msg", [
    (lambda d: d.update(schema="other"), "schema"),
    (lambda d: d.update(schema_version="2.0.0"), "1.4.0 or later in 1.x"),
    (lambda d: d["volume"].update(shape=[1, 2]), "volume.shape"),
    (lambda d: d["volume"].update(content="0123456789"), "volume.content"),
    (lambda d: d["volume"].update(content="0123g5......"), "volume.content"),
    (lambda d: d["volume"].update(voxel_size_um=[1, 0, 1]), "voxel_size_um"),
    (lambda d: d["provenance"].append(dict(d["provenance"][0])), "duplicate id"),
    (lambda d: d["annotations"][0].update(prov=42), "unknown provenance"),
    (lambda d: d["annotations"][0].update(type="sphere"), "type"),
    (lambda d: d["annotations"][2]["geometry"].update(vertices_um=[[0, 0], [1, 1]]), "vertices"),
    (lambda d: d["annotations"][3]["geometry"].update(max_um=[0, 0, 0]), "min_um < max_um"),
    (lambda d: d["label_sets"]["cells"].update(kind="semantic"), "kind"),
    (lambda d: d["label_sets"]["regions"]["labels"].update(dtype="uint32"), "dtype"),
    (lambda d: d["label_sets"]["cells"]["instances"]["1"].update({"class": "cortex"}), "class"),
    (lambda d: d["label_sets"]["regions"]["labels"]["data"].update({"99.0.0": {"data": "", "sha256": ""}}),
     "chunk grid"),
    (lambda d: d["classes"].update({"2": "neuron"}), "class table"),
])
def test_invalid_documents_are_rejected(mutate, msg):
    d = make_doc().to_dict()
    mutate(d)
    errs = L.validate(d)
    assert any(msg in e for e in errs), errs
    with pytest.raises(L.SchemaError):
        L.LabelDocument.from_dict(d)


# ------------------------------------------------------------------ caps on untrusted label files (security review F12, #77)


def _peak_bytes(f):
    """Run f() and return (its exception or None, the peak of Python and numpy allocations meanwhile)."""
    tracemalloc.start()
    try:
        f()
        err = None
    except Exception as e:  # noqa: BLE001 - returned to the test
        err = e
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    return err, peak


def test_a_chunk_that_decompresses_past_its_size_is_refused_unexpanded():
    d = make_doc().to_dict()
    arr = d["label_sets"]["regions"]["labels"]
    k = next(iter(arr["data"]))
    want = 4 * 16 * 16                                   # the chunk shape, uint8
    arr["data"][k]["data"] = base64.b64encode(zlib.compress(bytes(64 << 20), 9)).decode()   # 64 MiB of zeros in ~64 KiB
    err, peak = _peak_bytes(lambda: L.LabelDocument.from_dict(d))
    assert isinstance(err, L.SchemaError) and f"exactly {want} bytes" in str(err), err
    assert peak < 8 << 20, peak                          # never expanded: zlib stops at want + 1 bytes
    err, peak = _peak_bytes(lambda: L.SparseLabelArray.from_dict(arr))
    assert isinstance(err, L.SchemaError) and peak < 8 << 20, (err, peak)
    arr["data"][k]["data"] = base64.b64encode(b"not zlib").decode()
    with pytest.raises(L.SchemaError, match="corrupt zlib"):
        L.SparseLabelArray.from_dict(arr)


def test_a_chunk_shape_over_the_limit_is_refused_before_decoding():
    d = make_doc().to_dict()
    for an in ("labels", "prov"):
        d["label_sets"]["regions"][an]["chunks"] = [300, 300, 300]        # 27 M voxels per chunk (limit 256^3)
    errs = L.validate(d)
    assert any("27000000 voxels per chunk (limit 16777216)" in e for e in errs), errs
    err, peak = _peak_bytes(lambda: L.LabelDocument.from_dict(d))
    assert isinstance(err, L.SchemaError) and "voxels per chunk" in str(err) and peak < 4 << 20, (err, peak)
    with pytest.raises(L.SchemaError, match="voxels per chunk"):
        L.SparseLabelArray.from_dict(d["label_sets"]["regions"]["labels"])
    # a chunk key outside the grid never reaches zlib
    a = make_doc().to_dict()["label_sets"]["regions"]["labels"]
    a["data"]["0.9.0"] = next(iter(a["data"].values()))
    with pytest.raises(L.SchemaError, match="outside the chunk grid"):
        L.SparseLabelArray.from_dict(a)


@pytest.mark.parametrize("key", ["vertices_um", "points_um"])
def test_an_outline_over_the_point_limit_is_refused(key):
    d = make_doc().to_dict()
    i = 2 if key == "vertices_um" else 1                 # the polygon, the polyline
    pts = d["annotations"][i]["geometry"][key]
    d["annotations"][i]["geometry"][key] = (pts * 10001)[:10001]
    errs = L.validate(d)
    assert errs == [f"annotations[{i}].geometry.{key}: 10001 points (limit 10000)"], errs
    with pytest.raises(L.SchemaError, match="10001 points"):
        L.LabelDocument.from_dict(d)
    d["annotations"][i]["geometry"][key] = (pts * 10000)[:10000]                       # at the limit: fine
    assert L.validate(d) == []


@pytest.mark.parametrize("cap,value,msg", [
    ("label_sets", 1, "label_sets: 2 label sets (limit 1)"),
    ("provenance", 2, "provenance: 3 records (limit 2)"),
    ("annotations", 3, "annotations: 4 annotations (limit 3)"),
    ("chunks", 5, "stored chunks (limit 5)"),
    ("label_bytes", 1000, "the chunks decode to"),
])
def test_counts_and_decoded_size_are_capped(monkeypatch, cap, value, msg):
    d = make_doc().to_dict()
    assert L.validate(d) == []
    monkeypatch.setitem(L.LIMITS, cap, value)
    errs = L.validate(d)
    assert any(msg in e for e in errs), errs
    with pytest.raises(L.SchemaError, match="limit"):
        L.LabelDocument.from_dict(d)


def _arrays(d):
    return [s[an] for s in d["label_sets"].values() for an in ("labels", "prov") if an in s]


def test_float_array_shapes_cannot_bypass_the_decoded_size_cap(monkeypatch):
    # review of #89: in Python 10.0 == 10, so [10.0, 40.0, 50.0] passed as the volume shape, but the caps counted such an
    # array as 0 bytes and the file loaded under a cap that refuses the same file with integer shapes
    d = make_doc().to_dict()
    f = copy.deepcopy(d)
    for a in _arrays(f):
        a["shape"] = [float(x) for x in a["shape"]]
    f = json.loads(json.dumps(f))                        # as a file: the JSON text holds 10.0, 40.0, 50.0
    assert isinstance(f["label_sets"]["regions"]["labels"]["shape"][0], float)
    monkeypatch.setitem(L.LIMITS, "label_bytes", 1000)
    assert any("the chunks decode to" in e for e in L.validate(d))
    errs = L.validate(f)
    assert any("labels.shape: must equal volume shape [10, 40, 50] (integers)" in e for e in errs), errs
    for doc in (d, f):
        with pytest.raises(L.SchemaError):
            L.LabelDocument.from_dict(doc)
    with pytest.raises(L.SchemaError, match="shape and chunks must be lists of positive integers"):
        L.SparseLabelArray.from_dict(f["label_sets"]["regions"]["labels"])


def test_bool_chunk_shapes_cannot_bypass_the_chunk_count_cap(monkeypatch):
    # true == 1 in Python: chunk shapes of true passed validation, but the caps counted none of the array's chunks
    d = make_doc().to_dict()
    for a in _arrays(d):
        a["chunks"] = [True, True, True]
    monkeypatch.setitem(L.LIMITS, "chunks", 1)
    errs = L.validate(d)
    assert any("labels.chunks: positive integers, one per axis" in e for e in errs), errs
    with pytest.raises(L.SchemaError):
        L.LabelDocument.from_dict(d)
    with pytest.raises(L.SchemaError, match="shape and chunks must be lists of positive integers"):
        L.SparseLabelArray.from_dict(d["label_sets"]["regions"]["labels"])
    assert not L.positive_ints([1, 2.0, 3], 3) and not L.positive_ints([1, True, 3], 3) and L.positive_ints([1, 2, 3], 3)


def test_documents_within_the_caps_still_load():
    doc = make_doc(chunks=(256, 256, 256))              # exactly the largest chunk shape (clipped to the volume)
    d = json.loads(json.dumps(doc.to_dict()))
    assert L.limit_errors(d) == [] and L.LabelDocument.from_dict(d).equals(doc)
    a = {"shape": [10, 40, 50], "chunks": [4, 16, 16], "dtype": "uint16"}
    assert [L.chunk_nbytes(a, k) for k in ("0.0.0", "2.2.3", "3.0.0", "x.0.0")] == [2048, 2 * 2 * 8 * 2, 0, 0]
    assert L.limit_errors({"label_sets": "malformed", "annotations": [1, {"geometry": 2}]}) == []   # validate() reports these


def test_deep_validation_catches_orphans_and_missing_provenance():
    doc = make_doc()
    doc.label_sets["cells"].labels.set((0, 0, 0), 77)  # instance 77 not in the table
    assert any("not in table" in e for e in L.validate_deep(doc))
    doc = make_doc()
    doc.label_sets["regions"].prov.clear((slice(0, 1), slice(0, 1), slice(0, 1)))
    assert any("without provenance" in e for e in L.validate_deep(doc))
    with pytest.raises(L.SchemaError):
        L.LabelDocument.from_dict(doc.to_dict())


def test_a_newer_minor_version_is_refused_and_says_so():
    # what a newer version adds can change what is labeled: a reader that did not know rings_um would fill the holes
    d = make_doc().to_dict()
    major, minor, _ = map(int, L.SCHEMA_VERSION.split("."))
    d["schema_version"] = f"{major}.{minor + 1}.0"
    with pytest.raises(L.SchemaError, match=rf"newer version of the label format \({major}\.{minor + 1}\.0\).*reads up to"):
        L.LabelDocument.from_dict(d)
    d["schema_version"] = f"{major}.{minor}.7"
    assert L.validate(d) == []


def test_unknown_keys_are_kept():
    d = make_doc().to_dict()
    d["future_field"] = {"x": 1}
    doc = L.LabelDocument.from_dict(d)
    assert doc.extra["future_field"] == {"x": 1}
    assert L.LabelDocument.from_dict(doc.to_dict()).extra["future_field"] == {"x": 1}


# ------------------------------------------------------------------ round trips


def test_dict_roundtrip_is_exact():
    doc = make_doc()
    d1 = doc.to_dict()
    doc2 = L.LabelDocument.from_dict(json.loads(json.dumps(d1)))
    assert doc2.to_dict() == d1
    assert doc2.equals(doc)
    for n in doc.label_sets:
        for region in [None, (slice(1, 9), slice(3, 37), slice(0, 50))]:
            c1, p1 = doc.class_and_prov(n, region)
            c2, p2 = doc2.class_and_prov(n, region)
            assert np.array_equal(c1, c2) and np.array_equal(p1, p2)


def test_project_roundtrip():
    doc = make_doc()
    L.commit(doc, "annotator-a", "first labels", date="2026-12-15T12:00:00Z")
    ng = {"layers": [{"type": "image", "source": "zarr://..."}], "position": [1, 2, 3]}
    runs = [{"model": "cellpose", "version": "3.0.10", "params": {"diameter": 12}}]
    p = L.to_project(doc, view_state=ng, model_runs=runs, created_by="annotator-a")
    p2 = json.loads(json.dumps(p))
    doc2, rest = L.from_project(p2)
    assert doc2.equals(doc) and doc2.version == doc.version
    assert rest["neuroglancer_state"] == ng and rest["model_runs"] == runs
    assert rest["sources"][0]["asset"] == doc.volume.asset
    assert L.verify_version(doc2)
    bad = copy.deepcopy(p2)
    bad["schema_version"] = "9.0.0"
    with pytest.raises(L.SchemaError):
        L.from_project(bad)
    with pytest.raises(L.SchemaError):
        L.from_project({"schema": "something-else"})


def test_store_roundtrip(tmp_path):
    doc = make_doc()
    L.commit(doc, "annotator-a", "v1", date="2026-12-15")
    L.write_store(doc, tmp_path / "s.labels")
    doc2 = L.read_store(tmp_path / "s.labels")
    assert doc2.equals(doc) and doc2.version == doc.version
    assert L.verify_version(doc2)
    # annotations are a separate canonical, line-diffable JSON file
    text = (tmp_path / "s.labels" / "annotations.json").read_text()
    assert text == L.canonical_json(json.loads(text))
    # rewriting after an edit removes stale chunks and the result still round-trips
    doc.erase("regions", None)
    L.write_store(doc, tmp_path / "s.labels")
    doc3 = L.read_store(tmp_path / "s.labels")
    assert doc3.label_sets["regions"].labels.data == {}
    assert doc3.equals(doc)


def small_doc():
    vol = L.VolumeRef(shape=(6, 20, 20), voxel_size_um=(4.0, 2.0, 2.0), dandiset="000108", asset="sub-X_SPIM.ome.zarr", level=3)
    doc = L.LabelDocument(vol, doc_id="zarr-2-store")
    h = doc.add_provenance("human", annotator="annotator-a", date="2026-12-15")
    doc.add_label_set("regions", "regions", (4, 16, 16))
    doc.add_label_set("cells", "cells", (4, 16, 16))
    doc.paint("regions", (slice(0, 6), slice(2, 9), slice(3, 20)), "cortex", h)
    doc.add_instance("cells", (slice(1, 3), slice(14, 18), slice(5, 9)), "nucleus_soma", h)
    L.commit(doc, "annotator-a", "first labels", date="2026-12-15T12:00:00Z")
    return doc


def test_a_store_of_zarr_2_opens_and_is_written_the_same(tmp_path):
    """tests/fixtures/labels_zarr2 is ``L.write_store(small_doc(), ...)`` run with zarr 2.18.7, before the move to zarr 3.
    Its labels.json was written again the same way for label format 1.4.0 (#357); the arrays did not change."""
    old, new = Path(__file__).parent / "fixtures" / "labels_zarr2", tmp_path / "s"
    doc = L.read_store(old)
    assert doc.equals(small_doc()) and L.verify_version(doc)
    L.write_store(doc, new)

    def files(d):
        return {f.relative_to(d).as_posix(): f.read_bytes() for f in d.rglob("*") if f.is_file()}
    assert "arrays/regions/labels/1.0.1" in files(old) and "arrays/regions/labels/0.1.0" not in files(old)   # an empty chunk
    assert files(new) == files(old)                          # chunk names, compressor and fill value included


@pytest.mark.parametrize("name", ["part#2.labels", "what?.labels", "50%25 a+b.labels"])
def test_a_store_in_a_folder_with_any_name(tmp_path, name):
    """zarr 3.4 cuts a path that is given as a text at "#" and "?": the store could not be written, and an older one there lost its files."""
    doc = make_doc()
    for _ in range(2):                                       # new, then over itself
        L.write_store(doc, str(tmp_path / name))
        assert L.read_store(str(tmp_path / name)).equals(doc)
    assert os.listdir(tmp_path) == [name]


def test_store_detects_tampering(tmp_path):
    import zarr

    doc = make_doc()
    L.write_store(doc, tmp_path / "s")
    z = zarr.open_array(str(tmp_path / "s" / "arrays" / "regions" / "labels"), mode="r+")
    z[0, 0, 0] = 6  # change one voxel behind the manifest's back
    with pytest.raises(L.SchemaError, match="sha256"):
        L.read_store(tmp_path / "s")


# ------------------------------------------------------------------ versions and diff


def test_commit_chain_and_verification():
    doc = make_doc()
    v1 = L.commit(doc, "a", "first")
    assert v1["number"] == 1 and v1["parent"] is None and L.verify_version(doc)
    doc.paint("regions", (slice(0, 1), slice(0, 1), slice(0, 1)), "background", 1)
    assert not L.verify_version(doc)  # content changed since the recorded version
    v2 = L.commit(doc, "b", "second")
    assert v2["parent"] == v1["content_hash"] and v2["number"] == 2 and L.verify_version(doc)
    doc.history[0]["content_hash"] = "x"
    assert not L.verify_version(doc)
    with pytest.raises(L.SchemaError):
        L.commit(doc, "", "no author")


@pytest.mark.parametrize("content", ["01ab56", "01ab56......ffffff", "0123456789abcdef"])
def test_content_of_the_files_of_an_image(content):
    d = make_doc().to_dict()
    d["volume"]["content"] = content
    assert L.validate(d) == []


def test_content_hash_is_deterministic_and_order_independent():
    a, b = make_doc(), make_doc()
    assert a.content_hash() == b.content_hash()
    b.paint("regions", (slice(9, 10), slice(39, 40), slice(49, 50)), "background", 1)
    assert a.content_hash() != b.content_hash()


def test_diff_reports_changes():
    a = make_doc()
    b = a.copy()
    assert L.diff(a, b)["identical"]
    b.paint("regions", (slice(0, 2), slice(0, 5), slice(0, 5)), "white_matter", 1)  # 50 voxels cortex -> wm
    b.paint("regions", (slice(9, 10), slice(39, 40), slice(49, 50)), "background", 1)  # wm -> background
    b.remove_instance("cells", 2)
    b.add_annotation("point", "nucleus_soma", 1, {"position_um": [1.0, 1.0, 1.0]}, ann_id="new")
    b.annotations["a000001"].geometry["position_um"] = [0.0, 0.0, 0.0]
    d = L.diff(a, b)
    assert not d["identical"]
    r = d["label_sets"]["regions"]
    assert r["status"] == "changed"
    assert r["class_transitions"]["cortex->white_matter"] == 50
    assert r["class_transitions"]["white_matter->background"] == 1
    assert r["voxels_changed"] == 51
    c = d["label_sets"]["cells"]
    assert c["instances"]["removed"] == [2]
    assert c["class_transitions"] == {"nucleus_soma->unlabeled": 48}
    assert d["annotations"]["added"] == ["new"] and d["annotations"]["changed"] == ["a000001"]


# ------------------------------------------------------------------ annotations -> rasters


def test_polygon_mask_square_and_triangle():
    m = L.polygon_mask([[0, 0], [0, 4], [4, 4], [4, 0]], (6, 6))
    assert m.sum() == 16 and m[:4, :4].all()
    t = L.polygon_mask([[0, 0], [10, 0], [0, 10]], (12, 12))
    assert 40 <= t.sum() <= 60  # area 50


Z = {"axis": "z", "position_um": 8.0}
SQUARE = [[0, 0], [0, 20], [20, 20], [20, 0]]           # 10 x 10 px at 2 um
HOLE = [[4, 4], [4, 12], [12, 12], [12, 4]]             # 4 x 4 px inside it
ISLAND = [[6, 6], [6, 10], [10, 10], [10, 6]]           # 2 x 2 px inside the hole
PIECE = [[24, 0], [24, 6], [30, 6], [30, 0]]            # 3 x 3 px beside it


def test_a_polygon_with_a_hole_and_a_second_piece():
    doc = make_doc()
    doc.add_label_set("tissue", "tissue", (4, 16, 16))
    other = doc.add_annotation("polygon", "background", 1, {"plane": Z, "vertices_um": HOLE})
    doc.rasterize_annotation(other, "tissue")
    a = doc.add_annotation("polygon", "tissue", 1, {"plane": Z, "vertices_um": SQUARE, "rings_um": [HOLE, PIECE, ISLAND]})
    doc = L.LabelDocument.from_dict(json.loads(json.dumps(doc.to_dict())))         # through the file
    assert doc.annotations[a].geometry["rings_um"] == [HOLE, PIECE, ISLAND]
    assert doc.rasterize_annotation(a, "tissue") == 100 - 16 + 9 + 4
    want = np.zeros(doc.volume.shape, np.uint8)
    want[2, :10, :10] = want[2, 12:15, :3] = L.class_id("tissue")
    want[2, 2:6, 2:6] = L.class_id("background")                                   # another label in the hole stays
    want[2, 3:5, 3:5] = L.class_id("tissue")
    assert np.array_equal(doc.class_and_prov("tissue")[0], want)
    # what training and evaluation see
    assert np.array_equal(L.evaluation_labels(doc, "tissue"), want)
    targets, weights = L.training_targets(doc, "tissue")
    assert np.array_equal(targets[weights > 0], want[weights > 0]) and np.array_equal(weights > 0, want > 0)


def test_an_outline_that_is_not_filled_marks_nothing():
    doc = make_doc()
    doc.add_label_set("tissue", "tissue", (4, 16, 16))
    a = doc.add_annotation("polygon", "tissue", 1, {"plane": Z, "vertices_um": SQUARE}, properties={"fill": False})
    assert doc.rasterize_annotation(a, "tissue") == 0 and not doc.class_and_prov("tissue")[0].any()
    doc.annotations[a].properties["fill"] = True
    assert doc.rasterize_annotation(a, "tissue") == 100


@pytest.mark.parametrize("rings", [[], "x", [[[0, 0], [1, 1]]], [[[0, 0], [1, 1], [2]]], None])
def test_rings_that_are_not_rings_are_refused(rings):
    with pytest.raises(L.SchemaError, match="rings_um"):
        make_doc().add_annotation("polygon", "tissue", 1, {"plane": Z, "vertices_um": SQUARE, "rings_um": rings})


def test_rings_count_together_and_an_older_document_is_refused():
    doc = make_doc()
    doc.add_annotation("polygon", "tissue", 1, {"plane": Z, "vertices_um": SQUARE, "rings_um": [HOLE]}, ann_id="r")
    d = doc.to_dict()
    assert L.validate(d) == []
    for v in ("1.3.0", "1.3.9", "1.0.0"):                                          # rings or not: not opened (#357)
        assert L.validate({**d, "schema_version": v}) == [f"schema_version: {L.older_error(v)}"]
    assert L.OLDEST_VERSION == "1.4.0" and L.validate({**d, "schema_version": "1.4.7"}) == []
    g = next(x for x in d["annotations"] if x["id"] == "r")["geometry"]
    g["rings_um"] = [HOLE * 1300] * 2                                               # 4 + 2 x 5200 points
    assert any("10404 points in 3 rings" in e for e in L.validate(d))


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), -float("inf"), True, "4", None, [4]])
def test_ring_points_that_are_not_finite_numbers_are_refused(bad):
    # Python's json module reads NaN and Infinity, so a file can bring them: a ring holds finite numbers only
    doc = make_doc()
    doc.add_annotation("polygon", "tissue", 1, {"plane": Z, "vertices_um": SQUARE, "rings_um": [HOLE]}, ann_id="r")
    d = doc.to_dict()
    next(x for x in d["annotations"] if x["id"] == "r")["geometry"]["rings_um"][0][1][0] = bad
    d = json.loads(json.dumps(d))
    assert any("rings_um: a list of rings" in e for e in L.validate(d))
    with pytest.raises(L.SchemaError, match="rings_um"):
        L.LabelDocument.from_dict(d)


def test_many_small_rings_count_against_the_point_limit():
    doc = make_doc()
    doc.add_annotation("polygon", "tissue", 1, {"plane": Z, "vertices_um": SQUARE, "rings_um": [HOLE]}, ann_id="r")
    d = doc.to_dict()
    g = next(x for x in d["annotations"] if x["id"] == "r")["geometry"]
    g["rings_um"] = [[[0, 0], [0, 2], [2, 0]]] * 3332                              # 4 + 9996 points: at the limit
    assert L.validate(d) == []
    g["rings_um"] = g["rings_um"] + [[[0, 0], [0, 2], [2, 0]]]                      # 4 + 9999 points in 3334 rings
    assert any("10003 points in 3334 rings (limit 10000)" in e for e in L.validate(d))


def test_fill_means_nothing_on_a_box():
    # properties.fill is about polygons (traced shapes): a box with fill false marks its voxels, as before 1.4.0
    doc = make_doc()
    doc.add_label_set("tissue", "tissue", (4, 16, 16))
    box = {"min_um": [0, 0, 0], "max_um": [4, 4, 4]}
    b = doc.add_annotation("box", "tissue", 1, box, properties={"fill": False})
    assert not L.is_outline_only(doc.annotations[b]) and doc.rasterize_annotation(b, "tissue") == 4


@pytest.mark.parametrize("where", ["a vertex", "a ring point", "the plane", "the voxel size", "the origin", "the schema version"])
def test_numbers_too_large_are_refused_with_a_reason(where):
    # 10**400 does not fit a float, and int() refuses a 5000-digit string: both are a SchemaError, not a crash
    doc = make_doc()
    doc.add_annotation("polygon", "tissue", 1, {"plane": Z, "vertices_um": SQUARE, "rings_um": [HOLE]}, ann_id="r")
    d = json.loads(json.dumps(doc.to_dict()))
    g = next(x for x in d["annotations"] if x["id"] == "r")["geometry"]
    big = 10 ** 400
    {"a vertex": lambda: g["vertices_um"][0].__setitem__(0, big),
     "a ring point": lambda: g["rings_um"][0][0].__setitem__(1, big),
     "the plane": lambda: g["plane"].__setitem__("position_um", big),
     "the voxel size": lambda: d["volume"]["voxel_size_um"].__setitem__(1, big),
     "the origin": lambda: d["volume"].__setitem__("origin_um", [big, 0.0, 0.0]),
     "the schema version": lambda: d.__setitem__("schema_version", "1." + "9" * 5000 + ".0")}[where]()
    assert L.validate(d)
    with pytest.raises(L.SchemaError):
        L.LabelDocument.from_dict(d)
    if where == "the schema version":
        from hwseg import project as P
        assert P._label_doc_errors(d, "x", "inline")


def test_rasterize_polygon_and_box():
    doc = make_doc()
    doc.add_label_set("tissue", "tissue", (4, 16, 16))
    poly = doc.add_annotation("polygon", "tissue", 1, {"plane": {"axis": "z", "position_um": 8.0},
                                                       "vertices_um": [[0, 0], [0, 20], [20, 20], [20, 0]]})
    n = doc.rasterize_annotation(poly, "tissue")
    assert n == 100  # 10 x 10 px at 2 um
    cls, prov = doc.class_and_prov("tissue")
    assert (cls[2] == L.class_id("tissue")).sum() == 100 and cls[[0, 1, 3]].sum() == 0
    assert set(np.unique(prov[cls > 0])) == {1}
    box = doc.add_annotation("box", "nucleus_soma", 1, {"min_um": [0, 0, 0], "max_um": [8, 4, 4]})
    assert doc.rasterize_annotation(box, "cells") == 2 * 2 * 2
    assert doc.annotations[box].instance in doc.label_sets["cells"].instances
    assert L.LabelDocument.from_dict(doc.to_dict()).equals(doc)


# ------------------------------------------------------------------ pseudo-label policy


def test_training_weights_follow_policy():
    doc = make_doc()
    cls, w = L.training_targets(doc, "regions")
    cortex = cls == L.class_id("cortex")
    wm = cls == L.class_id("white_matter")
    ign = cls == L.IGNORE
    assert np.allclose(w[cortex], 0.9)  # human x confidence
    assert np.allclose(w[wm], 0.25 * 0.6)  # pseudo weight x confidence
    assert ign.any() and np.all(w[ign] == 0)
    assert np.all(w[cls == 0] == 0)
    pol = L.PseudoLabelPolicy(min_confidence=0.7)
    _, w2 = L.training_targets(doc, "regions", policy=pol)
    assert np.all(w2[wm] == 0) and np.allclose(w2[cortex], 0.9)
    pol = L.PseudoLabelPolicy(exclude_tools=frozenset({"cellpose"}), use_confidence=False)
    _, w3 = L.training_targets(doc, "cells", policy=pol)
    lab = doc.label_sets["cells"].labels.get()
    assert np.all(w3[lab == 2] == 0) and np.all(w3[lab == 1] == 1.0)
    assert np.allclose(w3[lab == 3], 0.1)  # program-made background


def test_merge_for_training_human_wins():
    strong = make_doc()
    weak = L.LabelDocument(strong.volume, doc_id="weak")
    sp = weak.add_provenance("pseudo", tool="stardist", date="2026-12-01")
    weak.add_label_set("regions", "regions", (4, 16, 16))
    weak.paint("regions", None, "white_matter", sp)
    cls, w = L.merge_for_training(strong, weak, "regions")
    scls, _ = strong.class_and_prov("regions")
    human = scls > 0
    assert np.array_equal(cls[human], scls[human])
    assert np.all(cls[~human] == L.class_id("white_matter"))
    assert np.allclose(w[~human], 0.25)
    assert np.all(w[scls == L.IGNORE] == 0)  # human "ignore" also blocks weak labels


def test_evaluation_never_uses_weak_labels():
    doc = make_doc()
    ev = L.evaluation_labels(doc, "regions")
    cls, prov = doc.class_and_prov("regions")
    assert not np.any(ev[prov == 2])  # pseudo voxels removed
    assert not np.any(ev == L.IGNORE)
    assert np.array_equal(ev[(prov == 1) & (cls != L.IGNORE)], cls[(prov == 1) & (cls != L.IGNORE)])
    with pytest.raises(L.SchemaError, match="pseudo/program"):
        L.evaluation_labels(doc, "regions", strict=True)
    # a region with human labels only passes strict mode
    L.evaluation_labels(doc, "regions", (slice(0, 10), slice(0, 18), slice(0, 50)), strict=True)
    evc = L.evaluation_labels(doc, "cells")
    assert set(np.unique(evc)) == {0, L.class_id("nucleus_soma")}


# ------------------------------------------------------------------ agreement (consistency)


def test_semantic_agreement():
    a = np.zeros((4, 10), np.uint8)
    b = np.zeros((4, 10), np.uint8)
    a[:, :5], a[:, 5:] = 5, 6
    b[:, :6], b[:, 6:] = 5, 6
    b[0, :] = L.IGNORE  # excluded from overlap
    r = L.semantic_agreement(a, b)
    assert r["kind"] == "consistency"
    assert r["n_overlap"] == 30
    assert r["observed_agreement"] == pytest.approx(27 / 30)
    assert r["per_class"]["cortex"]["dice"] == pytest.approx(2 * 15 / (15 + 18))
    assert -1 <= r["kappa"] <= 1 and r["kappa"] < r["observed_agreement"]
    assert L.semantic_agreement(a, a)["kappa"] == 1.0
    assert L.semantic_agreement(a, np.zeros_like(a))["kappa"] is None


def test_instance_agreement():
    a = np.zeros((20, 20), np.uint32)
    b = np.zeros((20, 20), np.uint32)
    a[0:4, 0:4], a[10:14, 10:14], a[16:18, 0:2] = 1, 2, 3
    b[0:4, 1:5], b[10:14, 10:14], b[0:2, 16:18] = 7, 8, 9
    r = L.instance_agreement(a, b, 0.5)
    assert r["matched"] == 2 and r["unmatched_a"] == 1 and r["unmatched_b"] == 1
    assert r["f1"] == pytest.approx(2 / 3)
    r9 = L.instance_agreement(a, b, 0.9)
    assert r9["matched"] == 1


def test_the_copy_that_the_browser_loads_is_in_sync_and_needs_only_numpy():
    """demo/py/hwseg/labels.py (what Pyodide loads) must equal src/hwseg/labels.py."""
    root = Path(__file__).resolve().parents[1]
    a = (root / "src/hwseg/labels.py").read_text()
    assert a == (root / "demo/py/hwseg/labels.py").read_text(), "run scripts/sync_browser_py.sh"
    assert "import torch" not in a and "scipy" not in a
