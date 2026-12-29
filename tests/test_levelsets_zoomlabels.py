"""Issue #209 stage 1: cell-density channel, density-named gray/white matter, depth bands from the density profile,
per-zoom availability and ignore masks, and the density phantom."""
import numpy as np

from allineate.levelsets import density as D
from allineate.levelsets import phantom as PH
from allineate.levelsets import zoomlabels as ZL


# ------------------------------------------------------------------------------------------------ density


def _blobs(shape=(2, 160, 160), sp=(20.0, 5.0, 5.0), n=60, d_um=12.0, seed=0):
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[:shape[1], :shape[2]]
    x = np.full(shape, 3.0)
    pts = []
    for z in range(shape[0]):
        for _ in range(n):
            cy, cx = rng.uniform(15, shape[1] - 15, 2)
            s = d_um / (2 * np.sqrt(2)) / sp[1]
            x[z] += 1.5 * np.exp(-((yy - cy) ** 2 + (xx - cx) ** 2) / (2 * s * s))
            pts.append((z, cy, cx))
    x += rng.normal(0, 0.03, shape)
    return x, sp, pts


def test_detect_finds_planted_blobs():
    x, sp, pts = _blobs()
    det = D.detect(x, sp, tissue=np.ones(x.shape, bool), margin_um=0.0)
    found = np.stack([det["z"], det["y"], det["x"]], 1).astype(float)
    hit = 0
    for z, cy, cx in pts:
        m = found[found[:, 0] == z]
        if m.size and np.min(np.hypot(m[:, 1] - cy, m[:, 2] - cx)) < 3:
            hit += 1
    assert hit / len(pts) > 0.8                              # overlapping blobs may merge
    assert det["z"].size < 1.5 * len(pts)
    assert det["record"]["blobs"] == det["z"].size


def test_segment_profile_and_merge():
    rng = np.random.default_rng(1)
    P = np.concatenate([np.zeros(12), np.ones(14), np.zeros(14)])[:, None] + rng.normal(0, 0.05, (40, 1))
    cuts, rec = D.segment_profile(P, k_max=6, min_len=3)
    assert {12, 26} <= set(cuts)                          # BIC may add a cut inside noise ...
    assert ZL.merge_segments(P, cuts, ["log_density"], np.array([0.05]), z_min=4.0) == [12, 26]  # ... merged here
    # a step below the effect floor (0.15 for log density) is merged even where BIC would keep it
    Q = np.concatenate([np.zeros(12), np.ones(14), np.full(14, 1.08)])[:, None] + rng.normal(0, 0.01, (40, 1))
    assert ZL.merge_segments(Q, [12, 26], ["log_density"], np.array([0.01]), z_min=4.0) == [12]
    # a step above the floor but within the noise is merged too
    assert ZL.merge_segments(P, [12, 26], ["log_density"], np.array([2.0]), z_min=4.0) == []


def test_name_by_density_and_intensity_check():
    rng = np.random.default_rng(2)
    x = np.concatenate([rng.normal(3, 0.3, 500), rng.normal(5, 0.3, 500)])
    inner = np.arange(1000) < 500
    call, rec = ZL.name_by_density(x, inner, ~inner)
    assert call == "white_matter" and rec["effect"] < -3
    call2, _ = ZL.name_by_density(x, ~inner, inner)
    assert call2 is None
    chk = ZL.intensity_check(dict(rule="inner dimmer by >= 0.5", effect=1.2, min_effect=0.5), call)
    assert chk["inner_brighter"] and not chk["rule_names_wm"] and chk["agrees"] is False


# ------------------------------------------------------------------------------------------------ geometry


def test_resample_corner_origin():
    src = np.arange(2 * 4 * 4, dtype=float).reshape(2, 4, 4)
    out, ok = ZL.resample(src, (10, 10, 10), (0, 0, 0), (2, 8, 8), (10, 5, 5), (0, 0, 0), order=0)
    assert ok.all() and out[0, 0, 0] == src[0, 0, 0] and out[0, 7, 7] == src[0, 3, 3] and out[1, 2, 3] == src[1, 1, 1]
    out, ok = ZL.resample(src, (10, 10, 10), (0, 0, 0), (2, 4, 4), (10, 10, 10), (0, 20, 0), order=1)
    assert ok[:, :2].all() and not ok[:, 3].any() and np.isnan(out[:, 3]).all()
    assert np.allclose(out[:, :2], src[:, 2:])


def test_band_map_and_clean_mask():
    d = np.linspace(0, 1, 100)[None, None, :].repeat(3, 1)
    gm = np.ones(d.shape, bool)
    b = ZL.band_map(d, gm, [0.3, 0.6])
    assert set(np.unique(b)) == {1, 2, 3} and b[0, 0, 0] == 1 and b[0, 0, -1] == 3
    m = np.zeros((1, 50, 50), bool)
    m[0, 10:40, 10:40] = True
    m[0, 2, 2] = True                                      # a speck
    m[0, 25, 25] = False                                   # a hole
    c = ZL.clean_mask(m, np.ones(m.shape, bool), (10, 10, 10), min_mm2=0.01)
    assert not c[0, 2, 2] and c[0, 25, 25] and c[0, 20, 20]


def _ctx(named=True, K=3):
    """A hand-made context: a coarse grid (4 x 8 x 8 at 80 um) with tissue in y >= 2 and white matter in y >= 5, and a
    fine grid 8x finer in-plane with three depth bands."""
    csp = np.array([80.0, 80.0, 80.0])
    yy = (np.arange(8)[None, :, None] + 0.5) * 80.0 * np.ones((4, 8, 8))
    phi_p = 160.0 - yy
    phi_w = 400.0 - yy if named else np.full(yy.shape, np.inf)
    lab = np.where(phi_p < 0, 2, 0).astype(np.int8)
    if named:
        lab[phi_w < 0] = 3
    coarse = dict(labels=lab, phi_pial=phi_p, phi_wm=phi_w, call="white_matter" if named else None,
                  naming=dict(validated=named),
                  norm=dict(valid=np.ones(yy.shape, bool)), band=np.zeros(yy.shape, bool))
    fsp = np.array([80.0, 10.0, 10.0])
    fy = (np.arange(64)[None, :, None] + 0.5) * 10.0 * np.ones((4, 64, 64))
    fp, fw = 160.0 - fy, (400.0 - fy if named else np.full(fy.shape, np.inf))
    gm = (fp < 0) & (fw >= 0)
    depth = np.where(gm, (fy - 160.0) / 240.0, np.nan)
    band = ZL.band_map(depth, gm, list(np.linspace(0, 1, K + 1)[1:-1]))
    fine = dict(phi_pial=fp, phi_wm=fw, coarse_band=np.zeros(fy.shape, bool), band=band, depth=depth,
                record=dict(K=K, boundaries=list(np.linspace(0, 1, K + 1)[1:-1]), thickness_um=240.0))
    return dict(coarse=coarse, coarse_spacing=csp, coarse_origin=np.zeros(3), fine=fine, fine_spacing=fsp,
                fine_origin=np.zeros(3))


def test_view_labels_availability_and_ignore(monkeypatch):
    monkeypatch.setattr(ZL, "NAMING_VALIDATED", True)
    ctx = _ctx()
    fine = ZL.view_labels(ctx, (4, 64, 64), (80.0, 10.0, 10.0), (0, 0, 0))
    assert fine["available"] == dict(background=True, tissue=True, gray_matter=True, white_matter=True,
                                     depth_bands=True, n_bands=3)
    assert set(np.unique(fine["region"])) == {0, 2, 3}
    assert set(np.unique(fine["depth"][fine["region"] == 2])) == {1, 2, 3}
    assert fine["ignore_region"][:, 16].all()              # the pial boundary row (y = 160 um) is ignored
    assert not fine["ignore_region"][:, 30].any()
    assert fine["ignore_depth"][fine["region"] != 2].all()
    coarse = ZL.view_labels(ctx, (4, 8, 8), (80.0, 80.0, 80.0), (0, 0, 0))
    assert not coarse["available"]["depth_bands"] and coarse["ignore_depth"].all()  # 80 um: no depth bands
    assert coarse["available"]["white_matter"]
    # a view half outside the context: the outside half is ignored
    half = ZL.view_labels(ctx, (4, 8, 8), (80.0, 80.0, 80.0), (0, 0, 320.0))
    assert half["ignore_tissue"][..., 4:].all() and not half["ignore_tissue"][..., :4].all()
    # white matter not named: gray and white matter are not available, every tissue voxel is ignored for regions
    un = ZL.view_labels(_ctx(named=False), (4, 64, 64), (80.0, 10.0, 10.0), (0, 0, 0))
    assert not un["available"]["gray_matter"] and not un["available"]["white_matter"]
    assert not un["available"]["depth_bands"]
    assert un["ignore_region"][un["region"] == 1].all() and (un["region"] != 3).all()


# ------------------------------------------------------------------------------------------------ phantom


def test_density_geometry_varies_and_is_deterministic():
    gs = [PH.draw_density_geometry(s, "crown") for s in range(6)]
    assert PH.draw_density_geometry(3, "crown") == gs[3]
    assert len({len(g["band_fractions"]) for g in gs}) > 1
    assert len({round(g["thickness_um"]) for g in gs}) == 6
    for g in gs:
        assert np.isclose(sum(g["band_fractions"]), 1.0)
        assert g["wm_large"] <= min(g["band_large"]) / 5 + 1e-9
    f = PH.draw_density_geometry(0, "fundus")
    assert f["r_pial_frac"] < 0.4 <= gs[0]["r_pial_frac"]


def test_density_phantom_small():
    a = PH.density_phantom(5, "crown", coarse_shape=(1, 24, 24), factor=4)
    b = PH.density_phantom(5, "crown", coarse_shape=(1, 24, 24), factor=4)
    assert np.array_equal(a["fine"]["l"], b["fine"]["l"])
    f = a["fine"]
    assert f["l"].shape == (1, 96, 96) and a["coarse"]["l"].shape == (1, 24, 24)
    assert set(np.unique(f["labels"])) <= {-1, 0, 1, 2}
    gm = f["labels"] == 1
    assert (f["band"][gm] >= 1).all() and (f["band"][~gm] == 0).all()
    assert f["band_edges"][0] == 0 and f["band_edges"][-1] == 1


def test_end_to_end_phantom():
    from allineate.levelsets import zoomlabels_eval as E
    rows, out = E.phantom_case(0, "crown")
    r = {(x["task"], x["method"]): x for x in rows}
    new = r[("coarse GM/WM", "new (density split, density naming)")]
    assert new["wm_named"] and new["balanced_accuracy"] > 0.9
    assert r[("depth bands", "new (density change points)")]["balanced_accuracy"] > 0.8


def test_vasculature_stain_gets_tissue_only():
    ph = PH.density_phantom(0, "crown", coarse_shape=(2, 48, 48), factor=2)
    c = ph["coarse"]
    fake = {k: np.ones(c["l"].shape) for k in ("cell_density", "large_density", "large_fraction", "log_diameter")}
    out = ZL.coarse_labels(c["l"], c["spacing"], "LEC", fake)
    assert out["call"] is None and "not a cell" in out["naming"]["reason"]
    assert "large_density" not in out["stack_names"] and set(np.unique(out["labels"])) <= {0, 1}
    assert "LEC" not in ZL.CELL_STAINS and set(ZL.CELL_STAINS) == {"YO", "NN"}


def test_unvalidated_naming_is_unavailable():
    ctx = _ctx()
    ctx["coarse"]["naming"] = dict(validated=False)        # a call without a passed naming test is not trusted
    out = ZL.view_labels(ctx, (4, 64, 64), (80.0, 10.0, 10.0), (0, 0, 0))
    assert not out["available"]["gray_matter"] and not out["available"]["white_matter"]
    assert not out["available"]["depth_bands"] and (out["region"] != 3).all()


def test_split_detections_are_disjoint_halves():
    n = 1000
    det = dict(z=np.zeros(n, np.int32), y=np.arange(n, dtype=np.int32), x=np.zeros(n, np.int32),
               diameter_um=np.full(n, 8.0, np.float32), response=np.ones(n, np.float32), record={})
    a, b = D.split_detections(det)
    assert a["y"].size + b["y"].size == n and not set(a["y"]) & set(b["y"])
    assert 400 < a["y"].size < 600
    a2, _ = D.split_detections(det)
    assert np.array_equal(a["y"], a2["y"])


def test_split_test_needs_a_real_and_deep_difference():
    rng = np.random.default_rng(3)
    shape = (1, 40, 40)
    deep = np.ones(shape, bool)
    edge = np.broadcast_to(np.arange(40, dtype=float)[None, :, None], shape).copy()   # deeper with y
    cand = edge >= 30
    # no difference on the test half: fails whatever the candidate
    x0 = rng.normal(5, 0.3, shape)
    assert not ZL.split_test(x0, cand, deep, edge)[0]
    # lower and deeper: passes; lower but shallow (a sparse superficial band): fails
    x1 = np.where(cand, x0 - 2, x0)
    ok, rec = ZL.split_test(x1, cand, deep, edge)
    assert ok and rec["effect"] < -3 and rec["depth_ratio"] > 1
    shallow = edge < 10
    x2 = np.where(shallow, x0 - 2, x0)
    assert not ZL.split_test(x2, shallow, deep, edge)[0]
    # a sparse lamina with denser tissue beneath it (deeper than the rest, but not the deepest): fails
    lamina = (edge >= 20) & (edge < 32)
    x3 = np.where(lamina, x0 - 2, x0)
    ok3, rec3 = ZL.split_test(x3, lamina, deep, edge)
    assert not ok3 and rec3["depth_ratio"] > 1 and rec3["deepest_fraction"] < 0.5


def test_no_white_matter_phantom_is_not_named():
    from allineate.levelsets import zoomlabels_eval as E
    rows, out = E.phantom_case(0, "crown", nowm="homogeneous")
    new = [r for r in rows if r["method"].startswith("new")][0]
    assert not new["wm_named"] and out["new"]["naming"]["validated"] is False


def test_gray_white_unavailable_by_default():
    assert ZL.NAMING_VALIDATED is False
    out = ZL.view_labels(_ctx(), (4, 64, 64), (80.0, 10.0, 10.0), (0, 0, 0))
    assert out["available"]["tissue"] and not out["available"]["gray_matter"]
    assert not out["available"]["depth_bands"] and out["ignore_region"][out["region"] >= 1].all()
    assert out["record"]["naming_passed"] and not out["record"]["naming_validated"]
