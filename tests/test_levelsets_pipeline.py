"""Issue #188: normalization (seams, bias, edge falloff, no-data masking) and the artifact phantom."""
import numpy as np
import pytest

from hwseg.levelsets import normalize as N
from hwseg.levelsets import phantom as PH

SP = (82.0, 116.0, 82.0)


@pytest.fixture(scope="module")
def ph():
    return PH.artifact_phantom(seed=0)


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
    y, off = N.correct_steps(x, st, 1, v)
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
    yy, xx = np.meshgrid(np.linspace(-1, 1, 64), np.linspace(-1, 1, 64), indexing="ij")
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
