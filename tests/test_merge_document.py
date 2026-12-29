"""allineate.merge: common grid (design 3.1), the merged label document (8.2), review acceptance (7.2) and crop_to_view
(9.1). The merged document must validate with allineate.labels and survive every round trip the label store offers."""
import json

import numpy as np
import pytest

from allineate import labels as L
from allineate import merge as M

DATE = "2026-12-17"
ASSET = "sub-X/ses-1/micr/sub-X_sample-1_stain-YO_SPIM.ome.zarr"
VOL = L.VolumeRef(shape=(4, 16, 24), voxel_size_um=(4.0, 2.0, 2.0), dandiset="000108", asset=ASSET, level=3)
C = L.class_id


def S(author, seq, cls, z, y, x, nz=1, ny=4, nx=4, mode="add", task="regions"):
    return M.Stroke(author, seq, task, cls, (z, y, x), np.ones((nz, ny, nx), bool), mode=mode)


def three_authors():
    """alice, bob and carol on one view: an agreement, a tie, a veto, single coverage; and cells in cells sets."""
    layers = M.replay_strokes([
        S("alice", 1, "cortex", 0, 0, 0), S("bob", 1, "cortex", 0, 0, 0),  # agree
        S("alice", 2, "cortex", 1, 0, 0), S("bob", 2, "white_matter", 1, 0, 0),  # tie
        S("alice", 3, "cortex", 2, 0, 0), S("bob", 3, "ignore", 2, 0, 0), S("carol", 3, "cortex", 2, 0, 0),  # veto
        S("carol", 4, "white_matter", 3, 8, 8),  # single coverage
    ], VOL, date=DATE)
    for author, shift in (("alice", 0), ("bob", 1), ("carol", 0)):
        d = layers[author]
        d.add_label_set("cells", "cells", (4, 16, 24))
        d.add_instance("cells", (slice(0, 4), slice(8, 16), slice(0, 24)), "background", 1)
        m = np.zeros((1, 4, 4), bool)
        m[0, 0:3, 1:3] = True  # bob's is one row lower: IoU 4/8 with alice's and carol's
        d.add_instance("cells", (slice(1, 2), slice(9 + shift, 13 + shift), slice(2, 6)), "nucleus_soma", 1, m,
                       instance_id=5)
        d.add_annotation("point", "nucleus_soma", 1, {"position_um": [6.0, 21.0, 8.0 + shift]}, ann_id="p1")
    return [M.AuthorInput("carol", layers["carol"], name="Carol C."),
            M.AuthorInput("alice", layers["alice"], name="Alice A.",
                          params={"log": "log-a", "head": [7, "h7"], "key": "pub-a", "sig": "ecdsa-p256-sha256"}),
            M.AuthorInput("bob", layers["bob"])]


@pytest.fixture
def merged():
    return M.merge_documents(three_authors(), merged_by="dave", date=DATE, doc_id="merged-view-1")


# ------------------------------------------------------------------ the merged document (8.2)


def test_label_set_names(merged):
    sets = merged.doc.label_sets
    assert sorted(sets) == ["cells__alice", "cells__bob", "cells__candidate", "cells__carol", "regions__alice",
                            "regions__bob", "regions__candidate", "regions__carol", "tissue__candidate"]
    for name in sets:
        assert M.parse_set_name(name)[0] == sets[name].task
    assert M.parse_set_name("regions__candidate") == ("regions", "candidate")
    assert M.parse_set_name("regions") == ("regions", None)
    assert merged.author_sets["regions"] == {"alice": "regions__alice", "bob": "regions__bob",
                                             "carol": "regions__carol"}


def test_author_provenance_and_author_sets(merged):
    doc = merged.doc
    rec = {p.annotator: p for p in doc.provenance.values() if p.source == "human"}
    assert sorted(rec) == ["alice", "bob", "carol"]
    a = rec["alice"]
    assert a.tool == "allineate.trace" and a.notes == ""  # the display name is not free text (#129)
    assert a.params == {"log": "log-a", "head": [7, "h7"], "key": "pub-a", "sig": "ecdsa-p256-sha256", "level": 3,
                        "doc_id": "layer-alice", "identity": {"display_name": "Alice A."}}
    assert M.IDENTITY not in rec["bob"].params  # no display name, and the annotator is the author id
    cls, prov = doc.class_and_prov("regions__alice")
    assert set(np.unique(prov[cls > 0]).tolist()) == {a.id}
    src = {x.author: x.doc for x in three_authors()}
    for author in ("alice", "bob", "carol"):
        assert np.array_equal(doc.label_sets[f"regions__{author}"].labels.get(),
                              src[author].label_sets["regions"].labels.get())
    inst = doc.label_sets["cells__bob"].instances
    assert {k: v["class"] for k, v in inst.items()} == {1: C("background"), 5: C("nucleus_soma")}
    assert all(v["prov"] == rec["bob"].id for v in inst.values())
    assert doc.annotations["alice/p1"].prov == a.id


def test_candidate_provenance(merged):
    doc = merged.doc
    rec = doc.provenance[merged.candidate_prov["regions"]]
    humans = sorted(p.id for p in doc.provenance.values() if p.source == "human")
    assert rec.source == "consensus" and rec.annotator == "dave" and rec.date == DATE
    assert rec.derived_from == humans
    prm = rec.params
    assert prm["status"] == "candidate"
    assert (prm["rule"], prm["threshold"], prm["min_votes"], prm["ignore_policy"]) == ("majority", 0.5, 2, "veto")
    assert [i["author"] for i in prm["inputs"]] == ["alice", "bob", "carol"]
    assert prm["inputs"][0]["log"] == "log-a" and prm["inputs"][0]["head"] == [7, "h7"]
    assert prm["inputs"][0]["level"] == 3 and len(prm["inputs"][0]["doc_hash"]) == 64
    cand = doc.label_sets["regions__candidate"].labels.get()
    assert (cand[0, 0:4, 0:4] == C("cortex")).all()
    assert not cand[1].any()  # tie
    assert (cand[2, 0:4, 0:4] == L.IGNORE).all()  # veto
    assert not cand[3].any()  # single coverage
    st = merged.status["regions"].get()
    assert (st[1, 0:4, 0:4] == M.STATUS_CONFLICT).all() and (st[3, 8:12, 8:12] == M.STATUS_BELOW_QUORUM).all()
    win, tot = (a.get() for a in merged.votes["regions"])
    assert tot[2, 0, 0] == 3 and win[2, 0, 0] == 1 and win[0, 0, 0] == 2


def test_object_candidates(merged):
    doc = merged.doc
    cells = {c.kind: c for c in merged.clusters["cells"]}
    m = cells["mask"]
    assert m.status == M.CANDIDATE_STATUS and m.authors == ["alice", "bob", "carol"]
    assert [x.id for x in m.members] == ["cells__alice#5", "cells__bob#5", "cells__carol#5"]
    cand = doc.label_sets["cells__candidate"]
    (iid, info), = cand.instances.items()
    rec = doc.provenance[info["prov"]]
    assert rec.source == "consensus" and rec.params["cluster"] == m.id and rec.params["kind"] == "mask"
    assert rec.derived_from == sorted({x.prov for x in m.members})
    assert rec.params["members"][0] == {"author": "alice", "object": "cells__alice#5", "log": "log-a"}
    assert int((cand.labels.get() == iid).sum()) == 6  # alice and carol agree, bob is one row off: majority = theirs
    p = cells["point"]
    assert p.status == M.CANDIDATE_STATUS
    ann = doc.annotations[f"candidate/cells/{p.id}"]
    assert ann.label_set == "cells__candidate" and doc.provenance[ann.prov].params["similarity"] == "distance_um"
    assert ann.geometry["position_um"] == pytest.approx([6.0, 21.0, 8.0 + 1 / 3])


def test_merged_document_validates_and_round_trips(merged, tmp_path):
    doc = merged.doc
    d = doc.to_dict()
    assert L.validate(d) == [] and L.validate_deep(doc) == []
    text = L.canonical_json(d)
    back = L.LabelDocument.from_dict(json.loads(text))
    assert back.content_hash() == doc.content_hash() and L.canonical_json(back.to_dict()) == text
    L.write_store(doc, tmp_path / "merged.labels")
    assert L.read_store(tmp_path / "merged.labels").content_hash() == doc.content_hash()
    proj = L.to_project(doc, created_by="dave")
    assert L.from_project(json.loads(json.dumps(proj)))[0].content_hash() == doc.content_hash()
    L.commit(doc, author="dave", message="merge candidate")
    assert L.verify_version(doc)
    json.dumps(merged.report)  # the report is plain JSON


def test_merge_is_reproducible_and_independent_of_author_order():
    a = M.merge_documents(three_authors(), merged_by="dave", date=DATE, doc_id="x")
    b = M.merge_documents(list(reversed(three_authors())), merged_by="dave", date=DATE, doc_id="x")
    assert a.doc.content_hash() == b.doc.content_hash()
    assert a.report == b.report


def test_weak_sources_never_vote_or_match():
    layers = M.replay_strokes([S("alice", 1, "cortex", 0, 0, 0), S("bob", 1, "cortex", 0, 0, 0)], VOL, date=DATE)
    d = layers["bob"]
    w = d.add_provenance("pseudo", tool="cellpose", tool_version="3.0", date=DATE)
    d.paint("regions", (slice(1, 2), slice(0, 4), slice(0, 4)), "white_matter", w)
    layers["alice"].paint("regions", (slice(1, 2), slice(0, 4), slice(0, 4)), "cortex", 1)
    res = M.merge_documents(layers, merged_by="dave", date=DATE)
    cand = res.doc.label_sets["regions__candidate"].labels.get()
    assert not cand[1].any()  # one human vote and one abstention (the pseudo voxels), below the quorum
    assert res.report["tasks"]["regions"]["stats"]["below_quorum"] == 16
    pseudo = [p for p in res.doc.provenance.values() if p.source == "pseudo"]
    assert len(pseudo) == 1 and pseudo[0].tool == "cellpose"  # kept, unchanged, in bob's set
    assert pseudo[0].id not in res.doc.provenance[res.candidate_prov["regions"]].derived_from


def test_merge_refuses_bad_inputs():
    layers = M.replay_strokes([S("alice", 1, "cortex", 0, 0, 0)], VOL, date=DATE)
    with pytest.raises(M.MergeError, match="reserved"):
        M.merge_documents({"candidate": layers["alice"]}, merged_by="dave")
    with pytest.raises(M.MergeError, match="letters"):
        M.merge_documents({"al ice": layers["alice"]}, merged_by="dave")
    with pytest.raises(M.MergeError, match="twice"):
        M.merge_documents([M.AuthorInput("a", layers["alice"]), M.AuthorInput("a", layers["alice"])], merged_by="d")
    with pytest.raises(M.MergeError, match="merged_by"):
        M.merge_documents(layers, merged_by="")
    with pytest.raises(M.MergeError, match="weights"):
        M.merge_documents(layers, merged_by="d", params=M.MergeParams(weights={"zed": 2.0}))
    other = L.LabelDocument(L.VolumeRef(VOL.shape, VOL.voxel_size_um, asset="another-asset"), doc_id="o")
    with pytest.raises(M.MergeError, match="different assets"):
        M.merge_documents({"alice": layers["alice"], "bob": other}, merged_by="dave")


def test_several_sets_of_one_task_need_a_choice():
    layers = M.replay_strokes([S("alice", 1, "cortex", 0, 0, 0), S("bob", 1, "cortex", 0, 0, 0)], VOL, date=DATE)
    d = layers["alice"]
    d.add_label_set("regions_v2", "regions")
    d.paint("regions_v2", (slice(0, 1), slice(0, 4), slice(0, 4)), "white_matter", 1)
    with pytest.raises(M.MergeError, match="several label sets"):
        M.merge_documents(layers, merged_by="dave")
    res = M.merge_documents([M.AuthorInput("alice", d, sets={"regions": "regions_v2"}),
                             M.AuthorInput("bob", layers["bob"])], merged_by="dave", date=DATE)
    assert res.doc.label_sets["regions__alice"].labels.get()[0, 0, 0] == C("white_matter")
    assert res.status["regions"].get()[0, 0, 0] == M.STATUS_CONFLICT


def test_tasks_filter():
    res = M.merge_documents(three_authors(), merged_by="dave", date=DATE, tasks=["cells"])
    assert sorted(res.doc.label_sets) == ["cells__alice", "cells__bob", "cells__candidate", "cells__carol"]
    assert sorted(res.doc.annotations) == ["alice/p1", "bob/p1", "candidate/cells/point-0001", "carol/p1"]
    res = M.merge_documents(three_authors(), merged_by="dave", date=DATE, tasks=["regions"])
    assert sorted(res.doc.label_sets) == ["regions__alice", "regions__bob", "regions__candidate", "regions__carol"]
    assert res.doc.annotations == {}  # the cell points belong to the cells task
    with pytest.raises(M.MergeError, match="unknown tasks"):
        M.merge_documents(three_authors(), merged_by="dave", tasks=["nuclei"])


def test_points_only_authors_get_an_empty_set_and_coverage_counts():
    """Authors with point annotations and coverage boxes but no instance sets (the MicroDraw / point-tool case)."""
    docs = {}
    for author, xs in (("alice", [10.0, 30.0]), ("bob", [10.5])):
        d = L.LabelDocument(VOL, doc_id=author)
        pid = d.add_provenance("human", annotator=author, date=DATE)
        x1 = 48 if author == "alice" else 24  # alice looked everywhere, bob only at x < 24 um
        d.add_annotation("box", "background", pid, {"min_um": [0, 0, 0], "max_um": [16, 32, x1]},
                         properties={"complete": True, "task": "cells"})
        for k, x in enumerate(xs):
            d.add_annotation("point", "nucleus_soma", pid, {"position_um": [6.0, 10.0, x]}, ann_id=f"p{k}")
        docs[author] = d
    res = M.merge_documents(docs, merged_by="dave", date=DATE)
    assert {"cells__alice", "cells__bob", "cells__candidate"} <= set(res.doc.label_sets)
    st = {tuple(m.id for m in c.members): c.status for c in res.clusters["cells"]}
    assert st == {("alice/p0", "bob/p0"): M.CANDIDATE_STATUS, ("alice/p1",): M.SINGLE}
    assert L.validate(res.doc.to_dict()) == []


# ------------------------------------------------------------------ common grid (3.1)


def test_common_grid_of_equal_grids_is_that_grid():
    g = M.common_grid([VOL, VOL])
    assert M.same_grid(g, VOL) and g.asset == ASSET and g.level == 3


def test_common_grid_takes_the_finest_level_and_the_union_extent():
    fine = L.VolumeRef((4, 8, 8), (2.0, 1.0, 1.0), (0.0, 0.0, 0.0), asset=ASSET, level=2)
    coarse = L.VolumeRef((2, 6, 6), (4.0, 2.0, 2.0), (0.0, 0.0, 0.0), asset=ASSET, level=3)
    shifted = L.VolumeRef((4, 8, 8), (2.0, 1.0, 1.0), (2.0, -3.0, 5.0), asset=ASSET, level=2)
    g = M.common_grid([coarse, fine, shifted])
    assert g.level == 2 and g.voxel_size_um == (2.0, 1.0, 1.0)
    assert g.origin_um == (0.0, -3.0, 0.0) and g.shape == (5, 15, 13)
    with pytest.raises(M.MergeError):
        M.common_grid([fine, L.VolumeRef((4, 8, 8), (2.0, 1.0, 1.0), asset="other")])


def _page_level(level, base=(131, 475, 963), first=3):
    """A level of a volume as the page writes it: each level half the size of the one before, rounded up, and the center of the
    first voxel as origin (packages/app/site/trace-ui.js, volumeDict)."""
    f = 2 ** (level - first)
    size = (2.5 * f, 1.8 * f, 1.8 * f)
    off = (100.0, -36.0, 0.0)  # where a slab begins in the volume
    return L.VolumeRef(tuple(-(-n // f) for n in base), size, tuple(o + s / 2 for o, s in zip(off, size)), asset=ASSET, level=level)


@pytest.mark.parametrize("levels", [(4, 5), (3, 5), (3, 4, 6)])
def test_files_of_different_zoom_levels_of_the_page_go_on_the_finest_of_them(levels):
    """Issue #453: the coarser level is rounded up to whole voxels, which made the merged grid larger than any level of the
    volume, and the page refused the file. The labels lie where they were drawn."""
    vols = [_page_level(k) for k in levels]
    for order in (vols, vols[::-1]):
        g = M.common_grid(order)
        assert g.to_dict() == vols[0].to_dict()
    for v in vols[1:]:
        f = 2 ** (v.level - levels[0])
        for axis in range(3):
            assert M._axis_index(v, vols[0], axis).tolist() == [i // f for i in range(vols[0].shape[axis])]
        for axis in range(3):  # and back: the finer voxel at or after the center of the coarser one
            back = M._axis_index(vols[0], v, axis)
            assert all(b in (-1, f * j + f // 2) for j, b in enumerate(back.tolist()))


# (z, y, x) voxels of slabs at levels 0 to 6, as the page has them from the archive's metadata, and the voxel size of level 0
SLABS = {
    "MITU01, YO, sample 90": ((2.564, 3.625, 2.564), [(2259, 18542, 49819), (1130, 9271, 24910), (565, 4636, 12455), (283, 2318, 6228),
                              (142, 1159, 3115), (71, 580, 1558), (36, 290, 779)]),
    "MITU01, NN, sample 147": ((2.564, 3.625, 2.564), [(2048, 18570, 28017), (1024, 9285, 14009), (512, 4643, 7005), (256, 2322, 3504),
                               (128, 1161, 1752), (64, 581, 876), (32, 291, 438)]),
    "MITU01, YO, sample 56": ((2.443761035780708, 3.456, 2.443761035780708), [(2064, 18639, 45453), (1032, 9320, 22727), (516, 4660, 11364),
                              (258, 2330, 5682), (129, 1165, 2842), (65, 583, 1422), (33, 292, 712)]),
    "MITU01h3, LEC, sample 4": ((2.444, 3.456, 2.444), [(2096, 7596, 15374), (1048, 3798, 7687), (524, 1899, 3844), (262, 950, 1922),
                                (131, 475, 962), (66, 238, 482), (33, 119, 242)]),
}


@pytest.mark.parametrize("slab", SLABS)
def test_the_merged_grid_of_a_real_slab_is_a_level_that_the_page_opens(slab):
    """Each strip of a slab is rounded up to whole voxels, and then the slab: the coarser level ends up to 1.875 of its voxels
    later than the finer one (#453)."""
    size, shapes = SLABS[slab]
    vols = [L.VolumeRef(n, tuple(s * 2**k for s in size), tuple(s * 2**k / 2 for s in size), asset=ASSET, level=k) for k, n in enumerate(shapes)]
    for i, fine in enumerate(vols):
        for coarse in vols[i + 1:]:
            assert M.common_grid([coarse, fine]).to_dict() == fine.to_dict(), (fine.level, coarse.level)


def test_a_coarser_level_that_is_really_larger_still_makes_the_grid_larger():
    fine = L.VolumeRef((4, 8, 8), (1.0, 1.0, 1.0), (0.5, 0.5, 0.5), asset=ASSET, level=2)
    coarse = L.VolumeRef((2, 4, 6), (2.0, 2.0, 2.0), (1.0, 1.0, 1.0), asset=ASSET, level=3)
    assert M.common_grid([fine, coarse]).shape == (4, 8, 12)


def test_coarse_labels_are_upsampled_by_nearest_neighbor_and_levels_recorded():
    fine_vol = L.VolumeRef((4, 8, 8), (2.0, 1.0, 1.0), asset=ASSET, level=2)
    coarse_vol = L.VolumeRef((2, 4, 4), (4.0, 2.0, 2.0), asset=ASSET, level=3)
    fine = M.replay_strokes([S("alice", 1, "cortex", 0, 0, 0, nz=4, ny=8, nx=8)], fine_vol, date=DATE)["alice"]
    coarse = M.replay_strokes([S("bob", 1, "cortex", 0, 0, 0, nz=1, ny=1, nx=1),
                               S("bob", 2, "white_matter", 1, 3, 3, nz=1, ny=1, nx=1)], coarse_vol, date=DATE)["bob"]
    res = M.merge_documents({"alice": fine, "bob": coarse}, merged_by="dave", date=DATE)
    assert M.same_grid(res.doc.volume, fine_vol)
    up = res.doc.label_sets["regions__bob"].labels.get()
    assert (up[0:2, 0:2, 0:2] == C("cortex")).all() and (up[2:4, 6:8, 6:8] == C("white_matter")).all()
    assert int((up > 0).sum()) == 16
    cand = res.doc.label_sets["regions__candidate"].labels.get()
    assert (cand[0:2, 0:2, 0:2] == C("cortex")).all() and not cand[2:4, 6:8, 6:8].any()
    levels = {p.annotator: p.params["level"] for p in res.doc.provenance.values() if p.source == "human"}
    assert levels == {"alice": 2, "bob": 3}
    assert [i["level"] for i in res.doc.provenance[res.candidate_prov["regions"]].params["inputs"]] == [2, 3]


@pytest.mark.parametrize("seed", range(5))
def test_resample_array_matches_a_dense_reference(seed):
    rng = np.random.default_rng(seed)

    def grid(shape_hi, sizes, origins):
        return L.VolumeRef(tuple(int(x) for x in rng.integers(3, shape_hi, 3)),
                           tuple(float(x) for x in rng.choice(sizes, 3)), tuple(float(x) for x in origins))

    src = grid(9, [1, 2, 3], rng.integers(-4, 4, 3))
    dst = grid(12, [0.5, 1, 2], rng.integers(-6, 6, 3) * 0.5)
    arr = L.SparseLabelArray(src.shape, (2, 3, 4), "uint8")
    dense = rng.integers(0, 4, src.shape).astype(np.uint8) * (rng.random(src.shape) < 0.6)
    arr.set(None, dense)
    out = M.resample_array(arr, src, dst, chunks=(3, 3, 3)).get()
    ref = np.zeros(dst.shape, np.uint8)
    for idx in np.ndindex(*dst.shape):
        c = np.asarray(dst.origin_um) + (np.asarray(idx) + 0.5) * np.asarray(dst.voxel_size_um)
        s = np.floor((c - np.asarray(src.origin_um)) / np.asarray(src.voxel_size_um)).astype(int)
        if np.all(s >= 0) and np.all(s < np.asarray(src.shape)):
            ref[idx] = dense[tuple(s)]
    assert np.array_equal(out, ref)


# ------------------------------------------------------------------ review and accept (7.2, 8.2)


def test_accept_semantic_with_every_kind_of_decision(merged):
    doc = merged.doc
    tie = (slice(1, 2), slice(0, 4), slice(0, 4))
    summary = M.accept(merged, "regions", reviewer="erin", accept_hash="sha256-of-accept-op", date=DATE, decisions=[
        M.Decision("author", region=(slice(1, 2), slice(0, 2), slice(0, 4)), author="bob"),
        M.Decision("redraw", region=(slice(1, 2), slice(2, 4), slice(0, 2)), labels="cortex"),
        M.Decision("unknown", region=(slice(1, 2), slice(2, 3), slice(2, 4))),
        M.Decision("ignore", region=(slice(1, 2), slice(3, 4), slice(2, 4))),
        M.Decision("candidate", region=(slice(3, 4), slice(8, 12), slice(8, 12))),  # keep 0 where carol was alone
    ])
    acc = doc.label_sets["regions"]
    cls, prov = doc.class_and_prov("regions")
    assert (cls[0, 0:4, 0:4] == C("cortex")).all() and (cls[2, 0:4, 0:4] == L.IGNORE).all()
    assert (cls[1, 0:2, 0:4] == C("white_matter")).all() and (cls[1, 2:4, 0:2] == C("cortex")).all()
    assert (cls[1, 2, 2:4] == L.UNKNOWN).all() and (cls[1, 3, 2:4] == L.IGNORE).all()
    assert not cls[3].any()
    method = {int(v): doc.provenance[int(v)].params["method"] for v in np.unique(prov[prov > 0])}
    assert sorted(set(method.values())) == ["chose", "redrawn", "rule"]
    by = {m: doc.provenance[pid] for pid, m in method.items()}
    for rec in by.values():
        assert rec.source == "consensus" and rec.annotator == "erin" and rec.params["status"] == "accepted"
        assert rec.params["accept"] == "sha256-of-accept-op" and rec.params["self_review"] is False
    assert by["rule"].derived_from == [merged.candidate_prov["regions"]]
    bob = next(p.id for p in doc.provenance.values() if p.source == "human" and p.annotator == "bob")
    assert by["chose"].derived_from == [bob] and by["chose"].params["author"] == "bob"
    (human,) = by["redrawn"].derived_from
    assert doc.provenance[human].source == "human" and doc.provenance[human].annotator == "erin"
    assert doc.provenance[human].tool == M.REVIEW_TOOL
    assert summary["undecided_conflict_voxels"] == 0 and summary["voxels_by_method"]["chose"] == 8
    assert acc.labels.get(tie).all()
    truth = L.evaluation_labels(doc, "regions", strict=True)  # the gold-set gate: no weak sources
    assert truth[0, 0, 0] == C("cortex") and truth[2, 0, 0] == 0
    assert L.validate(doc.to_dict()) == [] and L.validate_deep(doc) == []
    back = L.LabelDocument.from_dict(json.loads(json.dumps(doc.to_dict())))
    assert back.content_hash() == doc.content_hash()


def test_accept_counts_or_refuses_undecided_conflicts(merged):
    s = M.accept(merged, "regions", reviewer="erin", date=DATE)
    assert s["undecided_conflict_voxels"] == 16 and not merged.doc.label_sets["regions"].labels.get()[1].any()
    other = M.merge_documents(three_authors(), merged_by="dave", date=DATE)
    with pytest.raises(M.MergeError, match="undecided"):
        M.accept(other, "regions", reviewer="erin", require_decided=True)
    with pytest.raises(M.MergeError, match="exists"):
        M.accept(merged, "regions", reviewer="erin")


def test_gold_acceptance_needs_a_third_person(merged):
    with pytest.raises(M.MergeError, match="third person"):
        M.accept(merged, "regions", reviewer="alice", gold=True)
    s = M.accept(merged, "regions", reviewer="alice", date=DATE)  # a training view: allowed, and recorded
    assert s["self_review"] is True
    recs = [p for p in merged.doc.provenance.values() if p.params.get("status") == "accepted"]
    assert recs and all(p.params["self_review"] is True for p in recs)


def test_accept_refuses_bad_decisions(merged):
    with pytest.raises(M.MergeError, match="not an author"):
        M.accept(merged, "regions", reviewer="erin", decisions=[M.Decision("author", author="zed")])
    res = M.merge_documents(three_authors(), merged_by="dave", date=DATE)
    with pytest.raises(M.MergeError, match="not allowed"):
        M.accept(res, "regions", reviewer="erin", decisions=[M.Decision("redraw", labels="layer_2")])
    res = M.merge_documents(three_authors(), merged_by="dave", date=DATE)
    with pytest.raises(M.MergeError, match="unknown choice"):
        M.accept(res, "regions", reviewer="erin", decisions=[M.Decision("flip")])
    with pytest.raises(M.MergeError, match="no candidate"):
        M.accept(res, "layers", reviewer="erin")


def test_accept_a_derived_task():
    layers = M.replay_strokes([S("alice", 1, "layer_2", 0, 0, 0, task="layers"),
                               S("bob", 1, "layer_3", 0, 0, 0, task="layers")], VOL, date=DATE)
    res = M.merge_documents(layers, merged_by="dave", date=DATE)
    M.accept(res, "regions", reviewer="erin", date=DATE,
             decisions=[M.Decision("author", region=(slice(0, 1), slice(0, 2), slice(0, 4)), author="alice")])
    cls = res.doc.label_sets["regions"].labels.get()
    assert (cls[0, 0:4, 0:4] == C("cortex")).all()  # alice's layer_2 is cortex in regions
    with pytest.raises(M.MergeError, match="third person"):
        M.accept(res, "tissue", reviewer="bob", gold=True)


def test_accept_objects(merged):
    doc = merged.doc
    s = M.accept(merged, "cells", reviewer="erin", date=DATE, accept_hash="h")
    assert s["objects_by_method"] == {"rule": 2, "chose": 0, "rejected": 0} and s["undecided_clusters"] == 0
    assert s["overlap_voxels"] == 0
    acc = doc.label_sets["cells"]
    assert [v["class"] for v in acc.instances.values()] == [C("nucleus_soma")]
    point_cluster = next(c for c in merged.clusters["cells"] if c.kind == "point")
    ann = doc.annotations[f"accepted/cells/{point_cluster.id}"]
    rec = doc.provenance[ann.prov]
    assert ann.label_set == "cells" and rec.params["method"] == "rule"
    assert rec.derived_from == [merged.cluster_prov["cells"][point_cluster.id]]
    L.evaluation_labels(doc, "cells", strict=True)
    assert L.validate(doc.to_dict()) == [] and L.validate_deep(doc) == []


def test_accept_objects_with_review_decisions():
    docs = {}
    for author, xs in (("alice", [10.0, 30.0]), ("bob", [10.5]), ("carol", [40.0])):
        d = L.LabelDocument(VOL, doc_id=author)
        pid = d.add_provenance("human", annotator=author, date=DATE)
        d.add_annotation("box", "background", pid, {"min_um": [0, 0, 0], "max_um": [16, 32, 48]},
                         properties={"complete": True, "task": "cells"})
        for k, x in enumerate(xs):
            d.add_annotation("point", "nucleus_soma", pid, {"position_um": [6.0, 10.0, x]}, ann_id=f"p{k}")
        docs[author] = d
    res = M.merge_documents(docs, merged_by="dave", date=DATE)
    st = {tuple(m.id for m in c.members): c for c in res.clusters["cells"]}
    assert st[("alice/p0", "bob/p0")].status == M.CANDIDATE_STATUS
    lone_a, lone_c = st[("alice/p1",)], st[("carol/p0",)]
    assert lone_a.status == lone_c.status == M.REVIEW_QUORUM
    with pytest.raises(M.MergeError, match="unknown cluster"):
        M.accept(res, "cells", reviewer="erin", decisions=[M.Decision("reject", cluster="point-9999")])
    with pytest.raises(M.MergeError, match="no consensus geometry"):
        M.accept(res, "cells", reviewer="erin", decisions=[M.Decision("candidate", cluster=lone_a.id)])
    res = M.merge_documents(docs, merged_by="dave", date=DATE)
    s = M.accept(res, "cells", reviewer="erin", date=DATE, decisions=[
        M.Decision("author", cluster=lone_a.id, author="alice"), M.Decision("reject", cluster=lone_c.id)])
    assert s["objects_by_method"] == {"rule": 1, "chose": 1, "rejected": 1} and s["undecided_clusters"] == 0
    chose = res.doc.annotations[f"accepted/cells/{lone_a.id}"]
    assert chose.geometry["position_um"] == [6.0, 10.0, 30.0]
    assert res.doc.provenance[chose.prov].params["object"] == "alice/p1"
    res = M.merge_documents(docs, merged_by="dave", date=DATE)
    with pytest.raises(M.MergeError, match="undecided"):
        M.accept(res, "cells", reviewer="erin", require_decided=True)


# ------------------------------------------------------------------ crop to a bank view (9.1)


def big_doc():
    vol = L.VolumeRef((8, 32, 32), (4.0, 2.0, 2.0), (0.0, 0.0, 0.0), dandiset="000108", asset=ASSET, level=3)
    d = L.LabelDocument(vol, doc_id="adhoc")
    h = d.add_provenance("human", annotator="alice", date=DATE)
    d.add_label_set("regions", "regions", (4, 16, 16))
    d.add_label_set("cells", "cells", (4, 16, 16))
    rng = np.random.default_rng(3)
    d.paint("regions", None, "cortex", h, mask=rng.random(vol.shape) < 0.5)
    m = np.ones((1, 2, 2), bool)
    inside = d.add_instance("cells", (slice(3, 4), slice(10, 12), slice(10, 12)), "nucleus_soma", h, m)
    d.add_instance("cells", (slice(0, 1), slice(0, 2), slice(0, 2)), "nucleus_soma", h, m)  # outside the view
    d.add_annotation("point", "nucleus_soma", h, {"position_um": [14.0, 22.0, 22.0]}, ann_id="in", label_set="cells",
                     instance=inside)
    d.add_annotation("point", "nucleus_soma", h, {"position_um": [1.0, 1.0, 1.0]}, ann_id="out")
    d.add_annotation("box", "ignore", h, {"min_um": [0, 0, 0], "max_um": [16, 18, 18]}, ann_id="straddles")
    L.commit(d, author="alice", message="ad hoc labels")
    return d


def test_crop_to_view_copies_labels_inside_the_view():
    d = big_doc()
    view = L.VolumeRef((4, 16, 16), (4.0, 2.0, 2.0), (8.0, 16.0, 16.0), dandiset="000108", asset=ASSET, level=3,
                       snapshot_id="bank-v1/000123")
    out = M.crop_to_view(d, view, doc_id="cropped")
    assert out.volume.shape == view.shape and out.volume.snapshot_id == "bank-v1/000123"
    assert np.array_equal(out.label_sets["regions"].labels.get(),
                          d.label_sets["regions"].labels.get((slice(2, 6), slice(8, 24), slice(8, 24))))
    assert np.array_equal(out.label_sets["regions"].prov.get(),
                          d.label_sets["regions"].prov.get((slice(2, 6), slice(8, 24), slice(8, 24))))
    assert sorted(out.annotations) == ["in", "straddles"]
    assert sorted(out.label_sets["cells"].instances) == [1]
    assert out.version is None and out.history == [] and out.doc_id == "cropped"
    assert L.validate(out.to_dict()) == [] and L.validate_deep(out) == []
    assert L.LabelDocument.from_dict(json.loads(json.dumps(out.to_dict()))).content_hash() == out.content_hash()


def test_crop_to_view_refuses_another_asset():
    with pytest.raises(M.MergeError, match="different assets"):
        M.crop_to_view(big_doc(), L.VolumeRef((4, 16, 16), (4.0, 2.0, 2.0), asset="other"))
    assert M.crop_to_view(big_doc(), L.VolumeRef((4, 16, 16), (4.0, 2.0, 2.0), asset=ASSET)).doc_id == "adhoc-crop"


def test_crop_a_merged_document_to_the_bank_view():
    res = M.merge_documents(three_authors(), merged_by="dave", date=DATE)
    view = L.VolumeRef((2, 8, 8), VOL.voxel_size_um, (0.0, 0.0, 0.0), dandiset="000108", asset=ASSET, level=3,
                       snapshot_id="bank-v1/000007")
    out = M.crop_to_view(res.doc, view)
    assert out.volume.shape == (2, 8, 8)
    assert (out.label_sets["regions__candidate"].labels.get()[0, 0:4, 0:4] == C("cortex")).all()
    assert L.validate(out.to_dict()) == []


# ------------------------------------------------------------------ only an accepted <task> set is truth (review of #63)
# SCHEMA.md 1.3.0; each test below failed before its fix.


def test_strict_evaluation_refuses_merge_author_and_candidate_sets(merged):
    doc = merged.doc
    for name in ("regions__candidate", "regions__alice", "cells__candidate", "cells__bob", "tissue__candidate"):
        with pytest.raises(L.SchemaError, match="never evaluation truth"):
            L.evaluation_labels(doc, name, strict=True)
    # without strict: the candidate's consensus voxels are not truth (0); an author's human labels are kept
    assert not L.evaluation_labels(doc, "regions__candidate").any()
    assert (L.evaluation_labels(doc, "regions__alice")[0, 0:4, 0:4] == C("cortex")).all()
    M.accept(merged, "regions", reviewer="erin", date=DATE)
    assert (L.evaluation_labels(doc, "regions", strict=True)[0, 0:4, 0:4] == C("cortex")).all()  # the accepted set


def plain_doc(status):
    """A plain 'regions' set (no merge): human white matter on plane 0, cortex from one consensus record on plane 1
    with params.status = status (None: no status)."""
    d = L.LabelDocument(VOL, doc_id=f"plain-{status}")
    h = d.add_provenance("human", annotator="a1", date=DATE)
    c = d.add_provenance("consensus", annotator="adj", date=DATE, derived_from=[h],
                         params={} if status is None else {"status": status})
    d.add_label_set("regions", "regions", (4, 16, 24))
    d.paint("regions", (slice(0, 1), slice(0, 4), slice(0, 4)), "white_matter", h)
    d.paint("regions", (slice(1, 2), slice(0, 4), slice(0, 4)), "cortex", c)
    return d


@pytest.mark.parametrize("status", [None, "candidate", "rejected"])
def test_strict_evaluation_refuses_consensus_no_reviewer_accepted(status):
    d = plain_doc(status)
    with pytest.raises(L.SchemaError, match="16 voxels from consensus records no reviewer accepted"):
        L.evaluation_labels(d, "regions", strict=True)
    ev = L.evaluation_labels(d, "regions")
    assert not ev[1].any() and (ev[0, 0:4, 0:4] == C("white_matter")).all()
    L.evaluation_labels(d, "regions", (slice(0, 1), slice(0, 16), slice(0, 24)), strict=True)  # human only: passes
    ok = L.evaluation_labels(plain_doc("accepted"), "regions", strict=True)
    assert (ok[1, 0:4, 0:4] == C("cortex")).all() and (ok[0, 0:4, 0:4] == C("white_matter")).all()


def test_training_does_not_weight_unaccepted_consensus_as_truth(merged):
    for status, want in ((None, 0.0), ("candidate", 0.0), ("accepted", 1.0)):
        cls, w = L.training_targets(plain_doc(status), "regions")
        assert np.all(w[1, 0:4, 0:4] == want) and np.all(w[0, 0:4, 0:4] == 1.0), status
    pol = L.PseudoLabelPolicy(unaccepted_consensus_weight=0.3)
    assert np.allclose(L.training_targets(plain_doc("candidate"), "regions", policy=pol)[1][1, 0:4, 0:4], 0.3)
    cls, w = L.training_targets(merged.doc, "regions__candidate")  # the merge's candidate: no weight
    assert (cls == C("cortex")).any() and not w.any()
    M.accept(merged, "regions", reviewer="erin", date=DATE)
    cls, w = L.training_targets(merged.doc, "regions")  # accepted: full weight
    assert (cls == C("cortex")).any() and np.all(w[cls == C("cortex")] == 1.0)


def test_truth_from_documents_takes_only_the_accepted_set(merged):
    A = pytest.importorskip("allineate.evaluate.accuracy", reason="allineate.evaluate (main, #46) is not under this branch yet")
    from types import SimpleNamespace

    doc = merged.doc
    views = {doc.volume.snapshot_id: SimpleNamespace(id=doc.volume.snapshot_id, volume=np.zeros(doc.volume.shape))}
    for name in ("regions__candidate", "regions__bob"):
        with pytest.raises(L.SchemaError, match="never evaluation truth"):
            A.truth_from_documents([doc], views, name)
    M.accept(merged, "regions", reviewer="erin", date=DATE)
    (item,) = A.truth_from_documents([doc], views, "regions")
    assert (item.truth[0, 0:4, 0:4] == C("cortex")).all()


def test_more_provenance_records_than_uint16_holds_is_a_clear_error(monkeypatch):
    d = L.LabelDocument(VOL, doc_id="full")
    d.provenance[M.MAX_PROV_ID - 1] = L.Provenance(M.MAX_PROV_ID - 1, "human", DATE, annotator="a")
    assert M._add_prov(d, "human", annotator="b", date=DATE) == 65535  # the last id a uint16 array holds
    with pytest.raises(M.MergeError, match="more than 65,535 provenance records"):
        M._add_prov(d, "human", annotator="c", date=DATE)
    monkeypatch.setattr(M, "MAX_PROV_ID", 4)  # three authors' records and the candidates need more than 4
    with pytest.raises(M.MergeError, match="more than 4 provenance records"):
        M.merge_documents(three_authors(), merged_by="dave", date=DATE)


def test_a_chose_decision_cites_only_the_records_behind_the_voxels_it_takes():
    layers = M.replay_strokes([S("alice", 1, "cortex", 1, 0, 0), S("bob", 1, "white_matter", 1, 0, 0)], VOL, date=DATE)
    p2 = layers["bob"].add_provenance("human", annotator="bob", date=DATE, notes="second session")
    layers["bob"].paint("regions", (slice(3, 4), slice(8, 12), slice(8, 12)), "white_matter", p2)
    res = M.merge_documents(layers, merged_by="dave", date=DATE)
    doc = res.doc
    bob = {p.notes: p.id for p in doc.provenance.values() if p.source == "human" and p.annotator == "bob"}
    assert len(bob) == 2
    M.accept(res, "regions", reviewer="erin", date=DATE, decisions=[
        M.Decision("author", region=(slice(1, 2), slice(0, 4), slice(0, 4)), author="bob"),  # the tie: bob's first
        M.Decision("author", region=(slice(0, 1), slice(0, 4), slice(0, 4)), author="bob"),  # nothing of bob's here
    ])
    cls, prov = doc.class_and_prov("regions")
    rec = doc.provenance[int(prov[1, 0, 0])]
    assert cls[1, 0, 0] == C("white_matter") and rec.params["method"] == "chose"
    assert rec.derived_from == [bob[""]]  # not bob's second-session record
    assert [p.derived_from for p in doc.provenance.values() if p.params.get("method") == "chose"] == [[bob[""]]]


def test_the_orientation_of_a_photo_is_kept():
    """The places are those of the turned image: a merged file has to say so too (issue #272)."""
    a = L.VolumeRef(shape=(1, 8, 8), voxel_size_um=(1, 1, 1), asset="f" + "0" * 64, orientation=(6,))
    assert L.VolumeRef.from_dict(a.to_dict()) == a
    assert M.common_grid([a, a]).to_dict()["orientation"] == [6]
    old = L.VolumeRef(shape=(2, 8, 8), voxel_size_um=(1, 1, 1), asset=a.asset)  # exported before the field was there
    assert M.common_grid([old, a]).to_dict()["orientation"] == [6, 1]
    three = {**a.to_dict(), "orientation": [6, 6, 6]}
    assert any("one number for each z plane" in x for x in L.validate({"volume": three}))
    assert not any("orientation" in x for x in L.validate({"volume": a.to_dict()}))
    assert "orientation" not in L.VolumeRef(shape=(1, 8, 8), voxel_size_um=(1, 1, 1)).to_dict()


def test_what_an_image_held_is_kept():
    """``content`` says which state of an OME-Zarr the labels were made on (issue #320); labels of two states go together without it."""
    a = L.VolumeRef(shape=(1, 8, 8), voxel_size_um=(1, 1, 1), asset="f" + "0" * 64, content="0123456789abcdef")
    b = L.VolumeRef.from_dict({**a.to_dict(), "content": "f" * 16})
    assert M.common_grid([a, a]).content == a.content
    assert "content" not in M.common_grid([a, b]).to_dict()
    assert not any("content" in x for x in L.validate({"volume": a.to_dict()}))
    assert any("content" in x for x in L.validate({"volume": {**a.to_dict(), "content": "x"}}))


def test_pixels_and_micrometres_are_not_mixed():
    """An image without a known pixel size (issue #269): its numbers count pixels on the axes ``pixel_axes`` names."""
    a = L.VolumeRef(shape=(1, 8, 8), voxel_size_um=(1, 1, 1), asset="f" + "0" * 64, pixel_axes=("z", "y", "x"))
    b = L.VolumeRef.from_dict({**a.to_dict(), "pixel_axes": ["x", "y", "z"]})
    assert M.common_grid([a, b]).to_dict()["pixel_axes"] == ["z", "y", "x"]
    c = L.VolumeRef(shape=(1, 8, 8), voxel_size_um=(1, 1, 1), asset=a.asset)
    assert "pixel_axes" not in c.to_dict()
    with pytest.raises(M.MergeError, match="pixel size"):
        M.common_grid([a, c])


def test_the_merge_reads_holes_and_pieces():
    # a coverage region with a hole, and a piece beside it: the hole is not covered, the piece is; a crop keeps a shape for its piece
    vol = L.VolumeRef((1, 20, 20), (1.0, 1.0, 1.0))
    g = {"plane": {"axis": "z", "position_um": 0.0}, "vertices_um": [[0, 0], [0, 9], [9, 9], [9, 0]],
         "rings_um": [[[3, 3], [3, 6], [6, 6], [6, 3]], [[14, 14], [14, 18], [18, 18], [18, 14]]]}
    doc = L.LabelDocument(vol)
    p = doc.add_provenance("human", annotator="a", date="2026-12-24T10:00:00Z", tool="x")
    a = doc.annotations[doc.add_annotation("polygon", "background", p, g, properties={"complete": True})]
    at = np.array([[0, 1.5, 1.5], [0, 4.5, 4.5], [0, 16.5, 16.5], [0, 12.5, 12.5]])
    assert M._in_region_um(at, a, vol).tolist() == [True, False, True, False]
    m, region = L.annotation_mask(a, vol)
    full = np.zeros(vol.shape, bool)
    full[region] = m
    assert [bool(full[0, int(y), int(x)]) for _, y, x in at] == [True, False, True, False]
    view = L.VolumeRef((1, 6, 6), (1.0, 1.0, 1.0), origin_um=(0.0, 13.0, 13.0))
    assert len(M.crop_to_view(doc, view).annotations) == 1


def test_fill_means_nothing_on_a_box_in_the_merge():
    # a box with fill false is still a coverage region and a merge object, as before 1.4.0
    vol = L.VolumeRef((1, 20, 20), (1.0, 1.0, 1.0))
    doc = L.LabelDocument(vol)
    p = doc.add_provenance("human", annotator="a", date="2026-12-24T10:00:00Z", tool="x")
    box = {"min_um": [0, 0, 0], "max_um": [1, 9, 9]}
    cov = doc.annotations[doc.add_annotation("box", "background", p, box,
                                             properties={"complete": True, "task": "regions", "fill": False})]
    assert M.is_coverage_annotation(cov, doc) and int(M.coverage_mask(doc, "regions").sum()) == 81
    doc.add_annotation("box", "cortex", p, box, ann_id="bx", properties={"task": "regions", "fill": False})
    assert [o.kind for o in M.objects_from_document(doc, "regions", "a") if o.id == "bx"] == ["box"]


def test_an_outline_that_is_not_filled_is_no_coverage_region():
    # an outline alone has no inside, so it says nothing about where its author looked (docs/labels/SCHEMA.md, traced shapes)
    vol = L.VolumeRef((1, 20, 20), (1.0, 1.0, 1.0))
    doc = L.LabelDocument(vol)
    p = doc.add_provenance("human", annotator="a", date="2026-12-24T10:00:00Z", tool="x")
    g = {"plane": {"axis": "z", "position_um": 0.0}, "vertices_um": [[0, 0], [0, 9], [9, 9], [9, 0]]}
    a = doc.annotations[doc.add_annotation("polygon", "background", p, g, properties={"complete": True, "task": "regions",
                                                                                      "fill": False})]
    assert not M.is_coverage_annotation(a, doc) and not M.coverage_mask(doc, "regions").any()
    assert not M.author_coverage(doc, "regions").any()
    a.properties["fill"] = True
    assert M.is_coverage_annotation(a, doc) and int(M.coverage_mask(doc, "regions").sum()) == 81
