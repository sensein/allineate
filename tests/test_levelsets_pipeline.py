"""Issue #188: normalization (seams, bias, edge falloff, no-data masking), per-level features, region-based level
sets (multiphase Chan-Vese, geodesic active contour, edge band, nesting) and the artifact phantom."""
import numpy as np
import pytest

from allineate.levelsets import core as L
from allineate.levelsets import features as FE
from allineate.levelsets import normalize as N
from allineate.levelsets import phantom as PH
from allineate.levelsets import pipeline as PL
from allineate.levelsets import regions as R

SP = (82.0, 116.0, 82.0)


@pytest.fixture(scope="module")
def ph():
    return PH.artifact_phantom(seed=0)


@pytest.fixture(scope="module")
def run(ph):
    """the pipeline on the artifact phantom, once for the tests that look at it (about 6 s a run)"""
    return PL.run_view(ph["l"], np.asarray(ph["spacing"]), "YO", seam_rows=ph["seam_rows"])


# ------------------------------------------------------------------------------------------------ phantom


def test_artifact_phantom_is_deterministic_and_labelled(ph):
    again = PH.artifact_phantom(seed=0)
    assert np.array_equal(ph["l"], again["l"])
    assert set(np.unique(ph["labels"])) == {-1, 0, 1, 2}
    assert not ph["valid"].all() and (ph["l"][~ph["valid"]] == 0).all()
    clean = PH.artifact_phantom(seed=0, artifacts=())
    assert clean["valid"].all() and clean["seam_rows"] == ()
    # the edge artifact makes the gray-matter rim dimmer than white matter (the bank-rule failure)
    e = PH.artifact_phantom(seed=0, artifacts=("edge",))
    rim = (e["labels"] == 1) & (e["sd_pial"] > -150)
    assert np.median(e["l"][rim]) < np.median(e["l"][e["labels"] == 2])


# ---------------------------------------------------------------------------------------------- normalize


def test_seam_steps_are_found_and_removed():
    rng = np.random.default_rng(0)
    x = 5.0 + 0.05 * rng.standard_normal((4, 60, 50)) + np.linspace(0, 0.3, 60)[None, :, None]
    x[:, 30:] += 0.4
    v = np.ones(x.shape, bool)
    st = N.seam_steps(x, v, [30])
    assert st[0]["applied"] and abs(st[0]["step"] - 0.4) < 0.05
    y, _ = N.correct_steps(x, st, 1, v)
    s2 = N.seam_steps(y, v, [30])
    assert abs(s2[0]["step"]) < 0.05
    # a row without a step is not applied; a smooth gradient is not a step
    assert not N.seam_steps(x, v, [15])[0]["applied"]
    assert [d["index"] for d in N.detect_steps(x, v, 1)] == [30]
    assert N.detect_steps(x, v, 2) == []


def test_detect_steps_finds_a_partial_block_and_not_a_tissue_edge():
    rng = np.random.default_rng(9)
    x = 5.0 + 0.05 * rng.standard_normal((4, 120, 80))
    t = np.zeros(x.shape, bool)
    t[:, :50] = True                                            # a straight tissue edge at row 50
    x[~t] = 2.0 + 0.05 * rng.standard_normal(int((~t).sum()))
    x[:, 64:100, 10:50] += 0.4                                   # a block in the background
    v = np.ones(x.shape, bool)
    rows = N.detect_steps(x, v, 1, t)
    assert sorted(d["index"] for d in rows) == [64, 100]
    cols = N.detect_steps(x, v, 2, t)
    assert sorted(d["index"] for d in cols) == [10, 50]
    y = x - N.integrate_steps(x.shape[1:], rows + cols)[None]
    blk = np.zeros(x.shape, bool)
    blk[:, 64:100, 10:50] = True
    assert abs(np.median(y[blk]) - np.median(y[~t & ~blk])) < 0.1
    assert abs(np.median(y[t]) - np.median(y[~t & ~blk]) - 3.0) < 0.1     # the tissue step is left alone


def test_bias_field_recovers_a_plane_and_ignores_compact_structure():
    rng = np.random.default_rng(1)
    shape = (3, 64, 64)
    yy, xx = np.meshgrid(np.linspace(-1, 1, 64), np.linspace(-1, 1, 64), indexing="ij")
    truth = 0.4 * xx - 0.2 * yy
    x = 5.0 + truth[None] + 0.05 * rng.standard_normal(shape)
    x[:, 20:30, 20:30] -= 1.0                                   # a compact dim structure must not pull the field
    t = np.ones(shape, bool)
    f, rec = N.bias_field(x, t, SP, order=1, classes=1)
    err = (f - (truth[None] - np.median(truth)))
    assert np.abs(err).max() < 0.05 and rec["method"] == "polynomial"


def test_class_conditional_bias_does_not_absorb_a_class_layout():
    rng = np.random.default_rng(10)
    shape = (3, 64, 64)
    _, xx = np.meshgrid(np.linspace(-1, 1, 64), np.linspace(-1, 1, 64), indexing="ij")
    truth = 0.25 * xx
    x = 5.0 + truth[None] + 0.05 * rng.standard_normal(shape)
    x[:, :32] -= 0.5                                            # a dimmer class over the top half (white matter)
    t = np.ones(shape, bool)
    plain, _ = N.bias_field(x, t, SP, order=1, classes=1)
    cond, rec = N.bias_field(x, t, SP, order=1, classes=2)
    ref = truth[None] - np.median(truth)
    assert np.abs(plain - ref).max() > 0.2                      # the plain fit takes the layout for a y gradient
    assert np.abs(cond - ref).max() < 0.06 and rec["classes"] == 2


def test_edge_distance_ignores_box_faces_and_missing_data():
    t = np.zeros((2, 40, 40), bool)
    t[:, 10:, :] = True                                         # tissue from row 10 to the box face
    v = np.ones(t.shape, bool)
    v[:, 30:, 30:] = False                                      # missing chunk inside the tissue
    d = N.edge_distance(t & v, v, (10.0, 10.0, 10.0))
    # only the edge at row 10 counts: distance grows with the row everywhere, also next to the box face and the chunk
    assert np.allclose(d[0, 20, :30], 100.0, atol=10)
    assert np.allclose(d[0, 39, 0], 290.0, atol=10)


def test_edge_correction_flattens_a_falloff(ph):
    e = PH.artifact_phantom(seed=0, artifacts=("edge",))
    n = N.normalize(e["l"], e["spacing"])
    prof = n["record"]["edge"]
    assert prof["deficit"][0] > 0.4                              # measured: dimmer toward the edge
    assert 300 < prof["edge_um"] < 1200                          # and its extent (falloff length 250 um)
    rim = (e["labels"] == 1) & (e["sd_pial"] > -200) & n["tissue"]
    deep = (e["labels"] == 1) & (e["sd_pial"] < -1000) & n["tissue"]
    before = np.median(e["l"][deep]) - np.median(e["l"][rim])
    after = np.median(n["after_edge"][deep]) - np.median(n["after_edge"][rim])
    assert before > 0.4 and abs(after) < 0.5 * before


def test_normalize_masks_missing_data(ph):
    n = N.normalize(ph["l"], ph["spacing"], seam_rows=ph["seam_rows"])
    assert np.isnan(n["z"][~ph["valid"]]).all()
    assert not n["tissue"][~ph["valid"]].any()
    applied = {s["index"] for s in n["record"]["steps"] if s["applied"] and s["source"] == "geometry"}
    assert applied == set(ph["seam_rows"])


# ----------------------------------------------------------------------------------------------- features


def test_feature_scales_follow_the_level():
    rng = np.random.default_rng(2)
    z = rng.standard_normal((4, 64, 64))
    t = np.ones(z.shape, bool)
    fine, rf = FE.features(z, t, (20.0, 28.0, 20.0))
    coarse, rc = FE.features(z, t, (164.0, 232.0, 164.0))
    assert "density" in fine and "density" not in coarse        # nuclei only near-resolvable at fine levels
    assert "intensity_s50" in fine and "intensity_s50" not in coarse
    assert rc["scales"]["variance"] >= 2 * 232.0                # at least two voxels
    assert rf["scales"]["variance"] == pytest.approx(FE.VARIANCE_UM)


def test_coherence_is_high_on_stripes_and_low_on_noise():
    rng = np.random.default_rng(3)
    _, xx = np.mgrid[0:64, 0:64]
    stripes = np.sin(xx * 0.8)[None].repeat(3, 0)
    noise = rng.standard_normal((3, 64, 64))
    t = np.ones((3, 64, 64), bool)
    c1, th, _ = FE.structure_tensor(stripes, t, (10.0, 10.0, 10.0), 40.0)
    c2, _, _ = FE.structure_tensor(noise, t, (10.0, 10.0, 10.0), 40.0)
    assert np.median(c1) > 0.8 and np.median(c2) < 0.3
    assert np.allclose(np.abs(np.median(th[:, 20:44, 20:44])), 0.0, atol=0.1)   # gradient along x


def test_blob_density_counts_more_blobs_where_there_are_more():
    rng = np.random.default_rng(4)
    z = 0.1 * rng.standard_normal((2, 96, 96))
    for r, c in rng.integers(4, 92, (600, 2)):
        if c < 48:
            z[:, r, c] += 3.0
    t = np.ones(z.shape, bool)
    d, rec = FE.blob_density(z, t, (20.0, 20.0, 20.0), density_um=200.0)
    assert np.nanmedian(d[:, :, 8:40]) > 2 * np.nanmedian(d[:, :, 56:88]) and rec["peaks"] > 200


# ------------------------------------------------------------------------------------------------- regions


def test_chan_vese_two_phase_finds_a_disc():
    rng = np.random.default_rng(5)
    yy, xx = np.mgrid[0:48, 0:48]
    disc = (yy - 24) ** 2 + (xx - 20) ** 2 < 100
    F = (disc.astype(float) + 0.3 * rng.standard_normal((48, 48)))[None, None].repeat(3, 1)
    sp = np.array([1.0, 1.0, 1.0])
    init = L.signed_distance(np.broadcast_to((yy - 24) ** 2 + (xx - 30) ** 2 < 64, (3, 48, 48)), sp)
    (phi,), _ = R.chan_vese(F, [init], sp, mu=0.2, iters=300)
    got = (phi < 0)[1]
    # either phase may be the disc; Dice with the disc or its complement
    dice = max(2 * (got & disc).sum() / (got.sum() + disc.sum()), 2 * (~got & disc).sum() / ((~got).sum() + disc.sum()))
    assert dice > 0.9


def test_chan_vese_four_phase_separates_four_levels():
    rng = np.random.default_rng(6)
    xx = np.mgrid[0:48, 0:48][1]
    img = (xx // 12).astype(float)                              # four bands, levels 0-3
    F = (img + 0.15 * rng.standard_normal(img.shape))[None, None].repeat(3, 1)
    sp = np.array([1.0, 1.0, 1.0])
    i1 = L.signed_distance(np.broadcast_to(xx >= 22, (3, 48, 48)), sp)          # off by 2 columns
    i2 = L.signed_distance(np.broadcast_to(((xx + 2) // 12) % 2 == 1, (3, 48, 48)), sp)
    (p1, p2), _ = R.chan_vese(F, [i1, i2], sp, mu=0.1, iters=400)
    code = (p1 < 0).astype(int) * 2 + (p2 < 0).astype(int)
    major = []
    for a in range(0, 48, 12):                                  # each band mostly one phase, all four different
        vals, cnt = np.unique(code[1, :, a + 2:a + 10], return_counts=True)
        assert cnt.max() / cnt.sum() > 0.75
        major.append(int(vals[cnt.argmax()]))
    assert len(set(major)) == 4


def test_floor_keeps_the_level_set_out_of_a_band():
    rng = np.random.default_rng(7)
    F = rng.standard_normal((1, 3, 32, 32))
    F[0, :, :, :8] -= 3.0                                        # a strongly "inside" region in the band
    sp = np.array([1.0, 1.0, 1.0])
    floor = np.zeros((3, 32, 32)) - 1e6
    floor[:, :, :10] = 5.0
    init = L.signed_distance(np.ones((3, 32, 32), bool) & (np.arange(32) > 16)[None, None], sp)
    (phi,), _ = R.chan_vese(F, [init], sp, iters=80, floors=[floor])
    assert (phi[:, :, :10] >= 5.0 - 1e-6).all()


def test_geodesic_contour_stops_at_an_edge():
    sp = np.array([1.0, 1.0, 1.0])
    yy, xx = np.mgrid[0:48, 0:48]
    F = ((yy - 24) ** 2 + (xx - 24) ** 2 < 144).astype(float)[None, None].repeat(3, 1)
    g, _ = R.edge_indicator(F, sp)
    phi0 = L.signed_distance(np.broadcast_to((yy - 24) ** 2 + (xx - 24) ** 2 < 25, (3, 48, 48)), sp)
    phi = R.geodesic(phi0, g, sp, mu=0.2, c=1.0, iters=200)
    r = np.sqrt(((phi < 0)[1]).sum() / np.pi)
    assert 10.0 < r < 14.0


def test_name_classes_follows_the_stain_rule():
    rng = np.random.default_rng(8)
    z = rng.standard_normal((2, 40, 40))
    inner = np.zeros(z.shape, bool)
    inner[:, 10:30, 10:30] = True
    z[inner] -= 1.5
    assert R.name_classes(z, inner, ~inner, stain="YO")[0] == "white_matter"
    assert R.name_classes(z, inner, ~inner, stain="MBP")[0] is None
    assert R.name_classes(z + 1.5 * inner, inner, ~inner, stain="YO")[0] is None   # no contrast: not named


# ------------------------------------------------------------------------------------------------ pipeline


def test_new_pipeline_beats_the_old_one_on_the_artifact_phantom(ph, run):
    sp = np.asarray(ph["spacing"])
    old = PL.old_view(ph["l"], sp)
    so = PL.score_labels(ph["labels"], old["labels"], ph["sd_pial"], ph["sd_wm"], old["phi_wm"], sp)
    sn = PL.score_labels(ph["labels"], PL._labels_new(run), ph["sd_pial"], ph["sd_wm"], run["result"]["phi_wm"], sp)
    assert sn["rim_called_wm"] < 0.05 < so["rim_called_wm"]
    assert sn["balanced_accuracy"] > so["balanced_accuracy"]
    assert run["result"]["record"]["white_matter"] == "white_matter"
    # no white matter in the edge band, and white matter nested in the tissue
    lab = PL._labels_new(run)
    assert not (lab[run["result"]["band"]] == 2).any()
    assert (run["result"]["phi_in"] >= run["result"]["phi_pial"] - 1e-6).all()


def test_pipeline_is_deterministic(ph, run):
    again = PL.run_view(ph["l"], np.asarray(ph["spacing"]), "YO", seam_rows=ph["seam_rows"])
    assert np.array_equal(run["result"]["phi_in"], again["result"]["phi_in"])


def test_block_parallel_flags_rectangles_not_discs():
    sp = np.array([1.0, 1.0, 1.0])
    yy, xx = np.mgrid[0:64, 0:64]
    box = np.broadcast_to((yy > 10) & (yy < 40) & (xx > 12) & (xx < 50), (3, 64, 64))
    disc = np.broadcast_to((yy - 32) ** 2 + (xx - 32) ** 2 < 400, (3, 64, 64))
    assert PL.block_parallel(L.signed_distance(box, sp), sp) > 0.8
    assert PL.block_parallel(L.signed_distance(disc, sp), sp) < 0.4


def test_ab_check_fails_a_boundary_at_b():
    sp = np.array([82.0, 116.0, 82.0])
    shape = (16, 40, 40)
    tis = np.zeros(shape, bool)
    tis[:, :30] = True
    phi_p = L.signed_distance(tis, sp)
    band = tis & (phi_p > -300)
    res = dict(phi_pial=phi_p, band=band, record=dict(white_matter="white_matter"))
    ab = dict(A=(10, 20), B=(29, 20))
    far = L.signed_distance(np.broadcast_to(np.arange(40)[:, None] < 8, shape), sp)
    near = phi_p + 350.0                                        # an inner boundary hugging the band next to B
    good = PL.ab_check(dict(result=dict(res, phi_in=far)), ab)
    bad = PL.ab_check(dict(result=dict(res, phi_in=near)), ab)
    assert PL.ab_verdict(good, sp)["no_class_boundary_at_b"]
    assert not PL.ab_verdict(bad, sp)["passed"]


def test_draw_geometry_varies_per_seed_and_is_reproducible():
    a, b = PH.draw_geometry(1), PH.draw_geometry(2)
    assert a == PH.draw_geometry(1) and a != b
    sh = PH.draw_geometry(3, thickness_um=(150.0, 450.0))
    assert 150.0 <= sh["thickness_um"] <= 450.0 and 100.0 <= a["edge_um"] <= 1000.0
    ph = PH.artifact_phantom(seed=3, **sh)
    assert (ph["labels"] == 2).any() and ph["seam_rows"] == sh["seam_rows"]


def test_summarize_phantom_drops_nan_and_counts_withheld():
    pc = {k: dict(recall=0.9, f1=0.9) for k in PL.CLASS_NAMES}
    base = dict(artifacts="x", variant="v", per_class=pc, rim_called_wm=0.0, wm_boundary_um=dict(mean=100.0),
                contour=dict(edge_parallel=0.1, seam_parallel=0.0), gm_wm_balanced_accuracy=0.9, gm_wm_macro_f1=0.9)
    rows = [dict(base, balanced_accuracy=0.9, mcc=0.8, summary_withheld=None),
            dict(base, balanced_accuracy=float("nan"), mcc=None, summary_withheld="thin class")]
    (s,) = PL.summarize_phantom(dict(rows=rows))
    assert s["balanced_accuracy"]["mean"] == pytest.approx(0.9) and s["balanced_accuracy"]["n"] == 1
    assert s["withheld"] == 1 and s["seeds"] == 2


def test_normalize_uses_a_given_tissue_mask(ph):
    t = ph["labels"] > 0
    nz = N.normalize(ph["l"], ph["spacing"], tissue=t)
    assert np.array_equal(nz["tissue"], t & nz["valid"]) and nz["record"]["tissue_given"]
