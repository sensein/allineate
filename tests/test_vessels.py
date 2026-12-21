"""LEC vessel tools (issue #225): skeleton statistics, clDice / skeleton recall, the weak vessel rule."""
import numpy as np
import pytest

pytest.importorskip("skimage")

from hwseg.synth import vessels as VS  # noqa: E402


def _tube(shape=(16, 64, 64), r=2.5, axis_x=True):
    z, y, x = np.indices(shape)
    c = np.array(shape) / 2
    return ((z - c[0]) ** 2 + (y - c[1]) ** 2) <= r ** 2 if axis_x else ((z - c[0]) ** 2 + (x - c[2]) ** 2) <= r ** 2


def test_skeleton_stats_straight_tube():
    m = _tube()
    st = VS.skeleton_stats(m, (1.0, 1.0, 1.0))
    vol_mm3 = m.size * 1e-9
    # one centreline along x: about 64 um of vessel (ends trimmed by skeletonization)
    assert 40e-3 / vol_mm3 < st["length_density"] < 66e-3 / vol_mm3
    assert st["branch_density"] == 0
    assert 1.5 < np.median(st["radii"]) < 3.5


def test_vessel_metrics_perfect_and_empty():
    t = _tube()
    perfect = VS.summarize_metrics([VS.vessel_metrics(t.astype(np.float32), t)])
    assert perfect["dice"] == pytest.approx(1.0)
    assert perfect["cldice"] == pytest.approx(1.0)
    assert perfect["skeleton_recall"] == pytest.approx(1.0)
    empty = VS.summarize_metrics([VS.vessel_metrics(np.zeros(t.shape, np.float32), t)])
    assert empty["dice"] == 0 and empty["skeleton_recall"] == 0


def test_vessel_metrics_thin_prediction_keeps_skeleton_recall():
    """A prediction thinner than the truth along the same centreline: low Dice, high skeleton recall (clDice's point)."""
    t = _tube(r=3.5)
    thin = _tube(r=1.0)
    s = VS.summarize_metrics([VS.vessel_metrics(thin.astype(np.float32), t)])
    assert s["dice"] < 0.3
    assert s["skeleton_recall"] > 0.8 and s["skeleton_precision"] > 0.8


def test_vessel_rule_finds_bright_tube():
    rng = np.random.default_rng(0)
    t = _tube(r=3.0)
    v = 5.0 + rng.normal(0, 0.05, t.shape) + 1.0 * t
    m = VS.vessel_rule(v.astype(np.float32), (1.0, 1.0, 1.0))
    assert (m & t).sum() / t.sum() > 0.7
    # the 1 um smoothing widens the mask by up to three voxels; nothing appears away from the tube
    assert not (m & ~_tube(r=7.0)).any()


def test_vessel_domains_heldout_beyond():
    a, b = VS.VESSEL_DOMAINS["lec"], VS.VESSEL_DOMAINS["heldout"]
    assert b.radius[0] >= a.radius[1] and b.tortuosity[0] >= a.tortuosity[1] and b.wall_um[0] >= a.wall_um[1]
    assert len({VS.SEEDS[k] for k in VS.SEEDS}) == len(VS.SEEDS)


def test_set_seeds_skip_dropped_and_keep_size():
    for which, n in (("val", 30), ("test", 60), ("heldout", 60)):
        seeds = VS.set_seeds(which, n)
        assert len(seeds) == n == len(set(seeds))
        assert not set(seeds) & VS.DROPPED_SEEDS
        assert seeds[0] >= VS.SEEDS[which]
