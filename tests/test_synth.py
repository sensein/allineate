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
    one = np.zeros_like(gt)                              # two predictions over one truth: only one can match
    one[0, 2:6, 2:5], one[0, 2:6, 4:7] = 1, 2
    t1 = MT.match(gt[:, :, :10], one[:, :, :10])["thresholds"]["0.3"]
    assert (t1["tp"], t1["fp"], t1["fn"]) == (1, 1, 0)
    # at 0.1 the weak pair (IoU 0.2) counts too; at 0.5 only the strong one
    g2 = np.zeros((1, 1, 10), np.uint16)
    g2[0, 0, 0:4], g2[0, 0, 4:6] = 1, 2
    p2 = np.zeros_like(g2)
    p2[0, 0, 1:5], p2[0, 0, 5:9] = 1, 2                   # IoU(1,1)=0.6, IoU(2,1)=0.2, IoU(2,2)=0.2
    t01 = MT.match(g2, p2)["thresholds"]["0.1"]
    assert (t01["tp"], t01["fp"], t01["fn"]) == (2, 0, 0)
    t05 = MT.match(g2, p2)["thresholds"]["0.5"]
    assert (t05["tp"], t05["fp"], t05["fn"]) == (1, 1, 1)
    held = MT.aggregate([m, MT.match(gt, gt)], groups=["a", "b"])                  # 2 volumes < 30: withheld
    assert held["summary_withheld"] and held["thresholds"]["0.5"]["f1"] is None and held["thresholds"]["0.5"]["tp"] == 3


def test_link_merges_overlapping_plane_instances():
    p = np.zeros((3, 20, 20), np.uint32)
    p[0, 4:9, 4:9], p[1, 4:9, 5:10], p[2, 4:9, 4:9] = 1, 2, 3     # one nucleus over three planes
    p[1, 14:17, 14:17] = 4                                         # another on one plane
    lab = L.link(p)
    assert lab.max() == 2 and len(np.unique(lab[:, 4:9, 6])) == 1
    c = np.zeros((2, 20, 20), np.uint32)                          # two instances compete for one partner
    c[0, 4:9, 2:7], c[0, 4:9, 8:13] = 1, 2
    c[1, 4:9, 3:11] = 3                                            # overlaps 1 (IoU 4/9) more than 2 (IoU 3/10)
    lab2 = L.link(c)
    assert lab2.max() == 2 and lab2[1, 6, 5] == lab2[0, 6, 4] and lab2[0, 6, 10] != lab2[1, 6, 5]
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


def test_synth_training_resume_matches_uninterrupted_run_and_export_strips(tmp_path):
    torch = pytest.importorskip("torch")
    from hwseg.synth import train as T
    ov = ["synth.shape=[4, 32, 32]", "model.width=4", "model.depth=3", "model.max_width=8", "train.batch_size=2",
          "train.num_workers=0", "train.log_every=1", "train.ckpt_every=2", "train.keep_ckpts=3", "train.amp=none",
          "train.steps=3", f"run.root={tmp_path}"]
    quiet = lambda *_: None                                                  # noqa: E731
    a = T.load(None, [*ov, "run.name=a"])                                   # uninterrupted
    assert T.train(a, log=quiet) == 0
    b = T.load(None, [*ov, "run.name=b"])                                   # stopped after step 1, then resumed
    (tmp_path / "b").mkdir()
    (tmp_path / "b" / "STOP").touch()
    assert T.train(b, log=quiet) == 3
    assert [p.name for p in (tmp_path / "b" / "checkpoints").glob("ckpt-*.pt")] == ["ckpt-0000001.pt"]
    assert not (tmp_path / "b" / "DONE.json").exists()
    assert T.train(b, log=quiet) == 0
    sa, sb = (torch.load(tmp_path / r / "checkpoints" / "ckpt-0000003.pt", weights_only=True) for r in "ab")
    assert sa["step"] == sb["step"] == 3
    for k, v in sa["model"].items():
        assert torch.equal(v, sb["model"][k]), k
    s1, s2 = T.SynthNuclei(a).sample(3), T.SynthNuclei(a).sample(3)
    assert all(np.array_equal(s1[k], s2[k]) for k in s1)
    if os.environ.get("HWSEG_REQUIRE_ONNX") != "1":
        pytest.importorskip("onnxruntime")
    import getpass

    from hwseg.synth import export as X
    rep = X.export(tmp_path / "a", tmp_path / "onnx", "tiny")
    assert rep["parity_ok"] and rep["stripped"]["outputs_bit_identical_after_strip"]
    for f in ("tiny.onnx", "tiny.fp16.onnx"):
        data = (tmp_path / "onnx" / f).read_bytes()
        for needle in {os.getcwd(), os.path.expanduser("~"), getpass.getuser(), str(tmp_path)}:
            if len(needle) >= 4:
                assert needle.encode() not in data, (f, needle)


def test_seed_ranges_never_overlap():
    from hwseg.synth import evaluate as EV
    from hwseg.synth import train as T
    held = range(*T.HELD_OUT_SEEDS)
    for per_cell in (1, 14, EV.MAX_PER_CELL):
        for base in (EV.VAL_SEED_BASE, EV.EVAL_SEED_BASE):
            seeds = [s for s, _, _ in EV.volume_seeds(base, per_cell)]
            assert min(seeds) >= base and max(seeds) < base + 1_000_000 and all(s in held for s in seeds)
    with pytest.raises(ValueError):
        EV.volume_seeds(EV.EVAL_SEED_BASE, EV.MAX_PER_CELL + 1)
    refused = 0
    for seed in range(0, 400):
        for steps, bs in ((6000, 16), (100, 2), (50_000, 32)):
            ov = [f"seed={seed}", f"train.steps={steps}", f"train.batch_size={bs}"]
            try:
                cfg = T.load(None, ov)
            except ValueError:
                refused += 1
                continue
            lo, hi = T.train_seed_range(cfg)
            assert hi <= T.HELD_OUT_SEEDS[0] or lo >= T.HELD_OUT_SEEDS[1], (seed, steps, bs)
    assert refused > 0
    assert T.load("train/synth/configs/det3d.yaml") and T.load("train/synth/configs/det2d.yaml")
    with pytest.raises(ValueError):
        T.load(None, ["seed=-1"])


def test_strip_provenance_cleans_subgraphs_and_keeps_attributes(tmp_path):
    onnx = pytest.importorskip("onnx")
    from onnx import TensorProto, helper, numpy_helper

    from hwseg.train.export import strip_provenance
    trace = "File " + "/".join(["", "ho" + "me", "someone", "project", "model.py"]) + ", line 1"   # a build path
    w = numpy_helper.from_array(np.ones((1, 1, 3, 3), np.float32), "w")
    w.doc_string = trace
    conv = helper.make_node("Conv", ["x", "w"], ["y"], kernel_shape=[3, 3], pads=[1, 1, 1, 1], strides=[1, 1],
                            doc_string=trace)
    p = conv.metadata_props.add()
    p.key, p.value = "pkg.torch.onnx.stack_trace", trace

    def branch(name):
        n = helper.make_node("Identity", ["y"], [f"{name}_out"], doc_string=trace)
        g = helper.make_graph([n], name, [], [helper.make_tensor_value_info(f"{name}_out", TensorProto.FLOAT, None)])
        g.doc_string = trace
        return g
    cond = helper.make_node("Constant", [], ["c"], value=helper.make_tensor("c", TensorProto.BOOL, [], [True]))
    iff = helper.make_node("If", ["c"], ["z"], then_branch=branch("then"), else_branch=branch("else"),
                           doc_string=trace)
    fnode = helper.make_node("Identity", ["a"], ["b"], doc_string=trace)
    func = helper.make_function("local", "F", ["a"], ["b"], [fnode], [helper.make_opsetid("", 18)])
    func.doc_string = trace
    call = helper.make_node("F", ["z"], ["out"], domain="local")
    graph = helper.make_graph([conv, cond, iff, call], "g",
                              [helper.make_tensor_value_info("x", TensorProto.FLOAT, [1, 1, 8, 8])],
                              [helper.make_tensor_value_info("out", TensorProto.FLOAT, None)], [w])
    graph.doc_string = trace
    m = helper.make_model(graph, functions=[func], opset_imports=[helper.make_opsetid("", 18),
                                                                  helper.make_opsetid("local", 1)])
    m.doc_string = trace
    keep = m.metadata_props.add()
    keep.key, keep.value = "hwseg.model", "tiny"
    path = tmp_path / "m.onnx"
    onnx.save(m, str(path))
    before = onnx.load(str(path))
    n = strip_provenance(path)
    after = onnx.load(str(path))
    assert n >= 10 and trace.encode() not in path.read_bytes()
    assert [(a.name, a.ints) for a in after.graph.node[0].attribute] == \
        [(a.name, a.ints) for a in before.graph.node[0].attribute]                  # Conv attributes untouched
    assert np.array_equal(numpy_helper.to_array(after.graph.initializer[0]), np.ones((1, 1, 3, 3), np.float32))
    for g in (a.g for a in after.graph.node[2].attribute):
        assert g.doc_string == "" and g.node[0].doc_string == "" and g.node[0].op_type == "Identity"
    assert after.functions[0].doc_string == "" and after.functions[0].node[0].doc_string == ""
    assert [(q.key, q.value) for q in after.metadata_props] == [("hwseg.model", "tiny")]


def test_prior_filter_tests_each_grid_not_the_level_cell():
    """A level cell that mixes a fine grid with a coarse one contributes only its fine grid (the YO size-prior fix);
    without per-grid statistics, a mixed cell is left out entirely."""
    def q(m, n):
        return dict(median=m, n=n)
    pri = {"stains": {"YO": {
        "0": dict(voxel_um=[[2.4, 3.5, 2.4]], diameter_um=q(7.0, 100),
                  grids={"a": dict(voxel_um=[2.4, 3.5, 2.4], diameter_um=q(7.0, 100), instances=100),
                         "t": dict(voxel_um=[0.34, 0.48, 0.34], diameter_um=q(2.0, 5), instances=2)}),
        "1": dict(voxel_um=[[0.67, 0.95, 0.67], [4.9, 6.9, 4.9]], diameter_um=q(9.0, 1000),
                  grids={"f": dict(voxel_um=[0.67, 0.95, 0.67], diameter_um=q(6.0, 100), instances=100),
                         "c": dict(voxel_um=[4.9, 6.9, 4.9], diameter_um=q(9.5, 900), instances=900)})}}}
    assert G._prior(pri, "YO", "diameter_um", 0) == pytest.approx(6.5)
    for c in pri["stains"]["YO"].values():
        c.pop("grids")
    assert G._prior(pri, "YO", "diameter_um", 0) == pytest.approx(7.0)


def test_committed_priors_have_grid_statistics(priors):
    yo = priors["stains"]["YO"]
    assert any("grids" in c for c in yo.values())
    for c in yo.values():
        for g in c.get("grids", {}).values():
            assert any(np.allclose(g["voxel_um"], v) for v in c["voxel_um"])
    assert G._prior(priors, "YO", "diameter_um", 0) < 8.0       # no longer pulled up by 4x level 1


def test_contrast_floor_separates_faint_nuclei(priors):
    seen = 0
    for seed in range(4):
        s = G.generate(seed, SHAPE, priors, "NN", spacing_um=(2.4, 2.4, 2.4))
        m = s["meta"]
        assert not ((s["inst"] > 0) & s["faint"]).any()           # faint voxels are never truth
        assert m["nuclei_visible"] == m["n_instances"] == int(s["inst"].max())
        assert m["nuclei_visible"] + m["nuclei_faint"] == m["nuclei"]
        seen += m["nuclei_faint"] > 0
        off = G.generate(seed, SHAPE, priors, "NN", spacing_um=(2.4, 2.4, 2.4),
                         domain=G.Domain(cnr_floor=0.0))
        assert not off["faint"].any() and off["meta"]["n_instances"] == m["nuclei"]
        assert np.array_equal(off["image"], s["image"])           # the floor changes the truth, not the image
    assert seen


def test_visibility_ranks_contrast():
    rng = np.random.default_rng(0)
    inst = np.zeros((8, 32, 32), np.uint16)
    inst[3:6, 4:9, 4:9] = 1
    inst[3:6, 20:25, 20:25] = 2
    lin = np.full(inst.shape, 100.0, np.float32)
    lin[inst == 1] = 300.0                                       # bright
    lin[inst == 2] = 102.0                                       # barely above the background
    cnr = G.visibility(lin, inst, np.ones(inst.shape, bool), (2.0, 2.0, 2.0), 1.0, 1.0, 1.0, 8.0)
    assert cnr[0] > 3.0 > cnr[1]
    del rng


def test_match_ignores_predictions_on_faint_nuclei():
    gt = np.zeros((1, 20, 20), np.uint16)
    gt[0, 2:6, 2:6] = 1
    faint = np.zeros(gt.shape, bool)
    faint[0, 12:16, 12:16] = True
    pred = np.zeros_like(gt)
    pred[0, 2:6, 2:6] = 1
    pred[0, 12:16, 12:16] = 2                                    # on a faint nucleus: neither hit nor false positive
    assert MT.match(gt, pred)["thresholds"]["0.5"]["fp"] == 1
    r = MT.match(gt, pred, ignore=faint)["thresholds"]["0.5"]
    assert (r["tp"], r["fp"], r["fn"]) == (1, 0, 0)


def test_public_metrics():
    from hwseg.synth import public as PB
    gt = np.zeros((4, 20, 20), np.uint16)
    gt[1:3, 2:6, 2:6] = 1
    gt[1:3, 12:16, 12:16] = 2
    pred = np.zeros_like(gt)
    pred[1:3, 2:6, 2:6] = 1
    pred[1:3, 8:10, 8:10] = 2                                    # a false positive
    score = np.zeros(gt.shape, np.float32)
    score[pred == 1], score[pred == 2] = 0.9, 0.6
    s, tp = PB.ap_records(gt, pred, score)
    assert list(tp[np.argsort(-s)]) == [True, False]
    assert PB.average_precision(s, tp, 2) == pytest.approx(0.5)
    d = PB.match_distance(gt, pred, (1.0, 1.0, 1.0), 2.0)
    assert (d["tp"], d["fp"], d["fn"]) == (1, 1, 1)
    x = np.arange(10, dtype=np.float32)[:, None, None] * np.ones((1, 2, 2), np.float32)
    b = PB.block_mean0(x, 4)
    assert b.shape == (3, 2, 2) and b[0, 0, 0] == pytest.approx(1.5) and b[2, 0, 0] == pytest.approx(8.5)
    assert PB.repeat0(np.arange(3)[:, None, None], 4, 10).shape == (10, 1, 1)


def test_public_evaluate_plumbing(monkeypatch):
    """Zero-shot and leave-one-volume-out rows from stub networks that predict a block-averaged copy of the truth:
    near-perfect scores on the native grid, thresholds chosen on the other volumes only."""
    from hwseg.synth import evaluate as EV
    from hwseg.synth import public as PB
    data = []
    for k in range(3):
        lab = np.zeros((24, 24, 24), np.uint16)
        for j, (z, y, x) in enumerate([(5, 5, 5), (12, 18, 6), (18, 8, 17 - k)], start=1):   # apart, never touching
            lab[z - 2:z + 2, y - 2:y + 2, x - 2:x + 2] = j
        lab = G.relabel(lab)
        img = (200 + 800 * (lab > 0)).astype(np.uint16)
        data.append((f"v{k}", img, lab))

    def fake_predict(net, x, sp, device):
        fg = (x > 0.5).astype(np.float32)
        from scipy.ndimage import distance_transform_edt
        d = distance_transform_edt(fg)
        return fg, (d / max(d.max(), 1)).astype(np.float32)
    monkeypatch.setattr(EV, "load_nets", lambda runs, device: {"det3d": None, "det2d": None})
    monkeypatch.setattr(EV, "predict", fake_predict)
    params = {"r": {"det3d": {"fg_thr": 0.5, "seed_thr": 0.4}, "det2d_link": {"fg_thr": 0.5, "seed_thr": 0.4}}}
    rep = PB.evaluate({"r": ("a", "b")}, data, (2.0, 2.0, 2.0), None, params, factors=(1, 2), log=lambda *_: None)
    assert rep["n_volumes"] == 3 and rep["kind"] == "accuracy"
    for m in ("det3d", "det2d_link"):
        z = rep["runs"]["r"][m]["zero-shot"]
        lo = rep["runs"]["r"][m]["leave-one-volume-out"]
        assert z["params"]["factor"] == PB.ZERO_SHOT_FACTOR
        assert set(lo["params"]) == {"v0", "v1", "v2"}
        assert lo["instances"]["thresholds"]["0.1"]["f1"] > 0.9
        assert lo["centroid"]["f1"] > 0.9 and lo["ap_iou50"] is not None


def test_view_stats_match_the_browser_golden():
    """The Python view normalization gives the browser's recorded p01 / p99 (parity golden, also checked in TS)."""
    import json
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(os.path.join(root, "packages/runtime/test/golden/view-stats.json")) as f:
        cases = json.load(f)["viewStats"]
    assert len(cases) >= 5
    for name, c in cases.items():
        st = G.view_stats(np.asarray(c["values"], np.float32))
        if c["stats"] is None:
            assert st is None, name
            continue
        assert abs(st[0] - c["stats"]["center"]) <= 1.5e-4, name
        assert abs(max(st[1] - st[0], G.VIEW_MIN_RANGE) - c["stats"]["scale"]) <= 1.5e-4, name


def test_view_input_uses_only_voxels_with_data(priors):
    """Evaluation input = the browser's: percentiles over the voxels with data, not the whole volume before removal."""
    s = G.generate(7, SHAPE, priors, "YO", case=(dict(view_id="s", case="chunk", gap_kind="chunk",
                                                      gap_box="0:8;0:24;0:24",
                                                      kept_planes=";".join(map(str, range(16)))), "masked"))
    img = s["image"]
    assert (img[~s["observed"]] == 0).all()
    p01, p99 = np.percentile(img[s["observed"]].astype(np.float64), [1, 99])
    want = (img - p01) / max(p99 - p01, 0.5)
    assert np.allclose(G.view_input(img), want, atol=1e-5)
    assert not np.allclose(G.view_input(img), G.normalize(s), atol=1e-3)     # training's p01 / p99 saw removed voxels
    assert np.array_equal(G.view_input(np.zeros((2, 4, 4), np.float32)), np.zeros((2, 4, 4), np.float32))


def test_tiled_predict_normalizes_each_tile_by_itself(monkeypatch):
    """Browser tiling: every voxel comes from exactly one tile core, and each tile sees its own read box normalized."""
    from hwseg.synth import evaluate as EV
    from hwseg.synth import public as PB
    rng = np.random.default_rng(0)
    v = rng.uniform(4, 8, (20, 130, 100)).astype(np.float32)
    v[:, :40] += 3.0                                    # a bright band: tiles differ in their percentiles
    seen = []

    def ident(net, x, sp, device):
        seen.append(x.shape)
        return x.copy(), x.copy()
    monkeypatch.setattr(EV, "predict", ident)
    fg, _ = PB.tiled_predict(None, v, (2.0, 2.0, 2.0), None, PB.TILE_HALO["det3d"])
    assert len(seen) == 3 * 2 * 2 and max(s[1] for s in seen) == 96 + 16
    # the tile with core [9:18, 96:130, 0:96] reads [5:20, 80:130, 0:100]
    want = G.view_input(v[5:20, 80:130, 0:100])[4:13, 16:50, 0:96]
    assert np.allclose(fg[9:18, 96:130, 0:96], want, atol=1e-6)
    assert not np.allclose(fg, G.view_input(v), atol=1e-2)
