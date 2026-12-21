"""Display-like augmentations, paired synthetic renders and display robustness (issue #181)."""
from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import pytest

from hwseg.train import augment as A
from hwseg.train import config as C

ROOT = Path(__file__).resolve().parents[1]
SP = np.array([2.44, 3.46, 2.44])
DISPLAY = ("window", "local_contrast", "curve", "display")


def _patch(seed=0, shape=(8, 32, 32)):
    rng = np.random.default_rng(seed)
    x = (rng.standard_normal(shape) * 0.3 + 0.5).astype(np.float32)
    valid = np.ones(shape, bool)
    valid[:, :6] = False
    x[~valid] = -8.0                                   # where the normalization puts "no data"
    return x, valid


@pytest.mark.parametrize("name", DISPLAY)
def test_display_augmentations_keep_no_data_and_range(name):
    x, valid = _patch()
    y, done = A.apply(x, np.random.default_rng(3), SP, [{"name": name, "p": 1.0}], valid=valid,
                      meta=dict(stain="YO", voxel_um=2.44))
    assert done == [name] and y.shape == x.shape and y.dtype == np.float32
    np.testing.assert_array_equal(y[~valid], x[~valid])           # "no data" stays recognizable
    lo, hi = np.percentile(x[valid], [1, 99])
    assert y[valid].min() >= lo - 0.6 * (hi - lo) and y[valid].max() <= hi + 0.6 * (hi - lo)
    y2, _ = A.apply(x, np.random.default_rng(3), SP, [{"name": name, "p": 1.0}], valid=valid,
                    meta=dict(stain="YO", voxel_um=2.44))
    np.testing.assert_array_equal(y, y2)                          # seeded


@pytest.mark.parametrize("name", ("window", "curve", "display"))
def test_point_transforms_never_invert(name):
    x, valid = _patch(1)
    for seed in range(10):
        y = A.AUGMENTATIONS[name](x, np.random.default_rng(seed), SP, valid=valid)
        order = np.argsort(x[valid], kind="stable")
        assert (np.diff(y[valid][order]) >= -1e-5).all()          # monotone non-decreasing in the input


def test_window_saturates_the_requested_fraction():
    x, valid = _patch(2)
    y = A.window(x, np.random.default_rng(0), SP, low=(0.0, 0.0), high=(0.2, 0.2), knee=(0.0, 0.0), valid=valid)
    top = y[valid] >= y[valid].max() - 1e-6
    assert 0.17 < top.mean() < 0.23
    soft = A.window(x, np.random.default_rng(0), SP, low=(0.0, 0.0), high=(0.2, 0.2), knee=(0.3, 0.3), valid=valid)
    assert (soft[valid] >= soft[valid].max() - 1e-6).mean() < top.mean()      # a knee compresses, not flattens


def test_local_contrast_limits_gain_on_flat_patches():
    x = np.full((4, 32, 32), 0.5, np.float32) + np.random.default_rng(0).standard_normal((4, 32, 32)).astype(
        np.float32) * 1e-4
    y = A.local_contrast(x, np.random.default_rng(0), SP, max_gain=(2.0, 2.0), amount=(1.0, 1.0))
    assert np.isfinite(y).all()


def test_range_entry_picks_stain_and_nearest_level():
    k, e = A.range_entry("NN", 50.0)
    assert e["stain"] == "NN" and k == "NN/L4"
    k, e = A.range_entry("YO", 2.0)                               # finer than any measured level: the finest
    assert k == "YO/L3"
    assert A.range_entry(None, 220.0)[1]["level"] == 6
    assert len(A.ranges_sha256()) == 64


def test_flips_move_the_data_mask_with_the_image():
    x, valid = _patch(4)
    valid[:, :, :5] = False
    x[~valid] = -8.0
    spec = [{"name": "flip", "p": 1.0, "axes": [2]}, {"name": "window", "p": 1.0}]
    for seed in range(6):
        y, _ = A.apply(x.copy(), np.random.default_rng(seed), SP, spec, valid=valid)
        assert np.sum(y == -8.0) == np.sum(~valid)                # no-data voxels kept their value wherever they went


def test_display_set_is_the_shared_default():
    assert [s["name"] for s in A.display_specs()] == list(DISPLAY) and A.display_specs("none") == []
    with pytest.raises(ValueError):
        A.display_specs("nope")
    assert A.DEFAULT_DISPLAY in A.DISPLAY_SETS                    # the one switch (on: "default", opt-in: "none")
    assert C.load_config(ROOT / "train" / "configs" / "smoke.yaml")["augment_display"] == A.DEFAULT_DISPLAY
    cfg = C.load_config(ROOT / "train" / "configs" / "smoke.yaml", ["augment_display=default"])
    none = C.load_config(ROOT / "train" / "configs" / "smoke.yaml", ["augment_display=none"])
    assert "augment_display" not in C.hashed_view(none)          # before #181: identity unchanged
    assert C.config_hash(cfg) != C.config_hash(none)
    with pytest.raises(C.ConfigError):
        C.load_config(None, ["augment_display=bright"])


def test_every_training_config_gets_the_display_set():
    from hwseg.synth import train as T
    for p in sorted((ROOT / "train" / "configs").glob("*.yaml")):
        assert C.load_config(p)["augment_display"] == A.DEFAULT_DISPLAY, p.name
    for p in sorted((ROOT / "train" / "synth" / "configs").glob("*.yaml")):
        cfg = T.load(p)
        assert cfg["synth"]["display"] == A.DEFAULT_DISPLAY, p.name
        names = [a["name"] for a in T.SynthNuclei(cfg).augment]
        assert names[len(names) - len(A.display_specs(A.DEFAULT_DISPLAY)):] == \
            [d["name"] for d in A.display_specs(A.DEFAULT_DISPLAY)]
    import inspect

    from hwseg.fov import models as FM
    from hwseg.fov import experiment as FE
    assert inspect.signature(FM.train_cnn).parameters["display"].default is None   # None: A.DEFAULT_DISPLAY
    assert FE._display(None) == A.DEFAULT_DISPLAY and FE._display("none") == "none"


def test_display_ranges_record_and_missing_file(tmp_path):
    assert A.display_ranges_record(A.display_specs("none")) is None
    assert A.display_ranges_record([{"name": "curve"}]) is None
    assert A.display_ranges_record([{"name": "display", "p": 0.1}]) == A.ranges_sha256()
    assert A.display_ranges_record(A.display_specs("default")) == A.ranges_sha256()
    missing = str(tmp_path / "nope.json")
    with pytest.raises(FileNotFoundError):
        A.display_ranges_record([{"name": "display", "ranges": missing}])
    with pytest.raises(FileNotFoundError):
        A.display(np.linspace(0, 1, 64).reshape(1, 8, 8), np.random.default_rng(0), (1.0, 1.0, 1.0), ranges=missing)


def test_synth_run_dir_guard(tmp_path):
    """A finished run's records are not rewritten; a started run resumes only with the same synth_hash."""
    import json

    import yaml
    from hwseg.synth import train as T
    cfg = T.load(None, [f"run.root={tmp_path}"])
    rdir = tmp_path / "r"
    rdir.mkdir()
    assert T.check_run_dir(rdir, cfg, log=lambda *_: None)
    (rdir / "synth.yaml").write_text(yaml.safe_dump(cfg))
    assert T.check_run_dir(rdir, cfg, log=lambda *_: None)                          # resume, same settings
    with pytest.raises(RuntimeError):
        T.check_run_dir(rdir, T.load(None, [f"run.root={tmp_path}", "seed=3"]), log=lambda *_: None)
    (rdir / "DONE.json").write_text(json.dumps({"synth_hash": T.synth_hash(cfg)}))
    (rdir / "config.yaml").write_text("kept")
    other = T.load(None, [f"run.root={tmp_path}", "seed=3"])
    msgs = []
    assert not T.check_run_dir(rdir, other, log=msgs.append)
    assert any("WARNING" in m for m in msgs)
    assert T.train(other, rdir, log=lambda *_: None) == 0
    assert (rdir / "config.yaml").read_text() == "kept" and yaml.safe_load((rdir / "synth.yaml").read_text()) == cfg


def test_v2_synth_configs_keep_their_hash_without_the_display_set():
    from hwseg.synth import train as T
    cfg = T.load(ROOT / "train" / "synth" / "configs" / "det3d.yaml", ["synth.display=none"])
    assert C.config_hash(T.hwseg_config(cfg)).startswith("d7ac146d")         # the published v2 det3d run
    a = T.load(ROOT / "train" / "synth" / "configs" / "det3d.yaml")
    assert T.synth_hash(a) != T.synth_hash(cfg)
    assert T.synth_hash(a) == T.synth_hash(T.load(ROOT / "train" / "synth" / "configs" / "det3d.yaml",
                                                  ["train.num_workers=2", "pair.weight=3"]))   # pair off: not hashed
    assert T.synth_hash(a) != T.synth_hash(T.load(ROOT / "train" / "synth" / "configs" / "det3d.yaml",
                                                  ["pair.enabled=true"]))


def test_synth_hash_uses_the_priors_content_not_its_path(tmp_path):
    import shutil

    from hwseg.synth import train as T
    a = T.load(ROOT / "train" / "synth" / "configs" / "det3d.yaml")
    shutil.copy(os.path.expandvars(a["synth"]["priors"]), tmp_path / "p.json")
    b = T.load(ROOT / "train" / "synth" / "configs" / "det3d.yaml", [f"synth.priors={tmp_path / 'p.json'}"])
    assert T.synth_hash(a) == T.synth_hash(b)
    (tmp_path / "p.json").write_text("{}")
    assert T.synth_hash(a) != T.synth_hash(b)


def test_fov_display_batch():
    torch = pytest.importorskip("torch")
    from hwseg.fov import models as FM

    def batch():
        x = torch.rand(6, 1, 32, 32, generator=torch.Generator().manual_seed(3)) * 2 - 0.5
        x[:, :, :4] = -1.0
        return x

    x, lp = batch(), torch.zeros(6, 1)
    y = FM.display_batch(x, lp, 0, 5)
    assert torch.equal(x, batch())                      # the input is not modified in place
    assert y.shape == x.shape and float(y.min()) >= -1.0 and float(y.max()) <= 2.0
    assert not torch.equal(y, batch())                  # something fired on this seed
    assert torch.equal(FM.display_batch(batch(), lp, 0, 5), y)
    assert torch.equal(FM.display_batch(batch(), lp, 0, 5, "none"), batch())
    assert torch.equal(y[:, :, :4], batch()[:, :, :4])  # no-data rows untouched


def test_fov_mask_survives_jitter_and_rotation():
    """The no-data mask is built before the intensity jitter and moves with the rotation/flip: no no-data pixel
    is transformed, and an image no transform touches comes back exactly (no clip side effect)."""
    torch = pytest.importorskip("torch")
    from hwseg.fov import models as FM
    x0 = torch.rand(16, 1, 32, 32, generator=torch.Generator().manual_seed(1)) * 3 - 0.5   # some values above 2
    x0[:, :, :8] = -1.0
    x0[:, :, :, :5] = -1.0
    lp = torch.zeros(16, 1)
    n_untouched = 0
    for step in range(4):
        gen = torch.Generator().manual_seed(step)
        x, valid = FM._augment(x0.clone(), gen, FM.data_mask(x0))
        gen2 = torch.Generator().manual_seed(step)
        assert torch.equal(FM._augment(x0.clone(), gen2), x)        # same draws with or without the mask
        assert int(valid.sum()) == int(FM.data_mask(x0).sum())
        xin = x.clone()
        y = FM.display_batch(x, lp, 0, step, valid=valid)
        assert torch.equal(x, xin)
        assert torch.equal(y[~valid], xin[~valid])                  # no no-data pixel transformed
        untouched = [i for i in range(len(y)) if torch.equal(y[i][valid[i]], xin[i][valid[i]])]
        for i in untouched:                                         # no clip on images nothing fired on
            assert torch.equal(y[i], xin[i])
        n_untouched += sum(bool((xin[i] > 2).any()) for i in untouched)
    assert n_untouched > 0                                          # the no-clip case was exercised


# --------------------------------------------------------------------------------------------- paired renders


@pytest.fixture(scope="module")
def priors():
    from hwseg.synth import priors as PR
    return PR.load()


@pytest.mark.parametrize("case", [None, "planes", "stride_compact", "chunk"])
def test_pair_shares_geometry_and_first_render_is_generate(priors, case):
    from hwseg.synth import generator as G
    s = G.generate(41, (8, 48, 48), priors, "YO", case=case)
    a, b = G.generate_pair(41, (8, 48, 48), priors, "YO", case=case, cross_stain_p=0.5)
    for k in ("image", "inst", "faint", "observed"):
        np.testing.assert_array_equal(a[k], s[k])
    np.testing.assert_array_equal(a["observed"], b["observed"])
    np.testing.assert_array_equal((a["inst"] > 0) | a["faint"], (b["inst"] > 0) | b["faint"])   # same nuclei
    assert not np.array_equal(a["image"], b["image"])
    assert b["meta"]["render"] == 1 and b["meta"]["geometry_stain"] == "YO"


@pytest.mark.parametrize("mode", ["3d", "2d"])
def test_pair_samples_align_and_weigh_faint_nuclei_zero(mode):
    from hwseg.synth import train as T
    cfg = T.load(None, ["synth.shape=[4, 32, 32]", f"synth.mode={mode}", "pair.enabled=true"])
    ds = T.SynthNuclei(cfg)
    s = ds.sample(7)
    for k in ("x", "x2"):
        assert s[k].shape == (1, *s["nuc_fg"].shape)
    np.testing.assert_array_equal(s["cons_w"], s["nuc_w"] * s["nuc_w2"])
    # where a nucleus is truth in one render only, it was faint in the other: weight 0 there
    only1 = (s["nuc_fg"] > 0) & (s["nuc_fg2"] == 0)
    only2 = (s["nuc_fg2"] > 0) & (s["nuc_fg"] == 0)
    assert (s["nuc_w2"][only1] == 0).all() and (s["nuc_w"][only2] == 0).all()
    s2 = T.SynthNuclei(cfg).sample(7)
    assert all(np.array_equal(s[k], s2[k]) for k in s)          # index-deterministic


def test_consistency_terms():
    torch = pytest.importorskip("torch")
    from hwseg.synth import train as T
    lg = torch.randn(2, 2, 4, 8, 8)
    w = torch.ones(2, 4, 8, 8)
    z = T.consistency_terms(lg, lg.clone(), w)
    assert float(z["cons_fg"]) == 0 and float(z["cons_dist"]) == 0
    f = torch.randn(2, 3, 4, 8, 8)
    d = T.consistency_terms(lg, lg + 1.0, w, f, f)
    assert float(d["cons_fg"]) > 0 and float(d["cons_feat"]) < 1e-5
    masked = T.consistency_terms(lg, lg + 1.0, torch.zeros_like(w))
    assert float(masked["cons_fg"]) == 0


def test_pair_and_feature_training_runs(tmp_path):
    pytest.importorskip("torch")
    from hwseg.synth import train as T
    ov = ["synth.shape=[4, 32, 32]", "model.width=4", "model.depth=3", "model.max_width=8", "train.batch_size=2",
          "train.num_workers=0", "train.log_every=1", "train.ckpt_every=2", "train.amp=none", "train.steps=2",
          f"run.root={tmp_path}", "pair.enabled=true", "pair.feature_weight=0.5", "pair.ramp_steps=0"]
    cfg = T.load(None, ov)
    assert T.train(cfg, log=lambda *_: None) == 0
    import json
    rec = [json.loads(line) for line in (tmp_path / "det3d" / "metrics.jsonl").read_text().splitlines()]
    assert {"cons_fg", "cons_dist", "cons_feat", "cons_lambda"} <= set(rec[-1])
    done = json.loads((tmp_path / "det3d" / "DONE.json").read_text())
    assert done["synth_hash"] == T.synth_hash(cfg) and done["display"] == A.DEFAULT_DISPLAY
    assert done["display_ranges_sha256"] == A.display_ranges_record(T.SynthNuclei(cfg).augment)


def test_ranges_sha_recorded_when_display_listed_without_the_set(tmp_path):
    """Like the det3d_nolc diagnostic: synth.display=none but ``display`` in synth.augment: the sha is recorded."""
    pytest.importorskip("torch")
    import json

    from hwseg.synth import train as T
    base = T.load(None)
    aug = [*base["synth"]["augment"], {"name": "display", "p": 0.3}]
    ov = ["synth.shape=[4, 32, 32]", "model.width=4", "model.depth=3", "model.max_width=8", "train.batch_size=2",
          "train.num_workers=0", "train.log_every=1", "train.ckpt_every=2", "train.amp=none", "train.steps=1",
          f"run.root={tmp_path}", "synth.display=none", f"synth.augment={json.dumps(aug)}"]
    cfg = T.load(None, ov)
    assert T.train(cfg, log=lambda *_: None) == 0
    done = json.loads((tmp_path / "det3d" / "DONE.json").read_text())
    assert done["display"] == "none" and done["display_ranges_sha256"] == A.ranges_sha256()


# --------------------------------------------------------------------------------------------- robustness


def test_robust_settings_and_transform():
    from hwseg.synth import robust as R
    names = [n for _, n, _, _ in R.SETTINGS]
    assert names[0] == "identity" and len(set(names)) == len(names)
    assert {f for f, _, _, _ in R.SETTINGS} == {"identity", "window", "gamma", "saturation"}
    img = np.random.default_rng(0).normal(5.0, 0.3, (4, 32, 32)).astype(np.float32)
    img[:, :4] = 0.0
    np.testing.assert_array_equal(R.apply_setting(img, None, 1.0), img)
    for _, _, win, g in R.SETTINGS[1:]:
        out = R.apply_setting(img, win, g)
        assert (out[img == 0] == 0).all() and (out[img > 0] > 0).all()
        order = np.argsort(img[img > 0], kind="stable")
        assert (np.diff(out[img > 0][order]) >= -1e-5).all()
    s = R.summarize({"identity": 0.8, "gamma 3": 0.6, "window p5-95": 0.7})
    assert s["worst_setting"] == "gamma 3" and abs(s["mean"] - 0.65) < 1e-9 and abs(s["drop"] - 0.15) < 1e-9


def test_heldout_geometry_is_outside_training_ranges():
    from hwseg.synth import evaluate as EV
    from hwseg.synth import train as T
    tr, ho = EV.GEOMETRIES["train"], EV.GEOMETRIES["heldout"]
    assert ho.diameter_factor[0] >= tr.diameter_factor[1] and ho.shape_noise[0] >= tr.shape_noise[1]
    from hwseg.synth import robust as R
    held = range(*T.HELD_OUT_SEEDS)
    seeds = [s for s, _, _ in EV.volume_seeds(EV.EVAL_SEED_BASE + EV.GEOMETRY_SEED_OFFSET["heldout"], 100)]
    seeds += [s for w in R.SEED_BASES for s, _, _ in R.volume_jobs(w, 100)]
    assert all(s in held for s in seeds)
    base = {s for s, _, _ in EV.volume_seeds(EV.EVAL_SEED_BASE, 100)} | {s for s, _, _ in EV.volume_seeds(
        EV.VAL_SEED_BASE, 100)}
    assert not base & set(seeds)
