"""Contrast-aware level-set inputs (issue #180): the viewer's transfer function, percentile windows, gamma, local
contrast, CLAHE, multi-level Otsu, multi-structure level sets and boundary agreement."""
import numpy as np
import pytest

from allineate.levelsets import contrast as C


def _view(seed=0, shape=(6, 48, 48)):
    """Log counts of a three-band phantom: background 2, a dim band 4, a bright band 6 (stripes along x), noise."""
    rng = np.random.default_rng(seed)
    v = np.full(shape, 2.0)
    v[:, :, 16:32] = 4.0
    v[:, :, 32:] = 6.0
    return v + 0.05 * rng.standard_normal(shape)


def test_display_matches_the_viewer_shader():
    l = np.array([3.0, 4.0, 6.5, 9.0, 10.0])
    u = C.display(l, 4.0, 9.0)
    assert np.allclose(u, [0.0, 0.0, 0.5, 1.0, 1.0])
    # contrast and brightness act around mid-gray, then gamma
    assert np.isclose(C.display(np.array([6.5]), 4, 9, contrast=2.0, brightness=0.1)[0], 0.6)
    assert np.isclose(C.display(np.array([6.5]), 4, 9, gamma=2.0)[0], 0.25)
    # the defaults are the shader's uicontrol defaults
    d = C.SHADER_DEFAULT
    assert (d["lo"], d["hi"], d["gamma"], d["contrast"], d["brightness"]) == (4.0, 9.0, 1.0, 1.0, 0.0)


def test_display_is_deterministic_and_bounded():
    v = _view()
    a, b = C.display(v, 3, 5, 0.5), C.display(v, 3, 5, 0.5)
    assert np.array_equal(a, b)
    assert a.min() >= 0 and a.max() <= 1


def test_window_clips_to_its_percentiles():
    v = _view()
    lo, hi = C.robust_window(v, 5, 95)
    m = C.valid_mask(v)
    assert np.isclose(lo, np.percentile(v[m], 5)) and np.isclose(hi, np.percentile(v[m], 95))
    u = C.display(v, lo, hi)
    assert np.all(u[v <= lo] == 0) and np.all(u[v >= hi] == 1)
    inside = (v > lo) & (v < hi)
    assert np.all((u[inside] > 0) & (u[inside] < 1))
    # missing data (zeros) do not enter the window
    w = v.copy()
    w[:, :8] = 0.0
    assert C.robust_window(w, 1, 99)[0] > 1.0
    # a flat view still gets hi > lo
    lo, hi = C.robust_window(np.full((2, 4, 4), 3.0))
    assert hi > lo


def test_gamma_is_monotonic():
    u = np.linspace(0, 1, 101)
    st = C.gamma_stack(u, (0.3, 0.65, 1.0, 2.15, 3.0))
    assert np.all(np.diff(st, axis=1) >= 0)                    # each gamma keeps the order of gray levels
    mid = st[:, 1:-1]
    assert np.all(np.diff(mid, axis=0) < 0)                    # larger gamma, darker (inside (0, 1))
    assert np.allclose(st[:, 0], 0) and np.allclose(st[:, -1], 1)
    assert C.GAMMAS[0] == 0.3 and C.GAMMAS[-1] == 3.0 and np.all(np.diff(C.GAMMAS) > 0)
    assert C.GAMMA_LIMITS[0] <= C.GAMMAS[0] and C.GAMMAS[-1] <= C.GAMMA_LIMITS[1]


def test_local_contrast_is_deterministic_and_shift_invariant():
    v, sp = _view(), (20.0, 10.0, 10.0)
    a = C.local_contrast(v, sp, 50.0)
    assert np.array_equal(a, C.local_contrast(v, sp, 50.0))
    assert np.allclose(C.local_contrast(v + 1.5, sp, 50.0), a, atol=1e-9)   # a gain (log shift) does not matter
    assert np.all(C.local_contrast(np.where(v > 3, v, 0.0), sp, 50.0)[v <= 3] == 0)    # 0 outside the mask
    u = C.unit_from_z(a)
    assert u.min() >= 0 and u.max() <= 1


def test_clahe_is_deterministic_and_bounded():
    pytest.importorskip("skimage")
    v, sp = _view(), (20.0, 10.0, 10.0)
    u = C.display(v, *C.robust_window(v))
    a, b = C.clahe(u, sp, 160.0), C.clahe(u, sp, 160.0)
    assert np.array_equal(a, b) and a.shape == u.shape
    assert a.min() >= 0 and a.max() <= 1
    assert C.clahe(u[0], sp, 160.0).shape == u[0].shape


def test_multi_otsu_separates_the_bands():
    v = _view()
    t = C.multi_otsu(v, 3)
    assert len(t) == 2 and 2.1 < t[0] < 3.9 and 4.1 < t[1] < 5.9
    assert np.array_equal(t, C.multi_otsu(v, 3))
    assert len(C.multi_otsu(v, 4)) == 3


def test_structure_levelsets_find_both_band_edges():
    v, sp = _view(), (20.0, 10.0, 10.0)
    t, phis = C.structure_levelsets(v, sp, k=3, evolve=dict(iters=4, alpha=1.0, beta=0.2, dt=0.4, reinit_every=2))
    assert len(phis) == 2
    x = np.arange(v.shape[2]) * sp[2]
    for phi, edge in zip(phis, (15.5 * sp[2], 31.5 * sp[2])):
        row = phi[3, 24]
        assert np.all(row[x < edge - 20] > 0) and np.all(row[x > edge + 20] < 0)   # inside = brighter side
        j = np.argmin(np.abs(row))
        assert abs(x[j] - edge) <= 15


def test_boundary_distance_and_dice():
    sp = (10.0, 10.0, 10.0)
    x = np.arange(32) * 10.0
    phi_a = np.broadcast_to(150.0 - x, (4, 8, 32)).copy()       # inside x > 150
    phi_b = np.broadcast_to(180.0 - x, (4, 8, 32)).copy()       # shifted by 30 um
    assert C.boundary_distance(phi_a, phi_a, sp) == 0.0
    assert np.isclose(C.boundary_distance(phi_a, phi_b, sp), 30.0)
    assert np.isnan(C.boundary_distance(phi_a, np.full_like(phi_a, 5.0), sp))
    assert C.dice(phi_a < 0, phi_a < 0) == 1.0 and 0 < C.dice(phi_a < 0, phi_b < 0) < 1


def test_stability_record_has_the_reference_at_zero():
    v, sp = _view(shape=(4, 32, 48)), (20.0, 10.0, 10.0)
    rec, phis = C.stability(v, sp, k=2, tissue=v > 3, evolve=dict(iters=2, alpha=1.0, beta=0.2, dt=0.4, reinit_every=2),
                            lc_sigma_um=(100.0,), clahe_tile_um=160.0)
    ref = rec["channels"][rec["reference"]]
    assert ref["boundary_distance_um"] == [0.0, 0.0] and ref["dice"] == [1.0, 1.0]
    for name, r in rec["channels"].items():
        assert len(r["thresholds"]) == 2 and len(r["nearest_to_reference"]) == 2, name
        assert r["display"]["white"] is not None
    # gamma is monotonic: on this clean phantom every gamma channel finds the reference's boundaries
    for g in ("p1-99.5/g0.45", "p1-99.5/g2.2"):
        assert max(n["distance_um"] for n in rec["channels"][g]["nearest_to_reference"]) < 15.0


def _disk(shape=(6, 64, 64), r=20, seed=0):
    """Log counts of a tissue disk (6) on background (2.5), with noise."""
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[: shape[1], : shape[2]]
    inside = (yy - shape[1] / 2) ** 2 + (xx - shape[2] / 2) ** 2 < r * r
    v = np.where(inside[None], 6.0, 2.5) + 0.05 * rng.standard_normal(shape)
    return v, np.broadcast_to(inside, shape)


def test_tissue_mask_finds_the_disk():
    v, inside = _disk()
    t = C.tissue_mask(v, (50.0, 50.0, 50.0))
    assert t.shape == v.shape and t.dtype == bool
    assert C.dice(t, inside) > 0.9
    # NaN voxels count as no data, not as tissue
    v2 = v.copy()
    v2[:, :5] = np.nan
    assert not C.tissue_mask(v2, (50.0, 50.0, 50.0))[:, :5].any()


def test_gamma_range_and_grid_edge():
    v, inside = _disk()
    # tissue in the bright end of a wide window: spreading it needs gamma > 1, up to the top of the grid
    v = np.where(inside, 6.0 + 0.3 * np.random.default_rng(1).standard_normal(v.shape), 0.5)
    lo, hi, iqr = C.gamma_range(v, inside, "p0.5-99.9")
    assert lo == 1.0 and hi > 1.0 and set(C.RANGE_GAMMAS) <= set(iqr)
    assert min(C.RANGE_GAMMAS) >= C.GAMMA_LIMITS[0] and max(C.RANGE_GAMMAS) <= C.GAMMA_LIMITS[1]
    assert (min(C.RANGE_GAMMAS), max(C.RANGE_GAMMAS)) == C.RANGE_GAMMA_LIMITS
    assert C.at_grid_edge(3.0) and C.at_grid_edge(0.3) and not C.at_grid_edge(1.0) and not C.at_grid_edge(None)
    assert C.at_grid_edge(C.best_gamma(iqr)) == (C.best_gamma(iqr) in (0.3, 3.0))
    # too little tissue: no range
    assert C.gamma_range(v, np.zeros(v.shape, bool)) == (None, None, {})


def test_empty_and_nan_views_are_flagged():
    sp = (50.0, 50.0, 50.0)
    for v in (np.zeros((4, 32, 32)), np.full((4, 32, 32), np.nan)):
        with pytest.raises(C.NoDataError):
            C.robust_window(v)
        with pytest.raises(C.NoDataError):
            C.channels(v, sp)
        with pytest.raises(C.NoDataError):
            C.stability(v, sp, k=2, tissue=np.ones(v.shape, bool))
        with pytest.raises(C.NoDataError):
            C.structure_levelsets(v, sp, 2, mask=np.zeros(v.shape, bool))


def test_structure_levelsets_ignore_nan():
    v = _view()
    v[:, :4] = np.nan
    t, phis = C.structure_levelsets(v, (50.0, 50.0, 50.0), 3)
    assert len(t) == 2 and np.isfinite(t).all()
    assert all(np.isfinite(p).all() for p in phis)


def test_clahe_masks_no_data():
    pytest.importorskip("skimage")
    v = _view()
    u = C.display(v, 1.5, 6.5)
    m = np.ones(u.shape, bool)
    m[:, :8] = False
    out = C.clahe(u, (50.0, 50.0, 50.0), tile_um=800.0, mask=m)
    assert (out[:, :8] == 0).all() and out[:, 8:].max() > 0
    # with no-data voxels filled, a change in them does not change the result inside the mask
    u2 = u.copy()
    u2[:, :8] = 1.0
    assert np.allclose(C.clahe(u2, (50.0, 50.0, 50.0), tile_um=800.0, mask=m), out)


def test_channels_warn_when_clahe_is_skipped(monkeypatch):
    import builtins
    real = builtins.__import__

    def no_skimage(name, *a, **kw):
        if name.startswith("skimage"):
            raise ImportError(name)
        return real(name, *a, **kw)
    monkeypatch.setattr(builtins, "__import__", no_skimage)
    with pytest.warns(RuntimeWarning, match="CLAHE"):
        ch = C.channels(_view(), (50.0, 50.0, 50.0))
    assert "clahe" not in ch


def test_boundary_distance_stats_p95():
    z = np.arange(20, dtype=np.float64)[:, None, None] * np.ones((1, 8, 8))
    a, b = z - 10.0, z - 12.0                                    # parallel planes 2 um apart
    s = C.boundary_distance_stats(a, b, (1.0, 1.0, 1.0))
    assert np.isclose(s["mean"], 2.0) and np.isclose(s["p95"], 2.0)
    assert np.isclose(C.boundary_distance(a, b, (1.0, 1.0, 1.0)), s["mean"])
    assert np.isnan(C.boundary_distance_stats(a, np.full(a.shape, np.nan), (1.0, 1.0, 1.0))["p95"])


def test_stable_windows_use_same_index_distances():
    rec = dict(views=dict(
        v1=dict(stain="YO", level=6, spacing_um=[100.0, 100.0, 100.0], channels={
            "p1-99.5/g1": dict(boundary_distance_um=[0.0, 0.0, 0.0]),
            "p5-95/g1": dict(boundary_distance_um=[50.0, 20.0, 90.0]),
            "lower/g1": dict(boundary_distance_um=[10.0, 10.0, 300.0],         # second boundary moved > 1 voxel
                             nearest_to_reference=[dict(index=0, distance_um=10.0), dict(index=1, distance_um=10.0),
                                                   dict(index=1, distance_um=40.0)]),
            "lc300": dict(boundary_distance_um=[0.0, 0.0, 0.0])})))
    st = C.stable_windows(rec)
    assert st[("YO", 6)]["tested"] == ["lower/g1", "p1-99.5/g1", "p5-95/g1"]           # windows only, by name
    assert st[("YO", 6)]["stable"] == ["p1-99.5/g1", "p5-95/g1"]
    assert st[("YO", 6)]["views"] == 1 and st[("all", None)]["stable"] == ["p1-99.5/g1", "p5-95/g1"]


def test_contour_classes_tell_seams_from_edges():
    from allineate.levelsets import contrast_figs as F
    sp = (100.0, 100.0, 100.0)
    yy, xx = np.mgrid[:4, :40, :40][1:]
    yy, xx = np.broadcast_to(yy, (4, 40, 40)), np.broadcast_to(xx, (4, 40, 40))
    phi_t = (xx - 30.0) * 100.0                     # tissue for x < 30 (edge along y)
    seam = (yy - 20.0) * 100.0                      # a contour on the seam row 20
    edge = (xx - 29.0) * 100.0                      # a contour one voxel inside the edge, parallel to it
    c = F.contour_classes([seam, edge], phi_t, [20], sp)
    assert c[0]["seam_parallel"] > 0.9 and c[0]["edge_parallel"] < 0.2
    assert c[1]["edge_parallel"] > 0.9 and c[1]["seam_parallel"] < 0.2


def test_cli_errors(capsys):
    from allineate.levelsets.__main__ import _views, main
    with pytest.raises(SystemExit) as e:
        main(["contrast", "--manifest", "m", "--bank", "b", "--out", "o", "--k", "1"])
    assert e.value.code == 2 and ">= 2" in capsys.readouterr().err
    with pytest.raises(SystemExit) as e:
        main(["contrast-ranges", "--manifest", "m", "--bank", "b", "--out", "o"])        # --stability is required
    assert e.value.code == 2 and "--stability" in capsys.readouterr().err
    with pytest.raises(SystemExit) as e:
        main(["contrast-figures", "--manifest", "m", "--bank", "b", "--out", "o"])
    assert "--stability-dir" in capsys.readouterr().err
    with pytest.raises(SystemExit, match="unknown view id"):
        _views({"a": {}}, ["a", "nope"])
