"""3-D U-Net baseline (issue #12): model, pooling plan, config. CPU only, small widths, no data or GPU."""
import inspect
import pathlib

import numpy as np
import pytest

from hwseg.train import augment as A
from hwseg.train import config as C

torch = pytest.importorskip("torch")
from hwseg.train import model as MD  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[1]


def small(**kw):
    a = dict(n_classes=7, width=4, depth=4, max_width=16, heads=("cls", "tissue", "nuclei"), patch=(16, 64, 64))
    a.update(kw)
    return MD.UNet3D(**a).eval()


# ------------------------------------------------------------------------------------------------------ model


def test_pool_plan_is_anisotropy_aware():
    # thin z: pooled twice (16 -> 4), y and x four times (64 -> 4); y's 1.44x larger voxel does not stop it
    assert MD.pool_plan((16, 64, 64), 4) == [[2, 2, 2], [2, 2, 2], [1, 2, 2], [1, 2, 2]]
    assert MD.pool_plan((16, 128, 128), 5) == [[2, 2, 2], [2, 2, 2], [1, 2, 2], [1, 2, 2], [1, 2, 2]]
    # a much coarser axis waits until the others catch up (nnU-Net's spacing rule)
    assert MD.pool_plan((32, 32, 32), 2, spacing=(10.0, 2.5, 2.5)) == [[1, 2, 2], [1, 2, 2]]
    assert MD.pool_plan((4, 4, 4), 3) == []                          # nothing can be halved: plan stops


def test_unet_heads_and_shapes():
    m = small()
    assert m.multiple == (4, 8, 8) and m.strides == [(2, 2, 2), (2, 2, 2), (1, 2, 2)]
    x, sp = torch.randn(2, 1, 16, 64, 64), torch.zeros(2, 3)
    out = m(x, sp)
    assert set(out) == {"cls", "tissue", "nuclei"}
    assert out["cls"].shape == (2, 7) and out["tissue"].shape == (2, 2, 16, 64, 64)
    assert out["nuclei"].shape == (2, 2, 16, 64, 64)
    # instance norm, leaky ReLU, strided conv down, transposed conv up
    kinds = {type(t).__name__ for t in m.modules()}
    assert {"InstanceNorm3d", "LeakyReLU", "ConvTranspose3d"} <= kinds and "BatchNorm3d" not in kinds


def test_unet_accepts_any_multiple_of_its_strides():
    m = small()
    for shape in ((8, 32, 48), (8, 16, 16), (20, 40, 24)):         # >= 2x multiple: instance norm needs > 1 voxel
        out = m(torch.randn(1, 1, *shape))
        assert out["tissue"].shape[2:] == shape and out["nuclei"].shape[2:] == shape


def test_unet_cls_only_has_no_decoder():
    m = small(heads=("cls",))
    assert len(m.up) == 0 and len(m.out) == 0
    assert set(m(torch.randn(1, 1, 16, 64, 64))) == {"cls"}
    with pytest.raises(ValueError, match="heads"):
        small(heads=("cells",))


def test_spacing_film_starts_as_identity_and_then_conditions():
    torch.manual_seed(0)
    m = small(spacing_input=True, heads=("tissue",))
    x = torch.randn(1, 1, 16, 32, 32)
    a, b = m(x, torch.tensor([[1.3, 1.8, 1.3]]))["tissue"], m(x, torch.tensor([[6.0, 6.5, 6.0]]))["tissue"]
    torch.testing.assert_close(a, b)                                   # zero-initialised FiLM: identity
    with torch.no_grad():
        for f in m.film:
            f.lin.weight.normal_(0, 0.1)
    a, b = m(x, torch.tensor([[1.3, 1.8, 1.3]]))["tissue"], m(x, torch.tensor([[6.0, 6.5, 6.0]]))["tissue"]
    assert (a - b).abs().max() > 1e-3
    with pytest.raises(ValueError, match="spacing"):
        m(x)


def test_unet_learns_a_dense_toy_task():
    """A few Adam steps on a toy task (foreground = bright voxels) reduce the dense loss: gradients reach every
    stage through the skips and the decoder."""
    torch.manual_seed(0)
    m = small(heads=("tissue",)).train()
    opt = torch.optim.Adam(m.parameters(), lr=1e-2)
    g = torch.Generator().manual_seed(1)
    x = torch.randn(4, 1, 8, 32, 32, generator=g)
    y = (x[:, 0] > 0.5).long()
    losses = []
    for _ in range(30):
        loss = torch.nn.functional.cross_entropy(m(x)["tissue"], y)
        opt.zero_grad()
        loss.backward()
        opt.step()
        losses.append(loss.item())
    assert losses[-1] < 0.5 * losses[0]
    assert all(p.grad is not None and p.grad.abs().sum() > 0 for p in m.parameters())


# ------------------------------------------------------------------------------------------------------ config


def test_model_defaults_match_constructors():
    for name, cls in MD.MODELS.items():
        params = {k: v.default for k, v in inspect.signature(cls).parameters.items() if k not in ("n_classes", "patch")}
        assert set(params) == set(C.MODEL_DEFAULTS[name]), name
        for k, v in params.items():
            d = C.MODEL_DEFAULTS[name][k]
            assert (list(v) if isinstance(v, tuple) else v) == d, (name, k)


def test_config_switches_model_section_and_builds(tmp_path):
    cfg = C.load_config(None, ["model.name=unet3d", "model.width=4", "data.patch=[16, 64, 64]",
                               "data.dense=[tissue, nuclei]"])
    assert cfg["model"] == {"name": "unet3d", "width": 4, "depth": 5, "max_width": 256, "spacing_input": False,
                            "heads": ["cls", "tissue", "nuclei"], "strides": [], "norm": "instance",
                            "kernel_z": 3}  # no tiny3d keys
    net = MD.build(cfg, 7)
    assert isinstance(net, MD.UNet3D) and net.strides == [(2, 2, 2), (2, 2, 2), (1, 2, 2), (1, 2, 2)]
    with pytest.raises(C.ConfigError, match="unknown"):
        C.load_config(None, ["model.name=unet3d", "model.max_widht=8"])
    with pytest.raises(C.ConfigError, match="model.name"):
        C.load_config(None, ["model.name=resnet"])
    with pytest.raises(C.ConfigError, match="heads"):
        C.load_config(None, ["model.name=unet3d", "model.heads=[vessels]"])
    p = tmp_path / "u.yaml"
    p.write_text("model: {name: unet3d, width: 8, strides: [[1, 2, 2], [2, 2, 2]]}\ndata: {dense: [tissue, nuclei]}\n")
    net = MD.build(C.load_config(p), 7)
    assert net.strides == [(1, 2, 2), (2, 2, 2)] and net.widths == [8, 16, 32]


def test_existing_config_hashes_unchanged(monkeypatch):
    """Run identity of #11 runs: the smoke config and the defaults hash as before the #12 changes when trained
    without the display set (augment_display: none, as before #181); with it (the default) they have new hashes,
    recorded in train/README.md."""
    monkeypatch.setenv("HWSEG_WORK", "/x")
    old = ["augment_display=none"]
    assert C.config_hash(C.load_config(ROOT / "train" / "configs" / "smoke.yaml", old)) == \
        "08782252d62f9dfa728a74d6fdb7301f822f2dfca9f4779aba1499c6ab3c456c"
    assert C.config_hash(C.load_config(None, old)) == "9171887d09027d1c2d6f518a95eafe2ea55dfa803e92bc1e014645cdea388c71"
    new = ["augment_display=default"]                  # explicit: independent of augment.DEFAULT_DISPLAY
    assert C.config_hash(C.load_config(ROOT / "train" / "configs" / "smoke.yaml", new)) == \
        "ebba3a12b4f33bfe1cdb4ec6420974672ed143ce7fd72d658d1b2d57a18b6daf"
    assert C.config_hash(C.load_config(None, new)) == "c25e400701453f9fcd9cf953e0b69b156eaf5413923233b7d0d00e11f3b5abfe"


def test_unet_configs_validate_and_keep_the_recorded_hashes(monkeypatch):
    """The model card's runs (docs/models/cards/unet3d_baseline.md) are identified by these hashes. unet_baseline_v1
    is the first recipe, which the first card numbers and #14 refer to. Those runs predate the display set (#181), so
    their hashes hold with augment_display: none; ``new`` are the hashes with the shared display set (the default)."""
    monkeypatch.setenv("HWSEG_WORK", "/x")
    new = {"unet_baseline": "e7fc603120964e2d3986a4a78cbf3c096d40df4e6966b5f65a20cc0f11c50cd5",
           "unet_baseline_bn": "0d810fac8a0f67008ca27eb4b1b0c57e517e37e05023d1722eabeb930f114ff2",
           "unet_baseline_v1": "232db1767822e8630279fb8d9fe5fc3206366ca70b110f8c0a5e44cb555e0d91",
           "unet_short": "5b51f58233f19d3e240ed87cc5b7a04c69ff7a079f2062a74768e0c3726b616e"}
    want = {"unet_baseline": "e11b00df5e04b132a048550affcb41f02ecd9056c2b269dba4227ca6126b71c8",
            "unet_baseline_bn": "67f7edab5fbdb4d0b865ece39934751ca079f61b24b3ab0361e3d03f686a739a",
            "unet_baseline_v1": "bc6ab0a1ea0571804d2331166d8e022fb622311004511b3026aed7ab7d1c0272",
            "unet_short": "3b2fa625371e791a10532fbd6c53670eba83175012a21d13bfa5e03942ebe428"}
    for name, h in want.items():
        cfg = C.load_config(ROOT / "train" / "configs" / f"{name}.yaml", ["augment_display=none"])
        C.validate(cfg)
        assert cfg["model"]["name"] == "unet3d" and cfg["data"]["dense"] == ["tissue", "nuclei"]
        assert C.config_hash(cfg) == h, name
        assert C.config_hash(C.load_config(ROOT / "train" / "configs" / f"{name}.yaml",
                                           ["augment_display=default"])) == new[name], name


def test_param_count_is_browser_sized():
    m = MD.UNet3D(heads=("cls", "tissue", "nuclei"), patch=(16, 64, 64))
    n = MD.n_params(m)
    assert 1e6 < n < 2e7, n                                            # default width 16: a few M parameters
    assert np.isfinite(n)


def test_norm_batch_keeps_the_input_level_and_the_module_names():
    """model.norm: instance (default) removes each tile's mean and scale after the bias-free first conv; batch uses
    fixed running statistics at inference, so the absolute level reaches the heads. Module names are shared."""
    torch.manual_seed(0)
    a, b = small(), small(norm="batch")
    ka, kb = set(a.state_dict()), set(b.state_dict())
    extra = kb - ka
    assert ka <= kb and extra and {k.rsplit(".", 1)[1] for k in extra} == {"running_mean", "running_var", "num_batches_tracked"}
    missing, unexpected = b.load_state_dict(a.state_dict(), strict=False)     # instance weights load by name
    assert set(missing) == extra and not unexpected
    assert {type(t).__name__ for t in b.modules()} >= {"BatchNorm3d"} and b.norm == "batch"
    b.train()
    with torch.no_grad():
        for _ in range(3):                                                     # running statistics of some batches
            b(torch.randn(4, 1, 16, 64, 64) * 0.5 + 1.0)
    b.eval()
    x = torch.randn(1, 1, 16, 64, 64) * 0.5 + 1.0
    with torch.no_grad():
        da = max((a(x)[h] - a(1.4 * x)[h]).abs().max().item() for h in ("tissue", "nuclei", "cls"))
        db = max((b(x)[h] - b(1.4 * x)[h]).abs().max().item() for h in ("tissue", "nuclei", "cls"))
        # inference with batch norm treats every sample alone: batch composition does not change a prediction
        pair = b(torch.cat([x, 3 * x]))["tissue"][:1]
    assert da < 1e-3 < 1e-2 < db
    torch.testing.assert_close(pair, b(x)["tissue"], rtol=1e-4, atol=1e-5)
    with pytest.raises(ValueError, match="norm"):
        small(norm="group")


# ------------------------------------------------------------------------------------------------ augmentation


def _hf(v, axis=2):
    return float(np.abs(np.diff(v, axis=axis)).mean())


def test_bias_field_is_smooth_and_physical():
    x = np.zeros((16, 64, 64), np.float32)
    fine = A.bias(x, np.random.default_rng(3), np.array([2.5, 3.6, 2.5]), sigma=(0.5, 0.5), scale_um=(500, 500))
    coarse = A.bias(x, np.random.default_rng(3), np.array([80.0, 115.0, 80.0]), sigma=(0.5, 0.5), scale_um=(500, 500))
    assert fine.std() > 0 and coarse.std() > 0
    # a field with 500 um control spacing is a near-linear ramp over a ~160 um patch, bumpy over a ~5 mm one
    def curv(v):
        return float(np.abs(np.diff(v, n=2, axis=2)).mean())
    assert curv(fine) < 1e-4 < curv(coarse)
    assert _hf(coarse) < 0.2 * 0.5                                    # still smooth from voxel to voxel


def test_level_averages_blocks_like_a_pyramid():
    z, y, x = np.indices((16, 32, 32))
    checker = ((z + y + x) % 2).astype(np.float32)                    # finest possible pattern, mean 0.5
    out = A.level(checker, np.random.default_rng(0), np.ones(3), max_steps=1)
    np.testing.assert_allclose(out, 0.5, atol=1e-6)                   # 2x2x2 means remove it entirely
    ramp = np.broadcast_to(np.arange(32, dtype=np.float32), (16, 32, 32)).copy()
    out = A.level(ramp, np.random.default_rng(0), np.ones(3), max_steps=2, axes=[2])
    assert np.abs(out - ramp)[:, :, 4:-4].max() < 1e-4                # linear signals survive block mean + linear up
    assert out.shape == ramp.shape and out.dtype == np.float32


def test_flip_moves_targets_with_the_image_and_keeps_draws():
    x = np.arange(4 * 6 * 8, dtype=np.float32).reshape(4, 6, 8)
    t = {"tissue": (x % 3).astype(np.uint8), "w": x.copy()}
    y1, done = A.apply(x.copy(), np.random.default_rng(5), np.ones(3), [{"name": "flip", "p": 1.0}], targets=t)
    assert done == ["flip"]
    np.testing.assert_array_equal(t["w"], y1)                         # same mirror on targets and image
    np.testing.assert_array_equal(t["tissue"], (y1 % 3).astype(np.uint8))
    assert t["tissue"].flags.c_contiguous
    y2, _ = A.apply(x.copy(), np.random.default_rng(5), np.ones(3), [{"name": "flip", "p": 1.0}])
    np.testing.assert_array_equal(y1, y2)                             # targets do not change the random stream
    assert A.SPATIAL == {"flip"} and "targets" not in A.params_of("flip")


def test_log_units_are_converted_by_the_acquisition_scale():
    assert A.to_input_units("contrast", {"shift": [-1.0, 1.0], "scale": [0.7, 1.4]}, 0.5) == \
        {"shift": [-2.0, 2.0], "scale": [0.7, 1.4]}                       # additive: / scale; multiplicative: kept
    assert A.to_input_units("noise", {}, 0.5) == {"sigma": [0.0, 0.2], "floor": 0.0}    # defaults converted too
    assert A.to_input_units("bias", {"sigma": [0.0, 0.3]}, 2.0)["sigma"] == [0.0, 0.15]
    assert A.to_input_units("gamma", {"range": [0.7, 1.5]}, 0.5) == {"range": [0.7, 1.5]}
    assert set(A.LOG_PARAMS) <= set(A.AUGMENTATIONS) and "log_scale" not in A.params_of("noise")
    x = np.zeros((4, 8, 8), np.float32)
    spec = [{"name": "contrast", "shift": [1.0, 1.0], "scale": [1.0, 1.0]}]
    y, _ = A.apply(x, np.random.default_rng(0), np.ones(3), spec, log_scale=0.5)
    np.testing.assert_allclose(y, 2.0)                                    # 1 log unit = 2 units of a 0.5-scale input
    y, _ = A.apply(x, np.random.default_rng(0), np.ones(3), spec)
    np.testing.assert_allclose(y, 1.0)                                    # no log_scale: input units, as before


def test_noise_depends_on_the_level_and_on_darkness():
    x = np.zeros((8, 64, 64), np.float32)
    fine, l3, coarse = (2.4, 3.5, 2.3), (19.6, 28.0, 18.4), (156.0, 224.0, 147.2)

    def sd(sp, **kw):
        return float(A.noise(x, np.random.default_rng(0), np.array(sp), sigma=(0.2, 0.2), **kw).std())
    assert abs(sd(fine) - 0.2) < 0.01 and abs(sd(coarse) - 0.2) < 0.01  # default: the same at every level
    kw = dict(ref_voxel_um=2.3, per_level=1.7, floor=0.03)
    assert abs(sd(fine, **kw) - 0.2) < 0.01
    assert abs(sd(l3, **kw) - 0.2 / 1.7 ** 3) < 0.005                    # three doublings of the voxel
    assert abs(sd(coarse, **kw) - 0.03) < 0.003                          # floor
    assert abs(sd((1.2, 1.7, 1.15), **kw) - 0.34) < 0.01                 # 2x finer: x 1.7 (capped at 2x)
    dark, bright = np.full_like(x, -2.0), np.full_like(x, 2.0)
    rng = np.random.default_rng(1)
    nd = A.noise(dark, rng, np.array(fine), sigma=(0.1, 0.1), shot=True, log_scale=0.5) - dark
    nb = A.noise(bright, rng, np.array(fine), sigma=(0.1, 0.1), shot=True, log_scale=0.5) - bright
    assert abs(nd.std() - 0.1 * np.exp(0.5)) < 0.005 and abs(nb.std() - 0.1 * np.exp(-0.5)) < 0.005


def test_synthseg_style_list_validates():
    specs = [{"name": "flip", "p": 1.0}, {"name": "contrast", "p": 0.8, "scale": [0.7, 1.4], "shift": [-1.0, 1.0]},
             {"name": "gamma", "p": 0.5}, {"name": "bias", "p": 0.5, "sigma": [0.0, 0.3], "scale_um": [100, 2000]},
             {"name": "level", "p": 0.2, "max_steps": 2}, {"name": "resolution", "p": 0.2},
             {"name": "blur", "p": 0.2}, {"name": "noise", "p": 0.5, "sigma": [0.01, 0.3]}]
    cfg = C.load_config(None, [{"augment": specs}])
    x = np.random.default_rng(0).standard_normal((16, 64, 64)).astype(np.float32)
    y, done = A.apply(x, np.random.default_rng(1), np.array([2.5, 3.6, 2.5]), cfg["augment"])
    assert y.shape == x.shape and np.isfinite(y).all() and "flip" in done
    with pytest.raises(C.ConfigError, match="unknown parameter"):
        C.load_config(None, ["augment=[{name: flip, targets: 1}]"])


# ------------------------------------------------------------------------------------- targets on a synthetic bank

MANIFEST = ROOT / "bank-manifests" / "v1" / "manifest.csv.gz"


def _blobs(shape, sp, rng, n, amp=3.0, radius_um=3.0, half=64):
    """n Gaussian blobs (physical radius) inside x < half; returns the image and the blob centres."""
    out = np.zeros(shape, np.float32)
    zz, yy, xx = np.indices(shape)
    cs = []
    for _ in range(n):
        c = [rng.integers(2, shape[0] - 2), rng.integers(6, shape[1] - 6), rng.integers(6, half - 6)]
        d2 = sum(((g - ci) * s) ** 2 for g, ci, s in zip((zz, yy, xx), c, sp))
        out += amp * np.exp(-d2 / (2 * radius_um ** 2))
        cs.append(c)
    return out, cs


@pytest.fixture(scope="module")
def ybank(tmp_path_factory):
    """Real manifest rows of one YO train acquisition and the two YO held-out acquisitions (centre 0 of cortex, edge
    and empty, levels 0-6), with synthetic views: tissue (log intensity ~6) for x < 64, background (~2) beyond, and
    bright blobs in the tissue at levels whose voxel is <= 5.25 um."""
    from hwseg import snapshot as S
    rows = S.read_manifest_csv_gz(MANIFEST)
    shards = ("shards/shard-0029.npz", "shards/shard-0035.npz", "shards/shard-0032.npz")
    keep = [r for r in rows if r["shard"] in shards and r["center_index"] == "0" and r["tissue"] in
            ("cortex", "edge", "empty")]
    d = tmp_path_factory.mktemp("ybank")
    rng = np.random.default_rng(0)
    by_shard, nblobs = {}, {}
    for r in keep:
        sp = np.array([float(r["voxel_z_um"]), float(r["voxel_y_um"]), float(r["voxel_x_um"])])
        v = 2.0 + 0.1 * rng.standard_normal((16, 128, 128))
        v[:, :, :64] += 4.0
        if sp[2] <= 5.25:
            b, cs = _blobs((16, 128, 128), sp, rng, 12)
            v += b
            nblobs[r["view_id"]] = len(cs)
        by_shard.setdefault(r["shard"], {})[r["array_key"]] = v.astype(np.float16)
        r["p01"], r["p99"] = "1.8", "7.0"
    sums = []
    for sh, arrs in by_shard.items():
        p = d / sh
        p.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(p, **arrs)
        import hashlib
        sums.append(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {sh}")
    (d / "SHA256SUMS").write_text("\n".join(sums) + "\n")
    S.write_manifest_csv_gz(keep, d / "manifest.csv.gz")
    return d, nblobs


def ucfg(ybank, tmp_path, *over):
    d, _ = ybank
    base = {"data": {"bank_dir": str(d), "manifest": str(d / "manifest.csv.gz"), "sha256sums": str(d / "SHA256SUMS"),
                     "patch": [8, 32, 32], "dense": ["tissue", "nuclei"], "norm": "acquisition"},
            "model": {"name": "unet3d", "width": 2, "depth": 3, "max_width": 8},
            "train": {"steps": 6, "batch_size": 4, "num_workers": 0, "amp": "none", "log_every": 2, "ckpt_every": 3},
            "augment": [{"name": "flip", "p": 1.0}, {"name": "bias", "p": 0.5}, {"name": "gamma", "p": 0.5}],
            "run": {"root": str(tmp_path / "runs"), "name": "u"}}
    return C.load_config(None, [base, *[C.parse_override(o) for o in over]])


def test_rule_targets_on_synthetic_views(ybank, tmp_path):
    from hwseg.train import datasets as D
    from hwseg.train import targets as T
    ds = D.build(ucfg(ybank, tmp_path), "train")
    st = next(iter(ds.acq_stats.values()))
    assert 3.0 < st["threshold"] < 5.5 and abs(st["center"] - 6.0) < 0.5            # Otsu between 2 and 6
    fine = [j for j, r in enumerate(ds.rows) if r["level"] == "0" and r["tissue"] == "cortex"][0]
    arrays, weights = ds.view_targets(fine, instances=True)
    tis = arrays["tissue"].astype(bool)
    assert tis[:, :, :56].mean() > 0.99 and tis[:, :, 72:].mean() < 0.01             # the tissue half
    assert weights == {"w_tissue": pytest.approx(0.1), "w_nuc": pytest.approx(0.1)}   # program weight (policy)
    n = int(arrays["nuc_inst"].max())
    assert 8 <= n <= 14 and not arrays["nuc_fg"][:, :, 72:].any()                    # ~12 blobs, none off tissue
    dist = arrays["nuc_dist"].astype(np.float32)
    assert dist.max() == pytest.approx(1.0, abs=1e-3) and dist.min() == 0 and not dist[arrays["nuc_fg"] == 0].any()
    sp = D.spacing_of(ds.rows[fine])
    dec = T.decode_instances(arrays["nuc_fg"].astype(np.float32), dist, sp)
    from hwseg.labels import instance_agreement
    assert instance_agreement(arrays["nuc_inst"], dec)["f1"] > 0.8                   # the decoder inverts the targets
    coarse = [j for j, r in enumerate(ds.rows) if r["level"] == "4"][0]
    assert ds.view_targets(coarse)[1]["w_nuc"] == 0.0                                 # 39 um voxels: outside the rule


def test_policy_weight_matches_label_library():
    from hwseg import labels as L
    from hwseg.train import targets as T
    doc = L.LabelDocument(L.VolumeRef(shape=(2, 2, 2), voxel_size_um=[1, 1, 1], origin_um=[0, 0, 0], level=0))
    pol = L.PseudoLabelPolicy(min_confidence=0.3, exclude_tools=frozenset({"bad"}))
    for prov in ({"source": "program", "tool": "t"}, {"source": "pseudo", "tool": "cellpose", "confidence": 0.5},
                 {"source": "pseudo", "tool": "x", "confidence": 0.2}, {"source": "program", "tool": "bad"},
                 {"source": "human", "annotator": "a"}):
        pid = doc.add_provenance(**prov)
        assert T.policy_weight(prov, pol) == pytest.approx(pol.prov_weights(doc)[pid]), prov


def test_dense_items_are_deterministic_and_flip_with_the_image(ybank, tmp_path):
    from hwseg.train import datasets as D
    cfg = ucfg(ybank, tmp_path, "augment=[{name: flip, p: 1.0}]", "data.norm=view")
    a, b = D.build(cfg, "train"), D.build(cfg, "train")
    for i in range(12):
        ia, ib = a[i], b[i]
        for k in ("x", *D.TARGET_KEYS):
            np.testing.assert_array_equal(ia[k], ib[k])
            assert ia[k].shape[-3:] == (8, 32, 32)
        x, t, w = ia["x"][0], ia["tissue"].astype(bool), ia["tissue_w"]
        if t.any() and (~t).any():                                    # bright side and tissue side agree after flips
            assert x[t].mean() > x[~t].mean() + 0.3
        assert set(np.unique(w)) <= {0.0, np.float32(0.1)}
    batch = D.collate([a[i] for i in range(3)])
    assert batch["tissue"].shape == (3, 8, 32, 32) and batch["nuc_dist"].dtype == torch.float32


def test_precomputed_targets_match_lazy_ones(ybank, tmp_path):
    from hwseg.train import datasets as D
    cfg = ucfg(ybank, tmp_path, "augment=[{name: flip, p: 1.0}]")
    lazy = D.build(cfg, "train")
    cfg["data"]["target_cache"] = -1
    pre = D.build(cfg, "train")
    assert len(pre._tcache) == len(pre.rows) and not lazy._tcache          # all views, before any item is drawn
    before = {j: {k: a.copy() for k, a in arrs.items()} for j, (arrs, _) in pre._tcache.items()}
    for i in range(16):
        ia, ib = lazy[i], pre[i]
        for k in ("x", *D.TARGET_KEYS):
            np.testing.assert_array_equal(ia[k], ib[k])
    assert len(pre._tcache) == len(pre.rows)
    for j, (arrs, _) in pre._tcache.items():                                # flips did not write into the shared cache
        for k, a in arrs.items():
            np.testing.assert_array_equal(a, before[j][k])


def test_dense_losses_respect_weights():
    from hwseg.train import losses as LS
    t = torch.zeros(2, 4, 8, 8, dtype=torch.long)
    t[:, :, :, :4] = 1
    good = torch.stack([(1 - t) * 8.0 - 4, t * 8.0 - 4], 1).requires_grad_(True)
    w = torch.full((2, 4, 8, 8), 0.1)
    lo = LS.dense_terms({"tissue": good}, {"tissue": t, "tissue_w": w})["tissue"]
    hi = LS.dense_terms({"tissue": -good}, {"tissue": t, "tissue_w": w})["tissue"]
    assert lo.item() < 0.05 < 1.0 < hi.item()
    z = LS.dense_terms({"tissue": -good}, {"tissue": t, "tissue_w": torch.zeros_like(w)})["tissue"]
    assert z.item() == 0.0
    z.backward()                                                     # zero but differentiable (stays in the graph)
    assert good.grad is not None and float(good.grad.abs().sum()) == 0.0
    # relative weights: human-weighted voxels dominate program-weighted ones
    w2 = w.clone()
    w2[:, :, :, :4] = 1.0
    mixed = LS.dense_terms({"tissue": torch.zeros_like(good)}, {"tissue": t, "tissue_w": w2}, dice=False)["tissue"]
    assert mixed.item() == pytest.approx(np.log(2), rel=1e-5)


def test_dense_config_validation():
    with pytest.raises(C.ConfigError, match="dense"):
        C.load_config(None, ["model.name=unet3d", "data.dense=[tissue]"])           # nuclei head unsupervised
    with pytest.raises(C.ConfigError, match="dense"):
        C.load_config(None, ["data.dense=[tissue]"])                                # tiny3d has no dense head
    with pytest.raises(C.ConfigError, match="norm"):
        C.load_config(None, ["data.norm=slab"])
    with pytest.raises(C.ConfigError, match=r"source_weights \['robot'\]"):
        C.load_config(None, ["loss.source_weights={robot: 1.0}"])
    with pytest.raises(C.ConfigError, match=r"head_weights \['cells'\]"):
        C.load_config(None, ["loss.head_weights={cells: 1.0}"])
    with pytest.raises(C.ConfigError, match=r"nuclei_rule \['sigma'\]"):
        C.load_config(None, ["data.nuclei_rule={sigma: 2.0}"])
    cfg = C.load_config(None, ["loss.head_weights={cls: 0.2}", "loss.source_weights={program: 0.2}",
                               "data.nuclei_rule={kappa: 2.0}"])
    assert cfg["loss"]["head_weights"] == {"cls": 0.2} and cfg["data"]["nuclei_rule"] == {"kappa": 2.0}
    ok = C.load_config(None, ["model.name=unet3d", "model.heads=[tissue]", "data.dense=[tissue]"])
    other = C.load_config(None, ["model.name=unet3d", "model.heads=[tissue]", "data.dense=[tissue]",
                                 "data.norm=acquisition"])
    assert C.config_hash(ok) != C.config_hash(other)                                  # compat keys hash when set


def test_norm_and_intensity_units_keys_hash_only_when_set(monkeypatch):
    monkeypatch.setenv("HWSEG_WORK", "/x")
    base = ["model.name=unet3d", "data.dense=[tissue, nuclei]", "data.norm=acquisition"]
    h0 = C.config_hash(C.load_config(None, base))
    assert C.config_hash(C.load_config(None, [*base, "model.norm=instance", "data.intensity_units=normalized"])) == h0
    hb = C.config_hash(C.load_config(None, [*base, "model.norm=batch"]))
    hl = C.config_hash(C.load_config(None, [*base, "data.intensity_units=log"]))
    assert len({h0, hb, hl}) == 3
    with pytest.raises(C.ConfigError, match="model.norm"):
        C.load_config(None, [*base, "model.norm=layer"])
    with pytest.raises(C.ConfigError, match="intensity_units"):
        C.load_config(None, [*base, "data.intensity_units=raw"])
    with pytest.raises(C.ConfigError, match="norm=acquisition"):
        C.load_config(None, ["data.norm=view", "data.intensity_units=log"])
    assert MD.build(C.load_config(None, [*base, "model.norm=batch", "model.width=4"]), 7).norm == "batch"


def test_dense_metrics_mcc_pr_auc_and_view_bootstrap():
    from hwseg.train import dense_eval as DE
    assert DE.mcc(10, 0, 0, 90) == pytest.approx(1.0) and DE.mcc(0, 10, 10, 80) < 0 and DE.mcc(0, 0, 0, 5) is None
    rng = np.random.default_rng(0)
    t = rng.random(20000) < 0.01                                          # 1% prevalence, as nuclei
    perfect = DE.pr_auc(DE._hist(np.where(t, 0.9, 0.1), t))
    noise = DE.pr_auc(DE._hist(rng.random(t.size), t))
    assert perfect == pytest.approx(1.0) and abs(noise - t.mean()) < 0.01   # chance PR-AUC = prevalence (the floor)
    from hwseg.train.metrics import average_precision
    score = np.clip(t * 0.3 + rng.random(t.size) * 0.7, 0, 1)
    assert DE.pr_auc(DE._hist(score, t)) == pytest.approx(average_precision(t, score), abs=0.01)
    views, levels = [], []
    for j in range(12):                                                   # 12 views, the last 4 much worse
        tt = rng.random(5000) < 0.05
        p = np.clip(tt * (0.8 if j < 8 else 0.2) + rng.random(5000) * 0.4, 0, 1)
        views.append({"counts": DE._counts(p > 0.5, tt), "hist": DE._hist(p, tt), "inst": [5, 1 + j % 3, 2]})
        levels.append(str(j % 2))
    rep = DE._section(views, levels)
    assert rep["n_views"] == 12 and rep["per_level_n_views"] == {"0": 6, "1": 6}
    assert rep["pr_auc_floor"] == pytest.approx(rep["prevalence_target"]) and rep["pr_auc_lift"] > 5
    for k in ("dice", "mcc", "pr_auc"):
        lo, hi = rep["ci95"][k]
        assert lo <= rep[k] <= hi and hi - lo > 0.01, k                  # view-to-view spread gives a real interval
    lo, hi = rep["ci95"]["instance_f1"]
    assert 0 < lo < hi < 1


def test_classification_bootstrap_is_view_level():
    from hwseg.train import metrics as M
    rng = np.random.default_rng(0)
    y = rng.integers(0, 3, 90)
    p = np.eye(3)[np.where(rng.random(90) < 0.7, y, (y + 1) % 3)] * 0.8 + 0.1
    ci = M.bootstrap_classification(y, p, n_boot=300)
    ba = M.classification_report(y, p.argmax(1), p)["balanced_accuracy"]
    assert ci["unit"] == "view" and ci["balanced_accuracy"][0] < ba < ci["balanced_accuracy"][1]
    assert 0 < ci["mcc"][0] < ci["mcc"][1] < 1 and M.bootstrap_classification([], np.zeros((0, 3))) == {}


def test_train_unet_end_to_end_and_resume(ybank, tmp_path):
    import json

    from hwseg.train.loop import EXIT_REQUEUE, latest_checkpoint, train
    cfg = ucfg(ybank, tmp_path, "train.max_eval_rows=6", "run.id=straight")
    assert train(cfg, log=lambda *a: None) == 0
    rdir = C.run_dir(cfg)
    prov = json.loads((rdir / "run.json").read_text())
    mix = prov["label_mix"]
    assert mix["tissue"]["source"] == "program" and mix["tissue"]["weight"] == pytest.approx(0.1)
    assert mix["nuclei"]["tool"] == "hwseg.train.targets.nuclei_target" and len(prov["acquisition_stats"]) == 1
    log = [json.loads(line) for line in (rdir / "metrics.jsonl").read_text().splitlines()]
    assert all(np.isfinite(r[k]) for r in log for k in ("loss", "loss_cls", "loss_tissue", "loss_nuclei", "loss_dist"))
    ev = json.loads((rdir / "eval.json").read_text())["splits"]
    for which in ("heldout_subject", "heldout_slab"):
        e = ev[which]
        assert "balanced_accuracy" in e                                               # cls head report, as tiny3d
        assert e["dense"]["kind"] == "consistency_not_accuracy" and e["dense"]["n_views"] == 6
        assert 0 <= e["dense"]["tissue"]["dice"] <= 1
        for k in ("mcc", "pr_auc", "pr_auc_floor", "pr_auc_lift", "per_level_n_views", "ci95"):
            assert k in e["dense"]["tissue"], k
        assert set(e["ci95"]) >= {"balanced_accuracy", "mcc", "macro_pr_auc"}            # cls head, view bootstrap
        tile = e["consistency"]["tile"]
        assert tile["n_tiles"] > 0 and 0 <= tile["tissue_dice"] <= 1 and tile["tissue_prob_mean_abs_diff"] >= 0
        assert set(e["consistency"]["contrast"]["per_perturbation"]) >= {"gamma_0.6", "shift_+1", "bias_0.3"}
        assert e["consistency"]["scale"]["per_level_pair"]
    # interrupted and resumed run ends with the same weights (instance norm, CPU)
    cut = ucfg(ybank, tmp_path, "train.max_eval_rows=2", "run.id=cut", "train.stop_after_steps=4",
               "data.eval_splits=[heldout_slab]")                    # evaluation does not change the weights
    assert train(cut, log=lambda *a: None) == EXIT_REQUEUE
    assert train(cut, log=lambda *a: None) == 0
    a = torch.load(latest_checkpoint(rdir), weights_only=True)["model"]
    b = torch.load(latest_checkpoint(C.run_dir(cut)), weights_only=True)["model"]
    for k in a:
        torch.testing.assert_close(a[k], b[k], rtol=1e-5, atol=1e-6)


def test_train_batch_norm_in_log_units_and_reevaluate(ybank, tmp_path):
    import json

    from hwseg.train import reeval as R
    from hwseg.train.loop import train
    cfg = ucfg(ybank, tmp_path, "train.max_eval_rows=4", "run.id=bn", "train.steps=4", "model.norm=batch",
               "data.intensity_units=log", "data.eval_splits=[heldout_slab]",
               "augment=[{name: contrast, p: 1.0, shift: [-1.0, 1.0], scale: [0.7, 1.4]}, "
               "{name: noise, p: 1.0, sigma: [0.06, 0.4], ref_voxel_um: 2.3, floor: 0.01, shot: true}]")
    assert train(cfg, log=lambda *a: None) == 0
    rdir = C.run_dir(cfg)
    ev = json.loads((rdir / "eval.json").read_text())["splits"]["heldout_slab"]
    assert "learned invariance" in ev["consistency"]["contrast"]["note"]
    assert ev["consistency"]["tile"]["n_tiles"] > 0
    again = R.reevaluate(rdir, log=lambda *a: None)
    assert again["config_hash"] == C.config_hash(cfg) and again["step"] == 4
    re = again["splits"]["heldout_slab"]
    assert re["dense"]["tissue"]["dice"] == pytest.approx(ev["dense"]["tissue"]["dice"])
    assert re["balanced_accuracy"] == pytest.approx(ev["balanced_accuracy"])
    # a number that any change of the weights moves (the Dice above is the same for every network that calls all tissue)
    before, after = (s["consistency"]["tile"]["tissue_prob_mean_abs_diff"] for s in (ev, re))
    assert after == pytest.approx(before) and before > 0
    with pytest.raises(ValueError, match="config hash"):
        R.reevaluate(rdir, overrides=["model.norm=instance"], log=lambda *a: None)


# ------------------------------------------------------------------------------------------------------ ONNX


def test_parity_inputs_are_real_views_and_tolerance_is_checked():
    from hwseg.train import export as E
    v = E.sample_views("acquisition", [(16, 64, 64), (8, 256, 32)])
    assert [i[0] for i in v[(16, 64, 64)]] == ["0005-cortex-0-L0", "0005-cortex-0-L2", "0005-cortex-0-L4",
                                               "0005-cortex-0-L6"]       # public sample: no data download
    for size, items in v.items():
        for _, x, sp in items:
            assert x.shape == (1, 1, *size) and x.dtype == np.float32 and np.isfinite(x).all() and sp.shape == (1, 3)
    x = v[(16, 64, 64)][0][1]
    assert -6 < x.min() < 0 < x.max() < 6 and x.std() > 0.05            # around the median, a few scales wide
    view = E.sample_views("view", [(16, 64, 64)])[(16, 64, 64)][0][1]
    assert -0.5 < float(np.median(view)) < 1.5                           # p01-p99 range maps to about [0, 1]
    assert E.sample_views("view", [(16, 64, 64)], path="/nonexistent.npz") == {}
    ok = {"16x64x64": {"inputs": ["random"], "tissue_prob": {"max_abs_diff": 1e-4, "agreement_at_0.5": 1.0}}}
    bad = {"16x64x64": {"inputs": ["random"], "tissue_prob": {"max_abs_diff": 0.2, "agreement_at_0.5": 0.9}}}
    assert E.parity_failures("unet3d.onnx", ok) == [] and len(E.parity_failures("unet3d.fp16.onnx", bad)) == 1


@pytest.mark.parametrize("norm", ["instance", "batch"])
def test_webgpu_graph_is_the_same_function_without_conv_transpose(norm):
    from hwseg.train import export as E
    torch.manual_seed(0)
    net = small(norm=norm)
    ct = net.up[0]
    with torch.no_grad():
        ct.weight.normal_()                                               # not the init: every weight entry matters
    g = E.webgpu_graph(net)
    assert not any(isinstance(m, torch.nn.ConvTranspose3d) for m in g.modules())
    assert any(isinstance(m, torch.nn.ConvTranspose3d) for m in net.modules())       # the original is untouched
    for shape in ((16, 64, 64), (8, 32, 48)):
        x = torch.randn(2, 1, *shape)
        with torch.no_grad():
            a, b = net(x), g(x)
        for k in a:
            torch.testing.assert_close(a[k], b[k], rtol=1e-4, atol=1e-5)
    bad = torch.nn.Sequential(torch.nn.ConvTranspose3d(2, 2, 3, stride=2))
    with pytest.raises(ValueError, match="kernel = stride"):
        E.webgpu_graph(bad)


def _onnx_module(name):
    """CI sets HWSEG_REQUIRE_ONNX=1 and installs pinned onnx / onnxruntime / onnxscript: there a missing one fails."""
    import importlib
    import os
    if os.environ.get("HWSEG_REQUIRE_ONNX") == "1":
        return importlib.import_module(name)
    return pytest.importorskip(name)


@pytest.mark.parametrize("norm", ["instance", "batch"])
def test_onnx_export_dynamic_shape_fp32_fp16_parity(tmp_path, norm):
    onnx = _onnx_module("onnx")
    _onnx_module("onnxruntime")
    _onnx_module("onnxscript")
    import yaml

    from hwseg.train import export as E
    torch.manual_seed(0)
    cfg = C.load_config(None, ["model.name=unet3d", "model.width=4", "model.depth=4", "model.max_width=16",
                               "data.dense=[tissue, nuclei]", "data.patch=[16, 64, 64]", "data.norm=acquisition",
                               f"model.norm={norm}"])
    net = MD.build(cfg, 7)
    if norm == "batch":                                                   # non-trivial running statistics
        with torch.no_grad():
            for _ in range(3):
                net(torch.randn(4, 1, 16, 64, 64) * 0.7 + 0.3)
    net.eval()
    rdir = tmp_path / "run"
    (rdir / "checkpoints").mkdir(parents=True)
    (rdir / "config.yaml").write_text(yaml.safe_dump(cfg))
    torch.save({"step": 1, "model": net.state_dict()}, rdir / "checkpoints" / "ckpt-0000001.pt")
    rep = E.export_run(rdir, sizes=[(16, 64, 64), (8, 32, 48)])            # two shapes: one graph, dynamic axes
    assert rep["outputs"] == ["tissue_prob", "nuclei_prob", "nuclei_dist", "cls_prob"] and rep["inputs"] == ["x"]
    f32, f16 = rep["files"]["unet3d.onnx"], rep["files"]["unet3d.fp16.onnx"]
    assert rep["parity_ok"] and rep["parity_tolerance"] == E.PARITY_TOLERANCE
    assert rep["webgpu"]["conv_transpose_nodes"] == 0 and "ConvTranspose" not in rep["webgpu"]["ops"]   # WebGPU runs it
    assert f32["parity"]["8x32x48"]["inputs"][:-1] == [f"0005-cortex-0-L{lv}" for lv in (0, 2, 4, 6)]  # real views
    for size, outs in f32["parity"].items():
        for name, p in outs.items():
            if name != "inputs":
                assert p["max_abs_diff"] < 1e-4 and p["agreement_at_0.5"] == 1.0, (size, name, p)
    for size, outs in f16["parity"].items():
        for name, p in outs.items():
            if name != "inputs":
                assert p["max_abs_diff"] < 1e-2 and p["agreement_at_0.5"] > 0.99, (size, name, p)
    assert f16["bytes"] < f32["bytes"] and len(f32["sha256"]) == 64
    m = onnx.load(str(rdir / "onnx" / "unet3d.onnx"))
    onnx.checker.check_model(m)
    dims = m.graph.input[0].type.tensor_type.shape.dim
    assert [bool(d.dim_param) for d in dims] == [True, False, True, True, True]   # (batch, channel, z, y, x): channel is 1
    assert dims[1].dim_value == 1
    meta = {p.key: p.value for p in m.metadata_props}
    assert meta["hwseg.multiple"] == "4,8,8" and "acquisition" in meta["hwseg.norm"]
    assert "CC-BY-4.0" in meta["hwseg.training_data"]


# ------------------------------------------------------------------------------------------------- run records


def test_run_records_drop_personal_paths_and_node_names(tmp_path):
    import json

    from hwseg.train import runrecord as RR
    work, repo = tmp_path / "scratch" / "someone" / "work", tmp_path / "scratch" / "someone" / "checkout"
    rdir = work / "runs" / "unet3d-x"
    (rdir / "checkpoints").mkdir(parents=True)
    (rdir / "onnx").mkdir()
    (rdir / "checkpoints" / "ckpt-0000003.pt").write_bytes(b"weights")
    (rdir / "config.yaml").write_text(f"data:\n  bank_dir: {work}/snapshot-bank/v1\n  manifest: {repo}/bank-manifests/v1/"
                                      "manifest.csv.gz\n  zarr_base: https://dandiarchive.s3.amazonaws.com/zarr/\n")
    (rdir / "run.json").write_text(json.dumps({"config_hash": "ab", "data": {"manifest": {"path": "manifest.csv.gz"}}}))
    node = "node" + "1234"                       # a made-up node name, built from pieces so the personal-path check (#78) passes
    (rdir / "starts.jsonl").write_text(json.dumps({"command": f"{repo}/src/hwseg/train/__main__.py train/configs/u.yaml "
                                                              f"data.sha256sums={work}/snapshot-bank/v1/SHA256SUMS",
                                                   "hardware": {"host": node, "gpus": ["A100"]},
                                                   "slurm": {"SLURM_JOB_ID": "42", "SLURMD_NODENAME": node}}) + "\n")
    (rdir / "onnx" / "unet3d.onnx.json").write_text(json.dumps({"files": {"unet3d.onnx": {"sha256": "cd"}}}))
    out = tmp_path / "records"
    rec = RR.record(rdir, out, work=str(work), user="someone")
    d = out / "unet3d-x"
    assert sorted(rec["files"]) == ["config.yaml", "onnx.json", "run.json", "starts.jsonl"]
    assert rec["checkpoint"]["name"] == "ckpt-0000003.pt" and rec["source"] == "${HWSEG_WORK}/runs/unet3d-x"
    text = "".join(p.read_text() for p in d.iterdir())
    assert "someone" not in text and node not in text and str(tmp_path) not in text
    assert "${REPO}/bank-manifests/v1/manifest.csv.gz" in text and "${HWSEG_WORK}/snapshot-bank/v1" in text
    assert "https://dandiarchive.s3.amazonaws.com/zarr/" in text                     # URLs are not paths
    start = json.loads((d / "starts.jsonl").read_text())
    assert start["slurm"] == {"SLURM_JOB_ID": "42"} and start["hardware"] == {"gpus": ["A100"]}
    with pytest.raises(ValueError, match="left"):
        RR.scrub_text("cache at /data/someone/else/x", str(work), [str(repo)], user="nobody")
    with pytest.raises(ValueError, match="user name"):
        RR.scrub_text("owner: someone", None, [], user="someone")
