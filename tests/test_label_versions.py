"""Label versions across schema versions (issue #261).

A version's ``content_hash`` covers the document as it was written, with its own ``schema_version``. When hwseg.labels
reads a document whose stored version held and holds it in another form (an older schema it migrates, a newer patch
version, a schema bump), it records that change as a version: number + 1, parent the stored hash. So a document saved by
an older library verifies with this one, what this one writes of it verifies in both readers, and a later bump needs no
fixture regenerated.

``tests/fixtures/labels/legacy-1.{0,1,2}.json`` were written by the hwseg.labels of older commits
(scripts/make_legacy_label_fixtures.py); ``legacy-1.3.json`` is legacy-1.0 read and written back by 1.3.0. Never
regenerate them for a schema bump. ``tests/fixtures/project/ts-anon-legacy-v1.allineate.zip`` is the page's save without
names of the four (packages/annotate/test/project.test.ts writes it).
"""
import copy
import json
import pathlib

import numpy as np
import pytest

from hwseg import labels as L
from hwseg import project as P

FIX = pathlib.Path(__file__).resolve().parent / "fixtures"
OLD = ["1.0", "1.1", "1.2"]                                    # written by older commits
ALL = [*OLD, "1.3"]
MAJOR, MINOR, PATCH = map(int, L.SCHEMA_VERSION.split("."))
NEXT = f"{MAJOR}.{MINOR + 1}.0"                                   # a simulated schema bump


def stored(v: str) -> dict:
    return json.loads((FIX / "labels" / f"legacy-{v}.json").read_text())


# the fixtures of an older schema version than this library's: legacy-1.3 too, once the schema is past 1.3.0
OLDER = [v for v in ALL if stored(v)["schema_version"] != L.SCHEMA_VERSION]


def read(d: dict) -> L.LabelDocument:
    return L.LabelDocument.from_dict(copy.deepcopy(d))


def written(doc: L.LabelDocument) -> dict:
    return json.loads(L.canonical_json(doc.to_dict()))


@pytest.mark.parametrize("v", OLD)
def test_each_fixture_is_an_older_document_as_its_library_wrote_it(v):
    d = stored(v)
    assert d["schema_version"] == f"{v}.0" and d["schema_version"] != L.SCHEMA_VERSION
    assert L.stored_hash(d) == d["version"]["content_hash"] and L.verify_stored(d)  # its version holds as written
    assert [h["number"] for h in d["history"]] == [1] and d["version"]["number"] == 2
    assert [h["author"] for h in [*d["history"], d["version"]]] == ["annotator-a", "annotator-b"]


@pytest.mark.parametrize("v", OLDER)
def test_a_document_saved_by_an_older_library_verifies_with_this_one(v):
    d = stored(v)
    doc = read(d)
    assert L.verify_version(doc)
    old = d["version"]
    assert doc.content_hash() != old["content_hash"]            # read in this library's form: migrated, so it differs
    assert doc.history == [*d["history"], old]
    assert doc.version == {"number": old["number"] + 1, "content_hash": doc.content_hash(), "parent": old["content_hash"],
                           "author": L.REREAD_AUTHOR, "date": old["date"],
                           "message": f"read as label schema {L.SCHEMA_VERSION} (written as {d['schema_version']}); the "
                                      "version held as written"}
    assert read(d).to_dict() == doc.to_dict()                    # reading the same file twice gives the same document
    assert doc.equals(read(written(doc)))                        # equals, diff and the merge compare this form


@pytest.mark.parametrize("v", OLDER)
def test_written_back_it_verifies_as_stored_and_reads_without_a_new_version(v):
    doc = read(stored(v))
    out = written(doc)
    assert out["schema_version"] == L.SCHEMA_VERSION
    assert L.verify_stored(out)                                  # what packages/annotate checks (labelVersionHolds)
    again = read(out)
    assert again.version == doc.version and again.history == doc.history and L.verify_version(again)
    L.commit(again, "annotator-c", "after the bump", date="2026-12-23")
    assert L.verify_version(again) and again.version["number"] == doc.version["number"] + 1
    assert again.version["parent"] == doc.version["content_hash"]
    assert L.verify_stored(written(again))


def test_the_1_3_fixture_is_legacy_1_0_read_by_1_3_0():
    """legacy-1.3.json keeps the version 1.3.0 recorded when it read legacy-1.0: the chain runs through both forms."""
    src, d = stored("1.0"), stored("1.3")
    assert d["schema_version"] == "1.3.0" and L.verify_stored(d)
    assert d["history"] == [*src["history"], src["version"]]
    assert d["version"]["parent"] == src["version"]["content_hash"] and d["version"]["author"] == L.REREAD_AUTHOR
    assert read(d).equals(read(src))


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
@pytest.mark.parametrize("v", ALL)
def test_a_tampered_copy_fails(v, edit):
    d = stored(v)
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
    doc = read(stored("1.2"))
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
    assert doc.extra["future"] == {"x": 1} and L.verify_stored(written(doc))


def test_a_document_in_this_librarys_form_gets_no_new_version():
    d = json.loads((FIX / "project" / "labels-small.json").read_text())
    doc = read(d)
    assert doc.version == d["version"] and doc.history == d["history"] and L.verify_version(doc)


def _fixture_docs() -> dict[str, dict]:
    """Every committed label document whose version holds (the stored form): the label, merge and project fixtures."""
    docs = {f"labels/legacy-{v}.json": stored(v) for v in ALL}
    for f in ("project/labels-small.json", "project/merged-names.json", "merge/merged-names.json"):
        docs[f] = json.loads((FIX / f).read_text())
    for z in sorted((FIX / "project").glob("*.allineate.zip")):
        for name, d in P.read(z).label_json.items():
            docs[f"project/{z.name}:{name}"] = d
    return {k: d for k, d in docs.items() if L.verify_stored(d)}


def test_a_future_schema_bump_needs_no_new_fixtures(monkeypatch):
    """Every committed fixture verifies as it is after a simulated bump to the next minor version, and so does what that
    version writes of it."""
    docs = _fixture_docs()
    assert {f"labels/legacy-{v}.json" for v in ALL} | {"project/labels-small.json", "project/merged-names.json",
                                                         "project/ts-anon-v1.allineate.zip:trace",
                                                         "project/ts-anon-merged-v1.allineate.zip:merged",
                                                         "project/ts-anon-legacy-v1.allineate.zip:legacy_1_0"} <= set(docs)
    before = {k: read(d) for k, d in docs.items()}
    assert [k for k, doc in before.items() if not L.verify_version(doc)] == []
    monkeypatch.setattr(L, "SCHEMA_VERSION", NEXT)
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
    two = read(stored("1.3"))                                    # 1.0 -> 1.3.0 -> NEXT: one version per rewrite
    assert [v["author"] for v in [*two.history, two.version]][-2:] == [L.REREAD_AUTHOR, L.REREAD_AUTHOR]
    assert L.verify_version(two)


def test_names_left_out_by_the_page_keep_older_documents_verifiable():
    """The page's save without names of the four fixtures (ts-anon-legacy-v1.allineate.zip, written by project.test.ts):
    it checks each document as written, records the names change as a version on top, and keeps the version 1.3.0 recorded
    (author hwseg.labels: not a person). This library then verifies each one, as written and once read."""
    p = P.read(FIX / "project" / "ts-anon-legacy-v1.allineate.zip")
    assert sorted(p.labels) == ["legacy_1_0", "legacy_1_1", "legacy_1_2", "legacy_1_3"]
    for v in ALL:
        src, d, doc = stored(v), p.label_json[f"legacy_{v.replace('.', '_')}"], p.labels[f"legacy_{v.replace('.', '_')}"]
        assert L.verify_stored(d) and L.verify_version(doc), v
        assert d["schema_version"] == src["schema_version"]      # the page writes a document in the form it was read
        assert d["version"]["author"] == "anonymous" and d["version"]["parent"] == src["version"]["content_hash"]
        authors = [h["author"] for h in d["history"]]
        assert authors == ["anonymous"] * 2 + ([L.REREAD_AUTHOR] if v == "1.3" else []), v
        assert {pr.annotator for pr in doc.provenance.values()} <= {"anonymous", None}
        if v != "1.3":                                           # read here, a version records the migration
            assert doc.version["author"] == L.REREAD_AUTHOR and doc.version["parent"] == d["version"]["content_hash"]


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
