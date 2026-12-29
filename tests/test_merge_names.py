"""allineate.merge and names (issue #129) and label set name length (issue #130).

* Display names and the input records' own annotators go into one removable field, ``params.identity`` (never into free
  text): a save without names deletes that key, makes annotators and version authors "anonymous", and then no seeded
  name is left. The source record's notes and other params are copied as they are.
* ``<task>__<author>`` must fit ``allineate.labels.SET_NAME_MAX`` (64, the label schema's and both project readers' limit):
  the merge refuses a longer one before it builds anything.

``tests/fixtures/merge/merged-names.json`` is the seeded merge below (``UPDATE_MERGE_FIXTURES=1`` rewrites it); the
project file tests of #22 use a copy of it for their names-off export check.
"""
import json
import os
from pathlib import Path

import pytest

from allineate import labels as L
from allineate import merge as M

DATE = "2026-12-19"
ASSET = "sub-X/ses-1/micr/sub-X_sample-1_stain-YO_SPIM.ome.zarr"
VOL = L.VolumeRef(shape=(2, 4, 6), voxel_size_um=(4.0, 2.0, 2.0), dandiset="000108", asset=ASSET, level=3)
FIXTURE = Path(__file__).parent / "fixtures" / "merge" / "merged-names.json"
SEEDS = ("Seeded Original Alpha", "Seeded Original Beta", "Seeded Display Alpha", "Seeded Display Beta",
         "Seeded Merger", "Seeded Reviewer", "Seeded Committer")
NOTE = "second session (free text kept as written)"
SIGNED = {"log": "log-a1", "head": [3, "h3"], "key": "pub-a1", "sig": "ecdsa-p256-sha256"}


def S(author, seq, cls, z, task="regions"):
    import numpy as np

    return M.Stroke(author, seq, task, cls, (z, 0, 0), np.ones((1, 4, 4), bool))


def seeded_merge():
    """Two authors (a1, b2) whose input records name a person and carry a note, display names on the inputs, a merger,
    a third-person reviewer and two commits: a name in every field that can hold one."""
    layers = M.replay_strokes([S("a1", 1, "cortex", 0), S("b2", 1, "cortex", 0),
                               S("a1", 2, "cortex", 1), S("b2", 2, "white_matter", 1)], VOL, date=DATE)
    for author, person in (("a1", "Seeded Original Alpha"), ("b2", "Seeded Original Beta")):
        rec = next(iter(layers[author].provenance.values()))  # as the page exports it: the annotator's name
        rec.annotator, rec.notes = person, NOTE
    res = M.merge_documents([M.AuthorInput("a1", layers["a1"], name="Seeded Display Alpha", params=dict(SIGNED)),
                             M.AuthorInput("b2", layers["b2"], name="Seeded Display Beta")],
                            merged_by="Seeded Merger", date=DATE, doc_id="merged-names")
    M.accept(res, "regions", reviewer="Seeded Reviewer", date=DATE, accept_hash="sha256-of-the-review-accept-op",
             decisions=[M.Decision("author", region=(slice(1, 2), slice(0, 4), slice(0, 4)), author="b2")])
    L.commit(res.doc, "Seeded Committer", "merged", date=DATE)
    L.commit(res.doc, "Seeded Committer", "reviewed", date=DATE)
    return res.doc


def names_removed(d: dict) -> dict:
    """The rule of a save without names (docs/project/SCHEMA.md "Names", packages/annotate project.ts anonymize)."""
    d = json.loads(json.dumps(d))
    for p in d["provenance"]:
        if "annotator" in p:
            p["annotator"] = "anonymous"
        if M.IDENTITY in p.get("params", {}):
            del p["params"][M.IDENTITY]
            if not p["params"]:
                del p["params"]
    for v in [d["version"], *d["history"]]:
        v["author"] = "anonymous"
    return d


def test_display_names_and_original_annotators_are_in_params_identity_only():
    doc = seeded_merge()
    human = {p.annotator: p for p in doc.provenance.values() if p.source == "human" and p.tool != M.REVIEW_TOOL}
    assert sorted(human) == ["a1", "b2"]  # the pseudonymous author ids
    assert human["a1"].params[M.IDENTITY] == {"display_name": "Seeded Display Alpha",
                                              "annotator": "Seeded Original Alpha"}
    assert human["b2"].params[M.IDENTITY] == {"display_name": "Seeded Display Beta",
                                              "annotator": "Seeded Original Beta"}
    assert human["a1"].notes == human["b2"].notes == NOTE  # the source record's notes, as they were
    assert {k: human["a1"].params[k] for k in SIGNED} == SIGNED  # signing records stay
    assert all("exported_annotator" not in p.params for p in doc.provenance.values())
    text = L.canonical_json(doc.to_dict())
    assert all(s in text for s in SEEDS)
    stripped = L.canonical_json(names_removed(doc.to_dict()))
    assert [s for s in SEEDS if s in stripped] == []
    assert "Seeded" not in stripped


def test_an_input_that_is_itself_a_merge_keeps_its_identity_fields():
    doc = seeded_merge()
    again = M.merge_documents([M.AuthorInput("a1", doc, sets={"regions": "regions__a1"})], merged_by="m", date=DATE,
                              tasks=["regions"])
    ids = [p.params.get(M.IDENTITY) for p in again.doc.provenance.values() if p.source == "human"]
    # every human record of the input is now a1's (8.2); the names recorded the first time are kept, not overwritten
    assert {"display_name": "Seeded Display Alpha", "annotator": "Seeded Original Alpha"} in ids
    assert {"display_name": "Seeded Display Beta", "annotator": "Seeded Original Beta"} in ids


def test_names_fixture_is_the_current_merge_output():
    text = L.canonical_json(seeded_merge().to_dict())
    if os.environ.get("UPDATE_MERGE_FIXTURES"):
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE.write_text(text)
    assert FIXTURE.read_text() == text
    doc = L.LabelDocument.from_dict(json.loads(text))
    assert L.verify_version(doc) and len(doc.history) == 1
    assert L.validate(json.loads(text)) == [] and L.validate_deep(doc) == []


# ------------------------------------------------------------------ set name length (#130)


def regions_layer(author, cls="cortex"):
    return M.replay_strokes([S(author, 1, cls, 0)], VOL, date=DATE)[author]


def roundtrip(doc):
    back = L.LabelDocument.from_dict(json.loads(L.canonical_json(doc.to_dict())))
    assert back.content_hash() == doc.content_hash() and sorted(back.label_sets) == sorted(doc.label_sets)
    assert L.validate(back.to_dict()) == [] and L.validate_deep(back) == []
    return back


def test_the_limit_is_shared_with_the_label_schema():
    assert L.SET_NAME_MAX == 64 and M.SEP == L.MERGE_SET_SEP
    d = L.LabelDocument(VOL, doc_id="x")
    d.add_label_set("r" * 64, "regions")
    with pytest.raises(L.SchemaError, match="1 to 64 characters"):
        d.add_label_set("r" * 65, "regions")
    j = d.to_dict()
    j["label_sets"]["r" * 65] = j["label_sets"].pop("r" * 64)
    assert any("invalid name" in e for e in L.validate(j))


def test_the_longest_author_id_fits_and_one_more_character_is_refused_before_anything_is_built():
    longest = "a" * (L.SET_NAME_MAX - len("regions") - len(M.SEP))  # 55
    res = M.merge_documents({longest: regions_layer(longest), "b": regions_layer("b")}, merged_by="m", date=DATE)
    name = M.author_set_name("regions", longest)
    assert len(name) == L.SET_NAME_MAX and name in res.doc.label_sets
    roundtrip(res.doc)
    over = longest + "a"
    with pytest.raises(M.MergeError, match="56 characters makes the label set name regions__<author> 65 characters"):
        M.merge_documents({over: regions_layer(over), "b": regions_layer("b")}, merged_by="m", date=DATE)
    with pytest.raises(M.MergeError, match="author ids of task regions have at most 55 characters"):
        M.author_set_name("regions", over)


def test_the_limit_counts_the_whole_name_of_each_task():
    tid = "t" * (L.SET_NAME_MAX - len("tissue") - len(M.SEP))  # 56: fits tissue (6 letters), not regions (7)
    d = L.LabelDocument(VOL, doc_id="t")
    pid = d.add_provenance("human", annotator=tid, date=DATE)
    d.add_label_set("tissue", "tissue", (1, 4, 4))
    d.paint("tissue", (slice(0, 1), slice(0, 4), slice(0, 4)), "tissue", pid)
    res = M.merge_documents({tid: d, "b": regions_layer("b")}, merged_by="m", date=DATE)
    assert len(res.author_sets["tissue"][tid]) == L.SET_NAME_MAX
    with pytest.raises(M.MergeError, match="regions have at most 55"):
        M.merge_documents({tid: regions_layer(tid), "b": regions_layer("b")}, merged_by="m", date=DATE)


def test_distinct_ids_sharing_a_long_prefix_stay_distinct_through_a_round_trip():
    a, b = "p" * 54 + "x", "p" * 54 + "y"  # both at the limit, the same first 54 characters
    res = M.merge_documents({a: regions_layer(a, "cortex"), b: regions_layer(b, "white_matter")}, merged_by="m",
                            date=DATE)
    back = roundtrip(res.doc)
    names = sorted(n for n in back.label_sets if n not in ("regions__candidate", "tissue__candidate"))
    assert names == [f"regions__{a}", f"regions__{b}"] and all(len(n) == L.SET_NAME_MAX for n in names)
    assert back.label_sets[f"regions__{a}"].labels.get().max() == L.class_id("cortex")
    assert back.label_sets[f"regions__{b}"].labels.get().max() == L.class_id("white_matter")


def test_a_merge_at_the_limit_saves_in_a_project_file():
    """With the project file of #22 (allineate.project): skipped until it is on this branch's base."""
    P = pytest.importorskip("allineate.project")
    a, b = "p" * 54 + "x", "p" * 54 + "y"
    res = M.merge_documents({a: regions_layer(a), b: regions_layer(b)}, merged_by="m", date=DATE)
    back = P.read(P.write(labels={"trace": res.doc}))
    doc = back.labels["trace"]
    doc = doc if isinstance(doc, L.LabelDocument) else L.LabelDocument.from_dict(doc)
    assert doc.content_hash() == res.doc.content_hash()
