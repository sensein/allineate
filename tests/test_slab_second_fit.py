"""scripts/scenes: a made-up slab that lies off by a known amount is found again; held-out slabs are left alone; only approved moves are kept."""
import json
import sys
from pathlib import Path

import numpy as np
import pytest
from scipy import ndimage as ndi

ROOT = Path(__file__).resolve().parents[1]
HERE = str(ROOT / "scripts/scenes")
SHARED = ("lib", "borders", "misfit_mri", "refit", "approve")   # short names: taken out again, so that no other test gets them


@pytest.fixture
def S(tmp_path, monkeypatch):
    """the scripts, with the settings of a made-up brain of 38 x 36 x 38 mm and slabs across y"""
    monkeypatch.syspath_prepend(HERE)
    for m in SHARED:
        monkeypatch.delitem(sys.modules, m, raising=False)
    plane = [[1, 0, 0], [0, 0, 0], [0, 1, 0]]
    stains = {"A": {}, "B": {}}
    slabs = {s: dict(shown=True, session="s1", stains=stains, scanner_from_photo=plane) for s in ("1", "2", "2R", "3")}
    slabs["3"]["shown"] = False
    (tmp_path / "fit.json").write_text(json.dumps(dict(slabs=slabs)))
    fit = dict(stains=["A", "B"], held_out=["2"], fit=str(tmp_path / "fit.json"), frames=None, reference_slab="1",
               grid=dict(shape=[320, 60, 320], origin_um=[-19140, -3540, -19140], voxel_um=120), mri=dict(times=10, dark=60), picture_mm=36,
               mean_over_mm=dict(slab=.72, mri=.96), compare_up_to_um=2600, neighbors_width_um=6000)
    (tmp_path / "settings.json").write_text(json.dumps(dict(v=1, dataset="made up", subject="01", slab_fit=fit)))
    import approve
    import lib
    import refit
    lib.use(tmp_path / "settings.json")
    yield dict(lib=lib, refit=refit, approve=approve, work=tmp_path)
    for m in SHARED:
        sys.modules.pop(m, None)


def test_a_known_shift_is_found(S):
    lib, RF, work = S["lib"], S["refit"], S["work"]
    f = ndi.gaussian_filter(np.random.default_rng(0).normal(size=lib.GRID), (6, 12, 6)).astype(np.float32)
    f = np.clip(.5 + f / f.std() / 4, .05, 1)
    (work / "cache").mkdir()
    np.save(work / "cache/mri_x10.npy", (f * 400).astype(np.uint16))
    seen = np.roll(f, (3, -5), (0, 2))[:, 26:34]                 # z up by 3 voxels, x to the left by 5
    i = np.ravel_multi_index(np.mgrid[:320, 26:34, :320].reshape(3, -1), lib.GRID)
    (work / "pieces").mkdir()
    for st, v in dict(A=seen, B=1.1 - seen).items():             # the second stain is dark where the first is bright
        np.savez(work / f"pieces/1_s1_{st}.npz", i=i, v=(v * 1000).astype(np.uint16).ravel())
    ims, mri = RF.pictures(work, ("1", "s1"))
    t, _, _ = RF.fit(ims, RF.tensors(mri), RF.middle(ims), "shift")
    assert np.allclose(t[:2], [.6, .36], atol=.06)               # right, down (mm): back to where the MRI shows it


def test_held_out_slabs_are_left_alone(S):
    d = S["work"] / "pieces"
    d.mkdir()
    for s in ("1", "2", "2R", "3"):
        (d / f"{s}_s1_A.npz").touch()
    assert S["lib"].keys(S["work"]) == [("1", "s1")]
    assert S["lib"].keys(S["work"], "2,2R") == []


def test_only_approved_moves_are_kept(S):
    A = S["approve"]
    e = dict(place="own fit", why=A.WHY, move=[1.0, 2.0, 0, 0, 0, 0], middle_mm=[3.0, 4.0])
    d = dict(slabs={"1_s1": dict(e), "2_s1": dict(e), "3_s1": dict(e, why="fits the slabs beside it better")})
    M = A.approve(d, dict(by="reviewer", date="2026-01-01", wait={"2": "can not tell"}))
    assert M == {"1 s1": [[1, 0, 0, 1000], [0, 1, 0, 0], [0, 0, 1, -2000]]}
    assert [d["slabs"][k]["move"] for k in ("2_s1", "3_s1")] == [None, None] and d["slabs"]["2_s1"]["not_used"]["why"] == "can not tell"
    with pytest.raises(SystemExit, match="approved before"):
        A.approve(d, dict(by="reviewer", date="2026-01-01", wait={}))


def test_a_missing_value_stops_the_script(S):
    f = S["work"] / "short.json"
    s = json.loads((S["work"] / "settings.json").read_text())
    del s["slab_fit"]["grid"]["voxel_um"]
    f.write_text(json.dumps(s))
    with pytest.raises(SystemExit, match="slab_fit.grid.voxel_um"):
        S["lib"].use(f)


def test_the_settings_of_000108_are_complete(S):
    S["lib"].use(ROOT / "settings/000108.json")
    assert S["lib"].held("155") and S["lib"].held("156R") and not S["lib"].held("15")
