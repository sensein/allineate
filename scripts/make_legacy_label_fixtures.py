"""Write label documents of older schema versions, as the older hwseg.labels wrote them (issue #261), into
tests/fixtures/labels/.

    python scripts/make_legacy_label_fixtures.py           # write them
    python scripts/make_legacy_label_fixtures.py --check   # exit 1 when a file differs from what the old code writes

Each ``legacy-<version>.json`` is written by ``src/hwseg/labels.py`` as it was at an older commit, read from the git
history (``git show <commit>:src/hwseg/labels.py``) and run as its own module; the working tree's library is not used:

    legacy-1.0.json   schema 1.0.0   c9dcdfbd  freehand tracing (#42), the last commit before 1.1.0
    legacy-1.1.json   schema 1.1.0   2a1eded2  vector shapes (#145), the last commit before 1.2.0
    legacy-1.2.json   schema 1.2.0   c85327d0  label-file caps (#89), main's library before 1.3.0

Each holds what a later version reads differently (docs/labels/SCHEMA.md, Compatibility), so reading it migrates the
content: a traced shape whose ``kind`` 1.1.0 refuses and a polyline off its plane (1.0), an ontology label whose term is
not a CURIE (1.1), and in every one consensus records without an accepted status, a label set named with ``__`` and a
complete background box (1.3.0). Each has two commits, so it has a version chain.

``legacy-1.3.json`` is ``legacy-1.0.json`` read by hwseg.labels 1.3.0 and written back: it carries the version that
reader records (author ``hwseg.labels``). It is written by the working tree's library, and only while that library
writes 1.3.0; after a later bump the file stays as it is, an older document like the others.

The tests (tests/test_label_versions.py, packages/annotate/test/project.test.ts) check that the current library verifies
these files as they are. Never regenerate them for a schema bump: that they keep verifying is the point.
"""
from __future__ import annotations

import argparse
import importlib.util
import pathlib
import subprocess
import sys
import tempfile
import types

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "tests" / "fixtures" / "labels"
OLD = {"1.0": "c9dcdfbd", "1.1": "2a1eded2", "1.2": "c85327d0"}


def old_library(commit: str) -> types.ModuleType:
    """``src/hwseg/labels.py`` at ``commit``, imported as a module of its own (stdlib and numpy only, at each of these
    commits)."""
    src = subprocess.run(["git", "-C", str(ROOT), "show", f"{commit}:src/hwseg/labels.py"], check=True,
                         capture_output=True, text=True).stdout
    name = f"_hwseg_labels_{commit}"
    with tempfile.TemporaryDirectory() as tmp:
        path = pathlib.Path(tmp) / f"{name}.py"
        path.write_text(src)
        spec = importlib.util.spec_from_file_location(name, path)
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod                 # dataclasses look their module up while the class body runs
        spec.loader.exec_module(mod)
    return mod


def build(L, v: tuple[int, int]):
    """The same document in each version, plus what that version allows and a later one reads differently."""
    vol = L.VolumeRef(shape=(4, 16, 16), voxel_size_um=(8.0, 5.0, 5.0), origin_um=(0.0, 0.0, 0.0), dandiset="000108",
                      asset="legacy-fixture", level=2)
    doc = L.LabelDocument(vol, doc_id=f"legacy-{v[0]}.{v[1]}")
    h = doc.add_provenance("human", annotator="annotator-a", date="2026-12-15", tool="trace", tool_version="1")
    c = doc.add_provenance("consensus", annotator="adjudicator-c", date="2026-12-15", derived_from=[h],
                           params={"rule": "majority"})                     # no status: truth before 1.3.0
    cand = doc.add_provenance("consensus", annotator="adjudicator-c", date="2026-12-15", derived_from=[h],
                              params={"status": "candidate"})               # a status meant nothing before 1.3.0
    p = doc.add_provenance("pseudo", tool="cellpose", tool_version="3.0.10", date="2026-12-14", confidence=0.75)
    doc.add_label_set("regions", "regions", (2, 8, 8))
    doc.add_label_set("cells__a1", "cells", (2, 8, 8))                       # "__" meant nothing before 1.3.0
    doc.paint("regions", (slice(1, 2), slice(2, 12), slice(2, 12)), "cortex", h)
    doc.paint("regions", (slice(1, 3), slice(10, 14), slice(4, 9)), "white_matter", c)
    doc.paint("regions", (slice(3, 4), slice(0, 3), slice(0, 3)), "cortex", cand)
    doc.add_instance("cells__a1", (slice(0, 2), slice(4, 7), slice(4, 7)), "nucleus_soma", p)
    doc.add_annotation("point", "nucleus_soma", p, {"position_um": [4.0, 27.5, 27.5]}, label_set="cells__a1", instance=1)
    doc.add_annotation("box", "background", h, {"min_um": [0.0, 0.0, 0.0], "max_um": [32.0, 40.0, 40.0]},
                       properties={"complete": True, "task": "cells"})      # a coverage region from 1.3.0 on
    z = {"axis": "z", "position_um": 8.0}
    if v == (1, 0):
        # 1.1.0 checks a traced shape's kind and that a polyline with a plane lies on it; 1.0 did not
        doc.add_annotation("polygon", "cortex", h, {"plane": z, "vertices_um": [[10.0, 10.0], [10.0, 50.0], [50.0, 30.0]]},
                           label_set="regions", properties={"tool": "trace", "kind": "spline", "mode": "add", "level": 2})
        doc.add_annotation("polyline", "cortex", h, {"plane": z, "points_um": [[8.0, 10.0, 10.0], [16.0, 40.0, 40.0]]})
    else:
        kw = {"author": "annotator-a", "created": "2026-12-15T10:00:00.000Z"}
        doc.add_annotation("polygon", "cortex", h, {"plane": z, "vertices_um": [[10.0, 10.0], [10.0, 50.0], [50.0, 30.0]]},
                           label_set="regions", properties={"tool": "trace", "kind": "freehand", "fill": True, "mode": "add",
                                                            "level": 2},
                           label={"source": "list", "list": "regions", "text": "cortex", "class": 5}, **kw)
        # 1.2.0 requires an ontology label's term to be a CURIE, with its IRI and ontology; 1.1 did not
        onto = ({"source": "ontology", "term": "cortex", "text": "cerebral cortex"} if v == (1, 1) else
                {"source": "ontology", "term": "UBERON:0000956", "iri": "http://purl.obolibrary.org/obo/UBERON_0000956",
                 "ontology": "uberon", "version": "2026-11-05", "text": "cerebral cortex", "class": 5})
        doc.add_annotation("polyline", "cortex", h, {"plane": z, "points_um": [[8.0, 10.0, 10.0], [8.0, 40.0, 45.5]]},
                           label_set="regions", properties={"tool": "trace", "kind": "line", "fill": False, "mode": "add",
                                                            "level": 2}, label=onto, **kw)
    L.commit(doc, "annotator-a", "first commit", date="2026-12-15T12:00:00Z")
    doc.erase("regions", (slice(1, 2), slice(2, 4), slice(2, 4)))
    doc.add_annotation("point", "nucleus_soma", h, {"position_um": [12.0, 50.0, 50.0]})
    L.commit(doc, "annotator-b", "second commit", date="2026-12-16T12:00:00Z")
    assert L.verify_version(doc) and L.validate(doc.to_dict()) == []
    return doc


def fixtures() -> dict[str, str]:
    out = {}
    for ver, commit in OLD.items():
        L = old_library(commit)
        assert L.SCHEMA_VERSION == f"{ver}.0", (commit, L.SCHEMA_VERSION)
        out[f"legacy-{ver}.json"] = L.canonical_json(build(L, tuple(int(x) for x in ver.split("."))).to_dict())
    return out


def rewritten_1_3(legacy_1_0: str) -> str | None:
    """legacy-1.0.json read and written back by the working tree's hwseg.labels, if it writes 1.3.0 (else None)."""
    import json

    sys.path.insert(0, str(ROOT / "src"))
    from hwseg import labels as L

    if L.SCHEMA_VERSION != "1.3.0":
        return None
    doc = L.LabelDocument.from_dict(json.loads(legacy_1_0))
    assert L.verify_version(doc) and doc.version["author"] == L.REREAD_AUTHOR
    return L.canonical_json(doc.to_dict())


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--check", action="store_true", help="compare with the committed files instead of writing them")
    args = ap.parse_args()
    files = fixtures()
    again = rewritten_1_3(files["legacy-1.0.json"])
    if again is not None:
        files["legacy-1.3.json"] = again
    bad = []
    for name, text in files.items():
        f = OUT / name
        if args.check:
            if not f.exists() or f.read_text() != text:
                bad.append(name)
        else:
            OUT.mkdir(parents=True, exist_ok=True)
            f.write_text(text)
            print(f"{f.relative_to(ROOT)} {len(text)}")
    if bad:
        print("differ from what the old code writes:", ", ".join(bad))
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
