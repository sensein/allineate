"""Label versions (issue #261), and label files older than 1.4.0 (#357).

A version's ``content_hash`` covers the document as it was written, with its own ``schema_version``. When allineate.labels
reads a document whose stored version held and holds it in another form (a newer patch version, a top-level key it does not
know, a schema bump), it records that change as a version: number + 1, parent the stored hash. So what it writes verifies in
both readers, and a later bump needs no fixture regenerated.

A label file older than 1.4.0 is not opened: 1.4.0 changed what an outline marks, and there is no release before it
(docs/labels/SCHEMA.md, "Compatibility"). ``tests/fixtures/labels/legacy-1.{0,1,2}.json`` were written by the allineate.labels
of older commits, ``legacy-1.3.json`` is legacy-1.0 read and written back by 1.3.0, and
``tests/fixtures/project/ts-anon-legacy-v1.allineate.zip`` is the page's save of the four (#351). They are kept as files that
both readers refuse, with the reason; never regenerate them.
"""
import copy
import json
import pathlib
import re

import numpy as np
import pytest

from allineate import labels as L
from allineate import project as P

FIX = pathlib.Path(__file__).resolve().parent / "fixtures"
OLDER = ["1.0", "1.1", "1.2", "1.3"]                            # written by older libraries
MAJOR, MINOR, PATCH = map(int, L.SCHEMA_VERSION.split("."))
NEXT = f"{MAJOR}.{MINOR + 1}.0"                                   # a simulated schema bump
LEGACY_ZIP = FIX / "project" / "ts-anon-legacy-v1.allineate.zip"


def stored(v: str) -> dict:
    return json.loads((FIX / "labels" / f"legacy-{v}.json").read_text())


def read(d: dict) -> L.LabelDocument:
    return L.LabelDocument.from_dict(copy.deepcopy(d))


def written(doc: L.LabelDocument) -> dict:
    return json.loads(L.canonical_json(doc.to_dict()))


def why(version: str) -> str:
    return rf"earlier version of the label format \({version.replace('.', r'[.]')}\).*The file is unchanged"


def current() -> dict:
    """legacy-1.3's content as a document of this version, committed: four versions, the last one holds. Its shapes mean
    the same in 1.4.0 (no outline without its fill, no rings)."""
    doc = read({**stored("1.3"), "schema_version": L.PLAIN_VERSION})
    assert not L.verify_version(doc)                             # the schema version is content: the old version no longer holds
    L.commit(doc, "annotator-c", "marked 1.4.0", date="2026-12-25")
    return written(doc)


@pytest.mark.parametrize("v", OLDER)
def test_each_fixture_is_an_older_document_as_its_library_wrote_it(v):
    d = stored(v)
    assert d["schema_version"] == f"{v}.0" and d["schema_version"] < L.OLDEST_VERSION
    assert L.stored_hash(d) == d["version"]["content_hash"] and L.verify_stored(d)  # its version holds as written
    assert [h["author"] for h in d["history"]][:1] == ["annotator-a"] and d["version"]["number"] == len(d["history"]) + 1


@pytest.mark.parametrize("v", OLDER)
def test_a_label_file_older_than_1_4_0_is_refused_with_the_reason_and_left_as_it_is(v, tmp_path):
    f = FIX / "labels" / f"legacy-{v}.json"
    before = f.read_bytes()
    d = json.loads(before)
    assert L.validate(d) == [f"schema_version: {L.older_error(d['schema_version'])}"]
    with pytest.raises(L.SchemaError, match=why(d["schema_version"])):
        L.LabelDocument.from_dict(d)
    with pytest.raises(L.SchemaError, match=why(d["schema_version"])):   # a 0.x JSON project holding it
        L.from_project({**L.to_project(read(current())), "labels": d})
    with pytest.raises(P.ProjectError, match=why(d["schema_version"])):
        P.read(json.dumps({**L.to_project(read(current())), "labels": d}).encode())
    L.write_store(read(current()), tmp_path / "store")                  # a directory store marked older
    m = json.loads((tmp_path / "store" / "labels.json").read_text())
    (tmp_path / "store" / "labels.json").write_text(json.dumps({**m, "schema_version": d["schema_version"]}))
    with pytest.raises(L.SchemaError, match=why(d["schema_version"])):
        L.read_store(tmp_path / "store")
    assert f.read_bytes() == before


def test_a_project_file_with_older_labels_is_refused_with_the_reason_for_each():
    """The page's save without names of the four older fixtures (#351): nothing of it is read, and the first one names
    the reason."""
    data = LEGACY_ZIP.read_bytes()
    with pytest.raises(P.ProjectError) as e:
        P.read(data)
    assert e.value.errors == [f"labels[legacy_1_0].schema_version: {L.older_error('1.0.0')}"]
    assert LEGACY_ZIP.read_bytes() == data


@pytest.mark.parametrize("v", [None, "2.0.0", "0.9.0", "1.4", "1.4.0\n", " 1.4.0", "v1.4.0", 140, [1, 4, 0]])
def test_a_label_file_without_a_1_x_version_is_refused_in_the_words_of_the_page(v):
    """No version, another major version or not a version, also "1.4.0" with a line break, which the page refuses too
    (#357): the same words as the page (packages/annotate/src/project.ts, validateLabelDoc)."""
    d = current()
    if v is None:
        del d["schema_version"]
    else:
        d["schema_version"] = v
    want = f"schema_version: {L.OLDEST_VERSION} or later in {MAJOR}.x required"
    assert want == "schema_version: 1.4.0 or later in 1.x required" and want in L.validate(d)
    with pytest.raises(L.SchemaError, match=re.escape(want)):
        L.LabelDocument.from_dict(d)
    assert f"labels[x].{want}" in P._label_doc_errors(d, "x", "inline")


def test_the_current_document_verifies_and_written_back_reads_without_a_new_version():
    d = current()
    assert d["schema_version"] == L.PLAIN_VERSION and L.verify_stored(d) and [h["number"] for h in d["history"]] == [1, 2, 3]
    doc = read(d)
    assert L.verify_version(doc) and doc.version == d["version"] and doc.history == d["history"]
    L.commit(doc, "annotator-d", "after reading", date="2026-12-26")
    assert L.verify_stored(written(doc))


def _edit_voxel(d):
    a = d["label_sets"]["regions"]["labels"]
    arr = L.SparseLabelArray.from_dict(a)
    ch = next(c for _, c in sorted(arr.data.items()) if (c == L.class_id("cortex")).any())
    z, y, x = map(int, np.argwhere(ch == L.class_id("cortex"))[0])
    ch[z, y, x] = L.class_id("white_matter")                     # same provenance record: a valid document, other labels
    d["label_sets"]["regions"]["labels"] = arr.to_dict()


EDITS = {
    "a label voxel": _edit_voxel,
    "an annotation's geometry": lambda d: d["annotations"][0]["geometry"]["position_um"].__setitem__(0, 12.0),
    "an annotation's class": lambda d: next(a for a in d["annotations"] if a["type"] == "box").__setitem__("class", "ignore"),
    "a provenance record": lambda d: d["provenance"][0].__setitem__("annotator", "annotator-z"),
    "an instance's class": lambda d: d["label_sets"]["cells__a1"]["instances"]["1"].__setitem__("class", "background"),
    "the class table (an entry removed)": lambda d: d["classes"].pop("12"),
    "the class table (a class renamed)": lambda d: d["classes"].__setitem__("5", "grey_matter"),
    "the schema version": lambda d: d.__setitem__("schema_version", "1.1.0" if d["schema_version"] != "1.1.0" else "1.2.0"),
    "the recorded hash": lambda d: d["version"].__setitem__("content_hash", "0" * 64),
    "the history": lambda d: d["history"][0].__setitem__("content_hash", "0" * 64),
}


@pytest.mark.parametrize("edit", sorted(EDITS))
def test_a_tampered_copy_fails(edit):
    d = current()
    assert L.verify_version(read(d))                             # the file as written verifies ...
    bad = copy.deepcopy(d)
    EDITS[edit](bad)
    assert bad != d and not L.verify_stored(bad)                 # ... an edited copy does not, as stored
    try:
        doc = read(bad)
    except L.SchemaError:                                        # refused outright (a class this schema does not have)
        return
    assert not L.verify_version(doc)                             # nor once read
    assert doc.version == bad["version"] and doc.history == bad["history"]  # no version recorded over it


def test_an_edit_after_reading_fails_until_committed():
    doc = read(current())
    doc.add_annotation("point", "nucleus_soma", 1, {"position_um": [4.0, 10.0, 10.0]})
    assert not L.verify_version(doc) and not L.verify_stored(written(doc))
    L.commit(doc, "annotator-c", "a point")
    assert L.verify_version(doc) and L.verify_stored(written(doc))


def test_a_newer_patch_version_read_here_keeps_verifying():
    """A document from a newer patch version, with a top-level key this library does not know (kept under ``extra``)."""
    d = json.loads((FIX / "project" / "labels-small.json").read_text())
    d["schema_version"], d["future"] = f"{MAJOR}.{MINOR}.{PATCH + 9}", {"x": 1}
    d["version"]["content_hash"] = L.stored_hash(d)               # as the newer library would have committed it
    doc = read(d)
    assert L.verify_version(doc) and doc.version["parent"] == d["version"]["content_hash"]
    assert doc.version["author"] == L.REREAD_AUTHOR and f"(written as {d['schema_version']})" in doc.version["message"]
    assert doc.extra["future"] == {"x": 1} and L.verify_stored(written(doc))


def test_a_document_in_this_librarys_form_gets_no_new_version():
    d = json.loads((FIX / "project" / "labels-small.json").read_text())
    doc = read(d)
    assert doc.version == d["version"] and doc.history == d["history"] and L.verify_version(doc)


def _fixture_docs() -> dict[str, dict]:
    """Every committed label document of this version whose version holds (the stored form): the merge and project
    fixtures, and the current form of legacy-1.3."""
    docs = {"current": current()}
    for f in ("project/labels-small.json", "project/merged-names.json", "merge/merged-names.json"):
        docs[f] = json.loads((FIX / f).read_text())
    for z in sorted((FIX / "project").glob("*.allineate.zip")):
        if z != LEGACY_ZIP:
            for name, d in P.read(z).label_json.items():
                docs[f"project/{z.name}:{name}"] = d
    return {k: d for k, d in docs.items() if L.verify_stored(d)}


def test_a_future_schema_bump_needs_no_new_fixtures(monkeypatch):
    """Every committed fixture verifies as it is after a simulated bump to the next minor version, and so does what that
    version writes of it."""
    docs = _fixture_docs()
    assert {"current", "project/labels-small.json", "project/merged-names.json", "project/ts-anon-v1.allineate.zip:trace",
            "project/ts-anon-merged-v1.allineate.zip:merged"} <= set(docs)
    before = {k: read(d) for k, d in docs.items()}
    assert [k for k, doc in before.items() if not L.verify_version(doc)] == []
    monkeypatch.setattr(L, "SCHEMA_VERSION", NEXT)
    monkeypatch.setattr(L, "PLAIN_VERSION", NEXT)
    for k, d in docs.items():
        doc = read(d)
        assert L.verify_version(doc), k
        assert doc.version["author"] == L.REREAD_AUTHOR and f"as label schema {NEXT} " in doc.version["message"], k
        assert doc.version["parent"] == d["version"]["content_hash"] and doc.history == [*d["history"], d["version"]], k
        out = written(doc)
        assert out["schema_version"] == NEXT and L.verify_stored(out), k
        dd = L.diff(before[k], doc)                              # the form changed, the labels did not
        assert all(s["status"] == "same" for s in dd["label_sets"].values()), k
        assert not any(dd["annotations"].values()) and not any(dd["provenance"].values()), k


# Half a character: a lone surrogate, which JSON holds as "\ud83d". The page's hash of this text is the same
# (packages/annotate/test/project.test.ts, "half a character").
HALF_TEXT = r'{"emoji": "\ud83d\ude00", "half": "half \ud83d of an emoji", "replacement": "\ufffd", "\udc00": "a key", ' \
            r'"version": {"number": 1}}'
HALF_HASH = "5b6e8a18f1091374a684bee351c88de7a5a7f6bdb6411e8a56fdd568c45bb51a"


def test_half_a_character_in_a_text_is_read_hashed_and_written_as_its_escape():
    """A text with half a character stops neither the reader, the hash nor the writer: canonical JSON keeps it as its
    escape, as the page's JSON.stringify writes it, so the version holds alike in both readers."""
    assert L.stored_hash(json.loads(HALF_TEXT)) == HALF_HASH
    d = json.loads((FIX / "project" / "labels-small.json").read_text())
    d["provenance"][0]["notes"] = "half \ud83d of an emoji"
    d["version"]["content_hash"] = L.stored_hash(d)              # as the page records a version over it
    doc = read(json.loads(json.dumps(d)))                        # as a file holds it
    assert L.verify_version(doc) and doc.version == d["version"]
    L.commit(doc, "annotator-c", "a note")
    text = L.canonical_json(doc.to_dict())
    assert '"notes": "half \\ud83d of an emoji"' in text and text.encode()   # valid UTF-8
    again = read(json.loads(text))
    assert L.verify_version(again) and again.version == doc.version
    assert again.to_dict()["provenance"][0]["notes"] == "half \ud83d of an emoji"
    assert not L.verify_stored(json.loads(text.replace("\\ud83d", "\ufffd")))  # the replacement character is another text
