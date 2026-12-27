"""A merged file merged again (issue #562): a merge takes only the shapes of the label sets it takes, so a merged file, given
as one input per person, gives each shape once, in the set of the person who drew or changed it, with its comments and
history. What it does not take is named in the report and in the file. hwseg.merge `inputs_of` gives these inputs."""
import collections
import copy
from itertools import pairwise

import pytest

from hwseg import labels as L
from hwseg import merge as M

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
    """A merged file as one input per person, with the sets of that person (what hwseg.merge.inputs_of gives)."""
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
    assert [a.get("not_taken") for a in res.report["authors"]] == [{"sets": {"regions_old": 1}}, None]
    assert res.report["not_taken"] == 1
    inputs = res.doc.provenance[res.candidate_prov["regions"]].params["inputs"]
    assert [i.get("not_taken") for i in inputs] == [{"sets": {"regions_old": 1}}, None]   # in the file, for the page
    res = M.merge_documents([M.AuthorInput("ana", d, sets={"regions": "regions"}), M.AuthorInput("ben", FILES["ben"])],
                            merged_by="eve", date="2026-12-27", tasks=["regions"])
    assert [a.get("not_taken") for a in res.report["authors"]] == [{"sets": {"regions_old": 1}, "tasks": {"cells": 2}},
                                                                  {"tasks": {"cells": 2}}]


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
    assert renamed.report["authors"][0]["not_taken"] == {"sets": {"cells__ben": 2, "cells__candidate": 1, "regions__ben": 2},
                                                          "records": {"regions__ben": 1},   # his comment on b1
                                                          "edits": {"regions__ben": 1}}     # his edit of s1


def test_a_merged_file_is_given_as_one_input_per_person():
    m = merge([M.AuthorInput(w, FILES[w]) for w in ("ana", "ben")]).doc
    got = M.inputs_of(m)
    assert [(i.author, i.doc is m, i.sets) for i in got] == [(i.author, True, i.sets) for i in split(m)]
    assert [i.sets for i in got] == [{"cells": "cells__ana", "regions": "regions__ana", "tissue": None},
                                     {"cells": "cells__ben", "regions": "regions__ben", "tissue": None}]
    with pytest.raises(M.MergeError, match=r"several label sets.*hwseg\.merge\.inputs_of"):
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
        assert named["ana"] is None and named["ben"]["edits"] == {"regions__ana": 1} and "records" not in named["ben"]
