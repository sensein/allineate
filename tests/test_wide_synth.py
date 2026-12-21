"""Issue #225: widened synthetic geometry, the new held-out geometry, nuclear stains only, range measurement."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from hwseg.synth import generator as G

ROOT = Path(__file__).resolve().parents[1]
RANGED = ("diameter_factor", "density_factor", "axis_ratio", "shape_noise")


def _rng(d, k):
    v = getattr(d, k)
    return (v, v) if np.isscalar(v) else tuple(v)


def test_wide_covers_old_heldout_and_new_heldout_is_beyond():
    w, h1, h2 = G.WIDE, G.HELDOUT_V1, G.HELDOUT_V2
    for k in RANGED:                                        # the old held-out geometry is in range for v3
        assert _rng(w, k)[0] <= _rng(h1, k)[0] and _rng(h1, k)[1] <= _rng(w, k)[1], k
    for k in RANGED:                                        # v2's ranges too
        assert _rng(w, k)[0] <= _rng(G.DOMAIN, k)[0] and _rng(G.DOMAIN, k)[1] <= _rng(w, k)[1], k
    assert h2.diameter_factor[0] > w.diameter_factor[1]
    assert h2.axis_ratio[0] < w.axis_ratio[0] and h2.axis_ratio[1] > w.axis_ratio[1]
    assert h2.shape_noise[0] > w.shape_noise[1]
    assert h2.hard_core[1] < w.hard_core[0]
    assert h2.cluster_size[0] > w.cluster_size[1] and h2.cluster_spread[1] <= w.cluster_spread[0]
    assert h2.cluster_p == 1.0 and set(G.DOMAINS) >= {"v2", "heldout", "wide", "heldout2"}


def test_new_geometry_seeds_are_held_out_and_disjoint():
    from hwseg.synth import evaluate as EV
    from hwseg.synth import robust as R
    from hwseg.synth import train as T
    held = range(*T.HELD_OUT_SEEDS)
    sets = {g: {s for s, _, _ in EV.volume_seeds(EV.EVAL_SEED_BASE + EV.GEOMETRY_SEED_OFFSET[g], 100)}
            for g in EV.GEOMETRIES}
    sets["val"] = {s for s, _, _ in EV.volume_seeds(EV.VAL_SEED_BASE, 100)}
    sets["robust"] = {s for w in R.SEED_BASES for s, _, _ in R.volume_jobs(w, 100)}
    sets["negative"] = {EV.EVAL_SEED_BASE + EV.NEGATIVE_SEED_OFFSET + k for k in range(300)}
    names = sorted(sets)
    for i, a in enumerate(names):
        assert all(s in held for s in sets[a]), a
        for b in names[i + 1:]:
            assert not sets[a] & sets[b], (a, b)


@pytest.fixture(scope="module")
def priors():
    from hwseg.synth import priors as PR
    return PR.load()


def test_wide_and_heldout2_generate_clusters(priors):
    a = G.generate(3, (8, 48, 48), priors, "YO", domain=G.WIDE)
    b = G.generate(3, (8, 48, 48), priors, "YO", domain=G.WIDE)
    assert np.array_equal(a["image"], b["image"]) and np.array_equal(a["inst"], b["inst"])
    assert "hard_core" in a["meta"]
    c = G.generate(4, (8, 48, 48), priors, "NN", domain=G.HELDOUT_V2)
    assert "cluster" in c["meta"] and c["inst"].max() > 0


def test_v2_draws_unchanged_by_new_fields(priors):
    """Ranged hard core and clustering draw only for domains that use them: v2's volumes are as before."""
    import dataclasses
    a = G.generate(7, (8, 48, 48), priors, "YO")
    b = G.generate(7, (8, 48, 48), priors, "YO", domain=dataclasses.replace(G.DOMAIN, cluster_p=0.0))
    assert np.array_equal(a["image"], b["image"]) and "cluster" not in a["meta"] and "hard_core" not in a["meta"]


def test_place_centers_cluster_keeps_count_and_box():
    rng = np.random.default_rng(0)
    c, r = G.place_centers(rng, (40.0, 200.0, 200.0), 3.0, 2e5, 0.3, cluster=(10.0, 6.0))
    assert len(c) > 50 and (c >= -3.0 - 1e-9).all() and (c <= np.array([43.0, 203.0, 203.0]) + 1e-9).all()


def test_v3_configs_nuclear_only_and_v2_hash_kept():
    from hwseg.synth import train as T
    for m in ("3", "2"):
        cfg = T.load(ROOT / "train" / "synth" / "configs" / f"det{m}d_v3.yaml")
        assert cfg["synth"]["stains"] == list(G.NUCLEAR) and cfg["synth"]["domain"] == "wide"
        names = [a["name"] for a in T.SynthNuclei(cfg).augment]
        assert "display" in names
    v2 = T.load(ROOT / "train" / "synth" / "configs" / "det3d.yaml")
    assert T.synth_hash(v2) == T.synth_hash(T.load(ROOT / "train" / "synth" / "configs" / "det3d.yaml",
                                                   ["synth.domain=v2"]))
    assert T.synth_hash(v2) != T.synth_hash(T.load(ROOT / "train" / "synth" / "configs" / "det3d.yaml",
                                                   ["synth.domain=wide"]))
    with pytest.raises(ValueError):
        T.load(None, ["synth.domain=nope"])


def test_negative_volumes_have_no_nuclei(priors):
    import dataclasses
    s = G.generate(5, (8, 48, 48), priors, "LEC", domain=dataclasses.replace(G.DOMAIN, density_factor=(1e-9, 1e-9)))
    assert s["inst"].max() == 0 and s["meta"]["vessels"] >= 1          # lectin: vessels, no nuclei


def test_instance_stats_touching_fill_and_u50():
    from hwseg.synth import ranges as R
    inst = np.zeros((6, 40, 40), np.uint16)
    inst[1:5, 5:15, 5:15] = 1
    inst[1:5, 5:15, 15:25] = 2                     # shares a face with 1
    inst[1:5, 28:36, 28:36] = 3
    tissue = np.ones_like(inst, bool)
    v = np.where(inst > 0, 2.0, 1.0).astype(np.float32)
    st = R.instance_stats(v, inst, tissue, (2.0, 1.0, 1.0))
    assert st["count"] == 3 and st["touching"] == pytest.approx(2 / 3)
    assert st["fill"] == pytest.approx((inst > 0).mean())
    assert st["u50"] == pytest.approx(0.0)         # the median is still background
    assert min(st["nn_norm"]) < 1.2 and len(st["diameters"]) == 3
    s = R.summarize([dict(st, stain="YO", level=0)])
    assert s["views"] == 1 and s["touching"]["p50"] == pytest.approx(2 / 3)


def test_domain_mixture_config():
    from hwseg.synth import train as T
    cfg = T.load(ROOT / "train" / "synth" / "configs" / "det3d_v3mix.yaml")
    ds = T.SynthNuclei(cfg)
    assert len(ds.domains) == 2 and np.allclose(ds.domain_p, [0.5, 0.5])
    with pytest.raises(ValueError):
        T.load(None, ["synth.domain={v2: 1.0, nope: 1.0}"])
