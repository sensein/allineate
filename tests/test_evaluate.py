"""Evaluation harness (issue #16) on synthetic volumes with known answers and on the committed public sample
(bank-manifests/v1/public-sample.npz). CPU only, no network, no bank shards."""
import math

import numpy as np
import pytest

from hwseg.evaluate import consistency as K
from hwseg.evaluate import models as M
from hwseg.evaluate import views as V


def syn_stacks(n=4, levels=(0, 1, 2), edge=-100.0, **kw):
    out = []
    for s in range(n):
        out += V.synthetic_stack(levels=levels, seed=s, subject=f"syn{s}", center_um=(1000.0, 5000.0 + 3000 * s, 5000.0),
                                 edge_offset_um=edge, **kw)
    return out


class SceneOracle:
    """A model that marks the voxel holding each true blob centre of the synthetic scene. It needs the view's origin,
    which the model interface does not pass, so tests hand it over through a lookup by voxel size."""

    def __init__(self, views, density=20000.0):
        self.by_sp = {tuple(round(s, 4) for s in v.voxel_um): v for v in views}
        self.density = density

    def __call__(self, vol, sp):
        v = self.by_sp[tuple(round(s, 4) for s in sp)]
        o, d, n = (np.asarray(x, float) for x in (v.origin_um, v.voxel_um, vol.shape))
        seed = int(v.meta["subject"][3:])
        pts = V._scene_blobs(o, o + n * d, self.density, seed)
        pts = pts[pts[:, 2] >= v.meta["edge_x_um"]]
        lab = np.zeros(vol.shape, np.int32)
        idx = np.floor((pts - o) / d).astype(int)
        lab[tuple(idx.T)] = 1
        return lab


# ------------------------------------------------------------------------------------------------ views


def test_common_region_maps_the_same_physical_box():
    a, b = V.synthetic_stack(levels=(0, 1), seed=0)
    ra, rb = V.common_region(a, b)
    assert [s.stop - s.start for s in ra] == [16, 128, 128]          # the finer view lies inside the coarser one
    assert [s.stop - s.start for s in rb] == [8, 64, 64]
    lo_a = np.asarray(a.origin_um) + [s.start * d for s, d in zip(ra, a.voxel_um)]
    lo_b = np.asarray(b.origin_um) + [s.start * d for s, d in zip(rb, b.voxel_um)]
    assert np.allclose(lo_a, lo_b, atol=max(b.voxel_um))


def test_public_sample_loads_as_21_complete_zoom_stacks():
    vs = V.load_public_sample()
    assert len(vs) == 147 and all(v.volume.shape == (1, 128, 128) and v.volume.dtype == np.float32 for v in vs)
    st = V.zoom_stacks(vs)
    assert len(st) == 21 and all(list(s["levels"]) == list(range(7)) for s in st)
    a, b = st[0]["levels"][0], st[0]["levels"][1]
    assert np.allclose(a.meta["center_x_um"], b.meta["center_x_um"])
    ra, rb = V.common_region(a, b)                                     # planes: z taken whole, y / x intersected
    assert rb[1].stop - rb[1].start == pytest.approx(64, abs=2) and ra[2].stop - ra[2].start == 128
    assert {v.group("acquisition") for v in vs}.__len__() == 3


# ------------------------------------------------------------------------------------------------ models


def test_eval_model_normalises_every_output_kind():
    vol = np.ones((2, 4, 4), np.float32)
    dense_p = M.EvalModel(lambda v, sp: np.stack([1 - v * 0.2, v * 0.2]), ["background", "tissue"]).predict(vol, (1, 1, 1))
    assert dense_p.kind == "dense" and dense_p.labels.max() == 0 and dense_p.proba.shape == (2, 2, 4, 4)
    dense_l = M.EvalModel(lambda v, sp: np.ones(v.shape, np.int64), ["background", "tissue"]).predict(vol, (1, 1, 1))
    assert dense_l.kind == "dense" and dense_l.labels.min() == 1
    view = M.EvalModel(lambda v, sp: np.array([0.2, 0.7, 0.1]), ["a", "b", "empty"]).predict(vol, (1, 1, 1))
    assert view.kind == "view" and int(view.labels) == 1
    m = M.EvalModel(lambda v, sp: np.zeros((3, 3)), ["background", "tissue"])
    with pytest.raises(ValueError, match="does not fit"):
        m.predict(vol, (1, 1, 1))
    with pytest.raises(ValueError, match="integer labels"):
        M.EvalModel(lambda v, sp: v, ["background", "tissue"]).predict(vol, (1, 1, 1))
    assert M.EvalModel(lambda v, sp: 0, ["background", "cortex", "empty"]).foreground == ["cortex"]


# ------------------------------------------------------------------------------------------------ 1. scale


def test_scale_consistency_passes_scale_aware_and_flags_voxel_scale_models():
    vs = syn_stacks(levels=(0, 1))
    for v in vs:
        v.meta["edge_x_um"] = 5000.0 - 100.0
    stacks = V.zoom_stacks(vs)
    oracle = M.EvalModel(SceneOracle(vs), ["background", "nucleus_soma"], name="oracle", object_classes=["nucleus_soma"])
    good = K.scale_consistency(K.Runner(oracle), stacks, n_boot=200)
    assert good["status"] == "ok" and good["kind"] == "consistency" and good["n_stacks"] == 4
    p = good["pairs"]["0-1"]
    assert abs(p["density_log2_ratio"]["nucleus_soma"]["est"]) < 0.25    # same objects per mm^3 at both levels
    assert p["in_range"]["est"] == 1.0
    bad = K.scale_consistency(K.Runner(M.voxel_blobs()), stacks, n_boot=200)["pairs"]["0-1"]
    assert bad["density_log2_ratio"]["nucleus_soma"]["est"] < -0.8          # a fixed voxel scale loses objects
    assert bad["in_range"]["est"] < 0.5


def test_scale_consistency_regions_iou_and_fractions():
    stacks = V.zoom_stacks(syn_stacks(levels=(0, 1, 2), edge=-100.0))
    r = K.scale_consistency(K.Runner(M.otsu_tissue()), stacks, n_boot=200)
    for key in ("0-1", "1-2", "0-2"):
        assert r["pairs"][key]["iou"]["tissue"]["est"] > 0.95
        assert r["pairs"][key]["abs_fraction_diff"]["tissue"]["est"] < 0.05
    assert r["adjacent"]["n"] == 8 and r["adjacent"]["n_clusters"] == 4
    ci = r["pairs"]["0-1"]["log2_ratio"]
    assert ci["lo"] <= ci["est"] <= ci["hi"]


def test_scale_consistency_view_classifier_same_centre_same_answer():
    stacks = V.zoom_stacks(syn_stacks(n=2, levels=(0, 1, 2)))
    flip = M.EvalModel(lambda v, sp: np.array([1.0, 0.0]) if sp[2] < 3 else np.array([0.0, 1.0]), ["cortex", "empty"])
    r = K.scale_consistency(K.Runner(flip), stacks, n_boot=100)
    assert r["pairs"]["1-2"]["same_top"]["est"] == 1.0 and r["pairs"]["0-1"]["same_top"]["est"] == 0.0
    assert r["pairs"]["0-1"]["tv"]["est"] == pytest.approx(1.0)


def test_scale_consistency_on_public_sample_runs_every_level():
    vs = V.load_public_sample()
    r = K.scale_consistency(K.Runner(M.otsu_tissue()), V.zoom_stacks(vs), n_boot=100)
    assert r["status"] == "ok" and r["n_stacks"] == 21
    assert set(r["pairs"]) >= {f"{a}-{a + 1}" for a in range(6)}
    assert all(math.isfinite(row["iou"]["tissue"]) for row in r["rows"])


# ------------------------------------------------------------------------------------------------ 2. contrast


def fixed_threshold(t=5.0):
    """A model with an absolute log-intensity threshold: not contrast invariant (negative control)."""
    return M.EvalModel(lambda v, sp: ((v > t) & (v > 0)).astype(np.int32), ["background", "tissue"], name="fixed")


def test_contrast_consistency_separates_invariant_and_fixed_threshold_models():
    vs = syn_stacks(n=3, levels=(0, 1))
    good = K.contrast_consistency(K.Runner(M.otsu_tissue()), vs, n_boot=100)
    assert good["status"] == "ok" and set(good["transforms"]) == {"gain x0.25", "gain x4", "gamma 0.5", "gamma 2",
                                                                    "logc 0.5", "logc 2", "noise x2", "noise x4"}
    for name in ("gain x0.25", "gain x4", "gamma 2", "logc 2"):
        assert good["transforms"][name]["iou"]["tissue"]["est"] > 0.95, name
        assert good["transforms"][name]["in_range"]["est"] == 1.0
    bad = K.contrast_consistency(K.Runner(fixed_threshold()), vs, names=["gain x0.25", "gain x4"], n_boot=100)
    assert bad["transforms"]["gain x0.25"]["gate_iou_min"] < 0.5        # tissue drops below the fixed threshold
    assert bad["transforms"]["gain x0.25"]["share_iou_ok"]["est"] == 0.0


def test_transforms_keep_no_data_and_are_monotone():
    from hwseg.evaluate import transforms as T
    rng = np.random.default_rng(0)
    v = (3.0 + rng.random((2, 32, 32))).astype(np.float32)
    v[:, :, :4] = 0
    for name in list(T.INTENSITY) + list(T.NOISE):
        t = T.apply(name, v, seed=1)
        assert t.shape == v.shape and np.all(t[:, :, :4] == 0) and np.all(t[:, :, 4:] > 0), name
        if name in T.INTENSITY:                                         # monotone (up to uint16 quantisation)
            a, b = v[:, :, 4:].ravel(), t[:, :, 4:].ravel()
            o = np.argsort(a)
            assert np.all(np.diff(b[o]) >= -1e-6), name
    e = T.empties(v)
    assert set(e) == {"zeros", "flat", "dark", "saturated"} and not e["zeros"].any()
    assert np.ptp(e["flat"][:, :, 4:]) == 0


# ------------------------------------------------------------------------------------------------ 3. empty views


def test_empty_behavior_flags_a_model_that_always_finds_something():
    vs = syn_stacks(n=2, levels=(0,))
    ok = K.empty_behavior(K.Runner(M.log_blobs()), vs, kinds=("zeros", "flat"), n_boot=50)
    assert ok["status"] == "ok" and ok["worst_synthetic_fg"] <= 0.001
    bad = K.empty_behavior(K.Runner(M.constant()), vs, n_boot=50)
    assert bad["worst_synthetic_fg"] == 1.0 and bad["empties"]["zeros"]["share_over"]["est"] == 1.0


def test_empty_behavior_uses_the_real_empty_stratum_of_the_public_sample():
    vs = V.load_public_sample()
    r = K.empty_behavior(K.Runner(M.otsu_tissue()), vs, kinds=("zeros",), n_boot=50, max_views=10)
    real = r["empties"]["stratum:empty"]
    assert real["n"] == 21 and 0.0 <= real["fg"]["est"] <= 1.0          # 3 stains x 7 levels of the 'empty' stratum


# ------------------------------------------------------------------------------------------------ 4. references


def test_reference_agreement_is_labelled_consistency_and_matches_itself():
    vs = syn_stacks(n=2, levels=(0, 1))
    run = K.Runner(M.otsu_tissue())
    r = K.reference_agreement(run, [K.Runner(M.otsu_tissue()), K.Runner(fixed_threshold(7.5))], vs, n_boot=50)
    assert r["kind"] == "consistency" and "not accuracy" in r["note"]
    same = r["references"]["otsu-tissue"]
    assert same["fg_dice"]["est"] == 1.0 and same["fg_kappa"]["est"] == 1.0 and same["class_pairs"] == [["tissue", "tissue"]]
    assert r["references"]["fixed"]["fg_dice"]["est"] < 0.5


def test_reference_agreement_objects_against_the_scene():
    vs = syn_stacks(n=2, levels=(0,))
    for v in vs:
        v.meta["edge_x_um"] = 5000.0 - 100.0
    oracle = M.EvalModel(SceneOracle(vs), ["background", "nucleus_soma"], name="oracle", object_classes=["nucleus_soma"])
    r = K.reference_agreement(K.Runner(M.voxel_blobs()), [K.Runner(oracle)], vs, n_boot=50)
    ob = r["references"]["oracle"]["objects"]["nucleus_soma~nucleus_soma"]
    assert ob["f1"]["est"] is not None and ob["log2_count_ratio"]["est"] is not None


def test_strata_agreement_reuses_the_train_metrics_report():
    vs = V.load_public_sample()
    const = M.EvalModel(lambda v, sp: np.eye(7)[0], list(__import__("hwseg.snapshot").snapshot.TISSUES), name="c")
    r = K.strata_agreement(K.Runner(const), vs, n_boot=50)
    assert r["status"] == "ok" and r["n"] == 147 and r["kind"] == "consistency"
    assert r["report"]["balanced_accuracy"] == pytest.approx(1 / 7)    # a constant answer is at chance
    assert r["report"]["per_class"]["cortex"]["recall"] == 1.0


# ------------------------------------------------------------------------------------------------ 5. accuracy


def soft_tissue(t=5.0, k=3.0):
    def fn(v, sp):
        p = 1.0 / (1.0 + np.exp(-(v - t) * k))
        p[v <= 0] = 0.0
        return np.stack([1 - p, p]).astype(np.float32)
    return M.EvalModel(fn, ["background", "tissue"], name="soft-tissue")


def truth_docs(views, source="human", cls="cortex"):
    """Label documents on synthetic views: tissue right of the edge (as cortex), background left, a band unlabelled
    and a strip marked ignore."""
    from hwseg import labels as L
    docs = []
    for v in views:
        doc = L.LabelDocument(L.VolumeRef(shape=v.volume.shape, voxel_size_um=v.voxel_um, snapshot_id=v.id))
        kw = dict(annotator="a1") if source == "human" else dict(tool="cellpose")
        pid = doc.add_provenance(source, date="2026-12-16", **kw)
        doc.add_label_set("regions", "regions", (16, 64, 64))
        x = v.origin_um[2] + (np.arange(v.volume.shape[2]) + 0.5) * v.voxel_um[2]
        edge = int(np.searchsorted(x, v.meta["edge_x_um"]))
        full = (slice(0, v.volume.shape[0]), slice(0, v.volume.shape[1]))
        doc.paint("regions", full + (slice(0, max(edge - 3, 0)),), "background", pid)
        doc.paint("regions", full + (slice(edge + 3, v.volume.shape[2]),), cls, pid)
        doc.paint("regions", (slice(0, 1), slice(0, 8), slice(0, v.volume.shape[2])), "ignore", pid)
        docs.append(doc)
    return docs


def acc_views(n_donors=6, split="gold"):
    vs = []
    for s in range(n_donors):
        for v in V.synthetic_stack(levels=(0, 1), seed=s, subject=f"don{s}", center_um=(1000.0, 5000.0 + 3000 * s, 5000.0),
                                   edge_offset_um=60.0 * (s - 2)):
            v.meta.update(edge_x_um=5000.0 + 60.0 * (s - 2), split=split)
            vs.append(v)
    return vs


def test_truth_must_be_human_and_maps_through_the_hierarchy():
    from hwseg import labels as L
    from hwseg.evaluate import accuracy as A
    vs = acc_views(2)
    by = {v.id: v for v in vs}
    with pytest.raises(L.SchemaError):
        A.truth_from_documents(truth_docs(vs[:1], source="pseudo"), by, "regions")
    items = A.truth_from_documents(truth_docs(vs), by, "regions")
    lut = A.class_lut(soft_tissue())
    assert lut[L.class_id("cortex")] == 1 and lut[L.class_id("layer_3")] == 1 and lut[L.BACKGROUND] == 0
    assert all(int((it.truth == L.IGNORE).sum()) == 0 for it in items)  # ignore is never evaluated


def test_accuracy_report_with_nested_grouped_cv_cutoffs():
    from hwseg.evaluate import accuracy as A
    vs = acc_views(6)
    items = A.truth_from_documents(truth_docs(vs), {v.id: v for v in vs}, "regions")
    r = A.accuracy(soft_tissue(), items, n_boot=50, outer_k=3, inner_k=2)
    s = r["splits"]["gold"]
    assert r["kind"] == "accuracy" and s["ci_unit"] == "donor" and s["n_clusters"] == 6
    rep = s["report"]
    assert rep["balanced_accuracy"] > 0.95 and rep["mcc"] > 0.9 and set(rep["per_class"]) == {"background", "tissue"}
    assert 0 < rep["prevalence"]["tissue"] < 1 and rep["per_class"]["tissue"]["pr_auc"] > 0.95
    ci = s["ci"]["metrics"]["balanced_accuracy"]
    assert ci["lo"] <= ci["est"] <= ci["hi"]
    cut = s["cutoffs"]["tissue"]
    assert cut["status"] == "ok" and cut["outer_folds"] == 3 and len(cut["folds"]) == 3
    assert all(set(f["test_groups"]).isdisjoint(set(g["test_groups"])) for f in cut["folds"] for g in cut["folds"] if f is not g)
    assert cut["held_out_pooled"]["mcc"] > 0.9


def test_accuracy_applies_cutoffs_tuned_on_a_separate_set():
    from hwseg.evaluate import accuracy as A
    tune_v, gold_v = acc_views(4, "tune"), acc_views(2, "gold")
    for v in gold_v:
        v.id = v.id.replace("don", "gold")
        v.meta["subject"] = v.meta["donor"] = v.meta["donor"].replace("don", "gold")
    tune = A.truth_from_documents(truth_docs(tune_v), {v.id: v for v in tune_v}, "regions", split="tune")
    gold = A.truth_from_documents(truth_docs(gold_v), {v.id: v for v in gold_v}, "regions")
    r = A.accuracy(soft_tissue(), gold, tune_items=tune, n_boot=20, outer_k=4, inner_k=3)
    assert r["tuning"]["cutoffs"]["tissue"]["status"] == "ok"
    c = r["splits"]["gold"]["cutoffs"]["tissue"]
    assert c["cutoff"] == r["tuning"]["cutoffs"]["tissue"]["final_cutoff"] and c["metrics"]["mcc"] > 0.9


def test_nested_cutoff_finds_the_separating_threshold_and_needs_three_groups():
    from hwseg.evaluate import accuracy as A
    rng = np.random.default_rng(0)
    grid = np.round(np.linspace(0.02, 0.98, 49), 4)
    counts, groups = [], []
    for g in range(6):
        y = rng.random(400) < 0.2
        s = np.where(y, rng.uniform(0.6, 1.0, 400), rng.uniform(0.0, 0.45, 400))
        counts.append(A.binary_counts(s, y, grid))
        groups.append(f"s{g}")
    r = A.nested_cutoff(counts, groups, grid, "mcc", outer_k=3, inner_k=2)
    assert 0.45 <= r["final_cutoff"] <= 0.6 and r["held_out_pooled"]["mcc"] == pytest.approx(1.0)
    assert A.nested_cutoff(counts[:2], groups[:2], grid)["status"] == "not run"


def test_accuracy_without_annotations_is_reported_as_not_run():
    from hwseg.evaluate import accuracy as A
    r = A.accuracy(soft_tissue(), [])
    assert r["status"] == "not run" and "no annotations" in r["reason"]


def test_bootstrap_shortcuts_match_the_train_metrics_definitions():
    from hwseg.evaluate import accuracy as A
    from hwseg.train import metrics as TM
    rng = np.random.default_rng(3)
    y = rng.integers(0, 4, 5000)
    y[y == 3] = 2                                                     # class 3 absent from the truth
    p = rng.dirichlet(np.ones(4), 5000)
    p[np.arange(5000), y] += rng.random(5000)
    p /= p.sum(1, keepdims=True)
    ref = TM.classification_report(y, p.argmax(1), p, names=list("abcd"))
    got = A.cm_metrics(TM.confusion(y, p.argmax(1), 4))
    for k in ("balanced_accuracy", "macro_f1", "mcc"):
        assert got[k] == pytest.approx(ref[k], abs=1e-12), k
    hp, hn = A.score_histograms(y, p)
    for c in range(3):
        assert A.ap_from_histograms(hp[c], hn[c]) == pytest.approx(ref["per_class"]["abc"[c]]["pr_auc"], abs=0.01)
