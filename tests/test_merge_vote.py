"""allineate.merge: the semantic voxel vote (design 3.2), hierarchy derivation (3.3) and invariance of the candidate to the
order of authors and strokes (design section 10, "Vote rules" and "Invariance")."""
from fractions import Fraction

import numpy as np
import pytest

from allineate import labels as L
from allineate import merge as M

VOL = L.VolumeRef(shape=(4, 12, 12), voxel_size_um=(2.0, 1.0, 1.0), dandiset="000108", asset="sub-X/x.ome.zarr",
                  level=2)
DATE = "2026-12-17"


def cid(v):
    return L.class_id(v) if isinstance(v, str) else int(v)


def votes(*row):
    """One voxel per author: a list of 1-voxel uint8 arrays."""
    return [np.array([cid(v)], np.uint8) for v in row]


# ------------------------------------------------------------------ the worked examples of 3.2, one by one

TABLE = [
    # (A, B, C), candidate, status
    (("cortex", "cortex", 0), "cortex", M.STATUS_AGREED),  # 2 of 2 votes
    (("cortex", "white_matter", 0), 0, M.STATUS_CONFLICT),  # 1:1 tie
    (("cortex", "white_matter", "cortex"), "cortex", M.STATUS_AGREED),  # 2 of 3
    (("cortex", "ignore", "cortex"), "ignore", M.STATUS_VETO),  # veto
    (("cortex", 0, 0), 0, M.STATUS_BELOW_QUORUM),  # quorum not met: single coverage
    (("unknown", "unknown", "cortex"), "unknown", M.STATUS_AGREED),  # 2 of 3, stays excluded from loss and metrics
    (("layer_2", "layer_3", "layer_4"), 0, M.STATUS_CONFLICT),  # no majority
]


@pytest.mark.parametrize(("row", "expected", "status"), TABLE)
def test_vote_table_row(row, expected, status):
    task = "layers" if "layer_2" in row else "regions"
    r = M.vote(votes(*row), task=task)
    assert r.candidate.tolist() == [cid(expected)]
    assert r.status.tolist() == [status]
    assert r.total_votes.tolist() == [sum(1 for v in row if v != 0)]


def test_vote_table_rows_as_one_array():
    """The same rows as voxels of one array: each voxel is decided on its own votes only."""
    rows = [t for t in TABLE if "layer_2" not in t[0]]
    arrs = [np.array([cid(r[0][k]) for r in rows], np.uint8) for k in range(3)]
    r = M.vote(arrs, task="regions")
    assert r.candidate.tolist() == [cid(t[1]) for t in rows]
    assert r.status.tolist() == [t[2] for t in rows]
    assert r.winner_votes.tolist() == [2, 1, 2, 1, 1, 2]
    assert r.stats["agreed"] == 3 and r.stats["conflict"] == 1 and r.stats["vetoed"] == 1
    assert r.stats["below_quorum"] == 1 and r.stats["voxels_voted"] == 6
    assert r.stats["per_class"]["cortex"] == {"votes": 9, "won": 2}
    assert r.conflict.tolist() == [False, True, False, False, False, False]
    assert r.vetoed.sum() == 1 and r.below_quorum.sum() == 1


def test_two_annotators_majority_means_agreement():
    assert M.vote(votes("cortex", "cortex")).candidate.tolist() == [cid("cortex")]
    r = M.vote(votes("cortex", "white_matter"))
    assert r.candidate.tolist() == [0] and r.status.tolist() == [M.STATUS_CONFLICT]
    assert M.vote(votes("cortex", 0)).status.tolist() == [M.STATUS_BELOW_QUORUM]


def test_ignore_veto_applies_before_the_quorum():
    r = M.vote(votes("ignore", 0, 0))
    assert r.candidate.tolist() == [L.IGNORE] and r.status.tolist() == [M.STATUS_VETO]
    r = M.vote(votes("ignore", "cortex", "cortex", "cortex"))
    assert r.candidate.tolist() == [L.IGNORE] and r.winner_votes.tolist() == [1]


@pytest.mark.parametrize(("row", "expected", "status"), [
    (("cortex", "ignore", "cortex"), "cortex", M.STATUS_AGREED),
    (("ignore", "ignore", "cortex"), "ignore", M.STATUS_AGREED),
    (("cortex", "ignore", 0), 0, M.STATUS_CONFLICT),
    (("ignore", 0, 0), 0, M.STATUS_BELOW_QUORUM),
])
def test_ignore_policy_vote_counts_ignore_as_a_class(row, expected, status):
    r = M.vote(votes(*row), task="regions", ignore_policy="vote")
    assert r.candidate.tolist() == [cid(expected)] and r.status.tolist() == [status]


def test_quorum():
    r = M.vote(votes("cortex", "cortex", 0), min_votes=3)
    assert r.candidate.tolist() == [0] and r.status.tolist() == [M.STATUS_BELOW_QUORUM]
    assert M.vote(votes("cortex", "cortex", "cortex"), min_votes=3).candidate.tolist() == [cid("cortex")]
    assert M.vote(votes("cortex", 0, 0), min_votes=1).candidate.tolist() == [cid("cortex")]
    assert M.vote(votes("cortex", "white_matter", 0), min_votes=1).status.tolist() == [M.STATUS_CONFLICT]


@pytest.mark.parametrize("threshold", [2 / 3, Fraction(2, 3)])
def test_threshold_two_thirds_needs_more_than_two_thirds(threshold):
    assert M.vote(votes("cortex", "cortex", "white_matter"), threshold=threshold).status.tolist() == [M.STATUS_CONFLICT]
    assert M.vote(votes("cortex", "cortex", "cortex"), threshold=threshold).candidate.tolist() == [cid("cortex")]
    r = M.vote(votes("cortex", "cortex", "cortex", "white_matter"), threshold=threshold)
    assert r.candidate.tolist() == [cid("cortex")]  # 3/4 > 2/3
    assert M.vote(votes("cortex", "cortex", 0), threshold=threshold).candidate.tolist() == [cid("cortex")]  # 2/2


def test_strict_majority_with_four_authors():
    assert M.vote(votes("cortex", "cortex", "white_matter", "white_matter")).status.tolist() == [M.STATUS_CONFLICT]
    assert M.vote(votes("cortex", "cortex", "white_matter", "unknown")).status.tolist() == [M.STATUS_CONFLICT]
    assert M.vote(votes("cortex", "cortex", "cortex", "white_matter")).candidate.tolist() == [cid("cortex")]


def test_weights_are_optional_and_do_not_change_the_quorum():
    row = votes("cortex", "white_matter", "white_matter")
    assert M.vote(row).candidate.tolist() == [cid("white_matter")]
    r = M.vote(row, weights=[3.0, 1.0, 1.0])
    assert r.candidate.tolist() == [cid("cortex")] and r.winner_votes.dtype == np.float32
    assert M.vote(row, weights=[2.0, 1.0, 1.0]).status.tolist() == [M.STATUS_CONFLICT]  # 2 of 4 is not a majority
    assert M.vote(votes("cortex", 0, 0), weights=[5.0, 1.0, 1.0]).status.tolist() == [M.STATUS_BELOW_QUORUM]


@pytest.mark.parametrize("kwargs", [
    {"threshold": 0.4}, {"threshold": 1.0}, {"threshold": float("nan")}, {"min_votes": 0}, {"min_votes": 1.5},
    {"ignore_policy": "drop"}, {"weights": [1.0, -1.0]}, {"weights": [1.0]},
])
def test_invalid_vote_parameters_are_refused(kwargs):
    with pytest.raises(M.MergeError):
        M.vote(votes("cortex", "cortex"), **kwargs)


def test_vote_refuses_classes_outside_the_task_and_mismatched_shapes():
    with pytest.raises(M.MergeError, match="not allowed"):
        M.vote(votes("layer_2", "cortex"), task="regions")
    with pytest.raises(M.MergeError, match="shapes"):
        M.vote([np.zeros(3, np.uint8), np.zeros(4, np.uint8)])
    with pytest.raises(M.MergeError):
        M.vote([])


def test_merge_params_validate_and_record_defaults():
    p = M.MergeParams()
    assert p.vote_record() == {"rule": "majority", "threshold": 0.5, "min_votes": 2, "ignore_policy": "veto"}
    assert p.to_dict()["iou_threshold"] == 0.5 and p.to_dict()["point_radius_factor"] == 0.5
    for bad in ({"threshold": 0.2}, {"iou_threshold": 0.0}, {"weights": {"a": 0}}, {"object_min_votes": 0},
                {"coverage_min_fraction": 1.5}, {"point_radius_um": -1.0}):
        with pytest.raises(M.MergeError):
            M.MergeParams(**bad)


# ------------------------------------------------------------------ erase means abstain


def box(z, y, x, nz=1, ny=4, nx=4):
    return (z, y, x), np.ones((nz, ny, nx), bool)


def stroke(author, seq, cls, where, mode="add", task="regions", **kw):
    off, m = where
    return M.Stroke(author, seq, task, cls, off, m, mode=mode, **kw)


def test_an_erase_is_an_abstention_never_a_background_vote():
    where = box(1, 2, 2)
    layers = M.replay_strokes([
        stroke("alice", 1, "background", where),
        stroke("alice", 2, "background", where, mode="subtract"),  # erase with background selected
        stroke("bob", 1, "background", where),
    ], VOL, date=DATE)
    assert not layers["alice"].label_sets["regions"].labels.data  # the erase left nothing
    res = M.merge_documents(layers, merged_by="dave", date=DATE)
    cand = res.doc.label_sets["regions__candidate"].labels.get()
    assert not cand.any()  # one background vote, below the quorum: an erase is not a second vote
    assert res.report["tasks"]["regions"]["stats"]["below_quorum"] == 16

    layers = M.replay_strokes([
        stroke("alice", 1, "cortex", where), stroke("alice", 2, "cortex", where, mode="subtract"),
        stroke("bob", 1, "cortex", where), stroke("carol", 1, "cortex", where),
    ], VOL, date=DATE)
    res = M.merge_documents(layers, merged_by="dave", date=DATE, params=M.MergeParams(threshold=2 / 3))
    cand = res.doc.label_sets["regions__candidate"].labels.get()
    assert (cand[1, 2:6, 2:6] == L.class_id("cortex")).all()  # 2 of 2 votes, not 2 of 3 against a background vote


@pytest.mark.parametrize("seed", range(5))
def test_subtract_strokes_never_produce_background(seed):
    """Random strokes that paint only foreground classes and erase with background selected: no background anywhere."""
    rng = np.random.default_rng(seed)
    strokes = []
    for a in ("a1", "a2", "a3"):
        for s in range(12):
            z, y, x = (int(rng.integers(0, n - 1)) for n in VOL.shape)
            m = rng.random((1, int(rng.integers(1, 5)), int(rng.integers(1, 5)))) < 0.8
            m = m[:, : VOL.shape[1] - y, : VOL.shape[2] - x]
            sub = rng.random() < 0.4
            strokes.append(stroke(a, s, "background" if sub else str(rng.choice(["cortex", "white_matter"])),
                                  ((z, y, x), m), mode="subtract" if sub else "add"))
    res = M.merge_documents(M.replay_strokes(strokes, VOL, date=DATE), merged_by="dave", date=DATE,
                            params=M.MergeParams(min_votes=1))
    cand = res.doc.label_sets["regions__candidate"].labels.get()
    assert cand.any()
    assert not (cand == L.BACKGROUND).any()


# ------------------------------------------------------------------ hierarchy (3.3)


def test_hierarchy_layer_2_against_layer_3_gives_cortex():
    a, b = votes("layer_2", "layer_3")
    assert M.vote([a, b], task="layers").status.tolist() == [M.STATUS_CONFLICT]
    r = M.vote([M.derive_labels(a, "layers", "regions"), M.derive_labels(b, "layers", "regions")], task="regions")
    assert r.candidate.tolist() == [L.class_id("cortex")]
    r = M.vote([M.derive_labels(a, "layers", "tissue"), M.derive_labels(b, "layers", "tissue")], task="tissue")
    assert r.candidate.tolist() == [L.class_id("tissue")]


def test_hierarchy_in_the_merged_document():
    where = box(0, 0, 0, 2, 4, 4)
    layers = M.replay_strokes([stroke("alice", 1, "layer_2", where, task="layers"),
                               stroke("bob", 1, "layer_3", where, task="layers")], VOL, date=DATE)
    res = M.merge_documents(layers, merged_by="dave", date=DATE)
    doc = res.doc
    assert not doc.label_sets["layers__candidate"].labels.data
    assert res.report["tasks"]["layers"]["stats"]["conflict"] == 32
    reg = doc.label_sets["regions__candidate"]
    assert (reg.labels.get()[0:2, 0:4, 0:4] == L.class_id("cortex")).all()
    assert (doc.label_sets["tissue__candidate"].labels.get()[0:2, 0:4, 0:4] == L.class_id("tissue")).all()
    for t in ("regions", "tissue"):
        rec = doc.provenance[res.candidate_prov[t]]
        assert rec.params["derived_task_from"] == "layers" and rec.source == "consensus"
        assert res.report["tasks"][t]["derived_task_from"] == "layers"
    assert "derived_task_from" not in doc.provenance[res.candidate_prov["layers"]].params
    assert "regions__alice" not in doc.label_sets  # derived tasks have no author sets


def test_derivation_table():
    lut = M.derivation_lut("layers", "regions")
    assert lut[L.class_id("layer_6")] == L.class_id("cortex")
    assert lut[L.class_id("white_matter")] == L.class_id("white_matter")
    assert lut[L.IGNORE] == L.IGNORE
    assert lut[L.BACKGROUND] == 0 and lut[L.UNKNOWN] == 0  # fine background / unknown say nothing coarse
    assert M.derivation_lut("regions", "tissue")[L.class_id("white_matter")] == L.class_id("tissue")
    assert M.implied_tasks("layers") == ["regions", "tissue"]
    assert M.implied_tasks("regions") == ["tissue"]
    assert M.implied_tasks("tissue") == [] and M.implied_tasks("cells") == []
    with pytest.raises(M.MergeError):
        M.derivation_lut("regions", "layers")  # coarse labels never imply fine ones
    with pytest.raises(M.MergeError):
        M.derivation_lut("cells", "tissue")


def test_a_coarse_task_with_its_own_inputs_is_voted_not_derived():
    where = box(0, 0, 0)
    layers = M.replay_strokes([
        stroke("alice", 1, "layer_2", where, task="layers"), stroke("bob", 1, "layer_2", where, task="layers"),
        stroke("alice", 2, "white_matter", where, task="regions"), stroke("bob", 2, "white_matter", where),
    ], VOL, date=DATE)
    res = M.merge_documents(layers, merged_by="dave", date=DATE)
    assert res.report["tasks"]["regions"]["derived_task_from"] is None
    assert res.doc.label_sets["regions__candidate"].labels.get()[0, 0, 0] == L.class_id("white_matter")
    assert res.report["tasks"]["tissue"]["derived_task_from"] == "regions"  # the nearest task with inputs
    res = M.merge_documents(layers, merged_by="dave", date=DATE, params=M.MergeParams(derive_hierarchy=False))
    assert "tissue__candidate" not in res.doc.label_sets


# ------------------------------------------------------------------ invariance (property tests over seeded inputs)


def random_strokes(rng, authors=("a1", "a2", "a3", "a4"), n=10):
    classes = ["background", "layer_1", "layer_2", "layer_3", "white_matter", "unknown", "ignore"]
    out = []
    for a in authors:
        for s in range(n):
            z, y, x = (int(rng.integers(0, k)) for k in VOL.shape)
            shp = (1, int(rng.integers(1, 6)), int(rng.integers(1, 6)))
            m = (rng.random(shp) < 0.85)[:, : VOL.shape[1] - y, : VOL.shape[2] - x]
            mode = "subtract" if rng.random() < 0.2 else "add"
            out.append(stroke(a, s, str(rng.choice(classes)), ((z, y, x), m), mode=mode, task="layers"))
    return out


@pytest.mark.parametrize("seed", range(6))
def test_candidate_is_invariant_to_stroke_arrival_order_and_author_order(seed):
    rng = np.random.default_rng(seed)
    strokes = random_strokes(rng)
    base_layers = M.replay_strokes(strokes, VOL, date=DATE)
    base = M.merge_documents(base_layers, merged_by="dave", date=DATE, doc_id="m")
    for _ in range(3):
        shuffled = [strokes[i] for i in rng.permutation(len(strokes))]
        layers = M.replay_strokes(shuffled, VOL, date=DATE)
        for a in base_layers:
            assert layers[a].content_hash() == base_layers[a].content_hash()
        order = list(rng.permutation(sorted(layers)))
        res = M.merge_documents([M.AuthorInput(a, layers[a]) for a in order], merged_by="dave", date=DATE, doc_id="m")
        assert res.doc.content_hash() == base.doc.content_hash()
        for t in ("layers", "regions", "tissue"):
            assert res.status[t].equals(base.status[t])
    # the vote itself, on dense arrays, ignores the order of its inputs
    arrs = [base.doc.label_sets[f"layers__{a}"].labels.get() for a in sorted(base_layers)]
    ref = M.vote(arrs, task="layers")
    perm = M.vote([arrs[i] for i in rng.permutation(len(arrs))], task="layers")
    assert np.array_equal(ref.candidate, perm.candidate) and np.array_equal(ref.status, perm.status)
    assert ref.stats == perm.stats


def test_reordering_one_authors_own_strokes_changes_their_layer():
    """Within one author the order is their own (clock, log, seq): later strokes overwrite earlier ones."""
    where = box(0, 0, 0)
    first = M.replay_strokes([stroke("alice", 1, "cortex", where), stroke("alice", 2, "white_matter", where)], VOL)
    second = M.replay_strokes([stroke("alice", 2, "cortex", where), stroke("alice", 1, "white_matter", where)], VOL)
    assert first["alice"].label_sets["regions"].labels.get()[0, 0, 0] == L.class_id("white_matter")
    assert second["alice"].label_sets["regions"].labels.get()[0, 0, 0] == L.class_id("cortex")
    third = M.replay_strokes([stroke("alice", 1, "cortex", where, clock=5), stroke("alice", 2, "white_matter", where)],
                             VOL)
    assert third["alice"].label_sets["regions"].labels.get()[0, 0, 0] == L.class_id("cortex")
