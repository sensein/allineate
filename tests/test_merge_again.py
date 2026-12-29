"""A merged file merged again (issue #562): a merge takes only the shapes of the label sets it takes, so a merged file, given
as one input per person, gives each shape once, in the set of the person who drew or changed it, with its comments and
history. What it does not take is named in the report and in the file. allineate.merge `inputs_of` gives these inputs."""
import collections
import copy
import warnings
from itertools import pairwise

import pytest

from allineate import labels as L
from allineate import merge as M

VOL = L.VolumeRef(shape=(3, 8, 8), voxel_size_um=(4.0, 2.0, 2.0), dandiset="000108",
                  asset="sub-X/ses-1/micr/sub-X_sample-1_stain-YO_SPIM.ome.zarr", level=3)
T0, T1, T2 = (f"2026-12-27T{h:02d}:00:00.000Z" for h in (9, 10, 11))
SQUARE = [[0.5, 0.5], [0.5, 5.5], [5.5, 5.5], [5.5, 0.5]]
PLANE = {"axis": "z", "position_um": 4.0}
FILL = {"tool": "trace", "kind": "polygon", "mode": "add", "fill": True, "level": 3}


def rec(n, who, kind, at, shape, **more):
    return {"id": f"rec-{who}-{n}", "shape": shape, "by": who, "at": at, "kind": kind, **more}


def person_file(who, shift=0.0):
    """The file of `who`: s1, which ana drew and each other person got from her and changed (one copy each), a shape of
    their own with a comment, a cell point and where they looked for cells, which are in no label set."""
    d = L.LabelDocument(VOL, doc_id=f"of-{who}")
    p = d.add_provenance("human", annotator=who, date=T1, tool="allineate.trace")
    d.add_label_set("regions", "regions", (3, 8, 8))
    d.paint("regions", (slice(1, 2), slice(0, 4), slice(0, 4)), "cortex", p)
    s1 = [rec(1, "ana", "comment.add", T1, "s1", text="Is this the edge?")]
    if who != "ana":
        s1.append(rec(2, who, "shape.outline", T2, "s1", **{"from": {"source": "human", "annotator": "ana"}}))
    d.add_annotation("polygon", "cortex", p, {"plane": PLANE, "vertices_um": [[y + shift, x] for y, x in SQUARE]},
                     ann_id="s1", label_set="regions", author="ana", created=T0, properties={**FILL, "records": s1})
    own = f"{who[0]}1"
    d.add_annotation("polygon", "cortex", p, {"plane": PLANE, "vertices_um": SQUARE}, ann_id=own, label_set="regions",
                     author=who, created=T1, properties={**FILL, "records": [rec(3, who, "comment.add", T1, own, text="Mine.")]})
    d.add_annotation("point", "nucleus_soma", p, {"position_um": [4.0, 3.0, 3.0 + shift]}, ann_id="p1", author=who, created=T1)
    d.add_annotation("box", "background", p, {"min_um": [0, 0, 0], "max_um": [12, 16, 16]}, ann_id="seen",
                     properties={"complete": True, "task": "cells"})                  # where they looked for cells
    return d


FILES = {who: person_file(who, shift) for who, shift in (("ana", 0.0), ("ben", 0.5), ("cy", 1.0), ("dan", 1.5))}


def merge(inputs, n=1):
    return M.merge_documents(inputs, merged_by="eve", date="2026-12-27", doc_id=f"merge-{n}")


def split(doc):
    """A merged file as one input per person, with the sets of that person (what allineate.merge.inputs_of gives)."""
    people = collections.defaultdict(dict)
    for name, ls in doc.label_sets.items():
        who = M.parse_set_name(name)[1]
        if who not in (None, M.CANDIDATE):
            people[who][ls.task] = name
    tasks = {ls.task for ls in doc.label_sets.values()}
    return [M.AuthorInput(who, doc, sets={t: sets.get(t) for t in tasks}) for who, sets in sorted(people.items())]


def whose(doc):
    """(person, the id it had where it was drawn) of each shape: its set's person, or the person in its id."""
    out = collections.Counter()
    for aid, a in doc.annotations.items():
        who = M.parse_set_name(a.label_set)[1] if a.label_set else aid.split("/")[0]
        out[(who, a.properties.get("shape", aid))] += 1
    return out


def own(people):
    return collections.Counter({(w, s): 1 for w in people for s in ("s1", f"{w[0]}1", "p1", "seen")})


def shapes(doc, people=None):
    """Each person's shapes, as the file has them, without their provenance numbers (copied records get new ones)."""
    return {aid: {k: v for k, v in a.to_dict().items() if k != "prov"} for aid, a in doc.annotations.items()
            if not aid.startswith(M.CANDIDATE) and (people is None or aid.split("/")[0] in people)}


@pytest.mark.parametrize("people", [("ana", "ben"), ("ben", "ana"), ("ana", "ben", "cy"), ("cy", "ana", "ben")])
def test_a_merged_file_merged_again_has_each_shape_once_per_person(people):
    m = merge([M.AuthorInput(w, FILES[w]) for w in people]).doc
    want = own(people) + collections.Counter({("candidate", "candidate/cells/point-0001"): 1})
    assert whose(m) == want
    # merged again without a change: the same shapes, with the same ids, sets, outlines, comments and history
    res = merge(split(m)[::-1], 2)
    assert whose(res.doc) == want and shapes(res.doc) == shapes(m)
    assert res.report["not_taken"] == 1                                    # the merged file's candidate: a merge makes its own
    # edited on the page: a person changed ben's shape, and drew one of her own, which goes into her set (#453)
    p = m.add_provenance("human", annotator="eve", date=T2, tool="allineate.trace")
    b1 = m.annotations["ben/b1"]
    b1.geometry = {"plane": PLANE, "vertices_um": [[0.5, 0.5], [0.5, 3.5], [3.5, 3.5], [3.5, 0.5]]}
    b1.properties["records"] = [*b1.properties["records"], rec(4, "eve", "shape.outline", T2, "b1",
                                                               **{"from": {"source": "human", "annotator": "ben"}})]
    m.add_label_set("regions__eve", "regions", (3, 8, 8))
    m.paint("regions__eve", (slice(2, 3), slice(4, 8), slice(4, 8)), "cortex", p)
    m.add_annotation("polygon", "cortex", p, {"plane": PLANE, "vertices_um": SQUARE}, ann_id="s9", label_set="regions__eve",
                     author="eve", created=T2, properties={**FILL, "records": [rec(5, "eve", "comment.add", T2, "s9", text="New.")]})
    assert L.validate(m.to_dict()) == [] and L.validate_deep(m) == []
    edited = copy.deepcopy(m)
    for n in (2, 3, 4):                                                    # merged again and again: nothing grows
        m = merge(split(m), n).doc
        assert whose(m) == want + collections.Counter({("eve", "s9"): 1})
        assert m.annotations["ben/b1"].geometry == b1.geometry and m.annotations["ben/b1"].properties["records"] == b1.properties["records"]
        assert m.annotations["eve/s9"].properties["records"][0]["text"] == "New." and m.annotations["eve/s9"].label_set == "regions__eve"
    now, was = shapes(m), shapes(edited)
    assert now.pop("eve/s9") == {**was.pop("s9"), "id": "eve/s9", "properties": {**edited.annotations["s9"].properties, "shape": "s9"}}
    assert now == was
    # with somebody new, in any order: theirs come in once, and nobody else's twice
    for order in (1, -1):
        more = merge([*split(edited), M.AuthorInput("dan", FILES["dan"])][::order], 5).doc
        assert whose(more) == own((*people, "dan")) + collections.Counter({("eve", "s9"): 1, ("candidate", "candidate/cells/point-0001"): 1})
        assert {a.properties["records"][0]["text"] for k, a in more.annotations.items() if a.properties.get("shape") == "s1"} == {"Is this the edge?"}
    # with ana's own file again: hers come from her file, once, and the merged file brings the others'
    for order in (1, -1):
        res = merge([*[i for i in split(edited) if i.author != "ana"], M.AuthorInput("ana", FILES["ana"])][::order], 6)
        assert whose(res.doc) == own(people) + collections.Counter({("eve", "s9"): 1, ("candidate", "candidate/cells/point-0001"): 1})
        assert shapes(res.doc, ["ana"]) == shapes(merge([M.AuthorInput("ana", FILES["ana"])]).doc)
        first = min(w for w in (*people, "eve") if w != "ana")
        named = {a["author"]: a.get("not_taken") for a in res.report["authors"]}
        assert named.pop(first) == {"sets": {"regions__ana": 2, "cells__ana": 2, "cells__candidate": 1}}   # named, once
        assert set(named.values()) == {None} and res.report["not_taken"] == 5


def test_what_a_merge_does_not_take_is_named_in_the_report_and_the_file():
    d = copy.deepcopy(FILES["ana"])                                      # a set that is not taken, and its shape
    p = d.add_provenance("human", annotator="ana", date=T2, tool="allineate.trace")
    d.add_label_set("regions_old", "regions", (3, 8, 8))
    d.paint("regions_old", (slice(0, 1), slice(0, 2), slice(0, 2)), "cortex", p)
    d.add_annotation("polygon", "cortex", p, {"plane": PLANE, "vertices_um": SQUARE}, ann_id="old", label_set="regions_old",
                     author="ana", created=T0, properties=FILL)
    res = merge([M.AuthorInput("ana", d, sets={"regions": "regions"}), M.AuthorInput("ben", FILES["ben"])])
    assert "ana/old" not in res.doc.annotations and {"ana/s1", "ana/a1", "ana/p1"} <= set(res.doc.annotations)
    old = {"sets": {"regions_old": 1}, "voxels": {"regions_old": 4}}       # its shape, and its voxels
    assert [a.get("not_taken") for a in res.report["authors"]] == [old, None]
    assert res.report["not_taken"] == 1
    inputs = res.doc.provenance[res.candidate_prov["regions"]].params["inputs"]
    assert [i.get("not_taken") for i in inputs] == [old, None]            # in the file, for the page
    res = M.merge_documents([M.AuthorInput("ana", d, sets={"regions": "regions"}), M.AuthorInput("ben", FILES["ben"])],
                            merged_by="eve", date="2026-12-27", tasks=["regions"])
    assert [a.get("not_taken") for a in res.report["authors"]] == [{**old, "tasks": {"cells": 2}}, {"tasks": {"cells": 2}}]


def test_a_shape_in_no_set_goes_with_its_person_and_one_of_nobody_comes_once():
    m = merge([M.AuthorInput(w, FILES[w]) for w in ("ana", "ben")])
    clusters = [sorted(x.author for x in c.members) for c in m.clusters["cells"]]
    doc = copy.deepcopy(m.doc)
    p = doc.add_provenance("program", tool="another program", date=T2)
    doc.add_annotation("box", "background", p, {"min_um": [0, 0, 0], "max_um": [12, 16, 16]}, ann_id="roi")   # nobody's
    again = merge(split(doc), 2)
    assert sorted(again.doc.annotations) == ["ana/a1", "ana/p1", "ana/roi", "ana/s1", "ana/seen", "ben/b1", "ben/p1", "ben/s1",
                                             "ben/seen", "candidate/cells/point-0001"]
    assert [sorted(x.author for x in c.members) for c in again.clusters["cells"]] == clusters == [["ana", "ben"]]
    assert [x.id for c in again.clusters["cells"] for x in c.members] == ["ana/p1", "ben/p1"]
    # a person's sets under another name: their shapes come with them, those in no set too
    renamed = merge([M.AuthorInput("al", doc, sets={"regions": "regions__ana", "cells": "cells__ana"})], 3)
    assert sorted(renamed.doc.annotations) == ["al/ana/a1", "al/ana/p1", "al/ana/s1", "al/ana/seen", "al/roi"]
    assert renamed.report["authors"][0]["not_taken"] == {
        "sets": {"cells__ben": 2, "cells__candidate": 1, "regions__ben": 2},
        "voxels": {"regions__ben": 16},                                    # the candidates are made again
        "records": {"regions__ben": 1},                                                        # his comment on b1
        "edits": {"regions__ben": [{"shape": "ben/s1", "by": "ben", "what": "outline", "record": "rec-ben-2"}]}}   # of s1


def test_a_merged_file_is_given_as_one_input_per_person():
    m = merge([M.AuthorInput(w, FILES[w]) for w in ("ana", "ben")]).doc
    got = M.inputs_of(m)
    assert [(i.author, i.doc is m, i.sets) for i in got] == [(i.author, True, i.sets) for i in split(m)]
    assert [i.sets for i in got] == [{"cells": "cells__ana", "regions": "regions__ana", "tissue": None},
                                     {"cells": "cells__ben", "regions": "regions__ben", "tissue": None}]
    with pytest.raises(M.MergeError, match=r"several label sets.*allineate\.merge\.inputs_of"):
        merge([M.AuthorInput("m", m)])
    with pytest.raises(M.MergeError, match="several label sets") as e:     # a file that is no merge: the hint is not given
        d = copy.deepcopy(FILES["ana"])
        d.add_label_set("regions_old", "regions", (3, 8, 8))
        merge([M.AuthorInput("ana", d)])
    assert "inputs_of" not in str(e.value)
    with pytest.raises(M.MergeError, match="not a merged file"):
        M.inputs_of(FILES["ana"])


def test_the_records_of_a_merged_file_are_copied_once():
    """Each input of a merged file copies the provenance records that its sets and shapes point to; those that nothing points
    to (the records of the computed sets, say) come once, with the first input of the file, and keep the person they had."""
    m = merge([M.AuthorInput(w, FILES[w]) for w in ("ana", "ben", "cy")]).doc
    human = lambda d: sorted((p.annotator, p.date, p.tool) for p in d.provenance.values() if p.source == "human")
    docs = [m]
    for n in (2, 3, 4):
        docs.append(merge(split(docs[-1]), n).doc)
    assert all(human(d) == human(m) for d in docs)                              # each person's records once, as they were
    grown = [len(b.provenance) - len(a.provenance) for a, b in pairwise(docs)]
    made = len([p for p in m.provenance.values() if p.source == "consensus"])
    assert grown == [made] * 3                                                 # only the records each merge makes itself
    # ana's own file in place of her labels: her records of the merged file come once, still hers
    res = merge([*[i for i in split(m) if i.author != "ana"], M.AuthorInput("ana", FILES["ana"])], 5).doc
    ana = [p for p in res.provenance.values() if p.source == "human" and p.annotator == "ana"]
    assert len(ana) == 2 and all((p.params.get(M.IDENTITY) or {}).get("annotator") in (None, "ana") for p in ana)
    assert L.validate(res.to_dict()) == [] and L.validate_deep(res) == []


def test_what_others_wrote_on_a_shape_of_a_merged_file_stays_when_its_persons_own_file_comes_in():
    """Ben comments on Ana's shapes in the merged file and moves one of them; then the merge takes Ana's own file in place of
    her labels there. His comment is on every copy of the shape. His edit is of an outline that is only in the merged file:
    the history of Ana's copy does not say that he changed hers, and the report names it (#562)."""
    m = merge([M.AuthorInput(w, FILES[w]) for w in ("ana", "ben")]).doc
    frm = {"from": {"source": "human", "annotator": "ana"}}
    said = {k: rec(10 + i, "Ben", "comment.add", T2, f"ana/{k}", text=f"Look at {k}.") for i, k in enumerate(("a1", "s1"))}
    moved = rec(12, "Ben", "shape.outline", T2, "ana/a1", **frm)
    m.annotations["ana/a1"].properties["records"] += [said["a1"], moved]
    m.annotations["ana/a1"].geometry = {"plane": PLANE, "vertices_um": [[0.5, 0.5], [0.5, 2.5], [2.5, 2.5], [2.5, 0.5]]}
    m.annotations["ana/s1"].properties["records"] += [said["s1"]]
    for order in (1, -1):
        res = merge([*[i for i in split(m) if i.author != "ana"], M.AuthorInput("ana", FILES["ana"])][::order], 2)
        a1, s1, b_s1 = (res.doc.annotations[k].properties["records"] for k in ("ana/a1", "ana/s1", "ben/s1"))
        assert said["a1"] in a1 and [r["text"] for r in a1 if r["kind"] == "comment.add"] == ["Mine.", "Look at a1."]
        assert said["s1"] in s1 and said["s1"] in b_s1                         # a comment: on every copy, as copies share them
        assert res.doc.annotations["ana/a1"].geometry["vertices_um"] == SQUARE  # her file's outline: his is in the merged file,
        assert not [r for r in a1 + s1 if r["by"] == "Ben" and r["kind"].startswith("shape.")]     # and so is his edit
        assert [r["by"] for r in b_s1 if r["kind"] == "shape.outline"] == ["ben"]                 # ben's own copy: his own
        named = {r["author"]: r.get("not_taken") for r in res.report["authors"]}   # with the first input of the merged file
        assert named["ana"] is None and "records" not in named["ben"]
        assert named["ben"]["edits"] == {"regions__ana": [{"shape": "ana/a1", "by": "Ben", "what": "outline", "record": "rec-Ben-12"}]}


# the cases of the review of #573


def test_a_deletion_of_one_persons_copy_in_a_merged_file_goes_to_that_persons_copy_alone():
    """Dana opens the merged file, keeps Ana's copy of s1, and moves and deletes Ben's. Merged again with Ana's own file, Ana's
    copy says nothing of Dana. With Ben's own file, his copy says that she deleted it in another file, but not that she moved
    it: she moved the copy she deleted, so that stays in the file's list."""
    m = merge([M.AuthorInput(w, FILES[w]) for w in ("ana", "ben")]).doc
    gone = m.annotations.pop("ben/s1")
    frm = {"from": {"source": "human", "annotator": "ana"}}
    dana = [rec(30, "Dana", "shape.outline", T2, "ben/s1", **frm),
            rec(31, "Dana", "shape.delete", T2, "ben/s1", of="ben/s1", author=gone.author, created=gone.created, **frm)]
    m.records = dana
    inputs = {i.author: i for i in M.inputs_of(m)}
    dana_on = lambda doc, i: [r for r in doc.annotations[i].properties.get("records", []) if r["by"] == "Dana"]
    for order in (1, -1):
        res = merge([inputs["ben"], M.AuthorInput("ana", FILES["ana"])][::order], 2).doc
        assert dana_on(res, "ana/s1") == [] and res.records == dana             # her records stay in the file
        res = merge([inputs["ana"], M.AuthorInput("ben", FILES["ben"])][::order], 3).doc
        assert dana_on(res, "ben/s1") == dana[1:] and res.records == dana[:1]
        assert dana_on(res, "ana/s1") == []                                       # the copy she kept


def test_a_shape_in_no_set_of_a_merged_file_goes_with_its_person():
    """Ben adds a cell point in the merged file, in no set: it is his, and his vote, not that of the first person. Eve, who
    has no labels there, adds one too: hers. Cy has no label set at all, only an outline and where he looked: they stay his."""
    m = merge([M.AuthorInput(w, FILES[w]) for w in ("ana", "ben")]).doc
    for who, i, at in (("ben", "p9", [4.0, 13.0, 13.0]), ("eve", "p10", [4.0, 13.0, 3.0])):
        p = m.add_provenance("human", annotator=who, date=T2, tool="allineate.trace")
        m.add_annotation("point", "nucleus_soma", p, {"position_um": at}, ann_id=i, author=who, created=T2)
    assert [i.author for i in M.inputs_of(m)] == ["ana", "ben", "eve"]
    res = merge(M.inputs_of(m), 2)
    assert {"ben/p9", "eve/p10"} <= set(res.doc.annotations) and not {"ana/p9", "ana/p10"} & set(res.doc.annotations)
    votes = {x.id: x.author for c in res.clusters["cells"] for x in c.members}
    assert votes["ben/p9"] == "ben" and votes["eve/p10"] == "eve" and votes["ana/p1"] == "ana"
    assert res.doc.provenance[res.doc.annotations["ben/p9"].prov].annotator == "ben"
    cy = L.LabelDocument(VOL, doc_id="of-cy-lines")
    q = cy.add_provenance("human", annotator="cy", date=T1, tool="allineate.trace")
    cy.add_annotation("polygon", "cortex", q, {"plane": PLANE, "vertices_um": SQUARE}, ann_id="line", author="cy", created=T1,
                      properties=FILL)
    cy.add_annotation("box", "background", q, {"min_um": [0, 0, 0], "max_um": [12, 16, 16]}, ann_id="seen", author="cy",
                      created=T1)
    m = merge({"ana": FILES["ana"], "cy": cy}, 3).doc
    assert {"cy/line", "cy/seen"} <= set(m.annotations) and "cy" in [i.author for i in M.inputs_of(m)]
    again = merge(M.inputs_of(m), 4).doc
    assert shapes(again) == shapes(m)                                             # cy/line, not ana/cy/line


def test_a_shape_by_a_name_that_is_no_id_goes_with_the_person_of_that_name_or_is_named():
    """"Ben Smith" adds a cell point in no set of a merged file. When the file's records say that Ben Smith is the person b2
    (a merge keeps the names its records had, #129), the point is b2's, and b2's vote. When no person of the file has that
    name, the point is nobody's input: it is not taken, and the report names it."""
    smith = copy.deepcopy(FILES["ben"])
    for r in smith.provenance.values():
        r.annotator = "Ben Smith"
    for doc, who in ((merge({"ana": FILES["ana"], "b2": smith}).doc, "b2"), (merge({w: FILES[w] for w in ("ana", "ben")}).doc, None)):
        p = doc.add_provenance("human", annotator="Ben Smith", date=T2, tool="allineate.trace")
        doc.add_annotation("point", "nucleus_soma", p, {"position_um": [4.0, 13.0, 13.0]}, ann_id="p9", author="Ben Smith", created=T2)
        res = merge(M.inputs_of(doc), 2)
        votes = {x.id: x.author for c in res.clusters["cells"] for x in c.members}
        got = [i for i in res.doc.annotations if i.endswith("p9")]
        if who:
            assert [i.author for i in M.inputs_of(doc)] == ["ana", "b2"] and got == ["b2/p9"] and votes["b2/p9"] == "b2"
        else:
            assert [i.author for i in M.inputs_of(doc)] == ["ana", "ben"] and got == [] and not [i for i in votes if "p9" in i]
            (named,) = [a["not_taken"] for a in res.report["authors"] if "not_taken" in a]
            assert named["people"] == {"Ben Smith": 1}


def test_the_voxels_of_a_set_that_a_merge_does_not_take_are_named():
    """A reviewer accepted a set in the merged file (voxels, no shapes): merged again, it is not taken, and the report says
    so. Its record keeps the reviewer's name. Only Ana's labels of a merged file: Ben's painted set is named too."""
    m = merge([M.AuthorInput(w, FILES[w]) for w in ("ana", "ben")]).doc
    y = copy.deepcopy(m)
    r = y.add_provenance("human", annotator="rev", date=T2, tool="allineate.trace")
    y.add_label_set("regions", "regions", (3, 8, 8))
    y.paint("regions", (slice(0, 3), slice(0, 8), slice(0, 8)), "cortex", r)
    res = merge(M.inputs_of(y), 2)
    (named,) = [a["not_taken"] for a in res.report["authors"] if "not_taken" in a]
    assert "regions" not in res.doc.label_sets and named["voxels"]["regions"] == 192
    revs = [p for p in res.doc.provenance.values() if p.date == T2 and p.source == "human"]
    assert [(p.annotator, p.params.get(M.IDENTITY)) for p in revs] == [("rev", None)]   # not the first person's
    res = merge(M.inputs_of(m)[:1], 3)
    assert res.report["authors"][0]["not_taken"]["voxels"] == {"regions__ben": 16}   # not the candidates: made again
    c = copy.deepcopy(m)                                                   # ... but for what a person painted on one
    c.paint("regions__candidate", (slice(2, 3), slice(0, 2), slice(0, 2)), "cortex",
            c.add_provenance("human", annotator="ana", date=T2, tool="allineate.trace"))
    res = merge(M.inputs_of(c), 5)
    assert res.report["authors"][0]["not_taken"]["voxels"] == {"regions__candidate": 4}
    res = M.merge_documents(M.inputs_of(m), merged_by="eve", date="2026-12-27", tasks=["regions"])
    assert res.report["authors"][0]["not_taken"]["voxels"] == {"tissue__candidate": 16}   # not made again
    # Ana's own file in place of her labels, which were painted on in the merged file: only what is not in her file
    z = copy.deepcopy(m)
    z.paint("regions__ana", (slice(2, 3), slice(0, 2), slice(0, 2)), "cortex",
            z.add_provenance("human", annotator="ana", date=T2, tool="allineate.trace"))
    inputs = {i.author: i for i in M.inputs_of(z)}
    res = merge([inputs["ben"], M.AuthorInput("ana", FILES["ana"])], 4)
    (named,) = [a["not_taken"] for a in res.report["authors"] if "not_taken" in a]
    assert named["voxels"] == {"regions__ana": 4}


def test_edits_on_a_shape_that_its_persons_own_file_replaces_are_named_in_the_report():
    """Ben gives Ana's s1 another label and a name in the merged file, and leaves its outline. Ana's own file comes in place of
    her labels: her file decides about her shape, and the report says which shape, who and what, so that a person can act."""
    m = merge([M.AuthorInput(w, FILES[w]) for w in ("ana", "ben")]).doc
    s = m.annotations["ana/s1"]
    s.cls = L.CLASS_BY_NAME["white_matter"].id
    s.properties = {**s.properties, "name": "Checked by Ben"}
    s.properties["records"] = [*s.properties["records"], rec(20, "Ben", "shape.class", T2, "ana/s1"),
                               rec(21, "Ben", "shape.name", T2, "ana/s1")]
    inputs = {i.author: i for i in M.inputs_of(m)}
    res = merge([inputs["ben"], M.AuthorInput("ana", FILES["ana"])], 2)
    a = res.doc.annotations["ana/s1"]
    assert L.CLASS_BY_ID[a.cls].name == "cortex" and "name" not in a.properties and a.geometry == s.geometry
    want = [{"shape": "ana/s1", "by": "Ben", "what": "label", "record": "rec-Ben-20"},
            {"shape": "ana/s1", "by": "Ben", "what": "name", "record": "rec-Ben-21"}]
    (ben,) = [x for x in res.report["authors"] if x["author"] == "ben"]
    assert ben["not_taken"]["edits"] == {"regions__ana": want} and "records" not in ben["not_taken"]
    used = res.doc.provenance[res.candidate_prov["regions"]].params["inputs"]
    assert [i["not_taken"]["edits"] for i in used if "not_taken" in i] == [{"regions__ana": want}]   # in the file too


def test_what_the_first_merge_put_on_a_shape_stays_when_its_persons_own_file_comes_under_another_name():
    """Ben deleted Ana's a1 in his file; the first merge puts that on her copy. Merged again with Ana's own file under another
    name, her copy still says that Ben deleted it in another file, and nothing is counted as lost."""
    ben = copy.deepcopy(FILES["ben"])
    ben.records = [rec(9, "ben", "shape.delete", T2, "a1", of="a1", author="ana", created=T1)]
    m = merge({"ana": FILES["ana"], "ben": ben}).doc
    assert m.annotations["ana/a1"].properties["records"][-1] == ben.records[0]
    inputs = {i.author: i for i in M.inputs_of(m)}
    res = merge([inputs["ben"], M.AuthorInput("anna", FILES["ana"])], 2)
    assert res.doc.annotations["anna/a1"].properties["records"][-1] == ben.records[0]
    assert all("records" not in (x.get("not_taken") or {}) for x in res.report["authors"])


def test_a_comment_on_a_shape_with_many_comments_goes_to_its_persons_copy():
    """Ana's s1 and Ben's copy have 150 comments each, too many to share; Dana adds one to Ana's copy in the merged file. When
    Ana's own file comes in, Dana's comment is on Ana's copy, and nothing is counted as lost."""
    files = {w: copy.deepcopy(FILES[w]) for w in ("ana", "ben")}
    for k, (w, d) in enumerate(files.items()):
        d.annotations["s1"].properties["records"] = [rec(1000 * k + i, w, "comment.add", T1, "s1", text=f"{w} {i}")
                                                     for i in range(150)]
    m = merge(files).doc
    dana = rec(1, "Dana", "comment.add", T2, "ana/s1", text="Dana")
    m.annotations["ana/s1"].properties["records"] = [*m.annotations["ana/s1"].properties["records"], dana]
    inputs = {i.author: i for i in M.inputs_of(m)}
    res = merge([inputs["ben"], M.AuthorInput("ana", files["ana"])], 2)
    assert dana in res.doc.annotations["ana/s1"].properties["records"]
    assert all("records" not in (x.get("not_taken") or {}) for x in res.report["authors"])


def test_work_of_a_person_that_a_merge_leaves_out_is_said_in_a_warning():
    """Nothing shows not_taken yet, so a merge that leaves out work of a person says so, once, in plain words: a point by
    "Ben Smith", who is no person of the merged file, and an outline that Ana drew in its accepted set. Nothing is said when
    nothing is left out, nor for what the merge makes again (the merged file's candidate) or what another input brings."""
    first = [M.AuthorInput(w, FILES[w]) for w in ("ana", "ben")]
    with warnings.catch_warnings():
        warnings.simplefilter("error")                                      # a warning here fails the test
        m = merge(first).doc
        merge(M.inputs_of(m), 2)                                           # merged again, as it was
        merge([*[i for i in split(m) if i.author != "ana"], M.AuthorInput("ana", FILES["ana"])], 3)   # hers from her file
    p = m.add_provenance("human", annotator="Ben Smith", date=T2, tool="allineate.trace")
    m.add_annotation("point", "nucleus_soma", p, {"position_um": [4.0, 13.0, 13.0]}, ann_id="p9", author="Ben Smith", created=T2)
    m.add_label_set("regions", "regions", (3, 8, 8))
    m.add_annotation("polygon", "cortex", p, {"plane": PLANE, "vertices_um": SQUARE}, ann_id="s8", label_set="regions",
                     author="ana", created=T2, properties=FILL)
    with warnings.catch_warnings(record=True) as said:
        warnings.simplefilter("always")
        merge(M.inputs_of(m), 4)
    assert [str(w.message) for w in said] == [("Not in the result: 1 point by Ben Smith, 1 outline in the set regions. "
                                               "See not_taken in the report. Shapes by a name come in when their author is "
                                               "an id, such as bensmith for Ben Smith.")]
