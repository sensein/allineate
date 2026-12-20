"""Synthetic nuclei generator, metrics, 2-D to 3-D linking and the detector plumbing (issue #157)."""
import os

import numpy as np
import pytest

from hwseg import cases as CS
from hwseg.synth import generator as G
from hwseg.synth import link as L
from hwseg.synth import metrics as MT
from hwseg.synth import priors as PR

SHAPE = (16, 48, 48)


@pytest.fixture(scope="module")
def priors():
    return PR.load()


def test_committed_priors_are_train_only_and_cover_the_stains(priors):
    assert priors["source"].endswith("train split only")
    assert set(G.STAINS) <= set(priors["stains"])
    for st in G.STAINS:
        assert G.grids(priors, st), st
        assert all(v[0][2] <= G.DOMAIN.max_voxel_um for v in G.grids(priors, st))
        assert 3.0 < G._prior(priors, st, "diameter_um", 0) < 20.0


@pytest.mark.parametrize("case", [None, "planes", "chunk", "stride_masked", "stride_compact", "single"])
def test_generate_is_deterministic(priors, case):
    a = G.generate(11, SHAPE, priors, "YO", case=case)
    b = G.generate(11, SHAPE, priors, "YO", case=case)
    assert np.array_equal(a["image"], b["image"]) and np.array_equal(a["inst"], b["inst"])
    assert a["meta"] == b["meta"]
    c = G.generate(12, SHAPE, priors, "YO", case=case)
    assert not np.array_equal(a["image"], c["image"])


@pytest.mark.parametrize("stain", G.STAINS)
def test_truth_matches_image(priors, stain):
    found = 0
    for seed in range(6):
        s = G.generate(seed, SHAPE, priors, stain, spacing_um=(2.4, 2.4, 2.4))
        inst = s["inst"]
        n = int(inst.max())
        assert inst.dtype == np.uint16
        ids = np.unique(inst)
        assert np.array_equal(ids, np.arange(n + 1)) or (n == 0 and np.array_equal(ids, [0]))   # compact, every id has voxels
        assert s["meta"]["n_instances"] == n
        assert not (inst > 0)[s["vessels"]].any() and not (inst > 0)[~s["tissue"]].any()
        assert (s["image"] > 0).all()                    # data never reach the no-data value
        if n >= 3:
            x = G.normalize(s)
            fg, bg = inst > 0, (inst == 0) & s["tissue"] & ~s["vessels"]
            assert x[fg].mean() > x[bg].mean()           # nuclei are brighter than the tissue around them
            found += 1
    assert found


def test_case_recipes(priors):
    s = G.generate(5, SHAPE, priors, "NN", case="planes")
    miss = [z for z in range(SHAPE[0]) if not s["observed"][z].any()]
    assert 1 <= len(miss) <= 2 and all((s["image"][z] == G.NO_DATA).all() for z in miss)
    assert str(s["meta"]["kept_planes"]).count(";") == SHAPE[0] - 1 - len(miss)
    s = G.generate(5, SHAPE, priors, "NN", case="chunk")
    box = CS._box(s["meta"]["gap_box"])
    assert (s["image"][box] == 0).all() and not s["observed"][box].any() and s["observed"].sum() > 0
    row, layout = G.random_case(np.random.default_rng(0), SHAPE[0], ("stride_compact",), stride=4)
    s = G.generate(5, SHAPE, priors, "NN", case=(row, layout))
    assert s["image"].shape == SHAPE and s["observed"].all()
    assert s["spacing_um"][0] == pytest.approx(4 * s["meta"]["grid_spacing_um"][0], rel=1e-4)
    row, layout = G.random_case(np.random.default_rng(0), SHAPE[0], ("stride_masked",), stride=8)
    s = G.generate(5, SHAPE, priors, "NN", case=(row, layout))
    assert s["observed"].any(axis=(1, 2)).sum() == 2 and s["image"].shape == SHAPE
    s = G.generate(5, SHAPE, priors, "NN", case="single")
    assert s["image"].shape == (1, *SHAPE[1:]) and s["inst"].shape == (1, *SHAPE[1:])


def test_p01_p99_come_from_the_whole_volume(priors):
    a = G.generate(7, SHAPE, priors, "YO")
    b = G.generate(7, SHAPE, priors, "YO", case=(dict(view_id="s", case="chunk", gap_kind="chunk",
                                                      gap_box="0:8;0:24;0:24",
                                                      kept_planes=";".join(map(str, range(16)))), "masked"))
    assert a["p01"] == b["p01"] and a["p99"] == b["p99"]


def test_match_counts():
    gt = np.zeros((1, 20, 20), np.uint16)
    gt[0, 2:6, 2:6], gt[0, 10:14, 10:14] = 1, 2
    m = MT.match(gt, gt)
    assert m["thresholds"]["0.5"]["f1"] == 1.0 and m["n_true"] == 2
    pr = np.zeros_like(gt)
    pr[0, 2:6, 3:7] = 5                                  # IoU 12/20 = 0.6 with object 1
    pr[0, 16:18, 16:18] = 9                              # a false positive
    m = MT.match(gt, pr)
    t5, t7 = m["thresholds"]["0.5"], m["thresholds"]["0.7"]
    assert (t5["tp"], t5["fp"], t5["fn"]) == (1, 1, 1) and (t7["tp"], t7["fp"], t7["fn"]) == (0, 2, 2)
    agg = MT.aggregate([m, MT.match(gt, gt)], groups=["a", "b"], n_boot=50, min_positives=1)
    assert agg["thresholds"]["0.5"]["tp"] == 3 and agg["n_true"] == 4 and agg["thresholds"]["0.5"]["f1"] == 0.75
    held = MT.aggregate([m, MT.match(gt, gt)], groups=["a", "b"])                  # 2 volumes < 30: withheld
    assert held["summary_withheld"] and held["thresholds"]["0.5"]["f1"] is None and held["thresholds"]["0.5"]["tp"] == 3


def test_link_merges_overlapping_plane_instances():
    p = np.zeros((3, 20, 20), np.uint32)
    p[0, 4:9, 4:9], p[1, 4:9, 5:10], p[2, 4:9, 4:9] = 1, 2, 3     # one nucleus over three planes
    p[1, 14:17, 14:17] = 4                                         # another on one plane
    lab = L.link(p)
    assert lab.max() == 2 and len(np.unique(lab[:, 4:9, 6])) == 1
    obs = np.ones(p.shape, bool)
    obs[1] = False                                                 # a missing plane is skipped, not a break
    p2 = p.copy()
    p2[1] = 0
    assert L.link(p2, observed=obs).max() == 1


def test_2d_unet_runs_per_plane():
    torch = pytest.importorskip("torch")
    from hwseg.train.model import UNet3D
    net2 = UNet3D(width=4, depth=3, heads=("nuclei",), strides=[[1, 2, 2]] * 2, kernel_z=1, norm="batch").eval()
    net3 = UNet3D(width=4, depth=3, heads=("nuclei",), patch=(16, 32, 32))
    assert sum(p.numel() for p in net2.parameters()) < sum(p.numel() for p in net3.parameters())
    x = torch.randn(1, 1, 3, 16, 16)
    with torch.no_grad():
        full = net2(x)["nuclei"]
        one = net2(x[:, :, 1:2])["nuclei"]
    assert torch.allclose(full[:, :, 1:2], one, atol=1e-5)      # planes do not see each other


def test_kernel_z_default_keeps_config_hashes():
    from hwseg.train import config as C
    base = ["model.name=unet3d", "data.dense=[tissue, nuclei]"]
    a = C.load_config(None, base)
    b = C.load_config(None, [*base, "model.kernel_z=3"])
    assert C.config_hash(a) == C.config_hash(b)
    assert "kernel_z" not in C.hashed_view(b)["model"]
    c = C.load_config(None, [*base, "model.kernel_z=1"])
    assert C.config_hash(a) != C.config_hash(c)


def test_synth_training_resumes_and_strips_on_export(tmp_path):
    pytest.importorskip("torch")
    from hwseg.synth import train as T
    ov = ["synth.shape=[4, 32, 32]", "model.width=4", "model.depth=3", "model.max_width=8", "train.batch_size=2",
          "train.num_workers=0", "train.log_every=1", "train.ckpt_every=1", "train.amp=none",
          f"run.root={tmp_path}", "run.name=r"]
    cfg = T.load(None, ov + ["train.steps=2"])
    assert T.train(cfg, log=lambda *_: None) == 0
    assert (tmp_path / "r" / "DONE.json").exists() and (tmp_path / "r" / "config.yaml").exists()
    s1, s2 = T.SynthNuclei(cfg).sample(3), T.SynthNuclei(cfg).sample(3)
    assert all(np.array_equal(s1[k], s2[k]) for k in s1)
    if os.environ.get("HWSEG_REQUIRE_ONNX") != "1":
        pytest.importorskip("onnxruntime")
    import getpass

    from hwseg.synth import export as X
    rep = X.export(tmp_path / "r", tmp_path / "onnx", "tiny")
    assert rep["parity_ok"] and rep["stripped"]["outputs_bit_identical_after_strip"]
    for f in ("tiny.onnx", "tiny.fp16.onnx"):
        data = (tmp_path / "onnx" / f).read_bytes()
        for needle in {os.getcwd(), os.path.expanduser("~"), getpass.getuser(), str(tmp_path)}:
            if len(needle) >= 4:
                assert needle.encode() not in data, (f, needle)
