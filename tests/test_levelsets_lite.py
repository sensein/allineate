"""Issue #208: the browser's port of the #188 level-set pipeline (packages/app/site/py/levelsets_lite.py, run in Pyodide by the Python
panel's demo 06_levelsets.py) must agree with src/allineate/levelsets on artifact phantoms (known truth), and must not depend on
64-bit integers (Pyodide's NumPy is 32-bit)."""
import importlib.util
import pathlib
import types

import numpy as np
import pytest

from allineate.levelsets import features as FE
from allineate.levelsets import normalize as N
from allineate.levelsets import phantom as PH
from allineate.levelsets import pipeline as PL
from allineate.levelsets import regions as R

LITE = pathlib.Path(__file__).resolve().parents[1] / "packages" / "app" / "site" / "py" / "levelsets_lite.py"
CAPS = dict(iters_tissue=40, iters_wm=150)                # the demo's caps; both pipelines get the same


def _lite():
    spec = importlib.util.spec_from_file_location("levelsets_lite_under_test", LITE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ls = _lite()


@pytest.fixture(scope="module")
def ph():
    return PH.artifact_phantom(seed=1, shape=(6, 128, 128))


@pytest.fixture(scope="module", params=[("intensity", "YO", np.float64), ("stack", "YO", np.float64),
                                        ("intensity", "MBP", np.float32), ("stack", "SMI312", np.float32)],
                ids=["intensity-YO", "stack-YO", "intensity-MBP-float32", "stack-SMI312-float32"])
def pair(request, ph):
    feats, stain, dtype = request.param
    names = ls.STACKS[feats]
    l = ph["l"].astype(dtype)                                  # the panel's views are float32
    full = PL.run_view(l, ph["spacing"], stain=stain, stack_names=names, evolve=CAPS)
    lite = ls.run_view(l, ph["spacing"], stain=stain, stack_names=names, evolve=CAPS)
    return request.param, full, lite


def test_stacks_match_the_package():
    assert ls.DEFAULT_STACK == FE.DEFAULT_STACK and ls.FEATURE_STACK == FE.FEATURE_STACK
    assert ls.STACKS == {"intensity": FE.DEFAULT_STACK, "stack": FE.FEATURE_STACK}


def test_normalization_agrees(pair):
    _, full, lite = pair
    a, b = full["norm"], lite["norm"]
    assert np.array_equal(a["valid"], b["valid"]) and np.array_equal(a["tissue"], b["tissue"])
    assert np.array_equal(np.isnan(a["z"]), np.isnan(b["z"]))
    m = np.isfinite(a["z"])
    assert np.allclose(a["z"][m], b["z"][m], atol=1e-6)
    assert np.allclose(a["edge_dist"], b["edge_dist"])
    assert [(s["index"], s["axis"]) for s in a["record"]["steps"]] == [(s["index"], s["axis"]) for s in b["record"]["steps"]]


def test_features_and_stack_agree(pair):
    _, full, lite = pair
    assert full["stack_names"] == lite["stack_names"]
    assert np.allclose(full["F"], lite["F"], atol=1e-6)


def test_level_sets_labels_and_naming_agree(pair):
    which, full, lite = pair
    a, b = full["result"], lite["result"]
    assert np.array_equal(a["band"], b["band"])
    assert float((a["labels"] == b["labels"]).mean()) >= 0.999, which
    assert np.allclose(a["phi_pial"], b["phi_pial"], atol=1e-3)
    fin = np.isfinite(a["phi_in"]) & np.isfinite(b["phi_in"])
    assert np.array_equal(np.isfinite(a["phi_in"]), np.isfinite(b["phi_in"]))
    assert np.allclose(a["phi_in"][fin], b["phi_in"][fin], atol=1e-3)
    assert a["record"]["white_matter"] == b["record"]["white_matter"]
    assert abs(a["record"]["naming"]["effect"] - b["record"]["naming"]["effect"]) < 1e-6
    assert a["record"]["wm_cv"]["iterations"] == b["record"]["wm_cv"]["iterations"]


def test_a_stain_without_a_rule_names_nothing_in_both(ph):
    for mod in (ls, R):
        call, rec = mod.name_classes(np.zeros((2, 4, 4)), np.ones((2, 4, 4), bool), np.ones((2, 4, 4), bool), stain="GFAP")
        assert call is None and "no naming rule" in rec["reason"]
    r = ls.run(np.where(ph["valid"], ph["l"], np.nan), ph["spacing"], stain="GFAP", max_px=64, **CAPS)
    assert r["white_matter"] is None and (r["regions"] == 3).any()


def test_run_is_cached_per_view_and_settings(ph):
    x = np.where(ph["valid"], ph["l"], np.nan)
    a = ls.run(x, ph["spacing"], stain="YO", max_px=64, **CAPS)
    b = ls.run(x, ph["spacing"], stain="YO", max_px=64, **CAPS)
    c = ls.run(x, ph["spacing"], stain="MBP", max_px=64, **CAPS)
    assert b["record"].get("cached") and not c["record"].get("cached") and b["regions"] is a["regions"]


def test_missing_seam_rows_cost_little_on_the_seam_phantom():
    """The panel does not know the stitch geometry, so the port never gets seam rows. On a phantom with strip seams
    (steps of 0.15-0.25 log at known rows), the package with and without the rows scores about the same against truth
    (the data-found step detection and the bias field take most of the steps); numbers in LEVELSET-PIPELINE.md."""
    p = PH.artifact_phantom(seed=1, shape=(6, 128, 128), artifacts=("seams",))
    sc = {}
    for k, rows in (("with", p["seam_rows"]), ("without", None)):
        run = PL.run_view(p["l"], p["spacing"], stain="YO", seam_rows=rows, evolve=CAPS)
        sc[k] = PL.score_labels(p["labels"], PL._labels_new(run), p["sd_pial"], p["sd_wm"], run["result"]["phi_wm"],
                                p["spacing"])["balanced_accuracy"]
    assert abs(sc["with"] - sc["without"]) < 0.03, sc


def test_run_labels_are_the_pipeline_labels_at_full_resolution(ph):
    full = PL.run_view(ph["l"], ph["spacing"], stain="YO", evolve=CAPS)["result"]
    r = ls.run(np.where(ph["valid"], ph["l"], np.nan), ph["spacing"], stain="YO", max_px=4096, **CAPS)
    assert r["record"]["factor"] == 1
    reg = r["regions"]
    tis = full["labels"] > 0
    agree = (reg > 0) == tis
    assert float(agree.mean()) >= 0.999
    assert np.array_equal(reg == 1, full["band"])
    assert float(((reg == 3) == (full["labels"] == 2)).mean()) >= 0.999
    assert r["white_matter"] == full["record"]["white_matter"]
    assert (reg[~ph["valid"]] == 0).all() and (r["depth"][~ph["valid"]] == 0).all()
    # depth bands: band 1 is the edge band, bands grow inward
    d = r["depth"]
    assert ((d == 1) == (reg == 1))[reg > 0].mean() >= 0.99 and d.max() >= 3


def test_downsampled_run_against_truth(ph):
    """The demo's downsampling (here 2x) keeps the tissue and the inner region close to the phantom's truth."""
    r = ls.run(np.where(ph["valid"], ph["l"], np.nan), ph["spacing"], stain="YO", max_px=64, **CAPS)
    assert r["record"]["factor"] == 2 and r["regions"].shape == ph["l"].shape
    truth, v = ph["labels"], ph["valid"]
    tis_ok = ((r["regions"] > 0) == (truth > 0))[v].mean()
    assert tis_ok >= 0.95
    deep = v & (r["regions"] >= 2)
    wm_ok = ((r["regions"] == 3) == (truth == 2))[deep].mean()
    assert wm_ok >= 0.8


def test_downsample_keeps_nodata_and_shape():
    x = np.full((2, 50, 70), 5.0)
    x[:, :, 60:] = np.nan
    xd, vd, sp, f = ls.downsample(x, np.isfinite(x), (10.0, 20.0, 10.0), 32)
    assert f == 3 and xd.shape == (2, 17, 24) and tuple(sp) == (10.0, 60.0, 30.0)
    assert not vd[:, :, 20:].any() and vd[:, :, :20].all() and np.allclose(xd[vd], 5.0)
    up = ls.upsample(vd.astype(np.uint32), f, x.shape)
    assert up.shape == x.shape and (up[:, :, 60:] == 0).all()


def test_no_tissue_and_all_nodata_views_do_not_fail():
    r = ls.run(np.full((3, 40, 40), np.nan), (10.0, 10.0, 10.0))
    assert not r["regions"].any() and not r["depth"].any()
    flat = ls.run(np.full((3, 40, 40), 5.0), (10.0, 10.0, 10.0))
    assert not flat["depth"].any()
    # tissue but no feature that varies in it (a constant block): tissue labels, no inner region, a reason
    x = np.full((3, 60, 60), 2.0)
    x[:, 10:50, 10:50] = 6.0
    r = ls.run(x, (40.0, 40.0, 40.0))
    assert (r["regions"] > 0).any() and not (r["regions"] == 3).any() and r["record"]["reason"]


@pytest.mark.parametrize("n,sigma", [(1, 5.0), (2, 3.0), (7, 40.0), (50, 586.0), (60, 10.0)])
def test_long_gaussian_equals_scipy(n, sigma):
    from scipy import ndimage as ndi
    a = np.random.default_rng(n).normal(size=(3, n, 5))
    assert np.allclose(ls._gauss1d(a, sigma, 1), ndi.gaussian_filter1d(a, sigma, axis=1, mode="nearest"), atol=1e-12)


def test_rankdata_matches_scipy():
    from scipy.stats import rankdata
    rng = np.random.default_rng(0)
    v = np.round(rng.normal(size=5000), 1)                     # many ties
    assert np.allclose(ls.rankdata(v), rankdata(v))


def test_otsu_matches_the_package_and_has_no_int32_overflow():
    """Pyodide's NumPy is 32-bit: emulate int32 histogram counts and cumsum, as tests/test_ng_demos.py does for the prelude."""
    rng = np.random.default_rng(0)
    big = np.concatenate([np.full(150000, 2.0), np.full(250000, 5.0)]) + rng.normal(0, 0.6, 400000)
    t64 = ls.otsu(big)
    assert abs(t64 - N._otsu(big)) < 1e-9 and 3.0 < t64 < 4.0
    real = np
    shim = types.SimpleNamespace(**{k: getattr(real, k) for k in dir(real) if not k.startswith("__")})
    shim.histogram = lambda *a, **k: (lambda h, e: (h.astype(np.int32), e))(*real.histogram(*a, **k))
    shim.cumsum = lambda a, *r, **k: real.cumsum(a, *r, **({"dtype": a.dtype} if np.asarray(a).dtype.kind in "iu" and "dtype" not in k else {}), **k)
    glb = ls.otsu.__globals__
    glb["np"] = shim
    try:
        t32 = ls.otsu(big)
    finally:
        glb["np"] = real
    assert abs(t32 - t64) < 1e-9
