"""Field-of-view structure visibility (issue #158): label set, scale rules, manifests, synthetic truth, models,
per-label evaluation and the ONNX export."""
import json
import math
import os

import numpy as np
import pytest

from hwseg import snapshot as S
from hwseg.fov import evaluate as EV
from hwseg.fov import labels as LB
from hwseg.fov import manifest as MF
from hwseg.fov import synth as SY

# OLS4 (EBI) labels of the terms, checked 2026-12-20 against UBERON 2026-11-05 and CL 2026-11-13
OLS_LABELS = {"UBERON:0000955": "brain", "UBERON:0001869": "cerebral hemisphere", "UBERON:0002298": "brainstem",
              "UBERON:0002037": "cerebellum", "UBERON:0000956": "cerebral cortex", "UBERON:0002316": "white matter",
              "UBERON:0002435": "striatum", "UBERON:0002301": "layer of neocortex", "CL:0000000": "cell",
              "UBERON:0001981": "blood vessel"}


def test_label_set_groups_terms_and_records():
    assert LB.IDS == ("whole_brain", "hemisphere", "brainstem", "cerebellum", "cortex", "white_matter", "striatum",
                      "laminae", "cells", "vessels", "background")
    assert {lab.group for lab in LB.LABELS} == set(LB.GROUPS)
    for lab in LB.LABELS:
        rec = lab.label_record()
        if lab.id == "background":
            assert lab.term is None and rec == {"source": "text", "text": "nothing / background"}
            continue
        assert OLS_LABELS[lab.term] == lab.text
        assert rec["iri"] == "http://purl.obolibrary.org/obo/" + lab.term.replace(":", "_")
        assert rec["version"] == LB.ONTOLOGY_RELEASES[rec["ontology"]]
        assert lab.max_um_per_px > 0 and lab.min_fov_um >= 0


def test_label_records_pass_the_annotation_schema():
    from hwseg import labels as L
    for lab in LB.LABELS:
        assert L._validate_label(lab.label_record(), lab.id) == []


def test_viewer_json_matches_the_python_table():
    with open(LB.JSON_PATH) as f:
        assert json.load(f) == json.loads(json.dumps(LB.rules_dict()))


@pytest.mark.parametrize("p,fov,want", [
    (2.9, 312, {"cells", "vessels", "background"}),
    (11.6, 1250, {"cortex", "white_matter", "laminae", "vessels", "background"}),
    (46.0, 5000, {"cortex", "white_matter", "striatum", "laminae", "background"}),
    (185.0, 20000, {"brainstem", "cerebellum", "cortex", "white_matter", "background"}),
    (1500.0, 190000, {"whole_brain", "background"}),
])
def test_scale_rules_at_bank_like_scales(p, fov, want):
    assert {k for k, v in zip(LB.IDS, LB.scale_vector(p, fov)) if v} == want


def test_pixel_and_fov_of_a_view():
    assert LB.pixel_um(3.46, 2.44) == pytest.approx(math.sqrt(3.46 * 2.44))
    assert LB.fov_um(3.46, 2.44) == pytest.approx(128 * 2.44)


def test_committed_views_manifest_is_a_rebuild_and_keeps_held_out_splits():
    rows = MF.build_views()
    committed = MF.read_csv_gz(MF.VIEWS)
    assert len(rows) == len(committed) == 3234
    split = S.load_split()
    bank = {r["view_id"]: r for r in S.read_manifest_csv_gz(os.path.join(MF.BANK, "manifest.csv.gz"))}
    for r, c in zip(rows, committed):
        assert {k: MF._fmt(v) for k, v in r.items()} == c
        assert c["split"] == S.split_of(bank[c["view_id"]], split)
    assert {c["split"] for c in committed} == {"train", "heldout_subject", "heldout_slab"}
    assert {c["donor"] for c in committed if c["split"] == "heldout_subject"} == {"SChmi53"}


def test_weak_labels_follow_scale_strata_and_stain():
    base = dict(voxel_y_um="3.46", voxel_x_um="2.44", stain="YO", tissue_flags="cortex|vessels")
    y, src = MF.weak_labels(base)
    assert y["cells"] == 1 and y["vessels"] == 1 and src["cortex"] == "scale" and y["cortex"] == 0
    y, src = MF.weak_labels(dict(base, voxel_y_um="13.8", voxel_x_um="9.78"))
    assert y["cortex"] == 1 and y["laminae"] == 1 and y["white_matter"] is None and y["cells"] == 0
    y, _ = MF.weak_labels(dict(base, tissue_flags="empty"))
    assert y["background"] == 1 and y["cells"] == 0
    y, src = MF.weak_labels(dict(base, voxel_y_um="221", voxel_x_um="156"))
    assert y["brainstem"] is None and src["brainstem"] == "metadata" and y["whole_brain"] == 0


def test_synthetic_views_are_deterministic_and_truth_obeys_scale_rules():
    a, b = SY.coarse_view(17), SY.coarse_view(17)
    assert np.array_equal(a["image"], b["image"]) and a["labels"] == b["labels"]
    assert a["image"].shape == (128, 128)
    for s in range(40):
        v = SY.coarse_view(s)
        p = v["params"]["um_per_px"]
        for k, y in v["labels"].items():
            if y:
                assert LB.scale_visible(k, p, 128 * p), (s, k)
        assert not (v["labels"]["background"] and v["labels"]["cortex"])


def test_whole_brain_view_contains_the_brain():
    sc = SY.Scene("brain", np.random.default_rng(0))
    code = np.ones((256, 256), np.uint8)
    lab, _ = SY.truth_coarse(sc, code, 0.0, -20.0, 1600.0)
    assert lab["whole_brain"] == 1 and lab["hemisphere"] == 0      # hemisphere: 1600 um/px is above its 1000 limit
    lab, _ = SY.truth_coarse(sc, code, 80.0, -20.0, 900.0)
    assert lab["whole_brain"] == 0


def test_committed_synthetic_manifest_matches_a_sample_render():
    if not os.path.exists(MF.SYNTH):
        pytest.skip("synthetic manifest not built")
    rows = MF.read_csv_gz(MF.SYNTH)
    assert {r["split"] for r in rows} == set(MF.SYNTH_SPLITS)
    tr = {int(r["seed"]) for r in rows if r["split"] == "synth_train"}
    te = {int(r["seed"]) for r in rows if r["split"] == "synth_test"}
    assert not tr & te
    coarse = [r for r in rows if r["kind"] == "coarse"]
    for r in coarse[:: max(1, len(coarse) // 12)]:
        v = SY.coarse_view(int(r["seed"]))
        assert {k: str(v["labels"][k]) for k in LB.IDS} == {k: r[f"y_{k}"] for k in LB.IDS}, r["seed"]


def test_label_report_withholds_thin_labels_and_names_the_kind():
    rng = np.random.default_rng(0)
    y = np.r_[np.ones(10), np.zeros(90), np.full(5, np.nan)]
    p = np.clip(y + rng.normal(0, 0.3, len(y)), 0, 1)
    g = np.repeat(np.arange(21), 5)
    r = EV.label_report(y, np.nan_to_num(p), 0.5, g, "acquisition", "pseudo")
    assert r["n"] == 100 and r["positives"] == 10 and r["kind"] == "consistency_not_accuracy"
    assert r["withheld"] and r["mcc"] is None and r["f1"] is not None and r["pr_auc_floor"] == pytest.approx(0.1)
    y2 = np.r_[np.ones(40), np.zeros(60)]
    r = EV.label_report(y2, np.clip(y2 + rng.normal(0, 0.3, 100), 0, 1), 0.5, np.repeat(np.arange(20), 5), "specimen",
                        "synthetic", n_boot=50)
    assert r["kind"] == "accuracy" and not r["withheld"] and r["mcc"] > 0.5 and r["ci95"]["unit"] == "specimen"


class _Scored:
    """A fit's pool probabilities that record which items they are scored on (to check group separation)."""

    def __init__(self, probs, tr, log):
        self.probs, self.tr, self.log = probs, np.asarray(tr), log

    def __getitem__(self, key):
        te = key[0] if isinstance(key, tuple) else key
        self.log.append((self.tr, np.atleast_1d(np.arange(len(self.probs))[te])))
        return self.probs[key]


def test_nested_thresholds_choose_cutoffs_on_inner_groups_only():
    rng = np.random.default_rng(1)
    n = 240
    g = np.repeat(np.arange(24), 10)
    Y = (rng.random((n, len(LB.IDS))) < 0.4).astype(np.float32)
    Y[rng.random(Y.shape) < 0.1] = np.nan
    noisy = np.clip(np.nan_to_num(Y) * 0.6 + rng.normal(0.2, 0.15, Y.shape), 0, 1)
    seen, scored = [], []

    def fit_predict(tr):
        seen.append(set(np.unique(g[tr])))
        return {"pool": _Scored(noisy, tr, scored)}
    sel, oof = EV.nested_thresholds(EV.PredCache(fit_predict), Y, g, outer_k=4, inner_k=3)
    sel = sel["all"]
    assert all(sel[k]["status"] == "ok" and sel[k]["objective"]["metric"] == "mcc" for k in LB.IDS)
    assert all(float(sel[k]["final_choice"]) in EV.THRESHOLDS for k in LB.IDS)
    assert sorted(np.concatenate([te for te, _, _ in oof.values()]).tolist()) == list(range(n))
    assert len(seen) <= 4 * 3 + 4 + 1
    # every score (inner folds, outer folds, out-of-fold predictions) is on groups its fit never trained on
    assert scored and all(not set(g[tr]) & set(g[te]) for tr, te in scored)
    # each outer fold's held-out groups are exactly its out-of-fold items' groups, and the fit that predicts them
    # never trained on them
    for k in LB.IDS:
        for fold in sel[k]["folds"]:
            held = {int(x) for x in fold["test_groups"]}
            assert held == {int(x) for x in np.unique(g[oof[fold["fold"]][0]])}
    assert any(not ({int(x) for x in np.unique(g[te])} & {int(x) for x in np.unique(g[tr])}) for tr, te in scored)


def test_nested_thresholds_per_domain_score_each_domain_on_its_own_items():
    rng = np.random.default_rng(2)
    n = 300
    g = np.repeat(np.arange(30), 10)
    dom = np.where(g % 2 == 0, "bank", "synthetic")
    Y = (rng.random((n, len(LB.IDS))) < 0.5).astype(np.float32)
    j_bg = LB.IDS.index("background")
    Y[dom == "bank", j_bg] = np.nan                       # a label the bank has no values for
    Y[dom == "bank", LB.IDS.index("whole_brain")] = 0     # and one it knows only negatives of (no cutoff can be scored)
    # bank probabilities sit low, synthetic high: pooled selection would pick one cutoff for both
    probs = np.where((dom == "bank")[:, None], 0.05 + 0.3 * np.nan_to_num(Y), 0.6 + 0.3 * np.nan_to_num(Y))
    probs = np.clip(probs + rng.normal(0, 0.02, probs.shape), 0, 1)
    sel, oof = EV.nested_thresholds(EV.PredCache(lambda tr: {"pool": probs}), Y, g, outer_k=4, inner_k=3,
                                    domains=dom)
    assert set(sel) == {"bank", "synthetic"}
    assert sel["bank"]["background"]["status"] == "no labels"
    assert sel["bank"]["whole_brain"]["status"] == "no labels" and sel["synthetic"]["whole_brain"]["status"] == "ok"
    assert float(sel["bank"]["cortex"]["final_choice"]) < 0.5 < float(sel["synthetic"]["cortex"]["final_choice"])
    assert all(set(cut) == {"bank", "synthetic"} and cut["bank"]["background"] == 0.5 for _, _, cut in oof.values())


def test_training_pool_excludes_held_out_splits():
    pytest.importorskip("torch")
    from hwseg.fov import experiment as XE
    split = np.array(["train", "heldout_subject", "synth_train", "heldout_slab", "synth_test", "train"])
    pool = XE.pool_indices(split)
    assert pool.tolist() == [0, 2, 5]
    assert not set(split[pool]) & {"heldout_subject", "heldout_slab", "synth_test"}
    assert set(XE.POOL_SPLITS).isdisjoint(XE.EXTERNAL)
    assert set(XE.EXTERNAL) == {"heldout_subject", "heldout_slab", "synth_test"}
    # the committed manifests name exactly these splits, so nothing else can slip into the pool
    names = {r["split"] for r in MF.read_csv_gz(MF.VIEWS)} | {r["split"] for r in MF.read_csv_gz(MF.SYNTH)}
    assert names == set(XE.POOL_SPLITS) | set(XE.EXTERNAL)


def test_cnn_masked_loss_and_onnx_parity(tmp_path):
    torch = pytest.importorskip("torch")
    from hwseg.fov import models as MO
    net = MO.FovCNN().eval()
    x, lp = torch.zeros(2, 1, 128, 128), torch.zeros(2, 1)
    assert net(x, lp).shape == (2, len(LB.IDS))
    y = torch.tensor([[1.0] + [float("nan")] * 10, [0.0] * 11])
    loss = MO.masked_bce(net(x, lp), y)
    assert torch.isfinite(loss)
    assert MO.scale_rule_probs([2.9], [312])[0, LB.IDS.index("cells")] == 1
    need = os.environ.get("HWSEG_REQUIRE_ONNX") == "1"
    try:
        import onnx  # noqa: F401
        import onnxruntime  # noqa: F401
    except ImportError:
        if need:
            raise
        pytest.skip("onnx / onnxruntime not installed")
    from hwseg.fov import export as XP
    rec = XP.export(net, tmp_path / "fov.onnx", {k: 0.5 for k in LB.IDS})
    assert rec["parity"]["max_abs_diff"] < 1e-4 and rec["parity"]["decision_agreement"] == 1.0
    raw = (tmp_path / "fov.onnx").read_bytes()
    assert b"/home/" not in raw and b"site-packages" not in raw
