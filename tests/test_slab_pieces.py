"""scripts/scenes/pieces.py and strips.py on made-up strips: missing images leave a gap, a bend moves the slab, and tables that are not public are asked for."""
import json
import sys
from pathlib import Path

import numpy as np
import pytest
from test_illumination import SP, phantom

from allineate import illumination as IL

ROOT = Path(__file__).resolve().parents[1]
SHARED = ("lib", "strips", "pieces")
KEY, PATH = ("1", "s1"), "sub-01/ses-s1/micr/sub-01_ses-s1_sample-{}_stain-A_run-1_chunk-{}_SPIM.ome.zarr"


@pytest.fixture
def S(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "scripts/scenes"))
    for m in SHARED:
        monkeypatch.delitem(sys.modules, m, raising=False)

    def save(name, d):
        (tmp_path / name).write_text(json.dumps(d))
        return str(tmp_path / name)
    # a slab whose x, y lie along x and z of the MRI; its middle is at y = 0
    slabs = {s: dict(shown=True, session="s1", stains={"A": {}}, scanner_from_photo=[[1, 0, 0], [0, 0, 0], [0, 1, 0]]) for s in ("1", "2")}
    joins = {"01/s1/1": dict(stains=dict(A=dict(h=3.7, strips=[[1, 0, 0, 0], [2, 0, 5000, 100]], seams=[])))}
    settings = dict(v=1, dataset="made up", subject="01",
                    slab_fit=dict(stains=["A"], held_out=["2"], fit=save("fit.json", dict(slabs=slabs)), frames=None, reference_slab="1", mri=dict(times=10, dark=60),
                                  grid=dict(shape=[380, 24, 320], origin_um=[0, -1440, 0], voxel_um=120), picture_mm=36, mean_over_mm=dict(slab=.72, mri=.96), compare_up_to_um=2600, neighbors_width_um=6000),
                    slab_pieces=dict(archive=dict(assets="none", zarr="none", folders=[]), level=5, joins=save("joins.json", dict(slabs=joins)), measured_on=save("on.json", dict(strips=dict(z1=["c1", [0, 0, 0], [2.5, 3.6, 2.5]], z2=["c2", [0, 5100, 0], [2.5, 3.6, 2.5]]))),
                                     moves=None, needs=["runs"], section_spacing_um=953))
    f = save("settings.json", settings)
    import pieces
    import strips
    strips.use(f, runs=save("runs.json", {"slabs": {}}))
    yield dict(P=pieces, ST=strips, file=f, tmp=tmp_path)
    for m in SHARED:
        sys.modules.pop(m, None)


def test_a_table_that_is_not_public_is_asked_for(S):
    with pytest.raises(SystemExit, match="runs.json, which is not public yet.*how much is missing"):
        S["ST"].use(S["file"])


def test_a_changed_file_is_shown_as_it_states_itself_and_held_out_slabs_are_left_alone(S, monkeypatch):
    ST = S["ST"]
    inputs = {PATH.format(s, n): dict(zarr=f"z{n}", checksum=f"c{n}") for s in (1, 2) for n in (1, 2)}
    assert list(ST.slabs_of(inputs)) == [KEY] == S["P"].wanted(inputs)
    monkeypatch.setattr(ST.Strips, "_meta", lambda self, a: dict(translation=[0, 5100 * (a["zarr"] == "z2"), 0], scale=[2.5, 3.6, 2.5], shape=[2048, 2048, 34000]))
    assert ST.Strips(inputs, KEY, "A", S["tmp"]).place[2].tolist() == [0, 5000, 100]
    new = {p: dict(v) for p, v in inputs.items()}
    new[PATH.format(1, 2)]["checksum"] = new[PATH.format(2, 2)]["checksum"] = "new"
    s = ST.Strips(new, KEY, "A", S["tmp"])
    assert s.changed == [2] and s.place[2].tolist() == [0, 5100, 0]
    assert S["P"].changes(inputs, new)[1] == {"1 s1": ["A strip 2: changed"]}


def test_missing_images_leave_a_gap_along_the_tilt(S):
    ST = S["ST"]
    K, size = ST.K, 2.5
    s = ST.Strips.__new__(ST.Strips)
    s.size = s.true_size = np.array([size] * 3)
    s.shut, s.runs, s.meta = {1: 0}, {1: np.array([[0, 0], [3 * K, 2 * K * size]])}, {1: dict(shape=[4 * K, K, 8 * K])}      # two coarse voxels lost before image 3
    v = np.arange(1, 4 * 8 + 1).reshape(4, 1, 8)
    r = s.opened(1, v)
    assert sorted(r[r > 0].tolist()) == sorted(v.ravel().tolist())                                 # every voxel once, none made up
    for z in range(4):
        first = 3 + z                                                                              # an image is column minus layer
        assert r[z, 0, :first].tolist() == v[z, 0, :first].tolist() and r[z, 0, first + 2:10].tolist() == v[z, 0, first:].tolist()
        assert not r[z, 0, first:first + 2].any() and np.nonzero(ST.holes(s, 1, r)[z])[0].tolist() == [first, first + 1]


def test_a_bend_moves_the_slab(S):
    P = S["P"]
    strips, _ = phantom()
    o = dict(field=IL.estimate(strips, SP), vols=[(i, s.vol) for i, s in enumerate(strips)], S=type("Strips", (), dict(place={i: s.origin_um for i, s in enumerate(strips)}, runs={}))())
    M = np.array([[1., 0, 0, 0], [0, 0, -1, 1300], [0, 1, 0, 0]])                                # from slab (x, y, z) to the MRI (x, y, z)
    i, v, rim, lost = P.cut(o, M, "1")
    assert 700 < np.median(v) < 1300 and rim.any() and not rim.all() and not lost.size
    B = P.Bend.__new__(P.Bend)
    B.scale, B.start, B.b = [1, 1e5, 1e5], [0, 0, 0], np.zeros((3, 2, 2)) + np.array([240., 0, 360.])[:, None, None]      # two voxels along x, three along z
    j, w, _, _ = P.cut(o, M, "1", B)
    a, b = (np.zeros(P.lib.GRID, int) for _ in range(2))
    a.ravel()[i], b.ravel()[j] = v, w
    assert np.abs(b[3:, :, 2:] - a[:-3, :, :-2]).max() <= 1


def test_a_piece_from_an_earlier_run_does_not_stay(S, monkeypatch):
    P, out = S["P"], S["tmp"] / "pieces"
    out.mkdir()
    inputs = {PATH.format(s, 1): dict(zarr="z1", checksum="c1") for s in (1, 2)}
    names = {f"{s}_s1{e}" for s in (1, 2) for e in ("_A.npz", ".json", ".from.json")}
    for n in names:
        (out / n).write_text("{}")
    P.drop_old(inputs, out)                                                                      # slab 2 is held out
    assert {f.name for f in out.iterdir()} == {n for n in names if n.startswith("1_")}
    monkeypatch.setattr(P, "slab", lambda *a: ({"A": dict(error="left out by a person")}, np.eye(3, 4), None))
    assert P.piece(inputs, KEY, S["tmp"], out)["stains"]["A"]["left_out"] == "left out by a person"
    assert not list(out.glob("*.npz"))


def test_the_settings_of_000108_are_complete(S):
    with pytest.raises(SystemExit, match="runs.json"):                                           # all else is there
        S["ST"].use(ROOT / "settings/000108.json")


def test_faces_of_another_stain_and_a_dim_strip():
    strips, t = phantom()
    f = IL.estimate(strips, SP)
    haze = [IL.Strip(s.vol + 1, s.origin_um) for s in strips]
    g = IL.estimate(haze, SP, faces=lambda y, x: (f.top_um * 0 + 700., f.top_um * 0 + 1900., f.tissue))
    assert np.allclose(g.record["thickness_um"], 1200)
    strips[3] = IL.Strip((12 + (strips[3].vol.astype(float) - 12) * .6).clip(1).astype(np.uint16), strips[3].origin_um)
    h = IL.estimate(strips, SP, odd=.2)
    assert h.record["odd_seams"] == [2, 3] and abs(h.strip_log[3] - np.median(h.strip_log) - np.log(.6)) < .06
