"""Write the project-file test fixtures (issue #22) into tests/fixtures/project/.

    PYTHONPATH=src python scripts/make_project_fixtures.py

Fixtures (small, committed): a label document (painted sets, erase outlines, traced vector shapes), a viewer state with every kind of layer the project file treats specially,
Review's queue with its slab (review.json), a 0.1 draft project (hwseg.labels.to_project), a project ZIP written by Python and the same re-zipped with deflate. The
TypeScript tests read them (packages/annotate/test/project.test.ts) and write ts-v1.allineate.zip and
ts-anon-v1.allineate.zip, saved without names (UPDATE_PROJECT_FIXTURES=1 npx vitest run packages/annotate), which the
Python tests read (tests/test_project.py).
"""
from __future__ import annotations

import io
import json
import pathlib
import zipfile

import numpy as np

from hwseg import labels as L
from hwseg import project as P

OUT = pathlib.Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "project"
CREATED = "2026-12-16T12:00:00Z"
IDS = ["209597b8-a433-4411-8697-ec99138fc7f6", "52cc05ca-d4af-4ca5-a25a-1ae7abdae442"]   # YO MITU01 sample 90, strips 1-2
SITE = "https://sensein.group/allineate/"
PY_CODE = "import numpy as np\nv = await ng.read(depth=3)\nawait ng.segmentation((v.data > 5).astype(np.uint32), view=v, name=\"probe\")\n"
EDITOR_CODE = "print('editor code: never run on load')\n"


def label_doc() -> L.LabelDocument:
    """A small document like the viewer's tracing export (semantic sets, add / subtract outlines) plus an instance set."""
    vol = L.VolumeRef(shape=(6, 40, 50), voxel_size_um=(8.0, 5.0, 5.0), origin_um=(2.0, 1.25, 1.25), dandiset="000108",
                      asset="+".join(IDS), level=2)
    doc = L.LabelDocument(vol, doc_id="fixture1")
    h = doc.add_provenance("human", annotator="annotator-a", date=CREATED, tool="allineate.trace", tool_version="1")
    cp = doc.add_provenance("pseudo", tool="cellpose", tool_version="3.0.10", date="2026-12-14", params={"diameter": 12})
    doc.add_label_set("regions", "regions", (4, 32, 32))           # edge chunks are clipped: 6 % 4, 40 % 32, 50 % 32
    doc.add_label_set("tissue", "tissue", (4, 32, 32))
    doc.add_label_set("cells", "cells", (4, 32, 32))
    m = np.zeros((1, 30, 40), bool)
    m[0, 2:28, 3:38] = True
    doc.paint("regions", (slice(3, 4), slice(5, 35), slice(5, 45)), "cortex", h, m)
    doc.erase("regions", (slice(3, 4), slice(12, 20), slice(12, 22)))
    doc.paint("tissue", (slice(0, 6), slice(30, 40), slice(40, 50)), "tissue", h)
    doc.add_instance("cells", (slice(1, 3), slice(8, 12), slice(8, 12)), "nucleus_soma", cp)
    for mode, verts in (("add", [[7.5, 7.5], [7.5, 227.5], [177.5, 227.5], [177.5, 7.5]]),
                        ("subtract", [[61.25, 61.25], [61.25, 111.25], [101.25, 111.25], [101.25, 61.25]])):
        doc.add_annotation("polygon", "cortex", h, {"plane": {"axis": "z", "position_um": 26.0}, "vertices_um": verts},
                           label_set="regions", properties={"mode": mode, "tool": "trace", "level": 2})
    doc.add_annotation("point", "nucleus_soma", cp, {"position_um": [18.0, 51.25, 51.25]}, label_set="cells", instance=1)
    # vector shapes as the viewer's tracing tools write them (label schema 1.1 / 1.2; issues #145, #147, #148, #149): an open
    # line, a polygon and a freehand region, each bound to one plane, with a label record (free text, an ontology term, a
    # list item), who drew it and when, and an outline color set in the regions list
    z = {"axis": "z", "position_um": 26.0}
    trace = {"tool": "trace", "mode": "add", "level": 2}
    doc.add_annotation("polyline", "cortex", h, {"plane": z, "points_um": [[26.0, 30.0, 40.0], [26.0, 60.0, 90.0], [26.0, 80.0, 95.5]]},
                       ann_id="s0line00001", label_set="regions", properties={**trace, "kind": "line", "fill": False, "color": "#ff8800"},
                       label={"source": "text", "text": "pial surface", "class": 5}, author="annotator-a",
                       created="2026-12-16T11:00:00.000Z")
    doc.add_annotation("polygon", "cortex", h, {"plane": z, "vertices_um": [[100.0, 100.0], [100.0, 150.0], [140.0, 125.5]]},
                       ann_id="s0polygon01", label_set="regions", properties={**trace, "kind": "polygon", "fill": True},
                       label={"source": "ontology", "term": "UBERON:0000956", "iri": "http://purl.obolibrary.org/obo/UBERON_0000956",
                              "ontology": "uberon", "version": "2026-11-05", "text": "cerebral cortex", "class": 5},
                       author="annotator-a", created="2026-12-16T11:01:00.000Z")
    doc.add_annotation("polygon", "white_matter", h, {"plane": z, "vertices_um": [[20.0, 160.0], [30.0, 190.0], [45.0, 170.0], [35.0, 158.5]]},
                       ann_id="s0freehand1", label_set="regions",
                       properties={**trace, "kind": "freehand", "fill": True, "color": "#3c8cff"},
                       label={"source": "list", "list": "regions", "text": "white matter", "class": 6}, author="annotator-b",
                       created="2026-12-16T11:02:00.000Z")
    L.commit(doc, "annotator-a", "fixture", date=CREATED)
    return doc


def seg_url(params: dict, stamp: str) -> str:
    return f"precomputed://{SITE}virtual/seg/{P.encode_params(params)}.{stamp}"


def viewer_state() -> dict:
    src = {"ids": IDS, "virtual": True, "seams": False}
    hreg = {"kind": "hregions", "level": 4, "zl": 3, "box": [10, 60, 20, 90], "src": src}
    py = {"kind": "py", "name": "probe", "code": PY_CODE, "view": {"level": 3, "box": [5, 25, 7, 31], "zA": 1, "zB": 4, "zl": 2, "src": src,
                                                                   "umPerPx": 12.5}}
    trace = {"kind": "trace", "task": "regions", "doc": "abc12345", "level": 2, "src": src}
    dims = {"x": [2.5e-6, "m"], "y": [2.5e-6, "m"], "z": [4e-6, "m"]}
    tf = {"outputDimensions": {"x": [1e-5, "m"], "y": [1e-5, "m"], "z": [1.6e-5, "m"]}, "matrix": [[1, 0, 0, 0.5], [0, 1, 0, 0.5], [0, 0, 1, 0]]}
    return {
        "dimensions": dims, "position": [1500.5, 900.25, 12.5], "crossSectionScale": 3.2, "projectionScale": 4096,
        "layout": "xy",
        "layers": [
            {"type": "image", "name": "YO slab (2 strips, stitched)", "source": f"precomputed://{SITE}virtual/slab/{'+'.join(IDS)}",
             "shaderControls": {"lo": 4.2, "hi": 9.1, "gamma": 0.8}},
            {"type": "segmentation", "name": "hwseg regions (hierarchical): depth bands / white matter", "source": seg_url(hreg, "m1"),
             "selectedAlpha": 0.55, "segmentColors": {"1": "#fde725"}},
            {"type": "segmentation", "name": "py: probe", "source": {"url": seg_url(py, "m2"), "transform": tf}, "selectedAlpha": 0.55},
            {"type": "segmentation", "name": "trace: regions", "source": seg_url(trace, "x9"), "selectedAlpha": 0.55},
            {"type": "annotation", "name": "trace outlines", "source": {"url": "local://annotations", "transform": {"outputDimensions": dims}},
             "annotations": [{"type": "polyline", "id": "trace-1", "points": [[0, 0, 12], [10, 0, 12], [10, 10, 12]], "description": "{\"trace\":1}"},
                             {"type": "polyline", "id": "userpoly1", "points": [[50, 50, 12], [60, 50, 12], [60, 60, 12]]}]},
            {"type": "annotation", "name": "hwseg detections", "visible": False, "source": {"url": "local://annotations", "transform": {"outputDimensions": dims}},
             "annotations": [{"type": "ellipsoid", "id": "d0", "center": [100, 100, 12], "radii": [3, 3, 2]}]},
        ],
        "selectedLayer": {"visible": True, "layer": "YO slab (2 strips, stitched)"},
    }


UI = {"sub": "MITU01", "stain": "YO", "sample": "90", "session": "20210919h18m20s55", "mode": "slab", "strip": IDS[0], "seams": False,
      "alpha": "55", "model": "hier_regions", "exp": False, "depth": "9", "diam": "10", "auto": False,
      # the UI modes' part of a link (packages/app/src/modes/state.ts encodeModes): the mode and Annotate's choices; since project
      # format 1.1.0 (issue #253) Annotate's tracing settings and the shapes hidden in the regions list too
      "app": "annotate", "annotate": {"task": "regions", "cls": 5, "stroke": "add", "blind": False, "tool": "polygon", "fill": True,
                                      "simplify": 1, "smooth": 0, "edit_tol": 2, "ontologies": "uberon",
                                      "label": {"source": "text", "text": "pial surface"}, "hidden": ["s0freehand1"]}}


# Review's queue and decisions with their slab (allineate.review/1, as packages/app/src/modes/review.ts exportReview writes it);
# saved in project files since format 1.1.0 (issue #253)
REVIEW = {"schema": "allineate.review/1", "note": "Reviewer names are self-asserted (no signatures yet).",
          "slab": {"sub": "MITU01", "stain": "YO", "sample": "90", "session": "20210919h18m20s55", "mode": "slab", "strips": IDS},
          "items": [{"id": "v1", "position": [412.5, 300.5, 12.5], "crossSectionScale": 2, "question": "Is the result on this view right?"},
                    {"id": "v2", "position": [610.5, 455.5, 12.5], "crossSectionScale": 2, "question": "Is the result on this view right?"}],
          "records": [{"reasons": ["boundary off"], "note": "the pial boundary drifts here", "reviewer": "reviewer-r",
                       "time": "2026-12-16T11:30:00.000Z", "view": {"position": [415.5, 301.5, 12.5], "crossSectionScale": 2},
                       "layers": ["YO slab (2 strips, stitched)", "hwseg regions (hierarchical): depth bands / white matter"],
                       "decision": "reject", "item": "v1"}]}


def upgrade_merged_names() -> None:
    """merged-names.json is a copy of hwseg.merge's seeded merge (#63), which has two commits of one content. Rewrite it in
    this hwseg.labels version's form (its schema_version is part of the content hash), with the hashes of that content, so
    verify_version holds here and in the TypeScript tests. Idempotent."""
    f = OUT / "merged-names.json"
    d = json.loads(f.read_text())
    doc = L.LabelDocument.from_dict(d)
    chain = doc.history + [doc.version]
    assert len({v["content_hash"] for v in chain}) == 1, "the chain must hold one content"
    h = doc.content_hash()
    for i, v in enumerate(chain):
        v["content_hash"], v["parent"] = h, (h if i else None)
    assert L.verify_version(doc)
    f.write_text(L.canonical_json(doc.to_dict()))


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    doc = label_doc()
    (OUT / "labels-small.json").write_text(L.canonical_json(doc.to_dict()))
    ng = viewer_state()
    (OUT / "ng-state.json").write_text(json.dumps(ng, indent=1) + "\n")
    (OUT / "ui.json").write_text(json.dumps(UI, indent=1) + "\n")
    (OUT / "review.json").write_text(json.dumps(REVIEW, indent=1) + "\n")
    old = L.to_project(doc, view_state=ng, model_runs=[{"model": "cellpose", "version": "3.0.10", "params": {"diameter": 12}}],
                       created_by="annotator-a")
    old["created"] = CREATED
    (OUT / "project-0.1.json").write_text(json.dumps(old, indent=1) + "\n")
    data = P.write(OUT / "python-v1.allineate.zip", neuroglancer=ng, ui=UI, labels={"trace": doc}, editor_code=EDITOR_CODE,
                   review=REVIEW, created=CREATED, created_by="annotator-a", app={"name": "make_project_fixtures.py"})
    buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as dst:
        for i in src.infolist():
            dst.writestr(i.filename, src.read(i), compress_type=zipfile.ZIP_DEFLATED)
    (OUT / "deflated.allineate.zip").write_bytes(buf.getvalue())
    upgrade_merged_names()
    print("\n".join(sorted(f"{p.name} {p.stat().st_size}" for p in OUT.iterdir())))


if __name__ == "__main__":
    main()
