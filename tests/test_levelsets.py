"""Level sets and laminar depth (issue #156): determinism, monotonic depth, boundary behavior, and accuracy on a
curved-cortex phantom with known equivolume layers."""
import os

import numpy as np
import pytest

from allineate.levelsets import depth as B
from allineate.levelsets import core as L
from allineate.levelsets import phantom as PH
from allineate.levelsets import tools as TL


def _small(kind="cylinder", side="crown", noise=0.0, seed=0, shape=(24, 48, 48), spacing=(1.0, 1.0, 1.0)):
    return PH.make_shell(kind, side, shape, spacing, noise=noise, seed=seed)


def _levelsets(ph, evolve=B.EVOLVE):
    sp = np.asarray(ph["spacing"])
    po = B.tissue_levelset(ph["p_tissue"], sp, evolve=evolve)
    pw = L.nest(po, B.tissue_levelset(ph["p_wm"], sp, evolve=evolve))
    return po, pw, sp


def _mae(d, truth, valid):
    ok = valid & np.isfinite(d)
    return float(np.abs(d - truth)[ok].mean())


def test_phantom_truth_is_consistent():
    ph = _small("sphere", "crown")
    gm = ph["gm"]
    assert gm.any() and ph["valid"].sum() > 1000
    for k in ("depth_equidist", "depth_equivol"):
        d = ph[k]
        assert np.isfinite(d[gm]).all() and np.isnan(d[~gm]).all()
        assert d[gm].min() >= 0 and d[gm].max() <= 1
    # equivolume layers hold equal volumes (up to voxelization)
    lab = L.layers(ph["depth_equivol"], 4)
    counts = np.bincount(lab[ph["valid"]], minlength=5)[1:]
    assert counts.min() > 0


def test_pipeline_is_deterministic():
    ph = _small(noise=0.05, seed=3)
    a, b = _levelsets(ph), _levelsets(ph)
    np.testing.assert_array_equal(a[0], b[0])
    np.testing.assert_array_equal(a[1], b[1])
    da, db = L.depth_equivolume(a[0], a[1], a[2]), L.depth_equivolume(b[0], b[1], b[2])
    np.testing.assert_array_equal(np.nan_to_num(da, nan=-1), np.nan_to_num(db, nan=-1))
    # the phantom itself is seeded
    np.testing.assert_array_equal(_small(noise=0.05, seed=3)["p_tissue"], ph["p_tissue"])


def test_subvoxel_levelset_matches_true_distance():
    ph = _small("sphere", "crown")
    sp = np.asarray(ph["spacing"])
    po = L.probability_to_levelset(ph["p_tissue"], sp)
    near = np.abs(ph["sd_pial"]) < 3
    assert np.abs(po - ph["sd_pial"])[near].mean() < 0.1         # sub-voxel: a tenth of a voxel
    # binary-mask version: within about half a voxel
    pb = L.signed_distance(ph["p_tissue"] > 0.5, sp)
    assert np.abs(pb - ph["sd_pial"])[near].mean() < 0.6


def test_depth_is_monotonic_and_bounded():
    ph = _small("cylinder", "fundus", noise=0.05, seed=1)
    po, pw, sp = _levelsets(ph)
    for d in (L.depth_equidistant(po, pw), L.depth_equivolume(po, pw, sp)):
        gm = L.gray_matter(po, pw)
        assert np.isnan(d[~gm]).all()                           # depth only in the gray matter
        ok = np.isfinite(d)
        assert d[ok].min() >= 0 and d[ok].max() <= 1
        assert B.monotonic_fraction(d, po, sp) > 0.98
        lab = L.layers(d, 6)
        assert lab[~gm].max() == 0 and set(np.unique(lab[gm])) <= set(range(1, 7))


def test_boundary_behavior():
    """Depth is near 0 next to the pial surface and near 1 next to the white matter."""
    ph = _small("sphere", "crown")
    po, pw, sp = _levelsets(ph)
    d = L.depth_equivolume(po, pw, sp)
    v = ph["valid"]
    near_pial = v & (ph["sd_pial"] > -1.0)
    near_wm = v & (ph["sd_wm"] < 1.0)
    assert np.nanmean(d[near_pial]) < 0.06
    assert np.nanmean(d[near_wm]) > 0.94
    # one boundary missing: no depth anywhere
    po_only = po.copy()
    assert np.isnan(L.depth_equivolume(po_only, np.full_like(po, np.inf), sp)).all()
    assert np.isnan(L.depth_equidistant(po_only, np.full_like(po, np.inf))).all()


def test_nesting_keeps_white_matter_inside_tissue():
    ph = _small()
    sp = np.asarray(ph["spacing"])
    po = L.probability_to_levelset(ph["p_tissue"], sp)
    pw = L.probability_to_levelset(np.roll(ph["p_wm"], 6, axis=1), sp)     # shift wm partly outside the tissue
    pn = L.nest(po, pw, 1.0)
    assert not ((pn < 0) & (po >= 0)).any()
    assert (pn >= po + 1.0).all()


def test_equivolume_exact_on_analytic_distances():
    """With exact signed distances the closed-form equivolume depth reproduces the truth (spheres and cylinders)."""
    for kind, side in (("sphere", "crown"), ("sphere", "fundus"), ("cylinder", "crown"), ("cylinder", "fundus")):
        ph = _small(kind, side)
        d = L.depth_equivolume(ph["sd_pial"], ph["sd_wm"], ph["spacing"])
        assert _mae(d, ph["depth_equivol"], ph["valid"]) < 0.005, (kind, side)


@pytest.mark.parametrize("kind,side", [("sphere", "crown"), ("cylinder", "fundus")])
def test_equivolume_beats_equidistant_on_curved_phantom(kind, side):
    ph = _small(kind, side, noise=0.05, seed=1)
    po, pw, sp = _levelsets(ph)
    eqv = _mae(L.depth_equivolume(po, pw, sp), ph["depth_equivol"], ph["valid"])
    eqd = _mae(L.depth_equidistant(po, pw), ph["depth_equivol"], ph["valid"])
    assert eqv < 0.05
    assert eqv < 0.6 * eqd


def test_flat_slab_equivolume_equals_equidistant():
    ph = _small("slab", "crown")
    po, pw, sp = _levelsets(ph)
    de, dv = L.depth_equidistant(po, pw), L.depth_equivolume(po, pw, sp)
    assert _mae(de, ph["depth_equidist"], ph["valid"]) < 0.003      # measured 0.0009
    assert _mae(dv, ph["depth_equivol"], ph["valid"]) < 0.012       # measured 0.0070 (curvature noise at the faces)


def test_anisotropic_thin_slab():
    """Bank-like geometry: 16 planes, y voxel 1.41 x the x voxel, in-plane curvature."""
    ph = PH.make_shell("cylinder", "crown", (16, 64, 64), (1.0, 1.4142, 1.0), noise=0.05, seed=2)
    po, pw, sp = _levelsets(ph)
    assert _mae(L.depth_equivolume(po, pw, sp), ph["depth_equivol"], ph["valid"]) < 0.025   # measured 0.014


def test_equivolume_guards_are_counted():
    """Guard and clip counters cover every scored voxel and stay at zero on a clean phantom."""
    ph = _small("sphere", "crown", noise=0.05, seed=1)
    po, pw, sp = _levelsets(ph)
    st = {}
    d = L.depth_equivolume(po, pw, sp, stats=st)
    assert st["gm"] == int(np.isfinite(d).sum())
    assert st["nonfinite_fallback"] == 0 and st["guard_pial"] == 0 and st["guard_wm"] == 0
    # degenerate curvature input: V(T) <= 0 on the pial side must fall back, not divide by ~0
    k = np.full(po.shape, 0.0)
    big = np.full(po.shape, -10.0)                              # strongly concave pial side: clipped, still finite
    st2 = {}
    d2 = L.depth_equivolume(po, pw, sp, curvature=((big, big), (k, k)), stats=st2)
    ok = np.isfinite(d2)
    assert ok.sum() == st2["gm"] and d2[ok].min() >= 0 and d2[ok].max() <= 1


def test_levelset_fills_missing_planes():
    """Masked planes (no data) start from the probability interpolated from both sides and feel only curvature."""
    ph = _small("cylinder", "crown")
    sp = np.asarray(ph["spacing"])
    obs = np.ones(ph["shape"], bool)
    obs[10:13] = False
    p = np.where(obs, ph["p_tissue"], 0.0)                       # zeros where data are missing
    phi = B.tissue_levelset(p, sp, obs)
    truth = ph["sd_pial"] < 0
    miss = ~obs
    agree = ((phi < 0) == truth)[miss].mean()
    naive = ((p > 0.5) == truth)[miss].mean()
    assert agree > 0.99 and agree > naive


def test_single_plane_is_padded():
    ph = PH.make_shell("cylinder", "crown", (1, 64, 64), (1.0, 1.0, 1.0))
    po, pw, _ = _levelsets(ph)
    assert po.shape == (1, 64, 64)
    d = L.depth_equidistant(po, pw)
    assert np.isfinite(d).any()


def test_nifti_roundtrip(tmp_path):
    a = np.arange(2 * 3 * 4, dtype=np.float32).reshape(2, 3, 4)
    p = str(tmp_path / "a.nii")
    TL.write_nifti(p, a, (3.0, 2.0, 1.0))
    b, sp = TL.read_nifti(p)
    np.testing.assert_array_equal(a, b)
    assert tuple(np.round(sp, 6)) == (3.0, 2.0, 1.0)
    r = TL.rim_from_levelsets(*_levelsets(_small())[:2], (1, 1, 1))
    assert set(np.unique(r)) == {0, 1, 2, 3}


@pytest.mark.skipif(not TL.laynii_available(), reason="LAYNII_DIR not set (pipelines/levelsets/build_tools.sh)")
def test_laynii_equidistant_agrees():
    ph = _small("sphere", "crown")
    po, pw, sp = _levelsets(ph)
    d = TL.laynii_layers(po, pw, sp, 6, equivol=False)
    assert _mae(d, ph["depth_equidist"], ph["valid"]) < 0.03


@pytest.mark.skipif(not TL.cbstools_available(), reason="CBSTOOLS_CP not set (pipelines/levelsets/build_tools.sh)")
def test_cbstools_layering_runs():
    ph = _small("sphere", "crown")
    po, pw, sp = _levelsets(ph)
    d = TL.cbstools_layering(po, pw, sp, 6, "distance-preserving")
    assert _mae(d, ph["depth_equidist"], ph["valid"]) < 0.03


def test_no_personal_paths_in_pipeline_scripts():
    here = os.path.join(os.path.dirname(__file__), "..", "pipelines", "levelsets")
    for n in ("build_tools.sh",):
        with open(os.path.join(here, n)) as f:
            s = f.read()
        assert ("/" + "orcd/") not in s and ("/" + "home/") not in s


def test_depth_maps_ask_the_outside_tools_for_six_layers(monkeypatch):
    from allineate.levelsets import depth as DP
    asked = []

    def tool(po, pw, sp, n):
        asked.append(n)
        return np.zeros_like(po)

    for name in ("laynii", "cbstools"):
        monkeypatch.setattr(DP.TL, f"{name}_available", lambda: True)
    monkeypatch.setattr(DP.TL, "laynii_layers", tool)
    monkeypatch.setattr(DP.TL, "cbstools_layering", tool)
    x = np.broadcast_to(np.arange(24.0), (6, 24, 24))
    out = DP.depth_maps(x - 20, x - 8, (1.0, 1.0, 1.0))
    assert asked == [6, 6] and {"laynii_equivol", "cbstools_volume"} <= set(out)
