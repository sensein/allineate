"""Project files (issue #22): the Python reader and writer, against the fixtures both languages share (tests/fixtures/project)."""
import copy
import io
import json
import pathlib
import re
import zipfile
import zlib

import numpy as np
import pytest

from allineate import labels as L
from allineate import project as P

DATA = pathlib.Path(__file__).resolve().parent / "fixtures" / "project"
LABELS = json.loads((DATA / "labels-small.json").read_text())
NG = json.loads((DATA / "ng-state.json").read_text())
UI = json.loads((DATA / "ui.json").read_text())
REVIEW = json.loads((DATA / "review.json").read_text())
PY = "py: probe"
HREG = "allineate regions (hierarchical): depth bands / white matter"
CHUNK = "labels/trace/chunks/regions/labels/0.0.0"


def layer(ng, name):
    return next((lay for lay in ng.get("layers", []) if lay["name"] == name), None)


def orig_params(name):
    return P.run_params_of(P._layer_url(layer(NG, name)))


def project_bytes(**kw):
    args = {"neuroglancer": NG, "ui": UI, "labels": {"trace": LABELS}, "editor_code": "print('hi')\n",
            "created": "2026-12-16T12:00:00Z", "created_by": "annotator-a"}
    args.update(kw)
    return P.write(**args)


def rezip(data: bytes, edit) -> bytes:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        files = {i.filename: z.read(i) for i in z.infolist()}
    edit(files)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for k, v in files.items():
            z.writestr(k, v)
    return buf.getvalue()


@pytest.mark.parametrize("name", ["ts-v1.allineate.zip", "python-v1.allineate.zip", "deflated.allineate.zip"])
def test_reads_the_shared_fixtures_to_the_same_content(name):
    p = P.read(DATA / name)
    ref = L.LabelDocument.from_dict(LABELS)
    assert p.labels["trace"].equals(ref) and p.labels["trace"].version == ref.version
    assert p.label_json["trace"] == LABELS                       # the JSON form comes back exactly
    assert L.verify_version(p.labels["trace"])
    assert [r["layer"] for r in p.model_runs] == [HREG, PY]
    assert p.run_params(1) == orig_params(PY) and p.run_params(0) == orig_params(HREG)
    assert "code" not in p.model_runs[1]["params"] and p.code[p.manifest["editor_code"]["entry"]].startswith("print(")
    assert [s["zarr"] for s in p.sources] == ["209597b8-a433-4411-8697-ec99138fc7f6", "52cc05ca-d4af-4ca5-a25a-1ae7abdae442"]
    assert p.created == "2026-12-16T12:00:00Z" and p.created_by == "annotator-a"
    assert p.view["ui"] == UI and p.warnings == []
    names = [lay["name"] for lay in p.view["neuroglancer"]["layers"]]
    assert names == ["YO slab (2 strips, stitched)", HREG, PY, "trace outlines", "allineate detections"]


def test_typescript_and_python_writers_agree():
    ts, py = P.read(DATA / "ts-v1.allineate.zip"), P.read(DATA / "python-v1.allineate.zip")
    for k in ("view", "model_runs", "labels", "editor_code", "created", "created_by", "sources", "schema_version", "review"):
        assert ts.manifest[k] == py.manifest[k], k
    assert ts.code == py.code and ts.label_json == py.label_json


@pytest.mark.parametrize("name", ["ts-v1.allineate.zip", "python-v1.allineate.zip"])
def test_traced_shapes_come_back_from_both_writers(name):
    """The viewer's vector shapes (label schema 1.1 / 1.2; issues #145-#149) in a project file: each kind, bound to its plane,
    with its label record, who drew it and when, and its outline color, as the label document had them."""
    doc = P.read(DATA / name).labels["trace"]
    got = {a.id: a for a in doc.annotations.values() if a.properties.get("tool") == "trace" and "kind" in a.properties}
    assert {k: (a.type, a.properties["kind"], a.properties["fill"], a.geometry["plane"]) for k, a in got.items()} == {
        "s0line00001": ("polyline", "line", False, {"axis": "z", "position_um": 26.0}),
        "s0polygon01": ("polygon", "polygon", True, {"axis": "z", "position_um": 26.0}),
        "s0freehand1": ("polygon", "freehand", True, {"axis": "z", "position_um": 26.0}),
    }
    assert [got[k].label["source"] for k in ("s0line00001", "s0polygon01", "s0freehand1")] == ["text", "ontology", "list"]
    assert got["s0polygon01"].label["term"] == "UBERON:0000956" and got["s0freehand1"].label["class"] == 6
    assert [got[k].author for k in sorted(got)] == ["annotator-b", "annotator-a", "annotator-a"]
    assert all(a.created.startswith("2026-12-16T11:0") for a in got.values())
    assert got["s0line00001"].properties["color"] == "#ff8800" and "color" not in got["s0polygon01"].properties
    assert got["s0line00001"].geometry["points_um"][-1] == [26.0, 80.0, 95.5]


def test_names_left_out_keep_a_verifiable_version_chain():
    """The page saved without names (ts-anon-v1.allineate.zip, written by project.test.ts): annotators and authors are
    "anonymous", and a new version records that change, so verify_version holds and the version chain (#10) continues."""
    data = (DATA / "ts-anon-v1.allineate.zip").read_bytes()
    assert b"annotator-a" not in data and b"annotator-b" not in data   # provenance annotators and who drew each shape
    assert b"reviewer-r" not in data                                   # and who decided in Review (#253)
    p = P.read(data)
    assert [(r["reviewer"], r["note"]) for r in p.review["records"]] == [("anonymous", REVIEW["records"][0]["note"])]
    doc, ref = p.labels["trace"], L.LabelDocument.from_dict(LABELS)
    assert p.created_by is None
    assert L.verify_version(doc)
    assert doc.version["number"] == ref.version["number"] + 1 and doc.version["parent"] == ref.version["content_hash"]
    assert [(h["number"], h["content_hash"], h["author"]) for h in doc.history] == [(1, ref.version["content_hash"], "anonymous")]
    assert {pr.annotator for pr in doc.provenance.values()} == {"anonymous", None}
    d = L.diff(ref, doc)                                         # only the names changed: same voxels, same shapes
    shapes = ["s0freehand1", "s0line00001", "s0polygon01"]
    assert d["provenance"]["changed"] == [1] and d["annotations"]["changed"] == shapes and not d["identical"]
    for a in shapes:                                             # of each traced shape, only who drew it
        before, after = ref.annotations[a].to_dict(), doc.annotations[a].to_dict()
        assert after["author"] == "anonymous" and {**before, "author": "anonymous"} == after
    assert all(s["status"] == "same" for s in d["label_sets"].values())
    L.commit(doc, "reviewer", "after review")                    # the chain goes on from the anonymous version
    assert L.verify_version(doc) and doc.version["number"] == 3


def test_roundtrip_and_neuroglancer_state():
    data = project_bytes()
    p = P.read(data)
    ng = p.neuroglancer_state(base="http://127.0.0.1:8000/", stamp="zz")
    for name in (HREG, PY):
        url = P._layer_url(layer(ng, name))
        assert url.startswith("precomputed://http://127.0.0.1:8000/virtual/seg/") and url.endswith(".zz")
        assert P.run_params_of(url) == orig_params(name)       # same parameters and code: the same segmentation
    assert layer(ng, "trace: regions") is None
    assert [a["id"] for a in layer(ng, "trace outlines")["annotations"]] == ["userpoly1"]
    assert layer(ng, "allineate detections") == layer(NG, "allineate detections")
    for k in ("position", "crossSectionScale", "layout", "dimensions"):
        assert ng[k] == NG[k]
    summary = "\n".join(p.summary())
    assert "self-asserted" in summary and "Python code code/" in summary


RUNS = pathlib.Path(__file__).resolve().parents[1] / "packages" / "runtime" / "test" / "fixtures" / "run-params"


@pytest.mark.parametrize("name", ["retired", "onnx"])
def test_runs_of_the_job_runtime_and_exported_networks_round_trip(name):
    """Run parameters as the #51 and #58 writers produce them (a tile, an ONNX model with precision) are kept byte for byte:
    the volume id, and so the regenerated labels, stay the same after a save and a load (#133)."""
    params = json.loads((RUNS / f"{name}.json").read_text())
    url = "precomputed://http://127.0.0.1:8000/virtual/seg/" + P.encode_params(params)
    ng = copy.deepcopy(NG)
    ng["layers"].append({"type": "segmentation", "name": f"run {name}", "source": url})
    p = P.read(project_bytes(neuroglancer=ng))
    run = next(r for r in p.model_runs if r["layer"] == f"run {name}")
    assert run["params"] == params
    back = P._layer_url(layer(p.neuroglancer_state(base="http://127.0.0.1:8000/", stamp="zz"), f"run {name}"))
    assert back == url + ".zz"                                  # same encoding: the same volume id as the TypeScript writer's


def test_label_document_objects_and_extra_runs():
    doc = L.LabelDocument.from_dict(LABELS)
    doc.paint("tissue", (slice(0, 1), slice(0, 4), slice(0, 4)), "tissue", 1)
    data = P.write(labels={"pseudo": doc}, model_runs=[{"params": {"model": "cellpose", "diameter": 12}}], created_by=None)
    p = P.read(data)
    assert p.labels["pseudo"].equals(doc)
    assert p.model_runs == [{"code": None, "params": {"model": "cellpose", "diameter": 12}, "layer": None}]
    assert p.view == {"ui": {}, "neuroglancer": {}} and p.created_by is None


def test_without_code():
    p = P.read(project_bytes(include_code=False))
    assert layer(p.view["neuroglancer"], PY) is None
    assert p.model_runs[1] == {"layer": None, "params": {k: v for k, v in orig_params(PY).items() if k != "code"}, "code": None,
                               "code_stripped": True}
    assert p.code == {} and p.manifest["editor_code"] is None


def test_write_project_keeps_unknown_keys_runs_and_code():
    data = rezip(project_bytes(), lambda f: f.update({"project.json": json.dumps(
        {**json.loads(f["project.json"]), "schema_version": "1.3.0", "future": {"a": 1}}).encode()}))
    p = P.read(data)
    assert p.manifest["future"] == {"a": 1}
    doc = copy.deepcopy(p.labels["trace"])
    doc.erase("regions", None)
    q = P.read(P.write_project(None, p, labels={"trace": doc}, created_by="reviewer"))
    assert q.manifest["future"] == {"a": 1} and q.created_by == "reviewer" and q.manifest["schema_version"] == P.SCHEMA_VERSION
    assert q.created > p.created                  # the time of this save
    assert q.model_runs == p.model_runs and q.code == p.code and q.view == p.view
    assert not q.labels["trace"].label_sets["regions"].labels.data


def test_migrates_the_01_draft():
    p = P.read(DATA / "project-0.1.json")
    assert p.manifest["schema_version"] == P.SCHEMA_VERSION and "migrated from project version 0.1.0" in p.warnings[0]
    assert [(r["layer"], r["params"].get("kind", r["params"].get("model"))) for r in p.model_runs] == [
        (HREG, "hregions"), (PY, "py"), (None, "cellpose")]
    assert p.run_params(1) == orig_params(PY)
    assert p.labels["labels"].equals(L.LabelDocument.from_dict(LABELS))
    # the draft writer's own output (allineate.labels.to_project) migrates too
    d = L.to_project(L.LabelDocument.from_dict(LABELS))
    assert P.read(json.dumps(d).encode()).labels["labels"].equals(L.LabelDocument.from_dict(LABELS))


# ---- Annotate's settings and the shapes hidden in the list of annotations (project format 1.1.0, issue #253)
SETTINGS = UI["annotate"]


@pytest.mark.parametrize("name", ["ts-v1.allineate.zip", "python-v1.allineate.zip"])
def test_annotate_settings_come_back_from_both_writers(name):
    assert sorted(SETTINGS) == sorted(P._SETTING_KEYS)                 # the fixture holds every setting
    p = P.read(DATA / name)
    assert p.manifest["schema_version"] == P.SCHEMA_VERSION == "1.1.0" and p.warnings == []
    assert p.view["ui"]["annotate"] == SETTINGS and P.annotate_settings(SETTINGS) == (SETTINGS, [])
    assert any(line.startswith("Annotate settings, label 'pial surface', 1 shapes hidden") for line in p.summary())
    q = P.read(P.write_project(None, p))                                # written again by Python: the same
    assert q.view["ui"]["annotate"] == SETTINGS


def test_a_broken_setting_is_left_out_with_a_warning():
    bad = {**SETTINGS, "fill": "yes", "simplify": 3, "smooth": True, "cls": 256,
           "label": {"source": "list", "list": "regions", "text": "cortex", "class": 5},
           "hidden": ["s0freehand1", "not an id!", 7, "s0freehand1"], "later": {"kept": 1}}
    settings, dropped = P.annotate_settings(bad)
    assert settings == {"task": "regions", "stroke": "add", "blind": False, "edit_tol": 2, "ontologies": "uberon", "hidden": ["s0freehand1"]}
    assert [d.split(":")[0] for d in dropped] == [f"view.ui.annotate.{k}" for k in ("cls", "fill", "simplify", "smooth", "label", "hidden")]
    assert P.annotate_settings({"label": None, "hidden": "sA"}) == (
        {"label": None}, [f"view.ui.annotate.hidden: a list of at most {P.LIMITS['annotations_per_doc']} shape ids required"])
    assert P.annotate_settings("regions") == ({}, ["view.ui.annotate: an object required"])
    assert P.annotate_settings({"label": {"source": "text", "text": "x", "junk": 1}})[0] == {"label": {"source": "text", "text": "x"}}

    def edit(files):
        m = json.loads(files["project.json"]); m["view"]["ui"]["annotate"] = bad; files["project.json"] = json.dumps(m).encode()
    p = P.read(rezip(project_bytes(), edit))
    assert p.view["ui"]["annotate"] == {"later": {"kept": 1}, **settings}  # keys that are not settings stay as written
    assert len(p.warnings) == 6 and p.warnings[0].startswith("a setting was left out (view.ui.annotate.cls: ")


def test_a_shape_id_that_ends_in_a_line_break_is_not_one():
    """The browser reader (project.ts) refuses it; ``$`` in a Python pattern also matches before a final line break."""
    assert P.annotate_settings({"hidden": ["alice/s0freehand1", "x" * 129]}) == (                       # an id after a merge (#453)
        {"hidden": ["alice/s0freehand1"]}, ["view.ui.annotate.hidden: 1 entries that are not shape ids"])
    assert P.annotate_settings({"hidden": ["s0freehand1\n", "s0freehand1"]}) == (
        {"hidden": ["s0freehand1"]}, ["view.ui.annotate.hidden: 1 entries that are not shape ids"])


def test_a_1_0_file_without_settings_still_loads():
    old = {"task": "layers", "cls": 9, "stroke": "subtract", "blind": True}

    def edit(files):
        m = json.loads(files["project.json"]); m["schema_version"] = "1.0.0"; m["view"]["ui"]["annotate"] = old
        files["project.json"] = json.dumps(m).encode()
    p = P.read(rezip(project_bytes(), edit))
    assert p.warnings == [] and p.view["ui"]["annotate"] == old and P.annotate_settings(old) == (old, [])
    assert not any(line.startswith("Annotate settings") for line in p.summary())

    def drop(files):
        m = json.loads(files["project.json"]); m["view"]["ui"].pop("annotate"); files["project.json"] = json.dumps(m).encode()
    q = P.read(rezip(project_bytes(), drop))
    assert q.warnings == [] and "annotate" not in q.view["ui"]


# ---- Review's queue and decisions with their slab (project format 1.1.0, issue #253)

@pytest.mark.parametrize("name", ["ts-v1.allineate.zip", "python-v1.allineate.zip", "deflated.allineate.zip"])
def test_the_review_queue_comes_back_from_both_writers(name):
    assert P.review_errors(REVIEW) == []
    p = P.read(DATA / name)
    assert p.review == REVIEW and p.warnings == []
    assert "review queue of MITU01 YO sample 90: 2 items, 1 decision" in p.summary()
    q = P.read(P.write_project(None, p))                                # written again by Python: the same
    assert q.review == REVIEW
    assert "review" not in P.read(project_bytes()).manifest            # no queue, no key


def _with_review(edit):
    def go(files):
        m = json.loads(files["project.json"])
        r = edit(copy.deepcopy(REVIEW))
        if r is None:
            m.pop("review", None)
        else:
            m["review"] = r
        files["project.json"] = json.dumps(m).encode()
    return rezip(project_bytes(review=REVIEW), go)


@pytest.mark.parametrize("why,edit", [
    ("review: an object required", lambda r: "v1"),
    ("review.schema", lambda r: {**r, "schema": "allineate.review/2"}),
    ("review.slab: the slab", lambda r: {**r, "slab": None}),
    ("review.slab.strips", lambda r: {**r, "slab": {**r["slab"], "strips": ["../../etc"]}}),
    ("review.items:", lambda r: {**r, "items": r["items"][:1] * 1001}),
    ("review.items[1].id", lambda r: {**r, "items": r["items"][:1] * 2}),
    ("review.items[0].position", lambda r: {**r, "items": [{"id": "v1", "position": [1, "x"]}, r["items"][1]]}),
    ("review.items[0].position", lambda r: {**r, "items": [{"id": "v1", "position": [1, True]}, r["items"][1]]}),
    ("review.records[0].item", lambda r: {**r, "records": [{**r["records"][0], "item": "v9"}]}),
    ("review.records[1].item", lambda r: {**r, "records": r["records"] * 2}),
    ("review.records[0].decision", lambda r: {**r, "records": [{**r["records"][0], "decision": "maybe"}]}),
    ("review.records[0].note", lambda r: {**r, "records": [{**r["records"][0], "note": "x" * 2001}]}),
    ("review.records[0].time", lambda r: {**r, "records": [{**r["records"][0], "time": "yesterday"}]}),
    ("review.records[0].view.image", lambda r: {**r, "records": [{**r["records"][0], "view": {**r["records"][0]["view"], "image": "bright"}}]}),
])
def test_a_broken_review_queue_is_left_out_with_a_warning(why, edit):
    p = P.read(_with_review(edit))
    assert "review" not in p.manifest and p.review is None and list(p.labels) == ["trace"]   # the rest of the file loads
    assert len(p.warnings) == 1 and p.warnings[0].startswith("the review queue was left out (") and why in p.warnings[0]


def test_the_review_queue_is_checked_when_written():
    q = P.read(_with_review(lambda r: None))
    assert q.warnings == [] and q.review is None                       # a file without a queue loads as before
    with pytest.raises(P.ProjectError, match=r"records\[0\]\.reviewer"):
        project_bytes(review={**REVIEW, "records": [{**REVIEW["records"][0], "reviewer": "x" * 201}]})


def test_refusals():
    good = project_bytes()
    newer = rezip(good, lambda f: f.update({"project.json": json.dumps({**json.loads(f["project.json"]), "schema_version": "2.0.0"}).encode()}))
    with pytest.raises(P.ProjectError, match="newer version"):
        P.read(newer)
    with pytest.raises(P.ProjectError, match="label file"):
        P.read(DATA / "labels-small.json")
    with pytest.raises(P.ProjectError, match="not a project file"):
        P.read(b"PK\x03\x04garbage")
    with pytest.raises(P.ProjectError, match="limit 100"):
        P.read(good, limits={"file_bytes": 100})
    raw = np.zeros(4 * 32 * 32, np.uint8)
    raw[5] = 5
    with pytest.raises(P.ProjectError, match="SHA-256 does not match"):
        P.read(rezip(good, lambda f: f.update({CHUNK: zlib.compress(raw.tobytes())})))
    with pytest.raises(P.ProjectError, match="exactly 4096 bytes"):
        P.read(rezip(good, lambda f: f.update({CHUNK: zlib.compress(bytes(64 << 20))})))
    with pytest.raises(P.ProjectError, match="missing"):
        P.read(rezip(good, lambda f: f.pop(CHUNK)))
    with pytest.raises(P.ProjectError, match="unsafe entry name"):
        P.read(rezip(good, lambda f: f.update({"../evil.py": b"x"})))
    entry = json.loads(zipfile.ZipFile(io.BytesIO(good)).read("project.json"))["model_runs"][1]["code"]["entry"]
    with pytest.raises(P.ProjectError, match="SHA-256 does not match the manifest|the manifest says"):
        P.read(rezip(good, lambda f: f.update({entry: f[entry].replace(b"np", b"os")})))
    with pytest.raises(P.ProjectError, match="ratio above"):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("project.json", b" " * (8 << 20))
        P.read(buf.getvalue())
    def twice(f):                       # the same chunk under a second spelling, with its own entry: past the grid
        d = json.loads(f["labels/trace/document.json"])
        data = d["label_sets"]["regions"]["labels"]["data"]
        data["00.0.0"] = {**data["0.0.0"], "file": CHUNK.replace("0.0.0", "00.0.0")}
        f[CHUNK.replace("0.0.0", "00.0.0")] = f[CHUNK]
        f["labels/trace/document.json"] = json.dumps(d).encode()
    with pytest.raises(P.ProjectError, match=r"chunk key i\.j\.k \(whole numbers, no leading zeros\) required"):
        P.read(rezip(good, twice))
    with pytest.raises(P.ProjectError, match="dtype: uint8 required"):
        P.read(rezip(good, lambda f: f.update({"labels/trace/document.json": f["labels/trace/document.json"].replace(
            b'"dtype": "uint8"', b'"dtype": "uint32"', 1)})))


def test_json_size_and_nesting_are_project_errors():
    """The 0.x JSON path and the ZIP's JSON entries: size cap, deep nesting and bad JSON raise ProjectError, never RecursionError."""
    deep = b'{"schema": "allineate.project", "schema_version": "0.1.0", "x": ' + b"[" * 100000 + b"]" * 100000 + b"}"
    with pytest.raises(P.ProjectError, match="nested more than 256 levels deep"):
        P.read(deep)
    shallow_but_deep = b'{"schema": "allineate.project", "schema_version": "0.1.0", "x": ' + b"[" * 300 + b"]" * 300 + b"}"
    with pytest.raises(P.ProjectError, match="nested more than 256 levels deep"):
        P.read(shallow_but_deep)                   # parses, but deeper than the readers accept
    with pytest.raises(P.ProjectError, match=r"the JSON project: \d+ bytes \(limit 1000\)"):
        P.read(json.dumps({"schema": "allineate.project", "schema_version": "0.1.0", "pad": "x" * 2000}).encode(), limits={"json_bytes": 1000})
    with pytest.raises(P.ProjectError, match="the JSON project: not valid JSON"):
        P.read(b'{"schema": "allineate.project", ')
    good = project_bytes()
    nested = rezip(good, lambda f: f.update({"project.json": f["project.json"][:-2] + b', "x": ' + b"[" * 5000 + b"]" * 5000 + b"}\n"}))
    with pytest.raises(P.ProjectError, match="project.json: nested more than 256 levels deep"):
        P.read(nested)
    with zipfile.ZipFile(io.BytesIO(good)) as z:
        sizes = {i.filename: i.file_size for i in z.infolist()}
    lim = sizes["project.json"] + 1
    assert sizes["labels/trace/document.json"] > lim              # project.json is smaller than the label document
    with pytest.raises(P.ProjectError, match=rf"labels/trace/document\.json: \d+ bytes \(limit {lim}\)"):
        P.read(good, limits={"json_bytes": lim})


def _with_doc(edit):
    def f(files):
        d = json.loads(files["labels/trace/document.json"])
        edit(d)
        files["labels/trace/document.json"] = json.dumps(d).encode()
    return f


def test_label_document_caps_apply_to_project_files():
    """The caps of allineate.labels.LIMITS (security review F12, #77) refuse a label document in a project before any chunk is
    decompressed; the decompression itself is allineate.labels.inflate_exact."""
    good = project_bytes()

    def big_chunks(d):
        for s in d["label_sets"].values():
            for an in ("labels", "prov"):
                if an in s:
                    s[an]["chunks"] = [400, 320, 320]

    def long_outline(d):
        g = d["annotations"][0]["geometry"]
        g["vertices_um"] = (g["vertices_um"] * 10001)[:10001]

    def many_sets(d):
        for i in range(L.LIMITS["label_sets"]):
            d["label_sets"][f"copy{i}"] = d["label_sets"]["tissue"]

    for edit, msg in [(big_chunks, "40960000 voxels per chunk"), (long_outline, "10001 points (limit 10000)"),
                      (many_sets, "label sets (limit 64)")]:
        with pytest.raises(P.ProjectError, match=re.escape(msg)):
            P.read(rezip(good, _with_doc(edit)))
    with pytest.raises(P.ProjectError, match="decode to more than 3 bytes"):
        P.read(good, limits={"label_bytes": 3})


def test_float_shapes_and_bool_chunks_are_refused_before_the_caps():
    """Review of #89: array shapes of 10.0 (equal to 10 in Python) counted as 0 decoded bytes, so they slipped past the
    decoded-size cap; chunk shapes of true (equal to 1) skipped the chunk count. Both are refused as not integers."""
    good = project_bytes()

    def float_shapes(d):
        for s in d["label_sets"].values():
            for an in ("labels", "prov"):
                if an in s:
                    s[an]["shape"] = [float(x) for x in s[an]["shape"]]

    def bool_chunks(d):
        for s in d["label_sets"].values():
            for an in ("labels", "prov"):
                if an in s:
                    s[an]["chunks"] = [True, True, True]

    with pytest.raises(P.ProjectError, match="decode to more than 3 bytes"):
        P.read(good, limits={"label_bytes": 3})
    for edit, msg in [(float_shapes, "shape: must equal volume.shape"), (bool_chunks, "chunks: three positive integers")]:
        for limits in ({"label_bytes": 3}, None):
            with pytest.raises(P.ProjectError, match=re.escape(msg)):
                P.read(rezip(good, _with_doc(edit)), limits=limits)
        doc = copy.deepcopy(LABELS)
        edit(doc)
        with pytest.raises(P.ProjectError, match=re.escape(msg)):
            P.build(labels={"trace": doc})


def test_manifest_validation_matches_the_browser_rules():
    m = json.loads(zipfile.ZipFile(io.BytesIO(project_bytes())).read("project.json"))
    assert P.validate_manifest(m) == []
    for k in ("schema", "schema_version", "created", "created_by", "view", "sources", "model_runs", "labels", "editor_code"):
        assert P.validate_manifest({kk: v for kk, v in m.items() if kk != k}), k
    bad = copy.deepcopy(m)
    bad["model_runs"][1]["params"]["code"] = "print(1)"
    assert any("stored as its own entry" in e for e in P.validate_manifest(bad))
    bad = copy.deepcopy(m)
    bad["view"]["neuroglancer"]["layers"][1]["source"] = "run:7"
    assert any("names no model run" in e for e in P.validate_manifest(bad))
    bad = copy.deepcopy(m)
    bad["model_runs"][1]["code"] = None
    assert any("needs its code" in e for e in P.validate_manifest(bad))
    schema = json.loads((DATA.parents[2] / "packages/annotate/schema/project-1.schema.json").read_text())
    assert sorted(schema["required"]) == sorted(["schema", "schema_version", "created", "created_by", "view", "sources", "model_runs",
                                                 "labels", "editor_code"])


TOKEN = "0123456789abcdef0123456789abcdef"   # a page token (issue #73): the volume URLs of a Neuroglancer page carry its token


def test_page_tokens_are_read_and_left_out_of_the_file():
    """A view whose virtual volume URLs carry a page token (``virtual/<token>/<kind>/``) is saved as the same project: the
    model runs are found, the token is left out (it means nothing outside its page); a raw segmentation URL with a token is
    refused like one without, and a slab with a token still counts as a source. The same rules as project.ts."""
    text = json.dumps(NG)
    for kind in ("seg", "slab"):
        text = text.replace(f"/virtual/{kind}/", f"/virtual/{TOKEN}/{kind}/")
    ng_t = json.loads(text)
    assert f"/virtual/{TOKEN}/seg/" in json.dumps(ng_t) and f"/virtual/{TOKEN}/slab/" in json.dumps(ng_t)
    plain = json.loads(zipfile.ZipFile(io.BytesIO(project_bytes())).read("project.json"))
    tokened = json.loads(zipfile.ZipFile(io.BytesIO(project_bytes(neuroglancer=ng_t))).read("project.json"))
    assert tokened == plain and TOKEN not in json.dumps(tokened)
    assert P.run_params_of(P._layer_url(layer(ng_t, PY))) == orig_params(PY)
    assert P.without_page_token(f"precomputed://h/virtual/{TOKEN}/slab/a+b") == "precomputed://h/virtual/slab/a+b"
    bad = copy.deepcopy(plain)
    bad["view"]["neuroglancer"]["layers"][1]["source"] = f"precomputed://http://x/virtual/{TOKEN}/seg/eyJr.1"
    assert any("not a virtual/seg URL" in e for e in P.validate_manifest(bad))
    slab = next(lay for lay in ng_t["layers"] if lay["type"] == "image")

    def zarrs(lay):
        return [s["zarr"] for s in P._view_sources({"layers": [lay]})]
    assert zarrs(slab) == zarrs(layer(NG, slab["name"])) and len(zarrs(slab)) == 2


def test_cli(capsys):
    assert P.main(["info", str(DATA / "ts-v1.allineate.zip")]) == 0
    out = capsys.readouterr().out
    assert "run 1: py -> layer 'py: probe'" in out and "6 annotations (3 traced shapes)" in out
    assert P.main(["info", str(DATA / "labels-small.json")]) == 1
    assert P.main([]) == 2


# ---------------------------------------------------------------- names left out of a merged document (#129)

SEEDS = (b"Seeded Original Alpha", b"Seeded Original Beta", b"Seeded Display Alpha", b"Seeded Display Beta",
         b"Seeded Merger", b"Seeded Reviewer", b"Seeded Committer", b"Seeded Saver")


def test_names_left_out_of_a_merged_document():
    """allineate.merge's seeded merge (merged-names.json) saved by the page without names (ts-anon-merged-v1.allineate.zip,
    written by project.test.ts): no seeded name in any entry, decoded; the identity fields are gone; the new version
    the save recorded verifies here, and the rest of the document is unchanged."""
    data = (DATA / "ts-anon-merged-v1.allineate.zip").read_bytes()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for i in z.infolist():
            raw = z.read(i)
            text = zlib.decompress(raw) if "/chunks/" in i.filename else raw
            assert [s for s in SEEDS if s in text] == [], i.filename
            assert b"Seeded" not in text, i.filename
    src = L.LabelDocument.from_dict(json.loads((DATA / "merged-names.json").read_text()))
    assert L.verify_version(src) and b"Seeded Display Alpha" in (DATA / "merged-names.json").read_bytes()
    p = P.read(data)
    doc = p.labels["merged"]
    assert p.created_by is None
    assert L.verify_version(doc)
    assert doc.version["number"] == src.version["number"] + 1 and doc.version["parent"] == src.version["content_hash"]
    assert all("identity" not in pr.params and "exported_annotator" not in pr.params for pr in doc.provenance.values())
    assert {pr.annotator for pr in doc.provenance.values()} == {"anonymous"}
    d = L.diff(src, doc)  # only the names changed
    assert not d["annotations"]["changed"] and all(s["status"] == "same" for s in d["label_sets"].values())
    assert sorted(doc.label_sets) == sorted(src.label_sets)


# ---------------------------------------------------------------- label set names at the shared limit (#130)

LONGEST = ["tissue__" + "p" * 55 + "x", "tissue__" + "p" * 55 + "y"]  # 64 characters, the same first 63
OVER = "tissue__" + "p" * 57


def with_sets(names):
    d = copy.deepcopy(LABELS)
    t = d["label_sets"].pop("tissue")
    for n in names:
        d["label_sets"][n] = copy.deepcopy(t)
    return d


def test_the_set_name_limit_is_shared_with_the_label_schema_and_the_typescript_reader():
    ts = (pathlib.Path(__file__).resolve().parents[1] / "packages" / "annotate" / "src" / "project.ts").read_text()
    assert P.SET_NAME_MAX == L.SET_NAME_MAX == int(ts.split("export const SET_NAME_MAX = ")[1].split(";")[0]) == 64


def test_set_names_at_the_limit_round_trip_and_one_more_character_is_refused():
    assert [len(n) for n in LONGEST] == [64, 64] and len(OVER) == 65
    back = P.read(project_bytes(labels={"trace": with_sets(LONGEST)}))
    assert sorted(back.labels["trace"].label_sets) == sorted(["cells", "regions", *LONGEST])
    ts = P.read(DATA / "ts-setnames-v1.allineate.zip")  # the same names, written by the TypeScript writer
    tissue = L.LabelDocument.from_dict(LABELS).label_sets["tissue"].labels.get()
    for n in LONGEST:
        assert np.array_equal(ts.labels["trace"].label_sets[n].labels.get(), tissue)
    empty = ts.label_json["trace"]["label_sets"]["regions__candidate"]  # a set without chunks (all conflicts)
    assert empty["labels"]["data"] == {} and empty["labels"]["encoding"] == "zlib+base64"
    why = r"invalid name \(letters, digits, '_' and '-', 1 to 64 characters; this one has 65\)"
    with pytest.raises(P.ProjectError, match=why):
        project_bytes(labels={"trace": with_sets([OVER])})

    def rename(f):
        doc = "labels/trace/document.json"
        d = json.loads(f[doc])
        s = d["label_sets"].pop(LONGEST[0])
        for a in (s["labels"], s["prov"]):
            for rec in a["data"].values():
                new = rec["file"].replace(f"/chunks/{LONGEST[0]}/", f"/chunks/{OVER}/")
                f[new] = f.pop(rec["file"])
                rec["file"] = new
        d["label_sets"][OVER] = s
        f[doc] = json.dumps(d).encode()
    with pytest.raises(P.ProjectError, match=why):
        P.read(rezip(project_bytes(labels={"trace": with_sets(LONGEST[:1])}), rename))


def test_half_a_character_in_a_project_file_is_read_and_written():
    """Half a character (a lone surrogate, "\\ud83d" in JSON) in a label document and in the manifest: the writer keeps it
    as its escape, as the page does, and the version of the document holds when the file is read again."""
    d = copy.deepcopy(LABELS)
    d["provenance"][0]["notes"] = "half \ud83d of an emoji"
    d["version"]["content_hash"] = L.stored_hash(d)
    data = project_bytes(labels={"trace": d}, title="half \ud83d")
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        entries = {n: z.read(n).decode("utf-8") for n in ("project.json", "labels/trace/document.json")}
    assert all("half \\ud83d" in t for t in entries.values())
    p = P.read(data)
    assert p.manifest["title"] == "half \ud83d" and L.verify_version(p.labels["trace"])
    assert p.labels["trace"].to_dict()["provenance"][0]["notes"] == "half \ud83d of an emoji"
    other = rezip(data, _with_doc(lambda x: None))                # the document written by another writer: all escapes
    assert L.verify_version(P.read(other).labels["trace"])


def test_info_prints_half_a_character_as_its_escape(tmp_path, capsys):
    """``info`` printed a name with half a character (a lone surrogate) as it was, and stopped with a UnicodeEncodeError."""
    f = tmp_path / "half.allineate.zip"
    f.write_bytes(project_bytes(created_by="half \ud83d"))
    assert P.main(["info", str(f)]) == 0
    assert " by half \\ud83d (self-asserted)" in capsys.readouterr().out


def test_half_a_character_in_run_parameters_gives_the_volume_id_of_the_page():
    """The page writes half a character (a lone surrogate) in run parameters as its escape; encode_params stopped there."""
    params = {"kind": "x", "note": "half \ud83d"}
    assert P.encode_params(params) == "eyJraW5kIjoieCIsIm5vdGUiOiJoYWxmIFx1ZDgzZCJ9"   # core's encodeParams of the same
    assert P.decode_params(P.encode_params(params)) == params


def test_half_a_character_in_python_code_is_written_as_the_page_writes_it():
    """Python code of a run with half a character (a lone surrogate) stopped the writer. It is now written with U+FFFD in
    its place, as the page's TextEncoder writes it."""
    params = {**orig_params(PY), "code": "print('half \ud83d')\n"}
    ng = copy.deepcopy(NG)
    ng["layers"].append({"type": "segmentation", "name": "py: half",
                         "source": "precomputed://http://127.0.0.1:8000/virtual/seg/" + P.encode_params(params)})
    p = P.read(project_bytes(neuroglancer=ng))
    ref = next(r for r in p.model_runs if r["layer"] == "py: half")["code"]
    with zipfile.ZipFile(io.BytesIO(project_bytes(neuroglancer=ng))) as z:
        assert z.read(ref["entry"]) == b"print('half \xef\xbf\xbd')\n"
    assert p.code[ref["entry"]] == "print('half \ufffd')\n"
