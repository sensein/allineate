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
